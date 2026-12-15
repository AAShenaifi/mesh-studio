// Edit-mode operators (Blender's mesh tools). Each returns a new mesh and the selection that follows.
import {
  add, compact, cross, dot, ek, ekA, ekB, edgeFaces, faceCenter, faceNormal, faceOf, facesOf, len, lerp, makePoly, matsOf, mul, nFaces, nVerts,
  norm, sub, topo, triangulateFace, vertFaces, vget, weldVerts, type Poly, type V3,
} from './poly';
import { emptySel, fullSel, edgeRing, type Sel, type SelectMode } from './select';

export interface OpResult {
  mesh: Poly;
  sel: Sel;
  mode?: SelectMode;
  /** Vertices an interactive move should drag next (extrude, duplicate). */
  moving?: number[];
  /** Suggested move direction (extrude along the normal). */
  dir?: V3;
}

class Builder {
  v: number[];
  f: number[][];
  m: number[];
  constructor(mesh: Poly) {
    this.v = Array.from(mesh.v);
    this.f = facesOf(mesh);
    this.m = matsOf(mesh);
  }
  addV(p: V3): number {
    this.v.push(p[0], p[1], p[2]);
    return this.v.length / 3 - 1;
  }
  get(i: number): V3 {
    return [this.v[i * 3]!, this.v[i * 3 + 1]!, this.v[i * 3 + 2]!];
  }
  set(i: number, p: V3) {
    this.v[i * 3] = p[0];
    this.v[i * 3 + 1] = p[1];
    this.v[i * 3 + 2] = p[2];
  }
  done(): Poly {
    return makePoly(this.v, this.f, this.m);
  }
}

/** Half-edges (a→b) on the border of a face set, in the direction the faces use them. */
function regionBorder(m: Poly, faces: Set<number>): Array<[number, number, number]> {
  const t = topo(m);
  const out: Array<[number, number, number]> = [];
  for (const f of faces) {
    const fv = faceOf(m, f);
    for (let i = 0; i < fv.length; i++) {
      const a = fv[i]!;
      const b = fv[(i + 1) % fv.length]!;
      const e = t.edgeIndex.get(ek(a, b))!;
      const inside = [...edgeFaces(t, e)].filter((g) => faces.has(g)).length;
      if (inside === 1) out.push([a, b, f]);
    }
  }
  return out;
}

const avgNormal = (m: Poly, faces: Iterable<number>): V3 => {
  let n: V3 = [0, 0, 0];
  for (const f of faces) n = add(n, faceNormal(m, f));
  return norm(n);
};

// ---------------------------------------------------------------- extrude

/** Extrudes a face region (shared border, like Blender's E). The new top faces stay selected. */
export function extrudeFaces(m: Poly, faces: Set<number>): OpResult {
  const B = new Builder(m);
  const border = regionBorder(m, faces);
  const regionVerts = new Set<number>();
  for (const f of faces) for (const v of faceOf(m, f)) regionVerts.add(v);
  const dup = new Map<number, number>();
  for (const v of regionVerts) dup.set(v, B.addV(B.get(v)));
  // side faces along the border
  for (const [a, b, f] of border) {
    B.f.push([a, b, dup.get(b)!, dup.get(a)!]);
    B.m.push(B.m[f] ?? 0);
  }
  for (const f of faces) B.f[f] = B.f[f]!.map((v) => dup.get(v)!);
  // a closed region (whole closed mesh) keeps no bottom: the old vertices become unused
  let mesh = B.done();
  const moving = [...dup.values()];
  const dir = avgNormal(m, faces);
  if (!border.length) {
    const r = compact(mesh.v, facesOf(mesh), matsOf(mesh));
    mesh = r.mesh;
    return { mesh, sel: fullSel(mesh, { ...emptySel(), f: new Set(faces) }, 'face'), moving: moving.map((v) => r.vmap[v]!).filter((v) => v >= 0), dir };
  }
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: new Set(faces) }, 'face'), moving, dir };
}

/** Extrudes each face on its own (Alt+E → Individual Faces). */
export function extrudeIndividual(m: Poly, faces: Set<number>): OpResult {
  let mesh = m;
  const moving: number[] = [];
  for (const f of faces) {
    const r = extrudeFaces(mesh, new Set([f]));
    mesh = r.mesh;
    moving.push(...(r.moving ?? []));
  }
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: new Set(faces) }, 'face'), moving, dir: avgNormal(m, faces) };
}

/** Extrudes border edges into new faces (edge / vertex mode on open borders). */
export function extrudeEdges(m: Poly, edges: Set<number>): OpResult {
  const t = topo(m);
  const B = new Builder(m);
  const dup = new Map<number, number>();
  const d = (v: number) => {
    let x = dup.get(v);
    if (x === undefined) { x = B.addV(B.get(v)); dup.set(v, x); }
    return x;
  };
  const newEdges = new Set<number>();
  let dir: V3 = [0, 0, 0];
  for (const k of edges) {
    const e = t.edgeIndex.get(k);
    if (e === undefined) continue;
    const fs = edgeFaces(t, e);
    if (fs.length !== 1) continue; // only open border edges grow new faces
    const f = fs[0]!;
    const fv = faceOf(m, f);
    const a0 = ekA(k), b0 = ekB(k);
    const ia = fv.indexOf(a0);
    // the face uses a→b or b→a; the new face runs the other way
    const [a, b] = fv[(ia + 1) % fv.length] === b0 ? [a0, b0] : [b0, a0];
    B.f.push([b, a, d(a), d(b)]);
    B.m.push(B.m[f] ?? 0);
    newEdges.add(ek(d(a), d(b)));
    // outward direction: away from the face centre, in the face plane
    const mid = mul(add(vget(m, a), vget(m, b)), 0.5);
    dir = add(dir, norm(sub(mid, faceCenter(m, f))));
  }
  const mesh = B.done();
  if (!dup.size) return { mesh: m, sel: fullSel(m, { ...emptySel(), e: new Set(edges) }, 'edge') };
  return { mesh, sel: fullSel(mesh, { ...emptySel(), e: newEdges }, 'edge'), moving: [...dup.values()], dir: norm(dir) };
}

// ---------------------------------------------------------------- inset

