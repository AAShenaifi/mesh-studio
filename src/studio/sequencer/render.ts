// Draws one sequencer frame: strips bottom → top with their transform, colour balance, opacity and
// blend mode; effect strips (cross, gamma cross, wipe, add, subtract, multiply, alpha over / under)
// combine their two inputs; adjustment strips process everything below them.
import { renderSize, renderSceneFrame } from '../render/renderImage';
import { lggChannel } from '../compositor/engine';
import { srgbToLinear, linearToSrgb } from '../compositor/image';
import { timelineOf } from '../store';
import type { StudioDoc } from '../types';
import { effectFactor, opacityAt, sourceFrame, visibleAt } from './model';
import { imageOf, videoAt } from './media';
import type { BlendMode, SeqStrip, SequencerData } from './types';

/** Float RGBA (sRGB values 0…1, straight alpha), frame sized. */
type Buf = Float32Array;

export interface FrameCtx {
  doc: StudioDoc;
  seq: SequencerData;
  frame: number;
  w: number;
  h: number;
  /** Output (export) size: positions / text sizes are in its pixels. */
  outW: number;
  outH: number;
  fps: number;
  /** Final scene renders (export) or fast raster (preview). */
  final: boolean;
}

/** Output size of the edit: the render resolution, even (for H.264). */
export function outputSize(doc: StudioDoc) {
  const { w, h } = renderSize(doc);
  return { w: w - (w % 2), h: h - (h % 2) };
}

let work: HTMLCanvasElement | null = null;
function scratch(w: number, h: number): CanvasRenderingContext2D {
  work ??= document.createElement('canvas');
  if (work.width !== w || work.height !== h) { work.width = w; work.height = h; }
  const c = work.getContext('2d', { willReadFrequently: true })!;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
  c.filter = 'none';
  c.clearRect(0, 0, w, h);
  return c;
}
function readBuf(c: CanvasRenderingContext2D, w: number, h: number): Buf {
  const d = c.getImageData(0, 0, w, h).data;
  const o = new Float32Array(w * h * 4);
  for (let i = 0; i < o.length; i++) o[i] = d[i]! / 255;
  return o;
}

// ---------------------------------------------------------------- sources

const refIds = new WeakMap<object, number>();
let refCount = 0;
const refId = (o: object | undefined): number => { if (!o) return 0; let i = refIds.get(o); if (!i) { i = ++refCount; refIds.set(o, i); } return i; };
const sceneCache = new WeakMap<object, Map<string, HTMLCanvasElement>>();
async function sceneSource(fc: FrameCtx, s: SeqStrip): Promise<HTMLCanvasElement> {
  const f = Math.round(sourceFrame(s, fc.frame));
  const q = fc.final ? s.scene?.quality ?? 'fast' : 'fast';
  const comp = s.scene?.compositor ?? true;
  const d = fc.doc;
  // everything a scene frame depends on is part of the key (the objects, world, render settings, compositor tree)
  const key = `${f}|${fc.w}x${fc.h}|${q}|${comp}|${refId(d.world)}|${refId(d.render)}|${refId(d.compositor)}|${refId(d.timeline)}`;
  let m = sceneCache.get(d.objects);
  if (!m) { m = new Map(); sceneCache.set(d.objects, m); }
  const hit = m.get(key);
  if (hit) return hit;
  // the scene without its edit (no recursion through scene strips)
  const c = await renderSceneFrame({ ...fc.doc, sequencer: undefined }, f, fc.w, fc.h, q, comp);
  m.set(key, c);
  if (m.size > 120) m.delete(m.keys().next().value!);
  return c;
}

async function mediaSource(fc: FrameCtx, s: SeqStrip): Promise<{ src: CanvasImageSource; w: number; h: number } | null> {
  if (s.type === 'scene') { const c = await sceneSource(fc, s); return { src: c, w: c.width, h: c.height }; }
  const m = fc.seq.media.find((x) => x.id === s.media);
  if (!m) return null;
  if (s.type === 'image') { if (!m.url) return null; const im = await imageOf(m.url); return { src: im, w: im.naturalWidth, h: im.naturalHeight }; }
  if (s.type === 'imageseq') {
    const n = m.frames?.length ?? 0;
    if (!n) return null;
    const i = Math.max(0, Math.min(n - 1, Math.floor(sourceFrame(s, fc.frame) + 1e-6)));
    const im = await imageOf(m.frames![i]!);
    return { src: im, w: im.naturalWidth, h: im.naturalHeight };
  }
  if (s.type === 'movie') {
    if (!m.url) return null;
    const mfps = m.fps ?? fc.fps;
    const src = sourceFrame(s, fc.frame);
    const v = await videoAt(m, (Math.floor(src + 1e-6) + 0.5) / mfps);
    return { src: v, w: v.videoWidth, h: v.videoHeight };
  }
  return null;
}

