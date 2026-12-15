// Geometry node definitions: sockets, options and the function each node runs. Values flowing
// between nodes are geometry sets, fields (per-element functions, Blender semantics), strings and
// object ids. Fields are evaluated where a geometry node consumes them, on that geometry's domain.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import {
  EMPTY, adapt, allPositions, compsOf, curveLengths, domainSize, faceAreas, makeCurve, fixDomain, isEmptyGeo, joinGeometry, mainDomain, mapComps, nInst, nPts, positionsOf, realize,
  transformGeometry, withComp, withPositions, type AType, type Attr, type Comp, type Domain, type GCurve, type GInst, type GMesh, type GPoints, type Geometry,
} from './geometry';
import {
  anonName, constF, conv, ctxFor, dimT, evalF, existsF, hashFloat, idF, indexF, isField, lift, map1, namedF, noiseFac, normalF, num1, positionF, single,
  splineParamF, tangentF, vec1, type FT, type Field,
} from './fields';
import {
  boxMesh, circleG, coneG, cubeG, curveCircleG, curveLineG, curveToMesh, deleteCurve, deleteMesh, deletePoints, distributePoints, extrudeMesh, fillCurve,
  flipMesh, gridG, icoSphereG, lineG, mergeMesh, mergePoints, meshToCurve, meshToPoints, pointsToVertices, resampleCurve, scaleElements, spiralG, subdivide,
  uvSphereG, type DeleteMode,
} from './meshops';
import { curveToPoints, dualMesh, filletCurve, nearestIndex, raycastMesh, reverseCurve, triangulateMesh, trimCurve } from './meshops2';
import { convexHull, meshBoolean } from './manifold';
import { distributeInVolume, meshToVolume, pointsToVolume, volumeCube, volumeInfo, volumeToMesh } from './volume';
import type { GItem, GSock, GValue, GeoNode, GeoTree } from './types';

type V3 = [number, number, number];
export type Val = Geometry | Field | string | null;

export interface SockDef {
  name: string;
  type: GSock;
  def?: number | boolean | V3 | string;
  min?: number;
  max?: number;
  /** Unlinked field input reads this field instead of a constant (no value editor). */
  implicit?: 'position' | 'normal' | 'index' | 'id';
  /** Accepts several links (Join Geometry). */
  multi?: boolean;
  /** Value edited on the node, no input dot (Value / Vector input nodes). */
  noLink?: boolean;
}
export interface OptDef { key: string; label: string; choices: string[]; def: string }

export interface GeoEnv {
  /** Another scene object as geometry (in this object's space when `relative`) plus its transform. */
  object(id: string, relative: boolean): { geo: Geometry; loc: V3; rot: V3; scale: V3 } | null;
  trees: Map<string, GeoTree>;
  /** Slot of a material (id or name) on the object being evaluated, -1 when it is not assigned. */
  materialSlot?(ref: string): number;
}

export interface Exec {
  node: GeoNode;
  /** Unique per node instance (group nesting), used for anonymous attributes. */
  uid: string;
  env: GeoEnv;
  opt(k: string): string;
  geo(name: string): Geometry;
  geos(name: string): Geometry[];
  f(name: string): Field;
  num(name: string): number;
  vec(name: string): V3;
  bool(name: string): boolean;
  str(name: string): string;
  raw(name: string): Val;
}

export type Cat = 'Input' | 'Geometry' | 'Mesh' | 'Mesh Primitives' | 'Curve' | 'Curve Primitives' | 'Point' | 'Instances' | 'Volume' | 'Attribute' | 'Math' | 'Vector' | 'Utilities' | 'Texture' | 'Group' | 'Output';

export interface NodeDef {
  label: string;
  cat: Cat;
  inputs: SockDef[] | ((n: GeoNode, trees: Map<string, GeoTree>) => SockDef[]);
  outputs: SockDef[] | ((n: GeoNode, trees: Map<string, GeoTree>) => SockDef[]);
  options?: OptDef[];
  /** Extra node body: float curve points, object list, repeat items. */
  body?: 'curve' | 'objects' | 'items' | 'viewer';
  exec: (x: Exec) => Record<string, Val>;
}

// ---------------------------------------------------------------- helpers

const ftOf = (t: GSock): FT => (t === 'int' ? 'int' : t === 'bool' ? 'bool' : t === 'vector' ? 'vector' : 'float');
export const isFieldSock = (t: GSock) => t === 'float' || t === 'int' || t === 'bool' || t === 'vector';
const S = (name: string, type: GSock, def?: SockDef['def'], extra: Partial<SockDef> = {}): SockDef => ({ name, type, ...(def !== undefined ? { def } : {}), ...extra });
const G = (name = 'Geometry') => S(name, 'geometry');
const SEL = S('Selection', 'bool', true);

/** Values of a field on a component's domain. */
export const on = (c: Comp, d: Domain, f: Field) => evalF(f, ctxFor(c, d));

const DT_OPT = (def = 'Float'): OptDef => ({ key: 'data_type', label: 'Type', choices: ['Float', 'Integer', 'Vector', 'Boolean'], def });
const dtSock = (dt: string): GSock => (dt === 'Integer' ? 'int' : dt === 'Vector' ? 'vector' : dt === 'Boolean' ? 'bool' : 'float');
const DOMAIN_OPT = (choices = ['Point', 'Edge', 'Face', 'Face Corner', 'Spline', 'Instance'], def = 'Point'): OptDef => ({ key: 'domain', label: 'Domain', choices, def });
export const domainOf = (s: string): Domain =>
  (({ Point: 'point', Edge: 'edge', Face: 'face', 'Face Corner': 'corner', Spline: 'spline', Instance: 'instance', Vertices: 'point', Edges: 'edge', Faces: 'face', Corners: 'corner' } as Record<string, Domain>)[s] ?? 'point');

const eulerMatrix = (t: V3, r: V3, s: V3) => new Matrix4().compose(new Vector3(...t), new Quaternion().setFromEuler(new Euler(r[0], r[1], r[2], 'XYZ')), new Vector3(...s));

function withAttr<C extends Comp>(c: C, name: string, a: Attr): C {
  const attrs = new Map(c.attrs);
  attrs.set(name, a);
  return { ...c, attrs };
}

/** Writes a field into an attribute (keeps old values where the selection is false). */
function storeAttr<C extends Comp>(c: C, name: string, d0: Domain, t: FT, value: Field, sel: Field): C {
  const d = fixDomain(c, d0);
  const n = domainSize(c, d);
  const dim = dimT(t);
  const v = on(c, d, conv(value, t));
  const s = on(c, d, sel);
  let data = v;
  if (s.some((x) => !x)) {
    const old = c.attrs.get(name);
    const base = old ? conv(namedF(name, t), t) : constF(t, t === 'vector' ? [0, 0, 0] : 0);
    const prev = on(c, d, base);
    data = new Float32Array(n * dim);
    for (let i = 0; i < n; i++) for (let k = 0; k < dim; k++) data[i * dim + k] = s[i] ? v[i * dim + k]! : prev[i * dim + k]!;
  }
  return withAttr(c, name, { domain: d, type: t as AType, data: data.slice(0, n * dim) });
}

const MESH_PRIM = (label: string, inputs: SockDef[], make: (x: Exec) => GMesh, options?: OptDef[]): NodeDef => ({
  label, cat: 'Mesh Primitives', inputs, outputs: [G('Mesh')], ...(options ? { options } : {}), exec: (x) => ({ Mesh: { mesh: make(x) } }),
});

// ---------------------------------------------------------------- math

const MATH_OPS: Record<string, (a: number, b: number, c: number) => number> = {
  Add: (a, b) => a + b, Subtract: (a, b) => a - b, Multiply: (a, b) => a * b, Divide: (a, b) => (b === 0 ? 0 : a / b),
  'Multiply Add': (a, b, c) => a * b + c, Power: (a, b) => (a < 0 && b !== Math.round(b) ? 0 : a ** b), Logarithm: (a, b) => (a > 0 && b > 0 && b !== 1 ? Math.log(a) / Math.log(b) : 0),
  'Square Root': (a) => (a > 0 ? Math.sqrt(a) : 0), 'Inverse Square Root': (a) => (a > 0 ? 1 / Math.sqrt(a) : 0), Absolute: (a) => Math.abs(a), Exponent: (a) => Math.exp(a),
  Minimum: (a, b) => Math.min(a, b), Maximum: (a, b) => Math.max(a, b), 'Less Than': (a, b) => (a < b ? 1 : 0), 'Greater Than': (a, b) => (a > b ? 1 : 0),
  Sign: (a) => Math.sign(a), Compare: (a, b, c) => (Math.abs(a - b) <= Math.max(c, 1e-5) ? 1 : 0),
  'Smooth Minimum': (a, b, c) => { if (c <= 0) return Math.min(a, b); const h = Math.max(c - Math.abs(a - b), 0) / c; return Math.min(a, b) - h * h * h * c / 6; },
  'Smooth Maximum': (a, b, c) => { if (c <= 0) return Math.max(a, b); const h = Math.max(c - Math.abs(a - b), 0) / c; return Math.max(a, b) + h * h * h * c / 6; },
  Round: (a) => Math.floor(a + 0.5), Floor: (a) => Math.floor(a), Ceil: (a) => Math.ceil(a), Truncate: (a) => Math.trunc(a), Fraction: (a) => a - Math.floor(a),
  'Truncated Modulo': (a, b) => (b === 0 ? 0 : a % b), 'Floored Modulo': (a, b) => (b === 0 ? 0 : a - Math.floor(a / b) * b),
  Wrap: (a, b, c) => { const r = b - c; return r === 0 ? c : a - r * Math.floor((a - c) / r); },
  Snap: (a, b) => (b === 0 ? 0 : Math.floor(a / b) * b), 'Ping-Pong': (a, b) => (b === 0 ? 0 : Math.abs(((((a - b) % (2 * b)) + 2 * b) % (2 * b)) - b)),
  Sine: Math.sin, Cosine: Math.cos, Tangent: Math.tan, Arcsine: (a) => Math.asin(Math.max(-1, Math.min(1, a))), Arccosine: (a) => Math.acos(Math.max(-1, Math.min(1, a))),
  Arctangent: Math.atan, Arctan2: (a, b) => Math.atan2(a, b), 'Hyperbolic Sine': Math.sinh, 'Hyperbolic Cosine': Math.cosh, 'Hyperbolic Tangent': Math.tanh,
  'To Radians': (a) => (a * Math.PI) / 180, 'To Degrees': (a) => (a * 180) / Math.PI,
};

type VOp = (a: V3, b: V3, c: V3, s: number) => V3 | number;
const vlen = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const vdot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vmap = (a: V3, f: (x: number, i: number) => number): V3 => [f(a[0], 0), f(a[1], 1), f(a[2], 2)];
const VMATH_OPS: Record<string, VOp> = {
  Add: (a, b) => vmap(a, (x, i) => x + b[i]!), Subtract: (a, b) => vmap(a, (x, i) => x - b[i]!), Multiply: (a, b) => vmap(a, (x, i) => x * b[i]!),
  Divide: (a, b) => vmap(a, (x, i) => (b[i] ? x / b[i]! : 0)), 'Multiply Add': (a, b, c) => vmap(a, (x, i) => x * b[i]! + c[i]!),
  'Cross Product': (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  Project: (a, b) => { const d = vdot(b, b); return d ? vmap(b, (x) => (x * vdot(a, b)) / d) : [0, 0, 0]; },
  Reflect: (a, b) => { const l = vlen(b) || 1; const n = vmap(b, (x) => x / l); const d = 2 * vdot(a, n); return vmap(a, (x, i) => x - d * n[i]!); },
  'Dot Product': (a, b) => vdot(a, b), Distance: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), Length: (a) => vlen(a),
  Scale: (a, _b, _c, s) => vmap(a, (x) => x * s), Normalize: (a) => { const l = vlen(a); return l ? vmap(a, (x) => x / l) : [0, 0, 0]; },
  Absolute: (a) => vmap(a, Math.abs), Minimum: (a, b) => vmap(a, (x, i) => Math.min(x, b[i]!)), Maximum: (a, b) => vmap(a, (x, i) => Math.max(x, b[i]!)),
  Floor: (a) => vmap(a, Math.floor), Ceil: (a) => vmap(a, Math.ceil), Fraction: (a) => vmap(a, (x) => x - Math.floor(x)),
  Modulo: (a, b) => vmap(a, (x, i) => (b[i] ? x % b[i]! : 0)), Wrap: (a, b, c) => vmap(a, (x, i) => MATH_OPS.Wrap!(x, b[i]!, c[i]!)),
  Snap: (a, b) => vmap(a, (x, i) => (b[i] ? Math.floor(x / b[i]!) * b[i]! : 0)), Sine: (a) => vmap(a, Math.sin), Cosine: (a) => vmap(a, Math.cos), Tangent: (a) => vmap(a, Math.tan),
};
const VMATH_SCALAR = new Set(['Dot Product', 'Distance', 'Length']);