/** Insets faces (I): a ring of faces around the region; `depth` pushes the inner faces along the normal. */
export function inset(m: Poly, faces: Set<number>, thickness: number, depth = 0, individual = false): OpResult {
  if (individual) {
    let mesh = m;
    for (const f of faces) mesh = inset(mesh, new Set([f]), thickness, depth, false).mesh;
    return { mesh, sel: fullSel(mesh, { ...emptySel(), f: new Set(faces) }, 'face') };
  }
  const border = regionBorder(m, faces);
  const r = extrudeFaces(m, faces);
  const B = new Builder(r.mesh);
  // new vertex of each old border vertex
  const dupOf = new Map<number, number>();
  for (const [a, b, f] of border) {
    const fv = B.f[f]!;
    const oldFv = faceOf(m, f);
    dupOf.set(a, fv[oldFv.indexOf(a)]!);
    dupOf.set(b, fv[oldFv.indexOf(b)]!);
  }
  // inward direction per border vertex from its border edges
  const acc = new Map<number, V3[]>();
  for (const [a, b, f] of border) {
    const n = faceNormal(m, f);
    const inward = norm(cross(n, sub(vget(m, b), vget(m, a))));
    for (const v of [a, b]) {
      const l = acc.get(v) ?? [];
      l.push(inward);
      acc.set(v, l);
    }
  }
  const nrm = avgNormal(m, faces);
  for (const [v, dirs] of acc) {
    let d: V3 = [0, 0, 0];
    for (const x of dirs) d = add(d, x);
    d = norm(d);
    const c = Math.max(0.2, dot(d, dirs[0]!));
    const nv = dupOf.get(v)!;
    B.set(nv, add(add(vget(m, v), mul(d, thickness / c)), mul(nrm, depth)));
  }
  // interior vertices only move with depth
  if (depth) {
    const regionVerts = new Set<number>();
    for (const f of faces) for (const v of faceOf(m, f)) regionVerts.add(v);
    for (const v of regionVerts) {
      if (acc.has(v)) continue;
      const nv = B.f[[...faces].find((f) => faceOf(m, f).includes(v))!]![faceOf(m, [...faces].find((f) => faceOf(m, f).includes(v))!).indexOf(v)]!;
      B.set(nv, add(vget(m, v), mul(nrm, depth)));
    }
  }
  const mesh = B.done();
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: new Set(faces) }, 'face') };
}

// ---------------------------------------------------------------- bevel

/**
 * Bevels edges (Ctrl+B). Each face corner at a bevelled vertex slides along its neighbouring edges,
 * the bevelled edges become strips (rounded with `segments` > 1) and holes left at vertices are capped.
 */
