// Toolpath generators for every CAM operation. Runs in the CAM worker: 2D regions use manifold-3d's
// CrossSection (Clipper2 offsets / booleans), 3D finishing uses the BVH drop-cutter.
// Strategy notes credit Kiri:Moto (GridSpace grid-apps, MIT) for the overall approach of building
// roughing / pocketing from Z-slices and clearing them with inward offsets; the code here is our own.
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import { fiveAxis } from './fiveAxis';
import { cutterOf, profile, profileTop, type Cutter, type DropMesh } from './dropcutter';
import { along, chainSegments, insideLoops, isoLines, nearestVertex, orderNearest, pathLength, pointInPoly, rotateLoop, signedArea, simplify, withBreaks, type P2 } from './geom2d';
import { bore, raster, thread } from './moreOps';
import { loadClear, outsideThread, pencil, rotaryFinish, tapping } from './advanced';
import { FEED, PLUNGE, RAPID, type DrillCycle, type Hole, type Op, type OpResult, type Setup, type StockInfo, type Tool } from '../types';

export interface Curve { pts: P2[]; closed: boolean }
const isCurves = (op: Op) => op.source === 'sketch' || op.source === 'text' || op.source === 'file';

export interface Ctx {
  M: ManifoldToplevel;
  part: Manifold | null;
  partError: string;
  mesh: DropMesh;
  stock: StockInfo;
  setup: Setup;
  holes: Hole[];
  /** Heights of upward flat faces (pocket floors / ledges). */
  flats: number[];
  curves: Curve[];
  /** Picture of a raster operation, one byte per dot. */
  pixels?: Uint8Array;
  /** The earlier tool of a rest operation. */
  rest?: Tool;
  /** Rotary: the part turned by an angle (degrees). */
  turned?: (deg: number) => DropMesh;
  track: <T extends { delete(): void }>(x: T) => T;
}

// ------------------------------------------------------------------ path building

export class PathBuilder {
  pts: number[] = [];
  kind: number[] = [];
  power: number[] = [];
  dwell: number[] = [];
  x = NaN; y = NaN; z = NaN;
  constructor(readonly safeZ: number, readonly retractZ: number) {}
  get started() { return this.pts.length > 0; }
  move(k: number, x: number, y: number, z: number, pw = 0) {
    if (this.started && Math.abs(x - this.x) < 1e-6 && Math.abs(y - this.y) < 1e-6 && Math.abs(z - this.z) < 1e-6) return;
    this.pts.push(x, y, z);
    this.kind.push(k);
    this.power.push(pw);
    this.dwell.push(0);
    this.x = x; this.y = y; this.z = z;
  }
  rapid(x: number, y: number, z: number) { this.move(RAPID, x, y, z); }
  feed(x: number, y: number, z: number, pw = 1) { this.move(z < this.z - 1e-6 && Math.abs(x - this.x) < 1e-6 && Math.abs(y - this.y) < 1e-6 ? PLUNGE : FEED, x, y, z, pw); }
  plunge(z: number) { this.move(PLUNGE, this.x, this.y, z); }
  pause(sec: number) { if (this.dwell.length) this.dwell[this.dwell.length - 1]! += sec; }
  up() { if (this.started && this.z < this.safeZ) this.rapid(this.x, this.y, this.safeZ); }
  /** Moves to (x, y) above the work and down to `entryZ` (rapid) — the caller then plunges or ramps. */
  approach(x: number, y: number, entryZ: number) {
    if (!this.started) this.rapid(x, y, this.safeZ);
    else { this.up(); this.rapid(x, y, this.safeZ); }
    this.rapid(x, y, Math.min(this.safeZ, entryZ));
  }
  /** Links to (x, y, z) staying down when the move is short and inside the cleared area, else retracts. */
  link(x: number, y: number, z: number, stayDown: boolean, entryZ: number) {
    if (this.started && stayDown && Math.abs(this.z - z) < 1e-6) { this.feed(x, y, z); return; }
    this.approach(x, y, entryZ);
    this.feed(x, y, z);
  }
  result(opId: string, extra: Partial<OpResult> = {}): OpResult {
    this.up();
    let feedLen = 0, rapidLen = 0;
    for (let i = 1; i < this.kind.length; i++) {
      const d = Math.hypot(this.pts[i * 3]! - this.pts[i * 3 - 3]!, this.pts[i * 3 + 1]! - this.pts[i * 3 - 2]!, this.pts[i * 3 + 2]! - this.pts[i * 3 - 1]!);
      if (this.kind[i] === RAPID) rapidLen += d; else feedLen += d;
    }
    const hasPower = this.power.some((p) => p > 0) && extra.power !== undefined;
    const hasDwell = this.dwell.some((d) => d > 0);
    return {
      opId, pts: Float32Array.from(this.pts), kind: Uint8Array.from(this.kind), warnings: [], feedLen, rapidLen, ms: 0, ...extra,
      power: hasPower ? Uint8Array.from(this.power) : undefined, ...(hasDwell ? { dwell: Float32Array.from(this.dwell) } : {}),
    } as OpResult;
  }
}

/** Cuts a closed loop at height z, starting at its first point (plunge or ramp from `fromZ`). */
export function cutLoop(pb: PathBuilder, loop: P2[], z: number, fromZ: number, op: Op, D: number, pw = 1) {
  const L = pathLength(loop, true);
  const ramp = op.entry === 'ramp' && fromZ > z + 1e-4 && L > D * 0.5;
  const p0 = loop[0]!;
  if (ramp) {
    const slope = Math.tan((Math.max(0.5, Math.min(45, op.rampAngle)) * Math.PI) / 180);
    let zc = fromZ;
    pb.move(PLUNGE, p0[0], p0[1], fromZ);
    // walk along the loop, descending, until z is reached
    let guard = 0;
    while (zc > z + 1e-6 && guard++ < 200) {
      for (let i = 1; i <= loop.length && zc > z + 1e-6; i++) {
        const a = loop[i - 1]!, b = loop[i % loop.length]!;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const nz = Math.max(z, zc - l * slope);
        if (nz <= z + 1e-9 && zc - l * slope < z) {
          const f = (zc - z) / (l * slope);
          pb.feed(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, z, pw);
          // finish this segment and the full loop at z from here
          const rest = [...loop.slice(i % loop.length), ...loop.slice(0, i % loop.length)];
          for (const q of rest) pb.feed(q[0], q[1], z, pw);
          pb.feed(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, z, pw);
          return;
        }
        zc = nz;
        pb.feed(b[0], b[1], zc, pw);
      }
    }
    for (const q of loop) pb.feed(q[0], q[1], z, pw);
    pb.feed(p0[0], p0[1], z, pw);
    return;
  }
  pb.feed(p0[0], p0[1], z, pw);
  for (let i = 1; i < loop.length; i++) pb.feed(loop[i]![0], loop[i]![1], z, pw);
  pb.feed(p0[0], p0[1], z, pw);
}

// ------------------------------------------------------------------ 2D region helpers

type Loop = { pts: P2[]; area: number };

export function loopsOf(cs: CrossSection): Loop[] {
  return cs.toPolygons().map((p) => {
    const pts = p.map((v) => [v[0], v[1]] as P2);
    return { pts, area: signedArea(pts) };
  }).filter((l) => l.pts.length >= 3 && Math.abs(l.area) > 1e-6);
}

export function csOf(ctx: Ctx, loops: P2[][], rule: 'EvenOdd' | 'Positive' | 'NonZero' = 'EvenOdd'): CrossSection {
  return ctx.track(new ctx.M.CrossSection(loops.filter((l) => l.length >= 3), rule));
}

