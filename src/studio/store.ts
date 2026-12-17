import { create } from 'zustand';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { bounds, compact, facesOf, makePoly, matsOf, nFaces, nVerts, type Poly, type V3 } from './mesh/poly';
import { primitive, PRIMITIVE_DEFAULTS, PRIMITIVE_LABEL, type PrimitiveKind, type PrimitiveParams } from './mesh/primitives';
import { emptySel, convertSel, fullSel, type Sel, type SelectMode } from './mesh/select';
import { joinMeshes, splitOff, type OpResult } from './mesh/ops';
import { newModifier, type ModType, type Modifier } from './mesh/modifiers';
import type { TexBrush, WeightBrush, BrushSettings, CameraSettings, LightSettings, RenderSettings, Shading, StudioDoc, StudioMaterial, StudioMode, StudioObject, Timeline, WorldSettings } from './types';

let uid = 0;
export const sid = (p = 'o') => `${p}${Date.now().toString(36)}${(uid++).toString(36)}`;

export function newMaterial(name = 'Material', color = '#b9b4c8'): StudioMaterial {
  return { id: sid('mat'), name, color, metalness: 0, roughness: 0.5, emissive: '#000000', emissiveStrength: 0, transmission: 0, ior: 1.45, opacity: 1, clearcoat: 0 };
}

export const DEFAULT_WORLD: WorldSettings = { mode: 'sky', top: '#5d6f8f', horizon: '#c9cdd6', bottom: '#3b3a40', strength: 1, rotation: 0, showBackground: true };
export const DEFAULT_RENDER: RenderSettings = { engine: 'path', width: 1920, height: 1080, scale: 50, samples: 128, bounces: 5, transparent: false, exposure: 1, tone: 'agx', denoise: true };
export const DEFAULT_TIMELINE: Timeline = { start: 1, end: 120, fps: 24, frame: 1 };
export const DEFAULT_LIGHT: LightSettings = { type: 'point', color: '#ffffff', power: 1000, radius: 2, spotSize: 45, spotBlend: 0.15, width: 40, height: 40, castShadow: true };
export const DEFAULT_CAMERA: CameraSettings = { lens: 50, clipStart: 1, clipEnd: 100000, dof: false, focusDistance: 150, fStop: 2.8 };

export const worldOf = (d: StudioDoc) => ({ ...DEFAULT_WORLD, ...d.world });
export const renderOf = (d: StudioDoc) => ({ ...DEFAULT_RENDER, ...d.render });
export const timelineOf = (d: StudioDoc) => ({ ...DEFAULT_TIMELINE, ...d.timeline });
export const isMesh = (o: StudioObject | null | undefined) => !!o && (o.kind ?? 'mesh') === 'mesh';

/** Euler angles (XYZ) that make an object at `from` look at `to` (its −Z axis forward, +Y up, Z-up world). */
export function lookAtRotation(from: V3, to: V3): V3 {
  const m = new Matrix4().lookAt(new Vector3(...from), new Vector3(...to), new Vector3(0, 0, 1));
  const e = new Euler().setFromRotationMatrix(m, 'XYZ');
  return [e.x, e.y, e.z];
}

const EMPTY_MESH: Poly = { v: new Float32Array(0), fv: new Uint32Array(0), fo: new Uint32Array([0]) };
export const emptyMesh = () => EMPTY_MESH;

export function newStudioDoc(): StudioDoc {
  const mat = newMaterial('Material', '#b9b4c8');
  const cube: StudioObject = {
    id: sid(), name: 'Cube', mesh: primitive('cube'), position: [0, 0, 10], rotation: [0, 0, 0], scale: [1, 1, 1],
    visible: true, modifiers: [], smooth: false, autoSmooth: 0, materials: [mat.id],
  };
  // Blender's start-up scene: a cube, a light and a camera
  const light: StudioObject = {
    id: sid(), name: 'Light', kind: 'light', light: { ...DEFAULT_LIGHT }, mesh: EMPTY_MESH, position: [40, -10, 60], rotation: [0, 0, 0], scale: [1, 1, 1],
    visible: true, modifiers: [], smooth: false, autoSmooth: 0, materials: [],
  };
  const camPos: V3 = [74, -66, 52];
  const camera: StudioObject = {
    id: sid(), name: 'Camera', kind: 'camera', camera: { ...DEFAULT_CAMERA }, mesh: EMPTY_MESH, position: camPos, rotation: lookAtRotation(camPos, [0, 0, 8]), scale: [1, 1, 1],
    visible: true, modifiers: [], smooth: false, autoSmooth: 0, materials: [],
  };
  return { id: sid('doc'), name: 'Untitled', objects: [cube, light, camera], materials: [mat], cursor: [0, 0, 0], world: { ...DEFAULT_WORLD }, render: { ...DEFAULT_RENDER }, activeCamera: camera.id, timeline: { ...DEFAULT_TIMELINE } };
}

