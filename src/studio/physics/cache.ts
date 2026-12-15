// Simulation caches (Blender's point caches): per-frame rigid transforms, per-frame vertex positions
// for cloth / soft bodies, particle states, liquid particles and smoke grids. Kept in memory (not in
// undo history); optionally saved inside the scene file. Rigid bodies can be baked to keyframes.
import { create } from 'zustand';
import type { Poly, V3 } from '../mesh/poly';
import type { BonePose, StudioObject } from '../types';

export interface RigidTrack {
  start: number;
  /** xyz per frame from `start`. */
  pos: Float32Array;
  /** Euler XYZ per frame. */
  rot: Float32Array;
  rest: { position: V3; rotation: V3 };
  /** Frames simulated so far (live playback fills the track progressively). */
  count?: number;
  sig?: string;
}

export interface VertexTrack {
  start: number;
  frames: Float32Array[];
  /** Topology check: vertex / face count of the mesh it was baked on. */
  nv: number;
  nf: number;
  kind: 'cloth' | 'soft';
  /** Poly objects per frame (built lazily so React memo identities stay stable). */
  polys: Array<Poly | undefined>;
  base: Poly;
  /** Torn cloth: face corners per frame (null = the original topology). */
  topo?: Array<Uint32Array | null>;
  sig?: string;
}

export interface ParticleFrame {
  /** Alive particles. */
  n: number;
  /** World positions, velocities (mm/s), sizes (mm), per-particle index (for stable randomness). */
  pos: Float32Array;
  vel: Float32Array;
  size: Float32Array;
  index: Uint32Array;
  /** Rotation (unit quaternion xyzw) for instanced objects. */
  rot: Float32Array;
}

export interface ParticleTrack {
  start: number;
  frames: ParticleFrame[];
  sig?: string;
}

export interface HairTrack {
  start: number;
  /** World strand points per frame (strands × (segments + 1) × 3). */
  frames: Float32Array[];
  sig?: string;
}

export interface SecondaryFrame {
  pos: Float32Array;
  /** 0 spray, 1 foam, 2 bubble. */
  kind: Uint8Array;
}

export interface FluidTrack {
  start: number;
  frames: Float32Array[];
  spacing: number;
  meshes: Map<number, Poly>;
  min: V3;
  max: V3;
  /** Spray / foam / bubble particles per frame. */
  secondary?: SecondaryFrame[];
  sig?: string;
}

export interface SmokeFrame {
  /** Density and flame per cell, quantised to 0…255 with the frame's scale. */
  d: Uint8Array;
  f: Uint8Array;
  dScale: number;
  fScale: number;
  /** Total smoke and burning fuel (cells × value) for statistics. */
  total: number;
  flame: number;
}

export interface SmokeTrack {
  start: number;
  frames: SmokeFrame[];
  /** Cells per axis, world box, cell size. */
  res: [number, number, number];
  min: V3;
  max: V3;
  cell: number;
  sig?: string;
}

export interface RagdollTrack {
  start: number;
  /** Bone ids, in the order their pose channels are packed. */
  bones: string[];
  /** Per frame, per bone: rot.xyz, loc.xyz (6 floats), packed `(frame * bones.length + boneIndex) * 6`. */
  pose: Float32Array;
  /** Frames simulated so far (live playback fills the track progressively). */
  count?: number;
  sig?: string;
}

export const caches = {
  rigid: new Map<string, RigidTrack>(),
  vertex: new Map<string, VertexTrack>(),
  /** key `${objectId}:${systemId}` */
  particles: new Map<string, ParticleTrack>(),
  hair: new Map<string, HairTrack>(),
  fluid: new Map<string, FluidTrack>(),
  smoke: new Map<string, SmokeTrack>(),
  /** Baked ragdoll bone poses, keyed by the armature object id. */
  ragdoll: new Map<string, RagdollTrack>(),
};
export type CacheKind = keyof typeof caches;

interface CacheState {
  version: number;
  baking: { label: string; progress: number; eta?: number; frame?: number } | null;
  cancel: boolean;
  /** Live playback: the simulation streams frames up to this one. */
  live: { active: boolean; upTo: number } | null;
  /** Message when a bake stopped at the memory limit. */
  note: string | null;
}
export const usePhysicsCache = create<CacheState>()(() => ({ version: 0, baking: null, cancel: false, live: null, note: null }));
export const bumpCache = () => usePhysicsCache.setState((s) => ({ version: s.version + 1 }));

