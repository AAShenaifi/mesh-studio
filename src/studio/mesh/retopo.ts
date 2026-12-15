// Retopology geometry: surface queries on a reference mesh (BVH), Shrinkwrap, quad remeshing
// (surface nets on a signed-distance grid → an all-quad mesh, relaxed and projected back onto the
// surface) and planar decimation (dissolves near-coplanar faces into n-gons).
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Ray, Uint32BufferAttribute, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { bounds, dot, ek, edgeFaces, faceNormal, makePoly, matsOf, nFaces, nVerts, topo, triangulate, vertexNormals, type Poly, type V3 } from './poly';
import { dissolveEdges, dissolveVerts } from './ops';

export interface SurfaceQuery {
  bvh: MeshBVH;
  pos: Float32Array;
  index: Uint32Array;
  closest: (p: Vector3) => { point: Vector3; normal: Vector3; distance: number; tri: number } | null;
  raycast: (origin: Vector3, dir: Vector3, far?: number) => { point: Vector3; normal: Vector3; distance: number } | null;
  /** Inside a closed mesh (closest-normal test, ray parity when ambiguous). */
  inside: (p: Vector3) => boolean;
}

const cache = new WeakMap<Poly, SurfaceQuery>();

/** BVH-backed surface queries for a mesh (cached per mesh). */
export function surfaceQuery(m: Poly): SurfaceQuery | null {
  if (!nFaces(m)) return null;
  const hit = cache.get(m);
  if (hit) return hit;
  const { tris } = triangulate(m);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(m.v.slice(), 3));
  g.setIndex(new Uint32BufferAttribute(Uint32Array.from(tris), 1));
  const bvh = new MeshBVH(g);
  const pos = m.v;
  const index = g.getIndex()!.array as Uint32Array;
  const triNormal = (t: number) => {
    const a = index[t * 3]!, b = index[t * 3 + 1]!, c = index[t * 3 + 2]!;
    const A = new Vector3(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]);
    const B = new Vector3(pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]);
    const C = new Vector3(pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2]);
    return B.sub(A).cross(C.sub(A)).normalize();
  };
  const target = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const closest: SurfaceQuery['closest'] = (p) => {
    const r = bvh.closestPointToPoint(p, target as never) as typeof target | null;
    if (!r) return null;
    return { point: r.point.clone(), normal: triNormal(r.faceIndex), distance: r.distance, tri: r.faceIndex };
  };
  const raycast: SurfaceQuery['raycast'] = (origin, dir, far = Infinity) => {
    const h = bvh.raycastFirst(new Ray(origin, dir.clone().normalize()), DoubleSide, 0, far) as { point: Vector3; distance: number; faceIndex?: number } | null;
    if (!h) return null;
    return { point: h.point.clone(), normal: triNormal(h.faceIndex ?? 0), distance: h.distance };
  };
  const parity = (p: Vector3) => {
    const hits = bvh.raycast(new Ray(p, new Vector3(0.5773, 0.5774, 0.5772).normalize()), DoubleSide) as unknown[];
    return hits.length % 2 === 1;
  };
  const inside = (p: Vector3) => {
    const c = closest(p);
    if (!c) return false;
    const d = p.clone().sub(c.point);
    const s = d.dot(c.normal);
    if (c.distance > 1e-9 && Math.abs(s) > 0.5 * c.distance) return s < 0;
    return parity(p);
  };
  const q: SurfaceQuery = { bvh, pos, index, closest, raycast, inside };
  cache.set(m, q);
  return q;
}

// ---------------------------------------------------------------- shrinkwrap

export type ShrinkMode = 'nearest' | 'project' | 'vertex';

