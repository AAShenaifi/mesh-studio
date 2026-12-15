// Project files and the autosaved session: the whole scene (meshes, colours,
// transforms, palette, selection), so work survives a refresh or can be moved
// to another computer. Undo history is not kept.
import JSZip from 'jszip';
import { makeGeometry } from '../../scene/geometry';
import type { ObjectSource, SceneObject, Vec3 } from '../../scene/types';
import { useSceneStore } from '../../store/useSceneStore';

export const PROJECT_EXT = 'meshstudio';
const VERSION = 1;

/** One object as stored: local (centred) triangle soup plus everything else of the record. */
export interface StoredObject {
  id: string;
  name: string;
  positions: Float32Array;
  faceColors: Uint16Array;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  visible: boolean;
  source: ObjectSource;
  linkId?: string;
  role?: 'negative';
  /** Role on the plate, own settings, painted regions, calibration bands. */
  slice?: SceneObject['slice'];
}

export interface ProjectData {
  version: number;
  savedAt: number;
  palette: string[];
  selectedIds: string[];
  objects: StoredObject[];
}

/** Snapshot of the current scene (typed arrays are copied, so later edits do not change it). */
export function captureProject(): ProjectData {
  const s = useSceneStore.getState();
  return {
    version: VERSION,
    savedAt: Date.now(),
    palette: [...s.palette],
    selectedIds: [...s.selectedIds],
    objects: s.objects.map((o) => ({
      id: o.id,
      name: o.name,
      positions: (o.geometry.getAttribute('position').array as Float32Array).slice(),
      faceColors: o.faceColors.slice(),
      position: [...o.position] as Vec3,
      rotation: [...o.rotation] as Vec3,
      scale: [...o.scale] as Vec3,
      visible: o.visible,
      source: { ...o.source },
      ...(o.linkId ? { linkId: o.linkId } : {}),
      ...(o.role ? { role: o.role } : {}),
      ...(o.slice ? { slice: structuredClone(o.slice) } : {}),
    })),
  };
}

const ROLES = ['normal', 'blocker', 'enforcer', 'modifier', 'notravel'];
type Values = Record<string, number | string | boolean>;
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Own settings from a file: printer and G-code settings are never taken from a project. */
const cleanValues = (v: unknown): Values => Object.fromEntries(Object.entries(obj(v) ? v : {}).filter(([k, x]) => !/^machine_|gcode|_code$/.test(k) && (typeof x === 'boolean' || typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x)))).slice(0, 700)) as Values;
const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);

