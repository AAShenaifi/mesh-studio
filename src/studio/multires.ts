// Multires: Catmull-Clark levels with per-level displacements stored in tangent space, so detail
// sculpted at a high level survives (and follows) edits at lower levels; Apply Base fits the cage
// to the sculpt while keeping the top level unchanged.
import { nFaces, nVerts, topo, vertexNormals, type Poly } from './mesh/poly';
import { catmullClark, type Modifier } from './mesh/modifiers';
import { activeObject, fail, say, useStudio, withObject } from './store';
import type { StudioObject } from './types';
import type { MultiresData } from './rigTypes';

interface Frames { n: Float32Array; t: Float32Array; b: Float32Array }

/** Per-vertex tangent frame: normal, tangent toward the first neighbour, bitangent. */
export function tangentFrames(m: Poly): Frames {
  const nv = nVerts(m);
  const n = vertexNormals(m);
  const tp = topo(m);
  const t = new Float32Array(nv * 3), b = new Float32Array(nv * 3);
  for (let v = 0; v < nv; v++) {
    const nx = n[v * 3]!, ny = n[v * 3 + 1]!, nz = n[v * 3 + 2]!;
    let dx = 1, dy = 0, dz = 0;
    if (tp.veo[v + 1]! > tp.veo[v]!) {
      const e = tp.ve[tp.veo[v]!]!;
      const o = tp.edges[e * 2] === v ? tp.edges[e * 2 + 1]! : tp.edges[e * 2]!;
      dx = m.v[o * 3]! - m.v[v * 3]!; dy = m.v[o * 3 + 1]! - m.v[v * 3 + 1]!; dz = m.v[o * 3 + 2]! - m.v[v * 3 + 2]!;
    }
    let d = dx * nx + dy * ny + dz * nz;
    dx -= nx * d; dy -= ny * d; dz -= nz * d;
    let l = Math.hypot(dx, dy, dz);
    if (l < 1e-9) {
      // any direction perpendicular to the normal
      [dx, dy, dz] = Math.abs(nx) < 0.9 ? [0, -nz, ny] : [nz, 0, -nx];
      d = 0; l = Math.hypot(dx, dy, dz) || 1;
    }
    dx /= l; dy /= l; dz /= l;
    t[v * 3] = dx; t[v * 3 + 1] = dy; t[v * 3 + 2] = dz;
    b[v * 3] = ny * dz - nz * dy; b[v * 3 + 1] = nz * dx - nx * dz; b[v * 3 + 2] = nx * dy - ny * dx;
  }
  return { n, t, b };
}

function addDisp(m: Poly, d: Float32Array | undefined): Poly {
  if (!d || d.length !== m.v.length) return m;
  const f = tangentFrames(m);
  const v = m.v.slice();
  for (let i = 0; i < v.length; i += 3) {
    const a = d[i]!, b = d[i + 1]!, c = d[i + 2]!;
    if (!a && !b && !c) continue;
    for (let k = 0; k < 3; k++) v[i + k] = v[i + k]! + a * f.t[i + k]! + b * f.b[i + k]! + c * f.n[i + k]!;
  }
  return { ...m, v };
}

/** Displacement (tangent space) that turns `smooth` into `target`. */
function dispOf(smooth: Poly, target: Float32Array): Float32Array {
  const f = tangentFrames(smooth);
  const d = new Float32Array(target.length);
  for (let i = 0; i < d.length; i += 3) {
    const x = target[i]! - smooth.v[i]!, y = target[i + 1]! - smooth.v[i + 1]!, z = target[i + 2]! - smooth.v[i + 2]!;
    d[i] = x * f.t[i]! + y * f.t[i + 1]! + z * f.t[i + 2]!;
    d[i + 1] = x * f.b[i]! + y * f.b[i + 1]! + z * f.b[i + 2]!;
    d[i + 2] = x * f.n[i]! + y * f.n[i + 1]! + z * f.n[i + 2]!;
  }
  return d;
}

export const matchesBase = (data: MultiresData | undefined, m: Poly) => !!data && data.baseVerts === nVerts(m) && data.baseFaces === nFaces(m);

/** Meshes of levels 0…upto (level 0 = the base). */
export function levelMeshes(base: Poly, data: MultiresData | undefined, upto: number): Poly[] {
  const out = [base];
  const ok = matchesBase(data, base);
  for (let k = 1; k <= upto; k++) {
    const smooth = catmullClark(out[k - 1]!);
    out.push(ok ? addDisp(smooth, data!.disp[k - 1]) : smooth);
  }
  return out;
}

/** The Multires modifier: subdivides to `level` (clamped to the stored levels) with the displacements. */
export function multiresEvaluate(m: Poly, data: MultiresData | undefined, level: number): Poly {
  if (!data || data.levels <= 0) return m;
  const L = Math.max(0, Math.min(data.levels, Math.round(level)));
  if (!L) return m;
  return levelMeshes(m, data, L)[L]!;
}

// ---------------------------------------------------------------- commands

const multiresMod = (o: StudioObject): Modifier | undefined => o.modifiers.find((m) => m.type === ('multires' as Modifier['type']));

function patch(o: StudioObject, p: Partial<StudioObject>, label: string) {
  const s = useStudio.getState();
  s.commit(label, { doc: withObject(s.doc, o.id, p) });
}

