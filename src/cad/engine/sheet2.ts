// Sheet metal II: sketched bend, miter flange, convert-to-sheet-metal (unfoldable walls + bends rebuilt on the
// faces of a solid, like FreeCAD SheetMetal's "Make base wall / unfold" tree walk), rip, formed tools (lance,
// dimple, bead, formed countersink) and lofted bends with a triangulated flat pattern.
//
// Unfolding follows the FreeCAD SheetMetal idea (shaise/FreeCAD_SheetMetal, LGPL — algorithm reimplemented, no
// code copied): faces form a tree joined by bends; each child face is placed in the flat by rotating it about the
// bend axis into the parent's plane and shifting it by the bend allowance. Here the tree is the sheet model's
// walls/bends, so the flat pattern comes out of flatPattern() in sheet.ts.
import type * as RT from 'replicad';
import type { EdgeRef, FaceRef, Vec2, Vec3 } from '../types';
import type { FlatBend, FlatCurve, FlatPattern } from '../featuresExtra';
import {
  bendAllowance, bendAt, cloneSheet, D2, inside, L2, L3, matchEdge, newId, outwardOf, rectDrawing, toLocal, wallSolid,
  type BendRec, type SheetCtx, type SheetModel, type Wall,
} from './sheet';
import { add, add2, cross, cross2, dot, dot2, len, len2, mul, mul2, perp2, rotDir, rotPt, sub, sub2, tup, unit, unit2 } from './vec';

type R = typeof RT;
type Shape = RT.Shape3D;

const BIG = 1e5;

/** Half-plane drawing (wall-local): everything on the side `side` of the line through p along e. */
function halfPlane(r: R, p: Vec2, e: Vec2, side: number): RT.Drawing {
  const n = mul2(perp2(e), side);
  return rectDrawing(r, [add2(p, mul2(e, -BIG)), add2(p, mul2(e, BIG)), add2(add2(p, mul2(e, BIG)), mul2(n, BIG)), add2(add2(p, mul2(e, -BIG)), mul2(n, BIG))]);
}

/** Rigid transform of a wall (and everything hanging off it) — rotation about an axis after a translation. */
function moveWall(w: Wall, shift: Vec3, axisPt: Vec3, k: Vec3, ang: number): void {
  w.o3 = rotPt(add(w.o3, shift), axisPt, k, ang);
  w.x3 = unit(rotDir(w.x3, k, ang));
  w.y3 = unit(rotDir(w.y3, k, ang));
  w.m3 = unit(rotDir(w.m3, k, ang));
}

/** The wall a 3D sketch line lies on (on face A or face B), with the line in the wall's local coordinates. */
function wallUnder(c: SheetCtx, sheet: SheetModel, line: [Vec3, Vec3]): { w: Wall; p: Vec2; q: Vec2; onB: boolean } | null {
  const mid = mul(add(line[0], line[1]), 0.5);
  for (const w of sheet.walls) {
    const d = dot(sub(mid, w.o3), w.m3);
    const onA = Math.abs(d) < 1e-3, onB = Math.abs(d - sheet.t) < 1e-3;
    if (!onA && !onB) continue;
    if (inside(c, add(mid, mul(w.m3, sheet.t / 2 - d))) < 0) continue;
    const lp = toLocal(w, mid);
    const bb = w.drawing.boundingBox.bounds;
    if (lp[0] < bb[0][0] - 1e-6 || lp[0] > bb[1][0] + 1e-6 || lp[1] < bb[0][1] - 1e-6 || lp[1] > bb[1][1] + 1e-6) continue;
    return { w, p: toLocal(w, line[0]), q: toLocal(w, line[1]), onB };
  }
  return null;
}

/** Ends of the chord where the infinite line p→q crosses a wall outline (local coordinates). */
function chordOf(r: R, w: Wall, p: Vec2, e: Vec2): [Vec2, Vec2] {
  const n = perp2(e);
  const band = rectDrawing(r, [add2(add2(p, mul2(e, -BIG)), mul2(n, -1e-3)), add2(add2(p, mul2(e, BIG)), mul2(n, -1e-3)), add2(add2(p, mul2(e, BIG)), mul2(n, 1e-3)), add2(add2(p, mul2(e, -BIG)), mul2(n, 1e-3))]);
  const chord = w.drawing.intersect(band);
  const cb = chord.boundingBox.bounds;
  const corners: Vec2[] = [[cb[0][0], cb[0][1]], [cb[1][0], cb[0][1]], [cb[1][0], cb[1][1]], [cb[0][0], cb[1][1]]];
  const ts = corners.map((x) => dot2(sub2(x, p), e));
  return [add2(p, mul2(e, Math.min(...ts))), add2(p, mul2(e, Math.max(...ts)))];
}

export interface SketchBendArgs {
  angle: number; // degrees
  radius: number;
  /** Where the sketch line sits: on the bend centre line, where the bend starts, or where it ends (flat). */
  position: 'centerline' | 'start' | 'end';
  /** Bend toward the other face. */
  flip: boolean;
  /** Move the other side of the line. */
  flipSide: boolean;
}

/**
 * Sketched bend: the wall is bent along a line drawn on it. The flat length is kept (the bend consumes the bend
 * allowance from the wall around the line), the far side and every wall hanging off it rotate rigidly.
 */
