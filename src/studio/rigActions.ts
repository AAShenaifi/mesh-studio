// Armature commands (with undo): bones, parenting meshes with automatic weights, posing and weight painting.
import { Matrix4, Vector3 } from 'three';
import { newModifier } from './mesh/modifiers';
import { emptyMesh, activeObject, addObject, fail, isMesh, objectMatrix, say, sid, useStudio, withObject } from './store';
import { autoWeights, boneLength, IDENTITY_POSE, mirrorName, newBone, normalizeGroups, uniqueBoneName } from './rig';
import type { ArmatureData, Bone, BonePose, StudioObject } from './types';

type V3 = [number, number, number];

export function addArmature(): StudioObject {
  const s = useStudio.getState();
  const bone = newBone('Bone', [0, 0, 0], [0, 0, 20]);
  const armature: ArmatureData = { bones: [bone], pose: {}, inFront: true };
  const o = addObject('Armature', emptyMesh(), [...s.doc.cursor], { kind: 'armature', armature, materials: [] });
  useStudio.setState({ activeBone: bone.id });
  return o;
}

const armOf = (id?: string) => {
  const s = useStudio.getState();
  const o = id ? s.doc.objects.find((x) => x.id === id) : activeObject(s);
  return o?.armature ? o : null;
};

export function updateArmature(fn: (a: ArmatureData) => ArmatureData, label: string, id?: string) {
  const o = armOf(id);
  if (!o) return fail('Select an armature.');
  const s = useStudio.getState();
  s.commit(label, { doc: withObject(s.doc, o.id, { armature: fn(o.armature!) }) });
}

/** New bone: extruded from the active bone's tail (Blender's E), or a new root at the origin. */
export function addBone(opts: { from?: string; head?: V3; tail?: V3; name?: string } = {}): Bone | null {
  const o = armOf();
  if (!o) { fail('Select an armature.'); return null; }
  const a = o.armature!;
  const from = a.bones.find((b) => b.id === (opts.from ?? useStudio.getState().activeBone ?? ''));
  let head: V3 = opts.head ?? [0, 0, 0], tail: V3 = opts.tail ?? [0, 0, 20];
  if (from && !opts.head) {
    const d = [from.tail[0] - from.head[0], from.tail[1] - from.head[1], from.tail[2] - from.head[2]] as V3;
    head = [...from.tail] as V3;
    tail = [from.tail[0] + d[0], from.tail[1] + d[1], from.tail[2] + d[2]];
  }
  const b = newBone(uniqueBoneName(a, opts.name ?? 'Bone'), head, tail, from?.id);
  updateArmature((x) => ({ ...x, bones: [...x.bones, b] }), from ? 'Extrude bone' : 'Add bone');
  useStudio.setState({ activeBone: b.id });
  return b;
}

export function setBone(boneId: string, patch: Partial<Bone>, label = 'Edit bone') {
  const o = armOf();
  if (!o) return;
  const old = o.armature!.bones.find((b) => b.id === boneId);
  if (!old) return;
  if (patch.parent === boneId) return fail('A bone cannot be its own parent.');
  // renaming keeps the vertex groups that follow this bone
  const s = useStudio.getState();
  let doc = withObject(s.doc, o.id, { armature: { ...o.armature!, bones: o.armature!.bones.map((b) => (b.id === boneId ? { ...b, ...patch } : b)) } });
  if (patch.name && patch.name !== old.name) {
    const name = uniqueBoneName({ ...o.armature!, bones: o.armature!.bones.filter((b) => b.id !== boneId) }, patch.name);
    doc = withObject(doc, o.id, { armature: { ...doc.objects.find((x) => x.id === o.id)!.armature!, bones: doc.objects.find((x) => x.id === o.id)!.armature!.bones.map((b) => (b.id === boneId ? { ...b, name } : b)) } });
    doc = {
      ...doc,
      objects: doc.objects.map((m) => {
        if (!m.groups?.[old.name] || !m.modifiers.some((md) => md.type === 'armature' && md.params.object === o.id)) return m;
        const { [old.name]: w, ...rest } = m.groups;
        return { ...m, groups: { ...rest, [name]: w! } };
      }),
    };
  }
  s.commit(label, { doc });
}

