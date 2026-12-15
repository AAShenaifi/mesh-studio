// Objects whose mesh comes from settings (text, metaballs), lattice cages and spline surfaces.
import { loadFont, bundledFonts } from '../features/nameplate/fonts';
import { layoutText } from '../features/nameplate/layout';
import { DEFAULTS } from '../features/nameplate/types';
import { Matrix4, Vector3 } from 'three';
import { kernel } from '../geometry/kernel';
import { bounds, fromSoup, makePoly, nFaces, nVerts, type Poly, type V3 } from './mesh/poly';
import { trisToQuads } from './mesh/ops';
import { isoSurface } from './physics/marching';
import { activeObject, addObject, fail, isMesh, objectById, say, sid, updateObject, useStudio, withObject } from './store';
import type { LatticeData, MetaData, MetaElement, TextData } from './ext/types';
import type { StudioObject } from './types';

// ---------------------------------------------------------------- text

export const textFonts = bundledFonts;
export const DEFAULT_TEXT: TextData = { body: 'Text', font: 'montserrat-extrabold', size: 15, extrude: 3, bevel: 0, bevelSegments: 1, align: 'center', lineSpacing: 1.35, letterSpacing: 0, resolution: 8 };

export async function textMesh(t: TextData): Promise<Poly> {
  if (!t.body.trim()) return makePoly([], []);
  if (t.body.length > 500) throw new Error('Use at most 500 letters.');
  const font = await loadFont(t.font);
  const arabic = /[؀-ۿ]/.test(t.body);
  const l = (() => { try { return layoutText(font, { ...DEFAULTS, text: t.body, size: t.size, spacing: t.letterSpacing, lineSpacing: t.lineSpacing, align: t.align, edits: {} }, Math.max(1, Math.round(t.resolution))); } catch { throw new Error(arabic ? 'This font cannot join Arabic letters here. Choose Cairo, Changa or Almarai.' : 'This font could not be used. Choose another one.'); } })();
  // letters may be drawn with overlapping outlines: fill by direction, with the outer outlines counter-clockwise
  const area = (c: Array<[number, number]>) => c.reduce((t, p, i) => { const q = c[(i + 1) % c.length]!; return t + p[0] * q[1] - q[0] * p[1]; }, 0);
  const regions = l.slots.filter((s) => s.contours.length).map((s) => ({ contours: s.contours.reduce((t, c) => t + area(c), 0) < 0 ? s.contours.map((c) => [...c].reverse()) : s.contours, fillRule: 'NonZero' as const }));
  if (!regions.length) throw new Error(arabic ? 'This font has no Arabic letters. Choose an Arabic font such as Cairo.' : l.missing.length ? `This font has no letter ${l.missing.join(' ')}.` : 'Nothing to show.');
  const pts = regions.flatMap((r) => r.contours.flat());
  const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0])), y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
  const r = await kernel<{ mesh: { positions: Float32Array } }>('extrude2d', { regions, depth: t.extrude, scale: 1, flipY: false, color: 0, minArea: 0, bevel: Math.min(t.bevel, t.extrude / 2 - 1e-3), bevelSegments: Math.max(1, Math.min(6, Math.round(t.bevelSegments))) });
  const p = r.mesh.positions;
  // the kernel centres the shape: put the baseline and the alignment edge back on the origin
  const dx = t.align === 'left' ? (x1 - x0) / 2 : t.align === 'right' ? -(x1 - x0) / 2 : 0, dy = (y0 + y1) / 2;
  for (let i = 0; i < p.length; i += 3) { p[i]! += dx; p[i + 1]! += dy; }
  if (l.missing.length) say(`This font has no letter ${l.missing.join(' ')}.`);
  return fromSoup(p, 1e-5);
}

const jobs = new Map<string, number>();
export async function setText(id: string, patch: Partial<TextData>) {
  const o = objectById(id);
  if (!o?.text) return;
  const text: TextData = { ...o.text, ...patch };
  text.size = Math.max(0.5, Math.min(1000, text.size));
  text.extrude = Math.max(0.01, Math.min(1000, text.extrude));
  const n = (jobs.get(id) ?? 0) + 1;
  jobs.set(id, n);
  updateObject(id, { text }, 'Edit text');
  try {
    const mesh = await textMesh(text);
    // typing on: only the newest result counts
    if (jobs.get(id) === n && objectById(id)?.text) updateObject(id, { text, mesh }, 'Edit text');
  } catch (e) { if (jobs.get(id) === n) fail(e instanceof Error ? e.message : String(e)); }
}
export async function addText() {
  try { const t = { ...DEFAULT_TEXT }; addObject('Text', await textMesh(t), undefined, { text: t }); useStudio.setState({ panel: 'data' }); } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
}

