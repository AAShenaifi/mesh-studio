// Polygon mesh used by the Studio workspace: vertices plus faces of any size (tris, quads, n-gons),
// like Blender's mesh. Records are immutable: every operation returns a new mesh (history keeps old ones).

export interface Poly {
  /** xyz per vertex. */
  v: Float32Array;
  /** Face vertex indices, all faces concatenated (counter-clockwise seen from outside). */
  fv: Uint32Array;
  /** Offsets into fv; face f is fv[fo[f] .. fo[f+1]). Length = faces + 1. */
  fo: Uint32Array;
  /** Per-face material slot (optional; 0 when missing). */
  fm?: Uint16Array;
  /** UV per face corner (2 floats per fv entry), like Blender's loop UVs. */
  uv?: Float32Array;
  /** Edges marked as UV seams (edge keys, see ek). */
  seams?: number[];
}

export const nVerts = (m: Poly) => m.v.length / 3;
export const nFaces = (m: Poly) => m.fo.length - 1;
export const faceOf = (m: Poly, f: number) => m.fv.subarray(m.fo[f]!, m.fo[f + 1]!);
export const faceSize = (m: Poly, f: number) => m.fo[f + 1]! - m.fo[f]!;

/** Edge key independent of direction. */
export const ek = (a: number, b: number) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
export const ekA = (k: number) => Math.floor(k / 4294967296);
export const ekB = (k: number) => k % 4294967296;

/** Builds a mesh from plain arrays. */
export function makePoly(verts: ArrayLike<number>, faces: ArrayLike<number>[], mats?: ArrayLike<number>): Poly {
  let n = 0;
  for (const f of faces) n += f.length;
  const fv = new Uint32Array(n);
  const fo = new Uint32Array(faces.length + 1);
  let o = 0;
  faces.forEach((f, i) => {
    fo[i] = o;
    for (let j = 0; j < f.length; j++) fv[o++] = f[j]!;
  });
  fo[faces.length] = o;
  const m: Poly = { v: Float32Array.from(verts), fv, fo };
  if (mats && Array.from(mats).some((x) => x)) m.fm = Uint16Array.from(mats);
  return m;
}

/** Faces as plain arrays (for operations that rebuild topology). */
export function facesOf(m: Poly): number[][] {
  const out: number[][] = [];
  for (let f = 0; f < nFaces(m); f++) out.push(Array.from(faceOf(m, f)));
  return out;
}
export const matsOf = (m: Poly) => (m.fm ? Array.from(m.fm) : new Array<number>(nFaces(m)).fill(0));

export function clonePoly(m: Poly): Poly {
  return { v: m.v.slice(), fv: m.fv.slice(), fo: m.fo.slice(), fm: m.fm?.slice(), uv: m.uv?.slice(), seams: m.seams?.slice() };
}

// ---------------------------------------------------------------- topology (cached per mesh)

export interface Topo {
  /** Unique edges as vertex pairs (a < b). */
  edges: Uint32Array;
  /** Edge key → edge index. */
  edgeIndex: Map<number, number>;
  /** Faces around each edge (CSR). */
  efo: Uint32Array;
  ef: Uint32Array;
  /** Faces around each vertex (CSR). */
  vfo: Uint32Array;
  vf: Uint32Array;
  /** Edges around each vertex (CSR). */
  veo: Uint32Array;
  ve: Uint32Array;
}

const topoCache = new WeakMap<Poly, Topo>();

