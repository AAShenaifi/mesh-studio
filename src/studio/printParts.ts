// Disconnected parts of a mesh (islands sharing no vertices), for the Print Check panel. Uses the
// editor's own connectivity (topo / shared Poly vertices, like selectLinked), so the parts match what
// "Select linked" treats as one piece. The island with the largest world-space surface area is the
// main body; the rest are "separate parts" (floating islands, stray geometry, multi-part objects).
// Pure (no store / worker), so the panel and engine tests share it.
import { ek, ekA, ekB, faceOf, nFaces, nVerts, topo, toSoup, triangulate, vertFaces, type Poly } from './mesh/poly';
import type { ShapeKeyData } from './rigTypes';

interface Islands {
  /** Island id per face. */
  comp: Int32Array;
  count: number;
  /** Index of the main (largest) island. */
  main: number;
  /** Lowest world Z of each island, and of the whole mesh (the floor) and its top. */
  minZ: Float64Array;
  floor: number;
  top: number;
  /** World-space triangle soup of the whole mesh and the source face of each triangle. */
  soup: Float32Array;
  triFace: Uint32Array;
}

function islands(mesh: Poly, matrix: ArrayLike<number> | undefined): Islands {
  const nf = nFaces(mesh);
  const comp = new Int32Array(nf).fill(-1);
  const t = topo(mesh);
  const faceCount: number[] = [];
  let count = 0;
  for (let f0 = 0; f0 < nf; f0++) {
    if (comp[f0] !== -1) continue;
    const id = count++;
    let n = 0;
    const stack = [f0];
    comp[f0] = id;
    while (stack.length) {
      const f = stack.pop()!;
      n++;
      for (const v of faceOf(mesh, f)) for (const g of vertFaces(t, v)) if (comp[g] === -1) { comp[g] = id; stack.push(g); }
    }
    faceCount.push(n);
  }
  const soup = toSoup(mesh, matrix);
  const { triFace } = triangulate(mesh);
  // Largest by world-space surface area; on a tie the island resting lowest, then more faces.
  const area = new Float64Array(count);
  const minZ = new Float64Array(count).fill(Infinity);
  let floor = Infinity, top = -Infinity;
  for (let tri = 0; tri < triFace.length; tri++) {
    const o = tri * 9;
    const c = comp[triFace[tri]!]!;
    for (let k = 2; k < 9; k += 3) {
      const z = soup[o + k]!;
      if (z < minZ[c]!) minZ[c] = z;
      if (z < floor) floor = z;
      if (z > top) top = z;
    }
    const ux = soup[o + 3]! - soup[o]!, uy = soup[o + 4]! - soup[o + 1]!, uz = soup[o + 5]! - soup[o + 2]!;
    const vx = soup[o + 6]! - soup[o]!, vy = soup[o + 7]! - soup[o + 1]!, vz = soup[o + 8]! - soup[o + 2]!;
    area[c]! += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  let main = 0;
  for (let i = 1; i < count; i++) {
    const da = area[i]! - area[main]!, tie = Math.abs(da) <= 1e-6 * Math.max(1, area[main]!);
    if (tie) {
      const dz = minZ[i]! - minZ[main]!;
      if (dz < -1e-6 || (Math.abs(dz) <= 1e-6 && faceCount[i]! > faceCount[main]!)) main = i;
    } else if (da > 0) main = i;
  }
  return { comp, count, main, minZ, floor, top, soup, triFace };
}

export interface SeparateParts {
  /** World-space soup (9 floats/tri) of the faces not in the main island, for the overlay. */
  positions: Float32Array;
  /** Number of islands beyond the main body (0 when the mesh is a single connected piece). */
  count: number;
}

/** Faces of every island except the main one, baked to world space by `matrix`. */
export function separateParts(mesh: Poly, matrix: ArrayLike<number> | undefined): SeparateParts {
  if (nFaces(mesh) === 0) return { positions: new Float32Array(0), count: 0 };
  const { comp, count, main, soup, triFace } = islands(mesh, matrix);
  if (count <= 1) return { positions: new Float32Array(0), count: 0 };
  const keep: number[] = [];
  for (let tri = 0; tri < triFace.length; tri++) if (comp[triFace[tri]!] !== main) keep.push(tri);
  const positions = new Float32Array(keep.length * 9);
  keep.forEach((tri, i) => positions.set(soup.subarray(tri * 9, tri * 9 + 9), i * 9));
  return { positions, count: count - 1 };
}

/** The per-vertex / per-face data of an object that must follow a topology change. */
export interface MeshData {
  mesh: Poly;
  groups?: Record<string, Float32Array>;
  shapeKeys?: ShapeKeyData;
  faceSets?: Int32Array;
}

/**
 * Which islands to drop: 'others' keeps only the main island; 'floating' drops every island whose
 * lowest world point sits above the model's floor by more than 2 % of its height (the rule the Print
 * Check's "Floating parts" issue uses). The island on the floor is never above it, so something stays.
 */
export type RemoveMode = 'others' | 'floating';

/** Indices of the islands `mode` would remove. */
function islandsToRemove(mode: RemoveMode, isl: Islands): Set<number> {
  const out = new Set<number>();
  if (isl.count <= 1) return out;
  if (mode === 'others') {
    for (let i = 0; i < isl.count; i++) if (i !== isl.main) out.add(i);
    return out;
  }
  const span = Math.max(1e-4, isl.top - isl.floor);
  for (let i = 0; i < isl.count; i++) if (isl.minZ[i]! - isl.floor > span * 0.02) out.add(i);
  return out;
}

/** Island counts of the mesh the Print fixes act on: islands beyond the main one, and floating ones. */
export function partCounts(mesh: Poly, matrix: ArrayLike<number> | undefined): { separate: number; floating: number } {
  if (nFaces(mesh) === 0) return { separate: 0, floating: 0 };
  const isl = islands(mesh, matrix);
  return { separate: Math.max(0, isl.count - 1), floating: islandsToRemove('floating', isl).size };
}

export interface RemoveResult {
  /** The object patch to commit (mesh plus remapped per-vertex / per-face data). */
  patch: MeshData & { multires?: undefined };
  /** Islands removed. */
  removed: number;
}

/**
 * Removes whole islands and rebuilds the mesh with consistent indices: vertices keep their original
 * order (loose vertices that belong to no face are kept), faces keep order, materials, per-corner UVs
 * and seams follow, and vertex groups, shape keys and face sets are remapped. Returns null when
 * nothing would be removed. Multires levels are cleared, since they depend on the old topology.
 */
export function removeParts(data: MeshData, matrix: ArrayLike<number> | undefined, mode: RemoveMode): RemoveResult | null {
  const m = data.mesh;
  const nf = nFaces(m);
  if (nf === 0) return null;
  const isl = islands(m, matrix);
  const drop = islandsToRemove(mode, isl);
  if (!drop.size) return null;

  const keepFace = new Uint8Array(nf);
  for (let f = 0; f < nf; f++) keepFace[f] = drop.has(isl.comp[f]!) ? 0 : 1;
  const nv = nVerts(m);
  // A vertex survives unless every face using it is dropped (loose vertices are kept).
  const used = new Uint8Array(nv), kept = new Uint8Array(nv);
  for (let f = 0; f < nf; f++) for (const v of faceOf(m, f)) { used[v] = 1; if (keepFace[f]) kept[v] = 1; }
  const vmap = new Int32Array(nv).fill(-1);
  let n = 0;
  for (let i = 0; i < nv; i++) if (kept[i] || !used[i]) vmap[i] = n++;

  const v = new Float32Array(n * 3);
  for (let i = 0; i < nv; i++) {
    const j = vmap[i]!;
    if (j >= 0) { v[j * 3] = m.v[i * 3]!; v[j * 3 + 1] = m.v[i * 3 + 1]!; v[j * 3 + 2] = m.v[i * 3 + 2]!; }
  }
  const fv: number[] = [], fo: number[] = [0], fm: number[] = [], uv: number[] = [], faceSets: number[] = [];
  for (let f = 0; f < nf; f++) {
    if (!keepFace[f]) continue;
    for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) {
      fv.push(vmap[m.fv[c]!]!);
      if (m.uv) uv.push(m.uv[c * 2]!, m.uv[c * 2 + 1]!);
    }
    fo.push(fv.length);
    fm.push(m.fm?.[f] ?? 0);
    if (data.faceSets) faceSets.push(data.faceSets[f] ?? 0);
  }
  const mesh: Poly = { v, fv: Uint32Array.from(fv), fo: Uint32Array.from(fo) };
  if (m.fm) mesh.fm = Uint16Array.from(fm);
  if (m.uv) mesh.uv = Float32Array.from(uv);
  if (m.seams) {
    mesh.seams = m.seams
      .filter((k) => vmap[ekA(k)]! >= 0 && vmap[ekB(k)]! >= 0)
      .map((k) => ek(vmap[ekA(k)]!, vmap[ekB(k)]!));
  }

  const perVertex = (src: Float32Array, stride: number) => {
    const out = new Float32Array(n * stride);
    for (let i = 0; i < nv; i++) {
      const j = vmap[i]!;
      if (j >= 0) for (let k = 0; k < stride; k++) out[j * stride + k] = src[i * stride + k]!;
    }
    return out;
  };
  const patch: RemoveResult['patch'] = { mesh, multires: undefined };
  if (data.groups) patch.groups = Object.fromEntries(Object.entries(data.groups).map(([name, w]) => [name, perVertex(w, 1)]));
  if (data.shapeKeys) {
    const sk = data.shapeKeys;
    patch.shapeKeys = {
      ...sk,
      keys: sk.keys.map((k) => ({ ...k, data: perVertex(k.data, 3) })),
      ...(sk.editing ? { editing: { ...sk.editing, basis: perVertex(sk.editing.basis, 3), before: perVertex(sk.editing.before, 3) } } : {}),
    };
  }
  if (data.faceSets) patch.faceSets = Int32Array.from(faceSets);
  return { patch, removed: drop.size };
}
