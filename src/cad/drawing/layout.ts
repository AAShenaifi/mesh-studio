import { viewBasis, type ViewResult, type Seg2, type ViewKind } from './project';
import { solveSketch } from './dsketch';
import { holeTableEntries } from './extras';
import {
  MAIN_VIEWS,
  sheetDims,
  type Detail,
  type Dim,
  type DrawingDoc,
  type GdtSpec,
  type GdtSym,
  type Layer,
  type LineStyle,
  type MainView,
  type Note,
  type PArc,
  type Paper,
  type PCircle,
  type Placed,
  type PLine,
  type PText,
  type PTri,
  type ViewKey,
  type DSketch,
} from './types';

const STD = [10, 5, 4, 2.5, 2, 1, 0.5, 0.4, 0.25, 0.2, 0.1, 0.05, 0.02, 0.01];
export const scaleLabel = (s: number) => (s >= 1 ? `${+s.toFixed(2)}:1` : `1:${+(1 / s).toFixed(2)}`);
export const fmt = (v: number) => (Math.round(v * 100) / 100).toString();

export interface Meta {
  name: string;
  material: string;
  mass: string;
  date: string;
  /** Part studio variables (parametric drawing sketches). */
  vars?: Record<string, number>;
  /** Assembly drawings: BOM rows and the balloon attach points (view mm), linked by item number. */
  bom?: Array<{ item: number; name: string; qty: number; material: string; mass: string }>;
  balloons?: Array<{ view: ViewKey; item: number; at: [number, number] }>;
  /** From the part's release card (Cloud ▸ Release): win over the drawing's own fields. */
  partNo?: string;
  revision?: string;
  description?: string;
  /** Multi-sheet title block indicators (0-based index and total sheet count). */
  sheetIndex?: number;
  sheetCount?: number;
}

type Brk = NonNullable<Placed['brk']>;
/** View coordinate with the break bands squeezed to their gaps. */
export function squeeze(q: number, brk: Brk | undefined, dir: 'x' | 'y'): number {
  if (!brk) return q;
  let c = q;
  for (const b of brk) {
    if (b.dir !== dir || b.b <= b.a) continue;
    if (q >= b.b) c -= b.b - b.a - b.gapM;
    else if (q > b.a) c -= (q - b.a) * (1 - b.gapM / (b.b - b.a));
  }
  return c;
}
/** View coordinate from a squeezed view coordinate (inverse of squeeze). */
export function unsqueeze(sq: number, brk: Brk | undefined, dir: 'x' | 'y'): number {
  if (!brk) return sq;
  const list = brk.filter((b) => b.dir === dir && b.b > b.a).sort((p, q) => p.a - q.a);
  let shift = 0;
  for (const b of list) {
    const sa = b.a - shift;
    const sb = sa + b.gapM;
    if (sq <= sa) return sq + shift;
    if (sq < sb) return b.a + (b.gapM > 1e-12 ? ((sq - sa) / b.gapM) * (b.b - b.a) : 0);
    shift += b.b - b.a - b.gapM;
  }
  return sq + shift;
}
/** Breaks that apply to a view: its own, or (sections) the ones inherited from the broken view. */
export function breaksFor(doc: DrawingDoc, key: ViewKey, s: number): Brk | undefined {
  const all = doc.breaks ?? [];
  let out: Brk = [];
  if (key !== 'iso' && MAIN_VIEWS.includes(key as MainView)) out = all.filter((b) => b.view === key).map((b) => ({ dir: b.dir, a: b.a, b: b.b, gapM: b.gap / s }));
  else if (key.startsWith('sec:')) {
    const sec = doc.sections.find((x) => `sec:${x.id}` === key);
    if (sec?.breaks) for (const id of sec.breaks) {
      const b = all.find((x) => x.id === id);
      if (!b) continue;
      const src = viewBasis(b.view as ViewKind), dst = viewBasis(sec.source as ViewKind);
      const w = b.dir === 'x' ? src.u : src.v;
      for (const [dir, axis] of [['x', dst.u], ['y', dst.v]] as const) {
        const d = axis.dot(w);
        if (Math.abs(d) > 0.99) out.push(d > 0 ? { dir, a: b.a, b: b.b, gapM: b.gap / s } : { dir, a: -b.b, b: -b.a, gapM: b.gap / s });
      }
    }
  }
  return out.length ? out : undefined;
}


const MARGIN = 10, GAP = 26, TB_W = 150, TB_H = 40;

interface Out { lines: PLine[]; texts: PText[]; tris: PTri[]; circles: PCircle[]; arcs: PArc[] }

/** Paper position of a view point. */
export const toPaper = (pv: Pick<Placed, 'cx' | 'cy' | 'mx' | 'my' | 's' | 'brk'>, q: readonly [number, number]): [number, number] => [pv.cx + (squeeze(q[0], pv.brk, 'x') - pv.mx) * pv.s, pv.cy - (squeeze(q[1], pv.brk, 'y') - pv.my) * pv.s];
/** View position (model mm) of a paper point (inverse of toPaper). */
export const fromPaper = (pv: Pick<Placed, 'cx' | 'cy' | 'mx' | 'my' | 's' | 'brk'>, p: readonly [number, number]): [number, number] => [
  unsqueeze(pv.mx + (p[0] - pv.cx) / pv.s, pv.brk, 'x'),
  unsqueeze(pv.my - (p[1] - pv.cy) / pv.s, pv.brk, 'y'),
];

const sectionToward = { front: 'front', top: 'top', right: 'right' } as const;

/** Orthographic grid cell [col (0..3), row (0..2)] for each main view in third- or first-angle projection. */
function gridCell(k: MainView, third: boolean): [number, number] {
  if (third) {
    switch (k) {
      case 'left': return [0, 1];
      case 'top': return [1, 0];
      case 'front': return [1, 1];
      case 'bottom': return [1, 2];
      case 'iso': return [2, 0];
      case 'right': return [2, 1];
      case 'back': return [3, 1];
    }
  }
  switch (k) {
    case 'right': return [0, 1];
    case 'iso': return [0, 2];
    case 'bottom': return [1, 0];
    case 'front': return [1, 1];
    case 'top': return [1, 2];
    case 'left': return [2, 1];
    case 'back': return [3, 1];
  }
}

/** Lays the views out on the sheet and draws frame, title block, lines, annotations and dimensions. */
export function layoutSheet(doc: DrawingDoc, views: Partial<Record<ViewKey, ViewResult>>, meta: Meta, live?: Record<ViewKey, [number, number]>): Paper {
  if (doc.scale) return layoutAt(doc, views, meta, doc.scale, live)!;
  // the largest standard scale where every view finds a place
  const [W, H] = sheetDims(doc.sheet, doc.orientation);
  const third = doc.projection === 'third';
  const colW = [0, 0, 0, 0], rowH = [0, 0, 0];
  for (const k of MAIN_VIEWS) {
    const v = views[k];
    if (!doc.views[k] || !v || !(v.segs.length || v.cut.length)) continue;
    const [c, r] = gridCell(k, third);
    colW[c] = Math.max(colW[c]!, v.max[0] - v.min[0]);
    rowH[r] = Math.max(rowH[r]!, v.max[1] - v.min[1]);
  }
  const activeCols = colW.filter((x) => x > 0).length || 1;
  const activeRows = rowH.filter((x) => x > 0).length || 1;
  const sumW = colW.reduce((a, b) => a + b, 0);
  const sumH = rowH.reduce((a, b) => a + b, 0);
  const availW = Math.max(10, W - 2 * MARGIN - GAP * (activeCols + 1));
  const availH = Math.max(10, H - 2 * MARGIN - TB_H - GAP * (activeRows + 1));
  const fit = Math.min(availW / Math.max(1e-6, sumW), availH / Math.max(1e-6, sumH));
  const start = STD.findIndex((x) => x <= fit);
  for (let i = Math.max(0, start); i < STD.length; i++) {
    const p = layoutAt(doc, views, meta, STD[i]!, live, true);
    if (p) return p;
  }
  return layoutAt(doc, views, meta, STD[STD.length - 1]!, live)!;
}

