import { earMesh } from './brimEars';
import { kernel } from '../geometry/kernel';
import { worldBox, worldPositions } from '../scene/geometry';
import type { SceneObject } from '../scene/types';
import { subtractNegatives } from '../features/meshTools/negatives';
import type { SliceJob, SliceMesh } from './engine/run';
import { materialLayer, type Material } from './data/materials';
import type { PrinterPreset } from './data/printers';
import { processLayer, type ProcessPreset } from './data/process';
import { expandTokens, SettingStack, type DefOverrides, type Layer } from './settings/stack';
import { SETTINGS } from './settings/defs';
import { pyStr } from './settings/pyexpr';
import { paintVolumes } from './extras/paintVolumes';
import { airductBlock, bambuType, detectLines, flowFeeds, zTrim } from './gcode/bambuP2S';

export interface Slot {
  material: string;
  color: string;
}

export interface JobConfig {
  printer: PrinterPreset;
  nozzle: number;
  preset: ProcessPreset;
  coolPlate: boolean;
  /** Build plate name (Bambu P2S: Textured PEI gets its own Z trim). */
  plate?: string;
  slots: Slot[];
  materials: Material[];
  /** Palette index → filament slot. */
  colorMap: Record<number, number>;
  user: Layer;
  userExt: Layer[];
  /** How deep painted colours go into the part (mm). */
  colorDepth: number;
  /** A filament changer (AMS, MMU, CFS…) is connected and used. */
  changer: boolean;
  /** Least purge into the prime tower when changing to each filament (mm³). */
  purge?: number[];
}

export const materialOf = (cfg: Pick<JobConfig, 'materials'>, id: string) => cfg.materials.find((m) => m.id === id) ?? cfg.materials[0]!;

/** Printer definition layer (machine settings) for `extruders` extruders. */
export function printerOverrides(printer: PrinterPreset, nozzle: number, extruders: number): { printer: DefOverrides; extruderDefs: DefOverrides[] } {
  const share = !!printer.mm?.shareNozzle && extruders > printer.toolheads;
  const o: DefOverrides = {
    ...(printer.overrides ?? {}),
    machine_name: { default_value: `${printer.brand} ${printer.model}` },
    machine_width: { default_value: printer.bed[0] },
    machine_depth: { default_value: printer.bed[1] },
    machine_height: { default_value: printer.height },
    machine_shape: { default_value: printer.shape ?? 'rectangular' },
    machine_center_is_zero: { default_value: !!printer.originCenter },
    machine_heated_bed: { default_value: printer.heatedBed !== false },
    machine_heated_build_volume: { default_value: printer.enclosure === 'heated' },
    machine_gcode_flavor: { default_value: printer.flavor },
    machine_start_gcode: { default_value: printer.start },
    machine_end_gcode: { default_value: printer.end },
    machine_extruder_count: { default_value: extruders },
    machine_extruders_share_heater: { default_value: share },
    machine_use_extruder_offset_to_offset_coords: { default_value: true },
    machine_max_feedrate_x: { default_value: printer.travel },
    machine_max_feedrate_y: { default_value: printer.travel },
    machine_max_acceleration_x: { default_value: printer.accel },
    machine_max_acceleration_y: { default_value: printer.accel },
    machine_acceleration: { default_value: printer.accel },
    material_diameter: { default_value: printer.diameter ?? 1.75 },
    machine_nozzle_size: { default_value: nozzle },
    prime_tower_size: { default_value: 30 },
    prime_tower_min_volume: { default_value: share ? 15 : 6 },
    prime_tower_enable: { value: 'machine_extruder_count > 1' },
    switch_extruder_retraction_amount: { default_value: share ? 1 : 16 },
  };
  const extruderDefs: DefOverrides[] = Array.from({ length: extruders }, (_, i) => ({
    extruder_nr: { default_value: i },
    machine_nozzle_size: { default_value: nozzle },
    machine_nozzle_offset_x: { default_value: 0 },
    machine_nozzle_offset_y: { default_value: 0 },
    machine_extruder_start_code: { default_value: printer.toolStart ?? '' },
    machine_extruder_end_code: { default_value: printer.toolEnd ?? '' },
    ...(printer.extruderOverrides?.[Math.min(i, (printer.extruderOverrides?.length ?? 1) - 1)] ?? {}),
  }));
  return { printer: o, extruderDefs };
}

