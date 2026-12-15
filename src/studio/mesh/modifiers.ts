// Non-destructive modifier stack (Blender's modifiers). Most run instantly on the main thread;
// Decimate, Remesh and Boolean use the geometry worker (Manifold) and are asynchronous.
import {
  add, compact, cross, dot, ek, edgeFaces, faceCenter, faceNormal, faceOf, facesOf, fromSoup, len, makePoly, matsOf, mul, nFaces, nVerts, norm,
  sub, toSoup, topo, triangulate, vertexNormals, vget, weldVerts, bounds, type Poly, type V3,
} from './poly';
import { bevelEdges, joinMeshes, recalcNormals, smoothVerts, trisToQuads, triangulateFaces } from './ops';
import { surfaceModifier } from './cage';
import { planarDecimate, shrinkwrapMesh, type ShrinkMode } from './retopo';

export type ModType =
  | 'subsurf' | 'mirror' | 'array' | 'solidify' | 'bevel' | 'smooth' | 'displace' | 'deform' | 'cast' | 'triangulate' | 'weld'
  | 'wireframe' | 'screw' | 'decimate' | 'remesh' | 'boolean' | 'armature' | 'multires' | 'shrinkwrap' | 'geonodes' | 'lattice' | 'surface';

export type ParamValue = number | string | boolean;

export interface Modifier {
  id: string;
  type: ModType;
  name: string;
  /** Show in the viewport (off = skipped). */
  show: boolean;
  params: Record<string, ParamValue>;
}

export type ParamDef =
  | { key: string; label: string; kind: 'number'; min?: number; max?: number; step?: number; def: number; unit?: string }
  | { key: string; label: string; kind: 'bool'; def: boolean }
  | { key: string; label: string; kind: 'select'; options: Array<[string, string]>; def: string }
  | { key: string; label: string; kind: 'object'; def: string };