function layoutAt(doc: DrawingDoc, views: Partial<Record<ViewKey, ViewResult>>, meta: Meta, s: number, live?: Record<ViewKey, [number, number]>, strict = false): Paper | null {
  const [W, H] = sheetDims(doc.sheet, doc.orientation);
  const out: Out = { lines: [], texts: [], tris: [], circles: [], arcs: [] };
  const { lines, texts } = out;
  const fx0 = MARGIN, fy0 = MARGIN, fx1 = W - MARGIN, fy1 = H - MARGIN;
  for (const [a, b, c, d] of [[fx0, fy0, fx1, fy0], [fx1, fy0, fx1, fy1], [fx1, fy1, fx0, fy1], [fx0, fy1, fx0, fy0]] as const) lines.push({ x1: a, y1: b, x2: c, y2: d, w: 0.5, layer: 'frame' });
  // zone marks along the border
  const zones = Math.round((fx1 - fx0) / 50);
  for (let i = 1; i < zones; i++) {
    const x = fx0 + ((fx1 - fx0) * i) / zones;
    lines.push({ x1: x, y1: fy0, x2: x, y2: fy0 + 2.5, w: 0.25, layer: 'frame' }, { x1: x, y1: fy1, x2: x, y2: fy1 - 2.5, w: 0.25, layer: 'frame' });
  }

  const pos = { ...doc.pos, ...(live ?? {}) };
  const ok = (v?: ViewResult) => !!v && (v.segs.length > 0 || v.cut.length > 0);
  const brkOf: Record<string, Brk | undefined> = {};
  for (const k of Object.keys(views)) brkOf[k] = breaksFor(doc, k, s);
  const half = (v?: ViewResult, key?: string): [number, number] => {
    if (!ok(v)) return [0, 0];
    const b = key ? brkOf[key] : undefined;
    return [((squeeze(v!.max[0], b, 'x') - squeeze(v!.min[0], b, 'x')) * s) / 2, ((squeeze(v!.max[1], b, 'y') - squeeze(v!.min[1], b, 'y')) * s) / 2];
  };
  const mid = (v: ViewResult, key: string): [number, number] => { const b = brkOf[key]; return [(squeeze(v.min[0], b, 'x') + squeeze(v.max[0], b, 'x')) / 2, (squeeze(v.min[1], b, 'y') + squeeze(v.max[1], b, 'y')) / 2]; };
  const third = doc.projection === 'third';
  const colW = [0, 0, 0, 0], rowH = [0, 0, 0];
  for (const k of MAIN_VIEWS) {
    const v = views[k];
    if (!ok(v) || !doc.views[k]) continue;
    const [hw, hh] = half(v, k);
    const [c, r] = gridCell(k, third);
    colW[c] = Math.max(colW[c]!, hw * 2);
    rowH[r] = Math.max(rowH[r]!, hh * 2);
  }
  const colX = [0, 0, 0, 0], rowY = [0, 0, 0];
  let curX = fx0 + GAP;
  for (let c = 0; c < 4; c++) if (colW[c]! > 0) { colX[c] = curX + colW[c]! / 2; curX += colW[c]! + GAP; }
  let curY = fy0 + GAP;
  for (let r = 0; r < 3; r++) if (rowH[r]! > 0) { rowY[r] = curY + rowH[r]! / 2; curY += rowH[r]! + GAP; }
  const filterBrk = (v: ViewResult, brk?: Brk) => {
    if (!brk) return { snaps: v.snaps, snaps3: v.snaps3, circles: v.circles };
    const snaps: Array<[number, number]> = [];
    const snaps3: Array<[number, number, number] | null> = [];
    v.snaps.forEach((pt, i) => {
      if (!inBand(brk, pt[0], pt[1])) { snaps.push(pt); snaps3.push(v.snaps3?.[i] ?? null); }
    });
    return { snaps, snaps3: v.snaps3 ? snaps3 : undefined, circles: v.circles.filter((c) => !inBand(brk, c.x, c.y)) };
  };
  const placed: Placed[] = [];
  const occupied: Array<[number, number, number, number]> = [[fx1 - TB_W - 4, fy1 - TB_H - 4, fx1, fy1]];
  for (const k of MAIN_VIEWS) {
    const v = views[k];
    if (!ok(v) || !doc.views[k]) continue;
    const [c, r] = gridCell(k, third);
    const [cx, cy] = pos[k] ?? [colX[c]!, rowY[r]!];
    const [hw, hh] = half(v, k);
    const [mx, my] = mid(v!, k);
    const brk = brkOf[k];
    const f = filterBrk(v!, brk);
    placed.push({ key: k, kind: 'main', cx, cy, mx, my, s, hw, hh, snaps: f.snaps, snaps3: f.snaps3, circles: f.circles, brk });
    occupied.push([cx - hw - 14, cy - hh - 14, cx + hw + 14, cy + hh + 18]);
  }
  if (strict) {
    // the main grid has to stay inside the frame and clear of the title block
    for (const p of placed) {
      if (p.cx - p.hw < fx0 + 2 || p.cx + p.hw > fx1 - 2 || p.cy - p.hh < fy0 + 2 || p.cy + p.hh > fy1 - 2) return null;
      if (!doc.pos[p.key] && p.cx + p.hw > fx1 - TB_W && p.cy + p.hh > fy1 - TB_H - 6) return null;
    }
  }
  // BOM table above the title block (assembly drawings)
  const bomRows = doc.bomTable !== false && meta.bom?.length ? meta.bom : null;
  const BOM_H = 6, bomTop = fy1 - TB_H - 6 - (bomRows ? (bomRows.length + 1) * BOM_H : 0);
  if (bomRows) occupied.push([fx1 - TB_W - 4, bomTop - 4, fx1, fy1]);
  if (bomRows && strict && placed.some((p) => !doc.pos[p.key] && p.cx + p.hw > fx1 - TB_W - 4 && p.cy + p.hh + 16 > bomTop - 4)) return null;

  // Revision table footprint in top-right corner
  const revRows = doc.showRevTable
    ? (doc.revisions && doc.revisions.length ? doc.revisions : [{ rev: meta.revision || doc.revision || 'A', desc: 'INITIAL RELEASE', date: meta.date, by: doc.drawnBy || '—' }])
    : null;
  const REV_W = Math.min(120, Math.max(84, (fx1 - fx0) * 0.45));
  const REV_ROW_H = 5.5;
  const revH = revRows ? 5 + (revRows.length + 1) * REV_ROW_H : 0;
  if (revRows) occupied.push([fx1 - REV_W - 4, fy0, fx1, fy0 + revH + 4]);

  // Hole table footprint above the title block (or above BOM table)
  const holeTargetPv = doc.showHoleTable ? pickHoleTableView(doc, placed) : undefined;
  const holeTargetView = holeTargetPv ? views[holeTargetPv.key] : undefined;
  const holeEntries = holeTargetPv && holeTargetView ? holeTableEntries({ min: holeTargetView.min, circles: holeTargetPv.circles }) : null;
  const HT_W = Math.min(TB_W, fx1 - fx0);
  const HT_ROW_H = 5.5;
  const htBottom = bomRows ? bomTop - 4 : fy1 - TB_H - 6;
  const htRowCount = doc.showHoleTable ? Math.max(1, holeEntries?.length ?? 0) : 0;
  const htTop = htBottom - (doc.showHoleTable ? (htRowCount + 2) * HT_ROW_H : 0);
  if (doc.showHoleTable) occupied.push([fx1 - HT_W - 4, htTop - 4, fx1, htBottom]);

  // free space for sections and details
  const freeSpot = (hw: number, hh: number): [number, number] | null => {
    for (let y = fy0 + hh + 12; y + hh + 14 < fy1; y += 4) {
      for (let x = fx0 + hw + 12; x + hw + 8 < fx1; x += 4) {
        const r: [number, number, number, number] = [x - hw - 12, y - hh - 12, x + hw + 12, y + hh + 16];
        if (!occupied.some((o) => r[0] < o[2] && r[2] > o[0] && r[1] < o[3] && r[3] > o[1])) return [x, y];
      }
    }
    return null;
  };
  for (const sec of doc.sections) {
    const key = `sec:${sec.id}`;
    const v = views[key];
    if (!ok(v)) continue;
    const [hw, hh] = half(v, key);
    const at = pos[key] ?? freeSpot(hw, hh);
    if (!at) { if (strict) return null; continue; }
    const [mx, my] = mid(v!, key);
    const brk = brkOf[key];
    const f = filterBrk(v!, brk);
    placed.push({ key, kind: 'sec', cx: at[0], cy: at[1], mx, my, s, hw, hh, snaps: f.snaps, circles: f.circles, brk });
    occupied.push([at[0] - hw - 12, at[1] - hh - 12, at[0] + hw + 12, at[1] + hh + 16]);
  }
  for (const det of doc.details) {
    const key = `det:${det.id}`;
    const hw = det.r * s * det.zoom, hh = hw;
    const at = pos[key] ?? freeSpot(hw, hh);
    if (!at) { if (strict) return null; continue; }
    const src = views[det.source];
    const detSnaps: Array<[number, number]> = [];
    const detSnaps3: Array<[number, number, number] | null> = [];
    const detCircles: Placed['circles'] = [];
    if (src) {
      const rLim = det.r + 1e-6;
      src.snaps.forEach((pt, i) => {
        if (Math.hypot(pt[0] - det.cx, pt[1] - det.cy) <= rLim) {
          detSnaps.push(pt);
          detSnaps3.push(src.snaps3?.[i] ?? null);
        }
      });
      for (const c of src.circles) {
        if (Math.hypot(c.x - det.cx, c.y - det.cy) <= rLim) detCircles.push(c);
      }
    }
    placed.push({ key, kind: 'det', cx: at[0], cy: at[1], mx: det.cx, my: det.cy, s: s * det.zoom, hw, hh, snaps: detSnaps, snaps3: src?.snaps3 ? detSnaps3 : undefined, circles: detCircles });
    occupied.push([at[0] - hw - 12, at[1] - hh - 12, at[0] + hw + 12, at[1] + hh + 16]);
  }

  // geometry
  for (const pv of placed) {
    if (pv.kind === 'det') continue;
    const v = views[pv.key]!;
    const isSec = pv.kind === 'sec';
    const showHid = doc.showHidden && !isSec;
    const segs = pv.brk ? v.segs.flatMap((g) => cutBreaks(g, pv.brk!)) : v.segs;
    const skipSegIdx = pv.key !== 'iso' ? emitProjectedCircles(out, pv, segs, showHid) : undefined;
    drawSegs(out, pv, segs, showHid, pv.key, skipSegIdx);
    if (pv.brk) breakLines(out, pv);
    if (isSec) hatch(out, pv, v.cut);
    if (doc.centerMarks && pv.key !== 'iso') centerMarks(out, pv, pv.brk ? { ...v, circles: v.circles.filter((c) => !inBand(pv.brk!, c.x, c.y)) } : v);
    const label = pv.kind === 'main' ? (pv.key === 'iso' ? 'ISOMETRIC' : `${pv.brk ? 'BROKEN ' : ''}${pv.key.toUpperCase()} VIEW`) : `SECTION ${doc.sections.find((x) => `sec:${x.id}` === pv.key)?.label}-${doc.sections.find((x) => `sec:${x.id}` === pv.key)?.label}`;
    texts.push({ x: pv.cx, y: pv.cy + pv.hh + 13, size: 3, text: label, anchor: 'middle', layer: 'frame', bold: pv.kind !== 'main' });
  }
  // detail views: lines of the source clipped to the circle, magnified
  for (const det of doc.details) {
    const pv = placed.find((p) => p.key === `det:${det.id}`);
    const src = views[det.source];
    const spv = placed.find((p) => p.key === det.source);
    if (!pv || !src || !spv) continue;
    const segs: Seg2[] = [];
    for (const g of src.segs) {
      const c = clipToCircle(g, det.cx, det.cy, det.r);
      if (c) segs.push(c);
    }
    drawSegs(out, pv, segs, doc.showHidden && spv.kind !== 'sec', pv.key);
    if (spv.kind === 'sec') hatch(out, pv, src.cut, [det.cx, det.cy, det.r]);
    if (doc.centerMarks && det.source !== 'iso') centerMarks(out, pv, { ...src, circles: pv.circles, axes: src.axes }, [det.cx, det.cy, det.r]);
    circlePoly(out, pv.cx, pv.cy, det.r * pv.s, 0.25, 'center', 'frame', pv.key);
    texts.push({ x: pv.cx, y: pv.cy + pv.hh + 8, size: 3, text: `DETAIL ${det.label} (${scaleLabel(pv.s)})`, anchor: 'middle', layer: 'frame', bold: true });
    // circle + label on the source view
    const [sx, sy] = toPaper(spv, [det.cx, det.cy]);
    const sr = det.r * spv.s;
    circlePoly(out, sx, sy, sr, 0.35, 'solid', 'frame', `detsrc:${det.id}`);
    texts.push({ x: sx + sr * 0.75 + 1.5, y: sy - sr * 0.75 - 1, size: 3.5, text: det.label, anchor: 'start', layer: 'frame', bold: true, owner: `detsrc:${det.id}` });
  }
  // cutting-plane lines on the reference view
  const cuts: Paper['cuts'] = [];
  for (const sec of doc.sections) {
    const ref = placed.find((p) => p.key === (sec.source === 'front' ? 'top' : 'front'));
    const v = ref ? views[ref.key] : undefined;
    if (!ref || !v) continue;
    // line ends a bit outside the view, arrows show the direction of sight
    let a: [number, number], b: [number, number], sight: [number, number];
    if (sec.source === 'front') { a = toPaper(ref, [v.min[0], sec.at]); b = toPaper(ref, [v.max[0], sec.at]); a[0] -= 6; b[0] += 6; sight = [0, -1]; }
    else if (sec.source === 'top') { a = toPaper(ref, [v.min[0], sec.at]); b = toPaper(ref, [v.max[0], sec.at]); a[0] -= 6; b[0] += 6; sight = [0, 1]; }
    else { a = toPaper(ref, [sec.at, v.min[1]]); b = toPaper(ref, [sec.at, v.max[1]]); a[1] += 6; b[1] -= 6; sight = [-1, 0]; }
    lines.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], w: 0.5, style: 'center', layer: 'center', owner: `cut:${sec.id}` });
    for (const e of [a, b]) {
      const tip: [number, number] = [e[0] + sight[0] * 6, e[1] + sight[1] * 6];
      lines.push({ x1: e[0], y1: e[1], x2: tip[0], y2: tip[1], w: 0.5, layer: 'dim' });
      arrow(out.tris, tip[0], tip[1], sight[0], sight[1], 3.2, 1.1);
      texts.push({ x: tip[0] + sight[0] * 3, y: tip[1] + sight[1] * 3 + (sight[1] >= 0 ? 3 : -1), size: 4, text: sec.label, anchor: 'middle', layer: 'frame', bold: true });
    }
    cuts.push({ id: sec.id, x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
    void sectionToward;
  }

  // dimensions
  const all: Dim[] = [...doc.dims];
  if (doc.autoDims) {
    const f = views.front, t = views.top, r = views.right;
    const has = (k: string) => placed.some((p) => p.key === k);
    if (ok(f) && has('front')) {
      all.push({ id: 'auto-fw', view: 'front', a: [f!.min[0], f!.min[1]], b: [f!.max[0], f!.min[1]], kind: 'h', off: 9, auto: true });
      all.push({ id: 'auto-fh', view: 'front', a: [f!.min[0], f!.min[1]], b: [f!.min[0], f!.max[1]], kind: 'v', off: 9, auto: true });
    }
    if (ok(t) && has('top')) all.push({ id: 'auto-td', view: 'top', a: [t!.min[0], t!.min[1]], b: [t!.min[0], t!.max[1]], kind: 'v', off: 9, auto: true });
    else if (ok(r) && has('right')) all.push({ id: 'auto-rd', view: 'right', a: [r!.min[0], r!.min[1]], b: [r!.max[0], r!.min[1]], kind: 'h', off: 9, auto: true });
  }
  for (const d of all) {
    const pv = placed.find((p) => p.key === d.view);
    if (pv) drawDim(d, pv, out);
  }
  for (const n of doc.notes) drawNote(out, n, pos[`note:${n.id}`], pos[`anchor:${n.id}`]);
  for (const e of doc.sketches ?? []) drawSketch(out, e, placed, meta.vars ?? {}, H);
  if (doc.balloons && meta.balloons?.length) drawBalloons(out, placed, meta.balloons, doc.balloonOffsets, live);

  // Hole table + view leader tags
  if (doc.showHoleTable) {
    drawHoleTable(out, fx1 - HT_W, htTop, HT_W, HT_ROW_H, holeTargetPv, holeEntries ?? []);
  }

  // Revision table (top-right corner)
  if (revRows) {
    drawRevisionTable(out, fx1 - REV_W, fy0, REV_W, REV_ROW_H, revRows);
  }

  // BOM table above the title block
  if (bomRows) {
    const x0 = fx1 - TB_W, cols = [x0, x0 + 14, x0 + 92, x0 + 106, fx1];
    const L = (a: number, b: number, c: number, e: number) => lines.push({ x1: a, y1: b, x2: c, y2: e, w: 0.3, layer: 'frame', owner: 'bom' });
    const rows = bomRows.length + 1;
    for (let r = 0; r <= rows; r++) L(x0, bomTop + r * BOM_H, fx1, bomTop + r * BOM_H);
    for (const c of cols) L(c, bomTop, c, bomTop + rows * BOM_H);
    const T = (x: number, y: number, t: string, bold = false, anchor: PText['anchor'] = 'start') => texts.push({ x, y, size: 2.6, text: t, anchor, bold, layer: 'frame', owner: 'bom' });
    T(cols[0]! + 7, bomTop + 4.2, 'ITEM', true, 'middle'); T(cols[1]! + 2, bomTop + 4.2, 'PART', true); T(cols[2]! + 7, bomTop + 4.2, 'QTY', true, 'middle'); T(cols[3]! + 2, bomTop + 4.2, 'MATERIAL / MASS', true);
    bomRows.forEach((r, i) => {
      const y = bomTop + (i + 1) * BOM_H + 4.2;
      T(cols[0]! + 7, y, String(r.item), false, 'middle'); T(cols[1]! + 2, y, r.name.slice(0, 30)); T(cols[2]! + 7, y, String(r.qty), false, 'middle'); T(cols[3]! + 2, y, `${r.material.slice(0, 12)} ${r.mass}`.slice(0, 18));
    });
  }

  // title block
  const sheetCount = meta.sheetCount ?? Math.max(1, doc.sheets?.length ?? 1);
  const sheetNum = (meta.sheetIndex ?? (doc.sheets?.length ? Math.min(Math.max(0, doc.activeSheet ?? 0), sheetCount - 1) : 0)) + 1;
  const tx0 = fx1 - TB_W, ty0 = fy1 - TB_H;
  const L = (a: number, b: number, c: number, e: number) => lines.push({ x1: a, y1: b, x2: c, y2: e, w: 0.35, layer: 'frame' });
  L(tx0, ty0, fx1, ty0); L(tx0, ty0, tx0, fy1);
  L(tx0, ty0 + 15, fx1, ty0 + 15); L(tx0, ty0 + 25, fx1, ty0 + 25); L(tx0 + 110, ty0, tx0 + 110, ty0 + 15);
  L(tx0 + 62, ty0 + 15, tx0 + 62, fy1); L(tx0 + 92, ty0 + 15, tx0 + 92, fy1); L(tx0 + 122, ty0 + 15, tx0 + 122, fy1);
  // split UNITS / SHEET cell horizontally
  L(tx0 + 92, ty0 + 32.5, tx0 + 122, ty0 + 32.5);
  const T = (x: number, y: number, size: number, text: string, bold = false) => texts.push({ x, y, size, text, anchor: 'start', bold, layer: 'frame' });
  T(tx0 + 2.5, ty0 + 4.5, 2, 'TITLE');
  T(tx0 + 2.5, ty0 + 12, 5, (doc.title || meta.description || meta.name).slice(0, 32), true);
  T(tx0 + 112, ty0 + 4.5, 2, 'PART NO.'); T(tx0 + 112, ty0 + 11.5, 3, (meta.partNo || doc.partNo || '—').slice(0, 14));
  T(tx0 + 2.5, ty0 + 18.5, 2, 'MATERIAL'); T(tx0 + 2.5, ty0 + 23, 3, meta.material.slice(0, 26));
  T(tx0 + 64, ty0 + 18.5, 2, 'MASS'); T(tx0 + 64, ty0 + 23, 3, meta.mass);
  T(tx0 + 94, ty0 + 18.5, 2, 'SCALE'); T(tx0 + 94, ty0 + 23, 3, scaleLabel(s), true);
  T(tx0 + 124, ty0 + 18.5, 2, 'REV'); T(tx0 + 124, ty0 + 23, 3, (meta.revision || doc.revision || '—').slice(0, 6), true);
  T(tx0 + 2.5, ty0 + 28.5, 2, 'DRAWN'); T(tx0 + 2.5, ty0 + 34, 3, (doc.drawnBy || '—').slice(0, 24));
  T(tx0 + 64, ty0 + 28.5, 2, 'DATE'); T(tx0 + 64, ty0 + 34, 3, meta.date);
  T(tx0 + 94, ty0 + 28.2, 1.8, 'UNITS'); T(tx0 + 94, ty0 + 31.4, 2.6, 'mm');
  T(tx0 + 94, ty0 + 37.5, 2.4, `SHEET ${sheetNum} OF ${sheetCount}`, true);
  T(tx0 + 124, ty0 + 28.5, 2, doc.projection === 'third' ? 'PROJ. 3RD ANGLE' : 'PROJ. 1ST ANGLE');
  projSymbol(out, tx0 + 136, ty0 + 34.5, doc.projection);
  T(tx0 + 2.5, ty0 - 2, 2.2, 'UNLESS OTHERWISE STATED: DIMENSIONS IN mm, TOLERANCES ±0.1, ANGLES ±0.5°');
  return { w: W, h: H, ...out, placed, scale: s, cuts };
}

