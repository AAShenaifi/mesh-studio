// Rigid body world (Blender's Rigid Body physics) on Rapier: active / passive / animated bodies with
// box, sphere, capsule, cylinder, cone, convex hull, mesh or compound shapes, mass, friction,
// bounciness, damping, deactivation (sleep), collision collections, initial velocities and impulses;
// constraints (fixed, hinge, slider, piston, point, spring, generic, generic spring, motor) that can
// break when the impulse they carry exceeds a threshold; ragdolls generated from armatures and
// ray-cast vehicles. The simulation is cached per frame (plays with the timeline) and can be baked
// to keyframes.
//
// Bodies are created with an identity orientation (the object's rest rotation lives in the
// colliders), so every joint axis can be given in world space and stays consistent for both bodies.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type * as RapierNS from '@dimforge/rapier3d-compat';
import { bounds, faceNormal, nFaces, triangulate, type Poly } from '../mesh/poly';
import { isMesh, objectMatrix, say, timelineOf, useStudio, withObject } from '../store';
import { boneFrames, boneLength, sortedBones } from '../rig';
import type { BonePose, Keyframe, StudioDoc, StudioObject } from '../types';
import type { V3 } from '../mesh/poly';
import { bumpCache, caches, type RagdollTrack, type RigidTrack } from './cache';
import { syncMesh } from './collide';
import { collectFields, fieldAccel } from './fields';
import { beginBake, currentDoc, docAt, endBake, gravityMM, overBudget, physicsSignature, progress, simRange, unitScale, worldPhysics } from './sim';
import { AXES_FREE, DEFAULT_CONSTRAINT, DEFAULT_RAGDOLL, DEFAULT_RIGID, DEFAULT_VEHICLE, type ConstraintAxis, type RigidBodySettings, type RigidConstraintSettings } from './types';

/**
 * Per-axis joint configuration lives on Rapier's internal raw joint set (not exposed on
 * `GenericImpulseJoint` itself). `RawJointAxis` numbering is identical to the public `JointAxis`
 * enum (LinX=0 … AngZ=5), so a plain `JointAxis` value can be passed straight through.
 */
interface RawJointAxisSet {
  jointSetLimits(handle: number, axis: RapierNS.JointAxis, min: number, max: number): void;
  jointConfigureMotorPosition(handle: number, axis: RapierNS.JointAxis, targetPos: number, stiffness: number, damping: number): void;
  jointConfigureMotorVelocity(handle: number, axis: RapierNS.JointAxis, targetVel: number, factor: number): void;
  jointSetMotorMaxForce(handle: number, axis: RapierNS.JointAxis, maxForce: number): void;
}
const rawJointAxisSet = (world: RapierNS.World): RawJointAxisSet => (world.impulseJoints as unknown as { raw: RawJointAxisSet }).raw;

type Rapier = typeof RapierNS;
let rapierP: Promise<Rapier> | null = null;
export function loadRapier(): Promise<Rapier> {
  if (!rapierP) {
    rapierP = import('@dimforge/rapier3d-compat').then(async (m) => {
      const R = ((m as unknown as { default?: Rapier }).default ?? m) as Rapier;
      await R.init();
      return R;
    });
  }
  return rapierP;
}

const quatOf = (rot: V3) => new Quaternion().setFromEuler(new Euler(rot[0], rot[1], rot[2], 'XYZ'));
const rq = (q: Quaternion) => ({ x: q.x, y: q.y, z: q.z, w: q.w });

function meanNormal(m: Poly): [number, number, number] {
  const n: [number, number, number] = [0, 0, 0];
  for (let f = 0; f < nFaces(m); f++) { const fn = faceNormal(m, f); n[0] += fn[0]; n[1] += fn[1]; n[2] += fn[2]; }
  return n;
}

/** Scaled local vertices of an object. */
function scaledVerts(o: StudioObject, mesh = syncMesh(o)): Float32Array {
  const v = new Float32Array(mesh.v.length);
  for (let i = 0; i < v.length; i += 3) {
    v[i] = mesh.v[i]! * o.scale[0];
    v[i + 1] = mesh.v[i + 1]! * o.scale[1];
    v[i + 2] = mesh.v[i + 2]! * o.scale[2];
  }
  return v;
}

/**
 * Collider for a shape in the object's (scaled, unrotated) local space, then turned by `q0` (the
 * object's rest rotation, since bodies start unrotated) and moved by `t0`.
 */
function shapeCollider(R: Rapier, mesh: Poly, v: Float32Array, scale: V3, rb: RigidBodySettings, q0: Quaternion, t0 = new Vector3()): RapierNS.ColliderDesc | null {
  if (!v.length) return null;
  const b = bounds(v);
  const hx = (b.max[0] - b.min[0]) / 2, hy = (b.max[1] - b.min[1]) / 2, hz = (b.max[2] - b.min[2]) / 2;
  const big = Math.max(hx, hy, hz, 1e-3);
  const floor = (h: number) => Math.max(h, big * 0.005, 1e-3);
  const c = new Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
  // Rapier's capsule / cylinder / cone run along Y: turn them to the object's Z
  const yToZ = new Quaternion(Math.SQRT1_2, 0, 0, Math.SQRT1_2);
  let d: RapierNS.ColliderDesc | null = null;
  let local = new Quaternion();
  let verts: Float32Array | null = null;
  let shape = rb.shape;
  if (shape === 'mesh') {
    // a flat floor has no inside: fast or thin things would slip through, so a full rectangle becomes a solid slab below its surface
    const k = [hx, hy, hz].map((h) => h < big * 1e-4);
    if (k.filter(Boolean).length === 1) {
      const A = k.indexOf(true), [p, q] = [0, 1, 2].filter((x) => x !== A) as [number, number], { tris } = triangulate(mesh);
      let area = 0;
      for (let i = 0; i < tris.length; i += 3) { const [x, y, z] = [tris[i]! * 3, tris[i + 1]! * 3, tris[i + 2]! * 3] as [number, number, number]; area += Math.abs((v[y + p]! - v[x + p]!) * (v[z + q]! - v[x + q]!) - (v[z + p]! - v[x + p]!) * (v[y + q]! - v[x + q]!)) / 2; }
      if (Math.abs(area - 4 * [hx, hy, hz][p]! * [hx, hy, hz][q]!) < area * 1e-3) shape = 'box';
    }
  }
  switch (shape) {
    case 'box': {
      // a flat mesh (plane) gets its thickness behind its faces, so the surface stays where it is
      const flat = [hx, hy, hz].map((h) => h < big * 1e-4);
      const th = shape === rb.shape ? Math.max(big * 0.02, 0.5) : Math.max(big * 0.2, 5);
      const hh = [hx, hy, hz];
      if (flat.some(Boolean)) {
        const n = meanNormal(mesh);
        for (let a = 0; a < 3; a++) if (flat[a]) { hh[a] = th / 2; c.setComponent(a, c.getComponent(a) - Math.sign(n[a]! || 1) * Math.sign(scale[a]! || 1) * (th / 2)); }
      }
      d = rb.margin > 0 ? R.ColliderDesc.roundCuboid(floor(hh[0]! - rb.margin), floor(hh[1]! - rb.margin), floor(hh[2]! - rb.margin), rb.margin) : R.ColliderDesc.cuboid(floor(hh[0]!), floor(hh[1]!), floor(hh[2]!));
      break;
    }
    case 'sphere':
      d = R.ColliderDesc.ball(big);
      break;
    case 'capsule': {
      const r = floor(Math.max(hx, hy));
      d = R.ColliderDesc.capsule(Math.max(0, hz - r), r);
      local = yToZ;
      break;
    }
    case 'cylinder':
      d = R.ColliderDesc.cylinder(floor(hz), floor(Math.max(hx, hy)));
      local = yToZ;
      break;
    case 'cone':
      // apex toward +Z like Blender's cone primitive; Rapier's cone is centred on half its height
      d = R.ColliderDesc.cone(floor(hz), floor(Math.max(hx, hy)));
      local = yToZ;
      break;
    case 'mesh': {
      verts = v;
      const { tris } = triangulate(mesh);
      d = R.ColliderDesc.trimesh(rotated(v, q0), tris);
      break;
    }
    default:
      verts = v;
      d = rb.margin > 0 ? R.ColliderDesc.roundConvexHull(rotated(v, q0), rb.margin) : R.ColliderDesc.convexHull(rotated(v, q0));
      if (!d) { d = R.ColliderDesc.cuboid(floor(hx), floor(hy), floor(hz)); verts = null; }
  }
  if (verts) {
    // hull / trimesh vertices are already turned: only the offset applies
    d.setTranslation(t0.x, t0.y, t0.z);
  } else {
    const p = c.applyQuaternion(q0).add(t0);
    d.setTranslation(p.x, p.y, p.z).setRotation(rq(q0.clone().multiply(local)));
  }
  return d;
}

