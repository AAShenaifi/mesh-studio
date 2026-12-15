// Orthographic projection of CAD bodies into 2D drawing views with hidden-line removal.
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Ray, Uint32BufferAttribute, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { BodyMesh, FaceInfo } from '../types';

export type ViewKind = 'front' | 'top' | 'right' | 'left' | 'back' | 'bottom' | 'iso';

/** Seg in view millimetres (x right, y up). */
export interface Seg2 {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  hidden: boolean;
}
export interface ViewResult {
  segs: Seg2[];
  /** Bounding box of visible + hidden lines (view mm). */
  min: [number, number];
  max: [number, number];
  /** Corner points that dimensions can snap to. */
  snaps: Array<[number, number]>;
  /** World point of each snap (the one nearest the viewer). */
  snaps3?: Array<[number, number, number] | null>;
  /** Cylinders seen end-on: circles (holes, bosses) with their centre. */
  circles: Array<{ x: number; y: number; r: number; hole: boolean }>;
  /** Cylinder axes seen from the side: centre lines. */
  axes: Array<{ x1: number; y1: number; x2: number; y2: number }>;
  /** Section views: closed outlines of the cut material (to hatch). */
  cut: Array<Array<[number, number]>>;
}

export interface ProjectOpts {
  /** Section: keep only material with dot(p, toward) ≤ clip (the part between the viewer and the plane is removed). */
  clip?: number;
}

/** Cylindrical face that is a hole (its normal points at the axis). */
export function faceIsHole(f: FaceInfo) {
  if (!f.axis) return false;
  const { point: p, dir: d } = f.axis;
  const v = [f.center[0] - p[0], f.center[1] - p[1], f.center[2] - p[2]];
  const t = v[0]! * d[0] + v[1]! * d[1] + v[2]! * d[2];
  const radial = [v[0]! - d[0] * t, v[1]! - d[1] * t, v[2]! - d[2] * t];
  return radial[0]! * f.normal[0] + radial[1]! * f.normal[1] + radial[2]! * f.normal[2] < 0;
}

/** Bounds of the bodies along a world direction (for section offsets). */
export function extentAlong(bodies: BodyMesh[], dir: Vector3): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const b of bodies) for (let i = 0; i < b.vertices.length; i += 3) {
    const d = b.vertices[i]! * dir.x + b.vertices[i + 1]! * dir.y + b.vertices[i + 2]! * dir.z;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return lo <= hi ? [lo, hi] : [0, 0];
}

/** Camera basis per view: `toward` points from the part at the viewer; u = right, v = up on paper. Z is up. */
export function viewBasis(kind: ViewKind): { toward: Vector3; u: Vector3; v: Vector3 } {
  switch (kind) {
    case 'front': return { toward: new Vector3(0, -1, 0), u: new Vector3(1, 0, 0), v: new Vector3(0, 0, 1) };
    case 'back': return { toward: new Vector3(0, 1, 0), u: new Vector3(-1, 0, 0), v: new Vector3(0, 0, 1) };
    case 'top': return { toward: new Vector3(0, 0, 1), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0) };
    case 'bottom': return { toward: new Vector3(0, 0, -1), u: new Vector3(1, 0, 0), v: new Vector3(0, -1, 0) };
    case 'right': return { toward: new Vector3(1, 0, 0), u: new Vector3(0, 1, 0), v: new Vector3(0, 0, 1) };
    case 'left': return { toward: new Vector3(-1, 0, 0), u: new Vector3(0, -1, 0), v: new Vector3(0, 0, 1) };
    case 'iso': {
      const t = new Vector3(1, -1, 1).normalize();
      const u = new Vector3(1, 1, 0).normalize();
      const v = t.clone().cross(u).normalize().negate();
      // keep +Z pointing up on the sheet
      if (v.z < 0) v.negate();
      return { toward: t, u, v };
    }
  }
}

interface Prepared {
  bvh: MeshBVH | null;
  faces: FaceInfo[];
  lo: [number, number, number];
  hi: [number, number, number];
  size: number;
  /** World segments: OCC edges (always drawn) + per-face triangle adjacency for silhouettes. */
  edges: Float32Array;
  tris: Array<{ pos: Float32Array; idx: Uint32Array; nrm: Float32Array; faceStart: number[]; faceEnd: number[] }>;
}

const cache = new WeakMap<BodyMesh[], Prepared>();

