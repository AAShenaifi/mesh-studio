// Commands and viewport tools for constraints, IK, curves, Poly Build and quad remesh, plus their
// menu entries (appended to the Studio operator table).
import { Euler, Matrix4, Plane, Quaternion, Vector3 } from 'three';
import { activeObject, addObject, editOp, emptyMesh, fail, objectMatrix, say, setMode, sid, useStudio, withObject } from './store';
import { boneFrames, IDENTITY_POSE, newBone, uniqueBoneName } from './rig';
import { setPose } from './rigActions';
import { childOfInverse, newConstraint } from './constraints';
import { evaluatedWorld } from './depsgraph';
import { curvePreset } from './curves';
import { pickBone, rayAt, toScreen, view } from './viewCtx';
import { registerViewInput, setModalInput } from './viewInput';
import { OPERATORS, type Operator } from './operators';
import { addLattice, addMeta, addSurface, addText } from './generated';
import { addCollection, addMarker, addRefImage, showMotionPaths } from './extras';
import { addRig } from './rigPresets';
import { useAnimUI } from './ui/GraphEditor';
import { addGPencil, deleteGPFrame, insertGPFrame, setGPBrush, useGP } from './gpencil';
import { emptySel } from './mesh/select';
import { faceNormal, makePoly, nFaces, nVerts, facesOf, matsOf, type Poly, type V3 } from './mesh/poly';
import { quadRemesh, surfaceQuery } from './mesh/retopo';
import { addShapeKey } from './shapekeys';
import { multiresSubdivide } from './multires';
import type { ArmatureData, Bone, StudioDoc, StudioObject } from './types';
import type { Constraint, ConstraintType } from './rigTypes';

// ---------------------------------------------------------------- object constraints

const objById = (id?: string) => {
  const s = useStudio.getState();
  return (id ? s.doc.objects.find((x) => x.id === id) : activeObject(s)) ?? null;
};

export function addObjectConstraint(type: ConstraintType, opts: { id?: string; target?: string; subtarget?: string } = {}): Constraint | null {
  const s = useStudio.getState();
  const o = objById(opts.id);
  if (!o) { fail('Select an object.'); return null; }
  const c = newConstraint(type, 'object');
  // like Blender's "with targets": another selected object becomes the target
  c.target = opts.target ?? s.selected.find((x) => x !== o.id && (type !== 'followPath' || s.doc.objects.find((q) => q.id === x)?.kind === 'curve'))
    ?? (type === 'followPath' ? s.doc.objects.find((q) => q.kind === 'curve')?.id : undefined);
  if (opts.subtarget) c.subtarget = opts.subtarget;
  if (type === 'childOf' && c.target) {
    // keep the object where it is (Set inverse)
    const T = evaluatedWorld(s.doc, c.target);
    if (T) c.inverse = childOfInverse(T);
  }
  s.commit(`Add ${c.name} constraint`, { doc: withObject(s.doc, o.id, { constraints: [...(o.constraints ?? []), c] }) });
  return c;
}

export function updateObjectConstraint(objId: string, cId: string, patch: Partial<Constraint>, label = 'Constraint') {
  const s = useStudio.getState();
  const o = objById(objId);
  if (!o) return;
  s.commit(label, { doc: withObject(s.doc, o.id, { constraints: (o.constraints ?? []).map((c) => (c.id === cId ? { ...c, ...patch } : c)) }) });
}

export function removeObjectConstraint(objId: string, cId: string) {
  const s = useStudio.getState();
  const o = objById(objId);
  if (!o) return;
  const list = (o.constraints ?? []).filter((c) => c.id !== cId);
  s.commit('Remove constraint', { doc: withObject(s.doc, o.id, { constraints: list.length ? list : undefined }) });
}

