import { Quaternion, Vector3 } from 'three';
import type {
  Assembly,
  AsmInstance,
  Connector,
  InstanceDof,
  Mate,
  MateField,
  MotionStudy,
  Pose,
  SolveResult,
  Vec3Like,
} from './types';

const V = (a: readonly number[]) => new Vector3(a[0], a[1], a[2]);
const Q = (a: readonly number[]) => new Quaternion(a[0], a[1], a[2], a[3]);
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
/** Angular residual weight (mm per rad) so translation and rotation Jacobians are well-conditioned. */
const W_ANG = 50;

/** Orthonormal basis (e1, e2) perpendicular to unit vector n. */
function orthoBasis(n: Vector3): { e1: Vector3; e2: Vector3 } {
  const ref = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  const e1 = new Vector3().crossVectors(n, ref).normalize();
  const e2 = new Vector3().crossVectors(n, e1).normalize();
  return { e1, e2 };
}

/** World origin + direction of a connector on a posed instance. */
export function frame(c: Connector, pose: Pose) {
  const q = Q(pose.q);
  const origin = V(c.origin).applyQuaternion(q).add(V(pose.pos));
  const dir = V(c.dir).applyQuaternion(q).normalize();
  return { origin, dir };
}

/** Sign (+1 or -1) between connector a.dir and connector b.dir when the mate is satisfied. */
export function mateDirSign(m: Pick<Mate, 'a' | 'b' | 'flip'>): 1 | -1 {
  const bothAxes = m.a.kind === 'axis' && m.b.kind === 'axis';
  return ((bothAxes ? 1 : -1) * (m.flip ? -1 : 1)) as 1 | -1;
}

/** Moves mate.b's instance so its connector meets mate.a's. Returns the new pose of b. */
export function placeB(m: Mate, poseA: Pose, poseB: Pose): Pose {
  const A = frame(m.a, poseA);
  const B = frame(m.b, poseB);
  const s = mateDirSign(m);

  // Ball mate: 3D origin coincidence only, preserve orientation completely.
  if (m.type === 'ball') {
    const q = Q(poseB.q);
    const rotatedOrigin = V(m.b.origin).applyQuaternion(q);
    const pos = A.origin.clone().sub(rotatedOrigin);
    return { pos: [pos.x, pos.y, pos.z], q: [q.x, q.y, q.z, q.w] };
  }

  // Perpendicular mate: make B.dir perpendicular to A.dir, pivoting on B.origin.
  if (m.type === 'perpendicular') {
    const proj = B.dir.clone().addScaledVector(A.dir, -B.dir.dot(A.dir));
    const t = proj.lengthSq() > 1e-10 ? proj.normalize() : orthoBasis(A.dir).e1.clone();
    if (m.flip) t.negate();
    const align = new Quaternion().setFromUnitVectors(B.dir, t);
    const q = align.multiply(Q(poseB.q)).normalize();
    const rotatedOrigin = V(m.b.origin).applyQuaternion(q);
    const pos = B.origin.clone().sub(rotatedOrigin);
    return { pos: [pos.x, pos.y, pos.z], q: [q.x, q.y, q.z, q.w] };
  }

  // Angle mate: set angle between A.dir and s * B.dir to m.angle (deg), preserving perpendicular hinge axis.
  if (m.type === 'angle') {
    const bs = B.dir.clone().multiplyScalar(s);
    const h = new Vector3().crossVectors(A.dir, bs);
    if (h.lengthSq() < 1e-10) h.copy(orthoBasis(A.dir).e1);
    else h.normalize();
    const tPerp = new Vector3().crossVectors(h, A.dir).normalize();
    const alpha = m.angle * DEG;
    const targetBs = A.dir
      .clone()
      .multiplyScalar(Math.cos(alpha))
      .addScaledVector(tPerp, Math.sin(alpha))
      .normalize();
    const target = targetBs.multiplyScalar(s);
    const align = new Quaternion().setFromUnitVectors(B.dir, target);
    const q = align.multiply(Q(poseB.q)).normalize();
    const rotatedOrigin = V(m.b.origin).applyQuaternion(q);
    const pos = B.origin.clone().sub(rotatedOrigin);
    return { pos: [pos.x, pos.y, pos.z], q: [q.x, q.y, q.z, q.w] };
  }

  // Faces oppose, axes line up
  const target = A.dir.clone().multiplyScalar(s);
  const align = new Quaternion().setFromUnitVectors(B.dir, target);
  let q = align.multiply(Q(poseB.q)).normalize();

  // Spin about the axis
  const spin = m.type === 'revolute' || m.type === 'cylindrical' || m.type === 'concentric' ? m.angle * DEG : 0;
  if (spin) q = new Quaternion().setFromAxisAngle(A.dir, spin).multiply(q).normalize();

  // Where b's connector origin ends up if only rotated about its own pose position
  const rotatedOrigin = V(m.b.origin).applyQuaternion(q);
  const gap = A.dir.clone().multiplyScalar(m.offset);
  let pos: Vector3;

  if (m.type === 'parallel') {
    // Rotation only: pivot on B's connector origin
    pos = B.origin.clone().sub(rotatedOrigin);
  } else if (
    m.type === 'planar' ||
    (m.type === 'coincident' && m.a.kind === 'plane' && m.b.kind === 'plane') ||
    (m.type === 'distance' && !(m.a.kind === 'axis' && m.b.kind === 'axis'))
  ) {
    // Slide freely in the plane: keep b's in-plane position, set its normal distance from a's plane
    const inPlane = B.origin.clone().sub(A.origin);
    inPlane.addScaledVector(A.dir, -inPlane.dot(A.dir));
    const wanted = A.origin.clone().add(inPlane).add(gap);
    pos = wanted.sub(rotatedOrigin);
  } else if (m.type === 'coincident' && m.a.kind === 'axis' && m.b.kind === 'axis') {
    // Collinear axes: preserve axial projection along A.dir, remove perpendicular offset
    const axial = B.origin.clone().sub(A.origin).dot(A.dir);
    const wanted = A.origin.clone().addScaledVector(A.dir, axial);
    pos = wanted.sub(rotatedOrigin);
  } else if (m.type === 'distance' && m.a.kind === 'axis' && m.b.kind === 'axis') {
    // Parallel axes at perpendicular distance |offset|
    const diff = B.origin.clone().sub(A.origin);
    const axial = diff.dot(A.dir);
    const perp = diff.clone().addScaledVector(A.dir, -axial);
    const perpDir = perp.lengthSq() > 1e-10 ? perp.normalize() : orthoBasis(A.dir).e1.clone();
    const wanted = A.origin.clone().addScaledVector(A.dir, axial).addScaledVector(perpDir, Math.abs(m.offset));
    pos = wanted.sub(rotatedOrigin);
  } else {
    // fastened / revolute / cylindrical / concentric / slider / coincident (mixed)
    pos = A.origin.clone().add(gap).sub(rotatedOrigin);
  }
  return { pos: [pos.x, pos.y, pos.z], q: [q.x, q.y, q.z, q.w] };
}

