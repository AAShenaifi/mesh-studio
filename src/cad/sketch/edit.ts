import { cid, useCadStore } from '../cadStore';
import { configVariables } from '../config';
import { evalExpr, resolveVariables } from '../expr';
import type { Constraint, ConstraintType, SkArc, SkCircle, SkEntity, SkLine, SkPoint, SketchFeature, Vec2 } from '../types';
import { solveSketch, type SolveResult } from './solver';

/** The sketch being edited. */
export function activeSketch(): SketchFeature | null {
  const s = useCadStore.getState();
  if (s.mode.kind !== 'sketch') return null;
  const id = s.mode.id;
  return (s.doc.features.find((f) => f.id === id) as SketchFeature | undefined) ?? null;
}

export function dimValues(sk: SketchFeature): Record<string, number> {
  const { values } = resolveVariables(configVariables(useCadStore.getState().doc));
  const out: Record<string, number> = {};
  for (const c of sk.constraints) if (c.value !== undefined) {
    try { out[c.id] = evalExpr(c.value, values); } catch { out[c.id] = 0; }
  }
  return out;
}

export let lastSolve: SolveResult | null = null;

/** Solves and stores the sketch (one undo step). */
export function commitSketch(label: string, entities: SkEntity[], constraints: Constraint[], drag?: { point: string; to: Vec2 }, record = true) {
  const sk = activeSketch();
  if (!sk) return null;
  const next0 = { ...sk, entities, constraints };
  const res = solveSketch(entities, constraints, dimValues(next0), drag);
  lastSolve = res;
  const next = { ...next0, entities: res.entities };
  const s = useCadStore.getState();
  const doc = { ...s.doc, features: s.doc.features.map((f) => (f.id === sk.id ? next : f)) };
  if (record) s.setDoc(label, doc);
  else useCadStore.setState({ doc });
  return res;
}

export const pointsOf = (ents: SkEntity[]) => new Map(ents.filter((e): e is SkPoint => e.t === 'point').map((p) => [p.id, p]));

/** Ids of everything that uses a point (lines, arcs, circles). */
function users(ents: SkEntity[], pid: string) {
  return ents.filter((e) => (e.t === 'line' && (e.a === pid || e.b === pid)) || (e.t === 'arc' && (e.a === pid || e.b === pid || e.c === pid)) || (e.t === 'circle' && e.c === pid));
}

const near = (a: Vec2, b: Vec2, tol: number) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;

/** Nearest existing point within `tol` (screen-scaled sketch units). */
export function snapPoint(ents: SkEntity[], p: Vec2, tol: number): SkPoint | null {
  let best: SkPoint | null = null, bd = tol;
  for (const e of ents) if (e.t === 'point') {
    const d = Math.hypot(e.x - p[0], e.y - p[1]);
    if (d <= bd) { bd = d; best = e; }
  }
  return best;
}

/** Builder for adding geometry: reuses snapped points, collects constraints. */
export class Draft {
  ents: SkEntity[];
  cons: Constraint[];
  added: string[] = [];
  constructor(sk: SketchFeature, private tol: number, private construction: boolean) {
    this.ents = [...sk.entities];
    this.cons = [...sk.constraints];
  }
  point(p: Vec2, snap = true): string {
    if (snap) {
      const s = snapPoint(this.ents, p, this.tol);
      if (s) return s.id;
    }
    const id = cid('p');
    this.ents.push({ id, t: 'point', x: p[0], y: p[1] });
    this.added.push(id);
    return id;
  }
  line(a: string, b: string, auto = true): string {
    const id = cid('l');
    this.ents.push({ id, t: 'line', a, b, ...(this.construction ? { construction: true } : {}) });
    this.added.push(id);
    if (auto) {
      const P = pointsOf(this.ents);
      const pa = P.get(a)!, pb = P.get(b)!;
      const ang = Math.abs(Math.atan2(pb.y - pa.y, pb.x - pa.x) * 180 / Math.PI);
      if (Math.min(ang, 180 - ang) < 3) this.con('horizontal', [id]);
      else if (Math.abs(ang - 90) < 3) this.con('vertical', [id]);
    }
    return id;
  }
  circle(c: string, r: number): string {
    const id = cid('c');
    this.ents.push({ id, t: 'circle', c, r, ...(this.construction ? { construction: true } : {}) });
    this.added.push(id);
    return id;
  }
  arc(c: string, a: string, b: string): string {
    const id = cid('a');
    this.ents.push({ id, t: 'arc', c, a, b, ...(this.construction ? { construction: true } : {}) });
    this.added.push(id);
    return id;
  }
  ellipse(c: string, rx: number, ry: number, rot: number): string {
    const id = cid('el');
    this.ents.push({ id, t: 'ellipse', c, rx, ry, rot, ...(this.construction ? { construction: true } : {}) });
    this.added.push(id);
    return id;
  }
  spline(pts: string[], closed: boolean): string {
    const id = cid('sp');
    this.ents.push({ id, t: 'spline', pts, closed, ...(this.construction ? { construction: true } : {}) });
    this.added.push(id);
    return id;
  }
  con(type: ConstraintType, refs: string[], value?: string) {
    // no duplicates
    if (this.cons.some((c) => c.type === type && c.refs.join() === refs.join())) return;
    this.cons.push({ id: cid('k'), type, refs, ...(value !== undefined ? { value } : {}) });
  }
  commit(label: string) {
    return commitSketch(label, this.ents, this.cons);
  }
}