const targetObj = (id?: string) => {
  const s = useStudio.getState();
  const o = id ? s.doc.objects.find((x) => x.id === id) : activeObject(s);
  if (!o || (o.kind ?? 'mesh') !== 'mesh') { fail('Select a mesh with a Multires modifier.'); return null; }
  if (o.multires?.sculpting) { fail('Leave Sculpt mode first.'); return null; }
  return o;
};

/** Adds a level (Subdivide); the modifier's viewport / sculpt / render levels move to it. */
export function multiresSubdivide(id?: string) {
  const o = targetObj(id);
  if (!o) return;
  const md = multiresMod(o);
  if (!md) return fail('Add a Multires modifier first.');
  const cur = matchesBase(o.multires, o.mesh) ? o.multires! : { levels: 0, disp: [], baseVerts: nVerts(o.mesh), baseFaces: nFaces(o.mesh) };
  const top = levelMeshes(o.mesh, cur, cur.levels)[cur.levels]!;
  if (nFaces(top) * 4 > 2_000_000) return fail('Too many faces for another level.');
  const next = catmullClark(top);
  const data: MultiresData = { ...cur, levels: cur.levels + 1, disp: [...cur.disp, new Float32Array(next.v.length)] };
  const L = data.levels;
  patch(o, { multires: data, modifiers: o.modifiers.map((m) => (m.id === md.id ? { ...m, params: { ...m.params, levels: L, sculpt: L, render: L } } : m)) }, 'Multires subdivide');
  say(`Multires level ${L}: ${nFaces(next).toLocaleString()} faces`);
}

/** Removes the levels above the current viewport level. */
export function multiresDeleteHigher(id?: string) {
  const o = targetObj(id);
  if (!o?.multires) return;
  const md = multiresMod(o);
  const L = Math.max(0, Math.min(o.multires.levels, Math.round(Number(md?.params.levels ?? 0))));
  const data: MultiresData = { ...o.multires, levels: L, disp: o.multires.disp.slice(0, L) };
  patch(o, { multires: data, modifiers: o.modifiers.map((m) => (m.id === md?.id ? { ...m, params: { ...m.params, sculpt: Math.min(L, Number(m.params.sculpt)), render: Math.min(L, Number(m.params.render)) } } : m)) }, 'Multires delete higher');
}

/** Apply Base: moves the cage onto the sculpted shape; displacements are rebuilt so the top level stays. */
export function multiresApplyBase(id?: string) {
  const o = targetObj(id);
  if (!o?.multires || !matchesBase(o.multires, o.mesh)) return fail('No multires levels to apply.');
  const data = o.multires;
  const levels = levelMeshes(o.mesh, data, data.levels);
  const top = levels[data.levels]!;
  // the first nv vertices of every Catmull-Clark level are the original vertices
  const nv = nVerts(o.mesh);
  const v = o.mesh.v.slice();
  for (let i = 0; i < nv * 3; i++) v[i] = top.v[i]!;
  // Catmull-Clark pulls vertices inward: push the cage out so its limit lands on the sculpt
  const smoothTop = levelMeshes({ ...o.mesh, v }, undefined, data.levels)[data.levels]!;
  for (let i = 0; i < nv * 3; i++) v[i] = v[i]! + (top.v[i]! - smoothTop.v[i]!);
  const base: Poly = { ...o.mesh, v };
  const disp: Float32Array[] = [];
  let prev = base;
  for (let k = 1; k <= data.levels; k++) {
    const smooth = catmullClark(prev);
    disp.push(dispOf(smooth, levels[k]!.v));
    prev = { ...smooth, v: levels[k]!.v };
  }
  patch(o, { mesh: base, multires: { ...data, disp } }, 'Multires apply base');
}

/** Entering Sculpt mode: the mesh becomes the sculpt level (the base is kept aside). */
export function beginMultiresSculpt(o: StudioObject): StudioObject {
  const md = multiresMod(o);
  if (!md || !md.show || !o.multires || o.multires.sculpting || !matchesBase(o.multires, o.mesh)) return o;
  const L = Math.max(0, Math.min(o.multires.levels, Math.round(Number(md.params.sculpt ?? 0))));
  if (!L) return o;
  const mesh = levelMeshes(o.mesh, o.multires, L)[L]!;
  return { ...o, mesh, multires: { ...o.multires, sculpting: { level: L, base: o.mesh } } };
}

/** Leaving Sculpt mode: the sculpted level is stored as displacement over the smoothed level below. */
export function endMultiresSculpt(o: StudioObject): StudioObject {
  const sc = o.multires?.sculpting;
  if (!sc || !o.multires) return o;
  const { sculpting: _s, ...data } = o.multires;
  void _s;
  const below = levelMeshes(sc.base, data, sc.level - 1)[sc.level - 1]!;
  const smooth = catmullClark(below);
  if (smooth.v.length !== o.mesh.v.length || smooth.fv.length !== o.mesh.fv.length) {
    // the topology changed while sculpting (remesh / subdivide): keep the sculpt as the new mesh
    say('Multires: topology changed while sculpting — the sculpt became the base mesh.');
    return { ...o, multires: undefined };
  }
  const disp = [...data.disp];
  disp[sc.level - 1] = dispOf(smooth, o.mesh.v);
  return { ...o, mesh: sc.base, multires: { ...data, disp } };
}