export function deleteBone(boneId: string) {
  updateArmature((a) => {
    const gone = a.bones.find((b) => b.id === boneId);
    const { [boneId]: _p, ...pose } = a.pose;
    return { ...a, pose, bones: a.bones.filter((b) => b.id !== boneId).map((b) => (b.parent === boneId ? { ...b, parent: gone?.parent } : b)) };
  }, 'Delete bone');
  useStudio.setState({ activeBone: null });
}

/** Mirrors bones whose names end in .L / .R (or Left / Right) across X (Blender's Symmetrize). */
export function symmetrize() {
  updateArmature((a) => {
    const byName = new Map(a.bones.map((b) => [b.name, b]));
    const added: Bone[] = [];
    const idMap = new Map<string, string>();
    for (const b of a.bones) {
      const mn = mirrorName(b.name);
      if (mn.endsWith('.mirror') || byName.has(mn)) continue;
      const nb: Bone = { ...b, id: sid('b'), name: mn, head: [-b.head[0], b.head[1], b.head[2]], tail: [-b.tail[0], b.tail[1], b.tail[2]], roll: -b.roll };
      idMap.set(b.id, nb.id);
      added.push(nb);
    }
    for (const nb of added) {
      const src = a.bones.find((b) => mirrorName(b.name) === nb.name);
      if (src?.parent) nb.parent = idMap.get(src.parent) ?? src.parent;
    }
    return { ...a, bones: [...a.bones, ...added] };
  }, 'Symmetrize');
}

/** Parents the selected meshes to the armature (Ctrl+P): Armature modifier + automatic or empty weights. */
export function parentToArmature(how: 'auto' | 'empty' | 'none' = 'auto', armId?: string, meshIds?: string[]) {
  const s = useStudio.getState();
  const arm = armId ? s.doc.objects.find((x) => x.id === armId) : s.doc.objects.find((x) => x.kind === 'armature' && (x.id === s.active || s.selected.includes(x.id)));
  if (!arm?.armature) return fail('Select the mesh(es) and then the armature.');
  const meshes = (meshIds ?? s.selected).map((id) => s.doc.objects.find((x) => x.id === id)).filter((x): x is StudioObject => !!x && isMesh(x));
  if (!meshes.length) return fail('Select a mesh to parent.');
  let doc = s.doc;
  for (const m of meshes) {
    const toArm = new Matrix4().copy(objectMatrix(arm)).invert().multiply(objectMatrix(m));
    const groups = { ...(m.groups ?? {}) };
    if (how === 'auto') Object.assign(groups, autoWeights(m.mesh, arm.armature, toArm));
    if (how === 'empty') for (const b of arm.armature.bones) if (!groups[b.name]) groups[b.name] = new Float32Array(m.mesh.v.length / 3);
    const hasMod = m.modifiers.some((md) => md.type === 'armature' && md.params.object === arm.id);
    const md = { ...newModifier('armature', sid('m')), params: { object: arm.id } };
    // the armature deforms first (before subdivision etc.)
    doc = withObject(doc, m.id, { groups, modifiers: hasMod ? m.modifiers : [md, ...m.modifiers] });
  }
  s.commit(how === 'auto' ? 'Parent with automatic weights' : how === 'empty' ? 'Parent with empty groups' : 'Parent to armature', { doc });
  say(`${meshes.length} mesh${meshes.length === 1 ? '' : 'es'} bound to ${arm.name}`);
}

// ------------------------------------------------------------------ pose

export function setPose(boneId: string, patch: Partial<BonePose>, label = 'Pose bone', armId?: string, commit = true) {
  const o = armOf(armId);
  if (!o) return;
  const s = useStudio.getState();
  const p = o.armature!.pose[boneId] ?? IDENTITY_POSE;
  const doc = withObject(s.doc, o.id, { armature: { ...o.armature!, pose: { ...o.armature!.pose, [boneId]: { ...p, ...patch } } } });
  if (commit) s.commit(label, { doc });
  else useStudio.setState({ doc });
}

