// Mesh → B-rep with true surfaces, for STEP export.
//
// A triangle mesh made from CAD-like shapes (OpenSCAD, Manifold, primitives, most downloaded parts) keeps
// its vertices exactly on the surfaces it was cut from: a cylinder's facets have their corners on the true
// cylinder, a sphere's on the true sphere. This module finds those surfaces again:
//   1. coplanar neighbouring triangles are grouped into facets;
//   2. runs of facets that meet at shallow angles are grown into regions while one analytic surface
//      (cylinder, cone, sphere, torus) passes through all their vertices within a small tolerance;
//   3. what is left stays planar;
//   4. the boundaries between regions become shared edges: straight lines, circles (fitted through the
//      vertices) or cubic B-splines through the vertices for other intersection curves.
// The result is a closed shell in which every face sits on a true plane / cylinder / cone / sphere / torus,
// so CAD programs see real holes, round faces and diameters instead of hundreds of triangles.

import { weld } from './meshOps';

export type V3 = [number, number, number];

export type Surf =
  | { kind: 'plane'; o: V3; a: V3; x: V3 }
  | { kind: 'cylinder'; o: V3; a: V3; x: V3; r: number }
  /** Radius `r` at `o`, growing by `k` per unit along `a` (k > 0, r > 0). */
  | { kind: 'cone'; o: V3; a: V3; x: V3; r: number; k: number }
  | { kind: 'sphere'; o: V3; a: V3; x: V3; r: number }
  | { kind: 'torus'; o: V3; a: V3; x: V3; R: number; r: number };

export type Curve =
  | { kind: 'line' }
  /** Edge runs counter-clockwise around `a` (right-hand rule). */
  | { kind: 'circle'; o: V3; a: V3; x: V3; r: number }
  | { kind: 'bspline'; degree: number; ctrl: V3[]; knots: number[]; mults: number[] };

export interface BEdge { v0: number; v1: number; curve: Curve; points: V3[] }
export interface BLoop { edges: Array<{ edge: number; fwd: boolean }>; outer: boolean }
export interface BFace { surf: Surf; sense: boolean; loops: BLoop[]; color: number; tris: number[] }
export interface BShell { faces: number[]; volume: number; lo: V3; hi: V3 }
export interface Brep {
  verts: V3[];
  edges: BEdge[];
  faces: BFace[];
  /** Connected closed shells (separate bodies, or voids when the volume is negative). */
  shells: BShell[];
  stats: Record<Surf['kind'], number> & { lines: number; circles: number; splines: number };
}

export interface FitOptions {
  /** Distance a vertex may sit off a fitted surface (model units). Default: 1e-3 + 2e-5 × size. */
  tol?: number;
  /** Largest angle between neighbouring facets of one curved surface (degrees). Default 35. */
  maxStepDeg?: number;
  /** Skip the edge-on-face consistency rebuild (diagnostics). */
  noRecheck?: boolean;
  /** Keep edges shorter than the tolerance instead of collapsing them. */
  noCollapse?: boolean;
  /** Second, looser pass for meshes whose vertices sit only near their surfaces (hulls of spheres, scans). */
  relaxed?: boolean;
}

// ───────────────────────── small linear algebra ─────────────────────────
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addv = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** Any unit vector perpendicular to `a`. */
export function perp(a: V3): V3 {
  const t: V3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return unit(cross(cross(a, t), a));
}

/** Eigen-decomposition of a symmetric matrix (Jacobi). Values ascending, vectors as rows. */
export function symEig(Ain: number[][]): { val: number[]; vec: number[][] } {
  const n = Ain.length;
  const a = Ain.map((r) => r.slice());
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 80; sweep++) {
    let off = 0, diag = 0;
    for (let p = 0; p < n; p++) { diag += a[p]![p]! ** 2; for (let q = p + 1; q < n; q++) off += a[p]![q]! ** 2; }
    if (off <= 1e-30 * Math.max(diag, 1e-300)) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const apq = a[p]![q]!;
      if (Math.abs(apq) < 1e-300) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
      let t = 1 / (Math.abs(theta) + Math.sqrt(1 + theta * theta));
      if (theta < 0) t = -t;
      const c = 1 / Math.sqrt(1 + t * t), s = t * c, tau = s / (1 + c);
      a[p]![p]! -= t * apq;
      a[q]![q]! += t * apq;
      a[p]![q] = a[q]![p] = 0;
      for (let j = 0; j < n; j++) {
        if (j !== p && j !== q) {
          const g = a[j]![p]!, h = a[j]![q]!;
          a[j]![p] = a[p]![j] = g - s * (h + g * tau);
          a[j]![q] = a[q]![j] = h + s * (g - h * tau);
        }
        const g = v[j]![p]!, h = v[j]![q]!;
        v[j]![p] = g - s * (h + g * tau);
        v[j]![q] = h + s * (g - h * tau);
      }
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => a[i]![i]! - a[j]![j]!);
  return { val: order.map((i) => a[i]![i]!), vec: order.map((i) => v.map((row) => row[i]!)) };
}

/** Least squares: rows · x ≈ rhs (normal equations, partial pivoting). Null if singular. */
function lsq(rows: number[][], rhs: number[]): number[] | null {
  const n = rows[0]?.length ?? 0;
  if (!n || rows.length < n) return null;
  const M = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    for (let i = 0; i < n; i++) {
      for (let j = i; j < n; j++) M[i]![j]! += row[i]! * row[j]!;
      M[i]![n]! += row[i]! * rhs[r]!;
    }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) M[i]![j] = M[j]![i]!;
  let scale = 0;
  for (let i = 0; i < n; i++) scale = Math.max(scale, Math.abs(M[i]![i]!));
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    if (Math.abs(M[piv]![c]!) <= 1e-13 * scale) return null;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      if (f) for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

// ───────────────────────── surfaces ─────────────────────────
/** Unsigned distance from p to the surface. */
export function surfDist(s: Surf, p: V3): number {
  const d = sub(p, s.o);
  if (s.kind === 'plane') return Math.abs(dot(d, s.a));
  if (s.kind === 'sphere') return Math.abs(len(d) - s.r);
  const h = dot(d, s.a);
  const rho = len(sub(d, mul(s.a, h)));
  if (s.kind === 'cylinder') return Math.abs(rho - s.r);
  if (s.kind === 'cone') return Math.abs(rho - (s.r + s.k * h)) / Math.sqrt(1 + s.k * s.k);
  return Math.abs(Math.hypot(rho - s.R, h) - s.r);
}

/** Outward normal of the surface (away from the axis / centre / spine) at p. */
export function surfNormal(s: Surf, p: V3): V3 {
  const d = sub(p, s.o);
  if (s.kind === 'plane') return s.a;
  if (s.kind === 'sphere') return unit(d);
  const h = dot(d, s.a);
  const radial = sub(d, mul(s.a, h));
  const rl = len(radial);
  const ru: V3 = rl > 1e-12 ? mul(radial, 1 / rl) : perp(s.a);
  if (s.kind === 'cylinder') return ru;
  if (s.kind === 'cone') return unit(sub(ru, mul(s.a, s.k)));
  return unit(addv(mul(ru, rl - s.R), mul(s.a, h)));
}

/** Points p (centred) on a circle in the plane spanned by u, v: centre, radius. */
function circle2d(pts: Array<[number, number]>): { cx: number; cy: number; r: number } | null {
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= pts.length; my /= pts.length;
  const rows: number[][] = [], rhs: number[] = [];
  for (const [x0, y0] of pts) { const x = x0 - mx, y = y0 - my; rows.push([2 * x, 2 * y, 1]); rhs.push(x * x + y * y); }
  const s = lsq(rows, rhs);
  if (!s) return null;
  const r2 = s[2]! + s[0]! ** 2 + s[1]! ** 2;
  if (!(r2 > 0)) return null;
  return { cx: s[0]! + mx, cy: s[1]! + my, r: Math.sqrt(r2) };
}

function centroid(pts: V3[]): V3 {
  const c: V3 = [0, 0, 0];
  for (const p of pts) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
  return mul(c, 1 / pts.length);
}

/** Cylinder or cone around a known axis direction through the points. */
function fitRevolvedLine(pts: V3[], a: V3, allowCone: boolean): Surf | null {
  const u = perp(a), v = cross(a, u);
  const c0 = centroid(pts);
  const loc = pts.map((p) => { const d = sub(p, c0); return [dot(d, u), dot(d, v), dot(d, a)] as V3; });
  if (allowCone) {
    // centre from x² + y² = 2cx·x + 2cy·y + e(h), e quadratic in h (or linear when there are only two heights)
    let hs = 0;
    for (const [, , h] of loc) hs = Math.max(hs, Math.abs(h));
    const hk = hs > 0 ? 1 / hs : 1;
    const levels = new Set(loc.map(([, , h]) => Math.round(h * hk * 1e6)));
    if (levels.size >= 2) {
      const quad = levels.size >= 3;
      const rows: number[][] = [], rhs: number[] = [];
      for (const [x, y, h] of loc) { const hn = h * hk; rows.push(quad ? [2 * x, 2 * y, 1, hn, hn * hn] : [2 * x, 2 * y, 1, hn]); rhs.push(x * x + y * y); }
      const sol = lsq(rows, rhs);
      if (sol) {
        const cen = addv(c0, addv(mul(u, sol[0]!), mul(v, sol[1]!)));
        // radius against height, straight line
        const rh = pts.map((p) => { const d = sub(p, cen); const h = dot(d, a); return [h, len(sub(d, mul(a, h)))] as [number, number]; });
        const mh = rh.reduce((m, x) => m + x[0], 0) / rh.length, mr = rh.reduce((m, x) => m + x[1], 0) / rh.length;
        let sxx = 0, sxy = 0;
        for (const [h, r] of rh) { sxx += (h - mh) ** 2; sxy += (h - mh) * (r - mr); }
        let k = sxx > 0 ? sxy / sxx : 0;
        if (Math.abs(k) > 1e-6) {
          let axis = a;
          if (k < 0) { axis = mul(a, -1); k = -k; }
          const o = addv(cen, mul(a, mh));
          if (mr > 0) return { kind: 'cone', o, a: axis, x: perp(axis), r: mr, k };
        }
      }
    }
  }
  const circ = circle2d(loc.map(([x, y]) => [x, y]));
  if (!circ) return null;
  const o = addv(c0, addv(mul(u, circ.cx), mul(v, circ.cy)));
  return { kind: 'cylinder', o, a, x: perp(a), r: circ.r };
}

function fitSphere(pts: V3[]): Surf | null {
  if (pts.length < 4) return null;
  const c0 = centroid(pts);
  const rows: number[][] = [], rhs: number[] = [];
  for (const p of pts) { const d = sub(p, c0); rows.push([2 * d[0], 2 * d[1], 2 * d[2], 1]); rhs.push(dot(d, d)); }
  const s = lsq(rows, rhs);
  if (!s) return null;
  const r2 = s[3]! + s[0]! ** 2 + s[1]! ** 2 + s[2]! ** 2;
  if (!(r2 > 0)) return null;
  return { kind: 'sphere', o: addv(c0, [s[0]!, s[1]!, s[2]!]), a: [0, 0, 1], x: [1, 0, 0], r: Math.sqrt(r2) };
}

/** Torus: the axis is the line every facet normal crosses (Plücker coordinates); then a circle in the meridian. */
function fitTorus(pts: V3[], lines: Array<{ q: V3; n: V3 }>): Surf | null {
  if (lines.length < 6) return null;
  const c0 = centroid(pts);
  const M = Array.from({ length: 6 }, () => new Array<number>(6).fill(0));
  for (const { q, n } of lines) {
    const m = cross(sub(q, c0), n);
    const row = [m[0], m[1], m[2], n[0], n[1], n[2]];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) M[i]![j]! += row[i]! * row[j]!;
  }
  const { vec } = symEig(M);
  const L = vec[0]!;
  let A: V3 = [L[0]!, L[1]!, L[2]!];
  let B: V3 = [L[3]!, L[4]!, L[5]!];
  const al = len(A);
  if (al < 1e-9) return null;
  A = mul(A, 1 / al); B = mul(B, 1 / al);
  const foot = addv(c0, cross(A, B));
  const mer: Array<[number, number]> = pts.map((p) => { const d = sub(p, foot); const h = dot(d, A); return [len(sub(d, mul(A, h))), h]; });
  // three rings always lie on some torus: ask for four or more
  const rings = new Set(mer.map(([r, h]) => `${Math.round(r * 1e3)},${Math.round(h * 1e3)}`));
  if (rings.size < 4) return null;
  const circ = circle2d(mer);
  if (!circ || circ.cx <= circ.r * 0.999 || circ.cx > 20 * circ.r) return null;
  return { kind: 'torus', o: addv(foot, mul(A, circ.cy)), a: A, x: perp(A), R: circ.cx, r: circ.r };
}