/** Settings stack for a config and an extruder count. */
export function makeStack(cfg: JobConfig, extruders: number): SettingStack {
  const { printer: po, extruderDefs } = printerOverrides(cfg.printer, cfg.nozzle, extruders);
  const mats = Array.from({ length: extruders }, (_, i) => materialOf(cfg, cfg.slots[i]?.material ?? cfg.slots[0]!.material));
  return new SettingStack({
    extruderCount: extruders,
    printer: po,
    extruderDefs,
    process: processLayer(cfg.printer, cfg.nozzle, cfg.preset, mats),
    material: mats.map((m) => materialLayer(m, { coolPlate: cfg.coolPlate, diameter: cfg.printer.diameter })),
    user: cfg.user,
    userExt: Array.from({ length: extruders }, (_, i) => ({ ...(cfg.purge?.[i] !== undefined ? { prime_tower_min_volume: cfg.purge[i]! } : {}), ...(cfg.userExt[i] ?? {}) })),
  });
}

/** Binary STL of a soup (CuraEngine reads it). */
export function stlOf(positions: Float32Array): ArrayBuffer {
  const n = positions.length / 9;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    o += 12; // normal: CuraEngine recomputes
    for (let k = 0; k < 9; k++) {
      dv.setFloat32(o, positions[t * 9 + k]!, true);
      o += 4;
    }
    o += 2;
  }
  return buf;
}

export interface PlateMesh {
  name: string;
  slot: number;
  positions: Float32Array;
  /** Support blocker / enforcer / modifier, and per-object overrides. */
  role?: 'normal' | 'blocker' | 'enforcer' | 'modifier';
  overrides?: Layer;
  /** Modifier: 'infill' = infill mesh (default), 'region' = cutting mesh (every setting, own walls). */
  mode?: 'infill' | 'region';
  /** Made from painted faces (support / seam / modifier painting). */
  painted?: boolean;
  /** Scene object it comes from (sequential printing groups meshes by object). */
  object?: string;
}

/** World meshes on the plate, split by filament slot. Negative parts are subtracted; painted parts are segmented. */
export interface PaintedTris { seamBlock: Float32Array[]; fuzzy: Float32Array[]; fine: Float32Array[] }