// ---------------------------------------------------------------- metaballs

export const newElement = (type: MetaElement['type'] = 'ball', co: V3 = [0, 0, 0]): MetaElement => ({ id: sid('me'), type, co, radius: 10, stiffness: 2, size: [10, 10, 10] });

type Placed = MetaElement & { inv?: number[]; grow?: number };
export function metaMesh(m: Omit<MetaData, 'elements'> & { elements: Placed[] }): Poly {
  const iso = Math.max(0.05, Math.min(1.9, m.threshold));
  // an element on its own has exactly its radius; its pull reaches further
  const els = m.elements.filter((e) => e.radius > 0.01).map((e) => { const k = Math.max(iso * 1.2, e.stiffness); return { ...e, k, R: e.radius / Math.sqrt(1 - Math.cbrt(iso / k)), s: (e.size ?? [1, 1, 1]).map((x) => Math.max(0.01, x)) as V3 }; });
  if (!els.some((e) => !e.negative)) return makePoly([], []);
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const e of els) for (let k = 0; k < 3; k++) {
    const ext = e.type === 'cube' ? e.s[k]! + e.R : e.type === 'capsule' ? (k === 0 ? e.s[0] : 0) + e.R : e.type === 'ellipsoid' ? (e.s[k]! / e.radius) * e.R : e.R;
    if (e.negative || e.inv) continue;
    lo[k] = Math.min(lo[k]!, e.co[k]! - ext);
    hi[k] = Math.max(hi[k]!, e.co[k]! + ext);
  }
  /** Box of an element as seen from the object that shows it. */
  const boxOf = (e: (typeof els)[number]): [V3, V3] => {
    const ext = [0, 1, 2].map((k) => (e.type === 'cube' ? e.s[k]! + e.R : e.type === 'capsule' ? (k === 0 ? e.s[0] : 0) + e.R : e.type === 'ellipsoid' ? (e.s[k]! / e.radius) * e.R : e.R));
    if (!e.inv) return [[0, 1, 2].map((k) => e.co[k]! - ext[k]!) as V3, [0, 1, 2].map((k) => e.co[k]! + ext[k]!) as V3];
    const M = new Matrix4().fromArray(e.inv).invert(), a: V3 = [Infinity, Infinity, Infinity], b: V3 = [-Infinity, -Infinity, -Infinity], p = new Vector3();
    for (let c = 0; c < 8; c++) { p.set(e.co[0] + (c & 1 ? ext[0]! : -ext[0]!), e.co[1] + (c & 2 ? ext[1]! : -ext[1]!), e.co[2] + (c & 4 ? ext[2]! : -ext[2]!)).applyMatrix4(M); [p.x, p.y, p.z].forEach((x, k) => { a[k] = Math.min(a[k]!, x); b[k] = Math.max(b[k]!, x); }); }
    return [a, b];
  };
  for (const e of els) if (e.inv && !e.negative) { const [a, b] = boxOf(e); for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, a[k]!); hi[k] = Math.max(hi[k]!, b[k]!); } }
  let c = Math.max(0.05, m.resolution);
  const count = (x: number) => [0, 1, 2].reduce((a, k) => a * (Math.ceil((hi[k]! - lo[k]!) / x) + 3), 1);
  while (count(c) > 2e6) c *= 1.2;
  const n = [0, 1, 2].map((k) => Math.ceil((hi[k]! - lo[k]!) / c) + 3) as V3;
  const org: V3 = [lo[0] - c, lo[1] - c, lo[2] - c];
  const F = new Float32Array(n[0] * n[1] * n[2]);
  for (const e of els) {
    const [bl, bh] = boxOf(e), I = e.inv;
    const a = [0, 1, 2].map((k) => Math.max(0, Math.floor((bl[k]! - org[k]!) / c))), b = [0, 1, 2].map((k) => Math.min(n[k]! - 1, Math.ceil((bh[k]! - org[k]!) / c)));
    for (let z = a[2]!; z <= b[2]!; z++) for (let y = a[1]!; y <= b[1]!; y++) for (let x = a[0]!; x <= b[0]!; x++) {
      const wx = org[0] + x * c, wy = org[1] + y * c, wz = org[2] + z * c;
      let dx = (I ? I[0]! * wx + I[4]! * wy + I[8]! * wz + I[12]! : wx) - e.co[0], dy = (I ? I[1]! * wx + I[5]! * wy + I[9]! * wz + I[13]! : wy) - e.co[1], dz = (I ? I[2]! * wx + I[6]! * wy + I[10]! * wz + I[14]! : wz) - e.co[2];
      if (e.type === 'capsule') dx -= Math.max(-e.s[0], Math.min(e.s[0], dx));
      else if (e.type === 'cube') { dx -= Math.max(-e.s[0], Math.min(e.s[0], dx)); dy -= Math.max(-e.s[1], Math.min(e.s[1], dy)); dz -= Math.max(-e.s[2], Math.min(e.s[2], dz)); }
      else if (e.type === 'ellipsoid') { dx *= e.radius / e.s[0]; dy *= e.radius / e.s[1]; dz *= e.radius / e.s[2]; }
      const d2 = (dx * dx + dy * dy + dz * dz) / (e.R * e.R);
      if (d2 < 1) F[(z * n[1] + y) * n[0] + x]! += (e.negative ? -1 : 1) * e.k * (1 - d2) ** 3;
    }
  }
  return isoSurface(F, n, org, c, iso);
}
export function setMeta(id: string, patch: Partial<MetaData>) {
  const o = objectById(id);
  if (!o?.meta) return;
  const meta = { ...o.meta, ...patch };
  updateObject(id, { meta, mesh: metaMesh(meta) }, 'Edit metaballs');
}
export function addMeta(type: MetaElement['type'] = 'ball') {
  const meta: MetaData = { elements: [newElement(type)], resolution: 1, threshold: 0.6 };
  addObject('Metaball', metaMesh(meta), undefined, { meta, smooth: true });
  useStudio.setState({ panel: 'data' });
}

