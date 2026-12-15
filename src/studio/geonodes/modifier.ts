// The "Geometry Nodes" modifier: runs a node tree on the mesh coming down the modifier stack.
// Results (output geometry, Viewer node geometry, node errors) are kept per object / modifier for
// the spreadsheet, the viewport overlay and the node editor.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { create } from 'zustand';
import { EMPTY, fromPoly, geometryToPoly, makeCurve, transformGeometry, type Geometry } from './geometry';
import { runTree, type ViewerResult } from './evaluate';
import { loadManifold, NeedWasm } from './manifold';
import type { GeoEnv, Val } from './defs';
import { constF } from './fields';
import type { GeoTree } from './types';
import type { Poly } from '../mesh/poly';
import type { Modifier } from '../mesh/modifiers';
import type { StudioDoc, StudioObject } from '../types';
import { curvePolyline } from '../curves';

type V3 = [number, number, number];

export interface GeoEvalRecord {
  objId: string;
  modId: string;
  treeId: string;
  input: Geometry;
  output: Geometry;
  viewer: ViewerResult | null;
  errors: Map<string, string>;
  ms: number;
  /** True when this modifier is the last visible one of the stack. */
  last: boolean;
}

const records = new Map<string, GeoEvalRecord>();
/** Bumped (asynchronously) after viewport evaluations so the spreadsheet / overlay refresh. */
export const useGeoRecords = create<{ v: number }>(() => ({ v: 0 }));
let bumpQueued = false;
function bump() {
  if (bumpQueued) return;
  bumpQueued = true;
  queueMicrotask(() => { bumpQueued = false; useGeoRecords.setState((s) => ({ v: s.v + 1 })); });
}
export const geoRecord = (objId: string, modId: string) => records.get(`${objId}:${modId}`) ?? null;
export const geoRecordsOf = (objId: string) => [...records.values()].filter((r) => r.objId === objId);

export const treesOf = (doc: StudioDoc): GeoTree[] => doc.geoTrees ?? [];
export const treeMap = (doc: StudioDoc) => new Map(treesOf(doc).map((t) => [t.id, t]));

/** Object ids that trees used by this object's Geometry Nodes modifiers read (Object Info / Join Objects / object inputs). */
export function geoRefs(o: StudioObject, doc: StudioDoc): string[] {
  const trees = treeMap(doc);
  const out = new Set<string>();
  const seen = new Set<string>();
  const walk = (t: GeoTree | undefined) => {
    if (!t || seen.has(t.id)) return;
    seen.add(t.id);
    for (const n of t.nodes) {
      if (n.type === 'object_info' && typeof n.values.Object === 'string' && n.values.Object) out.add(n.values.Object);
      if (n.type === 'join_objects' && Array.isArray(n.values.objects)) for (const id of n.values.objects as string[]) out.add(id);
      if (n.type === 'group') walk(trees.get(String(n.values.tree ?? '')));
    }
  };
  for (const m of o.modifiers) {
    if (m.type !== 'geonodes') continue;
    const t = trees.get(String(m.params.tree ?? ''));
    walk(t);
    for (const i of t?.inputs ?? []) if (i.type === 'object' && typeof m.params[`in_${i.id}`] === 'string' && m.params[`in_${i.id}`]) out.add(String(m.params[`in_${i.id}`]));
  }
  out.delete(o.id);
  return [...out];
}

export interface GeoHost {
  doc: StudioDoc;
  self: StudioObject;
  /** Evaluated mesh of another object in its own space (without its node modifiers). */
  meshOf: (o: StudioObject) => Poly;
  matrixOf: (o: Pick<StudioObject, 'position' | 'rotation' | 'scale'>) => Matrix4;
  /** Keep results for the spreadsheet / viewer (viewport evaluations only). */
  record: boolean;
}

function decompose(m: Matrix4): { loc: V3; rot: V3; scale: V3 } {
  const p = new Vector3(), q = new Quaternion(), s = new Vector3();
  m.decompose(p, q, s);
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  return { loc: [p.x, p.y, p.z], rot: [e.x, e.y, e.z], scale: [s.x, s.y, s.z] };
}

