import { BufferGeometry, DoubleSide, Float32BufferAttribute, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { SurfaceProbe } from '../gcode/passes';

/**
 * Model surface heights for Z anti-aliasing: a BVH over the printed parts in
 * G-code coordinates; a ray straight down finds the first upward-facing surface.
 */
export function surfaceProbe(soups: Float32Array[], offset: [number, number]): SurfaceProbe {
  const n = soups.reduce((a, b) => a + b.length, 0);
  const pos = new Float32Array(n);
  let o = 0;
  for (const s of soups) {
    for (let i = 0; i < s.length; i += 3) {
      pos[o + i] = s[i]! + offset[0];
      pos[o + i + 1] = s[i + 1]! + offset[1];
      pos[o + i + 2] = s[i + 2]!;
    }
    o += s.length;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  const bvh = new MeshBVH(g);
  const ray = new Ray(new Vector3(), new Vector3(0, 0, -1));
  return (x, y, zFrom, zTo, minNz = 0.05) => {
    ray.origin.set(x, y, zTo + 1e-3);
    const hit = bvh.raycastFirst(ray, DoubleSide, 0, zTo - zFrom + 2e-3);
    if (!hit || !hit.face || hit.face.normal.z < minNz) return null;
    return hit.point.z;
  };
}

/** Topmost surface of the parts under (x, y): height and the normal's Z (null where nothing is). */
export type TopSurface = (x: number, y: number) => { z: number; nz: number } | null;

/** Topmost-surface sampler for non-planar top skins (G-code coordinates). */
export function topSurface(soups: Float32Array[], offset: [number, number]): TopSurface {
  const n = soups.reduce((a, b) => a + b.length, 0);
  const pos = new Float32Array(n);
  let o = 0, top = 0;
  for (const s of soups) {
    for (let i = 0; i < s.length; i += 3) {
      pos[o + i] = s[i]! + offset[0];
      pos[o + i + 1] = s[i + 1]! + offset[1];
      pos[o + i + 2] = s[i + 2]!;
      if (s[i + 2]! > top) top = s[i + 2]!;
    }
    o += s.length;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  const bvh = new MeshBVH(g);
  const ray = new Ray(new Vector3(), new Vector3(0, 0, -1));
  return (x, y) => {
    ray.origin.set(x, y, top + 1);
    const hit = bvh.raycastFirst(ray, DoubleSide, 0, top + 2);
    if (!hit || !hit.face) return null;
    // the face normal follows the winding; the topmost hit of a closed part faces up
    const nz = Math.abs(hit.face.normal.z);
    return { z: hit.point.z, nz };
  };
}
