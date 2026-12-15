import type { Constraint, SkArc, SkCircle, SkEntity, SkLine, SkPoint, Vec2 } from '../types';
import { splinePolyline } from './regions';

/**
 * Geometric constraint solver for 2D sketches (damped Gauss-Newton /
 * Levenberg-Marquardt with a numeric Jacobian). Unknowns are point
 * coordinates, circle radii, and ellipse semi-axes and rotation; arcs keep
 * their two ends at the same distance from the centre automatically. Points
 * referenced by a "fix" constraint are not moved.
 */

export interface SolveResult {
  entities: SkEntity[];
  ok: boolean;
  residual: number;
  /** Remaining degrees of freedom (0 = fully defined). */
  dof: number;
  /** Constraints that could not be met. */
  failed: string[];
  /** Entity ids that are fully constrained (0 local DOF). */
  constrained?: string[];
}

interface Ctx {
  pts: Map<string, number>; // point id → index of x in vars (y = +1)
  rad: Map<string, number>; // circle id → index of r
  erad: Map<string, number>; // ellipse id → index of rx (ry = +1)
  erot: Map<string, number>; // ellipse id → index of rotation (radians)
  ent: Map<string, SkEntity>;
}

const RAD = Math.PI / 180;

function lineOf(ctx: Ctx, id: string): SkLine | undefined {
  const e = ctx.ent.get(id);
  return e && e.t === 'line' ? e : undefined;
}

