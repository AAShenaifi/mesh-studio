import { crossSegments, SegIndex } from './paintPasses';
// G-code post-processing passes for the advanced slicer features (variable layer height,
// painted seams, brick layers, Z anti-aliasing, no-travel zones, vase from layer N, resume).
// All passes after `toRelativeE` assume relative extrusion (M83), which lets them split,
// scale and reorder moves without rewriting every later E value.

export interface Move {
  cmd: 'G0' | 'G1';
  x?: number;
  y?: number;
  z?: number;
  e?: number;
  f?: number;
  /** Other words kept verbatim. */
  rest: string[];
  comment: string;
}

/** Parses a G0/G1 line (null for anything else). */
export function parseMove(line: string): Move | null {
  const c0 = line.charCodeAt(0);
  if (c0 !== 71 /* G */) return null;
  const sc = line.indexOf(';');
  const code = (sc >= 0 ? line.slice(0, sc) : line).trim();
  const parts = code.split(/\s+/);
  const cmd = parts[0];
  if (cmd !== 'G0' && cmd !== 'G1' && cmd !== 'G00' && cmd !== 'G01') return null;
  const m: Move = { cmd: cmd === 'G0' || cmd === 'G00' ? 'G0' : 'G1', rest: [], comment: sc >= 0 ? line.slice(sc) : '' };
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!;
    const v = parseFloat(p.slice(1));
    switch (p[0]) {
      case 'X': m.x = v; break;
      case 'Y': m.y = v; break;
      case 'Z': m.z = v; break;
      case 'E': m.e = v; break;
      case 'F': m.f = v; break;
      default: m.rest.push(p);
    }
  }
  return m;
}

const n3 = (v: number) => String(+v.toFixed(3));
const n5 = (v: number) => String(+v.toFixed(5));

export function fmtMove(m: Move): string {
  let s = m.cmd;
  if (m.f !== undefined) s += ` F${Math.round(m.f)}`;
  if (m.x !== undefined) s += ` X${n3(m.x)}`;
  if (m.y !== undefined) s += ` Y${n3(m.y)}`;
  if (m.z !== undefined) s += ` Z${n3(m.z)}`;
  if (m.e !== undefined) s += ` E${n5(m.e)}`;
  for (const r of m.rest) s += ` ${r}`;
  if (m.comment) s += ` ${m.comment}`;
  return s;
}

const isXY = (m: Move) => m.x !== undefined || m.y !== undefined;

