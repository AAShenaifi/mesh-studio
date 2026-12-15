// Main-thread side of the G-code parser worker.
import type { GParsed } from './gparse';
import type { BgcodeFile } from './bgcode';
import type { GWorkerOut } from './gview.worker';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: ParseReply) => void; reject: (e: Error) => void; progress?: (f: number) => void }>();

export interface ParseReply { parsed: GParsed; text?: string; bgcode?: Omit<BgcodeFile, 'gcode'> }

function get(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./gview.worker.ts', import.meta.url), { type: 'module', name: 'gcode-view' });
  worker.onmessage = (ev: MessageEvent<GWorkerOut>) => {
    const m = ev.data, p = pending.get(m.id);
    if (!p) return;
    if (m.type === 'progress') p.progress?.(m.f);
    else if (m.type === 'error') { pending.delete(m.id); p.reject(new Error(m.message)); }
    else { pending.delete(m.id); p.resolve({ parsed: m.parsed, text: m.text, bgcode: m.bgcode }); }
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || 'G-code worker failed'));
    pending.clear();
    worker = null;
  };
  return worker;
}

/** Parses G-code text, or raw file bytes (.gcode or .bgcode), in the worker. */
export function parseInWorker(src: { text?: string; bytes?: ArrayBuffer }, progress?: (f: number) => void): Promise<ParseReply> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress });
    get().postMessage({ id, ...src }, src.bytes ? [src.bytes] : []);
  });
}