/**
 * Which numeric mate fields can be driven / limited / keyed.
 * Note: for `planar` / `distance`, `offset` is the normal distance (mm) along the plane normal;
 * in-plane sliding is free via dragging / base pose.
 */
export function mateFields(m: Pick<Mate, 'type'>): MateField[] {
  if (m.type === 'revolute' || m.type === 'angle') return ['angle'];
  if (m.type === 'cylindrical' || m.type === 'concentric') return ['angle', 'offset'];
  if (m.type === 'slider' || m.type === 'planar' || m.type === 'distance') return ['offset'];
  return [];
}

/** Value clamped into the mate's limits. */
export function clampField(m: Mate, field: MateField, v: number): number {
  const L = m.limits;
  if (!L) return v;
  const lo = field === 'angle' ? L.angleMin : L.offsetMin;
  const hi = field === 'angle' ? L.angleMax : L.offsetMax;
  if (lo !== undefined && Number.isFinite(lo) && v < lo) v = lo;
  if (hi !== undefined && Number.isFinite(hi) && v > hi) v = hi;
  return v;
}

/** Mate values after limits and relations (gear / rack / screw / linear); driven mates follow their drivers. */
export function effectiveValues(asm: Assembly): { values: Record<string, { angle: number; offset: number }>; atLimit: string[] } {
  const values: Record<string, { angle: number; offset: number }> = {};
  const limited = new Set<string>();
  const byId = new Map(asm.mates.map((m) => [m.id, m]));
  const set = (m: Mate, field: MateField, v: number) => {
    const c = clampField(m, field, v);
    if (Math.abs(c - v) > 1e-9) limited.add(m.id);
    values[m.id]![field] = c;
  };
  for (const m of asm.mates) {
    values[m.id] = { angle: m.angle, offset: m.offset };
    set(m, 'angle', m.angle);
    set(m, 'offset', m.offset);
  }
  const rels = (asm.relations ?? []).filter((r) => {
    if (r.driver === r.driven) return false;
    const drv = byId.get(r.driver), drn = byId.get(r.driven);
    return !!drv && !!drn && !drv.suppressed && !drn.suppressed;
  });
  // a few passes so chains (gear → gear → rack) settle in any order
  for (let pass = 0; pass < Math.max(1, rels.length); pass++) {
    for (const r of rels) {
      const d = values[r.driver]!, dm = byId.get(r.driven)!;
      const sgn = r.reverse ? -1 : 1;
      if (r.type === 'gear') set(dm, 'angle', -r.ratio * d.angle * sgn);
      else if (r.type === 'rack') set(dm, 'offset', d.angle * DEG * r.ratio * sgn);
      else if (r.type === 'screw') set(dm, 'offset', (d.angle / 360) * r.ratio * sgn);
      else set(dm, 'offset', r.ratio * d.offset * sgn);
    }
  }
  return { values, atLimit: [...limited] };
}

const smooth = (x: number) => x * x * (3 - 2 * x);
/** Value of a motion track at time t (keys sorted by time; held before the first / after the last). */
export function trackValue(keys: Array<{ t: number; v: number }>, t: number, ease: MotionStudy['ease'] = 'linear'): number | null {
  if (!keys.length) return null;
  const k = [...keys].sort((a, b) => a.t - b.t);
  if (t <= k[0]!.t) return k[0]!.v;
  for (let i = 0; i + 1 < k.length; i++) {
    const a = k[i]!, b = k[i + 1]!;
    if (t <= b.t) {
      const u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
      return a.v + (b.v - a.v) * (ease === 'smooth' ? smooth(u) : u);
    }
  }
  return k[k.length - 1]!.v;
}

/** The assembly with every motion-driven mate set to its value at time t. */
export function assemblyAt(asm: Assembly, t: number): Assembly {
  const mo = asm.motion;
  if (!mo || !mo.tracks.length) return asm;
  const patch = new Map<string, Partial<Mate>>();
  for (const tr of mo.tracks) {
    const v = trackValue(tr.keys, t, mo.ease);
    if (v === null) continue;
    patch.set(tr.mate, { ...(patch.get(tr.mate) ?? {}), [tr.field]: v });
  }
  return { ...asm, mates: asm.mates.map((m) => (patch.has(m.id) ? { ...m, ...patch.get(m.id) } : m)) };
}

/** Exploded-view step offsets at `progress` (0 = assembled, n = all n steps done; fractions animate a step). */
export function explodeOffsets(asm: Assembly, progress: number): Record<string, Vec3Like> {
  const out: Record<string, Vec3Like> = {};
  (asm.explodeSteps ?? []).forEach((st, i) => {
    const u = Math.max(0, Math.min(1, progress - i));
    if (u <= 0) return;
    const l = Math.hypot(st.dir[0], st.dir[1], st.dir[2]) || 1;
    for (const id of st.insts) {
      const o = out[id] ?? [0, 0, 0];
      out[id] = [o[0] + (st.dir[0] / l) * st.dist * u, o[1] + (st.dir[1] / l) * st.dist * u, o[2] + (st.dir[2] / l) * st.dist * u];
    }
  });
  return out;
}

// ============================================================================
// Simultaneous SE(3) Levenberg-Marquardt Rigid-Body Solver & Jacobian DOF
// ============================================================================

interface MateCache {
  mate: Mate;
  s: 1 | -1;
  dirLocalA: Vector3;
  dirLocalB: Vector3;
  e1LocalA: Vector3;
  e2LocalA: Vector3;
  uLocalB: Vector3;
  uZeroLocalA: Vector3;
  isTreeMate: boolean;
  angleDriven: boolean;
  offsetDriven: boolean;
}

/** Row of a sparse rigid-body Jacobian touching at most two instances (A and B). */
interface JacRow {
  r: number;
  ia: number; // -1 if fixed/anchor
  ib: number; // -1 if fixed/anchor
  // [vx, vy, vz, wx, wy, wz]
  ja0: number; ja1: number; ja2: number; ja3: number; ja4: number; ja5: number;
  jb0: number; jb1: number; jb2: number; jb3: number; jb4: number; jb5: number;
}

function isFieldDriven(asm: Assembly, m: Mate, field: MateField): boolean {
  if (field === 'angle') {
    if (Math.abs(m.angle) > 1e-9) return true;
    if ((asm.relations ?? []).some((r) => r.driven === m.id && r.type === 'gear')) return true;
    if ((asm.motion?.tracks ?? []).some((tr) => tr.mate === m.id && tr.field === 'angle' && tr.keys.length > 0)) return true;
    if (m.limits?.angleMin !== undefined && m.limits?.angleMax !== undefined && Math.abs(m.limits.angleMax - m.limits.angleMin) < 1e-6) return true;
    return false;
  }
  if (Math.abs(m.offset) > 1e-9) return true;
  if ((asm.relations ?? []).some((r) => r.driven === m.id && r.type !== 'gear')) return true;
  if ((asm.motion?.tracks ?? []).some((tr) => tr.mate === m.id && tr.field === 'offset' && tr.keys.length > 0)) return true;
  if (m.limits?.offsetMin !== undefined && m.limits?.offsetMax !== undefined && Math.abs(m.limits.offsetMax - m.limits.offsetMin) < 1e-6) return true;
  return false;
}

