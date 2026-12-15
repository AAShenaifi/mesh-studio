// Geometry for particles, hair and fluids in final renders / exports (meshes, so the path tracer sees
// them): particles as small spheres or copies of the instance object, hair as thin tubes, fluid as
// spheres or its marching-cubes surface.
import { BufferGeometry, Color, Float32BufferAttribute, IcosahedronGeometry, Matrix4, Mesh, MeshPhysicalMaterial, Quaternion, Vector3, type Scene } from 'three';
import { evaluate, MODIFIERS } from '../mesh/modifiers';
import { makePoly, type Poly } from '../mesh/poly';
import { renderGeometry } from '../eval';
import { isMesh, objectMatrix } from '../store';
import type { StudioDoc, StudioObject } from '../types';
import { fluidFrame, particleFrame } from './cache';
import { fluidMesh } from './fluid';
import { hairAt, sysOf, type HairStrands } from './particles';
import { DEFAULT_DOMAIN } from './types';

/** Thin tubes along strands (n-sided prisms), as a polygon mesh in world space. */
export function strandsToPoly(list: HairStrands[], thickness: number, sides = 4): Poly {
  const verts: number[] = [];
  const faces: number[][] = [];
  const T = new Vector3(), U = new Vector3(), V = new Vector3(), ref = new Vector3();
  const r = Math.max(1e-4, thickness / 2);
  for (const h of list) {
    for (let i = 0; i < h.count; i++) {
      const o = i * h.pts * 3;
      const base = verts.length / 3;
      for (let k = 0; k < h.pts; k++) {
        const a = Math.max(0, Math.min(h.pts - 2, k));
        T.set(h.p[o + (a + 1) * 3]! - h.p[o + a * 3]!, h.p[o + (a + 1) * 3 + 1]! - h.p[o + a * 3 + 1]!, h.p[o + (a + 1) * 3 + 2]! - h.p[o + a * 3 + 2]!).normalize();
        ref.set(Math.abs(T.z) < 0.9 ? 0 : 1, 0, Math.abs(T.z) < 0.9 ? 1 : 0);
        U.crossVectors(T, ref).normalize();
        V.crossVectors(T, U);
        // taper toward the tip
        const rr = r * (1 - 0.7 * (k / (h.pts - 1)));
        for (let s = 0; s < sides; s++) {
          const an = (s / sides) * Math.PI * 2;
          verts.push(h.p[o + k * 3]! + (Math.cos(an) * U.x + Math.sin(an) * V.x) * rr, h.p[o + k * 3 + 1]! + (Math.cos(an) * U.y + Math.sin(an) * V.y) * rr, h.p[o + k * 3 + 2]! + (Math.cos(an) * U.z + Math.sin(an) * V.z) * rr);
        }
      }
      for (let k = 0; k < h.pts - 1; k++) for (let s = 0; s < sides; s++) {
        const a = base + k * sides + s, b = base + k * sides + ((s + 1) % sides);
        faces.push([a, b, b + sides, a + sides]);
      }
      // tip cap
      const tip = base + (h.pts - 1) * sides;
      faces.push(Array.from({ length: sides }, (_, s) => tip + s));
    }
  }
  return makePoly(verts, faces);
}

