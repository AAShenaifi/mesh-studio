// Material removal on a turning part: the stock is stored as a distance from the rotary axis per position and angle.
import { profile, type Cutter, type DropMesh } from './dropcutter';
import type { SimEvent } from './sim';
import type { StockInfo, Tool } from '../types';

export interface Turn { deg: number; wrapR: number }

export class CylSim {
  readonly rotary = true;
  readonly nx: number;
  readonly na: number;
  readonly x0: number;
  readonly res: number;
  /** Radius per cell (angle row, x column). */
  readonly r: Float32Array;
  readonly init: Float32Array;
  model: Float32Array | null = null;
  readonly cy: number;
  readonly cz: number;
  events: SimEvent[] = [];
  counts = { rapid: 0, holder: 0, shank: 0 };
  version = 0;

  constructor(readonly stock: StockInfo, readonly round: boolean, res: number) {
    this.cy = stock.origin[1]; this.cz = stock.origin[2];
    const w = stock.max[0] - stock.min[0];
    const swing = round ? stock.r : Math.hypot(Math.max(stock.max[1] - this.cy, this.cy - stock.min[1]), Math.max(stock.max[2] - this.cz, this.cz - stock.min[2]));
    const s = Math.max(res, Math.sqrt((w * 2 * Math.PI * swing) / 250_000));
    this.res = s;
    this.nx = Math.max(2, Math.ceil(w / s) + 1);
    this.na = Math.max(36, Math.min(1440, Math.ceil((2 * Math.PI * swing) / s)));
    this.x0 = stock.min[0];
    this.init = new Float32Array(this.nx * this.na);
    for (let a = 0; a < this.na; a++) {
      const sn = Math.sin(this.ang(a)), cs = Math.cos(this.ang(a));
      const rr = round ? stock.r : Math.min(sn > 1e-9 ? (stock.max[1] - this.cy) / sn : sn < -1e-9 ? (stock.min[1] - this.cy) / sn : Infinity, cs > 1e-9 ? (stock.max[2] - this.cz) / cs : cs < -1e-9 ? (stock.min[2] - this.cz) / cs : Infinity);
      for (let i = 0; i < this.nx; i++) this.init[a * this.nx + i] = rr;
    }
    this.r = this.init.slice();
  }

  /** Angle of a row, seen from +X: 0 is straight up, growing toward +Y. */
  ang(a: number) { return (a / this.na) * 2 * Math.PI; }
  dx() { return (this.stock.max[0] - this.stock.min[0]) / (this.nx - 1); }
  reset() { this.r.set(this.init); this.events = []; this.counts = { rapid: 0, holder: 0, shank: 0 }; this.version++; }

  /** Outermost surface of the part per cell. */
  setModel(mesh: DropMesh) {
    const m = new Float32Array(this.nx * this.na).fill(-Infinity);
    const P = mesh.pos, I = mesh.idx;
    for (let a = 0; a < this.na; a++) {
      const sn = Math.sin(this.ang(a)), cs = Math.cos(this.ang(a));
      for (let i = 0; i < this.nx; i++) {
        const x = this.x0 + i * this.dx() + (i === 0 ? 1e-4 : i === this.nx - 1 ? -1e-4 : 0), far = this.init[a * this.nx + i]! + 1e4;
        let best = -Infinity;
        const ox = x, oy = this.cy, oz = this.cz;
        mesh.bvh.shapecast({
          intersectsBounds: (b) => {
            if (b.min.x > ox || b.max.x < ox) return false;
            // slab test of the ray from the axis outward
            let t0 = 0, t1 = far;
            for (const [o, d, lo, hi] of [[oy, sn, b.min.y, b.max.y], [oz, cs, b.min.z, b.max.z]] as const) {
              if (Math.abs(d) < 1e-12) { if (o < lo || o > hi) return false; } else { const p = (lo - o) / d, q = (hi - o) / d; t0 = Math.max(t0, Math.min(p, q)); t1 = Math.min(t1, Math.max(p, q)); }
            }
            return t1 >= t0 && t1 > best;
          },
          intersectsRange: (off, count) => {
            for (let t = off; t < off + count; t++) {
              const A = I[t * 3]! * 3, B = I[t * 3 + 1]! * 3, C = I[t * 3 + 2]! * 3;
              const e1x = P[B]! - P[A]!, e1y = P[B + 1]! - P[A + 1]!, e1z = P[B + 2]! - P[A + 2]!, e2x = P[C]! - P[A]!, e2y = P[C + 1]! - P[A + 1]!, e2z = P[C + 2]! - P[A + 2]!;
              const px = sn * e2z - cs * e2y, py = cs * e2x, pz = -sn * e2x;
              const det = e1x * px + e1y * py + e1z * pz;
              if (Math.abs(det) < 1e-14) continue;
              const tx = ox - P[A]!, ty = oy - P[A + 1]!, tz = oz - P[A + 2]!;
              const u = (tx * px + ty * py + tz * pz) / det;
              if (u < -1e-7 || u > 1 + 1e-7) continue;
              const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
              const v = (sn * qy + cs * qz) / det;
              if (v < -1e-7 || u + v > 1 + 1e-7) continue;
              const d = (e2x * qx + e2y * qy + e2z * qz) / det;
              if (d > best && d >= 0) best = d;
            }
            return false;
          },
        });
        m[a * this.nx + i] = best;
      }
    }
    this.model = m;
  }

