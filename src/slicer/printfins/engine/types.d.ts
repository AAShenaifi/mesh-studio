declare module './fins.js' {
  export function buildFins(topo: any, result: any, rot: number[], opts?: Record<string, any>): any;
  export function applyTunables(t?: Record<string, any>): void;
}
declare module './overhangs.js' {
  export const IDENTITY3: number[];
  export function buildTopology(geometry: any): any;
  export function analyze(topo: any, thresholdDeg?: number, rot?: number[]): any;
}
declare module './orient.js' {
  export function suggestOrientations(topo: any, opts?: { top?: number; threshold?: number }): Array<{
    rot: number[];
    label?: string;
    score?: number;
    overArea?: number;
    bedArea?: number;
    finCount?: number;
    tines?: number;
  }>;
}
declare module './nozzle.js' {
  export function applyNozzle(nozzleMm: number): void;
}
declare module './materials.js' {
  export const MATERIAL: Record<'pla' | 'petg', { padH: number; padGrab: number; propGap: number; density: number }>;
}