function buildMateCache(
  asm: Assembly,
  mates: Mate[],
  poses: Record<string, Pose>,
  byId: Map<string, AsmInstance>,
  treeMateIds: Set<string>,
): MateCache[] {
  return mates.map((m) => {
    const s = mateDirSign(m);
    const dirLocalA = V(m.a.dir).normalize();
    const dirLocalB = V(m.b.dir).normalize();
    const basisA = orthoBasis(dirLocalA);
    const uLocalB = orthoBasis(dirLocalB).e1;
    const isTreeMate = treeMateIds.has(m.id);

    // Compute zero-spin reference vector uZeroLocalA in A's local frame
    const pA = poses[m.a.inst]!;
    const pB = poses[m.b.inst]!;
    const qA = Q(pA.q);
    let qBRef: Quaternion;
    if (isTreeMate) {
      qBRef = Q(pB.q);
      const spin = m.type === 'revolute' || m.type === 'cylindrical' || m.type === 'concentric' ? m.angle * DEG : 0;
      if (spin) {
        const dAw = dirLocalA.clone().applyQuaternion(qA).normalize();
        qBRef = new Quaternion().setFromAxisAngle(dAw, -spin).multiply(qBRef).normalize();
      }
    } else {
      const bi = byId.get(m.b.inst)!;
      const refPose = placeB({ ...m, angle: 0 }, pA, { pos: bi.pos, q: bi.q });
      qBRef = Q(refPose.q);
    }
    const uBw = uLocalB.clone().applyQuaternion(qBRef);
    const uZeroLocalA = uBw.applyQuaternion(qA.clone().invert());
    uZeroLocalA.addScaledVector(dirLocalA, -uZeroLocalA.dot(dirLocalA));
    if (uZeroLocalA.lengthSq() < 1e-10) uZeroLocalA.copy(basisA.e1);
    else uZeroLocalA.normalize();

    return {
      mate: m,
      s,
      dirLocalA,
      dirLocalB,
      e1LocalA: basisA.e1,
      e2LocalA: basisA.e2,
      uLocalB,
      uZeroLocalA,
      isTreeMate,
      angleDriven: isFieldDriven(asm, m, 'angle'),
      offsetDriven: isFieldDriven(asm, m, 'offset'),
    };
  });
}

function pushPointGapRows(
  rows: JacRow[],
  ia: number,
  ib: number,
  pA: Vector3,
  pB: Vector3,
  rA: Vector3,
  rB: Vector3,
  dA: Vector3,
  offset: number,
) {
  const rx = pB.x - pA.x - offset * dA.x;
  const ry = pB.y - pA.y - offset * dA.y;
  const rz = pB.z - pA.z - offset * dA.z;
  const ax = rA.x + offset * dA.x;
  const ay = rA.y + offset * dA.y;
  const az = rA.z + offset * dA.z;
  // dR/dvB = +I, dR/dwB = -[rB]x, dR/dvA = -I, dR/dwA = +[rA + off*dA]x
  rows.push({
    r: rx, ia, ib,
    ja0: -1, ja1: 0, ja2: 0, ja3: 0, ja4: -az, ja5: ay,
    jb0: 1, jb1: 0, jb2: 0, jb3: 0, jb4: rB.z, jb5: -rB.y,
  });
  rows.push({
    r: ry, ia, ib,
    ja0: 0, ja1: -1, ja2: 0, ja3: az, ja4: 0, ja5: -ax,
    jb0: 0, jb1: 1, jb2: 0, jb3: -rB.z, jb4: 0, jb5: rB.x,
  });
  rows.push({
    r: rz, ia, ib,
    ja0: 0, ja1: 0, ja2: -1, ja3: -ay, ja4: ax, ja5: 0,
    jb0: 0, jb1: 0, jb2: 1, jb3: rB.y, jb4: -rB.x, jb5: 0,
  });
}

function pushDirAlignRows(rows: JacRow[], ia: number, ib: number, dA: Vector3, dB: Vector3, sign: number) {
  const bx = sign * dB.x;
  const by = sign * dB.y;
  const bz = sign * dB.z;
  // R = W * (s*dB - dA); dR/dwB = -W*[s*dB]x, dR/dwA = +W*[dA]x
  rows.push({
    r: W_ANG * (bx - dA.x), ia, ib,
    ja0: 0, ja1: 0, ja2: 0, ja3: 0, ja4: -W_ANG * dA.z, ja5: W_ANG * dA.y,
    jb0: 0, jb1: 0, jb2: 0, jb3: 0, jb4: W_ANG * bz, jb5: -W_ANG * by,
  });
  rows.push({
    r: W_ANG * (by - dA.y), ia, ib,
    ja0: 0, ja1: 0, ja2: 0, ja3: W_ANG * dA.z, ja4: 0, ja5: -W_ANG * dA.x,
    jb0: 0, jb1: 0, jb2: 0, jb3: -W_ANG * bz, jb4: 0, jb5: W_ANG * bx,
  });
  rows.push({
    r: W_ANG * (bz - dA.z), ia, ib,
    ja0: 0, ja1: 0, ja2: 0, ja3: -W_ANG * dA.y, ja4: W_ANG * dA.x, ja5: 0,
    jb0: 0, jb1: 0, jb2: 0, jb3: W_ANG * by, jb4: -W_ANG * bx, jb5: 0,
  });
}

function pushAxisProjRow(
  rows: JacRow[],
  ia: number,
  ib: number,
  posA: Vector3,
  pA: Vector3,
  pB: Vector3,
  rB: Vector3,
  uA: Vector3,
  targetVal: number,
) {
  const dx = pB.x - pA.x;
  const dy = pB.y - pA.y;
  const dz = pB.z - pA.z;
  const r = dx * uA.x + dy * uA.y + dz * uA.z - targetVal;
  // d/dwB = rB × uA; d/dwA = uA × (pB - posA)
  const wBx = rB.y * uA.z - rB.z * uA.y;
  const wBy = rB.z * uA.x - rB.x * uA.z;
  const wBz = rB.x * uA.y - rB.y * uA.x;
  const relx = pB.x - posA.x;
  const rely = pB.y - posA.y;
  const relz = pB.z - posA.z;
  const wAx = uA.y * relz - uA.z * rely;
  const wAy = uA.z * relx - uA.x * relz;
  const wAz = uA.x * rely - uA.y * relx;
  rows.push({
    r, ia, ib,
    ja0: -uA.x, ja1: -uA.y, ja2: -uA.z, ja3: wAx, ja4: wAy, ja5: wAz,
    jb0: uA.x, jb1: uA.y, jb2: uA.z, jb3: wBx, jb4: wBy, jb5: wBz,
  });
}

