// Geometry operations behind the Geometry Nodes: primitives, subdivision, extrude, delete, merge,
// flip, scale elements, point distribution, curve conversions — all propagating attributes.
import { Euler, Quaternion, Vector3 } from 'three';
import {
  MapBuilder, adaptMesh, curveLengths, curveNormals, curveTangents, domainSize, edgesOf, faceAreas, faceCenters, faceNormals, identityMap, indexMap,
  makeCurve, makeMesh, mtopo, nEdgesG, nFacesG, nPts, nSplines, propagate, type Attrs, type Domain, type GCurve, type GMesh, type GPoints, type SrcMap,
} from './geometry';
import { hash2, rng } from './fields';
import { triangulateFace, type Poly } from '../mesh/poly';

type V3 = [number, number, number];
const ekey = (a: number, b: number) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);

// ---------------------------------------------------------------- mesh primitives

export function cubeG(size: V3, vx: number, vy: number, vz: number): GMesh {
  const n = [Math.max(2, Math.round(vx)), Math.max(2, Math.round(vy)), Math.max(2, Math.round(vz))] as const;
  const pos: number[] = [];
  const map = new Map<string, number>();
  const vert = (i: number, j: number, k: number) => {
    const key = `${i},${j},${k}`;
    let x = map.get(key);
    if (x === undefined) {
      x = pos.length / 3;
      map.set(key, x);
      pos.push(-size[0] / 2 + (i * size[0]) / (n[0] - 1), -size[1] / 2 + (j * size[1]) / (n[1] - 1), -size[2] / 2 + (k * size[2]) / (n[2] - 1));
    }
    return x;
  };
  const faces: number[][] = [];
  // each side: fixed axis/value, u and v axes with u × v pointing outward
  const sides: Array<{ ax: number; at: 0 | 1; u: number; v: number }> = [
    { ax: 2, at: 1, u: 0, v: 1 }, { ax: 2, at: 0, u: 1, v: 0 },
    { ax: 0, at: 1, u: 1, v: 2 }, { ax: 0, at: 0, u: 2, v: 1 },
    { ax: 1, at: 1, u: 2, v: 0 }, { ax: 1, at: 0, u: 0, v: 2 },
  ];
  for (const s of sides) {
    const nu = n[s.u]!, nv = n[s.v]!;
    const idx = (a: number, b: number) => { const c = [0, 0, 0]; c[s.ax] = s.at ? n[s.ax]! - 1 : 0; c[s.u] = a; c[s.v] = b; return vert(c[0]!, c[1]!, c[2]!); };
    for (let a = 0; a < nu - 1; a++) for (let b = 0; b < nv - 1; b++) faces.push([idx(a, b), idx(a + 1, b), idx(a + 1, b + 1), idx(a, b + 1)]);
  }
  return makeMesh(pos, faces);
}

export function gridG(sx: number, sy: number, vx: number, vy: number): GMesh {
  const nx = Math.max(1, Math.round(vx)), ny = Math.max(1, Math.round(vy));
  const pos: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) pos.push(nx > 1 ? -sx / 2 + (i * sx) / (nx - 1) : 0, ny > 1 ? -sy / 2 + (j * sy) / (ny - 1) : 0, 0);
  const faces: number[][] = [];
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) faces.push([j * nx + i, j * nx + i + 1, (j + 1) * nx + i + 1, (j + 1) * nx + i]);
  const loose: number[] = [];
  if (nx === 1 || ny === 1) for (let k = 0; k + 1 < nx * ny; k++) loose.push(k, k + 1);
  return makeMesh(pos, faces, loose);
}

export function uvSphereG(segments: number, rings: number, r: number): GMesh {
  const S = Math.max(3, Math.round(segments)), R = Math.max(2, Math.round(rings));
  const pos: number[] = [0, 0, r];
  for (let k = 1; k < R; k++) {
    const th = (k / R) * Math.PI;
    for (let i = 0; i < S; i++) { const a = (i / S) * Math.PI * 2; pos.push(Math.sin(th) * Math.cos(a) * r, Math.sin(th) * Math.sin(a) * r, Math.cos(th) * r); }
  }
  pos.push(0, 0, -r);
  const bottom = pos.length / 3 - 1;
  const ring = (k: number, i: number) => 1 + (k - 1) * S + (i % S);
  const faces: number[][] = [];
  for (let i = 0; i < S; i++) faces.push([0, ring(1, i), ring(1, i + 1)]);
  for (let k = 1; k < R - 1; k++) for (let i = 0; i < S; i++) faces.push([ring(k, i), ring(k + 1, i), ring(k + 1, i + 1), ring(k, i + 1)]);
  for (let i = 0; i < S; i++) faces.push([bottom, ring(R - 1, i + 1), ring(R - 1, i)]);
  return makeMesh(pos, faces);
}