/** Converts absolute extrusion (M82) to relative (M83) everywhere. */
export function toRelativeE(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let abs = true;
  let pos = 0;
  let inserted = false;
  for (const line of lines) {
    const t = line.trimStart();
    if (!inserted && t && !t.startsWith(';')) {
      out.push('M83 ; relative extrusion (Mesh Studio post-processing)');
      inserted = true;
    }
    if (/^M82\b/.test(t)) { abs = true; out.push('M83 ; was M82: relative extrusion for post-processing'); continue; }
    if (/^M83\b/.test(t)) { abs = false; out.push(line); continue; }
    if (/^G90\b/.test(t)) { abs = true; out.push(line, 'M83 ; keep E relative'); continue; }
    if (/^G91\b/.test(t)) { abs = false; out.push(line); continue; }
    if (/^G92\b/.test(t)) {
      const m = /\bE(-?[\d.]+)/.exec(t.split(';')[0]!);
      if (m) pos = +m[1]!;
      out.push(line);
      continue;
    }
    const mv = parseMove(t);
    if (mv && mv.e !== undefined) {
      if (abs) {
        const d = mv.e - pos;
        pos = mv.e;
        mv.e = d;
        out.push(fmtMove(mv));
      } else {
        pos += mv.e;
        out.push(line);
      }
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

/** Undoes toRelativeE: absolute E again, for printers whose start sequence is absolute (W50). */
export function toAbsoluteE(text: string): string {
  let pos = 0, g91 = false;
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const t = line.trimStart();
    if (/^M83 ; (relative extrusion|keep E relative)/.test(t)) continue;
    if (/^M83 ; was M82/.test(t)) { out.push('M82'); continue; }
    if (/^G90\b/.test(t)) g91 = false;
    else if (/^G91\b/.test(t)) g91 = true;
    else if (/^G92\b/.test(t)) {
      const m = /\bE(-?[\d.]+)/.exec(t.split(';')[0]!);
      if (m) pos = +m[1]!;
    } else {
      const mv = parseMove(t);
      if (mv && mv.e !== undefined) {
        pos += mv.e;
        if (!g91) { mv.e = pos; out.push(fmtMove(mv)); continue; }
      }
    }
    out.push(line);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- variable layer height (Z warp)

export interface LayerWarp {
  /** Engine layer tops (warped space) and the real layer tops they map to. */
  u: number[];
  z: number[];
  /** Engine layer height. */
  h: number;
}

/** Real Z for an engine Z (piecewise linear through the layer tops, slope 1 outside). */
export function unwarpZ(w: LayerWarp, u: number): number {
  const U = w.u, Z = w.z;
  if (!U.length) return u;
  if (u <= U[0]!) return U[0]! > 0 ? (u * Z[0]!) / U[0]! : u;
  const last = U.length - 1;
  if (u >= U[last]!) return Z[last]! + (u - U[last]!);
  let lo = 0, hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (U[mid]! <= u) lo = mid;
    else hi = mid;
  }
  const t = (u - U[lo]!) / (U[hi]! - U[lo]! || 1);
  return Z[lo]! + t * (Z[hi]! - Z[lo]!);
}

/** Engine Z for a real Z (inverse of unwarpZ), used to warp the meshes. */
export function warpZ(w: LayerWarp, z: number): number {
  const U = w.u, Z = w.z;
  if (!U.length) return z;
  if (z <= Z[0]!) return Z[0]! > 0 ? (z * U[0]!) / Z[0]! : z;
  const last = Z.length - 1;
  if (z >= Z[last]!) return U[last]! + (z - Z[last]!);
  let lo = 0, hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (Z[mid]! <= z) lo = mid;
    else hi = mid;
  }
  const t = (z - Z[lo]!) / (Z[hi]! - Z[lo]! || 1);
  return U[lo]! + t * (U[hi]! - U[lo]!);
}

/**
 * Maps every Z back to real heights and scales extrusion by the real layer
 * thickness (relative E). Retractions and other E-only moves keep their length.
 */
export function unwarpGcode(text: string, w: LayerWarp): string {
  const lines = text.split('\n');
  let scale = 1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const m = parseMove(line);
    if (!m) continue;
    let changed = false;
    if (m.z !== undefined) {
      const z = unwarpZ(w, m.z);
      // layer index on the engine grid → real thickness of that layer
      const k = Math.round((m.z - w.u[0]!) / w.h);
      if (k >= 0 && k < w.u.length && Math.abs(w.u[k]! - m.z) < 0.002) scale = k === 0 ? 1 : (w.z[k]! - w.z[k - 1]!) / w.h;
      m.z = z;
      changed = true;
    }
    if (m.e !== undefined && m.e > 0 && isXY(m) && Math.abs(scale - 1) > 1e-6) {
      m.e *= scale;
      changed = true;
    }
    if (changed) lines[i] = fmtMove(m);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------- shared walker

interface Pos { x: number; y: number; z: number }

/** Splits text into layers: [preamble, layer 0, layer 1, …] by ;LAYER: markers. */
function layerChunks(lines: string[]): number[] {
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) if (lines[i]!.startsWith(';LAYER:')) starts.push(i);
  return starts;
}

// ---------------------------------------------------------------- painted seam

interface Loop {
  /** Line indices of the extrusion moves (consecutive, nothing else in between). */
  first: number;
  last: number;
  start: Pos;
  pts: Array<{ x: number; y: number; e: number; f?: number }>;
}

/** Seam target points for a layer at height z: where the painted seam triangles cross that height. */
export function seamTargets(tris: Float32Array, z: number, tol: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let t = 0; t < tris.length; t += 9) {
    const zs = [tris[t + 2]!, tris[t + 5]!, tris[t + 8]!];
    const lo = Math.min(...zs), hi = Math.max(...zs);
    if (z < lo - tol || z > hi + tol) continue;
    if (hi - lo < 1e-6 || z <= lo || z >= hi) {
      // flat or outside: the triangle's centre
      out.push([(tris[t]! + tris[t + 3]! + tris[t + 6]!) / 3, (tris[t + 1]! + tris[t + 4]! + tris[t + 7]!) / 3]);
      continue;
    }
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < 3; k++) {
      const a = t + k * 3, b = t + ((k + 1) % 3) * 3;
      const za = tris[a + 2]!, zb = tris[b + 2]!;
      if ((za - z) * (zb - z) <= 0 && za !== zb) {
        const s = (z - za) / (zb - za);
        pts.push([tris[a]! + s * (tris[b]! - tris[a]!), tris[a + 1]! + s * (tris[b + 1]! - tris[a + 1]!)]);
      }
    }
    if (pts.length >= 2) out.push([(pts[0]![0] + pts[1]![0]) / 2, (pts[0]![1] + pts[1]![1]) / 2], pts[0]!, pts[1]!);
  }
  return out;
}

