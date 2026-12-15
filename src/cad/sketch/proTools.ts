// SolidWorks / Onshape-style sketch tools built natively on SkPoint / SkLine / SkCircle / SkArc
// so every tool works cleanly with the constraint solver, region finder, and OpenCascade 3D features.
import { cid, useCadStore } from '../cadStore';
import type { SkEntity, SkLine, SkPoint, SketchFeature, Vec2, Vec3 } from '../types';
import { activeSketch, addSlot, circumcenter, commitSketch, Draft, draft, pointsOf } from './edit';
import { sketchFrame, toLocal, toWorld, type Frame3 } from '../ui/frames';
import { bundledFonts, loadFont } from '../../features/nameplate/fonts';

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const scale = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k];
const len = (a: Vec2) => Math.hypot(a[0], a[1]);
const dist = (a: Vec2, b: Vec2) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];

/** Centerpoint Arc: click centre, start point, and end-angle point. */
export function addCenterArc(center: Vec2, start: Vec2, endGuide: Vec2, tol: number): string[] | undefined {
  const r = dist(center, start);
  if (r < 1e-6) return;
  const angEnd = Math.atan2(endGuide[1] - center[1], endGuide[0] - center[0]);
  const endPt: Vec2 = [center[0] + r * Math.cos(angEnd), center[1] + r * Math.sin(angEnd)];
  if (dist(start, endPt) < 1e-5) return;
  const d = draft(tol);
  if (!d) return;
  const c = d.point(center);
  const a = d.point(start);
  const b = d.point(endPt);
  d.arc(c, a, b);
  d.commit('Centrepoint arc');
  return d.added;
}

/** 3-Point (Perimeter) Circle through three non-collinear points. */
export function addCircle3(p1: Vec2, p2: Vec2, p3: Vec2, tol: number): string[] | undefined {
  const c = circumcenter(p1, p2, p3);
  if (!c) return;
  const r = dist(c, p1);
  if (r < 1e-6) return;
  const d = draft(tol);
  if (!d) return;
  const cidPt = d.point(c);
  d.circle(cidPt, r);
  d.commit('3-point circle');
  return d.added;
}

/** True ellipse: centre, major-axis endpoint, and minor-radius guide point. One exact ellipse entity. */
export function addEllipse(center: Vec2, majorPt: Vec2, minorPt: Vec2, tol: number): string[] | undefined {
  const maj = sub(majorPt, center);
  const rx = len(maj);
  if (rx < 1e-6) return;
  const rot = Math.atan2(maj[1], maj[0]);
  const uy: Vec2 = [-maj[1] / rx, maj[0] / rx];
  const ry = Math.max(0.1, Math.abs(dot(sub(minorPt, center), uy)));
  const d = draft(tol);
  if (!d) return;
  const c = d.point(center);
  d.ellipse(c, rx, ry, rot);
  d.commit('Ellipse');
  return d.added;
}

/** Sample a smooth Catmull-Rom spline through control points. */
export function sampleSpline(ctrl: Vec2[], closed = false, stepsPerSeg = 8): Vec2[] {
  if (ctrl.length < 2) return ctrl;
  if (ctrl.length === 2) return ctrl;
  const n = ctrl.length;
  const at = (i: number): Vec2 => {
    if (closed) return ctrl[((i % n) + n) % n]!;
    return ctrl[Math.max(0, Math.min(n - 1, i))]!;
  };
  const out: Vec2[] = [];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    for (let s = 0; s < stepsPerSeg; s++) {
      const t = s / stepsPerSeg;
      const t2 = t * t, t3 = t2 * t;
      const x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      out.push([x, y]);
    }
  }
  if (!closed) out.push(ctrl[n - 1]!);
  return out;
}

/** Commit a true interpolating B-spline through the given points into the active sketch. */
export function addSpline(ctrl: Vec2[], closed: boolean, tol: number): string[] | undefined {
  if (ctrl.length < 2) return;
  const d = draft(tol);
  if (!d) return;
  const ids = ctrl.map((p) => d.point(p));
  // drop consecutive duplicates (snapped to the same existing point)
  const pts = ids.filter((id, i) => i === 0 || id !== ids[i - 1]);
  if (pts.length < 2) return;
  d.spline(pts, closed);
  d.commit('Spline');
  return d.added;
}

/** Sketch Chamfer: trim two lines meeting at `pointId` back by `dist` and connect them with a chamfer line. */
export function chamferCorner(pointId: string, dVal: number): string | null {
  const sk = activeSketch();
  if (!sk) return 'No active sketch.';
  if (!(dVal > 0)) return 'Chamfer distance must be positive.';
  const P = pointsOf(sk.entities);
  const corner = P.get(pointId);
  if (!corner) return 'Point not found.';
  const lines = sk.entities.filter((e): e is SkLine => e.t === 'line' && (e.a === pointId || e.b === pointId));
  if (lines.length !== 2) return 'Click a corner where exactly two lines meet.';
  const [l1, l2] = lines as [SkLine, SkLine];
  const o1 = P.get(l1.a === pointId ? l1.b : l1.a)!;
  const o2 = P.get(l2.a === pointId ? l2.b : l2.a)!;
  const v1 = sub([o1.x, o1.y], [corner.x, corner.y]);
  const v2 = sub([o2.x, o2.y], [corner.x, corner.y]);
  const len1 = len(v1), len2 = len(v2);
  if (dVal >= len1 - 1e-4 || dVal >= len2 - 1e-4) return 'Chamfer distance is larger than one of the edges.';
  const p1Pos = add([corner.x, corner.y], scale(v1, dVal / len1));
  const p2Pos = add([corner.x, corner.y], scale(v2, dVal / len2));
  const p1Id = cid('p'), p2Id = cid('p'), chId = cid('l');
  const nextEnts: SkEntity[] = sk.entities
    .filter((e) => e.id !== pointId)
    .map((e) => {
      if (e.id === l1.id) return { ...l1, a: l1.a === pointId ? p1Id : l1.a, b: l1.b === pointId ? p1Id : l1.b };
      if (e.id === l2.id) return { ...l2, a: l2.a === pointId ? p2Id : l2.a, b: l2.b === pointId ? p2Id : l2.b };
      return e;
    });
  nextEnts.push(
    { id: p1Id, t: 'point', x: p1Pos[0], y: p1Pos[1] },
    { id: p2Id, t: 'point', x: p2Pos[0], y: p2Pos[1] },
    { id: chId, t: 'line', a: p1Id, b: p2Id, ...(l1.construction && l2.construction ? { construction: true } : {}) },
  );
  const nextCons = sk.constraints.filter((c) => !c.refs.includes(pointId));
  commitSketch('Sketch chamfer', nextEnts, nextCons);
  return null;
}

