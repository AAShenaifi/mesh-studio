// Interactive transforms (G / R / S with axis keys, typed values, snapping, proportional editing)
// and value drags (inset / bevel width), driven by the mouse like Blender's modal operators.
import { Euler, Matrix4, Plane, Quaternion, Vector3 } from 'three';
import { bounds, nVerts, type Poly, type V3 } from './mesh/poly';
import { selVerts } from './mesh/select';
import { activeObject, objectById, objectMatrix, say, useStudio, withObject, type AdjustParam, type TransformKind } from './store';
import { cameraDir, rayAt, toScreen, view, worldPerPixel } from './viewCtx';
import type { StudioDoc } from './types';

type Axis = 'x' | 'y' | 'z' | null;
const AXES: Record<'x' | 'y' | 'z', Vector3> = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) };

interface TransformSession {
  type: 'transform';
  kind: TransformKind;
  label: string;
  axis: Axis;
  planar: boolean;
  typed: string;
  start: { x: number; y: number };
  pivot: Vector3;
  pivotScreen: { x: number; y: number };
  origDoc: StudioDoc;
  /** Object mode: objects and their transforms at the start. */
  objects: Array<{ id: string; position: V3; rotation: V3; scale: V3 }>;
  /** Edit mode: moving vertices and their weights (proportional editing). */
  edit: { id: string; mesh: Poly; verts: Uint32Array; weights: Float32Array; matrix: Matrix4; inv: Matrix4 } | null;
  /** Locked direction (extrude along normal). */
  constraintDir: Vector3 | null;
  value: number;
  vec: Vector3;
}

interface ValueSession {
  type: 'value';
  label: string;
  start: { x: number; y: number };
  pivotScreen: { x: number; y: number };
  perPx: number;
  base: number;
  typed: string;
  value: number;
  /** Integer adjusted with the mouse wheel (segments / cuts). */
  steps: number;
  apply: (value: number, steps: number) => void;
  cancel: () => void;
  confirm: (value: number, steps: number) => void;
}

let session: TransformSession | ValueSession | null = null;
export const modalActive = () => !!session;

function median(points: Vector3[]): Vector3 {
  const c = new Vector3();
  for (const p of points) c.add(p);
  return points.length ? c.multiplyScalar(1 / points.length) : c;
}

/** Starts G / R / S. `moving` / `dir` come from extrude and duplicate. */
export function startTransform(kind: TransformKind, opts: { moving?: number[]; dir?: V3; label?: string } = {}) {
  const s = useStudio.getState();
  if (session) return;
  const mouse = { ...view.mouse };
  if (s.mode === 'object') {
    const objs = s.selected.map((id) => objectById(id, s)).filter((o): o is NonNullable<typeof o> => !!o);
    if (!objs.length) return;
    const pivot = s.pivot === 'cursor' ? new Vector3(...s.doc.cursor) : median(objs.map((o) => new Vector3(...o.position)));
    session = {
      type: 'transform', kind, label: opts.label ?? ({ grab: 'Move', rotate: 'Rotate', scale: 'Scale' } as const)[kind], axis: null, planar: false, typed: '',
      start: mouse, pivot, pivotScreen: toScreen(pivot), origDoc: s.doc,
      objects: objs.map((o) => ({ id: o.id, position: [...o.position], rotation: [...o.rotation], scale: [...o.scale] })),
      edit: null, constraintDir: null, value: 0, vec: new Vector3(),
    };
  } else if (s.mode === 'edit') {
    const o = activeObject(s);
    if (!o) return;
    const verts = opts.moving ?? [...selVerts(o.mesh, s.sel, s.selectMode)];
    if (!verts.length) return say('Nothing selected');
    const matrix = objectMatrix(o);
    const inv = matrix.clone().invert();
    const pts = verts.map((v) => new Vector3(o.mesh.v[v * 3]!, o.mesh.v[v * 3 + 1]!, o.mesh.v[v * 3 + 2]!).applyMatrix4(matrix));
    const pivot = s.pivot === 'cursor' ? new Vector3(...s.doc.cursor) : median(pts);
    // proportional editing: unselected vertices within the radius follow with a falloff
    let allVerts = Uint32Array.from(verts);
    let weights = new Float32Array(verts.length).fill(1);
    if (s.proportional.on && !opts.moving) ({ verts: allVerts, weights } = proportionalWeights(o.mesh, verts, s.proportional.radius, s.proportional.falloff, matrix));
    let dir: Vector3 | null = null;
    if (opts.dir) dir = new Vector3(...opts.dir).transformDirection(matrix).normalize();
    session = {
      type: 'transform', kind, label: opts.label ?? ({ grab: 'Move', rotate: 'Rotate', scale: 'Scale' } as const)[kind], axis: null, planar: false, typed: '',
      start: mouse, pivot, pivotScreen: toScreen(pivot), origDoc: s.doc, objects: [],
      edit: { id: o.id, mesh: o.mesh, verts: allVerts, weights, matrix, inv },
      constraintDir: dir && dir.lengthSq() > 0 ? dir : null, value: 0, vec: new Vector3(),
    };
  } else return;
  if (view.controls) view.controls.enabled = false;
  refreshInfo();
}