/** Text and metaballs become ordinary meshes (Edit, Sculpt and paint need that). */
export function convertToMesh(id: string) {
  const o = objectById(id);
  if (!o || (!o.text && !o.meta)) return;
  let mesh = o.meta ? metaMesh(o.meta) : o.mesh;
  if (o.text) mesh = trisToQuads(mesh, new Set(Array.from({ length: nFaces(mesh) }, (_, i) => i)), 1).mesh;
  const s = useStudio.getState();
  s.commit('Convert to mesh', { doc: withObject(s.doc, id, { mesh, text: undefined, meta: undefined }) });
  say(`${o.name} is now a mesh.`);
}

// ---------------------------------------------------------------- lattice

export function latticeGrid(u: number, v: number, w: number, lo: V3, hi: V3): Poly {
  const at = (n: number, i: number, a: number, b: number) => (n < 2 ? (a + b) / 2 : a + ((b - a) * i) / (n - 1));
  const P: number[] = [];
  for (let k = 0; k < w; k++) for (let j = 0; j < v; j++) for (let i = 0; i < u; i++) P.push(at(u, i, lo[0], hi[0]), at(v, j, lo[1], hi[1]), at(w, k, lo[2], hi[2]));
  const id = (i: number, j: number, k: number) => (k * v + j) * u + i;
  const f: number[][] = [];
  for (let k = 0; k < w; k++) for (let j = 0; j + 1 < v; j++) for (let i = 0; i + 1 < u; i++) f.push(k === 0 ? [id(i, j, k), id(i, j + 1, k), id(i + 1, j + 1, k), id(i + 1, j, k)] : [id(i, j, k), id(i + 1, j, k), id(i + 1, j + 1, k), id(i, j + 1, k)]);
  for (let k = 0; k + 1 < w; k++) for (let j = 0; j < v; j++) for (let i = 0; i + 1 < u; i++) f.push(j === v - 1 ? [id(i, j, k), id(i, j, k + 1), id(i + 1, j, k + 1), id(i + 1, j, k)] : [id(i, j, k), id(i + 1, j, k), id(i + 1, j, k + 1), id(i, j, k + 1)]);
  for (let k = 0; k + 1 < w; k++) for (let j = 0; j + 1 < v; j++) for (let i = 0; i < u; i++) f.push(i === 0 ? [id(i, j, k), id(i, j, k + 1), id(i, j + 1, k + 1), id(i, j + 1, k)] : [id(i, j, k), id(i, j + 1, k), id(i, j + 1, k + 1), id(i, j, k + 1)]);
  return makePoly(P, f);
}

