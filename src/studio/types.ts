import type { Poly, V3 } from './mesh/poly';
import type { Modifier } from './mesh/modifiers';
import type { Constraint, CurveData, Driver, GPencilData, MultiresData, ShapeKeyData } from './rigTypes';
import type { PhysicsSettings, PhysicsWorld } from './physics/types';
import type { GeoTree } from './geonodes/types';
import type { CompositorData } from './compositor/types';
import type { Action, BoneCollection, BoneExtra, Collection, FModifier, GPModifier, IesProfile, LatticeData, LibraryRef, LodData, Marker, MetaData, NlaData, PoseLibEntry, RefImageData, RenderExtras, SurfaceData, TextData, UserFont } from './ext/types';
import type { SequencerData } from './sequencer/types';

export type StudioMode = 'object' | 'edit' | 'sculpt' | 'texture' | 'weight' | 'pose' | 'draw';
export type Shading = 'wire' | 'solid' | 'material' | 'rendered';

export interface StudioMaterial {
  id: string;
  name: string;
  color: string;
  metalness: number;
  roughness: number;
  emissive: string;
  emissiveStrength: number;
  /** 0 = opaque surface, 1 = glass-like. */
  transmission: number;
  ior: number;
  opacity: number;
  clearcoat: number;
  /** Base colour image (texture id). */
  map?: string;
  /** Tangent-space normal map (texture id). */
  normalMap?: string;
  /** Shader node graph; when set it drives the material (baked to textures). */
  nodes?: NodeGraph;
}

/** An image used by materials and texture painting (stored as a PNG data URL). */
export interface StudioTexture {
  id: string;
  name: string;
  w: number;
  h: number;
  data: string;
}

// ---------------------------------------------------------------- shader nodes

export type NodeType =
  | 'output' | 'value' | 'rgb' | 'texcoord' | 'mapping' | 'image' | 'checker' | 'noise' | 'voronoi' | 'gradient' | 'wave' | 'brick'
  | 'mix' | 'math' | 'ramp' | 'invert' | 'hsv' | 'separate' | 'combine' | 'bright';
export type SocketValue = number | string | [number, number, number];
export interface ShaderNode {
  id: string;
  type: NodeType;
  x: number;
  y: number;
  /** Unconnected input values and node options (blend mode, operation, ramp stops...). */
  values: Record<string, SocketValue | Array<{ pos: number; color: string }>>;
}
export interface NodeLink {
  from: string;
  out: string;
  to: string;
  in: string;
}
export interface NodeGraph {
  nodes: ShaderNode[];
  links: NodeLink[];
  /** Bake resolution. */
  size: number;
}

// ---------------------------------------------------------------- rigging

export interface Bone extends BoneExtra {
  id: string;
  name: string;
  parent?: string;
  /** Rest pose, armature space. */
  head: V3;
  tail: V3;
  /** Roll about the bone axis (radians). */
  roll: number;
  /** Deforms meshes (off for control bones). */
  deform: boolean;
  /** Bone constraints (IK, Copy Rotation …), evaluated in pose and animation. */
  constraints?: Constraint[];
}
export interface BonePose {
  /** Euler XYZ (radians) in the bone's rest frame. */
  rot: V3;
  loc: V3;
  scale: V3;
}
export interface ArmatureData {
  bones: Bone[];
  pose: Record<string, BonePose>;
  /** Draw bones on top of meshes. */
  inFront: boolean;
  /** Bone collections (layers) and display. */
  collections?: BoneCollection[];
  display?: 'octahedral' | 'stick' | 'bbone' | 'envelope';
}

export type ObjectKind = 'mesh' | 'light' | 'camera' | 'empty' | 'armature' | 'gpencil' | 'curve' | 'text' | 'meta' | 'lattice' | 'image' | 'surface';

