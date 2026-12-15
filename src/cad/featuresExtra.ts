/** Advanced CAD feature types: sheet metal, rib, split / boolean, helix / coil, surfacing, direct edit, draft, script. */
import type { BoolMode, EdgeRef, Expr, FaceRef, FeatureBase, PlaneRef, Vec2, Vec3 } from './types';

// ---------------------------------------------------------------- sheet metal

/** Base flange (closed sketch) or sheet from an open sketch (lines become walls joined by bends). */
export interface SheetMetalFeature extends FeatureBase {
  type: 'sheetmetal';
  sketch: string;
  thickness: Expr;
  /** Default inside bend radius. */
  radius: Expr;
  kFactor: Expr;
  /** Open sketches: how far the profile is extruded (along the sketch normal). */
  depth: Expr;
  /** Put the material on the other side of the sketch (closed: below the plane; open: other side of the line). */
  flip?: boolean;
  /** Open sketches: extrude the depth to the other side of the sketch plane. */
  flipDepth?: boolean;
  /** How the flat length of a bend is found: K-factor (default), bend allowance, bend deduction or a bend table. */
  bendRule?: BendRule;
  /** Bend allowance (per 90°) or bend deduction (per 90°) for the 'ba' / 'bd' rules. */
  bendValue?: Expr;
  /** Bend table rows for the 'table' rule. */
  bendTable?: BendTableRow[];
}

export type BendRule = 'k' | 'ba' | 'bd' | 'table';
/** One row of a bend table: the bend allowance of a bend of `angle` degrees at inside radius `radius` (thickness optional). */
export interface BendTableRow {
  angle: number;
  radius: number;
  thickness?: number;
  ba: number;
}

export type FlangePosition = 'bendOutside' | 'materialInside' | 'materialOutside';
export type ReliefKind = 'none' | 'rect' | 'obround' | 'tear';
export type CornerRelief = 'none' | 'square' | 'round' | 'obround' | 'tear';

/** Edge flange (and hem, which is a 180° flange folded back over the wall). */
export interface FlangeFeature extends FeatureBase {
  type: 'flange' | 'hem';
  edges: EdgeRef[];
  /** Flat length of the flange beyond the bend. */
  length: Expr;
  /** Bend angle, degrees (hems: 180). */
  angle: Expr;
  /** Inside bend radius ('' = the sheet's default). Hems: half the gap. */
  radius: Expr;
  position: FlangePosition;
  /** Bend toward the other side of the wall. */
  flip?: boolean;
  /** Pull the flange in from the start / end of the edge. */
  inset0: Expr;
  inset1: Expr;
  relief: ReliefKind;
  /** Relief width ('' = thickness) and depth beyond the bend ('' = radius + thickness). */
  reliefWidth: Expr;
  reliefDepth: Expr;
  corner: CornerRelief;
  /** Corner relief size ('' = radius + thickness). */
  cornerSize: Expr;
  /** Hem: closed (flattened), open with a gap, tear-drop (bent past 180°) or rolled (a curl, no straight leg). */
  hemType?: 'open' | 'closed' | 'teardrop' | 'rolled';
  /** Tear-drop / rolled hems: total bend angle, degrees (tear-drop 180–300, rolled 180–350). */
  hemAngle?: Expr;
}

/** Jog: two opposite bends along a sketch line on a wall, offsetting the far side of the wall. */
export interface JogFeature extends FeatureBase {
  type: 'jog';
  /** Sketch on a wall face; its first line is the jog line. */
  sketch: string;
  /** Offset of the moved part along the wall normal. */
  offset: Expr;
  angle: Expr;
  /** Move the other side of the line. */
  flipSide?: boolean;
  /** Jog toward the other face. */
  flip?: boolean;
}

/** Louver (lanced, formed hood) at each point of a sketch on a face. */
export interface LouverFeature extends FeatureBase {
  type: 'louver';
  sketch: string;
  length: Expr;
  width: Expr;
  height: Expr;
  /** Sheet thickness when the face is not on a sheet-metal part. */
  thickness: Expr;
  /** Long side along the sketch X (false) or Y (true) axis. */
  alongY?: boolean;
  /** Form toward the other side. */
  flip?: boolean;
  /** Open the hood toward −X / −Y instead. */
  reverse?: boolean;
}

/** Rip: a thin slit cut along a model edge, between the two faces that meet there (splits a thin part into flaps). */
export interface RipFeature extends FeatureBase {
  type: 'rip';
  edges: EdgeRef[];
  /** Width of the slit. */
  gap: Expr;
  /** How far the slit cuts in from the edge. */
  depth: Expr;
}

/** Sketched bend: bends a wall along a line drawn on it. */
export interface SketchBendFeature extends FeatureBase {
  type: 'sketchBend';
  sketch: string;
  angle: Expr;
  /** Inside bend radius ('' = the sheet's default). */
  radius: Expr;
  position: 'centerline' | 'start' | 'end';
  flip?: boolean;
  flipSide?: boolean;
}

