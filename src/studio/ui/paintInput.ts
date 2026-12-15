// Viewport input for Texture Paint, Weight Paint, Pose mode and armature Edit mode.
import { Matrix4, Quaternion, Euler, Vector3, type Intersection, type Mesh } from 'three';
import { activeObject, fail, objectMatrix, useStudio, withObject } from '../store';
import { rayAt, toScreen, view, worldPerPixel, pickBone } from '../viewCtx';
import { newStroke, paintDab, fillTexture, type PaintStroke } from '../textures';
import { commitTexture } from '../texActions';
import { beginWeightStroke, endWeightStroke, setPose, weightDab, type WeightStroke } from '../rigActions';
import { boneFrames, IDENTITY_POSE } from '../rig';
import { topo } from '../mesh/poly';
import { brushCursor, weightRef } from './Scene';
import type { StudioObject } from '../types';

type V3 = [number, number, number];

let tex: { id: string; stroke: PaintStroke; last: Vector3 | null } | null = null;
let wst: { ws: WeightStroke; last: Vector3 | null; nb: { off: Uint32Array; idx: Uint32Array } } | null = null;
let dragBefore: import('../types').StudioDoc | null = null;
let poseDrag: { arm: string; bone: string; cx: number; cy: number; a0: number; q0: Quaternion; axisLocal: Vector3 } | null = null;
let editDrag: { arm: string; bone: string; end: 'head' | 'tail'; plane: { p: Vector3; n: Vector3 }; inv: Matrix4; start: V3; children: string[] } | null = null;
/** Clone tool source (UV) set with Ctrl+click. */
export const cloneSource: { uv: [number, number] | null } = { uv: null };

const activeHit = (x: number, y: number): Intersection | null => {
  const s = useStudio.getState();
  const m = s.active ? (view.meshes.get(s.active) as Mesh | undefined) : undefined;
  if (!m) return null;
  return rayAt(x, y).intersectObject(m, false)[0] ?? null;
};

/** Texels per world unit on the hit triangle (so the brush keeps its screen size). */
function texelsPerWorld(h: Intersection, w: number, hgt: number): number {
  const g = (h.object as Mesh).geometry;
  const pos = g.getAttribute('position'), uv = g.getAttribute('uv');
  if (!h.face || !uv) return w;
  const { a, b, c } = h.face;
  const M = h.object.matrixWorld;
  const P = (i: number) => new Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(M);
  const A = P(a), B = P(b), C = P(c);
  const area3 = B.clone().sub(A).cross(C.clone().sub(A)).length() / 2;
  const ua = uv.getX(a) * w, va = uv.getY(a) * hgt, ub = uv.getX(b) * w, vb = uv.getY(b) * hgt, uc = uv.getX(c) * w, vc = uv.getY(c) * hgt;
  const area2 = Math.abs((ub - ua) * (vc - va) - (uc - ua) * (vb - va)) / 2;
  return area3 > 1e-12 && area2 > 1e-12 ? Math.sqrt(area2 / area3) : w / 100;
}

function activeTextureOf(o: StudioObject | null) {
  const s = useStudio.getState();
  const texs = s.doc.textures ?? [];
  const mat = o ? s.doc.materials.find((m) => m.id === o.materials[0]) : undefined;
  return texs.find((t) => t.id === s.activeTexture) ?? texs.find((t) => t.id === mat?.map) ?? null;
}

function armatureFor(o: StudioObject | null) {
  if (!o) return null;
  const s = useStudio.getState();
  const md = o.modifiers.find((m) => m.type === 'armature');
  return md ? s.doc.objects.find((x) => x.id === md.params.object && x.armature) ?? null : null;
}

