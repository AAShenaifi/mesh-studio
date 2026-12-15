// Geometry sets for Geometry Nodes: mesh, curve, point cloud and instance components with
// generic attributes on their domains (Blender's GeometrySet / AttributeAccessor).
import { Matrix4 } from 'three';
import type { Poly } from '../mesh/poly';

export type Domain = 'point' | 'edge' | 'face' | 'corner' | 'spline' | 'instance';
export type AType = 'float' | 'int' | 'bool' | 'vector' | 'float2';
export interface Attr { domain: Domain; type: AType; data: Float32Array }
export type Attrs = Map<string, Attr>;
export const dimOf = (t: AType) => (t === 'vector' ? 3 : t === 'float2' ? 2 : 1);

export interface GMesh { kind: 'mesh'; pos: Float32Array; fv: Uint32Array; fo: Uint32Array; edges: Uint32Array; attrs: Attrs }
export interface GCurve { kind: 'curve'; pos: Float32Array; offsets: Uint32Array; cyclic: Uint8Array; attrs: Attrs }
export interface GPoints { kind: 'points'; pos: Float32Array; attrs: Attrs }
export interface GInst { kind: 'instances'; refs: Geometry[]; ref: Uint32Array; xf: Float32Array; attrs: Attrs }
export type Comp = GMesh | GCurve | GPoints | GInst;
/** Volume-lite: a density grid; `xf` maps grid index space (i, j, k) to object space (column-major 4×4). */
export interface GVolume { kind: 'volume'; grid: Float32Array; nx: number; ny: number; nz: number; xf: Float32Array }
export interface Geometry { mesh?: GMesh; curve?: GCurve; points?: GPoints; inst?: GInst; vol?: GVolume }

export const EMPTY: Geometry = Object.freeze({}) as Geometry;
export const isEmptyGeo = (g: Geometry) => !g.mesh && !g.curve && !g.points && !g.inst && !g.vol;

export const DOMAINS: Record<Comp['kind'], Domain[]> = {
  mesh: ['point', 'edge', 'face', 'corner'],
  curve: ['point', 'spline'],
  points: ['point'],
  instances: ['instance'],
};

// ---------------------------------------------------------------- sizes / topology

export const nPts = (m: { pos: Float32Array }) => m.pos.length / 3;
export const nFacesG = (m: GMesh) => m.fo.length - 1;
export const nEdgesG = (m: GMesh) => m.edges.length / 2;
export const nSplines = (c: GCurve) => c.offsets.length - 1;
export const nInst = (i: GInst) => i.ref.length;

export function domainSize(c: Comp, d: Domain): number {
  switch (c.kind) {
    case 'mesh': return d === 'point' ? nPts(c) : d === 'edge' ? nEdgesG(c) : d === 'face' ? nFacesG(c) : d === 'corner' ? c.fv.length : 0;
    case 'curve': return d === 'point' ? nPts(c) : d === 'spline' ? nSplines(c) : 0;
    case 'points': return d === 'point' ? nPts(c) : 0;
    case 'instances': return d === 'instance' ? nInst(c) : 0;
  }
}
/** Default (native) domain for an attribute when a component lacks the requested one. */
export const mainDomain = (c: Comp): Domain => (c.kind === 'instances' ? 'instance' : 'point');
export const hasDomain = (c: Comp, d: Domain) => DOMAINS[c.kind].includes(d);

const ekey = (a: number, b: number) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);

/** Unique edges of the faces (in first-use order) followed by `extra` loose edges. */
export function edgesOf(fv: Uint32Array, fo: Uint32Array, extra?: ArrayLike<number>): Uint32Array {
  const seen = new Set<number>();
  const out: number[] = [];
  const nf = fo.length - 1;
  for (let f = 0; f < nf; f++) {
    const s = fo[f]!, e = fo[f + 1]!;
    for (let c = s; c < e; c++) {
      const a = fv[c]!, b = fv[c + 1 < e ? c + 1 : s]!;
      if (a === b) continue;
      const k = ekey(a, b);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(Math.min(a, b), Math.max(a, b));
    }
  }
  if (extra) for (let i = 0; i + 1 < extra.length; i += 2) {
    const a = extra[i]!, b = extra[i + 1]!;
    if (a === b) continue;
    const k = ekey(a, b);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(Math.min(a, b), Math.max(a, b));
  }
  return Uint32Array.from(out);
}

/** Builds a mesh from face lists (plus optional loose edges). */
export function makeMesh(pos: ArrayLike<number>, faces: ArrayLike<number>[], loose?: ArrayLike<number>, attrs: Attrs = new Map()): GMesh {
  let n = 0;
  for (const f of faces) n += f.length;
  const fv = new Uint32Array(n);
  const fo = new Uint32Array(faces.length + 1);
  let o = 0;
  faces.forEach((f, i) => { fo[i] = o; for (let j = 0; j < f.length; j++) fv[o++] = f[j]!; });
  fo[faces.length] = o;
  return { kind: 'mesh', pos: Float32Array.from(pos), fv, fo, edges: edgesOf(fv, fo, loose), attrs };
}