export function icoSphereG(r: number, subdivisions: number): GMesh {
  const t = (1 + Math.sqrt(5)) / 2;
  let v: number[][] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const nrm = (p: number[]) => { const l = Math.hypot(p[0]!, p[1]!, p[2]!); return p.map((x) => x / l); };
  v = v.map(nrm);
  for (let s = 1; s < Math.max(1, Math.round(subdivisions)); s++) {
    const mid = new Map<number, number>();
    const m = (a: number, b: number) => {
      const k = ekey(a, b);
      let x = mid.get(k);
      if (x === undefined) { x = v.length; v.push(nrm([(v[a]![0]! + v[b]![0]!) / 2, (v[a]![1]! + v[b]![1]!) / 2, (v[a]![2]! + v[b]![2]!) / 2])); mid.set(k, x); }
      return x;
    };
    const nf: number[][] = [];
    for (const [a, b, c] of f as Array<[number, number, number]>) { const ab = m(a, b), bc = m(b, c), ca = m(c, a); nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    f = nf;
  }
  return makeMesh(v.flatMap((p) => p.map((x) => x * r)), f);
}

/** Cylinder / cone: rings from bottom to top; a zero radius collapses its ring into one apex. */
export function coneG(verts: number, sideSegs: number, rTop: number, rBot: number, depth: number, fill: string): GMesh {
  const N = Math.max(3, Math.round(verts)), S = Math.max(1, Math.round(sideSegs));
  const pos: number[] = [];
  const rings: number[][] = [];
  for (let k = 0; k <= S; k++) {
    const t = k / S;
    const r = rBot + (rTop - rBot) * t;
    const z = -depth / 2 + depth * t;
    if (Math.abs(r) < 1e-9 && (k === 0 || k === S)) { rings.push(new Array(N).fill(pos.length / 3)); pos.push(0, 0, z); continue; }
    const ring: number[] = [];
    for (let i = 0; i < N; i++) { const a = (i / N) * Math.PI * 2; ring.push(pos.length / 3); pos.push(Math.cos(a) * r, Math.sin(a) * r, z); }
    rings.push(ring);
  }
  const faces: number[][] = [];
  for (let k = 0; k < S; k++) {
    const lo = rings[k]!, up = rings[k + 1]!;
    for (let i = 0; i < N; i++) {
      const i2 = (i + 1) % N;
      const f = [lo[i]!, lo[i2]!, up[i2]!, up[i]!].filter((x, j, a) => a.indexOf(x) === j);
      if (f.length >= 3) faces.push(f);
    }
  }
  const cap = (ring: number[], top: boolean, z: number) => {
    if (fill === 'none' || new Set(ring).size < 3) return;
    if (fill === 'triangles') {
      const c = pos.length / 3;
      pos.push(0, 0, z);
      for (let i = 0; i < N; i++) { const a = ring[i]!, b = ring[(i + 1) % N]!; faces.push(top ? [c, a, b] : [c, b, a]); }
    } else faces.push(top ? ring.slice() : ring.slice().reverse());
  };
  cap(rings[S]!, true, depth / 2);
  cap(rings[0]!, false, -depth / 2);
  return makeMesh(pos, faces);
}

export function lineG(count: number, start: V3, offset: V3, endMode: boolean): GMesh {
  const n = Math.max(1, Math.round(count));
  const step: V3 = endMode ? (n > 1 ? [(offset[0] - start[0]) / (n - 1), (offset[1] - start[1]) / (n - 1), (offset[2] - start[2]) / (n - 1)] : [0, 0, 0]) : offset;
  const pos: number[] = [];
  const loose: number[] = [];
  for (let i = 0; i < n; i++) { pos.push(start[0] + step[0] * i, start[1] + step[1] * i, start[2] + step[2] * i); if (i) loose.push(i - 1, i); }
  return makeMesh(pos, [], loose);
}

export function circleG(verts: number, r: number, fill: string): GMesh {
  const N = Math.max(3, Math.round(verts));
  const pos: number[] = [];
  for (let i = 0; i < N; i++) { const a = (i / N) * Math.PI * 2; pos.push(Math.cos(a) * r, Math.sin(a) * r, 0); }
  const ring = Array.from({ length: N }, (_, i) => i);
  const loose = ring.flatMap((i) => [i, (i + 1) % N]);
  if (fill === 'ngon') return makeMesh(pos, [ring]);
  if (fill === 'triangles') { pos.push(0, 0, 0); return makeMesh(pos, ring.map((i) => [N, i, (i + 1) % N])); }
  return makeMesh(pos, [], loose);
}

// ---------------------------------------------------------------- curve primitives

export const curveLineG = (a: V3, b: V3) => makeCurve([{ pts: [...a, ...b], cyclic: false }]);
export function curveCircleG(res: number, r: number): GCurve {
  const N = Math.max(3, Math.round(res));
  const pts: number[] = [];
  for (let i = 0; i < N; i++) { const a = (i / N) * Math.PI * 2; pts.push(Math.cos(a) * r, Math.sin(a) * r, 0); }
  return makeCurve([{ pts, cyclic: true }]);
}
export function spiralG(res: number, rotations: number, r0: number, r1: number, height: number, reverse: boolean): GCurve {
  const n = Math.max(1, Math.round(res * rotations)) + 1;
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const a = t * rotations * Math.PI * 2 * (reverse ? -1 : 1);
    const r = r0 + (r1 - r0) * t;
    pts.push(Math.cos(a) * r, Math.sin(a) * r, height * t);
  }
  return makeCurve([{ pts, cyclic: false }]);
}

// ---------------------------------------------------------------- subdivision

/** One level of Catmull-Clark (or simple midpoint subdivision), interpolating attributes. */
export function subdivideOnce(m: GMesh, smooth: boolean): GMesh {
  const t = mtopo(m);
  const nv = nPts(m), ne = nEdgesG(m), nf = nFacesG(m);
  const P = m.pos;
  const fc = faceCenters(m);
  const edgeFaces = (e: number) => { const out: number[] = []; for (let k = t.eco[e]!; k < t.eco[e + 1]!; k++) out.push(t.cornerFace[t.ec[k]!]!); return out; };
  const pos = new Float32Array((nv + ne + nf) * 3);
  // edge points
  for (let e = 0; e < ne; e++) {
    const a = m.edges[e * 2]!, b = m.edges[e * 2 + 1]!;
    const fs = edgeFaces(e);
    for (let k = 0; k < 3; k++) {
      const mid = (P[a * 3 + k]! + P[b * 3 + k]!) / 2;
      pos[(nv + e) * 3 + k] = smooth && fs.length === 2 ? (P[a * 3 + k]! + P[b * 3 + k]! + fc[fs[0]! * 3 + k]! + fc[fs[1]! * 3 + k]!) / 4 : mid;
    }
  }
  // original points
  for (let v = 0; v < nv; v++) {
    const o = v * 3;
    if (!smooth) { pos[o] = P[o]!; pos[o + 1] = P[o + 1]!; pos[o + 2] = P[o + 2]!; continue; }
    const es: number[] = [];
    for (let k = t.veo[v]!; k < t.veo[v + 1]!; k++) es.push(t.ve[k]!);
    const faceSet = new Set<number>();
    for (let k = t.vco[v]!; k < t.vco[v + 1]!; k++) faceSet.add(t.cornerFace[t.vc[k]!]!);
    const border = es.filter((e) => edgeFaces(e).length !== 2);
    const other = (e: number) => (m.edges[e * 2] === v ? m.edges[e * 2 + 1]! : m.edges[e * 2]!);
    if (border.length || !faceSet.size) {
      if (border.length === 2 && faceSet.size) {
        const o1 = other(border[0]!), o2 = other(border[1]!);
        for (let k = 0; k < 3; k++) pos[o + k] = (P[o1 * 3 + k]! + P[o2 * 3 + k]! + 6 * P[o + k]!) / 8;
      } else for (let k = 0; k < 3; k++) pos[o + k] = P[o + k]!;
      continue;
    }
    const n = es.length;
    for (let k = 0; k < 3; k++) {
      let Q = 0;
      for (const f of faceSet) Q += fc[f * 3 + k]!;
      Q /= faceSet.size;
      let R = 0;
      for (const e of es) R += (P[m.edges[e * 2]! * 3 + k]! + P[m.edges[e * 2 + 1]! * 3 + k]!) / 2;
      R /= n;
      pos[o + k] = (Q + 2 * R + (n - 3) * P[o + k]!) / n;
    }
  }
  pos.set(fc, (nv + ne) * 3);
  const pm = new MapBuilder();
  for (let v = 0; v < nv; v++) pm.one(v);
  for (let e = 0; e < ne; e++) pm.mix([m.edges[e * 2]!, m.edges[e * 2 + 1]!]);
  for (let f = 0; f < nf; f++) pm.mix(Array.from(m.fv.subarray(m.fo[f]!, m.fo[f + 1]!)));
  const faces: number[][] = [];
  const fm = new MapBuilder();
  const cm = new MapBuilder();
  for (let f = 0; f < nf; f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    const all = Array.from({ length: e - s }, (_, i) => s + i);
    for (let c = s; c < e; c++) {
      const prev = c > s ? c - 1 : e - 1, next = c + 1 < e ? c + 1 : s;
      faces.push([m.fv[c]!, nv + t.cornerEdge[c]!, nv + ne + f, nv + t.cornerEdge[prev]!]);
      fm.one(f);
      cm.one(c).mix([c, next]).mix(all).mix([prev, c]);
    }
  }
  // loose edges are split in two
  const loose: number[] = [];
  for (let e = 0; e < ne; e++) if (t.eco[e] === t.eco[e + 1]) loose.push(m.edges[e * 2]!, nv + e, nv + e, m.edges[e * 2 + 1]!);
  const out = makeMesh(pos, faces, loose);
  out.attrs = propagate(m.attrs, { point: pm.build(), face: fm.build(), corner: cm.build() });
  return out;
}

