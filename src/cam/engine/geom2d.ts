// Small 2D polyline helpers shared by the toolpath generators (points are [x, y]).
export type P2 = [number, number];

export function signedArea(pts: P2[]): number {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i]!, q = pts[(i + 1) % n]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function pathLength(pts: P2[], closed: boolean): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  if (closed && pts.length > 1) L += Math.hypot(pts[0]![0] - pts[pts.length - 1]![0], pts[0]![1] - pts[pts.length - 1]![1]);
  return L;
}

/** Index of the vertex nearest to (x, y). */
export function nearestVertex(pts: P2[], x: number, y: number): number {
  let bi = 0, bd = Infinity;
  pts.forEach((p, i) => {
    const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
    if (d < bd) { bd = d; bi = i; }
  });
  return bi;
}

export const rotateLoop = (pts: P2[], start: number): P2[] => [...pts.slice(start), ...pts.slice(0, start)];

export function pointInPoly(x: number, y: number, pts: P2[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!, b = pts[j]!;
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Even-odd containment against several loops (outer + holes). */
export const insideLoops = (x: number, y: number, loops: P2[][]) => loops.reduce((acc, l) => (pointInPoly(x, y, l) ? !acc : acc), false);

/** Drops nearly collinear points (tolerance in mm). */
export function simplify(pts: P2[], tol = 0.002, closed = false): P2[] {
  if (pts.length < 3) return pts;
  const out: P2[] = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1]!, b = pts[i]!, c = pts[i + 1]!;
    const dx = c[0] - a[0], dy = c[1] - a[1];
    const L = Math.hypot(dx, dy);
    const dist = L < 1e-12 ? Math.hypot(b[0] - a[0], b[1] - a[1]) : Math.abs((b[0] - a[0]) * dy - (b[1] - a[1]) * dx) / L;
    if (dist > tol) out.push(b);
  }
  out.push(pts[pts.length - 1]!);
  if (closed && out.length > 3) {
    const a = out[out.length - 1]!, b = out[0]!, c = out[1]!;
    const L = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (L > 1e-12 && Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / L <= tol) out.shift();
  }
  return out;
}

/** Point and unit tangent at arc length s along a closed loop. */
export function along(pts: P2[], s: number): { p: P2; t: P2; seg: number } {
  const n = pts.length;
  const L = pathLength(pts, true);
  let r = ((s % L) + L) % L;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!, b = pts[(i + 1) % n]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (r <= l || i === n - 1) {
      const f = l > 0 ? Math.min(1, r / l) : 0;
      return { p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], t: l > 0 ? [(b[0] - a[0]) / l, (b[1] - a[1]) / l] : [1, 0], seg: i };
    }
    r -= l;
  }
  return { p: pts[0]!, t: [1, 0], seg: 0 };
}

/** Splits a closed loop so it has vertices at the given arc lengths (sorted), returns points with their arc length. */
export function withBreaks(pts: P2[], breaks: number[]): Array<{ p: P2; s: number }> {
  const out: Array<{ p: P2; s: number }> = [];
  const bs = [...breaks].sort((a, b) => a - b);
  let s = 0, k = 0;
  const n = pts.length;
  for (let i = 0; i <= n; i++) {
    const a = pts[i % n]!;
    if (i > 0) {
      const b0 = pts[i - 1]!;
      const l = Math.hypot(a[0] - b0[0], a[1] - b0[1]);
      while (k < bs.length && bs[k]! < s + l) {
        const f = (bs[k]! - s) / l;
        if (bs[k]! > s) out.push({ p: [b0[0] + (a[0] - b0[0]) * f, b0[1] + (a[1] - b0[1]) * f], s: bs[k]! });
        k++;
      }
      s += l;
    }
    out.push({ p: a, s });
  }
  return out;
}

/** Nearest-neighbour ordering of items by their start point, starting near (x, y). */
export function orderNearest<T>(items: T[], start: (t: T) => P2, x: number, y: number, end: (t: T) => P2 = start): T[] {
  const rest = [...items];
  const out: T[] = [];
  let cx = x, cy = y;
  while (rest.length) {
    let bi = 0, bd = Infinity;
    rest.forEach((it, i) => {
      const p = start(it);
      const d = (p[0] - cx) ** 2 + (p[1] - cy) ** 2;
      if (d < bd) { bd = d; bi = i; }
    });
    const it = rest.splice(bi, 1)[0]!;
    out.push(it);
    const e = end(it);
    cx = e[0]; cy = e[1];
  }
  return out;
}

