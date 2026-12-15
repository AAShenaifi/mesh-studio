import { faceFrame, STD_FRAMES } from '../engine/build';
import type { CadBuild } from '../engine/client';
import type { CadDoc, PlaneRef, SketchFeature, Vec2, Vec3 } from '../types';

export interface Frame3 {
  origin: Vec3;
  xDir: Vec3;
  yDir: Vec3;
  normal: Vec3;
}

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Frame of a plane reference on the main thread (falls back to the last build for plane features). */
export function frameOfRef(p: PlaneRef, build: CadBuild | null): Frame3 {
  if (p.kind === 'std') return STD_FRAMES[p.name];
  if (p.kind === 'face') return faceFrame(p.face.point, p.face.normal);
  const pl = build?.planes[p.id];
  if (pl) return { origin: pl.origin, xDir: pl.xDir, normal: pl.normal, yDir: cross(pl.normal, pl.xDir) };
  return STD_FRAMES.XY;
}

export function sketchFrame(sk: SketchFeature, build: CadBuild | null): Frame3 {
  const b = build?.sketches[sk.id];
  if (b) return { origin: b.origin, xDir: b.xDir, yDir: b.yDir, normal: b.normal };
  return frameOfRef(sk.plane, build);
}

export const toWorld = (f: Frame3, p: Vec2): Vec3 => [
  f.origin[0] + f.xDir[0] * p[0] + f.yDir[0] * p[1],
  f.origin[1] + f.xDir[1] * p[0] + f.yDir[1] * p[1],
  f.origin[2] + f.xDir[2] * p[0] + f.yDir[2] * p[1],
];

export const toLocal = (f: Frame3, w: Vec3): Vec2 => {
  const d: Vec3 = [w[0] - f.origin[0], w[1] - f.origin[1], w[2] - f.origin[2]];
  return [d[0] * f.xDir[0] + d[1] * f.xDir[1] + d[2] * f.xDir[2], d[0] * f.yDir[0] + d[1] * f.yDir[1] + d[2] * f.yDir[2]];
};

export const sketchesOf = (doc: CadDoc) => doc.features.filter((f): f is SketchFeature => f.type === 'sketch');