/** Moves every vertex onto the target surface (target in the same space as the mesh). */
export function shrinkwrapMesh(m: Poly, target: Poly, mode: ShrinkMode, offset: number, axis: 'normal' | 'x' | 'y' | 'z' = 'normal', negative = true, positive = true): Poly {
  const q = surfaceQuery(target);
  if (!q || !nVerts(m)) return m;
  const v = m.v.slice();
  const n = mode === 'project' && axis === 'normal' ? vertexNormals(m) : null;
  const p = new Vector3();
  for (let i = 0; i < nVerts(m); i++) {
    p.set(m.v[i * 3]!, m.v[i * 3 + 1]!, m.v[i * 3 + 2]!);
    let out: Vector3 | null = null;
    if (mode === 'project') {
      const dir = n ? new Vector3(n[i * 3]!, n[i * 3 + 1]!, n[i * 3 + 2]!) : new Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
      if (dir.lengthSq() < 1e-12) continue;
      dir.normalize();
      const a = positive ? q.raycast(p, dir) : null;
      const b = negative ? q.raycast(p, dir.clone().negate()) : null;
      const h = a && b ? (a.distance <= b.distance ? a : b) : a ?? b;
      if (!h) continue;
      // the offset goes along the surface normal, on the side the vertex came from
      const side = p.clone().sub(h.point).dot(h.normal) >= 0 ? 1 : -1;
      out = h.point.clone().addScaledVector(h.normal, offset * side);
    } else {
      const c = q.closest(p);
      if (!c) continue;
      if (mode === 'vertex') {
        // nearest corner of the closest triangle
        let best = 0, bd = Infinity;
        for (let k = 0; k < 3; k++) {
          const vi = q.index[c.tri * 3 + k]!;
          const d = (q.pos[vi * 3]! - p.x) ** 2 + (q.pos[vi * 3 + 1]! - p.y) ** 2 + (q.pos[vi * 3 + 2]! - p.z) ** 2;
          if (d < bd) { bd = d; best = vi; }
        }
        out = new Vector3(q.pos[best * 3], q.pos[best * 3 + 1], q.pos[best * 3 + 2]);
      } else out = c.point.clone();
      if (offset) {
        // keep the offset on the side the vertex came from
        const dir = p.clone().sub(c.point);
        const side = dir.dot(c.normal) >= 0 ? 1 : -1;
        out.addScaledVector(c.normal, offset * side);
      }
    }
    v[i * 3] = out.x; v[i * 3 + 1] = out.y; v[i * 3 + 2] = out.z;
  }
  return { ...m, v };
}

// ---------------------------------------------------------------- planar decimate

/** Dissolves edges between faces flatter than `angleDeg`, then straight 2-valent vertices. */
export function planarDecimate(m: Poly, angleDeg: number): Poly {
  const lim = Math.cos((Math.max(0, angleDeg) * Math.PI) / 180);
  const t = topo(m);
  const fm = matsOf(m);
  const keys = new Set<number>();
  const fn: V3[] = [];
  for (let f = 0; f < nFaces(m); f++) fn.push(faceNormal(m, f));
  for (let e = 0; e < t.edges.length / 2; e++) {
    const fs = edgeFaces(t, e);
    if (fs.length !== 2 || fm[fs[0]!] !== fm[fs[1]!]) continue;
    if (dot(fn[fs[0]!]!, fn[fs[1]!]!) >= lim) keys.add(ek(t.edges[e * 2]!, t.edges[e * 2 + 1]!));
  }
  let out = keys.size ? dissolveEdges(m, keys).mesh : m;
  // straight vertices left on the borders of the merged faces
  const t2 = topo(out);
  const straight = new Set<number>();
  for (let v = 0; v < nVerts(out); v++) {
    if (t2.veo[v + 1]! - t2.veo[v]! !== 2) continue;
    const e1 = t2.ve[t2.veo[v]!]!, e2 = t2.ve[t2.veo[v]! + 1]!;
    const o1 = t2.edges[e1 * 2] === v ? t2.edges[e1 * 2 + 1]! : t2.edges[e1 * 2]!;
    const o2 = t2.edges[e2 * 2] === v ? t2.edges[e2 * 2 + 1]! : t2.edges[e2 * 2]!;
    const a = new Vector3(out.v[o1 * 3]! - out.v[v * 3]!, out.v[o1 * 3 + 1]! - out.v[v * 3 + 1]!, out.v[o1 * 3 + 2]! - out.v[v * 3 + 2]!).normalize();
    const b = new Vector3(out.v[o2 * 3]! - out.v[v * 3]!, out.v[o2 * 3 + 1]! - out.v[v * 3 + 1]!, out.v[o2 * 3 + 2]! - out.v[v * 3 + 2]!).normalize();
    if (a.dot(b) <= -lim) straight.add(v);
  }
  if (straight.size) out = dissolveVerts(out, straight).mesh;
  return out;
}

