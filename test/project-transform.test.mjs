import assert from 'node:assert/strict';
import test from 'node:test';
import { restorePartTransform, serializePartTransform } from '../project-transform.mjs';

function vector(values) {
  return {
    toArray: () => [...values],
    fromArray: (nextValues) => { values = [...nextValues]; },
    get values() { return values; },
  };
}

function part(position, quaternion, scale) {
  return {
    position: vector(position),
    quaternion: vector(quaternion),
    scale: vector(scale),
    matrixUpdated: false,
    matrixWorldUpdated: false,
    updateMatrix() {
      this.matrixUpdated = true;
    },
    updateMatrixWorld(force) {
      this.matrixWorldUpdated = force;
    },
  };
}

test('part transforms survive serialization and restore independently of the object matrix', () => {
  const original = part([16.35, 0, -3.9], [0, 1, 0, 0], [1, 1, 1]);
  const serialized = serializePartTransform(original);
  const restored = part([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);

  assert.equal(restorePartTransform(restored, serialized), true);
  assert.deepEqual(serializePartTransform(restored), serialized);
  assert.deepEqual(restored.position.values, [16.35, 0, -3.9]);
  assert.deepEqual(restored.quaternion.values, [0, 1, 0, 0]);
  assert.deepEqual(restored.scale.values, [1, 1, 1]);
  assert.equal(restored.matrixUpdated, true);
  assert.equal(restored.matrixWorldUpdated, true);
});

test('legacy saved parts without explicit transforms keep their parsed matrix', () => {
  const restored = part([16, 0, -4], [0, 1, 0, 0], [1, 1, 1]);

  assert.equal(restorePartTransform(restored, undefined), false);
  assert.deepEqual(restored.position.values, [16, 0, -4]);
  assert.equal(restored.matrixWorldUpdated, false);
});

test('invalid saved transforms fail instead of silently restoring incorrect placement', () => {
  const restored = part([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);

  assert.throws(() => restorePartTransform(restored, {
    position: [1, 2, 3],
    quaternion: [0, 0, 0],
    scale: [1, 1, 1],
  }), /invalid transform/);
});
