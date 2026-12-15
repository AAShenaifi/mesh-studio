import type { Constraint, SkEntity, SkPoint, Vec2 } from '../types';

// Onshape-style sketch dimension graphics: what a dimension measures, where its label sits (the
// constraint's `label` offset from the measured geometry, so it follows the sketch), and the extension /
// dimension / leader lines with arrowheads that tie the label to the geometry.

type V2 = Vec2;
const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: V2, k: number): V2 => [a[0] * k, a[1] * k];
const dot = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1];
const len = (a: V2) => Math.hypot(a[0], a[1]);
const unit = (a: V2): V2 => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };

export type DimGeom =
  | { kind: 'linear'; a: V2; b: V2; u: V2; base: V2 }
  | { kind: 'radial'; diameter: boolean; c: V2; r: number; base: V2 }
  | { kind: 'angle'; o: V2; d1: V2; d2: V2; base: V2 };

/** What a dimension measures, in sketch coordinates (null if its references are gone). */
export function dimGeometry(c: Constraint, ents: Map<string, SkEntity>, P: Map<string, SkPoint>): DimGeom | null {
  const pt = (id: string): V2 | null => { const p = P.get(id); return p ? [p.x, p.y] : null; };
  const ent = (id: string) => ents.get(id);
  const centre = (id: string): V2 | null => {
    const e = ent(id);
    if (!e) return null;
    if (e.t === 'point') return [e.x, e.y];
    if (e.t === 'circle' || e.t === 'arc') return pt(e.c);
    return null;
  };
  const lineOf = (id: string): [V2, V2] | null => {
    const e = ent(id);
    if (e?.t !== 'line') return null;
    const a = pt(e.a), b = pt(e.b);
    return a && b ? [a, b] : null;
  };
  const foot = (p: V2, l: [V2, V2]): V2 => {
    const d = unit(sub(l[1], l[0]));
    return add(l[0], mul(d, dot(sub(p, l[0]), d)));
  };
  const linear = (a: V2, b: V2, u?: V2): DimGeom => ({ kind: 'linear', a, b, u: u ?? unit(sub(b, a)), base: mul(add(a, b), 0.5) });
  const r = c.refs;
  switch (c.type) {
    case 'distance': {
      if (r.length === 1) { const l = lineOf(r[0]!); return l ? linear(l[0], l[1]) : null; }
      const l0 = lineOf(r[0]!), l1 = lineOf(r[1]!);
      if (l0 && l1) return linear(l0[0], foot(l0[0], l1));
      if (l1) { const p = centre(r[0]!); return p ? linear(p, foot(p, l1)) : null; }
      if (l0) { const p = centre(r[1]!); return p ? linear(foot(p, l0), p) : null; }
      const a = centre(r[0]!), b = centre(r[1]!);
      return a && b ? linear(a, b) : null;
    }
    case 'hdistance':
    case 'vdistance': {
      let a: V2 | null, b: V2 | null;
      if (r.length === 1) { const l = lineOf(r[0]!); [a, b] = l ?? [null, null]; } else { a = centre(r[0]!); b = centre(r[1]!); }
      if (!a || !b) return null;
      return linear(a, b, c.type === 'hdistance' ? [1, 0] : [0, 1]);
    }
    case 'radius':
    case 'diameter': {
      const e = ent(r[0]!);
      if (!e || (e.t !== 'circle' && e.t !== 'arc')) return null;
      const cc = pt(e.c);
      if (!cc) return null;
      const rad = e.t === 'circle' ? e.r : (() => { const a = pt(e.a); return a ? len(sub(a, cc)) : 0; })();
      return { kind: 'radial', diameter: c.type === 'diameter', c: cc, r: rad, base: cc };
    }
    case 'angle': {
      const l1 = lineOf(r[0]!), l2 = lineOf(r[1]!);
      if (!l1 || !l2) return null;
      const d1 = unit(sub(l1[1], l1[0])), d2 = unit(sub(l2[1], l2[0]));
      const cr = d1[0] * d2[1] - d1[1] * d2[0];
      let o: V2;
      if (Math.abs(cr) < 1e-9) o = mul(add(add(l1[0], l1[1]), add(l2[0], l2[1])), 0.25);
      else {
        const t = ((l2[0][0] - l1[0][0]) * d2[1] - (l2[0][1] - l1[0][1]) * d2[0]) / cr;
        o = add(l1[0], mul(d1, t));
      }
      return { kind: 'angle', o, d1, d2, base: o };
    }
  }
  return null;
}

/** Default label offset (relative to `base`) when the user has not placed it. */
export function defaultLabel(g: DimGeom, s: number): V2 {
  if (g.kind === 'linear') { const n: V2 = [-g.u[1], g.u[0]]; return mul(n, s * 18); }
  if (g.kind === 'radial') return mul([Math.SQRT1_2, Math.SQRT1_2], g.r + s * 16);
  const bis = unit(add(g.d1, g.d2));
  return mul(len(bis) > 1e-6 ? bis : [g.d1[1], -g.d1[0]], s * 28);
}

