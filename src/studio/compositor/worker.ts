// Compositor worker: evaluates a node graph on float images off the main thread.
import { evaluate, type CompGraph, type EvalCtx } from './engine';

interface Req { id: number; graph: CompGraph; ctx: EvalCtx; viewer?: string }

self.onmessage = (e: MessageEvent<Req>) => {
  const { id, graph, ctx, viewer } = e.data;
  try {
    const r = evaluate(graph, ctx, viewer);
    const transfer: Transferable[] = [];
    if (r.composite) transfer.push(r.composite.d.buffer);
    if (r.viewer) transfer.push(r.viewer.d.buffer);
    (self as unknown as Worker).postMessage({ id, ok: true, result: r }, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
