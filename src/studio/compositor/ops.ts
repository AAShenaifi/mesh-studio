// Image filters used by the compositor nodes: separable blurs, depth-of-field, glare, lens distortion,
// 3×3 filters, edge-aware denoise, keying and geometric transforms. Pure functions on float images.
import { as1, as4, clamp01, img1, img4, LUMA, sample4, type Img } from './image';

// ---------------------------------------------------------------- blur

function gaussKernel(radius: number): Float32Array {
  const r = Math.max(0, Math.ceil(radius));
  const k = new Float32Array(2 * r + 1);
  if (r === 0) { k[0] = 1; return k; }
  const sigma = Math.max(radius / 3, 0.3);
  let s = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k[i + r] = v; s += v; }
  for (let i = 0; i < k.length; i++) k[i]! /= s;
  return k;
}

/** 1-D convolution along x (dir 0) or y (dir 1) with edge clamping; works for 1 or 4 channels. */
function convolve1D(src: Img, k: Float32Array, dir: 0 | 1): Img {
  const { w, h, ch } = src;
  const r = (k.length - 1) / 2;
  const out: Img = { w, h, ch, d: new Float32Array(src.d.length) };
  const s = src.d, o = out.d;
  const len = dir === 0 ? w : h, lines = dir === 0 ? h : w;
  const stride = dir === 0 ? ch : w * ch;
  const lineStride = dir === 0 ? w * ch : ch;
  for (let l = 0; l < lines; l++) {
    const base = l * lineStride;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < ch; c++) {
        let acc = 0;
        for (let j = -r; j <= r; j++) {
          let p = i + j;
          if (p < 0) p = 0; else if (p >= len) p = len - 1;
          acc += s[base + p * stride + c]! * k[j + r]!;
        }
        o[base + i * stride + c] = acc;
      }
    }
  }
  return out;
}

/** Box blur along one axis with a running sum (O(n) whatever the radius). */
function box1D(src: Img, radius: number, dir: 0 | 1): Img {
  const { w, h, ch } = src;
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return src;
  const out: Img = { w, h, ch, d: new Float32Array(src.d.length) };
  const s = src.d, o = out.d;
  const len = dir === 0 ? w : h, lines = dir === 0 ? h : w;
  const stride = dir === 0 ? ch : w * ch;
  const lineStride = dir === 0 ? w * ch : ch;
  const n = 2 * r + 1;
  const at = (base: number, p: number, c: number) => s[base + (p < 0 ? 0 : p >= len ? len - 1 : p) * stride + c]!;
  for (let l = 0; l < lines; l++) {
    const base = l * lineStride;
    for (let c = 0; c < ch; c++) {
      let acc = 0;
      for (let j = -r; j <= r; j++) acc += at(base, j, c);
      for (let i = 0; i < len; i++) {
        o[base + i * stride + c] = acc / n;
        acc += at(base, i + r + 1, c) - at(base, i - r, c);
      }
    }
  }
  return out;
}

export function blur(src: Img, sx: number, sy: number, type: string): Img {
  if (type === 'Box') return box1D(box1D(src, sx, 0), sy, 1);
  // Fast Gaussian: three box passes (≈ gaussian, O(n))
  if (type === 'Fast Gaussian') {
    let o = src;
    for (let i = 0; i < 3; i++) o = box1D(box1D(o, sx / 3, 0), sy / 3, 1);
    return o;
  }
  let o = src;
  if (sx > 0) o = convolve1D(o, gaussKernel(sx), 0);
  if (sy > 0) o = convolve1D(o, gaussKernel(sy), 1);
  return o;
}

/** Directional blur along (dx, dy) in px, `steps` taps (Directional Blur node / motion streaks). */
export function directionalBlur(src: Img, dx: number, dy: number, steps: number): Img {
  const s4 = as4(src, src.w, src.h);
  const o = img4(src.w, src.h);
  const n = Math.max(1, Math.round(steps));
  const tmp = [0, 0, 0, 0];
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let i = 0; i <= n; i++) {
        const t = i / n - 0.5;
        sample4(s4, x + 0.5 + dx * t, y + 0.5 + dy * t, tmp, 0, true);
        r += tmp[0]!; g += tmp[1]!; b += tmp[2]!; a += tmp[3]!;
      }
      const p = (y * src.w + x) * 4;
      o.d[p] = r / (n + 1); o.d[p + 1] = g / (n + 1); o.d[p + 2] = b / (n + 1); o.d[p + 3] = a / (n + 1);
    }
  }
  return o;
}

