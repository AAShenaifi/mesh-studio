// Whole-workspace backup: every project, version, branch draft, comment, release item and document this
// browser keeps (IndexedDB + localStorage) as one .meshworkspace file; restore puts it all back.
// Optional auto-backup into a folder the user picks (File System Access API, Chrome / Edge).
import JSZip from 'jszip';
import { create } from 'zustand';
import { useAppStore } from '../store/useAppStore';
import { decode, encode, packBlobs, stableEncode, hashString } from './codec';

export const WORKSPACE_EXT = 'meshworkspace';
const FORMAT = 1;
/** Databases that make up the workspace (the backup folder handle stays out of it). */
const DBS = ['mesh-studio', 'mesh-studio-versions'];
const LS_PREFIX = 'mesh-studio';
/** Per-browser keys that never travel (identity, backup target, service-worker switch), and keys holding
 *  secrets: printer connections (API keys, PrusaLink password, Bambu access code) and remote-PC access codes. */
const LS_SKIP = new Set(['mesh-studio:identity', 'mesh-studio:backup', 'mesh-studio:sw', 'mesh-studio:printers', 'mesh-studio:pc-ota-source', 'mesh-studio:w50-remote-cam']);

interface StoreDump { name: string; keyPath: string | string[] | null; autoIncrement: boolean; entries: Array<[IDBValidKey, unknown]> }
interface DbDump { name: string; version: number; stores: StoreDump[] }
export interface WorkspaceDump { app: 'Mesh Studio'; format: number; savedAt: number; localStorage: Record<string, string>; databases: DbDump[] }

const req = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
});
const done = (t: IDBTransaction) => new Promise<void>((resolve, reject) => {
  t.oncomplete = () => resolve();
  t.onerror = () => reject(t.error ?? new Error('IndexedDB transaction failed'));
  t.onabort = () => reject(t.error ?? new Error('IndexedDB transaction aborted (storage full?)'));
});

function openExisting(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    let created = false;
    const r = indexedDB.open(name);
    r.onupgradeneeded = () => {
      // it did not exist: nothing to dump (the app creates it with its own schema later)
      created = true;
      r.transaction?.abort();
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => (created ? resolve(null) : reject(r.error ?? new Error(`Cannot open ${name}`)));
    r.onblocked = () => reject(new Error(`${name} is open in another tab with an older version`));
  });
}

async function dumpDb(name: string): Promise<DbDump | null> {
  const db = await openExisting(name);
  if (!db) return null;
  try {
    const stores: StoreDump[] = [];
    for (const s of Array.from(db.objectStoreNames)) {
      const t = db.transaction(s, 'readonly');
      const os = t.objectStore(s);
      const [keys, values] = await Promise.all([req(os.getAllKeys()), req(os.getAll())]);
      stores.push({ name: s, keyPath: os.keyPath, autoIncrement: os.autoIncrement, entries: keys.map((k, i) => [k, values[i]]) });
    }
    return { name, version: db.version, stores };
  } finally {
    db.close();
  }
}

/** Everything the workspace holds right now (pending autosaves are flushed first). */
export async function dumpWorkspace(): Promise<WorkspaceDump> {
  const { flushAutosave } = await import('../features/project/autosave');
  await flushAutosave();
  const ls: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LS_PREFIX) && !LS_SKIP.has(k)) ls[k] = localStorage.getItem(k) ?? '';
    }
  } catch {
    /* storage blocked */
  }
  const databases: DbDump[] = [];
  for (const n of DBS) {
    const d = await dumpDb(n);
    if (d) databases.push(d);
  }
  return { app: 'Mesh Studio', format: FORMAT, savedAt: Date.now(), localStorage: ls, databases };
}

/** Fingerprint of a workspace's content (ignores when it was taken and the autosave time stamp). */
export function workspaceDigest(d: WorkspaceDump): string {
  const norm = {
    ls: d.localStorage,
    dbs: d.databases.map((db) => ({ name: db.name, stores: db.stores.map((s) => ({ name: s.name, entries: s.entries.map(([k, v]) => [k, db.name === 'mesh-studio' && v && typeof v === 'object' ? { ...(v as object), savedAt: 0 } : v]) })) })),
  };
  return hashString(stableEncode(norm));
}

