// Overhang faces that would need print supports, in the object's current (world) orientation. Uses the
// same test as the 'supports' kernel op (src/geometry/kernelOpsModel.ts): a down-facing triangle whose
// tilt from horizontal is flatter than the angle, and that does not lie on the base plate. Pure (no
// three / worker), so the Print panel and engine tests can both use it.
import { toSoup, type Poly } from './mesh/poly';

export interface OverhangFaces {
  /** World-space soup (9 floats/tri) of just the overhang triangles, for the viewport overlay. */
  positions: Float32Array;
  count: number;
}

/** Faces a support pass would cover, on the mesh baked to world space by `matrix`. */
export function overhangFaces(mesh: Poly, matrix: ArrayLike<number> | undefined, angle: number): OverhangFaces {
  const p = toSoup(mesh, matrix);
  const tris = p.length / 9;
  let minZ = Infinity;
  for (let i = 2; i < p.length; i += 3) minZ = Math.min(minZ, p[i]!);
  const limit = Math.cos((angle * Math.PI) / 180);
  const over: number[] = [];
  for (let t = 0; t < tris; t++) {
    const o = t * 9;
    const ux = p[o + 3]! - p[o]!, uy = p[o + 4]! - p[o + 1]!, uz = p[o + 5]! - p[o + 2]!;
    const vx = p[o + 6]! - p[o]!, vy = p[o + 7]! - p[o + 1]!, vz = p[o + 8]! - p[o + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-12) continue;
    // A face tilted β from horizontal, facing down, has n.z = −cos β; it needs support when β ≤ angle.
    if (nz / l > -limit) continue;
    // Skip faces lying on the base plate (their lowest level is the print contact).
    if (Math.max(p[o + 2]!, p[o + 5]!, p[o + 8]!) < minZ + 0.05) continue;
    over.push(t);
  }
  const positions = new Float32Array(over.length * 9);
  over.forEach((t, i) => positions.set(p.subarray(t * 9, t * 9 + 9), i * 9));
  return { positions, count: over.length };
}