function rotated(v: Float32Array, q: Quaternion): Float32Array {
  if (q.x === 0 && q.y === 0 && q.z === 0) return v;
  const out = new Float32Array(v.length);
  const p = new Vector3();
  for (let i = 0; i < v.length; i += 3) {
    p.set(v[i]!, v[i + 1]!, v[i + 2]!).applyQuaternion(q);
    out[i] = p.x; out[i + 1] = p.y; out[i + 2] = p.z;
  }
  return out;
}

export interface BodyEntry {
  body: RapierNS.RigidBody;
  o: StudioObject;
  s: RigidBodySettings;
  kinematic: boolean;
  /** Rest rotation of the object (body orientation is identity at the start). */
  q0: Quaternion;
  colliders: RapierNS.Collider[];
  /** Frames below the sleep thresholds. */
  calm: number;
}

export interface BrokenJoint {
  constraint: string;
  frame: number;
  impulse: number;
}

interface JointEntry {
  id: string;
  joint: RapierNS.ImpulseJoint;
  b1: RapierNS.RigidBody;
  b2: RapierNS.RigidBody;
  c: RigidConstraintSettings;
  alive: boolean;
}

interface RagdollEntry {
  arm: StudioObject;
  bones: Array<{ id: string; body: RapierNS.RigidBody; offset: Matrix4 }>;
  startFrame: number;
  blend: number;
}

interface VehicleEntry {
  chassis: BodyEntry;
  ctl: RapierNS.DynamicRayCastVehicleController;
  wheels: Array<{ id: string; conn: Vector3; rest: Quaternion }>;
}

export interface RigidSim {
  R: Rapier;
  world: RapierNS.World;
  bodies: Map<string, BodyEntry>;
  joints: JointEntry[];
  broken: BrokenJoint[];
  ragdolls: Map<string, RagdollEntry>;
  vehicles: VehicleEntry[];
  /** Advances one frame (kinematic bodies follow `next`). */
  stepFrame: (prevDoc: StudioDoc, nextDoc: StudioDoc, frame: number) => void;
  /** World transform of a body as the object's position / rotation. */
  objectTransform: (e: BodyEntry) => { position: V3; rotation: Quaternion };
  free: () => void;
}

const AX: Array<'LinX' | 'LinY' | 'LinZ' | 'AngX' | 'AngY' | 'AngZ'> = ['LinX', 'LinY', 'LinZ', 'AngX', 'AngY', 'AngZ'];

