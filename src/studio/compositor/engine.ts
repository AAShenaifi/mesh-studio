// Compositor node definitions and the graph evaluator. Runs anywhere (main thread or worker): no DOM.
import {
  as1, as4, clamp01, constColor, constValue, fitInto, hexToLinear, img1, img4, isImg, LUMA, r1, r4, type Img, type RGBA, type Val,
} from './image';
import { affine, blur, defocus, denoise, directionalBlur, filter3, FILTER_TYPES, flip, glare, keying, lensDistortion } from './ops';
import type { CompLink, CompNode, CompValue } from './types';

// ---------------------------------------------------------------- inputs to an evaluation

export interface IdPass {
  /** Supersampling factor (ids are stored at w·ss × h·ss). */
  ss: number;
  /** Object / material index + 1 per subsample (0 = background). */
  obj: Float32Array;
  mat: Float32Array;
  objNames: string[];
  matNames: string[];
}
export interface CameraInfo { lens: number; fStop: number; focusDistance: number; sensor: number; dof: boolean }
export interface Passes {
  image: Img;
  alpha: Img;
  depth: Img;
  normal: Img;
  ids?: IdPass;
  camera?: CameraInfo;
}
export interface EvalCtx {
  w: number;
  h: number;
  passes?: Passes;
  frame: number;
  fps: number;
  start: number;
  end: number;
  /** Decoded images for Image nodes (by media id), any size. */
  images: Record<string, Img>;
}

// ---------------------------------------------------------------- node definitions

export type CSockType = 'color' | 'float' | 'vector';
export interface CSock { name: string; type: CSockType; def?: number | string | number[]; min?: number; max?: number }
export interface COpt { name: string; kind: 'select' | 'number' | 'bool' | 'text' | 'color'; choices?: string[]; def: CompValue; min?: number; max?: number; step?: number }
export type CGroup = 'Input' | 'Output' | 'Color' | 'Filter' | 'Distort' | 'Matte' | 'Converter';
interface Opt { num: (n: string) => number; str: (n: string) => string; bool: (n: string) => boolean; raw: (n: string) => CompValue | undefined }
type Inputs = Record<string, Val | undefined>;
export interface CDef {
  label: string;
  group: CGroup;
  inputs: CSock[];
  outputs: CSock[];
  options?: COpt[];
  /** Extra UI: colour ramp stops, curve points, image picker, cryptomatte names. */
  special?: 'ramp' | 'curves' | 'image' | 'crypto';
  eval: (i: Inputs, o: Opt, ctx: EvalCtx, linked: Set<string>) => Record<string, Val>;
}

const C = (name: string, def: string | number[] = '#cccccc'): CSock => ({ name, type: 'color', def });
const F = (name: string, def = 0, min?: number, max?: number): CSock => ({ name, type: 'float', def, min, max });
const V = (name: string): CSock => ({ name, type: 'vector', def: [0, 0, 1] });
const sel = (name: string, choices: string[], def = choices[0]!): COpt => ({ name, kind: 'select', choices, def });
const num = (name: string, def: number, min?: number, max?: number, step?: number): COpt => ({ name, kind: 'number', def, min, max, step });
const bool = (name: string, def: boolean): COpt => ({ name, kind: 'bool', def });

// --- per-pixel helpers

/** Runs fn per pixel over colour and value inputs (constants stay constants). */
function pix(w: number, h: number, cIn: Array<[Val | undefined, RGBA]>, vIn: Array<[Val | undefined, number]>, fn: (c: Float64Array[], v: number[], o: Float64Array) => void): Val {
  const cr = cIn.map(([v, d]) => r4(v, w, h, d));
  const vr = vIn.map(([v, d]) => r1(v, w, h, d));
  const cs = cr.map(() => new Float64Array(4));
  const vs = vr.map(() => 0);
  const o = new Float64Array(4);
  const load = (i: number) => {
    for (let k = 0; k < cr.length; k++) {
      const r = cr[k]!, c = cs[k]!;
      if (r.img) { c[0] = r.img[i * 4]!; c[1] = r.img[i * 4 + 1]!; c[2] = r.img[i * 4 + 2]!; c[3] = r.img[i * 4 + 3]!; }
      else { c[0] = r.c[0]; c[1] = r.c[1]; c[2] = r.c[2]; c[3] = r.c[3]; }
    }
    for (let k = 0; k < vr.length; k++) { const r = vr[k]!; vs[k] = r.img ? r.img[i]! : r.c; }
  };
  if (!cr.some((r) => r.img) && !vr.some((r) => r.img)) {
    load(0);
    fn(cs, vs, o);
    return [o[0]!, o[1]!, o[2]!, o[3]!];
  }
  const out = img4(w, h);
  for (let i = 0; i < w * h; i++) {
    load(i);
    fn(cs, vs, o);
    out.d[i * 4] = o[0]!; out.d[i * 4 + 1] = o[1]!; out.d[i * 4 + 2] = o[2]!; out.d[i * 4 + 3] = o[3]!;
  }
  return out;
}

/** Value-only per-pixel op. */
function map1(w: number, h: number, f: (a: number, b: number, c: number) => number, A?: Val, B?: Val, Cc?: Val, da = 0, db = 0, dc = 0): Val {
  const ra = r1(A, w, h, da), rb = r1(B, w, h, db), rc = r1(Cc, w, h, dc);
  if (!ra.img && !rb.img && !rc.img) return f(ra.c, rb.c, rc.c);
  const o = img1(w, h);
  for (let i = 0; i < w * h; i++) o.d[i] = f(ra.img ? ra.img[i]! : ra.c, rb.img ? rb.img[i]! : rb.c, rc.img ? rc.img[i]! : rc.c);
  return o;
}

/** One channel of a colour value as a value. */
function channel(v: Val | undefined, k: number, w: number, h: number): Val {
  if (!isImg(v)) return constColor(v)[k]!;
  const s = as4(v, w, h);
  const o = img1(w, h);
  for (let i = 0; i < w * h; i++) o.d[i] = s.d[i * 4 + k]!;
  return o;
}

export function rgb2hsv(r: number, g: number, b: number): [number, number, number] {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hh = 0;
  if (d > 1e-12) {
    if (mx === r) hh = ((g - b) / d) % 6;
    else if (mx === g) hh = (b - r) / d + 2;
    else hh = (r - g) / d + 4;
    hh /= 6;
    if (hh < 0) hh += 1;
  }
  return [hh, mx > 0 ? d / mx : 0, mx];
}
export function hsv2rgb(hh: number, s: number, v: number): [number, number, number] {
  hh = ((hh % 1) + 1) % 1;
  const i = Math.floor(hh * 6), f = hh * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  return ([[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]] as const)[i % 6]!.slice() as [number, number, number];
}

export const BLEND_MODES = ['Mix', 'Darken', 'Multiply', 'Color Burn', 'Lighten', 'Screen', 'Color Dodge', 'Add', 'Overlay', 'Soft Light', 'Linear Light', 'Difference', 'Exclusion', 'Subtract', 'Divide', 'Hue', 'Saturation', 'Color', 'Value'];