function vecField(ins: Field[], fn: (v: V3[], s: number[]) => V3 | number, outT: FT): Field {
  // ins: vectors first, then scalars marked by type
  return lift(outT, ins, (a, n) => {
    const out = new Float32Array(n * dimT(outT));
    for (let i = 0; i < n; i++) {
      const vs: V3[] = [], ss: number[] = [];
      ins.forEach((f, j) => { if (f.t === 'vector') vs.push([a[j]![i * 3]!, a[j]![i * 3 + 1]!, a[j]![i * 3 + 2]!]); else ss.push(a[j]![i]!); });
      const r = fn(vs, ss);
      if (typeof r === 'number') out[outT === 'vector' ? i * 3 : i] = r;
      else { out[i * 3] = r[0]; out[i * 3 + 1] = r[1]; out[i * 3 + 2] = r[2]; }
    }
    return out;
  });
}

function floatCurve(points: Array<[number, number]>, x: number): number {
  const p = [...points].sort((a, b) => a[0] - b[0]);
  if (!p.length) return x;
  if (x <= p[0]![0]) return p[0]![1];
  for (let i = 1; i < p.length; i++) {
    if (x <= p[i]![0]) {
      const a = p[i - 1]!, b = p[i]!;
      const t = b[0] > a[0] ? (x - a[0]) / (b[0] - a[0]) : 0;
      const s = t * t * (3 - 2 * t);
      return a[1] + (b[1] - a[1]) * s;
    }
  }
  return p[p.length - 1]![1];
}

function alignEuler(rot: V3, factor: number, vec: V3, axis: string): V3 {
  const l = vlen(vec);
  if (l < 1e-9) return rot;
  const q = new Quaternion().setFromEuler(new Euler(rot[0], rot[1], rot[2], 'XYZ'));
  const local = axis === 'X' ? new Vector3(1, 0, 0) : axis === 'Y' ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
  const cur = local.clone().applyQuaternion(q);
  const target = new Vector3(vec[0] / l, vec[1] / l, vec[2] / l);
  const d = new Quaternion().setFromUnitVectors(cur, target);
  const full = new Quaternion().slerpQuaternions(new Quaternion(), d, Math.max(0, Math.min(1, factor)));
  const e = new Euler().setFromQuaternion(full.multiply(q), 'XYZ');
  return [e.x, e.y, e.z];
}

// ---------------------------------------------------------------- per-component helpers

function deleteComp(c: Comp, d: Domain, sel: Float32Array, mode: DeleteMode): Comp | undefined {
  if (c.kind === 'mesh') return deleteMesh(c, d, sel, mode);
  if (c.kind === 'curve') return deleteCurve(c, d, sel);
  if (c.kind === 'points') return deletePoints(c, sel);
  const keep: number[] = [];
  for (let i = 0; i < nInst(c); i++) if (!sel[i]) keep.push(i);
  const xf = new Float32Array(keep.length * 16);
  keep.forEach((k, i) => xf.set(c.xf.subarray(k * 16, k * 16 + 16), i * 16));
  const attrs = new Map<string, Attr>();
  for (const [k, a] of c.attrs) {
    const dim = a.type === 'vector' ? 3 : a.type === 'float2' ? 2 : 1;
    const data = new Float32Array(keep.length * dim);
    keep.forEach((s, i) => data.set(a.data.subarray(s * dim, s * dim + dim), i * dim));
    attrs.set(k, { ...a, data });
  }
  return { kind: 'instances', refs: c.refs, ref: Uint32Array.from(keep, (k) => c.ref[k]!), xf, attrs };
}

function separate(g: Geometry, domain: Domain, sel: Field, invert: boolean): Geometry {
  return mapComps(g, (c) => {
    const d = fixDomain(c, domain);
    const s = on(c, d, sel);
    const del = new Float32Array(s.length);
    for (let i = 0; i < s.length; i++) del[i] = (s[i] ? 1 : 0) ^ (invert ? 0 : 1);
    return deleteComp(c, d, del, 'all');
  });
}

function instanceOnPoints(src: Geometry, sel: Field, inst: Geometry, rot: Field, scale: Field): GInst | undefined {
  const xfs: number[] = [];
  const attrSrc: Array<{ c: Comp; idx: number[] }> = [];
  const M = new Matrix4(), q = new Quaternion(), e = new Euler();
  for (const c of [src.mesh, src.points, src.curve, src.inst].filter(Boolean) as Comp[]) {
    const d = c.kind === 'instances' ? 'instance' : 'point';
    const s = on(c, d, sel), r = on(c, d, conv(rot, 'vector')), sc = on(c, d, conv(scale, 'vector'));
    const p = positionsOf(c);
    const idx: number[] = [];
    for (let i = 0; i < s.length; i++) {
      if (!s[i]) continue;
      idx.push(i);
      e.set(r[i * 3]!, r[i * 3 + 1]!, r[i * 3 + 2]!, 'XYZ');
      M.compose(new Vector3(p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!), q.setFromEuler(e), new Vector3(sc[i * 3]!, sc[i * 3 + 1]!, sc[i * 3 + 2]!));
      xfs.push(...M.elements);
    }
    attrSrc.push({ c, idx });
  }
  const n = xfs.length / 16;
  if (!n) return undefined;
  // point attributes become instance attributes
  const attrs = new Map<string, Attr>();
  const names = new Set<string>();
  for (const { c } of attrSrc) for (const [k] of c.attrs) names.add(k);
  for (const k of names) {
    let type: AType | null = null;
    for (const { c } of attrSrc) { const a = c.attrs.get(k); if (a) type = a.type === 'float2' ? 'vector' : a.type; }
    if (!type) continue;
    const t = type as FT;
    const dim = dimT(t);
    const data = new Float32Array(n * dim);
    let o = 0;
    for (const { c, idx } of attrSrc) {
      const d = c.kind === 'instances' ? 'instance' : 'point';
      const v = c.attrs.has(k) ? on(c, d, namedF(k, t)) : null;
      for (const i of idx) { if (v) for (let q2 = 0; q2 < dim; q2++) data[o * dim + q2] = v[i * dim + q2]!; o++; }
    }
    attrs.set(k, { domain: 'instance', type: t, data });
  }
  return { kind: 'instances', refs: [inst], ref: new Uint32Array(n), xf: Float32Array.from(xfs), attrs };
}

/** Object geometry as a node value (meshes / curves of other objects). */
function objectInfo(x: Exec): Record<string, Val> {
  const id = x.str('Object');
  const r = id ? x.env.object(id, x.opt('transform_space') === 'Relative') : null;
  if (!r) return { Location: constF('vector', [0, 0, 0]), Rotation: constF('vector', [0, 0, 0]), Scale: constF('vector', [1, 1, 1]), Geometry: EMPTY };
  return { Location: constF('vector', r.loc), Rotation: constF('vector', r.rot), Scale: constF('vector', r.scale), Geometry: r.geo };
}

// ---------------------------------------------------------------- the node table

const items = (n: GeoNode): GItem[] => (Array.isArray(n.values.items) && n.values.items.length && typeof n.values.items[0] === 'object' ? (n.values.items as GItem[]) : [{ name: 'Geometry', type: 'geometry' }]);