/** Ray-segment / ray-circle intersection helpers for Extend Entities. */
function rayIntersections(origin: Vec2, dir: Vec2, target: SkEntity, P: Map<string, SkPoint>): number[] {
  const hits: number[] = [];
  if (target.t === 'line') {
    const a = P.get(target.a), b = P.get(target.b);
    if (!a || !b) return hits;
    const s = sub([b.x, b.y], [a.x, a.y]);
    const denom = cross(dir, s);
    if (Math.abs(denom) < 1e-9) return hits;
    const w = sub([a.x, a.y], origin);
    const t = cross(w, s) / denom;
    const u = cross(w, dir) / denom;
    if (t > 1e-4 && u >= -1e-4 && u <= 1 + 1e-4) hits.push(t);
  } else if (target.t === 'circle' || target.t === 'arc') {
    const c = P.get(target.c);
    if (!c) return hits;
    const r = target.t === 'circle' ? target.r : dist([c.x, c.y], [P.get(target.a)!.x, P.get(target.a)!.y]);
    const f = sub(origin, [c.x, c.y]);
    const B = 2 * dot(f, dir);
    const C = dot(f, f) - r * r;
    const disc = B * B - 4 * C;
    if (disc < 0) return hits;
    const sq = Math.sqrt(disc);
    for (const t of [(-B - sq) / 2, (-B + sq) / 2]) {
      if (t <= 1e-4) continue;
      if (target.t === 'arc') {
        const hit = add(origin, scale(dir, t));
        const pa = P.get(target.a)!, pb = P.get(target.b)!;
        const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const a0 = Math.atan2(pa.y - c.y, pa.x - c.x);
        const a1 = Math.atan2(pb.y - c.y, pb.x - c.x);
        const ah = Math.atan2(hit[1] - c.y, hit[0] - c.x);
        if (norm(ah - a0) > norm(a1 - a0) + 1e-3) continue;
      }
      hits.push(t);
    }
  }
  return hits;
}

/** Extend Entities: extend the clicked end of a line to the nearest intersecting curve. */
export function extendLineAt(lineId: string, clickPt: Vec2): string | null {
  const sk = activeSketch();
  if (!sk) return 'No active sketch.';
  const P = pointsOf(sk.entities);
  const line = sk.entities.find((e): e is SkLine => e.id === lineId && e.t === 'line');
  if (!line) return 'Click near the end of a line to extend it.';
  const pa = P.get(line.a)!, pb = P.get(line.b)!;
  const extendB = dist(clickPt, [pb.x, pb.y]) <= dist(clickPt, [pa.x, pa.y]);
  const endPt: Vec2 = extendB ? [pb.x, pb.y] : [pa.x, pa.y];
  const otherPt: Vec2 = extendB ? [pa.x, pa.y] : [pb.x, pb.y];
  const v = sub(endPt, otherPt);
  const L = len(v);
  if (L < 1e-9) return 'Line has zero length.';
  const dir: Vec2 = [v[0] / L, v[1] / L];

  let bestT = Infinity;
  for (const e of sk.entities) {
    if (e.id === line.id || e.t === 'point') continue;
    for (const t of rayIntersections(endPt, dir, e, P)) {
      if (t < bestT) bestT = t;
    }
  }
  if (!Number.isFinite(bestT)) return 'No intersecting boundary found in that direction.';
  const targetPos = add(endPt, scale(dir, bestT));
  const targetEndId = extendB ? line.b : line.a;
  // If that endpoint is shared with other entities, detach a new point; otherwise move it.
  const shared = sk.entities.filter((e) => e.id !== line.id && ((e.t === 'line' && (e.a === targetEndId || e.b === targetEndId)) || (e.t === 'arc' && (e.a === targetEndId || e.b === targetEndId || e.c === targetEndId)) || (e.t === 'circle' && e.c === targetEndId)));
  if (shared.length > 0) {
    const newPid = cid('p');
    const nextEnts: SkEntity[] = [
      ...sk.entities.map((e) => (e.id === line.id ? { ...line, a: extendB ? line.a : newPid, b: extendB ? newPid : line.b } : e)),
      { id: newPid, t: 'point', x: targetPos[0], y: targetPos[1] },
    ];
    commitSketch('Extend', nextEnts, sk.constraints);
  } else {
    const nextEnts = sk.entities.map((e) => (e.id === targetEndId && e.t === 'point' ? { ...e, x: targetPos[0], y: targetPos[1] } : e));
    commitSketch('Extend', nextEnts, sk.constraints);
  }
  return null;
}

/** Line-line infinite intersection. */
function lineLineIntersect(p1: Vec2, d1: Vec2, p2: Vec2, d2: Vec2): Vec2 | null {
  const denom = cross(d1, d2);
  if (Math.abs(denom) < 1e-9) return null;
  const t = cross(sub(p2, p1), d2) / denom;
  return add(p1, scale(d1, t));
}

