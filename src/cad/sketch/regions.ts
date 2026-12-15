import type { SkEntity, Vec2 } from '../types';

/**
 * Closed regions of a sketch. Curves (lines, arcs, circles; construction
 * geometry excluded) are split at every crossing, then the planar graph's
 * faces are traced. Each region is an outer loop plus the loops of islands
 * inside it, made of exact line / arc pieces.
 */

export type Piece =
  | { t: 'line'; a: Vec2; b: Vec2; src?: string }
  /** Arc from a to b around c, counter-clockwise when ccw. */
  | { t: 'arc'; a: Vec2; b: Vec2; c: Vec2; r: number; ccw: boolean; src?: string }
  | { t: 'circle'; c: Vec2; r: number; src?: string }
  /** Whole closed ellipse: centre c, semi-axes rx/ry, major-axis angle rot (rad). */
  | { t: 'ellipse'; c: Vec2; rx: number; ry: number; rot: number; ccw: boolean; src?: string }
  /** Exact B-spline through `pts`; closed joins the last point to the first. */
  | { t: 'spline'; pts: Vec2[]; closed: boolean; src?: string };
// `src`: id of the sketch entity the piece was cut from (persistent face naming).

/** Smooth sampled point count for an exact curve, used only for topology/area (the 3D build uses the exact curve). */
const ELLIPSE_SEG = 64;
const SPLINE_PER = 24;

/** Catmull-Rom sample through `ctrl` (for topology only). */
export function splinePolyline(ctrl: Vec2[], closed: boolean, per = SPLINE_PER): Vec2[] {
  const n = ctrl.length;
  if (n < 2) return ctrl.slice();
  if (n === 2 && !closed) return [ctrl[0]!, ctrl[1]!];
  const at = (i: number): Vec2 => (closed ? ctrl[((i % n) + n) % n]! : ctrl[Math.max(0, Math.min(n - 1, i))]!);
  const out: Vec2[] = [];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    for (let s = 0; s < per; s++) {
      const t = s / per, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  if (!closed) out.push(ctrl[n - 1]!);
  return out;
}

/** The exact definition of a curvy sketch entity, kept aside while the tracer works on its polyline. */
type ExactCurve =
  | { kind: 'ellipse'; c: Vec2; rx: number; ry: number; rot: number; seg: number }
  | { kind: 'spline'; pts: Vec2[]; closed: boolean; seg: number };

export interface Loop {
  pieces: Piece[];
  /** Polygon approximation (for picking, area and drawing). */
  poly: Vec2[];
  area: number;
}

export interface Region {
  outer: Loop;
  holes: Loop[];
  /** A point inside the region. */
  inside: Vec2;
  area: number;
  /** Selected by default (even-odd nesting: islands inside holes are solid again). */
  defaultOn: boolean;
}

const EPS = 1e-7;
const TAU = Math.PI * 2;

interface Curve {
  t: 'line' | 'arc' | 'circle';
  a?: Vec2;
  b?: Vec2;
  c?: Vec2;
  r?: number;
  /** Arc angles (start, sweep > 0, CCW). */
  t0?: number;
  sweep?: number;
  /** Sketch entity id. */
  src: string;
}

const ang = (c: Vec2, p: Vec2) => Math.atan2(p[1] - c[1], p[0] - c[0]);
const norm = (a: number) => ((a % TAU) + TAU) % TAU;

function curvesOf(entities: SkEntity[]): { curves: Curve[]; exact: Map<string, ExactCurve> } {
  const pts = new Map<string, Vec2>();
  for (const e of entities) if (e.t === 'point') pts.set(e.id, [e.x, e.y]);
  const out: Curve[] = [];
  const exact = new Map<string, ExactCurve>();
  /** Emit a chain of line curves along `poly` (optionally closing it), all tagged with `src`. Returns segment count. */
  const chain = (poly: Vec2[], closed: boolean, src: string): number => {
    let seg = 0;
    for (let i = 0; i + 1 < poly.length; i++) {
      const a = poly[i]!, b = poly[i + 1]!;
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > EPS) { out.push({ t: 'line', a, b, src }); seg++; }
    }
    if (closed && poly.length > 2) {
      const a = poly[poly.length - 1]!, b = poly[0]!;
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > EPS) { out.push({ t: 'line', a, b, src }); seg++; }
    }
    return seg;
  };
  for (const e of entities) {
    if (e.t === 'point' || e.construction) continue;
    if (e.t === 'line') {
      const a = pts.get(e.a), b = pts.get(e.b);
      if (a && b && Math.hypot(b[0] - a[0], b[1] - a[1]) > EPS) out.push({ t: 'line', a, b, src: e.id });
    } else if (e.t === 'circle') {
      const c = pts.get(e.c);
      if (c && e.r > EPS) out.push({ t: 'circle', c, r: e.r, src: e.id });
    } else if (e.t === 'arc') {
      const c = pts.get(e.c), a = pts.get(e.a), b = pts.get(e.b);
      if (!c || !a || !b) continue;
      const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
      if (r < EPS) continue;
      const t0 = ang(c, a);
      let sweep = norm(ang(c, b) - t0);
      if (sweep < 1e-9) sweep = TAU;
      out.push({ t: 'arc', src: e.id, c, r, t0, sweep, a, b: [c[0] + r * Math.cos(t0 + sweep), c[1] + r * Math.sin(t0 + sweep)] });
    } else if (e.t === 'ellipse') {
      const c = pts.get(e.c);
      if (!c || !(e.rx > EPS) || !(e.ry > EPS)) continue;
      const cs = Math.cos(e.rot), sn = Math.sin(e.rot);
      const poly: Vec2[] = [];
      for (let i = 0; i < ELLIPSE_SEG; i++) {
        const th = (i / ELLIPSE_SEG) * TAU, x = e.rx * Math.cos(th), y = e.ry * Math.sin(th);
        poly.push([c[0] + x * cs - y * sn, c[1] + x * sn + y * cs]);
      }
      const seg = chain(poly, true, e.id);
      if (seg) exact.set(e.id, { kind: 'ellipse', c, rx: e.rx, ry: e.ry, rot: e.rot, seg });
    } else if (e.t === 'spline') {
      const ctrl = e.pts.map((id) => pts.get(id)).filter((p): p is Vec2 => !!p);
      if (ctrl.length < 2) continue;
      const poly = splinePolyline(ctrl, !!e.closed);
      const seg = chain(poly, !!e.closed, e.id);
      if (seg) exact.set(e.id, { kind: 'spline', pts: ctrl, closed: !!e.closed, seg });
    }
  }
  return { curves: out, exact };
}

