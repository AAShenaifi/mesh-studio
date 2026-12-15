// Data types of the Blender-style extensions (animation layers, rig extras, new object types, render
// extras). Everything here is optional on the document / objects and saved with the scene.
import type { V3 } from '../mesh/poly';
import type { Keyframe } from '../types';

// ---------------------------------------------------------------- animation

/** F-curve modifiers (Graph editor): applied after the keys are evaluated. */
export interface FModifier {
  id: string;
  type: 'cycles' | 'noise' | 'generator' | 'limits' | 'stepped';
  mute?: boolean;
  /** Cycles: before / after modes. */
  before?: 'none' | 'repeat' | 'offset' | 'mirror';
  after?: 'none' | 'repeat' | 'offset' | 'mirror';
  /** Noise: scale (frames), strength, phase, offset, depth (octaves). */
  scale?: number;
  strength?: number;
  phase?: number;
  offset?: number;
  depth?: number;
  /** Generator: polynomial coefficients c0 + c1·x + … (additive or replace). */
  coefficients?: number[];
  additive?: boolean;
  /** Limits. */
  min?: number;
  max?: number;
  useMin?: boolean;
  useMax?: boolean;
  /** Stepped: step size (frames) and offset. */
  step?: number;
  /** Frame range restriction. */
  start?: number;
  end?: number;
  useRange?: boolean;
}

/** An action: a reusable set of channels (like a Blender Action datablock). */
export interface Action {
  id: string;
  name: string;
  channels: Record<string, Keyframe[]>;
  /** F-curve modifiers per channel. */
  fmods?: Record<string, FModifier[]>;
}

export interface NlaStrip {
  id: string;
  action: string;
  name: string;
  /** Placement on the timeline. */
  start: number;
  /** Action frame range used (defaults to the action's keys). */
  actStart: number;
  actEnd: number;
  repeat: number;
  scale: number;
  blend: 'replace' | 'add' | 'subtract' | 'multiply' | 'combine';
  influence: number;
  /** Fade in / out (frames). */
  blendIn: number;
  blendOut: number;
  extrapolation: 'hold' | 'holdForward' | 'nothing';
  mute: boolean;
  reversed?: boolean;
}

export interface NlaTrack {
  id: string;
  name: string;
  strips: NlaStrip[];
  mute: boolean;
  solo?: boolean;
}

export interface NlaData {
  tracks: NlaTrack[];
  /** Strip being edited in tweak mode: its action's keys are shown on the object (anim). */
  tweak?: { track: string; strip: string };
  /** Influence of the object's own keys over the NLA result (1 = active action replaces). */
  actionInfluence?: number;
  actionBlend?: NlaStrip['blend'];
  /** Resting value of every channel the strips animate. */
  base?: Record<string, number>;
}

export interface Marker {
  id: string;
  frame: number;
  name: string;
  /** Camera bound to this marker (renders switch camera here). */
  camera?: string;
  selected?: boolean;
}

export interface PoseLibEntry {
  id: string;
  name: string;
  /** Armature (object id) the pose was stored from. */
  armature: string;
  pose: Record<string, { rot: V3; loc: V3; scale: V3 }>;
  /** Small preview (data URL), optional. */
  thumb?: string;
}

// ---------------------------------------------------------------- rigging

export interface BoneCollection {
  id: string;
  name: string;
  visible: boolean;
  color?: string;
}

/** Extra per-bone settings (stored on the bone). */
export interface BoneExtra {
  /** Bendy bone segments (1 = straight). */
  bbone?: { segments: number; easeIn: number; easeOut: number };
  /** Custom display shape. */
  shape?: 'circle' | 'square' | 'sphere' | 'cube' | 'arrow' | 'gear' | 'diamond' | 'line';
  shapeScale?: number;
  shapeColor?: string;
  collections?: string[];
  /** Envelope distance and radii (mm). */
  envelope?: { distance: number; head: number; tail: number };
  /** Lock rotation / location in pose mode. */
  lockRot?: [boolean, boolean, boolean];
  lockLoc?: [boolean, boolean, boolean];
  /** Hidden in the viewport. */
  hide?: boolean;
}

