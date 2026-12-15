// Sheet metal: walls (flat plates with a local 2D outline) joined by bends. The model is kept next to
// the OpenCascade body so a flange can find the wall it sits on, and so the flat pattern can be laid out
// exactly: every wall knows where its local outline goes in 3D and in the flat (unfolded with the
// K-factor bend allowance BA = angle · (R + K·t)).
import type * as RT from 'replicad';
import type { EdgeRef, Vec2, Vec3 } from '../types';
import type { BendRule, BendTableRow, FlangeFeature, FlatCurve, FlatPattern } from '../featuresExtra';
import { add, add2, containsPt, cross, cross2, distSeg, dot, dot2, len2, mul, mul2, perp2, rotDir, rotPt, sub, sub2, unit, unit2 } from './vec';

type R = typeof RT;
type Shape = RT.Shape3D;

export interface Wall {
  id: string;
  /** Outline in the wall's local coordinates. */
  drawing: RT.Drawing;
  /** Local (u, v) → 3D: o3 + u·x3 + v·y3 is on face A; the material runs from face A along m3 for t. */
  o3: Vec3;
  x3: Vec3;
  y3: Vec3;
  m3: Vec3;
  /** Local (u, v) → flat: o2 + u·x2 + v·y2. */
  o2: Vec2;
  x2: Vec2;
  y2: Vec2;
  parent?: string;
  /** Edges already used by bends (local), so they are not offered as flange edges. */
  used: Array<[Vec2, Vec2]>;
}
export interface BendRec {
  parent: string;
  child: string;
  /** Bend zone in the flat (4 corners) and its centre line. */
  zone: Vec2[];
  a: Vec2;
  b: Vec2;
  angle: number;
  radius: number;
  ba: number;
  up: boolean;
}
/** A relief cut (outline in the local coordinates of a wall) that also cuts the flat pattern. */
export interface FlatCut {
  wall: string;
  d: RT.Drawing;
}
/** Bend allowance rule of a sheet (K-factor when absent). */
export interface BendRuleSpec {
  kind: BendRule;
  value: number;
  table: BendTableRow[];
}
export interface SheetModel {
  id: string;
  t: number;
  R: number;
  K: number;
  walls: Wall[];
  bends: BendRec[];
  cuts: FlatCut[];
  marks: Vec2[][];
  rule?: BendRuleSpec;
}

/**
 * Developed length of a bend (bend allowance) for a bend of `ang` radians at inside radius R.
 * K-factor: BA = θ (R + K t). BA / BD rules give the value for a 90° bend; other angles use the equivalent K-factor
 * (BD: BA90 = 2 (R + t) − BD). Bend table: rows at the nearest radius (and thickness) interpolated over the angle.
 */
export function bendAllowance(s: Pick<SheetModel, 't' | 'K' | 'rule'>, ang: number, R: number): number {
  const kBA = ang * (R + s.K * s.t);
  const rule = s.rule;
  if (!rule || rule.kind === 'k') return kBA;
  const fromBA90 = (ba90: number) => (ba90 * ang) / (Math.PI / 2);
  if (rule.kind === 'ba') return fromBA90(rule.value);
  if (rule.kind === 'bd') return Math.max(0, fromBA90(2 * (R + s.t) - rule.value));
  const deg = (ang * 180) / Math.PI;
  let rows = rule.table.filter((r) => Number.isFinite(r.angle) && Number.isFinite(r.radius) && Number.isFinite(r.ba));
  if (!rows.length) return kBA;
  const tRows = rows.filter((r) => r.thickness !== undefined && Number.isFinite(r.thickness));
  if (tRows.length) {
    const bt = tRows.reduce((b, r) => (Math.abs(r.thickness! - s.t) < Math.abs(b - s.t) ? r.thickness! : b), tRows[0]!.thickness!);
    rows = rows.filter((r) => r.thickness === undefined || Math.abs(r.thickness - bt) < 1e-9);
  }
  const br = rows.reduce((b, r) => (Math.abs(r.radius - R) < Math.abs(b - R) ? r.radius : b), rows[0]!.radius);
  const at = rows.filter((r) => Math.abs(r.radius - br) < 1e-9).sort((a, b) => a.angle - b.angle);
  if (at.length === 1) return (at[0]!.ba * deg) / at[0]!.angle;
  let i = 1;
  while (i < at.length - 1 && at[i]!.angle < deg) i++;
  const a = at[i - 1]!, b = at[i]!;
  const f = (deg - a.angle) / (b.angle - a.angle || 1);
  return a.ba + (b.ba - a.ba) * f;
}

export interface SheetCtx {
  r: R;
  solidOK: (s: Shape) => Shape;
  bodies: Shape[];
}

let wid = 0;
export const newId = () => `w${(wid++).toString(36)}`;

export const L3 = (w: Wall, p: Vec2): Vec3 => add(w.o3, add(mul(w.x3, p[0]), mul(w.y3, p[1])));
export const D3 = (w: Wall, d: Vec2): Vec3 => add(mul(w.x3, d[0]), mul(w.y3, d[1]));
export const L2 = (w: Wall, p: Vec2): Vec2 => add2(w.o2, add2(mul2(w.x2, p[0]), mul2(w.y2, p[1])));
export const D2 = (w: Wall, d: Vec2): Vec2 => add2(mul2(w.x2, d[0]), mul2(w.y2, d[1]));
export const toLocal = (w: Wall, p: Vec3): Vec2 => [dot(sub(p, w.o3), w.x3), dot(sub(p, w.o3), w.y3)];