export function makeEnv(host: GeoHost): GeoEnv {
  const trees = treeMap(host.doc);
  const selfM = host.matrixOf(host.self);
  const inv = selfM.clone().invert();
  return {
    trees,
    materialSlot(ref) {
      const mats = host.doc.materials ?? [];
      const hit = mats.find((m) => m.id === ref) ?? mats.find((m) => m.name === ref);
      return hit ? host.self.materials.indexOf(hit.id) : -1;
    },
    object(id, relative) {
      const o = host.doc.objects.find((x) => x.id === id);
      if (!o || o.id === host.self.id) return null;
      let geo: Geometry = EMPTY;
      if (o.kind === 'curve' && o.curve) {
        const pl = curvePolyline(o.curve);
        if (o.curve.closed && pl.length > 1) pl.pop();
        geo = { curve: makeCurve([{ pts: pl.flat(), cyclic: o.curve.closed }]) };
      } else if ((o.kind ?? 'mesh') === 'mesh') geo = { mesh: fromPoly(host.meshOf(o)) };
      const M = host.matrixOf(o);
      if (!relative) return { geo, ...decompose(M) };
      const rel = inv.clone().multiply(M);
      return { geo: transformGeometry(geo, rel), ...decompose(rel) };
    },
  };
}

/** Values for the tree's interface inputs from the modifier's parameters. */
export function modifierInputs(tree: GeoTree, md: Modifier, geometry: Geometry): Record<string, Val> {
  const out: Record<string, Val> = {};
  let geoUsed = false;
  for (const i of tree.inputs) {
    const k = `in_${i.id}`;
    if (i.type === 'geometry') { out[i.name] = geoUsed ? EMPTY : geometry; geoUsed = true; continue; }
    if (i.type === 'string' || i.type === 'object') { out[i.name] = typeof md.params[k] === 'string' ? String(md.params[k]) : typeof i.def === 'string' ? i.def : ''; continue; }
    if (i.type === 'vector') {
      const d = Array.isArray(i.def) && typeof i.def[0] === 'number' ? (i.def as number[]) : [0, 0, 0];
      out[i.name] = constF('vector', [0, 1, 2].map((c) => (md.params[`${k}_${c}`] !== undefined ? Number(md.params[`${k}_${c}`]) : d[c] ?? 0)));
      continue;
    }
    const raw = md.params[k] ?? (typeof i.def === 'number' || typeof i.def === 'boolean' ? i.def : 0);
    out[i.name] = constF(i.type === 'bool' ? 'bool' : i.type === 'int' ? 'int' : 'float', i.type === 'bool' ? !!raw : i.type === 'int' ? Math.round(Number(raw)) : Number(raw));
  }
  return out;
}

/** Runs one Geometry Nodes modifier. Returns a promise only while the boolean kernel loads. */
export function runGeoModifier(mesh: Poly, md: Modifier, host: GeoHost, last = true): Poly | Promise<Poly> {
  const tree = treesOf(host.doc).find((t) => t.id === md.params.tree);
  if (!tree) return mesh;
  const t0 = performance.now();
  const input: Geometry = { mesh: fromPoly(mesh) };
  try {
    const r = runTree(tree, makeEnv(host), modifierInputs(tree, md, input), { viewer: host.record });
    const geoOut = tree.outputs.find((o) => o.type === 'geometry');
    const v = geoOut ? r.outputs[geoOut.name] : undefined;
    const output: Geometry = v && typeof v === 'object' && !('t' in v) ? v : EMPTY;
    if (host.record) {
      records.set(`${host.self.id}:${md.id}`, { objId: host.self.id, modId: md.id, treeId: tree.id, input, output, viewer: r.viewer, errors: r.errors, ms: performance.now() - t0, last });
      bump();
    }
    return geometryToPoly(output);
  } catch (e) {
    if (e instanceof NeedWasm) return loadManifold().then(() => runGeoModifier(mesh, md, host, last));
    throw e;
  }
}
