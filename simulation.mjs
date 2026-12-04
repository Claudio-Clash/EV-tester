// Real-time rigid-body simulation and static-support analysis for the Simulate tab.
//
// Units: the app works in millimetres and grams. Rapier runs in metres and kilograms
// (SCALE converts mm -> m), so gravity is a normal 9.81 m/s^2.
//
// Every part becomes one rigid body whose origin is the part origin, so syncing the
// result back is just position + quaternion. Joints are recreated from the current pose:
// they hold the relationship the parts have when the simulation starts and never
// re-solve an alignment.

import * as THREE from 'three';

export const SCALE = 0.001;
export const GRAVITY = 9.81;
const MIN_MASS_GRAMS = 1;
const MAX_HULL_POINTS = 1500;
const CONTACT_TOLERANCE_MM = 1;
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

// ---------- pure support analysis (2D points are [x, z] on the ground plane) ----------

export function convexHull(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .filter((p, i, all) => i === 0 || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1]);
  if (sorted.length < 3) return sorted;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const build = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...build(sorted), ...build([...sorted].reverse())];
}

// Positive when the point is inside the polygon (distance to the nearest edge),
// negative when outside (distance to the polygon).
export function stabilityMargin(hull, point) {
  if (!hull.length) return -Infinity;
  const segmentDistance = (a, b) => {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const lengthSq = dx * dx + dz * dz;
    const t = lengthSq ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / lengthSq)) : 0;
    return Math.hypot(point[0] - (a[0] + t * dx), point[1] - (a[1] + t * dz));
  };
  if (hull.length < 3) {
    let nearest = Infinity;
    for (let i = 0; i < hull.length; i += 1) nearest = Math.min(nearest, segmentDistance(hull[i], hull[(i + 1) % hull.length]));
    return -nearest;
  }
  let inside = true;
  let nearest = Infinity;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const side = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
    if (side < 0) inside = false;
    nearest = Math.min(nearest, segmentDistance(a, b));
  }
  return inside ? nearest : -nearest;
}

// Static equilibrium: the minimum-norm non-negative loads on the support points whose
// sum equals the weight and whose moment about the origin matches the centre of mass.
// Returns null when no valid distribution exists (centre of mass outside the supports).
export function distributeLoad(points, center, weight) {
  let active = points.map((_, index) => index);
  while (active.length) {
    const n = active.length;
    if (n === 1) return Math.hypot(points[active[0]][0] - center[0], points[active[0]][1] - center[1]) < 1e-6 ? [{ index: active[0], load: weight }] : null;
    const cx = active.reduce((sum, i) => sum + points[i][0], 0) / n;
    const cz = active.reduce((sum, i) => sum + points[i][1], 0) / n;
    let sxx = 0; let sxz = 0; let szz = 0;
    for (const i of active) {
      const x = points[i][0] - cx;
      const z = points[i][1] - cz;
      sxx += x * x; sxz += x * z; szz += z * z;
    }
    const det = sxx * szz - sxz * sxz;
    if (Math.abs(det) < 1e-9) {
      if (n === 2) {
        const [a, b] = active;
        const dx = points[b][0] - points[a][0];
        const dz = points[b][1] - points[a][1];
        const lengthSq = dx * dx + dz * dz;
        if (!lengthSq) return null;
        const t = ((center[0] - points[a][0]) * dx + (center[1] - points[a][1]) * dz) / lengthSq;
        const offLine = Math.hypot(center[0] - (points[a][0] + t * dx), center[1] - (points[a][1] + t * dz));
        if (t < 0 || t > 1 || offLine > 1e-3) return null;
        return [{ index: a, load: weight * (1 - t) }, { index: b, load: weight * t }];
      }
      return null;
    }
    const mx = (center[0] - cx) * weight;
    const mz = (center[1] - cz) * weight;
    const l1 = (szz * mx - sxz * mz) / det;
    const l2 = (sxx * mz - sxz * mx) / det;
    const loads = active.map((i) => ({ index: i, load: weight / n + l1 * (points[i][0] - cx) + l2 * (points[i][1] - cz) }));
    const worst = loads.reduce((min, entry) => (entry.load < min.load ? entry : min), loads[0]);
    if (worst.load >= -1e-9) return loads.map((entry) => ({ index: entry.index, load: Math.max(0, entry.load) }));
    active = active.filter((i) => i !== worst.index);
  }
  return null;
}

export function analyzeSupport(contactPoints, center, weight) {
  if (!contactPoints.length) return { status: 'airborne', hull: [], loads: [], margin: -Infinity };
  const hull = convexHull(contactPoints);
  const margin = stabilityMargin(hull, center);
  const distribution = margin >= 0 ? distributeLoad(hull, center, weight) : null;
  return {
    status: margin >= 0 ? 'stable' : 'tipping',
    hull,
    margin,
    loads: distribution ? distribution.map(({ index, load }) => ({ point: hull[index], load })) : [],
  };
}