/** Does the wall's material normal point to flat +Z? */
const flatUp = (w: Wall) => Math.sign(cross2(w.x2, w.y2)) * Math.sign(dot(w.m3, cross(w.x3, w.y3))) > 0;

export const rectDrawing = (r: R, pts: Vec2[]): RT.Drawing => {
  let pen = r.draw(pts[0]!);
  for (const p of pts.slice(1)) pen = pen.lineTo(p);
  return pen.close();
};

/** Straight segments of a drawing's outline. */
export function segmentsOf(d: RT.Drawing): Array<[Vec2, Vec2]> {
  const out: Array<[Vec2, Vec2]> = [];
  const walk = (s: unknown) => {
    if (!s || typeof s !== 'object') return;
    const o = s as { curves?: Array<{ geomType: string; firstPoint: Vec2; lastPoint: Vec2 }>; blueprints?: unknown[] };
    if (o.curves) for (const c of o.curves) if (c.geomType === 'LINE') out.push([[c.firstPoint[0], c.firstPoint[1]], [c.lastPoint[0], c.lastPoint[1]]]);
    if (o.blueprints) o.blueprints.forEach(walk);
  };
  walk((d as unknown as { innerShape: unknown }).innerShape);
  return out;
}

/** A plate: the wall outline sketched on face A, pushed through the thickness along m3. */
export function wallSolid(c: SheetCtx, w: Wall, t: number): Shape {
  const pl = new c.r.Plane(w.o3, w.x3, cross(w.x3, w.y3));
  const sk = w.drawing.sketchOnPlane(pl) as unknown as { extrude(d: number, o: object): Shape };
  return c.solidOK(sk.extrude(t, { extrusionDirection: w.m3 }));
}

/** A 2D outline (local coords of w) as a prism through the wall (slightly oversized). */
export function localPrism(c: SheetCtx, w: Wall, d: RT.Drawing, t: number): Shape {
  const pl = new c.r.Plane(sub(w.o3, mul(w.m3, 0.01)), w.x3, cross(w.x3, w.y3));
  const sk = d.sketchOnPlane(pl) as unknown as { extrude(d: number, o: object): Shape };
  return c.solidOK(sk.extrude(t + 0.02, { extrusionDirection: w.m3 }));
}

export const inside = (c: SheetCtx, p: Vec3): number => {
  for (let i = 0; i < c.bodies.length; i++) {
    try {
      if (containsPt(c.r, c.bodies[i]!, p)) return i;
    } catch { /* ignore */ }
  }
  return -1;
};

/** The wall edge under a picked model edge. */
export function matchEdge(sheet: SheetModel, ref: EdgeRef): { wall: Wall; p: Vec2; q: Vec2; d: number } | null {
  let best: { wall: Wall; p: Vec2; q: Vec2; d: number } | null = null;
  for (const w of sheet.walls) {
    for (const [p, q] of segmentsOf(w.drawing)) {
      if (len2(sub2(q, p)) < 1e-6) continue;
      // edges taken by bends are not flange edges
      const e = unit2(sub2(q, p));
      const taken = w.used.some(([a, b]) => Math.abs(cross2(e, sub2(a, p))) < 1e-5 && Math.abs(cross2(e, sub2(b, p))) < 1e-5 && Math.min(dot2(sub2(a, p), e), dot2(sub2(b, p), e)) < len2(sub2(q, p)) - 1e-5 && Math.max(dot2(sub2(a, p), e), dot2(sub2(b, p), e)) > 1e-5);
      if (taken) continue;
      const A = L3(w, p), B = L3(w, q);
      // anywhere on the edge's side face (so the pick survives thickness changes)
      const s = Math.max(0, Math.min(sheet.t, dot(sub(ref.point, A), w.m3)));
      let dd = distSeg(sub(ref.point, mul(w.m3, s)), A, B);
      if (ref.dir) dd += (1 - Math.abs(dot(unit(ref.dir), unit(sub(B, A))))) * 5;
      if (!best || dd < best.d) best = { wall: w, p, q, d: dd };
    }
  }
  return best && best.d < Math.max(0.05, sheet.t * 0.05) ? best : null;
}

export interface BendParams {
  angle: number; // radians
  radius: number;
  /** +1: bend toward the wall's material normal, −1: away from it. */
  side: number;
}

interface BendResult {
  solid: Shape;
  child: Wall;
  rec: BendRec;
}

