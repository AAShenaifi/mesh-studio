/** Feature types shown in the preview (Cura ;TYPE: names plus our extras). */
export const FEATURES = [
  { id: 'WALL-OUTER', label: 'Outer wall', color: '#ff8a3d' },
  { id: 'WALL-INNER', label: 'Inner wall', color: '#ffd166' },
  { id: 'SKIN', label: 'Top / bottom skin', color: '#ef476f' },
  { id: 'FILL', label: 'Sparse infill', color: '#9b5de5' },
  { id: 'SUPPORT', label: 'Support', color: '#2ec4b6' },
  { id: 'SUPPORT-INTERFACE', label: 'Support interface', color: '#56cfe1' },
  { id: 'SKIRT', label: 'Skirt / brim', color: '#80ed99' },
  { id: 'PRIME-TOWER', label: 'Prime tower', color: '#a3a3a3' },
  { id: 'BRIDGE', label: 'Bridge', color: '#4cc9f0' },
  { id: 'IRONING', label: 'Ironing', color: '#f15bb5' },
  { id: 'OTHER', label: 'Other', color: '#c0c0c0' },
] as const;
export const FEATURE_INDEX = new Map<string, number>(FEATURES.map((f, i) => [f.id, i]));

/** PrusaSlicer / OrcaSlicer / Bambu Studio / SuperSlicer ;TYPE: names → our feature ids. */
const OTHER_TYPES: Array<[RegExp, string]> = [
  [/^(external perimeter|outer wall)/i, 'WALL-OUTER'],
  [/^(perimeter|inner wall|overhang (perimeter|wall)|gap ?fill|thin wall)/i, 'WALL-INNER'],
  [/^(bridge|internal bridge)/i, 'BRIDGE'],
  [/^(solid infill|internal solid infill|top solid infill|top surface|bottom surface)/i, 'SKIN'],
  [/^(internal infill|sparse infill|infill)/i, 'FILL'],
  [/^support (material )?interface|^support transition/i, 'SUPPORT-INTERFACE'],
  [/^support/i, 'SUPPORT'],
  [/^(skirt|brim)/i, 'SKIRT'],
  [/^(wipe tower|prime tower)/i, 'PRIME-TOWER'],
  [/^ironing/i, 'IRONING'],
];
export function featureOf(name: string): number {
  const own = FEATURE_INDEX.get(name);
  if (own !== undefined) return own;
  for (const [re, id] of OTHER_TYPES) if (re.test(name)) return FEATURE_INDEX.get(id)!;
  return FEATURE_INDEX.get('OTHER')!;
}

export interface ParsedGcode {
  /** Extrusion segments: x0 y0 z0 x1 y1 z1 per segment. */
  seg: Float32Array;
  /** Per segment: feature index, tool, layer, feed (mm/s), width (mm), height (mm). */
  feature: Uint8Array;
  tool: Uint8Array;
  layer: Uint32Array;
  speed: Float32Array;
  width: Float32Array;
  height: Float32Array;
  /** Travel moves (x0 y0 z0 x1 y1 z1) and the layer each belongs to. */
  travel: Float32Array;
  travelLayer: Uint32Array;
  /** First segment index of each layer (+ one past the end); same for travel. */
  layerStart: Uint32Array;
  travelStart: Uint32Array;
  layerZ: Float32Array;
  /** Filament per tool in mm of filament. */
  filament: number[];
  /** Simple time estimate in seconds per feature (relative shares). */
  featureTime: number[];
  featureLength: number[];
  estimatedTime: number;
  toolChanges: number;
  bounds: [number, number, number, number, number, number];
}

