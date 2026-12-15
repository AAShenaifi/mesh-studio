// Shape keys (Blender's relative keys): Basis = the mesh, named keys store absolute positions, the
// result is Basis + Σ value × (key − its "relative to" key) (optionally scaled by a vertex group).
// Editing a key in Edit / Sculpt mode swaps it into the mesh and stores it back when leaving.
import { nVerts, type Poly } from './mesh/poly';
import { activeObject, fail, say, sid, timelineOf, useStudio, withObject } from './store';
import type { StudioDoc, StudioObject } from './types';
import type { ShapeKey, ShapeKeyData } from './rigTypes';

export const keyOf = (sk: ShapeKeyData | undefined, i: number): ShapeKey | null => (sk && i > 0 ? sk.keys[i - 1] ?? null : null);

/** Positions of a key by id ('' = Basis). */
function keyData(base: Float32Array, sk: ShapeKeyData, id: string): Float32Array {
  if (!id) return base;
  return sk.keys.find((k) => k.id === id)?.data ?? base;
}

const mixCache = new WeakMap<Poly, { sk: ShapeKeyData; groups: unknown; out: Poly }>();

/** Mixed mesh (no change when there are no keys, all values are 0 or the object is being edited). */
export function mixShapeKeys(o: StudioObject): Poly {
  const sk = o.shapeKeys;
  if (!sk || !sk.keys.length || sk.editing) return o.mesh;
  const hit = mixCache.get(o.mesh);
  if (hit && hit.sk === sk && hit.groups === o.groups) return hit.out;
  const base = o.mesh.v;
  const n = base.length;
  const active = keyOf(sk, sk.active);
  const list = sk.pin ? (active ? [{ k: active, w: 1 }] : []) : sk.keys.filter((k) => !k.mute && k.value !== 0).map((k) => ({ k, w: k.value }));
  if (!list.length) return o.mesh;
  const v = base.slice();
  for (const { k, w } of list) {
    if (k.data.length !== n) continue;
    const ref = keyData(base, sk, k.relativeTo === k.id ? '' : k.relativeTo);
    const g = k.vertexGroup ? o.groups?.[k.vertexGroup] : undefined;
    for (let i = 0; i < n; i++) {
      const gw = g ? g[(i / 3) | 0] ?? 0 : 1;
      v[i] = v[i]! + w * gw * (k.data[i]! - ref[i]!);
    }
  }
  const out = { ...o.mesh, v };
  mixCache.set(o.mesh, { sk, groups: o.groups, out });
  return out;
}

// ---------------------------------------------------------------- editing commands

function patchKeys(o: StudioObject, sk: ShapeKeyData | undefined, label: string, extra: Partial<StudioObject> = {}, commit = true) {
  const s = useStudio.getState();
  const doc = withObject(s.doc, o.id, { shapeKeys: sk, ...extra });
  if (commit) s.commit(label, { doc });
  else useStudio.setState({ doc });
}

const target = (id?: string) => {
  const s = useStudio.getState();
  const o = id ? s.doc.objects.find((x) => x.id === id) : activeObject(s);
  if (!o || (o.kind ?? 'mesh') !== 'mesh') { fail('Select a mesh object.'); return null; }
  return o;
};

/** Adds the Basis (first time) or a new key (copy of the basis, or of the current mix). */
export function addShapeKey(opts: { id?: string; name?: string; fromMix?: boolean } = {}): ShapeKey | null {
  const o = target(opts.id);
  if (!o) return null;
  if (o.shapeKeys?.editing) { fail('Leave Edit mode first.'); return null; }
  const sk: ShapeKeyData = o.shapeKeys ? { ...o.shapeKeys, keys: [...o.shapeKeys.keys] } : { basisName: 'Basis', keys: [], active: 0 };
  if (!o.shapeKeys) {
    // the first click creates only the Basis (like Blender)
    if (!opts.name && !opts.fromMix) { patchKeys(o, sk, 'Add Basis'); return null; }
  }
  const data = opts.fromMix ? mixShapeKeys(o).v.slice() : o.mesh.v.slice();
  const names = new Set(sk.keys.map((k) => k.name));
  let name = opts.name ?? (opts.fromMix ? 'Mix' : 'Key 1');
  if (!opts.name) for (let i = 1; names.has(name); i++) name = opts.fromMix ? `Mix.${String(i).padStart(3, '0')}` : `Key ${i + 1}`;
  const key: ShapeKey = { id: sid('sk'), name, data, value: 0, min: 0, max: 1, relativeTo: '', mute: false };
  sk.keys.push(key);
  sk.active = sk.keys.length;
  patchKeys(o, sk, opts.fromMix ? 'New shape from mix' : 'Add shape key');
  return key;
}

