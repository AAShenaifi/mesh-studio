// Volume-lite for Geometry Nodes: density grids made from meshes / points / fields, meshed back with
// surface nets (watertight quads), and points scattered inside them.
import { BufferGeometry, Float32BufferAttribute, Matrix4, Ray, Vector3, DoubleSide, Mesh, MeshBasicMaterial } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { makeMesh, type GMesh, type GPoints, type GVolume } from './geometry';
import { rng } from './fields';

type V3 = [number, number, number];

/** Triangle soup BVH of a mesh (fan triangulation). */
export function meshBVH(m: GMesh): { bvh: MeshBVH; geo: BufferGeometry } | null {
  const idx: number[] = [];
  for (let f = 0; f + 1 < m.fo.length; f++) {
    const s = m.fo[f]!, e = m.fo[f + 1]!;
    for (let k = s + 1; k + 1 < e; k++) idx.push(m.fv[s]!, m.fv[k]!, m.fv[k + 1]!);
  }
  if (!idx.length) return null;
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(m.pos, 3));
  geo.setIndex(idx);
  return { bvh: new MeshBVH(geo), geo };
}

const MAX_CELLS = 2_500_000;

/** Grid frame for a box (min … max) with `voxel` size and `pad` empty voxels around. */
function frame(min: V3, max: V3, voxel: number, pad = 2) {
  let v = Math.max(1e-4, voxel);
  const dims = () => [0, 1, 2].map((a) => Math.max(1, Math.ceil((max[a]! - min[a]!) / v)) + 1 + pad * 2) as V3;
  let d = dims();
  while (d[0] * d[1] * d[2] > MAX_CELLS) { v *= 1.25; d = dims(); }
  const origin: V3 = [min[0] - pad * v, min[1] - pad * v, min[2] - pad * v];
  const xf = new Matrix4().makeScale(v, v, v).setPosition(origin[0], origin[1], origin[2]);
  return { nx: d[0], ny: d[1], nz: d[2], voxel: v, origin, xf: Float32Array.from(xf.elements) };
}

function boundsOf(pos: Float32Array): { min: V3; max: V3 } {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a]!, pos[i + a]!); max[a] = Math.max(max[a]!, pos[i + a]!); }
  return { min, max };
}

/**
 * Mesh to Volume: density inside the (closed) mesh, falling off over one voxel at the surface
 * (value 0.5·density exactly on the surface). `band` > 0 keeps only a shell of that width (mm).
 */
export function meshToVolume(m: GMesh, voxel: number, density: number, band = 0): GVolume | null {
  const b = meshBVH(m);
  if (!b) return null;
  const { min, max } = boundsOf(m.pos);
  const F = frame(min, max, voxel);
  const { nx, ny, nz, voxel: v, origin } = F;
  const grid = new Float32Array(nx * ny * nz);
  // inside test: one ray per (j, k) row along +X, parity of the crossings
  const mesh = new Mesh(b.geo, new MeshBasicMaterial({ side: DoubleSide }));
  (b.geo as unknown as { boundsTree: MeshBVH }).boundsTree = b.bvh;
  const ray = new Ray();
  const P = new Vector3();
  const target = { point: new Vector3(), distance: 0, faceIndex: 0 };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
    const y = origin[1] + j * v + v * 1e-3, z = origin[2] + k * v + v * 7e-4;
    ray.origin.set(origin[0] - v, y, z);
    ray.direction.set(1, 0, 0);
    const hits = b.bvh.raycast(ray, DoubleSide).map((h) => h.point.x).sort((p, q) => p - q);
    let h = 0;
    for (let i = 0; i < nx; i++) {
      const x = origin[0] + i * v;
      while (h < hits.length && hits[h]! < x) h++;
      const inside = h % 2 === 1;
      P.set(x, origin[1] + j * v, origin[2] + k * v);
      const near = b.bvh.closestPointToPoint(P, target, 0, v * (band > 0 ? Math.max(1.5, band / v + 1) : 1.5));
      let val: number;
      if (near) {
        const sd = inside ? -target.distance : target.distance;
        val = Math.max(0, Math.min(1, 0.5 - sd / v));
        if (band > 0 && inside && target.distance > band) val = 0;
      } else val = inside && band <= 0 ? 1 : 0;
      grid[(k * ny + j) * nx + i] = val * density;
    }
  }
  void mesh;
  b.geo.dispose();
  return { kind: 'volume', grid, nx, ny, nz, xf: F.xf };
}

