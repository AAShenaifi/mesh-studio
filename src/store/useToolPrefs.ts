import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { safeStorage } from '../settings/safeStorage';

/** Which Model-tab tools (sidebar panels, keyed by title) are hidden. Everything is shown by default. */
interface ToolPrefs {
  hidden: string[];
  setEnabled: (id: string, on: boolean) => void;
  setMany: (ids: string[], on: boolean) => void;
  reset: () => void;
}

export const TOOL_PREFS_KEY = 'mesh-studio:tools';

const clean = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string'))] : []);

export const useToolPrefs = create<ToolPrefs>()(
  persist(
    (set) => ({
      hidden: [],
      setEnabled: (id, on) => set((s) => ({ hidden: on ? s.hidden.filter((x) => x !== id) : clean([...s.hidden, id]) })),
      setMany: (ids, on) => set((s) => ({ hidden: on ? s.hidden.filter((x) => !ids.includes(x)) : clean([...s.hidden, ...ids]) })),
      reset: () => set({ hidden: [] }),
    }),
    {
      name: TOOL_PREFS_KEY,
      version: 1,
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({ hidden: s.hidden }),
      merge: (persisted, current) => ({ ...current, hidden: clean((persisted as { hidden?: unknown } | null)?.hidden) }),
    },
  ),
);

export const toolEnabled = (hidden: string[], id: string) => !hidden.includes(id);
