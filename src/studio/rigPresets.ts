// Ready-made control rigs, and motion capture (BVH) import.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { newConstraint } from './constraints';
import { newBone, restMatrix } from './rig';
import { addObject, emptyMesh, say, sid, timelineOf, useStudio } from './store';
import type { BoneCollection } from './ext/types';
import type { ArmatureData, Bone, Keyframe } from './types';
import type { V3 } from './mesh/poly';

type Spec = [name: string, head: V3, tail: V3, parent?: string];

/** Deforming bones of a person, 180 mm tall, standing with the arms out to the sides. Left side only; the right is mirrored. */
const HUMAN: Spec[] = [
  ['Hips', [0, 0, 92], [0, 0, 104]], ['Spine', [0, 0, 104], [0, 0, 120], 'Hips'], ['Chest', [0, 0, 120], [0, 0, 142], 'Spine'], ['Neck', [0, 0, 148], [0, 0, 156], 'Chest'], ['Head', [0, 0, 156], [0, 0, 178], 'Neck'],
  ['Shoulder.L', [2, 0, 144], [15, 0, 145], 'Chest'], ['Upper arm.L', [16, 0, 145], [43, 1, 145], 'Shoulder.L'], ['Forearm.L', [43, 1, 145], [68, 0, 145], 'Upper arm.L'], ['Hand.L', [68, 0, 145], [77, 0, 145], 'Forearm.L'],
  ['Thumb 1.L', [71, -2, 144], [75, -5, 143], 'Hand.L'], ['Thumb 2.L', [75, -5, 143], [78, -7, 143], 'Thumb 1.L'],
  ...['Index', 'Middle', 'Ring', 'Little'].flatMap((n, i): Spec[] => { const y = -3 + i * 2, l = [4.5, 5, 4.5, 3.6][i]!; return [[`${n} 1.L`, [78, y, 145], [78 + l, y, 145], 'Hand.L'], [`${n} 2.L`, [78 + l, y, 145], [78 + l * 1.7, y, 145], `${n} 1.L`], [`${n} 3.L`, [78 + l * 1.7, y, 145], [78 + l * 2.2, y, 145], `${n} 2.L`]]; }),
  ['Thigh.L', [9, 0, 92], [9, -1, 50], 'Hips'], ['Shin.L', [9, -1, 50], [9, 1, 9], 'Thigh.L'], ['Foot.L', [9, 1, 9], [9, -11, 2], 'Shin.L'], ['Toes.L', [9, -11, 2], [9, -17, 2], 'Foot.L'],
];
const QUADRUPED: Spec[] = [
  ['Hips', [0, 40, 70], [0, 25, 72]], ['Spine 1', [0, 25, 72], [0, 5, 73], 'Hips'], ['Spine 2', [0, 5, 73], [0, -15, 72], 'Spine 1'], ['Chest', [0, -15, 72], [0, -35, 72], 'Spine 2'], ['Neck', [0, -38, 74], [0, -55, 92], 'Chest'], ['Head', [0, -55, 92], [0, -75, 90], 'Neck'], ['Jaw', [0, -58, 88], [0, -73, 85], 'Head'],
  ['Tail 1', [0, 42, 70], [0, 58, 64], 'Hips'], ['Tail 2', [0, 58, 64], [0, 72, 54], 'Tail 1'], ['Tail 3', [0, 72, 54], [0, 82, 42], 'Tail 2'],
  ['Shoulder.L', [7, -28, 72], [9, -38, 54], 'Chest'], ['Upper arm.L', [9, -38, 54], [9, -26, 36], 'Shoulder.L'], ['Forearm.L', [9, -26, 36], [9, -31, 10], 'Upper arm.L'], ['Front paw.L', [9, -31, 10], [9, -37, 2], 'Forearm.L'],
  ['Thigh.L', [8, 38, 66], [9, 28, 42], 'Hips'], ['Shin.L', [9, 28, 42], [9, 46, 22], 'Thigh.L'], ['Hock.L', [9, 46, 22], [9, 41, 6], 'Shin.L'], ['Back paw.L', [9, 41, 6], [9, 34, 2], 'Hock.L'],
];
interface Limb { name: string; end: string; chain: number; pole: V3 }
const LIMBS: Record<'human' | 'quadruped', Limb[]> = {
  human: [{ name: 'Hand', end: 'Forearm', chain: 2, pole: [0, 45, 0] }, { name: 'Foot', end: 'Shin', chain: 2, pole: [0, -50, 0] }],
  quadruped: [{ name: 'Front paw', end: 'Forearm', chain: 2, pole: [0, 40, 0] }, { name: 'Back paw', end: 'Shin', chain: 2, pole: [0, -40, 0] }],
};

