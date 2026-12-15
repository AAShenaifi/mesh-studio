// G-code post-processing for the workbench: resume a failed print from a layer, label objects for
// skipping (Klipper EXCLUDE_OBJECT and Marlin / Prusa M486), heat soak before the first layer, and a
// validator. All of them work on any slicer's output (they use the gparse.ts analysis for layers,
// objects and the machine state), and the results are checked by parsing them again.
import { parseG, type GParsed } from './gparse';

export type Firmware = 'klipper' | 'marlin' | 'prusa' | 'reprap' | 'bambu' | 'grbl' | string;

const r3 = (v: number) => String(Math.round(v * 1000) / 1000);

/** Machine state at the start of a line (scanned from the top). */
export interface MachineState {
  absE: boolean; absXYZ: boolean; e: number; x: number; y: number; z: number; f: number;
  tool: number; nozzle: Record<number, number>; bed: number; chamber: number; fan: number;
  /** Motion / pressure advance / flow settings to replay (M201-M205, M900, M220, M221, Klipper SET_*). */
  config: string[];
  /** Height of the last extrusion. */
  printedZ: number;
}

export function stateAt(lines: string[], upto: number): MachineState {
  const st: MachineState = { absE: true, absXYZ: true, e: 0, x: 0, y: 0, z: 0, f: 1800, tool: 0, nozzle: {}, bed: 0, chamber: 0, fan: 0, config: [], printedZ: 0 };
  const cfg = new Map<string, string>();
  const num = (s: string, k: string) => { const m = new RegExp(`(?:^|\\s)${k}\\s*(-?[\\d.]+)`, 'i').exec(s); return m ? +m[1]! : undefined; };
  for (let i = 0; i < upto && i < lines.length; i++) {
    const raw = lines[i]!;
    const s = raw.split(';')[0]!.trim();
    if (!s) continue;
    const head = s.split(/\s+/, 1)[0]!.toUpperCase();
    switch (head) {
      case 'G90': st.absXYZ = true; st.absE = true; continue;
      case 'G91': st.absXYZ = false; st.absE = false; continue;
      case 'M82': st.absE = true; continue;
      case 'M83': st.absE = false; continue;
      case 'G92': { const e = num(s, 'E'); if (e !== undefined) st.e = e; const z = num(s, 'Z'); if (z !== undefined) st.z = z; continue; }
      case 'M104': case 'M109': { const t = num(s, 'T') ?? st.tool; const v = num(s, 'S') ?? num(s, 'R'); if (v !== undefined) st.nozzle[t] = v; continue; }
      case 'M140': case 'M190': { const v = num(s, 'S') ?? num(s, 'R'); if (v !== undefined) st.bed = v; continue; }
      case 'M141': case 'M191': { const v = num(s, 'S') ?? num(s, 'R'); if (v !== undefined) st.chamber = v; continue; }
      case 'M106': { const p = num(s, 'P') ?? 0; if (p === 0 || p === 1) st.fan = num(s, 'S') ?? 255; continue; }
      case 'M107': { const p = num(s, 'P') ?? 0; if (p === 0 || p === 1) st.fan = 0; continue; }
      case 'M201': case 'M203': case 'M204': case 'M205': case 'M900': case 'M220': case 'M221': case 'M572': case 'M566':
        cfg.set(head + (head === 'M221' || head === 'M900' ? String(num(s, 'T') ?? '') : ''), s); continue;
      case 'SET_VELOCITY_LIMIT': case 'SET_PRESSURE_ADVANCE': cfg.set(head, s); continue;
      case 'SET_HEATER_TEMPERATURE': {
        const h = /HEATER=(\S+)/i.exec(s)?.[1]?.toLowerCase() ?? '', t = +(/TARGET=([\d.]+)/i.exec(s)?.[1] ?? NaN);
        if (Number.isFinite(t)) { if (h.startsWith('extruder')) st.nozzle[parseInt(h.slice(8) || '0', 10) || 0] = t; else if (h === 'heater_bed') st.bed = t; else if (/chamber/.test(h)) st.chamber = t; }
        continue;
      }
      case 'SET_FAN_SPEED': { const sp = +(/SPEED=([\d.]+)/i.exec(s)?.[1] ?? NaN); if (Number.isFinite(sp)) st.fan = Math.round(sp * 255); continue; }
    }
    if (/^T\d+$/i.test(head)) { st.tool = parseInt(head.slice(1), 10); continue; }
    if (/^G0?[0123]$/i.test(head)) {
      const x = num(s, 'X'), y = num(s, 'Y'), z = num(s, 'Z'), e = num(s, 'E'), f = num(s, 'F');
      if (x !== undefined) st.x = st.absXYZ ? x : st.x + x;
      if (y !== undefined) st.y = st.absXYZ ? y : st.y + y;
      if (z !== undefined) st.z = st.absXYZ ? z : st.z + z;
      if (f !== undefined) st.f = f;
      if (e !== undefined) {
        const d = st.absE ? e - st.e : e;
        st.e = st.absE ? e : st.e + e;
        if (d > 0 && (x !== undefined || y !== undefined)) st.printedZ = st.z;
      }
    }
  }
  st.config = [...cfg.values()];
  return st;
}

