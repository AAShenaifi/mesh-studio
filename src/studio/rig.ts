// Rigging: armature bone frames (rest / pose), linear blend skinning by vertex groups (named after
// bones, like Blender), automatic weights (bone distance + smoothing) and pose helpers.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { topo, type Poly, type V3 } from './mesh/poly';
import type { ArmatureData, Bone, BonePose } from './types';

export const IDENTITY_POSE: BonePose = { rot: [0, 0, 0], loc: [0, 0, 0], scale: [1, 1, 1] };

/** Rest frame of a bone in armature space: origin at the head, Y along head → tail, rolled about Y. */
export function restMatrix(b: Bone): Matrix4 {
  const head = new Vector3(...b.head), tail = new Vector3(...b.tail);
  const y = tail.clone().sub(head);
  const L = y.length() || 1;
  y.divideScalar(L);
  // reference: Blender aligns the bone's Z to world Z where it can
  const ref = Math.abs(y.z) > 0.999 ? new Vector3(0, -Math.sign(y.z), 0) : new Vector3(0, 0, 1);
  const x = new Vector3().crossVectors(y, ref).normalize();
  const z = new Vector3().crossVectors(x, y).normalize();
  const m = new Matrix4().makeBasis(x, y, z);
  if (b.roll) m.multiply(new Matrix4().makeRotationY(b.roll));
  m.setPosition(head);
  return m;
}

export const boneLength = (b: Bone) => Math.hypot(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]);

/** Bones ordered parents-first. */
export function sortedBones(arm: ArmatureData): Bone[] {
  const out: Bone[] = [];
  const done = new Set<string>();
  const byId = new Map(arm.bones.map((b) => [b.id, b]));
  const visit = (b: Bone, depth = 0) => {
    if (done.has(b.id) || depth > 256) return;
    if (b.parent && byId.has(b.parent)) visit(byId.get(b.parent)!, depth + 1);
    done.add(b.id);
    out.push(b);
  };
  arm.bones.forEach((b) => visit(b));
  return out;
}

export interface BoneFrames {
  rest: Map<string, Matrix4>;
  posed: Map<string, Matrix4>;
  /** posed · rest⁻¹ : moves rest-pose points to the pose. */
  skin: Map<string, Matrix4>;
}

/** Rest, posed and skinning matrices of every bone (armature space). */
export function boneFrames(arm: ArmatureData, pose: Record<string, BonePose> = arm.pose): BoneFrames {
  const rest = new Map<string, Matrix4>(), posed = new Map<string, Matrix4>(), skin = new Map<string, Matrix4>();
  for (const b of sortedBones(arm)) {
    const R = restMatrix(b);
    rest.set(b.id, R);
    const p = pose[b.id] ?? IDENTITY_POSE;
    const local = new Matrix4().compose(new Vector3(...p.loc), new Quaternion().setFromEuler(new Euler(...p.rot, 'XYZ')), new Vector3(...p.scale));
    let P: Matrix4;
    if (b.parent && posed.has(b.parent)) {
      // keep the offset to the parent from the rest pose
      P = posed.get(b.parent)!.clone().multiply(rest.get(b.parent)!.clone().invert()).multiply(R).multiply(local);
    } else P = R.clone().multiply(local);
    posed.set(b.id, P);
    skin.set(b.id, P.clone().multiply(R.clone().invert()));
  }
  return { rest, posed, skin };
}

/** Joints along a bendy bone (one more than its pieces): it leaves and reaches its ends in the direction of its neighbours. */
export function bboneJoints(arm: ArmatureData, b: Bone, frames: Map<string, Matrix4>): Matrix4[] {
  const n = Math.max(1, Math.min(32, Math.round(b.bbone?.segments ?? 1))), L = boneLength(b), M = frames.get(b.id)!;
  const near = (p: V3, q: V3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < Math.max(1e-6, L * 1e-3);
  const inv = M.clone().invert();
  const dir = (o: Bone | undefined) => { const F = o && frames.get(o.id); return F ? new Vector3(0, 1, 0).transformDirection(F).transformDirection(inv) : new Vector3(0, 1, 0); };
  const p = b.parent ? arm.bones.find((x) => x.id === b.parent) : undefined;
  const a = dir(p && near(p.tail, b.head) ? p : undefined), c = dir(arm.bones.find((x) => x.parent === b.id && near(x.head, b.tail)));
  const P1 = a.multiplyScalar(L * 0.39 * (b.bbone?.easeIn ?? 1)), P3 = new Vector3(0, L, 0), P2 = P3.clone().addScaledVector(c, -L * 0.39 * (b.bbone?.easeOut ?? 1));
  const out: Matrix4[] = [], Y = new Vector3(0, 1, 0);
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    const at = new Vector3().addScaledVector(P1, 3 * u * u * t).addScaledVector(P2, 3 * u * t * t).addScaledVector(P3, t ** 3);
    const tan = new Vector3().addScaledVector(P1, 3 * u * u - 6 * u * t).addScaledVector(P2, 6 * u * t - 3 * t * t).addScaledVector(P3, 3 * t * t);
    if (tan.lengthSq() < 1e-12) tan.copy(Y);
    out.push(M.clone().multiply(new Matrix4().compose(at, new Quaternion().setFromUnitVectors(Y, tan.normalize()), new Vector3(1, 1, 1))));
  }
  return out;
}

