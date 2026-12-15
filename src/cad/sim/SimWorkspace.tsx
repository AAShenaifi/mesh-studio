// Simulation tab: linear static stress, modal frequencies, and steady-state thermal analysis (voxel FEA in a worker).
import { useEffect, useMemo, useRef, useState } from 'react';
import { saveBlob } from '../../features/export/writers';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { GizmoHelper, GizmoViewport, Html, OrbitControls } from '@react-three/drei';
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, Uint32BufferAttribute, Vector3 } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import { Button } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { useCadStore } from '../cadStore';
import type { BodyMesh } from '../types';
import { cancelFea } from './client';
import { SIM_MATERIALS, simMaterial } from './materials';
import {
  addConvBC, addLoad, addPinnedProbe, addTempBC, clearPinnedProbes, estimateElements, isThermalOut, meshAspectRatio,
  removeConvBC, removeLoad, removePinnedProbe, removeTempBC, runSimulation, simCsv, simReport, simReportHtml, toggleFace,
  updateConvBC, updateCustomMat, updateFixture, updateGravity, updateLoad, updateTempBC, useSim,
  type SimColormap, type SimPlot, type SimResult,
} from './store';
import { symmetryDof, voxelSurface, type AxisDir, type FixtureMode, type SimLoad } from './voxel';
import { FlowDialog } from './FlowPanel';

// ---------------------------------------------------------------- colours
type ColorStop = [number, [number, number, number]];

const COLORMAPS: Record<SimColormap, ColorStop[]> = {
  rainbow: [
    [0, [0.12, 0.2, 0.95]],
    [0.25, [0.1, 0.75, 0.95]],
    [0.5, [0.2, 0.85, 0.3]],
    [0.75, [0.98, 0.85, 0.15]],
    [1, [0.95, 0.15, 0.1]],
  ],
  turbo: [
    [0, [0.19, 0.07, 0.23]],
    [0.15, [0.25, 0.31, 0.80]],
    [0.3, [0.12, 0.62, 0.95]],
    [0.45, [0.18, 0.85, 0.60]],
    [0.6, [0.65, 0.96, 0.24]],
    [0.75, [0.98, 0.73, 0.15]],
    [0.9, [0.91, 0.28, 0.07]],
    [1, [0.48, 0.02, 0.01]],
  ],
  viridis: [
    [0, [0.267, 0.005, 0.329]],
    [0.2, [0.254, 0.265, 0.530]],
    [0.4, [0.164, 0.471, 0.558]],
    [0.6, [0.135, 0.659, 0.518]],
    [0.8, [0.478, 0.821, 0.318]],
    [1, [0.993, 0.906, 0.144]],
  ],
  coolwarm: [
    [0, [0.230, 0.299, 0.754]],
    [0.25, [0.553, 0.690, 0.996]],
    [0.5, [0.865, 0.865, 0.865]],
    [0.75, [0.957, 0.604, 0.482]],
    [1, [0.706, 0.016, 0.150]],
  ],
};

export function colormap(t: number, map: SimColormap = 'rainbow'): [number, number, number] {
  const stops = COLORMAPS[map] ?? COLORMAPS.rainbow;
  const x = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  for (let i = 0; i + 1 < stops.length; i++) {
    const [a, ca] = stops[i]!, [b, cb] = stops[i + 1]!;
    if (x <= b) {
      const u = (x - a) / (b - a);
      return [ca[0] + (cb[0] - ca[0]) * u, ca[1] + (cb[1] - ca[1]) * u, ca[2] + (cb[2] - ca[2]) * u];
    }
  }
  return stops[stops.length - 1]![1];
}

export function colormapGradientCss(map: SimColormap = 'rainbow', invert = false, dir: 'to top' | 'to right' = 'to top'): string {
  const stops = COLORMAPS[map] ?? COLORMAPS.rainbow;
  const cssDir = dir === 'to top' ? (invert ? 'to bottom' : 'to top') : (invert ? 'to left' : 'to right');
  return `linear-gradient(${cssDir}, ${stops.map(([t, c]) => `rgb(${c.map((v) => Math.round(v * 255)).join(',')}) ${t * 100}%`).join(', ')})`;
}

const fmt = (v: number, d = 3) => (!Number.isFinite(v) ? '∞' : Math.abs(v) >= 1000 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toPrecision(d + 1).replace(/\.?0+$/, '') : v === 0 ? '0' : v.toPrecision(d));

function modelSize(bodies: BodyMesh[]) {
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const b of bodies) { lo.min(new Vector3(...b.bbox[0])); hi.max(new Vector3(...b.bbox[1])); }
  return { lo, hi, size: bodies.length ? hi.distanceTo(lo) : 50, centre: lo.clone().add(hi).multiplyScalar(0.5) };
}

interface PlotField {
  v: Float32Array;
  max: number;
  min: number;
  unit: string;
  title: string;
  invert?: boolean;
  isFos?: boolean;
}

const FOS_CLAMP = 10;

function activeRange(v: Float32Array, active: Uint8Array): [number, number] {
  let min = Infinity, max = -Infinity;
  for (let q = 0; q < v.length; q++) {
    if (!active[q]) continue;
    const x = v[q]!;
    if (x < min) min = x;
    if (x > max) max = x;
  }
  return Number.isFinite(min) ? [min, max] : [0, 0];
}

/** Values plotted per grid node at full load. */
function plotValues(r: SimResult, plot: SimPlot, mode: number): PlotField {
  const nn = r.out.active.length;
  const v = new Float32Array(nn);
  if (isThermalOut(r.out)) {
    v.set(r.out.T);
    return { v, max: r.out.maxT, min: r.out.minT, unit: '°C', title: 'Temperature' };
  }
  if (r.study === 'modal') {
    const u = r.out.shapes?.[mode] ?? r.out.u;
    let max = 0;
    for (let q = 0; q < nn; q++) { v[q] = Math.hypot(u[q * 3]!, u[q * 3 + 1]!, u[q * 3 + 2]!); if (v[q]! > max) max = v[q]!; }
    return { v, max, min: 0, unit: 'relative', title: `Mode ${mode + 1} shape` };
  }
  const active = r.out.active;
  if (plot === 'vm') {
    v.set(r.out.vm);
    return { v, max: r.out.maxVm, min: 0, unit: 'MPa', title: 'von Mises stress' };
  }
  if (plot === 'fos') {
    for (let q = 0; q < nn; q++) v[q] = active[q] ? Math.min(FOS_CLAMP, r.yieldMpa / Math.max(r.out.vm[q]!, 1e-6)) : 0;
    return { v, max: FOS_CLAMP, min: 0, unit: '×', title: 'Factor of safety', invert: true, isFos: true };
  }
  if (plot === 's1' || plot === 's3' || plot === 'tauMax') {
    const src = plot === 's1' ? r.out.s1 : plot === 's3' ? r.out.s3 : r.out.tauMax;
    if (src) v.set(src);
    const [min, max] = activeRange(v, active);
    const title = plot === 's1' ? 'Max Principal σ₁' : plot === 's3' ? 'Min Principal σ₃' : 'Max Shear τmax';
    return { v, max, min: plot === 'tauMax' ? Math.max(0, min) : min, unit: 'MPa', title };
  }
  if (plot === 'sxx' || plot === 'syy' || plot === 'szz') {
    const src = plot === 'sxx' ? r.out.sxx : plot === 'syy' ? r.out.syy : r.out.szz;
    if (src) v.set(src);
    const [min, max] = activeRange(v, active);
    const label = plot === 'sxx' ? 'Stress σxx' : plot === 'syy' ? 'Stress σyy' : 'Stress σzz';
    return { v, max, min, unit: 'MPa', title: label };
  }
  if (plot === 'ux' || plot === 'uy' || plot === 'uz') {
    const c = plot === 'ux' ? 0 : plot === 'uy' ? 1 : 2;
    for (let q = 0; q < nn; q++) v[q] = r.out.u[q * 3 + c]!;
    const [min, max] = activeRange(v, active);
    const label = plot === 'ux' ? 'Displacement Ux' : plot === 'uy' ? 'Displacement Uy' : 'Displacement Uz';
    return { v, max, min, unit: 'mm', title: label };
  }
  if (plot === 'strainEq') {
    if (r.out.strainEq) v.set(r.out.strainEq);
    let max = 0;
    for (let q = 0; q < nn; q++) if (active[q] && v[q]! > max) max = v[q]!;
    return { v, max, min: 0, unit: 'mm/mm', title: 'Equivalent strain' };
  }
  // default: displacement magnitude |u|
  const u = r.out.u;
  let max = 0;
  for (let q = 0; q < nn; q++) { v[q] = Math.hypot(u[q * 3]!, u[q * 3 + 1]!, u[q * 3 + 2]!); if (v[q]! > max) max = v[q]!; }
  return { v, max, min: 0, unit: 'mm', title: 'Displacement |u|' };
}

function formatFieldVal(val: number, plot: SimPlot): string {
  if (plot === 'strainEq' && Math.abs(val) > 0 && Math.abs(val) < 0.01) return val.toExponential(2);
  return fmt(val);
}

