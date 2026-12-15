import { create } from 'zustand';

/** What the slicer brush paints: 1 enforcer, 2 blocker, 3 seam, 4–7 modifier groups, 8 seam blocker, 9 fuzzy, 10 fine layers, 0 erase. */
export const SLICE_BRUSHES: Array<{ value: number; label: string; color: string; hint: string }> = [
  { value: 1, label: 'Support enforcer', color: '#2ec4b6', hint: 'Supports are always generated under these faces' },
  { value: 2, label: 'Support blocker', color: '#ff4d6d', hint: 'No supports under these faces' },
  { value: 3, label: 'Seam', color: '#4f8cff', hint: 'Wall loops start here' },
  { value: 4, label: 'Modifier 1', color: '#ffd166', hint: 'Own settings near these faces' },
  { value: 5, label: 'Modifier 2', color: '#f79d65', hint: 'Own settings near these faces' },
  { value: 6, label: 'Modifier 3', color: '#c77dff', hint: 'Own settings near these faces' },
  { value: 7, label: 'Modifier 4', color: '#9ef01a', hint: 'Own settings near these faces' },
  { value: 8, label: 'Seam blocker', color: '#ef233c', hint: 'Wall loops avoid starting near these faces' },
  { value: 9, label: 'Fuzzy skin', color: '#06d6a0', hint: 'Random roughness on the outer wall near these faces only' },
  { value: 10, label: 'Fine layers', color: '#118ab2', hint: 'Thinner layers through the height these faces span' },
  { value: 0, label: 'Erase', color: '#888888', hint: 'Removes slicer paint' },
];
export const brushColor = (v: number) => SLICE_BRUSHES.find((b) => b.value === v)?.color ?? '#ffffff';

interface SlicePaintState {
  value: number;
  tool: 'brush' | 'bucket';
  radius: number;
  /** Bucket stops at edges sharper than this (degrees). */
  angle: number;
  /** Live paint of the stroke in progress (object id → paint). */
  live: { id: string; paint: Uint8Array; version: number } | null;
  set: (p: Partial<Omit<SlicePaintState, 'set'>>) => void;
}

export const useSlicePaint = create<SlicePaintState>()((set) => ({
  value: 1,
  tool: 'brush',
  radius: 3,
  angle: 30,
  live: null,
  set: (p) => set(p),
}));
