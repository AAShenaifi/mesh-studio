import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LineBasicMaterial,
  ShaderMaterial,
  Vector3,
} from 'three';
import { FEATURES, type ParsedGcode } from '../gcode/parse';
import type { PrinterPreset } from '../data/printers';
import { useSlicerStore, type ColorScheme } from '../store';

const VERT = /* glsl */ `
attribute vec3 iStart;
attribute vec3 iEnd;
attribute vec2 iWH;
attribute vec3 iColor;
attribute float iLayer;
attribute float iVisible;
uniform float uMinLayer;
uniform float uMaxLayer;
uniform float uMoveEnd;
uniform float uTopStart;
varying vec3 vColor;
varying vec3 vNormal;
varying float vTop;
void main() {
  vec3 d = iEnd - iStart;
  float len = length(d.xy);
  vec2 dir = len > 1e-6 ? d.xy / len : vec2(1.0, 0.0);
  vec2 side = vec2(-dir.y, dir.x);
  float w = iWH.x;
  float h = iWH.y;
  // box from x in [0,1] along the move (extended by half a width at both ends), y across, z down from the layer top
  float x = (position.x + 0.5) * (len + w * 0.9) - w * 0.45;
  float along = clamp(position.x + 0.5, 0.0, 1.0);
  vec3 p = vec3(iStart.xy + dir * x + side * position.y * w, mix(iStart.z, iEnd.z, along) + (position.z - 0.5) * h);
  vec3 n = vec3(dir * normal.x + side * normal.y, normal.z);
  float id = float(gl_InstanceID);
  bool hidden = iVisible < 0.5 || iLayer < uMinLayer - 0.5 || iLayer > uMaxLayer + 0.5 || (iLayer > uMaxLayer - 0.5 && id > uMoveEnd);
  if (hidden) p = vec3(0.0, 0.0, -1e6);
  vColor = iColor;
  vTop = (iLayer > uMaxLayer - 0.5) ? 1.0 : 0.0;
  vNormal = normalize(normalMatrix * n);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const FRAG = /* glsl */ `