/**
 * Moves the start of every closed wall loop to the point nearest the painted
 * seam (per layer). The nozzle travels along the loop to the new start (no
 * crossing), then prints the loop rotated; extrusion per segment is kept
 * (split segments share theirs by length). Needs relative extrusion.
 */
export interface SeamOptions {
  /** Seam by layer: from `layer` (0-based) on, loops start nearest to (x, y) (G-code frame). Later rules win. */
  rules?: Array<{ layer: number; x: number; y: number }>;
  /** Painted seam blockers: loop starts closer than `avoid` mm to them move along the loop. */
  block?: Float32Array;
  avoid?: number;
}

export function seamPass(text: string, seamTris: Float32Array, maxDist = 6, opt: SeamOptions = {}): { text: string; moved: number } {
  const lines = text.split('\n');
  const out: string[] = [];
  let cur: Pos = { x: 0, y: 0, z: 0 };
  let type = '';
  let moved = 0;
  let layer = -1;
  const rules = [...(opt.rules ?? [])].sort((a, b) => a.layer - b.layer);
  const avoid = opt.avoid ?? 1.5;
  let blockIdx: SegIndex | null = null, blockZ = NaN;
  let travelF = 6000;
  let targets: Array<[number, number]> = [];
  let targetsZ = -1;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith(';TYPE:')) type = line.slice(6).trim();
    else if (line.startsWith(';LAYER:')) layer = +line.slice(7);
    const m = parseMove(line);
    if (m && isXY(m) && m.e !== undefined && m.e > 0 && (type === 'WALL-OUTER' || type === 'WALL-INNER')) {
      // collect a run of extrusion moves
      const loop: Loop = { first: i, last: i, start: { ...cur }, pts: [] };
      let j = i;
      let px = cur.x, py = cur.y;
      while (j < lines.length) {
        const mj = parseMove(lines[j]!);
        if (!mj || !isXY(mj) || mj.e === undefined || mj.e <= 0 || mj.z !== undefined) break;
        px = mj.x ?? px; py = mj.y ?? py;
        loop.pts.push({ x: px, y: py, e: mj.e, f: mj.f });
        j++;
      }
      loop.last = j - 1;
      const closed = loop.pts.length >= 3 && Math.hypot(px - loop.start.x, py - loop.start.y) < 0.05;
      if (closed && Math.abs(targetsZ - cur.z) > 1e-4) {
        targetsZ = cur.z;
        targets = seamTargets(seamTris, cur.z, 0.6);
      }
      let rotated: string[] | null = null;
      const rule = closed && !targets.length ? rules.filter((r) => r.layer <= layer).pop() : undefined;
      if (closed && opt.block?.length && (blockIdx === null || Math.abs(blockZ - cur.z) > 1e-4)) {
        blockZ = cur.z;
        blockIdx = new SegIndex(crossSegments(opt.block, cur.z, 0.05));
      }
      const blocked = closed && !!blockIdx?.size;
      if (closed && (targets.length || rule || blocked)) {
        const P = [loop.start, ...loop.pts];
        let best = { d: Infinity, seg: 0, s: 0 };
        const tg: Array<[number, number]> = targets.length ? targets : rule ? [[rule.x, rule.y]] : [];
        // nearest point on the loop to any target
        for (let k = 0; k < P.length - 1; k++) {
          const a = P[k]!, b = P[k + 1]!;
          const dx = b.x - a.x, dy = b.y - a.y;
          const L2 = dx * dx + dy * dy || 1e-12;
          for (const [tx, ty] of tg) {
            const s = Math.max(0, Math.min(1, ((tx - a.x) * dx + (ty - a.y) * dy) / L2));
            const d = Math.hypot(a.x + s * dx - tx, a.y + s * dy - ty);
            if (d < best.d) best = { d, seg: k, s };
          }
        }
        if (!tg.length || best.d > (targets.length ? maxDist : Infinity)) best = { d: 0, seg: 0, s: 0 };
        if (blocked) {
          // painted seam blocker: walk to the nearest loop point far enough from the blocked faces
          const at = (b: { seg: number; s: number }) => { const a = P[b.seg]!, c = P[b.seg + 1]!; return [a.x + b.s * (c.x - a.x), a.y + b.s * (c.y - a.y)] as const; };
          const [bx, by] = at(best);
          if (blockIdx!.dist(bx, by, avoid) < avoid) {
            let alt: { d: number; seg: number; s: number } | null = null;
            for (let k = 0; k < P.length - 1; k++) {
              for (const s of [0, 0.25, 0.5, 0.75]) {
                const [qx, qy] = at({ seg: k, s });
                if (blockIdx!.dist(qx, qy, avoid) < avoid) continue;
                const d = Math.hypot(qx - bx, qy - by);
                if (!alt || d < alt.d) alt = { d, seg: k, s };
              }
            }
            if (alt) best = { d: 0, seg: alt.seg, s: alt.s };
          }
        }
        const atStart = best.seg === 0 && best.s < 1e-3;
        if (!atStart) {
          const k = best.seg;
          const a = P[k]!, b = P[k + 1]!;
          const sx = a.x + best.s * (b.x - a.x), sy = a.y + best.s * (b.y - a.y);
          const seg = loop.pts[k]!;
          const f0 = loop.pts[0]!.f;
          // travel along the loop from the old start to the new one
          const travel: string[] = [];
          for (let q = 0; q < k; q++) travel.push(fmtMove({ cmd: 'G0', f: q === 0 ? travelF : undefined, x: loop.pts[q]!.x, y: loop.pts[q]!.y, rest: [], comment: '' }));
          travel.push(fmtMove({ cmd: 'G0', f: k === 0 ? travelF : undefined, x: sx, y: sy, rest: [], comment: '; painted seam' }));
          // printed loop: rest of segment k, segments k+1.., wrap to 0..k-1, first part of segment k
          const pr: string[] = [];
          const push = (x: number, y: number, e: number, f?: number) => pr.push(fmtMove({ cmd: 'G1', f, x, y, e, rest: [], comment: '' }));
          if (best.s < 1 - 1e-3) push(b.x, b.y, seg.e * (1 - best.s), f0);
          for (let q = k + 1; q < loop.pts.length; q++) push(loop.pts[q]!.x, loop.pts[q]!.y, loop.pts[q]!.e, pr.length ? undefined : f0);
          for (let q = 0; q < k; q++) push(loop.pts[q]!.x, loop.pts[q]!.y, loop.pts[q]!.e);
          if (best.s > 1e-3) push(sx, sy, seg.e * best.s);
          // unretract / settings lines between the last travel and the loop stay right before printing
          let pre = out.length;
          while (pre > 0) {
            const prev = out[pre - 1]!;
            const pm = parseMove(prev);
            if (pm && (isXY(pm) || pm.z !== undefined)) break;
            if (prev.startsWith(';LAYER:') || prev.startsWith(';TYPE:')) break;
            pre--;
          }
          const tail = out.splice(pre);
          out.push(...travel, ...tail, ...pr);
          rotated = pr;
          moved++;
          cur = { x: sx, y: sy, z: cur.z };
          // Cura's outer-wall wipe right after the loop: wipe along the new loop start instead
          const next = parseMove(lines[j] ?? '');
          if (next && next.cmd === 'G0' && isXY(next) && next.e === undefined && next.z === undefined) {
            const wd = Math.hypot((next.x ?? px) - loop.start.x, (next.y ?? py) - loop.start.y);
            if (wd < 1.2) {
              const nb = best.s < 1 - 1e-3 ? b : loop.pts[(k + 1) % loop.pts.length]!;
              const L = Math.hypot(nb.x - sx, nb.y - sy) || 1;
              const t = Math.min(1, wd / L);
              out.push(fmtMove({ cmd: 'G0', f: next.f, x: sx + (nb.x - sx) * t, y: sy + (nb.y - sy) * t, rest: next.rest, comment: next.comment }));
              cur = { x: sx + (nb.x - sx) * t, y: sy + (nb.y - sy) * t, z: cur.z };
              i = j + 1;
              continue;
            }
          }
        }
      }
      if (!rotated) {
        for (let q = i; q < j; q++) out.push(lines[q]!);
        cur = { x: px, y: py, z: cur.z };
      }
      i = j;
      continue;
    }
    if (m) {
      if (m.cmd === 'G0' && m.f) travelF = m.f;
      cur = { x: m.x ?? cur.x, y: m.y ?? cur.y, z: m.z ?? cur.z };
    }
    out.push(line);
    i++;
  }
  return { text: out.join('\n'), moved };
}

