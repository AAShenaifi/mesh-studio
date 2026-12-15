// G-code passes driven by painted triangles: fuzzy skin only where the model is painted, and
// the cross-section helpers shared with the seam passes. All passes need relative extrusion.
import { fmtMove, parseMove } from './passes';

export type Seg2 = [number, number, number, number];

/** Where triangles cross the plane z (2D segments). Flat triangles inside ±tol give their edges. */
export function crossSegments(tris: Float32Array, z: number, tol: number): Seg2[] {
  const out: Seg2[] = [];
  for (let t = 0; t < tris.length; t += 9) {
    const z0 = tris[t + 2]!, z1 = tris[t + 5]!, z2 = tris[t + 8]!;
    const lo = Math.min(z0, z1, z2), hi = Math.max(z0, z1, z2);
    if (z < lo - tol || z > hi + tol) continue;
    if (hi - lo < 1e-6 || z <= lo || z >= hi) {
      // flat, or only touching the plane within the tolerance: its edges
      for (let k = 0; k < 3; k++) {
        const a = t + k * 3, b = t + ((k + 1) % 3) * 3;
        out.push([tris[a]!, tris[a + 1]!, tris[b]!, tris[b + 1]!]);
      }
      continue;
    }
    const pts: number[] = [];
    for (let k = 0; k < 3; k++) {
      const a = t + k * 3, b = t + ((k + 1) % 3) * 3;
      const za = tris[a + 2]!, zb = tris[b + 2]!;
      if ((za - z) * (zb - z) <= 0 && za !== zb) {
        const s = (z - za) / (zb - za);
        pts.push(tris[a]! + s * (tris[b]! - tris[a]!), tris[a + 1]! + s * (tris[b + 1]! - tris[a + 1]!));
      }
    }
    if (pts.length >= 4) out.push([pts[0]!, pts[1]!, pts[2]!, pts[3]!]);
  }
  return out;
}

/** Distance from a point to the nearest segment, with a uniform grid for speed. */
export class SegIndex {
  private cell: number;
  private grid = new Map<string, number[]>();
  constructor(private segs: Seg2[], cell = 2) {
    this.cell = cell;
    segs.forEach((s, i) => {
      const x0 = Math.floor(Math.min(s[0], s[2]) / cell), x1 = Math.floor(Math.max(s[0], s[2]) / cell);
      const y0 = Math.floor(Math.min(s[1], s[3]) / cell), y1 = Math.floor(Math.max(s[1], s[3]) / cell);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = `${x},${y}`;
        const l = this.grid.get(k);
        if (l) l.push(i); else this.grid.set(k, [i]);
      }
    });
  }
  get size() { return this.segs.length; }
  /** Distance to the nearest segment within `reach` (Infinity when none). */
  dist(x: number, y: number, reach: number): number {
    const c = this.cell;
    const r = Math.ceil(reach / c);
    const cx = Math.floor(x / c), cy = Math.floor(y / c);
    let best = Infinity;
    for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) {
      const l = this.grid.get(`${i},${j}`);
      if (!l) continue;
      for (const k of l) {
        const s = this.segs[k]!;
        const dx = s[2] - s[0], dy = s[3] - s[1];
        const L2 = dx * dx + dy * dy;
        const t = L2 > 1e-12 ? Math.max(0, Math.min(1, ((x - s[0]) * dx + (y - s[1]) * dy) / L2)) : 0;
        const d = Math.hypot(s[0] + t * dx - x, s[1] + t * dy - y);
        if (d < best) best = d;
      }
    }
    return best;
  }
}

/** Shifts triangles (plate frame) into G-code coordinates. */
export function toGcodeFrame(soups: Float32Array[], offset: [number, number]): Float32Array {
  const all = new Float32Array(soups.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const t of soups) { all.set(t, o); o += t.length; }
  for (let i = 0; i < all.length; i += 3) { all[i] = all[i]! + offset[0]; all[i + 1] = all[i + 1]! + offset[1]; }
  return all;
}

