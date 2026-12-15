import { Quaternion, Vector3 } from 'three';
import { create } from 'zustand';
import { useCadStore } from '../cadStore';
import { buildCad, type CadBuild } from '../engine/client';
import type { CadDoc, Vec3 } from '../types';
import { solveAssembly } from './solve';
import type { Assembly, AsmInstance, AsmPart, Connector, ExplodeStep, Mate, MateField, MateRelation, MateType, MotionKey, MotionStudy, MotionTrack } from './types';

export const MATE_LABEL: Record<MateType, string> = {
  fastened: 'Fastened',
  revolute: 'Revolute',
  slider: 'Slider',
  cylindrical: 'Cylindrical',
  planar: 'Planar',
  parallel: 'Parallel',
  coincident: 'Coincident',
  concentric: 'Concentric',
  perpendicular: 'Perpendicular',
  distance: 'Distance',
  angle: 'Angle',
  ball: 'Ball',
};

export interface MeasurePick {
  instId: string;
  instName: string;
  faceId: number;
  faceType: string;
  area: number;
  center: Vec3;
  normal: Vec3;
  hit: Vec3;
  axis?: { point: Vec3; dir: Vec3; radius: number };
  pts: Vec3[];
}

export type PatternOptions =
  | { kind: 'linear'; count: number; spacing: number; axis: Vec3 }
  | { kind: 'circular'; count: number; totalAngle: number; axis: Vec3; center: Vec3 };

const KEY = 'mesh-studio:cad-asm';
let uid = 0;
export const aid = (p: string) => `${p}${Date.now().toString(36)}${(uid++).toString(36)}`;

const empty = (): Assembly => ({ parts: [], instances: [], mates: [] });
function load(): Assembly {
  try {
    const a = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Assembly | null;
    if (a && Array.isArray(a.parts) && Array.isArray(a.instances) && Array.isArray(a.mates)) return a;
  } catch {
    /* ignore */
  }
  return empty();
}

export interface ClashPair {
  a: string;
  b: string;
  /** Overlap volume mm³ (0 = touching or clear). */
  volume: number;
  /** Minimum distance mm (0 when they touch or overlap). */
  distance: number;
  /** Closest world-space point pair [pA, pB] for clearance violations. */
  points?: [Vec3, Vec3];
  /** Intersection solid (world triangle soup) for highlighting. */
  mesh?: Float32Array;
  error?: string;
}
export interface ClashReport { pairs: ClashPair[]; clearance: number; checked: number; ms: number }

export type MatePick = { type: MateType; a?: Connector } | null;

interface AsmState {
  /** Assembly tab shown instead of the part studio. */
  open: boolean;
  asm: Assembly;
  /** Built meshes per part id. */
  builds: Record<string, CadBuild>;
  selected: string | null;
  selectedMate: string | null;
  /** While picking the two sides of a mate. */
  pick: MatePick;
  explode: number;
  fit: number;
  /** Motion study time (s) and playback. */
  motionT: number;
  playing: boolean;
  /** Motion study panel open: tracks drive the mates. */
  motionOpen: boolean;
  /** Exploded-view steps progress (0 … steps). */
  stepProgress: number;
  showTrails: boolean;
  /** Interference / clearance results. */
  clash: ClashReport | null;
  /** Measure tool active + picked faces (0..2). */
  measureMode: boolean;
  measurePicks: MeasurePick[];
  /** Drag feedback ("grounded", "at limit"...). */
  dragMsg: string;
  past: Assembly[];
  future: Assembly[];
  set: (p: Partial<AsmState>) => void;
  commit: (asm: Assembly) => void;
  undo: () => void;
  redo: () => void;
}

