// Scene organisation and production helpers: collections (with instances), metaballs that melt together, markers,
// reference images, light profiles, motion paths.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { create } from 'zustand';
import { metaMesh } from './generated';
import { animatedDoc } from './anim';
import { evalDoc, sceneExtras } from './depsgraph';
import { boneFrames, boneLength } from './rig';
import { addObject, emptyMesh, fail, isMesh, objectById, objectMatrix, say, sid, timelineOf, updateObject, useStudio } from './store';
import type { Poly, V3 } from './mesh/poly';
import type { Collection, IesProfile, Marker, MetaElement } from './ext/types';
import type { StudioDoc, StudioObject } from './types';

// ---------------------------------------------------------------- collections

const putDoc = (label: string, patch: Partial<StudioDoc>) => { const s = useStudio.getState(); s.commit(label, { doc: { ...s.doc, ...patch } }); };
const doc = () => useStudio.getState().doc;

export function addCollection(name = 'Collection', ids: string[] = useStudio.getState().selected): string {
  const d = doc(), list = d.collections ?? [];
  let n = name;
  for (let i = 2; list.some((c) => c.name === n); i++) n = `${name} ${i}`;
  const c: Collection = { id: sid('col'), name: n };
  putDoc('Add collection', { collections: [...list, c], objects: d.objects.map((o) => (ids.includes(o.id) ? { ...o, collections: [c.id] } : o)) });
  return c.id;
}
export const setCollection = (id: string, p: Partial<Collection>) => putDoc('Edit collection', { collections: (doc().collections ?? []).map((c) => (c.id === id ? { ...c, ...p } : c)) });
/** The objects stay; they are only no longer grouped. */
export const removeCollection = (id: string) => putDoc('Remove collection', { collections: (doc().collections ?? []).filter((c) => c.id !== id), objects: doc().objects.map((o) => (o.collections?.includes(id) ? { ...o, collections: o.collections.filter((x) => x !== id) } : o.instanceCollection === id ? { ...o, instanceCollection: undefined } : o)) });
export const moveToCollection = (id: string, ids: string[]) => putDoc('Move to collection', { objects: doc().objects.map((o) => (ids.includes(o.id) ? { ...o, collections: id ? [id] : undefined } : o)) });
/** A linked copy of everything in a collection: it follows every change to the originals. */
export function addInstance(id: string) {
  const c = doc().collections?.find((x) => x.id === id);
  if (!c) return;
  addObject(`${c.name} copy`, emptyMesh(), undefined, { kind: 'empty', materials: [], instanceCollection: id });
  say('Move the copy with G. It shows everything in the collection.');
}

// ---------------------------------------------------------------- evaluation: visibility, instances, metaballs

const metaCache = new Map<string, Poly>();
const round = (n: number) => Math.round(n * 1e5) / 1e5;

/** Elements of other metaballs, seen from this one. */
export function mergedElements(base: StudioObject, all: StudioObject[]): Array<MetaElement & { inv?: number[]; grow?: number }> {
  const B = objectMatrix(base).invert();
  return all.flatMap((o) => {
    if (o.id === base.id) return o.meta!.elements;
    const M = B.clone().multiply(objectMatrix(o));
    const s = new Vector3().setFromMatrixScale(M);
    return o.meta!.elements.map((e) => ({ ...e, inv: M.clone().invert().toArray().map(round), grow: round((s.x + s.y + s.z) / 3) }));
  });
}