/** Offset Entities: offset selected line(s), circle(s), or arc(s) by `offsetDist` (mm). */
export function offsetEntities(entityIds: string[], offsetDist: number, sidePt?: Vec2): string | null {
  const sk = activeSketch();
  if (!sk) return 'No active sketch.';
  if (Math.abs(offsetDist) < 1e-6) return 'Offset distance cannot be zero.';
  const P = pointsOf(sk.entities);
  const targets = sk.entities.filter((e) => entityIds.includes(e.id) && e.t !== 'point');
  if (!targets.length) return 'Select or click a line, circle, or arc to offset.';

  const d = new Draft(sk, 1e-4, useCadStore.getState().construction);
  const lines = targets.filter((e): e is SkLine => e.t === 'line');
  const others = targets.filter((e) => e.t !== 'line');

  // Offset circles & arcs
  for (const e of others) {
    if (e.t === 'circle') {
      const c = P.get(e.c)!;
      let sign = 1;
      if (sidePt) sign = dist(sidePt, [c.x, c.y]) >= e.r ? 1 : -1;
      const nr = e.r + sign * offsetDist;
      if (nr <= 1e-4) return 'Offset radius would be zero or negative.';
      const nc = d.point([c.x, c.y], true);
      d.circle(nc, nr);
    } else if (e.t === 'arc') {
      const c = P.get(e.c)!, pa = P.get(e.a)!, pb = P.get(e.b)!;
      const r = dist([c.x, c.y], [pa.x, pa.y]);
      let sign = 1;
      if (sidePt) sign = dist(sidePt, [c.x, c.y]) >= r ? 1 : -1;
      const nr = r + sign * offsetDist;
      if (nr <= 1e-4) return 'Offset radius would be zero or negative.';
      const nc = d.point([c.x, c.y], true);
      const na = d.point([c.x + ((pa.x - c.x) / r) * nr, c.y + ((pa.y - c.y) / r) * nr], false);
      const nb = d.point([c.x + ((pb.x - c.x) / r) * nr, c.y + ((pb.y - c.y) / r) * nr], false);
      d.arc(nc, na, nb);
    }
  }

  // Offset lines (with consistent chain winding, sidePt detection, and automatic corner trimming)
  if (lines.length) {
    // Group connected lines into chains with consistent head-to-tail orientation
    const visited = new Set<string>();
    const chains: Array<Array<{ l: SkLine; flipped: boolean }>> = [];
    for (const seed of lines) {
      if (visited.has(seed.id)) continue;
      visited.add(seed.id);
      const comp: Array<{ l: SkLine; flipped: boolean }> = [{ l: seed, flipped: false }];
      const queue: Array<{ a: string; b: string }> = [{ a: seed.a, b: seed.b }];
      while (queue.length) {
        const cur = queue.shift()!;
        for (const nb of lines) {
          if (visited.has(nb.id)) continue;
          let flipped: boolean | null = null;
          if (nb.a === cur.b || nb.b === cur.a) flipped = false;
          else if (nb.b === cur.b || nb.a === cur.a) flipped = true;
          if (flipped !== null) {
            visited.add(nb.id);
            comp.push({ l: nb, flipped });
            queue.push(flipped ? { a: nb.b, b: nb.a } : { a: nb.a, b: nb.b });
          }
        }
      }
      chains.push(comp);
    }

    const offSegs: Array<{ l: SkLine; p1: Vec2; p2: Vec2; dir: Vec2 }> = [];
    for (const comp of chains) {
      // Determine consistent offset side (+1 or -1) from sidePt relative to the nearest segment in this chain
      let sign = 1;
      if (sidePt) {
        let bestD = Infinity;
        for (const item of comp) {
          const a = P.get(item.flipped ? item.l.b : item.l.a)!;
          const b = P.get(item.flipped ? item.l.a : item.l.b)!;
          const dSeg = segDist2(sidePt, [a.x, a.y], [b.x, b.y]);
          if (dSeg < bestD) {
            bestD = dSeg;
            const v = sub([b.x, b.y], [a.x, a.y]);
            const L = len(v) || 1;
            const s = dot(sub(sidePt, [a.x, a.y]), [-v[1] / L, v[0] / L]);
            sign = s < 0 ? -1 : 1;
          }
        }
      }
      for (const item of comp) {
        const aOrig = P.get(item.l.a)!, bOrig = P.get(item.l.b)!;
        const aDir = item.flipped ? bOrig : aOrig;
        const bDir = item.flipped ? aOrig : bOrig;
        const v = sub([bDir.x, bDir.y], [aDir.x, aDir.y]);
        const L = len(v) || 1;
        const nx = (-v[1] / L) * sign, ny = (v[0] / L) * sign;
        const p1: Vec2 = [aOrig.x + nx * offsetDist, aOrig.y + ny * offsetDist];
        const p2: Vec2 = [bOrig.x + nx * offsetDist, bOrig.y + ny * offsetDist];
        const vOrig = sub([bOrig.x, bOrig.y], [aOrig.x, aOrig.y]);
        const Lo = len(vOrig) || 1;
        offSegs.push({ l: item.l, p1, p2, dir: [vOrig[0] / Lo, vOrig[1] / Lo] as Vec2 });
      }
    }

    // If multiple lines share original endpoints, intersect their offset lines at shared corners
    const cornerMap = new Map<string, Vec2>();
    for (let i = 0; i < offSegs.length; i++) {
      for (let j = i + 1; j < offSegs.length; j++) {
        const s1 = offSegs[i]!, s2 = offSegs[j]!;
        const shared = [s1.l.a, s1.l.b].find((id) => id === s2.l.a || id === s2.l.b);
        if (shared) {
          const hit = lineLineIntersect(s1.p1, s1.dir, s2.p1, s2.dir);
          if (hit) cornerMap.set(shared, hit);
        }
      }
    }

    const ptIdMap = new Map<string, string>();
    const getOffPt = (origId: string, fallback: Vec2) => {
      const ex = ptIdMap.get(origId);
      if (ex) return ex;
      const pos = cornerMap.get(origId) ?? fallback;
      const id = d.point(pos, false);
      ptIdMap.set(origId, id);
      return id;
    };

    for (const s of offSegs) {
      const aId = getOffPt(s.l.a, s.p1);
      const bId = getOffPt(s.l.b, s.p2);
      d.line(aId, bId, false);
    }
  }

  d.commit('Offset entities');
  return null;
}

/** Reflect point `q` across the line defined by `a` and `b`. */
function reflect(q: Vec2, a: Vec2, b: Vec2): Vec2 {
  const v = sub(b, a);
  const L2 = dot(v, v) || 1;
  const t = dot(sub(q, a), v) / L2;
  const foot = add(a, scale(v, t));
  return [2 * foot[0] - q[0], 2 * foot[1] - q[1]];
}

/** Mirror Entities: reflect selected entities across `axisLineId` with symmetric constraints. */
export function mirrorSketchEntities(entityIds: string[], axisLineId: string): string | null {
  const sk = activeSketch();
  if (!sk) return 'No active sketch.';
  const P = pointsOf(sk.entities);
  const axis = sk.entities.find((e): e is SkLine => e.id === axisLineId && e.t === 'line');
  if (!axis) return 'Click a line or centerline to mirror across.';
  const axA = P.get(axis.a)!, axB = P.get(axis.b)!;
  const targets = sk.entities.filter((e) => entityIds.includes(e.id) && e.id !== axisLineId);
  if (!targets.length) return 'Select entities first, then click the mirror line.';

  const d = new Draft(sk, 1e-4, false);
  const ptMap = new Map<string, string>();
  const mirrorPt = (pid: string): string => {
    const ex = ptMap.get(pid);
    if (ex) return ex;
    const orig = P.get(pid)!;
    const mPos = reflect([orig.x, orig.y], [axA.x, axA.y], [axB.x, axB.y]);
    if (dist(mPos, [orig.x, orig.y]) < 1e-4) {
      ptMap.set(pid, pid);
      return pid;
    }
    const nid = d.point(mPos, false);
    ptMap.set(pid, nid);
    d.con('symmetric', [pid, nid, axisLineId]);
    return nid;
  };

  for (const e of targets) {
    if (e.t === 'point') {
      mirrorPt(e.id);
    } else if (e.t === 'line') {
      const na = mirrorPt(e.a), nb = mirrorPt(e.b);
      d.ents.push({ id: cid('l'), t: 'line', a: na, b: nb, ...(e.construction ? { construction: true } : {}) });
    } else if (e.t === 'circle') {
      const nc = mirrorPt(e.c);
      const mid = cid('c');
      d.ents.push({ id: mid, t: 'circle', c: nc, r: e.r, ...(e.construction ? { construction: true } : {}) });
      d.con('equal', [e.id, mid]);
    } else if (e.t === 'arc') {
      // Reflection reverses CCW orientation, so swap a and b
      const nc = mirrorPt(e.c), na = mirrorPt(e.a), nb = mirrorPt(e.b);
      d.ents.push({ id: cid('a'), t: 'arc', c: nc, a: nb, b: na, ...(e.construction ? { construction: true } : {}) });
    }
  }
  d.commit('Mirror entities');
  return null;
}

