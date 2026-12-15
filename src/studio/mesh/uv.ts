// UV mapping: per-corner UVs (Poly.uv), seams, islands, unwrapping (LSCM like Blender's "Unwrap"),
// Smart UV Project, cube / cylinder / sphere / view projections, and island packing.
import { cross, dot, ek, faceCenter, faceNormal, len, nFaces, norm, sub, topo, triangulateFace, vget, type Poly, type V3 } from './poly';

export type UnwrapMethod = 'unwrap' | 'smart' | 'cube' | 'cylinder' | 'sphere' | 'view' | 'reset';

/** Corner index (position in fv) of vertex v in face f. */
export function cornerOf(m: Poly, f: number, v: number): number {
  for (let i = m.fo[f]!; i < m.fo[f + 1]!; i++) if (m.fv[i] === v) return i;
  return m.fo[f]!;
}

class DSU {
  p: Int32Array;
  constructor(n: number) { this.p = new Int32Array(n); for (let i = 0; i < n; i++) this.p[i] = i; }
  find(x: number): number { while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]!]!; x = this.p[x]!; } return x; }
  union(a: number, b: number) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.p[ra] = rb; }
}

/**
 * Faces grouped into islands (connected through edges that are not seams), and corners grouped into
 * UV vertices (corners of one vertex that stay joined because no seam separates them).
 */
export function seamIslands(m: Poly, seams: Set<number>, faces?: number[]) {
  const nf = nFaces(m);
  const use = faces ? new Set(faces) : null;
  const t = topo(m);
  const fdsu = new DSU(nf);
  const cdsu = new DSU(m.fv.length);
  const ne = t.edges.length / 2;
  for (let e = 0; e < ne; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    if (seams.has(ek(a, b))) continue;
    const fs = t.ef.subarray(t.efo[e]!, t.efo[e + 1]!);
    if (fs.length !== 2) continue;
    const f = fs[0]!, g = fs[1]!;
    if (use && (!use.has(f) || !use.has(g))) continue;
    fdsu.union(f, g);
    cdsu.union(cornerOf(m, f, a), cornerOf(m, g, a));
    cdsu.union(cornerOf(m, f, b), cornerOf(m, g, b));
  }
  const groups = new Map<number, number[]>();
  for (let f = 0; f < nf; f++) {
    if (use && !use.has(f)) continue;
    const r = fdsu.find(f);
    const l = groups.get(r);
    if (l) l.push(f); else groups.set(r, [f]);
  }
  return { islands: [...groups.values()], corner: cdsu };
}

/** UV islands as they are now: faces connected through edges whose UVs match on both sides. */
export function uvIslands(m: Poly, faces?: number[]): number[][] {
  if (!m.uv) return [faces ?? Array.from({ length: nFaces(m) }, (_, i) => i)];
  const uv = m.uv;
  const t = topo(m);
  const nf = nFaces(m);
  const use = faces ? new Set(faces) : null;
  const d = new DSU(nf);
  const same = (c1: number, c2: number) => Math.abs(uv[c1 * 2]! - uv[c2 * 2]!) < 1e-6 && Math.abs(uv[c1 * 2 + 1]! - uv[c2 * 2 + 1]!) < 1e-6;
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    const fs = t.ef.subarray(t.efo[e]!, t.efo[e + 1]!);
    if (fs.length !== 2) continue;
    const f = fs[0]!, g = fs[1]!;
    if (use && (!use.has(f) || !use.has(g))) continue;
    if (same(cornerOf(m, f, a), cornerOf(m, g, a)) && same(cornerOf(m, f, b), cornerOf(m, g, b))) d.union(f, g);
  }
  const groups = new Map<number, number[]>();
  for (let f = 0; f < nf; f++) {
    if (use && !use.has(f)) continue;
    const r = d.find(f);
    const l = groups.get(r);
    if (l) l.push(f); else groups.set(r, [f]);
  }
  return [...groups.values()];
}