export function sketchedBend(c: SheetCtx, sheet0: SheetModel, line: [Vec3, Vec3], a: SketchBendArgs): SheetModel {
  const hit = wallUnder(c, sheet0, line);
  if (!hit) throw new Error('Sketch the bend line on a face of a sheet-metal wall.');
  const sheet = cloneSheet(sheet0);
  const w = sheet.walls.find((x) => x.id === hit.w.id)!;
  const { t } = sheet;
  const th = (a.angle * Math.PI) / 180;
  if (!(th > 0.001 && th < Math.PI - 0.001)) throw new Error('The bend angle must be between 0 and 180°.');
  const R = Math.max(a.radius, 0.01);
  const e = unit2(sub2(hit.q, hit.p));
  const o = mul2(perp2(e), a.flipSide ? -1 : 1);
  const ba = bendAllowance(sheet, th, R);
  const s0 = a.position === 'centerline' ? -ba / 2 : a.position === 'start' ? 0 : -ba;
  const [c0, c1] = chordOf(c.r, w, hit.p, e);
  const A = add2(c0, mul2(o, s0)), B = add2(c1, mul2(o, s0));
  // walls other than this one must lie fully on one side of the bend strip
  const P3 = L3(w, A), n3 = unit(add(mul(w.x3, o[0]), mul(w.y3, o[1])));
  for (const x of sheet.walls) {
    if (x.id === w.id) continue;
    const bb = x.drawing.boundingBox.bounds;
    const sides = new Set<number>();
    for (const u of [bb[0][0], bb[1][0]]) for (const v of [bb[0][1], bb[1][1]]) for (const off of [0, t]) {
      const dd = dot(sub(add(L3(x, [u, v]), mul(x.m3, off)), P3), n3);
      if (dd < -1e-4) sides.add(-1);
      else if (dd > ba + 1e-4) sides.add(1);
      else sides.add(0);
    }
    if (sides.size > 1 || sides.has(0)) throw new Error('The bend line crosses another flange or bend; bend a plain wall.');
  }
  const side = a.flip ? -1 : 1;
  const res = bendAt(c, sheet, w, A, B, o, { angle: th, radius: R, side }, 1);
  const axisPt = side > 0 ? add(P3, mul(w.m3, t + R)) : sub(P3, mul(w.m3, R));
  const k = unit(cross(n3, mul(w.m3, side)));
  const shift = mul(n3, -ba);
  // the 3D part: keep the fixed side, drop the strip, move the far side, add the bend
  const bi = inside(c, add(L3(w, add2(mul2(add2(A, B), 0.5), mul2(o, -1e-3))), mul(w.m3, t / 2)));
  if (bi < 0) throw new Error('Could not find the sheet-metal part under the bend line.');
  const pl0 = new c.r.Plane(P3, unit(L3sub(w, B, A)), n3);
  const sp0 = c.bodies[bi]!.split(pl0) as unknown as { positive: Shape | null; negative: Shape | null };
  if (!sp0.positive || !sp0.negative) throw new Error('The bend line must cross the wall.');
  const pl1 = new c.r.Plane(add(P3, mul(n3, ba)), unit(L3sub(w, B, A)), n3);
  const sp1 = (sp0.positive as Shape).split(pl1) as unknown as { positive: Shape | null; negative: Shape | null };
  if (!sp1.positive) throw new Error('The wall beyond the bend is shorter than the bend allowance.');
  const moved = (sp1.positive as Shape).translate(shift).rotate((th * 180) / Math.PI, axisPt, k);
  let part = (sp0.negative as Shape).fuse(res.solid).fuse(moved);
  try { part = part.simplify(); } catch { /* keep */ }
  c.bodies[bi] = c.solidOK(part);
  // the model: the wall splits into the fixed part and a moved part (same flat frame, new 3D frame)
  const mv: Wall = { ...w, id: newId(), drawing: w.drawing.intersect(halfPlane(c.r, add2(A, mul2(o, ba)), e, o[0] * -e[1] + o[1] * e[0] > 0 ? 1 : -1)), used: [] };
  w.drawing = w.drawing.intersect(halfPlane(c.r, A, e, o[0] * -e[1] + o[1] * e[0] > 0 ? -1 : 1));
  moveWall(mv, shift, axisPt, k, th);
  const beyond = (pt: Vec2) => dot2(sub2(pt, A), o) > ba / 2;
  mv.used = w.used.filter(([u, v]) => beyond(mul2(add2(u, v), 0.5))).map(([u, v]) => [u, v] as [Vec2, Vec2]);
  w.used = w.used.filter(([u, v]) => !beyond(mul2(add2(u, v), 0.5)));
  w.used.push([A, B]);
  mv.used.push([add2(A, mul2(o, ba)), add2(B, mul2(o, ba))]);
  // walls hanging off the moved side move with it
  const subtree = new Set<string>();
  for (const bd of sheet.bends.filter((x) => x.parent === w.id)) {
    const ch = sheet.walls.find((x) => x.id === bd.child);
    if (ch && beyond(toLocal(w, ch.o3))) { subtree.add(ch.id); ch.parent = mv.id; bd.parent = mv.id; }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const x of sheet.walls) if (x.parent && subtree.has(x.parent) && !subtree.has(x.id)) { subtree.add(x.id); grew = true; }
  }
  for (const x of sheet.walls) if (subtree.has(x.id)) moveWall(x, shift, axisPt, k, th);
  mv.parent = w.id;
  res.rec.child = mv.id;
  sheet.walls.push(mv);
  sheet.bends.push(res.rec);
  return sheet;
}
const L3sub = (w: Wall, b: Vec2, a: Vec2): Vec3 => sub(L3(w, b), L3(w, a));

// ---------------------------------------------------------------- miter flange

export interface MiterArgs {
  /** Profile: flat leg lengths and the bend before each leg (degrees, side +1 toward the wall's material normal). */
  legs: Array<{ length: number; angle: number; side: number }>;
  radius: number;
  /** Gap left between mitred flanges at a corner. */
  gap: number;
}

/**
 * Miter flange: a multi-bend flange (the profile) run along one or more edges of a wall. Where two picked edges
 * meet at a corner the flanges are extended into the corner and cut by the bisector plane (minus the gap), so the
 * flanges and their bends meet in a mitre. The flat pattern gets the developed mitre lines.
 */
