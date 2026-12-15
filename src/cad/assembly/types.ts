import type { CadDoc, Vec3 } from '../types';

/** A part kept in the assembly: a frozen copy of a CAD document. */
export interface AsmPart {
  id: string;
  name: string;
  doc: CadDoc;
  /** True when inserted from Part Studio so it can be synced live. */
  linkedToStudio?: boolean;
}
export type Quat = [number, number, number, number];

export interface AsmInstance {
  id: string;
  partId: string;
  name: string;
  /** Base pose (used as the start for mates). */
  pos: Vec3;
  q: Quat;
  /** Grounded: never moved by mates. */
  fixed: boolean;
  hidden?: boolean;
  /** Excluded from mate solving, BOM, mass/CoM, clash checks, and rendering. */
  suppressed?: boolean;
}

/** A mate connector: a flat face (origin + normal) or a cylinder (point on axis + axis), in part coordinates. */
export interface Connector {
  inst: string;
  kind: 'plane' | 'axis';
  origin: Vec3;
  dir: Vec3;
}
export type MateType =
  | 'fastened'
  | 'revolute'
  | 'slider'
  | 'cylindrical'
  | 'planar'
  | 'parallel'
  | 'coincident'
  | 'concentric'
  | 'perpendicular'
  | 'distance'
  | 'angle'
  | 'ball';

export interface Mate {
  id: string;
  name: string;
  type: MateType;
  /** a stays; b is moved to meet a. */
  a: Connector;
  b: Connector;
  /** Distance along the connector normal (mm): slider travel, planar / fastened gap. */
  offset: number;
  /** Rotation about the axis (degrees): revolute / cylindrical. */
  angle: number;
  flip: boolean;
  suppressed?: boolean;
  /** Limits (Onshape mate limits): angle in degrees (revolute / cylindrical), offset in mm (slider / cylindrical). */
  limits?: MateLimits;
}

export interface MateLimits {
  angleMin?: number;
  angleMax?: number;
  offsetMin?: number;
  offsetMax?: number;
}

/** Mate relations (Onshape): the driven mate's value follows the driver's. */
export type RelationType = 'gear' | 'rack' | 'screw' | 'linear';
export interface MateRelation {
  id: string;
  name: string;
  type: RelationType;
  /** Driver mate (its angle / offset is the input). */
  driver: string;
  /** Driven mate (its value is overwritten). */
  driven: string;
  /**
   * gear: driven angle = -ratio × driver angle (ratio = driver teeth / driven teeth).
   * rack: driven offset = driver angle (rad) × ratio (pitch radius, mm).
   * screw: driven offset = driver angle / 360 × ratio (lead, mm per turn).
   * linear: driven offset = ratio × driver offset.
   */
  ratio: number;
  reverse: boolean;
}

export type MateField = 'angle' | 'offset';
export interface MotionKey {
  t: number;
  v: number;
}
export interface MotionTrack {
  id: string;
  mate: string;
  field: MateField;
  keys: MotionKey[];
}
/** Motion study: mate values keyed over time. */
export interface MotionStudy {
  duration: number;
  fps: number;
  loop: boolean;
  /** linear or smooth (ease in / out) between keys. */
  ease: 'linear' | 'smooth';
  tracks: MotionTrack[];
}

/** One exploded-view step: the listed instances move by dir × dist (steps add up). */
export interface ExplodeStep {
  id: string;
  name: string;
  insts: string[];
  dir: Vec3;
  dist: number;
}

export interface Assembly {
  parts: AsmPart[];
  instances: AsmInstance[];
  mates: Mate[];
  relations?: MateRelation[];
  motion?: MotionStudy;
  explodeSteps?: ExplodeStep[];
}

export type Vec3Like = [number, number, number];

export type DofStatus = 'fixed' | 'full' | 'under' | 'over';
export interface InstanceDof {
  status: DofStatus;
  /** Remaining degrees of freedom (0..6). */
  dof: number;
}

export interface Pose {
  pos: Vec3;
  q: Quat;
}
export interface SolveResult {
  poses: Record<string, Pose>;
  /** Mate id → message (not solvable, conflict, ...). */
  issues: Record<string, string>;
  /** Instance ids that no mate (or ground) fixes: they sit at their base pose. */
  loose: string[];
  /** Instance id → the mate that placed it (and whether its sides were swapped). */
  placedBy: Record<string, { mate: string; swapped: boolean }>;
  /** Effective mate values after relations and limits. */
  values: Record<string, { angle: number; offset: number }>;
  /** Mate ids whose value was clamped to a limit. */
  atLimit: string[];
  /** Per-instance DOF status and remaining degrees of freedom. */
  dof: Record<string, InstanceDof>;
}