export const off = (ctx: Ctx, cs: CrossSection, d: number, join: 'Round' | 'Miter' | 'Square' = 'Round') => ctx.track(cs.offset(d, join, 2, Math.max(64, Math.round(Math.abs(d) * 12))));

function stockOutline(ctx: Ctx, grow = 0): CrossSection {
  const s = ctx.stock;
  if (s.kind === 'cylinder') {
    const n = 96;
    const pts: P2[] = [];
    for (let i = 0; i < n; i++) pts.push([s.cx + (s.r + grow) * Math.cos((i / n) * 2 * Math.PI), s.cy + (s.r + grow) * Math.sin((i / n) * 2 * Math.PI)]);
    return csOf(ctx, [pts]);
  }
  return csOf(ctx, [[[s.min[0] - grow, s.min[1] - grow], [s.max[0] + grow, s.min[1] - grow], [s.max[0] + grow, s.max[1] + grow], [s.min[0] - grow, s.max[1] + grow]]]);
}

function needPart(ctx: Ctx): Manifold {
  if (!ctx.part) throw new Error(ctx.partError || 'This operation needs a watertight part.');
  return ctx.part;
}

/** Shadow of everything of the part above height z. */
export function shadowAbove(ctx: Ctx, z: number): CrossSection {
  const part = needPart(ctx);
  const top = ctx.track(part.trimByPlane([0, 0, 1], z));
  return ctx.track(top.project());
}
const sliceAt = (ctx: Ctx, z: number) => ctx.track(needPart(ctx).slice(z));

/** Closed curves (sketch / text) as a region, open ones kept aside. */
function curveRegion(ctx: Ctx): CrossSection {
  const closed = ctx.curves.filter((c) => c.closed && c.pts.length >= 3).map((c) => c.pts);
  return csOf(ctx, closed, 'EvenOdd');
}

/** Material region an op works around (silhouette, section or curves). */
function sourceRegion(ctx: Ctx, op: Op, defaultZ: number): CrossSection {
  if (isCurves(op)) return curveRegion(ctx);
  if (op.source === 'section') return sliceAt(ctx, op.sectionZ ?? defaultZ);
  return ctx.track(needPart(ctx).project());
}

/** Z levels from top (exclusive) down to bottom (inclusive), every stepdown, plus extra heights (floors). */
export function levels(top: number, bottom: number, step: number, extra: number[] = []): number[] {
  const out: number[] = [];
  if (bottom >= top - 1e-6) return [bottom];
  const n = Math.max(1, Math.ceil((top - bottom) / Math.max(0.01, step) - 1e-6));
  for (let i = 1; i <= n; i++) out.push(Math.max(bottom, top - i * step));
  for (const e of extra) if (e < top - 1e-4 && e > bottom + 1e-4) out.push(e);
  out.sort((a, b) => b - a);
  return out.filter((z, i) => i === 0 || Math.abs(z - out[i - 1]!) > 1e-4);
}

/** Orients a loop so the material is on the right (climb with an M3 spindle) or left (conventional). */
export function orient(pts: P2[], materialInside: boolean, op: Op): P2[] {
  const ccw = signedArea(pts) > 0;
  // material inside + climb → CW ; material outside + climb → CCW
  const wantCcw = materialInside ? op.direction !== 'climb' : op.direction === 'climb';
  return ccw === wantCcw ? pts : [...pts].reverse();
}

// ------------------------------------------------------------------ clearing (offset / zigzag)

interface Ring { pts: P2[]; k: number; hole: boolean }

function offsetRings(ctx: Ctx, region: CrossSection, step: number): Ring[] {
  const rings: Ring[] = [];
  let cur = region;
  for (let k = 0; k < 2000; k++) {
    const ls = loopsOf(cur);
    if (!ls.length) break;
    for (const l of ls) rings.push({ pts: simplify(l.pts, 0.002, true), k, hole: l.area < 0 });
    cur = off(ctx, cur, -step);
  }
  return rings;
}