// ───────────────────────── mesh → regions ─────────────────────────
/** Records why a mesh could not be turned into a B-rep (shown in tests). */
function why(reason: string): null {
  const g = globalThis as unknown as { __why?: string[] };
  g.__why?.push(reason);
  return null;
}

interface Facet { tris: number[]; n: V3; c: V3; area: number; verts: number[] }

export function buildBrep(positions: Float32Array, faceColors: Uint16Array, opts: FitOptions = {}): Brep | null {
  // build, check that every edge lies on the faces that use it, and rebuild with the offending
  // round faces kept flat until the result is consistent
  const forbid = new Set<number>();
  const split = new Set<number>();
  for (let round = 0; round < 30; round++) {
    let r = buildOnce(positions, faceColors, opts, forbid, split);
    if (!r) return null;
    if (r.broken && !opts.noCollapse) { opts = { ...opts, noCollapse: true }; r = buildOnce(positions, faceColors, opts, forbid, split); if (!r) return null; }
    if ((!r.bad.length && !r.split.length) || opts.noRecheck) return r.brep;
    const before = forbid.size + split.size;
    for (const f of r.bad) forbid.add(f);
    for (const f of r.split) split.add(f);
    if (forbid.size + split.size === before) break;
  }
  // still not right: no round surfaces at all, and the troublesome flat faces in triangles
  const r = buildOnce(positions, faceColors, { ...opts, maxStepDeg: 0 }, forbid, split);
  if (r && !r.split.length) return r.brep;
  return null;
}

