// Textures: images kept as PNG data URLs in the document, mirrored by canvases + three.js textures at
// runtime, and the texture-paint brush that draws into them in UV space.
import { CanvasTexture, NoColorSpace, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import type { StudioTexture, TexBrush } from './types';

interface Live {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  tex: CanvasTexture;
  /** Data URL the canvas currently shows. */
  data: string;
  /** The same image as plain numbers (normal maps). */
  raw?: CanvasTexture;
  /** Pending image load. */
  loading: boolean;
}

const live = new Map<string, Live>();
const listeners = new Set<() => void>();
export const onTexturesChanged = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const changed = () => listeners.forEach((f) => f());

function make(t: StudioTexture): Live {
  const canvas = document.createElement('canvas');
  canvas.width = t.w;
  canvas.height = t.h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.anisotropy = 4;
  const l: Live = { canvas, ctx, tex, data: '', loading: false };
  live.set(t.id, l);
  return l;
}

function load(l: Live, t: StudioTexture) {
  if (l.data === t.data || !t.data) return;
  l.data = t.data;
  l.loading = true;
  const img = new Image();
  img.onload = () => {
    if (l.data !== t.data) return;
    if (l.canvas.width !== t.w || l.canvas.height !== t.h) { l.canvas.width = t.w; l.canvas.height = t.h; }
    l.ctx.clearRect(0, 0, t.w, t.h);
    l.ctx.drawImage(img, 0, 0, t.w, t.h);
    l.loading = false;
    l.tex.needsUpdate = true;
    if (l.raw) l.raw.needsUpdate = true;
    changed();
  };
  img.src = t.data;
}

/** Runtime three.js texture for a document texture (kept in sync with its data). */
export function threeTexture(t: StudioTexture): Texture {
  const l = live.get(t.id) ?? make(t);
  load(l, t);
  return l.tex;
}
/** The texture without colour conversion, for normal maps. */
export function rawTexture(t: StudioTexture): Texture {
  threeTexture(t);
  const l = live.get(t.id)!;
  if (!l.raw) { l.raw = new CanvasTexture(l.canvas); l.raw.colorSpace = NoColorSpace; l.raw.wrapS = l.raw.wrapT = RepeatWrapping; l.raw.anisotropy = 4; }
  return l.raw;
}
export function canvasOf(t: StudioTexture): HTMLCanvasElement {
  const l = live.get(t.id) ?? make(t);
  load(l, t);
  return l.canvas;
}
export const isLoading = (id: string) => live.get(id)?.loading ?? false;

/** A new solid-colour (or checker) image. */
export function newTextureData(w: number, h: number, fill: string | 'checker' | 'uvgrid'): string {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d')!;
  if (fill === 'checker' || fill === 'uvgrid') {
    const n = 8, cw = w / n, ch = h / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      x.fillStyle = (i + j) % 2 ? '#e8e3f0' : '#4b3d63';
      if (fill === 'uvgrid') x.fillStyle = `hsl(${(i * 360) / n}, 55%, ${(i + j) % 2 ? 62 : 42}%)`;
      x.fillRect(i * cw, j * ch, cw, ch);
    }
    if (fill === 'uvgrid') {
      x.fillStyle = '#fff';
      x.font = `bold ${Math.round(cw * 0.32)}px sans-serif`;
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) x.fillText(`${String.fromCharCode(65 + i)}${j + 1}`, i * cw + cw / 2, j * ch + ch / 2);
    }
  } else {
    x.fillStyle = fill;
    x.fillRect(0, 0, w, h);
  }
  return c.toDataURL('image/png');
}

/** The canvas's current pixels as a data URL (to store in the document after a stroke). */
export function snapshot(id: string): string | null {
  const l = live.get(id);
  if (!l) return null;
  l.data = l.canvas.toDataURL('image/png');
  return l.data;
}