// ---------------------------------------------------------------- brick layers

/**
 * Brick layers (staggered perimeters): every other inner wall loop is printed
 * half a layer higher, so loops interlock like bricks. The first wall layer
 * stays put, the next is 1.5× thick, the last is 0.5× thick, so the part keeps
 * its height and the extrusion matches the real bead height. Needs relative E.
 */
export function brickPass(text: string): { text: string; shifted: number } {
  const lines = text.split('\n');
  const starts = layerChunks(lines);
  // per layer: has inner walls, and its Z
  const has: boolean[] = [];
  const zs: number[] = [];
  {
    let type = '', z = 0, L = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.startsWith(';LAYER:')) { L++; has[L] = false; zs[L] = NaN; continue; }
      if (line.startsWith(';TYPE:')) { type = line.slice(6).trim(); continue; }
      const m = parseMove(line);
      if (!m) continue;
      if (m.z !== undefined) z = m.z;
      if (L >= 0 && isXY(m) && m.e !== undefined && m.e > 0) {
        if (Number.isNaN(zs[L]!)) zs[L] = z;
        if (type === 'WALL-INNER') has[L] = true;
      }
    }
  }
  const nL = starts.length;
  const thick = (k: number) => (k <= 0 ? zs[0]! : zs[k]! - zs[k - 1]!);
  // per layer: Z offset for odd inner loops and their flow factor
  const off: number[] = new Array(nL).fill(0);
  const fac: number[] = new Array(nL).fill(1);
  for (let k = 0; k < nL; k++) {
    if (!has[k]) continue;
    const first = k === 0 || !has[k - 1];
    const last = k === nL - 1 || !has[k + 1];
    off[k] = first || last ? 0 : thick(k) / 2;
    const h = thick(k);
    const prevTop = first ? zs[k]! - h : zs[k - 1]! + off[k - 1]!;
    fac[k] = h > 0 ? (zs[k]! + off[k]! - prevTop) / h : 1;
  }
  const out: string[] = [];
  let L = -1, type = '', z = 0;
  let loopIdx = -1, inLoop = false, raised = false;
  let shifted = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith(';LAYER:') || line.startsWith(';TYPE:')) {
      if (raised) { out.push(`G1 Z${n3(z)} ; brick layers: back down`); raised = false; }
      if (line.startsWith(';LAYER:')) L++;
      else { type = line.slice(6).trim(); loopIdx = -1; inLoop = false; }
      out.push(line);
      continue;
    }
    const m = parseMove(line);
    if (!m) { out.push(line); continue; }
    if (m.z !== undefined) { z = m.z; raised = false; }
    const extr = isXY(m) && m.e !== undefined && m.e > 0;
    if (type === 'WALL-INNER' && L >= 0 && has[L]) {
      if (extr) {
        if (!inLoop) { inLoop = true; loopIdx++; }
        if (loopIdx % 2 === 1) {
          if (!raised && off[L]! > 0) { out.push(`G1 Z${n3(z + off[L]!)} ; brick layers: odd wall raised`); raised = true; shifted++; }
          if (Math.abs(fac[L]! - 1) > 1e-6) { m.e = m.e! * fac[L]!; out.push(fmtMove(m)); continue; }
        }
        out.push(line);
        continue;
      }
      if (isXY(m) || m.z !== undefined) {
        inLoop = false;
        if (raised && m.z === undefined) { out.push(`G1 Z${n3(z)} ; brick layers: back down`); raised = false; }
      }
    }
    out.push(line);
  }
  return { text: out.join('\n'), shifted };
}