// ------------------------------------------------------------------ LSCM

/** Least-squares conformal map of one island. Writes UVs for the island's corners into `out`. */
function lscm(m: Poly, faces: number[], corner: DSU, out: Float32Array) {
  // UV vertices of the island
  const id = new Map<number, number>();
  const pos: V3[] = [];
  const cornersOfVar: number[][] = [];
  for (const f of faces) for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) {
    const r = corner.find(c);
    let k = id.get(r);
    if (k === undefined) { k = pos.length; id.set(r, k); pos.push(vget(m, m.fv[c]!)); cornersOfVar.push([]); }
    cornersOfVar[k]!.push(c);
  }
  const n = pos.length;
  if (n < 3) { for (const l of cornersOfVar) for (const c of l) { out[c * 2] = 0; out[c * 2 + 1] = 0; } return; }
  // triangles in UV-vertex indices
  const tris: number[] = [];
  for (const f of faces) {
    const tv: number[] = [];
    triangulateFace(m, f, tv);
    for (const v of tv) tris.push(id.get(corner.find(cornerOf(m, f, v)))!);
  }
  // rows: two per triangle, entries for u (index k) and v (index n + k)
  type Row = Array<[number, number]>;
  const rows: Row[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    const i = tris[t]!, j = tris[t + 1]!, k = tris[t + 2]!;
    const p0 = pos[i]!, p1 = pos[j]!, p2 = pos[k]!;
    const e1 = sub(p1, p0), e2 = sub(p2, p0);
    const l1 = len(e1);
    const nrm = cross(e1, e2);
    const area2 = len(nrm);
    if (l1 < 1e-12 || area2 < 1e-12) continue;
    const ex = [e1[0] / l1, e1[1] / l1, e1[2] / l1] as V3;
    const ey = norm(cross(norm(nrm), ex));
    // local 2D coordinates
    const x = [0, l1, dot(e2, ex)], y = [0, 0, dot(e2, ey)];
    const s = 1 / Math.sqrt(area2);
    // W_m = (x_{m+2} - x_{m+1}) + i (y_{m+2} - y_{m+1})
    const ids = [i, j, k];
    const re: Row = [], im: Row = [];
    for (let q = 0; q < 3; q++) {
      const a = (q + 1) % 3, b = (q + 2) % 3;
      const wr = (x[b]! - x[a]!) * s, wi = (y[b]! - y[a]!) * s;
      re.push([ids[q]!, wr], [n + ids[q]!, -wi]);
      im.push([ids[q]!, wi], [n + ids[q]!, wr]);
    }
    rows.push(re, im);
  }
  // pin the two vertices farthest apart along the island's longest axis
  let lo = 0, hi = 0;
  {
    let best = -1;
    const axes: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (const ax of axes) {
      let a = 0, b = 0;
      for (let q = 1; q < n; q++) { if (dot(pos[q]!, ax) < dot(pos[a]!, ax)) a = q; if (dot(pos[q]!, ax) > dot(pos[b]!, ax)) b = q; }
      const d = len(sub(pos[a]!, pos[b]!));
      if (d > best) { best = d; lo = a; hi = b; }
    }
  }
  const pinned = new Map<number, number>([[lo, 0], [n + lo, 0], [hi, 1], [n + hi, 0]]);
  // conjugate gradient on the normal equations (A^T A x = A^T b), pinned variables moved to b
  const N = 2 * n;
  const free = (q: number) => !pinned.has(q);
  const Ax = (xv: Float64Array, outv: Float64Array) => {
    outv.fill(0);
    for (const r of rows) {
      let d = 0;
      for (const [q, w] of r) if (free(q)) d += w * xv[q]!;
      for (const [q, w] of r) if (free(q)) outv[q] = outv[q]! + w * d;
    }
  };
  const bvec = new Float64Array(N);
  for (const r of rows) {
    let d = 0;
    for (const [q, w] of r) { const pv = pinned.get(q); if (pv !== undefined) d += w * pv; }
    if (d) for (const [q, w] of r) if (free(q)) bvec[q] = bvec[q]! - w * d;
  }
  const xv = new Float64Array(N);
  // start from a planar projection (helps convergence)
  {
    const c0 = pos[lo]!, dir = norm(sub(pos[hi]!, c0));
    const an = faces.reduce<V3>((a, f) => { const fn = faceNormal(m, f); return [a[0] + fn[0], a[1] + fn[1], a[2] + fn[2]]; }, [0, 0, 0]);
    const yd = norm(cross(norm(an), dir));
    const L = len(sub(pos[hi]!, c0)) || 1;
    for (let q = 0; q < n; q++) { const d = sub(pos[q]!, c0); xv[q] = dot(d, dir) / L; xv[n + q] = dot(d, yd) / L; }
  }
  for (const [q, v] of pinned) xv[q] = v;
  const r = new Float64Array(N), p = new Float64Array(N), Ap = new Float64Array(N);
  Ax(xv, Ap);
  for (let q = 0; q < N; q++) r[q] = free(q) ? bvec[q]! - Ap[q]! : 0;
  p.set(r);
  let rr = r.reduce((a, v) => a + v * v, 0);
  const tol = 1e-14 * Math.max(1, bvec.reduce((a, v) => a + v * v, 0));
  for (let it = 0; it < Math.min(4000, N * 4) && rr > tol; it++) {
    Ax(p, Ap);
    const pAp = p.reduce((a, v, q) => a + v * Ap[q]!, 0);
    if (pAp <= 0) break;
    const alpha = rr / pAp;
    for (let q = 0; q < N; q++) if (free(q)) { xv[q] = xv[q]! + alpha * p[q]!; r[q] = r[q]! - alpha * Ap[q]!; }
    const rr2 = r.reduce((a, v) => a + v * v, 0);
    const beta = rr2 / rr;
    rr = rr2;
    for (let q = 0; q < N; q++) p[q] = free(q) ? r[q]! + beta * p[q]! : 0;
  }
  // mirror if the island came out flipped
  let signed = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t]!, b = tris[t + 1]!, c = tris[t + 2]!;
    signed += (xv[b]! - xv[a]!) * (xv[n + c]! - xv[n + a]!) - (xv[c]! - xv[a]!) * (xv[n + b]! - xv[n + a]!);
  }
  const flip = signed < 0 ? -1 : 1;
  for (let q = 0; q < n; q++) for (const c of cornersOfVar[q]!) { out[c * 2] = xv[q]!; out[c * 2 + 1] = flip * xv[n + q]!; }
}

