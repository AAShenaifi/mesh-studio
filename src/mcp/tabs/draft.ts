// Draft tab: 2D drawing (lines, polylines, circles, arcs, text, dimensions), its command line, DXF/SVG and Make 3D.
import type { Ent, V } from '../../draft/model';
import { num, r3, round, showTab, textB64, type Args, type Ops } from '../util';

const D = () => import('../../draft/api');

const pt = (v: unknown, name: string): V => {
  if (!Array.isArray(v) || v.length !== 2) throw new Error(`${name} must be [x, y].`);
  return [num(v[0], name), num(v[1], name)];
};

function entSummary(e: Ent) {
  const { id, t, layer } = e;
  switch (e.t) {
    case 'line': return { id, t, layer, a: r3(e.a), b: r3(e.b) };
    case 'poly': return { id, t, layer, closed: e.closed, points: e.pts.length <= 40 ? e.pts.map((p) => r3(p)) : `${e.pts.length} points` };
    case 'circle': return { id, t, layer, center: r3(e.c), r: round(e.r) };
    case 'arc': return { id, t, layer, center: r3(e.c), r: round(e.r), start_deg: round(e.a0), end_deg: round(e.a1) };
    case 'text': return { id, t, layer, at: r3(e.p), text: e.text, height: e.h, rotation: e.rot };
    case 'dim': return { id, t, layer, kind: e.kind, a: r3(e.a), b: r3(e.b), offset: e.off, ...(e.text ? { text: e.text } : {}) };
    case 'hatch': return { id, t, layer, pattern: e.pattern, points: e.loop.length };
  }
}

async function state(a: Args = {}) {
  const d = await D();
  const s = d.useDraft.getState();
  const off = Math.max(0, Number(a.offset ?? 0)), lim = Math.min(500, Math.max(0, Number(a.limit ?? 200)));
  const box = d.bbox(s.doc.ents);
  return {
    entityCount: s.doc.ents.length, offset: off, entities: s.doc.ents.slice(off, off + lim).map(entSummary),
    layers: s.doc.layers, currentLayer: s.doc.current, extents: box ? { min: r3(box.lo), max: r3(box.hi), size: r3([box.hi[0] - box.lo[0], box.hi[1] - box.lo[1]]) } : null,
    closedOutlines: d.closedLoops(s.doc.ents).length, selected: s.sel, tool: s.tool, prompt: s.msg, canUndo: s.past.length > 0,
  };
}

/** Turns one shape description into drawing entities. */
function shapeToEnts(s: Record<string, unknown>, layer: string, eid: () => string): Ent[] {
  const t = String(s.type || '');
  const L = String(s.layer || layer);
  switch (t) {
    case 'line': return [{ id: eid(), t: 'line', layer: L, a: pt(s.from, 'from'), b: pt(s.to, 'to') }];
    case 'polyline': {
      const pts = ((s.points as unknown[]) ?? []).map((p, i) => pt(p, `points[${i}]`));
      if (pts.length < 2) throw new Error('A polyline needs at least 2 points.');
      return [{ id: eid(), t: 'poly', layer: L, pts, closed: !!s.closed }];
    }
    case 'rectangle': {
      const w = num(s.width, 'width'), h = num(s.height, 'height');
      const [x, y] = s.center ? (([cx, cy]) => [cx - w / 2, cy - h / 2])(pt(s.center, 'center')) : pt(s.corner ?? [0, 0], 'corner');
      return [{ id: eid(), t: 'poly', layer: L, closed: true, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] }];
    }
    case 'circle': return [{ id: eid(), t: 'circle', layer: L, c: pt(s.center, 'center'), r: s.diameter !== undefined ? num(s.diameter, 'diameter') / 2 : num(s.radius, 'radius') }];
    case 'arc': return [{ id: eid(), t: 'arc', layer: L, c: pt(s.center, 'center'), r: num(s.radius, 'radius'), a0: num(s.start_deg, 'start_deg'), a1: num(s.end_deg, 'end_deg') }];
    case 'text': return [{ id: eid(), t: 'text', layer: L, p: pt(s.at, 'at'), text: String(s.text ?? ''), h: Number(s.height ?? 5), rot: Number(s.rotation ?? 0) }];
    case 'dimension': {
      const kind = String(s.kind || 'aligned');
      if (!['aligned', 'h', 'v', 'radius', 'diameter'].includes(kind)) throw new Error('dimension kind must be aligned, h, v, radius or diameter.');
      return [{ id: eid(), t: 'dim', layer: String(s.layer || 'Dimensions'), kind: kind as 'h', a: pt(s.from, 'from'), b: pt(s.to, 'to'), off: Number(s.offset ?? 8), ...(s.text ? { text: String(s.text) } : {}) }];
    }
    case 'hatch': {
      const loop = ((s.points as unknown[]) ?? []).map((p, i) => pt(p, `points[${i}]`));
      if (loop.length < 3) throw new Error('A hatch needs at least 3 points.');
      return [{ id: eid(), t: 'hatch', layer: L, loop, pattern: s.pattern === 'lines' ? 'lines' : 'solid', spacing: Number(s.spacing ?? 3), angle: Number(s.angle ?? 45) }];
    }
    default: throw new Error(`Unknown shape type "${t}". Types: line, polyline, rectangle, circle, arc, text, dimension, hatch.`);
  }
}

