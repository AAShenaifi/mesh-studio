// Import 2D DXF (ASCII) and SVG geometry directly into the active parametric sketch.
import { cid, useCadStore } from '../cadStore';
import type { SkEntity, SkPoint, Vec2 } from '../types';
import { activeSketch, commitSketch } from './edit';

class SketchBuilder {
  entities: SkEntity[] = [];
  private pts: SkPoint[] = [];
  count = 0;

  point(x: number, y: number, tol = 1e-4): string {
    for (const p of this.pts) {
      if (Math.hypot(p.x - x, p.y - y) <= tol) return p.id;
    }
    const p: SkPoint = { id: cid('p'), t: 'point', x, y };
    this.pts.push(p);
    this.entities.push(p);
    return p.id;
  }

  line(a: Vec2, b: Vec2) {
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-5) return;
    const pa = this.point(a[0], a[1]);
    const pb = this.point(b[0], b[1]);
    if (pa === pb) return;
    this.entities.push({ id: cid('l'), t: 'line', a: pa, b: pb });
    this.count++;
  }

  circle(cx: number, cy: number, r: number) {
    if (!(r > 1e-5)) return;
    const c = this.point(cx, cy, 1e-6);
    this.entities.push({ id: cid('c'), t: 'circle', c, r });
    this.count++;
  }

  /** Counter-clockwise arc from startDeg to endDeg (degrees). */
  arc(cx: number, cy: number, r: number, startDeg: number, endDeg: number) {
    if (!(r > 1e-5)) return;
    const a0 = (startDeg * Math.PI) / 180;
    const a1 = (endDeg * Math.PI) / 180;
    const ax = cx + r * Math.cos(a0), ay = cy + r * Math.sin(a0);
    const bx = cx + r * Math.cos(a1), by = cy + r * Math.sin(a1);
    if (Math.hypot(bx - ax, by - ay) < 1e-5) {
      this.circle(cx, cy, r);
      return;
    }
    const c = this.point(cx, cy, 1e-6);
    const pa = this.point(ax, ay);
    const pb = this.point(bx, by);
    this.entities.push({ id: cid('a'), t: 'arc', c, a: pa, b: pb });
    this.count++;
  }

  polyline(pts: Vec2[], closed: boolean) {
    if (pts.length < 2) return;
    for (let i = 0; i + 1 < pts.length; i++) this.line(pts[i]!, pts[i + 1]!);
    if (closed) this.line(pts[pts.length - 1]!, pts[0]!);
  }
}

