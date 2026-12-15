// More geometry operations for the Geometry Nodes: Dual Mesh, Fillet / Trim / Reverse curves, Curve to Points,
// Triangulate, and the spatial queries behind Sample Nearest and Raycast.
import { Euler, Matrix4, Triangle, Vector3 } from 'three';
import {
  MapBuilder, curveLengths, curveNormals, curveTangents, faceCenters, faceNormals, identityMap, indexMap, makeCurve, makeMesh, mtopo, nEdgesG, nFacesG, nPts,
  nSplines, propagate, type Attr, type GCurve, type GMesh, type GPoints,
} from './geometry';
import { resampleCurve } from './meshops';
import { triangulateFace } from '../mesh/poly';

type V3 = [number, number, number];

// ---------------------------------------------------------------- dual mesh

/** Dual Mesh: a face per interior vertex, a vertex per face (boundary vertices only with `keepBoundaries`). */
export function dualMesh(m: GMesh, keepBoundaries: boolean): GMesh {
  const t = mtopo(m);
  const nv = nPts(m), nf = nFacesG(m), ne = nEdgesG(m);
  const fc = faceCenters(m), fn = faceNormals(m);
  const pos: number[] = Array.from(fc);
  const faces: number[][] = [];
  const srcV: number[] = [];
  const mid = new Map<number, number>();
  const midOf = (e: number) => {
    let i = mid.get(e);
    if (i === undefined) {
      i = pos.length / 3;
      const a = m.edges[e * 2]!, b = m.edges[e * 2 + 1]!;
      for (let k = 0; k < 3; k++) pos.push((m.pos[a * 3 + k]! + m.pos[b * 3 + k]!) / 2);
      mid.set(e, i);
    }
    return i;
  };
  const nextCorner = (c: number) => { const f = t.cornerFace[c]!; const s = m.fo[f]!, e = m.fo[f + 1]!; return c + 1 < e ? c + 1 : s; };
  const prevCorner = (c: number) => { const f = t.cornerFace[c]!; const s = m.fo[f]!, e = m.fo[f + 1]!; return c > s ? c - 1 : e - 1; };
  const ecount = (e: number) => t.eco[e + 1]! - t.eco[e]!;
  // the corner reached by crossing the edge that leaves corner c (null at a boundary / non-manifold edge)
  const cross = (c: number): number | null => {
    const e = t.cornerEdge[c]!;
    if (ecount(e) !== 2) return null;
    const c2 = t.ec[t.eco[e]!]! === c ? t.ec[t.eco[e]! + 1]! : t.ec[t.eco[e]!]!;
    const c3 = nextCorner(c2);
    return m.fv[c3] === m.fv[c] ? c3 : null;
  };
  for (let v = 0; v < nv; v++) {
    const cs = Array.from(t.vc.subarray(t.vco[v]!, t.vco[v + 1]!));
    if (!cs.length) continue;
    let poly: number[] | null = null;
    // boundary start: a corner whose incoming edge is a boundary
    const start = cs.find((c) => ecount(t.cornerEdge[prevCorner(c)]!) === 1);
    if (start === undefined) {
      const seq: number[] = [];
      let c: number | null = cs[0]!;
      for (let i = 0; i <= cs.length && c !== null; i++) {
        seq.push(t.cornerFace[c]!);
        c = cross(c);
        if (c === cs[0]) break;
      }
      if (c === cs[0] && seq.length === cs.length) poly = seq;
    } else if (keepBoundaries) {
      const seq: number[] = [-1, midOf(t.cornerEdge[prevCorner(start)]!)];
      let c: number | null = start;
      let ok = true;
      for (let i = 0; i <= cs.length; i++) {
        seq.push(t.cornerFace[c!]!);
        const nx = cross(c!);
        if (nx === null) { if (ecount(t.cornerEdge[c!]!) === 1) seq.push(midOf(t.cornerEdge[c!]!)); else ok = false; break; }
        c = nx;
      }
      if (ok) poly = seq;
    }
    if (!poly || poly.length < 3) continue;
    // orientation follows the vertex normal
    let nx = 0, ny = 0, nz = 0;
    for (const c of cs) { const f = t.cornerFace[c]!; nx += fn[f * 3]!; ny += fn[f * 3 + 1]!; nz += fn[f * 3 + 2]!; }
    // -1 stands for the original (boundary) vertex itself
    const verts = poly.map((i): V3 => (i < 0 ? [m.pos[v * 3]!, m.pos[v * 3 + 1]!, m.pos[v * 3 + 2]!] : [pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!]));
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i]!, b = verts[(i + 1) % verts.length]!;
      x += (a[1] - b[1]) * (a[2] + b[2]); y += (a[2] - b[2]) * (a[0] + b[0]); z += (a[0] - b[0]) * (a[1] + b[1]);
    }
    if (x * nx + y * ny + z * nz < 0) poly.reverse();
    if (poly.includes(-1)) {
      const vi = pos.length / 3;
      pos.push(m.pos[v * 3]!, m.pos[v * 3 + 1]!, m.pos[v * 3 + 2]!);
      faces.push(poly.map((i) => (i < 0 ? vi : i)));
    } else faces.push(poly);
    srcV.push(v);
  }
  const out = makeMesh(pos, faces);
  void ne;
  const attrs = new Map<string, Attr>();
  for (const [k, a] of m.attrs) {
    const dim = a.type === 'vector' ? 3 : a.type === 'float2' ? 2 : 1;
    if (a.domain === 'point') {
      const data = new Float32Array(srcV.length * dim);
      srcV.forEach((v, i) => data.set(a.data.subarray(v * dim, v * dim + dim), i * dim));
      attrs.set(k, { domain: 'face', type: a.type, data });
    } else if (a.domain === 'face') {
      const data = new Float32Array((pos.length / 3) * dim);
      data.set(a.data.subarray(0, nf * dim));
      attrs.set(k, { domain: 'point', type: a.type, data });
    }
  }
  out.attrs = attrs;
  return out;
}