export function moveObjectConstraint(objId: string, cId: string, dir: -1 | 1) {
  const o = objById(objId);
  if (!o?.constraints) return;
  const l = [...o.constraints];
  const i = l.findIndex((c) => c.id === cId), j = i + dir;
  if (i < 0 || j < 0 || j >= l.length) return;
  [l[i], l[j]] = [l[j]!, l[i]!];
  const s = useStudio.getState();
  s.commit('Move constraint', { doc: withObject(s.doc, objId, { constraints: l }) });
}

/** Child Of: Set / Clear inverse (keeps the current placement, or snaps to the parent). */
export function childOfSetInverse(objId: string, cId: string, clear = false) {
  const s = useStudio.getState();
  const o = objById(objId);
  const c = o?.constraints?.find((x) => x.id === cId);
  if (!o || !c?.target) return;
  if (clear) return updateObjectConstraint(objId, cId, { inverse: undefined }, 'Clear inverse');
  const r = c.subtarget ? (() => {
    const arm = s.doc.objects.find((x) => x.id === c.target);
    if (!arm?.armature) return null;
    const F = boneFrames(arm.armature).posed.get(c.subtarget!);
    return F ? objectMatrix(arm).multiply(F) : null;
  })() : evaluatedWorld(s.doc, c.target);
  if (r) updateObjectConstraint(objId, cId, { inverse: childOfInverse(r) }, 'Set inverse');
}

/** Applies the evaluated (constrained) transform to the object and removes its constraints. */
export function applyConstraints(objId?: string) {
  const s = useStudio.getState();
  const o = objById(objId);
  if (!o?.constraints?.length) return;
  const W = evaluatedWorld(s.doc, o.id);
  if (!W) return;
  const p = new Vector3(), q = new Quaternion(), sc = new Vector3();
  W.decompose(p, q, sc);
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  s.commit('Apply constraints', { doc: withObject(s.doc, o.id, { position: [p.x, p.y, p.z], rotation: [e.x, e.y, e.z], scale: [sc.x, sc.y, sc.z], constraints: undefined }) });
}

// ---------------------------------------------------------------- bone constraints

const armObj = (id?: string) => {
  const o = objById(id);
  return o?.armature ? o : null;
};

function patchBone(arm: StudioObject, boneId: string, fn: (b: Bone) => Bone, label: string) {
  const s = useStudio.getState();
  s.commit(label, { doc: withObject(s.doc, arm.id, { armature: { ...arm.armature!, bones: arm.armature!.bones.map((b) => (b.id === boneId ? fn(b) : b)) } }) });
}

export function addBoneConstraint(type: ConstraintType, opts: { armId?: string; boneId?: string; target?: string; subtarget?: string } = {}): Constraint | null {
  const arm = armObj(opts.armId);
  const boneId = opts.boneId ?? useStudio.getState().activeBone;
  const b = arm?.armature?.bones.find((x) => x.id === boneId);
  if (!arm || !b) { fail('Select a bone (Pose mode) first.'); return null; }
  const c = newConstraint(type, 'bone');
  c.target = opts.target ?? arm.id;
  if (opts.subtarget) c.subtarget = opts.subtarget;
  patchBone(arm, b.id, (x) => ({ ...x, constraints: [...(x.constraints ?? []), c] }), `Add ${c.name} to ${b.name}`);
  return c;
}

export function updateBoneConstraint(armId: string, boneId: string, cId: string, patch: Partial<Constraint>, label = 'Bone constraint') {
  const arm = armObj(armId);
  if (!arm) return;
  patchBone(arm, boneId, (b) => ({ ...b, constraints: (b.constraints ?? []).map((c) => (c.id === cId ? { ...c, ...patch } : c)) }), label);
}

export function removeBoneConstraint(armId: string, boneId: string, cId: string) {
  const arm = armObj(armId);
  if (!arm) return;
  patchBone(arm, boneId, (b) => { const l = (b.constraints ?? []).filter((c) => c.id !== cId); return { ...b, constraints: l.length ? l : undefined }; }, 'Remove bone constraint');
}