export function miterFlange(c: SheetCtx, sheet0: SheetModel, refs: EdgeRef[], a: MiterArgs): SheetModel {
  if (!a.legs.length) throw new Error('The profile needs at least one line.');
  const sheet = cloneSheet(sheet0);
  const { t } = sheet;
  const R = Math.max(a.radius, 0.01);
  const hits = refs.map((ref) => {
    const h = matchEdge(sheet, ref);
    if (!h) throw new Error('Pick free edges of sheet-metal walls (not bend or thickness edges).');
    const w = sheet.walls.find((x) => x.id === h.wall.id)!;
    return { w, p: h.p, q: h.q };
  });
  const reach = R + 2 * t + a.legs.reduce((s, l) => s + l.length + R + t, 0);
  // corners: picked edges of the same wall sharing an end point
  interface Corner { i: number; j: number; V: Vec3; n: Vec3 }
  const corners: Corner[] = [];
  const endOf = (i: number, end: 0 | 1) => L3(hits[i]!.w, end ? hits[i]!.q : hits[i]!.p);
  for (let i = 0; i < hits.length; i++) for (let j = i + 1; j < hits.length; j++) {
    if (hits[i]!.w.id !== hits[j]!.w.id) continue;
    for (const ei of [0, 1] as const) for (const ej of [0, 1] as const) {
      const V = endOf(i, ei);
      if (len(sub(V, endOf(j, ej))) > 1e-4) continue;
      const ui = unit(sub(endOf(i, ei ? 0 : 1), V)), uj = unit(sub(endOf(j, ej ? 0 : 1), V));
      // the bisector plane: contains the wall normal and the bisector of the two edges; edge i on its + side
      corners.push({ i, j, V, n: unit(sub(ui, uj)) });
    }
  }
  const ext = (i: number, end: 0 | 1) => corners.some((k) => (k.i === i || k.j === i) && len(sub(k.V, endOf(i, end))) < 1e-4);
  interface Trim { start: Vec3; axis: Vec3; k: Vec3; th: number; width: number; lo: ((f: number) => number) | null; hi: ((f: number) => number) | null }
  const chains: Array<{ solid: Shape; walls: Wall[]; recs: BendRec[]; trims: Trim[]; body: number; parent: Wall }> = [];
  for (let i = 0; i < hits.length; i++) {
    const { w, p, q } = hits[i]!;
    const { o, body } = outwardOf(c, sheet, w, p, q);
    const e = unit2(sub2(q, p));
    const pa = ext(i, 0) ? sub2(p, mul2(e, reach)) : p, pb = ext(i, 1) ? add2(q, mul2(e, reach)) : q;
    let parent = w, A = pa, B = pb, out = o;
    const walls: Wall[] = [], recs: BendRec[] = [], trims: Trim[] = [];
    let solid: Shape | null = null;
    for (const leg of a.legs) {
      const th = (leg.angle * Math.PI) / 180;
      if (!(th > 0 && th <= Math.PI)) throw new Error('Profile bends must be between 0 and 180°.');
      const res = bendAt(c, sheet, parent, A, B, out, { angle: th, radius: R, side: leg.side }, Math.max(leg.length, 1e-3));
      const ws = wallSolid(c, res.child, t);
      solid = solid ? solid.fuse(res.solid).fuse(ws) : res.solid.fuse(ws);
      const A3 = L3(parent, A);
      trims.push({
        start: add(A3, mul(parent.m3, t / 2)), th, width: len2(sub2(B, A)), lo: null, hi: null,
        axis: leg.side > 0 ? add(A3, mul(parent.m3, t + R)) : sub(A3, mul(parent.m3, R)),
        k: unit(cross(unit(add(mul(parent.x3, out[0]), mul(parent.y3, out[1]))), mul(parent.m3, leg.side))),
      });
      parent.used.push([A, B]);
      walls.push(res.child);
      recs.push(res.rec);
      parent = res.child;
      const width = len2(sub2(B, A));
      A = [0, leg.length];
      B = [width, leg.length];
      out = [0, 1];
    }
    chains.push({ solid: solid!, walls, recs, trims, body, parent: w });
  }
  // mitre cuts
  for (const k of corners) {
    for (const [ci, sg] of [[k.i, 1], [k.j, -1]] as const) {
      const ch = chains[ci]!;
      const pl = new c.r.Plane(add(k.V, mul(k.n, (sg * a.gap) / 2)), unit(cross(k.n, ch.parent.m3)), k.n);
      const sp = ch.solid.split(pl) as unknown as { positive: Shape | null; negative: Shape | null };
      const keep = sg > 0 ? sp.positive : sp.negative;
      if (!keep) throw new Error('The mitre removed a whole flange; check the profile and the corner.');
      ch.solid = keep as Shape;
      // flat: where the middle of the sheet meets the mitre plane, on every wall and (developed) on every bend
      const P0 = add(k.V, mul(k.n, (sg * a.gap) / 2));
      ch.walls.forEach((w, wi) => {
        const den = dot(w.x3, k.n);
        if (Math.abs(den) < 1e-9) return;
        const tr = ch.trims[wi]!;
        const uOf = (P: Vec3) => dot(sub(P0, P), k.n) / den;
        const high = -sg * den > 0; // the cut-off side is at larger u
        const onBend = (f: number) => uOf(rotPt(tr.start, tr.axis, tr.k, tr.th * f));
        if (high) tr.hi = onBend;
        else tr.lo = onBend;
        const L = a.legs[wi]!.length;
        const at = (v: number) => uOf(add(L3(w, [0, v]), mul(w.m3, t / 2)));
        const far = high ? BIG : -BIG;
        w.drawing = w.drawing.cut(rectDrawing(c.r, [[at(-1), -1], [at(L + 1), L + 1], [far, L + 1], [far, -1]]));
      });
    }
  }
  for (const ch of chains) {
    ch.recs.forEach((rec, i) => {
      const tr = ch.trims[i]!, w = ch.walls[i]!;
      if (!tr.lo && !tr.hi) return;
      const p = (u: number, f: number): Vec2 => add2(w.o2, add2(mul2(w.x2, u), mul2(w.y2, (f - 1) * rec.ba)));
      const lo = (f: number) => (tr.lo ? tr.lo(f) : 0), hi = (f: number) => (tr.hi ? tr.hi(f) : tr.width);
      const fs = Array.from({ length: 9 }, (_, j) => j / 8);
      rec.zone = [...fs.map((f) => p(lo(f), f)), ...fs.reverse().map((f) => p(hi(f), f))];
      rec.a = p(lo(0.5), 0.5);
      rec.b = p(hi(0.5), 0.5);
    });
  }
  // fuse the chains into their parts
  for (const ch of chains) {
    let part = c.bodies[ch.body]!.fuse(ch.solid);
    try { part = part.simplify(); } catch { /* keep */ }
    c.bodies[ch.body] = c.solidOK(part);
    sheet.walls.push(...ch.walls);
    sheet.bends.push(...ch.recs);
  }
  return sheet;
}

