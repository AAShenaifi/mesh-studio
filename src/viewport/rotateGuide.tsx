// Angle guides while rotating with the gizmo: a protractor in the plane of the dragged ring with a tick at
// every snap step (or every 15° when snapping is off), the start direction and the current angle.
import { useEffect, useMemo } from 'react';
import { Html } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { Quaternion, Vector3 } from 'three';
import { create } from 'zustand';
import { useSettingsStore } from '../store/useSettingsStore';
import { Segments } from '../features/model/shared';

export interface RotateGuide {
  /** World axis of the ring being dragged. */
  axis: [number, number, number];
  center: [number, number, number];
  radius: number;
  /** Signed angle turned so far about `axis`, degrees. */
  angle: number;
}

export const useRotateGuide = create<{ guide: RotateGuide | null; set: (g: RotateGuide | null) => void }>()((set) => ({ guide: null, set: (guide) => set({ guide }) }));

/** Signed rotation angle (degrees) of quaternion `q` about unit `axis` (its twist component). */
export function twistAngle(q: Quaternion, axis: Vector3): number {
  const d = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  let a = (2 * Math.atan2(d, q.w) * 180) / Math.PI;
  if (a > 180) a -= 360;
  if (a < -180) a += 360;
  return a;
}

/** In-plane basis (e1, e2) for a ring about `axis`: e1 is the 0° direction. */
function basis(axis: Vector3): [Vector3, Vector3] {
  const ref = Math.abs(axis.z) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1);
  const e1 = ref.clone().addScaledVector(axis, -ref.dot(axis)).normalize();
  const e2 = axis.clone().cross(e1).normalize();
  return [e1, e2];
}

export function RotateGuides() {
  const guide = useRotateGuide((s) => s.guide);
  const { snap, snapRotate } = useSettingsStore();
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => invalidate(), [guide, invalidate]);
  const step = snap ? snapRotate : 15;
  const lines = useMemo(() => {
    if (!guide) return null;
    const axis = new Vector3(...guide.axis).normalize();
    const c = new Vector3(...guide.center);
    const [e1, e2] = basis(axis);
    const dir = (deg: number) => e1.clone().multiplyScalar(Math.cos((deg * Math.PI) / 180)).addScaledVector(e2, Math.sin((deg * Math.PI) / 180));
    const R = guide.radius;
    const ticks: Vector3[] = [];
    const major: Vector3[] = [];
    const n = Math.min(720, Math.round(360 / Math.max(0.5, step)));
    for (let i = 0; i < n; i++) {
      const deg = (i * 360) / n;
      const isMajor = Math.abs(deg % 90) < 1e-6;
      const d = dir(deg);
      (isMajor ? major : ticks).push(c.clone().addScaledVector(d, isMajor ? R * 0.8 : R * 0.92), c.clone().addScaledVector(d, R));
    }
    const start = [c.clone(), c.clone().addScaledVector(dir(0), R * 1.08)];
    const cur = dir(guide.angle);
    const now = [c.clone(), c.clone().addScaledVector(cur, R * 1.08)];
    // arc from 0 to the current angle
    const arc: Vector3[] = [];
    const k = Math.max(2, Math.ceil(Math.abs(guide.angle) / 3));
    for (let i = 0; i < k; i++) {
      arc.push(c.clone().addScaledVector(dir((guide.angle * i) / k), R * 0.5), c.clone().addScaledVector(dir((guide.angle * (i + 1)) / k), R * 0.5));
    }
    return { ticks, major, start, now, arc, label: c.clone().addScaledVector(cur, R * 1.18) };
  }, [guide, step]);
  if (!guide || !lines) return null;
  return (
    <group>
      <Segments points={lines.ticks} color="#8d74a6" />
      <Segments points={lines.major} color="#e1cce8" />
      <Segments points={lines.start} color="#9aa0a6" />
      <Segments points={lines.arc} color="#ffd166" />
      <Segments points={lines.now} color="#ffd166" />
      <Html position={lines.label} center style={{ pointerEvents: 'none' }}>
        <div data-testid="rotate-guide-label" className="whitespace-nowrap rounded bg-surface-3 px-1.5 py-0.5 text-xs font-bold text-ink shadow">
          {guide.angle.toFixed(Math.abs(guide.angle - Math.round(guide.angle)) < 0.05 ? 0 : 1)}°{snap ? ` · ${snapRotate}° steps` : ''}
        </div>
      </Html>
    </group>
  );
}
