export type SheetSize = 'A4' | 'A3' | 'A2' | 'A1' | 'A0' | 'ANSI-A' | 'ANSI-B' | 'ANSI-C' | 'ANSI-D';
export type SheetOrientation = 'landscape' | 'portrait';
export const SHEETS: Record<SheetSize, [number, number]> = {
  A4: [297, 210],
  A3: [420, 297],
  A2: [594, 420],
  A1: [841, 594],
  A0: [1189, 841],
  'ANSI-A': [279.4, 215.9],
  'ANSI-B': [431.8, 279.4],
  'ANSI-C': [558.8, 431.8],
  'ANSI-D': [863.6, 558.8],
};

/** Sheet width and height (mm) accounting for landscape or portrait orientation. */
export function sheetDims(size: SheetSize, orientation: SheetOrientation = 'landscape'): [number, number] {
  const [w, h] = SHEETS[size] ?? SHEETS.A4;
  return orientation === 'portrait' ? [h, w] : [w, h];
}

/** 'front' | 'top' | 'right' | 'left' | 'back' | 'bottom' | 'iso' | `sec:<id>` | `det:<id>` */
export type ViewKey = string;
export const MAIN_VIEWS = ['front', 'top', 'right', 'left', 'back', 'bottom', 'iso'] as const;
export type MainView = (typeof MAIN_VIEWS)[number];

export type DimKind = 'h' | 'v' | 'aligned' | 'dia' | 'rad' | 'angle' | 'ordH' | 'ordV';
export type TolMode = 'none' | 'symmetric' | 'bilateral' | 'limit' | 'fit';
export type DimFrame = 'none' | 'reference' | 'basic';

export interface Dim {
  id: string;
  view: ViewKey;
  kind: DimKind;
  /** Linear: the two measured points. dia / rad: a = circle centre, b = [radius, leader angle °]. angle: a = vertex, b and c = points on the two legs. ordH / ordV: a = datum origin, b = measured point. View mm. */
  a: [number, number];
  b: [number, number];
  c?: [number, number];
  /** Linear / ordinate: distance of the dimension line (paper mm). dia / rad: leader length. angle: arc radius. */
  off: number;
  auto?: boolean;
  /** True-length dimension: the measured points in 3D (isometric views). */
  a3?: [number, number, number];
  b3?: [number, number, number];
  /** Text before the value ("2× "). */
  prefix?: string;
  /** Text after the value (" THRU", " TYP"). */
  suffix?: string;
  /** Dimensional tolerance display mode. */
  tolMode?: TolMode;
  /** Upper deviation / symmetric tolerance magnitude (mm or °). */
  tolPlus?: number;
  /** Lower deviation magnitude (or signed lower deviation) (mm or °). */
  tolMinus?: number;
  /** ISO fit class text (e.g. 'H7', 'g6', 'H7/g6'). */
  fitClass?: string;
  /** Fixed decimal places (0 | 1 | 2 | 3); omitted = auto. */
  precision?: number;
  /** Dimension frame: reference parentheses (20.0) or basic box [20.0]. */
  frame?: DimFrame;
  /** Appends dual inch value [X.XXX"] for linear/radial/ordinate dimensions. */
  dualUnits?: boolean;
}

/** Broken view: the band a…b (view mm along the view's x or y) is cut out and the ends drawn closer. */
export interface BreakView {
  id: string;
  view: Exclude<MainView, 'iso'>;
  dir: 'x' | 'y';
  a: number;
  b: number;
  /** Gap between the break lines (paper mm). */
  gap: number;
}

export type SketchKind = 'line' | 'circle' | 'arc';
export interface SketchDim {
  id: string;
  type: 'length' | 'angle' | 'dx' | 'dy' | 'diameter' | 'radius' | 'sweep';
  /** Expression (numbers, + − × ÷, part studio variables). */
  expr: string;
  off: number;
}
/** Parametric sketch entity on a view (view mm) or on the sheet (paper mm); its dimensions drive it. */
export interface DSketch {
  id: string;
  view?: ViewKey;
  kind: SketchKind;
  /** line: x1 y1 x2 y2 · circle: cx cy r · arc: cx cy r a0° a1° */
  p: number[];
  dims: SketchDim[];
  style: 'solid' | 'center' | 'hidden';
}

