// 2D drafting: entities, layers, snapping, editing (offset, trim, fillet, mirror …) and DXF in / out.
export type V = [number, number];
export type Ent =
  | { id: string; t: 'line'; layer: string; a: V; b: V }
  | { id: string; t: 'poly'; layer: string; pts: V[]; closed: boolean }
  | { id: string; t: 'circle'; layer: string; c: V; r: number }
  | { id: string; t: 'arc'; layer: string; c: V; r: number; a0: number; a1: number } // degrees, counter-clockwise from a0 to a1
  | { id: string; t: 'text'; layer: string; p: V; text: string; h: number; rot: number }
  | { id: string; t: 'dim'; layer: string; kind: 'aligned' | 'h' | 'v' | 'radius' | 'diameter'; a: V; b: V; off: number; text?: string }
  | { id: string; t: 'hatch'; layer: string; loop: V[]; holes?: V[][]; pattern: 'solid' | 'lines'; spacing: number; angle: number };
export interface Layer { name: string; color: string; visible: boolean; locked: boolean; lineType: 'continuous' | 'dashed' | 'center' }
export interface DraftDoc { ents: Ent[]; layers: Layer[]; current: string; units: 'mm'; dimSize: number }

let seq = 0;
export const eid = () => `e${Date.now().toString(36)}${(seq++).toString(36)}`;
export const newDraft = (): DraftDoc => ({ ents: [], layers: [{ name: '0', color: '#e8e4f0', visible: true, locked: false, lineType: 'continuous' }, { name: 'Dimensions', color: '#4dd1ff', visible: true, locked: false, lineType: 'continuous' }, { name: 'Centre lines', color: '#ffd166', visible: true, locked: false, lineType: 'center' }], current: '0', units: 'mm', dimSize: 3.5 });

const rad = (d: number) => (d * Math.PI) / 180, deg = (r: number) => (r * 180) / Math.PI;
export const dist = (a: V, b: V) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const norm360 = (a: number) => ((a % 360) + 360) % 360;
export const onArc = (e: { a0: number; a1: number }, ang: number) => { const s = norm360(e.a0), x = norm360(ang - s), span = norm360(e.a1 - s) || 360; return x <= span + 1e-9; };
export const arcPoint = (c: V, r: number, a: number): V => [c[0] + r * Math.cos(rad(a)), c[1] + r * Math.sin(rad(a))];

/** Straight pieces of an entity (arcs and circles in short steps). */
export function segments(e: Ent, step = 5): Array<[V, V]> {
  switch (e.t) {
    case 'line': return [[e.a, e.b]];
    case 'poly': { const s: Array<[V, V]> = []; for (let i = 0; i + 1 < e.pts.length; i++) s.push([e.pts[i]!, e.pts[i + 1]!]); if (e.closed && e.pts.length > 2) s.push([e.pts[e.pts.length - 1]!, e.pts[0]!]); return s; }
    case 'circle': case 'arc': {
      const a0 = e.t === 'arc' ? e.a0 : 0, span = e.t === 'arc' ? norm360(e.a1 - e.a0) || 360 : 360, n = Math.max(8, Math.ceil(span / step)), s: Array<[V, V]> = [];
      for (let i = 0; i < n; i++) s.push([arcPoint(e.c, e.r, a0 + (span * i) / n), arcPoint(e.c, e.r, a0 + (span * (i + 1)) / n)]);
      return s;
    }
    case 'hatch': return e.loop.map((p, i) => [p, e.loop[(i + 1) % e.loop.length]!] as [V, V]);
    default: return [];
  }
}
export function bbox(ents: Ent[]): { lo: V; hi: V } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (p: V) => { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); };
  for (const e of ents) { if (e.t === 'text') add(e.p); else if (e.t === 'dim') { add(e.a); add(e.b); for (const q of dimLine(e)) add(q); } else for (const [a, b] of segments(e, 15)) { add(a); add(b); } }
  return Number.isFinite(x0) ? { lo: [x0, y0], hi: [x1, y1] } : null;
}

// ---------------------------------------------------------------- picking and snapping

const segDist = (p: V, a: V, b: V) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t); };
export function distanceTo(e: Ent, p: V): number {
  if (e.t === 'circle') return Math.abs(dist(p, e.c) - e.r);
  if (e.t === 'arc') { const a = deg(Math.atan2(p[1] - e.c[1], p[0] - e.c[0])); return onArc(e, a) ? Math.abs(dist(p, e.c) - e.r) : Math.min(dist(p, arcPoint(e.c, e.r, e.a0)), dist(p, arcPoint(e.c, e.r, e.a1))); }
  if (e.t === 'text') return dist(p, e.p) - e.h * Math.max(1, e.text.length * 0.3);
  if (e.t === 'dim') return Math.min(segDist(p, e.a, e.b), dist(p, dimLine(e)[0]), dist(p, dimLine(e)[1]));
  return Math.min(Infinity, ...segments(e).map(([a, b]) => segDist(p, a, b)));
}
export function pick(doc: DraftDoc, p: V, tol: number): Ent | null {
  let best: Ent | null = null, bd = tol;
  for (const e of doc.ents) { const L = doc.layers.find((l) => l.name === e.layer); if (L && (!L.visible || L.locked)) continue; const d = distanceTo(e, p); if (d < bd) { bd = d; best = e; } }
  return best;
}