export function addLight(type: LightSettings['type']) {
  const s = useStudio.getState();
  const at: V3 = [s.doc.cursor[0], s.doc.cursor[1], s.doc.cursor[2] + 60];
  const light = { ...DEFAULT_LIGHT, type, power: type === 'sun' ? 3 : type === 'area' ? 2000 : type === 'spot' ? 2000 : 1000 };
  const label = { point: 'Point', sun: 'Sun', spot: 'Spot', area: 'Area' }[type];
  const rot: V3 = type === 'point' ? [0, 0, 0] : lookAtRotation(at, [...s.doc.cursor]);
  addObject(`${label} light`, EMPTY_MESH, at, { kind: 'light', light, rotation: rot, materials: [] });
}

export function addCamera() {
  const s = useStudio.getState();
  const at: V3 = [s.doc.cursor[0] + 80, s.doc.cursor[1] - 80, s.doc.cursor[2] + 50];
  const o = addObject('Camera', EMPTY_MESH, at, { kind: 'camera', camera: { ...DEFAULT_CAMERA }, rotation: lookAtRotation(at, [...s.doc.cursor]), materials: [] });
  const st = useStudio.getState();
  if (!st.doc.activeCamera || !st.doc.objects.some((x) => x.id === st.doc.activeCamera)) useStudio.setState({ doc: { ...st.doc, activeCamera: o.id } });
}

export function addEmpty() {
  addObject('Empty', EMPTY_MESH, undefined, { kind: 'empty', materials: [] });
}

export interface AdjustParam {
  key: string;
  label: string;
  kind: 'number' | 'bool' | 'select';
  min?: number;
  max?: number;
  step?: number;
  options?: Array<[string, string]>;
}

/** The last operator, re-runnable with new values from the "Adjust last operation" panel (F9). */
export interface LastOp {
  label: string;
  params: AdjustParam[];
  values: Record<string, number | boolean | string>;
  run: (values: Record<string, number | boolean | string>) => void;
}

export interface Snap {
  doc: StudioDoc;
  sel: Sel;
  mode: StudioMode;
  selected: string[];
  active: string | null;
  label: string;
}

export type TransformKind = 'grab' | 'rotate' | 'scale';

/** Interactive G / R / S state (shown in the header while it runs). */
export interface ModalInfo {
  kind: TransformKind;
  axis: 'x' | 'y' | 'z' | null;
  /** Lock the axis out (Shift + axis): move in the plane of the other two. */
  planar: boolean;
  typed: string;
  readout: string;
}

interface StudioState {
  doc: StudioDoc;
  past: Snap[];
  future: Snap[];
  mode: StudioMode;
  selectMode: SelectMode;
  sel: Sel;
  selected: string[];
  active: string | null;
  shading: Shading;
  xray: boolean;
  wireOverlay: boolean;
  proportional: { on: boolean; radius: number; falloff: 'smooth' | 'sphere' | 'linear' | 'sharp' | 'constant' };
  snap: { on: boolean; move: number; rotate: number; scale: number };
  pivot: 'median' | 'cursor' | 'individual';
  brush: BrushSettings;
  /** Sculpt masks per object (0 = free, 1 = masked). Not part of undo history. */
  masks: Record<string, Float32Array>;
  modal: ModalInfo | null;
  lastOp: LastOp | null;
  message: string | null;
  error: string | null;
  /** Orbit with the left mouse button too (trackpads). */
  leftOrbit: boolean;
  gizmo: 'none' | 'translate' | 'rotate' | 'scale';
  viewReq: { kind: 'front' | 'back' | 'right' | 'left' | 'top' | 'bottom' | 'frame' | 'all' | 'ortho' | 'persp' | 'toggleOrtho' | 'camera' | 'cameraToView'; seq: number };
  paletteOpen: boolean;
  /** Active interactive tool in Edit mode (loop cut). */
  tool: 'loopcut' | null;
  loopCuts: number;
  /** Which right-hand panel tab is open. */
  panel: 'object' | 'modifiers' | 'material' | 'mesh' | 'brush' | 'scene' | 'uv' | 'paint' | 'rig' | 'data' | 'constraints' | 'physics' | 'print';
  texBrush: TexBrush;
  weightBrush: WeightBrush;
  /** Selected bone (armature edit / pose / weight painting). */
  activeBone: string | null;
  /** Texture being painted. */
  activeTexture: string | null;
  /** Shader node editor and UV editor (bottom area). */
  nodeEditor: boolean;
  uvEditor: boolean;
  ortho: boolean;
  /** Render window (F12 / Ctrl+F12). */
  renderWindow: null | 'still' | 'animation';
  autoKey: boolean;
  /** Bumped when add-ons register or remove commands (menus re-read the command table). */
  addonsVersion: number;
  addonsOpen: boolean;