export const useAsm = create<AsmState>()((set, get) => ({
  open: false,
  asm: load(),
  builds: {},
  selected: null,
  selectedMate: null,
  pick: null,
  explode: 0,
  fit: 0,
  motionT: 0,
  playing: false,
  motionOpen: false,
  stepProgress: 0,
  showTrails: true,
  clash: null,
  measureMode: false,
  measurePicks: [],
  dragMsg: '',
  past: [],
  future: [],
  set: (p) => set(p),
  commit: (asm) => set((s) => ({ asm, past: [...s.past, s.asm].slice(-60), future: [] })),
  undo: () => {
    const s = get();
    const p = s.past[s.past.length - 1];
    if (p) set({ asm: p, past: s.past.slice(0, -1), future: [s.asm, ...s.future] });
  },
  redo: () => {
    const s = get();
    const n = s.future[0];
    if (n) set({ asm: n, past: [...s.past, s.asm], future: s.future.slice(1) });
  },
}));

// autosave + keep meshes for every part
let last: Assembly | null = null;
useAsm.subscribe((s) => {
  if (s.asm === last) return;
  last = s.asm;
  try {
    const t = JSON.stringify(s.asm);
    if (t.length < 4_000_000) localStorage.setItem(KEY, t);
  } catch {
    /* storage full */
  }
  for (const p of s.asm.parts) {
    if (s.builds[p.id]) continue;
    // placeholder so a part is built once
    useAsm.setState((x) => ({ builds: { ...x.builds, [p.id]: x.builds[p.id] ?? (null as unknown as CadBuild) } }));
    buildCad(p.doc)
      .then((b) => useAsm.setState((x) => ({ builds: { ...x.builds, [p.id]: b } })))
      .catch(() => useAsm.setState((x) => { const { [p.id]: _drop, ...rest } = x.builds; return { builds: rest }; }));
  }
});
export function ensureAsmBuilt() {
  last = null;
  useAsm.setState({ asm: { ...useAsm.getState().asm } });
}

export function addPart(doc: CadDoc, name?: string, linkedToStudio = true): AsmPart {
  const s = useAsm.getState();
  const part: AsmPart = { id: aid('p'), name: name ?? doc.name, doc: JSON.parse(JSON.stringify(doc)) as CadDoc, linkedToStudio };
  s.commit({ ...s.asm, parts: [...s.asm.parts, part] });
  return part;
}

/** Updates a part's frozen CAD document from the live Part Studio and rebuilds its mesh without losing instances or mates. */
export function syncPartFromStudio(partId: string) {
  const s = useAsm.getState();
  const part = s.asm.parts.find((p) => p.id === partId);
  if (!part) return;
  const studioDoc = useCadStore.getState().doc;
  const nextDoc = JSON.parse(JSON.stringify(studioDoc)) as CadDoc;
  const nextParts = s.asm.parts.map((p) => (p.id === partId ? { ...p, doc: nextDoc, linkedToStudio: true } : p));
  useAsm.setState((x) => {
    const { [partId]: _drop, ...rest } = x.builds;
    return { builds: rest, clash: null };
  });
  s.commit({ ...s.asm, parts: nextParts });
}

export function toggleSuppressInstance(instId: string) {
  const s = useAsm.getState();
  const target = s.asm.instances.find((i) => i.id === instId);
  if (!target) return;
  s.commit({
    ...s.asm,
    instances: s.asm.instances.map((i) => (i.id === instId ? { ...i, suppressed: !i.suppressed } : i)),
  });
  useAsm.setState({ clash: null });
}

