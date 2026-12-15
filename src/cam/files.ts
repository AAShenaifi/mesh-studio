// Drawings (SVG, DXF) and pictures as input for CAM operations.
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { chainSegments, type P2 } from './engine/geom2d';
import type { Curve } from './engine/ops';

export interface FileCurves { name: string; curves: Curve[]; width: number; height: number; note: string }

const MM: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': 25.4 / 96 };
const length = (s: string | null): number | null => { const m = /^\s*([\d.eE+-]+)\s*(mm|cm|in|pt|pc|px|)\s*$/.exec(s ?? ''); return m && Number(m[1]) > 0 ? Number(m[1]) * MM[m[2]!]! : null; };
const TOL = 1e-4;

/** Centres the drawing on 0, 0 and measures it. */
function finish(name: string, list: Curve[], note: string): FileCurves {
  const ok = list.map((c) => ({ ...c, pts: c.pts.filter((p, i) => i === 0 || Math.hypot(p[0] - c.pts[i - 1]![0], p[1] - c.pts[i - 1]![1]) > 1e-6) })).map((c) => {
    const a = c.pts[0], b = c.pts[c.pts.length - 1];
    const meets = c.pts.length > 3 && !!a && !!b && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-3;
    return meets ? { pts: c.pts.slice(0, -1), closed: true } : c;
  }).filter((c) => c.pts.length >= 2 && c.pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])));
  if (!ok.length) throw new Error('This drawing has no lines that can be cut.');
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (const c of ok) for (const [x, y] of c.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); n++; }
  if (n > 300_000) throw new Error('This drawing has too many points (300,000 at most). Simplify it first.');
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return { name, width: x1 - x0, height: y1 - y0, note, curves: ok.map((c) => ({ closed: c.closed, pts: c.pts.map((p) => [Math.round((p[0] - cx) * 1e4) / 1e4, Math.round((p[1] - cy) * 1e4) / 1e4] as P2) })) };
}

export function svgCurves(name: string, text: string): FileCurves {
  const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  if (root.nodeName.toLowerCase() !== 'svg') throw new Error('This is not an SVG drawing.');
  const vb = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const w = length(root.getAttribute('width')), h = length(root.getAttribute('height'));
  const k = vb.length === 4 && vb[2]! > 0 && w ? w / vb[2]! : vb.length === 4 && vb[3]! > 0 && h ? h / vb[3]! : MM.px!;
  const out: Curve[] = [];
  for (const path of new SVGLoader().parse(text).paths) for (const sub of path.subPaths) {
    const pts = sub.curves.flatMap((c, i) => { const q = c.type === 'LineCurve' ? [c.getPoint(0), c.getPoint(1)] : c.getPoints(Math.max(8, Math.min(200, Math.ceil((c.getLength() * k) / 0.3)))); return i ? q.slice(1) : q; }).map((p) => [p.x * k, -p.y * k] as P2);
    out.push({ pts, closed: !!sub.autoClose });
  }
  return finish(name, out, w || h ? '' : 'The file gives no size in mm: 96 px = 1 inch was used. Check the size.');
}

// ---------------------------------------------------------------- DXF

type Ent = { type: string; codes: Array<[number, string]> };