/** The workspace as one zip file. */
export async function workspaceFile(dump?: WorkspaceDump): Promise<Blob> {
  const d = dump ?? (await dumpWorkspace());
  const zip = new JSZip();
  zip.file('workspace.json', encode(await packBlobs(d)));
  zip.file('README.txt', `Mesh Studio workspace backup (${new Date(d.savedAt).toISOString()}).\nOpen Mesh Studio ▸ Cloud ▸ Backup ▸ Restore from file to bring it back.\n`);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

export async function readWorkspaceFile(data: Blob | ArrayBuffer): Promise<WorkspaceDump> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error('This is not a Mesh Studio workspace backup (not a zip file).');
  }
  const f = zip.file('workspace.json');
  if (!f) throw new Error('This is not a Mesh Studio workspace backup (workspace.json is missing).');
  const d = decode<WorkspaceDump>(await f.async('string'));
  if (d.app !== 'Mesh Studio' || !Array.isArray(d.databases)) throw new Error('The workspace backup is damaged.');
  if (d.format > FORMAT) throw new Error('This backup was made by a newer Mesh Studio. Reload the page to update.');
  return d;
}

async function writeDb(d: DbDump) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(d.name, Math.max(1, d.version));
    r.onupgradeneeded = () => {
      for (const s of d.stores) if (!r.result.objectStoreNames.contains(s.name)) r.result.createObjectStore(s.name, { keyPath: s.keyPath ?? undefined, autoIncrement: s.autoIncrement });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error(`Cannot open ${d.name}`));
  });
  try {
    const names = d.stores.map((s) => s.name).filter((n) => db.objectStoreNames.contains(n));
    if (!names.length) return;
    const t = db.transaction(names, 'readwrite');
    for (const s of d.stores) {
      if (!names.includes(s.name)) continue;
      const os = t.objectStore(s.name);
      os.clear();
      for (const [k, v] of s.entries) {
        if (os.keyPath !== null) os.put(v);
        else os.put(v, k);
      }
    }
    await done(t);
  } finally {
    db.close();
  }
}

async function clearDbs() {
  for (const n of DBS) {
    const db = await openExisting(n);
    if (!db) continue;
    try {
      const names = Array.from(db.objectStoreNames);
      if (!names.length) continue;
      const t = db.transaction(names, 'readwrite');
      for (const s of names) t.objectStore(s).clear();
      await done(t);
    } finally {
      db.close();
    }
  }
}

function clearLocal() {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LS_PREFIX) && !LS_SKIP.has(k)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}

/** Stops autosaves so nothing overwrites what was just written before the page reloads. */
async function freezeAutosave() {
  const { useProjectStore } = await import('../features/project/autosave');
  useProjectStore.setState({ ready: false });
}

/** Replaces this browser's workspace with a backup. The page reloads afterwards (unless `reload` is false). */
export async function restoreWorkspace(d: WorkspaceDump, reload = true) {
  await freezeAutosave();
  clearLocal();
  await clearDbs();
  for (const [k, v] of Object.entries(d.localStorage)) {
    try {
      localStorage.setItem(k, v);
    } catch {
      throw new Error('The browser storage is full: the backup could not be restored completely.');
    }
  }
  for (const db of d.databases) await writeDb(db);
  if (reload) setTimeout(() => location.reload(), 50);
}

/** Erases this browser's workspace (projects, versions, branches, comments, release data, documents). */
export async function eraseWorkspace(reload = true) {
  await freezeAutosave();
  clearLocal();
  await clearDbs();
  if (reload) setTimeout(() => location.reload(), 50);
}

const stamp = (t = new Date()) => `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, '0')}${String(t.getDate()).padStart(2, '0')}-${String(t.getHours()).padStart(2, '0')}${String(t.getMinutes()).padStart(2, '0')}`;

export async function downloadWorkspace() {
  const blob = await useAppStore.getState().run('Back up the workspace', () => workspaceFile());
  if (!blob) return;
  const { saveBlob } = await import('../features/export/writers');
  const name = `mesh-studio-workspace-${stamp()}.${WORKSPACE_EXT}`;
  const saved = await saveBlob(name, blob);
  if (saved.status !== 'saved') return;
  useAppStore.getState().setReady(`Saved ${saved.name} (${(blob.size / 1024 / 1024).toFixed(2)} MB)`);
}