/**
 * Shift+I: adds an IK constraint to the active bone with a new, unparented target bone at its tail
 * (a control you can drag in Pose mode), chain length 2.
 */
export function addIKWithTarget(armId?: string, boneId?: string, chain = 2): { target: string; constraint: Constraint } | null {
  const arm = armObj(armId);
  const s = useStudio.getState();
  const bid = boneId ?? s.activeBone;
  const b = arm?.armature?.bones.find((x) => x.id === bid);
  if (!arm || !b) { fail('Select the bone at the end of the chain first.'); return null; }
  const a = arm.armature!;
  const d: V3 = [b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]];
  const L = Math.hypot(...d) || 1;
  const t = newBone(uniqueBoneName(a, `${b.name}_IK`), [...b.tail] as V3, [b.tail[0] + (d[0] / L) * L * 0.4, b.tail[1] + (d[1] / L) * L * 0.4, b.tail[2] + (d[2] / L) * L * 0.4]);
  t.deform = false;
  const c = newConstraint('ik', 'bone');
  c.target = arm.id;
  c.subtarget = t.id;
  c.chain = chain;
  const armature: ArmatureData = { ...a, bones: [...a.bones.map((x) => (x.id === b.id ? { ...x, constraints: [...(x.constraints ?? []), c] } : x)), t] };
  s.commit(`Add IK to ${b.name}`, { doc: withObject(s.doc, arm.id, { armature }) });
  useStudio.setState({ activeBone: t.id });
  say(`IK on ${b.name} (chain ${chain}) → target bone ${t.name}: drag it in Pose mode.`);
  return { target: t.id, constraint: c };
}

/** Bones used as IK targets or poles (they move instead of rotating when dragged). */
export function ikControls(a: ArmatureData, selfId: string): Set<string> {
  const out = new Set<string>();
  for (const b of a.bones) for (const c of b.constraints ?? []) {
    if (c.type !== 'ik') continue;
    if ((!c.target || c.target === selfId) && c.subtarget) out.add(c.subtarget);
    if ((!c.pole || c.pole === selfId) && c.poleSub) out.add(c.poleSub);
  }
  return out;
}

// ---------------------------------------------------------------- pose: move bones (IK targets drag, G)

interface BoneMove { arm: string; bone: string; plane: Plane; armInv: Matrix4; Ainv: Matrix4; before: StudioDoc; startLoc: V3 }

function startBoneMove(armId: string, boneId: string): BoneMove | null {
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === armId);
  if (!o?.armature) return null;
  const F = boneFrames(o.armature).posed.get(boneId);
  if (!F) return null;
  const p = o.armature.pose[boneId] ?? IDENTITY_POSE;
  const local = new Matrix4().compose(new Vector3(...p.loc), new Quaternion().setFromEuler(new Euler(...p.rot, 'XYZ')), new Vector3(...p.scale));
  const A = F.clone().multiply(local.invert());
  const W = evaluatedWorld(s.doc, armId) ?? objectMatrix(o);
  const head = new Vector3().setFromMatrixPosition(W.clone().multiply(F));
  const n = new Vector3();
  view.camera?.getWorldDirection(n);
  return { arm: armId, bone: boneId, plane: new Plane().setFromNormalAndCoplanarPoint(n.normalize(), head), armInv: W.clone().invert(), Ainv: A.invert(), before: s.doc, startLoc: [...p.loc] as V3 };
}

/** Pose location so that the bone head sits at a world point. */
function moveBoneTo(m: BoneMove, world: Vector3) {
  const local = world.clone().applyMatrix4(m.armInv).applyMatrix4(m.Ainv);
  setPose(m.bone, { loc: [local.x, local.y, local.z] }, 'Move bone', m.arm, false);
}

function rayPlane(x: number, y: number, plane: Plane): Vector3 | null {
  const out = new Vector3();
  return rayAt(x, y).ray.intersectPlane(plane, out) ? out : null;
}

