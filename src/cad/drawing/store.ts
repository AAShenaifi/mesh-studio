import { create } from 'zustand';
import { newDrawing, type Dim, type DrawingDoc, type DrawingSheet, type SheetDoc } from './types';

const KEY = 'mesh-studio:cad-drawing';

/** Extracts the single-sheet fields from a DrawingDoc (without sheets/activeSheet). */
export function stripSheets(doc: DrawingDoc): SheetDoc {
  const { sheets: _s, activeSheet: _a, ...rest } = doc;
  return rest;
}

/** Normalizes a single sheet document with defaults. */
function normalizeSheetDoc(d: Partial<SheetDoc> | null | undefined): SheetDoc {
  const def = stripSheets(newDrawing());
  if (!d) return def;
  return {
    ...def,
    ...d,
    views: { ...def.views, ...(d.views ?? {}) },
    pos: d.pos ?? {},
    dims: Array.isArray(d.dims) ? d.dims : [],
    notes: Array.isArray(d.notes) ? d.notes : [],
    sections: Array.isArray(d.sections) ? d.sections : [],
    details: Array.isArray(d.details) ? d.details : [],
  };
}

/** Keeps top-level DrawingDoc fields synced with sheets[activeSheet].doc when multi-sheet is enabled. */
export function syncActiveSheet(doc: DrawingDoc): DrawingDoc {
  if (!doc.sheets || doc.sheets.length === 0) return doc;
  const idx = Math.min(Math.max(0, doc.activeSheet ?? 0), doc.sheets.length - 1);
  const current = stripSheets(doc);
  const sheets = doc.sheets.map((sh, i) => (i === idx ? { ...sh, doc: current } : sh));
  return { ...doc, sheets, activeSheet: idx };
}

/** Returns all sheets in the drawing (synthesizing Sheet 1 for legacy single-sheet documents). */
export function getDrawingSheets(doc: DrawingDoc): DrawingSheet[] {
  if (doc.sheets && doc.sheets.length > 0) {
    const idx = Math.min(Math.max(0, doc.activeSheet ?? 0), doc.sheets.length - 1);
    const current = stripSheets(doc);
    return doc.sheets.map((sh, i) => (i === idx ? { ...sh, doc: current } : sh));
  }
  return [{ id: 'sheet-1', name: 'Sheet 1', doc: stripSheets(doc) }];
}

export function getActiveSheetIndex(doc: DrawingDoc): number {
  if (!doc.sheets || doc.sheets.length === 0) return 0;
  return Math.min(Math.max(0, doc.activeSheet ?? 0), doc.sheets.length - 1);
}

function load(): DrawingDoc {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? 'null') as DrawingDoc | null;
    if (d && Array.isArray(d.dims) && d.views) {
      const base = normalizeSheetDoc(d);
      if (Array.isArray(d.sheets) && d.sheets.length > 0) {
        const idx = Math.min(Math.max(0, d.activeSheet ?? 0), d.sheets.length - 1);
        const sheets = d.sheets.map((sh, i) => ({
          id: sh.id || `sheet-${i + 1}`,
          name: sh.name || `Sheet ${i + 1}`,
          doc: normalizeSheetDoc(i === idx ? base : sh.doc),
        }));
        return { ...sheets[idx]!.doc, sheets, activeSheet: idx };
      }
      return base;
    }
  } catch {
    /* ignore */
  }
  return newDrawing();
}

export type DimTool =
  | 'none'
  | 'h'
  | 'v'
  | 'aligned'
  | 'dia'
  | 'rad'
  | 'angle'
  | 'ordH'
  | 'ordV'
  | 'holeCallout'
  | 'note'
  | 'gdt'
  | 'datum'
  | 'roughness'
  | 'weld'
  | 'detail'
  | 'sk-line'
  | 'sk-circle'
  | 'sk-arc';

interface DrwState {
  open: boolean;
  doc: DrawingDoc;
  tool: DimTool;
  /** First picked point of a dimension being placed. */
  pending: { view: Dim['view']; a: [number, number]; more?: Array<[number, number]>; a3?: [number, number, number] | null } | null;
  /** When set, next click on the sheet sets the leader anchor of this note ID. */
  pickingLeaderFor: string | null;
  /** Swallows the click that ends a drag. */
  justDragged: boolean;
  selected: string | null;
  zoom: number;
  past: DrawingDoc[];
  future: DrawingDoc[];
  set: (p: Partial<DrwState>) => void;
  commit: (doc: DrawingDoc) => void;
  undo: () => void;
  redo: () => void;
}

