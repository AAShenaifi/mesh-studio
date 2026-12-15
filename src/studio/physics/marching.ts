// Marching cubes over a particle density field ("mesh from particles" for fluids / particle systems).
import { edgeTable, triTable } from 'three/addons/objects/MarchingCubes.js';
import { makePoly, type Poly } from '../mesh/poly';

// cube corners (Bourke's numbering) and the corners of each of the 12 edges
const CORNER = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] as const;
const EDGE = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]] as const;

/**
 * Surface around particles: each particle adds a smooth bump of radius `radius`; the surface is the
 * `iso` level (relative to the field inside a packed lattice of the given spacing).
 */
export function particleSurface(pos: ArrayLike<number>, n: number, spacing: number, cell: number, radius = spacing * 2, isoFrac = 0.45): Poly {
  if (!n) return makePoly([], []);
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, pos[i * 3]!); y0 = Math.min(y0, pos[i * 3 + 1]!); z0 = Math.min(z0, pos[i * 3 + 2]!);
    x1 = Math.max(x1, pos[i * 3]!); y1 = Math.max(y1, pos[i * 3 + 1]!); z1 = Math.max(z1, pos[i * 3 + 2]!);
  }
  const pad = radius + cell;
  x0 -= pad; y0 -= pad; z0 -= pad; x1 += pad; y1 += pad; z1 += pad;
  let c = Math.max(1e-4, cell);
  // keep the grid bounded (~2M samples)
  while (((x1 - x0) / c) * ((y1 - y0) / c) * ((z1 - z0) / c) > 2e6) c *= 1.25;
  const nx = Math.ceil((x1 - x0) / c) + 1, ny = Math.ceil((y1 - y0) / c) + 1, nz = Math.ceil((z1 - z0) / c) + 1;
  const F = new Float32Array(nx * ny * nz);
  const R2 = radius * radius;
  const rc = Math.ceil(radius / c);
  for (let i = 0; i < n; i++) {
    const px = pos[i * 3]!, py = pos[i * 3 + 1]!, pz = pos[i * 3 + 2]!;
    const gx = Math.round((px - x0) / c), gy = Math.round((py - y0) / c), gz = Math.round((pz - z0) / c);
    for (let k = Math.max(0, gz - rc); k <= Math.min(nz - 1, gz + rc); k++) {
      const dz = z0 + k * c - pz;
      for (let j = Math.max(0, gy - rc); j <= Math.min(ny - 1, gy + rc); j++) {
        const dy = y0 + j * c - py;
        for (let ii = Math.max(0, gx - rc); ii <= Math.min(nx - 1, gx + rc); ii++) {
          const dx = x0 + ii * c - px;
          const r2 = (dx * dx + dy * dy + dz * dz) / R2;
          if (r2 >= 1) continue;
          const t = 1 - r2;
          F[(k * ny + j) * nx + ii]! += t * t * t;
        }
      }
    }
  }
  // field inside a lattice at this spacing
  let full = 0;
  const m = Math.ceil(radius / spacing);
  for (let a = -m; a <= m; a++) for (let b = -m; b <= m; b++) for (let d = -m; d <= m; d++) {
    const r2 = ((a * a + b * b + d * d) * spacing * spacing) / R2;
    if (r2 < 1) full += (1 - r2) ** 3;
  }
  const iso = full * isoFrac;
  return isoSurface(F, [nx, ny, nz], [x0, y0, z0], c, iso);
}

/** Marching cubes: the surface where a sampled field (x fastest) equals `iso`, inside = above. */
export function isoSurface(F: Float32Array, [nx, ny, nz]: [number, number, number], [x0, y0, z0]: [number, number, number], c: number, iso: number): Poly {
  const verts: number[] = [];
  const faces: number[][] = [];
  const vid = new Map<number, number>();
  const at = (i: number, j: number, k: number) => F[(k * ny + j) * nx + i]!;
  const val = new Float32Array(8);
  const edgeVert = (i: number, j: number, k: number, e: number) => {
    const [a, b] = EDGE[e]!;
    const ca = CORNER[a]!, cb = CORNER[b]!;
    const ia = ((k + ca[2]) * ny + (j + ca[1])) * nx + (i + ca[0]);
    const ib = ((k + cb[2]) * ny + (j + cb[1])) * nx + (i + cb[0]);
    const key = ia < ib ? ia * 8 + (ib - ia === 1 ? 0 : ib - ia === nx ? 1 : 2) : ib * 8 + (ia - ib === 1 ? 0 : ia - ib === nx ? 1 : 2);
    let v = vid.get(key);
    if (v !== undefined) return v;
    const va = val[a]!, vb = val[b]!;
    const t = Math.abs(vb - va) < 1e-12 ? 0.5 : (iso - va) / (vb - va);
    v = verts.length / 3;
    verts.push(x0 + (i + ca[0] + (cb[0] - ca[0]) * t) * c, y0 + (j + ca[1] + (cb[1] - ca[1]) * t) * c, z0 + (k + ca[2] + (cb[2] - ca[2]) * t) * c);
    vid.set(key, v);
    return v;
  };
  const ev = new Int32Array(12);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let idx = 0;
    for (let q = 0; q < 8; q++) {
      const cq = CORNER[q]!;
      val[q] = at(i + cq[0], j + cq[1], k + cq[2]);
      if (val[q]! > iso) idx |= 1 << q;
    }
    const em = edgeTable[idx]!;
    if (!em) continue;
    for (let e = 0; e < 12; e++) if (em & (1 << e)) ev[e] = edgeVert(i, j, k, e);
    for (let t = idx * 16; triTable[t] !== -1; t += 3) {
      const a = ev[triTable[t]!]!, b = ev[triTable[t + 1]!]!, d = ev[triTable[t + 2]!]!;
      if (a !== b && b !== d && a !== d) faces.push([a, b, d]);
    }
  }
  let mesh = makePoly(verts, faces);
  // outward normals: flip when the enclosed volume comes out negative
  let vol = 0;
  for (const f of faces) {
    const a = f[0]! * 3, b = f[1]! * 3, d = f[2]! * 3;
    vol += verts[a]! * (verts[b + 1]! * verts[d + 2]! - verts[b + 2]! * verts[d + 1]!) - verts[a + 1]! * (verts[b]! * verts[d + 2]! - verts[b + 2]! * verts[d]!) + verts[a + 2]! * (verts[b]! * verts[d + 1]! - verts[b + 1]! * verts[d]!);
  }
  if (vol < 0) mesh = makePoly(verts, faces.map((f) => [f[0]!, f[2]!, f[1]!]));
  return mesh;
}
