import { create } from 'zustand';
import type { BodyMesh } from '../types';
import { runFea, runThermal } from './client';
import type { FeaGrid, FeaOutput, ThermalOutput } from './fea';
import { DEFAULT_CUSTOM_MATERIAL, simMaterial, type SimMaterial } from './materials';
import {
  boundaryConditions, thermalBoundary, voxelize, voxelSurface,
  type AxisDir, type FaceRef, type SimConvBC, type SimGravity, type SimLoad, type SimTempBC,
} from './voxel';

const KEY = 'mesh-studio:cad-sim';

export type SimPlot =
  | 'vm' | 'disp' | 'fos' | 's1' | 's3' | 'tauMax'
  | 'sxx' | 'syy' | 'szz' | 'ux' | 'uy' | 'uz' | 'strainEq' | 'mode' | 'temp';

export type SimColormap = 'rainbow' | 'turbo' | 'viridis' | 'coolwarm';

export interface PinnedProbe {
  id: string;
  /** Grid node index (i + j*NX + k*NX*NY). */
  node: number;
}

export interface SimSetup {
  material: string;
  /** User-editable custom material properties (used when material === 'custom'). */
  customMat: SimMaterial;
  /** Elements along the longest side. */
  res: number;
  study: 'static' | 'modal' | 'thermal';
  modes: number;
  fixed: FaceRef[];
  loads: SimLoad[];
  /** Static study: uniform gravitational / acceleration body load. */
  gravity: SimGravity;
  /** Thermal study: fixed-temperature boundary conditions (°C). */
  tempBCs: SimTempBC[];
  /** Thermal study: convective heat-transfer boundary conditions (h in W/m²·K, T∞ in °C). */
  convBCs: SimConvBC[];
  /** Static study: animate the load ramping 0 → 100 % of its value. */
  ramp: boolean;
  /** PCG relative residual tolerance (0 = solver default). */
  tol: number;
  /** PCG max iterations (0 = automatic based on mesh size). */
  maxIter: number;
}

export interface SimResult {
  study: 'static' | 'modal' | 'thermal';
  out: FeaOutput | ThermalOutput;
  grid: FeaGrid;
  surface: Uint32Array;
  material: string;
  bodies: BodyMesh[];
  yieldMpa: number;
  /** Lowest factor of safety (yield / max von Mises); Infinity for thermal/modal. */
  fos: number;
  /** Snapshot of resolved material & setup used when this result was solved. */
  mat?: SimMaterial;
  gravity?: SimGravity;
  fixed?: FaceRef[];
  loads?: SimLoad[];
  tempBCs?: SimTempBC[];
  convBCs?: SimConvBC[];
}

export const isThermalOut = (o: FeaOutput | ThermalOutput): o is ThermalOutput => 'T' in o;

interface SimState extends SimSetup {
  open: boolean;
  pick: 'none' | 'fixed' | 'load' | 'temp' | 'conv';
  activeLoad: string | null;
  running: boolean;
  progress: { msg: string; frac: number } | null;
  result: SimResult | null;
  error: string;
  view: 'setup' | 'results';
  plot: SimPlot;
  /** Deformation scale (0 = automatic). */
  scale: number;
  /** Mode shown in a frequency study. */
  shownMode: number;
  animate: boolean;
  /** Load-ramp animation progress, 0–1 (static study only). */
  rampT: number;
  probe: { x: number; y: number; text: string } | null;
  activeTemp: string | null;
  activeConv: string | null;
  /** Post-processing controls. */
  showMinMax: boolean;
  clipAxis: 'off' | 'x' | 'y' | 'z';
  clipPos: number;
  clipFlip: boolean;
  isoClip: boolean;
  isoThresh: number;
  colormap: SimColormap;
  legendMin: number | null;
  legendMax: number | null;
  pinnedProbes: PinnedProbe[];
  set: (p: Partial<SimState>) => void;
}

const VALID_DIRS: ReadonlySet<string> = new Set(['-z', '+z', '-y', '+y', '-x', '+x']);

