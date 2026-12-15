// Modelling operations: fillet / chamfer of edges (more ops are added below).
import type { Manifold as ManifoldT, Mat4, Vec3 } from 'manifold-3d';
import { KernelError, TOOL_ID, frameZto, fromManifold, keep, registerOp, toManifold, wasm } from './kernelCore';
import { dominantColor, weld } from './meshOps';
import { dropCollapsed } from './kernelOpsSurface';
import type { KernelMesh } from './protocol';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Which edges to work on: a straight edge (segment), a round edge (circle), or every sharp edge when the list is empty. */
export type EdgeSelector = { type: 'edge'; a: Vec3; b: Vec3 } | { type: 'circle'; center: Vec3; normal: Vec3; radius: number };

export interface SharpEdge {
  a: Vec3;
  b: Vec3;
  /** Unit directions from the edge into each of its two faces (perpendicular to the edge). */
  t1: Vec3;
  t2: Vec3;
  n1: Vec3;
  n2: Vec3;
  /** Convex (material inside the wedge t1–t2) or concave (air inside it). */
  convex: boolean;
}

/** Every edge between two triangles whose normals differ by more than `sharpDeg` (assumes outward normals). */
export function sharpEdges(positions: Float32Array, sharpDeg: number): SharpEdge[] {
  const { index, verts } = weld(positions, 1e-5);
  const tris = index.length / 3;
  const V = (i: number): Vec3 => [verts[i * 3]!, verts[i * 3 + 1]!, verts[i * 3 + 2]!];
  const normals: Vec3[] = [];
  for (let t = 0; t < tris; t++) {
    const a = V(index[t * 3]!), b = V(index[t * 3 + 1]!), c = V(index[t * 3 + 2]!);
    normals.push(unit(cross(sub(b, a), sub(c, a))));
  }
  const edges = new Map<string, Array<{ t: number; opp: number }>>();
  for (let t = 0; t < tris; t++) {
    for (let k = 0; k < 3; k++) {
      const i = index[t * 3 + k]!, j = index[t * 3 + ((k + 1) % 3)]!, o = index[t * 3 + ((k + 2) % 3)]!;
      const key = i < j ? `${i},${j}` : `${j},${i}`;
      let list = edges.get(key);
      if (!list) edges.set(key, (list = []));
      list.push({ t, opp: o });
    }
  }
  const cosLimit = Math.cos((sharpDeg * Math.PI) / 180);
  const out: SharpEdge[] = [];
  for (const [key, list] of edges) {
    if (list.length !== 2) continue;
    const n1 = normals[list[0]!.t]!, n2 = normals[list[1]!.t]!;
    if (dot(n1, n2) > cosLimit) continue;
    const [i, j] = key.split(',').map(Number) as [number, number];
    const a = V(i), b = V(j);
    const e = unit(sub(b, a));
    const inPlane = (p: Vec3) => { const d = sub(p, a); return unit(sub(d, mul(e, dot(d, e)))); };
    const t1 = inPlane(V(list[0]!.opp)), t2 = inPlane(V(list[1]!.opp));
    out.push({ a, b, t1, t2, n1, n2, convex: dot(n1, t2) < 0 });
  }
  return out;
}

function distToSegment(p: Vec3, a: Vec3, b: Vec3) {
  const ab = sub(b, a);
  const l2 = dot(ab, ab) || 1;
  const s = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  return len(sub(p, add(a, mul(ab, s))));
}

export function matches(e: SharpEdge, sel: EdgeSelector, tol: number): boolean {
  if (sel.type === 'edge') return distToSegment(e.a, sel.a, sel.b) < tol && distToSegment(e.b, sel.a, sel.b) < tol;
  const n = unit(sel.normal);
  const on = (p: Vec3) => {
    const d = sub(p, sel.center);
    const h = dot(d, n);
    return Math.abs(h) < tol * 4 && Math.abs(len(sub(d, mul(n, h))) - sel.radius) < Math.max(tol * 4, sel.radius * 0.02);
  };
  return on(e.a) && on(e.b);
}