// ------------------------------------------------------------------ projections

function planar(m: Poly, faces: number[], nrm: V3, out: Float32Array) {
  const n = norm(nrm);
  const up: V3 = Math.abs(n[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const ux = norm(cross(up, n)), uy = cross(n, ux);
  for (const f of faces) for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) {
    const p = vget(m, m.fv[c]!);
    out[c * 2] = dot(p, ux);
    out[c * 2 + 1] = dot(p, uy);
  }
}

function boundsOf(m: Poly) {
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.v.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, m.v[i + k]!); hi[k] = Math.max(hi[k]!, m.v[i + k]!); }
  return { lo, hi, c: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] as V3 };
}

/** Cylinder / sphere wrap: fixes faces that straddle the u = 0 / 1 seam. */
function wrapFix(m: Poly, faces: number[], out: Float32Array) {
  for (const f of faces) {
    let mn = Infinity, mx = -Infinity;
    for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) { mn = Math.min(mn, out[c * 2]!); mx = Math.max(mx, out[c * 2]!); }
    if (mx - mn > 0.5) for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) if (out[c * 2]! < 0.5) out[c * 2] = out[c * 2]! + 1;
  }
}

// ------------------------------------------------------------------ packing

/** Scales islands to equal texel density, rotates them to their tightest box and packs them into 0..1. */
export function packIslands(m: Poly, uv: Float32Array, islands: number[][], margin = 0.01, keepScale = false): void {
  const boxes = islands.map((faces) => {
    // texel density: 3D area vs UV area
    let a3 = 0, a2 = 0;
    for (const f of faces) {
      const tv: number[] = [];
      triangulateFace(m, f, tv);
      for (let t = 0; t < tv.length; t += 3) {
        const ca = cornerOf(m, f, tv[t]!), cb = cornerOf(m, f, tv[t + 1]!), cc = cornerOf(m, f, tv[t + 2]!);
        a3 += len(cross(sub(vget(m, tv[t + 1]!), vget(m, tv[t]!)), sub(vget(m, tv[t + 2]!), vget(m, tv[t]!)))) / 2;
        a2 += Math.abs((uv[cb * 2]! - uv[ca * 2]!) * (uv[cc * 2 + 1]! - uv[ca * 2 + 1]!) - (uv[cc * 2]! - uv[ca * 2]!) * (uv[cb * 2 + 1]! - uv[ca * 2 + 1]!)) / 2;
      }
    }
    const k = keepScale || a2 < 1e-20 ? 1 : Math.sqrt(a3 / a2);
    const corners: number[] = [];
    for (const f of faces) for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) corners.push(c);
    for (const c of corners) { uv[c * 2] = uv[c * 2]! * k; uv[c * 2 + 1] = uv[c * 2 + 1]! * k; }
    // rotation with the smallest bounding box (coarse search)
    let best = { ang: 0, area: Infinity };
    for (let d = 0; d < 90; d += 5) {
      const a = (d * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const c of corners) { const x = uv[c * 2]! * cs - uv[c * 2 + 1]! * sn, y = uv[c * 2]! * sn + uv[c * 2 + 1]! * cs; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      const area = (x1 - x0) * (y1 - y0);
      if (area < best.area - 1e-12) best = { ang: a, area };
    }
    const cs = Math.cos(best.ang), sn = Math.sin(best.ang);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const c of corners) {
      const x = uv[c * 2]! * cs - uv[c * 2 + 1]! * sn, y = uv[c * 2]! * sn + uv[c * 2 + 1]! * cs;
      uv[c * 2] = x; uv[c * 2 + 1] = y;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    // tall islands lie down
    if (y1 - y0 > x1 - x0) {
      for (const c of corners) { const x = uv[c * 2]!, y = uv[c * 2 + 1]!; uv[c * 2] = y; uv[c * 2 + 1] = -x; }
      [x0, x1, y0, y1] = [y0, y1, -x1, -x0];
    }
    for (const c of corners) { uv[c * 2] = uv[c * 2]! - x0; uv[c * 2 + 1] = uv[c * 2 + 1]! - y0; }
    return { corners, w: x1 - x0, h: y1 - y0 };
  });
  if (!boxes.length) return;
  // shelf packing into a square, tried at a few widths
  const total = boxes.reduce((a, b) => a + (b.w + 1e-9) * (b.h + 1e-9), 0);
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[b]!.h - boxes[a]!.h);
  let bestPlace: Array<[number, number]> = [], bestSide = Infinity;
  for (const f of [1, 1.1, 1.25, 1.4, 1.6, 2]) {
    const W = Math.max(Math.sqrt(total) * f, ...boxes.map((b) => b.w));
    const gap = W * margin;
    const place: Array<[number, number]> = new Array(boxes.length);
    let x = gap, y = gap, rowH = 0;
    for (const i of order) {
      const b = boxes[i]!;
      if (x + b.w + gap > W + gap && x > gap) { x = gap; y += rowH + gap; rowH = 0; }
      place[i] = [x, y];
      x += b.w + gap;
      rowH = Math.max(rowH, b.h);
    }
    const side = Math.max(W + gap, y + rowH + gap);
    if (side < bestSide) { bestSide = side; bestPlace = place; }
  }
  boxes.forEach((b, i) => {
    const [px, py] = bestPlace[i]!;
    for (const c of b.corners) { uv[c * 2] = (uv[c * 2]! + px) / bestSide; uv[c * 2 + 1] = (uv[c * 2 + 1]! + py) / bestSide; }
  });
}