export type SnapKind = 'end' | 'mid' | 'center' | 'intersection' | 'grid' | 'quadrant' | 'nearest';
export function snapPoint(doc: DraftDoc, p: V, tol: number, grid: number, kinds: Set<SnapKind>): { p: V; kind: SnapKind | null } {
  let best: V | null = null, bk: SnapKind | null = null, bd = tol;
  const consider = (q: V, k: SnapKind) => { const d = dist(p, q); if (d < bd) { bd = d; best = q; bk = k; } };
  const near = doc.ents.filter((e) => { const L = doc.layers.find((l) => l.name === e.layer); return (!L || L.visible) && distanceTo(e, p) < tol * 4; });
  for (const e of near) {
    if (kinds.has('end')) { if (e.t === 'line') { consider(e.a, 'end'); consider(e.b, 'end'); } if (e.t === 'poly') e.pts.forEach((q) => consider(q, 'end')); if (e.t === 'arc') { consider(arcPoint(e.c, e.r, e.a0), 'end'); consider(arcPoint(e.c, e.r, e.a1), 'end'); } }
    if (kinds.has('mid')) { if (e.t === 'line') consider([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], 'mid'); if (e.t === 'poly') segments(e).forEach(([a, b]) => consider([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 'mid')); }
    if (kinds.has('center') && (e.t === 'circle' || e.t === 'arc')) consider(e.c, 'center');
    if (kinds.has('quadrant') && e.t === 'circle') for (const a of [0, 90, 180, 270]) consider(arcPoint(e.c, e.r, a), 'quadrant');
  }
  if (kinds.has('intersection')) for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) for (const q of intersect(near[i]!, near[j]!)) consider(q, 'intersection');
  if (!best && kinds.has('nearest')) for (const e of near) if (e.t === 'line' || e.t === 'poly') for (const [a, b] of segments(e)) { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; consider([a[0] + dx * t, a[1] + dy * t], 'nearest'); }
  if (best) return { p: best, kind: bk };
  if (kinds.has('grid') && grid > 0) return { p: [Math.round(p[0] / grid) * grid, Math.round(p[1] / grid) * grid], kind: 'grid' };
  return { p, kind: null };
}

// ---------------------------------------------------------------- intersections

function segSeg(a: V, b: V, c: V, d: V, inf = false): V | null {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]], den = r[0]! * s[1]! - r[1]! * s[0]!;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * s[1]! - (c[1] - a[1]) * s[0]!) / den, u = ((c[0] - a[0]) * r[1]! - (c[1] - a[1]) * r[0]!) / den;
  if (!inf && (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9)) return null;
  return [a[0] + r[0]! * t, a[1] + r[1]! * t];
}
function segCircle(a: V, b: V, c: V, R: number): V[] {
  const dx = b[0] - a[0], dy = b[1] - a[1], fx = a[0] - c[0], fy = a[1] - c[1], A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - R * R, D = B * B - 4 * A * C;
  if (D < 0 || A < 1e-18) return [];
  const out: V[] = [];
  for (const s of [-1, 1]) { const t = (-B + s * Math.sqrt(D)) / (2 * A); if (t >= -1e-9 && t <= 1 + 1e-9) out.push([a[0] + dx * t, a[1] + dy * t]); }
  return out;
}
function circleCircle(c1: V, r1: number, c2: V, r2: number): V[] {
  const d = dist(c1, c2);
  if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const m: V = [c1[0] + ((c2[0] - c1[0]) * a) / d, c1[1] + ((c2[1] - c1[1]) * a) / d];
  return [[m[0] + (h * (c2[1] - c1[1])) / d, m[1] - (h * (c2[0] - c1[0])) / d], [m[0] - (h * (c2[1] - c1[1])) / d, m[1] + (h * (c2[0] - c1[0])) / d]];
}
const roundish = (e: Ent): e is Extract<Ent, { t: 'circle' | 'arc' }> => e.t === 'circle' || e.t === 'arc';
const keepOn = (e: Ent, q: V) => e.t !== 'arc' || onArc(e, deg(Math.atan2(q[1] - e.c[1], q[0] - e.c[0])));
export function intersect(e: Ent, f: Ent): V[] {
  if (roundish(e) && roundish(f)) return circleCircle(e.c, e.r, f.c, f.r).filter((q) => keepOn(e, q) && keepOn(f, q));
  if (roundish(e) || roundish(f)) { const [c, s] = roundish(e) ? [e, f] : [f as Extract<Ent, { t: 'circle' | 'arc' }>, e]; return segments(s).flatMap(([a, b]) => segCircle(a, b, c.c, c.r)).filter((q) => keepOn(c, q)); }
  const out: V[] = [];
  for (const [a, b] of segments(e)) for (const [c, d] of segments(f)) { const q = segSeg(a, b, c, d); if (q) out.push(q); }
  return out;
}

