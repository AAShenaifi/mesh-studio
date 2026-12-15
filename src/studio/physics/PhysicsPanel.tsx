// The Physics tab of the properties editor (Blender's Physics properties): enable rigid body, rigid
// body constraint, cloth, soft body, collision, force field, particles / hair and fluid on the active
// object, edit their settings, bake / free caches and set the scene's gravity and quality.
import { useState, type ReactNode } from 'react';
import { NumberInput, SwitchInput } from '../../ui/primitives';
import { Panel } from '../ui/Panels';
import { fail, isMesh, objectById, say, sid, updateObject, useStudio } from '../store';
import { selVerts } from '../mesh/select';
import type { StudioObject } from '../types';
import { cacheInfo, usePhysicsCache } from './cache';
import {
  addCloth, addCollision, addParticleSystem, addRagdoll, addSoftBody, addVehicleFromSelection, bakeAll, bakeObject, bakeRigidToKeyframes, cancelBake,
  demolitionActive, dropToFloor, exportHairCurves, fluidToMesh, fractureActive, freeAll, freeObjectCache, glassShatterActive, hairToMesh, removeRagdoll, removeVehicle, setWorldPhysics,
} from './actions';
import { exportAnimatedGlb } from './exportGlb';
import { worldPhysics } from './sim';
import {
  DEFAULT_CLOTH, DEFAULT_COLLISION, DEFAULT_CONSTRAINT, DEFAULT_DOMAIN, DEFAULT_FIELD, DEFAULT_RAGDOLL, DEFAULT_RIGID, DEFAULT_SOFT, DEFAULT_VEHICLE,
  newParticleSystem, type PhysicsSettings, type ParticleSettings,
} from './types';
import { sysOf } from './particles';

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');

type Field =
  | { k: string; l: string; t: 'n'; min?: number; max?: number; int?: boolean }
  | { k: string; l: string; t: 'b' }
  | { k: string; l: string; t: 's'; o: Array<[string, string]> }
  | { k: string; l: string; t: 'obj'; filter?: (o: StudioObject) => boolean }
  | { k: string; l: string; t: 'group' }
  | { k: string; l: string; t: 'v3' };

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 py-[3px]">
      <span className="min-w-0 truncate text-[12.5px] text-ink" title={label}>{label}</span>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}

const sel = 'max-w-[150px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]';