// ------------------------------------------------------------------ tables

function pickHoleTableView(doc: DrawingDoc, placed: Placed[]): Placed | undefined {
  if (doc.holeTableView && doc.holeTableView !== 'iso') {
    const exact = placed.find((p) => p.key === doc.holeTableView);
    if (exact) return exact;
  }
  const withHoles = placed.find((p) => p.kind === 'main' && p.key !== 'iso' && p.circles.some((c) => c.hole));
  if (withHoles) return withHoles;
  return placed.find((p) => p.kind === 'main' && p.key !== 'iso');
}

function drawRevisionTable(out: Out, x0: number, y0: number, width: number, rowH: number, rows: Array<{ rev: string; desc: string; date: string; by: string }>) {
  const owner = 'revtable';
  const x1 = x0 + width;
  const cols = [x0, x0 + 14, x1 - 46, x1 - 22, x1];
  const bannerH = 5;
  const totalH = bannerH + (rows.length + 1) * rowH;
  const L = (a: number, b: number, c: number, d: number, w = 0.3) => out.lines.push({ x1: a, y1: b, x2: c, y2: d, w, layer: 'frame', owner });
  const T = (x: number, y: number, text: string, bold = false, anchor: PText['anchor'] = 'start', size = 2.4) => out.texts.push({ x, y, size, text, anchor, bold, layer: 'frame', owner });

  // outer frame & banner
  L(x0, y0, x1, y0, 0.35);
  L(x0, y0 + bannerH, x1, y0 + bannerH, 0.3);
  L(x0, y0, x0, y0 + totalH, 0.35);
  L(x1, y0, x1, y0 + totalH, 0.35);
  T(x0 + width / 2, y0 + 3.6, 'REVISIONS', true, 'middle', 2.5);

  const hdrTop = y0 + bannerH;
  for (let r = 1; r <= rows.length + 1; r++) L(x0, hdrTop + r * rowH, x1, hdrTop + r * rowH, r === rows.length + 1 ? 0.35 : 0.25);
  for (let c = 1; c < cols.length - 1; c++) L(cols[c]!, hdrTop, cols[c]!, y0 + totalH, 0.25);

  const hdrY = hdrTop + rowH * 0.72;
  T(cols[0]! + 7, hdrY, 'REV', true, 'middle', 2.2);
  T(cols[1]! + 2, hdrY, 'DESCRIPTION', true, 'start', 2.2);
  T(cols[2]! + 12, hdrY, 'DATE', true, 'middle', 2.2);
  T(cols[3]! + 11, hdrY, 'BY', true, 'middle', 2.2);

  const descMaxChars = Math.max(12, Math.floor((cols[2]! - cols[1]! - 3) / 1.4));
  rows.forEach((row, i) => {
    const ry = hdrTop + (i + 1) * rowH + rowH * 0.72;
    T(cols[0]! + 7, ry, (row.rev || '—').slice(0, 5), true, 'middle', 2.3);
    T(cols[1]! + 2, ry, (row.desc || '').slice(0, descMaxChars), false, 'start', 2.3);
    T(cols[2]! + 12, ry, (row.date || '').slice(0, 12), false, 'middle', 2.2);
    T(cols[3]! + 11, ry, (row.by || '—').slice(0, 10), false, 'middle', 2.2);
  });
}

function drawHoleTable(
  out: Out,
  x0: number,
  y0: number,
  width: number,
  rowH: number,
  pv: Placed | undefined,
  entries: ReturnType<typeof holeTableEntries>,
) {
  const owner = 'holetable';
  const x1 = x0 + width;
  const cols = [x0, x0 + 20, x0 + 56, x0 + 92, x1];
  const dataCount = Math.max(1, entries.length);
  const totalH = (dataCount + 2) * rowH;
  const L = (a: number, b: number, c: number, d: number, w = 0.3) => out.lines.push({ x1: a, y1: b, x2: c, y2: d, w, layer: 'frame', owner });
  const T = (x: number, y: number, text: string, bold = false, anchor: PText['anchor'] = 'start', size = 2.4) => out.texts.push({ x, y, size, text, anchor, bold, layer: 'frame', owner });

  // outer border + rows
  L(x0, y0, x1, y0, 0.35);
  L(x0, y0, x0, y0 + totalH, 0.35);
  L(x1, y0, x1, y0 + totalH, 0.35);
  for (let r = 1; r <= dataCount + 2; r++) L(x0, y0 + r * rowH, x1, y0 + r * rowH, r === dataCount + 2 ? 0.35 : 0.25);
  for (let c = 1; c < cols.length - 1; c++) L(cols[c]!, y0 + rowH, cols[c]!, y0 + totalH, 0.25);

  const viewTitle = pv ? `HOLE TABLE (${pv.key.toUpperCase()} VIEW)` : 'HOLE TABLE';
  T(x0 + width / 2, y0 + rowH * 0.72, viewTitle, true, 'middle', 2.5);

  const hdrY = y0 + rowH + rowH * 0.72;
  T(cols[0]! + 10, hdrY, 'TAG', true, 'middle', 2.2);
  T(cols[1]! + 18, hdrY, 'X (mm)', true, 'middle', 2.2);
  T(cols[2]! + 18, hdrY, 'Y (mm)', true, 'middle', 2.2);
  T(cols[3]! + 2, hdrY, 'SIZE Ø', true, 'start', 2.2);

  if (entries.length === 0) {
    T(x0 + width / 2, y0 + 2 * rowH + rowH * 0.72, 'No holes detected in selected view', false, 'middle', 2.2);
    return;
  }

  // Draw table rows
  entries.forEach((h, i) => {
    const ry = y0 + (i + 2) * rowH + rowH * 0.72;
    T(cols[0]! + 10, ry, h.tag, true, 'middle', 2.4);
    T(cols[1]! + 18, ry, fmt(h.x), false, 'middle', 2.3);
    T(cols[2]! + 18, ry, fmt(h.y), false, 'middle', 2.3);
    T(cols[3]! + 2, ry, `Ø${fmt(h.dia)}`, false, 'start', 2.3);
  });

  // Draw leader tags (A1, A2…) on the target view
  if (!pv) return;
  const usedTagPts: Array<[number, number]> = [];
  for (const h of entries) {
    const [cx, cy] = toPaper(pv, [h.cx, h.cy]);
    const pr = h.r * pv.s;
    let dx = cx - pv.cx, dy = cy - pv.cy;
    const dl = Math.hypot(dx, dy);
    if (dl < 1e-4) { dx = Math.SQRT1_2; dy = -Math.SQRT1_2; }
    else { dx /= dl; dy /= dl; }
    const rimX = cx + dx * pr, rimY = cy + dy * pr;
    let len = 5.5;
    let kx = rimX + dx * len, ky = rimY + dy * len;
    for (let g = 0; g < 8 && usedTagPts.some((q) => Math.hypot(q[0] - kx, q[1] - ky) < 4.5); g++) {
      len += 3.5;
      kx = rimX + dx * len;
      ky = rimY + dy * len;
    }
    usedTagPts.push([kx, ky]);
    const side = dx >= 0 ? 1 : -1;
    const sx = kx + side * 3.5;
    out.lines.push(
      { x1: rimX, y1: rimY, x2: kx, y2: ky, w: 0.2, layer: 'note', owner },
      { x1: kx, y1: ky, x2: sx, y2: ky, w: 0.2, layer: 'note', owner },
    );
    arrow(out.tris, rimX, rimY, rimX - kx, rimY - ky, 2.0, 0.65);
    out.texts.push({ x: sx + side * 0.7, y: ky + 0.9, size: 2.6, text: h.tag, anchor: side > 0 ? 'start' : 'end', bold: true, layer: 'note', owner });
  }
}

