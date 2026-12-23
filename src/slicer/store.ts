import { create } from 'zustand';
import { MATERIALS, type Material } from './data/materials';
import { PRINTERS, type PrinterPreset } from './data/printers';
import { presetsFor } from './data/process';
import type { ParsedGcode } from './gcode/parse';
import type { Slot } from './job';
import type { Layer, SettingStack } from './settings/stack';
import type { SliceMetadata } from './engine/run';
import { EMPTY_PROFILE, type LayerProfile } from './extras/layerProfile';
import type { ThermalLayer } from './gcode/thermal';
import type { SeqPlan } from './extras/sequential';
import type { BuildPlate } from './plates';

/** A box on the plate that travel moves must go around (plate coordinates, mm). */
export interface NoTravelZone { id: string; x: number; y: number; w: number; d: number; z0: number; z1: number }

/** Advanced slicing options (applied around CuraEngine). */
export interface SliceExtras {
  layers: LayerProfile;
  /** Brick layers: odd inner walls half a layer higher. */
  brick: boolean;
  /** Z anti-aliasing of top surfaces. */
  zaa: boolean;
  /** Spiral vase from this layer number (1-based); 0 = off. */
  vaseFrom: number;
  zones: NoTravelZone[];
  /** Multi-material beam interlocking where two filaments touch. */
  interlock: InterlockOptions;
  /** Non-planar top skin / ironing. */
  nonPlanar: NonPlanarSettings;
  /** One object at a time, ordered to avoid head / gantry collisions. */
  sequential: boolean;
  /** Per-layer fan and minimum layer time from layer area and overhangs. */
  thermal: ThermalSettings;
  /** Height-range modifiers: temperature / fan / G-code between two heights. */
  ranges: HeightRange[];
  /** Print features thinner than the nozzle (gap fill everywhere, no tiny-gap filter). */
  thinParts: boolean;
  /** Fuzzy skin on the outer wall of the top layers only. */
  fuzzyTop: FuzzyTopSettings;
  /** Scarf seam: tapered loop start and end. */
  scarf: ScarfSettings;
  /** Painted fuzzy skin / fine layers / seam options. */
  paint: PaintExtras;
  /** Seam position from a layer on (seam by layer). */
  seamLayers: SeamLayer[];
  /** Non-planar slicing (S4-style mesh warp for 3-axis printers). */
  warp: WarpSettings;
  /** Custom G-code at layer change, tool change, objects, heights (macros). */
  gcode: CustomGcode;
  /** Purge volumes between filaments (mm³), initial purge per filament, purge into an object. */
  flush: FlushSettings;
  /** Print head / gantry model for one-at-a-time printing (overrides the printer defaults). */
  head: HeadSettings;
}

export interface PaintExtras { fuzzyThickness: number; fuzzyPointDist: number; fineLayer: number; seamAvoid: number }
export interface SeamLayer { id: string; layer: number; x: number; y: number }
export type WarpKind = 'wave' | 'ripple' | 'dome' | 'top';
export interface WarpSettings { enabled: boolean; kind: WarpKind; amplitude: number; wavelength: number; angle: number; start: number; blend: number; maxSlope: number; coneHeight: number; autoLimit: boolean; step: number }
export interface CustomGcode { layerChange: string; toolChange: string; beforeObject: string; afterObject: string; atZ: Array<{ id: string; z: number; gcode: string }> }
export interface FlushSettings { matrix: number[][]; initial: number[]; multiplier: number; purgeObject: string | null }
export interface HeadSettings { custom: boolean; radius: number; height: number; gantry: number; gantryWidth: number; xMin: number; xMax: number; yMin: number; yMax: number; useBox: boolean }