/** Normalises the whole layout into 0..1 keeping proportions (projections that are already one piece). */
function fitUnit(uv: Float32Array, corners: number[]) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const c of corners) { x0 = Math.min(x0, uv[c * 2]!); x1 = Math.max(x1, uv[c * 2]!); y0 = Math.min(y0, uv[c * 2 + 1]!); y1 = Math.max(y1, uv[c * 2 + 1]!); }
  const s = Math.max(x1 - x0, y1 - y0) || 1;
  for (const c of corners) { uv[c * 2] = (uv[c * 2]! - x0) / s; uv[c * 2 + 1] = (uv[c * 2 + 1]! - y0) / s; }
}

export interface UnwrapOpts {
  /** Smart project: faces within this angle of an island's direction join it (degrees). */
  angle?: number;
  margin?: number;
  /** View projection: direction toward the viewer (world, object space). */
  viewDir?: V3;
  viewUp?: V3;
  /** Only these faces (edit mode selection); others keep their UVs. */
  faces?: number[];
}

/** New mesh with UVs from the chosen method. */
export function unwrap(m: Poly, method: UnwrapMethod, opts: UnwrapOpts = {}): Poly {
  const nf = nFaces(m);
  const uv = m.uv && m.uv.length === m.fv.length * 2 ? m.uv.slice() : new Float32Array(m.fv.length * 2);
  const faces = opts.faces?.length ? opts.faces : Array.from({ length: nf }, (_, i) => i);
  const margin = opts.margin ?? 0.01;
  const corners: number[] = [];
  for (const f of faces) for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) corners.push(c);
  if (method === 'reset') {
    // every face fills the whole square (quads map corner to corner)
    for (const f of faces) {
      const k = m.fo[f + 1]! - m.fo[f]!;
      for (let i = 0; i < k; i++) {
        const c = m.fo[f]! + i;
        if (k === 4) { const q = [[0, 0], [1, 0], [1, 1], [0, 1]][i]!; uv[c * 2] = q[0]!; uv[c * 2 + 1] = q[1]!; }
        else { const a = (i / k) * Math.PI * 2; uv[c * 2] = 0.5 + 0.5 * Math.cos(a); uv[c * 2 + 1] = 0.5 + 0.5 * Math.sin(a); }
      }
    }
    return { ...m, uv };
  }
  if (method === 'unwrap') {
    const { islands, corner } = seamIslands(m, new Set(m.seams ?? []), faces);
    for (const isl of islands) lscm(m, isl, corner, uv);
    packIslands(m, uv, islands, margin);
    return { ...m, uv };
  }
  if (method === 'view') {
    const d = norm(opts.viewDir ?? [0, -1, 0]);
    const upv = opts.viewUp ?? [0, 0, 1];
    const ux = norm(cross(upv, d)), uy = cross(d, ux);
    for (const c of corners) { const p = vget(m, m.fv[c]!); uv[c * 2] = dot(p, ux); uv[c * 2 + 1] = dot(p, uy); }
    fitUnit(uv, corners);
    return { ...m, uv };
  }
  if (method === 'cylinder' || method === 'sphere') {
    const { lo, hi, c: ctr } = boundsOf(m);
    const h = hi[2] - lo[2] || 1;
    for (const c of corners) {
      const p = vget(m, m.fv[c]!);
      const d = sub(p, ctr);
      uv[c * 2] = (Math.atan2(d[1], d[0]) / (Math.PI * 2) + 1) % 1;
      uv[c * 2 + 1] = method === 'cylinder' ? (p[2] - lo[2]) / h : Math.acos(Math.max(-1, Math.min(1, d[2] / (len(d) || 1)))) / Math.PI;
      if (method === 'sphere') uv[c * 2 + 1] = 1 - uv[c * 2 + 1]!;
    }
    wrapFix(m, faces, uv);
    fitUnit(uv, corners);
    return { ...m, uv };
  }
  // cube / smart: group faces into planar islands, project each, pack
  const fn = faces.map((f) => faceNormal(m, f));
  const islands: number[][] = [];
  const dirs: V3[] = [];
  if (method === 'cube') {
    const AX: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const byAxis = AX.map(() => [] as number[]);
    faces.forEach((f, i) => {
      const n = fn[i]!;
      let best = 0;
      for (let a = 1; a < 6; a++) if (dot(n, AX[a]!) > dot(n, AX[best]!)) best = a;
      byAxis[best]!.push(f);
    });
    // split each axis group into connected pieces
    const t = topo(m);
    byAxis.forEach((list, a) => {
      if (!list.length) return;
      const inSet = new Set(list);
      const seen = new Set<number>();
      for (const f0 of list) {
        if (seen.has(f0)) continue;
        const comp: number[] = [];
        const stack = [f0];
        seen.add(f0);
        while (stack.length) {
          const f = stack.pop()!;
          comp.push(f);
          for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) {
            const a2 = m.fv[c]!, b2 = m.fv[c + 1 < m.fo[f + 1]! ? c + 1 : m.fo[f]!]!;
            const e = t.edgeIndex.get(ek(a2, b2));
            if (e === undefined) continue;
            for (let k = t.efo[e]!; k < t.efo[e + 1]!; k++) { const g = t.ef[k]!; if (inSet.has(g) && !seen.has(g)) { seen.add(g); stack.push(g); } }
          }
        }
        islands.push(comp);
        dirs.push(AX[a]!);
      }
    });
  } else {
    // smart project: grow islands from the most common normals while faces stay within the angle
    const lim = Math.cos((((opts.angle ?? 66) as number) * Math.PI) / 180);
    const t = topo(m);
    const idx = new Map(faces.map((f, i) => [f, i]));
    const area = faces.map((f) => { let a = 0; const tv: number[] = []; triangulateFace(m, f, tv); for (let q = 0; q < tv.length; q += 3) a += len(cross(sub(vget(m, tv[q + 1]!), vget(m, tv[q]!)), sub(vget(m, tv[q + 2]!), vget(m, tv[q]!)))); return a; });
    const order = faces.map((_, i) => i).sort((a, b) => area[b]! - area[a]!);
    const owner = new Int32Array(faces.length).fill(-1);
    for (const seedI of order) {
      if (owner[seedI] !== -1) continue;
      const dir = fn[seedI]!;
      const comp: number[] = [];
      const stack = [seedI];
      owner[seedI] = islands.length;
      let acc: V3 = [0, 0, 0];
      while (stack.length) {
        const i = stack.pop()!;
        const f = faces[i]!;
        comp.push(f);
        acc = [acc[0] + fn[i]![0] * area[i]!, acc[1] + fn[i]![1] * area[i]!, acc[2] + fn[i]![2] * area[i]!];
        for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) {
          const a2 = m.fv[c]!, b2 = m.fv[c + 1 < m.fo[f + 1]! ? c + 1 : m.fo[f]!]!;
          const e = t.edgeIndex.get(ek(a2, b2));
          if (e === undefined) continue;
          for (let k = t.efo[e]!; k < t.efo[e + 1]!; k++) {
            const j = idx.get(t.ef[k]!);
            if (j === undefined || owner[j] !== -1) continue;
            if (dot(fn[j]!, dir) < lim) continue;
            owner[j] = islands.length;
            stack.push(j);
          }
        }
      }
      islands.push(comp);
      dirs.push(len(acc) > 0 ? norm(acc) : dir);
    }
  }
  islands.forEach((isl, i) => planar(m, isl, dirs[i]!, uv));
  packIslands(m, uv, islands, margin);
  return { ...m, uv };
}

