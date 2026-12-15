// Rebuilds a CAD document with OpenCascade (through replicad). Runs in the CAD worker.
import type * as RT from 'replicad';
import { evalExpr, resolveVariables } from '../expr';
import { sketchRegions, type Piece, type Region } from '../sketch/regions';
import { solveSketch } from '../sketch/solver';
import type { BodyMesh, BuildResult, CadDoc, EdgeInfo, EdgeRef, FaceInfo, FaceRef, Feature, PlaneRef, SkEntity, SketchFeature, Vec3 } from '../types';
import type { FeatureInfo } from '../featuresExtra';
import { configDoc } from '../config';
import { flatsOf, pathWire, runExtra, sampleWire, type XCtx } from './advanced';
import { cutOnSheet, type SheetModel } from './sheet';
import { fillPlaces, freePoints, tableRows } from './places';
import { curvatureOf } from './curvature';
import { NameRegistry, extrudedSide, facesNamed, revolvedSide, sharedEdges, surfOf, type Surf } from './naming';

type R = typeof RT;
type Shape = RT.Shape3D;

interface Frame {
  origin: Vec3;
  xDir: Vec3;
  yDir: Vec3;
  normal: Vec3;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const tup = (v: { toTuple(): number[] } | number[]): Vec3 => (Array.isArray(v) ? (v as Vec3) : (v.toTuple() as Vec3));

export const STD_FRAMES: Record<'XY' | 'XZ' | 'YZ', Frame> = {
  XY: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] },
  // front plane: normal toward the viewer (-Y), sketch Y is world Z
  XZ: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] },
  // right plane: sketch X is world Y, sketch Y is world Z
  YZ: { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] },
};

/** A frame on a planar face: x along the world axis least aligned with the normal. */
export function faceFrame(point: Vec3, normal: Vec3): Frame {
  const n = unit(normal);
  const axes: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  let best = axes[0]!, bd = Infinity;
  for (const a of axes) {
    const d = Math.abs(dot(a, n));
    if (d < bd - 1e-9) { bd = d; best = a; }
  }
  const x = unit(sub(best, mul(n, dot(best, n))));
  return { origin: point, xDir: x, yDir: cross(n, x), normal: n };
}

const toWorld = (f: Frame, p: [number, number]): Vec3 => add(f.origin, add(mul(f.xDir, p[0]), mul(f.yDir, p[1])));

export interface BuildOptions {
  /** Mesh tolerance (mm). */
  tolerance?: number;
  /** Return OpenCascade shapes too (for STEP export). */
  keepShapes?: boolean;
  /** Pre-loaded STEP imports by feature id (importSTEP is async). */
  imports?: Map<string, Shape>;
  /** Fonts loaded for text features. */
  fonts?: Set<string>;
  /** State after each feature prefix (worker-lifetime cache). */
  cache?: Map<string, BuildSnapshot>;
  /** Last successful result of each feature (worker lifetime), for "keep children frozen". */
  lastGood?: Map<string, LastGood>;
  /** Re-attach references that no longer resolve to the nearest matching face / edge (mutates the doc's refs). */
  repair?: boolean;
  /** Also measure the curvature at every mesh vertex. */
  curvature?: boolean;
}

export interface LastGood {
  frame?: Frame;
  regions?: Region[];
  solved?: BuildOutput['solved'][string];
  sketch?: BuildResult['sketches'][string];
  plane?: BuildResult['planes'][string];
  tool?: { shape: Shape; mode: string };
  curve?: RT.Wire;
}

export interface BuildSnapshot {
  bodies: Shape[];
  frames: Map<string, Frame>;
  regionsOf: Map<string, Region[]>;
  tools: Map<string, { shape: Shape; mode: string }>;
  errors: Record<string, string>;
  sketches: BuildResult['sketches'];
  planes: BuildResult['planes'];
  solved: BuildOutput['solved'];
  surfaces: Shape[];
  curves: Map<string, RT.Wire>;
  curvePts: Record<string, Float32Array>;
  sheets: Map<string, SheetModel>;
  flats: XCtx['flats'];
  info: Record<string, FeatureInfo>;
  /** Persistent face names recorded so far. */
  names: NameRegistry;
}

