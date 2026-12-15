// G-code analyser for the G-code workbench (viewer / editor). Unlike gcode/parse.ts (the slice preview),
// it understands the dialects of the common slicers and firmwares and keeps much more per move:
//  * layers: Cura ;LAYER:n, PrusaSlicer / Orca / SuperSlicer ;LAYER_CHANGE + ;Z:, Bambu Studio
//    "; CHANGE_LAYER" / ";LAYER_CHANGE", Simplify3D "; layer n, Z = ", ideaMaker ";LAYER:", and a
//    Z-based fallback for files without any marker;
//  * line types: ;TYPE: (Cura / Prusa / Orca), "; FEATURE:" (Bambu Studio), ;WIDTH: / ;HEIGHT:;
//  * motion: G0/G1, G2/G3 arcs (I/J or R), G90/G91, M82/M83, G92, G20/G21, G28, firmware retraction
//    G10/G11, travel / retraction / un-retraction markers;
//  * machine state per move: tool (T), nozzle temperature (M104/M109 + T), part fan (M106/M107,
//    Klipper SET_FAN_SPEED, Bambu P1), speed factor (M220), volumetric flow, laser power (M3/M4 S, S on G1);
//  * objects for skipping: Klipper EXCLUDE_OBJECT_DEFINE/START/END, Marlin/Prusa M486, Prusa
//    "; printing object", Cura ;MESH:, Bambu "unique label id";
//  * progress: M73 P/R, the slicer's own time / filament totals from the header or footer;
//  * laser engraving (M3/M4 + S, G0 rapid / G1 burn) and CNC milling (spindle, cuts / plunges).
// Print time is estimated with a small motion planner (trapezoid moves, junction deviation corners,
// acceleration from M204 / M201 / SET_VELOCITY_LIMIT).
import { FEATURES as SLICE_FEATURES } from '../gcode/parse';

/** Line types: the slice preview's list plus laser / CNC moves. */
export const GFEATURES = [
  ...SLICE_FEATURES,
  { id: 'LASER', label: 'Laser burn', color: '#ff3b3b' },
  { id: 'CNC-CUT', label: 'Cut (G1/G2/G3)', color: '#f4a261' },
  { id: 'CNC-PLUNGE', label: 'Plunge', color: '#e76f51' },
  { id: 'WIPE', label: 'Wipe', color: '#d8d8d8' },
] as const;
const FI = new Map<string, number>(GFEATURES.map((f, i) => [f.id, i]));
const F_OTHER = FI.get('OTHER')!, F_LASER = FI.get('LASER')!, F_CUT = FI.get('CNC-CUT')!, F_PLUNGE = FI.get('CNC-PLUNGE')!;

/** Slicer type names (any flavour) → our line types. */
const TYPE_RULES: Array<[RegExp, string]> = [
  [/^(wall-outer|external perimeter|outer wall|outer perimeter)/i, 'WALL-OUTER'],
  [/^(wall-inner|perimeter|inner wall|overhang (perimeter|wall)|gap ?fill|thin wall|inner perimeter)/i, 'WALL-INNER'],
  [/^(bridge|internal bridge|overhang)/i, 'BRIDGE'],
  [/^(skin|solid infill|internal solid infill|top solid infill|top surface|bottom surface|solid layer|top|bottom)/i, 'SKIN'],
  [/^(fill|internal infill|sparse infill|infill)/i, 'FILL'],
  [/^support[- ]?(material[- ])?interface|^support transition|^support-interface/i, 'SUPPORT-INTERFACE'],
  [/^support/i, 'SUPPORT'],
  [/^(skirt|brim|skirt\/brim)/i, 'SKIRT'],
  [/^(wipe tower|prime tower|prime-tower|prime_tower)/i, 'PRIME-TOWER'],
  [/^ironing/i, 'IRONING'],
  [/^wipe/i, 'WIPE'],
];
const typeCache = new Map<string, number>();
export function gfeatureOf(name: string): number {
  const key = name.trim();
  const hit = typeCache.get(key);
  if (hit !== undefined) return hit;
  let v = FI.get(key.toUpperCase());
  if (v === undefined) for (const [re, id] of TYPE_RULES) if (re.test(key)) { v = FI.get(id)!; break; }
  v ??= F_OTHER;
  typeCache.set(key, v);
  return v;
}

export interface GObject { id: number; name: string; center?: [number, number]; polygon?: Array<[number, number]>; segs: number }
export interface LayerStat { z: number; height: number; time: number; filament: number; segs: number; travel: number; retracts: number; tempMin: number; tempMax: number; fanMax: number; line: number }

export interface GParsed {
  mode: 'fdm' | 'laser' | 'cnc';
  /** Slicer that wrote the file (from its comments), or ''. */
  slicer: string;
  /** Firmware dialect guessed from the commands: klipper / marlin / reprap / bambu / prusa / grbl. */
  firmware: string;
  /** Number of extrusion (or burn / cut) segments. */
  n: number;
  seg: Float32Array;
  feature: Uint8Array;
  tool: Uint8Array;
  layer: Uint32Array;
  /** mm/s actual (feed × M220). */
  speed: Float32Array;
  width: Float32Array;
  height: Float32Array;
  /** Nozzle target °C of the active tool. */
  temp: Float32Array;
  /** Part fan 0..100 %. */
  fan: Float32Array;
  /** Volumetric flow mm³/s (FDM) or laser power 0..100 % (laser). */
  flow: Float32Array;
  /** Object index (into objects) or -1. */
  obj: Int16Array;
  /** Source line (0-based) of each segment. */
  line: Uint32Array;
  /** Estimated time at the end of each segment, seconds from the start. */
  tEnd: Float32Array;
  travel: Float32Array;
  travelLayer: Uint32Array;
  travelLine: Uint32Array;
  /** Retraction (kind 0) and un-retraction (kind 1) points: x y z. */
  retract: Float32Array;
  retractKind: Uint8Array;
  retractLayer: Uint32Array;
  layerStart: Uint32Array;
  travelStart: Uint32Array;
  retractStart: Uint32Array;
  layerZ: Float32Array;
  layers: LayerStat[];
  objects: GObject[];
  /** Lines where the current object changes: [line, object index or -1]. */
  objTransitions: Array<[number, number]>;
  /** How objects are labelled in this file. */
  labels: 'klipper' | 'm486' | 'prusa' | 'cura' | 'bambu' | null;
  /** Filament per tool, mm. */
  filament: number[];
  filamentDiameter: number;
  featureTime: number[];
  featureLength: number[];
  /** Our planner's estimate (s). */
  time: number;
  /** The slicer's own estimate from the file (s), if any. */
  slicerTime?: number;
  slicerFilamentMm?: number;
  slicerFilamentG?: number;
  /** M73 progress marks: line, percent, remaining minutes. */
  progress: Array<[number, number, number]>;
  toolChanges: number;
  lineCount: number;
  bounds: [number, number, number, number, number, number];
  ranges: { speed: [number, number]; temp: [number, number]; fan: [number, number]; flow: [number, number]; width: [number, number]; height: [number, number] };
  warnings: string[];
}