function buildOnce(positions: Float32Array, faceColors: Uint16Array, opts: FitOptions, forbid: Set<number>, splitFacets: Set<number> = new Set()): { brep: Brep; bad: number[]; split: number[]; broken?: boolean } | null {
  let brokenLoops = false;
  // weld corners that coincide (a hair of tolerance for STL round-off)
  const w = weld(positions, 1e-4);
  const verts: V3[] = [];
  for (let i = 0; i < w.count; i++) verts.push([w.verts[i * 3]!, w.verts[i * 3 + 1]!, w.verts[i * 3 + 2]!]);
  const index = w.index;
  const corners = positions.length / 3;
  const nv = verts.length;
  const P = (i: number) => verts[i]!;
  let lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const p of verts) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])]; }
  const size = len(sub(hi, lo)) || 1;
  const tol = opts.tol ?? 1e-3 + 2e-5 * size;
  const cosStep = Math.cos(((opts.maxStepDeg ?? 35) * Math.PI) / 180);

  // triangles (degenerate ones dropped; they would leave holes only if the mesh had them already)
  const triCount = corners / 3;
  const tn: V3[] = new Array(triCount);
  const tArea = new Float64Array(triCount);
  const valid = new Uint8Array(triCount);
  let vol = 0;
  const sliver: number[] = [];
  for (let t = 0; t < triCount; t++) {
    const a = index[t * 3]!, b = index[t * 3 + 1]!, c = index[t * 3 + 2]!;
    if (a === b || b === c || a === c) continue;
    const A = P(a), B = P(b), C = P(c);
    const n = cross(sub(B, A), sub(C, A));
    const l = len(n);
    valid[t] = 1;
    // slivers (three distinct but collinear corners, left by T-junction fixes) take a neighbour's normal below
    if (l < 1e-12 * size * size) { sliver.push(t); continue; }
    tn[t] = mul(n, 1 / l);
    tArea[t] = l / 2;
    vol += dot(A, cross(B, C)) / 6;
  }
  // inside-out mesh: flip the triangle order so normals point outward
  const flip = vol < 0;
  const tv = (t: number, k: number) => index[t * 3 + (flip ? [0, 2, 1][k]! : k)]!;
  if (flip) for (let t = 0; t < triCount; t++) if (valid[t] && tn[t]) tn[t] = mul(tn[t]!, -1);

  // half-edges → the triangle on the other side (manifold edges only)
  const ekey = (x: number, y: number) => x * nv + y;
  const half = new Map<number, number>();
  for (let t = 0; t < triCount; t++) if (valid[t]) for (let k = 0; k < 3; k++) {
    const key = ekey(tv(t, k), tv(t, (k + 1) % 3));
    if (half.has(key)) return why('dup directed edge'); // two triangles on the same directed edge: not a clean solid
    half.set(key, t);
  }
  const across = (t: number, k: number) => half.get(ekey(tv(t, (k + 1) % 3), tv(t, k)));
  for (let t = 0; t < triCount; t++) if (valid[t]) for (let k = 0; k < 3; k++) if (across(t, k) === undefined) return why('open edge'); // open edge
  let pending = sliver;
  for (let pass = 0; pending.length && pass < 50; pass++) {
    const left: number[] = [];
    for (const t of pending) {
      let got: V3 | null = null;
      for (let k = 0; k < 3 && !got; k++) { const u = across(t, k)!; if (tn[u]) got = tn[u]!; }
      if (got) tn[t] = got; else left.push(t);
    }
    if (left.length === pending.length) return why('only slivers');
    pending = left;
  }

  // 1) facets: connected coplanar triangles
  const facetOf = new Int32Array(triCount).fill(-1);
  const facets: Facet[] = [];
  for (let seed = 0; seed < triCount; seed++) {
    if (!valid[seed] || facetOf[seed] !== -1) continue;
    const id = facets.length;
    const n0 = tn[seed]!, d0 = dot(n0, P(tv(seed, 0)));
    const f: Facet = { tris: [], n: [0, 0, 0], c: [0, 0, 0], area: 0, verts: [] };
    const stack = [seed];
    facetOf[seed] = id;
    while (stack.length) {
      const t = stack.pop()!;
      f.tris.push(t);
      for (let k = 0; k < 3; k++) {
        const u = across(t, k)!;
        if (facetOf[u] !== -1 || !valid[u]) continue;
        if (dot(tn[u]!, n0) > 1 - 1e-9 && Math.abs(dot(n0, P(tv(u, 0))) - d0) < 1e-6 * size) { facetOf[u] = id; stack.push(u); }
      }
    }
    const vs = new Set<number>();
    let cx: V3 = [0, 0, 0];
    for (const t of f.tris) {
      for (let k = 0; k < 3; k++) vs.add(tv(t, k));
      const g = mul(addv(addv(P(tv(t, 0)), P(tv(t, 1))), P(tv(t, 2))), tArea[t]! / 3);
      cx = addv(cx, g);
      f.area += tArea[t]!;
    }
    f.c = mul(cx, 1 / f.area);
    f.n = n0;
    f.verts = [...vs];
    facets.push(f);
  }
  // facet neighbours with the angle between them
  const nbr: Array<Map<number, number>> = facets.map(() => new Map());
  // one shared mesh edge per neighbouring pair (direction of the hinge between the facets)
  const hinge: Array<Map<number, [number, number]>> = facets.map(() => new Map());
  facets.forEach((f, i) => {
    for (const t of f.tris) for (let k = 0; k < 3; k++) {
      const j = facetOf[across(t, k)!]!;
      if (j !== i) {
        nbr[i]!.set(j, dot(f.n, facets[j]!.n));
        if (!hinge[i]!.has(j)) hinge[i]!.set(j, [tv(t, k), tv(t, (k + 1) % 3)]);
      }
    }
  });
  const soft = (i: number, j: number) => { const c = nbr[i]!.get(j); return c !== undefined && c >= cosStep && c < 1 - 1e-9; };

  // 2) curved regions grown over soft facet joints
  const regionOf = new Int32Array(facets.length).fill(-1);
  // facets that made an inconsistent face last time stay flat (-2: not available for round surfaces)
  for (const f of forbid) if (f < facets.length) regionOf[f] = -2;
  // strict pass: vertices on the surface (CAD meshes); relaxed pass: within the tessellation error (hulls, scans of simple shapes)
  let fitTol = tol;
  const tol2 = Math.max(tol * 5, 0.005 + 1e-4 * size);
  const surfaces: Array<{ surf: Surf; sense: boolean; facets: number[] }> = [];
  const fits = (s: Surf, fi: number, sense: number) => {
    const f = facets[fi]!;
    for (const v of f.verts) if (surfDist(s, P(v)) > fitTol) return 0;
    const sn = surfNormal(s, f.c);
    const c = dot(sn, f.n);
    if (Math.abs(c) < cosStep) return 0;
    const sg = c > 0 ? 1 : -1;
    if (sense !== 0 && sg !== sense) return 0;
    // the surface may not turn across a facet much more than the facets turn against each other
    // (an extruded curve is not a sphere, even if its top and bottom rows of points fit one)
    let step = 0, minStep = Infinity;
    for (const cj of nbr[fi]!.values()) if (cj >= cosStep && cj < 1 - 1e-9) { const a = Math.acos(Math.min(1, cj)); step = Math.max(step, a); minStep = Math.min(minStep, a); }
    if (step > 0 && s.kind !== 'plane') {
      const vs = f.verts.length > 12 ? f.verts.filter((_, i) => i % Math.ceil(f.verts.length / 12) === 0) : f.verts;
      const vn = vs.map((v) => surfNormal(s, P(v)));
      let spread = 0;
      for (let i = 0; i < vn.length; i++) for (let j = i + 1; j < vn.length; j++) spread = Math.max(spread, Math.acos(Math.max(-1, Math.min(1, dot(vn[i]!, vn[j]!)))));
      if (spread > 1.8 * step + 0.035) return 0;
      // a facet of a tessellated surface faces the way the surface does at its middle
      if (Math.acos(Math.min(1, Math.abs(c))) > 0.75 * spread + 0.02) return 0;
      // facets of a cylinder or cone fold along its straight rulings
      if (s.kind === 'cylinder' || s.kind === 'cone') {
        for (const [j, [x, y]] of hinge[fi]!) {
          const cj = nbr[fi]!.get(j)!;
          if (!(cj >= cosStep && cj < 1 - 1e-9)) continue;
          if (!facets[j]!.verts.every((v) => surfDist(s, P(v)) <= fitTol)) continue;
          const mid = mul(addv(P(x), P(y)), 0.5);
          const d = sub(mid, s.o);
          const around = unit(cross(s.a, d));
          const e = unit(sub(P(y), P(x)));
          if (Math.abs(dot(e, around)) > 0.1) return 0;
        }
      }
      // ...nor much less: then the facets meet at real creases and the surface only grazes their corners
      if (spread < 0.4 * minStep - 0.005) return 0;
      // the facet's middle must sit where a chord of this surface would (catches surfaces that only touch the corners)
      const rho = s.kind === 'cylinder' || s.kind === 'sphere' ? s.r : s.kind === 'torus' ? Math.min(s.r, s.R - s.r) : (() => { const d = sub(f.c, s.o); const h = dot(d, s.a); return Math.max(1e-9, (s.r + s.k * h) * Math.sqrt(1 + s.k * s.k)); })();
      let ext = 0;
      for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length; j++) ext = Math.max(ext, len(sub(P(vs[i]!), P(vs[j]!))));
      if (surfDist(s, f.c) > fitTol + (1.5 * ext * ext) / (8 * rho)) return 0;
    }
    return sg;
  };
  /** The facets' normals may only turn as much as the surface turns over the patch's size. */
  const turnsLikeSurface = (s: Surf, fs: number[]) => {
    if (s.kind === 'plane') return true;
    let minDot = 1;
    for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) minDot = Math.min(minDot, dot(facets[fs[i]!]!.n, facets[fs[j]!]!.n));
    const vs: number[] = [];
    for (const i of fs) vs.push(...facets[i]!.verts);
    const sample = vs.length > 60 ? vs.filter((_, i) => i % Math.ceil(vs.length / 60) === 0) : vs;
    let ext = 0;
    for (let i = 0; i < sample.length; i++) for (let j = i + 1; j < sample.length; j++) ext = Math.max(ext, len(sub(P(sample[i]!), P(sample[j]!))));
    const rho = s.kind === 'torus' ? Math.min(s.r, s.R - s.r) : s.kind === 'cone' ? s.r : s.r;
    return Math.acos(Math.max(-1, minDot)) <= 1.5 * (ext / Math.max(rho, 1e-9)) + 0.05;
  };
  let allowSphere = true;
  const tryFit = (fs: number[], allowTorus = true): Surf | null => {
    const vs = new Set<number>();
    for (const i of fs) for (const v of facets[i]!.verts) vs.add(v);
    const pts = [...vs].map(P);
    const ok = (s: Surf | null) => {
      if (!s) return false;
      for (const p of pts) if (surfDist(s, p) > fitTol) return false;
      let sense = 0;
      for (const i of fs) { const r = fits(s, i, sense); if (!r) return false; sense = r; }
      return turnsLikeSurface(s, fs);
    };
    // normal tips: on a circle of the unit sphere for cylinders (great circle) and cones
    const ns = fs.map((i) => facets[i]!.n);
    // nearly flat patches stay planar: the normals must turn by a few degrees at least
    let spread = 1;
    for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) spread = Math.min(spread, dot(ns[i]!, ns[j]!));
    if (spread > Math.cos((5 * Math.PI) / 180)) return null;
    const nc = centroid(ns);
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const n of ns) { const d = sub(n, nc); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i]![j]! += d[i]! * d[j]!; }
    const { val, vec } = symEig(C);
    const cand: Array<Surf | null> = [];
    const axisTip = unit(vec[0] as V3);
    if (val[0]! < 1e-10 * ns.length) {
      // all tips on one plane: cylinder (through the origin) or cone
      cand.push(fitRevolvedLine(pts, axisTip, false));
      cand.push(fitRevolvedLine(pts, axisTip, true));
    }
    // two most different normals span the plane perpendicular to a cylinder's axis
    let bi = 0, bj = 0, bc = 2;
    for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) { const c = dot(ns[i]!, ns[j]!); if (c < bc) { bc = c; bi = i; bj = j; } }
    if (bc < 1 - 1e-6) cand.push(fitRevolvedLine(pts, unit(cross(ns[bi]!, ns[bj]!)), false));
    for (const s of cand) if (ok(s)) return s;
    // a sphere patch bends both ways: its normals spread in two directions, not along one strip
    const twoWay = val[1]! >= 0.05 * val[2]! && fs.length >= 4;
    const sph = allowSphere && twoWay ? fitSphere(pts) : null;
    if (ok(sph)) return sph;
    if (!allowTorus || fs.length < 8 || pts.length < 16) return null;
    const tor = fitTorus(pts, fs.map((i) => ({ q: facets[i]!.c, n: facets[i]!.n })));
    if (ok(tor)) return tor;
    return null;
  };
  const softCount = facets.map((_, i) => [...nbr[i]!.keys()].filter((j) => soft(i, j)).length);
  const order = facets.map((_, i) => i).filter((i) => softCount[i]! > 0).sort((a, b) => softCount[b]! - softCount[a]! || facets[a]!.area - facets[b]!.area);
  for (const pass of opts.relaxed ? [{ t: tol, torus: true }, { t: tol2, torus: false }] : [{ t: tol, torus: true }]) {
  fitTol = pass.t;
  allowSphere = pass.torus;
  for (const seed of order) {
    if (regionOf[seed] !== -1) continue;
    // starting patch: the seed plus soft neighbours two steps out
    let init = [seed];
    const seen = new Set([seed]);
    for (let ring = 0; ring < 2; ring++) {
      const next: number[] = [];
      for (const i of init) for (const j of nbr[i]!.keys()) if (!seen.has(j) && regionOf[j] === -1 && soft(i, j)) { seen.add(j); next.push(j); }
      init = init.concat(next);
    }
    // a second patch that only follows joints about as sharp as the seed's gentlest one (stays on one surface)
    const minAng = (i: number) => { let m = Infinity; for (const [j, c] of nbr[i]!) if (soft(i, j)) m = Math.min(m, Math.acos(Math.min(1, c))); return m; };
    let calm = [seed];
    const seenC = new Set([seed]);
    for (let ring = 0; ring < 2; ring++) {
      const next: number[] = [];
      for (const i of calm) {
        const lim = 1.6 * minAng(i) + 0.01;
        for (const [j, c] of nbr[i]!) if (!seenC.has(j) && regionOf[j] === -1 && soft(i, j) && Math.acos(Math.min(1, c)) <= lim) { seenC.add(j); next.push(j); }
      }
      calm = calm.concat(next);
    }
    let surf: Surf | null = null;
    let members: number[] = [];
    // shrink the patch if it straddles two surfaces
    for (const [attempt, torus] of [[calm, false], [init, false], [init.slice(0, 5), false], [init.slice(0, 3), false], [calm, pass.torus], [init, pass.torus]] as Array<[number[], boolean]>) {
      if (attempt.length < 3) continue;
      surf = tryFit(attempt, torus);
      if (surf) { members = attempt.slice(); break; }
    }
    if (!surf) continue;
    let sense = 0;
    for (const i of members) sense = fits(surf, i, sense) || sense;
    const inRegion = new Set(members);
    const queue = [...members];
    let fitted = members.length;
    while (queue.length) {
      const i = queue.shift()!;
      for (const j of nbr[i]!.keys()) {
        if (inRegion.has(j) || regionOf[j] !== -1 || !soft(i, j)) continue;
        if (!fits(surf, j, sense)) continue;
        inRegion.add(j);
        members.push(j);
        queue.push(j);
        if (members.length >= fitted * 2) {
          const refit = tryFit(members, surf.kind === 'torus');
          if (refit && refit.kind === surf.kind) surf = refit;
          fitted = members.length;
        }
      }
    }
    // tiny patches (a few triangles) are as likely chance fits as real surfaces: keep them flat
    const triTotal = members.reduce((m, i) => m + facets[i]!.tris.length, 0);
    if (members.length < 3 || triTotal < (pass.torus ? 6 : 8)) continue;
    const id = surfaces.length;
    for (const i of members) regionOf[i] = id;
    surfaces.push({ surf, sense: sense > 0, facets: members });
  }
  }
  fitTol = tol;
  // 3) planar facets left over: one region each
  facets.forEach((f, i) => {
    if (regionOf[i]! >= 0) return;
    regionOf[i] = surfaces.length;
    surfaces.push({ surf: { kind: 'plane', o: P(f.verts[0]!), a: f.n, x: unit(sub(P(f.verts[1]!), P(f.verts[0]!))) }, sense: true, facets: [i] });
  });
  // neighbouring regions on the same surface (one cylinder found in pieces) become one
  const parent = surfaces.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  facets.forEach((_, i) => {
    for (const j of nbr[i]!.keys()) {
      const a = root(regionOf[i]!), b = root(regionOf[j]!);
      if (a === b) continue;
      const A = surfaces[a]!, B = surfaces[b]!;
      if (A.sense === B.sense && sameSurface(A.surf, B.surf, A.surf.kind === "plane" ? tol * 0.1 : tol2)) parent[Math.max(a, b)] = Math.min(a, b);
    }
  });
  const triRegion = new Int32Array(triCount).fill(-1);
  for (let t = 0; t < triCount; t++) if (valid[t]) triRegion[t] = root(regionOf[facetOf[t]!]!);

  // closed curved surfaces with no boundary (a whole sphere or torus) are cut in two along a ring of edges
  const boundaryCount = new Int32Array(surfaces.length);
  for (let t = 0; t < triCount; t++) if (valid[t]) for (let k = 0; k < 3; k++) if (triRegion[across(t, k)!] !== triRegion[t]) boundaryCount[triRegion[t]!]!++;
  for (let r = 0, n0 = surfaces.length; r < n0; r++) {
    if (boundaryCount[r]) continue;
    const s = surfaces[r]!;
    const tris: number[] = [];
    for (const fi of s.facets) tris.push(...facets[fi]!.tris);
    const axes: V3[] = s.surf.kind === 'sphere' ? [[0, 0, 1], [0, 1, 0], [1, 0, 0], principalAxis(tris.flatMap((t) => [0, 1, 2].map((k) => P(tv(t, k)))))] : [s.surf.a];
    let done = false;
    for (const ax of axes) {
      if (done) break;
      const hOf = (v: number) => dot(sub(P(v), s.surf.o), ax);
      const levels = [...new Set(tris.flatMap((t) => [0, 1, 2].map((k) => Math.round(hOf(tv(t, k)) / tol))))].sort((a, b) => Math.abs(a) - Math.abs(b));
      for (const lv of levels.slice(0, 6)) {
        const h0 = lv * tol;
        const side = (t: number) => {
          let up = 0, dn = 0;
          for (let k = 0; k < 3; k++) { const h = hOf(tv(t, k)) - h0; if (h > tol) up++; else if (h < -tol) dn++; }
          return up && dn ? 0 : up ? 1 : dn ? -1 : 0;
        };
        const sides = tris.map(side);
        if (sides.some((x) => x === 0) || !sides.includes(1) || !sides.includes(-1)) continue;
        const id = surfaces.length;
        surfaces.push({ surf: s.surf, sense: s.sense, facets: [] });
        tris.forEach((t, i) => { if (sides[i] === 1) triRegion[t] = id; });
        done = true;
        break;
      }
    }
    if (!done) {
      // no clean ring: keep the facets planar
      for (const fi of s.facets) {
        const f = facets[fi]!;
        const id = surfaces.length;
        surfaces.push({ surf: { kind: 'plane', o: P(f.verts[0]!), a: f.n, x: unit(sub(P(f.verts[1]!), P(f.verts[0]!))) }, sense: true, facets: [fi] });
        for (const t of f.tris) triRegion[t] = id;
      }
    }
  }

  // regions with no area or no width (slivers) join a neighbour
  for (let pass = 0; pass < 4; pass++) {
    const area = new Float64Array(surfaces.length);
    const perim = new Float64Array(surfaces.length);
    for (let t = 0; t < triCount; t++) if (valid[t]) {
      area[triRegion[t]!]! += tArea[t]!;
      for (let k = 0; k < 3; k++) if (triRegion[across(t, k)!] !== triRegion[t]) perim[triRegion[t]!]! += len(sub(P(tv(t, k)), P(tv(t, (k + 1) % 3))));
    }
    const thin = (r: number) => area[r]! <= 1e-10 * size * size || (2 * area[r]!) / (perim[r]! || 1) < Math.max(tol, 0.06);
    let moved = 0;
    for (let t = 0; t < triCount; t++) {
      if (!valid[t] || !thin(triRegion[t]!)) continue;
      // join the neighbour whose surface the sliver's corners already lie on
      let best = -1, bestD = Infinity;
      for (let k = 0; k < 3; k++) {
        const r = triRegion[across(t, k)!]!;
        if (r === triRegion[t]) continue;
        let d = 0;
        for (let m = 0; m < 3; m++) d = Math.max(d, surfDist(surfaces[r]!.surf, P(tv(t, m))));
        if (d < bestD) { bestD = d; best = r; }
      }
      if (best >= 0 && bestD <= tol2) { triRegion[t] = best; moved++; }
    }
    if (!moved) break;
  }

  // round faces that go all the way round their axis are cut in two halves along lines of mesh edges
  // (as CAD systems do with a seam), so every face is a simple patch on its surface
  {
    const byRegion = new Map<number, number[]>();
    for (let t = 0; t < triCount; t++) if (valid[t]) { const r = triRegion[t]!; const l = byRegion.get(r); if (l) l.push(t); else byRegion.set(r, [t]); }
    for (const [r, tris] of byRegion) {
      const sf = surfaces[r]!.surf;
      if (sf.kind === 'plane') continue;
      const ax = sf.a, xd = sf.x, yd = cross(ax, xd);
      const ang = new Map<number, number>();
      const angOf = (v: number) => {
        let a = ang.get(v);
        if (a === undefined) {
          const d = sub(P(v), sf.o);
          const x = dot(d, xd), y = dot(d, yd);
          a = Math.hypot(x, y) < tol ? NaN : Math.atan2(y, x);
          ang.set(v, a);
        }
        return a;
      };
      const wrapRel = (a: number, c: number) => { let d = a - c; while (d <= -Math.PI) d += 2 * Math.PI; while (d > Math.PI) d -= 2 * Math.PI; return d; };
      // coverage: largest empty gap between triangle centre angles
      const cang = tris.map((t) => { const c = mul(addv(addv(P(tv(t, 0)), P(tv(t, 1))), P(tv(t, 2))), 1 / 3); const d = sub(c, sf.o); return Math.atan2(dot(d, yd), dot(d, xd)); }).sort((a, b) => a - b);
      let gap = cang[0]! + 2 * Math.PI - cang[cang.length - 1]!, gapEnd = cang[0]!;
      for (let i = 1; i < cang.length; i++) if (cang[i]! - cang[i - 1]! > gap) { gap = cang[i]! - cang[i - 1]!; gapEnd = cang[i]!; }
      if (gap > Math.PI * 0.9) continue;
      const partial = gap > Math.PI / 3;
      const straddles = (t: number, c: number) => {
        let lo = Infinity, hi = -Infinity;
        for (let k = 0; k < 3; k++) { const a = angOf(tv(t, k)); if (Number.isNaN(a)) continue; const d = wrapRel(a, c); lo = Math.min(lo, d); hi = Math.max(hi, d); }
        return lo < -1e-5 && hi > 1e-5 && hi - lo < Math.PI;
      };
      const cuts = [...new Set(tris.flatMap((t) => [0, 1, 2].map((k) => angOf(tv(t, k)))).filter((a) => !Number.isNaN(a)))].sort((a, b) => a - b);
      const okCut = (c: number) => !tris.some((t) => straddles(t, c));
      let c1 = NaN, c2 = NaN;
      if (partial) {
        // more than half way round but not closed: one cut through the middle of the covered arc
        const cover = 2 * Math.PI - gap;
        const relEnd = (x: number) => { let d = x - gapEnd; while (d < 0) d += 2 * Math.PI; while (d >= 2 * Math.PI) d -= 2 * Math.PI; return d; };
        const mid = cuts.filter((c) => relEnd(c) > cover * 0.25 && relEnd(c) < cover * 0.75).sort((a, b) => Math.abs(relEnd(a) - cover / 2) - Math.abs(relEnd(b) - cover / 2)).find(okCut);
        if (mid !== undefined) { c1 = gapEnd - 1e-9; c2 = mid; }
      }
      for (const c of partial ? [] : cuts) {
        if (!okCut(c)) continue;
        const target = c + Math.PI;
        const others = cuts.filter((x) => Math.abs(wrapRel(x, c)) > Math.PI / 3).sort((a, b) => Math.abs(wrapRel(a, target)) - Math.abs(wrapRel(b, target)));
        const o = others.find(okCut);
        if (o !== undefined) { c1 = c; c2 = o; break; }
      }
      if (Number.isNaN(c1)) {
        // no clean seam: this one stays as flat facets
        why(`no seam cut for ${sf.kind} (${tris.length} triangles)`);
        const byFacet = new Map<number, number>();
        for (const t of tris) {
          const fi = facetOf[t]!;
          let id = byFacet.get(fi);
          if (id === undefined) {
            const f = facets[fi]!;
            id = surfaces.length;
            surfaces.push({ surf: { kind: 'plane', o: P(f.verts[0]!), a: f.n, x: unit(sub(P(f.verts[1]!), P(f.verts[0]!))) }, sense: true, facets: [fi] });
            byFacet.set(fi, id);
          }
          triRegion[t] = id;
        }
        continue;
      }
      const span = (() => { let d = c2 - c1; while (d < 0) d += 2 * Math.PI; return d; })();
      const id = surfaces.length;
      surfaces.push({ surf: sf, sense: surfaces[r]!.sense, facets: [] });
      for (let i = 0; i < tris.length; i++) {
        const t = tris[i]!;
        const c = mul(addv(addv(P(tv(t, 0)), P(tv(t, 1))), P(tv(t, 2))), 1 / 3);
        const d = sub(c, sf.o);
        let rel = Math.atan2(dot(d, yd), dot(d, xd)) - c1;
        while (rel < 0) rel += 2 * Math.PI;
        while (rel >= 2 * Math.PI) rel -= 2 * Math.PI;
        if (rel < span) triRegion[t] = id;
      }
    }
  }

  // a region whose boundary touches itself at a corner (two loops sharing a vertex) cannot be one CAD face:
  // it is split into its triangles (flat faces on the same surface)
  {
    const outs = new Map<string, number>();
    for (let t = 0; t < triCount; t++) if (valid[t]) for (let k = 0; k < 3; k++) {
      if (triRegion[across(t, k)!] === triRegion[t]) continue;
      const key = `${triRegion[t]}|${tv(t, k)}`;
      outs.set(key, (outs.get(key) ?? 0) + 1);
    }
    const pinched = new Set<number>();
    for (const [key, n] of outs) if (n > 1) pinched.add(+key.split('|')[0]!);
    for (let t = 0; t < triCount; t++) if (valid[t] && splitFacets.has(facetOf[t]!)) pinched.add(triRegion[t]!);
    for (let t = 0; t < triCount; t++) {
      if (!valid[t] || !pinched.has(triRegion[t]!)) continue;
      why('pinched region split into triangles');
      const id = surfaces.length;
      const A = P(tv(t, 0)), B = P(tv(t, 1));
      surfaces.push({ surf: { kind: 'plane', o: A, a: tn[t]!, x: unit(sub(B, A)) }, sense: true, facets: [] });
      triRegion[t] = id;
    }
  }

  // 4) boundaries → shared edges. A vertex is a corner when three or more regions meet there.
  const vRegions: Array<Set<number>> = Array.from({ length: nv }, () => new Set());
  for (let t = 0; t < triCount; t++) if (valid[t]) for (let k = 0; k < 3; k++) vRegions[tv(t, k)]!.add(triRegion[t]!);
  // boundary half-edges: x → y with region on the left, the other region on the right
  const isB = (t: number, k: number) => triRegion[across(t, k)!] !== triRegion[t];
  const outByVertexRegion = new Map<string, number[]>(); // `${v}|${region}` → outgoing boundary neighbours
  for (let t = 0; t < triCount; t++) if (valid[t]) for (let k = 0; k < 3; k++) {
    if (!isB(t, k)) continue;
    const x = tv(t, k), y = tv(t, (k + 1) % 3);
    const key = `${x}|${triRegion[t]}`;
    const l = outByVertexRegion.get(key);
    if (l) l.push(y); else outByVertexRegion.set(key, [y]);
  }
  const rightOf = (x: number, y: number) => triRegion[half.get(ekey(y, x))!]!; // region on the far side of x→y
  const corner = (v: number, r: number, s: number) => {
    if (vRegions[v]!.size >= 3) return true;
    // pinch: more than one boundary run of this pair passes through v
    return (outByVertexRegion.get(`${v}|${r}`)?.length ?? 0) > 1 || (outByVertexRegion.get(`${v}|${s}`)?.length ?? 0) > 1;
  };
  const chainOf = new Map<number, { id: number; pos: number }>(); // directed key (lower-region side) → chain
  interface Chain { verts: number[]; closed: boolean; left: number; right: number }
  const chains: Chain[] = [];
  for (let t = 0; t < triCount; t++) if (valid[t]) for (let k = 0; k < 3; k++) {
    if (!isB(t, k)) continue;
    const x0 = tv(t, k), y0 = tv(t, (k + 1) % 3);
    const L = triRegion[t]!, R = rightOf(x0, y0);
    if (L > R) continue; // each boundary edge is walked from the side of the lower region id
    if (chainOf.has(ekey(x0, y0))) continue;
    // walk backwards to a corner (or all the way round)
    let sx = x0, sy = y0;
    for (let g = 0; g <= nv; g++) {
      if (corner(sx, L, R)) break;
      const prev = (outByVertexRegion.get(`${sx}|${R}`) ?? []).find((q) => rightOf(sx, q) === L);
      if (prev === undefined) break;
      sy = sx; sx = prev;
      if (sx === x0) break;
    }
    // walk forward from (sx, sy)
    const vs = [sx];
    let b = sy;
    let closed = false;
    for (let g = 0; g <= nv; g++) {
      vs.push(b);
      if (b === sx) { closed = true; vs.pop(); break; }
      if (corner(b, L, R)) break;
      const cur = b;
      const nx = (outByVertexRegion.get(`${cur}|${L}`) ?? []).find((q) => rightOf(cur, q) === R);
      if (nx === undefined) break;
      b = nx;
    }
    const id = chains.length;
    chains.push({ verts: vs, closed, left: L, right: R });
    for (let i = 0; i < vs.length - (closed ? 0 : 1); i++) chainOf.set(ekey(vs[i]!, vs[(i + 1) % vs.length]!), { id, pos: i });
  }

  // edges: closed chains that are not circles are split in two (an edge needs distinct ends)
  const edges: BEdge[] = [];
  const edgeOfSeg = new Map<number, { edge: number; fwd: boolean }>(); // directed mesh edge (either way) → edge
  const usedVerts = new Map<number, number>();
  const vid = (v: number) => { let i = usedVerts.get(v); if (i === undefined) { i = usedVerts.size; usedVerts.set(v, i); } return i; };
  const edgeReg: Array<[number, number]> = [];
  const makeEdge = (vs: number[], closed: boolean, L: number, R: number) => {
    const pts = vs.map(P);
    const curve = fitCurve(closed ? [...pts, pts[0]!] : pts, closed, tol);
    const id = edges.length;
    edgeReg.push([L, R]);
    edges.push({ v0: vid(vs[0]!), v1: vid(closed ? vs[0]! : vs[vs.length - 1]!), curve, points: closed ? [...pts, pts[0]!] : pts });
    const n = closed ? vs.length : vs.length - 1;
    for (let i = 0; i < n; i++) {
      const a = vs[i]!, b = vs[(i + 1) % vs.length]!;
      edgeOfSeg.set(ekey(a, b), { edge: id, fwd: true });
      edgeOfSeg.set(ekey(b, a), { edge: id, fwd: false });
    }
  };
  for (const c of chains) {
    if (!c.closed) { makeEdge(c.verts, false, c.left, c.right); continue; }
    const pts = c.verts.map(P);
    const circ = fitCurve([...pts, pts[0]!], true, tol);
    if (circ.kind === 'circle' || c.verts.length < 4) { makeEdge(c.verts, true, c.left, c.right); continue; }
    // split at the point farthest from the start
    let far = 1, fd = 0;
    for (let i = 1; i < c.verts.length; i++) { const d = len(sub(pts[i]!, pts[0]!)); if (d > fd) { fd = d; far = i; } }
    makeEdge(c.verts.slice(0, far + 1), false, c.left, c.right);
    makeEdge([...c.verts.slice(far), c.verts[0]!], false, c.left, c.right);
  }

  // faces: boundary loops of each region, as runs of edges
  const faces: BFace[] = [];
  const stats = { plane: 0, cylinder: 0, cone: 0, sphere: 0, torus: 0, lines: 0, circles: 0, splines: 0 };
  const regionTris: number[][] = surfaces.map(() => []);
  for (let t = 0; t < triCount; t++) if (valid[t]) regionTris[triRegion[t]!]!.push(t);
  /** The surface as written for one face: its seam (u = 0) turned away from the face, a sphere's poles off to the side. */
  const faceSurface = (sf: Surf, tris: number[]): Surf => {
    if (sf.kind === 'plane') return sf;
    let m: V3 = [0, 0, 0];
    for (const t of tris) m = addv(m, addv(addv(P(tv(t, 0)), P(tv(t, 1))), P(tv(t, 2))));
    m = mul(m, 1 / (3 * tris.length));
    if (sf.kind === 'sphere') {
      const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      let avg: V3 = [0, 0, 0];
      for (const t of tris) { const n = tn[t]!; avg = addv(avg, mul(n, tArea[t]!)); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i]![j]! += n[i]! * n[j]! * tArea[t]!; }
      const a = unit(symEig(C).vec[0] as V3);
      const back = sub(avg, mul(a, dot(avg, a)));
      const x = len(back) > 1e-9 ? unit(mul(back, -1)) : perp(a);
      return { ...sf, a, x };
    }
    const d = sub(m, sf.o);
    const radial = sub(d, mul(sf.a, dot(d, sf.a)));
    return len(radial) > 1e-9 ? { ...sf, x: unit(mul(radial, -1)) } : sf;
  };
  for (let r = 0; r < surfaces.length; r++) {
    const tris = regionTris[r]!;
    if (!tris.length) continue;
    const s = surfaces[r]!;
    const next = new Map<number, number[]>();
    for (const t of tris) for (let k = 0; k < 3; k++) {
      if (!isB(t, k)) continue;
      const x = tv(t, k), y = tv(t, (k + 1) % 3);
      const l = next.get(x);
      if (l) l.push(y); else next.set(x, [y]);
    }
    const loops: BLoop[] = [];
    const loopVerts: number[][] = [];
    const cycles: number[][] = [];
    while (next.size) {
      const start = next.keys().next().value as number;
      const vs = [start];
      let cur = start;
      for (let g = 0; g < 4 * tris.length + 8; g++) {
        const outs = next.get(cur);
        if (!outs?.length) break;
        const nx = outs.pop()!;
        if (!outs.length) next.delete(cur);
        if (nx === start) break;
        vs.push(nx);
        cur = nx;
      }
      // a boundary that touches itself at a vertex is two loops
      const path: number[] = [];
      const at = new Map<number, number>();
      for (const v of vs) {
        const j = at.get(v);
        if (j !== undefined) {
          cycles.push(path.slice(j));
          for (const x of path.splice(j + 1)) at.delete(x);
          continue;
        }
        at.set(v, path.length);
        path.push(v);
      }
      cycles.push(path);
    }
    for (const vs of cycles) {
      if (vs.length < 2) continue;
      // rotate to start at an edge boundary
      const segs = vs.map((x, i) => edgeOfSeg.get(ekey(x, vs[(i + 1) % vs.length]!))!);
      if (segs.some((x) => !x)) return why('segment without edge');
      let s0 = 0;
      for (let i = 0; i < segs.length; i++) {
        const p = segs[(i - 1 + segs.length) % segs.length]!;
        if (p.edge !== segs[i]!.edge) { s0 = i; break; }
      }
      const run: Array<{ edge: number; fwd: boolean }> = [];
      for (let i = 0; i < segs.length; i++) {
        const sg = segs[(s0 + i) % segs.length]!;
        const last = run[run.length - 1];
        if (last && last.edge === sg.edge && last.fwd === sg.fwd) continue;
        run.push({ edge: sg.edge, fwd: sg.fwd });
      }
      // a closed (single-edge) loop appears once
      if (run.length > 1 && run[0]!.edge === run[run.length - 1]!.edge && run[0]!.fwd === run[run.length - 1]!.fwd) run.pop();
      loops.push({ edges: run, outer: false });
      loopVerts.push(vs);
    }
    if (!loops.length) return why('face without loops');
    const counts = new Map<number, number>();
    for (const t of tris) counts.set(faceColors[t]!, (counts.get(faceColors[t]!) ?? 0) + tArea[t]!);
    let color = faceColors[tris[0]!]!, cbest = -1;
    for (const [c, a] of counts) if (a > cbest) { cbest = a; color = c; }
    const surf = faceSurface(s.surf, tris);
    // which way the face points relative to its surface, from its own triangles
    let agree = 0;
    for (const t of tris) {
      const c = mul(addv(addv(P(tv(t, 0)), P(tv(t, 1))), P(tv(t, 2))), 1 / 3);
      agree += dot(surfNormal(s.surf, c), tn[t]!) * tArea[t]!;
    }
    s.sense = agree >= 0;
    if (s.surf.kind === 'plane') {
      // planar: every counter-clockwise loop is an outer boundary; holes go to the outer that contains them
      const N = s.surf.a;
      const u = perp(N), w = cross(N, u);
      const flat = (vs: number[]) => vs.map((v) => [dot(P(v), u), dot(P(v), w)] as [number, number]);
      const area = (q: Array<[number, number]>) => { let a = 0; for (let i = 0; i < q.length; i++) { const [x0, y0] = q[i]!, [x1, y1] = q[(i + 1) % q.length]!; a += x0 * y1 - x1 * y0; } return a / 2; };
      const polys = loopVerts.map(flat);
      const areas = polys.map(area);
      const outers = areas.map((a, i) => (a > 0 ? i : -1)).filter((i) => i >= 0);
      if (outers.length <= 1) {
        let outer = 0;
        for (let i = 1; i < loops.length; i++) if (areas[i]! > areas[outer]!) outer = i;
        loops[outer]!.outer = true;
        stats.plane++;
        faces.push({ surf, sense: s.sense, loops, color, tris });
      } else {
        const inside = (pt: [number, number], q: Array<[number, number]>) => {
          let c = false;
          for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
            const [xi, yi] = q[i]!, [xj, yj] = q[j]!;
            if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
          }
          return c;
        };
        const groups = new Map<number, BLoop[]>(outers.map((o) => [o, [{ ...loops[o]!, outer: true }]]));
        loops.forEach((l, i) => {
          if (areas[i]! > 0) return;
          const q = polys[i]!;
          const mid: [number, number] = [q.reduce((m, p) => m + p[0], 0) / q.length, q.reduce((m, p) => m + p[1], 0) / q.length];
          // smallest outer around the hole
          let best = outers[0]!, bestA = Infinity;
          for (const o of outers) if (inside(mid, polys[o]!) && areas[o]! < bestA) { bestA = areas[o]!; best = o; }
          groups.get(best)!.push(l);
        });
        for (const ls of groups.values()) { stats.plane++; faces.push({ surf, sense: s.sense, loops: ls, color, tris }); }
      }
      continue;
    }
    stats[s.surf.kind]++;
    faces.push({ surf, sense: s.sense, loops, color, tris });
  }
  // edges shorter than the tolerance collapse into a point (near-duplicate corners of the mesh)
  const vpar = Array.from({ length: usedVerts.size }, (_, i) => i);
  const vroot = (i: number): number => (vpar[i] === i ? i : (vpar[i] = vroot(vpar[i]!)));
  const dead = new Set<number>();
  edges.forEach((e, k) => {
    if (e.v0 === e.v1) return;
    let L = 0;
    for (let i = 1; i < e.points.length; i++) L += len(sub(e.points[i]!, e.points[i - 1]!));
    if (L < 1e-5 || (L < tol * 0.1 && !opts.noCollapse)) { vpar[vroot(e.v1)] = vroot(e.v0); dead.add(k); }
  });
  // an open edge whose two ends were merged by the collapse has no length left either
  for (let k = 0; k < edges.length; k++) { const e = edges[k]!; if (!dead.has(k) && e.v0 !== e.v1 && vroot(e.v0) === vroot(e.v1)) dead.add(k); }
  if (dead.size) {
    for (const f of faces) f.loops = f.loops.map((l) => ({ ...l, edges: l.edges.filter((x) => !dead.has(x.edge)) })).filter((l) => l.edges.length > 1 || (l.edges.length === 1 && edges[l.edges[0]!.edge]!.v0 === edges[l.edges[0]!.edge]!.v1));
    // faces that shrank to nothing (all their edges collapsed, or two straight edges on top of each other) are gone
    for (let i = faces.length - 1; i >= 0; i--) {
      const f = faces[i]!;
      f.loops = f.loops.filter((l) => !(l.edges.length === 2 && l.edges.every(({ edge }) => edges[edge]!.curve.kind === 'line')));
      if (!f.loops.length) faces.splice(i, 1);
    }
    for (const e of edges) { e.v0 = vroot(e.v0); e.v1 = vroot(e.v1); }
  }
  const vlist: V3[] = new Array(usedVerts.size);
  const vreg: Array<Set<number>> = Array.from({ length: usedVerts.size }, () => new Set());
  for (const [v, i] of usedVerts) { const r = vroot(i); if (!vlist[r]) vlist[r] = P(v); for (const g of vRegions[v]!) vreg[r]!.add(g); }
  for (let i = 0; i < vlist.length; i++) if (!vlist[i]) vlist[i] = vlist[vroot(i)]!;

  // 5) exact geometry: vertices onto the point where their faces meet, edges onto the curve where their two faces meet
  const maxMove = Math.max(tol2 * 2, tol * 4);
  for (let i = 0; i < vlist.length; i++) {
    if (vroot(i) !== i) continue;
    const ss = [...new Set([...vreg[i]!].map((r) => surfaces[r]!.surf))];
    const q = projectOnto(ss, vlist[i]!);
    if (q && len(sub(q, vlist[i]!)) <= maxMove) vlist[i] = q;
  }
  // corners that snapping moved onto the same point become one, and the edge between them goes
  {
    let more = false;
    for (let k = 0; k < edges.length; k++) {
      const e = edges[k]!;
      if (dead.has(k)) continue;
      const a = vroot(e.v0), z = vroot(e.v1);
      if (a === z ? e.v0 !== e.v1 : len(sub(vlist[a]!, vlist[z]!)) < 1e-5) { if (a !== z) vpar[z] = a; dead.add(k); more = true; }
    }
    if (more) {
      for (const e of edges) { e.v0 = vroot(e.v0); e.v1 = vroot(e.v1); }
      for (const f of faces) f.loops = f.loops.map((l) => ({ ...l, edges: l.edges.filter((x) => !dead.has(x.edge)) })).filter((l) => l.edges.length > 1 || (l.edges.length === 1 && edges[l.edges[0]!.edge]!.v0 === edges[l.edges[0]!.edge]!.v1));
      for (let i = faces.length - 1; i >= 0; i--) {
        const f = faces[i]!;
        f.loops = f.loops.filter((l) => !(l.edges.length === 2 && l.edges.every(({ edge }) => edges[edge]!.curve.kind === 'line')));
        if (!f.loops.length) faces.splice(i, 1);
      }
    }
  }
  edges.forEach((e, k) => {
    if (dead.has(k)) return;
    const A = surfaces[edgeReg[k]![0]]!.surf, B = surfaces[edgeReg[k]![1]]!.surf;
    const closed = e.v0 === e.v1 && e.points.length > 2;
    const pts = e.points.map((p, j) => {
      if (j === 0) return vlist[e.v0]!;
      if (j === e.points.length - 1) return vlist[e.v1]!;
      const q = projectOnto(A === B ? [A] : [A, B], p);
      return q && len(sub(q, p)) <= maxMove ? q : p;
    });
    e.points = pts;
    let c = exactCurve(A, B, pts, closed, tol, maxMove);
    // the curve has to start and end exactly on its vertices
    if (c.kind === 'circle') {
      const cc = c;
      const off = (v: V3) => Math.abs(len(sub(v, cc.o)) - cc.r) + Math.abs(dot(sub(v, cc.o), cc.a));
      if (off(vlist[e.v0]!) > 1e-5 || off(vlist[e.v1]!) > 1e-5) {
        const f2 = fitCurve(pts, closed, 1e-6);
        c = f2.kind === 'circle' ? f2 : polyline(pts);
      }
    }
    e.curve = c;
  });
  stats.plane = stats.cylinder = stats.cone = stats.sphere = stats.torus = 0;
  for (const f of faces) stats[f.surf.kind]++;
  edges.forEach((e, k) => { if (dead.has(k)) return; if (e.curve.kind === 'line') stats.lines++; else if (e.curve.kind === 'circle') stats.circles++; else stats.splines++; });
  // shells: faces joined through shared edges
  const fpar = faces.map((_, i) => i);
  const froot = (i: number): number => (fpar[i] === i ? i : (fpar[i] = froot(fpar[i]!)));
  const firstFace = new Map<number, number>();
  faces.forEach((f, i) => { for (const l of f.loops) for (const { edge } of l.edges) { const j = firstFace.get(edge); if (j === undefined) firstFace.set(edge, i); else fpar[froot(i)] = froot(j); } });
  const shellOf = new Map<number, BShell>();
  faces.forEach((f, i) => {
    const r = froot(i);
    let sh = shellOf.get(r);
    if (!sh) { sh = { faces: [], volume: 0, lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] }; shellOf.set(r, sh); }
    sh.faces.push(i);
    if (f.tris === faces[i - 1]?.tris) return; // a planar region split in several faces shares its triangles
    for (const t of f.tris) {
      const A = P(tv(t, 0)), B = P(tv(t, 1)), C = P(tv(t, 2));
      sh.volume += dot(A, cross(B, C)) / 6;
      for (const q of [A, B, C]) for (let k = 0; k < 3; k++) { sh.lo[k] = Math.min(sh.lo[k]!, q[k]!); sh.hi[k] = Math.max(sh.hi[k]!, q[k]!); }
    }
  });
  const brep: Brep = { verts: vlist, edges, faces, stats, shells: [...shellOf.values()] };
  // consistency: each edge on both of its faces' surfaces; a round face that fails goes back to flat facets
  const bad = new Set<number>();
  const lim = opts.relaxed ? tol2 : Math.max(2 * tol, 0.002);
  const edgeFaces = new Map<number, BFace[]>();
  for (const f of faces) for (const l of f.loops) for (const { edge } of l.edges) { const a = edgeFaces.get(edge); if (a) a.push(f); else edgeFaces.set(edge, [f]); }
  // how far each edge sits off its faces, and the worst of that around each vertex (its tolerance in CAD)
  const edgeDev = new Map<number, { dev: number; len: number; worst: BFace | null }>();
  const vTol = new Float64Array(vlist.length);
  const vCulprit: Array<BFace | null> = new Array(vlist.length).fill(null);
  for (const [k, fs] of edgeFaces) {
    const pts = sampleEdge(brep, edges[k]!, 12);
    let dev = 0, elen = 0, worst: BFace | null = null;
    for (const f of fs) for (const p of pts) { const d = surfDist(f.surf, p); if (d > dev) { dev = d; worst = f; } }
    for (let i = 1; i < pts.length; i++) elen += len(sub(pts[i]!, pts[i - 1]!));
    edgeDev.set(k, { dev, len: elen, worst });
    for (const v of [edges[k]!.v0, edges[k]!.v1]) if (dev > vTol[v]!) { vTol[v] = dev; vCulprit[v] = worst; }
    // flat faces are held to a tight tolerance (CAD checks their edges in the plane exactly)
    const off = fs.filter((f) => pts.some((p) => surfDist(f.surf, p) > (f.surf.kind === "plane" ? tol : lim)));
    if (!off.length) continue;
    why(`edge ${edges[k]!.curve.kind} (${edges[k]!.points.length} pts) off ${off.map((f) => f.surf.kind).join('/')}`);
    const round = fs.filter((g) => g.surf.kind !== 'plane').sort((x, y) => x.tris.length - y.tris.length);
    const offRound = off.filter((g) => g.surf.kind !== 'plane').sort((x, y) => x.tris.length - y.tris.length);
    // the round face the edge leaves is at fault (the smaller one if it leaves both); off a plane, its round neighbour
    const blame = offRound.length ? offRound.slice(0, 1) : round.slice(0, 1);
    for (const g of blame) for (const t of g.tris) bad.add(facetOf[t]!);
  }
  // each face's boundary, laid out flat in the surface's own coordinates, must be what CAD expects:
  // closed loops that do not cross, one outer loop counter-clockwise, holes clockwise and inside it
  const split = new Set<number>();
  for (const f of faces) {
    const problem = faceLoopProblem(brep, f);
    if (!problem) continue;
    why(`${f.surf.kind} face: ${problem}`);
    if (f.surf.kind === 'plane') for (const t of f.tris) split.add(facetOf[t]!);
    else for (const t of f.tris) bad.add(facetOf[t]!);
  }
  // tiny round faces are more trouble than they are worth in CAD: keep them flat
  for (const f of faces) {
    if (f.surf.kind === 'plane') continue;
    let a = 0;
    for (const t of f.tris) a += tArea[t]!;
    if (a < 1 || f.tris.length < 6) { why(`tiny ${f.surf.kind} face kept flat`); for (const t of f.tris) bad.add(facetOf[t]!); }
  }
  // loops must run edge to edge without breaks
  let broken = false;
  for (const f of faces) for (const l of f.loops) {
    const ends = l.edges.map(({ edge, fwd }) => (fwd ? [edges[edge]!.v0, edges[edge]!.v1] : [edges[edge]!.v1, edges[edge]!.v0]) as [number, number]);
    for (let i = 0; i < ends.length; i++) if (ends[i]![1] !== ends[(i + 1) % ends.length]![0]) broken = true;
  }
  if (broken) { why('a face boundary does not join up'); brokenLoops = true; }
  // a loop on a round face must not wind round the axis (or a sphere's pole): that face would need a seam
  for (const f of faces) {
    if (f.surf.kind === 'plane') continue;
    const sf = f.surf, y = cross(sf.a, sf.x);
    for (const l of f.loops) {
      let turn = 0, prev = NaN;
      for (const { edge, fwd } of l.edges) {
        const pts = sampleEdge(brep, edges[edge]!, 8);
        if (!fwd) pts.reverse();
        for (const p of pts) {
          const d = sub(p, sf.o);
          const h = dot(d, sf.a);
          const q = sub(d, mul(sf.a, h));
          if (len(q) < 1e-9) continue;
          const ang = Math.atan2(dot(q, y), dot(q, sf.x));
          if (!Number.isNaN(prev)) { let dd = ang - prev; while (dd > Math.PI) dd -= 2 * Math.PI; while (dd < -Math.PI) dd += 2 * Math.PI; turn += dd; }
          prev = ang;
        }
      }
      // whole-turn loops are fine on cylinders, cones and tori only as a pair (top and bottom of a band)
      const wraps = Math.abs(turn) > Math.PI;
      const bandOk = sf.kind !== 'sphere' && f.loops.length === 2 && f.loops.every(() => true);
      if (wraps && !bandOk) {
        why(`loop winds round the axis of a ${sf.kind}`);
        for (const t of f.tris) bad.add(facetOf[t]!);
        break;
      }
    }
  }
  // an edge must be long compared with its vertices' tolerance, or CAD sees a collapsed edge
  for (const [k, d] of edgeDev) {
    const e = edges[k]!;
    const vt = Math.max(vTol[e.v0]!, vTol[e.v1]!);
    if (vt < 1e-6 || d.len >= 4 * vt) continue;
    why(`edge ${d.len.toExponential(1)} long next to tolerance ${vt.toExponential(1)}`);
    for (const v of [e.v0, e.v1]) { const g = vCulprit[v]; if (g && g.surf.kind !== 'plane' && vTol[v]! >= vt * 0.5) for (const t of g.tris) bad.add(facetOf[t]!); }
  }
  return { brep, bad: [...bad], split: [...split], broken: brokenLoops };
}