interface Run extends SharpEdge {
  /** Direction along the run and its parameter range. */
  d: Vec3;
  s0: number;
  s1: number;
  /** Extend each end (mm): joins neighbouring pieces of a round edge. */
  ext0: number;
  ext1: number;
}

/** Merges collinear pieces of one straight edge (same two faces) into runs. */
function runsOf(edges: SharpEdge[]): Run[] {
  const q = (v: number) => Math.round(v * 1000);
  const groups = new Map<string, SharpEdge[]>();
  for (const e of edges) {
    let d = unit(sub(e.b, e.a));
    // canonical direction and face order so both triangles' orders agree
    if (d[0] < -1e-9 || (Math.abs(d[0]) < 1e-9 && (d[1] < -1e-9 || (Math.abs(d[1]) < 1e-9 && d[2] < 0)))) d = mul(d, -1);
    const off = sub(e.a, mul(d, dot(e.a, d)));
    const f = `${q(e.n1[0])},${q(e.n1[1])},${q(e.n1[2])}` < `${q(e.n2[0])},${q(e.n2[1])},${q(e.n2[2])}` ? e : { ...e, n1: e.n2, n2: e.n1, t1: e.t2, t2: e.t1 };
    const key = [...d, ...off.map((v) => v / 1), ...f.n1, ...f.n2].map((v) => q(v)).join(',');
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(f);
  }
  const runs: Run[] = [];
  for (const g of groups.values()) {
    let d = unit(sub(g[0]!.b, g[0]!.a));
    if (d[0] < -1e-9 || (Math.abs(d[0]) < 1e-9 && (d[1] < -1e-9 || (Math.abs(d[1]) < 1e-9 && d[2] < 0)))) d = mul(d, -1);
    const iv = g.map((e) => { const s = dot(e.a, d), t = dot(e.b, d); return [Math.min(s, t), Math.max(s, t)] as [number, number]; }).sort((x, y) => x[0] - y[0]);
    let cur = iv[0]!.slice() as [number, number];
    const base = g[0]!;
    const flush = () => runs.push({ ...base, d, s0: cur[0], s1: cur[1], ext0: 0.01, ext1: 0.01, a: add(base.a, mul(d, cur[0] - dot(base.a, d))), b: add(base.a, mul(d, cur[1] - dot(base.a, d))) });
    for (const [s, t] of iv.slice(1)) {
      if (s <= cur[1] + 1e-4) cur[1] = Math.max(cur[1], t);
      else { flush(); cur = [s, t]; }
    }
    flush();
  }
  // pieces of a round edge meet at an angle: overlap them a little so no ridge is left between them
  const ends = new Map<string, Run[]>();
  const pk = (p: Vec3) => p.map((v) => Math.round(v * 1e4)).join(',');
  for (const r of runs) for (const p of [r.a, r.b]) { const k = pk(p); const l = ends.get(k) ?? []; l.push(r); ends.set(k, l); }
  for (const r of runs) {
    const L = r.s1 - r.s0;
    for (const [end, p] of [[0, r.a], [1, r.b]] as const) {
      const others = (ends.get(pk(p)) ?? []).filter((o) => o !== r && Math.abs(dot(o.d, r.d)) > Math.cos(Math.PI / 4) && dot(o.n1, r.n1) > 0.5 && dot(o.n2, r.n2) > 0.5);
      if (others.length) { if (end === 0) r.ext0 = L * 0.6; else r.ext1 = L * 0.6; }
    }
  }
  return runs;
}