/** Duplicate selected entities with a 2D transform function. */
function cloneWithTransform(skEnts: SkEntity[], entityIds: string[], xform: (p: Vec2) => Vec2): SkEntity[] {
  const P = pointsOf(skEnts);
  const targets = skEnts.filter((e) => entityIds.includes(e.id));
  const out: SkEntity[] = [];
  const ptMap = new Map<string, string>();
  const mapPt = (pid: string): string => {
    const ex = ptMap.get(pid);
    if (ex) return ex;
    const o = P.get(pid)!;
    const np = xform([o.x, o.y]);
    const nid = cid('p');
    out.push({ id: nid, t: 'point', x: np[0], y: np[1] });
    ptMap.set(pid, nid);
    return nid;
  };
  for (const e of targets) {
    if (e.t === 'point') mapPt(e.id);
    else if (e.t === 'line') out.push({ id: cid('l'), t: 'line', a: mapPt(e.a), b: mapPt(e.b), ...(e.construction ? { construction: true } : {}) });
    else if (e.t === 'circle') out.push({ id: cid('c'), t: 'circle', c: mapPt(e.c), r: e.r, ...(e.construction ? { construction: true } : {}) });
    else if (e.t === 'arc') out.push({ id: cid('a'), t: 'arc', c: mapPt(e.c), a: mapPt(e.a), b: mapPt(e.b), ...(e.construction ? { construction: true } : {}) });
  }
  return out;
}

/** Linear Sketch Pattern: repeat selected entities in X and Y. */
export function linearSketchPattern(entityIds: string[], countX: number, stepX: number, countY: number, stepY: number): string | null {
  const sk = activeSketch();
  if (!sk) return 'No active sketch.';
  if (!entityIds.length) return 'Select entities first to pattern.';
  const nx = Math.max(1, Math.min(50, Math.round(countX)));
  const ny = Math.max(1, Math.min(50, Math.round(countY)));
  if (nx * ny <= 1) return 'Set X or Y count greater than 1.';
  const added: SkEntity[] = [];
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (ix === 0 && iy === 0) continue;
      const dx = ix * stepX, dy = iy * stepY;
      added.push(...cloneWithTransform(sk.entities, entityIds, ([x, y]) => [x + dx, y + dy]));
    }
  }
  commitSketch('Linear sketch pattern', [...sk.entities, ...added], sk.constraints);
  return null;
}

/** Circular Sketch Pattern: repeat selected entities around `center`. */
export function circularSketchPattern(entityIds: string[], count: number, totalDeg: number, center: Vec2 = [0, 0]): string | null {
  const sk = activeSketch();
  if (!sk) return 'No active sketch.';
  if (!entityIds.length) return 'Select entities first to pattern.';
  const n = Math.max(2, Math.min(64, Math.round(count)));
  const full = Math.abs(totalDeg) >= 359.999;
  const stepRad = ((totalDeg * Math.PI) / 180) / (full ? n : n - 1);
  const added: SkEntity[] = [];
  for (let i = 1; i < n; i++) {
    const ang = i * stepRad;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    added.push(
      ...cloneWithTransform(sk.entities, entityIds, ([x, y]) => {
        const dx = x - center[0], dy = y - center[1];
        return [center[0] + dx * ca - dy * sa, center[1] + dx * sa + dy * ca];
      }),
    );
  }
  commitSketch('Circular sketch pattern', [...sk.entities, ...added], sk.constraints);
  return null;
}

// ------------------------------------------------------------------ Use / Project (Convert Entities)

interface ProjectCandidate {
  kind: 'line' | 'circle' | 'arc' | 'poly' | 'point';
  pts: Vec2[];
  center?: Vec2;
  radius?: number;
  dist: number;
}

function segDist2(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2));
  return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
}

function chainFromSegments(segs: Array<[Vec2, Vec2]>): Vec2[] {
  if (!segs.length) return [];
  const pts: Vec2[] = [segs[0]![0], segs[0]![1]];
  for (let i = 1; i < segs.length; i++) {
    const [a, b] = segs[i]!;
    const last = pts[pts.length - 1]!;
    if (dist(last, a) < 1e-3) pts.push(b);
    else if (dist(last, b) < 1e-3) pts.push(a);
    else pts.push(a, b);
  }
  return pts;
}

function classifyProjectedEdge(pts: Vec2[]): Omit<ProjectCandidate, 'dist'> | null {
  if (pts.length < 2) return null;
  const first = pts[0]!, last = pts[pts.length - 1]!;
  const closed = pts.length >= 6 && dist(first, last) < 1e-2;
  // Check if all points lie on one straight line
  if (!closed) {
    const v = sub(last, first);
    const L = len(v);
    if (L < 1e-4) return { kind: 'point', pts: [first] };
    let maxDev = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      maxDev = Math.max(maxDev, Math.abs(cross(sub(pts[i]!, first), v)) / L);
    }
    if (maxDev < 0.05) return { kind: 'line', pts: [first, last] };
  }
  // Check if points lie on a circle / arc
  if (pts.length >= 4) {
    const mid = pts[Math.floor(pts.length / 2)]!;
    const q3 = closed ? pts[Math.floor(pts.length / 4)]! : last;
    const c = circumcenter(first, mid, q3);
    if (c) {
      const r = dist(c, first);
      if (r > 0.05 && r < 1e5) {
        let maxErr = 0;
        for (const q of pts) maxErr = Math.max(maxErr, Math.abs(dist(c, q) - r));
        if (maxErr < Math.max(0.06, r * 0.015)) {
          if (closed) return { kind: 'circle', pts, center: c, radius: r };
          // Ensure CCW orientation from a -> b
          const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
          const a0 = Math.atan2(first[1] - c[1], first[0] - c[0]);
          const am = Math.atan2(mid[1] - c[1], mid[0] - c[0]);
          const a1 = Math.atan2(last[1] - c[1], last[0] - c[0]);
          const ccw = norm(am - a0) < norm(a1 - a0);
          return { kind: 'arc', pts: ccw ? [first, last] : [last, first], center: c, radius: r };
        }
      }
    }
  }
  // Decimate dense polylines slightly so sketch stays fast
  const simp: Vec2[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    if (dist(simp[simp.length - 1]!, pts[i]!) > 0.25 || i === pts.length - 1) simp.push(pts[i]!);
  }
  return { kind: 'poly', pts: simp };
}

