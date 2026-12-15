// Non-planar top skin (and non-planar ironing), as a G-code pass after the engine's planar slice.
//
// Where the model's top surface is gently sloped (between `minAngle` and `maxAngle`), the planar
// layers of the top band (the last `layers` layers under the surface, stair-stepped) are taken out
// and replaced by `layers` continuous sheets that follow the surface: sheet k lies k layers under
// it (z = s(x, y) − k·h). The lowest sheet fills down to the planar material left below (its bead
// is thicker where the stairs were). The sheets are printed right after the last planar layer that
// reaches that surface. Points where the nozzle cone or the heater block would touch material that
// is already printed (nearby taller parts, steep neighbours) stay planar. Optional ironing follows
// the surface itself. Needs relative extrusion.
import { fmtMove, parseMove } from './passes';
import type { TopSurface } from '../extras/probe';
import { unwarpZ, type WarpField } from '../extras/warp';

export interface NonPlanarOptions {
  /** Sheets (top layers that follow the surface). */
  layers: number;
  /** Steepest surface that becomes non-planar, and the flattest (flat tops stay planar). Degrees. */
  maxAngle: number;
  minAngle: number;
  /** Nozzle cone: angle of its side from horizontal (deg), its height to the heater block, block radius (mm). */
  coneAngle: number;
  coneHeight: number;
  blockRadius: number;
  layerHeight: number;
  lineWidth: number;
  /** Top skin print speed and travel speed, mm/s. */
  speed: number;
  travelSpeed: number;
  retract: number;
  filamentDiameter: number;
  ironing: boolean;
  /** Ironing flow (fraction of a full bead) and line spacing (mm). */
  ironFlow: number;
  ironSpacing: number;
  /** Sampling grid (mm). */
  cell?: number;
}

export interface NonPlanarResult {
  text: string;
  /** Extrusion moves of the sheets whose Z changes along the move. */
  moves: number;
  sheetMoves: number;
  ironMoves: number;
  /** Planar extrusion pieces taken out of the top band. */
  removed: number;
  /** Surface cells left planar by the nozzle-cone / heater-block check. */
  clearanceSkipped: number;
  regions: number;
  /** Steepest step between consecutive sheet points (deg). */
  steepest: number;
}

interface LayerInfo { line: number; end: number; z: number }

const DEG = Math.PI / 180;

/** Layers of Cura-style G-code: the ;LAYER: line, the line that ends it, and its print height. */
function layersOf(lines: string[]): LayerInfo[] {
  const out: LayerInfo[] = [];
  let z = 0, cur: LayerInfo | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.startsWith(';LAYER:')) {
      if (cur) { cur.end = i; out.push(cur); }
      cur = { line: i, end: lines.length, z: NaN };
      continue;
    }
    const m = l.charCodeAt(0) === 71 ? parseMove(l) : null;
    if (!m) continue;
    if (m.z !== undefined) z = m.z;
    if (cur && Number.isNaN(cur.z) && m.e !== undefined && m.e > 0 && (m.x !== undefined || m.y !== undefined)) cur.z = z;
  }
  if (cur) out.push(cur);
  // the end of the last layer is where the end G-code starts (after its last move)
  const last = out[out.length - 1];
  if (last) {
    let e = last.line;
    for (let i = last.line; i < lines.length; i++) {
      if (/^;(TIME_ELAPSED|End of Gcode)/.test(lines[i]!)) { e = i; break; }
      const m = lines[i]!.charCodeAt(0) === 71 ? parseMove(lines[i]!) : null;
      if (m && m.e !== undefined && m.e > 0) e = i + 1;
    }
    last.end = e;
  }
  for (const L of out) if (Number.isNaN(L.z)) L.z = -1;
  return out;
}

