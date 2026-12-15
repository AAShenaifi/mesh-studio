// Height-range modifiers (PrusaSlicer "height range modifier" + forum requests): between two
// heights the nozzle temperature and / or part fan change, and custom G-code runs when the
// print enters and leaves the range. A layer belongs to a range when its print height z is in
// (z0, z1]. Applied after every other pass, at the ;LAYER: lines.

import { fmtMove, parseMove } from './passes';

export interface RangeSpec {
  z0: number;
  z1: number;
  temp?: number;
  /** Part fan percent (overrides the profile / thermal helper inside the range). */
  fan?: number;
  enter?: string;
  leave?: string;
  label?: string;
  /** Flow and speed inside the range (percent). Written into the moves: nothing stays changed in the printer. */
  flow?: number;
  speed?: number;
  /** Print speed (mm/s) and retraction (mm) inside the range. */
  speedAbs?: number;
  retract?: number;
}

export interface RangeEvent { layer: number; z: number; kind: 'enter' | 'leave'; range: number }

/** Print height of every ;LAYER: (first Z the layer extrudes at; travel Z when it has none). */
export function layerHeights(lines: string[]): number[] {
  const out: number[] = [];
  let z = 0, cur = -1, set = false;
  for (const l of lines) {
    if (l.startsWith(';LAYER:')) { cur = out.length; out.push(NaN); set = false; continue; }
    if (l.charCodeAt(0) !== 71) continue;
    const m = /\sZ(-?[\d.]+)/.exec(l.split(';')[0]!);
    if (m) z = +m[1]!;
    if (cur >= 0 && !set && /\sE[\d.]/.test(l) && /\s[XY]-?[\d.]/.test(l)) { out[cur] = z; set = true; }
    else if (cur >= 0 && Number.isNaN(out[cur]!) && m) out[cur] = z;
  }
  return out.map((v, i) => (Number.isNaN(v) ? out[i - 1] ?? 0 : v));
}

/**
 * Inserts the range changes. `baseTemp(tool)` is the profile temperature to go back to,
 * `tools` the extruders in use (each gets the temperature), `fanPrefix` "P1" for Bambu.
 */