/** Deterministic noise in [-1, 1) from an integer. */
function noise(n: number): number {
  let h = (n ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 2147483648 - 1;
}

export interface FuzzyPaintOptions {
  /** Peak-to-peak roughness (mm) and the distance between points (mm). */
  thickness: number;
  pointDist: number;
  /** How far from the painted surface a wall point still counts as painted (mm). */
  reach: number;
}

/**
 * Painted fuzzy skin: outer-wall points within `reach` of the painted faces (cross-section of the
 * painted triangles at the layer's height) are moved randomly along the wall normal. Each wall run
 * keeps its start, a closed loop keeps its closing point, and the extrusion follows the new length.
 */
export function fuzzyPaintPass(text: string, fuzzyTris: Float32Array, o: FuzzyPaintOptions): { text: string; points: number; layers: number } {
  const lines = text.split('\n');
  const out: string[] = [];
  let x = 0, y = 0, z = 0, type = '', layer = -1, points = 0;
  let index: SegIndex | null = null, indexZ = NaN;
  const touched = new Set<number>();
  const half = o.thickness / 2, dist = Math.max(0.1, o.pointDist);
  let k = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith(';LAYER:')) layer = +line.slice(7);
    else if (line.startsWith(';TYPE:')) type = line.slice(6).trim();
    const m = parseMove(line);
    if (m && type === 'WALL-OUTER' && layer > 0 && (m.x !== undefined || m.y !== undefined) && m.e !== undefined && m.e > 0 && m.z === undefined) {
      if (index === null || Math.abs(indexZ - z) > 1e-4) {
        indexZ = z;
        index = new SegIndex(crossSegments(fuzzyTris, z, 0.05));
      }
      // the run of outer-wall extrusions
      const pts: Array<{ x: number; y: number; e: number; f?: number }> = [];
      let j = i, px = x, py = y;
      while (j < lines.length) {
        const mj = parseMove(lines[j]!);
        if (!mj || (mj.x === undefined && mj.y === undefined) || mj.e === undefined || mj.e <= 0 || mj.z !== undefined) break;
        px = mj.x ?? px; py = mj.y ?? py;
        pts.push({ x: px, y: py, e: mj.e, f: mj.f });
        j++;
      }
      const closed = Math.hypot(px - x, py - y) < 0.05;
      if (!index?.size) {
        for (let q = i; q < j; q++) out.push(lines[q]!);
        x = px; y = py; i = j;
        continue;
      }
      let ax = x, ay = y; // printed position (after jitter)
      let sx = x, sy = y; // straight-path position
      for (let s = 0; s < pts.length; s++) {
        const p = pts[s]!;
        const len = Math.hypot(p.x - sx, p.y - sy);
        const last = s === pts.length - 1;
        const n = Math.max(1, Math.round(len / dist));
        const nx = len > 1e-9 ? -(p.y - sy) / len : 0, ny = len > 1e-9 ? (p.x - sx) / len : 0;
        const perMm = len > 1e-9 ? p.e / len : 0;
        const pieces: Array<[number, number]> = [];
        for (let q = 1; q <= n; q++) {
          const t = q / n;
          let X = sx + (p.x - sx) * t, Y = sy + (p.y - sy) * t;
          const endOfLoop = last && q === n && closed;
          if (!endOfLoop && !(last && q === n) && index.dist(X, Y, o.reach) <= o.reach) {
            const d = noise(layer * 1000003 + (k++)) * half;
            X += nx * d; Y += ny * d;
            points++;
            touched.add(layer);
          }
          pieces.push([X, Y]);
        }
        if (pieces.length === 1 && Math.hypot(pieces[0]![0] - p.x, pieces[0]![1] - p.y) < 1e-9 && Math.hypot(ax - sx, ay - sy) < 1e-9) {
          out.push(lines[i + s]!);
        } else {
          pieces.forEach(([X, Y], q) => {
            out.push(fmtMove({ cmd: 'G1', f: q === 0 ? p.f : undefined, x: X, y: Y, e: perMm ? perMm * Math.hypot(X - ax, Y - ay) : p.e / n, rest: [], comment: '' }));
            ax = X; ay = Y;
          });
        }
        ax = pieces[pieces.length - 1]![0]; ay = pieces[pieces.length - 1]![1];
        sx = p.x; sy = p.y;
      }
      x = px; y = py; i = j;
      continue;
    }
    if (m) { x = m.x ?? x; y = m.y ?? y; z = m.z ?? z; }
    out.push(line);
    i++;
  }
  return { text: out.join('\n'), points, layers: touched.size };
}
