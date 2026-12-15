// CAM workspace data model: setup (stock, work origin, machine), tool library and operations.
// All lengths in millimetres, feeds in mm/min, angles in degrees. World frame is Z up (same as the Model and CAD tabs).

export type ToolType = 'flat' | 'ball' | 'bull' | 'vbit' | 'drill' | 'chamfer' | 'thread' | 'tap' | 'laser' | 'plasma' | 'knife';

export interface Tool {
  id: string;
  /** Tool / pocket number written as T<n>. */
  number: number;
  name: string;
  type: ToolType;
  diameter: number;
  flutes: number;
  /** Bull-nose corner radius. */
  cornerRadius: number;
  /** Included angle (V-bit, chamfer mill, drill point). */
  angle: number;
  /** Flat tip diameter of a chamfer mill / V-bit. */
  tipDiameter: number;
  fluteLength: number;
  /** Length from the tip to the holder face. */
  stickout: number;
  holderDiameter: number;
  rpm: number;
  feed: number;
  plunge: number;
  stepdown: number;
  stepover: number;
  /** Chip load per tooth (feeds & speeds). */
  chipLoad: number;
  /** Laser / plasma kerf width or drag-knife blade offset. */
  kerf: number;
}

export type PostKind = 'grbl' | 'linuxcnc' | 'marlin' | 'fanuc';

export interface Machine {
  id: string;
  name: string;
  post: PostKind;
  rapidXY: number;
  rapidZ: number;
  maxFeed: number;
  maxRpm: number;
  /** Seconds per tool change (time estimate). */
  toolChange: number;
  /** Laser S value at 100 % power. */
  laserMax: number;
  travel: [number, number, number];
  /** Write circles as G2 / G3 arcs instead of many short lines. */
  arcs?: boolean;
  /** Seconds to wait after the spindle starts. */
  spinUp?: number;
  /** The rotary axis turns the other way. */
  reverseA?: boolean;
  /** The same for the turntable (C) of a 5-axis machine. */
  reverseC?: boolean;
  /** Shown in the Machine control panel when this machine is selected: prerequisites and safety. */
  connectWarn?: string;
}

/** A clamp or vice jaw: a box measured from the stock's lower left corner, standing on the table. */
export interface Fixture { id: string; name: string; x: number; y: number; w: number; d: number; h: number }

export type OriginKind = 'corner-top' | 'center-top' | 'corner-bottom' | 'center-bottom' | 'model';

export interface Setup {
  stock: { kind: 'box' | 'cylinder'; offXY: number; offTop: number; offBottom: number; diameter: number };
  origin: OriginKind;
  machine: string;
  /** Clearance height above the stock top (rapids between features). */
  clearance: number;
  /** Retract plane above the stock top (plunges start here). */
  retract: number;
  coolant: 'off' | 'flood' | 'mist';
  fixtures: Fixture[];
  /** 4th axis: the part turns about an axis along X through its middle. */
  rotary: { on: boolean; /** 5 axes (3+2): a turntable C sits on the A axis. */ five?: boolean };
  /** Program number for Fanuc-style posts. */
  program: number;
}

export type OpType = 'face' | 'contour' | 'pocket' | 'drill' | 'adaptive' | 'parallel' | 'waterline' | 'engrave' | 'chamfer' | 'cut2d' | 'bore' | 'thread' | 'raster' | 'pencil' | 'tap' | 'rotary' | 'multiaxis';
export type CurveSource = 'silhouette' | 'section' | 'sketch' | 'text' | 'file';

