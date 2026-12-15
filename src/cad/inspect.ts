// Section view and surface analysis of the CAD part: settings and the maths behind them.
import { create } from 'zustand';
import { Plane, ShapeUtils, Vector2, Vector3 } from 'three';
import { useCadStore } from './cadStore';
import { curvatureCad, type CadBuild } from './engine/client';
import { docForBuild } from './cadStore';
import { STD_FRAMES } from './engine/build';
import type { BodyMesh, FaceRef, Vec3 } from './types';

export type Analysis = 'none' | 'draft' | 'overhang' | 'curvature' | 'zebra';

export interface MeasurePick {
  kind: 'face' | 'edge';
  bodyIndex: number;
  id: number;
  /** Exact 3D hit point on the picked face or edge (mm). */
  point: Vec3;
  /** Geometric centre (face center, cylinder axis point, circle center, or edge midpoint). */
  center: Vec3;
  /** Face normal or edge direction (unit vector). */
  dir?: Vec3;
  faceType?: string;
  edgeType?: string;
  area?: number;
  length?: number;
  radius?: number;
}

interface InspectState {
  section: boolean;
  plane: 'XY' | 'XZ' | 'YZ' | 'face';
  face: FaceRef | null;
  offset: number;
  flip: boolean;
  analysis: Analysis;
  /** Interactive 3D Measure tool state. */
  measuring: boolean;
  measurePicks: MeasurePick[];
  /** Draft: direction the mould opens. */
  pull: Vec3;
  draft: number;
  /** Printing: steepest overhang (degrees from vertical) that needs no support. */
  overhang: number;
  curv: 'mean' | 'gauss' | 'tool';
  /** Cutter diameter for the tool check, mm. */
  tool: number;
  stripes: number;
  /** Curvatures per body, then per surface, of `curvFor`. */
  curvData: Float32Array[] | null;
  curvFor: CadBuild | null;
  curvError: string | null;
  set: (p: Partial<InspectState>) => void;
}

export const useInspect = create<InspectState>()((set) => ({
  section: false, plane: 'XZ', face: null, offset: 0, flip: false,
  analysis: 'none', measuring: false, measurePicks: [],
  pull: [0, 0, 1], draft: 2, overhang: 45, curv: 'mean', tool: 6, stripes: 12,
  curvData: null, curvFor: null, curvError: null,
  set: (p) => set(p),
}));

// ---- section

/** Unit normal of the section plane and where offset 0 is along it. */
export function sectionFrame(s: Pick<InspectState, 'plane' | 'face' | 'flip'>): { n: Vec3; base: number } {
  let n: Vec3, base = 0;
  if (s.plane === 'face' && s.face) {
    const f = s.face.normal, l = Math.hypot(...f) || 1;
    n = [f[0] / l, f[1] / l, f[2] / l];
    base = n[0] * s.face.point[0] + n[1] * s.face.point[1] + n[2] * s.face.point[2];
  } else n = [...STD_FRAMES[s.plane === 'face' ? 'XY' : s.plane].normal];
  return { n, base };
}

/** How far the part reaches along the section direction (slider limits). */
export function sectionRange(bodies: BodyMesh[], s: Pick<InspectState, 'plane' | 'face' | 'flip'>): [number, number] {
  const { n, base } = sectionFrame(s);
  let lo = Infinity, hi = -Infinity;
  for (const b of bodies) for (let i = 0; i < b.vertices.length; i += 3) {
    const d = b.vertices[i]! * n[0] + b.vertices[i + 1]! * n[1] + b.vertices[i + 2]! * n[2] - base;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return lo <= hi ? [lo, hi] : [0, 1];
}

/** Clipping plane for three.js (keeps the side away from the viewer's half, or the other one when flipped). */
export function sectionPlane(s: Pick<InspectState, 'plane' | 'face' | 'flip' | 'offset'>): Plane {
  const { n, base } = sectionFrame(s);
  const k = s.flip ? 1 : -1;
  return new Plane(new Vector3(n[0] * k, n[1] * k, n[2] * k), -k * (base + s.offset));
}

export interface SectionCut { triangles: Float32Array; uvs: Float32Array; outline: Float32Array; area: number }

const signed = (p: Vector2[]) => p.reduce((a, v, i) => { const w = p[(i + 1) % p.length]!; return a + v.x * w.y - w.x * v.y; }, 0) / 2;
const within = (q: Vector2, p: Vector2[]) => {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) if (p[i]!.y > q.y !== p[j]!.y > q.y && q.x < ((p[j]!.x - p[i]!.x) * (q.y - p[i]!.y)) / (p[j]!.y - p[i]!.y) + p[i]!.x) c = !c;
  return c;
};

