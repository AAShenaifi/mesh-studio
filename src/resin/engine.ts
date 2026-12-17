// Resin slicing in a worker: hollowing with drain holes, automatic supports with a raft, layer pictures, islands.
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { weld } from '../geometry/meshOps';
import type { Island, ResinPrinter, ResinResult, ResinSettings } from './types';

type V3 = [number, number, number];
export interface ResinJob { positions: Float32Array; printer: ResinPrinter; settings: ResinSettings }

// ---------------------------------------------------------------- PNG (grey, 8 bit)

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(parts: Uint8Array[]) { let c = 0xffffffff; for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC[(c ^ p[i]!) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
// Layer pictures are long runs of black and white: a run-length deflate with the fixed codes is small and quick.
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const LEN_CODE = new Uint16Array(259), LEN_OFF = new Uint16Array(259);
for (let c = 0; c < 29; c++) for (let l = LEN_BASE[c]!; l < (c < 28 ? LEN_BASE[c + 1]! : 259); l++) { LEN_CODE[l] = 257 + c; LEN_OFF[l] = l - LEN_BASE[c]!; }
const rev = (code: number, n: number) => { let r = 0; for (let i = 0; i < n; i++) { r = (r << 1) | (code & 1); code >>= 1; } return r; };
const FIXED = Array.from({ length: 288 }, (_, v) => (v < 144 ? [rev(0x30 + v, 8), 8] : v < 256 ? [rev(0x190 + v - 144, 9), 9] : v < 280 ? [rev(v - 256, 7), 7] : [rev(0xc0 + v - 280, 8), 8]) as [number, number]);
export function zlibRuns(data: Uint8Array): Uint8Array {
  let out = new Uint8Array(Math.max(1024, data.length >> 3)), n = 0, acc = 0, bits = 0;
  const put = (v: number, k: number) => {
    acc |= v << bits; bits += k;
    while (bits >= 8) { if (n >= out.length) { const o = new Uint8Array(out.length * 2); o.set(out); out = o; } out[n++] = acc & 255; acc >>>= 8; bits -= 8; }
  };
  const sym = (v: number) => { const f = FIXED[v]!; put(f[0], f[1]); };
  put(0x78, 8); put(0x01, 8);
  put(1, 1); put(1, 2); // last block, fixed codes
  let a = 1, b = 0;
  for (let i = 0; i < data.length;) {
    const v = data[i]!;
    let r = 1;
    while (i + r < data.length && data[i + r] === v && r < 1 << 30) r++;
    sym(v);
    let left = r - 1;
    while (left >= 3) { const l = Math.min(258, left); const c = LEN_CODE[l]!; sym(c); const e = LEN_EXTRA[c - 257]!; if (e) put(LEN_OFF[l]!, e); put(0, 5); left -= l; }
    while (left-- > 0) sym(v);
    // Adler-32 of the run
    b = (b + (r % 65521) * a + v * (((r * (r + 1)) / 2) % 65521)) % 65521;
    a = (a + ((r * v) % 65521)) % 65521;
    i += r;
  }
  sym(256);
  if (bits) put(0, 8 - bits);
  const res = new Uint8Array(n + 4);
  res.set(out.subarray(0, n));
  new DataView(res.buffer).setUint32(n, ((b << 16) | a) >>> 0);
  return res;
}
async function zlib(data: Uint8Array): Promise<Uint8Array> { return zlibRuns(data); }
/** Grey picture as a PNG file; `rows` holds one filter byte (0) before each row. */
export async function greyPng(w: number, h: number, rows: Uint8Array): Promise<Blob> {
  const chunk = (type: string, data: Uint8Array) => {
    const t = new TextEncoder().encode(type), len = new Uint8Array(4), crc = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, data.length);
    new DataView(crc.buffer).setUint32(0, crc32([t, data]));
    return [len, t, data, crc];
  };
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 0;
  return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), ...chunk('IHDR', ihdr), ...chunk('IDAT', await zlib(rows)), ...chunk('IEND', new Uint8Array(0))] as BlobPart[], { type: 'image/png' });
}

// ---------------------------------------------------------------- picture of one layer