function formatProbeText(r: SimResult, vals: PlotField, plot: SimPlot, node: number): string {
  const { out } = r;
  if (isThermalOut(out)) return `T ${fmt(out.T[node]!)} °C`;
  if (r.study === 'modal') return `amp ${fmt(vals.v[node]!)}`;
  const dispMag = Math.hypot(out.u[node * 3]!, out.u[node * 3 + 1]!, out.u[node * 3 + 2]!);
  if (plot === 'fos') return `FoS ${fmt(vals.v[node]!, 2)} · σvm ${fmt(out.vm[node]!)} MPa`;
  if (plot === 's1') return `σ₁ ${fmt(vals.v[node]!)} MPa · σvm ${fmt(out.vm[node]!)} MPa`;
  if (plot === 's3') return `σ₃ ${fmt(vals.v[node]!)} MPa · σvm ${fmt(out.vm[node]!)} MPa`;
  if (plot === 'tauMax') return `τmax ${fmt(vals.v[node]!)} MPa · σvm ${fmt(out.vm[node]!)} MPa`;
  if (plot === 'sxx' || plot === 'syy' || plot === 'szz') return `${vals.title.replace('Stress ', '')} ${fmt(vals.v[node]!)} MPa · σvm ${fmt(out.vm[node]!)} MPa`;
  if (plot === 'ux' || plot === 'uy' || plot === 'uz') return `${plot.toUpperCase()} ${fmt(vals.v[node]!)} mm · |u| ${fmt(dispMag)} mm`;
  if (plot === 'strainEq') return `εeq ${vals.v[node]!.toExponential(2)} · σvm ${fmt(out.vm[node]!)} MPa`;
  return `σvm ${fmt(out.vm[node]!)} MPa · |u| ${fmt(dispMag)} mm`;
}

function autoScale(r: SimResult, mode: number) {
  if (isThermalOut(r.out)) return 1;
  const { size } = modelSize(r.bodies);
  const u = r.study === 'modal' ? (r.out.shapes?.[mode] ?? r.out.u) : r.out.u;
  let max = 0;
  for (let q = 0; q < u.length; q += 3) max = Math.max(max, Math.hypot(u[q]!, u[q + 1]!, u[q + 2]!));
  return max > 0 ? (size * 0.08) / max : 1;
}

// ---------------------------------------------------------------- setup view (face picking)
function SetupBody({ body, index }: { body: BodyMesh; index: number }) {
  const study = useSim((s) => s.study);
  const pick = useSim((s) => s.pick);
  const fixed = useSim((s) => s.fixed);
  const loads = useSim((s) => s.loads);
  const active = useSim((s) => s.activeLoad);
  const tempBCs = useSim((s) => s.tempBCs);
  const activeTemp = useSim((s) => s.activeTemp);
  const convBCs = useSim((s) => s.convBCs);
  const activeConv = useSim((s) => s.activeConv);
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
    g.setAttribute('color', new Float32BufferAttribute(new Float32Array(body.vertices.length).fill(1), 3));
    g.setIndex(new Uint32BufferAttribute(body.triangles, 1));
    return g;
  }, [body]);
  const edges = useMemo(() => { const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(body.lines, 3)); return g; }, [body]);
  useEffect(() => () => { geometry.dispose(); edges.dispose(); }, [geometry, edges]);
  useEffect(() => {
    const base = new Color('#a7a2b3'), fx = new Color('#3d7bff'), fxPart = new Color('#4ab5ff');
    const ld = new Color('#ff9a1f'), ldA = new Color('#ffcf4a');
    const tq = new Color('#e853c5'), tqA = new Color('#ff8ce6');
    const tb = new Color('#22c7e8'), tbA = new Color('#75ecff');
    const cv = new Color('#16c47f'), cvA = new Color('#5ef2b3');
    const qLoad = new Color('#ff5a36'), qLoadA = new Color('#ff9366');
    const hv = new Color('#ffffff');
    const col = geometry.getAttribute('color') as Float32BufferAttribute;
    for (const g of body.faceGroups) {
      let c = base;
      if (study === 'thermal') {
        const T = tempBCs.find((t) => t.faces.some((f) => f.body === index && f.face === g.faceId));
        const C = convBCs.find((x) => x.faces.some((f) => f.body === index && f.face === g.faceId));
        const Q = loads.find((l) => l.kind === 'flux' && l.faces.some((f) => f.body === index && f.face === g.faceId));
        c = T ? (T.id === activeTemp ? tbA : tb) : C ? (C.id === activeConv ? cvA : cv) : Q ? (Q.id === active ? qLoadA : qLoad) : base;
      } else {
        const F = fixed.find((f) => f.body === index && f.face === g.faceId);
        const L = study === 'static' ? loads.find((l) => l.kind !== 'flux' && l.faces.some((f) => f.body === index && f.face === g.faceId)) : undefined;
        c = F
          ? (F.mode && F.mode !== 'fixed' ? fxPart : fx)
          : L
            ? (L.kind === 'torque' ? (L.id === active ? tqA : tq) : (L.id === active ? ldA : ld))
            : base;
      }
      if (pick !== 'none' && hover === g.faceId) c = c.clone().lerp(hv, 0.45);
      for (let i = g.start; i < g.start + g.count; i++) { const v = body.triangles[i]!; col.setXYZ(v, c.r, c.g, c.b); }
    }
    col.needsUpdate = true;
  }, [geometry, body, index, study, fixed, loads, active, tempBCs, activeTemp, convBCs, activeConv, pick, hover]);
  const faceAt = (fi?: number | null) => (fi !== undefined && fi !== null ? triFace[fi] ?? -1 : -1);
  return (
    <group name={`sim-body-${index}`}>
      <mesh
        geometry={geometry}
        onPointerMove={(e) => { e.stopPropagation(); setHover(faceAt(e.faceIndex)); }}
        onPointerOut={() => setHover(-1)}
        onClick={(e) => { if (e.delta > 4 || useSim.getState().pick === 'none') return; e.stopPropagation(); const f = faceAt(e.faceIndex); if (f >= 0) toggleFace({ body: index, face: f }); }}
      >
        <meshStandardMaterial vertexColors roughness={0.5} metalness={0.05} side={DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
      </mesh>
      <lineSegments geometry={edges}><lineBasicMaterial color="#17121d" /></lineSegments>
    </group>
  );
}

const AX: Record<string, [number, number, number]> = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };

/** Rotational arc + tangential arrowhead indicator for a Torque load. */
function TorqueIndicator({ center, axis, radius, sign }: { center: Vector3; axis: Vector3; radius: number; sign: number }) {
  const { arcGeo, tipOrigin, tipDir, axisOrigin, axisDir } = useMemo(() => {
    const a = axis.clone().normalize();
    const ref = Math.abs(a.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    const u = new Vector3().crossVectors(a, ref).normalize();
    const v = new Vector3().crossVectors(a, u).normalize();
    const segs = 28;
    const sweep = Math.PI * 1.45 * (sign >= 0 ? 1 : -1);
    const pts = new Float32Array(segs * 6);
    const pt = (ang: number) =>
      center.clone().addScaledVector(u, Math.cos(ang) * radius).addScaledVector(v, Math.sin(ang) * radius);
    for (let i = 0; i < segs; i++) {
      const p0 = pt((sweep * i) / segs);
      const p1 = pt((sweep * (i + 1)) / segs);
      pts.set([p0.x, p0.y, p0.z, p1.x, p1.y, p1.z], i * 6);
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(pts, 3));
    const endP = pt(sweep);
    const prevP = pt(sweep * ((segs - 1) / segs));
    const tDir = endP.clone().sub(prevP).normalize();
    return {
      arcGeo: geo,
      tipOrigin: endP.clone().addScaledVector(tDir, -radius * 0.25),
      tipDir: tDir,
      axisOrigin: center.clone().addScaledVector(a, -radius * 0.5),
      axisDir: sign >= 0 ? a : a.clone().negate(),
    };
  }, [center, axis, radius, sign]);
  useEffect(() => () => arcGeo.dispose(), [arcGeo]);
  return (
    <group>
      <lineSegments geometry={arcGeo}><lineBasicMaterial color="#ff6bd6" /></lineSegments>
      <arrowHelper args={[tipDir, tipOrigin, radius * 0.55, 0xff6bd6, radius * 0.42, radius * 0.24]} />
      <arrowHelper args={[axisDir, axisOrigin, radius * 1.1, 0xff9ee8, radius * 0.28, radius * 0.14]} />
    </group>
  );
}

function LoadArrows({ bodies }: { bodies: BodyMesh[] }) {
  const study = useSim((s) => s.study);
  const loads = useSim((s) => s.loads);
  const gravity = useSim((s) => s.gravity);
  if (study !== 'static') return null;
  const { size, hi, centre } = modelSize(bodies);
  const len = size * 0.12;
  const arrows: Array<{ key: string; o: Vector3; d: Vector3; color: number }> = [];
  const torques: Array<{ key: string; center: Vector3; axis: Vector3; radius: number; sign: number }> = [];
  for (const L of loads) {
    if (L.kind === 'flux') continue;
    if (L.kind === 'torque') {
      let cx = 0, cy = 0, cz = 0, areaSum = 0;
      let nx = 0, ny = 0, nz = 0;
      for (const f of L.faces) {
        const fi = bodies[f.body]?.faces[f.face];
        if (!fi) continue;
        const w = Math.max(fi.area, 1e-6);
        cx += fi.center[0] * w; cy += fi.center[1] * w; cz += fi.center[2] * w;
        nx += fi.normal[0] * w; ny += fi.normal[1] * w; nz += fi.normal[2] * w;
        areaSum += w;
      }
      if (areaSum > 0) {
        const c = new Vector3(cx / areaSum, cy / areaSum, cz / areaSum);
        let a: Vector3;
        if (L.dir === 'normal') {
          const nl = Math.hypot(nx, ny, nz);
          if (nl > 1e-6 * areaSum) {
            a = new Vector3(nx / nl, ny / nl, nz / nl);
          } else {
            const f0 = L.faces[0];
            const axDir = f0 ? bodies[f0.body]?.faces[f0.face]?.axis?.dir : undefined;
            a = axDir ? new Vector3(...axDir).normalize() : new Vector3(0, 0, 1);
          }
        } else {
          a = new Vector3(...AX[L.dir]!);
        }
        torques.push({ key: `tq-${L.id}`, center: c.clone().addScaledVector(a, len * 0.25), axis: a, radius: len * 0.72, sign: L.value >= 0 ? 1 : -1 });
      }
      continue;
    }
    for (const f of L.faces) {
      const fi = bodies[f.body]?.faces[f.face];
      if (!fi) continue;
      const d = L.dir === 'normal' ? new Vector3(...fi.normal).negate() : new Vector3(...AX[L.dir]!);
      d.normalize();
      if (L.value < 0) d.negate();
      const tip = new Vector3(...fi.center);
      arrows.push({ key: `${L.id}-${f.body}-${f.face}`, o: tip.clone().addScaledVector(d, -len), d, color: 0xff9a1f });
    }
  }
  if (gravity.enabled && gravity.g !== 0 && bodies.length) {
    const gd = new Vector3(...(AX[gravity.dir] ?? [0, 0, -1]));
    if (gravity.g < 0) gd.negate();
    const go = new Vector3(hi.x + size * 0.14, centre.y, centre.z).addScaledVector(gd, -len * 0.6);
    arrows.push({ key: 'gravity-arrow', o: go, d: gd, color: 0xffe066 });
  }
  return (
    <>
      {arrows.map((a) => <arrowHelper key={a.key} args={[a.d, a.o, len, a.color, len * 0.3, len * 0.18]} />)}
      {torques.map((t) => <TorqueIndicator key={t.key} center={t.center} axis={t.axis} radius={t.radius} sign={t.sign} />)}
    </>
  );
}

function writeColors(
  col: Float32Array,
  vals: PlotField,
  nn: number,
  t: number,
  r: SimResult,
  cmap: SimColormap,
  effMin: number,
  effMax: number,
) {
  const span = effMax - effMin || 1;
  const staticOut = !isThermalOut(r.out) && r.study === 'static' ? r.out : null;
  for (let q = 0; q < nn; q++) {
    let val: number;
    if (vals.isFos && staticOut) {
      val = staticOut.active[q] ? Math.min(FOS_CLAMP, r.yieldMpa / Math.max(staticOut.vm[q]! * t, 1e-6)) : 0;
    } else {
      val = staticOut ? vals.v[q]! * t : vals.v[q]!;
    }
    const norm = (val - effMin) / span;
    const cc = colormap(vals.invert ? 1 - norm : norm, cmap);
    col[q * 3] = cc[0]; col[q * 3 + 1] = cc[1]; col[q * 3 + 2] = cc[2];
  }
}

// ---------------------------------------------------------------- results view
function ResultMesh({ r }: { r: SimResult }) {
  const plot = useSim((s) => s.plot);
  const scale0 = useSim((s) => s.scale);
  const mode = useSim((s) => s.shownMode);
  const animate = useSim((s) => s.animate);
  const ramp = useSim((s) => s.ramp);
  const showMinMax = useSim((s) => s.showMinMax);
  const clipAxis = useSim((s) => s.clipAxis);
  const clipPos = useSim((s) => s.clipPos);
  const clipFlip = useSim((s) => s.clipFlip);
  const isoClip = useSim((s) => s.isoClip);
  const isoThresh = useSim((s) => s.isoThresh);
  const cmap = useSim((s) => s.colormap);
  const legendMin = useSim((s) => s.legendMin);
  const legendMax = useSim((s) => s.legendMax);
  const pinnedProbes = useSim((s) => s.pinnedProbes);

  const { grid, out } = r;
  const thermal = isThermalOut(out);
  const NX = grid.nx + 1, NY = grid.ny + 1;
  const nn = out.active.length;
  const base = useMemo(() => {
    const p = new Float32Array(nn * 3);
    for (let q = 0; q < nn; q++) {
      const i = q % NX, j = Math.floor(q / NX) % NY, k = Math.floor(q / (NX * NY));
      p[q * 3] = grid.origin[0] + i * grid.h[0]; p[q * 3 + 1] = grid.origin[1] + j * grid.h[1]; p[q * 3 + 2] = grid.origin[2] + k * grid.h[2];
    }
    return p;
  }, [grid, nn, NX, NY]);
  const scale = scale0 > 0 ? scale0 : autoScale(r, mode);
  const u = thermal ? null : r.study === 'modal' ? (out.shapes?.[mode] ?? out.u) : out.u;
  const vals = useMemo(() => plotValues(r, plot, mode), [r, plot, mode]);
  const effMin = legendMin !== null && Number.isFinite(legendMin) ? legendMin : vals.min;
  const effMax = legendMax !== null && Number.isFinite(legendMax) ? legendMax : vals.max;

  // Build visible surface triangles: either full exterior surface, or clipped solid cross-section / iso-clipped hot-spots
  const visibleSurface = useMemo(() => {
    if (clipAxis === 'off' && !isoClip) return r.surface;
    const { nx, ny, nz, solid, origin, h } = grid;
    const keep = new Uint8Array(solid.length);
    const ai = clipAxis === 'x' ? 0 : clipAxis === 'y' ? 1 : 2;
    const nAx = clipAxis === 'x' ? nx : clipAxis === 'y' ? ny : nz;
    const cut = origin[ai]! + (clipPos / 100) * (nAx * h[ai]!);
    const isoCut = effMin + (isoThresh / 100) * (effMax - effMin);
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const e = i + j * nx + k * nx * ny;
      if (!solid[e]) continue;
      if (clipAxis !== 'off') {
        const idx = ai === 0 ? i : ai === 1 ? j : k;
        const center = origin[ai]! + (idx + 0.5) * h[ai]!;
        if (clipFlip ? center < cut : center > cut) continue;
      }
      if (isoClip) {
        let sum = 0;
        for (let c = 0; c < 8; c++) {
          const q = i + (c & 1) + (j + ((c >> 1) & 1)) * NX + (k + (c >> 2)) * NX * NY;
          sum += vals.v[q]!;
        }
        const avg = sum * 0.125;
        if (vals.isFos ? avg > isoCut : avg < isoCut) continue;
      }
      keep[e] = 1;
    }
    return voxelSurface({ ...grid, solid: keep }, out.active);
  }, [r.surface, grid, out.active, clipAxis, clipPos, clipFlip, isoClip, isoThresh, effMin, effMax, vals, NX, NY]);

  // Exact node indices of active min and max of the plotted field
  const extrema = useMemo(() => {
    let minNode = -1, maxNode = -1;
    let minVal = Infinity, maxVal = -Infinity;
    for (let q = 0; q < nn; q++) {
      if (!out.active[q]) continue;
      const x = vals.v[q]!;
      if (x < minVal) { minVal = x; minNode = q; }
      if (x > maxVal) { maxVal = x; maxNode = q; }
    }
    return { minNode, maxNode, minVal, maxVal };
  }, [nn, out.active, vals]);

  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    const pos = new Float32Array(nn * 3);
    for (let q = 0; q < nn * 3; q++) pos[q] = base[q]! + (u ? u[q]! * scale : 0);
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    const col = new Float32Array(nn * 3);
    writeColors(col, vals, nn, 1, r, cmap, effMin, effMax);
    g.setAttribute('color', new Float32BufferAttribute(col, 3));
    g.setIndex(new Uint32BufferAttribute(visibleSurface, 1));
    g.computeVertexNormals();
    return g;
  }, [r, nn, base, u, scale, vals, cmap, effMin, effMax, visibleSurface]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const maxPinRef = useRef<Group>(null);
  const minPinRef = useRef<Group>(null);
  const nodePosAt = (q: number, t = 1): [number, number, number] => [
    base[q * 3]! + (u ? u[q * 3]! * scale * t : 0),
    base[q * 3 + 1]! + (u ? u[q * 3 + 1]! * scale * t : 0),
    base[q * 3 + 2]! + (u ? u[q * 3 + 2]! * scale * t : 0),
  ];

  const isAnimating = !thermal && ((animate && r.study === 'modal') || (ramp && r.study === 'static'));
  useEffect(() => {
    if (isAnimating) return;
    // Reset deformed positions & colors back to full load (t = 1) when animation is stopped
    const pos = geometry.getAttribute('position') as Float32BufferAttribute;
    const a = pos.array as Float32Array;
    for (let q = 0; q < nn * 3; q++) a[q] = base[q]! + (u ? u[q]! * scale : 0);
    pos.needsUpdate = true;
    const col = geometry.getAttribute('color') as Float32BufferAttribute;
    writeColors(col.array as Float32Array, vals, nn, 1, r, cmap, effMin, effMax);
    col.needsUpdate = true;
    if (maxPinRef.current && extrema.maxNode >= 0) maxPinRef.current.position.set(...nodePosAt(extrema.maxNode, 1));
    if (minPinRef.current && extrema.minNode >= 0) minPinRef.current.position.set(...nodePosAt(extrema.minNode, 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAnimating, geometry, nn, base, u, scale, vals, r, cmap, effMin, effMax, extrema]);

  useFrame(({ clock }) => {
    if (!isAnimating) return;
    // modal: oscillate mode shape; static: ramp nodal values & displacement 0→100%→0 against fixed full-load [min, max]
    const isModal = animate && r.study === 'modal';
    const t = isModal ? Math.sin(clock.elapsedTime * 3) : (Math.sin(clock.elapsedTime * 1.2) + 1) / 2;
    const pos = geometry.getAttribute('position') as Float32BufferAttribute;
    const a = pos.array as Float32Array;
    for (let q = 0; q < nn * 3; q++) a[q] = base[q]! + (u ? u[q]! * scale * t : 0);
    pos.needsUpdate = true;
    if (maxPinRef.current && extrema.maxNode >= 0) maxPinRef.current.position.set(...nodePosAt(extrema.maxNode, t));
    if (minPinRef.current && extrema.minNode >= 0) minPinRef.current.position.set(...nodePosAt(extrema.minNode, t));
    if (!isModal) {
      const col = geometry.getAttribute('color') as Float32BufferAttribute;
      writeColors(col.array as Float32Array, vals, nn, t, r, cmap, effMin, effMax);
      col.needsUpdate = true;
    }
  });

  const nearestNode = (face: { a: number; b: number; c: number }, point: Vector3) => {
    const pa = geometry.getAttribute('position') as Float32BufferAttribute;
    let best = face.a, bd = Infinity;
    for (const vi of [face.a, face.b, face.c]) {
      const d = point.distanceToSquared(new Vector3(pa.getX(vi), pa.getY(vi), pa.getZ(vi)));
      if (d < bd) { bd = d; best = vi; }
    }
    return best;
  };

  const unitSuffix = vals.unit !== 'relative' ? ` ${vals.unit}` : '';
  return (
    <group>
      <mesh
        geometry={geometry}
        name="sim-result"
        onPointerMove={(e) => {
          e.stopPropagation();
          if (!e.face) return;
          const best = nearestNode(e.face, e.point);
          const rect = (e.nativeEvent.target as HTMLElement).getBoundingClientRect();
          useSim.setState({ probe: { x: e.nativeEvent.clientX - rect.left, y: e.nativeEvent.clientY - rect.top, text: formatProbeText(r, vals, plot, best) } });
        }}
        onPointerOut={() => useSim.setState({ probe: null })}
        onClick={(e) => {
          if (e.delta > 4 || !e.face) return;
          e.stopPropagation();
          addPinnedProbe(nearestNode(e.face, e.point));
        }}
      >
        <meshStandardMaterial vertexColors roughness={0.6} metalness={0} side={DoubleSide} flatShading />
      </mesh>
      {showMinMax && extrema.maxNode >= 0 && (
        <group ref={maxPinRef} position={nodePosAt(extrema.maxNode, 1)}>
          <Html style={{ pointerEvents: 'none', userSelect: 'none' }} zIndexRange={[10, 0]}>
            <div data-testid="sim-pin-max" className="flex -translate-x-1/2 -translate-y-full items-center gap-1 whitespace-nowrap rounded-md border border-red-400/80 bg-[#1a0f18]/90 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-red-200 shadow-md">
              <span className="inline-block h-2 w-2 rounded-full bg-red-400" />
              MAX: {formatFieldVal(extrema.maxVal, plot)}{unitSuffix}
            </div>
          </Html>
        </group>
      )}
      {showMinMax && extrema.minNode >= 0 && extrema.minNode !== extrema.maxNode && (
        <group ref={minPinRef} position={nodePosAt(extrema.minNode, 1)}>
          <Html style={{ pointerEvents: 'none', userSelect: 'none' }} zIndexRange={[10, 0]}>
            <div data-testid="sim-pin-min" className="flex -translate-x-1/2 translate-y-1 items-center gap-1 whitespace-nowrap rounded-md border border-sky-400/80 bg-[#0f1620]/90 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-sky-200 shadow-md">
              <span className="inline-block h-2 w-2 rounded-full bg-sky-400" />
              MIN: {formatFieldVal(extrema.minVal, plot)}{unitSuffix}
            </div>
          </Html>
        </group>
      )}
      {pinnedProbes.map((p) => {
        if (p.node < 0 || p.node >= nn || !out.active[p.node]) return null;
        return (
          <group key={p.id} position={nodePosAt(p.node, 1)}>
            <Html zIndexRange={[20, 0]}>
              <div data-testid="sim-pinned-probe" className="flex items-center gap-1 whitespace-nowrap rounded-md border border-amber-300/80 bg-[#181421]/95 px-1.5 py-0.5 font-mono text-[10.5px] text-amber-100 shadow-md">
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-300" />
                <span>{formatProbeText(r, vals, plot, p.node)}</span>
                <button
                  type="button"
                  aria-label="Remove probe"
                  className="ml-0.5 rounded px-0.5 text-amber-300 hover:bg-white/15"
                  onClick={(e) => { e.stopPropagation(); removePinnedProbe(p.id); }}
                >
                  ×
                </button>
              </div>
            </Html>
          </group>
        );
      })}
    </group>
  );
}

function Ghost({ bodies }: { bodies: BodyMesh[] }) {
  const g = useMemo(() => {
    const n = bodies.reduce((a, b) => a + b.lines.length, 0);
    const p = new Float32Array(n);
    let o = 0;
    for (const b of bodies) { p.set(b.lines, o); o += b.lines.length; }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(p, 3));
    return geo;
  }, [bodies]);
  useEffect(() => () => g.dispose(), [g]);
  return <lineSegments geometry={g}><lineBasicMaterial color="#8d86a0" transparent opacity={0.45} /></lineSegments>;
}