  set: (p: Partial<StudioState>) => void;
  commit: (label: string, patch: Partial<Pick<StudioState, 'doc' | 'sel' | 'mode' | 'selected' | 'active' | 'selectMode'>>, keepLastOp?: boolean) => void;
  undo: () => void;
  redo: () => void;
  view: (kind: StudioState['viewReq']['kind']) => void;
}

const snapOf = (s: StudioState, label: string): Snap => ({ doc: s.doc, sel: s.sel, mode: s.mode, selected: s.selected, active: s.active, label });

const KEY = 'mesh-studio:studio-autosave';
/** The start-up scene (replaced by the autosave on the first visit). */
export const INITIAL_DOC = newStudioDoc();

export const useStudio = create<StudioState>()((set, get) => ({
  doc: INITIAL_DOC,
  past: [],
  future: [],
  mode: 'object',
  selectMode: 'vert',
  sel: emptySel(),
  selected: [],
  active: null,
  shading: 'solid',
  xray: false,
  wireOverlay: false,
  proportional: { on: false, radius: 10, falloff: 'smooth' },
  snap: { on: false, move: 1, rotate: 5, scale: 0.1 },
  pivot: 'median',
  brush: { type: 'draw', radius: 50, strength: 0.5, invert: false, symmetry: { x: true, y: false, z: false }, spacing: 0.15, falloff: 'smooth', layerHeight: 0.5, frontOnly: true },
  masks: {},
  modal: null,
  lastOp: null,
  message: null,
  error: null,
  leftOrbit: false,
  gizmo: 'none',
  viewReq: { kind: 'all', seq: 0 },
  paletteOpen: false,
  tool: null,
  loopCuts: 1,
  panel: 'object',
  texBrush: { tool: 'draw', color: '#c0392b', radius: 30, strength: 0.8, hardness: 0.5, blend: 'mix', symmetryX: false },
  weightBrush: { tool: 'add', weight: 1, radius: 40, strength: 0.5, symmetryX: false, normalize: true },
  activeBone: null,
  activeTexture: null,
  nodeEditor: false,
  uvEditor: false,
  ortho: false,
  renderWindow: null,
  autoKey: false,
  addonsVersion: 0,
  addonsOpen: false,

  set: (p) => set(p),
  commit: (label, patch, keepLastOp) => {
    const s = get();
    const past = [...s.past, snapOf(s, label)].slice(-80);
    set({ ...patch, past, future: [], lastOp: keepLastOp ? s.lastOp : null, error: null });
  },
  undo: () => {
    const s = get();
    const prev = s.past[s.past.length - 1];
    if (!prev || s.modal) return;
    set({ doc: prev.doc, sel: prev.sel, mode: prev.mode, selected: prev.selected, active: prev.active, past: s.past.slice(0, -1), future: [snapOf(s, prev.label), ...s.future], lastOp: null, message: `Undo ${prev.label}` });
  },
  redo: () => {
    const s = get();
    const next = s.future[0];
    if (!next || s.modal) return;
    set({ doc: next.doc, sel: next.sel, mode: next.mode, selected: next.selected, active: next.active, future: s.future.slice(1), past: [...s.past, snapOf(s, next.label)], lastOp: null, message: `Redo ${next.label}` });
  },
  view: (kind) => set((s) => ({ viewReq: { kind, seq: s.viewReq.seq + 1 } })),
}));

// ---------------------------------------------------------------- helpers

export const activeObject = (s = useStudio.getState()) => s.doc.objects.find((o) => o.id === s.active) ?? null;
export const objectById = (id: string, s = useStudio.getState()) => s.doc.objects.find((o) => o.id === id) ?? null;

