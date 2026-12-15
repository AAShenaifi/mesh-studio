// Outer-wall surface passes: fuzzy skin on the top layers only, and scarf seams (the loop start and
// end taper into each other over a length, so the seam is a long diagonal join instead of a blob).
// Both need relative extrusion (after `toRelativeE`).
import { fmtMove, parseMove } from './passes';

interface P { x: number; y: number }
interface Seg { a: P; b: P; e: number; f?: number; len: number }

/** A closed outer-wall loop found in the text. */
interface Found { first: number; last: number; start: P; z: number; layer: number; segs: Seg[] }

const isXY = (m: { x?: number; y?: number }) => m.x !== undefined || m.y !== undefined;

/** Calls `fn` for every closed WALL-OUTER loop (extrusion run that returns to its start), with the lines it covers. */
function eachOuterLoop(lines: string[], fn: (l: Found) => string[] | null): { text: string; changed: number; layers: number } {
  const out: string[] = [];
  let x = 0, y = 0, z = 0, layer = -1, type = '', changed = 0, layers = 0;
  for (const l of lines) if (l.startsWith(';LAYER:') && +l.slice(7) >= 0) layers++;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith(';LAYER:')) layer = +line.slice(7);
    else if (line.startsWith(';TYPE:')) type = line.slice(6).trim();
    const m = parseMove(line);
    if (m && type === 'WALL-OUTER' && layer >= 0 && isXY(m) && m.e !== undefined && m.e > 0 && m.z === undefined) {
      const segs: Seg[] = [];
      let px = x, py = y, j = i;
      while (j < lines.length) {
        const mj = parseMove(lines[j]!);
        if (!mj || !isXY(mj) || mj.e === undefined || mj.e <= 0 || mj.z !== undefined) break;
        const nx = mj.x ?? px, ny = mj.y ?? py;
        segs.push({ a: { x: px, y: py }, b: { x: nx, y: ny }, e: mj.e, f: mj.f, len: Math.hypot(nx - px, ny - py) });
        px = nx; py = ny; j++;
      }
      const closed = segs.length >= 3 && Math.hypot(px - x, py - y) < 0.05;
      const repl = closed ? fn({ first: i, last: j - 1, start: { x, y }, z, layer, segs }) : null;
      if (repl) { out.push(...repl); changed++; } else for (let q = i; q < j; q++) out.push(lines[q]!);
      x = px; y = py;
      i = j;
      continue;
    }
    if (m) { x = m.x ?? x; y = m.y ?? y; z = m.z ?? z; }
    out.push(line);
    i++;
  }
  return { text: out.join('\n'), changed, layers };
}

export interface FuzzyTopOptions {
  /** The top N layers of the print get a fuzzy outer wall. */
  layers: number;
  /** Peak-to-peak roughness of the wall (mm). */
  thickness: number;
  /** Distance between random points (mm). */
  pointDist: number;
}

