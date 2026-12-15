import { create } from 'zustand';
import { DEFAULT_LITHO, type LithoSettings } from './types';

const KEY = 'mesh-studio:litho-settings';
function load(): LithoSettings {
  try {
    return { ...DEFAULT_LITHO, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DEFAULT_LITHO };
  }
}

interface LithoState {
  open: boolean;
  blob: Blob | null;
  name: string;
  /** Object being re-tuned (null = new lithophane). */
  editId: string | null;
  settings: LithoSettings;
  openFor: (blob: Blob, name: string, editId?: string, settings?: LithoSettings) => void;
  close: () => void;
  set: (p: Partial<LithoSettings>) => void;
}

export const useLithoStore = create<LithoState>()((set, get) => ({
  open: false,
  blob: null,
  name: '',
  editId: null,
  settings: load(),
  openFor: (blob, name, editId, settings) => set({ open: true, blob, name, editId: editId ?? null, settings: { ...(settings ?? get().settings) } }),
  close: () => set({ open: false, blob: null, editId: null }),
  set: (p) =>
    set((s) => {
      const settings = { ...s.settings, ...p };
      try {
        localStorage.setItem(KEY, JSON.stringify(settings));
      } catch {
        /* storage blocked */
      }
      return { settings };
    }),
}));