export const useDrawing = create<DrwState>()((set, get) => ({
  open: false,
  doc: load(),
  tool: 'none',
  pending: null,
  pickingLeaderFor: null,
  justDragged: false,
  selected: null,
  zoom: 1,
  past: [],
  future: [],
  set: (p) => set(p),
  commit: (doc) => set((s) => ({ doc: syncActiveSheet(doc), past: [...s.past, s.doc].slice(-60), future: [] })),
  undo: () => {
    const s = get();
    const p = s.past[s.past.length - 1];
    if (p) set({ doc: p, past: s.past.slice(0, -1), future: [s.doc, ...s.future], pending: null, pickingLeaderFor: null });
  },
  redo: () => {
    const s = get();
    const n = s.future[0];
    if (n) set({ doc: n, past: [...s.past, s.doc], future: s.future.slice(1), pending: null, pickingLeaderFor: null });
  },
}));

let last: DrawingDoc | null = null;
useDrawing.subscribe((s) => {
  if (s.doc === last) return;
  last = s.doc;
  try {
    localStorage.setItem(KEY, JSON.stringify(s.doc));
  } catch {
    /* ignore */
  }
});

export function patchDrawing(p: Partial<DrawingDoc>) {
  const s = useDrawing.getState();
  s.commit({ ...s.doc, ...p });
}

const sheetUid = () => `sh${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

export function selectSheet(index: number) {
  const s = useDrawing.getState();
  const sheets = getDrawingSheets(s.doc);
  const idx = Math.min(Math.max(0, index), sheets.length - 1);
  if (idx === getActiveSheetIndex(s.doc) && s.doc.sheets) return;
  const target = sheets[idx]!.doc;
  useDrawing.setState({
    doc: { ...target, sheets, activeSheet: idx },
    selected: null,
    pending: null,
    pickingLeaderFor: null,
  });
}

export function addSheet(name?: string) {
  const s = useDrawing.getState();
  const sheets = getDrawingSheets(s.doc);
  const cur = stripSheets(s.doc);
  const blank = stripSheets(newDrawing());
  const nextDoc: SheetDoc = {
    ...blank,
    sheet: cur.sheet,
    orientation: cur.orientation,
    projection: cur.projection,
    source: cur.source,
    title: cur.title,
    partNo: cur.partNo,
    revision: cur.revision,
    drawnBy: cur.drawnBy,
    views: { front: true, top: false, right: false, left: false, back: false, bottom: false, iso: true },
  };
  const nextSheet: DrawingSheet = { id: sheetUid(), name: name || `Sheet ${sheets.length + 1}`, doc: nextDoc };
  const nextSheets = [...sheets, nextSheet];
  const nextIdx = nextSheets.length - 1;
  s.commit({ ...nextDoc, sheets: nextSheets, activeSheet: nextIdx });
  useDrawing.setState({ selected: null, pending: null, pickingLeaderFor: null });
}

export function duplicateSheet(index?: number) {
  const s = useDrawing.getState();
  const sheets = getDrawingSheets(s.doc);
  const idx = index !== undefined ? Math.min(Math.max(0, index), sheets.length - 1) : getActiveSheetIndex(s.doc);
  const src = sheets[idx]!;
  const clonedDoc = JSON.parse(JSON.stringify(src.doc)) as SheetDoc;
  const copy: DrawingSheet = { id: sheetUid(), name: `${src.name} (copy)`, doc: clonedDoc };
  const nextSheets = [...sheets.slice(0, idx + 1), copy, ...sheets.slice(idx + 1)];
  const nextIdx = idx + 1;
  s.commit({ ...clonedDoc, sheets: nextSheets, activeSheet: nextIdx });
  useDrawing.setState({ selected: null, pending: null, pickingLeaderFor: null });
}

export function renameSheet(index: number, name: string) {
  const trimmed = name.trim();
  if (!trimmed) return;
  const s = useDrawing.getState();
  const sheets = getDrawingSheets(s.doc);
  if (index < 0 || index >= sheets.length) return;
  const nextSheets = sheets.map((sh, i) => (i === index ? { ...sh, name: trimmed } : sh));
  const curIdx = getActiveSheetIndex(s.doc);
  s.commit({ ...nextSheets[curIdx]!.doc, sheets: nextSheets, activeSheet: curIdx });
}

export function deleteSheet(index: number) {
  const s = useDrawing.getState();
  const sheets = getDrawingSheets(s.doc);
  if (sheets.length <= 1 || index < 0 || index >= sheets.length) return;
  const nextSheets = sheets.filter((_, i) => i !== index);
  const curIdx = getActiveSheetIndex(s.doc);
  const nextIdx = Math.min(curIdx > index ? curIdx - 1 : curIdx, nextSheets.length - 1);
  s.commit({ ...nextSheets[nextIdx]!.doc, sheets: nextSheets, activeSheet: nextIdx });
  useDrawing.setState({ selected: null, pending: null, pickingLeaderFor: null });
}