export function subdivide(m: GMesh, levels: number, smooth: boolean): GMesh {
  let out = m;
  for (let i = 0; i < Math.max(0, Math.min(6, Math.round(levels))); i++) out = subdivideOnce(out, smooth);
  return out;
}

// ---------------------------------------------------------------- topology rebuild helper

/** Edge map for a rebuilt mesh: each new edge copies the old edge between the same (mapped) vertices. */
export function edgeMapByVerts(old: GMesh, edges: Uint32Array, newToOldVert: ArrayLike<number>): SrcMap {
  const t = mtopo(old);
  const b = new MapBuilder();
  for (let e = 0; e < edges.length / 2; e++) {
    const a = newToOldVert[edges[e * 2]!] ?? -1, c = newToOldVert[edges[e * 2 + 1]!] ?? -1;
    const oe = a >= 0 && c >= 0 ? t.edgeIndex.get(ekey(a, c)) : undefined;
    if (oe === undefined) b.none(); else b.one(oe);
  }
  return b.build();
}

/** Loose edges (no faces) of a mesh as a flat vertex pair list. */
export function looseEdges(m: GMesh): number[] {
  const t = mtopo(m);
  const out: number[] = [];
  for (let e = 0; e < nEdgesG(m); e++) if (t.eco[e] === t.eco[e + 1]) out.push(m.edges[e * 2]!, m.edges[e * 2 + 1]!);
  return out;
}

// ---------------------------------------------------------------- extrude

export interface ExtrudeResult { mesh: GMesh; top: { domain: Domain; data: Float32Array }; side: { domain: Domain; data: Float32Array } }

