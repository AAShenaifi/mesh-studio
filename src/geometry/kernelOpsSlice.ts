// Multi-colour segmentation for slicing: a painted solid becomes one closed
// volume per colour. Each colour's surface patch is thickened inward by `depth`
// (a solidified shell), intersected with the solid, and taken out of what is
// left; the remainder (core and unpainted skin) keeps the base colour.
import type { Manifold as ManifoldT } from 'manifold-3d';
import { keep, registerOp, toManifold, wasm } from './kernelCore';
import { weld } from './meshOps';
import type { KernelMesh } from './protocol';

export interface ColorVolume {
  color: number;
  positions: Float32Array;
}

/** Closed shell under the triangles `tris` of a welded mesh, `depth` deep (inward). */
function solidify(verts: Float32Array, index: Uint32Array, tris: number[], depth: number) {
  // patch vertex ids, area-weighted normals
  const local = new Map<number, number>();
  const pv: number[] = [];
  for (const t of tris) for (let k = 0; k < 3; k++) {
    const v = index[t * 3 + k]!;
    if (!local.has(v)) { local.set(v, pv.length / 3); pv.push(verts[v * 3]!, verts[v * 3 + 1]!, verts[v * 3 + 2]!); }
  }
  const nv = pv.length / 3;
  const nrm = new Float64Array(nv * 3);
  const face: number[] = [];
  for (const t of tris) {
    const a = local.get(index[t * 3]!)!, b = local.get(index[t * 3 + 1]!)!, c = local.get(index[t * 3 + 2]!)!;
    if (a === b || b === c || a === c) continue;
    face.push(a, b, c);
    const ax = pv[b * 3]! - pv[a * 3]!, ay = pv[b * 3 + 1]! - pv[a * 3 + 1]!, az = pv[b * 3 + 2]! - pv[a * 3 + 2]!;
    const bx = pv[c * 3]! - pv[a * 3]!, by = pv[c * 3 + 1]! - pv[a * 3 + 1]!, bz = pv[c * 3 + 2]! - pv[a * 3 + 2]!;
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    for (const v of [a, b, c]) { nrm[v * 3] = nrm[v * 3]! + nx; nrm[v * 3 + 1] = nrm[v * 3 + 1]! + ny; nrm[v * 3 + 2] = nrm[v * 3 + 2]! + nz; }
  }
  const out = new Float32Array(nv * 6);
  for (let v = 0; v < nv; v++) {
    const l = Math.hypot(nrm[v * 3]!, nrm[v * 3 + 1]!, nrm[v * 3 + 2]!) || 1;
    for (let k = 0; k < 3; k++) {
      out[v * 3 + k] = pv[v * 3 + k]!;
      out[(nv + v) * 3 + k] = pv[v * 3 + k]! - (nrm[v * 3 + k]! / l) * depth;
    }
  }
  // boundary edges of the patch: directed edges with no opposite partner
  const edges = new Map<string, [number, number]>();
  for (let i = 0; i < face.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = face[i + k]!, b = face[i + ((k + 1) % 3)]!;
    const rev = `${b},${a}`;
    if (edges.has(rev)) edges.delete(rev);
    else edges.set(`${a},${b}`, [a, b]);
  }
  const tri: number[] = [];
  for (let i = 0; i < face.length; i += 3) {
    tri.push(face[i]!, face[i + 1]!, face[i + 2]!);
    tri.push(nv + face[i]!, nv + face[i + 2]!, nv + face[i + 1]!);
  }
  for (const [a, b] of edges.values()) {
    tri.push(a, nv + a, b);
    tri.push(b, nv + a, nv + b);
  }
  return { vert: out, tri: Uint32Array.from(tri) };
}

async function colorSegments(a: { mesh: KernelMesh; depth: number; base?: number }): Promise<{ volumes: ColorVolume[]; base: number; fallback?: string }> {
  const { Manifold, Mesh } = await wasm();
  const mesh = a.mesh;
  const tris = mesh.faceColors.length;
  // area per colour → the base colour is the largest unless given
  const area = new Map<number, number>();
  const byColor = new Map<number, number[]>();
  for (let t = 0; t < tris; t++) {
    const o = t * 9, p = mesh.positions;
    const ax = p[o + 3]! - p[o]!, ay = p[o + 4]! - p[o + 1]!, az = p[o + 5]! - p[o + 2]!;
    const bx = p[o + 6]! - p[o]!, by = p[o + 7]! - p[o + 1]!, bz = p[o + 8]! - p[o + 2]!;
    const ar = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) / 2;
    const c = mesh.faceColors[t]!;
    area.set(c, (area.get(c) ?? 0) + ar);
    let l = byColor.get(c);
    if (!l) byColor.set(c, (l = []));
    l.push(t);
  }
  const base = a.base ?? [...area.entries()].sort((x, y) => y[1] - x[1])[0]![0];
  const whole = await toManifold(mesh, 'A multi-colour object');
  if (byColor.size <= 1) return { volumes: [{ color: base, positions: soupOf(whole) }], base };
  const { index, verts } = weld(mesh.positions, 1e-5);
  let rest: ManifoldT = whole;
  const volumes: ColorVolume[] = [];
  const failed: number[] = [];
  // smaller areas first: fine details (text, logos) win over large regions where shells overlap
  const order = [...byColor.keys()].filter((c) => c !== base).sort((x, y) => (area.get(x) ?? 0) - (area.get(y) ?? 0));
  for (const c of order) {
    const { vert, tri } = solidify(verts, index, byColor.get(c)!, a.depth);
    let shell: ManifoldT;
    try {
      const m = new Mesh({ numProp: 3, vertProperties: vert, triVerts: tri });
      m.merge();
      shell = keep(new Manifold(m));
      if (shell.status() !== 'NoError' || shell.isEmpty()) throw new Error(shell.status());
    } catch {
      failed.push(c);
      continue;
    }
    const part = keep(rest.intersect(shell));
    if (part.isEmpty()) continue;
    rest = keep(rest.subtract(shell));
    volumes.push({ color: c, positions: soupOf(part) });
  }
  if (!rest.isEmpty()) volumes.push({ color: base, positions: soupOf(rest) });
  return { volumes, base, fallback: failed.length ? `Colours ${failed.join(', ')} could not be separated (their painted area is not a clean surface patch); they print in the base colour.` : undefined };
}

function soupOf(m: ManifoldT): Float32Array {
  const g = m.getMesh();
  const n = g.numTri;
  const out = new Float32Array(n * 9);
  const P = g.vertProperties, np = g.numProp, T = g.triVerts;
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) {
    const v = T[t * 3 + k]!;
    out[t * 9 + k * 3] = P[v * np]!;
    out[t * 9 + k * 3 + 1] = P[v * np + 1]!;
    out[t * 9 + k * 3 + 2] = P[v * np + 2]!;
  }
  return out;
}

registerOp('colorSegments', colorSegments as never);