export interface MTopo {
  cornerFace: Uint32Array;
  /** Edge from corner c to the next corner of its face. */
  cornerEdge: Uint32Array;
  edgeIndex: Map<number, number>;
  vco: Uint32Array; vc: Uint32Array; // corners around each vertex
  veo: Uint32Array; ve: Uint32Array; // edges around each vertex
  eco: Uint32Array; ec: Uint32Array; // corners (one per face side) on each edge
}
const topoCache = new WeakMap<GMesh, MTopo>();
export function mtopo(m: GMesh): MTopo {
  const hit = topoCache.get(m);
  if (hit) return hit;
  const nv = nPts(m), nf = nFacesG(m), ne = nEdgesG(m), nc = m.fv.length;
  const edgeIndex = new Map<number, number>();
  for (let e = 0; e < ne; e++) edgeIndex.set(ekey(m.edges[e * 2]!, m.edges[e * 2 + 1]!), e);
  const cornerFace = new Uint32Array(nc);
  const cornerEdge = new Uint32Array(nc);
  for (let f = 0; f < nf; f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    for (let c = s; c < e; c++) {
      cornerFace[c] = f;
      cornerEdge[c] = edgeIndex.get(ekey(m.fv[c]!, m.fv[c + 1 < e ? c + 1 : s]!)) ?? 0;
    }
  }
  const csr = (n: number, count: (add: (k: number, v: number) => void) => void) => {
    const cnt = new Uint32Array(n + 1);
    count((k) => { cnt[k + 1]!++; });
    for (let i = 0; i < n; i++) cnt[i + 1] = cnt[i + 1]! + cnt[i]!;
    const out = new Uint32Array(cnt[n]!);
    const fill = cnt.slice(0, n);
    count((k, v) => { out[fill[k]!++] = v; });
    return [cnt, out] as const;
  };
  const [vco, vc] = csr(nv, (add) => { for (let c = 0; c < nc; c++) add(m.fv[c]!, c); });
  const [veo, ve] = csr(nv, (add) => { for (let e = 0; e < ne; e++) { add(m.edges[e * 2]!, e); add(m.edges[e * 2 + 1]!, e); } });
  const [eco, ec] = csr(ne, (add) => { for (let c = 0; c < nc; c++) add(cornerEdge[c]!, c); });
  const t: MTopo = { cornerFace, cornerEdge, edgeIndex, vco, vc, veo, ve, eco, ec };
  topoCache.set(m, t);
  return t;
}

// ---------------------------------------------------------------- domain interpolation

function finish(out: Float32Array, cnt: Float32Array, dim: number, bool: 'any' | 'all' | null) {
  for (let i = 0; i < cnt.length; i++) {
    const n = cnt[i]!;
    for (let k = 0; k < dim; k++) {
      const v = n ? out[i * dim + k]! / n : 0;
      out[i * dim + k] = bool === 'any' ? (v > 1e-6 ? 1 : 0) : bool === 'all' ? (n && v > 1 - 1e-6 ? 1 : 0) : v;
    }
  }
  return out;
}