function pushDotAngleRow(
  rows: JacRow[],
  ia: number,
  ib: number,
  dA: Vector3,
  dB: Vector3,
  sign: number,
  cosTarget: number,
  weight: number,
) {
  const bx = sign * dB.x;
  const by = sign * dB.y;
  const bz = sign * dB.z;
  const r = weight * (dA.x * bx + dA.y * by + dA.z * bz - cosTarget);
  // d/dwA = w * (dA × b_s), d/dwB = -w * (dA × b_s)
  const cx = weight * (dA.y * bz - dA.z * by);
  const cy = weight * (dA.z * bx - dA.x * bz);
  const cz = weight * (dA.x * by - dA.y * bx);
  rows.push({
    r, ia, ib,
    ja0: 0, ja1: 0, ja2: 0, ja3: cx, ja4: cy, ja5: cz,
    jb0: 0, jb1: 0, jb2: 0, jb3: -cx, jb4: -cy, jb5: -cz,
  });
}

function pushSpinRow(
  rows: JacRow[],
  ia: number,
  ib: number,
  qA: Quaternion,
  qB: Quaternion,
  dA: Vector3,
  uZeroLocalA: Vector3,
  uLocalB: Vector3,
  angleRad: number,
) {
  const uA0 = uZeroLocalA.clone().applyQuaternion(qA).normalize();
  const vA0 = new Vector3().crossVectors(dA, uA0).normalize();
  const cPhi = Math.cos(angleRad);
  const sPhi = Math.sin(angleRad);
  const uT = uA0.clone().multiplyScalar(cPhi).addScaledVector(vA0, sPhi);
  const vT = new Vector3().crossVectors(dA, uT);
  const uB = uLocalB.clone().applyQuaternion(qB).normalize();
  const c = uB.dot(uT);
  const sn = uB.dot(vT);
  const r = W_ANG * Math.atan2(sn, c);
  const denom = Math.max(1e-8, c * c + sn * sn);
  const wx = (W_ANG / denom) * (c * vT.x - sn * uT.x);
  const wy = (W_ANG / denom) * (c * vT.y - sn * uT.y);
  const wz = (W_ANG / denom) * (c * vT.z - sn * uT.z);
  // d/dwB = uB × w, d/dwA = -(uB × w)
  const gx = uB.y * wz - uB.z * wy;
  const gy = uB.z * wx - uB.x * wz;
  const gz = uB.x * wy - uB.y * wx;
  rows.push({
    r, ia, ib,
    ja0: 0, ja1: 0, ja2: 0, ja3: -gx, ja4: -gy, ja5: -gz,
    jb0: 0, jb1: 0, jb2: 0, jb3: gx, jb4: gy, jb5: gz,
  });
}

/**
 * Evaluates residual vector & analytic Jacobian rows for all mates.
 * When `forDof` is true, emits the kinematic constraint Jacobian (unconstrained revolute/slider/etc.
 * keep their kinematic free DOFs while `fastened` locks 6 DOF and `slider` locks 5 DOF).
 */
function buildRows(
  caches: MateCache[],
  poses: Record<string, Pose>,
  idxOf: Map<string, number>,
  forDof: boolean,
): JacRow[] {
  const rows: JacRow[] = [];
  for (const mc of caches) {
    const m = mc.mate;
    const ia = idxOf.get(m.a.inst) ?? -1;
    const ib = idxOf.get(m.b.inst) ?? -1;
    if (ia < 0 && ib < 0) continue;

    const poseA = poses[m.a.inst]!;
    const poseB = poses[m.b.inst]!;
    const posA = V(poseA.pos);
    const posB = V(poseB.pos);
    const qA = Q(poseA.q);
    const qB = Q(poseB.q);
    const rA = V(m.a.origin).applyQuaternion(qA);
    const rB = V(m.b.origin).applyQuaternion(qB);
    const pA = posA.clone().add(rA);
    const pB = posB.clone().add(rB);
    const dA = mc.dirLocalA.clone().applyQuaternion(qA).normalize();
    const dB = mc.dirLocalB.clone().applyQuaternion(qB).normalize();

    switch (m.type) {
      case 'fastened':
        pushPointGapRows(rows, ia, ib, pA, pB, rA, rB, dA, m.offset);
        pushDirAlignRows(rows, ia, ib, dA, dB, mc.s);
        if (forDof || mc.isTreeMate) {
          pushSpinRow(rows, ia, ib, qA, qB, dA, mc.uZeroLocalA, mc.uLocalB, 0);
        }
        break;

      case 'coincident':
        pushDirAlignRows(rows, ia, ib, dA, dB, mc.s);
        if (m.a.kind === 'plane' && m.b.kind === 'plane') {
          pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, dA, m.offset);
        } else if (m.a.kind === 'axis' && m.b.kind === 'axis') {
          const e1 = mc.e1LocalA.clone().applyQuaternion(qA).normalize();
          const e2 = mc.e2LocalA.clone().applyQuaternion(qA).normalize();
          pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, e1, 0);
          pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, e2, 0);
        } else {
          pushPointGapRows(rows, ia, ib, pA, pB, rA, rB, dA, m.offset);
        }
        break;

      case 'revolute':
        pushPointGapRows(rows, ia, ib, pA, pB, rA, rB, dA, m.offset);
        pushDirAlignRows(rows, ia, ib, dA, dB, mc.s);
        if (!forDof && mc.angleDriven) {
          pushSpinRow(rows, ia, ib, qA, qB, dA, mc.uZeroLocalA, mc.uLocalB, m.angle * DEG);
        }
        break;

      case 'cylindrical':
      case 'concentric': {
        pushDirAlignRows(rows, ia, ib, dA, dB, mc.s);
        const e1 = mc.e1LocalA.clone().applyQuaternion(qA).normalize();
        const e2 = mc.e2LocalA.clone().applyQuaternion(qA).normalize();
        pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, e1, 0);
        pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, e2, 0);
        if (!forDof && mc.offsetDriven) {
          pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, dA, m.offset);
        }
        if (!forDof && mc.angleDriven) {
          pushSpinRow(rows, ia, ib, qA, qB, dA, mc.uZeroLocalA, mc.uLocalB, m.angle * DEG);
        }
        break;
      }

      case 'slider': {
        pushDirAlignRows(rows, ia, ib, dA, dB, mc.s);
        const e1 = mc.e1LocalA.clone().applyQuaternion(qA).normalize();
        const e2 = mc.e2LocalA.clone().applyQuaternion(qA).normalize();
        pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, e1, 0);
        pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, e2, 0);
        if (forDof) {
          // Prismatic joint locks rotation about the slide axis (1 free translational DOF).
          pushSpinRow(rows, ia, ib, qA, qB, dA, mc.uZeroLocalA, mc.uLocalB, 0);
        } else if (mc.offsetDriven) {
          pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, dA, m.offset);
        }
        break;
      }

      case 'planar':
        pushDirAlignRows(rows, ia, ib, dA, dB, mc.s);
        pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, dA, m.offset);
        break;

      case 'distance':
        pushDirAlignRows(rows, ia, ib, dA, dB, mc.s);
        if (m.a.kind === 'axis' && m.b.kind === 'axis') {
          const e1 = mc.e1LocalA.clone().applyQuaternion(qA).normalize();
          const e2 = mc.e2LocalA.clone().applyQuaternion(qA).normalize();
          const targetD = Math.abs(m.offset);
          if (targetD < 1e-6) {
            pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, e1, 0);
            pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, e2, 0);
          } else {
            const tmp: JacRow[] = [];
            pushAxisProjRow(tmp, ia, ib, posA, pA, pB, rB, e1, 0);
            pushAxisProjRow(tmp, ia, ib, posA, pA, pB, rB, e2, 0);
            const r1 = tmp[0]!, r2 = tmp[1]!;
            const rho = Math.hypot(r1.r, r2.r);
            const c1 = rho > 1e-6 ? r1.r / rho : 1;
            const c2 = rho > 1e-6 ? r2.r / rho : 0;
            rows.push({
              r: rho - targetD, ia, ib,
              ja0: c1 * r1.ja0 + c2 * r2.ja0, ja1: c1 * r1.ja1 + c2 * r2.ja1, ja2: c1 * r1.ja2 + c2 * r2.ja2,
              ja3: c1 * r1.ja3 + c2 * r2.ja3, ja4: c1 * r1.ja4 + c2 * r2.ja4, ja5: c1 * r1.ja5 + c2 * r2.ja5,
              jb0: c1 * r1.jb0 + c2 * r2.jb0, jb1: c1 * r1.jb1 + c2 * r2.jb1, jb2: c1 * r1.jb2 + c2 * r2.jb2,
              jb3: c1 * r1.jb3 + c2 * r2.jb3, jb4: c1 * r1.jb4 + c2 * r2.jb4, jb5: c1 * r1.jb5 + c2 * r2.jb5,
            });
          }
        } else {
          pushAxisProjRow(rows, ia, ib, posA, pA, pB, rB, dA, m.offset);
        }
        break;

      case 'parallel':
        pushDirAlignRows(rows, ia, ib, dA, dB, mc.s);
        break;

      case 'perpendicular':
        pushDotAngleRow(rows, ia, ib, dA, dB, 1, 0, W_ANG);
        break;

      case 'angle': {
        const alpha = m.angle * DEG;
        const sinA = Math.sin(alpha);
        const cosA = Math.cos(alpha);
        if (!forDof && Math.abs(sinA) < 1e-3) {
          pushDirAlignRows(rows, ia, ib, dA, dB, cosA >= 0 ? mc.s : -mc.s);
        } else {
          const w = W_ANG / Math.max(0.15, Math.abs(sinA));
          pushDotAngleRow(rows, ia, ib, dA, dB, mc.s, cosA, w);
        }
        break;
      }

      case 'ball':
        pushPointGapRows(rows, ia, ib, pA, pB, rA, rB, dA, 0);
        break;
    }
  }
  return rows;
}

