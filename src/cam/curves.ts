// 2D curves for engraving / chamfer / laser operations: text outlines (bundled fonts) and CAD sketches.
import type opentype from 'opentype.js';
import { loadFont } from '../features/nameplate/fonts';
import type { Curve } from './engine/ops';
import type { P2 } from './engine/geom2d';
import { chainSegments } from './engine/geom2d';
import type { Op } from './types';

function flatten(path: opentype.Path, seg = 10): P2[][] {
  const out: P2[][] = [];
  let cur: P2[] = [];
  let px = 0, py = 0;
  const push = (x: number, y: number) => { cur.push([x, -y]); px = x; py = y; };
  for (const c of path.commands) {
    if (c.type === 'M') { if (cur.length) out.push(cur); cur = []; push(c.x, c.y); }
    else if (c.type === 'L') push(c.x, c.y);
    else if (c.type === 'Q') {
      const x0 = px, y0 = py;
      for (let i = 1; i <= seg; i++) { const t = i / seg, u = 1 - t; push(u * u * x0 + 2 * u * t * c.x1 + t * t * c.x, u * u * y0 + 2 * u * t * c.y1 + t * t * c.y); }
    } else if (c.type === 'C') {
      const x0 = px, y0 = py;
      for (let i = 1; i <= seg; i++) {
        const t = i / seg, u = 1 - t;
        push(u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x, u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y);
      }
    } else if (c.type === 'Z') { if (cur.length) out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  return out.map((c) => { const a = c[0]!, b = c[c.length - 1]!; return c.length > 1 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6 ? c.slice(0, -1) : c; }).filter((c) => c.length >= 3);
}

/** Text outlines centred on (cx + x, cy + y); `size` is the cap height in mm. */
export async function textCurves(t: Op['text'], cx: number, cy: number): Promise<Curve[]> {
  if (!t.value.trim()) return [];
  const font = await loadFont(t.font);
  const upm = font.unitsPerEm || 1000;
  const H = font.charToGlyph('H');
  const cap = H && H.index !== 0 ? H.getBoundingBox().y2 : upm * 0.7;
  const px = (t.size / (cap > 0 ? cap : upm * 0.7)) * upm;
  const loops = flatten(font.getPath(t.value, 0, 0, px));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of loops) for (const p of l) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  const ox = cx + t.x - (x0 + x1) / 2, oy = cy + t.y - (y0 + y1) / 2;
  return loops.map((l) => ({ pts: l.map((p) => [p[0] + ox, p[1] + oy] as P2), closed: true }));
}

interface SkEnt { id: string; t: string; x?: number; y?: number; a?: string; b?: string; c?: string; r?: number; construction?: boolean }
interface SketchFrame { origin: [number, number, number]; xDir: [number, number, number]; yDir: [number, number, number] }

/** Polylines of a solved CAD sketch, in world XY. */
export function sketchCurves(entities: SkEnt[], frame: SketchFrame): Curve[] {
  const pts = new Map<string, P2>();
  for (const e of entities) if (e.t === 'point') pts.set(e.id, [e.x ?? 0, e.y ?? 0]);
  const W = (p: P2): P2 => [frame.origin[0] + p[0] * frame.xDir[0] + p[1] * frame.yDir[0], frame.origin[1] + p[0] * frame.xDir[1] + p[1] * frame.yDir[1]];
  const segs: Array<[P2, P2]> = [];
  const out: Curve[] = [];
  for (const e of entities) {
    if (e.construction) continue;
    if (e.t === 'line') {
      const a = pts.get(e.a ?? ''), b = pts.get(e.b ?? '');
      if (a && b) segs.push([W(a), W(b)]);
    } else if (e.t === 'circle') {
      const c = pts.get(e.c ?? '');
      if (!c || !e.r) continue;
      const n = Math.max(24, Math.min(180, Math.ceil(e.r * 6)));
      const l: P2[] = [];
      for (let i = 0; i < n; i++) l.push(W([c[0] + e.r * Math.cos((i / n) * 2 * Math.PI), c[1] + e.r * Math.sin((i / n) * 2 * Math.PI)]));
      out.push({ pts: l, closed: true });
    } else if (e.t === 'arc') {
      const c = pts.get(e.c ?? ''), a = pts.get(e.a ?? ''), b = pts.get(e.b ?? '');
      if (!c || !a || !b) continue;
      const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
      const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
      let a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
      while (a1 <= a0) a1 += 2 * Math.PI;
      const n = Math.max(4, Math.ceil(((a1 - a0) * r) / 0.3));
      let prev = W(a);
      for (let i = 1; i <= n; i++) {
        const t = a0 + ((a1 - a0) * i) / n;
        const p = i === n ? W(b) : W([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
        segs.push([prev, p]);
        prev = p;
      }
    }
  }
  for (const ch of chainSegments(segs, 1e-4)) out.push(ch);
  return out;
}
