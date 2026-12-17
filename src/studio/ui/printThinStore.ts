import { create } from 'zustand';

// Triangles to highlight in the Studio viewport, in world space (9 floats/tri): thin walls (red),
// faces needing support (amber) and disconnected parts (cyan). `forId` ties them to the checked object
// so the overlay hides when another object is selected.
export const usePrintOverlay = create<{
  thin: Float32Array | null;
  overhang: Float32Array | null;
  parts: Float32Array | null;
  forId: string | null;
  show: (thin: Float32Array | null, overhang: Float32Array | null, parts: Float32Array | null, forId: string | null) => void;
}>((set) => ({
  thin: null,
  overhang: null,
  parts: null,
  forId: null,
  show: (thin, overhang, parts, forId) => set({ thin, overhang, parts, forId }),
}));