let drag: BoneMove | null = null;
registerViewInput({
  id: 'pose-ik-drag',
  down: (x, y, e) => {
    const s = useStudio.getState();
    if (s.mode !== 'pose' || e.button !== 0 || e.altKey || s.leftOrbit) return false;
    const o = activeObject(s);
    if (!o?.armature) return false;
    const pb = pickBone(x, y, o.id);
    if (!pb || !ikControls(o.armature, o.id).has(pb.bone)) return false;
    useStudio.setState({ activeBone: pb.bone });
    drag = startBoneMove(o.id, pb.bone);
    return !!drag;
  },
  move: (x, y) => {
    if (!drag) return;
    const w = rayPlane(x, y, drag.plane);
    if (w) moveBoneTo(drag, w);
  },
  up: () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    const final = useStudio.getState().doc;
    useStudio.setState({ doc: d.before });
    useStudio.getState().commit('Move IK target', { doc: final });
  },
});

/** G in Pose mode: the active bone follows the mouse; click confirms, right-click / Esc cancels. */
export function grabBone() {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (s.mode !== 'pose' || !o?.armature || !s.activeBone) return fail('Select a bone in Pose mode.');
  const m = startBoneMove(o.id, s.activeBone);
  if (!m) return;
  const start = { ...view.mouse };
  const W = evaluatedWorld(s.doc, o.id) ?? objectMatrix(o);
  const F = boneFrames(o.armature).posed.get(s.activeBone)!;
  const head0 = new Vector3().setFromMatrixPosition(W.clone().multiply(F));
  const startHit = rayPlane(start.x, start.y, m.plane) ?? head0.clone();
  const finish = (ok: boolean) => {
    setModalInput(null);
    window.removeEventListener('keydown', onKey, true);
    if (!ok) { useStudio.setState({ doc: m.before, message: 'Cancelled' }); return; }
    const final = useStudio.getState().doc;
    useStudio.setState({ doc: m.before });
    useStudio.getState().commit('Move bone', { doc: final });
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); finish(false); } else if (e.key === 'Enter') { e.stopPropagation(); finish(true); } };
  window.addEventListener('keydown', onKey, true);
  setModalInput({
    id: 'bone-grab',
    down: (_x, _y, e) => { finish(e.button === 0); return true; },
    hover: (x, y) => {
      const w = rayPlane(x, y, m.plane);
      if (w) moveBoneTo(m, head0.clone().add(w.sub(startHit)));
      return true;
    },
  });
  useStudio.setState({ message: 'Move bone: move the mouse, click to confirm, right-click / Esc to cancel' });
}

// ---------------------------------------------------------------- curves

export function addCurve(kind: 'path' | 'circle' | 'bezier' = 'path'): StudioObject {
  return addObject(kind === 'circle' ? 'NurbsCircle' : kind === 'bezier' ? 'BezierCurve' : 'NurbsPath', emptyMesh(), undefined, { kind: 'curve', curve: curvePreset(kind), materials: [] });
}

export function setCurve(objId: string, patch: Partial<NonNullable<StudioObject['curve']>>, label = 'Edit curve') {
  const s = useStudio.getState();
  const o = objById(objId);
  if (!o?.curve) return;
  s.commit(label, { doc: withObject(s.doc, o.id, { curve: { ...o.curve, ...patch } }) });
}

// ---------------------------------------------------------------- retopology: Poly Build

