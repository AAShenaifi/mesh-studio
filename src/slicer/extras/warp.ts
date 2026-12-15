// Non-planar slicing for ordinary 3-axis printers (the S4-Slicer / CurviSlicer idea, simplified to a
// Z-only displacement): the meshes are warped with a smooth field z' = z − D(x, y)·W(x, y, z), sliced
// flat by CuraEngine, and every G-code point is mapped back (z from z' by solving the same equation),
// so each printed layer is a curved sheet. Extrusion is scaled by the local layer thickness
// dz/dz' = 1 / (1 − D·∂W/∂z). Long moves are split so the nozzle follows the curve.
//
// Fields: 'wave' (sine along a direction), 'ripple' (circular waves around the parts' centre),
// 'dome' (raised in the middle), 'top' (layers bend so the top layers follow the top surface: a
// per-column stretch between `start` and the model's top). The warp starts above `start` (flat first
// layers) and blends in over `blend` mm (wave / ripple / dome).
//
// Nozzle clearance: a curved layer is only printable while its slope stays under what the nozzle
// cone / heater block allow (tan = min(tan(maxSlope), coneHeight / blockRadius)); the check reports
// the steepest layer slope and, with autoLimit, scales the field down until it fits.
import type { TopSurface } from './probe';
import { weld } from '../../geometry/meshOps';

export interface WarpParams {
  kind: 'wave' | 'ripple' | 'dome' | 'top';
  amplitude: number;
  wavelength: number;
  /** Wave direction (degrees from +X). */
  angle: number;
  start: number;
  blend: number;
  maxSlope: number;
  coneHeight: number;
  blockRadius: number;
  autoLimit: boolean;
  /** Max edge / move length after splitting (mm). */
  step: number;
}