/** Points to Volume: spheres of `radius` around the points. */
export function pointsToVolume(pos: Float32Array, radii: Float32Array, voxel: number, density: number): GVolume | null {
  if (!pos.length) return null;
  let rmax = 0;
  for (const r of radii) rmax = Math.max(rmax, r);
  const { min, max } = boundsOf(pos);
  const F = frame([min[0] - rmax, min[1] - rmax, min[2] - rmax], [max[0] + rmax, max[1] + rmax, max[2] + rmax], voxel);
  const { nx, ny, nz, voxel: v, origin } = F;
  const grid = new Float32Array(nx * ny * nz);
  for (let p = 0; p < pos.length / 3; p++) {
    const r = radii[p] ?? radii[0] ?? 1;
    const cx = pos[p * 3]!, cy = pos[p * 3 + 1]!, cz = pos[p * 3 + 2]!;
    const lo = [cx - r - v, cy - r - v, cz - r - v].map((q, a) => Math.max(0, Math.floor((q - origin[a]!) / v)));
    const hi = [cx + r + v, cy + r + v, cz + r + v].map((q, a) => Math.min([nx, ny, nz][a]! - 1, Math.ceil((q - origin[a]!) / v)));
    for (let k = lo[2]!; k <= hi[2]!; k++) for (let j = lo[1]!; j <= hi[1]!; j++) for (let i = lo[0]!; i <= hi[0]!; i++) {
      const d = Math.hypot(origin[0] + i * v - cx, origin[1] + j * v - cy, origin[2] + k * v - cz);
      const val = Math.max(0, Math.min(1, 0.5 - (d - r) / v)) * density;
      const o = (k * ny + j) * nx + i;
      if (val > grid[o]!) grid[o] = val;
    }
  }
  return { kind: 'volume', grid, nx, ny, nz, xf: F.xf };
}

/** A grid over a box whose voxels get values from `fill(x, y, z)` (object space). */
export function volumeCube(min: V3, max: V3, res: V3, fill: (pts: Float32Array) => Float32Array): GVolume {
  const nx = Math.max(2, Math.round(res[0])), ny = Math.max(2, Math.round(res[1])), nz = Math.max(2, Math.round(res[2]));
  const sx = (max[0] - min[0]) / (nx - 1), sy = (max[1] - min[1]) / (ny - 1), sz = (max[2] - min[2]) / (nz - 1);
  const pts = new Float32Array(nx * ny * nz * 3);
  let o = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { pts[o++] = min[0] + i * sx; pts[o++] = min[1] + j * sy; pts[o++] = min[2] + k * sz; }
  const grid = fill(pts);
  const xf = new Matrix4().makeScale(sx || 1, sy || 1, sz || 1).setPosition(min[0], min[1], min[2]);
  return { kind: 'volume', grid: grid.slice(0, nx * ny * nz), nx, ny, nz, xf: Float32Array.from(xf.elements) };
}

/** Voxel centres in object space (for field evaluation on a volume). */
export function voxelPositions(vol: GVolume): Float32Array {
  const e = vol.xf;
  const out = new Float32Array(vol.nx * vol.ny * vol.nz * 3);
  let o = 0;
  for (let k = 0; k < vol.nz; k++) for (let j = 0; j < vol.ny; j++) for (let i = 0; i < vol.nx; i++) {
    out[o++] = e[0]! * i + e[4]! * j + e[8]! * k + e[12]!;
    out[o++] = e[1]! * i + e[5]! * j + e[9]! * k + e[13]!;
    out[o++] = e[2]! * i + e[6]! * j + e[10]! * k + e[14]!;
  }
  return out;
}

/**
 * Volume to Mesh with surface nets: one vertex per cell crossing the iso value, one quad per grid
 * edge with a sign change. Cells outside the grid count as empty, so the result is closed.
 */
