// Compositor client: default node tree, evaluation in a Web Worker (main-thread fallback), and the
// glue that turns a finished render (+ its passes) into the composited canvas.
import type { Camera, Scene, WebGLRenderer } from 'three';
import { evaluate, type CompGraph, type EvalCtx, type EvalResult, type Passes } from './engine';
import { fromBytes, toBytes, type Img } from './image';
import { renderPasses } from './passes';
import type { CompNode, CompositorData } from './types';
import type { StudioDoc } from '../types';
import { canvasOf } from '../textures';

let seq = 0;
export const compId = () => `cn${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Render Layers → Composite, plus a Viewer (what "Use Nodes" gives in Blender). */
export function defaultCompositor(): CompositorData {
  const rl: CompNode = { id: compId(), type: 'rlayers', x: 40, y: 60, values: {} };
  const co: CompNode = { id: compId(), type: 'composite', x: 520, y: 40, values: {} };
  const vi: CompNode = { id: compId(), type: 'viewer', x: 520, y: 170, values: {} };
  return { enabled: true, nodes: [rl, co, vi], links: [{ from: rl.id, out: 'Image', to: co.id, in: 'Image' }, { from: rl.id, out: 'Image', to: vi.id, in: 'Image' }], activeViewer: vi.id };
}

export const compositorOn = (doc: StudioDoc) => !!doc.compositor?.enabled && doc.compositor.nodes.some((n) => n.type === 'composite' && !n.mute);

// ---------------------------------------------------------------- worker

let worker: Worker | null = null;
let workerBroken = false;
let reqId = 0;
const pending = new Map<number, { res: (r: EvalResult) => void; rej: (e: Error) => void }>();

function getWorker(): Worker | null {
  if (workerBroken) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'compositor' });
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: EvalResult; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.res(e.data.result!);
      else p.rej(new Error(e.data.error));
    };
    worker.onerror = () => {
      workerBroken = true;
      for (const p of pending.values()) p.rej(new Error('Compositor worker failed'));
      pending.clear();
      worker = null;
    };
  } catch {
    workerBroken = true;
    return null;
  }
  return worker;
}

/** Evaluates a node tree (in the worker when available). The ctx images are copied, not moved. */
export async function evaluateAsync(graph: CompGraph, ctx: EvalCtx, viewer?: string): Promise<EvalResult> {
  const w = getWorker();
  if (!w) return evaluate(graph, ctx, viewer);
  try {
    return await new Promise<EvalResult>((res, rej) => {
      const id = ++reqId;
      pending.set(id, { res, rej });
      w.postMessage({ id, graph: { nodes: graph.nodes, links: graph.links }, ctx, viewer });
    });
  } catch {
    return evaluate(graph, ctx, viewer);
  }
}

// ---------------------------------------------------------------- inputs

/** Decoded doc textures used by Image nodes. */
export function nodeImages(doc: StudioDoc, comp: CompositorData): Record<string, Img> {
  const out: Record<string, Img> = {};
  for (const n of comp.nodes) {
    if (n.type !== 'image') continue;
    const id = String(n.values.image ?? '');
    const t = doc.textures?.find((x) => x.id === id);
    if (!t || out[id]) continue;
    const c = canvasOf(t);
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    out[id] = fromBytes(d, c.width, c.height);
  }
  return out;
}

export function evalCtx(doc: StudioDoc, passes: Passes | undefined, frame: number, w: number, h: number): EvalCtx {
  const tl = doc.timeline ?? { start: 1, end: 250, fps: 24, frame: 1 };
  return { w, h, passes, frame, fps: tl.fps, start: tl.start, end: tl.end, images: doc.compositor ? nodeImages(doc, doc.compositor) : {} };
}

/** Float image → canvas (sRGB 8-bit). */
export function imgToCanvas(im: Img, into?: HTMLCanvasElement): HTMLCanvasElement {
  const c = into ?? document.createElement('canvas');
  c.width = im.w;
  c.height = im.h;
  const id = new ImageData(im.w, im.h);
  toBytes(im, id.data);
  c.getContext('2d')!.putImageData(id, 0, 0);
  return c;
}

/** Last passes rendered (the editor's backdrop works on them without re-rendering). */
export const lastPasses: { passes: Passes | null; frame: number } = { passes: null, frame: 0 };

/**
 * Called by the renderer right after a frame is drawn (scene still alive): renders the extra passes
 * when the compositor is on. Returns null when it is off.
 */
export function capturePasses(doc: StudioDoc, renderer: WebGLRenderer, scene: Scene, camera: Camera, transparent: boolean): Passes | null {
  if (!compositorOn(doc)) return null;
  return renderPasses(renderer, scene, camera, renderer.domElement, doc, transparent);
}

/** Runs the compositor on captured passes: the Composite output as a canvas. */
export async function compositeFrame(doc: StudioDoc, passes: Passes, frame: number, into?: HTMLCanvasElement): Promise<HTMLCanvasElement> {
  const comp = doc.compositor!;
  lastPasses.passes = passes;
  lastPasses.frame = frame;
  const r = await evaluateAsync(comp, evalCtx(doc, passes, frame, passes.image.w, passes.image.h), comp.activeViewer);
  if (r.errors.length) console.info('Compositor:', r.errors.join('; '));
  return imgToCanvas(r.composite ?? passes.image, into);
}
