// Drop-cutter: the lowest tool-tip height at (x, y) where the cutter touches but does not cut the mesh.
// Vertex / facet / edge tests in the style of OpenCAMLib, accelerated with a three-mesh-bvh tree.
// Works for flat, ball, bull-nose and conical (V-bit / chamfer / drill point) cutters.
import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { Tool } from '../types';

export interface Cutter {
  kind: 'flat' | 'ball' | 'bull' | 'cone';
  /** Radius. */
  R: number;
  /** Bull-nose corner radius. */
  rc: number;
  /** Cone: flat tip radius and tan(half angle). */
  rt: number;
  tanA: number;
}

export function cutterOf(t: Tool): Cutter {
  const R = Math.max(1e-3, t.diameter / 2);
  switch (t.type) {
    case 'ball': return { kind: 'ball', R, rc: R, rt: 0, tanA: 1 };
    case 'bull': return t.cornerRadius > 1e-3 ? { kind: 'bull', R, rc: Math.min(R, t.cornerRadius), rt: 0, tanA: 1 } : { kind: 'flat', R, rc: 0, rt: 0, tanA: 1 };
    case 'vbit': case 'chamfer': case 'drill': {
      const half = Math.max(5, Math.min(89, (t.angle || 90) / 2));
      return { kind: 'cone', R, rc: 0, rt: Math.min(R, Math.max(0, t.tipDiameter / 2)), tanA: Math.tan((half * Math.PI) / 180) };
    }
    default: return { kind: 'flat', R, rc: 0, rt: 0, tanA: 1 };
  }
}

/** Height of the cutter surface above its tip at radial distance d (d ≤ R). */
export function profile(c: Cutter, d: number): number {
  switch (c.kind) {
    case 'flat': return 0;
    case 'ball': return c.R - Math.sqrt(Math.max(0, c.R * c.R - d * d));
    case 'bull': {
      const a = c.R - c.rc;
      if (d <= a) return 0;
      const e = Math.min(c.rc, d - a);
      return c.rc - Math.sqrt(Math.max(0, c.rc * c.rc - e * e));
    }
    case 'cone': return d <= c.rt ? 0 : (d - c.rt) / c.tanA;
  }
}

/** Height of the cutting part (from tip) — where the cutter becomes its full-diameter shank. */
export const profileTop = (c: Cutter) => profile(c, c.R);

export class DropMesh {
  readonly bvh: MeshBVH;
  readonly pos: Float32Array;
  readonly idx: ArrayLike<number>;
  readonly min: [number, number, number];
  readonly max: [number, number, number];
  constructor(positions: Float32Array) {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(positions, 3));
    this.bvh = new MeshBVH(g, { targetLeafSize: 8 });
    this.pos = positions;
    this.idx = g.index!.array as ArrayLike<number>;
    const mn: [number, number, number] = [Infinity, Infinity, Infinity], mx: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) { const v = positions[i + k]!; if (v < mn[k]!) mn[k] = v; if (v > mx[k]!) mx[k] = v; }
    this.min = mn;
    this.max = mx;
  }

  /**
   * Tool-tip Z at (x, y), or -Infinity when the cutter touches nothing.
   * `floor` lets callers skip everything that cannot lift the tool above it.
   */
  drop(c: Cutter, x: number, y: number, floor = -Infinity): number {
    let best = floor;
    let hit = false;
    const R = c.R, P = this.pos, I = this.idx;
    this.bvh.shapecast({
      intersectsBounds: (b) => b.min.x <= x + R && b.max.x >= x - R && b.min.y <= y + R && b.max.y >= y - R && b.max.z > best,
      intersectsRange: (off, count) => {
        for (let t = off; t < off + count; t++) {
          const a = I[t * 3]! * 3, bb = I[t * 3 + 1]! * 3, cc = I[t * 3 + 2]! * 3;
          const z = dropTri(c, x, y, P[a]!, P[a + 1]!, P[a + 2]!, P[bb]!, P[bb + 1]!, P[bb + 2]!, P[cc]!, P[cc + 1]!, P[cc + 2]!, best);
          if (z > best) { best = z; hit = true; }
        }
        return false;
      },
    });
    return hit ? best : -Infinity;
  }

  /** Highest surface point straight above/below (x, y) (a zero-radius probe), or -Infinity outside the part. */
  surfaceZ(x: number, y: number) {
    return this.drop({ kind: 'flat', R: 1e-6, rc: 0, rt: 0, tanA: 1 }, x, y);
  }

  /** Smallest distance from point p to the mesh surface (gouge checks). */
  distance(px: number, py: number, pz: number, within: number): number {
    let best = within;
    const P = this.pos, I = this.idx;
    this.bvh.shapecast({
      intersectsBounds: (b) => b.min.x <= px + best && b.max.x >= px - best && b.min.y <= py + best && b.max.y >= py - best && b.min.z <= pz + best && b.max.z >= pz - best,
      intersectsRange: (off, count) => {
        for (let t = off; t < off + count; t++) {
          const a = I[t * 3]! * 3, bb = I[t * 3 + 1]! * 3, cc = I[t * 3 + 2]! * 3;
          const d = pointTriDist(px, py, pz, P[a]!, P[a + 1]!, P[a + 2]!, P[bb]!, P[bb + 1]!, P[bb + 2]!, P[cc]!, P[cc + 1]!, P[cc + 2]!);
          if (d < best) best = d;
        }
        return false;
      },
    });
    return best;
  }
}