/** Blender's ramp_blend for one pixel (a = first input, b = second), writes rgb into a. */
export function blendPixel(mode: string, f: number, a: Float64Array | number[], b: Float64Array | number[]) {
  const fm = 1 - f;
  const one = (x: number, y: number): number => {
    switch (mode) {
      case 'Darken': return x * fm + Math.min(x, y) * f;
      case 'Multiply': return x * (fm + f * y);
      case 'Color Burn': { const t = fm + f * y; return t <= 0 ? 0 : clamp01(1 - (1 - x) / t); }
      case 'Lighten': return x * fm + Math.max(x, y) * f;
      case 'Screen': return 1 - (fm + f * (1 - y)) * (1 - x);
      case 'Color Dodge': { if (x === 0) return 0; const t = 1 - f * y; return t <= 0 ? 1 : Math.min(1, x / t); }
      case 'Add': return x + f * y;
      case 'Overlay': return x < 0.5 ? x * (fm + 2 * f * y) : 1 - (fm + 2 * f * (1 - y)) * (1 - x);
      case 'Soft Light': { const scr = 1 - (1 - y) * (1 - x); return fm * x + f * ((1 - x) * y * x + x * scr); }
      case 'Linear Light': return x + f * (2 * y - 1);
      case 'Difference': return x * fm + f * Math.abs(x - y);
      case 'Exclusion': return x * fm + f * (x + y - 2 * x * y);
      case 'Subtract': return x - f * y;
      case 'Divide': return y !== 0 ? x * fm + (f * x) / y : x;
      default: return x * fm + y * f;
    }
  };
  if (mode === 'Hue' || mode === 'Saturation' || mode === 'Color' || mode === 'Value') {
    const ha = rgb2hsv(a[0]!, a[1]!, a[2]!), hb = rgb2hsv(b[0]!, b[1]!, b[2]!);
    let res: [number, number, number];
    if (mode === 'Hue') res = hb[1] > 0 ? hsv2rgb(hb[0], ha[1], ha[2]) : [a[0]!, a[1]!, a[2]!];
    else if (mode === 'Saturation') res = ha[1] > 0 ? hsv2rgb(ha[0], hb[1], ha[2]) : [a[0]!, a[1]!, a[2]!];
    else if (mode === 'Color') res = hb[1] > 0 ? hsv2rgb(hb[0], hb[1], ha[2]) : [a[0]!, a[1]!, a[2]!];
    else res = hsv2rgb(ha[0], ha[1], hb[2]);
    for (let k = 0; k < 3; k++) a[k] = a[k]! * fm + res[k]! * f;
    return;
  }
  for (let k = 0; k < 3; k++) a[k] = one(a[k]!, b[k]!);
}

/** Monotone cubic curve through points (x ascending) as a 1024-entry lookup. */
export function curveLut(pts: Array<[number, number]>): Float32Array {
  const p = [...pts].sort((a, b) => a[0] - b[0]);
  const lut = new Float32Array(1025);
  if (p.length < 2) { for (let i = 0; i <= 1024; i++) lut[i] = i / 1024; return lut; }
  const n = p.length;
  const dx = p.slice(1).map((q, i) => Math.max(1e-6, q[0] - p[i]![0]));
  const m = p.slice(1).map((q, i) => (q[1] - p[i]![1]) / dx[i]!);
  const t: number[] = [m[0]!];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1]! * m[i]! <= 0 ? 0 : (m[i - 1]! + m[i]!) / 2);
  t.push(m[n - 2]!);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i]! / m[i]!, b = t[i + 1]! / m[i]!;
    const s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]!; t[i + 1] = k * b * m[i]!; }
  }
  for (let j = 0; j <= 1024; j++) {
    const x = j / 1024;
    if (x <= p[0]![0]) { lut[j] = p[0]![1]; continue; }
    if (x >= p[n - 1]![0]) { lut[j] = p[n - 1]![1]; continue; }
    let i = 0;
    while (i < n - 2 && x > p[i + 1]![0]) i++;
    const hh = dx[i]!, u = (x - p[i]![0]) / hh;
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
    lut[j] = h00 * p[i]![1] + h10 * hh * t[i]! + h01 * p[i + 1]![1] + h11 * hh * t[i + 1]!;
  }
  return lut;
}
const lutAt = (lut: Float32Array, x: number) => {
  if (x <= 0) return lut[0]! + x * (lut[1]! - lut[0]!) * 1024;
  if (x >= 1) return lut[1024]! + (x - 1) * (lut[1024]! - lut[1023]!) * 1024;
  const f = x * 1024, i = Math.floor(f), t = f - i;
  return lut[i]! * (1 - t) + lut[Math.min(1024, i + 1)]! * t;
};

export type RampStop = { pos: number; color: string; alpha?: number };
export function rampEval(stops: RampStop[], interp: string, x: number): RGBA {
  const s = [...stops].sort((a, b) => a.pos - b.pos);
  if (!s.length) return [x, x, x, 1];
  const col = (st: RampStop) => hexToLinear(st.color, st.alpha ?? 1);
  if (x <= s[0]!.pos) return col(s[0]!);
  if (x >= s[s.length - 1]!.pos) return col(s[s.length - 1]!);
  let i = 0;
  while (i < s.length - 2 && x > s[i + 1]!.pos) i++;
  const a = s[i]!, b = s[i + 1]!;
  if (interp === 'Constant') return col(a);
  let t = (x - a.pos) / Math.max(1e-6, b.pos - a.pos);
  if (interp === 'Ease') t = t * t * (3 - 2 * t);
  const ca = col(a), cb = col(b);
  return [0, 1, 2, 3].map((k) => ca[k]! * (1 - t) + cb[k]! * t) as RGBA;
}

/** Ellipse / box mask shared by both mask nodes. Coordinates: x, y 0…1 from the bottom-left, like Blender. */
function maskNode(kind: 'ellipse' | 'box', i: Inputs, o: Opt, ctx: EvalCtx): Val {
  const { w, h } = ctx;
  const cxp = o.num('X'), cyp = o.num('Y'), ww = o.num('Width'), hh = o.num('Height');
  const rot = (o.num('Rotation') * Math.PI) / 180;
  const type = o.str('Mask Type');
  const mask = r1(i.Mask, w, h, 0), val = r1(i.Value, w, h, 1);
  const out = img1(w, h);
  const ca = Math.cos(rot), sa = Math.sin(rot);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      // in units of the frame width (keeps circles round)
      const px = (x + 0.5) / w - cxp, py = ((h - y - 0.5) / h - cyp) * (h / w);
      const u = ca * px + sa * py, v = -sa * px + ca * py;
      const hy = (hh * (h / w)) / 2, hx = ww / 2;
      const inside = kind === 'ellipse' ? (u * u) / (hx * hx || 1e-9) + (v * v) / (hy * hy || 1e-9) <= 1 : Math.abs(u) <= hx && Math.abs(v) <= hy;
      const m = mask.img ? mask.img[k]! : mask.c, vv = val.img ? val.img[k]! : val.c;
      let r: number;
      if (type === 'Subtract') r = inside ? clamp01(m - vv) : m;
      else if (type === 'Multiply') r = inside ? m * vv : 0;
      else if (type === 'Not') r = inside ? (m > 0 ? 0 : vv) : m;
      else r = inside ? Math.max(m, vv) : m;
      out.d[k] = r;
    }
  }
  return out;
}

