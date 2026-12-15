// Where the copies of fill and table patterns go.
import { inPoly, splinePolyline, type Piece, type Region } from '../sketch/regions';
import type { SkEntity, Vec2 } from '../types';

export const MAX_INSTANCES = 2000;
const tooMany = () => new Error(`Too many instances (${MAX_INSTANCES} at most). Use a larger spacing.`);

const segDist = (p: Vec2, a: Vec2, b: Vec2) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
};

/** A polyline tracing an ellipse or spline piece (for approximate distance / extent in patterns). */
function piecePoly(q: Piece): Vec2[] {
  if (q.t === 'ellipse') {
    const cs = Math.cos(q.rot), sn = Math.sin(q.rot), out: Vec2[] = [];
    for (let i = 0; i <= 48; i++) { const th = (i / 48) * Math.PI * 2, x = q.rx * Math.cos(th), y = q.ry * Math.sin(th); out.push([q.c[0] + x * cs - y * sn, q.c[1] + x * sn + y * cs]); }
    return out;
  }
  if (q.t === 'spline') { const poly = splinePolyline(q.pts, q.closed); return q.closed ? [...poly, poly[0]!] : poly; }
  return [];
}

/** Exact distance from a point to a line, arc or circle of a sketch loop; approximate for ellipse / spline. */
export function pieceDist(p: Vec2, q: Piece): number {
  if (q.t === 'line') return segDist(p, q.a, q.b);
  if (q.t === 'ellipse' || q.t === 'spline') {
    const poly = piecePoly(q);
    let best = Infinity;
    for (let i = 0; i + 1 < poly.length; i++) best = Math.min(best, segDist(p, poly[i]!, poly[i + 1]!));
    return best;
  }
  const d = Math.abs(Math.hypot(p[0] - q.c[0], p[1] - q.c[1]) - q.r);
  if (q.t === 'circle') return d;
  const TAU = Math.PI * 2;
  const at = (x: Vec2) => Math.atan2(x[1] - q.c[1], x[0] - q.c[0]);
  const [from, to] = q.ccw ? [at(q.a), at(q.b)] : [at(q.b), at(q.a)];
  const turn = (v: number) => ((v % TAU) + TAU) % TAU;
  const sweep = turn(to - from) || TAU;
  if (turn(at(p) - from) <= sweep) return d;
  return Math.min(Math.hypot(p[0] - q.a[0], p[1] - q.a[1]), Math.hypot(p[0] - q.b[0], p[1] - q.b[1]));
}

const inside = (p: Vec2, regs: Region[], margin: number) =>
  regs.some((g) => {
    // points on the outline count only when no margin is asked for
    const edge = Math.min(...[g.outer, ...g.holes].flatMap((l) => l.pieces.map((q) => pieceDist(p, q))));
    if (edge < 1e-7) return margin <= 1e-7;
    return edge >= margin - 1e-7 && inPoly(p, g.outer.poly) && !g.holes.some((h) => inPoly(p, h.poly));
  });