// ---------------------------------------------------------------- convert to sheet metal

export interface ConvertArgs {
  fixed: RT.Face;
  bendEdges: RT.Edge[];
  t: number;
  R: number;
  K: number;
  gap: number;
  /** Keep the picked faces as the outside of the sheet (material inside) or as the inside. */
  inside: boolean;
}

interface FacePoly {
  face: RT.Face;
  outer: Vec3[];
  holes: Array<{ kind: 'poly'; pts: Vec3[] } | { kind: 'circle'; c: Vec3; r: number }>;
  nOut: Vec3;
}

function facePoly(r: R, f: RT.Face, body: Shape): FacePoly {
  if (f.geomType !== 'PLANE') throw new Error('Convert to sheet metal needs flat faces (cylindrical faces become bends).');
  const n0 = unit(tup(f.normalAt()));
  // outward: a point just outside the face along n must not be in the body
  const c0 = tup(f.center);
  let nOut = n0;
  try {
    const probe = r.makeVertex(add(c0, mul(n0, 1e-3)));
    if (r.measureDistanceBetween(body, probe) < 1e-9) nOut = mul(n0, -1);
  } catch { /* keep */ }
  type Wires = { outerWire(): RT.Wire; innerWires(): RT.Wire[] };
  const inner = (f.clone() as unknown as Wires).innerWires();
  const outer = (f.clone() as unknown as Wires).outerWire();
  const ring = (w: RT.Wire): Vec3[] => {
    const pts: Vec3[] = [];
    for (const e of w.edges) {
      if (e.geomType !== 'LINE') throw new Error('Convert to sheet metal needs faces with straight outer edges.');
      pts.push(tup(e.startPoint), tup(e.endPoint));
    }
    // chain the segments into a loop
    const segs: Array<[Vec3, Vec3]> = [];
    for (let i = 0; i < pts.length; i += 2) segs.push([pts[i]!, pts[i + 1]!]);
    const loop: Vec3[] = [segs[0]![0], segs[0]![1]];
    segs.shift();
    while (segs.length) {
      const tail = loop[loop.length - 1]!;
      const k = segs.findIndex(([a, b]) => len(sub(a, tail)) < 1e-6 || len(sub(b, tail)) < 1e-6);
      if (k < 0) break;
      const [a, b] = segs[k]!;
      loop.push(len(sub(a, tail)) < 1e-6 ? b : a);
      segs.splice(k, 1);
    }
    if (len(sub(loop[0]!, loop[loop.length - 1]!)) < 1e-6) loop.pop();
    return loop;
  };
  const holes: FacePoly['holes'] = [];
  for (const w of inner) {
    const es = w.edges;
    if (es.length === 1 && es[0]!.geomType === 'CIRCLE') {
      const e0 = es[0]!;
      const a = tup(e0.pointAt(0)), b = tup(e0.pointAt(1 / 3)), d = tup(e0.pointAt(2 / 3));
      const cc = circum3(a, b, d);
      holes.push({ kind: 'circle', c: cc, r: len(sub(a, cc)) });
    } else if (es.every((x) => x.geomType === 'LINE')) holes.push({ kind: 'poly', pts: ring(w) });
    else {
      const pts: Vec3[] = [];
      for (const x of es) for (let i = 0; i < 12; i++) pts.push(tup(x.pointAt(i / 12)));
      holes.push({ kind: 'poly', pts });
    }
  }
  return { face: f, outer: ring(outer), holes, nOut };
}

function circum3(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a), ac = sub(c, a);
  const n = cross(ab, ac);
  const d = 2 * dot(n, n) || 1e-12;
  const t1 = mul(cross(n, ab), dot(ac, ac)), t2 = mul(cross(ac, n), dot(ab, ab));
  return add(a, mul(add(t1, t2), 1 / d));
}

const polyDrawing = (r: R, pts: Vec2[]): RT.Drawing => rectDrawing(r, pts);

/**
 * Builds a sheet-metal part on the faces of a solid: the fixed face and every face reached from it across the
 * picked bend edges become walls (thickness inward), the picked edges become bends of radius R, other edges shared
 * by two walls are ripped (one wall pulled back by t + gap). Returns the model and the new solid.
 */
