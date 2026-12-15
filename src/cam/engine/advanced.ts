// Constant-load roughing, pencil tracing, outside threads, tapping and continuous rotary finishing.
import type { CrossSection } from 'manifold-3d';
import { cutterOf } from './dropcutter';
import { insideLoops, nearestVertex, orderNearest, pathLength, rotateLoop, simplify, type P2 } from './geom2d';
import { csOf, cutLoop, detectHoles, levels, loopsOf, off, orient, shadowAbove, swing, type Ctx, type PathBuilder } from './ops';
import { helix } from './moreOps';
import type { DrillCycle, Op, Tool } from '../types';

// ------------------------------------------------------------------ constant-load clearing

/** Deepest point of a region and its distance from the edge. */
function deepest(ctx: Ctx, c: CrossSection): { p: P2; d: number } {
  const b = c.bounds();
  let lo = 0, hi = Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2 + 1e-3;
  let p: P2 = loopsOf(c)[0]?.pts[0] ?? [0, 0];
  for (let i = 0; i < 14; i++) {
    const m = (lo + hi) / 2, ls = loopsOf(off(ctx, c, -m));
    if (ls.length) { lo = m; const l = ls.reduce((a, x) => (Math.abs(x.area) > Math.abs(a.area) ? x : a)); p = [0, 0]; for (const q of l.pts) { p[0] += q[0] / l.pts.length; p[1] += q[1] / l.pts.length; } if (!insideLoops(p[0], p[1], ls.map((x) => x.pts))) p = l.pts[0]!; } else hi = m;
  }
  return { p, d: lo };
}

/** Nearest point on a set of loops. */
function onEdge(loops: P2[][], p: P2): P2 {
  let best: P2 = p, bd = Infinity;
  for (const l of loops) for (let i = 0; i < l.length; i++) {
    const a = l[i]!, b = l[(i + 1) % l.length]!, dx = b[0] - a[0], dy = b[1] - a[1], q = dx * dx + dy * dy;
    const t = q > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / q)) : 0;
    const x = a[0] + dx * t, y = a[1] + dy * t, d = (x - p[0]) ** 2 + (y - p[1]) ** 2;
    if (d < bd) { bd = d; best = [x, y]; }
  }
  return best;
}

function densify(pts: P2[], max: number): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!, n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / max));
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/**
 * Clears a region of tool centres so that the cutter never takes more than one step-over sideways: the cleared area
 * grows outward step by step from a helix (or from the air beside the stock), and each pass is the part of its new
 * edge that still touches material. `material` is where stock can be. Returns the components it could not enter.
 */