// ---------------------------------------------------------------- depth of field

export interface DefocusOpts {
  fStop: number;
  /** Focus distance (scene units = mm). */
  focus: number;
  /** Lens focal length (mm) and sensor width (mm). */
  lens: number;
  sensor: number;
  maxBlur: number;
  /** Multiplies the circle of confusion. */
  scale: number;
}

/** Circle-of-confusion radius in pixels for a depth (thin lens). */
export function cocRadius(z: number, o: DefocusOpts, width: number): number {
  if (!(z > 0) || z >= 1e9) z = 1e9;
  const f = o.lens;
  const A = f / Math.max(0.1, o.fStop);
  const fd = Math.max(f * 1.001, o.focus);
  const cocMm = (A * f * Math.abs(z - fd)) / (z * (fd - f));
  return Math.min(o.maxBlur, ((cocMm / o.sensor) * width * o.scale) / 2);
}

/**
 * Depth-of-field from the Z pass: the image is blurred at a ladder of radii (disc-like, two box
 * passes each) and every pixel takes the blur matching its own circle of confusion.
 */
export function defocus(src: Img, z: Img, o: DefocusOpts): { image: Img; coc: Img } {
  const { w, h } = src;
  const s4 = as4(src, w, h);
  const zz = as1(z, w, h).d;
  const coc = img1(w, h);
  let maxR = 0;
  for (let i = 0; i < w * h; i++) { const r = cocRadius(zz[i]!, o, w); coc.d[i] = r; if (r > maxR) maxR = r; }
  const levels = [0];
  for (let r = 1; r < maxR * 1.5 + 1; r = r < 4 ? r + 1 : Math.ceil(r * 1.5)) levels.push(r);
  const blurred: Img[] = levels.map((r) => (r === 0 ? s4 : box1D(box1D(box1D(box1D(s4, r * 0.7, 0), r * 0.7, 1), r * 0.5, 0), r * 0.5, 1)));
  const out = img4(w, h);
  for (let i = 0; i < w * h; i++) {
    const r = coc.d[i]!;
    let li = 0;
    while (li < levels.length - 1 && levels[li + 1]! <= r) li++;
    const a = levels[li]!, b = levels[Math.min(li + 1, levels.length - 1)]!;
    const t = b > a ? Math.min(1, (r - a) / (b - a)) : 0;
    const A = blurred[li]!.d, B = blurred[Math.min(li + 1, levels.length - 1)]!.d;
    for (let k = 0; k < 4; k++) out.d[i * 4 + k] = A[i * 4 + k]! * (1 - t) + B[i * 4 + k]! * t;
  }
  return { image: out, coc };
}

// ---------------------------------------------------------------- glare

export interface GlareOpts {
  type: string;
  threshold: number;
  mix: number;
  size: number;
  streaks: number;
  angle: number;
  fade: number;
  quality: number;
}

/** Bright parts above the threshold (only the energy above it). */
export function highlights(src: Img, threshold: number): { img: Img; any: boolean } {
  const o = img4(src.w, src.h);
  let any = false;
  for (let i = 0; i < src.w * src.h; i++) {
    const r = src.d[i * 4]!, g = src.d[i * 4 + 1]!, b = src.d[i * 4 + 2]!;
    const L = LUMA[0] * r + LUMA[1] * g + LUMA[2] * b;
    if (L > threshold && L > 0) {
      const k = (L - threshold) / L;
      o.d[i * 4] = r * k; o.d[i * 4 + 1] = g * k; o.d[i * 4 + 2] = b * k; o.d[i * 4 + 3] = 1;
      any = true;
    }
  }
  return { img: o, any };
}