export const useRetopo = createRetopoStore();
function createRetopoStore() {
  const listeners = new Set<() => void>();
  const state = { on: false, target: '' as string, pending: [] as number[] };
  return {
    get: () => state,
    set: (p: Partial<typeof state>) => { Object.assign(state, p); listeners.forEach((l) => l()); view.invalidate(); },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}

/** Default reference: the other visible mesh nearest the active object. */
export function defaultRetopoTarget(): string {
  const s = useStudio.getState();
  const o = activeObject(s);
  const others = s.doc.objects.filter((x) => x.id !== o?.id && (x.kind ?? 'mesh') === 'mesh' && x.visible && nFaces(x.mesh));
  return (others.find((x) => s.selected.includes(x.id)) ?? others[0])?.id ?? '';
}

export function startPolyBuild(target?: string) {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!o || (o.kind ?? 'mesh') !== 'mesh' || s.mode !== 'edit') return fail('Poly Build works in Edit mode on a mesh (the new retopology mesh).');
  const t = target ?? useRetopo.get().target ?? defaultRetopoTarget();
  const tid = s.doc.objects.some((x) => x.id === t && x.id !== o.id) ? t : defaultRetopoTarget();
  if (!tid) return fail('Add the high-poly reference mesh first (another mesh object).');
  useRetopo.set({ on: true, target: tid, pending: [] });
  say('Poly Build: click on the reference surface to place vertices (or click existing ones); every 4 make a quad. Enter: triangle, Esc: stop.');
}
export function stopPolyBuild() {
  useRetopo.set({ on: false, pending: [] });
}

/** Clicks for Poly Build: snap to an existing vertex (≤ 12 px) or place one on the reference surface. */
export function polyBuildClick(x: number, y: number): boolean {
  const s = useStudio.getState();
  const o = activeObject(s);
  const st = useRetopo.get();
  if (!o || !st.on) return false;
  const M = objectMatrix(o);
  // existing vertex under the pointer
  let vi = -1, bd = 12;
  for (let i = 0; i < nVerts(o.mesh); i++) {
    const p = toScreen(new Vector3(o.mesh.v[i * 3], o.mesh.v[i * 3 + 1], o.mesh.v[i * 3 + 2]).applyMatrix4(M));
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bd && p.z < 1) { bd = d; vi = i; }
  }
  let mesh = o.mesh;
  if (vi < 0) {
    const tm = view.meshes.get(st.target);
    if (!tm) { fail('The reference object is not visible.'); return true; }
    const h = rayAt(x, y).intersectObject(tm, false)[0];
    if (!h) return false; // empty space: let the view orbit / select
    const lp = h.point.clone().applyMatrix4(M.clone().invert());
    const v = new Float32Array(mesh.v.length + 3);
    v.set(mesh.v);
    v.set([lp.x, lp.y, lp.z], mesh.v.length);
    vi = nVerts(mesh);
    mesh = { ...mesh, v };
  }
  const pending = st.pending.includes(vi) ? st.pending : [...st.pending, vi];
  if (pending.length >= 4) mesh = addFace(mesh, pending.slice(0, 4), st.target, o);
  commitBuild(o, mesh, pending.length >= 4 ? [] : pending, pending.length >= 4 ? 'Poly Build quad' : 'Poly Build vertex');
  return true;
}

/** Enter: closes the pending 3 vertices as a triangle. */
export function polyBuildTriangle() {
  const o = activeObject();
  const st = useRetopo.get();
  if (!o || st.pending.length < 3) return;
  commitBuild(o, addFace(o.mesh, st.pending.slice(0, 3), st.target, o), [], 'Poly Build triangle');
}