export function draft(tol: number): Draft | null {
  const sk = activeSketch();
  if (!sk) return null;
  return new Draft(sk, tol, useCadStore.getState().construction);
}

export function addRect(p: Vec2, q: Vec2, tol: number): string[] | undefined {
  const d = draft(tol);
  if (!d || Math.abs(p[0] - q[0]) < 1e-6 || Math.abs(p[1] - q[1]) < 1e-6) return;
  const a = d.point(p), b = d.point([q[0], p[1]]), c = d.point(q), e = d.point([p[0], q[1]]);
  const l1 = d.line(a, b, false), l2 = d.line(b, c, false), l3 = d.line(c, e, false), l4 = d.line(e, a, false);
  d.con('horizontal', [l1]); d.con('horizontal', [l3]); d.con('vertical', [l2]); d.con('vertical', [l4]);
  d.commit('Rectangle');
  return d.added;
}

export function addCenterRect(center: Vec2, corner: Vec2, tol: number): string[] | undefined {
  const dx = Math.abs(corner[0] - center[0]), dy = Math.abs(corner[1] - center[1]);
  const d = draft(tol);
  if (!d || dx < 1e-6 || dy < 1e-6) return;
  const c = d.point(center);
  const a = d.point([center[0] - dx, center[1] - dy], false), b = d.point([center[0] + dx, center[1] - dy], false), e = d.point([center[0] + dx, center[1] + dy], false), f = d.point([center[0] - dx, center[1] + dy], false);
  const l1 = d.line(a, b, false), l2 = d.line(b, e, false), l3 = d.line(e, f, false), l4 = d.line(f, a, false);
  d.con('horizontal', [l1]); d.con('horizontal', [l3]); d.con('vertical', [l2]); d.con('vertical', [l4]);
  // construction diagonal keeps the centre in the middle
  const save = (d as unknown as { construction: boolean }).construction;
  (d as unknown as { construction: boolean }).construction = true;
  const diag = d.line(a, e, false);
  (d as unknown as { construction: boolean }).construction = save;
  d.con('midpoint', [c, diag]);
  d.commit('Centre rectangle');
  return d.added;
}

export function addCircle(center: Vec2, r: number, tol: number): string[] | undefined {
  const d = draft(tol);
  if (!d || r < 1e-6) return;
  d.circle(d.point(center), r);
  d.commit('Circle');
  return d.added;
}

/** Arc through start, end and a third point. */
export function addArc3(a: Vec2, b: Vec2, m: Vec2, tol: number) {
  const c = circumcenter(a, m, b);
  const d = draft(tol);
  if (!d || !c) return;
  const ia = d.point(a), ib = d.point(b), ic = d.point(c, false);
  // counter-clockwise from a to b must pass through m
  const ang = (p: Vec2) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ccw = norm(ang(m) - ang(a)) < norm(ang(b) - ang(a));
  d.arc(ic, ccw ? ia : ib, ccw ? ib : ia);
  d.commit('Arc');
}

export function circumcenter(a: Vec2, b: Vec2, c: Vec2): Vec2 | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  return [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
}

export function addPolygon(center: Vec2, vertex: Vec2, sides: number, tol: number) {
  const r = Math.hypot(vertex[0] - center[0], vertex[1] - center[1]);
  const d = draft(tol);
  if (!d || r < 1e-6 || sides < 3) return;
  const c = d.point(center);
  const a0 = Math.atan2(vertex[1] - center[1], vertex[0] - center[0]);
  const ids: string[] = [];
  for (let i = 0; i < sides; i++) ids.push(d.point([center[0] + r * Math.cos(a0 + (i * 2 * Math.PI) / sides), center[1] + r * Math.sin(a0 + (i * 2 * Math.PI) / sides)], i === 0));
  const lines = ids.map((p, i) => d.line(p, ids[(i + 1) % sides]!, false));
  const save = (d as unknown as { construction: boolean }).construction;
  (d as unknown as { construction: boolean }).construction = true;
  const circ = d.circle(c, r);
  (d as unknown as { construction: boolean }).construction = save;
  for (const p of ids) d.con('pointOnCircle', [p, circ]);
  for (let i = 1; i < lines.length; i++) d.con('equal', [lines[0]!, lines[i]!]);
  d.commit(`${sides}-sided polygon`);
}