// ---------------------------------------------------------------- curves

/** Fillet Curve (poly splines): replaces every corner by an arc of radius r (limited to half the adjacent segments). */
export function filletCurve(cv: GCurve, count: Float32Array, radius: Float32Array, limit: boolean): GCurve {
  const splines: Array<{ pts: number[]; cyclic: boolean }> = [];
  const pm = new MapBuilder();
  for (let s = 0; s < nSplines(cv); s++) {
    const a = cv.offsets[s]!, b = cv.offsets[s + 1]!, n = b - a;
    const cyc = !!cv.cyclic[s];
    const P = (i: number): Vector3 => new Vector3(cv.pos[(a + i) * 3]!, cv.pos[(a + i) * 3 + 1]!, cv.pos[(a + i) * 3 + 2]!);
    const pts: number[] = [];
    for (let i = 0; i < n; i++) {
      const end = !cyc && (i === 0 || i === n - 1);
      const r = radius[a + i]!;
      const push = (v: Vector3, src: number[], w?: number[]) => { pts.push(v.x, v.y, v.z); pm.mix(src.map((k) => a + k), w); };
      if (end || r <= 1e-9 || n < 3) { push(P(i), [i]); continue; }
      const p = P(i), pa = P((i + n - 1) % n), pb = P((i + 1) % n);
      const u = pa.clone().sub(p), w = pb.clone().sub(p);
      const lu = u.length(), lw = w.length();
      if (lu < 1e-9 || lw < 1e-9) { push(p, [i]); continue; }
      u.divideScalar(lu); w.divideScalar(lw);
      const cosPhi = Math.max(-1, Math.min(1, u.dot(w)));
      const phi = Math.acos(cosPhi);
      if (phi > Math.PI - 1e-4 || phi < 1e-4) { push(p, [i]); continue; }
      let d = r / Math.tan(phi / 2);
      const dmax = Math.min(lu, lw) / (limit ? 2 : 1);
      if (d > dmax) d = dmax;
      const rr = d * Math.tan(phi / 2);
      const bis = u.clone().add(w).normalize();
      const C = p.clone().addScaledVector(bis, rr / Math.sin(phi / 2));
      const T1 = p.clone().addScaledVector(u, d), T2 = p.clone().addScaledVector(w, d);
      const v1 = T1.clone().sub(C), v2 = T2.clone().sub(C);
      const omega = Math.acos(Math.max(-1, Math.min(1, v1.clone().normalize().dot(v2.clone().normalize()))));
      const N = Math.max(0, Math.round(count[a + i]!)) + 2;
      for (let k = 0; k < N; k++) {
        const tt = k / (N - 1);
        const q = omega < 1e-6 ? T1.clone() : C.clone().addScaledVector(v1, Math.sin((1 - tt) * omega) / Math.sin(omega)).addScaledVector(v2, Math.sin(tt * omega) / Math.sin(omega));
        push(q, [i]);
      }
    }
    splines.push({ pts, cyclic: cyc });
  }
  const out = makeCurve(splines);
  out.attrs = propagate(cv.attrs, { point: pm.build(), spline: identityMap(nSplines(cv)) });
  return out;
}

