// Physics commands: add / remove physics on objects, bake and free caches, connect constraints, quick
// effects (drop to floor), conversions (hair → mesh / curves, liquid → mesh) and the animated GLB export.
import { Vector3 } from 'three';
import { saveBlob, safeName } from '../../features/export/writers';
import { activeObject, addObject, emptyMesh, fail, isMesh, objectById, objectMatrix, say, sid, timelineOf, uniqueName, useStudio, withObject } from '../store';
import { setFrame } from '../anim';
import type { StudioDoc, StudioObject } from '../types';
import { bumpCache, caches, usePhysicsCache } from './cache';
import { bakeDeformable } from './deform';
import { bakeFluid, fluidMesh } from './fluid';
import { bakeEmitter, bakeHair, hairAt, sysOf } from './particles';
import { strandsToPoly } from './render';
import { worldPhysics } from './sim';
import { bakeRigidBodies, bakeRigidToKeyframes, dropToFloor, freeRigidCache, restDoc } from './rigid';
import { fractureDemolition, fractureGlassShatter, fractureObject, type FractureOptions } from './fracture';
import {
  DEFAULT_CLOTH, DEFAULT_COLLISION, DEFAULT_CONSTRAINT, DEFAULT_DOMAIN, DEFAULT_FIELD, DEFAULT_RAGDOLL, DEFAULT_RIGID, DEFAULT_SOFT, DEFAULT_VEHICLE, DEFAULT_WORLD_PHYSICS, newParticleSystem,
  type ConstraintType, type FieldType, type PhysicsSettings, type PhysicsWorld,
} from './types';

export { dropToFloor, bakeRigidToKeyframes, freeRigidCache };

/** Updates an object's physics settings (one undo step per change burst). */
export function setPhysics(id: string, patch: Partial<PhysicsSettings>, label = 'Physics') {
  const s = useStudio.getState();
  const o = objectById(id, s);
  if (!o) return;
  const physics: PhysicsSettings = { ...o.physics, ...patch };
  for (const k of Object.keys(physics) as Array<keyof PhysicsSettings>) if (physics[k] === undefined) delete physics[k];
  s.commit(label, { doc: withObject(s.doc, id, { physics }) });
}

export function setWorldPhysics(patch: Partial<PhysicsWorld>) {
  const s = useStudio.getState();
  s.commit('Scene physics', { doc: { ...s.doc, physicsWorld: { ...DEFAULT_WORLD_PHYSICS, ...s.doc.physicsWorld, ...patch } } });
}

const targets = () => {
  const s = useStudio.getState();
  const ids = s.selected.length ? s.selected : s.active ? [s.active] : [];
  return ids.map((id) => objectById(id, s)).filter((o): o is StudioObject => !!o);
};

function forSelected(label: string, fn: (o: StudioObject) => Partial<PhysicsSettings> | null) {
  const s = useStudio.getState();
  const objs = targets();
  if (!objs.length) return fail('Select an object first.');
  let doc = s.doc;
  let n = 0;
  for (const o of objs) {
    const patch = fn(o);
    if (!patch) continue;
    const physics: PhysicsSettings = { ...o.physics, ...patch };
    for (const k of Object.keys(physics) as Array<keyof PhysicsSettings>) if (physics[k] === undefined) delete physics[k];
    doc = withObject(doc, o.id, { physics });
    n++;
  }
  if (!n) return fail('Those objects cannot take this physics type (mesh objects only).');
  s.commit(label, { doc });
  useStudio.setState({ panel: 'physics' });
}

export const addRigidBody = (type: 'active' | 'passive' = 'active') =>
  forSelected(`Add rigid body (${type})`, (o) => (isMesh(o) ? { rigid: { ...DEFAULT_RIGID, type, shape: type === 'passive' ? 'mesh' : 'convex' } } : null));
export const removeRigidBody = () => forSelected('Remove rigid body', (o) => (o.physics?.rigid ? { rigid: undefined } : null));
export const addCloth = () => forSelected('Add cloth', (o) => (isMesh(o) ? { cloth: { ...DEFAULT_CLOTH }, soft: undefined } : null));
export const addSoftBody = () => forSelected('Add soft body', (o) => (isMesh(o) ? { soft: { ...DEFAULT_SOFT }, cloth: undefined } : null));
export const addCollision = () => forSelected('Add collision', (o) => (isMesh(o) ? { collision: { ...DEFAULT_COLLISION } } : null));
export const addParticleSystem = (type: 'emitter' | 'hair' = 'emitter') =>
  forSelected(type === 'hair' ? 'Add hair' : 'Add particle system', (o) => (isMesh(o) ? { particles: [...(o.physics?.particles ?? []), newParticleSystem(sid('ps'), type)] } : null));