/** One bend along the local segment a→b of wall w (outward o), and the wall that follows it (length L). */
export function bendAt(c: SheetCtx, sheet: SheetModel, w: Wall, a: Vec2, b: Vec2, o: Vec2, p: BendParams, L: number): BendResult {
  const { t } = sheet;
  const R = p.radius;
  const A3 = L3(w, a), B3 = L3(w, b);
  const e3 = unit(sub(B3, A3)), o3 = unit(D3(w, o)), m = w.m3;
  const s = mul(m, p.side);
  const axisPt = p.side > 0 ? add(A3, mul(m, t + R)) : sub(A3, mul(m, R));
  const k = unit(cross(o3, s));
  const section = c.r.makePolygon([A3, B3, add(B3, mul(m, t)), add(A3, mul(m, t))]);
  const solid = c.solidOK(c.r.revolution(section, axisPt, k, (p.angle * 180) / Math.PI));
  const width = len2(sub2(b, a));
  const ba = bendAllowance(sheet, p.angle, R);
  const ou2 = unit2(D2(w, o)), eu2 = unit2(D2(w, unit2(sub2(b, a))));
  const child: Wall = {
    id: newId(),
    drawing: rectDrawing(c.r, [[0, 0], [width, 0], [width, L], [0, L]]),
    o3: rotPt(A3, axisPt, k, p.angle),
    x3: e3,
    y3: unit(rotDir(o3, k, p.angle)),
    m3: unit(rotDir(m, k, p.angle)),
    o2: add2(L2(w, a), mul2(ou2, ba)),
    x2: eu2,
    y2: ou2,
    parent: w.id,
    used: [[[0, 0], [width, 0]]],
  };
  const fa = L2(w, a), fb = L2(w, b);
  const rec: BendRec = {
    parent: w.id,
    child: child.id,
    zone: [fa, fb, add2(fb, mul2(ou2, ba)), add2(fa, mul2(ou2, ba))],
    a: add2(fa, mul2(ou2, ba / 2)),
    b: add2(fb, mul2(ou2, ba / 2)),
    angle: (p.angle * 180) / Math.PI,
    radius: R,
    ba,
    up: (p.side > 0) === flatUp(w),
  };
  return { solid, child, rec };
}

export const cloneSheet = (s: SheetModel): SheetModel => ({ ...s, walls: s.walls.map((w) => ({ ...w, used: [...w.used] })), bends: [...s.bends], cuts: [...s.cuts], marks: [...s.marks] });

/** Outward in-plane direction of the wall edge p→q, and the body the wall belongs to. */
export function outwardOf(c: SheetCtx, sheet: SheetModel, w: Wall, p: Vec2, q: Vec2): { o: Vec2; body: number } {
  const e = unit2(sub2(q, p));
  const mid = mul2(add2(p, q), 0.5);
  const n = perp2(e);
  const delta = Math.min(0.05, len2(sub2(q, p)) / 4);
  for (const sg of [1, -1]) {
    const test = add(L3(w, add2(mid, mul2(n, -sg * delta))), mul(w.m3, sheet.t / 2));
    const bi = inside(c, test);
    if (bi >= 0) return { o: mul2(n, sg), body: bi };
  }
  throw new Error('Could not find the sheet-metal part this edge belongs to.');
}

/** Base flange from a closed outline (local = sketch coordinates). */
export function baseFlange(c: SheetCtx, id: string, d: RT.Drawing, frame: { origin: Vec3; xDir: Vec3; yDir: Vec3; normal: Vec3 }, t: number, R: number, K: number, flip: boolean, rule?: BendRuleSpec): { sheet: SheetModel; solid: Shape } {
  const m = flip ? mul(frame.normal, -1) : frame.normal;
  const w: Wall = { id: newId(), drawing: d, o3: frame.origin, x3: frame.xDir, y3: frame.yDir, m3: m, o2: [0, 0], x2: [1, 0], y2: [0, 1], used: [] };
  const sheet: SheetModel = { id, t, R, K, walls: [w], bends: [], cuts: [], marks: [], rule };
  return { sheet, solid: wallSolid(c, w, t) };
}

/** Sheet from an open chain of sketch lines: walls along the lines, bends at the corners. */
export function openSheet(c: SheetCtx, id: string, pts: Vec2[], frame: { origin: Vec3; xDir: Vec3; yDir: Vec3; normal: Vec3 }, t: number, R: number, K: number, depth: number, flip: boolean, flipDepth: boolean, rule?: BendRuleSpec): { sheet: SheetModel; solid: Shape } {
  if (pts.length < 2) throw new Error('Draw at least one line.');
  const to3 = (p: Vec2): Vec3 => add(frame.origin, add(mul(frame.xDir, p[0]), mul(frame.yDir, p[1])));
  const dirs = pts.slice(1).map((p, i) => unit2(sub2(p, pts[i]!)));
  const lens = pts.slice(1).map((p, i) => len2(sub2(p, pts[i]!)));
  const side = flip ? -1 : 1;
  const D = flipDepth ? mul(frame.normal, -1) : frame.normal;
  // corners: angle, bend side, setback on the sketch line (face A)
  const corners = dirs.slice(1).map((d, i) => {
    const prev = dirs[i]!;
    const ang = Math.atan2(cross2(prev, d), dot2(prev, d));
    if (Math.abs(ang) > (179 * Math.PI) / 180) throw new Error('A corner folds back on itself.');
    const bs = Math.sign(ang) * side;
    const sb = (bs > 0 ? R + t : R) * Math.tan(Math.abs(ang) / 2);
    return { ang: Math.abs(ang), bs, sb };
  });
  const flatLen = lens.map((l, i) => l - (i > 0 ? corners[i - 1]!.sb : 0) - (i < corners.length ? corners[i]!.sb : 0));
  flatLen.forEach((l, i) => { if (l <= 1e-6) throw new Error(`Line ${i + 1} is too short for the bend radius.`); });
  const d0 = to3([pts[0]![0] + dirs[0]![0], pts[0]![1] + dirs[0]![1]]);
  const y3 = unit(sub(d0, to3(pts[0]!)));
  // material on the left of the path (in the sketch plane), or the right when flipped
  const m = mul(unit(cross(frame.normal, y3)), side);
  const base: Wall = { id: newId(), drawing: rectDrawing(c.r, [[0, 0], [depth, 0], [depth, flatLen[0]!], [0, flatLen[0]!]]), o3: to3(pts[0]!), x3: D, y3, m3: m, o2: [0, 0], x2: [1, 0], y2: [0, 1], used: [] };
  const sheet: SheetModel = { id, t, R, K, walls: [base], bends: [], cuts: [], marks: [], rule };
  const solids: Shape[] = [wallSolid(c, base, t)];
  let w = base;
  corners.forEach((cn, i) => {
    const L = flatLen[i]!;
    const res = bendAt(c, sheet, w, [0, L], [depth, L], [0, 1], { angle: cn.ang, radius: R, side: cn.bs }, flatLen[i + 1]!);
    w.used.push([[0, L], [depth, L]]);
    sheet.walls.push(res.child);
    sheet.bends.push(res.rec);
    solids.push(res.solid, wallSolid(c, res.child, t));
    w = res.child;
  });
  let solid = solids[0]!;
  for (const s of solids.slice(1)) solid = solid.fuse(s);
  return { sheet, solid: c.solidOK(solid) };
}