export function loadClear(ctx: Ctx, pb: PathBuilder, region: CrossSection, material: CrossSection, z: number, fromZ: number, op: Op, tool: Tool, warnings: string[]): void {
  const D = tool.diameter, s = Math.max(0.05, Math.min(D * 0.6, op.stepover));
  const air = ctx.track(region.subtract(off(ctx, material, D / 2)));
  const comps = region.decompose().map((c) => ctx.track(c)).map((c) => ({ c, b: c.bounds() }));
  const ordered = orderNearest(comps, (x) => [(x.b.min[0] + x.b.max[0]) / 2, (x.b.min[1] + x.b.max[1]) / 2] as P2, Number.isFinite(pb.x) ? pb.x : ctx.stock.min[0], Number.isFinite(pb.y) ? pb.y : ctx.stock.min[1]);
  for (const { c } of ordered) {
    const edge = loopsOf(c);
    if (!edge.length) continue;
    let C = ctx.track(c.intersect(air));
    const walls = edge.map((l) => l.pts);
    const room = loopsOf(off(ctx, c, 0.005)).map((l) => l.pts);
    /** The whole straight move stays in the area the tool centre may be in. */
    const open = (ax: number, ay: number, bx: number, by: number) => { const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / Math.min(0.2, D / 20))); for (let i = 0; i <= n; i++) if (!insideLoops(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n, room)) return false; return true; };
    let entered = false;
    const enter = (p: P2, d: number) => {
      const r = Math.min(D * 0.45, d * 0.85);
      if (r < Math.max(0.1, D * 0.06)) return false;
      const pitch = Math.max(0.02, Math.tan((Math.max(0.5, Math.min(45, op.rampAngle)) * Math.PI) / 180) * 2 * Math.PI * r);
      pb.approach(p[0] + r, p[1], Math.min(pb.retractZ, fromZ + 0.5));
      pb.feed(p[0] + r, p[1], fromZ + 0.1);
      const a0 = helix(pb, p[0], p[1], r, fromZ + 0.1, z, pitch, true);
      for (let k = 1; k <= 36; k++) { const a = a0 + (k / 36) * 2 * Math.PI; pb.feed(p[0] + r * Math.cos(a), p[1] + r * Math.sin(a), z); }
      const disc: P2[] = [];
      for (let k = 0; k < 48; k++) disc.push([p[0] + r * Math.cos((k / 48) * 2 * Math.PI), p[1] + r * Math.sin((k / 48) * 2 * Math.PI)]);
      C = ctx.track(ctx.track(C.add(csOf(ctx, [disc], 'Positive'))).intersect(c));
      return true;
    };
    if (C.isEmpty()) {
      const { p, d } = deepest(ctx, c);
      entered = enter(p, d);
      if (!entered) {
        // a channel as narrow as the cutter: there is only one way through it
        for (const l of edge) {
          const loop = rotateLoop(orient(simplify(l.pts, 0.003, true), l.area < 0, op), 0);
          pb.approach(loop[0]![0], loop[0]![1], Math.min(pb.retractZ, fromZ + 0.5));
          pb.feed(loop[0]![0], loop[0]![1], fromZ);
          cutLoop(pb, loop, z, fromZ, { ...op, entry: 'ramp' }, D);
        }
        if (!warnings.some((w) => w.startsWith('Some slots'))) warnings.push('Some slots are only as wide as the tool: there the whole width is cut at once. Use a smaller tool for a steady load.');
        continue;
      }
    }
    let area = C.area();
    for (let k = 0; k < 4000; k++) {
      const next = ctx.track(ctx.track(off(ctx, C, s).intersect(c)).simplify(0.002));
      const grown = next.area();
      if (grown - area < 1e-4 * Math.max(1, s * s)) {
        break;
      }
      const inner = loopsOf(off(ctx, C, s * 0.1)).map((l) => l.pts), cleared = loopsOf(C).map((l) => l.pts);
      const arcs: Array<{ pts: P2[]; closed: boolean }> = [];
      for (const l of loopsOf(next)) {
        const pts = densify(l.pts, Math.max(0.05, Math.min(s / 2, D / 10)));
        const fresh = pts.map((p) => !insideLoops(p[0], p[1], inner));
        if (fresh.every(Boolean)) { arcs.push({ pts, closed: true }); continue; }
        const n = pts.length, st = fresh.findIndex((f, i) => f && !fresh[(i + n - 1) % n]);
        if (st < 0) continue;
        for (let i = 0; i < n;) {
          if (!fresh[(st + i) % n]) { i++; continue; }
          let e = i;
          while (e + 1 < n && fresh[(st + e + 1) % n]) e++;
          const run: P2[] = [];
          for (let j = i - 1; j <= e + 1; j++) run.push(pts[(st + j + n) % n]!);
          if (pathLength(run, false) > D * 0.02) arcs.push({ pts: run, closed: false });
          i = e + 1;
        }
      }
      // the cleared side is on the left of these edges, so material is on the right: climb
      for (const a of arcs) { if (op.direction !== 'climb') a.pts.reverse(); a.pts = simplify(a.pts, 0.004, false); }
      const at: P2 = [Number.isFinite(pb.x) ? pb.x : ctx.stock.min[0], Number.isFinite(pb.y) ? pb.y : ctx.stock.min[1]];
      for (const a of orderNearest(arcs, (q) => q.pts[0]!, at[0], at[1], (q) => q.pts[q.pts.length - 1]!)) {
        if (a.closed) a.pts = rotateLoop(a.pts, nearestVertex(a.pts, pb.started ? pb.x : at[0], pb.started ? pb.y : at[1]));
        const p0 = a.pts[0]!, total = pathLength(a.pts, a.closed);
        // the way in: not straight into the material, but slanting from the cleared edge over about one diameter
        const lead = densify(a.pts, Math.max(0.1, s / 3)), nl = lead.length, upTo = Math.min(D, total * (a.closed ? 0.3 : 0.6));
        const way: P2[] = [];
        for (let i = 0, d = 0; i < nl - 1 && d <= upTo; i++) { way.push(lead[i]!); d += Math.hypot(lead[i + 1]![0] - lead[i]![0], lead[i + 1]![1] - lead[i]![1]); }
        if (!a.closed) way.reverse();
        const entry = way.map((p, i) => { const f = way.length > 1 ? i / (way.length - 1) : 1, q = onEdge(cleared, p); const e: P2 = [q[0] + (p[0] - q[0]) * f, q[1] + (p[1] - q[1]) * f]; return insideLoops(e[0], e[1], room) ? e : onEdge(walls, e); });
        const e0 = entry[0] ?? p0;
        const L = Math.hypot(e0[0] - pb.x, e0[1] - pb.y), m = Math.ceil(L / (D / 10));
        let free = pb.started && Math.abs(pb.z - z) < 1e-6 && L < D * 6;
        // the move over must stay where the tool has already been
        const been = loopsOf(off(ctx, C, 0.02)).map((l) => l.pts), done = loopsOf(off(ctx, next, 0.02)).map((l) => l.pts);
        for (let i = 0; free && i <= m; i++) { const f = m ? i / m : 1, x = pb.x + (e0[0] - pb.x) * f, y = pb.y + (e0[1] - pb.y) * f; if (!insideLoops(x, y, L * f < s * 1.3 ? done : been)) free = false; }
        if (free && open(pb.x, pb.y, e0[0], e0[1])) pb.feed(e0[0], e0[1], z);
        else { pb.approach(e0[0], e0[1], Math.min(pb.retractZ, fromZ + 0.5)); pb.feed(e0[0], e0[1], z); }
        if (a.closed) {
          const k = way.length - 1;
          for (const p of simplify([...entry, ...Array.from({ length: nl }, (_, i) => lead[(k + i + 1) % nl]!)], 0.004, false).slice(1)) pb.feed(p[0], p[1], z);
        } else {
          let ok = true;
          for (let i = 1; i < entry.length && ok; i++) if (!open(entry[i - 1]![0], entry[i - 1]![1], entry[i]![0], entry[i]![1])) ok = false;
          if (ok) for (const p of entry.slice(1)) pb.feed(p[0], p[1], z); else { pb.approach(p0[0], p0[1], Math.min(pb.retractZ, fromZ + 0.5)); pb.feed(p0[0], p0[1], z); }
          for (const p of a.pts.slice(1)) pb.feed(p[0], p[1], z);
        }
      }
      C = next; area = grown;
    }
    // one clean pass along the walls
    for (const l of edge) {
      const loop = rotateLoop(orient(simplify(l.pts, 0.003, true), l.area < 0, op), nearestVertex(l.pts, pb.x, pb.y) % Math.max(1, l.pts.length));
      const p0 = loop[0];
      if (!p0) continue;
      const pts = rotateLoop(loop, nearestVertex(loop, pb.x, pb.y));
      const q = pts[0]!;
      if (Math.abs(pb.z - z) < 1e-6 && Math.hypot(q[0] - pb.x, q[1] - pb.y) <= s * 1.6 && open(pb.x, pb.y, q[0], q[1])) pb.feed(q[0], q[1], z);
      else { pb.approach(q[0], q[1], Math.min(pb.retractZ, fromZ + 0.5)); pb.feed(q[0], q[1], z); }
      cutLoop(pb, pts, z, z, { ...op, entry: 'plunge' }, D);
    }
  }
}