export function objectMatrix(o: Pick<StudioObject, 'position' | 'rotation' | 'scale'>): Matrix4 {
  return new Matrix4().compose(new Vector3(...o.position), new Quaternion().setFromEuler(new Euler(...o.rotation, 'XYZ')), new Vector3(...o.scale));
}

/** Replaces one object (immutable doc update). */
export function withObject(doc: StudioDoc, id: string, patch: Partial<StudioObject>): StudioDoc {
  return { ...doc, objects: doc.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) };
}

let coalesceKey = '';
let coalesceAt = 0;
/** Object edits from panels; rapid changes to the same field merge into one undo step. */
export function updateObject(id: string, patch: Partial<StudioObject>, label = 'Edit object') {
  const s = useStudio.getState();
  const key = `${id}:${label}`;
  const now = performance.now();
  const doc = withObject(s.doc, id, patch);
  if (key === coalesceKey && now - coalesceAt < 800) useStudio.setState({ doc });
  else s.commit(label, { doc });
  coalesceKey = key;
  coalesceAt = now;
}

export function updateMaterial(id: string, patch: Partial<StudioMaterial>) {
  const s = useStudio.getState();
  const doc = { ...s.doc, materials: s.doc.materials.map((m) => (m.id === id ? { ...m, ...patch } : m)) };
  const key = `mat:${id}:${Object.keys(patch).join()}`;
  const now = performance.now();
  if (key === coalesceKey && now - coalesceAt < 800) useStudio.setState({ doc });
  else s.commit('Edit material', { doc });
  coalesceKey = key;
  coalesceAt = now;
}

export function uniqueName(doc: StudioDoc, base: string): string {
  const names = new Set(doc.objects.map((o) => o.name));
  if (!names.has(base)) return base;
  for (let i = 1; ; i++) {
    const n = `${base}.${String(i).padStart(3, '0')}`;
    if (!names.has(n)) return n;
  }
}

export function say(message: string) {
  useStudio.setState({ message, error: null });
}
export function fail(error: string) {
  useStudio.setState({ error });
}

// ---------------------------------------------------------------- objects

export function addObject(name: string, mesh: Poly, at?: V3, extra: Partial<StudioObject> = {}): StudioObject {
  const s = useStudio.getState();
  let mat = s.doc.materials[0];
  let doc = s.doc;
  if (!mat) {
    mat = newMaterial();
    doc = { ...doc, materials: [mat] };
  }
  const o: StudioObject = {
    id: sid(), name: uniqueName(doc, name), mesh, position: at ?? [...s.doc.cursor], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true,
    modifiers: [], smooth: false, autoSmooth: 0, materials: [mat.id], ...extra,
  };
  s.commit(`Add ${name}`, { doc: { ...doc, objects: [...doc.objects, o] }, selected: [o.id], active: o.id, mode: 'object' });
  return o;
}

