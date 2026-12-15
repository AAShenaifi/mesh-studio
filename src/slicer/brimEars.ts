// Brim ears, ported from Bambu Studio's GLGizmoBrimEars (src/slic3r/GUI/Gizmos/GLGizmoBrimEars.cpp) and
// Polygon::convex_points / concave_points (src/libslic3r/Polygon.cpp), master 2026-12-04.
//
// Auto-generate: slice the object 0.1 mm above the plate, simplify each outline with Douglas-Peucker
// (tolerance = detection radius), then put an ear on every outer corner (and every hole corner pointing
// into the hole) whose turn is sharper than 180° − max angle. Defaults: head diameter = first-layer line
// width × 16, max angle 125°, detection radius 1 mm. An ear that does not touch the first layer is invalid.
// MeshStudio prints each ear as a one-first-layer-thick disc under the object (CuraEngine has no ear brim).
import { Matrix4, Vector3 } from 'three';
import { objectMatrix, worldBox, worldPositions } from '../scene/geometry';
import type { SceneObject, Vec3 } from '../scene/types';

type P2 = [number, number];

/** Closed outlines of the object's first layer (world XY), from a section 0.1 mm above its lowest point. */
export function firstLayerLoops(o: SceneObject): P2[][] {
  const p = worldPositions(o);
  const z = worldBox(o).min.z + 0.1;
  const key = (x: number, y: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;
  const next = new Map<string, { to: string; a: P2 }>();
  for (let t = 0; t < p.length; t += 9) {
    const v = [0, 1, 2].map((k) => [p[t + k * 3]!, p[t + k * 3 + 1]!, p[t + k * 3 + 2]!] as Vec3);
    const pts: P2[] = [];
    for (let i = 0; i < 3; i++) {
      const a = v[i]!, b = v[(i + 1) % 3]!;
      if ((a[2] > z) === (b[2] > z)) continue;
      const s = (z - a[2]) / (b[2] - a[2]);
      pts.push([a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1])]);
    }
    if (pts.length !== 2) continue;
    // Orient the segment so the solid is on its left (outer loops come out counter-clockwise).
    const n = new Vector3(v[1]![0] - v[0]![0], v[1]![1] - v[0]![1], v[1]![2] - v[0]![2]).cross(new Vector3(v[2]![0] - v[0]![0], v[2]![1] - v[0]![1], v[2]![2] - v[0]![2]));
    let [a, b] = pts as [P2, P2];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (n.x * dy - n.y * dx < 0) [a, b] = [b, a];
    const ka = key(a[0], a[1]), kb = key(b[0], b[1]);
    if (ka !== kb) next.set(ka, { to: kb, a });
  }
  const loops: P2[][] = [];
  const used = new Set<string>();
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop: P2[] = [];
    let k: string | undefined = start;
    while (k && !used.has(k)) {
      used.add(k);
      const e = next.get(k);
      if (!e) break;
      loop.push(e.a);
      k = e.to;
    }
    if (loop.length >= 3 && k === start) {
      const clean = dropCollinear(loop);
      if (clean.length >= 3) loops.push(clean);
    }
  }
  return loops;
}

/** Removes points on a straight run (slicer output has none; mesh sections do where triangle edges cross the cut). */
function dropCollinear(l: P2[]): P2[] {
  let pts = l;
  for (let pass = 0; pass < 3; pass++) {
    const out: P2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = out.length ? out[out.length - 1]! : pts[(i + pts.length - 1) % pts.length]!, b = pts[i]!, c = pts[(i + 1) % pts.length]!;
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (len > 0 && Math.abs(cross) / len < 1e-4 && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) >= 0) continue;
      out.push(b);
    }
    if (out.length === pts.length) break;
    pts = out;
  }
  return pts;
}

const area = (l: P2[]) => {
  let s = 0;
  for (let i = 0; i < l.length; i++) { const a = l[i]!, b = l[(i + 1) % l.length]!; s += a[0] * b[1] - b[0] * a[1]; }
  return s / 2;
};

function inside(pt: P2, l: P2[]) {
  let c = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    const a = l[i]!, b = l[j]!;
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/** Douglas-Peucker on an open polyline. */
function dp(pts: P2[], tol: number): P2[] {
  if (pts.length < 3) return pts.slice();
  const [a, b] = [pts[0]!, pts[pts.length - 1]!];
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  let best = -1, at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!;
    const d = len > 1e-12 ? Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len : Math.hypot(p[0] - a[0], p[1] - a[1]);
    if (d > best) { best = d; at = i; }
  }
  if (best <= tol) return [a, b];
  return [...dp(pts.slice(0, at + 1), tol).slice(0, -1), ...dp(pts.slice(at), tol)];
}

