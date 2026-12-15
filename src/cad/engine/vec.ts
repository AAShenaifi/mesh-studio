import type * as RT from 'replicad';
import type { Vec2, Vec3 } from '../types';

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const tup = (v: { toTuple(): number[] } | number[]): Vec3 => (Array.isArray(v) ? (v as Vec3) : (v.toTuple() as Vec3));

/** Rodrigues rotation of a direction about a unit axis. */
export function rotDir(v: Vec3, k: Vec3, ang: number): Vec3 {
  const c = Math.cos(ang), s = Math.sin(ang);
  return add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c)));
}
/** Rotation of a point about the axis through p along unit k. */
export const rotPt = (x: Vec3, p: Vec3, k: Vec3, ang: number): Vec3 => add(p, rotDir(sub(x, p), k, ang));

export const add2 = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
export const sub2 = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
export const mul2 = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k];
export const dot2 = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
export const cross2 = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
export const len2 = (a: Vec2) => Math.hypot(a[0], a[1]);
export const unit2 = (a: Vec2): Vec2 => {
  const l = len2(a) || 1;
  return [a[0] / l, a[1] / l];
};
export const perp2 = (a: Vec2): Vec2 => [-a[1], a[0]];

/** Distance from p to the segment ab (3D). */
export function distSeg(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  return len(sub(p, add(a, mul(ab, t))));
}

/** Point inside (or on) a solid / compound of solids. */
export function containsPt(r: typeof RT, s: RT.Shape3D, p: Vec3): boolean {
  const v = r.makeVertex(p);
  let sol: RT.Shape3D[] = [];
  try { sol = (s as unknown as { solids: RT.Shape3D[] }).solids; } catch { /* none */ }
  if (!sol.length) sol = [s];
  return sol.some((x) => r.measureDistanceBetween(x, v) < 1e-7);
}