export interface InterlockOptions { enabled: boolean; width: number; layers: number; depth: number; avoid: number; skip: number; sameMaterial?: boolean }
export interface NonPlanarSettings { enabled: boolean; layers: number; maxAngle: number; minAngle: number; ironing: boolean; coneAngle: number; coneHeight: number; blockRadius: number }
export interface ThermalSettings { enabled: boolean; minLayerTime: number; minSpeed: number; fanMin: number; fanMax: number; overhangGain: number; areaRef: number; firstLayers: number }
export interface FuzzyTopSettings { enabled: boolean; layers: number; thickness: number; pointDist: number }
export interface ScarfSettings { enabled: boolean; length: number; startHeight: number }
export interface HeightRange { id: string; z0: number; z1: number; temp?: number; fan?: number; enter?: string; leave?: string; flow?: number; speed?: number; settings?: Record<string, number | string | boolean> }

export const DEFAULT_EXTRAS: SliceExtras = {
  layers: EMPTY_PROFILE, brick: false, zaa: false, vaseFrom: 0, zones: [],
  interlock: { enabled: false, width: 0.8, layers: 2, depth: 2, avoid: 1, skip: 0 },
  nonPlanar: { enabled: false, layers: 2, maxAngle: 20, minAngle: 2, ironing: false, coneAngle: 40, coneHeight: 3, blockRadius: 8 },
  sequential: false,
  thermal: { enabled: false, minLayerTime: 8, minSpeed: 10, fanMin: 30, fanMax: 100, overhangGain: 2, areaRef: 400, firstLayers: 1 },
  ranges: [],
  thinParts: false,
  fuzzyTop: { enabled: false, layers: 5, thickness: 0.3, pointDist: 0.8 },
  scarf: { enabled: false, length: 10, startHeight: 0.5 },
  paint: { fuzzyThickness: 0.3, fuzzyPointDist: 0.8, fineLayer: 0.08, seamAvoid: 1.5 },
  seamLayers: [],
  warp: { enabled: false, kind: 'wave', amplitude: 2, wavelength: 30, angle: 0, start: 0.6, blend: 8, maxSlope: 30, coneHeight: 3, autoLimit: true, step: 0.6 },
  gcode: { layerChange: '', toolChange: '', beforeObject: '', afterObject: '', atZ: [] },
  flush: { matrix: [], initial: [], multiplier: 1, purgeObject: null },
  head: { custom: false, radius: 40, height: 3, gantry: 30, gantryWidth: 0, xMin: -20, xMax: 20, yMin: -20, yMax: 20, useBox: false },
};

/** Headline numbers of a slice, for the before / after comparison. */
export interface SliceSummary { printTime: number; grams: number; filamentMm: number; layers: number; cost: number; label: string; at: number }

export type ColorScheme = 'feature' | 'filament' | 'speed' | 'width' | 'layer';
export type SliceTool = 'select' | 'move' | 'rotate' | 'scale' | 'lay' | 'cut' | 'mirror' | 'measure' | 'text' | 'image' | 'stabilizer' | 'fill' | 'ears';
export type CamView = 'default' | 'top' | 'bottom' | 'front' | 'rear' | 'left' | 'right' | 'iso' | 'fit';

export interface SliceResult {
  gcode: string;
  parsed: ParsedGcode;
  meta: SliceMetadata | null;
  sliceMs: number;
  warnings: string[];
  notes: string[];
  stack: SettingStack;
  printer: PrinterPreset;
  slots: Slot[];
  materials: Material[];
  printTime: number;
  fileName: string;
  /** The G-code was edited by hand in the G-code editor. */
  edited?: boolean;
  /** Notes from the advanced passes (seams moved, travels re-routed…). */
  extrasNotes?: string[];
  /** Per-layer cooling table (thermal helper). */
  thermal?: ThermalLayer[];
  /** Sequential printing plan (object order, collisions). */
  sequence?: SeqPlan;
  /** Planned switch-overs to backup spools. */
  backups?: Array<{ from: number; to: number; layer: number }>;
}

