import JSZip from 'jszip';
import type { Material } from './data/materials';
import { customPrinter, type PrinterPreset } from './data/printers';
import type { Layer } from './settings/stack';
import { SETTINGS } from './settings/defs';

/**
 * Imports slicer profiles from other programs:
 *  - PrusaSlicer / SuperSlicer / Slic3r .ini (single profiles and config bundles)
 *  - OrcaSlicer / Bambu Studio / Creality Print / Elegoo Slicer .json (machine, process, filament)
 *  - Cura .inst.cfg / .cfg and .curaprofile (zip)
 *  - 3MF projects from Bambu Studio, OrcaSlicer and PrusaSlicer (embedded settings)
 * Settings map onto the matching CuraEngine settings; anything without an
 * equivalent is listed as skipped.
 */
export interface ImportResult {
  source: string;
  printer?: PrinterPreset;
  process?: Layer;
  materials: Material[];
  skipped: string[];
  mapped: number;
}

type Dict = Record<string, string>;

const first = (v: string | undefined) => (v === undefined ? undefined : v.split(/[,;]/)[0]!.trim().replace(/^"|"$/g, ''));
const numOf = (v: string | undefined) => {
  const f = first(v);
  if (f === undefined || f === '' || f === 'nil') return undefined;
  const n = parseFloat(f.replace('%', ''));
  return Number.isFinite(n) ? n : undefined;
};

/** Prusa / Orca placeholders → Cura tokens (start / end G-code). */
const PLACEHOLDERS: Record<string, string> = {
  first_layer_temperature: '{material_print_temperature_layer_0}',
  temperature: '{material_print_temperature}',
  first_layer_bed_temperature: '{material_bed_temperature_layer_0}',
  bed_temperature: '{material_bed_temperature}',
  nozzle_temperature_initial_layer: '{material_print_temperature_layer_0}',
  nozzle_temperature: '{material_print_temperature}',
  bed_temperature_initial_layer: '{material_bed_temperature_layer_0}',
  bed_temperature_initial_layer_single: '{material_bed_temperature_layer_0}',
  hot_plate_temp_initial_layer: '{material_bed_temperature_layer_0}',
  hot_plate_temp: '{material_bed_temperature}',
  textured_plate_temp_initial_layer: '{material_bed_temperature_layer_0}',
  cool_plate_temp_initial_layer: '{material_bed_temperature_layer_0}',
  eng_plate_temp_initial_layer: '{material_bed_temperature_layer_0}',
  chamber_temperature: '{build_volume_temperature}',
  overall_chamber_temperature: '{build_volume_temperature}',
  initial_extruder: '{initial_extruder_nr}',
  initial_tool: '{initial_extruder_nr}',
  initial_no_support_extruder: '{initial_extruder_nr}',
  layer_height: '{layer_height}',
  first_layer_height: '{layer_height_0}',
  initial_layer_print_height: '{layer_height_0}',
  max_print_height: '{machine_height}',
  printable_height: '{machine_height}',
  nozzle_diameter: '{machine_nozzle_size}',
  filament_diameter: '{material_diameter}',
  travel_speed: '{speed_travel}',
};

/** Converts placeholders; lines with unknown ones are commented out so the printer never sees them. */
export function convertGcode(code: string, skipped: string[]): string {
  const fix = (s: string) =>
    s
      .replace(/\{if [^}]*\}|\{endif\}|\{else\}|\{elsif [^}]*\}/g, '')
      .replace(/\[([a-z_]+)(?:\[\d+\]|_\d)?\]|\{([a-z_]+)(?:\[[a-z_0-9]+\])?\}/g, (m, a?: string, b?: string) => {
        const k = (a ?? b)!;
        if (PLACEHOLDERS[k]) return PLACEHOLDERS[k]!;
        if (SETTINGS.has(k)) return `{${k}}`;
        return `\u0000${m}`;
      });
  return code
    .replace(/\\n/g, '\n')
    .split('\n')
    .map((line) => {
      const out = fix(line);
      if (!out.includes('\u0000')) return out;
      const bad = [...out.matchAll(/\u0000(\S+)/g)].map((m) => m[1]!);
      skipped.push(...bad.map((b) => `G-code placeholder ${b}`));
      return `; [Mesh Studio: unmapped placeholder] ${line}`;
    })
    .join('\n');
}