/** Builds a Rapier world from a document state. `override` replaces some objects' rigid settings. */
export async function buildRigidWorld(doc: StudioDoc, override: Record<string, RigidBodySettings | null> = {}, floorZ?: number): Promise<RigidSim> {
  const R = await loadRapier();
  const W = worldPhysics(doc);
  const g = gravityMM(doc);
  const U = unitScale(doc) / 1000; // scene units per mm
  const world = new R.World({ x: g[0], y: g[1], z: g[2] });
  const { dtFrame } = simRange(doc);
  const sub = Math.max(1, Math.round(W.substeps));
  world.timestep = dtFrame / sub;
  world.numSolverIterations = Math.max(1, Math.round(W.solverIterations));
  // look ahead far enough to catch fast, small objects before they sink in (mm scale, real gravity)
  world.integrationParameters.normalizedPredictionDistance = 0.25;
  world.integrationParameters.normalizedAllowedLinearError = 0.0005;
  const bodies: RigidSim['bodies'] = new Map();
  const sizes: number[] = [];
  const settingsOf = (o: StudioObject) => {
    const s0 = o.id in override ? override[o.id] : o.physics?.rigid;
    return s0 ? { ...DEFAULT_RIGID, ...s0 } : null;
  };
  // children welded into compound parents are not bodies of their own
  const welded = new Set<string>();
  for (const o of doc.objects) {
    const s = settingsOf(o);
    if (s?.enabled && s.shape === 'compound') for (const c of s.compoundChildren ?? []) if (c !== o.id) welded.add(c);
  }
  const wheelIds = new Set<string>();
  for (const o of doc.objects) if (o.physics?.vehicle?.enabled) for (const w of o.physics.vehicle.wheels) wheelIds.add(w);
  for (const o of doc.objects) {
    const s = settingsOf(o);
    if (!s || !isMesh(o) || welded.has(o.id) || wheelIds.has(o.id)) continue;
    if (!s.enabled) continue;
    const kinematic = s.animated;
    const desc = kinematic ? R.RigidBodyDesc.kinematicPositionBased() : s.type === 'active' ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed();
    const q0 = quatOf(o.rotation);
    desc.setTranslation(o.position[0], o.position[1], o.position[2]);
    if (s.type === 'active' && !kinematic) {
      desc.setLinearDamping(s.linearDamping).setAngularDamping(s.angularDamping).setCcdEnabled(true).setCanSleep(s.deactivation !== false);
      const iv = s.initialVelocity ?? [0, 0, 0], is = s.initialSpin ?? [0, 0, 0];
      desc.setLinvel(iv[0], iv[1], iv[2]).setAngvel({ x: is[0], y: is[1], z: is[2] });
      if (s.startDeactivated) desc.setSleeping(true);
    }
    const body = world.createRigidBody(desc);
    const mesh = syncMesh(o);
    const parts: Array<{ cd: RapierNS.ColliderDesc; vol: number }> = [];
    const own = shapeCollider(R, mesh, scaledVerts(o, mesh), o.scale, s.shape === 'compound' ? { ...s, shape: 'convex' } : s, q0);
    const volOf = (m: Poly, sc: V3) => { const b = bounds(m.v); return Math.max(1e-6, (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]) * Math.abs(sc[0] * sc[1] * sc[2])); };
    if (own) parts.push({ cd: own, vol: volOf(mesh, o.scale) });
    if (s.shape === 'compound') {
      const inv = new Matrix4().makeTranslation(-o.position[0], -o.position[1], -o.position[2]);
      for (const cid of s.compoundChildren ?? []) {
        const c = doc.objects.find((x) => x.id === cid);
        if (!c || !isMesh(c) || c.id === o.id) continue;
        // child vertices in the parent body's frame (world orientation, origin at the parent)
        const cm = syncMesh(c);
        const M = inv.clone().multiply(objectMatrix(c));
        const v = new Float32Array(cm.v.length);
        const p = new Vector3();
        for (let i = 0; i < v.length; i += 3) { p.set(cm.v[i]!, cm.v[i + 1]!, cm.v[i + 2]!).applyMatrix4(M); v[i] = p.x; v[i + 1] = p.y; v[i + 2] = p.z; }
        const cs = { ...DEFAULT_RIGID, ...c.physics?.rigid, shape: 'convex' as const, margin: s.margin };
        const cd = shapeCollider(R, cm, v, [1, 1, 1], cs, new Quaternion());
        if (cd) parts.push({ cd, vol: volOf(cm, c.scale) });
      }
    }
    if (!parts.length) { world.removeRigidBody(body); continue; }
    const totalVol = parts.reduce((a, p) => a + p.vol, 0);
    const groups = (s.collisionGroups ?? 1) & 0xffff;
    const colliders: RapierNS.Collider[] = [];
    for (const { cd, vol } of parts) {
      cd.setFriction(s.friction).setRestitution(s.bounciness);
      // Bullet / Blender multiply the two surfaces' friction and bounciness
      cd.setFrictionCombineRule(R.CoefficientCombineRule.Multiply).setRestitutionCombineRule(R.CoefficientCombineRule.Multiply);
      cd.setCollisionGroups(((groups << 16) | groups) >>> 0);
      if (s.type === 'active') cd.setMass(Math.max(1e-4, s.mass) * (vol / totalVol));
      colliders.push(world.createCollider(cd, body));
    }
    bodies.set(o.id, { body, o, s, kinematic, q0, colliders, calm: 0 });
    if (s.type === 'active') {
      const b = bounds(o.mesh.v);
      sizes.push(Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * Math.max(...o.scale.map(Math.abs)));
    }
  }
  // ragdolls: a capsule per bone, joined at the bone heads
  const ragdolls = new Map<string, RagdollEntry>();
  for (const a of doc.objects) {
    const rs = a.physics?.ragdoll;
    if (!rs?.enabled || !a.armature) continue;
    const r = buildRagdoll(R, world, a, { ...DEFAULT_RAGDOLL, ...rs });
    ragdolls.set(a.id, r);
    for (const b of r.bones) sizes.push(Math.max(1, boneLength(a.armature.bones.find((x) => x.id === b.id)!)));
  }
  // tolerances follow the size of the moving objects (Rapier is tuned for ~1 unit objects)
  sizes.sort((a, b) => a - b);
  world.lengthUnit = Math.max(1e-3, sizes[Math.floor(sizes.length / 2)] ?? 20 * U);
  if (floorZ !== undefined) {
    const fb = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, 0, floorZ - 50));
    world.createCollider(R.ColliderDesc.cuboid(1e5, 1e5, 50).setFriction(0.8).setFrictionCombineRule(R.CoefficientCombineRule.Multiply).setRestitutionCombineRule(R.CoefficientCombineRule.Multiply), fb);
  }
  // constraints
  const joints: JointEntry[] = [];
  for (const o of doc.objects) {
    const c0 = o.physics?.constraint;
    if (!c0) continue;
    const c = { ...DEFAULT_CONSTRAINT, ...c0 };
    if (!c.enabled) continue;
    const b1 = bodies.get(c.object1), b2 = bodies.get(c.object2);
    if (!b1 || !b2 || b1 === b2) continue;
    const j = makeJoint(R, world, o, c, b1.body, b2.body);
    if (j) joints.push({ id: o.id, joint: j, b1: b1.body, b2: b2.body, c, alive: true });
  }
  // vehicles
  const vehicles: VehicleEntry[] = [];
  for (const o of doc.objects) {
    const vs = o.physics?.vehicle;
    const ch = bodies.get(o.id);
    if (!vs?.enabled || !ch || ch.s.type !== 'active') continue;
    const V = { ...DEFAULT_VEHICLE, ...vs };
    const ctl = world.createVehicleController(ch.body);
    ctl.indexUpAxis = 2;
    ctl.setIndexForwardAxis = 0;
    const wheels: VehicleEntry['wheels'] = [];
    for (const wid of V.wheels) {
      const w = doc.objects.find((x) => x.id === wid);
      if (!w) continue;
      // suspension hangs down from the wheel centre raised by the rest length
      const conn = new Vector3(w.position[0] - o.position[0], w.position[1] - o.position[1], w.position[2] - o.position[2] + V.suspensionRest);
      ctl.addWheel({ x: conn.x, y: conn.y, z: conn.z }, { x: 0, y: 0, z: -1 }, { x: 0, y: -1, z: 0 }, V.suspensionRest, V.wheelRadius);
      const i = wheels.length;
      ctl.setWheelSuspensionStiffness(i, V.suspensionStiffness);
      ctl.setWheelSuspensionCompression(i, V.suspensionDamping);
      ctl.setWheelSuspensionRelaxation(i, V.suspensionDamping * 1.2);
      ctl.setWheelFrictionSlip(i, V.frictionSlip);
      ctl.setWheelMaxSuspensionTravel(i, V.suspensionRest * 2);
      ctl.setWheelMaxSuspensionForce(i, 1e9);
      wheels.push({ id: wid, conn, rest: quatOf(w.rotation) });
    }
    vehicles.push({ chassis: ch, ctl, wheels });
  }
  const fields = collectFields(doc, 'rigid');
  const acc = new Float64Array(3);
  const broken: BrokenJoint[] = [];
  const breakable = () => joints.some((j) => j.alive && j.c.breakable);
  let t = 0;
  const qa = new Quaternion(), qb = new Quaternion();
  const stepFrame: RigidSim['stepFrame'] = (prevDoc, nextDoc, frame) => {
    const kin = [...bodies.values()].filter((b) => b.kinematic).map((b) => ({
      b,
      a: prevDoc.objects.find((x) => x.id === b.o.id) ?? b.o,
      z: nextDoc.objects.find((x) => x.id === b.o.id) ?? b.o,
    }));
    // animated active bodies released by a keyframed "Animated" switch
    for (const k of kin) {
      const z = k.z.physics?.rigid;
      if (k.b.s.type === 'active' && z && z.animated === false) {
        k.b.kinematic = false;
        const v = new Vector3(...k.z.position).sub(new Vector3(...k.a.position)).divideScalar(dtFrame);
        k.b.body.setBodyType(R.RigidBodyType.Dynamic, true);
        k.b.body.setLinvel({ x: v.x, y: v.y, z: v.z }, true);
      }
    }
    // impulses keyed at this frame
    for (const b of bodies.values()) {
      for (const im of b.s.impulses ?? []) {
        if (Math.round(im.frame) !== frame || b.kinematic || b.s.type !== 'active') continue;
        const k = 1000 * U; // N·s → kg·(scene unit)/s
        const J = { x: im.impulse[0] * k, y: im.impulse[1] * k, z: im.impulse[2] * k };
        if (im.point) {
          const tr = b.body.translation(), rot = b.body.rotation();
          const p = new Vector3(...im.point).applyQuaternion(b.q0).applyQuaternion(new Quaternion(rot.x, rot.y, rot.z, rot.w)).add(new Vector3(tr.x, tr.y, tr.z));
          b.body.applyImpulseAtPoint(J, { x: p.x, y: p.y, z: p.z }, true);
        } else b.body.applyImpulse(J, true);
        if (im.torque) b.body.applyTorqueImpulse({ x: im.torque[0] * k, y: im.torque[1] * k, z: im.torque[2] * k }, true);
      }
    }
    const vehicleState = vehicles.map((v) => ({ ...DEFAULT_VEHICLE, ...(nextDoc.objects.find((x) => x.id === v.chassis.o.id)?.physics?.vehicle ?? v.chassis.o.physics?.vehicle) }));
    for (let s = 1; s <= sub; s++) {
      const alpha = s / sub;
      for (const { b, a, z } of kin) {
        if (!b.kinematic) continue;
        const p = new Vector3(...a.position).lerp(new Vector3(...z.position), alpha);
        const q = quatOf(a.rotation).slerp(quatOf(z.rotation), alpha).multiply(b.q0.clone().invert());
        b.body.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z });
        b.body.setNextKinematicRotation(rq(q));
      }
      for (const [id, r] of ragdolls) driveRagdoll(R, r, prevDoc.objects.find((x) => x.id === id), nextDoc.objects.find((x) => x.id === id), frame, alpha, world.timestep);
      if (fields.length) {
        for (const b of bodies.values()) {
          if (b.kinematic || b.s.type !== 'active') continue;
          b.body.resetForces(true);
          const tr = b.body.translation(), lv = b.body.linvel();
          acc.fill(0);
          fieldAccel(fields, tr.x, tr.y, tr.z, lv.x, lv.y, lv.z, t, acc);
          const m = b.body.mass();
          if (acc[0] || acc[1] || acc[2]) b.body.addForce({ x: acc[0]! * m, y: acc[1]! * m, z: acc[2]! * m }, true);
        }
      }
      vehicles.forEach((v, vi) => {
        const V = vehicleState[vi]!;
        v.wheels.forEach((_, i) => {
          v.ctl.setWheelEngineForce(i, V.driveWheels.includes(i) ? V.engineForce * 1000 * U : 0);
          v.ctl.setWheelSteering(i, V.steerWheels.includes(i) ? (V.steering * Math.PI) / 180 : 0);
          v.ctl.setWheelBrake(i, V.brake * 1000 * U);
        });
        v.ctl.updateVehicle(world.timestep);
      });
      const check = breakable();
      const before = check ? snapshotVelocities(bodies) : null;
      world.step();
      t += world.timestep;
      if (before) breakJoints(R, world, bodies, joints, before, g, broken, frame);
    }
    // custom deactivation thresholds (Blender's linear / angular velocity limits)
    for (const b of bodies.values()) {
      if (b.kinematic || b.s.type !== 'active' || b.s.deactivation === false || b.body.isSleeping()) continue;
      const v = b.body.linvel(), w = b.body.angvel();
      if (Math.hypot(v.x, v.y, v.z) < (b.s.linearSleep ?? 0.4) * U && Math.hypot(w.x, w.y, w.z) < (b.s.angularSleep ?? 0.5)) b.calm++;
      else b.calm = 0;
    }
    // only when everything rests: putting one body of a touching group to sleep makes the others fall through it
    const awake = [...bodies.values()].filter((b) => !b.kinematic && b.s.type === 'active' && !b.body.isSleeping());
    if (awake.length && awake.every((b) => b.s.deactivation !== false && b.calm > 12)) for (const b of awake) b.body.sleep();
    void qa; void qb;
  };
  const objectTransform = (e: BodyEntry) => {
    const p = e.body.translation(), r = e.body.rotation();
    return { position: [p.x, p.y, p.z] as V3, rotation: new Quaternion(r.x, r.y, r.z, r.w).multiply(e.q0) };
  };
  return {
    R, world, bodies, joints, broken, ragdolls, vehicles, stepFrame, objectTransform,
    free: () => { for (const v of vehicles) world.removeVehicleController(v.ctl); world.free(); },
  };
}