// 0 -> cool blue, 0.5 -> amber, 1 -> hot red
export function heatColor(t, target = new THREE.Color()) {
  const value = Math.max(0, Math.min(1, t));
  const cool = new THREE.Color('#4f7cff');
  const mid = new THREE.Color('#ffc247');
  const hot = new THREE.Color('#e8453c');
  return value < 0.5 ? target.copy(cool).lerp(mid, value * 2) : target.copy(mid).lerp(hot, (value - 0.5) * 2);
}

// ---------- physics ----------

function collectHullPoints(part) {
  part.updateMatrixWorld(true);
  const inverse = part.matrixWorld.clone().invert();
  const raw = [];
  part.traverse((object) => {
    const position = object.isMesh ? object.geometry?.attributes?.position : null;
    if (!position) return;
    const toPart = new THREE.Matrix4().multiplyMatrices(inverse, object.matrixWorld);
    const stride = Math.max(1, Math.ceil(position.count / MAX_HULL_POINTS));
    const point = new THREE.Vector3();
    for (let index = 0; index < position.count; index += stride) {
      point.fromBufferAttribute(position, index).applyMatrix4(toPart);
      raw.push(point.x * part.scale.x, point.y * part.scale.y, point.z * part.scale.z);
    }
  });
  return raw;
}

function toRapierQuaternion(q) { return { x: q.x, y: q.y, z: q.z, w: q.w }; }

export class PhysicsSimulation {
  constructor(RAPIER, parts, joints, { gravityScale = 1, dropHeightMm = 0 } = {}) {
    this.RAPIER = RAPIER;
    this.parts = parts;
    this.gravityScale = gravityScale;
    this.elapsed = 0;
    this.entries = [];
    this.world = new RAPIER.World({ x: 0, y: -GRAVITY * gravityScale, z: 0 });
    this.world.timestep = 1 / 120;

    let lowest = Infinity;
    for (const part of parts) {
      part.updateMatrixWorld(true);
      lowest = Math.min(lowest, new THREE.Box3().setFromObject(part).min.y);
    }
    this.groundY = Number.isFinite(lowest) ? lowest : 0;
    const lift = Math.max(0, dropHeightMm);
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(100, 1, 100).setTranslation(0, (this.groundY - 0) * SCALE - 1, 0).setFriction(0.9).setRestitution(0),
    );