/** Moves values between the domains of a mesh like Blender (averages; booleans use any / all). */
export function adaptMesh(m: GMesh, data: Float32Array, dim: number, from: Domain, to: Domain, isBool = false): Float32Array {
  if (from === to) return data;
  const t = mtopo(m);
  const nTo = domainSize(m, to);
  const out = new Float32Array(nTo * dim);
  const cnt = new Float32Array(nTo);
  const acc = (dst: number, src: number) => { for (let k = 0; k < dim; k++) out[dst * dim + k] = out[dst * dim + k]! + data[src * dim + k]!; cnt[dst]!++; };
  const nf = nFacesG(m), ne = nEdgesG(m), nc = m.fv.length;
  // booleans: going to a "bigger" element is "all", to a smaller one "any"
  const rank: Record<string, number> = { point: 0, corner: 1, edge: 1, face: 2 };
  const bool = isBool ? ((rank[to] ?? 0) > (rank[from] ?? 0) ? 'all' : 'any') : null;
  if (from === 'point') {
    if (to === 'corner') { for (let c = 0; c < nc; c++) acc(c, m.fv[c]!); }
    else if (to === 'face') { for (let c = 0; c < nc; c++) acc(t.cornerFace[c]!, m.fv[c]!); }
    else if (to === 'edge') { for (let e = 0; e < ne; e++) { acc(e, m.edges[e * 2]!); acc(e, m.edges[e * 2 + 1]!); } }
  } else if (from === 'face') {
    if (to === 'corner') { for (let c = 0; c < nc; c++) acc(c, t.cornerFace[c]!); }
    else if (to === 'point') { for (let c = 0; c < nc; c++) acc(m.fv[c]!, t.cornerFace[c]!); }
    else if (to === 'edge') { for (let c = 0; c < nc; c++) acc(t.cornerEdge[c]!, t.cornerFace[c]!); }
  } else if (from === 'corner') {
    if (to === 'point') { for (let c = 0; c < nc; c++) acc(m.fv[c]!, c); }
    else if (to === 'face') { for (let c = 0; c < nc; c++) acc(t.cornerFace[c]!, c); }
    else if (to === 'edge') {
      for (let f = 0; f < nf; f++) {
        const s = m.fo[f]!, e = m.fo[f + 1]!;
        for (let c = s; c < e; c++) { const e2 = t.cornerEdge[c]!; acc(e2, c); acc(e2, c + 1 < e ? c + 1 : s); }
      }
    }
  } else if (from === 'edge') {
    if (to === 'point') { for (let e = 0; e < ne; e++) { acc(m.edges[e * 2]!, e); acc(m.edges[e * 2 + 1]!, e); } }
    else if (to === 'face') { for (let c = 0; c < nc; c++) acc(t.cornerFace[c]!, t.cornerEdge[c]!); }
    else if (to === 'corner') {
      for (let f = 0; f < nf; f++) {
        const s = m.fo[f]!, e = m.fo[f + 1]!;
        for (let c = s; c < e; c++) { acc(c, t.cornerEdge[c]!); acc(c, t.cornerEdge[c > s ? c - 1 : e - 1]!); }
      }
    }
  }
  return finish(out, cnt, dim, bool);
}

export function adaptCurve(cv: GCurve, data: Float32Array, dim: number, from: Domain, to: Domain, isBool = false): Float32Array {
  if (from === to) return data;
  const ns = nSplines(cv);
  if (from === 'point' && to === 'spline') {
    const out = new Float32Array(ns * dim), cnt = new Float32Array(ns);
    for (let s = 0; s < ns; s++) for (let p = cv.offsets[s]!; p < cv.offsets[s + 1]!; p++) { cnt[s]!++; for (let k = 0; k < dim; k++) out[s * dim + k] = out[s * dim + k]! + data[p * dim + k]!; }
    return finish(out, cnt, dim, isBool ? 'all' : null);
  }
  if (from === 'spline' && to === 'point') {
    const out = new Float32Array(nPts(cv) * dim);
    for (let s = 0; s < ns; s++) for (let p = cv.offsets[s]!; p < cv.offsets[s + 1]!; p++) for (let k = 0; k < dim; k++) out[p * dim + k] = data[s * dim + k]!;
    return out;
  }
  return new Float32Array(domainSize(cv, to) * dim);
}

export function adapt(c: Comp, data: Float32Array, dim: number, from: Domain, to: Domain, isBool = false): Float32Array {
  if (from === to) return data;
  if (c.kind === 'mesh') return adaptMesh(c, data, dim, from, to, isBool);
  if (c.kind === 'curve') return adaptCurve(c, data, dim, from, to, isBool);
  // single-domain components: any domain maps onto the only one
  return data.length === domainSize(c, mainDomain(c)) * dim ? data : new Float32Array(domainSize(c, mainDomain(c)) * dim);
}

/** Normalises a domain for a component (point clouds only have points, instances only instances). */
export function fixDomain(c: Comp, d: Domain): Domain {
  if (hasDomain(c, d)) return d;
  if (c.kind === 'curve') return d === 'face' || d === 'instance' ? 'spline' : 'point';
  return mainDomain(c);
}

// ---------------------------------------------------------------- normals / centres

export function faceNormals(m: GMesh): Float32Array {
  const nf = nFacesG(m);
  const out = new Float32Array(nf * 3);
  const p = m.pos;
  for (let f = 0; f < nf; f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    let x = 0, y = 0, z = 0;
    for (let c = s; c < e; c++) {
      const a = m.fv[c]! * 3, b = m.fv[c + 1 < e ? c + 1 : s]! * 3;
      x += (p[a + 1]! - p[b + 1]!) * (p[a + 2]! + p[b + 2]!);
      y += (p[a + 2]! - p[b + 2]!) * (p[a]! + p[b]!);
      z += (p[a]! - p[b]!) * (p[a + 1]! + p[b + 1]!);
    }
    const l = Math.hypot(x, y, z) || 1;
    out[f * 3] = x / l; out[f * 3 + 1] = y / l; out[f * 3 + 2] = z / l;
  }
  return out;
}

