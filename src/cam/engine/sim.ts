// Material-removal simulation on a height-map stock (a "dexel" grid seen from above), plus collision checks:
// cutting on a rapid move, holder / shank hitting material, and gouging below the part surface.
import { cutterOf, profile, type Cutter, type DropMesh } from './dropcutter';
import { CylSim } from './rotarySim';
import { RAPID, type OpResult, type StockInfo, type Tool } from '../types';

export interface SimEvent { kind: 'rapid' | 'holder' | 'shank'; x: number; y: number; z: number; op: string }

export class StockSim {
  readonly nx: number;
  readonly ny: number;
  readonly x0: number;
  readonly y0: number;
  readonly res: number;
  readonly h: Float32Array;
  readonly init: Float32Array;
  /** Part top-surface height per cell (-Infinity = no part there). */
  model: Float32Array | null = null;
  readonly bottom: number;
  events: SimEvent[] = [];
  counts = { rapid: 0, holder: 0, shank: 0 };
  /** Bumps on every change (for the viewer). */
  version = 0;

  constructor(readonly stock: StockInfo, res: number) {
    const w = stock.max[0] - stock.min[0], d = stock.max[1] - stock.min[1];
    // cap the grid size (about 400k cells)
    const r = Math.max(res, Math.sqrt((w * d) / 400_000));
    this.res = r;
    this.nx = Math.max(2, Math.ceil(w / r));
    this.ny = Math.max(2, Math.ceil(d / r));
    this.x0 = stock.min[0] + r / 2;
    this.y0 = stock.min[1] + r / 2;
    this.bottom = stock.min[2];
    this.init = new Float32Array(this.nx * this.ny);
    for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++) {
      const x = this.x0 + i * r, y = this.y0 + j * r;
      const inside = stock.kind === 'box' || Math.hypot(x - stock.cx, y - stock.cy) <= stock.r;
      this.init[j * this.nx + i] = inside ? stock.max[2] : -Infinity;
    }
    this.h = this.init.slice();
  }

  reset() {
    this.h.set(this.init);
    this.events = [];
    this.counts = { rapid: 0, holder: 0, shank: 0 };
    this.version++;
  }

  /** Samples the part's top surface under every cell (gouge reference). */
  setModel(mesh: DropMesh) {
    const m = new Float32Array(this.nx * this.ny);
    for (let j = 0; j < this.ny; j++) for (let i = 0; i < this.nx; i++) m[j * this.nx + i] = mesh.surfaceZ(this.x0 + i * this.res, this.y0 + j * this.res);
    this.model = m;
  }

  cellArea() { return this.res * this.res; }

  removedVolume(): number {
    let v = 0;
    for (let k = 0; k < this.h.length; k++) if (this.init[k]! > -Infinity) v += this.init[k]! - Math.max(this.bottom, this.h[k]!);
    return v * this.cellArea();
  }

  /** Cells cut deeper than the part surface (tolerance mm) and the worst depth. */
  gouges(tol = 0.02): { cells: number; worst: number; at: [number, number] | null } {
    if (!this.model) return { cells: 0, worst: 0, at: null };
    let cells = 0, worst = 0, at: [number, number] | null = null;
    for (let k = 0; k < this.h.length; k++) {
      const mz = this.model[k]!;
      if (!(mz > -Infinity) || this.init[k] === -Infinity) continue;
      const g = mz - this.h[k]!;
      if (g > tol) { cells++; if (g > worst) { worst = g; at = [this.x0 + (k % this.nx) * this.res, this.y0 + Math.floor(k / this.nx) * this.res]; } }
    }
    return { cells, worst, at };
  }

  /** Stamps the cutter at one position; returns whether material was removed. */
  stamp(c: Cutter, tool: Tool, x: number, y: number, z: number, rapid: boolean, op: string, check: boolean): boolean {
    const R = c.R, res = this.res;
    const i0 = Math.max(0, Math.floor((x - R - this.x0) / res)), i1 = Math.min(this.nx - 1, Math.ceil((x + R - this.x0) / res));
    const j0 = Math.max(0, Math.floor((y - R - this.y0) / res)), j1 = Math.min(this.ny - 1, Math.ceil((y + R - this.y0) / res));
    let cut = false;
    const flute = z + Math.max(0.1, tool.fluteLength);
    let shank = false;
    for (let j = j0; j <= j1; j++) {
      const cy = this.y0 + j * res, dy = cy - y;
      for (let i = i0; i <= i1; i++) {
        const cx = this.x0 + i * res, dx = cx - x;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > R) continue;
        const k = j * this.nx + i;
        const hz = this.h[k]!;
        const tz = z + profile(c, d);
        if (tz < hz - 1e-4) {
          if (check && hz > flute + 0.05) shank = true;
          this.h[k] = tz;
          cut = true;
        }
      }
    }
    if (check) {
      if (rapid && cut) this.note('rapid', x, y, z, op);
      if (shank) this.note('shank', x, y, z, op);
      // holder: any material above the holder face inside its footprint
      const Rh = Math.max(R, tool.holderDiameter / 2), hz0 = z + Math.max(tool.stickout, tool.fluteLength);
      const step = Math.max(1, Math.round(Math.max(1, Rh / 12) / res));
      const a0 = Math.max(0, Math.floor((x - Rh - this.x0) / res)), a1 = Math.min(this.nx - 1, Math.ceil((x + Rh - this.x0) / res));
      const b0 = Math.max(0, Math.floor((y - Rh - this.y0) / res)), b1 = Math.min(this.ny - 1, Math.ceil((y + Rh - this.y0) / res));
      outer: for (let j = b0; j <= b1; j += step) for (let i = a0; i <= a1; i += step) {
        const cx = this.x0 + i * res, cy = this.y0 + j * res;
        if (Math.hypot(cx - x, cy - y) > Rh) continue;
        if (this.h[j * this.nx + i]! > hz0 + 0.05) { this.note('holder', x, y, z, op); break outer; }
      }
    }
    return cut;
  }

  private note(kind: SimEvent['kind'], x: number, y: number, z: number, op: string) {
    this.counts[kind]++;
    if (this.events.length < 200 && !this.events.some((e) => e.kind === kind && e.op === op && Math.hypot(e.x - x, e.y - y) < 2)) this.events.push({ kind, x, y, z, op });
  }

  /** Sweeps the cutter along a straight move (sampled at a fraction of a cell). */
  segment(c: Cutter, tool: Tool, ax: number, ay: number, az: number, bx: number, by: number, bz: number, rapid: boolean, op: string) {
    const L = Math.hypot(bx - ax, by - ay, bz - az);
    const n = Math.max(1, Math.ceil(L / (this.res * 0.5)));
    // collision checks are coarser (every ~1 mm) to stay fast
    const every = Math.max(1, Math.round(1 / (this.res * 0.5)));
    for (let s = 1; s <= n; s++) {
      const f = s / n;
      this.stamp(c, tool, ax + (bx - ax) * f, ay + (by - ay) * f, az + (bz - az) * f, rapid, op, s % every === 0 || s === n);
    }
    this.version++;
  }
}