function proportionalWeights(m: Poly, sel: number[], radius: number, fall: string, matrix: Matrix4) {
  const n = nVerts(m);
  const world = (i: number) => new Vector3(m.v[i * 3]!, m.v[i * 3 + 1]!, m.v[i * 3 + 2]!).applyMatrix4(matrix);
  const sp = sel.map(world);
  const selSet = new Set(sel);
  const verts: number[] = [...sel];
  const weights: number[] = sel.map(() => 1);
  // bounding box of the selection grown by the radius, then exact distances
  const b = bounds(Float32Array.from(sp.flatMap((p) => [p.x, p.y, p.z])));
  for (let i = 0; i < n; i++) {
    if (selSet.has(i)) continue;
    const p = world(i);
    if (p.x < b.min[0] - radius || p.y < b.min[1] - radius || p.z < b.min[2] - radius || p.x > b.max[0] + radius || p.y > b.max[1] + radius || p.z > b.max[2] + radius) continue;
    let d = Infinity;
    for (const q of sp) { const e = p.distanceToSquared(q); if (e < d) d = e; }
    d = Math.sqrt(d) / radius;
    if (d >= 1) continue;
    const x = 1 - d;
    const w = fall === 'linear' ? x : fall === 'sharp' ? x * x : fall === 'sphere' ? Math.sqrt(1 - d * d) : fall === 'constant' ? 1 : x * x * (3 - 2 * x);
    verts.push(i);
    weights.push(w);
  }
  return { verts: Uint32Array.from(verts), weights: Float32Array.from(weights) };
}

/** Starts a value drag (inset thickness, bevel width…). */
export function startValue(label: string, pivotWorld: V3, opts: { base?: number; steps?: number; apply: (v: number, steps: number) => void; cancel: () => void; confirm: (v: number, steps: number) => void }) {
  if (session) return;
  const mouse = { ...view.mouse };
  session = {
    type: 'value', label, start: mouse, pivotScreen: toScreen(pivotWorld), perPx: worldPerPixel(pivotWorld), base: opts.base ?? 0, typed: '', value: opts.base ?? 0, steps: opts.steps ?? 0,
    apply: opts.apply, cancel: opts.cancel, confirm: opts.confirm,
  };
  if (view.controls) view.controls.enabled = false;
  refreshInfo();
}

function axisLine(axis: 'x' | 'y' | 'z', s: TransformSession) {
  return s.constraintDir && !s.axis ? s.constraintDir : AXES[axis];
}

/** Closest point parameter t on the line (p + t·d) to the mouse ray. */
function lineParam(p: Vector3, d: Vector3, mx: number, my: number): number {
  const r = rayAt(mx, my).ray;
  const w0 = p.clone().sub(r.origin);
  const a = d.dot(d), b = d.dot(r.direction), c = r.direction.dot(r.direction), dd = d.dot(w0), e = r.direction.dot(w0);
  const den = a * c - b * b;
  if (Math.abs(den) < 1e-9) return 0;
  return (b * e - c * dd) / den;
}

function planeHit(p: Vector3, n: Vector3, mx: number, my: number): Vector3 | null {
  const r = rayAt(mx, my).ray;
  return r.intersectPlane(new Plane().setFromNormalAndCoplanarPoint(n, p), new Vector3());
}

export function modalMove(mx: number, my: number, ev: { shift: boolean; ctrl: boolean }) {
  if (!session) return;
  view.mouse = { x: mx, y: my };
  if (session.type === 'value') {
    const s = session;
    if (!s.typed) {
      const d0 = Math.hypot(s.start.x - s.pivotScreen.x, s.start.y - s.pivotScreen.y);
      const d1 = Math.hypot(mx - s.pivotScreen.x, my - s.pivotScreen.y);
      let v = s.base + (d1 - d0) * s.perPx * (ev.shift ? 0.1 : 1);
      if (ev.ctrl) v = Math.round(v * 10) / 10;
      s.value = Math.max(0, v);
    }
    s.apply(s.value, s.steps);
    refreshInfo();
    return;
  }
  applyTransform(mx, my, ev);
}