/** The slicer part of an object as read from a file or the autosave (files can come from other people). */
function cleanSlice(v: unknown, triangles: number): SceneObject['slice'] | undefined {
  if (!obj(v)) return undefined;
  const out: NonNullable<SceneObject['slice']> = {};
  if (ROLES.includes(v.role as string)) out.role = v.role as 'normal';
  if (obj(v.settings)) out.settings = cleanValues(v.settings);
  if (v.paint instanceof Uint8Array && v.paint.length === triangles) out.paint = v.paint.slice();
  const mode = (m: unknown) => (m === 'infill' || m === 'region' ? { mode: m as 'infill' } : {});
  Object.assign(out, mode(v.mode));
  if (Array.isArray(v.paintMods)) out.paintMods = v.paintMods.slice(0, 4).map((m) => ({ settings: cleanValues(obj(m) ? m.settings : {}), depth: num(obj(m) ? m.depth : 0, 0, 1000) ?? 1, ...mode(obj(m) ? m.mode : '') }));
  if (obj(v.layers) && Array.isArray(v.layers.samples) && Array.isArray(v.layers.ranges)) {
    out.layers = {
      samples: v.layers.samples.filter((x): x is number => num(x, 0, 5) !== undefined),
      step: num(v.layers.step, 0.01, 100) ?? 1,
      ranges: v.layers.ranges.filter((x): x is { from: number; to: number; height: number } => obj(x) && num(x.from, 0, 5000) !== undefined && num(x.to, 0, 5000) !== undefined && num(x.height, 0.01, 5) !== undefined),
    };
  }
  if (v.purge === true) out.purge = true;
  if (obj(v.calibration) && typeof v.calibration.kind === 'string' && Array.isArray(v.calibration.bands)) {
    out.calibration = {
      kind: ['temp', 'flow', 'retract', 'speed', 'fit'].includes(v.calibration.kind) ? v.calibration.kind : 'fit',
      values: (Array.isArray(v.calibration.values) ? v.calibration.values : []).filter((x): x is number => num(x, 0, 400) !== undefined).slice(0, 60),
      bands: v.calibration.bands.slice(0, 60).filter((b): b is Record<string, unknown> => obj(b) && num(b.z0, 0, 5000) !== undefined && num(b.z1, 0, 5000) !== undefined).map((b) => {
        const temp = num(b.temp, 150, 300), speedAbs = num(b.speedAbs, 1, 300), retract = num(b.retract, 0, 12);
        return { z0: b.z0 as number, z1: b.z1 as number, label: String(b.label ?? '').replace(/[^\w .%°/-]/g, '').slice(0, 60), ...(temp ? { temp } : {}), ...(speedAbs ? { speedAbs } : {}), ...(retract !== undefined ? { retract } : {}) };
      }),
    };
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Builds scene objects from stored ones. Colours are mapped into `palette`
 * (missing colours are appended to it). Linked copies get one shared mesh again.
 */
export function objectsFromProject(p: ProjectData, palette: string[]): SceneObject[] {
  const map = p.palette.map((c) => {
    const at = palette.findIndex((x) => x.toLowerCase() === c.toLowerCase());
    if (at >= 0) return at;
    palette.push(c);
    return palette.length - 1;
  });
  const shared = new Map<string, Pick<SceneObject, 'geometry' | 'faceColors'>>();
  return p.objects.map((s) => {
    const linked = s.linkId ? shared.get(s.linkId) : undefined;
    let mesh = linked;
    if (!mesh) {
      const faceColors = Uint16Array.from(s.faceColors, (c) => map[c] ?? 0);
      mesh = { geometry: makeGeometry(s.positions.slice(), faceColors, palette), faceColors };
      if (s.linkId) shared.set(s.linkId, mesh);
    }
    return {
      id: s.id,
      name: s.name,
      ...mesh,
      position: s.position,
      rotation: s.rotation,
      scale: s.scale,
      visible: s.visible,
      source: s.source,
      ...(s.linkId ? { linkId: s.linkId } : {}),
      ...(s.role ? { role: s.role } : {}),
      ...((v) => (v ? { slice: v } : {}))(cleanSlice(s.slice, mesh.faceColors.length)),
    };
  });
}

/** Replaces the scene with a project (one undo step when `undoable`, otherwise a fresh start without history). */
export function loadProjectIntoScene(p: ProjectData, undoable: boolean) {
  const palette = [...p.palette];
  const objects = objectsFromProject(p, palette);
  const ids = new Set(objects.map((o) => o.id));
  const selectedIds = p.selectedIds.filter((id) => ids.has(id));
  const st = useSceneStore.getState();
  if (undoable) st.apply('Open project', { objects, palette, selectedIds });
  else useSceneStore.setState({ objects, palette, selectedIds, past: [], future: [], paintVersion: st.paintVersion + 1 });
}

// ---------------------------------------------------------------- .meshstudio file (zip)

interface ManifestObject extends Omit<StoredObject, 'positions' | 'faceColors' | 'source' | 'slice'> {
  slice?: Omit<NonNullable<StoredObject['slice']>, 'paint'> & { paint?: string };
  mesh: string;
  colors: string;
  source: Omit<ObjectSource, 'image'> & { image?: { file: string; name: string; type: string; settings: unknown } };
}

/** Zip: project.json plus one binary file per mesh (shared by linked copies) and the original images. */
export async function projectToZip(p: ProjectData): Promise<Blob> {
  const zip = new JSZip();
  const meshes = new Map<string, string>();
  const objects: ManifestObject[] = [];
  let n = 0;
  for (const o of p.objects) {
    let file = o.linkId ? meshes.get(o.linkId) : undefined;
    if (!file) {
      file = `meshes/${n++}`;
      zip.file(`${file}.f32`, new Uint8Array(o.positions.buffer, o.positions.byteOffset, o.positions.byteLength).slice());
      zip.file(`${file}.u16`, new Uint8Array(o.faceColors.buffer, o.faceColors.byteOffset, o.faceColors.byteLength).slice());
      if (o.linkId) meshes.set(o.linkId, file);
    }
    const { image, ...rest } = o.source;
    let img: ManifestObject['source']['image'];
    if (image) {
      const name = `images/${n++}-${image.name.replace(/[^\w.-]+/g, '_')}`;
      zip.file(name, image.blob);
      img = { file: name, name: image.name, type: image.blob.type, settings: image.settings };
    }
    const { positions: _p, faceColors: _c, source: _s, slice: sl, ...meta } = o;
    let slice: ManifestObject['slice'];
    if (sl) {
      const { paint, enter: _e, leave: _l, ...restSlice } = sl;
      slice = restSlice;
      if (paint) { const name = `paint/${n++}.u8`; zip.file(name, paint.slice()); slice.paint = name; }
    }
    objects.push({ ...meta, ...(slice ? { slice } : {}), mesh: `${file}.f32`, colors: `${file}.u16`, source: { ...rest, ...(img ? { image: img } : {}) } });
  }
  zip.file('project.json', JSON.stringify({ app: 'Mesh Studio', version: p.version, savedAt: p.savedAt, palette: p.palette, selectedIds: p.selectedIds, objects }, null, 1));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

export class ProjectError extends Error {}

export async function projectFromZip(data: ArrayBuffer | Blob): Promise<ProjectData> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new ProjectError('This is not a Mesh Studio project (not a zip file).');
  }
  const json = zip.file('project.json');
  if (!json) throw new ProjectError('This is not a Mesh Studio project (project.json is missing).');
  const m = JSON.parse(await json.async('string')) as { version: number; savedAt: number; palette: string[]; selectedIds: string[]; objects: ManifestObject[] };
  if (!Array.isArray(m.objects) || !Array.isArray(m.palette)) throw new ProjectError('The project file is damaged.');
  if (m.version > VERSION) throw new ProjectError('This project was saved by a newer Mesh Studio. Reload the page to update.');
  const objects: StoredObject[] = [];
  for (const o of m.objects) {
    const mf = zip.file(o.mesh), cf = zip.file(o.colors);
    if (!mf || !cf) throw new ProjectError(`The project file is damaged (mesh of ${o.name} is missing).`);
    const positions = new Float32Array(await mf.async('arraybuffer'));
    const faceColors = new Uint16Array(await cf.async('arraybuffer'));
    if (positions.length !== faceColors.length * 9) throw new ProjectError(`The project file is damaged (mesh of ${o.name} does not match its colours).`);
    const { image, ...rest } = o.source;
    let src: ObjectSource = rest;
    if (image) {
      const f = zip.file(image.file);
      if (f) src = { ...rest, image: { blob: new Blob([await f.async('arraybuffer')], { type: image.type }), name: image.name, settings: image.settings as never } };
    }
    const { mesh: _m, colors: _c, source: _s, slice: sl, ...meta } = o;
    let slice: StoredObject['slice'];
    if (sl && typeof sl === 'object') {
      const { paint, ...restSlice } = sl;
      slice = restSlice as StoredObject['slice'];
      const pf = typeof paint === 'string' ? zip.file(paint) : null;
      if (pf) slice!.paint = new Uint8Array(await pf.async('arraybuffer'));
    }
    objects.push({ ...meta, ...(slice ? { slice } : {}), positions, faceColors, source: src });
  }
  return { version: m.version, savedAt: m.savedAt, palette: m.palette, selectedIds: m.selectedIds ?? [], objects };
}

// ---------------------------------------------------------------- autosave (IndexedDB)

const DB = 'mesh-studio';
const STORE = 'session';
const KEY = 'last';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error ?? req.error);
      t.onabort = () => reject(t.error ?? new Error('Saving was aborted (storage full?)'));
    });
  } finally {
    db.close();
  }
}

export const saveSession = (p: ProjectData) => tx('readwrite', (s) => s.put(p, KEY)).then(() => undefined);
export const loadSession = () => tx<ProjectData | undefined>('readonly', (s) => s.get(KEY) as IDBRequest<ProjectData | undefined>);
export const clearSession = () => tx('readwrite', (s) => s.delete(KEY)).then(() => undefined);