// ------------------------------------------------------------------ pieces

/** Detects full projected circles in a view, pushes native PCircle entries, and returns indices of matching tessellated segments to skip in DXF LINE output. */
function emitProjectedCircles(out: Out, pv: Placed, segs: Seg2[], showHidden: boolean): Set<number> {
  const skip = new Set<number>();
  const SECTORS = 16;
  for (const c of pv.circles) {
    if (!(c.r > 1e-4)) continue;
    // Skip if a break band cuts through this circle's span
    if (pv.brk?.some((b) => (b.dir === 'x' ? c.x + c.r > b.a && c.x - c.r < b.b : c.y + c.r > b.a && c.y - c.r < b.b))) continue;
    const tol = Math.max(0.05, c.r * 0.035);
    const visSectors = new Set<number>();
    const hidSectors = new Set<number>();
    const visIdx: number[] = [];
    const hidIdx: number[] = [];
    for (let i = 0; i < segs.length; i++) {
      const g = segs[i]!;
      const d1 = Math.abs(Math.hypot(g.x1 - c.x, g.y1 - c.y) - c.r);
      const d2 = Math.abs(Math.hypot(g.x2 - c.x, g.y2 - c.y) - c.r);
      if (d1 > tol || d2 > tol) continue;
      const mx = (g.x1 + g.x2) / 2, my = (g.y1 + g.y2) / 2;
      if (Math.abs(Math.hypot(mx - c.x, my - c.y) - c.r) > tol * 2.5) continue;
      let ang = Math.atan2(my - c.y, mx - c.x);
      if (ang < 0) ang += Math.PI * 2;
      const sec = Math.min(SECTORS - 1, Math.floor((ang / (Math.PI * 2)) * SECTORS));
      if (g.hidden) { hidSectors.add(sec); hidIdx.push(i); }
      else { visSectors.add(sec); visIdx.push(i); }
    }
    const [pcx, pcy] = toPaper(pv, [c.x, c.y]);
    const pr = c.r * pv.s;
    if (visSectors.size >= 14 && hidSectors.size === 0) {
      out.circles.push({ cx: pcx, cy: pcy, r: pr, layer: 'visible', width: 0.5, owner: pv.key });
      for (const idx of visIdx) skip.add(idx);
    } else if (showHidden && hidSectors.size >= 14 && visSectors.size === 0) {
      out.circles.push({ cx: pcx, cy: pcy, r: pr, layer: 'hidden', width: 0.25, style: 'hidden', owner: pv.key });
      for (const idx of hidIdx) skip.add(idx);
    } else if (visSectors.size === 0 && hidSectors.size === 0) {
      // Analytic / synthetic circle without tessellated edge segments
      out.circles.push({ cx: pcx, cy: pcy, r: pr, layer: 'visible', width: 0.5, owner: pv.key });
    }
  }
  return skip;
}

function drawSegs(out: Out, pv: Placed, segs: Seg2[], hidden: boolean, owner: string, dxfSkipIdx?: Set<number>) {
  for (let i = 0; i < segs.length; i++) {
    const g = segs[i]!;
    if (g.hidden && !hidden) continue;
    const [x1, y1] = toPaper(pv, [g.x1, g.y1]), [x2, y2] = toPaper(pv, [g.x2, g.y2]);
    out.lines.push({ x1, y1, x2, y2, w: g.hidden ? 0.25 : 0.5, style: g.hidden ? 'hidden' : undefined, layer: g.hidden ? 'hidden' : 'visible', owner, dxfSkip: dxfSkipIdx?.has(i) || undefined });
  }
}

function clipToCircle(g: Seg2, cx: number, cy: number, r: number): Seg2 | null {
  const dx = g.x2 - g.x1, dy = g.y2 - g.y1;
  const fx = g.x1 - cx, fy = g.y1 - cy;
  const a = dx * dx + dy * dy, b = 2 * (fx * dx + fy * dy), c = fx * fx + fy * fy - r * r;
  if (a < 1e-14) return c <= 0 ? g : null;
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return null;
  const sq = Math.sqrt(disc);
  const t0 = Math.max(0, (-b - sq) / (2 * a)), t1 = Math.min(1, (-b + sq) / (2 * a));
  if (t1 <= t0) return null;
  return { x1: g.x1 + dx * t0, y1: g.y1 + dy * t0, x2: g.x1 + dx * t1, y2: g.y1 + dy * t1, hidden: g.hidden };
}

function circlePoly(out: Out, cx: number, cy: number, r: number, w: number, style: 'solid' | 'center', layer: Layer, owner?: string) {
  const n = Math.max(24, Math.min(96, Math.round(r * 3)));
  const st: LineStyle | undefined = style === 'center' ? 'center' : undefined;
  out.circles.push({ cx, cy, r, layer, width: w, style: st, owner });
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
    out.lines.push({ x1: cx + Math.cos(a0) * r, y1: cy + Math.sin(a0) * r, x2: cx + Math.cos(a1) * r, y2: cy + Math.sin(a1) * r, w, style: st, layer, owner, dxfSkip: true });
  }
}

function centerMarks(out: Out, pv: Placed, v: ViewResult, clip?: [number, number, number]) {
  const pc = clip ? toPaperCircle(pv, clip) : null;
  const emit = (x1: number, y1: number, x2: number, y2: number, w: number, style?: 'center') => {
    if (pc) {
      const seg = clipToCircle({ x1, y1, x2, y2, hidden: false }, pc[0], pc[1], pc[2]);
      if (!seg) return;
      out.lines.push({ x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2, w, style, layer: 'center' });
    } else {
      out.lines.push({ x1, y1, x2, y2, w, style, layer: 'center' });
    }
  };
  for (const c of v.circles) {
    const [x, y] = toPaper(pv, [c.x, c.y]);
    const r = c.r * pv.s, ext = r + 2.5, k = Math.min(1.5, r * 0.35);
    emit(x - k, y, x + k, y, 0.25);
    emit(x, y - k, x, y + k, 0.25);
    if (r > 1.2) {
      emit(x - ext, y, x - k - 1, y, 0.18, 'center');
      emit(x + k + 1, y, x + ext, y, 0.18, 'center');
      emit(x, y - ext, x, y - k - 1, 0.18, 'center');
      emit(x, y + k + 1, x, y + ext, 0.18, 'center');
    }
  }
  for (const a of v.axes) {
    const pieces: Seg2[] = pv.brk ? cutBreaks({ ...a, hidden: false }, pv.brk) : [{ ...a, hidden: false }];
    for (const g of pieces) {
      let [x1, y1] = toPaper(pv, [g.x1, g.y1]), [x2, y2] = toPaper(pv, [g.x2, g.y2]);
      const dx = x2 - x1, dy = y2 - y1, l = Math.hypot(dx, dy);
      if (l < 0.5) continue;
      const ux = dx / l, uy = dy / l;
      x1 -= ux * 2.5; y1 -= uy * 2.5; x2 += ux * 2.5; y2 += uy * 2.5;
      emit(x1, y1, x2, y2, 0.18, 'center');
    }
  }
}

/** 45° hatching of the section outlines (even-odd), clipped against break bands and optionally a detail circle. */
function hatch(out: Out, pv: Placed, loops: Array<Array<[number, number]>>, circle?: [number, number, number]) {
  if (!loops.length) return;
  const emitSeg = (g: Seg2, w: number, layer: Layer) => {
    const pieces = pv.brk ? cutBreaks(g, pv.brk) : [g];
    for (const piece of pieces) {
      const seg = circle ? clipToCircle(piece, circle[0], circle[1], circle[2]) : piece;
      if (!seg) continue;
      const [x1, y1] = toPaper(pv, [seg.x1, seg.y1]);
      const [x2, y2] = toPaper(pv, [seg.x2, seg.y2]);
      out.lines.push({ x1, y1, x2, y2, w, layer });
    }
  };
  for (const l of loops) for (let i = 0; i + 1 < l.length; i++) {
    const a = l[i]!, b = l[i + 1]!;
    emitSeg({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], hidden: false }, 0.5, 'visible');
  }
  // rotate view coordinates by 45° so +45° paper hatch lines become horizontal scanlines
  const c = Math.SQRT1_2;
  const rot = (q: [number, number]): [number, number] => [q[0] * c - q[1] * c, q[0] * c + q[1] * c];
  const inv = (x: number, y: number): [number, number] => [x * c + y * c, -x * c + y * c];
  const R = loops.map((l) => l.map(rot));
  let lo = Infinity, hi = -Infinity;
  for (const l of R) for (const q of l) { lo = Math.min(lo, q[1]); hi = Math.max(hi, q[1]); }
  const step = 1.6 / pv.s;
  for (let y = Math.ceil(lo / step) * step; y <= hi; y += step) {
    const xs: number[] = [];
    for (const l of R) for (let i = 0; i + 1 < l.length; i++) {
      const a = l[i]!, b = l[i + 1]!;
      if ((a[1] > y) === (b[1] > y)) continue;
      xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const [x1, y1] = inv(xs[i]!, y), [x2, y2] = inv(xs[i + 1]!, y);
      emitSeg({ x1, y1, x2, y2, hidden: false }, 0.18, 'hatch');
    }
  }
}
const toPaperCircle = (pv: Placed, c: [number, number, number]): [number, number, number] => { const [x, y] = toPaper(pv, [c[0], c[1]]); return [x, y, c[2] * pv.s]; };

function arrow(tris: PTri[], x: number, y: number, dx: number, dy: number, len = 2.6, wid = 0.85) {
  const l = Math.hypot(dx, dy) || 1, ux = dx / l, uy = dy / l;
  tris.push({ pts: [x, y, x - ux * len - uy * wid, y - uy * len + ux * wid, x - ux * len + uy * wid, y - uy * len - ux * wid], layer: 'dim' });
}

// ------------------------------------------------------------------ dimensions & tolerances

function inferredDecimals(v: number): number {
  const r = Math.round(Math.abs(v) * 1000) / 1000;
  const s = r.toFixed(3).replace(/0+$/, '');
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : s.length - dot - 1;
}