export function faceCenters(m: GMesh): Float32Array {
  const nf = nFacesG(m);
  const out = new Float32Array(nf * 3);
  for (let f = 0; f < nf; f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    for (let c = s; c < e; c++) for (let k = 0; k < 3; k++) out[f * 3 + k] = out[f * 3 + k]! + m.pos[m.fv[c]! * 3 + k]!;
    for (let k = 0; k < 3; k++) out[f * 3 + k] = out[f * 3 + k]! / Math.max(1, e - s);
  }
  return out;
}

export function faceAreas(m: GMesh): Float32Array {
  const nf = nFacesG(m);
  const out = new Float32Array(nf);
  const p = m.pos;
  for (let f = 0; f < nf; f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    let x = 0, y = 0, z = 0;
    for (let c = s; c < e; c++) {
      const a = m.fv[c]! * 3, b = m.fv[c + 1 < e ? c + 1 : s]! * 3;
      x += p[a + 1]! * p[b + 2]! - p[a + 2]! * p[b + 1]!;
      y += p[a + 2]! * p[b]! - p[a]! * p[b + 2]!;
      z += p[a]! * p[b + 1]! - p[a + 1]! * p[b]!;
    }
    out[f] = Math.hypot(x, y, z) / 2;
  }
  return out;
}

const normalize3 = (a: Float32Array) => {
  for (let i = 0; i < a.length; i += 3) {
    const l = Math.hypot(a[i]!, a[i + 1]!, a[i + 2]!);
    if (l > 1e-20) { a[i] = a[i]! / l; a[i + 1] = a[i + 1]! / l; a[i + 2] = a[i + 2]! / l; }
  }
  return a;
};

/** Mesh normals on any domain (points: area-weighted, corners: face normal). */
export function meshNormals(m: GMesh, d: Domain): Float32Array {
  const fn = faceNormals(m);
  if (d === 'face') return fn;
  if (d === 'corner') return adaptMesh(m, fn, 3, 'face', 'corner');
  const ar = faceAreas(m);
  const w = new Float32Array(fn.length);
  for (let f = 0; f < ar.length; f++) for (let k = 0; k < 3; k++) w[f * 3 + k] = fn[f * 3 + k]! * ar[f]!;
  return normalize3(adaptMesh(m, w, 3, 'face', d));
}

// ---------------------------------------------------------------- curves

/** Unit tangents per curve point (central differences, ends one-sided). */
export function curveTangents(cv: GCurve): Float32Array {
  const out = new Float32Array(cv.pos.length);
  const p = cv.pos;
  for (let s = 0; s < nSplines(cv); s++) {
    const a = cv.offsets[s]!, b = cv.offsets[s + 1]!, n = b - a;
    const cyc = !!cv.cyclic[s];
    for (let i = 0; i < n; i++) {
      const prev = i > 0 ? a + i - 1 : cyc ? b - 1 : a + i;
      const next = i < n - 1 ? a + i + 1 : cyc ? a : a + i;
      for (let k = 0; k < 3; k++) out[(a + i) * 3 + k] = p[next * 3 + k]! - p[prev * 3 + k]!;
    }
  }
  return normalize3(out);
}

/** Minimum-twist normals (parallel transport) per curve point. */
export function curveNormals(cv: GCurve): Float32Array {
  const T = curveTangents(cv);
  const out = new Float32Array(cv.pos.length);
  for (let s = 0; s < nSplines(cv); s++) {
    const a = cv.offsets[s]!, b = cv.offsets[s + 1]!;
    if (b <= a) continue;
    // first normal: perpendicular to the tangent, preferring the Z-ish plane like Blender's "minimum twist"
    const t0 = [T[a * 3]!, T[a * 3 + 1]!, T[a * 3 + 2]!];
    const ref = Math.abs(t0[2]!) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    // n = normalize(ref - (ref·t) t) rotated so that n ⟂ t
    let d = ref[0]! * t0[0]! + ref[1]! * t0[1]! + ref[2]! * t0[2]!;
    let n = [ref[0]! - d * t0[0]!, ref[1]! - d * t0[1]!, ref[2]! - d * t0[2]!];
    let l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    n = n.map((x) => x / l);
    for (let i = a; i < b; i++) {
      const t = [T[i * 3]!, T[i * 3 + 1]!, T[i * 3 + 2]!];
      d = n[0]! * t[0]! + n[1]! * t[1]! + n[2]! * t[2]!;
      n = [n[0]! - d * t[0]!, n[1]! - d * t[1]!, n[2]! - d * t[2]!];
      l = Math.hypot(n[0]!, n[1]!, n[2]!);
      if (l < 1e-9) n = Math.abs(t[2]!) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      else n = n.map((x) => x / l);
      out[i * 3] = n[0]!; out[i * 3 + 1] = n[1]!; out[i * 3 + 2] = n[2]!;
    }
  }
  return out;
}

