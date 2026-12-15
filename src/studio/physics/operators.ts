// Physics commands in the Studio command table (Physics menu, F3 search).
import { OPERATORS, type Operator } from '../operators';
import {
  addCloth, addCollision, addFluidDomain, addForceField, addParticleSystem, addRagdoll, addRigidBody, addSoftBody, bakeAll, bakeRigidToKeyframes, connectRigidBodies,
  addVehicleFromSelection, demolitionActive, dropToFloor, exportHairCurves, fluidToMesh, freeAll, glassShatterActive, hairToMesh, removeRagdoll, removeRigidBody, removeVehicle, setFluidRole,
} from './actions';
import { exportAnimatedGlb } from './exportGlb';
import {
  presetBouncingBalls, presetBowlOfFluid, presetClothOnSphere, presetCurtain, presetDominoes, presetFlagInWind, presetGlassBreak, presetHairOnHead, presetJenga,
} from './presets';

const O = (id: string, label: string, run: () => void): Operator => ({ id: `physics.${id}`, label, menu: 'Physics', modes: ['object'], run });

export const PHYSICS_OPERATORS: Operator[] = [
  O('rigid.active', 'Rigid body: add active', () => addRigidBody('active')),
  O('rigid.passive', 'Rigid body: add passive', () => addRigidBody('passive')),
  O('rigid.remove', 'Rigid body: remove', removeRigidBody),
  O('connect.hinge', 'Connect: hinge', () => void connectRigidBodies('hinge')),
  O('connect.fixed', 'Connect: fixed', () => void connectRigidBodies('fixed')),
  O('connect.slider', 'Connect: slider', () => void connectRigidBodies('slider')),
  O('connect.point', 'Connect: point', () => void connectRigidBodies('point')),
  O('connect.spring', 'Connect: spring', () => void connectRigidBodies('spring')),
  O('connect.piston', 'Connect: piston', () => void connectRigidBodies('piston')),
  O('connect.generic', 'Connect: generic', () => void connectRigidBodies('generic')),
  O('connect.genericSpring', 'Connect: generic spring', () => void connectRigidBodies('genericSpring')),
  O('connect.motor', 'Connect: motor', () => void connectRigidBodies('motor')),
  O('drop', 'Drop to floor (quick rigid sim)', () => void dropToFloor()),
  O('cloth', 'Cloth: add', addCloth),
  O('soft', 'Soft body: add', addSoftBody),
  O('collision', 'Collision: add', addCollision),
  O('particles', 'Particles: add emitter', () => addParticleSystem('emitter')),
  O('hair', 'Particles: add hair', () => addParticleSystem('hair')),
  O('field.wind', 'Force field: wind', () => addForceField('wind')),
  O('field.vortex', 'Force field: vortex', () => addForceField('vortex')),
  O('field.turbulence', 'Force field: turbulence', () => addForceField('turbulence')),
  O('field.force', 'Force field: attract / repel', () => addForceField('force')),
  O('fluid.domain', 'Fluid: add domain box', () => addFluidDomain()),
  O('fluid.liquid', 'Fluid: selected become liquid', () => setFluidRole('fluid')),
  O('fluid.inflow', 'Fluid: selected become inflow', () => setFluidRole('inflow')),
  O('fluid.effector', 'Fluid: selected become effector', () => setFluidRole('effector')),
  O('bake', 'Bake all physics', () => void bakeAll()),
  O('free', 'Free all physics caches', freeAll),
  O('keys', 'Bake rigid bodies to keyframes', () => bakeRigidToKeyframes()),
  O('hair.mesh', 'Convert hair to mesh', () => hairToMesh()),
  O('hair.curves', 'Export hair curves (.obj)', exportHairCurves),
  O('fluid.mesh', 'Convert liquid to mesh', () => fluidToMesh()),
  O('glb', 'Export animated GLB (simulation)', () => void exportAnimatedGlb()),
  O('ragdoll.add', 'Ragdoll: generate from armature', addRagdoll),
  O('ragdoll.remove', 'Ragdoll: remove', removeRagdoll),
  O('vehicle.add', 'Vehicle: from selection (wheels, then chassis)', addVehicleFromSelection),
  O('vehicle.remove', 'Vehicle: remove', removeVehicle),
  O('fracture.glass', 'Destruction: glass shatter', () => void glassShatterActive()),
  O('fracture.demolition', 'Destruction: demolition', () => void demolitionActive()),
  O('preset.dominoes', 'Preset: dominoes', () => presetDominoes()),
  O('preset.balls', 'Preset: bouncing balls', () => presetBouncingBalls()),
  O('preset.jenga', 'Preset: Jenga tower', () => presetJenga()),
  O('preset.curtain', 'Preset: curtain', () => presetCurtain()),
  O('preset.flag', 'Preset: flag in wind', () => presetFlagInWind()),
  O('preset.clothsphere', 'Preset: cloth on sphere', () => presetClothOnSphere()),
  O('preset.bowl', 'Preset: bowl of fluid', () => presetBowlOfFluid()),
  O('preset.hair', 'Preset: hair on head', () => presetHairOnHead()),
  O('preset.glass', 'Preset: glass break', () => void presetGlassBreak()),
];

let registered = false;
export function registerPhysicsOperators() {
  if (registered) return;
  registered = true;
  for (const op of PHYSICS_OPERATORS) if (!OPERATORS.some((o) => o.id === op.id)) OPERATORS.push(op);
}
registerPhysicsOperators();
