// Wall-thickness check (3D Builder-style, reimplemented): from the middle of every triangle a ray
// goes straight inwards; the distance to the opposite wall is the local thickness. Kept free of
// React / r3f / stores so it can run in the Studio Print panel's adapter (src/studio/printThickness)
// and in Node engine tests. The React UI (Thickness.tsx) re-exports these.
import { BufferGeometry, DoubleSide, Ray, Vector3 } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import { ensureBoundsTree } from '../../scene/geometry';
import { originalTriangle } from '../paint/meshQuery';
import type { SceneObject } from '../../scene/types';

export interface ThicknessResult {
  record: SceneObject;
  min: number;
  thin: number[];
  thinArea: number;
  checked: number;
}

/** Thickness per triangle (in world mm, assuming roughly uniform scale). */
export function checkThickness(o: SceneObject, limit: number): ThicknessResult {
  ensureBoundsTree(o.geometry);
  const bvh = (o.geometry as BufferGeometry & { boundsTree: MeshBVH }).boundsTree;
  const p = o.geometry.getAttribute('position').array as Float32Array;
  const tris = p.length / 9;
  const scale = (Math.abs(o.scale[0]) + Math.abs(o.scale[1]) + Math.abs(o.scale[2])) / 3 || 1;
  const ray = new Ray();
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3();
  const thin: number[] = [];
  let min = Infinity, thinArea = 0;
  for (let t = 0; t < tris; t++) {
    a.set(p[t * 9]!, p[t * 9 + 1]!, p[t * 9 + 2]!);
    b.set(p[t * 9 + 3]!, p[t * 9 + 4]!, p[t * 9 + 5]!);
    c.set(p[t * 9 + 6]!, p[t * 9 + 7]!, p[t * 9 + 8]!);
    n.copy(b).sub(a).cross(c.clone().sub(a));
    const area2 = n.length();
    if (area2 < 1e-12) continue;
    n.divideScalar(area2);
    ray.origin.copy(a).add(b).add(c).divideScalar(3).addScaledVector(n, -1e-4);
    ray.direction.copy(n).negate();
    const hit = bvh.raycastFirst(ray, DoubleSide);
    if (!hit || originalTriangle(o.geometry, hit.faceIndex ?? -1) === t) continue;
    const d = hit.distance * scale;
    if (d < min) min = d;
    if (d < limit) {
      thin.push(t);
      thinArea += (area2 / 2) * scale * scale;
    }
  }
  return { record: o, min, thin, thinArea, checked: tris };
}