/** Arc length from the start of the spline per point, and total length per spline. */
export function curveLengths(cv: GCurve): { at: Float32Array; total: Float32Array } {
  const at = new Float32Array(nPts(cv));
  const total = new Float32Array(nSplines(cv));
  const p = cv.pos;
  for (let s = 0; s < nSplines(cv); s++) {
    const a = cv.offsets[s]!, b = cv.offsets[s + 1]!;
    let L = 0;
    for (let i = a; i < b; i++) {
      at[i] = L;
      if (i + 1 < b) L += Math.hypot(p[(i + 1) * 3]! - p[i * 3]!, p[(i + 1) * 3 + 1]! - p[i * 3 + 1]!, p[(i + 1) * 3 + 2]! - p[i * 3 + 2]!);
    }
    if (cv.cyclic[s] && b - a > 1) L += Math.hypot(p[a * 3]! - p[(b - 1) * 3]!, p[a * 3 + 1]! - p[(b - 1) * 3 + 1]!, p[a * 3 + 2]! - p[(b - 1) * 3 + 2]!);
    total[s] = L;
  }
  return { at, total };
}

export function makeCurve(splines: Array<{ pts: ArrayLike<number>; cyclic: boolean }>, attrs: Attrs = new Map()): GCurve {
  let n = 0;
  for (const s of splines) n += s.pts.length / 3;
  const pos = new Float32Array(n * 3);
  const offsets = new Uint32Array(splines.length + 1);
  const cyclic = new Uint8Array(splines.length);
  let o = 0;
  splines.forEach((s, i) => { offsets[i] = o; pos.set(Array.from(s.pts), o * 3); o += s.pts.length / 3; cyclic[i] = s.cyclic ? 1 : 0; });
  offsets[splines.length] = o;
  return { kind: 'curve', pos, offsets, cyclic, attrs };
}

// ---------------------------------------------------------------- attribute propagation

/** For every new element: source elements and weights (CSR). */
export interface SrcMap { o: Uint32Array; i: Uint32Array; w: Float32Array }
export class MapBuilder {
  private o: number[] = [0];
  private i: number[] = [];
  private w: number[] = [];
  one(s: number) { this.i.push(s); this.w.push(1); this.o.push(this.i.length); return this; }
  none() { this.o.push(this.i.length); return this; }
  mix(src: ArrayLike<number>, w?: ArrayLike<number>) {
    const n = src.length;
    for (let k = 0; k < n; k++) { this.i.push(src[k]!); this.w.push(w ? w[k]! : 1 / n); }
    this.o.push(this.i.length);
    return this;
  }
  get size() { return this.o.length - 1; }
  build(): SrcMap { return { o: Uint32Array.from(this.o), i: Uint32Array.from(this.i), w: Float32Array.from(this.w) }; }
}
export const identityMap = (n: number): SrcMap => ({ o: Uint32Array.from({ length: n + 1 }, (_, k) => k), i: Uint32Array.from({ length: n }, (_, k) => k), w: new Float32Array(n).fill(1) });
export const indexMap = (idx: ArrayLike<number>): SrcMap => {
  const b = new MapBuilder();
  for (let k = 0; k < idx.length; k++) { if (idx[k]! < 0) b.none(); else b.one(idx[k]!); }
  return b.build();
};

export function mapData(data: Float32Array, dim: number, map: SrcMap, type: AType): Float32Array {
  const n = map.o.length - 1;
  const out = new Float32Array(n * dim);
  for (let e = 0; e < n; e++) {
    for (let j = map.o[e]!; j < map.o[e + 1]!; j++) {
      const s = map.i[j]!, w = map.w[j]!;
      for (let k = 0; k < dim; k++) out[e * dim + k] = out[e * dim + k]! + data[s * dim + k]! * w;
    }
    if (type === 'bool') out[e] = out[e]! > 0.5 ? 1 : 0;
    else if (type === 'int') out[e] = Math.round(out[e]!);
  }
  return out;
}

/** Copies attributes into new topology via per-domain source maps; domains without a map drop their attributes. */
export function propagate(src: Attrs, maps: Partial<Record<Domain, SrcMap>>): Attrs {
  const out: Attrs = new Map();
  for (const [name, a] of src) {
    const map = maps[a.domain];
    if (!map) continue;
    out.set(name, { domain: a.domain, type: a.type, data: mapData(a.data, dimOf(a.type), map, a.type) });
  }
  return out;
}

// ---------------------------------------------------------------- join / transform / realize

const TYPE_RANK: Record<AType, number> = { bool: 0, int: 1, float: 2, float2: 3, vector: 4 };
/** Converts attribute data between types (Blender's implicit conversions). */
export function convertData(data: Float32Array, from: AType, to: AType): Float32Array {
  if (from === to) return data;
  const df = dimOf(from), dt = dimOf(to);
  const n = data.length / df;
  const out = new Float32Array(n * dt);
  for (let i = 0; i < n; i++) {
    let s: number;
    if (df === 1) s = data[i]!;
    else { s = 0; for (let k = 0; k < df; k++) s += data[i * df + k]!; s /= df; }
    if (dt === 1) out[i] = to === 'bool' ? (s !== 0 ? 1 : 0) : to === 'int' ? Math.round(s) : s;
    else for (let k = 0; k < dt; k++) out[i * dt + k] = df === 1 ? s : k < df ? data[i * df + k]! : 0;
  }
  return out;
}

