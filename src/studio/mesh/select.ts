// Edit-mode selection: vertices, edges (by vertex-pair key) and faces, like Blender's three select modes.
import { ek, ekA, ekB, edgeFaces, faceOf, nFaces, nVerts, otherVert, topo, vertEdges, vertFaces, faceNormal, dot, type Poly } from './poly';

export type SelectMode = 'vert' | 'edge' | 'face';

export interface Sel {
  v: Set<number>;
  e: Set<number>;
  f: Set<number>;
}

export const emptySel = (): Sel => ({ v: new Set(), e: new Set(), f: new Set() });
export const selCount = (s: Sel, mode: SelectMode) => (mode === 'vert' ? s.v.size : mode === 'edge' ? s.e.size : s.f.size);

/** Faces covered by the selection in the given mode. */
export function selFaces(m: Poly, s: Sel, mode: SelectMode): Set<number> {
  if (mode === 'face') return new Set([...s.f].filter((f) => f < nFaces(m)));
  const out = new Set<number>();
  for (let f = 0; f < nFaces(m); f++) {
    const fv = faceOf(m, f);
    let all = true;
    for (let i = 0; i < fv.length && all; i++) {
      if (mode === 'vert') all = s.v.has(fv[i]!);
      else all = s.e.has(ek(fv[i]!, fv[(i + 1) % fv.length]!));
    }
    if (all) out.add(f);
  }
  return out;
}

/** Edges covered by the selection. */
export function selEdges(m: Poly, s: Sel, mode: SelectMode): Set<number> {
  if (mode === 'edge') return new Set(s.e);
  const out = new Set<number>();
  if (mode === 'face') {
    for (const f of s.f) {
      if (f >= nFaces(m)) continue;
      const fv = faceOf(m, f);
      for (let i = 0; i < fv.length; i++) out.add(ek(fv[i]!, fv[(i + 1) % fv.length]!));
    }
    return out;
  }
  const t = topo(m);
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    if (s.v.has(a) && s.v.has(b)) out.add(ek(a, b));
  }
  return out;
}

/** Vertices covered by the selection. */
export function selVerts(m: Poly, s: Sel, mode: SelectMode): Set<number> {
  if (mode === 'vert') return new Set([...s.v].filter((v) => v < nVerts(m)));
  const out = new Set<number>();
  if (mode === 'edge') for (const k of s.e) { out.add(ekA(k)); out.add(ekB(k)); }
  else for (const f of s.f) if (f < nFaces(m)) for (const v of faceOf(m, f)) out.add(v);
  return out;
}

/** Converts a selection when the select mode changes (Blender's behaviour: grow into the new mode). */
export function convertSel(m: Poly, s: Sel, from: SelectMode, to: SelectMode): Sel {
  if (from === to) return s;
  const out = emptySel();
  const verts = selVerts(m, s, from);
  if (to === 'vert') out.v = verts;
  else if (to === 'edge') out.e = from === 'face' ? selEdges(m, s, 'face') : selEdges(m, { ...emptySel(), v: verts }, 'vert');
  else out.f = selFaces(m, from === 'edge' ? s : { ...emptySel(), v: verts }, from === 'edge' ? 'edge' : 'vert');
  return fullSel(m, out, to);
}

/** Fills the other element sets from the mode's own set (so drawing and ops can use any of them). */
export function fullSel(m: Poly, s: Sel, mode: SelectMode): Sel {
  const v = selVerts(m, s, mode);
  const e = mode === 'edge' ? new Set(s.e) : selEdges(m, mode === 'face' ? s : { ...emptySel(), v }, mode === 'face' ? 'face' : 'vert');
  const f = mode === 'face' ? new Set(s.f) : selFaces(m, mode === 'edge' ? { ...emptySel(), e } : { ...emptySel(), v }, mode === 'edge' ? 'edge' : 'vert');
  return { v, e, f };
}

export function selectAll(m: Poly): Sel {
  const t = topo(m);
  const e = new Set<number>();
  for (let i = 0; i < t.edges.length / 2; i++) e.add(ek(t.edges[i * 2]!, t.edges[i * 2 + 1]!));
  return { v: new Set(Array.from({ length: nVerts(m) }, (_, i) => i)), e, f: new Set(Array.from({ length: nFaces(m) }, (_, i) => i)) };
}

export function invertSel(m: Poly, s: Sel, mode: SelectMode): Sel {
  const all = selectAll(m);
  const out = emptySel();
  if (mode === 'vert') out.v = new Set([...all.v].filter((x) => !s.v.has(x)));
  if (mode === 'edge') out.e = new Set([...all.e].filter((x) => !s.e.has(x)));
  if (mode === 'face') out.f = new Set([...all.f].filter((x) => !s.f.has(x)));
  return fullSel(m, out, mode);
}