export function bevelEdges(m: Poly, edges: Set<number>, width: number, segments = 1, profile = 0.5): OpResult {
  const t = topo(m);
  const B = new Builder(m);
  const nv = nVerts(m);
  const bevelled = new Set<number>();
  for (const k of edges) { if (t.edgeIndex.has(k)) { bevelled.add(ekA(k)); bevelled.add(ekB(k)); } }
  if (!bevelled.size) return { mesh: m, sel: emptySel() };
  // longest slide allowed along an edge (so neighbouring offsets never cross)
  const maxSlide = (a: number, b: number) => len(sub(vget(m, a), vget(m, b))) * (edges.has(ek(a, b)) ? 0.5 : 0.49);
  const onEdge = new Map<string, number>(); // `${v},${x}` → new vertex on edge v-x near v
  const pointOnEdge = (v: number, x: number) => {
    const key = `${v},${x}`;
    let p = onEdge.get(key);
    if (p === undefined) {
      const dirv = sub(vget(m, x), vget(m, v));
      const L = len(dirv);
      const s = Math.min(width, maxSlide(v, x));
      p = B.addV(add(vget(m, v), mul(dirv, L > 0 ? s / L : 0)));
      onEdge.set(key, p);
    }
    return p;
  };
  // corner points per face: corner[f][i] = list of new vertices replacing vertex i
  const newFaces: number[][] = [];
  const cornerPt = new Map<string, number>(); // `${f},${v}` → point of face f at vertex v (bevelled corners)
  for (let f = 0; f < nFaces(m); f++) {
    const fv = faceOf(m, f);
    const n = fv.length;
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const v = fv[i]!;
      if (!bevelled.has(v)) { out.push(v); continue; }
      const prev = fv[(i + n - 1) % n]!;
      const next = fv[(i + 1) % n]!;
      const ePrev = edges.has(ek(prev, v));
      const eNext = edges.has(ek(v, next));
      if (ePrev && eNext) {
        // both edges bevelled: move inward along the corner bisector so it sits `width` from both edges
        const d1 = norm(sub(vget(m, prev), vget(m, v)));
        const d2 = norm(sub(vget(m, next), vget(m, v)));
        const half = Math.acos(Math.max(-1, Math.min(1, dot(d1, d2)))) / 2;
        const bis = norm(add(d1, d2));
        const dist = Math.min(width / Math.max(Math.sin(half), 0.05), Math.min(maxSlide(v, prev), maxSlide(v, next)) / Math.max(Math.cos(half), 0.05));
        const p = B.addV(add(vget(m, v), mul(bis, dist)));
        cornerPt.set(`${f},${v}`, p);
        out.push(p);
      } else if (eNext) {
        const p = pointOnEdge(v, prev);
        cornerPt.set(`${f},${v}`, p);
        out.push(p);
      } else if (ePrev) {
        const p = pointOnEdge(v, next);
        cornerPt.set(`${f},${v}`, p);
        out.push(p);
      } else {
        // neither edge bevelled: take the points other faces put on our edges (if any)
        const a = onEdge.get(`${v},${prev}`);
        const b = onEdge.get(`${v},${next}`);
        if (a === undefined && b === undefined) out.push(v);
        else {
          if (a !== undefined) out.push(a);
          if (b !== undefined) out.push(b);
          if (a === undefined || b === undefined) out.splice(out.length - 1, 0, ...(a === undefined ? [v] : []));
          if (a !== undefined && b === undefined) out.push(v);
        }
      }
    }
    newFaces.push(out);
  }
  // second pass: points on edges are created while walking faces; faces walked earlier may have missed them
  for (let f = 0; f < nFaces(m); f++) {
    const fv = faceOf(m, f);
    const n = fv.length;
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const v = fv[i]!;
      if (!bevelled.has(v)) { out.push(v); continue; }
      const cp = cornerPt.get(`${f},${v}`);
      if (cp !== undefined) { out.push(cp); continue; }
      const prev = fv[(i + n - 1) % n]!;
      const next = fv[(i + 1) % n]!;
      const a = onEdge.get(`${v},${prev}`);
      const b = onEdge.get(`${v},${next}`);
      if (a === undefined && b === undefined) out.push(v);
      else if (a !== undefined && b !== undefined) out.push(a, b);
      else if (a !== undefined) out.push(a, v);
      else out.push(v, b!);
    }
    newFaces[f] = out;
  }
  B.f = newFaces;
  B.m = matsOf(m);
  // strips along bevelled edges
  const arc = new Map<string, number[]>();
  const arcPts = (p: number, q: number, ctrl: number): number[] => {
    // points from p to q (inclusive) bending towards the original vertex
    const key = p < q ? `${p},${q},${ctrl}` : `${q},${p},${ctrl}`;
    let pts = arc.get(key);
    if (!pts) {
      pts = [p < q ? p : q];
      const P = B.get(p < q ? p : q), Q = B.get(p < q ? q : p), C = vget(m, ctrl);
      for (let k = 1; k < segments; k++) {
        const s = k / segments;
        // quadratic Bezier, profile 0.5 = circular-ish; lower is flatter
        const w = profile * 2;
        const mid = lerp(lerp(P, Q, 0.5), C, w);
        const a = lerp(P, mid, s), b = lerp(mid, Q, s);
        pts.push(B.addV(lerp(a, b, s)));
      }
      pts.push(p < q ? q : p);
      arc.set(key, pts);
    }
    return p < q ? pts : [...pts].reverse();
  };
  const stripFaces: number[] = [];
  for (const k of edges) {
    const e = t.edgeIndex.get(k);
    if (e === undefined) continue;
    const fs = [...edgeFaces(t, e)];
    if (fs.length !== 2) continue;
    // f1 uses a→b
    let [f1, f2] = fs as [number, number];
    let a = ekA(k), b = ekB(k);
    const fv1 = faceOf(m, f1);
    if (fv1[(fv1.indexOf(a) + 1) % fv1.length] !== b) [f1, f2] = [f2, f1];
    const A1 = cornerPt.get(`${f1},${a}`), B1 = cornerPt.get(`${f1},${b}`);
    const A2 = cornerPt.get(`${f2},${a}`), B2 = cornerPt.get(`${f2},${b}`);
    if (A1 === undefined || B1 === undefined || A2 === undefined || B2 === undefined) continue;
    const aArc = arcPts(A1, A2, a);
    const bArc = arcPts(B1, B2, b);
    for (let s = 0; s < segments; s++) {
      B.f.push([bArc[s]!, aArc[s]!, aArc[s + 1]!, bArc[s + 1]!]);
      B.m.push(B.m[f1] ?? 0);
      stripFaces.push(B.f.length - 1);
    }
    void a; void b;
  }
  // cap holes: half-edges without a twin that did not exist as borders before
  const oldBorder = new Set<string>();
  for (let f = 0; f < nFaces(m); f++) {
    const fv = faceOf(m, f);
    for (let i = 0; i < fv.length; i++) {
      const x = fv[i]!, y = fv[(i + 1) % fv.length]!;
      const e = t.edgeIndex.get(ek(x, y))!;
      if (edgeFaces(t, e).length === 1) oldBorder.add(`${x},${y}`);
    }
  }
  const half = new Map<string, number>();
  for (const f of B.f) for (let i = 0; i < f.length; i++) {
    const k = `${f[i]},${f[(i + 1) % f.length]}`;
    half.set(k, (half.get(k) ?? 0) + 1);
  }
  const next = new Map<number, number>();
  for (const f of B.f) for (let i = 0; i < f.length; i++) {
    const x = f[i]!, y = f[(i + 1) % f.length]!;
    if (x === y) continue;
    if (!half.has(`${y},${x}`) && !oldBorder.has(`${x},${y}`)) next.set(y, x); // cap runs y→x
  }
  const used = new Set<number>();
  const capFaces: number[] = [];
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop: number[] = [];
    let c = start;
    for (let g = 0; g < 10000 && !used.has(c); g++) {
      used.add(c);
      loop.push(c);
      const n = next.get(c);
      if (n === undefined) break;
      c = n;
    }
    if (loop.length >= 3 && c === start) {
      B.f.push(loop);
      B.m.push(0);
      capFaces.push(B.f.length - 1);
    }
  }
  void nv;
  const r = compact(B.v, B.f, B.m);
  const sel = new Set<number>();
  // select the new strip and cap faces (indices survive compact unless faces were dropped)
  const keyOf = (f: number[]) => f.map((x) => r.vmap[x]).join(',');
  const outFaces = new Map<string, number>();
  for (let f = 0; f < nFaces(r.mesh); f++) outFaces.set(Array.from(faceOf(r.mesh, f)).join(','), f);
  for (const f of [...stripFaces, ...capFaces]) {
    const g = outFaces.get(keyOf(B.f[f]!.filter((x, i, arr) => arr[i - 1] !== x)));
    if (g !== undefined) sel.add(g);
  }
  return { mesh: r.mesh, sel: fullSel(r.mesh, { ...emptySel(), f: sel }, 'face'), mode: 'face' };
}

/** Bevels corners (Ctrl+Shift+B): each selected vertex is cut off by a small face. */
export function bevelVerts(m: Poly, verts: Set<number>, width: number): OpResult {
  const t = topo(m);
  const B = new Builder(m);
  const pt = new Map<string, number>();
  const P = (v: number, x: number) => {
    const k = `${v},${x}`;
    let p = pt.get(k);
    if (p === undefined) {
      const d = sub(vget(m, x), vget(m, v));
      const L = len(d);
      p = B.addV(add(vget(m, v), mul(d, Math.min(width, L * 0.49) / (L || 1))));
      pt.set(k, p);
    }
    return p;
  };
  for (let f = 0; f < nFaces(m); f++) {
    const fv = faceOf(m, f);
    const out: number[] = [];
    for (let i = 0; i < fv.length; i++) {
      const v = fv[i]!;
      if (!verts.has(v)) { out.push(v); continue; }
      out.push(P(v, fv[(i + fv.length - 1) % fv.length]!), P(v, fv[(i + 1) % fv.length]!));
    }
    B.f[f] = out;
  }
  // cap each vertex: walk faces around it
  for (const v of verts) {
    const half = new Map<number, number>();
    for (const f of vertFaces(t, v)) {
      const fv = faceOf(m, f);
      const i = fv.indexOf(v);
      const a = P(v, fv[(i + fv.length - 1) % fv.length]!);
      const b = P(v, fv[(i + 1) % fv.length]!);
      half.set(b, a); // cap runs b→a (opposite of the face's a→b)
    }
    const start = half.keys().next().value as number | undefined;
    if (start === undefined) continue;
    const loop: number[] = [];
    let c = start;
    for (let g = 0; g < 1000; g++) {
      loop.push(c);
      const n = half.get(c);
      if (n === undefined || n === start) break;
      c = n;
    }
    if (loop.length >= 3) { B.f.push(loop); B.m.push(0); }
  }
  const r = compact(B.v, B.f, B.m);
  return { mesh: r.mesh, sel: emptySel(), mode: 'vert' };
}