/** Parses ASCII DXF ENTITIES (LINE, LWPOLYLINE, POLYLINE/VERTEX, CIRCLE, ARC) into sketch entities. */
export function parseDxfToSketch(text: string): { entities: SkEntity[]; count: number } {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i]!.trim(), 10);
    if (!Number.isFinite(code)) continue;
    pairs.push([code, lines[i + 1]!.trim()]);
  }

  const b = new SketchBuilder();
  let inEntities = false;
  let i = 0;

  while (i < pairs.length) {
    const [code, val] = pairs[i]!;
    if (code === 0 && val === 'SECTION') {
      if (i + 1 < pairs.length && pairs[i + 1]![0] === 2 && pairs[i + 1]![1].toUpperCase() === 'ENTITIES') {
        inEntities = true;
        i += 2;
        continue;
      }
    }
    if (code === 0 && val === 'ENDSEC') {
      inEntities = false;
      i++;
      continue;
    }
    if (!inEntities) {
      i++;
      continue;
    }

    if (code === 0) {
      const kind = val.toUpperCase();
      i++;
      if (kind === 'LINE') {
        let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
        while (i < pairs.length && pairs[i]![0] !== 0) {
          const [c, v] = pairs[i++]!;
          if (c === 10) x1 = Number.parseFloat(v) || 0;
          else if (c === 20) y1 = Number.parseFloat(v) || 0;
          else if (c === 11) x2 = Number.parseFloat(v) || 0;
          else if (c === 21) y2 = Number.parseFloat(v) || 0;
        }
        b.line([x1, y1], [x2, y2]);
        continue;
      }
      if (kind === 'CIRCLE') {
        let cx = 0, cy = 0, r = 0;
        while (i < pairs.length && pairs[i]![0] !== 0) {
          const [c, v] = pairs[i++]!;
          if (c === 10) cx = Number.parseFloat(v) || 0;
          else if (c === 20) cy = Number.parseFloat(v) || 0;
          else if (c === 40) r = Number.parseFloat(v) || 0;
        }
        b.circle(cx, cy, r);
        continue;
      }
      if (kind === 'ARC') {
        let cx = 0, cy = 0, r = 0, a0 = 0, a1 = 90;
        while (i < pairs.length && pairs[i]![0] !== 0) {
          const [c, v] = pairs[i++]!;
          if (c === 10) cx = Number.parseFloat(v) || 0;
          else if (c === 20) cy = Number.parseFloat(v) || 0;
          else if (c === 40) r = Number.parseFloat(v) || 0;
          else if (c === 50) a0 = Number.parseFloat(v) || 0;
          else if (c === 51) a1 = Number.parseFloat(v) || 0;
        }
        b.arc(cx, cy, r, a0, a1);
        continue;
      }
      if (kind === 'LWPOLYLINE') {
        const pts: Vec2[] = [];
        let flags = 0;
        let curX: number | null = null;
        while (i < pairs.length && pairs[i]![0] !== 0) {
          const [c, v] = pairs[i++]!;
          if (c === 70) flags = Number.parseInt(v, 10) || 0;
          else if (c === 10) curX = Number.parseFloat(v) || 0;
          else if (c === 20 && curX !== null) {
            pts.push([curX, Number.parseFloat(v) || 0]);
            curX = null;
          }
        }
        b.polyline(pts, (flags & 1) !== 0);
        continue;
      }
      if (kind === 'POLYLINE') {
        let flags = 0;
        while (i < pairs.length && pairs[i]![0] !== 0) {
          const [c, v] = pairs[i++]!;
          if (c === 70) flags = Number.parseInt(v, 10) || 0;
        }
        const pts: Vec2[] = [];
        while (i < pairs.length) {
          if (pairs[i]![0] === 0 && pairs[i]![1].toUpperCase() === 'VERTEX') {
            i++;
            let vx = 0, vy = 0;
            while (i < pairs.length && pairs[i]![0] !== 0) {
              const [c, v] = pairs[i++]!;
              if (c === 10) vx = Number.parseFloat(v) || 0;
              else if (c === 20) vy = Number.parseFloat(v) || 0;
            }
            pts.push([vx, vy]);
          } else if (pairs[i]![0] === 0 && pairs[i]![1].toUpperCase() === 'SEQEND') {
            i++;
            break;
          } else {
            break;
          }
        }
        b.polyline(pts, (flags & 1) !== 0);
        continue;
      }
    } else {
      i++;
    }
  }

  return { entities: b.entities, count: b.count };
}

/** Parses an SVG path `d` string into polylines (with Y-flip applied via `flipY`). */
function parseSvgPath(d: string, flipY: (y: number) => number, b: SketchBuilder) {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return;
  let i = 0;
  let cmd = '';
  let cx = 0, cy = 0;
  let sx = 0, sy = 0;
  const num = () => Number.parseFloat(tokens[i++] ?? '0') || 0;
  const isCmd = (s: string) => /^[a-zA-Z]$/.test(s);
  const seg = (x0: number, y0: number, x1: number, y1: number) => b.line([x0, flipY(y0)], [x1, flipY(y1)]);

  while (i < tokens.length) {
    if (isCmd(tokens[i]!)) cmd = tokens[i++]!;
    switch (cmd) {
      case 'M': {
        cx = num(); cy = num(); sx = cx; sy = cy;
        cmd = 'L';
        break;
      }
      case 'm': {
        cx += num(); cy += num(); sx = cx; sy = cy;
        cmd = 'l';
        break;
      }
      case 'L': {
        const nx = num(), ny = num();
        seg(cx, cy, nx, ny);
        cx = nx; cy = ny;
        break;
      }
      case 'l': {
        const nx = cx + num(), ny = cy + num();
        seg(cx, cy, nx, ny);
        cx = nx; cy = ny;
        break;
      }
      case 'H': {
        const nx = num();
        seg(cx, cy, nx, cy);
        cx = nx;
        break;
      }
      case 'h': {
        const nx = cx + num();
        seg(cx, cy, nx, cy);
        cx = nx;
        break;
      }
      case 'V': {
        const ny = num();
        seg(cx, cy, cx, ny);
        cy = ny;
        break;
      }
      case 'v': {
        const ny = cy + num();
        seg(cx, cy, cx, ny);
        cy = ny;
        break;
      }
      case 'Z':
      case 'z': {
        seg(cx, cy, sx, sy);
        cx = sx; cy = sy;
        cmd = '';
        break;
      }
      case 'C':
      case 'c': {
        const rel = cmd === 'c';
        const x1 = (rel ? cx : 0) + num(), y1 = (rel ? cy : 0) + num();
        const x2 = (rel ? cx : 0) + num(), y2 = (rel ? cy : 0) + num();
        const x3 = (rel ? cx : 0) + num(), y3 = (rel ? cy : 0) + num();
        let px = cx, py = cy;
        const steps = 12;
        for (let k = 1; k <= steps; k++) {
          const t = k / steps, mt = 1 - t;
          const qx = mt * mt * mt * cx + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3;
          const qy = mt * mt * mt * cy + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3;
          seg(px, py, qx, qy);
          px = qx; py = qy;
        }
        cx = x3; cy = y3;
        break;
      }
      case 'Q':
      case 'q': {
        const rel = cmd === 'q';
        const x1 = (rel ? cx : 0) + num(), y1 = (rel ? cy : 0) + num();
        const x2 = (rel ? cx : 0) + num(), y2 = (rel ? cy : 0) + num();
        let px = cx, py = cy;
        const steps = 10;
        for (let k = 1; k <= steps; k++) {
          const t = k / steps, mt = 1 - t;
          const qx = mt * mt * cx + 2 * mt * t * x1 + t * t * x2;
          const qy = mt * mt * cy + 2 * mt * t * y1 + t * t * y2;
          seg(px, py, qx, qy);
          px = qx; py = qy;
        }
        cx = x2; cy = y2;
        break;
      }
      case 'A':
      case 'a': {
        const rel = cmd === 'a';
        num(); num(); num(); num(); num();
        const nx = (rel ? cx : 0) + num(), ny = (rel ? cy : 0) + num();
        seg(cx, cy, nx, ny);
        cx = nx; cy = ny;
        break;
      }
      default:
        i++;
        break;
    }
  }
}

