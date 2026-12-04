import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { PhysicsSimulation, analyzeSupport, convexHull, distributeLoad } from '../simulation.mjs';

await RAPIER.init();

function box(id, size, position, massGrams, anchors = []) {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial()));
  group.position.set(...position);
  group.userData = {
    partId: id,
    massGrams,
    anchors: anchors.map(([x, y, z]) => ({ position: new THREE.Vector3(x, y, z), axis: new THREE.Vector3(0, 0, 1), label: 'a' })),
  };
  group.updateMatrixWorld(true);
  return group;
}

test('support loads follow the centre of mass and sum to the weight', () => {
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const loads = distributeLoad(square, [2.5, 5], 40);
  assert.ok(Math.abs(loads.reduce((sum, entry) => sum + entry.load, 0) - 40) < 1e-6);
  const left = loads.filter((entry) => square[entry.index][0] === 0).reduce((sum, entry) => sum + entry.load, 0);
  assert.ok(Math.abs(left - 30) < 1e-6);
});

test('centre of mass outside the supports is reported as tipping', () => {
  const contacts = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.equal(analyzeSupport(contacts, [5, 5], 1).status, 'stable');
  const tipping = analyzeSupport(contacts, [14, 5], 1);
  assert.equal(tipping.status, 'tipping');
  assert.ok(tipping.margin < 0);
  assert.equal(analyzeSupport([], [0, 0], 1).status, 'airborne');
  assert.equal(convexHull([[0, 0], [5, 5], [10, 0], [10, 10], [0, 10]]).length, 4);
});

test('a block dropped on the ground settles and is reported stable', () => {
  const block = box('a', [20, 10, 20], [0, 45, 0], 100);
  const dropped = new PhysicsSimulation(RAPIER, [block], [], { dropHeightMm: 40 });
  for (let i = 0; i < 240; i += 1) dropped.step(1 / 60);
  const state = dropped.getState();
  assert.equal(state.status, 'stable');
  assert.ok(Math.abs(block.position.y - 45) < 1.5, `rests on the ground (y=${block.position.y})`);
  assert.ok(state.support.loads.length >= 3);
  dropped.dispose();
});

test('a revolute joint holds its pose instead of snapping the parts together', () => {
  const a = box('a', [20, 10, 20], [0, 5, 0], 100, [[10, 0, 0]]);
  const b = box('b', [20, 10, 20], [20, 5, 0], 100, [[-10, 0, 0]]);
  b.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.7);
  b.position.set(10 + 10 * Math.cos(0.7), 5, -10 * Math.sin(0.7));
  b.updateMatrixWorld(true);
  a.userData.anchors[0].axis.set(0, 1, 0);
  const joint = { type: 'revolute', partA: a, partB: b, anchorAIndex: 0, anchorBIndex: 0, offsets: [0, 0, 0] };
  const startRelative = b.position.clone().sub(a.position).length();
  const startAngle = b.quaternion.clone();
  const sim = new PhysicsSimulation(RAPIER, [a, b], [joint]);
  for (let i = 0; i < 60; i += 1) sim.step(1 / 60);
  assert.ok(Math.abs(b.position.clone().sub(a.position).length() - startRelative) < 1);
  assert.ok(b.quaternion.angleTo(startAngle) < 0.25 + a.quaternion.angleTo(new THREE.Quaternion()));
  sim.dispose();
});

test('a fixed joint carries a part rigidly', () => {
  const base = box('base', [40, 10, 40], [0, 5, 0], 200, [[0, 5, 0]]);
  const top = box('top', [10, 10, 10], [0, 15, 0], 50, [[0, -5, 0]]);
  const joint = { type: 'fixed', partA: base, partB: top, anchorAIndex: 0, anchorBIndex: 0, offsets: [0, 0, 0] };
  const sim = new PhysicsSimulation(RAPIER, [base, top], [joint], { dropHeightMm: 30 });
  for (let i = 0; i < 180; i += 1) sim.step(1 / 60);
  assert.ok(Math.abs(top.position.y - base.position.y - 10) < 0.5);
  assert.equal(sim.getState().status, 'stable');
  sim.dispose();
});
