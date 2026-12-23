import { create } from 'zustand';

export type SliceDialog = 'printer' | 'import' | 'material' | 'all' | 'profiles' | 'layers' | 'send' | 'resume' | 'spools' | 'calibration' | 'scene' | 'flush' | 'export' | 'p2s-send' | null;

interface DialogState {
  which: SliceDialog;
  arg: unknown;
  open: (which: Exclude<SliceDialog, null>, arg?: unknown) => void;
  close: () => void;
}

export const useSliceDialogs = create<DialogState>()((set) => ({
  which: null,
  arg: null,
  open: (which, arg = null) => set({ which, arg }),
  close: () => set({ which: null, arg: null }),
}));