// ---------------------------------------------------------------- editing

export function moveEnt(e: Ent, dx: number, dy: number): Ent {
  const m = (p: V): V => [p[0] + dx, p[1] + dy];
  switch (e.t) {
    case 'line': return { ...e, a: m(e.a), b: m(e.b) };
    case 'poly': return { ...e, pts: e.pts.map(m) };
    case 'circle': case 'arc': return { ...e, c: m(e.c) };
    case 'text': return { ...e, p: m(e.p) };
    case 'dim': return { ...e, a: m(e.a), b: m(e.b) };
    case 'hatch': return { ...e, loop: e.loop.map(m) };
  }
}
export function rotateEnt(e: Ent, c: V, ang: number): Ent {
  const co = Math.cos(rad(ang)), si = Math.sin(rad(ang)), r = (p: V): V => [c[0] + (p[0] - c[0]) * co - (p[1] - c[1]) * si, c[1] + (p[0] - c[0]) * si + (p[1] - c[1]) * co];
  switch (e.t) {
    case 'line': return { ...e, a: r(e.a), b: r(e.b) };
    case 'poly': return { ...e, pts: e.pts.map(r) };
    case 'circle': return { ...e, c: r(e.c) };
    case 'arc': return { ...e, c: r(e.c), a0: e.a0 + ang, a1: e.a1 + ang };
    case 'text': return { ...e, p: r(e.p), rot: e.rot + ang };
    case 'dim': return { ...e, a: r(e.a), b: r(e.b) };
    case 'hatch': return { ...e, loop: e.loop.map(r), angle: e.angle + ang };
  }
}
export function scaleEnt(e: Ent, c: V, k: number): Ent {
  const s = (p: V): V => [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k];
  switch (e.t) {
    case 'line': return { ...e, a: s(e.a), b: s(e.b) };
    case 'poly': return { ...e, pts: e.pts.map(s) };
    case 'circle': case 'arc': return { ...e, c: s(e.c), r: e.r * k };
    case 'text': return { ...e, p: s(e.p), h: e.h * k };
    case 'dim': return { ...e, a: s(e.a), b: s(e.b), off: e.off * k };
    case 'hatch': return { ...e, loop: e.loop.map(s), spacing: e.spacing * k };
  }
}
/** Mirror about the line through a and b. */
export function mirrorEnt(e: Ent, a: V, b: V): Ent {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy || 1;
  const m = (p: V): V => { const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l, fx = a[0] + dx * t, fy = a[1] + dy * t; return [2 * fx - p[0], 2 * fy - p[1]]; };
  const ang = deg(Math.atan2(dy, dx));
  switch (e.t) {
    case 'line': return { ...e, id: eid(), a: m(e.a), b: m(e.b) };
    case 'poly': return { ...e, id: eid(), pts: e.pts.map(m) };
    case 'circle': return { ...e, id: eid(), c: m(e.c) };
    case 'arc': return { ...e, id: eid(), c: m(e.c), a0: 2 * ang - e.a1, a1: 2 * ang - e.a0 };
    case 'text': return { ...e, id: eid(), p: m(e.p) };
    case 'dim': return { ...e, id: eid(), a: m(e.a), b: m(e.b) };
    case 'hatch': return { ...e, id: eid(), loop: e.loop.map(m) };
  }
}
/** A parallel copy at distance d, on the side of point `side`. */
export function offsetEnt(e: Ent, d: number, side: V): Ent | null {
  if (e.t === 'circle' || e.t === 'arc') { const out = dist(side, e.c) > e.r; const r = e.r + (out ? d : -d); return r > 1e-9 ? { ...e, id: eid(), r } : null; }
  if (e.t === 'line') { const dx = e.b[0] - e.a[0], dy = e.b[1] - e.a[1], l = Math.hypot(dx, dy) || 1; let nx = -dy / l, ny = dx / l; if ((side[0] - e.a[0]) * nx + (side[1] - e.a[1]) * ny < 0) { nx = -nx; ny = -ny; } return { ...e, id: eid(), a: [e.a[0] + nx * d, e.a[1] + ny * d], b: [e.b[0] + nx * d, e.b[1] + ny * d] }; }
  if (e.t === 'poly') {
    const P = e.pts, n = P.length;
    if (n < 2) return null;
    // the side: positive offset is to the left of the drawing direction
    const segN = (i: number): V => { const a = P[i]!, b = P[(i + 1) % n]!, l = dist(a, b) || 1; return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]; };
    let best = 0, bd = Infinity;
    for (let i = 0; i < (e.closed ? n : n - 1); i++) { const dd = segDist(side, P[i]!, P[(i + 1) % n]!); if (dd < bd) { bd = dd; best = i; } }
    const nb = segN(best), s = (side[0] - P[best]![0]) * nb[0] + (side[1] - P[best]![1]) * nb[1] >= 0 ? 1 : -1;
    const lines: Array<[V, V]> = [];
    const segs = e.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) { const nn = segN(i), a = P[i]!, b = P[(i + 1) % n]!; lines.push([[a[0] + nn[0] * d * s, a[1] + nn[1] * d * s], [b[0] + nn[0] * d * s, b[1] + nn[1] * d * s]]); }
    const pts: V[] = [];
    for (let i = 0; i < segs; i++) {
      if (!e.closed && i === 0) { pts.push(lines[0]![0]); continue; }
      const prev = lines[(i - 1 + segs) % segs]!, cur = lines[i]!;
      pts.push(segSeg(prev[0], prev[1], cur[0], cur[1], true) ?? cur[0]);
    }
    if (!e.closed) pts.push(lines[segs - 1]![1]);
    return { ...e, id: eid(), pts };
  }
  return null;
}
/** Cuts away the piece of a line, arc or circle between the nearest crossings around the clicked point. */
export function trimEnt(doc: DraftDoc, e: Ent, at: V): Ent[] | null {
  const others = doc.ents.filter((f) => f.id !== e.id && f.t !== 'text' && f.t !== 'dim');
  const cuts = others.flatMap((f) => intersect(e, f));
  if (e.t === 'line') {
    const L = dist(e.a, e.b); if (L < 1e-9) return null;
    const tOf = (q: V) => ((q[0] - e.a[0]) * (e.b[0] - e.a[0]) + (q[1] - e.a[1]) * (e.b[1] - e.a[1])) / (L * L);
    const ts = cuts.map(tOf).filter((t) => t > 1e-6 && t < 1 - 1e-6).sort((a, b) => a - b), t = tOf(at);
    if (!ts.length) return [];
    const lo = [...ts].reverse().find((x) => x < t) ?? 0, hi = ts.find((x) => x > t) ?? 1;
    const P = (x: number): V => [e.a[0] + (e.b[0] - e.a[0]) * x, e.a[1] + (e.b[1] - e.a[1]) * x];
    const out: Ent[] = [];
    if (lo > 1e-9) out.push({ ...e, id: eid(), b: P(lo) });
    if (hi < 1 - 1e-9) out.push({ ...e, id: eid(), a: P(hi) });
    return out;
  }
  if (e.t === 'circle' || e.t === 'arc') {
    const angs = cuts.map((q) => norm360(deg(Math.atan2(q[1] - e.c[1], q[0] - e.c[0])))).sort((a, b) => a - b);
    if (!angs.length || (e.t === 'circle' && angs.length < 2)) return e.t === 'circle' ? null : [];
    const a = norm360(deg(Math.atan2(at[1] - e.c[1], at[0] - e.c[0])));
    if (e.t === 'circle') { const hi = angs.find((x) => x > a) ?? angs[0]!, lo = [...angs].reverse().find((x) => x < a) ?? angs[angs.length - 1]!; return [{ id: eid(), t: 'arc', layer: e.layer, c: e.c, r: e.r, a0: hi, a1: lo }]; }
    const s = norm360(e.a0), rel = (x: number) => norm360(x - s), span = rel(e.a1) || 360, ra = rel(a);
    const inner = angs.map(rel).filter((x) => x > 1e-6 && x < span - 1e-6).sort((p, q) => p - q);
    const lo = [...inner].reverse().find((x) => x < ra) ?? 0, hi = inner.find((x) => x > ra) ?? span;
    const out: Ent[] = [];
    if (lo > 1e-9) out.push({ ...e, id: eid(), a0: s, a1: s + lo });
    if (hi < span - 1e-9) out.push({ ...e, id: eid(), a0: s + hi, a1: s + span });
    return out;
  }
  return null;
}
/** Rounds the corner between two lines with radius r (the lines are shortened to the arc). */
export function filletLines(l1: Extract<Ent, { t: 'line' }>, l2: Extract<Ent, { t: 'line' }>, r: number, near1: V, near2: V): Ent[] | null {
  const X = segSeg(l1.a, l1.b, l2.a, l2.b, true);
  if (!X) return null;
  // the arm of each line that was clicked
  const far1 = dist(near1, l1.a) > dist(near1, l1.b) ? l1.a : l1.b; const keep1 = dist(X, l1.a) < dist(X, l1.b) ? l1.b : l1.a;
  const far2 = dist(near2, l2.a) > dist(near2, l2.b) ? l2.a : l2.b; const keep2 = dist(X, l2.a) < dist(X, l2.b) ? l2.b : l2.a;
  void far1; void far2;
  const u1: V = [(keep1[0] - X[0]) / dist(keep1, X), (keep1[1] - X[1]) / dist(keep1, X)], u2: V = [(keep2[0] - X[0]) / dist(keep2, X), (keep2[1] - X[1]) / dist(keep2, X)];
  const th = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
  if (th < 1e-6 || Math.PI - th < 1e-6) return null;
  const t = r / Math.tan(th / 2);
  if (t > dist(keep1, X) || t > dist(keep2, X)) return null;
  const p1: V = [X[0] + u1[0] * t, X[1] + u1[1] * t], p2: V = [X[0] + u2[0] * t, X[1] + u2[1] * t];
  const bis: V = [u1[0] + u2[0], u1[1] + u2[1]], bl = Math.hypot(...bis), h = r / Math.sin(th / 2);
  const c: V = [X[0] + (bis[0] / bl) * h, X[1] + (bis[1] / bl) * h];
  let a0 = deg(Math.atan2(p1[1] - c[1], p1[0] - c[0])), a1 = deg(Math.atan2(p2[1] - c[1], p2[0] - c[0]));
  if (norm360(a1 - a0) > 180) [a0, a1] = [a1, a0];
  return [{ ...l1, id: eid(), a: keep1, b: p1 }, { ...l2, id: eid(), a: keep2, b: p2 }, { id: eid(), t: 'arc', layer: l1.layer, c, r, a0, a1 }];
}