/** Outline of the corner region (corner → arc / chamfer line) in the 2D frame x = t1, y ⟂ t1 towards t2; null when too flat. */
function cornerOutline(t1: Vec3, t2: Vec3, mode: 'fillet' | 'chamfer', size: number): Array<[number, number]> | null {
  const cosT = Math.max(-1, Math.min(1, dot(t1, t2)));
  const theta = Math.acos(cosT);
  if (theta < (5 * Math.PI) / 180 || theta > (175 * Math.PI) / 180) return null;
  const half = theta / 2;
  const t2d: [number, number] = [Math.cos(theta), Math.sin(theta)];
  const b: [number, number] = [Math.cos(half), Math.sin(half)];
  const eps = Math.max(size * 0.05, 0.01);
  const pts: Array<[number, number]> = [[-b[0] * eps, -b[1] * eps]];
  if (mode === 'chamfer') {
    pts.push([size, 0], [t2d[0] * size, t2d[1] * size]);
  } else {
    const L = size / Math.tan(half);
    const dc = size / Math.sin(half);
    const c: [number, number] = [b[0] * dc, b[1] * dc];
    const a1 = Math.atan2(0 - c[1], L - c[0]);
    const a2 = Math.atan2(t2d[1] * L - c[1], t2d[0] * L - c[0]);
    // the arc on the corner side spans π − θ; walk from a1 towards a2 the short way round
    let span = a2 - a1;
    while (span > Math.PI) span -= 2 * Math.PI;
    while (span < -Math.PI) span += 2 * Math.PI;
    const n = Math.max(4, Math.ceil(Math.abs(span) / (Math.PI / 32)));
    for (let i = 0; i <= n; i++) {
      const a = a1 + (span * i) / n;
      pts.push([c[0] + size * Math.cos(a), c[1] + size * Math.sin(a)]);
    }
  }
  return pts;
}

/** CrossSection wants counter-clockwise outlines. */
function ccw(pts: Array<[number, number]>) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i]!, q = pts[(i + 1) % pts.length]!; area += p[0] * q[1] - q[0] * p[1]; }
  return area < 0 ? pts.slice().reverse() : pts;
}

/** The solid between a straight edge and the fillet arc (or chamfer line), as a prism along the run. */
async function cornerPrism(r: Run, mode: 'fillet' | 'chamfer', size: number): Promise<ManifoldT | null> {
  const { CrossSection, Manifold } = await wasm();
  const pts = cornerOutline(r.t1, r.t2, mode, size);
  if (!pts) return null;
  const cs = new CrossSection([ccw(pts)], 'Positive');
  const y3 = unit(sub(r.t2, mul(r.t1, dot(r.t1, r.t2))));
  const z3 = cross(r.t1, y3);
  const sa = dot(r.a, z3), sb = dot(r.b, z3);
  const lo = Math.min(sa, sb) - (sa <= sb ? r.ext0 : r.ext1);
  const hi = Math.max(sa, sb) + (sa <= sb ? r.ext1 : r.ext0);
  const prism = keep(Manifold.extrude(cs, hi - lo));
  cs.delete();
  const Q = sub(r.a, mul(z3, sa));
  const m: Mat4 = [r.t1[0], r.t1[1], r.t1[2], 0, y3[0], y3[1], y3[2], 0, z3[0], z3[1], z3[2], 0, Q[0] + z3[0] * lo, Q[1] + z3[1] * lo, Q[2] + z3[2] * lo, 1];
  return keep(prism.transform(m));
}

/** A closed round edge (rim of a cylinder, boss or hole): centre, axis, radius and the mesh's own faceting. */
interface Ring {
  center: Vec3;
  normal: Vec3;
  radius: number;
  segments: number;
  /** Angle of one mesh vertex in the frame used by revolve (so the cutter's facets line up with the mesh). */
  phase: number;
  t1: Vec3;
  t2: Vec3;
  convex: boolean;
  /** One point on the edge (to place the 2D outline). */
  at: Vec3;
}

