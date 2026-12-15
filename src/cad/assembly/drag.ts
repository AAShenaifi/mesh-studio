// Drag-to-move in the assembly: the dragged part moves along the degree of freedom its mates leave free,
// inside the mate limits (Onshape-style). Pure functions so they can be tested with rays.
import { Quaternion, Vector3 } from 'three';
import { clampField, effectiveValues, frame, mateDirSign, mateFields } from './solve';
import type { Assembly, Mate, MateField, SolveResult } from './types';

export interface Ray3 { origin: [number, number, number]; dir: [number, number, number] }
export interface DragState {
  inst: string;
  kind: 'mate' | 'move' | 'ball' | 'none';
  /** Why the part cannot move (kind none). */
  reason?: string;
  mate?: string;
  field?: MateField;
  asm0: Assembly;
  /** Axis (mate), pivot (ball), or plane normal (move). */
  origin: Vector3;
  dir: Vector3;
  e1: Vector3;
  start: number;
  last: number;
  acc: number;
  hit: Vector3;
  /** Instance whose base position/orientation is edited (move / ball). */
  moveInst?: string;
  /** Constraint mode for `move`: 'plane' locks to mate plane, 'axis' locks to mate axis, 'free' moves in screen plane. */
  moveMode?: 'plane' | 'axis' | 'free';
}

const V = (a: readonly number[]) => new Vector3(a[0], a[1], a[2]);

function rayPlane(r: Ray3, o: Vector3, n: Vector3): Vector3 | null {
  const d = V(r.dir).normalize();
  const den = d.dot(n);
  if (Math.abs(den) < 1e-6) return null;
  const t = o.clone().sub(V(r.origin)).dot(n) / den;
  return V(r.origin).addScaledVector(d, t);
}
/** Parameter along the axis line (o, a) of the point closest to the ray. */
function rayAxisParam(r: Ray3, o: Vector3, a: Vector3): number | null {
  const d = V(r.dir).normalize();
  const w = o.clone().sub(V(r.origin));
  const b = a.dot(d), den = 1 - b * b;
  if (den < 1e-6) return null;
  return (b * w.dot(d) - w.dot(a)) / den;
}
const angleIn = (p: Vector3, o: Vector3, n: Vector3, e1: Vector3) => {
  const r = p.clone().sub(o);
  const e2 = n.clone().cross(e1);
  return (Math.atan2(r.dot(e2), r.dot(e1)) * 180) / Math.PI;
};

/** Mate that gives this instance a degree of freedom (walking up the chain of mates that placed it). */
function movingMate(asm: Assembly, solved: SolveResult, inst: string, slide: boolean): { m: Mate; swapped: boolean; field?: MateField } | null {
  let cur = inst;
  for (let guard = 0; guard < asm.instances.length + 2; guard++) {
    const pb = solved.placedBy[cur];
    if (!pb) return null;
    const m = asm.mates.find((x) => x.id === pb.mate);
    if (!m) return null;
    // Planar & plane-plane coincident slide freely in the mate plane while preserving their normal Gap (offset).
    if (m.type === 'planar' || (m.type === 'coincident' && m.a.kind === 'plane' && m.b.kind === 'plane')) {
      return { m, swapped: pb.swapped };
    }
    // Axis-axis coincident slides along the shared axis.
    if (m.type === 'coincident' && m.a.kind === 'axis' && m.b.kind === 'axis') {
      return { m, swapped: pb.swapped };
    }
    // Distance mate: slides freely in-plane / along-axis by default, or adjusts offset when Shift (slide) is held.
    if (m.type === 'distance') {
      return { m, swapped: pb.swapped, field: slide ? 'offset' : undefined };
    }
    // Parallel, perpendicular, and ball mates leave translational / rotational DOFs free.
    if (m.type === 'parallel' || m.type === 'perpendicular' || m.type === 'ball') {
      return { m, swapped: pb.swapped };
    }
    const f = mateFields(m);
    if (f.length) return { m, swapped: pb.swapped, field: f.length > 1 ? (slide ? 'offset' : 'angle') : f[0]! };
    cur = pb.swapped ? m.b.inst : m.a.inst;
  }
  return null;
}