    const byPart = new Map();
    for (const part of parts) {
      const mass = Math.max(Number(part.userData.massGrams) || 0, 0);
      const massGrams = Math.max(mass, MIN_MASS_GRAMS);
      const position = part.position;
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(position.x * SCALE, (position.y + lift) * SCALE, position.z * SCALE)
          .setRotation(toRapierQuaternion(part.quaternion))
          .setLinearDamping(0.02)
          .setAngularDamping(0.05)
          .setCcdEnabled(true),
      );
      const hull = collectHullPoints(part);
      let collider = null;
      if (hull.length >= 12) {
        const description = RAPIER.ColliderDesc.convexHull(new Float32Array(hull.map((value) => value * SCALE)));
        if (description) collider = description;
      }
      if (!collider) {
        const box = new THREE.Box3().setFromObject(part);
        const size = box.getSize(new THREE.Vector3()).multiplyScalar(SCALE / 2);
        const center = box.getCenter(new THREE.Vector3()).sub(part.position).multiplyScalar(SCALE);
        collider = RAPIER.ColliderDesc.cuboid(Math.max(size.x, 1e-4), Math.max(size.y, 1e-4), Math.max(size.z, 1e-4)).setTranslation(center.x, center.y, center.z);
      }
      collider.setMass(massGrams / 1000).setFriction(0.8).setRestitution(0.05);
      this.world.createCollider(collider, body);
      const entry = { part, body, massGrams, assumedMass: mass <= 0, hull };
      this.entries.push(entry);
      byPart.set(part, entry);
    }

    this.jointCount = 0;
    for (const joint of joints) {
      const a = byPart.get(joint.partA);
      const b = byPart.get(joint.partB);
      if (!a || !b) continue;
      this.createJoint(joint, a, b);
    }
    this.maxMass = Math.max(...this.entries.map((entry) => entry.massGrams), 1);
  }

  bodyLocal(part, worldPoint) {
    return part.worldToLocal(worldPoint.clone()).multiply(part.scale).multiplyScalar(SCALE);
  }

  createJoint(joint, a, b) {
    const { RAPIER } = this;
    const { partA, partB } = joint;
    partA.updateMatrixWorld(true);
    partB.updateMatrixWorld(true);
    const anchor = partA.userData.anchors[joint.anchorAIndex] || partA.userData.anchors[0];
    const worldPoint = partA.localToWorld(anchor.position.clone());
    const anchor1 = this.bodyLocal(partA, worldPoint);
    const anchor2 = this.bodyLocal(partB, worldPoint);
    const qA = partA.quaternion.clone();
    const qB = partB.quaternion.clone();
    const axis = anchor.axis.clone().normalize();
    const vec = (v) => ({ x: v.x, y: v.y, z: v.z });
    let data;
    if (joint.type === 'revolute') data = RAPIER.JointData.revolute(vec(anchor1), vec(anchor2), vec(axis));
    else if (joint.type === 'slider') data = RAPIER.JointData.prismatic(vec(anchor1), vec(anchor2), vec(axis));
    else data = RAPIER.JointData.fixed(vec(anchor1), IDENTITY, vec(anchor2), toRapierQuaternion(qB.clone().invert().multiply(qA)));
    const impulse = this.world.createImpulseJoint(data, a.body, b.body, true);
    if (joint.type === 'revolute' || joint.type === 'slider') {
      // Both bodies share the same local axis in the API; re-express B's frame so the
      // joint holds the pose the parts actually have instead of snapping them together.
      const f1 = impulse.frameX1();
      const frame1 = new THREE.Quaternion(f1.x, f1.y, f1.z, f1.w);
      const frame2 = qB.clone().invert().multiply(qA).multiply(frame1);
      impulse.setLocalFrame2(vec(anchor2), toRapierQuaternion(frame2));
    }
    impulse.setContactsEnabled(false);
    this.jointCount += 1;
  }

  step(deltaSeconds) {
    this.accumulator = (this.accumulator || 0) + Math.min(deltaSeconds, 0.1);
    const dt = this.world.timestep;
    while (this.accumulator >= dt) {
      this.world.step();
      this.elapsed += dt;
      this.accumulator -= dt;
    }
    this.sync();
  }

  sync() {
    for (const { part, body } of this.entries) {
      const t = body.translation();
      const r = body.rotation();
      part.position.set(t.x / SCALE, t.y / SCALE, t.z / SCALE);
      part.quaternion.set(r.x, r.y, r.z, r.w);
      part.updateMatrixWorld(true);
    }
  }

  // Kicks the whole assembly sideways (direction in world space, speed in mm/s).
  push(direction, speedMmPerSecond) {
    const unit = direction.clone().normalize();
    for (const { body } of this.entries) {
      const v = body.linvel();
      body.setLinvel({ x: v.x + unit.x * speedMmPerSecond * SCALE, y: v.y + unit.y * speedMmPerSecond * SCALE, z: v.z + unit.z * speedMmPerSecond * SCALE }, true);
    }
  }

  getState() {
    let totalGrams = 0;
    const com = new THREE.Vector3();
    const velocity = new THREE.Vector3();
    let kinetic = 0;
    let potential = 0;
    const perPart = [];
    for (const entry of this.entries) {
      const { body, massGrams } = entry;
      const kg = massGrams / 1000;
      const c = body.worldCom();
      const v = body.linvel();
      const w = body.angvel();
      const inertia = body.principalInertia();
      const meanInertia = (inertia.x + inertia.y + inertia.z) / 3;
      kinetic += 0.5 * kg * (v.x * v.x + v.y * v.y + v.z * v.z) + 0.5 * meanInertia * (w.x * w.x + w.y * w.y + w.z * w.z);
      potential += kg * GRAVITY * this.gravityScale * Math.max(0, c.y - this.groundY * SCALE);
      totalGrams += massGrams;
      com.x += c.x * massGrams; com.y += c.y * massGrams; com.z += c.z * massGrams;
      velocity.x += v.x * massGrams; velocity.y += v.y * massGrams; velocity.z += v.z * massGrams;
      perPart.push({ part: entry.part, massGrams, share: massGrams / this.maxMass });
    }
    com.divideScalar(totalGrams).divideScalar(SCALE);
    velocity.divideScalar(totalGrams).divideScalar(SCALE);

    const contacts = [];
    for (const { part, hull } of this.entries) {
      const matrix = part.matrixWorld;
      const point = new THREE.Vector3();
      for (let i = 0; i < hull.length; i += 3) {
        point.set(hull[i] / part.scale.x, hull[i + 1] / part.scale.y, hull[i + 2] / part.scale.z).applyMatrix4(matrix);
        if (point.y <= this.groundY + CONTACT_TOLERANCE_MM) contacts.push([point.x, point.z]);
      }
    }
    const weightNewtons = (totalGrams / 1000) * GRAVITY * this.gravityScale;
    const support = analyzeSupport(contacts, [com.x, com.z], weightNewtons);
    const speed = velocity.length();
    let status = support.status;
    if (status === 'stable' && speed > 25) status = 'settling';
    return {
      time: this.elapsed,
      totalGrams,
      com,
      comHeight: com.y - this.groundY,
      speed,
      kinetic,
      potential,
      weightNewtons,
      support,
      status,
      perPart,
      assumedMassParts: this.entries.filter((entry) => entry.assumedMass).length,
    };
  }

  dispose() {
    this.world.free();
    this.entries.length = 0;
  }
}