/** Exact physical error of a mate at `poses`: linear gap (mm) and angular error (deg). */
function mateError(mc: MateCache, poses: Record<string, Pose>): { linMm: number; angDeg: number } {
  const m = mc.mate;
  const poseA = poses[m.a.inst]!;
  const poseB = poses[m.b.inst]!;
  const A = frame(m.a, poseA);
  const B = frame(m.b, poseB);
  const qA = Q(poseA.q);
  const qB = Q(poseB.q);
  const diff = B.origin.clone().sub(A.origin);
  const dotAligned = Math.max(-1, Math.min(1, A.dir.dot(B.dir) * mc.s));
  const alignDeg = Math.acos(dotAligned) * RAD;

  const spinErrDeg = () => {
    const uA0 = mc.uZeroLocalA.clone().applyQuaternion(qA).normalize();
    const vA0 = new Vector3().crossVectors(A.dir, uA0).normalize();
    const phi = m.angle * DEG;
    const uT = uA0.clone().multiplyScalar(Math.cos(phi)).addScaledVector(vA0, Math.sin(phi));
    const vT = new Vector3().crossVectors(A.dir, uT);
    const uB = mc.uLocalB.clone().applyQuaternion(qB).normalize();
    return Math.abs(Math.atan2(uB.dot(vT), uB.dot(uT))) * RAD;
  };

  switch (m.type) {
    case 'fastened':
      return {
        linMm: diff.clone().addScaledVector(A.dir, -m.offset).length(),
        angDeg: alignDeg,
      };
    case 'coincident':
      if (m.a.kind === 'plane' && m.b.kind === 'plane') {
        return { linMm: Math.abs(diff.dot(A.dir) - m.offset), angDeg: alignDeg };
      }
      if (m.a.kind === 'axis' && m.b.kind === 'axis') {
        const perp = diff.clone().addScaledVector(A.dir, -diff.dot(A.dir)).length();
        return { linMm: perp, angDeg: alignDeg };
      }
      return { linMm: diff.clone().addScaledVector(A.dir, -m.offset).length(), angDeg: alignDeg };
    case 'revolute':
      return {
        linMm: diff.clone().addScaledVector(A.dir, -m.offset).length(),
        angDeg: Math.max(alignDeg, mc.angleDriven ? spinErrDeg() : 0),
      };
    case 'cylindrical':
    case 'concentric': {
      const perp = diff.clone().addScaledVector(A.dir, -diff.dot(A.dir)).length();
      const axial = mc.offsetDriven ? Math.abs(diff.dot(A.dir) - m.offset) : 0;
      return {
        linMm: Math.hypot(perp, axial),
        angDeg: Math.max(alignDeg, mc.angleDriven ? spinErrDeg() : 0),
      };
    }
    case 'slider': {
      const perp = diff.clone().addScaledVector(A.dir, -diff.dot(A.dir)).length();
      const axial = mc.offsetDriven ? Math.abs(diff.dot(A.dir) - m.offset) : 0;
      return { linMm: Math.hypot(perp, axial), angDeg: alignDeg };
    }
    case 'planar':
      return { linMm: Math.abs(diff.dot(A.dir) - m.offset), angDeg: alignDeg };
    case 'distance':
      if (m.a.kind === 'axis' && m.b.kind === 'axis') {
        const perp = diff.clone().addScaledVector(A.dir, -diff.dot(A.dir)).length();
        return { linMm: Math.abs(perp - Math.abs(m.offset)), angDeg: alignDeg };
      }
      return { linMm: Math.abs(diff.dot(A.dir) - m.offset), angDeg: alignDeg };
    case 'parallel':
      return { linMm: 0, angDeg: alignDeg };
    case 'perpendicular': {
      const d = Math.max(-1, Math.min(1, A.dir.dot(B.dir)));
      return { linMm: 0, angDeg: Math.abs(Math.acos(d) * RAD - 90) };
    }
    case 'angle': {
      const targetDeg = Math.acos(Math.max(-1, Math.min(1, Math.cos(m.angle * DEG)))) * RAD;
      return { linMm: 0, angDeg: Math.abs(alignDeg - targetDeg) };
    }
    case 'ball':
      return { linMm: diff.length(), angDeg: 0 };
  }
}