export interface ResumeOptions {
  /** 0-based layer (index into the parse's layers). */
  layer: number;
  firmware: Firmware;
  /** Home Z as well (printers that home Z away from the part, e.g. Z max endstop). */
  homeZ: boolean;
  /** Nozzle clearance above the part while moving to the start (mm). */
  clearance: number;
  /** Override temperatures; default = what the file had set at that layer. */
  bed?: number;
  nozzle?: number;
  /** Prime length (mm of filament) before continuing. */
  prime: number;
}

export interface ResumeResult {
  text: string;
  /** Checks made by parsing the result. */
  verify: { ok: boolean; layers: number; expectedLayers: number; firstZ: number; expectedZ: number; heatsFirst: boolean; messages: string[] };
}

/** Builds a G-code file that continues the print at a layer. */
export function resumeFromLayer(text: string, p: GParsed, o: ResumeOptions): ResumeResult {
  const lines = text.split('\n');
  const L = p.layers[o.layer];
  if (!L) throw new Error(`Layer ${o.layer + 1} does not exist (the file has ${p.layers.length}).`);
  const at = L.line;
  const st = stateAt(lines, at);
  const tool = st.tool;
  const nozzle = o.nozzle ?? st.nozzle[tool] ?? 210;
  const bed = o.bed ?? st.bed;
  const z = L.z, below = o.layer > 0 ? p.layers[o.layer - 1]!.z : 0;
  const klipper = o.firmware === 'klipper';
  const safeZ = below + o.clearance;
  // first XY move of the layer: travel there above the part
  let startX = st.x, startY = st.y;
  for (let i = at; i < Math.min(lines.length, at + 400); i++) {
    const s = lines[i]!.split(';')[0]!;
    if (/^\s*G0?[0123]\b/i.test(s) && /[XY]/i.test(s)) {
      const mx = /X\s*(-?[\d.]+)/i.exec(s), my = /Y\s*(-?[\d.]+)/i.exec(s);
      if (mx) startX = +mx[1]!;
      if (my) startY = +my[1]!;
      break;
    }
  }
  const pre: string[] = [
    `; Mesh Studio: resume print at layer ${o.layer + 1} of ${p.layers.length} (Z ${r3(z)} mm)`,
    `; Earlier layers are skipped. The part must still be on the plate.`,
    o.homeZ ? '; This file homes all axes (only safe when Z homes away from the part).' : `; Z is NOT homed: before starting, raise the nozzle by hand to about ${r3(safeZ)} mm above the plate (the print is ${r3(below)} mm tall); the file declares that height.`,
    'M107',
    `M140 S${Math.round(bed)}`,
    `M104 S${Math.round(nozzle)}${tool ? ` T${tool}` : ''}`,
    ...(st.chamber ? [`M141 S${Math.round(st.chamber)}`] : []),
    'G21',
    'G90',
  ];
  if (o.homeZ) pre.push('G28', `G1 Z${r3(safeZ)} F600`);
  else if (klipper) pre.push(`SET_KINEMATIC_POSITION Z=${r3(safeZ)} ; the nozzle is this high above the plate now`, 'G28 X Y ; home X and Y only');
  else pre.push(`G92 Z${r3(safeZ)} ; the nozzle is this high above the plate now`, 'G28 X Y ; home X and Y only');
  pre.push(`M190 S${Math.round(bed)}`, `M109 S${Math.round(nozzle)}${tool ? ` T${tool}` : ''}`);
  pre.push(...st.config);
  if (tool) pre.push(`T${tool}`);
  pre.push(
    `G1 Z${r3(safeZ)} F600`,
    `G1 X${r3(startX)} Y${r3(startY)} F6000 ; above the first point of layer ${o.layer + 1}`,
    'M83',
    `G1 E${r3(o.prime)} F200 ; prime`,
    st.absE ? 'M82' : 'M83',
    st.absE ? `G92 E${r3(st.e)}` : 'G92 E0',
    ...(st.fan > 0 ? [`M106 S${Math.round(st.fan)}`] : []),
    `G1 Z${r3(z)} F600`,
    `G1 F${Math.round(Math.max(300, st.f))}`,
  );
  const out = [...pre, ...lines.slice(at)].join('\n');
  // verify
  const q = parseG(out);
  const messages: string[] = [];
  const expectedLayers = p.layers.length - o.layer;
  const firstZ = q.layers[0]?.z ?? -1;
  const firstExtrusionLine = q.n ? q.line[0]! : Infinity;
  const heatIdx = out.split('\n').findIndex((l) => /^M109\b/.test(l));
  const heatsFirst = heatIdx >= 0 && heatIdx < firstExtrusionLine;
  if (q.layers.length !== expectedLayers) messages.push(`Layer count ${q.layers.length}, expected ${expectedLayers}.`);
  if (Math.abs(firstZ - z) > 0.011) messages.push(`First printed layer at Z ${r3(firstZ)}, expected ${r3(z)}.`);
  if (!heatsFirst) messages.push('The nozzle is not heated before the first extrusion.');
  return { text: out, verify: { ok: messages.length === 0, layers: q.layers.length, expectedLayers, firstZ, expectedZ: z, heatsFirst, messages } };
}