/** Every element connected (through faces) to the selection. */
export function selectLinked(m: Poly, s: Sel, mode: SelectMode, seeds?: number[]): Sel {
  const t = topo(m);
  const start = seeds ?? [...selVerts(m, s, mode)];
  const seen = new Uint8Array(nVerts(m));
  const stack = [...start];
  for (const v of stack) seen[v] = 1;
  while (stack.length) {
    const v = stack.pop()!;
    for (const f of vertFaces(t, v)) for (const w of faceOf(m, f)) if (!seen[w]) { seen[w] = 1; stack.push(w); }
  }
  const v = new Set<number>();
  seen.forEach((x, i) => x && v.add(i));
  const base = fullSel(m, { ...emptySel(), v }, 'vert');
  return mode === 'vert' ? base : fullSel(m, mode === 'edge' ? { ...emptySel(), e: base.e } : { ...emptySel(), f: base.f }, mode);
}

/** Grow the selection by one ring of neighbours (Ctrl +). */
export function growSel(m: Poly, s: Sel, mode: SelectMode): Sel {
  const t = topo(m);
  const verts = selVerts(m, s, mode);
  const v = new Set(verts);
  for (const x of verts) for (const f of vertFaces(t, x)) for (const w of faceOf(m, f)) v.add(w);
  if (mode === 'face') {
    const f = new Set(s.f);
    for (const x of verts) for (const g of vertFaces(t, x)) f.add(g);
    return fullSel(m, { ...emptySel(), f }, 'face');
  }
  return mode === 'vert' ? fullSel(m, { ...emptySel(), v }, 'vert') : convertSel(m, { ...emptySel(), v }, 'vert', 'edge');
}

/** Shrink the selection by one ring (Ctrl −). */
export function shrinkSel(m: Poly, s: Sel, mode: SelectMode): Sel {
  const t = topo(m);
  const verts = selVerts(m, s, mode);
  const keep = new Set<number>();
  for (const x of verts) {
    let inner = true;
    for (const f of vertFaces(t, x)) for (const w of faceOf(m, f)) if (!verts.has(w)) inner = false;
    if (inner) keep.add(x);
  }
  if (mode === 'face') {
    const f = new Set([...s.f].filter((g) => [...faceOf(m, g)].every((w) => keep.has(w) || [...vertFaces(t, w)].every((h) => s.f.has(h)))));
    // a face stays when all faces around its vertices are selected
    const out = new Set<number>();
    for (const g of f) if ([...faceOf(m, g)].every((w) => [...vertFaces(t, w)].every((h) => s.f.has(h)))) out.add(g);
    return fullSel(m, { ...emptySel(), f: out }, 'face');
  }
  return mode === 'vert' ? fullSel(m, { ...emptySel(), v: keep }, 'vert') : convertSel(m, { ...emptySel(), v: keep }, 'vert', 'edge');
}

/** Edges of an edge loop through `start` (continues straight through 4-valent vertices). */
export function edgeLoop(m: Poly, start: number): number[] {
  const t = topo(m);
  const startIdx = t.edgeIndex.get(start);
  if (startIdx === undefined) return [];
  const out = new Set<number>([start]);
  const walk = (from: number, v: number) => {
    let e = from;
    let cur = v;
    for (let guard = 0; guard < 100000; guard++) {
      const edges = vertEdges(t, cur);
      const faces = vertFaces(t, cur);
      let next = -1;
      if (edges.length === 4 && faces.length === 4) {
        // the edge sharing no face with e
        const ef = new Set(edgeFaces(t, e));
        for (const x of edges) {
          if (x === e) continue;
          if (![...edgeFaces(t, x)].some((f) => ef.has(f))) { next = x; break; }
        }
      } else if (edgeFaces(t, e).length === 1) {
        // boundary loop: follow the other boundary edge
        const bound = [...edges].filter((x) => x !== e && edgeFaces(t, x).length === 1);
        if (bound.length === 1) next = bound[0]!;
      }
      if (next < 0) return;
      const key = ek(t.edges[next * 2]!, t.edges[next * 2 + 1]!);
      if (out.has(key)) return;
      out.add(key);
      cur = otherVert(t, next, cur);
      e = next;
    }
  };
  walk(startIdx, t.edges[startIdx * 2]!);
  walk(startIdx, t.edges[startIdx * 2 + 1]!);
  return [...out];
}

/**
 * Edge ring through quads starting at an edge: each entry is an edge with its two ends in a consistent
 * order (side A, side B), plus the quads between consecutive edges.
 */
