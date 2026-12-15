/// <reference lib="webworker" />
// Runs CuraEngine (WebAssembly) on one slice job, then parses the G-code for the preview.
import CuraEngine from './CuraEngine.js';
import { parseGcode } from '../gcode/parse';
import { runCura, type SliceJob } from './run';

export type { SliceJob, SliceMesh, SliceMetadata } from './run';

async function slice(job: SliceJob, progress: (p: number) => void) {
  return runCura(CuraEngine as never, job, progress);
}

self.onmessage = async (e: MessageEvent<{ id: number; job: SliceJob }>) => {
  const { id, job } = e.data;
  const post = (msg: Record<string, unknown>, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage({ id, ...msg }, transfer);
  try {
    const t0 = performance.now();
    const { bytes, log, meta } = await slice(job, (p) => post({ type: 'progress', progress: p }));
    const sliceMs = performance.now() - t0;
    post({ type: 'progress', progress: 1, stage: 'preview' });
    const text = new TextDecoder().decode(bytes);
    const parsed = parseGcode(text);
    const buf = bytes.slice().buffer;
    const transfer: Transferable[] = [buf];
    for (const v of Object.values(parsed)) if (ArrayBuffer.isView(v)) transfer.push(v.buffer as ArrayBuffer);
    post({ type: 'done', gcode: buf, parsed, meta, sliceMs, warnings: log.filter((l) => /\[WARNING\]/.test(l) && !/Unrecognized data type|mesh_rotation_matrix/.test(l)).slice(0, 20) }, [...new Set(transfer)]);
  } catch (err) {
    post({ type: 'error', error: err instanceof Error ? err.message : String(err) });
  }
};
