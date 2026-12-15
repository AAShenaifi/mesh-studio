// Lay on Face, ported from Bambu Studio's GLGizmoFlatten (src/slic3r/GUI/Gizmos/GLGizmoFlatten.cpp,
// update_planes) and Selection::flattening_rotate (src/slic3r/GUI/Selection.cpp), master 2026-12-04.
//
// Which faces are offered ("Convex hull" mode, Bambu's default):
//  1. Take the convex hull of the object (all model parts).
//  2. Flood-fill neighbouring hull triangles whose normal matches the seed's within 0.001 per component.
//     Each group is one candidate plane.
//  3. Work in world size (the object's rotation, scale and mirror, without its position):
//     - a group of a single triangle with a side under 1 mm is dropped;
//     - the group is turned flat, its outline is the 2D convex hull of its points;
//     - outlines under 1 mm² of area, or with a corner sharper than 1°, are dropped.
//  4. Sorted by area, largest first. If any outline is under 5 mm², only the 30 largest are kept;
//     never more than 254.
//  5. Drawn shrunk 10 % towards its centre, corners rounded (10 passes), lifted 0.1 mm off the hull.
// Clicking one turns the object about its own origin so that plane's normal points straight down,
// then drops it onto the plate.
import { Euler, Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { objectMatrix } from '../scene/geometry';
import { droppedToGrid, useSceneStore } from '../store/useSceneStore';
import type { SceneObject, Vec3 } from '../scene/types';

export interface FlattenPlane {
  /** Unit normal in the object's local (mesh) coordinates. */
  normal: Vector3;
  /** Area of the plane's outline in world mm² (scale applied). */
  area: number;
  /** Rounded outline in local coordinates; a triangle fan from vertex 0 draws it. */
  outline: Vector3[];
}

export interface FlattenResult {
  planes: FlattenPlane[];
  /** Bambu's "All triangle areas are too small" case: no plane survived the filters. */
  tooSmall: boolean;
}

// Constants copied from GLGizmoFlatten::update_planes.
const EXPECTED_MINIMAL_AREA = 5; // mm²
const MINIMAL_AREA = 1; // mm²
const MINIMAL_SIDE = 1; // mm
const MINIMAL_ANGLE = 1; // degrees
const NORMAL_EPS = 0.001;
const SMALL_PLANE_LIMIT = 30;
const MAX_PLANES = 254;

/** Linear part (rotation, scale, mirror) of the object's transform: Bambu's instance get_matrix(dont_translate = true). */
function instanceLinear(o: Pick<SceneObject, 'rotation' | 'scale'>): Matrix4 {
  return objectMatrix({ position: [0, 0, 0], rotation: o.rotation, scale: o.scale });
}

/** Unique vertices of the (non-indexed) mesh, so the hull does not chew through every duplicate. */
function uniquePoints(o: SceneObject): Vector3[] {
  const p = o.geometry.getAttribute('position').array as ArrayLike<number>;
  const seen = new Set<string>();
  const out: Vector3[] = [];
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
    const k = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(new Vector3(x, y, z));
  }
  return out;
}