function load(): SimSetup {
  const d: SimSetup = {
    material: 'pla',
    customMat: { ...DEFAULT_CUSTOM_MATERIAL },
    res: 40,
    study: 'static',
    modes: 1,
    fixed: [],
    loads: [],
    gravity: { enabled: false, g: 9.81, dir: '-z' },
    tempBCs: [],
    convBCs: [],
    ramp: false,
    tol: 1e-7,
    maxIter: 0,
  };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<SimSetup> | null;
    if (s && typeof s === 'object') {
      const gRaw = s.gravity;
      const gravity: SimGravity = gRaw && typeof gRaw === 'object'
        ? {
            enabled: Boolean(gRaw.enabled),
            g: typeof gRaw.g === 'number' && Number.isFinite(gRaw.g) ? gRaw.g : d.gravity.g,
            dir: typeof gRaw.dir === 'string' && VALID_DIRS.has(gRaw.dir) ? (gRaw.dir as AxisDir) : d.gravity.dir,
          }
        : d.gravity;
      const cmRaw = s.customMat;
      const customMat: SimMaterial = cmRaw && typeof cmRaw === 'object'
        ? {
            ...DEFAULT_CUSTOM_MATERIAL,
            ...cmRaw,
            id: 'custom',
            name: typeof cmRaw.name === 'string' && cmRaw.name.trim() ? cmRaw.name : DEFAULT_CUSTOM_MATERIAL.name,
            E: typeof cmRaw.E === 'number' && Number.isFinite(cmRaw.E) ? cmRaw.E : DEFAULT_CUSTOM_MATERIAL.E,
            nu: typeof cmRaw.nu === 'number' && Number.isFinite(cmRaw.nu) ? cmRaw.nu : DEFAULT_CUSTOM_MATERIAL.nu,
            yield: typeof cmRaw.yield === 'number' && Number.isFinite(cmRaw.yield) ? cmRaw.yield : DEFAULT_CUSTOM_MATERIAL.yield,
            density: typeof cmRaw.density === 'number' && Number.isFinite(cmRaw.density) ? cmRaw.density : DEFAULT_CUSTOM_MATERIAL.density,
            k: typeof cmRaw.k === 'number' && Number.isFinite(cmRaw.k) ? cmRaw.k : DEFAULT_CUSTOM_MATERIAL.k,
          }
        : d.customMat;
      return {
        ...d,
        ...s,
        customMat,
        gravity,
        fixed: Array.isArray(s.fixed) ? s.fixed : [],
        loads: Array.isArray(s.loads) ? s.loads : [],
        tempBCs: Array.isArray(s.tempBCs) ? s.tempBCs : [],
        convBCs: Array.isArray(s.convBCs) ? s.convBCs : [],
        tol: typeof s.tol === 'number' && Number.isFinite(s.tol) && s.tol >= 0 ? s.tol : d.tol,
        maxIter: typeof s.maxIter === 'number' && Number.isFinite(s.maxIter) && s.maxIter >= 0 ? Math.round(s.maxIter) : d.maxIter,
      };
    }
  } catch { /* ignore */ }
  return d;
}

export const useSim = create<SimState>()((set) => ({
  ...load(),
  open: false,
  pick: 'none',
  activeLoad: null,
  running: false,
  progress: null,
  result: null,
  error: '',
  view: 'setup',
  plot: 'vm',
  scale: 0,
  shownMode: 0,
  animate: false,
  rampT: 1,
  probe: null,
  activeTemp: null,
  activeConv: null,
  showMinMax: true,
  clipAxis: 'off',
  clipPos: 50,
  clipFlip: false,
  isoClip: false,
  isoThresh: 25,
  colormap: 'rainbow',
  legendMin: null,
  legendMax: null,
  pinnedProbes: [],
  set: (p) => set(p),
}));

let lastSaved = '';
useSim.subscribe((s) => {
  const t = JSON.stringify({
    material: s.material,
    customMat: s.customMat,
    res: s.res,
    study: s.study,
    modes: s.modes,
    fixed: s.fixed,
    loads: s.loads,
    gravity: s.gravity,
    tempBCs: s.tempBCs,
    convBCs: s.convBCs,
    ramp: s.ramp,
    tol: s.tol,
    maxIter: s.maxIter,
  });
  if (t === lastSaved) return;
  lastSaved = t;
  try { localStorage.setItem(KEY, t); } catch { /* storage full */ }
});

let uid = 0;
export const sid = (p: string) => `${p}${Date.now().toString(36)}${(uid++).toString(36)}`;

export function addLoad(kind: SimLoad['kind']): SimLoad {
  const value = kind === 'force' ? 100 : kind === 'torque' ? 10 : 1;
  const L: SimLoad = { id: sid('L'), faces: [], kind, value, dir: kind === 'force' ? '-z' : 'normal' };
  useSim.setState((s) => ({ loads: [...s.loads, L], activeLoad: L.id, pick: 'load' }));
  return L;
}
export function updateLoad(id: string, p: Partial<SimLoad>) {
  useSim.setState((s) => ({ loads: s.loads.map((l) => (l.id === id ? { ...l, ...p } : l)) }));
}
export function removeLoad(id: string) {
  useSim.setState((s) => ({
    loads: s.loads.filter((l) => l.id !== id),
    activeLoad: s.activeLoad === id ? null : s.activeLoad,
    pick: s.activeLoad === id ? 'none' : s.pick,
  }));
}
export function updateGravity(p: Partial<SimGravity>) {
  useSim.setState((s) => ({ gravity: { ...s.gravity, ...p } }));
}
export function updateCustomMat(p: Partial<SimMaterial>) {
  useSim.setState((s) => ({ customMat: { ...s.customMat, ...p, id: 'custom' } }));
}
export function addTempBC(): SimTempBC {
  const T: SimTempBC = { id: sid('T'), faces: [], value: 20 };
  useSim.setState((s) => ({ tempBCs: [...s.tempBCs, T], activeTemp: T.id, pick: 'temp' }));
  return T;
}
export function updateTempBC(id: string, p: Partial<SimTempBC>) {
  useSim.setState((s) => ({ tempBCs: s.tempBCs.map((t) => (t.id === id ? { ...t, ...p } : t)) }));
}
export function removeTempBC(id: string) {
  useSim.setState((s) => ({
    tempBCs: s.tempBCs.filter((t) => t.id !== id),
    activeTemp: s.activeTemp === id ? null : s.activeTemp,
    pick: s.activeTemp === id ? 'none' : s.pick,
  }));
}
export function addConvBC(): SimConvBC {
  const C: SimConvBC = { id: sid('C'), faces: [], h: 10, tInf: 20 };
  useSim.setState((s) => ({ convBCs: [...s.convBCs, C], activeConv: C.id, pick: 'conv' }));
  return C;
}
export function updateConvBC(id: string, p: Partial<SimConvBC>) {
  useSim.setState((s) => ({ convBCs: s.convBCs.map((c) => (c.id === id ? { ...c, ...p } : c)) }));
}
export function removeConvBC(id: string) {
  useSim.setState((s) => ({
    convBCs: s.convBCs.filter((c) => c.id !== id),
    activeConv: s.activeConv === id ? null : s.activeConv,
    pick: s.activeConv === id ? 'none' : s.pick,
  }));
}
export function updateFixture(body: number, face: number, p: Partial<Pick<FaceRef, 'dof' | 'mode'>>) {
  useSim.setState((s) => ({
    fixed: s.fixed.map((f) => (f.body === body && f.face === face ? { ...f, ...p } : f)),
  }));
}
export function addPinnedProbe(node: number) {
  useSim.setState((s) => {
    if (s.pinnedProbes.some((p) => p.node === node)) return s;
    return { pinnedProbes: [...s.pinnedProbes, { id: sid('P'), node }] };
  });
}
export function removePinnedProbe(id: string) {
  useSim.setState((s) => ({ pinnedProbes: s.pinnedProbes.filter((p) => p.id !== id) }));
}
export function clearPinnedProbes() {
  useSim.setState({ pinnedProbes: [] });
}

