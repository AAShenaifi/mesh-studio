import { useEffect, useMemo, useRef, useState } from 'react';
import { Vector3 } from 'three';
import { Button } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { massOf, materialById } from '../../materials';
import { saveBlob, safeName } from '../../features/export/writers';
import { useCadStore } from '../cadStore';
import { extentAlong, projectView, viewBasis, type ViewResult } from './project';
import { cardFor, usePdm } from '../../collab/pdmStore';
import { dimText, fromPaper, layoutSheet, scaleLabel, textWidth, toPaper, type Meta } from './layout';
import { resolveVariables } from '../expr';
import { ensureAsmBuilt, useAsm } from '../assembly/store';
import { assemblyWorld, type WorldInstance } from '../assembly/world';
import type { BodyMesh } from '../types';
import { assemblyBalloons, autoDimensions, type BomRow } from './extras';
import { dimLabel, dimTypes, measure, solveSketch } from './dsketch';
import { DASH, paperToDxf, papersToPdf, paperToSvg } from './export';
import { addSheet, deleteSheet, duplicateSheet, getActiveSheetIndex, getDrawingSheets, patchDrawing, renameSheet, selectSheet, useDrawing, type DimTool } from './store';
import {
  GDT_SYMS,
  MAIN_VIEWS,
  SHEETS,
  type BreakView,
  type DSketch,
  type Dim,
  type DimFrame,
  type DrawingDoc,
  type GdtMod,
  type GdtSym,
  type MainView,
  type Note,
  type Paper,
  type Placed,
  type RevisionRow,
  type Section,
  type SheetOrientation,
  type SheetSize,
  type SketchDim,
  type SurfaceMachining,
  type TolMode,
  type ViewKey,
  type WeldSide,
  type WeldType,
} from './types';

const SCALES = [0, 10, 5, 4, 2, 1, 0.5, 0.25, 0.2, 0.1, 0.05, 0.02];
const SECTION_AXIS = { front: new Vector3(0, 1, 0), top: new Vector3(0, 0, 1), right: new Vector3(1, 0, 0) } as const;
/** Section clip value along the source view direction for a plane at world coordinate `at`. */
const clipOf = (s: Section) => (s.source === 'front' ? -s.at : s.at);

/** Bodies the drawing shows: the part studio, or the solved assembly (world space, per instance). */
function useDrawingBodies(): { bodies: BodyMesh[]; world: WorldInstance[] | null } {
  const build = useCadStore((s) => s.build);
  const source = useDrawing((s) => s.doc.source ?? 'part');
  const exploded = useDrawing((s) => !!s.doc.exploded);
  const explodeProgress = useDrawing((s) => s.doc.explodeProgress ?? 1);
  const asm = useAsm((s) => s.asm);
  const builds = useAsm((s) => s.builds);
  useEffect(() => { if (source === 'assembly') ensureAsmBuilt(); }, [source]);
  return useMemo(() => {
    if (source !== 'assembly') return { bodies: build?.bodies ?? [], world: null };
    const steps = asm.explodeSteps?.length ?? 0;
    const world = assemblyWorld(asm, builds, { stepProgress: exploded ? explodeProgress * (steps || 1) : 0 });
    return { bodies: world.flatMap((w) => w.bodies), world };
  }, [source, build, asm, builds, exploded, explodeProgress]);
}

/** Projected views of the current part (main views + sections). */
function useViews(bodies: BodyMesh[]) {
  const want = useDrawing((s) => s.doc.views);
  const sections = useDrawing((s) => s.doc.sections);
  const [views, setViews] = useState<Partial<Record<ViewKey, ViewResult>>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!bodies.length) { setViews({}); return; }
    setBusy(true);
    const t = window.setTimeout(() => {
      const out: Partial<Record<ViewKey, ViewResult>> = {};
      for (const k of MAIN_VIEWS) if (want[k]) out[k] = projectView(bodies, k);
      // cutting lines need the reference view even when it is switched off
      for (const s of sections) {
        out[`sec:${s.id}`] = projectView(bodies, s.source, { clip: clipOf(s) });
        const ref = s.source === 'front' ? 'top' : 'front';
        if (!out[ref]) out[ref] = projectView(bodies, ref);
      }
      setViews(out);
      setBusy(false);
    }, 20);
    return () => window.clearTimeout(t);
  }, [bodies, want, sections]);
  return { views, busy };
}

/** BOM rows of the assembly (item numbers in order of first appearance). */
function bomOf(world: WorldInstance[]): BomRow[] {
  const asm = useAsm.getState().asm;
  const rows: BomRow[] = [];
  for (const w of world) {
    let r = rows.find((x) => x.partId === w.partId);
    const part = asm.parts.find((p) => p.id === w.partId);
    if (!r) {
      const mat = materialById(part?.doc.material ?? '');
      const vol = w.bodies.reduce((a, b) => a + b.volume, 0);
      const card = part ? cardFor(part.doc.id) : null;
      r = { item: rows.length + 1, partId: w.partId, name: `${card?.partNumber ? `${card.partNumber} ` : ''}${part?.name ?? 'Part'}`, qty: 0, material: card?.props.material || (mat?.name ?? part?.doc.material ?? ''), mass: `${massOf(vol, mat).toFixed(1)} g` };
      rows.push(r);
    }
    r.qty++;
  }
  return rows;
}

function buildSheetMeta(
  part: { id: string; name: string; material: string },
  bodies: BodyMesh[],
  bom: BomRow[] | null,
  vars: Record<string, number>,
  balloons: Meta['balloons'],
  sheetIndex: number,
  sheetCount: number,
): Meta {
  const mat = materialById(part.material);
  const vol = bodies.reduce((a, b) => a + b.volume, 0);
  const meta: Meta = bom
    ? { name: 'Assembly', material: 'See BOM', mass: `${bom.reduce((a, r) => a + r.qty * parseFloat(r.mass), 0).toFixed(1)} g`, date: new Date().toISOString().slice(0, 10), vars, bom: bom.map(({ partId: _p, ...r }) => r), balloons, sheetIndex, sheetCount }
    : { name: part.name, material: mat?.name ?? part.material, mass: `${massOf(vol, mat).toFixed(1)} g`, date: new Date().toISOString().slice(0, 10), vars, sheetIndex, sheetCount };
  // the part's release card (part number, revision, description, material) feeds the title block
  const card = bom ? null : cardFor(part.id);
  if (card) Object.assign(meta, { partNo: card.partNumber, ...(card.revision ? { revision: card.revision } : {}), ...(card.props.description ? { description: card.props.description } : {}), ...(card.props.material ? { material: card.props.material } : {}) });
  return meta;
}

function usePaper(views: Partial<Record<ViewKey, ViewResult>>, live: Record<ViewKey, [number, number]> | undefined, src: { bodies: BodyMesh[]; world: WorldInstance[] | null }, bom: BomRow[] | null): Paper {
  const doc = useDrawing((s) => s.doc);
  const part = useCadStore((s) => s.doc);
  const pdm = usePdm((s) => s.items);
  const vars = useMemo(() => resolveVariables(part.variables ?? []).values, [part.variables]);
  const balloonView = doc.balloonView ?? 'iso';
  const balloons = useMemo(() => (src.world && bom && doc.balloons ? assemblyBalloons(src.world, bom, balloonView) : undefined), [src.world, bom, doc.balloons, balloonView]);
  return useMemo(() => {
    // switched-off main views stay out of the sheet (they may be computed for cutting lines)
    const shown: Partial<Record<ViewKey, ViewResult>> = { ...views };
    for (const k of MAIN_VIEWS) if (!doc.views[k] && !doc.sections.length) delete shown[k];
    const sheets = getDrawingSheets(doc);
    const meta = buildSheetMeta(part, src.bodies, bom, vars, balloons, getActiveSheetIndex(doc), sheets.length);
    return layoutSheet(doc, shown, meta, live);
  }, [doc, views, part.name, part.material, part.id, src.bodies, live, vars, bom, balloons, pdm]);
}

function nearestSnap(p: Paper, x: number, y: number, limit = 4) {
  let best: { view: ViewKey; pt: [number, number]; d: number; p3: [number, number, number] | null } | null = null;
  for (const pv of p.placed) {
    pv.snaps.forEach((s, i) => {
      const [px, py] = toPaper(pv, s);
      const d = Math.hypot(px - x, py - y);
      if (d < limit && (!best || d < best.d)) best = { view: pv.key, pt: s, d, p3: pv.snaps3?.[i] ?? null };
    });
  }
  return best as { view: ViewKey; pt: [number, number]; d: number; p3: [number, number, number] | null } | null;
}
/** Where a sketch click lands: view mm inside a view, sheet mm (y up) outside. Snaps to view corners. */
function sketchPoint(p: Paper, x: number, y: number, view?: ViewKey | null): { view: ViewKey | null; q: [number, number] } {
  const pv = view !== undefined ? (view ? p.placed.find((q) => q.key === view) : undefined) : viewAt(p, x, y);
  if (pv && pv.kind !== 'det') {
    const sn = nearestSnap(p, x, y, 2.5);
    if (sn && sn.view === pv.key) return { view: pv.key, q: sn.pt };
    return { view: pv.key, q: fromPaper(pv, [x, y]) };
  }
  return { view: null, q: [x, p.h - y] };
}
function nearestCircle(p: Paper, x: number, y: number) {
  let best: { view: ViewKey; c: Placed['circles'][number]; d: number; pv: Placed } | null = null;
  for (const pv of p.placed) for (const c of pv.circles) {
    const [cx, cy] = toPaper(pv, [c.x, c.y]);
    const d = Math.min(Math.abs(Math.hypot(cx - x, cy - y) - c.r * pv.s), Math.hypot(cx - x, cy - y));
    if (d < 3 && (!best || d < best.d)) best = { view: pv.key, c, d, pv };
  }
  return best;
}
const viewAt = (p: Paper, x: number, y: number) => p.placed.find((pv) => Math.abs(x - pv.cx) <= pv.hw + 2 && Math.abs(y - pv.cy) <= pv.hh + 2);
const segDist = (x: number, y: number, l: { x1: number; y1: number; x2: number; y2: number }) => {
  const dx = l.x2 - l.x1, dy = l.y2 - l.y1, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((x - l.x1) * dx + (y - l.y1) * dy) / l2)) : 0;
  return Math.hypot(l.x1 + dx * t - x, l.y1 + dy * t - y);
};
/** Owner (dim / note / detail / cut) under the cursor. */
function ownerAt(p: Paper, x: number, y: number): string | null {
  let best: { o: string; d: number } | null = null;
  for (const t of p.texts) {
    if (!t.owner) continue;
    const w = textWidth(t.text, t.size), x0 = t.anchor === 'middle' ? t.x - w / 2 : t.anchor === 'end' ? t.x - w : t.x;
    if (x >= x0 - 1 && x <= x0 + w + 1 && y >= t.y - t.size - 1 && y <= t.y + 1) return t.owner;
  }
  for (const l of p.lines) {
    if (!l.owner || !/^(dim|note|detsrc|cut|sk|brk|balloon):/.test(l.owner)) continue;
    const d = segDist(x, y, l);
    if (d < 1.4 && (!best || d < best.d)) best = { o: l.owner, d };
  }
  for (const c of p.cuts) { const d = segDist(x, y, c); if (d < 1.6 && (!best || d < best.d)) best = { o: `cut:${c.id}`, d }; }
  return best?.o ?? null;
}