/** Adds a primitive (Shift+A). In Edit mode it is added into the active mesh, like Blender. */
export function addPrimitive(kind: PrimitiveKind, params: PrimitiveParams = {}) {
  const run = (values: Record<string, number | boolean | string>) => {
    const p = { ...PRIMITIVE_DEFAULTS[kind], ...params, ...values } as PrimitiveParams;
    let mesh = primitive(kind, p);
    const s = useStudio.getState();
    const smooth = ['uvsphere', 'icosphere', 'quadsphere', 'torus', 'cylinder', 'cone', 'tube'].includes(kind);
    if (s.mode === 'edit' && s.active) {
      const o = activeObject(s)!;
      // place at the cursor in the object's space
      const inv = objectMatrix(o).invert();
      const c = new Vector3(...s.doc.cursor).applyMatrix4(inv);
      const v = mesh.v.slice();
      for (let i = 0; i < v.length; i += 3) { v[i] = v[i]! + c.x; v[i + 1] = v[i + 1]! + c.y; v[i + 2] = v[i + 2]! + c.z; }
      mesh = { ...mesh, v };
      const n0 = nVerts(o.mesh);
      const f0 = nFaces(o.mesh);
      const joined = joinMeshes([o.mesh, mesh]);
      const f = new Set<number>();
      for (let i = f0; i < nFaces(joined); i++) f.add(i);
      void n0;
      s.commit(`Add ${PRIMITIVE_LABEL[kind]}`, { doc: withObject(s.doc, o.id, { mesh: joined }), sel: fullSel(joined, { ...emptySel(), f }, 'face') }, true);
      useStudio.setState({ selectMode: 'face' });
    } else {
      const at: V3 = [...s.doc.cursor];
      // rest flat primitives on the cursor; solids sit on it too
      const b = bounds(mesh.v);
      if (kind !== 'plane' && kind !== 'grid' && kind !== 'circle') at[2] = at[2] - b.min[2];
      addObject(PRIMITIVE_LABEL[kind], mesh, at, { smooth });
    }
  };
  const before = useStudio.getState().past.length;
  run({});
  const d = { ...PRIMITIVE_DEFAULTS[kind], ...params };
  const adjust: AdjustParam[] = [];
  const num = (key: keyof PrimitiveParams, label: string, min: number, max: number, step: number) => {
    if (d[key] !== undefined) adjust.push({ key, label, kind: 'number', min, max, step });
  };
  num('size', 'Size', 0.01, 10000, 1);
  num('radius', 'Radius', 0.01, 10000, 0.5);
  num('radius2', kind === 'tube' ? 'Inner radius' : 'Radius 2', 0, 10000, 0.5);
  num('depth', 'Depth', 0.01, 10000, 1);
  num('segments', 'Segments', 3, 512, 1);
  num('rings', 'Rings', 2, 256, 1);
  num('subdivisions', 'Subdivisions', kind === 'quadsphere' ? 1 : 0, kind === 'grid' ? 500 : 7, 1);
  num('minorRadius', 'Minor radius', 0.01, 10000, 0.25);
  num('minorSegments', 'Minor segments', 3, 256, 1);
  const values: Record<string, number | boolean | string> = {};
  for (const p of adjust) values[p.key] = (d as Record<string, number>)[p.key]!;
  useStudio.setState({
    lastOp: {
      label: `Add ${PRIMITIVE_LABEL[kind]}`,
      params: adjust,
      values,
      run: (v) => {
        // undo the previous run, then redo with the new values
        const s = useStudio.getState();
        if (s.past.length > before) {
          const prev = s.past[before]!;
          useStudio.setState({ doc: prev.doc, sel: prev.sel, mode: prev.mode, selected: prev.selected, active: prev.active, past: s.past.slice(0, before) });
        }
        run(v);
        const lo = useStudio.getState().lastOp;
        useStudio.setState({ lastOp: lo ? { ...lo, values: v } : null });
      },
    },
  });
}

export function deleteSelected() {
  const s = useStudio.getState();
  if (!s.selected.length) return;
  const gone = new Set(s.selected);
  const doc = { ...s.doc, objects: s.doc.objects.filter((o) => !gone.has(o.id)) };
  s.commit(`Delete ${gone.size === 1 ? objectById([...gone][0]!)?.name ?? 'object' : `${gone.size} objects`}`, { doc, selected: [], active: null });
}

export function duplicateSelected(): string[] {
  const s = useStudio.getState();
  const copies: StudioObject[] = [];
  let doc = s.doc;
  for (const id of s.selected) {
    const o = objectById(id, s);
    if (!o) continue;
    const c: StudioObject = { ...o, id: sid(), name: uniqueName({ ...doc, objects: [...doc.objects, ...copies] }, o.name.replace(/\.\d{3}$/, '')), modifiers: o.modifiers.map((m) => ({ ...m, id: sid('m'), params: { ...m.params } })) };
    copies.push(c);
  }
  doc = { ...doc, objects: [...doc.objects, ...copies] };
  s.commit('Duplicate', { doc, selected: copies.map((c) => c.id), active: copies[copies.length - 1]?.id ?? s.active });
  return copies.map((c) => c.id);
}

/** Bakes position / rotation / scale into the mesh (Ctrl+A). */
export function applyTransform(which: { location?: boolean; rotation?: boolean; scale?: boolean } = { location: true, rotation: true, scale: true }) {
  const s = useStudio.getState();
  let doc = s.doc;
  for (const id of s.selected) {
    const o = objectById(id, s);
    if (!o || !isMesh(o)) continue;
    const keep = {
      position: which.location ? ([0, 0, 0] as V3) : o.position,
      rotation: which.rotation ? ([0, 0, 0] as V3) : o.rotation,
      scale: which.scale ? ([1, 1, 1] as V3) : o.scale,
    };
    const m = new Matrix4().copy(objectMatrix(keep)).invert().multiply(objectMatrix(o));
    const v = transformVerts(o.mesh.v, m);
    let mesh = { ...o.mesh, v };
    // a negative scale turns faces inside out: flip them back
    if (m.determinant() < 0) mesh = makePoly(v, facesOf(o.mesh).map((f) => [f[0]!, ...f.slice(1).reverse()]), matsOf(o.mesh));
    // text, metaballs and cages made from settings become plain meshes: their settings no longer fit
    doc = withObject(doc, id, { mesh, ...keep, text: undefined, meta: undefined, lattice: undefined });
  }
  s.commit('Apply transform', { doc });
}

