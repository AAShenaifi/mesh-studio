// Parametric sketch entities in drawings: the dimension expressions drive the geometry.
import { evalExpr } from '../expr';
import type { DSketch, SketchDim, SketchKind } from './types';

export interface SolvedSketch { p: number[]; values: Record<string, number>; errors: Record<string, string> }

const rad = (d: number) => (d * Math.PI) / 180;

/** Applies the driving dimensions in order and returns the resolved geometry. */
export function solveSketch(e: DSketch, vars: Record<string, number>): SolvedSketch {
  const p = [...e.p];
  const values: Record<string, number> = {};
  const errors: Record<string, string> = {};
  for (const d of e.dims) {
    let v: number;
    try { v = evalExpr(d.expr, vars); } catch (err) { errors[d.id] = err instanceof Error ? err.message : String(err); continue; }
    values[d.id] = v;
    if (e.kind === 'line') {
      const [x1, y1, x2, y2] = p as [number, number, number, number];
      const len = Math.hypot(x2 - x1, y2 - y1) || 1, ang = Math.atan2(y2 - y1, x2 - x1);
      if (d.type === 'length') { if (v <= 0) { errors[d.id] = 'Length must be positive'; continue; } p[2] = x1 + Math.cos(ang) * v; p[3] = y1 + Math.sin(ang) * v; }
      else if (d.type === 'angle') { p[2] = x1 + Math.cos(rad(v)) * len; p[3] = y1 + Math.sin(rad(v)) * len; }
      else if (d.type === 'dx') p[2] = x1 + v;
      else if (d.type === 'dy') p[3] = y1 + v;
    } else {
      if (d.type === 'diameter' || d.type === 'radius') {
        const r = d.type === 'diameter' ? v / 2 : v;
        if (r <= 0) { errors[d.id] = 'Size must be positive'; continue; }
        p[2] = r;
      } else if (d.type === 'sweep' && e.kind === 'arc') p[4] = p[3]! + v;
    }
  }
  return { p, values, errors };
}

/** Dimension types that make sense for an entity. */
export const dimTypes = (k: SketchKind): SketchDim['type'][] => (k === 'line' ? ['length', 'angle', 'dx', 'dy'] : k === 'circle' ? ['diameter', 'radius'] : ['radius', 'sweep']);
export const dimLabel: Record<SketchDim['type'], string> = { length: 'Length', angle: 'Angle °', dx: 'Horizontal ΔX', dy: 'Vertical ΔY', diameter: 'Diameter', radius: 'Radius', sweep: 'Sweep °' };

/** Current measured value of a dimension type on the (solved) geometry. */
export function measure(k: SketchKind, p: number[], t: SketchDim['type']): number {
  if (k === 'line') {
    const [x1, y1, x2, y2] = p as [number, number, number, number];
    if (t === 'length') return Math.hypot(x2 - x1, y2 - y1);
    if (t === 'angle') return (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
    if (t === 'dx') return x2 - x1;
    return y2 - y1;
  }
  if (t === 'diameter') return p[2]! * 2;
  if (t === 'radius') return p[2]!;
  return (p[4] ?? 0) - (p[3] ?? 0);
}