export interface LightSettings {
  type: 'point' | 'sun' | 'spot' | 'area';
  color: string;
  /** Watts for point / spot / area, strength for sun. */
  power: number;
  /** Soft shadow size (point / spot radius, mm). */
  radius: number;
  /** Spot cone angle (degrees) and edge softness 0…1. */
  spotSize: number;
  spotBlend: number;
  /** Area light size (mm). */
  width: number;
  height: number;
  castShadow: boolean;
  /** IES profile (doc.iesProfiles id) shaping a spot / point light. */
  ies?: string;
}

export interface CameraSettings {
  /** Focal length (mm, 36 mm sensor). */
  lens: number;
  clipStart: number;
  clipEnd: number;
  dof: boolean;
  focusDistance: number;
  fStop: number;
  /** Keeps pointing at this object (Track To). */
  target?: string;
}

export interface Keyframe {
  frame: number;
  value: number;
  interp: 'bezier' | 'linear' | 'constant' | 'sine' | 'quad' | 'cubic' | 'quart' | 'quint' | 'expo' | 'circ' | 'back' | 'bounce' | 'elastic';
  /** Easing of the dynamic interpolations (Graph editor). */
  easing?: 'auto' | 'in' | 'out' | 'inout';
  /** Bézier handles as absolute (frame, value) points; type 'auto' recomputes them. */
  hl?: [number, number];
  hr?: [number, number];
  handle?: 'auto' | 'autoClamped' | 'vector' | 'aligned' | 'free';
  /** Selected in the Graph editor / dope sheet. */
  sel?: boolean;
}

export interface StudioObject {
  id: string;
  name: string;
  /** Mesh objects (default), lights, cameras and empties. */
  kind?: ObjectKind;
  light?: LightSettings;
  camera?: CameraSettings;
  armature?: ArmatureData;
  /** Vertex groups (one weight per mesh vertex), e.g. bone weights for skinning. */
  groups?: Record<string, Float32Array>;
  /** Animation curves by channel ("position.0", "rotation.2", "light.power" …). */
  anim?: Record<string, Keyframe[]>;
  /** Parent object (child transforms are relative to it). */
  parent?: string;
  mesh: Poly;
  position: V3;
  /** Euler XYZ, radians. */
  rotation: V3;
  scale: V3;
  visible: boolean;
  modifiers: Modifier[];
  /** Smooth shading; with autoSmooth > 0 only edges flatter than that angle are smoothed. */
  smooth: boolean;
  autoSmooth: number;
  /** Material per slot (faces use mesh.fm as the slot index). */
  materials: string[];
  /** Hidden from renders (kept in the viewport as a helper). */
  renderHide?: boolean;
  /** Draw as wireframe / bounds (e.g. Boolean cutters). */
  display?: 'solid' | 'wire' | 'bounds';
  /** Object constraints, shape keys, drivers, multires levels, curve and grease pencil data (rigTypes.ts). */
  constraints?: Constraint[];
  shapeKeys?: ShapeKeyData;
  drivers?: Driver[];
  multires?: MultiresData;
  curve?: CurveData;
  gpencil?: GPencilData;
  /** Rigid body, constraint, cloth, soft body, collision, force field, particles, fluid (Physics tab). */
  physics?: PhysicsSettings;
  // ---- extensions (ext/types.ts)
  /** Collections this object belongs to. */
  collections?: string[];
  /** Custom properties (FK/IK switches, driver inputs …), animatable as "prop.<name>". */
  props?: Record<string, number>;
  /** NLA tracks of actions. */
  nla?: NlaData;
  /** F-curve modifiers per channel of `anim`. */
  fmods?: Record<string, FModifier[]>;
  /** Sculpt face sets (one id per face). */
  faceSets?: Int32Array;
  text?: TextData;
  meta?: MetaData;
  lattice?: LatticeData;
  image?: RefImageData;
  surface?: SurfaceData;
  lod?: LodData;
  /** Empty that instances a collection. */
  instanceCollection?: string;
  /** Linked duplicates share mesh data with every object of the same link id. */
  linkId?: string;
  /** Appended / linked from another scene file. */
  library?: LibraryRef;
  gpModifiers?: GPModifier[];
  /** Object index pass value (render passes / ID mask). */
  passIndex?: number;
}

