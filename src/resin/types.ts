// Resin (masked SLA / LCD) printing: printers, settings and results.

export interface ResinPrinter {
  id: string;
  name: string;
  /** Screen pixels across X and Y, and the size of the lit area (mm). */
  resX: number;
  resY: number;
  width: number;
  depth: number;
  height: number;
  /** File the printer reads. */
  format: 'sl1' | 'png' | 'ctb' | 'goo';
  /** The screen shows the picture mirrored. */
  mirror?: boolean;
  custom?: boolean;
}

/** Published screen sizes. Check them against your printer's manual. */
export const RESIN_PRINTERS: ResinPrinter[] = [
  { id: 'prusa-sl1s', name: 'Original Prusa SL1S Speed', resX: 1620, resY: 2560, width: 82.62, depth: 130.56, height: 150, format: 'sl1' },
  { id: 'prusa-sl1', name: 'Original Prusa SL1', resX: 1440, resY: 2560, width: 68.04, depth: 120.96, height: 150, format: 'sl1' },
  { id: 'elegoo-mars3', name: 'Elegoo Mars 3', resX: 4098, resY: 2560, width: 143.43, depth: 89.6, height: 175, format: 'ctb' },
  { id: 'elegoo-saturn2', name: 'Elegoo Saturn 2', resX: 7680, resY: 4320, width: 218.88, depth: 123.12, height: 250, format: 'ctb' },
  { id: 'elegoo-mars4u', name: 'Elegoo Mars 4 Ultra', resX: 8520, resY: 4320, width: 153.36, depth: 77.76, height: 165, format: 'goo' },
  { id: 'elegoo-saturn3u', name: 'Elegoo Saturn 3 Ultra', resX: 11520, resY: 5120, width: 218.88, depth: 122.88, height: 260, format: 'goo' },
  { id: 'anycubic-monox', name: 'Anycubic Photon Mono X', resX: 3840, resY: 2400, width: 192, depth: 120, height: 245, format: 'png' },
  { id: 'phrozen-mini8k', name: 'Phrozen Sonic Mini 8K', resX: 7500, resY: 3240, width: 165, depth: 72, height: 180, format: 'ctb' },
];

export interface DrainHole { id: string; at: [number, number, number]; dir: [number, number, number]; diameter: number }

export interface ResinSettings {
  layer: number;
  bottomLayers: number;
  /** Seconds of light per layer. */
  bottomExposure: number;
  exposure: number;
  /** Lift after each layer (mm) and its speeds (mm/min); pause with the light off (s). */
  lift: number;
  liftSpeed: number;
  retractSpeed: number;
  lightOff: number;
  /** Grey edge pixels: 1 = off, otherwise samples across each pixel. */
  antialias: number;
  hollow: { on: boolean; wall: number; drains: DrainHole[] };
  supports: { on: boolean; lift: number; density: number; angle: number; tip: number; tipLength: number; shaft: number; raft: number; minis: boolean };
  /** Resin: density (g/ml) and price per litre. */
  resin: { name: string; density: number; price: number };
}

export const DEFAULT_RESIN: ResinSettings = {
  layer: 0.05, bottomLayers: 4, bottomExposure: 30, exposure: 2.5, lift: 6, liftSpeed: 65, retractSpeed: 150, lightOff: 0.5, antialias: 4,
  hollow: { on: false, wall: 2, drains: [] },
  supports: { on: true, lift: 5, density: 5, angle: 40, tip: 0.4, tipLength: 2.5, shaft: 1.2, raft: 1, minis: true },
  resin: { name: 'Standard grey', density: 1.12, price: 35 },
};

export interface Island { layer: number; x: number; y: number; area: number }

export interface ResinResult {
  layers: number;
  /** Lit area per layer (mm²). */
  areas: Float32Array;
  /** PNG per layer. */
  images: Blob[];
  volume: number;
  time: number;
  islands: Island[];
  /** Cavities with no drain hole (resin and pressure stay trapped). */
  closedCavities: number;
  supportPoints: number;
  /** Model + supports as one soup (preview). */
  mesh: Float32Array;
  supportMesh: Float32Array;
  warnings: string[];
}