/** Groups runs that form a full circle (round rims) so they can be cut with one revolved solid. */
function findRings(runs: Run[]): { rings: Ring[]; rest: Run[] } {
  const pk = (p: Vec3) => p.map((v) => Math.round(v * 1e4)).join(',');
  const parent = runs.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const byEnd = new Map<string, number[]>();
  runs.forEach((r, i) => { for (const p of [r.a, r.b]) { const k = pk(p); const l = byEnd.get(k) ?? []; l.push(i); byEnd.set(k, l); } });
  for (const list of byEnd.values()) {
    for (let x = 0; x < list.length; x++) for (let y = x + 1; y < list.length; y++) {
      const A = runs[list[x]!]!, B = runs[list[y]!]!;
      if (A.convex === B.convex && Math.abs(dot(A.d, B.d)) > Math.cos(Math.PI / 4) && Math.abs(dot(A.d, B.d)) < 0.99999) parent[find(list[x]!)] = find(list[y]!);
    }
  }
  const groups = new Map<number, number[]>();
  runs.forEach((_, i) => { const g = find(i); const l = groups.get(g) ?? []; l.push(i); groups.set(g, l); });
  const rings: Ring[] = [];
  const used = new Set<number>();
  for (const idx of groups.values()) {
    if (idx.length < 8) continue;
    const pts: Vec3[] = [];
    const seen = new Set<string>();
    for (const i of idx) for (const p of [runs[i]!.a, runs[i]!.b]) { const k = pk(p); if (!seen.has(k)) { seen.add(k); pts.push(p); } }
    if (pts.length !== idx.length) continue; // a closed loop has as many corners as pieces
    const p0 = pts[0]!;
    let p1 = p0, best = -1;
    for (const p of pts) { const d = len(sub(p, p0)); if (d > best) { best = d; p1 = p; } }
    let p2 = p0; best = -1;
    const u = unit(sub(p1, p0));
    for (const p of pts) { const d = len(sub(sub(p, p0), mul(u, dot(sub(p, p0), u)))); if (d > best) { best = d; p2 = p; } }
    const n = unit(cross(sub(p1, p0), sub(p2, p0)));
    // circumcentre of p0 p1 p2
    const a = sub(p1, p0), b = sub(p2, p0);
    const axb = cross(a, b);
    const denom = 2 * dot(axb, axb);
    if (denom < 1e-12) continue;
    const c = add(p0, mul(add(mul(cross(b, axb), dot(a, a)), mul(cross(axb, a), dot(b, b))), 1 / denom));
    const R = len(sub(p0, c));
    const tol = Math.max(0.01, R * 0.01);
    if (!pts.every((p) => Math.abs(len(sub(p, c)) - R) < tol && Math.abs(dot(sub(p, c), n)) < tol)) continue;
    const r0 = runs[idx[0]!]!;
    const xAxis = unitX(n);
    const yAxis = cross(n, xAxis);
    const v = sub(p0, c);
    rings.push({ center: c, normal: n, radius: R, segments: idx.length, phase: Math.atan2(dot(v, yAxis), dot(v, xAxis)), t1: r0.t1, t2: r0.t2, convex: r0.convex, at: add(r0.a, mul(sub(r0.b, r0.a), 0.5)) });
    idx.forEach((i) => used.add(i));
  }
  return { rings, rest: runs.filter((_, i) => !used.has(i)) };
}

/** The X axis frameZto(n) uses (image of world X). */
function unitX(n: Vec3): Vec3 {
  const m = frameZto(n);
  return [m[0], m[1], m[2]];
}

/** Revolved corner region around a round rim, with the mesh's own segment count and phase. */
async function ringSolid(g: Ring, mode: 'fillet' | 'chamfer', size: number): Promise<ManifoldT | null> {
  const { CrossSection, Manifold } = await wasm();
  const pts = cornerOutline(g.t1, g.t2, mode, size);
  if (!pts) return null;
  const y3 = unit(sub(g.t2, mul(g.t1, dot(g.t1, g.t2))));
  // radial direction through the outline's anchor point
  const off = sub(g.at, g.center);
  const rho = unit(sub(off, mul(g.normal, dot(off, g.normal))));
  const Rm = len(sub(off, mul(g.normal, dot(off, g.normal))));
  // the mid-edge point sits at the inradius; revolve vertices sit at the circumradius
  const scale = g.radius / Math.max(Rm, 1e-9);
  const prof = pts.map(([x, y]) => {
    const w = add(mul(g.t1, x), mul(y3, y));
    return [Math.max(0, (Rm + dot(w, rho)) * scale), dot(w, g.normal)] as [number, number];
  });
  const cs = new CrossSection([ccw(prof)], 'Positive');
  const solid = keep(Manifold.revolve(cs, g.segments));
  cs.delete();
  const rot = keep(solid.rotate([0, 0, (g.phase * 180) / Math.PI]));
  return keep(rot.transform(frameZto(g.normal, g.center)));
}