/** Trim Curve by factor or length per spline (start/end are fractions 0…1 or lengths). */
export function trimCurve(cv: GCurve, byLength: boolean, start: Float32Array, end: Float32Array): GCurve {
  const { at, total } = curveLengths(cv);
  const splines: Array<{ pts: number[]; cyclic: boolean }> = [];
  const pm = new MapBuilder();
  for (let s = 0; s < nSplines(cv); s++) {
    const a = cv.offsets[s]!, b = cv.offsets[s + 1]!, n = b - a;
    const cyc = !!cv.cyclic[s];
    const L = total[s]!;
    let d0 = byLength ? start[s]! : start[s]! * L, d1 = byLength ? end[s]! : end[s]! * L;
    d0 = Math.max(0, Math.min(L, d0)); d1 = Math.max(0, Math.min(L, d1));
    if (d1 < d0) d1 = d0;
    if (d0 <= 1e-9 && d1 >= L - 1e-9) {
      const pts: number[] = [];
      for (let i = a; i < b; i++) { pts.push(cv.pos[i * 3]!, cv.pos[i * 3 + 1]!, cv.pos[i * 3 + 2]!); pm.one(i); }
      splines.push({ pts, cyclic: cyc });
      continue;
    }
    // vertex list with distances (closing point for cyclic splines)
    const idx: number[] = [], dist: number[] = [];
    for (let i = 0; i < n; i++) { idx.push(a + i); dist.push(at[a + i]!); }
    if (cyc) { idx.push(a); dist.push(L); }
    const at3 = (d: number): { p: V3; i0: number; i1: number; t: number } => {
      let k = 0;
      while (k < idx.length - 2 && dist[k + 1]! < d) k++;
      const i0 = idx[k]!, i1 = idx[Math.min(k + 1, idx.length - 1)]!;
      const dd = (dist[Math.min(k + 1, idx.length - 1)] ?? dist[k]!) - dist[k]!;
      const t = dd > 1e-12 ? Math.max(0, Math.min(1, (d - dist[k]!) / dd)) : 0;
      return { p: [0, 1, 2].map((q) => cv.pos[i0 * 3 + q]! + (cv.pos[i1 * 3 + q]! - cv.pos[i0 * 3 + q]!) * t) as V3, i0, i1, t };
    };
    const pts: number[] = [];
    const s0 = at3(d0);
    pts.push(...s0.p); pm.mix([s0.i0, s0.i1], [1 - s0.t, s0.t]);
    for (let k = 0; k < idx.length; k++) {
      if (dist[k]! > d0 + 1e-9 && dist[k]! < d1 - 1e-9) { const i = idx[k]!; pts.push(cv.pos[i * 3]!, cv.pos[i * 3 + 1]!, cv.pos[i * 3 + 2]!); pm.one(i); }
    }
    if (d1 > d0 + 1e-9) { const e1 = at3(d1); pts.push(...e1.p); pm.mix([e1.i0, e1.i1], [1 - e1.t, e1.t]); }
    splines.push({ pts, cyclic: false });
  }
  const out = makeCurve(splines);
  out.attrs = propagate(cv.attrs, { point: pm.build(), spline: identityMap(nSplines(cv)) });
  return out;
}

