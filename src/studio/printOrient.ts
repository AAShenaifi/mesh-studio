// "Apply best orientation" for the Print Check panel: turns the object so the kernel's auto-orient
// "up" direction (the Bambu Studio Orient.cpp port, src/ported/orient) points to +Z, then sets it
// down on the build plate (lowest point at Z = 0). It turns about its current bounding-box centre,
// so it stays where it was in X and Y. Only the object's own transform changes, never the mesh, so the change is one undo step.
// Pure (three.js maths only, no store / worker), so the panel and engine tests share it.
import { Euler, Quaternion, Vector3 } from 'three';
import type { V3 } from './mesh/poly';

/** Turns `rotation` (Euler XYZ, radians) by `q` applied in world space. */
function turned(rotation: V3, q: Quaternion): V3 {
  const r = new Quaternion().setFromEuler(new Euler(rotation[0], rotation[1], rotation[2], 'XYZ'));
  const e = new Euler().setFromQuaternion(q.clone().multiply(r), 'XYZ');
  return [e.x, e.y, e.z];
}

export interface OrientTransform {
  position: V3;
  rotation: V3;
  /** Angle the object turns by, in degrees. */
  turn: number;
  /** How far it moves down (positive) or up (negative) to sit on the plate, in mm. */
  drop: number;
}

/**
 * The new position and rotation for an object whose world-space soup is `soup` (9 floats per
 * triangle, already transformed by the object's current matrix) so that `up` becomes +Z and the
 * lowest point lands on Z = 0. Scale is untouched: the turn pre-multiplies the rotation, so any
 * (also non-uniform) scale stays exact. Returns null when the object is already upright and on
 * the plate (within 0.01° and 1 µm).
 */
export function orientTransform(position: V3, rotation: V3, soup: Float32Array, up: V3): OrientTransform | null {
  const n = soup.length / 3;
  if (n === 0) return null;
  const u = new Vector3(up[0], up[1], up[2]);
  if (u.lengthSq() < 1e-12) return null;
  u.normalize();
  const q = new Quaternion().setFromUnitVectors(u, new Vector3(0, 0, 1));
  const turn = (2 * Math.acos(Math.min(1, Math.abs(q.w))) * 180) / Math.PI;

  // Bounding-box centre of the current world mesh: the point the turn pivots about.
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
  const p = new Vector3();
  for (let i = 0; i < n; i++) {
    p.set(soup[i * 3]!, soup[i * 3 + 1]!, soup[i * 3 + 2]!);
    lo.min(p);
    hi.max(p);
  }
  const c = lo.clone().add(hi).multiplyScalar(0.5);
  // World points after turning about c: p' = q (p - c) + c. Find the new lowest Z.
  let minZ = Infinity;
  for (let i = 0; i < n; i++) {
    p.set(soup[i * 3]! - c.x, soup[i * 3 + 1]! - c.y, soup[i * 3 + 2]! - c.z).applyQuaternion(q);
    if (p.z + c.z < minZ) minZ = p.z + c.z;
  }
  const drop = minZ;
  if (turn < 0.01 && Math.abs(drop) < 1e-3) return null;

  // The object's origin moves the same way its points do, then down by `drop`.
  const o = new Vector3(position[0] - c.x, position[1] - c.y, position[2] - c.z).applyQuaternion(q).add(c);
  o.z -= drop;
  return { position: [o.x, o.y, o.z], rotation: turn < 0.01 ? [...rotation] as V3 : turned(rotation, q), turn, drop };
}