/** Scan-line segments of a region at the given angle and spacing. */
function zigzagSegments(loops: P2[][], angleDeg: number, step: number): Array<[P2, P2]> {
  const a = (angleDeg * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const rot = (p: P2): P2 => [p[0] * ca + p[1] * sa, -p[0] * sa + p[1] * ca];
  const unrot = (p: P2): P2 => [p[0] * ca - p[1] * sa, p[0] * sa + p[1] * ca];
  const rl = loops.map((l) => l.map(rot));
  let y0 = Infinity, y1 = -Infinity;
  for (const l of rl) for (const p of l) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  const out: Array<[P2, P2]> = [];
  if (!Number.isFinite(y0)) return out;
  const n = Math.max(1, Math.ceil((y1 - y0) / step));
  const sp = (y1 - y0) / n;
  for (let i = 0; i <= n; i++) {
    const y = Math.min(y1 - 1e-4, Math.max(y0 + 1e-4, y0 + i * sp));
    const xs: number[] = [];
    for (const l of rl) for (let j = 0; j < l.length; j++) {
      const p = l[j]!, q = l[(j + 1) % l.length]!;
      if ((p[1] > y) !== (q[1] > y)) xs.push(p[0] + ((y - p[1]) * (q[0] - p[0])) / (q[1] - p[1]));
    }
    xs.sort((u, v) => u - v);
    const row: Array<[P2, P2]> = [];
    for (let j = 0; j + 1 < xs.length; j += 2) if (xs[j + 1]! - xs[j]! > 1e-3) row.push([unrot([xs[j]!, y]), unrot([xs[j + 1]!, y])]);
    if (i % 2) row.reverse().forEach((s) => out.push([s[1], s[0]]));
    else out.push(...row);
  }
  return out;
}

function midInside(a: P2, b: P2, loops: P2[][]) {
  for (const f of [0.25, 0.5, 0.75]) if (!insideLoops(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, loops)) return false;
  return true;
}

/**
 * Clears a region at height z. `open` regions touch the stock edge (cut from the outside in);
 * closed ones (pockets) start in the middle and spiral out.
 */
function clearRegion(ctx: Ctx, pb: PathBuilder, region: CrossSection, z: number, fromZ: number, op: Op, tool: Tool) {
  const D = tool.diameter, step = Math.max(0.05, Math.min(D * 0.95, op.stepover));
  const comps = region.decompose().map((c) => ctx.track(c));
  const st = ctx.stock;
  const inAir = (p: P2) => (st.kind === 'cylinder' ? Math.hypot(p[0] - st.cx, p[1] - st.cy) > st.r + 1e-3 : p[0] < st.min[0] - 1e-3 || p[0] > st.max[0] + 1e-3 || p[1] < st.min[1] - 1e-3 || p[1] > st.max[1] + 1e-3);
  const ordered = orderNearest(comps.map((c) => ({ c, b: c.bounds() })), (x) => [(x.b.min[0] + x.b.max[0]) / 2, (x.b.min[1] + x.b.max[1]) / 2] as P2, Number.isFinite(pb.x) ? pb.x : st.min[0], Number.isFinite(pb.y) ? pb.y : st.min[1]);
  for (const { c } of ordered) {
    const base = loopsOf(c);
    const baseLoops = base.map((l) => l.pts);
    const outer = base.find((l) => l.area > 0);
    const open = !!outer && outer.pts.some(inAir);
    if (op.strategy === 'zigzag') {
      const segs = zigzagSegments(baseLoops, op.angle, step);
      let first = true;
      const items = orderNearest(segs, (s) => s[0], Number.isFinite(pb.x) ? pb.x : 0, Number.isFinite(pb.y) ? pb.y : 0, (s) => s[1]);
      for (const s of items) {
        const near = !first && Math.hypot(s[0][0] - pb.x, s[0][1] - pb.y) <= step * 2.2 && midInside([pb.x, pb.y], s[0], baseLoops);
        if (first || !near) {
          pb.approach(s[0][0], s[0][1], fromZ + 0.5);
          pb.feed(s[0][0], s[0][1], z);
        } else pb.feed(s[0][0], s[0][1], z);
        pb.feed(s[1][0], s[1][1], z);
        first = false;
      }
      // clean-up pass around the boundary
      for (const l of base) {
        const pts = orient(l.pts, l.area < 0, op);
        const s0 = nearestVertex(pts, pb.x, pb.y);
        const loop = rotateLoop(pts, s0);
        pb.link(loop[0]![0], loop[0]![1], z, Math.hypot(loop[0]![0] - pb.x, loop[0]![1] - pb.y) <= step * 2.2 && midInside([pb.x, pb.y], loop[0]!, baseLoops), fromZ + 0.5);
        cutLoop(pb, loop, z, z, op, D);
      }
      continue;
    }
    const rings = offsetRings(ctx, c, step);
    const maxK = rings.reduce((m, r) => Math.max(m, r.k), 0);
    let seq: Ring[];
    if (open) seq = [...rings.filter((r) => !r.hole).sort((a, b) => a.k - b.k), ...rings.filter((r) => r.hole).sort((a, b) => b.k - a.k)];
    else seq = [...rings].sort((a, b) => b.k - a.k || (a.hole ? 1 : 0) - (b.hole ? 1 : 0));
    let first = true;
    // nearest-first within the same k
    const groups = new Map<string, Ring[]>();
    for (const r of seq) { const key = `${r.hole ? 'h' : 'o'}${r.k}`; const g = groups.get(key); if (g) g.push(r); else groups.set(key, [r]); }
    for (const g of groups.values()) {
      const ord = orderNearest(g, (r) => r.pts[nearestVertex(r.pts, Number.isFinite(pb.x) ? pb.x : 0, Number.isFinite(pb.y) ? pb.y : 0)]!, Number.isFinite(pb.x) ? pb.x : 0, Number.isFinite(pb.y) ? pb.y : 0);
      for (const r of ord) {
        const pts = orient(r.pts, r.hole, op);
        const loop = rotateLoop(pts, nearestVertex(pts, Number.isFinite(pb.x) ? pb.x : pts[0]![0], Number.isFinite(pb.y) ? pb.y : pts[0]![1]));
        const p0 = loop[0]!;
        const close = !first && Math.hypot(p0[0] - pb.x, p0[1] - pb.y) <= step * 1.6 && Math.abs(pb.z - z) < 1e-6 && midInside([pb.x, pb.y], p0, baseLoops);
        if (close) { pb.feed(p0[0], p0[1], z); cutLoop(pb, loop, z, z, op, D); }
        else {
          const entry = fromZ;
          pb.approach(p0[0], p0[1], Math.min(pb.retractZ, entry + 0.5));
          if (entry > z) pb.move(PLUNGE, p0[0], p0[1], entry);
          cutLoop(pb, loop, z, entry, open || r.k !== maxK ? { ...op, entry: 'plunge' } : op, D);
        }
        first = false;
      }
    }
  }
}

// ------------------------------------------------------------------ operations

function opBounds(ctx: Ctx) {
  return { top: ctx.mesh.max[2], bot: ctx.mesh.min[2], stockTop: ctx.stock.max[2], stockBot: ctx.stock.min[2] };
}

function facing(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder) {
  const { top, stockTop } = opBounds(ctx);
  const R = tool.diameter / 2;
  const bottom = (op.bottomZ ?? top) + op.leaveAxial;
  const startTop = op.topZ ?? stockTop;
  const zs = levels(startTop, bottom, Math.max(0.05, op.stepdown));
  const region = stockOutline(ctx, R * 0.95);
  const loops = loopsOf(region).map((l) => l.pts);
  for (const z of zs) {
    const segs = zigzagSegments(loops, op.angle, Math.max(0.1, Math.min(tool.diameter * 0.95, op.stepover)));
    let first = true;
    for (const s of segs) {
      if (first) { pb.approach(s[0][0], s[0][1], pb.retractZ); pb.feed(s[0][0], s[0][1], z); first = false; }
      else pb.feed(s[0][0], s[0][1], z);
      pb.feed(s[1][0], s[1][1], z);
    }
    pb.up();
  }
}

function contour(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const { bot, stockTop } = opBounds(ctx);
  const R = tool.diameter / 2;
  const floor = op.bottomZ ?? bot;
  const bottom = floor - op.extraDepth + op.leaveAxial;
  const top = op.topZ ?? stockTop;
  const curves = isCurves(op);
  const src = sourceRegion(ctx, op, (floor + (op.topZ ?? ctx.mesh.max[2])) / 2 + 1e-3);
  const d = R + op.leaveRadial;
  let paths: Loop[];
  if (op.side === 'outside') paths = loopsOf(off(ctx, src, d)).filter((l) => l.area > 0);
  else if (curves) paths = loopsOf(off(ctx, src, -d));
  else paths = loopsOf(off(ctx, src, d)).filter((l) => l.area < 0);
  if (!paths.length) { warnings.push(op.side === 'inside' ? 'No inside contour fits this tool.' : 'Nothing to contour.'); return; }
  const zs = levels(top, bottom, Math.max(0.05, op.stepdown));
  const tabTop = floor + op.tabs.height;
  const ordered = orderNearest(paths, (l) => l.pts[0]!, ctx.stock.min[0], ctx.stock.min[1]);
  for (const l of ordered) {
    const materialInside = curves && op.side === 'inside' ? l.area < 0 : l.area > 0;
    let loop = orient(simplify(l.pts, 0.001, true), materialInside, op);
    // start in the middle of the longest straight edge so the lead arcs stay clear of corners
    {
      let bi = 0, bl = -1;
      for (let i = 0; i < loop.length; i++) { const a = loop[i]!, b = loop[(i + 1) % loop.length]!; const l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > bl) { bl = l; bi = i; } }
      const a = loop[bi]!, b = loop[(bi + 1) % loop.length]!;
      loop = [[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], ...loop.slice(bi + 1), ...loop.slice(0, bi + 1)];
    }
    const L = pathLength(loop, true);
    // tabs: evenly spaced, gap on the tool path = tab width + tool diameter
    const tabs: Array<[number, number]> = [];
    if (op.tabs.count > 0 && op.side === 'outside') {
      const w = op.tabs.width + tool.diameter;
      for (let i = 0; i < op.tabs.count; i++) { const c = ((i + 0.5) / op.tabs.count) * L; tabs.push([c - w / 2, c + w / 2]); }
    }
    const pts = tabs.length ? withBreaks(loop, tabs.flat()) : [...loop.map((p, i) => ({ p, s: i === 0 ? 0 : NaN })), { p: loop[0]!, s: L }];
    const inTab = (s: number) => tabs.some(([a, b]) => s > a + 1e-6 && s < b - 1e-6);
    // lead-in / out: tangent quarter arcs on the free side
    const lr = op.side === 'inside' ? Math.min(op.leadRadius, R * 0.9) : op.leadRadius;
    const t0 = along(loop, 0).t;
    const ccw = signedArea(loop) > 0;
    const outN: P2 = ccw ? [t0[1], -t0[0]] : [-t0[1], t0[0]];
    const freeSign = materialInside ? 1 : -1;
    const n: P2 = [outN[0] * freeSign, outN[1] * freeSign];
    const p0 = loop[0]!;
    const leadIn: P2[] = [], leadOut: P2[] = [];
    if (lr > 1e-3) {
      const C: P2 = [p0[0] + n[0] * lr, p0[1] + n[1] * lr];
      for (let i = 0; i <= 8; i++) { const f = (i / 8) * (Math.PI / 2); leadIn.push([C[0] - n[0] * lr * Math.sin(f) - t0[0] * lr * Math.cos(f), C[1] - n[1] * lr * Math.sin(f) - t0[1] * lr * Math.cos(f)]); }
      for (let i = 8; i >= 0; i--) { const f = (i / 8) * (Math.PI / 2); leadOut.push([C[0] - n[0] * lr * Math.sin(f) + t0[0] * lr * Math.cos(f), C[1] - n[1] * lr * Math.sin(f) + t0[1] * lr * Math.cos(f)]); }
    }
    let prevZ = top;
    for (const z of zs) {
      const start = leadIn[0] ?? p0;
      pb.approach(start[0], start[1], Math.min(pb.retractZ, prevZ + 0.5));
      pb.feed(start[0], start[1], z);
      for (const q of leadIn) pb.feed(q[0], q[1], z);
      for (const { p, s } of pts) {
        const zz = Number.isFinite(s) && inTab(s) && z < tabTop ? tabTop : z;
        if (Number.isFinite(s) && tabs.length) {
          // vertical step at tab boundaries
          const onEdge = tabs.some(([a, b]) => Math.abs(s - a) < 1e-6 || Math.abs(s - b) < 1e-6);
          if (onEdge && z < tabTop) {
            const entering = tabs.some(([a]) => Math.abs(s - a) < 1e-6);
            pb.feed(p[0], p[1], entering ? z : tabTop);
            pb.feed(p[0], p[1], entering ? tabTop : z);
            continue;
          }
        }
        pb.feed(p[0], p[1], zz);
      }
      for (const q of leadOut) pb.feed(q[0], q[1], z);
      prevZ = z;
    }
    pb.up();
  }
}

