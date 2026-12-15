// Sequential ("one at a time", "by object") printing: every object is printed completely
// before the next. The print head must not hit what is already printed, so the order matters:
//  * the head (a cylinder of `radius` around the nozzle, or Cura's asymmetric head-and-fans box)
//    starts `height` mm above the nozzle tip; while object B prints, an earlier object A that is
//    taller than that and lies under the head's shadow around B is hit;
//  * the gantry (X axis / rods) is `gantry` mm above the nozzle tip and spans the whole bed, so
//    only the last object may be taller than that.
// The planner finds an order that satisfies every pair (topological sort of the "must come
// first" constraints) or reports why none exists.

export type Pt = [number, number];

export interface HeadClearance {
  /** Head radius around the nozzle (mm), used when `box` is not set. */
  radius: number;
  /** Nozzle tip to the bottom of the head / fan shroud (mm). */
  height: number;
  /** Nozzle tip to the gantry (X axis rods), mm. */
  gantry: number;
  /** Optional asymmetric head silhouette (Cura's head & fans polygon): extents from the nozzle. */
  box?: { xMin: number; xMax: number; yMin: number; yMax: number };
}

export interface SeqObject { id: string; name: string; hull: Pt[]; height: number }

export interface SeqPlan {
  ok: boolean;
  /** Print order (object ids). Partial order when not ok. */
  order: string[];
  /** Pairs that cannot be printed in either order, and objects that hit the gantry. */
  problems: Array<{ a: string; b?: string; reason: string }>;
  /** Constraints used: `first` must be printed before `then`. */
  edges: Array<{ first: string; then: string; reason: string }>;
  /** Head shadow around each object (for the view). */
  shadow: Record<string, Pt[]>;
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Convex hull (counter-clockwise, Andrew's monotone chain). */
export function convexHull(pts: Pt[]): Pt[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const lower: Pt[] = [], upper: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 1e-12) lower.pop();
    lower.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 1e-12) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** XY convex hull of a world soup. */
export function hullOfSoup(p: Float32Array): Pt[] {
  const pts: Pt[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < p.length; i += 3) {
    const k = `${Math.round(p[i]! * 100)},${Math.round(p[i + 1]! * 100)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    pts.push([p[i]!, p[i + 1]!]);
  }
  return convexHull(pts);
}

/** The head's silhouette around the nozzle (convex, counter-clockwise). */
export function headPolygon(h: HeadClearance): Pt[] {
  if (h.box) return [[-h.box.xMin, -h.box.yMin], [h.box.xMax, -h.box.yMin], [h.box.xMax, h.box.yMax], [-h.box.xMin, h.box.yMax]];
  const n = 32;
  // circumscribed polygon: never smaller than the circle
  const r = h.radius / Math.cos(Math.PI / n);
  return Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * (i + 0.5)) / n), r * Math.sin((2 * Math.PI * (i + 0.5)) / n)] as Pt);
}

/** Minkowski sum of two convex polygons. */
export function minkowski(a: Pt[], b: Pt[]): Pt[] {
  const pts: Pt[] = [];
  for (const p of a) for (const q of b) pts.push([p[0] + q[0], p[1] + q[1]]);
  return convexHull(pts);
}

/** Two convex polygons overlap (separating axis test; touching counts as apart). */
export function convexOverlap(a: Pt[], b: Pt[], eps = 1e-6): boolean {
  if (a.length < 2 || b.length < 2) return false;
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
      const nx = q[1] - p[1], ny = p[0] - q[0];
      let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
      for (const v of a) { const d = v[0] * nx + v[1] * ny; minA = Math.min(minA, d); maxA = Math.max(maxA, d); }
      for (const v of b) { const d = v[0] * nx + v[1] * ny; minB = Math.min(minB, d); maxB = Math.max(maxB, d); }
      const L = Math.hypot(nx, ny) || 1;
      if (maxA <= minB + eps * L || maxB <= minA + eps * L) return false;
    }
  }
  return true;
}

/** Plans the print order. */
export function planSequence(objs: SeqObject[], head: HeadClearance): SeqPlan {
  const H = headPolygon(head);
  const shadow: Record<string, Pt[]> = {};
  for (const o of objs) shadow[o.id] = minkowski(o.hull, H);
  // blocked[a][b]: b cannot come after a
  const why = (a: SeqObject, b: SeqObject): string | null => {
    if (a.height > head.gantry + 1e-6) return `${a.name} (${a.height.toFixed(1)} mm) is taller than the gantry clearance (${head.gantry} mm)`;
    if (a.height > head.height + 1e-6 && convexOverlap(a.hull, shadow[b.id]!)) return `the head would hit ${a.name} while printing ${b.name}`;
    return null;
  };
  const edges: SeqPlan['edges'] = [];
  const problems: SeqPlan['problems'] = [];
  const n = objs.length;
  const before: Array<Set<number>> = objs.map(() => new Set());
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i === j) continue;
    const r = why(objs[i]!, objs[j]!);
    if (r) {
      // j must be printed before i
      before[i]!.add(j);
      edges.push({ first: objs[j]!.id, then: objs[i]!.id, reason: r });
    }
  }
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (before[i]!.has(j) && before[j]!.has(i)) {
      const a = objs[i]!, b = objs[j]!;
      const tall = a.height > head.gantry && b.height > head.gantry;
      problems.push({ a: a.id, b: b.id, reason: tall ? `${a.name} and ${b.name} are both taller than the gantry clearance (${head.gantry} mm): only the last object may be` : `${a.name} and ${b.name} are too close: the head hits the other one in either order (keep at least the head clearance between them, or make one lower than ${head.height} mm)` });
    }
  }
  // Kahn's algorithm, lowest object first among the free ones (then front to back, left to right)
  const indeg = before.map((s) => s.size);
  const done = new Array(n).fill(false);
  const order: string[] = [];
  for (;;) {
    let pick = -1;
    for (let i = 0; i < n; i++) {
      if (done[i] || indeg[i]! > 0) continue;
      if (pick < 0) { pick = i; continue; }
      const a = objs[i]!, b = objs[pick]!;
      const ay = Math.min(...a.hull.map((p) => p[1])), by = Math.min(...b.hull.map((p) => p[1]));
      const ax = Math.min(...a.hull.map((p) => p[0])), bx = Math.min(...b.hull.map((p) => p[0]));
      if (a.height < b.height - 1e-6 || (Math.abs(a.height - b.height) <= 1e-6 && (ay < by - 1e-6 || (Math.abs(ay - by) <= 1e-6 && ax < bx)))) pick = i;
    }
    if (pick < 0) break;
    done[pick] = true;
    order.push(objs[pick]!.id);
    for (let i = 0; i < n; i++) if (before[i]!.has(pick)) indeg[i]!--;
  }
  if (order.length < n && !problems.length) {
    const left = objs.filter((_, i) => !done[i]).map((o) => o.name);
    problems.push({ a: objs.find((_, i) => !done[i])!.id, reason: `No collision-free order for ${left.join(', ')}: they block each other in a cycle. Move them apart.` });
  }
  return { ok: order.length === n && !problems.length, order, problems, edges, shadow };
}

/** Checks a given order against the same rules (for the tests and for user-fixed orders). */
export function orderCollisions(objs: SeqObject[], order: string[], head: HeadClearance): string[] {
  const H = headPolygon(head);
  const byId = new Map(objs.map((o) => [o.id, o]));
  const out: string[] = [];
  for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
    const a = byId.get(order[i]!)!, b = byId.get(order[j]!)!;
    if (a.height > head.gantry + 1e-6) out.push(`gantry hits ${a.name}`);
    else if (a.height > head.height + 1e-6 && convexOverlap(a.hull, minkowski(b.hull, H))) out.push(`head hits ${a.name} while printing ${b.name}`);
  }
  return out;
}

/** Head clearance defaults by printer family (public slicer profiles: Bambu Studio, PrusaSlicer, Cura). */
export function defaultHead(p: { brand: string; kinematics: string; model: string; head?: Partial<HeadClearance> }): HeadClearance {
  const base: HeadClearance =
    p.brand === 'Bambu Lab' ? { radius: 57, height: 3, gantry: 36 }
      : p.brand === 'Prusa' ? { radius: 45, height: 3, gantry: 20 }
        : p.kinematics === 'bedslinger' ? { radius: 35, height: 3, gantry: 25 }
          : { radius: 40, height: 3, gantry: 30 };
  return { ...base, ...(p.head ?? {}) };
}