/** Solves a symmetric positive-definite linear system A*x = b (Cholesky with Gaussian pivot fallback). */
function solveLinear(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const L = new Float64Array(n * n);
  let choleskyOk = true;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = A[i * n + j]!;
      for (let k = 0; k < j; k++) sum -= L[i * n + k]! * L[j * n + k]!;
      if (i === j) {
        if (sum <= 1e-14) { choleskyOk = false; break; }
        L[i * n + j] = Math.sqrt(sum);
      } else {
        L[i * n + j] = sum / L[j * n + j]!;
      }
    }
    if (!choleskyOk) break;
  }
  if (choleskyOk) {
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let sum = b[i]!;
      for (let k = 0; k < i; k++) sum -= L[i * n + k]! * y[k]!;
      y[i] = sum / L[i * n + i]!;
    }
    const x = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let sum = y[i]!;
      for (let k = i + 1; k < n; k++) sum -= L[k * n + i]! * x[k]!;
      x[i] = sum / L[i * n + i]!;
    }
    return x;
  }
  // Fallback: Gaussian elimination with partial pivoting
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col * n + col]!);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r * n + col]!);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-14) return null;
    if (piv !== col) {
      for (let k = col; k < n; k++) {
        const t = M[col * n + k]!;
        M[col * n + k] = M[piv * n + k]!;
        M[piv * n + k] = t;
      }
      const tr = rhs[col]!; rhs[col] = rhs[piv]!; rhs[piv] = tr;
    }
    const diag = M[col * n + col]!;
    for (let r = col + 1; r < n; r++) {
      const f = M[r * n + col]! / diag;
      if (f === 0) continue;
      for (let k = col + 1; k < n; k++) M[r * n + k]! -= f * M[col * n + k]!;
      rhs[r]! -= f * rhs[col]!;
    }
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = rhs[i]!;
    for (let k = i + 1; k < n; k++) sum -= M[i * n + k]! * x[k]!;
    x[i] = sum / M[i * n + i]!;
  }
  return x;
}

/** Applies world-frame SE(3) twist increments [vx, vy, vz, wx, wy, wz] per movable instance. */
function applyTwist(
  poses: Record<string, Pose>,
  movableIds: string[],
  dx: Float64Array,
): Record<string, Pose> {
  const next: Record<string, Pose> = { ...poses };
  for (let k = 0; k < movableIds.length; k++) {
    const id = movableIds[k]!;
    const p = poses[id]!;
    const o = k * 6;
    const vx = dx[o]!, vy = dx[o + 1]!, vz = dx[o + 2]!;
    let wx = dx[o + 3]!, wy = dx[o + 4]!, wz = dx[o + 5]!;
    const wNorm = Math.hypot(wx, wy, wz);
    // Clamp per-step rotation to <= 0.5 rad (~28.6°) so linearization stays accurate
    if (wNorm > 0.5) {
      const sc = 0.5 / wNorm;
      wx *= sc; wy *= sc; wz *= sc;
    }
    const q = Q(p.q);
    const theta = Math.hypot(wx, wy, wz);
    if (theta > 1e-12) {
      const dq = new Quaternion().setFromAxisAngle(new Vector3(wx / theta, wy / theta, wz / theta), theta);
      q.premultiply(dq).normalize();
    }
    next[id] = {
      pos: [p.pos[0] + vx, p.pos[1] + vy, p.pos[2] + vz],
      q: [q.x, q.y, q.z, q.w],
    };
  }
  return next;
}

function accumulateNormalEq(rows: JacRow[], n: number): { H: Float64Array; g: Float64Array; cost: number; rms: number } {
  const H = new Float64Array(n * n);
  const g = new Float64Array(n);
  let sumSq = 0;
  const ja = [0, 0, 0, 0, 0, 0];
  const jb = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const r = row.r;
    sumSq += r * r;
    const ia = row.ia;
    const ib = row.ib;
    if (ia >= 0) {
      ja[0] = row.ja0; ja[1] = row.ja1; ja[2] = row.ja2; ja[3] = row.ja3; ja[4] = row.ja4; ja[5] = row.ja5;
      const oa = ia * 6;
      for (let p = 0; p < 6; p++) {
        const jp = ja[p]!;
        if (jp === 0) continue;
        g[oa + p]! += jp * r;
        const rowOff = (oa + p) * n;
        for (let q = 0; q < 6; q++) H[rowOff + oa + q]! += jp * ja[q]!;
      }
    }
    if (ib >= 0) {
      jb[0] = row.jb0; jb[1] = row.jb1; jb[2] = row.jb2; jb[3] = row.jb3; jb[4] = row.jb4; jb[5] = row.jb5;
      const ob = ib * 6;
      for (let p = 0; p < 6; p++) {
        const jp = jb[p]!;
        if (jp === 0) continue;
        g[ob + p]! += jp * r;
        const rowOff = (ob + p) * n;
        for (let q = 0; q < 6; q++) H[rowOff + ob + q]! += jp * jb[q]!;
      }
    }
    if (ia >= 0 && ib >= 0) {
      const oa = ia * 6;
      const ob = ib * 6;
      for (let p = 0; p < 6; p++) {
        const jp = ja[p]!;
        if (jp === 0) continue;
        const rowOffA = (oa + p) * n;
        for (let q = 0; q < 6; q++) {
          const val = jp * jb[q]!;
          if (val === 0) continue;
          H[rowOffA + ob + q]! += val;
          H[(ob + q) * n + oa + p]! += val;
        }
      }
    }
  }
  const rms = rows.length ? Math.sqrt(sumSq / rows.length) : 0;
  return { H, g, cost: 0.5 * sumSq, rms };
}