export interface Persisted {
  printerId: string;
  customPrinters: PrinterPreset[];
  nozzle: number;
  coolPlate: boolean;
  plate: string;
  slots: Slot[];
  colorMap: Record<number, number>;
  presetId: string;
  user: Layer;
  userExt: Layer[];
  customMaterials: Material[];
  colorDepth: number;
  changer: boolean;
  /** Recently used printers (ids). */
  recent: string[];
  /** Saved process profiles: name → user layer. */
  savedProcesses: Record<string, Layer>;
  extras: SliceExtras;
  /** Default filament for new slots, and the filaments shown in the lists (empty = all). */
  defaultMaterial: string;
  myMaterials: string[];
  hideUnused: boolean;
  /** Print an outer skirt loop in addition to a Brim or Raft (Skirt + Brim). */
  skirtWithBrim?: boolean;
  /** Global print speed percentage override (M220 S<pct>, 0–300%, default 100%, step 5%). */
  speedFactor?: number;
  /** What the Fastest button replaced (preset and the user values of its keys), for Revert. */
  fastestBackup?: { presetId: string; user: Layer } | null;
}

/** Something to do at the start of a layer (pause, filament change, custom G-code). */
export interface LayerAction {
  layer: number;
  type: 'pause' | 'color' | 'custom';
  gcode?: string;
}

interface SlicerState extends Persisted {
  view: 'prepare' | 'preview' | 'gview';
  result: SliceResult | null;
  /** Settings changed since the last slice. */
  stale: boolean;
  slicing: { progress: number; stage: string } | null;
  error: string | null;
  scheme: ColorScheme;
  showTravel: boolean;
  /** Visible layer range and the move scrubber in the top layer (0..1). */
  layerRange: [number, number];
  move: number;
  hiddenFeatures: number[];
  selected: string | null;
  tool: SliceTool;
  /** Lay on Face mode, as in Bambu Studio: 'hull' = convex hull planes (default), 'triangle' = single triangular facet. */
  layMode: 'hull' | 'triangle';
  /** Camera request from Bambu's view shortcuts (Ctrl+0…7, Z); the nonce makes repeats fire. */
  camRequest: { kind: CamView; nonce: number } | null;
  /** Brim ears tool settings (Bambu defaults: head diameter = first-layer line width × 16, max angle 125°, detection radius 1 mm). */
  ears: { diameter: number; maxAngle: number; detection: number };
  cutZ: number;
  measurePts: Array<[number, number, number]>;
  plates: BuildPlate[];
  activePlate: number;
  plateResults: Record<string, SliceResult>;
  plateFocusNonce: number;
  addPlate: () => void;
  removePlate: (index: number) => void;
  selectPlate: (index: number) => void;
  toggleLockPlate: (index: number) => void;
  layerActions: LayerAction[];
  showCode: boolean;
  /** The previous slice's numbers (compare panel). */
  previous: SliceSummary | null;
  /** Keep `previous` as the comparison baseline instead of the slice before this one. */
  pinBaseline: boolean;
  /** Undo / redo of slicer settings (printer, filaments, process, advanced options). */
  history: { past: SettingsStep[]; future: SettingsStep[] };
  undo: () => void;
  redo: () => void;
  set: (p: Partial<SlicerState>) => void;
  setExtras: (p: Partial<SliceExtras>) => void;
  setUser: (key: string, value: Layer[string] | undefined) => void;
  setSlot: (i: number, p: Partial<Slot>) => void;
  printer: () => PrinterPreset;
  allPrinters: () => PrinterPreset[];
  allMaterials: () => Material[];
}

const KEY = 'mesh-studio:slicer';

/** One undoable settings change: the values of the changed keys before and after. */
export interface SettingsStep { label: string; at: number; before: Partial<Persisted>; after: Partial<Persisted> }

const STEP_LABEL: Partial<Record<keyof Persisted, string>> = { printerId: 'printer', nozzle: 'nozzle', slots: 'filaments', colorMap: 'colour mapping', presetId: 'process preset', user: 'process settings', userExt: 'filament settings', extras: 'advanced options', plate: 'build plate', coolPlate: 'build plate', changer: 'filament changer', colorDepth: 'colour depth' };
let restoring = false;

