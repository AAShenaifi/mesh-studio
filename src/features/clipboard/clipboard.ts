import { create } from 'zustand';
import { useAppStore } from '../../store/useAppStore';
import { newId, useSceneStore } from '../../store/useSceneStore';
import type { SceneObject, Vec3 } from '../../scene/types';

/**
 * Object clipboard. Copies keep their own geometry, so later edits to the
 * originals never change what is pasted. Each paste is offset so copies do
 * not land on top of each other.
 */
interface Clip {
  objects: SceneObject[];
  /** Number of pastes since the copy (drives the offset). */
  pastes: number;
  /** A cut pastes back in place the first time. */
  fromCut: boolean;
}

let clip: Clip | null = null;
const MARK = 'mesh-studio:objects';

export const useClipboardStore = create<{ count: number }>()(() => ({ count: 0 }));
export const hasClipboard = () => !!clip?.objects.length;

const cloneObj = (o: SceneObject): SceneObject => ({
  ...o,
  geometry: o.geometry.clone(),
  faceColors: o.faceColors.slice(),
  source: { ...o.source },
  linkId: undefined,
});

function selection() {
  const s = useSceneStore.getState();
  return s.objects.filter((o) => s.selectedIds.includes(o.id));
}

function remember(objects: SceneObject[], fromCut: boolean) {
  clip = { objects: objects.map(cloneObj), pastes: 0, fromCut };
  useClipboardStore.setState({ count: objects.length });
  // Leave a marker on the system clipboard so a later Ctrl+V knows the objects are the newest copy.
  try {
    void navigator.clipboard?.writeText?.(MARK).catch(() => undefined);
  } catch {
    /* clipboard blocked */
  }
}

export function copySelected() {
  const sel = selection();
  if (!sel.length) return useAppStore.getState().setNotice('Select something to copy.');
  remember(sel, false);
  useAppStore.getState().setReady(`Copied ${sel.length === 1 ? sel[0]!.name : sel.length + ' objects'}`);
}

export function cutSelected() {
  const sel = selection();
  if (!sel.length) return useAppStore.getState().setNotice('Select something to cut.');
  remember(sel, true);
  const s = useSceneStore.getState();
  s.apply(sel.length === 1 ? `Cut ${sel[0]!.name}` : `Cut ${sel.length} objects`, {
    objects: s.objects.filter((o) => !sel.includes(o)),
    selectedIds: [],
  });
  useAppStore.getState().setReady(`Cut ${sel.length === 1 ? sel[0]!.name : sel.length + ' objects'} — paste with Ctrl+V`);
}

/** Pastes the copied objects (offset 10 mm per paste). */
export function pasteObjects(): boolean {
  if (!clip?.objects.length) return false;
  clip.pastes++;
  const step = clip.fromCut ? clip.pastes - 1 : clip.pastes;
  const d = 10 * step;
  const added = clip.objects.map((o) => {
    const c = cloneObj(o);
    return {
      ...c,
      id: newId(),
      name: clip!.fromCut && step === 0 ? o.name : o.name.endsWith(' copy') ? o.name : `${o.name} copy`,
      position: [o.position[0] + d, o.position[1] + d, o.position[2]] as Vec3,
    };
  });
  useSceneStore.getState().addObjects(added.length === 1 ? `Paste ${added[0]!.name}` : `Paste ${added.length} objects`, added);
  useAppStore.getState().setReady(`Pasted ${added.length === 1 ? added[0]!.name : added.length + ' objects'}`);
  return true;
}

const IMAGE = /^image\/(png|jpe?g|webp|gif|bmp)$/;

/** An image from the clipboard opens the image / lithophane dialog. */
async function pasteImage(blob: Blob) {
  const ext = blob.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png';
  const { useLithoStore } = await import('../lithophane/store');
  useLithoStore.getState().openFor(blob, `pasted-image.${ext}`);
}

/** Toolbar Paste: reads an image from the system clipboard when allowed, else pastes objects. */
export async function pasteClipboard() {
  try {
    const items = await navigator.clipboard?.read?.();
    for (const it of items ?? []) {
      const t = it.types.find((x) => IMAGE.test(x));
      if (t) return pasteImage(await it.getType(t));
      if (it.types.includes('text/plain')) break;
    }
  } catch {
    /* permission refused or unsupported: fall back to the object clipboard */
  }
  if (!pasteObjects()) useAppStore.getState().setNotice('Nothing to paste. Copy an object (Ctrl+C) or an image first.');
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/** Ctrl+C / Ctrl+X / Ctrl+V in the Model workspace (text fields keep their normal clipboard). */
export function installClipboard() {
  const active = (e: Event) => useAppStore.getState().workspace === 'model' && !useAppStore.getState().dialog && !isTyping(e.target);
  window.addEventListener('copy', (e) => {
    if (!active(e) || !useSceneStore.getState().selectedIds.length || window.getSelection()?.toString()) return;
    e.preventDefault();
    copySelected();
  });
  window.addEventListener('cut', (e) => {
    if (!active(e) || !useSceneStore.getState().selectedIds.length || window.getSelection()?.toString()) return;
    e.preventDefault();
    cutSelected();
  });
  window.addEventListener('paste', (e) => {
    if (!active(e)) return;
    const data = e.clipboardData;
    const files = data ? Array.from(data.files) : [];
    const image = files.find((f) => IMAGE.test(f.type));
    const models = files.filter((f) => !IMAGE.test(f.type));
    const text = data?.getData('text/plain') ?? '';
    if (image) {
      e.preventDefault();
      void pasteImage(image);
      return;
    }
    if (models.length) {
      e.preventDefault();
      void import('../../loaders/openFiles').then((m) => m.openFiles(models));
      return;
    }
    if (clip && (text === MARK || !text || clip)) {
      e.preventDefault();
      pasteObjects();
    }
  });
}
