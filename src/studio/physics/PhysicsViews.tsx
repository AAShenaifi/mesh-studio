// Viewport display of simulations: particles (points or instanced objects), hair strands (lines),
// liquid (points or surface), force field glyphs and constraint links.
import { useEffect, useMemo } from 'react';
import { BufferGeometry, Color, DynamicDrawUsage, Euler, Float32BufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { useEvaluated, renderGeometry } from '../eval';
import { isMesh, timelineOf, useStudio } from '../store';
import type { StudioObject } from '../types';
import { fluidFrame, particleFrame, usePhysicsCache } from './cache';
import { fluidMesh } from './fluid';
import { hairAt, sysOf } from './particles';
import { DEFAULT_DOMAIN, type ParticleSettings } from './types';

function useFrame() {
  usePhysicsCache((s) => s.version);
  return useStudio((s) => timelineOf(s.doc).frame);
}

function Points({ pos, size, color }: { pos: Float32Array; size: number; color: string }) {
  const g = useMemo(() => {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
    return geo;
  }, [pos]);
  useEffect(() => () => g.dispose(), [g]);
  return (
    <points geometry={g} raycast={() => {}} frustumCulled={false}>
      <pointsMaterial color={color} size={Math.max(0.05, size)} sizeAttenuation />
    </points>
  );
}

function Instanced({ o, inst, sys }: { o: StudioObject; inst: StudioObject; sys: ParticleSettings }) {
  const frame = useFrame();
  const { mesh } = useEvaluated(inst, 'object');
  const color = useStudio((s) => s.doc.materials.find((m) => m.id === inst.materials[0])?.color ?? '#b9b4c8');
  const geo = useMemo(() => renderGeometry(mesh, inst.smooth, inst.autoSmooth, 1).geometry, [mesh, inst.smooth, inst.autoSmooth]);
  const pf = particleFrame(o.id, sys.id, frame);
  const cap = Math.max(1, sys.count);
  const im = useMemo(() => {
    const m = new InstancedMesh(geo, new MeshStandardMaterial({ color: new Color(color), roughness: 0.6 }), cap);
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    m.frustumCulled = false;
    return m;
  }, [geo, color, cap]);
  useEffect(() => () => { geo.dispose(); (im.material as MeshStandardMaterial).dispose(); im.dispose(); }, [geo, im]);
  useEffect(() => {
    const M = new Matrix4(), q = new Quaternion(), p = new Vector3(), sc = new Vector3();
    const n = Math.min(cap, pf?.n ?? 0);
    for (let k = 0; k < n; k++) {
      q.set(pf!.rot[k * 4]!, pf!.rot[k * 4 + 1]!, pf!.rot[k * 4 + 2]!, pf!.rot[k * 4 + 3]!);
      p.set(pf!.pos[k * 3]!, pf!.pos[k * 3 + 1]!, pf!.pos[k * 3 + 2]!);
      sc.set(...inst.scale).multiplyScalar(pf!.size[k]!);
      im.setMatrixAt(k, M.compose(p, q, sc));
    }
    im.count = n;
    im.instanceMatrix.needsUpdate = true;
  }, [pf, im, cap, inst.scale]);
  return <primitive object={im} raycast={() => {}} />;
}

function Emitter({ o, sys }: { o: StudioObject; sys: ParticleSettings }) {
  const frame = useFrame();
  const inst = useStudio((s) => (sys.render === 'object' ? s.doc.objects.find((x) => x.id === sys.instanceObject && isMesh(x)) : undefined));
  const color = useStudio((s) => s.doc.materials.find((m) => m.id === o.materials[0])?.color ?? '#ffd27a');
  if (sys.render === 'none') return null;
  if (inst) return <Instanced o={o} inst={inst} sys={sys} />;
  const pf = particleFrame(o.id, sys.id, frame);
  if (!pf || !pf.n) return null;
  return <Points pos={pf.pos} size={sys.size} color={color} />;
}

function Hair({ o, sys }: { o: StudioObject; sys: ParticleSettings }) {
  const frame = useFrame();
  const color = useStudio((s) => s.doc.materials.find((m) => m.id === o.materials[0])?.color ?? '#d9c7a8');
  const g = useMemo(() => {
    const h = hairAt(o, sys, frame);
    const segs: number[] = [];
    for (const st of [h.parents, h.children]) {
      for (let i = 0; i < st.count; i++) for (let k = 0; k < st.pts - 1; k++) {
        const q = (i * st.pts + k) * 3;
        segs.push(st.p[q]!, st.p[q + 1]!, st.p[q + 2]!, st.p[q + 3]!, st.p[q + 4]!, st.p[q + 5]!);
      }
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(segs, 3));
    return geo;
  }, [o, sys, frame]);
  useEffect(() => () => g.dispose(), [g]);
  return (
    <lineSegments geometry={g} raycast={() => {}} frustumCulled={false}>
      <lineBasicMaterial color={color} />
    </lineSegments>
  );
}

function Liquid({ o }: { o: StudioObject }) {
  const frame = useFrame();
  const D = { ...DEFAULT_DOMAIN, ...o.physics?.fluid?.domain };
  const color = useStudio((s) => s.doc.materials.find((m) => m.id === o.materials[0])?.color ?? '#4aa3ff');
  const pts = fluidFrame(o.id, frame);
  const surface = useMemo(() => (D.display === 'mesh' && pts ? fluidMesh(o.id, frame, D.meshSmooth) : null), [D.display, D.meshSmooth, pts, o.id, frame]);
  const geo = useMemo(() => (surface && surface.v.length ? renderGeometry(surface, true, 0, 1).geometry : null), [surface]);
  useEffect(() => () => geo?.dispose(), [geo]);
  if (!pts) return null;
  if (geo) return <mesh geometry={geo} raycast={() => {}}><meshStandardMaterial color={'#4aa3ff'} roughness={0.15} metalness={0} transparent opacity={0.85} /></mesh>;
  const t = o.mesh.v;
  let span = 0;
  for (let i = 0; i < t.length; i += 3) for (let a = 0; a < 3; a++) span = Math.max(span, Math.abs(t[i + a]!));
  return <Points pos={pts} size={((span * 2 * Math.max(...o.scale)) / Math.max(4, D.resolution)) * 0.8} color={color === '#b9b4c8' ? '#4aa3ff' : color} />;
}

/** Wind arrow / vortex ring / force sphere drawn at field objects; dashed line for constraints. */
function Glyphs() {
  const objects = useStudio((s) => s.doc.objects);
  const g = useMemo(() => {
    const p: number[] = [];
    for (const o of objects) {
      const f = o.physics?.field;
      const c = o.physics?.constraint;
      if (f) {
        const m = new Matrix4().compose(new Vector3(...o.position), new Quaternion().setFromEuler(new Euler(...o.rotation, "XYZ")), new Vector3(1, 1, 1));
        const pt = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(m);
        const seg = (a: Vector3, b: Vector3) => p.push(a.x, a.y, a.z, b.x, b.y, b.z);
        if (f.type === 'wind') { seg(pt(0, 0, 0), pt(0, 0, 14)); seg(pt(0, 0, 14), pt(2, 0, 10)); seg(pt(0, 0, 14), pt(-2, 0, 10)); for (let i = 0; i < 3; i++) { const r = 4 + i * 2; for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2, b = ((k + 1) / 16) * Math.PI * 2; seg(pt(Math.cos(a) * r, Math.sin(a) * r, i * 3), pt(Math.cos(b) * r, Math.sin(b) * r, i * 3)); } } }
        else if (f.type === 'vortex') { for (let k = 0; k < 48; k++) { const a = (k / 16) * Math.PI * 2, b = ((k + 1) / 16) * Math.PI * 2, ra = 2 + k * 0.2, rb = 2 + (k + 1) * 0.2; seg(pt(Math.cos(a) * ra, Math.sin(a) * ra, 0), pt(Math.cos(b) * rb, Math.sin(b) * rb, 0)); } }
        else { for (let k = 0; k < 24; k++) { const a = (k / 24) * Math.PI * 2, b = ((k + 1) / 24) * Math.PI * 2; for (const r of [5, 9]) { seg(pt(Math.cos(a) * r, Math.sin(a) * r, 0), pt(Math.cos(b) * r, Math.sin(b) * r, 0)); seg(pt(Math.cos(a) * r, 0, Math.sin(a) * r), pt(Math.cos(b) * r, 0, Math.sin(b) * r)); } } }
        if (f.maxDistance > 0) for (let k = 0; k < 48; k++) { const a = (k / 48) * Math.PI * 2, b = ((k + 1) / 48) * Math.PI * 2; seg(pt(Math.cos(a) * f.maxDistance, Math.sin(a) * f.maxDistance, 0), pt(Math.cos(b) * f.maxDistance, Math.sin(b) * f.maxDistance, 0)); }
      }
      if (c) {
        for (const id of [c.object1, c.object2]) {
          const t = objects.find((x) => x.id === id);
          if (t) p.push(...o.position, ...t.position);
        }
      }
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(p, 3));
    return geo;
  }, [objects]);
  useEffect(() => () => g.dispose(), [g]);
  return (
    <lineSegments geometry={g} raycast={() => {}} frustumCulled={false}>
      <lineBasicMaterial color="#8fd0ff" transparent opacity={0.8} depthTest={false} />
    </lineSegments>
  );
}

export function PhysicsViews() {
  const objects = useStudio((s) => s.doc.objects);
  return (
    <group>
      <Glyphs />
      {objects.filter((o) => o.visible && isMesh(o)).map((o) => (
        <group key={o.id}>
          {(o.physics?.particles ?? []).map((p) => {
            const s = sysOf(p);
            return s.type === 'hair' ? <Hair key={p.id} o={o} sys={s} /> : <Emitter key={p.id} o={o} sys={s} />;
          })}
          {o.physics?.fluid?.role === 'domain' && <Liquid o={o} />}
        </group>
      ))}
    </group>
  );
}
