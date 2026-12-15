// Grease Pencil modifiers, and strokes as meshes for renders. The drawn strokes stay untouched.
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Mesh, MeshPhysicalMaterial, ShapeUtils, Vector2, Vector3, type Object3D } from 'three';
import type { GPModifier } from './ext/types';
import type { GPStroke } from './rigTypes';

export const GP_MODS: Record<GPModifier['type'], { label: string; factor: string; def: number; min: number; max: number; repeat?: boolean }> = {
  smooth: { label: 'Smooth', factor: 'Strength', def: 0.5, min: 0, max: 1, repeat: true },
  noise: { label: 'Noise', factor: 'Amount (mm)', def: 1, min: 0, max: 100 },
  thickness: { label: 'Thickness', factor: 'Multiply by', def: 2, min: 0, max: 50 },
  tint: { label: 'Tint', factor: 'Strength', def: 1, min: 0, max: 1 },
  simplify: { label: 'Simplify', factor: 'Tolerance (mm)', def: 0.5, min: 0, max: 100 },
  subdivide: { label: 'Subdivide', factor: '', def: 1, min: 0, max: 1, repeat: true },
  offset: { label: 'Offset', factor: '', def: 1, min: 0, max: 1 },
  opacity: { label: 'Opacity', factor: 'Opacity', def: 0.5, min: 0, max: 1 },
};

export type GPShown = GPStroke & { alpha?: number };
const rnd = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; };
const mix = (a: string, b: string, t: number) => `#${new Color(a).lerp(new Color(b), t).getHexString()}`;

function simplify(s: GPShown, tol: number): GPShown {
  const n = s.points.length / 3;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const P = (i: number) => new Vector3(s.points[i * 3], s.points[i * 3 + 1], s.points[i * 3 + 2]);
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const A = P(a), d = P(b).sub(A), l2 = d.lengthSq();
    let best = -1, far = tol;
    for (let i = a + 1; i < b; i++) { const q = P(i).sub(A); const t = l2 ? Math.max(0, Math.min(1, q.dot(d) / l2)) : 0; const e = q.addScaledVector(d, -t).length(); if (e > far) { far = e; best = i; } }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const idx = [...keep.keys()].filter((i) => keep[i]);
  return { ...s, points: idx.flatMap((i) => s.points.slice(i * 3, i * 3 + 3)), pressure: idx.map((i) => s.pressure[i] ?? 1) };
}

function one(s: GPShown, m: GPModifier, k: number, frame: number): GPShown {
  const n = s.points.length / 3;
  const rep = Math.max(1, Math.min(6, Math.round(m.repeat ?? 1)));
  if (m.type === 'thickness') return { ...s, thickness: s.thickness * m.factor };
  if (m.type === 'tint') return { ...s, color: mix(s.color, m.color ?? '#ff0000', m.factor), fill: s.fill ? mix(s.fill, m.color ?? '#ff0000', m.factor) : s.fill };
  if (m.type === 'opacity') return { ...s, alpha: (s.alpha ?? 1) * m.factor };
  if (m.type === 'offset') { const o = m.offset ?? [0, 0, 0]; return { ...s, points: s.points.map((x, i) => x + o[i % 3]!) }; }
  // "boil": the noise changes with the frame
  if (m.type === 'noise') return { ...s, points: s.points.map((x, i) => x + rnd(i + k * 977 + (m.seed ?? 0) * 31 + frame * 53) * m.factor) };
  if (n < 3) return s;
  if (m.type === 'simplify') return simplify(s, m.factor);
  if (m.type === 'smooth') {
    let p = s.points;
    for (let r = 0; r < rep; r++) p = p.map((x, i) => { const a = Math.floor(i / 3), c = i % 3; if (!s.cyclic && (a === 0 || a === n - 1)) return x; return x + ((p[((a + n - 1) % n) * 3 + c]! + p[((a + 1) % n) * 3 + c]!) / 2 - x) * m.factor; });
    return { ...s, points: p };
  }
  let out: GPShown = s;
  for (let r = 0; r < rep && out.points.length < 60000; r++) {
    const q: number[] = [], pr: number[] = [];
    const c = out.points.length / 3;
    for (let i = 0; i < c; i++) {
      q.push(...out.points.slice(i * 3, i * 3 + 3)); pr.push(out.pressure[i] ?? 1);
      if (i === c - 1 && !out.cyclic) break;
      const j = (i + 1) % c;
      for (let d = 0; d < 3; d++) q.push((out.points[i * 3 + d]! + out.points[j * 3 + d]!) / 2);
      pr.push(((out.pressure[i] ?? 1) + (out.pressure[j] ?? 1)) / 2);
    }
    out = { ...out, points: q, pressure: pr };
  }
  return out;
}

