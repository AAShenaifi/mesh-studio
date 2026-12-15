import type { Layer } from '../settings/stack';
import type { Material } from './materials';
import type { PrinterPreset } from './printers';

/** Quality presets per nozzle (layer heights), like the 0.08 / 0.12 / 0.16 / 0.20 / 0.24 / 0.28 mm profiles. */
export interface ProcessPreset {
  id: string;
  label: string;
  layer: number;
  /** strength: extra walls / infill; speed: faster, fewer walls. */
  style: 'detail' | 'standard' | 'strength' | 'draft';
}

export function presetsFor(nozzle: number): ProcessPreset[] {
  const k = nozzle / 0.4;
  const r = (x: number) => Math.round(x * k * 100) / 100;
  return [
    { id: 'extra-fine', label: `${r(0.08).toFixed(2)} mm Extra fine`, layer: r(0.08), style: 'detail' },
    { id: 'fine', label: `${r(0.12).toFixed(2)} mm Fine`, layer: r(0.12), style: 'detail' },
    { id: 'optimal', label: `${r(0.16).toFixed(2)} mm Optimal`, layer: r(0.16), style: 'standard' },
    { id: 'standard', label: `${r(0.2).toFixed(2)} mm Standard`, layer: r(0.2), style: 'standard' },
    { id: 'strength', label: `${r(0.2).toFixed(2)} mm Strength`, layer: r(0.2), style: 'strength' },
    { id: 'draft', label: `${r(0.24).toFixed(2)} mm Draft`, layer: r(0.24), style: 'draft' },
    { id: 'extra-draft', label: `${r(0.28).toFixed(2)} mm Extra draft`, layer: r(0.28), style: 'draft' },
  ];
}

/**
 * Printer + nozzle + preset → process settings (Cura keys). Speeds are capped
 * by the slowest volumetric limit of the printer and the loaded materials.
 */
export function processLayer(printer: PrinterPreset, nozzle: number, preset: ProcessPreset, materials: Material[]): Layer {
  const lw = nozzle;
  const lh = preset.layer;
  const flow = Math.min(printer.maxFlow * (nozzle >= 0.6 ? 1.3 : nozzle <= 0.25 ? 0.4 : 1), ...materials.map((m) => m.maxFlow));
  const vmax = flow / (lw * lh);
  const cap = (v: number) => Math.round(Math.max(10, Math.min(v, vmax, printer.speed)));
  const fast = printer.kinematics !== 'bedslinger' || printer.speed >= 250;
  const sp = printer.speed;
  const walls = preset.style === 'strength' ? 4 : preset.style === 'draft' ? 2 : nozzle <= 0.25 ? 3 : 2;
  const infill = preset.style === 'strength' ? 25 : 15;
  const retract = printer.directDrive ? 0.8 : 5;
  const retractScale = Math.min(1, ...materials.map((m) => m.retract ?? 1));
  const l: Layer = {
    layer_height: lh,
    layer_height_0: Math.max(lh, Math.min(0.3, nozzle * 0.5)),
    line_width: lw,
    wall_line_width_0: lw,
    initial_layer_line_width_factor: 110,
    wall_line_count: walls,
    top_thickness: Math.max(0.8, lh * 5),
    bottom_thickness: Math.max(0.6, lh * 4),
    infill_sparse_density: infill,
    infill_pattern: fast ? 'grid' : 'gyroid',
    infill_overlap: 15,
    z_seam_type: 'sharpest_corner',
    z_seam_corner: 'z_seam_corner_weighted',
    speed_print: cap(sp),
    speed_infill: cap(sp),
    speed_wall_0: cap(fast ? Math.min(200, sp * 0.5) : sp * 0.5),
    speed_wall_x: cap(fast ? Math.min(300, sp * 0.75) : sp * 0.75),
    speed_topbottom: cap(fast ? Math.min(200, sp * 0.6) : sp * 0.6),
    speed_support: cap(sp * 0.6),
    speed_travel: Math.round(printer.travel),
    speed_layer_0: Math.min(50, cap(sp * 0.25)),
    speed_travel_layer_0: Math.min(150, Math.round(printer.travel * 0.5)),
    skirt_brim_speed: Math.min(50, cap(sp * 0.25)),
    speed_slowdown_layers: 2,
    acceleration_enabled: true,
    acceleration_print: printer.accel,
    acceleration_wall_0: Math.round(Math.min(printer.accel, fast ? 5000 : printer.accel)),
    acceleration_travel: Math.round(printer.accel),
    acceleration_layer_0: Math.round(Math.min(printer.accel, 500)),
    jerk_enabled: false,
    retraction_enable: true,
    retraction_amount: Math.round(retract * retractScale * 100) / 100,
    retraction_speed: printer.directDrive ? 40 : 45,
    retraction_combing: 'noskin',
    retraction_combing_max_distance: 20,
    wall_0_wipe_dist: 0.2,
    retraction_hop_enabled: fast,
    retraction_hop: 0.4,
    retraction_min_travel: 1,
    travel_avoid_other_parts: true,
    adhesion_type: 'skirt',
    skirt_line_count: 1,
    skirt_gap: 6,
    brim_width: 5,
    support_enable: false,
    support_structure: 'tree',
    support_type: 'buildplate',
    support_angle: 50,
    support_pattern: 'lines',
    support_infill_rate: 15,
    support_z_distance: lh,
    support_xy_distance: 0.7,
    support_interface_enable: true,
    cool_fan_full_at_height: lh * 3,
    magic_spiralize: false,
    ironing_enabled: false,
    meshfix_maximum_resolution: 0.25,
    meshfix_maximum_deviation: 0.025,
  };
  if (printer.firmware === 'klipper' || printer.firmware === 'bambu') l.machine_gcode_flavor = 'RepRap (Marlin/Sprinter)';
  return { ...l, ...(printer.process ?? {}) };
}