/** Draws a source into the frame with the strip transform. */
function drawTransformed(c: CanvasRenderingContext2D, fc: FrameCtx, s: SeqStrip, src: CanvasImageSource, sw: number, sh: number) {
  const { w, h } = fc;
  const ps = w / fc.outW;
  const t = s.transform;
  let kx: number, ky: number;
  if (t.fit === 'stretch') { kx = w / sw; ky = h / sh; }
  else if (t.fit === 'original') { kx = ky = ps; }
  else { const k = t.fit === 'fill' ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh); kx = ky = k; }
  c.save();
  c.translate(w / 2 + t.x * ps, h / 2 - t.y * ps);
  c.rotate((-t.rotation * Math.PI) / 180);
  c.scale(kx * t.scale * (t.flipX ? -1 : 1), ky * t.scale * (t.flipY ? -1 : 1));
  c.imageSmoothingQuality = 'high';
  c.drawImage(src, -sw / 2, -sh / 2, sw, sh);
  c.restore();
}

function drawText(c: CanvasRenderingContext2D, fc: FrameCtx, s: SeqStrip) {
  const t = s.text!;
  const ps = fc.h / fc.outH;
  const size = Math.max(1, t.size * ps);
  c.save();
  c.font = `${t.bold ? 'bold ' : ''}${size}px ${t.font || 'sans-serif'}`;
  c.textAlign = t.align;
  c.textBaseline = 'middle';
  const lines = t.body.split('\n');
  const lh = size * 1.2;
  const x = t.x * fc.w + s.transform.x * ps;
  const y0 = (1 - t.y) * fc.h - s.transform.y * ps - ((lines.length - 1) * lh) / 2;
  if (t.box) {
    const wMax = Math.max(...lines.map((l) => c.measureText(l).width));
    const pad = size * 0.25;
    const left = t.align === 'left' ? x : t.align === 'right' ? x - wMax : x - wMax / 2;
    c.fillStyle = t.boxColor;
    c.fillRect(left - pad, y0 - lh / 2 - pad, wMax + 2 * pad, lines.length * lh + 2 * pad);
  }
  lines.forEach((line, i) => {
    const y = y0 + i * lh;
    if (t.shadow) { c.fillStyle = t.shadowColor; c.fillText(line, x + size * 0.05, y + size * 0.05); }
    if (t.outline && t.outlineWidth > 0) { c.strokeStyle = t.outlineColor; c.lineWidth = t.outlineWidth * 2 * ps; c.lineJoin = 'round'; c.strokeText(line, x, y); }
    c.fillStyle = t.color;
    c.fillText(line, x, y);
  });
  c.restore();
}

// ---------------------------------------------------------------- pixel ops

function colorBalance(b: Buf, s: SeqStrip) {
  const cb = s.colorBalance;
  if (!cb?.on) return;
  const sat = cb.saturation ?? 1;
  for (let i = 0; i < b.length; i += 4) {
    for (let k = 0; k < 3; k++) {
      // lggChannel works on linear values; the sequencer works in sRGB: convert around it
      b[i + k] = linearToSrgb(lggChannel(srgbToLinear(b[i + k]!), cb.lift[k]!, cb.gamma[k]!, cb.gain[k]!));
    }
    if (sat !== 1) {
      const l = 0.2126 * b[i]! + 0.7152 * b[i + 1]! + 0.0722 * b[i + 2]!;
      for (let k = 0; k < 3; k++) b[i + k] = Math.max(0, l + (b[i + k]! - l) * sat);
    }
  }
}

const blendCh = (mode: BlendMode, x: number, y: number): number => {
  switch (mode) {
    case 'add': return x + y;
    case 'subtract': return x - y;
    case 'multiply': return x * y;
    case 'screen': return 1 - (1 - x) * (1 - y);
    case 'darken': return Math.min(x, y);
    case 'lighten': return Math.max(x, y);
    case 'difference': return Math.abs(x - y);
    case 'overlay': return x < 0.5 ? 2 * x * y : 1 - 2 * (1 - x) * (1 - y);
    default: return y;
  }
};