/** Two fitted surfaces that describe the same geometry (within tolerance). */
function sameSurface(a: Surf, b: Surf, tol: number): boolean {
  if (a.kind !== b.kind) return false;
  const par = Math.abs(dot(a.a, b.a)) > 1 - 1e-5;
  const onAxis = (p: V3, s: Surf) => { const d = sub(p, s.o); return len(sub(d, mul(s.a, dot(d, s.a)))); };
  if (a.kind === 'plane' && b.kind === 'plane') return dot(a.a, b.a) > 1 - 1e-6 && Math.abs(dot(sub(b.o, a.o), a.a)) < tol;
  if (a.kind === 'cylinder' && b.kind === 'cylinder') return par && onAxis(b.o, a) < tol && Math.abs(a.r - b.r) < tol;
  if (a.kind === 'cone' && b.kind === 'cone') return dot(a.a, b.a) > 1 - 1e-5 && onAxis(b.o, a) < tol && Math.abs(a.k - b.k) < 1e-3 && Math.abs(a.r + a.k * dot(sub(b.o, a.o), a.a) - b.r) < tol;
  if (a.kind === 'sphere' && b.kind === 'sphere') return len(sub(a.o, b.o)) < tol && Math.abs(a.r - b.r) < tol;
  if (a.kind === 'torus' && b.kind === 'torus') return par && len(sub(a.o, b.o)) < tol && Math.abs(a.R - b.R) < tol && Math.abs(a.r - b.r) < tol;
  return false;
}