sceneExtras.fn = (d: StudioDoc): StudioDoc => {
  const cols = d.collections ?? [];
  const metas = d.objects.filter((o) => o.meta && o.meta.merge !== false && o.visible);
  const inst = cols.length ? d.objects.filter((o) => o.instanceCollection && o.visible) : [];
  if (!cols.some((c) => c.hidden || c.renderHidden) && metas.length < 2 && !inst.length) return d;
  const hidden = new Set(cols.filter((c) => c.hidden).map((c) => c.id)), noRender = new Set(cols.filter((c) => c.renderHidden).map((c) => c.id));
  let objects = d.objects;
  if (inst.length) {
    const extra: StudioObject[] = [];
    for (const e of inst) {
      const c = cols.find((x) => x.id === e.instanceCollection);
      if (!c) continue;
      const E = objectMatrix(e).multiply(new Matrix4().makeTranslation(...((c.offset ?? [0, 0, 0]).map((x) => -x) as V3)));
      for (const o of d.objects) {
        if (!o.collections?.includes(c.id) || o.id === e.id || o.instanceCollection || !o.visible || (!isMesh(o) && o.kind !== 'light')) continue;
        const p = new Vector3(), q = new Quaternion(), s = new Vector3();
        E.clone().multiply(objectMatrix(o)).decompose(p, q, s);
        const r = new Euler().setFromQuaternion(q, 'XYZ');
        extra.push({ ...o, id: `inst:${e.id}:${o.id}`, name: `${e.name} / ${o.name}`, position: [p.x, p.y, p.z], rotation: [r.x, r.y, r.z], scale: [s.x, s.y, s.z], collections: undefined, renderHide: o.renderHide || e.renderHide, physics: undefined });
      }
    }
    objects = [...objects, ...extra];
  }
  if (hidden.size || noRender.size) objects = objects.map((o) => {
    const h = o.collections?.some((c) => hidden.has(c)), r = o.collections?.some((c) => noRender.has(c));
    return h || r ? { ...o, ...(h ? { visible: false } : {}), ...(r ? { renderHide: true } : {}) } : o;
  });
  const join = objects.filter((o) => o.meta && o.meta.merge !== false && o.visible && !o.id.startsWith('inst:'));
  if (join.length > 1) {
    const base = join[0]!;
    const els = mergedElements(base, join);
    const key = JSON.stringify([els, base.meta!.resolution, base.meta!.threshold]);
    let mesh = metaCache.get(key);
    if (!mesh) {
      mesh = metaMesh({ ...base.meta!, elements: els });
      if (metaCache.size > 12) metaCache.delete(metaCache.keys().next().value!);
      metaCache.set(key, mesh);
    }
    const rest = new Set(join.slice(1).map((o) => o.id));
    objects = objects.map((o) => (o.id === base.id ? { ...o, mesh: mesh! } : rest.has(o.id) ? { ...o, mesh: emptyMesh() } : o));
  }
  return { ...d, objects };
};

// ---------------------------------------------------------------- markers

export function addMarker(frame = timelineOf(doc()).frame, name?: string) {
  const list = doc().markers ?? [];
  const m: Marker = { id: sid('mk'), frame, name: name ?? `F${frame}` };
  putDoc('Add marker', { markers: [...list, m].sort((a, b) => a.frame - b.frame) });
  return m.id;
}
export const setMarker = (id: string, p: Partial<Marker>) => putDoc('Edit marker', { markers: (doc().markers ?? []).map((m) => (m.id === id ? { ...m, ...p } : m)).sort((a, b) => a.frame - b.frame) });
export const removeMarker = (id: string) => putDoc('Delete marker', { markers: (doc().markers ?? []).filter((m) => m.id !== id) });

// ---------------------------------------------------------------- reference images