const INFILL: Record<string, string> = {
  rectilinear: 'lines', alignedrectilinear: 'lines', line: 'lines', zigzag: 'zigzag', grid: 'grid', triangles: 'triangles', stars: 'trihexagon', tri_hexagon: 'trihexagon',
  cubic: 'cubic', adaptivecubic: 'cubicsubdiv', supportcubic: 'cubicsubdiv', concentric: 'concentric', honeycomb: 'trihexagon', '3dhoneycomb': 'cross_3d', gyroid: 'gyroid',
  hilbertcurve: 'cross', archimedeanchords: 'cross', octagramspiral: 'cross', lightning: 'gyroid', crosshatch: 'cross', quartercubic: 'quarter_cubic',
};

/** Process (print) settings shared by Prusa and Orca names. */
function processFrom(d: Dict, orca: boolean, skipped: string[]): Layer {
  const l: Layer = {};
  const set = (k: string, v: number | string | boolean | undefined) => {
    if (v !== undefined && SETTINGS.has(k)) l[k] = v;
  };
  set('layer_height', numOf(d.layer_height));
  set('layer_height_0', numOf(orca ? d.initial_layer_print_height : d.first_layer_height));
  set('wall_line_count', numOf(orca ? d.wall_loops : d.perimeters));
  set('top_layers', numOf(orca ? d.top_shell_layers : d.top_solid_layers));
  set('bottom_layers', numOf(orca ? d.bottom_shell_layers : d.bottom_solid_layers));
  set('infill_sparse_density', numOf(orca ? d.sparse_infill_density : d.fill_density));
  const pat = first(orca ? d.sparse_infill_pattern : d.fill_pattern);
  if (pat) set('infill_pattern', INFILL[pat.toLowerCase()] ?? 'grid');
  set('speed_wall_0', numOf(orca ? d.outer_wall_speed : d.external_perimeter_speed));
  set('speed_wall_x', numOf(orca ? d.inner_wall_speed : d.perimeter_speed));
  set('speed_infill', numOf(orca ? d.sparse_infill_speed : d.infill_speed));
  set('speed_topbottom', numOf(orca ? d.top_surface_speed : d.top_solid_infill_speed));
  set('speed_travel', numOf(d.travel_speed));
  set('speed_layer_0', numOf(orca ? d.initial_layer_speed : d.first_layer_speed));
  set('speed_support', numOf(orca ? d.support_speed : d.support_material_speed));
  if (orca && d.default_acceleration) {
    set('acceleration_enabled', true);
    set('acceleration_print', numOf(d.default_acceleration));
    set('acceleration_wall_0', numOf(d.outer_wall_acceleration));
    set('acceleration_travel', numOf(d.travel_acceleration));
  }
  const support = first(orca ? d.enable_support : d.support_material);
  if (support !== undefined) set('support_enable', support === '1' || support === 'true');
  const stype = first(d.support_type);
  if (stype) set('support_structure', /tree/.test(stype) ? 'tree' : 'normal');
  const thr = numOf(orca ? d.support_threshold_angle : d.support_material_threshold);
  if (thr) set('support_angle', 90 - thr);
  const brim = numOf(d.brim_width);
  if (brim !== undefined && brim > 0) {
    set('adhesion_type', 'brim');
    set('brim_width', brim);
  } else if (numOf(orca ? d.skirt_loops : d.skirts)) {
    set('adhesion_type', 'skirt');
    set('skirt_line_count', numOf(orca ? d.skirt_loops : d.skirts));
  }
  const raft = numOf(orca ? d.raft_layers : d.raft_layers);
  if (raft) set('adhesion_type', 'raft');
  const vase = first(orca ? d.spiral_mode : d.spiral_vase);
  if (vase === '1' || vase === 'true') set('magic_spiralize', true);
  const ironing = first(d.ironing ?? d.ironing_type);
  if (ironing && ironing !== '0' && ironing !== 'no ironing' && ironing !== 'false') set('ironing_enabled', true);
  const seam = first(orca ? d.seam_position : d.seam_position);
  if (seam) set('z_seam_type', seam === 'random' ? 'random' : seam === 'rear' || seam === 'back' ? 'back' : seam === 'nearest' ? 'shortest' : 'sharpest_corner');
  const known = new Set(['layer_height', 'first_layer_height', 'initial_layer_print_height', 'perimeters', 'wall_loops', 'top_solid_layers', 'top_shell_layers', 'bottom_solid_layers', 'bottom_shell_layers', 'fill_density', 'sparse_infill_density', 'fill_pattern', 'sparse_infill_pattern', 'external_perimeter_speed', 'outer_wall_speed', 'perimeter_speed', 'inner_wall_speed', 'infill_speed', 'sparse_infill_speed', 'top_solid_infill_speed', 'top_surface_speed', 'travel_speed', 'first_layer_speed', 'initial_layer_speed', 'support_material', 'enable_support', 'support_type', 'support_material_threshold', 'support_threshold_angle', 'brim_width', 'skirts', 'skirt_loops', 'raft_layers', 'spiral_vase', 'spiral_mode', 'ironing', 'ironing_type', 'seam_position', 'default_acceleration', 'outer_wall_acceleration', 'travel_acceleration', 'support_speed', 'support_material_speed']);
  for (const k of Object.keys(d)) if (!known.has(k) && /speed|infill|wall|perimeter|support|layer|brim|skirt|seam|ironing|bridge|overhang/.test(k)) skipped.push(k);
  return l;
}

