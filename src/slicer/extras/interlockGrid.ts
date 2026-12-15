// Beam interlocking between two materials (the idea of Cura 5.5 / Orca "interlocking beams"),
// reimplemented: both meshes are voxelised on a grid of beam-sized cells (column ray parity),
// the cells within `depth` cells of the contact between the materials form the interface
// zone (minus `avoid` cells next to the outside and the first `skip` layers), and in that zone
// the cells alternate between the materials: beams along X in even layer groups (by row), along
// Y in odd ones (by column). The cells that change owner are returned as boxes (merged runs),
// which the geometry worker cuts out of one mesh and adds to the other.

export interface InterlockParams {
  /** Beam width (cell size in X / Y), mm. */
  width: number;
  /** Layers per beam (cell height = layers × layer height). */
  layers: number;
  layerHeight: number;
  firstLayer: number;
  /** Interface depth from the boundary, in cells. */
  depth: number;
  /** No beams within this many cells of the outside. */
  avoid: number;
  /** No beams in the first N layers. */
  skip: number;
}

export interface InterlockBoxes {
  /** Boxes [x0, y0, z0, x1, y1, z1] that become material A / material B. */
  toA: number[];
  toB: number[];
  /** Cells in the interface zone, and how many changed owner. */
  zone: number;
  flipped: number;
  grid: { nx: number; ny: number; nz: number };
}

interface Bounds { min: [number, number, number]; max: [number, number, number] }

function boundsOf(p: Float32Array): Bounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) {
    const v = p[i + k]!;
    if (v < min[k]!) min[k] = v;
    if (v > max[k]!) max[k] = v;
  }
  return { min, max };
}

/** Bounding boxes of two soups touch or overlap (within `tol`). */
export function boxesTouch(a: Float32Array, b: Float32Array, tol: number): boolean {
  const A = boundsOf(a), B = boundsOf(b);
  for (let k = 0; k < 3; k++) if (A.min[k]! > B.max[k]! + tol || B.min[k]! > A.max[k]! + tol) return false;
  return true;
}

/**
 * Inside / outside of a closed soup at the centres of a column grid: for every column the
 * crossings of a vertical line with the triangles, sorted; a cell centre is inside when an odd
 * number of crossings lies below it.
 */
function voxelise(p: Float32Array, ox: number, oy: number, cs: number, nx: number, ny: number, zc: (k: number) => number, nz: number): Uint8Array {
  const occ = new Uint8Array(nx * ny * nz);
  const cols: number[][] = Array.from({ length: nx * ny }, () => []);
  for (let t = 0; t < p.length; t += 9) {
    const ax = p[t]!, ay = p[t + 1]!, az = p[t + 2]!, bx = p[t + 3]!, by = p[t + 4]!, bz = p[t + 5]!, cx = p[t + 6]!, cy = p[t + 7]!, cz = p[t + 8]!;
    const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(det) < 1e-14) continue; // vertical triangle: a vertical line never crosses it
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - ox) / cs - 0.5)), i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - ox) / cs - 0.5));
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - oy) / cs - 0.5)), j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - oy) / cs - 0.5));
    for (let j = j0; j <= j1; j++) {
      // sample points nudged off the cell centre so they never sit exactly on a mesh edge
      const y = oy + (j + 0.5) * cs + cs * 2.718e-4;
      for (let i = i0; i <= i1; i++) {
        const x = ox + (i + 0.5) * cs + cs * 3.141e-4;
        const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / det;
        const v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / det;
        if (u < 0 || v < 0 || u + v > 1) continue;
        cols[j * nx + i]!.push(az + u * (bz - az) + v * (cz - az));
      }
    }
  }
  for (let c = 0; c < cols.length; c++) {
    const zs = cols[c]!;
    if (zs.length < 2) continue;
    zs.sort((a, b) => a - b);
    let q = 0;
    for (let k = 0; k < nz; k++) {
      const z = zc(k);
      while (q < zs.length && zs[q]! < z) q++;
      if (q % 2 === 1) occ[k * nx * ny + c] = 1;
    }
  }
  return occ;
}

