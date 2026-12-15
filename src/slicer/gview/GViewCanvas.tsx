// 3D view of the G-code workbench: one instanced shaded box (or a flat ribbon for very large files)
// per extrusion / burn / cut move, travel lines, retraction markers, the simulated nozzle, and the
// bed. Layer range, playback clock, hidden line types and hidden objects are applied in the shader.
import { useEffect, useMemo } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import {
  BoxGeometry, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry,
  LineBasicMaterial, PlaneGeometry, PointsMaterial, ShaderMaterial,
} from 'three';
import { GFEATURES, type GParsed } from './gparse';
import { floorIndex, useGWork, type GColor } from './gstore';
import { useSlicerStore } from '../store';

/** Instances above this are drawn as flat ribbons (4 vertices) instead of boxes (24). */
export const RIBBON_ABOVE = 600_000;

const VERT = /* glsl */ `
attribute vec3 iStart;
attribute vec3 iEnd;
attribute vec2 iWH;
attribute vec3 iColor;
attribute float iLayer;
attribute float iT;
attribute float iVisible;
uniform float uMinLayer;
uniform float uMaxLayer;
uniform float uClock;
uniform float uCursor;
uniform float uRibbon;
varying vec3 vColor;
varying vec3 vNormal;
void main() {
  vec3 d = iEnd - iStart;
  float len = length(d.xy);
  vec2 dir = len > 1e-6 ? d.xy / len : vec2(1.0, 0.0);
  vec2 side = vec2(-dir.y, dir.x);
  float w = iWH.x;
  float h = iWH.y;
  float x = (position.x + 0.5) * (len + w * 0.9) - w * 0.45;
  float along = clamp(position.x + 0.5, 0.0, 1.0);
  float zz = uRibbon > 0.5 ? 0.0 : (position.z - 0.5) * h;
  vec3 p = vec3(iStart.xy + dir * x + side * position.y * w, mix(iStart.z, iEnd.z, along) + zz);
  vec3 n = uRibbon > 0.5 ? vec3(0.0, 0.0, 1.0) : vec3(dir * normal.x + side * normal.y, normal.z);
  float id = float(gl_InstanceID);
  bool hidden = iVisible < 0.5 || iLayer < uMinLayer - 0.5 || iLayer > uMaxLayer + 0.5 || iT > uClock + 1e-4;
  if (hidden) p = vec3(0.0, 0.0, -1e6);
  vColor = abs(id - uCursor) < 0.5 ? vec3(1.0, 1.0, 1.0) : iColor;
  vNormal = normalize(normalMatrix * n);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const FRAG = /* glsl */ `
