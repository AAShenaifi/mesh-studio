// "Render" (Fusion: local render): renders the current render-view camera to an image at the chosen
// size and quality. Draft is rasterised with shadows; the other levels are path traced.
import { PCFSoftShadowMap, PerspectiveCamera, SRGBColorSpace, Scene, WebGLRenderer } from 'three';
import { PhysicalCamera, WebGLPathTracer } from 'three-gpu-pathtracer';
import type { BodyMesh, CadDoc } from '../types';
import { applyEnvironment, boundsOf, buildContent, toneMappingOf } from './scene';
import { QUALITY, renderOf, type CadRenderSettings } from './store';
import { denoiseCanvas, transmissiveBouncesFor } from '../../features/render/denoise';

export interface RenderJob { cancelled: boolean }
/** The finished image and how far the path tracer got. */
export interface RenderResult { canvas: HTMLCanvasElement; samples: number; total: number; stoppedEarly: boolean }
/** A final render stops here, whatever sample count it has reached. */
export const RENDER_LIMIT_MIN = 30;
export interface RenderProgress { samples: number; total: number; canvas: HTMLCanvasElement }

// Between samples, give the page a turn. Animation frames stop while the window is hidden (minimised,
// covered by other windows, another tab), which froze a render at 0 samples as soon as you looked away.
// So: a frame while the page shows (keeps the UI smooth), a message-channel turn while it is hidden
// (not throttled like timers), and a timer as a safety net in case visibility changes mid-wait.
const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
const waiting: Array<() => void> = [];
if (channel) channel.port1.onmessage = () => waiting.shift()?.();
const nextFrame = () =>
  new Promise<void>((res) => {
    let done = false;
    const go = () => { if (!done) { done = true; res(); } };
    if (typeof document !== 'undefined' && document.hidden && channel) {
      waiting.push(go);
      channel.port2.postMessage(0);
    } else {
      requestAnimationFrame(go);
      setTimeout(go, 100);
    }
  });

/** A camera for the render: same place as `from`, output aspect, depth of field when on. */
export function renderCamera(from: PerspectiveCamera, r: CadRenderSettings, bodies: BodyMesh[], aspect: number): PhysicalCamera {
  // What you see across the view is what you get: an image wider than the view keeps the view's
  // horizontal field of view (top and bottom are cropped, as the frame in the view shows).
  const va = from.aspect || aspect;
  const t = Math.tan(((r.fov * Math.PI) / 180) / 2);
  const fov = aspect > va ? (2 * Math.atan((t * va) / aspect) * 180) / Math.PI : r.fov;
  const cam = new PhysicalCamera(fov, aspect, from.near, from.far);
  cam.position.copy(from.position);
  cam.quaternion.copy(from.quaternion);
  cam.up.copy(from.up);
  const { center } = boundsOf(bodies);
  cam.focusDistance = r.focus > 0 ? r.focus : cam.position.distanceTo(center);
  // the scene is in mm, so the aperture (focal length / f-stop) is physically sized
  cam.fStop = r.dof ? Math.max(0.5, r.fStop) : 1e6;
  cam.apertureBlades = r.dof ? 6 : 0;
  cam.updateProjectionMatrix();
  return cam;
}

export function newPathTracer(renderer: WebGLRenderer, live: boolean) {
  const pt = new WebGLPathTracer(renderer);
  pt.filterGlossyFactor = 0.5;
  if (live) {
    pt.renderDelay = 60;
    pt.minSamples = 2;
    pt.fadeDuration = 200;
    pt.dynamicLowRes = true;
    pt.lowResScale = 0.25;
  } else {
    pt.renderDelay = 0;
    pt.fadeDuration = 0;
    pt.minSamples = 1;
    pt.rasterizeScene = false;
    pt.dynamicLowRes = false;
    pt.tiles.set(2, 2);
  }
  return pt;
}

function snapshot(src: HTMLCanvasElement, into: HTMLCanvasElement) {
  into.width = src.width;
  into.height = src.height;
  into.getContext('2d')!.drawImage(src, 0, 0);
  return into;
}

export async function renderImage(doc: CadDoc, bodies: BodyMesh[], view: PerspectiveCamera, hdriName: string | null, job: RenderJob, onProgress: (p: RenderProgress) => void): Promise<RenderResult> {
  const r = renderOf(doc);
  const w = Math.max(16, Math.min(8192, Math.round(r.width))), h = Math.max(16, Math.min(8192, Math.round(r.height)));
  const transparent = r.transparent || r.background === 'transparent';
  const q = QUALITY[r.quality];
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: transparent, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = toneMappingOf(r.tone);
  renderer.toneMappingExposure = r.exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  if (transparent) renderer.setClearColor(0x000000, 0);
  const scene = new Scene();
  const content = buildContent(bodies, doc, { shadows: r.quality === 'draft' });
  scene.add(content.group);
  applyEnvironment(scene, r, hdriName, transparent);
  const cam = renderCamera(view, r, bodies, w / h);
  const out = document.createElement('canvas');
  let pt: WebGLPathTracer | null = null;
  try {
    if (r.quality === 'draft') {
      renderer.render(scene, cam);
      onProgress({ samples: 1, total: 1, canvas: snapshot(canvas, out) });
      return { canvas: out, samples: 1, total: 1, stoppedEarly: false };
    }
    pt = newPathTracer(renderer, false);
    pt.bounces = q.bounces;
    pt.transmissiveBounces = transmissiveBouncesFor(q.bounces);
    pt.setScene(scene, cam);
    let last = -1;
    const started = performance.now();
    let stoppedEarly = false;
    while (pt.samples < q.samples && !job.cancelled) {
      pt.renderSample();
      if (Math.floor(pt.samples) !== last) {
        last = Math.floor(pt.samples);
        // copying a large canvas each sample is slow: preview every few samples
        if (last % 4 === 0 || last >= q.samples) onProgress({ samples: pt.samples, total: q.samples, canvas: snapshot(canvas, out) });
      }
      await nextFrame();
      if (performance.now() - started > RENDER_LIMIT_MIN * 60 * 1000) { stoppedEarly = pt.samples < q.samples; break; }
    }
    const samples = Math.floor(pt.samples);
    if (r.denoise && samples > 0) denoiseCanvas(renderer, samples);
    return { canvas: snapshot(canvas, out), samples, total: q.samples, stoppedEarly };
  } finally {
    pt?.dispose();
    content.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

export function canvasBlob(c: HTMLCanvasElement, format: 'png' | 'jpeg'): Promise<Blob> {
  if (format === 'jpeg') {
    // JPEG has no alpha: flatten onto white
    const flat = document.createElement('canvas');
    flat.width = c.width;
    flat.height = c.height;
    const g = flat.getContext('2d')!;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(c, 0, 0);
    c = flat;
  }
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the image.'))), format === 'png' ? 'image/png' : 'image/jpeg', 0.95));
}