// ---------------------------------------------------------------- quad remesh

export interface QuadRemeshResult { mesh: Poly; quads: number; faces: number; cell: number }

/**
 * Quad remesh: samples the signed distance on a grid sized for `targetFaces`, builds an all-quad
 * surface (surface nets: one vertex per cell crossing the surface, one quad per crossing grid
 * edge), then relaxes it while projecting back onto the original surface. Needs a closed mesh.
 */
export function quadRemesh(m: Poly, targetFaces: number, relax = 4): QuadRemeshResult {
  const q = surfaceQuery(m);
  if (!q) throw new Error('The mesh has no faces.');
  // surface area → cell size
  const { tris } = triangulate(m);
  let area = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i]!, b = tris[i + 1]!, c = tris[i + 2]!;
    const A = new Vector3(m.v[a * 3], m.v[a * 3 + 1], m.v[a * 3 + 2]);
    const B = new Vector3(m.v[b * 3], m.v[b * 3 + 1], m.v[b * 3 + 2]).sub(A);
    const C = new Vector3(m.v[c * 3], m.v[c * 3 + 1], m.v[c * 3 + 2]).sub(A);
    area += B.cross(C).length() / 2;
  }
  const bb = bounds(m.v);
  const size = [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]];
  let h = Math.sqrt(area / Math.max(6, targetFaces));
  // keep the grid within ~2.5 M samples
  const maxDim = 140;
  h = Math.max(h, Math.max(...size) / (maxDim - 4));
  const o: V3 = [bb.min[0] - 1.5 * h, bb.min[1] - 1.5 * h, bb.min[2] - 1.5 * h];
  const N = size.map((s) => Math.ceil((s + 3 * h) / h) + 1) as [number, number, number];
  const [nx, ny, nz] = N;
  const idx = (i: number, j: number, k: number) => (k * ny + j) * nx + i;
  const sdf = new Float32Array(nx * ny * nz);
  const p = new Vector3();
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    p.set(o[0] + i * h, o[1] + j * h, o[2] + k * h);
    const c = q.closest(p);
    const d = c ? c.distance : h * 10;
    sdf[idx(i, j, k)] = q.inside(p) ? -d : d;
  }
  // one vertex per cell whose corners change sign: average of the edge crossings
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cidx = (i: number, j: number, k: number) => (k * (ny - 1) + j) * (nx - 1) + i;
  const verts: number[] = [];
  const CE: Array<[number, number, number, number, number, number]> = [];
  for (const [a, b] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]] as Array<[number, number]>) {
    CE.push([a & 1, (a >> 1) & 1, (a >> 2) & 1, b & 1, (b >> 1) & 1, (b >> 2) & 1]);
  }
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let neg = 0;
    for (let c = 0; c < 8; c++) if (sdf[idx(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1))]! < 0) neg++;
    if (neg === 0 || neg === 8) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a0, a1, a2, b0, b1, b2] of CE) {
      const da = sdf[idx(i + a0, j + a1, k + a2)]!, db = sdf[idx(i + b0, j + b1, k + b2)]!;
      if ((da < 0) === (db < 0)) continue;
      const t = da / (da - db);
      sx += (i + a0 + (b0 - a0) * t); sy += (j + a1 + (b1 - a1) * t); sz += (k + a2 + (b2 - a2) * t); n++;
    }
    cellVert[cidx(i, j, k)] = verts.length / 3;
    verts.push(o[0] + (sx / n) * h, o[1] + (sy / n) * h, o[2] + (sz / n) * h);
  }
  // one quad per grid edge crossing the surface, from the 4 cells around it
  const faces: number[][] = [];
  const quad = (cells: Array<[number, number, number]>, outward: Vector3) => {
    const vs = cells.map(([a, b, c]) => (a < 0 || b < 0 || c < 0 || a >= nx - 1 || b >= ny - 1 || c >= nz - 1 ? -1 : cellVert[cidx(a, b, c)]!));
    if (vs.some((x) => x < 0)) return;
    const P = vs.map((x) => new Vector3(verts[x * 3], verts[x * 3 + 1], verts[x * 3 + 2]));
    const nrm = P[2]!.clone().sub(P[0]!).cross(P[3]!.clone().sub(P[1]!));
    faces.push(nrm.dot(outward) >= 0 ? vs : [...vs].reverse());
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const s0 = sdf[idx(i, j, k)]!;
    if (i + 1 < nx) {
      const s1 = sdf[idx(i + 1, j, k)]!;
      if ((s0 < 0) !== (s1 < 0)) quad([[i, j - 1, k - 1], [i, j, k - 1], [i, j, k], [i, j - 1, k]], new Vector3(s0 < 0 ? 1 : -1, 0, 0));
    }
    if (j + 1 < ny) {
      const s1 = sdf[idx(i, j + 1, k)]!;
      if ((s0 < 0) !== (s1 < 0)) quad([[i - 1, j, k - 1], [i, j, k - 1], [i, j, k], [i - 1, j, k]], new Vector3(0, s0 < 0 ? 1 : -1, 0));
    }
    if (k + 1 < nz) {
      const s1 = sdf[idx(i, j, k + 1)]!;
      if ((s0 < 0) !== (s1 < 0)) quad([[i - 1, j - 1, k], [i, j - 1, k], [i, j, k], [i - 1, j, k]], new Vector3(0, 0, s0 < 0 ? 1 : -1));
    }
  }
  let mesh = makePoly(verts, faces);
  mesh = compactUsed(mesh);
  // relax (tangential smoothing) and project onto the surface
  const project = (mm: Poly) => {
    const v = mm.v.slice();
    for (let i = 0; i < nVerts(mm); i++) {
      p.set(v[i * 3]!, v[i * 3 + 1]!, v[i * 3 + 2]!);
      const c = q.closest(p);
      if (c) { v[i * 3] = c.point.x; v[i * 3 + 1] = c.point.y; v[i * 3 + 2] = c.point.z; }
    }
    return { ...mm, v };
  };
  mesh = project(mesh);
  const t = topo(mesh);
  for (let it = 0; it < relax; it++) {
    const v = mesh.v.slice();
    for (let i = 0; i < nVerts(mesh); i++) {
      let sx = 0, sy = 0, sz = 0, n = 0;
      for (let e = t.veo[i]!; e < t.veo[i + 1]!; e++) {
        const ed = t.ve[e]!;
        const ov = t.edges[ed * 2] === i ? t.edges[ed * 2 + 1]! : t.edges[ed * 2]!;
        sx += mesh.v[ov * 3]!; sy += mesh.v[ov * 3 + 1]!; sz += mesh.v[ov * 3 + 2]!; n++;
      }
      if (!n) continue;
      v[i * 3] = mesh.v[i * 3]! * 0.5 + (sx / n) * 0.5;
      v[i * 3 + 1] = mesh.v[i * 3 + 1]! * 0.5 + (sy / n) * 0.5;
      v[i * 3 + 2] = mesh.v[i * 3 + 2]! * 0.5 + (sz / n) * 0.5;
    }
    mesh = project({ ...mesh, v });
  }
  const quads = faces.length;
  return { mesh, quads, faces: nFaces(mesh), cell: h };
}

/** Drops vertices not used by any face. */
function compactUsed(m: Poly): Poly {
  const used = new Int32Array(nVerts(m)).fill(-1);
  const v: number[] = [];
  const fv = new Uint32Array(m.fv.length);
  for (let i = 0; i < m.fv.length; i++) {
    const a = m.fv[i]!;
    if (used[a]! < 0) { used[a] = v.length / 3; v.push(m.v[a * 3]!, m.v[a * 3 + 1]!, m.v[a * 3 + 2]!); }
    fv[i] = used[a]!;
  }
  return { v: Float32Array.from(v), fv, fo: m.fo.slice() };
}