/** Fills polygons (even-odd) into rows of grey pixels with exact coverage across, `ss` samples down each pixel. */
export function rasterize(loops: Array<Array<[number, number]>>, P: ResinPrinter, ss: number, rows: Uint8Array, cov: Float32Array): number {
  const W = P.resX, H = P.resY, px = P.width / W, py = P.depth / H;
  rows.fill(0);
  type E = { y0: number; y1: number; x0: number; dx: number };
  const edges: E[] = [];
  let ylo = Infinity, yhi = -Infinity;
  for (const l of loops) for (let i = 0; i < l.length; i++) {
    // screen pixels: x to the right, row 0 at the back (+Y)
    const a = l[i]!, b = l[(i + 1) % l.length]!;
    let ax = (a[0] + P.width / 2) / px, ay = (P.depth / 2 - a[1]) / py, bx = (b[0] + P.width / 2) / px, by = (P.depth / 2 - b[1]) / py;
    if (P.mirror) { ax = W - ax; bx = W - bx; }
    if (ay === by) continue;
    const [x0, y0, x1, y1] = ay < by ? [ax, ay, bx, by] : [bx, by, ax, ay];
    edges.push({ y0, y1, x0, dx: (x1 - x0) / (y1 - y0) });
    ylo = Math.min(ylo, y0); yhi = Math.max(yhi, y1);
  }
  let lit = 0;
  if (!edges.length) return 0;
  edges.sort((p, q) => p.y0 - q.y0);
  const r0 = Math.max(0, Math.floor(ylo)), r1 = Math.min(H - 1, Math.ceil(yhi));
  let next = 0;
  const active: E[] = [];
  const xs: number[] = [];
  for (let r = r0; r <= r1; r++) {
    cov.fill(0);
    let any = false;
    for (let s = 0; s < ss; s++) {
      const y = r + (s + 0.5) / ss;
      while (next < edges.length && edges[next]!.y0 <= y) active.push(edges[next++]!);
      xs.length = 0;
      for (let k = active.length - 1; k >= 0; k--) { const e = active[k]!; if (e.y1 <= y) { active.splice(k, 1); continue; } if (e.y0 <= y) xs.push(e.x0 + (y - e.y0) * e.dx); }
      if (xs.length < 2) continue;
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(0, Math.min(W, xs[k]!)), b = Math.max(0, Math.min(W, xs[k + 1]!));
        if (b <= a) continue;
        any = true;
        const ia = Math.floor(a), ib = Math.floor(b);
        if (ia === ib) { cov[ia]! += (b - a) / ss; continue; }
        cov[ia]! += (ia + 1 - a) / ss;
        for (let c = ia + 1; c < ib; c++) cov[c]! += 1 / ss;
        if (ib < W) cov[ib]! += (b - ib) / ss;
      }
    }
    if (!any) continue;
    const o = r * (W + 1) + 1;
    for (let c = 0; c < W; c++) {
      const v = cov[c]!;
      if (v <= 0) continue;
      const g = ss === 1 ? (v >= 0.5 ? 255 : 0) : Math.min(255, Math.round(v * 255));
      rows[o + c] = g;
      lit += g / 255;
    }
  }
  return lit * px * py;
}

// ---------------------------------------------------------------- geometry

function solidOf(M: ManifoldToplevel, positions: Float32Array): Manifold {
  const { index, verts, count } = weld(positions, 1e-5);
  const m = new M.Mesh({ numProp: 3, vertProperties: verts.slice(0, count * 3), triVerts: index });
  m.merge();
  let s: Manifold;
  try { s = new M.Manifold(m); } catch { throw new Error('The model is not watertight. Repair it in the Model tab first.'); }
  if (s.status() !== 'NoError') { s.delete(); throw new Error('The model is not watertight. Repair it in the Model tab first.'); }
  return s;
}
function soupOf(m: Manifold): Float32Array {
  const g = m.getMesh(), out = new Float32Array(g.numTri * 9);
  for (let t = 0; t < g.numTri; t++) for (let k = 0; k < 3; k++) { const v = g.triVerts[t * 3 + k]!; for (let j = 0; j < 3; j++) out[t * 9 + k * 3 + j] = g.vertProperties[v * g.numProp + j]!; }
  return out;
}
function bvhOf(soup: Float32Array) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(soup.slice(), 3));
  return new MeshBVH(g);
}