export interface FilletArgs {
  mesh: KernelMesh;
  mode: 'fillet' | 'chamfer';
  /** Fillet radius or chamfer setback (mm). */
  size: number;
  /** Edges to round; empty = every sharp edge. */
  selectors: EdgeSelector[];
  /** Only edges sharper than this (degrees between face normals). */
  sharpAngle: number;
  paletteSize: number;
}

/** Rounds (fillet) or bevels (chamfer) edges: convex edges are cut away, concave (inside) edges are filled. */
registerOp('fillet', (async (a: FilletArgs) => {
  const { Manifold } = await wasm();
  if (!(a.size > 0)) throw new KernelError('Enter a size above zero.');
  const solid = await toManifold(a.mesh);
  const bb = solid.boundingBox();
  const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
  const tol = Math.max(1e-3, diag * 1e-5) * 20;
  let edges = sharpEdges(a.mesh.positions, a.sharpAngle);
  if (a.selectors.length) edges = edges.filter((e) => a.selectors.some((s) => matches(e, s, tol)));
  if (!edges.length) throw new KernelError(a.selectors.length ? 'No sharp edge found at the picked place. Click right on an edge between two faces.' : 'This object has no sharp edges.');
  const allRuns = runsOf(edges);
  const { rings, rest: runs } = findRings(allRuns);
  const cut: ManifoldT[] = [], fill: ManifoldT[] = [];
  let skipped = 0;
  for (const g of rings) {
    const p = await ringSolid(g, a.mode, a.size);
    if (!p) { skipped++; continue; }
    (g.convex ? cut : fill).push(await retag(p));
  }
  for (const r of runs) {
    const p = await cornerPrism(r, a.mode, a.size);
    if (!p) { skipped++; continue; }
    (r.convex ? cut : fill).push(await retag(p));
  }
  if (!cut.length && !fill.length) throw new KernelError('Those edges are too flat or too sharp to round.');
  let out = solid;
  if (cut.length) out = keep(out.subtract(keep(Manifold.union(cut))));
  if (fill.length) out = keep(out.add(keep(Manifold.union(fill))));
  if (out.isEmpty()) throw new KernelError(`A ${a.size} mm ${a.mode} removes the whole object. Use a smaller size.`);
  const cap = dominantColor(a.mesh.faceColors);
  return { mesh: dropCollapsed(fromManifold(out, (id) => (id < a.paletteSize ? id : cap))), edges: runs.length + rings.length, rings: rings.length, skipped, volume: out.volume(), before: solid.volume() };
}) as never);

async function retag(m: ManifoldT): Promise<ManifoldT> {
  const { Manifold, Mesh } = await wasm();
  const g = m.getMesh();
  return keep(new Manifold(new Mesh({ numProp: g.numProp, vertProperties: g.vertProperties, triVerts: g.triVerts, faceID: new Uint32Array(g.numTri).fill(TOOL_ID) })));
}

// ---------------------------------------------------------------- fit / tolerance

/** A picked cylinder (hole or peg: centre at the middle of its wall, axis, radius, wall length) or a flat face (world triangles). */
export type FitPick =
  | { type: 'hole' | 'peg'; center: Vec3; normal: Vec3; radius: number; length: number }
  | { type: 'face'; normal: Vec3; origin: Vec3; triangles: Float32Array };

export interface FitArgs {
  mesh: KernelMesh;
  picks: FitPick[];
  /** Per side, mm. Positive = looser (holes grow, pegs shrink, faces move in); negative = tighter. */
  clearance: number;
  paletteSize: number;
}

/** Point-in-solid by ray parity (soup). */
function inside(p: Float32Array, q: Vec3): boolean {
  const dx = 1, dy = 1.3e-4, dz = 2.1e-4;
  let hits = 0;
  for (let o = 0; o < p.length; o += 9) {
    const e1x = p[o + 3]! - p[o]!, e1y = p[o + 4]! - p[o + 1]!, e1z = p[o + 5]! - p[o + 2]!;
    const e2x = p[o + 6]! - p[o]!, e2y = p[o + 7]! - p[o + 1]!, e2z = p[o + 8]! - p[o + 2]!;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tx = q[0] - p[o]!, ty = q[1] - p[o + 1]!, tz = q[2] - p[o + 2]!;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    if ((e2x * qx + e2y * qy + e2z * qz) * inv > 0) hits++;
  }
  return hits % 2 === 1;
}