const MATH_OPS = ['Add', 'Subtract', 'Multiply', 'Divide', 'Multiply Add', 'Power', 'Logarithm', 'Square Root', 'Absolute', 'Exponent', 'Minimum', 'Maximum', 'Less Than', 'Greater Than', 'Sign', 'Round', 'Floor', 'Ceil', 'Fraction', 'Modulo', 'Snap', 'Ping-Pong', 'Sine', 'Cosine', 'Tangent', 'Arcsine', 'Arccosine', 'Arctangent', 'Arctan2', 'Hyperbolic Tangent'];
export function mathOp(op: string, a: number, b: number, c: number): number {
  switch (op) {
    case 'Subtract': return a - b;
    case 'Multiply': return a * b;
    case 'Divide': return b === 0 ? 0 : a / b;
    case 'Multiply Add': return a * b + c;
    case 'Power': return a < 0 && b !== Math.round(b) ? 0 : Math.pow(a, b);
    case 'Logarithm': return a > 0 && b > 0 && b !== 1 ? Math.log(a) / Math.log(b) : 0;
    case 'Square Root': return a > 0 ? Math.sqrt(a) : 0;
    case 'Absolute': return Math.abs(a);
    case 'Exponent': return Math.exp(a);
    case 'Minimum': return Math.min(a, b);
    case 'Maximum': return Math.max(a, b);
    case 'Less Than': return a < b ? 1 : 0;
    case 'Greater Than': return a > b ? 1 : 0;
    case 'Sign': return Math.sign(a);
    case 'Round': return Math.floor(a + 0.5);
    case 'Floor': return Math.floor(a);
    case 'Ceil': return Math.ceil(a);
    case 'Fraction': return a - Math.floor(a);
    case 'Modulo': return b === 0 ? 0 : a % b;
    case 'Snap': return b === 0 ? 0 : Math.floor(a / b) * b;
    case 'Ping-Pong': return b === 0 ? 0 : Math.abs((((a - b) % (2 * b)) + 2 * b) % (2 * b) - b);
    case 'Sine': return Math.sin(a);
    case 'Cosine': return Math.cos(a);
    case 'Tangent': return Math.tan(a);
    case 'Arcsine': return a >= -1 && a <= 1 ? Math.asin(a) : 0;
    case 'Arccosine': return a >= -1 && a <= 1 ? Math.acos(a) : 0;
    case 'Arctangent': return Math.atan(a);
    case 'Arctan2': return Math.atan2(a, b);
    case 'Hyperbolic Tangent': return Math.tanh(a);
    default: return a + b;
  }
}

/** Blender's lift / gamma / gain (matches the sequencer's colour balance). */
export function lggChannel(x: number, lift: number, gamma: number, gain: number): number {
  const srgb = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(Math.max(0, x), 1 / 2.4) - 0.055;
  let v = ((srgb - 1) * (2 - lift) + 1) * gain;
  if (v < 0) v = 0;
  const lin = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  return Math.pow(lin, 1 / Math.max(1e-5, gamma));
}

function cryptoMatte(ids: IdPass | undefined, names: string[], source: string, w: number, h: number): Img {
  const out = img1(w, h);
  if (!ids) return out;
  const list = source === 'Material' ? ids.matNames : ids.objNames;
  const arr = source === 'Material' ? ids.mat : ids.obj;
  const want = new Set<number>();
  list.forEach((n, i) => { if (names.includes(n)) want.add(i + 1); });
  const ss = ids.ss, W = w * ss;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = 0;
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) if (want.has(arr[(y * ss + j) * W + x * ss + i]!)) c++;
      out.d[y * w + x] = c / (ss * ss);
    }
  }
  return out;
}

function idColor(id: number): [number, number, number] {
  if (!id) return [0, 0, 0];
  const hh = ((id * 0.61803398875) % 1 + 1) % 1;
  return hsv2rgb(hh, 0.75, 0.9);
}