/** A rig with deforming bones, IK handles with poles for the limbs, bone groups and handle shapes. */
export function buildRig(kind: 'human' | 'quadruped', armId: string): ArmatureData {
  const left = kind === 'human' ? HUMAN : QUADRUPED;
  const mir = (p: V3): V3 => [-p[0], p[1], p[2]];
  const specs: Spec[] = [...left, ...left.filter((s) => s[0].endsWith('.L')).map(([n, h, t, p]): Spec => [n.replace('.L', '.R'), mir(h), mir(t), p?.replace('.L', '.R')])];
  const ids = new Map<string, Bone>();
  const cols: BoneCollection[] = [{ id: sid('bc'), name: 'Handles', visible: true, color: '#ffd166' }, { id: sid('bc'), name: 'Body', visible: true, color: '#8dde8d' }, { id: sid('bc'), name: 'Limbs', visible: true, color: '#8ab8ff' }, { id: sid('bc'), name: 'Fingers', visible: true, color: '#ff9ecb' }];
  const bones: Bone[] = specs.map(([n, h, t, p]) => {
    const b = newBone(n, h, t, p ? ids.get(p)?.id : undefined);
    const finger = /^(Thumb|Index|Middle|Ring|Little) /.test(n);
    b.collections = [cols[finger ? 3 : /\.[LR]$/.test(n) ? 2 : 1]!.id];
    if (/^(Spine|Neck|Tail)/.test(n)) b.bbone = { segments: 6, easeIn: 1, easeOut: 1 };
    ids.set(n, b);
    return b;
  });
  const root = newBone('Root', [0, 0, 0], [0, kind === 'human' ? 25 : 35, 0]);
  Object.assign(root, { deform: false, shape: 'circle', shapeColor: '#ffd166', collections: [cols[0]!.id], shapeScale: 1.4 });
  bones.unshift(root);
  ids.get('Hips')!.parent = root.id;
  Object.assign(ids.get('Hips')!, { shape: 'square', shapeColor: '#ffd166', shapeScale: 2 });
  for (const n of ['Chest', 'Head']) Object.assign(ids.get(n)!, { shape: 'circle', shapeColor: '#8dde8d', shapeScale: 1.1 });
  for (const limb of LIMBS[kind]) for (const side of ['L', 'R']) {
    const end = ids.get(`${limb.end}.${side}`)!, first = ids.get(end.parent ? bones.find((b) => b.id === end.parent)!.name : '')!;
    const at = end.tail;
    const ctl = newBone(`${limb.name} IK.${side}`, [...at], [at[0], at[1] + 10, at[2]], root.id);
    Object.assign(ctl, { deform: false, shape: kind === 'human' && limb.name === 'Hand' ? 'cube' : 'square', shapeColor: side === 'L' ? '#ff8a8a' : '#8ab8ff', shapeScale: 0.9, collections: [cols[0]!.id] });
    const k = first.tail;
    const pole = newBone(`${limb.name} pole.${side}`, [k[0] + limb.pole[0], k[1] + limb.pole[1], k[2] + limb.pole[2]], [k[0] + limb.pole[0], k[1] + limb.pole[1], k[2] + limb.pole[2] + 6], root.id);
    Object.assign(pole, { deform: false, shape: 'diamond', shapeColor: side === 'L' ? '#ff8a8a' : '#8ab8ff', collections: [cols[0]!.id] });
    const c = newConstraint('ik', 'bone');
    Object.assign(c, { name: 'IK', target: armId, subtarget: ctl.id, pole: armId, poleSub: pole.id, chain: limb.chain });
    end.constraints = [c];
    bones.push(ctl, pole);
  }
  return { bones, pose: {}, inFront: true, collections: cols, display: 'octahedral' };
}
export function addRig(kind: 'human' | 'quadruped') {
  const o = addObject(kind === 'human' ? 'Person rig' : 'Animal rig', emptyMesh(), undefined, { kind: 'armature', armature: { bones: [], pose: {}, inFront: true }, materials: [] });
  const s = useStudio.getState();
  useStudio.setState({ doc: { ...s.doc, objects: s.doc.objects.map((x) => (x.id === o.id ? { ...x, armature: buildRig(kind, o.id) } : x)) }, panel: 'rig' });
  say('Scale and place the rig over your model, then select the model and use Rig > Automatic weights. In Pose mode, drag the coloured handles.');
}