function printerFrom(d: Dict, orca: boolean, name: string, skipped: string[]): PrinterPreset | undefined {
  let W: number | undefined, D: number | undefined, center = false;
  const area = orca ? d.printable_area : d.bed_shape;
  if (area) {
    const pts = area.replace(/^\[|\]$/g, '').split(',').map((p) => p.replace(/"/g, '').trim().split('x').map(Number));
    const xs = pts.map((p) => p[0]!), ys = pts.map((p) => p[1]!);
    if (xs.every(Number.isFinite) && ys.every(Number.isFinite)) {
      W = Math.max(...xs) - Math.min(...xs);
      D = Math.max(...ys) - Math.min(...ys);
      center = Math.min(...xs) < 0;
    }
  }
  const H = numOf(orca ? d.printable_height : d.max_print_height);
  if (!W || !D) return undefined;
  const p = customPrinter();
  p.model = name || 'Imported printer';
  p.bed = [W, D];
  p.height = H ?? 250;
  p.originCenter = center;
  const nz = numOf(d.nozzle_diameter);
  if (nz) {
    p.nozzle = nz;
    p.nozzles = [...new Set([0.2, 0.4, 0.6, 0.8, nz])].sort();
  }
  const extruders = (orca ? d.nozzle_diameter : d.nozzle_diameter)?.split(/[,;]/).length ?? 1;
  p.toolheads = Math.max(1, extruders);
  const flavor = first(d.gcode_flavor);
  p.firmware = flavor === 'klipper' ? 'klipper' : flavor === 'reprapfirmware' ? 'reprap' : 'marlin';
  p.flavor = flavor === 'reprapfirmware' ? 'RepRap (RepRap)' : 'RepRap (Marlin/Sprinter)';
  const start = orca ? d.machine_start_gcode : d.start_gcode;
  const end = orca ? d.machine_end_gcode : d.end_gcode;
  const unquote = (x: string) => x.replace(/^"|"$/g, '');
  if (start) p.start = convertGcode(unquote(start), skipped);
  if (end) p.end = convertGcode(unquote(end), skipped);
  const change = orca ? d.change_filament_gcode : d.toolchange_gcode;
  if (change && change.trim()) p.toolStart = convertGcode(change.replace(/\\n/g, '\n'), skipped);
  const accel = numOf(orca ? d.machine_max_acceleration_x : d.machine_max_acceleration_x);
  if (accel) p.accel = accel;
  const vmax = numOf(orca ? d.machine_max_speed_x : d.machine_max_feedrate_x);
  if (vmax) p.travel = vmax;
  const retract = numOf(orca ? d.retraction_length : d.retract_length);
  if (retract !== undefined) p.directDrive = retract < 3;
  return p;
}

function materialFrom(d: Dict, orca: boolean, name: string): Material | undefined {
  const t = numOf(orca ? d.nozzle_temperature : d.temperature);
  if (!t) return undefined;
  const bed = numOf(orca ? d.hot_plate_temp ?? d.textured_plate_temp : d.bed_temperature) ?? 60;
  const type = first(orca ? d.filament_type : d.filament_type) ?? 'PLA';
  return {
    id: `custom-mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: name || `${type} (imported)`,
    type,
    brand: 'Imported',
    nozzle: t,
    nozzle0: numOf(orca ? d.nozzle_temperature_initial_layer : d.first_layer_temperature) ?? t,
    bed,
    bedCool: numOf(d.cool_plate_temp),
    fanMin: numOf(orca ? d.fan_min_speed : d.min_fan_speed) ?? 100,
    fanMax: numOf(orca ? d.fan_max_speed : d.max_fan_speed) ?? 100,
    minLayerTime: numOf(orca ? d.slow_down_layer_time : d.slowdown_below_layer_time) ?? 6,
    flowRatio: numOf(orca ? d.filament_flow_ratio : d.extrusion_multiplier) ?? 1,
    maxFlow: numOf(orca ? d.filament_max_volumetric_speed : d.filament_max_volumetric_speed) || 15,
    density: numOf(orca ? d.filament_density : d.filament_density) ?? 1.24,
    price: numOf(orca ? d.filament_cost : d.filament_cost) ?? 20,
    color: (first(orca ? d.default_filament_colour ?? d.filament_colour : d.filament_colour) || '#cccccc').replace(/[^#0-9a-fA-F]/g, '').slice(0, 7) || '#cccccc',
    custom: true,
  };
}

/** key = value lines (Prusa ini); sections like [print:Name] become separate dicts. */
function parseIni(text: string): Array<{ section: string; name: string; d: Dict }> {
  const out: Array<{ section: string; name: string; d: Dict }> = [];
  let cur = { section: '', name: '', d: {} as Dict };
  out.push(cur);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const sec = /^\[([^:\]]+)(?::([^\]]*))?\]$/.exec(line);
    if (sec) {
      cur = { section: sec[1]!.trim(), name: (sec[2] ?? '').trim(), d: {} };
      out.push(cur);
      continue;
    }
    const i = line.indexOf('=');
    if (i > 0) cur.d[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out.filter((s) => Object.keys(s.d).length);
}

function fromIni(text: string, source: string): ImportResult {
  const skipped: string[] = [];
  const secs = parseIni(text);
  // a plain exported config has everything in one section; a bundle has [print:..] [filament:..] [printer:..]
  const pick = (kind: string) => secs.find((s) => s.section === kind) ?? (secs.length === 1 ? secs[0] : undefined);
  const pr = pick('print'), fi = pick('filament'), pt = pick('printer');
  const res: ImportResult = { source, materials: [], skipped, mapped: 0 };
  if (pr) res.process = processFrom(pr.d, false, skipped);
  if (pt) res.printer = printerFrom(pt.d, false, pt.name || pt.d.printer_model || 'Imported printer', skipped);
  for (const f of secs.filter((s) => s.section === 'filament')) {
    const m = materialFrom(f.d, false, f.name);
    if (m) res.materials.push(m);
  }
  if (!res.materials.length && fi) {
    const m = materialFrom(fi.d, false, fi.name);
    if (m) res.materials.push(m);
  }
  res.mapped = Object.keys(res.process ?? {}).length + (res.printer ? 1 : 0) + res.materials.length;
  return res;
}

function fromJson(obj: Record<string, unknown>, source: string): ImportResult {
  const skipped: string[] = [];
  const d: Dict = {};
  for (const [k, v] of Object.entries(obj)) d[k] = Array.isArray(v) ? v.map(String).join(',') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const res: ImportResult = { source, materials: [], skipped, mapped: 0 };
  const type = String(obj.type ?? '');
  const name = String(obj.name ?? obj.print_settings_id ?? '');
  // Bambu / Orca project_settings.config holds all three
  if (type === 'machine' || d.printable_area) res.printer = printerFrom(d, true, String(obj.printer_model ?? obj.name ?? 'Imported printer'), skipped);
  if (type === 'process' || d.wall_loops || d.sparse_infill_density) res.process = processFrom(d, true, skipped);
  if (type === 'filament' || d.nozzle_temperature) {
    const m = materialFrom(d, true, type === 'filament' ? name : String(obj.filament_settings_id ?? '').split(/[,;]/)[0]?.replace(/"/g, '') ?? '');
    if (m) res.materials.push(m);
  }
  res.mapped = Object.keys(res.process ?? {}).length + (res.printer ? 1 : 0) + res.materials.length;
  return res;
}

function fromCuraCfg(text: string, source: string): ImportResult {
  const skipped: string[] = [];
  const secs = parseIni(text);
  const values = secs.find((s) => s.section === 'values')?.d ?? {};
  const l: Layer = {};
  for (const [k, v] of Object.entries(values)) {
    const def = SETTINGS.get(k);
    if (!def) {
      skipped.push(k);
      continue;
    }
    if (v.startsWith('=')) l[k] = v;
    else if (def.type === 'bool') l[k] = v === 'True' || v === 'true';
    else if (def.type === 'float' || def.type === 'int') l[k] = Number(v);
    else l[k] = v;
  }
  return { source, process: l, materials: [], skipped, mapped: Object.keys(l).length };
}

function merge(a: ImportResult, b: ImportResult): ImportResult {
  return {
    source: a.source,
    printer: b.printer ?? a.printer,
    process: a.process || b.process ? { ...(a.process ?? {}), ...(b.process ?? {}) } : undefined,
    materials: [...a.materials, ...b.materials],
    skipped: [...a.skipped, ...b.skipped],
    mapped: a.mapped + b.mapped,
  };
}

export async function importProfile(file: File): Promise<ImportResult> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.ini')) return fromIni(await file.text(), file.name);
  if (name.endsWith('.json')) return fromJson(JSON.parse(await file.text()) as Record<string, unknown>, file.name);
  if (name.endsWith('.cfg')) return fromCuraCfg(await file.text(), file.name);
  if (name.endsWith('.curaprofile') || name.endsWith('.zip') || name.endsWith('.3mf') || name.endsWith('.orca_printer') || name.endsWith('.bbscfg') || name.endsWith('.bbsflmt')) {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    let res: ImportResult = { source: file.name, materials: [], skipped: [], mapped: 0 };
    for (const [path, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const p = path.toLowerCase();
      if (p.endsWith('.cfg') && !p.includes('model_settings') && !p.includes('slice_info')) {
        const t = await entry.async('string');
        if (/^\s*\{/.test(t)) res = merge(res, fromJson(JSON.parse(t) as Record<string, unknown>, file.name));
        else if (/\[values\]/.test(t)) res = merge(res, fromCuraCfg(t, file.name));
      } else if (p.endsWith('project_settings.config')) res = merge(res, fromJson(JSON.parse(await entry.async('string')) as Record<string, unknown>, file.name));
      else if (p.endsWith('slic3r_pe.config') || p.endsWith('prusaslicer.config')) res = merge(res, fromIni(await entry.async('string'), file.name));
      else if (p.endsWith('.json')) {
        try {
          res = merge(res, fromJson(JSON.parse(await entry.async('string')) as Record<string, unknown>, file.name));
        } catch {
          /* not a profile */
        }
      }
    }
    if (!res.mapped) throw new Error(`${file.name} has no slicer settings Mesh Studio can read.`);
    return res;
  }
  throw new Error(`Unsupported profile type: ${file.name}. Use .ini (PrusaSlicer), .json (Orca / Bambu), .3mf projects, .cfg or .curaprofile (Cura).`);
}