/** Filled cut face of one body on a plane. */
export function sectionCut(b: BodyMesh, n: Vec3, at: number): SectionCut {
  const size = Math.hypot(b.bbox[1][0] - b.bbox[0][0], b.bbox[1][1] - b.bbox[0][1], b.bbox[1][2] - b.bbox[0][2]);
  // a hair inside the kept side, so that a flat face lying exactly in the plane does not confuse the cut
  const c = at - Math.max(1e-5, size * 1e-6);
  const ref: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const U = new Vector3(...ref).cross(new Vector3(...n)).normalize();
  const W = new Vector3(...n).cross(U).normalize();
  const v = b.vertices, t = b.triangles;
  const dist = new Float64Array(v.length / 3);
  for (let i = 0; i < dist.length; i++) dist[i] = v[i * 3]! * n[0] + v[i * 3 + 1]! * n[1] + v[i * 3 + 2]! * n[2] - c;
  // crossing points: both triangles of an edge compute it in the same order, so the result is identical
  const less = (p: number, q: number) => v[p * 3]! - v[q * 3]! || v[p * 3 + 1]! - v[q * 3 + 1]! || v[p * 3 + 2]! - v[q * 3 + 2]!;
  const cross = (p0: number, q0: number): Vector2 => {
    const [p, q] = less(p0, q0) <= 0 ? [p0, q0] : [q0, p0];
    const w = dist[p]! / (dist[p]! - dist[q]!);
    const X = v[p * 3]! + (v[q * 3]! - v[p * 3]!) * w, Y = v[p * 3 + 1]! + (v[q * 3 + 1]! - v[p * 3 + 1]!) * w, Z = v[p * 3 + 2]! + (v[q * 3 + 2]! - v[p * 3 + 2]!) * w;
    return new Vector2(X * U.x + Y * U.y + Z * U.z, X * W.x + Y * W.y + Z * W.z);
  };
  const segs: Array<[Vector2, Vector2]> = [];
  for (let i = 0; i + 2 < t.length; i += 3) {
    const k = [t[i]!, t[i + 1]!, t[i + 2]!];
    const up = k.map((x) => dist[x]! > 0);
    if (up[0] === up[1] && up[1] === up[2]) continue;
    const hit: Vector2[] = [];
    for (let e = 0; e < 3; e++) if (up[e] !== up[(e + 1) % 3]) hit.push(cross(k[e]!, k[(e + 1) % 3]!));
    if (hit.length === 2 && hit[0]!.distanceTo(hit[1]!) > 1e-9) segs.push([hit[0]!, hit[1]!]);
  }
  // join the pieces into loops; ends that miss each other by rounding are still joined
  const tol = Math.max(1e-4, size * 1e-6), cell = tol * 2;
  const grid = new Map<string, Array<[number, 0 | 1]>>();
  const key = (p: Vector2, dx = 0, dy = 0) => `${Math.floor(p.x / cell) + dx},${Math.floor(p.y / cell) + dy}`;
  segs.forEach((s, i) => ([0, 1] as const).forEach((e) => { const k = key(s[e]); const l = grid.get(k); if (l) l.push([i, e]); else grid.set(k, [[i, e]]); }));
  const used = new Uint8Array(segs.length);
  const next = (p: Vector2): [number, 0 | 1] | null => {
    let best: [number, 0 | 1] | null = null, bd = tol;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const h of grid.get(key(p, dx, dy)) ?? []) {
      if (used[h[0]]) continue;
      const d = segs[h[0]]![h[1]].distanceTo(p);
      if (d < bd) { bd = d; best = h; }
    }
    return best;
  };
  const loops: Vector2[][] = [];
  const outline: number[] = [];
  const lift = c + Math.max(1e-5, size * 1e-6);
  const back = (p: Vector2): [number, number, number] => [U.x * p.x + W.x * p.y + n[0] * lift, U.y * p.x + W.y * p.y + n[1] * lift, U.z * p.x + W.z * p.y + n[2] * lift];
  for (let i = 0; i < segs.length; i++) {
    outline.push(...back(segs[i]![0]), ...back(segs[i]![1]));
    if (used[i]) continue;
    used[i] = 1;
    const loop = [segs[i]![0], segs[i]![1]];
    for (;;) {
      const h = next(loop[loop.length - 1]!);
      if (!h) break;
      used[h[0]] = 1;
      loop.push(segs[h[0]]![h[1] ? 0 : 1]);
    }
    if (loop.length > 3 && loop[0]!.distanceTo(loop[loop.length - 1]!) <= tol) { loop.pop(); loops.push(loop); }
  }
  const areas = loops.map(signed);
  const around = loops.map((l, i) => {
    // a point just inside the loop's outline decides what it lies in
    const mid = l[0]!.clone().lerp(l[1]!, 0.5);
    return loops.map((_, j) => j).filter((j) => j !== i && Math.abs(areas[j]!) > Math.abs(areas[i]!) && within(mid, loops[j]!));
  });
  const tri: number[] = [], uv: number[] = [];
  let area = 0;
  loops.forEach((l, i) => {
    if (around[i]!.length % 2) return;
    const holes = loops.filter((_, j) => around[j]!.length === around[i]!.length + 1 && around[j]!.includes(i));
    area += Math.abs(areas[i]!) - holes.reduce((a, h) => a + Math.abs(signed(h)), 0);
    const outer = areas[i]! < 0 ? [...l].reverse() : l;
    const inner = holes.map((h) => (signed(h) > 0 ? [...h].reverse() : h));
    const pts = [...outer, ...inner.flat()];
    for (const f of ShapeUtils.triangulateShape(outer, inner)) for (const k of f) { const p = pts[k]!; tri.push(...back(p)); uv.push(p.x, p.y); }
  });
  return { triangles: Float32Array.from(tri), uvs: Float32Array.from(uv), outline: Float32Array.from(outline), area };
}