/** Miter flange: one profile run along several edges, cut to fit at the corners. */
export interface MiterFlangeFeature extends FeatureBase {
  type: 'miterFlange';
  edges: EdgeRef[];
  length: Expr;
  angle: Expr;
  /** Second leg (0 = none). */
  length2: Expr;
  angle2: Expr;
  /** Second leg bends back the other way (Z) instead of further round (C). */
  back?: boolean;
  radius: Expr;
  gap: Expr;
  flip?: boolean;
}

/** Formed tool: dimple, formed countersink, lance tab or bead. */
export interface FormedFeature extends FeatureBase {
  type: 'formed';
  kind: 'dimple' | 'countersink' | 'lance' | 'bead';
  sketch: string;
  size: Expr;
  size2: Expr;
  height: Expr;
  angle: Expr;
  thickness: Expr;
}

/** Convert a solid to sheet metal: walls on the fixed face and every face joined to it by the bend edges. */
export interface ConvertSheetFeature extends FeatureBase {
  type: 'convertSheet';
  /** The first face stays fixed. */
  faces: FaceRef[];
  edges: EdgeRef[];
  thickness: Expr;
  radius: Expr;
  kFactor: Expr;
  gap: Expr;
  outside?: boolean;
}

/** Lofted bend: a sheet transition between two profiles, with its flat pattern. */
export interface LoftedBendFeature extends FeatureBase {
  type: 'loftedBend';
  sketch: string;
  sketch2: string;
  thickness: Expr;
  facets: Expr;
}

// ---------------------------------------------------------------- solids

export interface RibFeature extends FeatureBase {
  type: 'rib';
  /** Open sketch: every line is a rib. */
  sketch: string;
  thickness: Expr;
  /** 'parallel': material grows in the sketch plane toward the part; 'normal': grows along the sketch normal. */
  direction: 'parallel' | 'normal';
  /** Which side of the line (parallel) / of the plane (normal) the rib fills. */
  flip?: boolean;
  /** Thickness on both sides of the line (true) or one side. */
  symmetric?: boolean;
}

export interface SplitFeature extends FeatureBase {
  type: 'split';
  by: 'plane' | 'face';
  plane: PlaneRef;
  /** Face (of a part or a surface) used as the cutting tool. */
  face?: FaceRef;
  /** Planar faces cut as an infinite plane. */
  extend?: boolean;
  keep: 'both' | 'positive' | 'negative';
}

export interface BooleanFeature extends FeatureBase {
  type: 'boolean';
  op: 'union' | 'subtract' | 'intersect';
  /** Body numbers (0-based, as listed in Parts before this feature). */
  targets: number[];
  tools: number[];
  keepTools?: boolean;
}

/** Move / rotate / copy or scale (uniform / non-uniform) selected bodies. */
export interface TransformBodyFeature extends FeatureBase {
  type: 'transformBody';
  /** Target body indices (0-based, as strings); empty = all bodies. */
  targets: string[];
  op: 'move' | 'scale';
  dx: number | Expr;
  dy: number | Expr;
  dz: number | Expr;
  rx: number | Expr;
  ry: number | Expr;
  rz: number | Expr;
  sx: number | Expr;
  sy: number | Expr;
  sz: number | Expr;
  uniform: boolean;
  copy: boolean;
}

export interface HelixFeature extends FeatureBase {
  type: 'helix';
  /** Axis = the plane normal through the plane origin (+ an offset in the plane). */
  plane: PlaneRef;
  cx: Expr;
  cy: Expr;
  radius: Expr;
  pitch: Expr;
  turns: Expr;
  /** Taper angle, degrees (positive widens). */
  taper: Expr;
  leftHand?: boolean;
  /** Start angle, degrees. */
  start: Expr;
}

/** Coil / spring solid: a round or square wire swept along a (tapered) helix, optional closed / ground ends. */
export interface CoilFeature extends Omit<HelixFeature, 'type'> {
  type: 'coil';
  wire: Expr;
  section: 'round' | 'square';
  /** Closed (dead) turns at each end, pitch = wire size. */
  closedTurns: Expr;
  ground?: boolean;
  mode: BoolMode;
}

export interface DraftFeature extends FeatureBase {
  type: 'draft';
  faces: FaceRef[];
  neutral: PlaneRef;
  angle: Expr;
  flip?: boolean;
}
/** Wrap a sketch onto a cylindrical face (SolidWorks Wrap). The sketch's X wraps around the
 *  circumference (as arc length), its Y runs along the axis. Emboss raises material, deboss cuts
 *  a groove. Cylindrical faces only — the kernel cannot unwrap other surfaces. */