export function extrudeMesh(m: GMesh, mode: 'vertices' | 'edges' | 'faces', sel: Float32Array, offs: Float32Array, individual: boolean): ExtrudeResult {
  const t = mtopo(m);
  const nv = nPts(m), nf = nFacesG(m), ne = nEdgesG(m);
  const pos: number[] = Array.from(m.pos);
  const faces: number[][] = [];
  for (let f = 0; f < nf; f++) faces.push(Array.from(m.fv.subarray(m.fo[f]!, m.fo[f + 1]!)));
  const pm = new MapBuilder();
  for (let v = 0; v < nv; v++) pm.one(v);
  const fm = new MapBuilder();
  for (let f = 0; f < nf; f++) fm.one(f);
  const cm = new MapBuilder();
  const cornerSrc: number[][] = faces.map((f, i) => f.map((_, k) => m.fo[i]! + k));
  const loose = looseEdges(m);
  const topFaces = new Set<number>();
  const sideFaces: number[] = [];
  const newVerts: number[] = [];
  const newEdges: number[] = [];
  const addVert = (src: number, off: ArrayLike<number>, o: number) => {
    const x = pos.length / 3;
    pos.push(m.pos[src * 3]! + off[o]!, m.pos[src * 3 + 1]! + off[o + 1]!, m.pos[src * 3 + 2]! + off[o + 2]!);
    pm.one(src);
    return x;
  };
  if (mode === 'vertices') {
    for (let v = 0; v < nv; v++) if (sel[v]) { const x = addVert(v, offs, v * 3); newVerts.push(x); loose.push(v, x); newEdges.push(v, x); }
  } else if (mode === 'edges') {
    const dup = new Map<number, number>();
    const get = (v: number) => { let x = dup.get(v); if (x === undefined) { x = addVert(v, offs, v * 3); dup.set(v, x); } return x; };
    for (let e = 0; e < ne; e++) {
      if (!sel[e]) continue;
      let a = m.edges[e * 2]!, b = m.edges[e * 2 + 1]!;
      let srcF = -1, ca = -1, cb = -1;
      // orient the side face opposite to the edge's use in an adjacent face
      if (t.eco[e]! < t.eco[e + 1]!) {
        const c = t.ec[t.eco[e]!]!;
        srcF = t.cornerFace[c]!;
        const s = m.fo[srcF]!, en = m.fo[srcF + 1]!;
        const next = c + 1 < en ? c + 1 : s;
        a = m.fv[next]!; b = m.fv[c]!; ca = next; cb = c;
      }
      const a2 = get(a), b2 = get(b);
      faces.push([a, b, b2, a2]);
      sideFaces.push(faces.length - 1);
      if (srcF >= 0) { fm.one(srcF); cornerSrc.push([ca, cb, cb, ca]); } else { fm.none(); cornerSrc.push([-1, -1, -1, -1]); }
      newEdges.push(a2, b2);
    }
    newVerts.push(...dup.values());
  } else if (individual) {
    for (let f = 0; f < nf; f++) {
      if (!sel[f]) continue;
      const fvs = faces[f]!;
      const nw = fvs.map((v) => addVert(v, offs, f * 3));
      newVerts.push(...nw);
      const n = fvs.length;
      for (let k = 0; k < n; k++) {
        const k2 = (k + 1) % n;
        faces.push([fvs[k]!, fvs[k2]!, nw[k2]!, nw[k]!]);
        sideFaces.push(faces.length - 1);
        fm.one(f);
        const c0 = m.fo[f]!;
        cornerSrc.push([c0 + k, c0 + k2, c0 + k2, c0 + k]);
      }
      faces[f] = nw;
      topFaces.add(f);
    }
  } else {
    // region extrude: boundary edges of the selection get side faces, interior vertices move
    const selCount = new Uint32Array(ne);
    for (let c = 0; c < m.fv.length; c++) if (sel[t.cornerFace[c]!]) selCount[t.cornerEdge[c]!]!++;
    const isBoundaryV = new Uint8Array(nv);
    const regionV = new Uint8Array(nv);
    const vOff = new Float32Array(nv * 3), vCnt = new Uint32Array(nv);
    for (let c = 0; c < m.fv.length; c++) {
      const f = t.cornerFace[c]!;
      if (!sel[f]) continue;
      const v = m.fv[c]!;
      regionV[v] = 1;
      vCnt[v]!++;
      for (let k = 0; k < 3; k++) vOff[v * 3 + k] = vOff[v * 3 + k]! + offs[f * 3 + k]!;
      if (selCount[t.cornerEdge[c]!] === 1) { isBoundaryV[m.fv[c]!] = 1; const s = m.fo[f]!, e = m.fo[f + 1]!; isBoundaryV[m.fv[c + 1 < e ? c + 1 : s]!] = 1; }
    }
    // vertices also used by unselected faces or loose edges must be duplicated
    for (let c = 0; c < m.fv.length; c++) if (!sel[t.cornerFace[c]!] && regionV[m.fv[c]!]) isBoundaryV[m.fv[c]!] = 1;
    for (let i = 0; i < loose.length; i++) if (regionV[loose[i]!]) isBoundaryV[loose[i]!] = 1;
    for (let v = 0; v < nv; v++) if (vCnt[v]) for (let k = 0; k < 3; k++) vOff[v * 3 + k] = vOff[v * 3 + k]! / vCnt[v]!;
    const dup = new Int32Array(nv).fill(-1);
    for (let v = 0; v < nv; v++) {
      if (!regionV[v]) continue;
      if (isBoundaryV[v]) { dup[v] = addVert(v, vOff, v * 3); newVerts.push(dup[v]!); }
      else { for (let k = 0; k < 3; k++) pos[v * 3 + k] = pos[v * 3 + k]! + vOff[v * 3 + k]!; }
    }
    const nn = (v: number) => (dup[v]! >= 0 ? dup[v]! : v);
    for (let f = 0; f < nf; f++) {
      if (!sel[f]) continue;
      topFaces.add(f);
      const s = m.fo[f]!, e = m.fo[f + 1]!;
      for (let c = s; c < e; c++) {
        if (selCount[t.cornerEdge[c]!] !== 1) continue;
        const c2 = c + 1 < e ? c + 1 : s;
        const a = m.fv[c]!, b = m.fv[c2]!;
        faces.push([a, b, nn(b), nn(a)]);
        sideFaces.push(faces.length - 1);
        fm.one(f);
        cornerSrc.push([c, c2, c2, c]);
      }
      faces[f] = faces[f]!.map(nn);
    }
  }
  for (const cs of cornerSrc) for (const c of cs) { if (c < 0) cm.none(); else cm.one(c); }
  const out = makeMesh(pos, faces, loose);
  const oldOf = new Int32Array(nPts(out)).fill(-1);
  for (let v = 0; v < nv; v++) oldOf[v] = v;
  out.attrs = propagate(m.attrs, { point: pm.build(), face: fm.build(), corner: cm.build(), edge: edgeMapByVerts(m, out.edges, oldOf) });
  // Top / Side selections
  const ot = mtopo(out);
  const edgeSel = (pairs: number[]) => {
    const d = new Float32Array(nEdgesG(out));
    for (let i = 0; i < pairs.length; i += 2) { const e = ot.edgeIndex.get(ekey(pairs[i]!, pairs[i + 1]!)); if (e !== undefined) d[e] = 1; }
    return d;
  };
  const faceSel = (fs: Iterable<number>) => { const d = new Float32Array(nFacesG(out)); for (const f of fs) d[f] = 1; return d; };
  const vertSel = (vs: number[]) => { const d = new Float32Array(nPts(out)); for (const v of vs) d[v] = 1; return d; };
  if (mode === 'vertices') return { mesh: out, top: { domain: 'point', data: vertSel(newVerts) }, side: { domain: 'edge', data: edgeSel(newEdges) } };
  if (mode === 'edges') return { mesh: out, top: { domain: 'edge', data: edgeSel(newEdges) }, side: { domain: 'face', data: faceSel(sideFaces) } };
  return { mesh: out, top: { domain: 'face', data: faceSel(topFaces) }, side: { domain: 'face', data: faceSel(sideFaces) } };
}

// ---------------------------------------------------------------- delete / separate

export type DeleteMode = 'all' | 'edge_face' | 'only_face';

/** Removes elements of a mesh; `sel` is on `domain`. */
export function deleteMesh(m: GMesh, domain: Domain, sel: Float32Array, mode: DeleteMode): GMesh {
  const t = mtopo(m);
  const nv = nPts(m), nf = nFacesG(m), ne = nEdgesG(m);
  const keepV = new Uint8Array(nv).fill(1), keepF = new Uint8Array(nf).fill(1), keepE = new Uint8Array(ne).fill(1);
  if (domain === 'point') {
    for (let v = 0; v < nv; v++) if (sel[v]) keepV[v] = 0;
    for (let c = 0; c < m.fv.length; c++) if (!keepV[m.fv[c]!]) keepF[t.cornerFace[c]!] = 0;
    for (let e = 0; e < ne; e++) if (!keepV[m.edges[e * 2]!] || !keepV[m.edges[e * 2 + 1]!]) keepE[e] = 0;
  } else if (domain === 'edge') {
    for (let c = 0; c < m.fv.length; c++) if (sel[t.cornerEdge[c]!]) keepF[t.cornerFace[c]!] = 0;
    if (mode !== 'only_face') for (let e = 0; e < ne; e++) if (sel[e]) keepE[e] = 0;
    if (mode === 'all') {
      const used = new Uint8Array(nv);
      for (let e = 0; e < ne; e++) if (keepE[e]) { used[m.edges[e * 2]!] = 1; used[m.edges[e * 2 + 1]!] = 1; }
      for (let v = 0; v < nv; v++) if (!used[v] && t.veo[v + 1]! > t.veo[v]!) keepV[v] = 0;
    }
  } else {
    for (let f = 0; f < nf; f++) if (sel[f]) keepF[f] = 0;
    if (mode !== 'only_face') {
      const usedE = new Uint8Array(ne);
      for (let c = 0; c < m.fv.length; c++) if (keepF[t.cornerFace[c]!]) usedE[t.cornerEdge[c]!] = 1;
      for (let e = 0; e < ne; e++) if (!usedE[e] && t.eco[e + 1]! > t.eco[e]!) keepE[e] = 0;
    }
    if (mode === 'all') {
      const used = new Uint8Array(nv);
      for (let e = 0; e < ne; e++) if (keepE[e]) { used[m.edges[e * 2]!] = 1; used[m.edges[e * 2 + 1]!] = 1; }
      for (let v = 0; v < nv; v++) if (!used[v] && t.veo[v + 1]! > t.veo[v]!) keepV[v] = 0;
    }
  }
  return compactMesh(m, keepV, keepF, keepE);
}