/** Marks / clears seams on edges (edge keys). */
export function setSeams(m: Poly, keys: number[], on: boolean): Poly {
  const s = new Set(m.seams ?? []);
  for (const k of keys) if (on) s.add(k); else s.delete(k);
  return { ...m, seams: [...s] };
}

/** Seams along the edges where the current UVs are split (Blender's "Seams from Islands"). */
export function seamsFromIslands(m: Poly): Poly {
  if (!m.uv) return m;
  const t = topo(m);
  const out: number[] = [];
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    const fs = t.ef.subarray(t.efo[e]!, t.efo[e + 1]!);
    if (fs.length !== 2) continue;
    const f = fs[0]!, g = fs[1]!;
    const d = (c1: number, c2: number) => Math.hypot(m.uv![c1 * 2]! - m.uv![c2 * 2]!, m.uv![c1 * 2 + 1]! - m.uv![c2 * 2 + 1]!);
    if (d(cornerOf(m, f, a), cornerOf(m, g, a)) > 1e-6 || d(cornerOf(m, f, b), cornerOf(m, g, b)) > 1e-6) out.push(ek(a, b));
  }
  return { ...m, seams: out };
}

/** Moves / scales / rotates the UVs of some faces about their centre. */
export function transformUV(m: Poly, faces: number[], op: { dx?: number; dy?: number; scale?: number; rotate?: number; flipU?: boolean; flipV?: boolean }): Poly {
  if (!m.uv) return m;
  const uv = m.uv.slice();
  const corners: number[] = [];
  for (const f of faces) for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) corners.push(c);
  let cx = 0, cy = 0;
  for (const c of corners) { cx += uv[c * 2]!; cy += uv[c * 2 + 1]!; }
  cx /= corners.length || 1; cy /= corners.length || 1;
  const a = ((op.rotate ?? 0) * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a), s = op.scale ?? 1;
  for (const c of corners) {
    let x = uv[c * 2]! - cx, y = uv[c * 2 + 1]! - cy;
    if (op.flipU) x = -x;
    if (op.flipV) y = -y;
    const rx = (x * cs - y * sn) * s, ry = (x * sn + y * cs) * s;
    uv[c * 2] = cx + rx + (op.dx ?? 0);
    uv[c * 2 + 1] = cy + ry + (op.dy ?? 0);
  }
  return { ...m, uv };
}