function pocket(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const { top: mTop, bot, stockTop } = opBounds(ctx);
  const R = tool.diameter / 2;
  const curves = isCurves(op);
  const top = op.topZ ?? (curves ? mTop : stockTop);
  const bottom = op.bottomZ ?? (curves ? mTop - op.depth : bot);
  const zs = levels(top, bottom + op.leaveAxial, Math.max(0.05, op.stepdown), curves ? [] : ctx.flats.map((f) => f + op.leaveAxial));
  let prev = top;
  let any = false;
  const areas: Array<CrossSection | null> = zs.map((z) => {
    let region: CrossSection;
    if (curves) region = off(ctx, curveRegion(ctx), -(R + op.leaveRadial));
    else {
      const zm = z - op.leaveAxial + 1e-3;
      const sec = sliceAt(ctx, zm);
      const holes = loopsOf(sec).filter((l) => l.area < 0).map((l) => l.pts);
      if (!holes.length) return null;
      const holeRegion = csOf(ctx, holes.map((h) => [...h].reverse()), 'Positive');
      const keep = off(ctx, shadowAbove(ctx, zm), R + op.leaveRadial);
      region = ctx.track(holeRegion.subtract(keep));
      region = restOf(ctx, op, tool, region, ctx.track(holeRegion.subtract(shadowAbove(ctx, zm))));
    }
    return region.isEmpty() ? null : region;
  });
  zs.forEach((z, i) => {
    let region: CrossSection | null = areas[i] ?? null;
    // stock above the part: the opening below is cut through it, layer by layer
    if (!region && z > mTop - 1e-4) region = areas.find((a, k) => k > i && a) ?? null;
    if (!region) return;
    any = true;
    if (op.strategy === 'load') loadClear(ctx, pb, region, off(ctx, region, R + 1), z, prev, op, tool, warnings);
    else clearRegion(ctx, pb, region, z, prev, op, tool);
    // only material that was really removed may be crossed with a fast move
    prev = z;
  });
  if (!any) warnings.push('No pocket found that this tool fits into.');
}

/** Rest machining: the part of `region` (tool centres) where an earlier, larger tool left material. `free` = space without part. */
function restOf(ctx: Ctx, op: Op, tool: Tool, region: CrossSection, free: CrossSection): CrossSection {
  const big = ctx.rest;
  if (!op.restTool || !big || big.diameter <= tool.diameter) return region;
  const R = big.diameter / 2 + op.leaveRadial;
  // what the big tool cleared, as if it went everywhere it fits
  const done = off(ctx, off(ctx, free, -R), R + 0.02);
  const left = ctx.track(off(ctx, free, -op.leaveRadial).subtract(done));
  return ctx.track(region.intersect(off(ctx, left, tool.diameter / 2)));
}

function adaptive(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const { bot, stockTop } = opBounds(ctx);
  const R = tool.diameter / 2;
  const top = op.topZ ?? stockTop;
  const bottom = (op.bottomZ ?? bot) + op.leaveAxial;
  const zs = levels(top, bottom, Math.max(0.05, op.stepdown), ctx.flats.map((f) => f + op.leaveAxial));
  const load = op.strategy === 'load';
  const stockArea = stockOutline(ctx, load ? R + 1 : R * 0.95);
  let prev = top;
  for (const z of zs) {
    const keep = off(ctx, shadowAbove(ctx, z - op.leaveAxial + 1e-3), R + op.leaveRadial);
    const region = restOf(ctx, op, tool, ctx.track(stockArea.subtract(keep)), ctx.track(stockArea.subtract(shadowAbove(ctx, z - op.leaveAxial + 1e-3))));
    if (region.isEmpty()) continue;
    if (load) {
      const stock = stockOutline(ctx), shadow = shadowAbove(ctx, z - op.leaveAxial + 1e-3), big = ctx.rest;
      // after a larger tool only what it left is still material
      const free = ctx.track(stockOutline(ctx, big ? big.diameter + R : 0).subtract(shadow));
      const left = op.restTool && big && big.diameter > tool.diameter ? ctx.track(off(ctx, free, -op.leaveRadial).subtract(off(ctx, off(ctx, free, -(big.diameter / 2 + op.leaveRadial)), big.diameter / 2 + op.leaveRadial + 0.02))) : stock;
      loadClear(ctx, pb, region, ctx.track(left.intersect(stock)), z, prev, op, tool, warnings);
    } else clearRegion(ctx, pb, region, z, prev, { ...op, entry: op.entry }, tool);
    prev = z;
  }
  if (!pb.started) warnings.push('Nothing to rough at these depths.');
}

/** Drop-cutter height grid (shared by parallel / waterline). */
function heightGrid(ctx: Ctx, c: Cutter, x0: number, y0: number, nx: number, ny: number, res: number, floor: number) {
  const H = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const z = ctx.mesh.drop(c, x0 + i * res, y0 + j * res, floor - 1);
    H[j * nx + i] = Number.isFinite(z) ? z : floor - 1;
  }
  return H;
}