/** Holes grow / pegs shrink by the clearance (round, 96 segments); flat faces move along their normal. */
registerOp('fit', (async (a: FitArgs) => {
  const { Manifold, CrossSection } = await wasm();
  const c = a.clearance;
  if (!c) throw new KernelError('Enter a clearance other than zero.');
  let out = await toManifold(a.mesh);
  const before = out.volume();
  const P = a.mesh.positions;
  const report: string[] = [];
  for (const k of a.picks) {
    if (k.type === 'face') {
      const n = unit(k.normal);
      const f = frameZto(n, k.origin);
      // world → face frame: inverse of a rotation + translation
      const to2d = (x: number, y: number, z: number): [number, number] => {
        const d: Vec3 = [x - k.origin[0], y - k.origin[1], z - k.origin[2]];
        return [d[0] * f[0] + d[1] * f[1] + d[2] * f[2], d[0] * f[4] + d[1] * f[5] + d[2] * f[6]];
      };
      const polys: Array<Array<[number, number]>> = [];
      for (let i = 0; i < k.triangles.length; i += 9) {
        const t = [to2d(k.triangles[i]!, k.triangles[i + 1]!, k.triangles[i + 2]!), to2d(k.triangles[i + 3]!, k.triangles[i + 4]!, k.triangles[i + 5]!), to2d(k.triangles[i + 6]!, k.triangles[i + 7]!, k.triangles[i + 8]!)];
        polys.push(ccw(t));
      }
      const cs = CrossSection.union(polys.map((p) => new CrossSection([p], 'Positive')));
      const eps = 0.02;
      const depth = Math.abs(c) + eps;
      const slab = keep(Manifold.extrude(cs, depth));
      cs.delete();
      // c > 0: from −c (into the material) to +eps; c < 0: from −eps to |c| (outwards)
      const z0 = c > 0 ? -c : -eps;
      const placed = keep(keep(slab.translate([0, 0, z0])).transform(f));
      out = keep(c > 0 ? out.subtract(await retag(placed)) : out.add(await retag(placed)));
      report.push(`face moved ${c > 0 ? 'in' : 'out'} ${Math.abs(c)} mm`);
      continue;
    }
    const n = unit(k.normal);
    const half = k.length / 2;
    const ends: Vec3[] = [add(k.center, mul(n, -half)), add(k.center, mul(n, half))];
    // open ends (air just beyond them, on the axis for holes / inside the peg's footprint for pegs) are extended a little
    const side = k.type === 'peg' ? mul(unitX(n), k.radius * 0.5) : ([0, 0, 0] as Vec3);
    const open = ends.map((e, i) => !inside(P, add(add(e, mul(n, (i ? 1 : -1) * 0.3)), side)));
    // only cutting tools reach past open ends; added material stays within the wall
    const lo = -half - (open[0] && c > 0 ? 1 : 0), hi = half + (open[1] && c > 0 ? 1 : 0);
    const seg = 96;
    const ring = (r0: number, r1: number) => {
      const outer = keep(Manifold.cylinder(hi - lo, r1, r1, seg));
      return r0 > 0 ? keep(outer.subtract(keep(Manifold.cylinder(hi - lo + 2, r0, r0, seg).translate([0, 0, -1])))) : outer;
    };
    let tool: ManifoldT;
    let remove: boolean;
    if (k.type === 'hole') {
      // looser: cut a bigger cylinder; tighter: fill a ring inside the hole
      tool = c > 0 ? ring(0, k.radius + c) : ring(k.radius + c, k.radius + 0.02);
      remove = c > 0;
      report.push(`hole Ø${(k.radius * 2).toFixed(2)} → Ø${((k.radius + c) * 2).toFixed(2)}`);
    } else {
      tool = c > 0 ? ring(k.radius - c, k.radius + 0.3 + c) : ring(0, k.radius - c);
      remove = c > 0;
      if (k.radius - c <= 0) throw new KernelError(`A ${c} mm clearance is more than the peg's radius.`);
      report.push(`peg Ø${(k.radius * 2).toFixed(2)} → Ø${((k.radius - c) * 2).toFixed(2)}`);
    }
    const placed = keep(keep(tool.translate([0, 0, lo])).transform(frameZto(n, k.center)));
    out = keep(remove ? out.subtract(await retag(placed)) : out.add(await retag(placed)));
  }
  if (out.isEmpty()) throw new KernelError('Nothing is left of the object.');
  const cap = dominantColor(a.mesh.faceColors);
  return { mesh: dropCollapsed(fromManifold(out, (id) => (id < a.paletteSize ? id : cap))), report, volume: out.volume(), before };
}) as never);