const clampIndex = (start: number, n: number, frame: number) => Math.max(0, Math.min(n - 1, Math.round(frame) - start));
export const rigidCount = (t: RigidTrack) => Math.max(1, Math.min(t.count ?? t.pos.length / 3, t.pos.length / 3));

/** Object with its cached rigid-body transform at `frame` (unchanged when it has no cache). */
export function applyRigidCache(o: StudioObject, frame: number): StudioObject {
  const t = caches.rigid.get(o.id);
  if (!t) return o;
  const n = rigidCount(t);
  if (!t.pos.length) return o;
  const i = clampIndex(t.start, n, frame);
  return { ...o, position: [t.pos[i * 3]!, t.pos[i * 3 + 1]!, t.pos[i * 3 + 2]!], rotation: [t.rot[i * 3]!, t.rot[i * 3 + 1]!, t.rot[i * 3 + 2]!] };
}

/** Object with its baked ragdoll bone pose at `frame` (unchanged when it has no cache, or no armature). */
export function applyRagdollCache(o: StudioObject, frame: number): StudioObject {
  const t = caches.ragdoll.get(o.id);
  if (!t || !o.armature || !t.bones.length) return o;
  const n = Math.max(1, t.count ?? Math.floor(t.pose.length / (t.bones.length * 6)));
  const i = clampIndex(t.start, n, frame);
  const pose: Record<string, BonePose> = { ...o.armature.pose };
  t.bones.forEach((bid, k) => {
    const base = (i * t.bones.length + k) * 6;
    pose[bid] = { rot: [t.pose[base]!, t.pose[base + 1]!, t.pose[base + 2]!], loc: [t.pose[base + 3]!, t.pose[base + 4]!, t.pose[base + 5]!], scale: [1, 1, 1] };
  });
  return { ...o, armature: { ...o.armature, pose } };
}

/** The cloth / soft body mesh at `frame` (null when nothing is cached or the mesh changed since baking). */
export function cachedMesh(o: StudioObject, frame: number): Poly | null {
  const t = caches.vertex.get(o.id);
  if (!t || !t.frames.length) return null;
  if (o.mesh.v.length / 3 !== t.nv || o.mesh.fo.length - 1 !== t.nf) return null;
  const i = clampIndex(t.start, t.frames.length, frame);
  let p = t.polys[i];
  if (!p || (!t.topo?.[i] && p.fv !== o.mesh.fv)) {
    const fv = t.topo?.[i];
    p = fv ? { ...o.mesh, v: t.frames[i]!, fv } : { ...o.mesh, v: t.frames[i]! };
    t.polys[i] = p;
  }
  return p;
}

export function particleFrame(objId: string, sysId: string, frame: number): ParticleFrame | null {
  const t = caches.particles.get(`${objId}:${sysId}`);
  if (!t || !t.frames.length) return null;
  const f = Math.round(frame);
  if (f < t.start) return null;
  return t.frames[Math.min(t.frames.length - 1, f - t.start)] ?? null;
}

export function hairFrame(objId: string, sysId: string, frame: number): Float32Array | null {
  const t = caches.hair.get(`${objId}:${sysId}`);
  if (!t || !t.frames.length) return null;
  return t.frames[clampIndex(t.start, t.frames.length, frame)] ?? null;
}

export function fluidFrame(objId: string, frame: number): Float32Array | null {
  const t = caches.fluid.get(objId);
  if (!t || !t.frames.length) return null;
  return t.frames[clampIndex(t.start, t.frames.length, frame)] ?? null;
}

export function secondaryFrame(objId: string, frame: number): SecondaryFrame | null {
  const t = caches.fluid.get(objId);
  if (!t?.secondary?.length) return null;
  return t.secondary[clampIndex(t.start, t.secondary.length, frame)] ?? null;
}

export function smokeFrame(objId: string, frame: number): { track: SmokeTrack; frame: SmokeFrame } | null {
  const t = caches.smoke.get(objId);
  if (!t || !t.frames.length) return null;
  return { track: t, frame: t.frames[clampIndex(t.start, t.frames.length, frame)]! };
}

