// Physics settings stored on Studio objects (Blender's Physics properties tab): rigid bodies and
// constraints, cloth, soft body, collision, force fields, particle systems (emitter / hair), a liquid
// domain, smoke / fire, ragdolls and vehicles. Settings are plain JSON (saved with the scene);
// simulation results live in caches (cache.ts).
import type { V3 } from '../mesh/poly';

export type RigidShape = 'box' | 'sphere' | 'capsule' | 'cylinder' | 'cone' | 'convex' | 'mesh' | 'compound';

/** One impulse given to a rigid body at a frame (kg·mm/s, world space; optional point and torque). */
export interface RigidImpulse {
  frame: number;
  impulse: V3;
  /** Local point (object space) where it acts; omitted = centre of mass. */
  point?: V3;
  /** Angular impulse (kg·mm²/s). */
  torque?: V3;
}

export interface RigidBodySettings {
  type: 'active' | 'passive';
  shape: RigidShape;
  /** kg (active bodies). */
  mass: number;
  friction: number;
  /** Restitution 0…1. */
  bounciness: number;
  linearDamping: number;
  angularDamping: number;
  /** Passive: follows its keyframed animation (kinematic). Active: animated until it is released. */
  animated: boolean;
  /** Collision margin (mm) added around the shape. */
  margin: number;
  enabled: boolean;
  /** Compound shape: these objects are welded to this body (their shapes become extra colliders). */
  compoundChildren?: string[];
  /** Deactivation (sleep) when slower than the thresholds; start asleep until something hits it. */
  deactivation?: boolean;
  startDeactivated?: boolean;
  /** mm/s and rad/s. */
  linearSleep?: number;
  angularSleep?: number;
  /** Collision collections (bit mask, 16 layers): bodies collide when they share a layer. */
  collisionGroups?: number;
  /** Starting velocity (mm/s) and spin (rad/s). */
  initialVelocity?: V3;
  initialSpin?: V3;
  /** Impulses / kicks applied at given frames. */
  impulses?: RigidImpulse[];
}

export type ConstraintType = 'fixed' | 'hinge' | 'slider' | 'point' | 'spring' | 'piston' | 'generic' | 'genericSpring' | 'motor';

/** Per-axis setting of a Generic / Generic Spring constraint (LinX, LinY, LinZ, AngX, AngY, AngZ). */
export interface ConstraintAxis {
  mode: 'free' | 'locked' | 'limited';
  /** Limits (mm or degrees). */
  lo: number;
  hi: number;
  /** Generic spring: stiffness (N/mm or N·mm/rad) and damping. 0 = no spring. */
  stiffness: number;
  damping: number;
}

export interface RigidConstraintSettings {
  type: ConstraintType;
  object1: string;
  object2: string;
  /** Hinge: angle limits (degrees); slider / piston: distance limits (mm). */
  limit: boolean;
  lower: number;
  upper: number;
  /** Piston: rotation limits about its axis (degrees). */
  angLower?: number;
  angUpper?: number;
  /** Spring: stiffness (N/m) and damping. */
  stiffness: number;
  damping: number;
  /** Motor (hinge: target angular velocity °/s; slider: mm/s). 0 = off. */
  motor: number;
  /** Motor constraint: linear (mm/s) and angular (°/s) target velocity and the most force it may use. */
  motorLinear?: number;
  motorAngular?: number;
  motorMaxForce?: number;
  /** Generic / Generic spring axes. */
  axes?: ConstraintAxis[];
  /** Breaks when the impulse it carries in one step exceeds the threshold (N·s). */
  breakable?: boolean;
  breakThreshold?: number;
  /** The two bodies do not collide with each other. */
  disableCollisions?: boolean;
  enabled: boolean;
}

export type ClothPreset = 'cotton' | 'silk' | 'leather' | 'rubber' | 'denim' | 'custom';