export interface Op {
  id: string;
  name: string;
  type: OpType;
  toolId: string;
  enabled: boolean;
  visible: boolean;
  coolant: 'setup' | 'off' | 'flood' | 'mist';
  /** null = automatic (from the model / stock). */
  topZ: number | null;
  bottomZ: number | null;
  stepdown: number;
  stepover: number;
  leaveRadial: number;
  leaveAxial: number;
  direction: 'climb' | 'conventional';
  // contour
  side: 'outside' | 'inside';
  tabs: { count: number; width: number; height: number };
  leadRadius: number;
  extraDepth: number;
  // pocket / clearing
  strategy: 'offset' | 'zigzag' | 'load';
  angle: number;
  entry: 'plunge' | 'ramp';
  rampAngle: number;
  // drilling
  cycle: 'drill' | 'peck' | 'chipbreak' | 'dwell';
  peck: number;
  dwell: number;
  dMin: number;
  dMax: number;
  breakthrough: number;
  // finishing
  sampleStep: number;
  boundary: 'model' | 'stock';
  // curves (engrave / chamfer / cut2d / contour section)
  source: CurveSource;
  sectionZ: number | null;
  sketchId: string;
  text: { value: string; font: string; size: number; x: number; y: number };
  depth: number;
  // chamfer
  width: number;
  tipOffset: number;
  // laser / plasma / drag knife
  mode: 'laser' | 'plasma' | 'knife';
  kerf: number;
  power: number;
  passes: number;
  zStep: number;
  pierceDelay: number;
  leadIn: number;
  cutZ: number;
  /** Roughing only what this larger, earlier tool could not reach ('' = everything). */
  restTool: string;
  thread: { major: number; pitch: number; left: boolean; passes: number };
  threadSide: 'inside' | 'outside';
  /** Pencil: smallest corner angle that counts. */
  cornerAngle: number;
  /** Continuous rotary work: direction, layers from the stock down, X range (world, null = whole part). */
  rotary: { style: 'around' | 'along'; rough: boolean; x0: number | null; x1: number | null };
  /** Imported drawing (centred on 0, 0) and its scale. */
  file: { name: string; curves: Array<{ pts: Array<[number, number]>; closed: boolean }>; width: number; height: number; note: string } | null;
  fileScale: number;
  image: { name: string; w: number; h: number; data: string } | null;
  raster: { width: number; lines: number; min: number; mode: 'gray' | 'dither'; overscan: number; invert: boolean };
  /** Rotary: the part is turned this far (degrees) for this operation. */
  index: number;
  /** 5 axes: the turntable is turned this far (degrees). */
  index2: number;
  /** 5-axis finishing: most the tool may lean from upright (degrees). */
  tilt?: number;
  /** Rotary: the drawing is wrapped around the round part. */
  wrap: boolean;
}

export interface CamDoc {
  setup: Setup;
  tools: Tool[];
  ops: Op[];
  machines: Machine[];
}

/** Motion into a point: rapid, cutting feed, plunge feed, dwell marker. */
export const RAPID = 0, FEED = 1, PLUNGE = 2;

export interface Hole {
  x: number;
  y: number;
  d: number;
  top: number;
  bottom: number;
  through: boolean;
}

export interface DrillCycle {
  x: number;
  y: number;
  /** R plane, final depth, peck (0 = none). */
  r: number;
  z: number;
  peck: number;
  dwell: number;
  kind: Op['cycle'] | 'tap';
  pitch?: number;
  left?: boolean;
}

export interface OpResult {
  opId: string;
  /** xyz triples (world). */
  pts: Float32Array;
  /** Motion kind into each point (RAPID / FEED / PLUNGE). */
  kind: Uint8Array;
  /** Laser / plasma: beam on for the move into this point. */
  power?: Uint8Array;
  /** Seconds to dwell after arriving at a point (drill dwell, pierce delay). */
  dwell?: Float32Array;
  cycles?: DrillCycle[];
  /** Ordered cut loops (laser preview / SVG / DXF), xy pairs per loop. */
  loops?: Array<{ pts: number[]; closed: boolean; inner: boolean }>;
  /** Wrapped paths: the radius their Y values are measured on. */
  wrapR?: number;
  /** Simultaneous 5 axes: the tool axis (unit xyz, part coordinates) at each point. */
  axis?: Float32Array;
  warnings: string[];
  error?: string;
  feedLen: number;
  rapidLen: number;
  ms: number;
}

export interface StockInfo {
  kind: 'box' | 'cylinder';
  min: [number, number, number];
  max: [number, number, number];
  /** Cylinder centre / radius. */
  cx: number;
  cy: number;
  r: number;
  origin: [number, number, number];
}

export const TOOL_LABEL: Record<ToolType, string> = {
  flat: 'Flat end mill', ball: 'Ball end mill', bull: 'Bull nose', vbit: 'V-bit', drill: 'Drill', chamfer: 'Chamfer mill', thread: 'Thread mill', tap: 'Tap', laser: 'Laser', plasma: 'Plasma torch', knife: 'Drag knife',
};
export const OP_LABEL: Record<OpType, string> = {
  face: 'Facing', contour: '2D Contour', pocket: '2D Pocket', drill: 'Drilling', adaptive: '3D Adaptive rough', parallel: '3D Parallel finish', waterline: '3D Waterline finish', engrave: 'Engrave', chamfer: 'Chamfer / deburr', cut2d: 'Laser / plasma / knife', bore: 'Hole milling (helix)', thread: 'Thread milling', raster: 'Laser picture', pencil: '3D Pencil (inside corners)', tap: 'Tapping', rotary: 'Rotary (4th axis, continuous)', multiaxis: '5-axis finish (simultaneous)',
};