async function readImage(file: File, max = 2048): Promise<{ src: string; width: number; height: number }> {
  const bmp = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} is not a picture this app can read.`); });
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  const alpha = /png|webp|gif|svg/i.test(file.type);
  return { src: c.toDataURL(alpha ? 'image/png' : 'image/jpeg', 0.9), width: bmp.width, height: bmp.height };
}
/** Puts a picture in the scene, standing up and 100 mm wide. */
export async function addRefImage(file: File) {
  try {
    const im = await readImage(file);
    const w = 100, h = (100 * im.height) / im.width;
    addObject(file.name.replace(/\.[^.]+$/, '') || 'Image', emptyMesh(), undefined, { kind: 'image', materials: [], rotation: [Math.PI / 2, 0, 0], image: { src: im.src, width: w, height: h, opacity: 0.6, front: false, render: false } });
    useStudio.setState({ panel: 'object' });
  } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
}

// ---------------------------------------------------------------- light profiles (IES)

/** Photometric file: brightness by angle from straight down, averaged around the lamp. */
export function parseIes(text: string, name = 'Profile'): IesProfile {
  const lines = text.split(/\r\n|\n|\r/);
  const t = lines.findIndex((l) => /^\s*TILT\s*=/i.test(l));
  if (t < 0) throw new Error('This is not an IES light profile.');
  const num = lines.slice(t + 1).join(' ').split(/[\s,]+/).filter(Boolean).map(Number);
  let i = 0;
  if (/INCLUDE/i.test(lines[t]!)) { i++; const n = num[i++]!; i += 2 * n; }
  const [, , mult, nv, nh] = num.slice(i, i + 5) as [number, number, number, number, number];
  i += 13;
  if (!(nv > 1) || !(nh > 0) || nv > 2000 || nh > 2000 || num.length < i + nv + nh + nv * nh) throw new Error('This light profile is incomplete.');
  const V = num.slice(i, i + nv), H = num.slice(i + nv, i + nv + nh), C = num.slice(i + nv + nh, i + nv + nh + nv * nh);
  if ([...V, ...C].some((x) => !Number.isFinite(x))) throw new Error('This light profile has unreadable numbers.');
  // weight of each horizontal angle (half a step at the ends of an open range)
  const w = H.map((_, k) => (nh === 1 ? 1 : ((H[Math.min(nh - 1, k + 1)]! - H[Math.max(0, k - 1)]!) / 2) || 1));
  const sw = w.reduce((a, b) => a + b, 0) || 1;
  const avg = V.map((_, v) => H.reduce((a, _h, k) => a + C[k * nv + v]! * w[k]!, 0) / sw * (mult > 0 ? mult : 1));
  const candela = Array.from({ length: 181 }, (_, a) => {
    if (a < V[0]! - 1e-9 || a > V[nv - 1]! + 1e-9) return 0;
    let k = 0;
    while (k < nv - 2 && V[k + 1]! < a) k++;
    const f = (a - V[k]!) / (V[k + 1]! - V[k]! || 1);
    return Math.max(0, avg[k]! + (avg[k + 1]! - avg[k]!) * Math.max(0, Math.min(1, f)));
  });
  if (!candela.some((x) => x > 0)) throw new Error('This light profile gives no light.');
  return { id: sid('ies'), name, candela };
}
export async function loadIes(file: File, lightId: string) {
  try {
    const p = parseIes(await file.text(), file.name.replace(/\.[^.]+$/, ''));
    const o = objectById(lightId);
    if (!o?.light) return;
    putDoc('Light profile', { iesProfiles: [...(doc().iesProfiles ?? []), p] });
    updateObject(lightId, { light: { ...o.light, ies: p.id } }, 'Light profile');
  } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
}

// ---------------------------------------------------------------- motion paths

export interface MotionPath { id: string; object: string; bone?: string; start: number; pts: Float32Array }
export const useMotion = create<{ paths: MotionPath[] }>()(() => ({ paths: [] }));

/** Where an object's origin (or a bone's end) is on every frame. */
export function motionPath(d: StudioDoc, object: string, bone: string | undefined, from: number, to: number): Float32Array {
  const n = Math.max(0, Math.min(2000, to - from + 1));
  const out = new Float32Array(n * 3), v = new Vector3();
  const tl = timelineOf(d);
  for (let i = 0; i < n; i++) {
    const f = from + i;
    const o = evalDoc(animatedDoc({ ...d, timeline: { ...tl, frame: f } }, f)).objects.find((x) => x.id === object);
    if (!o) continue;
    v.set(0, 0, 0);
    const b = bone ? o.armature?.bones.find((x) => x.id === bone) : undefined;
    if (b) { v.set(0, boneLength(b), 0); const F = boneFrames(o.armature!).posed.get(b.id); if (F) v.applyMatrix4(F); }
    v.applyMatrix4(objectMatrix(o));
    out.set([v.x, v.y, v.z], i * 3);
  }
  return out;
}
export function showMotionPaths() {
  const s = useStudio.getState(), tl = timelineOf(s.doc);
  const want = s.selected.flatMap((id) => { const o = objectById(id, s); return o ? [{ object: id, bone: o.armature && s.mode === 'pose' && s.activeBone ? s.activeBone : undefined }] : []; });
  if (!want.length) return fail('Select an object (or a bone in Pose mode) first.');
  const paths = want.map((w) => ({ id: `${w.object}:${w.bone ?? ''}`, ...w, start: tl.start, pts: motionPath(s.doc, w.object, w.bone, tl.start, tl.end) }));
  useMotion.setState({ paths });
  say(`Motion path of ${paths.length === 1 ? '1 item' : `${paths.length} items`}, frames ${tl.start} to ${Math.min(tl.end, tl.start + 1999)}. Update it after changes.`);
}
export const clearMotionPaths = () => useMotion.setState({ paths: [] });