export function convertToSheet(c: SheetCtx, id: string, body: Shape, a: ConvertArgs): { sheet: SheetModel; solid: Shape } {
  const { r } = c;
  const { t } = a;
  const R = Math.max(a.R, 0.01);
  const faces = body.faces;
  const fi0 = faces.findIndex((x) => x.isSame(a.fixed));
  if (fi0 < 0) throw new Error('The fixed face is not on this part.');
  const edgeFaces = (e: RT.Edge) => faces.map((f, i) => (f.edges.some((x) => x.isSame(e)) ? i : -1)).filter((i) => i >= 0);
  // tree over bend edges
  const parentOf = new Map<number, { p: number; edge: RT.Edge }>();
  const order = [fi0];
  const seen = new Set([fi0]);
  for (let k = 0; k < order.length; k++) {
    const f = order[k]!;
    for (const e of a.bendEdges) {
      const fs = edgeFaces(e);
      if (fs.length !== 2 || !fs.includes(f)) continue;
      const g = fs[0] === f ? fs[1]! : fs[0]!;
      if (seen.has(g)) continue;
      seen.add(g);
      order.push(g);
      parentOf.set(g, { p: f, edge: e });
    }
  }
  const polys = new Map<number, FacePoly>();
  for (const f of order) polys.set(f, facePoly(r, faces[f]!, body));
  const sheet: SheetModel = { id, t, R, K: a.K, walls: [], bends: [], cuts: [], marks: [], rule: undefined };
  const wallOf = new Map<number, Wall>();
  const outline = new Map<number, RT.Drawing>();
  const mat = (fp: FacePoly) => (a.inside ? mul(fp.nOut, -1) : fp.nOut);
  // fixed face frame
  {
    const fp = polys.get(fi0)!;
    const o3 = fp.outer[0]!;
    const x3 = unit(sub(fp.outer[1]!, o3));
    const y3 = unit(cross(fp.nOut, x3));
    const w: Wall = { id: newId(), drawing: null as unknown as RT.Drawing, o3, x3, y3, m3: mat(fp), o2: [0, 0], x2: [1, 0], y2: [0, 1], used: [] };
    wallOf.set(fi0, w);
  }
  const solids: Shape[] = [];
  const local = (w: Wall, P: Vec3): Vec2 => toLocal(w, P);
  const drawingOf = (w: Wall, fp: FacePoly): RT.Drawing => {
    let d = polyDrawing(r, fp.outer.map((P) => local(w, P)));
    for (const h of fp.holes) {
      if (h.kind === 'circle') { const cc = local(w, h.c); d = d.cut(r.drawCircle(h.r).translate(cc[0], cc[1])); }
      else d = d.cut(polyDrawing(r, h.pts.map((P) => local(w, P))));
    }
    return d;
  };
  // bends, in tree order
  interface BendInfo { child: number; parent: number; A: Vec2; B: Vec2; o: Vec2; sb: number; side: number; th: number; e3: [Vec3, Vec3] }
  const bends: BendInfo[] = [];
  outline.set(fi0, drawingOf(wallOf.get(fi0)!, polys.get(fi0)!));
  const isBendEnd = (P: Vec3, self: RT.Edge) => a.bendEdges.some((e) => !e.isSame(self) && (len(sub(tup(e.startPoint), P)) < 1e-6 || len(sub(tup(e.endPoint), P)) < 1e-6));
  for (const f of order.slice(1)) {
    const { p, edge } = parentOf.get(f)!;
    const pw = wallOf.get(p)!, fpP = polys.get(p)!, fpC = polys.get(f)!;
    const E0 = tup(edge.startPoint), E1 = tup(edge.endPoint);
    const eu = unit(sub(E1, E0));
    // in-plane direction of the parent toward the edge (out of the parent face)
    const cP = mul(fpP.outer.reduce((s, x) => add(s, x), [0, 0, 0] as Vec3), 1 / fpP.outer.length);
    let oP = unit(cross(eu, fpP.nOut));
    if (dot(sub(E0, cP), oP) < 0) oP = mul(oP, -1);
    const cC = mul(fpC.outer.reduce((s, x) => add(s, x), [0, 0, 0] as Vec3), 1 / fpC.outer.length);
    let oC = unit(cross(eu, fpC.nOut));
    if (dot(sub(cC, E0), oC) < 0) oC = mul(oC, -1);
    const th = Math.acos(Math.max(-1, Math.min(1, dot(oP, oC))));
    if (th < 1e-3) throw new Error('A bend edge joins two faces in the same plane.');
    const side = dot(oC, pw.m3) > 0 ? 1 : -1;
    const sb = (side > 0 ? R + t : R) * Math.tan(Math.min(th, Math.PI - 1e-3) / 2);
    const oL = unit2([dot(oP, pw.x3), dot(oP, pw.y3)]);
    // shorten the bend at ends shared with other bends / rips (corner relief)
    let A0 = sub(E0, mul(oP, sb)), B0 = sub(E1, mul(oP, sb));
    const relief = sb + a.gap / 2;
    if (isBendEnd(E0, edge) || order.length > 2) A0 = add(A0, mul(eu, isBendEnd(E0, edge) ? relief : 0));
    if (isBendEnd(E1, edge) || order.length > 2) B0 = sub(B0, mul(eu, isBendEnd(E1, edge) ? relief : 0));
    const A = local(pw, A0), B = local(pw, B0);
    if (dot2(sub2(B, A), sub2(local(pw, E1), local(pw, E0))) <= 0) throw new Error('A bend is too short for its radius and the corner reliefs.');
    const res = bendAt(c, sheet, pw, A, B, oL, { angle: th, radius: R, side }, 1);
    const cw = res.child;
    // the child face must lie on the rotated face A of the parent
    const nn = cross(cw.x3, cw.y3);
    for (const P of fpC.outer) if (Math.abs(dot(sub(P, cw.o3), nn)) > 1e-4 * Math.max(1, len(sub(P, cw.o3)))) throw new Error('Could not unfold a face (it does not meet its neighbour along the picked edge).');
    cw.m3 = mat(fpC);
    if (dot(cw.m3, unit(rotDir(pw.m3, unit(cross(oP, mul(pw.m3, side))), th))) < 0.99) cw.m3 = unit(rotDir(pw.m3, unit(cross(oP, mul(pw.m3, side))), th));
    wallOf.set(f, cw);
    outline.set(f, drawingOf(cw, fpC));
    solids.push(res.solid);
    sheet.bends.push(res.rec);
    pw.used.push([A, B]);
    cw.used.push([[0, 0], [len2(sub2(B, A)), 0]]);
    cw.parent = pw.id;
    // the child starts at the tangent line: v >= 0 (E is at v = -sb)
    outline.set(f, outline.get(f)!.intersect(halfPlane(r, [0, 0], [1, 0], 1)));
    bends.push({ child: f, parent: p, A, B, o: oL, sb, side, th, e3: [E0, E1] });
  }
  // parents lose the setback strip along each bend
  for (const b of bends) {
    const pw = wallOf.get(b.parent)!;
    const e = unit2(sub2(b.B, b.A));
    const sideSign = cross2(e, b.o) > 0 ? -1 : 1;
    void pw;
    outline.set(b.parent, outline.get(b.parent)!.intersect(halfPlane(r, b.A, e, sideSign)));
  }
  // rips: edges shared by two walls that are not bends
  const used = new Set<number>();
  for (const f of order) {
    for (const e of faces[f]!.edges) {
      if (a.bendEdges.some((x) => x.isSame(e))) continue;
      const fs = edgeFaces(e).filter((g) => seen.has(g));
      if (fs.length !== 2) continue;
      const key = Math.min(...fs) * 100000 + Math.max(...fs);
      if (used.has(key)) continue;
      used.add(key);
      // the face later in the tree is pulled back by t + gap, the other one by nothing
      const later = order.indexOf(fs[0]!) > order.indexOf(fs[1]!) ? fs[0]! : fs[1]!;
      const w = wallOf.get(later)!;
      const E0 = tup(e.startPoint), E1 = tup(e.endPoint);
      const p = local(w, E0), q = local(w, E1);
      const eu = unit2(sub2(q, p));
      const fp = polys.get(later)!;
      const cc = local(w, mul(fp.outer.reduce((s, x) => add(s, x), [0, 0, 0] as Vec3), 1 / fp.outer.length));
      let inward = perp2(eu);
      if (dot2(sub2(cc, p), inward) < 0) inward = mul2(inward, -1);
      const cutW = t + a.gap;
      const strip = rectDrawing(r, [add2(add2(p, mul2(eu, -BIG)), mul2(inward, -1)), add2(add2(p, mul2(eu, BIG)), mul2(inward, -1)), add2(add2(p, mul2(eu, BIG)), mul2(inward, cutW)), add2(add2(p, mul2(eu, -BIG)), mul2(inward, cutW))]);
      outline.set(later, outline.get(later)!.cut(strip));
    }
  }
  for (const f of order) {
    const w = wallOf.get(f)!;
    w.drawing = outline.get(f)!;
    sheet.walls.push(w);
    solids.push(wallSolid(c, w, t));
  }
  let solid = solids[0]!;
  for (const s of solids.slice(1)) solid = solid.fuse(s);
  try { solid = solid.simplify(); } catch { /* keep */ }
  return { sheet, solid: c.solidOK(solid) };
}

