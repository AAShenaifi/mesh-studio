// Variable layer height: a height profile (curve samples + height ranges), the layer
// tops it produces, adaptive layer heights from the model's slopes, and the Z warp
// that lets CuraEngine slice real variable layers in one pass.
//
// How it works: the meshes are stretched in Z so that the wanted layers become
// uniform engine layers (every real layer top maps onto the engine's layer grid);
// triangles are split at every layer top so the stretch is exact per layer. After
// slicing, the G-code Z values are mapped back and each layer's extrusion is scaled
// by its real thickness (see unwarpGcode).
import type { LayerWarp } from '../gcode/passes';
import { warpZ } from '../gcode/passes';

export interface HeightRange { from: number; to: number; height: number }

export interface LayerProfile {
  enabled: boolean;
  /** Curve: layer height at z = i * step (empty = the process layer height everywhere). */
  samples: number[];
  step: number;
  /** Fixed heights in Z ranges (win over the curve). */
  ranges: HeightRange[];
}

export const EMPTY_PROFILE: LayerProfile = { enabled: false, samples: [], step: 0.5, ranges: [] };

export const heightLimits = (nozzle: number): [number, number] => [Math.max(0.04, nozzle * 0.15), Math.round(nozzle * 0.75 * 100) / 100];

/** Wanted layer height at z. */
export function heightAt(p: LayerProfile, z: number, base: number, nozzle: number): number {
  const [lo, hi] = heightLimits(nozzle);
  let h = base;
  const r = p.ranges.find((x) => z >= Math.min(x.from, x.to) - 1e-9 && z < Math.max(x.from, x.to) - 1e-9);
  if (r) h = r.height;
  else if (p.samples.length) {
    const f = z / p.step;
    const i = Math.max(0, Math.min(p.samples.length - 1, Math.floor(f)));
    const j = Math.min(p.samples.length - 1, i + 1);
    const t = Math.max(0, Math.min(1, f - i));
    h = p.samples[i]! * (1 - t) + p.samples[j]! * t;
  }
  return Math.max(lo, Math.min(hi, h));
}

/** Real layer tops for a part `height` mm tall (first layer h0, then the profile). */
export function layerTops(p: LayerProfile, height: number, base: number, h0: number, nozzle: number): number[] {
  const z = [h0];
  let guard = 0;
  while (z[z.length - 1]! < height - 1e-6 && guard++ < 20000) {
    const top = z[z.length - 1]!;
    // height wanted in the middle of the new layer (two fixed-point steps)
    let h = heightAt(p, top, base, nozzle);
    h = heightAt(p, top + h / 2, base, nozzle);
    z.push(top + h);
  }
  return z;
}

/** Engine ↔ real layer mapping for those tops (engine layers are `base` thick after the first). */
export function makeWarp(tops: number[], base: number): LayerWarp {
  return { u: tops.map((_, k) => tops[0]! + k * base), z: tops, h: base };
}

/** Max model height (plate frame) of a set of soups. */
export function topOf(soups: Float32Array[]): number {
  let m = 0;
  for (const p of soups) for (let i = 2; i < p.length; i += 3) if (p[i]! > m) m = p[i]!;
  return m;
}

/**
 * Adaptive heights from the surface slopes (like PrusaSlicer's): the cusp
 * (stair-step) height of a face with normal n is about h·|n.z|, so each Z band
 * gets the largest height that keeps every face crossing it under `cusp`.
 * quality 0 → coarse (cusp 0.2 mm), 1 → fine (cusp 0.02 mm).
 */
export function adaptiveSamples(soups: Float32Array[], height: number, step: number, quality: number, nozzle: number): number[] {
  const [lo, hi] = heightLimits(nozzle);
  const cusp = 0.2 - Math.max(0, Math.min(1, quality)) * 0.18;
  const n = Math.max(1, Math.ceil(height / step) + 1);
  const out = new Array<number>(n).fill(hi);
  for (const p of soups) {
    for (let t = 0; t < p.length; t += 9) {
      const ax = p[t + 3]! - p[t]!, ay = p[t + 4]! - p[t + 1]!, az = p[t + 5]! - p[t + 2]!;
      const bx = p[t + 6]! - p[t]!, by = p[t + 7]! - p[t + 1]!, bz = p[t + 8]! - p[t + 2]!;
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-12) continue;
      const c = Math.abs(nz / l);
      if (c < 1e-3) continue;
      const h = Math.max(lo, Math.min(hi, cusp / c));
      const z0 = Math.min(p[t + 2]!, p[t + 5]!, p[t + 8]!), z1 = Math.max(p[t + 2]!, p[t + 5]!, p[t + 8]!);
      const i0 = Math.max(0, Math.floor(z0 / step)), i1 = Math.min(n - 1, Math.ceil(z1 / step));
      for (let i = i0; i <= i1; i++) if (h < out[i]!) out[i] = h;
    }
  }
  return out.map((v) => Math.round(v * 1000) / 1000);
}

/** Moving-average smoothing of the curve (radius in samples). */
export function smoothSamples(s: number[], radius = 2): number[] {
  return s.map((_, i) => {
    let a = 0, n = 0;
    for (let k = -radius; k <= radius; k++) {
      const v = s[i + k];
      if (v !== undefined) { a += v; n++; }
    }
    return Math.round((a / n) * 1000) / 1000;
  });
}

/** Splits a soup at the given Z planes (sorted) and maps every vertex Z through the warp. */
export function warpSoup(p: Float32Array, planes: number[], w: LayerWarp): Float32Array {
  const out: number[] = [];
  const firstAbove = (z: number) => {
    let lo = 0, hi = planes.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (planes[m]! <= z) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const emit = (poly: number[][]) => {
    for (let k = 1; k + 1 < poly.length; k++) {
      for (const v of [poly[0]!, poly[k]!, poly[k + 1]!]) out.push(v[0]!, v[1]!, warpZ(w, v[2]!));
    }
  };
  const clip = (poly: number[][], z: number, keepAbove: boolean) => {
    const res: number[][] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
      const ia = keepAbove ? a[2]! >= z : a[2]! <= z;
      const ib = keepAbove ? b[2]! >= z : b[2]! <= z;
      if (ia) res.push(a);
      if (ia !== ib) {
        const t = (z - a[2]!) / (b[2]! - a[2]!);
        res.push([a[0]! + t * (b[0]! - a[0]!), a[1]! + t * (b[1]! - a[1]!), z]);
      }
    }
    return res;
  };
  for (let t = 0; t < p.length; t += 9) {
    const tri = [[p[t]!, p[t + 1]!, p[t + 2]!], [p[t + 3]!, p[t + 4]!, p[t + 5]!], [p[t + 6]!, p[t + 7]!, p[t + 8]!]];
    const z0 = Math.min(tri[0]![2]!, tri[1]![2]!, tri[2]![2]!), z1 = Math.max(tri[0]![2]!, tri[1]![2]!, tri[2]![2]!);
    const i0 = firstAbove(z0);
    if (i0 >= planes.length || planes[i0]! >= z1) {
      emit(tri);
      continue;
    }
    // slabs between consecutive planes inside the triangle's Z span
    const cuts = [z0];
    for (let i = i0; i < planes.length && planes[i]! < z1; i++) cuts.push(planes[i]!);
    cuts.push(z1);
    for (let k = 0; k + 1 < cuts.length; k++) {
      let poly = clip(tri, cuts[k]!, true);
      poly = clip(poly, cuts[k + 1]!, false);
      if (poly.length >= 3) emit(poly);
    }
  }
  return Float32Array.from(out);
}
