/**
 * "Fastest" one-click process: the thickest draft layer, two walls, thin top/bottom,
 * 10 % grid infill, no skirt/brim, no Z-hop, no ironing, and every speed pushed to
 * what the printer and the loaded filaments can melt (volumetric flow cap).
 * Supports are left as the user set them, so parts that need them still get them.
 */
import type { PrinterPreset } from './data/printers';
import type { Material } from './data/materials';
import { presetsFor } from './data/process';
import type { Layer } from './settings/stack';

/** Keys the Fastest button writes (revert removes exactly these, then restores the old values). */
export const FASTEST_KEYS = [
  'layer_height', 'wall_line_count', 'top_layers', 'bottom_layers', 'infill_sparse_density', 'infill_pattern',
  'speed_print', 'speed_infill', 'speed_wall_0', 'speed_wall_x', 'speed_topbottom', 'speed_travel',
  'acceleration_enabled', 'acceleration_print', 'acceleration_wall_0', 'acceleration_travel',
  'retraction_hop_enabled', 'adhesion_type', 'ironing_enabled',
] as const;

/** The draft preset with the thickest layer for this nozzle (0.28 mm on a 0.4 mm nozzle). */
export function fastestPresetId(nozzle: number): string {
  const ps = presetsFor(nozzle);
  return ps.reduce((a, b) => (b.layer > a.layer ? b : a)).id;
}

export function fastestSettings(printer: PrinterPreset, nozzle: number, materials: Material[]): Layer {
  const layer = presetsFor(nozzle).find((p) => p.id === fastestPresetId(nozzle))!.layer;
  const flow = Math.min(printer.maxFlow * (nozzle >= 0.6 ? 1.3 : nozzle <= 0.25 ? 0.4 : 1), ...materials.map((m) => m.maxFlow));
  const vmax = flow / (nozzle * layer);
  const cap = (v: number) => Math.round(Math.max(10, Math.min(v, vmax, printer.speed)));
  const accel = printer.accel;
  return {
    layer_height: layer,
    wall_line_count: 2,
    top_layers: 3,
    bottom_layers: 3,
    infill_sparse_density: 10,
    infill_pattern: 'grid',
    speed_print: cap(printer.speed),
    speed_infill: cap(printer.speed),
    speed_wall_0: cap(250),
    speed_wall_x: cap(350),
    speed_topbottom: cap(250),
    speed_travel: Math.round(printer.travel),
    acceleration_enabled: true,
    acceleration_print: Math.round(Math.min(accel, 12000)),
    acceleration_wall_0: Math.round(Math.min(accel, 8000)),
    acceleration_travel: Math.round(accel),
    retraction_hop_enabled: false,
    adhesion_type: 'none',
    ironing_enabled: false,
  };
}

/** True when the current user layer still holds every Fastest value. */
export function isFastest(user: Layer, want: Layer): boolean {
  return Object.entries(want).every(([k, v]) => user[k] === v);
}