// ---------------------------------------------------------------- loop cut / subdivide

/** Loop cut (Ctrl+R) through the edge ring at `edge`, with `cuts` evenly spaced loops; `slide` in −1…1. */
export function loopCut(m: Poly, edge: number, cuts = 1, slide = 0): OpResult {
  const ring = edgeRing(m, edge);
  if (!ring.faces.length) return { mesh: m, sel: emptySel() };
  const B = new Builder(m);
  // split points on every ring edge, ordered from side A to side B
  const split = new Map<number, { a: number; pts: number[] }>();
  const tAt = (i: number) => {
    let s = (i + 1) / (cuts + 1);
    if (slide) s = slide > 0 ? s + (1 - s) * slide * (cuts === 1 ? 1 : 0.5) : s + s * slide * (cuts === 1 ? 1 : 0.5);
    return Math.max(0.001, Math.min(0.999, s));
  };
  for (const [a, b] of ring.edges) {
    const k = ek(a, b);
    if (split.has(k)) continue;
    const pts: number[] = [];
    for (let i = 0; i < cuts; i++) pts.push(B.addV(lerp(vget(m, a), vget(m, b), tAt(i))));
    split.set(k, { a, pts });
  }
  const along = (a: number, b: number) => {
    const s = split.get(ek(a, b));
    if (!s) return null;
    return s.a === a ? s.pts : [...s.pts].reverse();
  };
  const ringFaces = new Set(ring.faces);
  const newLoopEdges = new Set<number>();
  // split the quads of the ring
  for (const f of ring.faces) {
    const fv = faceOf(m, f);
    // find the two ring edges in this quad: (q0,q1) and (q3,q2)
    let done = false;
    for (let r = 0; r < 4 && !done; r++) {
      const q0 = fv[r]!, q1 = fv[(r + 1) % 4]!, q2 = fv[(r + 2) % 4]!, q3 = fv[(r + 3) % 4]!;
      const e1 = along(q0, q1);
      const e2 = along(q3, q2);
      if (!e1 || !e2) continue;
      const E = [q0, ...e1, q1];
      const O = [q3, ...e2, q2];
      const mat = B.m[f] ?? 0;
      const quads: number[][] = [];
      for (let i = 0; i <= cuts; i++) quads.push([E[i]!, E[i + 1]!, O[i + 1]!, O[i]!]);
      B.f[f] = quads[0]!;
      for (let i = 1; i < quads.length; i++) { B.f.push(quads[i]!); B.m.push(mat); }
      for (let i = 1; i <= cuts; i++) newLoopEdges.add(ek(E[i]!, O[i]!));
      done = true;
    }
  }
  // neighbouring faces outside the ring that use a split edge get the new vertices inserted
  for (let f = 0; f < nFaces(m); f++) {
    if (ringFaces.has(f)) continue;
    const fv = B.f[f]!;
    const out: number[] = [];
    let changed = false;
    for (let i = 0; i < fv.length; i++) {
      const a = fv[i]!, b = fv[(i + 1) % fv.length]!;
      out.push(a);
      const pts = along(a, b);
      if (pts) { out.push(...pts); changed = true; }
    }
    if (changed) B.f[f] = out;
  }
  const mesh = B.done();
  return { mesh, sel: fullSel(mesh, { ...emptySel(), e: newLoopEdges }, 'edge'), mode: 'edge' };
}

/** Subdivide (cuts = 1): edge midpoints and face centres; neighbours get the midpoints inserted. */
export function subdivide(m: Poly, faces: Set<number>, smooth = 0): OpResult {
  const B = new Builder(m);
  const mid = new Map<number, number>();
  const midOf = (a: number, b: number) => {
    const k = ek(a, b);
    let x = mid.get(k);
    if (x === undefined) { x = B.addV(lerp(vget(m, a), vget(m, b), 0.5)); mid.set(k, x); }
    return x;
  };
  const newSel = new Set<number>();
  const vn = smooth ? (() => { const n: V3[] = []; for (let i = 0; i < nVerts(m); i++) n.push([0, 0, 0]); for (let f = 0; f < nFaces(m); f++) { const fn = faceNormal(m, f); for (const v of faceOf(m, f)) n[v] = add(n[v]!, fn); } return n.map(norm); })() : null;
  for (const f of faces) {
    const fv = Array.from(faceOf(m, f));
    const mat = B.m[f] ?? 0;
    const mids = fv.map((a, i) => midOf(a, fv[(i + 1) % fv.length]!));
    const parts: number[][] = [];
    if (fv.length === 3) {
      parts.push([fv[0]!, mids[0]!, mids[2]!], [fv[1]!, mids[1]!, mids[0]!], [fv[2]!, mids[2]!, mids[1]!], [mids[0]!, mids[1]!, mids[2]!]);
    } else {
      const c = B.addV(faceCenter(m, f));
      for (let i = 0; i < fv.length; i++) parts.push([fv[i]!, mids[i]!, c, mids[(i + fv.length - 1) % fv.length]!]);
    }
    B.f[f] = parts[0]!;
    newSel.add(f);
    for (let i = 1; i < parts.length; i++) { B.f.push(parts[i]!); B.m.push(mat); newSel.add(B.f.length - 1); }
  }
  // insert midpoints into untouched neighbours
  for (let f = 0; f < nFaces(m); f++) {
    if (faces.has(f)) continue;
    const fv = B.f[f]!;
    const out: number[] = [];
    let changed = false;
    for (let i = 0; i < fv.length; i++) {
      const a = fv[i]!, b = fv[(i + 1) % fv.length]!;
      out.push(a);
      const x = mid.get(ek(a, b));
      if (x !== undefined) { out.push(x); changed = true; }
    }
    if (changed) B.f[f] = out;
  }
  // optional smoothing: push midpoints outwards along the averaged normal of their edge
  if (vn && smooth) {
    for (const [k, x] of mid) {
      const a = ekA(k), b = ekB(k);
      const n = norm(add(vn[a]!, vn[b]!));
      const L = len(sub(vget(m, a), vget(m, b)));
      const bend = Math.max(0, 1 - dot(vn[a]!, vn[b]!)) * L * 0.25 * smooth;
      B.set(x, add(B.get(x), mul(n, bend)));
    }
  }
  const mesh = B.done();
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: newSel }, 'face'), mode: 'face' };
}