export async function restoreFromFile(file: Blob) {
  try {
    const d = await readWorkspaceFile(file);
    await restoreWorkspace(d);
    useAppStore.getState().setReady('Workspace restored: reloading…');
  } catch (err) {
    useAppStore.getState().setError(`Restore failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------------------------------------------------------------- auto-backup to a folder

type DirHandle = FileSystemDirectoryHandle & {
  queryPermission?: (o: { mode: 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (o: { mode: 'readwrite' }) => Promise<PermissionState>;
};

interface BackupState {
  folder: string | null;
  /** 'granted' | 'prompt' (needs a click to reconnect after a reload) | 'denied'. */
  permission: PermissionState | null;
  /** Minutes between automatic backups (0 = only when a version is saved). */
  every: number;
  last: number | null;
  lastFile: string | null;
  error: string | null;
  set: (p: Partial<Omit<BackupState, 'set'>>) => void;
}

const PREF = 'mesh-studio:backup';
function loadPref() {
  try {
    const v = JSON.parse(localStorage.getItem(PREF) ?? 'null') as { every?: number; last?: number } | null;
    return { every: v?.every ?? 15, last: v?.last ?? null };
  } catch {
    return { every: 15, last: null };
  }
}
export const useBackup = create<BackupState>()((set) => ({ folder: null, permission: null, lastFile: null, error: null, ...loadPref(), set: (p) => set(p) }));
useBackup.subscribe((s, p) => {
  if (s.every === p.every && s.last === p.last) return;
  try {
    localStorage.setItem(PREF, JSON.stringify({ every: s.every, last: s.last }));
  } catch {
    /* ignore */
  }
});

export const folderBackupSupported = () => typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';

const HDB = 'mesh-studio-backup';
async function handleDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(HDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('h');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB unavailable'));
  });
}
async function saveHandle(h: DirHandle | null) {
  const db = await handleDb();
  try {
    const t = db.transaction('h', 'readwrite');
    if (h) t.objectStore('h').put(h, 'dir');
    else t.objectStore('h').delete('dir');
    await done(t);
  } finally {
    db.close();
  }
}
async function loadHandle(): Promise<DirHandle | null> {
  const db = await handleDb();
  try {
    return ((await req(db.transaction('h', 'readonly').objectStore('h').get('dir'))) as DirHandle | undefined) ?? null;
  } finally {
    db.close();
  }
}

let dir: DirHandle | null = null;
let timer = 0;

/** Uses `h` as the backup folder (the picker result, or any directory handle such as the origin private file system). */
export async function setBackupFolder(h: DirHandle | null) {
  dir = h;
  await saveHandle(h);
  useBackup.setState({ folder: h?.name || (h ? 'private storage' : null), permission: h ? 'granted' : null, error: null });
  schedule();
}

/** Opens the folder picker (Chrome / Edge). */
export async function chooseBackupFolder() {
  const pick = (window as unknown as { showDirectoryPicker?: (o: unknown) => Promise<DirHandle> }).showDirectoryPicker;
  if (!pick) {
    useAppStore.getState().setNotice('This browser does not let websites write to a folder on your computer (desktop Chrome and Edge do). Use “Download whole workspace” instead.');
    return;
  }
  try {
    const h = await pick({ id: 'mesh-studio-backup', mode: 'readwrite' });
    await setBackupFolder(h);
    await backupNow();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    useBackup.setState({ error: err instanceof Error ? err.message : String(err) });
  }
}

/** After a reload the browser asks again before writing: this must run from a click. */
export async function reconnectBackupFolder() {
  if (!dir) return;
  const p = (await dir.requestPermission?.({ mode: 'readwrite' })) ?? 'granted';
  useBackup.setState({ permission: p });
  if (p === 'granted') await backupNow();
}

/** Writes the workspace to the folder: a rolling "latest" file plus one dated copy per day. */
export async function backupNow(): Promise<string | null> {
  if (!dir) return null;
  try {
    const perm = (await dir.queryPermission?.({ mode: 'readwrite' })) ?? 'granted';
    useBackup.setState({ permission: perm });
    if (perm !== 'granted') return null;
    const blob = await workspaceFile();
    const files = [`mesh-studio-workspace-latest.${WORKSPACE_EXT}`, `mesh-studio-workspace-${stamp().slice(0, 8)}.${WORKSPACE_EXT}`];
    for (const name of files) {
      const fh = await dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(blob);
      await w.close();
    }
    useBackup.setState({ last: Date.now(), lastFile: files[0]!, error: null });
    return files[0]!;
  } catch (err) {
    useBackup.setState({ error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

function schedule() {
  window.clearInterval(timer);
  const m = useBackup.getState().every;
  if (dir && m > 0) timer = window.setInterval(() => void backupNow(), m * 60_000);
}

export function setBackupEvery(minutes: number) {
  useBackup.setState({ every: minutes });
  schedule();
}

/** Startup: finds the remembered folder; backs up after every saved version. */
export async function startAutoBackup() {
  try {
    dir = await loadHandle();
  } catch {
    dir = null;
  }
  if (dir) {
    const perm = (await dir.queryPermission?.({ mode: 'readwrite' }).catch(() => 'prompt' as PermissionState)) ?? 'granted';
    useBackup.setState({ folder: dir.name || 'private storage', permission: perm });
    schedule();
  }
  const { useVersionStore } = await import('../features/project/versions');
  let n = useVersionStore.getState().versions.length;
  useVersionStore.subscribe((s) => {
    if (s.versions.length > n && dir) void backupNow();
    n = s.versions.length;
  });
}
