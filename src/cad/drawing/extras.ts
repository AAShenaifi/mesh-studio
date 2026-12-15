// Drawing helpers: auto-dimensioning a view, assembly balloons linked to the BOM.
import { Vector3 } from 'three';
import type { WorldInstance } from '../assembly/world';
import type { BodyMesh } from '../types';
import { viewBasis, visibleIn, type ViewKind, type ViewResult } from './project';
import type { Dim, ViewKey } from './types';

let n = 0;
const did = () => `ad${Date.now().toString(36)}${(n++).toString(36)}`;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;

/**
 * Dimensions a view the way a drafter would start: overall size (unless the sheet already shows it),
 * hole sizes (one per size, "n×" when repeated), hole positions from the lower-left corner (baseline),
 * and on the isometric view the three true-length overall edges.
 */
export function autoDimensions(key: ViewKey, v: ViewResult, existing: Dim[], opts: { overallShown: boolean; bodies?: BodyMesh[] }): Dim[] {
  const out: Dim[] = [];
  const has = (d: Pick<Dim, 'kind' | 'a' | 'b'>) => [...existing, ...out].some((x) => x.view === key && x.kind === d.kind && ((near(x.a[0], d.a[0]) && near(x.a[1], d.a[1]) && near(x.b[0], d.b[0]) && near(x.b[1], d.b[1])) || (near(x.a[0], d.b[0]) && near(x.a[1], d.b[1]) && near(x.b[0], d.a[0]) && near(x.b[1], d.a[1]))));
  const push = (d: Omit<Dim, 'id' | 'view'>) => { if (!has(d)) out.push({ id: did(), view: key, ...d }); };
  if (key === 'iso') {
    const bodies = opts.bodies ?? [];
    if (!bodies.length) return out;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const b of bodies) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, b.bbox[0][k]!); hi[k] = Math.max(hi[k]!, b.bbox[1][k]!); }
    const { u, v: vv } = viewBasis('iso');
    const P = (x: number, y: number, z: number): [number, number] => { const q = new Vector3(x, y, z); return [q.dot(u), q.dot(vv)]; };
    const [x0, y0, z0] = lo as [number, number, number], [x1, y1, z1] = hi as [number, number, number];
    // the three edges at the corner nearest the viewer (x max, y min, z max)
    const edges: Array<[[number, number, number], [number, number, number]]> = [[[x0, y0, z1], [x1, y0, z1]], [[x1, y0, z1], [x1, y1, z1]], [[x1, y0, z0], [x1, y0, z1]]];
    for (const [a3, b3] of edges) if (Math.hypot(b3[0] - a3[0], b3[1] - a3[1], b3[2] - a3[2]) > 1e-6) push({ kind: 'aligned', a: P(...a3), b: P(...b3), a3, b3, off: 9 });
    return out;
  }
  if (!(v.segs.length || v.cut.length)) return out;
  const [mnx, mny] = v.min, [mxx, mxy] = v.max;
  let offH = opts.overallShown ? 15 : 9, offV = offH;
  if (!opts.overallShown) {
    push({ kind: 'h', a: [mnx, mny], b: [mxx, mny], off: offH });
    push({ kind: 'v', a: [mnx, mny], b: [mnx, mxy], off: offV });
    offH += 6; offV += 6;
  }
  // hole and boss sizes (grouped separately so holes and bosses of equal diameter are never merged)
  const sizes = new Map<string, { r: number; hole: boolean; cs: Array<ViewResult['circles'][number]> }>();
  for (const c of v.circles) {
    const r = Math.round(c.r * 1000) / 1000;
    const k = `${c.hole ? 'h' : 'b'}:${r}`;
    const l = sizes.get(k);
    if (l) l.cs.push(c); else sizes.set(k, { r, hole: c.hole, cs: [c] });
  }
  for (const { r, hole, cs } of sizes.values()) {
    const c = cs[0]!;
    push({ kind: 'dia', a: [c.x, c.y], b: [r, hole ? 45 : 135], off: 8, prefix: cs.length > 1 ? `${cs.length}× ` : undefined });
  }
  // hole positions from the lower-left corner (baseline dimensions), one per distinct x / y
  const xs = [...new Set(v.circles.map((c) => Math.round(c.x * 1000) / 1000))].filter((x) => x > mnx + 1e-3 && x < mxx - 1e-3).sort((p, q) => p - q);
  const ys = [...new Set(v.circles.map((c) => Math.round(c.y * 1000) / 1000))].filter((y) => y > mny + 1e-3 && y < mxy - 1e-3).sort((p, q) => p - q);
  for (const x of xs) { const c = v.circles.find((q) => near(q.x, x))!; push({ kind: 'h', a: [mnx, mny], b: [c.x, c.y], off: offH }); offH += 6; }
  for (const y of ys) { const c = v.circles.find((q) => near(q.y, y))!; push({ kind: 'v', a: [mnx, mny], b: [c.x, c.y], off: offV }); offV += 6; }
  return out;
}