function fmtPrec(v: number, prec?: number, isOrd = false): string {
  const clean = Math.abs(v) < 1e-9 ? 0 : v;
  if (prec !== undefined) return clean.toFixed(Math.max(0, Math.min(3, Math.round(prec))));
  if (isOrd) {
    const r = Math.round(clean * 100) / 100;
    return Math.abs(r * 10 - Math.round(r * 10)) < 1e-6 ? r.toFixed(1) : r.toString();
  }
  return fmt(clean);
}

function fmtTol(v: number, prec?: number): string {
  const clean = Math.abs(v) < 1e-9 ? 0 : Math.abs(v);
  const need = inferredDecimals(clean);
  if (prec !== undefined) return clean.toFixed(Math.min(3, Math.max(prec, need)));
  return (Math.round(clean * 1000) / 1000).toString();
}

export function dimValue(d: Dim): number {
  if (d.a3 && d.b3 && (d.kind === 'aligned' || d.kind === 'h' || d.kind === 'v')) return Math.hypot(d.b3[0] - d.a3[0], d.b3[1] - d.a3[1], d.b3[2] - d.a3[2]);
  if (d.kind === 'h') return Math.abs(d.b[0] - d.a[0]);
  if (d.kind === 'v') return Math.abs(d.b[1] - d.a[1]);
  if (d.kind === 'aligned') return Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]);
  if (d.kind === 'ordH') { const v = d.b[0] - d.a[0]; return Math.abs(v) < 1e-9 ? 0 : v; }
  if (d.kind === 'ordV') { const v = d.b[1] - d.a[1]; return Math.abs(v) < 1e-9 ? 0 : v; }
  if (d.kind === 'dia') return d.b[0] * 2;
  if (d.kind === 'rad') return d.b[0];
  const c = d.c ?? d.b;
  const a1 = Math.atan2(d.b[1] - d.a[1], d.b[0] - d.a[0]), a2 = Math.atan2(c[1] - d.a[1], c[0] - d.a[0]);
  let da = Math.abs(a2 - a1) % (Math.PI * 2);
  if (da > Math.PI) da = Math.PI * 2 - da;
  return (da * 180) / Math.PI;
}

interface DimFormatted {
  mode: 'single' | 'bilateral' | 'limit';
  left: string;
  hi?: string;
  lo?: string;
  right?: string;
  basic: boolean;
  flat: string;
}

function formatDim(d: Dim): DimFormatted {
  const val = dimValue(d);
  const isOrd = d.kind === 'ordH' || d.kind === 'ordV';
  const sym = d.kind === 'dia' ? 'Ø' : d.kind === 'rad' ? 'R' : '';
  const unit = d.kind === 'angle' ? '°' : '';
  const pre = d.prefix ?? '';
  const suf = d.suffix ?? '';
  const dual = d.dualUnits && d.kind !== 'angle' ? ` [${(Math.abs(val) < 1e-9 ? 0 : val / 25.4).toFixed(3)}"]` : '';
  const nom = fmtPrec(val, d.precision, isOrd);
  const tolMode = d.tolMode ?? 'none';
  const isRef = d.frame === 'reference';
  const basic = d.frame === 'basic';
  const wrapRef = (s: string) => (isRef ? `(${s})` : s);
  const wrapFlat = (s: string) => (basic ? `[${s}]` : wrapRef(s));

  if (tolMode === 'bilateral') {
    const tp = d.tolPlus ?? 0.1;
    const tm = Math.abs(d.tolMinus ?? 0.05);
    const dec = Math.min(3, Math.max(d.precision ?? 2, inferredDecimals(tp), inferredDecimals(tm)));
    const hi = `${tp >= 0 ? '+' : ''}${tp.toFixed(dec)}`;
    const lo = `-${tm.toFixed(dec)}`;
    const left = `${isRef ? '(' : ''}${pre}${sym}${nom}${unit}`;
    const right = `${suf}${dual}${isRef ? ')' : ''}`;
    const flat = wrapFlat(`${pre}${sym}${nom}${unit} ${hi}/${lo}${suf}${dual}`);
    return { mode: 'bilateral', left, hi, lo, right, basic, flat };
  }
  if (tolMode === 'limit') {
    const tp = d.tolPlus ?? 0.1;
    const tm = Math.abs(d.tolMinus ?? 0.05);
    const dec = Math.min(3, Math.max(d.precision ?? 2, inferredDecimals(tp), inferredDecimals(tm), inferredDecimals(val)));
    const hi = `${(val + tp).toFixed(dec)}${unit}`;
    const lo = `${(val - tm).toFixed(dec)}${unit}`;
    const left = `${isRef ? '(' : ''}${pre}${sym}`;
    const right = `${suf}${dual}${isRef ? ')' : ''}`;
    const flat = wrapFlat(`${pre}${sym}${hi} / ${lo}${suf}${dual}`);
    return { mode: 'limit', left, hi, lo, right, basic, flat };
  }
  let core = `${pre}${sym}${nom}${unit}`;
  if (tolMode === 'symmetric') {
    const tp = d.tolPlus ?? 0.05;
    core += ` ±${fmtTol(tp, d.precision)}${unit}`;
  } else if (tolMode === 'fit') {
    const fc = (d.fitClass ?? 'H7').trim();
    if (fc) core += ` ${fc}`;
  }
  const body = `${core}${suf}${dual}`;
  return { mode: 'single', left: wrapRef(body), basic, flat: wrapFlat(body) };
}

export const dimText = (d: Dim) => formatDim(d).flat;

/** Renders dimension text (including stacked bilateral/limit tolerances, dual units, reference () and basic [] frames). */
function drawDimLabel(out: Out, d: Dim, x: number, y: number, rot: number, anchor: PText['anchor'], owner?: string) {
  const f = formatDim(d);
  const size = 3;
  const subSize = size * 0.68;
  const limSize = size * 0.8;
  const rad = (rot * Math.PI) / 180;
  const cs = Math.cos(rad), sn = Math.sin(rad);
  const rotOpt = Math.abs(rot) < 0.01 ? undefined : rot;
  const toWorld = (lx: number, ly: number): [number, number] => [x + lx * cs - ly * sn, y + lx * sn + ly * cs];
  const putText = (lx: number, ly: number, sz: number, text: string, anc: PText['anchor'] = 'start') => {
    if (!text) return;
    const [wx, wy] = toWorld(lx, ly);
    out.texts.push({ x: wx, y: wy, size: sz, text, anchor: anc, rot: rotOpt, layer: 'dim', owner });
  };

  let totalW = 0;
  const stacked = f.mode === 'bilateral' || f.mode === 'limit';
  if (f.mode === 'single') {
    totalW = textWidth(f.left, size);
    const x0 = anchor === 'middle' ? -totalW / 2 : anchor === 'end' ? -totalW : 0;
    putText(x0 + (anchor === 'middle' ? totalW / 2 : anchor === 'end' ? totalW : 0), 0, size, f.left, anchor);
  } else {
    const stackSz = f.mode === 'limit' ? limSize : subSize;
    const wLeft = textWidth(f.left, size);
    const wStack = Math.max(textWidth(f.hi ?? '', stackSz), textWidth(f.lo ?? '', stackSz));
    const wRight = textWidth(f.right ?? '', size);
    const gapL = f.left ? 0.6 : 0;
    const gapR = f.right ? 0.6 : 0;
    totalW = wLeft + gapL + wStack + gapR + wRight;
    const x0 = anchor === 'middle' ? -totalW / 2 : anchor === 'end' ? -totalW : 0;
    let cur = x0;
    if (f.left) {
      putText(cur, 0, size, f.left, 'start');
      cur += wLeft + gapL;
    }
    const yHi = f.mode === 'limit' ? -1.45 : -1.35;
    const yLo = f.mode === 'limit' ? 0.7 : 0.55;
    putText(cur, yHi, stackSz, f.hi ?? '', 'start');
    putText(cur, yLo, stackSz, f.lo ?? '', 'start');
    cur += wStack + gapR;
    if (f.right) putText(cur, 0, size, f.right, 'start');
  }

  if (f.basic) {
    const x0 = anchor === 'middle' ? -totalW / 2 : anchor === 'end' ? -totalW : 0;
    const padX = 0.9, padY = 0.65;
    const yTop = (stacked ? -3.0 : -2.35) - padY;
    const yBot = (stacked ? 0.85 : 0.35) + padY;
    const pA = toWorld(x0 - padX, yTop);
    const pB = toWorld(x0 + totalW + padX, yTop);
    const pC = toWorld(x0 + totalW + padX, yBot);
    const pD = toWorld(x0 - padX, yBot);
    const B = (u: [number, number], v: [number, number]) => out.lines.push({ x1: u[0], y1: u[1], x2: v[0], y2: v[1], w: 0.22, layer: 'dim', owner });
    B(pA, pB); B(pB, pC); B(pC, pD); B(pD, pA);
  }
}

type DimPv = Pick<Placed, 'cx' | 'cy' | 'mx' | 'my' | 's' | 'brk'> & { hw?: number; hh?: number };

/** Paper geometry of a linear or ordinate dimension line (for picking). */
export function dimPaper(d: Dim, pv: DimPv) {
  const A = toPaper(pv, d.a), B = toPaper(pv, d.b);
  let p1: [number, number], p2: [number, number];
  if (d.kind === 'h') {
    const y = Math.max(A[1], B[1]) + d.off;
    p1 = [A[0], y]; p2 = [B[0], y];
  } else if (d.kind === 'v') {
    const x = Math.min(A[0], B[0]) - d.off;
    p1 = [x, A[1]]; p2 = [x, B[1]];
  } else if (d.kind === 'ordH') {
    const baseY = pv.hh !== undefined ? (d.off >= 0 ? pv.cy + pv.hh + d.off : pv.cy - pv.hh + d.off) : (A[1] + d.off);
    const dir = baseY >= B[1] ? 1 : -1;
    p1 = [B[0], B[1] + dir * 1.2];
    p2 = [B[0], baseY];
  } else if (d.kind === 'ordV') {
    const baseX = pv.hw !== undefined ? (d.off >= 0 ? pv.cx - pv.hw - d.off : pv.cx + pv.hw - d.off) : (A[0] - d.off);
    const dir = baseX <= B[0] ? -1 : 1;
    p1 = [B[0] + dir * 1.2, B[1]];
    p2 = [baseX, B[1]];
  } else if (d.kind === 'aligned' && d.a3 && d.b3 && d.view === 'iso') {
    // isometric: extension lines run along the projected model axis most square to the edge
    const ext = isoExtension(d, pv, A, B);
    p1 = [A[0] + ext[0] * d.off, A[1] + ext[1] * d.off]; p2 = [B[0] + ext[0] * d.off, B[1] + ext[1] * d.off];
  } else if (d.kind === 'aligned') {
    const dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy) || 1;
    const nx = dy / l, ny = -dx / l;
    p1 = [A[0] + nx * d.off, A[1] + ny * d.off]; p2 = [B[0] + nx * d.off, B[1] + ny * d.off];
  } else if (d.kind === 'dia' || d.kind === 'rad') {
    const r = d.b[0] * pv.s, th = (d.b[1] * Math.PI) / 180;
    const ux = Math.cos(th), uy = -Math.sin(th);
    p1 = [A[0] + ux * r, A[1] + uy * r];
    p2 = [A[0] + ux * (r + d.off), A[1] + uy * (r + d.off)];
  } else {
    p1 = A; p2 = toPaper(pv, d.b);
  }
  return { A, B, p1, p2, value: dimValue(d) };
}