export interface WorldSettings {
  mode: 'sky' | 'color' | 'studio' | 'hdri';
  top: string;
  horizon: string;
  bottom: string;
  strength: number;
  /** Turn the environment around the vertical axis (degrees). */
  rotation: number;
  /** Show the world behind the scene (off = transparent or the colour only for lighting). */
  showBackground: boolean;
}

export interface RenderSettings {
  engine: 'path' | 'raster';
  width: number;
  height: number;
  /** Resolution percentage. */
  scale: number;
  samples: number;
  bounces: number;
  transparent: boolean;
  exposure: number;
  tone: 'agx' | 'aces' | 'neutral' | 'none';
  /** Path traced: smooth the grain in each finished frame. */
  denoise: boolean;
}

export interface Timeline {
  start: number;
  end: number;
  fps: number;
  frame: number;
}

export interface StudioDoc {
  id: string;
  name: string;
  objects: StudioObject[];
  materials: StudioMaterial[];
  /** 3D cursor (where new objects appear). */
  cursor: V3;
  world?: WorldSettings;
  render?: RenderSettings;
  /** Camera used for renders (object id). */
  activeCamera?: string;
  textures?: StudioTexture[];
  /** Geometry node trees (Geometry Nodes modifiers and node groups). */
  geoTrees?: GeoTree[];
  timeline?: Timeline;
  /** Scene physics: gravity, substeps, solver iterations. */
  physicsWorld?: PhysicsWorld;
  /** Compositor node tree (applied to renders when enabled). */
  compositor?: CompositorData;
  /** Video Sequence Editor timeline and media. */
  sequencer?: SequencerData;
  // ---- extensions (ext/types.ts)
  actions?: Action[];
  markers?: Marker[];
  collections?: Collection[];
  poseLib?: PoseLibEntry[];
  renderExt?: RenderExtras;
  fonts?: UserFont[];
  iesProfiles?: IesProfile[];
}

export type BrushType = 'draw' | 'clay' | 'inflate' | 'smooth' | 'flatten' | 'fill' | 'scrape' | 'pinch' | 'grab' | 'crease' | 'layer' | 'blob' | 'mask'
  | 'clayStrips' | 'drawSharp' | 'multiplane' | 'snakeHook' | 'elastic' | 'pose' | 'boundary' | 'cloth' | 'thumb' | 'rotate' | 'nudge' | 'slideRelax' | 'faceSet' | 'maskSmooth';

export interface BrushSettings {
  type: BrushType;
  /** Screen radius in pixels. */
  radius: number;
  strength: number;
  /** Subtract instead of add (Ctrl while stroking flips it too). */
  invert: boolean;
  symmetry: { x: boolean; y: boolean; z: boolean };
  /** Spacing between dabs, fraction of the radius. */
  spacing: number;
  /** Falloff shape. */
  falloff: 'smooth' | 'sphere' | 'sharp' | 'linear' | 'constant';
  /** Layer brush height (mm). */
  layerHeight: number;
  /** Use the surface under the brush as it was at the start of the stroke (front faces only). */
  frontOnly: boolean;
  /** Radial symmetry: copies around Z (1 = off). */
  radial?: number;
  /** Dynamic topology: refine / collapse edges under the brush to `detail` px. */
  dyntopo?: { on: boolean; detail: number; mode: 'subdivide' | 'collapse' | 'both' };
  /** Pose / boundary / cloth brush settings. */
  poseOffset?: number;
  clothMass?: number;
}

export interface TexBrush {
  tool: 'draw' | 'soften' | 'smear' | 'erase' | 'fill' | 'clone';
  color: string;
  /** Screen radius (px). */
  radius: number;
  strength: number;
  hardness: number;
  blend: 'mix' | 'add' | 'multiply' | 'subtract' | 'lighten' | 'darken' | 'overlay';
  symmetryX: boolean;
}
export interface WeightBrush {
  tool: 'add' | 'subtract' | 'draw' | 'blur';
  weight: number;
  radius: number;
  strength: number;
  symmetryX: boolean;
  /** Keep every vertex's weights summing to 1. */
  normalize: boolean;
}