// ---------------------------------------------------------------- supports

export interface SupportArgs {
  mesh: KernelMesh;
  /** Faces closer than this to horizontal (degrees), facing down, need support (Bambu's threshold angle). */
  angle: number;
  /** Grid spacing between pillars (mm). */
  spacing: number;
  /** Pillar and tip diameters (mm). */
  diameter: number;
  tip: number;
  /** Air gap under the supported face and above a face the pillar stands on (mm). */
  gap: number;
  /** Only pillars that stand on the plate (none on top of the model). */
  plateOnly: boolean;
  color: number;
}

/** Pillars with a pointed tip under every overhang, standing on the plate or on the model below. */
registerOp('supports', (async (a: SupportArgs) => {
  const { Manifold } = await wasm();
  const { BufferAttribute, BufferGeometry, Ray, Vector3, DoubleSide } = await import('three');
  const { MeshBVH } = await import('three-mesh-bvh');
  const p = a.mesh.positions;
  const tris = p.length / 9;
  let minZ = Infinity;
  for (let i = 2; i < p.length; i += 3) minZ = Math.min(minZ, p[i]!);
  const limit = Math.cos((a.angle * Math.PI) / 180);
  // overhang triangles (down-facing, steeper than the threshold, not lying on the plate)
  const over: number[] = [];
  for (let t = 0; t < tris; t++) {
    const o = t * 9;
    const ux = p[o + 3]! - p[o]!, uy = p[o + 4]! - p[o + 1]!, uz = p[o + 5]! - p[o + 2]!;
    const vx = p[o + 6]! - p[o]!, vy = p[o + 7]! - p[o + 1]!, vz = p[o + 8]! - p[o + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-12) continue;
    // a face tilted β from horizontal, facing down, has n.z = −cos β; it needs support when β < angle
    if (nz / l > -limit) continue;
    if (Math.max(p[o + 2]!, p[o + 5]!, p[o + 8]!) < minZ + 0.05) continue;
    over.push(t);
  }
  if (!over.length) throw new KernelError(`No overhangs flatter than ${a.angle}° from horizontal need support.`);
  const overSet = new Set(over);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(p.slice(), 3));
  const bvh = new MeshBVH(geo);
  // MeshBVH adds an index and reorders it: map hits back to the original triangles
  const idx = geo.getIndex()!;
  const up = new Ray(new Vector3(), new Vector3(0, 0, 1));
  const probe = new Vector3();
  const near = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const s = a.spacing;
  const pillars: ManifoldT[] = [];
  const seen = new Set<string>();
  let onModel = 0, skipped = 0;
  for (const t of over) {
    const o = t * 9;
    const xs = [p[o]!, p[o + 3]!, p[o + 6]!], ys = [p[o + 1]!, p[o + 4]!, p[o + 7]!];
    for (let gx = Math.ceil(Math.min(...xs) / s); gx * s <= Math.max(...xs); gx++) {
      for (let gy = Math.ceil(Math.min(...ys) / s); gy * s <= Math.max(...ys); gy++) {
        const key = `${gx},${gy}`;
        if (seen.has(key)) continue;
        const x = gx * s, y = gy * s;
        // the lowest overhang surface above this point: cast up from below the model
        up.origin.set(x, y, minZ - 1);
        const hits = bvh.raycast(up, DoubleSide).sort((h1, h2) => h1.distance - h2.distance);
        // walk the hits upward: each down-facing surface with air below is a candidate
        let below = minZ;
        let placedHere = false;
        for (const h of hits) {
          const tri = Math.floor(idx.getX(h.faceIndex! * 3) / 3);
          const isOver = overSet.has(tri);
          const zTop = h.point.z;
          if (isOver && zTop - below > a.gap * 2 + 0.6) {
            if (below > minZ + 1e-3 && a.plateOnly) { skipped++; break; }
            const z0 = below > minZ + 1e-3 ? below + a.gap : minZ;
            const z1 = zTop - a.gap;
            const tipLen = Math.min(Math.max(a.diameter, 1), (z1 - z0) * 0.5);
            // the pillar must not touch a wall beside it (only its tip and foot come close to the model)
            const r = a.diameter / 2;
            let clear = true;
            for (let z = z0 + (z0 > minZ ? r : 0); z < z1 - tipLen - r; z += Math.max(r, 0.5)) {
              probe.set(x, y, z);
              const c = bvh.closestPointToPoint(probe, near as never, 0, r + a.gap);
              if (c && near.distance < r + a.gap) { clear = false; break; }
            }
            if (!clear) { skipped++; below = zTop; break; }
            const body = keep(Manifold.cylinder(z1 - z0 - tipLen, a.diameter / 2, a.diameter / 2, 16));
            const tip = keep(keep(Manifold.cylinder(tipLen, a.diameter / 2, a.tip / 2, 16)).translate([0, 0, z1 - z0 - tipLen]));
            pillars.push(keep(keep(body.add(tip)).translate([x, y, z0])));
            if (below > minZ + 1e-3) onModel++;
            placedHere = true;
          }
          below = zTop;
          // only the first overhang above the plate / the last supported level per column
          if (placedHere) break;
        }
        seen.add(key);
      }
    }
  }
  geo.dispose();
  if (!pillars.length) throw new KernelError(a.plateOnly ? 'Every overhang is above the model itself; turn off “Only from the plate”.' : 'No room for supports under the overhangs.');
  const all = keep(Manifold.union(pillars));
  return { mesh: fromManifold(all, () => a.color), count: pillars.length, onModel, skipped, volume: all.volume() };
}) as never);