function makeJoint(R: Rapier, world: RapierNS.World, o: StudioObject, c: RigidConstraintSettings, b1: RapierNS.RigidBody, b2: RapierNS.RigidBody): RapierNS.ImpulseJoint | null {
  const M = objectMatrix(o);
  const pivot = new Vector3().setFromMatrixPosition(M);
  const xW = new Vector3(1, 0, 0).transformDirection(M), zW = new Vector3(0, 0, 1).transformDirection(M);
  // bodies are unrotated at the start: local anchors are world offsets
  const anchor = (b: RapierNS.RigidBody) => { const t = b.translation(); return { x: pivot.x - t.x, y: pivot.y - t.y, z: pivot.z - t.z }; };
  const a1 = anchor(b1), a2 = anchor(b2);
  const id = { x: 0, y: 0, z: 0, w: 1 };
  const v = (p: Vector3) => ({ x: p.x, y: p.y, z: p.z });
  const deg = Math.PI / 180;
  let jd: RapierNS.JointData;
  let genericAxes: ConstraintAxis[] | null = null;
  switch (c.type) {
    case 'fixed': jd = R.JointData.fixed(a1, id, a2, id); break;
    case 'hinge': jd = R.JointData.revolute(a1, a2, v(zW)); break;
    case 'slider': jd = R.JointData.prismatic(a1, a2, v(xW)); break;
    case 'point': jd = R.JointData.spherical(a1, a2); break;
    case 'spring': jd = R.JointData.spring(0, Math.max(0, c.stiffness), Math.max(0, c.damping), a1, a2); break;
    case 'piston': {
      // slides along and turns about the constraint's X axis
      genericAxes = AXES_FREE();
      genericAxes[1]!.mode = genericAxes[2]!.mode = genericAxes[4]!.mode = genericAxes[5]!.mode = 'locked';
      if (c.limit) {
        genericAxes[0] = { ...genericAxes[0]!, mode: 'limited', lo: c.lower, hi: c.upper };
        genericAxes[3] = { ...genericAxes[3]!, mode: 'limited', lo: c.angLower ?? -45, hi: c.angUpper ?? 45 };
      }
      jd = R.JointData.generic(a1, a2, v(xW), lockMask(genericAxes));
      break;
    }
    case 'generic':
    case 'genericSpring':
      genericAxes = (c.axes && c.axes.length === 6 ? c.axes : AXES_FREE()).map((a) => ({ ...a }));
      jd = R.JointData.generic(a1, a2, v(xW), lockMask(genericAxes));
      break;
    case 'motor':
      // a motor only drives (combine it with a hinge / slider for guidance), like Blender's
      genericAxes = AXES_FREE();
      jd = R.JointData.generic(a1, a2, v(xW), 0 as RapierNS.JointAxesMask);
      break;
    default: return null;
  }
  const joint = world.createImpulseJoint(jd, b1, b2, true);
  joint.setContactsEnabled(c.disableCollisions === false);
  if (c.type === 'hinge' || c.type === 'slider') {
    const uj = joint as RapierNS.UnitImpulseJoint;
    const k = c.type === 'hinge' ? deg : 1;
    if (c.limit) uj.setLimits(c.lower * k, c.upper * k);
    if (c.motor) uj.configureMotorVelocity(c.motor * k, 1e3);
  }
  if (genericAxes) {
    const raw = rawJointAxisSet(world);
    genericAxes.forEach((a, i) => {
      const ax = R.JointAxis[AX[i]!];
      const k = i >= 3 ? deg : 1;
      if (a.mode === 'limited') raw.jointSetLimits(joint.handle, ax, a.lo * k, a.hi * k);
      if (c.type === 'genericSpring' && a.mode !== 'locked' && a.stiffness > 0) raw.jointConfigureMotorPosition(joint.handle, ax, 0, a.stiffness, a.damping);
    });
    if (c.type === 'motor') {
      if (c.motorAngular) raw.jointConfigureMotorVelocity(joint.handle, R.JointAxis.AngX, (c.motorAngular ?? 0) * deg, 1e3);
      if (c.motorLinear) raw.jointConfigureMotorVelocity(joint.handle, R.JointAxis.LinX, c.motorLinear ?? 0, 1e3);
      for (const ax of [R.JointAxis.AngX, R.JointAxis.LinX]) raw.jointSetMotorMaxForce(joint.handle, ax, (c.motorMaxForce ?? 1000) * 1000);
    }
  }
  return joint;
}