let seq = 0;
export const camId = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function defaultTool(type: ToolType, number: number, diameter = 6): Tool {
  const cutter = type === 'laser' || type === 'plasma' || type === 'knife';
  const base: Tool = {
    id: camId('t'), number, name: `${TOOL_LABEL[type]} Ø${diameter}`, type, diameter, flutes: 2, cornerRadius: type === 'bull' ? Math.min(1, diameter / 4) : 0,
    angle: type === 'vbit' ? 60 : type === 'chamfer' ? 90 : type === 'drill' ? 118 : 0, tipDiameter: type === 'chamfer' ? 0.5 : 0,
    fluteLength: Math.max(10, diameter * 3), stickout: Math.max(20, diameter * 5), holderDiameter: 32, rpm: 12000, feed: 800, plunge: 300,
    stepdown: Math.max(0.5, diameter / 3), stepover: diameter * 0.4, chipLoad: 0.04, kerf: type === 'laser' ? 0.15 : type === 'plasma' ? 1.5 : type === 'knife' ? 0.25 : 0,
  };
  if (type === 'drill') { base.flutes = 2; base.feed = 150; base.plunge = 150; base.rpm = 3000; }
  if (type === 'tap') { base.rpm = 300; base.feed = 300; base.plunge = 300; }
  if (type === 'vbit' || type === 'chamfer') { base.stepdown = 1; base.feed = 600; }
  if (cutter) { base.name = TOOL_LABEL[type]; base.diameter = base.kerf; base.flutes = 0; base.rpm = 0; base.feed = type === 'plasma' ? 2000 : 1200; base.plunge = 1000; base.stepdown = 1; base.stepover = 0; }
  return base;
}

const STEPCRAFT_WARN =
  'STEPCRAFT: this drives the machine only if its controller runs GRBL or grblHAL. A stock STEPCRAFT uses WinPC-NC or UCCNC (UC100), whose USB protocols are closed and cannot be driven from a browser. ' +
  'Never plug or unplug the 15-pin I/O (DB15) connector while the machine is powered. ' +
  'Spindle speed is set on the AMB/AMP dial unless a PWM speed line is wired to the controller — otherwise the S word in the program has no effect.';

export const DEFAULT_MACHINES: Machine[] = [
  { id: 'grbl', name: 'Generic GRBL router', post: 'grbl', rapidXY: 3000, rapidZ: 1000, maxFeed: 3000, maxRpm: 24000, toolChange: 30, laserMax: 1000, travel: [300, 300, 80] },
  { id: 'linuxcnc', name: 'Mach3 / LinuxCNC mill', post: 'linuxcnc', rapidXY: 5000, rapidZ: 3000, maxFeed: 5000, maxRpm: 24000, toolChange: 20, laserMax: 1000, travel: [600, 400, 150] },
  { id: 'marlin', name: 'Marlin laser / CNC', post: 'marlin', rapidXY: 6000, rapidZ: 600, maxFeed: 6000, maxRpm: 12000, toolChange: 30, laserMax: 255, travel: [400, 400, 60] },
  { id: 'fanuc', name: 'Fanuc-style VMC', post: 'fanuc', rapidXY: 15000, rapidZ: 10000, maxFeed: 10000, maxRpm: 12000, toolChange: 6, laserMax: 1000, travel: [800, 500, 500] },
  // STEPCRAFT D-series. These talk GRBL only if the machine has a GRBL/grblHAL controller — a stock
  // STEPCRAFT uses WinPC-NC or UCCNC (closed USB protocols a browser cannot drive). Travels are nominal
  // (D-series parameter tables, Z 132 mm); confirm and edit for your exact model. See connectWarn.
  { id: 'stepcraft-420', name: 'STEPCRAFT D.420 (GRBL)', post: 'grbl', rapidXY: 2400, rapidZ: 1200, maxFeed: 2000, maxRpm: 25000, toolChange: 60, laserMax: 1000, travel: [298, 415, 132], connectWarn: STEPCRAFT_WARN },
  { id: 'stepcraft-600', name: 'STEPCRAFT D.600 (GRBL)', post: 'grbl', rapidXY: 2400, rapidZ: 1200, maxFeed: 2000, maxRpm: 25000, toolChange: 60, laserMax: 1000, travel: [417, 596, 132], connectWarn: STEPCRAFT_WARN },
  { id: 'stepcraft-840', name: 'STEPCRAFT D.840 (GRBL)', post: 'grbl', rapidXY: 2400, rapidZ: 1200, maxFeed: 2000, maxRpm: 25000, toolChange: 60, laserMax: 1000, travel: [594, 833, 132], connectWarn: STEPCRAFT_WARN },
];