// ------------------------------------------------------------------ pencil

/** Traces the inside corners, where the cutter touches two surfaces at once. */
export function pencil(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const c = cutterOf(tool), m = ctx.mesh, floor = op.bottomZ ?? m.min[2], res = Math.max(0.05, op.sampleStep);
  const x0 = m.min[0] - res, y0 = m.min[1] - res;
  const nx = Math.ceil((m.max[0] - x0) / res) + 2, ny = Math.ceil((m.max[1] - y0) / res) + 2;
  if (nx * ny > 2_000_000) throw new Error('The grid is too fine for this part. Raise the grid resolution.');
  const drop = (x: number, y: number) => { const z = m.drop(c, x, y, floor - 1); return z > floor - 0.999 ? Math.max(z, floor) : NaN; };
  const H = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) H[j * nx + i] = drop(x0 + i * res, y0 + j * res);
  const DIR: Array<[number, number]> = [[1, 0], [0, 1], [1, 1], [1, -1]];
  const jump = new Float32Array(nx * ny), dir = new Int8Array(nx * ny).fill(-1);
  const minTurn = Math.tan((Math.max(5, Math.min(80, op.cornerAngle)) * Math.PI) / 180);
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i, h = H[k]!;
    if (!Number.isFinite(h)) continue;
    DIR.forEach(([dx, dy], d) => {
      const a = H[(j - dy) * nx + i - dx]!, b = H[(j + dy) * nx + i + dx]!;
      if (!Number.isFinite(a) || !Number.isFinite(b)) return;
      const L = res * Math.hypot(dx, dy), s0 = (h - a) / L, s1 = (b - h) / L;
      // the angle between both sides, so that steep walls do not count more than they should
      const t = Math.tan(Math.min(1.55, Math.atan(s1) - Math.atan(s0)));
      if (s1 > s0 && t > jump[k]!) { jump[k] = t; dir[k] = d; }
    });
  }
  // keep the strongest cell across each corner, then move it to the exact corner
  const pts: Array<{ x: number; y: number; z: number; used: boolean }> = [];
  const found: Array<{ x: number; y: number; z: number; s: number }> = [];
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i;
    if (jump[k]! < minTurn) continue;
    const [dx, dy] = DIR[dir[k]!]!;
    const a = jump[(j - dy) * nx + i - dx]!, b = jump[(j + dy) * nx + i + dx]!;
    if (a > jump[k]! || b >= jump[k]!) continue;
    const x = x0 + i * res, y = y0 + j * res, h = H[k]!, L = Math.hypot(dx, dy);
    // along the lower side, the corner is the last place where the tool still rests on that side
    let best: [number, number, number] = [x, y, h];
    const sl = (h - H[(j - dy) * nx + i - dx]!) / (res * L), sr = (H[(j + dy) * nx + i + dx]! - h) / (res * L);
    const ux = dx / L, uy = dy / L;
    const low = Math.abs(sl) <= Math.abs(sr) ? 1 : -1, slope = low > 0 ? sl : -sr;
    let lo = -res * L, hi = res * L;
    const on = (t: number) => { const z = drop(x + ux * low * t, y + uy * low * t); const p = H[(j - low * dy) * nx + i - low * dx]!; return Number.isFinite(z) && z <= p + slope * (t + res * L) + 0.01; };
    for (let it = 0; it < 16; it++) { const mid = (lo + hi) / 2; if (on(mid)) lo = mid; else hi = mid; }
    const bx = x + ux * low * lo, by = y + uy * low * lo, bz = drop(bx, by);
    if (Number.isFinite(bz)) best = [bx, by, bz];
    found.push({ x: best[0], y: best[1], z: best[2], s: jump[k]! });
  }
  // one point per place: two cells may have found the same corner
  const bins = new Map<string, number[]>();
  const key = (x: number, y: number) => `${Math.floor(x / res)},${Math.floor(y / res)}`;
  for (const p of found.sort((a, b) => b.s - a.s)) {
    const cx = Math.floor(p.x / res), cy = Math.floor(p.y / res);
    let twin = false;
    for (let a = -1; a <= 1 && !twin; a++) for (let b = -1; b <= 1 && !twin; b++) for (const i of bins.get(`${cx + a},${cy + b}`) ?? []) if (Math.hypot(pts[i]!.x - p.x, pts[i]!.y - p.y) < res * 0.55 && Math.abs(pts[i]!.z - p.z) < res * 2) { twin = true; break; }
    if (twin) continue;
    const k = key(p.x, p.y), b = bins.get(k);
    if (b) b.push(pts.length); else bins.set(k, [pts.length]);
    pts.push({ x: p.x, y: p.y, z: p.z, used: false });
  }
  const near = (x: number, y: number, z: number, ux: number, uy: number) => {
    let best = -1, bd = res * 2.3;
    for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) for (const i of bins.get(`${Math.floor(x / res) + a},${Math.floor(y / res) + b}`) ?? []) {
      const p = pts[i]!;
      if (p.used) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      const turn = d > 1e-9 ? ((p.x - x) * ux + (p.y - y) * uy) / d : 1;
      const cost = d + Math.abs(p.z - z) * 0.5 - turn * res * 0.6;
      if (d < res * 2.3 && cost < bd && turn > -0.3) { bd = cost; best = i; }
    }
    return best;
  };
  const chains: Array<Array<{ x: number; y: number; z: number }>> = [];
  for (const p of pts) {
    if (p.used) continue;
    p.used = true;
    const grow = (sx: number, sy: number) => { const out: typeof pts = []; let cur = p, ux = sx, uy = sy; for (;;) { const i = near(cur.x, cur.y, cur.z, ux, uy); if (i < 0) break; const q = pts[i]!; q.used = true; const d = Math.hypot(q.x - cur.x, q.y - cur.y) || 1; ux = (q.x - cur.x) / d; uy = (q.y - cur.y) / d; out.push(q); cur = q; } return out; };
    const a = grow(0, 0);
    const d = a.length ? Math.hypot(a[0]!.x - p.x, a[0]!.y - p.y) || 1 : 1;
    const b = a.length ? grow(-(a[0]!.x - p.x) / d, -(a[0]!.y - p.y) / d) : [];
    const chain = [...b.reverse(), p, ...a];
    let L = 0;
    for (let i = 1; i < chain.length; i++) L += Math.hypot(chain[i]!.x - chain[i - 1]!.x, chain[i]!.y - chain[i - 1]!.y);
    if (L >= Math.max(res * 3, tool.diameter * 0.25)) chains.push(chain);
  }
  if (!chains.length) { warnings.push('No inside corners for this tool.'); return; }
  const side = Math.max(0, Math.min(20, Math.round(op.passes) - 1));
  for (const ch of orderNearest(chains, (q) => [q[0]!.x, q[0]!.y], ctx.stock.min[0], ctx.stock.min[1], (q) => [q[q.length - 1]!.x, q[q.length - 1]!.y])) {
    // from the outside in, so the middle pass has the least to cut
    const offs: number[] = [];
    for (let k = side; k >= 1; k--) offs.push(k * op.stepover, -k * op.stepover);
    offs.push(0);
    for (const o of offs) {
      let prev: [number, number, number] | null = null;
      for (let i = 0; i < ch.length; i++) {
        const a = ch[Math.max(0, i - 2)]!, b = ch[Math.min(ch.length - 1, i + 2)]!, d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const x = ch[i]!.x - ((b.y - a.y) / d) * o, y = ch[i]!.y + ((b.x - a.x) / d) * o, z = drop(x, y);
        if (!Number.isFinite(z)) { prev = null; continue; }
        if (!prev) { pb.approach(x, y, pb.retractZ); pb.feed(x, y, z + op.leaveAxial); } else {
          // between two points the tool still follows the surface
          const L = Math.hypot(x - prev[0], y - prev[1]), n = Math.max(1, Math.ceil(L / (res / 2)));
          for (let s = 1; s <= n; s++) { const px = prev[0] + ((x - prev[0]) * s) / n, py = prev[1] + ((y - prev[1]) * s) / n;
            const lin = prev[2] + ((z - prev[2]) * s) / n;
            // next to a steep wall a hair to the side makes a step: look for the corner there
            let bx = px, by = py, bz = NaN;
            for (const t of [0, 0.02, -0.02, 0.05, -0.05, 0.12, -0.12, 0.25, -0.25]) { const qx = px - ((b.y - a.y) / d) * t * res, qy = py + ((b.x - a.x) / d) * t * res, pz = drop(qx, qy); if (!Number.isFinite(pz)) continue; if (!(pz >= bz)) { bx = qx; by = qy; bz = pz; } if (pz <= lin + 0.01) break; }
            if (Number.isFinite(bz)) pb.feed(bx, by, bz + op.leaveAxial); }
        }
        prev = [x, y, z];
      }
      pb.up();
    }
  }
}