export interface Section {
  id: string;
  label: string;
  /** View the cutting plane is parallel to: front → plane Y = at, top → Z = at, right → X = at. */
  source: 'front' | 'top' | 'right';
  at: number;
  /** Breaks inherited from the broken view the section was made from. */
  breaks?: string[];
}
export interface Detail {
  id: string;
  label: string;
  source: ViewKey;
  /** Circle on the source view (view mm). */
  cx: number;
  cy: number;
  r: number;
  zoom: number;
}

export type GdtSym =
  | 'position' | 'flatness' | 'straightness' | 'circularity' | 'cylindricity' | 'perpendicularity' | 'parallelism'
  | 'angularity' | 'profileLine' | 'profileSurface' | 'concentricity' | 'symmetry' | 'circularRunout' | 'totalRunout';
export const GDT_SYMS: Array<{ id: GdtSym; label: string }> = [
  { id: 'position', label: 'Position' }, { id: 'flatness', label: 'Flatness' }, { id: 'straightness', label: 'Straightness' },
  { id: 'circularity', label: 'Circularity' }, { id: 'cylindricity', label: 'Cylindricity' }, { id: 'perpendicularity', label: 'Perpendicularity' },
  { id: 'parallelism', label: 'Parallelism' }, { id: 'angularity', label: 'Angularity' }, { id: 'profileLine', label: 'Profile of a line' },
  { id: 'profileSurface', label: 'Profile of a surface' }, { id: 'concentricity', label: 'Concentricity' }, { id: 'symmetry', label: 'Symmetry' },
  { id: 'circularRunout', label: 'Circular runout' }, { id: 'totalRunout', label: 'Total runout' },
];

export type GdtMod = '' | 'M' | 'L' | 'S';

export interface GdtSpec {
  sym: GdtSym;
  dia: boolean;
  tol: string;
  datums: string;
  /** Material condition modifier inside tolerance cell (MMC / LMC / RFS). */
  mod?: GdtMod;
  /** All-around circle ○ at leader bend. */
  allAround?: boolean;
  /** Per-datum material modifiers corresponding to each datum reference. */
  datumMods?: string[];
}

export type SurfaceMachining = 'any' | 'required' | 'prohibited';
export interface SurfaceFinishSpec {
  ra: string;
  machining: SurfaceMachining;
  process?: string;
}

export type WeldType = 'fillet' | 'vgroove' | 'bevel' | 'square' | 'plug' | 'spot';
export type WeldSide = 'arrow' | 'other' | 'both';
export interface WeldSpec {
  weldType: WeldType;
  side: WeldSide;
  size: string;
  length?: string;
  allAround?: boolean;
  field?: boolean;
  tail?: string;
}

export interface Note {
  id: string;
  kind: 'note' | 'gdt' | 'datum' | 'surfaceFinish' | 'weld';
  /** Paper mm. */
  x: number;
  y: number;
  text: string;
  size?: number;
  /** Optional leader arrow target point (paper mm). */
  anchor?: [number, number];
  gdt?: GdtSpec;
  surfaceFinish?: SurfaceFinishSpec;
  weld?: WeldSpec;
}

export interface RevisionRow {
  rev: string;
  desc: string;
  date: string;
  by: string;
}

export type SheetDoc = Omit<DrawingDoc, 'sheets' | 'activeSheet'>;
export interface DrawingSheet {
  id: string;
  name: string;
  doc: SheetDoc;
}