/** Find the nearest 3D solid edge, vertex, or other-sketch entity projected onto `frame`. */
export function findProjectableAt(clickLocal: Vec2, frame: Frame3, tol: number): ProjectCandidate | null {
  const state = useCadStore.getState();
  const build = state.build;
  const sk = activeSketch();
  let best: ProjectCandidate | null = null;
  const consider = (cand: Omit<ProjectCandidate, 'dist'>, d: number) => {
    if (d <= tol && (!best || d < best.dist)) best = { ...cand, dist: d };
  };

  // 1. Project 3D body & surface edges (and vertices)
  const meshes = [...(build?.bodies ?? []), ...(build?.surfaces ?? [])];
  for (const body of meshes) {
    for (const g of body.edgeGroups) {
      const segs: Array<[Vec2, Vec2]> = [];
      let minD = Infinity;
      for (let k = g.start; k + 1 < g.start + g.count; k += 2) {
        const a3: Vec3 = [body.lines[k * 3]!, body.lines[k * 3 + 1]!, body.lines[k * 3 + 2]!];
        const b3: Vec3 = [body.lines[(k + 1) * 3]!, body.lines[(k + 1) * 3 + 1]!, body.lines[(k + 1) * 3 + 2]!];
        const a2 = toLocal(frame, a3);
        const b2 = toLocal(frame, b3);
        segs.push([a2, b2]);
        const d = segDist2(clickLocal, a2, b2);
        if (d < minD) minD = d;
      }
      if (minD <= tol && segs.length) {
        const chain = chainFromSegments(segs);
        const cls = classifyProjectedEdge(chain);
        if (cls) consider(cls, minD);
      }
    }
  }

  // 2. Project entities from other sketches onto the active sketch plane
  for (const f of state.doc.features) {
    if (f.type !== 'sketch' || f.suppressed || f.id === sk?.id) continue;
    const oframe = sketchFrame(f as SketchFeature, build);
    if (!oframe) continue;
    const oP = pointsOf((f as SketchFeature).entities);
    const mapPt = (q: Vec2): Vec2 => toLocal(frame, toWorld(oframe, q));
    for (const e of (f as SketchFeature).entities) {
      if (e.t === 'point') {
        const q = mapPt([e.x, e.y]);
        consider({ kind: 'point', pts: [q] }, dist(clickLocal, q) + tol * 0.15);
      } else if (e.t === 'line') {
        const a = oP.get(e.a), b = oP.get(e.b);
        if (!a || !b) continue;
        const a2 = mapPt([a.x, a.y]), b2 = mapPt([b.x, b.y]);
        consider({ kind: 'line', pts: [a2, b2] }, segDist2(clickLocal, a2, b2));
      } else if (e.t === 'circle') {
        const c = oP.get(e.c);
        if (!c) continue;
        const pts: Vec2[] = [];
        for (let i = 0; i <= 32; i++) {
          const t = (i * 2 * Math.PI) / 32;
          pts.push(mapPt([c.x + e.r * Math.cos(t), c.y + e.r * Math.sin(t)]));
        }
        let minD = Infinity;
        for (let i = 0; i + 1 < pts.length; i++) minD = Math.min(minD, segDist2(clickLocal, pts[i]!, pts[i + 1]!));
        if (minD <= tol) {
          const cls = classifyProjectedEdge(pts);
          if (cls) consider(cls, minD);
        }
      } else if (e.t === 'arc') {
        const c = oP.get(e.c), a = oP.get(e.a), b = oP.get(e.b);
        if (!c || !a || !b) continue;
        const r = dist([c.x, c.y], [a.x, a.y]);
        const a0 = Math.atan2(a.y - c.y, a.x - c.x);
        const a1 = Math.atan2(b.y - c.y, b.x - c.x);
        const sweep = ((a1 - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
        const pts: Vec2[] = [];
        for (let i = 0; i <= 24; i++) {
          const t = a0 + (sweep * i) / 24;
          pts.push(mapPt([c.x + r * Math.cos(t), c.y + r * Math.sin(t)]));
        }
        let minD = Infinity;
        for (let i = 0; i + 1 < pts.length; i++) minD = Math.min(minD, segDist2(clickLocal, pts[i]!, pts[i + 1]!));
        if (minD <= tol) {
          const cls = classifyProjectedEdge(pts);
          if (cls) consider(cls, minD);
        }
      }
    }
  }
  return best;
}

/** Project the clicked 3D edge / vertex / other-sketch curve into the active sketch (locked with fix constraints). */
export function projectGeometryAt(clickLocal: Vec2, frame: Frame3, tol: number): string | null {
  const cand = findProjectableAt(clickLocal, frame, tol);
  if (!cand) return 'Click a 3D edge, vertex, or curve from another sketch to project.';
  const d = draft(tol * 0.5);
  if (!d) return 'No active sketch.';
  if (cand.kind === 'point') {
    const pid = d.point(cand.pts[0]!);
    d.con('fix', [pid]);
  } else if (cand.kind === 'line') {
    const a = d.point(cand.pts[0]!);
    const b = d.point(cand.pts[1]!);
    if (a === b) return 'Projected edge collapses to a point on this plane.';
    d.line(a, b, false);
    d.con('fix', [a]);
    d.con('fix', [b]);
  } else if (cand.kind === 'circle' && cand.center && cand.radius) {
    const c = d.point(cand.center);
    d.circle(c, cand.radius);
    d.con('fix', [c]);
  } else if (cand.kind === 'arc' && cand.center) {
    const c = d.point(cand.center);
    const a = d.point(cand.pts[0]!);
    const b = d.point(cand.pts[1]!);
    d.arc(c, a, b);
    d.con('fix', [c]);
    d.con('fix', [a]);
    d.con('fix', [b]);
  } else if (cand.kind === 'poly') {
    const ids = cand.pts.map((q) => d.point(q, true));
    for (let i = 0; i + 1 < ids.length; i++) {
      if (ids[i] !== ids[i + 1]) d.line(ids[i]!, ids[i + 1]!, false);
    }
    if (ids[0]) d.con('fix', [ids[0]!]);
    if (ids[ids.length - 1]) d.con('fix', [ids[ids.length - 1]!]);
  }
  d.commit('Use / Project');
  return null;
}

// ------------------------------------------------------------------ Tangent Arc

/** Unit tangent direction leaving an endpoint `ptId` of a line or arc. */
export function tangentAtPoint(sk: SketchFeature, ptId: string): { pos: Vec2; dir: Vec2; hostId: string } | null {
  const P = pointsOf(sk.entities);
  const pt = P.get(ptId);
  if (!pt) return null;
  for (const e of sk.entities) {
    if (e.t === 'line' && (e.a === ptId || e.b === ptId)) {
      const other = P.get(e.a === ptId ? e.b : e.a);
      if (!other) continue;
      const v = sub([pt.x, pt.y], [other.x, other.y]);
      const L = len(v);
      if (L > 1e-6) return { pos: [pt.x, pt.y], dir: [v[0] / L, v[1] / L], hostId: e.id };
    }
    if (e.t === 'arc' && (e.a === ptId || e.b === ptId)) {
      const c = P.get(e.c);
      if (!c) continue;
      const rad = sub([pt.x, pt.y], [c.x, c.y]);
      const r = len(rad);
      if (r < 1e-6) continue;
      // CCW tangent at b is (-ry, rx), at a leaving backwards is (ry, -rx)
      const dir: Vec2 = e.b === ptId ? [-rad[1] / r, rad[0] / r] : [rad[1] / r, -rad[0] / r];
      return { pos: [pt.x, pt.y], dir, hostId: e.id };
    }
  }
  return null;
}

/** Solve exact circle center & orientation for an arc starting at `start` with tangent `tdir` and ending at `end`. */
export function solveTangentArc(start: Vec2, tdir: Vec2, end: Vec2): { center: Vec2; ccw: boolean; r: number } | null {
  const chord = sub(end, start);
  const L2 = dot(chord, chord);
  if (L2 < 1e-6) return null;
  // Normal to tangent (left): n = (-ty, tx). Center = start + k * n where |end - center| = |k|
  const n: Vec2 = [-tdir[1], tdir[0]];
  const denom = 2 * dot(chord, n);
  if (Math.abs(denom) < 1e-6) return null;
  const k = L2 / denom;
  const center = add(start, scale(n, k));
  return { center, ccw: k > 0, r: Math.abs(k) };
}

/** Tangent Arc: click an endpoint of a line/arc, then click the arc endpoint. */
export function addTangentArc(startPtId: string, endPt: Vec2, tol: number): string | null {
  const sk = activeSketch();
  if (!sk) return 'No active sketch.';
  const tan = tangentAtPoint(sk, startPtId);
  if (!tan) return 'Click an endpoint of an existing line or arc first.';
  const sol = solveTangentArc(tan.pos, tan.dir, endPt);
  if (!sol || sol.r > 1e5) return 'Move the endpoint off the tangent line to form an arc.';
  const d = draft(tol);
  if (!d) return 'No active sketch.';
  const cId = d.point(sol.center, false);
  const eId = d.point(endPt, true);
  const aId = d.arc(cId, sol.ccw ? startPtId : eId, sol.ccw ? eId : startPtId);
  d.con('tangent', [tan.hostId, aId]);
  d.commit('Tangent arc');
  return null;
}

// ------------------------------------------------------------------ Split Entities

/** Split a line, arc, or circle at the clicked point into two connected entities. */
export function splitEntityAt(entityId: string, clickPt: Vec2): string | null {
  const sk = activeSketch();
  if (!sk) return 'No active sketch.';
  const P = pointsOf(sk.entities);
  const e = sk.entities.find((x) => x.id === entityId);
  if (!e || e.t === 'point') return 'Click on a line, arc, or circle to split it.';
  if (e.t === 'line') {
    const a = P.get(e.a)!, b = P.get(e.b)!;
    const v = sub([b.x, b.y], [a.x, a.y]);
    const L2 = dot(v, v) || 1;
    const t = dot(sub(clickPt, [a.x, a.y]), v) / L2;
    if (t <= 0.02 || t >= 0.98) return 'Click closer to the middle of the line to split it.';
    const midPos = add([a.x, a.y], scale(v, t));
    const midId = cid('p');
    const l1: SkEntity = { id: cid('l'), t: 'line', a: e.a, b: midId, ...(e.construction ? { construction: true } : {}) };
    const l2: SkEntity = { id: cid('l'), t: 'line', a: midId, b: e.b, ...(e.construction ? { construction: true } : {}) };
    const nextEnts = [...sk.entities.filter((x) => x.id !== e.id), { id: midId, t: 'point' as const, x: midPos[0], y: midPos[1] }, l1, l2];
    const nextCons = sk.constraints.filter((c) => !c.refs.includes(e.id));
    commitSketch('Split line', nextEnts, nextCons);
    return null;
  }
  if (e.t === 'circle') {
    const c = P.get(e.c)!;
    const ang = Math.atan2(clickPt[1] - c.y, clickPt[0] - c.x);
    const p1Pos: Vec2 = [c.x + e.r * Math.cos(ang), c.y + e.r * Math.sin(ang)];
    const p2Pos: Vec2 = [c.x - e.r * Math.cos(ang), c.y - e.r * Math.sin(ang)];
    const p1 = cid('p'), p2 = cid('p');
    const a1: SkEntity = { id: cid('a'), t: 'arc', c: e.c, a: p1, b: p2, ...(e.construction ? { construction: true } : {}) };
    const a2: SkEntity = { id: cid('a'), t: 'arc', c: e.c, a: p2, b: p1, ...(e.construction ? { construction: true } : {}) };
    const nextEnts = [
      ...sk.entities.filter((x) => x.id !== e.id),
      { id: p1, t: 'point' as const, x: p1Pos[0], y: p1Pos[1] },
      { id: p2, t: 'point' as const, x: p2Pos[0], y: p2Pos[1] },
      a1, a2,
    ];
    const nextCons = sk.constraints.filter((k) => !k.refs.includes(e.id));
    commitSketch('Split circle', nextEnts, nextCons);
    return null;
  }
  if (e.t === 'arc') {
    const c = P.get(e.c)!, a = P.get(e.a)!, b = P.get(e.b)!;
    const r = dist([c.x, c.y], [a.x, a.y]);
    const ang = Math.atan2(clickPt[1] - c.y, clickPt[0] - c.x);
    const splitPos: Vec2 = [c.x + r * Math.cos(ang), c.y + r * Math.sin(ang)];
    if (dist(splitPos, [a.x, a.y]) < 1e-3 || dist(splitPos, [b.x, b.y]) < 1e-3) return 'Click away from the arc endpoints.';
    const mId = cid('p');
    const a1: SkEntity = { id: cid('a'), t: 'arc', c: e.c, a: e.a, b: mId, ...(e.construction ? { construction: true } : {}) };
    const a2: SkEntity = { id: cid('a'), t: 'arc', c: e.c, a: mId, b: e.b, ...(e.construction ? { construction: true } : {}) };
    const nextEnts = [...sk.entities.filter((x) => x.id !== e.id), { id: mId, t: 'point' as const, x: splitPos[0], y: splitPos[1] }, a1, a2];
    const nextCons = sk.constraints.filter((k) => !k.refs.includes(e.id));
    commitSketch('Split arc', nextEnts, nextCons);
    return null;
  }
  return null;
}

// ------------------------------------------------------------------ 3-Point Rectangle, Center Slot, Arc Slot

/** 3-Point Angled Rectangle: p1 → p2 defines edge 1, p3 defines perpendicular width. */
export function addRect3(p1: Vec2, p2: Vec2, p3: Vec2, tol: number): string[] | undefined {
  const v = sub(p2, p1);
  const L = len(v);
  if (L < 1e-6) return;
  const n: Vec2 = [-v[1] / L, v[0] / L];
  const w = dot(sub(p3, p2), n);
  if (Math.abs(w) < 1e-6) return;
  const off = scale(n, w);
  const c3 = add(p2, off), c4 = add(p1, off);
  const d = draft(tol);
  if (!d) return;
  const a = d.point(p1), b = d.point(p2), c = d.point(c3, false), e = d.point(c4, false);
  const l1 = d.line(a, b, false), l2 = d.line(b, c, false), l3 = d.line(c, e, false), l4 = d.line(e, a, false);
  d.con('parallel', [l1, l3]);
  d.con('parallel', [l2, l4]);
  d.con('perpendicular', [l1, l2]);
  d.commit('3-point rectangle');
  return d.added;
}

/** Centerpoint Slot: center of slot, one end center, and width guide point. */
export function addCenterSlot(center: Vec2, end1: Vec2, guide: Vec2, tol: number) {
  const end2: Vec2 = [2 * center[0] - end1[0], 2 * center[1] - end1[1]];
  const L = dist(end1, end2) || 1;
  const r = Math.max(0.2, Math.abs(((guide[0] - end1[0]) * -(end2[1] - end1[1]) + (guide[1] - end1[1]) * (end2[0] - end1[0])) / L));
  return addSlot(end1, end2, r, tol);
}

/** Curved Arc Slot: arc center, arc start center, arc end center, and slot half-width. */
export function addArcSlot(center: Vec2, startCenter: Vec2, endGuide: Vec2, slotRadius: number, tol: number): string[] | undefined {
  const R = dist(center, startCenter);
  const r = Math.max(0.2, Math.min(R * 0.85, slotRadius));
  if (R < 0.5) return;
  const a0 = Math.atan2(startCenter[1] - center[1], startCenter[0] - center[0]);
  const a1 = Math.atan2(endGuide[1] - center[1], endGuide[0] - center[0]);
  const pt = (rad: number, ang: number): Vec2 => [center[0] + rad * Math.cos(ang), center[1] + rad * Math.sin(ang)];
  const d = draft(tol);
  if (!d) return;
  const cId = d.point(center);
  const sc0 = d.point(pt(R, a0), false);
  const sc1 = d.point(pt(R, a1), false);
  const out0 = d.point(pt(R + r, a0), false);
  const out1 = d.point(pt(R + r, a1), false);
  const in0 = d.point(pt(R - r, a0), false);
  const in1 = d.point(pt(R - r, a1), false);
  // Outer arc (CCW from a0 -> a1), End cap at a1 (CCW from out1 -> in1), Inner arc (CW -> CCW from in1 -> in0), Start cap at a0 (CCW from in0 -> out0)
  d.arc(cId, out0, out1);
  d.arc(sc1, out1, in1);
  d.arc(cId, in1, in0);
  d.arc(sc0, in0, out0);
  d.commit('Arc slot');
  return d.added;
}

// ------------------------------------------------------------------ Intersect (3D body × sketch plane)

/** Intersect all 3D solid bodies with the active sketch plane (z = 0 in frame) and add sketch lines. */
export function intersectBodiesWithPlane(frame: Frame3, tol: number): string | null {
  const state = useCadStore.getState();
  const bodies = state.build?.bodies ?? [];
  if (!bodies.length) return 'No 3D solid body to intersect with this sketch plane.';

  const segs: Array<[Vec2, Vec2]> = [];
  const toL = (v: Float32Array, idx: number): Vec3 => {
    const p: Vec3 = [v[idx * 3]!, v[idx * 3 + 1]!, v[idx * 3 + 2]!];
    const d = [p[0] - frame.origin[0], p[1] - frame.origin[1], p[2] - frame.origin[2]];
    const lx = d[0]! * frame.xDir[0] + d[1]! * frame.xDir[1] + d[2]! * frame.xDir[2];
    const ly = d[0]! * frame.yDir[0] + d[1]! * frame.yDir[1] + d[2]! * frame.yDir[2];
    const lz = d[0]! * frame.normal[0] + d[1]! * frame.normal[1] + d[2]! * frame.normal[2];
    return [lx, ly, lz];
  };

  for (const b of bodies) {
    const tris = b.triangles;
    const verts = b.vertices;
    for (let i = 0; i + 2 < tris.length; i += 3) {
      const p0 = toL(verts, tris[i]!);
      const p1 = toL(verts, tris[i + 1]!);
      const p2 = toL(verts, tris[i + 2]!);
      const pts: Vec2[] = [];
      for (const [a, c] of [[p0, p1], [p1, p2], [p2, p0]] as const) {
        if ((a[2] <= 0 && c[2] >= 0) || (a[2] >= 0 && c[2] <= 0)) {
          const dz = c[2] - a[2];
          if (Math.abs(dz) < 1e-7) continue;
          const t = -a[2] / dz;
          if (t >= -1e-6 && t <= 1 + 1e-6) {
            const q: Vec2 = [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];
            if (!pts.some((x) => dist(x, q) < 1e-4)) pts.push(q);
          }
        }
      }
      if (pts.length === 2 && dist(pts[0]!, pts[1]!) > 1e-3) segs.push([pts[0]!, pts[1]!]);
    }
  }
  if (!segs.length) return 'The sketch plane does not intersect any 3D solid.';

  // Stitch & simplify collinear segments so we produce clean sketch lines
  const d = draft(Math.max(0.05, tol * 0.25));
  if (!d) return 'No active sketch.';
  const used = new Uint8Array(segs.length);
  const chains: Vec2[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Vec2[] = [segs[i]![0], segs[i]![1]];
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < segs.length; j++) {
        if (used[j]) continue;
        const [a, b] = segs[j]!;
        if (dist(chain[chain.length - 1]!, a) < 0.05) { chain.push(b); used[j] = 1; grew = true; }
        else if (dist(chain[chain.length - 1]!, b) < 0.05) { chain.push(a); used[j] = 1; grew = true; }
        else if (dist(chain[0]!, b) < 0.05) { chain.unshift(a); used[j] = 1; grew = true; }
        else if (dist(chain[0]!, a) < 0.05) { chain.unshift(b); used[j] = 1; grew = true; }
      }
    }
    chains.push(chain);
  }

  for (const ch of chains) {
    // Simplify nearly collinear interior points
    const simp: Vec2[] = [ch[0]!];
    for (let i = 1; i + 1 < ch.length; i++) {
      const prev = simp[simp.length - 1]!, cur = ch[i]!, next = ch[i + 1]!;
      const v1 = sub(cur, prev), v2 = sub(next, cur);
      const l1 = len(v1), l2 = len(v2);
      if (l1 < 0.1) continue;
      if (l2 > 1e-5 && Math.abs(cross(v1, v2)) / (l1 * l2) < 0.02 && dot(v1, v2) > 0) continue;
      simp.push(cur);
    }
    simp.push(ch[ch.length - 1]!);
    const ids = simp.map((q) => d.point(q, true));
    for (let i = 0; i + 1 < ids.length; i++) {
      if (ids[i] !== ids[i + 1]) d.line(ids[i]!, ids[i + 1]!, false);
    }
    if (ids[0]) d.con('fix', [ids[0]!]);
    if (ids[ids.length - 1]) d.con('fix', [ids[ids.length - 1]!]);
  }
  d.commit('Intersect with 3D solid');
  return null;
}

