// Float images for the compositor: every image is the frame size, RGBA (ch 4) or one value (ch 1),
// linear light, straight alpha. Constants travel as plain numbers / RGBA arrays until mixed with images.

export interface Img {
  w: number;
  h: number;
  ch: 1 | 4;
  d: Float32Array;
}
export type RGBA = [number, number, number, number];
export type Val = Img | number | RGBA;

export const isImg = (v: Val | undefined): v is Img => !!v && typeof v === 'object' && !Array.isArray(v);
export const LUMA: [number, number, number] = [0.2126, 0.7152, 0.0722];

export const img4 = (w: number, h: number): Img => ({ w, h, ch: 4, d: new Float32Array(w * h * 4) });
export const img1 = (w: number, h: number): Img => ({ w, h, ch: 1, d: new Float32Array(w * h) });

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
export function linearToSrgb(c: number): number {
  if (c <= 0) return 0;
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}
const S2L = new Float32Array(256);
for (let i = 0; i < 256; i++) S2L[i] = srgbToLinear(i / 255);

export function hexToLinear(hex: string, alpha = 1): RGBA {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6), 16) || 0;
  return [S2L[(n >> 16) & 255]!, S2L[(n >> 8) & 255]!, S2L[n & 255]!, alpha];
}
export function linearToHex(c: ArrayLike<number>): string {
  return `#${[0, 1, 2].map((i) => Math.round(Math.max(0, Math.min(1, linearToSrgb(c[i] ?? 0))) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** 8-bit sRGB RGBA bytes → linear float image. */
export function fromBytes(px: Uint8ClampedArray | Uint8Array, w: number, h: number): Img {
  const o = img4(w, h);
  for (let i = 0; i < w * h; i++) {
    o.d[i * 4] = S2L[px[i * 4]!]!;
    o.d[i * 4 + 1] = S2L[px[i * 4 + 1]!]!;
    o.d[i * 4 + 2] = S2L[px[i * 4 + 2]!]!;
    o.d[i * 4 + 3] = px[i * 4 + 3]! / 255;
  }
  return o;
}

// fast linear → sRGB byte through a fine table
const L2S_N = 16384;
const L2S = new Uint8Array(L2S_N + 1);
for (let i = 0; i <= L2S_N; i++) L2S[i] = Math.round(linearToSrgb(i / L2S_N) * 255);
const exactByte = (v: number) => Math.round(Math.max(0, Math.min(1, linearToSrgb(v))) * 255);

/** Linear float image → 8-bit sRGB RGBA bytes (alpha straight). */
export function toBytes(im: Img, out?: Uint8ClampedArray): Uint8ClampedArray {
  const n = im.w * im.h;
  const px = out ?? new Uint8ClampedArray(n * 4);
  const d = im.d;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const v = im.ch === 4 ? d[i * 4 + k]! : d[i]!;
      // the table is coarse near black, where the curve is steep: use the exact formula there
      px[i * 4 + k] = v <= 0 ? 0 : v >= 1 ? 255 : v < 0.02 ? exactByte(v) : L2S[Math.round(v * L2S_N)]!;
    }
    px[i * 4 + 3] = im.ch === 4 ? Math.round(Math.max(0, Math.min(1, d[i * 4 + 3]!)) * 255) : 255;
  }
  return px;
}

/** Any value as an RGBA image of the frame size. */
export function as4(v: Val | undefined, w: number, h: number, def: RGBA = [0, 0, 0, 1]): Img {
  if (isImg(v)) {
    if (v.ch === 4) return v;
    const o = img4(w, h);
    for (let i = 0; i < w * h; i++) { const x = v.d[i]!; o.d[i * 4] = x; o.d[i * 4 + 1] = x; o.d[i * 4 + 2] = x; o.d[i * 4 + 3] = 1; }
    return o;
  }
  const c = constColor(v, def);
  const o = img4(w, h);
  for (let i = 0; i < w * h; i++) o.d.set(c, i * 4);
  return o;
}

/** Any value as a one-channel image (colours → luminance). */
export function as1(v: Val | undefined, w: number, h: number, def = 0): Img {
  if (isImg(v)) {
    if (v.ch === 1) return v;
    const o = img1(w, h);
    for (let i = 0; i < w * h; i++) o.d[i] = LUMA[0] * v.d[i * 4]! + LUMA[1] * v.d[i * 4 + 1]! + LUMA[2] * v.d[i * 4 + 2]!;
    return o;
  }
  const o = img1(w, h);
  o.d.fill(constValue(v, def));
  return o;
}

export function constColor(v: Val | undefined, def: RGBA = [0, 0, 0, 1]): RGBA {
  if (v === undefined || isImg(v)) return def;
  if (typeof v === 'number') return [v, v, v, 1];
  return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 1];
}
export function constValue(v: Val | undefined, def = 0): number {
  if (v === undefined) return def;
  if (typeof v === 'number') return v;
  if (isImg(v)) return mean1(v);
  return LUMA[0] * v[0] + LUMA[1] * v[1] + LUMA[2] * v[2];
}

export function mean1(im: Img): number {
  let s = 0;
  const n = im.w * im.h;
  if (!n) return 0;
  for (let i = 0; i < n; i++) s += im.ch === 1 ? im.d[i]! : LUMA[0] * im.d[i * 4]! + LUMA[1] * im.d[i * 4 + 1]! + LUMA[2] * im.d[i * 4 + 2]!;
  return s / n;
}

/** Per-pixel reader that hides whether a socket holds an image or a constant. */
export interface Reader4 { img: Float32Array | null; c: RGBA }
export function r4(v: Val | undefined, w: number, h: number, def: RGBA = [0, 0, 0, 1]): Reader4 {
  if (isImg(v)) return { img: as4(v, w, h).d, c: def };
  return { img: null, c: constColor(v, def) };
}
export interface Reader1 { img: Float32Array | null; c: number }
export function r1(v: Val | undefined, w: number, h: number, def = 0): Reader1 {
  if (isImg(v)) return { img: as1(v, w, h).d, c: def };
  return { img: null, c: constValue(v, def) };
}

/** Bilinear sample of an RGBA image at pixel coordinates (centres at +0.5); outside → transparent or clamped. */
export function sample4(im: Img, x: number, y: number, out: Float32Array | number[], o: number, clamp = false) {
  const w = im.w, h = im.h, d = im.d;
  let fx = x - 0.5, fy = y - 0.5;
  if (clamp) { fx = Math.max(0, Math.min(w - 1, fx)); fy = Math.max(0, Math.min(h - 1, fy)); }
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  for (let k = 0; k < 4; k++) out[o + k] = 0;
  for (let j = 0; j < 2; j++) {
    const yy = y0 + j;
    if (yy < 0 || yy >= h) continue;
    const wy = j ? ty : 1 - ty;
    for (let i = 0; i < 2; i++) {
      const xx = x0 + i;
      if (xx < 0 || xx >= w) continue;
      const wgt = wy * (i ? tx : 1 - tx);
      if (!wgt) continue;
      const p = (yy * w + xx) * 4;
      out[o]! += d[p]! * wgt; out[o + 1]! += d[p + 1]! * wgt; out[o + 2]! += d[p + 2]! * wgt; out[o + 3]! += d[p + 3]! * wgt;
    }
  }
}

/** Places an image of another size into the frame (centred, no scaling) or fits / stretches it. */
export function fitInto(src: Img, w: number, h: number, mode: 'center' | 'fit' | 'fill' | 'stretch' = 'center'): Img {
  if (src.w === w && src.h === h) return src;
  const o = img4(w, h);
  const s4 = as4(src, src.w, src.h);
  let sx = 1, sy = 1;
  if (mode === 'stretch') { sx = src.w / w; sy = src.h / h; }
  else if (mode === 'fit') { const k = Math.max(src.w / w, src.h / h); sx = sy = k; }
  else if (mode === 'fill') { const k = Math.min(src.w / w, src.h / h); sx = sy = k; }
  const tmp = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5 - w / 2) * sx + src.w / 2, v = (y + 0.5 - h / 2) * sy + src.h / 2;
      if (mode === 'center') {
        const ix = Math.floor(u), iy = Math.floor(v);
        if (ix < 0 || iy < 0 || ix >= src.w || iy >= src.h) continue;
        o.d.set(s4.d.subarray((iy * src.w + ix) * 4, (iy * src.w + ix) * 4 + 4), (y * w + x) * 4);
      } else {
        sample4(s4, u, v, tmp, 0);
        o.d.set(tmp, (y * w + x) * 4);
      }
    }
  }
  return o;
}

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