/** Deterministic noise in [-1, 1) from an integer. */
function noise(n: number): number {
  let h = (n ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 2147483648 - 1;
}

/** Fuzzy skin on the outer wall of the top `layers` layers only (the rest of the part stays smooth). */
export function fuzzyTopPass(text: string, o: FuzzyTopOptions): { text: string; loops: number; fromLayer: number } {
  const lines = text.split('\n');
  let total = 0;
  for (const l of lines) if (l.startsWith(';LAYER:') && +l.slice(7) >= 0) total++;
  const from = Math.max(0, total - Math.max(1, Math.round(o.layers)));
  const half = o.thickness / 2;
  const dist = Math.max(0.1, o.pointDist);
  const res = eachOuterLoop(lines, (lp) => {
    if (lp.layer < from || lp.layer === 0) return null;
    const out: string[] = [];
    let k = 0;
    const first = lp.segs[0]!;
    for (let s = 0; s < lp.segs.length; s++) {
      const sg = lp.segs[s]!;
      const isLast = s === lp.segs.length - 1;
      if (sg.len < 1e-6) { out.push(fmtMove({ cmd: 'G1', f: sg.f, x: sg.b.x, y: sg.b.y, e: sg.e, rest: [], comment: '' })); continue; }
      const n = Math.max(1, Math.round(sg.len / dist));
      const nx = -(sg.b.y - sg.a.y) / sg.len, ny = (sg.b.x - sg.a.x) / sg.len;
      const perMm = sg.e / sg.len;
      let px = sg.a.x, py = sg.a.y;
      for (let q = 1; q <= n; q++) {
        const t = q / n;
        let X = sg.a.x + (sg.b.x - sg.a.x) * t, Y = sg.a.y + (sg.b.y - sg.a.y) * t;
        // the last point of the loop is the first point: no offset there, so the loop stays closed
        if (!(isLast && q === n)) {
          const d = noise(lp.layer * 1000003 + (k++)) * half;
          X += nx * d; Y += ny * d;
        } else { X = first.a.x; Y = first.a.y; }
        out.push(fmtMove({ cmd: 'G1', f: s === 0 && q === 1 ? sg.f : undefined, x: X, y: Y, e: perMm * Math.hypot(X - px, Y - py), rest: [], comment: '' }));
        px = X; py = Y;
      }
    }
    return out;
  });
  return { text: res.text, loops: res.changed, fromLayer: from };
}

export interface ScarfOptions {
  /** Length of the tapered start and end (mm). */
  length: number;
  /** Layer height (mm): the start rises from `startHeight` of it to full height. */
  layerHeight: number;
  /** Fraction of the layer height at the very start (Orca: 50 %). */
  startHeight: number;
  /** Piece length of the taper (mm). */
  step: number;
}

/**
 * Scarf seam. The first `length` mm of every outer-wall loop is printed with the nozzle lower and the flow
 * smaller (a wedge that rises from startHeight to the full layer); after the loop closes, the nozzle goes on over
 * the same path at full height with the complementary flow (a wedge that falls to nothing). The two wedges fill
 * exactly one layer, so the join is a long diagonal instead of a butt joint.
 */
export function scarfPass(text: string, o: ScarfOptions): { text: string; loops: number; skipped: number } {
  const lines = text.split('\n');
  let skipped = 0;
  const t0 = Math.max(0.05, Math.min(0.95, o.startHeight));
  const res = eachOuterLoop(lines, (lp) => {
    if (lp.layer === 0) return null;
    const per = lp.segs.reduce((a, s) => a + s.len, 0);
    const L = Math.min(o.length, per * 0.45);
    if (L < o.step * 1.5) { skipped++; return null; }
    const h = o.layerHeight;
    const zl = lp.z;
    const out: string[] = [];
    const taper = (rising: boolean) => {
      let s0 = 0;
      let firstMove = true;
      for (const sg of lp.segs) {
        if (s0 >= L) break;
        const s1 = s0 + sg.len;
        if (sg.len < 1e-6) { s0 = s1; continue; }
        const a = s0, b = Math.min(s1, L);
        const n = Math.max(1, Math.ceil((b - a) / o.step));
        const perMm = sg.e / sg.len;
        for (let q = 1; q <= n; q++) {
          const ca = a + ((b - a) * (q - 1)) / n, cb = a + ((b - a) * q) / n;
          const mid = (ca + cb) / 2;
          const t = t0 + (1 - t0) * (mid / L);
          const f = (cb - s0) / sg.len;
          const X = sg.a.x + (sg.b.x - sg.a.x) * f, Y = sg.a.y + (sg.b.y - sg.a.y) * f;
          const len = cb - ca;
          if (rising) out.push(fmtMove({ cmd: 'G1', f: firstMove ? sg.f : undefined, x: X, y: Y, z: zl - h * (1 - t), e: perMm * len * t, rest: [], comment: q === 1 && s0 === 0 ? '; scarf start' : '' }));
          else out.push(fmtMove({ cmd: 'G1', f: firstMove ? sg.f : undefined, x: X, y: Y, z: zl, e: perMm * len * (1 - t), rest: [], comment: q === 1 && s0 === 0 ? '; scarf end' : '' }));
          firstMove = false;
        }
        s0 = s1;
      }
    };
    taper(true);
    // the rest of the loop at full height
    let s0 = 0;
    let zDone = false;
    for (const sg of lp.segs) {
      const s1 = s0 + sg.len;
      if (s1 <= L + 1e-9) { s0 = s1; continue; }
      const e = s0 < L ? sg.e * (1 - (L - s0) / sg.len) : sg.e;
      out.push(fmtMove({ cmd: 'G1', f: sg.f, x: sg.b.x, y: sg.b.y, z: zDone ? undefined : zl, e, rest: [], comment: '' }));
      zDone = true;
      s0 = s1;
    }
    taper(false);
    return out;
  });
  return { text: res.text, loops: res.changed, skipped };
}