function streak(hl: Img, dx: number, dy: number, iterations: number, fade: number): Img {
  let cur = hl;
  const tmp = [0, 0, 0, 0];
  for (let it = 0; it < iterations; it++) {
    const step = Math.pow(4, it);
    const nxt = img4(hl.w, hl.h);
    for (let y = 0; y < hl.h; y++) {
      for (let x = 0; x < hl.w; x++) {
        const p = (y * hl.w + x) * 4;
        let r = cur.d[p]!, g = cur.d[p + 1]!, b = cur.d[p + 2]!;
        let wsum = 1;
        for (let k = 1; k <= 3; k++) {
          const f = Math.pow(fade, k * step);
          sample4(cur, x + 0.5 + dx * k * step, y + 0.5 + dy * k * step, tmp, 0);
          r += tmp[0]! * f; g += tmp[1]! * f; b += tmp[2]! * f;
          wsum += f;
        }
        nxt.d[p] = r / wsum * (1 + 0.5 * it); nxt.d[p + 1] = g / wsum * (1 + 0.5 * it); nxt.d[p + 2] = b / wsum * (1 + 0.5 * it); nxt.d[p + 3] = 1;
      }
    }
    cur = nxt;
  }
  return cur;
}

export function glare(src: Img, o: GlareOpts): { image: Img; glare: Img } {
  const s4 = as4(src, src.w, src.h);
  const { img: hl, any } = highlights(s4, o.threshold);
  let g = img4(src.w, src.h);
  if (any) {
    if (o.type === 'Streaks' || o.type === 'Simple Star') {
      const dirs: Array<[number, number]> = [];
      if (o.type === 'Simple Star') { dirs.push([1, 0], [-1, 0], [0, 1], [0, -1]); }
      else {
        const n = Math.max(2, Math.round(o.streaks));
        for (let i = 0; i < n; i++) { const a = (o.angle * Math.PI) / 180 + (i * 2 * Math.PI) / n; dirs.push([Math.cos(a), Math.sin(a)]); }
      }
      const iters = Math.max(1, Math.min(5, Math.round(o.quality)));
      for (const [dx, dy] of dirs) {
        const s = streak(hl, dx, dy, iters, o.fade);
        for (let i = 0; i < g.d.length; i++) g.d[i]! += s.d[i]! / dirs.length * 2;
      }
    } else {
      // Bloom / Fog Glow: a sum of widening gaussians (radius doubles each level)
      const levels = o.type === 'Fog Glow' ? 4 : 6;
      const base = Math.max(1, Math.pow(2, o.size - 6) * 2);
      let sumW = 0;
      for (let l = 0; l < levels; l++) {
        const r = base * Math.pow(2, l);
        const b = blur(hl, r, r, 'Fast Gaussian');
        const wgt = o.type === 'Fog Glow' ? 1 / (l + 1) : 1;
        sumW += wgt;
        for (let i = 0; i < g.d.length; i++) g.d[i]! += b.d[i]! * wgt;
      }
      for (let i = 0; i < g.d.length; i++) g.d[i]! /= sumW;
    }
  }
  for (let i = 3; i < g.d.length; i += 4) g.d[i] = 1;
  // Blender's mix: −1 image only, 0 image + glare, 1 glare only
  const value = 0.5 + 0.5 * Math.max(-1, Math.min(1, o.mix));
  const mf = 2 - 2 * Math.abs(value - 0.5);
  const out = img4(src.w, src.h);
  for (let i = 0; i < src.w * src.h; i++) {
    for (let k = 0; k < 3; k++) {
      const a = s4.d[i * 4 + k]!, b = g.d[i * 4 + k]!;
      out.d[i * 4 + k] = any ? mf * Math.max(a + value * (b - a), 0) : a;
    }
    out.d[i * 4 + 3] = s4.d[i * 4 + 3]!;
  }
  if (!any) g = img4(src.w, src.h);
  return { image: out, glare: g };
}

// ---------------------------------------------------------------- lens distortion