export function rangePass(text: string, ranges: RangeSpec[], baseTemp: (tool: number) => number, tools: number, fanPrefix = '', baseRetract: (tool: number) => number = () => 0): { text: string; events: RangeEvent[] } {
  const lines = text.split('\n');
  const zs = layerHeights(lines);
  const inside = (z: number, r: RangeSpec) => z > Math.min(r.z0, r.z1) + 1e-6 && z <= Math.max(r.z0, r.z1) + 1e-6;
  const events: RangeEvent[] = [];
  const out: string[] = [];
  const active = ranges.map(() => false);
  let layer = -1;
  let lastFan = -1;
  let underFan = '';
  const bake = ranges.some((r) => r.flow !== undefined || r.speed !== undefined || r.speedAbs !== undefined || r.retract !== undefined);
  let cur = 0;
  let wantF: number | undefined, machineF: number | undefined, tool = 0, g91 = false, owedEngine = 0, owedReal = 0;
  const P = fanPrefix ? `${fanPrefix} ` : '';
  const temps = (t: number, why: string) => Array.from({ length: tools }, (_, i) => (tools > 1 ? `M104 T${i} S${Math.round(t)} ; ${why}` : `M104 S${Math.round(t)} ; ${why}`));
  for (const line of lines) {
    if (line.startsWith(';LAYER:')) {
      layer++;
      out.push(line);
      const z = zs[layer] ?? 0;
      ranges.forEach((r, i) => {
        const now = inside(z, r);
        if (now === active[i]) return;
        active[i] = now;
        const name = r.label ?? `height range ${i + 1} (${Math.min(r.z0, r.z1)}–${Math.max(r.z0, r.z1)} mm)`;
        events.push({ layer, z, kind: now ? 'enter' : 'leave', range: i });
        if (now) {
          out.push(`; entering ${name}`);
          if (r.temp !== undefined && r.temp > 0) out.push(...temps(r.temp, `temperature for ${name}`));
          if (r.enter?.trim()) out.push(...r.enter.trim().split('\n'));
        } else {
          out.push(`; leaving ${name}`);
          if (r.temp !== undefined && r.temp > 0) {
            for (let t = 0; t < tools; t++) {
              // another active range with a temperature wins, otherwise the profile value
              const other = ranges.find((q, j) => active[j] && q.temp);
              out.push(tools > 1 ? `M104 T${t} S${Math.round(other?.temp ?? baseTemp(t))} ; back from ${name}` : `M104 S${Math.round(other?.temp ?? baseTemp(t))} ; back from ${name}`);
            }
          }
          if (r.leave?.trim()) out.push(...r.leave.trim().split('\n'));
        }
      });
      const fanR = ranges.find((r, i) => active[i] && r.fan !== undefined);
      if (fanR) {
        const v = Math.round((Math.max(0, Math.min(100, fanR.fan!)) / 100) * 255);
        out.push(v > 0 ? `M106 ${P}S${v} ; fan for the height range` : `M107${fanPrefix ? ` ${fanPrefix}` : ''} ; fan off for the height range`);
        lastFan = v;
      } else {
        // back to what the engine / thermal helper asked for last
        if (lastFan >= 0 && underFan) out.push(`${underFan.split(';')[0]!.trim()} ; fan after the height range`);
        lastFan = -1;
      }
      continue;
    }
    // tool changes and preheating set the profile temperature again: inside a range it is the range's
    const hot = layer >= 0 ? /^(M10[49]\b(?: T(\d+))?) S([\d.]+)/.exec(line) : null;
    if (hot) {
      const t = ranges.find((q, i) => active[i] && q.temp)?.temp;
      if (t && Math.abs(+hot[3]! - baseTemp(hot[2] !== undefined ? +hot[2] : cur)) <= 15) { out.push(`${hot[1]} S${Math.round(t)}`); continue; }
    }
    const sw = /^T(\d+)/.exec(line);
    if (sw) cur = +sw[1]!;
    if (/^M10[67]\b/.test(line)) {
      underFan = line;
      // inside a fan range the range's value wins over later fan commands of the engine / thermal helper
      if (lastFan >= 0) continue;
    }
    if (bake && layer >= 0) {
      const tc = /^T(\d+)/.exec(line);
      if (tc) { tool = +tc[1]!; owedEngine = owedReal = 0; }
      if (/^G91\b/.test(line)) g91 = true;
      if (/^G90\b/.test(line)) g91 = false;
      const m = g91 ? null : parseMove(line);
      if (m) {
        if (m.f !== undefined) wantF = m.f;
        const flat = m.x !== undefined || m.y !== undefined;
        const r = (k: 'flow' | 'speed' | 'speedAbs' | 'retract') => ranges.find((q, i) => active[i] && q[k] !== undefined)?.[k];
        let f = wantF;
        if (m.e !== undefined && flat && m.e > 0) {
          const flow = r('flow'), pct = r('speed'), abs = r('speedAbs');
          if (flow) m.e *= flow / 100;
          if (abs) f = abs * 60;
          else if (pct && wantF !== undefined) f = (wantF * pct) / 100;
        } else if (m.e !== undefined && !flat && m.z === undefined) {
          const base = baseRetract(tool), want = r('retract');
          if (m.e < 0) {
            const real = want !== undefined && base > 0 && -m.e <= base * 1.01 ? (m.e * want) / base : m.e;
            owedEngine -= m.e;
            owedReal -= real;
            m.e = real;
          } else if (owedEngine > 1e-9) {
            // gives back exactly what was pulled in, also when the band changed in between
            const part = Math.min(1, m.e / owedEngine);
            const back = owedReal * part, rest = Math.max(0, m.e - owedEngine);
            owedEngine = Math.max(0, owedEngine - m.e);
            owedReal -= back;
            m.e = back + rest;
          }
        }
        // the engine only writes F when it changes; a changed or restored speed is written out
        if (f !== undefined) f = Math.round(f);
        if (f !== undefined && f !== machineF) { m.f = f; machineF = f; } else delete m.f;
        out.push(fmtMove(m));
        continue;
      }
    }
    out.push(line);
  }
  return { text: out.join('\n'), events };
}