const DEFAULTS: Persisted = {
  printerId: 'bcn3d-w50',
  customPrinters: [],
  nozzle: 0.4,
  coolPlate: false,
  plate: 'Textured PEI Plate',
  slots: [
    { material: 'w50-pla', color: '#f2f2f2' },
    { material: 'w50-pla', color: '#1d1d1f' },
    { material: 'pla', color: '#e5383b' },
    { material: 'pla', color: '#2f80ed' },
  ],
  colorMap: {},
  presetId: 'standard',
  user: {},
  userExt: [],
  customMaterials: [],
  colorDepth: 1.2,
  changer: true,
  recent: [],
  savedProcesses: {},
  extras: DEFAULT_EXTRAS,
  defaultMaterial: 'w50-pla',
  myMaterials: [],
  hideUnused: false,
  skirtWithBrim: false,
  speedFactor: 100,
  fastestBackup: null,
};

/** Fills option groups a caller left out (older saved settings, tests that replace the whole object). */
export function normalizeExtras(e: Partial<SliceExtras> | undefined): SliceExtras {
  const v = e ?? {};
  return {
    ...DEFAULT_EXTRAS, ...v,
    interlock: { ...DEFAULT_EXTRAS.interlock, ...(v.interlock ?? {}) },
    nonPlanar: { ...DEFAULT_EXTRAS.nonPlanar, ...(v.nonPlanar ?? {}) },
    thermal: { ...DEFAULT_EXTRAS.thermal, ...(v.thermal ?? {}) },
    fuzzyTop: { ...DEFAULT_EXTRAS.fuzzyTop, ...(v.fuzzyTop ?? {}) },
    scarf: { ...DEFAULT_EXTRAS.scarf, ...(v.scarf ?? {}) },
    paint: { ...DEFAULT_EXTRAS.paint, ...(v.paint ?? {}) },
    seamLayers: v.seamLayers ?? [],
    warp: { ...DEFAULT_EXTRAS.warp, ...(v.warp ?? {}) },
    gcode: { ...DEFAULT_EXTRAS.gcode, ...(v.gcode ?? {}) },
    flush: { ...DEFAULT_EXTRAS.flush, ...(v.flush ?? {}) },
    head: { ...DEFAULT_EXTRAS.head, ...(v.head ?? {}) },
  };
}

function load(): Persisted {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Persisted>;
    const ex = normalizeExtras(v.extras);
    return { ...DEFAULTS, ...v, extras: ex };
  } catch {
    return { ...DEFAULTS };
  }
}

const PERSIST: Array<keyof Persisted> = Object.keys(DEFAULTS) as Array<keyof Persisted>;