/** The cavity of a hollowed solid: everything deeper than `wall` inside. */
function cavityOf(M: ManifoldToplevel, solid: Manifold, soup: Float32Array, wall: number): Manifold {
  const bb = solid.boundingBox();
  const size = [0, 1, 2].map((k) => bb.max[k]! - bb.min[k]!);
  if (Math.min(...size) <= wall * 2.2) throw new Error(`The model is too thin to hollow with ${wall} mm walls.`);
  const bvh = bvhOf(soup), p = new Vector3(), hit = { point: new Vector3(), distance: 0, faceIndex: 0 }, ray = new Ray(new Vector3(), new Vector3(1, 0.000123, 0.000317).normalize());
  const far = wall * 4;
  const sdf = (v: V3) => {
    p.set(v[0], v[1], v[2]);
    const d = bvh.closestPointToPoint(p, hit as never, 0, far) ? hit.distance : far;
    if (d < wall * 0.98) return d - wall;
    ray.origin.copy(p);
    return (bvh.raycast(ray, DoubleSide).length % 2 === 1 ? d : -d) - wall;
  };
  const edge = Math.max(Math.max(...size) / 110, wall / 2.5, 0.25);
  return M.Manifold.levelSet(sdf, { min: [bb.min[0], bb.min[1], bb.min[2]], max: [bb.max[0], bb.max[1], bb.max[2]] }, edge, 0);
}

interface Tip { p: V3; n: V3 }

/** Where the part must be held up: downward faces seen from below, and the lowest point of every island. */
function supportPoints(soup: Float32Array, s: ResinSettings['supports'], islands: Array<{ x: number; y: number; z: number }>, zmin: number): Tip[] {
  const bvh = bvhOf(soup), lim = -Math.cos(((90 - Math.max(5, Math.min(85, s.angle))) * Math.PI) / 180);
  const step = Math.max(0.6, 12 / Math.max(0.5, s.density));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < soup.length; i += 3) { x0 = Math.min(x0, soup[i]!); x1 = Math.max(x1, soup[i]!); y0 = Math.min(y0, soup[i + 1]!); y1 = Math.max(y1, soup[i + 1]!); }
  const out: Tip[] = [];
  const ray = new Ray(new Vector3(), new Vector3(0, 0, 1));
  const n = new Vector3();
  const pos = bvh.geometry.getAttribute('position') as BufferAttribute, idx = bvh.geometry.index!;
  const normalOf = (f: number) => {
    const a = new Vector3().fromBufferAttribute(pos, idx.getX(f * 3)), b = new Vector3().fromBufferAttribute(pos, idx.getX(f * 3 + 1)), c = new Vector3().fromBufferAttribute(pos, idx.getX(f * 3 + 2));
    return n.copy(b.sub(a).cross(c.sub(a))).normalize();
  };
  // a slightly shifted grid, so that rows of points do not fall exactly on edges
  for (let y = y0 + step * 0.37; y < y1; y += step) for (let x = x0 + step * 0.41; x < x1; x += step) {
    ray.origin.set(x, y, zmin - 1);
    const hits = bvh.raycast(ray, DoubleSide).sort((a, b) => a.distance - b.distance);
    for (let k = 0; k < hits.length; k += 2) {
      const h = hits[k]!;
      if (h.faceIndex == null) continue;
      const nn = normalOf(h.faceIndex);
      // the first, third … crossing enters the part from below: only steep enough undersides need support
      if (nn.z < lim) out.push({ p: [h.point.x, h.point.y, h.point.z], n: [nn.x, nn.y, nn.z] });
      if (!s.minis) break;
    }
  }
  for (const i of islands) {
    ray.origin.set(i.x, i.y, i.z - 0.5);
    const h = bvh.raycastFirst(ray, DoubleSide);
    if (h && h.faceIndex != null && !out.some((t) => Math.hypot(t.p[0] - h.point.x, t.p[1] - h.point.y) < Math.min(step * 0.5, s.tip * 0.6) && Math.abs(t.p[2] - h.point.z) < 0.3)) { const nn = normalOf(h.faceIndex); out.push({ p: [h.point.x, h.point.y, h.point.z], n: [nn.x, nn.y, nn.z] }); }
  }
  return out;
}