/** Keeps the flagged elements (faces need kept vertices) with attributes. */
export function compactMesh(m: GMesh, keepV: Uint8Array, keepF: Uint8Array, keepE: Uint8Array): GMesh {
  const nv = nPts(m), nf = nFacesG(m);
  const vnew = new Int32Array(nv).fill(-1);
  const vold: number[] = [];
  for (let v = 0; v < nv; v++) if (keepV[v]) { vnew[v] = vold.length; vold.push(v); }
  const pos = new Float32Array(vold.length * 3);
  vold.forEach((v, i) => pos.set(m.pos.subarray(v * 3, v * 3 + 3), i * 3));
  const faces: number[][] = [];
  const fold: number[] = [];
  const cold: number[] = [];
  for (let f = 0; f < nf; f++) {
    if (!keepF[f]) continue;
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    const fvs: number[] = [];
    let ok = true;
    for (let c = s; c < e; c++) { const x = vnew[m.fv[c]!]!; if (x < 0) { ok = false; break; } fvs.push(x); }
    if (!ok) continue;
    faces.push(fvs);
    fold.push(f);
    for (let c = s; c < e; c++) cold.push(c);
  }
  const t = mtopo(m);
  const loose: number[] = [];
  for (let e = 0; e < nEdgesG(m); e++) {
    if (!keepE[e]) continue;
    const a = vnew[m.edges[e * 2]!]!, b = vnew[m.edges[e * 2 + 1]!]!;
    if (a < 0 || b < 0) continue;
    loose.push(a, b);
  }
  // faces first (their edges must exist); explicit kept edges added as loose, deduplicated by makeMesh
  const out = makeMesh(pos, faces, loose);
  // edges introduced only through faces whose edges were deleted stay (a face needs its edges)
  out.attrs = propagate(m.attrs, { point: indexMap(vold), face: indexMap(fold), corner: indexMap(cold), edge: edgeMapByVerts(m, out.edges, vold) });
  void t;
  return out;
}

export function deleteCurve(cv: GCurve, domain: Domain, sel: Float32Array): GCurve {
  const splines: Array<{ pts: number[]; cyclic: boolean }> = [];
  const pmap: number[] = [], smap: number[] = [];
  for (let s = 0; s < nSplines(cv); s++) {
    if (domain === 'spline' && sel[s]) continue;
    const pts: number[] = [];
    for (let p = cv.offsets[s]!; p < cv.offsets[s + 1]!; p++) {
      if (domain === 'point' && sel[p]) continue;
      pts.push(cv.pos[p * 3]!, cv.pos[p * 3 + 1]!, cv.pos[p * 3 + 2]!);
      pmap.push(p);
    }
    if (!pts.length) continue;
    splines.push({ pts, cyclic: !!cv.cyclic[s] });
    smap.push(s);
  }
  const out = makeCurve(splines);
  out.attrs = propagate(cv.attrs, { point: indexMap(pmap), spline: indexMap(smap) });
  return out;
}

export function deletePoints(p: GPoints, sel: Float32Array): GPoints {
  const keep: number[] = [];
  for (let i = 0; i < nPts(p); i++) if (!sel[i]) keep.push(i);
  const pos = new Float32Array(keep.length * 3);
  keep.forEach((k, i) => pos.set(p.pos.subarray(k * 3, k * 3 + 3), i * 3));
  return { kind: 'points', pos, attrs: propagate(p.attrs, { point: indexMap(keep) }) };
}

// ---------------------------------------------------------------- merge / flip / scale

function clusters(pos: Float32Array, sel: Float32Array | null, dist: number): Int32Array {
  const n = pos.length / 3;
  const rep = new Int32Array(n);
  for (let i = 0; i < n; i++) rep[i] = i;
  const cell = Math.max(dist, 1e-9);
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    if (sel && !sel[i]) continue;
    const x = pos[i * 3]!, y = pos[i * 3 + 1]!, z = pos[i * 3 + 2]!;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++) for (let dy = -1; dy <= 1 && found < 0; dy++) for (let dz = -1; dz <= 1 && found < 0; dz++) {
      const list = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) if (Math.hypot(pos[j * 3]! - x, pos[j * 3 + 1]! - y, pos[j * 3 + 2]! - z) <= dist) { found = j; break; }
    }
    if (found >= 0) rep[i] = found;
    else { const k = `${cx},${cy},${cz}`; const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); }
  }
  return rep;
}

export function mergeMesh(m: GMesh, sel: Float32Array, dist: number): GMesh {
  const rep = clusters(m.pos, sel, dist);
  const nv = nPts(m);
  const vnew = new Int32Array(nv).fill(-1);
  const vold: number[] = [];
  for (let v = 0; v < nv; v++) if (rep[v] === v) { vnew[v] = vold.length; vold.push(v); }
  const pos = new Float32Array(vold.length * 3);
  vold.forEach((v, i) => pos.set(m.pos.subarray(v * 3, v * 3 + 3), i * 3));
  const faces: number[][] = [];
  const fold: number[] = [], cold: number[] = [];
  const seenFaces = new Set<string>();
  for (let f = 0; f < nFacesG(m); f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    const fvs: number[] = [], cs: number[] = [];
    for (let c = s; c < e; c++) { const x = vnew[rep[m.fv[c]!]!]!; if (fvs[fvs.length - 1] !== x) { fvs.push(x); cs.push(c); } }
    while (fvs.length > 1 && fvs[0] === fvs[fvs.length - 1]) { fvs.pop(); cs.pop(); }
    if (new Set(fvs).size < 3) continue;
    // faces that end up on the same vertices as an earlier face are removed
    const key = [...fvs].sort((x, y) => x - y).join(',');
    if (seenFaces.has(key)) continue;
    seenFaces.add(key);
    faces.push(fvs); fold.push(f); cold.push(...cs);
  }
  const loose = looseEdges(m).map((v) => vnew[rep[v]!]!);
  const out = makeMesh(pos, faces, loose);
  out.attrs = propagate(m.attrs, { point: indexMap(vold), face: indexMap(fold), corner: indexMap(cold), edge: edgeMapByVerts(m, out.edges, vold) });
  return out;
}