export function transformVerts(v: Float32Array, m: Matrix4): Float32Array {
  const e = m.elements;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i += 3) {
    const x = v[i]!, y = v[i + 1]!, z = v[i + 2]!;
    out[i] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
    out[i + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
    out[i + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
  }
  return out;
}

/** Moves the origin to the geometry centre ('geometry') or the 3D cursor, keeping the mesh in place. */
export function setOrigin(to: 'geometry' | 'cursor' | 'bottom') {
  const s = useStudio.getState();
  let doc = s.doc;
  for (const id of s.selected) {
    const o = objectById(id, s);
    if (!o || !isMesh(o) || !nVerts(o.mesh)) continue;
    const M = objectMatrix(o);
    let target: Vector3;
    if (to === 'cursor') target = new Vector3(...s.doc.cursor);
    else {
      const b = bounds(o.mesh.v);
      const c = new Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, to === 'bottom' ? b.min[2] : (b.min[2] + b.max[2]) / 2);
      target = c.applyMatrix4(M);
    }
    const local = target.clone().applyMatrix4(M.clone().invert());
    const v = o.mesh.v.slice();
    for (let i = 0; i < v.length; i += 3) { v[i] = v[i]! - local.x; v[i + 1] = v[i + 1]! - local.y; v[i + 2] = v[i + 2]! - local.z; }
    doc = withObject(doc, id, { mesh: { ...o.mesh, v }, position: [target.x, target.y, target.z], text: undefined, meta: undefined, ...(o.lattice ? { lattice: { ...o.lattice, points: o.lattice.points.map((x, i) => x - [local.x, local.y, local.z][i % 3]!) } } : {}) });
  }
  s.commit('Set origin', { doc });
}

export function joinSelected() {
  const s = useStudio.getState();
  const act = activeObject(s);
  if (!act || !isMesh(act) || s.selected.filter((id) => isMesh(objectById(id, s))).length < 2) return fail('Select two or more mesh objects (the active one is kept).');
  const inv = objectMatrix(act).invert();
  const parts: Poly[] = [];
  const mats = [...act.materials];
  for (const id of [act.id, ...s.selected.filter((x) => x !== act.id && isMesh(objectById(x, s)))]) {
    const o = objectById(id, s)!;
    const m = id === act.id ? o.mesh : { ...o.mesh, v: transformVerts(o.mesh.v, inv.clone().multiply(objectMatrix(o))) };
    // remap material slots
    const fm = matsOf(m).map((slot) => {
      const mid = o.materials[slot] ?? o.materials[0];
      let k = mats.indexOf(mid!);
      if (k < 0) { mats.push(mid!); k = mats.length - 1; }
      return k;
    });
    parts.push({ ...m, fm: Uint16Array.from(fm) });
  }
  const mesh = joinMeshes(parts);
  const gone = new Set(s.selected.filter((x) => x !== act.id && isMesh(objectById(x, s))));
  const doc = { ...s.doc, objects: s.doc.objects.filter((o) => !gone.has(o.id)).map((o) => (o.id === act.id ? { ...o, mesh, materials: mats, text: undefined, meta: undefined, lattice: undefined } : o)) };
  s.commit('Join', { doc, selected: [act.id] });
}

/** Separate (P): the selected faces (Edit mode) or each loose part become new objects. */
export function separate(kind: 'selection' | 'loose') {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!o) return;
  let doc = s.doc;
  const created: StudioObject[] = [];
  if (kind === 'selection') {
    const faces = s.sel.f;
    if (!faces.size) return fail('Select faces to separate.');
    const [stay, leave] = splitOff(o.mesh, faces);
    doc = withObject(doc, o.id, { mesh: stay });
    created.push({ ...o, id: sid(), name: uniqueName(doc, o.name), mesh: leave, modifiers: [] });
  } else {
    // connected components
    const parts = looseParts(o.mesh);
    if (parts.length < 2) return say('Only one part: nothing to separate.');
    doc = withObject(doc, o.id, { mesh: parts[0]!, text: undefined, meta: undefined, lattice: undefined });
    for (let i = 1; i < parts.length; i++) created.push({ ...o, id: sid(), name: uniqueName({ ...doc, objects: [...doc.objects, ...created] }, o.name), mesh: parts[i]!, modifiers: [], text: undefined, meta: undefined, lattice: undefined });
  }
  doc = { ...doc, objects: [...doc.objects, ...created] };
  s.commit('Separate', { doc, sel: emptySel() });
  say(`Separated into ${created.length + 1} objects`);
}