export function defaultOp(type: OpType, toolId: string, tool?: Tool): Op {
  const d = tool?.diameter ?? 6;
  return {
    id: camId('o'), name: OP_LABEL[type], type, toolId, enabled: true, visible: true, coolant: 'setup', topZ: null, bottomZ: null,
    stepdown: tool?.stepdown ?? 2, stepover: tool?.stepover ?? d * 0.4, leaveRadial: type === 'adaptive' ? 0.5 : 0, leaveAxial: type === 'adaptive' ? 0.3 : 0, direction: 'climb',
    side: 'outside', tabs: { count: 0, width: 4, height: 1.5 }, leadRadius: type === 'contour' ? Math.max(1, d / 2) : 0, extraDepth: 0,
    strategy: 'offset', angle: 0, entry: 'ramp', rampAngle: 3,
    cycle: 'peck', peck: Math.max(1, d / 2), dwell: 0.5, dMin: 0, dMax: 0, breakthrough: 0.5,
    sampleStep: Math.min(1, Math.max(0.2, d / 8)), boundary: 'model',
    source: type === 'engrave' ? 'text' : type === 'cut2d' ? 'section' : 'silhouette', sectionZ: null, sketchId: '',
    text: { value: 'CAM', font: 'cairo-bold', size: 10, x: 0, y: 0 }, depth: type === 'engrave' ? 0.5 : 1,
    width: 0.5, tipOffset: 0.3,
    mode: 'laser', kerf: tool?.kerf ?? 0.15, power: 80, passes: 1, zStep: 0, pierceDelay: 0.5, leadIn: 0, cutZ: 0,
    restTool: '', threadSide: 'inside', cornerAngle: 20, rotary: { style: 'around', rough: false, x0: null, x1: null }, index2: 0, thread: { major: 6, pitch: 1, left: false, passes: 3 }, file: null, fileScale: 1, image: null, raster: { width: 40, lines: 8, min: 0, mode: 'gray', overscan: 3, invert: false }, index: 0, wrap: false,
  };
}

export function defaultDoc(): CamDoc {
  const t1 = defaultTool('flat', 1, 6);
  const t2 = defaultTool('ball', 2, 6);
  const t3 = defaultTool('drill', 3, 6);
  const t4 = defaultTool('vbit', 4, 6);
  const t5 = defaultTool('chamfer', 5, 6);
  const t6 = defaultTool('laser', 6);
  return {
    setup: { stock: { kind: 'box', offXY: 2, offTop: 1, offBottom: 0, diameter: 0 }, origin: 'corner-top', machine: 'grbl', clearance: 10, retract: 2, coolant: 'off', program: 1001, fixtures: [], rotary: { on: false } },
    tools: [t1, t2, t3, t4, t5, t6],
    ops: [],
    machines: DEFAULT_MACHINES.map((m) => ({ ...m, travel: [...m.travel] as [number, number, number] })),
  };
}

/** Feeds & speeds: spindle speed from surface speed, feed from chip load × teeth × rpm. */
export function feedsSpeeds(t: Pick<Tool, 'diameter' | 'flutes'>, cuttingSpeed: number, chipLoad: number, maxRpm = Infinity) {
  const rpm = Math.min(maxRpm, Math.round((cuttingSpeed * 1000) / (Math.PI * Math.max(0.1, t.diameter))));
  const feed = Math.round(rpm * Math.max(1, t.flutes) * chipLoad);
  return { rpm, feed, plunge: Math.round(feed / 3) };
}

/** Material presets: cutting speed (m/min) and chip load per tooth for a 6 mm cutter (scaled with diameter). */
export const MATERIALS: Array<{ id: string; label: string; vc: number; chip6: number }> = [
  { id: 'softwood', label: 'Softwood', vc: 500, chip6: 0.12 },
  { id: 'hardwood', label: 'Hardwood / MDF', vc: 400, chip6: 0.08 },
  { id: 'acrylic', label: 'Acrylic', vc: 300, chip6: 0.07 },
  { id: 'hdpe', label: 'HDPE / Delrin', vc: 350, chip6: 0.1 },
  { id: 'aluminium', label: 'Aluminium 6061', vc: 250, chip6: 0.04 },
  { id: 'brass', label: 'Brass', vc: 150, chip6: 0.04 },
  { id: 'steel', label: 'Mild steel', vc: 80, chip6: 0.025 },
];
export const chipFor = (mat: (typeof MATERIALS)[number], d: number) => +(mat.chip6 * Math.min(2, Math.max(0.25, d / 6))).toFixed(4);
