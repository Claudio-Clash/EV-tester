function isFiniteArray(value, length) {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

export function serializePartTransform(part) {
  return {
    position: part.position.toArray(),
    quaternion: part.quaternion.toArray(),
    scale: part.scale.toArray(),
  };
}

export function restorePartTransform(part, transform) {
  if (transform == null) return false;
  if (!isFiniteArray(transform.position, 3)
    || !isFiniteArray(transform.quaternion, 4)
    || !isFiniteArray(transform.scale, 3)) {
    throw new Error('A saved part has an invalid transform.');
  }

  part.position.fromArray(transform.position);
  part.quaternion.fromArray(transform.quaternion);
  part.scale.fromArray(transform.scale);
  part.updateMatrix();
  part.updateMatrixWorld(true);
  return true;
}