// ---------------------------------------------------------------- rip

/** A thin slit along a model edge (between the two faces that meet there) — splits a closed thin part into flaps. */
export function ripAlongEdge(r: R, body: Shape, edge: RT.Edge, gap: number, depth: number): Shape {
  const faces = body.faces.filter((f) => f.edges.some((x) => x.isSame(edge)));
  if (faces.length !== 2) throw new Error('Rip edges must be shared by two faces.');
  const A = tup(edge.startPoint), B = tup(edge.endPoint);
  const d = unit(sub(B, A));
  const mid = mul(add(A, B), 0.5);
  const ns = faces.map((f) => unit(tup(f.normalAt(mid))));
  // the slit runs along the bisector of the two outward normals, into the corner
  const bis = unit(add(ns[0]!, ns[1]!));
  const side = unit(cross(d, bis));
  const L = len(sub(B, A));
  const o = sub(sub(A, mul(bis, depth)), mul(side, gap / 2));
  const tool = r.makeBox([0, 0, 0], [L, gap, depth * 2]);
  // map box axes (x, y, z) to (d, side, bis)
  const m = [d, side, bis];
  void m;
  const sk = r.drawRectangle(gap, depth * 2).translate(0, 0).sketchOnPlane(new r.Plane(add(add(o, mul(side, gap / 2)), mul(bis, depth)), side, d)) as unknown as { extrude(x: number, o: object): Shape };
  void tool;
  return body.cut(sk.extrude(L, { extrusionDirection: d }));
}

// ---------------------------------------------------------------- formed tools

export interface FormArgs {
  kind: 'dimple' | 'countersink' | 'lance' | 'bead';
  /** Dimple / countersink: opening diameter; lance: length; bead: radius. */
  size: number;
  /** Lance: width; countersink: hole diameter. */
  size2: number;
  /** Height / depth of the form (lance: bend angle in degrees). */
  height: number;
  /** Side wall angle from the face normal (dimple), cone angle (countersink), degrees. */
  angle: number;
  t: number;
}