/** Signed distance (outside positive) and its gradient. */
function sdist(s: Surf, p: V3): number {
  const d = sub(p, s.o);
  if (s.kind === 'plane') return dot(d, s.a);
  if (s.kind === 'sphere') return len(d) - s.r;
  const h = dot(d, s.a);
  const rho = len(sub(d, mul(s.a, h)));
  if (s.kind === 'cylinder') return rho - s.r;
  if (s.kind === 'cone') return (rho - (s.r + s.k * h)) / Math.sqrt(1 + s.k * s.k);
  return Math.hypot(rho - s.R, h) - s.r;
}

/** Nearest point on all the given surfaces at once (Gauss–Newton, damped). Null if it does not settle. */
export function projectOnto(ss: Surf[], p0: V3): V3 | null {
  let p = p0;
  const m = ss.length;
  if (!m) return p0;
  for (let it = 0; it < 30; it++) {
    const f = ss.map((s) => sdist(s, p));
    if (f.every((x) => Math.abs(x) < 1e-11)) return p;
    const J = ss.map((s) => surfNormal(s, p));
    // Δ = Jᵀ (J Jᵀ + λI)⁻¹ f
    const G = J.map((a) => J.map((b) => dot(a, b)));
    for (let i = 0; i < m; i++) G[i]![i]! += 1e-10;
    const y = solveSmall(G, f);
    if (!y) return null;
    let step: V3 = [0, 0, 0];
    for (let i = 0; i < m; i++) step = addv(step, mul(J[i]!, y[i]!));
    p = sub(p, step);
    if (len(step) < 1e-13) break;
  }
  if (ss.every((s) => Math.abs(sdist(s, p)) < 1e-7)) return p;
  // nearly tangent surfaces: alternate between them (slow but steady)
  p = p0;
  for (let it = 0; it < 400; it++) {
    for (const s of ss) p = sub(p, mul(surfNormal(s, p), sdist(s, p)));
    if (ss.every((s) => Math.abs(sdist(s, p)) < 1e-8)) return p;
  }
  return ss.every((s) => Math.abs(sdist(s, p)) < 1e-6) ? p : null;
}