export function looseParts(m: Poly): Poly[] {
  const nv = nVerts(m);
  const parent = new Int32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]!]!; x = parent[x]!; } return x; };
  const fs = facesOf(m);
  for (const f of fs) for (let i = 1; i < f.length; i++) { const a = find(f[0]!), b = find(f[i]!); if (a !== b) parent[a] = b; }
  const groups = new Map<number, number[]>();
  fs.forEach((f, i) => { const r = find(f[0]!); const g = groups.get(r) ?? []; g.push(i); groups.set(r, g); });
  const mats = matsOf(m);
  return [...groups.values()].map((g) => compact(m.v, g.map((i) => fs[i]!), g.map((i) => mats[i]!)).mesh);
}

// ---------------------------------------------------------------- modes and edit ops

export function setMode(mode: StudioMode) {
  const s = useStudio.getState();
  if (mode === s.mode) return;
  const o = activeObject(s);
  if (mode !== 'object' && !o) return fail('Select an object first.');
  if (mode === 'pose' && o?.kind !== 'armature') return fail(`${o!.name} is not an armature: Pose mode needs an armature.`);
  if (mode === 'draw' && o?.kind !== 'gpencil') return fail(`${o!.name} is not a grease pencil: Draw mode needs one (Add ▸ Grease Pencil).`);
  if (mode === 'edit' && o?.kind === 'armature') { /* armature edit: bones */ }
  else if (mode !== 'object' && mode !== 'pose' && mode !== 'draw' && !isMesh(o)) return fail(`${o!.name} is not a mesh: only meshes have Edit, Sculpt and paint modes.`);
  if ((mode === 'edit' || mode === 'sculpt' || mode === 'texture' || mode === 'weight') && (o?.text || o?.meta)) return fail(`${o.name} is made from settings (Data tab). Press "Convert to mesh" there first.`);
  if (mode !== 'object' && o && !s.selected.includes(o.id)) useStudio.setState({ selected: [o.id] });
  const label: Record<StudioMode, string> = { object: '', edit: 'Edit', sculpt: 'Sculpt', texture: 'Texture paint', weight: 'Weight paint', pose: 'Pose', draw: 'Draw' };
  const panel = mode === 'draw' ? 'data' : mode === 'texture' ? 'paint' : mode === 'weight' || mode === 'pose' || (mode === 'edit' && o?.kind === 'armature') ? 'rig' : mode === 'sculpt' ? 'brush' : s.panel === 'paint' || s.panel === 'brush' ? 'object' : s.panel;
  // texture paint: pick the material's texture to paint on
  let activeTexture = s.activeTexture;
  if (mode === 'texture' && o) {
    const mat = s.doc.materials.find((m) => m.id === o.materials[0]);
    activeTexture = mat?.map ?? (s.doc.textures ?? []).find((t) => t.id === s.activeTexture)?.id ?? null;
  }
  useStudio.setState({ mode, panel, activeTexture, sel: mode === 'edit' ? emptySel() : s.sel, lastOp: null, modal: null, message: mode === 'object' ? null : `${label[mode]} mode: ${o?.name}` });
}

export function setSelectMode(m: SelectMode, extend = false) {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!o || m === s.selectMode) return;
  const sel = extend ? s.sel : convertSel(o.mesh, s.sel, s.selectMode, m);
  useStudio.setState({ selectMode: m, sel });
}

/**
 * Runs an Edit-mode operator on the active mesh with undo, and offers its parameters in the
 * "Adjust last operation" panel.
 */
