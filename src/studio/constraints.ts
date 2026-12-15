// Constraints (Blender-style): bone constraints solved in pose space (IK with CCD or FABRIK, Copy
// Rotation / Location / Transforms, Track To, Damped Track, Limit Rotation / Location) and object
// constraints (Child Of, Track To, Follow Path, Copy Transforms, Limit Location …). Results are
// computed on the fly (depsgraph.ts) and never written into the stored pose / transform.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { boneLength, IDENTITY_POSE, restMatrix, sortedBones, boneFrames } from './rig';
import { curveAt } from './curves';
import type { ArmatureData, BonePose, StudioObject } from './types';
import type { Axis, Constraint, ConstraintType, CurveData } from './rigTypes';
import type { V3 } from './mesh/poly';

let cid = 0;
const newId = () => `c${Date.now().toString(36)}${(cid++).toString(36)}`;

export const CONSTRAINT_LABEL: Record<ConstraintType, string> = {
  ik: 'Inverse Kinematics', copyRotation: 'Copy Rotation', copyLocation: 'Copy Location', copyTransforms: 'Copy Transforms',
  trackTo: 'Track To', dampedTrack: 'Damped Track', limitRotation: 'Limit Rotation', limitLocation: 'Limit Location',
  childOf: 'Child Of', followPath: 'Follow Path',
};
export const BONE_CONSTRAINTS: ConstraintType[] = ['ik', 'copyRotation', 'copyLocation', 'copyTransforms', 'trackTo', 'dampedTrack', 'limitRotation', 'limitLocation', 'childOf'];
export const OBJECT_CONSTRAINTS: ConstraintType[] = ['childOf', 'trackTo', 'dampedTrack', 'followPath', 'copyTransforms', 'copyLocation', 'copyRotation', 'limitLocation', 'limitRotation'];

export function newConstraint(type: ConstraintType, owner: 'bone' | 'object' = 'object'): Constraint {
  const c: Constraint = { id: newId(), type, name: CONSTRAINT_LABEL[type], enabled: true, influence: 1 };
  if (type === 'ik') Object.assign(c, { chain: 2, iterations: 50, solver: 'ccd', useTail: true, poleAngle: 0 });
  if (type === 'copyRotation' || type === 'copyLocation') Object.assign(c, { axes: [true, true, true], offset: false });
  if (type === 'trackTo') Object.assign(c, owner === 'bone' ? { trackAxis: '+Y', upAxis: '+Z' } : { trackAxis: '-Z', upAxis: '+Y' });
  if (type === 'dampedTrack') Object.assign(c, { trackAxis: owner === 'bone' ? '+Y' : '-Z' });
  if (type === 'limitRotation') Object.assign(c, { useMin: [false, false, false], useMax: [false, false, false], min: [0, 0, 0], max: [0, 0, 0] });
  if (type === 'limitLocation') Object.assign(c, { useMin: [false, false, false], useMax: [false, false, false], min: [0, 0, 0], max: [0, 0, 0] });
  if (type === 'followPath') Object.assign(c, { offsetFactor: 0, followCurve: true, forwardAxis: '+Y', animate: true, duration: 100 });
  return c;
}

// ---------------------------------------------------------------- matrix helpers

const AXIS: Record<Axis, [number, number]> = { '+X': [0, 1], '-X': [0, -1], '+Y': [1, 1], '-Y': [1, -1], '+Z': [2, 1], '-Z': [2, -1] };
export const axisVec = (a: Axis): Vector3 => { const [i, s] = AXIS[a]; const v = new Vector3(); v.setComponent(i, s); return v; };

interface TRS { p: Vector3; q: Quaternion; s: Vector3 }
export const trs = (m: Matrix4): TRS => { const p = new Vector3(), q = new Quaternion(), s = new Vector3(); m.decompose(p, q, s); return { p, q, s }; };
const compose = (t: TRS) => new Matrix4().compose(t.p, t.q, t.s);

