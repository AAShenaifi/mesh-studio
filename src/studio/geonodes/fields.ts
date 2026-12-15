// Fields (Blender semantics): lazily evaluated per-element functions. A field is evaluated in a context
// (a geometry component and a domain); input fields read attributes on their own domain and the
// values are interpolated onto the context domain.
import {
  adapt, convertData, curveNormals, curveTangents, curveLengths, domainSize, fixDomain, mainDomain, meshNormals, nSplines, positionsOf,
  type AType, type Comp, type Domain,
} from './geometry';
import { perlin } from '../nodes';

export type FT = 'float' | 'int' | 'bool' | 'vector';
export const dimT = (t: FT) => (t === 'vector' ? 3 : 1);
export const atypeOf = (t: FT): AType => t;

export interface FCtx { comp: Comp | null; domain: Domain; n: number; cache: Map<Field, Float32Array> }
export interface Field {
  t: FT;
  /** Constant value (single), when the field does not depend on the element. */
  c?: number[];
  ev?: (x: FCtx) => Float32Array;
}

export const constF = (t: FT, v: number | boolean | number[]): Field => ({ t, c: Array.isArray(v) ? v.slice(0, dimT(t)) : [typeof v === 'boolean' ? (v ? 1 : 0) : v] });
export const isField = (v: unknown): v is Field => !!v && typeof v === 'object' && 't' in v && ('c' in v || 'ev' in v);

export function ctxFor(comp: Comp | null, domain: Domain): FCtx {
  const d = comp ? fixDomain(comp, domain) : domain;
  return { comp, domain: d, n: comp ? domainSize(comp, d) : 1, cache: new Map() };
}

/** Values of a field in a context (n × dim floats). */
export function evalF(f: Field, x: FCtx): Float32Array {
  const dim = dimT(f.t);
  if (f.c) {
    const out = new Float32Array(x.n * dim);
    if (dim === 1) out.fill(f.c[0] ?? 0);
    else for (let i = 0; i < x.n; i++) for (let k = 0; k < dim; k++) out[i * dim + k] = f.c[k] ?? 0;
    return out;
  }
  const hit = x.cache.get(f);
  if (hit) return hit;
  const r = f.ev!(x);
  x.cache.set(f, r);
  return r;
}

/** One value (non-field inputs such as counts): fields that need geometry read as zero. */
export function single(f: Field): number[] {
  if (f.c) return f.c;
  return Array.from(evalF(f, { comp: null, domain: 'point', n: 1, cache: new Map() }));
}
export const num1 = (f: Field) => single(f)[0] ?? 0;
export const vec1 = (f: Field): [number, number, number] => { const v = single(conv(f, 'vector')); return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0]; };

/** Implicit type conversion (float ↔ vector averages / broadcasts, bool ↔ number). */
export function conv(f: Field, t: FT): Field {
  if (f.t === t) return f;
  if (f.c) return { t, c: Array.from(convertData(Float32Array.from(f.c), f.t, t)) };
  const src = f;
  return { t, ev: (x) => convertData(evalF(src, x), src.t, t) };
}

/** Combines fields element-wise; folds constants. `k` gets the input arrays and the element count. */
export function lift(t: FT, ins: Field[], k: (a: Float32Array[], n: number) => Float32Array): Field {
  if (ins.every((f) => f.c)) return { t, c: Array.from(k(ins.map((f) => Float32Array.from(f.c!)), 1)) };
  return { t, ev: (x) => k(ins.map((f) => evalF(f, x)), x.n) };
}
/** Per-element scalar function. */
export function map1(t: FT, ins: Field[], fn: (...v: number[]) => number): Field {
  return lift(t, ins, (a, n) => {
    const out = new Float32Array(n);
    const args = new Array<number>(a.length);
    for (let i = 0; i < n; i++) { for (let j = 0; j < a.length; j++) args[j] = a[j]![i]!; out[i] = fn(...args); }
    return out;
  });
}

// ---------------------------------------------------------------- input fields

/** Reads an attribute (or the virtual "position") on its domain and adapts it to the context. */
export function readAttr(comp: Comp | null, name: string, domain: Domain, t: FT): Float32Array | null {
  if (!comp) return null;
  const n = domainSize(comp, domain);
  if (name === 'position') {
    const p = positionsOf(comp);
    return convertData(adapt(comp, p, 3, mainDomain(comp), domain), 'vector', t).subarray(0, n * dimT(t));
  }
  const a = comp.attrs.get(name);
  if (!a) return null;
  const at = a.type === 'float2' ? 'vector' : a.type;
  const data = a.type === 'float2' ? convertData(a.data, 'float2', 'vector') : a.data;
  const dom = fixDomain(comp, a.domain);
  return convertData(adapt(comp, data, at === 'vector' ? 3 : 1, dom, domain, at === 'bool'), at, t);
}

