// Main-thread client of the CAM worker.
import type { CamRequest, TestSpec } from './cam.worker';
import type { Curve } from './ops';
import type { Hole, Op, OpResult, Setup, StockInfo, Tool } from '../types';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

type Req = CamRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

function call<T>(req: Req, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./cam.worker.ts', import.meta.url), { type: 'module', name: 'cam' });
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error ?? 'CAM worker failed'));
    };
  }
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ ...req, id }, transfer);
  });
}

export interface PartInfo { holes: Hole[]; flats: number[]; partError: string; min: [number, number, number]; max: [number, number, number] }

export const loadPart = (key: string, positions: Float32Array) => call<PartInfo>({ type: 'part', key, positions: positions.slice() });
export const computeOps = (setup: Setup, ops: Op[], tools: Tool[], curves: Record<string, Curve[]>) =>
  call<{ results: Record<string, OpResult>; stock: StockInfo }>({ type: 'compute', setup, ops, tools, curves });
export const clearance = (pts: Float32Array, tool: Tool, stride = 1, mode: 'ball' | 'heightfield' = 'ball') =>
  call<{ worst: number; at: number; mean: number }>({ type: 'clearance', pts: pts.slice(), tool, stride, mode });
export const testPart = (spec: TestSpec) => call<{ positions: Float32Array; volume: number }>({ type: 'testPart', spec });