export interface LabelOptions { klipper: boolean; m486: boolean }

const klipperName = (s: string) => s.replace(/[^A-Za-z0-9_\-.]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase() || 'OBJECT';

/** Convex hull of points (Andrew's monotone chain). */
export function hull(pts: Array<[number, number]>): Array<[number, number]> {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: Array<[number, number]> = [], up: Array<[number, number]> = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2]!, lo[lo.length - 1]!, q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]!; while (up.length >= 2 && cross(up[up.length - 2]!, up[up.length - 1]!, q) <= 0) up.pop(); up.push(q); }
  return [...lo.slice(0, -1), ...up.slice(0, -1)];
}

/** Outline (hull) and centre of each object from its extrusion. */
export function objectOutlines(p: GParsed): Array<{ name: string; center: [number, number]; polygon: Array<[number, number]> }> {
  const pts: Array<Array<[number, number]>> = p.objects.map(() => []);
  const step = Math.max(1, Math.floor(p.n / 200000));
  for (let i = 0; i < p.n; i += step) {
    const k = p.obj[i]!;
    if (k < 0) continue;
    pts[k]!.push([p.seg[i * 6 + 3]!, p.seg[i * 6 + 4]!]);
  }
  return p.objects.map((o, k) => {
    const h = hull(pts[k]!);
    let cx = 0, cy = 0;
    for (const q of h) { cx += q[0]; cy += q[1]; }
    const c: [number, number] = h.length ? [cx / h.length, cy / h.length] : o.center ?? [0, 0];
    return { name: o.name, center: c, polygon: h.map((q) => [Math.round(q[0] * 1000) / 1000, Math.round(q[1] * 1000) / 1000] as [number, number]) };
  });
}

/**
 * Writes object labels for skipping: Klipper EXCLUDE_OBJECT_DEFINE / START / END and / or
 * Marlin & Prusa M486 (T count, S index, A name, S-1 end). Works from any labels the file already has
 * (Cura ;MESH:, Prusa "; printing object", Bambu label ids, the other style).
 */