export const GEO_NODES: Record<string, NodeDef> = {
  // ------------------------------------------------ group / zone
  group_input: {
    label: 'Group Input', cat: 'Group', inputs: [],
    outputs: (_n, trees) => { void trees; return []; },
    exec: () => ({}),
  },
  group_output: { label: 'Group Output', cat: 'Group', inputs: [], outputs: [], exec: () => ({}) },
  group: { label: 'Group', cat: 'Group', inputs: [], outputs: [], exec: () => ({}) },
  repeat_in: {
    label: 'Repeat Input', cat: 'Utilities',
    inputs: () => [S('Iterations', 'int', 1, { min: 0 })],
    outputs: () => [S('Iteration', 'int')],
    exec: () => ({}),
  },
  repeat_out: { label: 'Repeat Output', cat: 'Utilities', inputs: (n) => items(n).map((i) => S(i.name, i.type)), outputs: (n) => items(n).map((i) => S(i.name, i.type)), body: 'items', exec: () => ({}) },

  // ------------------------------------------------ input
  value: { label: 'Value', cat: 'Input', inputs: [S('Value', 'float', 0.5, { noLink: true })], outputs: [S('Value', 'float')], exec: (x) => ({ Value: constF('float', x.num('Value')) }) },
  integer: { label: 'Integer', cat: 'Input', inputs: [S('Integer', 'int', 0, { noLink: true })], outputs: [S('Integer', 'int')], exec: (x) => ({ Integer: constF('int', Math.round(x.num('Integer'))) }) },
  boolean: { label: 'Boolean', cat: 'Input', inputs: [S('Boolean', 'bool', false, { noLink: true })], outputs: [S('Boolean', 'bool')], exec: (x) => ({ Boolean: constF('bool', x.bool('Boolean')) }) },
  vector: { label: 'Vector', cat: 'Input', inputs: [S('Vector', 'vector', [0, 0, 0], { noLink: true })], outputs: [S('Vector', 'vector')], exec: (x) => ({ Vector: constF('vector', x.vec('Vector')) }) },
  string: { label: 'String', cat: 'Input', inputs: [S('String', 'string', '', { noLink: true })], outputs: [S('String', 'string')], exec: (x) => ({ String: x.str('String') }) },
  position: { label: 'Position', cat: 'Input', inputs: [], outputs: [S('Position', 'vector')], exec: () => ({ Position: positionF }) },
  normal: { label: 'Normal', cat: 'Input', inputs: [], outputs: [S('Normal', 'vector')], exec: () => ({ Normal: normalF }) },
  index: { label: 'Index', cat: 'Input', inputs: [], outputs: [S('Index', 'int')], exec: () => ({ Index: indexF }) },
  id: { label: 'ID', cat: 'Input', inputs: [], outputs: [S('ID', 'int')], exec: () => ({ ID: idF }) },
  named_attribute: {
    label: 'Named Attribute', cat: 'Input', options: [DT_OPT()], inputs: [S('Name', 'string', '')],
    outputs: (n) => [S('Attribute', dtSock(String(n.values.data_type ?? 'Float'))), S('Exists', 'bool')],
    exec: (x) => ({ Attribute: namedF(x.str('Name'), ftOf(dtSock(x.opt('data_type')))), Exists: existsF(x.str('Name')) }),
  },
  spline_parameter: { label: 'Spline Parameter', cat: 'Curve', inputs: [], outputs: [S('Factor', 'float'), S('Length', 'float'), S('Index', 'int')], exec: () => ({ Factor: splineParamF('factor'), Length: splineParamF('length'), Index: splineParamF('index') }) },
  curve_tangent: { label: 'Curve Tangent', cat: 'Curve', inputs: [], outputs: [S('Tangent', 'vector')], exec: () => ({ Tangent: tangentF }) },
  object_info: {
    label: 'Object Info', cat: 'Input', options: [{ key: 'transform_space', label: 'Space', choices: ['Original', 'Relative'], def: 'Relative' }],
    inputs: [S('Object', 'object', '')], outputs: [S('Location', 'vector'), S('Rotation', 'vector'), S('Scale', 'vector'), G()], exec: objectInfo,
  },
  join_objects: {
    label: 'Join Objects', cat: 'Input', body: 'objects', options: [{ key: 'transform_space', label: 'Space', choices: ['Original', 'Relative'], def: 'Relative' }],
    inputs: [], outputs: [S('Instances', 'geometry')],
    exec: (x) => {
      const ids = Array.isArray(x.node.values.objects) ? (x.node.values.objects as string[]) : [];
      const refs: Geometry[] = [];
      const xf: number[] = [];
      for (const id of ids) {
        const r = x.env.object(id, false);
        if (!r) continue;
        refs.push(r.geo);
        const rel = x.opt('transform_space') !== 'Original';
        const rr = rel ? x.env.object(id, true) : null;
        xf.push(...(rr ? eulerMatrix(rr.loc, rr.rot, rr.scale) : new Matrix4()).elements);
      }
      if (!refs.length) return { Instances: EMPTY };
      return { Instances: { inst: { kind: 'instances', refs, ref: Uint32Array.from(refs, (_, i) => i), xf: Float32Array.from(xf), attrs: new Map() } } };
    },
  },

  // ------------------------------------------------ geometry
  transform: {
    label: 'Transform Geometry', cat: 'Geometry', inputs: [G(), S('Translation', 'vector', [0, 0, 0]), S('Rotation', 'vector', [0, 0, 0]), S('Scale', 'vector', [1, 1, 1])], outputs: [G()],
    exec: (x) => ({ Geometry: transformGeometry(x.geo('Geometry'), eulerMatrix(x.vec('Translation'), x.vec('Rotation'), x.vec('Scale'))) }),
  },
  join: { label: 'Join Geometry', cat: 'Geometry', inputs: [S('Geometry', 'geometry', undefined, { multi: true })], outputs: [G()], exec: (x) => ({ Geometry: joinGeometry(x.geos('Geometry')) }) },
  set_position: {
    label: 'Set Position', cat: 'Geometry', inputs: [G(), SEL, S('Position', 'vector', undefined, { implicit: 'position' }), S('Offset', 'vector', [0, 0, 0])], outputs: [G()],
    exec: (x) => {
      const sel = x.f('Selection'), P = x.f('Position'), O = x.f('Offset');
      return {
        Geometry: mapComps(x.geo('Geometry'), (c) => {
          const d = mainDomain(c);
          const ctx = ctxFor(c, d);
          const s = evalF(sel, ctx), p = evalF(P, ctx), o = evalF(O, ctx);
          const old = positionsOf(c);
          const pos = new Float32Array(old.length);
          for (let i = 0; i < old.length / 3; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = s[i] ? p[i * 3 + k]! + o[i * 3 + k]! : old[i * 3 + k]!;
          return withPositions(c, pos);
        }),
      };
    },
  },
  bounding_box: {
    label: 'Bounding Box', cat: 'Geometry', inputs: [G()], outputs: [S('Bounding Box', 'geometry'), S('Min', 'vector'), S('Max', 'vector')],
    exec: (x) => {
      const p = allPositions(x.geo('Geometry'));
      if (!p.length) return { 'Bounding Box': EMPTY, Min: constF('vector', [0, 0, 0]), Max: constF('vector', [0, 0, 0]) };
      const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, p[i + k]!); hi[k] = Math.max(hi[k]!, p[i + k]!); }
      return { 'Bounding Box': { mesh: boxMesh(lo, hi) }, Min: constF('vector', lo), Max: constF('vector', hi) };
    },
  },
  convex_hull: {
    label: 'Convex Hull', cat: 'Geometry', inputs: [G()], outputs: [S('Convex Hull', 'geometry')],
    exec: (x) => { const m = convexHull(allPositions(x.geo('Geometry'))); return { 'Convex Hull': m ? { mesh: m } : EMPTY }; },
  },
  delete_geometry: {
    label: 'Delete Geometry', cat: 'Geometry', options: [DOMAIN_OPT(), { key: 'mode', label: 'Mode', choices: ['All', 'Only Edges & Faces', 'Only Faces'], def: 'All' }],
    inputs: [G(), S('Selection', 'bool', true)], outputs: [G()],
    exec: (x) => {
      const mode: DeleteMode = x.opt('mode') === 'Only Faces' ? 'only_face' : x.opt('mode') === 'Only Edges & Faces' ? 'edge_face' : 'all';
      const sel = x.f('Selection');
      return { Geometry: mapComps(x.geo('Geometry'), (c) => { const d = fixDomain(c, domainOf(x.opt('domain'))); return deleteComp(c, d, on(c, d, sel), mode); }) };
    },
  },
  separate_geometry: {
    label: 'Separate Geometry', cat: 'Geometry', options: [DOMAIN_OPT()], inputs: [G(), SEL], outputs: [S('Selection', 'geometry'), S('Inverted', 'geometry')],
    exec: (x) => { const g = x.geo('Geometry'), d = domainOf(x.opt('domain')), s = x.f('Selection'); return { Selection: separate(g, d, s, false), Inverted: separate(g, d, s, true) }; },
  },
  merge_by_distance: {
    label: 'Merge by Distance', cat: 'Geometry', inputs: [G(), SEL, S('Distance', 'float', 0.001, { min: 0 })], outputs: [G()],
    exec: (x) => {
      const sel = x.f('Selection'), dist = Math.max(0, x.num('Distance'));
      return { Geometry: mapComps(x.geo('Geometry'), (c) => (c.kind === 'mesh' ? mergeMesh(c, on(c, 'point', sel), dist) : c.kind === 'points' ? mergePoints(c, on(c, 'point', sel), dist) : c)) };
    },
  },
  realize_instances: { label: 'Realize Instances', cat: 'Instances', inputs: [G()], outputs: [G()], exec: (x) => ({ Geometry: realize(x.geo('Geometry')) }) },
  instance_on_points: {
    label: 'Instance on Points', cat: 'Instances',
    inputs: [S('Points', 'geometry'), SEL, S('Instance', 'geometry'), S('Rotation', 'vector', [0, 0, 0]), S('Scale', 'vector', [1, 1, 1])], outputs: [S('Instances', 'geometry')],
    exec: (x) => {
      const inst = x.geo('Instance');
      if (isEmptyGeo(inst)) return { Instances: EMPTY };
      const r = instanceOnPoints(x.geo('Points'), x.f('Selection'), inst, x.f('Rotation'), x.f('Scale'));
      return { Instances: r ? { inst: r } : EMPTY };
    },
  },
  translate_instances: {
    label: 'Translate Instances', cat: 'Instances', inputs: [S('Instances', 'geometry'), SEL, S('Translation', 'vector', [0, 0, 0])], outputs: [S('Instances', 'geometry')],
    exec: (x) => {
      const g = x.geo('Instances');
      if (!g.inst) return { Instances: g };
      const c = g.inst, s = on(c, 'instance', x.f('Selection')), t = on(c, 'instance', x.f('Translation'));
      const xf = c.xf.slice();
      for (let i = 0; i < nInst(c); i++) if (s[i]) for (let k = 0; k < 3; k++) xf[i * 16 + 12 + k] = xf[i * 16 + 12 + k]! + t[i * 3 + k]!;
      return { Instances: withComp(g, { ...c, xf }, 'instances') };
    },
  },
  capture_attribute: {
    label: 'Capture Attribute', cat: 'Attribute', options: [DT_OPT(), DOMAIN_OPT()],
    inputs: (n) => [G(), S('Value', dtSock(String(n.values.data_type ?? 'Float')))], outputs: (n) => [G(), S('Attribute', dtSock(String(n.values.data_type ?? 'Float')))],
    exec: (x) => {
      const t = ftOf(dtSock(x.opt('data_type')));
      const name = anonName(x.uid, 'Attribute');
      const v = x.f('Value');
      const all = constF('bool', true);
      return { Geometry: mapComps(x.geo('Geometry'), (c) => storeAttr(c, name, domainOf(x.opt('domain')), t, v, all)), Attribute: namedF(name, t) };
    },
  },
  store_named_attribute: {
    label: 'Store Named Attribute', cat: 'Attribute', options: [DT_OPT(), DOMAIN_OPT()],
    inputs: (n) => [G(), SEL, S('Name', 'string', ''), S('Value', dtSock(String(n.values.data_type ?? 'Float')))], outputs: [G()],
    exec: (x) => {
      const name = x.str('Name');
      if (!name || name === 'position') return { Geometry: x.geo('Geometry') };
      const t = ftOf(dtSock(x.opt('data_type')));
      const v = x.f('Value'), sel = x.f('Selection');
      return { Geometry: mapComps(x.geo('Geometry'), (c) => storeAttr(c, name, domainOf(x.opt('domain')), t, v, sel)) };
    },
  },
  remove_attribute: {
    label: 'Remove Named Attribute', cat: 'Attribute', inputs: [G(), S('Name', 'string', '')], outputs: [G()],
    exec: (x) => { const name = x.str('Name'); return { Geometry: mapComps(x.geo('Geometry'), (c) => { if (!c.attrs.has(name)) return c; const attrs = new Map(c.attrs); attrs.delete(name); return { ...c, attrs }; }) }; },
  },
  set_material_index: {
    label: 'Set Material Index', cat: 'Mesh', inputs: [G(), SEL, S('Material Index', 'int', 0, { min: 0 })], outputs: [G()],
    exec: (x) => { const v = x.f('Material Index'), sel = x.f('Selection'); return { Geometry: mapComps(x.geo('Geometry'), (c) => (c.kind === 'mesh' ? storeAttr(c, 'material_index', 'face', 'int', v, sel) : c)) }; },
  },
  switch: {
    label: 'Switch', cat: 'Utilities', options: [{ key: 'input_type', label: 'Type', choices: ['Geometry', 'Float', 'Integer', 'Vector', 'Boolean'], def: 'Geometry' }],
    inputs: (n) => { const t: GSock = String(n.values.input_type ?? 'Geometry') === 'Geometry' ? 'geometry' : dtSock(String(n.values.input_type)); return [S('Switch', 'bool', false), S('False', t), S('True', t)]; },
    outputs: (n) => [S('Output', String(n.values.input_type ?? 'Geometry') === 'Geometry' ? 'geometry' : dtSock(String(n.values.input_type)))],
    exec: (x) => {
      if (x.opt('input_type') === 'Geometry') return { Output: x.bool('Switch') ? x.geo('True') : x.geo('False') };
      const s = x.f('Switch');
      if (s.c) return { Output: s.c[0] ? x.f('True') : x.f('False') };
      const a = x.f('False'), b = x.f('True');
      const t = a.t, dim = dimT(t);
      return { Output: lift(t, [s, a, b], (v, n) => { const o = new Float32Array(n * dim); for (let i = 0; i < n; i++) for (let k = 0; k < dim; k++) o[i * dim + k] = v[0]![i] ? v[2]![i * dim + k]! : v[1]![i * dim + k]!; return o; }) };
    },
  },
  viewer: {
    label: 'Viewer', cat: 'Output', body: 'viewer', options: [DOMAIN_OPT(['Auto', 'Point', 'Edge', 'Face', 'Face Corner', 'Spline', 'Instance'], 'Auto')],
    inputs: [G(), S('Value', 'float', 0)], outputs: [], exec: () => ({}),
  },

  // ------------------------------------------------ mesh primitives
  cube: MESH_PRIM('Cube', [S('Size', 'vector', [10, 10, 10]), S('Vertices X', 'int', 2, { min: 2 }), S('Vertices Y', 'int', 2, { min: 2 }), S('Vertices Z', 'int', 2, { min: 2 })],
    (x) => cubeG(x.vec('Size'), x.num('Vertices X'), x.num('Vertices Y'), x.num('Vertices Z'))),
  uv_sphere: MESH_PRIM('UV Sphere', [S('Segments', 'int', 32, { min: 3 }), S('Rings', 'int', 16, { min: 2 }), S('Radius', 'float', 10, { min: 0 })], (x) => uvSphereG(x.num('Segments'), x.num('Rings'), x.num('Radius'))),
  ico_sphere: MESH_PRIM('Ico Sphere', [S('Radius', 'float', 10, { min: 0 }), S('Subdivisions', 'int', 1, { min: 1, max: 7 })], (x) => icoSphereG(x.num('Radius'), Math.min(7, x.num('Subdivisions')))),
  cylinder: MESH_PRIM('Cylinder', [S('Vertices', 'int', 32, { min: 3 }), S('Side Segments', 'int', 1, { min: 1 }), S('Radius', 'float', 10, { min: 0 }), S('Depth', 'float', 20, { min: 0 })],
    (x) => coneG(x.num('Vertices'), x.num('Side Segments'), x.num('Radius'), x.num('Radius'), x.num('Depth'), x.opt('fill_type').toLowerCase().replace('n-gon', 'ngon')),
    [{ key: 'fill_type', label: 'Fill', choices: ['N-Gon', 'Triangles', 'None'], def: 'N-Gon' }]),
  cone: MESH_PRIM('Cone', [S('Vertices', 'int', 32, { min: 3 }), S('Side Segments', 'int', 1, { min: 1 }), S('Radius Top', 'float', 0, { min: 0 }), S('Radius Bottom', 'float', 10, { min: 0 }), S('Depth', 'float', 20, { min: 0 })],
    (x) => coneG(x.num('Vertices'), x.num('Side Segments'), x.num('Radius Top'), x.num('Radius Bottom'), x.num('Depth'), x.opt('fill_type').toLowerCase().replace('n-gon', 'ngon')),
    [{ key: 'fill_type', label: 'Fill', choices: ['N-Gon', 'Triangles', 'None'], def: 'N-Gon' }]),
  grid: MESH_PRIM('Grid', [S('Size X', 'float', 10, { min: 0 }), S('Size Y', 'float', 10, { min: 0 }), S('Vertices X', 'int', 3, { min: 1 }), S('Vertices Y', 'int', 3, { min: 1 })],
    (x) => gridG(x.num('Size X'), x.num('Size Y'), x.num('Vertices X'), x.num('Vertices Y'))),
  mesh_line: MESH_PRIM('Mesh Line', [S('Count', 'int', 10, { min: 1 }), S('Start Location', 'vector', [0, 0, 0]), S('Offset', 'vector', [0, 0, 1])],
    (x) => lineG(x.num('Count'), x.vec('Start Location'), x.vec('Offset'), x.opt('mode') === 'End Points'),
    [{ key: 'mode', label: 'Mode', choices: ['Offset', 'End Points'], def: 'Offset' }]),
  mesh_circle: MESH_PRIM('Mesh Circle', [S('Vertices', 'int', 32, { min: 3 }), S('Radius', 'float', 10, { min: 0 })],
    (x) => circleG(x.num('Vertices'), x.num('Radius'), x.opt('fill_type').toLowerCase().replace('n-gon', 'ngon')),
    [{ key: 'fill_type', label: 'Fill', choices: ['None', 'N-Gon', 'Triangles'], def: 'None' }]),

  // ------------------------------------------------ mesh operations
  subdivision_surface: {
    label: 'Subdivision Surface', cat: 'Mesh', inputs: [S('Mesh', 'geometry'), S('Level', 'int', 1, { min: 0, max: 6 })], outputs: [S('Mesh', 'geometry')],
    exec: (x) => { const g = x.geo('Mesh'); return { Mesh: g.mesh ? withComp(g, subdivide(g.mesh, x.num('Level'), true), 'mesh') : g }; },
  },
  subdivide_mesh: {
    label: 'Subdivide Mesh', cat: 'Mesh', inputs: [S('Mesh', 'geometry'), S('Level', 'int', 1, { min: 0, max: 6 })], outputs: [S('Mesh', 'geometry')],
    exec: (x) => { const g = x.geo('Mesh'); return { Mesh: g.mesh ? withComp(g, subdivide(g.mesh, x.num('Level'), false), 'mesh') : g }; },
  },
  extrude_mesh: {
    label: 'Extrude Mesh', cat: 'Mesh', options: [{ key: 'mode', label: 'Mode', choices: ['Faces', 'Edges', 'Vertices'], def: 'Faces' }],
    inputs: (n) => [S('Mesh', 'geometry'), SEL, S('Offset', 'vector', undefined, { implicit: 'normal' }), S('Offset Scale', 'float', 1), ...(String(n.values.mode ?? 'Faces') === 'Faces' ? [S('Individual', 'bool', true)] : [])],
    outputs: [S('Mesh', 'geometry'), S('Top', 'bool'), S('Side', 'bool')],
    exec: (x) => {
      const g = x.geo('Mesh');
      const top = anonName(x.uid, 'Top'), side = anonName(x.uid, 'Side');
      if (!g.mesh) return { Mesh: g, Top: constF('bool', false), Side: constF('bool', false) };
      const mode = x.opt('mode') === 'Vertices' ? 'vertices' : x.opt('mode') === 'Edges' ? 'edges' : 'faces';
      const m = g.mesh;
      const selD: Domain = mode === 'vertices' ? 'point' : mode === 'edges' ? 'edge' : 'face';
      const offD: Domain = mode === 'faces' ? 'face' : 'point';
      const sel = on(m, selD, x.f('Selection'));
      const off = on(m, offD, x.f('Offset')).slice();
      const sc = on(m, offD, x.f('Offset Scale'));
      for (let i = 0; i < sc.length; i++) for (let k = 0; k < 3; k++) off[i * 3 + k] = off[i * 3 + k]! * sc[i]!;
      const r = extrudeMesh(m, mode, sel, off, mode === 'faces' && x.bool('Individual'));
      let out = withAttr(r.mesh, top, { domain: r.top.domain, type: 'bool', data: r.top.data });
      out = withAttr(out, side, { domain: r.side.domain, type: 'bool', data: r.side.data });
      return { Mesh: withComp(g, out, 'mesh'), Top: namedF(top, 'bool'), Side: namedF(side, 'bool') };
    },
  },
  flip_faces: {
    label: 'Flip Faces', cat: 'Mesh', inputs: [S('Mesh', 'geometry'), SEL], outputs: [S('Mesh', 'geometry')],
    exec: (x) => { const g = x.geo('Mesh'); return { Mesh: g.mesh ? withComp(g, flipMesh(g.mesh, on(g.mesh, 'face', x.f('Selection'))), 'mesh') : g }; },
  },
  scale_elements: {
    label: 'Scale Elements', cat: 'Mesh', options: [{ key: 'domain', label: 'Domain', choices: ['Face', 'Edge'], def: 'Face' }],
    inputs: [G(), SEL, S('Scale', 'float', 1), S('Center', 'vector', undefined, { implicit: 'position' })], outputs: [G()],
    exec: (x) => {
      const g = x.geo('Geometry');
      if (!g.mesh) return { Geometry: g };
      const d = x.opt('domain') === 'Edge' ? 'edge' : 'face';
      const m = g.mesh;
      return { Geometry: withComp(g, scaleElements(m, d, on(m, d, x.f('Selection')), on(m, d, x.f('Scale')), on(m, d, x.f('Center'))), 'mesh') };
    },
  },
  mesh_boolean: {
    label: 'Mesh Boolean', cat: 'Mesh', options: [{ key: 'operation', label: 'Operation', choices: ['Difference', 'Union', 'Intersect'], def: 'Difference' }],
    inputs: (n) => [...(String(n.values.operation ?? 'Difference') === 'Difference' ? [S('Mesh 1', 'geometry')] : []), S('Mesh 2', 'geometry', undefined, { multi: true })], outputs: [S('Mesh', 'geometry')],
    exec: (x) => {
      const op = x.opt('operation') === 'Union' ? 'union' : x.opt('operation') === 'Intersect' ? 'intersect' : 'difference';
      const a = op === 'difference' ? realize(x.geo('Mesh 1')).mesh : undefined;
      const b = x.geos('Mesh 2').map((g) => realize(g).mesh).filter(Boolean) as GMesh[];
      if (op === 'difference' && !b.length) return { Mesh: a ? { mesh: a } : EMPTY };
      const m = meshBoolean(op, a, b);
      return { Mesh: m ? { mesh: m } : EMPTY };
    },
  },
  distribute_points: {
    label: 'Distribute Points on Faces', cat: 'Point', options: [{ key: 'distribute_method', label: 'Method', choices: ['Random', 'Poisson Disk'], def: 'Random' }],
    inputs: (n) => (String(n.values.distribute_method ?? 'Random') === 'Random'
      ? [S('Mesh', 'geometry'), SEL, S('Density', 'float', 0.1, { min: 0 }), S('Seed', 'int', 0)]
      : [S('Mesh', 'geometry'), SEL, S('Distance Min', 'float', 1, { min: 0 }), S('Density Max', 'float', 1, { min: 0 }), S('Density Factor', 'float', 1, { min: 0, max: 1 }), S('Seed', 'int', 0)]),
    outputs: [S('Points', 'geometry'), S('Normal', 'vector'), S('Rotation', 'vector')],
    exec: (x) => {
      const g = x.geo('Mesh');
      const nName = anonName(x.uid, 'Normal'), rName = anonName(x.uid, 'Rotation');
      const outs = { Normal: namedF(nName, 'vector'), Rotation: namedF(rName, 'vector') };
      if (!g.mesh) return { Points: EMPTY, ...outs };
      const m = g.mesh;
      const poisson = x.opt('distribute_method') === 'Poisson Disk';
      const dens = on(m, 'point', x.f(poisson ? 'Density Factor' : 'Density'));
      const pts = distributePoints(m, on(m, 'face', x.f('Selection')), dens, poisson ? 'poisson' : 'random', poisson ? x.num('Density Max') : 0, poisson ? x.num('Distance Min') : 0, Math.round(x.num('Seed')), nName, rName);
      return { Points: { points: pts }, ...outs };
    },
  },
  mesh_to_points: {
    label: 'Mesh to Points', cat: 'Point', options: [{ key: 'mode', label: 'Mode', choices: ['Vertices', 'Edges', 'Faces', 'Corners'], def: 'Vertices' }],
    inputs: [S('Mesh', 'geometry'), SEL, S('Position', 'vector', undefined, { implicit: 'position' }), S('Radius', 'float', 0.5, { min: 0 })], outputs: [S('Points', 'geometry')],
    exec: (x) => {
      const g = x.geo('Mesh');
      if (!g.mesh) return { Points: EMPTY };
      const m = g.mesh, d = domainOf(x.opt('mode'));
      return { Points: { points: meshToPoints(m, d, on(m, d, x.f('Selection')), on(m, d, x.f('Position')), on(m, d, x.f('Radius'))) } };
    },
  },
  points_to_vertices: {
    label: 'Points to Vertices', cat: 'Point', inputs: [S('Points', 'geometry'), SEL], outputs: [S('Mesh', 'geometry')],
    exec: (x) => { const g = x.geo('Points'); return { Mesh: g.points ? { mesh: pointsToVertices(g.points, on(g.points, 'point', x.f('Selection'))) } : EMPTY }; },
  },
  points: {
    label: 'Points', cat: 'Point', inputs: [S('Count', 'int', 1, { min: 0 }), S('Position', 'vector', [0, 0, 0]), S('Radius', 'float', 0.5, { min: 0 })], outputs: [S('Points', 'geometry')],
    exec: (x) => {
      const n = Math.max(0, Math.round(x.num('Count')));
      const shell: GPoints = { kind: 'points', pos: new Float32Array(n * 3), attrs: new Map() };
      const ctx = ctxFor(shell, 'point');
      const pos = evalF(x.f('Position'), ctx).slice(0, n * 3);
      return { Points: { points: { kind: 'points', pos, attrs: new Map([['radius', { domain: 'point', type: 'float', data: evalF(x.f('Radius'), ctx).slice(0, n) }]]) } } };
    },
  },

  // ------------------------------------------------ curves
  curve_line: { label: 'Curve Line', cat: 'Curve Primitives', inputs: [S('Start', 'vector', [0, 0, 0]), S('End', 'vector', [0, 0, 10])], outputs: [S('Curve', 'geometry')], exec: (x) => ({ Curve: { curve: curveLineG(x.vec('Start'), x.vec('End')) } }) },
  curve_circle: { label: 'Curve Circle', cat: 'Curve Primitives', inputs: [S('Resolution', 'int', 32, { min: 3 }), S('Radius', 'float', 10, { min: 0 })], outputs: [S('Curve', 'geometry')], exec: (x) => ({ Curve: { curve: curveCircleG(x.num('Resolution'), x.num('Radius')) } }) },
  curve_spiral: {
    label: 'Spiral', cat: 'Curve Primitives', inputs: [S('Resolution', 'int', 32, { min: 1 }), S('Rotations', 'float', 2), S('Start Radius', 'float', 10), S('End Radius', 'float', 20), S('Height', 'float', 20), S('Reverse', 'bool', false)],
    outputs: [S('Curve', 'geometry')], exec: (x) => ({ Curve: { curve: spiralG(x.num('Resolution'), x.num('Rotations'), x.num('Start Radius'), x.num('End Radius'), x.num('Height'), x.bool('Reverse')) } }),
  },
  resample_curve: {
    label: 'Resample Curve', cat: 'Curve', options: [{ key: 'mode', label: 'Mode', choices: ['Count', 'Length'], def: 'Count' }],
    inputs: (n) => [S('Curve', 'geometry'), String(n.values.mode ?? 'Count') === 'Length' ? S('Length', 'float', 1, { min: 0.001 }) : S('Count', 'int', 10, { min: 1 })], outputs: [S('Curve', 'geometry')],
    exec: (x) => {
      const g = x.geo('Curve');
      if (!g.curve) return { Curve: g };
      const len = x.opt('mode') === 'Length';
      return { Curve: withComp(g, resampleCurve(g.curve, len ? 'length' : 'count', len ? new Float32Array(0) : on(g.curve, 'spline', x.f('Count')), len ? x.num('Length') : 0), 'curve') };
    },
  },
  curve_to_mesh: {
    label: 'Curve to Mesh', cat: 'Curve', inputs: [S('Curve', 'geometry'), S('Profile Curve', 'geometry'), S('Scale', 'float', 1), S('Fill Caps', 'bool', false)], outputs: [S('Mesh', 'geometry')],
    exec: (x) => {
      const g = realize(x.geo('Curve'));
      if (!g.curve) return { Mesh: EMPTY };
      const prof = realize(x.geo('Profile Curve')).curve ?? null;
      return { Mesh: { mesh: curveToMesh(g.curve, prof, x.bool('Fill Caps'), on(g.curve, 'point', x.f('Scale'))) } };
    },
  },
  mesh_to_curve: {
    label: 'Mesh to Curve', cat: 'Mesh', inputs: [S('Mesh', 'geometry'), SEL], outputs: [S('Curve', 'geometry')],
    exec: (x) => { const g = x.geo('Mesh'); return { Curve: g.mesh ? { curve: meshToCurve(g.mesh, on(g.mesh, 'edge', x.f('Selection'))) } : EMPTY }; },
  },
  fill_curve: {
    label: 'Fill Curve', cat: 'Curve', options: [{ key: 'mode', label: 'Mode', choices: ['Triangles', 'N-gons'], def: 'Triangles' }],
    inputs: [S('Curve', 'geometry')], outputs: [S('Mesh', 'geometry')],
    exec: (x) => { const g = realize(x.geo('Curve')); return { Mesh: g.curve ? { mesh: fillCurve(g.curve, x.opt('mode') === 'N-gons' ? 'ngons' : 'triangles') } : EMPTY }; },
  },
  set_curve_radius: {
    label: 'Set Curve Radius', cat: 'Curve', inputs: [S('Curve', 'geometry'), SEL, S('Radius', 'float', 1, { min: 0 })], outputs: [S('Curve', 'geometry')],
    exec: (x) => { const g = x.geo('Curve'); return { Curve: g.curve ? withComp(g, storeAttr(g.curve, 'radius', 'point', 'float', x.f('Radius'), x.f('Selection')) as GCurve, 'curve') : g }; },
  },

  // ------------------------------------------------ math / utilities
  math: {
    label: 'Math', cat: 'Math', options: [{ key: 'operation', label: 'Operation', choices: Object.keys(MATH_OPS), def: 'Add' }],
    inputs: [S('A', 'float', 0.5), S('B', 'float', 0.5), S('C', 'float', 0)], outputs: [S('Value', 'float')],
    exec: (x) => { const fn = MATH_OPS[x.opt('operation')] ?? MATH_OPS.Add!; return { Value: map1('float', [x.f('A'), x.f('B'), x.f('C')], fn) }; },
  },
  vector_math: {
    label: 'Vector Math', cat: 'Vector', options: [{ key: 'operation', label: 'Operation', choices: Object.keys(VMATH_OPS), def: 'Add' }],
    inputs: [S('A', 'vector', [0, 0, 0]), S('B', 'vector', [0, 0, 0]), S('C', 'vector', [0, 0, 0]), S('Scale', 'float', 1)], outputs: [S('Vector', 'vector'), S('Value', 'float')],
    exec: (x) => {
      const opn = x.opt('operation');
      const fn = VMATH_OPS[opn] ?? VMATH_OPS.Add!;
      const ins = [x.f('A'), x.f('B'), x.f('C'), x.f('Scale')];
      const call = (v: V3[], s: number[]) => fn(v[0]!, v[1]!, v[2]!, s[0]!);
      if (VMATH_SCALAR.has(opn)) { const val = vecField(ins, call, 'float'); return { Value: val, Vector: conv(val, 'vector') }; }
      const vec = vecField(ins, call, 'vector');
      return { Vector: vec, Value: conv(vec, 'float') };
    },
  },
  compare: {
    label: 'Compare', cat: 'Utilities', options: [
      { key: 'data_type', label: 'Type', choices: ['Float', 'Integer', 'Vector'], def: 'Float' },
      { key: 'operation', label: 'Operation', choices: ['Less Than', 'Less Than or Equal', 'Greater Than', 'Greater Than or Equal', 'Equal', 'Not Equal'], def: 'Greater Than' },
      { key: 'mode', label: 'Vector mode', choices: ['Element-Wise', 'Length', 'Average', 'Dot Product'], def: 'Element-Wise' },
    ],
    inputs: (n) => { const t = dtSock(String(n.values.data_type ?? 'Float')); return [S('A', t, 0), S('B', t, 0), S('Epsilon', 'float', 0.001, { min: 0 })]; },
    outputs: [S('Result', 'bool')],
    exec: (x) => {
      const op = x.opt('operation');
      const cmp = (a: number, b: number, e: number) => {
        switch (op) {
          case 'Less Than': return a < b;
          case 'Less Than or Equal': return a <= b;
          case 'Greater Than': return a > b;
          case 'Greater Than or Equal': return a >= b;
          case 'Equal': return Math.abs(a - b) <= e;
          default: return Math.abs(a - b) > e;
        }
      };
      const A = x.f('A'), B = x.f('B'), E = x.f('Epsilon');
      if (x.opt('data_type') !== 'Vector') return { Result: map1('bool', [A, B, E], (a, b, e) => (cmp(a, b, e) ? 1 : 0)) };
      const mode = x.opt('mode');
      return {
        Result: vecField([A, B, E], (v, s) => {
          const a = v[0]!, b = v[1]!, e = s[0]!;
          if (mode === 'Length') return cmp(vlen(a), vlen(b), e) ? 1 : 0;
          if (mode === 'Average') return cmp((a[0] + a[1] + a[2]) / 3, (b[0] + b[1] + b[2]) / 3, e) ? 1 : 0;
          if (mode === 'Dot Product') return cmp(vdot(a, b), 0, e) ? 1 : 0;
          return cmp(a[0], b[0], e) && cmp(a[1], b[1], e) && cmp(a[2], b[2], e) ? 1 : 0;
        }, 'bool'),
      };
    },
  },
  boolean_math: {
    label: 'Boolean Math', cat: 'Utilities', options: [{ key: 'operation', label: 'Operation', choices: ['And', 'Or', 'Not', 'Not And', 'Not Or', 'Equal', 'Not Equal', 'Imply', 'Subtract'], def: 'And' }],
    inputs: [S('A', 'bool', false), S('B', 'bool', false)], outputs: [S('Boolean', 'bool')],
    exec: (x) => {
      const op = x.opt('operation');
      const fn = (a: number, b: number): boolean => {
        const p = !!a, q = !!b;
        switch (op) {
          case 'Or': return p || q;
          case 'Not': return !p;
          case 'Not And': return !(p && q);
          case 'Not Or': return !(p || q);
          case 'Equal': return p === q;
          case 'Not Equal': return p !== q;
          case 'Imply': return !p || q;
          case 'Subtract': return p && !q;
          default: return p && q;
        }
      };
      return { Boolean: map1('bool', [x.f('A'), x.f('B')], (a, b) => (fn(a, b) ? 1 : 0)) };
    },
  },
  map_range: {
    label: 'Map Range', cat: 'Utilities', options: [{ key: 'interpolation_type', label: 'Interpolation', choices: ['Linear', 'Stepped Linear', 'Smooth Step', 'Smoother Step'], def: 'Linear' }, { key: 'clamp', label: 'Clamp', choices: ['On', 'Off'], def: 'On' }],
    inputs: [S('Value', 'float', 1), S('From Min', 'float', 0), S('From Max', 'float', 1), S('To Min', 'float', 0), S('To Max', 'float', 1), S('Steps', 'float', 4)], outputs: [S('Result', 'float')],
    exec: (x) => {
      const mode = x.opt('interpolation_type'), clamp = x.opt('clamp') !== 'Off';
      return {
        Result: map1('float', ['Value', 'From Min', 'From Max', 'To Min', 'To Max', 'Steps'].map((k) => x.f(k)), (v, a, b, c, d, st) => {
          let t = b !== a ? (v - a) / (b - a) : 0;
          if (mode === 'Stepped Linear') t = st > 0 ? Math.floor(t * (st + 1)) / st : t;
          if (mode === 'Smooth Step') { t = Math.max(0, Math.min(1, t)); t = t * t * (3 - 2 * t); }
          if (mode === 'Smoother Step') { t = Math.max(0, Math.min(1, t)); t = t * t * t * (t * (t * 6 - 15) + 10); }
          let r = c + t * (d - c);
          if (clamp) r = Math.min(Math.max(r, Math.min(c, d)), Math.max(c, d));
          return r;
        }),
      };
    },
  },
  clamp: {
    label: 'Clamp', cat: 'Utilities', options: [{ key: 'clamp_type', label: 'Type', choices: ['Min Max', 'Range'], def: 'Min Max' }],
    inputs: [S('Value', 'float', 1), S('Min', 'float', 0), S('Max', 'float', 1)], outputs: [S('Result', 'float')],
    exec: (x) => { const range = x.opt('clamp_type') === 'Range'; return { Result: map1('float', [x.f('Value'), x.f('Min'), x.f('Max')], (v, a, b) => (range ? Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b)) : Math.min(Math.max(v, a), b))) }; },
  },
  mix: {
    label: 'Mix', cat: 'Utilities', options: [{ key: 'data_type', label: 'Type', choices: ['Float', 'Vector'], def: 'Float' }, { key: 'clamp_factor', label: 'Clamp factor', choices: ['On', 'Off'], def: 'On' }],
    inputs: (n) => { const t: GSock = String(n.values.data_type ?? 'Float') === 'Vector' ? 'vector' : 'float'; return [S('Factor', 'float', 0.5), S('A', t, 0), S('B', t, 0)]; },
    outputs: (n) => [S('Result', String(n.values.data_type ?? 'Float') === 'Vector' ? 'vector' : 'float')],
    exec: (x) => {
      const t: FT = x.opt('data_type') === 'Vector' ? 'vector' : 'float';
      const dim = dimT(t), clampF = x.opt('clamp_factor') !== 'Off';
      return {
        Result: lift(t, [x.f('Factor'), x.f('A'), x.f('B')], (a, n) => {
          const o = new Float32Array(n * dim);
          for (let i = 0; i < n; i++) { let f = a[0]![i]!; if (clampF) f = Math.max(0, Math.min(1, f)); for (let k = 0; k < dim; k++) o[i * dim + k] = a[1]![i * dim + k]! + (a[2]![i * dim + k]! - a[1]![i * dim + k]!) * f; }
          return o;
        }),
      };
    },
  },
  random_value: {
    label: 'Random Value', cat: 'Utilities', options: [DT_OPT()],
    inputs: (n) => {
      const dt = String(n.values.data_type ?? 'Float');
      const base = dt === 'Boolean' ? [S('Probability', 'float', 0.5, { min: 0, max: 1 })]
        : dt === 'Vector' ? [S('Min', 'vector', [0, 0, 0]), S('Max', 'vector', [1, 1, 1])]
          : dt === 'Integer' ? [S('Min', 'int', 0), S('Max', 'int', 100)] : [S('Min', 'float', 0), S('Max', 'float', 1)];
      return [...base, S('ID', 'int', undefined, { implicit: 'id' }), S('Seed', 'int', 0)];
    },
    outputs: (n) => [S('Value', dtSock(String(n.values.data_type ?? 'Float')))],
    exec: (x) => {
      const dt = x.opt('data_type');
      const id = x.f('ID'), seed = x.f('Seed');
      if (dt === 'Boolean') return { Value: map1('bool', [x.f('Probability'), id, seed], (p, i, s) => (hashFloat(i, s) < p ? 1 : 0)) };
      if (dt === 'Integer') return { Value: map1('int', [x.f('Min'), x.f('Max'), id, seed], (a, b, i, s) => Math.floor(a + hashFloat(i, s) * (b - a + 1))) };
      if (dt === 'Float') return { Value: map1('float', [x.f('Min'), x.f('Max'), id, seed], (a, b, i, s) => a + hashFloat(i, s) * (b - a)) };
      return {
        Value: lift('vector', [x.f('Min'), x.f('Max'), id, seed], (a, n) => {
          const o = new Float32Array(n * 3);
          for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) o[i * 3 + k] = a[0]![i * 3 + k]! + hashFloat(a[2]![i]!, a[3]![i]!, k + 1) * (a[1]![i * 3 + k]! - a[0]![i * 3 + k]!);
          return o;
        }),
      };
    },
  },
  noise_texture: {
    label: 'Noise Texture', cat: 'Texture',
    inputs: [S('Vector', 'vector', undefined, { implicit: 'position' }), S('Scale', 'float', 5), S('Detail', 'float', 2, { min: 0, max: 15 }), S('Roughness', 'float', 0.5, { min: 0, max: 1 }), S('Lacunarity', 'float', 2), S('Distortion', 'float', 0)],
    outputs: [S('Fac', 'float'), S('Color', 'vector')],
    exec: (x) => {
      const ins = [x.f('Vector'), x.f('Scale'), x.f('Detail'), x.f('Roughness'), x.f('Lacunarity'), x.f('Distortion')];
      const sample = (a: Float32Array[], i: number, off: number) => {
        const s = a[1]![i]!, dist = a[5]![i]!;
        let px = a[0]![i * 3]! * s + off, py = a[0]![i * 3 + 1]! * s + off * 1.7, pz = a[0]![i * 3 + 2]! * s - off;
        if (dist) { const dx = noiseFac(px + 13.1, py, pz, 0, 0.5, 2) - 0.5, dy = noiseFac(px, py + 7.7, pz, 0, 0.5, 2) - 0.5, dz = noiseFac(px, py, pz + 3.3, 0, 0.5, 2) - 0.5; px += dx * dist; py += dy * dist; pz += dz * dist; }
        return noiseFac(px, py, pz, a[2]![i]!, a[3]![i]!, a[4]![i]!);
      };
      return {
        Fac: lift('float', ins, (a, n) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = sample(a, i, 0); return o; }),
        Color: lift('vector', ins, (a, n) => { const o = new Float32Array(n * 3); for (let i = 0; i < n; i++) { o[i * 3] = sample(a, i, 0); o[i * 3 + 1] = sample(a, i, 31.4); o[i * 3 + 2] = sample(a, i, 57.9); } return o; }),
      };
    },
  },
  combine_xyz: {
    label: 'Combine XYZ', cat: 'Vector', inputs: [S('X', 'float', 0), S('Y', 'float', 0), S('Z', 'float', 0)], outputs: [S('Vector', 'vector')],
    exec: (x) => ({ Vector: lift('vector', [x.f('X'), x.f('Y'), x.f('Z')], (a, n) => { const o = new Float32Array(n * 3); for (let i = 0; i < n; i++) { o[i * 3] = a[0]![i]!; o[i * 3 + 1] = a[1]![i]!; o[i * 3 + 2] = a[2]![i]!; } return o; }) }),
  },
  separate_xyz: {
    label: 'Separate XYZ', cat: 'Vector', inputs: [S('Vector', 'vector', [0, 0, 0])], outputs: [S('X', 'float'), S('Y', 'float'), S('Z', 'float')],
    exec: (x) => {
      const v = x.f('Vector');
      const comp = (k: number) => lift('float', [v], (a, n) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = a[0]![i * 3 + k]!; return o; });
      return { X: comp(0), Y: comp(1), Z: comp(2) };
    },
  },
  float_curve: {
    label: 'Float Curve', cat: 'Utilities', body: 'curve', inputs: [S('Factor', 'float', 1, { min: 0, max: 1 }), S('Value', 'float', 1)], outputs: [S('Value', 'float')],
    exec: (x) => {
      const pts = Array.isArray(x.node.values.points) && Array.isArray(x.node.values.points[0]) ? (x.node.values.points as Array<[number, number]>) : [[0, 0], [1, 1]] as Array<[number, number]>;
      return { Value: map1('float', [x.f('Factor'), x.f('Value')], (f, v) => v + (floatCurve(pts, v) - v) * f) };
    },
  },
  align_euler_to_vector: {
    label: 'Align Euler to Vector', cat: 'Utilities', options: [{ key: 'axis', label: 'Axis', choices: ['X', 'Y', 'Z'], def: 'X' }],
    inputs: [S('Rotation', 'vector', [0, 0, 0]), S('Factor', 'float', 1, { min: 0, max: 1 }), S('Vector', 'vector', [0, 0, 1])], outputs: [S('Rotation', 'vector')],
    exec: (x) => {
      const axis = x.opt('axis');
      return { Rotation: vecField([x.f('Rotation'), x.f('Vector'), x.f('Factor')], (v, s) => alignEuler(v[0]!, s[0]!, v[1]!, axis), 'vector') };
    },
  },
  // ------------------------------------------------ added nodes: mesh
  dual_mesh: {
    label: 'Dual Mesh', cat: 'Mesh', inputs: [S('Mesh', 'geometry'), S('Keep Boundaries', 'bool', false)], outputs: [S('Dual Mesh', 'geometry')],
    exec: (x) => { const g = x.geo('Mesh'); return { 'Dual Mesh': g.mesh ? { mesh: dualMesh(g.mesh, x.bool('Keep Boundaries')) } : EMPTY }; },
  },
  triangulate: {
    label: 'Triangulate', cat: 'Mesh', inputs: [S('Mesh', 'geometry'), SEL], outputs: [S('Mesh', 'geometry')],
    exec: (x) => { const g = x.geo('Mesh'); return { Mesh: g.mesh ? withComp(g, triangulateMesh(g.mesh, on(g.mesh, 'face', x.f('Selection'))), 'mesh') : g }; },
  },
  face_area: {
    label: 'Face Area', cat: 'Input', inputs: [], outputs: [S('Area', 'float')],
    exec: () => ({ Area: { t: 'float', ev: (c) => (c.comp?.kind === 'mesh' ? adapt(c.comp, faceAreas(c.comp), 1, 'face', c.domain) : new Float32Array(c.n)) } as Field }),
  },
  material_index: { label: 'Material Index', cat: 'Input', inputs: [], outputs: [S('Material Index', 'int')], exec: () => ({ 'Material Index': namedF('material_index', 'int') }) },
  set_material: {
    label: 'Set Material', cat: 'Mesh', inputs: [G(), SEL, S('Material', 'string', '')], outputs: [G()],
    exec: (x) => {
      const ref = x.str('Material');
      if (!ref) throw new Error('Choose a material');
      const slot = x.env.materialSlot ? x.env.materialSlot(ref) : -1;
      if (slot < 0) throw new Error(`"${ref}" is not one of this object's material slots (add it on the Material tab)`);
      const v = constF('int', slot), sel = x.f('Selection');
      return { Geometry: mapComps(x.geo('Geometry'), (c) => (c.kind === 'mesh' ? storeAttr(c, 'material_index', 'face', 'int', v, sel) : c)) };
    },
  },
  // ------------------------------------------------ added nodes: curves
  curve_fillet: {
    label: 'Fillet Curve', cat: 'Curve', inputs: [S('Curve', 'geometry'), S('Count', 'int', 1, { min: 0 }), S('Radius', 'float', 0.25, { min: 0 }), S('Limit Radius', 'bool', true)], outputs: [S('Curve', 'geometry')],
    exec: (x) => {
      const g = x.geo('Curve');
      if (!g.curve) return { Curve: g };
      return { Curve: withComp(g, filletCurve(g.curve, on(g.curve, 'point', x.f('Count')), on(g.curve, 'point', x.f('Radius')), x.bool('Limit Radius')), 'curve') };
    },
  },
  curve_trim: {
    label: 'Trim Curve', cat: 'Curve', options: [{ key: 'mode', label: 'Mode', choices: ['Factor', 'Length'], def: 'Factor' }],
    inputs: (n) => (String(n.values.mode ?? 'Factor') === 'Length' ? [S('Curve', 'geometry'), S('Start', 'float', 0, { min: 0 }), S('End', 'float', 1, { min: 0 })] : [S('Curve', 'geometry'), S('Start', 'float', 0, { min: 0, max: 1 }), S('End', 'float', 1, { min: 0, max: 1 })]),
    outputs: [S('Curve', 'geometry')],
    exec: (x) => {
      const g = x.geo('Curve');
      if (!g.curve) return { Curve: g };
      return { Curve: withComp(g, trimCurve(g.curve, x.opt('mode') === 'Length', on(g.curve, 'spline', x.f('Start')), on(g.curve, 'spline', x.f('End'))), 'curve') };
    },
  },
  reverse_curve: {
    label: 'Reverse Curve', cat: 'Curve', inputs: [S('Curve', 'geometry'), SEL], outputs: [S('Curve', 'geometry')],
    exec: (x) => { const g = x.geo('Curve'); return { Curve: g.curve ? withComp(g, reverseCurve(g.curve, on(g.curve, 'spline', x.f('Selection'))), 'curve') : g }; },
  },
  set_spline_cyclic: {
    label: 'Set Spline Cyclic', cat: 'Curve', inputs: [S('Geometry', 'geometry'), SEL, S('Cyclic', 'bool', false)], outputs: [S('Geometry', 'geometry')],
    exec: (x) => {
      const g = x.geo('Geometry');
      if (!g.curve) return { Geometry: g };
      const sel = on(g.curve, 'spline', x.f('Selection')), cy = on(g.curve, 'spline', x.f('Cyclic'));
      const cyclic = g.curve.cyclic.slice();
      for (let i = 0; i < cyclic.length; i++) if (sel[i]) cyclic[i] = cy[i] ? 1 : 0;
      return { Geometry: withComp(g, { ...g.curve, cyclic }, 'curve') };
    },
  },
  curve_length: {
    label: 'Curve Length', cat: 'Curve', inputs: [S('Curve', 'geometry')], outputs: [S('Length', 'float')],
    exec: (x) => { const g = x.geo('Curve'); return { Length: constF('float', g.curve ? Array.from(curveLengths(g.curve).total).reduce((a, b) => a + b, 0) : 0) }; },
  },
  curve_to_points: {
    label: 'Curve to Points', cat: 'Curve', options: [{ key: 'mode', label: 'Mode', choices: ['Count', 'Length', 'Evaluated'], def: 'Count' }],
    inputs: (n) => { const m = String(n.values.mode ?? 'Count'); return [S('Curve', 'geometry'), ...(m === 'Count' ? [S('Count', 'int', 10, { min: 1 })] : m === 'Length' ? [S('Length', 'float', 0.1, { min: 0.001 })] : [])]; },
    outputs: [S('Points', 'geometry'), S('Tangent', 'vector'), S('Normal', 'vector'), S('Rotation', 'vector')],
    exec: (x) => {
      const tn = anonName(x.uid, 'Tangent'), nn = anonName(x.uid, 'Normal'), rn = anonName(x.uid, 'Rotation');
      const outs = { Tangent: namedF(tn, 'vector'), Normal: namedF(nn, 'vector'), Rotation: namedF(rn, 'vector') };
      const g = realize(x.geo('Curve'));
      if (!g.curve) return { Points: EMPTY, ...outs };
      const mode = x.opt('mode') === 'Length' ? 'length' : x.opt('mode') === 'Evaluated' ? 'evaluated' : 'count';
      const r = curveToPoints(g.curve, mode, mode === 'count' ? on(g.curve, 'spline', x.f('Count')) : new Float32Array(0), mode === 'length' ? x.num('Length') : 0);
      const attrs = new Map(r.points.attrs);
      attrs.set(tn, { domain: 'point', type: 'vector', data: r.tangent });
      attrs.set(nn, { domain: 'point', type: 'vector', data: r.normal });
      attrs.set(rn, { domain: 'point', type: 'vector', data: r.rotation });
      return { Points: { points: { ...r.points, attrs } }, ...outs };
    },
  },
  // ------------------------------------------------ added nodes: curve primitives
  curve_arc: {
    label: 'Arc', cat: 'Curve Primitives', inputs: [S('Resolution', 'int', 16, { min: 2 }), S('Radius', 'float', 1, { min: 0 }), S('Start Angle', 'float', 0), S('Sweep Angle', 'float', 4.712389)], outputs: [S('Curve', 'geometry')],
    exec: (x) => {
      const n = Math.max(2, Math.round(x.num('Resolution'))), r = x.num('Radius'), a0 = x.num('Start Angle'), sw = x.num('Sweep Angle');
      const pts: number[] = [];
      for (let i = 0; i < n; i++) { const a = a0 + (sw * i) / (n - 1); pts.push(Math.cos(a) * r, Math.sin(a) * r, 0); }
      return { Curve: { curve: makeCurve([{ pts, cyclic: false }]) } };
    },
  },
  curve_quadrilateral: {
    label: 'Quadrilateral', cat: 'Curve Primitives', inputs: [S('Width', 'float', 2, { min: 0 }), S('Height', 'float', 2, { min: 0 })], outputs: [S('Curve', 'geometry')],
    exec: (x) => { const w = x.num('Width') / 2, h = x.num('Height') / 2; return { Curve: { curve: makeCurve([{ pts: [w, h, 0, -w, h, 0, -w, -h, 0, w, -h, 0], cyclic: true }]) } }; },
  },
  curve_star: {
    label: 'Star', cat: 'Curve Primitives', inputs: [S('Points', 'int', 8, { min: 3 }), S('Inner Radius', 'float', 1, { min: 0 }), S('Outer Radius', 'float', 2, { min: 0 }), S('Twist', 'float', 0)], outputs: [S('Curve', 'geometry')],
    exec: (x) => {
      const n = Math.max(3, Math.round(x.num('Points'))), ri = x.num('Inner Radius'), ro = x.num('Outer Radius'), tw = x.num('Twist');
      const pts: number[] = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, b = ((i + 0.5) / n) * Math.PI * 2 + tw;
        pts.push(Math.cos(a) * ro, Math.sin(a) * ro, 0, Math.cos(b) * ri, Math.sin(b) * ri, 0);
      }
      return { Curve: { curve: makeCurve([{ pts, cyclic: true }]) } };
    },
  },
  // ------------------------------------------------ added nodes: instances
  rotate_instances: {
    label: 'Rotate Instances', cat: 'Instances',
    inputs: [S('Instances', 'geometry'), SEL, S('Rotation', 'vector', [0, 0, 0]), S('Pivot Point', 'vector', [0, 0, 0]), S('Local Space', 'bool', true)], outputs: [S('Instances', 'geometry')],
    exec: (x) => instanceXform(x, 'Rotation', (v) => new Quaternion().setFromEuler(new Euler(v[0], v[1], v[2], 'XYZ')), new Vector3(1, 1, 1)),
  },
  scale_instances: {
    label: 'Scale Instances', cat: 'Instances',
    inputs: [S('Instances', 'geometry'), SEL, S('Scale', 'vector', [1, 1, 1]), S('Center', 'vector', [0, 0, 0]), S('Local Space', 'bool', true)], outputs: [S('Instances', 'geometry')],
    exec: (x) => instanceXform(x, 'Scale', () => new Quaternion(), null),
  },
  // ------------------------------------------------ added nodes: sampling
  sample_index: {
    label: 'Sample Index', cat: 'Geometry', options: [DT_OPT(), { key: 'domain', label: 'Domain', choices: ['Point', 'Edge', 'Face', 'Face Corner', 'Spline', 'Instance'], def: 'Point' }, { key: 'clamp', label: 'Clamp', choices: ['Off', 'On'], def: 'Off' }],
    inputs: (n) => [G(), S('Value', dtSock(String(n.values.data_type ?? 'Float'))), S('Index', 'int', 0)], outputs: (n) => [S('Value', dtSock(String(n.values.data_type ?? 'Float')))],
    exec: (x) => {
      const t = ftOf(dtSock(x.opt('data_type'))), dim = dimT(t);
      const g = x.geo('Geometry'), d = domainOf(x.opt('domain')), clamp = x.opt('clamp') === 'On';
      const c = sampleComp(g, d);
      const data = c ? on(c, d, conv(x.f('Value'), t)) : new Float32Array(0);
      const n = data.length / dim;
      return {
        Value: lift(t, [x.f('Index')], (a, cnt) => {
          const o = new Float32Array(cnt * dim);
          for (let i = 0; i < cnt; i++) {
            let k = Math.round(a[0]![i]!);
            if (clamp) k = Math.max(0, Math.min(n - 1, k));
            if (k >= 0 && k < n) for (let q = 0; q < dim; q++) o[i * dim + q] = data[k * dim + q]!;
          }
          return o;
        }),
      };
    },
  },
  sample_nearest: {
    label: 'Sample Nearest', cat: 'Geometry', options: [{ key: 'domain', label: 'Domain', choices: ['Point', 'Edge', 'Face', 'Face Corner'], def: 'Point' }],
    inputs: [G(), S('Sample Position', 'vector', undefined, { implicit: 'position' })], outputs: [S('Index', 'int')],
    exec: (x) => {
      const g = x.geo('Geometry'), d = domainOf(x.opt('domain'));
      const pos = x.f('Sample Position');
      return {
        Index: lift('int', [pos], (a, n) => {
          const o = new Float32Array(n);
          if (g.mesh) o.set(nearestIndex(g.mesh, d as 'point' | 'edge' | 'face' | 'corner', a[0]!.subarray(0, n * 3)));
          else if (g.points || g.curve) {
            const p = (g.points ?? g.curve)!.pos;
            for (let i = 0; i < n; i++) { let bd = Infinity; for (let k = 0; k < p.length / 3; k++) { const dd = (p[k * 3]! - a[0]![i * 3]!) ** 2 + (p[k * 3 + 1]! - a[0]![i * 3 + 1]!) ** 2 + (p[k * 3 + 2]! - a[0]![i * 3 + 2]!) ** 2; if (dd < bd) { bd = dd; o[i] = k; } } }
          }
          return o;
        }),
      };
    },
  },
  raycast: {
    label: 'Raycast', cat: 'Geometry', inputs: [S('Target Geometry', 'geometry'), S('Source Position', 'vector', undefined, { implicit: 'position' }), S('Ray Direction', 'vector', [0, 0, -1]), S('Ray Length', 'float', 100, { min: 0 })],
    outputs: [S('Is Hit', 'bool'), S('Hit Position', 'vector'), S('Hit Normal', 'vector'), S('Hit Distance', 'float')],
    exec: (x) => {
      const g = realize(x.geo('Target Geometry'));
      // one shared evaluation: [hit, pos(3), normal(3), dist] per element
      const ins = [x.f('Source Position'), x.f('Ray Direction'), x.f('Ray Length')];
      const base: Field = {
        t: 'float',
        ev: (c) => {
          const a = ins.map((f) => evalF(f, c)), n = c.n;
          const o = new Float32Array(n * 8);
          if (!g.mesh) return o;
          const hits = raycastMesh(g.mesh, a[0]!.subarray(0, n * 3), a[1]!.subarray(0, n * 3), a[2]!.subarray(0, n));
          hits.forEach((h, i) => { o[i * 8] = h.hit ? 1 : 0; o.set(h.pos, i * 8 + 1); o.set(h.normal, i * 8 + 4); o[i * 8 + 7] = h.dist; });
          return o;
        },
      };
      const pick = (t: FT, off: number): Field => ({ t, ev: (c) => { const all = evalF(base, c); const dim = dimT(t); const o = new Float32Array(c.n * dim); for (let i = 0; i < c.n; i++) for (let k = 0; k < dim; k++) o[i * dim + k] = all[i * 8 + off + k]!; return o; } });
      return { 'Is Hit': pick('bool', 0), 'Hit Position': pick('vector', 1), 'Hit Normal': pick('vector', 4), 'Hit Distance': pick('float', 7) };
    },
  },
  // ------------------------------------------------ added nodes: textures / vector
  voronoi_texture: {
    label: 'Voronoi Texture', cat: 'Texture', options: [{ key: 'feature', label: 'Feature', choices: ['F1', 'F2', 'Distance to Edge'], def: 'F1' }],
    inputs: [S('Vector', 'vector', undefined, { implicit: 'position' }), S('Scale', 'float', 5), S('Randomness', 'float', 1, { min: 0, max: 1 })], outputs: [S('Distance', 'float'), S('Color', 'vector'), S('Position', 'vector')],
    exec: (x) => {
      const feat = x.opt('feature');
      const ins = [x.f('Vector'), x.f('Scale'), x.f('Randomness')];
      const cell = (a: Float32Array[], i: number) => voronoi(a[0]![i * 3]!, a[0]![i * 3 + 1]!, a[0]![i * 3 + 2]!, a[1]![i]!, a[2]![i]!);
      const hv = (c: number[]) => hashFloat(c[0]!, c[1]!, c[2]!);
      return {
        Distance: lift('float', ins, (a, n) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) { const r = cell(a, i); o[i] = feat === 'F2' ? r.d2 : feat === 'Distance to Edge' ? (r.d2 - r.d1) / 2 : r.d1; } return o; }),
        Color: lift('vector', ins, (a, n) => { const o = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const r = cell(a, i); const c = feat === 'F2' ? r.c2 : r.c1; o[i * 3] = hv([c[0]!, c[1]!, c[2]!]); o[i * 3 + 1] = hashFloat(c[0]! + 5, c[1]!, c[2]!); o[i * 3 + 2] = hashFloat(c[0]!, c[1]! + 9, c[2]!); } return o; }),
        Position: lift('vector', ins, (a, n) => { const o = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const r = cell(a, i); const p = feat === 'F2' ? r.p2 : r.p1; o[i * 3] = p[0]!; o[i * 3 + 1] = p[1]!; o[i * 3 + 2] = p[2]!; } return o; }),
      };
    },
  },
  gradient_texture: {
    label: 'Gradient Texture', cat: 'Texture', options: [{ key: 'type', label: 'Type', choices: ['Linear', 'Quadratic', 'Easing', 'Diagonal', 'Spherical', 'Quadratic Sphere', 'Radial'], def: 'Linear' }],
    inputs: [S('Vector', 'vector', undefined, { implicit: 'position' })], outputs: [S('Color', 'vector'), S('Fac', 'float')],
    exec: (x) => {
      const ty = x.opt('type');
      const fac = lift('float', [x.f('Vector')], (a, n) => {
        const o = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const px = a[0]![i * 3]!, py = a[0]![i * 3 + 1]!, pz = a[0]![i * 3 + 2]!;
          let r = 0;
          if (ty === 'Linear') r = px;
          else if (ty === 'Quadratic') r = Math.max(px, 0) ** 2;
          else if (ty === 'Easing') { const t = Math.max(0, Math.min(1, px)); r = t * t * (3 - 2 * t); }
          else if (ty === 'Diagonal') r = (px + py) / 2;
          else if (ty === 'Radial') r = Math.atan2(py, px) / (Math.PI * 2) + 0.5;
          else { const q = Math.max(1 - Math.hypot(px, py, pz), 0); r = ty === 'Quadratic Sphere' ? q * q : q; }
          o[i] = Math.max(0, Math.min(1, r));
        }
        return o;
      });
      return { Fac: fac, Color: conv(fac, 'vector') };
    },
  },
  vector_rotate: {
    label: 'Vector Rotate', cat: 'Vector', options: [{ key: 'mode', label: 'Mode', choices: ['Axis Angle', 'X Axis', 'Y Axis', 'Z Axis', 'Euler'], def: 'Axis Angle' }],
    inputs: (n) => { const m = String(n.values.mode ?? 'Axis Angle'); return [S('Vector', 'vector', [0, 0, 0]), S('Center', 'vector', [0, 0, 0]), ...(m === 'Axis Angle' ? [S('Axis', 'vector', [0, 0, 1])] : []), ...(m === 'Euler' ? [S('Rotation', 'vector', [0, 0, 0])] : [S('Angle', 'float', 0)])]; },
    outputs: [S('Vector', 'vector')],
    exec: (x) => {
      const mode = x.opt('mode');
      const ins = [x.f('Vector'), x.f('Center'), mode === 'Euler' ? x.f('Rotation') : x.f('Angle'), mode === 'Axis Angle' ? x.f('Axis') : constF('vector', [0, 0, 1])];
      return {
        Vector: lift('vector', ins, (a, n) => {
          const o = new Float32Array(n * 3);
          const q = new Quaternion(), v = new Vector3(), ax = new Vector3();
          for (let i = 0; i < n; i++) {
            if (mode === 'Euler') q.setFromEuler(new Euler(a[2]![i * 3]!, a[2]![i * 3 + 1]!, a[2]![i * 3 + 2]!, 'XYZ'));
            else {
              if (mode === 'Axis Angle') ax.set(a[3]![i * 3]!, a[3]![i * 3 + 1]!, a[3]![i * 3 + 2]!); else ax.set(mode === 'X Axis' ? 1 : 0, mode === 'Y Axis' ? 1 : 0, mode === 'Z Axis' ? 1 : 0);
              if (ax.lengthSq() < 1e-12) q.identity(); else q.setFromAxisAngle(ax.normalize(), a[2]![i]!);
            }
            v.set(a[0]![i * 3]! - a[1]![i * 3]!, a[0]![i * 3 + 1]! - a[1]![i * 3 + 1]!, a[0]![i * 3 + 2]! - a[1]![i * 3 + 2]!).applyQuaternion(q);
            o[i * 3] = v.x + a[1]![i * 3]!; o[i * 3 + 1] = v.y + a[1]![i * 3 + 1]!; o[i * 3 + 2] = v.z + a[1]![i * 3 + 2]!;
          }
          return o;
        }),
      };
    },
  },
  float_to_int: {
    label: 'Float to Integer', cat: 'Math', options: [{ key: 'mode', label: 'Mode', choices: ['Round', 'Floor', 'Ceiling', 'Truncate'], def: 'Round' }],
    inputs: [S('Float', 'float', 0)], outputs: [S('Integer', 'int')],
    exec: (x) => { const m = x.opt('mode'); const fn = m === 'Floor' ? Math.floor : m === 'Ceiling' ? Math.ceil : m === 'Truncate' ? Math.trunc : (v: number) => Math.floor(v + 0.5); return { Integer: map1('int', [x.f('Float')], fn) }; },
  },

  // ------------------------------------------------ volume
  mesh_to_volume: {
    label: 'Mesh to Volume', cat: 'Volume',
    inputs: [S('Mesh', 'geometry'), S('Voxel Size', 'float', 0.3, { min: 0.01 }), S('Density', 'float', 1, { min: 0 }), S('Exterior Band', 'float', 0, { min: 0 })],
    outputs: [S('Volume', 'geometry')],
    exec: (x) => {
      const m = realize(x.geo('Mesh')).mesh;
      if (!m) return { Volume: EMPTY };
      const vol = meshToVolume(m, Math.max(0.01, x.num('Voxel Size')), x.num('Density'), Math.max(0, x.num('Exterior Band')));
      return { Volume: vol ? { vol } : EMPTY };
    },
  },
  points_to_volume: {
    label: 'Points to Volume', cat: 'Volume',
    inputs: [S('Points', 'geometry'), S('Voxel Size', 'float', 0.3, { min: 0.01 }), S('Density', 'float', 1, { min: 0 }), S('Radius', 'float', 0.5, { min: 0.001 })],
    outputs: [S('Volume', 'geometry')],
    exec: (x) => {
      const pts = realize(x.geo('Points')).points;
      if (!pts || !pts.pos.length) return { Volume: EMPTY };
      const rAttr = pts.attrs.get('radius');
      const n = pts.pos.length / 3;
      const radii = rAttr ? Float32Array.from(rAttr.data) : new Float32Array(n).fill(Math.max(0.001, x.num('Radius')));
      const vol = pointsToVolume(pts.pos, radii, Math.max(0.01, x.num('Voxel Size')), x.num('Density'));
      return { Volume: vol ? { vol } : EMPTY };
    },
  },
  volume_cube: {
    label: 'Volume Cube', cat: 'Volume',
    inputs: [S('Density', 'float', 1), S('Min', 'vector', [-10, -10, -10]), S('Max', 'vector', [10, 10, 10]), S('Resolution X', 'int', 32, { min: 2 }), S('Resolution Y', 'int', 32, { min: 2 }), S('Resolution Z', 'int', 32, { min: 2 })],
    outputs: [S('Volume', 'geometry')],
    exec: (x) => {
      const n = Math.max(2, Math.round(x.num('Resolution X'))) * Math.max(2, Math.round(x.num('Resolution Y'))) * Math.max(2, Math.round(x.num('Resolution Z')));
      const d = x.num('Density');
      const vol = volumeCube(x.vec('Min'), x.vec('Max'), [x.num('Resolution X'), x.num('Resolution Y'), x.num('Resolution Z')], () => new Float32Array(n).fill(d));
      return { Volume: { vol } };
    },
  },
  volume_to_mesh: {
    label: 'Volume to Mesh', cat: 'Volume', options: [{ key: 'resolution_mode', label: 'Resolution', choices: ['Grid', 'Amount'], def: 'Grid' }],
    inputs: [S('Volume', 'geometry'), S('Threshold', 'float', 0.1, { min: 0 }), S('Smoothing', 'int', 0, { min: 0, max: 10 })],
    outputs: [S('Mesh', 'geometry')],
    exec: (x) => {
      const g = x.geo('Volume');
      if (!g.vol) return { Mesh: EMPTY };
      return { Mesh: { mesh: volumeToMesh(g.vol, x.num('Threshold'), Math.round(x.num('Smoothing'))) } };
    },
  },
  distribute_points_in_volume: {
    label: 'Distribute Points in Volume', cat: 'Volume', options: [{ key: 'mode', label: 'Mode', choices: ['Density Random', 'Density Grid'], def: 'Density Random' }],
    inputs: (n) => [S('Volume', 'geometry'), S('Density', 'float', 1, { min: 0 }), S('Seed', 'int', 0), S('Threshold', 'float', 0.1, { min: 0 }), ...(String(n.values.mode ?? 'Density Random') === 'Density Grid' ? [S('Spacing', 'vector', [1, 1, 1], { min: 0.01 })] : [])],
    outputs: [S('Points', 'geometry')],
    exec: (x) => {
      const g = x.geo('Volume');
      if (!g.vol) return { Points: EMPTY };
      const grid = x.opt('mode') === 'Density Grid';
      const pts = distributeInVolume(g.vol, x.num('Density'), Math.round(x.num('Seed')), x.num('Threshold'), grid ? 'grid' : 'random', grid ? x.vec('Spacing') : [1, 1, 1]);
      return { Points: { points: pts } };
    },
  },
  volume_info: {
    label: 'Volume Info', cat: 'Volume', inputs: [S('Volume', 'geometry')], outputs: [S('Voxel Count', 'int'), S('Mean Density', 'float')],
    exec: (x) => {
      const g = x.geo('Volume');
      if (!g.vol) return { 'Voxel Count': constF('int', 0), 'Mean Density': constF('float', 0) };
      const info = volumeInfo(g.vol);
      return { 'Voxel Count': constF('int', info.active), 'Mean Density': constF('float', info.mean) };
    },
  },
};