// ---------------------------------------------------------------- symmetrize

export interface SymmetrizeArgs {
  mesh: KernelMesh;
  axis: 0 | 1 | 2;
  /** Plane position along the axis (world mm). */
  at: number;
  /** Which side is kept and mirrored onto the other: +1 = the side with larger coordinates. */
  keep: 1 | -1;
  paletteSize: number;
}

/** Keeps one side of a plane and mirrors it onto the other side (the two halves are fused). */
registerOp('symmetrize', (async (a: SymmetrizeArgs) => {
  const { Manifold } = await wasm();
  const m = await toManifold(a.mesh);
  const bb = m.boundingBox();
  const big = Math.max(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]) * 4 + 20;
  const n: Vec3 = [0, 0, 0];
  n[a.axis] = 1;
  // half space on the kept side of the plane
  const size: Vec3 = [big, big, big];
  const box = keep(Manifold.cube(size, true));
  const shift: Vec3 = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
  shift[a.axis] = a.at + (a.keep * big) / 2;
  const half = keep(m.intersect(keep(box.translate(shift))));
  if (half.isEmpty()) throw new KernelError('Nothing of the object is on the kept side of the plane. Move the plane or keep the other side.');
  const back: Vec3 = [0, 0, 0];
  back[a.axis] = a.at;
  const mirrored = keep(keep(keep(half.translate(mul(back, -1))).mirror(n)).translate(back));
  const out = keep(half.add(mirrored));
  const cap = dominantColor(a.mesh.faceColors);
  return { mesh: dropCollapsed(fromManifold(out, (id) => (id < a.paletteSize ? id : cap))), volume: out.volume(), before: m.volume() };
}) as never);