export interface ClothSettings {
  /** Vertex mass (g). */
  mass: number;
  /** Stretch stiffness 0…1 (XPBD compliance derived from it). */
  stretch: number;
  shear: number;
  bend: number;
  /** Air damping (velocity loss per second, 0…1). */
  airDamping: number;
  /** Vertex group holding the pinned vertices (weight > 0.5). */
  pinGroup: string;
  /** Distance kept from collision objects (mm). */
  thickness: number;
  selfCollision: boolean;
  selfDistance: number;
  /** Constraint iterations per substep. */
  quality: number;
  /** Shrink (−) or grow (+) the rest lengths. */
  shrink: number;
  /** Internal pressure (closed meshes: balloons, cushions). */
  pressure: number;
  preset?: ClothPreset;
  /** Spring damping (internal velocity damping along constraints, 0…1). */
  damping?: number;
  /** Friction against collision objects 0…1. */
  friction?: number;
  /** Vertex group scaling the stretch / bend stiffness per vertex. */
  stiffnessGroup?: string;
  /** Vertex group scaling the shrink amount per vertex. */
  shrinkGroup?: string;
  /** Sewing: loose edges (no faces) pull their vertices together with this force (0 = off). */
  sewing?: number;
  /** Tearing: edges break when stretched past this factor of their rest length. */
  tearing?: boolean;
  tearFactor?: number;
  /** Pins follow the armature-deformed mesh (Armature modifier before Cloth). */
  followArmature?: boolean;
  /** Collision collections this cloth collides with (bit mask). */
  collideMask?: number;
}

export interface SoftBodySettings {
  mass: number;
  /** Edge springs 0…1. */
  stiffness: number;
  /** Keeps the enclosed volume 0…1. */
  volume: number;
  /** Pulls back to the rest shape (shape matching) 0…1. */
  shape: number;
  damping: number;
  /** Vertex group of goal (pinned) vertices. */
  goalGroup: string;
  friction: number;
  thickness: number;
  quality: number;
  /** Goal: 1 = vertices in the goal group are pinned; below 1 they are pulled toward the animated shape. */
  goalStrength?: number;
  /** Goal damping 0…1. */
  goalDamping?: number;
  collideMask?: number;
}

export interface CollisionSettings {
  /** How cloth / soft bodies / particles see this object. */
  shape: 'mesh' | 'sphere' | 'plane';
  /** Outer thickness (mm). */
  thickness: number;
  /** Particles: bounce 0…1 and friction 0…1. */
  bounce: number;
  friction: number;
  /** Particles die on hit. */
  kill: boolean;
  /** Collision collections (bit mask): cloth / particles / fluids see it when their mask overlaps. */
  groups?: number;
  /** Acts as an obstacle for smoke / fire and liquids too. */
  obstacle?: boolean;
}

export type FieldType = 'wind' | 'vortex' | 'turbulence' | 'force' | 'drag' | 'magnetic' | 'charge' | 'harmonic' | 'texture' | 'guide' | 'boid';
export type FieldShape = 'point' | 'plane' | 'line' | 'surface';

export interface ForceFieldSettings {
  type: FieldType;
  /** m/s² for wind / force / vortex, noise amplitude for turbulence; force: + repels, − attracts. */
  strength: number;
  /** Turbulence noise size (mm) and flow (time scale). */
  size: number;
  flow: number;
  falloff: 'none' | 'sphere' | 'tube' | 'cone';
  /** Falloff power and max distance (0 = no limit). */
  power: number;
  maxDistance: number;
  seed: number;
  affectParticles: boolean;
  affectCloth: boolean;
  affectSoft: boolean;
  affectRigid: boolean;
  affectFluid: boolean;
  affectSmoke?: boolean;
  /** Where the distance is measured from: the origin, its XY plane, its Z line or a mesh surface. */
  shape?: FieldShape;
  /** No effect closer than this (mm). */
  minDistance?: number;
  /** Cone falloff half angle (degrees). */
  coneAngle?: number;
  /** Harmonic: damping; magnetic / charge use the particle charge. */
  damping?: number;
  /** Texture field: a procedural pattern or a scene image; RGB → XYZ force or the intensity gradient. */
  texture?: 'noise' | 'checker' | 'wave' | 'image';
  textureId?: string;
  textureMode?: 'rgb' | 'gradient';
  /** Curve guide: the curve object particles follow, and the pull back onto it. */
  guideCurve?: string;
  guideFree?: number;
}