export function topo(m: Poly): Topo {
  const hit = topoCache.get(m);
  if (hit) return hit;
  const nv = nVerts(m);
  const nf = nFaces(m);
  const edgeIndex = new Map<number, number>();
  const pairs: number[] = [];
  const edgeFaceCount: number[] = [];
  for (let f = 0; f < nf; f++) {
    const s = m.fo[f]!;
    const e = m.fo[f + 1]!;
    for (let i = s; i < e; i++) {
      const a = m.fv[i]!;
      const b = m.fv[i + 1 < e ? i + 1 : s]!;
      const k = ek(a, b);
      let idx = edgeIndex.get(k);
      if (idx === undefined) {
        idx = pairs.length / 2;
        edgeIndex.set(k, idx);
        pairs.push(Math.min(a, b), Math.max(a, b));
        edgeFaceCount.push(0);
      }
      edgeFaceCount[idx]!++;
    }
  }
  const ne = pairs.length / 2;
  const efo = new Uint32Array(ne + 1);
  for (let i = 0; i < ne; i++) efo[i + 1] = efo[i]! + edgeFaceCount[i]!;
  const ef = new Uint32Array(efo[ne]!);
  const fill = new Uint32Array(ne);
  const vfCount = new Uint32Array(nv);
  for (let f = 0; f < nf; f++) {
    const s = m.fo[f]!;
    const e = m.fo[f + 1]!;
    for (let i = s; i < e; i++) {
      const a = m.fv[i]!;
      const b = m.fv[i + 1 < e ? i + 1 : s]!;
      const idx = edgeIndex.get(ek(a, b))!;
      ef[efo[idx]! + fill[idx]!++] = f;
      vfCount[a]!++;
    }
  }
  const vfo = new Uint32Array(nv + 1);
  for (let i = 0; i < nv; i++) vfo[i + 1] = vfo[i]! + vfCount[i]!;
  const vf = new Uint32Array(vfo[nv]!);
  const vfill = new Uint32Array(nv);
  for (let f = 0; f < nf; f++) for (let i = m.fo[f]!; i < m.fo[f + 1]!; i++) { const a = m.fv[i]!; vf[vfo[a]! + vfill[a]!++] = f; }
  const veCount = new Uint32Array(nv);
  for (let i = 0; i < ne; i++) { veCount[pairs[i * 2]!]!++; veCount[pairs[i * 2 + 1]!]!++; }
  const veo = new Uint32Array(nv + 1);
  for (let i = 0; i < nv; i++) veo[i + 1] = veo[i]! + veCount[i]!;
  const ve = new Uint32Array(veo[nv]!);
  const efill = new Uint32Array(nv);
  for (let i = 0; i < ne; i++) {
    const a = pairs[i * 2]!;
    const b = pairs[i * 2 + 1]!;
    ve[veo[a]! + efill[a]!++] = i;
    ve[veo[b]! + efill[b]!++] = i;
  }
  const t: Topo = { edges: Uint32Array.from(pairs), edgeIndex, efo, ef, vfo, vf, veo, ve };
  topoCache.set(m, t);
  return t;
}

export const edgeFaces = (t: Topo, e: number) => t.ef.subarray(t.efo[e]!, t.efo[e + 1]!);
export const vertFaces = (t: Topo, v: number) => t.vf.subarray(t.vfo[v]!, t.vfo[v + 1]!);
export const vertEdges = (t: Topo, v: number) => t.ve.subarray(t.veo[v]!, t.veo[v + 1]!);
export const otherVert = (t: Topo, e: number, v: number) => (t.edges[e * 2]! === v ? t.edges[e * 2 + 1]! : t.edges[e * 2]!);

// ---------------------------------------------------------------- geometry helpers

export type V3 = [number, number, number];

export const vget = (m: Poly, i: number): V3 => [m.v[i * 3]!, m.v[i * 3 + 1]!, m.v[i * 3 + 2]!];
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: V3): V3 => {
  const l = len(a);
  return l > 1e-20 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
export const lerp = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Newell normal of a face (unit length; zero for degenerate faces). */
export function faceNormal(m: Poly, f: number): V3 {
  const s = m.fo[f]!;
  const e = m.fo[f + 1]!;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = s; i < e; i++) {
    const a = m.fv[i]! * 3;
    const b = m.fv[i + 1 < e ? i + 1 : s]! * 3;
    const v = m.v;
    x += (v[a + 1]! - v[b + 1]!) * (v[a + 2]! + v[b + 2]!);
    y += (v[a + 2]! - v[b + 2]!) * (v[a]! + v[b]!);
    z += (v[a]! - v[b]!) * (v[a + 1]! + v[b + 1]!);
  }
  return norm([x, y, z]);
}

export function faceCenter(m: Poly, f: number): V3 {
  const s = m.fo[f]!;
  const e = m.fo[f + 1]!;
  const c: V3 = [0, 0, 0];
  for (let i = s; i < e; i++) {
    const a = m.fv[i]! * 3;
    c[0] = c[0]! + m.v[a]!;
    c[1] = c[1]! + m.v[a + 1]!;
    c[2] = c[2]! + m.v[a + 2]!;
  }
  return mul(c, 1 / (e - s));
}

/** Area-weighted vertex normals. */
export function vertexNormals(m: Poly): Float32Array {
  const out = new Float32Array(m.v.length);
  for (let f = 0; f < nFaces(m); f++) {
    const s = m.fo[f]!;
    const e = m.fo[f + 1]!;
    // Newell (area weighted) normal
    let x = 0, y = 0, z = 0;
    for (let i = s; i < e; i++) {
      const a = m.fv[i]! * 3;
      const b = m.fv[i + 1 < e ? i + 1 : s]! * 3;
      x += (m.v[a + 1]! - m.v[b + 1]!) * (m.v[a + 2]! + m.v[b + 2]!);
      y += (m.v[a + 2]! - m.v[b + 2]!) * (m.v[a]! + m.v[b]!);
      z += (m.v[a]! - m.v[b]!) * (m.v[a + 1]! + m.v[b + 1]!);
    }
    for (let i = s; i < e; i++) {
      const a = m.fv[i]! * 3;
      out[a] = out[a]! + x;
      out[a + 1] = out[a + 1]! + y;
      out[a + 2] = out[a + 2]! + z;
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!) || 1;
    out[i] = out[i]! / l;
    out[i + 1] = out[i + 1]! / l;
    out[i + 2] = out[i + 2]! / l;
  }
  return out;
}

