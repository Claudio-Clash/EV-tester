import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { applyTransform, frameDrift, migrateLegacyGeometry, serializePartObject, relativeFrame, restoreJoint, serializeJoint, serializeTransform } from '../project-model.mjs';

function makePart(id, anchors) {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial()));
  group.userData = {
    partId: id,
    name: id,
    anchors: anchors.map(([label, x, y, z]) => ({
      label, position: new THREE.Vector3(x, y, z), axis: new THREE.Vector3(0, 0, 1), custom: false,
    })),
  };
  return group;
}

function saveParts(parts, joints) {
  const saved = {
    parts: parts.map((part) => {
      part.updateMatrixWorld(true);
      return { id: part.userData.partId, transform: serializeTransform(part), object: part.toJSON() };
    }),
    joints: joints.map(serializeJoint),
  };
  return JSON.parse(JSON.stringify(saved));
}

function reopen(saved, original) {
  const byId = new Map();
  for (const savedPart of saved.parts) {
    const part = new THREE.ObjectLoader().parse(savedPart.object);
    applyTransform(part, savedPart.transform);
    part.userData = { partId: savedPart.id, anchors: original.get(savedPart.id).userData.anchors.map((a) => ({ ...a })) };
    byId.set(savedPart.id, part);
  }
  return { byId, joints: saved.joints.map((joint) => restoreJoint(joint, byId, () => new THREE.Vector3())) };
}

function scenario() {
  const pin = makePart('pin', [['Pin seat 1', 0, 0, -3.9], ['Pin seat 2', 0, 0, 3.9]]);
  const beam = makePart('beam', [['Hole 1', -16, 0, 0], ['Hole 2', -8, 0, 0], ['Hole 3', 0, 0, 0]]);
  beam.position.set(32.35, 5, -4);
  beam.rotation.set(0.4, 1.1, -0.3);
  pin.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 3);
  pin.position.set(32.35 - 8, 5, -4 + 3.9);
  const joint = { id: 'j1', type: 'revolute', partA: pin, partB: beam, anchorAIndex: 1, anchorBIndex: 1, offsets: [0, 0, 0] };
  return { pin, beam, joint, original: new Map([['pin', pin], ['beam', beam]]) };
}

test('save and reopen keeps part B exactly where it was relative to part A', () => {
  const { pin, beam, joint, original } = scenario();
  const saved = saveParts([pin, beam], [joint]);
  const { byId, joints } = reopen(saved, original);

  for (const [id, part] of byId) {
    const source = original.get(id);
    assert.ok(part.position.distanceTo(source.position) < 1e-9);
    assert.ok(part.quaternion.angleTo(source.quaternion) < 1e-6);
  }
  const drift = frameDrift(serializeTransform(byId.get('pin')), serializeTransform(byId.get('beam')), saved.joints[0].frame);
  assert.ok(drift.distance < 1e-9 && drift.angle < 1e-6);
  assert.equal(joints[0].anchorAIndex, 1);
  assert.equal(joints[0].anchorBIndex, 1);
});

test('the saved frame is B expressed in A local space', () => {
  const frame = relativeFrame(
    { position: [10, 0, 0], quaternion: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
    { position: [10, 0, -5], quaternion: [0, 0, 0, 1] },
  );
  assert.ok(Math.abs(frame.position[0] - 5) < 1e-9 && Math.abs(frame.position[2]) < 1e-9);
});

test('transforms changed without a matrix update are still saved correctly', () => {
  const { pin, beam, joint, original } = scenario();
  pin.updateMatrixWorld(true);
  beam.updateMatrixWorld(true);
  beam.position.set(100, 0, 0);
  const saved = saveParts([pin, beam], [joint]);
  assert.deepEqual(saved.parts[1].transform.position, [100, 0, 0]);
  const { byId } = reopen(saved, original);
  assert.deepEqual(byId.get('beam').position.toArray(), [100, 0, 0]);
});

test('legacy parts keep their parsed matrix and legacy joints still link', () => {
  const { pin, beam, joint, original } = scenario();
  const saved = saveParts([pin, beam], [joint]);
  for (const part of saved.parts) delete part.transform;
  for (const entry of saved.joints) { delete entry.anchorA; delete entry.anchorB; delete entry.frame; }
  const { byId, joints } = reopen(saved, original);
  assert.ok(byId.get('beam').position.distanceTo(beam.position) < 1e-9);
  assert.equal(joints[0].anchorBIndex, 1);
});

test('joint connectors are re-found by geometry when indexes shift', () => {
  const { pin, beam, joint, original } = scenario();
  const saved = saveParts([pin, beam], [joint]);
  saved.joints[0].anchorBIndex = 0;
  const { joints } = reopen(saved, original);
  assert.equal(joints[0].anchorBIndex, 1);
});

test('missing parts and invalid transforms are rejected', () => {
  const { pin, beam, joint, original } = scenario();
  const saved = saveParts([pin, beam], [joint]);
  assert.throws(() => restoreJoint({ ...saved.joints[0], partB: 'nope' }, new Map([['pin', pin]]), () => null), /missing part/);
  saved.parts[0].transform.position = [NaN, 0, 0];
  assert.throws(() => reopen(saved, original), /invalid transform/);
});

test('extruded geometry keeps its centering through save and reopen', () => {
  const shape = new THREE.Shape();
  shape.moveTo(-4, -4); shape.lineTo(4, -4); shape.lineTo(4, 4); shape.lineTo(-4, 4); shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 7.8, bevelEnabled: false });
  geometry.translate(0, 0, -3.9);
  const part = new THREE.Group();
  part.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
  const before = new THREE.Box3().setFromObject(part);

  const json = JSON.parse(JSON.stringify(serializePartObject(part, THREE.BufferGeometry)));
  const reopened = new THREE.ObjectLoader().parse(json);
  const after = new THREE.Box3().setFromObject(reopened);

  assert.equal(part.children[0].geometry, geometry);
  assert.ok(before.min.distanceTo(after.min) < 1e-6);
  assert.ok(before.max.distanceTo(after.max) < 1e-6);
});

test('legacy parametric extrusions are re-centered on load', () => {
  const shape = new THREE.Shape();
  shape.moveTo(-4, -4); shape.lineTo(4, -4); shape.lineTo(4, 4); shape.lineTo(-4, 4); shape.closePath();
  const part = new THREE.Group();
  part.add(new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 7.8, bevelEnabled: false }), new THREE.MeshStandardMaterial()));
  migrateLegacyGeometry(part, 2);
  const bounds = new THREE.Box3().setFromObject(part);
  assert.ok(Math.abs(bounds.min.z + 3.9) < 1e-6 && Math.abs(bounds.max.z - 3.9) < 1e-6);
});