function prepare(bodies: BodyMesh[]): Prepared {
  const hit = cache.get(bodies);
  if (hit) return hit;
  let nv = 0, nt = 0;
  for (const b of bodies) { nv += b.vertices.length; nt += b.triangles.length; }
  const pos = new Float32Array(nv), idx = new Uint32Array(nt);
  const edgeList: number[] = [];
  const pk = (a: Float32Array, i: number) => `${Math.round(a[i]! * 1e3)},${Math.round(a[i + 1]! * 1e3)},${Math.round(a[i + 2]! * 1e3)}`;
  for (const b of bodies) {
    // which faces touch each tessellation edge: an OCC edge with the same face on both sides is a seam
    const faces = new Map<string, Set<number>>();
    for (const g of b.faceGroups) {
      for (let k = g.start; k < g.start + g.count; k += 3) {
        for (let e = 0; e < 3; e++) {
          const ka = pk(b.vertices, b.triangles[k + e]! * 3), kb = pk(b.vertices, b.triangles[k + ((e + 1) % 3)]! * 3);
          const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          let set = faces.get(key);
          if (!set) faces.set(key, (set = new Set()));
          set.add(g.faceId);
        }
      }
    }
    for (let i = 0; i + 5 < b.lines.length; i += 6) {
      const ka = pk(b.lines, i), kb = pk(b.lines, i + 3);
      const set = faces.get(ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`);
      if (set && set.size === 1) continue;
      for (let c = 0; c < 6; c++) edgeList.push(b.lines[i + c]!);
    }
  }
  const edges = new Float32Array(edgeList);
  let ov = 0, ot = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies) {
    const base = ov / 3;
    pos.set(b.vertices, ov);
    for (let i = 0; i < b.triangles.length; i++) idx[ot + i] = b.triangles[i]! + base;
    ov += b.vertices.length; ot += b.triangles.length;
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, b.bbox[0][k]!); hi[k] = Math.max(hi[k]!, b.bbox[1][k]!); }
  }
  let bvh: MeshBVH | null = null;
  if (nt) {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setIndex(new Uint32BufferAttribute(idx, 1));
    bvh = new MeshBVH(g);
  }
  const size = nt ? Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) : 1;
  const tris = bodies.map((b) => ({
    pos: b.vertices,
    idx: b.triangles,
    nrm: b.normals,
    faceStart: b.faceGroups.map((g) => g.start),
    faceEnd: b.faceGroups.map((g) => g.start + g.count),
  }));
  const p: Prepared = { bvh, size, edges, tris, faces: bodies.flatMap((b) => b.faces), lo: lo as [number, number, number], hi: hi as [number, number, number] };
  cache.set(bodies, p);
  return p;
}

/**
 * Silhouettes of smooth faces (cylinders, spheres, cones...): the curve where the true surface normal is
 * perpendicular to the view, found by interpolating n·view across each triangle from its vertex normals.
 */
const vkey = (pos: Float32Array, i: number) => `${Math.round(pos[i * 3]! * 1e4)},${Math.round(pos[i * 3 + 1]! * 1e4)},${Math.round(pos[i * 3 + 2]! * 1e4)}`;

function silhouettes(p: Prepared, toward: Vector3): number[] {
  const out: number[] = [];
  const tx = toward.x, ty = toward.y, tz = toward.z;
  const ZERO = 1e-6;
  // edges lying exactly on the silhouette (both ends side-on): emit when the faces on either side face opposite ways
  const onEdge = new Map<string, { pts: number[]; signs: Set<number> }>();
  for (const t of p.tris) {
    const f = (i: number) => {
      const v = t.nrm[i * 3]! * tx + t.nrm[i * 3 + 1]! * ty + t.nrm[i * 3 + 2]! * tz;
      return Math.abs(v) < ZERO ? 0 : v;
    };
    for (let g = 0; g < t.faceStart.length; g++) {
      for (let k = t.faceStart[g]!; k < t.faceEnd[g]!; k += 3) {
        const ids = [t.idx[k]!, t.idx[k + 1]!, t.idx[k + 2]!];
        const vals = ids.map(f);
        const zeros = [0, 1, 2].filter((e) => vals[e] === 0);
        if (zeros.length === 3) continue;
        if (zeros.length === 2) {
          const other = [0, 1, 2].find((e) => vals[e] !== 0)!;
          const [i, j] = [ids[zeros[0]!]!, ids[zeros[1]!]!];
          const ka = vkey(t.pos, i), kb = vkey(t.pos, j);
          const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          let e = onEdge.get(key);
          if (!e) onEdge.set(key, (e = { pts: [t.pos[i * 3]!, t.pos[i * 3 + 1]!, t.pos[i * 3 + 2]!, t.pos[j * 3]!, t.pos[j * 3 + 1]!, t.pos[j * 3 + 2]!], signs: new Set() }));
          e.signs.add(Math.sign(vals[other]!));
          continue;
        }
        const pts: number[] = [];
        for (const z of zeros) for (let c = 0; c < 3; c++) pts.push(t.pos[ids[z]! * 3 + c]!);
        for (let e = 0; e < 3; e++) {
          const i = ids[e]!, j = ids[(e + 1) % 3]!, a = vals[e]!, b = vals[(e + 1) % 3]!;
          if (a === 0 || b === 0 || (a > 0) === (b > 0)) continue;
          // a jump from facing to facing-away across one small edge is a seam with flipped normals, not a silhouette
          if (Math.abs(a - b) > 1.2) continue;
          const u = a / (a - b);
          for (let c = 0; c < 3; c++) pts.push(t.pos[i * 3 + c]! + (t.pos[j * 3 + c]! - t.pos[i * 3 + c]!) * u);
        }
        if (pts.length === 6) out.push(...pts);
      }
    }
  }
  for (const e of onEdge.values()) if (e.signs.size === 2) out.push(...e.pts);
  return out;
}

/** Projects the bodies for one view. Hidden parts of lines come back with `hidden: true`. */
export function projectView(bodies: BodyMesh[], kind: ViewKind, opts: ProjectOpts = {}): ViewResult {
  const p = prepare(bodies);
  const { toward, u, v } = viewBasis(kind);
  const clip = opts.clip;
  const sil = silhouettes(p, toward);
  const world = [...p.edges, ...sil];
  const segs: Seg2[] = [];
  const snaps: Array<[number, number]> = [];
  const eps = p.size * 2e-4 + 1e-4;
  const ray = new Ray();
  const A = new Vector3(), B = new Vector3(), M = new Vector3();
  const td = (q: Vector3) => q.dot(toward);
  const visible = (pt: Vector3) => {
    if (!p.bvh) return true;
    ray.origin.copy(pt).addScaledVector(toward, eps * 4);
    ray.direction.copy(toward);
    if (clip === undefined) {
      const h = p.bvh.raycastFirst(ray, DoubleSide);
      return !h || h.distance < eps;
    }
    // section: material in front of the plane is gone
    const hits = p.bvh.raycast(ray, DoubleSide);
    return !hits.some((h) => h.distance >= eps && h.point.dot(toward) <= clip + 1e-9);
  };
  const step = p.size / 160;
  const lo: [number, number] = [Infinity, Infinity], hi: [number, number] = [-Infinity, -Infinity];
  const grow = (x: number, y: number) => { lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], y); hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], y); };
  const add = (x1: number, y1: number, x2: number, y2: number, hidden: boolean) => {
    const last = segs[segs.length - 1];
    if (last && last.hidden === hidden && Math.abs(last.x2 - x1) < 1e-9 && Math.abs(last.y2 - y1) < 1e-9) {
      const d1x = last.x2 - last.x1, d1y = last.y2 - last.y1, d2x = x2 - x1, d2y = y2 - y1;
      if (Math.abs(d1x * d2y - d1y * d2x) < 1e-9 * (Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y) + 1e-12)) {
        last.x2 = x2; last.y2 = y2;
        return;
      }
    }
    segs.push({ x1, y1, x2, y2, hidden });
  };
  const pt3 = new Map<string, [number, number, number, number]>();
  const k2 = (x: number, y: number) => `${Math.round(x * 100)},${Math.round(y * 100)}`;
  const note3 = (q: Vector3) => {
    const k = k2(q.dot(u), q.dot(v)), d = q.dot(toward), o = pt3.get(k);
    if (!o || d > o[3]) pt3.set(k, [q.x, q.y, q.z, d]);
  };
  for (let i = 0; i + 5 < world.length + 1; i += 6) {
    A.set(world[i]!, world[i + 1]!, world[i + 2]!);
    B.set(world[i + 3]!, world[i + 4]!, world[i + 5]!);
    if (clip === undefined) { note3(A); note3(B); }
    if (clip !== undefined) {
      // keep the part of the edge behind the cutting plane
      const da = td(A) - clip, db = td(B) - clip;
      if (da > 1e-9 && db > 1e-9) continue;
      if (da > 1e-9) A.lerp(B, da / (da - db));
      else if (db > 1e-9) B.lerpVectors(A, B, da / (da - db));
    }
    const ax = A.dot(u), ay = A.dot(v), bx = B.dot(u), by = B.dot(v);
    if (Math.hypot(bx - ax, by - ay) < 1e-7) continue; // edge seen end-on
    grow(ax, ay); grow(bx, by);
    const n = Math.max(1, Math.min(48, Math.ceil(A.distanceTo(B) / step)));
    let start = 0;
    let prevHidden: boolean | null = null;
    for (let k = 0; k < n; k++) {
      M.lerpVectors(A, B, (k + 0.5) / n);
      const hid = !visible(M);
      if (prevHidden === null) prevHidden = hid;
      if (hid !== prevHidden) {
        add(ax + (bx - ax) * (start / n), ay + (by - ay) * (start / n), ax + (bx - ax) * (k / n), ay + (by - ay) * (k / n), prevHidden);
        start = k;
        prevHidden = hid;
      }
    }
    add(ax + (bx - ax) * (start / n), ay + (by - ay) * (start / n), bx, by, prevHidden ?? false);
  }

  // section: where the plane cuts the solid (closed loops, hatched by the layout)
  const cut: Array<Array<[number, number]>> = [];
  if (clip !== undefined) {
    const pieces: Array<[[number, number], [number, number]]> = [];
    const P = new Vector3(), Q = new Vector3(), R = new Vector3();
    for (const t of p.tris) {
      for (let k = 0; k + 2 < t.idx.length; k += 3) {
        P.fromArray(t.pos, t.idx[k]! * 3); Q.fromArray(t.pos, t.idx[k + 1]! * 3); R.fromArray(t.pos, t.idx[k + 2]! * 3);
        const d = [td(P) - clip, td(Q) - clip, td(R) - clip];
        const vs = [P, Q, R];
        const pts: Array<[number, number]> = [];
        for (let e = 0; e < 3; e++) {
          const da = d[e]!, db = d[(e + 1) % 3]!;
          if ((da > 0) === (db > 0)) continue;
          const w = vs[e]!.clone().lerp(vs[(e + 1) % 3]!, da / (da - db));
          pts.push([w.dot(u), w.dot(v)]);
        }
        if (pts.length === 2) pieces.push([pts[0]!, pts[1]!]);
      }
    }
    // chain pieces into loops
    const key = (q: [number, number]) => `${Math.round(q[0] * 1e4)},${Math.round(q[1] * 1e4)}`;
    const ends = new Map<string, number[]>();
    pieces.forEach((pc, i) => { for (const q of pc) { const k = key(q); const l = ends.get(k); if (l) l.push(i); else ends.set(k, [i]); } });
    const used = new Set<number>();
    for (let i = 0; i < pieces.length; i++) {
      if (used.has(i)) continue;
      used.add(i);
      const loop: Array<[number, number]> = [pieces[i]![0], pieces[i]![1]];
      for (let guard = 0; guard < pieces.length; guard++) {
        const tail = loop[loop.length - 1]!;
        const next = (ends.get(key(tail)) ?? []).find((j) => !used.has(j));
        if (next === undefined) break;
        used.add(next);
        const pc = pieces[next]!;
        loop.push(key(pc[0]) === key(tail) ? pc[1] : pc[0]);
      }
      if (loop.length >= 4) {
        cut.push(loop);
        for (const q of loop) grow(q[0], q[1]);
      }
    }
  }

  // hidden lines lying under visible ones add nothing
  const tol = p.size * 1e-4 + 1e-6;
  const vis = segs.filter((g) => !g.hidden);
  const onVisible = (x: number, y: number) =>
    vis.some((g) => {
      const dx = g.x2 - g.x1, dy = g.y2 - g.y1, l2 = dx * dx + dy * dy;
      if (l2 < 1e-12) return false;
      const t = ((x - g.x1) * dx + (y - g.y1) * dy) / l2;
      if (t < -1e-6 || t > 1 + 1e-6) return false;
      return Math.hypot(g.x1 + dx * t - x, g.y1 + dy * t - y) < tol;
    });
  for (let i = segs.length - 1; i >= 0; i--) {
    const g = segs[i]!;
    if (!g.hidden) continue;
    if (Math.hypot(g.x2 - g.x1, g.y2 - g.y1) < tol) { segs.splice(i, 1); continue; }
    if (onVisible(g.x1, g.y1) && onVisible(g.x2, g.y2) && onVisible((g.x1 + g.x2) / 2, (g.y1 + g.y2) / 2)) segs.splice(i, 1);
  }

  // circles (axis along the view) and centre lines (axis across the view)
  const circles: ViewResult['circles'] = [];
  const axes: ViewResult['axes'] = [];
  if (kind !== 'iso') {
    for (const f of p.faces) {
      if (!f.axis) continue;
      const d = new Vector3(...f.axis.dir).normalize();
      const o = new Vector3(...f.axis.point);
      const c = Math.abs(d.dot(toward));
      if (c > 0.999) {
        if (clip !== undefined) {
          const e0 = o.clone().addScaledVector(d, f.axis.v0), e1 = o.clone().addScaledVector(d, f.axis.v1);
          if (Math.min(td(e0), td(e1)) > clip) continue;
        }
        const x = o.dot(u), y = o.dot(v), r = f.axis.radius;
        if (!circles.some((q) => Math.hypot(q.x - x, q.y - y) < 1e-3 && Math.abs(q.r - r) < 1e-3)) circles.push({ x, y, r, hole: faceIsHole(f) });
      } else if (c < 0.001) {
        const e0 = o.clone().addScaledVector(d, f.axis.v0), e1 = o.clone().addScaledVector(d, f.axis.v1);
        if (clip !== undefined) {
          const da = td(e0) - clip, db = td(e1) - clip;
          if (da > 0 && db > 0) continue;
        }
        const ax = { x1: e0.dot(u), y1: e0.dot(v), x2: e1.dot(u), y2: e1.dot(v) };
        const same = axes.find((q) => Math.abs((q.x2 - q.x1) * (ax.y1 - q.y1) - (q.y2 - q.y1) * (ax.x1 - q.x1)) < 1e-3 * (Math.hypot(q.x2 - q.x1, q.y2 - q.y1) + 1));
        if (same) {
          // same axis line: merge extents
          const dx = same.x2 - same.x1, dy = same.y2 - same.y1, l2 = dx * dx + dy * dy || 1;
          const ts = [0, 1, ((ax.x1 - same.x1) * dx + (ax.y1 - same.y1) * dy) / l2, ((ax.x2 - same.x1) * dx + (ax.y2 - same.y1) * dy) / l2];
          const t0 = Math.min(...ts), t1 = Math.max(...ts);
          const x0 = same.x1, y0 = same.y1;
          same.x1 = x0 + dx * t0; same.y1 = y0 + dy * t0; same.x2 = x0 + dx * t1; same.y2 = y0 + dy * t1;
        } else axes.push(ax);
      }
    }
  }

  // snap points: ends of visible lines and circle centres (dedup on a fine grid)
  const seen = new Set<string>();
  const snap = (x: number, y: number) => {
    const k = `${Math.round(x * 100)},${Math.round(y * 100)}`;
    if (seen.has(k)) return;
    seen.add(k);
    snaps.push([x, y]);
  };
  for (const g of segs) if (!g.hidden) { snap(g.x1, g.y1); snap(g.x2, g.y2); }
  for (const c of circles) snap(c.x, c.y);
  const snaps3 = snaps.map(([x, y]) => { const q = pt3.get(k2(x, y)); return q ? ([q[0], q[1], q[2]] as [number, number, number]) : null; });
  if (!segs.length && !cut.length) return { segs, min: [0, 0], max: [0, 0], snaps, snaps3, circles, axes, cut };
  return { segs, min: lo, max: hi, snaps, snaps3, circles, axes, cut };
}

/** Which world points are visible (not hidden by the bodies) in a view. */
export function visibleIn(bodies: BodyMesh[], kind: ViewKind, pts: Array<[number, number, number]>): boolean[] {
  const p = prepare(bodies);
  const { toward } = viewBasis(kind);
  const eps = p.size * 2e-4 + 1e-4;
  const ray = new Ray();
  return pts.map((q) => {
    if (!p.bvh) return true;
    ray.origin.set(q[0], q[1], q[2]).addScaledVector(toward, eps * 4);
    ray.direction.copy(toward);
    const h = p.bvh.raycastFirst(ray, DoubleSide);
    return !h || h.distance < eps;
  });
}
