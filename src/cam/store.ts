// CAM workspace state: the job document (setup, tools, operations), the loaded part, generated toolpaths,
// playback and the material-removal simulation.
import { create } from 'zustand';
import { useCadStore } from '../cad/cadStore';
import { useSceneStore } from '../store/useSceneStore';
import { worldPositions } from '../scene/geometry';
import { computeOps, loadPart, type PartInfo } from './engine/client';
import { DropMesh } from './engine/dropcutter';
import type { Curve } from './engine/ops';
import { buildProgram, positionAt, simulateTo, StockSim, type Program } from './engine/sim';
import { stockInfo } from './engine/ops';
import { canSimulate } from './check';
import { CylSim } from './engine/rotarySim';
import { sketchCurves, textCurves } from './curves';
import { useCamUi, type CamSource } from './handoff';
import { defaultDoc, defaultOp, defaultTool, type CamDoc, type Op, type OpResult, type OpType, type StockInfo, type Tool, type ToolType } from './types';

const KEY = 'mesh-studio:cam';

function loadDoc(): CamDoc {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? 'null') as CamDoc | null;
    if (d && Array.isArray(d.tools) && Array.isArray(d.ops) && d.setup) {
      const base = defaultDoc();
      // Keep the user's own machines, but add any newer built-in profiles (e.g. STEPCRAFT) they don't have yet.
      const machines = d.machines?.length ? [...d.machines, ...base.machines.filter((m) => !d.machines.some((x) => x.id === m.id))] : base.machines;
      return { ...base, ...d, setup: { ...base.setup, ...d.setup, stock: { ...base.setup.stock, ...d.setup.stock }, fixtures: d.setup.fixtures ?? [], rotary: { ...base.setup.rotary, ...d.setup.rotary } }, machines, ops: d.ops.map((o) => ({ ...defaultOp(o.type, o.toolId), ...o })) };
    }
  } catch {
    /* ignore */
  }
  return defaultDoc();
}

export interface Part { key: string; name: string; positions: Float32Array; info: PartInfo }

interface CamState {
  doc: CamDoc;
  source: CamSource | null;
  part: Part | null;
  loading: boolean;
  error: string | null;
  results: Record<string, OpResult>;
  stock: StockInfo | null;
  computing: boolean;
  /** Document revision and the revision the current results belong to. */
  rev: number;
  doneRev: number;
  selOp: string | null;
  selTool: string | null;
  show: { model: boolean; stock: boolean; rapids: boolean; sim: boolean; order: boolean };
  play: { t: number; playing: boolean; speed: number };
  /** Bumped when the program / simulation changes. */
  simVersion: number;
  simInfo: { removed: number; gouges: { cells: number; worst: number; at: [number, number] | null }; counts: StockSim['counts']; events: StockSim['events']; res: number } | null;
  simRes: number;
}

export const useCam = create<CamState>()(() => ({
  doc: loadDoc(),
  source: null,
  part: null,
  loading: false,
  error: null,
  results: {},
  stock: null,
  computing: false,
  rev: 1,
  doneRev: 0,
  selOp: null,
  selTool: null,
  show: { model: true, stock: true, rapids: true, sim: false, order: true },
  play: { t: 0, playing: false, speed: 20 },
  simVersion: 0,
  simInfo: null,
  simRes: 0.5,
}));

let saveT = 0;
useCam.subscribe((s, p) => {
  if (s.doc === p.doc) return;
  window.clearTimeout(saveT);
  saveT = window.setTimeout(() => {
    try { localStorage.setItem(KEY, JSON.stringify(useCam.getState().doc)); } catch { /* quota */ }
  }, 300);
});

// ---------------------------------------------------------------- document edits

export function setDoc(fn: (d: CamDoc) => CamDoc) {
  useCam.setState((s) => ({ doc: fn(s.doc), rev: s.rev + 1 }));
  schedule();
}
export const patchSetup = (p: Partial<CamDoc['setup']>) => setDoc((d) => ({ ...d, setup: { ...d.setup, ...p } }));
export const patchStock = (p: Partial<CamDoc['setup']['stock']>) => setDoc((d) => ({ ...d, setup: { ...d.setup, stock: { ...d.setup.stock, ...p } } }));
export const patchOp = (id: string, p: Partial<Op>) => setDoc((d) => ({ ...d, ops: d.ops.map((o) => (o.id === id ? { ...o, ...p } : o)) }));
export const patchTool = (id: string, p: Partial<Tool>) => setDoc((d) => ({ ...d, tools: d.tools.map((t) => (t.id === id ? { ...t, ...p } : t)) }));