/** Parses SVG geometry (line, rect, circle, polyline, polygon, path) into sketch entities. */
export function parseSvgToSketch(text: string): { entities: SkEntity[]; count: number } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'image/svg+xml');
  const svg = doc.querySelector('svg');
  if (!svg) return { entities: [], count: 0 };

  let height = Number.parseFloat(svg.getAttribute('height') ?? '0') || 0;
  const vb = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (vb && vb.length === 4 && Number.isFinite(vb[3])) height = vb[1]! + vb[3]!;
  const flipY = (y: number) => (height ? height - y : -y);

  const b = new SketchBuilder();
  const attr = (el: Element, k: string, d = 0) => Number.parseFloat(el.getAttribute(k) ?? '') || d;

  for (const el of Array.from(svg.querySelectorAll('line, rect, circle, polyline, polygon, path'))) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'line') {
      b.line([attr(el, 'x1'), flipY(attr(el, 'y1'))], [attr(el, 'x2'), flipY(attr(el, 'y2'))]);
    } else if (tag === 'rect') {
      const x = attr(el, 'x'), y = attr(el, 'y'), w = attr(el, 'width'), h = attr(el, 'height');
      if (w > 0 && h > 0) {
        b.polyline([[x, flipY(y)], [x + w, flipY(y)], [x + w, flipY(y + h)], [x, flipY(y + h)]], true);
      }
    } else if (tag === 'circle') {
      b.circle(attr(el, 'cx'), flipY(attr(el, 'cy')), attr(el, 'r'));
    } else if (tag === 'polyline' || tag === 'polygon') {
      const nums = (el.getAttribute('points') ?? '').trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
      const pts: Vec2[] = [];
      for (let k = 0; k + 1 < nums.length; k += 2) pts.push([nums[k]!, flipY(nums[k + 1]!)]);
      b.polyline(pts, tag === 'polygon');
    } else if (tag === 'path') {
      const d = el.getAttribute('d');
      if (d) parseSvgPath(d, flipY, b);
    }
  }

  return { entities: b.entities, count: b.count };
}

/** Opens a file picker for .dxf or .svg and imports its 2D curves into the active sketch. */
export async function import2dIntoSketch(): Promise<string | null> {
  const sk = activeSketch();
  if (!sk) return 'Open a sketch first.';
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.dxf,.svg';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
  if (!file) return null;
  const text = await file.text();
  const isSvg = file.name.toLowerCase().endsWith('.svg') || text.trimStart().startsWith('<');
  const parsed = isSvg ? parseSvgToSketch(text) : parseDxfToSketch(text);
  if (!parsed.count) {
    const msg = `No supported 2D geometry found in ${file.name}.`;
    useCadStore.getState().set({ buildError: msg });
    return msg;
  }
  commitSketch(`Import ${file.name}`, [...sk.entities, ...parsed.entities], sk.constraints);
  return null;
}
