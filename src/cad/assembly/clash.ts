// Interference detection (exact overlap volume via manifold) and clearance check (minimum distance via BVH).
import { BufferGeometry, Float32BufferAttribute, Matrix4, Uint32BufferAttribute, Vector3 } from 'three';
import { MeshBVH, type HitPointInfo } from 'three-mesh-bvh';
import { kernel } from '../../geometry/kernel';
import type { BodyMesh, Vec3 } from '../types';
import type { ClashPair, ClashReport } from './store';
import { boundsOf, soupOf, type WorldInstance } from './world';

function geomOf(bodies: BodyMesh[]): BufferGeometry {
  let nv = 0, nt = 0;
  for (const b of bodies) { nv += b.vertices.length; nt += b.triangles.length; }
  const pos = new Float32Array(nv), idx = new Uint32Array(nt);
  let ov = 0, ot = 0;
  for (const b of bodies) {
    pos.set(b.vertices, ov);
    for (let i = 0; i < b.triangles.length; i++) idx[ot + i] = b.triangles[i]! + ov / 3;
    ov += b.vertices.length; ot += b.triangles.length;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(new Uint32BufferAttribute(idx, 1));
  return g;
}

/** Minimum distance and closest world-space point pair [pA, pB] between two instances. */
export function closestPair(a: BodyMesh[], b: BodyMesh[], max = Infinity): { distance: number; points?: [Vec3, Vec3] } {
  if (!a.some((x) => x.triangles.length) || !b.some((x) => x.triangles.length)) return { distance: Infinity };
  const ga = geomOf(a), gb = geomOf(b);
  const bvh = new MeshBVH(ga);
  const t1: HitPointInfo = { point: new Vector3(), distance: Infinity, faceIndex: -1 };
  const t2: HitPointInfo = { point: new Vector3(), distance: Infinity, faceIndex: -1 };
  const hit = bvh.closestPointToGeometry(gb, new Matrix4(), t1, t2, 0, max);
  ga.dispose(); gb.dispose();
  if (!hit) return { distance: Infinity };
  return {
    distance: hit.distance,
    points: [
      [t1.point.x, t1.point.y, t1.point.z],
      [t2.point.x, t2.point.y, t2.point.z],
    ],
  };
}

/** Minimum distance between two world-space instances (0 when their surfaces touch or cross). */
export function minDistance(a: BodyMesh[], b: BodyMesh[], max = Infinity): number {
  return closestPair(a, b, max).distance;
}

/**
 * Checks every pair of instances. Pairs whose boxes are further apart than the clearance are skipped.
 * Overlap volume comes from an exact mesh intersection; clearance = minimum surface distance.
 */
export async function checkClashes(world: WorldInstance[], clearance: number): Promise<ClashReport> {
  const t0 = performance.now();
  const bb = world.map((w) => boundsOf(w.bodies));
  const near: Array<[number, number]> = [];
  for (let i = 0; i < world.length; i++) for (let j = i + 1; j < world.length; j++) {
    const A = bb[i]!, B = bb[j]!;
    let gap = 0;
    for (let k = 0; k < 3; k++) gap = Math.max(gap, A[0][k]! - B[1][k]!, B[0][k]! - A[1][k]!);
    if (gap <= clearance + 1e-6) near.push([i, j]);
  }
  const pairs: ClashPair[] = [];
  if (near.length) {
    const used = [...new Set(near.flat())];
    const slot = new Map(used.map((u, k) => [u, k]));
    const res = await kernel<{ results: Array<{ volume: number; positions?: Float32Array; error?: string }> }>('interference', {
      meshes: used.map((u) => soupOf(world[u]!.bodies)),
      names: used.map((u) => world[u]!.name),
      pairs: near.map(([i, j]) => [slot.get(i)!, slot.get(j)!]),
    });
    near.forEach(([i, j], k) => {
      const r = res.results[k]!;
      const overlap = r.volume > 1e-3;
      const cp = overlap ? { distance: 0 } : closestPair(world[i]!.bodies, world[j]!.bodies, clearance + 1);
      const distance = cp.distance;
      if (overlap || r.error || distance < clearance - 1e-9 || (clearance <= 0 && distance < 1e-6)) {
        const isClearance = !overlap && !r.error && (distance < clearance || (clearance <= 0 && distance < 1e-6));
        pairs.push({
          a: world[i]!.inst,
          b: world[j]!.inst,
          volume: overlap ? r.volume : 0,
          distance,
          points: isClearance ? cp.points : undefined,
          mesh: overlap ? r.positions : undefined,
          error: r.error,
        });
      }
    });
  }
  pairs.sort((p, q) => q.volume - p.volume || p.distance - q.distance);
  return { pairs, clearance, checked: near.length, ms: performance.now() - t0 };
}