function texDab(h: Intersection, pressure: number) {
  if (!tex || !h.uv) return;
  const s = useStudio.getState();
  const t = (s.doc.textures ?? []).find((x) => x.id === tex!.id);
  if (!t) return;
  const R = s.texBrush.radius * worldPerPixel(h.point);
  const r = R * texelsPerWorld(h, t.w, t.h);
  paintDab(t, h.uv.x, h.uv.y, r, s.texBrush, tex.stroke, pressure);
  if (s.texBrush.symmetryX) {
    // mirror across the object's local X = 0 plane and find the surface there
    const o = activeObject(s)!;
    const M = objectMatrix(o), inv = M.clone().invert();
    const lp = h.point.clone().applyMatrix4(inv);
    const ln = h.face ? h.face.normal.clone() : new Vector3(0, 0, 1);
    lp.x = -lp.x; ln.x = -ln.x;
    const wp = lp.clone().applyMatrix4(M), wn = ln.transformDirection(M).normalize();
    const m = view.meshes.get(o.id) as Mesh | undefined;
    if (m) {
      const rc = rayAt(0, 0);
      rc.set(wp.clone().addScaledVector(wn, R * 2), wn.clone().negate());
      const h2 = rc.intersectObject(m, false)[0];
      const mirrorStroke: PaintStroke = { ...tex.stroke, last: null };
      if (h2?.uv) paintDab(t, h2.uv.x, h2.uv.y, r, s.texBrush, mirrorStroke, pressure);
    }
  }
  view.invalidate();
}

function weightAt(h: Intersection) {
  if (!wst) return;
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === wst!.ws.objId);
  const verts = weightRef.positions;
  if (!o || !verts) return;
  const inv = objectMatrix(o).invert();
  const sc = (Math.abs(o.scale[0]) + Math.abs(o.scale[1]) + Math.abs(o.scale[2])) / 3 || 1;
  const R = (s.weightBrush.radius * worldPerPixel(h.point)) / sc;
  const lp = h.point.clone().applyMatrix4(inv);
  weightDab(wst.ws, verts, [lp.x, lp.y, lp.z], R, s.weightBrush, wst.nb);
  if (s.weightBrush.symmetryX) weightDab(wst.ws, verts, [-lp.x, lp.y, lp.z], R, s.weightBrush, wst.nb);
  weightRef.colorsFor?.(wst.ws.groups[wst.ws.group]!);
}

/** Bone frame helpers for posing. */
function boneWorld(arm: StudioObject, boneId: string) {
  const f = boneFrames(arm.armature!);
  const P = f.posed.get(boneId)!;
  const p = arm.armature!.pose[boneId] ?? IDENTITY_POSE;
  const local = new Matrix4().compose(new Vector3(...p.loc), new Quaternion().setFromEuler(new Euler(...p.rot, 'XYZ')), new Vector3(...p.scale));
  const base = objectMatrix(arm).multiply(P.clone().multiply(local.clone().invert()));
  const head = new Vector3().setFromMatrixPosition(objectMatrix(arm).multiply(P));
  return { base, head };
}