// ---------------------------------------------------------------- Z anti-aliasing

/** Height of the model surface under (x, y) between zFrom and zTo (null: no upward surface there). */
export type SurfaceProbe = (x: number, y: number, zFrom: number, zTo: number, minNz?: number) => number | null;

/**
 * Non-planar top surfaces: top-skin moves (and wall moves on gentle slopes, where
 * the steps show) follow the true model surface within
 * ±half a layer (moves split into ≤ step mm pieces), with extrusion scaled to the
 * real bead height. Needs relative E.
 */
export function zaaPass(text: string, probe: SurfaceProbe, step = 0.4): { text: string; moves: number } {
  const lines = text.split('\n');
  const out: string[] = [];
  let type = '';
  let cur: Pos = { x: 0, y: 0, z: 0 };
  let layerZ = 0, prevLayerZ = 0, haveLayer = false, layerIdx = -1;
  let nozzleZ = 0;
  let moves = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith(';LAYER:')) { haveLayer = false; layerIdx++; out.push(line); continue; }
    if (line.startsWith(';TYPE:')) { type = line.slice(6).trim(); out.push(line); continue; }
    const m = parseMove(line);
    if (!m) { out.push(line); continue; }
    if (m.z !== undefined) { cur.z = m.z; nozzleZ = m.z; }
    const extr = isXY(m) && m.e !== undefined && m.e > 0;
    if (extr && !haveLayer && layerIdx >= 0) { haveLayer = true; prevLayerZ = layerIdx === 0 ? 0 : layerZ; layerZ = cur.z; }
    const nx = m.x ?? cur.x, ny = m.y ?? cur.y;
    const h = layerZ - prevLayerZ;
    // never on the first layer (it has to stay flat on the plate)
    const wall = type === 'WALL-OUTER' || type === 'WALL-INNER';
    if (extr && (type === 'SKIN' || wall) && layerIdx >= 1 && h > 0.02 && m.z === undefined) {
      const len = Math.hypot(nx - cur.x, ny - cur.y);
      const n = Math.max(1, Math.ceil(len / step));
      const pieces: Array<{ x: number; y: number; z: number; e: number }> = [];
      let any = false;
      for (let k = 1; k <= n; k++) {
        const t = k / n, tm = (k - 0.5) / n;
        const x = cur.x + (nx - cur.x) * t, y = cur.y + (ny - cur.y) * t;
        // the engine sliced this layer at its middle and the next one at ~half a layer above this one's top,
        // so a surface in [top - h/2, top + h/2) is this layer's own top: follow it there
        const s = probe(cur.x + (nx - cur.x) * tm, cur.y + (ny - cur.y) * tm, layerZ - h, layerZ + h * 0.5, wall ? 0.5 : 0.05);
        let zz = layerZ;
        if (s !== null && s < layerZ + h * 0.5 - 1e-4) zz = Math.max(layerZ - h * 0.5, Math.min(layerZ + h * 0.5, s));
        if (Math.abs(zz - layerZ) > 0.005) any = true;
        const bead = (zz - (layerZ - h)) / h;
        pieces.push({ x, y, z: zz, e: (m.e! / n) * bead });
      }
      if (any) {
        pieces.forEach((p, k) => {
          out.push(fmtMove({ cmd: 'G1', f: k === 0 ? m.f : undefined, x: p.x, y: p.y, z: Math.abs(p.z - nozzleZ) > 1e-4 ? p.z : undefined, e: p.e, rest: [], comment: k === 0 ? '; Z anti-aliasing' : '' }));
          nozzleZ = p.z;
        });
        moves++;
        cur = { x: nx, y: ny, z: cur.z };
        continue;
      }
    }
    if (Math.abs(nozzleZ - cur.z) > 1e-4 && m.z === undefined && (isXY(m) || !extr)) {
      out.push(`G1 Z${n3(cur.z)} ; back to the layer height`);
      nozzleZ = cur.z;
    }
    out.push(line);
    cur = { x: nx, y: ny, z: cur.z };
  }
  return { text: out.join('\n'), moves };
}

