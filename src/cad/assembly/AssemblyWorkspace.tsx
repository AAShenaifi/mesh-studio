import { useEffect, useMemo, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { GizmoHelper, GizmoViewport, OrbitControls } from '@react-three/drei';
import { BufferGeometry, Camera, DoubleSide, Float32BufferAttribute, Quaternion, Raycaster, Uint32BufferAttribute, Vector2, Vector3 } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import { Button } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { saveBlob } from '../../features/export/writers';
import { massOf, materialById } from '../../materials';
import { useCadStore } from '../cadStore';
import type { BodyMesh, Vec3 } from '../types';
import {
  addInstance, addMate, addPart, ensureAsmBuilt, MATE_LABEL, removeInstance, removeMate, removePart,
  syncPartFromStudio, toggleSuppressInstance, updateInstance, updateMate, useAsm, type MeasurePick,
} from './store';
import { explodeOffsets, mateFields, solveAssembly } from './solve';
import { beginDrag, dragTo, setMateValue, type DragState, type Ray3 } from './drag';
import { useMotionAsm } from './motion';
import { MotionPanel } from './MotionPanel';
import { ClashPanel, ExplodeStepsPanel, MateLimits, PatternPanel, RelationsPanel } from './AsmPanels';
import type { Connector, MateField, MateType, Pose } from './types';
import { asmCompile, AsmInspectPanel, AsmSectionCaps, useAsmClip, useAsmInspect } from './AsmInspect';
import { partCentre } from './world';

const MATES: Array<{ type: MateType; label: string; hint: string }> = [
  { type: 'fastened', label: MATE_LABEL.fastened, hint: 'Locks two parts together (0 DOF)' },
  { type: 'coincident', label: MATE_LABEL.coincident, hint: 'Coincident planes or collinear axes' },
  { type: 'concentric', label: MATE_LABEL.concentric, hint: 'Aligns cylinder / hole axes (spin + slide)' },
  { type: 'revolute', label: MATE_LABEL.revolute, hint: 'Spins about the axis (hinge, wheel)' },
  { type: 'slider', label: MATE_LABEL.slider, hint: 'Slides along the axis (prismatic)' },
  { type: 'cylindrical', label: MATE_LABEL.cylindrical, hint: 'Spins and slides on one axis' },
  { type: 'planar', label: MATE_LABEL.planar, hint: 'Slides over a flat face' },
  { type: 'parallel', label: MATE_LABEL.parallel, hint: 'Lines two directions up (orientation only)' },
  { type: 'perpendicular', label: MATE_LABEL.perpendicular, hint: 'Keeps two directions at 90°' },
  { type: 'distance', label: MATE_LABEL.distance, hint: 'Maintains a fixed distance between faces or axes' },
  { type: 'angle', label: MATE_LABEL.angle, hint: 'Maintains a fixed angle between faces or axes' },
  { type: 'ball', label: MATE_LABEL.ball, hint: 'Spherical joint: locks 3D point, free rotation' },
];

function useSolved() {
  const asm = useMotionAsm();
  const builds = useAsm((s) => s.builds);
  const explode = useAsm((s) => s.explode);
  const stepProgress = useAsm((s) => s.stepProgress);
  return useMemo(() => {
    const res = solveAssembly(asm);
    const steps = explodeOffsets(asm, stepProgress);
    // exploded view: push every active part away from the middle of the assembly
    const centres = asm.instances.filter((i) => !i.suppressed).map((i) => {
      const part = asm.parts.find((p) => p.id === i.partId);
      const c = partCentre(builds[i.partId]?.bodies ?? []);
      const p = res.poses[i.id]!;
      const w = new Vector3(...c).applyQuaternion(new Quaternion(...p.q)).add(new Vector3(...p.pos));
      return { id: i.id, c: w, part, hidden: !!i.hidden };
    });
    const mid = centres.reduce((a, x) => a.add(x.c), new Vector3()).multiplyScalar(1 / Math.max(1, centres.length));
    const shift: Record<string, Vector3> = {};
    const trails: Array<[Vector3, Vector3]> = [];
    const explodeSteps = asm.explodeSteps ?? [];
    for (const x of centres) {
      const rad = x.c.clone().sub(mid).multiplyScalar(explode);
      shift[x.id] = rad.clone();
      const st = steps[x.id];
      if (st) shift[x.id]!.add(new Vector3(st[0], st[1], st[2]));
      if (x.hidden) continue;
      const cur = x.c.clone();
      if (explode > 0 && rad.length() > 1e-3) {
        const next = cur.clone().add(rad);
        trails.push([cur.clone(), next]);
        cur.copy(next);
      }
      if (stepProgress > 0) {
        explodeSteps.forEach((step, idx) => {
          const u = Math.max(0, Math.min(1, stepProgress - idx));
          if (u <= 0 || !step.insts.includes(x.id)) return;
          const l = Math.hypot(step.dir[0], step.dir[1], step.dir[2]) || 1;
          const delta = new Vector3((step.dir[0] / l) * step.dist * u, (step.dir[1] / l) * step.dist * u, (step.dir[2] / l) * step.dist * u);
          if (delta.length() > 1e-3) {
            const next = cur.clone().add(delta);
            trails.push([cur.clone(), next]);
            cur.copy(next);
          }
        });
      }
    }
    return { ...res, shift, mid, trails };
  }, [asm, builds, explode, stepProgress]);
}

function connectorOf(body: BodyMesh, faceId: number, inst: string): Connector | null {
  const f = body.faces[faceId];
  if (!f) return null;
  if (f.axis) return { inst, kind: 'axis', origin: f.axis.point, dir: f.axis.dir };
  if (f.type !== 'PLANE') return null;
  return { inst, kind: 'plane', origin: f.center, dir: f.normal };
}

function measurePickOf(
  body: BodyMesh,
  faceId: number,
  instId: string,
  instName: string,
  pose: Pose,
  shift: Vector3 | undefined,
  hitPoint: Vector3,
): MeasurePick | null {
  const f = body.faces[faceId];
  if (!f) return null;
  const q = new Quaternion(...pose.q);
  const t = new Vector3(pose.pos[0] + (shift?.x ?? 0), pose.pos[1] + (shift?.y ?? 0), pose.pos[2] + (shift?.z ?? 0));
  const xformPt = (p: Vec3): Vec3 => {
    const v = new Vector3(p[0], p[1], p[2]).applyQuaternion(q).add(t);
    return [v.x, v.y, v.z];
  };
  const xformDir = (d: Vec3): Vec3 => {
    const v = new Vector3(d[0], d[1], d[2]).applyQuaternion(q).normalize();
    return [v.x, v.y, v.z];
  };
  const center = xformPt(f.center);
  const normal = xformDir(f.normal);
  const axis = f.axis ? { point: xformPt(f.axis.point), dir: xformDir(f.axis.dir), radius: f.axis.radius } : undefined;
  const grp = body.faceGroups.find((g) => g.faceId === faceId);
  const pts: Vec3[] = [center];
  if (grp && grp.count > 0) {
    const seen = new Set<number>();
    const stride = Math.max(1, Math.floor(grp.count / 160));
    for (let i = grp.start; i < grp.start + grp.count; i += stride) {
      const vi = body.triangles[i]!;
      if (seen.has(vi)) continue;
      seen.add(vi);
      const o = vi * 3;
      pts.push(xformPt([body.vertices[o]!, body.vertices[o + 1]!, body.vertices[o + 2]!]));
    }
  }
  return {
    instId,
    instName,
    faceId,
    faceType: f.type,
    area: f.area,
    center,
    normal,
    hit: [hitPoint.x, hitPoint.y, hitPoint.z],
    axis,
    pts,
  };
}

function computeMeasure(picks: MeasurePick[]) {
  if (picks.length === 0) return null;
  if (picks.length === 1) {
    const p1 = picks[0]!;
    return {
      mode: 'single' as const,
      p1,
      diam1: p1.axis ? p1.axis.radius * 2 : undefined,
      line: null as [Vec3, Vec3] | null,
    };
  }
  const [p1, p2] = [picks[0]!, picks[1]!];
  const c1 = new Vector3(...p1.center);
  const c2 = new Vector3(...p2.center);
  const dc = c2.clone().sub(c1);
  const centerDist = dc.length();
  const d1 = new Vector3(...(p1.axis ? p1.axis.dir : p1.normal)).normalize();
  const d2 = new Vector3(...(p2.axis ? p2.axis.dir : p2.normal)).normalize();
  const cosAng = Math.max(-1, Math.min(1, d1.dot(d2)));
  const angleDeg = (Math.acos(cosAng) * 180) / Math.PI;

  let minDist = centerDist;
  let bestA: Vec3 = p1.center;
  let bestB: Vec3 = p2.center;

  if (p1.faceType === 'PLANE' && p2.faceType === 'PLANE' && Math.abs(cosAng) > 0.9999) {
    const signed = dc.dot(d1);
    minDist = Math.abs(signed);
    const proj = c1.clone().addScaledVector(d1, signed);
    bestA = p1.center;
    bestB = [proj.x, proj.y, proj.z];
  } else {
    let bestSq = Infinity;
    for (const a of p1.pts) {
      for (const b of p2.pts) {
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        const sq = dx * dx + dy * dy + dz * dz;
        if (sq < bestSq) {
          bestSq = sq;
          bestA = a;
          bestB = b;
        }
      }
    }
    minDist = Math.sqrt(bestSq);
  }

  return {
    mode: 'pair' as const,
    p1,
    p2,
    minDist,
    centerDist,
    dx: dc.x,
    dy: dc.y,
    dz: dc.z,
    angleDeg,
    diam1: p1.axis ? p1.axis.radius * 2 : undefined,
    diam2: p2.axis ? p2.axis.radius * 2 : undefined,
    line: [bestA, bestB] as [Vec3, Vec3],
  };
}

function InstanceBody({ instId, partId, body, index, solved }: { instId: string; partId: string; body: BodyMesh; index: number; solved: ReturnType<typeof useSolved> }) {
  const selected = useAsm((s) => s.selected === instId);
  const pick = useAsm((s) => s.pick);
  const measureMode = useAsm((s) => s.measureMode);
  const clash = useAsm((s) => s.clash);
  const part = useAsm((s) => s.asm.parts.find((p) => p.id === partId));
  const inst = useAsm((s) => s.asm.instances.find((i) => i.id === instId));
  const [hover, setHover] = useState(-1);
  const triFace = useMemo(() => {
    const out = new Int32Array(body.triangles.length / 3).fill(-1);
    for (const g of body.faceGroups) for (let t = g.start / 3; t < (g.start + g.count) / 3; t++) out[t] = g.faceId;
    return out;
  }, [body]);
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(body.vertices, 3));
    g.setAttribute('normal', new Float32BufferAttribute(body.normals, 3));
    const col = new Float32Array(body.vertices.length).fill(1);
    g.setAttribute('color', new Float32BufferAttribute(col, 3));
    g.setIndex(new Uint32BufferAttribute(body.triangles, 1));
    return g;
  }, [body]);
  const edges = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(body.lines, 3));
    return g;
  }, [body]);
  useEffect(() => () => { geometry.dispose(); edges.dispose(); }, [geometry, edges]);
  // paint: part colour, hovered face (when picking) lighter
  useEffect(() => {
    const base = [(parseInt((part?.doc.color ?? '#9a6bba').slice(1, 3), 16)) / 255, parseInt((part?.doc.color ?? '#9a6bba').slice(3, 5), 16) / 255, parseInt((part?.doc.color ?? '#9a6bba').slice(5, 7), 16) / 255];
    const col = geometry.getAttribute('color') as Float32BufferAttribute;
    for (const g of body.faceGroups) {
      const hot = hover === g.faceId && (!!pick || measureMode);
      for (let i = g.start; i < g.start + g.count; i++) {
        const v = body.triangles[i]!;
        if (hot) col.setXYZ(v, measureMode ? 0.13 : 1, measureMode ? 0.83 : 0.82, measureMode ? 0.93 : 0.4);
        else col.setXYZ(v, base[0]!, base[1]!, base[2]!);
      }
    }
    col.needsUpdate = true;
  }, [geometry, body, part, hover, pick, measureMode]);

  const clip = useAsmClip(instId);
  const look = useAsmInspect((x) => x.analysis);
  const pose = solved.poses[instId];
  const sh = solved.shift[instId];
  if (!pose || inst?.hidden || inst?.suppressed) return null;
  const faceAt = (e: { faceIndex?: number | null }) => (e.faceIndex !== undefined && e.faceIndex !== null ? triFace[e.faceIndex] ?? -1 : -1);
  const clashing = clash?.pairs.some((p) => p.volume > 0 && (p.a === instId || p.b === instId));
  const clearing = !clashing && clash?.pairs.some((p) => p.volume === 0 && !p.error && (p.a === instId || p.b === instId));
  const hasClash = !!clash?.pairs.length;
  return (
    <group position={[pose.pos[0] + (sh?.x ?? 0), pose.pos[1] + (sh?.y ?? 0), pose.pos[2] + (sh?.z ?? 0)]} quaternion={pose.q} name={`asm-${instId}-${index}`}>
      <mesh
        geometry={geometry}
        onPointerMove={(e) => { e.stopPropagation(); setHover(faceAt(e)); }}
        onPointerOut={() => setHover(-1)}
        onPointerDown={(e) => {
          const st = useAsm.getState();
          if (e.button !== 0 || st.pick || st.measureMode || clip.some((p) => p.distanceToPoint(e.point) < -1e-6)) return;
          e.stopPropagation();
          startDrag(instId, e.ray, e.point, e.camera, (e.nativeEvent.target as HTMLElement) ?? null, e.shiftKey);
        }}
        onClick={(e) => {
          if (e.delta > 4 || clip.some((p) => p.distanceToPoint(e.point) < -1e-6)) return;
          e.stopPropagation();
          const st = useAsm.getState();
          if (st.measureMode) {
            const mp = measurePickOf(body, faceAt(e), instId, inst?.name ?? instId, pose, sh, e.point);
            if (!mp) return;
            useAsm.setState({ measurePicks: st.measurePicks.length >= 2 ? [mp] : [...st.measurePicks, mp] });
          } else if (st.pick) {
            const c = connectorOf(body, faceAt(e), instId);
            if (!c) return;
            if (!st.pick.a) useAsm.setState({ pick: { ...st.pick, a: c } });
            else if (st.pick.a.inst !== instId) addMate(st.pick.type, st.pick.a, c);
          } else useAsm.setState({ selected: instId, selectedMate: null });
        }}
      >
        <meshStandardMaterial key={`${look}-${hasClash ? 1 : 0}`} clippingPlanes={clip} {...(look === 'none' ? {} : { onBeforeCompile: asmCompile(look), customProgramCacheKey: () => `asm-${look}` })} vertexColors roughness={0.45} metalness={0.08} side={DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} emissive={clashing ? '#ff2a2a' : clearing ? '#ffb703' : selected ? '#7a4bd0' : '#000000'} emissiveIntensity={clashing ? 0.45 : clearing ? 0.25 : selected ? 0.35 : 0} transparent={hasClash} opacity={hasClash ? 0.55 : 1} />
      </mesh>
      <lineSegments geometry={edges}>
        <lineBasicMaterial color={selected ? '#ffd166' : '#14101a'} clippingPlanes={clip} />
      </lineSegments>
    </group>
  );
}