export interface ParseOptions {
  /** Default acceleration mm/s² when the file sets none. */
  accel?: number;
  /** Progress callback (0..1). */
  onProgress?: (f: number) => void;
}

const SLICERS: Array<[RegExp, string]> = [
  [/PrusaSlicer/i, 'PrusaSlicer'], [/SuperSlicer/i, 'SuperSlicer'], [/OrcaSlicer/i, 'OrcaSlicer'], [/BambuStudio|Bambu Studio/i, 'Bambu Studio'],
  [/Cura_SteamEngine|;Generated with Cura|Cura/i, 'Cura'], [/Mesh Studio/i, 'Mesh Studio'], [/Simplify3D/i, 'Simplify3D'], [/ideaMaker/i, 'ideaMaker'],
  [/KISSlicer/i, 'KISSlicer'], [/Slic3r/i, 'Slic3r'], [/LightBurn/i, 'LightBurn'], [/LaserGRBL/i, 'LaserGRBL'], [/Fusion|Autodesk/i, 'Fusion'], [/Estlcam/i, 'Estlcam'], [/FreeCAD/i, 'FreeCAD'],
];

/** "1d 2h 3m 4s", "02:03:04", "7384" → seconds. */
export function parseDuration(t: string): number | undefined {
  t = t.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return +t;
  const hms = /^(\d+):(\d{1,2}):(\d{1,2})$/.exec(t);
  if (hms) return +hms[1]! * 3600 + +hms[2]! * 60 + +hms[3]!;
  const m = /(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?\s*(?:(\d+(?:\.\d+)?)\s*s)?/i.exec(t);
  if (!m || !m[0].trim()) return undefined;
  return +(m[1] ?? 0) * 86400 + +(m[2] ?? 0) * 3600 + +(m[3] ?? 0) * 60 + +(m[4] ?? 0);
}

/** Splits a G-code line into words: letter → number (first occurrence). Comments stripped by the caller. */
function words(s: string, out: Float64Array, has: Uint8Array): void {
  has.fill(0);
  const n = s.length;
  let i = 0;
  while (i < n) {
    let c = s.charCodeAt(i);
    if (c >= 97 && c <= 122) c -= 32;
    if (c >= 65 && c <= 90) {
      let j = i + 1;
      while (j < n && s.charCodeAt(j) === 32) j++;
      const st = j;
      while (j < n) {
        const d = s.charCodeAt(j);
        if ((d >= 48 && d <= 57) || d === 46 || d === 45 || d === 43) j++;
        else break;
      }
      const k = c - 65;
      if (j > st && !has[k]) {
        const v = parseFloat(s.slice(st, j));
        if (Number.isFinite(v)) { out[k] = v; has[k] = 1; }
      }
      i = j > i + 1 ? j : i + 1;
    } else i++;
  }
}
const W = (ch: string) => ch.charCodeAt(0) - 65;
const kX = W('X'), kY = W('Y'), kZ = W('Z'), kE = W('E'), kF = W('F'), kS = W('S'), kP = W('P'), kT = W('T'), kI = W('I'), kJ = W('J'), kR = W('R'), kG = W('G'), kM = W('M'), kA = W('A');

/** Value of KEY=value in a Klipper extended command. */
function kv(line: string, key: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${key}=("[^"]*"|\\[[^\\]]*\\](?:\\s*,\\s*\\[[^\\]]*\\])*\\]?|\\S+)`, 'i');
  const m = re.exec(line);
  if (!m) return undefined;
  let v = m[1]!;
  if (v.startsWith('"')) v = v.slice(1, -1);
  return v;
}

class Grow {
  f32: Float32Array;
  k: number;
  constructor(k: number, cap = 1 << 14) { this.k = k; this.f32 = new Float32Array(cap * k); }
  ensure(n: number) {
    if ((n + 1) * this.k <= this.f32.length) return;
    const b = new Float32Array(this.f32.length * 2);
    b.set(this.f32);
    this.f32 = b;
  }
}
function growU32(a: Uint32Array<ArrayBuffer>, n: number): Uint32Array<ArrayBuffer> { if (n < a.length) return a; const b = new Uint32Array(a.length * 2); b.set(a); return b; }
function growU8(a: Uint8Array<ArrayBuffer>, n: number): Uint8Array<ArrayBuffer> { if (n < a.length) return a; const b = new Uint8Array(a.length * 2); b.set(a); return b; }
function growI16(a: Int16Array<ArrayBuffer>, n: number): Int16Array<ArrayBuffer> { if (n < a.length) return a; const b = new Int16Array(a.length * 2); b.set(a); return b; }
function growF32(a: Float32Array<ArrayBuffer>, n: number): Float32Array<ArrayBuffer> { if (n < a.length) return a; const b = new Float32Array(a.length * 2); b.set(a); return b; }

/** Trapezoid move time: length, entry, cruise, exit speeds (mm/s), acceleration (mm/s²). */
export function moveTime(len: number, v0: number, v: number, v1: number, a: number): number {
  if (len <= 0) return 0;
  v0 = Math.min(v0, v); v1 = Math.min(v1, v);
  const da = (v * v - v0 * v0) / (2 * a), dd = (v * v - v1 * v1) / (2 * a);
  if (da + dd <= len) return (v - v0) / a + (v - v1) / a + (len - da - dd) / v;
  // triangle: peak speed
  const vp = Math.sqrt(Math.max(0, (2 * a * len + v0 * v0 + v1 * v1) / 2));
  if (vp <= Math.max(v0, v1)) return len / Math.max(1e-3, (v0 + v1) / 2);
  return (vp - v0) / a + (vp - v1) / a;
}

/** Parses a whole G-code text. */
export function parseG(text: string, opt: ParseOptions = {}): GParsed {
  const warnings: string[] = [];
  // ---- output buffers
  const S = new Grow(6);
  let feature = new Uint8Array(1 << 14), tool = new Uint8Array(1 << 14), layerA = new Uint32Array(1 << 14), lineA = new Uint32Array(1 << 14), obj = new Int16Array(1 << 14);
  let speed = new Float32Array(1 << 14), width = new Float32Array(1 << 14), height = new Float32Array(1 << 14), temp = new Float32Array(1 << 14), fanA = new Float32Array(1 << 14), flow = new Float32Array(1 << 14), tEnd = new Float32Array(1 << 14);
  const T = new Grow(6);
  let travelLayer = new Uint32Array(1 << 13), travelLine = new Uint32Array(1 << 13);
  const R = new Grow(3, 1 << 12);
  let retractKind = new Uint8Array(1 << 12), retractLayer = new Uint32Array(1 << 12);
  let n = 0, tn = 0, rn = 0;

  // ---- machine state
  let x = 0, y = 0, z = 0, e = 0, f = 1800;
  let absXYZ = true, absE = true, inches = false;
  let curTool = 0, curType = F_OTHER, curLayer = -1, curObj = -1;
  let speedFactor = 1, flowFactor = 1;
  const nozzleT: number[] = [0];
  let fan = 0;
  let accel = opt.accel ?? 1500, travelAccel = 0, jd = 0.013, scv = 0, maxV = 1e9;
  let laserOn = false, laserPower = 0, spindleOn = false, maxS = 0;
  let explicitW = 0, explicitH = 0;
  let filDia = 1.75;
  let layerHeight = 0.2;
  let fwRetracted = false;
  const toolsSeen = new Set<number>();
  let toolChanges = 0;

  // ---- layers
  const layerStarts: number[] = [], travelStarts: number[] = [], retractStarts: number[] = [], layerZs: number[] = [];
  const layers: LayerStat[] = [];
  let markerStyle: 'cura' | 'change' | 'bambu' | 's3d' | 'none' | null = null;
  // the marker this file uses, decided from the first lines that look like one
  const head = text.slice(0, 2_000_000);
  if (/\n;LAYER:-?\d/.test(head) || head.startsWith(';LAYER:')) markerStyle = 'cura';
  else if (/\n;\s?LAYER_CHANGE/.test(head)) markerStyle = 'change';
  else if (/\n;\s?CHANGE_LAYER/.test(head)) markerStyle = 'bambu';
  else if (/\n; layer \d+, Z = /.test(head)) markerStyle = 's3d';
  else markerStyle = 'none';

  const filament: number[] = [];
  const featureTime = new Array<number>(GFEATURES.length).fill(0), featureLength = new Array<number>(GFEATURES.length).fill(0);
  let time = 0;
  const bounds: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const progress: Array<[number, number, number]> = [];
  const objects: GObject[] = [];
  const objByName = new Map<string, number>();
  let labels: GParsed['labels'] = null;
  const objTransitions: Array<[number, number]> = [];
  let lastObj = -1;
  let slicer = '', firmware = '';
  let slicerTime: number | undefined, slicerFilamentMm: number | undefined, slicerFilamentG: number | undefined;
  let hasE = false, hasLaser = false, hasSpindle = false, laserHint = false;

  const objectFor = (name: string, kind: NonNullable<GParsed['labels']>, id?: number): number => {
    const key = `${kind}:${name}`;
    let k = objByName.get(key);
    if (k === undefined) {
      k = objects.length;
      objects.push({ id: id ?? objects.length, name, segs: 0 });
      objByName.set(key, k);
    }
    labels ??= kind;
    return k;
  };

  const newLayer = (zHint: number | null, li: number) => {
    curLayer = layerStarts.length;
    layerStarts.push(n); travelStarts.push(tn); retractStarts.push(rn);
    layerZs.push(zHint ?? z);
    layers.push({ z: zHint ?? z, height: 0, time: 0, filament: 0, segs: 0, travel: 0, retracts: 0, tempMin: Infinity, tempMax: -Infinity, fanMax: 0, line: li });
  };

  // planner: one move of look-behind
  let prevDx = 0, prevDy = 0, prevDz = 0, prevV = 0, havePrev = false;
  let pend: { len: number; v: number; v0: number; a: number; seg: number; feat: number; layer: number } | null = null;
  const junction = (dx: number, dy: number, dz: number, v: number, a: number) => {
    if (!havePrev) return 0;
    const cos = -(prevDx * dx + prevDy * dy + prevDz * dz);
    const dev = scv > 0 ? (scv * scv * (Math.SQRT2 - 1)) / a : jd;
    if (cos > 0.999999) return Math.min(v, prevV, 0.5); // full reversal
    if (cos < -0.999999) return Math.min(v, prevV); // straight on
    const sinHalf = Math.sqrt(0.5 * (1 - cos));
    const vj = Math.sqrt((a * dev * sinHalf) / Math.max(1e-6, 1 - sinHalf));
    return Math.min(v, prevV, vj);
  };
  const flush = (v1: number) => {
    if (!pend) return;
    const t = moveTime(pend.len, pend.v0, pend.v, v1, pend.a);
    time += t;
    if (pend.layer >= 0 && layers[pend.layer]) layers[pend.layer]!.time += t;
    if (pend.seg >= 0) { tEnd[pend.seg] = time; featureTime[pend.feat]! += t; }
    pend = null;
  };
  const plan = (dx: number, dy: number, dz: number, len: number, vReq: number, a: number, segIdx: number, feat: number) => {
    const v = Math.max(0.1, Math.min(vReq, maxV));
    const ux = dx / len, uy = dy / len, uz = dz / len;
    const vj = junction(ux, uy, uz, v, a);
    flush(vj);
    pend = { len, v, v0: vj, a, seg: segIdx, feat, layer: curLayer };
    prevDx = ux; prevDy = uy; prevDz = uz; prevV = v; havePrev = true;
  };
  const stopMotion = () => { flush(0); havePrev = false; };

  const addSeg = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, de: number, len: number, li: number, feat: number) => {
    if (curLayer < 0) newLayer(z1, li);
    S.ensure(n);
    if (n >= feature.length) {
      feature = growU8(feature, n); tool = growU8(tool, n); layerA = growU32(layerA, n); lineA = growU32(lineA, n); obj = growI16(obj, n);
      speed = growF32(speed, n); width = growF32(width, n); height = growF32(height, n); temp = growF32(temp, n); fanA = growF32(fanA, n); flow = growF32(flow, n); tEnd = growF32(tEnd, n);
    }
    const s = S.f32, o = n * 6;
    s[o] = x0; s[o + 1] = y0; s[o + 2] = z0; s[o + 3] = x1; s[o + 4] = y1; s[o + 5] = z1;
    const v = (f / 60) * speedFactor;
    feature[n] = feat; tool[n] = curTool; layerA[n] = curLayer; lineA[n] = li; obj[n] = curObj;
    speed[n] = Math.min(v, maxV);
    const lt = layers[curLayer]!;
    const lh = Math.max(0.02, Math.min(2, explicitH || lt.height || layerHeight));
    let w: number;
    if (de > 0) {
      const area = (de * Math.PI * filDia * filDia) / 4;
      w = explicitW || Math.max(0.05, Math.min(5, area / (len * lh) + lh * (1 - Math.PI / 4)));
      flow[n] = (area * speed[n]!) / len;
      filament[curTool] = (filament[curTool] ?? 0) + de;
      lt.filament += de;
    } else {
      w = mode === 'laser' ? 0.15 : 1;
      flow[n] = mode === 'laser' ? (maxS > 0 ? (laserPower / maxS) * 100 : 0) : 0;
    }
    width[n] = w; height[n] = mode === 'fdm' ? lh : mode === 'laser' ? 0.05 : 0.5;
    const tt = nozzleT[curTool] ?? 0;
    temp[n] = tt; fanA[n] = fan;
    if (tt < lt.tempMin) lt.tempMin = tt;
    if (tt > lt.tempMax) lt.tempMax = tt;
    if (fan > lt.fanMax) lt.fanMax = fan;
    lt.segs++;
    featureLength[feat]! += len;
    if (curObj >= 0) objects[curObj]!.segs++;
    if (x1 < bounds[0]) bounds[0] = x1; if (y1 < bounds[1]) bounds[1] = y1; if (z1 < bounds[2]) bounds[2] = z1;
    if (x1 > bounds[3]) bounds[3] = x1; if (y1 > bounds[4]) bounds[4] = y1; if (z1 > bounds[5]) bounds[5] = z1;
    if (x0 < bounds[0]) bounds[0] = x0; if (y0 < bounds[1]) bounds[1] = y0;
    if (x0 > bounds[3]) bounds[3] = x0; if (y0 > bounds[4]) bounds[4] = y0;
    return n++;
  };
  const addTravel = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, li: number) => {
    if (curLayer < 0) return;
    T.ensure(tn);
    if (tn >= travelLayer.length) { travelLayer = growU32(travelLayer, tn); travelLine = growU32(travelLine, tn); }
    const t = T.f32, o = tn * 6;
    t[o] = x0; t[o + 1] = y0; t[o + 2] = z0; t[o + 3] = x1; t[o + 4] = y1; t[o + 5] = z1;
    travelLayer[tn] = curLayer; travelLine[tn] = li;
    layers[curLayer]!.travel++;
    tn++;
  };
  const addRetract = (kind: 0 | 1) => {
    if (curLayer < 0) return;
    R.ensure(rn);
    if (rn >= retractKind.length) { retractKind = growU8(retractKind, rn); retractLayer = growU32(retractLayer, rn); }
    const r = R.f32, o = rn * 3;
    r[o] = x; r[o + 1] = y; r[o + 2] = z;
    retractKind[rn] = kind; retractLayer[rn] = curLayer;
    if (kind === 0) layers[curLayer]!.retracts++;
    rn++;
  };

  // mode: decided from a scan of the first part (E words → FDM; M3/M4 → laser or CNC)
  let mode: GParsed['mode'] = 'fdm';
  {
    const probe = text.slice(0, 4_000_000);
    const eMoves = /\n\s*G[01]\b[^;\n]*\bE-?\d/i.test(probe) || /\n\s*G[01]\b[^;\n]*\bE\.\d/i.test(probe);
    const m34 = /\n\s*M0?[34]\b/i.test('\n' + probe);
    if (!eMoves && m34) {
      laserHint = /laser|LightBurn|LaserGRBL|engrav/i.test(probe) || /\n\s*M0?4\b/i.test('\n' + probe) || /\$32\s*=\s*1/.test(probe);
      const spindle = /\bM0?6\b|spindle|endmill|end mill|router|mill/i.test(probe);
      mode = laserHint && !spindle ? 'laser' : 'cnc';
    } else if (!eMoves && /\n\s*G0?1\b/i.test(probe) && !/;\s*(LAYER|TYPE|FEATURE)/i.test(probe)) mode = 'cnc';
  }

  const segArc = (cx: number, cy: number, x0: number, y0: number, x1: number, y1: number, cw: boolean): Array<[number, number, number]> => {
    // returns points (x, y, fraction) after the start
    const r = Math.hypot(x0 - cx, y0 - cy);
    const a0 = Math.atan2(y0 - cy, x0 - cx), a1 = Math.atan2(y1 - cy, x1 - cx);
    let sweep = a1 - a0;
    if (cw) { if (sweep >= -1e-9) sweep -= 2 * Math.PI; } else if (sweep <= 1e-9) sweep += 2 * Math.PI;
    if (Math.hypot(x1 - x0, y1 - y0) < 1e-9) sweep = cw ? -2 * Math.PI : 2 * Math.PI;
    const arcLen = Math.abs(sweep) * r;
    const steps = Math.max(1, Math.min(720, Math.ceil(Math.max(arcLen / 0.8, Math.abs(sweep) / (Math.PI / 24)))));
    const pts: Array<[number, number, number]> = [];
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (i === steps) pts.push([x1, y1, 1]);
      else pts.push([cx + r * Math.cos(a0 + sweep * t), cy + r * Math.sin(a0 + sweep * t), t]);
    }
    return pts;
  };

  const wv = new Float64Array(26), wh = new Uint8Array(26);
  const total = text.length;
  let pos = 0, li = -1;
  let nextReport = 1 << 20;
  while (pos <= total) {
    let end = text.indexOf('\n', pos);
    if (end < 0) end = total;
    if (curObj !== lastObj) { objTransitions.push([li, curObj]); lastObj = curObj; }
    li++;
    let line = text.slice(pos, end);
    pos = end + 1;
    if (pos > nextReport) { opt.onProgress?.(pos / total); nextReport += 1 << 20; }
    if (line.length && line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
    // ---------------------------------------------------------------- comments
    const sc = line.indexOf(';');
    if (sc >= 0) {
      const c = line.slice(sc + 1);
      const ct = c.trimStart();
      // layer markers
      if (markerStyle === 'cura' && sc === 0 && c.startsWith('LAYER:')) { const L = parseInt(c.slice(6), 10); if (Number.isFinite(L)) newLayer(null, li); }
      else if (markerStyle === 'change' && /^\s?LAYER_CHANGE/.test(c)) newLayer(null, li);
      else if (markerStyle === 'bambu' && /^\s?CHANGE_LAYER/.test(c)) newLayer(null, li);
      else if (markerStyle === 's3d' && /^ layer \d+, Z = /.test(c)) { const m = /Z = ([\d.]+)/.exec(c); newLayer(m ? +m[1]! : null, li); }
      else if (ct.startsWith('Z:') && curLayer >= 0 && layers[curLayer]!.line >= li - 3) { const v = parseFloat(ct.slice(2)); if (Number.isFinite(v)) { layerZs[curLayer] = v; layers[curLayer]!.z = v; } }
      else if (ct.startsWith('Z_HEIGHT:') && curLayer >= 0) { const v = parseFloat(ct.slice(9)); if (Number.isFinite(v)) { layerZs[curLayer] = v; layers[curLayer]!.z = v; } }
      else if (ct.startsWith('TYPE:')) curType = gfeatureOf(ct.slice(5));
      else if (ct.startsWith('FEATURE:')) curType = gfeatureOf(ct.slice(8));
      else if (ct.startsWith('WIDTH:')) explicitW = parseFloat(ct.slice(6)) || 0;
      else if (ct.startsWith('HEIGHT:')) { explicitH = parseFloat(ct.slice(7)) || 0; if (curLayer >= 0 && explicitH) layers[curLayer]!.height = explicitH; }
      else if (ct.startsWith('LAYER_HEIGHT:') || ct.startsWith('layer_height =')) { const v = parseFloat(ct.replace(/^[^\d]*/, '')); if (v > 0 && curLayer >= 0) layers[curLayer]!.height = v; }
      else if (ct.startsWith('MESH:')) {
        const name = ct.slice(5).trim();
        curObj = name === 'NONMESH' || !name ? -1 : labels && labels !== 'cura' ? curObj : objectFor(name, 'cura');
      } else if (/^printing object /.test(ct) && (!labels || labels === 'prusa')) {
        const m = /^printing object (.+?)(?:\s+id:(\d+))?(?:\s+copy\s+(\d+))?\s*$/.exec(ct);
        if (m) curObj = objectFor(`${m[1]}${m[3] && m[3] !== '0' ? ` #${m[3]}` : ''}`, 'prusa', m[2] ? +m[2] : undefined);
      } else if (/^stop printing object /.test(ct) && labels === 'prusa') curObj = -1;
      else if (/^start printing object, unique label id:\s*(\d+)/.test(ct)) {
        const id = +/(\d+)\s*$/.exec(ct)![1]!;
        if (!labels || labels === 'bambu') curObj = objectFor(`Object ${id}`, 'bambu', id);
      } else if (/^stop printing object, unique label id/.test(ct) && labels === 'bambu') curObj = -1;
      else if (!slicer && li < 400 && /generated|slicer|Cura|PrusaSlicer|Orca|Bambu|Simplify3D|ideaMaker|LightBurn|LaserGRBL|Fusion|FLAVOR/i.test(ct)) {
        for (const [re, name] of SLICERS) if (re.test(ct)) { slicer = name; break; }
        const fl = /^FLAVOR:(\w+)/.exec(ct);
        if (fl && !firmware) firmware = /Marlin/i.test(fl[1]!) ? 'marlin' : /Griffin|Ultigcode/i.test(fl[1]!) ? 'marlin' : /RepRap/i.test(fl[1]!) ? 'reprap' : fl[1]!.toLowerCase();
      }
      // slicer totals (header / footer)
      if (/^(TIME|PRINT\.TIME|total estimated time|estimated printing time \(normal mode\)|model printing time|Print time|Build time)\s*[:=]/i.test(ct)) {
        const v = parseDuration(ct.replace(/^[^:=]*[:=]\s*/, '').split(';')[0]!.replace(/\(.*$/, ''));
        if (v !== undefined && (slicerTime === undefined || /normal mode|total estimated/i.test(ct))) slicerTime = v;
      } else if (/^(Filament used|filament used \[mm\]|total filament length \[mm\])\s*[:=]/i.test(ct)) {
        const m = /([\d.]+)\s*(m|mm)?/.exec(ct.replace(/^[^:=]*[:=]\s*/, ''));
        if (m) slicerFilamentMm = (/\[mm\]/i.test(ct) ? 1 : m[2] === 'mm' ? 1 : 1000) * +m[1]!;
      } else if (/^(filament used \[g\]|total filament weight \[g\]|total filament used \[g\])\s*[:=]/i.test(ct)) {
        const m = /([\d.]+)/.exec(ct.replace(/^[^:=]*[:=]\s*/, ''));
        if (m) slicerFilamentG = +m[1]!;
      } else if (/^(filament_diameter|Filament Diameter|FILAMENT_DIAMETER)\s*[:=]/i.test(ct)) {
        const m = /([\d.]+)/.exec(ct.replace(/^[^:=]*[:=]\s*/, ''));
        if (m && +m[1]! > 0.5) filDia = +m[1]!;
      }
      if (/laser/i.test(ct)) laserHint = true;
      line = line.slice(0, sc);
    }
    // ---------------------------------------------------------------- commands
    if (line.indexOf('(') >= 0) line = line.replace(/\([^)]*\)/g, ' ');
    let s = line.trim();
    if (!s) continue;
    // line numbers / checksums (N123 ... *45)
    if (s.charCodeAt(0) === 78 /* N */) { const sp = s.indexOf(' '); s = sp > 0 ? s.slice(sp + 1).trim() : ''; const star = s.indexOf('*'); if (star >= 0) s = s.slice(0, star).trim(); if (!s) continue; }
    const c0 = s.charCodeAt(0) & ~32;
    // Klipper extended commands
    if (c0 >= 65 && c0 <= 90 && s.length > 3 && /^[A-Za-z_]{3,}/.test(s) && !/^[GMT]\d/i.test(s)) {
      const cmd = s.split(/\s/, 1)[0]!.toUpperCase();
      if (!firmware && /^(SET_|EXCLUDE_OBJECT|BED_MESH|PRINT_START|START_PRINT|PRINT_END|TEMPERATURE_WAIT|SAVE_GCODE_STATE)/.test(cmd)) firmware = 'klipper';
      if (cmd === 'EXCLUDE_OBJECT_DEFINE') {
        const name = kv(s, 'NAME') ?? `object ${objects.length}`;
        const k = objectFor(name, 'klipper');
        const ce = kv(s, 'CENTER');
        if (ce) { const p = ce.split(',').map(Number); if (p.length >= 2 && p.every(Number.isFinite)) objects[k]!.center = [p[0]!, p[1]!]; }
        const pg = /POLYGON=(\[\[.*\]\])/i.exec(s);
        if (pg) { try { objects[k]!.polygon = JSON.parse(pg[1]!) as Array<[number, number]>; } catch { /* malformed polygon */ } }
      } else if (cmd === 'EXCLUDE_OBJECT_START') curObj = objectFor(kv(s, 'NAME') ?? '?', 'klipper');
      else if (cmd === 'EXCLUDE_OBJECT_END') curObj = -1;
      else if (cmd === 'SET_FAN_SPEED') { const sp = parseFloat(kv(s, 'SPEED') ?? ''); if (Number.isFinite(sp) && /fan|part/i.test(kv(s, 'FAN') ?? 'fan')) fan = Math.round(sp * 100); }
      else if (cmd === 'SET_VELOCITY_LIMIT') {
        const a = parseFloat(kv(s, 'ACCEL') ?? ''); if (a > 0) accel = a;
        const v = parseFloat(kv(s, 'VELOCITY') ?? ''); if (v > 0) maxV = v;
        const q = parseFloat(kv(s, 'SQUARE_CORNER_VELOCITY') ?? ''); if (q > 0) scv = q;
      } else if (cmd === 'SET_HEATER_TEMPERATURE') {
        const h = (kv(s, 'HEATER') ?? '').toLowerCase(); const t = parseFloat(kv(s, 'TARGET') ?? '');
        if (Number.isFinite(t) && h.startsWith('extruder')) nozzleT[parseInt(h.slice(8) || '0', 10) || 0] = t;
      } else if (cmd === 'G10' || cmd === 'G11') { /* handled below */ }
      if (cmd !== 'G10' && cmd !== 'G11') continue;
    }
    words(s, wv, wh);
    // tool change "T1"
    if (c0 === 84 /* T */) {
      const t = wh[kT] ? Math.round(wv[kT]!) : NaN;
      if (Number.isFinite(t) && t >= 0 && t < 255 && t !== curTool) {
        if (toolsSeen.size || n) toolChanges++;
        curTool = t;
      }
      if (Number.isFinite(t)) toolsSeen.add(t);
      continue;
    }
    if (c0 === 83 /* S (GRBL laser power on its own line) */ && mode === 'laser' && wh[kS]) { laserPower = wv[kS]!; if (laserPower > maxS) maxS = laserPower; continue; }
    if (c0 === 77 /* M */) {
      const m = Math.round(wv[kM]!);
      switch (m) {
        case 82: absE = true; break;
        case 83: absE = false; break;
        case 104: case 109: case 10104: {
          if (wh[kS] || wh[W('R')]) { const t = wh[kT] ? Math.round(wv[kT]!) : curTool; nozzleT[t] = wh[kS] ? wv[kS]! : wv[kR]!; }
          if (m === 109) stopMotion();
          break;
        }
        case 106: {
          const p = wh[kP] ? Math.round(wv[kP]!) : 0;
          const partFan = p === 0 || (p === 1 && (firmware === 'bambu' || slicer === 'Bambu Studio'));
          if (partFan) fan = Math.round(((wh[kS] ? wv[kS]! : 255) / 255) * 100);
          break;
        }
        case 107: { const p = wh[kP] ? Math.round(wv[kP]!) : 0; if (p === 0 || p === 1) fan = 0; break; }
        case 220: if (wh[kS]) speedFactor = wv[kS]! / 100; break;
        case 221: if (wh[kS]) flowFactor = wv[kS]! / 100; break;
        case 204: {
          const a = wh[kS] ? wv[kS]! : wh[kP] ? wv[kP]! : 0;
          if (a > 0) accel = a;
          if (wh[kT] && wv[kT]! > 0) travelAccel = wv[kT]!;
          break;
        }
        case 205: if (wh[W('J')] && wv[kJ]! > 0) jd = wv[kJ]!; break;
        case 3: case 4: {
          if (wh[kS]) { laserPower = wv[kS]!; if (laserPower > maxS) maxS = laserPower; }
          if (mode === 'laser') { laserOn = true; hasLaser = true; } else { spindleOn = true; hasSpindle = true; }
          break;
        }
        case 5: laserOn = false; spindleOn = false; break;
        case 73: {
          const p = wh[kP] ? wv[kP]! : -1, r = wh[kR] ? wv[kR]! : -1;
          if (p >= 0 || r >= 0) progress.push([li, p, r]);
          break;
        }
        case 486: {
          if (!labels || labels === 'm486') {
            if (wh[kS]) {
              const id = Math.round(wv[kS]!);
              if (id < 0) curObj = -1;
              else {
                const k = objectFor(String(id), 'm486', id);
                curObj = k;
                const nm = /\bA\s*"?([^"]+)"?\s*$/.exec(s);
                if (nm) objects[k]!.name = nm[1]!.trim();
              }
            } else if (wh[kA] && curObj >= 0) {
              const nm = /\bA\s*"?([^"]+)"?\s*$/.exec(s);
              if (nm) objects[curObj]!.name = nm[1]!.trim();
            }
          }
          break;
        }
        case 201: { const a = Math.max(wh[kX] ? wv[kX]! : 0, wh[kY] ? wv[kY]! : 0); if (a > 0 && a < accel) accel = a; break; }
        case 1002: case 1003: case 1004: case 1005: case 1006: case 1007: case 620: case 621: case 622: case 623: case 624: case 625: case 960: case 975: case 981: case 982: case 983: case 991: if (!firmware) firmware = 'bambu'; break;
        case 862: if (!firmware) firmware = 'prusa'; break;
        case 190: case 191: stopMotion(); break;
      }
      continue;
    }
    if (c0 !== 71 /* G */) continue;
    const g = wv[kG]!;
    const gi = Math.round(g * 10);
    if (gi === 900) { absXYZ = true; continue; }
    if (gi === 910) { absXYZ = false; continue; }
    if (gi === 200) { inches = true; continue; }
    if (gi === 210) { inches = false; continue; }
    if (gi === 920) {
      if (wh[kE]) e = wv[kE]!;
      const k = inches ? 25.4 : 1;
      if (wh[kX]) x = wv[kX]! * k; if (wh[kY]) y = wv[kY]! * k; if (wh[kZ]) z = wv[kZ]! * k;
      if (!wh[kE] && !wh[kX] && !wh[kY] && !wh[kZ]) { e = 0; }
      continue;
    }
    if (gi === 280) { stopMotion(); const all = !wh[kX] && !wh[kY] && !wh[kZ]; if (all || wh[kX]) x = 0; if (all || wh[kY]) y = 0; if (all || wh[kZ]) z = 0; continue; }
    if (gi === 40) { stopMotion(); const dw = wh[kP] ? wv[kP]! / 1000 : wh[kS] ? wv[kS]! : 0; time += dw; if (curLayer >= 0) layers[curLayer]!.time += dw; continue; }
    if (gi === 100 || gi === 110) {
      // firmware retraction (Klipper / RRF / Marlin FWRETRACT)
      if (gi === 100 && !fwRetracted) { fwRetracted = true; addRetract(0); }
      else if (gi === 110 && fwRetracted) { fwRetracted = false; addRetract(1); }
      continue;
    }
    const arc = gi === 20 || gi === 30;
    if (!(gi === 0 || gi === 10 || arc)) continue;
    const k = inches ? 25.4 : 1;
    let nx = x, ny = y, nz = z;
    if (wh[kX]) nx = absXYZ ? wv[kX]! * k : x + wv[kX]! * k;
    if (wh[kY]) ny = absXYZ ? wv[kY]! * k : y + wv[kY]! * k;
    if (wh[kZ]) nz = absXYZ ? wv[kZ]! * k : z + wv[kZ]! * k;
    if (wh[kF] && wv[kF]! > 0) f = wv[kF]! * k;
    if (wh[kS] && mode === 'laser') { laserPower = wv[kS]!; if (laserPower > maxS) maxS = laserPower; }
    let de = 0;
    if (wh[kE]) {
      const ev = wv[kE]!;
      de = (absE ? ev - e : ev) * flowFactor;
      e = absE ? ev : e + ev;
      hasE = true;
    }
    const dx = nx - x, dy = ny - y, dz = nz - z;
    const xy = dx !== 0 || dy !== 0;
    // ---- layer bookkeeping for files without markers (and the first layer)
    if (de > 1e-7 && xy) {
      if (markerStyle === 'none' && (curLayer < 0 || nz > layerZs[curLayer]! + 1e-4)) newLayer(nz, li);
      // a layer's height is where its first extrusion happens
      const L = curLayer >= 0 ? layers[curLayer]! : null;
      if (L && L.segs === 0) {
        const prevZ = curLayer > 0 ? layerZs[curLayer - 1]! : 0;
        layerZs[curLayer] = nz; L.z = nz;
        if (!L.height) L.height = nz - prevZ > 1e-4 ? nz - prevZ : layerHeight;
        layerHeight = L.height;
      }
    } else if (mode !== 'fdm' && xy) {
      // laser / CNC: a pass per Z level
      const cutting = mode === 'laser' ? (gi !== 0 && laserOn && laserPower > 0) : gi !== 0;
      if (cutting && (curLayer < 0 || Math.abs(nz - layerZs[curLayer]!) > 1e-4)) newLayer(nz, li);
    } else if (mode === 'cnc' && !xy && dz < 0 && gi !== 0 && (curLayer < 0 || Math.abs(nz - layerZs[curLayer]!) > 1e-4)) newLayer(nz, li);
    // ---- the move
    const len3 = Math.hypot(dx, dy, dz);
    if (!xy && dz === 0) {
      // E-only: retraction / un-retraction (time at the feedrate)
      if (de < -1e-6) addRetract(0);
      else if (de > 1e-6) addRetract(1);
      const el = Math.abs(de);
      if (el > 0) { stopMotion(); const t = el / Math.max(0.1, f / 60); time += t; if (curLayer >= 0) layers[curLayer]!.time += t; }
      continue;
    }
    const vReq = (f / 60) * speedFactor;
    // extrusion before the first layer marker is start code (purge line): counted, not drawn
    if (de > 1e-7 && xy && curLayer < 0) filament[curTool] = (filament[curTool] ?? 0) + de;
    const extruding = de > 1e-7 && xy && curLayer >= 0;
    const burning = mode === 'laser' && gi !== 0 && laserOn && laserPower > 0;
    const cutting = mode === 'cnc' && gi !== 0 && (spindleOn || !hasSpindle);
    const feat = extruding ? curType : burning ? F_LASER : cutting ? (xy ? F_CUT : F_PLUNGE) : -1;
    const a = feat < 0 && travelAccel > 0 ? travelAccel : accel;
    if (arc && xy) {
      let cx: number, cy: number;
      if (wh[kR]) {
        const r = wv[kR]! * k, d = Math.hypot(dx, dy);
        const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4));
        const mx = (x + nx) / 2, my = (y + ny) / 2;
        const sgn = (gi === 20) === r > 0 ? 1 : -1;
        cx = mx - (sgn * h * dy) / d; cy = my + (sgn * h * dx) / d;
      } else { cx = x + (wh[kI] ? wv[kI]! * k : 0); cy = y + (wh[kJ] ? wv[kJ]! * k : 0); }
      const pts = segArc(cx, cy, x, y, nx, ny, gi === 20);
      let px = x, py = y, pz = z, pf = 0;
      for (const [ax, ay, t] of pts) {
        const az = z + dz * t;
        const l = Math.hypot(ax - px, ay - py, az - pz);
        if (l > 0) {
          let idx = -1;
          if (feat >= 0) idx = addSeg(px, py, pz, ax, ay, az, de * (t - pf), l, li, feat);
          else addTravel(px, py, pz, ax, ay, az, li);
          plan(ax - px, ay - py, az - pz, l, vReq, a, idx, Math.max(0, feat));
        }
        px = ax; py = ay; pz = az; pf = t;
      }
    } else if (len3 > 0) {
      if (feat >= 0 && (xy || feat === F_PLUNGE)) {
        const zStart = feat === F_PLUNGE || Math.abs(dz) <= 1 ? z : nz;
        const idx = addSeg(x, y, zStart, nx, ny, nz, de, len3, li, feat);
        plan(dx, dy, dz, len3, vReq, a, idx, feat);
      } else {
        if (xy || dz !== 0) addTravel(x, y, z, nx, ny, nz, li);
        if (de < -1e-6) addRetract(0);
        plan(dx, dy, dz, len3, vReq, a, -1, 0);
      }
    }
    x = nx; y = ny; z = nz;
  }
  if (curObj !== lastObj) objTransitions.push([li, curObj]);
  flush(0);
  layerStarts.push(n); travelStarts.push(tn); retractStarts.push(rn);
  // drop empty trailing layers (end code markers without moves) but keep empty inner ones
  while (layers.length > 1 && layers[layers.length - 1]!.segs === 0) {
    layers.pop(); layerZs.pop(); layerStarts.splice(layerStarts.length - 2, 1); travelStarts.splice(travelStarts.length - 2, 1); retractStarts.splice(retractStarts.length - 2, 1);
  }
  for (const L of layers) { if (L.tempMin === Infinity) { L.tempMin = 0; L.tempMax = 0; } }
  // fix heights of layers whose height was never set
  for (let i = 0; i < layers.length; i++) if (!layers[i]!.height) layers[i]!.height = i ? Math.max(0, layers[i]!.z - layers[i - 1]!.z) : layers[i]!.z;
  if (!firmware) firmware = mode === 'fdm' ? (slicer === 'Bambu Studio' ? 'bambu' : 'marlin') : 'grbl';
  if (mode === 'laser' && !hasLaser) warnings.push('Laser file without M3/M4: nothing burns.');
  if (!hasE && mode === 'fdm' && n === 0) warnings.push('No extrusion moves found.');
  const rng = (a: Float32Array, cnt: number): [number, number] => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < cnt; i++) { const v = a[i]!; if (v < lo) lo = v; if (v > hi) hi = v; }
    return cnt ? [lo, hi] : [0, 1];
  };
  opt.onProgress?.(1);
  return {
    mode, slicer, firmware, n,
    seg: S.f32.slice(0, n * 6), feature: feature.slice(0, n), tool: tool.slice(0, n), layer: layerA.slice(0, n), speed: speed.slice(0, n), width: width.slice(0, n), height: height.slice(0, n),
    temp: temp.slice(0, n), fan: fanA.slice(0, n), flow: flow.slice(0, n), obj: obj.slice(0, n), line: lineA.slice(0, n), tEnd: tEnd.slice(0, n),
    travel: T.f32.slice(0, tn * 6), travelLayer: travelLayer.slice(0, tn), travelLine: travelLine.slice(0, tn),
    retract: R.f32.slice(0, rn * 3), retractKind: retractKind.slice(0, rn), retractLayer: retractLayer.slice(0, rn),
    layerStart: Uint32Array.from(layerStarts), travelStart: Uint32Array.from(travelStarts), retractStart: Uint32Array.from(retractStarts),
    layerZ: Float32Array.from(layerZs), layers, objects, labels, objTransitions,
    filament: Array.from(filament, (v) => v ?? 0), filamentDiameter: filDia, featureTime, featureLength, time,
    slicerTime, slicerFilamentMm, slicerFilamentG, progress, toolChanges, lineCount: li + 1,
    bounds: n ? bounds : [0, 0, 0, 0, 0, 0],
    ranges: { speed: rng(speed, n), temp: rng(temp, n), fan: rng(fanA, n), flow: rng(flow, n), width: rng(width, n), height: rng(height, n) },
    warnings,
  };
}

/** Typed arrays of a parse (for transferring from the worker). */
export function transferables(p: GParsed): ArrayBuffer[] {
  return [p.seg, p.feature, p.tool, p.layer, p.speed, p.width, p.height, p.temp, p.fan, p.flow, p.obj, p.line, p.tEnd, p.travel, p.travelLayer, p.travelLine, p.retract, p.retractKind, p.retractLayer, p.layerStart, p.travelStart, p.retractStart, p.layerZ].map((a) => a.buffer as ArrayBuffer);
}
