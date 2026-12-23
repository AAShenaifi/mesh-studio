// Project version history (Onshape-style): named snapshots of the whole scene kept in this browser
// (IndexedDB), each with a thumbnail, date, branch and parent. Restore, branch from a version, compare two
// versions (or a version with the current scene). Sharing: a single project file that carries the history,
// and a compressed link (the project zipped into the URL hash, size-limited).
import JSZip from 'jszip';
import { create } from 'zustand';
import { useAppStore } from '../../store/useAppStore';
import { useSceneStore } from '../../store/useSceneStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { safeStorage } from '../../settings/safeStorage';
import { saveBlob, safeName } from '../export/writers';
import { PROJECT_EXT, captureProject, loadProjectIntoScene, projectFromZip, projectToZip, type ProjectData } from './project';
import { restoreDocs, withDocs, type WorkspaceData } from '../../collab/docs';

export interface VersionMeta {
  id: string;
  name: string;
  createdAt: number;
  /** Version this one was made from (null for the first one of a history). */
  parentId: string | null;
  branch: string;
  /** Small JPEG of the viewport (data URL), or '' when the view could not be captured. */
  thumbnail: string;
  objects: Array<{ id: string; name: string; tris: number; hash: number }>;
  tris: number;
  /** Merge versions: the head of the branch that was merged in (second parent). */
  mergedFrom?: string;
  /** CAD features and Studio objects in this version (versions saved before they were kept have none). */
  features?: number;
  studioObjects?: number;
  /** Release that froze this version (part number + revision). */
  release?: string;
}

const DB = 'mesh-studio-versions';
const META = 'meta';
const DATA = 'data';
const BRANCH_KEY = 'mesh-studio:branch';
const BASE_KEY = 'mesh-studio:base-version';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(META, { keyPath: 'id' });
      req.result.createObjectStore(DATA);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
  });
}

async function run<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const t = db.transaction(stores, mode);
      const req = fn(t);
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error ?? new Error('Version storage failed'));
      t.onabort = () => reject(t.error ?? new Error('Saving the version was aborted (storage full?)'));
    });
  } finally {
    db.close();
  }
}

interface VersionState {
  versions: VersionMeta[];
  /** Branch new versions go to. */
  branch: string;
  /** Version the current scene was last saved as / restored from. */
  base: string | null;
  error: string | null;
  set: (p: Partial<Omit<VersionState, 'set'>>) => void;
}

export const useVersionStore = create<VersionState>()((set) => ({
  versions: [],
  branch: safeStorage.getItem(BRANCH_KEY) as string | null ?? 'main',
  base: safeStorage.getItem(BASE_KEY) as string | null,
  error: null,
  set: (p) => set(p),
}));

function setBase(base: string | null, branch?: string) {
  if (base) safeStorage.setItem(BASE_KEY, base);
  else safeStorage.removeItem(BASE_KEY);
  if (branch) safeStorage.setItem(BRANCH_KEY, branch);
  useVersionStore.getState().set({ base, ...(branch ? { branch } : {}) });
}

/** Cheap fingerprint of a mesh (detects edited geometry or colours). */
export function meshHash(positions: Float32Array, colors: Uint16Array): number {
  let h = 2166136261 >>> 0;
  const step = Math.max(1, Math.floor(positions.length / 20000));
  for (let i = 0; i < positions.length; i += step) h = Math.imul(h ^ Math.round(positions[i]! * 1000), 16777619) >>> 0;
  for (let i = 0; i < colors.length; i += step) h = Math.imul(h ^ colors[i]!, 16777619) >>> 0;
  return (h ^ positions.length) >>> 0;
}

/** Small JPEG of the viewport for the version list. */
export function captureThumbnail(): string {
  try {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=viewport] canvas') ?? document.querySelector('canvas');
    if (!canvas || !canvas.width) return '';
    const w = 160, h = Math.max(1, Math.round((canvas.height / canvas.width) * 160));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    if (!g) return '';
    g.drawImage(canvas, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.7);
  } catch {
    return '';
  }
}

