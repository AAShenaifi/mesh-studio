import { useEffect, useMemo, useRef, useState } from 'react';
import { useAsm } from '../assembly/store';
import { useDrawing } from '../drawing/store';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import { DoubleSide, type PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import { useCadStore } from '../cadStore';
import { configVariables } from '../config';
import { evalExpr, resolveVariables } from '../expr';
import { bundledFonts } from '../../features/nameplate/fonts';
import {
  activeSketch, addArc3, addCenterRect, addCircle, addDimension, addPolygon, addRect, addSlot, applyInferences, circumcenter, commitSketch, deleteEntities, dimensionFor, Draft, filletCorner, pointsOf, setDimension, snapPoint, trimAt, type Inference,
} from '../sketch/edit';
import {
  addArcSlot, addCenterArc, addCenterSlot, addCircle3, addEllipse, addRect3, addSketchText, addSpline, addTangentArc, chamferCorner, extendLineAt, findProjectableAt, intersectBodiesWithPlane, mirrorSketchEntities, offsetEntities, projectGeometryAt, sampleSpline, solveTangentArc, splitEntityAt, tangentAtPoint,
} from '../sketch/proTools';
import { sketchRegions } from '../sketch/regions';
import { solveSketch } from '../sketch/solver';
import type { Constraint, SkEntity, SkPoint, SketchFeature, Vec2 } from '../types';
import { sketchFrame, toLocal, toWorld, type Frame3 } from './frames';
import { curvePoints, RegionFill, SketchLines } from './SketchGraphics';
import { defaultLabel, dimGeometry, dimRefs, dimSegments, measureDim } from './dimGeom';

type V2 = Vec2;

/** Distance from p to a curve entity (2D). */
/** Closest point on a line segment / circle / arc (sketch coordinates). */
function nearestOn(e: SkEntity, p: V2, P: Map<string, SkPoint>): V2 | null {
  if (e.t === 'line') {
    const a = P.get(e.a), b = P.get(e.b);
    if (!a || !b) return null;
    const dx = b.x - a.x, dy = b.y - a.y;
    const L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a.x) * dx + (p[1] - a.y) * dy) / L2));
    return [a.x + dx * t, a.y + dy * t];
  }
  if (e.t === 'circle' || e.t === 'arc') {
    const c = P.get(e.c);
    if (!c) return null;
    const r = e.t === 'circle' ? e.r : Math.hypot(P.get(e.a)!.x - c.x, P.get(e.a)!.y - c.y);
    let ang = Math.atan2(p[1] - c.y, p[0] - c.x);
    if (e.t === 'arc') {
      // stay on the arc: snap to the nearer end when outside its sweep
      const pts = curvePoints(e, P);
      let best = pts[0]!, bd = Infinity;
      for (const q of pts) { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < bd) { bd = d; best = q; } }
      ang = Math.atan2(best[1] - c.y, best[0] - c.x);
      const onArc: V2 = [c.x + r * Math.cos(Math.atan2(p[1] - c.y, p[0] - c.x)), c.y + r * Math.sin(Math.atan2(p[1] - c.y, p[0] - c.x))];
      return Math.hypot(onArc[0] - best[0], onArc[1] - best[1]) < r * 0.2 ? onArc : [c.x + r * Math.cos(ang), c.y + r * Math.sin(ang)];
    }
    return [c.x + r * Math.cos(ang), c.y + r * Math.sin(ang)];
  }
  return null;
}

const INFER_BADGE: Record<Inference['kind'], { t: string; label: string } | null> = {
  point: { t: '•', label: 'Coincident' }, center: { t: '◎', label: 'Centre (coincident)' }, origin: { t: '⚓', label: 'Origin' },
  mid: { t: 'M', label: 'Midpoint' }, onLine: { t: '∈', label: 'On line' }, onCircle: { t: '∈', label: 'On curve' },
  align: null, grid: null, free: null,
};

function distTo(e: SkEntity, p: V2, P: Map<string, SkPoint>): number {
  if (e.t === 'point') return Math.hypot(e.x - p[0], e.y - p[1]);
  if (e.t === 'line') {
    const a = P.get(e.a)!, b = P.get(e.b)!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a.x) * dx + (p[1] - a.y) * dy) / L2));
    return Math.hypot(a.x + dx * t - p[0], a.y + dy * t - p[1]);
  }
  if (e.t === 'circle') {
    const c = P.get(e.c)!;
    return Math.abs(Math.hypot(p[0] - c.x, p[1] - c.y) - e.r);
  }
  const pts = curvePoints(e, P);
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!, b = pts[i + 1]!;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2));
    best = Math.min(best, Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]));
  }
  return best;
}

const GLYPH: Partial<Record<Constraint['type'], string>> = {
  horizontal: 'H', vertical: 'V', parallel: '∥', perpendicular: '⊥', equal: '=', tangent: 'T', concentric: '◎', midpoint: 'M', fix: '⚓', coincident: '•', pointOnLine: '•', pointOnCircle: '•', pointOnEllipse: '•', pointOnSpline: '•', collinear: '≡', symmetric: '⇹',
};

