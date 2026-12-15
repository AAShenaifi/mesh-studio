// Thermal / fan helper (an approximation of the "thermal modelling" request on the Prusa forum).
// Each layer gets a cooling value from what is printed in it:
//  * its print time t (moves at their feed rates) against the minimum layer time T: a layer that
//    takes less than 2·T has had little time to cool, `short = clamp((2T − t) / T, 0, 1)`;
//  * its printed area A (extruded line length × line width) against a reference area A₀: small
//    cross-sections hold little heat, `small = clamp(1 − A / A₀, 0, 1)`;
//  * its overhang fraction o: the share of extrusion length (sampled every ~0.5 mm) that has no
//    material of the layer below within half a line width; bridges and overhangs need more air,
//    `over = clamp(o · gain, 0, 1)`.
// fan = fanMin + (fanMax − fanMin) · max(short, small, over); the first `firstLayers` layers get no fan.
// Layers shorter than T are slowed down (extrusion feed × t / T, never below minSpeed), like a
// slicer's "minimum layer time". The table is applied by replacing the engine's M106 / M107.
// Needs relative extrusion (run toRelativeE first).
import { parseMove } from './passes';

export interface ThermalOptions {
  minLayerTime: number;
  /** mm/s */
  minSpeed: number;
  /** Percent. */
  fanMin: number;
  fanMax: number;
  overhangGain: number;
  areaRef: number;
  firstLayers: number;
  filamentDiameter: number;
  /** Bambu firmware addresses the part fan as P1. */
  fanPrefix?: string;
}

export interface ThermalLayer {
  layer: number;
  z: number;
  /** Printed area, mm². */
  area: number;
  /** Print time before / after the slow-down, s. */
  time: number;
  slowTime: number;
  /** Unsupported share of the extrusion length (0..1). */
  overhang: number;
  /** Part fan, percent (0..100). */
  fan: number;
  /** Feed factor (1 = unchanged). */
  slow: number;
}

interface Seg { x0: number; y0: number; x1: number; y1: number; w: number; len: number; f: number; shell: boolean }

/** Line types whose support is checked (sparse infill crossing sparse infill is not an overhang). */
const SHELL = new Set(['WALL-OUTER', 'WALL-INNER', 'SKIN', 'BRIDGE']);

const CELL = 0.4;

class Raster {
  private cells = new Set<number>();
  add(x: number, y: number, r: number) {
    const i0 = Math.floor((x - r) / CELL), i1 = Math.floor((x + r) / CELL), j0 = Math.floor((y - r) / CELL), j1 = Math.floor((y + r) / CELL);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.cells.add((j + 32768) * 65536 + (i + 32768));
  }
  has(x: number, y: number) {
    return this.cells.has((Math.floor(y / CELL) + 32768) * 65536 + (Math.floor(x / CELL) + 32768));
  }
  get size() { return this.cells.size; }
}

/** Layers of the G-code (from ;LAYER: lines) with their extrusion segments and travel time. */
function readLayers(lines: string[], filArea: number) {
  const out: Array<{ line: number; z: number; segs: Seg[]; travel: number }> = [];
  let x = 0, y = 0, z = 0, f = 1800;
  let cur: (typeof out)[number] | null = null;
  let type = '';
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.startsWith(';TYPE:')) { type = l.slice(6).trim(); continue; }
    if (l.startsWith(';LAYER:')) {
      cur = { line: i, z: NaN, segs: [], travel: 0 };
      out.push(cur);
      continue;
    }
    if (l.charCodeAt(0) !== 71) continue;
    const m = parseMove(l);
    if (!m) continue;
    if (m.f !== undefined) f = m.f;
    const nx = m.x ?? x, ny = m.y ?? y, nz = m.z ?? z;
    const len = Math.hypot(nx - x, ny - y);
    if (cur && len > 0) {
      if (m.e !== undefined && m.e > 0) {
        if (Number.isNaN(cur.z)) cur.z = nz;
        cur.segs.push({ x0: x, y0: y, x1: nx, y1: ny, len, f, w: 0, shell: SHELL.has(type) });
        const s = cur.segs[cur.segs.length - 1]!;
        s.w = (m.e * filArea) / len; // area per mm (w·h): the width follows from the layer height later
      } else cur.travel += len / Math.max(1, f / 60);
    }
    x = nx; y = ny; z = nz;
  }
  return out;
}