export function addTool(type: ToolType, diameter = 6): string {
  const d = useCam.getState().doc;
  const t = defaultTool(type, Math.max(0, ...d.tools.map((x) => x.number)) + 1, diameter);
  setDoc((doc) => ({ ...doc, tools: [...doc.tools, t] }));
  useCam.setState({ selTool: t.id });
  return t.id;
}
export function removeTool(id: string) {
  setDoc((d) => ({ ...d, tools: d.tools.filter((t) => t.id !== id) }));
  if (useCam.getState().selTool === id) useCam.setState({ selTool: null });
}

/** Best default tool for an operation type. */
export function toolFor(type: OpType, tools: Tool[]): Tool | undefined {
  const pref: Record<OpType, ToolType[]> = {
    face: ['flat', 'bull'], contour: ['flat', 'bull'], pocket: ['flat', 'bull'], adaptive: ['flat', 'bull'], drill: ['drill', 'flat'], parallel: ['ball', 'bull', 'flat'],
    waterline: ['ball', 'bull', 'flat'], engrave: ['vbit', 'chamfer', 'ball'], chamfer: ['chamfer', 'vbit'], bore: ['flat', 'bull'], pencil: ['ball', 'bull', 'flat'], tap: ['tap'], rotary: ['ball', 'bull', 'flat'], multiaxis: ['ball'], thread: ['thread'], raster: ['laser'], cut2d: ['laser', 'plasma', 'knife'],
  };
  for (const k of pref[type]) { const t = tools.find((x) => x.type === k); if (t) return t; }
  return tools[0];
}

export function addOp(type: OpType, patch: Partial<Op> = {}): string {
  const d = useCam.getState().doc;
  const tool = (patch.toolId ? d.tools.find((t) => t.id === patch.toolId) : undefined) ?? toolFor(type, d.tools);
  const op = { ...defaultOp(type, tool?.id ?? '', tool), ...patch };
  if (type === 'raster') op.mode = 'laser';
  if (type === 'multiaxis') { op.tilt = patch.tilt ?? 30; if (!d.setup.rotary.on || !d.setup.rotary.five) patchSetup({ rotary: { ...d.setup.rotary, on: true, five: true } }); }
  if (type === 'rotary') { op.wrap = true; op.stepover = Math.max(0.1, (tool?.diameter ?? 6) / 10); if (!d.setup.rotary.on) patchSetup({ rotary: { ...d.setup.rotary, on: true } }); }
  if (type === 'pencil') op.stepover = Math.max(0.05, (tool?.diameter ?? 6) / 12);
  if (type === 'cut2d' && tool) op.mode = tool.type === 'plasma' ? 'plasma' : tool.type === 'knife' ? 'knife' : 'laser';
  const same = d.ops.filter((o) => o.type === type).length;
  if (same && !patch.name) op.name = `${op.name} ${same + 1}`;
  setDoc((doc) => ({ ...doc, ops: [...doc.ops, op] }));
  useCam.setState({ selOp: op.id });
  return op.id;
}
export function removeOp(id: string) {
  setDoc((d) => ({ ...d, ops: d.ops.filter((o) => o.id !== id) }));
  if (useCam.getState().selOp === id) useCam.setState({ selOp: null });
}
export function moveOp(id: string, dir: -1 | 1) {
  setDoc((d) => {
    const i = d.ops.findIndex((o) => o.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= d.ops.length) return d;
    const ops = [...d.ops];
    [ops[i], ops[j]] = [ops[j]!, ops[i]!];
    return { ...d, ops };
  });
}
export const resetDoc = () => { setDoc(() => defaultDoc()); useCam.setState({ selOp: null, selTool: null }); };

// ---------------------------------------------------------------- part source