/** Where a constraint's label / glyph goes (sketch coordinates). */
function anchorOf(c: Constraint, ents: Map<string, SkEntity>, P: Map<string, SkPoint>, scale: number): V2 | null {
  const mid = (id: string): V2 | null => {
    const e = ents.get(id);
    if (!e) return null;
    if (e.t === 'point') return [e.x, e.y];
    if (e.t === 'line') {
      const a = P.get(e.a)!, b = P.get(e.b)!;
      const n = [-(b.y - a.y), b.x - a.x];
      const l = Math.hypot(n[0]!, n[1]!) || 1;
      return [(a.x + b.x) / 2 + (n[0]! / l) * scale, (a.y + b.y) / 2 + (n[1]! / l) * scale];
    }
    if (e.t === 'circle') {
      const cc = P.get(e.c)!;
      return [cc.x + e.r * 0.72, cc.y + e.r * 0.72];
    }
    const pts = curvePoints(e, P);
    return pts[Math.floor(pts.length / 2)] ?? null;
  };
  if (c.refs.length === 1) return mid(c.refs[0]!);
  const a = mid(c.refs[0]!), b = mid(c.refs[1]!);
  if (!a || !b) return a ?? b;
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

interface DimLabelProps {
  c: Constraint;
  at: V2;
  frame: Frame3;
  values: Record<string, number>;
  measuredVal?: number | null;
  failed: boolean;
  /** Screen → sketch-plane coordinates (for dragging). */
  toSketch: (x: number, y: number) => V2 | null;
  onDrag: (p: V2 | null) => void;
  onDrop: (p: V2) => void;
  onHover: (on: boolean) => void;
  onReset: () => void;
  onToggleDriven: () => void;
  onDelete: () => void;
}

/** A sketch dimension's value: click to edit, drag to move, right-click for more. */
function DimLabel({ c, at, frame, values, measuredVal, failed, toSketch, onDrag, onDrop, onHover, onReset, onToggleDriven, onDelete }: DimLabelProps) {
  const [edit, setEdit] = useState(false);
  const [menu, setMenu] = useState(false);
  const [text, setText] = useState(c.value ?? '');
  const press = useRef<{ x: number; y: number; moved: boolean; last: V2 | null } | null>(null);
  let shown = c.value ?? '';
  if (c.driven && measuredVal !== undefined && measuredVal !== null) {
    shown = measuredVal.toFixed(2);
  } else {
    try {
      const v = evalExpr(c.value ?? '0', values);
      const num = Number(v.toFixed(3));
      shown = /^-?[\d.]+$/.test((c.value ?? '').trim()) ? String(num) : `${c.value} = ${num}`;
    } catch { /* keep text */ }
  }
  const prefix = c.type === 'diameter' ? 'Ø' : c.type === 'radius' ? 'R' : c.type === 'majorRadius' ? 'a' : c.type === 'minorRadius' ? 'b' : c.type === 'angle' ? '∠' : '';
  const suffix = c.type === 'angle' ? '°' : '';
  const kind = c.type === 'diameter' ? 'Diameter' : c.type === 'radius' ? 'Radius' : c.type === 'majorRadius' ? 'Major radius' : c.type === 'minorRadius' ? 'Minor radius' : c.type === 'angle' ? 'Angle' : c.type === 'hdistance' ? 'Horizontal distance' : c.type === 'vdistance' ? 'Vertical distance' : 'Distance';
  const w = toWorld(frame, at);
  const startEdit = () => { if (c.driven) return; setText(c.value ?? ''); setEdit(true); setMenu(false); };
  return (
    <Html position={w} center zIndexRange={[20, 10]}>
      {edit ? (
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => setEdit(false)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              const err = setDimension(c.id, text.trim() || '0');
              if (err) useCadStore.getState().set({ buildError: err });
              setEdit(false);
            }
            if (e.key === 'Escape') setEdit(false);
          }}
          className="w-24 rounded border border-accent bg-surface px-1 text-[12px] text-ink outline-none"
        />
      ) : (
        <div className="relative">
          <button
            type="button"
            data-dim={c.id}
            data-driven={c.driven ? 'true' : undefined}
            title={c.driven ? `${kind} (reference) — drag to move, right-click to make driving` : `${kind} — drag to move, click to edit, right-click for more`}
            onPointerEnter={() => onHover(true)}
            onPointerLeave={() => { if (!press.current) onHover(false); }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              press.current = { x: e.clientX, y: e.clientY, moved: false, last: null };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const pr = press.current;
              if (!pr) return;
              if (!pr.moved && Math.hypot(e.clientX - pr.x, e.clientY - pr.y) < 4) return;
              pr.moved = true;
              const q = toSketch(e.clientX, e.clientY);
              if (q) { pr.last = q; onDrag(q); }
            }}
            onPointerUp={(e) => {
              const pr = press.current;
              press.current = null;
              if (!pr) return;
              e.stopPropagation();
              if (pr.moved) { onDrag(null); if (pr.last) onDrop(pr.last); } else startEdit();
            }}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu((m) => !m); }}
            className={`cursor-move touch-none select-none whitespace-nowrap rounded px-1 font-mono text-[11.5px] font-bold shadow ${failed ? 'bg-err text-white' : c.driven ? 'bg-[#2b2833] text-[#9ca3af] hover:bg-[#3a3644]' : 'bg-[#1d3557] text-[#d6e6ff] hover:bg-accent'}`}
          >
            {c.driven ? `(${prefix}${shown}${suffix})` : `${prefix}${shown}${suffix}`}
          </button>
          {menu && (
            <div role="menu" className="absolute left-full top-0 z-10 ml-1 w-44 rounded-md border border-line bg-surface py-1 text-[12px] shadow-xl" onPointerLeave={() => setMenu(false)} data-testid="dim-menu">
              <p className="m-0 px-3 pb-1 text-[10.5px] text-muted">{kind}{c.driven ? ' (driven)' : ''}</p>
              {!c.driven && <button type="button" role="menuitem" className="block w-full px-3 py-1 text-left text-ink hover:bg-surface-3" onClick={startEdit}>Edit value</button>}
              <button type="button" role="menuitem" className="flex w-full items-center justify-between px-3 py-1 text-left text-ink hover:bg-surface-3" data-testid="dim-driven" onClick={() => { setMenu(false); onToggleDriven(); }}>
                <span>Driven (reference)</span>
                {c.driven && <span className="text-accent">✓</span>}
              </button>
              <button type="button" role="menuitem" className="block w-full px-3 py-1 text-left text-ink hover:bg-surface-3" data-testid="dim-reset" onClick={() => { setMenu(false); onReset(); }}>Reset position</button>
              <button type="button" role="menuitem" className="block w-full border-t border-line px-3 py-1 text-left text-err hover:bg-surface-3" data-testid="dim-delete" onClick={() => { setMenu(false); onHover(false); onDelete(); }}>Delete dimension</button>
            </div>
          )}
        </div>
      )}
    </Html>
  );
}

