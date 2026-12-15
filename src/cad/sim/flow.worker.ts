/// <reference lib="webworker" />
import { flowPart, runFlow, type FlowInput } from './flow';

type Msg = { kind: 'single'; inp: FlowInput } | { kind: 'part'; inp: FlowInput; f: SharedArrayBuffer; g: SharedArrayBuffer; sums: SharedArrayBuffer[]; ctrl: SharedArrayBuffer; z0: number; z1: number; workers: number; id: number };
self.onmessage = (e: MessageEvent<Msg>) => {
  const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
  try {
    const d = e.data;
    if (d.kind === 'single') {
      const out = runFlow(d.inp, (f) => post({ progress: f }));
      post({ ok: true, out }, [out.speed.buffer, out.pressure.buffer, out.ux.buffer, out.uy.buffer, out.uz.buffer, out.history.buffer]);
      return;
    }
    const ctrl = new Int32Array(d.ctrl);
    // all slabs wait for each other here every step
    const barrier = () => {
      const gen = Atomics.load(ctrl, 1);
      if (Atomics.add(ctrl, 0, 1) === d.workers - 1) { Atomics.store(ctrl, 0, 0); Atomics.add(ctrl, 1, 1); Atomics.notify(ctrl, 1); }
      else Atomics.wait(ctrl, 1, gen);
    };
    const r = flowPart(d.inp, { f: new Float32Array(d.f), g: new Float32Array(d.g), sumU: new Float64Array(d.sums[0]!), sumP: new Float64Array(d.sums[1]!), sumUx: new Float64Array(d.sums[2]!), sumUy: new Float64Array(d.sums[3]!), sumUz: new Float64Array(d.sums[4]!), z0: d.z0, z1: d.z1, barrier }, d.id === 0 ? (f) => post({ progress: f }) : undefined);
    post({ ok: true, part: r });
  } catch (err) { post({ ok: false, error: err instanceof Error ? err.message : String(err) }); }
};
