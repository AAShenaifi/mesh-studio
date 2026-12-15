// Force fields (Blender's Force Field physics): wind, vortex, turbulence (noise), force (attract /
// repel) and drag. Fields live on any object (usually an Empty); its local +Z is the wind / vortex axis.
import { Matrix4, Vector3 } from 'three';
import { noise3 } from '../mesh/modifiers';
import { isMesh, objectMatrix } from '../store';
import type { StudioDoc } from '../types';
import type { ForceFieldSettings } from './types';

export type FieldTarget = 'particles' | 'cloth' | 'soft' | 'rigid' | 'fluid';

export interface FieldInstance {
  s: ForceFieldSettings;
  origin: [number, number, number];
  axis: [number, number, number];
  noise: (x: number, y: number, z: number) => number;
}

/** m/s² → mm/s². */
export const ACC = 1000;

export function collectFields(doc: StudioDoc, target: FieldTarget): FieldInstance[] {
  const out: FieldInstance[] = [];
  for (const o of doc.objects) {
    const f = o.physics?.field;
    if (!f || !o.visible && isMesh(o)) continue;
    if (target === 'particles' && !f.affectParticles) continue;
    if (target === 'cloth' && !f.affectCloth) continue;
    if (target === 'soft' && !f.affectSoft) continue;
    if (target === 'rigid' && !f.affectRigid) continue;
    if (target === 'fluid' && !f.affectFluid) continue;
    const m: Matrix4 = objectMatrix(o);
    const p = new Vector3().setFromMatrixPosition(m);
    const z = new Vector3(0, 0, 1).transformDirection(m);
    out.push({ s: f, origin: [p.x, p.y, p.z], axis: [z.x, z.y, z.z], noise: noise3(Math.round(f.seed)) });
  }
  return out;
}

/**
 * Adds the fields' acceleration (mm/s²) at point p with velocity v (mm/s) at time t (s) to `out`.
 * `scale` multiplies the result (e.g. inverse mass for cloth).
 */
export function fieldAccel(fields: FieldInstance[], px: number, py: number, pz: number, vx: number, vy: number, vz: number, t: number, out: Float64Array, scale = 1): void {
  for (const F of fields) {
    const s = F.s;
    const dx = px - F.origin[0], dy = py - F.origin[1], dz = pz - F.origin[2];
    const ax = F.axis[0], ay = F.axis[1], az = F.axis[2];
    const along = dx * ax + dy * ay + dz * az;
    // radial vector from the axis (tube falloff, vortex)
    const rx = dx - ax * along, ry = dy - ay * along, rz = dz - az * along;
    const rTube = Math.hypot(rx, ry, rz);
    const rSph = Math.hypot(dx, dy, dz);
    const r = s.falloff === 'tube' ? rTube : rSph;
    let k = 1;
    if (s.maxDistance > 0) {
      if (r > s.maxDistance) continue;
      if (s.falloff !== 'none') k = Math.pow(Math.max(0, 1 - r / s.maxDistance), Math.max(0, s.power));
    }
    k *= scale;
    const st = s.strength * ACC * k;
    switch (s.type) {
      case 'wind':
        out[0]! += ax * st; out[1]! += ay * st; out[2]! += az * st;
        break;
      case 'vortex': {
        if (rTube < 1e-6) break;
        // tangential: axis × radial
        const tx = ay * rz - az * ry, ty = az * rx - ax * rz, tz = ax * ry - ay * rx;
        const l = Math.hypot(tx, ty, tz) || 1;
        out[0]! += (tx / l) * st; out[1]! += (ty / l) * st; out[2]! += (tz / l) * st;
        break;
      }
      case 'force': {
        if (rSph < 1e-6) break;
        // + pushes away from the field, − attracts (Blender's Force field)
        out[0]! += (dx / rSph) * st; out[1]! += (dy / rSph) * st; out[2]! += (dz / rSph) * st;
        break;
      }
      case 'turbulence': {
        const sz = Math.max(0.01, s.size);
        const tt = t * s.flow;
        const x = px / sz, y = py / sz, z = pz / sz;
        out[0]! += F.noise(x + tt, y, z) * st * 2;
        out[1]! += F.noise(x + 31.4, y + tt, z - 12.7) * st * 2;
        out[2]! += F.noise(x - 17.3, y + 9.1, z + tt) * st * 2;
        break;
      }
      case 'drag': {
        // linear drag: strength = velocity loss per second
        const d = s.strength * k;
        out[0]! -= vx * d; out[1]! -= vy * d; out[2]! -= vz * d;
        break;
      }
    }
  }
}