/** Slot: two arc ends joined by tangent lines. */
export function addSlot(c1: Vec2, c2: Vec2, r: number, tol: number) {
  const d = draft(tol);
  const L = Math.hypot(c2[0] - c1[0], c2[1] - c1[1]);
  if (!d || L < 1e-6 || r < 1e-6) return;
  const ux = (c2[0] - c1[0]) / L, uy = (c2[1] - c1[1]) / L;
  const nx = -uy * r, ny = ux * r;
  const a = d.point(c1), b = d.point(c2);
  const p1 = d.point([c1[0] + nx, c1[1] + ny], false), p2 = d.point([c2[0] + nx, c2[1] + ny], false);
  const p3 = d.point([c2[0] - nx, c2[1] - ny], false), p4 = d.point([c1[0] - nx, c1[1] - ny], false);
  const top = d.line(p1, p2, false), bot = d.line(p3, p4, false);
  const arc2 = d.arc(b, p3, p2), arc1 = d.arc(a, p1, p4);
  d.con('tangent', [top, arc1]); d.con('tangent', [top, arc2]); d.con('tangent', [bot, arc1]); d.con('tangent', [bot, arc2]);
  d.con('equal', [arc1, arc2]);
  d.commit('Slot');
}

/** Deletes entities (and what depends on them). */
export function deleteEntities(ids: string[]) {
  const sk = activeSketch();
  if (!sk || !ids.length) return;
  const kill = new Set(ids);
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of sk.entities) {
      if (kill.has(e.id)) continue;
      const refs = e.t === 'line' ? [e.a, e.b] : e.t === 'arc' ? [e.a, e.b, e.c] : e.t === 'circle' ? [e.c] : [];
      if (refs.some((r) => kill.has(r))) { kill.add(e.id); changed = true; }
    }
  }
  let ents = sk.entities.filter((e) => !kill.has(e.id) && !kill.has(`c:${e.id}`));
  // drop points nothing uses any more (unless they were standalone points the user drew)
  const usedPts = new Set<string>();
  for (const e of ents) {
    if (e.t === 'line') { usedPts.add(e.a); usedPts.add(e.b); }
    else if (e.t === 'arc') { usedPts.add(e.a); usedPts.add(e.b); usedPts.add(e.c); }
    else if (e.t === 'circle') usedPts.add(e.c);
  }
  const wasUsed = new Set<string>();
  for (const e of sk.entities) {
    if (e.t === 'line') { wasUsed.add(e.a); wasUsed.add(e.b); }
    else if (e.t === 'arc') { wasUsed.add(e.a); wasUsed.add(e.b); wasUsed.add(e.c); }
    else if (e.t === 'circle') wasUsed.add(e.c);
  }
  ents = ents.filter((e) => e.t !== 'point' || usedPts.has(e.id) || !wasUsed.has(e.id));
  const alive = new Set(ents.map((e) => e.id));
  const cons = sk.constraints.filter((c) => !kill.has(c.id) && c.refs.every((r) => alive.has(r)));
  commitSketch(`Delete ${ids.length}`, ents, cons);
  useCadStore.setState({ sketchSel: [] });
}

/** Adds a constraint between the selected entities, choosing the right type for what is selected. */
export function constrainSelection(type: ConstraintType): string | null {
  const sk = activeSketch();
  const sel = useCadStore.getState().sketchSel;
  if (!sk) return null;
  const ents = new Map(sk.entities.map((e) => [e.id, e]));
  const kinds = sel.map((id) => ents.get(id)?.t);
  const lines = sel.filter((id) => ents.get(id)?.t === 'line');
  const pts = sel.filter((id) => ents.get(id)?.t === 'point');
  const rounds = sel.filter((id) => ['circle', 'arc'].includes(ents.get(id)?.t ?? ''));
  const ellipses = sel.filter((id) => ents.get(id)?.t === 'ellipse');
  const splines = sel.filter((id) => ents.get(id)?.t === 'spline');
  const cons = [...sk.constraints];
  const add = (t: ConstraintType, refs: string[]) => cons.push({ id: cid('k'), type: t, refs });
  switch (type) {
    case 'horizontal':
    case 'vertical':
      if (lines.length) lines.forEach((l) => add(type, [l]));
      else if (ellipses.length) ellipses.forEach((e) => add(type, [e])); // orient each ellipse's major axis
      else if (pts.length === 2) add(type, pts);
      else return 'Select lines, an ellipse, or two points.';
      break;
    case 'coincident':
      if (pts.length === 2) add('coincident', pts);
      else if (pts.length === 1 && lines.length === 1) add('pointOnLine', [pts[0]!, lines[0]!]);
      else if (pts.length === 1 && rounds.length === 1) add('pointOnCircle', [pts[0]!, rounds[0]!]);
      else if (pts.length === 1 && ellipses.length === 1) add('pointOnEllipse', [pts[0]!, ellipses[0]!]);
      else if (pts.length === 1 && splines.length === 1) add('pointOnSpline', [pts[0]!, splines[0]!]);
      else return 'Select two points, or a point and a line / circle / ellipse / spline.';
      break;
    case 'parallel':
    case 'perpendicular':
    case 'collinear':
      if (lines.length < 2) return 'Select two lines.';
      for (let i = 1; i < lines.length; i++) add(type, [lines[0]!, lines[i]!]);
      break;
    case 'equal':
      if (lines.length >= 2) for (let i = 1; i < lines.length; i++) add('equal', [lines[0]!, lines[i]!]);
      else if (rounds.length >= 2) for (let i = 1; i < rounds.length; i++) add('equal', [rounds[0]!, rounds[i]!]);
      else if (ellipses.length >= 2) for (let i = 1; i < ellipses.length; i++) add('equal', [ellipses[0]!, ellipses[i]!]);
      else return 'Select two lines, two circles / arcs, or two ellipses.';
      break;
    case 'tangent':
      if (lines.length === 1 && ellipses.length === 1 && sel.length === 2) add('tangent', [lines[0]!, ellipses[0]!]);
      else if (sel.length === 2 && kinds.every((k) => k === 'line' || k === 'circle' || k === 'arc') && lines.length !== 2) add('tangent', sel);
      else return 'Select a line and a circle / arc / ellipse, or two circles / arcs.';
      break;
    case 'concentric': {
      const cc = [...rounds, ...ellipses];
      if (cc.length < 2) return 'Select two circles / arcs / ellipses.';
      add('concentric', [cc[0]!, cc[1]!]);
      break;
    }
    case 'midpoint':
      if (pts.length !== 1 || lines.length !== 1) return 'Select a point and a line.';
      add('midpoint', [pts[0]!, lines[0]!]);
      break;
    case 'fix':
      if (!sel.length) return 'Select what to fix.';
      sel.forEach((id) => add('fix', [id]));
      break;
    case 'symmetric':
      if (pts.length !== 2 || lines.length !== 1) return 'Select two points and the line of symmetry.';
      add('symmetric', [pts[0]!, pts[1]!, lines[0]!]);
      break;
    default:
      return 'Unsupported.';
  }
  const res = commitSketch(`Constraint: ${type}`, sk.entities, cons);
  if (res && !res.ok) return 'That constraint conflicts with the others (undo with Ctrl+Z).';
  return null;
}

