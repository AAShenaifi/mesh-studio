// Per-stroke subdivision: after a brush stroke, only the triangles the brush border crosses are split (shared
// edges are halved on both sides, so the mesh stays watertight) and recoloured by their centres, so the painted
// border follows the brush instead of whole big triangles.
import { weld } from '../../geometry/meshOps';

export interface StrokeArea {
  /** Brush centres in the object's local space (xyz triples). */
  centers: number[];
  /** Brush radius in local units. */
  radius: number;
}

/** Signed distance to the union of brush spheres (negative = inside). */
function dist(a: StrokeArea, x: number, y: number, z: number): number {
  let best = Infinity;
  const c = a.centers;
  for (let i = 0; i < c.length; i += 3) {
    const d = (x - c[i]!) ** 2 + (y - c[i + 1]!) ** 2 + (z - c[i + 2]!) ** 2;
    if (d < best) best = d;
  }
  return Math.sqrt(best) - a.radius;
}

/**
 * Splits edges near the stroke border until they are no longer than `edge`, then paints every triangle whose
 * centre is inside the stroke with `color` (others keep their colour). `positions` is a local triangle soup.
 * Returns null when nothing would change.
 */
export function refineStroke(positions: Float32Array, colors: Uint16Array, area: StrokeArea, color: number, edge: number, maxTris = 1_500_000): { positions: Float32Array; colors: Uint16Array; split: number } | null {
  const w = weld(positions, 1e-5);
  const V: number[] = Array.from(w.verts);
  let T: number[] = Array.from(w.index);
  let C: number[] = Array.from(colors);
  const reach = area.radius + edge * 2;
  // a box around all brush centres: most triangles of a big mesh are rejected by it without the exact test
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < area.centers.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k]!, area.centers[i]!); hi[k] = Math.max(hi[k]!, area.centers[i]!); }
  // only triangles near the stroke are looked at
  const near = (t: number) => {
    const a = T[t * 3]!, b = T[t * 3 + 1]!, c = T[t * 3 + 2]!;
    const cx = (V[a * 3]! + V[b * 3]! + V[c * 3]!) / 3, cy = (V[a * 3 + 1]! + V[b * 3 + 1]! + V[c * 3 + 1]!) / 3, cz = (V[a * 3 + 2]! + V[b * 3 + 2]! + V[c * 3 + 2]!) / 3;
    let r = 0;
    for (const v of [a, b, c]) r = Math.max(r, Math.hypot(V[v * 3]! - cx, V[v * 3 + 1]! - cy, V[v * 3 + 2]! - cz));
    const m = r + reach, mb = m + area.radius;
    if (cx < lo[0]! - mb || cx > hi[0]! + mb || cy < lo[1]! - mb || cy > hi[1]! + mb || cz < lo[2]! - mb || cz > hi[2]! + mb) return false;
    return dist(area, cx, cy, cz) < m;
  };
  const len2 = (i: number, j: number) => (V[i * 3]! - V[j * 3]!) ** 2 + (V[i * 3 + 1]! - V[j * 3 + 1]!) ** 2 + (V[i * 3 + 2]! - V[j * 3 + 2]!) ** 2;
  const e2 = edge * edge;
  let split = 0;
  for (let pass = 0; pass < 12; pass++) {
    // edges to halve: long edges of triangles the brush border crosses
    // edge keys are numbers (i·K + j, i < j), and only edges whose two ends are marked are looked up
    const cut = new Map<number, number>();
    const K = V.length / 3 + 1;
    const key = (i: number, j: number) => (i < j ? i * K + j : j * K + i);
    const mark = new Uint8Array(K);
    const tris = T.length / 3;
    for (let t = 0; t < tris; t++) {
      if (!near(t)) continue;
      const v = [T[t * 3]!, T[t * 3 + 1]!, T[t * 3 + 2]!];
      const s = v.map((i) => dist(area, V[i * 3]!, V[i * 3 + 1]!, V[i * 3 + 2]!));
      const crosses = s.some((d) => d < 0) !== s.every((d) => d < 0) || (Math.min(...s) > 0 && Math.min(...s) < Math.sqrt(Math.max(len2(v[0]!, v[1]!), len2(v[1]!, v[2]!), len2(v[2]!, v[0]!))));
      if (!crosses) continue;
      for (let k = 0; k < 3; k++) {
        const i = v[k]!, j = v[(k + 1) % 3]!;
        if (len2(i, j) > e2) { cut.set(key(i, j), -1); mark[i] = 1; mark[j] = 1; }
      }
    }
    if (!cut.size || tris + cut.size * 2 > maxTris) break;
    for (const k of cut.keys()) {
      const i = Math.floor(k / K), j = k - i * K;
      cut.set(k, V.length / 3);
      V.push((V[i * 3]! + V[j * 3]!) / 2, (V[i * 3 + 1]! + V[j * 3 + 1]!) / 2, (V[i * 3 + 2]! + V[j * 3 + 2]!) / 2);
    }
    split += cut.size;
    const nT: number[] = [], nC: number[] = [];
    const push = (a: number, b: number, c: number, col: number) => { nT.push(a, b, c); nC.push(col); };
    for (let t = 0; t < tris; t++) {
      const a = T[t * 3]!, b = T[t * 3 + 1]!, c = T[t * 3 + 2]!, col = C[t]!;
      if (mark[a]! + mark[b]! + mark[c]! < 2) { push(a, b, c, col); continue; }
      const ab = mark[a] && mark[b] ? cut.get(key(a, b)) : undefined, bc = mark[b] && mark[c] ? cut.get(key(b, c)) : undefined, ca = mark[c] && mark[a] ? cut.get(key(c, a)) : undefined;
      const n = (ab !== undefined ? 1 : 0) + (bc !== undefined ? 1 : 0) + (ca !== undefined ? 1 : 0);
      if (n === 0) push(a, b, c, col);
      else if (n === 3) { push(a, ab!, ca!, col); push(ab!, b, bc!, col); push(ca!, bc!, c, col); push(ab!, bc!, ca!, col); }
      else if (n === 1) {
        if (ab !== undefined) { push(a, ab, c, col); push(ab, b, c, col); }
        else if (bc !== undefined) { push(b, bc, a, col); push(bc, c, a, col); }
        else { push(c, ca!, b, col); push(ca!, a, b, col); }
      } else {
        // two split edges: rotate so the unsplit edge is c→a
        let [p, q, r, m1, m2] = ab !== undefined && bc !== undefined ? [a, b, c, ab, bc] : bc !== undefined && ca !== undefined ? [b, c, a, bc, ca] : [c, a, b, ca!, ab!];
        // p→q split at m1, q→r split at m2, r→p whole
        push(m1!, q!, m2!, col);
        push(p!, m1!, m2!, col);
        push(p!, m2!, r!, col);
        void [p, q, r];
      }
    }
    T = nT;
    C = nC;
  }
  // paint by triangle centre
  let changed = split > 0;
  const tris = T.length / 3;
  for (let t = 0; t < tris; t++) {
    if (C[t] === color || !near(t)) continue;
    const a = T[t * 3]!, b = T[t * 3 + 1]!, c = T[t * 3 + 2]!;
    const cx = (V[a * 3]! + V[b * 3]! + V[c * 3]!) / 3, cy = (V[a * 3 + 1]! + V[b * 3 + 1]! + V[c * 3 + 1]!) / 3, cz = (V[a * 3 + 2]! + V[b * 3 + 2]! + V[c * 3 + 2]!) / 3;
    if (dist(area, cx, cy, cz) <= 0) { C[t] = color; changed = true; }
  }
  if (!changed) return null;
  const out = new Float32Array(tris * 9);
  for (let t = 0; t < tris; t++) for (let k = 0; k < 3; k++) {
    const v = T[t * 3 + k]!;
    out[t * 9 + k * 3] = V[v * 3]!; out[t * 9 + k * 3 + 1] = V[v * 3 + 1]!; out[t * 9 + k * 3 + 2] = V[v * 3 + 2]!;
  }
  return { positions: out, colors: Uint16Array.from(C), split };
}