function addFace(m: Poly, vs: number[], targetId: string, o: StudioObject): Poly {
  const faces = facesOf(m);
  let f = [...vs];
  // order the corners around their centre so the quad is not twisted
  const P = f.map((i) => new Vector3(m.v[i * 3], m.v[i * 3 + 1], m.v[i * 3 + 2]));
  const c = P.reduce((a, b) => a.add(b), new Vector3()).multiplyScalar(1 / P.length);
  const n0 = P[1]!.clone().sub(P[0]!).cross(P[2]!.clone().sub(P[0]!)).normalize();
  const u = P[0]!.clone().sub(c).normalize(), w = n0.clone().cross(u);
  f = f.map((i, k) => ({ i, a: Math.atan2(P[k]!.clone().sub(c).dot(w), P[k]!.clone().sub(c).dot(u)) })).sort((a, b) => a.a - b.a).map((x) => x.i);
  const next = makePoly(m.v, [...faces, f], [...matsOf(m), 0]);
  // face the outside of the reference surface
  const s = useStudio.getState();
  const t = s.doc.objects.find((x) => x.id === targetId);
  if (t) {
    const q = surfaceQuery(t.mesh);
    const toT = objectMatrix(t).invert().multiply(objectMatrix(o));
    const cp = c.clone().applyMatrix4(toT);
    const hit = q?.closest(cp);
    const fnrm = new Vector3(...faceNormal(next, nFaces(next) - 1)).transformDirection(toT);
    if (hit && fnrm.dot(hit.normal) < 0) return makePoly(m.v, [...faces, [...f].reverse()], [...matsOf(m), 0]);
  }
  // match a neighbouring face's winding when there is no reference
  return next;
}

function commitBuild(o: StudioObject, mesh: Poly, pending: number[], label: string) {
  const s = useStudio.getState();
  s.commit(label, { doc: withObject(s.doc, o.id, { mesh }), sel: { ...emptySel(), v: new Set(pending) } });
  useRetopo.set({ pending });
}

registerViewInput({
  id: 'polybuild',
  down: (x, y, e) => {
    const s = useStudio.getState();
    if (!useRetopo.get().on || s.mode !== 'edit' || e.button !== 0 || e.altKey) return false;
    return polyBuildClick(x, y);
  },
});

window.addEventListener('keydown', (e) => {
  if (!useRetopo.get().on) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
  if (e.key === 'Escape') { stopPolyBuild(); useStudio.setState({ message: 'Poly Build off' }); }
  if (e.key === 'Enter') { e.preventDefault(); polyBuildTriangle(); }
}, true);
useStudio.subscribe((st, prev) => { if (st.mode !== prev.mode && st.mode !== 'edit' && useRetopo.get().on) stopPolyBuild(); });

/** Snaps the selected vertices (or all) of the active mesh onto the reference surface. */
export function snapToSurface(targetId?: string) {
  const s = useStudio.getState();
  const o = activeObject(s);
  const tid = targetId || useRetopo.get().target || defaultRetopoTarget();
  const t = s.doc.objects.find((x) => x.id === tid);
  if (!o || !t) return fail('Pick the reference mesh first.');
  const q = surfaceQuery(t.mesh);
  if (!q) return;
  const toT = objectMatrix(t).invert().multiply(objectMatrix(o));
  const back = toT.clone().invert();
  const verts = s.mode === 'edit' && s.sel.v.size ? [...s.sel.v] : Array.from({ length: nVerts(o.mesh) }, (_, i) => i);
  const v = o.mesh.v.slice();
  for (const i of verts) {
    const p = new Vector3(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]).applyMatrix4(toT);
    const c = q.closest(p);
    if (!c) continue;
    c.point.applyMatrix4(back);
    v[i * 3] = c.point.x; v[i * 3 + 1] = c.point.y; v[i * 3 + 2] = c.point.z;
  }
  if (s.mode === 'edit') editOp('Snap to surface', (m) => ({ mesh: { ...m, v }, sel: s.sel }));
  else s.commit('Snap to surface', { doc: withObject(s.doc, o.id, { mesh: { ...o.mesh, v } }) });
}