const lockMask = (axes: ConstraintAxis[]): RapierNS.JointAxesMask => {
  const m = axes.reduce((acc, a, i) => (a.mode === 'locked' ? acc | (1 << i) : acc), 0);
  return m as RapierNS.JointAxesMask;
};

// ---------------------------------------------------------------- breakable constraints

function snapshotVelocities(bodies: Map<string, BodyEntry>) {
  const m = new Map<number, [number, number, number]>();
  for (const b of bodies.values()) { const v = b.body.linvel(); m.set(b.body.handle, [v.x, v.y, v.z]); }
  return m;
}

/**
 * Rapier does not report joint reaction impulses, so they are recovered from the momentum balance
 * of every body over the step: m·Δv − m·g·dt − contact impulses = Σ joint impulses on the body. The
 * joint impulses are the least-norm solution of that incidence system (exact for joint trees).
 */
function breakJoints(R: Rapier, world: RapierNS.World, bodies: Map<string, BodyEntry>, joints: JointEntry[], before: Map<number, [number, number, number]>, g: [number, number, number], broken: BrokenJoint[], frame: number) {
  const dt = world.timestep;
  const live = joints.filter((j) => j.alive);
  const dyn = new Map<number, { e: BodyEntry; row: number; J: [number, number, number] }>();
  for (const e of bodies.values()) {
    if (e.kinematic || e.s.type !== 'active' || e.body.isSleeping()) continue;
    if (!live.some((j) => j.b1 === e.body || j.b2 === e.body)) continue;
    const m = e.body.mass();
    const v0 = before.get(e.body.handle)!, v1 = e.body.linvel();
    const damp = 1 / (1 + dt * e.s.linearDamping);
    // momentum change not explained by gravity and damping
    const J: [number, number, number] = [m * (v1.x - v0[0]! * damp) - m * g[0] * dt * damp, m * (v1.y - v0[1]! * damp) - m * g[1] * dt * damp, m * (v1.z - v0[2]! * damp) - m * g[2] * dt * damp];
    for (const col of e.colliders) {
      world.contactPairsWith(col, (other) => {
        world.contactPair(col, other, (man, flipped) => {
          let s = 0;
          for (let i = 0; i < man.numContacts(); i++) s += man.contactImpulse(i);
          const n = man.normal();
          const sg = flipped ? 1 : -1;
          J[0] -= n.x * s * sg; J[1] -= n.y * s * sg; J[2] -= n.z * s * sg;
        });
      });
    }
    dyn.set(e.body.handle, { e, row: dyn.size, J });
  }
  if (!dyn.size) return;
  // conjugate gradient on (DᵀD) j = Dᵀ J per axis, D: +1 for body 2, −1 for body 1
  const nj = live.length;
  const ends = live.map((j) => [dyn.get(j.b1.handle)?.row ?? -1, dyn.get(j.b2.handle)?.row ?? -1] as const);
  const rows = [...dyn.values()];
  const mul = (x: Float64Array, out: Float64Array) => {
    const r = new Float64Array(rows.length);
    for (let k = 0; k < nj; k++) { const [a, b] = ends[k]!; if (a >= 0) r[a]! -= x[k]!; if (b >= 0) r[b]! += x[k]!; }
    for (let k = 0; k < nj; k++) { const [a, b] = ends[k]!; out[k] = (a >= 0 ? -r[a]! : 0) + (b >= 0 ? r[b]! : 0); }
  };
  const mag = new Float64Array(nj);
  for (let axis = 0; axis < 3; axis++) {
    const rhs = new Float64Array(nj);
    for (let k = 0; k < nj; k++) { const [a, b] = ends[k]!; rhs[k] = (a >= 0 ? -rows[a]!.J[axis]! : 0) + (b >= 0 ? rows[b]!.J[axis]! : 0); }
    const x = new Float64Array(nj), r = rhs.slice(), p = rhs.slice(), Ap = new Float64Array(nj);
    let rr = r.reduce((s, v) => s + v * v, 0);
    for (let it = 0; it < 60 && rr > 1e-18; it++) {
      mul(p, Ap);
      const pAp = p.reduce((s, v, i) => s + v * Ap[i]!, 0);
      if (pAp <= 1e-30) break;
      const al = rr / pAp;
      for (let i = 0; i < nj; i++) { x[i]! += al * p[i]!; r[i]! -= al * Ap[i]!; }
      const rr2 = r.reduce((s, v) => s + v * v, 0);
      const be = rr2 / rr;
      rr = rr2;
      for (let i = 0; i < nj; i++) p[i] = r[i]! + be * p[i]!;
    }
    for (let i = 0; i < nj; i++) mag[i]! += x[i]! * x[i]!;
  }
  const U = 1000; // N·s → kg·mm/s
  live.forEach((j, k) => {
    if (!j.c.breakable) return;
    const imp = Math.sqrt(mag[k]!) / U;
    if (imp > (j.c.breakThreshold ?? 10)) {
      j.alive = false;
      world.removeImpulseJoint(j.joint, true);
      broken.push({ constraint: j.id, frame, impulse: imp });
    }
  });
  void R;
}

