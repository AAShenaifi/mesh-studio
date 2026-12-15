// Deformation by a lattice cage, and B-spline surfaces from a grid of control points.
import { Matrix4, Vector3 } from 'three';
import { makePoly, nVerts, type Poly, type V3 } from './poly';
import type { LatticeData } from '../ext/types';

/** Cubic B-spline weights of the four points around t (in point units). */
const bspline = (f: number): [number, number, number, number] => [(1 - f) ** 3 / 6, (3 * f ** 3 - 6 * f * f + 4) / 6, (-3 * f ** 3 + 3 * f * f + 3 * f + 1) / 6, f ** 3 / 6];

/** Points and weights along one axis at s = 0…1. */
function axis(n: number, s: number, interp: LatticeData['interp']): Array<[number, number]> {
  const x = Math.max(0, Math.min(1, s)) * (n - 1);
  const i = Math.min(n - 2, Math.floor(x)), f = x - i;
  if (interp === 'linear') return [[i, 1 - f], [i + 1, f]];
  return bspline(f).map((w, k) => [Math.max(0, Math.min(n - 1, i - 1 + k)), w]);
}

/** Moves a mesh with a lattice. `toLat` maps mesh space to lattice space. */
export function latticeDeform(m: Poly, lat: LatticeData, points: Float32Array, toLat: Matrix4, strength = 1): Poly {
  const { u, v, w } = lat;
  if (points.length !== u * v * w * 3) throw new Error('The lattice has lost or gained points. Reset its shape in the Data tab.');
  const lo = lat.points.slice(0, 3) as V3, hi = lat.points.slice(3, 6) as V3;
  const back = toLat.clone().invert();
  const n = [u, v, w];
  // how far every cage point has been moved from its place in the regular grid
  const D = new Float32Array(points.length);
  for (let k = 0, i = 0; k < w; k++) for (let j = 0; j < v; j++) for (let a = 0; a < u; a++, i++) [a, j, k].forEach((x, c) => { D[i * 3 + c] = points[i * 3 + c]! - (lo[c]! + ((hi[c]! - lo[c]!) * x) / (n[c]! - 1)); });
  const out = new Float32Array(m.v.length);
  const p = new Vector3();
  for (let i = 0; i < m.v.length; i += 3) {
    p.set(m.v[i]!, m.v[i + 1]!, m.v[i + 2]!).applyMatrix4(toLat);
    const c = [p.x, p.y, p.z];
    const A = [0, 1, 2].map((k) => axis(n[k]!, (c[k]! - lo[k]!) / (hi[k]! - lo[k]! || 1), lat.interp));
    let dx = 0, dy = 0, dz = 0;
    for (const [k, wk] of A[2]!) for (const [j, wj] of A[1]!) for (const [a, wa] of A[0]!) {
      const q = ((k * v + j) * u + a) * 3, W = wk * wj * wa;
      dx += D[q]! * W; dy += D[q + 1]! * W; dz += D[q + 2]! * W;
    }
    p.set(p.x + dx * strength, p.y + dy * strength, p.z + dz * strength).applyMatrix4(back);
    out[i] = p.x; out[i + 1] = p.y; out[i + 2] = p.z;
  }
  return { ...m, v: out };
}

/** B-spline basis of `order` at parameter t: first control point and the weights. */
function basis(n: number, order: number, cyclic: boolean, t: number): Array<[number, number]> {
  const p = order - 1;
  // open: clamped knots, so the surface reaches its edge points; closed: evenly spaced and wrapped
  const N = cyclic ? n + p : n;
  const knot = (i: number) => (cyclic ? i - p : Math.max(0, Math.min(N - p, i - p)));
  const end = cyclic ? n : N - p;
  const x = t >= 1 ? end : t * end;
  let s = Math.min(N - 1, p + Math.floor(x));
  if (x >= end) s = N - 1;
  const w = [1];
  for (let d = 1; d <= p; d++) {
    let saved = 0;
    const next: number[] = [];
    for (let r = 0; r < d; r++) {
      const R = knot(s + r + 1), L = knot(s + 1 - d + r);
      const q = R - L ? w[r]! / (R - L) : 0;
      next.push(saved + (R - x) * q);
      saved = (x - L) * q;
    }
    next.push(saved);
    w.splice(0, w.length, ...next);
  }
  return w.map((q, i) => [(((s - p + i) % n) + n) % n, q]);
}

/** Surface through a control grid (nu × nv points, first index fastest). */
export function surfacePoints(v: Float32Array, nu: number, nv: number, order: number, res: number, cu: boolean, cv: boolean, weights: number[] = []): Poly {
  const ou = Math.min(order, nu), ov = Math.min(order, nv);
  const su = res * (cu ? nu : nu - 1), sv = res * (cv ? nv : nv - 1);
  const U = Array.from({ length: cu ? su : su + 1 }, (_, i) => basis(nu, ou, cu, i / su)), V = Array.from({ length: cv ? sv : sv + 1 }, (_, i) => basis(nv, ov, cv, i / sv));
  const P: number[] = [];
  for (const bv of V) for (const bu of U) {
    let x = 0, y = 0, z = 0, sum = 0;
    for (const [j, wj] of bv) for (const [i, wi] of bu) { const q = (j * nu + i) * 3, g = weights[j * nu + i], W = wi * wj * (g && g > 0 ? g : 1); x += v[q]! * W; y += v[q + 1]! * W; z += v[q + 2]! * W; sum += W; }
    P.push(x / sum, y / sum, z / sum);
  }
  const f: number[][] = [], uv: number[] = [];
  const n = U.length, m = V.length;
  for (let j = 0; j < sv; j++) for (let i = 0; i < su; i++) {
    f.push([j * n + i, j * n + ((i + 1) % n), ((j + 1) % m) * n + ((i + 1) % n), ((j + 1) % m) * n + i]);
    uv.push(i / su, j / sv, (i + 1) / su, j / sv, (i + 1) / su, (j + 1) / sv, i / su, (j + 1) / sv);
  }
  return { ...makePoly(P, f), uv: Float32Array.from(uv) };
}

/** Spline Surface modifier. */
export function surfaceModifier(m: Poly, p: Record<string, unknown>): Poly {
  const nu = Math.round(Number(p.nu ?? 4)), nv = Math.round(Number(p.nv ?? 4));
  if (nu < 2 || nv < 2 || nu * nv !== nVerts(m)) throw new Error(`The spline surface needs ${nu} × ${nv} = ${nu * nv} control points, but the mesh has ${nVerts(m)}.`);
  return surfacePoints(m.v, nu, nv, Math.max(2, Math.min(6, Number(p.order ?? 4))), Math.max(1, Math.min(32, Math.round(Number(p.res ?? 8)))), !!p.cu, !!p.cv, String(p.weights ?? '').split(',').map(Number));
}
