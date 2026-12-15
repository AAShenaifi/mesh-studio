/// <reference lib="webworker" />
// Resin slicing off the main thread.
import Module, { type ManifoldToplevel } from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { runResin, type ResinJob } from './engine';

let wasmP: Promise<ManifoldToplevel> | null = null;
const wasm = () => (wasmP ??= Module({ locateFile: () => wasmUrl }).then((m) => { m.setup(); return m; }));

self.onmessage = async (e: MessageEvent<{ id: number; job: ResinJob }>) => {
  const { id, job } = e.data;
  const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
  try {
    const r = await runResin(await wasm(), job, (f, what) => post({ id, progress: f, what }));
    post({ id, ok: true, result: r }, [r.areas.buffer, r.mesh.buffer, r.supportMesh.buffer]);
  } catch (err) {
    post({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