export function mergePoints(p: GPoints, sel: Float32Array, dist: number): GPoints {
  const rep = clusters(p.pos, sel, dist);
  const sel2 = new Float32Array(nPts(p));
  for (let i = 0; i < nPts(p); i++) if (rep[i] !== i) sel2[i] = 1;
  return deletePoints(p, sel2);
}

export function flipMesh(m: GMesh, sel: Float32Array): GMesh {
  const fv = m.fv.slice();
  const cm: number[] = Array.from({ length: m.fv.length }, (_, i) => i);
  for (let f = 0; f < nFacesG(m); f++) {
    if (!sel[f]) continue;
    const s = m.fo[f]!, e = m.fo[f + 1]!, n = e - s;
    for (let k = 1; k < n; k++) { fv[s + k] = m.fv[s + n - k]!; cm[s + k] = s + n - k; }
  }
  const attrs = new Map(m.attrs);
  for (const [k, a] of m.attrs) if (a.domain === 'corner') attrs.set(k, propagate(new Map([[k, a]]), { corner: indexMap(cm) }).get(k)!);
  return { ...m, fv, attrs };
}

/** Uniform Scale Elements: connected selected faces (or edges) scale around their averaged centre. */
export function scaleElements(m: GMesh, domain: 'face' | 'edge', sel: Float32Array, scale: Float32Array, center: Float32Array): GMesh {
  const nv = nPts(m);
  const parent = Int32Array.from({ length: nv }, (_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]!]!; x = parent[x]!; } return x; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
  const elemVerts = (i: number): number[] => (domain === 'face' ? Array.from(m.fv.subarray(m.fo[i]!, m.fo[i + 1]!)) : [m.edges[i * 2]!, m.edges[i * 2 + 1]!]);
  const n = domainSize(m, domain);
  const inSel = new Uint8Array(nv);
  for (let i = 0; i < n; i++) if (sel[i]) { const vs = elemVerts(i); for (const v of vs) inSel[v] = 1; for (let k = 1; k < vs.length; k++) union(vs[0]!, vs[k]!); }
  const acc = new Map<number, { c: [number, number, number]; s: number; n: number }>();
  for (let i = 0; i < n; i++) {
    if (!sel[i]) continue;
    const r = find(elemVerts(i)[0]!);
    let a = acc.get(r);
    if (!a) { a = { c: [0, 0, 0], s: 0, n: 0 }; acc.set(r, a); }
    a.c[0] += center[i * 3]!; a.c[1] += center[i * 3 + 1]!; a.c[2] += center[i * 3 + 2]!; a.s += scale[i]!; a.n++;
  }
  const pos = m.pos.slice();
  for (let v = 0; v < nv; v++) {
    if (!inSel[v]) continue;
    const a = acc.get(find(v))!;
    const s = a.s / a.n;
    for (let k = 0; k < 3; k++) { const c = a.c[k]! / a.n; pos[v * 3 + k] = c + (pos[v * 3 + k]! - c) * s; }
  }
  return { ...m, pos };
}

// ---------------------------------------------------------------- distribute points

const toPolyLike = (m: GMesh): Poly => ({ v: m.pos, fv: m.fv, fo: m.fo });

export function eulerFromNormal(n: ArrayLike<number>, o = 0): [number, number, number] {
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(n[o]!, n[o + 1]!, n[o + 2]!).normalize());
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  return [e.x, e.y, e.z];
}

/**
 * Random or Poisson-disk points on the selected faces. `density` is per point (interpolated across
 * each triangle); Poisson mode uses densityMax with a minimum distance and `density` as a factor.
 */
export function distributePoints(m: GMesh, faceSel: Float32Array, density: Float32Array, mode: 'random' | 'poisson', densityMax: number, minDist: number, seed: number, anonNormal: string, anonRot: string): GPoints {
  const poly = toPolyLike(m);
  const fn = faceNormals(m);
  const pts: number[] = [];
  const src: Array<{ f: number; tri: [number, number, number]; w: [number, number, number]; cs: [number, number, number] }> = [];
  const tris: number[] = [];
  let triIndex = 0;
  for (let f = 0; f < nFacesG(m); f++) {
    if (!faceSel[f]) continue;
    tris.length = 0;
    triangulateFace(poly, f, tris);
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    const cornerOf = (v: number) => { for (let c = s; c < e; c++) if (m.fv[c] === v) return c; return s; };
    for (let k = 0; k < tris.length; k += 3, triIndex++) {
      const a = tris[k]!, b = tris[k + 1]!, c = tris[k + 2]!;
      const A = [m.pos[a * 3]!, m.pos[a * 3 + 1]!, m.pos[a * 3 + 2]!], B = [m.pos[b * 3]!, m.pos[b * 3 + 1]!, m.pos[b * 3 + 2]!], C = [m.pos[c * 3]!, m.pos[c * 3 + 1]!, m.pos[c * 3 + 2]!];
      const ux = B[0]! - A[0]!, uy = B[1]! - A[1]!, uz = B[2]! - A[2]!, vx = C[0]! - A[0]!, vy = C[1]! - A[1]!, vz = C[2]! - A[2]!;
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
      const dens = mode === 'poisson' ? densityMax : (density[a]! + density[b]! + density[c]!) / 3;
      const r = rng(hash2(triIndex, seed));
      const count = Math.floor(area * Math.max(0, dens) + r());
      for (let q = 0; q < count; q++) {
        let r1 = r(), r2 = r();
        if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
        const w: [number, number, number] = [1 - r1 - r2, r1, r2];
        if (mode === 'poisson') {
          // density factor at the sample decides whether it may stay
          const fac = density[a]! * w[0] + density[b]! * w[1] + density[c]! * w[2];
          if (r() >= fac) { r(); continue; }
        }
        pts.push(A[0]! * w[0] + B[0]! * w[1] + C[0]! * w[2], A[1]! * w[0] + B[1]! * w[1] + C[1]! * w[2], A[2]! * w[0] + B[2]! * w[1] + C[2]! * w[2]);
        src.push({ f, tri: [a, b, c], w, cs: [cornerOf(a), cornerOf(b), cornerOf(c)] });
      }
    }
  }
  let keep = Array.from({ length: src.length }, (_, i) => i);
  if (mode === 'poisson' && minDist > 0) {
    // dart-throwing elimination in random order on a spatial hash
    const r = rng(hash2(seed, 0x51ed));
    const order = keep.slice();
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!]; }
    const grid = new Map<string, number[]>();
    const cell = minDist;
    const out: number[] = [];
    for (const i of order) {
      const x = pts[i * 3]!, y = pts[i * 3 + 1]!, z = pts[i * 3 + 2]!;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
      let ok = true;
      for (let dx = -1; dx <= 1 && ok; dx++) for (let dy = -1; dy <= 1 && ok; dy++) for (let dz = -1; dz <= 1 && ok; dz++) {
        for (const j of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) if (Math.hypot(pts[j * 3]! - x, pts[j * 3 + 1]! - y, pts[j * 3 + 2]! - z) < minDist) { ok = false; break; }
      }
      if (!ok) continue;
      out.push(i);
      const k = `${cx},${cy},${cz}`;
      const l = grid.get(k);
      if (l) l.push(i); else grid.set(k, [i]);
    }
    keep = out.sort((a, b) => a - b);
  }
  const n = keep.length;
  const pos = new Float32Array(n * 3);
  const pmap = new MapBuilder(), fmap = new MapBuilder(), cmap = new MapBuilder();
  const nrm = new Float32Array(n * 3), rot = new Float32Array(n * 3), id = new Float32Array(n);
  keep.forEach((i, j) => {
    pos[j * 3] = pts[i * 3]!; pos[j * 3 + 1] = pts[i * 3 + 1]!; pos[j * 3 + 2] = pts[i * 3 + 2]!;
    const s = src[i]!;
    pmap.mix(s.tri, s.w); fmap.one(s.f); cmap.mix(s.cs, s.w);
    nrm.set(fn.subarray(s.f * 3, s.f * 3 + 3), j * 3);
    rot.set(eulerFromNormal(fn, s.f * 3), j * 3);
    id[j] = hash2(i, seed) & 0x7fffffff;
  });
  const attrs: Attrs = new Map();
  // all source attributes become point attributes (Blender interpolates them onto the points)
  for (const [k, a] of m.attrs) {
    if (k === 'id') continue;
    const map = a.domain === 'point' ? pmap.build() : a.domain === 'face' ? fmap.build() : a.domain === 'corner' ? cmap.build() : null;
    if (!map) continue;
    const r = propagate(new Map([[k, a]]), { [a.domain]: map } as Partial<Record<Domain, SrcMap>>).get(k);
    if (r) attrs.set(k, { ...r, domain: 'point' });
  }
  attrs.set('id', { domain: 'point', type: 'int', data: id });
  attrs.set(anonNormal, { domain: 'point', type: 'vector', data: nrm });
  attrs.set(anonRot, { domain: 'point', type: 'vector', data: rot });
  void faceAreas;
  return { kind: 'points', pos, attrs };
}