function parallel(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const c = cutterOf(tool);
  const { bot } = opBounds(ctx);
  const floor = op.bottomZ ?? bot;
  const m = ctx.mesh;
  const pad = c.R + 0.5;
  const box = op.boundary === 'stock'
    ? { x0: ctx.stock.min[0], y0: ctx.stock.min[1], x1: ctx.stock.max[0], y1: ctx.stock.max[1] }
    : { x0: m.min[0] - pad, y0: m.min[1] - pad, x1: m.max[0] + pad, y1: m.max[1] + pad };
  const loops: P2[][] = [[[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]]];
  const lines = zigzagSegments(loops, op.angle, Math.max(0.02, op.stepover));
  const ds = Math.max(0.02, op.sampleStep);
  const z0 = op.leaveAxial;
  const dropAt = (x: number, y: number) => {
    const z = m.drop(c, x, y, floor - 1e-6);
    if (!Number.isFinite(z) || z <= floor + 1e-6) return op.boundary === 'stock' ? floor + z0 : NaN;
    return z + z0;
  };
  let lastEnd: P2 | null = null;
  for (const [a, b] of lines) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(L / ds));
    let run: Array<[number, number, number]> = [];
    const flush = () => {
      if (run.length < 2) { run = []; return; }
      const simp = simplify3(run, 0.002);
      const s = simp[0]!;
      const near = lastEnd && Math.hypot(s[0] - lastEnd[0], s[1] - lastEnd[1]) <= op.stepover * 2.5;
      if (near && pb.started && pb.z < pb.safeZ) {
        // link along the surface (dropped) instead of retracting
        const k = Math.max(1, Math.ceil(Math.hypot(s[0] - pb.x, s[1] - pb.y) / ds));
        let okLink = true;
        const lk: Array<[number, number, number]> = [];
        for (let i = 1; i < k; i++) {
          const x = pb.x + ((s[0] - pb.x) * i) / k, y = pb.y + ((s[1] - pb.y) * i) / k;
          const z = dropAt(x, y);
          if (!Number.isFinite(z)) { okLink = false; break; }
          lk.push([x, y, z]);
        }
        if (okLink) { for (const p of lk) pb.feed(p[0], p[1], p[2]); pb.feed(s[0], s[1], s[2]); }
        else { pb.approach(s[0], s[1], pb.retractZ); pb.feed(s[0], s[1], s[2]); }
      } else { pb.approach(s[0], s[1], pb.retractZ); pb.feed(s[0], s[1], s[2]); }
      for (const p of simp.slice(1)) pb.feed(p[0], p[1], p[2]);
      const e = simp[simp.length - 1]!;
      lastEnd = [e[0], e[1]];
      run = [];
    };
    for (let i = 0; i <= n; i++) {
      const x = a[0] + ((b[0] - a[0]) * i) / n, y = a[1] + ((b[1] - a[1]) * i) / n;
      const z = dropAt(x, y);
      if (Number.isFinite(z)) run.push([x, y, z]);
      else flush();
    }
    flush();
  }
  if (!pb.started) warnings.push('The tool never touches the model inside the boundary.');
}

function simplify3(pts: Array<[number, number, number]>, tol: number) {
  if (pts.length < 3) return pts;
  const out = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1]!, b = pts[i]!, c = pts[i + 1]!;
    const ab = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const L = Math.hypot(ab[0]!, ab[1]!, ab[2]!);
    const ap = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const cx = ap[1]! * ab[2]! - ap[2]! * ab[1]!, cy = ap[2]! * ab[0]! - ap[0]! * ab[2]!, cz = ap[0]! * ab[1]! - ap[1]! * ab[0]!;
    const d = L < 1e-12 ? 0 : Math.hypot(cx, cy, cz) / L;
    if (d > tol) out.push(b);
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

function waterline(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const c = cutterOf(tool);
  const m = ctx.mesh;
  const { top: mTop, bot } = opBounds(ctx);
  const floor = op.bottomZ ?? bot;
  const res = Math.max(0.05, op.sampleStep);
  const pad = c.R + 3 * res;
  const x0 = m.min[0] - pad, y0 = m.min[1] - pad;
  const nx = Math.ceil((m.max[0] - m.min[0] + 2 * pad) / res) + 1, ny = Math.ceil((m.max[1] - m.min[1] + 2 * pad) / res) + 1;
  if (nx * ny > 4_000_000) throw new Error('Waterline grid too fine for this part — raise the sample step.');
  const H = heightGrid(ctx, c, x0, y0, nx, ny, res, floor);
  const at = (x: number, y: number) => {
    const fi = (x - x0) / res, fj = (y - y0) / res;
    const i = Math.max(0, Math.min(nx - 2, Math.floor(fi))), j = Math.max(0, Math.min(ny - 2, Math.floor(fj)));
    const u = fi - i, v = fj - j;
    return H[j * nx + i]! * (1 - u) * (1 - v) + H[j * nx + i + 1]! * u * (1 - v) + H[(j + 1) * nx + i]! * (1 - u) * v + H[(j + 1) * nx + i + 1]! * u * v;
  };
  const top = Math.min(op.topZ ?? mTop, mTop);
  const zs = levels(top, floor + 1e-3, Math.max(0.05, op.stepdown)).map((z) => z + op.leaveAxial);
  for (const z of zs) {
    const lv = z - op.leaveAxial;
    // crossing points refined by bisection on the exact drop-cutter height (the grid only finds the cell)
    const refine = (ax: number, ay: number, bx: number, by: number): P2 => {
      const h = (f: number) => { const v = m.drop(c, ax + (bx - ax) * f, ay + (by - ay) * f, floor - 1); return Number.isFinite(v) ? v : floor - 1; };
      let lo = 0, hi = 1;
      const aBlocked = h(0) >= lv;
      for (let k = 0; k < 22; k++) { const mid = (lo + hi) / 2; if ((h(mid) >= lv) === aBlocked) lo = mid; else hi = mid; }
      // keep the point on the free side
      const f = aBlocked ? hi : lo;
      return [ax + (bx - ax) * f, ay + (by - ay) * f];
    };
    const lines = isoLines(H, nx, ny, x0, y0, res, lv, refine).filter((l) => l.closed && l.pts.length > 3);
    const ordered = orderNearest(lines, (l) => l.pts[0]!, Number.isFinite(pb.x) ? pb.x : x0, Number.isFinite(pb.y) ? pb.y : y0);
    for (const l of ordered) {
      let pts = simplify(l.pts, 0.002, true);
      // material on the right for climb: probe the left side of the first segment
      const a = pts[0]!, b = pts[1]!;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const lx = (a[0] + b[0]) / 2 - ((b[1] - a[1]) / L) * res * 0.7, ly = (a[1] + b[1]) / 2 + ((b[0] - a[0]) / L) * res * 0.7;
      const blockedLeft = at(lx, ly) >= z - op.leaveAxial;
      if (blockedLeft === (op.direction === 'climb')) pts = [...pts].reverse();
      pts = rotateLoop(pts, nearestVertex(pts, Number.isFinite(pb.x) ? pb.x : pts[0]![0], Number.isFinite(pb.y) ? pb.y : pts[0]![1]));
      pb.approach(pts[0]![0], pts[0]![1], pb.retractZ);
      cutLoop(pb, pts, z, z, { ...op, entry: 'plunge' }, tool.diameter);
    }
  }
  if (!pb.started) warnings.push('No waterline contours at these heights.');
}