// ---- analysis

/** Angle of a normal to the pull direction's parting plane: +90 faces the pull, 0 is a wall with no draft. */
export const draftAngle = (n: Vec3, pull: Vec3) => {
  const l = Math.hypot(...n) * Math.hypot(...pull) || 1;
  return (Math.asin(Math.max(-1, Math.min(1, (n[0] * pull[0] + n[1] * pull[1] + n[2] * pull[2]) / l))) * 180) / Math.PI;
};

/** Middles of the 16 pieces of a triangle split in four along each side. */
const SAMPLES: number[][] = [];
for (let i = 0; i < 4; i++) for (let j = 0; j < 4 - i; j++) {
  SAMPLES.push([i + 1 / 3, j + 1 / 3, 4 - i - j - 2 / 3].map((x) => x / 4));
  if (i + j < 3) SAMPLES.push([i + 2 / 3, j + 2 / 3, 4 - i - j - 4 / 3].map((x) => x / 4));
}

/** Surface areas (mm²) per class: draft = [enough, too little, enough the other way]; overhang = [fine, needs support, on the bed]. */
export function analysisAreas(bodies: BodyMesh[], kind: 'draft' | 'overhang', s: Pick<InspectState, 'pull' | 'draft' | 'overhang'>): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  const bed = Math.min(...bodies.map((b) => lowest(b)));
  for (const b of bodies) {
    const v = b.vertices, t = b.triangles, m = b.normals;
    const put = (ang: number, z: number, a: number) => {
      if (kind === 'draft') out[ang >= s.draft - 0.01 ? 0 : ang <= -s.draft + 0.01 ? 2 : 1] += a;
      else out[-ang <= s.overhang + 0.01 ? 0 : z < bed + 0.02 ? 2 : 1] += a;
    };
    const pull: Vec3 = kind === 'draft' ? s.pull : [0, 0, 1];
    for (let i = 0; i + 2 < t.length; i += 3) {
      const k = [t[i]! * 3, t[i + 1]! * 3, t[i + 2]! * 3] as const;
      const at = (arr: Float32Array, w: readonly number[]): Vec3 => [0, 1, 2].map((c) => arr[k[0] + c]! * w[0]! + arr[k[1] + c]! * w[1]! + arr[k[2] + c]! * w[2]!) as Vec3;
      const P = at(v, [1, 0, 0]), Q = at(v, [0, 1, 0]), R = at(v, [0, 0, 1]);
      const e = [Q[0] - P[0], Q[1] - P[1], Q[2] - P[2]], f = [R[0] - P[0], R[1] - P[1], R[2] - P[2]];
      const a = Math.hypot(e[1]! * f[2]! - e[2]! * f[1]!, e[2]! * f[0]! - e[0]! * f[2]!, e[0]! * f[1]! - e[1]! * f[0]!) / 2;
      if (a < 1e-12) continue;
      // the angle comes from the true surface normals at the corners, not from the flat facet;
      // a facet the limit may cross is looked at in 16 pieces
      const angs = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((w) => draftAngle(at(m, w), pull));
      if (Math.max(...angs) - Math.min(...angs) < 0.05) { put((angs[0]! + angs[1]! + angs[2]!) / 3, Math.max(P[2], Q[2], R[2]), a); continue; }
      for (const w of SAMPLES) put(draftAngle(at(m, w), pull), at(v, w)[2], a / 16);
    }
  }
  return out;
}