/** Interactive editor for the active sketch: tools, snapping, dragging, dimensions. */
export function SketchEditor() {
  const doc = useCadStore((s) => s.doc);
  const build = useCadStore((s) => s.build);
  const tool = useCadStore((s) => s.tool);
  const dimMode = useCadStore((s) => s.dimMode);
  const sel = useCadStore((s) => s.sketchSel);
  const sides = useCadStore((s) => s.polygonSides);
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const sk = activeSketch();
  const frame = useMemo(() => (sk ? sketchFrame(sk, build) : null), [sk?.plane, build, sk]);
  const [cursor, setCursor] = useState<V2 | null>(null);
  const [clicks, setClicks] = useState<V2[]>([]);
  const [chainStart, setChainStart] = useState<string | null>(null);
  const [chainPrev, setChainPrev] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [inf, setInf] = useState<(Inference & { guides: Array<[V2, V2]>; h?: boolean; v?: boolean }) | null>(null);
  /** Inferences of the earlier clicks of a multi-click tool (rectangle corner, circle centre, …). */
  const clickInfs = useRef<Inference[]>([]);
  /** A dimension label being dragged (sketch coordinates) and the dimension under the pointer. */
  const [dimDrag, setDimDrag] = useState<{ id: string; p: V2 } | null>(null);
  /** Entities whose size is suggested as a dimension right after drawing (click the chip or just type a number). */
  const [sugg, setSugg] = useState<string[]>([]);
  const [suggEdit, setSuggEdit] = useState<{ id: string; text: string } | null>(null);
  /** Selection box being dragged (sketch coordinates; `crossing` = dragged right→left, selects anything it touches). */
  const [box, setBox] = useState<{ a: V2; b: V2; crossing: boolean } | null>(null);
  const boxRef = useRef<{ a: V2; sx: number; sy: number; moved: boolean } | null>(null);
  const [dimHover, setDimHover] = useState<string | null>(null);
  const [conHover, setConHover] = useState<string | null>(null);
  const [dimPick, setDimPick] = useState<string[]>([]);
  const [prompt, setPrompt] = useState<{ at: V2; kind: 'dim' | 'fillet' | 'chamfer' | 'offset' | 'sktext'; refs: string[]; type?: Constraint['type']; value: string; size?: string; fontId?: string; side?: V2 } | null>(null);
  const [tanStartId, setTanStartId] = useState<string | null>(null);
  const drag = useRef<{ point: string; moved: boolean } | null>(null);
  const [dragEnts, setDragEnts] = useState<SkEntity[] | null>(null);

  // reset tool state when the tool changes
  useEffect(() => {
    setClicks([]);
    setChainStart(null);
    setChainPrev(null);
    setTanStartId(null);
    setDimPick([]);
    setPrompt(null);
    setSugg([]);
    setSuggEdit(null);
    setBox(null);
    boxRef.current = null;
    clickInfs.current = [];
  }, [tool]);

  const values = useMemo(() => resolveVariables(configVariables(doc)).values, [doc]);
  const ents = dragEnts ?? sk?.entities ?? [];
  const P = useMemo(() => pointsOf(ents), [ents]);
  const byId = useMemo(() => new Map(ents.map((e) => [e.id, e])), [ents]);
  const regions = useMemo(() => sketchRegions(ents), [ents]);
  const solve = useMemo(() => {
    if (!sk) return null;
    const vals: Record<string, number> = {};
    for (const c of sk.constraints) if (c.value !== undefined) { try { vals[c.id] = evalExpr(c.value, values); } catch { vals[c.id] = 0; } }
    return solveSketch(sk.entities, sk.constraints, vals);
  }, [sk, values]);
  const dimVals = values;

  // keyboard: Esc ends the tool step, Delete removes the selection
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useAsm.getState().open || useDrawing.getState().open) return;
      const t = e.target as HTMLElement | null;
      if (t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
      if (sugg.length && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // just type a number to size the shape you drew; Tab moves to the next suggested dimension
        if (/^[0-9.,]$/.test(e.key)) { e.preventDefault(); setSuggEdit({ id: suggEdit?.id ?? sugg[0]!, text: e.key }); return; }
        if (e.key === 'Tab') { e.preventDefault(); const i = suggEdit ? sugg.indexOf(suggEdit.id) : -1; setSuggEdit({ id: sugg[(i + 1) % sugg.length]!, text: '' }); return; }
        if (e.key === 'Escape') { setSugg([]); setSuggEdit(null); return; }
      }
      if (e.key === 'Enter' && useCadStore.getState().tool === 'spline' && clicks.length >= 2) {
        e.preventDefault();
        addSpline(clicks, false, 1e-3);
        setClicks([]);
        return;
      }
      if (e.key === 'Escape') {
        if (clicks.length || chainPrev || dimPick.length || prompt) {
          if (useCadStore.getState().tool === 'spline' && clicks.length >= 2) addSpline(clicks, false, 1e-3);
          setClicks([]); setChainPrev(null); setChainStart(null); setDimPick([]); setPrompt(null);
        } else useCadStore.getState().set({ tool: 'select', sketchSel: [] });
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && useCadStore.getState().sketchSel.length) deleteEntities(useCadStore.getState().sketchSel);
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const keys: Record<string, 'line' | 'centerline' | 'rect' | 'circle' | 'arc' | 'dimension' | 'trim' | 'extend' | 'offset' | 'project' | 'point' | 'select' | 'polygon' | 'slot'> = {
        l: 'line', q: 'centerline', r: 'rect', c: 'circle', a: 'arc', d: 'dimension', t: 'trim', x: 'extend', o: 'offset', u: 'project', p: 'point', s: 'select', g: 'polygon',
      };
      const t2 = keys[e.key.toLowerCase()];
      if (t2) useCadStore.getState().set({ tool: t2, ...(t2 === 'offset' ? {} : { sketchSel: [] }) });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clicks.length, chainPrev, dimPick.length, prompt, sugg, suggEdit]);

  if (!sk || !frame) return null;

  const wpp = (() => {
    const d = camera.position.distanceTo(new Vector3(...frame.origin));
    return (2 * d * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, size.height);
  })();
  const tol = wpp * 9;
  const grid = (() => {
    const raw = wpp * 12;
    for (const s of [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50]) if (s >= raw) return s;
    return 100;
  })();

  const local = (e: ThreeEvent<PointerEvent | MouseEvent>): V2 => toLocal(frame, [e.point.x, e.point.y, e.point.z]);
  /** Screen position → point on the sketch plane (sketch coordinates). */
  const toSketch = (x: number, y: number): V2 | null => {
    const r = gl.domElement.getBoundingClientRect();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.ray.intersectPlane(new Plane().setFromNormalAndCoplanarPoint(new Vector3(...frame.normal), new Vector3(...frame.origin)), new Vector3());
    return hit ? toLocal(frame, [hit.x, hit.y, hit.z]) : null;
  };
  /**
   * Onshape-style inferencing: snaps to existing points (ends, centres), the origin, line midpoints, anywhere
   * on a curve, and horizontal / vertical alignment with the previous click or any point; else the grid.
   * Alt turns it off.
   */
  const infer = (p: V2, off = false): Inference & { point?: string; guides: Array<[V2, V2]>; h?: boolean; v?: boolean } => {
    if (off) return { p, kind: 'free', guides: [] };
    const s = snapPoint(ents, p, tol);
    if (s) {
      const isCenter = ents.some((e) => (e.t === 'circle' || e.t === 'arc') && e.c === s.id);
      return { p: [s.x, s.y], point: s.id, ref: s.id, kind: isCenter ? 'center' : 'point', guides: [] };
    }
    if (Math.hypot(p[0], p[1]) < tol) return { p: [0, 0], kind: 'origin', guides: [] };
    for (const e of ents) {
      if (e.t !== 'line') continue;
      const a = P.get(e.a), b = P.get(e.b);
      if (!a || !b) continue;
      const m: V2 = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      if (Math.hypot(m[0] - p[0], m[1] - p[1]) < tol) return { p: m, ref: e.id, kind: 'mid', guides: [] };
    }
    let near: { e: SkEntity; q: V2; d: number } | null = null;
    for (const e of ents) {
      if (e.t === 'point' || (e as { construction?: boolean }).construction && e.t !== 'line') continue;
      const q = nearestOn(e, p, P);
      if (!q) continue;
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < tol * 0.8 && (!near || d < near.d)) near = { e, q, d };
    }
    if (near) return { p: near.q, ref: near.e.id, kind: near.e.t === 'line' ? 'onLine' : 'onCircle', guides: [] };
    // horizontal / vertical alignment: the previous click first, then any point
    const anchor: V2 | null = chainPrev && P.get(chainPrev) ? [P.get(chainPrev)!.x, P.get(chainPrev)!.y] : clicks.length ? clicks[clicks.length - 1]! : null;
    const cands: V2[] = [...(anchor ? [anchor] : []), [0, 0], ...ents.filter((e): e is SkPoint => e.t === 'point').map((e): V2 => [e.x, e.y])];
    let x = Math.round(p[0] / grid) * grid, y = Math.round(p[1] / grid) * grid;
    let gx: V2 | null = null, gy: V2 | null = null;
    for (const c of cands) {
      if (!gx && Math.abs(c[0] - p[0]) < tol * 0.7) { x = c[0]; gx = c; }
      if (!gy && Math.abs(c[1] - p[1]) < tol * 0.7) { y = c[1]; gy = c; }
    }
    const q: V2 = [x, y];
    const guides: Array<[V2, V2]> = [];
    if (gx) guides.push([gx, q]);
    if (gy) guides.push([gy, q]);
    return { p: q, kind: gx || gy ? 'align' : 'grid', guides, v: !!gx, h: !!gy };
  };
  const snap = (p: V2, off = false) => infer(p, off);
  const hitEntity = (p: V2): string | null => {
    let best: string | null = null, bd = tol;
    for (const e of ents) {
      if (e.t !== 'point') continue;
      const d = distTo(e, p, P);
      if (d < bd) { bd = d; best = e.id; }
    }
    if (best) return best;
    bd = tol * 0.8;
    for (const e of ents) {
      if (e.t === 'point') continue;
      const d = distTo(e, p, P);
      if (d < bd) { bd = d; best = e.id; }
    }
    return best;
  };
  /** A fixed point at the origin, created on demand when something snaps there. */
  const originPoint = (d: Draft, p: V2): string => {
    const id = d.point(p);
    if (Math.hypot(p[0], p[1]) < 1e-9 && !d.cons.some((c) => c.type === 'fix' && c.refs[0] === id)) d.con('fix', [id]);
    return id;
  };

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    const p = local(e);
    if (boxRef.current) {
      const b = boxRef.current;
      const ne = e.nativeEvent;
      if (!b.moved && Math.hypot(ne.clientX - b.sx, ne.clientY - b.sy) < 5) return;
      b.moved = true;
      setBox({ a: b.a, b: p, crossing: ne.clientX < b.sx });
      return;
    }
    if (drag.current) {
      drag.current.moved = true;
      const vals: Record<string, number> = {};
      for (const c of sk.constraints) if (c.value !== undefined) { try { vals[c.id] = evalExpr(c.value, values); } catch { vals[c.id] = 0; } }
      const r = solveSketch(sk.entities, sk.constraints, vals, { point: drag.current.point, to: p });
      setDragEnts(r.entities);
      return;
    }
    const drawing = tool !== 'select' && tool !== 'dimension' && tool !== 'trim' && tool !== 'fillet';
    const s = snap(p, e.nativeEvent.altKey);
    setCursor(s.p);
    setInf(drawing ? s : null);
    // glow what is under the cursor in every tool (the snap target while drawing)
    setHover(drawing ? (s.ref && byId.get(s.ref)?.t !== 'point' ? s.ref : s.point ?? hitEntity(p)) : hitEntity(p));
  };

  const onDown = (e: ThreeEvent<PointerEvent>) => {
    if (e.button !== 0 || tool !== 'select') return;
    const p = local(e);
    const h = hitEntity(p);
    const ent = h ? byId.get(h) : null;
    if (ent?.t === 'point') {
      e.stopPropagation();
      drag.current = { point: ent.id, moved: false };
      if (controls) controls.enabled = false;
      (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
    } else {
      // empty space (or a line / circle): drag a selection box; a plain click still selects
      boxRef.current = { a: p, sx: e.nativeEvent.clientX, sy: e.nativeEvent.clientY, moved: false };
      if (controls) controls.enabled = false;
      (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
    }
  };
  /** Everything a selection box picks: window (left→right) = fully inside, crossing (right→left) = touching. */
  const boxPick = (a: V2, b: V2, crossing: boolean): string[] => {
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    const inside = (q: V2) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
    const cross = (p: V2, q: V2, r: V2, t: V2) => {
      const d = (q[0] - p[0]) * (t[1] - r[1]) - (q[1] - p[1]) * (t[0] - r[0]);
      if (Math.abs(d) < 1e-12) return false;
      const u = ((r[0] - p[0]) * (t[1] - r[1]) - (r[1] - p[1]) * (t[0] - r[0])) / d;
      const v = ((r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0])) / d;
      return u >= 0 && u <= 1 && v >= 0 && v <= 1;
    };
    const corners: V2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const segHits = (p: V2, q: V2) => inside(p) || inside(q) || corners.some((c, i) => cross(p, q, c, corners[(i + 1) % 4]!));
    const out: string[] = [];
    for (const en of ents) {
      if (en.t === 'point') { if (inside([en.x, en.y])) out.push(en.id); continue; }
      const pts = curvePoints(en, P);
      if (pts.length < 2) continue;
      const hit = crossing ? pts.some((q, i) => (i + 1 < pts.length ? segHits(q, pts[i + 1]!) : false)) : pts.every(inside);
      if (hit) out.push(en.id);
    }
    return out;
  };
  const onUp = (e?: ThreeEvent<PointerEvent>) => {
    if (boxRef.current) {
      const b = boxRef.current;
      boxRef.current = null;
      if (controls) controls.enabled = true;
      if (b.moved && box) {
        const picked = boxPick(box.a, box.b, box.crossing);
        const ne = e?.nativeEvent;
        const cur = useCadStore.getState().sketchSel;
        const next = ne?.altKey ? cur.filter((x) => !picked.includes(x)) : ne?.ctrlKey || ne?.metaKey ? [...cur.filter((x) => !picked.includes(x)), ...picked.filter((x) => !cur.includes(x))] : ne?.shiftKey ? [...cur, ...picked.filter((x) => !cur.includes(x))] : picked;
        useCadStore.getState().set({ sketchSel: next });
      }
      setBox(null);
    }
    if (!drag.current) return;
    if (controls) controls.enabled = true;
    const d = drag.current;
    drag.current = null;
    if (d.moved && dragEnts) commitSketch('Drag', dragEnts, sk.constraints);
    setDragEnts(null);
  };

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 4) return;
    e.stopPropagation();
    setSugg([]);
    setSuggEdit(null);
    const raw = local(e);
    const sn = snap(raw, e.nativeEvent.altKey);
    const { p, point } = sn;
    const s = useCadStore.getState();
    switch (tool) {
      case 'select': {
        const h = hitEntity(raw);
        if (!h) return s.set({ sketchSel: [] });
        s.set({ sketchSel: e.shiftKey || e.ctrlKey ? (sel.includes(h) ? sel.filter((x) => x !== h) : [...sel, h]) : [h] });
        return;
      }
      case 'point': {
        const d = new Draft(sk, tol, false);
        originPoint(d, p);
        d.commit('Point');
        applyInferences([sn]);
        return;
      }
      case 'line':
      case 'centerline': {
        const d = new Draft(sk, tol, tool === 'centerline' ? true : s.construction);
        const id = point ?? originPoint(d, p);
        if (!chainPrev) {
          // first click: remember the start (a new point is committed with the first segment)
          if (!point) { d.commit('Line start'); applyInferences([sn]); }
          setChainStart(id);
          setChainPrev(id);
          return;
        }
        if (id === chainPrev) return;
        const lid = d.line(chainPrev, id);
        d.commit(tool === 'centerline' ? 'Centerline' : 'Line');
        applyInferences([sn]);
        if (tool === 'line') setSugg([lid]);
        if (id === chainStart) {
          setChainStart(null);
          setChainPrev(null);
        } else setChainPrev(id);
        return;
      }
      case 'rect':
      case 'crect':
      case 'circle':
      case 'polygon': {
        if (!clicks.length) { clickInfs.current = [sn]; return setClicks([p]); }
        const a = clicks[0]!;
        let made: string[] | undefined;
        if (tool === 'rect') made = addRect(a, p, tol);
        if (tool === 'crect') made = addCenterRect(a, p, tol);
        if (tool === 'circle') made = addCircle(a, Math.hypot(p[0] - a[0], p[1] - a[1]), tol);
        if (tool === 'polygon') addPolygon(a, p, sides, tol);
        if (made) setSugg(tool === 'circle' ? made.filter((x) => x.startsWith('c')) : made.filter((x) => x.startsWith('l')).slice(0, 2));
        applyInferences([...clickInfs.current, sn]);
        clickInfs.current = [];
        setClicks([]);
        return;
      }
      case 'arc':
      case 'carc':
      case 'circle3':
      case 'ellipse':
      case 'rect3':
      case 'cslot':
      case 'slot': {
        const next = [...clicks, p];
        if (next.length < 3) { clickInfs.current = [...(clicks.length ? clickInfs.current : []), sn]; return setClicks(next); }
        if (tool === 'arc') addArc3(next[0]!, next[1]!, next[2]!, tol);
        else if (tool === 'carc') addCenterArc(next[0]!, next[1]!, next[2]!, tol);
        else if (tool === 'circle3') addCircle3(next[0]!, next[1]!, next[2]!, tol);
        else if (tool === 'ellipse') addEllipse(next[0]!, next[1]!, next[2]!, tol);
        else if (tool === 'rect3') addRect3(next[0]!, next[1]!, next[2]!, tol);
        else if (tool === 'cslot') addCenterSlot(next[0]!, next[1]!, next[2]!, tol);
        else {
          const [c1, c2, q] = next as [V2, V2, V2];
          const L = Math.hypot(c2[0] - c1[0], c2[1] - c1[1]) || 1;
          const r = Math.abs(((q[0] - c1[0]) * -(c2[1] - c1[1]) + (q[1] - c1[1]) * (c2[0] - c1[0])) / L);
          addSlot(c1, c2, r, tol);
        }
        applyInferences([...clickInfs.current, sn]);
        clickInfs.current = [];
        setClicks([]);
        return;
      }
      case 'aslot': {
        const next = [...clicks, p];
        if (next.length < 4) { return setClicks(next); }
        const [c, s1, e1, w] = next as [V2, V2, V2, V2];
        const R = Math.hypot(s1[0] - c[0], s1[1] - c[1]);
        const r = Math.max(0.5, Math.abs(Math.hypot(w[0] - c[0], w[1] - c[1]) - R));
        addArcSlot(c, s1, e1, r, tol);
        setClicks([]);
        return;
      }
      case 'tarc': {
        if (!tanStartId) {
          if (!point || !tangentAtPoint(sk, point)) return s.set({ buildError: 'Click an endpoint of an existing line or arc to start a tangent arc.' });
          setTanStartId(point);
          return;
        }
        const err = addTangentArc(tanStartId, p, tol);
        if (err) s.set({ buildError: err });
        setTanStartId(null);
        return;
      }
      case 'sktext': {
        const defaultFont = bundledFonts()[0]?.id ?? 'cairo-bold';
        setPrompt({ at: p, kind: 'sktext', refs: [], value: 'Text', size: '10', fontId: defaultFont });
        return;
      }
      case 'split': {
        const h = hitEntity(raw);
        if (!h) return;
        const err = splitEntityAt(h, raw);
        if (err) s.set({ buildError: err });
        return;
      }
      case 'intersect': {
        const err = intersectBodiesWithPlane(frame, tol);
        if (err) s.set({ buildError: err });
        return;
      }
      case 'spline': {
        if (clicks.length >= 3 && Math.hypot(p[0] - clicks[0]![0], p[1] - clicks[0]![1]) <= tol * 1.4) {
          addSpline(clicks, true, tol);
          setClicks([]);
          return;
        }
        setClicks([...clicks, p]);
        return;
      }
      case 'fillet':
      case 'chamfer': {
        const h = hitEntity(raw);
        const ent = h ? byId.get(h) : null;
        if (ent?.t !== 'point') return s.set({ buildError: 'Click a corner point where two lines meet.' });
        setPrompt({ at: [ent.x, ent.y], kind: tool, refs: [ent.id], value: '3' });
        return;
      }
      case 'extend': {
        const h = hitEntity(raw);
        if (!h) return;
        const err = extendLineAt(h, raw);
        if (err) s.set({ buildError: err });
        return;
      }
      case 'offset': {
        const h = hitEntity(raw);
        const refs = sel.length ? sel : h ? [h] : [];
        if (!refs.length) return s.set({ buildError: 'Click a line, circle, or arc (or select entities first) to offset.' });
        setPrompt({ at: raw, kind: 'offset', refs, value: '2', side: raw });
        return;
      }
      case 'project': {
        const err = projectGeometryAt(raw, frame, tol * 1.8);
        if (err) s.set({ buildError: err });
        return;
      }
      case 'smirror': {
        const h = hitEntity(raw);
        if (!h) return;
        if (!sel.length) return s.set({ buildError: 'Select the entities to mirror first (using Select), then click the mirror line.' });
        const err = mirrorSketchEntities(sel, h);
        if (err) s.set({ buildError: err });
        else s.set({ sketchSel: [] });
        return;
      }
      case 'trim': {
        const h = hitEntity(raw);
        if (!h) return;
        const err = trimAt(h, raw);
        if (err) s.set({ buildError: err });
        return;
      }
      case 'dimension': {
        const h = hitEntity(raw);
        if (h) {
          const picks = dimPick.includes(h) ? dimPick : [...dimPick, h].slice(-2);
          if (picks.length === 2) {
            const d = dimensionFor(picks, sk, dimMode);
            if (d) setPrompt({ at: raw, kind: 'dim', refs: d.refs, type: d.type, value: String(Number(d.current.toFixed(3))) });
            setDimPick([]);
          } else setDimPick(picks);
          return;
        }
        // empty space: dimension the single picked entity
        if (dimPick.length === 1) {
          const d = dimensionFor(dimPick, sk, dimMode);
          if (d) setPrompt({ at: raw, kind: 'dim', refs: d.refs, type: d.type, value: String(Number(d.current.toFixed(3))) });
          setDimPick([]);
        }
        return;
      }
    }
  };

  // ---- previews
  const preview: SkEntity[] = [];
  if (cursor) {
    const pid = (id: string, q: V2): SkPoint => ({ id, t: 'point', x: q[0], y: q[1] });
    if ((tool === 'line' || tool === 'centerline') && chainPrev) {
      const a = P.get(chainPrev);
      if (a) preview.push(pid('_a', [a.x, a.y]), pid('_b', cursor), { id: '_l', t: 'line', a: '_a', b: '_b', ...(tool === 'centerline' ? { construction: true } : {}) });
    }
    const a = clicks[0];
    if (a && (tool === 'rect' || tool === 'crect')) {
      const [x0, y0, x1, y1] = tool === 'rect' ? [a[0], a[1], cursor[0], cursor[1]] : [2 * a[0] - cursor[0], 2 * a[1] - cursor[1], cursor[0], cursor[1]];
      preview.push(pid('_1', [x0, y0]), pid('_2', [x1, y0]), pid('_3', [x1, y1]), pid('_4', [x0, y1]), { id: '_a', t: 'line', a: '_1', b: '_2' }, { id: '_b', t: 'line', a: '_2', b: '_3' }, { id: '_c', t: 'line', a: '_3', b: '_4' }, { id: '_d', t: 'line', a: '_4', b: '_1' });
    }
    if (a && tool === 'circle') preview.push(pid('_c', a), { id: '_o', t: 'circle', c: '_c', r: Math.hypot(cursor[0] - a[0], cursor[1] - a[1]) });
    if (a && tool === 'polygon') {
      const r = Math.hypot(cursor[0] - a[0], cursor[1] - a[1]), a0 = Math.atan2(cursor[1] - a[1], cursor[0] - a[0]);
      for (let i = 0; i < sides; i++) preview.push(pid(`_p${i}`, [a[0] + r * Math.cos(a0 + (i * 2 * Math.PI) / sides), a[1] + r * Math.sin(a0 + (i * 2 * Math.PI) / sides)]));
      for (let i = 0; i < sides; i++) preview.push({ id: `_l${i}`, t: 'line', a: `_p${i}`, b: `_p${(i + 1) % sides}` });
    }
    if (tool === 'arc' && clicks.length === 1) preview.push(pid('_a', clicks[0]!), pid('_b', cursor), { id: '_l', t: 'line', a: '_a', b: '_b', construction: true });
    if (tool === 'arc' && clicks.length === 2) {
      const c = circumcenter(clicks[0]!, cursor, clicks[1]!);
      if (c) {
        const ang = (q: V2) => Math.atan2(q[1] - c[1], q[0] - c[0]);
        const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const ccw = norm(ang(cursor) - ang(clicks[0]!)) < norm(ang(clicks[1]!) - ang(clicks[0]!));
        preview.push(pid('_c', c), pid('_a', clicks[0]!), pid('_b', clicks[1]!), { id: '_r', t: 'arc', c: '_c', a: ccw ? '_a' : '_b', b: ccw ? '_b' : '_a' });
      }
    }
    if (tool === 'slot' && clicks.length >= 1) {
      preview.push(pid('_a', clicks[0]!), pid('_b', clicks[1] ?? cursor), { id: '_l', t: 'line', a: '_a', b: '_b', construction: true });
    }
    if (tool === 'cslot' && clicks.length >= 1) {
      const c = clicks[0]!, e1 = clicks[1] ?? cursor;
      const e2: V2 = [2 * c[0] - e1[0], 2 * c[1] - e1[1]];
      preview.push(pid('_a', e1), pid('_b', e2), { id: '_l', t: 'line', a: '_a', b: '_b', construction: true });
    }
    if (tool === 'rect3' && clicks.length === 1) {
      preview.push(pid('_a', clicks[0]!), pid('_b', cursor), { id: '_l', t: 'line', a: '_a', b: '_b' });
    }
    if (tool === 'rect3' && clicks.length === 2) {
      const p1 = clicks[0]!, p2 = clicks[1]!;
      const vx = p2[0] - p1[0], vy = p2[1] - p1[1], L = Math.hypot(vx, vy) || 1;
      const nx = -vy / L, ny = vx / L;
      const w = (cursor[0] - p2[0]) * nx + (cursor[1] - p2[1]) * ny;
      const p3: V2 = [p2[0] + nx * w, p2[1] + ny * w], p4: V2 = [p1[0] + nx * w, p1[1] + ny * w];
      preview.push(pid('_1', p1), pid('_2', p2), pid('_3', p3), pid('_4', p4), { id: '_a', t: 'line', a: '_1', b: '_2' }, { id: '_b', t: 'line', a: '_2', b: '_3' }, { id: '_c', t: 'line', a: '_3', b: '_4' }, { id: '_d', t: 'line', a: '_4', b: '_1' });
    }
    if (tool === 'tarc' && tanStartId) {
      const tan = tangentAtPoint(sk, tanStartId);
      if (tan) {
        const sol = solveTangentArc(tan.pos, tan.dir, cursor);
        if (sol && sol.r < 1e5) preview.push(pid('_tc', sol.center), pid('_ta', tan.pos), pid('_tb', cursor), { id: '_tr', t: 'arc', c: '_tc', a: sol.ccw ? '_ta' : '_tb', b: sol.ccw ? '_tb' : '_ta' });
      }
    }
    if (tool === 'aslot' && clicks.length >= 2) {
      const c = clicks[0]!, s1 = clicks[1]!, e1 = clicks[2] ?? cursor;
      const R = Math.hypot(s1[0] - c[0], s1[1] - c[1]);
      const a1 = Math.atan2(e1[1] - c[1], e1[0] - c[0]);
      const en: V2 = [c[0] + R * Math.cos(a1), c[1] + R * Math.sin(a1)];
      preview.push(pid('_ac', c), pid('_as', s1), pid('_ae', en), { id: '_ar', t: 'arc', c: '_ac', a: '_as', b: '_ae', construction: true });
    }
    if (tool === 'carc' && clicks.length === 1) {
      preview.push(pid('_c', clicks[0]!), pid('_a', cursor), { id: '_l', t: 'line', a: '_c', b: '_a', construction: true });
    }
    if (tool === 'carc' && clicks.length === 2) {
      const c = clicks[0]!, st = clicks[1]!;
      const r = Math.hypot(st[0] - c[0], st[1] - c[1]);
      const ang = Math.atan2(cursor[1] - c[1], cursor[0] - c[0]);
      const en: V2 = [c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)];
      preview.push(pid('_c', c), pid('_a', st), pid('_b', en), { id: '_r', t: 'arc', c: '_c', a: '_a', b: '_b' });
    }
    if (tool === 'circle3' && clicks.length === 1) {
      preview.push(pid('_a', clicks[0]!), pid('_b', cursor), { id: '_l', t: 'line', a: '_a', b: '_b', construction: true });
    }
    if (tool === 'circle3' && clicks.length === 2) {
      const c = circumcenter(clicks[0]!, clicks[1]!, cursor);
      if (c) preview.push(pid('_c', c), { id: '_o', t: 'circle', c: '_c', r: Math.hypot(clicks[0]![0] - c[0], clicks[0]![1] - c[1]) });
    }
    if (tool === 'ellipse' && clicks.length === 1) {
      preview.push(pid('_c', clicks[0]!), pid('_a', cursor), { id: '_l', t: 'line', a: '_c', b: '_a', construction: true });
    }
    if (tool === 'ellipse' && clicks.length === 2) {
      const c = clicks[0]!, maj = clicks[1]!;
      const rx = Math.hypot(maj[0] - c[0], maj[1] - c[1]) || 1;
      const ux = (maj[0] - c[0]) / rx, uy = (maj[1] - c[1]) / rx;
      const vx = -uy, vy = ux;
      const ry = Math.max(0.2, Math.abs((cursor[0] - c[0]) * vx + (cursor[1] - c[1]) * vy));
      const N = 32;
      for (let i = 0; i < N; i++) {
        const t = (i * 2 * Math.PI) / N;
        preview.push(pid(`_e${i}`, [c[0] + rx * Math.cos(t) * ux + ry * Math.sin(t) * vx, c[1] + rx * Math.cos(t) * uy + ry * Math.sin(t) * vy]));
      }
      for (let i = 0; i < N; i++) preview.push({ id: `_el${i}`, t: 'line', a: `_e${i}`, b: `_e${(i + 1) % N}` });
    }
    if (tool === 'spline' && clicks.length >= 1) {
      const pts = sampleSpline([...clicks, cursor], false, 6);
      pts.forEach((q, i) => preview.push(pid(`_sp${i}`, q)));
      for (let i = 0; i + 1 < pts.length; i++) preview.push({ id: `_sl${i}`, t: 'line', a: `_sp${i}`, b: `_sp${i + 1}` });
    }
    if (tool === 'project') {
      const cand = findProjectableAt(cursor, frame, tol * 1.8);
      if (cand) {
        if (cand.kind === 'point') preview.push(pid('_pr0', cand.pts[0]!));
        else if (cand.kind === 'circle' && cand.center && cand.radius) preview.push(pid('_prc', cand.center), { id: '_pro', t: 'circle', c: '_prc', r: cand.radius });
        else if (cand.kind === 'arc' && cand.center) preview.push(pid('_prc', cand.center), pid('_pra', cand.pts[0]!), pid('_prb', cand.pts[1]!), { id: '_prr', t: 'arc', c: '_prc', a: '_pra', b: '_prb' });
        else {
          cand.pts.forEach((q, i) => preview.push(pid(`_pr${i}`, q)));
          for (let i = 0; i + 1 < cand.pts.length; i++) preview.push({ id: `_prl${i}`, t: 'line', a: `_pr${i}`, b: `_pr${i + 1}` });
        }
      }
    }
  }

  const fully = solve?.dof === 0 && solve.ok;
  const failed = new Set(solve?.failed ?? []);
  const failedEnts = new Set<string>();
  for (const c of sk.constraints) {
    if (failed.has(c.id)) {
      for (const id of dimRefs(c, byId)) failedEnts.add(id);
    }
  }
  const constrainedSet = new Set(solve?.constrained ?? []);
  const dimHoverC = (dimHover ?? conHover) ? sk.constraints.find((c) => c.id === (dimHover ?? conHover)) : undefined;
  const measured = new Set(dimHoverC ? dimRefs(dimHoverC, byId) : []);
  const colorOf = (e: SkEntity) => {
    if (sel.includes(e.id) || dimPick.includes(e.id)) return '#ffd166';
    if (measured.has(e.id)) return '#d6f1ff';
    if (hover === e.id) return '#e1cce8';
    if (failedEnts.has(e.id)) return '#ef6b73';
    if ((e as { construction?: boolean }).construction) return '#f0b64e';
    return fully || constrainedSet.has(e.id) ? '#f1e9f5' : '#38bdf8';
  };
  const pointColor = (e: SkEntity) => {
    if (sel.includes(e.id) || dimPick.includes(e.id)) return '#ffd166';
    if (hover === e.id || measured.has(e.id)) return '#e1cce8';
    if (failedEnts.has(e.id)) return '#ef6b73';
    return fully || constrainedSet.has(e.id) ? '#f1e9f5' : '#38bdf8';
  };
  const prevColor = () => '#ffd166';
  const prevPoint = () => '#ffd166';
  const P2 = pointsOf(ents);
  const glyphs = sk.constraints.filter((c) => c.value === undefined && GLYPH[c.type] && c.type !== 'coincident');
  const dims = sk.constraints.filter((c) => c.value !== undefined);
  const m = [frame.xDir[0], frame.yDir[0], frame.normal[0], frame.origin[0], frame.xDir[1], frame.yDir[1], frame.normal[1], frame.origin[1], frame.xDir[2], frame.yDir[2], frame.normal[2], frame.origin[2], 0, 0, 0, 1] as const;

  return (
    <group>
      {/* the sketch plane catches all pointer input */}
      <group matrixAutoUpdate={false} ref={(g) => { if (g) { g.matrix.set(...m); g.matrixWorldNeedsUpdate = true; } }}>
        <mesh onPointerMove={onMove} onPointerDown={onDown} onPointerUp={(e) => onUp(e)} onClick={onClick} onPointerLeave={() => { setCursor(null); setInf(null); }}>
          <planeGeometry args={[200000, 200000]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} side={DoubleSide} />
        </mesh>
        <gridHelper args={[grid * 200, 200, '#3b2e4a', '#241b2e']} rotation={[Math.PI / 2, 0, 0]} raycast={() => {}} />
      </group>
      <RegionFill frame={frame} regions={regions} opacity={0.14} />
      <SketchLines frame={frame} entities={ents} colorOf={colorOf} pointColorOf={pointColor} lift={0.05} />
      {preview.length > 0 && <SketchLines frame={frame} entities={preview} colorOf={prevColor} pointColorOf={prevPoint} lift={0.06} />}
      {/* hover glow: a soft wide halo under whatever the cursor is on */}
      {(dimHoverC ? [...measured] : hover ? [hover] : []).map((id) => {
        const he = byId.get(id);
        if (!he || he.t === 'point') return null;
        const pts = curvePoints(he, P).map((q) => toWorld(frame, q).map((v, k) => v + frame.normal[k]! * 0.04) as [number, number, number]);
        return pts.length > 1 ? (
          <group key={id} raycast={() => {}}>
            <Line points={pts} color="#5ec8ff" lineWidth={14} transparent opacity={0.28} depthTest={false} renderOrder={3} />
            <Line points={pts} color="#bfe8ff" lineWidth={5} transparent opacity={0.6} depthTest={false} renderOrder={4} />
          </group>
        ) : null;
      })}
      {/* snap target glow + alignment guides */}
      {(() => {
        const hp = hover ? byId.get(hover) : null;
        const at: V2 | null = inf && INFER_BADGE[inf.kind] ? inf.p : hp?.t === 'point' ? [hp.x, hp.y] : null;
        return (
          <group matrixAutoUpdate={false} ref={(g) => { if (g) { g.matrix.set(...m); g.matrixWorldNeedsUpdate = true; } }}>
            {at && (
              <>
                <mesh position={[at[0], at[1], 0.08]} renderOrder={12} raycast={() => {}}>
                  <circleGeometry args={[wpp * 13, 32]} />
                  <meshBasicMaterial color="#5ec8ff" transparent opacity={0.3} depthTest={false} depthWrite={false} side={DoubleSide} />
                </mesh>
                <mesh position={[at[0], at[1], 0.09]} renderOrder={13} raycast={() => {}}>
                  <ringGeometry args={[wpp * 5.5, wpp * 8, 32]} />
                  <meshBasicMaterial color="#d6f1ff" transparent opacity={0.95} depthTest={false} depthWrite={false} side={DoubleSide} />
                </mesh>
              </>
            )}
            {inf?.guides.map(([a, b], i) => (
              <Line key={i} points={[[a[0], a[1], 0.07], [b[0], b[1], 0.07]]} color="#8fd3ff" lineWidth={1.2} dashed dashSize={wpp * 6} gapSize={wpp * 4} transparent opacity={0.8} depthTest={false} renderOrder={11} />
            ))}
          </group>
        );
      })()}
      {/* selection box: blue = window (fully inside), green dashed = crossing (touching) */}
      {box && (
        <group matrixAutoUpdate={false} ref={(g) => { if (g) { g.matrix.set(...m); g.matrixWorldNeedsUpdate = true; } }} data-testid="sketch-box">
          <mesh position={[(box.a[0] + box.b[0]) / 2, (box.a[1] + box.b[1]) / 2, 0.05]} renderOrder={9} raycast={() => {}}>
            <planeGeometry args={[Math.abs(box.b[0] - box.a[0]) || 1e-3, Math.abs(box.b[1] - box.a[1]) || 1e-3]} />
            <meshBasicMaterial color={box.crossing ? '#52d273' : '#4aa3ff'} transparent opacity={0.14} depthTest={false} depthWrite={false} side={DoubleSide} />
          </mesh>
          <Line
            points={[[box.a[0], box.a[1], 0.06], [box.b[0], box.a[1], 0.06], [box.b[0], box.b[1], 0.06], [box.a[0], box.b[1], 0.06], [box.a[0], box.a[1], 0.06]]}
            color={box.crossing ? '#52d273' : '#4aa3ff'}
            lineWidth={1.4}
            dashed={box.crossing}
            dashSize={wpp * 6}
            gapSize={wpp * 4}
            depthTest={false}
            renderOrder={10}
          />
        </group>
      )}
      {/* suggested dimensions for what was just drawn */}
      {sugg.map((id) => {
        const dd = dimensionFor([id], sk);
        if (!dd) return null;
        const fake: Constraint = { id: `sg-${id}`, type: dd.type, refs: dd.refs, value: String(dd.current) };
        const g = dimGeometry(fake, byId, P2);
        if (!g) return null;
        const off = defaultLabel(g, wpp);
        const label: V2 = [g.base[0] + off[0], g.base[1] + off[1]];
        const segs = dimSegments(g, label, wpp);
        const editing = suggEdit?.id === id ? suggEdit : null;
        const pre = dd.type === 'diameter' ? 'Ø' : dd.type === 'radius' ? 'R' : dd.type === 'majorRadius' ? 'a' : dd.type === 'minorRadius' ? 'b' : '';
        const done = () => { setSugg((l) => l.filter((x) => x !== id)); setSuggEdit(null); };
        const submit = (text: string) => {
          const err = addDimension(dd.type, dd.refs, text.trim() || String(Number(dd.current.toFixed(3))));
          if (err) useCadStore.getState().set({ buildError: err });
          done();
        };
        return (
          <group key={`sg-${id}`}>
            {segs.length > 1 && (
              <group matrixAutoUpdate={false} ref={(gr) => { if (gr) { gr.matrix.set(...m); gr.matrixWorldNeedsUpdate = true; } }}>
                <Line segments points={segs.map((q) => [q[0], q[1], 0.06] as [number, number, number])} color="#7fb4ff" lineWidth={1.2} transparent opacity={0.6} depthTest={false} renderOrder={7} />
              </group>
            )}
            <Html position={toWorld(frame, label)} center zIndexRange={[21, 11]}>
              {editing ? (
                <input
                  autoFocus
                  data-testid="sketch-suggest-input"
                  defaultValue={editing.text}
                  onFocus={(e) => { const el = e.currentTarget; if (!editing.text) el.select(); else el.setSelectionRange(el.value.length, el.value.length); }}
                  onBlur={() => setSuggEdit((cur) => (cur?.id === id ? null : cur))}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') submit(e.currentTarget.value);
                    if (e.key === 'Escape') setSuggEdit(null);
                    if (e.key === 'Tab') { e.preventDefault(); const i = sugg.indexOf(id); setSuggEdit({ id: sugg[(i + 1) % sugg.length]!, text: '' }); }
                  }}
                  className="w-20 rounded border border-accent bg-surface px-1 font-mono text-[12px] text-ink outline-none"
                />
              ) : (
                <button
                  type="button"
                  data-suggest={id}
                  title="Click (or just type a number) to set this dimension"
                  onClick={(e) => { e.stopPropagation(); setSuggEdit({ id, text: '' }); }}
                  className="cursor-text whitespace-nowrap rounded border border-[#7fb4ff] bg-[#0f1a2b]/90 px-1 font-mono text-[11.5px] font-bold text-[#d6e6ff] shadow-[0_0_0_2px_rgba(94,200,255,0.35)] hover:bg-accent"
                >
                  {pre}{Number(dd.current.toFixed(2))}
                </button>
              )}
            </Html>
          </group>
        );
      })}
      {inf && cursor && (INFER_BADGE[inf.kind] || inf.h || inf.v) && !prompt && (
        <Html position={toWorld(frame, [cursor[0] + wpp * 14, cursor[1] - wpp * 14])} zIndexRange={[20, 10]}>
          <span data-testid="sketch-inference" data-kind={inf.kind} title={INFER_BADGE[inf.kind]?.label ?? 'Aligned'} className="pointer-events-none whitespace-nowrap rounded bg-[#1d2a3a] px-1 py-px text-[10px] font-bold text-[#bfe8ff] shadow">
            {INFER_BADGE[inf.kind]?.t ?? [inf.h ? 'H' : '', inf.v ? 'V' : ''].filter(Boolean).join(' ')}
          </span>
        </Html>
      )}
      {/* origin */}
      <mesh position={toWorld(frame, [0, 0])} raycast={() => {}}>
        <sphereGeometry args={[wpp * 3.5, 12, 8]} />
        <meshBasicMaterial color="#ff8a8a" depthTest={false} />
      </mesh>
      {dims.map((c) => {
        const g = dimGeometry(c, byId, P2);
        const label: V2 | null = g ? (dimDrag?.id === c.id ? dimDrag.p : [g.base[0] + (c.label ?? defaultLabel(g, wpp))[0], g.base[1] + (c.label ?? defaultLabel(g, wpp))[1]]) : anchorOf(c, byId, P2, wpp * 18);
        if (!label) return null;
        const segs = g ? dimSegments(g, label, wpp) : [];
        const liveVal = measureDim(c, byId, P2);
        const col = failed.has(c.id) ? '#ef6b73' : dimHover === c.id || dimDrag?.id === c.id ? '#ffd166' : c.driven ? '#8b8d98' : '#7fb4ff';
        const save = (next: Constraint[]) => commitSketch('Move dimension', sk.entities, next);
        return (
          <group key={c.id}>
            {segs.length > 1 && (
              <group matrixAutoUpdate={false} ref={(gr) => { if (gr) { gr.matrix.set(...m); gr.matrixWorldNeedsUpdate = true; } }}>
                <Line segments points={segs.map((q) => [q[0], q[1], 0.06] as [number, number, number])} color={col} lineWidth={1.4} depthTest={false} renderOrder={7} />
              </group>
            )}
            <DimLabel
              c={c}
              at={label}
              frame={frame}
              values={dimVals}
              measuredVal={liveVal}
              failed={failed.has(c.id)}
              toSketch={toSketch}
              onDrag={(q) => setDimDrag(q ? { id: c.id, p: q } : null)}
              onDrop={(q) => { if (g) save(sk.constraints.map((k) => (k.id === c.id ? { ...k, label: [q[0] - g.base[0], q[1] - g.base[1]] as V2 } : k))); }}
              onHover={(on) => setDimHover(on ? c.id : null)}
              onReset={() => save(sk.constraints.map((k) => { if (k.id !== c.id) return k; const { label: _drop, ...rest } = k; void _drop; return rest; }))}
              onToggleDriven={() => {
                const nextDriven = !c.driven;
                const nextVal = !nextDriven && liveVal !== null ? String(Number(liveVal.toFixed(4))) : c.value;
                commitSketch(nextDriven ? 'Make dimension driven' : 'Make dimension driving', sk.entities, sk.constraints.map((k) => (k.id === c.id ? { ...k, driven: nextDriven || undefined, value: nextVal } : k)));
              }}
              onDelete={() => { setDimHover(null); commitSketch('Delete dimension', sk.entities, sk.constraints.filter((k) => k.id !== c.id)); }}
            />
          </group>
        );
      })}
      {glyphs.map((c) => {
        const at = anchorOf(c, byId, P2, wpp * 14);
        const removeCon = () => {
          setConHover(null);
          commitSketch(`Delete ${c.type} constraint`, sk.entities, sk.constraints.filter((k) => k.id !== c.id));
        };
        return at ? (
          <Html key={c.id} position={toWorld(frame, at)} center zIndexRange={[19, 9]}>
            <button
              type="button"
              data-constraint={c.id}
              title={`Click to remove ${c.type} constraint`}
              onPointerEnter={() => setConHover(c.id)}
              onPointerLeave={() => setConHover((cur) => (cur === c.id ? null : cur))}
              onClick={(e) => { e.stopPropagation(); removeCon(); }}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); removeCon(); }}
              className={`cursor-pointer select-none rounded px-0.5 text-[10px] font-bold transition-colors ${failed.has(c.id) ? 'bg-err text-white hover:bg-err/80' : 'bg-[#2a2240] text-[#c4b5fd] hover:bg-err hover:text-white'}`}
            >
              {GLYPH[c.type]}
            </button>
          </Html>
        ) : null;
      })}
      {prompt && (
        <Html position={toWorld(frame, prompt.at)} center zIndexRange={[30, 25]}>
          <form
            className="flex items-center gap-1 rounded border border-accent bg-surface px-1.5 py-1 shadow-xl"
            onSubmit={(e) => {
              e.preventDefault();
              const s = useCadStore.getState();
              if (prompt.kind === 'fillet') {
                const r = evalExpr(prompt.value, values);
                const err = filletCorner(prompt.refs[0]!, r);
                if (err) s.set({ buildError: err });
              } else if (prompt.kind === 'chamfer') {
                const dVal = evalExpr(prompt.value, values);
                const err = chamferCorner(prompt.refs[0]!, dVal);
                if (err) s.set({ buildError: err });
              } else if (prompt.kind === 'offset') {
                const dVal = evalExpr(prompt.value, values);
                const err = offsetEntities(prompt.refs, dVal, prompt.side);
                if (err) s.set({ buildError: err });
                else s.set({ sketchSel: [] });
              } else if (prompt.kind === 'sktext') {
                const hVal = evalExpr(prompt.size ?? '10', values) || 10;
                void addSketchText(prompt.at, prompt.value, hVal, prompt.fontId).then((err) => { if (err) useCadStore.getState().set({ buildError: err }); });
              } else {
                const err = addDimension(prompt.type!, prompt.refs, prompt.value.trim() || '0');
                if (err) s.set({ buildError: err });
              }
              setPrompt(null);
            }}
          >
            <span className="text-[11px] font-bold text-muted">{prompt.kind === 'fillet' ? 'R' : prompt.kind === 'chamfer' ? 'C' : prompt.kind === 'offset' ? 'Off' : prompt.kind === 'sktext' ? 'Aa' : prompt.type === 'diameter' ? 'Ø' : prompt.type === 'radius' ? 'R' : prompt.type === 'majorRadius' ? 'a' : prompt.type === 'minorRadius' ? 'b' : prompt.type === 'angle' ? '∠' : prompt.type === 'vdistance' ? '↕' : '↔'}</span>
            <input autoFocus data-testid="sketch-prompt" value={prompt.value} onChange={(e) => setPrompt({ ...prompt, value: e.target.value })} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setPrompt(null); }} className={`${prompt.kind === 'sktext' ? 'w-28' : 'w-20'} rounded border border-line bg-surface-2 px-1 font-mono text-[12px] text-ink outline-none`} />
            {prompt.kind === 'sktext' && (
              <>
                <input value={prompt.size ?? '10'} title="Text height (mm)" onChange={(e) => setPrompt({ ...prompt, size: e.target.value })} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setPrompt(null); }} className="w-12 rounded border border-line bg-surface-2 px-1 font-mono text-[12px] text-ink outline-none" />
                <select
                  data-testid="sketch-text-font"
                  title="Font"
                  value={prompt.fontId ?? bundledFonts()[0]?.id ?? 'cairo-bold'}
                  onChange={(e) => setPrompt({ ...prompt, fontId: e.target.value })}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setPrompt(null); }}
                  className="max-w-[130px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[11.5px] text-ink outline-none"
                >
                  {bundledFonts().map((fn) => (
                    <option key={fn.id} value={fn.id}>{fn.label}</option>
                  ))}
                </select>
              </>
            )}
            <button type="submit" className="text-[12px] font-bold text-accent-soft">OK</button>
          </form>
        </Html>
      )}
    </group>
  );
}

export type { SketchFeature };
