// Fluid-lite (Blender's Mantaflow liquid, much smaller): a particle liquid (Position Based Fluids) inside
// a domain box. Fluid objects are filled with particles at the start, inflow objects add particles every
// frame, collision / effector objects push the liquid away, force fields act on it. The particles are
// cached per frame; the surface can be meshed with marching cubes.
import { Vector3 } from 'three';
import { bounds, type Poly } from '../mesh/poly';
import { isMesh, objectMatrix, transformVerts } from '../store';
import type { StudioDoc } from '../types';
import { bumpCache, caches, type FluidTrack } from './cache';
import { bvhOf, collectColliders, insideMesh, makeCollider, placeColliders, syncMesh, type Collider } from './collide';
import { collectFields, fieldAccel } from './fields';
import { particleSurface } from './marching';
import { addParticle, newPbf, stepPbf, type FluidBox } from './pbf';
import { beginBake, currentDoc, docAt, endBake, gravityMM, progress, rand, simRange } from './sim';
import { DEFAULT_DOMAIN } from './types';

/** World-space box of the domain object. */
export function domainBox(doc: StudioDoc, id: string): FluidBox | null {
  const o = doc.objects.find((x) => x.id === id);
  if (!o || !isMesh(o) || !o.mesh.v.length) return null;
  const b = bounds(transformVerts(o.mesh.v, objectMatrix(o)));
  return { min: b.min, max: b.max };
}