/** The dimension a selection implies, with its current value. */
export function dimensionFor(sel: string[], sk: SketchFeature, mode: 'auto' | 'h' | 'v' = 'auto'): { type: ConstraintType; refs: string[]; current: number } | null {
  const ents = new Map(sk.entities.map((e) => [e.id, e]));
  const P = pointsOf(sk.entities);
  const get = (id: string) => ents.get(id);
  if (sel.length === 1) {
    const e = get(sel[0]!);
    if (e?.t === 'line') {
      const a = P.get(e.a)!, b = P.get(e.b)!;
      if (mode === 'h') return { type: 'hdistance', refs: [e.id], current: Math.abs(b.x - a.x) };
      if (mode === 'v') return { type: 'vdistance', refs: [e.id], current: Math.abs(b.y - a.y) };
      return { type: 'distance', refs: [e.id], current: Math.hypot(b.x - a.x, b.y - a.y) };
    }
    if (e?.t === 'circle') return { type: 'diameter', refs: [e.id], current: e.r * 2 };
    if (e?.t === 'arc') {
      const c = P.get(e.c)!, a = P.get(e.a)!;
      return { type: 'radius', refs: [e.id], current: Math.hypot(a.x - c.x, a.y - c.y) };
    }
    if (e?.t === 'ellipse') {
      // first dimension drives the major axis, a second one the minor axis
      const hasMajor = sk.constraints.some((k) => k.type === 'majorRadius' && k.refs[0] === e.id);
      return hasMajor
        ? { type: 'minorRadius', refs: [e.id], current: e.ry }
        : { type: 'majorRadius', refs: [e.id], current: e.rx };
    }
    return null;
  }
  if (sel.length === 2) {
    const [x, y] = [get(sel[0]!), get(sel[1]!)];
    if (!x || !y) return null;
    const cpt = (e: SkEntity): SkPoint | undefined => (e.t === 'point' ? e : e.t === 'circle' || e.t === 'arc' || e.t === 'ellipse' ? P.get(e.c) : undefined);
    if (x.t === 'line' && y.t === 'line') {
      const a1 = P.get(x.a)!, b1 = P.get(x.b)!, a2 = P.get(y.a)!, b2 = P.get(y.b)!;
      const d1 = [b1.x - a1.x, b1.y - a1.y], d2 = [b2.x - a2.x, b2.y - a2.y];
      const cr = d1[0]! * d2[1]! - d1[1]! * d2[0]!, dt = d1[0]! * d2[0]! + d1[1]! * d2[1]!;
      const ang = Math.abs(Math.atan2(cr, dt) * 180 / Math.PI);
      if (Math.min(ang, 180 - ang) < 0.5) {
        const n = Math.hypot(d2[0]!, d2[1]!);
        return { type: 'distance', refs: [x.id, y.id], current: Math.abs((d2[0]! * (a1.y - a2.y) - d2[1]! * (a1.x - a2.x)) / n) };
      }
      return { type: 'angle', refs: [x.id, y.id], current: Math.min(ang, 180 - ang) > 0 ? ang : 90 };
    }
    if ((x.t === 'line') !== (y.t === 'line')) {
      const line = (x.t === 'line' ? x : y) as SkLine;
      const other = x.t === 'line' ? y : x;
      const p = cpt(other);
      if (!p) return null;
      // a line's own end point (e.g. the label click landed on it): dimension the line's length
      if (p.id === line.a || p.id === line.b) return dimensionFor([line.id], sk, mode);
      const a = P.get(line.a)!, b = P.get(line.b)!;
      const d = [b.x - a.x, b.y - a.y];
      const n = Math.hypot(d[0]!, d[1]!);
      return { type: 'distance', refs: [p.id, line.id], current: Math.abs((d[0]! * (p.y - a.y) - d[1]! * (p.x - a.x)) / n) };
    }
    const p = cpt(x), q = cpt(y);
    if (p && q && p.id === q.id) {
      // a circle / arc and its own centre (the label click landed on the centre): size the curve,
      // never a zero-length distance from a point to itself, which can't be solved
      const curve = [x, y].find((e) => e.t === 'circle' || e.t === 'arc');
      return curve ? dimensionFor([curve.id], sk, mode) : null;
    }
    if (p && q) {
      if (mode === 'h') return { type: 'hdistance', refs: [p.id, q.id], current: Math.abs(q.x - p.x) };
      if (mode === 'v') return { type: 'vdistance', refs: [p.id, q.id], current: Math.abs(q.y - p.y) };
      return { type: 'distance', refs: [p.id, q.id], current: Math.hypot(q.x - p.x, q.y - p.y) };
    }
  }
  return null;
}

