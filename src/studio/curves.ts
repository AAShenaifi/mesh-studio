// Curve objects (paths for Follow Path): poly-lines or smooth Catmull-Rom splines through points.
import type { V3 } from './mesh/poly';
import type { CurveData } from './rigTypes';

const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Centripetal-free uniform Catmull-Rom point between p1 and p2. */
function catmull(p0: V3, p1: V3, p2: V3, p3: V3, t: number): V3 {
  const t2 = t * t, t3 = t2 * t;
  const out: V3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    out[k] = 0.5 * (2 * p1[k]! + (-p0[k]! + p2[k]!) * t + (2 * p0[k]! - 5 * p1[k]! + 4 * p2[k]! - p3[k]!) * t2 + (-p0[k]! + 3 * p1[k]! - 3 * p2[k]! + p3[k]!) * t3);
  }
  return out;
}

/** Dense poly-line approximating the curve (object space). */
export function curvePolyline(c: CurveData, perSegment = 16): V3[] {
  const P = c.points;
  const n = P.length;
  if (n < 2) return P.map((p) => [...p] as V3);
  const segs = c.closed ? n : n - 1;
  const at = (i: number): V3 => (c.closed ? P[((i % n) + n) % n]! : P[Math.max(0, Math.min(n - 1, i))]!);
  const out: V3[] = [];
  for (let s = 0; s < segs; s++) {
    const steps = c.smooth ? perSegment : 1;
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      out.push(c.smooth ? catmull(at(s - 1), at(s), at(s + 1), at(s + 2), t) : lerp3(at(s), at(s + 1), t));
    }
  }
  out.push(c.closed ? [...out[0]!] as V3 : [...P[n - 1]!] as V3);
  return out;
}

/** Point and unit tangent at a fraction (0…1) of the curve's length. */
export function curveAt(c: CurveData, f: number): { point: V3; tangent: V3 } {
  const pl = curvePolyline(c);
  if (pl.length < 2) return { point: pl[0] ?? [0, 0, 0], tangent: [1, 0, 0] };
  const L: number[] = [0];
  for (let i = 1; i < pl.length; i++) {
    const a = pl[i - 1]!, b = pl[i]!;
    L.push(L[i - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  const total = L[L.length - 1]! || 1;
  let x = c.closed ? ((f % 1) + 1) % 1 : Math.max(0, Math.min(1, f));
  x *= total;
  let i = 1;
  while (i < pl.length - 1 && L[i]! < x) i++;
  const a = pl[i - 1]!, b = pl[i]!;
  const seg = L[i]! - L[i - 1]! || 1;
  const t = Math.max(0, Math.min(1, (x - L[i - 1]!) / seg));
  const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const dl = Math.hypot(...d) || 1;
  return { point: lerp3(a, b, t), tangent: [d[0] / dl, d[1] / dl, d[2] / dl] };
}

export function curveLength(c: CurveData): number {
  const pl = curvePolyline(c);
  let s = 0;
  for (let i = 1; i < pl.length; i++) s += Math.hypot(pl[i]![0] - pl[i - 1]![0], pl[i]![1] - pl[i - 1]![1], pl[i]![2] - pl[i - 1]![2]);
  return s;
}

export function curvePreset(kind: 'path' | 'circle' | 'bezier', size = 40): CurveData {
  if (kind === 'circle') {
    const pts: V3[] = [];
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; pts.push([Math.cos(a) * size / 2, Math.sin(a) * size / 2, 0]); }
    return { points: pts, closed: true, smooth: true };
  }
  if (kind === 'bezier') return { points: [[-size / 2, 0, 0], [-size / 4, size / 4, 0], [size / 4, -size / 4, 0], [size / 2, 0, 0]], closed: false, smooth: true };
  return { points: [[-size / 2, 0, 0], [-size / 4, 0, 0], [0, 0, 0], [size / 4, 0, 0], [size / 2, 0, 0]], closed: false, smooth: false };
}