/** Posed head / tail of each bone (armature space), for drawing. */
export function posedSegments(arm: ArmatureData, pose?: Record<string, BonePose>): Map<string, { head: V3; tail: V3; matrix: Matrix4 }> {
  const f = boneFrames(arm, pose);
  const out = new Map<string, { head: V3; tail: V3; matrix: Matrix4 }>();
  for (const b of arm.bones) {
    const M = f.posed.get(b.id)!;
    const h = new Vector3(0, 0, 0).applyMatrix4(M), t = new Vector3(0, boneLength(b), 0).applyMatrix4(M);
    out.set(b.id, { head: [h.x, h.y, h.z], tail: [t.x, t.y, t.z], matrix: M });
  }
  return out;
}

/**
 * Linear blend skinning. `toArm` maps mesh-local points into armature space (armature⁻¹ · object).
 * Vertices without weights stay where they are.
 */
export function skinMesh(m: Poly, groups: Record<string, Float32Array> | undefined, arm: ArmatureData, toArm: Matrix4, pose?: Record<string, BonePose>): Poly {
  if (!groups) return m;
  const f = boneFrames(arm, pose);
  const nv = m.v.length / 3;
  const back = toArm.clone().invert();
  const bones = arm.bones.filter((b) => b.deform && groups[b.name] && groups[b.name]!.length === nv);
  if (!bones.length) return m;
  const mats = bones.map((b) => back.clone().multiply(f.skin.get(b.id)!).multiply(toArm).elements);
  const ws = bones.map((b) => groups[b.name]!);
  // bendy bones move each vertex with the two joints next to it
  const bent = bones.map((b) => {
    if (!b.bbone || b.bbone.segments < 2) return null;
    const R = bboneJoints(arm, b, f.rest), P = bboneJoints(arm, b, f.posed);
    return { J: R.map((r, i) => back.clone().multiply(P[i]!).multiply(r.clone().invert()).multiply(toArm).elements), L: boneLength(b), I: f.rest.get(b.id)!.clone().invert().multiply(toArm).elements };
  });
  const out = new Float32Array(m.v.length);
  for (let i = 0; i < nv; i++) {
    const x = m.v[i * 3]!, y = m.v[i * 3 + 1]!, z = m.v[i * 3 + 2]!;
    let sw = 0, ox = 0, oy = 0, oz = 0;
    for (let k = 0; k < bones.length; k++) {
      const w = ws[k]![i]!;
      if (w <= 0) continue;
      let e: ArrayLike<number> = mats[k]!;
      const q = bent[k];
      if (q) {
        const I = q.I, n = q.J.length - 1, s = Math.max(0, Math.min(1, (I[1]! * x + I[5]! * y + I[9]! * z + I[13]!) / (q.L || 1))) * n, j = Math.min(n - 1, Math.floor(s)), g = s - j, A = q.J[j]!, B = q.J[j + 1]!;
        const m: number[] = new Array(16);
        for (let r = 0; r < 16; r++) m[r] = A[r]! * (1 - g) + B[r]! * g;
        e = m;
      }
      ox += w * (e[0]! * x + e[4]! * y + e[8]! * z + e[12]!);
      oy += w * (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!);
      oz += w * (e[2]! * x + e[6]! * y + e[10]! * z + e[14]!);
      sw += w;
    }
    if (sw < 1e-8) { out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z; continue; }
    // weights that do not add up to 1 blend toward the rest position
    const rest = Math.max(0, 1 - sw);
    const k2 = sw > 1 ? 1 / sw : 1;
    out[i * 3] = ox * k2 + x * rest;
    out[i * 3 + 1] = oy * k2 + y * rest;
    out[i * 3 + 2] = oz * k2 + z * rest;
  }
  return { ...m, v: out };
}

function segDist(p: Vector3, a: Vector3, b: Vector3) {
  const ab = b.clone().sub(a);
  const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / (ab.lengthSq() || 1)));
  return p.distanceTo(a.clone().addScaledVector(ab, t));
}