/** Repacks the current islands. */
export function pack(m: Poly, margin = 0.01): Poly {
  if (!m.uv) return m;
  const uv = m.uv.slice();
  packIslands(m, uv, uvIslands(m), margin);
  return { ...m, uv };
}

/** Average stretch of the UVs (1 = no distortion): ratio spread of 3D vs UV triangle areas. */
export function uvStretch(m: Poly): number {
  if (!m.uv) return Infinity;
  const r: number[] = [];
  for (let f = 0; f < nFaces(m); f++) {
    const tv: number[] = [];
    triangulateFace(m, f, tv);
    for (let t = 0; t < tv.length; t += 3) {
      const ca = cornerOf(m, f, tv[t]!), cb = cornerOf(m, f, tv[t + 1]!), cc = cornerOf(m, f, tv[t + 2]!);
      const a3 = len(cross(sub(vget(m, tv[t + 1]!), vget(m, tv[t]!)), sub(vget(m, tv[t + 2]!), vget(m, tv[t]!)))) / 2;
      const u = m.uv;
      const a2 = Math.abs((u[cb * 2]! - u[ca * 2]!) * (u[cc * 2 + 1]! - u[ca * 2 + 1]!) - (u[cc * 2]! - u[ca * 2]!) * (u[cb * 2 + 1]! - u[ca * 2 + 1]!)) / 2;
      if (a3 > 1e-12) r.push(a2 / a3);
    }
  }
  if (!r.length) return Infinity;
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const dev = Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length);
  return 1 + dev / (mean || 1);
}

void faceCenter;