function runLevenbergMarquardt(
  caches: MateCache[],
  initPoses: Record<string, Pose>,
  movableIds: string[],
  maxIter = 40,
): { poses: Record<string, Pose>; rms: number } {
  const K = movableIds.length;
  const n = K * 6;
  if (n === 0 || caches.length === 0) return { poses: initPoses, rms: 0 };
  const idxOf = new Map(movableIds.map((id, k) => [id, k]));

  let poses = { ...initPoses };
  let rows = buildRows(caches, poses, idxOf, false);
  let { H, g, cost, rms } = accumulateNormalEq(rows, n);
  if (rms < 1e-5) return { poses, rms };

  let lambda = 1e-3;
  const Hd = new Float64Array(n * n);
  const negG = new Float64Array(n);

  for (let iter = 0; iter < maxIter; iter++) {
    if (rms < 1e-5) break;
    let accepted = false;
    for (let retry = 0; retry < 8; retry++) {
      Hd.set(H);
      for (let i = 0; i < n; i++) {
        const diag = Math.max(H[i * n + i]!, 1.0);
        Hd[i * n + i]! += lambda * diag + 1e-9;
        negG[i] = -g[i]!;
      }
      const dx = solveLinear(Hd, negG, n);
      if (!dx) {
        lambda = Math.min(1e6, lambda * 10);
        continue;
      }
      let stepNorm = 0;
      for (let i = 0; i < n; i++) stepNorm += dx[i]! * dx[i]!;
      if (stepNorm < 1e-20) {
        accepted = true;
        break;
      }
      const cand = applyTwist(poses, movableIds, dx);
      const candRows = buildRows(caches, cand, idxOf, false);
      let candSumSq = 0;
      for (let i = 0; i < candRows.length; i++) candSumSq += candRows[i]!.r * candRows[i]!.r;
      const candCost = 0.5 * candSumSq;
      if (candCost < cost) {
        poses = cand;
        rows = candRows;
        ({ H, g, cost, rms } = accumulateNormalEq(rows, n));
        lambda = Math.max(1e-9, lambda / 3);
        accepted = true;
        break;
      }
      lambda = Math.min(1e6, lambda * 5);
      if (lambda >= 1e6) break;
    }
    if (!accepted) break;
  }

  return { poses, rms };
}

/**
 * Computes exact per-instance remaining degrees of freedom (0..6) by finding the nullspace
 * of the global kinematic constraint Jacobian via RREF and projecting onto each instance's 6 twist DOFs.
 */
function computeInstanceDofs(
  asm: Assembly,
  caches: MateCache[],
  poses: Record<string, Pose>,
  issues: Record<string, string>,
  loose: Set<string>,
): Record<string, InstanceDof> {
  const dof: Record<string, InstanceDof> = {};
  const conflictedInsts = new Set<string>();
  for (const m of asm.mates) {
    if (issues[m.id]?.startsWith('Conflict')) {
      conflictedInsts.add(m.a.inst);
      conflictedInsts.add(m.b.inst);
    }
  }

  // Non-fixed, non-suppressed, non-loose instances that participate in active mates
  const activeMovable: string[] = [];
  for (const inst of asm.instances) {
    if (inst.suppressed) {
      dof[inst.id] = { status: 'fixed', dof: 0 };
    } else if (inst.fixed) {
      dof[inst.id] = { status: 'fixed', dof: 0 };
    } else if (conflictedInsts.has(inst.id)) {
      dof[inst.id] = { status: 'over', dof: 0 };
    } else if (loose.has(inst.id)) {
      dof[inst.id] = { status: 'under', dof: 6 };
    } else {
      activeMovable.push(inst.id);
    }
  }

  if (activeMovable.length === 0) return dof;

  const K = activeMovable.length;
  const cols = K * 6;
  const idxOf = new Map(activeMovable.map((id, k) => [id, k]));
  const jacRows = buildRows(caches, poses, idxOf, true);
  const mRows = jacRows.length;

  // Build row-normalized dense matrix for scale-invariant RREF
  const M: Float64Array[] = [];
  for (let r = 0; r < mRows; r++) {
    const jr = jacRows[r]!;
    const arr = new Float64Array(cols);
    let normSq = 0;
    if (jr.ia >= 0) {
      const o = jr.ia * 6;
      arr[o] = jr.ja0; arr[o + 1] = jr.ja1; arr[o + 2] = jr.ja2;
      arr[o + 3] = jr.ja3; arr[o + 4] = jr.ja4; arr[o + 5] = jr.ja5;
      normSq += jr.ja0 * jr.ja0 + jr.ja1 * jr.ja1 + jr.ja2 * jr.ja2 + jr.ja3 * jr.ja3 + jr.ja4 * jr.ja4 + jr.ja5 * jr.ja5;
    }
    if (jr.ib >= 0) {
      const o = jr.ib * 6;
      arr[o] = jr.jb0; arr[o + 1] = jr.jb1; arr[o + 2] = jr.jb2;
      arr[o + 3] = jr.jb3; arr[o + 4] = jr.jb4; arr[o + 5] = jr.jb5;
      normSq += jr.jb0 * jr.jb0 + jr.jb1 * jr.jb1 + jr.jb2 * jr.jb2 + jr.jb3 * jr.jb3 + jr.jb4 * jr.jb4 + jr.jb5 * jr.jb5;
    }
    if (normSq < 1e-16) continue;
    const inv = 1 / Math.sqrt(normSq);
    for (let c = 0; c < cols; c++) arr[c]! *= inv;
    M.push(arr);
  }

  // RREF with partial pivoting
  const pivotCols: number[] = [];
  const isPivotCol = new Uint8Array(cols);
  let pivotRow = 0;
  for (let col = 0; col < cols && pivotRow < M.length; col++) {
    let bestRow = -1;
    let bestVal = 1e-5;
    for (let r = pivotRow; r < M.length; r++) {
      const v = Math.abs(M[r]![col]!);
      if (v > bestVal) { bestVal = v; bestRow = r; }
    }
    if (bestRow < 0) continue;
    if (bestRow !== pivotRow) {
      const tmp = M[pivotRow]!; M[pivotRow] = M[bestRow]!; M[bestRow] = tmp;
    }
    const pRow = M[pivotRow]!;
    const pVal = pRow[col]!;
    for (let c = col; c < cols; c++) pRow[c]! /= pVal;
    for (let r = 0; r < M.length; r++) {
      if (r === pivotRow) continue;
      const f = M[r]![col]!;
      if (Math.abs(f) < 1e-14) continue;
      const row = M[r]!;
      for (let c = col; c < cols; c++) row[c]! -= f * pRow[c]!;
    }
    pivotCols.push(col);
    isPivotCol[col] = 1;
    pivotRow++;
  }

  const freeCols: number[] = [];
  for (let c = 0; c < cols; c++) if (!isPivotCol[c]) freeCols.push(c);

  const nullDim = freeCols.length;
  if (nullDim === 0) {
    for (const id of activeMovable) dof[id] = { status: 'full', dof: 0 };
    return dof;
  }

  // Nullspace basis vectors: basis[b][col]
  const basis: Float64Array[] = freeCols.map((fc) => {
    const v = new Float64Array(cols);
    v[fc] = 1;
    for (let r = 0; r < pivotCols.length; r++) {
      v[pivotCols[r]!] = -M[r]![fc]!;
    }
    return v;
  });

  // For each movable instance k, compute rank of its 6 × nullDim projection matrix
  for (let k = 0; k < K; k++) {
    const id = activeMovable[k]!;
    const o = k * 6;
    const sub: Float64Array[] = [];
    for (let row = 0; row < 6; row++) {
      const v = new Float64Array(nullDim);
      for (let b = 0; b < nullDim; b++) v[b] = basis[b]![o + row]!;
      sub.push(v);
    }
    // Gaussian elimination on 6 × nullDim to get rank
    let rank = 0;
    for (let c = 0; c < nullDim && rank < 6; c++) {
      let bestR = -1;
      let bestV = 1e-5;
      for (let r = rank; r < 6; r++) {
        const val = Math.abs(sub[r]![c]!);
        if (val > bestV) { bestV = val; bestR = r; }
      }
      if (bestR < 0) continue;
      if (bestR !== rank) {
        const t = sub[rank]!; sub[rank] = sub[bestR]!; sub[bestR] = t;
      }
      const pr = sub[rank]!;
      const pv = pr[c]!;
      for (let j = c; j < nullDim; j++) pr[j]! /= pv;
      for (let r = rank + 1; r < 6; r++) {
        const f = sub[r]![c]!;
        if (Math.abs(f) < 1e-14) continue;
        for (let j = c; j < nullDim; j++) sub[r]![j]! -= f * pr[j]!;
      }
      rank++;
    }
    dof[id] = rank === 0 ? { status: 'full', dof: 0 } : { status: 'under', dof: rank };
  }

  return dof;
}

