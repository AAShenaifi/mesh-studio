// Grease Pencil: stroke objects drawn in the viewport (on a view-aligned / axis plane or on surfaces),
// with layers, keyframed drawings for 2D animation (onion skin), an eraser and SVG export.
import { create } from 'zustand';
import { Matrix4, Plane, Vector3 } from 'three';
import { addObject, emptyMesh, fail, objectMatrix, say, setMode, sid, timelineOf, useStudio, withObject } from './store';
import type { StudioDoc, StudioObject } from './types';
import type { GPencilData, GPFrame, GPLayer, GPStroke } from './rigTypes';
import { rayAt, toScreen, view } from './viewCtx';
import { gpShown } from './gpMods';
import { registerViewInput } from './viewInput';
import type { V3 } from './mesh/poly';

export interface GPBrush {
  tool: 'draw' | 'erase';
  color: string;
  thickness: number;
  /** Fill colour for new strokes (null = no fill). */
  fill: string | null;
  placement: 'view' | 'front' | 'top' | 'side' | 'surface';
  eraser: 'point' | 'stroke';
  eraserRadius: number;
  /** Close new strokes. */
  cyclic: boolean;
  /** New keyframes start as a copy of the previous drawing. */
  additive: boolean;
}

export const useGP = create<{ brush: GPBrush; live: { objId: string; points: number[]; pressure: number[] } | null; cursor: { x: number; y: number } | null }>()(() => ({
  brush: { tool: 'draw', color: '#1b1b22', thickness: 0.6, fill: null, placement: 'view', eraser: 'point', eraserRadius: 16, cyclic: false, additive: false },
  live: null,
  cursor: null,
}));
export const setGPBrush = (p: Partial<GPBrush>) => useGP.setState((s) => ({ brush: { ...s.brush, ...p } }));

export function newLayer(name = 'Lines'): GPLayer {
  return { id: sid('gpl'), name, visible: true, locked: false, opacity: 1, frames: [] };
}

export function newGPencil(): GPencilData {
  const l = newLayer('Lines');
  return { layers: [l], active: l.id, onion: { on: true, before: 1, after: 1, opacity: 0.35 } };
}

/** Adds an empty grease pencil object at the 3D cursor and enters Draw mode. */
export function addGPencil(draw = true): StudioObject {
  const o = addObject('GPencil', emptyMesh(), undefined, { kind: 'gpencil', gpencil: newGPencil(), materials: [] });
  if (draw) setMode('draw');
  return o;
}

/** Drawing shown at a frame: the latest keyframe at or before it. */
export function frameAt(layer: GPLayer, frame: number): GPFrame | null {
  let best: GPFrame | null = null;
  for (const f of layer.frames) if (f.frame <= frame && (!best || f.frame > best.frame)) best = f;
  return best;
}

/** Keyframes before / after the shown one (onion skin), nearest first. */
export function onionFrames(layer: GPLayer, frame: number, before: number, after: number): { before: GPFrame[]; after: GPFrame[] } {
  const cur = frameAt(layer, frame);
  const sorted = [...layer.frames].sort((a, b) => a.frame - b.frame);
  const i = cur ? sorted.indexOf(cur) : -1;
  return {
    before: i > 0 ? sorted.slice(Math.max(0, i - before), i).reverse() : [],
    after: sorted.slice(i + 1, i + 1 + after),
  };
}

const gpOf = (id?: string) => {
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === (id ?? s.active));
  return o?.gpencil ? o : null;
};

function patchGP(o: StudioObject, gp: GPencilData, label: string, commit = true) {
  const s = useStudio.getState();
  const doc = withObject(s.doc, o.id, { gpencil: gp });
  if (commit) s.commit(label, { doc });
  else useStudio.setState({ doc });
}

const mapLayer = (gp: GPencilData, id: string, fn: (l: GPLayer) => GPLayer): GPencilData => ({ ...gp, layers: gp.layers.map((l) => (l.id === id ? fn(l) : l)) });

