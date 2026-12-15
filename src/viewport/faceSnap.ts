// Face snapping while moving: rays from the moving object's surface along each dragged axis find the real
// surface of the objects around it (not just their bounding boxes), so a part can be set down on a slope,
// a curved top or into a recess and end up touching.
import { Box3, Matrix4, Ray, Raycaster, Vector3, type Mesh } from 'three';
import { ensureBoundsTree, objectMatrix } from '../scene/geometry';
import { weld } from '../geometry/meshOps';
import type { SceneObject } from '../scene/types';

const AXES = ['x', 'y', 'z'] as const;
const MAX_SAMPLES = 400;

/** Surface points of `o` in its local space: corners plus points spread over the faces by area (about 600). */
export function surfaceSamples(o: SceneObject): Vector3[] {
  const p = o.geometry.getAttribute('position').array as Float32Array;
  const { verts, count } = weld(p, 1e-4);
  const out: Vector3[] = [];
  const step = Math.max(1, Math.floor(count / MAX_SAMPLES));
  for (let i = 0; i < count; i += step) out.push(new Vector3(verts[i * 3]!, verts[i * 3 + 1]!, verts[i * 3 + 2]!));
  const tris = p.length / 9;
  const area: number[] = [];
  let total = 0;
  const A = new Vector3(), B = new Vector3(), C = new Vector3();
  for (let t = 0; t < tris; t++) {
    A.fromArray(p, t * 9); B.fromArray(p, t * 9 + 3); C.fromArray(p, t * 9 + 6);
    const a = B.clone().sub(A).cross(C.clone().sub(A)).length() / 2;
    area.push(a);
    total += a;
  }
  // deterministic spread: each triangle gets points on a barycentric grid in proportion to its area
  let carry = 0;
  for (let t = 0; t < tris && total > 0; t++) {
    carry += (area[t]! / total) * MAX_SAMPLES * 2;
    const n = Math.floor(carry);
    if (n < 1) continue;
    carry -= n;
    const k = Math.max(1, Math.round(Math.sqrt(n * 2)));
    A.fromArray(p, t * 9); B.fromArray(p, t * 9 + 3); C.fromArray(p, t * 9 + 6);
    for (let i = 0; i <= k; i++) for (let j = 0; j <= k - i; j++) {
      const u = i / k, v = j / k;
      out.push(A.clone().multiplyScalar(1 - u - v).addScaledVector(B, u).addScaledVector(C, v));
    }
  }
  return out;
}

/**
 * Smallest move along each dragged axis (within `dist`) that makes the moving surface touch another object's
 * surface. `samples` are world points of the moving object at its current position.
 */
export function snapToFaces(samples: Vector3[], targets: Mesh[], axes: string, dist: number, moving?: Mesh): { delta: Vector3; hits: string[] } {
  const delta = new Vector3();
  const hits: string[] = [];
  if (!targets.length || !samples.length) return { delta, hits };
  const box = new Box3().setFromPoints(samples).expandByScalar(dist);
  const near = targets.filter((m) => {
    m.geometry.boundingBox ?? m.geometry.computeBoundingBox();
    return new Box3().copy(m.geometry.boundingBox!).applyMatrix4(m.matrixWorld).intersectsBox(box);
  });
  if (!near.length) return { delta, hits };
  near.forEach((m) => ensureBoundsTree(m.geometry));
  const rc = new Raycaster();
  (rc as Raycaster & { firstHitOnly?: boolean }).firstHitOnly = true;
  rc.far = dist;
  for (const [i, a] of AXES.entries()) {
    if (!axes.toLowerCase().includes(a)) continue;
    let best = Infinity;
    for (const sign of [1, -1]) {
      const dir = new Vector3().setComponent(i, sign);
      for (const p of samples) {
        // start a hair behind the point so touching surfaces still count
        rc.ray = new Ray(p.clone().addScaledVector(dir, -1e-4), dir);
        const h = rc.intersectObjects(near, false)[0];
        if (h && h.distance - 1e-4 < Math.abs(best)) best = sign * Math.max(0, h.distance - 1e-4);
      }
      // the other way round: points of the other objects (a cone tip, an edge) towards the moving surface
      if (moving) {
        moving.updateMatrixWorld();
        ensureBoundsTree(moving.geometry);
        const back = dir.clone().negate();
        for (const m of near) {
          const pos = m.geometry.getAttribute('position');
          const stride = Math.max(1, Math.floor(pos.count / 400));
          const q = new Vector3();
          for (let k = 0; k < pos.count; k += stride) {
            q.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld);
            if (!box.containsPoint(q)) continue;
            rc.ray = new Ray(q.clone().addScaledVector(back, -1e-4), back);
            const h = rc.intersectObject(moving, false)[0];
            if (h && h.distance - 1e-4 < Math.abs(best)) best = sign * Math.max(0, h.distance - 1e-4);
          }
        }
      }
    }
    if (best !== Infinity && Math.abs(best) > 1e-6) {
      delta.setComponent(i, best);
      hits.push(`${a.toUpperCase()} on a face`);
    }
  }
  return { delta, hits };
}

/** World samples of `o` shifted by `offset` (the drag so far). */
export function worldSamples(local: Vector3[], o: SceneObject, offset: Vector3): Vector3[] {
  const m: Matrix4 = objectMatrix(o);
  return local.map((p) => p.clone().applyMatrix4(m).add(offset));
}
