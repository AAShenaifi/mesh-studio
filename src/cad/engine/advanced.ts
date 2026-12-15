// Advanced features (run by build.ts): sheet metal, louver, rib, split / boolean, helix / coil, draft,
// surfacing and direct editing, script. Everything is real OpenCascade geometry.
import type * as RT from 'replicad';
import type { BodyMesh, EdgeRef, FaceRef, Feature, PlaneRef, SkEntity, Vec2, Vec3 } from '../types';
import type { ExtraFeature, FeatureInfo, FlatPattern } from '../featuresExtra';
import type { Region } from '../sketch/regions';
import { addFlange, addJog, baseFlange, flatPattern, markOnSheet, openSheet, type BendRuleSpec, type SheetCtx, type SheetModel } from './sheet';
import { convertToSheet, formTool, loftedBend, miterFlange, ripAlongEdge, sketchedBend } from './sheet2';
import { runScript } from './script';
import { add, containsPt, cross, dot, len, mul, sub, tup, unit } from './vec';

type R = typeof RT;
type Shape = RT.Shape3D;

export interface Frame {
  origin: Vec3;
  xDir: Vec3;
  yDir: Vec3;
  normal: Vec3;
}

export interface XCtx {
  r: R;
  ev: (e: string | number | undefined, d?: number) => number;
  values: Record<string, number>;
  bodies: Shape[];
  setBodies: (b: Shape[]) => void;
  surfaces: Shape[];
  setSurfaces: (s: Shape[]) => void;
  frames: Map<string, Frame>;
  regionsOf: Map<string, Region[]>;
  solved: Record<string, { entities: SkEntity[] }>;
  curves: Map<string, RT.Wire>;
  curvePts: Record<string, Float32Array>;
  sheets: Map<string, SheetModel>;
  /** Flat patterns that do not come from a sheet model (lofted bends). */
  flats: Record<string, FlatPattern>;
  info: Record<string, FeatureInfo>;
  findFace: (ref: FaceRef) => RT.Face | null;
  findEdge: (ref: EdgeRef) => RT.Edge | null;
  frameOf: (p: PlaneRef) => Frame;
  rPlane: (f: Frame) => RT.Plane;
  selectedRegions: (sketchId: string, picks?: number[]) => Region[];
  regionDrawing: (reg: Region) => RT.Drawing;
  solidOK: (s: Shape) => Shape;
  fuseAll: (s: Shape[]) => Shape;
  bbDiag: () => number;
  apply: (tool: Shape, mode: string, id: string) => void;
  meshBody: (s: Shape) => BodyMesh;
}

export const EXTRA_TYPES = new Set<string>(['sheetmetal', 'flange', 'hem', 'jog', 'louver', 'rip', 'sketchBend', 'miterFlange', 'formed', 'convertSheet', 'loftedBend', 'rib', 'split', 'boolean', 'transformBody', 'helix', 'coil', 'draft', 'wrap', 'offsetSurface', 'thicken', 'fillSurface', 'ruledSurface', 'extendSurface', 'deleteFace', 'fillGaps', 'replaceFace', 'moveFace', 'script']);

const toWorld = (f: Frame, p: Vec2): Vec3 => add(f.origin, add(mul(f.xDir, p[0]), mul(f.yDir, p[1])));

/** Lines / arcs of a sketch (solved), as 3D edges. */
export function sketchEdges(c: XCtx, id: string): RT.Edge[] {
  const fr = c.frames.get(id);
  const ents = c.solved[id]?.entities ?? [];
  if (!fr) throw new Error('Pick a path sketch.');
  const pts = new Map(ents.filter((e) => e.t === 'point').map((e) => [e.id, e as { x: number; y: number }]));
  const out: RT.Edge[] = [];
  for (const e of ents) {
    if (e.t === 'line' && !e.construction) out.push(c.r.makeLine(toWorld(fr, [pts.get(e.a)!.x, pts.get(e.a)!.y]), toWorld(fr, [pts.get(e.b)!.x, pts.get(e.b)!.y])));
    if (e.t === 'arc' && !e.construction) {
      const cc = pts.get(e.c)!, a = pts.get(e.a)!, b = pts.get(e.b)!;
      const rr = Math.hypot(a.x - cc.x, a.y - cc.y);
      const a0 = Math.atan2(a.y - cc.y, a.x - cc.x);
      let sw = Math.atan2(b.y - cc.y, b.x - cc.x) - a0;
      while (sw <= 0) sw += Math.PI * 2;
      out.push(c.r.makeThreePointArc(toWorld(fr, [a.x, a.y]), toWorld(fr, [cc.x + rr * Math.cos(a0 + sw / 2), cc.y + rr * Math.sin(a0 + sw / 2)]), toWorld(fr, [b.x, b.y])));
    }
    if (e.t === 'circle' && !e.construction) {
      const cc = pts.get(e.c)!;
      out.push(c.r.makeCircle(e.r, toWorld(fr, [cc.x, cc.y]), fr.normal));
    }
  }
  return out;
}

/** A path (sketch lines / arcs or a helix) as one wire. */
export function pathWire(c: XCtx, id: string): RT.Wire {
  const curve = c.curves.get(id);
  if (curve) return curve;
  const edges = sketchEdges(c, id);
  if (!edges.length) throw new Error('The path sketch needs lines or arcs.');
  return c.r.assembleWire(edges);
}

/** Arc-length samples of a wire: points, tangents, cumulative length. */
export function sampleWire(w: RT.Wire, n = 400) {
  const pts: Vec3[] = [];
  for (let i = 0; i <= n; i++) pts.push(tup(w.pointAt(i / n)));
  const cum = [0];
  for (let i = 1; i <= n; i++) cum.push(cum[i - 1]! + len(sub(pts[i]!, pts[i - 1]!)));
  const at = (s: number): { p: Vec3; t: Vec3 } => {
    const L = cum[n]!;
    const x = Math.max(0, Math.min(L, s));
    let i = 1;
    while (i < n && cum[i]! < x) i++;
    const f = (x - cum[i - 1]!) / Math.max(1e-12, cum[i]! - cum[i - 1]!);
    const a = pts[i - 1]!, b = pts[i]!;
    return { p: add(a, mul(sub(b, a), f)), t: unit(sub(b, a)) };
  };
  return { pts, length: cum[n]!, at };
}

const sketchPoints = (c: XCtx, id: string): Vec2[] => {
  const ents = c.solved[id]?.entities ?? [];
  const used = new Set<string>();
  for (const e of ents) if (e.t === 'line') { used.add(e.a); used.add(e.b); } else if (e.t === 'arc') { used.add(e.a); used.add(e.b); used.add(e.c); } else if (e.t === 'circle') used.add(e.c);
  return ents.filter((e) => e.t === 'point' && !used.has(e.id)).map((e) => [(e as { x: number }).x, (e as { y: number }).y] as Vec2);
};
const sketchLines = (c: XCtx, id: string): Array<[Vec2, Vec2]> => {
  const ents = c.solved[id]?.entities ?? [];
  const pts = new Map(ents.filter((e) => e.t === 'point').map((e) => [e.id, [(e as { x: number }).x, (e as { y: number }).y] as Vec2]));
  return ents.filter((e): e is Extract<SkEntity, { t: 'line' }> => e.t === 'line' && !e.construction).map((e) => [pts.get(e.a)!, pts.get(e.b)!]);
};

/** Index of the solid containing p (or −1). */
const bodyAt = (c: XCtx, p: Vec3, list: Shape[] = c.bodies): number => {
  for (let i = 0; i < list.length; i++) {
    try {
      if (containsPt(c.r, list[i]!, p)) return i;
    } catch { /* ignore */ }
  }
  return -1;
};
/** Solids of a shape (a compound of pieces). */
const solidsOf = (s: Shape | null | undefined): Shape[] => (s ? ((s as unknown as { solids: Shape[] }).solids.length ? (s as unknown as { solids: Shape[] }).solids : [s]) : []);

/** Which body (or surface) owns a face. */
function ownerOf(c: XCtx, f: RT.Face): { list: 'bodies' | 'surfaces'; index: number } | null {
  for (let i = 0; i < c.bodies.length; i++) if (c.bodies[i]!.faces.some((x) => x.isSame(f))) return { list: 'bodies', index: i };
  for (let i = 0; i < c.surfaces.length; i++) if (c.surfaces[i]!.faces.some((x) => x.isSame(f))) return { list: 'surfaces', index: i };
  return null;
}