function Form({ o, value, fields, onChange, prefix }: { o: StudioObject; value: Record<string, unknown>; fields: Field[]; onChange: (patch: Record<string, unknown>) => void; prefix: string }) {
  const objects = useStudio((s) => s.doc.objects);
  return (
    <>
      {fields.map((f) => {
        const v = value[f.k];
        const tid = `${prefix}-${f.k}`;
        if (f.t === 'b') return <Row key={f.k} label={f.l}><span data-testid={tid}><SwitchInput checked={!!v} onChange={(x) => onChange({ [f.k]: x })} label={f.l} /></span></Row>;
        if (f.t === 's') return <Row key={f.k} label={f.l}><select data-testid={tid} value={String(v)} onChange={(e) => onChange({ [f.k]: e.target.value })} className={sel}>{f.o.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</select></Row>;
        if (f.t === 'obj') return (
          <Row key={f.k} label={f.l}>
            <select data-testid={tid} value={String(v ?? '')} onChange={(e) => onChange({ [f.k]: e.target.value })} className={sel}>
              <option value="">—</option>
              {objects.filter((x) => x.id !== o.id && (!f.filter || f.filter(x))).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </Row>
        );
        if (f.t === 'group') return (
          <Row key={f.k} label={f.l}>
            <select data-testid={tid} value={String(v ?? '')} onChange={(e) => onChange({ [f.k]: e.target.value })} className={sel}>
              <option value="">—</option>
              {Object.keys(o.groups ?? {}).map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </Row>
        );
        if (f.t === 'v3') {
          const a = (v as number[]) ?? [0, 0, 0];
          return (
            <Row key={f.k} label={f.l}>
              <div className="grid w-[150px] grid-cols-3 gap-1">
                {[0, 1, 2].map((i) => <NumberInput key={i} compact value={a[i] ?? 0} min={-1e6} max={1e6} label={`${f.l} ${'XYZ'[i]}`} onCommit={(x) => { const n = [...a]; n[i] = x; onChange({ [f.k]: n }); }} />)}
              </div>
            </Row>
          );
        }
        return <Row key={f.k} label={f.l}><span className="w-[80px]" data-testid={tid}><NumberInput compact value={Number(v ?? 0)} min={f.min ?? -1e6} max={f.max ?? 1e6} integer={f.int} label={f.l} onCommit={(x) => onChange({ [f.k]: x })} /></span></Row>;
      })}
    </>
  );
}

const RIGID: Field[] = [
  { k: 'type', l: 'Type', t: 's', o: [['active', 'Active'], ['passive', 'Passive']] },
  { k: 'shape', l: 'Shape', t: 's', o: [['box', 'Box'], ['sphere', 'Sphere'], ['capsule', 'Capsule'], ['cylinder', 'Cylinder'], ['convex', 'Convex hull'], ['mesh', 'Mesh']] },
  { k: 'mass', l: 'Mass (kg)', t: 'n', min: 0.0001, max: 1e5 },
  { k: 'friction', l: 'Friction', t: 'n', min: 0, max: 10 },
  { k: 'bounciness', l: 'Bounciness', t: 'n', min: 0, max: 1 },
  { k: 'linearDamping', l: 'Damping: translation', t: 'n', min: 0, max: 100 },
  { k: 'angularDamping', l: 'Damping: rotation', t: 'n', min: 0, max: 100 },
  { k: 'margin', l: 'Collision margin (mm)', t: 'n', min: 0, max: 100 },
  { k: 'animated', l: 'Animated (follows keyframes)', t: 'b' },
  { k: 'enabled', l: 'Dynamic (enabled)', t: 'b' },
];
const CONSTRAINT: Field[] = [
  { k: 'type', l: 'Type', t: 's', o: [['fixed', 'Fixed'], ['hinge', 'Hinge (Z axis)'], ['slider', 'Slider (X axis)'], ['point', 'Point'], ['spring', 'Spring'], ['piston', 'Piston (X axis)'], ['generic', 'Generic'], ['genericSpring', 'Generic spring'], ['motor', 'Motor']] },
  { k: 'object1', l: 'Object 1', t: 'obj', filter: isMesh },
  { k: 'object2', l: 'Object 2', t: 'obj', filter: isMesh },
  { k: 'limit', l: 'Limits', t: 'b' },
  { k: 'lower', l: 'Lower (° / mm)', t: 'n' },
  { k: 'upper', l: 'Upper (° / mm)', t: 'n' },
  { k: 'angLower', l: 'Piston angular lower (°)', t: 'n' },
  { k: 'angUpper', l: 'Piston angular upper (°)', t: 'n' },
  { k: 'stiffness', l: 'Spring stiffness (N/m)', t: 'n', min: 0, max: 1e7 },
  { k: 'damping', l: 'Spring damping', t: 'n', min: 0, max: 1e5 },
  { k: 'motor', l: 'Motor speed (°/s · mm/s)', t: 'n' },
  { k: 'motorLinear', l: 'Motor linear speed (mm/s)', t: 'n' },
  { k: 'motorAngular', l: 'Motor angular speed (°/s)', t: 'n' },
  { k: 'motorMaxForce', l: 'Motor max force', t: 'n', min: 0, max: 1e7 },
  { k: 'breakable', l: 'Breakable', t: 'b' },
  { k: 'breakThreshold', l: 'Break threshold (N·s)', t: 'n', min: 0, max: 1e6 },
  { k: 'disableCollisions', l: 'Disable collisions between bodies', t: 'b' },
  { k: 'enabled', l: 'Enabled', t: 'b' },
];
const RAGDOLL: Field[] = [
  { k: 'mass', l: 'Total mass (kg)', t: 'n', min: 0.01, max: 1e4 },
  { k: 'radius', l: 'Bone radius (× length)', t: 'n', min: 0.01, max: 1 },
  { k: 'jointLimit', l: 'Joint swing limit (°)', t: 'n', min: 0, max: 180 },
  { k: 'blend', l: 'Blend (0 = animation, 1 = ragdoll)', t: 'n', min: 0, max: 1 },
  { k: 'startFrame', l: 'Start frame', t: 'n', int: true },
  { k: 'friction', l: 'Friction', t: 'n', min: 0, max: 2 },
];
const VEHICLE: Field[] = [
  { k: 'suspensionRest', l: 'Suspension rest length (mm)', t: 'n', min: 0.1, max: 1000 },
  { k: 'suspensionStiffness', l: 'Suspension stiffness', t: 'n', min: 0, max: 200 },
  { k: 'suspensionDamping', l: 'Suspension damping', t: 'n', min: 0, max: 50 },
  { k: 'wheelRadius', l: 'Wheel radius (mm)', t: 'n', min: 0.1, max: 1000 },
  { k: 'frictionSlip', l: 'Friction slip', t: 'n', min: 0, max: 10 },
  { k: 'engineForce', l: 'Engine force (N, keyframable)', t: 'n', min: -1e5, max: 1e5 },
  { k: 'steering', l: 'Steering (°, keyframable)', t: 'n', min: -90, max: 90 },
  { k: 'brake', l: 'Brake (N, keyframable)', t: 'n', min: 0, max: 1e5 },
];
const CLOTH: Field[] = [
  { k: 'mass', l: 'Vertex mass (g)', t: 'n', min: 0.001, max: 1000 },
  { k: 'stretch', l: 'Stiffness: stretch', t: 'n', min: 0, max: 1 },
  { k: 'shear', l: 'Stiffness: shear', t: 'n', min: 0, max: 1 },
  { k: 'bend', l: 'Stiffness: bending', t: 'n', min: 0, max: 1 },
  { k: 'airDamping', l: 'Air damping', t: 'n', min: 0, max: 10 },
  { k: 'pinGroup', l: 'Pin group', t: 'group' },
  { k: 'shrink', l: 'Shrink (−) / grow', t: 'n', min: -0.9, max: 1 },
  { k: 'pressure', l: 'Pressure (closed meshes)', t: 'n', min: 0, max: 10 },
  { k: 'thickness', l: 'Collision distance (mm)', t: 'n', min: 0, max: 50 },
  { k: 'selfCollision', l: 'Self collision', t: 'b' },
  { k: 'selfDistance', l: 'Self distance (mm)', t: 'n', min: 0.01, max: 50 },
  { k: 'quality', l: 'Quality (iterations)', t: 'n', min: 1, max: 50, int: true },
];
const SOFT: Field[] = [
  { k: 'mass', l: 'Mass (kg)', t: 'n', min: 0.001, max: 1000 },
  { k: 'stiffness', l: 'Edge stiffness', t: 'n', min: 0, max: 1 },
  { k: 'volume', l: 'Keep volume', t: 'n', min: 0, max: 1 },
  { k: 'shape', l: 'Shape matching', t: 'n', min: 0, max: 1 },
  { k: 'damping', l: 'Damping', t: 'n', min: 0, max: 10 },
  { k: 'goalGroup', l: 'Goal (pinned) group', t: 'group' },
  { k: 'friction', l: 'Friction', t: 'n', min: 0, max: 1 },
  { k: 'thickness', l: 'Collision distance (mm)', t: 'n', min: 0, max: 50 },
  { k: 'quality', l: 'Quality (iterations)', t: 'n', min: 1, max: 50, int: true },
];
const COLLISION: Field[] = [
  { k: 'shape', l: 'Shape', t: 's', o: [['mesh', 'Mesh (exact)'], ['sphere', 'Sphere'], ['plane', 'Infinite plane (local Z)']] },
  { k: 'thickness', l: 'Thickness (mm)', t: 'n', min: 0, max: 50 },
  { k: 'bounce', l: 'Particle bounce', t: 'n', min: 0, max: 1 },
  { k: 'friction', l: 'Friction', t: 'n', min: 0, max: 1 },
  { k: 'kill', l: 'Kill particles', t: 'b' },
];
const FIELD: Field[] = [
  { k: 'type', l: 'Type', t: 's', o: [['wind', 'Wind (local Z)'], ['vortex', 'Vortex (around Z)'], ['turbulence', 'Turbulence (noise)'], ['force', 'Force (+ repel / − attract)'], ['drag', 'Drag'], ['magnetic', 'Magnetic'], ['charge', 'Charge'], ['harmonic', 'Harmonic'], ['texture', 'Texture'], ['guide', 'Curve guide'], ['boid', 'Boid (goal / predator)']] },
  { k: 'strength', l: 'Strength (m/s²)', t: 'n' },
  { k: 'size', l: 'Noise size (mm)', t: 'n', min: 0.01, max: 1e5 },
  { k: 'flow', l: 'Noise flow', t: 'n', min: 0, max: 100 },
  { k: 'falloff', l: 'Falloff', t: 's', o: [['none', 'None'], ['sphere', 'Sphere'], ['tube', 'Tube'], ['cone', 'Cone']] },
  { k: 'shape', l: 'Falloff shape', t: 's', o: [['point', 'Point'], ['plane', 'Plane (XY)'], ['line', 'Line (Z)'], ['surface', 'Surface']] },
  { k: 'power', l: 'Falloff power', t: 'n', min: 0, max: 10 },
  { k: 'minDistance', l: 'Min distance (mm)', t: 'n', min: 0, max: 1e6 },
  { k: 'maxDistance', l: 'Max distance (mm, 0 = ∞)', t: 'n', min: 0, max: 1e6 },
  { k: 'coneAngle', l: 'Cone half angle (°)', t: 'n', min: 0, max: 90 },
  { k: 'damping', l: 'Damping (harmonic)', t: 'n', min: 0, max: 10 },
  { k: 'texture', l: 'Texture pattern', t: 's', o: [['noise', 'Noise'], ['checker', 'Checker'], ['wave', 'Wave'], ['image', 'Scene image']] },
  { k: 'guideCurve', l: 'Guide curve object', t: 'obj' },
  { k: 'guideFree', l: 'Guide: free distance (0…1)', t: 'n', min: 0, max: 1 },
  { k: 'seed', l: 'Seed', t: 'n', min: 0, max: 9999, int: true },
  { k: 'affectParticles', l: 'Affects particles / hair', t: 'b' },
  { k: 'affectCloth', l: 'Affects cloth', t: 'b' },
  { k: 'affectSoft', l: 'Affects soft bodies', t: 'b' },
  { k: 'affectRigid', l: 'Affects rigid bodies', t: 'b' },
  { k: 'affectFluid', l: 'Affects fluid', t: 'b' },
  { k: 'affectSmoke', l: 'Affects smoke', t: 'b' },
];
const EMITTER: Field[] = [
  { k: 'name', l: 'Name', t: 's', o: [] },
  { k: 'count', l: 'Number', t: 'n', min: 0, max: 100000, int: true },
  { k: 'seed', l: 'Seed', t: 'n', min: 0, max: 9999, int: true },
  { k: 'emitFrom', l: 'Emit from', t: 's', o: [['faces', 'Faces'], ['verts', 'Vertices'], ['volume', 'Volume']] },
  { k: 'frameStart', l: 'Frame start', t: 'n', int: true },
  { k: 'frameEnd', l: 'Frame end', t: 'n', int: true },
  { k: 'lifetime', l: 'Lifetime (frames)', t: 'n', min: 0.01, max: 1e6 },
  { k: 'lifetimeRandom', l: 'Lifetime random', t: 'n', min: 0, max: 1 },
  { k: 'normalVelocity', l: 'Normal velocity (mm/s)', t: 'n' },
  { k: 'velocity', l: 'Initial velocity (mm/s)', t: 'v3' },
  { k: 'objectVelocity', l: 'Object velocity', t: 'n', min: -10, max: 10 },
  { k: 'randomVelocity', l: 'Random velocity (mm/s)', t: 'n', min: 0, max: 1e6 },
  { k: 'gravity', l: 'Gravity factor', t: 'n', min: -10, max: 10 },
  { k: 'drag', l: 'Drag', t: 'n', min: 0, max: 100 },
  { k: 'size', l: 'Size (mm)', t: 'n', min: 0.001, max: 1000 },
  { k: 'sizeRandom', l: 'Size random', t: 'n', min: 0, max: 1 },
  { k: 'render', l: 'Render as', t: 's', o: [['point', 'Points / spheres'], ['object', 'Object'], ['none', 'None']] },
  { k: 'instanceObject', l: 'Instance object', t: 'obj', filter: isMesh },
  { k: 'collide', l: 'Collide with collision objects', t: 'b' },
];
const HAIR: Field[] = [
  { k: 'count', l: 'Strands', t: 'n', min: 0, max: 100000, int: true },
  { k: 'seed', l: 'Seed', t: 'n', min: 0, max: 9999, int: true },
  { k: 'emitFrom', l: 'Grow from', t: 's', o: [['faces', 'Faces'], ['verts', 'Vertices']] },
  { k: 'hairLength', l: 'Length (mm)', t: 'n', min: 0, max: 1e5 },
  { k: 'lengthRandom', l: 'Length random', t: 'n', min: 0, max: 1 },
  { k: 'segments', l: 'Segments', t: 'n', min: 1, max: 64, int: true },
  { k: 'hairGravity', l: 'Droop (mm)', t: 'n', min: 0, max: 1e4 },
  { k: 'children', l: 'Children per strand', t: 'n', min: 0, max: 100, int: true },
  { k: 'childRadius', l: 'Child radius (mm)', t: 'n', min: 0, max: 1e4 },
  { k: 'clump', l: 'Clumping', t: 'n', min: 0, max: 1 },
  { k: 'curlRadius', l: 'Curl radius (mm)', t: 'n', min: 0, max: 1e3 },
  { k: 'curlFrequency', l: 'Curl turns', t: 'n', min: 0, max: 100 },
  { k: 'hairThickness', l: 'Strand thickness (mm)', t: 'n', min: 0.001, max: 100 },
  { k: 'dynamics', l: 'Hair dynamics', t: 'b' },
  { k: 'stiffness', l: 'Dynamics: stiffness', t: 'n', min: 0, max: 1 },
  { k: 'hairDamping', l: 'Dynamics: damping', t: 'n', min: 0, max: 10 },
  { k: 'gravity', l: 'Dynamics: gravity factor', t: 'n', min: -10, max: 10 },
  { k: 'collide', l: 'Collide', t: 'b' },
];
const DOMAIN: Field[] = [
  { k: 'resolution', l: 'Resolution (particles across)', t: 'n', min: 4, max: 64, int: true },
  { k: 'fillHeight', l: 'Start fill (no fluid objects)', t: 'n', min: 0, max: 1 },
  { k: 'viscosity', l: 'Viscosity', t: 'n', min: 0, max: 1 },
  { k: 'substeps', l: 'Min substeps / frame', t: 'n', min: 1, max: 60, int: true },
  { k: 'display', l: 'Display / render', t: 's', o: [['particles', 'Particles'], ['mesh', 'Surface (marching cubes)']] },
  { k: 'meshSmooth', l: 'Surface cell (× spacing)', t: 'n', min: 0.2, max: 1 },
];

function Box({ title, onRemove, children, testid }: { title: string; onRemove?: () => void; children: ReactNode; testid?: string }) {
  return (
    <div className="mb-2 rounded-md border border-line bg-page/60 px-2 py-1.5" data-testid={testid}>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[12px] font-bold text-ink">{title}</span>
        {onRemove && <button type="button" title="Remove" onClick={onRemove} className="rounded px-1 text-[13px] text-faint hover:bg-surface-3 hover:text-err">×</button>}
      </div>
      {children}
    </div>
  );
}

const B = ({ children, onClick, testid, active, title }: { children: ReactNode; onClick: () => void; testid?: string; active?: boolean; title?: string }) => (
  <button type="button" title={title} data-testid={testid} onClick={onClick} className={cx('rounded-md border px-2 py-1 text-[11.5px] font-bold', active ? 'border-accent bg-accent/25 text-ink' : 'border-line-strong bg-surface-2 text-muted hover:text-ink')}>{children}</button>
);

/** Assigns the selected vertices (Edit mode) to a vertex group (weight 1), creating it. */
export function assignSelectionToGroup(name = 'Pin') {
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === s.active);
  if (!o || !isMesh(o)) return fail('Select a mesh.');
  if (s.mode !== 'edit') return fail('Select the vertices in Edit mode first.');
  const verts = selVerts(o.mesh, s.sel, s.selectMode);
  if (!verts.size) return fail('No vertices selected.');
  const nv = o.mesh.v.length / 3;
  const g = new Float32Array(nv);
  const old = o.groups?.[name];
  if (old && old.length === nv) g.set(old);
  for (const v of verts) g[v] = 1;
  updateObject(o.id, { groups: { ...(o.groups ?? {}), [name]: g } }, 'Assign to vertex group');
  say(`${verts.size} vertices in group "${name}"`);
}

/** Destruction (Blender's Cell Fracture): splits the mesh into N convex rigid-body pieces. */
function FractureBox() {
  const [count, setCount] = useState(12);
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<unknown>) => { setBusy(true); void fn().finally(() => setBusy(false)); };
  return (
    <Box title="Destruction" testid="phys-fracture">
      <Row label="Cell count"><span className="w-[70px]" data-testid="phys-fracture-count"><NumberInput compact value={count} min={2} max={200} integer label="Cell count" onCommit={setCount} /></span></Row>
      <div className="flex flex-wrap gap-1 pt-1">
        <B testid="phys-fracture-run" onClick={() => run(() => fractureActive({ count, seed: 1, noise: 0.25 }))}>{busy ? 'Fracturing…' : 'Fracture'}</B>
        <B testid="phys-fracture-glass" onClick={() => run(() => glassShatterActive(count))}>Glass shatter</B>
        <B testid="phys-fracture-demolition" onClick={() => run(() => demolitionActive(count))}>Demolition</B>
      </div>
      <p className="m-0 pt-1 text-[11px] text-faint">Replaces this object with {count} active rigid-body pieces (exact outer surface, approximate interior cuts).</p>
    </Box>
  );
}

export function PhysicsPanel({ o }: { o: StudioObject }) {
  const doc = useStudio((s) => s.doc);
  const mode = useStudio((s) => s.mode);
  const baking = usePhysicsCache((s) => s.baking);
  usePhysicsCache((s) => s.version);
  const P = o.physics ?? {};
  const mesh = isMesh(o);
  const set = (patch: Partial<PhysicsSettings>, label = 'Physics') => {
    const physics: PhysicsSettings = { ...(objectById(o.id)?.physics ?? {}), ...patch };
    for (const k of Object.keys(physics) as Array<keyof PhysicsSettings>) if (physics[k] === undefined) delete physics[k];
    updateObject(o.id, { physics }, label);
  };
  const W = worldPhysics(doc);
  const info = cacheInfo(o.id);
  const setSys = (id: string, patch: Partial<ParticleSettings>) => set({ particles: (P.particles ?? []).map((p) => (p.id === id ? { ...p, ...patch } : p)) }, `Particles ${id}`);
  return (
    <div data-testid="physics-panel">
      <Panel title="Physics">
        <div className="flex flex-wrap gap-1">
          {mesh && <B testid="phys-add-rigid" active={!!P.rigid} onClick={() => set({ rigid: P.rigid ? undefined : { ...DEFAULT_RIGID } }, 'Rigid body')}>Rigid body</B>}
          <B testid="phys-add-constraint" active={!!P.constraint} onClick={() => set({ constraint: P.constraint ? undefined : { ...DEFAULT_CONSTRAINT } }, 'Rigid body constraint')}>Constraint</B>
          {mesh && <B testid="phys-add-cloth" active={!!P.cloth} onClick={() => (P.cloth ? set({ cloth: undefined }) : addCloth())}>Cloth</B>}
          {mesh && <B testid="phys-add-soft" active={!!P.soft} onClick={() => (P.soft ? set({ soft: undefined }) : addSoftBody())}>Soft body</B>}
          {mesh && <B testid="phys-add-collision" active={!!P.collision} onClick={() => (P.collision ? set({ collision: undefined }) : addCollision())}>Collision</B>}
          <B testid="phys-add-field" active={!!P.field} onClick={() => set({ field: P.field ? undefined : { ...DEFAULT_FIELD } }, 'Force field')}>Force field</B>
          {mesh && <B testid="phys-add-particles" onClick={() => addParticleSystem('emitter')}>+ Particles</B>}
          {mesh && <B testid="phys-add-hair" onClick={() => addParticleSystem('hair')}>+ Hair</B>}
          {mesh && (
            <select data-testid="phys-fluid" value={P.fluid?.role ?? ''} onChange={(e) => { const r = e.target.value; set({ fluid: r ? { role: r as 'domain', domain: { ...DEFAULT_DOMAIN, ...P.fluid?.domain }, inflowRate: P.fluid?.inflowRate ?? 4, inflowVelocity: P.fluid?.inflowVelocity ?? [0, 0, 0] } : undefined }, 'Fluid'); }} className={sel}>
              <option value="">Fluid: none</option>
              <option value="domain">Fluid: domain</option>
              <option value="fluid">Fluid: liquid</option>
              <option value="inflow">Fluid: inflow</option>
              <option value="effector">Fluid: effector</option>
            </select>
          )}
        </div>
      </Panel>
      <div className="px-3 pt-2">
        {P.rigid && <Box title="Rigid body" testid="phys-rigid" onRemove={() => set({ rigid: undefined })}><Form o={o} prefix="rigid" value={{ ...DEFAULT_RIGID, ...P.rigid }} fields={RIGID} onChange={(p) => set({ rigid: { ...DEFAULT_RIGID, ...P.rigid, ...p } }, 'Rigid body')} /></Box>}
        {P.constraint && <Box title="Rigid body constraint" testid="phys-constraint" onRemove={() => set({ constraint: undefined })}><Form o={o} prefix="con" value={{ ...DEFAULT_CONSTRAINT, ...P.constraint }} fields={CONSTRAINT} onChange={(p) => set({ constraint: { ...DEFAULT_CONSTRAINT, ...P.constraint, ...p } }, 'Constraint')} /></Box>}
        {P.cloth && (
          <Box title="Cloth" testid="phys-cloth" onRemove={() => set({ cloth: undefined })}>
            <Form o={o} prefix="cloth" value={{ ...DEFAULT_CLOTH, ...P.cloth }} fields={CLOTH} onChange={(p) => set({ cloth: { ...DEFAULT_CLOTH, ...P.cloth, ...p } }, 'Cloth')} />
            {mode === 'edit' && <div className="pt-1"><B testid="phys-assign-pin" onClick={() => { assignSelectionToGroup('Pin'); const x = objectById(o.id); if (x?.physics?.cloth) updateObject(o.id, { physics: { ...x.physics, cloth: { ...x.physics.cloth, pinGroup: 'Pin' } } }, 'Cloth'); }}>Pin selected vertices</B></div>}
          </Box>
        )}
        {P.soft && (
          <Box title="Soft body" testid="phys-soft" onRemove={() => set({ soft: undefined })}>
            <Form o={o} prefix="soft" value={{ ...DEFAULT_SOFT, ...P.soft }} fields={SOFT} onChange={(p) => set({ soft: { ...DEFAULT_SOFT, ...P.soft, ...p } }, 'Soft body')} />
            {mode === 'edit' && <div className="pt-1"><B onClick={() => { assignSelectionToGroup('Goal'); const x = objectById(o.id); if (x?.physics?.soft) updateObject(o.id, { physics: { ...x.physics, soft: { ...x.physics.soft, goalGroup: 'Goal' } } }, 'Soft body'); }}>Pin selected vertices (goal)</B></div>}
          </Box>
        )}
        {P.collision && <Box title="Collision" testid="phys-collision" onRemove={() => set({ collision: undefined })}><Form o={o} prefix="col" value={{ ...DEFAULT_COLLISION, ...P.collision }} fields={COLLISION} onChange={(p) => set({ collision: { ...DEFAULT_COLLISION, ...P.collision, ...p } }, 'Collision')} /></Box>}
        {P.field && <Box title="Force field" testid="phys-field" onRemove={() => set({ field: undefined })}><Form o={o} prefix="field" value={{ ...DEFAULT_FIELD, ...P.field }} fields={FIELD} onChange={(p) => set({ field: { ...DEFAULT_FIELD, ...P.field, ...p } }, 'Force field')} /></Box>}
        {(P.particles ?? []).map((p0) => {
          const p = sysOf(p0);
          return (
            <Box key={p.id} title={p.type === 'hair' ? `Hair: ${p.name}` : `Particles: ${p.name}`} testid={`phys-ps-${p.type}`} onRemove={() => set({ particles: (P.particles ?? []).filter((x) => x.id !== p.id) }, 'Remove particle system')}>
              <Form o={o} prefix={`ps-${p.type}`} value={p as unknown as Record<string, unknown>} fields={(p.type === 'hair' ? HAIR : EMITTER).filter((f) => f.k !== 'name')} onChange={(patch) => setSys(p.id, patch as Partial<ParticleSettings>)} />
              {p.type === 'hair' && (
                <div className="flex flex-wrap gap-1 pt-1">
                  <B testid="hair-to-mesh" onClick={() => hairToMesh(o.id, p.id)}>Convert to mesh</B>
                  <B onClick={exportHairCurves}>Export curves (.obj)</B>
                </div>
              )}
            </Box>
          );
        })}
        {P.fluid && (
          <Box title={`Fluid: ${P.fluid.role}`} testid="phys-fluid-box" onRemove={() => set({ fluid: undefined })}>
            {P.fluid.role === 'domain' && <Form o={o} prefix="dom" value={{ ...DEFAULT_DOMAIN, ...P.fluid.domain }} fields={DOMAIN} onChange={(p) => set({ fluid: { ...P.fluid!, domain: { ...DEFAULT_DOMAIN, ...P.fluid!.domain, ...p } } }, 'Fluid domain')} />}
            {P.fluid.role === 'inflow' && <Form o={o} prefix="inflow" value={P.fluid as unknown as Record<string, unknown>} fields={[{ k: 'inflowRate', l: 'Particles per frame', t: 'n', min: 0, max: 1000, int: true }, { k: 'inflowVelocity', l: 'Velocity (mm/s)', t: 'v3' }]} onChange={(p) => set({ fluid: { ...P.fluid!, ...p } }, 'Inflow')} />}
            {P.fluid.role === 'fluid' && <p className="m-0 text-[11.5px] text-muted">This mesh's volume is filled with liquid at the start frame (it must sit inside a domain).</p>}
            {P.fluid.role === 'effector' && <p className="m-0 text-[11.5px] text-muted">The liquid flows around this mesh.</p>}
            {P.fluid.role === 'domain' && <div className="pt-1"><B testid="fluid-to-mesh" onClick={() => fluidToMesh(o.id)}>Liquid → mesh (this frame)</B></div>}
          </Box>
        )}
        {o.armature && (
          <Box title="Ragdoll" testid="phys-ragdoll" onRemove={P.ragdoll ? removeRagdoll : undefined}>
            {P.ragdoll ? (
              <Form o={o} prefix="ragdoll" value={{ ...DEFAULT_RAGDOLL, ...P.ragdoll }} fields={RAGDOLL} onChange={(p) => set({ ragdoll: { ...DEFAULT_RAGDOLL, ...P.ragdoll, ...p } }, 'Ragdoll')} />
            ) : (
              <>
                <p className="m-0 pb-1 text-[11.5px] text-muted">Generates a capsule rigid body and joint for every bone, so the armature falls / reacts to physics.</p>
                <B testid="phys-ragdoll-add" onClick={addRagdoll}>Generate ragdoll</B>
              </>
            )}
          </Box>
        )}
        {mesh && P.rigid && (
          <Box title="Vehicle" testid="phys-vehicle" onRemove={P.vehicle ? removeVehicle : undefined}>
            {P.vehicle ? (
              <>
                <p className="m-0 pb-1 text-[11.5px] text-muted">Wheels: {P.vehicle.wheels.map((id) => doc.objects.find((x) => x.id === id)?.name ?? id).join(', ') || '(none)'}</p>
                <Form o={o} prefix="vehicle" value={{ ...DEFAULT_VEHICLE, ...P.vehicle }} fields={VEHICLE} onChange={(p) => set({ vehicle: { ...DEFAULT_VEHICLE, ...P.vehicle, ...p } }, 'Vehicle')} />
              </>
            ) : (
              <>
                <p className="m-0 pb-1 text-[11.5px] text-muted">Select the wheel objects, then this chassis last (active), and press Add.</p>
                <B testid="phys-vehicle-add" onClick={addVehicleFromSelection}>Add vehicle (wheels + this chassis)</B>
              </>
            )}
          </Box>
        )}
        {mesh && <FractureBox />}
        {!Object.keys(P).length && !o.armature && <p className="m-0 pb-2 text-[12px] text-muted">Turn on a physics type above. Simulations are baked over the timeline range, then play and render with it.</p>}
      </div>
      <Panel title="Cache">
        {info.length ? info.map((t) => <p key={t} className="m-0 text-[11.5px] text-muted" data-testid="phys-cache-info">{t}</p>) : <p className="m-0 text-[11.5px] text-faint">Nothing baked for this object.</p>}
        {baking && (
          <div className="my-1.5" data-testid="phys-progress">
            <div className="mb-0.5 flex justify-between text-[11px] text-muted"><span>{baking.label}</span><button type="button" onClick={cancelBake} className="text-err">Cancel</button></div>
            <div className="h-1.5 rounded bg-surface-3"><div className="h-full rounded bg-accent" style={{ width: `${Math.round(baking.progress * 100)}%` }} /></div>
          </div>
        )}
        <div className="flex flex-wrap gap-1 pt-1.5">
          <B testid="phys-bake" onClick={() => void bakeObject(o.id)}>Bake</B>
          <B testid="phys-free" onClick={() => freeObjectCache(o.id)}>Free</B>
          <B testid="phys-bake-all" onClick={() => void bakeAll()}>Bake all</B>
          <B testid="phys-free-all" onClick={freeAll}>Free all</B>
          <B testid="phys-rigid-keys" onClick={() => bakeRigidToKeyframes()}>Rigid → keyframes</B>
          <B testid="phys-drop" title="Drop the selected objects onto what is below them (and the floor)" onClick={() => void dropToFloor()}>Drop to floor</B>
          <B testid="phys-glb" onClick={() => void exportAnimatedGlb()}>Export animated GLB</B>
        </div>
      </Panel>
      <Panel title="Scene physics">
        <Row label="Gravity (m/s²)">
          <div className="grid w-[150px] grid-cols-3 gap-1">
            {[0, 1, 2].map((i) => <NumberInput key={i} compact value={W.gravity[i]!} min={-1000} max={1000} label={`Gravity ${'XYZ'[i]}`} onCommit={(x) => { const g = [...W.gravity] as [number, number, number]; g[i] = x; setWorldPhysics({ gravity: g }); }} />)}
          </div>
        </Row>
        <Row label="Substeps per frame"><span className="w-[80px]"><NumberInput compact value={W.substeps} min={1} max={200} integer label="Substeps" onCommit={(x) => setWorldPhysics({ substeps: x })} /></span></Row>
        <Row label="Solver iterations"><span className="w-[80px]"><NumberInput compact value={W.solverIterations} min={1} max={200} integer label="Solver iterations" onCommit={(x) => setWorldPhysics({ solverIterations: x })} /></span></Row>
        <Row label="Speed"><span className="w-[80px]"><NumberInput compact value={W.speed} min={0.01} max={100} label="Speed" onCommit={(x) => setWorldPhysics({ speed: x })} /></span></Row>
        <Row label="Simulation start / end">
          <span className="w-[56px]"><NumberInput compact value={W.frameStart ?? doc.timeline?.start ?? 1} min={-1e5} max={1e5} integer label="Simulation start" onCommit={(x) => setWorldPhysics({ frameStart: x })} /></span>
          <span className="w-[56px]"><NumberInput compact value={W.frameEnd ?? doc.timeline?.end ?? 120} min={-1e5} max={1e5} integer label="Simulation end" onCommit={(x) => setWorldPhysics({ frameEnd: x })} /></span>
        </Row>
        <Row label="Enabled"><SwitchInput checked={W.enabled} onChange={(x) => setWorldPhysics({ enabled: x })} label="Physics enabled" /></Row>
      </Panel>
    </div>
  );
}

export const newSystemId = () => sid('ps');
export const blankSystem = newParticleSystem;