export function bounds(v: Float32Array): { min: V3; max: V3 } {
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const x = v[i + k]!;
      if (x < min[k]!) min[k] = x;
      if (x > max[k]!) max[k] = x;
    }
  }
  if (min[0] === Infinity) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

// ---------------------------------------------------------------- cleanup

/**
 * Removes vertices no face uses, collapses repeated vertices inside faces, drops faces with fewer
 * than three distinct vertices and exact duplicate faces. Returns the old→new vertex map too.
 */
export function compact(verts: ArrayLike<number>, faces: number[][], mats?: number[]): { mesh: Poly; vmap: Int32Array } {
  const nv = verts.length / 3;
  const keepFaces: number[][] = [];
  const keepMats: number[] = [];
  const seen = new Set<string>();
  faces.forEach((f, i) => {
    const g: number[] = [];
    for (const x of f) if (g[g.length - 1] !== x) g.push(x);
    while (g.length > 1 && g[0] === g[g.length - 1]) g.pop();
    if (new Set(g).size < 3) return;
    // canonical rotation for duplicate detection
    let mi = 0;
    for (let j = 1; j < g.length; j++) if (g[j]! < g[mi]!) mi = j;
    const key = [...g.slice(mi), ...g.slice(0, mi)].join(',');
    if (seen.has(key)) return;
    seen.add(key);
    keepFaces.push(g);
    keepMats.push(mats?.[i] ?? 0);
  });
  const vmap = new Int32Array(nv).fill(-1);
  let n = 0;
  for (const f of keepFaces) for (const x of f) if (vmap[x] === -1) vmap[x] = n++;
  const v = new Float32Array(n * 3);
  for (let i = 0; i < nv; i++) {
    const j = vmap[i]!;
    if (j < 0) continue;
    v[j * 3] = verts[i * 3]!;
    v[j * 3 + 1] = verts[i * 3 + 1]!;
    v[j * 3 + 2] = verts[i * 3 + 2]!;
  }
  return { mesh: makePoly(v, keepFaces.map((f) => f.map((x) => vmap[x]!)), keepMats), vmap };
}

/** Welds vertices closer than `dist`; `only` limits which vertices may move/merge. Returns old→new map. */
export function weldVerts(m: Poly, dist: number, only?: Set<number>): { mesh: Poly; vmap: Int32Array } {
  const nv = nVerts(m);
  const rep = new Int32Array(nv);
  for (let i = 0; i < nv; i++) rep[i] = i;
  const cell = Math.max(dist, 1e-9);
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (let i = 0; i < nv; i++) {
    if (only && !only.has(i)) continue;
    const x = m.v[i * 3]!, y = m.v[i * 3 + 1]!, z = m.v[i * 3 + 2]!;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++)
      for (let dy = -1; dy <= 1 && found < 0; dy++)
        for (let dz = -1; dz <= 1 && found < 0; dz++) {
          const list = grid.get(key(cx + dx, cy + dy, cz + dz));
          if (!list) continue;
          for (const j of list) {
            if (Math.hypot(m.v[j * 3]! - x, m.v[j * 3 + 1]! - y, m.v[j * 3 + 2]! - z) <= dist) { found = j; break; }
          }
        }
    if (found >= 0) rep[i] = found;
    else {
      const k = key(cx, cy, cz);
      const list = grid.get(k);
      if (list) list.push(i);
      else grid.set(k, [i]);
    }
  }
  const faces = facesOf(m).map((f) => f.map((x) => rep[x]!));
  const r = compact(m.v, faces, matsOf(m));
  const vmap = new Int32Array(nv);
  for (let i = 0; i < nv; i++) vmap[i] = r.vmap[rep[i]!]!;
  return { mesh: r.mesh, vmap };
}

// ---------------------------------------------------------------- triangulation

