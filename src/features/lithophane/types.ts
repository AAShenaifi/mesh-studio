/** Lithophane shapes (3dp.rocks-style set plus a few extras). */
export type LithoShape =
  | 'flat'
  | 'rounded'
  | 'circle'
  | 'oval'
  | 'heart'
  | 'hexagon'
  | 'outer'
  | 'inner'
  | 'cylinder'
  | 'lamp'
  | 'globe';

export interface LithoSettings {
  shape: LithoShape;
  /** Picture width in mm (flat and curved). For cylinder / lamp / globe the picture wraps all the way round. */
  size: number;
  /** Cylinder, lamp (bottom), globe: outside diameter in mm. */
  diameter: number;
  /** Lamp: top diameter (a tapered shade). */
  topDiameter: number;
  /** Thickest point (darkest pixels), mm. */
  maxThickness: number;
  /** Thinnest point (brightest pixels), mm. */
  minThickness: number;
  /** Frame around the picture, mm (0 = none). */
  border: number;
  /** Frame thickness, mm (defaults to the max thickness). */
  frameThickness: number;
  /** Curved shapes: how far round the arc goes, degrees. */
  curve: number;
  /** Positive: dark pixels are thick (light shines through bright areas). Negative flips it. */
  negative: boolean;
  /** Mirror left-right. */
  mirror: boolean;
  /** -100..100 */
  brightness: number;
  /** -100..100 */
  contrast: number;
  /** 0.3..3 */
  gamma: number;
  /** Mesh spacing in mm (smaller = finer and heavier). */
  resolution: number;
  /** Flat shapes: depth of a foot along the bottom edge so it stands by itself (0 = none). */
  stand: number;
  /** Flat shapes: hole at the top for a string or hook. */
  hanger: boolean;
  hangerDiameter: number;
  /** Cylinder / lamp / globe: solid band at the bottom and top (mm), so it stands and does not crack. */
  band: number;
  /** Globe: opening at the bottom for the light, degrees of latitude (0 = closed pole region kept tiny). */
  globeOpening: number;
  /** Stand it upright (best print quality) or lay it flat. */
  upright: boolean;
}

export const DEFAULT_LITHO: LithoSettings = {
  shape: 'flat',
  size: 100,
  diameter: 80,
  topDiameter: 60,
  maxThickness: 3,
  minThickness: 0.6,
  border: 3,
  frameThickness: 3,
  curve: 120,
  negative: false,
  mirror: false,
  brightness: 0,
  contrast: 0,
  gamma: 1,
  resolution: 0.25,
  stand: 0,
  hanger: false,
  hangerDiameter: 4,
  band: 4,
  globeOpening: 50,
  upright: true,
};

export const SHAPES: Array<{ id: LithoShape; label: string; group: 'Flat' | 'Curved' | 'Round' }> = [
  { id: 'flat', label: 'Flat', group: 'Flat' },
  { id: 'rounded', label: 'Rounded corners', group: 'Flat' },
  { id: 'circle', label: 'Circle', group: 'Flat' },
  { id: 'oval', label: 'Oval', group: 'Flat' },
  { id: 'heart', label: 'Heart', group: 'Flat' },
  { id: 'hexagon', label: 'Hexagon', group: 'Flat' },
  { id: 'outer', label: 'Outer curve', group: 'Curved' },
  { id: 'inner', label: 'Inner curve', group: 'Curved' },
  { id: 'cylinder', label: 'Cylinder (lamp)', group: 'Round' },
  { id: 'lamp', label: 'Lamp shade (tapered)', group: 'Round' },
  { id: 'globe', label: 'Globe / moon lamp', group: 'Round' },
];

export const isFlat = (s: LithoShape) => ['flat', 'rounded', 'circle', 'oval', 'heart', 'hexagon'].includes(s);
export const isRound = (s: LithoShape) => s === 'cylinder' || s === 'lamp' || s === 'globe';

/** Grey image at any resolution (0 = black, 1 = white). */
export interface Gray {
  w: number;
  h: number;
  v: Float32Array;
}

export interface LithoMesh {
  positions: Float32Array;
  size: [number, number, number];
  triangles: number;
}
