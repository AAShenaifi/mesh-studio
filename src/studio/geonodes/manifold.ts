// manifold-3d on the main thread for the Mesh Boolean and Convex Hull nodes. Once the Wasm module
// is loaded every operation is synchronous, so node trees stay synchronous too; before that the
// evaluator throws NeedWasm and the modifier retries when the module is ready.
import type { ManifoldToplevel } from 'manifold-3d';
import { create } from 'zustand';
import { makeMesh, nFacesG, type GMesh } from './geometry';
import { triangulateFace, type Poly } from '../mesh/poly';

export class NeedWasm extends Error {
  constructor() { super('Loading the boolean kernel…'); }
}

let mod: ManifoldToplevel | null = null;
let loading: Promise<ManifoldToplevel> | null = null;

/** Bumped when the Wasm module becomes ready (evaluations depending on it re-run). */
export const useGeoKernel = create<{ ready: number }>(() => ({ ready: 0 }));

export function loadManifold(): Promise<ManifoldToplevel> {
  loading ??= (async () => {
    const [{ default: Module }, { default: wasmUrl }] = await Promise.all([import('manifold-3d'), import('manifold-3d/manifold.wasm?url')]);
    const m = await Module({ locateFile: () => wasmUrl });
    m.setup();
    mod = m;
    useGeoKernel.setState((s) => ({ ready: s.ready + 1 }));
    return m;
  })();
  return loading;
}

export function manifoldNow(): ManifoldToplevel {
  if (mod) return mod;
  void loadManifold();
  throw new NeedWasm();
}

/** Triangles of a mesh (welded positions + indices) and a per-triangle id (material index). */
function tris(m: GMesh): { verts: Float32Array; idx: Uint32Array; ids: Uint32Array } {
  const p: Poly = { v: m.pos, fv: m.fv, fo: m.fo };
  const out: number[] = [];
  const ids: number[] = [];
  const mi = m.attrs.get('material_index');
  for (let f = 0; f < nFacesG(m); f++) {
    const before = out.length;
    triangulateFace(p, f, out);
    const id = mi && mi.domain === 'face' ? Math.max(0, Math.round(mi.data[f]!)) : 0;
    for (let k = before; k < out.length; k += 3) ids.push(id);
  }
  return { verts: m.pos, idx: Uint32Array.from(out), ids: Uint32Array.from(ids) };
}

type Man = InstanceType<ManifoldToplevel['Manifold']>;

function toMan(M: ManifoldToplevel, m: GMesh, idBase: number): Man {
  const t = tris(m);
  const mesh = new M.Mesh({ numProp: 3, vertProperties: Float32Array.from(t.verts), triVerts: t.idx, faceID: Uint32Array.from(t.ids, (x) => x + idBase) });
  mesh.merge();
  const r = new M.Manifold(mesh);
  if (r.status() !== 'NoError') {
    r.delete();
    throw new Error('Mesh Boolean needs closed (watertight) meshes.');
  }
  return r;
}

function fromMan(r: Man, idBase: number): GMesh {
  const g = r.getMesh();
  const faces: number[][] = [];
  const mat = new Float32Array(g.numTri);
  for (let t = 0; t < g.numTri; t++) {
    faces.push([g.triVerts[t * 3]!, g.triVerts[t * 3 + 1]!, g.triVerts[t * 3 + 2]!]);
    mat[t] = Math.max(0, (g.faceID?.[t] ?? 0) % idBase);
  }
  const pos = new Float32Array(g.numVert * 3);
  for (let v = 0; v < g.numVert; v++) for (let k = 0; k < 3; k++) pos[v * 3 + k] = g.vertProperties[v * g.numProp + k]!;
  const out = makeMesh(pos, faces);
  if (mat.some((x) => x)) out.attrs.set('material_index', { domain: 'face', type: 'int', data: mat });
  return out;
}

const ID_BASE = 1 << 16;

/** Exact mesh boolean (manifold-3d). Difference subtracts every mesh of `b` from `a`. */
export function meshBoolean(op: 'union' | 'difference' | 'intersect', a: GMesh | undefined, b: GMesh[]): GMesh | undefined {
  const M = manifoldNow();
  const owned: Man[] = [];
  try {
    const list = op === 'difference' ? b : [...(a ? [a] : []), ...b];
    const ms = list.filter((m) => nFacesG(m)).map((m) => { const x = toMan(M, m, 0); owned.push(x); return x; });
    let res: Man;
    if (op === 'difference') {
      if (!a || !nFacesG(a)) return undefined;
      res = toMan(M, a, 0);
      owned.push(res);
      for (const x of ms) { res = res.subtract(x); owned.push(res); }
    } else {
      if (!ms.length) return undefined;
      res = ms[0]!;
      for (const x of ms.slice(1)) { res = op === 'union' ? res.add(x) : res.intersect(x); owned.push(res); }
    }
    return fromMan(res, ID_BASE);
  } finally {
    for (const x of owned) x.delete();
  }
}

export function convexHull(points: Float32Array): GMesh | undefined {
  if (points.length < 12) return undefined;
  const M = manifoldNow();
  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i < points.length; i += 3) pts.push([points[i]!, points[i + 1]!, points[i + 2]!]);
  const h = M.Manifold.hull(pts);
  try {
    if (h.isEmpty()) return undefined;
    return fromMan(h, ID_BASE);
  } finally {
    h.delete();
  }
}

/** Signed volume of a closed mesh (for tests and the spreadsheet footer). */
export function meshVolume(m: GMesh): number {
  const t = tris(m);
  let v = 0;
  for (let i = 0; i < t.idx.length; i += 3) {
    const a = t.idx[i]! * 3, b = t.idx[i + 1]! * 3, c = t.idx[i + 2]! * 3;
    const P = t.verts;
    v += (P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) - P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) + P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!)) / 6;
  }
  return v;
}