export const addFieldTo = (type: FieldType = 'wind') => forSelected('Add force field', () => ({ field: { ...DEFAULT_FIELD, type } }));

/** Adds an Empty with a force field at the 3D cursor (pointing up). */
export function addForceField(type: FieldType = 'wind') {
  const s = useStudio.getState();
  const label = { wind: 'Wind', vortex: 'Vortex', turbulence: 'Turbulence', force: 'Force', drag: 'Drag', magnetic: 'Magnetic', charge: 'Charge', harmonic: 'Harmonic', texture: 'Texture', guide: 'Curve Guide', boid: 'Boid' }[type];
  addObject(label, emptyMesh(), [...s.doc.cursor], { kind: 'empty', materials: [], physics: { field: { ...DEFAULT_FIELD, type } } });
  useStudio.setState({ panel: 'physics' });
}

/** Connect: a constraint Empty between the two selected rigid bodies (at their midpoint). */
export function connectRigidBodies(type: ConstraintType = 'hinge', pivot?: [number, number, number]) {
  const s = useStudio.getState();
  const objs = targets().filter(isMesh);
  if (objs.length < 2) return fail('Select two mesh objects to connect.');
  const [a, b] = [objs.find((o) => o.id !== s.active) ?? objs[0]!, activeObject(s) && objs.some((o) => o.id === s.active) ? activeObject(s)! : objs[1]!];
  let doc = s.doc;
  for (const o of [a, b]) if (!o.physics?.rigid) doc = withObject(doc, o.id, { physics: { ...o.physics, rigid: { ...DEFAULT_RIGID } } });
  const at: [number, number, number] = pivot ?? [(a.position[0] + b.position[0]) / 2, (a.position[1] + b.position[1]) / 2, (a.position[2] + b.position[2]) / 2];
  const e: StudioObject = {
    id: sid(), name: uniqueName(doc, 'Constraint'), kind: 'empty', mesh: emptyMesh(),
    position: at, rotation: [0, 0, 0], scale: [1, 1, 1], visible: true, modifiers: [], smooth: false, autoSmooth: 0, materials: [],
    physics: { constraint: { ...DEFAULT_CONSTRAINT, type, object1: a.id, object2: b.id } },
  };
  doc = { ...doc, objects: [...doc.objects, e] };
  s.commit(`Connect (${type})`, { doc, selected: [e.id], active: e.id });
  useStudio.setState({ panel: 'physics' });
  return e.id;
}

/** Adds a fluid domain box around the selection (or at the cursor) shown as a wire box. */
export function addFluidDomain(size = 40) {
  const s = useStudio.getState();
  const h = size / 2;
  const v = [-h, -h, 0, h, -h, 0, h, h, 0, -h, h, 0, -h, -h, size, h, -h, size, h, h, size, -h, h, size];
  const f = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const fv = new Uint32Array(f.flat());
  const fo = new Uint32Array([0, 4, 8, 12, 16, 20, 24]);
  addObject('Fluid domain', { v: Float32Array.from(v), fv, fo }, [...s.doc.cursor], {
    display: 'wire', renderHide: true,
    physics: { fluid: { role: 'domain', domain: { ...DEFAULT_DOMAIN }, inflowRate: 0, inflowVelocity: [0, 0, 0] } },
  });
  useStudio.setState({ panel: 'physics' });
}

export const setFluidRole = (role: 'fluid' | 'inflow' | 'effector') =>
  forSelected('Fluid', (o) => (isMesh(o) ? { fluid: { role, domain: { ...DEFAULT_DOMAIN }, inflowRate: 4, inflowVelocity: [0, 0, 0] } } : null));

// ---------------------------------------------------------------- ragdoll / vehicle

/** Generates a ragdoll (one capsule rigid body + joint per bone) on the selected armature. */
export function addRagdoll() {
  const s = useStudio.getState();
  const objs = targets().filter((o) => !!o.armature);
  if (!objs.length) return fail('Select an armature object.');
  let doc = s.doc;
  for (const o of objs) doc = withObject(doc, o.id, { physics: { ...o.physics, ragdoll: { ...DEFAULT_RAGDOLL } } });
  s.commit('Add ragdoll', { doc });
  useStudio.setState({ panel: 'physics' });
}
export const removeRagdoll = () => forSelected('Remove ragdoll', (o) => (o.physics?.ragdoll ? { ragdoll: undefined } : null));