/** Copies of a (non-indexed) geometry at many transforms, merged into one geometry. */
export function mergeInstances(src: BufferGeometry, mats: Matrix4[]): BufferGeometry {
  const pos = src.getAttribute('position').array as Float32Array;
  const nor = src.getAttribute('normal').array as Float32Array;
  const n = pos.length;
  const P = new Float32Array(n * mats.length), N = new Float32Array(n * mats.length);
  const v = new Vector3();
  mats.forEach((m, k) => {
    const nm = new Matrix4().copy(m).invert().transpose();
    for (let i = 0; i < n; i += 3) {
      v.set(pos[i]!, pos[i + 1]!, pos[i + 2]!).applyMatrix4(m);
      P[k * n + i] = v.x; P[k * n + i + 1] = v.y; P[k * n + i + 2] = v.z;
      v.set(nor[i]!, nor[i + 1]!, nor[i + 2]!).transformDirection(nm);
      N[k * n + i] = v.x; N[k * n + i + 1] = v.y; N[k * n + i + 2] = v.z;
    }
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new Float32BufferAttribute(N, 3));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

const sphereGeo = () => new IcosahedronGeometry(1, 1).toNonIndexed();

/** Instance object geometry in its local space (sync modifiers). */
function instanceGeometry(o: StudioObject): BufferGeometry {
  const mods = o.modifiers.filter((m) => m.show && !MODIFIERS[m.type].async && m.type !== 'armature' && m.type !== 'boolean');
  const mesh = mods.length ? (evaluate(o.mesh, mods) as Poly) : o.mesh;
  return renderGeometry(mesh, o.smooth, o.autoSmooth, 1).geometry;
}

export interface PhysicsMeshPart {
  name: string;
  geometry: BufferGeometry;
  /** Material id whose look to use. */
  material?: string;
}

/** World-space render geometry for every particle system, hair system and fluid at a frame. */
export function physicsRenderParts(doc: StudioDoc, frame: number): PhysicsMeshPart[] {
  const out: PhysicsMeshPart[] = [];
  for (const o of doc.objects) {
    if (!o.visible || !isMesh(o)) continue;
    for (const s0 of o.physics?.particles ?? []) {
      const s = sysOf(s0);
      if (s.type === 'hair') {
        const h = hairAt(o, s, frame);
        const poly = strandsToPoly([h.parents, h.children], s.hairThickness, 3);
        if (!poly.v.length) continue;
        out.push({ name: `${o.name} ${s.name}`, geometry: renderGeometry(poly, false, 0, 1).geometry, material: o.materials[0] });
        continue;
      }
      if (s.render === 'none') continue;
      const pf = particleFrame(o.id, s.id, frame);
      if (!pf || !pf.n) continue;
      const inst = s.render === 'object' ? doc.objects.find((x) => x.id === s.instanceObject && isMesh(x)) : undefined;
      const src = inst ? instanceGeometry(inst) : sphereGeo();
      const q = new Quaternion();
      const mats: Matrix4[] = [];
      for (let k = 0; k < pf.n; k++) {
        const sz = Math.max(1e-4, pf.size[k]!);
        q.set(pf.rot[k * 4]!, pf.rot[k * 4 + 1]!, pf.rot[k * 4 + 2]!, pf.rot[k * 4 + 3]!);
        const sc = inst ? new Vector3(...inst.scale).multiplyScalar(sz) : new Vector3(sz / 2, sz / 2, sz / 2);
        mats.push(new Matrix4().compose(new Vector3(pf.pos[k * 3]!, pf.pos[k * 3 + 1]!, pf.pos[k * 3 + 2]!), q, sc));
      }
      out.push({ name: `${o.name} ${s.name}`, geometry: mergeInstances(src, mats), material: inst ? inst.materials[0] : o.materials[0] });
      src.dispose();
    }
    const fl = o.physics?.fluid;
    if (fl?.role === 'domain') {
      const D = { ...DEFAULT_DOMAIN, ...fl.domain };
      if (D.display === 'mesh') {
        const m = fluidMesh(o.id, frame, D.meshSmooth);
        if (m && m.v.length) out.push({ name: `${o.name} liquid`, geometry: renderGeometry(m, true, 0, 1).geometry, material: o.materials[0] });
      } else {
        const p = fluidFrame(o.id, frame);
        if (p && p.length) {
          const src = sphereGeo();
          const r = estimateSpacing(o, doc) * 0.5;
          const mats: Matrix4[] = [];
          for (let i = 0; i < p.length; i += 3) mats.push(new Matrix4().makeScale(r, r, r).setPosition(p[i]!, p[i + 1]!, p[i + 2]!));
          out.push({ name: `${o.name} liquid`, geometry: mergeInstances(src, mats), material: o.materials[0] });
          src.dispose();
        }
      }
    }
  }
  return out;
}

function estimateSpacing(o: StudioObject, doc: StudioDoc): number {
  void doc;
  const D = { ...DEFAULT_DOMAIN, ...o.physics?.fluid?.domain };
  const m = objectMatrix(o);
  const v = o.mesh.v;
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const p = new Vector3();
  for (let i = 0; i < v.length; i += 3) {
    p.set(v[i]!, v[i + 1]!, v[i + 2]!).applyMatrix4(m);
    lo = [Math.min(lo[0]!, p.x), Math.min(lo[1]!, p.y), Math.min(lo[2]!, p.z)];
    hi = [Math.max(hi[0]!, p.x), Math.max(hi[1]!, p.y), Math.max(hi[2]!, p.z)];
  }
  return Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / Math.max(4, D.resolution);
}

/** Adds the physics geometry to a render scene; returns a disposer. */
export function addPhysicsToScene(scene: Scene, doc: StudioDoc, frame: number, shadows: boolean): () => void {
  const parts = physicsRenderParts(doc, frame);
  const disposers: Array<() => void> = [];
  for (const part of parts) {
    const m = doc.materials.find((x) => x.id === part.material) ?? doc.materials[0];
    const mat = new MeshPhysicalMaterial({ color: new Color(m?.color ?? '#b9b4c8'), metalness: m?.metalness ?? 0, roughness: m?.roughness ?? 0.5, transmission: m?.transmission ?? 0, ior: m?.ior ?? 1.45, thickness: (m?.transmission ?? 0) > 0 ? 5 : 0, opacity: m?.opacity ?? 1, transparent: (m?.opacity ?? 1) < 1 });
    const mesh = new Mesh(part.geometry, mat);
    mesh.name = part.name;
    mesh.castShadow = mesh.receiveShadow = shadows;
    scene.add(mesh);
    disposers.push(() => { part.geometry.dispose(); mat.dispose(); });
  }
  return () => disposers.forEach((d) => d());
}