export function beginDrag(asm: Assembly, solved: SolveResult, inst: string, ray: Ray3, hit: [number, number, number], opts: { slide?: boolean; viewDir: [number, number, number] }): DragState {
  const H = V(hit);
  const viewDir = V(opts.viewDir).normalize();
  const base: DragState = { inst, kind: 'none', asm0: asm, origin: H.clone(), dir: viewDir, e1: new Vector3(1, 0, 0), start: 0, last: 0, acc: 0, hit: H };
  const me = asm.instances.find((i) => i.id === inst);
  if (!me) return { ...base, reason: 'Unknown part.' };
  if (me.suppressed) return { ...base, reason: `${me.name} is suppressed.` };
  if (me.fixed) return { ...base, reason: `${me.name} is grounded.` };
  const mm = movingMate(asm, solved, inst, !!opts.slide);
  if (!mm) {
    if (solved.placedBy[inst]) return { ...base, reason: `${me.name} is fully fixed by its mates.` };
    // loose part: free move in the screen plane
    return { ...base, kind: 'move', moveInst: inst, moveMode: 'free', dir: viewDir };
  }
  const { m, swapped, field } = mm;
  const a = swapped ? m.b : m.a;
  const b = swapped ? m.a : m.b;
  const pa = solved.poses[a.inst]!;
  const pb = solved.poses[b.inst]!;
  const F = frame(a, pa);
  const mover = swapped ? m.a.inst : m.b.inst;

  if (m.type === 'ball') {
    return { ...base, kind: 'ball', moveInst: mover, origin: F.origin.clone(), dir: viewDir, mate: m.id };
  }
  if (m.type === 'parallel' || m.type === 'perpendicular') {
    return { ...base, kind: 'move', moveInst: mover, moveMode: 'free', dir: viewDir, mate: m.id };
  }
  if (
    m.type === 'planar' ||
    (m.type === 'coincident' && m.a.kind === 'plane' && m.b.kind === 'plane') ||
    (m.type === 'distance' && !field && !(m.a.kind === 'axis' && m.b.kind === 'axis'))
  ) {
    // slide freely in the mate plane while preserving the normal gap offset
    return { ...base, kind: 'move', moveInst: mover, moveMode: 'plane', dir: F.dir.clone(), mate: m.id };
  }
  if (
    (m.type === 'coincident' && m.a.kind === 'axis' && m.b.kind === 'axis') ||
    (m.type === 'distance' && !field && m.a.kind === 'axis' && m.b.kind === 'axis')
  ) {
    // slide freely along the mate axis
    return { ...base, kind: 'move', moveInst: mover, moveMode: 'axis', origin: F.origin.clone(), dir: F.dir.clone(), mate: m.id };
  }
  if (!field) {
    return { ...base, kind: 'move', moveInst: mover, moveMode: 'plane', dir: F.dir.clone(), mate: m.id };
  }

  // Angle mate hinges about the axis perpendicular to A.dir and s * B.dir.
  let dragDir: Vector3;
  if (m.type === 'angle') {
    const FB = frame(b, pb);
    const s = mateDirSign(m);
    const h = new Vector3().crossVectors(F.dir, FB.dir.clone().multiplyScalar(s));
    if (h.lengthSq() < 1e-10) {
      const ref = Math.abs(F.dir.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
      h.crossVectors(F.dir, ref);
    }
    dragDir = h.normalize();
  } else {
    // When sides are swapped, the solver applies -s * angle / -s * offset about F.dir, so orient dragDir accordingly.
    dragDir = swapped ? F.dir.clone().multiplyScalar(-mateDirSign(m)) : F.dir.clone();
  }
  const e1 = new Vector3().crossVectors(dragDir, Math.abs(dragDir.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).normalize();
  let start = 0;
  if (field === 'angle') {
    const p = rayPlane(ray, H, dragDir) ?? H;
    start = angleIn(p, F.origin, dragDir, e1);
  } else start = rayAxisParam(ray, F.origin, dragDir) ?? H.clone().sub(F.origin).dot(dragDir);
  return { ...base, kind: 'mate', mate: m.id, field, origin: F.origin, dir: dragDir, e1, start, last: start, acc: 0 };
}

/** Writes value v for (mate, field); a mate driven by a relation moves its driver instead. Limits apply. */
export function setMateValue(asm: Assembly, mateId: string, field: MateField, v: number, visited = new Set<string>()): Assembly {
  const m = asm.mates.find((x) => x.id === mateId);
  if (!m) return asm;
  const c = clampField(m, field, v);
  if (!m.suppressed && !visited.has(mateId)) {
    visited.add(mateId);
    const rel = (asm.relations ?? []).find((r) => r.driven === mateId && (r.type === 'gear' ? 'angle' : 'offset') === field);
    if (rel && !visited.has(rel.driver)) {
      const driver = asm.mates.find((x) => x.id === rel.driver);
      if (driver && !driver.suppressed) {
        const s = rel.reverse ? -1 : 1;
        const k = rel.ratio * s || 1;
        if (rel.type === 'gear') return setMateValue(asm, driver.id, 'angle', -c / k, visited);
        if (rel.type === 'rack') return setMateValue(asm, driver.id, 'angle', ((c / k) * 180) / Math.PI, visited);
        if (rel.type === 'screw') return setMateValue(asm, driver.id, 'angle', (c / k) * 360, visited);
        return setMateValue(asm, driver.id, 'offset', c / k, visited);
      }
    }
  }
  return { ...asm, mates: asm.mates.map((x) => (x.id === mateId ? { ...x, [field]: c } : x)) };
}

/** The assembly after dragging to `ray`. */
export function dragTo(st: DragState, ray: Ray3): Assembly {
  const asm = st.asm0;
  if (st.kind === 'none') return asm;
  if (st.kind === 'ball') {
    const p = rayPlane(ray, st.hit, st.dir);
    if (!p) return asm;
    const v0 = st.hit.clone().sub(st.origin);
    const v1 = p.clone().sub(st.origin);
    if (v0.lengthSq() < 1e-8 || v1.lengthSq() < 1e-8) return asm;
    const rot = new Quaternion().setFromUnitVectors(v0.normalize(), v1.normalize());
    return {
      ...asm,
      instances: asm.instances.map((i) => {
        if (i.id !== st.moveInst) return i;
        const q0 = new Quaternion(i.q[0], i.q[1], i.q[2], i.q[3]);
        const q1 = rot.clone().multiply(q0).normalize();
        return { ...i, q: [q1.x, q1.y, q1.z, q1.w] };
      }),
    };
  }
  if (st.kind === 'move') {
    if (st.moveMode === 'axis') {
      const s0 = st.hit.clone().sub(st.origin).dot(st.dir);
      const s1 = rayAxisParam(ray, st.origin, st.dir);
      if (s1 === null) return asm;
      const d = st.dir.clone().multiplyScalar(s1 - s0);
      return { ...asm, instances: asm.instances.map((i) => (i.id === st.moveInst ? { ...i, pos: [i.pos[0] + d.x, i.pos[1] + d.y, i.pos[2] + d.z] } : i)) };
    }
    const p = rayPlane(ray, st.hit, st.dir);
    if (!p) return asm;
    const d = p.sub(st.hit);
    if (st.moveMode === 'plane' || (st.mate && st.moveMode !== 'free')) d.addScaledVector(st.dir, -d.dot(st.dir)); // stay in the mate plane
    return { ...asm, instances: asm.instances.map((i) => (i.id === st.moveInst ? { ...i, pos: [i.pos[0] + d.x, i.pos[1] + d.y, i.pos[2] + d.z] } : i)) };
  }
  const m = asm.mates.find((x) => x.id === st.mate)!;
  let delta: number;
  if (st.field === 'angle') {
    const p = rayPlane(ray, st.hit, st.dir);
    if (!p) return asm;
    const a = angleIn(p, st.origin, st.dir, st.e1);
    let d = a - st.last;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    st.acc += d;
    st.last = a;
    delta = st.acc;
  } else {
    const s = rayAxisParam(ray, st.origin, st.dir);
    if (s === null) return asm;
    delta = s - st.start;
  }
  const cur = effectiveValues(asm).values[m.id]!;
  return setMateValue(asm, m.id, st.field!, cur[st.field!] + delta);
}