export function reverseCurve(cv: GCurve, sel: Float32Array): GCurve {
  const idx: number[] = [];
  for (let s = 0; s < nSplines(cv); s++) {
    const a = cv.offsets[s]!, b = cv.offsets[s + 1]!;
    if (sel[s]) for (let i = b - 1; i >= a; i--) idx.push(i); else for (let i = a; i < b; i++) idx.push(i);
  }
  const pos = new Float32Array(idx.length * 3);
  idx.forEach((k, i) => pos.set(cv.pos.subarray(k * 3, k * 3 + 3), i * 3));
  return { ...cv, pos, attrs: propagate(cv.attrs, { point: indexMap(idx), spline: identityMap(nSplines(cv)) }) };
}

export interface CurvePointsResult { points: GPoints; tangent: Float32Array; normal: Float32Array; rotation: Float32Array }
/** Curve to Points: samples (Count / Length) or takes the evaluated points; outputs Tangent / Normal / Rotation. */
export function curveToPoints(cv: GCurve, mode: 'count' | 'length' | 'evaluated', count: Float32Array, length: number): CurvePointsResult {
  const c = mode === 'evaluated' ? cv : resampleCurve(cv, mode, count, length);
  const T = curveTangents(c), N = curveNormals(c);
  const rot = new Float32Array(c.pos.length);
  const M = new Matrix4(), e = new Euler();
  for (let i = 0; i < nPts(c); i++) {
    const t = new Vector3(T[i * 3]!, T[i * 3 + 1]!, T[i * 3 + 2]!), n = new Vector3(N[i * 3]!, N[i * 3 + 1]!, N[i * 3 + 2]!);
    const y = n.clone().cross(t).normalize();
    M.makeBasis(t, y, n);
    e.setFromRotationMatrix(M, 'XYZ');
    rot[i * 3] = e.x; rot[i * 3 + 1] = e.y; rot[i * 3 + 2] = e.z;
  }
  const attrs = new Map(c.attrs);
  if (!attrs.has('radius')) attrs.set('radius', { domain: 'point', type: 'float', data: new Float32Array(nPts(c)).fill(0.05) });
  return { points: { kind: 'points', pos: c.pos.slice(), attrs: new Map([...attrs].filter(([, a]) => a.domain === 'point')) }, tangent: T, normal: N, rotation: rot };
}

// ---------------------------------------------------------------- triangulate

/** Triangulate Mesh (ngons by ear clipping; quads keep their shorter diagonal like Blender's "Beauty" approximated by the ear clipper). */
export function triangulateMesh(m: GMesh, sel: Float32Array): GMesh {
  const nf = nFacesG(m);
  const poly = { v: m.pos, fv: m.fv, fo: m.fo };
  const faces: number[][] = [];
  const faceSrc: number[] = [];
  const cornerSrc: number[] = [];
  for (let f = 0; f < nf; f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    if (!sel[f] || e - s <= 3) {
      faces.push(Array.from(m.fv.subarray(s, e)));
      faceSrc.push(f);
      for (let c = s; c < e; c++) cornerSrc.push(c);
      continue;
    }
    const out: number[] = [];
    triangulateFace(poly, f, out);
    for (let i = 0; i + 2 < out.length; i += 3) {
      const tri = [out[i]!, out[i + 1]!, out[i + 2]!];
      faces.push(tri);
      faceSrc.push(f);
      for (const v of tri) { let c0 = s; for (let c = s; c < e; c++) if (m.fv[c] === v) { c0 = c; break; } cornerSrc.push(c0); }
    }
  }
  const out = makeMesh(m.pos, faces, looseEdgesOf(m));
  out.attrs = propagate(m.attrs, { point: identityMap(nPts(m)), face: indexMap(faceSrc), corner: indexMap(cornerSrc) });
  // edge attributes are kept only for edges that still exist
  const emap = new Map<number, number>();
  for (let e = 0; e < nEdgesG(m); e++) emap.set(Math.min(m.edges[e * 2]!, m.edges[e * 2 + 1]!) * 4294967296 + Math.max(m.edges[e * 2]!, m.edges[e * 2 + 1]!), e);
  const eIdx: number[] = [];
  for (let e = 0; e < out.edges.length / 2; e++) eIdx.push(emap.get(out.edges[e * 2]! * 4294967296 + out.edges[e * 2 + 1]!) ?? -1);
  const em = indexMap(eIdx);
  for (const [k, a] of m.attrs) if (a.domain === 'edge') out.attrs = new Map(out.attrs).set(k, propagate(new Map([[k, a]]), { edge: em }).get(k)!);
  return out;
}
function looseEdgesOf(m: GMesh): number[] {
  const used = new Set<number>();
  for (let f = 0; f < nFacesG(m); f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    for (let c = s; c < e; c++) { const a = m.fv[c]!, b = m.fv[c + 1 < e ? c + 1 : s]!; used.add(Math.min(a, b) * 4294967296 + Math.max(a, b)); }
  }
  const out: number[] = [];
  for (let e = 0; e < nEdgesG(m); e++) { const a = m.edges[e * 2]!, b = m.edges[e * 2 + 1]!; if (!used.has(Math.min(a, b) * 4294967296 + Math.max(a, b))) out.push(a, b); }
  return out;
}

