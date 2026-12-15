import { create } from 'zustand';
import type { SceneObject } from '../scene/types';
import { useAppStore } from '../store/useAppStore';
import { buildCad, type CadBuild } from './engine/client';
import type { CadDoc, EdgeRef, FaceRef, Feature, FeatureType, PlaneRef, SketchFeature } from './types';

export type SketchTool =
  | 'select'
  | 'line'
  | 'centerline'
  | 'rect'
  | 'crect'
  | 'rect3'
  | 'circle'
  | 'circle3'
  | 'arc'
  | 'carc'
  | 'tarc'
  | 'polygon'
  | 'slot'
  | 'cslot'
  | 'aslot'
  | 'ellipse'
  | 'spline'
  | 'sktext'
  | 'point'
  | 'fillet'
  | 'chamfer'
  | 'trim'
  | 'extend'
  | 'split'
  | 'offset'
  | 'project'
  | 'intersect'
  | 'smirror'
  | 'dimension';

/** What clicks in the 3D view do while a feature is being edited. */
export type PickMode = 'none' | 'edges' | 'faces' | 'plane' | 'plane2' | 'regions' | 'tool' | 'targets' | 'tools';

export type CadMode =
  | { kind: 'none' }
  | { kind: 'sketch'; id: string; isNew: boolean; original?: SketchFeature }
  | { kind: 'feature'; feature: Feature; isNew: boolean; pick: PickMode }
  | { kind: 'pickPlane'; then: 'sketch' | 'plane' };

let uid = 0;
export const cid = (p = 'f') => `${p}${Date.now().toString(36)}${(uid++).toString(36)}`;

export function newDoc(name = 'Part 1'): CadDoc {
  return { id: cid('doc'), name, units: 'mm', variables: [], features: [], material: 'pla', color: '#9a6bba' };
}

const KEY = 'mesh-studio:cad-doc';
function loadDoc(): CadDoc {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? 'null') as CadDoc | null;
    if (d && Array.isArray(d.features)) return d;
  } catch {
    /* ignore */
  }
  return newDoc();
}

interface CadState {
  doc: CadDoc;
  past: CadDoc[];
  future: CadDoc[];
  mode: CadMode;
  build: CadBuild | null;
  building: boolean;
  /** A rebuild is waiting or running for the latest document. */
  dirty: boolean;
  buildError: string | null;
  /** Selected faces / edges in the 3D view (outside feature editing). */
  selFaces: FaceRef[];
  selEdges: EdgeRef[];
  /** Model-workspace object this document was opened from / sent to. */
  linkedObjectId: string | null;
  /** Sketch editor state. */
  tool: SketchTool;
  dimMode: 'auto' | 'h' | 'v';
  sketchSel: string[];
  construction: boolean;
  showSketches: boolean;
  /** Show 3D Center-of-Mass marker sphere + crosshair axes. */
  showCom: boolean;
  polygonSides: number;
  /** Bumped to re-aim the camera (e.g. normal to a sketch). */
  viewSeq: number;
  view: 'iso' | 'front' | 'back' | 'left' | 'bottom' | 'top' | 'right' | 'normal' | 'custom';
  /** Eye direction (from the target toward the camera) and up vector for `view: 'custom'`. */
  viewDir: [number, number, number] | null;
  viewUp: [number, number, number] | null;
  /** Show sheet-metal parts unfolded. */
  flatView: boolean;
  /** Result of the last "repair references". */
  repairNote: string | null;

  setDoc: (label: string, doc: CadDoc) => void;
  updateFeature: (id: string, patch: Partial<Feature>, label?: string) => void;
  undo: () => void;
  redo: () => void;
  set: (p: Partial<CadState>) => void;
  aim: (v: CadState['view'], dir?: [number, number, number], up?: [number, number, number]) => void;
}