/** Puts layer L (opacity o) on the accumulator in place. */
export function blendInto(acc: Buf, L: Buf, mode: BlendMode, o: number) {
  for (let i = 0; i < acc.length; i += 4) {
    const la = L[i + 3]! * o, aa = acc[i + 3]!;
    if (mode === 'replace') {
      for (let k = 0; k < 4; k++) acc[i + k] = acc[i + k]! * (1 - o) + L[i + k]! * o;
      continue;
    }
    if (mode === 'alphaover' || mode === 'alphaunder') {
      const [fa, ba, fi, bi] = mode === 'alphaover' ? [la, aa, L, acc] : [aa, la, acc, L];
      const a = fa + ba * (1 - fa);
      for (let k = 0; k < 3; k++) acc[i + k] = a > 0 ? (fi[i + k]! * fa + bi[i + k]! * ba * (1 - fa)) / a : 0;
      acc[i + 3] = a;
      continue;
    }
    if (la <= 0) continue;
    if (aa <= 0) { for (let k = 0; k < 3; k++) acc[i + k] = L[i + k]!; acc[i + 3] = la; continue; }
    for (let k = 0; k < 3; k++) { const x = acc[i + k]!; acc[i + k] = x + (blendCh(mode, x, L[i + k]!) - x) * la; }
    acc[i + 3] = aa + la * (1 - aa);
  }
}

function wipeMask(fc: FrameCtx, s: SeqStrip, t: number): Float32Array {
  const { w, h } = fc;
  const e = s.effect!;
  const m = new Float32Array(w * h);
  const ang = (e.wipe.angle * Math.PI) / 180;
  const dx = Math.cos(ang), dy = -Math.sin(ang);
  const blur = Math.max(1e-4, e.wipe.blur);
  const tt = e.wipe.reverse ? 1 - t : t;
  // extent of the frame along the wipe direction
  const ext = Math.abs(dx) * w + Math.abs(dy) * h;
  const maxR = Math.hypot(w, h) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - w / 2, py = y + 0.5 - h / 2;
      let v: number;
      if (e.wipe.type === 'iris') v = Math.hypot(px, py) / maxR;
      else if (e.wipe.type === 'double') v = Math.abs(px * dx + py * dy) / (ext / 2);
      else if (e.wipe.type === 'clock') { let a = Math.atan2(px, -py) - ang; a = ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); v = a / (2 * Math.PI); }
      else v = (px * dx + py * dy) / ext + 0.5;
      // B covers where v < progress (soft edge of width blur)
      const edge = tt * (1 + blur) - blur / 2;
      let k = (edge - v) / blur + 0.5;
      k = k < 0 ? 0 : k > 1 ? 1 : k;
      m[y * w + x] = e.wipe.reverse ? 1 - k : k;
    }
  }
  return m;
}

function combineEffect(fc: FrameCtx, s: SeqStrip, A: Buf, B: Buf): Buf {
  const e = s.effect!;
  const t = effectFactor(s, fc.frame);
  const out = new Float32Array(A.length);
  if (e.kind === 'cross' || e.kind === 'gammacross' || e.kind === 'wipe') {
    const mask = e.kind === 'wipe' ? wipeMask(fc, s, t) : null;
    const g = e.kind === 'gammacross';
    for (let i = 0, p = 0; i < A.length; i += 4, p++) {
      const f = mask ? mask[p]! : t;
      const aa = A[i + 3]! * (1 - f), ba = B[i + 3]! * f;
      const a = aa + ba;
      for (let k = 0; k < 3; k++) {
        const x = g ? srgbToLinear(A[i + k]!) : A[i + k]!, y = g ? srgbToLinear(B[i + k]!) : B[i + k]!;
        const v = a > 0 ? (x * aa + y * ba) / a : 0;
        out[i + k] = g ? linearToSrgb(v) : v;
      }
      out[i + 3] = a;
    }
    return out;
  }
  out.set(A);
  if (e.kind === 'alphaover') { blendInto(out, B, 'alphaover', t); return out; }
  if (e.kind === 'alphaunder') { blendInto(out, B, 'alphaunder', t); return out; }
  for (let i = 0; i < A.length; i += 4) {
    for (let k = 0; k < 3; k++) {
      const x = A[i + k]!, y = B[i + k]! * B[i + 3]!;
      out[i + k] = e.kind === 'add' ? x + y * t : e.kind === 'subtract' ? x - y * t : x * (1 - t + y * t);
    }
    out[i + 3] = Math.max(A[i + 3]!, e.kind === 'multiply' ? A[i + 3]! : B[i + 3]! * t);
  }
  return out;
}