/** Turns the IK of a limb on (1) or off (0), or anything between. */
export function setIk(armId: string, boneId: string, influence: number) {
  const s = useStudio.getState();
  s.commit('IK / FK', { doc: { ...s.doc, objects: s.doc.objects.map((o) => (o.id !== armId || !o.armature ? o : { ...o, armature: { ...o.armature, bones: o.armature.bones.map((b) => (b.id !== boneId ? b : { ...b, constraints: b.constraints?.map((c) => (c.type === 'ik' ? { ...c, influence } : c)) })) } })) } });
}

// ---------------------------------------------------------------- BVH

interface Joint { name: string; parent: Joint | null; offset: V3; channels: string[]; end?: V3; kids: Joint[] }

/** Motion capture text: the skeleton and the numbers of every frame. */
export function parseBvh(text: string): { joints: Joint[]; frames: number[][]; frameTime: number } {
  const tok = text.split(/\s+/).filter(Boolean);
  let i = 0;
  const next = () => { const t = tok[i++]; if (t === undefined) throw new Error('The motion file is cut off.'); return t; };
  const num = () => { const v = Number(next()); if (!Number.isFinite(v)) throw new Error('A number in the motion file could not be read.'); return v; };
  if (next().toUpperCase() !== 'HIERARCHY') throw new Error('This is not a BVH motion file.');
  const joints: Joint[] = [];
  const joint = (parent: Joint | null, name: string): Joint => {
    const j: Joint = { name, parent, offset: [0, 0, 0], channels: [], kids: [] };
    joints.push(j);
    if (joints.length > 2000) throw new Error('This skeleton has too many bones.');
    if (next() !== '{') throw new Error('The motion file is not complete.');
    for (;;) {
      const t = next().toUpperCase();
      if (t === '}') return j;
      if (t === 'OFFSET') j.offset = [num(), num(), num()];
      else if (t === 'CHANNELS') { const n = num(); for (let k = 0; k < n; k++) j.channels.push(next()); }
      else if (t === 'JOINT') { let n = next(); while (tok[i] !== '{') n += ` ${next()}`; j.kids.push(joint(j, n)); }
      else if (t === 'END') { next(); if (next() !== '{') throw new Error('The motion file is not complete.'); if (next().toUpperCase() !== 'OFFSET') throw new Error('The motion file is not complete.'); j.end = [num(), num(), num()]; next(); }
      else throw new Error(`Unknown word in the motion file: ${t.slice(0, 30)}.`);
    }
  };
  for (;;) {
    const t = next().toUpperCase();
    if (t === 'ROOT') { let n = next(); while (tok[i] !== '{') n += ` ${next()}`; joint(null, n); } else if (t === 'MOTION') break; else throw new Error('The motion file is not complete.');
  }
  if (next().toUpperCase() !== 'FRAMES:') throw new Error('The motion file has no frames.');
  const n = num();
  next(); next();
  const frameTime = num();
  const ch = joints.reduce((a, j) => a + j.channels.length, 0);
  if (!(n > 0) || !(ch > 0) || tok.length - i < n * ch) throw new Error('The motion file is cut off.');
  const frames: number[][] = [];
  for (let f = 0; f < n; f++) { const r: number[] = []; for (let k = 0; k < ch; k++) r.push(num()); frames.push(r); }
  return { joints, frames, frameTime };
}