export function volumeToMesh(vol: GVolume, threshold: number, smooth = 0): GMesh {
  const { nx, ny, nz, grid } = vol;
  // pad the grid by one empty layer so the surface closes at the borders
  const px = nx + 2, py = ny + 2, pz = nz + 2;
  const g = new Float32Array(px * py * pz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) g[((k + 1) * py + (j + 1)) * px + (i + 1)] = grid[(k * ny + j) * nx + i]!;
  const at = (i: number, j: number, k: number) => g[(k * py + j) * px + i]!;
  const cellIdx = new Int32Array((px - 1) * (py - 1) * (pz - 1)).fill(-1);
  const cid = (i: number, j: number, k: number) => (k * (py - 1) + j) * (px - 1) + i;
  const verts: number[] = [];
  const EDGES: Array<[number, number]> = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const corner = new Float32Array(8);
  const cp = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]] as const;
  for (let k = 0; k < pz - 1; k++) for (let j = 0; j < py - 1; j++) for (let i = 0; i < px - 1; i++) {
    let mask = 0;
    for (let c = 0; c < 8; c++) { const v = at(i + cp[c]![0], j + cp[c]![1], k + cp[c]![2]); corner[c] = v; if (v > threshold) mask |= 1 << c; }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of EDGES) {
      const ia = corner[a]! > threshold, ib = corner[b]! > threshold;
      if (ia === ib) continue;
      const t = (threshold - corner[a]!) / (corner[b]! - corner[a]!);
      sx += cp[a]![0] + (cp[b]![0] - cp[a]![0]) * t;
      sy += cp[a]![1] + (cp[b]![1] - cp[a]![1]) * t;
      sz += cp[a]![2] + (cp[b]![2] - cp[a]![2]) * t;
      n++;
    }
    cellIdx[cid(i, j, k)] = verts.length / 3;
    // padded index space → grid index space (−1)
    verts.push(i + sx / n - 1, j + sy / n - 1, k + sz / n - 1);
  }
  const faces: number[][] = [];
  // edges along X between (i,j,k) and (i+1,j,k): shared by cells (i, j-1..j, k-1..k)
  for (let k = 1; k < pz - 1; k++) for (let j = 1; j < py - 1; j++) for (let i = 0; i < px - 1; i++) {
    const a = at(i, j, k) > threshold, b = at(i + 1, j, k) > threshold;
    if (a === b) continue;
    const q = [cid(i, j - 1, k - 1), cid(i, j, k - 1), cid(i, j, k), cid(i, j - 1, k)].map((c) => cellIdx[c]!);
    if (q.some((x) => x < 0)) continue;
    faces.push(a ? q : [...q].reverse());
  }
  for (let k = 1; k < pz - 1; k++) for (let j = 0; j < py - 1; j++) for (let i = 1; i < px - 1; i++) {
    const a = at(i, j, k) > threshold, b = at(i, j + 1, k) > threshold;
    if (a === b) continue;
    const q = [cid(i - 1, j, k - 1), cid(i - 1, j, k), cid(i, j, k), cid(i, j, k - 1)].map((c) => cellIdx[c]!);
    if (q.some((x) => x < 0)) continue;
    faces.push(a ? q : [...q].reverse());
  }
  for (let k = 0; k < pz - 1; k++) for (let j = 1; j < py - 1; j++) for (let i = 1; i < px - 1; i++) {
    const a = at(i, j, k) > threshold, b = at(i, j, k + 1) > threshold;
    if (a === b) continue;
    const q = [cid(i - 1, j - 1, k), cid(i, j - 1, k), cid(i, j, k), cid(i - 1, j, k)].map((c) => cellIdx[c]!);
    if (q.some((x) => x < 0)) continue;
    faces.push(a ? q : [...q].reverse());
  }
  // optional Laplacian smoothing of the net
  let p = Float32Array.from(verts);
  if (smooth > 0 && faces.length) {
    const nb: number[][] = Array.from({ length: p.length / 3 }, () => []);
    for (const f of faces) for (let c = 0; c < 4; c++) { const x = f[c]!, y = f[(c + 1) % 4]!; nb[x]!.push(y); nb[y]!.push(x); }
    for (let it = 0; it < smooth; it++) {
      const q = p.slice();
      for (let v = 0; v < nb.length; v++) {
        const ns = nb[v]!;
        if (!ns.length) continue;
        let x = 0, y = 0, z = 0;
        for (const o of ns) { x += p[o * 3]!; y += p[o * 3 + 1]!; z += p[o * 3 + 2]!; }
        q[v * 3] = p[v * 3]! * 0.5 + (x / ns.length) * 0.5; q[v * 3 + 1] = p[v * 3 + 1]! * 0.5 + (y / ns.length) * 0.5; q[v * 3 + 2] = p[v * 3 + 2]! * 0.5 + (z / ns.length) * 0.5;
      }
      p = q;
    }
  }
  const e = vol.xf;
  const out = new Float32Array(p.length);
  for (let v = 0; v < p.length; v += 3) {
    const i = p[v]!, j = p[v + 1]!, k = p[v + 2]!;
    out[v] = e[0]! * i + e[4]! * j + e[8]! * k + e[12]!;
    out[v + 1] = e[1]! * i + e[5]! * j + e[9]! * k + e[13]!;
    out[v + 2] = e[2]! * i + e[6]! * j + e[10]! * k + e[14]!;
  }
  // negative determinant flips the winding
  if (new Matrix4().fromArray(e).determinant() < 0) for (const f of faces) f.reverse();
  return makeMesh(out, faces);
}