/** Andrew's monotone chain (drops collinear points, like Slic3r::Geometry::convex_hull). CCW, no repeat. */
function hull2d(pts: Vector3[]): Vector3[] {
  const s = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (s.length < 3) return s;
  const cross = (o: Vector3, a: Vector3, b: Vector3) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vector3[] = [];
  for (const p of s) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vector3[] = [];
  for (let i = s.length - 1; i >= 0; i--) {
    const p = s[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Bambu's corner rounding: k passes moving each vertex towards the average of its moving neighbours. */
function roundCorners(polygon: Vector3[]): Vector3[] {
  const k = 10;
  const aggressivity = 0.2;
  const N = polygon.length;
  const out: Vector3[] = Array.from({ length: 2 * k * N }, () => new Vector3());
  const nb: Array<[number, number]> = [];
  for (let j = 0; j < N; j++) {
    out[j * 2 * k] = polygon[j]!.clone();
    nb.push([j * 2 * k - k < 0 ? (N - 1) * 2 * k + k : j * 2 * k - k, j * 2 * k + k]);
  }
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < N; j++) {
      if (i === 0) {
        out[j * 2 * k + k] = out[j * 2 * k]!.clone().add(out[j === N - 1 ? 0 : (j + 1) * 2 * k]!).multiplyScalar(0.5);
      } else {
        const r = 0.2 + (0.3 / (k - 1)) * i;
        const [f, sc] = nb[j]!;
        out[f] = out[j * 2 * k]!.clone().multiplyScalar(r).addScaledVector(out[f - 1]!, 1 - r);
        out[sc] = out[j * 2 * k]!.clone().multiplyScalar(r).addScaledVector(out[sc + 1]!, 1 - r);
      }
    }
    for (let j = 0; j < N; j++) {
      const [f, sc] = nb[j]!;
      out[2 * k * j] = out[2 * k * j]!.clone().multiplyScalar(1 - aggressivity).addScaledVector(out[f]!.clone().add(out[sc]!), aggressivity * 0.5);
    }
    for (const n of nb) {
      n[0]++;
      n[1]--;
    }
  }
  return out;
}

const cache = new WeakMap<object, { key: string; result: FlattenResult }>();

/**
 * The faces Bambu Studio's Lay on Face offers for `o`. Cached per mesh and scale: like Bambu's
 * is_plane_update_necessary, rotating or moving the object does not change the planes, scaling or mirroring does.
 */
export function flattenPlanes(o: SceneObject): FlattenResult {
  const key = o.scale.join(',');
  const hit = cache.get(o.geometry);
  if (hit && hit.key === key) return hit.result;
  const result = computeFlattenPlanes(o);
  cache.set(o.geometry, { key, result });
  return result;
}

export function computeFlattenPlanes(o: Pick<SceneObject, 'geometry' | 'rotation' | 'scale'>): FlattenResult {
  const pts = uniquePoints(o as SceneObject);
  if (pts.length < 4) return { planes: [], tooSmall: true };
  const hull = new ConvexHull().setFromPoints(pts);
  const faces = hull.faces;
  const idx = new Map(faces.map((f, i) => [f, i]));
  const tri = faces.map((f) => {
    const e = f.edge;
    return [e.head().point, e.next.head().point, e.next.next.head().point] as [Vector3, Vector3, Vector3];
  });
  const normals = tri.map(([a, b, c]) => b.clone().sub(a).cross(c.clone().sub(a)).normalize());
  const neighbours = faces.map((f) => {
    const out: number[] = [];
    let e = f.edge;
    for (let j = 0; j < 3; j++) {
      const t = e.twin?.face;
      if (t && idx.has(t)) out.push(idx.get(t)!);
      e = e.next;
    }
    return out;
  });

  const inst = instanceLinear(o);
  const groups: Array<{ normal: Vector3; verts: Vector3[] }> = [];
  const visited = new Array<boolean>(faces.length).fill(false);
  for (let seed = 0; seed < faces.length; seed++) {
    if (visited[seed]) continue;
    visited[seed] = true;
    const n0 = normals[seed]!;
    const verts: Vector3[] = [];
    const queue = [seed];
    const queued = new Set([seed]);
    while (queue.length) {
      const f = queue.pop()!;
      const n = normals[f]!;
      if (Math.abs(n.x - n0.x) < NORMAL_EPS && Math.abs(n.y - n0.y) < NORMAL_EPS && Math.abs(n.z - n0.z) < NORMAL_EPS) {
        for (const v of tri[f]!) verts.push(v.clone().applyMatrix4(inst));
        visited[f] = true;
        for (const nb of neighbours[f]!) if (!visited[nb] && !queued.has(nb)) { queued.add(nb); queue.push(nb); }
      }
    }
    // A single small triangle: rejected straight away, as in Bambu.
    if (verts.length === 3 && (verts[0]!.distanceTo(verts[1]!) < MINIMAL_SIDE || verts[0]!.distanceTo(verts[2]!) < MINIMAL_SIDE || verts[1]!.distanceTo(verts[2]!) < MINIMAL_SIDE)) continue;
    groups.push({ normal: n0.clone(), verts });
  }

  // Normal from mesh to instance space: rotation with inverse scale (as Bambu builds it).
  const normalM = new Matrix3().getNormalMatrix(inst);
  const instInv = inst.clone().invert();
  const angleThreshold = Math.cos((MINIMAL_ANGLE * Math.PI) / 180);
  const planes: FlattenPlane[] = [];
  for (const g of groups) {
    const nT = g.normal.clone().applyMatrix3(normalM).normalize();
    const q = new Quaternion().setFromUnitVectors(nT, new Vector3(0, 0, 1));
    const m = new Matrix4().makeRotationFromQuaternion(q);
    let polygon = hull2d(g.verts.map((v) => v.clone().applyMatrix4(m)));
    if (polygon.length < 3) continue;
    let area = 0;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
      area += a.x * b.y - b.x * a.y;
    }
    area = 0.5 * Math.abs(area);
    if (area < MINIMAL_AREA) continue;
    let sharp = false;
    for (let i = 0; i < polygon.length; i++) {
      const prev = polygon[i === 0 ? polygon.length - 1 : i - 1]!, cur = polygon[i]!, next = polygon[(i + 1) % polygon.length]!;
      if (prev.clone().sub(cur).normalize().dot(next.clone().sub(cur).normalize()) > angleThreshold) { sharp = true; break; }
    }
    if (sharp) continue;
    // Shrink a little so the outline does not touch the edges, round the corners, lift 0.1 mm.
    const centroid = polygon.reduce((s, v) => s.add(v), new Vector3()).divideScalar(polygon.length);
    polygon = polygon.map((v) => v.clone().multiplyScalar(0.9).addScaledVector(centroid, 0.1));
    polygon = roundCorners(polygon);
    for (const v of polygon) v.z += 0.1;
    const back = instInv.clone().multiply(m.clone().invert());
    planes.push({ normal: g.normal.clone(), area, outline: polygon.map((v) => v.applyMatrix4(back)) });
  }
  if (!planes.length) return { planes, tooSmall: true };

  planes.sort((a, b) => b.area - a.area);
  if (planes.some((p) => p.area < EXPECTED_MINIMAL_AREA) && planes.length > SMALL_PLANE_LIMIT) planes.length = SMALL_PLANE_LIMIT;
  if (planes.length > MAX_PLANES) planes.length = MAX_PLANES;
  return { planes, tooSmall: false };
}