const arcPts = (cx: number, cy: number, r: number, a0: number, sweep: number): P2[] => {
  const n = Math.max(4, Math.min(720, Math.ceil(Math.abs(sweep) / (Math.PI / 36)), Math.ceil((Math.abs(sweep) * r) / 0.3)));
  return Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos(a0 + (sweep * i) / n), cy + r * Math.sin(a0 + (sweep * i) / n)] as P2);
};
/** Points after `a` on the way to `b` with a DXF bulge. */
function bulge(a: P2, b: P2, k: number): P2[] {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (Math.abs(k) < 1e-9 || d < 1e-9) return [b];
  const sweep = 4 * Math.atan(k), r = d / (2 * Math.sin(sweep / 2));
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, h = r * Math.cos(sweep / 2);
  const cx = mx - ((b[1] - a[1]) / d) * h, cy = my + ((b[0] - a[0]) / d) * h;
  return [...arcPts(cx, cy, Math.abs(r), Math.atan2(a[1] - cy, a[0] - cx), sweep).slice(1, -1), b];
}
function spline(deg: number, knots: number[], P: P2[], W: number[]): P2[] {
  const n = P.length;
  if (knots.length !== n + deg + 1 || n <= deg) return P;
  const at = (u: number): P2 => {
    let s = deg;
    while (s < n - 1 && knots[s + 1]! <= u) s++;
    const d = Array.from({ length: deg + 1 }, (_, j) => { const i = s - deg + j, w = W[i] ?? 1; return [P[i]![0] * w, P[i]![1] * w, w]; });
    for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) { const a = knots[j + s - deg]!, b = knots[j + 1 + s - r]!, t = b - a ? (u - a) / (b - a) : 0; d[j] = d[j]!.map((x, k) => d[j - 1]![k]! * (1 - t) + x * t); }
    const q = d[deg]!;
    return [q[0]! / q[2]!, q[1]! / q[2]!];
  };
  const a = knots[deg]!, b = knots[n]!, m = Math.min(2000, Math.max(16, n * 12));
  return Array.from({ length: m + 1 }, (_, i) => at(a + ((b - a) * i) / m));
}