// ---------------------------------------------------------------- no-travel zones

export interface Zone { x0: number; y0: number; x1: number; y1: number; z0: number; z1: number }

function segHitsBox(ax: number, ay: number, bx: number, by: number, z: Zone): boolean {
  // Liang–Barsky clip against the open box
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const p = [-dx, dx, -dy, dy], q = [ax - z.x0, z.x1 - ax, ay - z.y0, z.y1 - ay];
  for (let k = 0; k < 4; k++) {
    if (Math.abs(p[k]!) < 1e-12) { if (q[k]! <= 0) return false; continue; }
    const r = q[k]! / p[k]!;
    if (p[k]! < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return t1 - t0 > 1e-9;
}
const inside = (x: number, y: number, z: Zone) => x > z.x0 && x < z.x1 && y > z.y0 && y < z.y1;

/** Shortest path from a to b around the zones (visibility graph over the zone corners). */
export function routeAround(ax: number, ay: number, bx: number, by: number, zones: Zone[], margin = 1): Array<[number, number]> | null {
  const active = zones.filter((z) => !inside(ax, ay, z) && !inside(bx, by, z));
  if (!active.some((z) => segHitsBox(ax, ay, bx, by, z))) return null;
  const nodes: Array<[number, number]> = [[ax, ay], [bx, by]];
  for (const z of active) {
    const m = margin;
    nodes.push([z.x0 - m, z.y0 - m], [z.x1 + m, z.y0 - m], [z.x1 + m, z.y1 + m], [z.x0 - m, z.y1 + m]);
  }
  const free = (i: number, j: number) => !active.some((z) => segHitsBox(nodes[i]![0], nodes[i]![1], nodes[j]![0], nodes[j]![1], z));
  const N = nodes.length;
  const dist = new Array(N).fill(Infinity), prev = new Array(N).fill(-1), done = new Array(N).fill(false);
  dist[0] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < N; i++) if (!done[i] && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0 || dist[u] === Infinity) break;
    if (u === 1) break;
    done[u] = true;
    for (let v = 0; v < N; v++) {
      if (done[v] || v === u) continue;
      const d = dist[u] + Math.hypot(nodes[u]![0] - nodes[v]![0], nodes[u]![1] - nodes[v]![1]);
      if (d < dist[v] && free(u, v)) { dist[v] = d; prev[v] = u; }
    }
  }
  if (dist[1] === Infinity) return null;
  const path: Array<[number, number]> = [];
  for (let v = prev[1]; v > 0; v = prev[v]) path.unshift(nodes[v]!);
  return path;
}