export interface FlangeArgs {
  length: number;
  angle: number; // degrees
  radius: number;
  position: FlangeFeature['position'];
  flip: boolean;
  inset0: number;
  inset1: number;
  relief: FlangeFeature['relief'];
  reliefWidth: number;
  reliefDepth: number;
  corner: FlangeFeature['corner'];
  cornerSize: number;
  /** Hems: allow bends past 180° (tear-drop, rolled) and a zero-length leg. */
  allowOver?: boolean;
}

/** Edge flange on a picked edge. Returns the new model and replaces the part in c.bodies. */
export function addFlange(c: SheetCtx, sheet0: SheetModel, ref: EdgeRef, a: FlangeArgs): SheetModel {
  const hit = matchEdge(sheet0, ref);
  if (!hit) throw new Error('Pick a free edge of a sheet-metal wall (not a bend or thickness edge).');
  const sheet = cloneSheet(sheet0);
  const w = sheet.walls.find((x) => x.id === hit.wall.id)!;
  const { t } = sheet;
  const R = Math.max(a.radius, 0.01);
  const th = (a.angle * Math.PI) / 180;
  if (a.allowOver ? !(th > 0 && th < 2 * Math.PI - 0.01) : !(th > 0 && th <= Math.PI + 1e-9)) throw new Error(a.allowOver ? 'The hem angle must be below 360°.' : 'The angle must be between 0 and 180°.');
  if (a.allowOver ? !(a.length >= 0) : !(a.length > 0)) throw new Error('The length must be above zero.');
  const { o, body } = outwardOf(c, sheet, w, hit.p, hit.q);
  const e = unit2(sub2(hit.q, hit.p));
  const full = len2(sub2(hit.q, hit.p));
  const tanh = th <= Math.PI / 2 ? Math.tan(th / 2) : 1;
  const sb = a.position === 'materialInside' ? (R + t) * tanh : a.position === 'materialOutside' ? R * tanh : 0;
  // corner relief where this edge meets another bend at its ends
  const nearUsed = (pt: Vec2) => w.used.some(([u, v]) => len2(sub2(u, pt)) < 1e-4 || len2(sub2(v, pt)) < 1e-4) || sheet.bends.some((b) => b.parent === w.id && [b.zone[0]!, b.zone[1]!].some((z) => len2(sub2(z, L2(w, pt))) < 1e-4));
  const cs = a.corner !== 'none' ? (a.cornerSize > 0 ? a.cornerSize : R + t) : 0;
  const cornerAt: Vec2[] = [];
  let i0 = a.inset0, i1 = a.inset1;
  if (cs > 0) {
    if (nearUsed(hit.p)) { cornerAt.push(hit.p); i0 = Math.max(i0, cs / 2); }
    if (nearUsed(hit.q)) { cornerAt.push(hit.q); i1 = Math.max(i1, cs / 2); }
  }
  if (full - i0 - i1 <= 1e-6) throw new Error('The insets are longer than the edge.');
  const pa = add2(hit.p, mul2(e, i0)), pb = sub2(hit.q, mul2(e, i1));
  const ta = sub2(pa, mul2(o, sb)), tb = sub2(pb, mul2(o, sb));
  const cut2: RT.Drawing[] = [];
  const eps = 1e-3;
  if (sb > 0) {
    // run past corners (no inset) so the strip does not share edges with the outline
    const xa = i0 > 1e-6 ? pa : sub2(pa, mul2(e, eps)), xb = i1 > 1e-6 ? pb : add2(pb, mul2(e, eps));
    cut2.push(rectDrawing(c.r, [sub2(xa, mul2(o, sb)), sub2(xb, mul2(o, sb)), add2(xb, mul2(o, eps)), add2(xa, mul2(o, eps))]));
  }
  // bend relief at ends pulled in from the corners
  if (a.relief !== 'none') {
    const rw = a.reliefWidth > 0 ? a.reliefWidth : t;
    const rd = sb + (a.reliefDepth > 0 ? a.reliefDepth : R + t);
    const relief = (at: Vec2, dir: number) => {
      const p0 = at, p1 = add2(at, mul2(e, dir * rw));
      const d0 = add2(p0, mul2(o, eps)), d1 = add2(p1, mul2(o, eps));
      const depth = a.relief === 'obround' ? rd - rw / 2 : rd;
      // tear relief: the material is ripped (a kerf-wide slit) instead of cut away
      if (a.relief === 'tear') {
        const k = 0.05;
        const q0 = p0, q1 = add2(p0, mul2(e, dir * k));
        cut2.push(rectDrawing(c.r, [add2(q0, mul2(o, eps)), add2(q1, mul2(o, eps)), sub2(q1, mul2(o, rd)), sub2(q0, mul2(o, rd))]));
        return;
      }
      let d = rectDrawing(c.r, [d0, d1, sub2(p1, mul2(o, depth)), sub2(p0, mul2(o, depth))]);
      if (a.relief === 'obround') {
        const cc = sub2(add2(p0, mul2(e, (dir * rw) / 2)), mul2(o, depth));
        d = d.fuse(c.r.drawCircle(rw / 2).translate(cc[0], cc[1]));
      }
      cut2.push(d);
    };
    if (i0 > 1e-6 && !cornerAt.includes(hit.p)) relief(pa, -1);
    if (i1 > 1e-6 && !cornerAt.includes(hit.q)) relief(pb, 1);
  }
  for (const pt of cornerAt) {
    const d = cornerReliefDrawing(c.r, a.corner, pt, cs, e, o);
    cut2.push(d);
    sheet.cuts.push({ wall: w.id, d });
  }
  let part = c.bodies[body]!;
  for (const d of cut2) {
    w.drawing = w.drawing.cut(d);
    part = part.cut(localPrism(c, w, d, t));
  }
  const leg = a.length > 1e-6;
  const res = bendAt(c, sheet, w, ta, tb, o, { angle: th, radius: R, side: a.flip ? -1 : 1 }, leg ? a.length : 1);
  w.used.push([ta, tb]);
  if (leg) sheet.walls.push(res.child);
  sheet.bends.push(res.rec);
  part = part.fuse(res.solid);
  if (leg) part = part.fuse(wallSolid(c, res.child, t));
  try { part = part.simplify(); } catch { /* keep */ }
  c.bodies[body] = c.solidOK(part);
  return sheet;
}