export interface DrawingDoc {
  sheet: SheetSize;
  orientation?: SheetOrientation;
  projection: 'third' | 'first';
  /** 0 = pick a standard scale that fits. */
  scale: number;
  views: Record<MainView, boolean>;
  showHidden: boolean;
  autoDims: boolean;
  centerMarks: boolean;
  dims: Dim[];
  sections: Section[];
  details: Detail[];
  notes: Note[];
  /** Dragged view centres (paper mm). */
  pos: Record<ViewKey, [number, number]>;
  drawnBy: string;
  title: string;
  partNo: string;
  revision: string;
  breaks?: BreakView[];
  sketches?: DSketch[];
  /** Draw the part studio or the assembly. */
  source?: 'part' | 'assembly';
  /** Assembly: item balloons on this view, linked to the BOM table. */
  balloons?: boolean;
  balloonView?: MainView;
  /** Per-item balloon drag offsets from their default position (paper mm). */
  balloonOffsets?: Record<number, [number, number]>;
  bomTable?: boolean;
  /** Assembly: draw exploded view at explodeProgress (0..1). */
  exploded?: boolean;
  explodeProgress?: number;
  /** ANSI/ISO Revision Table in top-right corner of the sheet. */
  showRevTable?: boolean;
  revisions?: RevisionRow[];
  /** Auto-detected Hole Table above the title block + leader tags on the view. */
  showHoleTable?: boolean;
  holeTableView?: MainView;
  /** Multi-sheet support: top-level fields always stay synced with sheets[activeSheet].doc. */
  sheets?: DrawingSheet[];
  activeSheet?: number;
}

export const newDrawing = (): DrawingDoc => ({
  sheet: 'A4',
  orientation: 'landscape',
  projection: 'third',
  scale: 0,
  views: { front: true, top: true, right: true, left: false, back: false, bottom: false, iso: true },
  showHidden: true,
  autoDims: true,
  centerMarks: true,
  dims: [],
  sections: [],
  details: [],
  notes: [],
  pos: {},
  drawnBy: '',
  title: '',
  partNo: '',
  revision: 'A',
});

export type LineStyle = 'solid' | 'hidden' | 'center';
export type Layer = 'visible' | 'hidden' | 'dim' | 'frame' | 'center' | 'hatch' | 'note';
/** Paper primitives, millimetres, y down (SVG convention). */
export interface PLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  w: number;
  style?: LineStyle;
  layer: Layer;
  owner?: string;
  /** Polyline approximation of an exact circle/arc already in Paper.circles/arcs; omitted from DXF LINE output. */
  dxfSkip?: boolean;
}
export interface PText { x: number; y: number; size: number; text: string; anchor: 'start' | 'middle' | 'end'; rot?: number; bold?: boolean; layer: Layer; owner?: string }
export interface PTri { pts: [number, number, number, number, number, number]; layer: Layer }
export interface PCircle { cx: number; cy: number; r: number; layer: Layer; width: number; style?: LineStyle; owner?: string }
export interface PArc { cx: number; cy: number; r: number; startAngle: number; endAngle: number; layer: Layer; width: number; style?: LineStyle; owner?: string }
export interface Placed {
  key: ViewKey;
  kind: 'main' | 'sec' | 'det';
  cx: number;
  cy: number;
  mx: number;
  my: number;
  s: number;
  /** Half size on paper. */
  hw: number;
  hh: number;
  snaps: Array<[number, number]>;
  /** 3D point of each snap (isometric true-length dimensions). */
  snaps3?: Array<[number, number, number] | null>;
  circles: Array<{ x: number; y: number; r: number; hole: boolean }>;
  /** Breaks: bands squeezed to a gap (view mm; gapM = gap in view mm at this scale). */
  brk?: Array<{ dir: 'x' | 'y'; a: number; b: number; gapM: number }>;
}
export interface Paper {
  w: number;
  h: number;
  lines: PLine[];
  texts: PText[];
  tris: PTri[];
  circles?: PCircle[];
  arcs?: PArc[];
  placed: Placed[];
  scale: number;
  /** Cutting-plane lines of sections, paper mm (for picking). */
  cuts: Array<{ id: string; x1: number; y1: number; x2: number; y2: number }>;
}