/** Short stable key for long prefix strings (FNV-1a, two lanes). */
function hashKey(s: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return `${s.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

export interface BuildOutput extends BuildResult {
  shapes?: Shape[];
  sheetModels?: Map<string, SheetModel>;
  /** References re-attached by a repair build. */
  repairs?: number;
  /** Two curvatures per vertex of every body, then every surface. */
  curv?: Float32Array[];
  solved: Record<string, { entities: SkEntity[]; dof: number; ok: boolean; failed: string[] }>;
}

export function buildDoc(r: R, doc0: CadDoc, opts: BuildOptions = {}): BuildOutput {
  const t0 = performance.now();
  const doc = configDoc(doc0);
  const { values } = resolveVariables(doc.variables);
  const ev = (e: string | number | undefined, d = 0) => (e === undefined || e === '' ? d : evalExpr(e, values));
  const errors: Record<string, string> = {};
  const sketches: BuildResult['sketches'] = {};
  const planes: BuildResult['planes'] = {};
  const solved: BuildOutput['solved'] = {};
  const frames = new Map<string, Frame>();
  const regionsOf = new Map<string, Region[]>();
  const tools = new Map<string, { shape: Shape; mode: string }>();
  let bodies: Shape[] = [];
  let surfaces: Shape[] = [];
  const curves = new Map<string, RT.Wire>();
  const curvePts: Record<string, Float32Array> = {};
  const sheets = new Map<string, SheetModel>();
  const loftFlats: XCtx['flats'] = {};
  const info: Record<string, FeatureInfo> = {};
  /** 'strict': a face ref must still touch its face (frozen children); 'relaxed': snap to the nearest (repair). */
  let refMode: 'normal' | 'strict' | 'relaxed' = 'normal';
  let repairs = 0;
  /** Persistent face names (engine/naming.ts). */
  let names = new NameRegistry();

  const limit = doc.rollback ?? doc.features.length;
  const feats = doc.features.slice(0, limit);

  // ---- references to geometry in the current bodies
  const allFaces = () => [...bodies, ...surfaces].flatMap((b) => b.faces);
  const allEdges = () => [...bodies, ...surfaces].flatMap((b) => b.edges);
  /** A face found by its persistent name: of the faces on the named surface, the one nearest the picked point. */
  const faceByName = (ref: FaceRef): RT.Face | null => {
    if (!ref.name) return null;
    let cands = facesNamed(names, ref.name, allFaces(), new Map());
    if (!cands.length) return null;
    if (cands.length > 1) {
      // a plane can carry faces on both sides (thin walls): keep the ones facing the picked way
      const facing = cands.filter((f) => {
        try { return f.geomType !== 'PLANE' || dot(tup(f.normalAt()), ref.normal) > 0; } catch { return true; }
      });
      if (facing.length) cands = facing;
    }
    let best = cands[0]!, bd = Infinity;
    if (cands.length > 1) for (const f of cands) {
      let d: number;
      try { d = r.measureDistanceBetween(f, r.makeVertex(ref.point)); } catch { d = len(sub(tup(f.center), ref.point)); }
      if (d < bd) { bd = d; best = f; }
    }
    if (refMode === 'relaxed') {
      try {
        ref.point = tup(best.center);
        ref.normal = tup(best.normalAt());
      } catch { /* keep */ }
    }
    return best;
  };
  const findFace = (ref: FaceRef): RT.Face | null => {
    // frozen children ('strict') keep the old rule: the face must still be where it was picked
    const named = refMode === 'strict' ? null : faceByName(ref);
    if (named) return named;
    let best: RT.Face | null = null, bd = Infinity;
    if (refMode === 'relaxed') {
      // nearest face of any orientation; the reference is re-attached to it
      for (const f of allFaces()) {
        let n: Vec3;
        try { n = tup(f.normalAt()); } catch { continue; }
        const d = r.measureDistanceBetween(f, r.makeVertex(ref.point)) + (1 - dot(n, unit(ref.normal))) * 10;
        if (d < bd) { bd = d; best = f; }
      }
      if (best) {
        const c = tup(best.center), n = tup(best.normalAt());
        if (len(sub(c, ref.point)) > 1e-6 || dot(n, ref.normal) < 1 - 1e-9) repairs++;
        ref.point = c;
        ref.normal = n;
      }
      return best;
    }
    for (const f of allFaces()) {
      let n: Vec3;
      try { n = tup(f.normalAt()); } catch { continue; }
      if (dot(n, ref.normal) < 0.9) continue;
      const d = len(sub(tup(f.center), ref.point));
      if (d < bd) { bd = d; best = f; }
    }
    if (best && refMode === 'strict' && r.measureDistanceBetween(best, r.makeVertex(ref.point)) > 1e-3) return null;
    return best;
  };
  /** An edge found by the persistent names of its two faces (the piece nearest the picked point). */
  const edgeByName = (ref: EdgeRef): RT.Edge | null => {
    if (!ref.faces) return null;
    const faces = allFaces(), surfs = new Map<RT.Face, Surf | null>();
    const a = facesNamed(names, ref.faces[0], faces, surfs);
    if (!a.length) return null;
    const b = facesNamed(names, ref.faces[1], faces, surfs);
    if (!b.length) return null;
    const cands = sharedEdges(a, b);
    if (!cands.length) return null;
    let best = cands[0]!, bd = Infinity;
    if (cands.length > 1) for (const e of cands) {
      let d = len(sub(tup(e.pointAt(0.5)), ref.point));
      if (ref.dir) try { d += (1 - Math.abs(dot(unit(tup(e.tangentAt(0.5))), unit(ref.dir)))) * 5; } catch { /* ignore */ }
      if (d < bd) { bd = d; best = e; }
    }
    if (refMode === 'relaxed') {
      ref.point = tup(best.pointAt(0.5));
      try { ref.dir = unit(tup(best.tangentAt(0.5))); } catch { /* keep */ }
    }
    return best;
  };
  const findEdge = (ref: EdgeRef): RT.Edge | null => {
    const named = refMode === 'strict' ? null : edgeByName(ref);
    if (named) return named;
    let best: RT.Edge | null = null, bd = Infinity;
    for (const e of allEdges()) {
      const m = tup(e.pointAt(0.5));
      let d = refMode === 'relaxed' ? r.measureDistanceBetween(e, r.makeVertex(ref.point)) : len(sub(m, ref.point));
      if (ref.dir) {
        try {
          const t = unit(tup(e.tangentAt(0.5)));
          d += (1 - Math.abs(dot(t, unit(ref.dir)))) * 5;
        } catch { /* ignore */ }
      }
      if (d < bd) { bd = d; best = e; }
    }
    if (refMode === 'relaxed' && best) {
      const m = tup(best.pointAt(0.5));
      if (len(sub(m, ref.point)) > 1e-6) repairs++;
      ref.point = m;
      try { ref.dir = unit(tup(best.tangentAt(0.5))); } catch { /* keep */ }
      return best;
    }
    return bd < (refMode === 'strict' ? 0.01 : 2) ? best : null;
  };
  const frameOf = (p: PlaneRef): Frame => {
    if (p.kind === 'std') return STD_FRAMES[p.name];
    if (p.kind === 'feature') {
      const f = frames.get(p.id);
      if (!f) throw new Error('The reference plane is missing (deleted or after this feature).');
      return f;
    }
    const face = findFace(p.face);
    if (!face) throw new Error('The face this was placed on is gone.');
    if (face.geomType !== 'PLANE') throw new Error('Sketches need a flat face.');
    if (refMode === 'relaxed') p.face.point = sub(p.face.point, mul(tup(face.normalAt()), dot(sub(p.face.point, tup(face.center)), tup(face.normalAt()))));
    const n = tup(face.normalAt());
    // keep the picked point, projected onto the face
    const c = tup(face.center);
    const q = sub(p.face.point, mul(n, dot(sub(p.face.point, c), n)));
    return faceFrame(q, n);
  };
  const rPlane = (f: Frame) => new r.Plane(f.origin, f.xDir, f.normal);

  // ---- region → replicad drawing (exact lines / arcs)
  /** Start point of a boundary piece (sketch-plane coords). */
  const pieceStart = (p: Piece): [number, number] => {
    if (p.t === 'circle') return [p.c[0] + p.r, p.c[1]];
    if (p.t === 'ellipse') { const cs = Math.cos(p.rot), sn = Math.sin(p.rot); return [p.c[0] + p.rx * cs, p.c[1] + p.rx * sn]; }
    if (p.t === 'spline') return p.pts[0] ?? [0, 0];
    return p.a;
  };
  const pieceDrawing = (pieces: Piece[]): RT.Drawing => {
    // whole-curve single-piece loops: draw them exactly
    if (pieces.length === 1) {
      const p = pieces[0]!;
      if (p.t === 'circle') return r.drawCircle(p.r).translate(p.c[0], p.c[1]);
      if (p.t === 'ellipse') return r.drawEllipse(p.rx, p.ry).rotate((p.rot * 180) / Math.PI).translate(p.c[0], p.c[1]);
      if (p.t === 'spline') return r.drawPointsInterpolation(p.pts, {}, { closeShape: true });
    }
    let pen = r.draw(pieceStart(pieces[0]!));
    for (const p of pieces) {
      if (p.t === 'line') pen = pen.lineTo(p.b);
      else if (p.t === 'arc') {
        const a0 = Math.atan2(p.a[1] - p.c[1], p.a[0] - p.c[0]);
        let sw = Math.atan2(p.b[1] - p.c[1], p.b[0] - p.c[0]) - a0;
        if (p.ccw) { while (sw <= 0) sw += Math.PI * 2; } else { while (sw >= 0) sw -= Math.PI * 2; }
        const am = a0 + sw / 2;
        pen = pen.threePointsArcTo(p.b, [p.c[0] + p.r * Math.cos(am), p.c[1] + p.r * Math.sin(am)]);
      } else if (p.t === 'spline') {
        // an open spline chained with other pieces: a smooth interpolation through its points
        for (let i = 1; i < p.pts.length; i++) pen = pen.smoothSplineTo(p.pts[i]!);
      } else if (p.t === 'ellipse') {
        // an ellipse only ever appears whole (handled above); as a guard, close with a line
        pen = pen.lineTo(pieceStart(p));
      }
    }
    return pen.close();
  };
  const regionDrawing = (reg: Region): RT.Drawing => {
    let d = pieceDrawing(reg.outer.pieces);
    for (const h of reg.holes) d = d.cut(pieceDrawing(h.pieces));
    return d;
  };
  const selectedRegions = (sketchId: string, picks?: number[]) => {
    const regs = regionsOf.get(sketchId);
    if (!regs) throw new Error('Pick a sketch.');
    if (!regs.length) throw new Error('The sketch has no closed shape to use.');
    const chosen = picks?.length ? picks.map((i) => regs[i]).filter((x): x is Region => !!x) : regs.filter((x) => x.defaultOn);
    if (!chosen.length) throw new Error('No region selected.');
    return chosen;
  };
  /** Selected regions as sketch factories (a replicad sketch is consumed by extrude / revolve). */
  const sketchOf = (sketchId: string, picks?: number[]) => {
    const f = frames.get(sketchId)!;
    const regs = selectedRegions(sketchId, picks);
    return {
      frame: f,
      regions: regs,
      sketches: regs.map((reg) => regionDrawing(reg).sketchOnPlane(rPlane(f)) as RT.Sketch),
      make: regs.map((reg) => () => regionDrawing(reg).sketchOnPlane(rPlane(f)) as RT.Sketch),
    };
  };
  /** OpenCascade can hand back inside-out solids (e.g. some revolves): flip them. */
  const solidOK = (s0: Shape): Shape => {
    let s = s0;
    // a compound holding a single solid is that solid (point-in-solid tests need a real solid)
    try {
      const sol = (s as unknown as { solids: Shape[] }).solids;
      if (sol.length === 1 && s.faces.length === sol[0]!.faces.length) s = sol[0]!;
    } catch { /* keep */ }
    try {
      if (r.measureVolume(s) < 0) return r.cast((s.wrapped as unknown as { Reversed(): never }).Reversed()) as Shape;
    } catch { /* keep */ }
    return s;
  };

  /** Splits shapes into groups in which no two bounding boxes overlap or touch: a group is one boolean operation. */
  const apartGroups = (shapes: Shape[]): Shape[][] => {
    const groups: Array<{ shapes: Shape[]; boxes: Array<readonly [readonly number[], readonly number[]]> }> = [];
    for (const s of shapes) {
      const a = s.boundingBox.bounds;
      const hits = (b: readonly [readonly number[], readonly number[]]) => [0, 1, 2].every((k) => a[0][k]! <= b[1][k]! + 1e-6 && b[0][k]! <= a[1][k]! + 1e-6);
      let g = groups.find((x) => !x.boxes.some(hits));
      if (!g) groups.push((g = { shapes: [], boxes: [] }));
      g.shapes.push(s);
      g.boxes.push(a);
    }
    return groups.map((g) => g.shapes);
  };
  const fuseAll = (shapes: Shape[]): Shape => shapes.reduce((a, b) => a.fuse(b));
  const bbDiag = () => {
    let d = 100;
    for (const b of bodies) {
      const bb = b.boundingBox;
      d = Math.max(d, Math.hypot(bb.width, bb.height, bb.depth) + len(tup(bb.center)) * 2);
    }
    return d * 2;
  };
  // 'add' = SolidWorks "Merge result": fuse with every body the tool overlaps or touches face to face
  const apply = (tool: Shape, mode: string, id: string, touch = true) => {
    tools.set(id, { shape: tool, mode });
    if (mode === 'new' || !bodies.length) {
      if (mode === 'cut' || mode === 'intersect') throw new Error('There is no body to cut yet. Use "New body" first.');
      bodies.push(tool);
      return;
    }
    if (mode === 'add') {
      // fuse with every body it touches; separate bodies stay separate
      const touching: Shape[] = [], rest: Shape[] = [];
      for (const b of bodies) {
        let hit = false;
        try {
          const i = b.intersect(tool);
          hit = i.faces.length > 0;
        } catch { hit = false; }
        // face-to-face contact merges too
        if (!hit && touch) try { hit = r.measureDistanceBetween(b, tool) < 1e-6; } catch { /* separate */ }
        (hit ? touching : rest).push(b);
      }
      bodies = touching.length ? [...rest, fuseAll([...touching, tool])] : [...bodies, tool];
      return;
    }
    if (mode === 'cut') bodies = bodies.map((b) => b.cut(tool)).filter((b) => b.faces.length);
    if (mode === 'intersect') bodies = bodies.map((b) => b.intersect(tool)).filter((b) => b.faces.length);
  };

  // ---- persistent names for the faces sketch-based features create
  type WPiece = { t: 'line'; a: Vec3; b: Vec3 } | { t: 'arc' | 'circle'; c: Vec3; r: number };
  const worldPieces = (frame: Frame, regs: Region[]) => {
    const out: Array<{ src: string; p: WPiece }> = [];
    for (const reg of regs) for (const loop of [reg.outer, ...reg.holes]) for (const pc of loop.pieces) {
      if (!pc.src) continue;
      // ellipse / spline sides have no analytic surface: they fall back to geometric naming (skipped here)
      if (pc.t === 'line') out.push({ src: pc.src, p: { t: 'line', a: toWorld(frame, pc.a), b: toWorld(frame, pc.b) } });
      else if (pc.t === 'arc' || pc.t === 'circle') out.push({ src: pc.src, p: { t: pc.t, c: toWorld(frame, pc.c), r: pc.r } });
    }
    return out;
  };
  /** Extrude: one name per sketch curve (side walls) and the two caps, at offsets `caps` along `dir`. */
  const nameExtrude = (id: string, frame: Frame, regs: Region[], dir: Vec3, draft: number, caps: [number, number] | null) => {
    if (!draft) for (const { src, p } of worldPieces(frame, regs)) {
      const s = extrudedSide(p, dir);
      if (s) names.set(`${id}:side:${src}`, s);
    }
    if (caps) {
      names.set(`${id}:start`, { k: 'plane', o: add(frame.origin, mul(dir, caps[0])), n: dir });
      names.set(`${id}:end`, { k: 'plane', o: add(frame.origin, mul(dir, caps[1])), n: dir });
    }
  };
  /** Revolve: walls that are planes, cylinders or spheres, and the start / end faces of a partial revolve. */
  const nameRevolve = (id: string, frame: Frame, regs: Region[], axisPoint: Vec3, axisDir: Vec3, angle: number) => {
    for (const { src, p } of worldPieces(frame, regs)) {
      const s = revolvedSide(p, axisPoint, axisDir);
      if (s) names.set(`${id}:side:${src}`, s);
    }
    if (Math.abs(angle) < 360 - 1e-9) {
      const k = unit(axisDir), th = (angle * Math.PI) / 180, v = frame.normal;
      // Rodrigues rotation of the sketch normal about the axis
      const rot = add(add(mul(v, Math.cos(th)), mul(cross(k, v), Math.sin(th))), mul(k, dot(k, v) * (1 - Math.cos(th))));
      names.set(`${id}:start`, { k: 'plane', o: axisPoint, n: frame.normal });
      names.set(`${id}:end`, { k: 'plane', o: axisPoint, n: unit(rot) });
    }
  };
  /** Copies persistent names onto a mesh's face / edge info (same order as the shape's faces / edges). */
  const nameMesh = (b: Shape, m: BodyMesh) => {
    const fs = b.faces;
    const fNames = fs.map((f) => names.nameOf(surfOf(f)));
    fs.forEach((_, i) => { if (m.faces[i] && fNames[i]) m.faces[i]!.name = fNames[i]; });
    const es = b.edges;
    const byHash = new Map<number, number[]>();
    es.forEach((e, i) => { const l = byHash.get(e.hashCode) ?? []; l.push(i); byHash.set(e.hashCode, l); });
    const owners: string[][] = es.map(() => []);
    fs.forEach((f, fi) => {
      const nm = fNames[fi];
      if (!nm) return;
      for (const e of f.edges) for (const k of byHash.get(e.hashCode) ?? []) {
        if (es[k]!.isSame(e) && !owners[k]!.includes(nm)) owners[k]!.push(nm);
      }
    });
    owners.forEach((o, i) => { if (o.length === 2 && m.edges[i]) m.edges[i]!.faces = [o[0]!, o[1]!]; });
  };

  const xctx: XCtx = {
    r, ev, values,
    get bodies() { return bodies; },
    setBodies: (b) => { bodies = b; },
    get surfaces() { return surfaces; },
    setSurfaces: (x) => { surfaces = x; },
    frames, regionsOf, solved, curves, curvePts, sheets, flats: loftFlats, info,
    findFace, findEdge, frameOf, rPlane, selectedRegions, regionDrawing, solidOK, fuseAll, bbDiag,
    // advanced features also merge with parts they only touch face to face (ribs, thickened faces)
    apply: (tool, mode, id) => apply(tool, mode, id, true),
    meshBody: (s) => meshBody(r, s, opts.tolerance ?? 0.05),
  };

  // Resume from the longest cached prefix (editing a late feature does not rebuild the early ones).
  const prefixKeys: string[] = [];
  {
    let k = (opts.repair ? 'repair|' : '') + JSON.stringify(doc.variables) + '|' + (opts.fonts ? [...opts.fonts].sort().join() : '') + '|' + (opts.imports ? [...opts.imports.keys()].join() : '');
    for (const f of feats) {
      k = k + '|' + JSON.stringify(f);
      prefixKeys.push(k.length > 200 ? hashKey(k) : k);
    }
  }
  let start = 0;
  if (opts.cache) {
    for (let i = feats.length - 1; i >= 0; i--) {
      const snap = opts.cache.get(prefixKeys[i]!);
      if (!snap) continue;
      bodies = [...snap.bodies];
      for (const [a, b] of snap.frames) frames.set(a, b);
      for (const [a, b] of snap.regionsOf) regionsOf.set(a, b);
      for (const [a, b] of snap.tools) tools.set(a, b);
      Object.assign(errors, snap.errors);
      Object.assign(sketches, snap.sketches);
      Object.assign(planes, snap.planes);
      Object.assign(solved, snap.solved);
      surfaces = [...snap.surfaces];
      for (const [a, b] of snap.curves) curves.set(a, b);
      Object.assign(curvePts, snap.curvePts);
      for (const [a, b] of snap.sheets) sheets.set(a, b);
      Object.assign(loftFlats, snap.flats);
      Object.assign(info, snap.info);
      names = new NameRegistry(snap.names);
      opts.cache.delete(prefixKeys[i]!);
      opts.cache.set(prefixKeys[i]!, snap); // most recently used
      start = i + 1;
      break;
    }
  }
  const freezeFrom = feats.findIndex((f) => f.suppressed && f.freezeChildren);
  const goodKey = (id: string) => `${doc.id}|${id}`;
  const msgOf = (err: unknown) => (err instanceof Error ? err.message : typeof err === 'string' ? err : 'OpenCascade could not build this feature. A radius or thickness may be too big for the shape, or a reference moved.');
  const firstSuppressed = feats.findIndex((f) => f.suppressed);
  const remember = (feat: Feature) => {
    // results built while something above is suppressed are not the "real" ones to freeze
    if (!opts.lastGood || (firstSuppressed >= 0 && feats.indexOf(feat) > firstSuppressed)) return;
    const g: LastGood = {};
    if (frames.has(feat.id)) g.frame = frames.get(feat.id);
    if (regionsOf.has(feat.id)) g.regions = regionsOf.get(feat.id);
    if (solved[feat.id]) g.solved = solved[feat.id];
    if (sketches[feat.id]) g.sketch = sketches[feat.id];
    if (planes[feat.id]) g.plane = planes[feat.id];
    if (tools.has(feat.id)) g.tool = tools.get(feat.id);
    if (curves.has(feat.id)) g.curve = curves.get(feat.id);
    opts.lastGood.set(goodKey(feat.id), g);
    if (opts.lastGood.size > 2000) opts.lastGood.delete(opts.lastGood.keys().next().value!);
  };
  /** A frozen child: reuse what it produced last time instead of failing. */
  const thaw = (feat: Feature): boolean => {
    const g = opts.lastGood?.get(goodKey(feat.id));
    if (!g) return false;
    if (g.frame) frames.set(feat.id, g.frame);
    if (g.regions) regionsOf.set(feat.id, g.regions);
    if (g.solved) solved[feat.id] = g.solved;
    if (g.sketch) sketches[feat.id] = g.sketch;
    if (g.plane) planes[feat.id] = g.plane;
    if (g.curve) curves.set(feat.id, g.curve);
    if (g.tool) apply(g.tool.shape, g.tool.mode === 'new' && bodies.length ? 'new' : g.tool.mode, feat.id);
    return !!(g.frame || g.tool || g.curve);
  };
  for (let i = start; i < feats.length; i++) {
    const feat = feats[i]!;
    info[feat.id] = { ...info[feat.id], bodiesBefore: bodies.length };
    if (!feat.suppressed) {
      const frozenZone = freezeFrom >= 0 && i > freezeFrom;
      refMode = frozenZone ? 'strict' : 'normal';
      try {
        runFeature(feat);
        remember(feat);
      } catch (err) {
        let msg: string | null = msgOf(err);
        if (opts.repair) {
          const before = repairs;
          refMode = 'relaxed';
          try {
            runFeature(feat);
            remember(feat);
            msg = null;
            info[feat.id] = { ...info[feat.id], repaired: repairs - before };
          } catch (e2) {
            msg = msgOf(e2);
          }
        }
        if (msg && frozenZone && thaw(feat)) {
          msg = null;
          info[feat.id] = { ...info[feat.id], frozen: true, note: 'Frozen: uses its last built geometry while its parent is suppressed.' };
        }
        if (msg) errors[feat.id] = msg;
      }
      refMode = 'normal';
    }
    if (opts.cache) {
      opts.cache.set(prefixKeys[i]!, { bodies: [...bodies], frames: new Map(frames), regionsOf: new Map(regionsOf), tools: new Map(tools), errors: { ...errors }, sketches: { ...sketches }, planes: { ...planes }, solved: { ...solved }, surfaces: [...surfaces], curves: new Map(curves), curvePts: { ...curvePts }, sheets: new Map(sheets), flats: { ...loftFlats }, info: { ...info }, names: new NameRegistry(names) });
      while (opts.cache.size > 60) opts.cache.delete(opts.cache.keys().next().value!);
    }
  }

  function runFeature(feat: Feature) {
    if (runExtra(xctx, feat)) return;
    switch (feat.type) {
      case 'sketch': {
        const f = frameOf(feat.plane);
        frames.set(feat.id, f);
        const vals: Record<string, number> = {};
        for (const c of feat.constraints) if (c.value !== undefined) vals[c.id] = ev(c.value);
        const s = solveSketch(feat.entities, feat.constraints, vals);
        solved[feat.id] = { entities: s.entities, dof: s.dof, ok: s.ok, failed: s.failed };
        const regs = sketchRegions(s.entities);
        regionsOf.set(feat.id, regs);
        sketches[feat.id] = { origin: f.origin, xDir: f.xDir, yDir: f.yDir, normal: f.normal, regions: regs.length };
        if (!s.ok) throw new Error(`The sketch constraints conflict (${s.failed.length} not met).`);
        return;
      }
      case 'plane': {
        const mode = feat.planeMode ?? 'offset';
        let fr: Frame;
        if (mode === 'midplane') {
          const f1 = frameOf(feat.base);
          const f2 = frameOf(feat.base2 ?? { kind: 'std', name: 'XY' });
          const origin = mul(add(f1.origin, f2.origin), 0.5);
          const n2 = dot(f1.normal, f2.normal) < 0 ? mul(f2.normal, -1) : f2.normal;
          const nSum = add(f1.normal, n2);
          const normal = len(nSum) > 1e-6 ? unit(nSum) : f1.normal;
          const xProj = sub(f1.xDir, mul(normal, dot(f1.xDir, normal)));
          const xDir = len(xProj) > 1e-6 ? unit(xProj) : faceFrame(origin, normal).xDir;
          const yDir = unit(cross(normal, xDir));
          fr = { origin, xDir, yDir, normal };
        } else if (mode === 'threePoint') {
          const pts = feat.pts ?? [[0, 0, 0], [10, 0, 0], [0, 10, 0]];
          const [p0, p1, p2] = pts;
          const v1 = sub(p1, p0);
          const v2 = sub(p2, p0);
          const nRaw = cross(v1, v2);
          if (len(nRaw) < 1e-9) throw new Error('The three points are collinear; pick three points not on one line.');
          const normal = unit(nRaw);
          const xDir = unit(v1);
          const yDir = unit(cross(normal, xDir));
          fr = { origin: p0, xDir, yDir, normal };
        } else {
          const base = frameOf(feat.base);
          const off = ev(feat.offset);
          const a = (ev(feat.angle, 0) * Math.PI) / 180;
          const n = unit(add(mul(base.normal, Math.cos(a)), mul(base.yDir, -Math.sin(a))));
          const y = unit(cross(n, base.xDir));
          fr = { origin: add(base.origin, mul(base.normal, off)), xDir: base.xDir, yDir: y, normal: n };
        }
        frames.set(feat.id, fr);
        planes[feat.id] = { origin: fr.origin, xDir: fr.xDir, normal: fr.normal };
        return;
      }
      case 'extrude': {
        const upToKind = feat.extent === 'surface' || feat.extent === 'offset' || feat.extent === 'next' || feat.extent === 'body';
        const d1 = feat.extent === 'through' ? bbDiag() : upToKind ? 1 : ev(feat.distance);
        if (!(Math.abs(d1) > 1e-6)) throw new Error('The distance must not be zero.');
        if (feat.thin && upToKind) throw new Error('A thin feature supports Blind, Mid Plane, Two Directions and Through All.');
        if (feat.thin) {
          const frame = frames.get(feat.sketch);
          if (!frame) throw new Error('Pick a sketch.');
          const thinT = ev(feat.thinThickness, 2);
          if (!(thinT > 1e-6)) throw new Error('Thin wall thickness must be above zero.');
          const side = feat.thinSide ?? 'out';
          const n = feat.flip ? mul(frame.normal, -1) : frame.normal;
          const draft = ev(feat.draft, 0);
          const drawPoly = (poly: Array<[number, number]>): RT.Drawing => {
            let pen = r.draw(poly[0]!);
            for (let i = 1; i < poly.length; i++) pen = pen.lineTo(poly[i]!);
            return pen.close();
          };
          const offsetPoly = (poly: Array<[number, number]>, dist: number): Array<[number, number]> => {
            // Ensure CCW so outward normal is (dy, -dx)
            let area2 = 0;
            for (let i = 0; i < poly.length; i++) {
              const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
              area2 += a[0] * b[1] - b[0] * a[1];
            }
            const pts = area2 < 0 ? [...poly].reverse() : poly;
            const out: Array<[number, number]> = [];
            const m = pts.length;
            for (let i = 0; i < m; i++) {
              const prev = pts[(i - 1 + m) % m]!, cur = pts[i]!, nxt = pts[(i + 1) % m]!;
              const e1x = cur[0] - prev[0], e1y = cur[1] - prev[1], l1 = Math.hypot(e1x, e1y) || 1;
              const e2x = nxt[0] - cur[0], e2y = nxt[1] - cur[1], l2 = Math.hypot(e2x, e2y) || 1;
              // Outward unit normals for CCW loop
              const n1x = e1y / l1, n1y = -e1x / l1;
              const n2x = e2y / l2, n2y = -e2x / l2;
              let bx = n1x + n2x, by = n1y + n2y;
              const bl = Math.hypot(bx, by);
              if (bl < 1e-6) {
                out.push([cur[0] + n1x * dist, cur[1] + n1y * dist]);
              } else {
                bx /= bl; by /= bl;
                const cosHalf = Math.max(0.25, bx * n1x + by * n1y);
                const k = dist / cosHalf;
                out.push([cur[0] + bx * k, cur[1] + by * k]);
              }
            }
            return out;
          };
          const safeOffsetDrawing = (d: RT.Drawing, delta: number, fallbackPoly: Array<[number, number]>): RT.Drawing => {
            try {
              const bb0 = d.boundingBox.bounds;
              const diag0 = Math.hypot(bb0[1][0] - bb0[0][0], bb0[1][1] - bb0[0][1]);
              let off = d.offset(delta, { lineJoinType: 'miter' });
              const bb1 = off.boundingBox.bounds;
              const diag1 = Math.hypot(bb1[1][0] - bb1[0][0], bb1[1][1] - bb1[0][1]);
              if ((delta > 0 && diag1 < diag0 - 1e-5) || (delta < 0 && diag1 > diag0 + 1e-5)) {
                off = d.offset(-delta, { lineJoinType: 'miter' });
              }
              return off;
            } catch {
              return drawPoly(offsetPoly(fallbackPoly, delta));
            }
          };
          const thinDrawings: RT.Drawing[] = [];
          const regs = regionsOf.get(feat.sketch) ?? [];
          if (regs.length > 0) {
            const chosen = selectedRegions(feat.sketch, feat.regions);
            for (const reg of chosen) {
              const outerPieces = reg.outer.pieces;
              if (outerPieces.length === 1 && outerPieces[0]!.t === 'circle' && !reg.holes.length) {
                const c = outerPieces[0]!;
                const rOut = side === 'out' ? c.r + thinT : side === 'mid' ? c.r + thinT / 2 : c.r;
                const rIn = side === 'out' ? c.r : side === 'mid' ? c.r - thinT / 2 : c.r - thinT;
                if (!(rIn > 1e-4)) throw new Error('Thin wall thickness is too large for this circle.');
                thinDrawings.push(r.drawCircle(rOut).cut(r.drawCircle(rIn)).translate(c.c[0], c.c[1]));
              } else {
                const base = regionDrawing(reg);
                if (side === 'out') {
                  thinDrawings.push(safeOffsetDrawing(base, thinT, reg.outer.poly).cut(base));
                } else if (side === 'in') {
                  thinDrawings.push(base.cut(safeOffsetDrawing(base, -thinT, reg.outer.poly)));
                } else {
                  const outD = safeOffsetDrawing(base, thinT / 2, reg.outer.poly);
                  const inD = safeOffsetDrawing(base, -thinT / 2, reg.outer.poly);
                  thinDrawings.push(outD.cut(inD));
                }
              }
            }
          } else {
            // Open sketch chain: thicken each connected chain of lines / arcs into a closed wall strip
            const ents = solved[feat.sketch]?.entities ?? [];
            const ptsMap = new Map(ents.filter((e) => e.t === 'point').map((e) => [e.id, [(e as { x: number }).x, (e as { y: number }).y] as [number, number]]));
            const segs: Array<Array<[number, number]>> = [];
            for (const e of ents) {
              if (e.t === 'point' || (e as { construction?: boolean }).construction) continue;
              if (e.t === 'line') {
                const a = ptsMap.get(e.a), b = ptsMap.get(e.b);
                if (a && b && Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6) segs.push([a, b]);
              } else if (e.t === 'arc') {
                const cc = ptsMap.get(e.c), a = ptsMap.get(e.a), b = ptsMap.get(e.b);
                if (!cc || !a || !b) continue;
                const rr = Math.hypot(a[0] - cc[0], a[1] - cc[1]);
                if (rr < 1e-6) continue;
                const a0 = Math.atan2(a[1] - cc[1], a[0] - cc[0]);
                let sw = Math.atan2(b[1] - cc[1], b[0] - cc[0]) - a0;
                while (sw <= 1e-9) sw += Math.PI * 2;
                const steps = Math.max(6, Math.round((sw / (Math.PI * 2)) * 36));
                const poly: Array<[number, number]> = [];
                for (let s = 0; s <= steps; s++) {
                  const th = a0 + (sw * s) / steps;
                  poly.push([cc[0] + rr * Math.cos(th), cc[1] + rr * Math.sin(th)]);
                }
                segs.push(poly);
              }
            }
            if (!segs.length) throw new Error('Draw a closed shape or open lines/arcs for a thin extrude.');
            const near2 = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4;
            const chains: Array<Array<[number, number]>> = [];
            const rest = [...segs];
            while (rest.length) {
              const chain = [...rest.shift()!];
              let grew = true;
              while (rest.length && grew) {
                grew = false;
                for (let i = 0; i < rest.length; i++) {
                  const seg = rest[i]!;
                  const h = chain[0]!, t = chain[chain.length - 1]!;
                  if (near2(seg[0]!, t)) chain.push(...seg.slice(1));
                  else if (near2(seg[seg.length - 1]!, t)) chain.push(...[...seg].reverse().slice(1));
                  else if (near2(seg[seg.length - 1]!, h)) chain.unshift(...seg.slice(0, -1));
                  else if (near2(seg[0]!, h)) chain.unshift(...[...seg].reverse().slice(0, -1));
                  else continue;
                  rest.splice(i, 1);
                  grew = true;
                  break;
                }
              }
              chains.push(chain);
            }
            const dL = side === 'out' ? thinT : side === 'mid' ? thinT / 2 : 0;
            const dR = side === 'out' ? 0 : side === 'mid' ? -thinT / 2 : -thinT;
            for (const chain of chains) {
              if (chain.length < 2) continue;
              const leftPts: Array<[number, number]> = [];
              const rightPts: Array<[number, number]> = [];
              for (let i = 0; i < chain.length; i++) {
                const cur = chain[i]!;
                let nx = 0, ny = 0, scale = 1;
                if (i === 0) {
                  const dx = chain[1]![0] - cur[0], dy = chain[1]![1] - cur[1], l = Math.hypot(dx, dy) || 1;
                  nx = -dy / l; ny = dx / l;
                } else if (i === chain.length - 1) {
                  const dx = cur[0] - chain[i - 1]![0], dy = cur[1] - chain[i - 1]![1], l = Math.hypot(dx, dy) || 1;
                  nx = -dy / l; ny = dx / l;
                } else {
                  const dx1 = cur[0] - chain[i - 1]![0], dy1 = cur[1] - chain[i - 1]![1], l1 = Math.hypot(dx1, dy1) || 1;
                  const dx2 = chain[i + 1]![0] - cur[0], dy2 = chain[i + 1]![1] - cur[1], l2 = Math.hypot(dx2, dy2) || 1;
                  const n1x = -dy1 / l1, n1y = dx1 / l1;
                  const n2x = -dy2 / l2, n2y = dx2 / l2;
                  const bx = n1x + n2x, by = n1y + n2y, bl = Math.hypot(bx, by);
                  if (bl < 1e-6) { nx = n1x; ny = n1y; }
                  else {
                    nx = bx / bl; ny = by / bl;
                    scale = 1 / Math.max(0.25, nx * n1x + ny * n1y);
                  }
                }
                leftPts.push([cur[0] + nx * dL * scale, cur[1] + ny * dL * scale]);
                rightPts.push([cur[0] + nx * dR * scale, cur[1] + ny * dR * scale]);
              }
              const loop = [...leftPts, ...rightPts.reverse()];
              thinDrawings.push(drawPoly(loop));
            }
          }
          if (!thinDrawings.length) throw new Error('Could not construct thin feature profile.');
          const thinParts: Shape[] = [];
          for (const td of thinDrawings) {
            const goThin = (dist: number, dir: Vec3, origin?: Vec3): Shape => {
              const sk = td.sketchOnPlane(rPlane(frame)) as RT.Sketch;
              const opt: Record<string, unknown> = { extrusionDirection: dir, ...(origin ? { origin } : {}) };
              if (draft) {
                const bb = td.boundingBox.bounds;
                const sz = Math.max(1e-3, Math.min(bb[1][0] - bb[0][0], bb[1][1] - bb[0][1]));
                const dt = Math.abs(dist) * Math.tan((draft * Math.PI) / 180);
                opt.extrusionProfile = { profile: 'linear' as const, endFactor: Math.max(0.01, 1 - (2 * dt) / sz) };
              }
              return solidOK(sk.extrude(dist, opt));
            };
            if (feat.extent === 'symmetric') thinParts.push(goThin(d1, n, sub(frame.origin, mul(n, d1 / 2))));
            else if (feat.extent === 'two') {
              thinParts.push(goThin(d1, n));
              const d2 = ev(feat.distance2, d1);
              if (Math.abs(d2) > 1e-6) thinParts.push(goThin(d2, mul(n, -1)));
            } else if (feat.extent === 'through' && feat.mode === 'cut') thinParts.push(goThin(d1 * 2, n, sub(frame.origin, mul(n, d1))));
            else thinParts.push(goThin(d1, n));
          }
          apply(fuseAll(thinParts), feat.mode, feat.id);
          return;
        }
        const { frame, make, regions } = sketchOf(feat.sketch, feat.regions);
        const n = feat.flip ? mul(frame.normal, -1) : frame.normal;
        const draft = ev(feat.draft, 0);
        const draftedLoop = (pieces: Piece[], delta: number, dist: number, dir: Vec3, orig: Vec3): Shape => {
          const d0 = pieceDrawing(pieces);
          const pStart = new r.Plane(orig, frame.xDir, frame.normal);
          const pEnd = new r.Plane(add(orig, mul(dir, dist)), frame.xDir, frame.normal);
          const w0 = (d0.sketchOnPlane(pStart) as RT.Sketch).wire;
          if (Math.abs(delta) > 1e-6) {
            try {
              const wBase = (d0.sketchOnPlane(pEnd) as RT.Sketch).wire;
              const bb0 = wBase.boundingBox;
              const diag0 = Math.hypot(bb0.width, bb0.height, bb0.depth);
              let w1 = wBase.clone().offset2D(delta, 'intersection');
              const bb1 = w1.boundingBox;
              const diag1 = Math.hypot(bb1.width, bb1.height, bb1.depth);
              // Flip sign if the wire orientation caused offset2D to go the opposite way
              if ((delta < 0 && diag1 > diag0 + 1e-5) || (delta > 0 && diag1 < diag0 - 1e-5)) {
                w1 = wBase.clone().offset2D(-delta, 'intersection');
              }
              return solidOK(r.loft([w0, w1], { ruled: true }, false));
            } catch {
              // Fallback: exact per-axis scaling so both X and Y walls taper at the requested draft angle
              const bb = d0.boundingBox.bounds;
              const w = Math.max(1e-3, bb[1][0] - bb[0][0]);
              const h = Math.max(1e-3, bb[1][1] - bb[0][1]);
              const cx = (bb[0][0] + bb[1][0]) / 2;
              const cy = (bb[0][1] + bb[1][1]) / 2;
              const sx = Math.max(0.01, (w + 2 * delta) / w);
              const sy = Math.max(0.01, (h + 2 * delta) / h);
              const dEnd = d0.stretch(sx, [1, 0], [cx, cy]).stretch(sy, [0, 1], [cx, cy]);
              const w1 = (dEnd.sketchOnPlane(pEnd) as RT.Sketch).wire;
              return solidOK(r.loft([w0, w1], { ruled: true }, false));
            }
          }
          return solidOK((d0.sketchOnPlane(pStart) as RT.Sketch).extrude(dist, { extrusionDirection: dir }));
        };
        // SolidWorks Up To Surface / Offset From Surface: the end is a flat face of the model (any angle).
        let dd = d1;
        let slab: Shape | null = null;
        let parallelEnd = true;
        if (upToKind) {
          let sf: Surf | null;
          if (feat.extent === 'next' || feat.extent === 'body') {
            // Up To Next / Up To Body: find the nearest flat face the extrusion runs into by probing
            // with a long prism of the profile and intersecting the candidate bodies. (OpenCascade's
            // BRepFeat "until" prism is not in this kernel build, so we resolve the stop face here.)
            const big = bbDiag() * 4 + 10;
            const probe = fuseAll(make.map((mk) => solidOK(mk().extrude(big, { extrusionDirection: n }))));
            let targets: Shape[];
            if (feat.extent === 'body') {
              const tb = bodies[feat.upToBody ?? -1];
              if (!tb) throw new Error('Pick the body to extrude up to.');
              targets = [tb];
            } else {
              if (!bodies.length) throw new Error('There is no body ahead to stop at. Use Blind or Through All.');
              targets = bodies.slice();
            }
            let best: Surf | null = null, bestT = Infinity;
            for (const tb of targets) {
              let common: Shape;
              try { common = tb.intersect(probe) as Shape; } catch { continue; }
              if (!common || !common.faces.length) continue;
              for (const face of common.faces) {
                const s = surfOf(face);
                if (!s || s.k !== 'plane') continue;
                if (Math.abs(dot(s.n, n)) < 1e-3) continue; // a side face parallel to the extrusion is not a stop
                let tmin = Infinity;
                for (const e of face.edges) for (const p of [tup(e.startPoint), tup(e.endPoint)]) {
                  const t = dot(sub(p, frame.origin), n);
                  if (t > 1e-6) tmin = Math.min(tmin, t);
                }
                if (tmin < bestT) { bestT = tmin; best = s; }
              }
            }
            if (!best) throw new Error(feat.extent === 'body'
              ? 'The extrusion does not reach that body ahead of the sketch. Flip the direction or pick another body.'
              : 'Nothing ahead to stop at. Use Blind or Through All, or flip the direction.');
            sf = best;
          } else {
            if (!feat.upTo) throw new Error('Pick the face to extrude up to.');
            const tf = findFace(feat.upTo);
            if (!tf) throw new Error('The up-to face is gone. Pick it again.');
            sf = surfOf(tf);
          }
          if (!sf || sf.k !== 'plane') throw new Error('Up To needs a flat stop face (curved faces are not supported yet).');
          const dn0 = dot(n, sf.n);
          if (Math.abs(dn0) < 1e-6) throw new Error('The end face is parallel to the extrude direction.');
          const far: Vec3 = dn0 > 0 ? sf.n : mul(sf.n, -1);
          const off = feat.extent === 'offset' ? ev(feat.upToOffset, 0) : 0;
          const o = sub(sf.o, mul(far, off));
          const dn = dot(n, far);
          let tMin = Infinity, tMax = -Infinity;
          for (const reg of regions) for (const [x, y] of reg.outer.poly) {
            const P = add(frame.origin, add(mul(frame.xDir, x), mul(frame.yDir, y)));
            const t = dot(sub(o, P), far) / dn;
            tMin = Math.min(tMin, t); tMax = Math.max(tMax, t);
          }
          if (!(tMin > 1e-6)) throw new Error('The end face is behind the sketch or crosses it. Use Reverse direction or pick another face.');
          parallelEnd = Math.abs(dn) > 1 - 1e-9;
          if (parallelEnd) dd = tMin;
          else {
            const big = bbDiag() + tMax;
            dd = tMax + 1;
            const ax: Vec3 = Math.abs(far[2]) < 0.9 ? unit(cross(far, [0, 0, 1])) : unit(cross(far, [1, 0, 0]));
            const pl = new r.Plane(o, ax, far);
            slab = solidOK((r.drawRectangle(big * 4, big * 4).sketchOnPlane(pl) as RT.Sketch).extrude(big * 2));
          }
        }
        const parts: Shape[] = [];
        for (let k = 0; k < make.length; k++) {
          const reg = regions[k]!;
          const go = (dist: number, dir: Vec3, origin?: Vec3): Shape => {
            if (!draft) {
              return solidOK(make[k]!().extrude(dist, { extrusionDirection: dir, ...(origin ? { origin } : {}) }));
            }
            const orig = origin ?? frame.origin;
            const dt = Math.abs(dist) * Math.tan((draft * Math.PI) / 180);
            try {
              let s = draftedLoop(reg.outer.pieces, -dt, dist, dir, orig);
              for (const hole of reg.holes) s = solidOK(s.cut(draftedLoop(hole.pieces, dt, dist, dir, orig)));
              return s;
            } catch {
              const poly = reg.outer.poly;
              let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
              for (const p of poly) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
              const size = Math.max(1e-3, Math.min(x1 - x0, y1 - y0));
              const profile = { profile: 'linear' as const, endFactor: Math.max(0.01, 1 - (2 * dt) / size) };
              return solidOK(make[k]!().extrude(dist, { extrusionDirection: dir, extrusionProfile: profile, ...(origin ? { origin } : {}) }));
            }
          };
          if (feat.extent === 'symmetric') parts.push(go(d1, n, sub(frame.origin, mul(n, d1 / 2))));
          else if (feat.extent === 'two') {
            parts.push(go(d1, n));
            const d2 = ev(feat.distance2, d1);
            if (Math.abs(d2) > 1e-6) parts.push(go(d2, mul(n, -1)));
          } else if (feat.extent === 'through' && feat.mode === 'cut') parts.push(go(d1 * 2, n, sub(frame.origin, mul(n, d1))));
          else parts.push(go(dd, n));
        }
        if (slab) for (let k = 0; k < parts.length; k++) parts[k] = solidOK(parts[k]!.cut(slab));
        nameExtrude(feat.id, frame, regions, n, draft, feat.extent === 'through' || !parallelEnd ? null
          : feat.extent === 'symmetric' ? [-d1 / 2, d1 / 2]
          : feat.extent === 'two' ? [-ev(feat.distance2, d1), d1]
          : [0, dd]);
        apply(fuseAll(parts), feat.mode, feat.id);
        if (feat.mode === 'cut' && sheets.size > 0) {
          const d2 = feat.extent === 'two' ? ev(feat.distance2, d1) : 0;
          const [cMin, cMax] =
            feat.extent === 'symmetric' ? [-d1 / 2, d1 / 2]
            : feat.extent === 'two' ? [-d2, d1]
            : feat.extent === 'through' ? [-d1, d1]
            : [0, dd];
          const cutDrawings = regions.map((reg) => regionDrawing(reg));
          for (const [sid, sm] of [...sheets.entries()]) {
            const updated = cutOnSheet(sm, frame, n, cMin, cMax, cutDrawings);
            if (updated) sheets.set(sid, updated);
          }
        }
        return;
      }
      case 'revolve': {
        const { frame, sketches: sks, regions: revRegions } = sketchOf(feat.sketch, feat.regions);
        let origin: Vec3 = frame.origin, dir: Vec3 = frame.yDir;
        if (feat.axis === 'X') dir = frame.xDir;
        else if (feat.axis === 'Y') dir = frame.yDir;
        else {
          const ents = solved[feat.sketch]?.entities ?? [];
          const line = ents.find((e) => e.id === feat.axis);
          if (!line || line.t !== 'line') throw new Error('Pick a line of the sketch as the axis.');
          const pa = ents.find((e) => e.id === line.a), pb = ents.find((e) => e.id === line.b);
          if (!pa || pa.t !== 'point' || !pb || pb.t !== 'point') throw new Error('The axis line is broken.');
          origin = toWorld(frame, [pa.x, pa.y]);
          dir = unit(sub(toWorld(frame, [pb.x, pb.y]), origin));
        }
        const angle = ev(feat.angle, 360);
        if (!(angle > 0)) throw new Error('The angle must be above zero.');
        const rt = feat.revType ?? 'one';
        const a2 = rt === 'two' ? ev(feat.angle2, angle) : 0;
        if (rt === 'two' && !(a2 >= 0)) throw new Error('Direction 2 angle must not be negative.');
        const full = angle >= 360 || (rt === 'two' && angle + a2 >= 360);
        // Mid Plane: half the angle each side of the sketch plane; Two Directions: angle forward, angle2 backward
        nameRevolve(feat.id, frame, revRegions, origin, dir, rt === 'one' ? angle : 360);
        const solids: Shape[] = [];
        for (const sk of sks) {
          if (full) { solids.push(solidOK(sk.clone().revolve(dir, { origin, angle: 360 }))); continue; }
          if (rt === 'mid') solids.push(solidOK(sk.clone().revolve(dir, { origin, angle }).rotate(-angle / 2, origin, dir)));
          else {
            solids.push(solidOK(sk.clone().revolve(dir, { origin, angle })));
            if (rt === 'two' && a2 > 1e-9) solids.push(solidOK(sk.clone().revolve(mul(dir, -1), { origin, angle: a2 })));
          }
        }
        apply(fuseAll(solids), feat.mode, feat.id);
        return;
      }
      case 'fillet':
      case 'chamfer': {
        const rad = ev(feat.radius);
        if (!(rad > 0)) throw new Error('The size must be above zero.');
        if (!bodies.length) throw new Error('There is nothing to round yet.');
        const edges = feat.edges.map(findEdge).filter((e): e is RT.Edge => !!e);
        if (!feat.all && !edges.length) throw new Error('Pick the edges to round.');
        const r2 = feat.type === 'fillet' && feat.radius2 !== undefined && feat.radius2 !== '' ? ev(feat.radius2) : undefined;
        if (r2 !== undefined && !(r2 > 0)) throw new Error('The end radius must be above zero.');
        const fr = (r2 !== undefined ? [rad, r2] : rad) as number;
        const cmode = feat.type === 'chamfer' ? (feat.chamferMode ?? 'equal') : 'equal';
        const cAngle = feat.type === 'chamfer' ? ev(feat.chamferAngle, 45) : 45;
        if (feat.type === 'chamfer' && cmode === 'distAngle' && !(cAngle > 0 && cAngle < 90)) {
          throw new Error('Chamfer angle must be between 0° and 90°.');
        }
        const d2 = feat.type === 'chamfer'
          ? (cmode === 'distAngle' ? rad * Math.tan((cAngle * Math.PI) / 180) : ev(feat.distance2, rad))
          : rad;
        if (feat.type === 'chamfer' && cmode !== 'equal' && !(d2 > 0)) {
          throw new Error('Second chamfer distance must be above zero.');
        }
        const asymChamfer = (b: Shape, targetEdges: RT.Edge[]): Shape => {
          try {
            const oc = r.getOC() as unknown as Record<string, unknown>;
            const MakeChamfer = oc.BRepFilletAPI_MakeChamfer as (new (s: unknown) => Record<string, (...args: unknown[]) => unknown>) | undefined;
            if (!MakeChamfer) return feat.all ? b.chamfer(rad) : b.chamfer(rad, (f) => f.inList(targetEdges));
            // Map each edge hashCode to its preferred adjacent face (highest |normal.z|, then largest area)
            const edgeFace = new Map<number, RT.Face>();
            const faceScore = (face: RT.Face) => {
              let nz = 0;
              try { nz = Math.abs(tup(face.normalAt())[2]); } catch { /* ignore */ }
              let ar = 0;
              try { ar = r.measureArea(face); } catch { /* ignore */ }
              return nz * 1e6 + ar;
            };
            const sortedFaces = [...b.faces].sort((a, c) => faceScore(c) - faceScore(a));
            for (const face of sortedFaces) {
              for (const fe of face.edges) {
                if (!edgeFace.has(fe.hashCode)) edgeFace.set(fe.hashCode, face);
              }
            }
            const mk = new MakeChamfer(b.wrapped);
            const angRad = (cAngle * Math.PI) / 180;
            for (const e of targetEdges) {
              let adj = edgeFace.get(e.hashCode);
              if (!adj) adj = sortedFaces.find((fc) => fc.edges.some((fe) => fe.isSame(e)));
              if (adj) {
                if (cmode === 'distAngle' && typeof mk.AddDA === 'function') {
                  mk.AddDA(rad, angRad, e.wrapped, adj.wrapped);
                } else if (typeof mk.Add_3 === 'function') {
                  mk.Add_3(rad, d2, e.wrapped, adj.wrapped);
                } else if (typeof mk.Add === 'function') {
                  mk.Add(rad, d2, e.wrapped, adj.wrapped);
                }
              } else if (typeof mk.Add === 'function') {
                mk.Add(rad, e.wrapped);
              }
            }
            if (typeof mk.Build === 'function') mk.Build();
            const res = solidOK(r.cast(mk.Shape!() as never) as Shape);
            if (typeof mk.delete === 'function') mk.delete();
            return res;
          } catch {
            // Safe fallback to symmetric chamfer if OCCT binding rejects the asymmetric overload on this edge
            return feat.all ? b.chamfer(rad) : b.chamfer(rad, (f) => f.inList(targetEdges));
          }
        };
        bodies = bodies.map((b) => {
          if (feat.all) {
            if (feat.type === 'fillet') return b.fillet(fr);
            return cmode !== 'equal' ? asymChamfer(b, b.edges) : b.chamfer(rad);
          }
          const mine = edges.filter((e) => b.edges.some((x) => x.isSame(e)));
          if (!mine.length) return b;
          if (feat.type === 'fillet') return b.fillet(fr, (f) => f.inList(mine));
          return cmode !== 'equal' ? asymChamfer(b, mine) : b.chamfer(rad, (f) => f.inList(mine));
        });
        return;
      }
      case 'shell': {
        const t = ev(feat.thickness);
        if (!bodies.length) throw new Error('There is nothing to hollow yet.');
        const faces = feat.faces.map(findFace).filter((x): x is RT.Face => !!x);
        if (feat.faces.length && !faces.length) throw new Error('The faces to open are gone.');
        bodies = bodies.map((b) => {
          const mine = faces.filter((f) => b.faces.some((x) => x.isSame(f)));
          if (faces.length && !mine.length) return b;
          // replicad: positive thickness grows inward from the outside surface
          return solidOK(b.shell(t, (f) => f.inList(mine)));
        });
        return;
      }
      case 'hole': {
        const frame = frames.get(feat.sketch);
        if (!frame) throw new Error('Pick a sketch with points or circles for the hole centres.');
        const ents = solved[feat.sketch]?.entities ?? [];
        const ptMap = new Map(ents.filter((e) => e.t === 'point').map((e) => [e.id, e as { id: string; x: number; y: number }]));
        const used = new Set<string>();
        for (const e of ents) if (e.t === 'line') { used.add(e.a); used.add(e.b); } else if (e.t === 'arc') { used.add(e.a); used.add(e.b); used.add(e.c); } else if (e.t === 'circle') used.add(e.c);
        const centres: Array<{ x: number; y: number }> = ents.filter((e) => e.t === 'point' && !used.has(e.id)) as Array<{ x: number; y: number }>;
        // non-construction circles in the sketch also mark hole centres
        for (const e of ents) {
          if (e.t === 'circle' && !e.construction) {
            const c = ptMap.get(e.c);
            if (c) centres.push({ x: c.x, y: c.y });
          }
        }
        if (!centres.length) throw new Error('Add points or circles to the sketch where the holes go.');
        const d = ev(feat.diameter);
        const depth = feat.through ? bbDiag() : ev(feat.depth);
        const down = mul(frame.normal, -1);
        const cutters: Shape[] = [];
        for (const c of centres) {
          const at = toWorld(frame, [c.x, c.y]);
          let tool: Shape = r.makeCylinder(d / 2, depth + 0.01, add(at, mul(frame.normal, 0.01)), down);
          if (feat.kind === 'counterbore') tool = tool.fuse(r.makeCylinder(ev(feat.cbDiameter, d * 1.8) / 2, ev(feat.cbDepth, d * 0.6) + 0.01, add(at, mul(frame.normal, 0.01)), down));
          if (feat.kind === 'countersink') {
            const D = ev(feat.cbDiameter, d * 2);
            const ang = (ev(feat.csAngle, 90) * Math.PI) / 360;
            const h = (D - d) / 2 / Math.tan(ang);
            const prof = r.draw([0, 0]).lineTo([D / 2, 0]).lineTo([d / 2, -h]).lineTo([0, -h]).close();
            const pl = new r.Plane(at, frame.xDir, frame.yDir.map((v) => -v) as Vec3);
            const sk = prof.sketchOnPlane(pl) as RT.Sketch;
            tool = tool.fuse(solidOK(sk.revolve(frame.normal, { origin: at })));
          }
          cutters.push(tool);
        }
        apply(fuseAll(cutters), 'cut', feat.id);
        if (sheets.size > 0) {
          const holeDrawings = centres.map((c) => r.drawCircle(d / 2).translate(c.x, c.y));
          for (const [sid, sm] of [...sheets.entries()]) {
            const updated = cutOnSheet(sm, frame, down, -0.01, depth, holeDrawings);
            if (updated) sheets.set(sid, updated);
          }
        }
        return;
      }
      case 'pattern': {
        const n = Math.max(1, Math.round(ev(feat.count, 2)));
        const n2 = Math.max(1, Math.round(ev(feat.count2, 1)));
        if (n * n2 > 2000) throw new Error('Too many instances (2000 at most).');
        const src = feat.features.map((id) => tools.get(id)).filter((x): x is { shape: Shape; mode: string } => !!x);
        const skip = new Set((feat.skip ?? '').split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean));
        const lab = (i: number) => (i >= 0 ? i + 1 : i - 1);
        const span = (k: number, sym?: boolean) => { const out: number[] = []; for (let i = sym ? -(k - 1) : 0; i < k; i++) out.push(i); return out; };
        const places: Array<(s: Shape) => Shape> = [];
        if (feat.kind === 'linear') {
          const d1 = unit(feat.dir), d2 = feat.dir2 ? unit(feat.dir2) : ([0, 0, 0] as Vec3);
          const sp = ev(feat.spacing), sp2 = ev(feat.spacing2, 0), st = ev(feat.stagger, 0);
          for (const j of n2 > 1 ? span(n2, feat.symmetric2) : [0]) for (const i of span(n, feat.symmetric)) {
            if (!i && !j) continue;
            if (skip.has(n2 > 1 ? `${lab(i)}:${lab(j)}` : `${lab(i)}`)) continue;
            const v = add(mul(d1, sp * i + (Math.abs(j) % 2 ? st : 0)), mul(d2, sp2 * j));
            places.push((s) => s.clone().translate(v));
          }
        } else if (feat.kind === 'circular') {
          const total = ev(feat.spacing, 360);
          const step = Math.abs(total - 360) < 1e-6 ? 360 / n : total / Math.max(1, n - 1);
          for (const i of span(n, feat.symmetric)) {
            if (!i || skip.has(`${lab(i)}`)) continue;
            places.push((s) => s.clone().rotate(step * i, feat.axisPoint ?? [0, 0, 0], feat.dir));
          }
        } else if (feat.kind === 'fill' || feat.kind === 'points' || feat.kind === 'table') {
          // the middle of what is repeated is the original's position
          const seeds = src.length ? src.map((t) => t.shape) : bodies;
          if (!seeds.length) throw new Error('Nothing to pattern yet.');
          const bb = seeds.map((s) => s.boundingBox.bounds);
          const mid = [0, 1, 2].map((k) => (Math.min(...bb.map((b) => b[0][k]!)) + Math.max(...bb.map((b) => b[1][k]!))) / 2) as Vec3;
          if (feat.kind === 'table') {
            tableRows(feat.table ?? '', ev).forEach(([x, y, z, a], i) => {
              if (skip.has(`${i + 2}`)) return;
              const v: Vec3 = feat.absolute ? [x - mid[0], y - mid[1], z === null ? 0 : z - mid[2]] : [x, y, z ?? 0];
              if (len(v) < 1e-9 && Math.abs(a % 360) < 1e-9) return; // the original itself
              places.push((s) => { const m = s.clone().translate(v); return a ? m.rotate(a, add(mid, v), [0, 0, 1]) : m; });
            });
            if (!places.length) throw new Error('Type one row per copy: X, Y, Z, angle.');
          } else {
            const frame = feat.boundary ? frames.get(feat.boundary) : undefined;
            if (!frame) throw new Error(feat.kind === 'fill' ? 'Pick the sketch whose shape is filled.' : 'Pick the sketch with the points.');
            const rel = sub(mid, frame.origin);
            const seed: [number, number] = [dot(rel, frame.xDir), dot(rel, frame.yDir)];
            const pts = feat.kind === 'fill'
              ? fillPlaces(selectedRegions(feat.boundary!, feat.regions), seed, feat.layout ?? 'hex', ev(feat.spacing), ev(feat.margin, 0), (ev(feat.angle, 0) * Math.PI) / 180)
              : freePoints(solved[feat.boundary!]?.entities ?? []).filter((p) => Math.hypot(p[0] - seed[0], p[1] - seed[1]) > 1e-6);
            pts.forEach((p, i) => {
              if (skip.has(`${i + 2}`)) return;
              const v = add(mul(frame.xDir, p[0] - seed[0]), mul(frame.yDir, p[1] - seed[1]));
              places.push((s) => s.clone().translate(v));
            });
            if (!places.length) throw new Error(feat.kind === 'fill' ? 'No copy fits: use a smaller spacing or margin, or a larger shape.' : 'The sketch has no free points.');
          }
        } else {
          if (!feat.path) throw new Error('Pick the path (a sketch or a helix).');
          const wire = sampleWire(pathWire(xctx, feat.path));
          const sp = feat.spacing === '' || ev(feat.spacing, 0) <= 0 ? wire.length / Math.max(1, n - 1) : ev(feat.spacing);
          const p0 = wire.at(0);
          for (let i = 1; i < n; i++) {
            if (skip.has(`${i + 1}`)) continue;
            if (sp * i > wire.length + 1e-6) break;
            const q = wire.at(sp * i);
            const mv = sub(q.p, p0.p);
            const ax = cross(p0.t, q.t);
            const ang = Math.atan2(len(ax), dot(p0.t, q.t));
            places.push((s) => {
              const m = s.clone().translate(mv);
              return feat.align && len(ax) > 1e-9 ? m.rotate((ang * 180) / Math.PI, q.p, unit(ax)) : m;
            });
          }
        }
        info[feat.id] = { ...info[feat.id], note: `${places.length + 1} instances` };
        if (!src.length) {
          if (!bodies.length) throw new Error('Nothing to pattern yet.');
          const base = bodies.slice();
          const copies: Shape[] = [];
          for (const pl of places) for (const b of base) copies.push(pl(b));
          for (const c of copies) apply(c, 'add', feat.id);
          return;
        }
        for (const t of src) {
          const copies = places.map((pl) => pl(t.shape));
          const mode = t.mode === 'new' ? 'add' : t.mode;
          if (copies.length > 1 && (mode === 'cut' || (mode === 'add' && bodies.length === 1))) {
            // copies that do not meet go in one operation (far faster than one at a time)
            for (const group of apartGroups(copies)) {
              if (mode === 'cut') { apply(r.makeCompound(group) as Shape, 'cut', feat.id); continue; }
              const body = bodies.length === 1 ? bodies[0]! : null;
              const on = body ? group.filter((c) => { try { return body.intersect(c).faces.length > 0; } catch { return false; } }) : [];
              const off = group.filter((c) => !on.includes(c));
              const last = group[group.length - 1]!.clone();
              if (on.length > 1) { bodies = [body!.fuse(r.makeCompound(on) as Shape)]; tools.set(feat.id, { shape: last, mode }); } else for (const c of on) apply(c, mode, feat.id);
              for (const c of off) apply(c, mode, feat.id);
            }
            continue;
          }
          for (const c of copies) apply(c, mode, feat.id);
        }
        return;
      }
      case 'mirror': {
        const f = frameOf(feat.plane);
        if (!bodies.length) throw new Error('Nothing to mirror yet.');
        const mirrored = bodies.map((b) => b.clone().mirror(rPlane(f)));
        if (feat.merge) for (const m of mirrored) apply(m, 'add', feat.id);
        else bodies = mirrored;
        return;
      }
      case 'primitive': {
        const a = ev(feat.a), b = ev(feat.b), c = ev(feat.c);
        const pos: Vec3 = [ev(feat.position[0]), ev(feat.position[1]), ev(feat.position[2])];
        let s: Shape;
        if (feat.shape === 'box') s = r.makeBox([pos[0] - a / 2, pos[1] - b / 2, pos[2]], [pos[0] + a / 2, pos[1] + b / 2, pos[2] + c]);
        else if (feat.shape === 'cylinder') s = r.makeCylinder(a / 2, c, pos, [0, 0, 1]);
        else if (feat.shape === 'sphere') s = r.makeSphere(a / 2).translate(pos);
        else if (feat.shape === 'cone') {
          const prof = r.draw([0, 0]).lineTo([a / 2, 0]).lineTo([Math.max(0.001, b / 2), c]).lineTo([0, c]).close();
          s = solidOK((prof.sketchOnPlane('XZ') as RT.Sketch).revolve([0, 0, 1])).translate(pos);
        } else {
          const prof = r.drawCircle(b / 2).translate(a / 2, 0);
          s = solidOK((prof.sketchOnPlane('XZ') as RT.Sketch).revolve([0, 0, 1])).translate(pos);
        }
        apply(s, feat.mode, feat.id);
        return;
      }
      case 'loft': {
        const toPt = (p?: [string, string, string]): Vec3 | undefined => (p ? [ev(p[0]), ev(p[1]), ev(p[2])] : undefined);
        const startPoint = toPt(feat.startPoint);
        const endPoint = toPt(feat.endPoint);
        // A single profile can still loft to a point (a cone/dome); otherwise two profiles are needed.
        if (feat.sketches.length < 1) throw new Error('Pick a sketch to loft.');
        if (feat.sketches.length < 2 && !startPoint && !endPoint) throw new Error('Pick two or more sketches, or loft one profile to a point.');
        const sks = feat.sketches.map((id) => sketchOf(id).sketches[0]!);
        const cfg: { ruled: boolean; startPoint?: Vec3; endPoint?: Vec3 } = { ruled: !!feat.ruled };
        if (startPoint) cfg.startPoint = startPoint;
        if (endPoint) cfg.endPoint = endPoint;
        apply(solidOK(sks[0]!.loftWith(sks.slice(1), cfg)), feat.mode, feat.id);
        return;
      }
      case 'sweep': {
        const prof = sketchOf(feat.profile).sketches[0]!;
        // the path: a sketch's lines / arcs, or a helix feature
        const spine = pathWire(xctx, feat.path);
        const cfg: Parameters<typeof r.genericSweep>[2] = { transitionMode: 'round' };
        if (feat.guide) {
          // Guide rail: the auxiliary spine drives the profile's orientation (and scale) along the path.
          try { cfg.auxiliarySpine = pathWire(xctx, feat.guide); }
          catch { throw new Error('The guide rail needs connected lines / arcs, or a helix.'); }
        } else {
          // No guide: orientation is chosen explicitly.
          const orient = feat.orient ?? 'frenet';
          if (orient === 'orthogonal') { cfg.frenet = true; cfg.forceProfileSpineOthogonality = true; }
          else cfg.frenet = orient === 'frenet';
        }
        const swept = r.genericSweep(prof.wire, spine, cfg, false) as unknown as Shape;
        apply(solidOK(swept), feat.mode, feat.id);
        return;
      }
      case 'import': {
        const s = opts.imports?.get(feat.id);
        if (!s) throw new Error(`Could not read ${feat.fileName}.`);
        apply(s.clone(), feat.mode, feat.id);
        return;
      }
      case 'text': {
        const f = frameOf(feat.plane);
        if (!feat.text.trim()) throw new Error('Type some text.');
        if (!opts.fonts?.has(feat.font)) throw new Error(`The font ${feat.font} did not load.`);
        const size = ev(feat.size, 10);
        const depth = ev(feat.depth, 1);
        const d = r.drawText(feat.text, { fontSize: size, fontFamily: feat.font });
        const bb = d.boundingBox;
        // centred on (x, y) of the plane
        const moved = d.translate(ev(feat.x, 0) - (bb.bounds[0][0] + bb.bounds[1][0]) / 2, ev(feat.y, 0) - (bb.bounds[0][1] + bb.bounds[1][1]) / 2);
        const sk = moved.sketchOnPlane(rPlane(f)) as unknown as RT.Sketches;
        const dir = feat.mode === 'cut' ? mul(f.normal, -1) : f.normal;
        const origin = feat.mode === 'cut' ? add(f.origin, mul(f.normal, 0.01)) : sub(f.origin, mul(f.normal, 0.01));
        const solid = (sk as unknown as { extrude: (d: number, o: object) => Shape }).extrude(depth + 0.01, { extrusionDirection: dir, origin });
        apply(solidOK(solid), feat.mode, feat.id);
        return;
      }
      case 'thread': {
        const face = findFace(feat.face);
        if (!face || face.geomType !== 'CYLINDRE') throw new Error('Pick a cylindrical face (a pin or a hole).');
        const ad = (face as unknown as { _geomAdaptor(): { Cylinder(): { Radius(): number; Axis(): { Location(): { X(): number; Y(): number; Z(): number }; Direction(): { X(): number; Y(): number; Z(): number } } } } })._geomAdaptor();
        const cyl = ad.Cylinder();
        const ax = cyl.Axis();
        const loc: Vec3 = [ax.Location().X(), ax.Location().Y(), ax.Location().Z()];
        const dir: Vec3 = unit([ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()]);
        const R0 = cyl.Radius();
        const uv = face.UVBounds;
        const p = ev(feat.pitch, 1.25);
        const h = ev(feat.depth, p * 0.6134);
        const full = uv.vMax - uv.vMin;
        const L = Math.min(full, ev(feat.length, full));
        if (!(p > 0.2 && h > 0.05 && L > p)) throw new Error('Check the pitch, depth and length.');
        const start = add(loc, mul(dir, uv.vMin + (full - L) / 2));
        if (!feat.internal && h >= R0 - 0.05) throw new Error('Thread depth must be smaller than the cylinder radius.');
        // profile in the plane through the axis, at the cylinder surface R0:
        // internal threads cut outward (R0 -> R0 + h); external threads cut inward (R0 + eps -> R0 - h)
        const helix = r.makeHelix(p, L, R0, start, dir);
        const sp = tup(helix.startPoint);
        const rad = unit(sub(sp, add(start, mul(dir, dot(sub(sp, start), dir)))));
        const plane = new r.Plane(sp, rad, cross(rad, dir));
        const half = p * 0.42;
        const prof = (feat.internal
          ? r.draw([-0.01, -half]).lineTo([h, -0.04]).lineTo([h, 0.04]).lineTo([-0.01, half]).close()
          : r.draw([0.01, -half]).lineTo([0.01, half]).lineTo([-h, 0.04]).lineTo([-h, -0.04]).close()
        ).sketchOnPlane(plane) as RT.Sketch;
        const thread = solidOK(r.genericSweep(prof.wire, helix, { frenet: true }, false) as unknown as Shape);
        apply(thread, 'cut', feat.id);
        return;
      }
    }
  }

  // ---- meshes and face / edge info
  const out: BodyMesh[] = [];
  for (const b of bodies) {
    try {
      const m = meshBody(r, b, opts.tolerance ?? 0.05);
      try { nameMesh(b, m); } catch { /* names are optional */ }
      out.push(m);
    } catch (err) {
      errors['_mesh'] = err instanceof Error ? err.message : String(err);
    }
  }
  const surfMeshes: BodyMesh[] = [];
  for (const sf of surfaces) {
    try {
      const m = meshBody(r, sf, opts.tolerance ?? 0.05);
      try { nameMesh(sf, m); } catch { /* names are optional */ }
      surfMeshes.push(m);
    } catch (err) {
      errors['_mesh'] = err instanceof Error ? err.message : String(err);
    }
  }
  const flats = (sheets.size || Object.keys(xctx.flats).length) && !opts.keepShapes ? flatsOf(xctx, errors) : {};
  // copies: the result's arrays are transferred to the page, the cached ones must stay usable
  const curvesOut = Object.fromEntries(Object.entries(curvePts).map(([k, v]) => [k, v.slice()]));
  return { bodies: out, surfaces: surfMeshes, curves: curvesOut, flats, info, repairs, errors, sketches, planes, solved, ms: performance.now() - t0, curv: opts.curvature ? [...bodies.map((b, i) => curvatureOf(r, b, out[i]!)), ...surfaces.map((b, i) => curvatureOf(r, b, surfMeshes[i]!))] : undefined, shapes: opts.keepShapes ? bodies : undefined, sheetModels: opts.keepShapes ? sheets : undefined };
}

export function meshBody(r: R, b: Shape, tolerance: number): BodyMesh {
  const m = b.mesh({ tolerance, angularTolerance: 0.25 });
  const e = b.meshEdges({ tolerance, angularTolerance: 0.25 });
  const faces = b.faces;
  const edges = b.edges;
  const fIndex = new Map<number, number>();
  faces.forEach((f, i) => fIndex.set(f.hashCode, i));
  const eIndex = new Map<number, number>();
  edges.forEach((x, i) => eIndex.set(x.hashCode, i));
  const faceInfo: FaceInfo[] = faces.map((f, i) => {
    let normal: Vec3 = [0, 0, 1];
    try { normal = tup(f.normalAt()); } catch { /* ignore */ }
    const center = tup(f.center);
    const info: FaceInfo = { id: i, type: f.geomType, center, normal, area: r.measureArea(f) };
    if (f.geomType === 'PLANE') {
      const fr = faceFrame(center, normal);
      info.plane = { origin: fr.origin, xDir: fr.xDir, normal: fr.normal };
    }
    if (f.geomType === 'CYLINDRE') {
      try {
        const cyl = (f as unknown as { _geomAdaptor(): { Cylinder(): { Radius(): number; Axis(): { Location(): { X(): number; Y(): number; Z(): number }; Direction(): { X(): number; Y(): number; Z(): number } } } } })._geomAdaptor().Cylinder();
        const ax = cyl.Axis();
        const uv = f.UVBounds;
        info.axis = { point: [ax.Location().X(), ax.Location().Y(), ax.Location().Z()], dir: [ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()], radius: cyl.Radius(), v0: uv.vMin, v1: uv.vMax };
      } catch { /* ignore */ }
    }
    return info;
  });
  const edgeInfo: EdgeInfo[] = edges.map((x, i) => {
    let dir: Vec3 = [1, 0, 0];
    try { dir = unit(tup(x.tangentAt(0.5))); } catch { /* ignore */ }
    const ei: EdgeInfo = { id: i, type: x.geomType, mid: tup(x.pointAt(0.5)), dir, length: x.length };
    try {
      ei.start = tup(x.startPoint);
      ei.end = tup(x.endPoint);
    } catch { /* ignore */ }
    if (x.geomType === 'CIRCLE') {
      try {
        const oc = r.getOC() as unknown as {
          BRepAdaptor_Curve: new (e: unknown) => {
            Circle(): { Radius(): number; Location(): { X(): number; Y(): number; Z(): number } };
            delete?(): void;
          };
        };
        const ad = new oc.BRepAdaptor_Curve(x.wrapped);
        const circ = ad.Circle();
        const loc = circ.Location();
        ei.circle = { center: [loc.X(), loc.Y(), loc.Z()], radius: circ.Radius() };
        ad.delete?.();
      } catch { /* ignore */ }
    }
    return ei;
  });
  const props = r.measureShapeVolumeProperties(b) as unknown as { volume: number; centerOfMass: number[] };
  const [lo, hi] = b.boundingBox.bounds;
  const vertsArr = Float32Array.from(m.vertices);
  const trisArr = Uint32Array.from(m.triangles);
  const fallbackCenter = (props.centerOfMass as Vec3) ?? [0, 0, 0];
  const { com, inertia } = meshMassProps(vertsArr, trisArr, fallbackCenter);
  return {
    vertices: vertsArr,
    normals: Float32Array.from(m.normals),
    triangles: trisArr,
    faceGroups: m.faceGroups.map((g) => ({ start: g.start, count: g.count, faceId: fIndex.get(g.faceId) ?? -1 })),
    lines: Float32Array.from(e.lines),
    edgeGroups: e.edgeGroups.map((g) => ({ start: g.start, count: g.count, edgeId: eIndex.get(g.edgeId) ?? -1 })),
    faces: faceInfo,
    edges: edgeInfo,
    volume: props.volume,
    area: r.measureArea(b),
    center: fallbackCenter,
    com,
    inertia,
    bbox: [lo as Vec3, hi as Vec3],
  };
}

/** Exact signed-tetrahedron mesh integration for Center of Mass (mm) and Inertia diagonal [Ixx, Iyy, Izz] about CoM (mm⁵, per unit density). */
function meshMassProps(verts: Float32Array, tris: Uint32Array, fallbackCenter: Vec3): { com: Vec3; inertia: Vec3 } {
  if (tris.length < 3 || verts.length < 9) return { com: fallbackCenter, inertia: [0, 0, 0] };
  const ox = verts[0]!, oy = verts[1]!, oz = verts[2]!;
  let vol6 = 0;
  let cxSum = 0, cySum = 0, czSum = 0;
  let xxSum = 0, yySum = 0, zzSum = 0;
  for (let i = 0; i + 2 < tris.length; i += 3) {
    const i0 = tris[i]! * 3, i1 = tris[i + 1]! * 3, i2 = tris[i + 2]! * 3;
    const x0 = verts[i0]! - ox, y0 = verts[i0 + 1]! - oy, z0 = verts[i0 + 2]! - oz;
    const x1 = verts[i1]! - ox, y1 = verts[i1 + 1]! - oy, z1 = verts[i1 + 2]! - oz;
    const x2 = verts[i2]! - ox, y2 = verts[i2 + 1]! - oy, z2 = verts[i2 + 2]! - oz;
    const v6 = x0 * (y1 * z2 - z1 * y2) + y0 * (z1 * x2 - x1 * z2) + z0 * (x1 * y2 - y1 * x2);
    vol6 += v6;
    cxSum += v6 * (x0 + x1 + x2);
    cySum += v6 * (y0 + y1 + y2);
    czSum += v6 * (z0 + z1 + z2);
    xxSum += v6 * (x0 * x0 + x1 * x1 + x2 * x2 + x0 * x1 + x1 * x2 + x2 * x0);
    yySum += v6 * (y0 * y0 + y1 * y1 + y2 * y2 + y0 * y1 + y1 * y2 + y2 * y0);
    zzSum += v6 * (z0 * z0 + z1 * z1 + z2 * z2 + z0 * z1 + z1 * z2 + z2 * z0);
  }
  const sign = vol6 < 0 ? -1 : 1;
  const vol = (vol6 * sign) / 6;
  if (vol < 1e-12) return { com: fallbackCenter, inertia: [0, 0, 0] };
  const cx = (cxSum * sign) / (24 * vol);
  const cy = (cySum * sign) / (24 * vol);
  const cz = (czSum * sign) / (24 * vol);
  const Cxx = Math.max(0, (xxSum * sign) / 60 - vol * cx * cx);
  const Cyy = Math.max(0, (yySum * sign) / 60 - vol * cy * cy);
  const Czz = Math.max(0, (zzSum * sign) / 60 - vol * cz * cz);
  return {
    com: [ox + cx, oy + cy, oz + cz],
    inertia: [Cyy + Czz, Cxx + Czz, Cxx + Cyy],
  };
}

export type { SketchFeature };