// ---------------------------------------------------------------- mesh ↔ points / curves

export function meshToPoints(m: GMesh, domain: Domain, sel: Float32Array, position: Float32Array, radius: Float32Array): GPoints {
  const n = domainSize(m, domain);
  const keep: number[] = [];
  for (let i = 0; i < n; i++) if (sel[i]) keep.push(i);
  const pos = new Float32Array(keep.length * 3);
  keep.forEach((k, i) => pos.set(position.subarray(k * 3, k * 3 + 3), i * 3));
  const attrs: Attrs = new Map();
  const map = indexMap(keep);
  for (const [k, a] of m.attrs) {
    const dim = a.type === 'vector' ? 3 : a.type === 'float2' ? 2 : 1;
    const d = adaptMesh(m, a.data, dim, a.domain, domain, a.type === 'bool');
    attrs.set(k, propagate(new Map([[k, { ...a, domain, data: d }]]), { [domain]: map } as Partial<Record<Domain, SrcMap>>).get(k)!);
    attrs.get(k)!.domain = 'point';
  }
  attrs.set('radius', { domain: 'point', type: 'float', data: Float32Array.from(keep, (k) => radius[k]!) });
  return { kind: 'points', pos, attrs };
}

export function pointsToVertices(p: GPoints, sel: Float32Array): GMesh {
  const keep: number[] = [];
  for (let i = 0; i < nPts(p); i++) if (sel[i]) keep.push(i);
  const pos = new Float32Array(keep.length * 3);
  keep.forEach((k, i) => pos.set(p.pos.subarray(k * 3, k * 3 + 3), i * 3));
  const out = makeMesh(pos, []);
  out.attrs = propagate(p.attrs, { point: indexMap(keep) });
  return out;
}

export function meshToCurve(m: GMesh, edgeSel: Float32Array): GCurve {
  const nv = nPts(m);
  const adj: number[][] = Array.from({ length: nv }, () => []);
  const used = new Set<number>();
  for (let e = 0; e < nEdgesG(m); e++) if (edgeSel[e]) { const a = m.edges[e * 2]!, b = m.edges[e * 2 + 1]!; adj[a]!.push(b); adj[b]!.push(a); }
  const splines: Array<{ pts: number[]; cyclic: boolean }> = [];
  const pmap: number[] = [];
  const walk = (start: number) => {
    const chain = [start];
    let prev = -1, cur = start, cyclic = false;
    for (;;) {
      const next = adj[cur]!.find((x) => x !== prev && !used.has(ekey(cur, x)));
      if (next === undefined) break;
      used.add(ekey(cur, next));
      if (next === start) { cyclic = true; break; }
      chain.push(next);
      prev = cur; cur = next;
      if (adj[cur]!.length !== 2) break;
    }
    if (chain.length < 2 && !cyclic) return;
    splines.push({ pts: chain.flatMap((v) => [m.pos[v * 3]!, m.pos[v * 3 + 1]!, m.pos[v * 3 + 2]!]), cyclic });
    pmap.push(...chain);
  };
  for (let v = 0; v < nv; v++) if (adj[v]!.length && adj[v]!.length !== 2) while (adj[v]!.some((x) => !used.has(ekey(v, x)))) walk(v);
  for (let v = 0; v < nv; v++) if (adj[v]!.some((x) => !used.has(ekey(v, x)))) walk(v);
  const out = makeCurve(splines);
  const pa = new Map([...m.attrs].filter(([, a]) => a.domain === 'point'));
  out.attrs = propagate(pa, { point: indexMap(pmap) });
  return out;
}