  removedVolume() {
    let v = 0;
    const k = (Math.PI / this.na) * this.dx();
    for (let a = 0; a < this.na; a++) for (let i = 0; i < this.nx; i++) { const n = a * this.nx + i, w = i === 0 || i === this.nx - 1 ? 0.5 : 1; v += (this.init[n]! ** 2 - this.r[n]! ** 2) * k * w; }
    return v;
  }

  gouges(tol = 0.02): { cells: number; worst: number; at: [number, number] | null } {
    if (!this.model) return { cells: 0, worst: 0, at: null };
    let cells = 0, worst = 0, at: [number, number] | null = null;
    for (let k = 0; k < this.r.length; k++) {
      const m = this.model[k]!;
      if (!(m > -Infinity)) continue;
      const g = Math.min(m, this.init[k]!) - this.r[k]!;
      if (g > tol) { cells++; if (g > worst) { worst = g; const a = this.ang(Math.floor(k / this.nx)); at = [this.x0 + (k % this.nx) * this.dx(), this.cy + m * Math.sin(a)]; } }
    }
    return { cells, worst, at };
  }

  /** One tool position; `deg` is how far the part is turned. */
  stamp(c: Cutter, tool: Tool, x: number, y: number, z: number, deg: number, rapid: boolean, op: string, check: boolean) {
    const R = c.R, ty = y - this.cy, tz = z - this.cz, d = this.dx(), A = (deg * Math.PI) / 180, st = (2 * Math.PI) / this.na;
    const i0 = Math.max(0, Math.ceil((x - R - this.x0) / d)), i1 = Math.min(this.nx - 1, Math.floor((x + R - this.x0) / d));
    let cut = false, shank = false;
    const visit = (a: number, rel: number) => {
      const sn = Math.sin(rel), cs = Math.cos(rel);
      const row = (((a % this.na) + this.na) % this.na) * this.nx;
      for (let i = i0; i <= i1; i++) {
        const k = row + i, dx = this.x0 + i * d - x, rr = this.r[k]!;
        const inside = (q: number) => { const e = Math.hypot(dx, q * sn - ty); return e <= R && q * cs >= tz + profile(c, e); };
        // where the ray leaves the cutter sideways, the material behind it counts as cut as well only if it is inside
        if (!inside(rr)) continue;
        let lo = 0, hi = rr;
        for (let t = 0; t < 18; t++) { const m = (lo + hi) / 2; if (inside(m)) hi = m; else lo = m; }
        if (hi < rr - 1e-4) { if (check && rr * cs > tz + tool.fluteLength + 0.05) shank = true; this.r[k] = hi; cut = true; }
      }
    };
    // only the upper half can be under the tool
    const mid = Math.round(A / st), half = Math.floor(this.na / 4);
    for (let a = mid - half; a <= mid + half; a++) {
      const rel = a * st - A, cs = Math.cos(rel);
      if (cs <= 0) continue;
      const far = this.r[(((a % this.na) + this.na) % this.na) * this.nx + Math.max(0, Math.min(this.nx - 1, Math.round((x - this.x0) / d)))]!;
      if (Math.abs(Math.sin(rel)) * far > Math.abs(ty) + R + far * 0.2 + 2) continue;
      visit(a, rel);
    }
    if (check) {
      if (rapid && cut) this.note('rapid', x, y, z, op);
      if (shank) this.note('shank', x, y, z, op);
      const Rh = Math.max(R, tool.holderDiameter / 2), hz = tz + Math.max(tool.stickout, tool.fluteLength), sx = Math.max(1, Math.round(1.5 / d)), sa = Math.max(1, Math.round(this.na / 90));
      outer: for (let a = mid - half; a <= mid + half; a += sa) for (let i = Math.max(0, Math.ceil((x - Rh - this.x0) / d)); i <= Math.min(this.nx - 1, Math.floor((x + Rh - this.x0) / d)); i += sx) {
        const q = this.r[(((a % this.na) + this.na) % this.na) * this.nx + i]!, rel = a * st - A;
        if (q * Math.cos(rel) > hz + 0.05 && Math.hypot(this.x0 + i * d - x, q * Math.sin(rel) - ty) <= Rh) { this.note('holder', x, y, z, op); break outer; }
      }
    }
  }

  private note(kind: SimEvent['kind'], x: number, y: number, z: number, op: string) {
    this.counts[kind]++;
    if (this.events.length < 200 && !this.events.some((e) => e.kind === kind && e.op === op && Math.hypot(e.x - x, e.y - y) < 2)) this.events.push({ kind, x, y, z, op });
  }

  segment(c: Cutter, tool: Tool, ax: number, ay: number, az: number, bx: number, by: number, bz: number, rapid: boolean, op: string, turn: Turn = { deg: 0, wrapR: 0 }) {
    const W = turn.wrapR;
    const top = Math.max(az, bz) - this.cz;
    const L = Math.hypot(bx - ax, W ? ((by - ay) * Math.max(1, top)) / W : by - ay, bz - az);
    const n = Math.max(1, Math.ceil(L / (this.res * 0.7))), every = Math.max(1, Math.round(1 / (this.res * 0.7)));
    for (let s = 1; s <= n; s++) {
      const f = s / n, y = ay + (by - ay) * f;
      this.stamp(c, tool, ax + (bx - ax) * f, W ? this.cy : y, az + (bz - az) * f, W ? (((y - this.cy) / W) * 180) / Math.PI : turn.deg, rapid, op, s % every === 0 || s === n);
    }
    this.version++;
  }
}