/** Poke faces: a centre vertex fanned to every edge. */
export function pokeFaces(m: Poly, faces: Set<number>): OpResult {
  const B = new Builder(m);
  const sel = new Set<number>();
  for (const f of faces) {
    const fv = Array.from(faceOf(m, f));
    const c = B.addV(faceCenter(m, f));
    const mat = B.m[f] ?? 0;
    B.f[f] = [fv[0]!, fv[1]!, c];
    sel.add(f);
    for (let i = 1; i < fv.length; i++) { B.f.push([fv[i]!, fv[(i + 1) % fv.length]!, c]); B.m.push(mat); sel.add(B.f.length - 1); }
  }
  const mesh = B.done();
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: sel }, 'face'), mode: 'face' };
}

// ---------------------------------------------------------------- delete / dissolve

export type DeleteKind = 'verts' | 'edges' | 'faces' | 'only_faces';

export function deleteGeom(m: Poly, s: Sel, kind: DeleteKind): OpResult {
  const faces = facesOf(m);
  const mats = matsOf(m);
  const keep: number[][] = [];
  const keepM: number[] = [];
  faces.forEach((f, i) => {
    let drop = false;
    if (kind === 'verts') drop = f.some((v) => s.v.has(v));
    else if (kind === 'edges') drop = f.some((v, j) => s.e.has(ek(v, f[(j + 1) % f.length]!)));
    else drop = s.f.has(i);
    if (!drop) { keep.push(f); keepM.push(mats[i]!); }
  });
  const r = compact(m.v, keep, keepM);
  return { mesh: r.mesh, sel: emptySel() };
}

/** Outer border of a set of faces as a single polygon (null when it is not one simple loop). */
function regionPolygon(m: Poly, faces: Set<number>, drop?: Set<number>): number[] | null {
  const border = regionBorder(m, faces);
  const next = new Map<number, number>();
  for (const [a, b] of border) {
    if (next.has(a)) return null;
    next.set(a, b);
  }
  if (!border.length) return null;
  const loop: number[] = [];
  const start = border[0]![0];
  let c = start;
  for (let g = 0; g <= border.length; g++) {
    loop.push(c);
    c = next.get(c)!;
    if (c === start) break;
    if (c === undefined) return null;
  }
  if (loop.length !== border.length) return null;
  return drop ? loop.filter((v) => !drop.has(v)) : loop;
}

/** Merges connected groups of faces into single faces (X → Dissolve). */
function dissolveGroups(m: Poly, groups: Set<number>[], drop?: Set<number>): Poly {
  const faces = facesOf(m);
  const mats = matsOf(m);
  const removed = new Set<number>();
  const added: number[][] = [];
  const addedM: number[] = [];
  for (const g of groups) {
    if (g.size < 2 && !drop) continue;
    const poly = regionPolygon(m, g, drop);
    if (!poly || poly.length < 3) continue;
    for (const f of g) removed.add(f);
    added.push(poly);
    addedM.push(mats[[...g][0]!] ?? 0);
  }
  const keep = faces.filter((_, i) => !removed.has(i));
  const keepM = mats.filter((_, i) => !removed.has(i));
  return compact(m.v, [...keep, ...added], [...keepM, ...addedM]).mesh;
}

/** Connected components of a face set (through shared edges). */
function faceGroups(m: Poly, faces: Set<number>, through?: Set<number>): Set<number>[] {
  const t = topo(m);
  const seen = new Set<number>();
  const out: Set<number>[] = [];
  for (const f0 of faces) {
    if (seen.has(f0)) continue;
    const g = new Set<number>([f0]);
    seen.add(f0);
    const stack = [f0];
    while (stack.length) {
      const f = stack.pop()!;
      const fv = faceOf(m, f);
      for (let i = 0; i < fv.length; i++) {
        const k = ek(fv[i]!, fv[(i + 1) % fv.length]!);
        if (through && !through.has(k)) continue;
        for (const h of edgeFaces(t, t.edgeIndex.get(k)!)) if (faces.has(h) && !seen.has(h)) { seen.add(h); g.add(h); stack.push(h); }
      }
    }
    out.push(g);
  }
  return out;
}

export function dissolveFaces(m: Poly, faces: Set<number>): OpResult {
  const mesh = dissolveGroups(m, faceGroups(m, faces));
  return { mesh, sel: emptySel() };
}

export function dissolveEdges(m: Poly, edges: Set<number>): OpResult {
  const t = topo(m);
  const faces = new Set<number>();
  for (const k of edges) { const e = t.edgeIndex.get(k); if (e !== undefined) for (const f of edgeFaces(t, e)) faces.add(f); }
  const mesh = dissolveGroups(m, faceGroups(m, faces, edges));
  return { mesh, sel: emptySel() };
}

export function dissolveVerts(m: Poly, verts: Set<number>): OpResult {
  const t = topo(m);
  let mesh = m;
  // 2-valent vertices: just drop them from their faces
  const faces = facesOf(m).map((f) => f.filter((v) => !(verts.has(v) && t.veo[v + 1]! - t.veo[v]! === 2)));
  mesh = compact(m.v, faces, matsOf(m)).mesh;
  const remaining = new Set<number>();
  const r = compact(m.v, faces, matsOf(m));
  for (const v of verts) if (r.vmap[v]! >= 0) remaining.add(r.vmap[v]!);
  const t2 = topo(mesh);
  const groups: Set<number>[] = [];
  for (const v of remaining) groups.push(new Set(vertFaces(t2, v)));
  mesh = dissolveGroups(mesh, groups, remaining);
  return { mesh, sel: emptySel() };
}