/** Creates a linear or circular component pattern of `instId` in a single undoable commit. */
export function patternInstance(instId: string, opts: PatternOptions): AsmInstance[] {
  const s = useAsm.getState();
  const seed = s.asm.instances.find((i) => i.id === instId);
  if (!seed) return [];
  const part = s.asm.parts.find((p) => p.id === seed.partId);
  if (!part) return [];
  const count = Math.max(2, Math.min(100, Math.floor(opts.count)));
  const solved = solveAssembly(s.asm);
  const basePose = solved.poses[seed.id] ?? { pos: seed.pos, q: seed.q };
  const basePos = new Vector3(basePose.pos[0], basePose.pos[1], basePose.pos[2]);
  const baseQ = new Quaternion(basePose.q[0], basePose.q[1], basePose.q[2], basePose.q[3]).normalize();
  const existingCount = s.asm.instances.filter((i) => i.partId === seed.partId).length;
  const created: AsmInstance[] = [];

  if (opts.kind === 'linear') {
    const ax = new Vector3(opts.axis[0], opts.axis[1], opts.axis[2]);
    if (ax.lengthSq() < 1e-10) ax.set(1, 0, 0);
    else ax.normalize();
    for (let k = 1; k < count; k++) {
      const p = basePos.clone().addScaledVector(ax, opts.spacing * k);
      created.push({
        id: aid('i'),
        partId: seed.partId,
        name: `${part.name} <${existingCount + k}>`,
        pos: [p.x, p.y, p.z],
        q: [baseQ.x, baseQ.y, baseQ.z, baseQ.w],
        fixed: false,
      });
    }
  } else {
    const ax = new Vector3(opts.axis[0], opts.axis[1], opts.axis[2]);
    if (ax.lengthSq() < 1e-10) ax.set(0, 0, 1);
    else ax.normalize();
    const ctr = new Vector3(opts.center[0], opts.center[1], opts.center[2]);
    const rel = basePos.clone().sub(ctr);
    const fullCircle = Math.abs(Math.abs(opts.totalAngle) - 360) < 1e-4;
    const stepDeg = fullCircle ? opts.totalAngle / count : opts.totalAngle / Math.max(1, count - 1);
    for (let k = 1; k < count; k++) {
      const rad = (stepDeg * k * Math.PI) / 180;
      const rot = new Quaternion().setFromAxisAngle(ax, rad);
      const p = rel.clone().applyQuaternion(rot).add(ctr);
      const q = rot.clone().multiply(baseQ).normalize();
      created.push({
        id: aid('i'),
        partId: seed.partId,
        name: `${part.name} <${existingCount + k}>`,
        pos: [p.x, p.y, p.z],
        q: [q.x, q.y, q.z, q.w],
        fixed: false,
      });
    }
  }

  if (created.length > 0) {
    s.commit({ ...s.asm, instances: [...s.asm.instances, ...created] });
    useAsm.setState({ selected: created[created.length - 1]!.id, clash: null });
  }
  return created;
}
export function addInstance(partId: string, at?: Vec3): AsmInstance | null {
  const s = useAsm.getState();
  const part = s.asm.parts.find((p) => p.id === partId);
  if (!part) return null;
  const n = s.asm.instances.filter((i) => i.partId === partId).length + 1;
  const inst: AsmInstance = {
    id: aid('i'),
    partId,
    name: `${part.name} <${n}>`,
    pos: at ?? [s.asm.instances.length * 40, 0, 0],
    q: [0, 0, 0, 1],
    fixed: s.asm.instances.length === 0,
  };
  s.commit({ ...s.asm, instances: [...s.asm.instances, inst] });
  useAsm.setState({ selected: inst.id });
  return inst;
}
export function updateInstance(id: string, patch: Partial<AsmInstance>) {
  const s = useAsm.getState();
  s.commit({ ...s.asm, instances: s.asm.instances.map((i) => (i.id === id ? { ...i, ...patch } : i)) });
}
function purgeInstances(asm: Assembly, instIds: Set<string>): { next: Assembly; droppedMates: Set<string> } {
  const instances = asm.instances.filter((i) => !instIds.has(i.id));
  const droppedMates = new Set(asm.mates.filter((m) => instIds.has(m.a.inst) || instIds.has(m.b.inst)).map((m) => m.id));
  const mates = asm.mates.filter((m) => !droppedMates.has(m.id));
  const relations = asm.relations
    ? asm.relations.filter((r) => !droppedMates.has(r.driver) && !droppedMates.has(r.driven))
    : undefined;
  const motion = asm.motion
    ? { ...asm.motion, tracks: asm.motion.tracks.filter((t) => !droppedMates.has(t.mate)) }
    : undefined;
  const explodeSteps = asm.explodeSteps
    ? asm.explodeSteps
        .map((st) => ({ ...st, insts: st.insts.filter((x) => !instIds.has(x)) }))
        .filter((st) => st.insts.length > 0)
    : undefined;
  return { next: { ...asm, instances, mates, relations, motion, explodeSteps }, droppedMates };
}

