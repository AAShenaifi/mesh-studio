// Any tab: switch tabs and take a picture of whichever one is showing.
import type { Workspace } from '../../store/useAppStore';
import { app, captureTab, showTab, TABS, type Ops } from '../util';

const LABEL: Record<Workspace, string> = {
  model: 'Model (meshes, booleans, cuts, repair, export)', studio: 'Studio (mesh modelling with modifiers)', cad: 'CAD (parametric part)',
  render: 'Render (photo-real pictures of the CAD part)', slice: 'Slice (FDM slicer, G-code)', resin: 'Resin (resin slicer)',
  cam: 'CAM (CNC and laser toolpaths)', draft: 'Draft (2D drawing, DXF)', printers: 'Printers (saved network printers, W50, USB)', filament: 'Filament Inventory (spools, what is left, print log)',
};

/** Points the tab's camera at the content when it has a named-view control. */
async function aimView(tab: Workspace, view: string) {
  if (tab === 'model') (await app()).getState().requestCamera(view as never, 'all');
  else if (tab === 'cad') (await import('../../cad/cadStore')).useCadStore.getState().aim(view as never);
  else if (tab === 'studio') {
    const { useStudio } = await import('../../studio/api');
    useStudio.getState().view((view === 'iso' || view === 'fit' ? 'all' : view) as never);
  }
}

export const COMMON: Ops = {
  async tabs() {
    const ws = (await app()).getState().workspace;
    return { current: ws, tabs: TABS.map((t) => ({ tab: t, label: LABEL[t], current: t === ws })) };
  },

  async switch_tab(a) {
    const tab = String(a.tab || '') as Workspace;
    await showTab(tab);
    return { current: (await app()).getState().workspace, label: LABEL[tab] };
  },

  /** The tab's own undo / redo (Model, CAD, Studio, Slice settings, Draft). */
  async tab_undo(a) {
    const tab = (a.tab ? String(a.tab) : (await app()).getState().workspace) as Workspace;
    const redo = !!a.redo;
    type U = { past: unknown[]; future: unknown[]; undo: () => void; redo: () => void };
    let st: U | null = null;
    if (tab === 'model') st = (await import('../../store/useSceneStore')).useSceneStore.getState() as unknown as U;
    else if (tab === 'cad' || tab === 'render') st = (await import('../../cad/cadStore')).useCadStore.getState() as unknown as U;
    else if (tab === 'studio') st = (await import('../../studio/api')).useStudio.getState() as unknown as U;
    else if (tab === 'slice') { const s = (await import('../../slicer/api')).useSlicerStore.getState(); st = { ...s, past: s.history.past, future: s.history.future } as unknown as U; }
    else if (tab === 'draft') {
      const d = await import('../../draft/api');
      const s = d.useDraft.getState();
      if (!(redo ? s.future : s.past).length) throw new Error(`Nothing to ${redo ? 'redo' : 'undo'} in Draft.`);
      if (redo) d.redo(); else d.undo();
      return { tab, done: redo ? 'redo' : 'undo' };
    } else throw new Error(`The ${tab} tab has no undo history.`);
    if (!(redo ? st.future : st.past)?.length) throw new Error(`Nothing to ${redo ? 'redo' : 'undo'} in ${tab}.`);
    if (redo) st.redo(); else st.undo();
    return { tab, done: redo ? 'redo' : 'undo' };
  },

  async tab_screenshot(a) {
    const a0 = await app();
    const tab = (a.tab ? String(a.tab) : a0.getState().workspace) as Workspace;
    await showTab(tab);
    if (a.view) await aimView(tab, String(a.view));
    return { tab, ...(await captureTab(tab)) };
  },
};