/** Interface cells and the boxes that swap material. */
export function interlockBoxes(a: Float32Array, b: Float32Array, o: InterlockParams): InterlockBoxes {
  const cs = Math.max(0.1, o.width);
  const ch = Math.max(0.04, o.layers * o.layerHeight);
  const A = boundsOf(a), B = boundsOf(b);
  // overlap of the two boxes grown by the interface depth: beams can only be there
  const pad = (o.depth + 1) * cs;
  const lo = [0, 1, 2].map((k) => Math.max(A.min[k]!, B.min[k]!) - pad), hi = [0, 1, 2].map((k) => Math.min(A.max[k]!, B.max[k]!) + pad);
  const zLo = Math.max(lo[2]!, Math.min(A.min[2]!, B.min[2]!)), zHi = Math.min(hi[2]!, Math.max(A.max[2]!, B.max[2]!));
  const empty: InterlockBoxes = { toA: [], toB: [], zone: 0, flipped: 0, grid: { nx: 0, ny: 0, nz: 0 } };
  if (hi[0]! <= lo[0]! || hi[1]! <= lo[1]! || zHi <= zLo) return empty;
  // grid: X/Y on multiples of the cell size, Z on layer tops (cell k: [zb + k·ch, zb + (k+1)·ch))
  const ox = Math.floor(lo[0]! / cs) * cs, oy = Math.floor(lo[1]! / cs) * cs;
  const nx = Math.ceil((hi[0]! - ox) / cs), ny = Math.ceil((hi[1]! - oy) / cs);
  const zb = o.firstLayer - o.layerHeight;
  const k0 = Math.floor((zLo - zb) / ch), k1 = Math.ceil((zHi - zb) / ch);
  const nz = Math.max(1, k1 - k0);
  if (nx * ny * nz > 6_000_000) throw new Error('The interface is too large for interlocking at this beam size (use wider beams).');
  const zOf = (k: number) => zb + (k0 + k) * ch;
  const zc = (k: number) => zOf(k) + ch / 2;
  const inA = voxelise(a, ox, oy, cs, nx, ny, zc, nz);
  const inB = voxelise(b, ox, oy, cs, nx, ny, zc, nz);
  const N = nx * ny * nz, plane = nx * ny;
  const own = new Int8Array(N); // 0 outside, 1 A, 2 B
  for (let c = 0; c < N; c++) own[c] = inA[c] ? 1 : inB[c] ? 2 : 0;
  const at = (i: number, j: number, k: number) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? 0 : own[k * plane + j * nx + i]!);
  // boundary cells: A next to B (6-neighbourhood)
  const dist = new Int16Array(N).fill(-1);
  const queue: number[] = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = k * plane + j * nx + i, m = own[c]!;
    if (!m) continue;
    const other = m === 1 ? 2 : 1;
    if (at(i - 1, j, k) === other || at(i + 1, j, k) === other || at(i, j - 1, k) === other || at(i, j + 1, k) === other || at(i, j, k - 1) === other || at(i, j, k + 1) === other) {
      dist[c] = 0;
      queue.push(c);
    }
  }
  // grow the zone `depth - 1` cells into both materials (boundary cells are the first ring)
  for (let q = 0; q < queue.length; q++) {
    const c = queue[q]!;
    const d = dist[c]!;
    if (d >= o.depth - 1) continue;
    const k = Math.floor(c / plane), j = Math.floor((c % plane) / nx), i = c % nx;
    for (const [di, dj, dk] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const ii = i + di, jj = j + dj, kk = k + dk;
      if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
      const n = kk * plane + jj * nx + ii;
      if (dist[n]! >= 0 || !own[n]) continue;
      dist[n] = d + 1;
      queue.push(n);
    }
  }
  // boundary avoidance: distance to the outside (cells of neither material), in cells
  const out = new Int16Array(N).fill(-1);
  const oq: number[] = [];
  for (let c = 0; c < N; c++) if (!own[c]) { out[c] = 0; oq.push(c); }
  for (let q = 0; q < oq.length; q++) {
    const c = oq[q]!;
    const d = out[c]!;
    if (d >= o.avoid) continue;
    const k = Math.floor(c / plane), j = Math.floor((c % plane) / nx), i = c % nx;
    for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = i + di, jj = j + dj, kk = k + dk;
      if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
      const n = kk * plane + jj * nx + ii;
      if (out[n]! >= 0) continue;
      out[n] = d + 1;
      oq.push(n);
    }
  }
  // the first `skip` layers stay as they are (cells whose bottom is below that layer's top)
  const skipTop = o.skip > 0 ? o.firstLayer + (o.skip - 1) * o.layerHeight - 1e-6 : -Infinity;
  const want = new Int8Array(N);
  let zone = 0, flipped = 0;
  for (let k = 0; k < nz; k++) {
    if (zOf(k) < skipTop) continue;
    // global layer group parity, so neighbouring pairs agree
    const even = (k0 + k) % 2 === 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = k * plane + j * nx + i;
      if (dist[c]! < 0 || !own[c]) continue;
      if (out[c]! >= 0 && out[c]! <= o.avoid) continue;
      zone++;
      const gi = Math.round(ox / cs) + i, gj = Math.round(oy / cs) + j;
      const m = even ? ((gj & 1) === 0 ? 1 : 2) : ((gi & 1) === 0 ? 1 : 2);
      if (m !== own[c]) { want[c] = m; flipped++; }
    }
  }
  // merge runs of flipped cells along the beam direction into boxes
  const toA: number[] = [], toB: number[] = [];
  const push = (m: number, i0: number, j0: number, i1: number, j1: number, k: number) =>
    (m === 1 ? toA : toB).push(ox + i0 * cs, oy + j0 * cs, zOf(k), ox + (i1 + 1) * cs, oy + (j1 + 1) * cs, zOf(k + 1));
  for (let k = 0; k < nz; k++) {
    const even = (k0 + k) % 2 === 0;
    if (even) {
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; ) {
        const m = want[k * plane + j * nx + i]!;
        if (!m) { i++; continue; }
        let e = i;
        while (e + 1 < nx && want[k * plane + j * nx + e + 1] === m) e++;
        push(m, i, j, e, j, k);
        i = e + 1;
      }
    } else {
      for (let i = 0; i < nx; i++) for (let j = 0; j < ny; ) {
        const m = want[k * plane + j * nx + i]!;
        if (!m) { j++; continue; }
        let e = j;
        while (e + 1 < ny && want[k * plane + (e + 1) * nx + i] === m) e++;
        push(m, i, j, i, e, k);
        j = e + 1;
      }
    }
  }
  return { toA, toB, zone, flipped, grid: { nx, ny, nz } };
}