export function clearPose(all = false) {
  const s = useStudio.getState();
  const o = armOf();
  if (!o) return;
  const b = s.activeBone;
  updateArmature((a) => {
    if (all || !b) return { ...a, pose: {} };
    const { [b]: _x, ...rest } = a.pose;
    return { ...a, pose: rest };
  }, all ? 'Clear pose' : 'Clear bone pose');
}

/** Copies the pose of .L bones to their .R twins mirrored (Paste pose flipped). */
export function mirrorPose() {
  updateArmature((a) => {
    const pose = { ...a.pose };
    for (const b of a.bones) {
      const twin = a.bones.find((x) => x.name === mirrorName(b.name));
      const p = a.pose[b.id];
      if (!twin || !p) continue;
      pose[twin.id] = { rot: [p.rot[0], -p.rot[1], -p.rot[2]], loc: [-p.loc[0], p.loc[1], p.loc[2]], scale: [...p.scale] as V3 };
    }
    return { ...a, pose };
  }, 'Mirror pose');
}

// ------------------------------------------------------------------ weights

/** Working copy of a mesh's groups while a weight stroke runs. */
export interface WeightStroke {
  objId: string;
  groups: Record<string, Float32Array>;
  group: string;
}
export function beginWeightStroke(objId: string, group: string): WeightStroke | null {
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === objId);
  if (!o || !isMesh(o)) return null;
  const nv = o.mesh.v.length / 3;
  const groups: Record<string, Float32Array> = {};
  for (const [k, w] of Object.entries(o.groups ?? {})) groups[k] = w.slice();
  if (!groups[group]) groups[group] = new Float32Array(nv);
  return { objId, groups, group };
}

/** One weight-paint dab around a mesh-local point. */
export function weightDab(ws: WeightStroke, verts: Float32Array, center: V3, radius: number, b: { tool: 'add' | 'subtract' | 'draw' | 'blur'; weight: number; strength: number }, nb?: { off: Uint32Array; idx: Uint32Array }) {
  const w = ws.groups[ws.group]!;
  const r2 = radius * radius;
  const touched: number[] = [];
  for (let i = 0; i < w.length; i++) {
    const dx = verts[i * 3]! - center[0], dy = verts[i * 3 + 1]! - center[1], dz = verts[i * 3 + 2]! - center[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r2) continue;
    const t = 1 - Math.sqrt(d2) / radius;
    const a = b.strength * t * t * (3 - 2 * t);
    touched.push(i);
    if (b.tool === 'add') w[i] = Math.min(1, w[i]! + a * b.weight);
    else if (b.tool === 'subtract') w[i] = Math.max(0, w[i]! - a * b.weight);
    else if (b.tool === 'draw') w[i] = w[i]! + (b.weight - w[i]!) * a;
    else if (b.tool === 'blur' && nb) {
      let s = 0, n = 0;
      for (let k = nb.off[i]!; k < nb.off[i + 1]!; k++) { s += w[nb.idx[k]!]!; n++; }
      if (n) w[i] = w[i]! + (s / n - w[i]!) * a;
    }
  }
  return touched;
}

export function endWeightStroke(ws: WeightStroke, normalize: boolean, boneNames: string[]) {
  if (normalize) normalizeGroups(ws.groups, boneNames.filter((n) => ws.groups[n]), ws.group);
  const s = useStudio.getState();
  s.commit('Weight paint', { doc: withObject(s.doc, ws.objId, { groups: ws.groups }) });
}

export function setGroups(objId: string, groups: Record<string, Float32Array>, label: string) {
  const s = useStudio.getState();
  s.commit(label, { doc: withObject(s.doc, objId, { groups }) });
}

/** Bone length helper for the UI. */
export const lengthOf = boneLength;
void Vector3;