function drilling(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]): DrillCycle[] {
  const auto = op.dMin <= 0 && op.dMax <= 0;
  const tol = Math.max(0.05, tool.diameter * 0.02);
  const holes = ctx.holes.filter((h) => (auto ? Math.abs(h.d - tool.diameter) <= tol : h.d >= op.dMin - 1e-6 && h.d <= op.dMax + 1e-6));
  if (!holes.length) { warnings.push(auto ? `No Ø${tool.diameter} holes found (${ctx.holes.length} holes of other sizes).` : 'No holes in that diameter range.'); return []; }
  if (holes.some((h) => h.d < tool.diameter - tol)) warnings.push('Some selected holes are smaller than the tool.');
  const tip = tool.type === 'drill' ? tool.diameter / 2 / Math.tan(((tool.angle || 118) / 2) * (Math.PI / 180)) : 0;
  const cycles: DrillCycle[] = [];
  const ordered = orderNearest(holes, (h) => [h.x, h.y], ctx.stock.min[0], ctx.stock.min[1]);
  for (const h of ordered) {
    // without a given top the stock above the hole is still there
    const top = op.topZ ?? Math.max(h.top, ctx.stock.max[2]);
    const rz = top + ctx.setup.retract;
    const zf = op.bottomZ ?? (h.through ? h.bottom - op.breakthrough - tip : h.bottom + op.leaveAxial);
    const peck = op.cycle === 'peck' || op.cycle === 'chipbreak' ? Math.max(0.1, op.peck) : 0;
    cycles.push({ x: h.x, y: h.y, r: rz, z: zf, peck, dwell: op.cycle === 'dwell' ? op.dwell : 0, kind: op.cycle });
    pb.approach(h.x, h.y, rz);
    if (!peck) { pb.feed(h.x, h.y, zf); if (op.cycle === 'dwell') pb.pause(op.dwell); }
    else {
      let depth = Math.min(rz, top);
      let first = true;
      for (let guard = 0; depth > zf + 1e-6 && guard < 1000; guard++) {
        const nd = Math.max(zf, depth - peck);
        if (!first) pb.rapid(h.x, h.y, depth + 0.5);
        pb.feed(h.x, h.y, nd);
        depth = nd;
        first = false;
        if (depth <= zf + 1e-6) break;
        pb.rapid(h.x, h.y, op.cycle === 'peck' ? rz : depth + 0.5);
      }
    }
    pb.rapid(h.x, h.y, rz);
    pb.up();
  }
  return cycles;
}

function engrave(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const surf = op.topZ ?? ctx.mesh.max[2];
  const zs = levels(surf, surf - Math.max(0.01, op.depth), Math.max(0.05, op.stepdown));
  const curves = ctx.curves.filter((c) => c.pts.length >= 2);
  if (!curves.length) { warnings.push(op.source === 'text' ? 'Type some text to engrave.' : 'Pick a sketch with curves to engrave.'); return; }
  const c = cutterOf(tool);
  if (c.kind === 'cone' && op.depth > profileTop(c)) warnings.push(`Depth ${op.depth} mm is deeper than the V-bit's cutting height (${profileTop(c).toFixed(2)} mm).`);
  const ordered = orderNearest(curves, (cv) => cv.pts[0]!, ctx.stock.min[0], ctx.stock.min[1], (cv) => (cv.closed ? cv.pts[0]! : cv.pts[cv.pts.length - 1]!));
  for (const cv of ordered) {
    let prev = surf;
    for (const z of zs) {
      // the first pass starts above the stock unless the top was given
      pb.approach(cv.pts[0]![0], cv.pts[0]![1], prev === surf && op.topZ === null ? pb.retractZ : Math.min(pb.retractZ, prev + 0.5));
      pb.feed(cv.pts[0]![0], cv.pts[0]![1], z);
      for (const p of cv.pts.slice(1)) pb.feed(p[0], p[1], z);
      if (cv.closed) pb.feed(cv.pts[0]![0], cv.pts[0]![1], z);
      prev = z;
    }
    pb.up();
  }
  if (op.topZ === null && ctx.stock.max[2] - surf > 0.05 && !ctx.setup.rotary.on) warnings.push(`There is ${(ctx.stock.max[2] - surf).toFixed(2)} mm of stock above the surface. Face it off first, or the lines get wide.`);
  // engraved width at the surface, for the user
  if (c.kind === 'cone') warnings.push(`Line width at the surface ≈ ${(2 * (c.rt + Math.min(op.depth, profileTop(c)) * c.tanA)).toFixed(2)} mm.`);
}

function chamfer(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const c = cutterOf(tool);
  if (c.kind !== 'cone') { warnings.push('Chamfering needs a chamfer mill or a V-bit.'); return; }
  const edgeZ = op.topZ ?? ctx.mesh.max[2];
  const o = c.rt + op.tipOffset * c.tanA;
  const z = edgeZ - op.width - op.tipOffset;
  if (op.width + op.tipOffset > profileTop(c) + 1e-6) warnings.push('The chamfer is larger than the tool can cut.');
  const src = isCurves(op) ? curveRegion(ctx) : sliceAt(ctx, edgeZ - 0.01);
  const loops = loopsOf(off(ctx, src, o));
  if (!loops.length) { warnings.push('No edges at that height.'); return; }
  const ordered = orderNearest(loops, (l) => l.pts[0]!, ctx.stock.min[0], ctx.stock.min[1]);
  for (const l of ordered) {
    let pts = orient(simplify(l.pts, 0.001, true), l.area > 0, op);
    pts = rotateLoop(pts, nearestVertex(pts, Number.isFinite(pb.x) ? pb.x : 0, Number.isFinite(pb.y) ? pb.y : 0));
    pb.approach(pts[0]![0], pts[0]![1], pb.retractZ);
    cutLoop(pb, pts, z, z, { ...op, entry: 'plunge' }, tool.diameter);
    pb.up();
  }
}

/** Drag-knife swivel compensation: the blade trails the swivel axis by `k`; arcs around the tip at corners. */
export function knifePath(pts: P2[], closed: boolean, k: number, minAngle = 8): P2[] {
  const n = pts.length;
  if (n < 2 || k <= 0) return closed ? [...pts, pts[0]!] : pts;
  const seq = closed ? [...pts, pts[0]!] : pts;
  const dir = (a: P2, b: P2): P2 => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  const out: P2[] = [];
  const segs = seq.length - 1;
  for (let i = 0; i < segs; i++) {
    const a = seq[i]!, b = seq[i + 1]!, d = dir(a, b);
    if (i === 0) out.push([a[0] + d[0] * k, a[1] + d[1] * k]);
    out.push([b[0] + d[0] * k, b[1] + d[1] * k]);
    const nextB = i + 1 < segs ? seq[i + 2]! : closed ? seq[1]! : null;
    if (nextB) {
      const d2 = dir(b, nextB);
      let a0 = Math.atan2(d[1], d[0]), a1 = Math.atan2(d2[1], d2[0]);
      let da = a1 - a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      if (Math.abs(da) * (180 / Math.PI) > minAngle) {
        const steps = Math.max(2, Math.ceil(Math.abs(da) / (Math.PI / 12)));
        for (let s = 1; s <= steps; s++) { const t = a0 + (da * s) / steps; out.push([b[0] + Math.cos(t) * k, b[1] + Math.sin(t) * k]); }
      }
      a0 = a1;
    }
  }
  return out;
}