function solveSmall(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    if (Math.abs(M[piv]![c]!) < 1e-14) return null;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((r, i) => r[n]! / r[i]!);
}

/** Axis line shared by two round surfaces, if they have one. */
function commonAxis(A: Surf, B: Surf): { o: V3; a: V3 } | null {
  if (!revolved(A) || !revolved(B)) return null;
  const onLine = (p: V3, o: V3, a: V3) => len(cross(sub(p, o), a)) < 1e-6;
  if (A.kind === 'sphere' && B.kind === 'sphere') {
    const d = sub(B.o, A.o);
    return len(d) > 1e-9 ? { o: A.o, a: unit(d) } : null;
  }
  if (A.kind === 'sphere') return onLine(A.o, B.o, B.a) ? { o: B.o, a: B.a } : null;
  if (B.kind === 'sphere') return onLine(B.o, A.o, A.a) ? { o: A.o, a: A.a } : null;
  return Math.abs(dot(A.a, B.a)) > 1 - 1e-9 && onLine(B.o, A.o, A.a) ? { o: A.o, a: A.a } : null;
}

const revolved = (s: Surf) => s.kind === 'cylinder' || s.kind === 'cone' || s.kind === 'torus' || s.kind === 'sphere';

/** Circle through `pts` with a known centre and plane normal; direction from the order of the points. */
function circleThrough(o: V3, nrm: V3, r: number, pts: V3[]): Curve {
  let n = unit(nrm);
  let turn = 0;
  for (let i = 0; i + 1 < pts.length; i++) turn += dot(cross(sub(pts[i]!, o), sub(pts[i + 1]!, o)), n);
  if (turn < 0) n = mul(n, -1);
  const d0 = sub(pts[0]!, o);
  const x = unit(sub(d0, mul(n, dot(d0, n))));
  return { kind: 'circle', o, a: n, x, r };
}