export function labelObjects(text: string, p: GParsed, o: LabelOptions): { text: string; objects: string[] } {
  if (!p.objects.length) throw new Error('No objects found: the file has no ;MESH: / printing object / EXCLUDE_OBJECT / M486 markers to label from.');
  const lines = text.split('\n');
  const outlines = objectOutlines(p);
  const names = outlines.map((x, i) => {
    let nm = klipperName(x.name);
    if (outlines.findIndex((y) => klipperName(y.name) === nm) !== i) nm = `${nm}_${i}`;
    return nm;
  });
  const keepKlipper = p.labels === 'klipper' && o.klipper, keepM486 = p.labels === 'm486' && o.m486;
  // where the object changes: after line [0]
  const after = new Map<number, number>();
  for (const [line, k] of p.objTransitions) after.set(line, k);
  const firstLayerLine = p.layers[0]?.line ?? 0;
  const out: string[] = [];
  let open = -1;
  const close = () => {
    if (open < 0) return;
    if (o.klipper && !keepKlipper) out.push(`EXCLUDE_OBJECT_END NAME=${names[open]}`);
    if (o.m486 && !keepM486) out.push('M486 S-1');
    open = -1;
  };
  const named = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (i === firstLayerLine) {
      const head: string[] = ['; object labels written by Mesh Studio'];
      if (o.klipper && !keepKlipper) for (let k = 0; k < outlines.length; k++) {
        const ol = outlines[k]!;
        head.push(`EXCLUDE_OBJECT_DEFINE NAME=${names[k]} CENTER=${r3(ol.center[0])},${r3(ol.center[1])} POLYGON=${JSON.stringify(ol.polygon)}`);
      }
      if (o.m486 && !keepM486) head.push(`M486 T${outlines.length}`);
      out.push(...head);
    }
    // existing labels of a style we rewrite are dropped
    const t = l.trim();
    if ((o.klipper && !keepKlipper && /^EXCLUDE_OBJECT_(DEFINE|START|END)\b/i.test(t)) || (o.m486 && !keepM486 && /^M486\b/i.test(t))) { /* drop */ } else out.push(l);
    const k = after.get(i);
    if (k !== undefined && k !== open) {
      close();
      if (k >= 0 && i >= firstLayerLine) {
        if (o.klipper && !keepKlipper) out.push(`EXCLUDE_OBJECT_START NAME=${names[k]}`);
        if (o.m486 && !keepM486) { out.push(`M486 S${k}`); if (!named.has(k)) { out.push(`M486 A"${p.objects[k]!.name.replace(/"/g, "'")}"`); named.add(k); } }
        open = k;
      }
    }
  }
  close();
  return { text: out.join('\n'), objects: names };
}

export interface SoakOptions { minutes: number; bed?: number; chamber?: number; firmware: Firmware; /** Keep the nozzle at this temperature during the soak (avoids oozing), then reheat. */ nozzleStandby?: number }

/** Heat soak before the first layer: bed (and chamber) held for N minutes with a countdown. */
export function heatSoak(text: string, p: GParsed, o: SoakOptions): string {
  const lines = text.split('\n');
  const at = p.layers[0]?.line ?? lines.findIndex((l) => /^\s*G0?1\b.*E\d/.test(l));
  if (at < 0) throw new Error('No first layer found.');
  const st = stateAt(lines, at);
  const bed = o.bed ?? st.bed;
  const nozzle = st.nozzle[st.tool] ?? 0;
  const klipper = o.firmware === 'klipper';
  const out: string[] = [`; heat soak ${o.minutes} min (Mesh Studio)`, 'M400'];
  if (o.nozzleStandby !== undefined && nozzle > 0) out.push(`M104 S${Math.round(o.nozzleStandby)} ; nozzle on standby while soaking`);
  if (bed > 0) out.push(`M190 S${Math.round(bed)}`);
  if (o.chamber && o.chamber > 0) {
    if (klipper) out.push(`SET_HEATER_TEMPERATURE HEATER=chamber TARGET=${Math.round(o.chamber)}`, `TEMPERATURE_WAIT SENSOR="heater_generic chamber" MINIMUM=${Math.round(o.chamber) - 1}`);
    else out.push(`M191 S${Math.round(o.chamber)}`);
  }
  for (let m = o.minutes; m > 0; m--) {
    out.push(klipper ? `M117 Heat soak: ${m} min left` : o.firmware === 'bambu' ? `M117 Heat soak ${m} min` : `M117 Heat soak: ${m} min left`);
    out.push(klipper ? 'G4 P60000' : 'G4 S60');
  }
  if (o.nozzleStandby !== undefined && nozzle > 0) out.push(`M109 S${Math.round(nozzle)} ; back to printing temperature`);
  out.push('M117 Printing');
  return [...lines.slice(0, at), ...out, ...lines.slice(at)].join('\n');
}