/** Pillars with a pointed head under every tip, standing on a raft or on the part below. */
function buildSupports(M: ManifoldToplevel, tips: Tip[], soup: Float32Array, s: ResinSettings['supports']): { solid: Manifold | null; used: number; onPart: number } {
  const bvh = bvhOf(soup), ray = new Ray(new Vector3(), new Vector3(0, 0, -1));
  const parts: Manifold[] = [], feet: Array<[number, number]> = [];
  const rt = Math.max(0.1, s.tip / 2), rs = Math.max(rt, s.shaft / 2), L = Math.max(0.5, s.tipLength), raft = Math.max(0, s.raft);
  let onPart = 0;
  const cone = (a: V3, b: V3, ra: number, rb: number) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as V3, h = Math.hypot(...d);
    if (h < 1e-3) return null;
    const c = M.Manifold.cylinder(h, ra, rb, 12, false);
    // turn +Z onto a → b
    const z = d.map((x) => x / h) as V3, ax: V3 = Math.abs(z[2]) > 0.999 ? [1, 0, 0] : [-z[1], z[0], 0];
    const ang = Math.acos(Math.max(-1, Math.min(1, z[2]))) * (180 / Math.PI);
    const al = Math.hypot(...ax) || 1;
    if (ang < 1e-6) return c.translate(a);
    const turned = rotAbout(c, ax.map((x) => x / al) as V3, ang);
    c.delete();
    const out = turned.translate(a);
    turned.delete();
    return out;
  };
  function rotAbout(m: Manifold, a: V3, deg: number): Manifold {
    const t = (deg * Math.PI) / 180, c = Math.cos(t), s2 = Math.sin(t), C = 1 - c, [x, y, z] = a;
    return m.transform([c + x * x * C, y * x * C + z * s2, z * x * C - y * s2, 0, x * y * C - z * s2, c + y * y * C, z * y * C + x * s2, 0, x * z * C + y * s2, y * z * C - x * s2, c + z * z * C, 0, 0, 0, 0, 1] as never);
  }
  let used = 0;
  for (const t of tips) {
    // the head leans along the surface normal a little, then goes straight down
    const top: V3 = [t.p[0] - t.n[0] * rt * 0.6, t.p[1] - t.n[1] * rt * 0.6, t.p[2] - t.n[2] * rt * 0.6];
    const off = Math.min(L * 0.5, 1.5), lean: V3 = [t.n[0] * off * 0.5, t.n[1] * off * 0.5, 0];
    const bot: V3 = [t.p[0] + lean[0], t.p[1] + lean[1], t.p[2] - L];
    if (bot[2] < raft + 0.3) continue;
    ray.origin.set(bot[0], bot[1], bot[2] - 0.05);
    const below = bvh.raycastFirst(ray, DoubleSide);
    let foot = raft;
    if (below && below.point.z > raft) {
      if (!s.minis || bot[2] - below.point.z < L * 1.5) continue;
      foot = below.point.z + L * 0.6;
      onPart++;
    }
    const head = cone(top, bot, rt, rs);
    if (!head) continue;
    parts.push(head);
    if (foot === raft) { parts.push(M.Manifold.cylinder(bot[2] - foot + 0.01, rs, rs * 1.6, 12, false).translate([bot[0], bot[1], foot])); feet.push([bot[0], bot[1]]); }
    else { parts.push(M.Manifold.cylinder(bot[2] - foot + 0.01, rs, rs, 12, false).translate([bot[0], bot[1], foot])); const c2 = cone([bot[0], bot[1], foot], [bot[0], bot[1], below!.point.z - 0.2], rs, rt); if (c2) parts.push(c2); }
    used++;
  }
  if (feet.length && raft > 0) {
    // the raft: the outline around all feet, a little wider
    const pts = feet.flatMap(([x, y]) => Array.from({ length: 8 }, (_, k) => [x + Math.cos((k / 8) * 2 * Math.PI) * (rs * 1.6 + 2), y + Math.sin((k / 8) * 2 * Math.PI) * (rs * 1.6 + 2)] as [number, number]));
    const cs = M.CrossSection.hull(pts as never);
    parts.push(cs.extrude(raft));
    cs.delete();
  }
  if (!parts.length) return { solid: null, used: 0, onPart: 0 };
  const all = M.Manifold.union(parts);
  parts.forEach((p) => p.delete());
  return { solid: all, used, onPart };
}