function drawDim(d: Dim, pv: DimPv, out: Out, ownerOverride?: string) {
  const { lines, tris } = out;
  const owner = ownerOverride ?? (d.auto ? undefined : `dim:${d.id}`);
  const L = (x1: number, y1: number, x2: number, y2: number) => lines.push({ x1, y1, x2, y2, w: 0.18, layer: 'dim', owner });
  if (d.kind === 'ordH' || d.kind === 'ordV') {
    const { B, p1, p2 } = dimPaper(d, pv);
    L(p1[0], p1[1], p2[0], p2[1]);
    // datum origin marker when coordinate is 0
    if (Math.abs(dimValue(d)) < 1e-6) {
      circlePoly(out, p2[0], p2[1], 0.9, 0.2, 'solid', 'dim', owner);
    }
    if (d.kind === 'ordH') {
      const below = p2[1] >= B[1];
      drawDimLabel(out, d, p2[0] + 1.0, p2[1] + (below ? 1.5 : -1.5), -90, below ? 'end' : 'start', owner);
    } else {
      const left = p2[0] <= B[0];
      drawDimLabel(out, d, p2[0] + (left ? -1.5 : 1.5), p2[1] + 1.0, 0, left ? 'end' : 'start', owner);
    }
    return;
  }
  if (d.kind === 'dia' || d.kind === 'rad') {
    const A = toPaper(pv, d.a);
    const r = d.b[0] * pv.s, th = (d.b[1] * Math.PI) / 180;
    const ux = Math.cos(th), uy = -Math.sin(th);
    const tip: [number, number] = [A[0] + ux * r, A[1] + uy * r];
    const k: [number, number] = [A[0] + ux * (r + d.off), A[1] + uy * (r + d.off)];
    if (d.kind === 'rad') { L(A[0], A[1], k[0], k[1]); arrow(tris, tip[0], tip[1], ux, uy); }
    else {
      // diameter: line through the centre with arrows on both sides of the circle
      const opp: [number, number] = [A[0] - ux * r, A[1] - uy * r];
      L(opp[0], opp[1], k[0], k[1]);
      arrow(tris, tip[0], tip[1], ux, uy);
      arrow(tris, opp[0], opp[1], -ux, -uy);
    }
    const side = ux >= 0 ? 1 : -1;
    const shoulder: [number, number] = [k[0] + side * 7, k[1]];
    L(k[0], k[1], shoulder[0], shoulder[1]);
    const extraPad = d.frame === 'basic' ? 1.4 : 0.8;
    drawDimLabel(out, d, shoulder[0] + side * extraPad, k[1] + 0.9, 0, side > 0 ? 'start' : 'end', owner);
    return;
  }
  if (d.kind === 'angle') {
    const V = toPaper(pv, d.a), P1 = toPaper(pv, d.b), P2 = toPaper(pv, d.c ?? d.b);
    let a1 = Math.atan2(P1[1] - V[1], P1[0] - V[0]), a2 = Math.atan2(P2[1] - V[1], P2[0] - V[0]);
    let sweep = a2 - a1;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    while (sweep < -Math.PI) sweep += Math.PI * 2;
    if (sweep < 0) { [a1, a2] = [a2, a1]; sweep = -sweep; }
    const R = Math.max(4, d.off);
    // legs extended out to the arc
    for (const [a, P] of [[a1, P1], [a2, P2]] as Array<[number, [number, number]]>) {
      const lp = Math.hypot(P[0] - V[0], P[1] - V[1]);
      if (lp < R + 1.5) L(V[0] + Math.cos(a) * (lp + 0.8), V[1] + Math.sin(a) * (lp + 0.8), V[0] + Math.cos(a) * (R + 1.5), V[1] + Math.sin(a) * (R + 1.5));
    }
    const n = Math.max(8, Math.round(sweep * 20));
    for (let i = 0; i < n; i++) {
      const t0 = a1 + (sweep * i) / n, t1 = a1 + (sweep * (i + 1)) / n;
      L(V[0] + Math.cos(t0) * R, V[1] + Math.sin(t0) * R, V[0] + Math.cos(t1) * R, V[1] + Math.sin(t1) * R);
    }
    arrow(tris, V[0] + Math.cos(a1) * R, V[1] + Math.sin(a1) * R, Math.sin(a1), -Math.cos(a1));
    arrow(tris, V[0] + Math.cos(a2) * R, V[1] + Math.sin(a2) * R, -Math.sin(a2), Math.cos(a2));
    const am = a1 + sweep / 2;
    drawDimLabel(out, d, V[0] + Math.cos(am) * (R + 3.8), V[1] + Math.sin(am) * (R + 3.8) + 1, 0, 'middle', owner);
    return;
  }
  const { A, B, p1, p2 } = dimPaper(d, pv);
  const ext = (from: [number, number], to: [number, number]) => {
    const dx = to[0] - from[0], dy = to[1] - from[1], l = Math.hypot(dx, dy);
    if (l < 0.01) return;
    const ux = dx / l, uy = dy / l;
    L(from[0] + ux * 1, from[1] + uy * 1, to[0] + ux * 1.5, to[1] + uy * 1.5);
  };
  ext(A, p1); ext(B, p2);
  L(p1[0], p1[1], p2[0], p2[1]);
  arrow(tris, p1[0], p1[1], p1[0] - p2[0], p1[1] - p2[1]);
  arrow(tris, p2[0], p2[1], p2[0] - p1[0], p2[1] - p1[1]);
  const mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
  let rot = (Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) * 180) / Math.PI;
  if (rot > 90) rot -= 180;
  if (rot < -90) rot += 180;
  const r = (rot * Math.PI) / 180;
  const clearance = d.frame === 'basic' || d.tolMode === 'bilateral' || d.tolMode === 'limit' ? 2.1 : 1.1;
  drawDimLabel(out, d, mx + Math.sin(r) * clearance, my - Math.cos(r) * clearance, rot, 'middle', owner);
}

/** Rough Helvetica text width (mm) for boxes. */
export const textWidth = (t: string, size: number) => t.length * size * 0.56;

// ------------------------------------------------------------------ notes, leaders, GD&T, surface finish, weld

function drawLeaderLine(out: Out, sx: number, sy: number, kx: number, ky: number, ax: number, ay: number, owner: string, allAround = false) {
  out.lines.push(
    { x1: sx, y1: sy, x2: kx, y2: ky, w: 0.22, layer: 'note', owner },
    { x1: kx, y1: ky, x2: ax, y2: ay, w: 0.22, layer: 'note', owner },
  );
  arrow(out.tris, ax, ay, ax - kx, ay - ky, 2.6, 0.85);
  if (allAround) circlePoly(out, kx, ky, 1.45, 0.25, 'solid', 'note', owner);
}

/** Draws a circled material condition modifier glyph (Ⓜ / Ⓛ / Ⓢ) using vector primitives. */
function circledMod(out: Out, ch: string, cx: number, cy: number, owner: string) {
  circlePoly(out, cx, cy, 1.65, 0.22, 'solid', 'note', owner);
  out.texts.push({ x: cx, y: cy + 0.8, size: 2.2, text: ch, anchor: 'middle', bold: true, layer: 'note', owner });
}

function parseDatumToken(token: string, explicitMod?: string): { letter: string; mod: string } {
  const m = token.match(/^([A-Z0-9-]+)\(([MLS])\)$/i);
  if (m) return { letter: m[1]!.toUpperCase(), mod: (explicitMod || m[2]!).toUpperCase() };
  return { letter: token.toUpperCase(), mod: (explicitMod || '').toUpperCase() };
}