// ------------------------------------------------------------------ Sketch Text (extrudable glyph outlines)

/** Convert text string into closed sketch line outlines using opentype.js at `at` with `height` (mm). */
export async function addSketchText(at: Vec2, text: string, height: number, fontId?: string): Promise<string | null> {
  const t = text.trim();
  if (!t) return 'Enter text to place.';
  const h = Math.max(1, Math.min(500, height));
  const fid = fontId || bundledFonts()[0]?.id || 'cairo-bold';
  const font = await loadFont(fid);
  const path = font.getPath(t, at[0], -at[1], h);
  const contours: Vec2[][] = [];
  let cur: Vec2[] = [];
  let pen: Vec2 = [0, 0];
  let start: Vec2 = [0, 0];
  const push = (x: number, y: number) => {
    const q: Vec2 = [x, -y]; // opentype Y is down; sketch Y is up
    if (!cur.length || dist(cur[cur.length - 1]!, q) > 0.05) cur.push(q);
    pen = [x, y];
  };
  for (const cmd of path.commands) {
    if (cmd.type === 'M') {
      if (cur.length >= 2) contours.push(cur);
      cur = [];
      start = [cmd.x, cmd.y];
      push(cmd.x, cmd.y);
    } else if (cmd.type === 'L') {
      push(cmd.x, cmd.y);
    } else if (cmd.type === 'Q') {
      const [x0, y0] = pen;
      for (let i = 1; i <= 5; i++) {
        const u = i / 5, mu = 1 - u;
        push(mu * mu * x0 + 2 * mu * u * cmd.x1 + u * u * cmd.x, mu * mu * y0 + 2 * mu * u * cmd.y1 + u * u * cmd.y);
      }
    } else if (cmd.type === 'C') {
      const [x0, y0] = pen;
      for (let i = 1; i <= 6; i++) {
        const u = i / 6, mu = 1 - u;
        push(
          mu ** 3 * x0 + 3 * mu * mu * u * cmd.x1 + 3 * mu * u * u * cmd.x2 + u ** 3 * cmd.x,
          mu ** 3 * y0 + 3 * mu * mu * u * cmd.y1 + 3 * mu * u * u * cmd.y2 + u ** 3 * cmd.y,
        );
      }
    } else if (cmd.type === 'Z') {
      if (cur.length >= 2) {
        if (dist(cur[cur.length - 1]!, [start[0], -start[1]]) > 0.05) cur.push([start[0], -start[1]]);
        contours.push(cur);
      }
      cur = [];
    }
  }
  if (cur.length >= 2) contours.push(cur);
  if (!contours.length) return 'Could not generate outlines for that text.';
  const d = draft(0.02);
  if (!d) return 'No active sketch.';
  for (const poly of contours) {
    const closed = poly.length >= 3 && dist(poly[0]!, poly[poly.length - 1]!) < 0.1;
    const pts = closed ? poly.slice(0, -1) : poly;
    const ids = pts.map((q) => d.point(q, false));
    for (let i = 0; i + 1 < ids.length; i++) d.line(ids[i]!, ids[i + 1]!, false);
    if (closed && ids.length >= 3) d.line(ids[ids.length - 1]!, ids[0]!, false);
  }
  d.commit(`Sketch text "${t}"`);
  return null;
}