export interface WrapFeature extends FeatureBase {
  type: 'wrap';
  /** Sketch whose closed regions are wrapped. */
  sketch: string;
  /** Selected regions (indices); empty = all. */
  regions?: number[];
  /** Target cylindrical face. */
  face: FaceRef;
  /** Emboss raises material outward; deboss cuts a groove inward. */
  wrapType: 'emboss' | 'deboss';
  /** Radial height (emboss) or depth (deboss), mm. */
  depth: Expr;
  /** Circumferential offset around the cylinder (arc length, mm). */
  around?: Expr;
  /** Axial offset along the cylinder, mm. */
  along?: Expr;
  /** Wrap the mirrored sketch (reverse the circumferential direction). */
  flip?: boolean;
}

// ---------------------------------------------------------------- surfaces / direct edit

export interface OffsetSurfaceFeature extends FeatureBase {
  type: 'offsetSurface';
  faces: FaceRef[];
  distance: Expr;
}
export interface ThickenFeature extends FeatureBase {
  type: 'thicken';
  faces: FaceRef[];
  thickness: Expr;
  flip?: boolean;
  both?: boolean;
  mode: BoolMode;
}
export interface FillSurfaceFeature extends FeatureBase {
  type: 'fillSurface';
  /** A closed loop of boundary edges. */
  edges: EdgeRef[];
  /** Sew into the open surface the edges belong to (closing it into a solid when possible). */
  merge?: boolean;
}
export interface RuledSurfaceFeature extends FeatureBase {
  type: 'ruledSurface';
  /** Two edges (or chains of edges) — first half / second half when more than two are picked. */
  edges: EdgeRef[];
}
export interface ExtendSurfaceFeature extends FeatureBase {
  type: 'extendSurface';
  faces: FaceRef[];
  distance: Expr;
}
export interface DeleteFaceFeature extends FeatureBase {
  type: 'deleteFace';
  faces: FaceRef[];
  /** Close the openings again (cap them with filled surfaces) so the part stays solid. */
  heal: boolean;
}
export interface FillGapsFeature extends FeatureBase {
  type: 'fillGaps';
  /** Faces of the open bodies to fill. Empty = fill every open body in the part. */
  faces?: FaceRef[];
  /** Rebuild each closed result as a solid (otherwise leave it as a capped surface). */
  solidify: boolean;
}
export interface ReplaceFaceFeature extends FeatureBase {
  type: 'replaceFace';
  faces: FaceRef[];
  /** A face of a surface (or another part) to replace them with. */
  tool?: FaceRef;
}
export interface MoveFaceFeature extends FeatureBase {
  type: 'moveFace';
  faces: FaceRef[];
  /** Offset along each face's normal (negative moves into the part). */
  distance: Expr;
}

// ---------------------------------------------------------------- script

export interface ScriptParam {
  name: string;
  expr: Expr;
}
export interface ScriptFeature extends FeatureBase {
  type: 'script';
  code: string;
  params: ScriptParam[];
  mode: BoolMode;
}

export type ExtraFeature =
  | SheetMetalFeature
  | FlangeFeature
  | JogFeature
  | LouverFeature
  | RipFeature
  | SketchBendFeature
  | MiterFlangeFeature
  | FormedFeature
  | ConvertSheetFeature
  | LoftedBendFeature
  | RibFeature
  | SplitFeature
  | BooleanFeature
  | TransformBodyFeature
  | HelixFeature
  | CoilFeature
  | DraftFeature
  | WrapFeature
  | OffsetSurfaceFeature
  | ThickenFeature
  | FillSurfaceFeature
  | RuledSurfaceFeature
  | ExtendSurfaceFeature
  | DeleteFaceFeature
  | FillGapsFeature
  | ReplaceFaceFeature
  | MoveFaceFeature
  | ScriptFeature;

// ---------------------------------------------------------------- configurations / results

export interface CadConfig {
  name: string;
  /** Variable name → expression overriding the variable table. */
  values: Record<string, Expr>;
  /** Feature ids suppressed in this configuration. */
  suppress?: string[];
}

export type FlatCurve =
  | { t: 'line'; a: Vec2; b: Vec2 }
  | { t: 'arc'; c: Vec2; r: number; a0: number; a1: number }
  | { t: 'poly'; pts: Vec2[] };

export interface FlatBend {
  a: Vec2;
  b: Vec2;
  angle: number;
  radius: number;
  /** Bend allowance (length of the bend zone in the flat). */
  ba: number;
  up: boolean;
}

export interface FlatPattern {
  thickness: number;
  kFactor: number;
  outline: FlatCurve[];
  bends: FlatBend[];
  /** Formed features (louvers) drawn on the flat. */
  marks: Vec2[][];
  min: Vec2;
  max: Vec2;
  area: number;
  mesh: import('./types').BodyMesh;
}

export interface FeatureInfo {
  /** Parts that existed before this feature (for body pickers). */
  bodiesBefore?: number;
  frozen?: boolean;
  repaired?: number;
  note?: string;
  length?: number;
}

export type { Vec3 };