// ---------------------------------------------------------------- ragdoll

function buildRagdoll(R: Rapier, world: RapierNS.World, a: StudioObject, rs: typeof DEFAULT_RAGDOLL): RagdollEntry {
  const arm = a.armature!;
  const AW = objectMatrix(a);
  const frames = boneFrames(arm);
  const bones: RagdollEntry['bones'] = [];
  const list = sortedBones(arm).filter((b) => boneLength(b) > 1e-6);
  const totalLen = list.reduce((s, b) => s + boneLength(b), 0) || 1;
  const byId = new Map<string, RapierNS.RigidBody>();
  const sc = Math.max(...a.scale.map(Math.abs));
  for (const b of list) {
    const P = AW.clone().multiply(frames.posed.get(b.id)!);
    const head = new Vector3().setFromMatrixPosition(P);
    const tail = new Vector3(0, boneLength(b), 0).applyMatrix4(P);
    const L = head.distanceTo(tail);
    const r = Math.max(1e-3, L * rs.radius);
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(head.x, head.y, head.z).setLinearDamping(0.1).setAngularDamping(0.6).setCanSleep(true));
    // capsule along head → tail (world direction at rest)
    const dir = tail.clone().sub(head).normalize();
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir);
    const mid = dir.clone().multiplyScalar(L / 2);
    const cd = R.ColliderDesc.capsule(Math.max(0, L / 2 - r), r).setTranslation(mid.x, mid.y, mid.z).setRotation(rq(q)).setFriction(rs.friction).setMass((rs.mass * boneLength(b)) / totalLen);
    cd.setCollisionGroups(((0x0002 << 16) | 0xfffd) >>> 0); // bones skip each other, hit everything else
    world.createCollider(cd, body);
    const offset = new Matrix4().makeTranslation(-head.x, -head.y, -head.z).multiply(P);
    bones.push({ id: b.id, body, offset });
    byId.set(b.id, body);
    if (b.parent && byId.has(b.parent)) {
      const pb = byId.get(b.parent)!;
      const pt = pb.translation();
      // lock the three linear axes (ball joint); the three angular axes stay free, then get swing limits below
      const linearLock = (R.JointAxesMask.LinX | R.JointAxesMask.LinY | R.JointAxesMask.LinZ) as RapierNS.JointAxesMask;
      const jd = R.JointData.generic({ x: head.x - pt.x, y: head.y - pt.y, z: head.z - pt.z }, { x: 0, y: 0, z: 0 }, { x: dir.x, y: dir.y, z: dir.z }, linearLock);
      const j = world.createImpulseJoint(jd, pb, body, true);
      const raw = rawJointAxisSet(world);
      const lim = (rs.jointLimit * Math.PI) / 180;
      raw.jointSetLimits(j.handle, R.JointAxis.AngX, -lim * 0.5, lim * 0.5);
      raw.jointSetLimits(j.handle, R.JointAxis.AngY, -lim, lim);
      raw.jointSetLimits(j.handle, R.JointAxis.AngZ, -lim, lim);
      j.setContactsEnabled(false);
    }
  }
  void sc;
  return { arm: a, bones, startFrame: rs.startFrame, blend: rs.blend };
}

/** World matrix of every bone of an armature object for its current (animated) pose. */
function boneWorlds(a: StudioObject): Map<string, Matrix4> {
  const AW = objectMatrix(a);
  const f = boneFrames(a.armature!);
  const out = new Map<string, Matrix4>();
  for (const [id, P] of f.posed) out.set(id, AW.clone().multiply(P));
  return out;
}

/** Before the start frame the bones follow the animation; after it, the blend pulls toward it. */
function driveRagdoll(R: Rapier, r: RagdollEntry, prev: StudioObject | undefined, next: StudioObject | undefined, frame: number, alpha: number, dt: number) {
  if (!next?.armature) return;
  const blend = Math.max(0, Math.min(1, next.physics?.ragdoll?.blend ?? r.blend));
  const follow = frame <= r.startFrame;
  if (!follow && blend >= 1) return;
  const A = prev?.armature ? boneWorlds(prev) : boneWorlds(next), B = boneWorlds(next);
  const k = follow ? 1 : 1 - blend;
  for (const b of r.bones) {
    const wa = A.get(b.id), wb = B.get(b.id);
    if (!wa || !wb) continue;
    // target body frame: bone world × offset⁻¹
    const inv = b.offset.clone().invert();
    const ta = wa.clone().multiply(inv), tb = wb.clone().multiply(inv);
    const pa = new Vector3(), pb = new Vector3(), qa = new Quaternion(), qb = new Quaternion(), s = new Vector3();
    ta.decompose(pa, qa, s); tb.decompose(pb, qb, s);
    const target = pa.lerp(pb, alpha);
    const tq = qa.slerp(qb, alpha);
    const cur = b.body.translation(), cr = b.body.rotation();
    const cq = new Quaternion(cr.x, cr.y, cr.z, cr.w);
    // velocity that reaches the target in one step, mixed with the simulated velocity
    const lv = b.body.linvel(), av = b.body.angvel();
    const want = target.clone().sub(new Vector3(cur.x, cur.y, cur.z)).divideScalar(dt);
    const dq = tq.clone().multiply(cq.clone().invert());
    if (dq.w < 0) { dq.x = -dq.x; dq.y = -dq.y; dq.z = -dq.z; dq.w = -dq.w; }
    const ang = 2 * Math.acos(Math.min(1, dq.w));
    const sn = Math.sqrt(1 - dq.w * dq.w) || 1;
    const wv = new Vector3(dq.x / sn, dq.y / sn, dq.z / sn).multiplyScalar(ang / dt);
    b.body.setLinvel({ x: lv.x + (want.x - lv.x) * k, y: lv.y + (want.y - lv.y) * k, z: lv.z + (want.z - lv.z) * k }, true);
    b.body.setAngvel({ x: av.x + (wv.x - av.x) * k, y: av.y + (wv.y - av.y) * k, z: av.z + (wv.z - av.z) * k }, true);
  }
  void R;
}

