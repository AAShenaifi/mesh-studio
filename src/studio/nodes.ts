// Shader nodes (Blender-style): node definitions, a per-texel evaluator and a baker that turns a graph
// into texture maps (base colour, roughness / metalness, emission, normal from bump, alpha).
import { CanvasTexture, RepeatWrapping, SRGBColorSpace, NoColorSpace, type Texture } from 'three';
import type { NodeGraph, NodeType, ShaderNode, SocketValue, StudioTexture } from './types';
import { canvasOf, isLoading } from './textures';

export type SockType = 'color' | 'float' | 'vector';
export interface SockDef { name: string; type: SockType; def?: SocketValue; min?: number; max?: number }
export interface OptDef { name: string; choices: string[]; def: string }
export interface NodeDef {
  label: string;
  group: 'Input' | 'Texture' | 'Color' | 'Converter' | 'Vector' | 'Output';
  inputs: SockDef[];
  outputs: SockDef[];
  options?: OptDef[];
  /** Image node: needs a texture choice. */
  image?: boolean;
  ramp?: boolean;
}

const C = (name: string, def: [number, number, number] = [0.8, 0.8, 0.8]): SockDef => ({ name, type: 'color', def });
const F = (name: string, def = 0, min?: number, max?: number): SockDef => ({ name, type: 'float', def, min, max });
const V = (name: string, def: [number, number, number] = [0, 0, 0]): SockDef => ({ name, type: 'vector', def });