export function lensDistortion(src: Img, k: number, dispersion: number, fit: boolean): Img {
  const s4 = as4(src, src.w, src.h);
  const { w, h } = src;
  const out = img4(w, h);
  const ks = [k + dispersion * 0.2, k, k - dispersion * 0.2];
  const half = Math.hypot(w, h) / 2;
  const tmp = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ux = (x + 0.5 - w / 2) / half, uy = (y + 0.5 - h / 2) / half;
      const r2 = ux * ux + uy * uy;
      const p = (y * w + x) * 4;
      let alpha = 0;
      for (let c = 0; c < 3; c++) {
        const kc = ks[c]!;
        const scale = fit && kc < 0 ? 1 / (1 + kc) : 1;
        const f = (1 + kc * r2) / scale;
        const sx = ux * f * half + w / 2, sy = uy * f * half + h / 2;
        sample4(s4, sx, sy, tmp, 0);
        out.d[p + c] = tmp[c]!;
        alpha += tmp[3]! / 3;
      }
      out.d[p + 3] = alpha;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 3×3 filters

const KERNELS: Record<string, number[]> = {
  Soften: [1, 2, 1, 2, 4, 2, 1, 2, 1].map((v) => v / 16),
  Sharpen: [-1, -1, -1, -1, 9, -1, -1, -1, -1],
  'Sharpen Diamond': [0, -1, 0, -1, 5, -1, 0, -1, 0],
  Laplace: [-1 / 8, -1 / 8, -1 / 8, -1 / 8, 1, -1 / 8, -1 / 8, -1 / 8, -1 / 8],
  Shadow: [1, 2, 1, 0, 1, 0, -1, -2, -1],
  Sobel: [1, 2, 1, 0, 0, 0, -1, -2, -1],
  Prewitt: [1, 1, 1, 0, 0, 0, -1, -1, -1],
  Kirsch: [5, 5, 5, -3, 0, -3, -3, -3, -3],
};
export const FILTER_TYPES = Object.keys(KERNELS);

export function filter3(src: Img, type: string, fac: Float32Array | number): Img {
  const s = as4(src, src.w, src.h);
  const { w, h } = s;
  const K = KERNELS[type] ?? KERNELS.Soften!;
  const edge = type === 'Sobel' || type === 'Prewitt' || type === 'Kirsch';
  const out = img4(w, h);
  const at = (x: number, y: number, c: number) => s.d[((y < 0 ? 0 : y >= h ? h - 1 : y) * w + (x < 0 ? 0 : x >= w ? w - 1 : x)) * 4 + c]!;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const f = typeof fac === 'number' ? fac : fac[y * w + x]!;
      for (let c = 0; c < 3; c++) {
        let gx = 0, gy = 0;
        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            const v = at(x + i, y + j, c);
            gx += v * K[(j + 1) * 3 + (i + 1)]!;
            if (edge) gy += v * K[(i + 1) * 3 + (j + 1)]!;
          }
        }
        const filtered = edge ? Math.sqrt(gx * gx + gy * gy) : gx;
        out.d[p + c] = s.d[p + c]! * (1 - f) + filtered * f;
      }
      out.d[p + 3] = s.d[p + 3]!;
    }
  }
  return out;
}

// ---------------------------------------------------------------- denoise (joint bilateral)

export function denoise(src: Img, normal: Img | null, albedo: Img | null, radius: number, strength: number): Img {
  const s = as4(src, src.w, src.h);
  const { w, h } = s;
  const out = img4(w, h);
  const r = Math.max(1, Math.round(radius));
  const ss = r / 2;
  const sr = Math.max(1e-3, strength);
  const N = normal?.d ?? null, A = albedo?.d ?? null;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      let wr = 0, ar = 0, ag = 0, ab = 0;
      for (let j = -r; j <= r; j++) {
        const yy = y + j;
        if (yy < 0 || yy >= h) continue;
        for (let i = -r; i <= r; i++) {
          const xx = x + i;
          if (xx < 0 || xx >= w) continue;
          const q = (yy * w + xx) * 4;
          const dr = s.d[q]! - s.d[p]!, dg = s.d[q + 1]! - s.d[p + 1]!, db = s.d[q + 2]! - s.d[p + 2]!;
          let e = (i * i + j * j) / (2 * ss * ss) + (dr * dr + dg * dg + db * db) / (2 * sr * sr);
          if (N) { const dn = 1 - (N[q]! * N[p]! + N[q + 1]! * N[p + 1]! + N[q + 2]! * N[p + 2]!); e += dn * 40; }
          if (A) { const da = Math.abs(A[q]! - A[p]!) + Math.abs(A[q + 1]! - A[p + 1]!) + Math.abs(A[q + 2]! - A[p + 2]!); e += da * da * 30; }
          const wt = Math.exp(-e);
          wr += wt; ar += s.d[q]! * wt; ag += s.d[q + 1]! * wt; ab += s.d[q + 2]! * wt;
        }
      }
      out.d[p] = ar / wr; out.d[p + 1] = ag / wr; out.d[p + 2] = ab / wr; out.d[p + 3] = s.d[p + 3]!;
    }
  }
  return out;
}

// ---------------------------------------------------------------- keying