/**
 * Automatic weights: each vertex follows its nearest bones (inverse distance⁴, up to 4 bones),
 * then the weights are smoothed over the mesh so joints bend softly.
 */
export function autoWeights(m: Poly, arm: ArmatureData, toArm: Matrix4, smooth = 4): Record<string, Float32Array> {
  const nv = m.v.length / 3;
  const bones = arm.bones.filter((b) => b.deform);
  const segs = bones.map((b) => ({ a: new Vector3(...b.head), b: new Vector3(...b.tail), name: b.name }));
  const W = bones.map(() => new Float32Array(nv));
  const p = new Vector3();
  for (let i = 0; i < nv; i++) {
    p.set(m.v[i * 3]!, m.v[i * 3 + 1]!, m.v[i * 3 + 2]!).applyMatrix4(toArm);
    const d = segs.map((s) => segDist(p, s.a, s.b));
    const order = d.map((_, k) => k).sort((a, b) => d[a]! - d[b]!).slice(0, 4);
    const near = d[order[0]!]! || 1e-6;
    let sum = 0;
    const raw = order.map((k) => { const w = 1 / Math.pow(Math.max(d[k]!, near * 0.05, 1e-6) / near, 4); sum += w; return w; });
    order.forEach((k, j) => { W[k]![i] = raw[j]! / sum; });
  }
  // smoothing over mesh edges
  if (smooth > 0 && bones.length > 1) {
    const t = topo(m);
    const tmp = new Float32Array(nv);
    for (let it = 0; it < smooth; it++) {
      for (const w of W) {
        for (let v = 0; v < nv; v++) {
          let s = w[v]!, n = 1;
          for (let k = t.veo[v]!; k < t.veo[v + 1]!; k++) {
            const e = t.ve[k]!;
            const o = t.edges[e * 2] === v ? t.edges[e * 2 + 1]! : t.edges[e * 2]!;
            s += w[o]!; n++;
          }
          tmp[v] = s / n;
        }
        w.set(tmp);
      }
      // renormalise
      for (let v = 0; v < nv; v++) {
        let s = 0;
        for (const w of W) s += w[v]!;
        if (s > 0) for (const w of W) w[v] = w[v]! / s;
      }
    }
  }
  const out: Record<string, Float32Array> = {};
  bones.forEach((b, k) => { out[b.name] = W[k]!; });
  return out;
}

/** Normalises vertex weights across the given bone groups (every vertex sums to 1 when it has any). */
export function normalizeGroups(groups: Record<string, Float32Array>, names: string[], lock?: string): void {
  const ws = names.map((n) => groups[n]).filter(Boolean) as Float32Array[];
  if (!ws.length) return;
  const nv = ws[0]!.length;
  const locked = lock ? groups[lock] : undefined;
  for (let v = 0; v < nv; v++) {
    if (locked) {
      // the painted group keeps its value, the others share the rest
      const keep = Math.min(1, locked[v]!);
      let others = 0;
      for (const w of ws) if (w !== locked) others += w[v]!;
      if (others > 0) for (const w of ws) if (w !== locked) w[v] = (w[v]! / others) * (1 - keep);
      continue;
    }
    let s = 0;
    for (const w of ws) s += w[v]!;
    if (s > 0) for (const w of ws) w[v] = w[v]! / s;
  }
}

let bid = 0;
export const boneId = () => `b${Date.now().toString(36)}${(bid++).toString(36)}`;

export function newBone(name: string, head: V3, tail: V3, parent?: string): Bone {
  return { id: boneId(), name, head, tail, roll: 0, deform: true, parent };
}

/** A unique bone name ("Bone", "Bone.001", …). */
export function uniqueBoneName(arm: ArmatureData, base: string): string {
  const names = new Set(arm.bones.map((b) => b.name));
  if (!names.has(base)) return base;
  for (let i = 1; ; i++) { const n = `${base}.${String(i).padStart(3, '0')}`; if (!names.has(n)) return n; }
}

/** Mirror name for symmetric rigs (".L" ↔ ".R", "Left" ↔ "Right"). */
export function mirrorName(n: string): string {
  if (/\.L$/.test(n)) return n.replace(/\.L$/, '.R');
  if (/\.R$/.test(n)) return n.replace(/\.R$/, '.L');
  if (/_L$/.test(n)) return n.replace(/_L$/, '_R');
  if (/_R$/.test(n)) return n.replace(/_R$/, '_L');
  if (/Left/.test(n)) return n.replace('Left', 'Right');
  if (/Right/.test(n)) return n.replace('Right', 'Left');
  return `${n}.mirror`;
}
