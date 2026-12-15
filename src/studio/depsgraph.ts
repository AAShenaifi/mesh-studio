// Evaluated scene ("depsgraph"): drivers → object constraints → bone constraints / IK → shape keys.
// The stored document keeps the user's values; views, renders and exports use evalDoc(doc).
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { boneFrames } from './rig';
import { objectMatrix, timelineOf } from './store';
import { constrainedWorld, hasBoneConstraints, solvePose, type PoseResolver } from './constraints';
import { applyDrivers } from './drivers';
import { mixShapeKeys } from './shapekeys';
import type { BonePose, StudioDoc, StudioObject } from './types';

/** Collections, linked copies and melting metaballs (extras.ts) are applied last. */
export const sceneExtras: { fn: (d: StudioDoc) => StudioDoc } = { fn: (d) => d };

const cache = new WeakMap<StudioDoc, StudioDoc>();

const needsEval = (o: StudioObject) =>
  !!o.constraints?.some((c) => c.enabled) || (!!o.armature && hasBoneConstraints(o.armature)) || (!!o.shapeKeys && o.shapeKeys.keys.length > 0 && !o.shapeKeys.editing);

/** Evaluation context over one document (world matrices and final poses, memoised, cycle-safe). */
export function makeResolver(d: StudioDoc) {
  const byId = new Map(d.objects.map((o) => [o.id, o]));
  const worlds = new Map<string, Matrix4>();
  const poses = new Map<string, Record<string, BonePose>>();
  const visiting = new Set<string>();
  const tl = timelineOf(d);
  const r: PoseResolver & { pose: (id: string) => Record<string, BonePose> | null } = {
    frame: tl.frame,
    start: tl.start,
    curve: (id) => byId.get(id)?.curve ?? null,
    world: (id) => {
      const hit = worlds.get(id);
      if (hit) return hit;
      const o = byId.get(id);
      if (!o) return null;
      // a dependency cycle falls back to the unconstrained transform
      if (visiting.has(id)) return objectMatrix(o);
      visiting.add(id);
      const W = o.constraints?.some((c) => c.enabled) ? constrainedWorld(o, objectMatrix(o), r) : objectMatrix(o);
      visiting.delete(id);
      worlds.set(id, W);
      return W;
    },
    pose: (id) => {
      const hit = poses.get(id);
      if (hit) return hit;
      const o = byId.get(id);
      if (!o?.armature) return null;
      const key = `pose:${id}`;
      if (visiting.has(key)) return o.armature.pose;
      visiting.add(key);
      const p = solvePose(o.armature, o.id, r.world(o.id) ?? objectMatrix(o), r);
      visiting.delete(key);
      poses.set(id, p);
      return p;
    },
    bone: (armId, boneId) => {
      const o = byId.get(armId);
      if (!o?.armature) return null;
      const p = r.pose(armId) ?? o.armature.pose;
      const F = boneFrames(o.armature, p).posed.get(boneId);
      const W = r.world(armId);
      return F && W ? W.clone().multiply(F) : null;
    },
  };
  return r;
}

/** The document as it is shown and rendered (cached per document). */
export function evalDoc(doc: StudioDoc): StudioDoc {
  const hit = cache.get(doc);
  if (hit) return hit;
  const d = applyDrivers(doc);
  if (!d.objects.some(needsEval)) {
    const r = sceneExtras.fn(d);
    cache.set(doc, r);
    return r;
  }
  const r = makeResolver(d);
  const objects = d.objects.map((o) => {
    if (!needsEval(o)) return o;
    let out = o;
    if (o.constraints?.some((c) => c.enabled)) {
      const W = r.world(o.id)!;
      const p = new Vector3(), q = new Quaternion(), s = new Vector3();
      W.decompose(p, q, s);
      const e = new Euler().setFromQuaternion(q, 'XYZ');
      out = { ...out, position: [p.x, p.y, p.z], rotation: [e.x, e.y, e.z], scale: [s.x, s.y, s.z] };
    }
    if (o.armature && hasBoneConstraints(o.armature)) {
      const pose = r.pose(o.id);
      if (pose && pose !== o.armature.pose) out = { ...out, armature: { ...o.armature, pose } };
    }
    if (o.shapeKeys?.keys.length && !o.shapeKeys.editing) {
      // the evaluated object carries the mixed mesh (and no keys, so nothing mixes twice)
      out = { ...out, mesh: mixShapeKeys(o), shapeKeys: undefined };
    }
    return out;
  });
  const out = sceneExtras.fn({ ...d, objects });
  cache.set(doc, out);
  return out;
}

/** Evaluated world matrix of one object. */
export function evaluatedWorld(doc: StudioDoc, id: string): Matrix4 | null {
  const o = evalDoc(doc).objects.find((x) => x.id === id);
  return o ? objectMatrix(o) : null;
}