// ------------------------------------------------------------------ Move / Copy / Rotate / Scale Sketch Entities

/** Transform (or copy) selected sketch entities: move, rotate, or scale. */
export function transformSketchEntities(
  entityIds: string[],
  mode: 'move' | 'rotate' | 'scale',
  params: { dx?: number; dy?: number; angleDeg?: number; factor?: number; cx?: number; cy?: number; copy?: boolean },
): string | null {
  const sk = activeSketch();
  if (!sk) return 'No active sketch.';
  if (!entityIds.length) return 'Select sketch entities first.';
  const cx = params.cx ?? 0, cy = params.cy ?? 0;
  const rad = ((params.angleDeg ?? 0) * Math.PI) / 180;
  const ca = Math.cos(rad), sa = Math.sin(rad);
  const k = params.factor ?? 1;
  if (mode === 'scale' && Math.abs(k) < 1e-4) return 'Scale factor cannot be zero.';

  const xform = ([x, y]: Vec2): Vec2 => {
    if (mode === 'move') return [x + (params.dx ?? 0), y + (params.dy ?? 0)];
    if (mode === 'rotate') {
      const rx = x - cx, ry = y - cy;
      return [cx + rx * ca - ry * sa, cy + rx * sa + ry * ca];
    }
    return [cx + (x - cx) * k, cy + (y - cy) * k];
  };

  if (params.copy) {
    const added = cloneWithTransform(sk.entities, entityIds, xform).map((e) =>
      e.t === 'circle' && mode === 'scale' ? { ...e, r: Math.abs(e.r * k) } : e,
    );
    commitSketch(`Copy (${mode})`, [...sk.entities, ...added], sk.constraints);
    return null;
  }

  // In-place transform of all points referenced by the selected entities
  const ptIds = new Set<string>();
  for (const e of sk.entities) {
    if (!entityIds.includes(e.id)) continue;
    if (e.t === 'point') ptIds.add(e.id);
    else if (e.t === 'line') { ptIds.add(e.a); ptIds.add(e.b); }
    else if (e.t === 'circle') ptIds.add(e.c);
    else if (e.t === 'arc') { ptIds.add(e.c); ptIds.add(e.a); ptIds.add(e.b); }
  }
  const nextEnts = sk.entities.map((e) => {
    if (e.t === 'point' && ptIds.has(e.id)) {
      const [nx, ny] = xform([e.x, e.y]);
      return { ...e, x: nx, y: ny };
    }
    if (e.t === 'circle' && entityIds.includes(e.id) && mode === 'scale') {
      return { ...e, r: Math.abs(e.r * k) };
    }
    return e;
  });
  commitSketch(`Sketch ${mode}`, nextEnts, sk.constraints);
  return null;
}