/** Interpolates two transforms (location / scale linearly, rotation spherically). */
export function blendMatrix(a: Matrix4, b: Matrix4, t: number): Matrix4 {
  if (t >= 1) return b.clone();
  if (t <= 0) return a.clone();
  const A = trs(a), B = trs(b);
  return compose({ p: A.p.lerp(B.p, t), q: A.q.slerp(B.q, t), s: A.s.lerp(B.s, t) });
}

/** Rotation that points `track` at `dir` with `up` as close as possible to world `worldUp`. */
export function trackRotation(dir: Vector3, track: Axis, up: Axis, worldUp = new Vector3(0, 0, 1)): Quaternion {
  const [i, si] = AXIS[track];
  let [j, sj] = AXIS[up];
  if (j === i) { j = (i + 1) % 3; sj = 1; }
  const k = 3 - i - j;
  const F = dir.clone().normalize();
  let U = worldUp.clone().addScaledVector(F, -worldUp.dot(F));
  if (U.lengthSq() < 1e-10) { const alt = Math.abs(F.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0); U = alt.addScaledVector(F, -alt.dot(F)); }
  U.normalize();
  const cols: Vector3[] = [new Vector3(), new Vector3(), new Vector3()];
  cols[i] = F.clone().multiplyScalar(si);
  cols[j] = U.clone().multiplyScalar(sj);
  const cyclic = (j === (i + 1) % 3);
  cols[k] = new Vector3().crossVectors(cols[i]!, cols[j]!).multiplyScalar(cyclic ? 1 : -1);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(cols[0]!, cols[1]!, cols[2]!));
}

function clampEuler(e: Euler, c: Constraint): Euler {
  const r = [e.x, e.y, e.z];
  for (let a = 0; a < 3; a++) {
    if (c.useMin?.[a]) r[a] = Math.max(r[a]!, c.min?.[a] ?? 0);
    if (c.useMax?.[a]) r[a] = Math.min(r[a]!, c.max?.[a] ?? 0);
  }
  return new Euler(r[0], r[1], r[2], 'XYZ');
}
function clampVec(v: Vector3, c: Constraint): Vector3 {
  const r = [v.x, v.y, v.z];
  for (let a = 0; a < 3; a++) {
    if (c.useMin?.[a]) r[a] = Math.max(r[a]!, c.min?.[a] ?? 0);
    if (c.useMax?.[a]) r[a] = Math.min(r[a]!, c.max?.[a] ?? 0);
  }
  return new Vector3(r[0], r[1], r[2]);
}

/**
 * Applies one constraint to the owner matrix `M` (world space for objects, armature space for bones)
 * with the target matrix `T` in the same space. Returns null when it has nothing to do.
 */