/** Jog: the part of wall w beyond the line p→q (local) is offset by two opposite bends. */
export function addJog(c: SheetCtx, sheet0: SheetModel, line: [Vec3, Vec3], offset: number, angleDeg: number, flipSide: boolean, flip: boolean): SheetModel {
  const { t, R } = sheet0;
  const mid3 = mul(add(line[0], line[1]), 0.5);
  // the wall whose face the line lies on
  let w0: Wall | null = null;
  for (const w of sheet0.walls) {
    const d = dot(sub(mid3, w.o3), w.m3);
    if (Math.abs(d) > 1e-3 && Math.abs(d - t) > 1e-3) continue;
    const body = inside(c, add(mid3, mul(w.m3, t / 2 - d)));
    if (body < 0) continue;
    const lp = toLocal(w, mid3);
    const bb = w.drawing.boundingBox.bounds;
    if (lp[0] < bb[0][0] - 1e-6 || lp[0] > bb[1][0] + 1e-6 || lp[1] < bb[0][1] - 1e-6 || lp[1] > bb[1][1] + 1e-6) continue;
    w0 = w;
    break;
  }
  if (!w0) throw new Error('Sketch the jog line on a face of a sheet-metal wall.');
  const sheet = cloneSheet(sheet0);
  const w = sheet.walls.find((x) => x.id === w0!.id)!;
  const p = toLocal(w, line[0]), q = toLocal(w, line[1]);
  const e = unit2(sub2(q, p));
  const o = mul2(perp2(e), flipSide ? -1 : 1);
  const th = (angleDeg * Math.PI) / 180;
  if (!(th > 0.01 && th < Math.PI - 0.01)) throw new Error('The jog angle must be between 0 and 180°.');
  const BIG = 1e5;
  const half = (sg: number) => rectDrawing(c.r, [add2(p, mul2(e, -BIG)), add2(p, mul2(e, BIG)), add2(add2(p, mul2(e, BIG)), mul2(o, sg * BIG)), add2(add2(p, mul2(e, -BIG)), mul2(o, sg * BIG))]);
  // where the line crosses the wall
  const chord = w.drawing.intersect(rectDrawing(c.r, [add2(add2(p, mul2(e, -BIG)), mul2(o, -1e-3)), add2(add2(p, mul2(e, BIG)), mul2(o, -1e-3)), add2(add2(p, mul2(e, BIG)), mul2(o, 1e-3)), add2(add2(p, mul2(e, -BIG)), mul2(o, 1e-3))]));
  const cb = chord.boundingBox.bounds;
  const corners: Vec2[] = [[cb[0][0], cb[0][1]], [cb[1][0], cb[0][1]], [cb[1][0], cb[1][1]], [cb[0][0], cb[1][1]]];
  const ts = corners.map((x) => dot2(sub2(x, p), e));
  const a = add2(p, mul2(e, Math.min(...ts))), b = add2(p, mul2(e, Math.max(...ts)));
  // other walls must not straddle the jog plane
  const n3 = unit(D3(w, o));
  const P3 = L3(w, p);
  for (const x of sheet.walls) {
    if (x.id === w.id) continue;
    const bb = x.drawing.boundingBox.bounds;
    const sides = new Set<number>();
    for (const u of [bb[0][0], bb[1][0]]) for (const v of [bb[0][1], bb[1][1]]) for (const off of [0, t]) {
      const dd = dot(sub(add(L3(x, [u, v]), mul(x.m3, off)), P3), n3);
      if (Math.abs(dd) > 1e-4) sides.add(Math.sign(dd));
    }
    if (sides.size > 1) throw new Error('The jog line crosses another flange; jog walls without side flanges.');
  }
  const side = flip ? -1 : 1;
  // first bend with a zero-length middle wall, to find the offset it already gives
  const probe = bendAt(c, sheet, w, a, b, o, { angle: th, radius: R, side }, 1);
  const mw = probe.child;
  const second = (h: number) => {
    const E: Vec2 = [0, h];
    const res = bendAt(c, sheet, mw, E, [len2(sub2(b, a)), h], [0, 1], { angle: th, radius: R, side: -side }, 1);
    return res;
  };
  const d0 = sub(second(0).child.o3, L3(w, a));
  const om = dot(mw.y3, w.m3);
  const h = (side * offset - dot(d0, w.m3)) / om;
  if (!(h >= -1e-9)) throw new Error(`The offset is too small for this radius and thickness (minimum ${(Math.abs(dot(d0, w.m3)) + 1e-3).toFixed(2)} mm).`);
  const hh = Math.max(h, 0);
  mw.drawing = rectDrawing(c.r, [[0, 0], [len2(sub2(b, a)), 0], [len2(sub2(b, a)), Math.max(hh, 1e-4)], [0, Math.max(hh, 1e-4)]]);
  const b2 = second(hh);
  const delta = sub(b2.child.o3, L3(w, a));
  const shift2 = mul2(unit2(D2(w, o)), probe.rec.ba + hh + b2.rec.ba);
  // split the part at the line: the far side moves
  const bi = inside(c, add(L3(w, mul2(add2(a, b), 0.5)), add(mul(w.m3, t / 2), mul(n3, -1e-3))));
  if (bi < 0) throw new Error('Could not find the sheet-metal part under the jog line.');
  const plane = new c.r.Plane(P3, unit(D3(w, e)), n3);
  const split = c.bodies[bi]!.split(plane) as unknown as { positive: Shape | null; negative: Shape | null };
  if (!split.positive || !split.negative) throw new Error('The jog line must cross the wall.');
  let part = split.negative.fuse(split.positive.translate(delta));
  part = part.fuse(probe.solid);
  if (hh > 1e-6) part = part.fuse(wallSolid(c, mw, t));
  part = part.fuse(b2.solid);
  try { part = part.simplify(); } catch { /* keep */ }
  c.bodies[bi] = c.solidOK(part);
  // model: the wall splits; the far side (and everything hanging off it) moves
  const moved: Wall = { ...w, id: newId(), drawing: w.drawing.intersect(half(1)), o3: add(w.o3, delta), o2: add2(w.o2, shift2), used: [] };
  w.drawing = w.drawing.intersect(half(-1));
  const onMoving = (pt: Vec2) => dot2(sub2(pt, p), o) > 1e-6;
  moved.used = w.used.filter(([u, v]) => onMoving(mul2(add2(u, v), 0.5)));
  w.used = w.used.filter(([u, v]) => !onMoving(mul2(add2(u, v), 0.5)));
  w.used.push([a, b]);
  moved.used.push([a, b]);
  // the far end of the second bend is the moved wall's line a→b
  const second0 = b2.child;
  void second0;
  mw.used.push([[0, 0], [len2(sub2(b, a)), 0]], [[0, hh], [len2(sub2(b, a)), hh]]);
  const subtree = new Set<string>();
  const bendsOf = (id: string) => sheet.bends.filter((x) => x.parent === id);
  for (const bd of bendsOf(w.id)) {
    const ch = sheet.walls.find((x) => x.id === bd.child);
    if (!ch) continue;
    // a bend hanging off the moving side
    const mid = toLocal(w, ch.o3);
    if (onMoving(mid)) { subtree.add(ch.id); ch.parent = moved.id; bd.parent = moved.id; }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const x of sheet.walls) if (x.parent && subtree.has(x.parent) && !subtree.has(x.id)) { subtree.add(x.id); grew = true; }
  }
  for (const x of sheet.walls) if (subtree.has(x.id)) { x.o3 = add(x.o3, delta); x.o2 = add2(x.o2, shift2); }
  sheet.bends = sheet.bends.map((bd) => (subtree.has(bd.child) ? { ...bd, zone: bd.zone.map((z) => add2(z, shift2)), a: add2(bd.a, shift2), b: add2(bd.b, shift2) } : bd));
  mw.parent = w.id;
  probe.rec.child = mw.id;
  b2.rec.parent = mw.id;
  b2.rec.child = moved.id;
  moved.parent = mw.id;
  sheet.walls.push(mw, moved);
  sheet.bends.push(probe.rec, b2.rec);
  return sheet;
}

