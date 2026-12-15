import { create } from 'zustand';

/** Whether the Generators panel is showing the name / text display maker instead of the generator library. */
export const useNameView = create<{ open: boolean; set: (open: boolean) => void }>()((set) => ({ open: false, set: (open) => set({ open }) }));
