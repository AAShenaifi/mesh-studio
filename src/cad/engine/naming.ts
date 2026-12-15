// Persistent face / edge naming ("topological naming").
//
// SolidWorks and Onshape keep a stable identity for every face and edge, so a fillet or a sketch placed on a face
// stays attached when an earlier dimension changes. OpenCascade gives new shapes on every rebuild, so Mesh Studio
// names faces itself:
//
// - History names, recorded while a feature builds: `<featureId>:side:<sketchEntityId>`, `<featureId>:start`,
//   `<featureId>:end`. Their surface (plane / cylinder / sphere) is recomputed from the current dimensions on
//   every rebuild, so the name follows the face when the model changes.
// - Geometric names for every other face: `@P|…`, `@C|…`, `@S|…` encode the exact surface the face lies on.
//   They are stable while that surface does not move, and much more specific than "the nearest face".
//
// Edges are named by the names of the two faces that meet at them.
//
// A reference resolves by its name first (the face whose surface matches; the closest of several pieces), and
// falls back to the older position search when the name no longer matches anything.
import type * as RT from 'replicad';
import type { Vec3 } from '../types';

export type Surf =
  | { k: 'plane'; o: Vec3; n: Vec3 }
  | { k: 'cyl'; p: Vec3; a: Vec3; r: number }
  | { k: 'sphere'; c: Vec3; r: number };

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Distance tolerance (mm) and direction tolerance (1 - |cos|) for "lies on the same surface". */
const TOL = 1e-4;
const DIR_TOL = 1e-6;

type XYZ = { X(): number; Y(): number; Z(): number };
type Adaptor = {
  Cylinder(): { Radius(): number; Axis(): { Location(): XYZ; Direction(): XYZ } };
  Sphere(): { Radius(): number; Location(): XYZ };
};
const xyz = (p: XYZ): Vec3 => [p.X(), p.Y(), p.Z()];
const tup = (v: { toTuple(): number[] }): Vec3 => v.toTuple() as Vec3;

/** The exact surface a face lies on (planes, cylinders, spheres), or null for other surface types. */
export function surfOf(f: RT.Face): Surf | null {
  try {
    if (f.geomType === 'PLANE') return { k: 'plane', o: tup(f.center), n: unit(tup(f.normalAt())) };
    if (f.geomType === 'CYLINDRE') {
      const c = (f as unknown as { _geomAdaptor(): Adaptor })._geomAdaptor().Cylinder();
      const ax = c.Axis();
      return { k: 'cyl', p: xyz(ax.Location()), a: unit(xyz(ax.Direction())), r: c.Radius() };
    }
    if (f.geomType === 'SPHERE') {
      const s = (f as unknown as { _geomAdaptor(): Adaptor })._geomAdaptor().Sphere();
      return { k: 'sphere', c: xyz(s.Location()), r: s.Radius() };
    }
  } catch { /* not readable */ }
  return null;
}

const parallel = (a: Vec3, b: Vec3) => 1 - Math.abs(dot(unit(a), unit(b))) < DIR_TOL;

/** True when two descriptions are the same infinite surface. Plane normals may point either way. */
export function sameSurf(a: Surf, b: Surf): boolean {
  if (a.k !== b.k) return false;
  if (a.k === 'plane' && b.k === 'plane') return parallel(a.n, b.n) && Math.abs(dot(sub(a.o, b.o), a.n)) < TOL;
  if (a.k === 'cyl' && b.k === 'cyl') {
    if (Math.abs(a.r - b.r) > TOL || !parallel(a.a, b.a)) return false;
    // distance between the two (parallel) axis lines
    return len(cross(sub(b.p, a.p), unit(a.a))) < TOL;
  }
  if (a.k === 'sphere' && b.k === 'sphere') return Math.abs(a.r - b.r) < TOL && len(sub(a.c, b.c)) < TOL;
  return false;
}

// ---------------------------------------------------------------- geometric names

const q = (x: number) => {
  const v = Math.round(x * 1e4) / 1e4;
  return Object.is(v, -0) ? '0' : String(v);
};
const qv = (v: Vec3) => v.map(q).join(',');
/** A plane normal / cylinder axis with a canonical sign (first non-zero component positive). */
const canon = (v: Vec3): Vec3 => {
  const u = unit(v);
  const s = Math.abs(u[0]) > 1e-9 ? Math.sign(u[0]) : Math.abs(u[1]) > 1e-9 ? Math.sign(u[1]) : Math.sign(u[2]) || 1;
  return [u[0] * s, u[1] * s, u[2] * s];
};

/** A name that encodes the surface itself: `@P|n|d`, `@C|axis|footpoint|r`, `@S|centre|r`. */
export function geomName(s: Surf): string {
  if (s.k === 'plane') {
    const n = canon(s.n);
    return `@P|${qv(n)}|${q(dot(n, s.o))}`;
  }
  if (s.k === 'cyl') {
    const a = canon(s.a);
    // the axis point closest to the origin, so the same axis always prints the same
    const foot = sub(s.p, [a[0] * dot(s.p, a), a[1] * dot(s.p, a), a[2] * dot(s.p, a)]);
    return `@C|${qv(a)}|${qv(foot)}|${q(s.r)}`;
  }
  return `@S|${qv(s.c)}|${q(s.r)}`;
}