export type ParticleRender = 'point' | 'halo' | 'object' | 'collection' | 'path' | 'trail' | 'none';

export interface BoidSettings {
  separation: number;
  alignment: number;
  cohesion: number;
  /** Seek goal fields (boid field with + strength) / flee predators (− strength). */
  goal: number;
  /** Steer away from collision objects ahead (look-ahead in mm). */
  avoid: number;
  /** Neighbourhood radius (mm). */
  radius: number;
  /** mm/s and mm/s². */
  maxSpeed: number;
  maxAccel: number;
  /** Fly (3D) or stay at the emitter's height (2D flocking). */
  flight: boolean;
}

export interface ParticleSettings {
  id: string;
  name: string;
  type: 'emitter' | 'hair';
  /** Total particles (emitter) / parent strands (hair). */
  count: number;
  seed: number;
  emitFrom: 'faces' | 'verts' | 'volume';
  frameStart: number;
  frameEnd: number;
  /** Lifetime in frames. */
  lifetime: number;
  lifetimeRandom: number;
  /** Initial speed along the normal (mm/s), object velocity factor, random speed (mm/s). */
  normalVelocity: number;
  objectVelocity: number;
  randomVelocity: number;
  /** Starting velocity (mm/s, world). */
  velocity: V3;
  gravity: number;
  drag: number;
  /** Size (mm) and random size 0…1. */
  size: number;
  sizeRandom: number;
  render: ParticleRender;
  instanceObject: string;
  collide: boolean;
  // hair
  hairLength: number;
  segments: number;
  lengthRandom: number;
  /** Children per parent (0 = none). */
  children: number;
  childRadius: number;
  /** 0…1 pull of children to the parent tip. */
  clump: number;
  /** Curl around the parent: radius (mm) and turns along the strand. */
  curlRadius: number;
  curlFrequency: number;
  /** Strands droop under gravity (mm at the tip). */
  hairGravity: number;
  dynamics: boolean;
  stiffness: number;
  hairDamping: number;
  /** Strand thickness when rendered / converted (mm). */
  hairThickness: number;
  // extras (optional so older scenes keep loading)
  /** Velocity along the surface tangent (mm/s) and its direction angle (0…1 turn). */
  tangentVelocity?: number;
  tangentPhase?: number;
  /** Particle mass (g): forces from fields are divided by it. */
  mass?: number;
  /** Electric charge for charge / magnetic fields. */
  charge?: number;
  /** Emission rate multiplier (keyframable: channel "phys.<system id>.emitRate"). */
  emitRate?: number;
  /** Collection instancing: objects picked per particle. */
  instanceObjects?: string[];
  /** Instances face the velocity, the emitter normal or a random direction. */
  rotation?: 'normal' | 'velocity' | 'random';
  /** Trail / path display length (frames). */
  trailLength?: number;
  /** Physics: Newtonian, Boids (flocking) or none (no forces). */
  physics?: 'newtonian' | 'boids' | 'none';
  boids?: BoidSettings;
  /** Collision collections the particles collide with. */
  collideMask?: number;
  // hair extras
  childType?: 'simple' | 'interpolated';
  kink?: 'none' | 'curl' | 'wave' | 'braid';
  kinkAmplitude?: number;
  kinkFrequency?: number;
  roughness?: number;
  roughEnd?: number;
  frizz?: number;
  /** How strands render: round tubes, flat ribbons facing the normal, or fur cards. */
  hairShape?: 'strand' | 'ribbon' | 'card';
  /** Groomed parent strands (local points, count × (segments + 1) × 3); replaces the procedural shape. */
  groom?: Float32Array;
}

export interface FluidSecondary {
  spray: boolean;
  foam: boolean;
  bubbles: boolean;
  /** Spawn threshold (speed in mm/s for spray, trapped-air potential for foam / bubbles). */
  threshold: number;
  /** Lifetime (frames). */
  lifetime: number;
  /** Secondary particles per qualifying liquid particle per frame. */
  rate: number;
}