export const useCadStore = create<CadState>()((set, get) => ({
  doc: loadDoc(),
  past: [],
  future: [],
  mode: { kind: 'none' },
  build: null,
  building: false,
  dirty: false,
  buildError: null,
  selFaces: [],
  selEdges: [],
  linkedObjectId: null,
  tool: 'line',
  dimMode: 'auto',
  sketchSel: [],
  construction: false,
  showSketches: false,
  showCom: false,
  polygonSides: 6,
  viewSeq: 0,
  view: 'iso',
  viewDir: null,
  viewUp: null,
  flatView: false,
  repairNote: null,
  setDoc: (_label, doc) => {
    const s = get();
    set({ doc, past: [...s.past, s.doc].slice(-80), future: [] });
  },
  updateFeature: (id, patch, label = 'Edit feature') => {
    const d = get().doc;
    get().setDoc(label, { ...d, features: d.features.map((f) => (f.id === id ? ({ ...f, ...patch } as Feature) : f)) });
  },
  undo: () => {
    const s = get();
    const prev = s.past[s.past.length - 1];
    if (!prev) return;
    set({ doc: prev, past: s.past.slice(0, -1), future: [s.doc, ...s.future] });
  },
  redo: () => {
    const s = get();
    const next = s.future[0];
    if (!next) return;
    set({ doc: next, past: [...s.past, s.doc], future: s.future.slice(1) });
  },
  set: (p) => set(p),
  aim: (view, dir, up) => set((s) => ({ view, viewDir: dir ?? null, viewUp: up ?? null, viewSeq: s.viewSeq + 1 })),
}));

/** The document as it should be built right now (with the feature being edited, rolled back while sketching). */
export function docForBuild(s: Pick<CadState, 'doc' | 'mode'>): CadDoc {
  // render settings never change the geometry: leave them out so a slider does not rebuild
  const { render: _render, ...d } = s.doc;
  if (s.mode.kind === 'feature') {
    const f = s.mode.feature;
    const i = d.features.findIndex((x) => x.id === f.id);
    // picking bodies (boolean): show the parts as they are before this feature
    if (s.mode.pick === 'targets' || s.mode.pick === 'tools') return i >= 0 ? { ...d, rollback: i } : d;
    const features = i >= 0 ? d.features.map((x) => (x.id === f.id ? f : x)) : [...d.features, f];
    // editing an old feature shows the model up to it
    const rollback = i >= 0 ? i + 1 : d.rollback;
    return { ...d, features, rollback };
  }
  if (s.mode.kind === 'sketch') {
    const i = d.features.findIndex((x) => x.id === (s.mode as { id: string }).id);
    return { ...d, rollback: i >= 0 ? i + 1 : d.rollback };
  }
  return d;
}

// ---- rebuild on change (debounced, latest wins) and autosave
let timer = 0;
let token = 0;
let lastKey = '';
let lastDoc: CadDoc | null = null;
let lastMode: CadMode | null = null;
useCadStore.subscribe((s) => {
  if (s.doc === lastDoc && s.mode === lastMode && lastKey) return;
  lastDoc = s.doc;
  lastMode = s.mode;
  const doc = docForBuild(s);
  const key = JSON.stringify(doc);
  if (key === lastKey) {
    // only render settings changed: autosave them (debounced), no rebuild
    if (s.mode.kind !== 'sketch') {
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => autosave(useCadStore.getState().doc), 400);
    }
    return;
  }
  lastKey = key;
  window.clearTimeout(timer);
  const my = ++token;
  if (!s.dirty) queueMicrotask(() => useCadStore.setState({ dirty: true }));
  timer = window.setTimeout(() => {
    useCadStore.setState({ building: true });
    buildCad(doc)
      .then((b) => my === token && useCadStore.setState({ build: b, building: false, dirty: false, buildError: null }))
      .catch((e) => my === token && useCadStore.setState({ building: false, dirty: false, buildError: e instanceof Error ? e.message : String(e) }));
  }, 90);
  if (s.mode.kind !== 'sketch') autosave(s.doc);
});
let saveTimer = 0;
function autosave(doc: CadDoc) {
  try {
    const text = JSON.stringify(doc);
    if (text.length < 4_000_000) localStorage.setItem(KEY, text);
  } catch {
    /* storage full */
  }
}

/** Kick a first build when the workspace opens. */
export function ensureBuilt() {
  lastKey = '';
  lastDoc = null;
  useCadStore.setState({ viewSeq: useCadStore.getState().viewSeq });
}