/** The curve where surfaces A and B meet, through the (already projected) points. */
export function exactCurve(A: Surf, B: Surf, pts: V3[], closed: boolean, tol: number, maxMove: number): Curve {
  const c = exactCurve0(A, B, pts, closed, tol, maxMove);
  if (c.kind === 'line' || pts.length < 2) return c;
  // the true intersection must follow the mesh edge chain: a curve that bulges far away from it
  // (a plane nearly tangent to a sphere meets it in a tiny circle) is the wrong piece of curve
  const q = c.kind === 'bspline' ? sampleSpline(c, pts.length * 6) : arcSamples(c, pts[0]!, pts[pts.length - 1]!, closed, pts.length * 6);
  let chord = 0;
  for (let i = 0; i + 1 < pts.length; i++) chord = Math.max(chord, len(sub(pts[i + 1]!, pts[i]!)));
  let worst = 0;
  for (const x of q) { let d = Infinity; for (let i = 0; i + 1 < pts.length; i++) d = Math.min(d, segDist3(x, pts[i]!, pts[i + 1]!)); worst = Math.max(worst, d); }
  return worst > Math.max(tol * 4, 0.2 * chord) ? polyline(pts) : c;
}

function segDist3(p: V3, a: V3, b: V3): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return len(sub(p, addv(a, mul(ab, t))));
}

function exactCurve0(A: Surf, B: Surf, pts: V3[], closed: boolean, tol: number, maxMove: number): Curve {
  const guess = fitCurve(pts, closed, tol);
  if (guess.kind === 'line' && !closed) {
    // a straight edge has to lie on both faces (true for rulings and plane cuts, not for a chord across a curve)
    const a = pts[0]!, b = pts[pts.length - 1]!;
    const onBoth = [0.25, 0.5, 0.75].every((t) => { const q = addv(a, mul(sub(b, a), t)); return surfDist(A, q) <= 1e-6 && surfDist(B, q) <= 1e-6; });
    if (onBoth) return guess;
  }
  // plane against a surface of revolution, cut square to its axis (or any plane through a sphere): a circle
  const pl = A.kind === 'plane' ? A : B.kind === 'plane' ? B : null;
  const rv = pl === A ? B : A;
  if (pl && pl !== rv && revolved(rv)) {
    if (rv.kind === 'sphere') {
      const d = dot(sub(rv.o, pl.o), pl.a);
      const c = sub(rv.o, mul(pl.a, d));
      const r2 = rv.r * rv.r - d * d;
      if (r2 > 0) return circleThrough(c, pl.a, Math.sqrt(r2), pts);
    } else if (Math.abs(dot(pl.a, rv.a)) > 1 - 1e-9) {
      const h = dot(sub(pl.o, rv.o), rv.a);
      const c = addv(rv.o, mul(rv.a, h));
      const meanR = pts.reduce((m, p) => m + len(sub(p, c)), 0) / pts.length;
      let r = rv.kind === 'cylinder' ? rv.r : rv.kind === 'cone' ? rv.r + rv.k * h : NaN;
      if (rv.kind === 'torus') {
        const w = rv.r * rv.r - h * h;
        if (w >= 0) { const a1 = rv.R + Math.sqrt(w), a2 = rv.R - Math.sqrt(w); r = Math.abs(a1 - meanR) < Math.abs(a2 - meanR) ? a1 : a2; }
      }
      if (r > 0 && Math.abs(r - meanR) <= maxMove) return circleThrough(c, rv.a, r, pts);
    }
  }
  // the same round surface on both sides (a seam): rulings are lines, meridians are circles
  if (A === B) {
    if (A.kind === 'sphere' && guess.kind === 'circle') {
      // any plane cuts a sphere in a circle centred under the sphere's centre
      const d = dot(sub(A.o, guess.o), guess.a);
      const c = sub(A.o, mul(guess.a, d));
      const r2 = A.r * A.r - d * d;
      if (r2 > 0) return circleThrough(c, guess.a, Math.sqrt(r2), pts);
    }
    if (A.kind === 'torus' && guess.kind === 'circle') {
      if (Math.abs(dot(guess.a, A.a)) > 1 - 1e-6) {
        const h = dot(sub(guess.o, A.o), A.a);
        const c = addv(A.o, mul(A.a, h));
        const r = pts.reduce((m, p) => m + len(sub(p, c)), 0) / pts.length;
        return circleThrough(c, A.a, r, pts);
      }
      const mid = pts[Math.floor(pts.length / 2)]!;
      const d = sub(mid, A.o);
      const radial = unit(sub(d, mul(A.a, dot(d, A.a))));
      return circleThrough(addv(A.o, mul(radial, A.R)), cross(A.a, radial), A.r, pts);
    }
  }
  // round surfaces sharing an axis (a sphere shares any axis through its centre) meet in circles round it
  const ax = commonAxis(A, B);
  if (ax && A !== B) {
    const h = pts.reduce((m, p) => m + dot(sub(p, ax.o), ax.a), 0) / pts.length;
    const c = addv(ax.o, mul(ax.a, h));
    const r = pts.reduce((m, p) => m + len(sub(p, c)), 0) / pts.length;
    const circ = circleThrough(c, ax.a, r, pts);
    if (pts.every((p) => Math.abs(len(sub(p, c)) - r) <= 1e-6 && Math.abs(dot(sub(p, c), ax.a)) <= 1e-6)) return circ;
  }
  if (guess.kind === 'circle' && pts.length > 3) return guess;
  // general intersection: points on the true curve (denser each round) and a curve through them that stays on both surfaces
  const ss = A === B ? [A] : [A, B];
  const lim = Math.max(1e-6, tol * 0.01);
  const onBoth = (c: Curve, d: V3[]) => {
    const q = c.kind === 'bspline' ? sampleSpline(c, d.length * 4) : c.kind === 'circle' ? arcSamples(c, d[0]!, d[d.length - 1]!, closed, d.length * 4) : d;
    return q.every((x) => ss.every((s) => surfDist(s, x) <= lim));
  };
  let dense = pts;
  let last: Curve | null = null;
  for (let round = 0; round < 4; round++) {
    const next: V3[] = [dense[0]!];
    for (let i = 1; i < dense.length; i++) {
      const a = dense[i - 1]!, b = dense[i]!;
      const q0 = addv(a, mul(sub(b, a), 0.5));
      const q = projectOnto(ss, q0);
      if (q && len(sub(q, q0)) <= maxMove) next.push(q);
      next.push(b);
    }
    dense = next;
    if (dense.length < 5) continue;
    let c = fitCurve(dense, closed, Math.min(tol, 1e-6));
    if (c.kind === 'line') return c;
    if ((globalThis as unknown as { __poly?: boolean }).__poly && c.kind === 'bspline') c = polyline(dense);
    if (c.kind === 'bspline' && pl) c.ctrl = c.ctrl.map((q, i, all) => (i === 0 || i === all.length - 1 ? q : sub(q, mul(pl.a, dot(sub(q, pl.o), pl.a)))));
    last = c;
    if (onBoth(c, dense)) return c;
  }
  return last && last.kind === 'bspline' && last.degree > 1 ? last : polyline(dense);
}

/** Points along a circle arc from a to b (counter-clockwise about the circle's axis; full turn when closed). */
function arcSamples(c: Extract<Curve, { kind: 'circle' }>, a: V3, b: V3, closed: boolean, n: number): V3[] {
  const y = cross(c.a, c.x);
  const ang = (p: V3) => { const d = sub(p, c.o); return Math.atan2(dot(d, y), dot(d, c.x)); };
  const t0 = ang(a);
  let t1 = closed ? t0 + 2 * Math.PI : ang(b);
  while (t1 <= t0 + 1e-12) t1 += 2 * Math.PI;
  return Array.from({ length: n + 1 }, (_, i) => { const t = t0 + ((t1 - t0) * i) / n; return addv(c.o, addv(mul(c.x, c.r * Math.cos(t)), mul(y, c.r * Math.sin(t)))); });
}

/** Points along a B-spline (de Boor), evenly in parameter. */
export function sampleSpline(c: Extract<Curve, { kind: 'bspline' }>, n: number): V3[] {
  const U: number[] = [];
  c.knots.forEach((k, i) => { for (let m = 0; m < c.mults[i]!; m++) U.push(k); });
  const p = c.degree;
  const out: V3[] = [];
  for (let s = 0; s <= n; s++) {
    const t = U[p]! + ((U[U.length - p - 1]! - U[p]!) * s) / n;
    let k = p;
    while (k < U.length - p - 2 && t >= U[k + 1]!) k++;
    const d = Array.from({ length: p + 1 }, (_, j) => c.ctrl[k - p + j]!.slice() as V3);
    for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
      const i = k - p + j;
      const den = U[i + p - r + 1]! - U[i]!;
      const a = den ? (t - U[i]!) / den : 0;
      d[j] = addv(mul(d[j - 1]!, 1 - a), mul(d[j]!, a));
    }
    out.push(d[p]!);
  }
  return out;
}