export const NODE_DEFS: Record<NodeType, NodeDef> = {
  output: {
    label: 'Principled BSDF', group: 'Output',
    inputs: [C('Base Color'), F('Metallic', 0, 0, 1), F('Roughness', 0.5, 0, 1), C('Emission', [0, 0, 0]), F('Emission Strength', 1, 0, 50), F('Alpha', 1, 0, 1), F('Bump', 0, 0, 1)],
    outputs: [],
    options: [{ name: 'Bump strength', choices: ['0.5', '1', '2', '4', '8'], def: '1' }],
  },
  value: { label: 'Value', group: 'Input', inputs: [F('Value', 0.5)], outputs: [F('Value')] },
  rgb: { label: 'RGB', group: 'Input', inputs: [C('Color', [0.6, 0.4, 0.8])], outputs: [C('Color')] },
  texcoord: { label: 'Texture Coordinate', group: 'Input', inputs: [], outputs: [V('UV')] },
  mapping: { label: 'Mapping', group: 'Vector', inputs: [V('Vector'), V('Location'), F('Rotation'), V('Scale', [1, 1, 1])], outputs: [V('Vector')] },
  image: { label: 'Image Texture', group: 'Texture', inputs: [V('Vector')], outputs: [C('Color'), F('Alpha')], image: true },
  checker: { label: 'Checker Texture', group: 'Texture', inputs: [V('Vector'), C('Color1', [0.8, 0.8, 0.8]), C('Color2', [0.2, 0.2, 0.2]), F('Scale', 5, 0)], outputs: [C('Color'), F('Fac')] },
  noise: { label: 'Noise Texture', group: 'Texture', inputs: [V('Vector'), F('Scale', 5, 0), F('Detail', 2, 0, 15), F('Roughness', 0.5, 0, 1), F('Distortion', 0, 0)], outputs: [F('Fac'), C('Color')] },
  voronoi: { label: 'Voronoi Texture', group: 'Texture', inputs: [V('Vector'), F('Scale', 5, 0), F('Randomness', 1, 0, 1)], outputs: [F('Distance'), C('Color')], options: [{ name: 'Feature', choices: ['F1', 'F2', 'Edge'], def: 'F1' }] },
  gradient: { label: 'Gradient Texture', group: 'Texture', inputs: [V('Vector')], outputs: [C('Color'), F('Fac')], options: [{ name: 'Type', choices: ['Linear', 'Quadratic', 'Diagonal', 'Radial', 'Spherical'], def: 'Linear' }] },
  wave: { label: 'Wave Texture', group: 'Texture', inputs: [V('Vector'), F('Scale', 5, 0), F('Distortion', 0), F('Detail', 2, 0, 15)], outputs: [C('Color'), F('Fac')], options: [{ name: 'Type', choices: ['Bands', 'Rings'], def: 'Bands' }, { name: 'Profile', choices: ['Sine', 'Saw', 'Triangle'], def: 'Sine' }] },
  brick: { label: 'Brick Texture', group: 'Texture', inputs: [V('Vector'), C('Color1', [0.7, 0.35, 0.25]), C('Color2', [0.55, 0.25, 0.18]), C('Mortar', [0.85, 0.82, 0.78]), F('Scale', 5, 0), F('Mortar Size', 0.03, 0, 0.2)], outputs: [C('Color'), F('Fac')] },
  mix: { label: 'Mix Color', group: 'Color', inputs: [F('Fac', 0.5, 0, 1), C('Color1', [0.5, 0.5, 0.5]), C('Color2', [0.5, 0.5, 0.5])], outputs: [C('Color')], options: [{ name: 'Blend', choices: ['Mix', 'Add', 'Multiply', 'Screen', 'Overlay', 'Subtract', 'Difference', 'Darken', 'Lighten'], def: 'Mix' }] },
  math: { label: 'Math', group: 'Converter', inputs: [F('A', 0.5), F('B', 0.5)], outputs: [F('Value')], options: [{ name: 'Operation', choices: ['Add', 'Subtract', 'Multiply', 'Divide', 'Power', 'Minimum', 'Maximum', 'Sine', 'Cosine', 'Absolute', 'Greater Than', 'Less Than', 'Round', 'Modulo', 'Smooth Step'], def: 'Add' }] },
  ramp: { label: 'Color Ramp', group: 'Converter', inputs: [F('Fac', 0.5, 0, 1)], outputs: [C('Color'), F('Alpha')], options: [{ name: 'Interpolation', choices: ['Linear', 'Constant', 'Ease'], def: 'Linear' }], ramp: true },
  invert: { label: 'Invert', group: 'Color', inputs: [F('Fac', 1, 0, 1), C('Color', [0, 0, 0])], outputs: [C('Color')] },
  hsv: { label: 'Hue/Saturation/Value', group: 'Color', inputs: [F('Hue', 0.5, 0, 1), F('Saturation', 1, 0, 2), F('Value', 1, 0, 2), F('Fac', 1, 0, 1), C('Color')], outputs: [C('Color')] },
  bright: { label: 'Brightness/Contrast', group: 'Color', inputs: [C('Color'), F('Bright', 0, -1, 1), F('Contrast', 0, -1, 1)], outputs: [C('Color')] },
  separate: { label: 'Separate RGB', group: 'Converter', inputs: [C('Color')], outputs: [F('R'), F('G'), F('B')] },
  combine: { label: 'Combine RGB', group: 'Converter', inputs: [F('R'), F('G'), F('B')], outputs: [C('Color')] },
};

// ------------------------------------------------------------------ noise