/** Solves the assembly: grounded instances stay, BFS places the spanning tree, then SE(3) LM resolves multi-mates & closed loops. */
export function solveAssembly(asm0: Assembly): SolveResult {
  const eff = effectiveValues(asm0);
  const asm: Assembly = {
    ...asm0,
    mates: asm0.mates.map((m) => ({ ...m, angle: eff.values[m.id]!.angle, offset: eff.values[m.id]!.offset })),
  };
  const placedBy: SolveResult['placedBy'] = {};
  const poses: Record<string, Pose> = {};
  const issues: Record<string, string> = {};
  const byId = new Map<string, AsmInstance>(asm.instances.map((i) => [i.id, i]));
  const activeInsts = asm.instances.filter((i) => !i.suppressed);
  const placed = new Set<string>();
  const ground = activeInsts.filter((i) => i.fixed);
  // With nothing grounded, the first active instance anchors the assembly
  const anchors = ground.length ? ground : activeInsts.slice(0, 1);
  const anchorIds = new Set(anchors.map((i) => i.id));
  for (const i of anchors) {
    poses[i.id] = { pos: i.pos, q: i.q };
    placed.add(i.id);
  }

  // Exclude suppressed mates and mates attached to suppressed instances
  const active = asm.mates.filter((m) => {
    if (m.suppressed) return false;
    const ia = byId.get(m.a.inst);
    const ib = byId.get(m.b.inst);
    if (ia?.suppressed || ib?.suppressed) return false;
    return true;
  });

  for (const m of active) {
    if (!byId.has(m.a.inst) || !byId.has(m.b.inst)) issues[m.id] = 'A part of this mate was removed.';
    else if (m.a.inst === m.b.inst) issues[m.id] = 'Both sides are on the same part.';
  }

  let progress = true;
  const done = new Set<string>();
  const treeMateIds = new Set<string>();
  const extraMates: Mate[] = [];

  while (progress) {
    progress = false;
    for (const m of active) {
      if (done.has(m.id) || issues[m.id]) continue;
      const aIn = placed.has(m.a.inst), bIn = placed.has(m.b.inst);
      if (aIn && bIn) {
        extraMates.push(m);
        done.add(m.id);
        continue;
      }
      if (!aIn && !bIn) continue;
      // Always move the part that is not placed yet; swap sides with sign-corrected angle/offset
      let mm: Mate = m;
      if (!aIn) {
        const s = mateDirSign(m);
        if (m.type === 'angle') mm = { ...m, a: m.b, b: m.a, angle: m.angle, offset: 0 };
        else if (m.type === 'perpendicular' || m.type === 'ball') mm = { ...m, a: m.b, b: m.a };
        else mm = { ...m, a: m.b, b: m.a, angle: -s * m.angle, offset: -s * m.offset };
      }
      const bi = byId.get(mm.b.inst)!;
      poses[bi.id] = placeB(mm, poses[mm.a.inst]!, { pos: bi.pos, q: bi.q });
      placedBy[bi.id] = { mate: m.id, swapped: !aIn };
      placed.add(bi.id);
      treeMateIds.add(m.id);
      done.add(m.id);
      progress = true;
    }
  }

  for (const m of active) {
    if (!done.has(m.id) && !issues[m.id]) issues[m.id] = 'Not connected to a fixed part yet.';
  }

  // Collect all connected valid mates for LM (if any non-tree mate exists) and DOF analysis
  const connectedMates = active.filter((m) => !issues[m.id] && placed.has(m.a.inst) && placed.has(m.b.inst));
  const caches = buildMateCache(asm, connectedMates, poses, byId, treeMateIds);

  // Simultaneous SE(3) Levenberg-Marquardt pass ONLY when there is at least one non-tree mate
  if (extraMates.length > 0 && caches.length > 0) {
    const movableIds = [...placed].filter((id) => !anchorIds.has(id));
    let bestPoses = poses;
    if (movableIds.length > 0) {
      const r1 = runLevenbergMarquardt(caches, poses, movableIds, 40);
      bestPoses = r1.poses;
      let bestRms = r1.rms;

      // If stalled near a collinear / 180° saddle point, try one deterministic symmetry-breaking perturbation
      if (bestRms > 1e-2) {
        const pert = new Float64Array(movableIds.length * 6);
        for (let k = 0; k < movableIds.length; k++) {
          pert[k * 6 + 3] = 0.04 * ((k % 3) === 0 ? 1 : -0.7);
          pert[k * 6 + 4] = 0.05 * ((k % 2) === 0 ? 1 : -1);
          pert[k * 6 + 5] = 0.06 * (k + 1) * (k % 2 === 0 ? 1 : -1);
        }
        const nudged = applyTwist(poses, movableIds, pert);
        const r2 = runLevenbergMarquardt(caches, nudged, movableIds, 40);
        if (r2.rms < bestRms) {
          bestPoses = r2.poses;
          bestRms = r2.rms;
        }
      }
      for (const id of movableIds) poses[id] = bestPoses[id]!;
    }

    // Post-solve geometric residual check: only flag mates exceeding tolerance (> 0.1 mm or > 0.5°)
    for (const mc of caches) {
      const err = mateError(mc, poses);
      if (err.linMm > 0.1 || err.angDeg > 0.5) {
        issues[mc.mate.id] = 'Conflict / over-constrained';
      }
    }
  }

  const loose: string[] = [];
  const looseSet = new Set<string>();
  for (const i of asm.instances) {
    if (!poses[i.id]) {
      poses[i.id] = { pos: i.pos, q: i.q };
      if (!i.suppressed) {
        loose.push(i.id);
        looseSet.add(i.id);
      }
    }
  }

  const dof = computeInstanceDofs(asm, caches, poses, issues, looseSet);

  return { poses, issues, loose, placedBy, values: eff.values, atLimit: eff.atLimit, dof };
}