/** Layer outlines, bottom up; the layer at height z is cut through its middle. */
function layerSections(solid: Manifold, layer: number, top: number): CrossSection[] {
  const n = Math.max(1, Math.ceil(top / layer - 1e-6)), out: CrossSection[] = [];
  for (let i = 0; i < n; i++) out.push(solid.slice((i + 0.5) * layer));
  return out;
}

/** Pieces of a layer that touch nothing in the layer under them. */
function findIslands(M: ManifoldToplevel, secs: CrossSection[], layer: number, onLayer?: (i: number, n: number) => void): Island[] {
  const out: Island[] = [];
  let t0 = performance.now();
  for (let i = 1; i < secs.length; i++) {
    if (onLayer && performance.now() - t0 > 250) { onLayer(i, secs.length); t0 = performance.now(); }
    const below = secs[i - 1]!;
    if (secs[i]!.isEmpty()) continue;
    for (const piece of secs[i]!.decompose()) {
      const a = piece.area();
      if (a < 1e-4) { piece.delete(); continue; }
      const touch = piece.intersect(below), t = touch.area();
      touch.delete();
      if (t < Math.min(a * 0.05, 0.01)) { const b = piece.bounds(); out.push({ layer: i, x: (b.min[0] + b.max[0]) / 2, y: (b.min[1] + b.max[1]) / 2, area: a }); }
      piece.delete();
    }
    void M; void layer;
  }
  return out;
}