// ------------------------------------------------------------------ threads outside, tapping

/** Outside threads around round bosses: one helix per pass, downward and clockwise (climb milling) for a right-hand thread. */
export function outsideThread(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const { major, pitch, left, passes } = op.thread;
  if (!(pitch > 0.1) || !(major > pitch * 2)) throw new Error('Check the thread: diameter and pitch.');
  if (!ctx.part) throw new Error(ctx.partError || 'This operation needs a watertight part.');
  const bosses = detectHoles(ctx.part, ctx.track, ctx.mesh.min[2], ctx.mesh.max[2], true)
    .filter((h) => (op.dMin > 0 || op.dMax > 0 ? h.d >= op.dMin - 1e-6 && h.d <= op.dMax + 1e-6 : Math.abs(h.d - major) <= Math.max(0.25, pitch * 0.3)));
  if (!bosses.length) { warnings.push(`No round pins of about Ø${major} mm for this thread.`); return; }
  const deep = 0.6134 * pitch, R = tool.diameter / 2;
  for (const h of orderNearest(bosses, (b) => [b.x, b.y], ctx.stock.min[0], ctx.stock.min[1])) {
    const top = (op.topZ ?? h.top) + pitch * 0.5, onFloor = h.bottom > ctx.mesh.min[2] + 1e-3;
    const bottom = Math.max(op.bottomZ ?? -Infinity, h.bottom + (onFloor ? pitch * 0.5 : 0));
    if (bottom >= top - pitch * 0.75) { warnings.push(`The pin at X${h.x.toFixed(1)} Y${h.y.toFixed(1)} is too short for this thread.`); continue; }
    const rOut = h.d / 2 + R + 0.5, reach = rOut + Math.max(R, 0);
    const ring: P2[] = [];
    for (let k = 0; k < 64; k++) ring.push([Math.cos((k / 64) * 2 * Math.PI), Math.sin((k / 64) * 2 * Math.PI)]);
    const disc = (r: number) => csOf(ctx, [ring.map((p) => [h.x + p[0] * r, h.y + p[1] * r] as P2)], 'Positive');
    const other = ctx.track(shadowAbove(ctx, bottom + 0.01).subtract(disc(h.d / 2 + 0.1)));
    if (!ctx.track(other.intersect(disc(reach))).isEmpty()) { warnings.push(`There is no room for the tool around the pin at X${h.x.toFixed(1)} Y${h.y.toFixed(1)}. It is left out.`); continue; }
    if (Math.max(R, tool.holderDiameter / 2) > R && bottom + Math.max(tool.stickout, tool.fluteLength) < h.top + 0.5) warnings.push('The tool is too short: its holder would touch the pin.');
    const n = Math.max(1, Math.min(20, Math.round(passes)));
    const z0 = left ? bottom : top, z1 = left ? top : bottom;
    pb.approach(h.x + rOut, h.y, pb.retractZ);
    for (let p = 1; p <= n; p++) {
      const r = h.d / 2 + R - ((h.d - major) / 2 + deep) * Math.sqrt(p / n);
      pb.rapid(h.x + rOut, h.y, z0);
      pb.feed(h.x + r, h.y, z0);
      const a = helix(pb, h.x, h.y, r, z0, z1, pitch, false);
      pb.feed(h.x + rOut * Math.cos(a), h.y + rOut * Math.sin(a), z1);
      // round the outside back to the start, above the pin
      pb.rapid(pb.x, pb.y, pb.retractZ);
      pb.rapid(h.x + rOut, h.y, pb.retractZ);
    }
    pb.up();
  }
  if (ctx.stock.max[0] > ctx.mesh.max[0] || ctx.stock.max[2] > ctx.mesh.max[2]) warnings.push('The pin must already be milled to its diameter, with free space around it.');
}