// ---------------------------------------------------------------- drag to move
const rig: { controls: OrbitControlsImpl | null; dom: HTMLElement | null; camera: Camera | null } = { controls: null, dom: null, camera: null };
function DragRig() {
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  rig.controls = controls;
  rig.dom = gl.domElement;
  rig.camera = camera;
  return null;
}
/** Client (page) coordinates of a world point in the assembly viewport (tests, overlays). */
export function asmToScreen(p: [number, number, number]): [number, number] | null {
  if (!rig.camera || !rig.dom) return null;
  const v = new Vector3(...p).project(rig.camera);
  const r = rig.dom.getBoundingClientRect();
  return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height];
}
const rayOf = (r: { origin: Vector3; direction: Vector3 }): Ray3 => ({ origin: [r.origin.x, r.origin.y, r.origin.z], dir: [r.direction.x, r.direction.y, r.direction.z] });
function startDrag(instId: string, ray: { origin: Vector3; direction: Vector3 }, point: Vector3, camera: Camera, _target: HTMLElement | null, slide: boolean) {
  const s = useAsm.getState();
  const asm = s.asm;
  const solved = solveAssembly(asm);
  const view = new Vector3();
  camera.getWorldDirection(view);
  const st: DragState = beginDrag(asm, solved, instId, rayOf(ray), [point.x, point.y, point.z], { slide, viewDir: [view.x, view.y, view.z] });
  useAsm.setState({ selected: instId, selectedMate: null });
  if (st.kind === 'none') { useAsm.setState({ dragMsg: st.reason ?? '' }); return; }
  const dom = rig.dom;
  if (!dom) return;
  if (rig.controls) rig.controls.enabled = false;
  const rc = new Raycaster();
  const ndc = new Vector2();
  let moved = false;
  const move = (ev: PointerEvent) => {
    const r = dom.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    rc.setFromCamera(ndc, camera);
    const next = dragTo(st, rayOf(rc.ray));
    moved = true;
    const res = solveAssembly(next);
    const m = st.mate ? next.mates.find((x) => x.id === st.mate) : undefined;
    const v = m && st.field ? res.values[m.id]![st.field] : 0;
    useAsm.setState({ asm: next, dragMsg: m && st.field ? `${m.name}: ${st.field === 'angle' ? `${v.toFixed(1)}°` : `${v.toFixed(2)} mm`}${res.atLimit.includes(m.id) || (m.limits && ((st.field === 'angle' && (v === m.limits.angleMin || v === m.limits.angleMax)) || (st.field === 'offset' && (v === m.limits.offsetMin || v === m.limits.offsetMax)))) ? ' (at limit)' : ''}` : m?.type === 'planar' ? `${m.name}: sliding in plane` : 'Moving' });
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    if (rig.controls) rig.controls.enabled = true;
    if (moved) useAsm.setState((x) => ({ past: [...x.past, st.asm0].slice(-60), future: [] }));
    window.setTimeout(() => useAsm.setState({ dragMsg: '' }), 1200);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function Trails({ solved }: { solved: ReturnType<typeof useSolved> }) {
  const show = useAsm((s) => s.showTrails);
  const geo = useMemo(() => {
    const g = new BufferGeometry();
    const a: number[] = [];
    for (const [p, q] of solved.trails) if (p.distanceTo(q) > 1e-3) a.push(p.x, p.y, p.z, q.x, q.y, q.z);
    g.setAttribute('position', new Float32BufferAttribute(a, 3));
    return g;
  }, [solved]);
  useEffect(() => () => geo.dispose(), [geo]);
  if (!show || !solved.trails.length) return null;
  return <lineSegments geometry={geo} onUpdate={(l) => l.computeLineDistances()} name="asm-trails"><lineDashedMaterial color="#ffd166" dashSize={2} gapSize={1.5} /></lineSegments>;
}

function ClashMeshes() {
  const clash = useAsm((s) => s.clash);
  const geos = useMemo(() => (clash?.pairs ?? []).filter((p) => p.mesh && p.mesh.length).map((p) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(p.mesh!, 3));
    g.computeVertexNormals();
    return g;
  }), [clash]);
  const clearancePairs = useMemo(
    () => (clash?.pairs ?? []).filter((p): p is typeof p & { points: [Vec3, Vec3] } => p.volume === 0 && !p.error && !!p.points),
    [clash],
  );
  const clearanceLineGeo = useMemo(() => {
    const g = new BufferGeometry();
    const coords: number[] = [];
    for (const p of clearancePairs) {
      const [a, b] = p.points;
      coords.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    g.setAttribute('position', new Float32BufferAttribute(coords, 3));
    return g;
  }, [clearancePairs]);
  useEffect(() => () => geos.forEach((g) => g.dispose()), [geos]);
  useEffect(() => () => clearanceLineGeo.dispose(), [clearanceLineGeo]);
  return (
    <>
      {geos.map((g, i) => (
        <mesh key={`vol-${i}`} geometry={g} name="asm-clash-volume" renderOrder={5}>
          <meshBasicMaterial color="#ff2a2a" depthTest={false} transparent opacity={0.85} side={DoubleSide} />
        </mesh>
      ))}
      {clearancePairs.length > 0 && (
        <lineSegments geometry={clearanceLineGeo} name="asm-clearance-lines" renderOrder={6}>
          <lineBasicMaterial color="#ffb703" depthTest={false} />
        </lineSegments>
      )}
      {clearancePairs.map((p, i) => {
        const [a, b] = p.points;
        const r = Math.max(0.6, Math.min(1.6, p.distance * 0.15));
        return (
          <group key={`clr-${i}`} name="asm-clearance-dots">
            <mesh position={a} renderOrder={7}>
              <sphereGeometry args={[r, 12, 12]} />
              <meshBasicMaterial color="#ffd166" depthTest={false} />
            </mesh>
            <mesh position={b} renderOrder={7}>
              <sphereGeometry args={[r, 12, 12]} />
              <meshBasicMaterial color="#ffd166" depthTest={false} />
            </mesh>
          </group>
        );
      })}
    </>
  );
}

function MeasureOverlay() {
  const picks = useAsm((s) => s.measurePicks);
  const measureMode = useAsm((s) => s.measureMode);
  const result = useMemo(() => computeMeasure(picks), [picks]);
  const lineGeo = useMemo(() => {
    const g = new BufferGeometry();
    if (result?.line) {
      const [a, b] = result.line;
      g.setAttribute('position', new Float32BufferAttribute([a[0], a[1], a[2], b[0], b[1], b[2]], 3));
    } else {
      g.setAttribute('position', new Float32BufferAttribute([], 3));
    }
    return g;
  }, [result]);
  useEffect(() => () => lineGeo.dispose(), [lineGeo]);
  if (!measureMode || !result) return null;
  const dots: Vec3[] = result.line ? [result.line[0], result.line[1]] : [result.p1.center];
  return (
    <group name="asm-measure-overlay">
      {result.line && (
        <lineSegments geometry={lineGeo} renderOrder={8}>
          <lineBasicMaterial color="#22d3ee" depthTest={false} />
        </lineSegments>
      )}
      {dots.map((pt, i) => (
        <mesh key={i} position={pt} renderOrder={9}>
          <sphereGeometry args={[1.1, 14, 14]} />
          <meshBasicMaterial color="#22d3ee" depthTest={false} />
        </mesh>
      ))}
    </group>
  );
}

function MeasureHud() {
  const measureMode = useAsm((s) => s.measureMode);
  const picks = useAsm((s) => s.measurePicks);
  const res = useMemo(() => computeMeasure(picks), [picks]);
  if (!measureMode) return null;
  return (
    <div
      className="pointer-events-auto absolute left-3 top-14 z-10 w-[260px] rounded-[9px] border border-cyan-400/50 bg-surface/95 p-2.5 text-[11.5px] shadow-lg backdrop-blur"
      data-testid="asm-measure-hud"
    >
      <div className="mb-1.5 flex items-center justify-between">
        <span className="font-extrabold uppercase tracking-[0.8px] text-cyan-300">Measure</span>
        <div className="flex items-center gap-1.5">
          {picks.length > 0 && (
            <button type="button" className="text-[11px] font-bold text-muted hover:text-ink" onClick={() => useAsm.setState({ measurePicks: [] })}>
              Clear
            </button>
          )}
          <button type="button" aria-label="Close measure" className="text-muted hover:text-ink" onClick={() => useAsm.setState({ measureMode: false, measurePicks: [] })}>
            ×
          </button>
        </div>
      </div>
      {!res && <p className="m-0 text-muted">Click 1 or 2 faces to inspect geometry and distances.</p>}
      {res?.mode === 'single' && (
        <div className="flex flex-col gap-0.5 font-mono text-[11px]">
          <div className="font-sans text-ink">{res.p1.instName} · {res.p1.faceType}</div>
          <div className="flex justify-between"><span className="text-muted">Area</span><span>{res.p1.area.toFixed(2)} mm²</span></div>
          <div className="flex justify-between"><span className="text-muted">Center</span><span>{res.p1.center.map((v) => v.toFixed(1)).join(', ')}</span></div>
          {res.diam1 !== undefined && (
            <div className="flex justify-between text-cyan-300"><span>Cylinder Ø</span><span>{res.diam1.toFixed(3)} mm</span></div>
          )}
          <p className="m-0 mt-1 font-sans text-[10.5px] text-faint">Click a second face to measure distance &amp; angle.</p>
        </div>
      )}
      {res?.mode === 'pair' && (
        <div className="flex flex-col gap-0.5 font-mono text-[11px]">
          <div className="truncate font-sans text-ink">{res.p1.instName} ↔ {res.p2.instName}</div>
          <div className="flex justify-between text-cyan-300 font-bold"><span>Min distance</span><span>{res.minDist.toFixed(3)} mm</span></div>
          <div className="flex justify-between"><span className="text-muted">Center-to-center</span><span>{res.centerDist.toFixed(3)} mm</span></div>
          <div className="flex justify-between"><span className="text-muted">ΔX / ΔY / ΔZ</span><span>{res.dx.toFixed(2)} / {res.dy.toFixed(2)} / {res.dz.toFixed(2)}</span></div>
          <div className="flex justify-between"><span className="text-muted">Angle</span><span>{res.angleDeg.toFixed(2)}°</span></div>
          {res.diam1 !== undefined && <div className="flex justify-between"><span className="text-muted">Face 1 Ø</span><span>{res.diam1.toFixed(3)} mm</span></div>}
          {res.diam2 !== undefined && <div className="flex justify-between"><span className="text-muted">Face 2 Ø</span><span>{res.diam2.toFixed(3)} mm</span></div>}
        </div>
      )}
    </div>
  );
}

function FitRig({ solved }: { solved: ReturnType<typeof useSolved> }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const seq = useAsm((s) => s.fit);
  const builds = useAsm((s) => s.builds);
  const n = useAsm((s) => s.asm.instances.length);
  useFrame(() => undefined);
  useEffect(() => {
    if (!controls) return;
    const asm = useAsm.getState().asm;
    const pts: Vector3[] = [];
    for (const i of asm.instances) {
      if (i.suppressed) continue;
      const p = solved.poses[i.id];
      const b = builds[i.partId];
      if (!p || !b) continue;
      for (const body of b.bodies) for (const x of [body.bbox[0], body.bbox[1]]) for (const y of [body.bbox[0][1], body.bbox[1][1]]) pts.push(new Vector3(x[0], y, x[2]).applyQuaternion(new Quaternion(...p.q)).add(new Vector3(...p.pos)));
    }
    let c = new Vector3(), r = 40;
    if (pts.length) {
      const lo = pts[0]!.clone(), hi = pts[0]!.clone();
      for (const q of pts) { lo.min(q); hi.max(q); }
      c = lo.clone().add(hi).multiplyScalar(0.5);
      r = Math.max(30, hi.distanceTo(lo) / 2);
    }
    camera.position.copy(c.clone().add(new Vector3(0.75, -1, 0.8).normalize().multiplyScalar(r * 3.2)));
    camera.up.set(0, 0, 1);
    camera.near = r / 100;
    camera.far = r * 400;
    camera.updateProjectionMatrix();
    controls.target.copy(c);
    controls.update();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq, controls, n, Object.keys(builds).length]);
  return null;
}

function AsmView({ solved }: { solved: ReturnType<typeof useSolved> }) {
  const asm = useAsm((s) => s.asm);
  const builds = useAsm((s) => s.builds);
  return (
    <Canvas
      onCreated={({ gl }) => { gl.localClippingEnabled = true; }}
      className="!absolute inset-0"
      dpr={[1, 2]}
      gl={{ antialias: true, preserveDrawingBuffer: true }}
      camera={{ fov: 35, near: 0.1, far: 50000, position: [90, -120, 100], up: [0, 0, 1] }}
      onPointerMissed={(e) => { if (e.type === 'click' && !useAsm.getState().pick) useAsm.setState({ selected: null }); }}
      data-testid="asm-canvas"
    >
      <color attach="background" args={['#120d18']} />
      <hemisphereLight args={['#ffffff', '#2a2233', 1.3]} position={[0, 0, 1]} />
      <directionalLight intensity={1.6} position={[1, -1.5, 2.2]} />
      <directionalLight intensity={0.55} position={[-1.6, -0.6, 0.6]} />
      <gridHelper args={[400, 40, '#4a3d5c', '#2a2233']} rotation={[Math.PI / 2, 0, 0]} />
      {asm.instances.map((i) => builds[i.partId]?.bodies.map((b, k) => <InstanceBody key={`${i.id}-${k}`} instId={i.id} partId={i.partId} body={b} index={k} solved={solved} />))}
      <OrbitControls makeDefault enableDamping={false} screenSpacePanning />
      <DragRig />
      <Trails solved={solved} />
      <ClashMeshes />
      <MeasureOverlay />
      <AsmSectionCaps solved={solved} />
      <FitRig solved={solved} />
      <GizmoHelper alignment="bottom-right" margin={[64, 64]}>
        <GizmoViewport axisColors={['#ff8a8a', '#8dde8d', '#8ab8ff']} labelColor="#0e0a13" />
      </GizmoHelper>
    </Canvas>
  );
}

const num = 'w-[62px] rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px]';

function Num({ value, onChange, step = 1, testid }: { value: number; onChange: (v: number) => void; step?: number; testid?: string }) {
  const [t, setT] = useState(String(Math.round(value * 1000) / 1000));
  useEffect(() => setT(String(Math.round(value * 1000) / 1000)), [value]);
  return (
    <input
      className={num}
      value={t}
      data-testid={testid}
      step={step}
      onChange={(e) => { setT(e.target.value); const v = Number(e.target.value.replace(',', '.')); if (Number.isFinite(v) && e.target.value.trim() !== '') onChange(v); }}
    />
  );
}

function eulerOf(q: [number, number, number, number]): [number, number, number] {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const rx = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const ry = Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))));
  const rz = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  return [rx, ry, rz].map((a) => (a * 180) / Math.PI) as [number, number, number];
}
function quatOf(e: [number, number, number]): [number, number, number, number] {
  const [a, b, c] = e.map((d) => (d * Math.PI) / 360) as [number, number, number];
  const q = new Quaternion(
    Math.sin(a) * Math.cos(b) * Math.cos(c) - Math.cos(a) * Math.sin(b) * Math.sin(c),
    Math.cos(a) * Math.sin(b) * Math.cos(c) + Math.sin(a) * Math.cos(b) * Math.sin(c),
    Math.cos(a) * Math.cos(b) * Math.sin(c) - Math.sin(a) * Math.sin(b) * Math.cos(c),
    Math.cos(a) * Math.cos(b) * Math.cos(c) + Math.sin(a) * Math.sin(b) * Math.sin(c),
  );
  return [q.x, q.y, q.z, q.w];
}