/** Checks a dimension value against the part's variables. */
function badValue(value: string): string | null {
  try {
    const v = evalExpr(value, resolveVariables(configVariables(useCadStore.getState().doc)).values);
    return v < 0 ? 'A dimension cannot be negative.' : null;
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return /Unknown name/.test(m) ? `${m}: add it under Variables first.` : m;
  }
}

export function addDimension(type: ConstraintType, refs: string[], value: string): string | null {
  const sk = activeSketch();
  if (!sk) return null;
  const bad = badValue(value);
  if (bad) return bad;
  const cons = [...sk.constraints, { id: cid('d'), type, refs, value }];
  // check first: a dimension the sketch can't meet is refused instead of breaking the sketch
  const trial = solveSketch(sk.entities, cons, dimValues({ ...sk, constraints: cons }));
  if (!trial.ok && solveSketch(sk.entities, sk.constraints, dimValues(sk)).ok) return 'That dimension conflicts with the sketch, so it was not added.';
  commitSketch('Dimension', sk.entities, cons);
  return null;
}

export function setDimension(id: string, value: string): string | null {
  const sk = activeSketch();
  if (!sk) return null;
  const bad = badValue(value);
  if (bad) return bad;
  const res = commitSketch('Edit dimension', sk.entities, sk.constraints.map((c) => (c.id === id ? { ...c, value } : c)));
  if (res && !res.ok) return 'The sketch cannot meet that value.';
  return null;
}

/** Rounds the corner at a point shared by two lines. */
export function filletCorner(pointId: string, r: number): string | null {
  const sk = activeSketch();
  if (!sk) return null;
  const P = pointsOf(sk.entities);
  const p = P.get(pointId);
  const ls = users(sk.entities, pointId).filter((e): e is SkLine => e.t === 'line');
  if (!p || ls.length !== 2) return 'Click a corner where exactly two lines meet.';
  const other = (l: SkLine) => P.get(l.a === pointId ? l.b : l.a)!;
  const A = other(ls[0]!), B = other(ls[1]!);
  const ua = [A.x - p.x, A.y - p.y], ub = [B.x - p.x, B.y - p.y];
  const la = Math.hypot(ua[0]!, ua[1]!), lb = Math.hypot(ub[0]!, ub[1]!);
  const na = [ua[0]! / la, ua[1]! / la], nb = [ub[0]! / lb, ub[1]! / lb];
  const theta = Math.acos(Math.max(-1, Math.min(1, na[0]! * nb[0]! + na[1]! * nb[1]!)));
  if (theta < 1e-3 || Math.PI - theta < 1e-3) return 'The lines are straight through.';
  const t = r / Math.tan(theta / 2);
  if (t > la || t > lb) return 'The radius is too big for these lines.';
  const bis = [na[0]! + nb[0]!, na[1]! + nb[1]!];
  const bl = Math.hypot(bis[0]!, bis[1]!);
  const cdist = r / Math.sin(theta / 2);
  const center: Vec2 = [p.x + (bis[0]! / bl) * cdist, p.y + (bis[1]! / bl) * cdist];
  const T1: Vec2 = [p.x + na[0]! * t, p.y + na[1]! * t], T2: Vec2 = [p.x + nb[0]! * t, p.y + nb[1]! * t];
  const t1 = cid('p'), t2 = cid('p'), c = cid('p'), arc = cid('a');
  // arc from T1 to T2, counter-clockwise if the turn from T1 to T2 around the centre is positive
  const cross = (T1[0] - center[0]) * (T2[1] - center[1]) - (T1[1] - center[1]) * (T2[0] - center[0]);
  const ents: SkEntity[] = sk.entities.filter((e) => e.id !== pointId).map((e) => {
    if (e.id === ls[0]!.id) return { ...e, ...(e.t === 'line' && e.a === pointId ? { a: t1 } : { b: t1 }) } as SkLine;
    if (e.id === ls[1]!.id) return { ...e, ...(e.t === 'line' && e.a === pointId ? { a: t2 } : { b: t2 }) } as SkLine;
    return e;
  });
  ents.push({ id: t1, t: 'point', x: T1[0], y: T1[1] }, { id: t2, t: 'point', x: T2[0], y: T2[1] }, { id: c, t: 'point', x: center[0], y: center[1] });
  ents.push({ id: arc, t: 'arc', c, a: cross > 0 ? t1 : t2, b: cross > 0 ? t2 : t1 } as SkArc);
  const cons = sk.constraints.filter((k) => !k.refs.includes(pointId));
  cons.push({ id: cid('k'), type: 'tangent', refs: [ls[0]!.id, arc] }, { id: cid('k'), type: 'tangent', refs: [ls[1]!.id, arc] }, { id: cid('d'), type: 'radius', refs: [arc], value: String(Number(r.toFixed(4))) });
  commitSketch('Sketch fillet', ents, cons);
  return null;
}