const same = (a: FaceRef, b: FaceRef) => a.body === b.body && a.face === b.face;
/** Adds or removes a face from the fixtures, the active load, the active temperature BC, or the active convection BC. */
export function toggleFace(ref: FaceRef) {
  const s = useSim.getState();
  if (s.pick === 'fixed') {
    useSim.setState({
      fixed: s.fixed.some((f) => same(f, ref))
        ? s.fixed.filter((f) => !same(f, ref))
        : [...s.fixed, { body: ref.body, face: ref.face, dof: ref.dof ?? 7, mode: ref.mode ?? 'fixed' }],
    });
  } else if (s.pick === 'load' && s.activeLoad) {
    const L = s.loads.find((l) => l.id === s.activeLoad);
    if (L) updateLoad(L.id, { faces: L.faces.some((f) => same(f, ref)) ? L.faces.filter((f) => !same(f, ref)) : [...L.faces, ref] });
  } else if (s.pick === 'temp' && s.activeTemp) {
    const T = s.tempBCs.find((t) => t.id === s.activeTemp);
    if (T) updateTempBC(T.id, { faces: T.faces.some((f) => same(f, ref)) ? T.faces.filter((f) => !same(f, ref)) : [...T.faces, ref] });
  } else if (s.pick === 'conv' && s.activeConv) {
    const C = s.convBCs.find((c) => c.id === s.activeConv);
    if (C) updateConvBC(C.id, { faces: C.faces.some((f) => same(f, ref)) ? C.faces.filter((f) => !same(f, ref)) : [...C.faces, ref] });
  }
}

/** Elements the grid would have (for the resolution hint). */
export function estimateElements(bodies: BodyMesh[], res: number): number {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let vol = 0;
  for (const b of bodies) { vol += b.volume; for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, b.bbox[0][k]!); hi[k] = Math.max(hi[k]!, b.bbox[1][k]!); } }
  const d = [0, 1, 2].map((k) => Math.max(1e-6, hi[k]! - lo[k]!));
  const t = Math.max(...d) / res;
  return Math.round(vol / (t * t * t));
}

/** Mesh quality: worst aspect ratio of the voxel bricks (1 = cube). Uniform voxels keep this flat and low;
 * reported mainly so a very anisotropic resolution choice (e.g. a thin slab meshed too coarse in one axis) is visible. */
export function meshAspectRatio(grid: FeaGrid): number {
  const h = [...grid.h].sort((a, b) => a - b);
  return h[2]! / h[0]!;
}

