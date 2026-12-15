// Lazy access to the CAD part studio and the Studio scene (their code loads with their tab),
// and the "whole workspace" state that versions, branches and merges work on.
import type { CadDoc } from '../cad/types';
import type { StudioDoc } from '../studio/types';
import type { ProjectData } from '../features/project/project';

export type CadMod = typeof import('../cad/cadStore');
export type StudioMod = typeof import('../studio/store');

let cadMod: CadMod | null = null;
let studioMod: StudioMod | null = null;
const cadWaiters: Array<(m: CadMod) => void> = [];
const studioWaiters: Array<(m: StudioMod) => void> = [];

/** The CAD store module (loads it on first use). */
export async function cadStore(): Promise<CadMod> {
  if (cadMod) return cadMod;
  const m = await import('../cad/cadStore');
  if (!cadMod) {
    cadMod = m;
    for (const w of cadWaiters.splice(0)) w(m);
  }
  return m;
}
/** The Studio store module; restores the Studio autosave first if the tab never opened. */
export async function studioStore(): Promise<StudioMod> {
  if (studioMod) return studioMod;
  const [m] = await Promise.all([import('../studio/store'), import('../studio/io')]);
  if (!studioMod) {
    const s = m.useStudio.getState();
    if (!s.past.length && s.doc === m.INITIAL_DOC) m.restoreAutosave();
    studioMod = m;
    for (const w of studioWaiters.splice(0)) w(m);
  }
  return m;
}
export const loadedCad = () => cadMod;
export const loadedStudio = () => studioMod;
export function onCadLoaded(fn: (m: CadMod) => void) {
  if (cadMod) fn(cadMod);
  else cadWaiters.push(fn);
}
export function onStudioLoaded(fn: (m: StudioMod) => void) {
  if (studioMod) fn(studioMod);
  else studioWaiters.push(fn);
}

/** Everything a version holds: the Model scene plus the CAD part studio and the Studio scene. */
export interface WorkspaceData extends ProjectData {
  cad?: CadDoc;
  studio?: StudioDoc;
}

/** Adds the CAD and Studio documents to a captured Model scene. */
export async function withDocs(p: ProjectData): Promise<WorkspaceData> {
  const [c, s] = await Promise.all([cadStore(), studioStore()]);
  return { ...p, cad: structuredClone(c.useCadStore.getState().doc), studio: structuredClone(s.useStudio.getState().doc) };
}

/** Puts the CAD and Studio documents of a version back (the Model scene is restored by the caller). */
export async function restoreDocs(d: WorkspaceData) {
  if (d.cad) {
    const c = await cadStore();
    const st = c.useCadStore.getState();
    c.useCadStore.setState({ doc: structuredClone(d.cad), past: [...st.past, st.doc].slice(-80), future: [], mode: { kind: 'none' } });
  }
  if (d.studio) {
    const s = await studioStore();
    s.useStudio.setState({ doc: structuredClone(d.studio), selected: [], active: d.studio.objects[0]?.id ?? null, mode: 'object' });
    s.autosave();
  }
}