function joinAttrs(parts: Array<{ attrs: Attrs; size: (d: Domain) => number; adapt: (d: Float32Array, dim: number, f: Domain, t: Domain, b: boolean) => Float32Array }>): Attrs {
  const spec = new Map<string, { domain: Domain; type: AType }>();
  for (const p of parts) for (const [k, a] of p.attrs) {
    const s = spec.get(k);
    if (!s) spec.set(k, { domain: a.domain, type: a.type });
    else if (TYPE_RANK[a.type] > TYPE_RANK[s.type]) s.type = a.type;
  }
  const out: Attrs = new Map();
  for (const [k, s] of spec) {
    const dim = dimOf(s.type);
    const total = parts.reduce((n, p) => n + p.size(s.domain), 0);
    const data = new Float32Array(total * dim);
    let o = 0;
    for (const p of parts) {
      const a = p.attrs.get(k);
      const n = p.size(s.domain);
      if (a) {
        let d = convertData(a.data, a.type, s.type);
        if (a.domain !== s.domain) d = p.adapt(d, dim, a.domain, s.domain, s.type === 'bool');
        data.set(d.subarray(0, n * dim), o * dim);
      }
      o += n;
    }
    out.set(k, { domain: s.domain, type: s.type, data });
  }
  return out;
}

export function joinMeshesG(list: GMesh[]): GMesh | undefined {
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  let nv = 0, nc = 0, nf = 0, ne = 0;
  for (const m of list) { nv += nPts(m); nc += m.fv.length; nf += nFacesG(m); ne += nEdgesG(m); }
  const pos = new Float32Array(nv * 3), fv = new Uint32Array(nc), fo = new Uint32Array(nf + 1), edges = new Uint32Array(ne * 2);
  let ov = 0, oc = 0, of = 0, oe = 0;
  for (const m of list) {
    pos.set(m.pos, ov * 3);
    for (let i = 0; i < m.fv.length; i++) fv[oc + i] = m.fv[i]! + ov;
    for (let f = 0; f < nFacesG(m); f++) fo[of + f] = m.fo[f]! + oc;
    for (let i = 0; i < m.edges.length; i++) edges[oe * 2 + i] = m.edges[i]! + ov;
    ov += nPts(m); oc += m.fv.length; of += nFacesG(m); oe += nEdgesG(m);
  }
  fo[nf] = nc;
  const attrs = joinAttrs(list.map((m) => ({ attrs: m.attrs, size: (d: Domain) => domainSize(m, d), adapt: (d: Float32Array, dim: number, f: Domain, t: Domain, b: boolean) => adaptMesh(m, d, dim, f, t, b) })));
  return { kind: 'mesh', pos, fv, fo, edges, attrs };
}

export function joinCurves(list: GCurve[]): GCurve | undefined {
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  let np = 0, ns = 0;
  for (const c of list) { np += nPts(c); ns += nSplines(c); }
  const pos = new Float32Array(np * 3), offsets = new Uint32Array(ns + 1), cyclic = new Uint8Array(ns);
  let op = 0, os = 0;
  for (const c of list) {
    pos.set(c.pos, op * 3);
    for (let s = 0; s < nSplines(c); s++) { offsets[os + s] = c.offsets[s]! + op; cyclic[os + s] = c.cyclic[s]!; }
    op += nPts(c); os += nSplines(c);
  }
  offsets[ns] = np;
  const attrs = joinAttrs(list.map((c) => ({ attrs: c.attrs, size: (d: Domain) => domainSize(c, d), adapt: (d: Float32Array, dim: number, f: Domain, t: Domain, b: boolean) => adaptCurve(c, d, dim, f, t, b) })));
  return { kind: 'curve', pos, offsets, cyclic, attrs };
}

export function joinPoints(list: GPoints[]): GPoints | undefined {
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  const n = list.reduce((s, p) => s + nPts(p), 0);
  const pos = new Float32Array(n * 3);
  let o = 0;
  for (const p of list) { pos.set(p.pos, o * 3); o += nPts(p); }
  const attrs = joinAttrs(list.map((p) => ({ attrs: p.attrs, size: (d: Domain) => (d === 'point' ? nPts(p) : 0), adapt: (d: Float32Array) => d })));
  return { kind: 'points', pos, attrs };
}

