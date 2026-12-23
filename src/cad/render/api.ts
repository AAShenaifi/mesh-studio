// Test / power-user hooks for the Render tab (window.__meshStudio.render()).
import { Vector3 } from 'three';
import { safeName } from '../../features/export/writers';
import { useCadStore } from '../cadStore';
import { canvasBlob, RENDER_LIMIT_MIN, renderImage, type RenderJob } from './finalRender';
import { renderOf, useRenderUI } from './store';
import { fitCamera, view } from './view';

export { assignAppearance, QUALITY, RENDER_DEFAULTS, renderOf, setRender, tweakAppearance, useRenderUI, type CadRenderSettings } from './store';
export { APPEARANCES, appearanceById } from './appearances';
export { ENV_PRESETS } from './scene';
export { RENDER_LIMIT_MIN, renderImage, canvasBlob } from './finalRender';
export { view, fitCamera };

const DIRS: Record<string, [number, number, number]> = {
  iso: [1, -1.35, 0.85], front: [0, -1, 0.0001], back: [0, 1, 0.0001], left: [-1, 0, 0.0001], right: [1, 0, 0.0001], top: [0, -0.0001, 1], bottom: [0, -0.0001, -1],
};

/** Aims the render camera at the part from a named direction (needs the Render tab on screen). */
export function aimRender(dir = 'iso') {
  const bodies = useCadStore.getState().build?.bodies ?? [];
  if (!view.camera) throw new Error('The Render tab is not on screen.');
  const d = DIRS[dir];
  if (!d) throw new Error(`view must be one of ${Object.keys(DIRS).join(', ')}.`);
  fitCamera(bodies, new Vector3(...d));
}

let running: RenderJob | null = null;

/** Final (path-traced) render from the Render tab's camera. The image also goes to the tab's gallery. */
export async function renderNow(onProgress?: (samples: number, total: number) => void) {
  const s = useCadStore.getState();
  const bodies = s.build?.bodies ?? [];
  if (!bodies.length) throw new Error('There is no CAD part to render. Build one in the CAD tab first.');
  if (!view.camera) throw new Error('The Render tab is not on screen.');
  if (running) throw new Error('A render is already running.');
  const r = renderOf(s.doc);
  const job: RenderJob = { cancelled: false };
  running = job;
  const wasLive = useRenderUI.getState().inCanvas;
  if (wasLive) useRenderUI.setState({ inCanvas: false });
  try {
    const out = await renderImage(s.doc, bodies, view.camera, useRenderUI.getState().hdriName, job, (p) => onProgress?.(p.samples, p.total));
    const blob = await canvasBlob(out.canvas, r.format);
    const ext = r.format === 'png' ? 'png' : 'jpg';
    const name = `${safeName(s.doc.name)}-render.${ext}`;
    useRenderUI.setState({ gallery: [{ url: URL.createObjectURL(blob), name, w: out.canvas.width, h: out.canvas.height, time: Date.now(), blob }, ...useRenderUI.getState().gallery] });
    return { blob, name, width: out.canvas.width, height: out.canvas.height, samples: out.samples, total: out.total, stoppedEarly: out.stoppedEarly, limitMinutes: RENDER_LIMIT_MIN };
  } finally {
    running = null;
    if (wasLive) useRenderUI.setState({ inCanvas: true });
  }
}

/** Stops a running render; the image so far is kept. */
export function stopRender() { if (running) running.cancelled = true; }