/** Cached frame range of an object (any kind of cache), for the panel. */
export function cacheInfo(objId: string): string[] {
  const out: string[] = [];
  const r = caches.rigid.get(objId);
  if (r) out.push(`Rigid body: frames ${r.start}–${r.start + rigidCount(r) - 1}`);
  const v = caches.vertex.get(objId);
  if (v) out.push(`${v.kind === 'cloth' ? 'Cloth' : 'Soft body'}: frames ${v.start}–${v.start + v.frames.length - 1}`);
  for (const [k, t] of caches.particles) if (k.startsWith(`${objId}:`)) out.push(`Particles: frames ${t.start}–${t.start + t.frames.length - 1}`);
  for (const [k, t] of caches.hair) if (k.startsWith(`${objId}:`)) out.push(`Hair dynamics: frames ${t.start}–${t.start + t.frames.length - 1}`);
  const f = caches.fluid.get(objId);
  if (f) out.push(`Fluid: frames ${f.start}–${f.start + f.frames.length - 1}`);
  const s = caches.smoke.get(objId);
  if (s) out.push(`Smoke: frames ${s.start}–${s.start + s.frames.length - 1} (${s.res.join('×')} cells)`);
  const rd = caches.ragdoll.get(objId);
  if (rd) out.push(`Ragdoll: frames ${rd.start}–${rd.start + (rd.count ?? rd.pose.length) - 1}`);
  return out;
}

export function hasAnyCache(): boolean {
  return Object.values(caches).some((m) => m.size > 0);
}

// ---------------------------------------------------------------- memory

const bytesOf = (x: unknown, seen: Set<unknown>): number => {
  if (!x || typeof x !== 'object' || seen.has(x)) return 0;
  seen.add(x);
  if (ArrayBuffer.isView(x)) return x.byteLength;
  if (x instanceof Map) { let s = 0; for (const v of x.values()) s += bytesOf(v, seen); return s; }
  if (Array.isArray(x)) { let s = 0; for (const v of x) s += bytesOf(v, seen); return s; }
  let s = 0;
  for (const [k, v] of Object.entries(x)) if (k !== 'base' && k !== 'polys') s += bytesOf(v, seen);
  return s;
};

/** Memory held by the simulation caches (bytes). */
export function cacheBytes(): number {
  const seen = new Set<unknown>();
  let s = 0;
  for (const m of Object.values(caches)) s += bytesOf(m, seen);
  return s;
}

/** Is any cache older than the scene's current physics signature? */
export function outdatedCaches(sig: string): number {
  let n = 0;
  for (const m of Object.values(caches)) for (const t of m.values()) if ((t as { sig?: string }).sig && (t as { sig?: string }).sig !== sig) n++;
  return n;
}

// ---------------------------------------------------------------- save / transfer

export type CacheDump = { [K in CacheKind]: Array<[string, unknown]> };

/** Caches as plain data (typed arrays kept) for the scene file or the worker. */
export function dumpCaches(kinds: CacheKind[] = Object.keys(caches) as CacheKind[]): CacheDump {
  const out = { rigid: [], vertex: [], particles: [], hair: [], fluid: [], smoke: [], ragdoll: [] } as CacheDump;
  for (const k of kinds) {
    for (const [id, t] of caches[k]) {
      if (k === 'vertex') { const { polys: _p, ...rest } = t as VertexTrack; void _p; out[k].push([id, rest]); }
      else if (k === 'fluid') { const { meshes: _m, ...rest } = t as FluidTrack; void _m; out[k].push([id, rest]); }
      else out[k].push([id, t]);
    }
  }
  return out;
}

/** Installs dumped caches (replacing tracks with the same keys). */
export function loadCaches(d: Partial<CacheDump>, replace = false) {
  if (replace) for (const m of Object.values(caches)) m.clear();
  for (const k of Object.keys(caches) as CacheKind[]) {
    for (const [id, t] of d[k] ?? []) {
      if (k === 'vertex') (caches.vertex as Map<string, VertexTrack>).set(id, { ...(t as VertexTrack), polys: [] });
      else if (k === 'fluid') (caches.fluid as Map<string, FluidTrack>).set(id, { ...(t as FluidTrack), meshes: new Map() });
      else (caches[k] as Map<string, unknown>).set(id, t);
    }
  }
  bumpCache();
}