// ---------------------------------------------------------------- merge

export type MergeAt = 'center' | 'cursor' | 'collapse' | 'first' | 'last';

export function mergeVerts(m: Poly, verts: number[], at: MergeAt, cursor: V3 = [0, 0, 0]): OpResult {
  if (verts.length < 2) return { mesh: m, sel: emptySel() };
  const v = Array.from(m.v);
  const target = new Map<number, number>();
  const groups: number[][] = [];
  if (at === 'collapse') {
    // each connected group to its own centre
    const t = topo(m);
    const set = new Set(verts);
    const seen = new Set<number>();
    for (const s of verts) {
      if (seen.has(s)) continue;
      const g = [s];
      seen.add(s);
      for (let i = 0; i < g.length; i++) {
        for (let k = t.veo[g[i]!]!; k < t.veo[g[i]! + 1]!; k++) {
          const e = t.ve[k]!;
          const o = t.edges[e * 2] === g[i] ? t.edges[e * 2 + 1]! : t.edges[e * 2]!;
          if (set.has(o) && !seen.has(o)) { seen.add(o); g.push(o); }
        }
      }
      groups.push(g);
    }
  } else groups.push(verts);
  for (const g of groups) {
    let p: V3;
    if (at === 'cursor') p = cursor;
    else if (at === 'first') p = vget(m, g[0]!);
    else if (at === 'last') p = vget(m, g[g.length - 1]!);
    else { p = [0, 0, 0]; for (const x of g) p = add(p, vget(m, x)); p = mul(p, 1 / g.length); }
    const keep = g[0]!;
    v[keep * 3] = p[0]; v[keep * 3 + 1] = p[1]; v[keep * 3 + 2] = p[2];
    for (const x of g) target.set(x, keep);
  }
  const faces = facesOf(m).map((f) => f.map((x) => target.get(x) ?? x));
  const r = compact(v, faces, matsOf(m));
  const sel = new Set<number>();
  for (const g of groups) { const k = r.vmap[g[0]!]!; if (k >= 0) sel.add(k); }
  return { mesh: r.mesh, sel: fullSel(r.mesh, { ...emptySel(), v: sel }, 'vert'), mode: 'vert' };
}

export function mergeByDistance(m: Poly, verts: Set<number> | null, dist: number): OpResult & { removed: number } {
  const r = weldVerts(m, dist, verts ?? undefined);
  const sel = new Set<number>();
  if (verts) for (const v of verts) { const k = r.vmap[v]!; if (k >= 0) sel.add(k); }
  return { mesh: r.mesh, sel: fullSel(r.mesh, { ...emptySel(), v: sel }, 'vert'), removed: nVerts(m) - nVerts(r.mesh) };
}

// ---------------------------------------------------------------- fill / bridge

/** Fills selected open borders (F): every closed loop of border edges among the selection becomes a face. */
export function fill(m: Poly, verts: Set<number>): OpResult {
  const t = topo(m);
  const next = new Map<number, number>();
  for (let f = 0; f < nFaces(m); f++) {
    const fv = faceOf(m, f);
    for (let i = 0; i < fv.length; i++) {
      const a = fv[i]!, b = fv[(i + 1) % fv.length]!;
      if (!verts.has(a) || !verts.has(b)) continue;
      const e = t.edgeIndex.get(ek(a, b))!;
      if (edgeFaces(t, e).length === 1) next.set(b, a); // the new face runs b→a
    }
  }
  const B = new Builder(m);
  const used = new Set<number>();
  const sel = new Set<number>();
  for (const s of next.keys()) {
    if (used.has(s)) continue;
    const loop: number[] = [];
    let c: number | undefined = s;
    while (c !== undefined && !used.has(c)) { used.add(c); loop.push(c); c = next.get(c); }
    if (c === s && loop.length >= 3) { B.f.push(loop); B.m.push(0); sel.add(B.f.length - 1); }
  }
  if (!sel.size && verts.size >= 3) {
    // no open border: make a face through the selected vertices in the order around their centre
    const vs = [...verts];
    let c: V3 = [0, 0, 0];
    for (const v of vs) c = add(c, vget(m, v));
    c = mul(c, 1 / vs.length);
    // plane normal from the covariance (cross of two spread vectors)
    let n: V3 = [0, 0, 0];
    for (let i = 0; i < vs.length; i++) n = add(n, cross(sub(vget(m, vs[i]!), c), sub(vget(m, vs[(i + 1) % vs.length]!), c)));
    n = norm(n);
    const u = norm(sub(vget(m, vs[0]!), c));
    const w = cross(n, u);
    vs.sort((a, b) => Math.atan2(dot(sub(vget(m, a), c), w), dot(sub(vget(m, a), c), u)) - Math.atan2(dot(sub(vget(m, b), c), w), dot(sub(vget(m, b), c), u)));
    B.f.push(vs);
    B.m.push(0);
    sel.add(B.f.length - 1);
  }
  const mesh = B.done();
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: sel }, 'face'), mode: 'face' };
}

/** Bridges two selected open border loops with a band of quads. */
export function bridgeLoops(m: Poly, verts: Set<number>): OpResult {
  const t = topo(m);
  // border half-edges among the selection
  const next = new Map<number, number>();
  for (let f = 0; f < nFaces(m); f++) {
    const fv = faceOf(m, f);
    for (let i = 0; i < fv.length; i++) {
      const a = fv[i]!, b = fv[(i + 1) % fv.length]!;
      if (!verts.has(a) || !verts.has(b)) continue;
      if (edgeFaces(t, t.edgeIndex.get(ek(a, b))!).length === 1) next.set(a, b);
    }
  }
  const loops: number[][] = [];
  const used = new Set<number>();
  for (const s of next.keys()) {
    if (used.has(s)) continue;
    const loop: number[] = [];
    let c: number | undefined = s;
    while (c !== undefined && !used.has(c)) { used.add(c); loop.push(c); c = next.get(c); }
    if (c === s) loops.push(loop);
  }
  if (loops.length !== 2) throw new Error('Select exactly two open edge loops to bridge.');
  let [A, Bl] = loops as [number[], number[]];
  if (A.length !== Bl.length) throw new Error(`The two loops need the same number of vertices (${A.length} and ${Bl.length}).`);
  // the loops face each other: B runs the opposite way along its border
  const n = A.length;
  const Brev = [...Bl].reverse();
  let best = 0;
  let bestD = Infinity;
  for (let o = 0; o < n; o++) {
    let d = 0;
    for (let i = 0; i < n; i++) d += len(sub(vget(m, A[i]!), vget(m, Brev[(i + o) % n]!)));
    if (d < bestD) { bestD = d; best = o; }
  }
  const B = new Builder(m);
  const sel = new Set<number>();
  for (let i = 0; i < n; i++) {
    const a = A[i]!, a2 = A[(i + 1) % n]!;
    const b = Brev[(i + best) % n]!, b2 = Brev[(i + 1 + best) % n]!;
    B.f.push([a2, a, b, b2]);
    B.m.push(0);
    sel.add(B.f.length - 1);
  }
  void Bl;
  const mesh = B.done();
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: sel }, 'face'), mode: 'face' };
}