async function resolveEnts(a: Args): Promise<string[]> {
  const d = await D();
  const ents = d.useDraft.getState().doc.ents;
  if (a.all) return ents.map((e) => e.id);
  const ids = (a.ids as string[] | undefined) ?? [];
  if (!ids.length) throw new Error('Give ids (from draft_state) or all=true.');
  for (const id of ids) if (!ents.some((e) => e.id === id)) throw new Error(`No drawing entity "${id}".`);
  return ids;
}

export const DRAFT: Ops = {
  async draft_state(a) { return state(a); },

  async draft_add(a) {
    const d = await D();
    await showTab('draft');
    const s = d.useDraft.getState();
    let doc = s.doc;
    const layer = String(a.layer || doc.current);
    if (!doc.layers.some((l) => l.name === layer)) doc = { ...doc, layers: [...doc.layers, { name: layer, color: String(a.layer_color || '#e8e4f0'), visible: true, locked: false, lineType: 'continuous' }] };
    const ents = ((a.shapes as Record<string, unknown>[]) ?? []).flatMap((x) => shapeToEnts(x, layer, d.eid));
    if (!ents.length) throw new Error('No shapes given.');
    for (const e of ents) if (!doc.layers.some((l) => l.name === e.layer)) doc = { ...doc, layers: [...doc.layers, { name: e.layer, color: '#e8e4f0', visible: true, locked: false, lineType: 'continuous' }] };
    d.commit({ ...doc, ents: [...doc.ents, ...ents] });
    setTimeout(() => { try { d.zoomAll(); } catch { /* view not mounted */ } }, 30);
    return { added: ents.map((e) => e.id), ...(await state({ limit: 0 })) };
  },

  async draft_command(a) {
    const d = await D();
    await showTab('draft');
    const lines = Array.isArray(a.commands) ? (a.commands as unknown[]).map(String) : [String(a.commands ?? '')];
    const log = lines.map((line) => { d.command(line); return { command: line, prompt: d.useDraft.getState().msg }; });
    return { log, ...(await state({ limit: 0 })) };
  },

  async draft_edit(a) {
    const d = await D();
    await showTab('draft');
    const ids = new Set(await resolveEnts(a));
    const s = d.useDraft.getState();
    const action = String(a.action || '');
    const ents = s.doc.ents;
    const sel = ents.filter((e) => ids.has(e.id));
    let next: Ent[];
    const base = a.base ? pt(a.base, 'base') : [0, 0] as V;
    const map = (f: (e: Ent) => Ent | null) => sel.map(f).filter((e): e is Ent => !!e);
    switch (action) {
      case 'delete': next = ents.filter((e) => !ids.has(e.id)); break;
      case 'move': { const [dx, dy] = pt(a.by, 'by'); next = ents.map((e) => (ids.has(e.id) ? d.moveEnt(e, dx, dy) : e)); break; }
      case 'copy': { const [dx, dy] = pt(a.by, 'by'); next = [...ents, ...map((e) => ({ ...d.moveEnt(e, dx, dy), id: d.eid() }))]; break; }
      case 'rotate': next = ents.map((e) => (ids.has(e.id) ? d.rotateEnt(e, base, num(a.angle_deg, 'angle_deg')) : e)); break;
      case 'scale': next = ents.map((e) => (ids.has(e.id) ? d.scaleEnt(e, base, num(a.factor, 'factor')) : e)); break;
      case 'mirror': {
        const m = map((e) => ({ ...d.mirrorEnt(e, pt(a.from, 'from'), pt(a.to, 'to')), id: d.eid() }));
        next = a.keep_original === false ? [...ents.filter((e) => !ids.has(e.id)), ...m] : [...ents, ...m];
        break;
      }
      case 'offset': next = [...ents, ...map((e) => { const o = d.offsetEnt(e, num(a.distance, 'distance'), pt(a.side, 'side')); return o ? { ...o, id: d.eid() } : null; })]; break;
      case 'layer': next = ents.map((e) => (ids.has(e.id) ? { ...e, layer: String(a.layer) } : e)); break;
      default: throw new Error('action must be delete, move, copy, rotate, scale, mirror, offset or layer.');
    }
    d.commit({ ...s.doc, ents: next });
    d.useDraft.setState({ sel: [] });
    return state({ limit: 0 });
  },

  async draft_new(a) {
    const d = await D();
    await showTab('draft');
    if (a.dxf) d.commit(d.readDxf(String(a.dxf)));
    else d.commit(d.newDraft());
    d.useDraft.setState({ sel: [] });
    setTimeout(() => { try { d.zoomAll(); } catch { /* view not mounted */ } }, 30);
    return state();
  },

  async draft_export(a) {
    const d = await D();
    const doc = d.useDraft.getState().doc;
    if (!doc.ents.length) throw new Error('The drawing is empty.');
    const svg = a.format === 'svg';
    const text = svg ? d.writeSvg(doc) : d.writeDxf(doc);
    return { format: svg ? 'svg' : 'dxf', data: textB64(text), bytes: text.length };
  },

  async draft_make_3d(a) {
    const d = await D();
    const s = d.useDraft.getState();
    const ids = a.ids || a.all ? new Set(await resolveEnts(a)) : null;
    const loops = d.closedLoops(s.doc.ents.filter((e) => !ids || ids.has(e.id)));
    if (!loops.length) throw new Error('No closed outlines. Close the polylines or join the lines end to end.');
    const depth = num(a.depth ?? 5, 'depth');
    const { kernel } = await import('../../geometry/kernel');
    const { createObject } = await import('../../scene/create');
    const { useSceneStore } = await import('../../store/useSceneStore');
    const r = await kernel<{ mesh: { positions: Float32Array; faceColors: Uint16Array } }>('extrude2d', { regions: [{ contours: loops, fillRule: 'EvenOdd' }], depth, scale: 1, flipY: false, color: 0, minArea: 0 });
    const o = createObject(String(a.name || 'Drawing'), r.mesh.positions, r.mesh.faceColors, { kind: 'tool', fileName: 'drawing.dxf' } as never, 'beside');
    useSceneStore.getState().addObjects('Extrude drawing (Claude)', [o]);
    await showTab('model');
    return { object: o.name, id: o.id, outlines: loops.length, depth_mm: depth, triangles: o.faceColors.length };
  },
};