export async function bakeFluid(domainId: string, doc0: StudioDoc = currentDoc()): Promise<FluidTrack> {
  const dom = doc0.objects.find((x) => x.id === domainId);
  if (!dom?.physics?.fluid || dom.physics.fluid.role !== 'domain') throw new Error('Pick a fluid domain object.');
  const D = { ...DEFAULT_DOMAIN, ...dom.physics.fluid.domain };
  const { start, end, dtFrame } = simRange(doc0);
  const d0 = docAt(doc0, start);
  const box = domainBox(d0, domainId);
  if (!box) throw new Error('The domain needs a mesh (a box).');
  const size = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
  const spacing = Math.max(...size) / Math.max(4, Math.round(D.resolution));
  const cells = size.map((s) => Math.max(1, Math.floor(s / spacing)));
  const cap = Math.min(60000, cells[0]! * cells[1]! * cells[2]! + 1000);
  const st = newPbf(spacing, cap);
  // initial liquid: fluid objects' volumes, else a layer at the bottom of the domain
  const fluids = d0.objects.filter((o) => o.physics?.fluid?.role === 'fluid' && isMesh(o));
  const inflows = d0.objects.filter((o) => o.physics?.fluid?.role === 'inflow' && isMesh(o));
  const lattice = (fn: (p: Vector3) => boolean) => {
    const p = new Vector3();
    for (let i = 0; i < cells[0]!; i++) for (let j = 0; j < cells[1]!; j++) for (let k = 0; k < cells[2]!; k++) {
      p.set(box.min[0] + (i + 0.5) * spacing, box.min[1] + (j + 0.5) * spacing, box.min[2] + (k + 0.5) * spacing);
      if (fn(p)) addParticle(st, p.x, p.y, p.z);
    }
  };
  if (fluids.length) {
    const tests = fluids.map((o) => {
      const m = syncMesh(o);
      const bvh = bvhOf(m).bvh;
      const inv = objectMatrix(o).invert();
      const lp = new Vector3();
      return (p: Vector3) => insideMesh(bvh, lp.copy(p).applyMatrix4(inv));
    });
    lattice((p) => tests.some((t) => t(p)));
  } else if (!inflows.length) {
    const top = box.min[2] + size[2]! * Math.min(1, Math.max(0, D.fillHeight));
    lattice((p) => p.z < top);
  }
  const colliders: Collider[] = collectColliders(d0, domainId).filter((c) => !fluids.some((f) => f.id === c.id));
  for (const o of d0.objects) if (o.physics?.fluid?.role === 'effector' && !o.physics.collision) { const c = makeCollider(o, { shape: 'mesh', thickness: spacing * 0.5, bounce: 0, friction: 0, kill: false }); if (c) colliders.push(c); }
  const fields = collectFields(doc0, 'fluid');
  const g = gravityMM(doc0);
  const gmag = Math.hypot(...g);
  const n3 = new Float64Array(3);
  const frames: Float32Array[] = [Float32Array.from(st.x.subarray(0, st.n * 3))];
  let time = 0;
  let emitted = 0;
  beginBake(`Fluid: ${dom.name}`);
  try {
    for (let f = start + 1; f <= end; f++) {
      await progress(`Fluid: ${dom.name}`, (f - start) / Math.max(1, end - start));
      const dF = docAt(doc0, f);
      placeColliders(colliders, dF);
      // inflow
      for (const o of inflows) {
        const fo = dF.objects.find((x) => x.id === o.id) ?? o;
        const b = bounds(transformVerts(syncMesh(fo).v, objectMatrix(fo)));
        const rate = Math.max(0, Math.round(fo.physics?.fluid?.inflowRate ?? 0));
        const iv = fo.physics?.fluid?.inflowVelocity ?? [0, 0, 0];
        for (let k = 0; k < rate; k++, emitted++) {
          const x = b.min[0] + (b.max[0] - b.min[0]) * rand(7, emitted, 0);
          const y = b.min[1] + (b.max[1] - b.min[1]) * rand(7, emitted, 1);
          const z = b.min[2] + (b.max[2] - b.min[2]) * rand(7, emitted, 2);
          addParticle(st, Math.min(box.max[0], Math.max(box.min[0], x)), Math.min(box.max[1], Math.max(box.min[1], y)), Math.min(box.max[2], Math.max(box.min[2], z)), iv[0], iv[1], iv[2]);
        }
      }
      // substeps: stable for gravity waves and the fastest particle (CFL)
      let vmax = 0;
      for (let i = 0; i < st.n; i++) vmax = Math.max(vmax, Math.hypot(st.v[i * 3]!, st.v[i * 3 + 1]!, st.v[i * 3 + 2]!));
      const sub = Math.min(60, Math.max(Math.round(D.substeps), Math.ceil(4 * dtFrame * Math.sqrt(gmag / spacing)), Math.ceil((vmax * dtFrame) / (0.4 * spacing))));
      const dt = dtFrame / sub;
      for (let s = 0; s < sub; s++) {
        stepPbf(st, {
          dt, gravity: g, box, viscosity: D.viscosity, iterations: 3,
          accel: fields.length ? (_i, x, y, z, vx, vy, vz, out) => fieldAccel(fields, x, y, z, vx, vy, vz, time, out) : undefined,
          collide: colliders.length ? (p, o) => { for (const c of colliders) c.project(p, o, n3, spacing * 0.5, spacing); } : undefined,
        });
        time += dt;
      }
      frames.push(Float32Array.from(st.x.subarray(0, st.n * 3)));
    }
  } finally {
    endBake();
  }
  const track: FluidTrack = { start, frames, spacing, meshes: new Map(), min: box.min, max: box.max };
  caches.fluid.set(domainId, track);
  bumpCache();
  return track;
}

/** Liquid surface at a frame (marching cubes, cached per frame). */
export function fluidMesh(domainId: string, frame: number, smooth = DEFAULT_DOMAIN.meshSmooth): Poly | null {
  const t = caches.fluid.get(domainId);
  if (!t || !t.frames.length) return null;
  const i = Math.max(0, Math.min(t.frames.length - 1, Math.round(frame) - t.start));
  let m = t.meshes.get(i);
  if (!m) {
    const pos = t.frames[i]!;
    m = particleSurface(pos, pos.length / 3, t.spacing, t.spacing * Math.max(0.2, Math.min(1, smooth)), t.spacing * 2);
    t.meshes.set(i, m);
  }
  return m;
}