function cadPositions(): { name: string; positions: Float32Array } | null {
  const s = useCadStore.getState();
  const bodies = s.build?.bodies ?? [];
  if (!bodies.length) return null;
  let n = 0;
  for (const b of bodies) n += b.triangles.length;
  const out = new Float32Array(n * 3);
  let k = 0;
  for (const b of bodies) for (let i = 0; i < b.triangles.length; i++) { const v = b.triangles[i]! * 3; out[k++] = b.vertices[v]!; out[k++] = b.vertices[v + 1]!; out[k++] = b.vertices[v + 2]!; }
  return { name: s.doc.name || 'Part', positions: out };
}

let partSeq = 0;
/** Loads a part into CAM from the CAD Part Studio, a Model-tab object, or raw triangles (tests / imports). */
export async function setSource(src: CamSource | { kind: 'mesh'; name: string; positions: Float32Array }) {
  let got: { name: string; positions: Float32Array } | null = null;
  if (src.kind === 'cad') got = cadPositions();
  else if (src.kind === 'model') {
    const o = useSceneStore.getState().objects.find((x) => x.id === src.id);
    if (o) got = { name: o.name, positions: worldPositions(o) };
  } else got = { name: src.name, positions: src.positions };
  if (!got || got.positions.length < 9) {
    useCam.setState({ source: src.kind === 'mesh' ? null : src, part: null, error: src.kind === 'cad' ? 'The Part Studio has no solid yet.' : 'That object is gone.', results: {}, stock: null });
    return;
  }
  const key = `p${++partSeq}`;
  useCam.setState({ loading: true, error: null, source: src.kind === 'mesh' ? null : src });
  try {
    const info = await loadPart(key, got.positions);
    useCam.setState((s) => ({ part: { key, name: got.name, positions: got.positions, info }, loading: false, rev: s.rev + 1, play: { ...s.play, t: 0, playing: false } }));
    resetSim();
    schedule(0);
  } catch (e) {
    useCam.setState({ loading: false, error: e instanceof Error ? e.message : String(e) });
  }
}

// follow edits in the Part Studio while CAM shows it
let lastBuild: unknown = null;
useCadStore.subscribe((s) => {
  if (s.build === lastBuild) return;
  lastBuild = s.build;
  if (useCamUi.getState().open && useCam.getState().source?.kind === 'cad' && s.build) void setSource({ kind: 'cad' });
});

// ---------------------------------------------------------------- toolpath generation

async function curvesFor(op: Op, part: Part): Promise<Curve[]> {
  const cx = (part.info.min[0] + part.info.max[0]) / 2, cy = (part.info.min[1] + part.info.max[1]) / 2;
  if (op.source === 'file') return (op.file?.curves ?? []).map((c) => ({ closed: c.closed, pts: c.pts.map((p) => [cx + op.text.x + p[0] * op.fileScale, cy + op.text.y + p[1] * op.fileScale] as [number, number]) }));
  if (op.source === 'text') return textCurves(op.text, cx, cy);
  if (op.source === 'sketch') {
    const b = useCadStore.getState().build;
    const solved = (b as unknown as { solved?: Record<string, { entities: unknown[] }> } | null)?.solved?.[op.sketchId];
    const fr = b?.sketches[op.sketchId];
    if (!solved || !fr) return [];
    return sketchCurves(solved.entities as never, fr);
  }
  return [];
}

let timer = 0;
let running: Promise<void> | null = null;
function schedule(ms = 250) {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void regenerate(), ms);
}

/** Generates every operation's toolpath for the current document revision. */
export async function regenerate(): Promise<void> {
  if (running) { await running; if (useCam.getState().doneRev === useCam.getState().rev) return; }
  const s = useCam.getState();
  if (!s.part) return;
  const rev = s.rev, doc = s.doc, part = s.part;
  useCam.setState({ computing: true });
  running = (async () => {
    try {
      const curves: Record<string, Curve[]> = {};
      for (const op of doc.ops) if (['engrave', 'cut2d', 'chamfer', 'contour', 'pocket'].includes(op.type) && ['text', 'sketch', 'file'].includes(op.source)) curves[op.id] = await curvesFor(op, part);
      const { results, stock } = await computeOps(doc.setup, doc.ops, doc.tools, curves);
      if (useCam.getState().part !== part) return;
      useCam.setState({ results, stock, doneRev: rev, error: null });
      rebuildProgram();
    } catch (e) {
      useCam.setState({ error: e instanceof Error ? e.message : String(e), doneRev: rev });
    } finally {
      useCam.setState({ computing: false });
    }
  })();
  await running;
  running = null;
  if (useCam.getState().rev !== rev) schedule(0);
}

