// The Draft tab: AutoCAD-style 2D drawing with layers, object snaps, a command line and DXF in / out.
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Button, NumberInput } from '../ui/primitives';
import { Ico } from '../ui/Ico';
import { saveBlob } from '../features/export/writers';
import { kernel } from '../geometry/kernel';
import { useSceneStore } from '../store/useSceneStore';
import { useAppStore } from '../store/useAppStore';
import { createObject } from '../scene/create';
import {
  arcPoint, bbox, closedLoops, dimLine, dimText, dist, eid, filletLines, mirrorEnt, moveEnt, newDraft, offsetEnt, parsePoint, pick, polyArea, readDxf, rotateEnt,
  segments, snapPoint, trimEnt, writeDxf, writeSvg, type DraftDoc, type Ent, type SnapKind, type V,
} from './model';

const KEY = 'mesh-studio:draft';
type Tool = 'select' | 'line' | 'poly' | 'rect' | 'circle' | 'arc' | 'text' | 'dim' | 'hatch' | 'offset' | 'trim' | 'fillet' | 'move' | 'copy' | 'rotate' | 'mirror' | 'measure';
interface S {
  doc: DraftDoc; past: DraftDoc[]; future: DraftDoc[]; tool: Tool; pts: V[]; lineStart: V | null; sel: string[]; msg: string;
  view: { cx: number; cy: number; s: number }; snaps: Set<SnapKind>; ortho: boolean; grid: number; num: number; textValue: string; dimKind: 'aligned' | 'h' | 'v';
}
const load = (): DraftDoc => { try { const d = JSON.parse(localStorage.getItem(KEY) ?? 'null'); if (d?.ents && d.layers) return d; } catch { /* ignore */ } return newDraft(); };
export const useDraft = create<S>()(() => ({ doc: load(), past: [], future: [], tool: 'select', pts: [], lineStart: null, sel: [], msg: 'Pick a tool, or type a command (L, PL, REC, C, A, T, DIM, H, O, TR, F, M, CO, RO, MI, DI).', view: { cx: 0, cy: 0, s: 3 }, snaps: new Set<SnapKind>(['end', 'mid', 'center', 'intersection', 'quadrant', 'grid']), ortho: false, grid: 1, num: 5, textValue: 'Text', dimKind: 'aligned' }));
let saveT = 0;
useDraft.subscribe((s, p) => { if (s.doc === p.doc) return; window.clearTimeout(saveT); saveT = window.setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(useDraft.getState().doc)); } catch { /* full */ } }, 400); });
export function commit(doc: DraftDoc) { useDraft.setState((s) => ({ doc, past: [...s.past, s.doc].slice(-100), future: [] })); }
export const add = (...es: Ent[]) => { const s = useDraft.getState(); commit({ ...s.doc, ents: [...s.doc.ents, ...es] }); };
const replace = (gone: string[], put: Ent[]) => { const s = useDraft.getState(); commit({ ...s.doc, ents: [...s.doc.ents.filter((e) => !gone.includes(e.id)), ...put] }); };
export const undo = () => useDraft.setState((s) => (s.past.length ? { doc: s.past[s.past.length - 1]!, past: s.past.slice(0, -1), future: [s.doc, ...s.future], sel: [] } : s));
export const redo = () => useDraft.setState((s) => (s.future.length ? { doc: s.future[0]!, future: s.future.slice(1), past: [...s.past, s.doc], sel: [] } : s));
const say = (msg: string) => useDraft.setState({ msg });
const PROMPT: Record<Tool, string[]> = {
  select: ['Click to select, Shift+click to add, drag a box. Delete removes.'], line: ['First point', 'Next point (Esc to finish)'], poly: ['First point', 'Next point (C to close, Enter to finish)'], rect: ['First corner', 'Opposite corner'],
  circle: ['Centre', 'A point on the circle (or type the radius)'], arc: ['Start point', 'A point on the arc', 'End point'], text: ['Where the text starts'], dim: ['First point', 'Second point', 'Where the dimension line goes'],
  hatch: ['Click inside a closed outline'], offset: ['Click the line, arc or circle to copy', 'Click the side'], trim: ['Click the piece to cut away'], fillet: ['First line', 'Second line'],
  move: ['Base point', 'Where it goes'], copy: ['Base point', 'Where the copy goes'], rotate: ['Centre of rotation', 'Point giving the angle (or type the angle)'], mirror: ['First point of the mirror line', 'Second point'], measure: ['First point', 'Second point'],
};
export function setTool(tool: Tool) { useDraft.setState({ tool, pts: [], lineStart: null, msg: PROMPT[tool][0]! }); }

