// Final renders (F12) and animation renders (Ctrl+F12): path traced or rasterised, at the render
// resolution, from the active camera. Animations are written as MP4 (H.264 via WebCodecs) or as a
// ZIP of PNG frames.
import { PCFShadowMap, SRGBColorSpace, WebGLRenderer } from 'three';
import { WebGLPathTracer } from 'three-gpu-pathtracer';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { renderOf, timelineOf, useStudio } from '../store';
import { buildRenderScene, toneMappingOf, type BuiltScene } from './renderScene';
import type { StudioDoc } from '../types';
import { capturePasses, compositeFrame } from '../compositor/run';
import type { Passes } from '../compositor/engine';
import { denoiseCanvas, stoppedEarlyNote, transmissiveBouncesFor } from '../../features/render/denoise';

/** A path-traced frame stops here, whatever sample count it has reached. */
export const FRAME_LIMIT_MIN = 20;

export interface RenderJob {
  cancelled: boolean;
}

export interface Progress {
  frame?: number;
  frames?: number;
  samples: number;
  total: number;
  canvas: HTMLCanvasElement;
  /** Set once at the end when a frame hit the time limit before its samples. */
  note?: string;
}

let rectInit = false;

export function makeRenderer(w: number, h: number, transparent: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: transparent, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  if (!rectInit) { RectAreaLightUniformsLib.init(); rectInit = true; }
  return renderer;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Copies the WebGL canvas into a plain 2D canvas (survives disposing the renderer). */
function snapshot(src: HTMLCanvasElement, into?: HTMLCanvasElement): HTMLCanvasElement {
  const out = into ?? document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  out.getContext('2d')!.drawImage(src, 0, 0);
  return out;
}

export function renderSize(doc: StudioDoc) {
  const r = renderOf(doc);
  return { w: Math.max(16, Math.round((r.width * r.scale) / 100)), h: Math.max(16, Math.round((r.height * r.scale) / 100)) };
}

/**
 * Renders one frame into `renderer` (path tracer reused between frames when given). Returns the samples
 * reached, and whether the time limit stopped it before the samples asked for.
 */
async function renderFrame(doc: StudioDoc, renderer: WebGLRenderer, pt: WebGLPathTracer | null, frame: number, job: RenderJob, onProgress: (samples: number) => void, after?: (built: BuiltScene) => void, size?: { w: number; h: number }): Promise<{ samples: number; stoppedEarly: boolean }> {
  const r = renderOf(doc);
  const { w, h } = size ?? renderSize(doc);
  const built = await buildRenderScene(doc, { aspect: w / h, frame, shadows: r.engine === 'raster' });
  if (!built.camera) {
    built.dispose();
    throw new Error('Add a camera first (Add ▸ Camera), or pick the render camera in the Scene tab.');
  }
  renderer.toneMapping = toneMappingOf(r.tone);
  renderer.toneMappingExposure = r.exposure;
  try {
    if (r.engine === 'raster' || !pt) {
      renderer.render(built.scene, built.camera);
      onProgress(1);
      after?.(built);
      return { samples: 1, stoppedEarly: false };
    }
    pt.bounces = r.bounces;
    pt.transmissiveBounces = transmissiveBouncesFor(r.bounces);
    pt.setScene(built.scene, built.camera);
    const started = performance.now();
    let last = -1;
    let stoppedEarly = false;
    while (pt.samples < r.samples && !job.cancelled) {
      pt.renderSample();
      if (Math.floor(pt.samples) !== last) { last = Math.floor(pt.samples); onProgress(pt.samples); }
      // keep the page responsive
      await nextFrame();
      if (performance.now() - started > FRAME_LIMIT_MIN * 60 * 1000) { stoppedEarly = pt.samples < r.samples; break; }
    }
    const samples = Math.floor(pt.samples);
    // before `after`: the compositor reads the finished picture from the canvas
    if (r.denoise && samples > 0) denoiseCanvas(renderer, samples);
    after?.(built);
    return { samples, stoppedEarly };
  } finally {
    built.dispose();
  }
}

/** F12: renders the current frame. */
export async function renderStill(job: RenderJob, onProgress: (p: Progress) => void): Promise<HTMLCanvasElement> {
  const doc = useStudio.getState().doc;
  const r = renderOf(doc);
  const { w, h } = renderSize(doc);
  const renderer = makeRenderer(w, h, r.transparent);
  const pt = r.engine === 'path' ? newPathTracer(renderer) : null;
  const out = document.createElement('canvas');
  const frame = timelineOf(doc).frame;
  let passes = null as Passes | null;
  try {
    const res = await renderFrame(doc, renderer, pt, frame, job, (samples) => onProgress({ samples, total: r.engine === 'path' ? r.samples : 1, canvas: snapshot(renderer.domElement, out) }), (b) => { passes = capturePasses(doc, renderer, b.scene, b.camera!, r.transparent); });
    // "Use compositor": the node tree runs on the finished frame
    const result = passes ? await compositeFrame(doc, passes, frame, out) : snapshot(renderer.domElement, out);
    if (res.stoppedEarly) onProgress({ samples: res.samples, total: r.samples, canvas: result, note: stoppedEarlyNote(res.samples, r.samples, FRAME_LIMIT_MIN) });
    return result;
  } finally {
    pt?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

function newPathTracer(renderer: WebGLRenderer) {
  const pt = new WebGLPathTracer(renderer);
  pt.renderDelay = 0;
  pt.fadeDuration = 0;
  pt.minSamples = 1;
  pt.rasterizeScene = false;
  pt.dynamicLowRes = false;
  pt.tiles.set(2, 2);
  pt.filterGlossyFactor = 0.5;
  return pt;
}

/** Ctrl+F12: renders the frame range to MP4 (or PNG frames in a ZIP). */
export async function renderAnimation(job: RenderJob, format: 'mp4' | 'png', onProgress: (p: Progress) => void): Promise<{ blob: Blob; name: string }> {
  const doc0 = useStudio.getState().doc;
  const r = renderOf(doc0);
  const tl = timelineOf(doc0);
  let { w, h } = renderSize(doc0);
  // H.264 needs even sizes
  w -= w % 2;
  h -= h % 2;
  const renderer = makeRenderer(w, h, r.transparent && format === 'png');
  const pt = r.engine === 'path' ? newPathTracer(renderer) : null;
  const frames = tl.end - tl.start + 1;
  const preview = document.createElement('canvas');
  // frames the time limit cut short: reported once at the end
  const early: number[] = [];
  const reportEarly = () => {
    if (!early.length) return;
    const note = stoppedEarlyNote(Math.min(...early), r.samples, FRAME_LIMIT_MIN, { early: early.length, total: frames });
    onProgress({ frames, samples: Math.min(...early), total: r.samples, canvas: preview, note });
  };
  try {
    if (format === 'png') {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      for (let f = tl.start; f <= tl.end && !job.cancelled; f++) {
        let passes = null as Passes | null;
        const res = await renderFrame(doc0, renderer, pt, f, job, (samples) => onProgress({ frame: f - tl.start + 1, frames, samples, total: r.engine === 'path' ? r.samples : 1, canvas: snapshot(renderer.domElement, preview) }), (b) => { passes = capturePasses(doc0, renderer, b.scene, b.camera!, r.transparent); }, { w, h });
        if (res.stoppedEarly) early.push(res.samples);
        const src = passes ? await compositeFrame(doc0, passes, f, preview) : renderer.domElement;
        const blob = await new Promise<Blob>((res) => src.toBlob((b) => res(b!), 'image/png'));
        zip.file(`frame_${String(f).padStart(4, '0')}.png`, blob);
      }
      reportEarly();
      return { blob: await zip.generateAsync({ type: 'blob' }), name: 'frames.zip' };
    }
    if (typeof VideoEncoder === 'undefined') throw new Error('This browser cannot encode video (no WebCodecs). Use "PNG frames" instead, or Chrome / Edge.');
    const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
    const pixels = w * h;
    const bitrate = Math.round(pixels * tl.fps * 0.25);
    // H.264 where the browser has it, otherwise VP9 / AV1 (also valid in MP4)
    const candidates: Array<[string, 'avc' | 'vp9' | 'av1']> = [
      [pixels <= 921600 ? 'avc1.42001f' : pixels <= 2088960 ? 'avc1.640028' : 'avc1.640033', 'avc'],
      ['vp09.00.40.08', 'vp9'],
      ['av01.0.08M.08', 'av1'],
    ];
    let chosen: [string, 'avc' | 'vp9' | 'av1'] | null = null;
    for (const c of candidates) {
      try {
        const sup = await VideoEncoder.isConfigSupported({ codec: c[0], width: w, height: h, bitrate, framerate: tl.fps });
        if (sup.supported) { chosen = c; break; }
      } catch { /* try the next codec */ }
    }
    if (!chosen) throw new Error('This browser cannot encode MP4 video. Choose "PNG frames" instead.');
    const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: chosen[1], width: w, height: h, frameRate: tl.fps }, fastStart: 'in-memory' });
    let encError: Error | null = null;
    const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { encError = e as Error; } });
    enc.configure({ codec: chosen[0], width: w, height: h, bitrate, framerate: tl.fps });
    for (let f = tl.start; f <= tl.end && !job.cancelled; f++) {
      let passes = null as Passes | null;
      const res = await renderFrame(doc0, renderer, pt, f, job, (samples) => onProgress({ frame: f - tl.start + 1, frames, samples, total: r.engine === 'path' ? r.samples : 1, canvas: snapshot(renderer.domElement, preview) }), (b) => { passes = capturePasses(doc0, renderer, b.scene, b.camera!, false); }, { w, h });
      if (res.stoppedEarly) early.push(res.samples);
      const src = passes ? await compositeFrame(doc0, passes, f, preview) : renderer.domElement;
      if (passes) onProgress({ frame: f - tl.start + 1, frames, samples: r.engine === 'path' ? r.samples : 1, total: r.engine === 'path' ? r.samples : 1, canvas: preview });
      const vf = new VideoFrame(src, { timestamp: Math.round(((f - tl.start) * 1e6) / tl.fps), duration: Math.round(1e6 / tl.fps) });
      enc.encode(vf, { keyFrame: (f - tl.start) % (tl.fps * 2) === 0 });
      vf.close();
      if (encError) throw encError;
    }
    await enc.flush();
    muxer.finalize();
    reportEarly();
    return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), name: 'animation.mp4' };
  } finally {
    pt?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

let seqRenderer: { r: WebGLRenderer; transparent: boolean } | null = null;

/**
 * One frame of the scene at any size into a new 2D canvas (sequencer scene strips). "fast" uses a
 * kept rasteriser; "final" runs the render settings' engine (path traced when chosen).
 */
export async function renderSceneFrame(doc: StudioDoc, frame: number, w: number, h: number, quality: 'fast' | 'final', useCompositor: boolean): Promise<HTMLCanvasElement> {
  const r = renderOf(doc);
  const engine = quality === 'final' ? r.engine : 'raster';
  const d = engine === r.engine ? doc : { ...doc, render: { ...r, engine } };
  const keep = engine === 'raster';
  let renderer: WebGLRenderer;
  if (keep) {
    if (!seqRenderer || seqRenderer.transparent !== r.transparent) {
      seqRenderer?.r.dispose();
      seqRenderer = { r: makeRenderer(w, h, r.transparent), transparent: r.transparent };
    }
    renderer = seqRenderer.r;
    if (renderer.domElement.width !== w || renderer.domElement.height !== h) renderer.setSize(w, h, false);
  } else renderer = makeRenderer(w, h, r.transparent);
  const pt = engine === 'path' ? newPathTracer(renderer) : null;
  const out = document.createElement('canvas');
  let passes = null as Passes | null;
  try {
    await renderFrame(d, renderer, pt, frame, { cancelled: false }, () => undefined, useCompositor ? (b) => { passes = capturePasses(d, renderer, b.scene, b.camera!, r.transparent); } : undefined, { w, h });
    if (passes) return await compositeFrame(d, passes, frame, out);
    return snapshot(renderer.domElement, out);
  } finally {
    pt?.dispose();
    if (!keep) { renderer.dispose(); renderer.forceContextLoss(); }
  }
}