export async function refreshVersions(): Promise<VersionMeta[]> {
  try {
    const list = ((await run<VersionMeta[]>([META], 'readonly', (t) => t.objectStore(META).getAll() as IDBRequest<VersionMeta[]>)) ?? []).sort((a, b) => b.createdAt - a.createdAt);
    useVersionStore.getState().set({ versions: list, error: null });
    return list;
  } catch (err) {
    useVersionStore.getState().set({ error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

const newVersionId = () => `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function summary(p: ProjectData) {
  const objects = p.objects.map((o) => ({ id: o.id, name: o.name, tris: o.faceColors.length, hash: meshHash(o.positions, o.faceColors) }));
  return { objects, tris: objects.reduce((a, o) => a + o.tris, 0) };
}

// raw access for branches, merges and the workspace backup (src/collab)
export const putVersionData = (key: string, data: unknown) => run([DATA], 'readwrite', (t) => void t.objectStore(DATA).put(data, key));
export const getVersionData = <T>(key: string) => run<T>([DATA], 'readonly', (t) => t.objectStore(DATA).get(key) as IDBRequest<T>);
export const deleteVersionData = (key: string) => run([DATA], 'readwrite', (t) => void t.objectStore(DATA).delete(key));
export const putVersionMeta = (meta: VersionMeta) => run([META], 'readwrite', (t) => void t.objectStore(META).put(meta));
export { setBase as setVersionBase };

async function store(meta: VersionMeta, data: ProjectData) {
  await run([META, DATA], 'readwrite', (t) => {
    t.objectStore(DATA).put(data, meta.id);
    t.objectStore(META).put(meta);
  });
}

/** Saves the current scene as a named version on the current branch. */
export async function saveVersion(name: string, extra: Partial<VersionMeta> = {}): Promise<VersionMeta | null> {
  const s = useSceneStore.getState();
  const data: WorkspaceData = await withDocs(captureProject());
  if (!s.objects.length && !data.cad?.features.length) {
    useAppStore.getState().setNotice('Nothing to save yet: the scene is empty.');
    return null;
  }
  const st = useVersionStore.getState();
  const meta: VersionMeta = {
    id: newVersionId(),
    name: name.trim() || `Version ${st.versions.length + 1}`,
    createdAt: Date.now(),
    parentId: st.base,
    branch: st.branch,
    thumbnail: useSettingsStore.getState().embedProjectPicture ? captureThumbnail() : '',
    ...summary(data),
    features: data.cad?.features.length ?? 0,
    studioObjects: data.studio?.objects.length ?? 0,
    ...extra,
  };
  try {
    await store(meta, data);
  } catch (err) {
    useAppStore.getState().setError(`Could not save the version: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  setBase(meta.id);
  await refreshVersions();
  useAppStore.getState().setReady(`Saved version “${meta.name}” on ${meta.branch}`);
  return meta;
}

export async function loadVersionData(id: string): Promise<WorkspaceData> {
  const data = await run<WorkspaceData>([DATA], 'readonly', (t) => t.objectStore(DATA).get(id) as IDBRequest<WorkspaceData>);
  if (!data) throw new Error('This version is missing from the browser storage.');
  return data;
}

/** Replaces the scene with a version (one undo step); new versions continue its branch. */
export async function restoreVersion(id: string): Promise<boolean> {
  const meta = useVersionStore.getState().versions.find((v) => v.id === id);
  try {
    const data = await loadVersionData(id);
    loadProjectIntoScene(data, true);
    await restoreDocs(data);
  } catch (err) {
    useAppStore.getState().setError(`Could not restore the version: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
  setBase(id, meta?.branch);
  useAppStore.getState().setReady(`Restored version “${meta?.name ?? id}” (Undo brings the previous scene back)`);
  useAppStore.getState().requestCamera('iso');
  return true;
}

/** Starts a new branch from a version: the workspace becomes that version and new versions go to `branch`
 * (the branch registry, drafts and merges live in src/collab/vcs.ts). */
export async function branchFromVersion(id: string, branch: string): Promise<boolean> {
  const { createBranch } = await import('../../collab/vcs');
  return createBranch(id, branch);
}

export async function deleteVersion(id: string) {
  await run([META, DATA], 'readwrite', (t) => {
    t.objectStore(DATA).delete(id);
    t.objectStore(META).delete(id);
  });
  if (useVersionStore.getState().base === id) setBase(null);
  await refreshVersions();
}

export interface CompareRow {
  name: string;
  status: 'added' | 'removed' | 'changed' | 'same' | 'moved';
  trisA: number;
  trisB: number;
}

/** Object-by-object difference between version `a` and `b` (or the current scene when `b` is 'current'). */
export async function compareVersions(a: string, b: string | 'current'): Promise<{ rows: CompareRow[]; trisA: number; trisB: number }> {
  const A = await loadVersionData(a);
  const B = b === 'current' ? captureProject() : await loadVersionData(b);
  const key = (o: ProjectData['objects'][number]) => o.id;
  const mapB = new Map(B.objects.map((o) => [key(o), o]));
  const byNameB = new Map(B.objects.map((o) => [o.name, o]));
  const used = new Set<string>();
  const rows: CompareRow[] = [];
  const same = (x: number[], y: number[]) => x.every((v, i) => Math.abs(v - y[i]!) < 1e-6);
  for (const oa of A.objects) {
    const ob = mapB.get(key(oa)) ?? (byNameB.get(oa.name) && !used.has(byNameB.get(oa.name)!.id) ? byNameB.get(oa.name) : undefined);
    if (!ob) {
      rows.push({ name: oa.name, status: 'removed', trisA: oa.faceColors.length, trisB: 0 });
      continue;
    }
    used.add(ob.id);
    const meshSame = meshHash(oa.positions, oa.faceColors) === meshHash(ob.positions, ob.faceColors);
    const placeSame = same(oa.position, ob.position) && same(oa.rotation, ob.rotation) && same(oa.scale, ob.scale);
    rows.push({ name: ob.name === oa.name ? oa.name : `${oa.name} → ${ob.name}`, status: !meshSame ? 'changed' : !placeSame ? 'moved' : 'same', trisA: oa.faceColors.length, trisB: ob.faceColors.length });
  }
  for (const ob of B.objects) if (!used.has(ob.id)) rows.push({ name: ob.name, status: 'added', trisA: 0, trisB: ob.faceColors.length });
  const tris = (p: ProjectData) => p.objects.reduce((s, o) => s + o.faceColors.length, 0);
  return { rows, trisA: tris(A), trisB: tris(B) };
}

// ---------------------------------------------------------------- sharing

/** Longest share link accepted (characters in the hash). Longer projects go in a file instead. */
export const MAX_LINK = 64 * 1024;
const HASH = '#project=';

const toB64Url = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64Url = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

export class ShareError extends Error {}

/** The scene as a link: the project zip (maximum compression), base64url in the URL hash. Throws when too big. */
export async function makeShareLink(): Promise<string> {
  const s = useSceneStore.getState();
  if (!s.objects.length) throw new ShareError('Nothing to share yet: the scene is empty.');
  const p = captureProject();
  // images (picture sources) are dropped: they only matter for re-editing and make links huge
  p.objects = p.objects.map((o) => (o.source.image ? { ...o, source: { ...o.source, image: undefined } } : o));
  const blob = await projectToZip(p);
  const zip = await JSZip.loadAsync(blob);
  const tight = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  const data = toB64Url(tight);
  if (data.length > MAX_LINK) {
    throw new ShareError(`This project is too big for a link: ${(data.length / 1024).toFixed(0)} KB, links can hold ${MAX_LINK / 1024} KB. Use “Save project file” instead (or simplify the meshes).`);
  }
  return `${location.origin}${location.pathname}${HASH}${data}`;
}

/** Opens a project from a share link's hash (startup). Returns true when one was loaded. */
export async function openSharedLink(hash = location.hash): Promise<boolean> {
  if (!hash.startsWith(HASH)) return false;
  try {
    const p = await projectFromZip(fromB64Url(hash.slice(HASH.length)).buffer as ArrayBuffer);
    loadProjectIntoScene(p, useSceneStore.getState().objects.length > 0);
    const n = p.objects.length;
    useAppStore.getState().setReady(`Opened a shared project: ${n} object${n === 1 ? '' : 's'}`);
    useAppStore.getState().requestCamera('iso');
    return true;
  } catch (err) {
    useAppStore.getState().setError(`This share link could not be opened: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  } finally {
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch {
      /* ignore */
    }
  }
}

/** One .meshstudio file with the current scene plus every saved version (thumbnails included). */
export async function projectFileWithHistory(): Promise<Blob> {
  const zip = await JSZip.loadAsync(await projectToZip(captureProject()));
  const metas = await refreshVersions();
  const index: VersionMeta[] = [];
  for (const m of metas) {
    const data = await loadVersionData(m.id).catch(() => null);
    if (!data) continue;
    zip.file(`versions/${m.id}.${PROJECT_EXT}`, await projectToZip(data));
    index.push(m);
  }
  zip.file('versions/index.json', JSON.stringify({ branch: useVersionStore.getState().branch, base: useVersionStore.getState().base, versions: index }));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

export async function saveProjectFileWithHistory() {
  const s = useSceneStore.getState();
  if (!s.objects.length) {
    useAppStore.getState().setNotice('Nothing to save yet: the scene is empty.');
    return;
  }
  const blob = await useAppStore.getState().run('Save project with history', projectFileWithHistory);
  if (!blob) return;
  const name = `${safeName(s.objects.length === 1 ? s.objects[0]!.name : 'mesh-studio-project')}.${PROJECT_EXT}`;
  const saved = await saveBlob(name, blob);
  if (saved.status !== 'saved') return;
  useAppStore.getState().setReady(`Saved ${saved.name} with ${useVersionStore.getState().versions.length} versions (${(blob.size / 1024 / 1024).toFixed(2)} MB)`);
}

/** Imports the versions carried by a project file (skips ones already here). Returns how many were added. */
export async function importVersionsFrom(data: ArrayBuffer | Blob): Promise<number> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    return 0;
  }
  const idx = zip.file('versions/index.json');
  if (!idx) return 0;
  const { versions } = JSON.parse(await idx.async('string')) as { versions: VersionMeta[] };
  const have = new Set((await refreshVersions()).map((v) => v.id));
  let added = 0;
  for (const m of versions) {
    if (have.has(m.id)) continue;
    const f = zip.file(`versions/${m.id}.${PROJECT_EXT}`);
    if (!f) continue;
    const p = await projectFromZip(await f.async('arraybuffer'));
    await store(m, p);
    added++;
  }
  await refreshVersions();
  return added;
}