// ---------------------------------------------------------------- dimensions

/** The two ends of the dimension line. */
export function dimLine(e: Extract<Ent, { t: 'dim' }>): [V, V] {
  if (e.kind === 'radius' || e.kind === 'diameter') return [e.a, e.b];
  if (e.kind === 'h') { const y = Math.max(e.a[1], e.b[1]) + e.off; return [[e.a[0], y], [e.b[0], y]]; }
  if (e.kind === 'v') { const x = Math.max(e.a[0], e.b[0]) + e.off; return [[x, e.a[1]], [x, e.b[1]]]; }
  const L = dist(e.a, e.b) || 1, n: V = [-(e.b[1] - e.a[1]) / L, (e.b[0] - e.a[0]) / L];
  return [[e.a[0] + n[0] * e.off, e.a[1] + n[1] * e.off], [e.b[0] + n[0] * e.off, e.b[1] + n[1] * e.off]];
}
export function dimValue(e: Extract<Ent, { t: 'dim' }>): number {
  if (e.kind === 'h') return Math.abs(e.b[0] - e.a[0]);
  if (e.kind === 'v') return Math.abs(e.b[1] - e.a[1]);
  if (e.kind === 'diameter') return 2 * dist(e.a, e.b);
  return dist(e.a, e.b);
}
export const dimText = (e: Extract<Ent, { t: 'dim' }>) => e.text ?? `${e.kind === 'diameter' ? 'Ø' : e.kind === 'radius' ? 'R' : ''}${+dimValue(e).toFixed(2)}`;