/** Records a formed-feature outline (louver) on the flat, when the point lies on a wall face. */
export function markOnSheet(sheet: SheetModel, pts3: Vec3[]): SheetModel | null {
  const c = mul(pts3.reduce((s, p) => add(s, p), [0, 0, 0] as Vec3), 1 / pts3.length);
  for (const w of sheet.walls) {
    const d = dot(sub(c, w.o3), w.m3);
    if (Math.abs(d) > 1e-3 && Math.abs(d - sheet.t) > 1e-3) continue;
    const lp = toLocal(w, c);
    const bb = w.drawing.boundingBox.bounds;
    if (lp[0] < bb[0][0] - 1e-6 || lp[0] > bb[1][0] + 1e-6 || lp[1] < bb[0][1] - 1e-6 || lp[1] > bb[1][1] + 1e-6) continue;
    return { ...sheet, marks: [...sheet.marks, pts3.map((p) => L2(w, toLocal(w, p)))] };
  }
  return null;
}

/** Projects 2D cut/hole drawings from a sketch frame onto any parallel wall intersected by `[cMin, cMax]` along `cutDir`. */
export function cutOnSheet(
  sheet: SheetModel,
  cutFrame: { origin: Vec3; xDir: Vec3; yDir: Vec3; normal: Vec3 },
  cutDir: Vec3,
  cMin: number,
  cMax: number,
  drawings: RT.Drawing[],
): SheetModel | null {
  if (!drawings.length) return null;
  const loCut = Math.min(cMin, cMax);
  const hiCut = Math.max(cMin, cMax);
  const added: FlatCut[] = [];
  for (const w of sheet.walls) {
    // Cut must run roughly perpendicular to the wall plane (sketch parallel to wall)
    if (Math.abs(dot(cutDir, w.m3)) < 0.99 || Math.abs(dot(cutFrame.normal, w.m3)) < 0.99) continue;
    const sA = dot(sub(w.o3, cutFrame.origin), cutDir);
    const sB = dot(sub(add(w.o3, mul(w.m3, sheet.t)), cutFrame.origin), cutDir);
    const wMin = Math.min(sA, sB);
    const wMax = Math.max(sA, sB);
    if (hiCut <= wMin + 1e-4 || loCut >= wMax - 1e-4) continue;

    // Affine rigid map from cutFrame (x, y) to wall local (u, v)
    const relO = sub(cutFrame.origin, w.o3);
    const u0 = dot(relO, w.x3), v0 = dot(relO, w.y3);
    const ax = dot(cutFrame.xDir, w.x3), ay = dot(cutFrame.xDir, w.y3);
    const bx = dot(cutFrame.yDir, w.x3), by = dot(cutFrame.yDir, w.y3);
    const det = ax * by - ay * bx;
    const angDeg = (Math.atan2(ay, ax) * 180) / Math.PI;
    const wb = w.drawing.boundingBox.bounds;

    for (const d0 of drawings) {
      let d = d0.clone();
      if (det < 0) d = d.mirror([1, 0], [0, 0], 'plane');
      if (Math.abs(angDeg) > 1e-9) d = d.rotate(angDeg, [0, 0]);
      if (Math.abs(u0) > 1e-9 || Math.abs(v0) > 1e-9) d = d.translate(u0, v0);
      const db = d.boundingBox.bounds;
      if (db[1][0] < wb[0][0] - 1e-3 || db[0][0] > wb[1][0] + 1e-3 || db[1][1] < wb[0][1] - 1e-3 || db[0][1] > wb[1][1] + 1e-3) continue;
      added.push({ wall: w.id, d });
    }
  }
  if (!added.length) return null;
  const next = cloneSheet(sheet);
  next.cuts.push(...added);
  return next;
}