export function edgeRing(m: Poly, start: number): { edges: Array<[number, number]>; faces: number[]; closed: boolean } {
  const t = topo(m);
  const idx = t.edgeIndex.get(start);
  if (idx === undefined) return { edges: [], faces: [], closed: false };
  const a0 = t.edges[idx * 2]!;
  const b0 = t.edges[idx * 2 + 1]!;
  // walk across quads in one direction from the oriented edge (a,b)
  const walk = (a: number, b: number, firstFace: number | undefined, visited: Set<number>) => {
    const edges: Array<[number, number]> = [];
    const faces: number[] = [];
    let ca = a;
    let cb = b;
    let prevFace = -1;
    let face = firstFace;
    for (let guard = 0; guard < 100000 && face !== undefined; guard++) {
      if (visited.has(face)) return { edges, faces, hitStart: true };
      const fv = faceOf(m, face);
      if (fv.length !== 4) break;
      visited.add(face);
      // positions of a, b in the quad
      const ia = fv.indexOf(ca);
      const ib = fv.indexOf(cb);
      if (ia < 0 || ib < 0) break;
      // opposite edge: the vertex adjacent to a (not b) and the one adjacent to b (not a)
      const na = fv[(ia + 1) % 4] === cb ? fv[(ia + 3) % 4]! : fv[(ia + 1) % 4]!;
      const nb = fv[(ib + 1) % 4] === ca ? fv[(ib + 3) % 4]! : fv[(ib + 1) % 4]!;
      faces.push(face);
      edges.push([na, nb]);
      prevFace = face;
      const e = t.edgeIndex.get(ek(na, nb));
      if (e === undefined) break;
      const nf = [...edgeFaces(t, e)].find((f) => f !== prevFace);
      ca = na;
      cb = nb;
      face = nf;
    }
    return { edges, faces, hitStart: false };
  };
  const ef = [...edgeFaces(t, idx)];
  const visited = new Set<number>();
  const fwd = walk(a0, b0, ef[0], visited);
  if (fwd.hitStart) {
    // closed ring: the last edge is the start edge again
    return { edges: [[a0, b0], ...fwd.edges.filter(([x, y]) => ek(x, y) !== start)], faces: fwd.faces, closed: true };
  }
  const back = walk(a0, b0, ef[1], visited);
  const edges: Array<[number, number]> = [...back.edges.reverse(), [a0, b0], ...fwd.edges];
  return { edges, faces: [...back.faces.reverse(), ...fwd.faces], closed: false };
}

export function selectLoop(m: Poly, edge: number, mode: SelectMode, extend: Sel | null): Sel {
  const loop = edgeLoop(m, edge);
  const base = extend ?? emptySel();
  if (mode === 'face') {
    // face loop: the ring of quads across this edge
    const r = edgeRing(m, edge);
    return fullSel(m, { ...emptySel(), f: new Set([...base.f, ...r.faces]) }, 'face');
  }
  const e = new Set([...base.e, ...loop]);
  if (mode === 'edge') return fullSel(m, { ...emptySel(), e }, 'edge');
  const v = new Set(base.v);
  for (const k of loop) { v.add(ekA(k)); v.add(ekB(k)); }
  return fullSel(m, { ...emptySel(), v }, 'vert');
}

export function selectRing(m: Poly, edge: number, mode: SelectMode): Sel {
  const r = edgeRing(m, edge);
  const e = new Set(r.edges.map(([a, b]) => ek(a, b)));
  if (mode === 'face') return fullSel(m, { ...emptySel(), f: new Set(r.faces) }, 'face');
  return mode === 'edge' ? fullSel(m, { ...emptySel(), e }, 'edge') : convertSel(m, { ...emptySel(), e }, 'edge', 'vert');
}

export function selectNonManifold(m: Poly, mode: SelectMode): Sel {
  const t = topo(m);
  const e = new Set<number>();
  for (let i = 0; i < t.edges.length / 2; i++) if (t.efo[i + 1]! - t.efo[i]! !== 2) e.add(ek(t.edges[i * 2]!, t.edges[i * 2 + 1]!));
  const s = fullSel(m, { ...emptySel(), e }, 'edge');
  return mode === 'edge' ? s : convertSel(m, s, 'edge', mode);
}

/** Edges sharper than `deg` degrees. */
export function selectSharp(m: Poly, deg: number, mode: SelectMode): Sel {
  const t = topo(m);
  const lim = Math.cos((deg * Math.PI) / 180);
  const e = new Set<number>();
  for (let i = 0; i < t.edges.length / 2; i++) {
    const fs = edgeFaces(t, i);
    if (fs.length === 2 && dot(faceNormal(m, fs[0]!), faceNormal(m, fs[1]!)) < lim) e.add(ek(t.edges[i * 2]!, t.edges[i * 2 + 1]!));
  }
  const s = fullSel(m, { ...emptySel(), e }, 'edge');
  return mode === 'edge' ? s : convertSel(m, s, 'edge', mode);
}

export function selectRandom(m: Poly, mode: SelectMode, ratio: number, seed = 1): Sel {
  let x = seed * 9301 + 49297;
  const rnd = () => ((x = (x * 9301 + 49297) % 233280) / 233280);
  const all = selectAll(m);
  const out = emptySel();
  if (mode === 'vert') out.v = new Set([...all.v].filter(() => rnd() < ratio));
  if (mode === 'edge') out.e = new Set([...all.e].filter(() => rnd() < ratio));
  if (mode === 'face') out.f = new Set([...all.f].filter(() => rnd() < ratio));
  return fullSel(m, out, mode);
}
