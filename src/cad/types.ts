/** Parametric CAD document: variables + an ordered feature tree, rebuilt by OpenCascade. */

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

/** A number or an expression over the document variables ("width / 2 + 3"). */
export type Expr = string;

export interface Variable {
  name: string;
  expr: Expr;
  /** Optional note shown in the table. */
  note?: string;
}

// ---------------------------------------------------------------- sketch

export interface SkPoint {
  id: string;
  t: 'point';
  x: number;
  y: number;
}
export interface SkLine {
  id: string;
  t: 'line';
  a: string;
  b: string;
  construction?: boolean;
}
export interface SkCircle {
  id: string;
  t: 'circle';
  c: string;
  r: number;
  construction?: boolean;
}
/** Counter-clockwise arc from `a` to `b` around centre `c`. */
export interface SkArc {
  id: string;
  t: 'arc';
  c: string;
  a: string;
  b: string;
  construction?: boolean;
}
/** True ellipse: centre point `c`, semi-axes rx (along the rotated X) and ry, rotation of the major axis (radians). */
export interface SkEllipse {
  id: string;
  t: 'ellipse';
  c: string;
  rx: number;
  ry: number;
  /** Major-axis angle from the sketch X axis, radians. */
  rot: number;
  construction?: boolean;
}
/** True B-spline through its point list (OpenCascade interpolation). Closed joins the last point back to the first. */
export interface SkSpline {
  id: string;
  t: 'spline';
  /** Ids of the points the curve passes through, in order. */
  pts: string[];
  closed?: boolean;
  construction?: boolean;
}
export type SkEntity = SkPoint | SkLine | SkCircle | SkArc | SkEllipse | SkSpline;
export type SkCurve = SkLine | SkCircle | SkArc | SkEllipse | SkSpline;

export type ConstraintType =
  | 'coincident'
  | 'horizontal'
  | 'vertical'
  | 'parallel'
  | 'perpendicular'
  | 'equal'
  | 'tangent'
  | 'concentric'
  | 'midpoint'
  | 'pointOnLine'
  | 'pointOnCircle'
  | 'pointOnEllipse'
  | 'pointOnSpline'
  | 'collinear'
  | 'fix'
  | 'symmetric'
  | 'distance'
  | 'hdistance'
  | 'vdistance'
  | 'radius'
  | 'diameter'
  | 'majorRadius'
  | 'minorRadius'
  | 'angle';

export interface Constraint {
  id: string;
  type: ConstraintType;
  /** Entity ids, in the order the constraint expects. */
  refs: string[];
  /** Dimension value (expression) for driving constraints. */
  value?: Expr;
  /** Driven / reference dimension: measured from geometry, ignored by the solver. */
  driven?: boolean;
  /** Where the dimension label sits (sketch coordinates, relative offset). */
  label?: Vec2;
}

/** Where a sketch or a plane feature lies. */
export type PlaneRef =
  | { kind: 'std'; name: 'XY' | 'XZ' | 'YZ' }
  | { kind: 'face'; face: FaceRef }
  | { kind: 'feature'; id: string };

/** A face picked in the model, re-found on every rebuild by its position and normal. */
export interface FaceRef {
  point: Vec3;
  normal: Vec3;
  /** Persistent name (see engine/naming.ts): resolved first, so the reference survives dimension changes. */
  name?: string;
}
/** An edge picked in the model, re-found by its midpoint (and direction). */
export interface EdgeRef {
  point: Vec3;
  dir?: Vec3;
  /** Persistent names of the two faces meeting at the edge (resolved first). */
  faces?: [string, string];
}

export type BoolMode = 'new' | 'add' | 'cut' | 'intersect';

export interface FeatureBase {
  id: string;
  name: string;
  suppressed?: boolean;
  /** While this feature is suppressed, features that depend on it keep their last built geometry. */
  freezeChildren?: boolean;
  /** Optional SolidWorks/Onshape feature-tree folder name for grouping. */
  folder?: string;
}