/** Adds a stroke to the active layer at the current frame (a new keyframe when there is none here). */
export function addStroke(stroke: GPStroke, id?: string): boolean {
  const o = gpOf(id);
  if (!o) return false;
  const gp = o.gpencil!;
  const layer = gp.layers.find((l) => l.id === gp.active) ?? gp.layers[0];
  if (!layer) return false;
  if (layer.locked) { fail(`Layer "${layer.name}" is locked.`); return false; }
  const frame = timelineOf(useStudio.getState().doc).frame;
  const next = mapLayer(gp, layer.id, (l) => {
    const at = l.frames.find((f) => f.frame === frame);
    if (at) return { ...l, frames: l.frames.map((f) => (f === at ? { ...f, strokes: [...f.strokes, stroke] } : f)) };
    const prev = useGP.getState().brush.additive ? frameAt(l, frame) : null;
    return { ...l, frames: [...l.frames, { frame, strokes: [...(prev?.strokes ?? []), stroke] }].sort((a, b) => a.frame - b.frame) };
  });
  patchGP(o, next, 'Draw stroke');
  return true;
}

// ---------------------------------------------------------------- layers and frames

export function addLayer(name?: string, id?: string) {
  const o = gpOf(id);
  if (!o) return;
  const gp = o.gpencil!;
  const names = new Set(gp.layers.map((l) => l.name));
  let n = name ?? 'Layer';
  for (let i = 1; names.has(n); i++) n = `${name ?? 'Layer'}.${String(i).padStart(3, '0')}`;
  const l = newLayer(n);
  patchGP(o, { ...gp, layers: [...gp.layers, l], active: l.id }, 'Add layer');
}
export function removeLayer(layerId: string, id?: string) {
  const o = gpOf(id);
  if (!o) return;
  const gp = o.gpencil!;
  const layers = gp.layers.filter((l) => l.id !== layerId);
  if (!layers.length) layers.push(newLayer());
  patchGP(o, { ...gp, layers, active: layers.some((l) => l.id === gp.active) ? gp.active : layers[layers.length - 1]!.id }, 'Remove layer');
}
export function setLayer(layerId: string, patch: Partial<GPLayer>, id?: string) {
  const o = gpOf(id);
  if (!o) return;
  patchGP(o, mapLayer(o.gpencil!, layerId, (l) => ({ ...l, ...patch })), 'Layer');
}
export function moveLayer(layerId: string, dir: -1 | 1, id?: string) {
  const o = gpOf(id);
  if (!o) return;
  const layers = [...o.gpencil!.layers];
  const i = layers.findIndex((l) => l.id === layerId), j = i + dir;
  if (i < 0 || j < 0 || j >= layers.length) return;
  [layers[i], layers[j]] = [layers[j]!, layers[i]!];
  patchGP(o, { ...o.gpencil!, layers }, 'Move layer');
}
export function setActiveLayer(layerId: string, id?: string) {
  const o = gpOf(id);
  if (o) patchGP(o, { ...o.gpencil!, active: layerId }, 'Active layer', false);
}
export function setOnion(patch: Partial<GPencilData['onion']>, id?: string) {
  const o = gpOf(id);
  if (o) patchGP(o, { ...o.gpencil!, onion: { ...o.gpencil!.onion, ...patch } }, 'Onion skin');
}

/** Inserts a keyframe on the active layer at the current frame: blank or a copy of the shown drawing. */
export function insertGPFrame(kind: 'blank' | 'duplicate', id?: string) {
  const o = gpOf(id);
  if (!o) return;
  const gp = o.gpencil!;
  const frame = timelineOf(useStudio.getState().doc).frame;
  patchGP(o, mapLayer(gp, gp.active, (l) => {
    const shown = frameAt(l, frame);
    const strokes = kind === 'duplicate' && shown ? shown.strokes.map((s) => ({ ...s, points: [...s.points], pressure: [...s.pressure] })) : [];
    return { ...l, frames: [...l.frames.filter((f) => f.frame !== frame), { frame, strokes }].sort((a, b) => a.frame - b.frame) };
  }), kind === 'blank' ? 'Insert blank keyframe' : 'Duplicate keyframe');
}
export function deleteGPFrame(id?: string) {
  const o = gpOf(id);
  if (!o) return;
  const gp = o.gpencil!;
  const frame = timelineOf(useStudio.getState().doc).frame;
  patchGP(o, mapLayer(gp, gp.active, (l) => {
    const shown = frameAt(l, frame);
    return { ...l, frames: l.frames.filter((f) => f !== shown) };
  }), 'Delete keyframe');
}