function drawNote(out: Out, n: Note, live?: [number, number], liveAnchor?: [number, number]) {
  const x = live?.[0] ?? n.x, y = live?.[1] ?? n.y;
  const anchor = liveAnchor ?? n.anchor;
  const owner = `note:${n.id}`;
  const L = (x1: number, y1: number, x2: number, y2: number, w = 0.25) => out.lines.push({ x1, y1, x2, y2, w, layer: 'note', owner });

  if (n.kind === 'note') {
    const size = n.size ?? 3.5;
    const rows = n.text.split('\n');
    let maxW = 0;
    rows.forEach((line, i) => {
      maxW = Math.max(maxW, textWidth(line, size));
      out.texts.push({ x, y: y + i * size * 1.45, size, text: line, anchor: 'start', layer: 'note', owner });
    });
    if (anchor) {
      const ly = y - size * 0.35;
      const toLeft = anchor[0] < x + maxW / 2;
      const sx = toLeft ? x - 1.0 : x + maxW + 1.0;
      const kx = toLeft ? sx - 3.5 : sx + 3.5;
      drawLeaderLine(out, sx, ly, kx, ly, anchor[0], anchor[1], owner);
    }
    return;
  }

  if (n.kind === 'datum') {
    // datum feature symbol: boxed letter on a filled triangle (or with leader arrow to anchor)
    const t = (n.text || 'A').slice(0, 2), w = 6, h = 6;
    L(x - w / 2, y, x + w / 2, y); L(x + w / 2, y, x + w / 2, y + h); L(x + w / 2, y + h, x - w / 2, y + h); L(x - w / 2, y + h, x - w / 2, y);
    out.texts.push({ x, y: y + 4.4, size: 3.5, text: t, anchor: 'middle', layer: 'note', bold: true, owner });
    if (anchor) {
      const toLeft = anchor[0] < x;
      const sx = toLeft ? x - w / 2 : x + w / 2;
      const kx = toLeft ? sx - 3.5 : sx + 3.5;
      drawLeaderLine(out, sx, y + h / 2, kx, y + h / 2, anchor[0], anchor[1], owner);
    } else {
      L(x, y + h, x, y + h + 3);
      out.tris.push({ pts: [x - 2, y + h + 6.5, x + 2, y + h + 6.5, x, y + h + 3], layer: 'dim' });
    }
    return;
  }

  if (n.kind === 'surfaceFinish') {
    const sf = n.surfaceFinish ?? { ra: '1.6', machining: 'required' as const };
    // ISO 1302 / ASME Y14.36 checkmark: apex at (x, y)
    L(x, y, x - 2.4, y - 4.2, 0.28);
    L(x, y, x + 4.8, y - 8.4, 0.28);
    if (sf.machining === 'required') {
      L(x - 2.4, y - 4.2, x + 2.4, y - 4.2, 0.25);
    } else if (sf.machining === 'prohibited') {
      circlePoly(out, x, y - 2.9, 1.4, 0.25, 'solid', 'note', owner);
    }
    const rawRa = (sf.ra ?? '').trim();
    const raText = rawRa ? (/^R[a-z]/i.test(rawRa) ? rawRa : `Ra ${rawRa}`) : '';
    const procText = (sf.process ?? '').trim();
    if (raText || procText) {
      const barW = Math.max(8, raText ? textWidth(raText, 2.6) + 2.2 : 0, procText ? textWidth(procText, 2.3) + 2.2 : 0);
      L(x + 4.8, y - 8.4, x + 4.8 + barW, y - 8.4, 0.25);
      if (raText) out.texts.push({ x: x + 5.6, y: y - 5.2, size: 2.6, text: raText, anchor: 'start', layer: 'note', owner });
      if (procText) out.texts.push({ x: x + 5.6, y: y - 9.3, size: 2.3, text: procText, anchor: 'start', layer: 'note', owner });
    }
    if (anchor) {
      L(x, y, anchor[0], anchor[1], 0.22);
      arrow(out.tris, anchor[0], anchor[1], anchor[0] - x, anchor[1] - y, 2.4, 0.8);
    }
    return;
  }

  if (n.kind === 'weld') {
    const w = n.weld ?? { weldType: 'fillet' as const, side: 'arrow' as const, size: '5' };
    const sizeTxt = (w.size ?? '').trim();
    const lenTxt = (w.length ?? '').trim();
    const refW = Math.max(20, textWidth(sizeTxt, 2.5) + textWidth(lenTxt, 2.5) + 12);
    // horizontal reference line
    L(x, y, x + refW, y, 0.28);
    const target: [number, number] = anchor ?? [x - 8, y + 8];
    const leaderOnLeft = target[0] <= x + refW / 2;
    const K: [number, number] = leaderOnLeft ? [x, y] : [x + refW, y];
    const T: [number, number] = leaderOnLeft ? [x + refW, y] : [x, y];
    L(K[0], K[1], target[0], target[1], 0.25);
    arrow(out.tris, target[0], target[1], target[0] - K[0], target[1] - K[1], 2.6, 0.85);
    if (w.allAround) circlePoly(out, K[0], K[1], 1.5, 0.25, 'solid', 'note', owner);
    if (w.field) {
      const fDir = leaderOnLeft ? 1 : -1;
      L(K[0], K[1], K[0], K[1] - 4.8, 0.25);
      out.tris.push({ pts: [K[0], K[1] - 4.8, K[0] + fDir * 3.6, K[1] - 3.6, K[0], K[1] - 2.4], layer: 'note' });
    }
    if (w.tail?.trim()) {
      const tDir = leaderOnLeft ? 1 : -1;
      L(T[0], T[1], T[0] + tDir * 3.2, T[1] - 2.4, 0.25);
      L(T[0], T[1], T[0] + tDir * 3.2, T[1] + 2.4, 0.25);
      out.texts.push({ x: T[0] + tDir * 3.8, y: T[1] + 0.85, size: 2.5, text: w.tail.trim(), anchor: tDir > 0 ? 'start' : 'end', layer: 'note', owner });
    }
    const symX = x + refW / 2;
    const sides = w.side === 'both' ? [1, -1] : w.side === 'other' ? [-1] : [1];
    const h = 3.5;
    if (w.weldType === 'spot' && w.side === 'both') {
      circlePoly(out, symX, y, 1.65, 0.25, 'solid', 'note', owner);
    } else {
      for (const dir of sides) {
        switch (w.weldType) {
          case 'fillet':
            L(symX - 2.0, y, symX - 2.0, y + dir * h, 0.25);
            L(symX - 2.0, y + dir * h, symX + 2.0, y, 0.25);
            break;
          case 'vgroove':
            L(symX, y, symX - 2.2, y + dir * h, 0.25);
            L(symX, y, symX + 2.2, y + dir * h, 0.25);
            break;
          case 'bevel':
            L(symX - 1.5, y, symX - 1.5, y + dir * h, 0.25);
            L(symX - 1.5, y, symX + 2.0, y + dir * h, 0.25);
            break;
          case 'square':
            L(symX - 1.2, y, symX - 1.2, y + dir * h, 0.25);
            L(symX + 1.2, y, symX + 1.2, y + dir * h, 0.25);
            break;
          case 'plug':
            L(symX - 2.5, y, symX - 2.5, y + dir * 2.5, 0.25);
            L(symX - 2.5, y + dir * 2.5, symX + 2.5, y + dir * 2.5, 0.25);
            L(symX + 2.5, y + dir * 2.5, symX + 2.5, y, 0.25);
            break;
          case 'spot':
            circlePoly(out, symX, y + dir * 1.7, 1.5, 0.25, 'solid', 'note', owner);
            break;
        }
      }
    }
    for (const dir of sides) {
      const ty = dir > 0 ? y + 3.0 : y - 1.0;
      if (sizeTxt) out.texts.push({ x: symX - 3.3, y: ty, size: 2.5, text: sizeTxt, anchor: 'end', layer: 'note', owner });
      if (lenTxt) out.texts.push({ x: symX + 3.3, y: ty, size: 2.5, text: lenTxt, anchor: 'start', layer: 'note', owner });
    }
    return;
  }

  // GD&T feature control frame
  const g: GdtSpec = n.gdt ?? { sym: 'position' as GdtSym, dia: true, tol: '0.1', datums: 'A' };
  const h = 6.5;
  const tol = `${g.dia ? 'Ø' : ''}${g.tol}`;
  const tolMod = g.mod || '';
  const rawDatums = g.datums.split(/[\s,|]+/).filter(Boolean).slice(0, 3);
  const parsedDatums = rawDatums.map((tok, i) => parseDatumToken(tok, g.datumMods?.[i]));
  const tolCellW = Math.max(tolMod ? 13 : 9, textWidth(tol, 3.2) + (tolMod ? 7.2 : 3));
  const datumWidths = parsedDatums.map((d) => Math.max(d.mod ? 10 : 6, textWidth(d.letter, 3.2) + (d.mod ? 6.8 : 3)));
  const cells = [7, tolCellW, ...datumWidths];
  let cx = x;
  const total = cells.reduce((a, c) => a + c, 0);
  L(x, y, x + total, y); L(x, y + h, x + total, y + h);
  cells.forEach((w, i) => {
    L(cx, y, cx, y + h);
    if (i === 0) {
      gdtGlyph(out, g.sym, cx + w / 2, y + h / 2, owner);
    } else if (i === 1) {
      if (tolMod) {
        const tw = textWidth(tol, 3.2);
        const startX = cx + (w - (tw + 4.3)) / 2;
        out.texts.push({ x: startX, y: y + h / 2 + 1.15, size: 3.2, text: tol, anchor: 'start', layer: 'note', owner });
        circledMod(out, tolMod, startX + tw + 2.4, y + h / 2, owner);
      } else {
        out.texts.push({ x: cx + w / 2, y: y + h / 2 + 1.15, size: 3.2, text: tol, anchor: 'middle', layer: 'note', owner });
      }
    } else {
      const dm = parsedDatums[i - 2]!;
      if (dm.mod) {
        const tw = textWidth(dm.letter, 3.2);
        const startX = cx + (w - (tw + 4.1)) / 2;
        out.texts.push({ x: startX, y: y + h / 2 + 1.15, size: 3.2, text: dm.letter, anchor: 'start', layer: 'note', owner });
        circledMod(out, dm.mod, startX + tw + 2.3, y + h / 2, owner);
      } else {
        out.texts.push({ x: cx + w / 2, y: y + h / 2 + 1.15, size: 3.2, text: dm.letter, anchor: 'middle', layer: 'note', owner });
      }
    }
    cx += w;
  });
  L(cx, y, cx, y + h);

  if (anchor) {
    const cy = y + h / 2;
    const toLeft = anchor[0] < x + total / 2;
    const sx = toLeft ? x : x + total;
    const kx = toLeft ? sx - 4 : sx + 4;
    drawLeaderLine(out, sx, cy, kx, cy, anchor[0], anchor[1], owner, !!g.allAround);
  } else if (g.allAround) {
    const cy = y + h / 2;
    L(x, cy, x - 4, cy, 0.22);
    circlePoly(out, x - 4, cy, 1.45, 0.25, 'solid', 'note', owner);
  }
}

/** GD&T characteristic symbols drawn from lines (so they export to PDF / DXF without special fonts). */
function gdtGlyph(out: Out, sym: GdtSym, x: number, y: number, owner: string) {
  const L = (x1: number, y1: number, x2: number, y2: number) => out.lines.push({ x1: x + x1, y1: y + y1, x2: x + x2, y2: y + y2, w: 0.25, layer: 'note', owner });
  const C = (cx: number, cy: number, r: number, a0 = 0, a1 = Math.PI * 2) => {
    if (Math.abs(a1 - a0 - Math.PI * 2) < 1e-4) {
      circlePoly(out, x + cx, y + cy, r, 0.25, 'solid', 'note', owner);
      return;
    }
    const n = 20;
    for (let i = 0; i < n; i++) {
      const t0 = a0 + ((a1 - a0) * i) / n, t1 = a0 + ((a1 - a0) * (i + 1)) / n;
      L(cx + Math.cos(t0) * r, cy + Math.sin(t0) * r, cx + Math.cos(t1) * r, cy + Math.sin(t1) * r);
    }
  };
  switch (sym) {
    case 'straightness': L(-2.2, 0, 2.2, 0); break;
    case 'flatness': L(-2.4, 1, 1.2, 1); L(1.2, 1, 2.4, -1); L(2.4, -1, -1.2, -1); L(-1.2, -1, -2.4, 1); break;
    case 'circularity': C(0, 0, 1.8); break;
    case 'cylindricity': C(0, 0, 1.4); L(-2.4, 1.6, -0.6, -1.9); L(0.6, 1.9, 2.4, -1.6); break;
    case 'profileLine': C(0, 1, 2, Math.PI, Math.PI * 2); break;
    case 'profileSurface': C(0, 1, 2, Math.PI, Math.PI * 2); L(-2, 1, 2, 1); break;
    case 'perpendicularity': L(-2.2, 1.8, 2.2, 1.8); L(0, 1.8, 0, -2); break;
    case 'parallelism': L(-1.9, 2, -0.3, -2); L(0.3, 2, 1.9, -2); break;
    case 'angularity': L(-2.2, 1.8, 2.2, 1.8); L(-2.2, 1.8, 1.8, -2); break;
    case 'position': C(0, 0, 1.5); L(-2.4, 0, 2.4, 0); L(0, -2.4, 0, 2.4); break;
    case 'concentricity': C(0, 0, 0.9); C(0, 0, 2); break;
    case 'symmetry': L(-2.4, 0, 2.4, 0); L(-1.4, -1.4, 1.4, -1.4); L(-1.4, 1.4, 1.4, 1.4); break;
    case 'circularRunout': L(-1.6, 2, 1.6, -1.6); out.tris.push({ pts: [x + 1.9, y - 2, x + 0.6, y - 1.7, x + 1.6, y - 0.8], layer: 'dim' }); break;
    case 'totalRunout': L(-2.2, 2, 0.6, -1.4); L(-0.4, 2, 2.4, -1.4); L(-2.4, 2, 0.8, 2); out.tris.push({ pts: [x + 0.9, y - 1.8, x - 0.3, y - 1.4, x + 0.6, y - 0.6], layer: 'dim' }); out.tris.push({ pts: [x + 2.7, y - 1.8, x + 1.5, y - 1.4, x + 2.4, y - 0.6], layer: 'dim' }); break;
  }
}

/** First / third angle projection symbol (truncated cone views). */
function projSymbol(out: Out, x: number, y: number, proj: 'third' | 'first') {
  const L = (x1: number, y1: number, x2: number, y2: number) => out.lines.push({ x1, y1, x2, y2, w: 0.25, layer: 'frame' });
  // side view of a cone
  const side = (cx: number) => { L(cx - 2.6, y - 1.6, cx + 2.6, y - 2.6); L(cx + 2.6, y - 2.6, cx + 2.6, y + 2.6); L(cx + 2.6, y + 2.6, cx - 2.6, y + 1.6); L(cx - 2.6, y + 1.6, cx - 2.6, y - 1.6); };
  const end = (cx: number) => { circlePoly(out, cx, y, 2.6, 0.25, 'solid', 'frame'); circlePoly(out, cx, y, 1.5, 0.25, 'solid', 'frame'); };
  if (proj === 'third') { end(x - 4); side(x + 3); } else { side(x - 4); end(x + 3); }
}

/** The view a detail circle can be drawn on. */
export const detailSourceOk = (d: Detail, placed: Placed[]) => placed.some((p) => p.key === d.source);

// ------------------------------------------------------------------ breaks

const inBand = (brk: Brk, x: number, y: number) => brk.some((b) => { const q = b.dir === 'x' ? x : y; return q > b.a + 1e-9 && q < b.b - 1e-9; });

/** Pieces of a segment outside the break bands. */
export function cutBreaks(g: Seg2, brk: Brk): Seg2[] {
  let pieces: Seg2[] = [g];
  for (const b of brk) {
    const next: Seg2[] = [];
    for (const p of pieces) {
      const q1 = b.dir === 'x' ? p.x1 : p.y1, q2 = b.dir === 'x' ? p.x2 : p.y2;
      const lo = Math.min(q1, q2), hi = Math.max(q1, q2);
      if (hi <= b.a || lo >= b.b) { next.push(p); continue; }
      const at = (q: number) => { const t = q2 === q1 ? 0 : (q - q1) / (q2 - q1); return [p.x1 + (p.x2 - p.x1) * t, p.y1 + (p.y2 - p.y1) * t] as [number, number]; };
      // keep [lo, a] and [b, hi]
      if (lo < b.a) { const [x, y] = at(b.a); next.push(q1 < q2 ? { ...p, x2: x, y2: y } : { ...p, x1: x, y1: y }); }
      if (hi > b.b) { const [x, y] = at(b.b); next.push(q1 < q2 ? { ...p, x1: x, y1: y } : { ...p, x2: x, y2: y }); }
    }
    pieces = next;
  }
  return pieces.filter((p) => Math.hypot(p.x2 - p.x1, p.y2 - p.y1) > 1e-9);
}

