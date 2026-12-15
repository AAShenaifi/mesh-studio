// State of the G-code workbench: the open document (lines, undo / redo patches, its parse) and the
// viewer settings (layer range, colour scheme, playback).
import { create } from 'zustand';
import type { GParsed } from './gparse';
import type { BgcodeFile } from './bgcode';
import { parseInWorker } from './client';

export type GColor = 'feature' | 'speed' | 'temp' | 'flow' | 'fan' | 'tool' | 'width' | 'height' | 'layer' | 'object';

export interface Patch { at: number; removed: string[]; inserted: string[]; label: string }

interface GState {
  name: string;
  lines: string[];
  /** Bumped on every edit. */
  rev: number;
  /** rev the current parse belongs to. */
  parsedRev: number;
  parsed: GParsed | null;
  parsing: number | null;
  error: string | null;
  source: 'slice' | 'file' | null;
  bgcode: Omit<BgcodeFile, 'gcode'> | null;
  undoStack: Patch[];
  redoStack: Patch[];
  // viewer
  color: GColor;
  range: [number, number];
  /** Playback clock in seconds (Infinity = everything in the range). */
  clock: number;
  playing: boolean;
  speed: number;
  showTravel: boolean;
  showRetracts: boolean;
  hidden: number[];
  hiddenObjects: number[];
  /** Line selected in the editor (0-based) — highlighted in 3D. */
  cursor: number;
  /** Auto re-parse after each edit. */
  autoApply: boolean;
  set: (p: Partial<GState>) => void;
  /** Replaces the document. */
  load: (name: string, text: string, source: GState['source']) => Promise<void>;
  loadBytes: (name: string, bytes: ArrayBuffer) => Promise<void>;
  /** Applies an edit: replace `count` lines at `at` with `inserted`. */
  edit: (at: number, count: number, inserted: string[], label: string) => void;
  undo: () => void;
  redo: () => void;
  /** Parses the current lines. */
  reparse: () => Promise<void>;
  text: () => string;
}

let parseSeq = 0;

export const useGWork = create<GState>()((set, get) => ({
  name: '',
  lines: [],
  rev: 0,
  parsedRev: -1,
  parsed: null,
  parsing: null,
  error: null,
  source: null,
  bgcode: null,
  undoStack: [],
  redoStack: [],
  color: 'feature',
  range: [0, 0],
  clock: Infinity,
  playing: false,
  speed: 20,
  showTravel: false,
  showRetracts: false,
  hidden: [],
  hiddenObjects: [],
  cursor: -1,
  autoApply: false,
  set: (p) => set(p),
  text: () => get().lines.join('\n'),
  load: async (name, text, source) => {
    const my = ++parseSeq;
    set({ name, lines: text.split('\n'), rev: get().rev + 1, parsing: 0, error: null, source, bgcode: null, undoStack: [], redoStack: [], cursor: -1, playing: false, clock: Infinity, hiddenObjects: [] });
    try {
      const r = await parseInWorker({ text }, (f) => my === parseSeq && set({ parsing: f }));
      if (my !== parseSeq) return;
      const L = r.parsed.layers.length;
      set({ parsed: r.parsed, parsedRev: get().rev, parsing: null, range: [0, Math.max(0, L - 1)] });
    } catch (e) {
      if (my === parseSeq) set({ parsing: null, error: e instanceof Error ? e.message : String(e) });
    }
  },
  loadBytes: async (name, bytes) => {
    const my = ++parseSeq;
    set({ name, parsing: 0, error: null, source: 'file', undoStack: [], redoStack: [], cursor: -1, playing: false, clock: Infinity, hiddenObjects: [] });
    try {
      const r = await parseInWorker({ bytes }, (f) => my === parseSeq && set({ parsing: f }));
      if (my !== parseSeq) return;
      const lines = (r.text ?? '').split('\n');
      const rev = get().rev + 1;
      set({ lines, rev, parsed: r.parsed, parsedRev: rev, parsing: null, bgcode: r.bgcode ?? null, range: [0, Math.max(0, r.parsed.layers.length - 1)] });
    } catch (e) {
      if (my === parseSeq) set({ parsing: null, error: e instanceof Error ? e.message : String(e) });
    }
  },
  edit: (at, count, inserted, label) => {
    const lines = get().lines;
    const removed = lines.slice(at, at + count);
    // slice/concat, not splice(...arr): spreading a whole file into arguments overflows the call stack.
    const next = lines.slice(0, at).concat(inserted, lines.slice(at + count));
    set({ lines: next, rev: get().rev + 1, undoStack: [...get().undoStack.slice(-199), { at, removed, inserted, label }], redoStack: [] });
    if (get().autoApply) void get().reparse();
  },
  undo: () => {
    const u = get().undoStack;
    const p = u[u.length - 1];
    if (!p) return;
    const cur = get().lines;
    const next = cur.slice(0, p.at).concat(p.removed, cur.slice(p.at + p.inserted.length));
    set({ lines: next, rev: get().rev + 1, undoStack: u.slice(0, -1), redoStack: [...get().redoStack, p] });
    if (get().autoApply) void get().reparse();
  },
  redo: () => {
    const r = get().redoStack;
    const p = r[r.length - 1];
    if (!p) return;
    const cur = get().lines;
    const next = cur.slice(0, p.at).concat(p.inserted, cur.slice(p.at + p.removed.length));
    set({ lines: next, rev: get().rev + 1, redoStack: r.slice(0, -1), undoStack: [...get().undoStack, p] });
    if (get().autoApply) void get().reparse();
  },
  reparse: async () => {
    const my = ++parseSeq;
    const rev = get().rev;
    set({ parsing: 0, error: null });
    try {
      const r = await parseInWorker({ text: get().text() }, (f) => my === parseSeq && set({ parsing: f }));
      if (my !== parseSeq) return;
      const L = r.parsed.layers.length;
      const [lo, hi] = get().range;
      set({ parsed: r.parsed, parsedRev: rev, parsing: null, range: [Math.min(lo, Math.max(0, L - 1)), Math.min(Math.max(hi, 0), Math.max(0, L - 1))] });
    } catch (e) {
      if (my === parseSeq) set({ parsing: null, error: e instanceof Error ? e.message : String(e) });
    }
  },
}));

/** Index of the last element of a sorted array that is <= v (or -1). */
export function floorIndex(a: ArrayLike<number>, v: number): number {
  let lo = 0, hi = a.length - 1, ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (a[m]! <= v) { ans = m; lo = m + 1; } else hi = m - 1;
  }
  return ans;
}

/** Layer (0-based) that contains a source line. */
export function layerOfLine(p: GParsed, line: number): number {
  let lo = 0, hi = p.layers.length - 1, ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (p.layers[m]!.line <= line) { ans = m; lo = m + 1; } else hi = m - 1;
  }
  return ans;
}