function sew(c: XCtx, shapes: Array<{ wrapped: unknown }>, tol = 1e-4) {
  const oc = c.r.getOC() as unknown as Record<string, new (...a: unknown[]) => Record<string, (...a: unknown[]) => unknown>>;
  const sw = new oc.BRepBuilderAPI_Sewing!(tol, true, true, true, false);
  for (const s of shapes) sw.Add!(s.wrapped);
  sw.Perform!();
  const shape = c.r.cast(sw.SewedShape!() as never) as unknown as Shape;
  const free: RT.Edge[] = [];
  const n = sw.NbFreeEdges!() as number;
  for (let i = 1; i <= n; i++) free.push(c.r.cast(sw.FreeEdge!(i) as never) as unknown as RT.Edge);
  return { shape, free };
}

/** A filled (N-sided) surface over a closed loop of edges. */
function fillLoop(c: XCtx, edges: RT.Edge[]): RT.Face {
  const oc = c.r.getOC() as unknown as Record<string, unknown> & { GeomAbs_Shape: { GeomAbs_C0: unknown } };
  const Fill = oc.BRepOffsetAPI_MakeFilling as new (...a: unknown[]) => { Add(...a: unknown[]): number; Build(): void; IsDone(): boolean; Shape(): unknown };
  const mk = new Fill(3, 15, 2, false, 1e-5, 1e-4, 1e-2, 0.1, 8, 9);
  for (const e of edges) mk.Add(e.wrapped, oc.GeomAbs_Shape.GeomAbs_C0, true);
  mk.Build();
  if (!mk.IsDone()) throw new Error('Could not fill this boundary.');
  return c.r.cast(mk.Shape() as never) as unknown as RT.Face;
}

/** Groups loose edges into closed loops by shared end points. */
function loopsOf(edges: RT.Edge[]): RT.Edge[][] {
  const ends = edges.map((e) => [tup(e.pointAt(0)), tup(e.pointAt(1))] as const);
  const parent = edges.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
    const close = ends[i]!.some((a) => ends[j]!.some((b) => len(sub(a, b)) < 1e-4));
    if (close) parent[find(i)] = find(j);
  }
  const groups = new Map<number, RT.Edge[]>();
  edges.forEach((e, i) => { const k = find(i); groups.set(k, [...(groups.get(k) ?? []), e]); });
  return [...groups.values()];
}

function thickFace(c: XCtx, f: { wrapped: unknown }, t: number): Shape {
  const oc = c.r.getOC() as unknown as Record<string, new () => { MakeThickSolidBySimple(s: unknown, t: number): void; Shape(): unknown }>;
  const mk = new oc.BRepOffsetAPI_MakeThickSolid!();
  mk.MakeThickSolidBySimple(f.wrapped, t);
  return c.solidOK(c.r.cast(mk.Shape() as never) as unknown as Shape);
}

function splitWith(c: XCtx, target: Shape, tool: { wrapped: unknown }): Shape[] {
  const oc = c.r.getOC() as unknown as Record<string, new () => Record<string, (...a: unknown[]) => unknown>>;
  const A = new oc.NCollection_List_TopoDS_Shape!();
  A.Append!(target.wrapped);
  const T = new oc.NCollection_List_TopoDS_Shape!();
  T.Append!(tool.wrapped);
  const sp = new oc.BRepAlgoAPI_Splitter!();
  sp.SetArguments!(A);
  sp.SetTools!(T);
  sp.Build!();
  if (sp.HasErrors!()) throw new Error('Could not split with this tool.');
  return solidsOf(c.r.cast(sp.Shape!() as never) as unknown as Shape);
}

/** Points of a (tapered, variable-pitch) helix. */
function helixPoints(o: Vec3, x: Vec3, y: Vec3, n: Vec3, radius: number, turns: number, pitchAt: (turn: number) => number, taper: number, left: boolean, start: number): { pts: Vec3[]; height: number } {
  const N = Math.max(24, Math.ceil(turns * 36));
  const pts: Vec3[] = [];
  let z = 0;
  const tt = Math.tan((taper * Math.PI) / 180);
  for (let i = 0; i <= N; i++) {
    const tu = (turns * i) / N;
    if (i > 0) z += pitchAt(tu - turns / N / 2) * (turns / N);
    const a = start + 2 * Math.PI * tu * (left ? -1 : 1);
    const rr = radius + z * tt;
    if (rr <= 0) throw new Error('The taper makes the radius shrink to zero.');
    pts.push(add(add(o, mul(n, z)), add(mul(x, rr * Math.cos(a)), mul(y, rr * Math.sin(a)))));
  }
  return { pts, height: z };
}

interface HelixArgs { plane: PlaneRef; cx: string; cy: string; radius: string; pitch: string; turns: string; taper: string; leftHand?: boolean; start: string }
function buildHelix(c: XCtx, f: HelixArgs, closedTurns = 0, wire = 0): { wire: RT.Wire; pts: Vec3[]; axis: { o: Vec3; n: Vec3; height: number }; frame: Frame } {
  const fr = c.frameOf(f.plane);
  const o = toWorld(fr, [c.ev(f.cx, 0), c.ev(f.cy, 0)]);
  const R0 = c.ev(f.radius);
  const p = c.ev(f.pitch);
  const turns = c.ev(f.turns);
  const taper = c.ev(f.taper, 0);
  const start = (c.ev(f.start, 0) * Math.PI) / 180;
  if (!(R0 > 0)) throw new Error('The radius must be above zero.');
  if (!(p > 0)) throw new Error('The pitch must be above zero.');
  if (!(turns > 0 && turns <= 500)) throw new Error('Turns must be between 0 and 500.');
  const ct = Math.max(0, Math.min(closedTurns, turns / 2));
  // dead turns sit just clear of each other (touching wire would make the sweep self-intersect)
  const pc = Math.max(wire * 1.08, 1e-3);
  const blend = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
  // smooth change between the dead turns and the active ones
  const pitchAt = (tu: number) => (ct > 0 ? pc + (p - pc) * blend((Math.min(tu, turns - tu) - ct + 0.15) / 0.3) : p);
  const { pts, height } = helixPoints(o, fr.xDir, fr.yDir, fr.normal, R0, turns, pitchAt, taper, !!f.leftHand, start);
  let w: RT.Wire;
  if (!taper && !ct) {
    w = c.r.makeHelix(p, p * turns, R0, o, fr.normal, !!f.leftHand);
    // align the exact helix's start with the requested start angle
    const sp = sub(tup(w.startPoint), o);
    const want = sub(pts[0]!, o);
    const ang = Math.atan2(dot(cross(sp, want), fr.normal), dot(sp, want));
    if (Math.abs(ang) > 1e-9) w = w.rotate((ang * 180) / Math.PI, o, fr.normal);
  } else {
    let edge: RT.Edge | null = null;
    for (const tol of [1e-4, 1e-3, 1e-2]) {
      try { edge = c.r.makeBSplineApproximation(pts, { tolerance: tol, degMax: 5, smoothing: null } as never); break; } catch { /* looser */ }
    }
    if (!edge) throw new Error('Could not build this helix.');
    w = c.r.assembleWire([edge]);
  }
  return { wire: w, pts, axis: { o, n: fr.normal, height }, frame: fr };
}

function sheetFor(c: XCtx, test: (s: SheetModel) => boolean): [string, SheetModel] | null {
  const all = [...c.sheets.entries()].reverse();
  for (const e of all) if (test(e[1])) return e;
  return null;
}

/** Runs a change on the newest sheet-metal part it works on. */
function onSheets(c: XCtx, change: (s: SheetModel) => SheetModel): true {
  let first: unknown = new Error('Make a sheet-metal part first (Sheet metal).');
  let k = 0;
  for (const [id, sm] of [...c.sheets.entries()].reverse()) {
    try {
      c.sheets.set(id, change(sm));
      return true;
    } catch (e) {
      if (k++ === 0) first = e;
    }
  }
  throw first;
}