export function removeInstance(id: string) {
  const s = useAsm.getState();
  const instIds = new Set([id]);
  const { next, droppedMates } = purgeInstances(s.asm, instIds);
  s.commit(next);
  useAsm.setState((x) => ({
    selected: x.selected === id ? null : x.selected,
    selectedMate: x.selectedMate && droppedMates.has(x.selectedMate) ? null : x.selectedMate,
    pick: x.pick?.a && instIds.has(x.pick.a.inst) ? null : x.pick,
    stepProgress: Math.min(x.stepProgress, next.explodeSteps?.length ?? 0),
    clash: null,
  }));
}

export function removePart(partId: string) {
  const s = useAsm.getState();
  const instIds = new Set(s.asm.instances.filter((i) => i.partId === partId).map((i) => i.id));
  const { next: purged, droppedMates } = purgeInstances(s.asm, instIds);
  const next: Assembly = { ...purged, parts: purged.parts.filter((p) => p.id !== partId) };
  s.commit(next);
  useAsm.setState((x) => ({
    selected: x.selected && instIds.has(x.selected) ? null : x.selected,
    selectedMate: x.selectedMate && droppedMates.has(x.selectedMate) ? null : x.selectedMate,
    pick: x.pick?.a && instIds.has(x.pick.a.inst) ? null : x.pick,
    stepProgress: Math.min(x.stepProgress, next.explodeSteps?.length ?? 0),
    clash: null,
  }));
}
export function addMate(type: MateType, a: Connector, b: Connector): Mate {
  const s = useAsm.getState();
  const n = s.asm.mates.length + 1;
  const m: Mate = { id: aid('m'), name: `${MATE_LABEL[type]} ${n}`, type, a, b, offset: 0, angle: 0, flip: false };
  s.commit({ ...s.asm, mates: [...s.asm.mates, m] });
  useAsm.setState({ selectedMate: m.id, pick: null });
  return m;
}
export function updateMate(id: string, patch: Partial<Mate>) {
  const s = useAsm.getState();
  s.commit({ ...s.asm, mates: s.asm.mates.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
}
export function removeMate(id: string) {
  const s = useAsm.getState();
  const motion = s.asm.motion ? { ...s.asm.motion, tracks: s.asm.motion.tracks.filter((t) => t.mate !== id) } : undefined;
  s.commit({ ...s.asm, mates: s.asm.mates.filter((m) => m.id !== id), relations: (s.asm.relations ?? []).filter((r) => r.driver !== id && r.driven !== id), motion });
  useAsm.setState({ selectedMate: null });
}

export function setLimits(id: string, limits: Mate['limits']) {
  updateMate(id, { limits });
}

const RELNAME: Record<MateRelation['type'], string> = { gear: 'Gear', rack: 'Rack and pinion', screw: 'Screw', linear: 'Linear' };
export function addRelation(type: MateRelation['type'], driver: string, driven: string, ratio: number, reverse = false): MateRelation {
  const s = useAsm.getState();
  const rels = s.asm.relations ?? [];
  const r: MateRelation = { id: aid('r'), name: `${RELNAME[type]} ${rels.length + 1}`, type, driver, driven, ratio, reverse };
  s.commit({ ...s.asm, relations: [...rels, r] });
  return r;
}
export function updateRelation(id: string, patch: Partial<MateRelation>) {
  const s = useAsm.getState();
  s.commit({ ...s.asm, relations: (s.asm.relations ?? []).map((r) => (r.id === id ? { ...r, ...patch } : r)) });
}
export function removeRelation(id: string) {
  const s = useAsm.getState();
  s.commit({ ...s.asm, relations: (s.asm.relations ?? []).filter((r) => r.id !== id) });
}

export const newMotion = (): MotionStudy => ({ duration: 4, fps: 30, loop: true, ease: 'linear', tracks: [] });
export function patchMotion(p: Partial<MotionStudy>) {
  const s = useAsm.getState();
  s.commit({ ...s.asm, motion: { ...(s.asm.motion ?? newMotion()), ...p } });
}
/** Adds (or replaces) a key on the track of mate.field at time t. */
export function setKey(mate: string, field: MateField, t: number, v: number) {
  const s = useAsm.getState();
  const mo = s.asm.motion ?? newMotion();
  let tracks = mo.tracks;
  let tr = tracks.find((x) => x.mate === mate && x.field === field);
  if (!tr) { tr = { id: aid('t'), mate, field, keys: [] }; tracks = [...tracks, tr]; }
  const keys = [...tr.keys.filter((k) => Math.abs(k.t - t) > 1e-6), { t, v }].sort((a, b) => a.t - b.t);
  const nt: MotionTrack = { ...tr, keys };
  s.commit({ ...s.asm, motion: { ...mo, tracks: tracks.map((x) => (x.id === tr!.id ? nt : x)) } });
}
/** Replaces all keyframes on the track of mate.field in one undoable commit (used by motor generators). */
export function setTrackKeys(mate: string, field: MateField, keys: MotionKey[]) {
  const s = useAsm.getState();
  const mo = s.asm.motion ?? newMotion();
  let tracks = mo.tracks;
  let tr = tracks.find((x) => x.mate === mate && x.field === field);
  if (!tr) { tr = { id: aid('t'), mate, field, keys: [] }; tracks = [...tracks, tr]; }
  const sorted = [...keys].sort((a, b) => a.t - b.t);
  const nt: MotionTrack = { ...tr, keys: sorted };
  s.commit({ ...s.asm, motion: { ...mo, tracks: tracks.map((x) => (x.id === tr!.id ? nt : x)) } });
}
export function removeKey(track: string, t: number) {
  const s = useAsm.getState();
  const mo = s.asm.motion;
  if (!mo) return;
  s.commit({ ...s.asm, motion: { ...mo, tracks: mo.tracks.map((x) => (x.id === track ? { ...x, keys: x.keys.filter((k) => Math.abs(k.t - t) > 1e-6) } : x)).filter((x) => x.keys.length) } });
}
export function removeTrack(track: string) {
  const s = useAsm.getState();
  const mo = s.asm.motion;
  if (mo) s.commit({ ...s.asm, motion: { ...mo, tracks: mo.tracks.filter((x) => x.id !== track) } });
}

export function addExplodeStep(insts: string[], dir: [number, number, number], dist: number): ExplodeStep {
  const s = useAsm.getState();
  const steps = s.asm.explodeSteps ?? [];
  const st: ExplodeStep = { id: aid('x'), name: `Step ${steps.length + 1}`, insts, dir, dist };
  s.commit({ ...s.asm, explodeSteps: [...steps, st] });
  useAsm.setState({ stepProgress: steps.length + 1 });
  return st;
}
export function updateExplodeStep(id: string, patch: Partial<ExplodeStep>) {
  const s = useAsm.getState();
  s.commit({ ...s.asm, explodeSteps: (s.asm.explodeSteps ?? []).map((x) => (x.id === id ? { ...x, ...patch } : x)) });
}
export function removeExplodeStep(id: string) {
  const s = useAsm.getState();
  const steps = (s.asm.explodeSteps ?? []).filter((x) => x.id !== id);
  s.commit({ ...s.asm, explodeSteps: steps });
  useAsm.setState({ stepProgress: Math.min(useAsm.getState().stepProgress, steps.length) });
}
export function moveExplodeStep(id: string, by: -1 | 1) {
  const s = useAsm.getState();
  const steps = [...(s.asm.explodeSteps ?? [])];
  const i = steps.findIndex((x) => x.id === id), j = i + by;
  if (i < 0 || j < 0 || j >= steps.length) return;
  [steps[i], steps[j]] = [steps[j]!, steps[i]!];
  s.commit({ ...s.asm, explodeSteps: steps });
}