/** Rigid tapping of drilled holes (spindle and feed are coupled by the machine). */
export function tapping(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]): DrillCycle[] {
  const { major, pitch, left } = op.thread;
  if (tool.type !== 'tap') throw new Error('Tapping needs a tap. Add one to the tool library.');
  if (Math.abs(tool.diameter - major) > 0.05) warnings.push(`The tap is Ø${tool.diameter}, the thread is M${major}.`);
  if (!(pitch > 0.1)) throw new Error('Check the pitch of the thread.');
  const core = major - pitch;
  const rows = ctx.holes.filter((h) => (op.dMin > 0 || op.dMax > 0 ? h.d >= op.dMin - 1e-6 && h.d <= op.dMax + 1e-6 : Math.abs(h.d - core) <= Math.max(0.2, pitch * 0.2)));
  if (!rows.length) { warnings.push(`No holes of about Ø${core.toFixed(2)} mm for this tap.`); return []; }
  const cycles: DrillCycle[] = [];
  for (const h of orderNearest(rows, (b) => [b.x, b.y], ctx.stock.min[0], ctx.stock.min[1])) {
    const top = op.topZ ?? Math.max(h.top, ctx.stock.max[2]), r = top + Math.max(ctx.setup.retract, pitch * 3);
    // the cone at the end of a tap needs room at the bottom of a blind hole
    const z = op.bottomZ ?? (h.through ? h.bottom - pitch * 3 : h.bottom + pitch * 1.5);
    if (z >= top - pitch) { warnings.push(`The hole at X${h.x.toFixed(1)} Y${h.y.toFixed(1)} is too shallow.`); continue; }
    if (!h.through && op.bottomZ !== null && z < h.bottom + pitch) warnings.push('The tap goes to the bottom of a blind hole and may break. Leave at least one pitch.');
    cycles.push({ x: h.x, y: h.y, r, z, peck: 0, dwell: 0, kind: 'tap', pitch, left });
    pb.approach(h.x, h.y, r);
    pb.feed(h.x, h.y, z);
    pb.feed(h.x, h.y, r);
    pb.up();
  }
  return cycles;
}