// ---------------------------------------------------------------- normals / triangles

export function flipFaces(m: Poly, faces: Set<number>): OpResult {
  const fs = facesOf(m).map((f, i) => (faces.has(i) ? [f[0]!, ...f.slice(1).reverse()] : f));
  const mesh = makePoly(m.v, fs, matsOf(m));
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: new Set(faces) }, 'face') };
}

/** Makes face winding consistent and pointing outwards (Shift+N); `inside` points them inwards. */
export function recalcNormals(m: Poly, faces: Set<number>, inside = false): OpResult {
  const t = topo(m);
  const fs = facesOf(m);
  const done = new Uint8Array(fs.length);
  const dir = (f: number[], a: number, b: number) => {
    const i = f.indexOf(a);
    return f[(i + 1) % f.length] === b;
  };
  for (const seed of faces) {
    if (done[seed]) continue;
    const comp: number[] = [seed];
    done[seed] = 1;
    for (let q = 0; q < comp.length; q++) {
      const f = comp[q]!;
      const fv = fs[f]!;
      for (let i = 0; i < fv.length; i++) {
        const a = fv[i]!, b = fv[(i + 1) % fv.length]!;
        for (const g of edgeFaces(t, t.edgeIndex.get(ek(a, b))!)) {
          if (g === f || done[g] || !faces.has(g)) continue;
          // neighbour must use b→a
          if (dir(fs[g]!, a, b)) fs[g] = [fs[g]![0]!, ...fs[g]!.slice(1).reverse()];
          done[g] = 1;
          comp.push(g);
        }
      }
    }
    // outward: signed volume of the component about its centre
    let c: V3 = [0, 0, 0];
    let cnt = 0;
    for (const f of comp) for (const v of fs[f]!) { c = add(c, vget(m, v)); cnt++; }
    c = mul(c, 1 / Math.max(cnt, 1));
    let vol = 0;
    for (const f of comp) {
      const fv = fs[f]!;
      for (let i = 1; i < fv.length - 1; i++) {
        const a = sub(vget(m, fv[0]!), c), b = sub(vget(m, fv[i]!), c), d = sub(vget(m, fv[i + 1]!), c);
        vol += dot(a, cross(b, d));
      }
    }
    if ((vol < 0) !== inside) for (const f of comp) fs[f] = [fs[f]![0]!, ...fs[f]!.slice(1).reverse()];
  }
  const mesh = makePoly(m.v, fs, matsOf(m));
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: new Set(faces) }, 'face') };
}

export function triangulateFaces(m: Poly, faces: Set<number>): OpResult {
  const fs: number[][] = [];
  const ms: number[] = [];
  const mats = matsOf(m);
  const sel = new Set<number>();
  for (let f = 0; f < nFaces(m); f++) {
    if (!faces.has(f) || faceOf(m, f).length === 3) {
      if (faces.has(f)) sel.add(fs.length);
      fs.push(Array.from(faceOf(m, f)));
      ms.push(mats[f]!);
      continue;
    }
    const tris: number[] = [];
    triangulateFace(m, f, tris);
    for (let i = 0; i < tris.length; i += 3) { sel.add(fs.length); fs.push([tris[i]!, tris[i + 1]!, tris[i + 2]!]); ms.push(mats[f]!); }
  }
  const mesh = makePoly(m.v, fs, ms);
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: sel }, 'face') };
}

/** Joins pairs of triangles into quads where they are flat enough (Alt+J). */
export function trisToQuads(m: Poly, faces: Set<number>, maxAngleDeg = 40): OpResult {
  const t = topo(m);
  const lim = Math.cos((maxAngleDeg * Math.PI) / 180);
  const cands: Array<[number, number, number, number]> = []; // score, f, g, edge
  for (let e = 0; e < t.edges.length / 2; e++) {
    const fs = edgeFaces(t, e);
    if (fs.length !== 2) continue;
    const [f, g] = [fs[0]!, fs[1]!];
    if (!faces.has(f) || !faces.has(g) || faceOf(m, f).length !== 3 || faceOf(m, g).length !== 3) continue;
    const d = dot(faceNormal(m, f), faceNormal(m, g));
    if (d < lim) continue;
    // prefer joining across the longest edge (gives squarer quads)
    const L = len(sub(vget(m, t.edges[e * 2]!), vget(m, t.edges[e * 2 + 1]!)));
    cands.push([d + L * 1e-3, f, g, e]);
  }
  cands.sort((a, b) => b[0] - a[0]);
  const used = new Set<number>();
  const fs = facesOf(m);
  const removed = new Set<number>();
  const added: number[][] = [];
  const addedM: number[] = [];
  const mats = matsOf(m);
  for (const [, f, g, e] of cands) {
    if (used.has(f) || used.has(g)) continue;
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    const F = fs[f]!, G = fs[g]!;
    const fo = F.find((x) => x !== a && x !== b)!;
    const go = G.find((x) => x !== a && x !== b)!;
    // quad in F's winding: start at F's opposite vertex
    const i = F.indexOf(fo);
    const quad = [fo, F[(i + 1) % 3]!, go, F[(i + 2) % 3]!];
    // reject non-convex quads
    const n = faceNormal(m, f);
    let convex = true;
    for (let k = 0; k < 4; k++) {
      const p0 = vget(m, quad[k]!), p1 = vget(m, quad[(k + 1) % 4]!), p2 = vget(m, quad[(k + 2) % 4]!);
      if (dot(cross(sub(p1, p0), sub(p2, p1)), n) <= 0) convex = false;
    }
    if (!convex) continue;
    used.add(f); used.add(g);
    removed.add(f); removed.add(g);
    added.push(quad);
    addedM.push(mats[f]!);
  }
  const keep = fs.filter((_, i) => !removed.has(i));
  const keepM = mats.filter((_, i) => !removed.has(i));
  const mesh = makePoly(m.v, [...keep, ...added], [...keepM, ...addedM]);
  return { mesh, sel: emptySel() };
}

