import { create } from 'zustand';
import { DEFAULTS, type LetterEdit, type NameSettings } from './types';

interface NameState {
  s: NameSettings;
  /** Letter slots picked for editing. */
  sel: number[];
  /** Scene object being edited live (null = the next “Add” creates a new one). */
  boundId: string | null;
  busy: boolean;
  error: string;
  warn: string;
  set: (patch: Partial<NameSettings>) => void;
  load: (s: NameSettings, id: string | null) => void;
  pick: (i: number, additive: boolean) => void;
  setSel: (sel: number[]) => void;
  /** Applies an edit to every picked letter (an undefined value clears that field). */
  editLetters: (patch: LetterEdit, slots?: number[]) => void;
  clearEdits: (slots?: number[]) => void;
  status: (p: Partial<Pick<NameState, 'busy' | 'error' | 'warn'>>) => void;
}

export const useNameStore = create<NameState>()((set, get) => ({
  s: { ...DEFAULTS, edits: {} },
  sel: [],
  boundId: null,
  busy: false,
  error: '',
  warn: '',
  set: (patch) => set((st) => ({ s: { ...st.s, ...patch } })),
  load: (s, id) => set({ s: structuredClone(s), boundId: id, sel: [] }),
  pick: (i, additive) => set((st) => ({ sel: additive ? (st.sel.includes(i) ? st.sel.filter((x) => x !== i) : [...st.sel, i]) : [i] })),
  setSel: (sel) => set({ sel }),
  editLetters: (patch, slots) => {
    const st = get();
    const targets = slots ?? st.sel;
    if (!targets.length) return;
    const edits = { ...st.s.edits };
    for (const i of targets) {
      const e: LetterEdit = { ...(edits[i] ?? {}), ...patch };
      for (const k of Object.keys(e) as Array<keyof LetterEdit>) if (e[k] === undefined) delete e[k];
      if (Object.keys(e).length) edits[i] = e; else delete edits[i];
    }
    set({ s: { ...st.s, edits } });
  },
  clearEdits: (slots) => {
    const st = get();
    if (!slots) return set({ s: { ...st.s, edits: {} } });
    const edits = { ...st.s.edits };
    for (const i of slots) delete edits[i];
    set({ s: { ...st.s, edits } });
  },
  status: (p) => set(p),
}));
