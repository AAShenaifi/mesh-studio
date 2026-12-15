// Destruction: cell fracture (Blender's "Cell Fracture"). N seed points are scattered inside the mesh
// volume; a dense cloud of interior + surface samples is partitioned to its nearest seed (a Voronoi
// cell, approximated by nearest-neighbour assignment rather than an exact half-space diagram); each
// cell's convex hull is then intersected (manifold-3d, exact boolean) against the source mesh, so every
// piece's outer boundary matches the original surface exactly and the new interior faces come from the
// hull facets. Pieces become active rigid bodies (convex hull colliders), ready to fall apart.
import { Vector3 } from 'three';
import { facesOf, nVerts, type Poly, type V3 } from '../mesh/poly';
import { addObject, say, useStudio, withObject } from '../store';
import { bvhOf, insideMesh, syncMesh } from './collide';
import { makeMesh, nFacesG, type GMesh } from '../geonodes/geometry';
import { convexHull, loadManifold, meshBoolean } from '../geonodes/manifold';
import { rand } from './sim';
import { DEFAULT_RIGID } from './types';

const toG = (p: Poly): GMesh => makeMesh(p.v, facesOf(p));
const toPoly = (g: GMesh): Poly => ({ v: g.pos, fv: g.fv, fo: g.fo });

export interface FractureOptions {
  /** Target piece count. */
  count: number;
  seed: number;
  /** 0…1: random jitter added to each seed's position (organic breaks) vs. a uniform scatter. */
  noise: number;
  /** Interior + surface samples used to build the Voronoi partition (more = cleaner cuts, slower). */
  samples?: number;
}

/**
 * Fractures one mesh object into `count` convex, rigid-body pieces. Replaces the object with the
 * pieces (same world transform; local geometry only) and returns their ids. At least one point must
 * land in a cell for it to produce a piece, so very high counts on a small mesh can yield fewer.
 */