export function resampleCurve(cv: GCurve, mode: 'count' | 'length', count: Float32Array, length: number): GCurve {
  const { at, total } = curveLengths(cv);
  const splines: Array<{ pts: number[]; cyclic: boolean }> = [];
  const pm = new MapBuilder();
  for (let s = 0; s < nSplines(cv); s++) {
    const a = cv.offsets[s]!, b = cv.offsets[s + 1]!, n = b - a;
    const cyc = !!cv.cyclic[s];
    const L = total[s]!;
    const N = Math.max(1, mode === 'count' ? Math.round(count[s]!) : Math.floor(L / Math.max(1e-6, length)) + (cyc ? 0 : 1));
    const pts: number[] = [];
    let seg = 0;
    for (let k = 0; k < N; k++) {
      const d = N === 1 ? 0 : (L * k) / (cyc ? N : N - 1);
      // segment containing distance d
      while (seg < n - 1 && at[a + seg + 1]! < d - 1e-9) seg++;
      const i0 = a + seg;
      const i1 = seg < n - 1 ? i0 + 1 : cyc ? a : i0;
      const d0 = at[i0]!;
      const d1 = seg < n - 1 ? at[i1]! : L;
      const t = d1 > d0 ? Math.min(1, Math.max(0, (d - d0) / (d1 - d0))) : 0;
      for (let q = 0; q < 3; q++) pts.push(cv.pos[i0 * 3 + q]! + (cv.pos[i1 * 3 + q]! - cv.pos[i0 * 3 + q]!) * t);
      pm.mix([i0, i1], [1 - t, t]);
    }
    splines.push({ pts, cyclic: cyc });
  }
  const out = makeCurve(splines);
  out.attrs = propagate(cv.attrs, { point: pm.build(), spline: identityMap(nSplines(cv)) });
  return out;
}

/** Sweeps the profile along every spline (Blender's Curve to Mesh). */
export function curveToMesh(cv: GCurve, profile: GCurve | null, fillCaps: boolean, scale: Float32Array): GMesh {
  const T = curveTangents(cv), N = curveNormals(cv);
  const radius = cv.attrs.get('radius');
  const pos: number[] = [];
  const faces: number[][] = [];
  const loose: number[] = [];
  const pm = new MapBuilder();
  const profiles: Array<{ pts: number[]; cyclic: boolean }> = [];
  if (profile) for (let s = 0; s < nSplines(profile); s++) profiles.push({ pts: Array.from(profile.pos.subarray(profile.offsets[s]! * 3, profile.offsets[s + 1]! * 3)), cyclic: !!profile.cyclic[s] });
  for (let s = 0; s < nSplines(cv); s++) {
    const a = cv.offsets[s]!, b = cv.offsets[s + 1]!, n = b - a;
    const cyc = !!cv.cyclic[s];
    if (!profiles.length) {
      const base = pos.length / 3;
      for (let i = a; i < b; i++) { pos.push(cv.pos[i * 3]!, cv.pos[i * 3 + 1]!, cv.pos[i * 3 + 2]!); pm.one(i); }
      for (let i = 0; i + 1 < n; i++) loose.push(base + i, base + i + 1);
      if (cyc && n > 2) loose.push(base + n - 1, base);
      continue;
    }
    for (const pr of profiles) {
      const m = pr.pts.length / 3;
      const base = pos.length / 3;
      for (let i = a; i < b; i++) {
        const t = [T[i * 3]!, T[i * 3 + 1]!, T[i * 3 + 2]!], nn = [N[i * 3]!, N[i * 3 + 1]!, N[i * 3 + 2]!];
        const bn = [t[1]! * nn[2]! - t[2]! * nn[1]!, t[2]! * nn[0]! - t[0]! * nn[2]!, t[0]! * nn[1]! - t[1]! * nn[0]!];
        const sc = (scale[i] ?? 1) * (radius ? radius.data[i]! : 1);
        for (let j = 0; j < m; j++) {
          const px = pr.pts[j * 3]! * sc, py = pr.pts[j * 3 + 1]! * sc, pz = pr.pts[j * 3 + 2]! * sc;
          for (let q = 0; q < 3; q++) pos.push(cv.pos[i * 3 + q]! + nn[q]! * px + bn[q]! * py + t[q]! * pz);
          pm.one(i);
        }
      }
      const V = (i: number, j: number) => base + (i % n) * m + (j % m);
      const segs = cyc ? n : n - 1, psegs = pr.cyclic ? m : m - 1;
      if (m === 1) { for (let i = 0; i < segs; i++) loose.push(V(i, 0), V(i + 1, 0)); continue; }
      for (let i = 0; i < segs; i++) for (let j = 0; j < psegs; j++) faces.push([V(i, j), V(i, j + 1), V(i + 1, j + 1), V(i + 1, j)]);
      if (n === 1) for (let j = 0; j < psegs; j++) loose.push(V(0, j), V(0, j + 1));
      if (fillCaps && !cyc && pr.cyclic && m >= 3 && n > 1) {
        faces.push(Array.from({ length: m }, (_, j) => V(0, m - 1 - j)));
        faces.push(Array.from({ length: m }, (_, j) => V(n - 1, j)));
      }
    }
  }
  const out = makeMesh(pos, faces, loose);
  const pa = new Map([...cv.attrs].filter(([k, a]) => a.domain === 'point' && k !== 'radius'));
  out.attrs = propagate(pa, { point: pm.build() });
  return out;
}

/** Fills each spline as a face (n-gon, or triangles), facing +Z. */
export function fillCurve(cv: GCurve, mode: 'ngons' | 'triangles'): GMesh {
  const faces: number[][] = [];
  for (let s = 0; s < nSplines(cv); s++) {
    const a = cv.offsets[s]!, b = cv.offsets[s + 1]!;
    if (b - a < 3) continue;
    let area = 0;
    for (let i = a; i < b; i++) { const j = i + 1 < b ? i + 1 : a; area += cv.pos[i * 3]! * cv.pos[j * 3 + 1]! - cv.pos[j * 3]! * cv.pos[i * 3 + 1]!; }
    const ring = Array.from({ length: b - a }, (_, k) => a + k);
    faces.push(area >= 0 ? ring : ring.reverse());
  }
  let out = makeMesh(cv.pos, faces);
  if (mode === 'triangles') {
    const poly = toPolyLike(out);
    const tri: number[][] = [];
    for (let f = 0; f < nFacesG(out); f++) { const t: number[] = []; triangulateFace(poly, f, t); for (let k = 0; k < t.length; k += 3) tri.push([t[k]!, t[k + 1]!, t[k + 2]!]); }
    out = makeMesh(cv.pos, tri);
  }
  const pa = new Map([...cv.attrs].filter(([, a]) => a.domain === 'point'));
  out.attrs = propagate(pa, { point: identityMap(nPts(cv)) });
  return out;
}

export function boxMesh(min: V3, max: V3): GMesh {
  const c = cubeG([max[0] - min[0], max[1] - min[1], max[2] - min[2]], 2, 2, 2);
  for (let i = 0; i < c.pos.length; i += 3) for (let k = 0; k < 3; k++) c.pos[i + k] = c.pos[i + k]! + (min[k]! + max[k]!) / 2;
  return c;
}

export { edgesOf };