export const COMP_DEFS: Record<string, CDef> = {
  // ---------------------------------------------------------------- input
  rlayers: {
    label: 'Render Layers', group: 'Input', inputs: [], outputs: [C('Image'), F('Alpha'), F('Depth'), V('Normal')],
    eval: (_i, _o, ctx) => {
      const p = ctx.passes;
      if (!p) return { Image: [0, 0, 0, 1], Alpha: 1, Depth: 1e10, Normal: [0, 0, 0, 1] };
      return { Image: p.image, Alpha: p.alpha, Depth: p.depth, Normal: p.normal };
    },
  },
  image: {
    label: 'Image', group: 'Input', inputs: [], outputs: [C('Image'), F('Alpha')], special: 'image',
    options: [sel('Fit', ['Original (centred)', 'Fit', 'Fill', 'Stretch'])],
    eval: (_i, o, ctx) => {
      const src = ctx.images[o.str('image')];
      if (!src) return { Image: [0, 0, 0, 0], Alpha: 0 };
      const mode = ({ Fit: 'fit', Fill: 'fill', Stretch: 'stretch' } as const)[o.str('Fit') as 'Fit'] ?? 'center';
      const im = fitInto(src, ctx.w, ctx.h, mode);
      return { Image: im, Alpha: channel(im, 3, ctx.w, ctx.h) };
    },
  },
  rgb: { label: 'RGB', group: 'Input', inputs: [], outputs: [C('RGBA')], options: [{ name: 'Color', kind: 'color', def: '#cc8844' }], eval: (_i, o) => ({ RGBA: hexToLinear(o.str('Color'), 1) }) },
  value: { label: 'Value', group: 'Input', inputs: [], outputs: [F('Value')], options: [num('Value', 0.5, -1e6, 1e6, 0.05)], eval: (_i, o) => ({ Value: o.num('Value') }) },
  time: {
    label: 'Time Curve', group: 'Input', inputs: [], outputs: [F('Fac')], options: [num('Start', 1, -1e5, 1e5, 1), num('End', 250, -1e5, 1e5, 1), sel('Curve', ['Linear', 'Ease', 'Ease In', 'Ease Out'])],
    eval: (_i, o, ctx) => {
      const s = o.num('Start'), e = o.num('End');
      let t = e > s ? clamp01((ctx.frame - s) / (e - s)) : ctx.frame >= s ? 1 : 0;
      const c = o.str('Curve');
      if (c === 'Ease') t = t * t * (3 - 2 * t); else if (c === 'Ease In') t = t * t; else if (c === 'Ease Out') t = 1 - (1 - t) * (1 - t);
      return { Fac: t };
    },
  },
  frame: {
    label: 'Scene Time', group: 'Input', inputs: [], outputs: [F('Frame'), F('Seconds'), F('Progress')],
    eval: (_i, _o, ctx) => ({ Frame: ctx.frame, Seconds: (ctx.frame - ctx.start) / ctx.fps, Progress: ctx.end > ctx.start ? clamp01((ctx.frame - ctx.start) / (ctx.end - ctx.start)) : 0 }),
  },
  // ---------------------------------------------------------------- output
  composite: {
    label: 'Composite', group: 'Output', inputs: [C('Image', [0, 0, 0, 1]), F('Alpha', 1, 0, 1)], outputs: [], options: [bool('Use Alpha', true)],
    eval: () => ({}),
  },
  viewer: { label: 'Viewer', group: 'Output', inputs: [C('Image', [0, 0, 0, 1]), F('Alpha', 1, 0, 1)], outputs: [], eval: () => ({}) },
  // ---------------------------------------------------------------- colour
  mix: {
    label: 'Mix', group: 'Color', inputs: [F('Fac', 1, 0, 1), C('Image', '#808080'), C('Image_001', '#ffffff')], outputs: [C('Image')],
    options: [sel('Blend', BLEND_MODES), bool('Use Alpha', false), bool('Clamp', false)],
    eval: (i, o, ctx) => {
      const mode = o.str('Blend'), ua = o.bool('Use Alpha'), cl = o.bool('Clamp');
      return { Image: pix(ctx.w, ctx.h, [[i.Image, [0.5, 0.5, 0.5, 1]], [i.Image_001, [1, 1, 1, 1]]], [[i.Fac, 1]], (c, v, out) => {
        const a = c[0]!, b = c[1]!;
        const f = clamp01(v[0]!) * (ua ? b[3]! : 1);
        out[0] = a[0]!; out[1] = a[1]!; out[2] = a[2]!; out[3] = a[3]!;
        blendPixel(mode, f, out, b);
        if (cl) for (let k = 0; k < 3; k++) out[k] = clamp01(out[k]!);
      }) };
    },
  },
  alphaover: {
    label: 'Alpha Over', group: 'Color', inputs: [F('Fac', 1, 0, 1), C('Image', '#808080'), C('Image_001', '#ffffff')], outputs: [C('Image')], options: [bool('Convert Premultiplied', false)],
    eval: (i, _o, ctx) => ({ Image: pix(ctx.w, ctx.h, [[i.Image, [0.5, 0.5, 0.5, 1]], [i.Image_001, [1, 1, 1, 1]]], [[i.Fac, 1]], (c, v, out) => {
      const bg = c[0]!, fg = c[1]!;
      const fa = clamp01(fg[3]! * v[0]!), ba = bg[3]!;
      const a = fa + ba * (1 - fa);
      for (let k = 0; k < 3; k++) out[k] = a > 0 ? (fg[k]! * fa + bg[k]! * ba * (1 - fa)) / a : 0;
      out[3] = a;
    }) }),
  },
  colorbalance: {
    label: 'Color Balance', group: 'Color', inputs: [F('Fac', 1, 0, 1), C('Image')], outputs: [C('Image')],
    options: [sel('Method', ['Lift/Gamma/Gain', 'Offset/Power/Slope']), { name: 'Lift', kind: 'color', def: '#ffffff' }, { name: 'Gamma', kind: 'color', def: '#ffffff' }, { name: 'Gain', kind: 'color', def: '#ffffff' }, num('Lift ×', 1, 0, 2, 0.01), num('Gamma ×', 1, 0.01, 2, 0.01), num('Gain ×', 1, 0, 4, 0.01)],
    eval: (i, o, ctx) => {
      // colour wheels as sRGB colours (white = neutral), scaled by the multipliers
      const wheel = (n: string, k: string) => { const c = hexToLinear(o.str(n)); const m = o.num(k); return [c[0] * m, c[1] * m, c[2] * m]; };
      const L = wheel('Lift', 'Lift ×'), G = wheel('Gamma', 'Gamma ×'), N = wheel('Gain', 'Gain ×');
      const cdl = o.str('Method') === 'Offset/Power/Slope';
      return { Image: pix(ctx.w, ctx.h, [[i.Image, [0.8, 0.8, 0.8, 1]]], [[i.Fac, 1]], (c, v, out) => {
        const f = clamp01(v[0]!);
        for (let k = 0; k < 3; k++) {
          const x = c[0]![k]!;
          // CDL: out = (x·slope + offset)^power, offset centred on white = 0
          const y = cdl ? Math.pow(Math.max(0, x * N[k]! + (L[k]! - 1)), 1 / Math.max(1e-5, G[k]!)) : lggChannel(x, L[k]!, G[k]!, N[k]!);
          out[k] = x * (1 - f) + y * f;
        }
        out[3] = c[0]![3]!;
      }) };
    },
  },
  curves: {
    label: 'RGB Curves', group: 'Color', inputs: [F('Fac', 1, 0, 1), C('Image'), C('Black Level', '#000000'), C('White Level', '#ffffff')], outputs: [C('Image')], special: 'curves',
    eval: (i, o, ctx) => {
      const pts = (o.raw('curves') as Record<string, Array<[number, number]>> | undefined) ?? {};
      const lut = (k: string) => curveLut(pts[k] ?? [[0, 0], [1, 1]]);
      const Lc = lut('C'), Lr = lut('R'), Lg = lut('G'), Lb = lut('B');
      const per = [Lr, Lg, Lb];
      return { Image: pix(ctx.w, ctx.h, [[i.Image, [0.8, 0.8, 0.8, 1]], [i['Black Level'], [0, 0, 0, 1]], [i['White Level'], [1, 1, 1, 1]]], [[i.Fac, 1]], (c, v, out) => {
        const f = clamp01(v[0]!);
        for (let k = 0; k < 3; k++) {
          const x = c[0]![k]!;
          const bl = c[1]![k]!, wl = c[2]![k]!;
          const n = (x - bl) / Math.max(1e-6, wl - bl);
          const y = lutAt(Lc, lutAt(per[k]!, n));
          out[k] = x * (1 - f) + y * f;
        }
        out[3] = c[0]![3]!;
      }) };
    },
  },
  hsv: {
    label: 'Hue/Saturation/Value', group: 'Color', inputs: [C('Image'), F('Hue', 0.5, 0, 1), F('Saturation', 1, 0, 2), F('Value', 1, 0, 2), F('Fac', 1, 0, 1)], outputs: [C('Image')],
    eval: (i, _o, ctx) => ({ Image: pix(ctx.w, ctx.h, [[i.Image, [0.8, 0.8, 0.8, 1]]], [[i.Hue, 0.5], [i.Saturation, 1], [i.Value, 1], [i.Fac, 1]], (c, v, out) => {
      const x = c[0]!;
      const [hh, s, vv] = rgb2hsv(x[0]!, x[1]!, x[2]!);
      const r = hsv2rgb(hh + v[0]! - 0.5, clamp01(s * v[1]!), vv * v[2]!);
      const f = clamp01(v[3]!);
      for (let k = 0; k < 3; k++) out[k] = x[k]! * (1 - f) + r[k]! * f;
      out[3] = x[3]!;
    }) }),
  },
  brightcontrast: {
    label: 'Brightness/Contrast', group: 'Color', inputs: [C('Image'), F('Bright', 0, -100, 100), F('Contrast', 0, -100, 100)], outputs: [C('Image')],
    eval: (i, _o, ctx) => ({ Image: pix(ctx.w, ctx.h, [[i.Image, [0.8, 0.8, 0.8, 1]]], [[i.Bright, 0], [i.Contrast, 0]], (c, v, out) => {
      const brightness = v[0]! / 100;
      let delta = v[1]! / 200, a: number, b: number;
      if (v[1]! > 0) { a = 1 / Math.max(1 - delta * 2, 1e-7); b = a * (brightness - delta); }
      else { delta = -delta; a = Math.max(1 - delta * 2, 0); b = a * brightness + delta; }
      for (let k = 0; k < 3; k++) out[k] = a * c[0]![k]! + b;
      out[3] = c[0]![3]!;
    }) }),
  },
  exposure: {
    label: 'Exposure', group: 'Color', inputs: [C('Image'), F('Exposure', 0, -10, 10)], outputs: [C('Image')],
    eval: (i, _o, ctx) => ({ Image: pix(ctx.w, ctx.h, [[i.Image, [0.8, 0.8, 0.8, 1]]], [[i.Exposure, 0]], (c, v, out) => {
      const m = Math.pow(2, v[0]!);
      for (let k = 0; k < 3; k++) out[k] = c[0]![k]! * m;
      out[3] = c[0]![3]!;
    }) }),
  },
  gamma: {
    label: 'Gamma', group: 'Color', inputs: [C('Image'), F('Gamma', 1, 0.001, 10)], outputs: [C('Image')],
    eval: (i, _o, ctx) => ({ Image: pix(ctx.w, ctx.h, [[i.Image, [0.8, 0.8, 0.8, 1]]], [[i.Gamma, 1]], (c, v, out) => {
      for (let k = 0; k < 3; k++) out[k] = c[0]![k]! > 0 ? Math.pow(c[0]![k]!, v[0]!) : c[0]![k]!;
      out[3] = c[0]![3]!;
    }) }),
  },
  invert: {
    label: 'Invert Color', group: 'Color', inputs: [F('Fac', 1, 0, 1), C('Color')], outputs: [C('Color')], options: [bool('RGB', true), bool('Alpha', false)],
    eval: (i, o, ctx) => {
      const rgb = o.bool('RGB'), al = o.bool('Alpha');
      return { Color: pix(ctx.w, ctx.h, [[i.Color, [0.8, 0.8, 0.8, 1]]], [[i.Fac, 1]], (c, v, out) => {
        const f = clamp01(v[0]!), x = c[0]!;
        for (let k = 0; k < 3; k++) out[k] = rgb ? x[k]! * (1 - f) + (1 - x[k]!) * f : x[k]!;
        out[3] = al ? x[3]! * (1 - f) + (1 - x[3]!) * f : x[3]!;
      }) };
    },
  },
  zcombine: {
    label: 'Z Combine', group: 'Color', inputs: [C('Image', '#ffffff'), F('Z', 1, 0, 1e10), C('Image_001', '#ffffff'), F('Z_001', 1, 0, 1e10)], outputs: [C('Image'), F('Z')], options: [bool('Use Alpha', false), bool('Anti-Alias Z', true)],
    eval: (i, o, ctx) => {
      const { w, h } = ctx;
      const za = r1(i.Z, w, h, 1), zb = r1(i.Z_001, w, h, 1);
      let mask = img1(w, h);
      for (let k = 0; k < w * h; k++) mask.d[k] = (za.img ? za.img[k]! : za.c) <= (zb.img ? zb.img[k]! : zb.c) ? 1 : 0;
      if (o.bool('Anti-Alias Z')) mask = blur(mask, 1, 1, 'Gaussian');
      const ua = o.bool('Use Alpha');
      const A = r4(i.Image, w, h, [1, 1, 1, 1]), B = r4(i.Image_001, w, h, [1, 1, 1, 1]);
      const out = img4(w, h), zo = img1(w, h);
      for (let k = 0; k < w * h; k++) {
        const m = mask.d[k]!;
        const ca = [0, 1, 2, 3].map((q) => (A.img ? A.img[k * 4 + q]! : A.c[q]!));
        const cb = [0, 1, 2, 3].map((q) => (B.img ? B.img[k * 4 + q]! : B.c[q]!));
        // front image over the back one (by its alpha when Use Alpha)
        const front = m >= 0.5 ? ca : cb, back = m >= 0.5 ? cb : ca;
        const t = ua ? front[3]! : 1;
        const mm = m >= 0.5 ? m : 1 - m;
        for (let q = 0; q < 4; q++) {
          const over = front[q]! * t + back[q]! * (1 - t);
          out.d[k * 4 + q] = over * mm + back[q]! * (1 - mm);
        }
        zo.d[k] = Math.min(za.img ? za.img[k]! : za.c, zb.img ? zb.img[k]! : zb.c);
      }
      return { Image: out, Z: zo };
    },
  },
  // ---------------------------------------------------------------- filter
  blur: {
    label: 'Blur', group: 'Filter', inputs: [C('Image'), F('Size', 1, 0, 1)], outputs: [C('Image')], options: [sel('Type', ['Gaussian', 'Box', 'Fast Gaussian']), num('Size X', 8, 0, 512, 1), num('Size Y', 8, 0, 512, 1)],
    eval: (i, o, ctx) => {
      if (!isImg(i.Image)) return { Image: i.Image ?? [0, 0, 0, 1] };
      const k = clamp01(constValue(i.Size, 1));
      return { Image: blur(as4(i.Image, ctx.w, ctx.h), o.num('Size X') * k, o.num('Size Y') * k, o.str('Type')) };
    },
  },
  dblur: {
    label: 'Directional Blur', group: 'Filter', inputs: [C('Image')], outputs: [C('Image')], options: [num('Distance', 30, 0, 1000, 1), num('Angle', 0, -360, 360, 1), num('Samples', 16, 1, 64, 1)],
    eval: (i, o, ctx) => {
      if (!isImg(i.Image)) return { Image: i.Image ?? [0, 0, 0, 1] };
      const a = (o.num('Angle') * Math.PI) / 180, d = o.num('Distance');
      return { Image: directionalBlur(as4(i.Image, ctx.w, ctx.h), Math.cos(a) * d, -Math.sin(a) * d, o.num('Samples')) };
    },
  },
  defocus: {
    label: 'Defocus', group: 'Filter', inputs: [C('Image'), F('Z', 1, 0, 1e10)], outputs: [C('Image'), F('CoC')],
    options: [bool('Use Scene Camera', true), num('F-Stop', 2.8, 0.1, 128, 0.1), num('Focus Distance', 150, 0.1, 1e6, 1), num('Focal Length', 50, 1, 2000, 1), num('Max Blur', 32, 0, 256, 1), num('Scale', 1, 0, 100, 0.1)],
    eval: (i, o, ctx) => {
      const cam = ctx.passes?.camera;
      const useCam = o.bool('Use Scene Camera') && !!cam;
      const opts = { fStop: useCam ? cam!.fStop : o.num('F-Stop'), focus: useCam ? cam!.focusDistance : o.num('Focus Distance'), lens: useCam ? cam!.lens : o.num('Focal Length'), sensor: cam?.sensor ?? 36, maxBlur: o.num('Max Blur'), scale: o.num('Scale') };
      const r = defocus(as4(i.Image, ctx.w, ctx.h), as1(i.Z, ctx.w, ctx.h, 1e10), opts);
      return { Image: r.image, CoC: r.coc };
    },
  },
  glare: {
    label: 'Glare', group: 'Filter', inputs: [C('Image')], outputs: [C('Image'), C('Glare')],
    options: [sel('Glare Type', ['Bloom', 'Fog Glow', 'Streaks', 'Simple Star']), num('Threshold', 1, 0, 100, 0.05), num('Mix', 0, -1, 1, 0.05), num('Size', 8, 1, 9, 1), num('Streaks', 4, 2, 16, 1), num('Angle Offset', 0, 0, 180, 1), num('Fade', 0.9, 0.75, 1, 0.01), num('Iterations', 3, 1, 5, 1)],
    eval: (i, o, ctx) => {
      if (!isImg(i.Image)) return { Image: i.Image ?? [0, 0, 0, 1], Glare: [0, 0, 0, 1] };
      const r = glare(as4(i.Image, ctx.w, ctx.h), { type: o.str('Glare Type'), threshold: o.num('Threshold'), mix: o.num('Mix'), size: o.num('Size'), streaks: o.num('Streaks'), angle: o.num('Angle Offset'), fade: o.num('Fade'), quality: o.num('Iterations') });
      return { Image: r.image, Glare: r.glare };
    },
  },
  filter: {
    label: 'Filter', group: 'Filter', inputs: [F('Fac', 1, 0, 1), C('Image')], outputs: [C('Image')], options: [sel('Type', FILTER_TYPES)],
    eval: (i, o, ctx) => {
      if (!isImg(i.Image)) return { Image: i.Image ?? [0, 0, 0, 1] };
      const f = r1(i.Fac, ctx.w, ctx.h, 1);
      return { Image: filter3(as4(i.Image, ctx.w, ctx.h), o.str('Type'), f.img ?? f.c) };
    },
  },
  denoise: {
    label: 'Denoise', group: 'Filter', inputs: [C('Image'), V('Normal'), C('Albedo')], outputs: [C('Image')], options: [num('Radius', 3, 1, 12, 1), num('Strength', 0.15, 0.005, 2, 0.01)],
    eval: (i, o, ctx, linked) => {
      if (!isImg(i.Image)) return { Image: i.Image ?? [0, 0, 0, 1] };
      const n = linked.has('Normal') && isImg(i.Normal) ? as4(i.Normal, ctx.w, ctx.h) : null;
      const a = linked.has('Albedo') && isImg(i.Albedo) ? as4(i.Albedo, ctx.w, ctx.h) : null;
      return { Image: denoise(as4(i.Image, ctx.w, ctx.h), n, a, o.num('Radius'), o.num('Strength')) };
    },
  },
  vignette: {
    label: 'Vignette', group: 'Filter', inputs: [C('Image'), F('Amount', 0.6, 0, 1)], outputs: [C('Image'), F('Mask')], options: [num('Width', 0.9, 0.01, 4, 0.01), num('Height', 0.9, 0.01, 4, 0.01), num('Softness', 60, 0, 512, 1), { name: 'Color', kind: 'color', def: '#000000' }],
    eval: (i, o, ctx) => {
      const { w, h } = ctx;
      // ellipse mask (relative to the frame) softened by a blur
      let m = img1(w, h);
      const ew = o.num('Width') / 2, eh = o.num('Height') / 2;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const u = ((x + 0.5) / w - 0.5) / ew, v = ((y + 0.5) / h - 0.5) / eh; m.d[y * w + x] = u * u + v * v <= 1 ? 1 : 0; }
      const soft = o.num('Softness');
      if (soft > 0) m = blur(m, soft, soft, 'Fast Gaussian');
      const col = hexToLinear(o.str('Color'));
      const mm = m;
      const img = pix(w, h, [[i.Image, [0.8, 0.8, 0.8, 1]]], [[i.Amount, 0.6], [mm, 1]], (c, v, out) => {
        const t = clamp01(v[0]!) * (1 - v[1]!);
        for (let k = 0; k < 3; k++) out[k] = c[0]![k]! * (1 - t) + col[k]! * t;
        out[3] = c[0]![3]!;
      });
      return { Image: img, Mask: mm };
    },
  },
  // ---------------------------------------------------------------- distort
  lens: {
    label: 'Lens Distortion', group: 'Distort', inputs: [C('Image'), F('Distortion', 0, -0.999, 1), F('Dispersion', 0, 0, 1)], outputs: [C('Image')], options: [bool('Fit', false)],
    eval: (i, o, ctx) => isImg(i.Image) ? { Image: lensDistortion(as4(i.Image, ctx.w, ctx.h), constValue(i.Distortion, 0), constValue(i.Dispersion, 0), o.bool('Fit')) } : { Image: i.Image ?? [0, 0, 0, 1] },
  },
  translate: {
    label: 'Translate', group: 'Distort', inputs: [C('Image'), F('X', 0, -1e4, 1e4), F('Y', 0, -1e4, 1e4)], outputs: [C('Image')], options: [sel('Wrapping', ['None', 'X Axis', 'Y Axis', 'Both Axes']), bool('Relative', false)],
    eval: (i, o, ctx) => {
      if (!isImg(i.Image)) return { Image: i.Image ?? [0, 0, 0, 1] };
      const rel = o.bool('Relative');
      const x = constValue(i.X) * (rel ? ctx.w : 1), y = constValue(i.Y) * (rel ? ctx.h : 1);
      const wr = ({ 'X Axis': 'x', 'Y Axis': 'y', 'Both Axes': 'both' } as const)[o.str('Wrapping') as 'X Axis'] ?? 'none';
      return { Image: affine(i.Image, x, y, 0, 1, 1, true, wr) };
    },
  },
  rotate: {
    label: 'Rotate', group: 'Distort', inputs: [C('Image'), F('Degr', 0, -360, 360)], outputs: [C('Image')], options: [sel('Filter', ['Bilinear', 'Nearest'])],
    eval: (i, o, ctx) => isImg(i.Image) ? { Image: affine(as4(i.Image, ctx.w, ctx.h), 0, 0, constValue(i.Degr), 1, 1, o.str('Filter') === 'Nearest') } : { Image: i.Image ?? [0, 0, 0, 1] },
  },
  scale: {
    label: 'Scale', group: 'Distort', inputs: [C('Image'), F('X', 1, 0, 100), F('Y', 1, 0, 100)], outputs: [C('Image')], options: [sel('Space', ['Relative', 'Absolute'])],
    eval: (i, o, ctx) => {
      if (!isImg(i.Image)) return { Image: i.Image ?? [0, 0, 0, 1] };
      let sx = constValue(i.X, 1), sy = constValue(i.Y, 1);
      if (o.str('Space') === 'Absolute') { sx /= ctx.w; sy /= ctx.h; }
      return { Image: affine(as4(i.Image, ctx.w, ctx.h), 0, 0, 0, sx, sy, false) };
    },
  },
  transform: {
    label: 'Transform', group: 'Distort', inputs: [C('Image'), F('X', 0, -1e4, 1e4), F('Y', 0, -1e4, 1e4), F('Angle', 0, -360, 360), F('Scale', 1, 0, 100)], outputs: [C('Image')], options: [sel('Filter', ['Bilinear', 'Nearest'])],
    eval: (i, o, ctx) => {
      if (!isImg(i.Image)) return { Image: i.Image ?? [0, 0, 0, 1] };
      const s = constValue(i.Scale, 1);
      return { Image: affine(as4(i.Image, ctx.w, ctx.h), constValue(i.X), constValue(i.Y), constValue(i.Angle), s, s, o.str('Filter') === 'Nearest') };
    },
  },
  crop: {
    label: 'Crop', group: 'Distort', inputs: [C('Image')], outputs: [C('Image')], options: [num('Left', 0, 0, 1e5, 1), num('Right', 0, 0, 1e5, 1), num('Up', 0, 0, 1e5, 1), num('Down', 0, 0, 1e5, 1), bool('Relative', false)],
    eval: (i, o, ctx) => {
      if (!isImg(i.Image)) return { Image: i.Image ?? [0, 0, 0, 1] };
      const { w, h } = ctx;
      const rel = o.bool('Relative');
      const L = o.num('Left') * (rel ? w / 100 : 1), R = o.num('Right') * (rel ? w / 100 : 1), U = o.num('Up') * (rel ? h / 100 : 1), D = o.num('Down') * (rel ? h / 100 : 1);
      const s = as4(i.Image, w, h);
      const out = img4(w, h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (x < L || x >= w - R || y < U || y >= h - D) continue;
        out.d.set(s.d.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), (y * w + x) * 4);
      }
      return { Image: out };
    },
  },
  flip: {
    label: 'Flip', group: 'Distort', inputs: [C('Image')], outputs: [C('Image')], options: [sel('Axis', ['X', 'Y', 'X & Y'])],
    eval: (i, o, ctx) => isImg(i.Image) ? { Image: flip(as4(i.Image, ctx.w, ctx.h), o.str('Axis')) } : { Image: i.Image ?? [0, 0, 0, 1] },
  },
  // ---------------------------------------------------------------- matte
  keying: {
    label: 'Keying', group: 'Matte', inputs: [C('Image'), C('Key Color', '#00ff00')], outputs: [C('Image'), F('Matte'), F('Edges')],
    options: [num('Clip Black', 0, 0, 1, 0.01), num('Clip White', 1, 0, 1, 0.01), num('Despill Factor', 1, 0, 1, 0.05), num('Despill Balance', 0.5, 0, 1, 0.05), num('Edge Blur', 0, 0, 32, 1)],
    eval: (i, o, ctx) => {
      const key = constColor(i['Key Color'], [0, 1, 0, 1]);
      const r = keying(as4(i.Image, ctx.w, ctx.h), { key, clipBlack: o.num('Clip Black'), clipWhite: o.num('Clip White'), despill: o.num('Despill Factor'), balance: o.num('Despill Balance'), blur: o.num('Edge Blur') });
      return { Image: r.image, Matte: r.matte, Edges: r.edges };
    },
  },
  spill: {
    label: 'Color Spill', group: 'Matte', inputs: [C('Image'), F('Fac', 1, 0, 1)], outputs: [C('Image')], options: [sel('Channel', ['G', 'B', 'R']), sel('Limit', ['Average', 'Single'])],
    eval: (i, o, ctx) => {
      const p = { R: 0, G: 1, B: 2 }[o.str('Channel') as 'R'] ?? 1;
      const avg = o.str('Limit') === 'Average';
      return { Image: pix(ctx.w, ctx.h, [[i.Image, [0.8, 0.8, 0.8, 1]]], [[i.Fac, 1]], (c, v, out) => {
        const x = c[0]!, a = x[(p + 1) % 3]!, b = x[(p + 2) % 3]!;
        const lim = avg ? (a + b) / 2 : Math.max(a, b);
        out[0] = x[0]!; out[1] = x[1]!; out[2] = x[2]!; out[3] = x[3]!;
        if (x[p]! > lim) out[p] = x[p]! - (x[p]! - lim) * clamp01(v[0]!);
      }) };
    },
  },
  cryptomatte: {
    label: 'Cryptomatte', group: 'Matte', inputs: [C('Image')], outputs: [C('Image'), F('Matte'), C('Pick')], special: 'crypto', options: [sel('Source', ['Object', 'Material'])],
    eval: (i, o, ctx) => {
      const ids = ctx.passes?.ids;
      const raw = o.raw('names');
      const names = Array.isArray(raw) ? (raw as unknown[]).map(String) : typeof raw === 'string' ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const src = o.str('Source');
      const matte = cryptoMatte(ids, names, src, ctx.w, ctx.h);
      const image = pix(ctx.w, ctx.h, [[i.Image, [0, 0, 0, 0]]], [[matte, 0]], (c, v, out) => { out[0] = c[0]![0]! * v[0]!; out[1] = c[0]![1]! * v[0]!; out[2] = c[0]![2]! * v[0]!; out[3] = c[0]![3]! * v[0]!; });
      const pick = img4(ctx.w, ctx.h);
      if (ids) {
        const arr = src === 'Material' ? ids.mat : ids.obj;
        const ss = ids.ss;
        for (let y = 0; y < ctx.h; y++) for (let x = 0; x < ctx.w; x++) {
          const id = arr[y * ss * ctx.w * ss + x * ss]!;
          const col = idColor(id);
          pick.d.set([col[0], col[1], col[2], 1], (y * ctx.w + x) * 4);
        }
      }
      return { Image: image, Matte: matte, Pick: pick };
    },
  },
  ellipsemask: {
    label: 'Ellipse Mask', group: 'Matte', inputs: [F('Mask', 0, 0, 1), F('Value', 1, 0, 1)], outputs: [F('Mask')],
    options: [num('X', 0.5, -1, 2, 0.01), num('Y', 0.5, -1, 2, 0.01), num('Width', 0.3, 0, 4, 0.01), num('Height', 0.2, 0, 4, 0.01), num('Rotation', 0, -360, 360, 1), sel('Mask Type', ['Add', 'Subtract', 'Multiply', 'Not'])],
    eval: (i, o, ctx) => ({ Mask: maskNode('ellipse', i, o, ctx) }),
  },
  boxmask: {
    label: 'Box Mask', group: 'Matte', inputs: [F('Mask', 0, 0, 1), F('Value', 1, 0, 1)], outputs: [F('Mask')],
    options: [num('X', 0.5, -1, 2, 0.01), num('Y', 0.5, -1, 2, 0.01), num('Width', 0.3, 0, 4, 0.01), num('Height', 0.2, 0, 4, 0.01), num('Rotation', 0, -360, 360, 1), sel('Mask Type', ['Add', 'Subtract', 'Multiply', 'Not'])],
    eval: (i, o, ctx) => ({ Mask: maskNode('box', i, o, ctx) }),
  },
  // ---------------------------------------------------------------- converter
  math: {
    label: 'Math', group: 'Converter', inputs: [F('Value', 0.5), F('Value_001', 0.5), F('Value_002', 0)], outputs: [F('Value')], options: [sel('Operation', MATH_OPS), bool('Clamp', false)],
    eval: (i, o, ctx) => {
      const op = o.str('Operation'), cl = o.bool('Clamp');
      return { Value: map1(ctx.w, ctx.h, (a, b, c) => { const r = mathOp(op, a, b, c); return cl ? clamp01(r) : r; }, i.Value, i.Value_001, i.Value_002, 0.5, 0.5, 0) };
    },
  },
  maprange: {
    label: 'Map Range', group: 'Converter', inputs: [F('Value', 1), F('From Min', 0), F('From Max', 1), F('To Min', 0), F('To Max', 1)], outputs: [F('Value')], options: [bool('Clamp', true)],
    eval: (i, o, ctx) => {
      const fmn = constValue(i['From Min'], 0), fmx = constValue(i['From Max'], 1), tmn = constValue(i['To Min'], 0), tmx = constValue(i['To Max'], 1);
      const cl = o.bool('Clamp');
      return { Value: map1(ctx.w, ctx.h, (a) => { let t = fmx !== fmn ? (a - fmn) / (fmx - fmn) : 0; if (cl) t = clamp01(t); return tmn + t * (tmx - tmn); }, i.Value, undefined, undefined, 1) };
    },
  },
  ramp: {
    label: 'Color Ramp', group: 'Converter', inputs: [F('Fac', 0.5, 0, 1)], outputs: [C('Image'), F('Alpha')], special: 'ramp', options: [sel('Interpolation', ['Linear', 'Ease', 'Constant'])],
    eval: (i, o, ctx) => {
      const stops = (o.raw('stops') as RampStop[] | undefined) ?? [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }];
      const interp = o.str('Interpolation');
      const img = pix(ctx.w, ctx.h, [], [[i.Fac, 0.5]], (_c, v, out) => { const r = rampEval(stops, interp, v[0]!); out[0] = r[0]; out[1] = r[1]; out[2] = r[2]; out[3] = r[3]; });
      return { Image: img, Alpha: channel(img, 3, ctx.w, ctx.h) };
    },
  },
  rgb2bw: { label: 'RGB to BW', group: 'Converter', inputs: [C('Image')], outputs: [F('Val')], eval: (i, _o, ctx) => ({ Val: isImg(i.Image) ? as1(i.Image, ctx.w, ctx.h) : constValue(i.Image) }) },
  setalpha: {
    label: 'Set Alpha', group: 'Converter', inputs: [C('Image'), F('Alpha', 1, 0, 1)], outputs: [C('Image')], options: [sel('Mode', ['Apply Mask', 'Replace Alpha'])],
    eval: (i, o, ctx) => {
      const rep = o.str('Mode') === 'Replace Alpha';
      return { Image: pix(ctx.w, ctx.h, [[i.Image, [1, 1, 1, 1]]], [[i.Alpha, 1]], (c, v, out) => {
        const x = c[0]!;
        if (rep) { out[0] = x[0]!; out[1] = x[1]!; out[2] = x[2]!; out[3] = v[0]!; }
        else { out[0] = x[0]! * v[0]!; out[1] = x[1]! * v[0]!; out[2] = x[2]! * v[0]!; out[3] = x[3]! * v[0]!; }
      }) };
    },
  },
  sepRGBA: {
    label: 'Separate RGBA', group: 'Converter', inputs: [C('Image')], outputs: [F('R'), F('G'), F('B'), F('A')],
    eval: (i, _o, ctx) => ({ R: channel(i.Image, 0, ctx.w, ctx.h), G: channel(i.Image, 1, ctx.w, ctx.h), B: channel(i.Image, 2, ctx.w, ctx.h), A: channel(i.Image, 3, ctx.w, ctx.h) }),
  },
  combRGBA: {
    label: 'Combine RGBA', group: 'Converter', inputs: [F('R', 0, 0, 1), F('G', 0, 0, 1), F('B', 0, 0, 1), F('A', 1, 0, 1)], outputs: [C('Image')],
    eval: (i, _o, ctx) => ({ Image: pix(ctx.w, ctx.h, [], [[i.R, 0], [i.G, 0], [i.B, 0], [i.A, 1]], (_c, v, out) => { out[0] = v[0]!; out[1] = v[1]!; out[2] = v[2]!; out[3] = v[3]!; }) }),
  },
  sepHSV: {
    label: 'Separate HSVA', group: 'Converter', inputs: [C('Image')], outputs: [F('H'), F('S'), F('V'), F('A')],
    eval: (i, _o, ctx) => {
      const hsv = pix(ctx.w, ctx.h, [[i.Image, [0.8, 0.8, 0.8, 1]]], [], (c, _v, out) => { const r = rgb2hsv(c[0]![0]!, c[0]![1]!, c[0]![2]!); out[0] = r[0]; out[1] = r[1]; out[2] = r[2]; out[3] = c[0]![3]!; });
      return { H: channel(hsv, 0, ctx.w, ctx.h), S: channel(hsv, 1, ctx.w, ctx.h), V: channel(hsv, 2, ctx.w, ctx.h), A: channel(hsv, 3, ctx.w, ctx.h) };
    },
  },
  combHSV: {
    label: 'Combine HSVA', group: 'Converter', inputs: [F('H', 0, 0, 1), F('S', 0, 0, 1), F('V', 0, 0, 1), F('A', 1, 0, 1)], outputs: [C('Image')],
    eval: (i, _o, ctx) => ({ Image: pix(ctx.w, ctx.h, [], [[i.H, 0], [i.S, 0], [i.V, 0], [i.A, 1]], (_c, v, out) => { const r = hsv2rgb(v[0]!, v[1]!, v[2]!); out[0] = r[0]; out[1] = r[1]; out[2] = r[2]; out[3] = v[3]!; }) }),
  },
};