function inTri(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const e = 1e-9;
  const neg = d1 < -e || d2 < -e || d3 < -e;
  const pos = d1 > e || d2 > e || d3 > e;
  return !(neg && pos);
}

/** Tool-tip Z for one triangle (or -Infinity). */
export function dropTri(c: Cutter, x: number, y: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, best = -Infinity): number {
  const R = c.R;
  if (Math.max(az, bz, cz) <= best) return -Infinity;
  let z = -Infinity;
  // vertices
  for (const [vx, vy, vz] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] as const) {
    const d = Math.hypot(vx - x, vy - y);
    if (d <= R) z = Math.max(z, vz - profile(c, d));
  }
  // facet
  let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const nl = Math.hypot(nx, ny, nz);
  if (nl > 1e-12) {
    nx /= nl; ny /= nl; nz /= nl;
    if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
    if (nz > 1e-9) {
      const pd = nx * ax + ny * ay + nz * az;
      const planeZ = (px: number, py: number) => (pd - nx * px - ny * py) / nz;
      const nxy = Math.hypot(nx, ny);
      const ux = nxy > 1e-12 ? -nx / nxy : 0, uy = nxy > 1e-12 ? -ny / nxy : 0;
      if (c.kind === 'ball' || c.kind === 'bull') {
        const a = c.kind === 'ball' ? 0 : R - c.rc, r = c.kind === 'ball' ? R : c.rc;
        const qx = x + ux * a, qy = y + uy * a;
        // sphere centre height so its distance to the plane is r, contact at centre − r·n
        const zc = (r + pd - nx * qx - ny * qy) / nz;
        const px = qx - r * nx, py = qy - r * ny;
        if (inTri(px, py, ax, ay, bx, by, cx, cy)) z = Math.max(z, zc - r);
      } else if (c.kind === 'flat') {
        const px = x + ux * R, py = y + uy * R;
        if (inTri(px, py, ax, ay, bx, by, cx, cy)) z = Math.max(z, planeZ(px, py));
      } else {
        const s = nxy / nz;
        const steep = s > 1 / c.tanA;
        const rr = steep ? R : c.rt;
        const px = x + ux * rr, py = y + uy * rr;
        if (inTri(px, py, ax, ay, bx, by, cx, cy)) z = Math.max(z, planeZ(px, py) - profile(c, rr));
      }
    }
  }
  // edges
  z = Math.max(z, dropEdge(c, x, y, ax, ay, az, bx, by, bz), dropEdge(c, x, y, bx, by, bz, cx, cy, cz), dropEdge(c, x, y, cx, cy, cz, ax, ay, az));
  return z;
}

function dropEdge(c: Cutter, x: number, y: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): number {
  const R = c.R;
  const dx = x2 - x1, dy = y2 - y1;
  const L2 = dx * dx + dy * dy;
  if (L2 < 1e-18) return -Infinity;
  // parameter range where the edge is within R (xy) of the centre
  const fx = x1 - x, fy = y1 - y;
  const b = 2 * (fx * dx + fy * dy), cq = fx * fx + fy * fy - R * R;
  const disc = b * b - 4 * L2 * cq;
  if (disc < 0) return -Infinity;
  const sq = Math.sqrt(disc);
  const t0 = Math.max(0, (-b - sq) / (2 * L2)), t1 = Math.min(1, (-b + sq) / (2 * L2));
  if (t0 > t1) return -Infinity;
  const zAt = (t: number) => z1 + (z2 - z1) * t;
  if (c.kind === 'flat') return Math.max(zAt(t0), zAt(t1));
  if (c.kind === 'ball') {
    // in the vertical plane of the edge: circle of radius r' around the foot point touches the line from above
    const L = Math.sqrt(L2);
    const ex = dx / L, ey = dy / L;
    const u0 = (x - x1) * ex + (y - y1) * ey; // foot parameter (mm along the edge)
    const d = Math.abs((x - x1) * ey - (y - y1) * ex);
    if (d > R) return -Infinity;
    const rr = Math.sqrt(R * R - d * d);
    const m = (z2 - z1) / L;
    const k = Math.sqrt(1 + m * m);
    const zc = z1 + m * u0 + rr * k;
    const uc = u0 + (rr * m) / k;
    if (uc < 0 || uc > L) return -Infinity;
    return zc - R;
  }
  // bull / cone: tip(t) = z(t) − h(d(t)) is concave along the edge → ternary search for its maximum
  const f = (t: number) => zAt(t) - profile(c, Math.min(R, Math.hypot(x1 + dx * t - x, y1 + dy * t - y)));
  let lo = t0, hi = t1;
  for (let i = 0; i < 48 && hi - lo > 1e-9; i++) {
    const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
    if (f(m1) < f(m2)) lo = m1; else hi = m2;
  }
  return Math.max(f((lo + hi) / 2), f(t0), f(t1));
}

/** Exact point–triangle distance (Ericson, Real-Time Collision Detection 5.1.5). */
export function pointTriDist(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const dist = (qx: number, qy: number, qz: number) => Math.hypot(px - qx, py - qy, pz - qz);
  if (d1 <= 0 && d2 <= 0) return dist(ax, ay, az);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return dist(bx, by, bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return dist(ax + abx * v, ay + aby * v, az + abz * v); }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return dist(cx, cy, cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return dist(ax + acx * w, ay + acy * w, az + acz * w); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return dist(bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w); }
  const den = 1 / (va + vb + vc);
  const v = vb * den, w = vc * den;
  return dist(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}