const P = new Uint8Array(512);
{
  const p = Array.from({ length: 256 }, (_, i) => i);
  let s = 1337;
  for (let i = 255; i > 0; i--) { s = (s * 16807) % 2147483647; const j = s % (i + 1); [p[i], p[j]] = [p[j]!, p[i]!]; }
  for (let i = 0; i < 512; i++) P[i] = p[i & 255]!;
}
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const grad = (h: number, x: number, y: number, z: number) => {
  const u = h < 8 ? x : y, v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
};
/** Classic 3D Perlin noise in [-1, 1]. */
export function perlin(x: number, y: number, z: number): number {
  const X = Math.floor(x) & 255, Y = Math.floor(y) & 255, Z = Math.floor(z) & 255;
  x -= Math.floor(x); y -= Math.floor(y); z -= Math.floor(z);
  const u = fade(x), v = fade(y), w = fade(z);
  const A = P[X]! + Y, AA = P[A]! + Z, AB = P[A + 1]! + Z, B = P[X + 1]! + Y, BA = P[B]! + Z, BB = P[B + 1]! + Z;
  const l = (a: number, b: number, t: number) => a + t * (b - a);
  return l(
    l(l(grad(P[AA]! & 15, x, y, z), grad(P[BA]! & 15, x - 1, y, z), u), l(grad(P[AB]! & 15, x, y - 1, z), grad(P[BB]! & 15, x - 1, y - 1, z), u), v),
    l(l(grad(P[AA + 1]! & 15, x, y, z - 1), grad(P[BA + 1]! & 15, x - 1, y, z - 1), u), l(grad(P[AB + 1]! & 15, x, y - 1, z - 1), grad(P[BB + 1]! & 15, x - 1, y - 1, z - 1), u), v),
    w,
  );
}
function fbm(x: number, y: number, z: number, detail: number, rough: number): number {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  const oct = Math.max(0, Math.min(15, detail));
  for (let i = 0; i <= Math.floor(oct); i++) {
    const w = i === Math.floor(oct) && oct % 1 ? oct % 1 : 1;
    sum += perlin(x * freq, y * freq, z * freq) * amp * w;
    norm += amp * w;
    amp *= rough;
    freq *= 2;
  }
  return 0.5 + 0.5 * (sum / (norm || 1)) * 1.4;
}
const hash3 = (x: number, y: number, z: number, k: number) => {
  let h = (x * 374761393 + y * 668265263 + z * 1274126177 + k * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
function voronoi(x: number, y: number, rnd: number): { f1: number; f2: number; cell: [number, number, number] } {
  const xi = Math.floor(x), yi = Math.floor(y);
  let f1 = 9, f2 = 9;
  let cell: [number, number, number] = [0, 0, 0];
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = xi + i, cy = yi + j;
    const px = cx + 0.5 + (hash3(cx, cy, 0, 1) - 0.5) * rnd, py = cy + 0.5 + (hash3(cx, cy, 0, 2) - 0.5) * rnd;
    const d = Math.hypot(px - x, py - y);
    if (d < f1) { f2 = f1; f1 = d; cell = [hash3(cx, cy, 0, 3), hash3(cx, cy, 0, 4), hash3(cx, cy, 0, 5)]; } else if (d < f2) f2 = d;
  }
  return { f1, f2, cell };
}

// ------------------------------------------------------------------ evaluation

type Val = number | [number, number, number];
const asF = (v: Val): number => (typeof v === 'number' ? v : (v[0] + v[1] + v[2]) / 3);
const asC = (v: Val): [number, number, number] => (typeof v === 'number' ? [v, v, v] : v);
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const hexToRgb = (h: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(h);
  const n = m ? parseInt(m[1]!, 16) : 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
export const rgbToHex = (c: [number, number, number]) => `#${c.map((x) => Math.round(clamp01(x) * 255).toString(16).padStart(2, '0')).join('')}`;

function rgb2hsv([r, g, b]: [number, number, number]): [number, number, number] {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [((h / 6) + 1) % 1, mx ? d / mx : 0, mx];
}
function hsv2rgb([h, s, v]: [number, number, number]): [number, number, number] {
  const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  switch (((i % 6) + 6) % 6) { case 0: return [v, t, p]; case 1: return [q, v, p]; case 2: return [p, v, t]; case 3: return [p, q, v]; case 4: return [t, p, v]; default: return [v, p, q]; }
}

interface Images { get(id: string): { data: Uint8ClampedArray; w: number; h: number } | null }

/** Compiles the graph into a function of (u, v) → named output socket values of the output node. */
export function compile(graph: NodeGraph, images: Images) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const linkTo = new Map(graph.links.map((l) => [`${l.to}:${l.in}`, l]));
  let U = 0, Vv = 0;
  const memo = new Map<string, Val>();
  const input = (n: ShaderNode, name: string, def: SockDef): Val => {
    const l = linkTo.get(`${n.id}:${name}`);
    if (l) {
      const src = byId.get(l.from);
      if (src) return out(src, l.out);
    }
    const v = n.values[name] as SocketValue | undefined;
    if (typeof v === 'string') return hexToRgb(v);
    if (v !== undefined) return v as Val;
    if (name === 'Vector' && !l) return [U, Vv, 0];
    return (def.def as Val) ?? 0;
  };
  const out = (n: ShaderNode, name: string): Val => {
    const key = `${n.id}:${name}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const d = NODE_DEFS[n.type];
    const I = (nm: string) => input(n, nm, d.inputs.find((x) => x.name === nm) ?? { name: nm, type: 'float', def: 0 });
    const opt = (nm: string) => String(n.values[nm] ?? d.options?.find((o) => o.name === nm)?.def ?? '');
    let res: Record<string, Val> = {};
    switch (n.type) {
      case 'value': res = { Value: asF(I('Value')) }; break;
      case 'rgb': res = { Color: asC(I('Color')) }; break;
      case 'texcoord': res = { UV: [U, Vv, 0] }; break;
      case 'mapping': {
        const v = asC(I('Vector')), loc = asC(I('Location')), sc = asC(I('Scale')), a = (asF(I('Rotation')) * Math.PI) / 180;
        const x = v[0] * sc[0], y = v[1] * sc[1];
        res = { Vector: [x * Math.cos(a) - y * Math.sin(a) + loc[0], x * Math.sin(a) + y * Math.cos(a) + loc[1], v[2] * sc[2] + loc[2]] };
        break;
      }
      case 'image': {
        const v = asC(I('Vector'));
        const img = images.get(String(n.values.image ?? ''));
        if (!img) { res = { Color: [1, 0, 1], Alpha: 1 }; break; }
        const x = Math.min(img.w - 1, Math.floor((((v[0] % 1) + 1) % 1) * img.w));
        const y = Math.min(img.h - 1, Math.floor((1 - (((v[1] % 1) + 1) % 1)) * img.h));
        const i = (y * img.w + x) * 4;
        // sRGB → linear-ish working space kept simple: colours stay in display space
        res = { Color: [img.data[i]! / 255, img.data[i + 1]! / 255, img.data[i + 2]! / 255], Alpha: img.data[i + 3]! / 255 };
        break;
      }
      case 'checker': {
        const v = asC(I('Vector')), s = asF(I('Scale'));
        const k = (Math.floor(v[0] * s) + Math.floor(v[1] * s) + Math.floor(v[2] * s)) & 1;
        res = { Color: k ? asC(I('Color2')) : asC(I('Color1')), Fac: k };
        break;
      }
      case 'noise': {
        const v = asC(I('Vector')), s = asF(I('Scale')), dist = asF(I('Distortion'));
        let x = v[0] * s, y = v[1] * s, z = v[2] * s;
        if (dist) { x += perlin(x + 13.1, y, z) * dist; y += perlin(x, y + 7.7, z) * dist; }
        const det = asF(I('Detail')), r = asF(I('Roughness'));
        const f = fbm(x, y, z, det, r);
        res = { Fac: f, Color: [f, fbm(x + 31.4, y, z, det, r), fbm(x, y + 47.2, z, det, r)] };
        break;
      }
      case 'voronoi': {
        const v = asC(I('Vector')), s = asF(I('Scale'));
        const r = voronoi(v[0] * s, v[1] * s, asF(I('Randomness')));
        const feat = opt('Feature');
        res = { Distance: feat === 'F2' ? r.f2 : feat === 'Edge' ? r.f2 - r.f1 : r.f1, Color: r.cell };
        break;
      }
      case 'gradient': {
        const v = asC(I('Vector'));
        const t = opt('Type');
        const x = v[0], y = v[1];
        const f = t === 'Quadratic' ? clamp01(x) ** 2 : t === 'Diagonal' ? (x + y) / 2 : t === 'Radial' ? Math.atan2(y - 0.5, x - 0.5) / (2 * Math.PI) + 0.5 : t === 'Spherical' ? clamp01(1 - Math.hypot(x - 0.5, y - 0.5) * 2) : x;
        res = { Color: [clamp01(f), clamp01(f), clamp01(f)], Fac: clamp01(f) };
        break;
      }
      case 'wave': {
        const v = asC(I('Vector')), s = asF(I('Scale'));
        let p = opt('Type') === 'Rings' ? Math.hypot(v[0] - 0.5, v[1] - 0.5) * s * 20 : (v[0] + v[1]) * s * 10;
        const dist = asF(I('Distortion'));
        if (dist) p += dist * (fbm(v[0] * s, v[1] * s, 0, asF(I('Detail')), 0.5) * 2 - 1);
        const prof = opt('Profile');
        const f = prof === 'Saw' ? ((p / (2 * Math.PI)) % 1 + 1) % 1 : prof === 'Triangle' ? Math.abs(((p / Math.PI) % 2 + 2) % 2 - 1) : 0.5 + 0.5 * Math.sin(p);
        res = { Color: [f, f, f], Fac: f };
        break;
      }
      case 'brick': {
        const v = asC(I('Vector')), s = asF(I('Scale')), m = asF(I('Mortar Size'));
        const bw = 1 / s, bh = bw / 2;
        const row = Math.floor(v[1] / bh);
        const x = v[0] / bw + (row % 2 ? 0.5 : 0);
        const fx = x - Math.floor(x), fy = v[1] / bh - row;
        const mortar = fx < m * s || fx > 1 - m * s || fy < m * s * 2 || fy > 1 - m * s * 2;
        const tint = hash3(Math.floor(x), row, 0, 9);
        const c1 = asC(I('Color1')), c2 = asC(I('Color2'));
        res = { Color: mortar ? asC(I('Mortar')) : [c1[0] + (c2[0] - c1[0]) * tint, c1[1] + (c2[1] - c1[1]) * tint, c1[2] + (c2[2] - c1[2]) * tint], Fac: mortar ? 1 : 0 };
        break;
      }
      case 'mix': {
        const f = clamp01(asF(I('Fac'))), a = asC(I('Color1')), b = asC(I('Color2'));
        const op = opt('Blend');
        const bl = (x: number, y: number) => {
          switch (op) {
            case 'Add': return x + y;
            case 'Multiply': return x * y;
            case 'Screen': return 1 - (1 - x) * (1 - y);
            case 'Overlay': return x < 0.5 ? 2 * x * y : 1 - 2 * (1 - x) * (1 - y);
            case 'Subtract': return x - y;
            case 'Difference': return Math.abs(x - y);
            case 'Darken': return Math.min(x, y);
            case 'Lighten': return Math.max(x, y);
            default: return y;
          }
        };
        res = { Color: [a[0] + (bl(a[0], b[0]) - a[0]) * f, a[1] + (bl(a[1], b[1]) - a[1]) * f, a[2] + (bl(a[2], b[2]) - a[2]) * f] };
        break;
      }
      case 'math': {
        const a = asF(I('A')), b = asF(I('B'));
        const op = opt('Operation');
        const r = op === 'Subtract' ? a - b : op === 'Multiply' ? a * b : op === 'Divide' ? (b ? a / b : 0) : op === 'Power' ? Math.pow(Math.abs(a), b) : op === 'Minimum' ? Math.min(a, b) : op === 'Maximum' ? Math.max(a, b)
          : op === 'Sine' ? Math.sin(a) : op === 'Cosine' ? Math.cos(a) : op === 'Absolute' ? Math.abs(a) : op === 'Greater Than' ? (a > b ? 1 : 0) : op === 'Less Than' ? (a < b ? 1 : 0) : op === 'Round' ? Math.round(a) : op === 'Modulo' ? (b ? a % b : 0)
          : op === 'Smooth Step' ? (() => { const t = clamp01(a / (b || 1)); return t * t * (3 - 2 * t); })() : a + b;
        res = { Value: r };
        break;
      }
      case 'ramp': {
        const f = clamp01(asF(I('Fac')));
        const stops = ((n.values.stops as Array<{ pos: number; color: string }> | undefined) ?? [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }]).slice().sort((a, b) => a.pos - b.pos);
        const interp = opt('Interpolation');
        let c: [number, number, number] = hexToRgb(stops[0]!.color);
        if (f >= stops[stops.length - 1]!.pos) c = hexToRgb(stops[stops.length - 1]!.color);
        else for (let i = 0; i + 1 < stops.length; i++) {
          const a = stops[i]!, b = stops[i + 1]!;
          if (f >= a.pos && f <= b.pos) {
            let t = b.pos > a.pos ? (f - a.pos) / (b.pos - a.pos) : 0;
            if (interp === 'Constant') t = 0;
            if (interp === 'Ease') t = t * t * (3 - 2 * t);
            const A = hexToRgb(a.color), B = hexToRgb(b.color);
            c = [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t];
            break;
          }
        }
        res = { Color: c, Alpha: 1 };
        break;
      }
      case 'invert': {
        const f = clamp01(asF(I('Fac'))), c = asC(I('Color'));
        res = { Color: [c[0] + (1 - 2 * c[0]) * f, c[1] + (1 - 2 * c[1]) * f, c[2] + (1 - 2 * c[2]) * f] };
        break;
      }
      case 'hsv': {
        const c = asC(I('Color')), f = clamp01(asF(I('Fac')));
        const [h, s, v] = rgb2hsv([clamp01(c[0]), clamp01(c[1]), clamp01(c[2])]);
        const o = hsv2rgb([(h + asF(I('Hue')) - 0.5 + 1) % 1, clamp01(s * asF(I('Saturation'))), v * asF(I('Value'))]);
        res = { Color: [c[0] + (o[0] - c[0]) * f, c[1] + (o[1] - c[1]) * f, c[2] + (o[2] - c[2]) * f] };
        break;
      }
      case 'bright': {
        const c = asC(I('Color')), br = asF(I('Bright')), ct = asF(I('Contrast'));
        const a = 1 + ct, b = br - ct * 0.5;
        res = { Color: [c[0] * a + b, c[1] * a + b, c[2] * a + b] };
        break;
      }
      case 'separate': { const c = asC(I('Color')); res = { R: c[0], G: c[1], B: c[2] }; break; }
      case 'combine': res = { Color: [asF(I('R')), asF(I('G')), asF(I('B'))] }; break;
      case 'output': res = {}; break;
    }
    for (const [k, v] of Object.entries(res)) memo.set(`${n.id}:${k}`, v);
    return res[name] ?? 0;
  };
  const outNode = graph.nodes.find((n) => n.type === 'output');
  return (u: number, v: number) => {
    U = u; Vv = v;
    memo.clear();
    if (!outNode) return null;
    const d = NODE_DEFS.output;
    const I = (nm: string) => input(outNode, nm, d.inputs.find((x) => x.name === nm)!);
    return {
      base: asC(I('Base Color')),
      metal: clamp01(asF(I('Metallic'))),
      rough: clamp01(asF(I('Roughness'))),
      emis: asC(I('Emission')),
      emisK: Math.max(0, asF(I('Emission Strength'))),
      alpha: clamp01(asF(I('Alpha'))),
      bump: asF(I('Bump')),
    };
  };
}

// ------------------------------------------------------------------ baking

export interface BakedMaps {
  map: Texture;
  rmMap: Texture;
  emissiveMap: Texture | null;
  normalMap: Texture | null;
  emissiveStrength: number;
  transparent: boolean;
  /** For tests / previews. */
  canvases: { color: HTMLCanvasElement; rm: HTMLCanvasElement };
}

const bakeCache = new Map<string, BakedMaps>();
const keyOf = (g: NodeGraph, tex: StudioTexture[]) => JSON.stringify(g) + '|' + tex.map((t) => `${t.id}:${t.data.length}:${t.data.slice(-24)}`).join(',');

/** The graph's image nodes are ready when every referenced texture is loaded. */
export function imagesReady(g: NodeGraph, textures: StudioTexture[]) {
  return g.nodes.filter((n) => n.type === 'image').every((n) => { const t = textures.find((x) => x.id === n.values.image); return !t || (canvasOf(t), !isLoading(t.id)); });
}

/** Bakes the graph to maps (cached by graph + images). */
export function bakeGraph(g: NodeGraph, textures: StudioTexture[]): BakedMaps {
  const key = keyOf(g, textures);
  const hit = bakeCache.get(key);
  if (hit) return hit;
  const S = Math.max(16, Math.min(2048, g.size || 512));
  const imgs = new Map<string, { data: Uint8ClampedArray; w: number; h: number }>();
  const images: Images = {
    get: (id) => {
      const c = imgs.get(id);
      if (c) return c;
      const t = textures.find((x) => x.id === id);
      if (!t) return null;
      const cv = canvasOf(t);
      const d = { data: cv.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height };
      imgs.set(id, d);
      return d;
    },
  };
  const f = compile(g, images);
  const mk = () => { const c = document.createElement('canvas'); c.width = S; c.height = S; c.getContext('2d', { willReadFrequently: true }); return c; };
  const cCol = mk(), cRm = mk(), cEm = mk(), cNm = mk();
  const col = new ImageData(S, S), rm = new ImageData(S, S), em = new ImageData(S, S);
  const height = new Float32Array(S * S);
  let anyEmis = false, anyAlpha = false, anyBump = false, emK = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const r = f((x + 0.5) / S, 1 - (y + 0.5) / S);
    if (!r) continue;
    const i = (y * S + x) * 4;
    col.data[i] = clamp01(r.base[0]) * 255; col.data[i + 1] = clamp01(r.base[1]) * 255; col.data[i + 2] = clamp01(r.base[2]) * 255; col.data[i + 3] = r.alpha * 255;
    rm.data[i] = 255; rm.data[i + 1] = r.rough * 255; rm.data[i + 2] = r.metal * 255; rm.data[i + 3] = 255;
    const e = r.emis;
    if (e[0] + e[1] + e[2] > 0.001 && r.emisK > 0) anyEmis = true;
    emK = Math.max(emK, r.emisK);
    em.data[i] = clamp01(e[0]) * 255; em.data[i + 1] = clamp01(e[1]) * 255; em.data[i + 2] = clamp01(e[2]) * 255; em.data[i + 3] = 255;
    if (r.alpha < 0.999) anyAlpha = true;
    height[y * S + x] = r.bump;
    if (r.bump) anyBump = true;
  }
  cCol.getContext('2d')!.putImageData(col, 0, 0);
  cRm.getContext('2d')!.putImageData(rm, 0, 0);
  if (anyEmis) cEm.getContext('2d')!.putImageData(em, 0, 0);
  if (anyBump) {
    // normal map from the bump height (central differences, tangent space)
    const k = Number(g.nodes.find((n) => n.type === 'output')?.values['Bump strength'] ?? 1) * 4;
    const nm = new ImageData(S, S);
    const h = (x: number, y: number) => height[((y + S) % S) * S + ((x + S) % S)]!;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * k, dy = (h(x, y - 1) - h(x, y + 1)) * k;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * S + x) * 4;
      nm.data[i] = ((-dx / l) * 0.5 + 0.5) * 255; nm.data[i + 1] = ((-dy / l) * 0.5 + 0.5) * 255; nm.data[i + 2] = ((1 / l) * 0.5 + 0.5) * 255; nm.data[i + 3] = 255;
    }
    cNm.getContext('2d')!.putImageData(nm, 0, 0);
  }
  const tex = (c: HTMLCanvasElement, srgb: boolean) => { const t = new CanvasTexture(c); t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace; t.wrapS = t.wrapT = RepeatWrapping; t.anisotropy = 4; return t; };
  const out: BakedMaps = {
    map: tex(cCol, true),
    rmMap: tex(cRm, false),
    emissiveMap: anyEmis ? tex(cEm, true) : null,
    normalMap: anyBump ? tex(cNm, false) : null,
    emissiveStrength: emK,
    transparent: anyAlpha,
    canvases: { color: cCol, rm: cRm },
  };
  if (bakeCache.size > 24) { const first = bakeCache.keys().next().value; if (first !== undefined) { bakeCache.get(first)?.map.dispose(); bakeCache.delete(first); } }
  bakeCache.set(key, out);
  return out;
}

let nid = 0;
export const nodeId = () => `n${Date.now().toString(36)}${(nid++).toString(36)}`;

/** Starting graph: a Principled BSDF fed by the material's colour (Blender's default). */
export function defaultGraph(color: string, metal: number, rough: number): NodeGraph {
  const out: ShaderNode = { id: nodeId(), type: 'output', x: 420, y: 60, values: { 'Base Color': color, Metallic: metal, Roughness: rough } };
  return { nodes: [out], links: [], size: 512 };
}

/** Does connecting a → b make a loop? */
export function makesCycle(g: NodeGraph, from: string, to: string): boolean {
  const next = new Map<string, string[]>();
  for (const l of g.links) next.set(l.from, [...(next.get(l.from) ?? []), l.to]);
  const stack = [to];
  const seen = new Set<string>();
  while (stack.length) {
    const n = stack.pop()!;
    if (n === from) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(next.get(n) ?? []));
  }
  return false;
}