// ---------------------------------------------------------------- evaluation

export interface CompGraph { nodes: CompNode[]; links: CompLink[] }
export interface EvalResult { composite: Img | null; viewer: Img | null; ms: number; errors: string[] }

function socketDefault(s: CSock, raw: CompValue | undefined): Val {
  const v = raw ?? s.def;
  if (s.type === 'float') return typeof v === 'number' ? v : Number(v) || 0;
  if (typeof v === 'string') return hexToLinear(v, 1);
  if (Array.isArray(v)) return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0, v.length > 3 ? Number(v[3]) : 1];
  return typeof v === 'number' ? v : [0, 0, 0, 1];
}

function optGetter(n: CompNode, d: CDef): Opt {
  const def = (name: string) => d.options?.find((o) => o.name === name)?.def;
  const raw = (name: string) => (name in n.values ? n.values[name] : def(name));
  return {
    raw,
    num: (name) => { const v = raw(name); return typeof v === 'number' ? v : Number(v) || 0; },
    str: (name) => { const v = raw(name); return typeof v === 'string' ? v : v === undefined ? '' : String(v); },
    bool: (name) => { const v = raw(name); return v === true || v === 'true'; },
  };
}

/** Evaluates the graph for one frame: the Composite output and the active (or last) Viewer. */
export function evaluate(g: CompGraph, ctx: EvalCtx, viewerId?: string): EvalResult {
  const t0 = performance.now();
  const memo = new Map<string, Record<string, Val>>();
  const errors: string[] = [];
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const visiting = new Set<string>();
  const inputsOf = (n: CompNode, d: CDef): { vals: Inputs; linked: Set<string> } => {
    const vals: Inputs = {};
    const linked = new Set<string>();
    for (const s of d.inputs) {
      const l = g.links.find((x) => x.to === n.id && x.in === s.name);
      if (l && byId.has(l.from)) {
        const out = run(byId.get(l.from)!);
        if (out && l.out in out) { vals[s.name] = out[l.out]; linked.add(s.name); continue; }
      }
      vals[s.name] = socketDefault(s, n.values[s.name]);
    }
    return { vals, linked };
  };
  const run = (n: CompNode): Record<string, Val> | null => {
    if (memo.has(n.id)) return memo.get(n.id)!;
    const d = COMP_DEFS[n.type];
    if (!d || visiting.has(n.id)) return null;
    visiting.add(n.id);
    const { vals, linked } = inputsOf(n, d);
    let res: Record<string, Val>;
    try {
      if (n.mute) {
        // bypass: the first input of each output's type
        res = {};
        for (const o of d.outputs) { const s = d.inputs.find((x) => x.type === o.type); res[o.name] = s ? vals[s.name]! : 0; }
      } else res = d.eval(vals, optGetter(n, d), ctx, linked);
    } catch (e) {
      errors.push(`${d.label}: ${e instanceof Error ? e.message : String(e)}`);
      res = {};
    }
    visiting.delete(n.id);
    memo.set(n.id, res);
    return res;
  };
  const outImage = (n: CompNode | undefined): Img | null => {
    if (!n) return null;
    const d = COMP_DEFS[n.type]!;
    const { vals, linked } = inputsOf(n, d);
    const im = as4(vals.Image, ctx.w, ctx.h);
    const useAlpha = n.type !== 'composite' || optGetter(n, d).bool('Use Alpha');
    const out = img4(ctx.w, ctx.h);
    out.d.set(im.d);
    if (linked.has('Alpha')) {
      const a = as1(vals.Alpha, ctx.w, ctx.h, 1);
      for (let i = 0; i < ctx.w * ctx.h; i++) out.d[i * 4 + 3] = a.d[i]!;
    }
    if (!useAlpha) for (let i = 0; i < ctx.w * ctx.h; i++) out.d[i * 4 + 3] = 1;
    return out;
  };
  const comp = g.nodes.find((n) => n.type === 'composite' && !n.mute);
  const viewers = g.nodes.filter((n) => n.type === 'viewer');
  const viewer = viewers.find((n) => n.id === viewerId) ?? viewers[viewers.length - 1];
  const composite = outImage(comp);
  const view = viewer ? outImage(viewer) : null;
  return { composite, viewer: view, ms: performance.now() - t0, errors };
}

/** Which sockets feed a node (for cycle checks in the editor). */
export function makesCycle(g: CompGraph, from: string, to: string): boolean {
  if (from === to) return true;
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const l of g.links) if (l.to === id) stack.push(l.from);
  }
  return false;
}

export const LUMA_W = LUMA;