const nextLabel = (doc: DrawingDoc) => {
  const used = new Set([...doc.sections.map((s) => s.label), ...doc.details.map((d) => d.label)]);
  for (const ch of 'ABCDEFGHJKLMNPRSTUVWXYZ') if (!used.has(ch)) return ch;
  return 'Z';
};
const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

function Sheet({ paper, setLive }: { paper: Paper; setLive: (l: Record<ViewKey, [number, number]> | undefined) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const tool = useDrawing((s) => s.tool);
  const pending = useDrawing((s) => s.pending);
  const pickingLeaderFor = useDrawing((s) => s.pickingLeaderFor);
  const selected = useDrawing((s) => s.selected);
  const zoom = useDrawing((s) => s.zoom);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ key: string; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const toP = (e: { clientX: number; clientY: number }) => {
    const el = svg.current!;
    const pt = el.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const m = el.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const q = pt.matrixTransform(m.inverse());
    return { x: q.x, y: q.y };
  };
  const st = () => useDrawing.getState();

  const onDown = (e: React.MouseEvent) => {
    if (tool !== 'none' || pickingLeaderFor || e.button !== 0) return;
    const { x, y } = toP(e);
    const o = ownerAt(paper, x, y);
    if (o?.startsWith('note:')) {
      const n = st().doc.notes.find((q) => `note:${q.id}` === o);
      if (n) { drag.current = { key: o, sx: x, sy: y, ox: n.x, oy: n.y, moved: false }; useDrawing.setState({ selected: o }); }
      return;
    }
    if (o?.startsWith('balloon:')) {
      const item = Number(o.slice('balloon:'.length));
      const off = st().doc.balloonOffsets?.[item] ?? [0, 0];
      drag.current = { key: o, sx: x, sy: y, ox: off[0], oy: off[1], moved: false };
      useDrawing.setState({ selected: o });
      return;
    }
    if (o) return;
    const pv = viewAt(paper, x, y);
    if (pv) drag.current = { key: pv.key, sx: x, sy: y, ox: pv.cx, oy: pv.cy, moved: false };
  };
  const onMove = (e: React.MouseEvent) => {
    const { x, y } = toP(e);
    const d = drag.current;
    if (d) {
      const nx = d.ox + x - d.sx, ny = d.oy + y - d.sy;
      if (Math.hypot(x - d.sx, y - d.sy) > 0.8) d.moved = true;
      if (d.moved) setLive({ [d.key]: [nx, ny] });
      return;
    }
    if (pickingLeaderFor) {
      const sn = nearestSnap(paper, x, y, 3);
      setHover(sn ? (() => { const pv = paper.placed.find((q) => q.key === sn.view)!; const [px, py] = toPaper(pv, sn.pt); return { x: px, y: py }; })() : null);
      return;
    }
    if (tool === 'none') { setHover(null); return; }
    if (tool === 'dia' || tool === 'rad' || tool === 'holeCallout') {
      const c = nearestCircle(paper, x, y);
      setHover(c ? (() => { const [cx, cy] = toPaper(c.pv, [c.c.x, c.c.y]); return { x: cx, y: cy }; })() : null);
      return;
    }
    if (tool === 'note' || tool === 'gdt' || tool === 'datum' || tool === 'roughness' || tool === 'weld' || tool === 'detail') { setHover(null); return; }
    const s = nearestSnap(paper, x, y);
    setHover(s ? (() => { const pv = paper.placed.find((q) => q.key === s.view)!; const [px, py] = toPaper(pv, s.pt); return { x: px, y: py }; })() : null);
  };
  const onUp = (e: React.MouseEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || !d.moved) return;
    const { x, y } = toP(e);
    const nx = d.ox + x - d.sx, ny = d.oy + y - d.sy;
    const s = st();
    if (d.key.startsWith('note:')) s.commit({ ...s.doc, notes: s.doc.notes.map((n) => (`note:${n.id}` === d.key ? { ...n, x: nx, y: ny } : n)) });
    else if (d.key.startsWith('balloon:')) {
      const item = Number(d.key.slice('balloon:'.length));
      s.commit({ ...s.doc, balloonOffsets: { ...(s.doc.balloonOffsets ?? {}), [item]: [nx, ny] } });
    }
    else s.commit({ ...s.doc, pos: { ...s.doc.pos, [d.key]: [nx, ny] } });
    setLive(undefined);
    useDrawing.setState({ justDragged: true });
  };
  const onClick = (e: React.MouseEvent) => {
    const { x, y } = toP(e);
    const s = st();
    if (s.justDragged) { useDrawing.setState({ justDragged: false }); return; }
    if (s.pickingLeaderFor) {
      const sn = nearestSnap(paper, x, y, 2.5);
      const target: [number, number] = sn
        ? toPaper(paper.placed.find((q) => q.key === sn.view)!, sn.pt)
        : [x, y];
      const targetId = s.pickingLeaderFor;
      s.commit({ ...s.doc, notes: s.doc.notes.map((n) => (n.id === targetId ? { ...n, anchor: target } : n)) });
      useDrawing.setState({ pickingLeaderFor: null, selected: `note:${targetId}` });
      return;
    }
    if (tool === 'none') {
      const o = ownerAt(paper, x, y);
      const pv = o ? null : viewAt(paper, x, y);
      useDrawing.setState({ selected: o ?? (pv ? pv.key : null) });
      return;
    }
    if (tool === 'sk-line' || tool === 'sk-circle' || tool === 'sk-arc') {
      const first = s.pending ? sketchPoint(paper, x, y, s.pending.view === 'sheet' ? null : s.pending.view) : sketchPoint(paper, x, y);
      const pts = [...(s.pending?.more ?? (s.pending ? [s.pending.a] : [])), first.q];
      const need = tool === 'sk-arc' ? 3 : 2;
      if (pts.length < need) { useDrawing.setState({ pending: { view: first.view ?? 'sheet', a: pts[0]!, more: pts } }); return; }
      const [a, b, c] = pts as [[number, number], [number, number], [number, number] | undefined];
      const r = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (r < 1e-6) return;
      const round = (v: number) => String(Math.round(v * 100) / 100);
      let e: DSketch;
      const id = uid('sk');
      const view = first.view ?? undefined;
      if (tool === 'sk-line') e = { id, view, kind: 'line', p: [a[0], a[1], b[0], b[1]], dims: [{ id: uid('sd'), type: 'length', expr: round(r), off: 6 }], style: 'solid' };
      else if (tool === 'sk-circle') e = { id, view, kind: 'circle', p: [a[0], a[1], r], dims: [{ id: uid('sd'), type: 'diameter', expr: round(r * 2), off: 8 }], style: 'solid' };
      else {
        const a0 = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
        let a1 = (Math.atan2(c![1] - a[1], c![0] - a[0]) * 180) / Math.PI;
        if (a1 <= a0) a1 += 360;
        e = { id, view, kind: 'arc', p: [a[0], a[1], r, a0, a1], dims: [{ id: uid('sd'), type: 'radius', expr: round(r), off: 8 }], style: 'solid' };
      }
      s.commit({ ...s.doc, sketches: [...(s.doc.sketches ?? []), e] });
      useDrawing.setState({ pending: null, selected: `sk:${e.id}` });
      return;
    }
    if (tool === 'note' || tool === 'gdt' || tool === 'datum' || tool === 'roughness' || tool === 'weld') {
      const n: Note = tool === 'note'
        ? { id: uid('n'), kind: 'note', x, y, text: 'NOTE' }
        : tool === 'datum'
          ? { id: uid('n'), kind: 'datum', x, y, text: 'A' }
          : tool === 'roughness'
            ? { id: uid('n'), kind: 'surfaceFinish', x, y, text: '', surfaceFinish: { ra: '1.6', machining: 'required', process: '' } }
            : tool === 'weld'
              ? { id: uid('n'), kind: 'weld', x, y, text: '', weld: { weldType: 'fillet', side: 'arrow', size: '5', length: '', allAround: false, field: false, tail: '' } }
              : { id: uid('n'), kind: 'gdt', x, y, text: '', gdt: { sym: 'position', dia: true, tol: '0.1', datums: 'A B' } };
      s.commit({ ...s.doc, notes: [...s.doc.notes, n] });
      useDrawing.setState({ selected: `note:${n.id}`, tool: 'none' });
      return;
    }
    if (tool === 'dia' || tool === 'rad' || tool === 'holeCallout') {
      const c = nearestCircle(paper, x, y);
      if (!c) return;
      const id = uid('d');
      if (tool === 'holeCallout') {
        const sameCount = c.pv.circles.filter((q) => q.hole === c.c.hole && Math.abs(q.r - c.c.r) < 0.05).length;
        s.commit({
          ...s.doc,
          dims: [...s.doc.dims, {
            id,
            view: c.view,
            kind: 'dia',
            a: [c.c.x, c.c.y],
            b: [c.c.r, 45],
            off: 8,
            prefix: sameCount > 1 ? `${sameCount}× ` : undefined,
            suffix: c.c.hole ? ' THRU' : undefined,
          }],
        });
      } else {
        s.commit({ ...s.doc, dims: [...s.doc.dims, { id, view: c.view, kind: tool, a: [c.c.x, c.c.y], b: [c.c.r, 45], off: 8 }] });
      }
      useDrawing.setState({ selected: `dim:${id}` });
      return;
    }
    if (tool === 'detail') {
      const pv = s.pending ? paper.placed.find((p) => p.key === s.pending!.view) : viewAt(paper, x, y);
      if (!pv || pv.kind === 'det') return;
      const q: [number, number] = fromPaper(pv, [x, y]);
      if (!s.pending) { useDrawing.setState({ pending: { view: pv.key, a: q } }); return; }
      const r = Math.hypot(q[0] - s.pending.a[0], q[1] - s.pending.a[1]);
      if (r * pv.s < 2) return;
      const det = { id: uid('dt'), label: nextLabel(s.doc), source: pv.key, cx: s.pending.a[0], cy: s.pending.a[1], r, zoom: 2 };
      s.commit({ ...s.doc, details: [...s.doc.details, det] });
      useDrawing.setState({ pending: null, tool: 'none', selected: `det:${det.id}` });
      return;
    }
    const sn = nearestSnap(paper, x, y);
    if (!sn) return;
    if (tool === 'ordH' || tool === 'ordV') {
      const id = uid('d');
      if (!s.pending || s.pending.view !== sn.view) {
        // First click establishes the 0.0 datum origin and keeps it active for subsequent ordinate picks
        s.commit({ ...s.doc, dims: [...s.doc.dims, { id, view: sn.view, kind: tool, a: sn.pt, b: sn.pt, off: 8 }] });
        useDrawing.setState({ pending: { view: sn.view, a: sn.pt }, selected: `dim:${id}` });
        return;
      }
      s.commit({ ...s.doc, dims: [...s.doc.dims, { id, view: sn.view, kind: tool, a: s.pending.a, b: sn.pt, off: 8 }] });
      useDrawing.setState({ selected: `dim:${id}` });
      return;
    }
    if (tool === 'angle') {
      const pts = s.pending && s.pending.view === sn.view ? [...(s.pending.more ?? [s.pending.a]), sn.pt] : [sn.pt];
      if (pts.length < 3) { useDrawing.setState({ pending: { view: sn.view, a: pts[0]!, more: pts } }); return; }
      const id = uid('d');
      s.commit({ ...s.doc, dims: [...s.doc.dims, { id, view: sn.view, kind: 'angle', a: pts[0]!, b: pts[1]!, c: pts[2]!, off: 10 }] });
      useDrawing.setState({ pending: null, selected: `dim:${id}` });
      return;
    }
    if (!s.pending || s.pending.view !== sn.view) { useDrawing.setState({ pending: { view: sn.view, a: sn.pt, a3: sn.p3 } }); return; }
    const a = s.pending.a, b = sn.pt;
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) return;
    const id = uid('d');
    // isometric views: true length measured in 3D, drawn along the iso axes
    const iso = sn.view === 'iso' && s.pending.a3 && sn.p3;
    const dim: Dim = iso ? { id, view: sn.view, a, b, kind: 'aligned', off: 8, a3: s.pending.a3!, b3: sn.p3! } : { id, view: sn.view, a, b, kind: tool, off: 8 };
    s.commit({ ...s.doc, dims: [...s.doc.dims, dim] });
    useDrawing.setState({ pending: null, selected: `dim:${id}` });
  };
  const pendPts = pending ? (pending.more ?? [pending.a]).map((q) => { const pv = paper.placed.find((p) => p.key === pending.view); return pv ? toPaper(pv, q) : null; }).filter(Boolean) as Array<[number, number]> : [];
  const selOwner = selected;
  return (
    <svg
      ref={svg}
      data-testid="drawing-sheet"
      data-placed={JSON.stringify(paper.placed.map(({ snaps: _s, circles: _c, ...r }) => r))}
      data-circles={JSON.stringify(paper.placed.map((p) => ({ key: p.key, circles: p.circles })))}
      data-scale={paper.scale}
      viewBox={`0 0 ${paper.w} ${paper.h}`}
      style={{ width: `${paper.w * 3.2 * zoom}px`, height: `${paper.h * 3.2 * zoom}px`, cursor: tool === 'none' && !pickingLeaderFor ? (drag.current ? 'grabbing' : 'default') : 'crosshair' }}
      className="shrink-0 select-none bg-white shadow-[0_8px_40px_rgba(0,0,0,0.5)]"
      onMouseDown={onDown}
      onMouseMove={onMove}
      onMouseUp={onUp}
      onMouseLeave={() => { setHover(null); if (drag.current) { drag.current = null; setLive(undefined); } }}
      onClick={onClick}
    >
      {tool === 'none' && paper.placed.map((pv) => (
        <rect key={pv.key} data-view={pv.key} x={pv.cx - pv.hw - 2} y={pv.cy - pv.hh - 2} width={pv.hw * 2 + 4} height={pv.hh * 2 + 4} fill={selOwner === pv.key ? 'rgba(122,75,208,0.08)' : 'transparent'} stroke={selOwner === pv.key ? '#7a4bd0' : 'transparent'} strokeWidth={0.3} strokeDasharray="1 1" style={{ cursor: 'move' }} />
      ))}
      <g strokeLinecap="round" fill="none">
        {paper.lines.map((l, i) => {
          const hot = !!l.owner && l.owner === selOwner;
          const col = hot ? '#e07b00' : l.layer === 'dim' ? '#1f3fbf' : l.layer === 'center' ? '#b0233a' : l.layer === 'hatch' ? '#555' : l.layer === 'note' ? '#0b6b4f' : '#111';
          return <line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} strokeWidth={hot ? l.w + 0.25 : l.w} stroke={col} strokeDasharray={DASH[l.style ?? 'solid'] || undefined} data-layer={l.layer} data-owner={l.owner} />;
        })}
      </g>
      <g fill="#1f3fbf">{paper.tris.map((t, i) => <polygon key={i} points={t.pts.join(' ')} />)}</g>
      <g fontFamily="Helvetica, Arial, sans-serif">
        {paper.texts.map((t, i) => {
          const hot = !!t.owner && t.owner === selOwner;
          return <text key={i} x={t.x} y={t.y} fontSize={t.size} textAnchor={t.anchor} fontWeight={t.bold ? 700 : 400} fill={hot ? '#e07b00' : t.layer === 'dim' ? '#1f3fbf' : t.layer === 'note' ? '#0b6b4f' : '#111'} transform={t.rot ? `rotate(${t.rot} ${t.x} ${t.y})` : undefined} data-layer={t.layer} data-owner={t.owner} style={{ whiteSpace: 'pre' }}>{t.text}</text>;
        })}
      </g>
      {hover && <circle cx={hover.x} cy={hover.y} r={1.3} fill="none" stroke="#ff8a00" strokeWidth={0.4} />}
      {pendPts.map((q, i) => <circle key={i} cx={q[0]} cy={q[1]} r={1.1} fill="#ff8a00" />)}
    </svg>
  );
}