/** A formed feature at point `at` on a face (frame with out = away from the material). */
export function formTool(r: R, part: Shape, at: Vec3, out: Vec3, u: Vec3, a: FormArgs, solidOK: (s: Shape) => Shape, to?: Vec3): Shape {
  const { t } = a;
  const w = unit(cross(out, u));
  const pl = (o: Vec3) => new r.Plane(o, u, w);
  if (a.kind === 'dimple' || a.kind === 'countersink') {
    const sink = a.kind === 'countersink';
    const half = (a.angle * Math.PI) / 360;
    // the sheet is drawn at z in [-t, 0]; a countersink starts one thickness in, and its inner cone opens to `size`
    const rb = sink ? a.size / 2 + t / Math.cos(half) - t * Math.tan(half) : a.size / 2;
    if (sink) at = add(at, mul(out, -t));
    const H = a.kind === 'countersink' ? Math.max(t, (a.size - a.size2) / 2 / Math.tan(half)) : a.height;
    const alpha = a.kind === 'countersink' ? (a.angle * Math.PI) / 360 : (a.angle * Math.PI) / 180;
    // countersinks are drawn into the part (a cone pointing in), dimples rise out of it
    const up = a.kind === 'countersink' ? -1 : 1;
    const rt = Math.max(1e-3, rb - H * Math.tan(a.kind === 'countersink' ? alpha : alpha));
    const ca = Math.cos(Math.atan2(rb - rt, H));
    const di = t / ca;
    // profile in the (r, z) half plane, z along out*up, face A (the out side) at z = 0, the sheet at z in [-t, 0]
    const ro = (z: number) => rb + ((rt - rb) * z) / H;
    const outerProf = [[0, -t - 1e-3], [ro(-t - 1e-3), -t - 1e-3], [rt, H], [0, H]] as Vec2[];
    const innerProf = [[0, -t - 2e-3], [Math.max(1e-3, ro(-t - 2e-3) - di), -t - 2e-3], [Math.max(1e-3, rt - di * (1 - Math.sin(Math.atan2(rb - rt, H)))), H - t], [0, H - t]] as Vec2[];
    const axis = mul(out, up);
    const zx = unit(cross(axis, u));
    const rev = (prof: Vec2[]) => {
      const plane = new r.Plane(at, u, zx);
      // (r, z) → plane x = r, plane y = z  (plane normal = zx, y = axis)
      void plane;
      const sk = r.draw(prof[0]!).lineTo(prof[1]!).lineTo(prof[2]!).lineTo(prof[3]!).close().sketchOnPlane(new r.Plane(at, u, cross(u, axis))) as RT.Sketch;
      return solidOK(sk.revolve(axis, { origin: at }));
    };
    let res = part.fuse(rev(outerProf)).cut(rev(innerProf));
    if (a.kind === 'countersink' && a.size2 > 0) res = res.cut(r.makeCylinder(a.size2 / 2, H + 3 * t + 2, sub(at, mul(axis, t + 1)), axis));
    void pl;
    return res;
  }
  if (a.kind === 'lance') {
    const L = a.size, W = a.size2;
    const ang = a.height;
    // three-sided cut, the tab bends about the hinge (the side at -W/2), out of the face
    const o0 = sub(sub(at, mul(u, L / 2)), mul(w, W / 2));
    const cutSk = r.drawRectangle(L, W).translate(L / 2, W / 2).sketchOnPlane(new r.Plane(add(o0, mul(out, 0.01)), u, out)) as unknown as { extrude(d: number, o: object): Shape };
    const cut = solidOK(cutSk.extrude(t + 0.02, { extrusionDirection: mul(out, -1) }));
    const tabSk = r.drawRectangle(L, W).translate(L / 2, W / 2).sketchOnPlane(new r.Plane(o0, u, out)) as unknown as { extrude(d: number, o: object): Shape };
    let tab = solidOK(tabSk.extrude(t, { extrusionDirection: mul(out, -1) }));
    // hinge on the bottom (material) face so the tab stays joined along the hinge edge
    tab = tab.rotate(-ang, sub(o0, mul(out, t)), u);
    return part.cut(cut).fuse(tab);
  }
  // bead: half-round emboss along at → to (radius = size), spherical ends
  const B = to ?? add(at, mul(u, 10));
  const d = sub(B, at);
  const Lb = len(d);
  if (Lb < 1e-6) throw new Error('The bead line is too short.');
  const rb = a.size;
  const shape = (rr: number) => {
    let s: Shape = r.makeCylinder(rr, Lb, at, unit(d));
    s = s.fuse(r.makeSphere(rr).translate(at)).fuse(r.makeSphere(rr).translate(B));
    return s;
  };
  const span = Lb + 4 * rb + 4;
  const ctr = mul(add(at, B), 0.5);
  const keepAbove = (z0: number) => {
    const sk = r.drawRectangle(span * 2, span * 2).sketchOnPlane(new r.Plane(add(ctr, mul(out, z0)), u, out)) as unknown as { extrude(d: number, o: object): Shape };
    return solidOK(sk.extrude(rb + 2, { extrusionDirection: out }));
  };
  const outer = shape(rb).intersect(keepAbove(-t));
  const inner = shape(Math.max(1e-3, rb - t)).intersect(keepAbove(-t - 0.01));
  return part.fuse(outer).cut(inner);
}

// ---------------------------------------------------------------- lofted bend (transition) and its development

/** Points along a wire by arc length (n + 1 points, closed wires repeat the first point). */
function samplesOf(w: RT.Wire, n: number): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i <= n; i++) out.push(tup(w.pointAt(i / n)));
  return out;
}

/**
 * Lofted bend between two profiles (a ruled transition, thickness t) and its flat pattern: the ruled surface is cut
 * into triangles between matching points of the two profiles and the triangles are laid flat one after the other
 * (true lengths kept — the classic triangulation development of transitions). Closed profiles are opened at a seam.
 */
