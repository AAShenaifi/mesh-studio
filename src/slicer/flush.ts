// How much filament is purged when a shared nozzle changes from one filament to another.
import type { FlushSettings } from './store';

const cell = (f: FlushSettings, from: number, to: number) => {
  const v = f.matrix[from]?.[to];
  return typeof v === 'number' && v >= 0 ? v * f.multiplier : undefined;
};

/** Filament length (mm) for a change G-code; 60 mm when no volume is set for the pair. */
export function flushLength(f: FlushSettings, from: number, to: number, diameter: number): number {
  const v = cell(f, from, to);
  if (v === undefined) return 60;
  return Math.round(Math.min(400, v / (Math.PI * (diameter / 2) ** 2)) * 10) / 10;
}

/** Prime-tower volume per filament: the tower has one value per filament, so the largest change into it counts. */
export function towerVolumes(f: FlushSettings, slots: number): number[] | undefined {
  if (!f.matrix.length) return undefined;
  return Array.from({ length: slots }, (_, to) => Math.max(15, ...Array.from({ length: slots }, (_, from) => (from === to ? 0 : cell(f, from, to) ?? 0))));
}

/** Starting volumes (mm³) from the colours: a light colour after a dark one needs the most. */
export function estimateFlush(colors: string[]): number[][] {
  const rgb = colors.map((c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16) / 255 || 0));
  const lum = (c: number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  return rgb.map((a, i) => rgb.map((b, j) => {
    if (i === j) return 0;
    const d = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!) / Math.sqrt(3);
    return Math.round((60 + 240 * d + 300 * Math.max(0, lum(b) - lum(a))) / 10) * 10;
  }));
}