function applyTransform(mx: number, my: number, ev: { shift: boolean; ctrl: boolean }) {
  const s = session as TransformSession;
  const st = useStudio.getState();
  const snap = ev.ctrl !== st.snap.on;
  const fine = ev.shift ? 0.1 : 1;
  const typed = s.typed && s.typed !== '-' && s.typed !== '.' ? parseFloat(s.typed) : NaN;
  let M = new Matrix4();
  if (s.kind === 'grab') {
    let delta = new Vector3();
    if (!isNaN(typed)) {
      const d = s.axis || s.constraintDir ? axisLine((s.axis ?? 'x') as 'x', s) : AXES.x;
      delta = d.clone().multiplyScalar(typed);
    } else if ((s.axis && !s.planar) || (s.constraintDir && !s.axis)) {
      const d = axisLine((s.axis ?? 'x') as 'x', s);
      const t0 = lineParam(s.pivot, d, s.start.x, s.start.y);
      const t1 = lineParam(s.pivot, d, mx, my);
      let t = (t1 - t0) * fine;
      if (snap) t = Math.round(t / st.snap.move) * st.snap.move;
      delta = d.clone().multiplyScalar(t);
    } else {
      const n = s.axis && s.planar ? AXES[s.axis] : cameraDir().negate();
      const a = planeHit(s.pivot, n, s.start.x, s.start.y);
      const b = planeHit(s.pivot, n, mx, my);
      if (a && b) delta = b.sub(a).multiplyScalar(fine);
      if (snap) delta.set(Math.round(delta.x / st.snap.move) * st.snap.move, Math.round(delta.y / st.snap.move) * st.snap.move, Math.round(delta.z / st.snap.move) * st.snap.move);
    }
    s.vec.copy(delta);
    M = new Matrix4().makeTranslation(delta.x, delta.y, delta.z);
  } else if (s.kind === 'rotate') {
    let ang: number;
    if (!isNaN(typed)) ang = (typed * Math.PI) / 180;
    else {
      const a0 = Math.atan2(s.start.y - s.pivotScreen.y, s.start.x - s.pivotScreen.x);
      const a1 = Math.atan2(my - s.pivotScreen.y, mx - s.pivotScreen.x);
      ang = -(a1 - a0) * fine;
      if (snap) ang = (Math.round((ang * 180) / Math.PI / st.snap.rotate) * st.snap.rotate * Math.PI) / 180;
    }
    let axis = cameraDir().negate();
    if (s.axis) {
      const ax = AXES[s.axis].clone();
      // keep the screen direction intuitive: flip when the axis points away from the viewer
      axis = ax.dot(axis) < 0 ? ax.negate() : ax;
    }
    s.value = (ang * 180) / Math.PI;
    const R = new Matrix4().makeRotationAxis(axis.normalize(), ang);
    M = new Matrix4().makeTranslation(s.pivot.x, s.pivot.y, s.pivot.z).multiply(R).multiply(new Matrix4().makeTranslation(-s.pivot.x, -s.pivot.y, -s.pivot.z));
  } else {
    let f: number;
    if (!isNaN(typed)) f = typed;
    else {
      const d0 = Math.hypot(s.start.x - s.pivotScreen.x, s.start.y - s.pivotScreen.y) || 1;
      const d1 = Math.hypot(mx - s.pivotScreen.x, my - s.pivotScreen.y);
      f = 1 + (d1 / d0 - 1) * fine;
      if (snap) f = Math.round(f / st.snap.scale) * st.snap.scale;
    }
    s.value = f;
    const sv = new Vector3(1, 1, 1);
    if (s.axis && !s.planar) sv.set(s.axis === 'x' ? f : 1, s.axis === 'y' ? f : 1, s.axis === 'z' ? f : 1);
    else if (s.axis && s.planar) sv.set(s.axis === 'x' ? 1 : f, s.axis === 'y' ? 1 : f, s.axis === 'z' ? 1 : f);
    else sv.set(f, f, f);
    M = new Matrix4().makeTranslation(s.pivot.x, s.pivot.y, s.pivot.z).multiply(new Matrix4().makeScale(sv.x, sv.y, sv.z)).multiply(new Matrix4().makeTranslation(-s.pivot.x, -s.pivot.y, -s.pivot.z));
    s.vec.copy(sv);
  }
  // apply to the document (live, no history until confirmed)
  let doc = s.origDoc;
  if (s.edit) {
    const e = s.edit;
    const L = e.inv.clone().multiply(M).multiply(e.matrix);
    const v = e.mesh.v.slice();
    const p = new Vector3();
    for (let i = 0; i < e.verts.length; i++) {
      const k = e.verts[i]!;
      const w = e.weights[i]!;
      p.set(e.mesh.v[k * 3]!, e.mesh.v[k * 3 + 1]!, e.mesh.v[k * 3 + 2]!);
      const q = p.clone().applyMatrix4(L);
      v[k * 3] = p.x + (q.x - p.x) * w;
      v[k * 3 + 1] = p.y + (q.y - p.y) * w;
      v[k * 3 + 2] = p.z + (q.z - p.z) * w;
    }
    doc = withObject(doc, e.id, { mesh: { ...e.mesh, v } });
  } else {
    for (const o of s.objects) {
      const W = objectMatrix(o);
      const N = M.clone().multiply(W);
      const pos = new Vector3(), q = new Quaternion(), sc = new Vector3();
      N.decompose(pos, q, sc);
      let scale: V3 = [sc.x, sc.y, sc.z];
      if (s.kind === 'scale') {
        // scale along the object's own axes when it is not rotated by the transform
        scale = [o.scale[0] * s.vec.x, o.scale[1] * s.vec.y, o.scale[2] * s.vec.z];
        const piv = new Vector3(...o.position).sub(s.pivot).multiply(s.vec).add(s.pivot);
        doc = withObject(doc, o.id, { position: [piv.x, piv.y, piv.z], scale });
        continue;
      }
      const e = new Euler().setFromQuaternion(q, 'XYZ');
      doc = withObject(doc, o.id, { position: [pos.x, pos.y, pos.z], rotation: s.kind === 'rotate' ? [e.x, e.y, e.z] : o.rotation });
    }
  }
  useStudio.setState({ doc });
  refreshInfo();
}