/** A whole program as one timeline (for playback + progressive simulation). */
export interface Program {
  pts: Float32Array;
  kind: Uint8Array;
  /** Index into `ops` per point. */
  op: Uint16Array;
  /** Cumulative time (s) at each point. */
  t: Float64Array;
  ops: Array<{ id: string; tool: Tool; cutter: Cutter; start: number; end: number; skip: boolean; deg: number; wrapR: number }>;
  total: number;
}

export function buildProgram(entries: Array<{ id: string; tool: Tool; r: OpResult; skip?: boolean; deg?: number }>, rapidXY: number, rapidZ: number, maxFeed: number): Program {
  let n = 0;
  for (const e of entries) n += e.r.kind.length;
  const pts = new Float32Array(n * 3), kind = new Uint8Array(n), op = new Uint16Array(n), t = new Float64Array(n);
  const ops: Program['ops'] = [];
  let k = 0, time = 0;
  entries.forEach((e, oi) => {
    const start = k;
    const feed = Math.max(1, Math.min(e.tool.feed, maxFeed)), plunge = Math.max(1, Math.min(e.tool.plunge, maxFeed));
    for (let i = 0; i < e.r.kind.length; i++, k++) {
      pts[k * 3] = e.r.pts[i * 3]!; pts[k * 3 + 1] = e.r.pts[i * 3 + 1]!; pts[k * 3 + 2] = e.r.pts[i * 3 + 2]!;
      kind[k] = e.r.kind[i]!;
      op[k] = oi;
      if (k > 0 && i > 0) {
        const dx = pts[k * 3]! - pts[k * 3 - 3]!, dy = pts[k * 3 + 1]! - pts[k * 3 - 2]!, dz = pts[k * 3 + 2]! - pts[k * 3 - 1]!;
        time += kind[k] === RAPID ? Math.max(Math.hypot(dx, dy) / rapidXY, Math.abs(dz) / rapidZ) * 60 : (Math.hypot(dx, dy, dz) / (kind[k] === 2 ? plunge : feed)) * 60;
        time += e.r.dwell?.[i] ?? 0;
      }
      t[k] = time;
    }
    ops.push({ id: e.id, tool: e.tool, cutter: cutterOf(e.tool), start, end: k, skip: !!e.skip, deg: e.deg ?? 0, wrapR: e.r.wrapR ?? 0 });
  });
  return { pts, kind, op, t, ops, total: time };
}