export interface FluidDomainSettings {
  /** Particles across the largest domain side. */
  resolution: number;
  viscosity: number;
  /** Fraction of the domain filled at the start if no fluid objects exist (from the bottom). */
  fillHeight: number;
  substeps: number;
  /** Show as particles or as a surface (marching cubes). */
  display: 'particles' | 'mesh';
  /** Meshing grid cell (fraction of the particle spacing). */
  meshSmooth: number;
  /** Cohesion that pulls the free surface together (0…1). */
  surfaceTension?: number;
  /** Maximum liquid particles. */
  maxParticles?: number;
  secondary?: FluidSecondary;
}

export interface FluidSettings {
  role: 'domain' | 'fluid' | 'inflow' | 'outflow' | 'effector';
  domain: FluidDomainSettings;
  /** Inflow: particles per frame and velocity. */
  inflowRate: number;
  inflowVelocity: V3;
}

export interface SmokeDomainSettings {
  /** Cells across the largest side. */
  resolution: number;
  /** Buoyancy from density (− sinks) and from heat. */
  buoyancyDensity: number;
  buoyancyHeat: number;
  vorticity: number;
  /** Smoke / heat lost per second (0…1). */
  dissipation: number;
  heatDissipation: number;
  /** Fuel burnt per second, flame smoke produced, ignition temperature. */
  burnRate: number;
  flameSmoke: number;
  ignition: number;
  /** Pressure solver iterations. */
  pressureIterations: number;
  /** Viewport / render density scale. */
  displayDensity: number;
  smokeColor: string;
  flameColor: string;
  /** Domain walls: closed box or open (smoke leaves through the sides / top). */
  openTop: boolean;
}

export interface SmokeFlowSettings {
  type: 'smoke' | 'fire' | 'both';
  source: 'volume' | 'surface';
  /** Emitted density, temperature, fuel per second. */
  density: number;
  temperature: number;
  fuel: number;
  /** Initial velocity (mm/s) and the share of the object's own motion passed on. */
  velocity: V3;
  objectVelocity: number;
  /** Emit only between these frames (0 = whole range). */
  frameStart?: number;
  frameEnd?: number;
}

export interface SmokeSettings {
  role: 'domain' | 'flow' | 'effector';
  domain?: SmokeDomainSettings;
  flow?: SmokeFlowSettings;
}

export interface RagdollSettings {
  enabled: boolean;
  /** Total mass (kg) shared by the bones by volume. */
  mass: number;
  /** Capsule radius as a fraction of the bone length. */
  radius: number;
  /** Joint swing limit (degrees). */
  jointLimit: number;
  /** 0 = animation (kinematic), 1 = full ragdoll; in between the bones are pulled toward the animated pose. */
  blend: number;
  /** Frame where the ragdoll takes over from the animation. */
  startFrame: number;
  friction: number;
}

export interface VehicleSettings {
  enabled: boolean;
  /** Wheel objects (positions taken from them). */
  wheels: string[];
  /** Which wheels steer / drive (indices into wheels). */
  steerWheels: number[];
  driveWheels: number[];
  suspensionRest: number;
  suspensionStiffness: number;
  suspensionDamping: number;
  /** Engine force (N) and steering angle (degrees) — both keyframable via channels phys.vehicle.*. */
  engineForce: number;
  steering: number;
  brake: number;
  wheelRadius: number;
  frictionSlip: number;
}

export interface PhysicsSettings {
  rigid?: RigidBodySettings;
  constraint?: RigidConstraintSettings;
  cloth?: ClothSettings;
  soft?: SoftBodySettings;
  collision?: CollisionSettings;
  field?: ForceFieldSettings;
  particles?: ParticleSettings[];
  fluid?: FluidSettings;
  smoke?: SmokeSettings;
  ragdoll?: RagdollSettings;
  vehicle?: VehicleSettings;
}

