import type { BuildResult, CadDoc } from '../types';
import type { BuildOutput } from './build';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function w() {
  if (worker) return worker;
  worker = new Worker(new URL('./cad.worker.ts', import.meta.url), { type: 'module', name: 'cad-kernel' });
  worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.result);
    else p.reject(new Error(e.data.error ?? 'CAD kernel error'));
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(`The CAD kernel crashed: ${e.message || 'out of memory?'}`));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

function call<T>(msg: Record<string, unknown>): Promise<T> {
  const id = ++seq;
  const doc = msg.doc as CadDoc | undefined;
  // a script feature could loop forever: stop the kernel after a while
  const scripted = !!doc?.features.some((f) => f.type === 'script' && !f.suppressed);
  return new Promise<T>((resolve, reject) => {
    let timer = 0;
    const done = (fn: () => void) => { window.clearTimeout(timer); fn(); };
    pending.set(id, { resolve: (v) => done(() => resolve(v as T)), reject: (e) => done(() => reject(e)) });
    if (scripted) {
      timer = window.setTimeout(() => {
        if (!pending.has(id)) return;
        for (const p of pending.values()) p.reject(new Error('A script feature ran for more than 90 s and was stopped (endless loop?).'));
        pending.clear();
        worker?.terminate();
        worker = null;
      }, 90000);
    }
    w().postMessage({ ...msg, id });
  });
}

export type CadBuild = BuildResult & Pick<BuildOutput, 'solved'>;

/** Rebuilds the document (OpenCascade in a worker). */
export const buildCad = (doc: CadDoc, tolerance = 0.05) => call<CadBuild>({ type: 'build', doc, tolerance });
/** Re-attaches references that no longer resolve to the nearest matching faces / edges. */
export const repairCad = (doc: CadDoc) => call<{ doc: CadDoc; repairs: number; errors: Record<string, string> }>({ type: 'repair', doc });
/** Exact STEP (AP214) text of the document's bodies. */
export const stepOfCad = (doc: CadDoc) => call<{ step: string; errors: Record<string, string> }>({ type: 'step', doc });
/** Curvatures (two per mesh vertex) of every body, then every surface, for the same mesh as buildCad. */
export const curvatureCad = (doc: CadDoc, tolerance = 0.05) => call<Float32Array[]>({ type: 'curvature', doc, tolerance });