/** Residual functions for one constraint (each ≈ millimetres). */
function residuals(c: Constraint, ctx: Ctx, x: Float64Array, vals: Record<string, number>, out: number[]) {
  if (c.driven) return;
  const P = (id: string): [number, number] => {
    const i = ctx.pts.get(id);
    return i === undefined ? [0, 0] : [x[i]!, x[i + 1]!];
  };
  const R = (id: string): number => {
    const e = ctx.ent.get(id);
    if (!e) return 0;
    if (e.t === 'circle') return x[ctx.rad.get(id)!]!;
    if (e.t === 'arc') {
      const [cx, cy] = P(e.c), [ax, ay] = P(e.a);
      return Math.hypot(ax - cx, ay - cy);
    }
    return 0;
  };
  const C = (id: string): [number, number] => {
    const e = ctx.ent.get(id);
    return e && (e.t === 'circle' || e.t === 'arc' || e.t === 'ellipse') ? P(e.c) : P(id);
  };
  /** Ellipse semi-axes (rx, ry): the solver unknowns when free, else the entity's own values. */
  const ERAD = (id: string): [number, number] => {
    const e = ctx.ent.get(id);
    if (!e || e.t !== 'ellipse') return [0, 0];
    const i = ctx.erad.get(id);
    return i === undefined ? [e.rx, e.ry] : [x[i]!, x[i + 1]!];
  };
  /** Ellipse rotation (radians): the solver unknown when free, else the entity's own value. */
  const EROT = (id: string): number => {
    const e = ctx.ent.get(id);
    if (!e || e.t !== 'ellipse') return 0;
    const i = ctx.erot.get(id);
    return i === undefined ? e.rot : x[i]!;
  };
  /** Map a world point into an ellipse's unit frame, where the ellipse is the unit circle. */
  const toUnit = (eid: string, p: [number, number]): [number, number] => {
    const [cx, cy] = C(eid);
    const [rx, ry] = ERAD(eid);
    const rot = EROT(eid), cs = Math.cos(rot), sn = Math.sin(rot);
    const dx = p[0] - cx, dy = p[1] - cy;
    return [(dx * cs + dy * sn) / (rx || 1e-9), (-dx * sn + dy * cs) / (ry || 1e-9)];
  };
  /** "How far off the ellipse" value for a point, ≈ millimetres (0 = on the outline). */
  const ellipseResidual = (eid: string, p: [number, number]): number => {
    const e = ctx.ent.get(eid);
    if (!e || e.t !== 'ellipse') return 0;
    const [rx, ry] = ERAD(eid);
    const [u, v2] = toUnit(eid, p); // ellipse's own frame, scaled so the ellipse is the unit circle
    // implicit ellipse g = u^2 + v^2 - 1; distance-like residual g / |∇g| keeps it well scaled
    const g = u * u + v2 * v2 - 1;
    const gx = (2 * u) / (rx || 1e-9), gy = (2 * v2) / (ry || 1e-9);
    const grad = Math.hypot(gx, gy) || 1e-9;
    return g / grad; // ≈ signed distance to the outline
  };
  /** Tangency of a line to an ellipse: affine-map to the unit circle, distance from the centre = 1. */
  const tangentEllipse = (lid: string, eid: string): number => {
    const [a, b] = L(lid);
    const [rx, ry] = ERAD(eid);
    const A = toUnit(eid, a), B = toUnit(eid, b); // line in unit-circle space (tangency is affine-invariant)
    const d = [B[0] - A[0], B[1] - A[1]];
    const n = Math.hypot(d[0]!, d[1]!) || 1e-9;
    const dist = Math.abs((d[0]! * (0 - A[1]) - d[1]! * (0 - A[0])) / n); // origin-to-line distance in unit space
    return (dist - 1) * ((Math.abs(rx) + Math.abs(ry)) / 2 || 1); // back to ≈ length units
  };
  /** Nearest point (foot) on the spline's drawn (Catmull-Rom) polyline to p. */
  const splineFoot = (sid: string, p: [number, number]): [number, number] | null => {
    const e = ctx.ent.get(sid);
    if (!e || e.t !== 'spline' || e.pts.length < 2) return null;
    const poly = splinePolyline(e.pts.map((id) => P(id) as Vec2), !!e.closed);
    let best = Infinity, foot: [number, number] = p;
    for (let i = 0; i + 1 < poly.length; i++) {
      const a = poly[i]!, b = poly[i + 1]!;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy || 1e-12;
      let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const fx = a[0] + t * dx, fy = a[1] + t * dy;
      const d = Math.hypot(p[0] - fx, p[1] - fy);
      if (d < best) { best = d; foot = [fx, fy]; }
    }
    return foot;
  };
  const L = (id: string): [[number, number], [number, number]] => {
    const l = lineOf(ctx, id)!;
    return [P(l.a), P(l.b)];
  };
  const v = c.value !== undefined ? vals[c.id] ?? 0 : 0;
  const r = c.refs;
  const kind = (id: string) => ctx.ent.get(id)?.t;
  switch (c.type) {
    case 'coincident': {
      const [a, b] = [P(r[0]!), P(r[1]!)];
      out.push(a[0] - b[0], a[1] - b[1]);
      break;
    }
    case 'horizontal':
    case 'vertical': {
      if (kind(r[0]!) === 'ellipse') {
        // orient the ellipse's MAJOR axis horizontally / vertically
        const rot = EROT(r[0]!);
        const [rx, ry] = ERAD(r[0]!);
        const s = (Math.abs(rx) + Math.abs(ry)) / 2 || 1;
        // major-axis direction (cos rot, sin rot); horizontal → sin = 0, vertical → cos = 0
        out.push((c.type === 'horizontal' ? Math.sin(rot) : Math.cos(rot)) * s);
        break;
      }
      let a: [number, number], b: [number, number];
      if (kind(r[0]!) === 'line') [a, b] = L(r[0]!);
      else [a, b] = [P(r[0]!), P(r[1]!)];
      out.push(c.type === 'horizontal' ? a[1] - b[1] : a[0] - b[0]);
      break;
    }
    case 'parallel':
    case 'perpendicular': {
      const [a1, b1] = L(r[0]!), [a2, b2] = L(r[1]!);
      const d1 = [b1[0] - a1[0], b1[1] - a1[1]], d2 = [b2[0] - a2[0], b2[1] - a2[1]];
      const n1 = Math.hypot(d1[0]!, d1[1]!) || 1, n2 = Math.hypot(d2[0]!, d2[1]!) || 1;
      const s = (n1 + n2) / 2;
      const cross = (d1[0]! * d2[1]! - d1[1]! * d2[0]!) / (n1 * n2);
      const dot = (d1[0]! * d2[0]! + d1[1]! * d2[1]!) / (n1 * n2);
      out.push((c.type === 'parallel' ? cross : dot) * s);
      break;
    }
    case 'equal': {
      if (kind(r[0]!) === 'ellipse' && kind(r[1]!) === 'ellipse') {
        const [ax, ay] = ERAD(r[0]!), [bx, by] = ERAD(r[1]!);
        out.push(ax - bx, ay - by);
        break;
      }
      const len = (id: string) => {
        const k = kind(id);
        if (k === 'line') {
          const [a, b] = L(id);
          return Math.hypot(b[0] - a[0], b[1] - a[1]);
        }
        return R(id);
      };
      out.push(len(r[0]!) - len(r[1]!));
      break;
    }
    case 'tangent': {
      const [p, q] = r;
      if (kind(p!) === 'ellipse' || kind(q!) === 'ellipse') {
        // line tangent to an ellipse (the other ref must be a line)
        const eid = kind(p!) === 'ellipse' ? p! : q!;
        const lid = eid === p ? q! : p!;
        out.push(tangentEllipse(lid, eid));
      } else if (kind(p!) === 'line' || kind(q!) === 'line') {
        const lid = kind(p!) === 'line' ? p! : q!;
        const cid = lid === p ? q! : p!;
        const [a, b] = L(lid);
        const cc = C(cid);
        const d = [b[0] - a[0], b[1] - a[1]];
        const n = Math.hypot(d[0]!, d[1]!) || 1;
        const dist = Math.abs((d[0]! * (cc[1] - a[1]) - d[1]! * (cc[0] - a[0])) / n);
        out.push(dist - R(cid));
      } else {
        const c1 = C(p!), c2 = C(q!);
        const d = Math.hypot(c1[0] - c2[0], c1[1] - c2[1]);
        const r1 = R(p!), r2 = R(q!);
        const ext = d - (r1 + r2), int = d - Math.abs(r1 - r2);
        out.push(Math.abs(ext) < Math.abs(int) ? ext : int);
      }
      break;
    }
    case 'concentric': {
      const a = C(r[0]!), b = C(r[1]!);
      out.push(a[0] - b[0], a[1] - b[1]);
      break;
    }
    case 'midpoint': {
      const p = P(r[0]!);
      const [a, b] = L(r[1]!);
      out.push(p[0] - (a[0] + b[0]) / 2, p[1] - (a[1] + b[1]) / 2);
      break;
    }
    case 'pointOnLine': {
      const p = P(r[0]!);
      const [a, b] = L(r[1]!);
      const d = [b[0] - a[0], b[1] - a[1]];
      const n = Math.hypot(d[0]!, d[1]!) || 1;
      out.push((d[0]! * (p[1] - a[1]) - d[1]! * (p[0] - a[0])) / n);
      break;
    }
    case 'pointOnCircle': {
      const p = P(r[0]!), cc = C(r[1]!);
      out.push(Math.hypot(p[0] - cc[0], p[1] - cc[1]) - R(r[1]!));
      break;
    }
    case 'pointOnEllipse': {
      const eid = kind(r[0]!) === 'ellipse' ? r[0]! : r[1]!;
      const pid = eid === r[0] ? r[1]! : r[0]!;
      out.push(ellipseResidual(eid, P(pid)));
      break;
    }
    case 'pointOnSpline': {
      const sid = kind(r[0]!) === 'spline' ? r[0]! : r[1]!;
      const pid = sid === r[0] ? r[1]! : r[0]!;
      const p = P(pid), f = splineFoot(sid, p);
      if (f) out.push(p[0] - f[0], p[1] - f[1]); // drive the point onto the nearest curve point
      break;
    }
    case 'collinear': {
      const [a1, b1] = L(r[0]!), [a2, b2] = L(r[1]!);
      const d1 = [b1[0] - a1[0], b1[1] - a1[1]];
      const n1 = Math.hypot(d1[0]!, d1[1]!) || 1;
      out.push(
        (d1[0]! * (a2[1] - a1[1]) - d1[1]! * (a2[0] - a1[0])) / n1,
        (d1[0]! * (b2[1] - a1[1]) - d1[1]! * (b2[0] - a1[0])) / n1,
      );
      break;
    }
    case 'symmetric': {
      const p = P(r[0]!), q = P(r[1]!);
      const [a, b] = L(r[2]!);
      const d = [b[0] - a[0], b[1] - a[1]];
      const n = Math.hypot(d[0]!, d[1]!) || 1;
      const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      out.push((d[0]! * (m[1]! - a[1]) - d[1]! * (m[0]! - a[0])) / n, ((q[0] - p[0]) * d[0]! + (q[1] - p[1]) * d[1]!) / n);
      break;
    }
    case 'fix':
      break;
    case 'distance': {
      if (r.length === 1 && kind(r[0]!) === 'line') {
        const [a, b] = L(r[0]!);
        out.push(Math.hypot(b[0] - a[0], b[1] - a[1]) - v);
      } else if (kind(r[0]!) === 'line' && kind(r[1]!) === 'line') {
        // distance between parallel lines: from the first line's start to the second line
        const p = L(r[0]!)[0];
        const [a, b] = L(r[1]!);
        const d = [b[0] - a[0], b[1] - a[1]];
        const n = Math.hypot(d[0]!, d[1]!) || 1;
        out.push(Math.abs((d[0]! * (p[1] - a[1]) - d[1]! * (p[0] - a[0])) / n) - v);
      } else if (kind(r[1]!) === 'line') {
        const p = C(r[0]!);
        const [a, b] = L(r[1]!);
        const d = [b[0] - a[0], b[1] - a[1]];
        const n = Math.hypot(d[0]!, d[1]!) || 1;
        out.push(Math.abs((d[0]! * (p[1] - a[1]) - d[1]! * (p[0] - a[0])) / n) - v);
      } else if (kind(r[0]!) === 'line') {
        const p = C(r[1]!);
        const [a, b] = L(r[0]!);
        const d = [b[0] - a[0], b[1] - a[1]];
        const n = Math.hypot(d[0]!, d[1]!) || 1;
        out.push(Math.abs((d[0]! * (p[1] - a[1]) - d[1]! * (p[0] - a[0])) / n) - v);
      } else {
        const a = C(r[0]!), b = C(r[1]!);
        out.push(Math.hypot(b[0] - a[0], b[1] - a[1]) - v);
      }
      break;
    }
    case 'hdistance':
    case 'vdistance': {
      let a: [number, number], b: [number, number];
      if (r.length === 1 && kind(r[0]!) === 'line') [a, b] = L(r[0]!);
      else [a, b] = [C(r[0]!), C(r[1]!)];
      const k = c.type === 'hdistance' ? 0 : 1;
      out.push(Math.abs(b[k] - a[k]) - v);
      break;
    }
    case 'radius':
      out.push(R(r[0]!) - v);
      break;
    case 'diameter':
      out.push(2 * R(r[0]!) - v);
      break;
    case 'majorRadius':
      out.push(ERAD(r[0]!)[0] - v);
      break;
    case 'minorRadius':
      out.push(ERAD(r[0]!)[1] - v);
      break;
    case 'angle': {
      const [a1, b1] = L(r[0]!), [a2, b2] = L(r[1]!);
      const d1 = [b1[0] - a1[0], b1[1] - a1[1]], d2 = [b2[0] - a2[0], b2[1] - a2[1]];
      const ang = Math.atan2(d1[0]! * d2[1]! - d1[1]! * d2[0]!, d1[0]! * d2[0]! + d1[1]! * d2[1]!);
      const s = (Math.hypot(d1[0]!, d1[1]!) + Math.hypot(d2[0]!, d2[1]!)) / 2;
      // nearest signed branch among { ±want, ±(π - want) } so either line direction and obtuse angles converge smoothly
      const want = ((v * RAD) % Math.PI + Math.PI) % Math.PI;
      const targets = [want, -want, Math.PI - want, -(Math.PI - want)];
      let best = Infinity;
      for (const t of targets) {
        const diff = Math.atan2(Math.sin(ang - t), Math.cos(ang - t));
        if (Math.abs(diff) < Math.abs(best)) best = diff;
      }
      out.push(best * s);
      break;
    }
  }
}