const sel = 'rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px]';
const H = ({ children }: { children: React.ReactNode }) => <h3 className="m-0 text-[11.5px] font-extrabold uppercase tracking-[0.9px] text-muted">{children}</h3>;

function Inspector({ bodies, views, bom }: { bodies: BodyMesh[]; views: Partial<Record<ViewKey, ViewResult>>; bom: BomRow[] | null }) {
  const doc = useDrawing((s) => s.doc);
  const selected = useDrawing((s) => s.selected);
  const pickingLeaderFor = useDrawing((s) => s.pickingLeaderFor);
  const vars = useCadStore((s) => s.doc.variables);
  const build = { bodies };
  if (!selected) return null;
  const s = useDrawing.getState();
  const remove = () => {
    const [k, id] = selected.split(':') as [string, string];
    const d = s.doc;
    if (k === 'dim') s.commit({ ...d, dims: d.dims.filter((x) => x.id !== id) });
    else if (k === 'note') s.commit({ ...d, notes: d.notes.filter((x) => x.id !== id) });
    else if (k === 'det' || k === 'detsrc') s.commit({ ...d, details: d.details.filter((x) => x.id !== id) });
    else if (k === 'sec' || k === 'cut') s.commit({ ...d, sections: d.sections.filter((x) => x.id !== id) });
    else if (k === 'sk') s.commit({ ...d, sketches: (d.sketches ?? []).filter((x) => x.id !== id) });
    else if (k === 'brk') s.commit({ ...d, breaks: (d.breaks ?? []).filter((x) => x.view !== id), sections: d.sections.map((x) => ({ ...x, breaks: x.breaks?.filter((b) => !(d.breaks ?? []).some((q) => q.id === b && q.view === id)) })) });
    useDrawing.setState({ selected: null, pickingLeaderFor: null });
  };
  const [k, id] = selected.split(':') as [string, string];
  const box = (title: string, body: React.ReactNode) => (
    <section className="flex flex-col gap-1.5 rounded-lg border border-line-strong bg-surface-2 p-2" data-testid="drw-inspector">
      <div className="flex items-center justify-between"><H>{title}</H><button type="button" aria-label="Delete" data-testid="drw-delete" onClick={remove} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name="delete" size={14} /></button></div>
      {body}
    </section>
  );
  if (k === 'dim') {
    const d = doc.dims.find((x) => x.id === id);
    if (!d) return null;
    const set = (p: Partial<Dim>) => s.commit({ ...s.doc, dims: s.doc.dims.map((x) => (x.id === d.id ? { ...x, ...p } : x)) });
    const tolMode: TolMode = d.tolMode ?? 'none';
    return box(`Dimension ${dimText(d)}`, <>
      <label className="flex items-center justify-between">{d.kind === 'angle' ? 'Arc radius' : d.kind === 'dia' || d.kind === 'rad' ? 'Leader length' : 'Offset'} (mm)<input type="number" className={`${sel} w-[70px]`} value={d.off} data-testid="drw-dim-off" onChange={(e) => set({ off: Number(e.target.value) })} /></label>
      {(d.kind === 'dia' || d.kind === 'rad') && <label className="flex items-center justify-between">Leader angle °<input type="number" className={`${sel} w-[70px]`} value={d.b[1]} data-testid="drw-dim-ang" onChange={(e) => set({ b: [d.b[0], Number(e.target.value)] })} /></label>}
      {(d.kind === 'dia' || d.kind === 'rad') && <label className="flex items-center justify-between">Show as<select className={sel} value={d.kind} onChange={(e) => set({ kind: e.target.value as 'dia' | 'rad' })}><option value="dia">Diameter Ø</option><option value="rad">Radius R</option></select></label>}
      <label className="flex items-center justify-between">Prefix<input className={`${sel} w-[100px]`} value={d.prefix ?? ''} placeholder="e.g. 2× " data-testid="drw-dim-prefix" onChange={(e) => set({ prefix: e.target.value || undefined })} /></label>
      <label className="flex items-center justify-between">Suffix<input className={`${sel} w-[100px]`} value={d.suffix ?? ''} placeholder="e.g. THRU" data-testid="drw-dim-suffix" onChange={(e) => set({ suffix: e.target.value || undefined })} /></label>
      <label className="flex items-center justify-between">Tolerance
        <select className={sel} value={tolMode} data-testid="drw-dim-tol-mode" onChange={(e) => {
          const m = e.target.value as TolMode;
          set({
            tolMode: m === 'none' ? undefined : m,
            tolPlus: m === 'symmetric' || m === 'bilateral' || m === 'limit' ? (d.tolPlus ?? 0.1) : d.tolPlus,
            tolMinus: m === 'bilateral' || m === 'limit' ? (d.tolMinus ?? 0.1) : d.tolMinus,
            fitClass: m === 'fit' ? (d.fitClass ?? 'H7') : d.fitClass,
          });
        }}>
          <option value="none">None</option>
          <option value="symmetric">Symmetric ±</option>
          <option value="bilateral">Bilateral +/−</option>
          <option value="limit">Limit (Hi/Lo)</option>
          <option value="fit">ISO Fit</option>
        </select>
      </label>
      {tolMode === 'symmetric' && (
        <label className="flex items-center justify-between">± Tol<input type="number" step={0.01} min={0} className={`${sel} w-[70px]`} value={d.tolPlus ?? 0.1} data-testid="drw-dim-tol-plus" onChange={(e) => set({ tolPlus: Math.abs(Number(e.target.value)) })} /></label>
      )}
      {(tolMode === 'bilateral' || tolMode === 'limit') && (
        <div className="grid grid-cols-2 gap-1">
          <label className="flex items-center justify-between text-[11.5px]">+Tol<input type="number" step={0.01} className={`${sel} w-[62px]`} value={d.tolPlus ?? 0.1} data-testid="drw-dim-tol-plus" onChange={(e) => set({ tolPlus: Number(e.target.value) })} /></label>
          <label className="flex items-center justify-between text-[11.5px]">−Tol<input type="number" step={0.01} className={`${sel} w-[62px]`} value={d.tolMinus ?? 0.1} data-testid="drw-dim-tol-minus" onChange={(e) => set({ tolMinus: Number(e.target.value) })} /></label>
        </div>
      )}
      {tolMode === 'fit' && (
        <label className="flex items-center justify-between">Fit class<input className={`${sel} w-[90px]`} value={d.fitClass ?? 'H7'} placeholder="H7/g6" data-testid="drw-dim-fit" onChange={(e) => set({ fitClass: e.target.value })} /></label>
      )}
      <div className="grid grid-cols-2 gap-1">
        <label className="flex items-center justify-between text-[11.5px]">Prec
          <select className={sel} value={d.precision === undefined ? '' : String(d.precision)} data-testid="drw-dim-prec" onChange={(e) => set({ precision: e.target.value === '' ? undefined : Number(e.target.value) })}>
            <option value="">Auto</option>
            <option value="0">0</option>
            <option value="1">0.0</option>
            <option value="2">0.00</option>
            <option value="3">0.000</option>
          </select>
        </label>
        <label className="flex items-center justify-between text-[11.5px]">Frame
          <select className={sel} value={d.frame ?? 'none'} data-testid="drw-dim-frame" onChange={(e) => set({ frame: e.target.value === 'none' ? undefined : (e.target.value as DimFrame) })}>
            <option value="none">None</option>
            <option value="reference">Ref ( )</option>
            <option value="basic">Basic [ ]</option>
          </select>
        </label>
      </div>
      {d.kind !== 'angle' && (
        <label className="flex items-center gap-2 text-[11.5px]"><input type="checkbox" checked={!!d.dualUnits} data-testid="drw-dim-dual" onChange={(e) => set({ dualUnits: e.target.checked || undefined })} /> Dual units (mm [in])</label>
      )}
    </>);
  }
  if (k === 'balloon') {
    const item = Number(id);
    const row = bom?.find((r) => r.item === item);
    const hasOff = !!doc.balloonOffsets?.[item];
    const resetPos = () => {
      const next = { ...(s.doc.balloonOffsets ?? {}) };
      delete next[item];
      s.commit({ ...s.doc, balloonOffsets: Object.keys(next).length ? next : undefined });
    };
    return (
      <section className="flex flex-col gap-1.5 rounded-lg border border-line-strong bg-surface-2 p-2" data-testid="drw-inspector">
        <H>Balloon #{item}</H>
        <div className="flex items-center justify-between text-[12px]"><span className="text-muted">Item #</span><span className="font-mono font-bold">{item}</span></div>
        <div className="flex items-center justify-between gap-2 text-[12px]"><span className="text-muted">Part</span><span className="truncate font-medium">{row?.name ?? 'Unknown part'}</span></div>
        {row && <div className="flex items-center justify-between text-[12px]"><span className="text-muted">Qty</span><span className="font-mono">{row.qty}</span></div>}
        <span className="text-[11px] text-muted">Drag the balloon on the sheet to reposition it.</span>
        <Button className="!min-h-7 text-xs" data-testid="drw-balloon-reset" disabled={!hasOff} onClick={resetPos}>Reset position</Button>
      </section>
    );
  }
  if (k === 'note') {
    const n = doc.notes.find((x) => x.id === id);
    if (!n) return null;
    const set = (p: Partial<Note>) => s.commit({ ...s.doc, notes: s.doc.notes.map((x) => (x.id === n.id ? { ...x, ...p } : x)) });
    const isPicking = pickingLeaderFor === n.id;
    const leaderRow = (
      <div className="flex items-center gap-1 pt-0.5">
        <Button className={`!min-h-7 flex-1 text-xs ${isPicking ? 'ring-1 ring-accent-soft' : ''}`} data-testid="drw-note-leader" onClick={() => useDrawing.setState({ pickingLeaderFor: isPicking ? null : n.id, tool: 'none', pending: null })}>
          {isPicking ? 'Click target…' : n.anchor ? 'Move leader' : 'Add leader'}
        </Button>
        {n.anchor && (
          <Button className="!min-h-7 text-xs" data-testid="drw-note-leader-clear" onClick={() => set({ anchor: undefined })}>Clear</Button>
        )}
      </div>
    );
    if (n.kind === 'note') return box('Note', <>
      <textarea rows={3} className={`${sel} font-mono`} value={n.text} data-testid="drw-note-text" onChange={(e) => set({ text: e.target.value })} />
      <label className="flex items-center justify-between">Text height (mm)<input type="number" step={0.5} className={`${sel} w-[70px]`} value={n.size ?? 3.5} onChange={(e) => set({ size: Number(e.target.value) })} /></label>
      {leaderRow}
    </>);
    if (n.kind === 'datum') return box('Datum', <>
      <label className="flex items-center justify-between">Letter<input className={`${sel} w-[70px]`} value={n.text} maxLength={2} data-testid="drw-datum" onChange={(e) => set({ text: e.target.value.toUpperCase() })} /></label>
      {leaderRow}
    </>);
    if (n.kind === 'surfaceFinish') {
      const sf = n.surfaceFinish ?? { ra: '1.6', machining: 'required' as SurfaceMachining, process: '' };
      const setSf = (p: Partial<NonNullable<Note['surfaceFinish']>>) => set({ surfaceFinish: { ...sf, ...p } });
      return box('Surface finish', <>
        <label className="flex items-center justify-between">Machining
          <select className={sel} value={sf.machining} data-testid="drw-sf-machining" onChange={(e) => setSf({ machining: e.target.value as SurfaceMachining })}>
            <option value="any">Any process</option>
            <option value="required">Removal required</option>
            <option value="prohibited">Removal prohibited</option>
          </select>
        </label>
        <label className="flex items-center justify-between">Ra (µm)<input className={`${sel} w-[80px]`} value={sf.ra} placeholder="1.6" data-testid="drw-sf-ra" onChange={(e) => setSf({ ra: e.target.value })} /></label>
        <label className="flex items-center justify-between">Process<input className={`${sel} w-[110px]`} value={sf.process ?? ''} placeholder="e.g. Ground" data-testid="drw-sf-process" onChange={(e) => setSf({ process: e.target.value || undefined })} /></label>
        {leaderRow}
      </>);
    }
    if (n.kind === 'weld') {
      const w = n.weld ?? { weldType: 'fillet' as WeldType, side: 'arrow' as WeldSide, size: '5' };
      const setW = (p: Partial<NonNullable<Note['weld']>>) => set({ weld: { ...w, ...p } });
      return box('Weld symbol', <>
        <label className="flex items-center justify-between">Type
          <select className={sel} value={w.weldType} data-testid="drw-weld-type" onChange={(e) => setW({ weldType: e.target.value as WeldType })}>
            <option value="fillet">Fillet</option>
            <option value="vgroove">V-groove</option>
            <option value="bevel">Bevel</option>
            <option value="square">Square</option>
            <option value="plug">Plug / slot</option>
            <option value="spot">Spot</option>
          </select>
        </label>
        <label className="flex items-center justify-between">Side
          <select className={sel} value={w.side} data-testid="drw-weld-side" onChange={(e) => setW({ side: e.target.value as WeldSide })}>
            <option value="arrow">Arrow side</option>
            <option value="other">Other side</option>
            <option value="both">Both sides</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-1">
          <label className="flex items-center justify-between text-[11.5px]">Size<input className={`${sel} w-[56px]`} value={w.size} placeholder="5" data-testid="drw-weld-size" onChange={(e) => setW({ size: e.target.value })} /></label>
          <label className="flex items-center justify-between text-[11.5px]">Len<input className={`${sel} w-[56px]`} value={w.length ?? ''} placeholder="50" data-testid="drw-weld-length" onChange={(e) => setW({ length: e.target.value || undefined })} /></label>
        </div>
        <label className="flex items-center justify-between">Tail note<input className={`${sel} w-[105px]`} value={w.tail ?? ''} placeholder="e.g. TIG" data-testid="drw-weld-tail" onChange={(e) => setW({ tail: e.target.value || undefined })} /></label>
        <div className="flex items-center gap-3 text-[11.5px]">
          <label className="flex items-center gap-1"><input type="checkbox" checked={!!w.allAround} data-testid="drw-weld-allaround" onChange={(e) => setW({ allAround: e.target.checked })} /> All-around</label>
          <label className="flex items-center gap-1"><input type="checkbox" checked={!!w.field} data-testid="drw-weld-field" onChange={(e) => setW({ field: e.target.checked })} /> Field</label>
        </div>
        {leaderRow}
      </>);
    }
    const g = n.gdt!;
    const setG = (p: Partial<NonNullable<Note['gdt']>>) => set({ gdt: { ...g, ...p } });
    return box('Feature control frame', <>
      <label className="flex items-center justify-between">Characteristic<select className={sel} value={g.sym} data-testid="drw-gdt-sym" onChange={(e) => setG({ sym: e.target.value as GdtSym })}>{GDT_SYMS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
      <label className="flex items-center justify-between">Tolerance<span className="flex items-center gap-1"><label className="flex items-center gap-0.5 text-[11px]"><input type="checkbox" checked={g.dia} onChange={(e) => setG({ dia: e.target.checked })} />Ø</label><input className={`${sel} w-[70px]`} value={g.tol} data-testid="drw-gdt-tol" onChange={(e) => setG({ tol: e.target.value })} /></span></label>
      <label className="flex items-center justify-between">Modifier
        <select className={sel} value={g.mod ?? ''} data-testid="drw-gdt-mod" onChange={(e) => setG({ mod: (e.target.value || undefined) as GdtMod | undefined })}>
          <option value="">None</option>
          <option value="M">Ⓜ MMC</option>
          <option value="L">Ⓛ LMC</option>
          <option value="S">Ⓢ RFS</option>
        </select>
      </label>
      <label className="flex items-center justify-between">Datums<input className={`${sel} w-[90px]`} value={g.datums} placeholder="A(M) B C" onChange={(e) => setG({ datums: e.target.value.toUpperCase() })} /></label>
      <label className="flex items-center gap-2 text-[11.5px]"><input type="checkbox" checked={!!g.allAround} data-testid="drw-gdt-allaround" onChange={(e) => setG({ allAround: e.target.checked || undefined })} /> All-around (○)</label>
      {leaderRow}
    </>);
  }
  if (k === 'det' || k === 'detsrc') {
    const d = doc.details.find((x) => x.id === id);
    if (!d) return null;
    const set = (p: Partial<typeof d>) => s.commit({ ...s.doc, details: s.doc.details.map((x) => (x.id === d.id ? { ...x, ...p } : x)) });
    return box(`Detail ${d.label}`, <>
      <label className="flex items-center justify-between">Magnification<select className={sel} value={d.zoom} data-testid="drw-det-zoom" onChange={(e) => set({ zoom: Number(e.target.value) })}>{[1.5, 2, 2.5, 3, 4, 5, 8, 10].map((z) => <option key={z} value={z}>{z}×</option>)}</select></label>
      <label className="flex items-center justify-between">Radius (model mm)<input type="number" step={0.5} className={`${sel} w-[70px]`} value={+d.r.toFixed(2)} onChange={(e) => set({ r: Math.max(0.2, Number(e.target.value)) })} /></label>
      <label className="flex items-center justify-between">Label<input className={`${sel} w-[50px]`} value={d.label} maxLength={2} onChange={(e) => set({ label: e.target.value.toUpperCase() })} /></label>
    </>);
  }
  if (k === 'sk') {
    const e = (doc.sketches ?? []).find((x) => x.id === id);
    if (!e) return null;
    const set = (p: Partial<DSketch>) => s.commit({ ...s.doc, sketches: (s.doc.sketches ?? []).map((x) => (x.id === e.id ? { ...x, ...p } : x)) });
    const values = resolveVariables(vars ?? []).values;
    const solved = solveSketch(e, values);
    const free = dimTypes(e.kind).filter((t) => !e.dims.some((d) => d.type === t));
    const setDim = (did: string, p: Partial<SketchDim>) => set({ dims: e.dims.map((d) => (d.id === did ? { ...d, ...p } : d)) });
    return box(`Sketch ${e.kind}`, <>
      <span className="text-[11px] text-muted">{e.view ? `On the ${e.view.startsWith('sec:') ? 'section' : e.view} view (model mm)` : 'On the sheet (mm from lower left)'}</span>
      <label className="flex items-center justify-between">{e.kind === 'line' ? 'Start' : 'Centre'} x, y
        <span className="flex gap-1">{[0, 1].map((i) => <input key={i} type="number" step={0.5} className={`${sel} w-[62px]`} value={+e.p[i]!.toFixed(3)} onChange={(ev) => { const p = [...e.p]; p[i] = Number(ev.target.value); set({ p }); }} />)}</span>
      </label>
      <label className="flex items-center justify-between">Line style<select className={sel} value={e.style} onChange={(ev) => set({ style: ev.target.value as DSketch['style'] })}><option value="solid">Visible</option><option value="center">Centre line</option><option value="hidden">Hidden (dashed)</option></select></label>
      <span className="text-[11px] font-bold uppercase tracking-[0.8px] text-muted">Driving dimensions</span>
      {e.dims.map((d) => (
        <div key={d.id} className="flex items-center gap-1" data-testid="drw-sk-dim">
          <span className="w-[86px] shrink-0 text-[11.5px]">{dimLabel[d.type]}</span>
          <input className={`${sel} min-w-0 flex-1 font-mono`} value={d.expr} data-testid={`drw-sk-expr-${d.type}`} title="Number or expression with part studio variables" onChange={(ev) => setDim(d.id, { expr: ev.target.value })} />
          <span className={`w-[48px] text-right font-mono text-[11px] ${solved.errors[d.id] ? 'text-err' : 'text-muted'}`} title={solved.errors[d.id]}>{solved.errors[d.id] ? 'error' : (Math.round(measure(e.kind, solved.p, d.type) * 100) / 100).toString()}</span>
          <button type="button" aria-label="Remove dimension" onClick={() => set({ dims: e.dims.filter((x) => x.id !== d.id) })} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name="delete" size={12} /></button>
        </div>
      ))}
      {free.length > 0 && <select className={sel} value="" data-testid="drw-sk-adddim" onChange={(ev) => { const t = ev.target.value as SketchDim['type']; if (t) set({ dims: [...e.dims, { id: uid('sd'), type: t, expr: String(Math.round(measure(e.kind, solved.p, t) * 100) / 100), off: 10 }] }); }}><option value="">+ Add dimension…</option>{free.map((t) => <option key={t} value={t}>{dimLabel[t]}</option>)}</select>}
    </>);
  }
  if (k === 'brk' || MAIN_VIEWS.includes(selected as MainView)) {
    const view = (k === 'brk' ? id : selected) as MainView;
    const v = views[view];
    const brks = (doc.breaks ?? []).filter((b) => b.view === view);
    const setB = (bid: string, p: Partial<BreakView>) => s.commit({ ...s.doc, breaks: (s.doc.breaks ?? []).map((x) => (x.id === bid ? { ...x, ...p } : x)) });
    const addBreak = (dir: 'x' | 'y') => {
      if (!v || view === 'iso') return;
      const lo = dir === 'x' ? v.min[0] : v.min[1], hi = dir === 'x' ? v.max[0] : v.max[1];
      const b: BreakView = { id: uid('bk'), view: view as BreakView['view'], dir, a: lo + (hi - lo) * 0.3, b: lo + (hi - lo) * 0.7, gap: 8 };
      s.commit({ ...s.doc, breaks: [...(s.doc.breaks ?? []), b] });
    };
    const sectionFrom = (b: BreakView) => {
      // a section whose cutting line sits on the broken view and that keeps the break
      const w = (b.dir === 'x' ? viewBasis(b.view).u : viewBasis(b.view).v);
      const source: Section['source'] = (b.view === 'top' || b.view === 'bottom') ? 'front' : (b.view === 'front' || b.view === 'back') ? (Math.abs(w.x) > 0.9 ? 'top' : 'right') : Math.abs(w.y) > 0.9 ? 'top' : 'front';
      const [lo, hi] = extentAlong(bodies, SECTION_AXIS[source]);
      const sec: Section = { id: uid('s'), label: nextLabel(s.doc), source, at: (lo + hi) / 2, breaks: [b.id] };
      s.commit({ ...s.doc, sections: [...s.doc.sections, sec] });
      useDrawing.setState({ selected: `sec:${sec.id}` });
    };
    const auto = () => {
      if (!v) return;
      const dims = autoDimensions(view, v, s.doc.dims, { overallShown: s.doc.autoDims && view !== 'iso' && (view === 'front' || (view === 'top' && !!views.top)), bodies });
      s.commit({ ...s.doc, dims: [...s.doc.dims, ...dims] });
    };
    return (
      <section className="flex flex-col gap-1.5 rounded-lg border border-line-strong bg-surface-2 p-2" data-testid="drw-inspector">
        <div className="flex items-center justify-between"><H>{view === 'iso' ? 'Isometric view' : `${view} view`}</H>{brks.length > 0 && <button type="button" aria-label="Delete breaks" data-testid="drw-delete" onClick={remove} className="hidden" />}</div>
        <Button className="!min-h-7 text-xs" data-testid="drw-autodim-view" onClick={auto}><span className="inline-flex items-center gap-1"><Ico name="autodim" size={14} />Auto-dimension this view</span></Button>
        {view !== 'iso' && (
          <div className="grid grid-cols-2 gap-1">
            <Button className="!min-h-7 text-xs" data-testid="drw-break-x" onClick={() => addBreak('x')}><span className="inline-flex items-center gap-1"><Ico name="brk" size={14} />Break ↔</span></Button>
            <Button className="!min-h-7 text-xs" data-testid="drw-break-y" onClick={() => addBreak('y')}><span className="inline-flex items-center gap-1"><Ico name="brk" size={14} />Break ↕</span></Button>
          </div>
        )}
        {brks.map((b) => (
          <div key={b.id} className="flex flex-col gap-1 rounded-md border border-line p-1.5" data-testid="drw-break">
            <span className="text-[11.5px] font-bold">Break {b.dir === 'x' ? 'horizontal' : 'vertical'} ({view})</span>
            <label className="flex items-center justify-between">From / to (mm)<span className="flex gap-1"><input type="number" className={`${sel} w-[60px]`} value={+b.a.toFixed(2)} data-testid="drw-break-a" onChange={(e) => setB(b.id, { a: Math.min(Number(e.target.value), b.b - 0.1) })} /><input type="number" className={`${sel} w-[60px]`} value={+b.b.toFixed(2)} data-testid="drw-break-b" onChange={(e) => setB(b.id, { b: Math.max(Number(e.target.value), b.a + 0.1) })} /></span></label>
            <label className="flex items-center justify-between">Gap (paper mm)<input type="number" min={2} className={`${sel} w-[60px]`} value={b.gap} onChange={(e) => setB(b.id, { gap: Math.max(2, Number(e.target.value)) })} /></label>
            <div className="flex gap-1">
              <Button className="!min-h-7 flex-1 text-xs" data-testid="drw-break-section" onClick={() => sectionFrom(b)}>Section from this view</Button>
              <button type="button" aria-label="Remove break" className="rounded p-1 text-muted hover:bg-surface-3" onClick={() => s.commit({ ...s.doc, breaks: (s.doc.breaks ?? []).filter((x) => x.id !== b.id), sections: s.doc.sections.map((x) => ({ ...x, breaks: x.breaks?.filter((q) => q !== b.id) })) })}><Ico name="delete" size={13} /></button>
            </div>
          </div>
        ))}
      </section>
    );
  }
  if (k === 'sec' || k === 'cut') {
    const sc = doc.sections.find((x) => x.id === id);
    if (!sc) return null;
    const [lo, hi] = extentAlong(build?.bodies ?? [], SECTION_AXIS[sc.source]);
    const set = (p: Partial<Section>) => s.commit({ ...s.doc, sections: s.doc.sections.map((x) => (x.id === sc.id ? { ...x, ...p } : x)) });
    return box(`Section ${sc.label}-${sc.label}`, <>
      <label className="flex items-center justify-between">Cut parallel to<select className={sel} value={sc.source} onChange={(e) => { const src = e.target.value as Section['source']; const [a, b] = extentAlong(build?.bodies ?? [], SECTION_AXIS[src]); set({ source: src, at: (a + b) / 2 }); }}><option value="front">Front (plane Y)</option><option value="top">Top (plane Z)</option><option value="right">Right (plane X)</option></select></label>
      <label className="flex flex-col gap-0.5">Plane position {sc.source === 'front' ? 'Y' : sc.source === 'top' ? 'Z' : 'X'} = {sc.at.toFixed(2)} mm
        <input type="range" min={lo} max={hi} step={(hi - lo) / 200 || 0.1} value={sc.at} data-testid="drw-sec-at" onChange={(e) => set({ at: Number(e.target.value) })} />
      </label>
      <label className="flex items-center justify-between">Label<input className={`${sel} w-[50px]`} value={sc.label} maxLength={2} onChange={(e) => set({ label: e.target.value.toUpperCase() })} /></label>
      {(sc.breaks?.length ?? 0) > 0 && <label className="flex items-center gap-2"><input type="checkbox" checked onChange={() => set({ breaks: [] })} /> Keep the break of the broken view</label>}
    </>);
  }
  return null;
}

export function DrawingWorkspace() {
  const doc = useDrawing((s) => s.doc);
  const tool = useDrawing((s) => s.tool);
  const zoom = useDrawing((s) => s.zoom);
  const pending = useDrawing((s) => s.pending);
  const pickingLeaderFor = useDrawing((s) => s.pickingLeaderFor);
  const part = useCadStore((s) => s.doc);
  const partName = part.name;
  const build = useCadStore((s) => s.build);
  const hasBody0 = (build?.bodies.length ?? 0) > 0;
  const [live, setLive] = useState<Record<ViewKey, [number, number]> | undefined>();
  const [renamingSheet, setRenamingSheet] = useState<{ index: number; value: string } | null>(null);
  const src = useDrawingBodies();
  const pdm = usePdm((s) => s.items);
  const bom = useMemo(() => (src.world ? bomOf(src.world) : null), [src.world, pdm]); // eslint-disable-line react-hooks/exhaustive-deps
  const { views, busy } = useViews(src.bodies);
  const paper = usePaper(views, live, src, bom);
  const asmCount = useAsm((s) => s.asm.instances.length);
  const explodeStepCount = useAsm((s) => s.asm.explodeSteps?.length ?? 0);
  const sheets = useMemo(() => getDrawingSheets(doc), [doc]);
  const activeSheetIdx = getActiveSheetIndex(doc);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      const s = useDrawing.getState();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); s.undo(); }
      else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); s.redo(); }
      else if (e.key === 'Escape') useDrawing.setState({ tool: 'none', pending: null, pickingLeaderFor: null });
      else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selected) (document.querySelector('[data-testid="drw-delete"]') as HTMLButtonElement | null)?.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const hasBody = src.bodies.length > 0;
  void hasBody0;
  const autoAll = () => {
    const s = useDrawing.getState();
    let dims = [...s.doc.dims];
    for (const k of MAIN_VIEWS) {
      const v = views[k];
      if (!v || !s.doc.views[k]) continue;
      dims = [...dims, ...autoDimensions(k, v, dims, { overallShown: s.doc.autoDims && (k === 'front' || k === 'top'), bodies: src.bodies })];
    }
    s.commit({ ...s.doc, dims });
  };
  const addSection = (source: Section['source']) => {
    const [lo, hi] = extentAlong(src.bodies, SECTION_AXIS[source]);
    const s = useDrawing.getState();
    const sec: Section = { id: uid('s'), label: nextLabel(s.doc), source, at: (lo + hi) / 2 };
    s.commit({ ...s.doc, sections: [...s.doc.sections, sec] });
    useDrawing.setState({ selected: `sec:${sec.id}` });
  };
  const exportPdf = () => {
    const allSheets = getDrawingSheets(doc);
    if (allSheets.length <= 1) {
      saveBlob(`${file}.pdf`, new Blob([papersToPdf([paper]) as BlobPart], { type: 'application/pdf' }));
      return;
    }
    const vars = resolveVariables(part.variables ?? []).values;
    const asmState = useAsm.getState();
    const partBodies = build?.bodies ?? [];
    const papers: Paper[] = allSheets.map((sh, idx) => {
      if (idx === activeSheetIdx) return paper;
      const shDoc: DrawingDoc = { ...sh.doc, sheets: allSheets, activeSheet: idx };
      const sameSource = (shDoc.source ?? 'part') === (doc.source ?? 'part')
        && !!shDoc.exploded === !!doc.exploded
        && (shDoc.explodeProgress ?? 1) === (doc.explodeProgress ?? 1);
      let shBodies = partBodies;
      let shWorld: WorldInstance[] | null = null;
      if (shDoc.source === 'assembly') {
        const steps = asmState.asm.explodeSteps?.length ?? 0;
        shWorld = assemblyWorld(asmState.asm, asmState.builds, { stepProgress: shDoc.exploded ? (shDoc.explodeProgress ?? 1) * (steps || 1) : 0 });
        shBodies = shWorld.flatMap((w) => w.bodies);
      }
      const shBom = shWorld ? bomOf(shWorld) : null;
      const shBalloons = shWorld && shBom && shDoc.balloons ? assemblyBalloons(shWorld, shBom, shDoc.balloonView ?? 'iso') : undefined;
      const shViews: Partial<Record<ViewKey, ViewResult>> = {};
      if (shBodies.length) {
        for (const k of MAIN_VIEWS) {
          if (shDoc.views[k]) shViews[k] = (sameSource && views[k]) ? views[k] : projectView(shBodies, k);
        }
        for (const sc of shDoc.sections) {
          shViews[`sec:${sc.id}`] = projectView(shBodies, sc.source, { clip: clipOf(sc) });
          const ref = sc.source === 'front' ? 'top' : 'front';
          if (!shViews[ref]) shViews[ref] = (sameSource && views[ref]) ? views[ref] : projectView(shBodies, ref);
        }
      }
      const shMeta = buildSheetMeta(part, shBodies, shBom, vars, shBalloons, idx, allSheets.length);
      return layoutSheet(shDoc, shViews, shMeta);
    });
    saveBlob(`${file}.pdf`, new Blob([papersToPdf(papers) as BlobPart], { type: 'application/pdf' }));
  };
  const file = safeName(doc.title || partName);
  const TB = ({ t, icon, label, testId }: { t: DimTool; icon: string; label: string; testId?: string }) => (
    <button type="button" data-testid={testId ?? `drw-tool-${t}`} aria-pressed={tool === t} title={label} onClick={() => useDrawing.setState({ tool: tool === t ? 'none' : t, pending: null, pickingLeaderFor: null })} className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] font-bold ${tool === t ? 'bg-accent-soft/25 text-ink' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}>
      <Ico name={icon} size={15} /> {label}
    </button>
  );
  const hint: Record<DimTool, string> = {
    none: '',
    h: 'Click two points in the same view.',
    v: 'Click two points in the same view.',
    aligned: 'Click two points in the same view.',
    dia: 'Click a hole or circle.',
    rad: 'Click an arc or circle.',
    angle: pending ? `Point ${((pending.more?.length ?? 1) + 1)} of 3: the ends of the two legs.` : 'Click the corner (vertex), then one point on each leg.',
    ordH: pending ? 'Click features in the same view to add X ordinate dimensions.' : 'Click the datum origin point (0.0) in a view.',
    ordV: pending ? 'Click features in the same view to add Y ordinate dimensions.' : 'Click the datum origin point (0.0) in a view.',
    holeCallout: 'Click a hole or circular feature to place a hole callout.',
    note: 'Click where the note goes.',
    gdt: 'Click where the feature control frame goes.',
    datum: 'Click where the datum symbol goes.',
    roughness: 'Click where the surface finish symbol goes.',
    weld: 'Click where the weld symbol goes.',
    detail: pending ? 'Click again to set the circle size.' : 'Click the centre of the detail circle on a view.',
    'sk-line': pending ? 'Click the end of the line.' : 'Click the start of the line (on a view or on the sheet).',
    'sk-circle': pending ? 'Click a point on the circle.' : 'Click the centre of the circle.',
    'sk-arc': pending ? ((pending.more?.length ?? 1) < 2 ? 'Click where the arc starts.' : 'Click where the arc ends (counter-clockwise).') : 'Click the centre of the arc.',
  };
  const revRows: RevisionRow[] = doc.revisions ?? [];
  const updateRevRow = (idx: number, patch: Partial<RevisionRow>) => {
    const next = revRows.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    patchDrawing({ revisions: next });
  };
  const addRevRow = () => {
    const lastRev = revRows[revRows.length - 1]?.rev || doc.revision || 'A';
    const nextLetter = /^[A-Z]$/.test(lastRev) ? String.fromCharCode(Math.min(90, lastRev.charCodeAt(0) + 1)) : String(revRows.length + 1);
    const next: RevisionRow = { rev: revRows.length ? nextLetter : (doc.revision || 'A'), desc: revRows.length ? '' : 'INITIAL RELEASE', date: new Date().toISOString().slice(0, 10), by: doc.drawnBy || '' };
    patchDrawing({ revisions: [...revRows, next] });
  };
  const commitRename = () => {
    if (!renamingSheet) return;
    if (renamingSheet.value.trim()) renameSheet(renamingSheet.index, renamingSheet.value);
    setRenamingSheet(null);
  };
  return (
    <div className="flex min-h-0 flex-1" data-testid="drw-workspace">
      <aside className="flex w-[290px] shrink-0 flex-col gap-3 overflow-y-auto border-r border-line bg-surface p-3 text-[12.5px] max-md:w-[240px]">
        <Inspector bodies={src.bodies} views={views} bom={bom} />
        <section className="flex flex-col gap-1.5">
          <H><Ico name="drawing" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Sheet</H>
          <label className="flex items-center justify-between">Draw
            <select data-testid="drw-source" className={sel} value={doc.source ?? 'part'} onChange={(e) => patchDrawing({ source: e.target.value as 'part' | 'assembly', pos: {} })}><option value="part">Part Studio ({partName})</option><option value="assembly" disabled={!asmCount}>Assembly ({asmCount} parts)</option></select>
          </label>
          {doc.source === 'assembly' && (
            <div className="flex flex-col gap-1 rounded-md border border-line p-1.5">
              <label className="flex items-center gap-2"><input type="checkbox" data-testid="drw-bom" checked={doc.bomTable !== false} onChange={(e) => patchDrawing({ bomTable: e.target.checked })} /> Bill of materials table</label>
              <label className="flex items-center justify-between gap-2"><span className="flex items-center gap-2"><input type="checkbox" data-testid="drw-balloons" checked={!!doc.balloons} onChange={(e) => patchDrawing({ balloons: e.target.checked })} /> Item balloons on</span>
                <select className={sel} value={doc.balloonView ?? 'iso'} data-testid="drw-balloon-view" onChange={(e) => patchDrawing({ balloonView: e.target.value as MainView })}>{MAIN_VIEWS.map((k) => <option key={k} value={k}>{k}</option>)}</select>
              </label>
              <label className="flex items-center gap-2"><input type="checkbox" data-testid="drw-exploded" checked={!!doc.exploded} onChange={(e) => patchDrawing({ exploded: e.target.checked })} /> Exploded view</label>
              {doc.exploded && (
                <div className="flex flex-col gap-0.5 pl-4">
                  <label className="flex items-center justify-between gap-2 text-[11.5px] text-muted">
                    <span>Progress</span>
                    <input type="range" min={0} max={1} step={0.05} value={doc.explodeProgress ?? 1} data-testid="drw-explode-progress" onChange={(e) => patchDrawing({ explodeProgress: Number(e.target.value) })} className="min-w-0 flex-1" />
                    <span className="w-8 text-right font-mono">{Math.round((doc.explodeProgress ?? 1) * 100)}%</span>
                  </label>
                  {explodeStepCount === 0 && <span className="text-[11px] text-muted">Add explode steps in Assembly first.</span>}
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[11.5px] text-muted">Format
              <select data-testid="drw-sheet" className={`${sel} text-ink`} value={doc.sheet} onChange={(e) => patchDrawing({ sheet: e.target.value as SheetSize, pos: {} })}>{(Object.keys(SHEETS) as SheetSize[]).map((k) => <option key={k} value={k}>{k}</option>)}</select>
            </label>
            <label className="flex flex-col gap-0.5 text-[11.5px] text-muted">Orientation
              <select data-testid="drw-orientation" className={`${sel} text-ink`} value={doc.orientation ?? 'landscape'} onChange={(e) => patchDrawing({ orientation: e.target.value as SheetOrientation, pos: {} })}>
                <option value="landscape">Landscape</option>
                <option value="portrait">Portrait</option>
              </select>
            </label>
          </div>
          <label className="flex items-center justify-between">Projection
            <select data-testid="drw-proj" className={sel} value={doc.projection} onChange={(e) => patchDrawing({ projection: e.target.value as 'third' | 'first', pos: {} })}><option value="third">Third angle (ANSI)</option><option value="first">First angle (ISO)</option></select>
          </label>
          <label className="flex items-center justify-between">Scale
            <select data-testid="drw-scale" className={sel} value={doc.scale} onChange={(e) => patchDrawing({ scale: Number(e.target.value) })}>{SCALES.map((s) => <option key={s} value={s}>{s === 0 ? `Auto (${scaleLabel(paper.scale)})` : scaleLabel(s)}</option>)}</select>
          </label>
          {Object.keys(doc.pos).length > 0 && <button type="button" className="self-start text-[11.5px] font-bold text-accent-soft" data-testid="drw-reset-pos" onClick={() => patchDrawing({ pos: {} })}>Reset view positions</button>}
        </section>
        <section className="flex flex-col gap-1">
          <H><Ico name="iso" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Views</H>
          {MAIN_VIEWS.map((k) => (
            <label key={k} className="flex items-center gap-2"><input type="checkbox" data-testid={`drw-view-${k}`} checked={!!doc.views[k]} onChange={(e) => patchDrawing({ views: { ...doc.views, [k]: e.target.checked } })} /> {k === 'iso' ? 'Isometric' : `${k[0]!.toUpperCase()}${k.slice(1)}`}</label>
          ))}
          <label className="mt-1 flex items-center gap-2"><input type="checkbox" data-testid="drw-hidden" checked={doc.showHidden} onChange={(e) => patchDrawing({ showHidden: e.target.checked })} /> Hidden lines (dashed)</label>
          <label className="flex items-center gap-2"><input type="checkbox" data-testid="drw-centers" checked={doc.centerMarks} onChange={(e) => patchDrawing({ centerMarks: e.target.checked })} /> Centre marks &amp; centre lines</label>
          <label className="flex items-center gap-2"><input type="checkbox" data-testid="drw-autodims" checked={doc.autoDims} onChange={(e) => patchDrawing({ autoDims: e.target.checked })} /> Overall dimensions</label>
        </section>
        <section className="flex flex-col gap-1.5">
          <H><Ico name="pattable" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Tables</H>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              data-testid="drw-rev-table"
              checked={!!doc.showRevTable}
              onChange={(e) => {
                const checked = e.target.checked;
                if (checked && !revRows.length) {
                  patchDrawing({ showRevTable: true, revisions: [{ rev: doc.revision || 'A', desc: 'INITIAL RELEASE', date: new Date().toISOString().slice(0, 10), by: doc.drawnBy || '' }] });
                } else {
                  patchDrawing({ showRevTable: checked });
                }
              }}
            />
            Revision table
          </label>
          {doc.showRevTable && (
            <div className="flex flex-col gap-1 rounded-md border border-line bg-surface-2 p-1.5" data-testid="drw-rev-editor">
              {revRows.map((r, idx) => (
                <div key={idx} className="flex flex-col gap-1 border-b border-line pb-1 last:border-b-0 last:pb-0">
                  <div className="flex items-center gap-1">
                    <input className={`${sel} w-[38px] font-mono`} value={r.rev} placeholder="A" aria-label="Rev" onChange={(e) => updateRevRow(idx, { rev: e.target.value.toUpperCase() })} />
                    <input className={`${sel} min-w-0 flex-1`} value={r.desc} placeholder="Description" aria-label="Description" onChange={(e) => updateRevRow(idx, { desc: e.target.value })} />
                    <button type="button" aria-label="Remove revision row" onClick={() => patchDrawing({ revisions: revRows.filter((_, i) => i !== idx) })} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name="delete" size={12} /></button>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <input className={`${sel} font-mono text-[11px]`} value={r.date} placeholder="YYYY-MM-DD" aria-label="Date" onChange={(e) => updateRevRow(idx, { date: e.target.value })} />
                    <input className={`${sel} text-[11px]`} value={r.by} placeholder="By" aria-label="By" onChange={(e) => updateRevRow(idx, { by: e.target.value })} />
                  </div>
                </div>
              ))}
              <button type="button" data-testid="drw-rev-add" onClick={addRevRow} className="self-start text-[11.5px] font-bold text-accent-soft hover:underline">+ Add revision</button>
            </div>
          )}
          <label className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <input type="checkbox" data-testid="drw-hole-table" checked={!!doc.showHoleTable} onChange={(e) => patchDrawing({ showHoleTable: e.target.checked })} />
              Hole table
            </span>
            {doc.showHoleTable && (
              <select className={sel} value={doc.holeTableView ?? ''} data-testid="drw-hole-table-view" onChange={(e) => patchDrawing({ holeTableView: (e.target.value || undefined) as MainView | undefined })}>
                <option value="">Auto</option>
                {MAIN_VIEWS.filter((k) => k !== 'iso').map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            )}
          </label>
        </section>
        <section className="flex flex-col gap-1">
          <H><Ico name="section" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Section views ({doc.sections.length})</H>
          <div className="grid grid-cols-3 gap-1">
            {(['front', 'top', 'right'] as const).map((src) => <button key={src} type="button" disabled={!hasBody} data-testid={`drw-add-sec-${src}`} onClick={() => addSection(src)} className="rounded-md border border-line px-1 py-1 text-[11px] font-bold text-muted hover:bg-surface-3 hover:text-ink disabled:opacity-40">+ {src === 'front' ? 'Front' : src === 'top' ? 'Top' : 'Side'}</button>)}
          </div>
          {doc.sections.map((sc) => <button key={sc.id} type="button" onClick={() => useDrawing.setState({ selected: `sec:${sc.id}` })} className="text-left text-[12px] text-muted hover:text-ink">Section {sc.label}-{sc.label} · {sc.source} @ {sc.at.toFixed(1)}</button>)}
          {doc.details.map((d) => <button key={d.id} type="button" onClick={() => useDrawing.setState({ selected: `det:${d.id}` })} className="text-left text-[12px] text-muted hover:text-ink">Detail {d.label} · {d.zoom}×</button>)}
        </section>
        <section className="flex flex-col gap-1.5">
          <H><Ico name="text" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Title block</H>
          <input placeholder={`Title (${partName})`} value={doc.title} onChange={(e) => patchDrawing({ title: e.target.value })} className={sel} data-testid="drw-title" />
          <div className="grid grid-cols-2 gap-1.5">
            <input placeholder="Part number" value={doc.partNo} onChange={(e) => patchDrawing({ partNo: e.target.value })} className={sel} data-testid="drw-partno" />
            <input placeholder="Revision" value={doc.revision} onChange={(e) => patchDrawing({ revision: e.target.value })} className={sel} />
          </div>
          <input placeholder="Drawn by" value={doc.drawnBy} onChange={(e) => patchDrawing({ drawnBy: e.target.value })} className={sel} />
        </section>
        <section className="flex flex-col gap-1">
          <H><Ico name="note" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Annotations</H>
          <ul className="m-0 list-none p-0 text-[12px]" data-testid="drw-dims">
            {doc.dims.map((d) => <li key={d.id}><button type="button" className="w-full truncate text-left text-muted hover:text-ink" onClick={() => useDrawing.setState({ selected: `dim:${d.id}` })}>{d.view.startsWith('sec:') ? 'section' : d.view.startsWith('det:') ? 'detail' : d.view} · <span className="font-mono">{dimText(d)}</span></button></li>)}
            {(doc.sketches ?? []).map((e) => <li key={e.id}><button type="button" className="w-full truncate text-left text-muted hover:text-ink" onClick={() => useDrawing.setState({ selected: `sk:${e.id}` })}>Sketch {e.kind} · <span className="font-mono">{e.dims.map((d) => d.expr).join(', ')}</span></button></li>)}
            {doc.notes.map((n) => (
              <li key={n.id}>
                <button type="button" className="w-full truncate text-left text-muted hover:text-ink" onClick={() => useDrawing.setState({ selected: `note:${n.id}` })}>
                  {n.kind === 'gdt'
                    ? `GD&T · ${n.gdt?.sym}`
                    : n.kind === 'datum'
                      ? `Datum ${n.text}`
                      : n.kind === 'surfaceFinish'
                        ? `Roughness · Ra ${n.surfaceFinish?.ra ?? ''}`
                        : n.kind === 'weld'
                          ? `Weld · ${n.weld?.weldType ?? 'fillet'} ${n.weld?.size ?? ''}`
                          : `Note · ${n.text.split('\n')[0]}`}
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="grid grid-cols-3 gap-1.5">
          <Button className="!min-h-8 text-xs" data-testid="drw-export-pdf" onClick={exportPdf}>PDF</Button>
          <Button className="!min-h-8 text-xs" data-testid="drw-export-dxf" onClick={() => saveBlob(`${file}.dxf`, paperToDxf(paper), 'application/dxf')}>DXF</Button>
          <Button className="!min-h-8 text-xs" data-testid="drw-export-svg" onClick={() => saveBlob(`${file}.svg`, paperToSvg(paper), 'image/svg+xml')}>SVG</Button>
        </section>
      </aside>
      <main className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line bg-surface px-2" role="toolbar" aria-label="Drawing tools">
          <TB t="h" icon="dimension" label="Horizontal" />
          <TB t="v" icon="dimension" label="Vertical" />
          <TB t="aligned" icon="dimension" label="Aligned" />
          <TB t="dia" icon="diameter" label="Diameter" />
          <TB t="rad" icon="radius" label="Radius" />
          <TB t="angle" icon="angle" label="Angle" />
          <TB t="holeCallout" testId="drw-tool-hole" icon="hole" label="Hole" />
          <TB t="ordH" icon="dimension" label="Ord X" />
          <TB t="ordV" icon="dimension" label="Ord Y" />
          <span className="mx-1 h-5 w-px shrink-0 bg-line" />
          <TB t="detail" icon="detail" label="Detail" />
          <TB t="note" icon="note" label="Note" />
          <TB t="gdt" icon="gdt" label="GD&T" />
          <TB t="datum" icon="datum" label="Datum" />
          <TB t="roughness" testId="drw-tool-roughness" icon="analysis" label="Roughness" />
          <TB t="weld" testId="drw-tool-weld" icon="bevel" label="Weld" />
          <span className="mx-1 h-5 w-px shrink-0 bg-line" />
          <TB t="sk-line" icon="line" label="Line" />
          <TB t="sk-circle" icon="circle" label="Circle" />
          <TB t="sk-arc" icon="arc" label="Arc" />
          <button type="button" data-testid="drw-autodim" title="Auto-dimension every view (sizes, holes, hole positions, isometric true lengths)" onClick={autoAll} disabled={!hasBody} className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] font-bold text-muted hover:bg-surface-3 hover:text-ink disabled:opacity-40"><Ico name="autodim" size={15} /> Auto-dim</button>
          <span className="mx-1 h-5 w-px shrink-0 bg-line" />
          <button type="button" title="Undo" aria-label="Undo" onClick={() => useDrawing.getState().undo()} className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"><Ico name="undo" size={16} /></button>
          <button type="button" title="Redo" aria-label="Redo" onClick={() => useDrawing.getState().redo()} className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"><Ico name="redo" size={16} /></button>
          <button type="button" aria-label="Zoom out" onClick={() => useDrawing.setState({ zoom: Math.max(0.3, zoom / 1.25) })} className="rounded-md px-2 py-0.5 font-bold text-muted hover:bg-surface-3">−</button>
          <span className="w-11 shrink-0 text-center font-mono text-[11.5px] text-muted">{Math.round(zoom * 100)}%</span>
          <button type="button" aria-label="Zoom in" onClick={() => useDrawing.setState({ zoom: Math.min(4, zoom * 1.25) })} className="rounded-md px-2 py-0.5 font-bold text-muted hover:bg-surface-3">+</button>
          {busy && <span className="ml-auto shrink-0 rounded-full border border-line px-2 text-[11.5px] text-muted">Projecting…</span>}
        </div>
        {(pickingLeaderFor || tool !== 'none') && (
          <div className="absolute left-3 top-12 z-10 rounded-[9px] border border-line bg-surface/90 px-3 py-1.5 text-[12.5px] text-muted backdrop-blur" data-testid="drw-hint">
            {pickingLeaderFor ? 'Click on the sheet or a view feature to place the leader arrow.' : hint[tool]} Esc stops.
          </div>
        )}
        {tool === 'none' && !pickingLeaderFor && hasBody && <div className="pointer-events-none absolute bottom-11 left-3 z-10 text-[11.5px] text-faint">Drag views, notes or balloons to move them. Click a dimension, note, balloon, section line or detail to edit it.</div>}
        <div className="min-h-0 flex-1 overflow-auto bg-[#2a2433] p-6">
          {hasBody ? <div className="flex min-h-full min-w-full items-center justify-center"><Sheet paper={paper} setLive={setLive} /></div> : <div className="flex h-full items-center justify-center text-muted">Model a part in the Part Studio first.</div>}
        </div>
        <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-t border-line bg-surface px-2 text-[11.5px]" data-testid="drw-sheet-tabs">
          {sheets.map((sh, idx) => {
            const active = idx === activeSheetIdx;
            if (renamingSheet && renamingSheet.index === idx) {
              return (
                <input
                  key={sh.id}
                  autoFocus
                  data-testid="drw-sheet-rename-input"
                  className={`${sel} w-[110px] py-0 text-[11.5px]`}
                  value={renamingSheet.value}
                  onChange={(e) => setRenamingSheet({ index: idx, value: e.target.value })}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitRename();
                    else if (e.key === 'Escape') setRenamingSheet(null);
                  }}
                />
              );
            }
            return (
              <button
                key={sh.id}
                type="button"
                data-testid={`drw-sheet-tab-${idx}`}
                aria-selected={active}
                onClick={() => selectSheet(idx)}
                onDoubleClick={() => setRenamingSheet({ index: idx, value: sh.name })}
                className={`shrink-0 rounded-md px-2.5 py-1 font-bold transition-colors ${active ? 'bg-accent-soft/25 text-ink' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}
              >
                {sh.name}
              </button>
            );
          })}
          <button type="button" data-testid="drw-sheet-add" onClick={() => addSheet()} className="shrink-0 rounded-md border border-line px-2 py-0.5 font-bold text-muted hover:bg-surface-3 hover:text-ink">+ Sheet</button>
          <span className="ml-auto flex shrink-0 items-center gap-1">
            <button type="button" title="Rename sheet" data-testid="drw-sheet-rename" onClick={() => setRenamingSheet({ index: activeSheetIdx, value: sheets[activeSheetIdx]?.name ?? `Sheet ${activeSheetIdx + 1}` })} className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-muted hover:bg-surface-3 hover:text-ink"><Ico name="rename" size={13} /> Rename</button>
            <button type="button" title="Duplicate sheet" data-testid="drw-sheet-dup" onClick={() => duplicateSheet(activeSheetIdx)} className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-muted hover:bg-surface-3 hover:text-ink"><Ico name="duplicate" size={13} /> Duplicate</button>
            <button type="button" title="Delete sheet" data-testid="drw-sheet-del" disabled={sheets.length <= 1} onClick={() => deleteSheet(activeSheetIdx)} className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-muted hover:bg-surface-3 hover:text-ink disabled:opacity-40"><Ico name="delete" size={13} /> Delete</button>
          </span>
        </div>
      </main>
    </div>
  );
}

void viewBasis;