// ---------------------------------------------------------------- strokes from the pointer

/** World point for a screen position with the brush placement (null when nothing is hit). */
function placePoint(o: StudioObject, x: number, y: number, placement: GPBrush['placement'], plane: Plane | null): Vector3 | null {
  const ray = rayAt(x, y);
  if (placement === 'surface') {
    let best: { p: Vector3; n: Vector3; d: number } | null = null;
    for (const [id, m] of view.meshes) {
      if (id === o.id || id.startsWith('cage:') || !m.visible) continue;
      const h = ray.intersectObject(m, false)[0];
      if (h && (!best || h.distance < best.d)) best = { p: h.point.clone(), n: h.face ? h.face.normal.clone().transformDirection(m.matrixWorld) : new Vector3(), d: h.distance };
    }
    // a hair above the surface so the line is not hidden in it
    if (best) return best.p.addScaledVector(best.n, 0.05);
  }
  if (!plane) return null;
  const out = new Vector3();
  return ray.ray.intersectPlane(plane, out) ? out : null;
}

function drawPlane(o: StudioObject, placement: GPBrush['placement']): Plane {
  const origin = new Vector3(...useStudio.getState().doc.cursor);
  const M = objectMatrix(o);
  const n = new Vector3();
  if (placement === 'front') n.set(0, 1, 0).transformDirection(M);
  else if (placement === 'top') n.set(0, 0, 1).transformDirection(M);
  else if (placement === 'side') n.set(1, 0, 0).transformDirection(M);
  else view.camera?.getWorldDirection(n);
  if (placement !== 'view' && placement !== 'surface') origin.setFromMatrixPosition(M);
  return new Plane().setFromNormalAndCoplanarPoint(n.normalize(), origin);
}

let drawing: { objId: string; plane: Plane; inv: Matrix4; last: { x: number; y: number } | null; points: number[]; pressure: number[] } | null = null;
let erasing: { objId: string; gp: GPencilData; before: StudioDoc; changed: boolean } | null = null;

/** Starts a stroke at a canvas point (Draw mode). */
export function strokeBegin(x: number, y: number, pressure = 1): boolean {
  const s = useStudio.getState();
  const o = s.doc.objects.find((q) => q.id === s.active);
  if (!o?.gpencil) return false;
  const b = useGP.getState().brush;
  if (b.tool === 'erase') {
    erasing = { objId: o.id, gp: o.gpencil, before: s.doc, changed: false };
    eraseAt(x, y);
    return true;
  }
  drawing = { objId: o.id, plane: drawPlane(o, b.placement), inv: objectMatrix(o).invert(), last: null, points: [], pressure: [] };
  strokeMove(x, y, pressure);
  return true;
}

export function strokeMove(x: number, y: number, pressure = 1) {
  useGP.setState({ cursor: { x, y } });
  if (erasing) { eraseAt(x, y); return; }
  if (!drawing) return;
  if (drawing.last && Math.hypot(x - drawing.last.x, y - drawing.last.y) < 2) return;
  const o = useStudio.getState().doc.objects.find((q) => q.id === drawing!.objId);
  if (!o) return;
  const p = placePoint(o, x, y, useGP.getState().brush.placement, drawing.plane);
  if (!p) return;
  p.applyMatrix4(drawing.inv);
  drawing.points.push(p.x, p.y, p.z);
  drawing.pressure.push(Math.max(0.05, Math.min(1, pressure)));
  drawing.last = { x, y };
  useGP.setState({ live: { objId: drawing.objId, points: [...drawing.points], pressure: [...drawing.pressure] } });
  view.invalidate();
}