function Fit({ bodies }: { bodies: BodyMesh[] }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const key = bodies.length ? bodies.map((b) => b.bbox.flat().join(',')).join('|') : '';
  useEffect(() => {
    if (!controls) return;
    const { centre, size } = modelSize(bodies);
    const r = Math.max(20, size / 2);
    camera.position.copy(centre.clone().add(new Vector3(0.8, -1, 0.7).normalize().multiplyScalar(r * 3)));
    camera.up.set(0, 0, 1);
    camera.near = r / 100; camera.far = r * 400;
    camera.updateProjectionMatrix();
    controls.target.copy(centre);
    controls.update();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, controls]);
  return null;
}

function SimView() {
  const build = useCadStore((s) => s.build);
  const bodies = useMemo(() => build?.bodies ?? [], [build]);
  const view = useSim((s) => s.view);
  const result = useSim((s) => s.result);
  const showRes = view === 'results' && result;
  return (
    <Canvas className="!absolute inset-0" dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true }} camera={{ fov: 35, near: 0.1, far: 50000, position: [90, -120, 100], up: [0, 0, 1] }} data-testid="sim-canvas">
      <color attach="background" args={['#120d18']} />
      <hemisphereLight args={['#ffffff', '#2a2233', 1.3]} position={[0, 0, 1]} />
      <directionalLight intensity={1.5} position={[1, -1.5, 2.2]} />
      <directionalLight intensity={0.5} position={[-1.6, -0.6, 0.6]} />
      <gridHelper args={[400, 40, '#4a3d5c', '#2a2233']} rotation={[Math.PI / 2, 0, 0]} />
      {showRes ? <><ResultMesh r={result} /><Ghost bodies={result.bodies} /></> : <>{bodies.map((b, i) => <SetupBody key={i} body={b} index={i} />)}<LoadArrows bodies={bodies} /></>}
      <OrbitControls makeDefault enableDamping={false} screenSpacePanning />
      <Fit bodies={bodies} />
      <GizmoHelper alignment="bottom-right" margin={[64, 64]}><GizmoViewport axisColors={['#ff8a8a', '#8dde8d', '#8ab8ff']} labelColor="#0e0a13" /></GizmoHelper>
    </Canvas>
  );
}