varying vec3 vColor;
varying vec3 vNormal;
varying float vTop;
void main() {
  vec3 n = normalize(vNormal);
  vec3 l1 = normalize(vec3(0.4, 0.6, 0.9));
  vec3 l2 = normalize(vec3(-0.6, -0.3, 0.4));
  float diff = 0.45 + 0.45 * max(dot(n, l1), 0.0) + 0.2 * max(dot(n, l2), 0.0);
  vec3 c = vColor * diff;
  gl_FragColor = vec4(c, 1.0);
}`;

const hexRgb = (h: string): [number, number, number] => {
  const c = new Color(h);
  return [c.r, c.g, c.b];
};

/** Turbo-like ramp for numeric schemes (0..1). */
function ramp(t: number): [number, number, number] {
  t = Math.max(0, Math.min(1, t));
  const stops: Array<[number, number, number]> = [[0.19, 0.07, 0.23], [0.15, 0.53, 0.9], [0.13, 0.82, 0.62], [0.95, 0.86, 0.2], [0.92, 0.27, 0.15]];
  const f = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(f));
  const k = f - i;
  const a = stops[i]!, b = stops[i + 1]!;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

export function schemeRange(p: ParsedGcode, scheme: ColorScheme): [number, number] {
  const arr = scheme === 'speed' ? p.speed : scheme === 'width' ? p.width : scheme === 'layer' ? p.height : null;
  if (!arr || !arr.length) return [0, 1];
  let lo = Infinity, hi = -Infinity;
  for (const v of arr) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return [lo, hi];
}

export function colorsFor(p: ParsedGcode, scheme: ColorScheme, slotColors: string[]): Float32Array {
  const n = p.feature.length;
  const out = new Float32Array(n * 3);
  if (scheme === 'feature') {
    const pal = FEATURES.map((f) => hexRgb(f.color));
    for (let i = 0; i < n; i++) out.set(pal[p.feature[i]!] ?? pal[0]!, i * 3);
  } else if (scheme === 'filament') {
    const pal = slotColors.map(hexRgb);
    for (let i = 0; i < n; i++) out.set(pal[p.tool[i]!] ?? [0.8, 0.8, 0.8], i * 3);
  } else {
    const arr = scheme === 'speed' ? p.speed : scheme === 'width' ? p.width : p.height;
    const [lo, hi] = schemeRange(p, scheme);
    const span = hi - lo || 1;
    for (let i = 0; i < n; i++) out.set(ramp((arr[i]! - lo) / span), i * 3);
  }
  return out;
}

/** Instanced G-code preview: one shaded box per extrusion move, filtered by layer range and move scrubber. */
export function GcodeMesh({ printer }: { printer: PrinterPreset }) {
  const result = useSlicerStore((s) => s.result);
  const scheme = useSlicerStore((s) => s.scheme);
  const range = useSlicerStore((s) => s.layerRange);
  const move = useSlicerStore((s) => s.move);
  const showTravel = useSlicerStore((s) => s.showTravel);
  const hidden = useSlicerStore((s) => s.hiddenFeatures);
  const invalidate = useThree((s) => s.invalidate);
  const p = result!.parsed;
  const offset: [number, number] = printer.originCenter ? [0, 0] : [-printer.bed[0] / 2, -printer.bed[1] / 2];

  const geometry = useMemo(() => {
    const box = new BoxGeometry(1, 1, 1);
    const g = new InstancedBufferGeometry();
    g.index = box.index;
    g.setAttribute('position', box.getAttribute('position'));
    g.setAttribute('normal', box.getAttribute('normal'));
    const n = p.feature.length;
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
    g.setAttribute('iColor', new InstancedBufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('iVisible', new InstancedBufferAttribute(new Float32Array(n).fill(1), 1));
    g.instanceCount = n;
    box.dispose();
    return g;
  }, [p]);

  const material = useMemo(
    () => new ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, side: DoubleSide, uniforms: { uMinLayer: { value: 0 }, uMaxLayer: { value: 1e9 }, uMoveEnd: { value: 1e12 }, uTopStart: { value: 0 } } }),
    [],
  );

  useEffect(() => {
    const attr = geometry.getAttribute('iColor') as InstancedBufferAttribute;
    attr.array = colorsFor(p, scheme, result!.slots.map((s) => s.color));
    attr.needsUpdate = true;
    invalidate();
  }, [geometry, p, scheme, result, invalidate]);

  useEffect(() => {
    const attr = geometry.getAttribute('iVisible') as InstancedBufferAttribute;
    const arr = attr.array as Float32Array;
    const hide = new Set(hidden);
    for (let i = 0; i < arr.length; i++) arr[i] = hide.has(p.feature[i]!) ? 0 : 1;
    attr.needsUpdate = true;
    invalidate();
  }, [geometry, p, hidden, invalidate]);

  useEffect(() => {
    const [lo, hi] = range;
    material.uniforms.uMinLayer!.value = lo;
    material.uniforms.uMaxLayer!.value = hi;
    const a = p.layerStart[hi] ?? 0, b = p.layerStart[hi + 1] ?? p.feature.length;
    material.uniforms.uMoveEnd!.value = a + Math.floor((b - a) * move) - 1;
    invalidate();
  }, [material, range, move, p, invalidate]);

  const travel = useMemo(() => {
    if (!showTravel) return null;
    const [lo, hi] = range;
    const a = p.travelStart[lo] ?? 0, b = p.travelStart[hi + 1] ?? p.travelLayer.length;
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(p.travel.slice(a * 6, b * 6), 3));
    return g;
  }, [showTravel, range, p]);
  useEffect(() => () => travel?.dispose(), [travel]);

  // nozzle marker at the end of the scrubbed move
  const tip = useMemo(() => {
    const hi = range[1];
    const a = p.layerStart[hi] ?? 0, b = p.layerStart[hi + 1] ?? p.feature.length;
    const i = Math.max(a, Math.min(b - 1, a + Math.floor((b - a) * move) - 1));
    if (i < 0 || i >= p.feature.length) return null;
    return new Vector3(p.seg[i * 6 + 3]!, p.seg[i * 6 + 4]!, p.seg[i * 6 + 5]!);
  }, [range, move, p]);

  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  const lineMat = useMemo(() => new LineBasicMaterial({ color: '#60a5fa', transparent: true, opacity: 0.5 }), []);

  return (
    <group position={[offset[0], offset[1], 0]}>
      <mesh geometry={geometry} material={material} frustumCulled={false} raycast={() => {}} />
      {travel && <lineSegments geometry={travel} material={lineMat} raycast={() => {}} />}
      {tip && move < 1 && (
        <mesh position={[tip.x, tip.y, tip.z + 4]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => {}}>
          <coneGeometry args={[2, 8, 16]} />
          <meshStandardMaterial color="#e1cce8" emissive="#80519f" />
        </mesh>
      )}
    </group>
  );
}
