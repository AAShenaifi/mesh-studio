// Collision objects for cloth, soft bodies, particles, hair and fluids (Blender's Collision physics):
// analytic spheres and planes, or the exact mesh through a BVH nearest-point query.
import { BufferGeometry, Float32BufferAttribute, Matrix3, Matrix4, Ray, Uint32BufferAttribute, Vector3, DoubleSide } from 'three';
import { MeshBVH, type HitPointInfo } from 'three-mesh-bvh';
import { bounds, triangulate, type Poly } from '../mesh/poly';
import { evaluate, MODIFIERS } from '../mesh/modifiers';
import { isMesh, objectMatrix } from '../store';
import type { StudioDoc, StudioObject } from '../types';
import type { CollisionSettings } from './types';
import { DEFAULT_COLLISION } from './types';

const bvhs = new WeakMap<Poly, { bvh: MeshBVH; geo: BufferGeometry }>();

/** Object's mesh after its instant modifiers (local space). */
export function syncMesh(o: StudioObject): Poly {
  const mods = o.modifiers.filter((m) => m.show && !MODIFIERS[m.type].async && m.type !== 'armature' && m.type !== 'boolean');
  if (!mods.length) return o.mesh;
  try {
    return evaluate(o.mesh, mods) as Poly;
  } catch {
    return o.mesh;
  }
}

export function bvhOf(m: Poly): { bvh: MeshBVH; geo: BufferGeometry } {
  let b = bvhs.get(m);
  if (!b) {
    const { tris } = triangulate(m);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(m.v, 3));
    geo.setIndex(new Uint32BufferAttribute(tris, 1));
    b = { bvh: new MeshBVH(geo), geo };
    bvhs.set(m, b);
  }
  return b;
}

/** Inside test by ray parity (closed meshes). */
export function insideMesh(bvh: MeshBVH, p: Vector3): boolean {
  const ray = new Ray(p.clone(), new Vector3(0.5773, 0.5774, 0.5772).normalize());
  return bvh.raycast(ray, DoubleSide).length % 2 === 1;
}

export interface Collider {
  id: string;
  s: CollisionSettings;
  kind: 'mesh' | 'sphere' | 'plane';
  /** Updates the world placement (animated colliders). */
  place(m: Matrix4): void;
  /**
   * Pushes the point at p[o..o+2] out of the collider (keeping `thickness + extra` away). Returns true on
   * contact and writes the contact normal to n.
   */
  project(p: Float64Array | Float32Array, o: number, n: Float64Array, extra: number, reach: number): boolean;
}

export function makeCollider(o: StudioObject, settings?: CollisionSettings): Collider | null {
  if (!isMesh(o)) return null;
  const s = { ...DEFAULT_COLLISION, ...(settings ?? o.physics?.collision) };
  const mesh = syncMesh(o);
  if (!mesh.v.length) return null;
  const b = bounds(mesh.v);
  const M = new Matrix4();
  const inv = new Matrix4();
  const nm = new Matrix3();
  const tmp = new Vector3();
  const cw = new Vector3();
  const nl = new Vector3();
  let minScale = 1;
  // sphere: centre and radius in world space
  const centerL = new Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
  const halfL = [(b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2];
  const center = new Vector3();
  let radius = 1;
  const origin = new Vector3();
  const axis = new Vector3();
  let bvh: MeshBVH | null = null;
  let pos: ArrayLike<number> | null = null;
  let index: ArrayLike<number> | null = null;
  if (s.shape === 'mesh') {
    const r = bvhOf(mesh);
    bvh = r.bvh;
    pos = r.geo.getAttribute('position').array;
    index = r.geo.getIndex()!.array;
  }
  const hit: HitPointInfo = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const c: Collider = {
    id: o.id,
    s,
    kind: s.shape,
    place(m) {
      M.copy(m);
      inv.copy(m).invert();
      nm.getNormalMatrix(m);
      const sx = new Vector3().setFromMatrixColumn(m, 0).length(), sy = new Vector3().setFromMatrixColumn(m, 1).length(), sz = new Vector3().setFromMatrixColumn(m, 2).length();
      minScale = Math.max(1e-6, Math.min(sx, sy, sz));
      center.copy(centerL).applyMatrix4(m);
      radius = ((halfL[0]! * sx + halfL[1]! * sy + halfL[2]! * sz) / 3) || 1;
      origin.setFromMatrixPosition(m);
      axis.set(0, 0, 1).transformDirection(m);
    },
    project(p, o, n, extra, reach) {
      const th = s.thickness + extra;
      const px = p[o]!, py = p[o + 1]!, pz = p[o + 2]!;
      if (s.shape === 'sphere') {
        const dx = px - center.x, dy = py - center.y, dz = pz - center.z;
        const d = Math.hypot(dx, dy, dz);
        const R = radius + th;
        if (d >= R) return false;
        const l = d || 1;
        n[0] = d ? dx / l : 0; n[1] = d ? dy / l : 0; n[2] = d ? dz / l : 1;
        p[o] = center.x + n[0]! * R; p[o + 1] = center.y + n[1]! * R; p[o + 2] = center.z + n[2]! * R;
        return true;
      }
      if (s.shape === 'plane') {
        const d = (px - origin.x) * axis.x + (py - origin.y) * axis.y + (pz - origin.z) * axis.z;
        if (d >= th) return false;
        n[0] = axis.x; n[1] = axis.y; n[2] = axis.z;
        const k = th - d;
        p[o] = px + axis.x * k; p[o + 1] = py + axis.y * k; p[o + 2] = pz + axis.z * k;
        return true;
      }
      tmp.set(px, py, pz).applyMatrix4(inv);
      const r = bvh!.closestPointToPoint(tmp, hit, 0, (th + reach) / minScale);
      if (!r) return false;
      const f = r.faceIndex;
      const a = index![f * 3]! * 3, bb = index![f * 3 + 1]! * 3, cc = index![f * 3 + 2]! * 3;
      const e1x = pos![bb]! - pos![a]!, e1y = pos![bb + 1]! - pos![a + 1]!, e1z = pos![bb + 2]! - pos![a + 2]!;
      const e2x = pos![cc]! - pos![a]!, e2y = pos![cc + 1]! - pos![a + 1]!, e2z = pos![cc + 2]! - pos![a + 2]!;
      nl.set(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x).applyMatrix3(nm).normalize();
      cw.copy(r.point).applyMatrix4(M);
      const d = (px - cw.x) * nl.x + (py - cw.y) * nl.y + (pz - cw.z) * nl.z;
      if (d >= th) return false;
      // points behind the surface but outside the reach band are left alone (thin walls)
      if (d < -(th + reach)) return false;
      n[0] = nl.x; n[1] = nl.y; n[2] = nl.z;
      p[o] = cw.x + nl.x * th; p[o + 1] = cw.y + nl.y * th; p[o + 2] = cw.z + nl.z * th;
      return true;
    },
  };
  c.place(objectMatrix(o));
  return c;
}

/** Collision objects of a document (excluding one object, e.g. the cloth itself). */
export function collectColliders(doc: StudioDoc, exclude?: string): Collider[] {
  const out: Collider[] = [];
  for (const o of doc.objects) {
    if (o.id === exclude || !o.physics?.collision || !o.visible) continue;
    const c = makeCollider(o);
    if (c) out.push(c);
  }
  return out;
}

/** Re-places colliders for a (possibly animated) document state. */
export function placeColliders(colliders: Collider[], doc: StudioDoc) {
  for (const c of colliders) {
    const o = doc.objects.find((x) => x.id === c.id);
    if (o) c.place(objectMatrix(o));
  }
}