// ---------------------------------------------------------------- spatial queries

export interface Tris { a: Uint32Array; b: Uint32Array; c: Uint32Array; face: Uint32Array }
/** Fan triangulation (convex faces) for queries. */
export function meshTris(m: GMesh): Tris {
  const a: number[] = [], b: number[] = [], c: number[] = [], face: number[] = [];
  for (let f = 0; f < nFacesG(m); f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    for (let k = s + 1; k + 1 < e; k++) { a.push(m.fv[s]!); b.push(m.fv[k]!); c.push(m.fv[k + 1]!); face.push(f); }
  }
  return { a: Uint32Array.from(a), b: Uint32Array.from(b), c: Uint32Array.from(c), face: Uint32Array.from(face) };
}

/** Nearest element index of a mesh domain to each query position (point / edge / face / corner). */
export function nearestIndex(m: GMesh, domain: 'point' | 'edge' | 'face' | 'corner', q: Float32Array): Int32Array {
  const n = q.length / 3;
  const out = new Int32Array(n).fill(-1);
  const pos = m.pos;
  if (domain === 'point' || domain === 'corner') {
    const nv = nPts(m);
    const best = new Int32Array(n).fill(-1);
    if (nv) for (let i = 0; i < n; i++) {
      let bd = Infinity, bi = -1;
      for (let v = 0; v < nv; v++) {
        const dx = pos[v * 3]! - q[i * 3]!, dy = pos[v * 3 + 1]! - q[i * 3 + 1]!, dz = pos[v * 3 + 2]! - q[i * 3 + 2]!;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < bd) { bd = d; bi = v; }
      }
      best[i] = bi;
    }
    if (domain === 'point') return best;
    // corner: the corner at the nearest vertex whose face centre is closest to the query
    const t = mtopo(m), fc = faceCenters(m);
    for (let i = 0; i < n; i++) {
      const v = best[i]!;
      if (v < 0) continue;
      let bd = Infinity;
      for (let k = t.vco[v]!; k < t.vco[v + 1]!; k++) {
        const c = t.vc[k]!, f = t.cornerFace[c]!;
        const d = (fc[f * 3]! - q[i * 3]!) ** 2 + (fc[f * 3 + 1]! - q[i * 3 + 1]!) ** 2 + (fc[f * 3 + 2]! - q[i * 3 + 2]!) ** 2;
        if (d < bd) { bd = d; out[i] = c; }
      }
    }
    return out;
  }
  if (domain === 'edge') {
    const ne = nEdgesG(m);
    for (let i = 0; i < n; i++) {
      let bd = Infinity;
      for (let e = 0; e < ne; e++) {
        const a = m.edges[e * 2]! * 3, b = m.edges[e * 2 + 1]! * 3;
        const ax = pos[a]!, ay = pos[a + 1]!, az = pos[a + 2]!;
        const ex = pos[b]! - ax, ey = pos[b + 1]! - ay, ez = pos[b + 2]! - az;
        const l2 = ex * ex + ey * ey + ez * ez;
        const px = q[i * 3]! - ax, py = q[i * 3 + 1]! - ay, pz = q[i * 3 + 2]! - az;
        const t = l2 > 0 ? Math.max(0, Math.min(1, (px * ex + py * ey + pz * ez) / l2)) : 0;
        const d = (px - ex * t) ** 2 + (py - ey * t) ** 2 + (pz - ez * t) ** 2;
        if (d < bd) { bd = d; out[i] = e; }
      }
    }
    return out;
  }
  const T = meshTris(m);
  const tri = new Triangle(), A = new Vector3(), B = new Vector3(), C = new Vector3(), P = new Vector3(), R = new Vector3();
  for (let i = 0; i < n; i++) {
    P.set(q[i * 3]!, q[i * 3 + 1]!, q[i * 3 + 2]!);
    let bd = Infinity;
    for (let k = 0; k < T.a.length; k++) {
      A.fromArray(pos, T.a[k]! * 3); B.fromArray(pos, T.b[k]! * 3); C.fromArray(pos, T.c[k]! * 3);
      tri.set(A, B, C).closestPointToPoint(P, R);
      const d = R.distanceToSquared(P);
      if (d < bd) { bd = d; out[i] = T.face[k]!; }
    }
  }
  return out;
}