/** Fill pattern: every place of the layout around `seed` that fits in the regions (the seed itself is left out). */
export function fillPlaces(regs: Region[], seed: Vec2, layout: 'grid' | 'hex' | 'rings', spacing: number, margin: number, angle: number): Vec2[] {
  if (!(spacing > 0.01)) throw new Error('The spacing must be larger than 0.01 mm.');
  if (!(margin >= 0)) throw new Error('The margin cannot be negative.');
  const all = regs.flatMap((g) => g.outer.pieces.flatMap((q): Vec2[] => (q.t === 'circle' || q.t === 'arc' ? [[q.c[0] - q.r, q.c[1] - q.r], [q.c[0] + q.r, q.c[1] + q.r], [q.c[0] - q.r, q.c[1] + q.r], [q.c[0] + q.r, q.c[1] - q.r]] : q.t === 'ellipse' || q.t === 'spline' ? piecePoly(q) : [q.a, q.b])));
  const ca = Math.cos(angle), sa = Math.sin(angle);
  const local = all.map((p): Vec2 => [(p[0] - seed[0]) * ca + (p[1] - seed[1]) * sa, (p[1] - seed[1]) * ca - (p[0] - seed[0]) * sa]);
  const world = (x: number, y: number): Vec2 => [seed[0] + x * ca - y * sa, seed[1] + x * sa + y * ca];
  const lo: Vec2 = [Math.min(...local.map((p) => p[0])), Math.min(...local.map((p) => p[1]))];
  const hi: Vec2 = [Math.max(...local.map((p) => p[0])), Math.max(...local.map((p) => p[1]))];
  const out: Vec2[] = [];
  const add = (x: number, y: number) => {
    const p = world(x, y);
    if (!inside(p, regs, margin)) return;
    out.push(p);
    if (out.length >= MAX_INSTANCES) throw tooMany();
  };
  if (layout === 'rings') {
    const far = Math.max(...local.map((p) => Math.hypot(p[0], p[1])));
    if (Math.PI * (far / spacing) ** 2 > 200_000) throw tooMany();
    for (let k = 1; k * spacing <= far + 1e-7; k++) {
      const n = Math.max(1, Math.floor(2 * Math.PI * k + 1e-9));
      for (let i = 0; i < n; i++) add(k * spacing * Math.cos((2 * Math.PI * i) / n), k * spacing * Math.sin((2 * Math.PI * i) / n));
    }
    return out;
  }
  const row = layout === 'hex' ? (spacing * Math.sqrt(3)) / 2 : spacing;
  const j0 = Math.floor(lo[1] / row) - 1, j1 = Math.ceil(hi[1] / row) + 1;
  const i0 = Math.floor(lo[0] / spacing) - 1, i1 = Math.ceil(hi[0] / spacing) + 1;
  if ((j1 - j0 + 1) * (i1 - i0 + 1) > 200_000) throw tooMany();
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      if (!i && !j) continue;
      add((i + (layout === 'hex' && j % 2 ? 0.5 : 0)) * spacing, j * row);
    }
  }
  return out;
}

/** Free points of a sketch (not the ends or centres of its curves). */
export function freePoints(ents: SkEntity[]): Vec2[] {
  const used = new Set<string>();
  for (const e of ents) {
    if (e.t === 'line') { used.add(e.a); used.add(e.b); }
    else if (e.t === 'arc') { used.add(e.a); used.add(e.b); used.add(e.c); }
    else if (e.t === 'circle') used.add(e.c);
  }
  return ents.filter((e) => e.t === 'point' && !used.has(e.id)).map((e): Vec2 => [(e as { x: number }).x, (e as { y: number }).y]);
}

/** Rows "X, Y, Z, angle" (an empty Z is null; later columns optional, formulas allowed, a heading row and # notes are skipped). */
export function tableRows(text: string, ev: (e: string) => number): Array<[number, number, number | null, number]> {
  const out: Array<[number, number, number | null, number]> = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const s = line.trim();
    if (!s || s.startsWith('#')) return;
    const sep = s.includes('\t') ? /\t/ : s.includes(';') ? /;/ : /,/;
    const cells = s.split(sep).map((c) => c.trim());
    if (cells.length > 4) throw new Error(`Row ${i + 1} has ${cells.length} values. Use X, Y, Z, angle.`);
    const vals: number[] = [];
    let bad = '';
    for (const c of cells) {
      try { vals.push(c === '' ? 0 : ev(c)); } catch (e) { bad ||= e instanceof Error ? e.message : String(e); }
    }
    // column names pasted from a spreadsheet
    if (bad && !vals.length && !out.length) return;
    if (bad) throw new Error(`Row ${i + 1}: ${bad}`);
    out.push([vals[0] ?? 0, vals[1] ?? 0, cells[2] ? vals[2]! : null, vals[3] ?? 0]);
    if (out.length >= MAX_INSTANCES) throw tooMany();
  });
  return out;
}