/** Parses Cura-style G-code into preview arrays (absolute or relative extrusion). */
export function parseGcode(text: string): ParsedGcode {
  let cap = 1 << 16;
  let seg = new Float32Array(cap * 6), feature = new Uint8Array(cap), tool = new Uint8Array(cap), layerA = new Uint32Array(cap);
  let speed = new Float32Array(cap), width = new Float32Array(cap), height = new Float32Array(cap);
  let tcap = 1 << 15;
  let travel = new Float32Array(tcap * 6), travelLayer = new Uint32Array(tcap);
  let n = 0, tn = 0;
  const grow = () => {
    cap *= 2;
    const g = <T extends Float32Array | Uint8Array | Uint32Array>(a: T, k = 1): T => {
      const b = new (a.constructor as new (n: number) => T)(cap * k);
      b.set(a);
      return b;
    };
    seg = g(seg, 6); feature = g(feature); tool = g(tool); layerA = g(layerA); speed = g(speed); width = g(width); height = g(height);
  };
  const growT = () => {
    tcap *= 2;
    const a = new Float32Array(tcap * 6); a.set(travel); travel = a;
    const b = new Uint32Array(tcap); b.set(travelLayer); travelLayer = b;
  };

  let x = 0, y = 0, z = 0, e = 0, f = 1800;
  let absXYZ = true, absE = true;
  let curTool = 0, curType = FEATURE_INDEX.get('OTHER')!, curLayer = 0;
  let layerHeight = 0.2;
  const layerStarts: number[] = [], travelStarts: number[] = [], layerZs: number[] = [];
  let seenLayer = false;
  const filament: number[] = [];
  const featureTime = new Array(FEATURES.length).fill(0), featureLength = new Array(FEATURES.length).fill(0);
  let time = 0, toolChanges = 0;
  let filDia = 1.75;
  const bounds: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

  // Cura marks layers with ;LAYER:n, Prusa / Orca / Bambu Studio with ;LAYER_CHANGE
  const curaLayers = text.includes('\n;LAYER:') || text.startsWith(';LAYER:');
  let newLayer = false, prevLayerZ = 0;
  const lines = text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    let line = lines[li]!;
    if (line.charCodeAt(0) === 59 /* ; */) {
      if (curaLayers ? line.startsWith(';LAYER:') : line.startsWith(';LAYER_CHANGE')) {
        const L = curaLayers ? parseInt(line.slice(7), 10) : layerStarts.length;
        if (Number.isFinite(L)) {
          newLayer = true;
          curLayer = layerStarts.length;
          layerStarts.push(n);
          travelStarts.push(tn);
          layerZs.push(z);
          seenLayer = true;
        }
      } else if (line.startsWith(';TYPE:')) {
        curType = featureOf(line.slice(6).trim());
      } else if (line.startsWith(';FILAMENT_DIAMETER') || line.startsWith(';Filament diameter')) {
        const m = /([\d.]+)/.exec(line);
        if (m) filDia = +m[1]!;
      }
      continue;
    }
    const sc = line.indexOf(';');
    if (sc >= 0) line = line.slice(0, sc);
    line = line.trim();
    if (!line) continue;
    const c0 = line.charCodeAt(0);
    if (c0 === 84 /* T */) {
      const t = parseInt(line.slice(1), 10);
      if (Number.isFinite(t) && t !== curTool) {
        curTool = t;
        toolChanges++;
      }
      continue;
    }
    if (c0 !== 71 /* G */ && c0 !== 77 /* M */) continue;
    const parts = line.split(/\s+/);
    const cmd = parts[0]!;
    if (cmd === 'G90') { absXYZ = true; absE = true; continue; }
    if (cmd === 'G91') { absXYZ = false; absE = false; continue; }
    if (cmd === 'M82') { absE = true; continue; }
    if (cmd === 'M83') { absE = false; continue; }
    if (cmd === 'G92') {
      for (const p of parts.slice(1)) {
        const v = parseFloat(p.slice(1));
        if (p[0] === 'E') e = v;
        else if (p[0] === 'X') x = v;
        else if (p[0] === 'Y') y = v;
        else if (p[0] === 'Z') z = v;
      }
      continue;
    }
    if (cmd !== 'G0' && cmd !== 'G1' && cmd !== 'G00' && cmd !== 'G01') continue;
    let nx = x, ny = y, nz = z, ne: number | null = null;
    for (let i = 1; i < parts.length; i++) {
      const p = parts[i]!;
      const v = parseFloat(p.slice(1));
      if (!Number.isFinite(v)) continue;
      switch (p.charCodeAt(0)) {
        case 88: nx = absXYZ ? v : x + v; break;
        case 89: ny = absXYZ ? v : y + v; break;
        case 90: nz = absXYZ ? v : z + v; break;
        case 69: ne = v; break;
        case 70: f = v; break;
      }
    }
    const de = ne === null ? 0 : absE ? ne - e : ne;
    if (ne !== null) e = absE ? ne : e + ne;
    const dx = nx - x, dy = ny - y, dz = nz - z;
    const len = Math.hypot(dx, dy, dz);
    if (newLayer && de > 1e-6 && (dx || dy)) {
      // a layer is as thick as the step from the previous layer's first extrusion height
      newLayer = false;
      if (nz > prevLayerZ + 1e-4) layerHeight = nz - prevLayerZ;
      prevLayerZ = nz;
    }
    if (len > 0) {
      const v = f / 60;
      const t = len / Math.max(1, v);
      time += t;
      if (de > 1e-6 && (dx || dy)) {
        // purge lines and other start-code extrusion (before the first layer) are not part of the print
        if (!seenLayer) {
          x = nx; y = ny; z = nz;
          continue;
        }
        if (n >= cap) grow();
        // non-planar moves (spiral vase, Z anti-aliasing) keep their start height; layer jumps do not
        seg[n * 6] = x; seg[n * 6 + 1] = y; seg[n * 6 + 2] = Math.abs(nz - z) <= 1 ? z : nz; seg[n * 6 + 3] = nx; seg[n * 6 + 4] = ny; seg[n * 6 + 5] = nz;
        feature[n] = curType;
        tool[n] = curTool;
        layerA[n] = curLayer;
        speed[n] = v;
        const lh = Math.max(0.04, Math.min(1.5, layerHeight));
        const area = (de * Math.PI * filDia * filDia) / 4;
        width[n] = Math.max(0.1, Math.min(3, area / (len * lh) + lh * (1 - Math.PI / 4)));
        height[n] = lh;
        n++;
        filament[curTool] = (filament[curTool] ?? 0) + de;
        featureTime[curType] += t;
        featureLength[curType] += len;
        if (nx < bounds[0]) bounds[0] = nx;
        if (ny < bounds[1]) bounds[1] = ny;
        if (nz < bounds[2]) bounds[2] = nz;
        if (nx > bounds[3]) bounds[3] = nx;
        if (ny > bounds[4]) bounds[4] = ny;
        if (nz > bounds[5]) bounds[5] = nz;
      } else if (de <= 0 && seenLayer && (dx || dy)) {
        if (tn >= tcap) growT();
        travel[tn * 6] = x; travel[tn * 6 + 1] = y; travel[tn * 6 + 2] = z; travel[tn * 6 + 3] = nx; travel[tn * 6 + 4] = ny; travel[tn * 6 + 5] = nz;
        travelLayer[tn] = curLayer;
        tn++;
      }
    }
    x = nx; y = ny; z = nz;
  }
  layerStarts.push(n);
  travelStarts.push(tn);
  // a layer's height is where its first extrusion happens
  for (let l = 0; l < layerZs.length; l++) if (layerStarts[l]! < layerStarts[l + 1]!) layerZs[l] = seg[layerStarts[l]! * 6 + 2]!;
  return {
    seg: seg.slice(0, n * 6), feature: feature.slice(0, n), tool: tool.slice(0, n), layer: layerA.slice(0, n), speed: speed.slice(0, n), width: width.slice(0, n), height: height.slice(0, n),
    travel: travel.slice(0, tn * 6), travelLayer: travelLayer.slice(0, tn),
    layerStart: Uint32Array.from(layerStarts), travelStart: Uint32Array.from(travelStarts), layerZ: Float32Array.from(layerZs),
    filament: Array.from(filament, (v) => v ?? 0), featureTime, featureLength, estimatedTime: time, toolChanges,
    bounds: n ? bounds : [0, 0, 0, 0, 0, 0],
  };
}