/** The unfolded part: walls and bend zones laid flat (thickness t, top face at z = t). */
export function flatPattern(c: Pick<SheetCtx, 'r' | 'solidOK'>, sheet: SheetModel, meshBody: (s: Shape) => FlatPattern['mesh']): FlatPattern {
  const { r } = c;
  const { t } = sheet;
  const pieces: Shape[] = [];
  for (const w of sheet.walls) {
    const sz = Math.sign(cross2(w.x2, w.y2)) || 1;
    const sk = w.drawing.sketchOnPlane(new r.Plane([w.o2[0], w.o2[1], 0], [w.x2[0], w.x2[1], 0], [0, 0, sz])) as unknown as { extrude(d: number, o: object): Shape };
    pieces.push(c.solidOK(sk.extrude(t, { extrusionDirection: [0, 0, 1] })));
  }
  for (const b of sheet.bends) {
    if (b.ba < 1e-6) continue;
    const f = r.makePolygon(b.zone.map((z) => [z[0], z[1], 0] as Vec3));
    pieces.push(c.solidOK(r.basicFaceExtrusion(f, new r.Vector([0, 0, t]))));
  }
  let flat = pieces[0]!;
  for (const p of pieces.slice(1)) flat = flat.fuse(p);
  for (const k of sheet.cuts) {
    const w = sheet.walls.find((x) => x.id === k.wall);
    if (!w) continue;
    const sz = Math.sign(cross2(w.x2, w.y2)) || 1;
    const sk = k.d.sketchOnPlane(new r.Plane([w.o2[0], w.o2[1], -1], [w.x2[0], w.x2[1], 0], [0, 0, sz])) as unknown as { extrude(d: number, o: object): Shape };
    flat = flat.cut(c.solidOK(sk.extrude(t + 2, { extrusionDirection: [0, 0, 1] })));
  }
  try { flat = flat.simplify(); } catch { /* keep */ }
  flat = c.solidOK(flat);
  const outline: FlatCurve[] = [];
  let area = 0;
  for (const f of flat.faces) {
    let n: Vec3;
    try { n = f.normalAt().toTuple() as Vec3; } catch { continue; }
    if (n[2] < 0.99 || Math.abs(f.center.z - t) > 1e-4) continue;
    area += r.measureArea(f);
    for (const ed of f.edges) outline.push(curveOf(ed));
  }
  const bb = flat.boundingBox.bounds;
  return {
    thickness: t,
    kFactor: sheet.K,
    outline,
    bends: sheet.bends.map((b) => ({ a: b.a, b: b.b, angle: b.angle, radius: b.radius, ba: b.ba, up: b.up })),
    marks: sheet.marks,
    min: [bb[0][0], bb[0][1]],
    max: [bb[1][0], bb[1][1]],
    area,
    mesh: meshBody(flat),
  };
}