export interface RayHit { hit: boolean; pos: V3; normal: V3; dist: number }
/** Casts rays (origin, direction, max length) against a mesh; Möller–Trumbore over its fan triangulation. */
export function raycastMesh(m: GMesh, origin: Float32Array, dir: Float32Array, maxLen: Float32Array): RayHit[] {
  const T = meshTris(m);
  const p = m.pos;
  const n = origin.length / 3;
  const out: RayHit[] = [];
  for (let i = 0; i < n; i++) {
    const ox = origin[i * 3]!, oy = origin[i * 3 + 1]!, oz = origin[i * 3 + 2]!;
    let dx = dir[i * 3]!, dy = dir[i * 3 + 1]!, dz = dir[i * 3 + 2]!;
    const dl = Math.hypot(dx, dy, dz);
    if (dl < 1e-12) { out.push({ hit: false, pos: [0, 0, 0], normal: [0, 0, 0], dist: 0 }); continue; }
    dx /= dl; dy /= dl; dz /= dl;
    let best = maxLen[i]!, bk = -1;
    for (let k = 0; k < T.a.length; k++) {
      const a = T.a[k]! * 3, b = T.b[k]! * 3, c = T.c[k]! * 3;
      const e1x = p[b]! - p[a]!, e1y = p[b + 1]! - p[a + 1]!, e1z = p[b + 2]! - p[a + 2]!;
      const e2x = p[c]! - p[a]!, e2y = p[c + 1]! - p[a + 1]!, e2z = p[c + 2]! - p[a + 2]!;
      const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
      const det = e1x * hx + e1y * hy + e1z * hz;
      if (Math.abs(det) < 1e-12) continue;
      const inv = 1 / det;
      const sx = ox - p[a]!, sy = oy - p[a + 1]!, sz = oz - p[a + 2]!;
      const u = (sx * hx + sy * hy + sz * hz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t > 1e-9 && t < best) { best = t; bk = k; }
    }
    if (bk < 0) { out.push({ hit: false, pos: [0, 0, 0], normal: [0, 0, 0], dist: 0 }); continue; }
    const a = T.a[bk]! * 3, b = T.b[bk]! * 3, c = T.c[bk]! * 3;
    const e1: V3 = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!], e2: V3 = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    let nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    out.push({ hit: true, pos: [ox + dx * best, oy + dy * best, oz + dz * best], normal: [nx, ny, nz], dist: best });
  }
  return out;
}