// ------------------------------------------------------------------ rotary

/** Turns the part while the tool follows its surface. Returns the radius that the Y values are measured on. */
export function rotaryFinish(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]): number {
  if (!ctx.turned) throw new Error('Rotary work needs the rotary axis (Setup).');
  const c = cutterOf(tool), oy = ctx.stock.origin[1], oz = ctx.stock.origin[2];
  const Rw = swing(ctx.stock, ctx.setup);
  const x0 = op.rotary.x0 ?? ctx.mesh.min[0], x1 = op.rotary.x1 ?? ctx.mesh.max[0];
  if (!(x1 > x0)) throw new Error('The start in X must be smaller than the end.');
  const around = op.rotary.style === 'around';
  const ds = Math.max(0.05, op.sampleStep), so = Math.max(0.02, op.stepover);
  const nA = Math.max(24, Math.ceil((2 * Math.PI * Rw) / (around ? ds : so))), nX = Math.max(2, Math.ceil((x1 - x0) / (around ? so : ds)) + 1);
  if (nA > 3600) throw new Error('This needs more than 3600 angles. Use a larger sample step or step-over.');
  if (nA * nX > 1_500_000) throw new Error('This needs too many points. Use a larger sample step or step-over.');
  const min = oz + Math.max(0.1, op.bottomZ !== null ? op.bottomZ - oz : 0.1);
  const Z = new Float32Array((nA + 1) * nX);
  let lowest = Infinity;
  for (let a = 0; a < nA; a++) {
    const m = ctx.turned((a / nA) * 360);
    for (let i = 0; i < nX; i++) { const z = m.drop(c, x0 + ((x1 - x0) * i) / (nX - 1), oy); const v = Number.isFinite(z) ? Math.max(min, z) + op.leaveRadial : NaN; Z[a * nX + i] = v; if (v < lowest) lowest = v; }
  }
  Z.copyWithin(nA * nX, 0, nX);
  if (!Number.isFinite(lowest)) { warnings.push('The tool never touches the part.'); return Rw; }
  if (lowest <= oz + 0.11 + op.leaveRadial) warnings.push('In places the part does not reach the middle of rotation: the tool stops just above it there.');
  const X = (i: number) => x0 + ((x1 - x0) * i) / (nX - 1), Y = (a: number) => oy + (a / nA) * 2 * Math.PI * Rw;
  const caps = op.rotary.rough ? levels(oz + Rw, lowest, Math.max(0.05, op.stepdown)) : [lowest];
  let above = Infinity;
  for (const cap of caps) {
    let flip = false;
    const rows = around ? nX : nA, cols = around ? nA + 1 : nX;
    for (let r = 0; r < rows; r++) {
      let on = false;
      const at = (k: number): [number, number, number] => { const a = around ? k : r, i = around ? r : k; return [X(i), Y(a), Z[a * nX + i]!]; };
      for (let s = 0; s < cols; s++) {
        const k = flip ? cols - 1 - s : s;
        const [x, y, zz] = at(k);
        // a place that the layer above already finished needs no second pass, unless its neighbour does
        const done = (q: number) => q < 0 || q >= cols || !(at(q)[2] < above - 1e-6);
        if (!Number.isFinite(zz) || (done(k) && done(k - 1) && done(k + 1))) { on = false; continue; }
        const z = Math.max(zz, cap);
        if (!on) {
          const gap = Math.hypot(x - pb.x, y - pb.y);
          if (pb.started && s === 0 && gap <= (around ? (x1 - x0) / (nX - 1) : Y(1) - Y(0)) * 1.5 && pb.z < pb.retractZ) { const hi = Math.max(z, pb.z) + 0.2; pb.feed(pb.x, pb.y, hi); pb.feed(x, y, hi); } else pb.approach(x, y, pb.retractZ);
          on = true;
        }
        pb.feed(x, y, z);
      }
      flip = !flip;
    }
    pb.up();
    above = cap;
  }
  return Rw;
}