/** Bone poses (rot / loc in each bone's rest frame) from the ragdoll bodies. */
function ragdollPose(r: RagdollEntry): Record<string, BonePose> {
  const arm = r.arm.armature!;
  const AWi = objectMatrix(r.arm).invert();
  const frames = boneFrames(arm);
  const posed = new Map<string, Matrix4>();
  for (const b of r.bones) {
    const t = b.body.translation(), q = b.body.rotation();
    const W = new Matrix4().compose(new Vector3(t.x, t.y, t.z), new Quaternion(q.x, q.y, q.z, q.w), new Vector3(1, 1, 1)).multiply(b.offset);
    posed.set(b.id, AWi.clone().multiply(W));
  }
  const pose: Record<string, BonePose> = { ...arm.pose };
  const e = new Euler();
  for (const b of sortedBones(arm)) {
    const P = posed.get(b.id);
    if (!P) continue;
    const Rm = frames.rest.get(b.id)!;
    const parentP = b.parent ? posed.get(b.parent) ?? frames.posed.get(b.parent) : undefined;
    const base = b.parent && parentP ? parentP.clone().multiply(frames.rest.get(b.parent)!.clone().invert()).multiply(Rm) : Rm.clone();
    const local = base.invert().multiply(P);
    const p = new Vector3(), q = new Quaternion(), s = new Vector3();
    local.decompose(p, q, s);
    e.setFromQuaternion(q, 'XYZ');
    pose[b.id] = { rot: [e.x, e.y, e.z], loc: b.parent ? [0, 0, 0] : [p.x, p.y, p.z], scale: [1, 1, 1] };
  }
  return pose;
}

/** Euler XYZ continuous with the previous value (no ±2π jumps between frames). */
function unwrap(prev: number, v: number) {
  while (v - prev > Math.PI) v -= Math.PI * 2;
  while (v - prev < -Math.PI) v += Math.PI * 2;
  return v;
}

/** The document with rigid-body objects back at their rest transforms (before simulation). */
export function restDoc(doc: StudioDoc): StudioDoc {
  let d = doc;
  for (const [id, t] of caches.rigid) if (d.objects.some((o) => o.id === id)) d = withObject(d, id, { position: [...t.rest.position], rotation: [...t.rest.rotation] });
  return d;
}

export interface RigidBakeResult {
  bodies: number;
  broken: BrokenJoint[];
}

/** Simulates every rigid body (and ragdoll / vehicle) over the frame range into the cache. */
export async function bakeRigidBodies(doc0: StudioDoc = currentDoc()): Promise<number> {
  return (await bakeRigid(doc0)).bodies;
}

export const lastRigidBake: { broken: BrokenJoint[] } = { broken: [] };

export async function bakeRigid(doc0: StudioDoc = currentDoc()): Promise<RigidBakeResult> {
  const base = restDoc(doc0);
  caches.rigid.clear();
  caches.ragdoll.clear();
  const { start, end, dtFrame } = simRange(base);
  const startDoc = docAt(base, start);
  const sim = await buildRigidWorld(startDoc);
  const sig = physicsSignature(doc0);
  const dyn = [...sim.bodies.values()].filter((b) => b.s.type === 'active' && (!b.kinematic || b.o.physics?.rigid?.animated));
  const n = end - start + 1;
  const tracks = new Map<string, RigidTrack>();
  const restOf = (id: string) => base.objects.find((x) => x.id === id)!;
  const mkTrack = (id: string): RigidTrack => {
    const o = restOf(id);
    const tr: RigidTrack = { start, pos: new Float32Array(n * 3), rot: new Float32Array(n * 3), rest: { position: [...o.position], rotation: [...o.rotation] }, count: 1, sig };
    const so = startDoc.objects.find((x) => x.id === id)!;
    tr.pos.set(so.position, 0);
    tr.rot.set(so.rotation, 0);
    tracks.set(id, tr);
    caches.rigid.set(id, tr);
    return tr;
  };
  for (const b of dyn) mkTrack(b.o.id);
  // welded compound children and vehicle wheels follow their parent body
  const followers: Array<{ id: string; parent: BodyEntry; offset: Matrix4 }> = [];
  for (const b of sim.bodies.values()) {
    if (b.s.shape !== 'compound' || !tracks.has(b.o.id)) continue;
    const P0 = objectMatrix(startDoc.objects.find((x) => x.id === b.o.id)!);
    for (const cid of b.s.compoundChildren ?? []) {
      const c = startDoc.objects.find((x) => x.id === cid);
      if (!c || cid === b.o.id) continue;
      followers.push({ id: cid, parent: b, offset: P0.clone().invert().multiply(objectMatrix(c)) });
      mkTrack(cid);
    }
  }
  for (const v of sim.vehicles) for (const w of v.wheels) mkTrack(w.id);
  const ragTracks = new Map<string, RagdollTrack>();
  for (const [id, r] of sim.ragdolls) {
    const t: RagdollTrack = { start, bones: r.bones.map((b) => b.id), pose: new Float32Array(n * r.bones.length * 6), count: 1, sig };
    const P = ragdollPose(r);
    r.bones.forEach((b, k) => { const p = P[b.id]!; t.pose.set([...p.rot, ...p.loc], k * 6); });
    ragTracks.set(id, t);
    caches.ragdoll.set(id, t);
  }
  const e = new Euler();
  const m4 = new Matrix4(), sc = new Vector3(), pp = new Vector3(), qq = new Quaternion();
  const write = (tr: RigidTrack, i: number, p: V3, q: Quaternion, s?: V3) => {
    void s;
    e.setFromQuaternion(q, 'XYZ');
    tr.pos[i * 3] = p[0]; tr.pos[i * 3 + 1] = p[1]; tr.pos[i * 3 + 2] = p[2];
    tr.rot[i * 3] = unwrap(tr.rot[(i - 1) * 3]!, e.x);
    tr.rot[i * 3 + 1] = unwrap(tr.rot[(i - 1) * 3 + 1]!, e.y);
    tr.rot[i * 3 + 2] = unwrap(tr.rot[(i - 1) * 3 + 2]!, e.z);
    tr.count = i + 1;
  };
  beginBake('Rigid bodies');
  try {
    let prev = startDoc;
    for (let f = start + 1; f <= end; f++) {
      await progress('Rigid bodies', (f - start) / Math.max(1, end - start));
      if (overBudget()) break;
      const next = docAt(base, f);
      sim.stepFrame(prev, next, f);
      prev = next;
      const i = f - start;
      for (const b of dyn) {
        const T = sim.objectTransform(b);
        write(tracks.get(b.o.id)!, i, T.position, T.rotation);
      }
      for (const fl of followers) {
        const T = sim.objectTransform(fl.parent);
        const PM = objectMatrix({ position: T.position, rotation: [0, 0, 0], scale: [1, 1, 1] });
        const rot = new Matrix4().makeRotationFromQuaternion(T.rotation);
        m4.copy(PM).multiply(rot).multiply(fl.offset).decompose(pp, qq, sc);
        write(tracks.get(fl.id)!, i, [pp.x, pp.y, pp.z], qq);
      }
      for (const v of sim.vehicles) {
        const ch = v.chassis.body;
        const ct = ch.translation(), cr = ch.rotation();
        const CQ = new Quaternion(cr.x, cr.y, cr.z, cr.w);
        v.wheels.forEach((w, k) => {
          const susp = v.ctl.wheelSuspensionLength(k) ?? 0;
          const local = w.conn.clone().add(new Vector3(0, 0, -susp));
          const p = local.applyQuaternion(CQ).add(new Vector3(ct.x, ct.y, ct.z));
          const steer = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), v.ctl.wheelSteering(k) ?? 0);
          const spin = new Quaternion().setFromAxisAngle(new Vector3(0, -1, 0), v.ctl.wheelRotation(k) ?? 0);
          const q = CQ.clone().multiply(steer).multiply(spin).multiply(w.rest);
          write(tracks.get(w.id)!, i, [p.x, p.y, p.z], q);
        });
      }
      for (const [id, r] of sim.ragdolls) {
        const t = ragTracks.get(id)!;
        const P = ragdollPose(r);
        r.bones.forEach((b, k) => { const p = P[b.id]!; t.pose.set([...p.rot, ...p.loc], (i * r.bones.length + k) * 6); });
        t.count = i + 1;
      }
      void dtFrame;
    }
  } finally {
    lastRigidBake.broken = sim.broken.slice();
    sim.free();
    endBake();
  }
  bumpCache();
  return { bodies: tracks.size, broken: lastRigidBake.broken };
}