export async function plateMeshes(objects: SceneObject[], cfg: JobConfig, onStatus?: (s: string) => void): Promise<{ meshes: PlateMesh[]; notes: string[]; seam: Float32Array[]; painted: PaintedTris; noTravel: Float32Array[] }> {
  const visible = objects.filter((o) => o.visible);
  const negatives = visible.filter((o) => o.role === 'negative');
  const parts = visible.filter((o) => o.role !== 'negative');
  const cut = negatives.length ? await subtractNegatives(parts, negatives) : new Map();
  const notes: string[] = [];
  const slotOf = (c: number) => Math.min(cfg.slots.length - 1, Math.max(0, cfg.colorMap[c] ?? 0));
  const out: PlateMesh[] = [];
  const seam: Float32Array[] = [];
  const painted: PaintedTris = { seamBlock: [], fuzzy: [], fine: [] };
  const noTravel: Float32Array[] = [];
  let h0: number | null = null;
  const layer0 = () => (h0 ??= Math.max(0.05, Number(makeStack(cfg, 1).get(-1, 'layer_height_0')) || 0.2));
  for (const o of parts) {
    const first = out.length;
    try {
      await objectMeshes(o);
    } finally {
      for (let i = first; i < out.length; i++) out[i]!.object = o.id;
    }
  }
  async function objectMeshes(o: SceneObject) {
    const k = cut.get(o.id);
    const positions = k ? k.positions : worldPositions(o);
    const faceColors = k ? k.faceColors : o.faceColors;
    const role = o.slice?.role ?? 'normal';
    let overrides = o.slice?.settings && Object.keys(o.slice.settings).length ? (o.slice.settings as Layer) : undefined;
    const paint = o.slice?.paint;
    let seamOverrides: Layer | null = null;
    if (role === 'normal' && paint && paint.some((v) => v > 0)) {
      if (k || paint.length !== o.faceColors.length) notes.push(`${o.name}: the slicer paint was ignored (the mesh changed after painting${k ? ', or a negative part cuts it' : ''}).`);
      else {
        const pv = paintVolumes(positions, paint, o.slice?.paintMods);
        const s0 = slotOf(faceColors[0] ?? 0);
        if (pv.enforcer?.length) out.push({ name: `${o.name} (painted support enforcer)`, slot: s0, positions: pv.enforcer, role: 'enforcer', painted: true });
        if (pv.blocker?.length) out.push({ name: `${o.name} (painted support blocker)`, slot: s0, positions: pv.blocker, role: 'blocker', painted: true });
        for (const m of pv.mods) if (m.positions.length) out.push({ name: `${o.name} (painted modifier ${m.group + 1})`, slot: s0, positions: m.positions, role: 'modifier', overrides: m.settings as Layer, painted: true, mode: m.mode });
        if (pv.seamBlock) painted.seamBlock.push(pv.seamBlock);
        if (pv.fuzzy) painted.fuzzy.push(pv.fuzzy);
        if (pv.fine) painted.fine.push(pv.fine);
        if (pv.seam?.length) {
          seam.push(pv.seam);
          // Cura's "user specified" seam at the painted area's centre; the G-code pass then moves each loop start onto the paint
          let sx = 0, sy = 0;
          const n = pv.seam.length / 3;
          for (let i = 0; i < pv.seam.length; i += 3) { sx += pv.seam[i]!; sy += pv.seam[i + 1]!; }
          const centre = !!cfg.printer.originCenter;
          seamOverrides = { z_seam_type: 'back', z_seam_relative: false, z_seam_x: sx / n + (centre ? 0 : cfg.printer.bed[0] / 2), z_seam_y: sy / n + (centre ? 0 : cfg.printer.bed[1] / 2) };
        }
      }
    }
    if (seamOverrides) overrides = { ...(overrides ?? {}), ...seamOverrides };
    if (role === 'notravel') {
      // no-travel volumes are not sliced: travel moves are routed around them
      noTravel.push(positions);
      return;
    }
    if (role !== 'normal') {
      // helper volumes: never segmented, printed with the first filament (they print nothing themselves, except modifiers' settings)
      out.push({ name: o.name, slot: slotOf(faceColors[0] ?? 0), positions, role, overrides, mode: o.slice?.mode });
      return;
    }
    // Brim ears (Bambu Studio): one first-layer-thick disc per ear, printed with the object's first filament.
    const ears = earMesh(o, layer0());
    if (ears) out.push({ name: `${o.name} (brim ears)`, slot: slotOf(faceColors[0] ?? 0), positions: ears });
    const slots = new Set<number>();
    for (const c of faceColors) slots.add(slotOf(c));
    if (slots.size <= 1) {
      out.push({ name: o.name, slot: [...slots][0] ?? 0, positions, overrides });
      return;
    }
    onStatus?.(`Separating colours of ${o.name}`);
    // segment by slot, not palette colour: two colours on one slot are one volume
    const bySlot = new Uint16Array(faceColors.length);
    for (let i = 0; i < faceColors.length; i++) bySlot[i] = slotOf(faceColors[i]!);
    try {
      const r = await kernel<{ volumes: Array<{ color: number; positions: Float32Array }>; fallback?: string }>('colorSegments', { mesh: { positions: positions.slice(), faceColors: bySlot }, depth: cfg.colorDepth });
      for (const v of r.volumes) out.push({ name: `${o.name} (filament ${v.color + 1})`, slot: v.color, positions: v.positions, overrides });
      if (r.fallback) notes.push(`${o.name}: ${r.fallback}`);
    } catch (err) {
      notes.push(`${o.name}: colours could not be separated (${err instanceof Error ? err.message : String(err)}). It prints in one colour.`);
      const counts = new Map<number, number>();
      for (const s of bySlot) counts.set(s, (counts.get(s) ?? 0) + 1);
      out.push({ name: o.name, slot: [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0], positions });
    }
  }
  // the plate sits on z = 0 (keeps stacked parts in place); helper volumes do not count
  let minZ = Infinity;
  for (const m of out.filter((x) => !x.role || x.role === 'normal')) for (let i = 2; i < m.positions.length; i += 3) if (m.positions[i]! < minZ) minZ = m.positions[i]!;
  if (Number.isFinite(minZ) && Math.abs(minZ) > 1e-6) for (const m of [...out.map((x) => x.positions), ...seam, ...painted.seamBlock, ...painted.fuzzy, ...painted.fine, ...noTravel]) for (let i = 2; i < m.length; i += 3) m[i] = m[i]! - minZ;
  return { meshes: out, notes, seam, painted, noTravel };
}