// ---------------------------------------------------------------- helpers for the added nodes

/** Component a sampling node reads for a domain. */
function sampleComp(g: Geometry, d: Domain): Comp | undefined {
  if (d === 'instance') return g.inst;
  if (d === 'spline') return g.curve;
  if (d === 'point') return g.mesh ?? g.curve ?? g.points;
  return g.mesh;
}

function instanceXform(x: Exec, key: 'Rotation' | 'Scale', quat: (v: V3) => Quaternion, fixedScale: Vector3 | null): Record<string, Val> {
  const g = x.geo('Instances');
  if (!g.inst) return { Instances: g };
  const c = g.inst;
  const sel = on(c, 'instance', x.f('Selection')), v = on(c, 'instance', x.f(key)), pv = on(c, 'instance', x.f(key === 'Rotation' ? 'Pivot Point' : 'Center'));
  const local = x.bool('Local Space');
  const xf = c.xf.slice();
  const M = new Matrix4(), D = new Matrix4(), T1 = new Matrix4(), T2 = new Matrix4();
  for (let i = 0; i < nInst(c); i++) {
    if (!sel[i]) continue;
    const vec: V3 = [v[i * 3]!, v[i * 3 + 1]!, v[i * 3 + 2]!];
    const p = new Vector3(pv[i * 3]!, pv[i * 3 + 1]!, pv[i * 3 + 2]!);
    D.compose(new Vector3(0, 0, 0), quat(vec), key === 'Scale' ? new Vector3(...vec) : fixedScale!);
    T1.makeTranslation(p.x, p.y, p.z); T2.makeTranslation(-p.x, -p.y, -p.z);
    const delta = T1.clone().multiply(D).multiply(T2);
    M.fromArray(xf, i * 16);
    (local ? M.multiply(delta) : M.premultiply(delta)).toArray(xf, i * 16);
  }
  return { Instances: withComp(g, { ...c, xf }, 'instances') };
}