export function nonPlanarPass(text: string, surf: TopSurface, o: NonPlanarOptions): NonPlanarResult {
  const lines = text.split('\n');
  const layers = layersOf(lines);
  const res: NonPlanarResult = { text, moves: 0, sheetMoves: 0, ironMoves: 0, removed: 0, clearanceSkipped: 0, regions: 0, steepest: 0 };
  const h = o.layerHeight, N = Math.max(1, Math.round(o.layers));
  const zs = layers.map((L) => L.z).filter((z) => z > 0);
  if (zs.length < N + 2) return res;
  // extent of the printed area
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of lines) {
    const m = l.charCodeAt(0) === 71 ? parseMove(l) : null;
    if (!m || m.e === undefined || m.e <= 0 || m.x === undefined || m.y === undefined) continue;
    x0 = Math.min(x0, m.x); x1 = Math.max(x1, m.x); y0 = Math.min(y0, m.y); y1 = Math.max(y1, m.y);
  }
  if (!Number.isFinite(x0)) return res;
  const g = o.cell ?? 0.5;
  const pad = o.blockRadius + 2;
  const gx0 = x0 - pad, gy0 = y0 - pad;
  const nx = Math.ceil((x1 - x0 + 2 * pad) / g) + 1, ny = Math.ceil((y1 - y0 + 2 * pad) / g) + 1;
  if (nx * ny > 4_000_000) return res;
  const S = new Float32Array(nx * ny).fill(NaN), NZ = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const r = surf(gx0 + i * g, gy0 + j * g);
    if (r) { S[j * nx + i] = r.z; NZ[j * nx + i] = r.nz; }
  }
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= nx || j >= ny ? NaN : S[j * nx + i]!);
  const minTop = zs[0]! + N * h;
  const tanMax = Math.tan(o.maxAngle * DEG), cosMax = Math.cos(o.maxAngle * DEG), cosMin = Math.cos(o.minAngle * DEG);
  // candidate cells: gentle, non-flat top surface, high enough, no step to a neighbour
  const R = new Uint8Array(nx * ny);
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const c = j * nx + i, s = S[c]!;
    if (Number.isNaN(s) || s < minTop) continue;
    const nz = NZ[c]!;
    if (nz < cosMax - 1e-9 || nz > cosMin) continue;
    let ok = true;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
      const t = at(i + di, j + dj);
      if (Number.isNaN(t) || Math.abs(t - s) > tanMax * g * Math.hypot(di, dj) + 1e-4) { ok = false; break; }
    }
    if (ok) R[c] = 1;
  }
  // connected regions (4-neighbourhood), small ones dropped
  const comp = new Int32Array(nx * ny).fill(-1);
  const label = () => {
    comp.fill(-1);
    const sizes: number[] = [];
    for (let c = 0; c < nx * ny; c++) {
      if (!R[c] || comp[c]! >= 0) continue;
      const id = sizes.length;
      const st = [c];
      comp[c] = id;
      let n = 0;
      while (st.length) {
        const q = st.pop()!;
        n++;
        const i = q % nx, j = (q - i) / nx;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
          const k = jj * nx + ii;
          if (R[k] && comp[k]! < 0) { comp[k] = id; st.push(k); }
        }
      }
      sizes.push(n);
    }
    return sizes;
  };
  // height of the printed parts when the sheets are made: each region is inserted once the planar print passed its top
  const tanCone = Math.tan(o.coneAngle * DEG);
  const tip = Math.min(0.5, o.lineWidth);
  const allow = (d: number) => (d > o.blockRadius ? Infinity : d <= tip ? 0 : Math.min(o.coneHeight, (d - tip) * tanCone));
  const rad = Math.ceil(o.blockRadius / g);
  for (let pass = 0; pass < 3; pass++) {
    const sizes = label();
    const top = sizes.map(() => -Infinity);
    for (let c = 0; c < nx * ny; c++) if (comp[c]! >= 0) top[comp[c]!] = Math.max(top[comp[c]!]!, S[c]!);
    let dropped = 0;
    const kill: number[] = [];
    for (let c = 0; c < nx * ny; c++) {
      const id = comp[c]!;
      if (id < 0) continue;
      if (sizes[id]! * g * g < 4) { kill.push(c); continue; }
      const zins = top[id]! + h;
      const i = c % nx, j = (c - i) / nx;
      const zp = S[c]! - (N - 1) * h;
      let bad = false;
      for (let dj = -rad; dj <= rad && !bad; dj++) for (let di = -rad; di <= rad; di++) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
        const q = jj * nx + ii;
        const sq = S[q]!;
        if (Number.isNaN(sq)) continue;
        // in a region: that region's sheets (same depth); elsewhere: planar material up to the insertion height
        const H = comp[q]! >= 0 ? sq - (N - 1) * h : Math.min(sq, zins);
        const rise = H - zp;
        if (rise <= 1e-3) continue;
        if (rise > allow(Math.hypot(di, dj) * g)) { bad = true; break; }
      }
      if (bad) { kill.push(c); dropped++; }
    }
    for (const c of kill) R[c] = 0;
    res.clearanceSkipped += dropped;
    if (!kill.length) break;
  }
  const sizes = label();
  if (!sizes.length) return res;
  const inR = (x: number, y: number): number => {
    const i = Math.round((x - gx0) / g), j = Math.round((y - gy0) / g);
    if (i < 0 || j < 0 || i >= nx || j >= ny) return -1;
    return comp[j * nx + i]!;
  };
  const sAt = (x: number, y: number) => {
    // bilinear surface height between grid samples
    const fx = (x - gx0) / g, fy = (y - gy0) / g;
    const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
    const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), d = at(i + 1, j + 1);
    if ([a, b, c, d].some(Number.isNaN)) return at(Math.round(fx), Math.round(fy));
    return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
  };
  // top of the planar material that stays under a point (the highest layer below the band)
  const sortedZ = [...zs].sort((a, b) => a - b);
  const planarTop = (s: number) => {
    const lim = s - N * h + 1e-3;
    let lo = -1;
    for (const z of sortedZ) if (z <= lim) lo = z; else break;
    return lo < 0 ? 0 : lo;
  };
  // ---------------------------------------------------------------- 1. take the top band out of the planar layers
  const REMOVE = new Set(['WALL-OUTER', 'WALL-INNER', 'SKIN', 'FILL', 'BRIDGE']);
  const out: string[] = [];
  const regionTop = sizes.map(() => -Infinity);
  for (let c = 0; c < nx * ny; c++) if (comp[c]! >= 0) regionTop[comp[c]!] = Math.max(regionTop[comp[c]!]!, S[c]!);
  // where each region's sheets go: after the last layer at or below its top + one layer
  const insertAfter = new Map<number, number[]>();
  regionTop.forEach((t, id) => {
    let k = -1;
    layers.forEach((L, li) => { if (L.z > 0 && L.z <= t + h + 1e-6) k = li; });
    if (k < 0) return;
    const list = insertAfter.get(k) ?? [];
    list.push(id);
    insertAfter.set(k, list);
  });
  const filArea = Math.PI * (o.filamentDiameter / 2) ** 2;
  let type = '';
  let cx = 0, cy = 0, cz = 0, lastF = 1800, retracted = 0;
  let layerIdx = -1, layerZ = 0;
  const endOfLayer = new Map<number, number>();
  layers.forEach((L, li) => endOfLayer.set(L.end, li));
  const piece = Math.max(0.2, g * 0.8);
  for (let li = 0; li <= lines.length; li++) {
    // sheets go right before the line that ends their layer
    const ended = endOfLayer.get(li);
    if (ended !== undefined && insertAfter.has(ended)) {
      for (const id of insertAfter.get(ended)!) {
        const block = sheets(id);
        out.push(...block);
      }
    }
    if (li === lines.length) break;
    const line = lines[li]!;
    if (line.startsWith(';LAYER:')) { layerIdx = layers.findIndex((L) => L.line === li); layerZ = layers[layerIdx]?.z ?? layerZ; out.push(line); continue; }
    if (line.startsWith(';TYPE:')) { type = line.slice(6).trim(); out.push(line); continue; }
    const m = line.charCodeAt(0) === 71 ? parseMove(line) : null;
    if (!m) { out.push(line); continue; }
    if (m.f !== undefined) lastF = m.f;
    const nxp = m.x ?? cx, nyp = m.y ?? cy;
    if (m.z !== undefined) cz = m.z;
    const xy = m.x !== undefined || m.y !== undefined;
    if (!xy && m.e !== undefined) retracted = Math.max(0, retracted - m.e);
    const extr = xy && m.e !== undefined && m.e > 0;
    if (extr && REMOVE.has(type) && layerIdx >= 0 && layerZ > 0) {
      const len = Math.hypot(nxp - cx, nyp - cy);
      const n = Math.max(1, Math.ceil(len / piece));
      const keep: boolean[] = [];
      let anyCut = false;
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        const px = cx + (nxp - cx) * t, py = cy + (nyp - cy) * t;
        const id = inR(px, py);
        const cut = id >= 0 && layerZ > sAt(px, py) - N * h + 1e-3;
        keep.push(!cut);
        if (cut) anyCut = true;
      }
      if (anyCut) {
        // kept pieces print, cut pieces become travel (runs merged)
        let k = 0;
        let first = true;
        while (k < n) {
          const kk = keep[k]!;
          let e = k;
          while (e + 1 < n && keep[e + 1] === kk) e++;
          const tx = cx + ((nxp - cx) * (e + 1)) / n, ty = cy + ((nyp - cy) * (e + 1)) / n;
          if (kk) out.push(fmtMove({ cmd: 'G1', f: first ? m.f : undefined, x: tx, y: ty, e: (m.e! * (e - k + 1)) / n, rest: [], comment: '' }));
          else { out.push(fmtMove({ cmd: 'G0', x: tx, y: ty, rest: [], comment: '; non-planar band' })); res.removed += e - k + 1; }
          first = false;
          k = e + 1;
        }
        if (m.f !== undefined) out.push(`G1 F${Math.round(m.f)}`);
        cx = nxp; cy = nyp;
        continue;
      }
    }
    out.push(line);
    cx = nxp; cy = nyp;
  }
  res.regions = sizes.filter((s) => s * g * g >= 4).length;
  res.text = out.join('\n');
  return res;

  /** The sheets (and ironing) of one region, as G-code lines. */
  function sheets(id: number): string[] {
    const b: string[] = [];
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (let c = 0; c < nx * ny; c++) {
      if (comp[c] !== id) continue;
      const i = c % nx, j = (c - i) / nx;
      const x = gx0 + i * g, y = gy0 + j * g;
      bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y);
    }
    if (!Number.isFinite(bx0)) return b;
    const zSafe = regionTop[id]! + h + 1;
    const fSkin = Math.round(o.speed * 60), fTravel = Math.round(o.travelSpeed * 60);
    let px = cx, py = cy, pz = cz;
    b.push(`; ---- non-planar top skin: region ${id + 1}, ${N} sheets following the surface (Mesh Studio)`);
    // the engine may have left the filament retracted
    if (retracted > 0) b.push(`G1 F2400 E${(+retracted.toFixed(5))} ; restore the engine's retraction`);
    b.push(`G1 F2400 E${-o.retract} ; retract`, `G0 F${fTravel} Z${zSafe.toFixed(3)}`);
    pz = zSafe;
    const passes: Array<{ k: number; angle: number; spacing: number; iron: boolean }> = [];
    for (let k = N - 1; k >= 0; k--) passes.push({ k, angle: (k % 2 === 0 ? 45 : -45) * DEG, spacing: o.lineWidth, iron: false });
    if (o.ironing) passes.push({ k: 0, angle: 0, spacing: o.ironSpacing, iron: true });
    for (const ps of passes) {
      b.push(ps.iron ? ';TYPE:IRONING' : ';TYPE:SKIN', ps.iron ? '; non-planar ironing (follows the surface)' : `; non-planar sheet ${N - ps.k} of ${N} (${ps.k} layer${ps.k === 1 ? '' : 's'} under the surface)`);
      const ux = Math.cos(ps.angle), uy = Math.sin(ps.angle), vx = -uy, vy = ux;
      // project the region's box on the line normal to get the line range
      const corners: Array<[number, number]> = [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]];
      const vs = corners.map(([x, y]) => x * vx + y * vy), us = corners.map(([x, y]) => x * ux + y * uy);
      const v0 = Math.min(...vs), v1 = Math.max(...vs), u0 = Math.min(...us) - g, u1 = Math.max(...us) + g;
      const step = 0.4;
      let flip = false;
      for (let v = v0 + ps.spacing / 2; v <= v1; v += ps.spacing) {
        // sample along the line, keep runs inside the region and within the angle limit
        const pts: Array<[number, number, number]> = [];
        const runs: Array<Array<[number, number, number]>> = [];
        const flush = () => { if (pts.length >= 2) runs.push(pts.splice(0)); else pts.length = 0; };
        for (let u = u0; u <= u1; u += step) {
          const x = u * ux + v * vx, y = u * uy + v * vy;
          if (inR(x, y) !== id) { flush(); continue; }
          const s = sAt(x, y);
          const z = ps.iron ? s : s - ps.k * h;
          const prev = pts[pts.length - 1];
          if (prev && Math.atan2(Math.abs(z - prev[2]), Math.hypot(x - prev[0], y - prev[1])) > o.maxAngle * DEG) flush();
          pts.push([x, y, z]);
        }
        flush();
        if (flip) { runs.reverse(); runs.forEach((r) => r.reverse()); }
        flip = !flip;
        for (const run of runs) {
          const [sx, sy, sz] = run[0]!;
          const near = Math.hypot(sx - px, sy - py) < 2 * ps.spacing + 0.5 && Math.abs(sz - pz) < 1;
          if (near) {
            b.push(fmtMove({ cmd: 'G0', f: fTravel, x: sx, y: sy, z: Math.max(pz, sz) + 0.2, rest: [], comment: '' }));
            b.push(fmtMove({ cmd: 'G1', z: sz, rest: [], comment: '' }));
          } else {
            b.push(`G1 F2400 E${-o.retract}`);
            if (pz < zSafe) b.push(`G0 F${fTravel} Z${zSafe.toFixed(3)}`);
            b.push(fmtMove({ cmd: 'G0', f: fTravel, x: sx, y: sy, rest: [], comment: '' }), fmtMove({ cmd: 'G1', z: sz, rest: [], comment: '' }), `G1 F2400 E${o.retract}`);
          }
          let first = true;
          for (let q = 1; q < run.length; q++) {
            const [ax, ay, az] = run[q - 1]!, [x, y, z] = run[q]!;
            const len = Math.hypot(x - ax, y - ay, z - az);
            let bead: number;
            if (ps.iron) bead = h * o.ironFlow * (ps.spacing / o.lineWidth);
            else if (ps.k === N - 1) bead = Math.min(2.5 * h, Math.max(0.5 * h, z - planarTop(sAt((ax + x) / 2, (ay + y) / 2))));
            else bead = h;
            const w = ps.iron ? o.lineWidth : o.lineWidth;
            const e = (bead * w * len) / filArea;
            b.push(fmtMove({ cmd: 'G1', f: first ? (ps.iron ? Math.round(fSkin * 0.66) : fSkin) : undefined, x, y, z: Math.abs(z - az) > 1e-4 ? z : undefined, e, rest: [], comment: '' }));
            first = false;
            const dz = Math.abs(z - az), dxy = Math.hypot(x - ax, y - ay);
            res.steepest = Math.max(res.steepest, Math.atan2(dz, dxy) / DEG);
            if (ps.iron) res.ironMoves++;
            else { res.sheetMoves++; if (dz > 1e-4) res.moves++; }
          }
          px = run[run.length - 1]![0]; py = run[run.length - 1]![1]; pz = run[run.length - 1]![2];
        }
      }
    }
    b.push(`G1 F2400 E${-o.retract}`, `G0 F${fTravel} Z${zSafe.toFixed(3)}`, `G1 F2400 E${o.retract}`);
    if (retracted > 0) b.push(`G1 F2400 E${-(+retracted.toFixed(5))} ; back to the engine's retraction`);
    b.push(`G1 F${Math.round(lastF)}`, '; ---- end of non-planar top skin');
    cx = px; cy = py; cz = zSafe;
    return b;
  }
}