/** Index of the last point reached at time `time`, and the interpolated tool position. */
export function positionAt(p: Program, time: number): { i: number; f: number; x: number; y: number; z: number } {
  const n = p.kind.length;
  if (!n) return { i: 0, f: 0, x: 0, y: 0, z: 0 };
  if (time <= 0) return { i: 0, f: 0, x: p.pts[0]!, y: p.pts[1]!, z: p.pts[2]! };
  let lo = 0, hi = n - 1;
  if (time >= p.t[hi]!) return { i: hi, f: 0, x: p.pts[hi * 3]!, y: p.pts[hi * 3 + 1]!, z: p.pts[hi * 3 + 2]! };
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p.t[m]! <= time) lo = m; else hi = m; }
  const dt = p.t[hi]! - p.t[lo]!;
  const f = dt > 0 ? (time - p.t[lo]!) / dt : 1;
  const l3 = lo * 3, h3 = hi * 3;
  return { i: lo, f, x: p.pts[l3]! + (p.pts[h3]! - p.pts[l3]!) * f, y: p.pts[l3 + 1]! + (p.pts[h3 + 1]! - p.pts[l3 + 1]!) * f, z: p.pts[l3 + 2]! + (p.pts[h3 + 2]! - p.pts[l3 + 2]!) * f };
}

/**
 * Advances the simulation from point `from` to time position (`i`, `f`); returns the new "done" index.
 * Segments of laser / knife operations do not remove stock.
 */
export function simulateTo(sim: StockSim | CylSim, p: Program, from: number, to: { i: number; f: number }): number {
  for (let k = Math.max(1, from + 1); k <= to.i; k++) seg(sim, p, k, 1);
  if (to.f > 0 && to.i + 1 < p.kind.length) seg(sim, p, to.i + 1, to.f);
  return Math.max(from, to.i);
}

function seg(sim: StockSim | CylSim, p: Program, k: number, f: number) {
  const oi = p.op[k]!;
  if (p.op[k - 1] !== oi) return; // the jump between operations is a tool change, not a move
  const o = p.ops[oi]!;
  if (o.skip || ['laser', 'plasma', 'knife'].includes(o.tool.type)) return;
  const a = (k - 1) * 3, b = k * 3;
  const bx = p.pts[a]! + (p.pts[b]! - p.pts[a]!) * f, by = p.pts[a + 1]! + (p.pts[b + 1]! - p.pts[a + 1]!) * f, bz = p.pts[a + 2]! + (p.pts[b + 2]! - p.pts[a + 2]!) * f;
  if (sim instanceof CylSim) { sim.segment(o.cutter, o.tool, p.pts[a]!, p.pts[a + 1]!, p.pts[a + 2]!, bx, by, bz, p.kind[k] === RAPID, o.id, o); return; }
  sim.segment(o.cutter, o.tool, p.pts[a]!, p.pts[a + 1]!, p.pts[a + 2]!, bx, by, bz, p.kind[k] === RAPID, o.id);
}
