import type { Gray, LithoMesh, LithoSettings } from './types';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (m: LithoMesh) => void; reject: (e: Error) => void }>();

function w() {
  if (worker) return worker;
  worker = new Worker(new URL('./litho.worker.ts', import.meta.url), { type: 'module', name: 'lithophane' });
  worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: LithoMesh; error?: string }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.result!);
    else p.reject(new Error(e.data.error ?? 'Lithophane failed'));
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(`Lithophane worker crashed: ${e.message || 'out of memory?'}`));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/** Builds the lithophane off the main thread. */
export function buildInWorker(img: Gray, s: LithoSettings, res?: number): Promise<LithoMesh> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w().postMessage({ id, img, s, res });
  });
}

/** Mesh spacing for a preview of at most ~`cells` grid cells. */
export function previewRes(s: LithoSettings, aspect: number, cells = 50_000) {
  const round = s.shape === 'cylinder' || s.shape === 'lamp' || s.shape === 'globe';
  const w = round ? Math.PI * s.diameter : s.size + 2 * s.border;
  const h = round ? (s.shape === 'globe' ? s.diameter * 1.6 : w * aspect) : s.size * aspect + 2 * s.border;
  return Math.max(s.resolution, Math.sqrt((w * h) / cells));
}