/** Line segments (pairs of points) for a dimension with its label at `L` (absolute sketch coordinates). */
export function dimSegments(g: DimGeom, L: V2, s: number): V2[] {
  const out: V2[] = [];
  const seg = (a: V2, b: V2) => out.push(a, b);
  const arrow = (tip: V2, dir: V2) => {
    // dir points from the tip back along the line
    const d = unit(dir), n: V2 = [-d[1], d[0]], al = s * 7;
    seg(tip, add(tip, add(mul(d, al), mul(n, al * 0.38))));
    seg(tip, add(tip, sub(mul(d, al), mul(n, al * 0.38))));
  };
  if (g.kind === 'linear') {
    const u = g.u;
    const onDim = (p: V2): V2 => add(L, mul(u, dot(sub(p, L), u)));
    const fa = onDim(g.a), fb = onDim(g.b);
    for (const [p, f] of [[g.a, fa], [g.b, fb]] as Array<[V2, V2]>) {
      const v = sub(f, p);
      const l = len(v);
      if (l > s * 2) { const w = unit(v); seg(add(p, mul(w, s * 2)), add(f, mul(w, s * 4))); }
    }
    // dimension line, extended to a label placed outside the extension lines
    const ta = dot(sub(fa, L), u), tb = dot(sub(fb, L), u);
    const lo = Math.min(ta, tb, 0), hi = Math.max(ta, tb, 0);
    seg(add(L, mul(u, lo)), add(L, mul(u, hi)));
    const span = len(sub(fb, fa));
    if (span > 1e-9) { const d = unit(sub(fb, fa)); arrow(fa, d); arrow(fb, mul(d, -1)); }
    return out;
  }
  if (g.kind === 'radial') {
    let dir = sub(L, g.c);
    if (len(dir) < 1e-9) dir = [1, 0];
    const d = unit(dir);
    const p1 = add(g.c, mul(d, g.r));
    const far = len(sub(L, g.c)) > g.r ? L : p1;
    if (g.diameter) {
      const p0 = add(g.c, mul(d, -g.r));
      seg(p0, far);
      arrow(p1, mul(d, -1));
      arrow(p0, d);
    } else {
      seg(g.c, far);
      arrow(p1, mul(d, -1));
    }
    return out;
  }
  // angle: an arc between the two lines through the label, arrows at both ends
  const rr = Math.max(s * 6, len(sub(L, g.o)));
  const toward = sub(L, g.o);
  const d1 = dot(toward, g.d1) >= 0 ? g.d1 : mul(g.d1, -1);
  const d2 = dot(toward, g.d2) >= 0 ? g.d2 : mul(g.d2, -1);
  const a1 = Math.atan2(d1[1], d1[0]);
  let sweep = Math.atan2(d2[1], d2[0]) - a1;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  const n = 24;
  let prev: V2 = add(g.o, mul(d1, rr));
  for (let i = 1; i <= n; i++) {
    const a = a1 + (sweep * i) / n;
    const q: V2 = add(g.o, [Math.cos(a) * rr, Math.sin(a) * rr]);
    seg(prev, q);
    prev = q;
  }
  const t1: V2 = [-d1[1] * Math.sign(sweep || 1), d1[0] * Math.sign(sweep || 1)];
  arrow(add(g.o, mul(d1, rr)), t1);
  const e2: V2 = add(g.o, mul(d2, rr));
  const t2: V2 = [d2[1] * Math.sign(sweep || 1), -d2[0] * Math.sign(sweep || 1)];
  arrow(e2, t2);
  // short extensions along each line out to the arc
  seg(add(g.o, mul(d1, Math.min(rr * 0.6, rr - s * 3))), add(g.o, mul(d1, rr + s * 3)));
  seg(add(g.o, mul(d2, Math.min(rr * 0.6, rr - s * 3))), add(g.o, mul(d2, rr + s * 3)));
  return out;
}

/** Entities a dimension refers to (for highlighting what it measures). */
export function dimRefs(c: Constraint, ents: Map<string, SkEntity>): string[] {
  const out = new Set<string>();
  for (const id of c.refs) {
    out.add(id);
    const e = ents.get(id);
    if (e?.t === 'line') { out.add(e.a); out.add(e.b); }
    if (e?.t === 'circle' || e?.t === 'arc') out.add(e.c);
  }
  return [...out];
}

/** Measures the live geometric value of a dimension constraint (used for driven/reference dims). */
export function measureDim(c: Constraint, ents: Map<string, SkEntity>, P: Map<string, SkPoint>): number | null {
  const g = dimGeometry(c, ents, P);
  if (!g) return null;
  if (g.kind === 'linear') {
    const d = sub(g.b, g.a);
    return Math.abs(dot(d, g.u));
  }
  if (g.kind === 'radial') return g.diameter ? g.r * 2 : g.r;
  const cr = g.d1[0] * g.d2[1] - g.d1[1] * g.d2[0];
  const dt = g.d1[0] * g.d2[0] + g.d1[1] * g.d2[1];
  const ang = Math.abs((Math.atan2(cr, dt) * 180) / Math.PI);
  return ang > 180 ? 360 - ang : ang;
}