/** 3D cellular noise: the two nearest feature points. */
function voronoi(px: number, py: number, pz: number, scale: number, rnd: number) {
  const x = px * scale, y = py * scale, z = pz * scale;
  const cx = Math.floor(x), cy = Math.floor(y), cz = Math.floor(z);
  let d1 = Infinity, d2 = Infinity;
  let c1: V3 = [0, 0, 0], c2: V3 = [0, 0, 0], p1: V3 = [0, 0, 0], p2: V3 = [0, 0, 0];
  for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const ix = cx + i, iy = cy + j, iz = cz + k;
    const fx = ix + 0.5 + (hashFloat(ix, iy, iz * 3 + 0) - 0.5) * rnd, fy = iy + 0.5 + (hashFloat(ix, iy, iz * 3 + 1) - 0.5) * rnd, fz = iz + 0.5 + (hashFloat(ix, iy, iz * 3 + 2) - 0.5) * rnd;
    const d = Math.hypot(fx - x, fy - y, fz - z);
    if (d < d1) { d2 = d1; c2 = c1; p2 = p1; d1 = d; c1 = [ix, iy, iz]; p1 = [fx, fy, fz]; } else if (d < d2) { d2 = d; c2 = [ix, iy, iz]; p2 = [fx, fy, fz]; }
  }
  const un = (p: V3): V3 => [p[0] / scale, p[1] / scale, p[2] / scale];
  return { d1: d1 / 1, d2, c1, c2, p1: un(p1), p2: un(p2) };
}