export interface SketchFeature extends FeatureBase {
  type: 'sketch';
  plane: PlaneRef;
  entities: SkEntity[];
  constraints: Constraint[];
}
export interface PlaneFeature extends FeatureBase {
  type: 'plane';
  base: PlaneRef;
  offset: Expr;
  /** Tilt about the plane's own X axis, degrees. */
  angle?: Expr;
  /** Reference plane construction mode: offset/tilt (default), midplane between two planes, or 3 points. */
  planeMode?: 'offset' | 'midplane' | 'threePoint';
  /** Second plane for midplane mode. */
  base2?: PlaneRef;
  /** Three world XYZ points for threePoint mode. */
  pts?: [Vec3, Vec3, Vec3];
}
export interface ExtrudeFeature extends FeatureBase {
  type: 'extrude';
  sketch: string;
  /** Selected regions (indices in the sketch's region list); empty = all. */
  regions?: number[];
  distance: Expr;
  /** 'one' side, 'symmetric' about the plane, or 'two' sides with distance2. 'next' stops at the
   *  nearest face the extrusion runs into; 'body' stops at a chosen body. */
  extent: 'one' | 'symmetric' | 'two' | 'through' | 'surface' | 'offset' | 'next' | 'body';
  distance2?: Expr;
  /** End face for 'surface' (SolidWorks Up To Surface) and 'offset' (Offset From Surface). */
  upTo?: FaceRef;
  /** Target body index for 'body' (SolidWorks Up To Body). */
  upToBody?: number;
  /** 'offset': distance from the end face back toward the sketch (mm). */
  upToOffset?: Expr;
  flip?: boolean;
  /** Draft (taper) angle, degrees. */
  draft?: Expr;
  /** Thin-wall extrusion: offsets closed profiles or thickens open sketch chains. */
  thin?: boolean;
  /** Thin feature wall thickness (mm). */
  thinThickness?: number;
  /** Which side of the sketch contour the thin wall grows toward. */
  thinSide?: 'out' | 'in' | 'mid';
  mode: BoolMode;
}
export interface RevolveFeature extends FeatureBase {
  type: 'revolve';
  sketch: string;
  regions?: number[];
  /** Line entity in the sketch used as the axis, or the sketch's own X / Y axis. */
  axis: string;
  angle: Expr;
  /** SolidWorks revolve type: Blind (one direction, default), Mid Plane, or Two Directions with angle2. */
  revType?: 'one' | 'mid' | 'two';
  angle2?: Expr;
  mode: BoolMode;
}
export interface FilletFeature extends FeatureBase {
  type: 'fillet' | 'chamfer';
  edges: EdgeRef[];
  /** Apply to every edge of the body when no edges are picked. */
  all?: boolean;
  radius: Expr;
  /** Variable fillet: radius at the end of each edge (radius = start). */
  radius2?: Expr;
  /** Chamfer mode: equal distance, two asymmetric distances, or distance & angle. */
  chamferMode?: 'equal' | 'twoDist' | 'distAngle';
  /** Second distance for twoDist chamfer (mm). */
  distance2?: number;
  /** Angle for distAngle chamfer (degrees). */
  chamferAngle?: number;
}
export interface ShellFeature extends FeatureBase {
  type: 'shell';
  faces: FaceRef[];
  thickness: Expr;
}
export interface HoleFeature extends FeatureBase {
  type: 'hole';
  /** Sketch whose points (not on curves) mark the hole centres. */
  sketch: string;
  diameter: Expr;
  depth: Expr;
  through: boolean;
  kind: 'simple' | 'counterbore' | 'countersink';
  cbDiameter?: Expr;
  cbDepth?: Expr;
  /** Countersink angle, degrees. */
  csAngle?: Expr;
  /** Optional ISO metric preset size (e.g. 'M3', 'M6') and fit. */
  standard?: string;
  fit?: string;
}
export interface PatternFeature extends FeatureBase {
  type: 'pattern';
  kind: 'linear' | 'circular' | 'curve' | 'fill' | 'table' | 'points';
  /** Pattern the result of these features (tool bodies), or the whole body when empty. */
  features: string[];
  count: Expr;
  /** Linear: spacing along dir; circular: total angle. */
  spacing: Expr;
  dir: Vec3;
  count2?: Expr;
  spacing2?: Expr;
  dir2?: Vec3;
  axisPoint?: Vec3;
  angle?: Expr;
  /** Bidirectional: copies on both sides of the seed (direction 1 / 2). */
  symmetric?: boolean;
  symmetric2?: boolean;
  /** Staggered rows: every other row (direction 2) shifts this far along direction 1. */
  stagger?: Expr;
  /** Instances to leave out: "3, 5" (linear / circular / curve) or "2:3" (column:row), 1 = the seed. */
  skip?: string;
  /** Curve-driven: sketch or helix used as the path; copies follow its tangent when align is on. */
  path?: string;
  align?: boolean;
  /** Fill: sketch whose closed shape is filled. Points: sketch whose points get a copy. */
  boundary?: string;
  regions?: number[];
  layout?: 'grid' | 'hex' | 'rings';
  /** Fill: least distance from a copy's middle to the outline. */
  margin?: Expr;
  /** Table: one copy per line, "X, Y, Z, angle" (angle about Z through the original's middle). */
  table?: string;
  /** Table: distances from the original, or positions for the copies' middle. */
  absolute?: boolean;
}
export interface MirrorFeature extends FeatureBase {
  type: 'mirror';
  plane: PlaneRef;
  /** Keep the original and fuse the mirror (true) or only mirror. */
  merge: boolean;
}
export interface PrimitiveFeature extends FeatureBase {
  type: 'primitive';
  shape: 'box' | 'cylinder' | 'sphere' | 'cone' | 'torus';
  a: Expr;
  b: Expr;
  c: Expr;
  position: [Expr, Expr, Expr];
  mode: BoolMode;
}
export interface LoftFeature extends FeatureBase {
  type: 'loft';
  sketches: string[];
  ruled?: boolean;
  /** Loft to a point: taper the start of the loft to this apex (world mm). With a single profile
   *  and an end point this makes a cone/dome. */
  startPoint?: [Expr, Expr, Expr];
  /** Loft to a point: taper the end of the loft to this apex (world mm). */
  endPoint?: [Expr, Expr, Expr];
  mode: BoolMode;
}
export interface SweepFeature extends FeatureBase {
  type: 'sweep';
  profile: string;
  path: string;
  /** Optional guide rail (a sketch or helix): the profile is turned so it keeps following this
   *  wire along the path (OpenCascade auxiliary spine) — an orientation guide. Note it steers the
   *  profile's twist; unlike a SolidWorks guide curve it does not scale the profile to the rail. */
  guide?: string;
  /** Profile orientation along the path (ignored when a guide rail is set):
   *  'frenet' auto-corrected frame (default), 'keep' constant orientation,
   *  'orthogonal' profile forced perpendicular to the path. */
  orient?: 'frenet' | 'keep' | 'orthogonal';
  mode: BoolMode;
}
export interface ImportFeature extends FeatureBase {
  type: 'import';
  fileName: string;
  /** File bytes (base64). STEP/BREP: text; STL: binary STL. All exact except STL (a mesh). */
  data: string;
  /** How the kernel should read `data`. Omitted on older docs → inferred from fileName. */
  format?: 'step' | 'stl' | 'brep';
  mode: BoolMode;
}
export interface ThreadFeature extends FeatureBase {
  type: 'thread';
  /** Cylindrical face to thread (outside: external thread; inside: internal). */
  face: FaceRef;
  pitch: Expr;
  depth: Expr;
  length: Expr;
  internal: boolean;
}
export interface TextFeature extends FeatureBase {
  type: 'text';
  plane: PlaneRef;
  text: string;
  /** Font file name in /fonts (without .ttf). */
  font: string;
  size: Expr;
  depth: Expr;
  x: Expr;
  y: Expr;
  mode: BoolMode;
}

