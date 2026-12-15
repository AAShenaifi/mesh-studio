// Runs the STEP writer in a worker; falls back to the main thread if workers are unavailable.
import { lastStepStats, stepFile } from './moreWriters';
import type { ExportPart } from './writers';
import type { Unit } from '../../settings/units';

let worker: Worker | null = null;
let seq = 0;

export async function buildStep(parts: ExportPart[], palette: string[], unit: Unit, fileName: string, curved: boolean): Promise<string> {
  try {
    worker ??= new Worker(new URL('./stepWrite.worker.ts', import.meta.url), { type: 'module', name: 'step-export' });
  } catch {
    return stepFile(parts, palette, unit, fileName, curved);
  }
  const id = ++seq;
  const w = worker;
  return new Promise<string>((resolve, reject) => {
    const onMsg = (e: MessageEvent<{ id: number; text?: string; stats?: typeof lastStepStats.parts; error?: string }>) => {
      if (e.data.id !== id) return;
      w.removeEventListener('message', onMsg);
      if (e.data.error !== undefined) return reject(new Error(e.data.error));
      lastStepStats.parts = e.data.stats ?? [];
      resolve(e.data.text!);
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, parts, palette, unit, fileName, curved });
  });
}