/** Solves the sketch. `drag` pulls one point toward a target (weakly) while keeping the constraints. */
export function solveSketch(
  entities: SkEntity[],
  constraints: Constraint[],
  values: Record<string, number>,
  drag?: { point: string; to: [number, number] },
): SolveResult {
  const ent = new Map(entities.map((e) => [e.id, e]));
  const fixed = new Set<string>();
  const fixedEll = new Set<string>(); // ellipses whose semi-axes are locked
  for (const c of constraints) if (c.type === 'fix') for (const id of c.refs) {
    const e = ent.get(id);
    if (e?.t === 'point') fixed.add(id);
    else if (e && e.t === 'line') { fixed.add(e.a); fixed.add(e.b); }
    else if (e && (e.t === 'circle' || e.t === 'arc')) fixed.add(e.c);
    else if (e && e.t === 'ellipse') { fixed.add(e.c); fixedEll.add(e.id); }
    else if (e && e.t === 'spline') for (const p of e.pts) fixed.add(p);
  }
  const pts = new Map<string, number>();
  const rad = new Map<string, number>();
  const erad = new Map<string, number>();
  const erot = new Map<string, number>();
  const x0: number[] = [];
  for (const e of entities) {
    if (e.t === 'point' && !fixed.has(e.id)) {
      pts.set(e.id, x0.length);
      x0.push(e.x, e.y);
    }
  }
  for (const e of entities) if (e.t === 'circle') { rad.set(e.id, x0.length); x0.push(e.r); }
  for (const e of entities) if (e.t === 'ellipse' && !fixedEll.has(e.id)) {
    erad.set(e.id, x0.length); x0.push(e.rx, e.ry);
    erot.set(e.id, x0.length); x0.push(e.rot); // rotation is a real DOF; untouched unless a constraint references it
  }
  // fixed points live after the free ones and are never updated
  const nFree = x0.length;
  for (const e of entities) if (e.t === 'point' && fixed.has(e.id)) { pts.set(e.id, x0.length); x0.push(e.x, e.y); }
  const ctx: Ctx = { pts, rad, erad, erot, ent };
  const arcs = entities.filter((e): e is SkArc => e.t === 'arc');
  const res = (x: Float64Array, withDrag: boolean): number[] => {
    const out: number[] = [];
    for (const c of constraints) residuals(c, ctx, x, values, out);
    for (const a of arcs) {
      const i = pts.get(a.c)!, j = pts.get(a.a)!, k = pts.get(a.b)!;
      out.push(Math.hypot(x[j]! - x[i]!, x[j + 1]! - x[i + 1]!) - Math.hypot(x[k]! - x[i]!, x[k + 1]! - x[i + 1]!));
    }
    if (withDrag && drag) {
      const i = pts.get(drag.point);
      if (i !== undefined && i < nFree) out.push((x[i]! - drag.to[0]) * 0.05, (x[i + 1]! - drag.to[1]) * 0.05);
    }
    return out;
  };
  const x = Float64Array.from(x0);
  if (drag) {
    const i = pts.get(drag.point);
    if (i !== undefined && i < nFree) { x[i] = drag.to[0]; x[i + 1] = drag.to[1]; }
  }
  let rank = 0;
  const lm = (withDrag: boolean, iters: number) => {
    let lambda = 1e-3;
    let f = res(x, withDrag);
    let cost = f.reduce((s, v) => s + v * v, 0);
    const n = nFree;
    for (let it = 0; it < iters && cost > 1e-16 && n > 0; it++) {
      const m = f.length;
      const J = new Float64Array(m * n);
      for (let j = 0; j < n; j++) {
        const h = 1e-6 * Math.max(1, Math.abs(x[j]!));
        const keep = x[j]!;
        x[j] = keep + h;
        const fp = res(x, withDrag);
        x[j] = keep - h;
        const fm = res(x, withDrag);
        x[j] = keep;
        for (let i = 0; i < m; i++) J[i * n + j] = (fp[i]! - fm[i]!) / (2 * h);
      }
      const A = new Float64Array(n * n), g = new Float64Array(n);
      for (let i = 0; i < m; i++) for (let a = 0; a < n; a++) {
        const ja = J[i * n + a]!;
        if (!ja) continue;
        g[a] = g[a]! + ja * f[i]!;
        for (let b = a; b < n; b++) A[a * n + b] = A[a * n + b]! + ja * J[i * n + b]!;
      }
      for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) A[a * n + b] = A[b * n + a]!;
      let improved = false;
      for (let tries = 0; tries < 8; tries++) {
        const M = A.slice();
        for (let a = 0; a < n; a++) M[a * n + a] = M[a * n + a]! * (1 + lambda) + lambda * 1e-6 + 1e-12;
        const dx = solveSym(M, g.map((v) => -v), n);
        if (!dx) { lambda *= 10; continue; }
        const xs = x.slice();
        for (let a = 0; a < n; a++) x[a] = x[a]! + dx[a]!;
        const f2 = res(x, withDrag);
        const c2 = f2.reduce((s, v) => s + v * v, 0);
        if (c2 < cost) {
          f = f2;
          cost = c2;
          lambda = Math.max(1e-9, lambda / 5);
          improved = true;
          break;
        }
        x.set(xs);
        lambda *= 10;
      }
      if (!improved) break;
    }
    return { f, cost };
  };
  if (drag) lm(true, 40);
  const { f, cost } = lm(false, 80);
  // degrees of freedom & per-variable constrained status via RREF of the constraint Jacobian
  let constrainedVars = new Array<boolean>(nFree).fill(false);
  {
    const n = nFree, m = f.length;
    if (n && m) {
      const J: number[][] = [];
      for (let i = 0; i < m; i++) J.push(new Array(n).fill(0));
      for (let j = 0; j < n; j++) {
        const h = 1e-6 * Math.max(1, Math.abs(x[j]!));
        const keep = x[j]!;
        x[j] = keep + h;
        const fp = res(x, false);
        x[j] = keep - h;
        const fm = res(x, false);
        x[j] = keep;
        for (let i = 0; i < m; i++) J[i]![j] = (fp[i]! - fm[i]!) / (2 * h);
      }
      const analysis = rrefAnalysis(J, n);
      rank = analysis.rank;
      constrainedVars = analysis.constrainedVars;
    }
  }
  const constrainedPts = new Set<string>(fixed);
  for (const e of entities) {
    if (e.t === 'point' && !fixed.has(e.id)) {
      const i = pts.get(e.id)!;
      if (constrainedVars[i] && constrainedVars[i + 1]) constrainedPts.add(e.id);
    }
  }
  const constrained: string[] = [...constrainedPts];
  for (const e of entities) {
    if (e.t === 'line' && constrainedPts.has(e.a) && constrainedPts.has(e.b)) constrained.push(e.id);
    else if (e.t === 'arc' && constrainedPts.has(e.c) && constrainedPts.has(e.a) && constrainedPts.has(e.b)) constrained.push(e.id);
    else if (e.t === 'circle' && constrainedPts.has(e.c) && constrainedVars[rad.get(e.id)!]) constrained.push(e.id);
    else if (e.t === 'ellipse') {
      const i = erad.get(e.id), j = erot.get(e.id);
      const axesFixed = i === undefined || (constrainedVars[i] && constrainedVars[i + 1] && (j === undefined || constrainedVars[j]));
      if (constrainedPts.has(e.c) && axesFixed) constrained.push(e.id);
    }
  }
  const failed: string[] = [];
  if (cost > 1e-8) {
    // find the constraints still unmet
    for (const c of constraints) {
      if (c.driven) continue;
      const out: number[] = [];
      residuals(c, ctx, x, values, out);
      if (out.some((v) => Math.abs(v) > 1e-4)) failed.push(c.id);
    }
  }
  const outEntities = entities.map((e) => {
    if (e.t === 'point') {
      const i = pts.get(e.id)!;
      return { ...e, x: x[i]!, y: x[i + 1]! } as SkPoint;
    }
    if (e.t === 'circle') return { ...e, r: Math.max(1e-6, Math.abs(x[rad.get(e.id)!]!)) } as SkCircle;
    if (e.t === 'ellipse') {
      const i = erad.get(e.id), j = erot.get(e.id);
      if (i === undefined) return e;
      return { ...e, rx: Math.max(1e-6, Math.abs(x[i]!)), ry: Math.max(1e-6, Math.abs(x[i + 1]!)), rot: j === undefined ? e.rot : x[j]! };
    }
    return e;
  });
  return { entities: outEntities, ok: cost <= 1e-8, residual: Math.sqrt(cost), dof: Math.max(0, nFree - rank), failed, constrained };
}