/** Pointer down: returns true when the event was used. */
export function paintDown(x: number, y: number, e: PointerEvent): boolean {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (s.mode === 'texture') {
    const h = activeHit(x, y);
    if (!h) return false;
    const t = activeTextureOf(o);
    if (!t) { fail('Add a texture to paint on (Paint panel → New texture).'); return true; }
    if (s.texBrush.tool === 'fill') {
      fillTexture(t, s.texBrush.color, s.texBrush.strength);
      commitTexture(t.id, 'Fill');
      return true;
    }
    if (s.texBrush.tool === 'clone' && (e.ctrlKey || e.metaKey)) {
      cloneSource.uv = h.uv ? [h.uv.x, h.uv.y] : null;
      useStudio.setState({ message: 'Clone source set: now paint elsewhere.' });
      return true;
    }
    if (s.texBrush.tool === 'clone' && !cloneSource.uv) { fail('Ctrl+click to set the clone source first.'); return true; }
    tex = { id: t.id, stroke: newStroke(), last: null };
    if (s.texBrush.tool === 'clone' && cloneSource.uv && h.uv) {
      tex.stroke.cloneOffset = [(cloneSource.uv[0] - h.uv.x) * t.w, -(cloneSource.uv[1] - h.uv.y) * t.h];
    }
    texDab(h, e.pointerType === 'pen' && e.pressure ? e.pressure : 1);
    tex.last = h.point.clone();
    return true;
  }
  if (s.mode === 'weight') {
    // clicking a bone picks the group to paint
    const pb = pickBone(x, y, undefined, 8);
    if (pb) { useStudio.setState({ activeBone: pb.bone }); return true; }
    const h = activeHit(x, y);
    if (!h || !o) return false;
    const arm = armatureFor(o);
    if (!arm) { fail('Parent the mesh to an armature first (Rig panel).'); return true; }
    const bone = arm.armature!.bones.find((b) => b.id === s.activeBone) ?? arm.armature!.bones[0];
    if (!bone) return true;
    if (s.activeBone !== bone.id) useStudio.setState({ activeBone: bone.id });
    const ws = beginWeightStroke(o.id, bone.name);
    if (!ws) return false;
    const t = topo(o.mesh);
    const nv = o.mesh.v.length / 3;
    const off = new Uint32Array(nv + 1);
    for (let v = 0; v < nv; v++) off[v + 1] = off[v]! + (t.veo[v + 1]! - t.veo[v]!);
    const idx = new Uint32Array(off[nv]!);
    for (let v = 0; v < nv; v++) { let k = off[v]!; for (let j = t.veo[v]!; j < t.veo[v + 1]!; j++) { const ed = t.ve[j]!; idx[k++] = t.edges[ed * 2] === v ? t.edges[ed * 2 + 1]! : t.edges[ed * 2]!; } }
    wst = { ws, last: null, nb: { off, idx } };
    weightAt(h);
    wst.last = h.point.clone();
    return true;
  }
  if (s.mode === 'pose' && o?.armature) {
    const pb = pickBone(x, y, o.id);
    if (!pb) return false;
    useStudio.setState({ activeBone: pb.bone });
    const { base, head } = boneWorld(o, pb.bone);
    const sh = toScreen(head);
    const viewDir = new Vector3();
    view.camera?.getWorldDirection(viewDir);
    // rotation axis (the view direction) expressed in the bone's own frame
    const rotOnly = new Matrix4().extractRotation(base);
    const axisLocal = viewDir.clone().applyMatrix4(rotOnly.clone().invert()).normalize();
    const p = o.armature.pose[pb.bone] ?? IDENTITY_POSE;
    dragBefore = s.doc;
    poseDrag = { arm: o.id, bone: pb.bone, cx: sh.x, cy: sh.y, a0: Math.atan2(y - sh.y, x - sh.x), q0: new Quaternion().setFromEuler(new Euler(...p.rot, 'XYZ')), axisLocal };
    return true;
  }
  if (s.mode === 'edit' && o?.armature) {
    const pb = pickBone(x, y, o.id);
    if (!pb) { useStudio.setState({ activeBone: null }); return true; }
    useStudio.setState({ activeBone: pb.bone });
    const b = o.armature.bones.find((q) => q.id === pb.bone)!;
    const M = objectMatrix(o);
    const hS = toScreen(new Vector3(...b.head).applyMatrix4(M)), tS = toScreen(new Vector3(...b.tail).applyMatrix4(M));
    const end = Math.hypot(tS.x - x, tS.y - y) < Math.hypot(hS.x - x, hS.y - y) ? 'tail' : 'head';
    const p = new Vector3(...(end === 'tail' ? b.tail : b.head)).applyMatrix4(M);
    const n = new Vector3();
    view.camera?.getWorldDirection(n);
    const start = (end === 'tail' ? b.tail : b.head) as V3;
    // children whose head sits on this tail follow it (connected bones)
    const children = end === 'tail' ? o.armature.bones.filter((c) => c.parent === b.id && Math.hypot(c.head[0] - b.tail[0], c.head[1] - b.tail[1], c.head[2] - b.tail[2]) < 1e-6).map((c) => c.id) : [];
    dragBefore = s.doc;
    editDrag = { arm: o.id, bone: b.id, end, plane: { p, n }, inv: M.clone().invert(), start: [...start] as V3, children };
    return true;
  }
  return false;
}