// ---------------------------------------------------------------- sockets of a node

export function nodeDef(n: GeoNode): NodeDef | undefined {
  return GEO_NODES[n.type];
}

function ifaceSock(i: GeoTree['inputs'][number]): SockDef {
  const s: SockDef = { name: i.name, type: i.type };
  const d = i.def;
  if (typeof d === 'number' || typeof d === 'boolean' || typeof d === 'string') s.def = d;
  else if (Array.isArray(d) && d.length === 3 && typeof d[0] === 'number') s.def = d as V3;
  if (i.min !== undefined) s.min = i.min;
  if (i.max !== undefined) s.max = i.max;
  return s;
}

/** Input / output sockets of a node (groups, Group Input / Output and zones depend on trees). */
export function socketsOf(n: GeoNode, tree: GeoTree | undefined, trees: Map<string, GeoTree>): { inputs: SockDef[]; outputs: SockDef[] } {
  if (n.type === 'group_input') return { inputs: [], outputs: (tree?.inputs ?? []).map(ifaceSock) };
  if (n.type === 'group_output') return { inputs: (tree?.outputs ?? []).map(ifaceSock), outputs: [] };
  if (n.type === 'group') {
    const t = trees.get(String(n.values.tree ?? ''));
    return { inputs: (t?.inputs ?? []).map(ifaceSock), outputs: (t?.outputs ?? []).map(ifaceSock) };
  }
  if (n.type === 'repeat_in') {
    const out = tree?.nodes.find((x) => x.id === n.values.pair);
    const its = out ? items(out) : [];
    return { inputs: [S('Iterations', 'int', 1, { min: 0 }), ...its.map((i) => S(i.name, i.type))], outputs: [S('Iteration', 'int'), ...its.map((i) => S(i.name, i.type))] };
  }
  const d = GEO_NODES[n.type];
  if (!d) return { inputs: [], outputs: [] };
  return { inputs: typeof d.inputs === 'function' ? d.inputs(n, trees) : d.inputs, outputs: typeof d.outputs === 'function' ? d.outputs(n, trees) : d.outputs };
}