/** Strokes as they are shown: modifiers from top to bottom. */
export function gpShown(strokes: GPStroke[], mods: GPModifier[] | undefined, frame: number): GPShown[] {
  const on = (mods ?? []).filter((m) => m.show);
  return on.length ? strokes.map((s, k) => on.reduce<GPShown>((a, m) => one(a, m, k, frame), s)) : strokes;
}

const surface = (color: string, alpha: number) => new MeshPhysicalMaterial({ color: 0x000000, emissive: new Color(color), emissiveIntensity: 1, roughness: 1, metalness: 0, side: DoubleSide, transparent: alpha < 1, opacity: alpha });
const geo = (pos: number[]) => { const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.computeVertexNormals(); g.setAttribute('uv', new Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2)); return g; };

/** A stroke as render meshes: a round tube, and its fill. */
export function strokeMeshes(s: GPShown, alpha: number): Object3D[] {
  const P: Vector3[] = [];
  for (let i = 0; i + 2 < s.points.length; i += 3) { const p = new Vector3(s.points[i], s.points[i + 1], s.points[i + 2]); if (!P.length || P[P.length - 1]!.distanceTo(p) > 1e-6) P.push(p); }
  const a = alpha * (s.alpha ?? 1);
  const out: Object3D[] = [];
  if (P.length < 2 || a <= 0) return out;
  if (s.fill && P.length > 2) {
    const N = new Vector3();
    P.forEach((p, i) => { const q = P[(i + 1) % P.length]!; N.x += (p.y - q.y) * (p.z + q.z); N.y += (p.z - q.z) * (p.x + q.x); N.z += (p.x - q.x) * (p.y + q.y); });
    if (N.lengthSq() > 1e-12) {
      N.normalize();
      const u = new Vector3(Math.abs(N.x) < 0.9 ? 1 : 0, Math.abs(N.x) < 0.9 ? 0 : 1, 0).cross(N).normalize(), w = N.clone().cross(u);
      const pos = ShapeUtils.triangulateShape(P.map((p) => new Vector2(p.dot(u), p.dot(w))), []).flat().flatMap((k) => P[k]!.toArray());
      if (pos.length) out.push(new Mesh(geo(pos), surface(s.fill, a)));
    }
  }
  const line = s.cyclic && P.length > 2 ? [...P, P[0]!] : P;
  const r = s.thickness / 2;
  if (!(r > 0)) return out;
  const pos: number[] = [];
  const K = 6;
  for (let i = 0; i + 1 < line.length; i++) {
    const A = line[i]!, B = line[i + 1]!, d = B.clone().sub(A).normalize();
    // every piece reaches past its ends, so that corners are closed
    const a0 = A.clone().addScaledVector(d, -r * 0.6), b0 = B.clone().addScaledVector(d, r * 0.6);
    const u = new Vector3(Math.abs(d.z) < 0.9 ? 0 : 1, 0, Math.abs(d.z) < 0.9 ? 1 : 0).cross(d).normalize(), w = d.clone().cross(u);
    const at = (c: Vector3, k: number) => c.clone().addScaledVector(u, Math.cos((k * 2 * Math.PI) / K) * r).addScaledVector(w, Math.sin((k * 2 * Math.PI) / K) * r);
    for (let k = 0; k < K; k++) { const p = at(a0, k), q = at(a0, k + 1), x = at(b0, k), y = at(b0, k + 1); for (const v of [p, q, y, p, y, x, a0, q, p, b0, x, y]) pos.push(v.x, v.y, v.z); }
  }
  out.push(new Mesh(geo(pos), surface(s.color, a)));
  return out;
}
