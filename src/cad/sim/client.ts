import type { FeaInput, FeaOutput, ThermalInput, ThermalOutput } from './fea';

let worker: Worker | null = null;
let seq = 0;
let rejectPending: ((e: Error) => void) | null = null;

function run<TOut>(kind: 'thermal' | undefined, input: FeaInput | ThermalInput, transfer: ArrayBuffer[], onProgress?: (msg: string, frac: number) => void): Promise<TOut> {
  cancelFea();
  const w = new Worker(new URL('./fea.worker.ts', import.meta.url), { type: 'module', name: 'fea' });
  worker = w;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    rejectPending = reject;
    w.onmessage = (e: MessageEvent<{ id: number; ok?: boolean; out?: TOut; error?: string; progress?: { msg: string; frac: number } }>) => {
      if (e.data.id !== id) return;
      if (e.data.progress) { onProgress?.(e.data.progress.msg, e.data.progress.frac); return; }
      w.terminate();
      if (worker === w) worker = null;
      rejectPending = null;
      if (e.data.ok) resolve(e.data.out!);
      else reject(new Error(e.data.error ?? 'Simulation failed'));
    };
    w.onerror = (e) => { w.terminate(); if (worker === w) worker = null; rejectPending = null; reject(new Error(e.message || 'Simulation worker crashed')); };
    w.postMessage({ id, kind, input }, transfer);
  });
}

/** Runs a static/modal solve in the simulation worker. A new run cancels the previous one (the worker is restarted). */
export function runFea(input: FeaInput, onProgress?: (msg: string, frac: number) => void): Promise<FeaOutput> {
  return run<FeaOutput>(undefined, input, [input.grid.solid.buffer as ArrayBuffer, input.fixed.buffer as ArrayBuffer, input.force.buffer as ArrayBuffer], onProgress);
}

/** Runs a steady-state thermal solve in the simulation worker. */
export function runThermal(input: ThermalInput, onProgress?: (msg: string, frac: number) => void): Promise<ThermalOutput> {
  const transfer: ArrayBuffer[] = [
    input.grid.solid.buffer as ArrayBuffer,
    input.fixedT.buffer as ArrayBuffer,
    input.tValue.buffer as ArrayBuffer,
    input.flux.buffer as ArrayBuffer,
  ];
  if (input.convH) transfer.push(input.convH.buffer as ArrayBuffer);
  if (input.convHTinf) transfer.push(input.convHTinf.buffer as ArrayBuffer);
  return run<ThermalOutput>('thermal', input, transfer, onProgress);
}
export function cancelFea() {
  if (worker) { worker.terminate(); worker = null; }
  if (rejectPending) { const r = rejectPending; rejectPending = null; r(new Error('Cancelled')); }
}