export function lowest(b: BodyMesh): number {
  let z = Infinity;
  for (let i = 2; i < b.vertices.length; i += 3) if (b.vertices[i]! < z) z = b.vertices[i]!;
  return z;
}

/** Colour range for curvature: the 95 % value, so one sharp spot does not wash everything out. */
export function curvRange(data: Float32Array[], kind: 'mean' | 'gauss'): number {
  const vals: number[] = [];
  for (const d of data) for (let i = 0; i + 1 < d.length; i += 2) {
    const x = Math.abs(kind === 'mean' ? (d[i]! + d[i + 1]!) / 2 : d[i]! * d[i + 1]!);
    if (x > 1e-9) vals.push(x);
  }
  if (!vals.length) return 1;
  vals.sort((a, b) => a - b);
  return vals[Math.floor((vals.length - 1) * 0.95)]!;
}

/** Tightest hollow radius (mm) on any curved face, or null. */
export function smallestHollow(data: Float32Array[]): number | null {
  let k = 0;
  for (const d of data) for (let i = 0; i < d.length; i += 2) if (d[i]! < k) k = d[i]!;
  return k < -1e-6 ? -1 / k : null;
}

/** Asks the kernel for the curvatures of the part on screen (once per build). */
let wanted: CadBuild | null = null;
export function ensureCurvature() {
  const s = useCadStore.getState();
  const b = s.build;
  if (!b || s.dirty || wanted === b || useInspect.getState().curvFor === b) return;
  wanted = b;
  useInspect.setState({ curvError: null });
  curvatureCad(docForBuild(s))
    .then((data) => {
      if (useCadStore.getState().build !== b) return;
      const meshes = [...b.bodies, ...(b.surfaces ?? [])];
      const fits = data.length === meshes.length && data.every((d, i) => d.length * 3 === meshes[i]!.vertices.length * 2);
      useInspect.setState(fits ? { curvData: data, curvFor: b } : { curvData: null, curvFor: null, curvError: 'The part changed while it was being measured. Change anything to try again.' });
    })
    .catch((e) => useInspect.setState({ curvError: e instanceof Error ? e.message : String(e) }))
    .finally(() => { if (wanted === b) wanted = null; });
}
