// Clicking and box-selecting objects and mesh elements in the Studio viewport.
import { Matrix4, Raycaster, Vector3, type Mesh } from 'three';
import { ek, faceCenter, nFaces, nVerts, topo, type Poly } from './mesh/poly';
import { emptySel, fullSel, type Sel, type SelectMode } from './mesh/select';
import { activeObject, objectMatrix, useStudio } from './store';
import { rayAt, toScreen, view } from './viewCtx';
import type { V3 } from './mesh/poly';

/** Topmost visible object under the pointer. */
export function pickObject(x: number, y: number): { id: string; point: Vector3; normal: Vector3 | null } | null {
  const rc = rayAt(x, y);
  let best: { id: string; point: Vector3; normal: Vector3 | null; d: number } | null = null;
  for (const [id, m] of view.meshes) {
    if (!m.visible || id.startsWith('cage:')) continue;
    const hits = rc.intersectObject(m, false);
    const h = hits[0];
    if (h && (!best || h.distance < best.d)) best = { id: id.startsWith('inst:') ? id.split(':')[1]! : id, point: h.point.clone(), normal: h.face ? h.face.normal.clone().transformDirection(m.matrixWorld) : null, d: h.distance };
  }
  return best;
}

/** Point under the pointer on any object, or on the ground plane (z = 0). */
export function pointUnder(x: number, y: number): V3 {
  const hit = pickObject(x, y);
  if (hit) return [hit.point.x, hit.point.y, hit.point.z];
  const r = rayAt(x, y).ray;
  const t = Math.abs(r.direction.z) > 1e-6 ? -r.origin.z / r.direction.z : -1;
  if (t > 0) { const p = r.origin.clone().addScaledVector(r.direction, t); return [p.x, p.y, 0]; }
  const p = r.origin.clone().addScaledVector(r.direction, 100);
  return [p.x, p.y, p.z];
}

function cageMesh(): Mesh | null {
  const a = useStudio.getState().active;
  return a ? view.meshes.get(`cage:${a}`) ?? null : null;
}

/** True when nothing (of the active cage) is in front of the world point. */
function visible(p: Vector3, rc: Raycaster, cage: Mesh | null): boolean {
  if (!cage || !view.camera) return true;
  const eye = new Vector3();
  view.camera.getWorldPosition(eye);
  const dir = p.clone().sub(eye);
  const d = dir.length();
  rc.set(eye, dir.normalize());
  rc.far = d;
  const hits = rc.intersectObject(cage, false);
  const h = hits[0];
  return !h || h.distance >= d - Math.max(d * 2e-3, 1e-3);
}

function projected(m: Poly, M: Matrix4): { sx: Float32Array; sy: Float32Array; world: Float32Array; front: Uint8Array } {
  const n = nVerts(m);
  const sx = new Float32Array(n), sy = new Float32Array(n), world = new Float32Array(n * 3), front = new Uint8Array(n);
  const p = new Vector3();
  for (let i = 0; i < n; i++) {
    p.set(m.v[i * 3]!, m.v[i * 3 + 1]!, m.v[i * 3 + 2]!).applyMatrix4(M);
    world[i * 3] = p.x; world[i * 3 + 1] = p.y; world[i * 3 + 2] = p.z;
    const s = toScreen(p);
    sx[i] = s.x; sy[i] = s.y; front[i] = s.z < 1 && s.z > -1 ? 1 : 0;
  }
  return { sx, sy, world, front };
}

const segDist = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
  const dx = bx - ax, dy = by - ay;
  const l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

/** Nearest edge of the active mesh in screen space (edge key), for picking and loop cut. */
export function edgeUnder(x: number, y: number, maxPx = 14): number | null {
  const o = activeObject();
  if (!o) return null;
  const P = projected(o.mesh, objectMatrix(o));
  const t = topo(o.mesh);
  const xray = useStudio.getState().xray;
  const rc = new Raycaster();
  const cage = cageMesh();
  let best = -1, bd = maxPx;
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    if (!P.front[a] || !P.front[b]) continue;
    const d = segDist(x, y, P.sx[a]!, P.sy[a]!, P.sx[b]!, P.sy[b]!);
    if (d < bd) {
      if (!xray) {
        const mid = new Vector3((P.world[a * 3]! + P.world[b * 3]!) / 2, (P.world[a * 3 + 1]! + P.world[b * 3 + 1]!) / 2, (P.world[a * 3 + 2]! + P.world[b * 3 + 2]!) / 2);
        if (!visible(mid, rc, cage)) continue;
      }
      bd = d; best = e;
    }
  }
  return best < 0 ? null : ek(t.edges[best * 2]!, t.edges[best * 2 + 1]!);
}

