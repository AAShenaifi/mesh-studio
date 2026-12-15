// Small always-loaded part of the CAM workspace: whether it is open and what to load into it.
// The CAM workspace itself (src/cam/ui/CamWorkspace.tsx) is its own lazy chunk, mounted as the top-level "CAM" tab.
import { create } from 'zustand';
import { useAppStore } from '../store/useAppStore';

export type CamSource = { kind: 'cad' } | { kind: 'model'; id: string; name: string };

interface CamUi {
  open: boolean;
  /** A pending "load this into CAM" request (seq changes on every request). */
  request: { source: CamSource; seq: number } | null;
}

export const useCamUi = create<CamUi>()(() => ({ open: false, request: null }));

/** Opens the top-level CAM workspace with the given source. */
export function openCamWith(source: CamSource) {
  useCamUi.setState((s) => ({ open: true, request: { source, seq: (s.request?.seq ?? 0) + 1 } }));
  useAppStore.getState().setWorkspace('cam');
}