// ---------------------------------------------------------------- non-planar mesh warp (3-axis)

export interface WarpSurfaceResult { text: string; moves: number; steepest: number }

/**
 * Maps the flat-layer G-code CuraEngine produced for a Z-warped mesh back to real space: every
 * extrusion and travel point gets its real Z from `unwarpZ(field, x, y, engineZ)`, long moves are
 * split every `step` mm so the curve is followed, and extrusion is scaled by the real local layer
 * thickness (the gap between this point's real Z and the real Z of the layer below it, divided by
 * the engine's flat layer height). Needs relative extrusion.
 */
export function warpSurfacePass(text: string, field: WarpField, layerHeight: number, step = 1.2): WarpSurfaceResult {
  const lines = text.split('\n');
  const out: string[] = [];
  let cx = 0, cy = 0, engineZ = 0, nozzleZ = 0;
  let moves = 0, steepest = 0;
  for (const raw of lines) {
    const m = parseMove(raw);
    if (!m) { out.push(raw); continue; }
    const hasXY = m.x !== undefined || m.y !== undefined;
    const nx = m.x ?? cx, ny = m.y ?? cy;
    if (m.z !== undefined) engineZ = m.z;
    if (engineZ <= 1e-6) { out.push(raw); cx = nx; cy = ny; continue; } // first layer: unwarped (flat)
    if (!hasXY) {
      // Z-only move (hop / settle): map the stated Z through the field at the current XY
      if (m.z !== undefined) {
        const z = unwarpZ(field, cx, cy, m.z);
        if (Math.abs(z - nozzleZ) > 1e-4) { out.push(fmtMove({ ...m, z })); nozzleZ = z; } else out.push(fmtMove({ ...m, z: undefined }));
        continue;
      }
      out.push(raw);
      continue;
    }
    const extr = m.e !== undefined && m.e > 0;
    const len = Math.hypot(nx - cx, ny - cy);
    const n = Math.max(1, Math.ceil(len / step));
    let px = cx, py = cy;
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const x = cx + (nx - cx) * t, y = cy + (ny - cy) * t;
      const z = unwarpZ(field, x, y, engineZ);
      let e: number | undefined;
      if (extr) {
        const below = unwarpZ(field, x, y, Math.max(0, engineZ - layerHeight));
        const thickness = Math.max(0.01 * layerHeight, z - below);
        e = (m.e! / n) * (thickness / layerHeight);
      } else if (m.e !== undefined) e = m.e / n; // retraction-ish, split evenly
      const last = k === n;
      out.push(fmtMove({ cmd: m.cmd, f: k === 1 ? m.f : undefined, x, y, z: Math.abs(z - nozzleZ) > 1e-4 ? z : undefined, e, rest: last ? m.rest : [], comment: last ? m.comment : '' }));
      const dz = Math.abs(z - nozzleZ), dxy = Math.hypot(x - px, y - py);
      if (dxy > 1e-6) steepest = Math.max(steepest, (Math.atan2(dz, dxy) * 180) / Math.PI);
      if (dz > 1e-4) moves++;
      nozzleZ = z;
      px = x; py = y;
    }
    cx = nx; cy = ny;
  }
  return { text: out.join('\n'), moves, steepest };
}