export const useSlicerStore = create<SlicerState>()((set, get) => ({
  ...load(),
  view: 'prepare',
  result: null,
  stale: false,
  slicing: null,
  error: null,
  scheme: 'feature',
  showTravel: false,
  layerRange: [0, 0],
  move: 1,
  hiddenFeatures: [],
  selected: null,
  tool: 'select',
  layMode: 'hull',
  camRequest: null,
  ears: { diameter: 8, maxAngle: 125, detection: 1 },
  cutZ: 10,
  measurePts: [],
  plates: [{ id: 'plate-1' }],
  activePlate: 0,
  plateResults: {},
  plateFocusNonce: 0,
  addPlate: () => {
    const cur = get().plates;
    const nextIdx = cur.length;
    const id = `plate-${Date.now().toString(36)}-${nextIdx + 1}`;
    set({
      plates: [...cur, { id }],
      activePlate: nextIdx,
      plateFocusNonce: get().plateFocusNonce + 1,
    });
  },
  removePlate: (index) => {
    const cur = get().plates;
    if (cur.length <= 1 || index < 0 || index >= cur.length) return;
    const removed = cur[index]!;
    const next = cur.filter((_, i) => i !== index);
    const nextResults = { ...get().plateResults };
    delete nextResults[removed.id];
    const nextActive = Math.min(get().activePlate, next.length - 1);
    set({
      plates: next,
      activePlate: nextActive,
      plateResults: nextResults,
      plateFocusNonce: get().plateFocusNonce + 1,
    });
  },
  selectPlate: (index) => {
    const cur = get().plates;
    const clamped = Math.max(0, Math.min(cur.length - 1, index));
    const plate = cur[clamped];
    const plateRes = plate ? get().plateResults[plate.id] ?? null : null;
    // Only re-frame the camera when the plate really changes; clicking the already-active plate must keep the user's zoom.
    const patch: Partial<SlicerState> = {
      activePlate: clamped,
      ...(clamped !== get().activePlate ? { plateFocusNonce: get().plateFocusNonce + 1 } : {}),
    };
    if (plateRes) {
      patch.result = plateRes;
      patch.layerRange = [0, Math.max(0, plateRes.parsed.layerZ.length - 1)];
      patch.move = 1;
    }
    set(patch);
  },
  toggleLockPlate: (index) => {
    const cur = get().plates;
    if (index < 0 || index >= cur.length) return;
    set({
      plates: cur.map((p, i) => (i === index ? { ...p, locked: !p.locked } : p)),
    });
  },
  layerActions: [],
  showCode: false,
  previous: null,
  pinBaseline: false,
  history: { past: [], future: [] },
  undo: () => {
    const h = get().history;
    const step = h.past[h.past.length - 1];
    if (!step) return;
    restoring = true;
    try { get().set({ ...(step.before as Partial<SlicerState>), history: { past: h.past.slice(0, -1), future: [step, ...h.future] } }); } finally { restoring = false; }
  },
  redo: () => {
    const h = get().history;
    const step = h.future[0];
    if (!step) return;
    restoring = true;
    try { get().set({ ...(step.after as Partial<SlicerState>), history: { past: [...h.past, step], future: h.future.slice(1) } }); } finally { restoring = false; }
  },
  setExtras: (p) => get().set({ extras: { ...get().extras, ...p } }),
  set: (p) => {
    if (p.extras) p = { ...p, extras: normalizeExtras(p.extras) };
    const touchesConfig = Object.keys(p).some((k) => PERSIST.includes(k as keyof Persisted));
    if (touchesConfig && !restoring) {
      // record an undo step (quick edits of the same settings merge into one step)
      const cur = get();
      const keys = Object.keys(p).filter((k) => PERSIST.includes(k as keyof Persisted) && cur[k as keyof Persisted] !== p[k as keyof typeof p]) as Array<keyof Persisted>;
      if (keys.length && !(keys.length === 1 && (keys[0] === 'recent' || keys[0] === 'myMaterials'))) {
        const before: Partial<Persisted> = {}, after: Partial<Persisted> = {};
        for (const k of keys) { (before as Record<string, unknown>)[k] = cur[k]; (after as Record<string, unknown>)[k] = p[k as keyof typeof p]; }
        const past = cur.history.past;
        const last = past[past.length - 1];
        const same = last && Date.now() - last.at < 700 && keys.every((k) => k in last.after) && Object.keys(last.after).length === keys.length;
        const label = [...new Set(keys.map((k) => STEP_LABEL[k] ?? k))].join(', ');
        const step: SettingsStep = same ? { ...last, at: Date.now(), after: { ...last.after, ...after } } : { label, at: Date.now(), before, after };
        p = { ...p, history: { past: [...(same ? past.slice(0, -1) : past), step].slice(-100), future: [] } };
      }
    }
    set({ ...p, ...(touchesConfig && get().result ? { stale: true } : {}) });
    if (touchesConfig) {
      const s = get();
      const data: Record<string, unknown> = {};
      for (const k of PERSIST) data[k] = s[k];
      try {
        localStorage.setItem(KEY, JSON.stringify(data));
      } catch {
        /* storage full or blocked */
      }
    }
  },
  setUser: (key, value) => {
    const user = { ...get().user };
    if (value === undefined) delete user[key];
    else user[key] = value;
    get().set({ user });
  },
  setSlot: (i, p) => {
    const slots = get().slots.map((s, j) => (j === i ? { ...s, ...p } : s));
    get().set({ slots });
  },
  printer: () => {
    const s = get();
    return s.allPrinters().find((x) => x.id === s.printerId) ?? PRINTERS[0]!;
  },
  allPrinters: () => [...get().customPrinters, ...PRINTERS],
  allMaterials: () => [...get().customMaterials, ...MATERIALS],
}));

export const presetOf = (nozzle: number, id: string) => presetsFor(nozzle).find((x) => x.id === id) ?? presetsFor(nozzle)[3]!;