export function editOp(
  label: string,
  fn: (mesh: Poly, sel: Sel, mode: SelectMode, v: Record<string, number | boolean | string>) => OpResult,
  params: AdjustParam[] = [],
  values: Record<string, number | boolean | string> = {},
): OpResult | null {
  const s0 = useStudio.getState();
  const o = activeObject(s0);
  if (!o || s0.mode !== 'edit' || o.kind === 'armature') return null;
  const before = s0.past.length;
  const exec = (v: Record<string, number | boolean | string>): OpResult | null => {
    const s = useStudio.getState();
    const obj = activeObject(s)!;
    try {
      const r = fn(obj.mesh, s.sel, s.selectMode, v);
      s.commit(label, { doc: withObject(s.doc, obj.id, { mesh: r.mesh }), sel: r.sel, ...(r.mode ? { selectMode: r.mode } : {}) }, true);
      return r;
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
      return null;
    }
  };
  const r = exec(values);
  if (!r) return null;
  if (params.length) {
    useStudio.setState({
      lastOp: {
        label,
        params,
        values,
        run: (v) => {
          const s = useStudio.getState();
          const prev = s.past[before];
          if (prev) useStudio.setState({ doc: prev.doc, sel: prev.sel, mode: prev.mode, selected: prev.selected, active: prev.active, past: s.past.slice(0, before) });
          exec(v);
          const lo = useStudio.getState().lastOp;
          useStudio.setState({ lastOp: lo ? { ...lo, values: v } : null });
        },
      },
    });
  } else useStudio.setState({ lastOp: null });
  return r;
}

// ---------------------------------------------------------------- modifiers

export function addModifier(type: ModType) {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!o) return fail('Select an object first.');
  if (!isMesh(o)) return fail('Modifiers work on mesh objects.');
  const m = newModifier(type, sid('m'));
  if (type === 'boolean') {
    const other = s.selected.find((x) => x !== o.id) ?? s.doc.objects.find((x) => x.id !== o.id)?.id ?? '';
    m.params.object = other;
  }
  let doc = withObject(s.doc, o.id, { modifiers: [...o.modifiers, m] });
  if (type === 'boolean' && m.params.object) doc = withObject(doc, String(m.params.object), { display: 'wire', renderHide: true });
  s.commit(`Add ${m.name}`, { doc });
}

export function updateModifier(objId: string, modId: string, patch: Partial<Modifier>) {
  const o = objectById(objId);
  if (!o) return;
  updateObject(objId, { modifiers: o.modifiers.map((m) => (m.id === modId ? { ...m, ...patch, params: { ...m.params, ...(patch.params ?? {}) } } : m)) }, `Modifier ${modId}`);
}

export function removeModifier(objId: string, modId: string) {
  const s = useStudio.getState();
  const o = objectById(objId, s);
  if (!o) return;
  s.commit('Remove modifier', { doc: withObject(s.doc, objId, { modifiers: o.modifiers.filter((m) => m.id !== modId) }) });
}

export function moveModifier(objId: string, modId: string, dir: -1 | 1) {
  const s = useStudio.getState();
  const o = objectById(objId, s);
  if (!o) return;
  const i = o.modifiers.findIndex((m) => m.id === modId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= o.modifiers.length) return;
  const mods = [...o.modifiers];
  [mods[i], mods[j]] = [mods[j]!, mods[i]!];
  s.commit('Move modifier', { doc: withObject(s.doc, objId, { modifiers: mods }) });
}

// ---------------------------------------------------------------- autosave

export function autosave() {
  try {
    const { serializeDoc } = saveHelpers;
    if (!serializeDoc) return;
    const s = useStudio.getState();
    let text = serializeDoc(s.doc);
    // big painted images would push the scene out of local storage: keep the scene, drop the pixels
    if (text.length >= 4_000_000 && s.doc.textures?.length) text = serializeDoc({ ...s.doc, textures: s.doc.textures.map((t) => ({ ...t, data: '' })) });
    // same for sequencer media (movies, sounds): keep the edit, drop the media data
    if (text.length >= 4_000_000 && s.doc.sequencer) text = serializeDoc({ ...s.doc, textures: s.doc.textures?.map((t) => ({ ...t, data: '' })), sequencer: { ...s.doc.sequencer, media: s.doc.sequencer.media.map((m) => ({ ...m, url: '', frames: m.frames ? [] : undefined })) } });
    if (text.length < 4_000_000) localStorage.setItem(KEY, text);
  } catch {
    /* storage full or blocked */
  }
}
export function restoreAutosave(): boolean {
  try {
    const text = localStorage.getItem(KEY);
    if (!text || !saveHelpers.parseDoc) return false;
    const doc = saveHelpers.parseDoc(text);
    useStudio.setState({ doc, past: [], future: [], selected: [], active: doc.objects[0]?.id ?? null });
    return true;
  } catch {
    return false;
  }
}
/** Filled by io.ts (keeps this module free of file-format code). */
export const saveHelpers: { serializeDoc?: (d: StudioDoc) => string; parseDoc?: (t: string) => StudioDoc } = {};