export interface KeyOpts {
  key: [number, number, number, number];
  clipBlack: number;
  clipWhite: number;
  despill: number;
  balance: number;
  /** Matte edge blur (px). */
  blur: number;
}

/** Screen keying (green / blue / any primary): matte from channel dominance, spill suppression. */
export function keying(src: Img, o: KeyOpts): { image: Img; matte: Img; edges: Img } {
  const s = as4(src, src.w, src.h);
  const { w, h } = s;
  const key = o.key;
  const p = key[1] >= key[0] && key[1] >= key[2] ? 1 : key[2] >= key[0] ? 2 : 0;
  const o1 = (p + 1) % 3, o2 = (p + 2) % 3;
  const bal = clamp01(o.balance);
  const dominance = (c: ArrayLike<number>, off: number) => c[off + p]! - (bal * Math.min(c[off + o1]!, c[off + o2]!) + (1 - bal) * Math.max(c[off + o1]!, c[off + o2]!));
  const keySat = Math.max(1e-4, dominance(key, 0));
  let matte = img1(w, h);
  for (let i = 0; i < w * h; i++) {
    const sat = dominance(s.d, i * 4);
    let m = 1 - clamp01(sat / keySat);
    // clip black / white tighten the matte
    const lo = o.clipBlack, hi = Math.max(lo + 1e-4, o.clipWhite);
    m = clamp01((m - lo) / (hi - lo));
    matte.d[i] = m;
  }
  if (o.blur > 0) matte = blur(matte, o.blur, o.blur, 'Gaussian');
  const out = img4(w, h);
  const edges = img1(w, h);
  for (let i = 0; i < w * h; i++) {
    const q = i * 4;
    out.d[q] = s.d[q]!; out.d[q + 1] = s.d[q + 1]!; out.d[q + 2] = s.d[q + 2]!;
    // despill: pull the key channel down to the others
    const spill = dominance(s.d, q);
    if (spill > 0 && o.despill > 0) out.d[q + p] = s.d[q + p]! - spill * clamp01(o.despill);
    const m = matte.d[i]!;
    out.d[q + 3] = s.d[q + 3]! * m;
    edges.d[i] = m > 0.02 && m < 0.98 ? 1 : 0;
  }
  return { image: out, matte, edges };
}

// ---------------------------------------------------------------- transforms

/** Inverse-mapped affine transform about the frame centre (translation in px, rotation in degrees). */
export function affine(src: Img, tx: number, ty: number, rotDeg: number, sx: number, sy: number, nearest: boolean, wrap: 'none' | 'x' | 'y' | 'both' = 'none'): Img {
  const s = as4(src, src.w, src.h);
  const { w, h } = s;
  const out = img4(w, h);
  const a = (-rotDeg * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  const tmp = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // destination → source: undo translate, rotate, scale (image y down; positive y moves up like Blender)
      const dx = x + 0.5 - w / 2 - tx, dy = y + 0.5 - h / 2 + ty;
      let u = (ca * dx - sa * dy) / (sx || 1e-6) + w / 2;
      let v = (sa * dx + ca * dy) / (sy || 1e-6) + h / 2;
      if (wrap === 'x' || wrap === 'both') u = ((u % w) + w) % w;
      if (wrap === 'y' || wrap === 'both') v = ((v % h) + h) % h;
      const p = (y * w + x) * 4;
      if (nearest) {
        const ix = Math.floor(u), iy = Math.floor(v);
        if (ix >= 0 && iy >= 0 && ix < w && iy < h) out.d.set(s.d.subarray((iy * w + ix) * 4, (iy * w + ix) * 4 + 4), p);
      } else {
        sample4(s, u, v, tmp, 0, false);
        out.d[p] = tmp[0]!; out.d[p + 1] = tmp[1]!; out.d[p + 2] = tmp[2]!; out.d[p + 3] = tmp[3]!;
      }
    }
  }
  return out;
}

export function flip(src: Img, axis: string): Img {
  const s = as4(src, src.w, src.h);
  const { w, h } = s;
  const out = img4(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = axis === 'Y' ? x : w - 1 - x, sy = axis === 'X' ? y : h - 1 - y;
      out.d.set(s.d.subarray((sy * w + sx) * 4, (sy * w + sx) * 4 + 4), (y * w + x) * 4);
    }
  }
  return out;
}