varying vec3 vColor;
varying vec3 vNormal;
void main() {
  vec3 n = normalize(vNormal);
  vec3 l1 = normalize(vec3(0.4, 0.6, 0.9));
  vec3 l2 = normalize(vec3(-0.6, -0.3, 0.4));
  float diff = 0.45 + 0.45 * abs(dot(n, l1)) + 0.2 * max(dot(n, l2), 0.0);
  gl_FragColor = vec4(vColor * diff, 1.0);
}`;

const hex = (h: string): [number, number, number] => { const c = new Color(h); return [c.r, c.g, c.b]; };
export function ramp(t: number): [number, number, number] {
  t = Math.max(0, Math.min(1, t));
  const stops: Array<[number, number, number]> = [[0.19, 0.07, 0.23], [0.15, 0.53, 0.9], [0.13, 0.82, 0.62], [0.95, 0.86, 0.2], [0.92, 0.27, 0.15]];
  const f = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(f));
  const k = f - i;
  const a = stops[i]!, b = stops[i + 1]!;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
export const TOOL_COLORS = ['#f2f2f2', '#e5383b', '#2f80ed', '#80ed99', '#ffd166', '#9b5de5', '#ff8a3d', '#56cfe1'];
const OBJ_COLORS = ['#ff8a3d', '#4cc9f0', '#80ed99', '#f15bb5', '#ffd166', '#9b5de5', '#2ec4b6', '#ef476f'];

/** Value range of a numeric scheme. */
export function colorRange(p: GParsed, c: GColor): [number, number] {
  switch (c) {
    case 'speed': return p.ranges.speed;
    case 'temp': return p.ranges.temp;
    case 'flow': return p.ranges.flow;
    case 'fan': return p.ranges.fan;
    case 'width': return p.ranges.width;
    case 'height': return p.ranges.height;
    case 'layer': { let lo = Infinity, hi = -Infinity; for (const L of p.layers) { if (L.segs) { lo = Math.min(lo, L.time); hi = Math.max(hi, L.time); } } return Number.isFinite(lo) ? [lo, hi] : [0, 1]; }
    default: return [0, 1];
  }
}

export function gcolors(p: GParsed, c: GColor): Float32Array {
  const out = new Float32Array(p.n * 3);
  if (c === 'feature') {
    const pal = GFEATURES.map((f) => hex(f.color));
    for (let i = 0; i < p.n; i++) out.set(pal[p.feature[i]!] ?? pal[0]!, i * 3);
  } else if (c === 'tool') {
    const pal = TOOL_COLORS.map(hex);
    for (let i = 0; i < p.n; i++) out.set(pal[p.tool[i]! % pal.length]!, i * 3);
  } else if (c === 'object') {
    const pal = OBJ_COLORS.map(hex);
    for (let i = 0; i < p.n; i++) { const o = p.obj[i]!; out.set(o < 0 ? [0.55, 0.55, 0.55] : pal[o % pal.length]!, i * 3); }
  } else {
    const [lo, hi] = colorRange(p, c);
    const span = hi - lo || 1;
    if (c === 'layer') {
      const lt = p.layers.map((L) => ramp((L.time - lo) / span));
      for (let i = 0; i < p.n; i++) out.set(lt[p.layer[i]!] ?? [0.5, 0.5, 0.5], i * 3);
    } else {
      const a = c === 'speed' ? p.speed : c === 'temp' ? p.temp : c === 'flow' ? p.flow : c === 'fan' ? p.fan : c === 'width' ? p.width : p.height;
      for (let i = 0; i < p.n; i++) out.set(ramp((a[i]! - lo) / span), i * 3);
    }
  }
  return out;
}

/** Segment at a playback clock: last one finished by then (-1 before the first). */
export function segmentAt(p: GParsed, clock: number): number {
  return floorIndex(p.tEnd, clock);
}

function Moves({ p }: { p: GParsed }) {
  const color = useGWork((s) => s.color);
  const range = useGWork((s) => s.range);
  const clock = useGWork((s) => s.clock);
  const hidden = useGWork((s) => s.hidden);
  const hiddenObjects = useGWork((s) => s.hiddenObjects);
  const cursor = useGWork((s) => s.cursor);
  const invalidate = useThree((s) => s.invalidate);
  const ribbon = p.n > RIBBON_ABOVE;
  const geometry = useMemo(() => {
    const base = ribbon ? new PlaneGeometry(1, 1) : new BoxGeometry(1, 1, 1);
    const g = new InstancedBufferGeometry();
    g.index = base.index;
    g.setAttribute('position', base.getAttribute('position'));
    g.setAttribute('normal', base.getAttribute('normal'));
    const n = p.n;
    const start = new Float32Array(n * 3), end = new Float32Array(n * 3), wh = new Float32Array(n * 2), layer = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      start[i * 3] = p.seg[i * 6]!; start[i * 3 + 1] = p.seg[i * 6 + 1]!; start[i * 3 + 2] = p.seg[i * 6 + 2]!;
      end[i * 3] = p.seg[i * 6 + 3]!; end[i * 3 + 1] = p.seg[i * 6 + 4]!; end[i * 3 + 2] = p.seg[i * 6 + 5]!;
      wh[i * 2] = p.width[i]!; wh[i * 2 + 1] = p.height[i]!;
      layer[i] = p.layer[i]!;
    }
    g.setAttribute('iStart', new InstancedBufferAttribute(start, 3));
    g.setAttribute('iEnd', new InstancedBufferAttribute(end, 3));
    g.setAttribute('iWH', new InstancedBufferAttribute(wh, 2));
    g.setAttribute('iLayer', new InstancedBufferAttribute(layer, 1));
    g.setAttribute('iT', new InstancedBufferAttribute(p.tEnd, 1));
    g.setAttribute('iColor', new InstancedBufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('iVisible', new InstancedBufferAttribute(new Float32Array(n).fill(1), 1));
    g.instanceCount = n;
    base.dispose();
    return g;
  }, [p, ribbon]);
  const material = useMemo(() => new ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, side: DoubleSide,
    uniforms: { uMinLayer: { value: 0 }, uMaxLayer: { value: 1e9 }, uClock: { value: 1e12 }, uCursor: { value: -1 }, uRibbon: { value: 0 } },
  }), []);
  useEffect(() => { material.uniforms.uRibbon!.value = ribbon ? 1 : 0; invalidate(); }, [material, ribbon, invalidate]);
  useEffect(() => {
    const a = geometry.getAttribute('iColor') as InstancedBufferAttribute;
    a.array = gcolors(p, color);
    a.needsUpdate = true;
    invalidate();
  }, [geometry, p, color, invalidate]);
  useEffect(() => {
    const a = geometry.getAttribute('iVisible') as InstancedBufferAttribute;
    const arr = a.array as Float32Array;
    const hf = new Set(hidden), ho = new Set(hiddenObjects);
    for (let i = 0; i < arr.length; i++) arr[i] = hf.has(p.feature[i]!) || ho.has(p.obj[i]!) ? 0 : 1;
    a.needsUpdate = true;
    invalidate();
  }, [geometry, p, hidden, hiddenObjects, invalidate]);
  useEffect(() => {
    material.uniforms.uMinLayer!.value = range[0];
    material.uniforms.uMaxLayer!.value = range[1];
    material.uniforms.uClock!.value = Number.isFinite(clock) ? clock : 1e12;
    material.uniforms.uCursor!.value = cursorSegment(p, cursor);
    invalidate();
  }, [material, range, clock, cursor, p, invalidate]);
  useEffect(() => () => { geometry.dispose(); }, [geometry]);
  useEffect(() => () => { material.dispose(); }, [material]);
  return <mesh geometry={geometry} material={material} frustumCulled={false} raycast={() => {}} />;
}

/** Segment drawn from an editor line (the first segment at or after it within 200 lines). */
export function cursorSegment(p: GParsed, line: number): number {
  if (line < 0) return -1;
  const i = floorIndex(p.line, line);
  const j = i + 1 < p.n && p.line[i + 1] === line ? i + 1 : i;
  return j >= 0 && line - p.line[j]! < 200 ? j : -1;
}

function Travel({ p }: { p: GParsed }) {
  const show = useGWork((s) => s.showTravel);
  const range = useGWork((s) => s.range);
  const invalidate = useThree((s) => s.invalidate);
  const g = useMemo(() => {
    if (!show) return null;
    const a = p.travelStart[range[0]] ?? 0, b = p.travelStart[range[1] + 1] ?? p.travelLayer.length;
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(p.travel.slice(a * 6, b * 6), 3));
    return geo;
  }, [show, range, p]);
  useEffect(() => { invalidate(); return () => g?.dispose(); }, [g, invalidate]);
  const mat = useMemo(() => new LineBasicMaterial({ color: '#60a5fa', transparent: true, opacity: 0.55 }), []);
  return g ? <lineSegments geometry={g} material={mat} raycast={() => {}} /> : null;
}

function Retracts({ p }: { p: GParsed }) {
  const show = useGWork((s) => s.showRetracts);
  const range = useGWork((s) => s.range);
  const invalidate = useThree((s) => s.invalidate);
  const data = useMemo(() => {
    if (!show) return null;
    const a = p.retractStart[range[0]] ?? 0, b = p.retractStart[range[1] + 1] ?? p.retractKind.length;
    const ret: number[] = [], un: number[] = [];
    for (let i = a; i < b; i++) (p.retractKind[i] ? un : ret).push(p.retract[i * 3]!, p.retract[i * 3 + 1]!, p.retract[i * 3 + 2]! + 0.2);
    const mk = (v: number[]) => { const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(v, 3)); return g; };
    return { ret: mk(ret), un: mk(un) };
  }, [show, range, p]);
  useEffect(() => { invalidate(); return () => { data?.ret.dispose(); data?.un.dispose(); }; }, [data, invalidate]);
  const mr = useMemo(() => new PointsMaterial({ color: '#ff4d6d', size: 5, sizeAttenuation: false }), []);
  const mu = useMemo(() => new PointsMaterial({ color: '#80ed99', size: 4, sizeAttenuation: false }), []);
  if (!data) return null;
  return <><points geometry={data.ret} material={mr} raycast={() => {}} /><points geometry={data.un} material={mu} raycast={() => {}} /></>;
}

/** Nozzle at the playback clock (or the editor cursor). */
function Nozzle({ p }: { p: GParsed }) {
  const clock = useGWork((s) => s.clock);
  const cursor = useGWork((s) => s.cursor);
  const pos = useMemo(() => {
    let i = -1, f = 1;
    if (Number.isFinite(clock)) {
      i = segmentAt(p, clock);
      const nxt = i + 1;
      if (nxt < p.n) {
        const t0 = i >= 0 ? p.tEnd[i]! : 0, t1 = p.tEnd[nxt]!;
        // inside the next move: interpolate along it
        const s = p.tEnd[nxt]! - (p.tEnd[nxt]! - t0);
        if (clock > s && t1 > t0) { i = nxt; f = Math.min(1, (clock - t0) / (t1 - t0)); }
      }
    } else if (cursor >= 0) i = cursorSegment(p, cursor);
    if (i < 0) return null;
    const o = i * 6;
    return [p.seg[o]! + (p.seg[o + 3]! - p.seg[o]!) * f, p.seg[o + 1]! + (p.seg[o + 4]! - p.seg[o + 1]!) * f, p.seg[o + 2]! + (p.seg[o + 5]! - p.seg[o + 2]!) * f] as const;
  }, [clock, cursor, p]);
  if (!pos) return null;
  return (
    <group position={[pos[0], pos[1], pos[2]]} name="nozzle">
      <mesh position={[0, 0, 4]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => {}}>
        <coneGeometry args={[2.2, 8, 20]} />
        <meshStandardMaterial color="#e1cce8" emissive="#80519f" />
      </mesh>
      <mesh position={[0, 0, 11]} raycast={() => {}}>
        <boxGeometry args={[9, 9, 6]} />
        <meshStandardMaterial color="#b9a3c4" emissive="#3a2350" transparent opacity={0.85} />
      </mesh>
    </group>
  );
}

function Bed({ p }: { p: GParsed }) {
  const printer = useSlicerStore((s) => s.printer());
  const g = useMemo(() => {
    // the printer's bed for FDM; the work area (bounds) for laser / CNC
    let x0: number, y0: number, x1: number, y1: number;
    if (p.mode === 'fdm') {
      const off = printer.originCenter ? [-printer.bed[0] / 2, -printer.bed[1] / 2] : [0, 0];
      x0 = off[0]!; y0 = off[1]!; x1 = x0 + printer.bed[0]; y1 = y0 + printer.bed[1];
      if (p.n && (p.bounds[3] > x1 + 50 || p.bounds[0] < x0 - 50)) { x0 = Math.floor(p.bounds[0] / 10) * 10 - 10; y0 = Math.floor(p.bounds[1] / 10) * 10 - 10; x1 = Math.ceil(p.bounds[3] / 10) * 10 + 10; y1 = Math.ceil(p.bounds[4] / 10) * 10 + 10; }
    } else {
      x0 = Math.min(0, Math.floor(p.bounds[0] / 10) * 10 - 10); y0 = Math.min(0, Math.floor(p.bounds[1] / 10) * 10 - 10);
      x1 = Math.ceil(p.bounds[3] / 10) * 10 + 10; y1 = Math.ceil(p.bounds[4] / 10) * 10 + 10;
    }
    const v: number[] = [];
    const zb = p.mode === 'cnc' ? Math.min(0, p.bounds[2]) - 0.05 : -0.05;
    for (let x = Math.ceil(x0 / 10) * 10; x <= x1; x += 10) v.push(x, y0, zb, x, y1, zb);
    for (let y = Math.ceil(y0 / 10) * 10; y <= y1; y += 10) v.push(x0, y, zb, x1, y, zb);
    v.push(x0, y0, zb, x1, y0, zb, x1, y0, zb, x1, y1, zb, x1, y1, zb, x0, y1, zb, x0, y1, zb, x0, y0, zb);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(v, 3));
    return { geo, box: [x0, y0, x1, y1] as const, zb };
  }, [p, printer]);
  useEffect(() => () => g.geo.dispose(), [g]);
  return (
    <group>
      <mesh position={[(g.box[0] + g.box[2]) / 2, (g.box[1] + g.box[3]) / 2, g.zb - 0.05]} raycast={() => {}}>
        <planeGeometry args={[g.box[2] - g.box[0], g.box[3] - g.box[1]]} />
        <meshBasicMaterial color="#1c1424" />
      </mesh>
      <lineSegments geometry={g.geo} raycast={() => {}}><lineBasicMaterial color="#3d2f4a" /></lineSegments>
    </group>
  );
}

function Framing({ p }: { p: GParsed }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const invalidate = useThree((s) => s.invalidate);
  const key = p.bounds.map((v) => Math.round(v)).join(',');
  useEffect(() => {
    const b = p.bounds;
    const cx = (b[0] + b[3]) / 2, cy = (b[1] + b[4]) / 2, cz = (b[2] + b[5]) / 2;
    const r = Math.max(30, b[3] - b[0], b[4] - b[1], (b[5] - b[2]) * 1.2);
    camera.up.set(0, 0, 1);
    camera.position.set(cx + r * 0.3, cy - r * 1.6, cz + r * 1.2);
    camera.near = 0.5;
    camera.far = r * 60;
    camera.updateProjectionMatrix();
    controls?.target.set(cx, cy, cz);
    controls?.update();
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, controls]);
  return null;
}

export function GViewCanvas() {
  const p = useGWork((s) => s.parsed);
  return (
    <div className="absolute inset-0" data-testid="gview-canvas">
      <Canvas frameloop="demand" dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true }} camera={{ fov: 35, near: 0.5, far: 20000, position: [80, -300, 240], up: [0, 0, 1] }}>
        <color attach="background" args={['#120d18']} />
        <hemisphereLight args={['#ffffff', '#2a2233', 1.3]} position={[0, 0, 1]} />
        <directionalLight intensity={1.6} position={[1, -1.5, 2.2]} />
        <directionalLight intensity={0.5} position={[-1.6, -0.6, 0.6]} />
        {p && (
          <>
            <Bed p={p} />
            {p.n > 0 && <Moves p={p} />}
            <Travel p={p} />
            <Retracts p={p} />
            <Nozzle p={p} />
            <Framing p={p} />
          </>
        )}
        <OrbitControls makeDefault enableDamping={false} screenSpacePanning />
      </Canvas>
    </div>
  );
}