const TAU = 2 * Math.PI;
const normAng = (a: number) => ((a % TAU) + TAU) % TAU;

function arcSpan(arc: SkArc, P: Map<string, SkPoint>) {
  const c = P.get(arc.c)!, pa = P.get(arc.a)!, pb = P.get(arc.b)!;
  const r = Math.hypot(pa.x - c.x, pa.y - c.y);
  const a0 = Math.atan2(pa.y - c.y, pa.x - c.x);
  const a1 = Math.atan2(pb.y - c.y, pb.x - c.x);
  const sweep = normAng(a1 - a0) || TAU;
  return { c, r, a0, sweep };
}

function inArcSpan(ang: number, a0: number, sweep: number, eps = 1e-4): boolean {
  const rel = normAng(ang - a0);
  return rel <= sweep + eps || rel >= TAU - eps;
}

/** Drops endpoints of a removed entity that no remaining entity references. */
function pruneUnusedEndpoints(ents: SkEntity[], candidates: string[]): SkEntity[] {
  const used = new Set<string>();
  for (const e of ents) {
    if (e.t === 'line') { used.add(e.a); used.add(e.b); }
    else if (e.t === 'arc') { used.add(e.a); used.add(e.b); used.add(e.c); }
    else if (e.t === 'circle') used.add(e.c);
  }
  const candSet = new Set(candidates);
  return ents.filter((e) => e.t !== 'point' || !candSet.has(e.id) || used.has(e.id));
}

