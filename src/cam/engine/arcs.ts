// Finds circular arcs in a polyline so the post can write G2 / G3 instead of many short G1 moves.

export interface Arc { end: number; i: number; j: number; ccw: boolean }

const TOL = 0.004; // points must lie on the circle this closely, mm
const SAG = 0.02; // and the chords between them must not be flatter than this (keeps real polygons polygons)
const MIN_SEGMENTS = 4;

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The longest arc that starts at point `s` (rounded, as written), using points up to `last`. */
export function arcFrom(p: ArrayLike<number>, s: number, last: number, ox: number, oy: number): Arc | null {
  const X = (k: number) => r3(p[k * 3]! - ox), Y = (k: number) => r3(p[k * 3 + 1]! - oy);
  const x0 = X(s), y0 = Y(s);
  let best: Arc | null = null;
  for (let e = s + MIN_SEGMENTS; e <= last; e++) {
    // circle through the start, the middle and the end
    const m = (s + e) >> 1;
    const ax = X(m) - x0, ay = Y(m) - y0, bx = X(e) - x0, by = Y(e) - y0;
    const d = 2 * (ax * by - ay * bx);
    if (Math.abs(d) < 1e-9) break;
    const i = (by * (ax * ax + ay * ay) - ay * (bx * bx + by * by)) / d;
    const j = (ax * (bx * bx + by * by) - bx * (ax * ax + ay * ay)) / d;
    const R = Math.hypot(i, j);
    if (R < 0.1 || R > 2000) break;
    const cx = x0 + i, cy = y0 + j;
    let sweep = 0, good = true;
    for (let k = s + 1; k <= e && good; k++) {
      const ux = X(k - 1) - cx, uy = Y(k - 1) - cy, vx = X(k) - cx, vy = Y(k) - cy;
      const step = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
      const mid = Math.hypot((ux + vx) / 2, (uy + vy) / 2);
      good = Math.abs(Math.hypot(vx, vy) - R) <= TOL && R - mid <= SAG && Math.abs(step) > 1e-9 && (sweep === 0 || Math.sign(step) === Math.sign(sweep));
      sweep += step;
    }
    // just short of a full turn: start and end stay different points. Tiny sweeps have a badly known centre.
    if (!good || Math.abs(sweep) > 6.1) break;
    // what the controller checks: both ends on the circle it reads from the rounded I and J
    const ri = r3(i), rj = r3(j);
    if (Math.abs(sweep) > 0.15 && Math.abs(Math.hypot(ri, rj) - Math.hypot(bx - ri, by - rj)) <= TOL) best = { end: e, i: ri, j: rj, ccw: sweep > 0 };
  }
  return best;
}
