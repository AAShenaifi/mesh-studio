// Compositor editor UI state and document edits (undoable through the Studio store).
import { create } from 'zustand';
import { useStudio } from '../store';
import type { CompositorData } from './types';
import { defaultCompositor } from './run';

export const useCompUI = create<{ open: boolean; backdrop: boolean; status: string; errors: string[]; busy: boolean; version: number }>()(() => ({
  open: false, backdrop: true, status: '', errors: [], busy: false, version: 0,
}));

export function setCompositor(c: CompositorData, label = 'Edit compositor') {
  const s = useStudio.getState();
  s.commit(label, { doc: { ...s.doc, compositor: c } });
}

/** "Use Nodes": creates the default tree when the scene has none. */
export function ensureCompositor(): CompositorData {
  const s = useStudio.getState();
  if (s.doc.compositor) return s.doc.compositor;
  const c = defaultCompositor();
  setCompositor(c, 'Use compositor nodes');
  return c;
}