/** Solves M x = b for symmetric positive (semi)definite M by Cholesky; null if it fails. */
function solveSym(M: Float64Array, b: Float64Array | number[], n: number): Float64Array | null {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = M[i * n + j]!;
      for (let k = 0; k < j; k++) s -= L[i * n + k]! * L[j * n + k]!;
      if (i === j) {
        if (s <= 0) return null;
        L[i * n + i] = Math.sqrt(s);
      } else L[i * n + j] = s / L[j * n + j]!;
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i]!;
    for (let k = 0; k < i; k++) s -= L[i * n + k]! * y[k]!;
    y[i] = s / L[i * n + i]!;
  }
  const out = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i]!;
    for (let k = i + 1; k < n; k++) s -= L[k * n + i]! * out[k]!;
    out[i] = s / L[i * n + i]!;
  }
  return out;
}

function rrefAnalysis(A: number[][], n: number): { rank: number; constrainedVars: boolean[] } {
  const m = A.length;
  const M = A.map((r) => r.slice());
  let rank = 0;
  const pivotRowForCol = new Array<number>(n).fill(-1);
  const used = new Array<boolean>(m).fill(false);
  for (let col = 0; col < n; col++) {
    let best = -1, bv = 1e-7;
    for (let r = 0; r < m; r++) if (!used[r] && Math.abs(M[r]![col]!) > bv) { bv = Math.abs(M[r]![col]!); best = r; }
    if (best < 0) continue;
    used[best] = true;
    pivotRowForCol[col] = best;
    rank++;
    const piv = M[best]![col]!;
    for (let c = 0; c < n; c++) M[best]![c] = M[best]![c]! / piv;
    for (let r = 0; r < m; r++) {
      if (r === best) continue;
      const k = M[r]![col]!;
      if (Math.abs(k) > 1e-12) for (let c = 0; c < n; c++) M[r]![c] = M[r]![c]! - k * M[best]![c]!;
    }
  }
  const constrainedVars = new Array<boolean>(n).fill(false);
  for (let col = 0; col < n; col++) {
    const r = pivotRowForCol[col]!;
    if (r < 0) continue;
    let isolated = true;
    for (let c = 0; c < n; c++) {
      if (c !== col && Math.abs(M[r]![c]!) > 1e-5) { isolated = false; break; }
    }
    if (isolated) constrainedVars[col] = true;
  }
  return { rank, constrainedVars };
}