export function joinInstances(list: GInst[]): GInst | undefined {
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  const refs: Geometry[] = [];
  const n = list.reduce((s, i) => s + nInst(i), 0);
  const ref = new Uint32Array(n), xf = new Float32Array(n * 16);
  let o = 0;
  for (const it of list) {
    const base = refs.length;
    refs.push(...it.refs);
    for (let i = 0; i < nInst(it); i++) ref[o + i] = it.ref[i]! + base;
    xf.set(it.xf, o * 16);
    o += nInst(it);
  }
  const attrs = joinAttrs(list.map((p) => ({ attrs: p.attrs, size: (d: Domain) => (d === 'instance' ? nInst(p) : 0), adapt: (d: Float32Array) => d })));
  return { kind: 'instances', refs, ref, xf, attrs };
}

export function joinGeometry(list: Geometry[]): Geometry {
  const g: Geometry = {};
  const m = joinMeshesG(list.flatMap((x) => (x.mesh ? [x.mesh] : [])));
  const c = joinCurves(list.flatMap((x) => (x.curve ? [x.curve] : [])));
  const p = joinPoints(list.flatMap((x) => (x.points ? [x.points] : [])));
  const i = joinInstances(list.flatMap((x) => (x.inst ? [x.inst] : [])));
  if (m) g.mesh = m;
  if (c) g.curve = c;
  if (p) g.points = p;
  if (i) g.inst = i;
  const vols = list.flatMap((x) => (x.vol ? [x.vol] : []));
  if (vols.length) g.vol = vols.length === 1 ? vols[0] : joinVolumes(vols);
  return g;
}

/** Joins volumes: densities of the others are resampled onto the first grid's frame (max). */
function joinVolumes(vols: GVolume[]): GVolume {
  const a = vols[0]!;
  const grid = a.grid.slice();
  const A = new Matrix4().fromArray(a.xf);
  for (const b of vols.slice(1)) {
    const toB = new Matrix4().fromArray(b.xf).invert().multiply(A).elements;
    for (let k = 0; k < a.nz; k++) for (let j = 0; j < a.ny; j++) for (let i = 0; i < a.nx; i++) {
      const x = toB[0]! * i + toB[4]! * j + toB[8]! * k + toB[12]!, y = toB[1]! * i + toB[5]! * j + toB[9]! * k + toB[13]!, z = toB[2]! * i + toB[6]! * j + toB[10]! * k + toB[14]!;
      const bi = Math.round(x), bj = Math.round(y), bk = Math.round(z);
      if (bi < 0 || bj < 0 || bk < 0 || bi >= b.nx || bj >= b.ny || bk >= b.nz) continue;
      const v = b.grid[(bk * b.ny + bj) * b.nx + bi]!;
      const o = (k * a.ny + j) * a.nx + i;
      if (v > grid[o]!) grid[o] = v;
    }
  }
  return { ...a, grid };
}

