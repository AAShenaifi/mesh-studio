// Adapter: run the shared wall-thickness check (features/analysis/thickness) on a Studio Poly mesh.
// The Studio model is a Poly, but checkThickness wants a SceneObject with a BufferGeometry. We bake
// the object's world transform into a throwaway soup geometry and feed a minimal object with unit
// scale (the transform is already applied), reusing the real algorithm without duplicating it.
import { BufferGeometry, Float32BufferAttribute } from 'three';
import { checkThickness, type ThicknessResult } from '../features/analysis/wallThickness';
import { toSoup, type Poly } from './mesh/poly';
import type { SceneObject } from '../scene/types';

export interface PolyThicknessResult extends ThicknessResult {
  /** World-space soup (9 floats/tri) of just the thin triangles, for the viewport overlay. */
  thinPositions: Float32Array;
}

/** Wall thickness of a Studio mesh, in world mm. `matrix` is the object's world transform (16, column-major). */
export function polyThickness(mesh: Poly, matrix: ArrayLike<number> | undefined, limit: number): PolyThicknessResult {
  const positions = toSoup(mesh, matrix);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  const adapter = { geometry, scale: [1, 1, 1] } as unknown as SceneObject;
  try {
    const result = checkThickness(adapter, limit);
    const thinPositions = new Float32Array(result.thin.length * 9);
    result.thin.forEach((t, i) => thinPositions.set(positions.subarray(t * 9, t * 9 + 9), i * 9));
    return { ...result, thinPositions };
  } finally {
    (geometry as BufferGeometry & { disposeBoundsTree?: () => void }).disposeBoundsTree?.();
    geometry.dispose();
  }
}