export interface WarpField {
  /** Displacement (plate frame, mm). */
  D: (x: number, y: number) => number;
  /** Blend weight and its Z derivative. */
  W: (x: number, y: number, z: number) => number;
  dW: (x: number, y: number, z: number) => number;
  /** Factor applied to the requested field (1 = as asked; < 1 = reduced to fit the nozzle). */
  scale: number;
  /** Steepest layer slope (degrees) and the allowed one. */
  steepest: number;
  allowed: number;
  /** Largest |D| actually used. */
  maxAbs: number;
  ok: boolean;
  notes: string[];
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const dSmooth = (t: number) => (t <= 0 || t >= 1 ? 0 : 6 * t * (1 - t));

/** XY box of the soups: [minX, minY, maxX, maxY, maxZ]. */
function soupBox(soups: Float32Array[]): number[] {
  const b = [Infinity, Infinity, -Infinity, -Infinity, 0];
  for (const p of soups) for (let i = 0; i < p.length; i += 3) {
    b[0] = Math.min(b[0]!, p[i]!); b[1] = Math.min(b[1]!, p[i + 1]!);
    b[2] = Math.max(b[2]!, p[i]!); b[3] = Math.max(b[3]!, p[i + 1]!); b[4] = Math.max(b[4]!, p[i + 2]!);
  }
  return b;
}

/** Builds the field for the printed parts (plate frame, bottom at z = 0). `top` samples the model's top surface. */
export function makeWarpField(p: WarpParams, soups: Float32Array[], top: TopSurface | null): WarpField {
  const [x0, y0, x1, y1, H] = soupBox(soups) as [number, number, number, number, number];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const R = Math.max(1, Math.hypot(x1 - x0, y1 - y0) / 2);
  const notes: string[] = [];
  const tanMax = Math.min(Math.tan((Math.max(1, Math.min(80, p.maxSlope)) * Math.PI) / 180), p.blockRadius > 0 ? p.coneHeight / p.blockRadius : Infinity);
  const allowed = (Math.atan(tanMax) * 180) / Math.PI;
  const start = Math.max(0, p.start);
  let base: (x: number, y: number) => number;
  let W: WarpField['W'], dW: WarpField['dW'];
  if (p.kind === 'top') {
    // top surface heights on a grid; empty cells take their neighbours' values
    const cell = Math.max(0.5, Math.min(3, Math.max(x1 - x0, y1 - y0) / 80));
    const nx = Math.max(2, Math.ceil((x1 - x0) / cell) + 3), ny = Math.max(2, Math.ceil((y1 - y0) / cell) + 3);
    const gx0 = x0 - cell, gy0 = y0 - cell;
    let T = new Float64Array(nx * ny).fill(NaN);
    if (top) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const s = top(gx0 + i * cell, gy0 + j * cell);
      if (s && s.z > start + 0.2) T[j * nx + i] = s.z;
    }
    for (let pass = 0; pass < nx + ny && T.some((v) => Number.isNaN(v)); pass++) {
      const N = T.slice();
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        if (!Number.isNaN(T[j * nx + i]!)) continue;
        let a = 0, n = 0;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const v = T[(j + dj) * nx + i + di];
          if (i + di >= 0 && i + di < nx && j + dj >= 0 && j + dj < ny && v !== undefined && !Number.isNaN(v)) { a += v; n++; }
        }
        if (n) N[j * nx + i] = a / n;
      }
      T = N;
    }
    if (T.every((v) => Number.isNaN(v))) T.fill(H);
    // a light blur keeps the sheets smooth
    for (let pass = 0; pass < 2; pass++) {
      const N = T.slice();
      for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) N[j * nx + i] = (T[j * nx + i]! * 4 + T[j * nx + i - 1]! + T[j * nx + i + 1]! + T[(j - 1) * nx + i]! + T[(j + 1) * nx + i]!) / 8;
      T = N;
    }
    let maxT = 0;
    for (const v of T) maxT = Math.max(maxT, v);
    const minT = start + 0.35 * (maxT - start);
    for (let k = 0; k < T.length; k++) T[k] = Math.max(minT, T[k]!);
    const Tat = (x: number, y: number) => {
      const fx = Math.max(0, Math.min(nx - 1.0001, (x - gx0) / cell)), fy = Math.max(0, Math.min(ny - 1.0001, (y - gy0) / cell));
      const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
      return T[j * nx + i]! * (1 - u) * (1 - v) + T[j * nx + i + 1]! * u * (1 - v) + T[(j + 1) * nx + i]! * (1 - u) * v + T[(j + 1) * nx + i + 1]! * u * v;
    };
    base = (x, y) => Tat(x, y) - maxT; // ≤ 0
    // column stretch: W goes 0 → 1 between `start` and the local top
    W = (x, y, z) => { const t = Tat(x, y); return Math.max(0, Math.min(1, (z - start) / Math.max(0.2, t - start))); };
    dW = (x, y, z) => { const t = Tat(x, y); return z > start && z < t ? 1 / Math.max(0.2, t - start) : 0; };
    notes.push(`top surface ${minT.toFixed(1)}–${maxT.toFixed(1)} mm on a ${cell.toFixed(1)} mm grid`);
  } else {
    const A = p.amplitude, L = Math.max(1, p.wavelength);
    const a = (p.angle * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
    base = p.kind === 'wave' ? (x, y) => A * Math.sin((2 * Math.PI * ((x - cx) * ca + (y - cy) * sa)) / L)
      : p.kind === 'ripple' ? (x, y) => A * Math.cos((2 * Math.PI * Math.hypot(x - cx, y - cy)) / L)
        : (x, y) => A * Math.max(0, 1 - ((x - cx) ** 2 + (y - cy) ** 2) / (R * R));
    const blend = Math.max(0.5, p.blend);
    W = (_x, _y, z) => smooth((z - start) / blend);
    dW = (_x, _y, z) => dSmooth((z - start) / blend) / blend;
  }
  // steepest layer slope over the footprint for a field scale k (sampled)
  const measure = (k: number) => {
    let steep = 0, maxAbs = 0, minFold = Infinity;
    const n = 40, h = Math.max(0.05, Math.min(x1 - x0, y1 - y0) / 200);
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * j) / n;
      const d = k * base(x, y);
      maxAbs = Math.max(maxAbs, Math.abs(d));
      const gx = (k * (base(x + h, y) - base(x - h, y))) / (2 * h), gy = (k * (base(x, y + h) - base(x, y - h))) / (2 * h);
      // a layer surface z(x, y) at engine height z': slope ≈ |∇D|·W / (1 − D·∂W/∂z); the worst W is 1
      for (const z of [start + 0.01, start + Math.max(0.5, p.blend) / 2, H]) {
        const fold = 1 - d * dW(x, y, z);
        minFold = Math.min(minFold, fold);
        if (fold <= 0) continue;
        steep = Math.max(steep, (Math.hypot(gx, gy) * W(x, y, z)) / fold);
      }
    }
    return { steep, maxAbs, minFold };
  };
  let k = 1;
  let m = measure(1);
  const fits = (r: typeof m) => r.steep <= tanMax + 1e-9 && r.minFold > 0.25;
  if (!fits(m) && p.autoLimit) {
    let lo = 0, hi = 1;
    for (let it = 0; it < 30; it++) {
      const mid = (lo + hi) / 2;
      if (fits(measure(mid))) lo = mid; else hi = mid;
    }
    k = lo;
    m = measure(k);
    notes.push(`field reduced to ${(k * 100).toFixed(0)} % so the layers stay under ${allowed.toFixed(1)}°`);
  }
  const ok = fits(m);
  return {
    D: (x, y) => k * base(x, y),
    W, dW, scale: k, steepest: (Math.atan(m.steep) * 180) / Math.PI, allowed, maxAbs: m.maxAbs, ok, notes,
  };
}