export interface Issue { line: number; level: 'error' | 'warning' | 'info'; message: string }

const KNOWN_G = new Set([0, 1, 2, 3, 4, 10, 11, 17, 18, 19, 20, 21, 28, 29, 29.1, 29.2, 30, 31, 32, 33, 34, 38.2, 38.3, 40, 43, 49, 53, 54, 55, 56, 57, 58, 59, 60, 61, 64, 80, 90, 91, 92, 92.1, 93, 94, 150, 380, 425]);
const KNOWN_M = new Set([0, 1, 3, 4, 5, 6, 7, 8, 9, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 42, 73, 75, 76, 77, 80, 81, 82, 83, 84, 85, 92, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 117, 118, 119, 120, 140, 141, 145, 149, 150, 155, 163, 164, 190, 191, 200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 211, 214, 217, 218, 220, 221, 226, 240, 250, 260, 280, 290, 300, 301, 302, 303, 304, 305, 350, 355, 360, 400, 401, 402, 403, 404, 405, 406, 407, 410, 412, 413, 420, 421, 422, 425, 428, 486, 500, 501, 502, 503, 504, 510, 511, 512, 540, 550, 551, 552, 555, 556, 557, 558, 559, 562, 563, 564, 566, 567, 568, 569, 570, 571, 572, 573, 575, 581, 584, 586, 587, 589, 591, 592, 593, 600, 601, 602, 603, 605, 606, 620, 621, 622, 623, 624, 625, 630, 665, 666, 669, 671, 672, 701, 702, 703, 710, 851, 860, 861, 862, 862.1, 862.3, 900, 906, 907, 911, 912, 913, 914, 915, 916, 917, 918, 928, 929, 950, 951, 952, 953, 954, 955, 956, 957, 958, 959, 960, 970, 971, 972, 973, 975, 976, 981, 982, 983, 991, 997, 998, 999, 1002, 1003, 1004, 1005, 1006, 1007]);