export const optValue = (n: GeoNode, o: OptDef) => (typeof n.values[o.key] === 'string' ? String(n.values[o.key]) : o.def);

/** Converts a value arriving at a socket of type `t`. */
export function toSocket(v: Val | undefined, t: GSock): Val {
  if (t === 'geometry') return v && typeof v === 'object' && !isField(v) ? v : EMPTY;
  if (t === 'string' || t === 'object') return typeof v === 'string' ? v : '';
  if (isField(v)) return conv(v, ftOf(t));
  return constF(ftOf(t), t === 'vector' ? [0, 0, 0] : 0);
}

/** Field / value for an unlinked input. */
export function unlinkedValue(s: SockDef, raw: GValue | undefined): Val {
  if (s.type === 'geometry') return EMPTY;
  if (s.type === 'string' || s.type === 'object') return typeof raw === 'string' ? raw : typeof s.def === 'string' ? s.def : '';
  const t = ftOf(s.type);
  if (raw === undefined || raw === null) {
    if (s.implicit === 'position') return positionF;
    if (s.implicit === 'normal') return normalF;
    if (s.implicit === 'index') return indexF;
    if (s.implicit === 'id') return idF;
  }
  const v = raw ?? s.def ?? (t === 'vector' ? [0, 0, 0] : 0);
  if (Array.isArray(v)) return constF(t, typeof v[0] === 'number' ? (v as number[]) : [0, 0, 0]);
  if (typeof v === 'boolean' || typeof v === 'number') return conv(constF(typeof v === 'boolean' ? 'bool' : 'float', v), t);
  return constF(t, 0);
}

export { single, num1, vec1, compsOf, adapt, nPts };
