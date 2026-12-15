// Data types for constraints, shape keys, drivers, multires, curves and grease pencil (Studio).
import type { Poly, V3 } from './mesh/poly';

export type Axis = '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';

export type ConstraintType =
  | 'ik' | 'copyRotation' | 'copyLocation' | 'copyTransforms' | 'trackTo' | 'dampedTrack' | 'limitRotation' | 'limitLocation'
  | 'childOf' | 'followPath';

/**
 * One constraint (object or bone). Fields not used by a type are ignored. Angles are radians,
 * targets are object ids (bones: '' / missing object = the same armature) plus an optional bone id.
 */
export interface Constraint {
  id: string;
  type: ConstraintType;
  name: string;
  enabled: boolean;
  /** 0…1 blend between the unconstrained and the constrained result. */
  influence: number;
  target?: string;
  subtarget?: string;
  // IK
  pole?: string;
  poleSub?: string;
  poleAngle?: number;
  /** Bones in the chain (0 = up to the root). */
  chain?: number;
  iterations?: number;
  solver?: 'ccd' | 'fabrik';
  /** Reach with the tail (true) or the head of the bone. */
  useTail?: boolean;
  // copy / limit
  axes?: [boolean, boolean, boolean];
  /** Copy Location: add to the owner's location instead of replacing it. */
  offset?: boolean;
  useMin?: [boolean, boolean, boolean];
  useMax?: [boolean, boolean, boolean];
  min?: V3;
  max?: V3;
  // tracking
  trackAxis?: Axis;
  upAxis?: Axis;
  // Child Of: inverse of the parent matrix captured by "Set inverse" (column-major 4×4)
  inverse?: number[];
  // Follow Path
  offsetFactor?: number;
  followCurve?: boolean;
  forwardAxis?: Axis;
  /** Move along the path over `duration` frames from the start of the timeline. */
  animate?: boolean;
  duration?: number;
}

export interface ShapeKey {
  id: string;
  name: string;
  /** Absolute vertex positions of this key (same count as the mesh). */
  data: Float32Array;
  value: number;
  min: number;
  max: number;
  /** Key the deltas are measured from ('' = Basis). */
  relativeTo: string;
  mute: boolean;
  /** Optional vertex group that scales the key per vertex. */
  vertexGroup?: string;
}

export interface ShapeKeyData {
  basisName: string;
  keys: ShapeKey[];
  /** Active key: 0 = Basis, i = keys[i - 1]. */
  active: number;
  /** Show only the active key at full strength (Blender's pin). */
  pin?: boolean;
  /** Set while the object is in Edit / Sculpt mode: the mesh holds the edited key. */
  editing?: { key: number; basis: Float32Array; before: Float32Array };
}

export interface DriverVar {
  name: string;
  object: string;
  /** Bone of an armature (pose channels) — empty for object channels. */
  bone?: string;
  prop: 'loc' | 'rot' | 'scale' | 'channel';
  axis: 0 | 1 | 2;
  /** Any animation channel of the object, e.g. "key.<id>" (prop = channel). */
  channel?: string;
}

export interface Driver {
  id: string;
  /** Driven channel of the owner ("key.<id>", "position.2", "pose.<bone>.rot.0" …). */
  channel: string;
  expression: string;
  vars: DriverVar[];
  enabled: boolean;
}

export interface MultiresData {
  /** Number of subdivision levels stored. */
  levels: number;
  /** Displacement per level (1…levels) in tangent space (tangent, bitangent, normal) per vertex. */
  disp: Float32Array[];
  /** Base topology the levels belong to (vertex / face count). */
  baseVerts: number;
  baseFaces: number;
  /** While sculpting at a level: the base mesh (the object's mesh then holds the level). */
  sculpting?: { level: number; base: Poly };
}

export interface CurveData {
  points: V3[];
  closed: boolean;
  /** Smooth (Catmull-Rom) through the points, or straight segments. */
  smooth: boolean;
}

export interface GPStroke {
  /** xyz per point, object space. */
  points: number[];
  /** Pen pressure per point (0…1). */
  pressure: number[];
  color: string;
  /** Line width in mm. */
  thickness: number;
  fill: string | null;
  cyclic: boolean;
}
export interface GPFrame {
  frame: number;
  strokes: GPStroke[];
}
export interface GPLayer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number;
  frames: GPFrame[];
}
export interface GPencilData {
  layers: GPLayer[];
  active: string;
  onion: { on: boolean; before: number; after: number; opacity: number };
}