export interface PhysicsWorld {
  /** m/s². */
  gravity: V3;
  /** Simulation steps per frame. */
  substeps: number;
  solverIterations: number;
  /** Speed multiplier (time scale). */
  speed: number;
  enabled: boolean;
  /** Bake range (defaults to the timeline). */
  frameStart?: number;
  frameEnd?: number;
  /** Scene units per metre (Mesh Studio works in millimetres: 1000). */
  unitsPerMeter?: number;
  /** Playback: play baked caches only, or simulate live while playing (cache filled as it goes). */
  cacheMode?: 'baked' | 'live';
  /** Cache memory budget (MB): bakes stop when it is reached. */
  cacheLimitMB?: number;
  /** Save baked caches inside the scene file. */
  saveCache?: boolean;
  /** Run bakes in a Web Worker (off = on the main thread). */
  useWorker?: boolean;
}

export const DEFAULT_WORLD_PHYSICS: PhysicsWorld = { gravity: [0, 0, -9.81], substeps: 10, solverIterations: 10, speed: 1, enabled: true, unitsPerMeter: 1000, cacheMode: 'baked', cacheLimitMB: 1024, saveCache: false, useWorker: true };

export const DEFAULT_RIGID: RigidBodySettings = { type: 'active', shape: 'convex', mass: 1, friction: 0.5, bounciness: 0, linearDamping: 0.04, angularDamping: 0.1, animated: false, margin: 0, enabled: true, deactivation: true, startDeactivated: false, linearSleep: 0.4, angularSleep: 0.5, collisionGroups: 1, initialVelocity: [0, 0, 0], initialSpin: [0, 0, 0] };
export const AXES_FREE = (): ConstraintAxis[] => Array.from({ length: 6 }, () => ({ mode: 'free' as const, lo: -10, hi: 10, stiffness: 0, damping: 0 }));
export const DEFAULT_CONSTRAINT: RigidConstraintSettings = { type: 'hinge', object1: '', object2: '', limit: false, lower: -45, upper: 45, angLower: -45, angUpper: 45, stiffness: 50, damping: 0.5, motor: 0, motorLinear: 0, motorAngular: 0, motorMaxForce: 1000, breakable: false, breakThreshold: 10, disableCollisions: true, enabled: true };
export const DEFAULT_CLOTH: ClothSettings = { mass: 0.3, stretch: 1, shear: 0.9, bend: 0.1, airDamping: 0.1, pinGroup: '', thickness: 0.5, selfCollision: false, selfDistance: 0.6, quality: 8, shrink: 0, pressure: 0, preset: 'custom', damping: 0.05, friction: 0.5, stiffnessGroup: '', shrinkGroup: '', sewing: 0, tearing: false, tearFactor: 1.6, followArmature: true, collideMask: 0xffff };
export const DEFAULT_SOFT: SoftBodySettings = { mass: 1, stiffness: 0.6, volume: 0.9, shape: 0.2, damping: 0.05, goalGroup: '', friction: 0.4, thickness: 0.3, quality: 8, goalStrength: 1, goalDamping: 0.1, collideMask: 0xffff };
export const DEFAULT_COLLISION: CollisionSettings = { shape: 'mesh', thickness: 0.5, bounce: 0.3, friction: 0.5, kill: false, groups: 1, obstacle: true };
export const DEFAULT_FIELD: ForceFieldSettings = { type: 'wind', strength: 5, size: 20, flow: 1, falloff: 'none', power: 2, maxDistance: 0, seed: 1, affectParticles: true, affectCloth: true, affectSoft: true, affectRigid: true, affectFluid: true, affectSmoke: true, shape: 'point', minDistance: 0, coneAngle: 30, damping: 0, texture: 'noise', textureId: '', textureMode: 'rgb', guideCurve: '', guideFree: 0.2 };
export const DEFAULT_SECONDARY: FluidSecondary = { spray: false, foam: false, bubbles: false, threshold: 600, lifetime: 20, rate: 1 };
export const DEFAULT_DOMAIN: FluidDomainSettings = { resolution: 18, viscosity: 0.02, fillHeight: 0.35, substeps: 3, display: 'particles', meshSmooth: 0.5, surfaceTension: 0, maxParticles: 60000, secondary: DEFAULT_SECONDARY };
export const DEFAULT_SMOKE_DOMAIN: SmokeDomainSettings = { resolution: 32, buoyancyDensity: -0.2, buoyancyHeat: 1, vorticity: 0.3, dissipation: 0.02, heatDissipation: 0.4, burnRate: 0.75, flameSmoke: 1, ignition: 1.25, pressureIterations: 40, displayDensity: 1, smokeColor: '#b8b8c0', flameColor: '#ff7a1a', openTop: true };
export const DEFAULT_SMOKE_FLOW: SmokeFlowSettings = { type: 'smoke', source: 'volume', density: 1, temperature: 1, fuel: 1, velocity: [0, 0, 0], objectVelocity: 1, frameStart: 0, frameEnd: 0 };
export const DEFAULT_BOIDS: BoidSettings = { separation: 1.5, alignment: 1, cohesion: 1, goal: 1, avoid: 20, radius: 15, maxSpeed: 60, maxAccel: 200, flight: true };
export const DEFAULT_RAGDOLL: RagdollSettings = { enabled: true, mass: 60, radius: 0.18, jointLimit: 50, blend: 1, startFrame: 1, friction: 0.7 };
export const DEFAULT_VEHICLE: VehicleSettings = { enabled: true, wheels: [], steerWheels: [0, 1], driveWheels: [2, 3], suspensionRest: 8, suspensionStiffness: 30, suspensionDamping: 4, engineForce: 0, steering: 0, brake: 0, wheelRadius: 8, frictionSlip: 2 };