/** The element under the pointer in the current select mode. */
export function pickElement(x: number, y: number, mode: SelectMode): { kind: SelectMode; id: number } | null {
  const o = activeObject();
  if (!o) return null;
  const xray = useStudio.getState().xray;
  if (mode === 'vert') {
    const P = projected(o.mesh, objectMatrix(o));
    const rc = new Raycaster();
    const cage = cageMesh();
    const order: Array<[number, number]> = [];
    for (let i = 0; i < P.sx.length; i++) {
      if (!P.front[i]) continue;
      const d = Math.hypot(P.sx[i]! - x, P.sy[i]! - y);
      if (d < 14) order.push([d, i]);
    }
    order.sort((a, b) => a[0] - b[0]);
    for (const [, i] of order) {
      if (xray || visible(new Vector3(P.world[i * 3]!, P.world[i * 3 + 1]!, P.world[i * 3 + 2]!), rc, cage)) return { kind: 'vert', id: i };
    }
    return null;
  }
  if (mode === 'edge') {
    const k = edgeUnder(x, y);
    return k === null ? null : { kind: 'edge', id: k };
  }
  const cage = cageMesh();
  if (!cage) return null;
  const hits = rayAt(x, y).intersectObject(cage, false);
  const h = hits[0];
  const tf = view.triFace.get(`cage:${o.id}`);
  if (!h || h.faceIndex == null || !tf) return null;
  return { kind: 'face', id: tf[h.faceIndex]! };
}

/** Adds / removes / replaces the selection with the elements inside a screen rectangle. */
export function boxSelectElements(rect: { x0: number; y0: number; x1: number; y1: number }, mode: SelectMode, how: 'set' | 'add' | 'sub'): Sel {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!o) return emptySel();
  const xmin = Math.min(rect.x0, rect.x1), xmax = Math.max(rect.x0, rect.x1), ymin = Math.min(rect.y0, rect.y1), ymax = Math.max(rect.y0, rect.y1);
  const P = projected(o.mesh, objectMatrix(o));
  const rc = new Raycaster();
  const cage = cageMesh();
  const inside = new Uint8Array(P.sx.length);
  let checks = 0;
  for (let i = 0; i < P.sx.length; i++) {
    if (!P.front[i] || P.sx[i]! < xmin || P.sx[i]! > xmax || P.sy[i]! < ymin || P.sy[i]! > ymax) continue;
    if (!s.xray && checks++ < 60000 && !visible(new Vector3(P.world[i * 3]!, P.world[i * 3 + 1]!, P.world[i * 3 + 2]!), rc, cage)) continue;
    inside[i] = 1;
  }
  const picked = emptySel();
  if (mode === 'vert') inside.forEach((x, i) => x && picked.v.add(i));
  else if (mode === 'edge') {
    const t = topo(o.mesh);
    for (let e = 0; e < t.edges.length / 2; e++) {
      const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
      if (inside[a] && inside[b]) picked.e.add(ek(a, b));
    }
  } else {
    const M = objectMatrix(o);
    for (let f = 0; f < nFaces(o.mesh); f++) {
      const c = new Vector3(...faceCenter(o.mesh, f)).applyMatrix4(M);
      const sc = toScreen(c);
      if (sc.x < xmin || sc.x > xmax || sc.y < ymin || sc.y > ymax || sc.z > 1) continue;
      if (!s.xray && !visible(c, rc, cage)) continue;
      picked.f.add(f);
    }
  }
  const base = how === 'set' ? emptySel() : s.sel;
  const key = mode === 'vert' ? 'v' : mode === 'edge' ? 'e' : 'f';
  const set = new Set<number>(base[key]);
  for (const x of picked[key]) how === 'sub' ? set.delete(x) : set.add(x);
  return fullSel(o.mesh, { ...emptySel(), [key]: set }, mode);
}

/** Objects whose origin falls inside the rectangle (object mode box select). */
export function boxSelectObjects(rect: { x0: number; y0: number; x1: number; y1: number }): string[] {
  const s = useStudio.getState();
  const xmin = Math.min(rect.x0, rect.x1), xmax = Math.max(rect.x0, rect.x1), ymin = Math.min(rect.y0, rect.y1), ymax = Math.max(rect.y0, rect.y1);
  const out: string[] = [];
  for (const o of s.doc.objects) {
    if (!o.visible) continue;
    const mesh = view.meshes.get(o.id);
    // inside when its bounding-box centre or any of 9 sample points is in the box
    let hit = false;
    const pts: Vector3[] = [new Vector3(...o.position)];
    if (mesh?.geometry.boundingBox) {
      const b = mesh.geometry.boundingBox;
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) pts.push(new Vector3(x, y, z).applyMatrix4(objectMatrix(o)));
    }
    let n = 0;
    for (const p of pts) { const sc = toScreen(p); if (sc.x >= xmin && sc.x <= xmax && sc.y >= ymin && sc.y <= ymax && sc.z < 1) n++; }
    // all corners inside, or the centre inside a small object
    hit = n === pts.length || (pts.length === 1 && n === 1) || (n >= 1 && (() => { const sc = toScreen(pts[0]!); return sc.x >= xmin && sc.x <= xmax && sc.y >= ymin && sc.y <= ymax; })());
    if (hit) out.push(o.id);
  }
  return out;
}