/** Random points inside a volume: `density` points per mm³ where the grid exceeds the threshold. */
export function distributeInVolume(vol: GVolume, density: number, seed: number, threshold: number, mode: 'random' | 'grid', spacing: V3): GPoints {
  const e = vol.xf;
  const M = new Matrix4().fromArray(e);
  const voxVol = Math.abs(M.determinant());
  const pts: number[] = [];
  const r = rng(seed * 7919 + 13);
  const push = (i: number, j: number, k: number) => {
    pts.push(e[0]! * i + e[4]! * j + e[8]! * k + e[12]!, e[1]! * i + e[5]! * j + e[9]! * k + e[13]!, e[2]! * i + e[6]! * j + e[10]! * k + e[14]!);
  };
  const val = (i: number, j: number, k: number) => {
    const a = Math.round(i), b = Math.round(j), c = Math.round(k);
    if (a < 0 || b < 0 || c < 0 || a >= vol.nx || b >= vol.ny || c >= vol.nz) return 0;
    return vol.grid[(c * vol.ny + b) * vol.nx + a]!;
  };
  if (mode === 'grid') {
    const inv = M.clone().invert();
    const lo = new Vector3(0, 0, 0).applyMatrix4(M), hi = new Vector3(vol.nx - 1, vol.ny - 1, vol.nz - 1).applyMatrix4(M);
    const mn = lo.clone().min(hi), mx = lo.clone().max(hi);
    const st = spacing.map((s) => Math.max(1e-3, s)) as V3;
    const P = new Vector3();
    for (let z = mn.z; z <= mx.z; z += st[2]) for (let y = mn.y; y <= mx.y; y += st[1]) for (let x = mn.x; x <= mx.x; x += st[0]) {
      P.set(x, y, z).applyMatrix4(inv);
      if (val(P.x, P.y, P.z) > threshold) pts.push(x, y, z);
      if (pts.length > 3_000_000) break;
    }
  } else {
    for (let k = 0; k < vol.nz; k++) for (let j = 0; j < vol.ny; j++) for (let i = 0; i < vol.nx; i++) {
      const v = vol.grid[(k * vol.ny + j) * vol.nx + i]!;
      if (v <= threshold) continue;
      const expect = density * voxVol;
      let n = Math.floor(expect);
      if (r() < expect - n) n++;
      for (let q = 0; q < n; q++) push(i + r() - 0.5, j + r() - 0.5, k + r() - 0.5);
      if (pts.length > 3_000_000) break;
    }
  }
  return { kind: 'points', pos: Float32Array.from(pts), attrs: new Map() };
}

/** Grid statistics (spreadsheet): voxel count above zero and the bounds. */
export function volumeInfo(vol: GVolume) {
  let active = 0, sum = 0;
  for (const v of vol.grid) if (v > 0) { active++; sum += v; }
  return { dims: [vol.nx, vol.ny, vol.nz] as V3, active, mean: active ? sum / active : 0 };
}