export function removeShapeKey(index: number, id?: string) {
  const o = target(id);
  if (!o?.shapeKeys) return;
  if (o.shapeKeys.editing) return fail('Leave Edit mode first.');
  if (index === 0) {
    // removing the Basis removes every key (the mesh keeps the basis shape)
    patchKeys(o, undefined, 'Remove all shape keys');
    return;
  }
  const gone = o.shapeKeys.keys[index - 1];
  const keys = o.shapeKeys.keys.filter((_, i) => i !== index - 1).map((k) => (k.relativeTo === gone?.id ? { ...k, relativeTo: '' } : k));
  const anim = o.anim && gone ? Object.fromEntries(Object.entries(o.anim).filter(([ch]) => ch !== `key.${gone.id}`)) : o.anim;
  patchKeys(o, { ...o.shapeKeys, keys, active: Math.min(o.shapeKeys.active, keys.length) }, 'Remove shape key', { anim, drivers: o.drivers?.filter((d) => d.channel !== `key.${gone?.id}`) });
}

export function setShapeKey(keyId: string, patch: Partial<ShapeKey>, label = 'Shape key', id?: string, commit = true) {
  const o = target(id);
  if (!o?.shapeKeys) return;
  const keys = o.shapeKeys.keys.map((k) => (k.id === keyId ? { ...k, ...patch, value: patch.value !== undefined ? Math.max(patch.min ?? k.min, Math.min(patch.max ?? k.max, patch.value)) : k.value } : k));
  patchKeys(o, { ...o.shapeKeys, keys }, label, {}, commit);
}

export function setActiveShapeKey(index: number, id?: string) {
  const o = target(id);
  if (!o?.shapeKeys) return;
  if (o.shapeKeys.editing) return fail('Leave Edit mode to switch the edited key.');
  patchKeys(o, { ...o.shapeKeys, active: Math.max(0, Math.min(o.shapeKeys.keys.length, index)) }, 'Active shape key', {}, false);
}

export function setShapeKeyData(patch: Partial<ShapeKeyData>, id?: string) {
  const o = target(id);
  if (!o?.shapeKeys) return;
  patchKeys(o, { ...o.shapeKeys, ...patch }, 'Shape keys');
}

/** Keyframes a key's value at the current frame (channel "key.<id>"). */
export function keyShapeValue(keyId: string, id?: string) {
  const o = target(id);
  const k = o?.shapeKeys?.keys.find((x) => x.id === keyId);
  if (!o || !k) return;
  const s = useStudio.getState();
  const frame = timelineOf(s.doc).frame;
  const ch = `key.${keyId}`;
  const keys = (o.anim?.[ch] ?? []).filter((x) => x.frame !== frame);
  keys.push({ frame, value: k.value, interp: 'bezier' });
  keys.sort((a, b) => a.frame - b.frame);
  s.commit(`Key "${k.name}" (frame ${frame})`, { doc: withObject(s.doc, o.id, { anim: { ...(o.anim ?? {}), [ch]: keys } }) });
  say(`Keyframed ${k.name} = ${k.value.toFixed(3)} at frame ${frame}`);
}

/** Bakes the current mix into the basis and removes the keys (Apply all shape keys). */
export function applyMix(id?: string) {
  const o = target(id);
  if (!o?.shapeKeys) return;
  const mesh = mixShapeKeys(o);
  patchKeys(o, undefined, 'Apply shape keys', { mesh });
}

// ---------------------------------------------------------------- edit / sculpt the active key

/**
 * For every point of `to`, up to 4 nearest vertices of `from` with inverse-distance weights (an exact
 * match gets weight 1), so new vertices (edge midpoints, face centres) blend their neighbours' offsets.
 */
function nearestMap(from: Float32Array, to: Float32Array): { idx: Int32Array; w: Float32Array } {
  const K = 4;
  const n = from.length / 3;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < from.length; i++) { lo = Math.min(lo, from[i]!); hi = Math.max(hi, from[i]!); }
  const cell = Math.max(1e-6, (hi - lo) / Math.max(1, Math.cbrt(n)));
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let i = 0; i < n; i++) { const k = key(from[i * 3]!, from[i * 3 + 1]!, from[i * 3 + 2]!); const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); }
  const m = to.length / 3;
  const idx = new Int32Array(m * K).fill(-1), w = new Float32Array(m * K);
  for (let j = 0; j < m; j++) {
    const x = to[j * 3]!, y = to[j * 3 + 1]!, z = to[j * 3 + 2]!;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    const cand: Array<[number, number]> = [];
    for (let r = 0; r < 64 && (cand.length < K || r < 2); r++) {
      for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let c = -r; c <= r; c++) {
        if (Math.max(Math.abs(a), Math.abs(b), Math.abs(c)) !== r) continue;
        for (const i of grid.get(`${cx + a},${cy + b},${cz + c}`) ?? []) cand.push([i, Math.hypot(from[i * 3]! - x, from[i * 3 + 1]! - y, from[i * 3 + 2]! - z)]);
      }
    }
    cand.sort((p, q) => p[1] - q[1]);
    if (!cand.length) continue;
    if (cand[0]![1] < 1e-6) { idx[j * K] = cand[0]![0]; w[j * K] = 1; continue; }
    // weights over the candidates at about the nearest distance (ties: midpoints / centres)
    const d0 = cand[0]![1];
    const use = cand.slice(0, K).filter(([, d]) => d <= d0 * 1.01 + 1e-9);
    let sum = 0;
    use.forEach(([i, d], k) => { idx[j * K + k] = i; w[j * K + k] = 1 / d; sum += 1 / d; });
    for (let k = 0; k < use.length; k++) w[j * K + k] = w[j * K + k]! / sum;
  }
  return { idx, w };
}