/** Blender's cloth presets mapped to this solver (stiffness 0…1, vertex mass g, damping). */
export const CLOTH_PRESETS: Record<Exclude<ClothPreset, 'custom'>, Partial<ClothSettings>> = {
  cotton: { mass: 0.3, stretch: 0.97, shear: 0.9, bend: 0.12, airDamping: 0.1, damping: 0.05, friction: 0.5 },
  silk: { mass: 0.15, stretch: 0.9, shear: 0.6, bend: 0.01, airDamping: 0.25, damping: 0.02, friction: 0.3 },
  leather: { mass: 0.4, stretch: 1, shear: 1, bend: 0.75, airDamping: 0.05, damping: 0.1, friction: 0.7 },
  rubber: { mass: 0.3, stretch: 0.55, shear: 0.5, bend: 0.35, airDamping: 0.05, damping: 0.2, friction: 0.9 },
  denim: { mass: 1, stretch: 1, shear: 0.98, bend: 0.5, airDamping: 0.05, damping: 0.08, friction: 0.6 },
};

export function newParticleSystem(id: string, type: 'emitter' | 'hair' = 'emitter'): ParticleSettings {
  return {
    id, name: type === 'hair' ? 'Hair' : 'Particles', type, count: type === 'hair' ? 200 : 500, seed: 1, emitFrom: 'faces',
    frameStart: 1, frameEnd: 100, lifetime: 50, lifetimeRandom: 0,
    normalVelocity: 20, objectVelocity: 0, randomVelocity: 0, velocity: [0, 0, 0], gravity: 1, drag: 0,
    size: 0.5, sizeRandom: 0, render: 'point', instanceObject: '', collide: true,
    hairLength: 8, segments: 6, lengthRandom: 0, children: 0, childRadius: 1, clump: 0, curlRadius: 0, curlFrequency: 2,
    hairGravity: 0, dynamics: false, stiffness: 0.5, hairDamping: 0.2, hairThickness: 0.15,
    tangentVelocity: 0, tangentPhase: 0, mass: 1, charge: 0, emitRate: 1, instanceObjects: [], rotation: 'normal', trailLength: 8,
    physics: 'newtonian', boids: { ...DEFAULT_BOIDS }, collideMask: 0xffff,
    childType: 'simple', kink: 'none', kinkAmplitude: 1, kinkFrequency: 2, roughness: 0, roughEnd: 0, frizz: 0, hairShape: 'strand',
  };
}