function refreshInfo() {
  if (!session) {
    useStudio.setState({ modal: null });
    return;
  }
  if (session.type === 'value') {
    useStudio.setState({ modal: { kind: 'grab', axis: null, planar: false, typed: session.typed, readout: `${session.label}: ${session.value.toFixed(3)} mm${session.steps ? ` · ${session.steps} (wheel)` : ''}` } });
    return;
  }
  const s = session;
  const ax = s.axis ? `${s.planar ? 'not ' : 'along '}${s.axis.toUpperCase()}` : s.constraintDir ? 'along normal' : '';
  let readout = '';
  if (s.kind === 'grab') readout = `D: ${s.vec.x.toFixed(2)}  ${s.vec.y.toFixed(2)}  ${s.vec.z.toFixed(2)} mm (${s.vec.length().toFixed(2)})`;
  if (s.kind === 'rotate') readout = `Rot: ${s.value.toFixed(1)}°`;
  if (s.kind === 'scale') readout = `Scale: ${s.vec.x.toFixed(3)}, ${s.vec.y.toFixed(3)}, ${s.vec.z.toFixed(3)}`;
  useStudio.setState({ modal: { kind: s.kind, axis: s.axis, planar: s.planar, typed: s.typed, readout: `${s.label} ${ax} ${s.typed ? `[${s.typed}] ` : ''}${readout}` } });
}

export function modalKey(key: string, shift: boolean): boolean {
  if (!session) return false;
  const s = session;
  if (key === 'Escape') { cancelModal(); return true; }
  if (key === 'Enter' || key === ' ') { confirmModal(); return true; }
  const k = key.toLowerCase();
  if (s.type === 'transform' && (k === 'x' || k === 'y' || k === 'z')) {
    if (s.axis === k && s.planar === shift) { s.axis = null; s.planar = false; }
    else { s.axis = k; s.planar = shift; }
    modalMove(view.mouse.x, view.mouse.y, { shift: false, ctrl: false });
    return true;
  }
  if (s.type === 'transform' && (k === 'g' || k === 'r' || k === 's')) {
    // switch tool keeping the start
    const kind = k === 'g' ? 'grab' : k === 'r' ? 'rotate' : 'scale';
    if (kind !== s.kind) { s.kind = kind; s.typed = ''; modalMove(view.mouse.x, view.mouse.y, { shift: false, ctrl: false }); }
    return true;
  }
  if (/^[0-9.]$/.test(key) || key === '-' || key === 'Backspace') {
    if (key === 'Backspace') s.typed = s.typed.slice(0, -1);
    else if (key === '-') s.typed = s.typed.startsWith('-') ? s.typed.slice(1) : `-${s.typed}`;
    else s.typed += key;
    if (s.type === 'value') {
      const v = parseFloat(s.typed);
      if (!isNaN(v)) s.value = v;
    }
    modalMove(view.mouse.x, view.mouse.y, { shift: false, ctrl: false });
    return true;
  }
  return true; // swallow other keys while modal
}