export function strokeEnd(): GPStroke | null {
  if (erasing) {
    const e = erasing;
    erasing = null;
    if (e.changed) {
      const s = useStudio.getState();
      const final = s.doc;
      useStudio.setState({ doc: e.before });
      useStudio.getState().commit('Erase', { doc: final });
    }
    return null;
  }
  const d = drawing;
  drawing = null;
  useGP.setState({ live: null });
  if (!d || d.points.length < 6) return null;
  const b = useGP.getState().brush;
  const stroke: GPStroke = { points: smoothPoints(d.points), pressure: d.pressure, color: b.color, thickness: b.thickness, fill: b.fill, cyclic: b.cyclic || !!b.fill };
  return addStroke(stroke, d.objId) ? stroke : null;
}

/** One pass of neighbour averaging (keeps the ends). */
function smoothPoints(p: number[]): number[] {
  const n = p.length / 3;
  if (n < 3) return p;
  const out = [...p];
  for (let i = 1; i < n - 1; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = p[i * 3 + k]! * 0.5 + (p[(i - 1) * 3 + k]! + p[(i + 1) * 3 + k]!) * 0.25;
  return out;
}

/** Erases around a canvas point on every visible, unlocked layer of the active object (current frame). */
function eraseAt(x: number, y: number) {
  if (!erasing) return;
  const s = useStudio.getState();
  const o = s.doc.objects.find((q) => q.id === erasing!.objId);
  if (!o?.gpencil) return;
  const b = useGP.getState().brush;
  const M = objectMatrix(o);
  const frame = timelineOf(s.doc).frame;
  const r = b.eraserRadius;
  let changed = false;
  const layers = o.gpencil.layers.map((l) => {
    if (!l.visible || l.locked) return l;
    const shown = frameAt(l, frame);
    if (!shown) return l;
    const strokes: GPStroke[] = [];
    for (const st of shown.strokes) {
      const n = st.points.length / 3;
      const hit: boolean[] = [];
      for (let i = 0; i < n; i++) {
        const sp = toScreen(new Vector3(st.points[i * 3], st.points[i * 3 + 1], st.points[i * 3 + 2]).applyMatrix4(M));
        hit.push(Math.hypot(sp.x - x, sp.y - y) <= r);
      }
      if (!hit.some(Boolean)) { strokes.push(st); continue; }
      changed = true;
      if (b.eraser === 'stroke') continue;
      // point eraser: keep the runs of untouched points as separate strokes
      let run: number[] = [];
      const flush = () => {
        if (run.length >= 2) strokes.push({ ...st, cyclic: false, points: run.flatMap((i) => [st.points[i * 3]!, st.points[i * 3 + 1]!, st.points[i * 3 + 2]!]), pressure: run.map((i) => st.pressure[i] ?? 1) });
        run = [];
      };
      for (let i = 0; i < n; i++) { if (hit[i]) flush(); else run.push(i); }
      flush();
    }
    return { ...l, frames: l.frames.map((f) => (f === shown ? { ...f, strokes } : f)) };
  });
  if (!changed) return;
  erasing.changed = true;
  useStudio.setState({ doc: withObject(s.doc, o.id, { gpencil: { ...o.gpencil, layers } }) });
}

registerViewInput({
  id: 'gpencil',
  down: (x, y, e) => {
    const s = useStudio.getState();
    if (s.mode !== 'draw' || e.button !== 0 || e.altKey || s.leftOrbit) return false;
    return strokeBegin(x, y, e.pointerType === 'pen' && e.pressure ? e.pressure : 1);
  },
  move: (x, y, e) => strokeMove(x, y, e.pointerType === 'pen' && e.pressure ? e.pressure : 1),
  up: () => { strokeEnd(); },
  hover: (x, y) => {
    if (useStudio.getState().mode !== 'draw') return false;
    useGP.setState({ cursor: { x, y } });
    return false;
  },
});

// ---------------------------------------------------------------- SVG export

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

/**
 * SVG of the drawing at a frame. Projection: 'front' (X right, Z up, like Blender's front view),
 * 'top' (X right, Y up) or 'view' (the current viewport camera, in canvas pixels).
 */
export function gpencilSVG(o: StudioObject, opts: { frame?: number; projection?: 'front' | 'top' | 'view' } = {}): string {
  const gp = o.gpencil;
  if (!gp) return '';
  const frame = opts.frame ?? timelineOf(useStudio.getState().doc).frame;
  const proj = opts.projection ?? 'front';
  const M = objectMatrix(o);
  const P = (x: number, y: number, z: number): [number, number] => {
    const w = new Vector3(x, y, z).applyMatrix4(M);
    if (proj === 'view') { const s = toScreen(w); return [s.x, s.y]; }
    return proj === 'top' ? [w.x, -w.y] : [w.x, -w.z];
  };
  const groups: string[] = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of gp.layers) {
    if (!l.visible) continue;
    const f = frameAt(l, frame);
    if (!f) continue;
    const paths: string[] = [];
    for (const st of gpShown(f.strokes, o.gpModifiers, frame)) {
      const n = st.points.length / 3;
      if (n < 2) continue;
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < n; i++) {
        const p = P(st.points[i * 3]!, st.points[i * 3 + 1]!, st.points[i * 3 + 2]!);
        pts.push(p);
        x0 = Math.min(x0, p[0] - st.thickness); y0 = Math.min(y0, p[1] - st.thickness); x1 = Math.max(x1, p[0] + st.thickness); y1 = Math.max(y1, p[1] + st.thickness);
      }
      const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(3)} ${p[1].toFixed(3)}`).join(' ') + (st.cyclic ? ' Z' : '');
      paths.push(`<path d="${d}" fill="${st.fill ? esc(st.fill) : 'none'}" stroke="${esc(st.color)}" stroke-width="${st.thickness.toFixed(3)}" stroke-linecap="round" stroke-linejoin="round"${st.alpha !== undefined && st.alpha < 1 ? ` opacity="${st.alpha.toFixed(3)}"` : ''}/>`);
    }
    groups.push(`<g id="${esc(l.name)}" opacity="${l.opacity}">${paths.join('')}</g>`);
  }
  if (!Number.isFinite(x0)) { x0 = 0; y0 = 0; x1 = 1; y1 = 1; }
  const w = x1 - x0, h = y1 - y0;
  const unit = proj === 'view' ? '' : 'mm';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}${unit}" height="${h.toFixed(3)}${unit}" viewBox="${x0.toFixed(3)} ${y0.toFixed(3)} ${w.toFixed(3)} ${h.toFixed(3)}">\n<title>${esc(o.name)} — frame ${frame}</title>\n${groups.join('\n')}\n</svg>\n`;
}

export async function exportGPencilSVG(projection: 'front' | 'top' | 'view' = 'front') {
  const o = gpOf();
  if (!o) return fail('Select a grease pencil object.');
  const { saveBlob, safeName } = await import('../features/export/writers');
  const res = await saveBlob(`${safeName(o.name)}.svg`, new TextEncoder().encode(gpencilSVG(o, { projection })).buffer as ArrayBuffer, 'image/svg+xml');
  if (res.status === 'saved') say(`Exported ${res.name}`);
}

/** Counts for tests / the panel. */
export function gpStats(o: StudioObject, frame?: number) {
  const f = frame ?? timelineOf(useStudio.getState().doc).frame;
  let strokes = 0, points = 0;
  for (const l of o.gpencil?.layers ?? []) { const fr = frameAt(l, f); for (const s of fr?.strokes ?? []) { strokes++; points += s.points.length / 3; } }
  return { strokes, points };
}

export type { V3 };