// ---------------------------------------------------------------- closed shapes

/** Closed outlines (closed polylines, circles, and chains of lines and arcs that meet end to end). */
export function closedLoops(ents: Ent[], tol = 1e-3): V[][] {
  const loops: V[][] = [];
  const open: Array<V[]> = [];
  for (const e of ents) {
    if (e.t === 'circle') loops.push(segments(e, 3).map((s) => s[0]));
    else if (e.t === 'poly' && e.closed) loops.push(e.pts);
    else if (e.t === 'line') open.push([e.a, e.b]);
    else if (e.t === 'poly') open.push([...e.pts]);
    else if (e.t === 'arc') { const s = segments(e, 3); open.push([s[0]![0], ...s.map((x) => x[1])]); }
  }
  // join chains end to end
  while (open.length) {
    let chain = open.pop()!;
    let grown = true;
    while (grown) {
      grown = false;
      for (let i = 0; i < open.length; i++) {
        const c = open[i]!, h = chain[0]!, t = chain[chain.length - 1]!;
        if (dist(t, c[0]!) < tol) chain = [...chain, ...c.slice(1)];
        else if (dist(t, c[c.length - 1]!) < tol) chain = [...chain, ...[...c].reverse().slice(1)];
        else if (dist(h, c[c.length - 1]!) < tol) chain = [...c, ...chain.slice(1)];
        else if (dist(h, c[0]!) < tol) chain = [...[...c].reverse(), ...chain.slice(1)];
        else continue;
        open.splice(i, 1); grown = true; break;
      }
    }
    if (chain.length > 3 && dist(chain[0]!, chain[chain.length - 1]!) < tol) loops.push(chain.slice(0, -1));
  }
  return loops;
}
export const polyArea = (p: V[]) => p.reduce((a, q, i) => { const r = p[(i + 1) % p.length]!; return a + q[0] * r[1] - r[0] * q[1]; }, 0) / 2;