/** Runs one advanced feature; false when the type is not one of them. */
export function runExtra(c: XCtx, feat: Feature): boolean {
  if (!EXTRA_TYPES.has(feat.type)) return false;
  const f = feat as ExtraFeature;
  const r = c.r;
  const sctx = (): SheetCtx => ({ r, solidOK: c.solidOK, bodies: c.bodies });
  switch (f.type) {
    case 'sheetmetal': {
      const fr = c.frames.get(f.sketch);
      if (!fr) throw new Error('Pick a sketch.');
      const t = c.ev(f.thickness), R = c.ev(f.radius), K = c.ev(f.kFactor, 0.44);
      if (!(t > 0)) throw new Error('The thickness must be above zero.');
      if (!(R >= 0)) throw new Error('The bend radius cannot be negative.');
      if (!(K >= 0 && K <= 1)) throw new Error('The K-factor must be between 0 and 1.');
      const regs = c.regionsOf.get(f.sketch) ?? [];
      const rule: BendRuleSpec | undefined = f.bendRule && f.bendRule !== 'k' ? { kind: f.bendRule, value: c.ev(f.bendValue, 0), table: f.bendTable ?? [] } : undefined;
      if (rule?.kind === 'table' && !rule.table.length) throw new Error('The bend table is empty.');
      let res: { sheet: SheetModel; solid: Shape };
      if (regs.some((x) => x.defaultOn)) {
        const chosen = c.selectedRegions(f.sketch);
        let d = c.regionDrawing(chosen[0]!);
        for (const x of chosen.slice(1)) d = d.fuse(c.regionDrawing(x));
        res = baseFlange(sctx(), f.id, d, fr, t, R, K, !!f.flip, rule);
      } else {
        const lines = sketchLines(c, f.sketch);
        if (!lines.length) throw new Error('Draw a closed shape (base flange) or a chain of lines (open sheet).');
        // order the lines into a chain
        const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
        const rest = [...lines];
        const chain: Vec2[] = [...rest.shift()!];
        let grew = true;
        while (rest.length && grew) {
          grew = false;
          for (let i = 0; i < rest.length; i++) {
            const [a, b] = rest[i]!;
            const head = chain[0]!, tail = chain[chain.length - 1]!;
            if (near(a, tail)) chain.push(b);
            else if (near(b, tail)) chain.push(a);
            else if (near(b, head)) chain.unshift(a);
            else if (near(a, head)) chain.unshift(b);
            else continue;
            rest.splice(i, 1);
            grew = true;
            break;
          }
        }
        if (rest.length) throw new Error('The lines must form one connected chain.');
        const depth = c.ev(f.depth);
        if (!(depth > 0)) throw new Error('The depth must be above zero.');
        res = openSheet(sctx(), f.id, chain, fr, t, R, K, depth, !!f.flip, !!f.flipDepth, rule);
      }
      c.sheets.set(f.id, res.sheet);
      c.apply(res.solid, 'new', f.id);
      return true;
    }
    case 'flange':
    case 'hem': {
      if (!f.edges.length) throw new Error('Pick the edges to flange.');
      for (const ref of f.edges) {
        const hit = sheetFor(c, () => true);
        if (!hit) throw new Error('Make a sheet-metal part first (Sheet metal).');
        let done = false;
        let lastErr: unknown = null;
        for (const [id, sm] of [...c.sheets.entries()].reverse()) {
          try {
            const hem = f.type === 'hem';
            const ht = f.hemType ?? 'open';
            const curl = hem && (ht === 'teardrop' || ht === 'rolled');
            const R = hem ? (ht === 'closed' ? Math.max(0.02, sm.t * 0.02) : curl ? Math.max(c.ev(f.radius, sm.t), 0.02) : Math.max(c.ev(f.radius, sm.t) / 2, 0.02)) : f.radius === '' ? sm.R : c.ev(f.radius, sm.R);
            if (hem && ht === 'teardrop') {
              const over = (c.ev(f.hemAngle, 210) * Math.PI) / 180 - Math.PI;
              const most = (R * (1 + Math.cos(over))) / Math.sin(over);
              if (over > 1e-6 && c.ev(f.length) > most) throw new Error(`This tear-drop would cut into the wall. Use a length up to ${(Math.floor(most * 100) / 100).toFixed(2)} mm, a larger curl radius or a smaller curl angle.`);
            }
            const next = addFlange(sctx(), sm, ref, {
              length: hem && ht === 'rolled' ? 0 : c.ev(f.length),
              angle: curl ? c.ev(f.hemAngle, ht === 'rolled' ? 270 : 210) : hem ? 180 : c.ev(f.angle, 90),
              allowOver: curl,
              radius: R,
              position: f.position,
              flip: !!f.flip,
              inset0: c.ev(f.inset0, 0),
              inset1: c.ev(f.inset1, 0),
              relief: f.relief,
              reliefWidth: c.ev(f.reliefWidth, 0),
              reliefDepth: c.ev(f.reliefDepth, 0),
              corner: f.corner,
              cornerSize: c.ev(f.cornerSize, 0),
            });
            c.sheets.set(id, next);
            done = true;
            break;
          } catch (e) {
            lastErr = e;
          }
        }
        if (!done) throw lastErr instanceof Error ? lastErr : new Error('Pick a free edge of a sheet-metal wall.');
      }
      return true;
    }
    case 'jog': {
      const fr = c.frames.get(f.sketch);
      if (!fr) throw new Error('Pick a sketch with the jog line.');
      const line = sketchLines(c, f.sketch)[0];
      if (!line) throw new Error('Draw the jog line in the sketch.');
      const l3: [Vec3, Vec3] = [toWorld(fr, line[0]), toWorld(fr, line[1])];
      let lastErr: unknown = new Error('Make a sheet-metal part first (Sheet metal).');
      for (const [id, sm] of [...c.sheets.entries()].reverse()) {
        try {
          c.sheets.set(id, addJog(sctx(), sm, l3, c.ev(f.offset), c.ev(f.angle, 90), !!f.flipSide, !!f.flip));
          return true;
        } catch (e) {
          lastErr = e;
        }
      }
      throw lastErr;
    }
    case 'louver': {
      const fr = c.frames.get(f.sketch);
      if (!fr) throw new Error('Pick a sketch with points where the louvers go.');
      const centres = sketchPoints(c, f.sketch);
      if (!centres.length) throw new Error('Add points to the sketch for the louver centres.');
      const L = c.ev(f.length), W = c.ev(f.width), H = c.ev(f.height);
      if (!(L > 0 && W > 0 && H > 0)) throw new Error('Length, width and height must be above zero.');
      if (H > W) throw new Error('The louver height cannot be more than its width.');
      for (const p2 of centres) {
        const at = toWorld(fr, p2);
        // material side: which way from the face is inside the part
        const sm = sheetFor(c, (s) => !!markOnSheet(s, [at]));
        const t = sm ? sm[1].t : c.ev(f.thickness, 1);
        const inBelow = bodyAt(c, sub(at, mul(fr.normal, t / 2)));
        const inAbove = bodyAt(c, add(at, mul(fr.normal, t / 2)));
        if (inBelow < 0 && inAbove < 0) throw new Error('Place the louver sketch on a face of the part.');
        const out = inBelow >= 0 ? fr.normal : mul(fr.normal, -1);
        const up = f.flip ? mul(out, -1) : out;
        const base = f.flip ? sub(at, mul(out, t)) : at;
        const u = unit(f.alongY ? fr.yDir : fr.xDir);
        const wd = mul(unit(cross(up, u)), f.reverse ? -1 : 1);
        const nrm = unit(cross(wd, up));
        // opening through the sheet
        const o0 = add(sub(base, mul(u, L / 2)), mul(wd, -W / 2));
        const holeSk = r.drawRectangle(L, W).translate(L / 2, W / 2).sketchOnPlane(new r.Plane(add(o0, mul(up, 0.01)), u, up)) as unknown as { extrude(d: number, o: object): Shape };
        const cut = c.solidOK(holeSk.extrude(t + 0.02, { extrusionDirection: mul(up, -1) }));
        // hood: arc band from the hinge (w = 0) up to height H at the front (w = W)
        const rho = (W * W + H * H) / (2 * H);
        const bA = -Math.PI / 2, bB = Math.atan2(H - rho, W);
        const P = (rr: number, a: number): Vec2 => [rr * Math.cos(a), rho + rr * Math.sin(a)];
        const mid = (bA + bB) / 2;
        // starts a little inside the remaining sheet so the hood fuses with it
        const dl = Math.min(t, W) * 0.5;
        const prof = r.draw([-dl, 0]).lineTo([0, 0]).threePointsArcTo(P(rho, bB), P(rho, mid)).lineTo(P(rho + t, bB)).threePointsArcTo([0, -t], P(rho + t, mid)).lineTo([-dl, -t]).close();
        const plane = new r.Plane(sub(add(base, mul(wd, -W / 2)), mul(nrm, L / 2)), wd, nrm);
        const hood = c.solidOK((prof.sketchOnPlane(plane) as unknown as { extrude(d: number, o: object): Shape }).extrude(L, { extrusionDirection: nrm }));
        c.apply(cut, 'cut', f.id);
        c.apply(hood, 'add', f.id);
        if (sm) {
          const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => add(add(at, mul(u, (a! * L) / 2)), mul(wd, (b! * W) / 2)));
          const marked = markOnSheet(sm[1], corners);
          if (marked) c.sheets.set(sm[0], marked);
        }
      }
      return true;
    }
    case 'rip': {
      if (!f.edges.length) throw new Error('Pick the edges to rip.');
      const gap = c.ev(f.gap, 0.5), depth = c.ev(f.depth, 5);
      if (!(gap > 0)) throw new Error('The gap must be above zero.');
      if (!(depth > 0)) throw new Error('The depth must be above zero.');
      const bodies = [...c.bodies];
      let any = false;
      for (const ref of f.edges) {
        const edge = c.findEdge(ref);
        if (!edge) continue;
        let bi = -1;
        for (let i = 0; i < bodies.length; i++) if (bodies[i]!.edges.some((x) => x.isSame(edge))) { bi = i; break; }
        if (bi < 0) continue;
        bodies[bi] = c.solidOK(ripAlongEdge(r, bodies[bi]!, edge, gap, depth));
        any = true;
      }
      if (!any) throw new Error('The rip edges are gone.');
      c.setBodies(bodies);
      return true;
    }
    case 'sketchBend': {
      const fr = c.frames.get(f.sketch);
      if (!fr) throw new Error('Pick a sketch with the bend line.');
      const line = sketchLines(c, f.sketch)[0];
      if (!line) throw new Error('Draw the bend line in the sketch.');
      const l3: [Vec3, Vec3] = [toWorld(fr, line[0]), toWorld(fr, line[1])];
      return onSheets(c, (sm) => sketchedBend(sctx(), sm, l3, { angle: c.ev(f.angle, 90), radius: f.radius === '' ? sm.R : c.ev(f.radius, sm.R), position: f.position, flip: !!f.flip, flipSide: !!f.flipSide }));
    }
    case 'miterFlange': {
      if (!f.edges.length) throw new Error('Pick the edges for the miter flange.');
      const L1 = c.ev(f.length), second = c.ev(f.length2, 0), gap = c.ev(f.gap, 0.5);
      if (!(L1 > 0) || !(second >= 0)) throw new Error('The lengths must be above zero.');
      if (!(gap > 0)) throw new Error('The gap must be above zero.');
      const side = f.flip ? -1 : 1;
      const legs = [{ length: L1, angle: c.ev(f.angle, 90), side }];
      if (second > 0) legs.push({ length: second, angle: c.ev(f.angle2, 90), side: f.back ? -side : side });
      return onSheets(c, (sm) => miterFlange(sctx(), sm, f.edges, { legs, radius: f.radius === '' ? sm.R : c.ev(f.radius, sm.R), gap }));
    }
    case 'formed': {
      const fr = c.frames.get(f.sketch);
      if (!fr) throw new Error('Pick a sketch on a face of the part.');
      const size = c.ev(f.size), size2 = c.ev(f.size2, 0), height = c.ev(f.height, 0), angle = c.ev(f.angle, 0);
      if (!(size > 0)) throw new Error('The size must be above zero.');
      if (f.kind === 'dimple' && !(height > 0 && angle >= 0 && angle < 80 && size / 2 - height * Math.tan((angle * Math.PI) / 180) > 0)) throw new Error('This dimple would close to a point. Use a lower height, a smaller wall angle or a larger size.');
      if (f.kind === 'countersink' && !(size2 > 0 && size2 < size && angle > 20 && angle < 170)) throw new Error('The hole must be smaller than the opening, and the cone angle between 20 and 170°.');
      if (f.kind === 'lance' && !(size2 > 0 && height > 0 && height < 180)) throw new Error('The tab needs a width and an angle between 0 and 180°.');
      const places: Array<[Vec3, Vec3 | undefined]> = f.kind === 'bead' ? sketchLines(c, f.sketch).map(([a, b]) => [toWorld(fr, a), toWorld(fr, b)]) : sketchPoints(c, f.sketch).map((p) => [toWorld(fr, p), undefined]);
      if (!places.length) throw new Error(f.kind === 'bead' ? 'Draw a line in the sketch for the bead.' : 'Add points to the sketch for the forms.');
      for (const [at, to] of places) {
        const mid = to ? mul(add(at, to), 0.5) : at;
        const sm = sheetFor(c, (s) => !!markOnSheet(s, [mid]));
        const t = sm ? sm[1].t : c.ev(f.thickness, 1);
        const below = bodyAt(c, sub(mid, mul(fr.normal, t / 2))), above = bodyAt(c, add(mid, mul(fr.normal, t / 2)));
        const bi = below >= 0 ? below : above;
        if (bi < 0) throw new Error('Place the sketch on a face of the part.');
        const out = below >= 0 ? fr.normal : mul(fr.normal, -1);
        const bodies = [...c.bodies];
        bodies[bi] = c.solidOK(formTool(r, bodies[bi]!, at, out, fr.xDir, { kind: f.kind, size: f.kind === 'bead' ? size / 2 : size, size2, height, angle, t }, c.solidOK, to));
        c.setBodies(bodies);
        if (sm) {
          const half = size / 2, hw = f.kind === 'lance' ? size2 / 2 : half;
          const ring = to ? [at, to] : [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => add(add(at, mul(fr.xDir, a! * half)), mul(fr.yDir, b! * hw)));
          const marked = markOnSheet(sm[1], ring);
          if (marked) c.sheets.set(sm[0], marked);
        }
      }
      return true;
    }
    case 'convertSheet': {
      const fixed = f.faces[0] ? c.findFace(f.faces[0]) : null;
      if (!fixed) throw new Error('Pick the face that stays in place.');
      const bi = c.bodies.findIndex((b) => b.faces.some((x) => x.isSame(fixed)));
      if (bi < 0) throw new Error('The fixed face is not on a part.');
      const bendEdges = f.edges.map((e) => c.findEdge(e)).filter((e): e is RT.Edge => !!e);
      if (!bendEdges.length) throw new Error('Pick the edges that become bends.');
      const t = c.ev(f.thickness), gap = c.ev(f.gap, 0.5);
      if (!(t > 0 && gap > 0)) throw new Error('The thickness and the gap must be above zero.');
      const res = convertToSheet(sctx(), f.id, c.bodies[bi]!, { fixed, bendEdges, t, R: c.ev(f.radius, t), K: c.ev(f.kFactor, 0.44), gap, inside: !f.outside });
      if (res.sheet.bends.length < bendEdges.length) throw new Error('Some bend edges do not lead from the fixed face to another face. Pick edges that join face to face.');
      const bodies = [...c.bodies];
      bodies[bi] = res.solid;
      c.setBodies(bodies);
      c.sheets.set(f.id, res.sheet);
      return true;
    }
    case 'loftedBend': {
      if (!f.sketch || !f.sketch2 || f.sketch === f.sketch2) throw new Error('Pick two different profile sketches.');
      const t = c.ev(f.thickness), n = Math.round(c.ev(f.facets, 24));
      if (!(t > 0)) throw new Error('The thickness must be above zero.');
      if (!(n >= 3 && n <= 120)) throw new Error('Use 3 to 120 facets.');
      const res = loftedBend(r, pathWire(c, f.sketch), pathWire(c, f.sketch2), t, n, c.solidOK, c.meshBody);
      c.flats[f.id] = res.flat;
      c.apply(res.solid, 'new', f.id);
      return true;
    }
    case 'rib': {
      const fr = c.frames.get(f.sketch);
      if (!fr) throw new Error('Pick a sketch with the rib line.');
      const lines = sketchLines(c, f.sketch);
      if (!lines.length) throw new Error('Draw an open line where the rib goes.');
      if (!c.bodies.length) throw new Error('There is no part for the rib to meet.');
      const T = c.ev(f.thickness);
      if (!(T > 0)) throw new Error('The thickness must be above zero.');
      const BIG = c.bbDiag();
      const all = c.fuseAll(c.bodies.map((b) => b.clone()));
      for (const [a, b] of lines) {
        const d = [b[0] - a[0], b[1] - a[1]] as Vec2;
        const dl = Math.hypot(d[0], d[1]);
        if (dl < 1e-6) continue;
        const du: Vec2 = [d[0] / dl, d[1] / dl];
        const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        // the side that closes a pocket is found automatically; "flip" tries the other side first
        const attempt = (sg: number): Shape | string => {
          const nn: Vec2 = [-du[1] * sg, du[0] * sg];
          const P = (p: Vec2, s: number, q: number): Vec2 => [p[0] + du[0] * s + nn[0] * q, p[1] + du[1] * s + nn[1] * q];
          let slab: Shape, probe: Vec3;
          if (f.direction === 'parallel') {
            const quad = [P(a, -BIG, 0), P(b, BIG, 0), P(b, BIG, BIG), P(a, -BIG, BIG)];
            const sk = r.draw(quad[0]!).lineTo(quad[1]!).lineTo(quad[2]!).lineTo(quad[3]!).close().sketchOnPlane(c.rPlane(fr)) as unknown as { extrude(d: number, o: object): Shape };
            const one = f.symmetric === false;
            slab = c.solidOK(sk.extrude(T, { extrusionDirection: fr.normal, origin: one ? fr.origin : sub(fr.origin, mul(fr.normal, T / 2)) }));
            probe = toWorld(fr, P(mid, 0, 0.01));
            if (one) probe = add(probe, mul(fr.normal, T / 2));
          } else {
            const w0 = f.symmetric === false ? 0 : -T / 2, w1 = f.symmetric === false ? T : T / 2;
            const quad = [P(a, -BIG, w0), P(b, BIG, w0), P(b, BIG, w1), P(a, -BIG, w1)];
            const down = sg < 0 ? fr.normal : mul(fr.normal, -1);
            const sk = r.draw(quad[0]!).lineTo(quad[1]!).lineTo(quad[2]!).lineTo(quad[3]!).close().sketchOnPlane(c.rPlane(fr)) as unknown as { extrude(d: number, o: object): Shape };
            slab = c.solidOK(sk.extrude(BIG, { extrusionDirection: down }));
            probe = add(toWorld(fr, P(mid, 0, (w0 + w1) / 2)), mul(down, 0.01));
          }
          const pieces = solidsOf(slab.cut(all));
          let best: Shape | null = null, bd = Infinity;
          for (const p of pieces) {
            const dd = r.measureDistanceBetween(p, r.makeVertex(probe));
            if (dd < bd) { bd = dd; best = p; }
          }
          if (!best || bd > 1e-6) return 'The rib line must sit in an open pocket between walls of the part.';
          const bb = best.boundingBox;
          if (Math.max(bb.width, bb.height, bb.depth) > BIG * 0.5) return 'The rib does not meet the part on both ends: draw it between two walls.';
          return best;
        };
        const first = attempt(f.flip ? -1 : 1);
        const got = typeof first === 'string' ? attempt(f.flip ? 1 : -1) : first;
        if (typeof got === 'string') throw new Error(typeof first === 'string' ? first : got);
        c.apply(got, 'add', f.id);
      }
      return true;
    }
    case 'split': {
      if (!c.bodies.length) throw new Error('Nothing to split yet.');
      const keep = (pieces: Shape[], side: (s: Shape) => number) => (f.keep === 'both' ? pieces : pieces.filter((p) => side(p) * (f.keep === 'positive' ? 1 : -1) > 0));
      const centre = (s: Shape): Vec3 => tup((r.measureShapeVolumeProperties(s) as unknown as { centerOfMass: number[] }).centerOfMass as never);
      let next: Shape[] = [];
      if (f.by === 'plane' || (f.extend && f.face)) {
        let fr: Frame;
        if (f.by === 'plane') fr = c.frameOf(f.plane);
        else {
          const face = c.findFace(f.face!);
          if (!face || face.geomType !== 'PLANE') throw new Error('Pick a flat face (or switch off "extend").');
          fr = { origin: tup(face.center), xDir: [1, 0, 0], yDir: [0, 1, 0], normal: tup(face.normalAt()) };
          const any: Vec3 = Math.abs(fr.normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
          fr.xDir = unit(cross(any, fr.normal));
        }
        let cutAny = false;
        for (const b of c.bodies) {
          const sp = b.split(c.rPlane(fr)) as unknown as { positive: Shape | null; negative: Shape | null; on: Shape | null };
          const pieces = [...solidsOf(sp.positive), ...solidsOf(sp.negative), ...solidsOf(sp.on)];
          if (sp.positive && sp.negative) cutAny = true;
          next.push(...keep(pieces, (p) => dot(sub(centre(p), fr.origin), fr.normal)));
        }
        if (!cutAny) throw new Error('The plane does not cut through any part.');
      } else {
        if (!f.face) throw new Error('Pick the face to split with.');
        const face = c.findFace(f.face);
        if (!face) throw new Error('The cutting face is gone.');
        const own = ownerOf(c, face);
        const tool = own?.list === 'surfaces' ? c.surfaces[own.index]! : face;
        const fc = tup(face.center), fn = tup(face.normalAt());
        let cutAny = false;
        for (let i = 0; i < c.bodies.length; i++) {
          if (own?.list === 'bodies' && own.index === i) { next.push(c.bodies[i]!); continue; }
          const pieces = splitWith(c, c.bodies[i]!, tool);
          if (pieces.length > 1) cutAny = true;
          next.push(...keep(pieces, (p) => dot(sub(centre(p), fc), fn)));
        }
        if (!cutAny) throw new Error('The face does not cut through any part. Try "extend".');
      }
      c.setBodies(next);
      return true;
    }
    case 'boolean': {
      const n = c.bodies.length;
      const ok = (i: number) => Number.isInteger(i) && i >= 0 && i < n;
      const targets = [...new Set(f.targets)].filter(ok);
      const tools = [...new Set(f.tools)].filter((i) => ok(i) && !targets.includes(i));
      if (f.targets.some((i) => !ok(i)) || f.tools.some((i) => !ok(i))) throw new Error(`Body numbers must be between 1 and ${n}.`);
      if (!targets.length) throw new Error('Pick the target bodies.');
      if (f.op !== 'union' && !tools.length) throw new Error('Pick the tool bodies.');
      const T = targets.map((i) => c.bodies[i]!);
      const K = tools.map((i) => c.bodies[i]!);
      const rest = c.bodies.filter((_, i) => !targets.includes(i) && !tools.includes(i));
      let out: Shape[];
      if (f.op === 'union') out = [c.solidOK(c.fuseAll([...T, ...K]))];
      else {
        const tool = c.fuseAll(K.map((k) => k.clone()));
        out = T.flatMap((t) => solidsOf(f.op === 'subtract' ? t.cut(tool) : t.intersect(tool))).filter((s) => s.faces.length);
        if (f.keepTools) out.push(...K);
      }
      if (f.op === 'union' && f.keepTools) out.push(...K.map((k) => k.clone()));
      c.setBodies([...rest, ...out]);
      return true;
    }
    case 'transformBody': {
      const n = c.bodies.length;
      if (!n) throw new Error('There is no body to transform yet.');
      const parseTarget = (t: string): number => {
        const cleaned = t.trim().replace(/^body\s*/i, '');
        const num = Number(cleaned);
        return Number.isInteger(num) ? num : -1;
      };
      const idxList = f.targets.length
        ? [...new Set(f.targets.map(parseTarget))].filter((i) => i >= 0 && i < n)
        : Array.from({ length: n }, (_, i) => i);
      if (!idxList.length) throw new Error('Pick at least one body to transform.');
      const nonUniformScale = (b: Shape, ctr: Vec3, s: Vec3): Shape => {
        const oc = r.getOC() as unknown as Record<string, unknown>;
        const GTrsf = oc.gp_GTrsf as (new () => Record<string, (...a: unknown[]) => unknown>) | undefined;
        const GTransform = oc.BRepBuilderAPI_GTransform as (new (sh: unknown, tr: unknown, copy: boolean) => { Shape(): unknown; delete?(): void }) | undefined;
        if (GTrsf && GTransform) {
          const gt = new GTrsf();
          gt.SetValue!(1, 1, s[0]); gt.SetValue!(2, 2, s[1]); gt.SetValue!(3, 3, s[2]);
          gt.SetValue!(1, 4, ctr[0] * (1 - s[0]));
          gt.SetValue!(2, 4, ctr[1] * (1 - s[1]));
          gt.SetValue!(3, 4, ctr[2] * (1 - s[2]));
          gt.SetForm!();
          const mk = new GTransform(b.wrapped, gt, true);
          const out = c.solidOK(r.cast(mk.Shape() as never) as Shape);
          mk.delete?.();
          (gt as { delete?(): void }).delete?.();
          return out;
        }
        // Fallback for OCCT builds without BRepBuilderAPI_GTransform: scale faces via planar wires + BSpline surface pole fitting
        const scalePt = (p: Vec3): Vec3 => [
          ctr[0] + (p[0] - ctr[0]) * s[0],
          ctr[1] + (p[1] - ctr[1]) * s[1],
          ctr[2] + (p[2] - ctr[2]) * s[2],
        ];
        const scaleEdge3D = (edge: RT.Edge): RT.Edge => {
          if (edge.geomType === 'LINE') return r.makeLine(scalePt(tup(edge.startPoint)), scalePt(tup(edge.endPoint)));
          const segs = edge.geomType === 'CIRCLE' ? 48 : 32;
          const pts: Vec3[] = [];
          for (let k = 0; k <= segs; k++) pts.push(scalePt(tup(edge.pointAt(k / segs))));
          return r.makeBSplineApproximation(pts, { tolerance: 1e-4, degMax: 5, smoothing: null } as never);
        };
        try {
          const BRepTool = oc.BRep_Tool as { Surface(f: unknown): { Value(u: number, v: number): { X(): number; Y(): number; Z(): number } } };
          const Arr2Pnt = oc.NCollection_Array2_gp_Pnt as new (r1: number, r2: number, c1: number, c2: number) => { SetValue(i: number, j: number, p: unknown): void; delete?(): void };
          const Pnt = oc.gp_Pnt as new (x: number, y: number, z: number) => { delete?(): void };
          const FitSurf = oc.GeomAPI_PointsToBSplineSurface as new (pts: unknown) => { Surface(): unknown; delete?(): void };
          const MakeFace = oc.BRepBuilderAPI_MakeFace as new (...a: unknown[]) => { Add?(w: unknown): void; IsDone(): boolean; Face(): unknown; delete?(): void };
          const MakeEdge = oc.BRepBuilderAPI_MakeEdge as new (...a: unknown[]) => { Edge(): unknown; IsDone(): boolean; delete?(): void };
          const Adaptor2d = oc.BRepAdaptor_Curve2d as new (e: unknown, f: unknown) => { Curve(): unknown; FirstParameter(): number; LastParameter(): number; delete?(): void };
          const MakeWire = oc.BRepBuilderAPI_MakeWire as new () => { Add(e: unknown): void; Wire(): unknown; delete?(): void };
          const BRepLib = oc.BRepLib as { BuildCurves3d(s: unknown): boolean };
          const scaledFaces: Array<{ wrapped: unknown }> = [];
          for (const face of b.faces) {
            if (face.geomType === 'PLANE') {
              const wires = face.wires.map((w) => r.assembleWire(w.edges.map(scaleEdge3D)));
              if (!wires.length) continue;
              // Outer wire has largest bounding box diagonal
              wires.sort((a, b2) => {
                const ba = a.boundingBox, bb2 = b2.boundingBox;
                return Math.hypot(bb2.width, bb2.height, bb2.depth) - Math.hypot(ba.width, ba.height, ba.depth);
              });
              const mf = new MakeFace(wires[0]!.wrapped, true);
              for (const hole of wires.slice(1)) mf.Add?.(hole.wrapped);
              if (mf.IsDone()) scaledFaces.push({ wrapped: mf.Face() });
              mf.delete?.();
            } else {
              const S = BRepTool.Surface(face.wrapped);
              const uv = face.UVBounds;
              const nu = 15, nv = 15;
              const grid = new Arr2Pnt(1, nu, 1, nv);
              for (let iu = 0; iu < nu; iu++) {
                const u = uv.uMin + ((uv.uMax - uv.uMin) * iu) / (nu - 1);
                for (let iv = 0; iv < nv; iv++) {
                  const v = uv.vMin + ((uv.vMax - uv.vMin) * iv) / (nv - 1);
                  const pt = S.Value(u, v);
                  const sp = scalePt([pt.X(), pt.Y(), pt.Z()]);
                  grid.SetValue(iu + 1, iv + 1, new Pnt(sp[0], sp[1], sp[2]));
                }
              }
              const fit = new FitSurf(grid);
              const bs = fit.Surface();
              grid.delete?.();
              const mf = new MakeFace(bs, 1e-4);
              for (const w of face.wires) {
                const mw = new MakeWire();
                for (const e of w.edges) {
                  const ad = new Adaptor2d(e.wrapped, face.wrapped);
                  const me = new MakeEdge(ad.Curve(), bs, ad.FirstParameter(), ad.LastParameter());
                  if (me.IsDone()) mw.Add(me.Edge());
                  me.delete?.();
                  ad.delete?.();
                }
                mf.Add?.(mw.Wire());
                mw.delete?.();
              }
              if (mf.IsDone()) {
                const nf = mf.Face();
                BRepLib.BuildCurves3d(nf);
                scaledFaces.push({ wrapped: nf });
              }
              mf.delete?.();
              fit.delete?.();
            }
          }
          if (scaledFaces.length) {
            const sw = sew(c, scaledFaces, 1e-2);
            if (!sw.free.length) {
              return c.solidOK(r.makeSolid([sw.shape as unknown as RT.Shell]) as unknown as Shape);
            }
          }
        } catch { /* fall through to uniform geometric mean */ }
        return c.solidOK(b.clone().scale(Math.cbrt(s[0] * s[1] * s[2]), ctr));
      };

      const transformed = new Map<number, Shape>();
      for (const bi of idxList) {
        const b = c.bodies[bi]!;
        const ctr = tup(b.boundingBox.center);
        let out: Shape;
        if (f.op === 'move') {
          const dx = c.ev(f.dx, 0), dy = c.ev(f.dy, 0), dz = c.ev(f.dz, 0);
          const rx = c.ev(f.rx, 0), ry = c.ev(f.ry, 0), rz = c.ev(f.rz, 0);
          out = b.clone();
          if (Math.abs(rx) > 1e-9) out = out.rotate(rx, ctr, [1, 0, 0]);
          if (Math.abs(ry) > 1e-9) out = out.rotate(ry, ctr, [0, 1, 0]);
          if (Math.abs(rz) > 1e-9) out = out.rotate(rz, ctr, [0, 0, 1]);
          if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9 || Math.abs(dz) > 1e-9) out = out.translate(dx, dy, dz);
        } else {
          const sx = c.ev(f.sx, 1);
          const sy = f.uniform ? sx : c.ev(f.sy, 1);
          const sz = f.uniform ? sx : c.ev(f.sz, 1);
          if (!(sx > 0 && sy > 0 && sz > 0)) throw new Error('Scale factors must be above zero.');
          if (f.uniform || (Math.abs(sx - sy) < 1e-9 && Math.abs(sy - sz) < 1e-9)) {
            out = c.solidOK(b.clone().scale(sx, ctr));
          } else {
            out = nonUniformScale(b, ctr, [sx, sy, sz]);
          }
        }
        transformed.set(bi, out);
      }
      if (f.copy) {
        c.setBodies([...c.bodies, ...idxList.map((bi) => transformed.get(bi)!)]);
      } else {
        c.setBodies(c.bodies.map((b, i) => transformed.get(i) ?? b));
      }
      return true;
    }
    case 'helix': {
      const h = buildHelix(c, f);
      c.curves.set(f.id, h.wire);
      c.curvePts[f.id] = Float32Array.from(h.pts.flat());
      c.info[f.id] = { ...c.info[f.id], length: h.wire.length };
      return true;
    }
    case 'coil': {
      const d = c.ev(f.wire);
      if (!(d > 0)) throw new Error('The wire size must be above zero.');
      const h = buildHelix(c, f, c.ev(f.closedTurns, 0), d);
      const sp = tup(h.wire.startPoint);
      const tan = unit(tup(h.wire.tangentAt(0)));
      const radial = unit(sub(sp, add(h.axis.o, mul(h.axis.n, dot(sub(sp, h.axis.o), h.axis.n)))));
      const x = unit(sub(radial, mul(tan, dot(radial, tan))));
      const pl = new r.Plane(sp, x, tan);
      const prof = (f.section === 'square' ? r.drawRectangle(d, d) : r.drawCircle(d / 2)).sketchOnPlane(pl) as RT.Sketch;
      let coil = c.solidOK(r.genericSweep(prof.wire, h.wire, { frenet: true }, false) as unknown as Shape);
      if (f.ground) {
        const big = c.ev(f.radius) * 4 + d * 4;
        coil = coil.intersect(r.makeCylinder(big, h.axis.height, h.axis.o, h.axis.n));
      }
      c.curvePts[f.id] = Float32Array.from(h.pts.flat());
      c.info[f.id] = { ...c.info[f.id], length: h.wire.length };
      c.apply(coil, f.mode, f.id);
      return true;
    }
    case 'draft': {
      const ang = c.ev(f.angle);
      if (!ang) throw new Error('The draft angle must not be zero.');
      const faces = f.faces.map(c.findFace).filter((x): x is RT.Face => !!x);
      if (!faces.length) throw new Error('Pick the faces to draft.');
      const fr = c.frameOf(f.neutral);
      const pl = new r.Plane(fr.origin, fr.xDir, f.flip ? mul(fr.normal, -1) : fr.normal);
      c.setBodies(c.bodies.map((b) => {
        const mine = faces.filter((x) => b.faces.some((y) => y.isSame(x)));
        return mine.length ? c.solidOK(b.draft(ang, (q) => q.inList(mine), pl)) : b;
      }));
      return true;
    }
    case 'wrap': {
      if (!c.bodies.length) throw new Error('Wrap needs a body with a cylindrical face.');
      const cf = c.findFace(f.face);
      if (!cf) throw new Error('The cylindrical face to wrap onto is gone. Pick it again.');
      if (cf.geomType !== 'CYLINDRE') throw new Error('Wrap works on a cylindrical face — pick the round face of the part. Other surfaces cannot be unwrapped.');
      const depth = c.ev(f.depth);
      if (depth <= 0) throw new Error('The wrap height must be more than zero.');
      const regs = c.selectedRegions(f.sketch, f.regions);
      if (!regs.length) throw new Error('The wrap sketch has no closed shapes.');
      const around = c.ev(f.around, 0);
      const along = c.ev(f.along, 0);
      // Map a region's drawing (sketch-local X = arc length around, Y = along the axis) onto the
      // cylinder. 'original' scale divides X by the radius, so distances wrap as true arc length.
      const wrappedFace = (reg: Region, flipOri: boolean): { wrapped: unknown } => {
        let dr = c.regionDrawing(reg);
        if (f.flip) dr = dr.mirror([0, 1], [0, 0], 'plane') as RT.Drawing;
        if (around || along) dr = dr.translate(around, along) as RT.Drawing;
        const sk = dr.sketchOnFace(cf, 'original') as RT.Sketch;
        const pf = sk.face();
        return flipOri ? pf.flipOrientation() : pf;
      };
      // Emboss: a radial slab [R, R+depth] fused on. Deboss: a slab [R-depth, R] cut out, built to
      // poke a hair proud of the surface (a thin [R, R+eps] shell fused in) so the cut is not a
      // fragile coincident-face boolean.
      const slabs: Shape[] = [];
      for (const reg of regs) {
        if (f.wrapType === 'deboss') {
          const inner = thickFace(c, wrappedFace(reg, false), -depth);
          const skin = thickFace(c, wrappedFace(reg, true), -0.02);
          slabs.push(c.solidOK(inner.fuse(skin)));
        } else {
          slabs.push(thickFace(c, wrappedFace(reg, true), -depth));
        }
      }
      c.apply(c.fuseAll(slabs), f.wrapType === 'deboss' ? 'cut' : 'add', f.id);
      return true;
    }
    case 'offsetSurface': {
      const faces = f.faces.map(c.findFace).filter((x): x is RT.Face => !!x);
      if (!faces.length) throw new Error('Pick the faces to offset.');
      const d = c.ev(f.distance);
      const out = faces.map((x) => r.makeOffset(x, d));
      c.setSurfaces([...c.surfaces, ...out]);
      return true;
    }
    case 'thicken': {
      const faces = f.faces.map(c.findFace).filter((x): x is RT.Face => !!x);
      if (!faces.length) throw new Error('Pick the surface faces to thicken.');
      const t = c.ev(f.thickness);
      if (!(t > 0)) throw new Error('The thickness must be above zero.');
      const parts = faces.map((x) => {
        if (f.both) {
          const moved = r.makeOffset(x, -t / 2).faces[0];
          if (!moved) throw new Error('Could not offset the surface.');
          return thickFace(c, moved, t);
        }
        return thickFace(c, x, f.flip ? -t : t);
      });
      c.apply(c.fuseAll(parts), f.mode, f.id);
      return true;
    }
    case 'fillSurface': {
      const edges = f.edges.map(c.findEdge).filter((x): x is RT.Edge => !!x);
      if (edges.length < 1) throw new Error('Pick the boundary edges (a closed loop).');
      const face = fillLoop(c, edges);
      if (f.merge) {
        const si = c.surfaces.findIndex((s) => edges.every((e) => s.edges.some((x) => x.isSame(e))));
        if (si >= 0) {
          const { shape, free } = sew(c, [c.surfaces[si]!, face]);
          if (!free.length) {
            const solid = c.solidOK(r.makeSolid([shape as unknown as RT.Shell]) as unknown as Shape);
            c.setSurfaces(c.surfaces.filter((_, i) => i !== si));
            c.apply(solid, c.bodies.length ? 'add' : 'new', f.id);
          } else c.setSurfaces(c.surfaces.map((s, i) => (i === si ? shape : s)));
          return true;
        }
      }
      c.setSurfaces([...c.surfaces, face as unknown as Shape]);
      return true;
    }
    case 'ruledSurface': {
      const edges = f.edges.map(c.findEdge).filter((x): x is RT.Edge => !!x);
      if (edges.length < 2) throw new Error('Pick two edges (or two chains of edges).');
      const h = Math.ceil(edges.length / 2);
      const w1 = r.assembleWire(edges.slice(0, h)), w2 = r.assembleWire(edges.slice(h));
      // run both wires the same way
      const s1 = tup(w1.startPoint), e1 = tup(w1.endPoint), s2 = tup(w2.startPoint), e2 = tup(w2.endPoint);
      const flip = len(sub(s1, s2)) + len(sub(e1, e2)) > len(sub(s1, e2)) + len(sub(e1, s2));
      const surf = r.loft([w1, flip ? (r.cast((w2.wrapped as unknown as { Reversed(): never }).Reversed()) as unknown as RT.Wire) : w2], { ruled: true }, true);
      c.setSurfaces([...c.surfaces, surf]);
      return true;
    }
    case 'extendSurface': {
      const d = c.ev(f.distance);
      if (!(d > 0)) throw new Error('The distance must be above zero.');
      const faces = f.faces.map(c.findFace).filter((x): x is RT.Face => !!x);
      if (!faces.length) throw new Error('Pick the surface to extend.');
      const oc = r.getOC() as unknown as Record<string, unknown> & { GeomAbs_JoinType: { GeomAbs_Intersection: unknown }; BRep_Tool: { Surface(f: unknown): { Value(u: number, v: number): { X(): number; Y(): number; Z(): number }; IsUPeriodic(): boolean; IsVPeriodic(): boolean } } };
      const extendOne = (face: RT.Face): RT.Face => {
        if (face.geomType === 'PLANE') {
          const Off = oc.BRepOffsetAPI_MakeOffset as new (...a: unknown[]) => { Perform(d: number, alt: number): void; Shape(): unknown; IsDone(): boolean };
          const mo = new Off(face.wrapped, oc.GeomAbs_JoinType.GeomAbs_Intersection, false);
          mo.Perform(d, 0);
          return r.makeFace(r.cast(mo.Shape() as never) as unknown as RT.Wire);
        }
        const S = oc.BRep_Tool.Surface(face.wrapped);
        const uv = face.UVBounds;
        const um = (uv.uMin + uv.uMax) / 2, vm = (uv.vMin + uv.vMax) / 2;
        const P = (u: number, v: number): Vec3 => { const p = S.Value(u, v); return [p.X(), p.Y(), p.Z()]; };
        const eps = 1e-4;
        const su = len(sub(P(um + eps, vm), P(um - eps, vm))) / (2 * eps), sv = len(sub(P(um, vm + eps), P(um, vm - eps))) / (2 * eps);
        const fullU = S.IsUPeriodic() && uv.uMax - uv.uMin > 2 * Math.PI - 1e-6;
        const fullV = S.IsVPeriodic() && uv.vMax - uv.vMin > 2 * Math.PI - 1e-6;
        const du = fullU ? 0 : d / Math.max(su, 1e-9), dv = fullV ? 0 : d / Math.max(sv, 1e-9);
        const MF = oc.BRepBuilderAPI_MakeFace as new (...a: unknown[]) => { IsDone(): boolean; Face(): unknown };
        const mk = new MF(S, uv.uMin - du, uv.uMax + du, uv.vMin - dv, uv.vMax + dv, 1e-6);
        if (!mk.IsDone()) throw new Error('This surface cannot be extended.');
        return r.cast(mk.Face() as never) as unknown as RT.Face;
      };
      const byOwner = new Map<number, RT.Face[]>();
      /** Faces that belong to a solid body: extend each into a NEW surface (the solid is left as it is,
       * like SolidWorks / Fusion "Extended Surface" picked on a solid face). */
      const fromSolid: RT.Face[] = [];
      for (const x of faces) {
        const own = ownerOf(c, x);
        if (!own) throw new Error('Pick a face to extend.');
        if (own.list === 'surfaces') byOwner.set(own.index, [...(byOwner.get(own.index) ?? []), x]);
        else fromSolid.push(x);
      }
      const surfs = [...c.surfaces];
      for (const [si, picked] of byOwner) {
        const all = surfs[si]!.faces.map((x) => (picked.some((p) => p.isSame(x)) ? extendOne(x) : x));
        surfs[si] = all.length === 1 ? (all[0] as unknown as Shape) : sew(c, all).shape;
      }
      for (const x of fromSolid) surfs.push(extendOne(x) as unknown as Shape);
      c.setSurfaces(surfs);
      return true;
    }
    case 'deleteFace': {
      const faces = f.faces.map(c.findFace).filter((x): x is RT.Face => !!x);
      if (!faces.length) throw new Error('Pick the faces to delete.');
      const owners = new Map<string, RT.Face[]>();
      for (const x of faces) {
        const own = ownerOf(c, x);
        if (!own) continue;
        const k = `${own.list}:${own.index}`;
        owners.set(k, [...(owners.get(k) ?? []), x]);
      }
      const bodies = [...c.bodies], surfs = [...c.surfaces];
      const dropBodies = new Set<number>();
      for (const [k, picked] of owners) {
        const [list, idx] = k.split(':') as ['bodies' | 'surfaces', string];
        const src = (list === 'bodies' ? bodies : surfs)[Number(idx)]!;
        const keepFaces = src.faces.filter((x) => !picked.some((p) => p.isSame(x)));
        if (!keepFaces.length) throw new Error('Deleting every face leaves nothing.');
        const { shape, free } = sew(c, keepFaces);
        if (f.heal && list === 'bodies') {
          const caps = loopsOf(free).map((loop) => fillLoop(c, loop));
          const healed = sew(c, [shape, ...caps]);
          if (healed.free.length) throw new Error('Could not close the part again after removing these faces.');
          bodies[Number(idx)] = c.solidOK(r.makeSolid([healed.shape as unknown as RT.Shell]) as unknown as Shape);
        } else if (list === 'bodies') {
          dropBodies.add(Number(idx));
          surfs.push(shape);
        } else surfs[Number(idx)] = shape;
      }
      c.setBodies(bodies.filter((_, i) => !dropBodies.has(i)));
      c.setSurfaces(surfs);
      return true;
    }
    case 'fillGaps': {
      // Cap every open boundary loop of the targeted open surface bodies, then
      // (optionally) rebuild each closed result as a solid. Closed solids have
      // no open edges to fill — use Delete Face to remove a boss or a hole.
      const targets: number[] = [];
      if (f.faces?.length) {
        for (const fr of f.faces) {
          const face = c.findFace(fr);
          if (!face) continue;
          const own = ownerOf(c, face);
          if (own?.list === 'surfaces' && !targets.includes(own.index)) targets.push(own.index);
        }
        if (!targets.length) throw new Error('Pick a face of an open surface to fill. A finished solid has no gaps — to remove a boss or a hole from a solid, use Delete Face with Heal.');
      } else {
        for (let i = 0; i < c.surfaces.length; i++) targets.push(i);
        if (!targets.length) throw new Error('There are no open surfaces or gaps to fill. (A finished solid is already closed; import or create an open surface first, or use Delete Face with Heal to remove a boss or hole.)');
      }
      const surfs = [...c.surfaces];
      const bodies = [...c.bodies];
      const drop = new Set<number>();
      let capped = 0;
      for (const si of targets) {
        const sewn = sew(c, surfs[si]!.faces);
        if (!sewn.free.length) continue; // already closed
        const caps = loopsOf(sewn.free).map((loop) => fillLoop(c, loop));
        capped += caps.length;
        const healed = sew(c, [sewn.shape, ...caps]);
        if (f.solidify && !healed.free.length) {
          bodies.push(c.solidOK(r.makeSolid([healed.shape as unknown as RT.Shell]) as unknown as Shape));
          drop.add(si);
        } else surfs[si] = healed.shape;
      }
      if (!capped) throw new Error('Nothing to fill — the selected surfaces have no open edges.');
      c.setSurfaces(surfs.filter((_, i) => !drop.has(i)));
      c.setBodies(bodies);
      return true;
    }
    case 'replaceFace': {
      const faces = f.faces.map(c.findFace).filter((x): x is RT.Face => !!x);
      if (!faces.length) throw new Error('Pick the faces to replace.');
      if (!f.tool) throw new Error('Pick the replacement surface.');
      const tf = c.findFace(f.tool);
      if (!tf) throw new Error('The replacement surface is gone.');
      const own = ownerOf(c, tf);
      const tool = own?.list === 'surfaces' ? c.surfaces[own.index]! : tf;
      const D = c.bbDiag();
      const bodies = [...c.bodies];
      for (const face of faces) {
        const bi = bodies.findIndex((b) => b.faces.some((x) => x.isSame(face)));
        if (bi < 0) throw new Error('Replace face works on faces of parts.');
        const n = unit(tup(face.normalAt()));
        const prism = c.solidOK(r.basicFaceExtrusion(face, new r.Vector(mul(n, D))));
        const grown = bodies[bi]!.fuse(prism);
        const pieces = splitWith(c, grown, tool);
        const far = add(tup(face.center), mul(n, D - 0.01));
        const kept = pieces.filter((p) => r.measureDistanceBetween(p, r.makeVertex(far)) > 1e-7);
        if (!kept.length || kept.length === pieces.length) throw new Error('The replacement surface must cover the whole face.');
        let out = c.fuseAll(kept);
        try { out = out.simplify(); } catch { /* keep */ }
        bodies[bi] = c.solidOK(out);
      }
      c.setBodies(bodies);
      return true;
    }
    case 'moveFace': {
      const faces = f.faces.map(c.findFace).filter((x): x is RT.Face => !!x);
      if (!faces.length) throw new Error('Pick the faces to move.');
      const d = c.ev(f.distance);
      if (!d) throw new Error('The distance must not be zero.');
      const slabs = faces.map((x) => thickFace(c, x, d));
      for (const s of slabs) c.apply(s, d > 0 ? 'add' : 'cut', f.id);
      simplifyAll(c);
      return true;
    }
    case 'script': {
      const p: Record<string, number> = {};
      for (const x of f.params) {
        if (!x.name.trim()) continue;
        try { p[x.name] = c.ev(x.expr); } catch (e) { throw new Error(`Input "${x.name}": ${e instanceof Error ? e.message : String(e)}`); }
      }
      const shape = runScript(r, f.code, p);
      c.apply(c.solidOK(shape), f.mode, f.id);
      return true;
    }
  }
  return false;
}

/** Simplifies bodies after face moves (merges split coplanar faces). */
function simplifyAll(c: XCtx) {
  c.setBodies(c.bodies.map((b) => { try { return b.simplify(); } catch { return b; } }));
}

/** Flat patterns of every sheet-metal part. */
export function flatsOf(c: XCtx, errors: Record<string, string>): Record<string, FlatPattern> {
  const out: Record<string, FlatPattern> = structuredClone(c.flats);
  for (const [id, sm] of c.sheets) {
    try {
      out[id] = flatPattern({ r: c.r, solidOK: c.solidOK }, sm, c.meshBody);
    } catch (e) {
      errors[id] = `Flat pattern: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return out;
}

