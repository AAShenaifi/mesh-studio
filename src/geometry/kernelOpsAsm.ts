// Assembly interference: exact overlap volume of instance pairs (manifold intersection).
import { fromManifold, keep, registerOp, toManifold } from './kernelCore';
import type { Manifold as ManifoldT } from 'manifold-3d';

interface InterfereArgs { meshes: Float32Array[]; names: string[]; pairs: Array<[number, number]> }

registerOp('interference', (async (a: InterfereArgs) => {
  const cache = new Map<number, ManifoldT | Error>();
  const get = async (i: number) => {
    let m = cache.get(i);
    if (!m) {
      try { m = await toManifold({ positions: a.meshes[i]!, faceColors: new Uint16Array(a.meshes[i]!.length / 9) }, a.names[i] ?? `Part ${i + 1}`); }
      catch (e) { m = e instanceof Error ? e : new Error(String(e)); }
      cache.set(i, m);
    }
    return m;
  };
  const results: Array<{ volume: number; positions?: Float32Array; error?: string }> = [];
  for (const [i, j] of a.pairs) {
    const A = await get(i), B = await get(j);
    if (A instanceof Error || B instanceof Error) { results.push({ volume: 0, error: (A instanceof Error ? A : (B as Error)).message }); continue; }
    const x = keep(A.intersect(B));
    const volume = x.isEmpty() ? 0 : x.volume();
    results.push(volume > 1e-6 ? { volume, positions: fromManifold(x, () => 0).positions } : { volume: 0 });
  }
  return { results };
}) as never);