/** One click (or typed point) for the active tool. */
export function feed(p: V, raw: V = p) {
  const s = useDraft.getState(), pts = [...s.pts, p], L = s.doc.current, n = s.num;
  const next = () => useDraft.setState({ pts, msg: PROMPT[s.tool][Math.min(pts.length, PROMPT[s.tool].length - 1)]! });
  const done = (msg = PROMPT[s.tool][0]!) => useDraft.setState({ pts: [], lineStart: null, msg });
  switch (s.tool) {
    case 'line':
      if (pts.length === 2) {
        add({ id: eid(), t: 'line', layer: L, a: pts[0]!, b: pts[1]! });
        useDraft.setState({ pts: [pts[1]!], lineStart: s.lineStart ?? pts[0]!, msg: 'Next point (C to close, Esc to finish)' });
      } else {
        useDraft.setState({ pts, lineStart: pts[0]!, msg: PROMPT.line[1]! });
      }
      return;
    case 'poly': next(); return;
    case 'rect': if (pts.length === 2) { const [a, b] = pts as [V, V]; add({ id: eid(), t: 'poly', layer: L, closed: true, pts: [a, [b[0], a[1]], b, [a[0], b[1]]] }); done(); } else next(); return;
    case 'circle': if (pts.length === 2) { add({ id: eid(), t: 'circle', layer: L, c: pts[0]!, r: dist(pts[0]!, pts[1]!) }); done(); } else next(); return;
    case 'arc': if (pts.length === 3) { const a = arc3(pts[0]!, pts[1]!, pts[2]!); if (a) add({ id: eid(), t: 'arc', layer: L, ...a }); else say('The three points lie on a line.'); done(); } else next(); return;
    case 'text': add({ id: eid(), t: 'text', layer: L, p, text: s.textValue || 'Text', h: s.doc.dimSize, rot: 0 }); done(); return;
    case 'dim': {
      if (pts.length === 1) { const hit = pick(s.doc, raw, 3 / s.view.s); if (hit && (hit.t === 'circle' || hit.t === 'arc')) { const ang = Math.atan2(raw[1] - hit.c[1], raw[0] - hit.c[0]); add({ id: eid(), t: 'dim', layer: s.doc.layers.some((l) => l.name === 'Dimensions') ? 'Dimensions' : L, kind: hit.t === 'circle' ? 'diameter' : 'radius', a: hit.c, b: [hit.c[0] + hit.r * Math.cos(ang), hit.c[1] + hit.r * Math.sin(ang)], off: 0 }); done(); return; } }
      if (pts.length === 3) {
        const [a, b, c] = pts as [V, V, V], k = s.dimKind;
        let off: number;
        if (k === 'h') off = c[1] - Math.max(a[1], b[1]); else if (k === 'v') off = c[0] - Math.max(a[0], b[0]); else { const Ld = dist(a, b) || 1; off = ((c[0] - a[0]) * -(b[1] - a[1]) + (c[1] - a[1]) * (b[0] - a[0])) / Ld; }
        add({ id: eid(), t: 'dim', layer: s.doc.layers.some((l) => l.name === 'Dimensions') ? 'Dimensions' : L, kind: k, a, b, off }); done();
      } else next();
      return;
    }
    case 'hatch': {
      const loops = closedLoops(s.doc.ents.filter((e) => e.t !== 'hatch'));
      const inside = (q: V, poly: V[]) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (poly[i]![1] > q[1] !== poly[j]![1] > q[1] && q[0] < ((poly[j]![0] - poly[i]![0]) * (q[1] - poly[i]![1])) / (poly[j]![1] - poly[i]![1]) + poly[i]![0]) c = !c; return c; };
      const hits = loops.filter((l) => inside(p, l)).sort((x, y) => Math.abs(polyArea(x)) - Math.abs(polyArea(y)));
      if (!hits.length) { say('Not inside a closed outline.'); return; }
      // outlines inside the chosen one stay open (holes)
      const outer = hits[0]!, holes = loops.filter((l) => l !== outer && Math.abs(polyArea(l)) < Math.abs(polyArea(outer)) && inside(l[0]!, outer) && !inside(p, l));
      add({ id: eid(), t: 'hatch', layer: L, loop: outer, holes, pattern: 'lines', spacing: 2, angle: 45 }); done(`Hatched ${(Math.abs(polyArea(outer)) - holes.reduce((a, h) => a + Math.abs(polyArea(h)), 0)).toFixed(2)} mm²`); return;
    }
    case 'offset': {
      if (pts.length === 1) { const e = pick(s.doc, raw, 4 / s.view.s); if (!e) { done('Nothing there. Click a line, arc, circle or polyline.'); return; } useDraft.setState({ pts, sel: [e.id], msg: PROMPT.offset[1]! }); return; }
      const e = s.doc.ents.find((x) => x.id === s.sel[0]); if (!e) { done(); return; }
      const o = offsetEnt(e, n, p); if (o) add(o); else say('That cannot be offset.');
      done(); return;
    }
    case 'trim': { const e = pick(s.doc, raw, 4 / s.view.s); if (!e) return; const r = trimEnt(s.doc, e, raw); if (r === null) say('Nothing crosses it there.'); else replace([e.id], r); return; }
    case 'fillet': {
      if (pts.length === 1) { const e = pick(s.doc, raw, 4 / s.view.s); if (!e || e.t !== 'line') { done('Click a line.'); return; } useDraft.setState({ pts, sel: [e.id], msg: PROMPT.fillet[1]! }); return; }
      const a = s.doc.ents.find((x) => x.id === s.sel[0]), b = pick(s.doc, raw, 4 / s.view.s);
      if (!a || a.t !== 'line' || !b || b.t !== 'line' || a.id === b.id) { done('Click two different lines.'); return; }
      const r = filletLines(a, b, n, pts[0]!, raw); if (r) replace([a.id, b.id], r); else say('No room for that radius.');
      done(); useDraft.setState({ sel: [] }); return;
    }
    case 'move': case 'copy': {
      if (!s.sel.length) { say('Select something first.'); return; }
      if (pts.length === 2) { const dx = pts[1]![0] - pts[0]![0], dy = pts[1]![1] - pts[0]![1]; const moved = s.doc.ents.filter((e) => s.sel.includes(e.id)).map((e) => ({ ...moveEnt(e, dx, dy), ...(s.tool === 'copy' ? { id: eid() } : {}) }) as Ent); if (s.tool === 'move') replace(s.sel, moved); else add(...moved); done(); } else next();
      return;
    }
    case 'rotate': { if (!s.sel.length) { say('Select something first.'); return; } if (pts.length === 2) { const a = (Math.atan2(pts[1]![1] - pts[0]![1], pts[1]![0] - pts[0]![0]) * 180) / Math.PI; rotateSel(pts[0]!, a); done(); } else next(); return; }
    case 'mirror': { if (!s.sel.length) { say('Select something first.'); return; } if (pts.length === 2) { add(...s.doc.ents.filter((e) => s.sel.includes(e.id)).map((e) => mirrorEnt(e, pts[0]!, pts[1]!))); done(); } else next(); return; }
    case 'measure': if (pts.length === 2) { const d = dist(pts[0]!, pts[1]!), a = (Math.atan2(pts[1]![1] - pts[0]![1], pts[1]![0] - pts[0]![0]) * 180) / Math.PI; done(`Distance ${d.toFixed(3)} mm, ΔX ${(pts[1]![0] - pts[0]![0]).toFixed(3)}, ΔY ${(pts[1]![1] - pts[0]![1]).toFixed(3)}, angle ${a.toFixed(2)}°`); } else next(); return;
    case 'select': return;
  }
}
export function rotateSel(c: V, a: number) { const s = useDraft.getState(); replace(s.sel, s.doc.ents.filter((e) => s.sel.includes(e.id)).map((e) => rotateEnt(e, c, a))); }
export function finishPoly(close: boolean) { const s = useDraft.getState(); if (s.tool === 'poly' && s.pts.length >= 2) add({ id: eid(), t: 'poly', layer: s.doc.current, pts: s.pts, closed: close && s.pts.length > 2 }); useDraft.setState({ pts: [], msg: PROMPT[s.tool][0]! }); }
/** Circle through three points, as an arc from the first to the last. */
export function arc3(a: V, b: V, c: V): { c: V; r: number; a0: number; a1: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const sq = (p: V) => p[0] * p[0] + p[1] * p[1];
  const ux = (sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d, uy = (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d;
  const ang = (p: V) => (Math.atan2(p[1] - uy, p[0] - ux) * 180) / Math.PI;
  // counter-clockwise from a to c if b lies on that way, else the other way
  const ccw = d > 0;
  return { c: [ux, uy], r: dist([ux, uy], a), a0: ccw ? ang(a) : ang(c), a1: ccw ? ang(c) : ang(a) };
}
const ALIAS: Record<string, Tool> = { L: 'line', LINE: 'line', PL: 'poly', PLINE: 'poly', REC: 'rect', RECTANGLE: 'rect', C: 'circle', CIRCLE: 'circle', A: 'arc', ARC: 'arc', T: 'text', TEXT: 'text', DIM: 'dim', H: 'hatch', HATCH: 'hatch', O: 'offset', OFFSET: 'offset', TR: 'trim', TRIM: 'trim', F: 'fillet', FILLET: 'fillet', M: 'move', MOVE: 'move', CO: 'copy', COPY: 'copy', RO: 'rotate', ROTATE: 'rotate', MI: 'mirror', MIRROR: 'mirror', DI: 'measure', DIST: 'measure', S: 'select' };
/** The command line: a command word, a point, a number (radius, distance, angle) or C (close). */
export function command(line: string) {
  const s = useDraft.getState(), t = line.trim(), up = t.toUpperCase();
  if (!t) { if (s.tool === 'poly') finishPoly(false); else if (s.tool === 'line') useDraft.setState({ pts: [], lineStart: null, msg: PROMPT.line[0]! }); return; }
  // Check C / CLOSE before ALIAS so closing an active polyline or line chain does not switch to Circle.
  if ((up === 'C' || up === 'CLOSE') && s.tool === 'poly' && s.pts.length >= 2) { finishPoly(true); return; }
  if ((up === 'C' || up === 'CLOSE') && s.tool === 'line' && s.pts.length && s.lineStart) {
    const cur = s.pts[s.pts.length - 1]!;
    if (dist(cur, s.lineStart) > 1e-6) add({ id: eid(), t: 'line', layer: s.doc.current, a: cur, b: s.lineStart });
    useDraft.setState({ pts: [], lineStart: null, msg: 'Closed line loop.' });
    return;
  }
  if (ALIAS[up]) { setTool(ALIAS[up]!); return; }
  if (up === 'U' || up === 'UNDO') { undo(); return; }
  if (up === 'Z' || up === 'ZOOM') { zoomAll(); return; }
  const p = parsePoint(t, s.pts[s.pts.length - 1] ?? null);
  if (p) { feed(p); return; }
  const v = Number(t.replace(',', '.'));
  if (Number.isFinite(v)) {
    if (s.tool === 'circle' && s.pts.length === 1) { add({ id: eid(), t: 'circle', layer: s.doc.current, c: s.pts[0]!, r: Math.abs(v) }); useDraft.setState({ pts: [], msg: PROMPT.circle[0]! }); return; }
    if (s.tool === 'rotate' && s.pts.length === 1) { rotateSel(s.pts[0]!, v); useDraft.setState({ pts: [], msg: PROMPT.rotate[0]! }); return; }
    if ((s.tool === 'line' || s.tool === 'poly') && s.pts.length && lastMouse) { const a = s.pts[s.pts.length - 1]!, ang = Math.atan2(lastMouse[1] - a[1], lastMouse[0] - a[0]); feed([a[0] + v * Math.cos(ang), a[1] + v * Math.sin(ang)]); return; }
    useDraft.setState({ num: Math.abs(v), msg: `Distance / radius set to ${Math.abs(v)}` }); return;
  }
  say(`Unknown: ${t}`);
}
let lastMouse: V | null = null;
export function zoomAll() {
  const s = useDraft.getState(), b = bbox(s.doc.ents), el = document.querySelector('[data-testid=draft-canvas]') as HTMLCanvasElement | null;
  if (!b || !el) return;
  const w = el.clientWidth, h = el.clientHeight, k = Math.min(w / Math.max(1, b.hi[0] - b.lo[0]), h / Math.max(1, b.hi[1] - b.lo[1])) * 0.85;
  useDraft.setState({ view: { cx: (b.lo[0] + b.hi[0]) / 2, cy: (b.lo[1] + b.hi[1]) / 2, s: Math.max(0.01, k) } });
}

function Canvas2D() {
  const ref = useRef<HTMLCanvasElement>(null);
  const st = useDraft();
  const [mouse, setMouse] = useState<{ p: V; snap: SnapKind | null } | null>(null);
  const [box, setBox] = useState<[V, V] | null>(null);
  const [, setSizeTick] = useState(0);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; pan: boolean; start: V } | null>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setSizeTick((n) => n + 1));
    ro.observe(cv);
    return () => ro.disconnect();
  }, []);
  const toW = (x: number, y: number): V => { const el = ref.current!; return [st.view.cx + (x - el.clientWidth / 2) / st.view.s, st.view.cy - (y - el.clientHeight / 2) / st.view.s]; };
  const snapped = (w: V): { p: V; snap: SnapKind | null } => {
    const s = useDraft.getState();
    let r = snapPoint(s.doc, w, 8 / s.view.s, s.snaps.has('grid') ? s.grid : 0, s.snaps);
    const last = s.pts[s.pts.length - 1];
    if (s.ortho && last && r.kind !== 'end' && r.kind !== 'center' && r.kind !== 'intersection') { const dx = r.p[0] - last[0], dy = r.p[1] - last[1]; r = { p: Math.abs(dx) > Math.abs(dy) ? [r.p[0], last[1]] : [last[0], r.p[1]], kind: r.kind }; }
    return { p: r.p, snap: r.kind };
  };
  useEffect(() => {
    const cv = ref.current; if (!cv) return;
    const W = cv.clientWidth, H = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#16111c'; g.fillRect(0, 0, W, H);
    const v = st.view, X = (x: number) => W / 2 + (x - v.cx) * v.s, Y = (y: number) => H / 2 - (y - v.cy) * v.s;
    // grid every 1, 10, 100 mm, whichever is at least 12 px apart
    let gs = 1; while (gs * v.s < 12) gs *= 10;
    g.lineWidth = 1;
    for (const [step, c] of [[gs, '#211a29'], [gs * 10, '#2d2438']] as const) { g.strokeStyle = c; g.beginPath(); const x0 = Math.floor((v.cx - W / 2 / v.s) / step) * step, y0 = Math.floor((v.cy - H / 2 / v.s) / step) * step; for (let x = x0; x < v.cx + W / 2 / v.s; x += step) { g.moveTo(X(x), 0); g.lineTo(X(x), H); } for (let y = y0; y < v.cy + H / 2 / v.s; y += step) { g.moveTo(0, Y(y)); g.lineTo(W, Y(y)); } g.stroke(); }
    g.strokeStyle = '#5a3a44'; g.beginPath(); g.moveTo(X(0), 0); g.lineTo(X(0), H); g.moveTo(0, Y(0)); g.lineTo(W, Y(0)); g.stroke();
    const draw = (e: Ent, color: string, width = 1.3) => {
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width;
      const L = st.doc.layers.find((l) => l.name === e.layer);
      g.setLineDash(L?.lineType === 'dashed' ? [8, 4] : L?.lineType === 'center' ? [14, 4, 2, 4] : []);
      if (e.t === 'text') { g.save(); g.translate(X(e.p[0]), Y(e.p[1])); g.rotate((-e.rot * Math.PI) / 180); g.font = `${Math.max(4, e.h * v.s)}px sans-serif`; g.fillText(e.text, 0, 0); g.restore(); return; }
      if (e.t === 'dim') {
        const [p, q] = dimLine(e); g.setLineDash([]); g.lineWidth = 1; g.beginPath();
        if (e.kind !== 'radius' && e.kind !== 'diameter') { g.moveTo(X(e.a[0]), Y(e.a[1])); g.lineTo(X(p[0]), Y(p[1])); g.moveTo(X(e.b[0]), Y(e.b[1])); g.lineTo(X(q[0]), Y(q[1])); }
        g.moveTo(X(p[0]), Y(p[1])); g.lineTo(X(q[0]), Y(q[1])); g.stroke();
        for (const [a, b] of [[p, q], [q, p]] as const) { if (e.kind === 'radius' && a === p) continue; const ang = Math.atan2(-(b[1] - a[1]), b[0] - a[0]), sz = Math.max(4, st.doc.dimSize * 0.8 * v.s); g.beginPath(); g.moveTo(X(a[0]), Y(a[1])); g.lineTo(X(a[0]) + sz * Math.cos(ang + 0.25), Y(a[1]) + sz * Math.sin(ang + 0.25)); g.lineTo(X(a[0]) + sz * Math.cos(ang - 0.25), Y(a[1]) + sz * Math.sin(ang - 0.25)); g.fill(); }
        g.font = `${Math.max(9, st.doc.dimSize * v.s)}px sans-serif`; g.textAlign = 'center'; g.fillText(dimText(e), X((p[0] + q[0]) / 2), Y((p[1] + q[1]) / 2) - 4); g.textAlign = 'start';
        return;
      }
      if (e.t === 'hatch') {
        g.save(); g.beginPath(); for (const l of [e.loop, ...(e.holes ?? [])]) { l.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); g.closePath(); } g.clip('evenodd'); g.setLineDash([]); g.lineWidth = 0.7;
        if (e.pattern === 'solid') { g.globalAlpha = 0.35; g.fill(); } else { const d = Math.max(3, e.spacing * v.s); g.beginPath(); for (let t = -W - H; t < W + H; t += d) { g.moveTo(t, 0); g.lineTo(t + H, H); } g.stroke(); }
        g.restore(); return;
      }
      g.beginPath(); segments(e, 2).forEach(([a, b], i) => { if (!i) g.moveTo(X(a[0]), Y(a[1])); g.lineTo(X(b[0]), Y(b[1])); }); g.stroke();
    };
    for (const e of st.doc.ents) { const L = st.doc.layers.find((l) => l.name === e.layer); if (L && !L.visible) continue; draw(e, st.sel.includes(e.id) ? '#ff9a2e' : L?.color ?? '#e8e4f0', st.sel.includes(e.id) ? 2 : 1.3); }
    g.setLineDash([]);
    // what the tool would draw now
    const m = mouse?.p, P = st.pts;
    if (m && P.length) {
      const L = st.doc.current, prev: Ent[] = [];
      if (st.tool === 'line' || st.tool === 'poly') { P.slice(1).forEach((p, i) => prev.push({ id: 'p', t: 'line', layer: L, a: P[i]!, b: p })); prev.push({ id: 'p', t: 'line', layer: L, a: P[P.length - 1]!, b: m }); }
      if (st.tool === 'rect') prev.push({ id: 'p', t: 'poly', layer: L, closed: true, pts: [P[0]!, [m[0], P[0]![1]], m, [P[0]![0], m[1]]] });
      if (st.tool === 'circle') prev.push({ id: 'p', t: 'circle', layer: L, c: P[0]!, r: dist(P[0]!, m) });
      if (st.tool === 'arc' && P.length === 2) { const a = arc3(P[0]!, P[1]!, m); if (a) prev.push({ id: 'p', t: 'arc', layer: L, ...a }); }
      if (st.tool === 'dim' && P.length === 2) prev.push({ id: 'p', t: 'dim', layer: L, kind: st.dimKind, a: P[0]!, b: P[1]!, off: st.dimKind === 'h' ? m[1] - Math.max(P[0]![1], P[1]![1]) : st.dimKind === 'v' ? m[0] - Math.max(P[0]![0], P[1]![0]) : ((m[0] - P[0]![0]) * -(P[1]![1] - P[0]![1]) + (m[1] - P[0]![1]) * (P[1]![0] - P[0]![0])) / (dist(P[0]!, P[1]!) || 1) });
      if ((st.tool === 'move' || st.tool === 'copy' || st.tool === 'measure' || st.tool === 'mirror' || st.tool === 'rotate') && P.length === 1) prev.push({ id: 'p', t: 'line', layer: L, a: P[0]!, b: m });
      if ((st.tool === 'move' || st.tool === 'copy') && P.length === 1) for (const e of st.doc.ents.filter((x) => st.sel.includes(x.id))) prev.push(moveEnt(e, m[0] - P[0]![0], m[1] - P[0]![1]));
      g.globalAlpha = 0.8; prev.forEach((e) => draw(e, '#4dd1ff', 1)); g.globalAlpha = 1;
    }
    if (m) {
      const x = X(m[0]), y = Y(m[1]);
      g.strokeStyle = '#ffffff55'; g.lineWidth = 1; g.beginPath(); g.moveTo(x - 14, y); g.lineTo(x + 14, y); g.moveTo(x, y - 14); g.lineTo(x, y + 14); g.stroke();
      if (mouse?.snap && mouse.snap !== 'grid') { g.strokeStyle = '#7CFC00'; g.lineWidth = 1.5; g.strokeRect(x - 5, y - 5, 10, 10); g.fillStyle = '#7CFC00'; g.font = '10px sans-serif'; g.fillText(mouse.snap, x + 8, y - 8); }
    }
    if (box) { g.strokeStyle = '#ffffffaa'; g.setLineDash([4, 3]); g.strokeRect(X(box[0][0]), Y(box[0][1]), (box[1][0] - box[0][0]) * v.s, -(box[1][1] - box[0][1]) * v.s); g.setLineDash([]); }
  });
  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, w = toW(x, y);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (e.button === 1 || e.button === 2) { drag.current = { x, y, cx: st.view.cx, cy: st.view.cy, pan: true, start: w }; return; }
    if (st.tool === 'select') { drag.current = { x, y, cx: 0, cy: 0, pan: false, start: w }; return; }
    feed(snapped(w).p, w);
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, w = toW(x, y);
    lastMouse = w;
    const d = drag.current;
    if (d?.pan) { useDraft.setState({ view: { ...st.view, cx: d.cx - (x - d.x) / st.view.s, cy: d.cy + (y - d.y) / st.view.s } }); return; }
    if (d && !d.pan && Math.hypot(x - d.x, y - d.y) > 4) setBox([[Math.min(d.start[0], w[0]), Math.min(d.start[1], w[1])], [Math.max(d.start[0], w[0]), Math.max(d.start[1], w[1])]]);
    setMouse(snapped(w));
  };
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current; drag.current = null;
    if (!d || d.pan) return;
    if (box) {
      const inside = st.doc.ents.filter((en) => {
        const L = st.doc.layers.find((l) => l.name === en.layer);
        if (L && (!L.visible || L.locked)) return false;
        const b = bbox([en]);
        return b && b.lo[0] >= box[0][0] && b.hi[0] <= box[1][0] && b.lo[1] >= box[0][1] && b.hi[1] <= box[1][1];
      }).map((en) => en.id);
      useDraft.setState({ sel: e.shiftKey ? [...new Set([...st.sel, ...inside])] : inside }); setBox(null); return;
    }
    const hit = pick(st.doc, d.start, 5 / st.view.s);
    useDraft.setState({ sel: hit ? (e.shiftKey ? (st.sel.includes(hit.id) ? st.sel.filter((x) => x !== hit.id) : [...st.sel, hit.id]) : [hit.id]) : e.shiftKey ? st.sel : [] });
  };
  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, w = toW(x, y), k = Math.exp(-e.deltaY * 0.0015), s2 = Math.max(0.005, Math.min(5000, st.view.s * k));
    useDraft.setState({ view: { s: s2, cx: w[0] - (x - r.width / 2) / s2, cy: w[1] + (y - r.height / 2) / s2 } });
  };
  return (
    <div className="relative min-h-0 flex-1">
      <canvas ref={ref} data-testid="draft-canvas" className="absolute inset-0 h-full w-full cursor-none" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onWheel={onWheel} onContextMenu={(e) => e.preventDefault()} onPointerLeave={() => setMouse(null)} />
      {mouse && <div className="pointer-events-none absolute bottom-2 right-3 rounded bg-surface/80 px-2 py-0.5 font-mono text-[11.5px]" data-testid="draft-coords">X {mouse.p[0].toFixed(3)}  Y {mouse.p[1].toFixed(3)}</div>}
    </div>
  );
}