export async function fractureObject(objId: string, opts: FractureOptions): Promise<string[]> {
  await loadManifold();
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === objId);
  if (!o) { say('Select a mesh object to fracture.'); return []; }
  const mesh = syncMesh(o);
  if (!nFacesG(toG(mesh))) { say('That mesh has no faces.'); return []; }
  const n = Math.max(2, Math.round(opts.count));
  const samples = Math.max(n * 60, opts.samples ?? 2500);
  const { bvh } = bvhOf(mesh);
  const b = { min: [Infinity, Infinity, Infinity] as V3, max: [-Infinity, -Infinity, -Infinity] as V3 };
  for (let i = 0; i < mesh.v.length; i += 3) for (let a = 0; a < 3; a++) { b.min[a] = Math.min(b.min[a]!, mesh.v[i + a]!); b.max[a] = Math.max(b.max[a]!, mesh.v[i + a]!); }
  const size: V3 = [b.max[0]! - b.min[0]!, b.max[1]! - b.min[1]!, b.max[2]! - b.min[2]!];

  // N seeds inside the mesh volume (rejection-sampled against its BVH).
  const P = new Vector3();
  const seeds: Vector3[] = [];
  for (let i = 0; i < n && seeds.length < n; i++) {
    for (let t = 0; t < 200; t++) {
      P.set(b.min[0]! + size[0] * rand(opts.seed, i, 1 + t * 3), b.min[1]! + size[1] * rand(opts.seed, i, 2 + t * 3), b.min[2]! + size[2] * rand(opts.seed, i, 3 + t * 3));
      if (insideMesh(bvh, P)) { seeds.push(P.clone()); break; }
    }
  }
  if (seeds.length < 2) { say('Could not place fracture seeds (mesh too thin or too small).'); return []; }
  if (opts.noise > 0) for (const sp of seeds) sp.addScaledVector(new Vector3((Math.random() - 0.5), (Math.random() - 0.5), (Math.random() - 0.5)), opts.noise * Math.max(...size) * 0.08);

  // Dense interior + surface sample cloud, each assigned to its nearest seed.
  const cellPts: Vector3[][] = seeds.map(() => []);
  for (let i = 0; i < samples; i++) {
    P.set(b.min[0]! + size[0] * rand(opts.seed + 1, i, 1), b.min[1]! + size[1] * rand(opts.seed + 1, i, 2), b.min[2]! + size[2] * rand(opts.seed + 1, i, 3));
    if (!insideMesh(bvh, P)) continue;
    let best = 0, bestD = Infinity;
    for (let k = 0; k < seeds.length; k++) { const d = P.distanceToSquared(seeds[k]!); if (d < bestD) { bestD = d; best = k; } }
    cellPts[best]!.push(P.clone());
  }
  // also assign the mesh's own vertices to their nearest seed, so hulls reach the real surface
  const V = new Vector3();
  for (let i = 0; i < nVerts(mesh); i++) {
    V.set(mesh.v[i * 3]!, mesh.v[i * 3 + 1]!, mesh.v[i * 3 + 2]!);
    let best = 0, bestD = Infinity;
    for (let k = 0; k < seeds.length; k++) { const d = V.distanceToSquared(seeds[k]!); if (d < bestD) { bestD = d; best = k; } }
    cellPts[best]!.push(V.clone());
  }

  const srcG = toG(mesh);
  const pieces: Array<{ poly: Poly; seed: Vector3 }> = [];
  for (let k = 0; k < seeds.length; k++) {
    const pts = cellPts[k]!;
    if (pts.length < 4) continue; // too few points for a hull: this cell produced no piece
    const flat = new Float32Array(pts.length * 3);
    pts.forEach((p, i) => { flat[i * 3] = p.x; flat[i * 3 + 1] = p.y; flat[i * 3 + 2] = p.z; });
    const hull = convexHull(flat);
    if (!hull) continue;
    const clipped = meshBoolean('intersect', hull, [srcG]);
    if (!clipped || !nFacesG(clipped)) continue;
    pieces.push({ poly: toPoly(clipped), seed: seeds[k]! });
  }
  if (!pieces.length) { say('Fracture produced no pieces (try fewer cells or a larger mesh).'); return []; }

  let doc = s.doc;
  const ids: string[] = [];
  const base = o.name;
  doc = { ...doc, objects: doc.objects.filter((x) => x.id !== objId) };
  useStudio.setState({ doc });
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i]!;
    const created = addObject(`${base} shard ${i + 1}`, p.poly, [...o.position], {
      rotation: [...o.rotation], scale: [...o.scale], materials: o.materials.slice(),
      physics: { rigid: { ...DEFAULT_RIGID, type: 'active', shape: 'convex' } },
    });
    ids.push(created.id);
  }
  say(`Fractured "${base}" into ${pieces.length} piece${pieces.length === 1 ? '' : 's'}.`);
  return ids;
}

/** Glass shatter preset: many small, low-noise cells (sharp, even shards) and high bounciness/low friction. */
export async function fractureGlassShatter(objId: string, count = 24): Promise<string[]> {
  const ids = await fractureObject(objId, { count, seed: Math.floor(Math.random() * 1e6), noise: 0.15 });
  const s = useStudio.getState();
  let doc = s.doc;
  for (const id of ids) {
    const x = doc.objects.find((o) => o.id === id);
    if (!x?.physics?.rigid) continue;
    doc = withObject(doc, id, { physics: { ...x.physics, rigid: { ...x.physics.rigid, friction: 0.1, bounciness: 0.05, mass: 0.05 } } });
  }
  s.commit('Glass shatter', { doc });
  return ids;
}

/** Demolition preset: fewer, heavier chunks with high friction (debris settles instead of bouncing). */
export async function fractureDemolition(objId: string, count = 10): Promise<string[]> {
  const ids = await fractureObject(objId, { count, seed: Math.floor(Math.random() * 1e6), noise: 0.4 });
  const s = useStudio.getState();
  let doc = s.doc;
  for (const id of ids) {
    const x = doc.objects.find((o) => o.id === id);
    if (!x?.physics?.rigid) continue;
    doc = withObject(doc, id, { physics: { ...x.physics, rigid: { ...x.physics.rigid, friction: 0.9, bounciness: 0, mass: 4 } } });
  }
  s.commit('Demolition', { doc });
  return ids;
}