/** Object ▸ Quad Remesh: replaces the active mesh with an all-quad remesh of about `targetFaces` faces. */
export function quadRemeshActive(targetFaces = 1000, relax = 4) {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!o || (o.kind ?? 'mesh') !== 'mesh') return fail('Select a mesh.');
  try {
    const r = quadRemesh(o.mesh, targetFaces, relax);
    s.commit('Quad remesh', { doc: withObject(s.doc, o.id, { mesh: r.mesh, shapeKeys: undefined, multires: undefined }) });
    say(`Quad remesh: ${r.faces.toLocaleString()} quads (${(100 * r.quads / Math.max(1, r.faces)).toFixed(0)} % quads, cell ${r.cell.toFixed(2)} mm)`);
    return r;
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** Adds a mesh object to retopologise the active one: Shrinkwrap to it and enter Poly Build. */
export function newRetopoMesh() {
  const s = useStudio.getState();
  const ref = activeObject(s);
  if (!ref || (ref.kind ?? 'mesh') !== 'mesh') return fail('Select the high-poly mesh first.');
  const o = addObject(`${ref.name}_retopo`, makePoly([], []), [...ref.position] as V3, { rotation: [...ref.rotation] as V3, scale: [...ref.scale] as V3 });
  const st = useStudio.getState();
  const md = { id: sid('m'), type: 'shrinkwrap' as const, name: 'Shrinkwrap', show: true, params: { object: ref.id, mode: 'nearest', offset: 0.05, axis: 'normal', negative: true, positive: true } };
  st.commit('Shrinkwrap to reference', { doc: withObject(st.doc, o.id, { modifiers: [md] }) });
  useStudio.setState({ mode: 'edit', sel: emptySel(), selectMode: 'vert' });
  startPolyBuild(ref.id);
}

// ---------------------------------------------------------------- menus

const S = () => useStudio.getState();
const extra: Operator[] = [
  { id: 'add.gpencil', label: 'Grease Pencil (draw strokes)', menu: 'Add', modes: ['object'], run: () => void addGPencil(true) },
  { id: 'add.text', label: 'Text', menu: 'Add', modes: ['object'], run: () => void addText() },
  { id: 'add.metaball', label: 'Metaball', menu: 'Add', modes: ['object'], run: () => addMeta('ball') },
  { id: 'add.metacapsule', label: 'Metaball: Capsule', menu: 'Add', modes: ['object'], run: () => addMeta('capsule') },
  { id: 'add.rigHuman', label: 'Armature: Person (control rig)', menu: 'Add', modes: ['object'], run: () => addRig('human') },
  { id: 'add.rigAnimal', label: 'Armature: Four-legged animal (control rig)', menu: 'Add', modes: ['object'], run: () => addRig('quadruped') },
  { id: 'add.refImage', label: 'Reference image…', menu: 'Add', modes: ['object'], run: () => { const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.onchange = () => { const f = i.files?.[0]; if (f) void addRefImage(f); }; i.click(); } },
  { id: 'obj.collection', label: 'Group into a new collection', menu: 'Object', modes: ['object'], run: () => { if (!S().selected.length) return fail('Select objects first.'); addCollection(); } },
  { id: 'anim.marker', label: 'Add marker', menu: 'Animation', modes: ['object'], run: () => void addMarker() },
  { id: 'anim.motion', label: 'Show motion path', menu: 'Animation', modes: ['object'], run: showMotionPaths },
  { id: 'pose.motion', label: 'Show motion path of the bone', menu: 'Pose', modes: ['pose'], run: showMotionPaths },
  { id: 'add.lattice', label: 'Lattice around the active mesh', menu: 'Add', modes: ['object'], run: addLattice },
  { id: 'add.surfPatch', label: 'Spline surface: Patch', menu: 'Add', modes: ['object'], run: () => addSurface('patch') },
  { id: 'add.surfTube', label: 'Spline surface: Tube', menu: 'Add', modes: ['object'], run: () => addSurface('tube') },
  { id: 'add.surfTorus', label: 'Spline surface: Torus', menu: 'Add', modes: ['object'], run: () => addSurface('torus') },
  { id: 'anim.graph', label: 'Graph editor', menu: 'Animation', modes: ['object'], run: () => useAnimUI.setState({ graph: true }) },
  { id: 'anim.nla', label: 'NLA editor (animation clips)', menu: 'Animation', modes: ['object'], run: () => useAnimUI.setState({ nla: true }) },
  { id: 'add.curvePath', label: 'Curve: Path', menu: 'Add', modes: ['object'], run: () => void addCurve('path') },
  { id: 'add.curveCircle', label: 'Curve: Circle', menu: 'Add', modes: ['object'], run: () => void addCurve('circle') },
  { id: 'add.curveBezier', label: 'Curve: Bezier', menu: 'Add', modes: ['object'], run: () => void addCurve('bezier') },
  { id: 'pose.ik', label: 'Add IK with target bone', menu: 'Pose', key: 'Shift+I', modes: ['pose'], run: () => void addIKWithTarget() },
  { id: 'pose.grab', label: 'Move bone', menu: 'Pose', key: 'G', modes: ['pose'], run: grabBone },
  { id: 'obj.trackTo', label: 'Constraint: Track To (selected → active)', menu: 'Object', modes: ['object'], run: () => { const t = S().selected.find((x) => x !== S().active); if (!t) return fail('Select the target, then the object to aim (active).'); addObjectConstraint('trackTo', { target: t }); } },
  { id: 'obj.childOf', label: 'Constraint: Child Of (selected → active)', menu: 'Object', modes: ['object'], run: () => { const t = S().selected.find((x) => x !== S().active); if (!t) return fail('Select the parent, then the child (active).'); addObjectConstraint('childOf', { target: t }); } },
  { id: 'obj.followPath', label: 'Constraint: Follow Path (curve)', menu: 'Object', modes: ['object'], run: () => void addObjectConstraint('followPath') },
  { id: 'obj.quadRemesh', label: 'Quad remesh (1000 faces)…', menu: 'Object', modes: ['object'], run: () => void quadRemeshActive(1000) },
  { id: 'obj.retopo', label: 'New retopology mesh (Shrinkwrap + Poly Build)', menu: 'Object', modes: ['object'], run: newRetopoMesh },
  { id: 'obj.shapeKey', label: 'Add shape key', menu: 'Object', modes: ['object'], run: () => { const o = activeObject(); if (!o?.shapeKeys) addShapeKey(); addShapeKey({ name: undefined }); } },
  { id: 'obj.multires', label: 'Multires: subdivide', menu: 'Object', modes: ['object'], run: () => multiresSubdivide() },
  { id: 'mesh.polybuild', label: 'Poly Build (retopology)', menu: 'Mesh', modes: ['edit'], run: () => startPolyBuild() },
  { id: 'mesh.snapSurface', label: 'Snap selection to reference surface', menu: 'Mesh', modes: ['edit'], run: () => snapToSurface() },
  { id: 'gp.draw', label: 'Draw', menu: 'Draw', key: 'D', modes: ['draw'], run: () => setGPBrush({ tool: 'draw' }) },
  { id: 'gp.erase', label: 'Eraser', menu: 'Draw', key: 'E', modes: ['draw'], run: () => setGPBrush({ tool: 'erase' }) },
  { id: 'gp.blank', label: 'Insert blank keyframe', menu: 'Draw', key: 'I', modes: ['draw'], run: () => insertGPFrame('blank') },
  { id: 'gp.dupFrame', label: 'Duplicate keyframe', menu: 'Draw', modes: ['draw'], run: () => insertGPFrame('duplicate') },
  { id: 'gp.delFrame', label: 'Delete keyframe', menu: 'Draw', key: 'X', modes: ['draw'], run: () => deleteGPFrame() },
  { id: 'gp.exit', label: 'Object mode', menu: 'Draw', key: 'Tab', modes: ['draw'], run: () => setMode('object') },
];
for (const op of extra) if (!OPERATORS.some((o) => o.id === op.id)) OPERATORS.push(op);
// commands available in every mode (undo, redo, view, timeline …) also work in Draw mode
for (const op of OPERATORS) if (!op.id.startsWith('mode.') && op.modes.length >= 6 && !op.modes.includes('draw')) op.modes = [...op.modes, 'draw'];
void useGP;