/** Called when the object enters Edit or Sculpt mode: the mesh shows the active key. */
export function beginKeyEdit(o: StudioObject): StudioObject {
  const sk = o.shapeKeys;
  if (!sk || sk.editing) return o;
  const k = keyOf(sk, sk.active);
  const basis = o.mesh.v.slice();
  const editing = { key: sk.active, basis, before: (k?.data ?? basis).slice() };
  if (k && k.data.length === o.mesh.v.length) return { ...o, mesh: { ...o.mesh, v: k.data.slice() }, shapeKeys: { ...sk, editing } };
  return { ...o, shapeKeys: { ...sk, editing } };
}

/** Called when leaving Edit / Sculpt mode: the edits go back into the key; other keys follow topology changes. */
export function endKeyEdit(o: StudioObject): StudioObject {
  const sk = o.shapeKeys;
  if (!sk?.editing) return o;
  const { key, basis, before } = sk.editing;
  const edited = o.mesh.v;
  const same = edited.length === before.length;
  const keys = sk.keys.map((k) => ({ ...k }));
  let newBasis: Float32Array;
  if (same) {
    if (key === 0) {
      // edits of the Basis carry over to the keys (they keep their offsets)
      newBasis = edited.slice();
      for (const k of keys) {
        if (k.data.length !== edited.length) continue;
        const d = k.data.slice();
        for (let i = 0; i < d.length; i++) d[i] = d[i]! + (edited[i]! - basis[i]!);
        k.data = d;
      }
    } else {
      newBasis = basis;
      const k = keys[key - 1];
      if (k) k.data = edited.slice();
    }
  } else {
    // topology changed: every key takes the offset of the nearest old vertex
    const map = nearestMap(before, edited);
    const nv = edited.length / 3;
    /** Offset of `data` from the edited key's old shape, blended over the nearest old vertices. */
    const off = (data: Float32Array, j: number, c: number) => {
      let s = 0;
      for (let k = 0; k < 4; k++) { const i = map.idx[j * 4 + k]!; if (i >= 0) s += map.w[j * 4 + k]! * (data[i * 3 + c]! - before[i * 3 + c]!); }
      return s;
    };
    // the edited key is exact; the basis and other keys follow by offsets from it
    const editedKey = key > 0 ? keys[key - 1] : null;
    const oldBasis = basis;
    newBasis = new Float32Array(nv * 3);
    for (let j = 0; j < nv; j++) for (let c = 0; c < 3; c++) newBasis[j * 3 + c] = edited[j * 3 + c]! + (editedKey ? off(oldBasis, j, c) : 0);
    for (const k of keys) {
      if (k === editedKey) { k.data = edited.slice(); continue; }
      if (k.data.length !== before.length) { k.data = newBasis.slice(); continue; }
      const d = new Float32Array(nv * 3);
      for (let j = 0; j < nv; j++) for (let c = 0; c < 3; c++) d[j * 3 + c] = newBasis[j * 3 + c]! + off(k.data, j, c) - off(oldBasis, j, c);
      k.data = d;
    }
  }
  const { editing: _e, ...rest } = sk;
  void _e;
  return { ...o, mesh: { ...o.mesh, v: newBasis }, shapeKeys: { ...rest, keys } };
}

export const shapeKeyCount = (o: StudioObject) => (o.shapeKeys ? o.shapeKeys.keys.length + 1 : 0);

/** Basis and one mesh per key (value 1, relative to its reference) through the modifier stack, for glTF morph targets. */
export async function morphTargets(o: StudioObject, doc: StudioDoc): Promise<{ base: Poly; targets: Array<{ name: string; mesh: Poly; weight: number }> } | null> {
  const sk = o.shapeKeys;
  if (!sk?.keys.length || sk.editing) return null;
  const { evaluatedMesh } = await import('./eval');
  const plain = { ...o, shapeKeys: undefined };
  const base = await evaluatedMesh(plain, doc);
  const targets: Array<{ name: string; mesh: Poly; weight: number }> = [];
  for (const k of sk.keys) {
    if (k.data.length !== o.mesh.v.length) continue;
    const ref = keyData(o.mesh.v, sk, k.relativeTo === k.id ? '' : k.relativeTo);
    const v = o.mesh.v.slice();
    for (let i = 0; i < v.length; i++) v[i] = v[i]! + k.data[i]! - ref[i]!;
    const mesh = await evaluatedMesh({ ...plain, mesh: { ...o.mesh, v } }, doc);
    if (nVerts(mesh) !== nVerts(base)) continue;
    targets.push({ name: k.name, mesh, weight: k.mute ? 0 : k.value });
  }
  return { base, targets };
}