export function paintMove(x: number, y: number, e: PointerEvent): boolean {
  const s = useStudio.getState();
  if (tex) {
    const h = activeHit(x, y);
    if (!h) return true;
    const R = s.texBrush.radius * worldPerPixel(h.point);
    const from = tex.last ?? h.point;
    const steps = Math.min(24, Math.max(1, Math.floor(from.distanceTo(h.point) / Math.max(1e-6, R * 0.25))));
    if (from.distanceTo(h.point) < R * 0.2) return true;
    // dabs along the stroke: re-cast between the last point and this one so the UVs are right
    const m = h.object as Mesh;
    for (let i = 1; i <= steps; i++) {
      const pt = from.clone().lerp(h.point, i / steps);
      const sp = toScreen(pt);
      const hi = rayAt(sp.x, sp.y).intersectObject(m, false)[0];
      if (hi) texDab(hi, e.pointerType === 'pen' && e.pressure ? e.pressure : 1);
    }
    tex.last = h.point.clone();
    return true;
  }
  if (wst) {
    const h = activeHit(x, y);
    if (h) {
      const R = s.weightBrush.radius * worldPerPixel(h.point);
      if (!wst.last || wst.last.distanceTo(h.point) > R * 0.2) { weightAt(h); wst.last = h.point.clone(); }
    }
    return true;
  }
  if (poseDrag) {
    const a = Math.atan2(y - poseDrag.cy, x - poseDrag.cx) - poseDrag.a0;
    // screen y grows downward: dragging clockwise turns the bone clockwise as seen
    const q = new Quaternion().setFromAxisAngle(poseDrag.axisLocal, -a).multiply(poseDrag.q0);
    const eu = new Euler().setFromQuaternion(q, 'XYZ');
    setPose(poseDrag.bone, { rot: [eu.x, eu.y, eu.z] }, 'Rotate bone', poseDrag.arm, false);
    return true;
  }
  if (editDrag) {
    const r = rayAt(x, y).ray;
    const { p, n } = editDrag.plane;
    const d = n.dot(r.direction);
    if (Math.abs(d) < 1e-6) return true;
    const t = p.clone().sub(r.origin).dot(n) / d;
    const w = r.origin.clone().addScaledVector(r.direction, t).applyMatrix4(editDrag.inv);
    const pos: V3 = [w.x, w.y, w.z];
    const o = s.doc.objects.find((q) => q.id === editDrag!.arm);
    if (!o?.armature) return true;
    const bones = o.armature.bones.map((b) => {
      if (b.id === editDrag!.bone) return editDrag!.end === 'tail' ? { ...b, tail: pos } : { ...b, head: pos };
      if (editDrag!.children.includes(b.id)) return { ...b, head: pos };
      return b;
    });
    useStudio.setState({ doc: withObject(s.doc, o.id, { armature: { ...o.armature, bones } }) });
    return true;
  }
  // hover: brush circle for the paint modes
  if (s.mode === 'texture' || s.mode === 'weight') {
    const h = activeHit(x, y);
    brushCursor.visible = !!h;
    if (h) {
      brushCursor.point.copy(h.point);
      brushCursor.normal.copy(h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new Vector3(0, 0, 1));
      brushCursor.radius = (s.mode === 'texture' ? s.texBrush.radius : s.weightBrush.radius) * worldPerPixel(h.point);
    }
    view.invalidate();
  }
  return false;
}

export function paintUp(): boolean {
  const s = useStudio.getState();
  if (tex) { const id = tex.id; tex = null; commitTexture(id); return true; }
  if (wst) {
    const o = s.doc.objects.find((x) => x.id === wst!.ws.objId) ?? null;
    const arm = armatureFor(o);
    endWeightStroke(wst.ws, s.weightBrush.normalize, arm?.armature?.bones.map((b) => b.name) ?? []);
    wst = null;
    return true;
  }
  if (poseDrag) {
    poseDrag = null;
    // one undo step for the whole drag
    const final = s.doc;
    if (dragBefore) useStudio.setState({ doc: dragBefore });
    dragBefore = null;
    useStudio.getState().commit('Rotate bone', { doc: final });
    return true;
  }
  if (editDrag) {
    editDrag = null;
    const final = s.doc;
    if (dragBefore) useStudio.setState({ doc: dragBefore });
    dragBefore = null;
    useStudio.getState().commit('Move bone', { doc: final });
    return true;
  }
  return false;
}

export const painting = () => !!(tex || wst || poseDrag || editDrag);