/** Frees the rigid-body cache and puts the objects back where they started. */
export function freeRigidCache() {
  const s = useStudio.getState();
  const doc = restDoc(s.doc);
  caches.rigid.clear();
  caches.ragdoll.clear();
  bumpCache();
  useStudio.setState({ doc });
}

/** Bake to keyframes: the cached motion becomes position / rotation keys (rigid bodies are removed, like Blender). */
export function bakeRigidToKeyframes(step = 1) {
  const s = useStudio.getState();
  if (!caches.rigid.size && !caches.ragdoll.size) return say('Bake the rigid body simulation first.');
  let doc = s.doc;
  for (const [id, t] of caches.rigid) {
    const o = doc.objects.find((x) => x.id === id);
    if (!o) continue;
    const n = Math.min(t.count ?? t.pos.length / 3, t.pos.length / 3);
    const anim: Record<string, Keyframe[]> = { ...(o.anim ?? {}) };
    for (let c = 0; c < 3; c++) {
      const kp: Keyframe[] = [], kr: Keyframe[] = [];
      for (let i = 0; i < n; i += step) {
        kp.push({ frame: t.start + i, value: t.pos[i * 3 + c]!, interp: 'linear' });
        kr.push({ frame: t.start + i, value: t.rot[i * 3 + c]!, interp: 'linear' });
      }
      if ((n - 1) % step) {
        kp.push({ frame: t.start + n - 1, value: t.pos[(n - 1) * 3 + c]!, interp: 'linear' });
        kr.push({ frame: t.start + n - 1, value: t.rot[(n - 1) * 3 + c]!, interp: 'linear' });
      }
      anim[`position.${c}`] = kp;
      anim[`rotation.${c}`] = kr;
    }
    const physics = { ...o.physics };
    delete physics.rigid;
    doc = withObject(doc, id, { anim, physics });
  }
  // ragdolls → bone pose keys
  for (const [id, t] of caches.ragdoll) {
    const o = doc.objects.find((x) => x.id === id);
    if (!o?.armature) continue;
    const anim: Record<string, Keyframe[]> = { ...(o.anim ?? {}) };
    const nb = t.bones.length;
    const nFrames = t.count ?? Math.floor(t.pose.length / Math.max(1, nb * 6));
    t.bones.forEach((bid, k) => {
      for (let c = 0; c < 6; c++) {
        const keys: Keyframe[] = [];
        for (let i = 0; i < nFrames; i += step) keys.push({ frame: t.start + i, value: t.pose[(i * nb + k) * 6 + c]!, interp: 'linear' });
        anim[`pose.${bid}.${c < 3 ? 'rot' : 'loc'}.${c % 3}`] = keys;
      }
    });
    const physics = { ...o.physics };
    delete physics.ragdoll;
    doc = withObject(doc, id, { anim, physics });
  }
  caches.rigid.clear();
  caches.ragdoll.clear();
  bumpCache();
  s.commit('Bake rigid bodies to keyframes', { doc });
  say('Rigid body motion baked to keyframes.');
}

/**
 * Quick drop: the selected objects fall (as active convex hulls) onto the other visible meshes and an
 * infinite floor at Z = 0, until they come to rest; their final placement is applied (one undo step).
 */
export async function dropToFloor(ids = useStudio.getState().selected, seconds = 8): Promise<void> {
  const s = useStudio.getState();
  const doc = s.doc;
  const targets = ids.filter((id) => isMesh(doc.objects.find((o) => o.id === id)));
  if (!targets.length) return say('Select mesh objects to drop.');
  const override: Record<string, RigidBodySettings | null> = {};
  for (const o of doc.objects) {
    if (!isMesh(o)) continue;
    if (targets.includes(o.id)) override[o.id] = { ...DEFAULT_RIGID, ...o.physics?.rigid, type: 'active', animated: false, enabled: true, shape: o.physics?.rigid?.shape === 'compound' ? 'convex' : o.physics?.rigid?.shape ?? 'convex' };
    else if (o.visible && !o.renderHide) override[o.id] = { ...DEFAULT_RIGID, ...o.physics?.rigid, type: 'passive', shape: o.physics?.rigid?.shape ?? 'mesh', animated: false, enabled: true };
    else override[o.id] = null;
  }
  const quick = { ...doc, objects: doc.objects.map((o) => (o.physics?.constraint || o.physics?.ragdoll || o.physics?.vehicle ? { ...o, physics: { ...o.physics, constraint: undefined, ragdoll: undefined, vehicle: undefined } } : o)), timeline: { ...timelineOf(doc), fps: 60 }, physicsWorld: { ...worldPhysics(doc), speed: 1, substeps: 4 } };
  const sim = await buildRigidWorld(quick, override, 0);
  const frames = Math.round(seconds * 60);
  beginBake('Drop to floor');
  try {
    for (let f = 0; f < frames; f++) {
      await progress('Drop to floor', f / frames);
      sim.stepFrame(quick, quick, f);
      const resting = (id: string) => {
        const b = sim.bodies.get(id)?.body;
        if (!b || b.isSleeping()) return true;
        const v = b.linvel(), w = b.angvel();
        return Math.hypot(v.x, v.y, v.z) < 0.5 && Math.hypot(w.x, w.y, w.z) < 0.01;
      };
      if (f > 20 && targets.every(resting)) break;
    }
  } finally {
    endBake();
  }
  let next = useStudio.getState().doc;
  const e = new Euler();
  for (const id of targets) {
    const b = sim.bodies.get(id);
    if (!b) continue;
    const T = sim.objectTransform(b);
    e.setFromQuaternion(T.rotation, 'XYZ');
    next = withObject(next, id, { position: T.position, rotation: [e.x, e.y, e.z] });
  }
  sim.free();
  useStudio.getState().commit('Drop to floor', { doc: next });
  say(`Dropped ${targets.length} object${targets.length === 1 ? '' : 's'}`);
}

/** World matrix of an object at a frame including the rigid cache (for exporters). */
export const matrixAt = (doc: StudioDoc, id: string, frame: number): Matrix4 | null => {
  const o = docAt(doc, frame).objects.find((x) => x.id === id);
  return o ? objectMatrix(o) : null;
};