/** Engine Z for a real point. */
export const warpZ = (f: WarpField, x: number, y: number, z: number) => z - f.D(x, y) * f.W(x, y, z);

/** Real Z for an engine Z at (x, y): solves z − D·W(z) = z' by bisection (monotone when it fits). */
export function unwarpZ(f: WarpField, x: number, y: number, zp: number): number {
  const d = f.D(x, y);
  if (Math.abs(d) < 1e-9) return zp;
  let lo = zp - Math.abs(d) - 1, hi = zp + Math.abs(d) + 1;
  for (let it = 0; it < 40; it++) {
    const mid = (lo + hi) / 2;
    if (mid - d * f.W(x, y, mid) < zp) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Splits every edge longer than `step` (shared edges are split once for both triangles, so the mesh
 * stays closed) and returns the refined soup. `keep(t)` limits refinement to some triangles' edges.
 */
export function refineEdges(p: Float32Array, step: number, maxTris = 2_500_000): Float32Array {
  const w = weld(p, 1e-5);
  const V: number[] = Array.from(w.verts.subarray(0, w.count * 3));
  let T: number[] = Array.from(w.index);
  const e2 = step * step;
  const len2 = (i: number, j: number) => (V[i * 3]! - V[j * 3]!) ** 2 + (V[i * 3 + 1]! - V[j * 3 + 1]!) ** 2 + (V[i * 3 + 2]! - V[j * 3 + 2]!) ** 2;
  const key = (i: number, j: number) => (i < j ? i * 4294967296 + j : j * 4294967296 + i);
  for (let pass = 0; pass < 16; pass++) {
    const cut = new Map<number, number>();
    const tris = T.length / 3;
    for (let t = 0; t < tris; t++) for (let k = 0; k < 3; k++) {
      const i = T[t * 3 + k]!, j = T[t * 3 + ((k + 1) % 3)]!;
      if (len2(i, j) > e2) cut.set(key(i, j), -1);
    }
    if (!cut.size || tris + cut.size * 2 > maxTris) break;
    for (const k of cut.keys()) {
      const i = Math.floor(k / 4294967296), j = k % 4294967296;
      cut.set(k, V.length / 3);
      V.push((V[i * 3]! + V[j * 3]!) / 2, (V[i * 3 + 1]! + V[j * 3 + 1]!) / 2, (V[i * 3 + 2]! + V[j * 3 + 2]!) / 2);
    }
    const nT: number[] = [];
    for (let t = 0; t < tris; t++) {
      const a = T[t * 3]!, b = T[t * 3 + 1]!, c = T[t * 3 + 2]!;
      const ab = cut.get(key(a, b)), bc = cut.get(key(b, c)), ca = cut.get(key(c, a));
      const n = (ab !== undefined ? 1 : 0) + (bc !== undefined ? 1 : 0) + (ca !== undefined ? 1 : 0);
      if (n === 0) nT.push(a, b, c);
      else if (n === 3) nT.push(a, ab!, ca!, ab!, b, bc!, ca!, bc!, c, ab!, bc!, ca!);
      else if (n === 1) {
        if (ab !== undefined) nT.push(a, ab, c, ab, b, c);
        else if (bc !== undefined) nT.push(b, bc, a, bc, c, a);
        else nT.push(c, ca!, b, ca!, a, b);
      } else {
        const [p0, q0, r0, m1, m2] = ab !== undefined && bc !== undefined ? [a, b, c, ab, bc] : bc !== undefined && ca !== undefined ? [b, c, a, bc, ca] : [c, a, b, ca!, ab!];
        nT.push(m1!, q0!, m2!, p0!, m1!, m2!, p0!, m2!, r0!);
      }
    }
    T = nT;
  }
  const out = new Float32Array(T.length * 3);
  for (let t = 0; t < T.length; t++) { const v = T[t]!; out[t * 3] = V[v * 3]!; out[t * 3 + 1] = V[v * 3 + 1]!; out[t * 3 + 2] = V[v * 3 + 2]!; }
  return out;
}

/** Refines (edges ≤ step) and warps every vertex. Returns a new soup. */
export function warpSoupXY(p: Float32Array, f: WarpField, step: number): Float32Array {
  const r = refineEdges(p, step);
  for (let i = 0; i < r.length; i += 3) r[i + 2] = warpZ(f, r[i]!, r[i + 1]!, r[i + 2]!);
  return r;
}
