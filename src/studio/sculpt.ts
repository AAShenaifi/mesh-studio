// Sculpt mode: brush strokes deform the active object's vertices directly (Blender's sculpt brushes).
import { Box3, BufferAttribute, Float32BufferAttribute, Sphere, Vector3, type BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { topo, type Poly, type V3 } from './mesh/poly';
import type { BrushSettings } from './types';

export interface SculptSession {
  objId: string;
  /** Mesh the session was built from (positions change in place while stroking). */
  mesh: Poly;
  geometry: BufferGeometry;
  bvh: MeshBVH;
  pos: Float32Array;
  nor: Float32Array;
  color: Float32Array;
  mask: Float32Array;
  /** Vertex neighbours (CSR) for smoothing. */
  nbo: Uint32Array;
  nb: Uint32Array;
  /** Triangles around each vertex (CSR) for normal updates. */
  vto: Uint32Array;
  vt: Uint32Array;
  index: Uint32Array;
  /** Per-stroke state. */
  stroke: StrokeState | null;
}

interface StrokeState {
  /** Positions at stroke start (grab, layer). */
  start: Float32Array;
  layer: Float32Array | null;
  grab: { verts: Uint32Array; weights: Float32Array; origin: V3 } | null;
  lastDab: V3 | null;
  touched: Set<number>;
}

export function buildSession(objId: string, mesh: Poly, geometry: BufferGeometry, mask?: Float32Array): SculptSession {
  const nv = mesh.v.length / 3;
  const pos = (geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
  const nor = (geometry.getAttribute('normal') as BufferAttribute).array as Float32Array;
  const m = mask && mask.length === nv ? mask : new Float32Array(nv);
  const color = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++) { const c = 1 - m[i]! * 0.7; color[i * 3] = c; color[i * 3 + 1] = c; color[i * 3 + 2] = c; }
  geometry.setAttribute('color', new Float32BufferAttribute(color, 3));
  const index = (geometry.getIndex()!.array as Uint32Array).slice();
  const bvh = new MeshBVH(geometry);
  (geometry as unknown as { boundsTree: unknown }).boundsTree = bvh;
  // neighbours from mesh edges
  const t = topo(mesh);
  const nbo = new Uint32Array(nv + 1);
  for (let v = 0; v < nv; v++) nbo[v + 1] = nbo[v]! + (t.veo[v + 1]! - t.veo[v]!);
  const nb = new Uint32Array(nbo[nv]!);
  for (let v = 0; v < nv; v++) {
    let k = nbo[v]!;
    for (let j = t.veo[v]!; j < t.veo[v + 1]!; j++) {
      const e = t.ve[j]!;
      nb[k++] = t.edges[e * 2] === v ? t.edges[e * 2 + 1]! : t.edges[e * 2]!;
    }
  }
  // vertex → triangles (from the original index; the BVH reorders triangles in the geometry)
  const tri = index;
  const cnt = new Uint32Array(nv);
  for (let i = 0; i < tri.length; i++) cnt[tri[i]!]!++;
  const vto = new Uint32Array(nv + 1);
  for (let v = 0; v < nv; v++) vto[v + 1] = vto[v]! + cnt[v]!;
  const vt = new Uint32Array(vto[nv]!);
  const fill = new Uint32Array(nv);
  for (let i = 0; i < tri.length; i++) { const v = tri[i]!; vt[vto[v]! + fill[v]!++] = Math.floor(i / 3); }
  return { objId, mesh, geometry, bvh, pos, nor, color, mask: m, nbo, nb, vto, vt, index, stroke: null };
}

// ---------------------------------------------------------------- helpers

function falloff(kind: BrushSettings['falloff'], d: number): number {
  const x = Math.max(0, Math.min(1, d));
  switch (kind) {
    case 'constant': return 1;
    case 'linear': return 1 - x;
    case 'sharp': return (1 - x) * (1 - x);
    case 'sphere': return Math.sqrt(1 - x * x);
    default: { const s = 1 - x; return s * s * (3 - 2 * s); }
  }
}

/** Vertices within `r` of `c` (via the BVH). */
function vertsInSphere(s: SculptSession, c: V3, r: number): number[] {
  const sphere = new Sphere(new Vector3(...c), r);
  const out = new Set<number>();
  const idx = s.geometry.getIndex()!;
  const r2 = r * r;
  const P = s.pos;
  s.bvh.shapecast({
    intersectsBounds: (box: Box3) => sphere.intersectsBox(box),
    intersectsTriangle: (_tri, i) => {
      for (let k = 0; k < 3; k++) {
        const v = idx.getX(i * 3 + k);
        if (out.has(v)) continue;
        const dx = P[v * 3]! - c[0], dy = P[v * 3 + 1]! - c[1], dz = P[v * 3 + 2]! - c[2];
        if (dx * dx + dy * dy + dz * dz <= r2) out.add(v);
      }
      return false;
    },
  });
  return [...out];
}

function updateNormals(s: SculptSession, verts: Iterable<number>) {
  const tris = new Set<number>();
  const vs = new Set<number>();
  for (const v of verts) {
    vs.add(v);
    for (let k = s.vto[v]!; k < s.vto[v + 1]!; k++) tris.add(s.vt[k]!);
  }
  // all vertices of the touched triangles need fresh normals
  for (const t of tris) for (let k = 0; k < 3; k++) vs.add(s.index[t * 3 + k]!);
  const P = s.pos;
  for (const v of vs) {
    let x = 0, y = 0, z = 0;
    for (let k = s.vto[v]!; k < s.vto[v + 1]!; k++) {
      const t = s.vt[k]!;
      const a = s.index[t * 3]! * 3, b = s.index[t * 3 + 1]! * 3, c = s.index[t * 3 + 2]! * 3;
      const ux = P[b]! - P[a]!, uy = P[b + 1]! - P[a + 1]!, uz = P[b + 2]! - P[a + 2]!;
      const wx = P[c]! - P[a]!, wy = P[c + 1]! - P[a + 1]!, wz = P[c + 2]! - P[a + 2]!;
      x += uy * wz - uz * wy;
      y += uz * wx - ux * wz;
      z += ux * wy - uy * wx;
    }
    const l = Math.hypot(x, y, z) || 1;
    s.nor[v * 3] = x / l;
    s.nor[v * 3 + 1] = y / l;
    s.nor[v * 3 + 2] = z / l;
  }
}

function markDirty(s: SculptSession, touched: Iterable<number>) {
  updateNormals(s, touched);
  (s.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
  (s.geometry.getAttribute('normal') as BufferAttribute).needsUpdate = true;
  s.bvh.refit();
  s.geometry.computeBoundingSphere();
}

export function refreshMaskColors(s: SculptSession) {
  for (let i = 0; i < s.mask.length; i++) {
    const c = 1 - s.mask[i]! * 0.7;
    s.color[i * 3] = c; s.color[i * 3 + 1] = c; s.color[i * 3 + 2] = c;
  }
  (s.geometry.getAttribute('color') as BufferAttribute).needsUpdate = true;
}

// ---------------------------------------------------------------- strokes

export function beginStroke(s: SculptSession) {
  s.stroke = { start: s.pos.slice(), layer: null, grab: null, lastDab: null, touched: new Set() };
}

/** Applies one dab of the brush (and its mirrored copies). `viewDir` points from the surface to the eye. */
export function dab(s: SculptSession, brush: BrushSettings, center: V3, viewDir: V3, radius: number, opts: { invert: boolean; smooth: boolean; pressure?: number }) {
  if (!s.stroke) beginStroke(s);
  const mirrors: Array<[number, number, number]> = [[1, 1, 1]];
  if (brush.symmetry.x) mirrors.push(...mirrors.map(([a, b, c]) => [-a, b, c] as [number, number, number]));
  if (brush.symmetry.y) mirrors.push(...mirrors.map(([a, b, c]) => [a, -b, c] as [number, number, number]));
  if (brush.symmetry.z) mirrors.push(...mirrors.map(([a, b, c]) => [a, b, -c] as [number, number, number]));
  for (const [mx, my, mz] of mirrors) {
    const c: V3 = [center[0] * mx, center[1] * my, center[2] * mz];
    const vd: V3 = [viewDir[0] * mx, viewDir[1] * my, viewDir[2] * mz];
    applyDab(s, brush, c, vd, radius, opts, mx * my * mz);
  }
  s.stroke!.lastDab = center;
}

function applyDab(s: SculptSession, brush: BrushSettings, c: V3, view: V3, r: number, opts: { invert: boolean; smooth: boolean; pressure?: number }, _mirror: number) {
  const type = opts.smooth ? 'smooth' : brush.type;
  if (type === 'grab') return; // handled by grabTo
  let verts = vertsInSphere(s, c, r);
  if (!verts.length) return;
  const P = s.pos, N = s.nor, M = s.mask;
  if (brush.frontOnly && type !== 'mask') verts = verts.filter((v) => N[v * 3]! * view[0] + N[v * 3 + 1]! * view[1] + N[v * 3 + 2]! * view[2] > -0.2);
  const w = new Float32Array(verts.length);
  // area normal and centre
  let an: V3 = [0, 0, 0];
  let ac: V3 = [0, 0, 0];
  let tw = 0;
  verts.forEach((v, i) => {
    const d = Math.hypot(P[v * 3]! - c[0], P[v * 3 + 1]! - c[1], P[v * 3 + 2]! - c[2]) / r;
    const f = falloff(brush.falloff, d) * (type === 'mask' ? 1 : 1 - M[v]!);
    w[i] = f;
    an = [an[0] + N[v * 3]! * f, an[1] + N[v * 3 + 1]! * f, an[2] + N[v * 3 + 2]! * f];
    ac = [ac[0] + P[v * 3]! * f, ac[1] + P[v * 3 + 1]! * f, ac[2] + P[v * 3 + 2]! * f];
    tw += f;
  });
  if (tw <= 0) return;
  const al = Math.hypot(...an) || 1;
  an = [an[0] / al, an[1] / al, an[2] / al];
  ac = [ac[0] / tw, ac[1] / tw, ac[2] / tw];
  const sign = opts.invert ? -1 : 1;
  const k = brush.strength * (opts.pressure ?? 1);
  const touched = s.stroke!.touched;
  const step = r * 0.1 * k;
  switch (type) {
    case 'mask': {
      verts.forEach((v, i) => { M[v] = Math.max(0, Math.min(1, M[v]! + sign * w[i]! * k)); });
      refreshMaskColors(s);
      return;
    }
    case 'draw':
    case 'blob':
    case 'crease': {
      verts.forEach((v, i) => {
        let dx = an[0] * step * sign * w[i]!, dy = an[1] * step * sign * w[i]!, dz = an[2] * step * sign * w[i]!;
        if (type === 'blob') {
          // pushes outward like a sphere around the brush centre
          const ox = P[v * 3]! - c[0], oy = P[v * 3 + 1]! - c[1], oz = P[v * 3 + 2]! - c[2];
          const ol = Math.hypot(ox, oy, oz) || 1;
          dx += (ox / ol) * step * 0.5 * sign * w[i]!; dy += (oy / ol) * step * 0.5 * sign * w[i]!; dz += (oz / ol) * step * 0.5 * sign * w[i]!;
        }
        if (type === 'crease') {
          // pinch towards the centre while cutting in
          const px = c[0] - P[v * 3]!, py = c[1] - P[v * 3 + 1]!, pz = c[2] - P[v * 3 + 2]!;
          const along = px * an[0] + py * an[1] + pz * an[2];
          dx = -dx + (px - an[0] * along) * 0.15 * k * w[i]!;
          dy = -dy + (py - an[1] * along) * 0.15 * k * w[i]!;
          dz = -dz + (pz - an[2] * along) * 0.15 * k * w[i]!;
        }
        P[v * 3] = P[v * 3]! + dx; P[v * 3 + 1] = P[v * 3 + 1]! + dy; P[v * 3 + 2] = P[v * 3 + 2]! + dz;
        touched.add(v);
      });
      break;
    }
    case 'inflate': {
      verts.forEach((v, i) => {
        const f = step * sign * w[i]!;
        P[v * 3] = P[v * 3]! + N[v * 3]! * f; P[v * 3 + 1] = P[v * 3 + 1]! + N[v * 3 + 1]! * f; P[v * 3 + 2] = P[v * 3 + 2]! + N[v * 3 + 2]! * f;
        touched.add(v);
      });
      break;
    }
    case 'layer': {
      const st = s.stroke!;
      if (!st.layer) st.layer = new Float32Array(P.length / 3);
      const h = brush.layerHeight;
      verts.forEach((v, i) => {
        const cur = st.layer![v]!;
        const target = Math.min(h, cur + step * w[i]!);
        const d = (target - cur) * sign;
        st.layer![v] = target;
        P[v * 3] = P[v * 3]! + an[0] * d; P[v * 3 + 1] = P[v * 3 + 1]! + an[1] * d; P[v * 3 + 2] = P[v * 3 + 2]! + an[2] * d;
        touched.add(v);
      });
      break;
    }
    case 'clay':
    case 'flatten':
    case 'fill':
    case 'scrape': {
      // plane through the area centre (raised for clay), vertices move towards it
      const lift = type === 'clay' ? step * 1.5 * sign : 0;
      const pc: V3 = [ac[0] + an[0] * lift, ac[1] + an[1] * lift, ac[2] + an[2] * lift];
      verts.forEach((v, i) => {
        const dist = (P[v * 3]! - pc[0]) * an[0] + (P[v * 3 + 1]! - pc[1]) * an[1] + (P[v * 3 + 2]! - pc[2]) * an[2];
        if (type === 'fill' && dist > 0) return;
        if (type === 'scrape' && dist < 0) return;
        if (type === 'clay' && dist * sign > 0) return;
        const f = -dist * Math.min(1, k * 0.5) * w[i]!;
        P[v * 3] = P[v * 3]! + an[0] * f; P[v * 3 + 1] = P[v * 3 + 1]! + an[1] * f; P[v * 3 + 2] = P[v * 3 + 2]! + an[2] * f;
        touched.add(v);
      });
      break;
    }
    case 'pinch': {
      verts.forEach((v, i) => {
        const f = 0.1 * k * w[i]! * sign;
        P[v * 3] = P[v * 3]! + (c[0] - P[v * 3]!) * f; P[v * 3 + 1] = P[v * 3 + 1]! + (c[1] - P[v * 3 + 1]!) * f; P[v * 3 + 2] = P[v * 3 + 2]! + (c[2] - P[v * 3 + 2]!) * f;
        touched.add(v);
      });
      break;
    }
    case 'smooth': {
      const target = new Float32Array(verts.length * 3);
      verts.forEach((v, i) => {
        let x = 0, y = 0, z = 0;
        const n = s.nbo[v + 1]! - s.nbo[v]!;
        if (!n) { target[i * 3] = P[v * 3]!; target[i * 3 + 1] = P[v * 3 + 1]!; target[i * 3 + 2] = P[v * 3 + 2]!; return; }
        for (let j = s.nbo[v]!; j < s.nbo[v + 1]!; j++) { const o = s.nb[j]!; x += P[o * 3]!; y += P[o * 3 + 1]!; z += P[o * 3 + 2]!; }
        target[i * 3] = x / n; target[i * 3 + 1] = y / n; target[i * 3 + 2] = z / n;
      });
      verts.forEach((v, i) => {
        const f = Math.min(1, k) * w[i]!;
        P[v * 3] = P[v * 3]! + (target[i * 3]! - P[v * 3]!) * f;
        P[v * 3 + 1] = P[v * 3 + 1]! + (target[i * 3 + 1]! - P[v * 3 + 1]!) * f;
        P[v * 3 + 2] = P[v * 3 + 2]! + (target[i * 3 + 2]! - P[v * 3 + 2]!) * f;
        touched.add(v);
      });
      break;
    }
  }
  markDirty(s, verts);
}

/** Grab brush: starts at `origin` and moves the captured vertices with the pointer. */
export function grabStart(s: SculptSession, brush: BrushSettings, origin: V3, radius: number) {
  if (!s.stroke) beginStroke(s);
  const verts = vertsInSphere(s, origin, radius);
  const weights = new Float32Array(verts.length);
  verts.forEach((v, i) => {
    const d = Math.hypot(s.pos[v * 3]! - origin[0], s.pos[v * 3 + 1]! - origin[1], s.pos[v * 3 + 2]! - origin[2]) / radius;
    weights[i] = falloff(brush.falloff, d) * (1 - s.mask[v]!);
  });
  s.stroke!.grab = { verts: Uint32Array.from(verts), weights, origin };
}

export function grabTo(s: SculptSession, brush: BrushSettings, to: V3) {
  const g = s.stroke?.grab;
  if (!g) return;
  const d: V3 = [to[0] - g.origin[0], to[1] - g.origin[1], to[2] - g.origin[2]];
  const st = s.stroke!.start;
  const k = Math.min(1, brush.strength * 2);
  const apply = (mx: number, my: number, mz: number, verts: Uint32Array, weights: Float32Array) => {
    verts.forEach((v, i) => {
      const w = weights[i]! * k;
      s.pos[v * 3] = st[v * 3]! + d[0] * mx * w;
      s.pos[v * 3 + 1] = st[v * 3 + 1]! + d[1] * my * w;
      s.pos[v * 3 + 2] = st[v * 3 + 2]! + d[2] * mz * w;
      s.stroke!.touched.add(v);
    });
  };
  apply(1, 1, 1, g.verts, g.weights);
  markDirty(s, g.verts);
}

/** Ends the stroke: returns the new vertex array (copy) or null when nothing moved. */
export function endStroke(s: SculptSession): Float32Array | null {
  const st = s.stroke;
  s.stroke = null;
  if (!st || !st.touched.size) return null;
  return s.pos.slice();
}

export function clearMask(s: SculptSession, value = 0) {
  s.mask.fill(value);
  refreshMaskColors(s);
}
export function invertMask(s: SculptSession) {
  for (let i = 0; i < s.mask.length; i++) s.mask[i] = 1 - s.mask[i]!;
  refreshMaskColors(s);
}

/** Replaces positions in place (undo / redo with the same topology). */
export function setPositions(s: SculptSession, mesh: Poly) {
  s.pos.set(mesh.v);
  s.mesh = mesh;
  const all = Array.from({ length: mesh.v.length / 3 }, (_, i) => i);
  markDirty(s, all);
}