/** The surface a geometric name stands for (null for history names or a malformed name). */
export function parseGeomName(name: string): Surf | null {
  if (!name.startsWith('@')) return null;
  const p = name.split('|');
  const v = (t: string | undefined): Vec3 | null => {
    const n = (t ?? '').split(',').map(Number);
    return n.length === 3 && n.every(Number.isFinite) ? (n as Vec3) : null;
  };
  if (p[0] === '@P' && p.length === 3) {
    const n = v(p[1]), d = Number(p[2]);
    return n && Number.isFinite(d) ? { k: 'plane', o: [n[0] * d, n[1] * d, n[2] * d], n } : null;
  }
  if (p[0] === '@C' && p.length === 4) {
    const a = v(p[1]), f = v(p[2]), r = Number(p[3]);
    return a && f && Number.isFinite(r) ? { k: 'cyl', p: f, a, r } : null;
  }
  if (p[0] === '@S' && p.length === 3) {
    const c = v(p[1]), r = Number(p[2]);
    return c && Number.isFinite(r) ? { k: 'sphere', c, r } : null;
  }
  return null;
}

// ---------------------------------------------------------------- registry

/** History names recorded during one build, in creation order. */
export class NameRegistry {
  readonly map: Map<string, Surf>;
  constructor(from?: NameRegistry) {
    this.map = new Map(from?.map ?? []);
  }
  /** Records (or, on a rebuild, refreshes) a history name. */
  set(name: string, s: Surf) {
    this.map.delete(name); // keep creation order = latest definition at the end
    this.map.set(name, s);
  }
  /** The surface a name stands for now: a history name from this build, or a geometric name. */
  surf(name: string): Surf | null {
    return this.map.get(name) ?? parseGeomName(name);
  }
  /** The best name for a face: the earliest history name whose surface it lies on, else its geometric name. */
  nameOf(s: Surf | null): string | undefined {
    if (!s) return undefined;
    for (const [n, d] of this.map) if (sameSurf(d, s)) return n;
    return geomName(s);
  }
}

/** Faces lying on the surface named `name`, with their surface (for callers that need it). */
export function facesNamed(reg: NameRegistry, name: string, faces: RT.Face[], surfs: Map<RT.Face, Surf | null>): RT.Face[] {
  const want = reg.surf(name);
  if (!want) return [];
  const out: RT.Face[] = [];
  for (const f of faces) {
    let s = surfs.get(f);
    if (s === undefined) {
      s = surfOf(f);
      surfs.set(f, s);
    }
    if (s && sameSurf(s, want)) out.push(f);
  }
  return out;
}

/** Edges shared by a face from `a` and a face from `b`. */
export function sharedEdges(a: RT.Face[], b: RT.Face[]): RT.Edge[] {
  const out: RT.Edge[] = [];
  for (const fa of a) {
    const ea = fa.edges;
    for (const fb of b) {
      if (fa.isSame(fb)) continue;
      for (const eb of fb.edges) {
        if (out.some((x) => x.isSame(eb))) continue;
        if (ea.some((x) => x.isSame(eb))) out.push(eb);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- surfaces made by sketch-based features

/** Side surface swept by a sketch piece moved straight along `dir` (extrude without draft). */
export function extrudedSide(
  piece: { t: 'line'; a: Vec3; b: Vec3 } | { t: 'arc' | 'circle'; c: Vec3; r: number },
  dir: Vec3,
): Surf | null {
  if (piece.t === 'line') {
    const along = sub(piece.b, piece.a);
    const n = cross(along, dir);
    if (len(n) < 1e-9) return null;
    return { k: 'plane', o: piece.a, n: unit(n) };
  }
  return { k: 'cyl', p: piece.c, a: unit(dir), r: piece.r };
}

/** Surface swept by a sketch piece turned about an axis (revolve), when it is a plane, cylinder or sphere. */
export function revolvedSide(
  piece: { t: 'line'; a: Vec3; b: Vec3 } | { t: 'arc' | 'circle'; c: Vec3; r: number },
  axisPoint: Vec3,
  axisDir: Vec3,
): Surf | null {
  const a = unit(axisDir);
  const distToAxis = (p: Vec3) => len(cross(sub(p, axisPoint), a));
  if (piece.t === 'line') {
    const d = sub(piece.b, piece.a);
    if (len(d) < 1e-9) return null;
    if (parallel(d, a)) {
      const r = distToAxis(piece.a);
      return r > 1e-9 ? { k: 'cyl', p: axisPoint, a, r } : null;
    }
    if (Math.abs(dot(unit(d), a)) < 1e-9) return { k: 'plane', o: piece.a, n: a };
    return null; // a cone: matched by its geometric name instead
  }
  // an arc centred on the axis sweeps a sphere
  if (distToAxis(piece.c) < 1e-9) return { k: 'sphere', c: piece.c, r: piece.r };
  return null;
}