// ---------------------------------------------------------------- strips

/** A strip's picture at this frame (before its opacity / blend), or null when empty. */
async function stripImage(fc: FrameCtx, s: SeqStrip, below: Buf, depth = 0): Promise<Buf | null> {
  const { w, h } = fc;
  if (s.type === 'adjustment') {
    const b = below.slice();
    if (s.transform.x || s.transform.y || s.transform.scale !== 1 || s.transform.rotation || s.transform.flipX || s.transform.flipY) {
      const tmp = document.createElement('canvas');
      tmp.width = w; tmp.height = h;
      tmp.getContext('2d')!.putImageData(toImageData(b, w, h), 0, 0);
      const c = scratch(w, h);
      drawTransformed(c, fc, { ...s, transform: { ...s.transform, fit: 'stretch' } }, tmp, w, h);
      const t = readBuf(c, w, h);
      colorBalance(t, s);
      return t;
    }
    colorBalance(b, s);
    return b;
  }
  if (s.type === 'effect') {
    if (!s.effect || depth > 8) return null;
    const get = async (id: string) => {
      const x = fc.seq.strips.find((q) => q.id === id);
      if (!x || x.mute) return new Float32Array(w * h * 4);
      const im = (await stripImage(fc, x, below, depth + 1)) ?? new Float32Array(w * h * 4);
      const o = opacityAt(x, fc.frame);
      if (o < 1) for (let i = 3; i < im.length; i += 4) im[i]! *= o;
      return im;
    };
    const A = await get(s.effect.a), B = await get(s.effect.b);
    const out = combineEffect(fc, s, A, B);
    colorBalance(out, s);
    return out;
  }
  const c = scratch(w, h);
  if (s.type === 'color') {
    c.fillStyle = s.color ?? '#808080';
    c.fillRect(0, 0, w, h);
  } else if (s.type === 'text') {
    if (!s.text) return null;
    drawText(c, fc, s);
  } else {
    const src = await mediaSource(fc, s);
    if (!src || !src.w || !src.h) return null;
    // the scratch canvas may have been used by a nested call meanwhile
    const c2 = scratch(w, h);
    drawTransformed(c2, fc, s, src.src, src.w, src.h);
    const b = readBuf(c2, w, h);
    colorBalance(b, s);
    return b;
  }
  const b = readBuf(c, w, h);
  colorBalance(b, s);
  return b;
}

export function toImageData(b: Buf, w: number, h: number, background?: [number, number, number]): ImageData {
  const id = new ImageData(w, h);
  const d = id.data;
  for (let i = 0; i < b.length; i += 4) {
    const a = Math.max(0, Math.min(1, b[i + 3]!));
    if (background) {
      for (let k = 0; k < 3; k++) d[i + k] = Math.round(Math.max(0, Math.min(1, b[i + k]! * a + background[k]! * (1 - a))) * 255);
      d[i + 3] = 255;
    } else {
      for (let k = 0; k < 3; k++) d[i + k] = Math.round(Math.max(0, Math.min(1, b[i + k]!)) * 255);
      d[i + 3] = Math.round(a * 255);
    }
  }
  return id;
}

/** Renders frame `frame` of the edit into a canvas of w × h (opaque black background unless transparent). */
export async function renderSeqFrame(doc: StudioDoc, frame: number, w: number, h: number, opts: { final?: boolean; transparent?: boolean; into?: HTMLCanvasElement } = {}): Promise<HTMLCanvasElement> {
  const seq = doc.sequencer ?? { strips: [], media: [], start: 1, end: 1 };
  const out = outputSize(doc);
  const fc: FrameCtx = { doc, seq, frame, w, h, outW: out.w, outH: out.h, fps: timelineOf(doc).fps, final: !!opts.final };
  const acc: Buf = new Float32Array(w * h * 4);
  for (const s of visibleAt(seq, frame)) {
    const L = await stripImage(fc, s, acc);
    if (!L) continue;
    blendInto(acc, L, s.blend, opacityAt(s, frame));
  }
  const c = opts.into ?? document.createElement('canvas');
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  c.getContext('2d')!.putImageData(toImageData(acc, w, h, opts.transparent ? undefined : [0, 0, 0]), 0, 0);
  return c;
}
