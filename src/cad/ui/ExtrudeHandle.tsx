import { useEffect, useMemo, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import { Raycaster, Vector2, Vector3 } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import { useCadStore } from '../cadStore';
import { configVariables } from '../config';
import { resolveVariables, tryExpr } from '../expr';
import { sketchRegions } from '../sketch/regions';
import type { ExtrudeFeature, SketchFeature, Vec2 } from '../types';
import { sketchFrame, toWorld } from './frames';

const patch = (p: Partial<ExtrudeFeature>) => {
  const m = useCadStore.getState().mode;
  if (m.kind === 'feature' && m.feature.type === 'extrude') useCadStore.setState({ mode: { ...m, feature: { ...m.feature, ...p } } });
};

/** The arrow on an extrude being made: drag it to pull the shape out, or type the distance. */
export function ExtrudeHandle() {
  const mode = useCadStore((s) => s.mode);
  const f = mode.kind === 'feature' && mode.feature.type === 'extrude' ? mode.feature : null;
  if (!f || f.extent === 'through') return null;
  return <Handle f={f} />;
}

function Handle({ f }: { f: ExtrudeFeature }) {
  const doc = useCadStore((s) => s.doc);
  const build = useCadStore((s) => s.build);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const [typing, setTyping] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const grab = useRef<{ offset: number; x: number; y: number; moved: boolean } | null>(null);

  const sk = doc.features.find((x): x is SketchFeature => x.id === f.sketch && x.type === 'sketch');
  const vars = useMemo(() => resolveVariables(configVariables(doc)).values, [doc]);
  const regions = useMemo(() => {
    if (!sk) return [];
    const all = sketchRegions(build?.solved[sk.id]?.entities ?? sk.entities);
    return f.regions?.length ? all.filter((_, i) => f.regions!.includes(i)) : all.filter((r) => r.defaultOn);
  }, [sk, build, f.regions]);

  // typing a number anywhere sets the distance
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9.]$/.test(e.key)) { e.preventDefault(); setTyping(e.key); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!sk || !regions.length) return null;
  const frame = sketchFrame(sk, build);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const r of regions) for (const p of r.outer.poly) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  const mid: Vec2 = [(x0 + x1) / 2, (y0 + y1) / 2];
  const base = new Vector3(...toWorld(frame, mid));
  const axis = new Vector3(...frame.normal).multiplyScalar(f.flip ? -1 : 1);
  const value = tryExpr(f.distance, vars);
  const d = Number.isFinite(value) ? value : 0;
  const half = f.extent === 'symmetric' ? 0.5 : 1;
  const tip = base.clone().addScaledVector(axis, d * half);
  const along = (p: Vector3) => p.toArray() as [number, number, number];

  /** Distance along the sketch normal (not flipped) of the point on the arrow's line nearest the mouse. */
  const reach = (cx: number, cy: number): number | null => {
    const r = gl.domElement.getBoundingClientRect();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), camera);
    const n = new Vector3(...frame.normal), v = ray.ray.direction, w = base.clone().sub(ray.ray.origin);
    const b = n.dot(v), den = 1 - b * b;
    if (den < 1e-4) return null; // looking straight down the arrow
    return (b * v.dot(w) - n.dot(w)) / den;
  };
  const signed = (f.flip ? -1 : 1) * d * half;
  const stop = () => {
    grab.current = null;
    setDragging(false);
    if (controls) controls.enabled = true;
  };
  // outline of the end of the shape: follows the mouse at once, the solid catches up after
  const outlines = dragging
    ? regions.flatMap((r) => [r.outer, ...r.holes]).map((l) => [...l.poly, l.poly[0]!].map((p) => along(new Vector3(...toWorld(frame, p)).addScaledVector(axis, d * half))))
    : [];

  return (
    <group>
      <Line points={[along(base), along(tip)]} color="#ffd166" lineWidth={2.5} depthTest={false} renderOrder={20} raycast={() => {}} />
      {outlines.map((pts, i) => <Line key={i} points={pts} color="#ffd166" lineWidth={1.5} depthTest={false} renderOrder={19} raycast={() => {}} />)}
      <Html position={along(tip)} center zIndexRange={[30, 25]}>
        <div className="relative">
          <button
            type="button"
            data-testid="extrude-handle"
            aria-label="Drag to set the distance"
            title="Drag to pull the shape out. Hold Alt for fine steps."
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              const at = reach(e.clientX, e.clientY);
              if (at === null) return;
              if (controls) controls.enabled = false;
              grab.current = { offset: signed - at, x: e.clientX, y: e.clientY, moved: false };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const g = grab.current;
              if (!g) return;
              if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 3) return;
              g.moved = true;
              setDragging(true);
              const at = reach(e.clientX, e.clientY);
              if (at === null) return;
              const step = e.altKey ? 0.1 : 1;
              const s = Math.round((at + g.offset) / half / step) * step;
              if (s === 0) return;
              patch({ distance: String(Number(Math.abs(s).toFixed(2))), flip: s < 0 });
            }}
            onPointerUp={stop}
            onPointerCancel={stop}
            className="block h-4 w-4 cursor-grab touch-none rounded-full border-2 border-[#3a2a00] bg-[#ffd166] shadow-[0_0_0_4px_rgba(255,209,102,0.35)] active:cursor-grabbing"
          />
          <div className="absolute left-6 top-1/2 -translate-y-1/2">
            {typing !== null ? (
              <input
                autoFocus
                data-testid="extrude-handle-input"
                value={typing}
                onChange={(e) => setTyping(e.target.value)}
                onBlur={() => setTyping(null)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    if (tryExpr(typing, vars) > 0) patch({ distance: typing.trim() });
                    setTyping(null);
                  }
                  if (e.key === 'Escape') setTyping(null);
                }}
                className="w-20 rounded border border-accent bg-surface px-1 font-mono text-[12px] text-ink outline-none"
              />
            ) : (
              <button type="button" data-testid="extrude-handle-value" title="Click or just type a number" onClick={() => setTyping(f.distance)} className="cursor-text whitespace-nowrap rounded bg-[#3a2a00] px-1.5 py-0.5 font-mono text-[12px] font-bold text-[#ffd166] shadow">
                {Number(d.toFixed(2))} mm
              </button>
            )}
          </div>
        </div>
      </Html>
    </group>
  );
}