// ---------------------------------------------------------------- DXF

const ACI: Record<number, string> = { 1: '#ff0000', 2: '#ffff00', 3: '#00ff00', 4: '#00ffff', 5: '#0000ff', 6: '#ff00ff', 7: '#ffffff', 8: '#808080', 9: '#c0c0c0' };
const aciOf = (hex: string) => { const e = Object.entries(ACI).find(([, v]) => v.toLowerCase() === hex.toLowerCase()); return e ? +e[0] : 7; };

/** Reads a DXF drawing (R12 to 2018 text): lines, polylines, circles, arcs, ellipses, splines, text, inserted blocks. */
export function readDxf(text: string): DraftDoc {
  const L = text.split(/\r?\n/);
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < L.length; i += 2) pairs.push([parseInt(L[i]!.trim(), 10), L[i + 1]!.trim()]);
  if (!pairs.some(([c, v]) => c === 0 && v === 'SECTION')) throw new Error('This is not a DXF drawing (or it is a binary DXF; save it as text DXF).');
  const doc = newDraft();
  doc.layers = [];
  const layer = (n: string, color?: string) => { if (!doc.layers.some((l) => l.name === n)) doc.layers.push({ name: n, color: color ?? '#e8e4f0', visible: true, locked: false, lineType: 'continuous' }); return n; };
  const blocks = new Map<string, Ent[]>();
  let i = 0, section = '', inBlock: { name: string; ents: Ent[] } | null = null;
  const take = () => { const g: Array<[number, string]> = []; i++; while (i < pairs.length && pairs[i]![0] !== 0) g.push(pairs[i++]!); return g; };
  const num = (g: Array<[number, string]>, c: number, d = 0) => { const p = g.find((x) => x[0] === c); return p ? parseFloat(p[1]) : d; };
  const str = (g: Array<[number, string]>, c: number, d = '') => g.find((x) => x[0] === c)?.[1] ?? d;
  const all = (g: Array<[number, string]>, c: number) => g.filter((x) => x[0] === c).map((x) => parseFloat(x[1]));
  let poly: { layer: string; pts: V[]; closed: boolean } | null = null;
  const out = () => (inBlock ? inBlock.ents : doc.ents);
  while (i < pairs.length) {
    const [code, v] = pairs[i]!;
    if (code !== 0) { i++; continue; }
    if (v === 'SECTION') { const g = take(); section = str(g, 2); continue; }
    if (v === 'ENDSEC') { section = ''; i++; continue; }
    if (v === 'EOF') break;
    const g = take();
    if (section === 'TABLES' && v === 'LAYER') { const n = str(g, 2); if (n) layer(n, ACI[Math.abs(num(g, 62, 7))] ?? '#e8e4f0'); continue; }
    if (section === 'BLOCKS' && v === 'BLOCK') { inBlock = { name: str(g, 2), ents: [] }; continue; }
    if (section === 'BLOCKS' && v === 'ENDBLK') { if (inBlock) blocks.set(inBlock.name, inBlock.ents); inBlock = null; continue; }
    if (section !== 'ENTITIES' && section !== 'BLOCKS') continue;
    const ly = layer(str(g, 8, '0'));
    const P = (cx: number, cy: number): V => [num(g, cx), num(g, cy)];
    switch (v) {
      case 'LINE': out().push({ id: eid(), t: 'line', layer: ly, a: P(10, 20), b: P(11, 21) }); break;
      case 'CIRCLE': out().push({ id: eid(), t: 'circle', layer: ly, c: P(10, 20), r: num(g, 40) }); break;
      case 'ARC': out().push({ id: eid(), t: 'arc', layer: ly, c: P(10, 20), r: num(g, 40), a0: num(g, 50), a1: num(g, 51) }); break;
      case 'LWPOLYLINE': { const xs = all(g, 10), ys = all(g, 20); out().push({ id: eid(), t: 'poly', layer: ly, pts: xs.map((x, k) => [x, ys[k] ?? 0] as V), closed: (num(g, 70) & 1) === 1 }); break; }
      case 'POLYLINE': poly = { layer: ly, pts: [], closed: (num(g, 70) & 1) === 1 }; break;
      case 'VERTEX': if (poly) poly.pts.push(P(10, 20)); break;
      case 'SEQEND': if (poly) { out().push({ id: eid(), t: 'poly', ...poly }); poly = null; } break;
      case 'TEXT': case 'MTEXT': out().push({ id: eid(), t: 'text', layer: ly, p: P(10, 20), h: num(g, 40, 2.5), rot: num(g, 50), text: (g.filter((x) => x[0] === 3).map((x) => x[1]).join('') + str(g, 1)).replace(/\\P/g, ' ').replace(/\\[A-Za-z][^;]*;|[{}]/g, '') }); break;
      case 'ELLIPSE': {
        const c = P(10, 20), mx = num(g, 11), my = num(g, 21), ratio = num(g, 40, 1), t0 = num(g, 41, 0), t1 = num(g, 42, Math.PI * 2);
        const pts: V[] = [], n = 72, span = (t1 - t0 + Math.PI * 4) % (Math.PI * 2) || Math.PI * 2;
        for (let k = 0; k <= n; k++) { const t = t0 + (span * k) / n; pts.push([c[0] + mx * Math.cos(t) - my * ratio * Math.sin(t), c[1] + my * Math.cos(t) + mx * ratio * Math.sin(t)]); }
        out().push({ id: eid(), t: 'poly', layer: ly, pts, closed: Math.abs(span - Math.PI * 2) < 1e-6 });
        break;
      }
      case 'SPLINE': {
        // the fit points if given, otherwise the control points (a close outline of the curve)
        let xs = all(g, 11), ys = all(g, 21);
        if (xs.length < 2) { xs = all(g, 10); ys = all(g, 20); }
        if (xs.length >= 2) out().push({ id: eid(), t: 'poly', layer: ly, pts: xs.map((x, k) => [x, ys[k] ?? 0] as V), closed: (num(g, 70) & 1) === 1 });
        break;
      }
      case 'INSERT': {
        const ents = blocks.get(str(g, 2));
        if (!ents) break;
        const at = P(10, 20), sx = num(g, 41, 1), rot = num(g, 50);
        for (const e of ents) out().push(moveEnt(rotateEnt(scaleEnt({ ...e, id: eid() }, [0, 0], sx), [0, 0], rot), at[0], at[1]));
        break;
      }
      case 'SOLID': case 'HATCH': case 'DIMENSION': case 'POINT': break;
    }
  }
  if (!doc.layers.length) doc.layers = newDraft().layers;
  doc.current = doc.layers[0]!.name;
  return doc;
}