/** Turns the active rigid body into a vehicle chassis using the selected wheel objects. */
export function addVehicle(wheelIds: string[]) {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!o || !isMesh(o)) return fail('Select the chassis mesh object.');
  const physics: PhysicsSettings = { ...o.physics, rigid: o.physics?.rigid ?? { ...DEFAULT_RIGID }, vehicle: { ...DEFAULT_VEHICLE, wheels: wheelIds } };
  s.commit('Add vehicle', { doc: withObject(s.doc, o.id, { physics }) });
  useStudio.setState({ panel: 'physics' });
}
export const removeVehicle = () => forSelected('Remove vehicle', (o) => (o.physics?.vehicle ? { vehicle: undefined } : null));

/** Vehicle from selection: the active object becomes the chassis, the other selected objects its wheels. */
export function addVehicleFromSelection() {
  const s = useStudio.getState();
  const o = activeObject(s);
  const wheels = s.selected.filter((id) => id !== o?.id);
  if (!o || wheels.length < 2) return fail('Select the wheel objects, then the chassis last (active).');
  addVehicle(wheels);
}

// ---------------------------------------------------------------- destruction

/** Fractures the active mesh object into cell pieces (Blender's Cell Fracture); replaces it with them. */
export async function fractureActive(opts: FractureOptions): Promise<string[]> {
  const o = activeObject(useStudio.getState());
  if (!o || !isMesh(o)) { fail('Select a mesh object to fracture.'); return []; }
  const ids = await fractureObject(o.id, opts);
  if (ids.length) useStudio.setState({ selected: ids, active: ids[0], panel: 'physics' });
  return ids;
}
export async function glassShatterActive(count = 24): Promise<string[]> {
  const o = activeObject(useStudio.getState());
  if (!o || !isMesh(o)) { fail('Select a mesh object to fracture.'); return []; }
  const ids = await fractureGlassShatter(o.id, count);
  if (ids.length) useStudio.setState({ selected: ids, active: ids[0], panel: 'physics' });
  return ids;
}
export async function demolitionActive(count = 10): Promise<string[]> {
  const o = activeObject(useStudio.getState());
  if (!o || !isMesh(o)) { fail('Select a mesh object to fracture.'); return []; }
  const ids = await fractureDemolition(o.id, count);
  if (ids.length) useStudio.setState({ selected: ids, active: ids[0], panel: 'physics' });
  return ids;
}

// ---------------------------------------------------------------- baking

/** Bakes every simulation in the scene (rigid bodies first so others see them move). */
export async function bakeAll(): Promise<string> {
  const log: string[] = [];
  try {
    const doc0 = useStudio.getState().doc;
    if (!worldPhysics(doc0).enabled) { say('Scene physics is turned off (Physics tab ▸ Scene physics ▸ Enabled).'); return 'disabled'; }
    if (doc0.objects.some((o) => o.physics?.rigid || o.physics?.ragdoll?.enabled || o.physics?.vehicle?.enabled)) log.push(`${await bakeRigidBodies()} rigid bodies`);
    let doc = useStudio.getState().doc;
    for (const o of doc.objects) {
      if (o.physics?.cloth) { await bakeDeformable(o.id, 'cloth', doc); log.push(`cloth ${o.name}`); }
      if (o.physics?.soft) { await bakeDeformable(o.id, 'soft', doc); log.push(`soft body ${o.name}`); }
    }
    doc = useStudio.getState().doc;
    for (const o of doc.objects) for (const p of o.physics?.particles ?? []) {
      if (p.type === 'hair') { if (p.dynamics) { await bakeHair(o.id, p.id, doc); log.push(`hair ${o.name}`); } }
      else { await bakeEmitter(o.id, p.id, doc); log.push(`particles ${o.name}`); }
    }
    for (const o of doc.objects) if (o.physics?.fluid?.role === 'domain') { await bakeFluid(o.id, doc); log.push(`fluid ${o.name}`); }
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return 'error';
  }
  setFrame(timelineOf(useStudio.getState().doc).frame);
  const msg = log.length ? `Baked ${log.join(', ')}` : 'Nothing to bake: add physics to objects first (Physics tab).';
  say(msg);
  return msg;
}