export function transformPos(pos: Float32Array, e: ArrayLike<number>): Float32Array {
  const out = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!;
    out[i] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
    out[i + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
    out[i + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
  }
  return out;
}

const NORMAL_LIKE = new Set(['normal']);
/** Applies a matrix to every component (instances are pre-multiplied). */
export function transformGeometry(g: Geometry, M: Matrix4): Geometry {
  const e = M.elements;
  const out: Geometry = {};
  if (g.mesh) out.mesh = { ...g.mesh, pos: transformPos(g.mesh.pos, e) };
  if (g.curve) out.curve = { ...g.curve, pos: transformPos(g.curve.pos, e) };
  if (g.points) out.points = { ...g.points, pos: transformPos(g.points.pos, e) };
  if (g.inst) {
    const xf = new Float32Array(g.inst.xf.length);
    const A = new Matrix4();
    for (let i = 0; i < nInst(g.inst); i++) {
      A.fromArray(g.inst.xf, i * 16).premultiply(M);
      xf.set(A.elements, i * 16);
    }
    out.inst = { ...g.inst, xf };
  }
  if (g.vol) out.vol = { ...g.vol, xf: Float32Array.from(new Matrix4().fromArray(g.vol.xf).premultiply(M).elements) };
  void NORMAL_LIKE;
  return out;
}

/** Flattens instances (recursively) into real geometry; instance attributes become point attributes. */
export function realize(g: Geometry, depth = 0): Geometry {
  if (!g.inst || depth > 16) return g.inst ? { ...g, inst: undefined } : g;
  const parts: Geometry[] = [{ mesh: g.mesh, curve: g.curve, points: g.points, vol: g.vol }];
  const it = g.inst;
  const realizedRefs = it.refs.map((r) => realize(r, depth + 1));
  const M = new Matrix4();
  for (let i = 0; i < nInst(it); i++) {
    const r = realizedRefs[it.ref[i]!];
    if (!r || isEmptyGeo(r)) continue;
    M.fromArray(it.xf, i * 16);
    let t = transformGeometry(r, M);
    if (it.attrs.size) {
      // instance attributes on the realized points
      const add = (c: GMesh | GCurve | GPoints | undefined) => {
        if (!c) return c;
        const attrs = new Map(c.attrs);
        const n = nPts(c);
        for (const [k, a] of it.attrs) {
          if (attrs.has(k)) continue;
          const dim = dimOf(a.type);
          const data = new Float32Array(n * dim);
          for (let p = 0; p < n; p++) for (let q = 0; q < dim; q++) data[p * dim + q] = a.data[i * dim + q]!;
          attrs.set(k, { domain: 'point', type: a.type, data });
        }
        return { ...c, attrs };
      };
      t = { mesh: add(t.mesh) as GMesh | undefined, curve: add(t.curve) as GCurve | undefined, points: add(t.points) as GPoints | undefined, vol: t.vol };
    }
    parts.push(t);
  }
  const out = joinGeometry(parts.map((p) => Object.fromEntries(Object.entries(p).filter(([, v]) => v)) as Geometry));
  delete out.inst;
  return out;
}

// ---------------------------------------------------------------- Poly conversion

export function fromPoly(p: Poly): GMesh {
  const attrs: Attrs = new Map();
  const nf = p.fo.length - 1;
  if (p.fm) attrs.set('material_index', { domain: 'face', type: 'int', data: Float32Array.from(p.fm) });
  if (p.uv && p.uv.length === p.fv.length * 2) attrs.set('uv_map', { domain: 'corner', type: 'float2', data: Float32Array.from(p.uv) });
  void nf;
  return { kind: 'mesh', pos: Float32Array.from(p.v), fv: Uint32Array.from(p.fv), fo: Uint32Array.from(p.fo), edges: edgesOf(p.fv, p.fo), attrs };
}

export function meshToPoly(m: GMesh | undefined): Poly {
  if (!m) return { v: new Float32Array(0), fv: new Uint32Array(0), fo: new Uint32Array([0]) };
  const out: Poly = { v: m.pos, fv: m.fv, fo: m.fo };
  const mi = m.attrs.get('material_index');
  if (mi) {
    const d = mi.domain === 'face' ? mi.data : adaptMesh(m, convertData(mi.data, mi.type, 'float'), 1, mi.domain, 'face');
    if (Array.from(d).some((x) => x)) out.fm = Uint16Array.from(d, (x) => Math.max(0, Math.round(x)));
  }
  const uv = m.attrs.get('uv_map');
  if (uv && uv.domain === 'corner' && uv.type === 'float2') out.uv = uv.data;
  return out;
}

export const geometryToPoly = (g: Geometry): Poly => meshToPoly(realize(g).mesh);

/** Every position of every component (instances realized), for bounds / hull. */
export function allPositions(g: Geometry): Float32Array {
  const r = realize(g);
  const parts = [r.mesh?.pos, r.curve?.pos, r.points?.pos].filter(Boolean) as Float32Array[];
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function instancePositions(it: GInst): Float32Array {
  const out = new Float32Array(nInst(it) * 3);
  for (let i = 0; i < nInst(it); i++) { out[i * 3] = it.xf[i * 16 + 12]!; out[i * 3 + 1] = it.xf[i * 16 + 13]!; out[i * 3 + 2] = it.xf[i * 16 + 14]!; }
  return out;
}

/** Position array of any component (instances: translations). */
export const positionsOf = (c: Comp): Float32Array => (c.kind === 'instances' ? instancePositions(c) : c.pos);

export function withPositions<C extends Comp>(c: C, pos: Float32Array): C {
  if (c.kind !== 'instances') return { ...c, pos };
  const xf = c.xf.slice();
  for (let i = 0; i < nInst(c); i++) { xf[i * 16 + 12] = pos[i * 3]!; xf[i * 16 + 13] = pos[i * 3 + 1]!; xf[i * 16 + 14] = pos[i * 3 + 2]!; }
  return { ...c, xf };
}

export const compsOf = (g: Geometry): Comp[] => [g.mesh, g.curve, g.points, g.inst].filter(Boolean) as Comp[];
export function withComp(g: Geometry, c: Comp | undefined, kind: Comp['kind']): Geometry {
  const out = { ...g };
  const key = kind === 'mesh' ? 'mesh' : kind === 'curve' ? 'curve' : kind === 'points' ? 'points' : 'inst';
  if (c) (out as Record<string, Comp>)[key] = c;
  else delete (out as Record<string, unknown>)[key];
  return out;
}
/** Applies `fn` to every component and rebuilds the set. */
export function mapComps(g: Geometry, fn: (c: Comp) => Comp | undefined): Geometry {
  let out: Geometry = g.vol ? { vol: g.vol } : {};
  for (const c of compsOf(g)) out = withComp(out, fn(c), c.kind);
  return out;
}