/** Objects that stick out of the build volume (plate coordinates are centred on the bed). */
export function outOfBounds(objects: SceneObject[], printer: PrinterPreset): string[] {
  const parts = objects.filter((o) => o.visible && o.role !== 'negative');
  if (!parts.length) return [];
  let minZ = Infinity;
  for (const o of parts) minZ = Math.min(minZ, worldBox(o).min.z);
  const [W, D] = printer.bed;
  return parts
    .filter((o) => {
      const b = worldBox(o);
      return b.min.x < -W / 2 - 0.01 || b.max.x > W / 2 + 0.01 || b.min.y < -D / 2 - 0.01 || b.max.y > D / 2 + 0.01 || b.max.z - minZ > printer.height + 0.01;
    })
    .map((o) => o.name);
}

/** Per-object settings: the mesh's own stack (user overrides on top) minus what equals its extruder's values. */
function meshSettings(stack: SettingStack, m: PlateMesh): Array<[string, string]> {
  const extra: Layer = { ...(m.overrides ?? {}) };
  if (m.role === 'blocker') extra.anti_overhang_mesh = true;
  if (m.role === 'enforcer') { extra.support_mesh = true; extra.support_mesh_drop_down = true; }
  // the modifier must rank above the part it overlaps (Cura: a lower rank wins the overlap)
  if (m.role === 'modifier' && m.mode === 'region') { extra.cutting_mesh = true; extra.infill_mesh_order = 1; }
  else if (m.role === 'modifier') { extra.infill_mesh = true; extra.infill_mesh_order = 1; }
  // Mesh Studio-only keys (seam / G-code hooks) are not engine settings
  for (const k of Object.keys(extra)) if (k.startsWith('ms_')) delete extra[k];
  if (!Object.keys(extra).length) return [];
  const ext = Math.min(m.slot, stack.extruderCount - 1);
  const own = new SettingStack({ ...stack.input, userExt: stack.input.userExt.map((l, i) => (i === ext ? { ...l, ...extra } : l)) });
  const out: Array<[string, string]> = [];
  for (const [k] of stack.all(ext)) {
    const d = SETTINGS.get(k);
    if (!d?.settable_per_mesh && !(k in extra)) continue;
    const a = pyStr(own.get(ext, k)), b = pyStr(stack.get(ext, k));
    if (a !== b || k in extra) out.push([k, a]);
  }
  // mesh-only switches (infill_mesh, anti_overhang_mesh…) are not per-extruder settings
  for (const [k, v] of Object.entries(extra)) if (!out.some(([x]) => x === k)) out.push([k, pyStr(v as never)]);
  return out;
}

/** Box of a soup: [minX, minY, minZ, maxX, maxY, maxZ]. */
function soupBox(p: Float32Array): number[] {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k]!, p[i + k]!); b[k + 3] = Math.max(b[k + 3]!, p[i + k]!); }
  return b;
}

/**
 * Sequential printing: meshes in print order with their mesh-group number. Helper volumes
 * (modifiers, blockers) of no object go with the object they overlap most.
 */