/** Lints a G-code file. `bed` = printable area [x0, y0, x1, y1] (mm) when known; `maxTool` = tools - 1. */
export function validateGcode(text: string, p: GParsed, o: { bed?: [number, number, number, number]; maxTool?: number; maxLine?: number } = {}): Issue[] {
  const issues: Issue[] = [];
  const lines = text.split('\n');
  const maxLine = o.maxLine ?? 96;
  let heated = false, bedSet = false, homed = false, warnedCold = false, unknown = 0, longLines = 0, badWords = 0;
  let lastM73 = -1;
  const push = (line: number, level: Issue['level'], message: string) => { if (issues.length < 2000) issues.push({ line, level, message }); };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.length > maxLine && !raw.trimStart().startsWith(';') && longLines++ < 5) push(i, 'warning', `Line is ${raw.length} characters: some firmwares (Marlin: 96) cut long lines.`);
    // eslint-disable-next-line no-control-regex
    if (/[^\x09\x0a\x0d\x20-\x7e]/.test(raw.split(';')[0]!)) push(i, 'warning', 'Non-ASCII character in a command.');
    const s = raw.split(';')[0]!.replace(/\([^)]*\)/g, '').trim();
    if (!s) continue;
    const head = s.split(/\s+/, 1)[0]!.toUpperCase();
    const m = /^([GMT])(\d+(?:\.\d+)?)$/.exec(head);
    if (m) {
      const v = +m[2]!;
      if (m[1] === 'G' && !KNOWN_G.has(v) && unknown++ < 20) push(i, 'info', `Unusual command ${head}.`);
      if (m[1] === 'M' && !KNOWN_M.has(v) && unknown++ < 20) push(i, 'info', `Unusual command ${head} (may be firmware specific).`);
      if (m[1] === 'T' && o.maxTool !== undefined && v > o.maxTool) push(i, 'error', `Tool ${head} but the printer has ${o.maxTool + 1} tool(s).`);
      if (head === 'M104' || head === 'M109') { const t = /S\s*([\d.]+)/i.exec(s); if (t && +t[1]! >= 150) heated = true; }
      if (head === 'M140' || head === 'M190') bedSet = true;
      if (head === 'G28') homed = true;
      if (head === 'M73') {
        const pm = /P\s*([\d.]+)/i.exec(s);
        if (pm) { const pv = +pm[1]!; if (pv < lastM73 - 0.01) push(i, 'warning', `M73 progress goes back (${lastM73} → ${pv} %).`); if (pv > 100) push(i, 'error', 'M73 progress over 100 %.'); lastM73 = pv; }
      }
      // words without a number, e.g. "G1 X"
      if (/\s[A-Za-z](?=\s|$)/.test(s) && !s.includes('"') && !head.startsWith('M862') && head !== 'M117' && head !== 'M118' && head !== 'M486' && head !== 'M23' && head !== 'M32' && badWords++ < 10) push(i, 'warning', 'A parameter letter without a value.');
      if (/^G0?1$/.test(head) && /\bF\s*0(\.0*)?(\s|$)/i.test(s)) push(i, 'error', 'Feedrate F0: the move would never finish.');
    } else if (/^[A-Z_][A-Z0-9_]*$/.test(head)) {
      // Klipper / RRF macros are fine
      if (head === 'SET_HEATER_TEMPERATURE' && /extruder/i.test(s) && /TARGET=\s*(1[5-9]\d|[2-9]\d\d)/i.test(s)) heated = true;
      if (/^(PRINT_START|START_PRINT|PRINT_START_MACRO)$/.test(head)) { heated = true; homed = true; bedSet = true; }
    } else if (!/^[A-Z]/.test(head) && badWords++ < 10) push(i, 'warning', `Not a G-code command: "${s.slice(0, 30)}".`);
  }
  if (p.mode === 'fdm') {
    if (p.n && !heated && !warnedCold) { warnedCold = true; push(p.line[0]!, 'error', 'Extrusion without a nozzle temperature set (cold extrusion is blocked by most firmwares).'); }
    if (p.n && !bedSet) push(0, 'info', 'No bed temperature command.');
    if (!homed && p.firmware !== 'bambu') push(0, 'warning', 'No G28: the printer is never homed in this file (fine only if the start macro homes).');
    for (let l = 1; l < p.layers.length; l++) if (p.layers[l]!.z < p.layers[l - 1]!.z - 1e-3 && p.layers[l]!.segs > 0) { push(p.layers[l]!.line, 'warning', `Layer ${l + 1} is lower than layer ${l} (Z ${p.layers[l]!.z.toFixed(3)} < ${p.layers[l - 1]!.z.toFixed(3)}).`); break; }
    for (let i = 0; i < p.n; i++) if (p.seg[i * 6 + 5]! < -1e-3) { push(p.line[i]!, 'error', 'Extrusion below Z 0.'); break; }
  }
  if (o.bed && p.n) {
    const [x0, y0, x1, y1] = o.bed;
    for (let i = 0; i < p.n; i++) {
      const x = p.seg[i * 6 + 3]!, y = p.seg[i * 6 + 4]!;
      if (x < x0 - 0.5 || y < y0 - 0.5 || x > x1 + 0.5 || y > y1 + 0.5) { push(p.line[i]!, 'error', `Move outside the bed: X ${x.toFixed(1)} Y ${y.toFixed(1)}.`); break; }
    }
  }
  for (const w of p.warnings) push(0, 'warning', w);
  return issues.sort((a, b) => a.line - b.line);
}