/** Re-routes travel moves around the no-travel zones (boxes in G-code coordinates). */
export function noTravelPass(text: string, zones: Zone[]): { text: string; rerouted: number } {
  if (!zones.length) return { text, rerouted: 0 };
  const lines = text.split('\n');
  const out: string[] = [];
  let cur: Pos = { x: 0, y: 0, z: 0 };
  let started = false;
  let rerouted = 0;
  for (const line of lines) {
    if (line.startsWith(';LAYER:')) started = true;
    const m = parseMove(line);
    if (!m) { out.push(line); continue; }
    const nz = m.z ?? cur.z;
    const travel = isXY(m) && (m.e === undefined || m.e === 0);
    if (started && travel) {
      const bx = m.x ?? cur.x, by = m.y ?? cur.y;
      const z = Math.max(cur.z, nz);
      const zs = zones.filter((q) => z >= q.z0 - 1e-6 && z <= q.z1 + 1e-6);
      const path = zs.length ? routeAround(cur.x, cur.y, bx, by, zs) : null;
      if (path && path.length) {
        rerouted++;
        path.forEach(([x, y], k) => out.push(fmtMove({ cmd: m.cmd, f: k === 0 ? m.f : undefined, x, y, z: k === 0 ? m.z : undefined, rest: [], comment: k === 0 ? '; around a no-travel zone' : '' })));
        out.push(fmtMove({ ...m, z: undefined, f: undefined }));
        cur = { x: bx, y: by, z: nz };
        continue;
      }
    }
    cur = { x: m.x ?? cur.x, y: m.y ?? cur.y, z: nz };
    out.push(line);
  }
  return { text: out.join('\n'), rerouted };
}

// ---------------------------------------------------------------- vase from layer N

/** Retraction state and E position at a line index (absolute or relative E). */
function eStateAt(lines: string[], end: number): { abs: boolean; e: number; retracted: number } {
  let abs = true, e = 0, retracted = 0;
  for (let i = 0; i < end; i++) {
    const t = lines[i]!;
    if (/^M82\b/.test(t) || /^G90\b/.test(t)) abs = true;
    else if (/^M83\b/.test(t) || /^G91\b/.test(t)) abs = false;
    else if (/^G92\b/.test(t)) { const m = /\bE(-?[\d.]+)/.exec(t.split(';')[0]!); if (m) e = +m[1]!; }
    else {
      const m = parseMove(t);
      if (m && m.e !== undefined) {
        const d = abs ? m.e - e : m.e;
        e = abs ? m.e : e + m.e;
        if (!isXY(m)) retracted = d < 0 ? retracted - d : Math.max(0, retracted - d);
      }
    }
  }
  return { abs, e, retracted };
}

/**
 * Stitches two slices of the same plate: layers below `layer` from the normal
 * slice, the rest from the spiral-vase slice (same layer heights). The E axis is
 * re-based at the joint and the retraction states are matched.
 */
export function stitchAtLayer(normal: string, vase: string, layer: number): string {
  const a = normal.split('\n'), b = vase.split('\n');
  const ia = a.findIndex((l) => l.startsWith(`;LAYER:${layer}`) && l.trim() === `;LAYER:${layer}`);
  const ib = b.findIndex((l) => l.trim() === `;LAYER:${layer}`);
  if (ia < 0 || ib < 0) return normal;
  const sa = eStateAt(a, ia), sb = eStateAt(b, ib);
  const joint: string[] = [`; ---- spiral vase from layer ${layer + 1} (Mesh Studio: normal layers below, spiral above)`];
  joint.push(sb.abs ? 'M82' : 'M83');
  const diff = sb.retracted - sa.retracted;
  if (Math.abs(diff) > 1e-4) {
    joint.push('M83', `G1 E${n5(-diff)} F1800 ; match the retraction state`, sb.abs ? 'M82' : 'M83');
  }
  if (sb.abs) joint.push(`G92 E${n5(sb.e)}`);
  return [...a.slice(0, ia), ...joint, ...b.slice(ib)].join('\n');
}