/** Writes the drawing as an R12 DXF, which every CAD program opens. */
export function writeDxf(doc: DraftDoc): string {
  const o: Array<string | number> = [0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, doc.layers.length];
  for (const l of doc.layers) o.push(0, 'LAYER', 2, l.name, 70, 0, 62, aciOf(l.color) * (l.visible ? 1 : -1), 6, l.lineType === 'continuous' ? 'CONTINUOUS' : l.lineType === 'dashed' ? 'DASHED' : 'CENTER');
  o.push(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  const f = (v: number) => +v.toFixed(6);
  for (const e of doc.ents) {
    switch (e.t) {
      case 'line': o.push(0, 'LINE', 8, e.layer, 10, f(e.a[0]), 20, f(e.a[1]), 30, 0, 11, f(e.b[0]), 21, f(e.b[1]), 31, 0); break;
      case 'circle': o.push(0, 'CIRCLE', 8, e.layer, 10, f(e.c[0]), 20, f(e.c[1]), 30, 0, 40, f(e.r)); break;
      case 'arc': o.push(0, 'ARC', 8, e.layer, 10, f(e.c[0]), 20, f(e.c[1]), 30, 0, 40, f(e.r), 50, f(norm360(e.a0)), 51, f(norm360(e.a1))); break;
      case 'poly': o.push(0, 'POLYLINE', 8, e.layer, 66, 1, 70, e.closed ? 1 : 0); for (const p of e.pts) o.push(0, 'VERTEX', 8, e.layer, 10, f(p[0]), 20, f(p[1]), 30, 0); o.push(0, 'SEQEND', 8, e.layer); break;
      case 'text': o.push(0, 'TEXT', 8, e.layer, 10, f(e.p[0]), 20, f(e.p[1]), 30, 0, 40, f(e.h), 1, e.text.replace(/[\r\n]+/g, ' '), 50, f(e.rot)); break;
      case 'hatch': o.push(0, 'POLYLINE', 8, e.layer, 66, 1, 70, 1); for (const p of e.loop) o.push(0, 'VERTEX', 8, e.layer, 10, f(p[0]), 20, f(p[1]), 30, 0); o.push(0, 'SEQEND', 8, e.layer); break;
      case 'dim': {
        // drawn out as lines and text (every program shows them the same)
        const [p, q] = dimLine(e);
        if (e.kind !== 'radius' && e.kind !== 'diameter') { o.push(0, 'LINE', 8, e.layer, 10, f(e.a[0]), 20, f(e.a[1]), 30, 0, 11, f(p[0]), 21, f(p[1]), 31, 0); o.push(0, 'LINE', 8, e.layer, 10, f(e.b[0]), 20, f(e.b[1]), 30, 0, 11, f(q[0]), 21, f(q[1]), 31, 0); }
        o.push(0, 'LINE', 8, e.layer, 10, f(p[0]), 20, f(p[1]), 30, 0, 11, f(q[0]), 21, f(q[1]), 31, 0);
        o.push(0, 'TEXT', 8, e.layer, 10, f((p[0] + q[0]) / 2), 20, f((p[1] + q[1]) / 2 + doc.dimSize * 0.3), 30, 0, 40, doc.dimSize, 1, dimText(e), 72, 1, 11, f((p[0] + q[0]) / 2), 21, f((p[1] + q[1]) / 2 + doc.dimSize * 0.3), 31, 0);
        break;
      }
    }
  }
  o.push(0, 'ENDSEC', 0, 'EOF');
  return o.join('\n') + '\n';
}

/** The drawing as SVG (y up in the drawing, down in SVG). */
export function writeSvg(doc: DraftDoc): string {
  const b = bbox(doc.ents) ?? { lo: [0, 0], hi: [100, 100] }, pad = 5, W = b.hi[0] - b.lo[0] + pad * 2, H = b.hi[1] - b.lo[1] + pad * 2;
  const X = (x: number) => +(x - b.lo[0] + pad).toFixed(4), Y = (y: number) => +(b.hi[1] - y + pad).toFixed(4);
  const col = (e: Ent) => doc.layers.find((l) => l.name === e.layer)?.color ?? '#000';
  const body: string[] = [];
  for (const e of doc.ents) {
    const L = doc.layers.find((l) => l.name === e.layer);
    if (L && !L.visible) continue;
    const c = col(e).toLowerCase() === '#e8e4f0' || col(e).toLowerCase() === '#ffffff' ? '#000' : col(e);
    const dash = L?.lineType === 'dashed' ? ' stroke-dasharray="3 1.5"' : L?.lineType === 'center' ? ' stroke-dasharray="6 1.5 1 1.5"' : '';
    if (e.t === 'text') body.push(`<text x="${X(e.p[0])}" y="${Y(e.p[1])}" font-size="${e.h}" fill="${c}" font-family="sans-serif" transform="rotate(${-e.rot} ${X(e.p[0])} ${Y(e.p[1])})">${e.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`);
    else if (e.t === 'dim') { const [p, q] = dimLine(e); body.push(`<g stroke="${c}" stroke-width="0.18" fill="none"><line x1="${X(p[0])}" y1="${Y(p[1])}" x2="${X(q[0])}" y2="${Y(q[1])}"/>${e.kind === 'radius' || e.kind === 'diameter' ? '' : `<line x1="${X(e.a[0])}" y1="${Y(e.a[1])}" x2="${X(p[0])}" y2="${Y(p[1])}"/><line x1="${X(e.b[0])}" y1="${Y(e.b[1])}" x2="${X(q[0])}" y2="${Y(q[1])}"/>`}</g><text x="${X((p[0] + q[0]) / 2)}" y="${Y((p[1] + q[1]) / 2) - 1}" font-size="${doc.dimSize}" text-anchor="middle" fill="${c}" font-family="sans-serif">${dimText(e)}</text>`); }
    else if (e.t === 'circle') body.push(`<circle cx="${X(e.c[0])}" cy="${Y(e.c[1])}" r="${e.r}" stroke="${c}" stroke-width="0.25" fill="none"${dash}/>`);
    else if (e.t === 'hatch') body.push(`<path fill-rule="evenodd" d="${[e.loop, ...(e.holes ?? [])].map((l) => 'M' + l.map((p) => `${X(p[0])},${Y(p[1])}`).join('L') + 'Z').join('')}" fill="${c}" fill-opacity="0.3" stroke="none"/>`);
    else body.push(`<polyline points="${segments(e, 3).map((s, k) => (k ? '' : `${X(s[0][0])},${Y(s[0][1])} `) + `${X(s[1][0])},${Y(s[1][1])}`).join(' ')}" stroke="${c}" stroke-width="0.25" fill="none"${dash}/>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${W.toFixed(3)}mm" height="${H.toFixed(3)}mm" viewBox="0 0 ${W.toFixed(3)} ${H.toFixed(3)}">\n${body.join('\n')}\n</svg>\n`;
}

/** AutoCAD-style typed points: "x,y", "@dx,dy" (from the last point) or "@length<angle". */
export function parsePoint(s: string, last: V | null): V | null {
  const t = s.trim().replace(/\s+/g, '');
  let m = /^(@)?(-?[\d.]+),(-?[\d.]+)$/.exec(t);
  if (m) { const x = +m[2]!, y = +m[3]!; if (!Number.isFinite(x) || !Number.isFinite(y)) return null; return m[1] ? (last ? [last[0] + x, last[1] + y] : null) : [x, y]; }
  m = /^@(-?[\d.]+)<(-?[\d.]+)$/.exec(t);
  if (m && last) { const l = +m[1]!, a = rad(+m[2]!); return [last[0] + l * Math.cos(a), last[1] + l * Math.sin(a)]; }
  return null;
}