/** Trims a line, arc, or circle at its crossings with other curves: removes the piece under `at`. */
export function trimAt(entityId: string, at: Vec2): string | null {
  const sk = activeSketch();
  if (!sk) return null;
  const P = pointsOf(sk.entities);
  const target = sk.entities.find((e) => e.id === entityId);
  if (!target || target.t === 'point') return 'Trim works on lines, arcs, and circles.';
  if (target.t === 'ellipse' || target.t === 'spline') return 'Trim does not yet work on ellipses or splines.';

  if (target.t === 'line') {
    const a = P.get(target.a)!, b = P.get(target.b)!;
    const d: Vec2 = [b.x - a.x, b.y - a.y];
    const L2 = d[0] * d[0] + d[1] * d[1];
    if (L2 < 1e-12) return deleteEntities([entityId]), null;
    const rawTs: number[] = [0, 1];
    for (const e of sk.entities) {
      if (e.id === entityId || e.t === 'point') continue;
      if (e.t === 'ellipse' || e.t === 'spline') continue; // not used as a cutting curve yet
      if (e.t === 'line') {
        const c = P.get(e.a)!, f = P.get(e.b)!;
        const s: Vec2 = [f.x - c.x, f.y - c.y];
        const den = d[0] * s[1] - d[1] * s[0];
        if (Math.abs(den) < 1e-12) continue;
        const t = ((c.x - a.x) * s[1] - (c.y - a.y) * s[0]) / den;
        const u = ((c.x - a.x) * d[1] - (c.y - a.y) * d[0]) / den;
        if (t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) rawTs.push(t);
      } else {
        const c = P.get(e.c)!;
        const span = e.t === 'arc' ? arcSpan(e, P) : null;
        const r = span ? span.r : (e as SkCircle).r;
        const f: Vec2 = [a.x - c.x, a.y - c.y];
        const B = 2 * (f[0] * d[0] + f[1] * d[1]), C = f[0] ** 2 + f[1] ** 2 - r * r;
        const disc = B * B - 4 * L2 * C;
        if (disc < -1e-9) continue;
        const sq = Math.sqrt(Math.max(0, disc));
        for (const t of [(-B - sq) / (2 * L2), (-B + sq) / (2 * L2)]) {
          if (t <= 1e-6 || t >= 1 - 1e-6) continue;
          if (span) {
            const hx = a.x + d[0] * t, hy = a.y + d[1] * t;
            if (!inArcSpan(Math.atan2(hy - c.y, hx - c.x), span.a0, span.sweep)) continue;
          }
          rawTs.push(t);
        }
      }
    }
    rawTs.sort((x, y) => x - y);
    const ts: number[] = [];
    for (const t of rawTs) if (!ts.length || t - ts[ts.length - 1]! > 1e-5) ts.push(t);
    if (ts[ts.length - 1]! < 1 - 1e-5) ts.push(1);
    else ts[ts.length - 1] = 1;
    const tc = Math.max(0, Math.min(1, ((at[0] - a.x) * d[0] + (at[1] - a.y) * d[1]) / L2));
    let k = 0;
    while (k < ts.length - 2 && ts[k + 1]! < tc) k++;
    const t0 = ts[k]!, t1 = ts[k + 1]!;
    if (t0 === 0 && t1 === 1) return deleteEntities([entityId]), null;
    let ents = sk.entities.filter((e) => e.id !== entityId);
    const pt = (t: number): string => {
      const id = cid('p');
      ents.push({ id, t: 'point', x: a.x + d[0] * t, y: a.y + d[1] * t });
      return id;
    };
    if (t0 > 0) ents.push({ id: cid('l'), t: 'line', a: target.a, b: pt(t0), ...(target.construction ? { construction: true } : {}) });
    if (t1 < 1) ents.push({ id: cid('l'), t: 'line', a: pt(t1), b: target.b, ...(target.construction ? { construction: true } : {}) });
    ents = pruneUnusedEndpoints(ents, [target.a, target.b]);
    const alive = new Set(ents.map((e) => e.id));
    const cons = sk.constraints.filter((c) => !c.refs.includes(entityId) && c.refs.every((r) => alive.has(r)));
    commitSketch('Trim', ents, cons);
    return null;
  }

  // Arc or Circle trimming
  const isArc = target.t === 'arc';
  const span = isArc ? arcSpan(target, P) : null;
  const c = P.get(target.c)!;
  const r = span ? span.r : (target as SkCircle).r;
  if (r < 1e-9) return deleteEntities([entityId]), null;

  const hitAngles: number[] = [];
  for (const e of sk.entities) {
    if (e.id === entityId || e.t === 'point') continue;
    if (e.t === 'ellipse' || e.t === 'spline') continue; // not used as a cutting curve yet
    if (e.t === 'line') {
      const p1 = P.get(e.a)!, p2 = P.get(e.b)!;
      const d: Vec2 = [p2.x - p1.x, p2.y - p1.y];
      const L2 = d[0] * d[0] + d[1] * d[1];
      if (L2 < 1e-12) continue;
      const f: Vec2 = [p1.x - c.x, p1.y - c.y];
      const B = 2 * (f[0] * d[0] + f[1] * d[1]), C = f[0] ** 2 + f[1] ** 2 - r * r;
      const disc = B * B - 4 * L2 * C;
      if (disc < -1e-9) continue;
      const sq = Math.sqrt(Math.max(0, disc));
      for (const t of [(-B - sq) / (2 * L2), (-B + sq) / (2 * L2)]) {
        if (t < -1e-5 || t > 1 + 1e-5) continue;
        const hx = p1.x + d[0] * t, hy = p1.y + d[1] * t;
        hitAngles.push(Math.atan2(hy - c.y, hx - c.x));
      }
    } else {
      const c2 = P.get(e.c)!;
      const span2 = e.t === 'arc' ? arcSpan(e, P) : null;
      const r2 = span2 ? span2.r : (e as SkCircle).r;
      const dx = c2.x - c.x, dy = c2.y - c.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1e-9 || dist > r + r2 + 1e-5 || dist < Math.abs(r - r2) - 1e-5) continue;
      const aLen = (r * r - r2 * r2 + dist * dist) / (2 * dist);
      const h2 = r * r - aLen * aLen;
      if (h2 < -1e-7) continue;
      const h = Math.sqrt(Math.max(0, h2));
      const mx = c.x + (aLen * dx) / dist, my = c.y + (aLen * dy) / dist;
      const hits: Vec2[] = h < 1e-7
        ? [[mx, my]]
        : [[mx + (h * -dy) / dist, my + (h * dx) / dist], [mx - (h * -dy) / dist, my - (h * dx) / dist]];
      for (const [hx, hy] of hits) {
        if (span2 && !inArcSpan(Math.atan2(hy - c2.y, hx - c2.x), span2.a0, span2.sweep)) continue;
        hitAngles.push(Math.atan2(hy - c.y, hx - c.x));
      }
    }
  }

  if (isArc && span) {
    const rawUs: number[] = [0, span.sweep];
    for (const ang of hitAngles) {
      const u = normAng(ang - span.a0);
      if (u > 1e-4 && u < span.sweep - 1e-4) rawUs.push(u);
    }
    rawUs.sort((x, y) => x - y);
    const us: number[] = [];
    for (const u of rawUs) if (!us.length || u - us[us.length - 1]! > 1e-4) us.push(u);
    if (us[us.length - 1]! < span.sweep - 1e-4) us.push(span.sweep);
    else us[us.length - 1] = span.sweep;

    let uc = normAng(Math.atan2(at[1] - c.y, at[0] - c.x) - span.a0);
    if (uc > span.sweep) uc = uc - span.sweep < TAU - uc ? span.sweep : 0;
    let k = 0;
    while (k < us.length - 2 && us[k + 1]! < uc) k++;
    const u0 = us[k]!, u1 = us[k + 1]!;
    if (u0 <= 1e-4 && u1 >= span.sweep - 1e-4) return deleteEntities([entityId]), null;

    let ents = sk.entities.filter((e) => e.id !== entityId);
    const ptAt = (u: number): string => {
      const id = cid('p');
      const ang = span.a0 + u;
      ents.push({ id, t: 'point', x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) });
      return id;
    };
    if (u0 > 1e-4) ents.push({ id: cid('a'), t: 'arc', c: target.c, a: target.a, b: ptAt(u0), ...(target.construction ? { construction: true } : {}) });
    if (u1 < span.sweep - 1e-4) ents.push({ id: cid('a'), t: 'arc', c: target.c, a: ptAt(u1), b: target.b, ...(target.construction ? { construction: true } : {}) });
    ents = pruneUnusedEndpoints(ents, [target.a, target.b, target.c]);
    const alive = new Set(ents.map((e) => e.id));
    const cons = sk.constraints.filter((k2) => !k2.refs.includes(entityId) && k2.refs.every((ref) => alive.has(ref)));
    commitSketch('Trim', ents, cons);
    return null;
  }

  // Circle trimming: keep the complementary CCW arc after removing the clicked angular span
  const rawUs = hitAngles.map(normAng).sort((x, y) => x - y);
  const us: number[] = [];
  for (const u of rawUs) if (!us.length || u - us[us.length - 1]! > 1e-4) us.push(u);
  if (us.length >= 2 && TAU - us[us.length - 1]! + us[0]! < 1e-4) us.pop();
  if (us.length < 2) return deleteEntities([entityId]), null;

  const uc = normAng(Math.atan2(at[1] - c.y, at[0] - c.x));
  let k = us.length - 1;
  for (let i = 0; i < us.length - 1; i++) {
    if (uc >= us[i]! && uc < us[i + 1]!) { k = i; break; }
  }
  const uStart = us[(k + 1) % us.length]!;
  const uEnd = us[k]!;
  const ents = sk.entities.filter((e) => e.id !== entityId);
  const pStart = cid('p'), pEnd = cid('p');
  ents.push(
    { id: pStart, t: 'point', x: c.x + r * Math.cos(uStart), y: c.y + r * Math.sin(uStart) },
    { id: pEnd, t: 'point', x: c.x + r * Math.cos(uEnd), y: c.y + r * Math.sin(uEnd) },
    { id: cid('a'), t: 'arc', c: target.c, a: pStart, b: pEnd, ...(target.construction ? { construction: true } : {}) },
  );
  const cons = sk.constraints.filter((k2) => !k2.refs.includes(entityId));
  commitSketch('Trim', ents, cons);
  return null;
}