/** Voxelises the part, applies supports and loads, and solves in the worker. */
export async function runSimulation(bodies: BodyMesh[]): Promise<SimResult> {
  const s = useSim.getState();
  const fail = (m: string) => { useSim.setState({ error: m }); return new Error(m); };
  if (!bodies.length) throw fail('Model a part first.');
  if (s.study === 'thermal') {
    const hasTemp = s.tempBCs.some((t) => t.faces.length);
    const hasConv = s.convBCs.some((c) => c.faces.length && c.h > 0);
    if (!hasTemp && !hasConv) throw fail('Add a fixed-temperature or convection boundary: pick at least one face.');
  } else {
    if (!s.fixed.length) throw fail('Add a fixed support: pick at least one face that is held.');
    if (!s.fixed.some((f) => f.mode === 'symmetry' || (f.dof ?? 7) !== 0)) throw fail('Enable at least one constrained axis (X, Y, or Z) on a fixture.');
    const hasSurfaceLoad = s.loads.some((l) => l.kind !== 'flux' && l.faces.length && l.value);
    const hasGravity = s.gravity.enabled && s.gravity.g !== 0;
    if (s.study === 'static' && !hasSurfaceLoad && !hasGravity) {
      throw fail('Add a load or enable gravity: pick loaded faces with a value, or turn on Gravity.');
    }
  }
  const mat = simMaterial(s.material, s.customMat);
  const tolOpt = s.tol > 0 ? s.tol : undefined;
  const maxIterOpt = s.maxIter > 0 ? s.maxIter : undefined;
  useSim.setState({ running: true, error: '', progress: { msg: 'Meshing (voxels)…', frac: 0 } });
  try {
    await new Promise((r) => setTimeout(r, 0));
    const grid = voxelize(bodies, s.res);
    if (s.study === 'thermal') {
      const fluxLoads = s.loads.filter((l) => l.kind === 'flux');
      const tb = thermalBoundary(bodies, grid, s.tempBCs, fluxLoads, s.convBCs);
      if (!tb.fixedT.some(Boolean) && !tb.convH.some((v) => v > 0)) {
        throw new Error('The temperature or convection faces do not touch the voxel mesh. Raise the resolution.');
      }
      const solidCopy = grid.solid.slice();
      const out = await runThermal(
        { grid: { ...grid, solid: solidCopy }, k: mat.k, fixedT: tb.fixedT, tValue: tb.tValue, flux: tb.flux, convH: tb.convH, convHTinf: tb.convHTinf, tol: tolOpt, maxIter: maxIterOpt },
        (msg, frac) => useSim.setState({ progress: { msg, frac } }),
      );
      const result: SimResult = {
        study: 'thermal', out, grid, surface: voxelSurface(grid, out.active), material: mat.id, bodies, yieldMpa: mat.yield, fos: Infinity,
        mat: { ...mat }, loads: fluxLoads.map((l) => ({ ...l, faces: [...l.faces] })),
        tempBCs: s.tempBCs.map((t) => ({ ...t, faces: [...t.faces] })),
        convBCs: s.convBCs.map((c) => ({ ...c, faces: [...c.faces] })),
      };
      useSim.setState({ result, running: false, progress: null, view: 'results', plot: 'temp', shownMode: 0, pinnedProbes: [], legendMin: null, legendMax: null });
      return result;
    }
    const structLoads = s.study === 'static' ? s.loads.filter((l) => l.kind !== 'flux') : [];
    const grav = s.study === 'static' ? s.gravity : undefined;
    const bc = boundaryConditions(bodies, grid, s.fixed, structLoads, grav, mat.density);
    if (!bc.fixed.some(Boolean)) throw new Error('The fixed faces do not touch the voxel mesh. Raise the resolution.');
    const solidCopy = grid.solid.slice();
    const out = await runFea(
      { grid: { ...grid, solid: solidCopy }, E: mat.E, nu: mat.nu, density: mat.density, fixed: bc.fixed, force: bc.force, mode: s.study, modes: s.modes, tol: tolOpt, maxIter: maxIterOpt },
      (msg, frac) => useSim.setState({ progress: { msg, frac } }),
    );
    const result: SimResult = {
      study: s.study, out, grid, surface: voxelSurface(grid, out.active), material: mat.id, bodies, yieldMpa: mat.yield,
      fos: out.maxVm > 0 ? mat.yield / out.maxVm : Infinity,
      mat: { ...mat },
      gravity: grav ? { ...grav } : undefined,
      fixed: s.fixed.map((f) => ({ ...f })),
      loads: structLoads.map((l) => ({ ...l, faces: [...l.faces] })),
    };
    useSim.setState({
      result, running: false, progress: null, view: 'results', plot: s.study === 'modal' ? 'mode' : 'vm',
      shownMode: 0, rampT: 1, pinnedProbes: [], legendMin: null, legendMax: null,
    });
    return result;
  } catch (e) {
    useSim.setState({ running: false, progress: null, error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

// ---------------------------------------------------------------- reports & CSV export
const fmtR = (v: number, d = 4) => (!Number.isFinite(v) ? '∞' : v.toPrecision(d));

function activeExtrema(arr: Float32Array | undefined, active: Uint8Array): [number, number] {
  if (!arr) return [0, 0];
  let min = Infinity, max = -Infinity;
  for (let q = 0; q < arr.length; q++) {
    if (!active[q]) continue;
    const x = arr[q]!;
    if (x < min) min = x;
    if (x > max) max = x;
  }
  return Number.isFinite(min) ? [min, max] : [0, 0];
}

function resolvedMat(r: SimResult): SimMaterial {
  return r.mat ?? simMaterial(r.material, useSim.getState().customMat);
}

/** A plain-text engineering report of the current result — the "exportable as text/PDF-lite" report panel. */
export function simReport(r: SimResult): string {
  const mat = resolvedMat(r);
  const lines: string[] = [];
  lines.push('MESH STUDIO — SIMULATION REPORT', '='.repeat(32), '');
  lines.push(`Study: ${r.study === 'static' ? 'Static linear structural' : r.study === 'modal' ? 'Modal / natural frequency' : 'Steady-state thermal conduction'}`);
  lines.push(`Material: ${mat.name}  (E=${mat.E} MPa, v=${mat.nu}, yield=${mat.yield} MPa, density=${mat.density} kg/m3, k=${mat.k} W/m-K)`);
  lines.push(`Mesh: ${r.grid.nx} x ${r.grid.ny} x ${r.grid.nz} voxel bricks, element size ${fmtR(r.grid.h[0], 3)} x ${fmtR(r.grid.h[1], 3)} x ${fmtR(r.grid.h[2], 3)} mm, aspect ratio ${fmtR(meshAspectRatio(r.grid), 3)}`);
  if (r.study === 'static') {
    if (r.gravity?.enabled) lines.push(`Gravity: ${r.gravity.g} m/s^2 along ${r.gravity.dir.toUpperCase()}`);
    for (const L of r.loads ?? []) {
      const unit = L.kind === 'force' ? 'N' : L.kind === 'pressure' ? 'MPa' : L.kind === 'torque' ? 'N*m' : 'W';
      lines.push(`Load (${L.kind}): ${L.value} ${unit}, dir=${L.dir}, ${L.faces.length} face(s)`);
    }
  } else if (r.study === 'thermal') {
    for (const T of r.tempBCs ?? []) lines.push(`Fixed temp: ${T.value} C on ${T.faces.length} face(s)`);
    for (const C of r.convBCs ?? []) lines.push(`Convection: h=${C.h} W/(m^2*K), T_inf=${C.tInf} C on ${C.faces.length} face(s)`);
    for (const L of r.loads ?? []) lines.push(`Heat power: ${L.value} W on ${L.faces.length} face(s)`);
  }
  lines.push('');
  if (r.study === 'static' && !isThermalOut(r.out)) {
    const o = r.out;
    const eqErr = Math.hypot(o.reaction[0] + o.applied[0], o.reaction[1] + o.applied[1], o.reaction[2] + o.applied[2]);
    const [, maxS1] = activeExtrema(o.s1, o.active);
    const [minS3] = activeExtrema(o.s3, o.active);
    const [, maxTau] = activeExtrema(o.tauMax, o.active);
    lines.push('RESULTS', '-'.repeat(7));
    lines.push(`Max von Mises stress : ${fmtR(o.maxVm)} MPa`);
    lines.push(`Max von Mises (elem) : ${fmtR(o.maxVmElem)} MPa`);
    if (o.s1) lines.push(`Max principal (s1)   : ${fmtR(maxS1)} MPa`);
    if (o.s3) lines.push(`Min principal (s3)   : ${fmtR(minS3)} MPa`);
    if (o.tauMax) lines.push(`Max shear (tauMax)   : ${fmtR(maxTau)} MPa`);
    lines.push(`Max displacement     : ${fmtR(o.maxDisp)} mm`);
    lines.push(`Factor of safety     : ${fmtR(r.fos, 3)}  (yield / max stress)`);
    lines.push(`Verdict              : ${r.fos >= 1 ? 'PASS — part stays below yield under this load' : 'FAIL — part exceeds yield under this load'}`);
    lines.push(`Support reaction |R| : ${fmtR(Math.hypot(...o.reaction))} N  (Rx=${fmtR(o.reaction[0], 3)}, Ry=${fmtR(o.reaction[1], 3)}, Rz=${fmtR(o.reaction[2], 3)} N)`);
    lines.push(`Applied force    |F| : ${fmtR(Math.hypot(...o.applied))} N  (Fx=${fmtR(o.applied[0], 3)}, Fy=${fmtR(o.applied[1], 3)}, Fz=${fmtR(o.applied[2], 3)} N)`);
    lines.push(`Equilibrium |R + F|  : ${fmtR(eqErr, 3)} N`);
    lines.push(`Elements solved      : ${o.elements} (${o.dofs} DOF), ${o.iterations} CG iterations, residual ${o.residual.toExponential(2)}, ${(o.ms / 1000).toFixed(2)} s`);
    lines.push(`Converged            : ${o.converged ? 'Yes' : 'NO'}`);
    if (!o.converged) lines.push(`WARNING: Solver did NOT converge within the iteration limit (final residual ${o.residual.toExponential(2)}). Results may be inaccurate.`);
    if (o.floating) lines.push(`Note: ${o.floating} elements were not connected to any support and excluded.`);
  } else if (r.study === 'modal' && !isThermalOut(r.out)) {
    const o = r.out;
    lines.push('RESULTS', '-'.repeat(7));
    (o.freqs ?? []).forEach((f, i) => lines.push(`Mode ${i + 1} natural frequency : ${fmtR(f)} Hz`));
    lines.push(`Elements solved : ${o.elements} (${o.dofs} DOF), ${o.iterations} CG iterations, residual ${o.residual.toExponential(2)}, ${(o.ms / 1000).toFixed(2)} s`);
    lines.push(`Converged       : ${o.converged ? 'Yes' : 'NO'}`);
    if (!o.converged) lines.push(`WARNING: Modal solver did NOT converge within the iteration limit (final residual ${o.residual.toExponential(2)}). Results may be inaccurate.`);
    if (o.floating) lines.push(`Note: ${o.floating} elements were not connected to any support and excluded.`);
  } else if (isThermalOut(r.out)) {
    const o = r.out;
    lines.push('RESULTS', '-'.repeat(7));
    lines.push(`Min temperature : ${fmtR(o.minT)} C`);
    lines.push(`Max temperature : ${fmtR(o.maxT)} C`);
    lines.push(`Heat flow through boundaries : ${fmtR(o.heatFlow)} W (net balance ${fmtR(o.reactionQ)} W)`);
    lines.push(`Elements solved : ${o.elements} (${o.dofs} DOF), ${o.iterations} CG iterations, residual ${o.residual.toExponential(2)}, ${(o.ms / 1000).toFixed(2)} s`);
    lines.push(`Converged       : ${o.converged ? 'Yes' : 'NO'}`);
    if (!o.converged) lines.push(`WARNING: Thermal solver did NOT converge within the iteration limit (final residual ${o.residual.toExponential(2)}). Results may be inaccurate.`);
    if (o.floating) lines.push(`Note: ${o.floating} elements were not connected to any temperature or convection boundary and excluded.`);
  }
  lines.push(
    '',
    isThermalOut(r.out)
      ? 'Steady-state linear heat conduction/convection, isotropic material, voxel-meshed geometry (stepped curved faces).'
      : 'Linear elastic, small deflection, isotropic material, voxel-meshed geometry (stepped curved faces).',
  );
  return lines.join('\n');
}

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Standalone formatted HTML engineering report ready to print or share. */
export function simReportHtml(r: SimResult): string {
  const mat = resolvedMat(r);
  const studyTitle = r.study === 'static' ? 'Static Linear Structural Analysis' : r.study === 'modal' ? 'Modal / Natural Frequency Analysis' : 'Steady-State Thermal Analysis';
  const now = new Date().toLocaleString();
  const row = (k: string, v: string) => `<tr><th>${escHtml(k)}</th><td class="num">${escHtml(v)}</td></tr>`;

  const bcRows: string[] = [];
  if (r.study !== 'thermal') {
    for (const f of r.fixed ?? []) {
      const mode = f.mode ?? (f.dof === undefined || f.dof === 7 ? 'fixed' : 'roller');
      const dof = f.dof ?? 7;
      const dofTxt = mode === 'fixed' ? 'XYZ' : mode === 'symmetry' ? 'Normal' : ['X', 'Y', 'Z'].filter((_, b) => dof & (1 << b)).join('') || 'None';
      bcRows.push(`<tr><td>Fixture (${escHtml(mode)})</td><td>Body ${f.body}, Face ${f.face}</td><td>Locked: ${escHtml(dofTxt)}</td></tr>`);
    }
    if (r.study === 'static') {
      if (r.gravity?.enabled) {
        bcRows.push(`<tr><td>Gravity</td><td>Entire body</td><td>${r.gravity.g} m/s² (${escHtml(r.gravity.dir.toUpperCase())})</td></tr>`);
      }
      for (const L of r.loads ?? []) {
        const unit = L.kind === 'force' ? 'N' : L.kind === 'pressure' ? 'MPa' : L.kind === 'torque' ? 'N·m' : 'W';
        bcRows.push(`<tr><td>${escHtml(L.kind[0]!.toUpperCase() + L.kind.slice(1))}</td><td>${L.faces.length} face(s)</td><td>${L.value} ${unit} (${escHtml(L.dir)})</td></tr>`);
      }
    }
  } else {
    for (const T of r.tempBCs ?? []) bcRows.push(`<tr><td>Fixed Temperature</td><td>${T.faces.length} face(s)</td><td>${T.value} °C</td></tr>`);
    for (const C of r.convBCs ?? []) bcRows.push(`<tr><td>Convection</td><td>${C.faces.length} face(s)</td><td>h = ${C.h} W/(m²·K), T∞ = ${C.tInf} °C</td></tr>`);
    for (const L of r.loads ?? []) bcRows.push(`<tr><td>Heat Power</td><td>${L.faces.length} face(s)</td><td>${L.value} W</td></tr>`);
  }

  let verdictHtml = '';
  let resultsHtml = '';
  if (r.study === 'static' && !isThermalOut(r.out)) {
    const o = r.out;
    const eqErr = Math.hypot(o.reaction[0] + o.applied[0], o.reaction[1] + o.applied[1], o.reaction[2] + o.applied[2]);
    const [, maxS1] = activeExtrema(o.s1, o.active);
    const [minS3] = activeExtrema(o.s3, o.active);
    const [, maxTau] = activeExtrema(o.tauMax, o.active);
    const pass = r.fos >= 1;
    verdictHtml = `<div class="banner ${pass ? 'pass' : 'fail'}"><strong>${pass ? 'PASS' : 'FAIL'}</strong> — Minimum Factor of Safety: ${escHtml(fmtR(r.fos, 3))} (${pass ? 'below material yield strength' : 'exceeds material yield strength'})</div>`;
    resultsHtml = `<table><tbody>
      ${row('Max von Mises stress (nodal)', `${fmtR(o.maxVm)} MPa`)}
      ${row('Max von Mises stress (element)', `${fmtR(o.maxVmElem)} MPa`)}
      ${o.s1 ? row('Max Principal stress (σ₁)', `${fmtR(maxS1)} MPa`) : ''}
      ${o.s3 ? row('Min Principal stress (σ₃)', `${fmtR(minS3)} MPa`) : ''}
      ${o.tauMax ? row('Max Shear stress (τmax)', `${fmtR(maxTau)} MPa`) : ''}
      ${row('Max Displacement |u|', `${fmtR(o.maxDisp)} mm`)}
      ${row('Minimum Factor of Safety', `${fmtR(r.fos, 3)} (Yield ${mat.yield} MPa)`)}
      ${row('Support Reaction |R|', `${fmtR(Math.hypot(...o.reaction))} N (${fmtR(o.reaction[0], 3)}, ${fmtR(o.reaction[1], 3)}, ${fmtR(o.reaction[2], 3)} N)`)}
      ${row('Applied Force |F|', `${fmtR(Math.hypot(...o.applied))} N (${fmtR(o.applied[0], 3)}, ${fmtR(o.applied[1], 3)}, ${fmtR(o.applied[2], 3)} N)`)}
      ${row('Equilibrium Residual |R + F|', `${fmtR(eqErr, 3)} N`)}
    </tbody></table>`;
  } else if (r.study === 'modal' && !isThermalOut(r.out)) {
    const o = r.out;
    resultsHtml = `<table><thead><tr><th>Mode</th><th class="num">Natural Frequency (Hz)</th><th class="num">Period (ms)</th></tr></thead><tbody>${
      (o.freqs ?? []).map((f, i) => `<tr><td>Mode ${i + 1}</td><td class="num">${escHtml(fmtR(f, 4))}</td><td class="num">${f > 0 ? escHtml(fmtR(1000 / f, 4)) : '∞'}</td></tr>`).join('')
    }</tbody></table>`;
  } else if (isThermalOut(r.out)) {
    const o = r.out;
    resultsHtml = `<table><tbody>
      ${row('Minimum Temperature', `${fmtR(o.minT)} °C`)}
      ${row('Maximum Temperature', `${fmtR(o.maxT)} °C`)}
      ${row('Temperature Span (ΔT)', `${fmtR(o.maxT - o.minT)} K`)}
      ${row('Boundary Heat Flow', `${fmtR(o.heatFlow)} W`)}
      ${row('Net Thermal Balance', `${fmtR(o.reactionQ)} W`)}
    </tbody></table>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Mesh Studio — ${escHtml(studyTitle)}</title>
<style>
  :root { --bg:#0f1117; --card:#171a24; --ink:#e8ebf2; --muted:#9aa3b8; --line:#2a3042; --accent:#5b8cff; --pass:#16a34a; --fail:#dc2626; }
  @media print { :root { --bg:#fff; --card:#fff; --ink:#111; --muted:#555; --line:#ccc; } body { padding:0; } }
  body { margin:0; padding:32px; background:var(--bg); color:var(--ink); font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
  .wrap { max-width:860px; margin:0 auto; }
  header { display:flex; justify-content:space-between; align-items:flex-end; border-bottom:2px solid var(--accent); padding-bottom:12px; margin-bottom:20px; }
  h1 { margin:0; font-size:20px; letter-spacing:0.3px; }
  .meta { color:var(--muted); font-size:12px; text-align:right; }
  h2 { margin:22px 0 8px; font-size:13px; text-transform:uppercase; letter-spacing:0.9px; color:var(--muted); }
  .grid { display:grid; grid-template-columns:1fr 1fr; gap:16px; }
  @media (max-width:700px) { .grid { grid-template-columns:1fr; } }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { padding:6px 8px; border-bottom:1px solid var(--line); text-align:left; }
  tr:last-child th, tr:last-child td { border-bottom:none; }
  th { color:var(--muted); font-weight:600; }
  .num { text-align:right; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; }
  .banner { border-radius:8px; padding:10px 14px; margin-bottom:16px; font-size:14px; }
  .banner.pass { background:rgba(22,163,74,0.16); border:1px solid var(--pass); }
  .banner.fail { background:rgba(220,38,38,0.16); border:1px solid var(--fail); }
  .warn { background:rgba(234,179,8,0.14); border:1px solid #ca8a04; border-radius:8px; padding:8px 12px; margin-top:12px; font-size:12.5px; }
  footer { margin-top:24px; color:var(--muted); font-size:12px; border-top:1px solid var(--line); padding-top:10px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Mesh Studio — Engineering Simulation Report</h1>
      <div style="color:var(--accent);font-weight:700;margin-top:2px;">${escHtml(studyTitle)}</div>
    </div>
    <div class="meta">Generated: ${escHtml(now)}<br />Solver: Voxel Hex8 FEA (PCG)</div>
  </header>
  ${verdictHtml}
  ${!r.out.converged ? `<div class="warn"><strong>Convergence Warning:</strong> Solver did not converge within ${r.out.iterations} iterations (residual ${r.out.residual.toExponential(2)}). Results may be inaccurate.</div>` : ''}
  <h2>Results Summary</h2>
  <div class="card">${resultsHtml}</div>
  <div class="grid">
    <div>
      <h2>Material Properties</h2>
      <div class="card">
        <table><tbody>
          ${row('Material', mat.name)}
          ${row("Young's Modulus (E)", `${mat.E} MPa`)}
          ${row("Poisson's Ratio (ν)", String(mat.nu))}
          ${row('Yield Strength', `${mat.yield} MPa`)}
          ${row('Density (ρ)', `${mat.density} kg/m³`)}
          ${row('Conductivity (k)', `${mat.k} W/(m·K)`)}
        </tbody></table>
        ${mat.note ? `<div class="warn">${escHtml(mat.note)}</div>` : ''}
      </div>
    </div>
    <div>
      <h2>Mesh &amp; Solver Statistics</h2>
      <div class="card">
        <table><tbody>
          ${row('Grid Dimensions', `${r.grid.nx} × ${r.grid.ny} × ${r.grid.nz}`)}
          ${row('Element Size', `${fmtR(r.grid.h[0], 3)} × ${fmtR(r.grid.h[1], 3)} × ${fmtR(r.grid.h[2], 3)} mm`)}
          ${row('Aspect Ratio', fmtR(meshAspectRatio(r.grid), 3))}
          ${row('Active Elements / DOFs', `${r.out.elements.toLocaleString()} / ${r.out.dofs.toLocaleString()}`)}
          ${row('CG Iterations / Time', `${r.out.iterations} (${(r.out.ms / 1000).toFixed(2)} s)`)}
          ${row('Final Residual / Converged', `${r.out.residual.toExponential(2)} (${r.out.converged ? 'Yes' : 'NO'})`)}
        </tbody></table>
      </div>
    </div>
  </div>
  <h2>Boundary Conditions &amp; Loads</h2>
  <div class="card">
    ${bcRows.length ? `<table><thead><tr><th>Type</th><th>Target</th><th>Parameters</th></tr></thead><tbody>${bcRows.join('')}</tbody></table>` : '<p style="margin:0;color:var(--muted);">No boundary conditions recorded.</p>'}
  </div>
  <footer>
    ${isThermalOut(r.out)
      ? 'Assumptions: Steady-state linear heat conduction &amp; lumped surface convection, isotropic homogeneous material, voxel-meshed geometry (stepped curved boundaries).'
      : 'Assumptions: Linear elastic, small deflection, isotropic homogeneous material, Wilson–Taylor incompatible-mode 8-node hexahedral voxel mesh (stepped curved boundaries).'}
  </footer>
</div>
</body>
</html>`;
}

/** Nodal results export as CSV (`x,y,z,ux,uy,uz,vm,s1,s3,fos` for static; `x,y,z,T` for thermal; `x,y,z,ux,uy,uz,amp` for modal). */
export function simCsv(r: SimResult): string {
  const { grid, out } = r;
  const NX = grid.nx + 1, NY = grid.ny + 1;
  const nn = out.active.length;
  const rows: string[] = [];
  if (isThermalOut(out)) {
    rows.push('x,y,z,T');
    for (let q = 0; q < nn; q++) {
      if (!out.active[q]) continue;
      const i = q % NX, j = Math.floor(q / NX) % NY, k = Math.floor(q / (NX * NY));
      const x = grid.origin[0] + i * grid.h[0];
      const y = grid.origin[1] + j * grid.h[1];
      const z = grid.origin[2] + k * grid.h[2];
      rows.push(`${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)},${out.T[q]!.toPrecision(6)}`);
    }
    return rows.join('\n');
  }
  if (r.study === 'modal') {
    rows.push('x,y,z,ux,uy,uz,amp');
    const u = out.u;
    for (let q = 0; q < nn; q++) {
      if (!out.active[q]) continue;
      const i = q % NX, j = Math.floor(q / NX) % NY, k = Math.floor(q / (NX * NY));
      const x = grid.origin[0] + i * grid.h[0];
      const y = grid.origin[1] + j * grid.h[1];
      const z = grid.origin[2] + k * grid.h[2];
      const ux = u[q * 3]!, uy = u[q * 3 + 1]!, uz = u[q * 3 + 2]!;
      rows.push(`${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)},${ux.toExponential(4)},${uy.toExponential(4)},${uz.toExponential(4)},${Math.hypot(ux, uy, uz).toExponential(4)}`);
    }
    return rows.join('\n');
  }
  rows.push('x,y,z,ux,uy,uz,vm,s1,s3,fos');
  const u = out.u;
  for (let q = 0; q < nn; q++) {
    if (!out.active[q]) continue;
    const i = q % NX, j = Math.floor(q / NX) % NY, k = Math.floor(q / (NX * NY));
    const x = grid.origin[0] + i * grid.h[0];
    const y = grid.origin[1] + j * grid.h[1];
    const z = grid.origin[2] + k * grid.h[2];
    const ux = u[q * 3]!, uy = u[q * 3 + 1]!, uz = u[q * 3 + 2]!;
    const vm = out.vm[q]!;
    const s1 = out.s1 ? out.s1[q]! : 0;
    const s3 = out.s3 ? out.s3[q]! : 0;
    const fos = vm > 1e-6 ? Math.min(100, r.yieldMpa / vm) : 100;
    rows.push(
      `${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)},${ux.toExponential(4)},${uy.toExponential(4)},${uz.toExponential(4)},${vm.toPrecision(6)},${s1.toPrecision(6)},${s3.toPrecision(6)},${fos.toPrecision(5)}`,
    );
  }
  return rows.join('\n');
}