/** The per-layer cooling table. */
export function computeThermal(text: string, o: ThermalOptions): ThermalLayer[] {
  const lines = text.split('\n');
  const filArea = Math.PI * (o.filamentDiameter / 2) ** 2;
  const layers = readLayers(lines, filArea);
  const out: ThermalLayer[] = [];
  let below: Raster | null = null;
  let prevZ = 0, objLayer = -1;
  layers.forEach((L, k) => {
    const z = Number.isNaN(L.z) ? prevZ : L.z;
    // one-at-a-time printing starts the next object back at the bottom
    if (z < prevZ - 1e-6) { below = null; objLayer = -1; prevZ = 0; }
    objLayer++;
    const h = Math.max(0.04, objLayer === 0 ? z : z - prevZ || 0.2);
    let area = 0, time = L.travel, len = 0, shellLen = 0, unsupported = 0;
    const here = new Raster();
    for (const s of L.segs) {
      const w = Math.min(3, Math.max(0.1, s.w / h));
      area += s.len * w;
      time += s.len / Math.max(1, s.f / 60);
      len += s.len;
      if (s.shell) shellLen += s.len;
      const n = Math.max(1, Math.ceil(s.len / 0.5));
      for (let q = 0; q <= n; q++) {
        const t = q / n;
        const px = s.x0 + (s.x1 - s.x0) * t, py = s.y0 + (s.y1 - s.y0) * t;
        here.add(px, py, w / 2 + 0.3);
        if (below && s.shell && q < n && !below.has(s.x0 + (s.x1 - s.x0) * ((q + 0.5) / n), s.y0 + (s.y1 - s.y0) * ((q + 0.5) / n))) unsupported += s.len / n;
      }
    }
    const overhang = below && shellLen > 0 ? unsupported / shellLen : 0;
    const T = Math.max(0, o.minLayerTime);
    const short = T > 0 ? Math.min(1, Math.max(0, (2 * T - time) / T)) : 0;
    const small = o.areaRef > 0 && len > 0 ? Math.min(1, Math.max(0, 1 - area / o.areaRef)) : 0;
    const over = Math.min(1, Math.max(0, overhang * o.overhangGain));
    let fan = o.fanMin + (o.fanMax - o.fanMin) * Math.max(short, small, over);
    if (objLayer < o.firstLayers || !L.segs.length) fan = 0;
    fan = Math.round(Math.min(100, Math.max(0, fan)));
    // slow down short layers; extrusion time scales with 1 / factor, travel stays
    const printT = time - L.travel;
    let slow = 1;
    if (T > 0 && time < T && printT > 0) slow = Math.max(0.05, printT / Math.max(1e-6, T - L.travel));
    slow = Math.min(1, slow);
    let slowTime = L.travel;
    for (const s of L.segs) slowTime += s.len / Math.max(o.minSpeed, Math.max(1, s.f / 60) * slow);
    out.push({ layer: k, z, area, time, slowTime, overhang, fan, slow });
    // the next layer is supported by this one (grown by a line width's worth of tolerance)
    below = here;
    prevZ = z;
  });
  return out;
}

/** Writes the table into the G-code: M106 per layer (engine fan commands removed) and slower short layers. */
export function applyThermal(text: string, table: ThermalLayer[], o: Pick<ThermalOptions, 'minSpeed' | 'fanPrefix'>): { text: string; fanCommands: number; slowed: number } {
  const lines = text.split('\n');
  const out: string[] = [];
  let layer = -1, f = 1800, fanCommands = 0, slowed = 0;
  let row: ThermalLayer | undefined;
  let lastWritten = NaN;
  const P = o.fanPrefix ? `${o.fanPrefix} ` : '';
  for (const line of lines) {
    if (line.startsWith(';LAYER:')) {
      layer++;
      row = table[layer];
      out.push(line);
      if (row) {
        out.push(row.fan > 0 ? `M106 ${P}S${Math.round((row.fan / 100) * 255)} ; thermal helper: ${row.fan}% fan` : `M107${o.fanPrefix ? ` ${o.fanPrefix}` : ''} ; thermal helper: fan off`);
        fanCommands++;
        if (row.slow < 0.999) slowed++;
      }
      continue;
    }
    if (layer >= 0 && /^M10[67]\b/.test(line)) continue; // the table decides the fan from the first layer on
    if (line.charCodeAt(0) !== 71) { out.push(line); continue; }
    const m = parseMove(line);
    if (!m) { out.push(line); continue; }
    if (m.f !== undefined) f = m.f;
    if (!row || row.slow >= 0.999) {
      if (!Number.isNaN(lastWritten) && m.f === undefined) {
        // restore the engine's feed rate after a slowed line
        out.push(line.replace(/^(G[01])/, `$1 F${Math.round(f)}`));
        lastWritten = NaN;
      } else out.push(line);
      continue;
    }
    const extr = m.e !== undefined && m.e > 0 && (m.x !== undefined || m.y !== undefined);
    if (extr) {
      const nf = Math.round(Math.max(o.minSpeed * 60, f * row.slow));
      const parts = line.split(';');
      const code = parts[0]!.replace(/\sF[\d.]+/, '').replace(/^(G[01])/, `$1 F${nf}`);
      out.push(parts.length > 1 ? `${code.trimEnd()} ;${parts.slice(1).join(';')}` : code);
      lastWritten = nf;
    } else if (!Number.isNaN(lastWritten) && m.f === undefined) {
      out.push(line.replace(/^(G[01])/, `$1 F${Math.round(f)}`));
      lastWritten = NaN;
    } else out.push(line);
  }
  return { text: out.join('\n'), fanCommands, slowed };
}