/** Skeleton and animation channels from a motion file (centimetres and Y up become millimetres and Z up). */
export function bvhArmature(text: string, unit = 10): { armature: ArmatureData; anim: Record<string, Keyframe[]>; fps: number; frames: number; note: string } {
  const { joints, frames, frameTime } = parseBvh(text);
  const up = (v: V3): Vector3 => new Vector3(v[0] * unit, -v[2] * unit, v[1] * unit);
  const heads = new Map<Joint, Vector3>();
  for (const j of joints) heads.set(j, up(j.offset).add(j.parent ? heads.get(j.parent)! : new Vector3()));
  const bones = new Map<Joint, Bone>();
  const names = new Set<string>();
  for (const j of joints) {
    const h = heads.get(j)!;
    const t = j.kids.length ? j.kids.reduce((a, k) => a.add(heads.get(k)!), new Vector3()).divideScalar(j.kids.length) : h.clone().add(up(j.end ?? [0, 3, 0]));
    if (t.distanceTo(h) < 0.05 * unit) t.copy(h).add(new Vector3(0, 0, 0.5 * unit));
    let name = j.name;
    for (let k = 2; names.has(name); k++) name = `${j.name} ${k}`;
    names.add(name);
    bones.set(j, newBone(name, [h.x, h.y, h.z], [t.x, t.y, t.z], j.parent ? bones.get(j.parent)!.id : undefined));
  }
  // one key per frame of the scene: very fast recordings are thinned out
  const rec = frameTime > 0 ? 1 / frameTime : 30, fps = Math.max(1, Math.min(60, Math.round(rec)));
  const count = Math.min(5000, Math.max(1, Math.round(((frames.length - 1) * fps) / rec) + 1));
  const anim: Record<string, Keyframe[]> = {};
  const C = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2), Ci = C.clone().invert();
  const start = new Map<Joint, number>();
  let at = 0;
  for (const j of joints) { start.set(j, at); at += j.channels.length; }
  for (const j of joints) {
    const b = bones.get(j)!, R = new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(restMatrix(b))), Ri = R.clone().invert();
    const prev = new Euler();
    const keys: Keyframe[][] = [[], [], [], [], [], []];
    const moves = j.channels.some((c) => /position/i.test(c));
    for (let f = 0; f < count; f++) {
      const row = frames[Math.min(frames.length - 1, Math.round((f * rec) / fps))]!;
      const q = new Quaternion(), p: V3 = [...j.offset];
      j.channels.forEach((c, k) => {
        const v = row[start.get(j)! + k]!;
        const m = /^([XYZ])(position|rotation)$/i.exec(c);
        if (!m) return;
        const ax = 'XYZ'.indexOf(m[1]!.toUpperCase());
        if (/rot/i.test(m[2]!)) q.multiply(new Quaternion().setFromAxisAngle(new Vector3(ax === 0 ? 1 : 0, ax === 1 ? 1 : 0, ax === 2 ? 1 : 0), (v * Math.PI) / 180));
        else p[ax] = v;
      });
      const local = Ri.clone().multiply(C).multiply(q).multiply(Ci).multiply(R);
      const e = new Euler().setFromQuaternion(local, 'XYZ');
      // the same turn written with the numbers closest to the frame before
      const near = (a: number, r: number) => a + 2 * Math.PI * Math.round((r - a) / (2 * Math.PI));
      const o1: V3 = [near(e.x, prev.x), near(e.y, prev.y), near(e.z, prev.z)], o2: V3 = [near(e.x + Math.PI, prev.x), near(Math.PI - e.y, prev.y), near(e.z + Math.PI, prev.z)];
      const d = (o: V3) => Math.abs(o[0] - prev.x) + Math.abs(o[1] - prev.y) + Math.abs(o[2] - prev.z);
      const o = f && d(o2) < d(o1) ? o2 : f ? o1 : [e.x, e.y, e.z];
      prev.set(o[0]!, o[1]!, o[2]!);
      for (let k = 0; k < 3; k++) keys[k]!.push({ frame: f + 1, value: o[k]!, interp: 'linear' });
      if (moves) { const l = up(p).add(j.parent ? heads.get(j.parent)! : new Vector3()).sub(heads.get(j)!).applyQuaternion(Ri); [l.x, l.y, l.z].forEach((x, k) => keys[3 + k]!.push({ frame: f + 1, value: x, interp: 'linear' })); }
    }
    for (let k = 0; k < 3; k++) anim[`pose.${b.id}.rot.${k}`] = keys[k]!;
    if (moves) for (let k = 0; k < 3; k++) anim[`pose.${b.id}.loc.${k}`] = keys[3 + k]!;
  }
  return { armature: { bones: [...bones.values()], pose: {}, inFront: true, display: 'stick' }, anim, fps, frames: count, note: count >= 5000 ? ' Only the first 5000 frames were taken.' : '' };
}
export function importBvh(text: string, name: string) {
  const r = bvhArmature(text);
  addObject(name, emptyMesh(), [0, 0, 0], { kind: 'armature', armature: r.armature, anim: r.anim, materials: [] });
  const s = useStudio.getState();
  useStudio.setState({ doc: { ...s.doc, timeline: { ...timelineOf(s.doc), start: 1, end: Math.max(2, r.frames), fps: r.fps } } });
  say(`${r.armature.bones.length} bones, ${r.frames} frames at ${r.fps} fps.${r.note}`);
}