/** Chains open segments into polylines (shared endpoints within tol). */
export function chainSegments(segs: Array<[P2, P2]>, tol = 1e-6): Array<{ pts: P2[]; closed: boolean }> {
  const key = (p: P2) => `${Math.round(p[0] / tol)},${Math.round(p[1] / tol)}`;
  const adj = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (const p of s) {
      const k = key(p);
      const a = adj.get(k);
      if (a) a.push(i); else adj.set(k, [i]);
    }
  });
  const used = new Uint8Array(segs.length);
  const out: Array<{ pts: P2[]; closed: boolean }> = [];
  const next = (p: P2) => (adj.get(key(p)) ?? []).find((j) => !used[j]);
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const pts: P2[] = [segs[i]![0], segs[i]![1]];
    // extend forward
    for (;;) {
      const tail = pts[pts.length - 1]!;
      const j = next(tail);
      if (j === undefined) break;
      used[j] = 1;
      const s = segs[j]!;
      pts.push(key(s[0]) === key(tail) ? s[1] : s[0]);
    }
    // extend backward
    for (;;) {
      const head = pts[0]!;
      const j = next(head);
      if (j === undefined) break;
      used[j] = 1;
      const s = segs[j]!;
      pts.unshift(key(s[0]) === key(head) ? s[1] : s[0]);
    }
    const closed = pts.length > 3 && key(pts[0]!) === key(pts[pts.length - 1]!);
    if (closed) pts.pop();
    out.push({ pts, closed });
  }
  return out;
}

/** Marching squares: closed iso-lines of a grid where value >= level is "blocked". Grid row-major (nx × ny). */
export function isoLines(vals: Float32Array, nx: number, ny: number, x0: number, y0: number, res: number, level: number, refine?: (ax: number, ay: number, bx: number, by: number, f: number) => P2): Array<{ pts: P2[]; closed: boolean }> {
  const segs: Array<[P2, P2]> = [];
  const v = (i: number, j: number) => vals[j * nx + i]!;
  const lerp = (a: number, b: number) => (a === b ? 0.5 : Math.min(1, Math.max(0, (level - a) / (b - a))));
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = v(i, j), b = v(i + 1, j), c = v(i + 1, j + 1), d = v(i, j + 1);
      const ca = a >= level ? 1 : 0, cb = b >= level ? 2 : 0, cc = c >= level ? 4 : 0, cd = d >= level ? 8 : 0;
      const code = ca | cb | cc | cd;
      if (code === 0 || code === 15) continue;
      const X = x0 + i * res, Y = y0 + j * res;
      // edge points: linear guess, optionally refined on the true field (same result for a shared edge)
      const R = (ax: number, ay: number, bx: number, by: number, f: number): P2 => (refine ? refine(ax, ay, bx, by, f) : [ax + (bx - ax) * f, ay + (by - ay) * f]);
      const X1 = x0 + (i + 1) * res, Y1 = y0 + (j + 1) * res;
      const eB: P2 = R(X, Y, X1, Y, lerp(a, b)); // bottom edge a-b
      const eR: P2 = R(X1, Y, X1, Y1, lerp(b, c)); // right edge b-c
      const eT: P2 = R(X, Y1, X1, Y1, lerp(d, c)); // top edge d-c
      const eL: P2 = R(X, Y, X, Y1, lerp(a, d)); // left edge a-d
      switch (code) {
        case 1: case 14: segs.push([eL, eB]); break;
        case 2: case 13: segs.push([eB, eR]); break;
        case 3: case 12: segs.push([eL, eR]); break;
        case 4: case 11: segs.push([eR, eT]); break;
        case 6: case 9: segs.push([eB, eT]); break;
        case 7: case 8: segs.push([eL, eT]); break;
        case 5: segs.push([eL, eT], [eB, eR]); break;
        case 10: segs.push([eL, eB], [eR, eT]); break;
      }
    }
  }
  return chainSegments(segs, 1e-5);
}