const TOOLS: Array<[Tool, string, string]> = [['select', 'Select', 'S'], ['line', 'Line', 'L'], ['poly', 'Polyline', 'PL'], ['rect', 'Rectangle', 'REC'], ['circle', 'Circle', 'C'], ['arc', 'Arc (3 points)', 'A'], ['text', 'Text', 'T'], ['dim', 'Dimension', 'DIM'], ['hatch', 'Hatch', 'H'], ['offset', 'Offset', 'O'], ['trim', 'Trim', 'TR'], ['fillet', 'Fillet', 'F'], ['move', 'Move', 'M'], ['copy', 'Copy', 'CO'], ['rotate', 'Rotate', 'RO'], ['mirror', 'Mirror', 'MI'], ['measure', 'Measure', 'DI']];

export default function DraftWorkspace() {
  const st = useDraft();
  const [cmd, setCmd] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (useAppStore.getState().workspace !== 'draft') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.key === 'Escape') { if (useDraft.getState().tool === 'poly') finishPoly(false); useDraft.setState({ pts: [], sel: [], tool: 'select', msg: PROMPT.select[0]! }); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && useDraft.getState().sel.length) { const s = useDraft.getState(); replace(s.sel, []); useDraft.setState({ sel: [] }); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
      else if (e.key === 'F8') { e.preventDefault(); useDraft.setState((s) => ({ ortho: !s.ortho })); }
      else if (e.key === 'Enter') { if (useDraft.getState().tool === 'poly') finishPoly(false); }
      else if (/^[a-z0-9@.,<-]$/i.test(e.key) && !e.ctrlKey && !e.metaKey) (document.querySelector('[data-testid=draft-cmd]') as HTMLInputElement | null)?.focus();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const doc = st.doc;
  const setLayer = (name: string, p: Partial<DraftDoc['layers'][number]>) => commit({ ...doc, layers: doc.layers.map((l) => (l.name === name ? { ...l, ...p } : l)) });
  const area = (() => { const e = doc.ents.filter((x) => st.sel.includes(x.id)); const loops = closedLoops(e); return loops.length ? loops.reduce((a, l) => a + Math.abs(polyArea(l)), 0) : null; })();
  return (
    <div className="flex min-h-0 flex-1" data-testid="draft-workspace">
      <aside className="flex w-[54px] shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-line bg-surface py-1">
        {TOOLS.map(([t, l, k]) => <button key={t} type="button" title={`${l} (${k})`} data-testid={`draft-tool-${t}`} aria-pressed={st.tool === t} onClick={() => setTool(t)} className={`flex h-9 w-[46px] items-center justify-center rounded-md text-[10px] font-bold ${st.tool === t ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3'}`}>{k}</button>)}
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-1.5 text-[12px]">
          <label className="cursor-pointer rounded-md border border-line bg-surface-2 px-2 py-1 font-bold">Open DXF…<input type="file" accept=".dxf,.dwg" className="sr-only" data-testid="draft-open" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; setErr(''); try { if (/\.dwg$/i.test(f.name)) throw new Error('DWG is AutoCAD\'s closed format. Save it as DXF in the program that made it, or convert it with the free ODA File Converter, then open the DXF.'); const d = readDxf(await f.text()); commit(d); useDraft.setState({ sel: [] }); setTimeout(zoomAll, 30); say(`${f.name}: ${d.ents.length} items on ${d.layers.length} layers`); } catch (x) { setErr(x instanceof Error ? x.message : String(x)); } }} /></label>
          <Button className="!min-h-7" data-testid="draft-save-dxf" onClick={() => saveBlob('drawing.dxf', writeDxf(doc), 'application/dxf')}>Save DXF</Button>
          <Button className="!min-h-7" onClick={() => saveBlob('drawing.svg', writeSvg(doc), 'image/svg+xml')}>Save SVG</Button>
          <Button className="!min-h-7" data-testid="draft-extrude" title="Closed outlines become a solid in the Model tab" onClick={async () => { setErr(''); try { const loops = closedLoops(doc.ents.filter((e) => !st.sel.length || st.sel.includes(e.id))); if (!loops.length) throw new Error('No closed outlines. Close the polylines or join the lines end to end.'); const r = await kernel<{ mesh: { positions: Float32Array; faceColors: Uint16Array } }>('extrude2d', { regions: [{ contours: loops, fillRule: 'EvenOdd' }], depth: st.num, scale: 1, flipY: false, color: 0, minArea: 0 }); useSceneStore.getState().addObjects('Extrude drawing', [createObject('Drawing', r.mesh.positions, r.mesh.faceColors, { kind: 'tool', fileName: 'drawing.dxf' }, 'beside')]); say(`Made a ${st.num} mm thick solid in the Model tab.`); } catch (x) { setErr(x instanceof Error ? x.message : String(x)); } }}>Make 3D ({st.num} mm)</Button>
          <Button className="!min-h-7" onClick={zoomAll}>Zoom all</Button>
          <Button className="!min-h-7" onClick={undo} disabled={!st.past.length}><Ico name="undo" size={14} /></Button>
          <Button className="!min-h-7" onClick={redo} disabled={!st.future.length}><Ico name="redo" size={14} /></Button>
          <span className="text-muted">Distance / radius</span><span className="w-[60px]"><NumberInput compact value={st.num} min={0.001} max={1e6} label="Distance" onCommit={(num) => useDraft.setState({ num })} /></span>
          {st.tool === 'text' && <input aria-label="Text" className="w-[140px] rounded border border-line bg-surface-2 px-1" value={st.textValue} onChange={(e) => useDraft.setState({ textValue: e.target.value })} />}
          {st.tool === 'dim' && <select aria-label="Dimension type" className="rounded border border-line bg-surface-2 px-1" value={st.dimKind} onChange={(e) => useDraft.setState({ dimKind: e.target.value as 'h' })}><option value="aligned">Aligned</option><option value="h">Horizontal</option><option value="v">Vertical</option></select>}
          <label className="flex items-center gap-1"><input type="checkbox" checked={st.ortho} onChange={(e) => useDraft.setState({ ortho: e.target.checked })} />Ortho (F8)</label>
          {(['end', 'mid', 'center', 'intersection', 'quadrant', 'nearest', 'grid'] as SnapKind[]).map((k) => <label key={k} className="flex items-center gap-0.5"><input type="checkbox" checked={st.snaps.has(k)} onChange={(e) => { const n = new Set(st.snaps); if (e.target.checked) n.add(k); else n.delete(k); useDraft.setState({ snaps: n }); }} />{k}</label>)}
        </div>
        <Canvas2D />
        <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-3 py-1.5 text-[12px]">
          <span className="min-w-0 flex-1 truncate text-muted" data-testid="draft-msg">{err ? <span className="text-err">{err}</span> : st.msg}</span>
          <input data-testid="draft-cmd" className="w-[260px] rounded-md border border-line bg-surface-2 px-2 py-1 font-mono" placeholder="Command or point: L, 10,20, @50<30" value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { command(cmd); setCmd(''); } if (e.key === 'Escape') { setCmd(''); (e.target as HTMLInputElement).blur(); } }} />
        </div>
      </main>
      <aside className="flex w-[240px] shrink-0 flex-col gap-1 overflow-y-auto border-l border-line bg-surface px-3 py-2 text-[12px]" data-testid="draft-side">
        <b className="text-[11px] uppercase tracking-wide text-muted">Layers</b>
        {doc.layers.map((l) => (
          <div key={l.name} className={`flex items-center gap-1 rounded px-1 ${doc.current === l.name ? 'bg-surface-3' : ''}`} data-testid="draft-layer">
            <button type="button" aria-label={`${l.visible ? 'Hide' : 'Show'} ${l.name}`} onClick={() => setLayer(l.name, { visible: !l.visible })}><Ico name={l.visible ? 'eye' : 'eyeoff'} size={13} /></button>
            <button type="button" aria-label={`${l.locked ? 'Unlock' : 'Lock'} ${l.name}`} className={l.locked ? 'text-warn' : 'text-faint'} onClick={() => setLayer(l.name, { locked: !l.locked })}>{l.locked ? '🔒' : '🔓'}</button>
            <input type="color" aria-label={`Colour of ${l.name}`} value={l.color} onChange={(e) => setLayer(l.name, { color: e.target.value })} className="h-4 w-5 border-0 bg-transparent p-0" />
            <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => commit({ ...doc, current: l.name })}>{l.name}</button>
            <select aria-label="Line type" className="w-[54px] rounded border border-line bg-surface-2 text-[10.5px]" value={l.lineType} onChange={(e) => setLayer(l.name, { lineType: e.target.value as 'dashed' })}><option value="continuous">——</option><option value="dashed">- - -</option><option value="center">— · —</option></select>
          </div>
        ))}
        <Button className="!min-h-7 text-xs" onClick={() => { let n = 'Layer 1'; for (let i = 2; doc.layers.some((l) => l.name === n); i++) n = `Layer ${i}`; commit({ ...doc, layers: [...doc.layers, { name: n, color: '#8dde8d', visible: true, locked: false, lineType: 'continuous' }], current: n }); }}>+ Layer</Button>
        {st.sel.length > 0 && <>
          <b className="mt-2 text-[11px] uppercase tracking-wide text-muted">Selected ({st.sel.length})</b>
          <select aria-label="Move to layer" className="rounded border border-line bg-surface-2 px-1" value="" onChange={(e) => commit({ ...doc, ents: doc.ents.map((x) => (st.sel.includes(x.id) ? { ...x, layer: e.target.value } : x)) })}><option value="">Put on layer…</option>{doc.layers.map((l) => <option key={l.name} value={l.name}>{l.name}</option>)}</select>
          {area !== null && <span data-testid="draft-area">Closed area {area.toFixed(3)} mm²</span>}
          {(() => { const e = doc.ents.find((x) => x.id === st.sel[0]); if (!e || st.sel.length !== 1) return null; return <span className="font-mono text-[11px] text-faint">{e.t === 'line' ? `Length ${dist(e.a, e.b).toFixed(3)}` : e.t === 'circle' ? `Ø${(2 * e.r).toFixed(3)}` : e.t === 'arc' ? `R${e.r.toFixed(3)}, ${arcPoint(e.c, e.r, e.a0).map((v) => v.toFixed(2))} → ${arcPoint(e.c, e.r, e.a1).map((v) => v.toFixed(2))}` : e.t}</span>; })()}
          <Button className="!min-h-7 text-xs" onClick={() => { replace(st.sel, []); useDraft.setState({ sel: [] }); }}>Delete</Button>
        </>}
        <p className="m-0 mt-2 text-[11px] text-faint">Wheel zooms, right or middle drag pans. Type coordinates: 10,20 · @15,0 (from the last point) · @40&lt;30 (length and angle).</p>
        <Button className="!min-h-7 text-xs" onClick={() => { if (confirm('Start a new, empty drawing?')) { commit(newDraft()); useDraft.setState({ sel: [] }); } }}>New drawing</Button>
      </aside>
    </div>
  );
}