/** A cage around the active mesh that bends it: move the cage's points in Edit mode. */
export function addLattice() {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!o || !isMesh(o) || !nVerts(o.mesh)) return fail('Select a mesh first.');
  if (o.lattice) return fail('This is a lattice already. Select the mesh to bend.');
  const b = bounds(o.mesh.v);
  const pad = Math.max(0.1, 0.01 * Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]));
  const lo = b.min.map((x) => x - pad) as V3, hi = b.max.map((x) => x + pad) as V3;
  const mesh = latticeGrid(3, 3, 3, lo, hi);
  const lattice: LatticeData = { u: 3, v: 3, w: 3, points: [...lo, ...hi], interp: 'bspline' };
  const lat: StudioObject = { ...o, id: sid(), name: `${o.name} lattice`, mesh, lattice, modifiers: [], display: 'wire', renderHide: true, anim: undefined, nla: undefined, fmods: undefined, groups: undefined, shapeKeys: undefined, multires: undefined, physics: undefined, drivers: undefined, text: undefined, meta: undefined, faceSets: undefined, smooth: false };
  const md = { id: sid('m'), type: 'lattice' as const, name: 'Lattice', show: true, params: { object: lat.id, strength: 1 } };
  const doc = withObject({ ...s.doc, objects: [...s.doc.objects, lat] }, o.id, { modifiers: [...o.modifiers, md] });
  s.commit('Add lattice', { doc, selected: [lat.id], active: lat.id });
  useStudio.setState({ panel: 'data' });
  say('Press Tab and move the cage points. The mesh follows.');
}
export function setLattice(id: string, p: Partial<Pick<LatticeData, 'u' | 'v' | 'w' | 'interp'>>) {
  const o = objectById(id);
  if (!o?.lattice) return;
  const l = { ...o.lattice, ...p };
  const n = (x: number) => Math.max(2, Math.min(8, Math.round(x)));
  l.u = n(l.u); l.v = n(l.v); l.w = n(l.w);
  const re = l.u !== o.lattice.u || l.v !== o.lattice.v || l.w !== o.lattice.w;
  updateObject(id, { lattice: l, ...(re ? { mesh: latticeGrid(l.u, l.v, l.w, l.points.slice(0, 3) as V3, l.points.slice(3, 6) as V3), shapeKeys: undefined } : {}) }, 'Edit lattice');
}
export function resetLattice(id: string) {
  const l = objectById(id)?.lattice;
  if (l) updateObject(id, { mesh: latticeGrid(l.u, l.v, l.w, l.points.slice(0, 3) as V3, l.points.slice(3, 6) as V3) }, 'Reset lattice');
}

// ---------------------------------------------------------------- spline surface

/** A grid of control points with a Spline Surface modifier. */
export function addSurface(kind: 'patch' | 'tube' | 'torus') {
  const nu = kind === 'patch' ? 4 : 8, nv = 4;
  const cu = kind !== 'patch', cv = kind === 'torus';
  const P: number[] = [];
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = (i / nu) * 2 * Math.PI, b = (j / nv) * 2 * Math.PI;
    if (kind === 'patch') P.push((i / (nu - 1) - 0.5) * 40, (j / (nv - 1) - 0.5) * 40, i > 0 && i < nu - 1 && j > 0 && j < nv - 1 ? 15 : 0);
    else if (kind === 'tube') P.push(Math.cos(a) * 12, Math.sin(a) * 12, (j / (nv - 1)) * 40);
    else P.push((18 + Math.cos(b) * 8) * Math.cos(a), (18 + Math.cos(b) * 8) * Math.sin(a), Math.sin(b) * 8);
  }
  const f: number[][] = [];
  for (let j = 0; j < (cv ? nv : nv - 1); j++) for (let i = 0; i < (cu ? nu : nu - 1); i++) { const i2 = (i + 1) % nu, j2 = (j + 1) % nv; f.push([j * nu + i, j * nu + i2, j2 * nu + i2, j2 * nu + i]); }
  const md = { id: sid('m'), type: 'surface' as const, name: 'Spline surface', show: true, params: { nu, nv, order: '4', res: 8, cu, cv } };
  addObject(kind === 'patch' ? 'Surface patch' : kind === 'tube' ? 'Surface tube' : 'Surface torus', makePoly(P, f), undefined, { modifiers: [md], smooth: true });
  say('Press Tab and move the control points. The smooth surface follows.');
}
