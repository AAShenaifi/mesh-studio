// Shared helpers for the simulators: frame range, time step, units, the scene at a frame, progress
// reporting / cancelling (works on the main thread and inside the physics worker), randomness.
import { animatedDoc } from '../anim';
import { timelineOf, useStudio } from '../store';
import type { StudioDoc } from '../types';
import { usePhysicsCache } from './cache';
import { DEFAULT_WORLD_PHYSICS, type PhysicsWorld } from './types';

export const worldPhysics = (doc: StudioDoc): PhysicsWorld => ({ ...DEFAULT_WORLD_PHYSICS, ...doc.physicsWorld });

export function simRange(doc: StudioDoc) {
  const tl = timelineOf(doc);
  const w = worldPhysics(doc);
  const start = Math.round(w.frameStart ?? tl.start);
  const end = Math.max(start, Math.round(w.frameEnd ?? tl.end));
  return { start, end, fps: tl.fps, dtFrame: (1 / tl.fps) * Math.max(0.01, w.speed) };
}

/** The scene at a frame (keyframes and baked rigid bodies applied). */
export const docAt = (doc: StudioDoc, frame: number) => animatedDoc({ ...doc, timeline: { ...timelineOf(doc), frame } }, frame);

/** Scene units per metre (millimetres by default). */
export const unitScale = (doc: StudioDoc) => Math.max(1e-9, worldPhysics(doc).unitsPerMeter ?? 1000);

/** Gravity in scene units / s² (mm/s² by default). */
export function gravityMM(doc: StudioDoc): [number, number, number] {
  const g = worldPhysics(doc).gravity;
  const k = unitScale(doc);
  return [g[0] * k, g[1] * k, g[2] * k];
}

/**
 * Hooks set by the environment running a bake: the worker forwards progress and freshly simulated
 * frames to the page; the main thread shows them in the panel.
 */
export const simHooks: {
  onProgress?: (label: string, p: number) => void;
  /** Called while baking so streamed (live) frames reach the page. */
  onFrames?: () => void;
  /** Bytes of cache kept so far (memory limit). */
  cacheBytes?: () => number;
  limitBytes?: number;
  cancelled?: () => boolean;
} = {};

let lastYield = 0;
let lastFrames = 0;
/** Lets the page breathe during long bakes; throws when the user cancelled. */
export async function progress(label: string, p: number) {
  const now = performance.now();
  if (now - lastYield > 40) {
    if (simHooks.onProgress) simHooks.onProgress(label, p);
    else usePhysicsCache.setState({ baking: { label, progress: p } });
    await new Promise((r) => setTimeout(r, 0));
    lastYield = performance.now();
  }
  if (simHooks.onFrames && now - lastFrames > 120) {
    lastFrames = now;
    simHooks.onFrames();
  }
  if (simHooks.cancelled ? simHooks.cancelled() : usePhysicsCache.getState().cancel) throw new Error('Bake cancelled');
}

/** True when the cache memory budget is used up (the bake keeps what it has and stops). */
export function overBudget(): boolean {
  const lim = simHooks.limitBytes;
  if (!lim || !simHooks.cacheBytes) return false;
  return simHooks.cacheBytes() > lim;
}

export function beginBake(label: string) {
  if (simHooks.onProgress) simHooks.onProgress(label, 0);
  else usePhysicsCache.setState({ baking: { label, progress: 0 }, cancel: false });
}
export function endBake() {
  if (simHooks.onFrames) simHooks.onFrames();
  if (!simHooks.onProgress) usePhysicsCache.setState({ baking: null, cancel: false });
}

/** Deterministic hash → [0, 1). */
export function rand(seed: number, i: number, k = 0): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(i + 1, 0x85ebca6b) ^ Math.imul(k + 7, 0xc2b2ae35)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

export const currentDoc = () => useStudio.getState().doc;

/**
 * Signature of everything a simulation depends on (physics settings, transforms, animation, mesh
 * sizes, scene physics, frame range). A cache baked with another signature is shown as outdated.
 */
export function physicsSignature(doc: StudioDoc): string {
  const tl = timelineOf(doc);
  const parts: unknown[] = [doc.physicsWorld ?? null, tl.start, tl.end, tl.fps];
  for (const o of doc.objects) {
    if (!o.physics && !o.anim && !o.nla) continue;
    parts.push(o.id, o.position, o.rotation, o.scale, o.visible, o.mesh.v.length, o.mesh.fv.length, o.anim ?? null, o.nla ? [o.nla, doc.actions ?? null] : null, o.fmods ?? null, o.physics ? stripTyped(o.physics) : null, o.armature?.pose ?? null);
  }
  let h = 2166136261;
  const s = JSON.stringify(parts);
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

function stripTyped(p: object): unknown {
  return JSON.parse(JSON.stringify(p, (_k, v) => (ArrayBuffer.isView(v) ? `#${(v as Float32Array).length}:${sumOf(v as Float32Array)}` : v)));
}
function sumOf(a: ArrayLike<number>) {
  let s = 0;
  for (let i = 0; i < a.length; i += 7) s += a[i]! * (1 + (i % 13));
  return s.toFixed(3);
}