/** Bakes one object's simulations. */
export async function bakeObject(id: string): Promise<void> {
  const doc = useStudio.getState().doc;
  const o = doc.objects.find((x) => x.id === id);
  if (!o) return;
  try {
    if (o.physics?.rigid || o.physics?.constraint || o.physics?.ragdoll?.enabled || o.physics?.vehicle?.enabled) await bakeRigidBodies();
    if (o.physics?.cloth) await bakeDeformable(id, 'cloth');
    if (o.physics?.soft) await bakeDeformable(id, 'soft');
    for (const p of o.physics?.particles ?? []) {
      if (p.type === 'hair') { if (p.dynamics) await bakeHair(id, p.id); } else await bakeEmitter(id, p.id);
    }
    if (o.physics?.fluid?.role === 'domain') await bakeFluid(id);
    setFrame(timelineOf(useStudio.getState().doc).frame);
    say(`Baked ${o.name}`);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}

export function freeObjectCache(id: string) {
  if (caches.rigid.has(id)) {
    const d = restDoc(useStudio.getState().doc);
    caches.rigid.delete(id);
    useStudio.setState({ doc: d });
  }
  caches.ragdoll.delete(id);
  caches.vertex.delete(id);
  caches.fluid.delete(id);
  for (const k of [...caches.particles.keys()]) if (k.startsWith(`${id}:`)) caches.particles.delete(k);
  for (const k of [...caches.hair.keys()]) if (k.startsWith(`${id}:`)) caches.hair.delete(k);
  bumpCache();
}

export function freeAll() {
  freeRigidCache(); // also frees caches.ragdoll
  caches.vertex.clear();
  caches.particles.clear();
  caches.hair.clear();
  caches.fluid.clear();
  bumpCache();
  say('Physics caches freed');
}

export const cancelBake = () => usePhysicsCache.setState({ cancel: true });

// ---------------------------------------------------------------- conversions

/** Hair → mesh object (thin tubes), at the current frame. */
export function hairToMesh(objId?: string, sysId?: string) {
  const s = useStudio.getState();
  const o = objId ? objectById(objId, s) : activeObject(s);
  const sys = o?.physics?.particles?.find((p) => (sysId ? p.id === sysId : p.type === 'hair'));
  if (!o || !sys || sys.type !== 'hair') return fail('Select an object with a hair system.');
  const h = hairAt(o, sysOf(sys), timelineOf(s.doc).frame);
  const poly = strandsToPoly([h.parents, h.children], sysOf(sys).hairThickness, 4);
  addObject(`${o.name} hair`, poly, [0, 0, 0], { materials: o.materials.slice(0, 1) });
  say(`Hair converted to a mesh (${h.parents.count + h.children.count} strands)`);
}

/** Hair → OBJ polylines ("l" curves), world coordinates. */
export function hairCurvesObj(o: StudioObject, sysId: string, frame: number): string {
  const sys = o.physics?.particles?.find((p) => p.id === sysId);
  if (!sys) return '';
  const h = hairAt(o, sysOf(sys), frame);
  const lines = ['# Mesh Studio hair curves', `o ${o.name.replace(/\s+/g, '_')}_hair`];
  let base = 1;
  for (const st of [h.parents, h.children]) {
    for (let i = 0; i < st.count; i++) {
      const idx: number[] = [];
      for (let k = 0; k < st.pts; k++) {
        const q = (i * st.pts + k) * 3;
        lines.push(`v ${st.p[q]!.toFixed(4)} ${st.p[q + 1]!.toFixed(4)} ${st.p[q + 2]!.toFixed(4)}`);
        idx.push(base++);
      }
      lines.push(`l ${idx.join(' ')}`);
    }
  }
  return lines.join('\n');
}

export function exportHairCurves() {
  const s = useStudio.getState();
  const o = activeObject(s);
  const sys = o?.physics?.particles?.find((p) => p.type === 'hair');
  if (!o || !sys) return fail('Select an object with a hair system.');
  saveBlob(`${safeName(o.name)}-hair.obj`, hairCurvesObj(o, sys.id, timelineOf(s.doc).frame), 'text/plain');
}

/** Liquid surface at the current frame → mesh object. */
export function fluidToMesh(domainId?: string) {
  const s = useStudio.getState();
  const o = domainId ? objectById(domainId, s) : activeObject(s);
  if (!o?.physics?.fluid || o.physics.fluid.role !== 'domain') return fail('Select a baked fluid domain.');
  const m = fluidMesh(o.id, timelineOf(s.doc).frame, o.physics.fluid.domain?.meshSmooth);
  if (!m || !m.v.length) return fail('Bake the fluid first.');
  addObject(`${o.name} liquid`, m, [0, 0, 0], { smooth: true, materials: o.materials.slice(0, 1) });
}

/** Selects the objects near the given world point (helper for tests and the panel). */
export const worldPos = (o: StudioObject) => new Vector3().setFromMatrixPosition(objectMatrix(o));

/** Scene doc with rest transforms (what the simulation starts from). */
export const simulationStart = (): StudioDoc => restDoc(useStudio.getState().doc);