/** Replace `count` pieces starting at `start` (cyclically) with one piece. */
function spliceCyclic(ps: Piece[], start: number, count: number, piece: Piece): Piece[] {
  const n = ps.length;
  if (start + count <= n) return [...ps.slice(0, start), piece, ...ps.slice(start + count)];
  // the run wraps past the end: what survives is the gap between the run's end and its start
  const over = start + count - n; // pieces consumed at the front
  return [piece, ...ps.slice(over, start)];
}

/** Collapse each complete, contiguous run of an ellipse/spline's tessellation segments back into one exact piece. */
function exactify(loop: Loop, exact: Map<string, ExactCurve>): void {
  if (!exact.size) return;
  for (const [src, def] of exact) {
    const ps = loop.pieces;
    const n = ps.length;
    const mine = (i: number) => { const p = ps[(i % n + n) % n]!; return p.src === src && p.t === 'line'; };
    // start of a run: a segment of this src whose predecessor is not
    let start = -1;
    for (let i = 0; i < n; i++) if (mine(i) && !mine(i - 1)) { start = i; break; }
    if (start < 0) {
      if (n === def.seg && ps.every((_, i) => mine(i))) start = 0; // the whole loop is this curve
      else continue;
    }
    let count = 0;
    while (count < n && mine(start + count)) count++;
    if (count !== def.seg) continue; // only part of the curve is here (cut by a crossing): leave it faceted
    const a0 = (ps[start] as { a: Vec2 }).a;
    let piece: Piece;
    if (def.kind === 'ellipse') {
      let area = 0;
      for (let k = 0; k < count; k++) { const s = ps[(start + k) % n] as { a: Vec2; b: Vec2 }; area += s.a[0] * s.b[1] - s.b[0] * s.a[1]; }
      piece = { t: 'ellipse', c: def.c, rx: def.rx, ry: def.ry, rot: def.rot, ccw: area > 0, src };
    } else {
      const first = def.pts[0]!, last = def.pts[def.pts.length - 1]!;
      const fwd = Math.hypot(a0[0] - first[0], a0[1] - first[1]) <= Math.hypot(a0[0] - last[0], a0[1] - last[1]);
      piece = { t: 'spline', pts: fwd ? def.pts : [...def.pts].reverse(), closed: def.closed, src };
    }
    loop.pieces = spliceCyclic(ps, start, count, piece);
  }
}