export const positionF: Field = { t: 'vector', ev: (x) => readAttr(x.comp, 'position', x.domain, 'vector') ?? new Float32Array(x.n * 3) };
export const indexF: Field = { t: 'int', ev: (x) => Float32Array.from({ length: x.n }, (_, i) => i) };
export const idF: Field = { t: 'int', ev: (x) => readAttr(x.comp, 'id', x.domain, 'int') ?? Float32Array.from({ length: x.n }, (_, i) => i) };
export const normalF: Field = {
  t: 'vector',
  ev: (x) => {
    const c = x.comp;
    if (c?.kind === 'mesh') return meshNormals(c, x.domain);
    if (c?.kind === 'curve') return adapt(c, curveNormals(c), 3, 'point', x.domain);
    const out = new Float32Array(x.n * 3);
    for (let i = 0; i < x.n; i++) out[i * 3 + 2] = 1;
    return out;
  },
};
export const tangentF: Field = {
  t: 'vector',
  ev: (x) => (x.comp?.kind === 'curve' ? adapt(x.comp, curveTangents(x.comp), 3, 'point', x.domain) : new Float32Array(x.n * 3)),
};
/** Spline Parameter outputs: factor 0…1 along the spline, length so far, index within the spline. */
export function splineParamF(which: 'factor' | 'length' | 'index'): Field {
  return {
    t: which === 'index' ? 'int' : 'float',
    ev: (x) => {
      const c = x.comp;
      if (c?.kind !== 'curve') return new Float32Array(x.n);
      const { at, total } = curveLengths(c);
      const out = new Float32Array(at.length);
      for (let s = 0; s < nSplines(c); s++) {
        const a = c.offsets[s]!, b = c.offsets[s + 1]!;
        for (let i = a; i < b; i++) out[i] = which === 'index' ? i - a : which === 'length' ? at[i]! : total[s]! > 0 ? at[i]! / total[s]! : 0;
      }
      if (x.domain === 'spline') {
        const sp = new Float32Array(nSplines(c));
        for (let s = 0; s < nSplines(c); s++) sp[s] = which === 'length' ? total[s]! : which === 'index' ? s : 0;
        return sp;
      }
      return out;
    },
  };
}
export function namedF(name: string, t: FT): Field {
  return { t, ev: (x) => readAttr(x.comp, name, x.domain, t) ?? new Float32Array(x.n * dimT(t)) };
}
export function existsF(name: string): Field {
  return { t: 'bool', ev: (x) => new Float32Array(x.n).fill(x.comp && (name === 'position' || x.comp.attrs.has(name)) ? 1 : 0) };
}

/**
 * Field that captures values on a domain at the time the node runs (anonymous attributes such as
 * Distribute Points' Normal or Extrude's Top / Side are stored on the geometry under `name`).
 */
export const anonName = (node: string, socket: string) => `.${node}.${socket}`;

// ---------------------------------------------------------------- hashing / noise

export function hash2(a: number, b: number): number {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(((b | 0) + 0x632be59b) | 0, 0xc2b2ae35);
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}
export const hashFloat = (a: number, b: number, c = 0) => hash2(hash2(a, b), c) / 4294967296;

/** Seeded random generator (mulberry32). */
export function rng(seed: number) {
  let s = (seed | 0) ^ 0x6d2b79f5;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** fBm Perlin noise like Blender's Noise Texture (Fac roughly 0…1 around 0.5). */
export function noiseFac(x: number, y: number, z: number, detail: number, rough: number, lacunarity: number): number {
  let amp = 1, tot = 0, sum = 0, fx = x, fy = y, fz = z;
  const oct = Math.max(0, Math.min(15, detail));
  const n = Math.floor(oct);
  for (let i = 0; i <= n; i++) {
    sum += perlin(fx, fy, fz) * amp;
    tot += amp;
    amp *= rough;
    fx *= lacunarity; fy *= lacunarity; fz *= lacunarity;
  }
  const rem = oct - n;
  if (rem > 0) {
    const s2 = sum + perlin(fx, fy, fz) * amp;
    const t2 = tot + amp;
    sum = sum / tot * (1 - rem) + (s2 / t2) * rem;
    return 0.5 + 0.5 * sum;
  }
  return 0.5 + 0.5 * (sum / tot);
}
