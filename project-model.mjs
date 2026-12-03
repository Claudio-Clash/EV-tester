// Persistence model for parts and joints.
//
// Rules this module enforces:
//  * Every part's transform is saved explicitly (position/quaternion/scale) and is the
//    single source of truth on load. It never depends on the serialized object matrix.
//  * A joint is a one-time alignment. Loading a project NEVER re-solves a joint or
//    moves a part; it only re-links the joint to its parts and connectors.
//  * Each joint stores the relative frame of part B in part A's local space, plus the
//    connector geometry it was created with, so the link can be validated on load.

export const PROJECT_VERSION = 2;
export const SUPPORTED_VERSIONS = [1, 2];

const EPSILON = 1e-6;

function isFiniteArray(value, length) {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

function conjugate([x, y, z, w]) { return [-x, -y, -z, w]; }

function multiply([ax, ay, az, aw], [bx, by, bz, bw]) {
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function rotate(q, v) {
  const [x, y, z] = multiply(multiply(q, [v[0], v[1], v[2], 0]), conjugate(q));
  return [x, y, z];
}

export function serializeTransform(object) {
  object.updateMatrix();
  return {
    position: object.position.toArray(),
    quaternion: object.quaternion.toArray(),
    scale: object.scale.toArray(),
  };
}

export function validateTransform(transform) {
  return Boolean(transform)
    && isFiniteArray(transform.position, 3)
    && isFiniteArray(transform.quaternion, 4)
    && isFiniteArray(transform.scale, 3);
}

// Returns false (leaving the object untouched) for legacy parts without a saved transform.
export function applyTransform(object, transform) {
  if (transform == null) return false;
  if (!validateTransform(transform)) throw new Error('A saved part has an invalid transform.');
  object.position.fromArray(transform.position);
  object.quaternion.fromArray(transform.quaternion).normalize();
  object.scale.fromArray(transform.scale);
  object.updateMatrix();
  object.updateMatrixWorld(true);
  return true;
}

export function relativeFrame(transformA, transformB) {
  const inverseA = conjugate(transformA.quaternion);
  const delta = transformB.position.map((value, index) => value - transformA.position[index]);
  return {
    position: rotate(inverseA, delta),
    quaternion: multiply(inverseA, transformB.quaternion),
  };
}

export function frameDrift(transformA, transformB, frame) {
  const actual = relativeFrame(transformA, transformB);
  const distance = Math.hypot(...actual.position.map((value, index) => value - frame.position[index]));
  const dot = Math.abs(actual.quaternion.reduce((sum, value, index) => sum + value * frame.quaternion[index], 0));
  return { distance, angle: 2 * Math.acos(Math.min(1, dot)) };
}

function serializeAnchor(anchor) {
  return { label: anchor.label, position: anchor.position.toArray(), axis: anchor.axis.toArray(), custom: Boolean(anchor.custom) };
}

export function serializeJoint(joint) {
  return {
    id: joint.id,
    type: joint.type,
    partA: joint.partA.userData.partId,
    partB: joint.partB.userData.partId,
    anchorAIndex: joint.anchorAIndex,
    anchorBIndex: joint.anchorBIndex,
    anchorA: serializeAnchor(joint.partA.userData.anchors[joint.anchorAIndex]),
    anchorB: serializeAnchor(joint.partB.userData.anchors[joint.anchorBIndex]),
    offsets: [...joint.offsets],
    frame: relativeFrame(serializeTransform(joint.partA), serializeTransform(joint.partB)),
  };
}

function sameAnchor(anchor, saved) {
  return anchor.label === saved.label
    && isFiniteArray(saved.position, 3)
    && saved.position.every((value, index) => Math.abs(value - anchor.position.getComponent(index)) < EPSILON);
}

// Resolves the connector a joint was created on. The saved index wins when it still
// describes the same connector; otherwise the connector is found by its saved geometry.
export function resolveAnchorIndex(anchors, savedIndex, savedAnchor) {
  if (!savedAnchor) return anchors[savedIndex] ? savedIndex : -1;
  if (anchors[savedIndex] && sameAnchor(anchors[savedIndex], savedAnchor)) return savedIndex;
  const found = anchors.findIndex((anchor) => sameAnchor(anchor, savedAnchor));
  if (found >= 0) return found;
  return anchors[savedIndex] ? savedIndex : -1;
}

// Pure re-link of a saved joint. Never mutates part transforms.
export function restoreJoint(savedJoint, partsById, createPoint) {
  const partA = partsById.get(savedJoint.partA);
  const partB = partsById.get(savedJoint.partB);
  if (!partA || !partB) throw new Error('A saved joint references a missing part or connector.');
  const anchorAIndex = resolveAnchorIndex(partA.userData.anchors, savedJoint.anchorAIndex, savedJoint.anchorA);
  const anchorBIndex = resolveAnchorIndex(partB.userData.anchors, savedJoint.anchorBIndex, savedJoint.anchorB);
  if (anchorAIndex < 0 || anchorBIndex < 0) throw new Error('A saved joint references a missing part or connector.');
  return {
    id: savedJoint.id,
    type: savedJoint.type,
    partA,
    partB,
    anchorAIndex,
    anchorBIndex,
    offsets: isFiniteArray(savedJoint.offsets, 3) ? [...savedJoint.offsets] : [0, 0, 0],
    point: createPoint(),
  };
}

export const DESIGN_FORMAT = 'benchcad-design';

export function parseDesign(text) {
  let design;
  try {
    design = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (!design || typeof design !== 'object') throw new Error('The file is not a design export.');
  if (design.format !== undefined && design.format !== DESIGN_FORMAT) throw new Error('The file is not a design export.');
  if (!SUPPORTED_VERSIONS.includes(design.version)) throw new Error('This design uses an unsupported version.');
  if (!Array.isArray(design.parts) || !Array.isArray(design.joints)) throw new Error('The design file is missing its parts or joints.');
  return design;
}