// ---------------------------------------------------------------- resume from layer

export interface ResumeOptions {
  layer: number;
  bed: number;
  nozzle: number;
  /** Home Z as well (only when the printer can home Z without hitting the print). */
  homeZ: boolean;
  /** Raise this much above the resume height before moving in XY. */
  clearance: number;
  firmware?: string;
}

/**
 * G-code that continues a failed print at a layer: heat up, home X/Y only,
 * tell the printer where Z is (or home it), restore fan and extrusion state,
 * then print from that layer on. Earlier layers are skipped.
 */
export function resumeGcode(full: string, o: ResumeOptions): { text: string; z: number } {
  const lines = full.split('\n');
  const idx = lines.findIndex((l) => l.trim() === `;LAYER:${o.layer}`);
  if (idx < 0) throw new Error(`Layer ${o.layer + 1} is not in this G-code.`);
  // state just before the layer
  let abs = true, e = 0, fan = 0, z = 0, lastTool = -1, f = 1800, printedZ = 0;
  for (let i = 0; i < idx; i++) {
    const t = lines[i]!;
    if (/^M82\b/.test(t) || /^G90\b/.test(t)) abs = true;
    else if (/^M83\b/.test(t) || /^G91\b/.test(t)) abs = false;
    else if (/^G92\b/.test(t)) { const m = /\bE(-?[\d.]+)/.exec(t.split(';')[0]!); if (m) e = +m[1]!; }
    else if (/^M106\b/.test(t)) { const m = /S([\d.]+)/.exec(t); fan = m ? +m[1]! : 255; }
    else if (/^M107\b/.test(t)) fan = 0;
    else if (/^T\d+/.test(t)) lastTool = parseInt(t.slice(1), 10);
    else {
      const m = parseMove(t);
      if (m) {
        if (m.z !== undefined) z = m.z;
        if (m.f !== undefined) f = m.f;
        if (m.e !== undefined) {
          const d = abs ? m.e - e : m.e;
          e = abs ? m.e : e + m.e;
          if (d > 0 && isXY(m)) printedZ = z;
        }
      }
    }
  }
  // the layer's own height (first Z in it)
  let layerZ = z;
  for (let i = idx; i < lines.length; i++) {
    const m = parseMove(lines[i]!);
    if (m?.z !== undefined) { layerZ = m.z; break; }
  }
  const below = printedZ; // top of the last finished layer (where it last extruded)
  const head = lines.slice(0, 40).filter((l) => l.startsWith(';') && !/^;(LAYER|TYPE)/.test(l) && !/thumbnail/.test(l)).slice(0, 12);
  const pre: string[] = [
    `; Mesh Studio: resume print at layer ${o.layer + 1} (Z ${layerZ.toFixed(3)} mm)`,
    '; Earlier layers are skipped. Before starting: the part must still be on the plate and the nozzle',
    o.homeZ ? '; above it (this file homes Z).' : `; must NOT be lowered: Z is set to ${(below + o.clearance).toFixed(2)} mm (the print height plus clearance) without homing.`,
    ...head,
    'M107',
    `M140 S${o.bed}`,
    `M104 S${o.nozzle}`,
    `M190 S${o.bed}`,
    `M109 S${o.nozzle}`,
    'G90',
    ...(o.homeZ ? ['G28', `G1 Z${n3(below + o.clearance)} F600`] : [`G92 Z${n3(below + o.clearance)} ; the nozzle is this high above the plate now`, o.firmware === 'klipper' ? 'SET_KINEMATIC_POSITION Z=' + n3(below + o.clearance) : '; (Klipper users: SET_KINEMATIC_POSITION is used instead of G92 when the firmware is Klipper)', 'G28 X Y ; home X and Y only']),
    ...(lastTool >= 0 ? [`T${lastTool}`] : []),
    abs ? 'M82' : 'M83',
    'G1 E5 F300 ; prime the nozzle',
    abs ? `G92 E${n5(e)}` : 'G92 E0',
    ...(fan > 0 ? [`M106 S${Math.round(fan)}`] : []),
    `G1 F${Math.round(Math.max(600, f))}`,
  ].filter((l) => !(o.firmware === 'klipper' && l.startsWith('G92 Z')) && !(o.firmware !== 'klipper' && l.startsWith('SET_KINEMATIC_POSITION')));
  return { text: [...pre, ...lines.slice(idx)].join('\n'), z: layerZ };
}