const hex = (c: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  const n = m ? parseInt(m[1]!, 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

function blendPx(mode: TexBrush['blend'], d: number, s: number): number {
  switch (mode) {
    case 'add': return Math.min(255, d + s);
    case 'subtract': return Math.max(0, d - s);
    case 'multiply': return (d * s) / 255;
    case 'lighten': return Math.max(d, s);
    case 'darken': return Math.min(d, s);
    case 'overlay': return d < 128 ? (2 * d * s) / 255 : 255 - (2 * (255 - d) * (255 - s)) / 255;
    default: return s;
  }
}

/** Stroke state for smear / clone. */
export interface PaintStroke {
  last: [number, number] | null;
  /** Clone: offset from the paint point to the source (texels). */
  cloneOffset: [number, number] | null;
  source: ImageData | null;
}
export const newStroke = (): PaintStroke => ({ last: null, cloneOffset: null, source: null });

/**
 * One dab at UV (u, v) with a radius in texels. Returns false when the texture is not ready.
 * Image row 0 is v = 1 (standard flipY): canvas y = (1 - v) · height.
 */
export function paintDab(t: StudioTexture, u: number, v: number, radiusTx: number, b: TexBrush, stroke: PaintStroke, pressure = 1): boolean {
  const l = live.get(t.id) ?? make(t);
  if (l.loading) return false;
  const W = l.canvas.width, H = l.canvas.height;
  // wrap into the tile
  const cx = (((u % 1) + 1) % 1) * W, cy = (1 - (((v % 1) + 1) % 1)) * H;
  const r = Math.max(0.6, radiusTx);
  const x0 = Math.max(0, Math.floor(cx - r - 1)), y0 = Math.max(0, Math.floor(cy - r - 1));
  const x1 = Math.min(W, Math.ceil(cx + r + 1)), y1 = Math.min(H, Math.ceil(cy + r + 1));
  if (x1 <= x0 || y1 <= y0) return true;
  const img = l.ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  const px = img.data;
  const w = x1 - x0;
  const [cr, cg, cb] = hex(b.color);
  const hard = Math.max(0, Math.min(0.999, b.hardness));
  const strength = Math.max(0, Math.min(1, b.strength * pressure));
  // smear / soften / clone read from a copy
  const src = b.tool === 'soften' || b.tool === 'smear' ? new Uint8ClampedArray(px) : null;
  if (b.tool === 'clone' && !stroke.source) stroke.source = l.ctx.getImageData(0, 0, W, H);
  const dxS = stroke.last ? cx - stroke.last[0] : 0, dyS = stroke.last ? cy - stroke.last[1] : 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / r;
    if (d >= 1) continue;
    const fall = d <= hard ? 1 : 1 - (d - hard) / (1 - hard);
    const a = strength * fall * fall * (3 - 2 * fall);
    const i = ((y - y0) * w + (x - x0)) * 4;
    if (b.tool === 'erase') { px[i + 3] = px[i + 3]! * (1 - a); continue; }
    let sr = cr, sg = cg, sb = cb, sa = 255;
    if (b.tool === 'soften' && src) {
      let tr = 0, tg = 0, tb = 0, ta = 0, n = 0;
      for (let oy = -2; oy <= 2; oy++) for (let ox = -2; ox <= 2; ox++) {
        const xx = x - x0 + ox, yy = y - y0 + oy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= y1 - y0) continue;
        const j = (yy * w + xx) * 4;
        tr += src[j]!; tg += src[j + 1]!; tb += src[j + 2]!; ta += src[j + 3]!; n++;
      }
      sr = tr / n; sg = tg / n; sb = tb / n; sa = ta / n;
    } else if (b.tool === 'smear' && src) {
      const xx = Math.round(x - x0 - dxS), yy = Math.round(y - y0 - dyS);
      if (xx < 0 || yy < 0 || xx >= w || yy >= y1 - y0) continue;
      const j = (yy * w + xx) * 4;
      sr = src[j]!; sg = src[j + 1]!; sb = src[j + 2]!; sa = src[j + 3]!;
    } else if (b.tool === 'clone' && stroke.source && stroke.cloneOffset) {
      const sx = Math.round(x + stroke.cloneOffset[0]), sy = Math.round(y + stroke.cloneOffset[1]);
      if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
      const j = (sy * W + sx) * 4;
      sr = stroke.source.data[j]!; sg = stroke.source.data[j + 1]!; sb = stroke.source.data[j + 2]!; sa = stroke.source.data[j + 3]!;
    } else if (b.tool === 'draw') {
      sr = blendPx(b.blend, px[i]!, cr); sg = blendPx(b.blend, px[i + 1]!, cg); sb = blendPx(b.blend, px[i + 2]!, cb);
    }
    px[i] = px[i]! + (sr - px[i]!) * a;
    px[i + 1] = px[i + 1]! + (sg - px[i + 1]!) * a;
    px[i + 2] = px[i + 2]! + (sb - px[i + 2]!) * a;
    px[i + 3] = px[i + 3]! + (sa - px[i + 3]!) * a;
  }
  l.ctx.putImageData(img, x0, y0);
  l.tex.needsUpdate = true;
  stroke.last = [cx, cy];
  return true;
}

/** Bucket fill of the whole image. */
export function fillTexture(t: StudioTexture, color: string, strength = 1) {
  const l = live.get(t.id) ?? make(t);
  l.ctx.globalAlpha = strength;
  l.ctx.fillStyle = color;
  l.ctx.fillRect(0, 0, l.canvas.width, l.canvas.height);
  l.ctx.globalAlpha = 1;
  l.tex.needsUpdate = true;
}

/** Pixel colour at a UV (for the eyedropper and tests). */
export function sampleTexture(t: StudioTexture, u: number, v: number): [number, number, number, number] {
  const l = live.get(t.id) ?? make(t);
  const x = Math.min(l.canvas.width - 1, Math.max(0, Math.floor((((u % 1) + 1) % 1) * l.canvas.width)));
  const y = Math.min(l.canvas.height - 1, Math.max(0, Math.floor((1 - (((v % 1) + 1) % 1)) * l.canvas.height)));
  const d = l.ctx.getImageData(x, y, 1, 1).data;
  return [d[0]!, d[1]!, d[2]!, d[3]!];
}

/** Forgets textures no longer in the document. */
export function pruneTextures(keep: Iterable<string>) {
  const k = new Set(keep);
  for (const [id, l] of live) if (!k.has(id)) { l.tex.dispose(); live.delete(id); }
}