export function modalWheel(dir: number): boolean {
  if (!session) return false;
  if (session.type === 'value') {
    session.steps = Math.max(1, session.steps + (dir > 0 ? -1 : 1));
    session.apply(session.value, session.steps);
    refreshInfo();
    return true;
  }
  const st = useStudio.getState();
  if (session.edit && st.proportional.on) {
    const radius = Math.max(0.01, st.proportional.radius * (dir > 0 ? 1 / 1.15 : 1.15));
    useStudio.setState({ proportional: { ...st.proportional, radius } });
    const e = session.edit;
    const sel = Array.from(e.verts).filter((_, i) => e.weights[i] === 1);
    const r = proportionalWeights(e.mesh, sel, radius, st.proportional.falloff, e.matrix);
    e.verts = r.verts;
    e.weights = r.weights;
    modalMove(view.mouse.x, view.mouse.y, { shift: false, ctrl: false });
    return true;
  }
  return true;
}

export function confirmModal() {
  if (!session) return;
  const s = session;
  session = null;
  if (view.controls) view.controls.enabled = true;
  if (s.type === 'value') {
    s.confirm(s.value, s.steps);
    useStudio.setState({ modal: null });
    return;
  }
  const final = useStudio.getState().doc;
  useStudio.setState({ doc: s.origDoc, modal: null });
  if (final !== s.origDoc) useStudio.getState().commit(s.label, { doc: final }, false);
  // auto keying (record button): key what was just transformed
  if (useStudio.getState().autoKey && !s.edit && final !== s.origDoc) {
    void import('./anim').then((a) => a.insertKeyframes(s.kind === 'grab' ? 'location' : s.kind === 'rotate' ? 'rotation' : 'scale', s.objects.map((o) => o.id)));
  }
  // offer the result for exact adjustment
  if (s.kind === 'grab') {
    const params: AdjustParam[] = [
      { key: 'x', label: 'Move X', kind: 'number', step: 0.1 },
      { key: 'y', label: 'Move Y', kind: 'number', step: 0.1 },
      { key: 'z', label: 'Move Z', kind: 'number', step: 0.1 },
    ];
    const orig = s;
    const before = useStudio.getState().past.length - 1;
    useStudio.setState({
      lastOp: {
        label: s.label, params, values: { x: +s.vec.x.toFixed(4), y: +s.vec.y.toFixed(4), z: +s.vec.z.toFixed(4) },
        run: (v) => {
          const st = useStudio.getState();
          const prev = st.past[before];
          if (!prev) return;
          const d = new Vector3(Number(v.x), Number(v.y), Number(v.z));
          let doc = prev.doc;
          if (orig.edit) {
            const e = orig.edit;
            const L = e.inv.clone().multiply(new Matrix4().makeTranslation(d.x, d.y, d.z)).multiply(e.matrix);
            const vv = e.mesh.v.slice();
            const p = new Vector3();
            for (let i = 0; i < e.verts.length; i++) {
              const k = e.verts[i]!, w = e.weights[i]!;
              p.set(e.mesh.v[k * 3]!, e.mesh.v[k * 3 + 1]!, e.mesh.v[k * 3 + 2]!);
              const q = p.clone().applyMatrix4(L);
              vv[k * 3] = p.x + (q.x - p.x) * w; vv[k * 3 + 1] = p.y + (q.y - p.y) * w; vv[k * 3 + 2] = p.z + (q.z - p.z) * w;
            }
            doc = withObject(doc, e.id, { mesh: { ...e.mesh, v: vv } });
          } else for (const o of orig.objects) doc = withObject(doc, o.id, { position: [o.position[0] + d.x, o.position[1] + d.y, o.position[2] + d.z] });
          useStudio.setState({ doc, lastOp: { ...useStudio.getState().lastOp!, values: v } });
        },
      },
    });
  }
}

export function cancelModal() {
  if (!session) return;
  const s = session;
  session = null;
  if (view.controls) view.controls.enabled = true;
  if (s.type === 'value') s.cancel();
  else useStudio.setState({ doc: s.origDoc });
  useStudio.setState({ modal: null });
}