function cut2d(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]): OpResult['loops'] {
  const mode = op.mode;
  const kerf = Math.max(0, op.kerf);
  let loops: Array<{ pts: P2[]; closed: boolean; inner: boolean }> = [];
  if (isCurves(op)) {
    const reg = curveRegion(ctx);
    const comp = mode === 'knife' || kerf <= 0 ? reg : off(ctx, reg, kerf / 2, 'Miter');
    loops = loopsOf(comp).map((l) => ({ pts: l.pts, closed: true, inner: l.area < 0 }));
    for (const c of ctx.curves) if (!c.closed) loops.push({ pts: c.pts, closed: false, inner: true });
  } else {
    const src = sourceRegion(ctx, op, ctx.mesh.min[2] + Math.min(0.1, (ctx.mesh.max[2] - ctx.mesh.min[2]) / 2));
    const comp = mode === 'knife' || kerf <= 0 ? src : off(ctx, src, kerf / 2, 'Miter');
    loops = loopsOf(comp).map((l) => ({ pts: l.pts, closed: true, inner: l.area < 0 }));
  }
  if (!loops.length) { warnings.push('Nothing to cut — no closed outlines from this source.'); return []; }
  // cut order: inner features (holes) first, then outlines; nearest-neighbour within each group
  const sx = ctx.stock.min[0], sy = ctx.stock.min[1];
  const inner = orderNearest(loops.filter((l) => l.inner), (l) => l.pts[0]!, sx, sy);
  const last = inner.length ? inner[inner.length - 1]!.pts[0]! : ([sx, sy] as P2);
  const outer = orderNearest(loops.filter((l) => !l.inner), (l) => l.pts[0]!, last[0], last[1]);
  const ordered = [...inner, ...outer];
  const surf = op.topZ ?? ctx.mesh.max[2];
  const passes = Math.max(1, Math.round(op.passes));
  const pw = Math.max(1, Math.min(100, Math.round(op.power)));
  for (const l of ordered) {
    // direction: holes CCW... keep the source orientation but start near the previous end
    let pts = l.closed ? rotateLoop(l.pts, nearestVertex(l.pts, Number.isFinite(pb.x) ? pb.x : sx, Number.isFinite(pb.y) ? pb.y : sy)) : l.pts;
    if (mode === 'knife') pts = knifePath(pts, l.closed, Math.max(0, tool.kerf));
    else if (l.closed) pts = [...pts, pts[0]!];
    // plasma lead-in from the scrap side
    let lead: P2 | null = null;
    if (op.leadIn > 0 && l.closed && pts.length > 2) {
      const a = pts[0]!, b = pts[1]!;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const t: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      const ccw = signedArea(l.pts) > 0;
      const outN: P2 = ccw ? [t[1], -t[0]] : [-t[1], t[0]];
      const s = l.inner ? -1 : 1;
      lead = [a[0] + outN[0] * op.leadIn * s, a[1] + outN[1] * op.leadIn * s];
    }
    for (let p = 0; p < passes; p++) {
      const z = surf + op.cutZ - p * op.zStep;
      const s0 = lead ?? pts[0]!;
      pb.approach(s0[0], s0[1], mode === 'knife' ? surf + 1 : Math.max(z, pb.retractZ));
      if (mode === 'knife') pb.feed(s0[0], s0[1], z, 0);
      else pb.move(RAPID, s0[0], s0[1], z);
      if (mode !== 'knife' && op.pierceDelay > 0) pb.pause(op.pierceDelay);
      if (lead) pb.feed(pts[0]![0], pts[0]![1], z, pw);
      for (const q of pts.slice(1)) pb.feed(q[0], q[1], z, pw);
      if (mode === 'knife') pb.up();
      else pb.rapid(pb.x, pb.y, z);
    }
  }
  return ordered.map((l) => ({ pts: l.pts.flat(), closed: l.closed, inner: l.inner }));
}

/** Runs one operation. */
export function runOp(ctx: Ctx, op: Op, tool: Tool): OpResult {
  const t0 = performance.now();
  const stockTop = ctx.stock.max[2];
  const high = op.type === 'rotary' ? ctx.stock.origin[2] + swing(ctx.stock, ctx.setup) : stockTop;
  const pb = new PathBuilder(high + ctx.setup.clearance, high + ctx.setup.retract);
  const warnings: string[] = [];
  let cycles: DrillCycle[] | undefined;
  let loops: OpResult['loops'];
  let wrapR = 0;
  if (op.type === 'multiaxis') { const r = fiveAxis(ctx, op, tool, warnings); r.ms = performance.now() - t0; return r; }
  if (tool.type === 'tap' && op.type !== 'tap') throw new Error('A tap can only be used for tapping.');
  if (op.type === 'rotary' && !['flat', 'ball', 'bull'].includes(tool.type)) throw new Error('Rotary work needs a flat, ball or bull nose end mill.');
  const rotary = !['laser', 'plasma', 'knife'].includes(tool.type);
  const beamOp = op.type === 'cut2d' || op.type === 'raster';
  if (op.type === 'raster' && tool.type !== 'laser') throw new Error('Pictures need a laser tool.');
  if (op.type === 'cut2d' && rotary) warnings.push('Laser / plasma / knife cutting usually uses a laser, plasma or knife tool.');
  if (!beamOp && !rotary) throw new Error(`${tool.name} cannot do ${op.name} — pick a milling tool.`);
  switch (op.type) {
    case 'face': facing(ctx, op, tool, pb); break;
    case 'contour': contour(ctx, op, tool, pb, warnings); break;
    case 'pocket': pocket(ctx, op, tool, pb, warnings); break;
    case 'adaptive': adaptive(ctx, op, tool, pb, warnings); break;
    case 'parallel': parallel(ctx, op, tool, pb, warnings); break;
    case 'waterline': waterline(ctx, op, tool, pb, warnings); break;
    case 'drill': cycles = drilling(ctx, op, tool, pb, warnings); break;
    case 'engrave': engrave(ctx, op, tool, pb, warnings); break;
    case 'chamfer': chamfer(ctx, op, tool, pb, warnings); break;
    case 'cut2d': loops = cut2d(ctx, op, tool, pb, warnings); break;
    case 'bore': bore(ctx, op, tool, pb, warnings); break;
    case 'thread': if (op.threadSide === 'outside') outsideThread(ctx, op, tool, pb, warnings); else thread(ctx, op, tool, pb, warnings); break;
    case 'pencil': pencil(ctx, op, tool, pb, warnings); break;
    case 'tap': cycles = tapping(ctx, op, tool, pb, warnings); break;
    case 'rotary': wrapR = rotaryFinish(ctx, op, tool, pb, warnings); break;
    case 'raster': raster(ctx, op, pb, warnings); break;
  }
  const r = pb.result(op.id, { cycles, loops, ...(beamOp ? { power: new Uint8Array(0) } : {}) });
  if (beamOp && op.mode !== 'knife') {
    // the beam is on exactly for cutting moves
    r.power = Uint8Array.from(pb.power.map((p, i) => (pb.kind[i] === RAPID ? 0 : p)));
  }
  r.warnings = warnings;
  if (wrapR) r.wrapR = wrapR;
  r.ms = performance.now() - t0;
  // flute length check (depth of cut deeper than the cutting length)
  if (rotary && op.type !== 'drill' && op.type !== 'tap' && op.type !== 'rotary') {
    let minZ = Infinity;
    for (let i = 2; i < r.pts.length; i += 3) minZ = Math.min(minZ, r.pts[i]!);
    if (Number.isFinite(minZ) && stockTop - minZ > tool.fluteLength + 1e-6) r.warnings.push(`Cuts ${(stockTop - minZ).toFixed(1)} mm deep — longer than the ${tool.fluteLength} mm flutes.`);
  }
  return r;
}

// ------------------------------------------------------------------ setup helpers

export function stockInfo(setup: Setup, min: [number, number, number], max: [number, number, number]): StockInfo {
  const s = setup.stock;
  const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
  let r = 0;
  let smin: [number, number, number], smax: [number, number, number];
  if (setup.rotary?.on && s.kind === 'cylinder') {
    // a bar along the rotary axis: a square around it is the same at every angle
    const cz = (min[2] + max[2]) / 2;
    r = s.diameter > 0 ? s.diameter / 2 : Math.hypot(max[1] - min[1], max[2] - min[2]) / 2 + s.offXY;
    const a: [number, number, number] = [min[0] - s.offXY, cy - r, cz - r], b: [number, number, number] = [max[0] + s.offXY, cy + r, cz + r];
    return { kind: 'box', min: a, max: b, cx, cy, r, origin: [setup.rotary.five ? cx : setup.origin.startsWith('corner') ? a[0] : setup.origin === 'model' ? 0 : cx, cy, cz] };
  }
  if (s.kind === 'cylinder') {
    r = s.diameter > 0 ? s.diameter / 2 : Math.hypot(max[0] - min[0], max[1] - min[1]) / 2 + s.offXY;
    smin = [cx - r, cy - r, min[2] - s.offBottom];
    smax = [cx + r, cy + r, max[2] + s.offTop];
  } else {
    smin = [min[0] - s.offXY, min[1] - s.offXY, min[2] - s.offBottom];
    smax = [max[0] + s.offXY, max[1] + s.offXY, max[2] + s.offTop];
  }
  const o = setup.origin;
  const origin: [number, number, number] =
    o === 'model' ? [0, 0, 0] :
    o === 'center-top' ? [cx, cy, smax[2]] :
    o === 'center-bottom' ? [cx, cy, smin[2]] :
    o === 'corner-bottom' ? [smin[0], smin[1], smin[2]] : [smin[0], smin[1], smax[2]];
  // with a rotary axis, Y0 Z0 is the middle of rotation
  if (setup.rotary?.on) { origin[0] = setup.rotary.five ? cx : o.startsWith('corner') ? smin[0] : o === 'model' ? 0 : cx; origin[1] = cy; origin[2] = (min[2] + max[2]) / 2; }
  return { kind: s.kind, min: smin, max: smax, cx, cy, r, origin };
}