/** Parameters (0..1 along the curve) where `p` lies on it, or null. */
function paramOn(cv: Curve, p: Vec2): number | null {
  if (cv.t === 'line') {
    const d = [cv.b![0] - cv.a![0], cv.b![1] - cv.a![1]];
    const l2 = d[0]! * d[0]! + d[1]! * d[1]!;
    const t = ((p[0] - cv.a![0]) * d[0]! + (p[1] - cv.a![1]) * d[1]!) / l2;
    return t >= -1e-9 && t <= 1 + 1e-9 ? Math.min(1, Math.max(0, t)) : null;
  }
  const a = norm(ang(cv.c!, p) - (cv.t === 'circle' ? 0 : cv.t0!));
  if (cv.t === 'circle') return a / TAU;
  if (a <= cv.sweep! + 1e-9) return Math.min(1, a / cv.sweep!);
  if (TAU - a < 1e-9) return 0;
  return null;
}

function intersections(p: Curve, q: Curve): Vec2[] {
  const out: Vec2[] = [];
  if (p.t === 'line' && q.t === 'line') {
    const [a, b, c, d] = [p.a!, p.b!, q.a!, q.b!];
    const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
    const den = r[0]! * s[1]! - r[1]! * s[0]!;
    if (Math.abs(den) < 1e-12) return out;
    const t = ((c[0] - a[0]) * s[1]! - (c[1] - a[1]) * s[0]!) / den;
    out.push([a[0] + t * r[0]!, a[1] + t * r[1]!]);
  } else if (p.t === 'line' || q.t === 'line') {
    const L = p.t === 'line' ? p : q, C = p.t === 'line' ? q : p;
    const [a, b] = [L.a!, L.b!];
    const d = [b[0] - a[0], b[1] - a[1]], f = [a[0] - C.c![0], a[1] - C.c![1]];
    const A = d[0]! * d[0]! + d[1]! * d[1]!, B = 2 * (f[0]! * d[0]! + f[1]! * d[1]!), Cc = f[0]! * f[0]! + f[1]! * f[1]! - C.r! * C.r!;
    const disc = B * B - 4 * A * Cc;
    if (disc < -1e-12) return out;
    const sq = Math.sqrt(Math.max(0, disc));
    for (const t of disc < 1e-12 ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) out.push([a[0] + t * d[0]!, a[1] + t * d[1]!]);
  } else {
    const [c1, r1, c2, r2] = [p.c!, p.r!, q.c!, q.r!];
    const dx = c2[0] - c1[0], dy = c2[1] - c1[1];
    const d = Math.hypot(dx, dy);
    if (d < EPS || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return out;
    const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
    const mx = c1[0] + (a * dx) / d, my = c1[1] + (a * dy) / d;
    out.push([mx + (h * dy) / d, my - (h * dx) / d]);
    if (h > 1e-9) out.push([mx - (h * dy) / d, my + (h * dx) / d]);
  }
  return out;
}

interface Edge {
  u: number;
  v: number;
  piece: Piece;
}

function pointAt(cv: Curve, t: number): Vec2 {
  if (cv.t === 'line') return [cv.a![0] + (cv.b![0] - cv.a![0]) * t, cv.a![1] + (cv.b![1] - cv.a![1]) * t];
  const th = (cv.t === 'circle' ? 0 : cv.t0!) + t * (cv.t === 'circle' ? TAU : cv.sweep!);
  return [cv.c![0] + cv.r! * Math.cos(th), cv.c![1] + cv.r! * Math.sin(th)];
}

/** Polygon of a piece (excluding its last point). */
function sample(p: Piece, out: Vec2[]) {
  if (p.t === 'line') { out.push(p.a); return; }
  if (p.t === 'circle') {
    const n = Math.max(24, Math.min(180, Math.round(p.r * 4)));
    for (let i = 0; i < n; i++) out.push([p.c[0] + p.r * Math.cos((i / n) * TAU), p.c[1] + p.r * Math.sin((i / n) * TAU)]);
    return;
  }
  if (p.t === 'ellipse') {
    const cs = Math.cos(p.rot), sn = Math.sin(p.rot);
    for (let i = 0; i < ELLIPSE_SEG; i++) {
      const th = (i / ELLIPSE_SEG) * TAU, x = p.rx * Math.cos(th), y = p.ry * Math.sin(th);
      out.push([p.c[0] + x * cs - y * sn, p.c[1] + x * sn + y * cs]);
    }
    return;
  }
  if (p.t === 'spline') {
    const poly = splinePolyline(p.pts, p.closed);
    for (const q of (p.closed ? poly : poly.slice(0, -1))) out.push(q);
    return;
  }
  const t0 = ang(p.c, p.a);
  let sw = norm(ang(p.c, p.b) - t0);
  if (!p.ccw) sw = sw - TAU;
  if (Math.abs(sw) < 1e-9) sw = p.ccw ? TAU : -TAU;
  const n = Math.max(4, Math.min(120, Math.round((Math.abs(sw) / TAU) * Math.max(24, p.r * 4))));
  for (let i = 0; i < n; i++) out.push([p.c[0] + p.r * Math.cos(t0 + (sw * i) / n), p.c[1] + p.r * Math.sin(t0 + (sw * i) / n)]);
}

export function polyArea(poly: Vec2[]) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function inPoly(pt: Vec2, poly: Vec2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a[1] > pt[1] !== b[1] > pt[1] && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Reverses a piece (for walking an edge backwards). */
const reversed = (p: Piece): Piece => (p.t === 'line' ? { t: 'line', a: p.b, b: p.a, src: p.src } : p.t === 'arc' ? { ...p, a: p.b, b: p.a, ccw: !p.ccw } : p);

/** Direction leaving the start of a piece. */
function startDir(p: Piece): number {
  if (p.t === 'line') return Math.atan2(p.b[1] - p.a[1], p.b[0] - p.a[0]);
  if (p.t === 'arc') {
    const t = ang(p.c, p.a);
    return p.ccw ? t + Math.PI / 2 : t - Math.PI / 2;
  }
  return 0;
}

function makeLoop(pieces: Piece[]): Loop {
  const poly: Vec2[] = [];
  for (const p of pieces) sample(p, poly);
  return { pieces, poly, area: polyArea(poly) };
}

/** A point well inside a polygon (with holes), found by scanning. */
function interiorPoint(outer: Vec2[], holes: Vec2[][]): Vec2 {
  let minY = Infinity, maxY = -Infinity;
  for (const p of outer) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  let best: Vec2 = outer[0]!, bestW = -1;
  for (let k = 1; k < 16; k++) {
    const y = minY + ((maxY - minY) * k) / 16 + 1e-7;
    const xs: number[] = [];
    for (const poly of [outer, ...holes]) for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i]!, b = poly[j]!;
      if (a[1] > y !== b[1] > y) xs.push(((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]);
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const w = xs[i + 1]! - xs[i]!;
      if (w > bestW) { bestW = w; best = [(xs[i]! + xs[i + 1]!) / 2, y]; }
    }
  }
  return best;
}

export function sketchRegions(entities: SkEntity[]): Region[] {
  const { curves, exact } = curvesOf(entities);
  if (!curves.length) return [];
  // split parameters per curve: ends, and every crossing with another curve
  const cuts: number[][] = curves.map((c) => (c.t === 'circle' ? [] : [0, 1]));
  for (let i = 0; i < curves.length; i++) for (let j = i + 1; j < curves.length; j++) {
    for (const p of intersections(curves[i]!, curves[j]!)) {
      const ti = paramOn(curves[i]!, p), tj = paramOn(curves[j]!, p);
      if (ti === null || tj === null) continue;
      cuts[i]!.push(ti);
      cuts[j]!.push(tj);
    }
  }
  // endpoints of one curve lying on another split it too (T-junctions)
  for (let i = 0; i < curves.length; i++) for (let j = 0; j < curves.length; j++) {
    if (i === j || curves[j]!.t === 'circle') continue;
    for (const p of [curves[j]!.a!, curves[j]!.b!]) {
      const t = paramOn(curves[i]!, p);
      if (t === null) continue;
      const q = pointAt(curves[i]!, t);
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6) cuts[i]!.push(t);
    }
  }
  // vertices (merged by tolerance)
  const verts: Vec2[] = [];
  const vid = (p: Vec2) => {
    for (let i = 0; i < verts.length; i++) if (Math.hypot(verts[i]![0] - p[0], verts[i]![1] - p[1]) < 1e-6) return i;
    verts.push(p);
    return verts.length - 1;
  };
  const edges: Edge[] = [];
  const loners: Loop[] = [];
  curves.forEach((cv, i) => {
    const ts = [...new Set(cuts[i]!.map((t) => Math.round(t * 1e9) / 1e9))].sort((a, b) => a - b);
    if (cv.t === 'circle') {
      if (!ts.length) {
        loners.push(makeLoop([{ t: 'circle', c: cv.c!, r: cv.r!, src: cv.src }]));
        return;
      }
      ts.push(ts[0]! + 1);
    }
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k]!, t1 = ts[k + 1]!;
      if (t1 - t0 < 1e-9) continue;
      const a = pointAt(cv, t0 % 1), b = pointAt(cv, t1 >= 1 && cv.t === 'circle' ? t1 - 1 : t1);
      const u = vid(a), v = vid(b);
      if (cv.t === 'line') {
        if (u !== v) edges.push({ u, v, piece: { t: 'line', a: verts[u]!, b: verts[v]!, src: cv.src } });
      } else edges.push({ u, v, piece: { t: 'arc', a: verts[u]!, b: verts[v]!, c: cv.c!, r: cv.r!, ccw: true, src: cv.src } });
    }
  });
  // prune dangling edges
  let alive = edges.map(() => true);
  for (;;) {
    const deg = new Array(verts.length).fill(0);
    edges.forEach((e, i) => { if (alive[i]) { deg[e.u]++; deg[e.v]++; } });
    let changed = false;
    edges.forEach((e, i) => {
      if (alive[i] && (deg[e.u] < 2 || deg[e.v] < 2) && e.u !== e.v) { alive[i] = false; changed = true; }
    });
    if (!changed) break;
  }
  // half-edges, sorted CCW around each vertex
  interface Half { from: number; to: number; piece: Piece; dir: number; used: boolean }
  const halves: Half[] = [];
  edges.forEach((e, i) => {
    if (!alive[i]) return;
    halves.push({ from: e.u, to: e.v, piece: e.piece, dir: startDir(e.piece), used: false });
    const r = reversed(e.piece);
    halves.push({ from: e.v, to: e.u, piece: r, dir: startDir(r), used: false });
  });
  const out = new Map<number, number[]>();
  halves.forEach((h, i) => { const l = out.get(h.from) ?? []; l.push(i); out.set(h.from, l); });
  for (const l of out.values()) l.sort((a, b) => norm(halves[a]!.dir) - norm(halves[b]!.dir));
  const twin = (i: number) => (i % 2 === 0 ? i + 1 : i - 1);
  // a lone circle is both a face and (reversed) the outline of its component
  const loops: Loop[] = [...loners, ...loners.map((l) => ({ pieces: l.pieces, poly: [...l.poly].reverse(), area: -l.area }))];
  for (let i = 0; i < halves.length; i++) {
    if (halves[i]!.used) continue;
    const pieces: Piece[] = [];
    let h = i, guard = 0;
    while (!halves[h]!.used && guard++ < 10000) {
      halves[h]!.used = true;
      pieces.push(halves[h]!.piece);
      // next: around the end vertex, the half-edge just clockwise of our twin (keeps the face on the left)
      const list = out.get(halves[h]!.to)!;
      const k = list.indexOf(twin(h));
      h = list[(k - 1 + list.length) % list.length]!;
    }
    if (pieces.length) loops.push(makeLoop(pieces));
  }
  // positive loops are faces; negative ones are outer boundaries of components (become holes)
  const faces = loops.filter((l) => l.area > 1e-9);
  const holes = loops.filter((l) => l.area < -1e-9);
  const contains = (outer: Loop, inner: Loop) => inPoly(inner.poly[0]!, outer.poly) && inPoly(interiorPoint(inner.poly, []), outer.poly);
  const regions: Region[] = faces.map((f) => ({ outer: f, holes: [], inside: [0, 0], area: f.area, defaultOn: true }));
  for (const h of holes) {
    // the smallest face that contains this component (not itself: same poly, opposite orientation)
    let best: Region | null = null;
    for (const r of regions) {
      if (r.outer.area <= -h.area + 1e-9) continue;
      if (!contains(r.outer, { ...h, poly: [...h.poly] })) continue;
      if (!best || r.outer.area < best.outer.area) best = r;
    }
    if (best) {
      best.holes.push({ ...h, pieces: h.pieces.map(reversed).reverse(), poly: [...h.poly].reverse(), area: -h.area });
      best.area += h.area;
    }
  }
  // replace faceted ellipse / spline runs with their exact curve, so the 3D build is exact
  for (const r of regions) { exactify(r.outer, exact); for (const h of r.holes) exactify(h, exact); }
  for (const r of regions) r.inside = interiorPoint(r.outer.poly, r.holes.map((x) => x.poly));
  // even-odd: a region inside an odd number of other regions' outlines is a hole by default
  for (const r of regions) {
    let depth = 0;
    for (const o of regions) if (o !== r && o.outer.area > r.outer.area && inPoly(r.inside, o.outer.poly)) depth++;
    r.defaultOn = depth % 2 === 0;
  }
  return regions;
}