/** Resolves once the toolpaths match the current document. */
export async function settled(timeout = 120000) {
  const t0 = performance.now();
  for (;;) {
    const s = useCam.getState();
    if (!s.computing && !s.loading && s.doneRev === s.rev && s.part) return;
    if (performance.now() - t0 > timeout) throw new Error('CAM did not settle');
    await new Promise((r) => window.setTimeout(r, 50));
  }
}

// ---------------------------------------------------------------- playback + simulation

export const live: { program: Program | null; sim: StockSim | CylSim | null; simDone: number; mesh: DropMesh | null; meshKey: string } = { program: null, sim: null, simDone: 0, mesh: null, meshKey: '' };

export function activeOps(): Array<{ op: Op; tool: Tool; r: OpResult }> {
  const s = useCam.getState();
  const out: Array<{ op: Op; tool: Tool; r: OpResult }> = [];
  for (const op of s.doc.ops) {
    const r = s.results[op.id];
    const tool = s.doc.tools.find((t) => t.id === op.toolId);
    if (op.enabled && r && tool && !r.error && r.kind.length) out.push({ op, tool, r });
  }
  return out;
}

export function machine() {
  const d = useCam.getState().doc;
  return d.machines.find((m) => m.id === d.setup.machine) ?? d.machines[0]!;
}

function rebuildProgram() {
  const m = machine();
  live.program = buildProgram(activeOps().map((a) => ({ id: a.op.id, tool: a.tool, r: a.r, deg: a.op.index, skip: !canSimulate(useCam.getState().doc, a.op, a.tool) })), m.rapidXY, m.rapidZ, m.maxFeed);
  resetSim();
}

export function resetSim() {
  const s = useCam.getState();
  live.sim = null;
  live.simDone = 0;
  if (s.part && s.stock) {
    const setup = s.doc.setup;
    live.sim = setup.rotary.on && !setup.rotary.five ? new CylSim(s.stock, setup.stock.kind === 'cylinder', s.simRes) : new StockSim(s.stock, s.simRes);
    if (live.meshKey !== s.part.key) { live.mesh = new DropMesh(s.part.positions); live.meshKey = s.part.key; }
    live.sim.setModel(live.mesh!);
  }
  const t = Math.min(s.play.t, live.program?.total ?? 0);
  useCam.setState((st) => ({ simVersion: st.simVersion + 1, play: { ...st.play, t } }));
  if (s.show.sim) advanceSim(t);
  else useCam.setState({ simInfo: null });
}

function publishSim() {
  const sim = live.sim;
  if (!sim) return;
  useCam.setState((st) => ({ simVersion: st.simVersion + 1, simInfo: { removed: sim.removedVolume(), gouges: sim.gouges(), counts: { ...sim.counts }, events: [...sim.events], res: sim.res } }));
}

/** Moves the simulation to time t (re-simulating from the start when going backwards). */
export function advanceSim(t: number) {
  const p = live.program, sim = live.sim;
  if (!p || !sim) return;
  const pos = positionAt(p, t);
  if (pos.i < live.simDone) { sim.reset(); live.simDone = 0; }
  live.simDone = simulateTo(sim, p, live.simDone, pos);
  publishSim();
}

export function setTime(t: number) {
  const total = live.program?.total ?? 0;
  const tt = Math.max(0, Math.min(total, t));
  useCam.setState((s) => ({ play: { ...s.play, t: tt, playing: s.play.playing && tt < total } }));
  if (useCam.getState().show.sim) advanceSim(tt);
}

/** Runs the whole program through the removal simulation at once. */
export function simulateAll() {
  useCam.setState((s) => ({ show: { ...s.show, sim: true } }));
  if (!live.sim) resetSim();
  setTime(live.program?.total ?? 0);
  return useCam.getState().simInfo;
}

export function setSimRes(res: number) {
  useCam.setState({ simRes: res });
  resetSim();
}

export const stockPreview = (): StockInfo | null => {
  const s = useCam.getState();
  return s.part ? stockInfo(s.doc.setup, s.part.info.min, s.part.info.max) : null;
};