/** Points on the sketch for snapping to the origin. */
export function ensureOrigin(): void {
  /* the origin is drawn by the view; snapping to it creates a fixed point on demand */
}

export function toggleConstruction(ids: string[]) {
  const sk = activeSketch();
  if (!sk) return;
  commitSketch('Construction', sk.entities.map((e) => (ids.includes(e.id) && e.t !== 'point' ? { ...e, construction: !(e as SkLine).construction } : e)), sk.constraints);
}

export function near2(a: Vec2, b: Vec2, tol: number) {
  return near(a, b, tol);
}

export type { SkCircle };

/** A snap the cursor inferred while drawing (Onshape-style inferencing). */
export interface Inference {
  p: Vec2;
  kind: 'point' | 'center' | 'origin' | 'mid' | 'onLine' | 'onCircle' | 'align' | 'grid' | 'free';
  /** Existing point (point / center / origin) or the entity snapped to (mid / onLine / onCircle). */
  ref?: string;
}

/**
 * After a shape is added: the points that landed on a midpoint or on a curve get the matching constraint
 * (midpoint / point on line / point on circle), folded into the shape's own undo step.
 */
export function applyInferences(infs: Array<Inference | null | undefined>) {
  const sk = activeSketch();
  if (!sk) return;
  const cons = [...sk.constraints];
  const pts = sk.entities.filter((e): e is SkPoint => e.t === 'point');
  let added = false;
  for (const f of infs) {
    if (!f?.ref || (f.kind !== 'mid' && f.kind !== 'onLine' && f.kind !== 'onCircle')) continue;
    const ref = sk.entities.find((e) => e.id === f.ref);
    if (!ref) continue;
    const own = new Set(ref.t === 'line' ? [ref.a, ref.b] : ref.t === 'arc' ? [ref.a, ref.b, ref.c] : ref.t === 'circle' ? [ref.c] : []);
    const q = pts.find((e) => !own.has(e.id) && Math.hypot(e.x - f.p[0], e.y - f.p[1]) < 1e-6);
    if (!q) continue;
    const type: ConstraintType = f.kind === 'mid' ? 'midpoint' : f.kind === 'onLine' ? 'pointOnLine' : 'pointOnCircle';
    if (cons.some((c) => c.type === type && c.refs[0] === q.id && c.refs[1] === ref.id)) continue;
    cons.push({ id: cid('k'), type, refs: [q.id, ref.id] });
    added = true;
  }
  if (added) commitSketch('Inferred constraints', sk.entities, cons, undefined, false);
}