function Legend() {
  const r = useSim((s) => s.result);
  const plot = useSim((s) => s.plot);
  const mode = useSim((s) => s.shownMode);
  const scale0 = useSim((s) => s.scale);
  const view = useSim((s) => s.view);
  const cmap = useSim((s) => s.colormap);
  const legendMin = useSim((s) => s.legendMin);
  const legendMax = useSim((s) => s.legendMax);
  if (!r || view !== 'results') return null;
  const thermal = isThermalOut(r.out);
  const v = plotValues(r, plot, mode);
  const effMin = legendMin !== null && Number.isFinite(legendMin) ? legendMin : v.min;
  const effMax = legendMax !== null && Number.isFinite(legendMax) ? legendMax : v.max;
  const ticks = [1, 0.75, 0.5, 0.25, 0];
  const scale = scale0 > 0 ? scale0 : autoScale(r, mode);
  const fmtTick = (x: number) => formatFieldVal(x, plot);
  const clamped = legendMin !== null || legendMax !== null;
  return (
    <div className="pointer-events-none absolute right-3 top-3 flex flex-col gap-1 rounded-[9px] border border-line bg-surface/90 p-2 text-[11.5px] backdrop-blur" data-testid="sim-legend">
      <strong>{v.title}{v.unit !== 'relative' ? ` (${v.unit})` : ''}</strong>
      <div className="flex gap-2">
        <div className="h-[160px] w-4 rounded" style={{ background: colormapGradientCss(cmap, Boolean(v.invert), 'to top') }} />
        <div className="flex h-[160px] flex-col justify-between font-mono" data-testid="sim-legend-ticks">
          {ticks.map((t) => <span key={t}>{fmtTick(effMin + (effMax - effMin) * t)}</span>)}
        </div>
      </div>
      {clamped && <span className="text-[10.5px] text-accent-soft">Custom legend range</span>}
      {r.study === 'static' && (plot === 'vm' || plot === 'fos' || plot === 's1' || plot === 'tauMax') && <span className="text-muted">Yield {r.yieldMpa} MPa</span>}
      {!thermal && <span className="text-muted">Deformation ×{fmt(scale, 2)}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- side panel
const sel = 'rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px]';
const sec = 'border-b border-line px-3 py-2.5';
const h3 = 'm-0 mb-1.5 text-[11.5px] font-extrabold uppercase tracking-[0.9px] text-muted';
const DIRS: Array<[SimLoad['dir'], string]> = [['normal', 'Normal to face'], ['-z', '−Z'], ['+z', '+Z'], ['-x', '−X'], ['+x', '+X'], ['-y', '−Y'], ['+y', '+Y']];
const GRAV_DIRS: Array<[AxisDir, string]> = [['-z', '−Z'], ['+z', '+Z'], ['-y', '−Y'], ['+y', '+Y'], ['-x', '−X'], ['+x', '+X']];
const CONV_PRESETS: Array<[string, number]> = [['Still air 10', 10], ['Forced air 50', 50], ['Water 500', 500]];

function Side() {
  const s = useSim();
  const build = useCadStore((x) => x.build);
  const bodies = useMemo(() => build?.bodies ?? [], [build]);
  const [flow, setFlow] = useState(false);
  const mat = simMaterial(s.material, s.customMat);
  const est = useMemo(() => estimateElements(bodies, s.res), [bodies, s.res]);
  const faceName = (b: number, f: number) => { const fi = bodies[b]?.faces[f]; return fi ? `${fi.type.toLowerCase()} face ${f}` : `face ${f} (missing)`; };
  const r = s.result;
  const stale = r && r.bodies !== bodies;
  const activeVals = useMemo(() => (r ? plotValues(r, s.plot, s.shownMode) : null), [r, s.plot, s.shownMode]);
  const staticExtrema = useMemo(() => {
    if (!r || r.study !== 'static' || isThermalOut(r.out)) return null;
    const [, maxS1] = r.out.s1 ? activeRange(r.out.s1, r.out.active) : [0, 0];
    const [minS3] = r.out.s3 ? activeRange(r.out.s3, r.out.active) : [0, 0];
    const [, maxTau] = r.out.tauMax ? activeRange(r.out.tauMax, r.out.active) : [0, 0];
    return { maxS1, minS3, maxTau };
  }, [r]);
  const effMin = activeVals ? (s.legendMin !== null && Number.isFinite(s.legendMin) ? s.legendMin : activeVals.min) : 0;
  const effMax = activeVals ? (s.legendMax !== null && Number.isFinite(s.legendMax) ? s.legendMax : activeVals.max) : 1;
  const isoCutVal = effMin + (s.isoThresh / 100) * (effMax - effMin);

  return (
    <aside className="flex w-[308px] shrink-0 flex-col overflow-y-auto border-r border-line bg-surface text-[12.5px] max-md:w-[250px]" data-testid="sim-side">
      <section className={sec}>
        <h3 className={h3}><Ico name="sim" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Study</h3>
        <div className="grid grid-cols-3 gap-1" role="group" aria-label="Study type">
          {(['static', 'modal', 'thermal'] as const).map((t) => (
            <button key={t} type="button" aria-pressed={s.study === t} data-testid={`sim-study-${t}`} onClick={() => useSim.setState({ study: t, pick: 'none' })} className={`rounded-md border px-1 py-1 text-[11px] font-bold ${s.study === t ? 'border-accent-soft bg-accent-soft/20 text-ink' : 'border-line text-muted hover:bg-surface-3'}`}>
              {t === 'static' ? 'Static stress' : t === 'modal' ? 'Frequency' : 'Thermal'}
            </button>
          ))}
        </div>
        <label className="mt-1.5 flex items-center justify-between gap-2">Material
          <select className={`${sel} max-w-[175px]`} value={s.material} data-testid="sim-material" onChange={(e) => useSim.setState({ material: e.target.value })}>
            {SIM_MATERIALS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            <option value="custom">Custom material</option>
          </select>
        </label>
        {s.material === 'custom' && (
          <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-md border border-line bg-surface-2/40 p-1.5 text-[11px]" data-testid="sim-custom-mat">
            <label className="flex flex-col gap-0.5">
              <span className="text-muted">E (MPa)</span>
              <input type="number" min={1} step={100} className={`${sel} w-full font-mono text-[11px]`} value={s.customMat.E} data-testid="sim-custom-E" onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateCustomMat({ E: v }); }} />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-muted">ν (Poisson)</span>
              <input type="number" min={0} max={0.49} step={0.01} className={`${sel} w-full font-mono text-[11px]`} value={s.customMat.nu} data-testid="sim-custom-nu" onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateCustomMat({ nu: v }); }} />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-muted">Yield (MPa)</span>
              <input type="number" min={0.1} step={5} className={`${sel} w-full font-mono text-[11px]`} value={s.customMat.yield} data-testid="sim-custom-yield" onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateCustomMat({ yield: v }); }} />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-muted">Density (kg/m³)</span>
              <input type="number" min={1} step={50} className={`${sel} w-full font-mono text-[11px]`} value={s.customMat.density} data-testid="sim-custom-density" onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateCustomMat({ density: v }); }} />
            </label>
            <label className="col-span-2 flex items-center justify-between gap-2">
              <span className="text-muted">Conductivity k (W/m·K)</span>
              <input type="number" min={0.001} step={1} className={`${sel} w-[96px] font-mono text-[11px]`} value={s.customMat.k} data-testid="sim-custom-k" onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateCustomMat({ k: v }); }} />
            </label>
          </div>
        )}
        <p className="m-0 mt-1 font-mono text-[11px] text-muted">E {fmt(mat.E)} MPa · ν {mat.nu} · yield {mat.yield} MPa · {mat.density} kg/m³ · k {mat.k} W/m·K</p>
        {mat.note && <p className="m-0 text-[11px] text-warn">{mat.note}</p>}
        <label className="mt-1.5 flex flex-col gap-0.5">Mesh: {s.res} elements on the longest side (~{est.toLocaleString()} elements)
          <input type="range" min={8} max={90} value={s.res} data-testid="sim-res" onChange={(e) => useSim.setState({ res: Number(e.target.value) })} />
        </label>
        {s.study === 'modal' && <label className="mt-1 flex items-center justify-between">Modes<select className={sel} value={s.modes} data-testid="sim-modes" onChange={(e) => useSim.setState({ modes: Number(e.target.value) })}>{[1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}</select></label>}
        <details className="mt-1.5 rounded-md border border-line/70 px-2 py-1" data-testid="sim-solver-settings">
          <summary className="cursor-pointer select-none text-[11.5px] font-bold text-muted">Solver settings</summary>
          <div className="mt-1.5 flex flex-col gap-1 text-[11.5px]">
            <label className="flex items-center justify-between gap-2">
              <span className="text-muted">Tolerance</span>
              <select className={`${sel} font-mono`} value={s.tol} data-testid="sim-tol" onChange={(e) => useSim.setState({ tol: Number(e.target.value) })}>
                <option value={0}>Auto</option>
                {[1e-4, 1e-5, 1e-6, 1e-7, 1e-8, 1e-9, 1e-10].map((v) => <option key={v} value={v}>{v.toExponential(0)}</option>)}
              </select>
            </label>
            <label className="flex items-center justify-between gap-2">
              <span className="text-muted">Max iterations (0 = auto)</span>
              <input type="number" min={0} max={200000} step={500} className={`${sel} w-[82px] font-mono`} value={s.maxIter} data-testid="sim-max-iter" onChange={(e) => useSim.setState({ maxIter: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
            </label>
          </div>
        </details>
      </section>
      {s.study !== 'thermal' && (
        <section className={sec}>
          <h3 className={h3}><Ico name="fix" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Fixtures ({s.fixed.length})</h3>
          <Button className="!min-h-7 w-full text-xs" data-testid="sim-pick-fixed" aria-pressed={s.pick === 'fixed'} onClick={() => useSim.setState({ pick: s.pick === 'fixed' ? 'none' : 'fixed', view: 'setup' })}>{s.pick === 'fixed' ? 'Done picking fixed faces' : 'Pick fixed faces'}</Button>
          <ul className="m-0 mt-1.5 list-none p-0">
            {s.fixed.map((f) => {
              const mode: FixtureMode = f.mode ?? (f.dof === undefined || f.dof === 7 ? 'fixed' : 'roller');
              const dof = f.dof ?? 7;
              const fi = bodies[f.body]?.faces[f.face];
              const symMask = fi ? symmetryDof(fi.normal) : 4;
              const symAxis = symMask === 1 ? 'X' : symMask === 2 ? 'Y' : 'Z';
              return (
                <li key={`${f.body}-${f.face}`} className="mb-1 rounded-md border border-line p-1.5 text-[11.5px]" data-testid="sim-fixture">
                  <div className="flex items-center justify-between gap-1">
                    <span className={mode === 'fixed' ? 'text-[#6f9bff]' : 'text-[#5cc4ff]'}>● {faceName(f.body, f.face)}</span>
                    <button type="button" aria-label="Remove" className="rounded p-0.5 text-muted hover:bg-surface-3" onClick={() => useSim.setState({ fixed: s.fixed.filter((x) => x !== f) })}><Ico name="delete" size={12} /></button>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <select
                      className={`${sel} text-[11px]`}
                      value={mode}
                      data-testid="sim-fixture-mode"
                      onChange={(e) => {
                        const next = e.target.value as FixtureMode;
                        if (next === 'fixed') updateFixture(f.body, f.face, { mode: 'fixed', dof: 7 });
                        else if (next === 'symmetry') updateFixture(f.body, f.face, { mode: 'symmetry', dof: symMask });
                        else updateFixture(f.body, f.face, { mode: 'roller', dof: dof || 4 });
                      }}
                    >
                      <option value="fixed">Fixed (XYZ)</option>
                      <option value="roller">Roller / Custom</option>
                      <option value="symmetry">Symmetry (Normal)</option>
                    </select>
                    {mode === 'roller' && (
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px]" data-testid="sim-fixture-dofs">
                        {(['X', 'Y', 'Z'] as const).map((ax, bit) => (
                          <label key={ax} className="inline-flex cursor-pointer items-center gap-0.5">
                            <input
                              type="checkbox"
                              checked={Boolean(dof & (1 << bit))}
                              onChange={(e) => {
                                const nextDof = e.target.checked ? (dof | (1 << bit)) : (dof & ~(1 << bit));
                                updateFixture(f.body, f.face, { mode: 'roller', dof: nextDof });
                              }}
                            />
                            {ax}
                          </label>
                        ))}
                      </span>
                    )}
                    {mode === 'symmetry' && <span className="font-mono text-[10.5px] text-muted">locks {symAxis}</span>}
                  </div>
                  {mode === 'roller' && dof === 0 && <p className="m-0 mt-0.5 text-[10.5px] text-warn">No axes locked on this face.</p>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {s.study === 'static' && (
        <section className={sec}>
          <h3 className={h3}><Ico name="down" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Loads ({s.loads.filter((l) => l.kind !== 'flux').length + (s.gravity.enabled ? 1 : 0)})</h3>
          <div className="mb-1.5 rounded-md border border-line bg-surface-2/40 p-1.5 text-[11.5px]" data-testid="sim-gravity-box">
            <div className="flex items-center justify-between gap-1.5">
              <label className="inline-flex cursor-pointer items-center gap-1.5 font-bold">
                <input type="checkbox" checked={s.gravity.enabled} data-testid="sim-gravity-enabled" onChange={(e) => updateGravity({ enabled: e.target.checked })} />
                Gravity
              </label>
              {s.gravity.enabled && (
                <div className="flex items-center gap-1">
                  <input type="number" step={0.01} className={`${sel} w-[64px] font-mono text-[11px]`} value={s.gravity.g} data-testid="sim-gravity-g" onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) updateGravity({ g: v }); }} />
                  <span className="text-[10.5px] text-muted">m/s²</span>
                  <select className={`${sel} text-[11px]`} value={s.gravity.dir} data-testid="sim-gravity-dir" onChange={(e) => updateGravity({ dir: e.target.value as AxisDir })}>
                    {GRAV_DIRS.map(([d, l]) => <option key={d} value={d}>{l}</option>)}
                  </select>
                </div>
              )}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1">
            <Button className="!min-h-7 !px-1.5 text-[11.5px]" data-testid="sim-add-force" onClick={() => { addLoad('force'); useSim.setState({ view: 'setup' }); }}>+ Force</Button>
            <Button className="!min-h-7 !px-1.5 text-[11.5px]" data-testid="sim-add-pressure" onClick={() => { addLoad('pressure'); useSim.setState({ view: 'setup' }); }}>+ Pressure</Button>
            <Button className="!min-h-7 !px-1.5 text-[11.5px]" data-testid="sim-add-torque" onClick={() => { addLoad('torque'); useSim.setState({ view: 'setup' }); }}>+ Torque</Button>
          </div>
          <ul className="m-0 mt-1.5 list-none p-0">
            {s.loads.filter((l) => l.kind !== 'flux').map((L) => (
              <li key={L.id} className={`mb-1 rounded-md border p-1.5 ${s.activeLoad === L.id ? 'border-accent-soft' : 'border-line'}`} data-testid="sim-load">
                <div className="flex items-center gap-1">
                  <button type="button" className="min-w-0 flex-1 truncate text-left font-bold" onClick={() => useSim.setState({ activeLoad: L.id })}>
                    <span className={L.kind === 'torque' ? 'text-[#f062d0]' : 'text-[#ff9a1f]'}>● </span>
                    {L.kind === 'force' ? 'Force' : L.kind === 'pressure' ? 'Pressure' : 'Torque'} · {L.faces.length} face{L.faces.length === 1 ? '' : 's'}
                  </button>
                  <button type="button" className="rounded px-1 text-[11px] font-bold text-accent-soft hover:bg-surface-3" data-testid="sim-load-pick" onClick={() => useSim.setState({ activeLoad: L.id, pick: s.pick === 'load' && s.activeLoad === L.id ? 'none' : 'load', view: 'setup' })}>{s.pick === 'load' && s.activeLoad === L.id ? 'Done' : 'Pick faces'}</button>
                  <button type="button" aria-label="Remove load" className="rounded p-0.5 text-muted hover:bg-surface-3" onClick={() => removeLoad(L.id)}><Ico name="delete" size={12} /></button>
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <input type="number" className={`${sel} w-[72px] font-mono`} value={L.value} data-testid="sim-load-value" onChange={(e) => updateLoad(L.id, { value: Number(e.target.value) })} />
                  <span className="text-[11px] text-muted">{L.kind === 'force' ? 'N' : L.kind === 'pressure' ? 'MPa' : 'N·m'}</span>
                  <select className={`${sel} min-w-0 flex-1`} value={L.dir} data-testid="sim-load-dir" onChange={(e) => updateLoad(L.id, { dir: e.target.value as SimLoad['dir'] })}>
                    {DIRS.map(([d, l]) => <option key={d} value={d}>{L.kind === 'torque' && d === 'normal' ? 'Face normal axis' : l}</option>)}
                  </select>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {s.study === 'thermal' && (
        <>
          <section className={sec}>
            <h3 className={h3}><Ico name="fix" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Fixed temperature ({s.tempBCs.length})</h3>
            <Button className="!min-h-7 w-full text-xs" data-testid="sim-add-temp" onClick={() => { addTempBC(); useSim.setState({ view: 'setup' }); }}>+ Temperature BC</Button>
            <ul className="m-0 mt-1.5 list-none p-0">
              {s.tempBCs.map((T) => (
                <li key={T.id} className={`mb-1 rounded-md border p-1.5 ${s.activeTemp === T.id ? 'border-accent-soft' : 'border-line'}`} data-testid="sim-temp">
                  <div className="flex items-center gap-1">
                    <button type="button" className="min-w-0 flex-1 truncate text-left font-bold" onClick={() => useSim.setState({ activeTemp: T.id })}><span className="text-[#22c7e8]">● </span>Temp · {T.faces.length} face{T.faces.length === 1 ? '' : 's'}</button>
                    <button type="button" className="rounded px-1 text-[11px] font-bold text-accent-soft hover:bg-surface-3" data-testid="sim-temp-pick" onClick={() => useSim.setState({ activeTemp: T.id, pick: s.pick === 'temp' && s.activeTemp === T.id ? 'none' : 'temp', view: 'setup' })}>{s.pick === 'temp' && s.activeTemp === T.id ? 'Done' : 'Pick faces'}</button>
                    <button type="button" aria-label="Remove temperature BC" className="rounded p-0.5 text-muted hover:bg-surface-3" onClick={() => removeTempBC(T.id)}><Ico name="delete" size={12} /></button>
                  </div>
                  <div className="mt-1 flex items-center gap-1">
                    <input type="number" className={`${sel} w-[78px] font-mono`} value={T.value} data-testid="sim-temp-value" onChange={(e) => updateTempBC(T.id, { value: Number(e.target.value) })} />
                    <span className="text-muted">°C</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <section className={sec}>
            <h3 className={h3}><Ico name="analysis" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Convection ({s.convBCs.length})</h3>
            <Button className="!min-h-7 w-full text-xs" data-testid="sim-add-conv" onClick={() => { addConvBC(); useSim.setState({ view: 'setup' }); }}>+ Convection</Button>
            <ul className="m-0 mt-1.5 list-none p-0">
              {s.convBCs.map((C) => (
                <li key={C.id} className={`mb-1 rounded-md border p-1.5 ${s.activeConv === C.id ? 'border-accent-soft' : 'border-line'}`} data-testid="sim-conv">
                  <div className="flex items-center gap-1">
                    <button type="button" className="min-w-0 flex-1 truncate text-left font-bold" onClick={() => useSim.setState({ activeConv: C.id })}><span className="text-[#16c47f]">● </span>Conv · {C.faces.length} face{C.faces.length === 1 ? '' : 's'}</button>
                    <button type="button" className="rounded px-1 text-[11px] font-bold text-accent-soft hover:bg-surface-3" data-testid="sim-conv-pick" onClick={() => useSim.setState({ activeConv: C.id, pick: s.pick === 'conv' && s.activeConv === C.id ? 'none' : 'conv', view: 'setup' })}>{s.pick === 'conv' && s.activeConv === C.id ? 'Done' : 'Pick faces'}</button>
                    <button type="button" aria-label="Remove convection BC" className="rounded p-0.5 text-muted hover:bg-surface-3" onClick={() => removeConvBC(C.id)}><Ico name="delete" size={12} /></button>
                  </div>
                  <div className="mt-1 grid grid-cols-2 gap-1 text-[11px]">
                    <label className="flex items-center gap-1">
                      <span className="text-muted">h</span>
                      <input type="number" min={0} step={5} className={`${sel} min-w-0 flex-1 font-mono text-[11px]`} value={C.h} data-testid="sim-conv-h" onChange={(e) => updateConvBC(C.id, { h: Math.max(0, Number(e.target.value) || 0) })} />
                      <span className="text-[10px] text-muted">W/m²K</span>
                    </label>
                    <label className="flex items-center gap-1">
                      <span className="text-muted">T∞</span>
                      <input type="number" step={1} className={`${sel} min-w-0 flex-1 font-mono text-[11px]`} value={C.tInf} data-testid="sim-conv-tinf" onChange={(e) => updateConvBC(C.id, { tInf: Number(e.target.value) })} />
                      <span className="text-[10px] text-muted">°C</span>
                    </label>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {CONV_PRESETS.map(([label, hVal]) => (
                      <button key={label} type="button" className={`rounded border px-1 py-0.5 text-[10px] ${C.h === hVal ? 'border-accent-soft bg-accent-soft/20 text-ink' : 'border-line text-muted hover:bg-surface-3'}`} onClick={() => updateConvBC(C.id, { h: hVal })}>
                        {label}
                      </button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <section className={sec}>
            <h3 className={h3}><Ico name="light" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Heat power (W) ({s.loads.filter((l) => l.kind === 'flux').length})</h3>
            <Button className="!min-h-7 w-full text-xs" data-testid="sim-add-flux" onClick={() => { addLoad('flux'); useSim.setState({ view: 'setup' }); }}>+ Heat power (W)</Button>
            <ul className="m-0 mt-1.5 list-none p-0">
              {s.loads.filter((l) => l.kind === 'flux').map((L) => (
                <li key={L.id} className={`mb-1 rounded-md border p-1.5 ${s.activeLoad === L.id ? 'border-accent-soft' : 'border-line'}`} data-testid="sim-load">
                  <div className="flex items-center gap-1">
                    <button type="button" className="min-w-0 flex-1 truncate text-left font-bold" onClick={() => useSim.setState({ activeLoad: L.id })}><span className="text-[#ff5a36]">● </span>Power · {L.faces.length} face{L.faces.length === 1 ? '' : 's'}</button>
                    <button type="button" className="rounded px-1 text-[11px] font-bold text-accent-soft hover:bg-surface-3" data-testid="sim-load-pick" onClick={() => useSim.setState({ activeLoad: L.id, pick: s.pick === 'load' && s.activeLoad === L.id ? 'none' : 'load', view: 'setup' })}>{s.pick === 'load' && s.activeLoad === L.id ? 'Done' : 'Pick faces'}</button>
                    <button type="button" aria-label="Remove load" className="rounded p-0.5 text-muted hover:bg-surface-3" onClick={() => removeLoad(L.id)}><Ico name="delete" size={12} /></button>
                  </div>
                  <div className="mt-1 flex items-center gap-1">
                    <input type="number" className={`${sel} w-[78px] font-mono`} value={L.value} data-testid="sim-load-value" onChange={(e) => updateLoad(L.id, { value: Number(e.target.value) })} />
                    <span className="text-muted">W total</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      <section className={sec}>
        {s.running ? (
          <div className="flex flex-col gap-1" data-testid="sim-progress">
            <div className="h-1.5 overflow-hidden rounded bg-surface-3"><div className="h-full bg-accent" style={{ width: `${Math.round((s.progress?.frac ?? 0) * 100)}%` }} /></div>
            <span className="text-[11.5px] text-muted">{s.progress?.msg}</span>
            <Button className="!min-h-7 text-xs" onClick={() => cancelFea()}>Cancel</Button>
          </div>
        ) : (
          <Button variant="primary" className="!min-h-8 w-full text-xs" data-testid="sim-run" disabled={!bodies.length} onClick={() => void runSimulation(bodies).catch(() => undefined)}><span className="inline-flex items-center gap-1"><Ico name="sim" size={15} /> Run {s.study === 'static' ? 'static study' : s.study === 'thermal' ? 'thermal study' : 'frequency study'}</span></Button>
        )}
        <Button className="!min-h-8 mt-1 w-full text-xs" data-testid="sim-flow" disabled={!bodies.length} onClick={() => setFlow(true)}>Flow (wind / water tunnel)…</Button>
        {flow && <FlowDialog bodies={bodies} onClose={() => setFlow(false)} />}
        {s.error && <p className="m-0 mt-1 text-[11.5px] text-err" data-testid="sim-error">{s.error}</p>}
      </section>
      {r && (
        <section className={sec} data-testid="sim-results">
          <h3 className={h3}><Ico name="analyze" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Results {stale && <span className="text-warn">(part changed — run again)</span>}</h3>
          <div className="grid grid-cols-2 gap-1" role="group">
            <button type="button" aria-pressed={s.view === 'setup'} onClick={() => useSim.setState({ view: 'setup' })} className={`rounded-md border px-1 py-0.5 text-[11.5px] font-bold ${s.view === 'setup' ? 'border-accent-soft bg-accent-soft/20' : 'border-line text-muted'}`}>Setup</button>
            <button type="button" aria-pressed={s.view === 'results'} data-testid="sim-show-results" onClick={() => useSim.setState({ view: 'results', pick: 'none' })} className={`rounded-md border px-1 py-0.5 text-[11.5px] font-bold ${s.view === 'results' ? 'border-accent-soft bg-accent-soft/20' : 'border-line text-muted'}`}>Results</button>
          </div>
          {!r.out.converged && (
            <p role="alert" data-testid="sim-unconverged" className="m-0 mt-1.5 rounded border border-warn/60 bg-warn/10 px-2 py-1 text-[11.5px] text-warn">
              Solver did not converge within {r.out.iterations} iterations (residual {r.out.residual.toExponential(2)}). Raise Max iterations in Solver settings or check supports.
            </p>
          )}
          {isThermalOut(r.out) ? (
            <table className="mt-1.5 w-full text-[12px]"><tbody>
              <tr><td className="text-muted">Min temperature</td><td className="text-right font-mono" data-testid="sim-min-t">{fmt(r.out.minT)} °C</td></tr>
              <tr><td className="text-muted">Max temperature</td><td className="text-right font-mono" data-testid="sim-max-t">{fmt(r.out.maxT)} °C</td></tr>
              <tr><td className="text-muted">Heat flow (boundary)</td><td className="text-right font-mono">{fmt(r.out.heatFlow)} W</td></tr>
              <tr><td className="text-muted">Elements · DOF</td><td className="text-right font-mono">{r.out.elements.toLocaleString()} · {r.out.dofs.toLocaleString()}</td></tr>
              <tr><td className="text-muted">CG iterations</td><td className="text-right font-mono">{r.out.iterations} ({(r.out.ms / 1000).toFixed(1)} s)</td></tr>
              <tr><td className="text-muted">Final residual</td><td className="text-right font-mono">{r.out.residual.toExponential(2)}</td></tr>
            </tbody></table>
          ) : r.study === 'static' ? (
            <table className="mt-1.5 w-full text-[12px]"><tbody>
              <tr><td className="text-muted">Max von Mises</td><td className="text-right font-mono" data-testid="sim-max-vm">{fmt(r.out.maxVm)} MPa</td></tr>
              <tr><td className="text-muted">Max σvm (elem)</td><td className="text-right font-mono">{fmt(r.out.maxVmElem)} MPa</td></tr>
              {staticExtrema && r.out.s1 && <tr><td className="text-muted">Principal σ₁ / σ₃</td><td className="text-right font-mono text-[11px]">{fmt(staticExtrema.maxS1)} / {fmt(staticExtrema.minS3)} MPa</td></tr>}
              {staticExtrema && r.out.tauMax && <tr><td className="text-muted">Max Shear τmax</td><td className="text-right font-mono">{fmt(staticExtrema.maxTau)} MPa</td></tr>}
              <tr><td className="text-muted">Max displacement</td><td className="text-right font-mono" data-testid="sim-max-disp">{fmt(r.out.maxDisp)} mm</td></tr>
              <tr><td className="text-muted">Factor of safety</td><td className={`text-right font-mono font-bold ${r.fos < 1 ? 'text-err' : r.fos < 2 ? 'text-warn' : ''}`} data-testid="sim-fos">{fmt(r.fos, 2)}</td></tr>
              <tr><td className="text-muted">Reaction |R|</td><td className="text-right font-mono">{fmt(Math.hypot(...r.out.reaction))} N</td></tr>
              <tr><td className="text-muted">Reaction (xyz)</td><td className="text-right font-mono text-[10.5px]">({fmt(r.out.reaction[0], 2)}, {fmt(r.out.reaction[1], 2)}, {fmt(r.out.reaction[2], 2)})</td></tr>
              <tr><td className="text-muted">Applied (xyz)</td><td className="text-right font-mono text-[10.5px]">({fmt(r.out.applied[0], 2)}, {fmt(r.out.applied[1], 2)}, {fmt(r.out.applied[2], 2)})</td></tr>
              <tr><td className="text-muted">Balance |R+F|</td><td className="text-right font-mono">{fmt(Math.hypot(r.out.reaction[0] + r.out.applied[0], r.out.reaction[1] + r.out.applied[1], r.out.reaction[2] + r.out.applied[2]), 2)} N</td></tr>
              <tr><td className="text-muted">Elements · DOF</td><td className="text-right font-mono">{r.out.elements.toLocaleString()} · {r.out.dofs.toLocaleString()}</td></tr>
              <tr><td className="text-muted">CG iterations</td><td className="text-right font-mono">{r.out.iterations} ({(r.out.ms / 1000).toFixed(1)} s)</td></tr>
              <tr><td className="text-muted">Final residual</td><td className="text-right font-mono">{r.out.residual.toExponential(2)}</td></tr>
            </tbody></table>
          ) : (
            <>
              <ul className="m-0 mt-1.5 list-none p-0" data-testid="sim-freqs">
                {(r.out.freqs ?? []).map((f: number, i: number) => <li key={i}><button type="button" className={`flex w-full justify-between rounded px-1 ${s.shownMode === i ? 'bg-accent-soft/20' : ''}`} onClick={() => useSim.setState({ shownMode: i, view: 'results' })}><span>Mode {i + 1}</span><span className="font-mono" data-testid="sim-freq">{fmt(f, 4)} Hz</span></button></li>)}
              </ul>
              <table className="mt-1.5 w-full text-[12px]"><tbody>
                <tr><td className="text-muted">Elements · DOF</td><td className="text-right font-mono">{r.out.elements.toLocaleString()} · {r.out.dofs.toLocaleString()}</td></tr>
                <tr><td className="text-muted">CG iterations</td><td className="text-right font-mono">{r.out.iterations} ({(r.out.ms / 1000).toFixed(1)} s)</td></tr>
                <tr><td className="text-muted">Final residual</td><td className="text-right font-mono">{r.out.residual.toExponential(2)}</td></tr>
              </tbody></table>
            </>
          )}
          {!isThermalOut(r.out) && r.out.floating > 0 && <p className="m-0 mt-1 text-[11.5px] text-warn">{r.out.floating} elements are not connected to a support and were left out.</p>}
          {isThermalOut(r.out) && r.out.floating > 0 && <p className="m-0 mt-1 text-[11.5px] text-warn">{r.out.floating} elements are not connected to a temperature or convection boundary and were left out.</p>}
          <div className="mt-1.5 flex flex-col gap-1.5">
            {r.study === 'static' && (
              <label className="flex items-center justify-between gap-2">Plot
                <select className={sel} value={s.plot} data-testid="sim-plot" onChange={(e) => useSim.setState({ plot: e.target.value as SimPlot, legendMin: null, legendMax: null })}>
                  <option value="vm">von Mises (MPa)</option>
                  <option value="s1">Max Principal σ₁ (MPa)</option>
                  <option value="s3">Min Principal σ₃ (MPa)</option>
                  <option value="tauMax">Max Shear τmax (MPa)</option>
                  <option value="disp">Displacement |u| (mm)</option>
                  <option value="fos">Factor of Safety</option>
                  <option value="sxx">Stress σxx (MPa)</option>
                  <option value="syy">Stress σyy (MPa)</option>
                  <option value="szz">Stress σzz (MPa)</option>
                  <option value="ux">Disp Ux (mm)</option>
                  <option value="uy">Disp Uy (mm)</option>
                  <option value="uz">Disp Uz (mm)</option>
                  <option value="strainEq">Equiv. Strain</option>
                </select>
              </label>
            )}
            <label className="flex items-center justify-between gap-2">Colormap
              <select className={sel} value={s.colormap} data-testid="sim-colormap" onChange={(e) => useSim.setState({ colormap: e.target.value as SimColormap })}>
                <option value="rainbow">Rainbow</option>
                <option value="turbo">Turbo</option>
                <option value="viridis">Viridis</option>
                <option value="coolwarm">Cool-Warm</option>
              </select>
            </label>
            {!isThermalOut(r.out) && <label className="flex items-center justify-between">Deformation<select className={sel} value={s.scale} data-testid="sim-scale" onChange={(e) => useSim.setState({ scale: Number(e.target.value) })}><option value={0}>Automatic</option><option value={1}>True scale (1×)</option>{[10, 100, 1000].map((x) => <option key={x} value={x}>{x}×</option>)}</select></label>}
            {r.study === 'modal' && <label className="flex items-center gap-2"><input type="checkbox" checked={s.animate} onChange={(e) => useSim.setState({ animate: e.target.checked })} /> Animate mode shape</label>}
            {r.study === 'static' && <label className="flex items-center gap-2" data-testid="sim-ramp-toggle"><input type="checkbox" checked={s.ramp} onChange={(e) => useSim.setState({ ramp: e.target.checked, rampT: 1 })} /> Animate load ramp (0→100 %)</label>}

            {/* Legend Min/Max clamp */}
            <div className="rounded-md border border-line/70 p-1.5 text-[11px]">
              <div className="mb-1 flex items-center justify-between">
                <span className="font-bold text-muted">Legend clamp</span>
                <div className="flex gap-1">
                  {r.study === 'static' && (s.plot === 'vm' || s.plot === 's1' || s.plot === 'tauMax') && (
                    <button type="button" className="rounded border border-line px-1 py-0.5 text-[10px] text-accent-soft hover:bg-surface-3" onClick={() => useSim.setState({ legendMax: r.yieldMpa })}>
                      Cap @ Yield
                    </button>
                  )}
                  {(s.legendMin !== null || s.legendMax !== null) && (
                    <button type="button" className="rounded border border-line px-1 py-0.5 text-[10px] text-muted hover:bg-surface-3" onClick={() => useSim.setState({ legendMin: null, legendMax: null })}>
                      Auto
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1">
                <label className="flex items-center gap-1">
                  <span className="text-muted">Min</span>
                  <input
                    type="number"
                    placeholder="Auto"
                    className={`${sel} min-w-0 flex-1 font-mono text-[11px]`}
                    value={s.legendMin ?? ''}
                    data-testid="sim-legend-min"
                    onChange={(e) => useSim.setState({ legendMin: e.target.value === '' ? null : Number(e.target.value) })}
                  />
                </label>
                <label className="flex items-center gap-1">
                  <span className="text-muted">Max</span>
                  <input
                    type="number"
                    placeholder="Auto"
                    className={`${sel} min-w-0 flex-1 font-mono text-[11px]`}
                    value={s.legendMax ?? ''}
                    data-testid="sim-legend-max"
                    onChange={(e) => useSim.setState({ legendMax: e.target.value === '' ? null : Number(e.target.value) })}
                  />
                </label>
              </div>
            </div>

            {/* Section Clipping */}
            <div className="rounded-md border border-line/70 p-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-1">
                <span className="font-bold text-muted">Section clip</span>
                <div className="flex gap-0.5" role="group" aria-label="Section clip axis" data-testid="sim-clip-axis">
                  {(['off', 'x', 'y', 'z'] as const).map((ax) => (
                    <button key={ax} type="button" onClick={() => useSim.setState({ clipAxis: ax })} className={`rounded border px-1.5 py-0.5 text-[10.5px] font-bold uppercase ${s.clipAxis === ax ? 'border-accent-soft bg-accent-soft/20 text-ink' : 'border-line text-muted hover:bg-surface-3'}`}>
                      {ax}
                    </button>
                  ))}
                </div>
              </div>
              {s.clipAxis !== 'off' && (
                <div className="mt-1 flex items-center gap-1.5">
                  <input type="range" min={0} max={100} value={s.clipPos} data-testid="sim-clip-pos" className="min-w-0 flex-1" onChange={(e) => useSim.setState({ clipPos: Number(e.target.value) })} />
                  <span className="w-8 text-right font-mono">{s.clipPos}%</span>
                  <label className="inline-flex cursor-pointer items-center gap-0.5 text-muted">
                    <input type="checkbox" checked={s.clipFlip} data-testid="sim-clip-flip" onChange={(e) => useSim.setState({ clipFlip: e.target.checked })} />
                    Flip
                  </label>
                </div>
              )}
            </div>

            {/* Iso-Clipping */}
            <div className="rounded-md border border-line/70 p-1.5 text-[11px]">
              <div className="flex items-center justify-between">
                <label className="inline-flex cursor-pointer items-center gap-1.5 font-bold text-muted">
                  <input type="checkbox" checked={s.isoClip} data-testid="sim-iso-clip" onChange={(e) => useSim.setState({ isoClip: e.target.checked })} />
                  Iso-clip hot-spots
                </label>
                {s.isoClip && activeVals && (
                  <span className="font-mono text-[10.5px] text-accent-soft">
                    {activeVals.isFos ? '≤' : '≥'} {formatFieldVal(isoCutVal, s.plot)} {activeVals.unit !== 'relative' ? activeVals.unit : ''}
                  </span>
                )}
              </div>
              {s.isoClip && (
                <input type="range" min={0} max={100} value={s.isoThresh} data-testid="sim-iso-thresh" className="mt-1 w-full" onChange={(e) => useSim.setState({ isoThresh: Number(e.target.value) })} />
              )}
            </div>

            {/* Min/Max pins & Pinned Probes */}
            <div className="flex items-center justify-between gap-1 text-[11.5px]">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={s.showMinMax} data-testid="sim-toggle-minmax" onChange={(e) => useSim.setState({ showMinMax: e.target.checked })} />
                Min/Max 3D pins
              </label>
              {s.pinnedProbes.length > 0 ? (
                <button type="button" data-testid="sim-clear-probes" className="rounded border border-line px-1.5 py-0.5 text-[10.5px] font-bold text-accent-soft hover:bg-surface-3" onClick={() => clearPinnedProbes()}>
                  Clear probes ({s.pinnedProbes.length})
                </button>
              ) : (
                <span className="text-[10.5px] text-faint">Click mesh to pin</span>
              )}
            </div>
          </div>

          <div className="mt-2 grid grid-cols-2 gap-1">
            <Button className="!min-h-7 !px-2 text-[11.5px]" data-testid="sim-export-html" onClick={() => saveBlob('sim-report.html', simReportHtml(r), 'text/html;charset=utf-8')}>
              <span className="inline-flex items-center gap-1"><Ico name="export" size={12} /> Report (.html)</span>
            </Button>
            <Button className="!min-h-7 !px-2 text-[11.5px]" data-testid="sim-export-csv" onClick={() => saveBlob('sim-nodes.csv', simCsv(r), 'text/csv;charset=utf-8')}>
              <span className="inline-flex items-center gap-1"><Ico name="export" size={12} /> Data (.csv)</span>
            </Button>
          </div>
          <Button className="!min-h-7 mt-1 w-full text-xs" data-testid="sim-export-report" onClick={() => saveBlob('sim-report.txt', simReport(r), 'text/plain;charset=utf-8')}>
            <span className="inline-flex items-center gap-1"><Ico name="export" size={13} /> Export report (.txt)</span>
          </Button>
          {isThermalOut(r.out) ? (
            <p className="m-0 mt-1.5 text-[11px] leading-snug text-faint">Steady-state linear heat conduction &amp; convection, isotropic material. The part is meshed as {r.grid.nx}×{r.grid.ny}×{r.grid.nz} voxel bricks ({fmt(r.grid.h[0], 2)} × {fmt(r.grid.h[1], 2)} × {fmt(r.grid.h[2], 2)} mm, aspect ratio {fmt(meshAspectRatio(r.grid), 2)}), so curved faces are stepped and boundary fluxes are approximate.</p>
          ) : (
            <p className="m-0 mt-1.5 text-[11px] leading-snug text-faint">Linear elastic, small deflection, isotropic material. The part is meshed as {r.grid.nx}×{r.grid.ny}×{r.grid.nz} voxel bricks ({fmt(r.grid.h[0], 2)} × {fmt(r.grid.h[1], 2)} × {fmt(r.grid.h[2], 2)} mm, aspect ratio {fmt(meshAspectRatio(r.grid), 2)}), so curved faces are stepped and stresses at sharp corners and supports are approximate.</p>
          )}
        </section>
      )}
    </aside>
  );
}

export function SimWorkspace() {
  const study = useSim((s) => s.study);
  const pick = useSim((s) => s.pick);
  const probe = useSim((s) => s.probe);
  const view = useSim((s) => s.view);
  const hasBody = (useCadStore((s) => s.build)?.bodies.length ?? 0) > 0;
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') useSim.setState({ pick: 'none' }); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const pickHint = pick === 'fixed'
    ? 'Click the faces that are held fixed.'
    : pick === 'temp'
      ? 'Click the faces to hold at this temperature.'
      : pick === 'conv'
        ? 'Click the faces exposed to convection.'
        : study === 'thermal'
          ? 'Click the faces the heat power acts on.'
          : 'Click the faces the load acts on.';
  return (
    <div className="flex min-h-0 flex-1" data-testid="sim-workspace">
      <Side />
      <main className="relative min-w-0 flex-1" ref={holder}>
        <SimView />
        <Legend />
        {pick !== 'none' && <div className="absolute left-3 top-3 rounded-[9px] border border-line bg-surface/90 px-3 py-1.5 text-[12.5px] text-muted backdrop-blur" data-testid="sim-pick-hint">{pickHint} Click again to remove. Esc stops.</div>}
        {probe && view === 'results' && <div className="pointer-events-none absolute rounded-md border border-line bg-surface/95 px-2 py-0.5 font-mono text-[11.5px]" style={{ left: probe.x + 14, top: probe.y + 10 }} data-testid="sim-probe">{probe.text}</div>}
        {!hasBody && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-muted">Model a part in the Part Studio first.</div>}
      </main>
    </div>
  );
}