/** Bambu's generate_points: simplify, then keep convex (outer) or concave (hole) corners sharper than the threshold. */
function cornerPoints(loop: P2[], detection: number, maxAngleDeg: number, outer: boolean): P2[] {
  let pts = loop;
  if (detection > 0) {
    const closed = dp([...loop, loop[0]!], detection);
    if (closed.length > 4) closed.pop();
    pts = closed;
  }
  const cosT = Math.cos(((180 - maxAngleDeg) * Math.PI) / 180);
  const out: P2[] = [];
  let p1 = pts[pts.length - 1]!;
  let v1: P2 = [p1[0] - pts[pts.length - 2]![0], p1[1] - pts[pts.length - 2]![1]];
  for (const p2 of pts) {
    const v2: P2 = [p2[0] - p1[0], p2[1] - p1[1]];
    const cross = v1[0] * v2[1] - v1[1] * v2[0];
    const l1 = Math.hypot(...v1), l2 = Math.hypot(...v2);
    const dot = l1 > 0 && l2 > 0 ? (v1[0] * v2[0] + v1[1] * v2[1]) / (l1 * l2) : 1;
    if ((outer ? cross > 0 : cross < 0) && (cosT > 1e-12 ? dot < cosT : true)) out.push(p1);
    v1 = v2;
    p1 = p2;
  }
  return out;
}

/** Ear centres (world XY) Bambu's "Auto-generate points" would add. */
export function autoEarPoints(o: SceneObject, detection: number, maxAngle: number): P2[] {
  const loops = firstLayerLoops(o);
  const res: P2[] = [];
  for (const l of loops) {
    const depth = loops.filter((m) => m !== l && inside(l[0]!, m)).length;
    const outer = depth % 2 === 0;
    // contours counter-clockwise; holes reversed to counter-clockwise too (Bambu's polygons_reverse)
    const ccw = area(l) > 0 ? l : [...l].reverse();
    res.push(...cornerPoints(ccw, detection, maxAngle, outer));
  }
  return res;
}

/** World XY → object coordinates at the object's lowest point. */
export function toObjectPoint(o: SceneObject, x: number, y: number): Vec3 {
  const z = worldBox(o).min.z;
  const v = new Vector3(x, y, z).applyMatrix4(new Matrix4().copy(objectMatrix(o)).invert());
  return [v.x, v.y, v.z];
}

/** Ear centre on the plate (world XY at the object's lowest point). */
export function earWorld(o: SceneObject, p: Vec3): Vector3 {
  const v = new Vector3(...p).applyMatrix4(objectMatrix(o));
  v.z = worldBox(o).min.z;
  return v;
}

/** Adds ears, skipping ones that already exist at the same spot. */
export function withEars(o: SceneObject, worldXY: P2[], r: number): Array<{ p: Vec3; r: number }> {
  const ears = [...(o.slice?.ears ?? [])];
  for (const [x, y] of worldXY) {
    if (ears.some((e) => earWorld(o, e.p).distanceTo(new Vector3(x, y, worldBox(o).min.z)) < 0.01)) continue;
    ears.push({ p: toObjectPoint(o, x, y), r });
  }
  return ears;
}

/** Ears that do not touch the first layer (Bambu's find_single: "N invalid brim ears"). */
export function invalidEars(o: SceneObject): number[] {
  const ears = o.slice?.ears ?? [];
  if (!ears.length) return [];
  const loops = firstLayerLoops(o);
  const bad: number[] = [];
  ears.forEach((e, i) => {
    const c = earWorld(o, e.p);
    const pt: P2 = [c.x, c.y];
    const inSolid = loops.filter((l) => inside(pt, l)).length % 2 === 1;
    let d = Infinity;
    for (const l of loops) for (let k = 0; k < l.length; k++) {
      const a = l[k]!, b = l[(k + 1) % l.length]!;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      d = Math.min(d, Math.hypot(pt[0] - a[0] - t * dx, pt[1] - a[1] - t * dy));
    }
    if (!inSolid && d > e.r) bad.push(i);
  });
  return bad;
}

/** Closed disc (cylinder) triangles: centre (x, y), radius r, from z0 to z1. */
export function discPositions(x: number, y: number, r: number, z0: number, z1: number, seg = 32): number[] {
  const out: number[] = [];
  for (let i = 0; i < seg; i++) {
    const a0 = (2 * Math.PI * i) / seg, a1 = (2 * Math.PI * (i + 1)) / seg;
    const p0 = [x + r * Math.cos(a0), y + r * Math.sin(a0)], p1 = [x + r * Math.cos(a1), y + r * Math.sin(a1)];
    out.push(x, y, z1, p0[0]!, p0[1]!, z1, p1[0]!, p1[1]!, z1); // top (up)
    out.push(x, y, z0, p1[0]!, p1[1]!, z0, p0[0]!, p0[1]!, z0); // bottom (down)
    out.push(p0[0]!, p0[1]!, z0, p1[0]!, p1[1]!, z0, p1[0]!, p1[1]!, z1); // side (out)
    out.push(p0[0]!, p0[1]!, z0, p1[0]!, p1[1]!, z1, p0[0]!, p0[1]!, z1);
  }
  return out;
}

/** World triangles of all of an object's ears, one first layer thick, standing on its lowest point. */
export function earMesh(o: SceneObject, layer0: number): Float32Array | null {
  const ears = o.slice?.ears;
  if (!ears?.length) return null;
  const z0 = worldBox(o).min.z;
  const all: number[] = [];
  for (const e of ears) {
    const c = earWorld(o, e.p);
    all.push(...discPositions(c.x, c.y, e.r, z0, z0 + layer0));
  }
  return new Float32Array(all);
}