export function groupMeshes(meshes: PlateMesh[], order: string[]): Array<PlateMesh & { group: number }> {
  const boxes = new Map<string, number[]>();
  for (const m of meshes) {
    if (!m.object || (m.role && m.role !== 'normal')) continue;
    const b = soupBox(m.positions), o = boxes.get(m.object);
    boxes.set(m.object, o ? o.map((v, k) => (k < 3 ? Math.min(v, b[k]!) : Math.max(v, b[k]!))) : b);
  }
  const groupOf = (m: PlateMesh): number => {
    const own = m.object ? order.indexOf(m.object) : -1;
    if (own >= 0) return own;
    const b = soupBox(m.positions);
    let best = 0, bestV = 0;
    order.forEach((id, gi) => {
      const o = boxes.get(id);
      if (!o) return;
      let v = 1;
      for (let k = 0; k < 3; k++) v *= Math.max(0, Math.min(b[k + 3]!, o[k + 3]!) - Math.max(b[k]!, o[k]!));
      if (v > bestV) { bestV = v; best = gi; }
    });
    return best;
  };
  return meshes.map((m) => ({ ...m, group: groupOf(m) })).sort((a, b) => a.group - b.group);
}

/** Final job: every setting evaluated for the global stack and each used extruder. `order` = sequential printing (object ids). */
export function buildJob(cfg: JobConfig, meshes: PlateMesh[], order?: string[]): { job: SliceJob; stack: SettingStack } {
  const used = meshes.length ? Math.max(...meshes.map((m) => m.slot)) + 1 : 1;
  const extruders = Math.max(1, used);
  const stack = makeStack(cfg, extruders);
  // start / end G-code tokens are expanded here, like Cura's front end does
  const start = String(stack.get(-1, 'machine_start_gcode'));
  const end = String(stack.get(-1, 'machine_end_gcode'));
  const hasTemp = (s: string, keys: string[]) => keys.some((k) => s.includes(`{${k}`)) || /\bM10[49]\b/.test(s);
  const hasBed = (s: string) => /\{material_bed_temperature/.test(s) || /\bM1[49]0\b/.test(s);
  const extra: Record<string, string> = {
    initial_extruder_nr: String(meshes[0]?.slot ?? 0),
    date: new Date().toISOString().slice(0, 10),
    time: new Date().toTimeString().slice(0, 5),
  };
  const changer = cfg.changer && !!cfg.printer.mm;
  // Bambu loads the first used slot in the start G-code, so its temperatures must be that slot's
  const picked = Number(cfg.user.adhesion_extruder_nr ?? -1); // a skirt / brim filament the user chose prints first
  // without skirt / brim / raft the engine starts with the lowest slot in use
  const lead = String(stack.get(-1, 'adhesion_type')) === 'none' ? Math.min(...(meshes.length ? meshes.map((m) => m.slot) : [0])) : picked >= 0 ? picked : meshes[0]?.slot ?? 0;
  const first = cfg.printer.firmware === 'bambu' ? Math.min(lead, extruders - 1) : -1;
  if (first >= 0) extra.initial_extruder_nr = String(first);
  const firstType = materialOf(cfg, cfg.slots[Math.max(0, first)]?.material ?? '')?.type ?? '';
  extra.pla_start_fan = /^PLA/i.test(firstType) && Number(stack.get(Math.max(0, first), 'material_bed_temperature_layer_0')) > 45 ? 'M106 P3 S180 ; chamber fan: keeps PLA from jamming' : '; chamber fan stays off';
  if (cfg.printer.p2s) {
    // Bambu P2S start G-code values that have no Cura setting (src/slicer/gcode/bambuP2S.ts)
    const usedSlots = [...new Set(meshes.length ? meshes.map((m) => m.slot) : [0])];
    const usedMats = usedSlots.map((s) => materialOf(cfg, cfg.slots[s]?.material ?? cfg.slots[0]!.material));
    const firstMat = materialOf(cfg, cfg.slots[Math.max(0, first)]?.material ?? '');
    const nozzleSize = Number(stack.get(Math.max(0, first), 'machine_nozzle_size')) || cfg.nozzle;
    const feeds = flowFeeds(firstMat.maxFlow);
    const type = bambuType(firstMat.type);
    extra.filament_type = type;
    extra.bambu_airduct = airductBlock(usedMats.map((m) => m.type), Math.max(0, ...usedMats.map((m) => m.chamber ?? 0)));
    extra.bambu_detect = detectLines(type, nozzleSize);
    extra.bambu_z_trim = zTrim(cfg.plate ?? '', Number(stack.get(Math.max(0, first), 'material_bed_temperature_layer_0')));
    extra.bambu_retract_before_wipe = type === 'TPU' || type === 'PVA' ? '; no retraction before the wipe (TPU / PVA)' : 'M83\nG1 E-3 F1800\nM400 P500';
    extra.bambu_wipe_temp = type === 'PC' ? 'M109 S170 A' : 'M109 S140 A';
    extra.flush_f = feeds.flush;
    extra.flow_cali_f = feeds.cali;
    extra.load_line_f = feeds.loadLine;
  }
  extra.filament_load = changer && cfg.printer.initialLoad ? expandTokens(cfg.printer.initialLoad, stack, first, extra) : '';
  extra.filament_reload = changer && cfg.printer.initialReload ? expandTokens(cfg.printer.initialReload, stack, first, extra) : '';
  const user: Layer = {
    machine_start_gcode: expandTokens(start, stack, first, extra),
    machine_end_gcode: expandTokens(end, stack, -1, extra),
    material_print_temp_prepend: !hasTemp(start, ['material_print_temperature', 'material_print_temperature_layer_0', 'material_initial_print_temperature']),
    material_print_temp_wait: true,
    material_bed_temp_prepend: !hasBed(start),
    material_bed_temp_wait: true,
    // the engine starts with the adhesion extruder: make that the slot the start G-code has just loaded
    ...(first > 0 && cfg.user.adhesion_extruder_nr === undefined ? { adhesion_extruder_nr: first } : {}),
    center_object: false,
    mesh_position_x: 0,
    mesh_position_y: 0,
    mesh_position_z: 0,
  };
  // the expanded codes become user values (plain strings, not formulas)
  const final = new SettingStack({ ...stack.input, user: { ...cfg.user, ...user } });
  const extruderKV = Array.from({ length: extruders }, (_, i) => {
    const kv = final.all(i);
    const sCode = expandTokens(String(final.get(i, 'machine_extruder_start_code')), final, i, extra);
    const eCode = expandTokens(String(final.get(i, 'machine_extruder_end_code')), final, i, extra);
    return kv.map(([k, v]) => [k, k === 'machine_extruder_start_code' ? sCode : k === 'machine_extruder_end_code' ? eCode : v] as [string, string]);
  });
  const job: SliceJob = {
    extruderCount: extruders,
    global: final.all(-1),
    extruders: extruderKV,
    meshes: meshes.map<SliceMesh>((m) => ({ name: m.name, extruder: m.slot, stl: stlOf(m.positions), settings: meshSettings(final, m) })),
  };
  if (order && order.length > 1) {
    const grouped = groupMeshes(meshes, order);
    const last = Math.max(...grouped.map((m) => m.group));
    // CuraEngine (cura-wasm) only moves the last mesh group from bed-centred to machine coordinates
    // ("--next" slices the earlier groups before that step), so the earlier groups are moved here.
    const dx = cfg.printer.originCenter ? 0 : cfg.printer.bed[0] / 2, dy = cfg.printer.originCenter ? 0 : cfg.printer.bed[1] / 2;
    job.meshes = grouped.map<SliceMesh>((m) => {
      let p = m.positions;
      if (m.group < last && (dx || dy)) {
        p = p.slice();
        for (let i = 0; i < p.length; i += 3) { p[i] = p[i]! + dx; p[i + 1] = p[i + 1]! + dy; }
      }
      return { name: m.name, extruder: m.slot, stl: stlOf(p), settings: meshSettings(final, m), group: m.group };
    });
  }
  return { job, stack: final };
}