/** Zig-zag break lines at both ends of each gap. */
function breakLines(out: Out, pv: Placed) {
  for (const b of pv.brk ?? []) {
    for (const q of [b.a, b.b]) {
      const P = toPaper(pv, b.dir === 'x' ? [q, pv.my] : [pv.mx, q]);
      const n = 6;
      if (b.dir === 'x') {
        const x = P[0] + (q === b.a ? -0.2 : 0.2), y0 = pv.cy - pv.hh - 3, y1 = pv.cy + pv.hh + 3, step = (y1 - y0) / n;
        for (let i = 0; i < n; i++) {
          const ya = y0 + i * step, yb = ya + step;
          out.lines.push({ x1: x, y1: ya, x2: x + (i % 2 ? -1.6 : 1.6), y2: (ya + yb) / 2, w: 0.3, layer: 'visible', owner: `brk:${pv.key}` }, { x1: x + (i % 2 ? -1.6 : 1.6), y1: (ya + yb) / 2, x2: x, y2: yb, w: 0.3, layer: 'visible', owner: `brk:${pv.key}` });
        }
      } else {
        const y = P[1], x0 = pv.cx - pv.hw - 3, x1 = pv.cx + pv.hw + 3, step = (x1 - x0) / n;
        for (let i = 0; i < n; i++) {
          const xa = x0 + i * step, xb = xa + step;
          out.lines.push({ x1: xa, y1: y, x2: (xa + xb) / 2, y2: y + (i % 2 ? -1.6 : 1.6), w: 0.3, layer: 'visible', owner: `brk:${pv.key}` }, { x1: (xa + xb) / 2, y1: y + (i % 2 ? -1.6 : 1.6), x2: xb, y2: y, w: 0.3, layer: 'visible', owner: `brk:${pv.key}` });
        }
      }
    }
  }
}

// ------------------------------------------------------------------ isometric true-length dimensions

function isoExtension(d: Dim, pv: Pick<Placed, 'cx' | 'cy'>, A: [number, number], B: [number, number]): [number, number] {
  const { u, v } = viewBasis('iso');
  const e = [d.b3![0] - d.a3![0], d.b3![1] - d.a3![1], d.b3![2] - d.a3![2]];
  const el = Math.hypot(e[0]!, e[1]!, e[2]!) || 1;
  const pe = [B[0] - A[0], B[1] - A[1]], pl = Math.hypot(pe[0]!, pe[1]!) || 1;
  let best: [number, number] = [-pe[1]! / pl, pe[0]! / pl], score = -Infinity;
  for (const ax of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
    const along = Math.abs(ax[0]! * e[0]! + ax[1]! * e[1]! + ax[2]! * e[2]!) / el;
    const px = ax[0]! * u.x + ax[1]! * u.y + ax[2]! * u.z, py = -(ax[0]! * v.x + ax[1]! * v.y + ax[2]! * v.z);
    const l = Math.hypot(px, py);
    if (l < 1e-6) continue;
    const cross = Math.abs((px / l) * (pe[1]! / pl) - (py / l) * (pe[0]! / pl));
    const sc = -along * 3 + cross;
    if (sc > score) { score = sc; best = [px / l, py / l]; }
  }
  // point away from the view centre
  const mx = (A[0] + B[0]) / 2 - pv.cx, my = (A[1] + B[1]) / 2 - pv.cy;
  if (best[0] * mx + best[1] * my < 0) best = [-best[0], -best[1]];
  return best;
}

// ------------------------------------------------------------------ parametric sketches

function drawSketch(out: Out, e: DSketch, placed: Placed[], vars: Record<string, number>, H: number) {
  const pv: Pick<Placed, 'cx' | 'cy' | 'mx' | 'my' | 's' | 'brk'> | undefined = e.view ? placed.find((p) => p.key === e.view) : { cx: 0, cy: H, mx: 0, my: 0, s: 1 };
  if (!pv) return;
  const owner = `sk:${e.id}`;
  const { p } = solveSketch(e, vars);
  const w = e.style === 'solid' ? 0.5 : 0.25;
  const style = e.style === 'solid' ? undefined : e.style;
  const layer: Layer = e.style === 'center' ? 'center' : e.style === 'hidden' ? 'hidden' : 'visible';
  const seg = (a: [number, number], b: [number, number], dxfSkip?: boolean) => { const A = toPaper(pv, a), B = toPaper(pv, b); out.lines.push({ x1: A[0], y1: A[1], x2: B[0], y2: B[1], w, style, layer, owner, dxfSkip }); };
  if (e.kind === 'line') seg([p[0]!, p[1]!], [p[2]!, p[3]!]);
  else {
    const [cx, cy, r] = p as [number, number, number];
    const a0Deg = e.kind === 'arc' ? (p[3] ?? 0) : 0;
    const a1Deg = e.kind === 'arc' ? (p[4] ?? 90) : 360;
    const a0 = (a0Deg * Math.PI) / 180, a1 = (a1Deg * Math.PI) / 180;
    const exactCurve = !pv.brk && r > 1e-6;
    if (exactCurve) {
      const [pcx, pcy] = toPaper(pv, [cx, cy]);
      const pr = r * pv.s;
      if (e.kind === 'circle') out.circles.push({ cx: pcx, cy: pcy, r: pr, layer, width: w, style, owner });
      else out.arcs.push({ cx: pcx, cy: pcy, r: pr, startAngle: a0Deg, endAngle: a1Deg, layer, width: w, style, owner });
    }
    const n = Math.max(12, Math.min(120, Math.round(Math.abs(a1 - a0) * r * pv.s)));
    for (let i = 0; i < n; i++) {
      const t0 = a0 + ((a1 - a0) * i) / n, t1 = a0 + ((a1 - a0) * (i + 1)) / n;
      seg([cx + Math.cos(t0) * r, cy + Math.sin(t0) * r], [cx + Math.cos(t1) * r, cy + Math.sin(t1) * r], exactCurve || undefined);
    }
  }
  // driving dimensions, drawn like any other dimension
  const view = e.view ?? 'sheet';
  for (const d of e.dims) {
    let dim: Dim | null = null;
    if (e.kind === 'line') {
      const a: [number, number] = [p[0]!, p[1]!], b: [number, number] = [p[2]!, p[3]!];
      if (d.type === 'length') dim = { id: d.id, view, kind: 'aligned', a, b, off: d.off };
      else if (d.type === 'dx') dim = { id: d.id, view, kind: 'h', a, b, off: d.off };
      else if (d.type === 'dy') dim = { id: d.id, view, kind: 'v', a, b, off: d.off };
      else dim = { id: d.id, view, kind: 'angle', a, b: [a[0] + 1e3, a[1]], c: b, off: Math.max(6, d.off) };
    } else if (d.type === 'diameter' || d.type === 'radius') {
      dim = { id: d.id, view, kind: d.type === 'diameter' ? 'dia' : 'rad', a: [p[0]!, p[1]!], b: [p[2]!, e.kind === 'arc' ? ((p[3] ?? 0) + (p[4] ?? 0)) / 2 : 45], off: d.off };
    } else if (d.type === 'sweep' && e.kind === 'arc') {
      const [cx, cy, r] = p as [number, number, number];
      const a0Deg = p[3] ?? 0, a1Deg = p[4] ?? 90;
      const sweepDeg = a1Deg - a0Deg;
      const pa0 = (-a0Deg * Math.PI) / 180, pa1 = (-a1Deg * Math.PI) / 180, paSweep = pa1 - pa0;
      if (Math.abs(paSweep) > 1e-6) {
        const V = toPaper(pv, [cx, cy]);
        const rPaper = r * pv.s;
        const R = Math.max(4, rPaper + Math.max(4, d.off));
        const L = (x1: number, y1: number, x2: number, y2: number) => out.lines.push({ x1, y1, x2, y2, w: 0.18, layer: 'dim', owner });
        for (const pa of [pa0, pa1]) {
          L(V[0] + Math.cos(pa) * (rPaper + 0.8), V[1] + Math.sin(pa) * (rPaper + 0.8), V[0] + Math.cos(pa) * (R + 1.5), V[1] + Math.sin(pa) * (R + 1.5));
        }
        const n = Math.max(8, Math.round(Math.abs(paSweep) * 20));
        for (let i = 0; i < n; i++) {
          const t0 = pa0 + (paSweep * i) / n, t1 = pa0 + (paSweep * (i + 1)) / n;
          L(V[0] + Math.cos(t0) * R, V[1] + Math.sin(t0) * R, V[0] + Math.cos(t1) * R, V[1] + Math.sin(t1) * R);
        }
        const sgn = Math.sign(paSweep);
        arrow(out.tris, V[0] + Math.cos(pa0) * R, V[1] + Math.sin(pa0) * R, sgn * Math.sin(pa0), -sgn * Math.cos(pa0));
        arrow(out.tris, V[0] + Math.cos(pa1) * R, V[1] + Math.sin(pa1) * R, -sgn * Math.sin(pa1), sgn * Math.cos(pa1));
        const am = (pa0 + pa1) / 2;
        out.texts.push({ x: V[0] + Math.cos(am) * (R + 3.5), y: V[1] + Math.sin(am) * (R + 3.5) + 1, size: 3, text: `${fmt(Math.abs(sweepDeg))}°`, anchor: 'middle', layer: 'dim', owner });
      }
    }
    if (dim) drawDim(dim, pv, out, owner);
  }
}

// ------------------------------------------------------------------ balloons

function drawBalloons(out: Out, placed: Placed[], balloons: NonNullable<Meta['balloons']>, offsets?: Record<number, [number, number]>, live?: Record<ViewKey, [number, number]>) {
  const centres: Array<[number, number]> = [];
  const items = balloons.map((b) => ({ b, pv: placed.find((p) => p.key === b.view) })).filter((x) => x.pv);
  for (const { b, pv } of items) {
    const P = toPaper(pv!, b.at);
    let dx = P[0] - pv!.cx, dy = P[1] - pv!.cy;
    const l = Math.hypot(dx, dy);
    if (l < 1e-6) { dx = 0.7; dy = -0.7; } else { dx /= l; dy /= l; }
    // leave the view's box, then a bit more
    const tx = Math.abs(dx) > 1e-6 ? (pv!.hw + 2) / Math.abs(dx) : Infinity, ty = Math.abs(dy) > 1e-6 ? (pv!.hh + 2) / Math.abs(dy) : Infinity;
    let t = Math.min(tx, ty) + 9;
    let C0: [number, number] = [pv!.cx + dx * t, pv!.cy + dy * t];
    for (let guard = 0; guard < 20 && centres.some((q) => Math.hypot(q[0] - C0[0], q[1] - C0[1]) < 9.5); guard++) { t += 5; C0 = [pv!.cx + dx * t, pv!.cy + dy * t]; }
    centres.push(C0);
    const owner = `balloon:${b.item}`;
    const off = live?.[owner] ?? offsets?.[b.item];
    const C: [number, number] = off ? [C0[0] + off[0], C0[1] + off[1]] : C0;
    const ux = P[0] - C[0], uy = P[1] - C[1], ul = Math.hypot(ux, uy) || 1;
    if (ul > 4) out.lines.push({ x1: C[0] + (ux / ul) * 4, y1: C[1] + (uy / ul) * 4, x2: P[0], y2: P[1], w: 0.25, layer: 'note', owner });
    out.tris.push({ pts: [P[0] - 0.7, P[1] - 0.5, P[0] + 0.7, P[1] - 0.5, P[0], P[1] + 0.8], layer: 'dim' });
    circlePoly(out, C[0], C[1], 4, 0.35, 'solid', 'note', owner);
    out.texts.push({ x: C[0], y: C[1] + 1.3, size: 3.5, text: String(b.item), anchor: 'middle', bold: true, layer: 'note', owner });
  }
}