function curveOf(ed: RT.Edge): FlatCurve {
  const P = (u: number): Vec2 => {
    const v = ed.pointAt(u).toTuple();
    return [v[0]!, v[1]!];
  };
  if (ed.geomType === 'LINE') return { t: 'line', a: P(0), b: P(1) };
  if (ed.geomType === 'CIRCLE') {
    const p0 = P(0), pm = P(0.5), p1 = P(1);
    const pq = P(0.25);
    const [A, B, C] = len2(sub2(p0, p1)) < 1e-6 ? [p0, pq, pm] : [p0, pm, p1];
    const d = 2 * (A[0] * (B[1] - C[1]) + B[0] * (C[1] - A[1]) + C[0] * (A[1] - B[1]));
    if (Math.abs(d) > 1e-12) {
      const s = (p: Vec2) => p[0] * p[0] + p[1] * p[1];
      const cx = (s(A) * (B[1] - C[1]) + s(B) * (C[1] - A[1]) + s(C) * (A[1] - B[1])) / d;
      const cy = (s(A) * (C[0] - B[0]) + s(B) * (A[0] - C[0]) + s(C) * (B[0] - A[0])) / d;
      const cc: Vec2 = [cx, cy];
      const rr = len2(sub2(A, cc));
      if (len2(sub2(p0, p1)) < 1e-6) return { t: 'arc', c: cc, r: rr, a0: 0, a1: 360 };
      let a0 = (Math.atan2(p0[1] - cy, p0[0] - cx) * 180) / Math.PI, a1 = (Math.atan2(p1[1] - cy, p1[0] - cx) * 180) / Math.PI;
      // ARCs run counter-clockwise: swap when the edge runs the other way
      if (cross2(sub2(pm, p0), sub2(p1, pm)) < 0) [a0, a1] = [a1, a0];
      return { t: 'arc', c: cc, r: rr, a0, a1 };
    }
  }
  const pts: Vec2[] = [];
  for (let i = 0; i <= 24; i++) pts.push(P(i / 24));
  return { t: 'poly', pts };
}

/** Corner relief outline (wall-local) at a corner point: square, round (circular), obround (slot along the diagonal) or tear (two kerf slits along the bend lines). */
export function cornerReliefDrawing(r: R, kind: FlangeFeature['corner'], pt: Vec2, cs: number, e: Vec2, o: Vec2): RT.Drawing {
  if (kind === 'round') return r.drawCircle(cs / 2).translate(pt[0], pt[1]);
  if (kind === 'obround') {
    const d = unit2(add2(e, mul2(o, -1)));
    const n = perp2(d);
    const h = cs / 4;
    const a = add2(pt, mul2(d, -cs / 2 + h)), b = add2(pt, mul2(d, cs / 2 - h));
    return rectDrawing(r, [add2(a, mul2(n, -h)), add2(b, mul2(n, -h)), add2(b, mul2(n, h)), add2(a, mul2(n, h))]).fuse(r.drawCircle(h).translate(a[0], a[1])).fuse(r.drawCircle(h).translate(b[0], b[1]));
  }
  if (kind === 'tear') {
    const k = 0.05;
    const s1 = rectDrawing(r, [add2(pt, mul2(e, -cs / 2)), add2(pt, mul2(e, cs / 2)), add2(add2(pt, mul2(e, cs / 2)), mul2(o, -k)), add2(add2(pt, mul2(e, -cs / 2)), mul2(o, -k))]);
    const s2 = rectDrawing(r, [add2(pt, mul2(o, -cs / 2)), add2(pt, mul2(o, cs / 2)), add2(add2(pt, mul2(o, cs / 2)), mul2(e, k)), add2(add2(pt, mul2(o, -cs / 2)), mul2(e, k))]);
    return s1.fuse(s2);
  }
  return rectDrawing(r, [[pt[0] - cs / 2, pt[1] - cs / 2], [pt[0] + cs / 2, pt[1] - cs / 2], [pt[0] + cs / 2, pt[1] + cs / 2], [pt[0] - cs / 2, pt[1] + cs / 2]]);
}