export const MODIFIERS: Record<ModType, { label: string; group: 'Generate' | 'Deform' | 'Clean'; async?: boolean; params: ParamDef[] }> = {
  subsurf: { label: 'Subdivision Surface', group: 'Generate', params: [
    { key: 'levels', label: 'Levels', kind: 'number', min: 0, max: 5, step: 1, def: 2 },
    { key: 'simple', label: 'Simple (no smoothing)', kind: 'bool', def: false },
  ] },
  mirror: { label: 'Mirror', group: 'Generate', params: [
    { key: 'x', label: 'X', kind: 'bool', def: true },
    { key: 'y', label: 'Y', kind: 'bool', def: false },
    { key: 'z', label: 'Z', kind: 'bool', def: false },
    { key: 'bisect', label: 'Bisect (cut at the mirror plane)', kind: 'bool', def: false },
    { key: 'merge', label: 'Merge distance', kind: 'number', min: 0, max: 10, step: 0.01, def: 0.01, unit: 'mm' },
  ] },
  array: { label: 'Array', group: 'Generate', params: [
    { key: 'count', label: 'Count', kind: 'number', min: 1, max: 500, step: 1, def: 3 },
    { key: 'rx', label: 'Relative offset X', kind: 'number', step: 0.1, def: 1 },
    { key: 'ry', label: 'Relative offset Y', kind: 'number', step: 0.1, def: 0 },
    { key: 'rz', label: 'Relative offset Z', kind: 'number', step: 0.1, def: 0 },
    { key: 'cx', label: 'Constant offset X', kind: 'number', step: 0.5, def: 0, unit: 'mm' },
    { key: 'cy', label: 'Constant offset Y', kind: 'number', step: 0.5, def: 0, unit: 'mm' },
    { key: 'cz', label: 'Constant offset Z', kind: 'number', step: 0.5, def: 0, unit: 'mm' },
    { key: 'merge', label: 'Merge touching copies', kind: 'bool', def: false },
  ] },
  solidify: { label: 'Solidify', group: 'Generate', params: [
    { key: 'thickness', label: 'Thickness', kind: 'number', min: -100, max: 100, step: 0.1, def: 1, unit: 'mm' },
    { key: 'offset', label: 'Offset (−1 inside … 1 outside)', kind: 'number', min: -1, max: 1, step: 0.1, def: -1 },
    { key: 'rim', label: 'Fill rim', kind: 'bool', def: true },
  ] },
  bevel: { label: 'Bevel', group: 'Generate', params: [
    { key: 'width', label: 'Width', kind: 'number', min: 0, max: 100, step: 0.1, def: 1, unit: 'mm' },
    { key: 'segments', label: 'Segments', kind: 'number', min: 1, max: 12, step: 1, def: 1 },
    { key: 'angle', label: 'Only edges sharper than', kind: 'number', min: 0, max: 180, step: 1, def: 30, unit: '°' },
  ] },
  smooth: { label: 'Smooth', group: 'Deform', params: [
    { key: 'factor', label: 'Factor', kind: 'number', min: -2, max: 2, step: 0.05, def: 0.5 },
    { key: 'repeat', label: 'Repeat', kind: 'number', min: 0, max: 100, step: 1, def: 1 },
  ] },
  displace: { label: 'Displace (noise)', group: 'Deform', params: [
    { key: 'strength', label: 'Strength', kind: 'number', min: -50, max: 50, step: 0.1, def: 1, unit: 'mm' },
    { key: 'size', label: 'Noise size', kind: 'number', min: 0.1, max: 500, step: 0.5, def: 5, unit: 'mm' },
    { key: 'octaves', label: 'Detail (octaves)', kind: 'number', min: 1, max: 6, step: 1, def: 2 },
    { key: 'seed', label: 'Seed', kind: 'number', min: 0, max: 9999, step: 1, def: 1 },
  ] },
  deform: { label: 'Simple Deform', group: 'Deform', params: [
    { key: 'mode', label: 'Mode', kind: 'select', options: [['twist', 'Twist'], ['bend', 'Bend'], ['taper', 'Taper'], ['stretch', 'Stretch']], def: 'twist' },
    { key: 'axis', label: 'Axis', kind: 'select', options: [['x', 'X'], ['y', 'Y'], ['z', 'Z']], def: 'z' },
    { key: 'angle', label: 'Angle (twist / bend)', kind: 'number', min: -3600, max: 3600, step: 5, def: 45, unit: '°' },
    { key: 'factor', label: 'Factor (taper / stretch)', kind: 'number', min: -10, max: 10, step: 0.05, def: 0.5 },
  ] },
  cast: { label: 'Cast (to sphere)', group: 'Deform', params: [
    { key: 'factor', label: 'Factor', kind: 'number', min: -2, max: 2, step: 0.05, def: 0.5 },
  ] },
  triangulate: { label: 'Triangulate', group: 'Generate', params: [] },
  weld: { label: 'Weld', group: 'Clean', params: [
    { key: 'distance', label: 'Distance', kind: 'number', min: 0, max: 10, step: 0.001, def: 0.001, unit: 'mm' },
  ] },
  wireframe: { label: 'Wireframe', group: 'Generate', params: [
    { key: 'thickness', label: 'Thickness', kind: 'number', min: 0.01, max: 50, step: 0.1, def: 0.6, unit: 'mm' },
    { key: 'sides', label: 'Sides', kind: 'number', min: 3, max: 16, step: 1, def: 6 },
  ] },
  screw: { label: 'Screw', group: 'Generate', params: [
    { key: 'angle', label: 'Angle', kind: 'number', min: -7200, max: 7200, step: 15, def: 360, unit: '°' },
    { key: 'height', label: 'Screw (height per turn)', kind: 'number', step: 0.5, def: 0, unit: 'mm' },
    { key: 'steps', label: 'Steps', kind: 'number', min: 3, max: 512, step: 1, def: 32 },
    { key: 'axis', label: 'Axis', kind: 'select', options: [['x', 'X'], ['y', 'Y'], ['z', 'Z']], def: 'z' },
  ] },
  decimate: { label: 'Decimate', group: 'Clean', async: true, params: [
    { key: 'mode', label: 'Mode', kind: 'select', options: [['collapse', 'Collapse'], ['planar', 'Planar']], def: 'collapse' },
    { key: 'ratio', label: 'Ratio (collapse)', kind: 'number', min: 0.01, max: 1, step: 0.01, def: 0.5 },
    { key: 'angle', label: 'Angle limit (planar)', kind: 'number', min: 0, max: 180, step: 0.5, def: 5, unit: '°' },
    { key: 'quads', label: 'Rebuild quads', kind: 'bool', def: false },
  ] },
  remesh: { label: 'Remesh (voxel)', group: 'Clean', async: true, params: [
    { key: 'voxel', label: 'Voxel size', kind: 'number', min: 0.05, max: 50, step: 0.05, def: 1, unit: 'mm' },
    { key: 'quads', label: 'Rebuild quads', kind: 'bool', def: true },
  ] },
  boolean: { label: 'Boolean', group: 'Generate', async: true, params: [
    { key: 'op', label: 'Operation', kind: 'select', options: [['difference', 'Difference'], ['union', 'Union'], ['intersect', 'Intersect']], def: 'difference' },
    { key: 'object', label: 'Object', kind: 'object', def: '' },
    { key: 'hide', label: 'Hide the cutter', kind: 'bool', def: true },
  ] },
  armature: { label: 'Armature', group: 'Deform', params: [
    { key: 'object', label: 'Armature', kind: 'object', def: '' },
  ] },
  multires: { label: 'Multiresolution', group: 'Generate', params: [
    { key: 'levels', label: 'Level viewport', kind: 'number', min: 0, max: 6, step: 1, def: 0 },
    { key: 'sculpt', label: 'Sculpt', kind: 'number', min: 0, max: 6, step: 1, def: 0 },
    { key: 'render', label: 'Render', kind: 'number', min: 0, max: 6, step: 1, def: 0 },
  ] },
  lattice: { label: 'Lattice', group: 'Deform', params: [
    { key: 'object', label: 'Lattice object', kind: 'object', def: '' },
    { key: 'strength', label: 'Strength', kind: 'number', min: 0, max: 1, step: 0.05, def: 1 },
  ] },
  surface: { label: 'Spline surface', group: 'Generate', params: [
    { key: 'nu', label: 'Control points U', kind: 'number', min: 2, max: 200, step: 1, def: 4 },
    { key: 'nv', label: 'Control points V', kind: 'number', min: 2, max: 200, step: 1, def: 4 },
    { key: 'order', label: 'Curve', kind: 'select', options: [['2', 'Straight (order 2)'], ['3', 'Quadratic (order 3)'], ['4', 'Cubic (order 4)'], ['5', 'Order 5'], ['6', 'Order 6']], def: '4' },
    { key: 'res', label: 'Detail', kind: 'number', min: 1, max: 32, step: 1, def: 8 },
    { key: 'cu', label: 'Closed in U', kind: 'bool', def: false },
    { key: 'cv', label: 'Closed in V', kind: 'bool', def: false },
  ] },
  /** Node tree in params.tree, exposed inputs in params.in_<socket id> (geonodes/). */
  geonodes: { label: 'Geometry Nodes', group: 'Generate', params: [] },
  shrinkwrap: { label: 'Shrinkwrap', group: 'Deform', params: [
    { key: 'object', label: 'Target', kind: 'object', def: '' },
    { key: 'mode', label: 'Wrap method', kind: 'select', options: [['nearest', 'Nearest surface point'], ['project', 'Project'], ['vertex', 'Nearest vertex']], def: 'nearest' },
    { key: 'offset', label: 'Offset', kind: 'number', min: -100, max: 100, step: 0.05, def: 0, unit: 'mm' },
    { key: 'axis', label: 'Project along', kind: 'select', options: [['normal', 'Normal'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']], def: 'normal' },
    { key: 'negative', label: 'Negative direction', kind: 'bool', def: true },
    { key: 'positive', label: 'Positive direction', kind: 'bool', def: true },
  ] },
};

export function newModifier(type: ModType, id: string): Modifier {
  const params: Record<string, ParamValue> = {};
  for (const p of MODIFIERS[type].params) params[p.key] = p.def;
  return { id, type, name: MODIFIERS[type].label, show: true, params };
}

const num = (m: Modifier, k: string) => Number(m.params[k] ?? 0);
const bool = (m: Modifier, k: string) => !!m.params[k];
const str = (m: Modifier, k: string) => String(m.params[k] ?? '');

// ---------------------------------------------------------------- Catmull-Clark

export function catmullClark(m: Poly, simple = false): Poly {
  const t = topo(m);
  const nv = nVerts(m);
  const nf = nFaces(m);
  const ne = t.edges.length / 2;
  const fp: V3[] = [];
  for (let f = 0; f < nf; f++) fp.push(faceCenter(m, f));
  const out: number[] = [];
  // new vertex order: original vertices, edge points, face points
  const ep: V3[] = [];
  for (let e = 0; e < ne; e++) {
    const a = vget(m, t.edges[e * 2]!), b = vget(m, t.edges[e * 2 + 1]!);
    const fs = edgeFaces(t, e);
    if (!simple && fs.length === 2) ep.push(mul(add(add(a, b), add(fp[fs[0]!]!, fp[fs[1]!]!)), 0.25));
    else ep.push(mul(add(a, b), 0.5));
  }
  for (let v = 0; v < nv; v++) {
    const P = vget(m, v);
    if (simple) { out.push(...P); continue; }
    const es = t.ve.subarray(t.veo[v]!, t.veo[v + 1]!);
    const fs = t.vf.subarray(t.vfo[v]!, t.vfo[v + 1]!);
    const border = [...es].filter((e) => edgeFaces(t, e).length !== 2);
    if (border.length) {
      if (border.length === 2) {
        const o1 = vget(m, t.edges[border[0]! * 2] === v ? t.edges[border[0]! * 2 + 1]! : t.edges[border[0]! * 2]!);
        const o2 = vget(m, t.edges[border[1]! * 2] === v ? t.edges[border[1]! * 2 + 1]! : t.edges[border[1]! * 2]!);
        out.push(...mul(add(add(o1, o2), mul(P, 6)), 1 / 8));
      } else out.push(...P);
      continue;
    }
    const n = es.length;
    if (!n || !fs.length) { out.push(...P); continue; }
    let Q: V3 = [0, 0, 0];
    for (const f of fs) Q = add(Q, fp[f]!);
    Q = mul(Q, 1 / fs.length);
    let R: V3 = [0, 0, 0];
    for (const e of es) R = add(R, mul(add(vget(m, t.edges[e * 2]!), vget(m, t.edges[e * 2 + 1]!)), 0.5));
    R = mul(R, 1 / n);
    out.push(...mul(add(add(Q, mul(R, 2)), mul(P, n - 3)), 1 / n));
  }
  for (const p of ep) out.push(...p);
  for (const p of fp) out.push(...p);
  const faces: number[][] = [];
  const mats: number[] = [];
  const fm = matsOf(m);
  for (let f = 0; f < nf; f++) {
    const fv = faceOf(m, f);
    const n = fv.length;
    for (let i = 0; i < n; i++) {
      const a = fv[i]!, b = fv[(i + 1) % n]!, z = fv[(i + n - 1) % n]!;
      faces.push([a, nv + t.edgeIndex.get(ek(a, b))!, nv + ne + f, nv + t.edgeIndex.get(ek(z, a))!]);
      mats.push(fm[f]!);
    }
  }
  return makePoly(out, faces, mats);
}

// ---------------------------------------------------------------- mirror / bisect

/** Cuts the mesh with the plane coord[axis] = 0 and keeps the positive side. */
export function bisect(m: Poly, axis: number, keepPositive = true): Poly {
  const s = keepPositive ? 1 : -1;
  const v = Array.from(m.v);
  const side = (i: number) => v[i * 3 + axis]! * s;
  const cut = new Map<number, number>();
  const cutPoint = (a: number, b: number) => {
    const k = ek(a, b);
    let x = cut.get(k);
    if (x === undefined) {
      const da = side(a), db = side(b);
      const t = da / (da - db);
      x = v.length / 3;
      v.push(v[a * 3]! + (v[b * 3]! - v[a * 3]!) * t, v[a * 3 + 1]! + (v[b * 3 + 1]! - v[a * 3 + 1]!) * t, v[a * 3 + 2]! + (v[b * 3 + 2]! - v[a * 3 + 2]!) * t);
      v[x * 3 + axis] = 0;
      cut.set(k, x);
    }
    return x;
  };
  const eps = 1e-7;
  const faces: number[][] = [];
  const mats: number[] = [];
  const fm = matsOf(m);
  for (let f = 0; f < nFaces(m); f++) {
    const fv = Array.from(faceOf(m, f));
    const out: number[] = [];
    for (let i = 0; i < fv.length; i++) {
      const a = fv[i]!, b = fv[(i + 1) % fv.length]!;
      const da = side(a), db = side(b);
      if (da >= -eps) out.push(a);
      if ((da > eps && db < -eps) || (da < -eps && db > eps)) out.push(cutPoint(a, b));
    }
    if (out.length >= 3) { faces.push(out); mats.push(fm[f]!); }
  }
  // snap vertices lying on the plane exactly onto it
  for (let i = 0; i < v.length / 3; i++) if (Math.abs(v[i * 3 + axis]!) < 1e-5) v[i * 3 + axis] = 0;
  return compact(v, faces, mats).mesh;
}

export function mirrorMesh(m: Poly, axis: number, merge: number): Poly {
  const nv = nVerts(m);
  const v = new Float32Array(nv * 6);
  v.set(m.v);
  for (let i = 0; i < nv; i++) {
    v[(nv + i) * 3] = m.v[i * 3]!;
    v[(nv + i) * 3 + 1] = m.v[i * 3 + 1]!;
    v[(nv + i) * 3 + 2] = m.v[i * 3 + 2]!;
    v[(nv + i) * 3 + axis] = -m.v[i * 3 + axis]!;
  }
  const fs = facesOf(m);
  const mats = matsOf(m);
  const faces = [...fs, ...fs.map((f) => [f[0]! + nv, ...f.slice(1).reverse().map((x) => x + nv)])];
  let out = makePoly(v, faces, [...mats, ...mats]);
  if (merge > 0) {
    const near = new Set<number>();
    for (let i = 0; i < nv * 2; i++) if (Math.abs(v[i * 3 + axis]!) <= merge) near.add(i);
    // snap the seam onto the plane, then weld it
    for (const i of near) v[i * 3 + axis] = 0;
    out = weldVerts({ ...out, v }, Math.max(merge, 1e-6), near).mesh;
  }
  return out;
}

// ---------------------------------------------------------------- solidify / wireframe / screw

export function solidify(m: Poly, thickness: number, offset: number, rim: boolean): Poly {
  const nv = nVerts(m);
  const n = vertexNormals(m);
  const outer = (offset + 1) / 2;
  const inner = (offset - 1) / 2;
  const v = new Float32Array(nv * 6);
  for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) {
    v[i * 3 + k] = m.v[i * 3 + k]! + n[i * 3 + k]! * thickness * outer;
    v[(nv + i) * 3 + k] = m.v[i * 3 + k]! + n[i * 3 + k]! * thickness * inner;
  }
  const fs = facesOf(m);
  const mats = matsOf(m);
  const faces = [...fs, ...fs.map((f) => [f[0]! + nv, ...f.slice(1).reverse().map((x) => x + nv)])];
  const fmats = [...mats, ...mats];
  if (rim) {
    const t = topo(m);
    for (let f = 0; f < nFaces(m); f++) {
      const fv = faceOf(m, f);
      for (let i = 0; i < fv.length; i++) {
        const a = fv[i]!, b = fv[(i + 1) % fv.length]!;
        if (edgeFaces(t, t.edgeIndex.get(ek(a, b))!).length === 1) { faces.push([b, a, a + nv, b + nv]); fmats.push(mats[f]!); }
      }
    }
  }
  return makePoly(v, faces, fmats);
}

/** Every edge becomes a thin tube (Wireframe). */
export function wireframe(m: Poly, thickness: number, sides: number): Poly {
  const t = topo(m);
  const v: number[] = [];
  const faces: number[][] = [];
  const r = thickness / 2;
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = vget(m, t.edges[e * 2]!), b = vget(m, t.edges[e * 2 + 1]!);
    const d = norm(sub(b, a));
    if (!len(d)) continue;
    const u = norm(cross(d, Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    const w = cross(d, u);
    const base = v.length / 3;
    for (const [p, ext] of [[a, -r], [b, r]] as Array<[V3, number]>) {
      for (let s = 0; s < sides; s++) {
        const ang = (s / sides) * Math.PI * 2;
        const q = add(add(p, mul(d, ext)), add(mul(u, Math.cos(ang) * r), mul(w, Math.sin(ang) * r)));
        v.push(...q);
      }
    }
    for (let s = 0; s < sides; s++) {
      const s2 = (s + 1) % sides;
      faces.push([base + s, base + s2, base + sides + s2, base + sides + s]);
    }
    faces.push(Array.from({ length: sides }, (_, s) => base + sides - 1 - s));
    faces.push(Array.from({ length: sides }, (_, s) => base + sides + s));
  }
  return makePoly(v, faces);
}

const AX: Record<string, number> = { x: 0, y: 1, z: 2 };

/** Screw: sweeps the mesh (usually an open profile) around an axis, rising `height` per turn. */
export function screw(m: Poly, angleDeg: number, height: number, steps: number, axis: number): Poly {
  const t = topo(m);
  const nv = nVerts(m);
  const n = Math.max(3, Math.round(steps));
  const full = Math.abs(Math.abs(angleDeg) % 360) < 1e-6 && height === 0;
  const rings = full ? n : n + 1;
  const v = new Float32Array(nv * 3 * rings);
  const u = (axis + 1) % 3, w = (axis + 2) % 3;
  for (let s = 0; s < rings; s++) {
    const ang = (angleDeg * Math.PI * s) / (180 * n);
    const c = Math.cos(ang), sn = Math.sin(ang);
    const rise = (height * (angleDeg / 360) * s) / n;
    for (let i = 0; i < nv; i++) {
      const o = (s * nv + i) * 3;
      const x = m.v[i * 3 + u]!, y = m.v[i * 3 + w]!;
      v[o + u] = x * c - y * sn;
      v[o + w] = x * sn + y * c;
      v[o + axis] = m.v[i * 3 + axis]! + rise;
    }
  }
  const faces: number[][] = [];
  // edges without faces in the input are the profile; with faces we sweep borders
  const prof: Array<[number, number]> = [];
  for (let e = 0; e < t.edges.length / 2; e++) if (edgeFaces(t, e).length <= 1) prof.push([t.edges[e * 2]!, t.edges[e * 2 + 1]!]);
  for (let s = 0; s < n; s++) {
    const s2 = full ? (s + 1) % n : s + 1;
    for (const [a, b] of prof) faces.push([s * nv + a, s * nv + b, s2 * nv + b, s2 * nv + a]);
  }
  const out = weldVerts(makePoly(v, faces), 1e-6).mesh;
  return recalcNormals(out, new Set(Array.from({ length: nFaces(out) }, (_, i) => i))).mesh;
}

// ---------------------------------------------------------------- deformers

// small 3D gradient noise (Perlin-style)
function makeNoise(seed: number) {
  const p = new Uint8Array(512);
  const perm = Array.from({ length: 256 }, (_, i) => i);
  let s = seed * 16807 + 1;
  for (let i = 255; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [perm[i], perm[j]] = [perm[j]!, perm[i]!];
  }
  for (let i = 0; i < 512; i++) p[i] = perm[i & 255]!;
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const grad = (h: number, x: number, y: number, z: number) => {
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
    return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
  };
  return (x: number, y: number, z: number) => {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255, Z = Math.floor(z) & 255;
    x -= Math.floor(x); y -= Math.floor(y); z -= Math.floor(z);
    const u = fade(x), v = fade(y), w = fade(z);
    const A = p[X]! + Y, AA = p[A]! + Z, AB = p[A + 1]! + Z, Bq = p[X + 1]! + Y, BA = p[Bq]! + Z, BB = p[Bq + 1]! + Z;
    const L = (a: number, b: number, t: number) => a + t * (b - a);
    return L(
      L(L(grad(p[AA]! & 15, x, y, z), grad(p[BA]! & 15, x - 1, y, z), u), L(grad(p[AB]! & 15, x, y - 1, z), grad(p[BB]! & 15, x - 1, y - 1, z), u), v),
      L(L(grad(p[AA + 1]! & 15, x, y, z - 1), grad(p[BA + 1]! & 15, x - 1, y, z - 1), u), L(grad(p[AB + 1]! & 15, x, y - 1, z - 1), grad(p[BB + 1]! & 15, x - 1, y - 1, z - 1), u), v),
      w,
    );
  };
}
export const noise3 = makeNoise;

function displace(m: Poly, strength: number, size: number, octaves: number, seed: number): Poly {
  const nz = makeNoise(Math.round(seed));
  const n = vertexNormals(m);
  const v = m.v.slice();
  for (let i = 0; i < nVerts(m); i++) {
    let x = m.v[i * 3]! / size, y = m.v[i * 3 + 1]! / size, z = m.v[i * 3 + 2]! / size;
    let d = 0, amp = 1, tot = 0;
    for (let o = 0; o < octaves; o++) { d += nz(x, y, z) * amp; tot += amp; amp *= 0.5; x *= 2; y *= 2; z *= 2; }
    d = (d / tot) * strength;
    for (let k = 0; k < 3; k++) v[i * 3 + k] = v[i * 3 + k]! + n[i * 3 + k]! * d;
  }
  return { ...m, v };
}

function simpleDeform(m: Poly, mode: string, axis: number, angleDeg: number, factor: number): Poly {
  const v = m.v.slice();
  const b = bounds(m.v);
  const u = (axis + 1) % 3, w = (axis + 2) % 3;
  const lo = b.min[axis]!, hi = b.max[axis]!;
  const span = hi - lo || 1;
  const ang = (angleDeg * Math.PI) / 180;
  for (let i = 0; i < nVerts(m); i++) {
    const a = m.v[i * 3 + axis]!, x = m.v[i * 3 + u]!, y = m.v[i * 3 + w]!;
    if (mode === 'twist') {
      const th = (ang * (a - lo)) / span - ang / 2;
      v[i * 3 + u] = x * Math.cos(th) - y * Math.sin(th);
      v[i * 3 + w] = x * Math.sin(th) + y * Math.cos(th);
    } else if (mode === 'taper') {
      const s = 1 + factor * ((a - lo) / span);
      v[i * 3 + u] = x * s;
      v[i * 3 + w] = y * s;
    } else if (mode === 'stretch') {
      const s = 1 + factor;
      v[i * 3 + axis] = a * s;
      v[i * 3 + u] = x / Math.sqrt(Math.max(s, 0.01));
      v[i * 3 + w] = y / Math.sqrt(Math.max(s, 0.01));
    } else if (mode === 'bend' && Math.abs(ang) > 1e-6) {
      // bends the `u` extent around the `axis` direction
      const bu = b.max[u]! - b.min[u]! || 1;
      const R = bu / ang;
      const th = (x / bu) * ang;
      v[i * 3 + u] = (R - y) * Math.sin(th);
      v[i * 3 + w] = R - (R - y) * Math.cos(th);
    }
  }
  return { ...m, v };
}

function cast(m: Poly, factor: number): Poly {
  const b = bounds(m.v);
  const c: V3 = mul(add(b.min, b.max), 0.5);
  let r = 0;
  for (let i = 0; i < nVerts(m); i++) r += len(sub(vget(m, i), c));
  r /= Math.max(1, nVerts(m));
  const v = m.v.slice();
  for (let i = 0; i < nVerts(m); i++) {
    const p = vget(m, i);
    const target = add(c, mul(norm(sub(p, c)), r));
    for (let k = 0; k < 3; k++) v[i * 3 + k] = p[k]! + (target[k]! - p[k]!) * factor;
  }
  return { ...m, v };
}

function bevelByAngle(m: Poly, width: number, segments: number, angle: number): Poly {
  const t = topo(m);
  const lim = Math.cos((angle * Math.PI) / 180);
  const edges = new Set<number>();
  for (let e = 0; e < t.edges.length / 2; e++) {
    const fs = edgeFaces(t, e);
    if (fs.length !== 2) continue;
    if (angle <= 0 || dot(faceNormal(m, fs[0]!), faceNormal(m, fs[1]!)) < lim) edges.add(ek(t.edges[e * 2]!, t.edges[e * 2 + 1]!));
  }
  if (!edges.size || width <= 0) return m;
  return bevelEdges(m, edges, width, Math.max(1, Math.round(segments))).mesh;
}

function arrayMesh(m: Poly, md: Modifier): Poly {
  const count = Math.max(1, Math.round(num(md, 'count')));
  const b = bounds(m.v);
  const size: V3 = sub(b.max, b.min);
  const step: V3 = [num(md, 'rx') * size[0] + num(md, 'cx'), num(md, 'ry') * size[1] + num(md, 'cy'), num(md, 'rz') * size[2] + num(md, 'cz')];
  const copies: Poly[] = [];
  for (let i = 0; i < count; i++) {
    const v = m.v.slice();
    for (let k = 0; k < v.length; k += 3) { v[k] = v[k]! + step[0] * i; v[k + 1] = v[k + 1]! + step[1] * i; v[k + 2] = v[k + 2]! + step[2] * i; }
    copies.push({ ...m, v });
  }
  let out = joinMeshes(copies);
  if (bool(md, 'merge')) out = weldVerts(out, 1e-3).mesh;
  return out;
}

// ---------------------------------------------------------------- evaluation

export interface EvalContext {
  /** Evaluated mesh of another object in this object's local space (for Boolean). */
  otherMesh?: (id: string) => Poly | null;
  /** Runs a geometry-worker operation (Decimate, Remesh, Boolean). */
  kernel?: <T>(op: string, args: unknown) => Promise<T>;
  /** Skins the mesh with an armature object (Armature modifier). */
  skin?: (armatureId: string, m: Poly) => Poly;
  /** Deforms the mesh with a lattice object. */
  lattice?: (m: Poly, md: Modifier) => Poly;
  /** Multires levels of the owner (Multires modifier). */
  multires?: (m: Poly, md: Modifier) => Poly;
  /** Runs a Geometry Nodes modifier (a promise only while its boolean kernel loads). */
  geoNodes?: (m: Poly, md: Modifier, last: boolean) => Poly | Promise<Poly>;
}

function shrinkwrap(m: Poly, md: Modifier, ctx: EvalContext): Poly {
  const target = ctx.otherMesh?.(str(md, 'object'));
  if (!target || !nFaces(target)) return m;
  return shrinkwrapMesh(m, target, (str(md, 'mode') || 'nearest') as ShrinkMode, num(md, 'offset'), (str(md, 'axis') || 'normal') as 'normal', md.params.negative !== false, md.params.positive !== false);
}

function applySync(m: Poly, md: Modifier): Poly {
  switch (md.type) {
    case 'subsurf': {
      let out = m;
      const lv = Math.max(0, Math.min(5, Math.round(num(md, 'levels'))));
      for (let i = 0; i < lv; i++) out = catmullClark(out, bool(md, 'simple'));
      return out;
    }
    case 'mirror': {
      let out = m;
      ['x', 'y', 'z'].forEach((k, axis) => {
        if (!bool(md, k)) return;
        if (bool(md, 'bisect')) out = bisect(out, axis, true);
        out = mirrorMesh(out, axis, num(md, 'merge'));
      });
      return out;
    }
    case 'array': return arrayMesh(m, md);
    case 'solidify': return solidify(m, num(md, 'thickness'), num(md, 'offset'), bool(md, 'rim'));
    case 'bevel': return bevelByAngle(m, num(md, 'width'), num(md, 'segments'), num(md, 'angle'));
    case 'smooth': {
      const all = new Set(Array.from({ length: nVerts(m) }, (_, i) => i));
      return smoothVerts(m, all, num(md, 'factor'), Math.round(num(md, 'repeat'))).mesh;
    }
    case 'displace': return displace(m, num(md, 'strength'), Math.max(0.01, num(md, 'size')), Math.max(1, Math.round(num(md, 'octaves'))), num(md, 'seed'));
    case 'deform': return simpleDeform(m, str(md, 'mode'), AX[str(md, 'axis')] ?? 2, num(md, 'angle'), num(md, 'factor'));
    case 'cast': return cast(m, num(md, 'factor'));
    case 'triangulate': return triangulateFaces(m, new Set(Array.from({ length: nFaces(m) }, (_, i) => i))).mesh;
    case 'weld': return weldVerts(m, Math.max(1e-7, num(md, 'distance'))).mesh;
    case 'wireframe': return wireframe(m, num(md, 'thickness'), Math.max(3, Math.round(num(md, 'sides'))));
    case 'screw': return screw(m, num(md, 'angle'), num(md, 'height'), num(md, 'steps'), AX[str(md, 'axis')] ?? 2);
    default: return m;
  }
}

const allFaces = (m: Poly) => new Set(Array.from({ length: nFaces(m) }, (_, i) => i));

async function applyAsync(m: Poly, md: Modifier, ctx: EvalContext): Promise<Poly> {
  if (!ctx.kernel || !nFaces(m)) return m;
  const mesh = () => {
    const positions = toSoup(m);
    return { positions, faceColors: new Uint16Array(positions.length / 9) };
  };
  if (md.type === 'decimate') {
    if (str(md, 'mode') === 'planar') return planarDecimate(m, num(md, 'angle'));
    const r = await ctx.kernel<{ mesh: { positions: Float32Array } }>('simplify', { mesh: mesh(), ratio: Math.max(0.01, Math.min(1, num(md, 'ratio'))) });
    const out = fromSoup(r.mesh.positions);
    return bool(md, 'quads') ? trisToQuads(out, allFaces(out), 30).mesh : out;
  }
  if (md.type === 'remesh') {
    const r = await ctx.kernel<{ mesh: { positions: Float32Array } }>('remesh', { mesh: mesh(), resolution: Math.max(0.05, num(md, 'voxel')), paletteSize: 1 });
    const out = fromSoup(r.mesh.positions);
    return bool(md, 'quads') ? trisToQuads(out, allFaces(out), 25).mesh : out;
  }
  if (md.type === 'boolean') {
    const other = ctx.otherMesh?.(str(md, 'object'));
    if (!other || !nFaces(other)) return m;
    const op = str(md, 'op') === 'union' ? 'union' : str(md, 'op') === 'intersect' ? 'intersect' : 'subtract';
    const p2 = toSoup(other);
    try {
      const r = await ctx.kernel<{ mesh: { positions: Float32Array } }>('boolean', { meshes: [mesh(), { positions: p2, faceColors: new Uint16Array(p2.length / 9) }], op, paletteSize: 1 });
      return trisToQuads(fromSoup(r.mesh.positions), allFaces(fromSoup(r.mesh.positions)), 1).mesh;
    } catch (e) {
      if (op === 'intersect') return makePoly([], []);
      throw e;
    }
  }
  return m;
}

/** Runs the stack. Returns synchronously when no asynchronous modifier is visible. */
export function evaluate(base: Poly, mods: Modifier[], ctx: EvalContext = {}): Poly | Promise<Poly> {
  let m = base;
  for (let i = 0; i < mods.length; i++) {
    const md = mods[i]!;
    if (!md.show) continue;
    if (MODIFIERS[md.type].async) {
      const rest = mods.slice(i + 1);
      return applyAsync(m, md, ctx).then((r) => evaluate(r, rest, ctx));
    }
    if (md.type === 'geonodes') {
      const r = ctx.geoNodes ? ctx.geoNodes(m, md, mods.slice(i + 1).every((x) => !x.show)) : m;
      if (r instanceof Promise) { const rest = mods.slice(i + 1); return r.then((x) => evaluate(x, rest, ctx)); }
      m = r;
      continue;
    }
    m = md.type === 'armature' ? (ctx.skin ? ctx.skin(String(md.params.object ?? ''), m) : m)
      : md.type === 'multires' ? (ctx.multires ? ctx.multires(m, md) : m)
      : md.type === 'shrinkwrap' ? shrinkwrap(m, md, ctx)
      : md.type === 'lattice' ? (ctx.lattice ? ctx.lattice(m, md) : m)
      : md.type === 'surface' ? surfaceModifier(m, md.params)
      : applySync(m, md);
  }
  return m;
}

export const hasAsync = (mods: Modifier[]) => mods.some((m) => m.show && MODIFIERS[m.type].async);

/** Area-weighted centre and statistics for the info bar. */
export function meshStats(m: Poly) {
  const { tris } = triangulate(m);
  const t = topo(m);
  return { verts: nVerts(m), edges: t.edges.length / 2, faces: nFaces(m), tris: tris.length / 3 };
}


