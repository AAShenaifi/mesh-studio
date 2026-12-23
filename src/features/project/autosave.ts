import { create } from 'zustand';
import { useAppStore } from '../../store/useAppStore';
import { useSceneStore } from '../../store/useSceneStore';
import { safeStorage } from '../../settings/safeStorage';
import { saveBlob, safeName } from '../export/writers';
import { IS_WEB } from '../../platform';
import { PROJECT_EXT, captureProject, loadProjectIntoScene, loadSession, projectToZip, saveSession } from './project';

const PREF = 'mesh-studio:autosave';
const DELAY = 1200;

interface ProjectState {
  /** Keep the scene in this browser and bring it back on the next visit. */
  autosave: boolean;
  /** Time of the last successful autosave (ms), or null. */
  lastSaved: number | null;
  /** Why the last autosave failed (storage full, private mode…). */
  error: string | null;
  /** True once the startup restore has finished (saving waits for it). */
  ready: boolean;
  setAutosave: (on: boolean) => void;
}

export const useProjectStore = create<ProjectState>()((set) => ({
  autosave: safeStorage.getItem(PREF) !== '0',
  lastSaved: null,
  error: null,
  ready: false,
  setAutosave: (on) => {
    safeStorage.setItem(PREF, on ? '1' : '0');
    set({ autosave: on });
    if (on) schedule(0);
  },
}));

let timer: ReturnType<typeof setTimeout> | null = null;
let saving: Promise<void> | null = null;

async function saveNow() {
  const st = useProjectStore.getState();
  if (!st.autosave || !st.ready) return;
  try {
    await saveSession(captureProject());
    useProjectStore.setState({ lastSaved: Date.now(), error: null });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    useProjectStore.setState({ error: msg });
  }
}

function schedule(delay = DELAY) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    saving = saveNow().finally(() => (saving = null));
  }, delay);
}

/** Saves right away (tests and before closing the tab). */
export async function flushAutosave() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  await saving;
  await saveNow();
}

/** True when closing the tab would lose work (autosave off or failing, or a save still pending). */
export function hasUnsavedWork(): boolean {
  const s = useSceneStore.getState();
  if (!s.objects.length || !s.past.length) return false;
  const p = useProjectStore.getState();
  return !p.autosave || !!p.error || !!timer;
}

/** Restores the last session (if any and the scene is still empty), then saves every change. */
export async function startAutosave() {
  try {
    if (useProjectStore.getState().autosave) {
      const last = await loadSession();
      if (last?.objects.length && !useSceneStore.getState().objects.length) {
        loadProjectIntoScene(last, false);
        const when = new Date(last.savedAt).toLocaleString();
        const n = last.objects.length;
        useAppStore.getState().setReady(`Restored your last session: ${n} object${n === 1 ? '' : 's'} (saved ${when})`);
        useAppStore.getState().requestCamera('iso');
        useProjectStore.setState({ lastSaved: last.savedAt });
      }
    }
  } catch (err) {
    console.warn('[mesh-studio] could not restore the last session:', err);
  } finally {
    useProjectStore.setState({ ready: true });
  }
  useSceneStore.subscribe((s, prev) => {
    if (s.objects !== prev.objects || s.palette !== prev.palette || s.paintVersion !== prev.paintVersion || s.selectedIds !== prev.selectedIds) schedule();
  });
  window.addEventListener('pagehide', () => void flushAutosave());
}

/** Opens the native Save As dialog to save the scene as a .meshstudio project file. */
export async function saveProjectFile() {
  const s = useSceneStore.getState();
  if (!s.objects.length) {
    useAppStore.getState().setNotice('Nothing to save yet: the scene is empty.');
    return;
  }
  const first = s.objects.find((o) => s.selectedIds.includes(o.id)) ?? s.objects[0]!;
  const name = `${safeName(s.objects.length === 1 ? first.name : 'mesh-studio-project')}.${PROJECT_EXT}`;

  const win = window as unknown as {
    showSaveFilePicker?: (opts?: {
      suggestedName?: string;
      types?: Array<{ description: string; accept: Record<string, string[]> }>;
    }) => Promise<{
      name?: string;
      createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }>;
    }>;
  };

  let handle: { name?: string; createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }> } | null = null;
  if (IS_WEB && typeof win.showSaveFilePicker === 'function') {
    try {
      handle = await win.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: 'Mesh Studio Project', accept: { 'application/zip': [`.${PROJECT_EXT}`] } }],
      });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      handle = null;
    }
  }

  const blob = await useAppStore.getState().run('Save project', () => projectToZip(captureProject()));
  if (!blob) return;

  if (handle) {
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    const savedName = handle.name || name;
    useAppStore.getState().setReady(`Saved project ${savedName} (${s.objects.length} object${s.objects.length === 1 ? '' : 's'}, ${(blob.size / 1024 / 1024).toFixed(2)} MB)`);
    return;
  }

  const saved = await saveBlob(name, blob, 'application/zip');
  if (saved.status !== 'saved') return;
  useAppStore.getState().setReady(`Saved project ${saved.name} (${s.objects.length} object${s.objects.length === 1 ? '' : 's'}, ${(blob.size / 1024 / 1024).toFixed(2)} MB)`);
}

/** Empties the scene (undoable). */
export function newScene() {
  const s = useSceneStore.getState();
  if (!s.objects.length) return;
  s.apply('New scene', { objects: [], selectedIds: [] });
  useAppStore.getState().setReady('New empty scene (Undo brings the old one back)');
}