export async function runResin(M: ManifoldToplevel, job: ResinJob, progress: (f: number, what: string) => void): Promise<ResinResult> {
  const { printer: P, settings: S } = job;
  const warnings: string[] = [];
  const mem: Array<{ delete(): void }> = [];
  const keep = <T extends { delete(): void }>(x: T) => { mem.push(x); return x; };
  try {
    progress(0, 'Reading the model');
    let model = keep(solidOf(M, job.positions));
    let closedCavities = 0;
    if (S.hollow.on) {
      progress(0.05, 'Hollowing');
      const cavity = keep(cavityOf(M, model, job.positions, S.hollow.wall));
      if (cavity.isEmpty()) warnings.push('The model is too thin to hollow; it stays solid.');
      else {
        let shell = keep(model.subtract(cavity));
        const holes: Manifold[] = [];
        for (const d of S.hollow.drains) {
          const L = S.hollow.wall * 3 + 2, r = Math.max(0.3, d.diameter / 2), n = d.dir, l = Math.hypot(...n) || 1, z: V3 = [n[0] / l, n[1] / l, n[2] / l];
          const start: V3 = [d.at[0] - z[0] * (L - 1), d.at[1] - z[1] * (L - 1), d.at[2] - z[2] * (L - 1)];
          const c = M.Manifold.cylinder(L, r, r, 24, false);
          const ax: V3 = Math.abs(z[2]) > 0.999 ? [1, 0, 0] : [-z[1], z[0], 0], al = Math.hypot(...ax), t = Math.acos(Math.max(-1, Math.min(1, z[2])));
          const [x, y, w] = ax.map((q) => q / al) as V3, cc = Math.cos(t), ss = Math.sin(t), C = 1 - cc;
          holes.push(keep(c.transform([cc + x * x * C, y * x * C + w * ss, w * x * C - y * ss, 0, x * y * C - w * ss, cc + y * y * C, w * y * C + x * ss, 0, x * w * C + y * ss, y * w * C - x * ss, cc + w * w * C, 0, 0, 0, 0, 1] as never).translate(start)));
          c.delete();
        }
        // which cavities a drain reaches
        for (const piece of cavity.decompose()) {
          keep(piece);
          if (!holes.some((h) => { const x = piece.intersect(h); const v = x.volume(); x.delete(); return v > 1e-6; })) closedCavities++;
        }
        if (holes.length) shell = keep(shell.subtract(keep(M.Manifold.union(holes))));
        model = shell;
        if (closedCavities) warnings.push(`${closedCavities} hollow space${closedCavities > 1 ? 's have' : ' has'} no drain hole: liquid resin stays inside and the suction can tear the print. Add drain holes near the bottom.`);
      }
    }
    // stand the part on the plate, lifted when it gets supports
    const bb0 = model.boundingBox();
    const cx = (bb0.min[0] + bb0.max[0]) / 2, cy = (bb0.min[1] + bb0.max[1]) / 2;
    const lift = S.supports.on ? Math.max(S.supports.raft + S.supports.tipLength + 1, S.supports.lift) : 0;
    model = keep(model.translate([-cx, -cy, lift - bb0.min[2]]));
    const bb = model.boundingBox();
    if (bb.max[0] - bb.min[0] > P.width || bb.max[1] - bb.min[1] > P.depth) warnings.push(`The model (${(bb.max[0] - bb.min[0]).toFixed(1)} × ${(bb.max[1] - bb.min[1]).toFixed(1)} mm) is larger than the screen (${P.width} × ${P.depth} mm).`);
    if (bb.max[2] > P.height) warnings.push(`The model is ${bb.max[2].toFixed(1)} mm high; the printer reaches ${P.height} mm.`);
    const soup = soupOf(model);
    let all = model, supportMesh: Float32Array = new Float32Array(0), used = 0;
    if (S.supports.on) {
      progress(0.15, 'Finding islands');
      const secs = layerSections(model, S.layer, bb.max[2]);
      const isl = findIslands(M, secs, S.layer, (i, n) => progress(0.15 + (0.1 * i) / n, `Finding islands: layer ${i} of ${n}`)).map((i) => ({ x: i.x, y: i.y, z: (i.layer + 0.5) * S.layer }));
      secs.forEach((x) => x.delete());
      progress(0.25, 'Placing supports');
      const tips = supportPoints(soup, S.supports, isl, bb.min[2]);
      const sup = buildSupports(M, tips, soup, S.supports);
      used = sup.used;
      if (sup.solid) {
        keep(sup.solid);
        supportMesh = soupOf(sup.solid);
        all = keep(model.add(sup.solid));
        if (sup.onPart) warnings.push(`${sup.onPart} support${sup.onPart > 1 ? 's stand' : ' stands'} on the part itself: they leave marks there.`);
      }
      if (!used) warnings.push('No supports were needed or none could be placed.');
    }
    const top = all.boundingBox().max[2];
    const secs = layerSections(all, S.layer, top).map((x) => keep(x));
    progress(0.35, 'Checking islands');
    const islands = findIslands(M, secs, S.layer, (i, n) => progress(0.35, `Checking islands: layer ${i} of ${n}`)).filter((i) => i.layer >= 1);
    if (islands.length) warnings.push(`${islands.length} island${islands.length > 1 ? 's' : ''} start${islands.length > 1 ? '' : 's'} in mid air: ${islands.length > 1 ? 'they print' : 'it prints'} onto nothing and fail${islands.length > 1 ? '' : 's'}. Add supports there.`);
    const W = P.resX, rows = new Uint8Array((W + 1) * P.resY), cov = new Float32Array(W + 1);
    const images: Blob[] = [], areas = new Float32Array(secs.length);
    let t0 = performance.now();
    for (let i = 0; i < secs.length; i++) {
      areas[i] = rasterize(secs[i]!.toPolygons() as Array<Array<[number, number]>>, P, Math.max(1, Math.min(16, Math.round(S.antialias))), rows, cov);
      images.push(await greyPng(W, P.resY, rows));
      if (performance.now() - t0 > 250) { progress(0.35 + (0.65 * i) / secs.length, `Layer ${i + 1} of ${secs.length}`); t0 = performance.now(); }
    }
    const volume = all.volume();
    const per = (k: number) => (k < S.bottomLayers ? S.bottomExposure : S.exposure) + S.lightOff + (S.lift / Math.max(1, S.liftSpeed) + S.lift / Math.max(1, S.retractSpeed)) * 60;
    let time = 0;
    for (let i = 0; i < secs.length; i++) time += per(i);
    return { layers: secs.length, areas, images, volume, time, islands, closedCavities, supportPoints: used, mesh: soup, supportMesh, warnings };
  } finally {
    mem.forEach((x) => { try { x.delete(); } catch { /* shared */ } });
  }
}