export interface BomRow { item: number; partId: string; name: string; qty: number; material: string; mass: string }

/** Item balloons: for every BOM row, a visible point of its first instance in the view (view mm). */
export function assemblyBalloons(world: WorldInstance[], rows: BomRow[], view: ViewKind): Array<{ view: ViewKey; item: number; at: [number, number] }> {
  const all = world.flatMap((w) => w.bodies);
  const { u, v } = viewBasis(view);
  const out: Array<{ view: ViewKey; item: number; at: [number, number] }> = [];
  for (const r of rows) {
    const insts = world.filter((w) => w.partId === r.partId);
    let best: { at: [number, number]; d: number } | null = null;
    for (const inst of insts) {
      const pts: Array<[number, number, number]> = [];
      for (const b of inst.bodies) {
        for (const f of b.faces) pts.push(f.center);
        const step = Math.max(1, Math.floor(b.vertices.length / 3 / 120));
        for (let i = 0; i < b.vertices.length / 3; i += step) pts.push([b.vertices[i * 3]!, b.vertices[i * 3 + 1]!, b.vertices[i * 3 + 2]!]);
      }
      const c = new Vector3();
      for (const b of inst.bodies) c.add(new Vector3(...b.center).multiplyScalar(1 / inst.bodies.length));
      const vis = visibleIn(all, view, pts);
      pts.forEach((p, i) => {
        if (!vis[i]) return;
        // prefer points near the middle of the part (but on it)
        const d = Math.hypot(p[0] - c.x, p[1] - c.y, p[2] - c.z);
        if (!best || d < best.d) best = { at: [new Vector3(...p).dot(u), new Vector3(...p).dot(v)], d };
      });
      if (best) break;
    }
    if (best) out.push({ view, item: r.item, at: (best as { at: [number, number] }).at });
  }
  return out;
}

export interface HoleTableEntry {
  tag: string;
  /** X coordinate relative to the view's lower-left corner (model mm). */
  x: number;
  /** Y coordinate relative to the view's lower-left corner (model mm). */
  y: number;
  /** Hole diameter (model mm). */
  dia: number;
  /** Hole centre in view coordinates (model mm). */
  cx: number;
  cy: number;
  /** Hole radius (model mm). */
  r: number;
}

function groupLetters(index: number): string {
  let n = index;
  let s = '';
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** Auto-detected hole table entries for a view, tagged A1, A2, B1… grouped by diameter and measured from lower-left corner. */
export function holeTableEntries(v: Pick<ViewResult, 'min' | 'circles'>): HoleTableEntry[] {
  const holes = v.circles.filter((c) => c.hole);
  if (!holes.length) return [];
  const groups = new Map<number, Array<ViewResult['circles'][number]>>();
  for (const h of holes) {
    const dKey = Math.round(h.r * 2 * 100) / 100;
    const list = groups.get(dKey);
    if (list) list.push(h);
    else groups.set(dKey, [h]);
  }
  const sortedKeys = [...groups.keys()].sort((a, b) => a - b);
  const out: HoleTableEntry[] = [];
  sortedKeys.forEach((dKey, gi) => {
    const letter = groupLetters(gi);
    const list = groups.get(dKey)!.slice().sort((a, b) => (Math.abs(a.x - b.x) > 0.05 ? a.x - b.x : a.y - b.y));
    list.forEach((h, hi) => {
      out.push({
        tag: `${letter}${hi + 1}`,
        x: h.x - v.min[0],
        y: h.y - v.min[1],
        dia: h.r * 2,
        cx: h.x,
        cy: h.y,
        r: h.r,
      });
    });
  });
  return out;
}