// ---------------------------------------------------------------- duplicate / separate / smooth

/** Copies the selected faces with their own vertices (Shift+D); the copy is selected and ready to move. */
export function duplicateFaces(m: Poly, faces: Set<number>): OpResult {
  const B = new Builder(m);
  const map = new Map<number, number>();
  const sel = new Set<number>();
  for (const f of faces) {
    B.f.push(Array.from(faceOf(m, f)).map((v) => {
      let x = map.get(v);
      if (x === undefined) { x = B.addV(vget(m, v)); map.set(v, x); }
      return x;
    }));
    B.m.push(B.m[f] ?? 0);
    sel.add(B.f.length - 1);
  }
  const mesh = B.done();
  return { mesh, sel: fullSel(mesh, { ...emptySel(), f: sel }, 'face'), moving: [...map.values()] };
}

/** Splits the selected faces off: returns [what stays, what leaves]. */
export function splitOff(m: Poly, faces: Set<number>): [Poly, Poly] {
  const fs = facesOf(m);
  const ms = matsOf(m);
  const stay = compact(m.v, fs.filter((_, i) => !faces.has(i)), ms.filter((_, i) => !faces.has(i))).mesh;
  const leave = compact(m.v, fs.filter((_, i) => faces.has(i)), ms.filter((_, i) => faces.has(i))).mesh;
  return [stay, leave];
}

/** Joins meshes (already in the same space). */
export function joinMeshes(meshes: Poly[]): Poly {
  const v: number[] = [];
  const f: number[][] = [];
  const mm: number[] = [];
  for (const m of meshes) {
    const off = v.length / 3;
    v.push(...m.v);
    const ms = matsOf(m);
    facesOf(m).forEach((x, i) => { f.push(x.map((k) => k + off)); mm.push(ms[i]!); });
  }
  return makePoly(v, f, mm);
}

/** Laplacian smoothing of the selected vertices (Smooth Vertices). */
export function smoothVerts(m: Poly, verts: Set<number>, factor = 0.5, repeat = 1): OpResult {
  const t = topo(m);
  let v = m.v.slice();
  for (let r = 0; r < repeat; r++) {
    const nv = v.slice();
    for (const x of verts) {
      const es = t.ve.subarray(t.veo[x]!, t.veo[x + 1]!);
      if (!es.length) continue;
      let c: V3 = [0, 0, 0];
      for (const e of es) {
        const o = t.edges[e * 2] === x ? t.edges[e * 2 + 1]! : t.edges[e * 2]!;
        c = add(c, [v[o * 3]!, v[o * 3 + 1]!, v[o * 3 + 2]!]);
      }
      c = mul(c, 1 / es.length);
      for (let k = 0; k < 3; k++) nv[x * 3 + k] = v[x * 3 + k]! + (c[k]! - v[x * 3 + k]!) * factor;
    }
    v = nv;
  }
  const mesh: Poly = { ...m, v };
  return { mesh, sel: fullSel(mesh, { ...emptySel(), v: new Set(verts) }, 'vert') };
}

/** Spin (lathe): repeats the selected open profile around an axis through `center`. */
export function spin(m: Poly, verts: Set<number>, angleDeg: number, steps: number, center: V3, axis: V3): OpResult {
  const t = topo(m);
  // profile edges: selected edges that are borders or loose in the selection
  const prof: Array<[number, number]> = [];
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    if (verts.has(a) && verts.has(b)) prof.push([a, b]);
  }
  if (!prof.length) throw new Error('Select an edge profile (a row of connected vertices) to spin.');
  const B = new Builder(m);
  const ax = norm(axis);
  const rot = (p: V3, ang: number): V3 => {
    const q = sub(p, center);
    const c = Math.cos(ang), s = Math.sin(ang);
    const r = add(add(mul(q, c), mul(cross(ax, q), s)), mul(ax, dot(ax, q) * (1 - c)));
    return add(r, center);
  };
  const full = Math.abs(Math.abs(angleDeg) - 360) < 1e-6;
  const rings: Map<number, number>[] = [new Map([...verts].map((v) => [v, v]))];
  const n = Math.max(1, steps);
  for (let s = 1; s <= n; s++) {
    if (full && s === n) { rings.push(rings[0]!); break; }
    const ang = (angleDeg * Math.PI * s) / (180 * n);
    rings.push(new Map([...verts].map((v) => [v, B.addV(rot(vget(m, v), ang))])));
  }
  for (let s = 0; s < n; s++) {
    const r0 = rings[s]!, r1 = rings[s + 1]!;
    for (const [a, b] of prof) {
      // inner edges of a selected face sweep inside the solid: only sweep border edges of the selection
      const e = t.edgeIndex.get(ek(a, b))!;
      const inSel = [...edgeFaces(t, e)].filter((f) => [...faceOf(m, f)].every((x) => verts.has(x))).length;
      if (inSel >= 2) continue;
      B.f.push([r0.get(a)!, r0.get(b)!, r1.get(b)!, r1.get(a)!]);
      B.m.push(0);
    }
  }
  if (full) {
    // a swept face becomes the solid itself: drop the profile faces
    const fs = B.f.map((f, i) => (i < nFaces(m) && f.every((x) => verts.has(x)) ? null : f));
    B.f = fs.filter((f): f is number[] => !!f);
    B.m = B.m.filter((_, i) => !!fs[i]);
  }
  let mesh = weldVerts(B.done(), 1e-5).mesh;
  mesh = recalcNormals(mesh, new Set(Array.from({ length: nFaces(mesh) }, (_, i) => i))).mesh;
  return { mesh, sel: emptySel(), mode: 'vert' };
}

export const normalsOf = (m: Poly, faces: Set<number>) => avgNormal(m, faces);