export function dxfCurves(name: string, text: string): FileCurves {
  const lines = text.split(/\r\n|\r|\n/);
  if (/^AutoCAD Binary DXF/.test(text)) throw new Error('This is a binary DXF. Save it as a text (ASCII) DXF.');
  const ents: Ent[] = [];
  let section = '', cur: Ent | null = null, unit = 0, skipped = 0, head = '';
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]!.trim()), val = lines[i + 1]!.trim();
    if (!Number.isFinite(code)) throw new Error(`The DXF is damaged near line ${i + 1}.`);
    if (code === 0) { if (cur) ents.push(cur); cur = null; if (val === 'SECTION' || val === 'ENDSEC') section = val === 'SECTION' ? '?' : ''; else if (section === 'ENTITIES') cur = { type: val, codes: [] }; }
    else if (code === 2 && section === '?') section = val;
    else if (cur) cur.codes.push([code, val]);
    else if (code === 9) head = val;
    else if (section === 'HEADER' && head === '$INSUNITS' && code === 70) unit = Number(val);
  }
  if (cur) ents.push(cur);
  const k = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 }[unit] ?? 1;
  const segs: Array<[P2, P2]> = [], out: Curve[] = [];
  const add = (pts: P2[], closed = false) => { if (closed) out.push({ pts, closed }); else for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1]!, pts[i]!]); };
  let poly: { pts: Array<[number, number, number]>; closed: boolean } | null = null;
  const putPoly = (pts: Array<[number, number, number]>, closed: boolean) => {
    if (pts.length < 2) return;
    const r: P2[] = [[pts[0]![0], pts[0]![1]]];
    for (let i = 1; i < pts.length; i++) r.push(...bulge([pts[i - 1]![0], pts[i - 1]![1]], [pts[i]![0], pts[i]![1]], pts[i - 1]![2]));
    if (closed) { const l = pts[pts.length - 1]!; r.push(...bulge([l[0], l[1]], r[0]!, l[2])); r.pop(); }
    add(r, closed);
  };
  for (const e of ents) {
    const g = (c: number, d = 0) => { const v = e.codes.find((x) => x[0] === c); return v ? Number(v[1]) : d; };
    const all = (c: number) => e.codes.filter((x) => x[0] === c).map((x) => Number(x[1]));
    // objects drawn from behind (extrusion 0,0,-1) are mirrored in X
    const m = g(230, 1) < 0 ? -k : k;
    const p = (x: number, y: number): P2 => [x * m, y * k];
    const flat = (pts: P2[]) => pts.map((q) => p(q[0], q[1]));
    if (e.type === 'LINE') add([[g(10) * k, g(20) * k], [g(11) * k, g(21) * k]]);
    else if (e.type === 'CIRCLE') { const r = flat(arcPts(g(10), g(20), g(40), 0, 2 * Math.PI)); r.pop(); add(r, true); }
    else if (e.type === 'ARC') { const a0 = (g(50) * Math.PI) / 180; let s = (g(51) * Math.PI) / 180 - a0; while (s <= 1e-12) s += 2 * Math.PI; add(flat(arcPts(g(10), g(20), g(40), a0, s))); }
    else if (e.type === 'ELLIPSE') {
      const [ax, ay, q, u0] = [g(11), g(21), g(40, 1), g(41)]; let u1 = g(42, 2 * Math.PI);
      if (u1 <= u0) u1 += 2 * Math.PI;
      const full = Math.abs(u1 - u0 - 2 * Math.PI) < 1e-6, n = 96;
      const pts = Array.from({ length: n + 1 }, (_, i) => { const u = u0 + ((u1 - u0) * i) / n; return [(g(10) + ax * Math.cos(u) - ay * q * Math.sin(u)) * k, (g(20) + ay * Math.cos(u) + ax * q * Math.sin(u)) * k] as P2; });
      if (full) pts.pop();
      add(pts, full);
    } else if (e.type === 'LWPOLYLINE') {
      const pts: Array<[number, number, number]> = [];
      for (const [c, v] of e.codes) { if (c === 10) pts.push([Number(v) * m, 0, 0]); else if (c === 20 && pts.length) pts[pts.length - 1]![1] = Number(v) * k; else if (c === 42 && pts.length) pts[pts.length - 1]![2] = m < 0 ? -Number(v) : Number(v); }
      putPoly(pts, (g(70) & 1) === 1);
    } else if (e.type === 'POLYLINE') { if (g(70) & (16 | 64)) { poly = null; skipped++; } else poly = { pts: [], closed: (g(70) & 1) === 1 }; }
    else if (e.type === 'VERTEX' && poly) { if (!(g(70) & 16)) poly.pts.push([g(10) * k, g(20) * k, g(42)]); }
    else if (e.type === 'SEQEND') { if (poly) putPoly(poly.pts, poly.closed); poly = null; }
    else if (e.type === 'SPLINE') {
      const xs = all(10), ys = all(20), fx = all(11), fy = all(21);
      const pts = xs.length ? spline(g(71, 3), all(40), xs.map((x, i) => [x, ys[i] ?? 0] as P2), all(41)) : fx.map((x, i) => [x, fy[i] ?? 0] as P2);
      add(pts.map((q) => [q[0] * k, q[1] * k] as P2));
    } else if (!['VERTEX', 'POINT', 'TEXT', 'MTEXT', 'DIMENSION', 'HATCH', 'VIEWPORT', 'ATTRIB'].includes(e.type)) skipped++;
  }
  for (const c of chainSegments(segs, TOL * 10)) out.push(c);
  const notes = [unit ? '' : 'The file gives no unit: mm was used. Check the size.', skipped ? `${skipped} object${skipped === 1 ? '' : 's'} of other kinds (blocks, 3D) were left out.` : ''].filter(Boolean).join(' ');
  return finish(name, out, notes);
}

export async function readDrawing(f: File): Promise<FileCurves> {
  if (f.size > 30e6) throw new Error('This drawing is too big (30 MB at most).');
  const text = await f.text();
  return /\.dxf$/i.test(f.name) ? dxfCurves(f.name, text) : svgCurves(f.name, text);
}

// ---------------------------------------------------------------- pictures

export interface RasterImage { name: string; w: number; h: number; /** One byte per pixel, 0 = black, base64. */ data: string }
export const pixelsOf = (i: RasterImage) => Uint8Array.from(atob(i.data), (c) => c.charCodeAt(0));

export async function readPicture(f: File, max = 800): Promise<RasterImage> {
  const bmp = await createImageBitmap(f).catch(() => { throw new Error('This picture could not be read. Use PNG or JPEG.'); });
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d')!;
  // see-through parts count as white (not burnt)
  x.fillStyle = '#fff';
  x.fillRect(0, 0, w, h);
  x.drawImage(bmp, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  let s = '';
  for (let i = 0; i < d.length; i += 4) s += String.fromCharCode(Math.round(0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!));
  return { name: f.name, w, h, data: btoa(s) };
}