/** Ear-clipping-free fan/ear triangulation of one face, projected on its normal plane. */
export function triangulateFace(m: Poly, f: number, out: number[]) {
  const s = m.fo[f]!;
  const e = m.fo[f + 1]!;
  const n = e - s;
  if (n === 3) {
    out.push(m.fv[s]!, m.fv[s + 1]!, m.fv[s + 2]!);
    return;
  }
  if (n === 4) {
    // split along the shorter diagonal
    const a = m.fv[s]!, b = m.fv[s + 1]!, c = m.fv[s + 2]!, d = m.fv[s + 3]!;
    const d1 = len(sub(vget(m, a), vget(m, c)));
    const d2 = len(sub(vget(m, b), vget(m, d)));
    if (d1 <= d2) out.push(a, b, c, a, c, d);
    else out.push(a, b, d, b, c, d);
    return;
  }
  // ear clipping in the face plane
  const nrm = faceNormal(m, f);
  const ax = Math.abs(nrm[0]) > Math.abs(nrm[1]) ? (Math.abs(nrm[0]) > Math.abs(nrm[2]) ? 0 : 2) : Math.abs(nrm[1]) > Math.abs(nrm[2]) ? 1 : 2;
  const u = (ax + 1) % 3;
  const w = (ax + 2) % 3;
  const sign = nrm[ax]! >= 0 ? 1 : -1;
  const idx: number[] = [];
  for (let i = s; i < e; i++) idx.push(m.fv[i]!);
  const P = (i: number) => [m.v[i * 3 + u]!, m.v[i * 3 + w]!] as const;
  const area2 = (a: number, b: number, c: number) => {
    const A = P(a), B = P(b), C = P(c);
    return ((B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])) * sign;
  };
  const inside = (p: number, a: number, b: number, c: number) => area2(a, b, p) >= -1e-12 && area2(b, c, p) >= -1e-12 && area2(c, a, p) >= -1e-12;
  let guard = 0;
  while (idx.length > 3 && guard++ < 10000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length]!;
      const b = idx[i]!;
      const c = idx[(i + 1) % idx.length]!;
      if (area2(a, b, c) <= 1e-14) continue;
      let ok = true;
      for (const p of idx) if (p !== a && p !== b && p !== c && inside(p, a, b, c)) { ok = false; break; }
      if (!ok) continue;
      out.push(a, b, c);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      // degenerate polygon: fan the rest
      for (let i = 1; i < idx.length - 1; i++) out.push(idx[0]!, idx[i]!, idx[i + 1]!);
      return;
    }
  }
  out.push(idx[0]!, idx[1]!, idx[2]!);
}

/** All faces as triangles (vertex indices) plus the source face of each triangle. */
export function triangulate(m: Poly): { tris: Uint32Array; triFace: Uint32Array } {
  const out: number[] = [];
  const tf: number[] = [];
  for (let f = 0; f < nFaces(m); f++) {
    const before = out.length;
    triangulateFace(m, f, out);
    for (let i = before; i < out.length; i += 3) tf.push(f);
  }
  return { tris: Uint32Array.from(out), triFace: Uint32Array.from(tf) };
}

/** World soup (9 floats per triangle) for export / the Model tab. */
export function toSoup(m: Poly, matrix?: ArrayLike<number>): Float32Array {
  const { tris } = triangulate(m);
  const out = new Float32Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    const a = tris[i]! * 3;
    let x = m.v[a]!, y = m.v[a + 1]!, z = m.v[a + 2]!;
    if (matrix) {
      const e = matrix;
      const nx = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
      const ny = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
      const nz = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
      x = nx; y = ny; z = nz;
    }
    out[i * 3] = x;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = z;
  }
  return out;
}

/** Turns a triangle soup into a welded polygon mesh (triangles; use trisToQuads to rebuild quads). */
export function fromSoup(soup: Float32Array, tol = 1e-5): Poly {
  const map = new Map<string, number>();
  const verts: number[] = [];
  const faces: number[][] = [];
  const q = (x: number) => Math.round(x / tol);
  for (let t = 0; t < soup.length / 9; t++) {
    const f: number[] = [];
    for (let k = 0; k < 3; k++) {
      const o = t * 9 + k * 3;
      const key = `${q(soup[o]!)},${q(soup[o + 1]!)},${q(soup[o + 2]!)}`;
      let i = map.get(key);
      if (i === undefined) {
        i = verts.length / 3;
        map.set(key, i);
        verts.push(soup[o]!, soup[o + 1]!, soup[o + 2]!);
      }
      f.push(i);
    }
    faces.push(f);
  }
  return compact(verts, faces).mesh;
}

/** Signed volume (positive when faces point outward). */
export function volume(m: Poly): number {
  const { tris } = triangulate(m);
  let vol = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const a = vget(m, tris[i]!), b = vget(m, tris[i + 1]!), c = vget(m, tris[i + 2]!);
    vol += dot(a, cross(b, c)) / 6;
  }
  return vol;
}

/** Edges with exactly one face (open borders). */
export function boundaryEdges(m: Poly): number[] {
  const t = topo(m);
  const out: number[] = [];
  for (let e = 0; e < t.edges.length / 2; e++) if (t.efo[e + 1]! - t.efo[e]! === 1) out.push(e);
  return out;
}

/** True when every edge has exactly two faces. */
export function isClosed(m: Poly): boolean {
  const t = topo(m);
  for (let e = 0; e < t.edges.length / 2; e++) if (t.efo[e + 1]! - t.efo[e]! !== 2) return false;
  return true;
}
