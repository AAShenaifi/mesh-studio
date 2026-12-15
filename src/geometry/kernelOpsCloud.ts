// Surface from a scanned point cloud with normals: the signed distance to the nearest points' tangent planes,
// turned into a closed mesh with Manifold's level set.
import { KernelError, fromManifold, keep, registerOp, wasm } from './kernelCore';
import { KdTree } from '../features/pointcloud/cloud';

registerOp('pointsToMesh', (async (a: { pts: Float32Array; nrm: Float32Array; cell: number; color: number }) => {
  const { Manifold } = await wasm();
  const n = a.pts.length / 3;
  if (n < 20) throw new KernelError('Too few points to make a surface.');
  const t = new KdTree(a.pts);
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, a.pts[i * 3 + k]!); hi[k] = Math.max(hi[k]!, a.pts[i * 3 + k]!); }
  // typical spacing of the points
  let sp = 0;
  const ss = Math.max(1, Math.floor(n / 500));
  let cnt = 0;
  for (let i = 0; i < n; i += ss) { const r = t.knn(a.pts[i * 3]!, a.pts[i * 3 + 1]!, a.pts[i * 3 + 2]!, 2); if (r.d[1] !== undefined) { sp += Math.sqrt(r.d[1]); cnt++; } }
  sp /= Math.max(1, cnt);
  const size = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  const cell = a.cell > 0 ? a.cell : Math.max(sp * 2, size / 90);
  const pad = cell * 3;
  lo = lo.map((v) => v - pad); hi = hi.map((v) => v + pad);
  if (((hi[0]! - lo[0]!) / cell) * ((hi[1]! - lo[1]!) / cell) * ((hi[2]! - lo[2]!) / cell) > 2.5e7) throw new KernelError('The detail is too fine for this scan. Use a larger detail size.');
  const sdf = (v: [number, number, number]) => {
    const r = t.knn(v[0], v[1], v[2], 6);
    let s = 0, w = 0;
    for (let k = 0; k < r.i.length; k++) {
      const j = r.i[k]!, ww = 1 / (r.d[k]! + sp * sp * 0.25);
      s += ww * ((v[0] - a.pts[j * 3]!) * a.nrm[j * 3]! + (v[1] - a.pts[j * 3 + 1]!) * a.nrm[j * 3 + 1]! + (v[2] - a.pts[j * 3 + 2]!) * a.nrm[j * 3 + 2]!);
      w += ww;
    }
    // level set keeps positive values inside
    return -s / w;
  };
  const m = keep(Manifold.levelSet(sdf as never, { min: lo as [number, number, number], max: hi as [number, number, number] }, cell, 0));
  if (m.isEmpty()) throw new KernelError('No closed surface could be made. Estimate the normals first.');
  return { mesh: fromManifold(m, () => a.color), cell, spacing: sp, volume: m.volume() };
}) as never);