export const FEATURE_LABEL: Record<FeatureType, string> = {
  sketch: 'Sketch',
  plane: 'Plane',
  extrude: 'Extrude',
  revolve: 'Revolve',
  fillet: 'Fillet',
  chamfer: 'Chamfer',
  shell: 'Shell',
  hole: 'Hole',
  pattern: 'Pattern',
  mirror: 'Mirror',
  primitive: 'Primitive',
  loft: 'Loft',
  sweep: 'Sweep',
  import: 'Imported body',
  thread: 'Thread',
  text: 'Text',
  sheetmetal: 'Sheet metal',
  flange: 'Flange',
  hem: 'Hem',
  jog: 'Jog',
  louver: 'Louver',
  rip: 'Rip',
  sketchBend: 'Sketched bend',
  miterFlange: 'Miter flange',
  formed: 'Form',
  convertSheet: 'Convert to sheet metal',
  loftedBend: 'Lofted bend',
  rib: 'Rib',
  split: 'Split',
  boolean: 'Boolean',
  transformBody: 'Move / Scale Body',
  helix: 'Helix',
  coil: 'Coil',
  draft: 'Draft',
  wrap: 'Wrap',
  offsetSurface: 'Offset surface',
  thicken: 'Thicken',
  fillSurface: 'Fill',
  ruledSurface: 'Ruled surface',
  extendSurface: 'Extend surface',
  deleteFace: 'Delete face',
  fillGaps: 'Fill gaps',
  replaceFace: 'Replace face',
  moveFace: 'Move face',
  script: 'Script',
};

/** SolidWorks FeatureManager base names (Boss-Extrude1, Cut-Extrude1, LPattern1…), keyed by type or type:variant. */
export const SW_BASE: Record<string, string> = {
  sketch: 'Sketch', plane: 'Plane', extrude: 'Boss-Extrude', 'extrude:cut': 'Cut-Extrude', revolve: 'Revolve', 'revolve:cut': 'Cut-Revolve',
  fillet: 'Fillet', chamfer: 'Chamfer', shell: 'Shell', hole: 'Hole', mirror: 'Mirror', loft: 'Loft', sweep: 'Sweep',
  'pattern': 'LPattern', 'pattern:circular': 'CirPattern', 'pattern:curve': 'CrvPattern', 'pattern:fill': 'FillPattern', 'pattern:table': 'TPattern', 'pattern:points': 'SketchPattern',
  import: 'Imported', thread: 'Thread', text: 'Wrap', sheetmetal: 'Base-Flange', flange: 'Edge-Flange', hem: 'Hem', jog: 'Jog', louver: 'Louver', rip: 'Rip',
  sketchBend: 'Sketched Bend', miterFlange: 'Miter Flange', formed: 'Forming Tool', convertSheet: 'Convert-Solid', loftedBend: 'Lofted-Bend', rib: 'Rib', split: 'Split',
  boolean: 'Combine', 'boolean:intersect': 'Intersect', transformBody: 'Body-Move/Copy', helix: 'Helix/Spiral', coil: 'Coil', draft: 'Draft',
  offsetSurface: 'Surface-Offset', thicken: 'Thicken', fillSurface: 'Surface-Fill', ruledSurface: 'Ruled Surface', extendSurface: 'Surface-Extend',
  deleteFace: 'Delete Face', fillGaps: 'Fill-Gaps', replaceFace: 'Replace Face', moveFace: 'Move Face', script: 'Script',
};

/** SolidWorks-style name: base + first free number, no space ("Fillet1", "Boss-Extrude2"). */
export function nextName(doc: CadDoc, base: string) {
  let n = 1;
  while (doc.features.some((f) => f.name === `${base}${n}` || f.name === `${base} ${n}`)) n++;
  return `${base}${n}`;
}

/** Starts a sketch on a plane or face. */
/** Tool to open the next sketch with (the Sketch tab starts a sketch with the tool that was clicked). */
export const pendingSketchTool: { tool: SketchTool | null } = { tool: null };
// forget it when the plane pick is cancelled, so a later sketch opens with Line as before
useCadStore.subscribe((st, prev) => {
  if (st.mode !== prev.mode && st.mode.kind !== 'pickPlane') pendingSketchTool.tool = null;
});

export function startSketch(plane: PlaneRef) {
  const s = useCadStore.getState();
  const tool = pendingSketchTool.tool ?? 'line';
  pendingSketchTool.tool = null;
  const f: SketchFeature = { id: cid('sk'), type: 'sketch', name: nextName(s.doc, 'Sketch'), plane, entities: [], constraints: [] };
  s.setDoc('New sketch', { ...s.doc, features: [...s.doc.features, f] });
  useCadStore.setState({ mode: { kind: 'sketch', id: f.id, isNew: true }, tool, sketchSel: [], selFaces: [], selEdges: [] });
  s.aim('normal');
}

/** Opens a CAD part that was sent to the Model workspace. */
export function openCadPart(o: SceneObject) {
  const doc = o.source.cad?.doc as CadDoc | undefined;
  if (!doc) return;
  useCadStore.setState({ doc, past: [], future: [], mode: { kind: 'none' }, linkedObjectId: o.id });
  useAppStore.getState().setWorkspace('cad');
}