/** Turns points about the rotary axis (along X through y, z). Positive = right-handed about +X. */
export function turnPoints(p: Float32Array, deg: number, y: number, z: number): Float32Array {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const out = p.slice();
  for (let i = 0; i < p.length; i += 3) { const Y = p[i + 1]! - y, Z = p[i + 2]! - z; out[i + 1] = y + Y * c - Z * s; out[i + 2] = z + Y * s + Z * c; }
  return out;
}
/** Turntable first (about Z through x, y), then the A axis that carries it. */
export function tiltPoints(p: Float32Array, degA: number, degC: number, o: [number, number, number]): Float32Array {
  if (Math.abs(degC) < 1e-9) return turnPoints(p, degA, o[1], o[2]);
  const a = (degC * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const out = p.slice();
  for (let i = 0; i < p.length; i += 3) { const X = p[i]! - o[0], Y = p[i + 1]! - o[1]; out[i] = o[0] + X * c - Y * s; out[i + 1] = o[1] + X * s + Y * c; }
  return turnPoints(out, degA, o[1], o[2]);
}

/** The stock as it stands when the part is turned (a box around it). */
export function turnedStock(st: StockInfo, setup: Setup, deg: number, degC = 0): StockInfo {
  if ((setup.stock.kind === 'cylinder' && Math.abs(degC % 360) < 1e-9) || (Math.abs(deg % 360) < 1e-9 && Math.abs(degC % 360) < 1e-9)) return st;
  const pts: number[] = [];
  for (const x of [st.min[0], st.max[0]]) for (const y of [st.min[1], st.max[1]]) for (const z of [st.min[2], st.max[2]]) pts.push(x, y, z);
  const t = tiltPoints(Float32Array.from(pts), deg, degC, st.origin);
  const ax = (k: number) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => t[i * 3 + k]!);
  const xs = ax(0), ys = ax(1), zs = ax(2);
  return { ...st, kind: 'box', min: [Math.min(...xs), Math.min(...ys), Math.min(...zs)], max: [Math.max(...xs), Math.max(...ys), Math.max(...zs)] };
}
/** Farthest the stock reaches from the rotary axis (or, with five axes, from the point both axes cross). */
export const swing = (st: StockInfo, setup: Setup) => {
  if (setup.rotary?.five) return Math.max(...[st.min[0], st.max[0]].flatMap((x) => [st.min[1], st.max[1]].flatMap((y) => [st.min[2], st.max[2]].map((z) => Math.hypot(x - st.origin[0], y - st.origin[1], z - st.origin[2])))));
  return setup.stock.kind === 'cylinder' ? st.r : Math.max(...[st.min[1], st.max[1]].flatMap((y) => [st.min[2], st.max[2]].map((z) => Math.hypot(y - st.origin[1], z - st.origin[2]))));
};

/** Upward-facing flat faces (pocket floors, ledges) — heights. */
export function flatHeights(pos: Float32Array): number[] {
  const hs = new Set<number>();
  for (let i = 0; i < pos.length; i += 9) {
    const ax = pos[i + 3]! - pos[i]!, ay = pos[i + 4]! - pos[i + 1]!, az = pos[i + 5]! - pos[i + 2]!;
    const bx = pos[i + 6]! - pos[i]!, by = pos[i + 7]! - pos[i + 1]!, bz = pos[i + 8]! - pos[i + 2]!;
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz);
    if (l > 1e-12 && nz / l > 0.9999) hs.add(Math.round(((pos[i + 2]! + pos[i + 5]! + pos[i + 8]!) / 3) * 1e4) / 1e4);
  }
  return [...hs].sort((a, b) => b - a);
}

/** Vertical cylindrical holes from Z slices: circular inner loops tracked through the part height. */
export function detectHoles(part: Manifold, track: Ctx['track'], zmin: number, zmax: number, pins = false): Hole[] {
  const H = zmax - zmin;
  if (H <= 0) return [];
  const n = Math.min(160, Math.max(24, Math.ceil(H / 0.5)));
  type C = { x: number; y: number; r: number };
  const circlesAt = (z: number): C[] => {
    const cs = track(part.slice(z));
    const out: C[] = [];
    for (const l of loopsOf(cs)) {
      if ((pins ? l.area <= 0 : l.area >= 0) || l.pts.length < 8) continue;
      let cx = 0, cy = 0;
      for (const p of l.pts) { cx += p[0]; cy += p[1]; }
      cx /= l.pts.length; cy /= l.pts.length;
      const ds = l.pts.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
      const rMax = Math.max(...ds), rMin = Math.min(...ds);
      if (rMax < 0.2 || (rMax - rMin) / rMax > 0.04) continue;
      // the corners of a rectangle or hexagon are equally far from its middle too: a circle also fills its area
      if (Math.abs(l.area) / (Math.PI * rMax * rMax) < 0.88) continue;
      out.push({ x: cx, y: cy, r: rMax });
    }
    return out;
  };
  const samples: Array<{ z: number; cs: C[] }> = [];
  for (let i = 0; i <= n; i++) {
    const z = zmin + (H * (i + 0.5)) / (n + 1);
    samples.push({ z, cs: circlesAt(z) });
  }
  const same = (a: C, b: C) => Math.hypot(a.x - b.x, a.y - b.y) < 0.05 + a.r * 0.01 && Math.abs(a.r - b.r) < 0.05 + a.r * 0.01;
  const groups: Array<{ c: C; zs: number[] }> = [];
  for (const s of samples) for (const c of s.cs) {
    const g = groups.find((g) => same(g.c, c));
    if (g) g.zs.push(s.z); else groups.push({ c, zs: [s.z] });
  }
  const has = (c: C, z: number) => circlesAt(z).some((x) => same(x, c));
  const refine = (c: C, inside: number, outside: number) => {
    let a = inside, b = outside;
    for (let i = 0; i < 18; i++) { const m = (a + b) / 2; if (has(c, m)) a = m; else b = m; }
    return (a + b) / 2;
  };
  const holes: Hole[] = [];
  for (const g of groups) {
    const lo = Math.min(...g.zs), hi = Math.max(...g.zs);
    const step = H / (n + 1);
    const top = hi + step >= zmax ? zmax : refine(g.c, hi, Math.min(zmax, hi + step));
    const bottom = lo - step <= zmin ? zmin : refine(g.c, lo, Math.max(zmin, lo - step));
    holes.push({ x: g.c.x, y: g.c.y, d: 2 * g.c.r, top, bottom, through: bottom <= zmin + 1e-3 });
  }
  return holes;
}

export { profile, chainSegments, pointInPoly };