// ---------------------------------------------------------------- object types

export interface TextData {
  body: string;
  /** Built-in font name or a user font id (doc.fonts). */
  font: string;
  size: number;
  extrude: number;
  bevel: number;
  bevelSegments: number;
  align: 'left' | 'center' | 'right';
  lineSpacing: number;
  letterSpacing: number;
  /** Curve resolution of glyph outlines. */
  resolution: number;
}

export interface MetaElement {
  id: string;
  type: 'ball' | 'capsule' | 'cube' | 'ellipsoid';
  co: V3;
  radius: number;
  stiffness: number;
  /** Half sizes for capsule / cube / ellipsoid. */
  size?: V3;
  negative?: boolean;
}
export interface MetaData {
  elements: MetaElement[];
  /** Voxel size (mm) of the polygonised surface. */
  resolution: number;
  threshold: number;
  /** Melts together with the other metaballs of the scene (off = stays alone). */
  merge?: boolean;
}

export interface LatticeData {
  /** Points per axis. The points themselves are the object's mesh vertices. */
  u: number;
  v: number;
  w: number;
  /** Rest box: lowest and highest corner (6 numbers, object space). */
  points: number[];
  interp: 'linear' | 'bspline';
}

export interface RefImageData {
  /** Image (data URL). */
  src: string;
  width: number;
  height: number;
  opacity: number;
  /** Shown in front of objects / only in orthographic views. */
  front: boolean;
  /** Also used as an empty-image in renders. */
  render: boolean;
}

export interface SurfaceData {
  /** Control grid (nu × nv points, xyz each) and orders. */
  nu: number;
  nv: number;
  points: number[];
  weights?: number[];
  orderU: number;
  orderV: number;
  resolution: number;
  cyclicU: boolean;
  cyclicV: boolean;
}

export interface LodData {
  /** Object shown from each distance (mm) on; ratio decimates the object itself. */
  levels: Array<{ distance: number; object?: string; ratio?: number }>;
}

export interface Collection {
  id: string;
  name: string;
  hidden?: boolean;
  renderHidden?: boolean;
  color?: string;
  /** Instance offset. */
  offset?: V3;
}

/** Grease pencil modifiers. */
export interface GPModifier {
  id: string;
  type: 'smooth' | 'noise' | 'thickness' | 'tint' | 'simplify' | 'subdivide' | 'offset' | 'opacity';
  show: boolean;
  factor: number;
  seed?: number;
  color?: string;
  repeat?: number;
  offset?: V3;
}

/** Library link: objects appended / linked from another .mstudio file (override-lite). */
export interface LibraryRef {
  file: string;
  name: string;
  /** Overridden: local edits allowed; otherwise the object is read-only. */
  override: boolean;
}

// ---------------------------------------------------------------- render

export interface RenderExtras {
  motionBlur: boolean;
  /** Shutter in frames (0.5 = half a frame). */
  shutter: number;
  mbSamples: number;
  /** Freestyle-like outlines. */
  freestyle: boolean;
  lineWidth: number;
  lineColor: string;
  /** Edge detection: silhouettes / creases (depth, normal angle °). */
  creaseAngle: number;
  /** Switch cameras at markers. */
  markerCameras: boolean;
  /** Extra passes kept in the render result. */
  passes: { ao: boolean; normal: boolean; depth: boolean; objectIndex: boolean };
}

export interface UserFont {
  id: string;
  name: string;
  /** Font file (base64). */
  data: string;
}

export interface IesProfile {
  id: string;
  name: string;
  /** Candela by vertical angle 0…180° (samples evenly spaced). */
  candela: number[];
}