/** World-space direction of a local normal for object `o`. */
export function worldNormal(o: Pick<SceneObject, 'position' | 'rotation' | 'scale'>, local: Vector3): Vector3 {
  return local.clone().applyMatrix3(new Matrix3().getNormalMatrix(objectMatrix(o))).normalize();
}

/**
 * Selection::flattening_rotate + do_rotate: turn the object about its own origin (its position) so `worldN`
 * points straight down, then put it on the plate. X/Y position and scale (including mirroring) are kept:
 * the transform is T·R·S, so the new rotation is simply q·R.
 */
export function layOnWorldNormal(o: SceneObject, worldN: Vector3): SceneObject {
  const q = new Quaternion().setFromUnitVectors(worldN.clone().normalize(), new Vector3(0, 0, -1));
  const r = q.multiply(new Quaternion().setFromEuler(new Euler(o.rotation[0], o.rotation[1], o.rotation[2], 'XYZ')));
  const e = new Euler().setFromQuaternion(r, 'XYZ');
  return droppedToGrid({ ...o, rotation: [e.x, e.y, e.z] as Vec3 });
}

/** Applies Lay on Face to the scene (one undo step, labelled like Bambu's snapshot). */
export function layOnFace(o: SceneObject, worldN: Vector3) {
  const placed = layOnWorldNormal(o, worldN);
  useSceneStore.getState().updateObject('Lay on face', o.id, { position: placed.position, rotation: placed.rotation, scale: placed.scale });
}