export type Feature =
  | SketchFeature
  | PlaneFeature
  | ExtrudeFeature
  | RevolveFeature
  | FilletFeature
  | ShellFeature
  | HoleFeature
  | PatternFeature
  | MirrorFeature
  | PrimitiveFeature
  | LoftFeature
  | SweepFeature
  | ImportFeature
  | ThreadFeature
  | TextFeature
  | import('./featuresExtra').ExtraFeature;

export type FeatureType = Feature['type'];

export interface CadDoc {
  id: string;
  name: string;
  units: 'mm';
  variables: Variable[];
  features: Feature[];
  /** Features after this index are not built (roll-back bar). */
  rollback?: number;
  material: string;
  /** Optional custom material density override (g/cm³). */
  customDensity?: number;
  color: string;
  /** Configuration table (named rows of variable values / suppressed features) and the active row. */
  configs?: import('./featuresExtra').CadConfig[];
  activeConfig?: string;
  /** Render workspace: appearances per body, scene, camera and output settings (not used by the build). */
  render?: Partial<import('./render/store').CadRenderSettings>;
}

// ---------------------------------------------------------------- build result

export interface FaceInfo {
  id: number;
  type: string;
  /** Persistent name, copied into references picked on this face. */
  name?: string;
  center: Vec3;
  normal: Vec3;
  area: number;
  /** Planar faces: a frame for sketching on them. */
  plane?: { origin: Vec3; xDir: Vec3; normal: Vec3 };
  /** Cylinders: axis point, direction, radius and the face's extent along the axis. */
  axis?: { point: Vec3; dir: Vec3; radius: number; v0: number; v1: number };
}
export interface EdgeInfo {
  id: number;
  type: string;
  /** Persistent names of the two faces meeting here. */
  faces?: [string, string];
  mid: Vec3;
  dir: Vec3;
  length: number;
  /** Start and end points of the edge when available. */
  start?: Vec3;
  end?: Vec3;
  /** Circular / arc edges: centre and radius. */
  circle?: { center: Vec3; radius: number };
}
export interface BodyMesh {
  vertices: Float32Array;
  normals: Float32Array;
  triangles: Uint32Array;
  /** Triangle ranges (in index units) per face id. */
  faceGroups: Array<{ start: number; count: number; faceId: number }>;
  lines: Float32Array;
  edgeGroups: Array<{ start: number; count: number; edgeId: number }>;
  faces: FaceInfo[];
  edges: EdgeInfo[];
  volume: number;
  area: number;
  center: Vec3;
  /** Exact Center of Mass from signed-tetrahedron mesh integration (mm). */
  com?: Vec3;
  /** Principal / diagonal moments of inertia [Ixx, Iyy, Izz] about CoM per unit density (mm⁵). */
  inertia?: Vec3;
  bbox: [Vec3, Vec3];
}
export interface BuildResult {
  bodies: BodyMesh[];
  /** Per feature id: error message when it failed. */
  errors: Record<string, string>;
  /** Per sketch id: world frame and region count (for the UI). */
  sketches: Record<string, { origin: Vec3; xDir: Vec3; yDir: Vec3; normal: Vec3; regions: number }>;
  /** Plane features' frames. */
  planes: Record<string, { origin: Vec3; xDir: Vec3; normal: Vec3 }>;
  ms: number;
  /** Open surface bodies (surfacing / delete face). */
  surfaces?: BodyMesh[];
  /** Curves (helices) as polylines, xyz triples, per feature id. */
  curves?: Record<string, Float32Array>;
  /** Sheet-metal flat patterns per sheet-metal feature id. */
  flats?: Record<string, import('./featuresExtra').FlatPattern>;
  /** Extra per-feature facts (frozen, repaired, measurements). */
  info?: Record<string, import('./featuresExtra').FeatureInfo>;
}