function Side() {
  const asm = useAsm((s) => s.asm);
  const builds = useAsm((s) => s.builds);
  const selected = useAsm((s) => s.selected);
  const selMate = useAsm((s) => s.selectedMate);
  const pick = useAsm((s) => s.pick);
  const explode = useAsm((s) => s.explode);
  const showTrails = useAsm((s) => s.showTrails);
  const solved = useSolved();
  const applyMateField = (mateId: string, field: MateField, v: number) => {
    const st = useAsm.getState();
    st.commit(setMateValue(st.asm, mateId, field, v));
  };
  const [mateType, setMateType] = useState<MateType>('fastened');
  const inst = asm.instances.find((i) => i.id === selected);
  const mate = asm.mates.find((m) => m.id === selMate);
  const partDoc = useCadStore((s) => s.doc);
  const { bom, total, com } = useMemo(() => {
    const rows = new Map<string, { name: string; material: string; qty: number; mass: number }>();
    let sumMass = 0;
    const sumCom = new Vector3();
    for (const i of asm.instances) {
      if (i.suppressed) continue;
      const p = asm.parts.find((x) => x.id === i.partId);
      if (!p) continue;
      const mat = materialById(p.doc.material);
      const bodies = builds[p.id]?.bodies ?? [];
      const vol = bodies.reduce((a, b) => a + b.volume, 0);
      const r = rows.get(p.id) ?? { name: p.name, material: mat?.name ?? 'Default', qty: 0, mass: massOf(vol, mat) };
      r.qty++;
      rows.set(p.id, r);
      const pose = solved.poses[i.id];
      if (pose) {
        const q = new Quaternion(...pose.q);
        const pos = new Vector3(...pose.pos);
        for (const b of bodies) {
          const bm = massOf(b.volume, mat);
          if (bm <= 0) continue;
          const lc = b.com ?? b.center;
          const wc = new Vector3(lc[0], lc[1], lc[2]).applyQuaternion(q).add(pos);
          sumCom.addScaledVector(wc, bm);
          sumMass += bm;
        }
      }
    }
    const list = [...rows.values()];
    const tot = list.reduce((a, r) => a + r.qty * r.mass, 0);
    const centerOfMass: Vec3 | null = sumMass > 1e-9 ? [sumCom.x / sumMass, sumCom.y / sumMass, sumCom.z / sumMass] : null;
    return { bom: list, total: tot, com: centerOfMass };
  }, [asm, builds, solved.poses]);
  const exportBomCsv = () => {
    const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const lines = ['Part,Material,Qty,Unit Mass (g),Total Mass (g)'];
    for (const r of bom) {
      lines.push([esc(r.name), esc(r.material), r.qty, r.mass.toFixed(2), (r.qty * r.mass).toFixed(2)].join(','));
    }
    lines.push(['Total', '', bom.reduce((a, r) => a + r.qty, 0), '', total.toFixed(2)].join(','));
    if (com) lines.push(['Center of Mass (mm)', `"${com.map((v) => v.toFixed(3)).join(', ')}"`, '', '', ''].join(','));
    saveBlob('assembly-bom.csv', new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
  };
  const activeCount = asm.instances.filter((i) => !i.suppressed).length;
  const selMateMeta = MATES.find((m) => m.type === mateType) ?? MATES[0]!;
  const sec = 'border-b border-line px-3 py-2.5';
  const h = 'm-0 mb-1.5 text-[11.5px] font-extrabold uppercase tracking-[0.9px] text-muted';
  return (
    <aside className="flex w-[300px] shrink-0 flex-col overflow-y-auto border-r border-line bg-surface max-md:w-[250px]" data-testid="asm-side">
      <section className={sec}>
        <h3 className={h}><Ico name="parts" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Parts</h3>
        <Button className="!min-h-8 w-full text-xs" data-testid="asm-add-current" onClick={() => { const p = addPart(partDoc); addInstance(p.id); }}>
          <span className="inline-flex items-center gap-1"><Ico name="plus" size={14} /> Insert Part Studio ({partDoc.name})</span>
        </Button>
        {asm.parts.length > 0 && (
          <ul className="m-0 mt-1.5 list-none p-0">
            {asm.parts.map((p) => (
              <li key={p.id} className="flex items-center gap-1 py-0.5 text-[12.5px]">
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <button type="button" title="Update part geometry from Part Studio" aria-label={`Update part ${p.name}`} data-testid="asm-sync-part" onClick={() => syncPartFromStudio(p.id)} className="rounded-md px-1 py-0.5 text-[11.5px] font-bold text-muted hover:bg-surface-3 hover:text-ink">↻</button>
                <button type="button" className="rounded-md px-1.5 py-0.5 text-[11.5px] font-bold text-accent-soft hover:bg-surface-3" onClick={() => addInstance(p.id)} data-testid="asm-add-instance">+ inst</button>
                <button type="button" title="Delete part and its instances" aria-label={`Delete part ${p.name}`} data-testid="asm-remove-part" onClick={() => removePart(p.id)} className="rounded px-1 py-0.5 text-[13px] leading-none text-muted hover:bg-surface-3 hover:text-err">×</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={sec}>
        <h3 className={h}><Ico name="duplicate" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Instances ({asm.instances.length})</h3>
        <ul className="m-0 list-none p-0" data-testid="asm-instances">
          {asm.instances.map((i) => {
            const d = solved.dof[i.id];
            const dofBadge = i.suppressed
              ? { text: '(sup)', cls: 'text-faint', title: 'Suppressed (excluded from solver, BOM, clash)' }
              : d?.status === 'fixed'
                ? { text: '(f)', cls: 'text-accent-soft', title: 'Fixed / Grounded (0 DOF)' }
                : d?.status === 'full'
                  ? { text: '(✓)', cls: 'text-emerald-400', title: 'Fully defined (0 DOF)' }
                  : d?.status === 'over'
                    ? { text: '(+)', cls: 'text-err', title: 'Over-defined / conflicting mates' }
                    : d
                      ? { text: `(-) ${d.dof} DOF`, cls: 'text-warn', title: `Under-defined (${d.dof} DOF remaining)` }
                      : null;
            return (
              <li key={i.id}>
                <div className={`flex items-center gap-1 rounded-md px-1 py-0.5 text-[12.5px] ${i.id === selected ? 'bg-accent-soft/20' : ''}`}>
                  <button type="button" className={`min-w-0 flex-1 truncate text-left ${i.suppressed ? 'text-faint line-through' : ''}`} onClick={() => useAsm.setState({ selected: i.id, selectedMate: null })}>{i.name}</button>
                  {dofBadge && <span title={dofBadge.title} data-testid={`asm-dof-${i.id}`} className={`shrink-0 font-mono text-[10px] font-bold ${dofBadge.cls}`}>{dofBadge.text}</span>}
                  <button type="button" title={i.fixed ? 'Grounded (click to release)' : 'Ground this part'} aria-label="Ground" onClick={() => updateInstance(i.id, { fixed: !i.fixed })} className={`rounded p-0.5 ${i.fixed ? 'text-accent-soft' : 'text-faint'} hover:bg-surface-3`}><Ico name="origin" size={14} /></button>
                  <button type="button" title={i.suppressed ? 'Unsuppress instance' : 'Suppress instance'} aria-label="Suppress instance" data-testid="asm-suppress-inst" onClick={() => toggleSuppressInstance(i.id)} className={`rounded p-0.5 ${i.suppressed ? 'text-warn' : 'text-muted'} hover:bg-surface-3`}><Ico name="suppress" size={14} /></button>
                  <button type="button" title="Show / hide" aria-label="Show or hide" onClick={() => updateInstance(i.id, { hidden: !i.hidden })} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name={i.hidden ? 'eyeoff' : 'eye'} size={14} /></button>
                  <button type="button" title="Remove" aria-label="Remove instance" onClick={() => removeInstance(i.id)} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name="delete" size={14} /></button>
                </div>
              </li>
            );
          })}
        </ul>
        {inst && (
          <div className="mt-2 grid grid-cols-[auto_1fr_1fr_1fr] items-center gap-1 text-[11.5px]" data-testid="asm-pose">
            <span className="text-muted">Pos</span>
            {[0, 1, 2].map((k) => <Num key={k} value={inst.pos[k]!} testid={`asm-pos-${k}`} onChange={(v) => { const p = [...inst.pos] as typeof inst.pos; p[k] = v; updateInstance(inst.id, { pos: p }); }} />)}
            <span className="text-muted">Rot°</span>
            {[0, 1, 2].map((k) => { const e = eulerOf(inst.q); return <Num key={k} value={e[k]!} testid={`asm-rot-${k}`} onChange={(v) => { const n = [...e] as typeof e; n[k] = v; updateInstance(inst.id, { q: quatOf(n) }); }} />; })}
          </div>
        )}
      </section>
      <PatternPanel />
      <section className={sec}>
        <h3 className={h}><Ico name="assembly" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Mates ({asm.mates.length})</h3>
        <div className="flex items-center gap-1.5" role="group" aria-label="New mate">
          <select
            className="min-w-0 flex-1 rounded-md border border-line bg-surface-2 px-1.5 py-1 text-[11.5px] font-bold text-ink"
            value={pick?.type ?? mateType}
            title={selMateMeta.hint}
            data-testid="asm-mate-type"
            disabled={activeCount < 2}
            onChange={(e) => {
              const t = e.target.value as MateType;
              setMateType(t);
              if (pick) useAsm.setState({ pick: { type: t, a: pick.a } });
            }}
          >
            {MATES.map((m) => (
              <option key={m.type} value={m.type}>{m.label}</option>
            ))}
          </select>
          <button
            type="button"
            data-testid="asm-mate-pick"
            aria-pressed={!!pick}
            disabled={activeCount < 2}
            onClick={() => useAsm.setState({ pick: pick ? null : { type: mateType }, measureMode: false, selected: null })}
            className={`shrink-0 rounded-md border px-2.5 py-1 text-[11.5px] font-bold ${pick ? 'border-accent-soft bg-accent-soft/20 text-ink' : 'border-line text-muted hover:bg-surface-3 hover:text-ink'} disabled:opacity-40`}
          >
            {pick ? 'Cancel' : 'Add mate'}
          </button>
        </div>
        <p className="m-0 mt-1 text-[10.5px] text-faint">{selMateMeta.hint}</p>
        {pick && <p className="m-0 mt-1.5 text-[11.5px] text-muted" data-testid="asm-pick-hint">{pick.a ? 'Now click a face on the part that should move.' : 'Click a flat face or a hole / cylinder on the part that stays.'} <button type="button" className="text-accent-soft" onClick={() => useAsm.setState({ pick: null })}>Cancel</button></p>}
        <ul className="m-0 mt-1.5 list-none p-0" data-testid="asm-mates">
          {asm.mates.map((m) => (
            <li key={m.id}>
              <div className={`flex items-center gap-1 rounded-md px-1 py-0.5 text-[12.5px] ${m.id === selMate ? 'bg-accent-soft/20' : ''}`}>
                <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => useAsm.setState({ selectedMate: m.id, selected: null })}>{m.name}</button>
                {solved.issues[m.id] && <span title={solved.issues[m.id]} className="text-warn"><Ico name="warning" size={14} /></span>}
                <button type="button" title="Suppress" aria-label="Suppress mate" onClick={() => updateMate(m.id, { suppressed: !m.suppressed })} className={`rounded p-0.5 ${m.suppressed ? 'text-faint' : 'text-muted'} hover:bg-surface-3`}><Ico name="suppress" size={14} /></button>
                <button type="button" title="Delete mate" aria-label="Delete mate" onClick={() => removeMate(m.id)} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name="delete" size={14} /></button>
              </div>
            </li>
          ))}
        </ul>
        {mate && (
          <div className="mt-2 flex flex-col gap-1.5 text-[12px]" data-testid="asm-mate-props">
            {solved.issues[mate.id] && <p className="m-0 text-warn">{solved.issues[mate.id]}</p>}
            {mateFields(mate).includes('angle') && (
              <label className="flex items-center justify-between gap-2">Angle °
                <input type="range" min={mate.limits?.angleMin ?? (mate.type === 'angle' ? 0 : -180)} max={mate.limits?.angleMax ?? 180} value={solved.values[mate.id]?.angle ?? mate.angle} data-testid="asm-mate-angle" onChange={(e) => applyMateField(mate.id, 'angle', Number(e.target.value))} className="w-[130px]" />
                <Num value={solved.values[mate.id]?.angle ?? mate.angle} onChange={(v) => applyMateField(mate.id, 'angle', v)} />
              </label>
            )}
            {mate.type !== 'revolute' && mate.type !== 'parallel' && mate.type !== 'perpendicular' && mate.type !== 'angle' && mate.type !== 'ball' && (
              <label className="flex items-center justify-between gap-2">{mate.type === 'slider' || mate.type === 'cylindrical' || mate.type === 'concentric' ? 'Travel (mm)' : mate.type === 'distance' ? 'Distance (mm)' : 'Gap (mm)'}
                <input type="range" min={mate.limits?.offsetMin ?? -100} max={mate.limits?.offsetMax ?? 100} value={solved.values[mate.id]?.offset ?? mate.offset} data-testid="asm-mate-offset" onChange={(e) => applyMateField(mate.id, 'offset', Number(e.target.value))} className="w-[130px]" />
                <Num value={solved.values[mate.id]?.offset ?? mate.offset} onChange={(v) => applyMateField(mate.id, 'offset', v)} />
              </label>
            )}
            <label className="flex items-center gap-2"><input type="checkbox" checked={mate.flip} onChange={(e) => updateMate(mate.id, { flip: e.target.checked })} /> Flip direction</label>
            {solved.atLimit.includes(mate.id) && <p className="m-0 text-[11.5px] text-warn" data-testid="asm-at-limit">Held at its limit.</p>}
            <MateLimits mate={mate} />
          </div>
        )}
      </section>
      <RelationsPanel />
      <section className={sec}>
        <div className="mb-1.5 flex items-center justify-between">
          <h3 className={`${h} !mb-0`}><Ico name="explode" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Explode</h3>
          {explode > 0 && <label className="flex items-center gap-1 text-[11px] text-muted"><input type="checkbox" checked={showTrails} onChange={(e) => useAsm.setState({ showTrails: e.target.checked })} />Trails</label>}
        </div>
        <input type="range" min={0} max={2} step={0.02} value={explode} data-testid="asm-explode" onChange={(e) => useAsm.setState({ explode: Number(e.target.value) })} className="w-full" aria-label="Explode" />
      </section>
      <ExplodeStepsPanel />
      <ClashPanel />
      <section className={sec} data-testid="asm-bom">
        <div className="mb-1.5 flex items-center justify-between">
          <h3 className={`${h} !mb-0`}><Ico name="list" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Bill of materials</h3>
          {bom.length > 0 && (
            <button type="button" data-testid="asm-bom-csv" onClick={exportBomCsv} className="rounded border border-line px-1.5 py-0.5 text-[10.5px] font-bold text-muted hover:bg-surface-3 hover:text-ink">
              Export BOM (.csv)
            </button>
          )}
        </div>
        {bom.length === 0 ? <p className="m-0 text-[12px] text-faint">Insert a part to start.</p> : (
          <>
            <table className="w-full border-collapse text-[12px]">
              <thead><tr className="text-left text-muted"><th className="font-bold">Part</th><th className="text-right font-bold">Qty</th><th className="text-right font-bold">Mass</th></tr></thead>
              <tbody>
                {bom.map((r) => <tr key={r.name}><td className="truncate pr-1">{r.name}</td><td className="text-right font-mono">{r.qty}</td><td className="text-right font-mono">{(r.qty * r.mass).toFixed(1)} g</td></tr>)}
                <tr className="border-t border-line font-bold"><td>Total</td><td className="text-right font-mono">{bom.reduce((a, r) => a + r.qty, 0)}</td><td className="text-right font-mono" data-testid="asm-total-mass">{total.toFixed(1)} g</td></tr>
              </tbody>
            </table>
            {com && (
              <div className="mt-1.5 flex items-center justify-between border-t border-line/60 pt-1 text-[11px]" data-testid="asm-com">
                <span className="text-muted">Center of Mass</span>
                <span className="font-mono text-ink">
                  {com[0].toFixed(1)}, {com[1].toFixed(1)}, {com[2].toFixed(1)} mm
                </span>
              </div>
            )}
          </>
        )}
      </section>
    </aside>
  );
}

export function AssemblyWorkspace() {
  const n = useAsm((s) => s.asm.instances.length);
  const motionOpen = useAsm((s) => s.motionOpen);
  const measureMode = useAsm((s) => s.measureMode);
  const dragMsg = useAsm((s) => s.dragMsg);
  const solved = useSolved();
  useEffect(() => { ensureAsmBuilt(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      const s = useAsm.getState();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); s.undo(); }
      else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); s.redo(); }
      else if (e.key === 'Escape') useAsm.setState({ pick: null, measureMode: false, measurePicks: [] });
      else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selected) removeInstance(s.selected);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="flex min-h-0 flex-1" data-testid="asm-workspace">
      <Side />
      <div className="flex min-w-0 flex-1 flex-col">
      <main className="relative min-h-0 min-w-0 flex-1">
        <AsmView solved={solved} />
        <AsmInspectPanel solved={solved} />
        <MeasureHud />
        <div className="pointer-events-none absolute left-3 top-3 flex gap-1.5">
          <div className="pointer-events-auto flex gap-1 rounded-[9px] border border-line bg-surface/90 p-1 backdrop-blur">
            <button type="button" title="Undo (Ctrl+Z)" aria-label="Undo" onClick={() => useAsm.getState().undo()} className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"><Ico name="undo" size={16} /></button>
            <button type="button" title="Redo" aria-label="Redo" onClick={() => useAsm.getState().redo()} className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"><Ico name="redo" size={16} /></button>
            <button type="button" title="Fit to view" aria-label="Fit" onClick={() => useAsm.setState((s) => ({ fit: s.fit + 1 }))} className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"><Ico name="fit" size={16} /></button>
            <button
              type="button"
              title="Measure faces (distance, angle, cylinder Ø)"
              aria-pressed={measureMode}
              data-testid="asm-measure"
              onClick={() => useAsm.setState({ measureMode: !measureMode, measurePicks: [], pick: null })}
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] font-bold ${measureMode ? 'bg-cyan-500/25 text-cyan-200' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}
            >
              <Ico name="dimension" size={15} /> Measure
            </button>
            <button type="button" title="Motion study (animate mates, export video)" aria-pressed={motionOpen} data-testid="asm-motion-open" onClick={() => useAsm.setState({ motionOpen: !motionOpen, playing: false })} className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] font-bold ${motionOpen ? 'bg-accent-soft/25 text-ink' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}><Ico name="play" size={15} /> Motion</button>
          </div>
        </div>
        {dragMsg && <div className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-line bg-surface/90 px-2 py-1 text-[12px]" data-testid="asm-drag-msg">{dragMsg}</div>}
        {n > 1 && !dragMsg && <div className="pointer-events-none absolute bottom-3 left-3 text-[11.5px] text-faint">Drag a part to move it along its free mate (Shift+drag slides a cylindrical mate).</div>}
        {n === 0 && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-center text-muted"><div><strong className="block text-ink">Empty assembly</strong>Insert the current Part Studio from the left, then add mates.</div></div>}
      </main>
      {motionOpen && <MotionPanel />}
      </div>
    </div>
  );
}