export function applyConstraint(c: Constraint, M: Matrix4, T: Matrix4 | null, extra: { curve?: { world: Matrix4; data: CurveData }; frame?: number; start?: number } = {}): Matrix4 | null {
  const own = trs(M);
  switch (c.type) {
    case 'copyLocation': {
      if (!T) return null;
      const t = trs(T).p;
      const ax = c.axes ?? [true, true, true];
      const p = own.p.clone();
      for (let a = 0; a < 3; a++) if (ax[a]) p.setComponent(a, c.offset ? p.getComponent(a) + t.getComponent(a) : t.getComponent(a));
      return compose({ ...own, p });
    }
    case 'copyRotation': {
      if (!T) return null;
      const tq = trs(T).q;
      const ax = c.axes ?? [true, true, true];
      if (ax[0] && ax[1] && ax[2]) return compose({ ...own, q: tq.clone() });
      const eo = new Euler().setFromQuaternion(own.q, 'XYZ'), et = new Euler().setFromQuaternion(tq, 'XYZ');
      const e = new Euler(ax[0] ? et.x : eo.x, ax[1] ? et.y : eo.y, ax[2] ? et.z : eo.z, 'XYZ');
      return compose({ ...own, q: new Quaternion().setFromEuler(e) });
    }
    case 'copyTransforms':
      return T ? T.clone() : null;
    case 'trackTo': {
      if (!T) return null;
      const d = trs(T).p.sub(own.p);
      if (d.lengthSq() < 1e-12) return null;
      return compose({ ...own, q: trackRotation(d, c.trackAxis ?? '-Z', c.upAxis ?? '+Y') });
    }
    case 'dampedTrack': {
      if (!T) return null;
      const d = trs(T).p.sub(own.p);
      if (d.lengthSq() < 1e-12) return null;
      const cur = axisVec(c.trackAxis ?? '+Y').applyQuaternion(own.q).normalize();
      const q = new Quaternion().setFromUnitVectors(cur, d.normalize()).multiply(own.q);
      return compose({ ...own, q });
    }
    case 'limitLocation':
      return compose({ ...own, p: clampVec(own.p, c) });
    case 'limitRotation':
      return compose({ ...own, q: new Quaternion().setFromEuler(clampEuler(new Euler().setFromQuaternion(own.q, 'XYZ'), c)) });
    case 'childOf': {
      if (!T) return null;
      const inv = c.inverse && c.inverse.length === 16 ? new Matrix4().fromArray(c.inverse) : new Matrix4();
      return T.clone().multiply(inv).multiply(M);
    }
    case 'followPath': {
      const cv = extra.curve;
      if (!cv || cv.data.points.length < 2) return null;
      const anim = c.animate ? ((extra.frame ?? 1) - (extra.start ?? 1)) / Math.max(1, c.duration ?? 100) : 0;
      const { point, tangent } = curveAt(cv.data, (c.offsetFactor ?? 0) + anim);
      const R = new Matrix4();
      if (c.followCurve) {
        const tw = new Vector3(...tangent);
        R.makeRotationFromQuaternion(trackRotation(tw, c.forwardAxis ?? '+Y', '+Z'));
      }
      return cv.world.clone().multiply(new Matrix4().makeTranslation(point[0], point[1], point[2])).multiply(R).multiply(M);
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- bones

export interface PoseResolver {
  /** Evaluated world matrix of an object (null when missing or in a cycle). */
  world: (id: string) => Matrix4 | null;
  /** World matrix of a bone of another armature (final pose). */
  bone: (armId: string, boneId: string) => Matrix4 | null;
  /** Curve data of an object (Follow Path). */
  curve?: (id: string) => CurveData | null;
  frame?: number;
  start?: number;
}

const poseLocal = (p: BonePose) => new Matrix4().compose(new Vector3(...p.loc), new Quaternion().setFromEuler(new Euler(...p.rot, 'XYZ')), new Vector3(...p.scale));
function toPose(local: Matrix4): BonePose {
  const t = trs(local);
  const e = new Euler().setFromQuaternion(t.q, 'XYZ');
  return { loc: [t.p.x, t.p.y, t.p.z], rot: [e.x, e.y, e.z], scale: [t.s.x, t.s.y, t.s.z] };
}

export const hasBoneConstraints = (arm: ArmatureData) => arm.bones.some((b) => b.constraints?.some((c) => c.enabled));

/** Bones of an IK chain, tip first. */
export function ikChain(arm: ArmatureData, tipId: string, length: number): string[] {
  const byId = new Map(arm.bones.map((b) => [b.id, b]));
  const out: string[] = [];
  let b = byId.get(tipId);
  while (b && (length <= 0 || out.length < length) && out.length < 256) {
    out.push(b.id);
    b = b.parent ? byId.get(b.parent) : undefined;
  }
  return out;
}

/**
 * Final pose of an armature with its bone constraints: non-IK constraints parents-first, then each IK
 * chain solved (CCD or FABRIK) with limits, pole target and influence.
 */
export function solvePose(arm: ArmatureData, selfId: string, armWorld: Matrix4, r: PoseResolver): Record<string, BonePose> {
  if (!hasBoneConstraints(arm)) return arm.pose;
  const pose: Record<string, BonePose> = { ...arm.pose };
  const armInv = armWorld.clone().invert();
  const rest = new Map<string, Matrix4>();
  const posed = new Map<string, Matrix4>();
  const byId = new Map(arm.bones.map((b) => [b.id, b]));
  const parentFrame = (id: string): Matrix4 => {
    const b = byId.get(id)!;
    const R = rest.get(id) ?? restMatrix(b);
    if (b.parent && posed.has(b.parent)) return posed.get(b.parent)!.clone().multiply(rest.get(b.parent)!.clone().invert()).multiply(R);
    return R.clone();
  };
  /** Target matrix in armature space. */
  const target = (obj: string | undefined, sub: string | undefined): Matrix4 | null => {
    if (!obj || obj === selfId) {
      if (!sub || !byId.has(sub)) return null;
      return posed.get(sub)?.clone() ?? boneFrames(arm, pose).posed.get(sub)!.clone();
    }
    const W = sub ? r.bone(obj, sub) : r.world(obj);
    return W ? armInv.clone().multiply(W) : null;
  };
  // pass 1: constraints other than IK, parents first
  for (const b of sortedBones(arm)) {
    const R = restMatrix(b);
    rest.set(b.id, R);
    const A = parentFrame(b.id);
    let P = A.clone().multiply(poseLocal(pose[b.id] ?? IDENTITY_POSE));
    const cs = (b.constraints ?? []).filter((c) => c.enabled && c.type !== 'ik' && c.influence > 0);
    if (cs.length) {
      for (const c of cs) {
        let P2: Matrix4 | null;
        if (c.type === 'limitRotation' || c.type === 'limitLocation') {
          // limits work on the bone's own (local) channels, like Blender's Local Space
          const p = toPose(A.clone().invert().multiply(P));
          if (c.type === 'limitRotation') { const e = clampEuler(new Euler(...p.rot, 'XYZ'), c); p.rot = [e.x, e.y, e.z]; }
          else { const v = clampVec(new Vector3(...p.loc), c); p.loc = [v.x, v.y, v.z]; }
          P2 = A.clone().multiply(poseLocal(p));
        } else {
          P2 = applyConstraint(c, P, target(c.target, c.subtarget));
        }
        if (P2) P = blendMatrix(P, P2, c.influence);
      }
      pose[b.id] = toPose(A.clone().invert().multiply(P));
    }
    posed.set(b.id, P);
  }
  // pass 2: IK chains
  for (const b of arm.bones) {
    for (const c of b.constraints ?? []) {
      if (!c.enabled || c.type !== 'ik' || c.influence <= 0) continue;
      const T = target(c.target, c.subtarget);
      if (!T) continue;
      const goal = new Vector3().setFromMatrixPosition(T);
      const chain = ikChain(arm, b.id, c.chain ?? 2);
      const before = chain.map((id) => (pose[id] ?? IDENTITY_POSE).rot);
      solveChain(arm, pose, chain, goal, c);
      // pole target: turn the chain about the root → goal line so the bend points at the pole
      if (c.pole && chain.length >= 2) {
        const PT = target(c.pole, c.poleSub);
        if (PT) alignPole(arm, pose, chain, goal, new Vector3().setFromMatrixPosition(PT), c.poleAngle ?? 0);
      }
      if (c.influence < 1) {
        chain.forEach((id, k) => {
          const qa = new Quaternion().setFromEuler(new Euler(...before[k]!, 'XYZ'));
          const qb = new Quaternion().setFromEuler(new Euler(...(pose[id] ?? IDENTITY_POSE).rot, 'XYZ'));
          const e = new Euler().setFromQuaternion(qa.slerp(qb, c.influence), 'XYZ');
          pose[id] = { ...(pose[id] ?? IDENTITY_POSE), rot: [e.x, e.y, e.z] };
        });
      }
    }
  }
  return pose;
}

function effectorOf(arm: ArmatureData, posed: Map<string, Matrix4>, tip: string, useTail: boolean): Vector3 {
  const b = arm.bones.find((x) => x.id === tip)!;
  return new Vector3(0, useTail ? boneLength(b) : 0, 0).applyMatrix4(posed.get(tip)!);
}

/** Rotates one bone by a rotation `q` given in armature space (about its head). */
function rotateBone(arm: ArmatureData, pose: Record<string, BonePose>, posed: Map<string, Matrix4>, id: string, q: Quaternion) {
  const p = pose[id] ?? IDENTITY_POSE;
  const P = posed.get(id)!;
  const A = P.clone().multiply(poseLocal(p).invert());
  const qa = trs(A).q;
  const ql = new Quaternion().setFromEuler(new Euler(...p.rot, 'XYZ'));
  const nq = qa.clone().invert().multiply(q).multiply(qa).multiply(ql).normalize();
  const e = new Euler().setFromQuaternion(nq, 'XYZ');
  let rot: V3 = [e.x, e.y, e.z];
  // a Limit Rotation on the bone also limits what IK may do
  const b = arm.bones.find((x) => x.id === id);
  for (const c of b?.constraints ?? []) if (c.enabled && c.type === 'limitRotation') { const ce = clampEuler(new Euler(...rot, 'XYZ'), c); rot = [ce.x, ce.y, ce.z]; }
  pose[id] = { ...p, rot };
}

function solveChain(arm: ArmatureData, pose: Record<string, BonePose>, chain: string[], goal: Vector3, c: Constraint) {
  const iters = Math.max(1, Math.min(500, Math.round(c.iterations ?? 50)));
  const useTail = c.useTail !== false;
  const tip = chain[0]!;
  const tol = 1e-4;
  // a straight chain cannot bend toward a goal on its own line: give it a slight bend first
  // (Blender relies on a pre-bent rest pose; the pole target then picks the final direction)
  if (chain.length >= 2) {
    const F = boneFrames(arm, pose).posed;
    const dirs = chain.map((id) => new Vector3(0, 1, 0).transformDirection(F.get(id)!));
    const straight = dirs.every((d) => Math.abs(d.dot(dirs[0]!)) > 0.99999) && effectorOf(arm, F, tip, useTail).distanceTo(goal) > tol;
    if (straight) {
      // root swings one way, the joints above fold back: a knee
      const axis = new Vector3(1, 0, 0).transformDirection(F.get(chain[chain.length - 1]!)!);
      chain.forEach((id, k) => {
        const P = boneFrames(arm, pose).posed;
        rotateBone(arm, pose, P, id, new Quaternion().setFromAxisAngle(axis, k === chain.length - 1 ? 0.1 : -0.2));
      });
    }
  }
  if ((c.solver ?? 'ccd') === 'fabrik') {
    // FABRIK on joint positions, then rotate each bone (root first) onto its solved direction
    const bones = useTail ? [...chain].reverse() : [...chain.slice(1)].reverse();
    if (!bones.length) return;
    for (let it = 0; it < iters; it++) {
      const F = boneFrames(arm, pose).posed;
      const joints = bones.map((id) => new Vector3().setFromMatrixPosition(F.get(id)!));
      joints.push(effectorOf(arm, F, tip, useTail));
      if (joints[joints.length - 1]!.distanceTo(goal) < tol) break;
      const L = joints.slice(1).map((j, k) => j.distanceTo(joints[k]!));
      const root = joints[0]!.clone();
      const n = joints.length;
      // backward
      joints[n - 1] = goal.clone();
      for (let k = n - 2; k >= 0; k--) { const d = joints[k]!.clone().sub(joints[k + 1]!).normalize(); joints[k] = joints[k + 1]!.clone().addScaledVector(d, L[k]!); }
      // forward
      joints[0] = root;
      for (let k = 1; k < n; k++) { const d = joints[k]!.clone().sub(joints[k - 1]!).normalize(); joints[k] = joints[k - 1]!.clone().addScaledVector(d, L[k - 1]!); }
      // rotations from the solved joints
      for (let k = 0; k < bones.length; k++) {
        const P2 = boneFrames(arm, pose).posed;
        const head = new Vector3().setFromMatrixPosition(P2.get(bones[k]!)!);
        const next = k + 1 < bones.length ? new Vector3().setFromMatrixPosition(P2.get(bones[k + 1]!)!) : effectorOf(arm, P2, tip, useTail);
        const cur = next.sub(head);
        const want = joints[k + 1]!.clone().sub(joints[k]!);
        if (cur.lengthSq() < 1e-12 || want.lengthSq() < 1e-12) continue;
        rotateBone(arm, pose, P2, bones[k]!, new Quaternion().setFromUnitVectors(cur.normalize(), want.normalize()));
      }
    }
    return;
  }
  // CCD: from the tip bone up to the root, turn each bone so the end points at the goal
  for (let it = 0; it < iters; it++) {
    for (let j = useTail ? 0 : 1; j < chain.length; j++) {
      const F = boneFrames(arm, pose).posed;
      const eff = effectorOf(arm, F, tip, useTail);
      const pivot = new Vector3().setFromMatrixPosition(F.get(chain[j]!)!);
      const v1 = eff.sub(pivot), v2 = goal.clone().sub(pivot);
      if (v1.lengthSq() < 1e-12 || v2.lengthSq() < 1e-12) continue;
      rotateBone(arm, pose, F, chain[j]!, new Quaternion().setFromUnitVectors(v1.normalize(), v2.normalize()));
    }
    const F = boneFrames(arm, pose).posed;
    if (effectorOf(arm, F, tip, useTail).distanceTo(goal) < tol) break;
  }
}

function alignPole(arm: ArmatureData, pose: Record<string, BonePose>, chain: string[], goal: Vector3, pole: Vector3, poleAngle: number) {
  const F = boneFrames(arm, pose).posed;
  const rootId = chain[chain.length - 1]!;
  const root = new Vector3().setFromMatrixPosition(F.get(rootId)!);
  const axis = goal.clone().sub(root);
  if (axis.lengthSq() < 1e-12) return;
  axis.normalize();
  const knee = new Vector3().setFromMatrixPosition(F.get(chain[chain.length - 2]!)!).sub(root);
  const pv = pole.clone().sub(root);
  knee.addScaledVector(axis, -knee.dot(axis));
  pv.addScaledVector(axis, -pv.dot(axis));
  if (knee.lengthSq() < 1e-12 || pv.lengthSq() < 1e-12) return;
  knee.normalize(); pv.normalize();
  const ang = Math.atan2(new Vector3().crossVectors(knee, pv).dot(axis), knee.dot(pv)) + poleAngle;
  rotateBone(arm, pose, F, rootId, new Quaternion().setFromAxisAngle(axis, ang));
}

// ---------------------------------------------------------------- objects

/** World matrix of an object after its constraints. */
export function constrainedWorld(o: StudioObject, base: Matrix4, r: PoseResolver): Matrix4 {
  let W = base.clone();
  for (const c of o.constraints ?? []) {
    if (!c.enabled || c.influence <= 0) continue;
    let W2: Matrix4 | null = null;
    if (c.type === 'followPath') {
      const data = c.target ? r.curve?.(c.target) : null;
      const cw = c.target ? r.world(c.target) : null;
      if (data && cw) W2 = applyConstraint(c, W, null, { curve: { world: cw, data }, frame: r.frame, start: r.start });
    } else if (c.type === 'limitLocation' || c.type === 'limitRotation') {
      W2 = applyConstraint(c, W, null);
    } else {
      const T = c.target ? (c.subtarget ? r.bone(c.target, c.subtarget) : r.world(c.target)) : null;
      W2 = applyConstraint(c, W, T);
    }
    if (W2) W = blendMatrix(W, W2, c.influence);
  }
  return W;
}

/** Child Of "Set inverse": keeps the object where it is when the constraint becomes active. */
export function childOfInverse(target: Matrix4): number[] {
  return target.clone().invert().toArray();
}