/** Why a face's loops would upset a CAD kernel (null when they are fine). Works in the surface's (u, v). */
export function faceLoopProblem(b: Brep, f: BFace): string | null {
  const sf = f.surf;
  const y = cross(sf.a, sf.x);
  const unwrap = (x: number, prev: number | null) => { if (prev === null) return x; while (x - prev > Math.PI) x -= 2 * Math.PI; while (x - prev < -Math.PI) x += 2 * Math.PI; return x; };
  const uv = (p: V3, prevU: number | null, prevV: number | null): [number, number] => {
    const d = sub(p, sf.o);
    if (sf.kind === 'plane') return [dot(d, sf.x), dot(d, y)];
    const h = dot(d, sf.a);
    const q = sub(d, mul(sf.a, h));
    const th = unwrap(Math.atan2(dot(q, y), dot(q, sf.x)), prevU);
    if (sf.kind === 'sphere') return [th, Math.atan2(h, len(q))];
    if (sf.kind === 'torus') return [th, unwrap(Math.atan2(h, len(q) - sf.R), prevV)];
    return [th, h];
  };
  // radius scale for u so that both directions count alike
  const ru = sf.kind === 'plane' ? 1 : sf.kind === 'torus' ? sf.R : sf.kind === 'cone' ? Math.max(sf.r, 1e-6) : sf.r;
  const rv = sf.kind === 'sphere' || sf.kind === 'torus' ? sf.r : 1;
  const loops: Array<Array<[number, number]>> = [];
  for (const l of f.loops) {
    const pts: Array<[number, number]> = [];
    let prev: number | null = null, prevV: number | null = null;
    for (const { edge, fwd } of l.edges) {
      const e = b.edges[edge]!;
      const s = sampleEdge(b, e, e.curve.kind === 'line' ? 1 : 8);
      if (!fwd) s.reverse();
      for (let i = pts.length ? 1 : 0; i < s.length; i++) {
        const [u, v] = uv(s[i]!, prev, prevV);
        prev = u; prevV = v;
        pts.push([u * ru, v * rv]);
      }
    }
    // closed in (u, v)?
    const a = pts[0]!, z = pts[pts.length - 1]!;
    if (Math.abs(a[0] - z[0]) > Math.PI * ru || Math.abs(a[1] - z[1]) > Math.PI * rv * (sf.kind === 'torus' ? 1 : 1e9)) return 'loop goes round the surface';
    pts.pop();
    loops.push(pts);
  }
  const area = (q: Array<[number, number]>) => { let s = 0; for (let i = 0; i < q.length; i++) { const p = q[i]!, n = q[(i + 1) % q.length]!; s += p[0] * n[1] - n[0] * p[1]; } return s / 2; };
  const sign = f.sense ? 1 : -1;
  const areas = loops.map((q) => area(q) * sign);
  const outers = areas.filter((x) => x > 0).length;
  if (outers !== 1) return `${outers} outer loops`;
  // crossings (segments that properly cross; touching ends are allowed)
  const segs: Array<[[number, number], [number, number], number]> = [];
  loops.forEach((q, li) => { for (let i = 0; i < q.length; i++) segs.push([q[i]!, q[(i + 1) % q.length]!, li]); });
  if (segs.length <= 6000) {
    const or = (p: [number, number], q: [number, number], r: [number, number]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    let scale = 0;
    for (const [p] of segs) scale = Math.max(scale, Math.abs(p[0]), Math.abs(p[1]));
    const eps = 1e-9 * (scale * scale + 1);
    // grid buckets keep this near-linear
    const cell = Math.max(1e-9, Math.sqrt(Math.max(...areas.map(Math.abs))) / 16);
    const grid = new Map<string, number[]>();
    segs.forEach(([p, q], i) => {
      for (let gx = Math.floor(Math.min(p[0], q[0]) / cell); gx <= Math.floor(Math.max(p[0], q[0]) / cell); gx++)
        for (let gy = Math.floor(Math.min(p[1], q[1]) / cell); gy <= Math.floor(Math.max(p[1], q[1]) / cell); gy++) {
          const k = `${gx},${gy}`; const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]);
          if (grid.size > 200000) return;
        }
    });
    for (const list of grid.values()) for (let x = 0; x < list.length; x++) for (let w = x + 1; w < list.length; w++) {
      const [a1, a2] = segs[list[x]!]!, [b1, b2] = segs[list[w]!]!;
      const d1 = or(a1, a2, b1), d2 = or(a1, a2, b2), d3 = or(b1, b2, a1), d4 = or(b1, b2, a2);
      if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) return 'boundary crosses itself';
    }
  }
  // holes inside the outer loop
  const inside = (p: [number, number], q: Array<[number, number]>) => {
    let c = false;
    for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
      const [xi, yi] = q[i]!, [xj, yj] = q[j]!;
      if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const outer = loops[areas.findIndex((x) => x > 0)]!;
  for (let i = 0; i < loops.length; i++) {
    if (areas[i]! > 0) continue;
    const q = loops[i]!;
    const mid: [number, number] = [(q[0]![0] + q[1 % q.length]![0]) / 2, (q[0]![1] + q[1 % q.length]![1]) / 2];
    if (!inside(mid, outer)) return 'hole outside the outer loop';
  }
  return null;
}

function principalAxis(pts: V3[]): V3 {
  const c = centroid(pts);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pts) { const d = sub(p, c); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i]![j]! += d[i]! * d[j]!; }
  return unit(symEig(C).vec[0] as V3);
}

// ───────────────────────── edge curves ─────────────────────────
/** Line, circle or cubic B-spline through the points (in order). `closed`: last point repeats the first. */
export function fitCurve(pts: V3[], closed: boolean, tol: number): Curve {
  const n = pts.length;
  if (!closed && n === 2) return { kind: 'line' };
  if (!closed) {
    const a = pts[0]!, b = pts[n - 1]!;
    const d = unit(sub(b, a));
    let worst = 0;
    for (const p of pts) { const q = sub(p, a); worst = Math.max(worst, len(sub(q, mul(d, dot(q, d))))); }
    if (worst <= tol) return { kind: 'line' };
  }
  // circle: points on one plane and one circle, going round monotonically
  const uniq = closed ? pts.slice(0, -1) : pts;
  if (uniq.length >= 3) {
    const c = centroid(uniq);
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const p of uniq) { const d = sub(p, c); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i]![j]! += d[i]! * d[j]!; }
    const { vec } = symEig(C);
    let nrm = unit(vec[0] as V3);
    const planar = uniq.every((p) => Math.abs(dot(sub(p, c), nrm)) <= tol);
    if (planar) {
      const u = perp(nrm), v = cross(nrm, u);
      const circ = circle2d(uniq.map((p) => { const d = sub(p, c); return [dot(d, u), dot(d, v)]; }));
      if (circ) {
        const o = addv(c, addv(mul(u, circ.cx), mul(v, circ.cy)));
        const onCircle = uniq.every((p) => Math.abs(len(sub(p, o)) - circ.r) <= tol);
        // direction of travel decides the circle's axis
        let turn = 0;
        for (let i = 0; i + 1 < pts.length; i++) turn += dot(cross(sub(pts[i]!, o), sub(pts[i + 1]!, o)), nrm);
        if (turn < 0) nrm = mul(nrm, -1);
        let mono = true;
        for (let i = 0; i + 1 < pts.length; i++) if (dot(cross(sub(pts[i]!, o), sub(pts[i + 1]!, o)), nrm) <= 0) mono = false;
        if (onCircle && mono && circ.r < 1e6 * tol) return { kind: 'circle', o, a: nrm, x: unit(sub(pts[0]!, o)), r: circ.r };
      }
    }
  }
  return interpolate(pts);
}

/** Drops points that sit on top of the previous one (zero-length steps break a knot vector). Ends are kept. */
function dedupe(pts: V3[]): V3[] {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += len(sub(pts[i]!, pts[i - 1]!));
  const eps = Math.max(1e-7, total * 1e-6);
  const out: V3[] = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) if (len(sub(pts[i]!, out[out.length - 1]!)) > eps) out.push(pts[i]!);
  const last = pts[pts.length - 1]!;
  if (out.length > 1 && len(sub(last, out[out.length - 1]!)) <= eps) out.pop();
  out.push(last);
  return out;
}

/** Polyline as a degree-1 B-spline (exactly through the points, no overshoot). */
export function polyline(pts0: V3[]): Curve {
  const pts = dedupe(pts0);
  if (pts.length < 3) return { kind: 'bspline', degree: 1, ctrl: [pts0[0]!, pts0[pts0.length - 1]!], knots: [0, 1], mults: [2, 2] };
  const d: number[] = [0];
  let total = 0;
  for (let i = 1; i < pts.length; i++) { total += len(sub(pts[i]!, pts[i - 1]!)); d.push(total); }
  const knots = d.map((x) => x / (total || 1));
  const mults = knots.map((_, i) => (i === 0 || i === knots.length - 1 ? 2 : 1));
  return { kind: 'bspline', degree: 1, ctrl: pts.slice(), knots, mults };
}

/** Cubic (or lower) B-spline through the points: chord-length parameters, averaged knots (Piegl–Tiller A9.1). */
function interpolate(pts0: V3[]): Curve {
  const pts = dedupe(pts0);
  if (pts.length < 3) return polyline(pts0);
  const n = pts.length - 1;
  // a chain with a sharp turn is not a smooth intersection curve: keep it straight between points
  for (let i = 1; i < n; i++) {
    const a = unit(sub(pts[i]!, pts[i - 1]!)), b = unit(sub(pts[i + 1]!, pts[i]!));
    if (dot(a, b) < Math.cos((25 * Math.PI) / 180)) return polyline(pts);
  }
  const p = Math.min(3, n);
  const d: number[] = [0];
  let total = 0;
  for (let i = 1; i <= n; i++) { total += len(sub(pts[i]!, pts[i - 1]!)); d.push(total); }
  const u = d.map((x) => x / (total || 1));
  const U: number[] = new Array(n + p + 2).fill(0);
  for (let i = 0; i <= p; i++) { U[i] = 0; U[n + 1 + i] = 1; }
  for (let j = 1; j <= n - p; j++) { let s = 0; for (let i = j; i < j + p; i++) s += u[i]!; U[j + p] = s / p; }
  const findSpan = (t: number) => {
    if (t >= U[n + 1]!) return n;
    let lo = p, hi = n + 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t < U[mid]!) hi = mid; else lo = mid; }
    return lo;
  };
  const basis = (span: number, t: number) => {
    const N = new Array(p + 1).fill(0), left = new Array(p + 1).fill(0), right = new Array(p + 1).fill(0);
    N[0] = 1;
    for (let j = 1; j <= p; j++) {
      left[j] = t - U[span + 1 - j]!; right[j] = U[span + j]! - t;
      let saved = 0;
      for (let r = 0; r < j; r++) { const tmp = N[r] / (right[r + 1] + left[j - r]); N[r] = saved + right[r + 1] * tmp; saved = left[j - r] * tmp; }
      N[j] = saved;
    }
    return N;
  };
  // banded system A · P = Q (dense rows, nonzeros only inside the band)
  const A: number[][] = [];
  for (let k = 0; k <= n; k++) {
    const row = new Array(n + 1).fill(0);
    const span = findSpan(u[k]!);
    const N = basis(span, u[k]!);
    for (let j = 0; j <= p; j++) row[span - p + j] = N[j];
    A.push(row);
  }
  const Q = pts.map((q) => [...q]);
  for (let c = 0; c <= n; c++) {
    let piv = c;
    for (let r = c + 1; r <= Math.min(n, c + p + 1); r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    [Q[c], Q[piv]] = [Q[piv]!, Q[c]!];
    for (let r = c + 1; r <= Math.min(n, c + 2 * p + 1); r++) {
      const f = A[r]![c]! / A[c]![c]!;
      if (!f) continue;
      for (let k = c; k <= Math.min(n, c + 2 * p + 1); k++) A[r]![k]! -= f * A[c]![k]!;
      for (let k = 0; k < 3; k++) Q[r]![k]! -= f * Q[c]![k]!;
    }
  }
  for (let c = n; c >= 0; c--) {
    for (let k = c + 1; k <= Math.min(n, c + 2 * p + 1); k++) for (let m = 0; m < 3; m++) Q[c]![m]! -= A[c]![k]! * Q[k]![m]!;
    for (let m = 0; m < 3; m++) Q[c]![m]! /= A[c]![c]!;
  }
  // distinct knots with multiplicities
  const knots: number[] = [], mults: number[] = [];
  for (const k of U) {
    if (knots.length && Math.abs(knots[knots.length - 1]! - k) < 1e-12) mults[mults.length - 1]!++;
    else { knots.push(k); mults.push(1); }
  }
  return { kind: 'bspline', degree: p, ctrl: Q.map((q) => [q[0]!, q[1]!, q[2]!] as V3), knots, mults };
}

/** Points along an edge from its start vertex to its end vertex. */
export function sampleEdge(b: Brep, e: BEdge, n = 16): V3[] {
  const c = e.curve;
  const a = b.verts[e.v0]!, z = b.verts[e.v1]!;
  if (c.kind === 'line') return Array.from({ length: n + 1 }, (_, i) => addv(a, mul(sub(z, a), i / n)));
  if (c.kind === 'bspline') return sampleSpline(c, n);
  const y = cross(c.a, c.x);
  const ang = (p: V3) => { const d = sub(p, c.o); return Math.atan2(dot(d, y), dot(d, c.x)); };
  const t0 = ang(a);
  let t1 = ang(z);
  if (e.v0 === e.v1) t1 = t0 + 2 * Math.PI;
  while (t1 <= t0 + 1e-12) t1 += 2 * Math.PI;
  return Array.from({ length: n + 1 }, (_, i) => { const t = t0 + ((t1 - t0) * i) / n; return addv(c.o, addv(mul(c.x, c.r * Math.cos(t)), mul(y, c.r * Math.sin(t)))); });
}

/** Largest distance of any edge from the surfaces of the faces that use it (a B-rep sanity check). */
export function checkBrep(b: Brep): { worst: number; face: number; edge: number } {
  let worst = 0, wf = -1, we = -1;
  b.faces.forEach((f, fi) => {
    for (const l of f.loops) for (const { edge } of l.edges) {
      for (const p of sampleEdge(b, b.edges[edge]!)) {
        const d = surfDist(f.surf, p);
        if (d > worst) { worst = d; wf = fi; we = edge; }
      }
    }
  });
  return { worst, face: wf, edge: we };
}
