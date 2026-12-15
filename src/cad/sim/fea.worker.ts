/// <reference lib="webworker" />
// Simulation worker: runs the voxel FEA (elastic or thermal) solve off the main thread.
import { solveFea, solveThermal, type FeaInput, type ThermalInput } from './fea';

self.onmessage = (e: MessageEvent<{ id: number; kind?: 'thermal'; input: FeaInput | ThermalInput }>) => {
  const { id, kind, input } = e.data;
  try {
    let last = 0;
    const onProgress = (msg: string, frac: number) => {
      const now = Date.now();
      if (now - last > 150) { last = now; (self as unknown as Worker).postMessage({ id, progress: { msg, frac } }); }
    };
    if (kind === 'thermal') {
      const out = solveThermal(input as ThermalInput, onProgress);
      (self as unknown as Worker).postMessage({ id, ok: true, out }, [out.T.buffer as ArrayBuffer, out.active.buffer as ArrayBuffer]);
      return;
    }
    const out = solveFea(input as FeaInput, onProgress);
    const transfer: Transferable[] = [
      out.u.buffer as ArrayBuffer,
      out.vm.buffer as ArrayBuffer,
      out.active.buffer as ArrayBuffer,
      ...(out.sxx ? [out.sxx.buffer as ArrayBuffer] : []),
      ...(out.syy ? [out.syy.buffer as ArrayBuffer] : []),
      ...(out.szz ? [out.szz.buffer as ArrayBuffer] : []),
      ...(out.s1 ? [out.s1.buffer as ArrayBuffer] : []),
      ...(out.s3 ? [out.s3.buffer as ArrayBuffer] : []),
      ...(out.tauMax ? [out.tauMax.buffer as ArrayBuffer] : []),
      ...(out.strainEq ? [out.strainEq.buffer as ArrayBuffer] : []),
      ...(out.shapes ?? []).slice(1).map((s) => s.buffer as ArrayBuffer),
    ];
    (self as unknown as Worker).postMessage({ id, ok: true, out }, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