export function loftedBend(r: R, w1: RT.Wire, w2: RT.Wire, t: number, n: number, solidOK: (s: Shape) => Shape, meshBody: (s: Shape) => FlatPattern['mesh']): { solid: Shape; flat: FlatPattern } {
  const closed = len(sub(tup(w1.startPoint), tup(w1.endPoint))) < 1e-6;
  // run both profiles the same way round
  let b = samplesOf(w2, n);
  const a = samplesOf(w1, n);
  if (!closed) {
    if (len(sub(a[0]!, b[0]!)) + len(sub(a[n]!, b[n]!)) > len(sub(a[0]!, b[n]!)) + len(sub(a[n]!, b[0]!))) b = b.reverse();
  } else {
    // align the seams: rotate b so its first point is closest to a[0], same winding
    const ring = b.slice(0, n);
    let best = 0, bd = Infinity;
    ring.forEach((p, i) => { const d = len(sub(p, a[0]!)); if (d < bd) { bd = d; best = i; } });
    let rb = [...ring.slice(best), ...ring.slice(0, best)];
    const ca = mul(a.slice(0, n).reduce((s, x) => add(s, x), [0, 0, 0] as Vec3), 1 / n), cb = mul(rb.reduce((s, x) => add(s, x), [0, 0, 0] as Vec3), 1 / n);
    const na = cross(sub(a[1]!, ca), sub(a[2]!, ca)), nb = cross(sub(rb[1]!, cb), sub(rb[2]!, cb));
    if (dot(na, nb) < 0) rb = [rb[0]!, ...rb.slice(1).reverse()];
    b = [...rb, rb[0]!];
  }
  // facets: a_i b_i a_i+1 and a_i+1 b_i b_i+1 (the same triangles that are laid flat below)
  type Tri = [number, number, number];
  const m = n + 1;
  const V: Vec3[] = [...a, ...b];
  const tris: Tri[] = [];
  const normal = (q: Tri) => cross(sub(V[q[1]]!, V[q[0]]!), sub(V[q[2]]!, V[q[0]]!));
  for (let i = 0; i < n; i++) for (const q of [[i, m + i, i + 1], [i + 1, m + i, m + i + 1]] as Tri[]) if (len(normal(q)) > 1e-9) tris.push(q);
  // thickness: every point moves along the mean normal of its facets (a closed profile shares its first and last point)
  const key = (i: number) => (closed && (i === n || i === m + n) ? i - n : i);
  const sum: Vec3[] = V.map(() => [0, 0, 0]);
  for (const q of tris) for (const i of q) sum[key(i)] = add(sum[key(i)]!, unit(normal(q)));
  const inner: Vec3[] = V.map((p, i0) => {
    const i = key(i0);
    const nn = unit(sum[i]!);
    const own = tris.filter((q) => q.some((j) => key(j) === i)).map((q) => dot(unit(normal(q)), nn));
    const c = own.length ? own.reduce((x, y) => x + y, 0) / own.length : 1;
    return add(p, mul(nn, t / Math.max(0.35, c)));
  });
  const faces: RT.Face[] = [];
  const face3 = (p: Vec3, q: Vec3, s: Vec3) => { if (len(cross(sub(q, p), sub(s, p))) > 1e-9) faces.push(r.makePolygon([p, q, s])); };
  for (const [i, j, k] of tris) {
    face3(V[i]!, V[k]!, V[j]!);
    face3(inner[i]!, inner[j]!, inner[k]!);
  }
  const rim = (i: number, j: number) => { face3(V[i]!, V[j]!, inner[j]!); face3(V[i]!, inner[j]!, inner[i]!); };
  for (let i = 0; i < n; i++) { rim(i, i + 1); rim(m + i + 1, m + i); }
  if (!closed) { rim(m, 0); rim(n, m + n); }
  const solid = solidOK(r.makeSolid(faces) as unknown as Shape);
  // development: lay the triangles flat, sharing edges
  const A2: Vec2[] = [], B2: Vec2[] = [];
  A2.push([0, 0]);
  B2.push([len(sub(b[0]!, a[0]!)), 0]);
  const place = (p: Vec2, q: Vec2, dp: number, dq: number, away: Vec2): Vec2 => {
    // third point at distance dp from p and dq from q, on the side of `away`'s opposite
    const L = len2(sub2(q, p));
    const x = (dp * dp - dq * dq + L * L) / (2 * L);
    const h = Math.sqrt(Math.max(0, dp * dp - x * x));
    const e = unit2(sub2(q, p));
    const nrm = perp2(e);
    const c1 = add2(add2(p, mul2(e, x)), mul2(nrm, h)), c2 = add2(add2(p, mul2(e, x)), mul2(nrm, -h));
    return len2(sub2(c1, away)) > len2(sub2(c2, away)) ? c1 : c2;
  };
  const bends: FlatBend[] = [];
  for (let i = 0; i < n; i++) {
    // triangle (a_i, b_i, a_{i+1}) then (a_{i+1}, b_i, b_{i+1})
    const away = i > 0 ? A2[i - 1]! : add2(A2[0]!, [0, 1]);
    const awayB = i > 0 ? B2[i - 1]! : add2(B2[0]!, [0, 1]);
    const ai1 = place(A2[i]!, B2[i]!, len(sub(a[i + 1]!, a[i]!)), len(sub(a[i + 1]!, b[i]!)), i > 0 ? away : awayB);
    A2.push(ai1);
    const bi1 = place(ai1, B2[i]!, len(sub(b[i + 1]!, a[i + 1]!)), len(sub(b[i + 1]!, b[i]!)), A2[i]!);
    B2.push(bi1);
    // both edges of the facets are bend lines, with the angle between the facets on their two sides
    const bend = (p: Vec2, q: Vec2, e: Vec3, n1: Vec3, n2: Vec3) => {
      if (len(n1) < 1e-9 || len(n2) < 1e-9) return;
      const ang = (Math.acos(Math.max(-1, Math.min(1, dot(unit(n1), unit(n2))))) * 180) / Math.PI;
      if (ang > 0.05) bends.push({ a: p, b: q, angle: ang, radius: 0, ba: 0, up: dot(cross(n1, n2), e) > 0 });
    };
    const nA = normal([i, m + i, i + 1]), nB = normal([i + 1, m + i, m + i + 1]);
    if (i > 0) bend(A2[i]!, B2[i]!, sub(b[i]!, a[i]!), normal([i, m + i - 1, m + i]), nA);
    bend(ai1, B2[i]!, sub(b[i]!, a[i + 1]!), nA, nB);
  }
  const poly = [...A2, ...B2.slice().reverse()];
  const outlinePts = poly.map((p) => [p[0], p[1], 0] as Vec3);
  const face = r.makePolygon(outlinePts);
  const flatSolid = solidOK(r.basicFaceExtrusion(face, new r.Vector([0, 0, t])));
  const outline: FlatCurve[] = poly.map((p, i) => ({ t: 'line' as const, a: p, b: poly[(i + 1) % poly.length]! }));
  let area = 0;
  for (let i = 0; i < poly.length; i++) area += cross2(poly[i]!, poly[(i + 1) % poly.length]!) / 2;
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const flat: FlatPattern = { thickness: t, kFactor: 0, outline, bends, marks: [], min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)], area: Math.abs(area), mesh: meshBody(flatSolid) };
  return { solid, flat };
}

export { D2, L2 };
export type { FaceRef };
