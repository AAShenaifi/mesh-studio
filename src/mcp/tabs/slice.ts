// Slice tab: printer, material, quality and settings, slicing, and the finished G-code.
import { round, showTab, textB64, type Ops } from '../util';

const S = () => import('../../slicer/api');

/** Settings worth showing by default (Cura keys; any other key can be read or set by name). */
const COMMON_KEYS = ['layer_height', 'layer_height_0', 'wall_line_count', 'top_layers', 'bottom_layers', 'infill_sparse_density', 'infill_pattern',
  'support_enable', 'support_structure', 'support_type', 'adhesion_type', 'brim_width', 'speed_print', 'material_print_temperature', 'material_bed_temperature'];

async function config(keys: string[] = COMMON_KEYS) {
  const s = await S();
  const st = s.useSlicerStore.getState();
  const p = st.printer();
  let values: Record<string, unknown> = {};
  try {
    const stack = s.makeStack(s.configFromStore(), Math.max(1, p.toolheads ?? 1));
    values = Object.fromEntries(keys.map((k) => [k, stack.get(-1, k)]));
  } catch (e) { values = { error: String(e) }; }
  const { presetsFor } = await import('../../slicer/data/process');
  const out: Record<string, unknown> = {
    printer: { id: p.id, name: `${p.brand} ${p.model}`, bed_mm: p.bed, height_mm: p.height, nozzles: p.nozzles, plates: p.plates },
    nozzle: st.nozzle, plate: st.plate, quality: st.presetId,
    qualities: presetsFor(st.nozzle).map((q) => ({ id: q.id, name: q.label, layer_height: q.layer })),
    slots: st.slots, userOverrides: st.user, values,
    stale: st.stale, slicing: st.slicing, error: st.error,
    plates: st.plates.length, activePlate: st.activePlate,
  };
  if (p.id === 'bcn3d-w50') out.w50Mode = s.w50Mode();
  if (st.result) out.lastSlice = await resultSummary();
  return out;
}

async function resultSummary() {
  const s = await S();
  const r = s.useSlicerStore.getState().result;
  if (!r) return null;
  const sum = s.summarize(r, 'claude');
  return {
    fileName: r.fileName, printer: r.printer.id, print_time_s: Math.round(sum.printTime), print_time: hms(sum.printTime),
    filament_g: round(sum.grams), filament_mm: Math.round(sum.filamentMm), layers: sum.layers, cost: round(sum.cost),
    warnings: r.warnings, notes: r.notes, materials: r.slots.map((x) => x.material), slice_ms: r.sliceMs,
    stale: s.useSlicerStore.getState().stale,
  };
}

const hms = (sec: number) => `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;

export const SLICE: Ops = {
  async slice_options(a) {
    const s = await S();
    const st = s.useSlicerStore.getState();
    const q = a.query ? String(a.query).toLowerCase() : '';
    const hit = (t: string) => !q || t.toLowerCase().includes(q);
    const printers = st.allPrinters().filter((p) => hit(`${p.id} ${p.brand} ${p.model}`)).map((p) => ({ id: p.id, name: `${p.brand} ${p.model}`, bed_mm: p.bed, height_mm: p.height, nozzles: p.nozzles }));
    const materials = st.allMaterials().filter((m) => hit(`${m.id} ${m.name} ${m.type} ${m.brand}`)).map((m) => ({ id: m.id, name: m.name, type: m.type, brand: m.brand, nozzle_c: m.nozzle, bed_c: m.bed }));
    const { MODES } = await import('../../w50/modes');
    return { printers: printers.slice(0, 200), printerCount: printers.length, materials: materials.slice(0, 300), materialCount: materials.length, w50Modes: MODES.map((m) => ({ id: m.id, label: m.label })) };
  },

  async slice_state(a) {
    return config(Array.isArray(a.keys) && a.keys.length ? [...new Set([...COMMON_KEYS, ...(a.keys as string[])])] : COMMON_KEYS);
  },

  async slice_configure(a) {
    const s = await S();
    await showTab('slice');
    const st = () => s.useSlicerStore.getState();
    if (a.printer) {
      const want = String(a.printer);
      const p = st().allPrinters().find((x) => x.id === want) ?? st().allPrinters().find((x) => `${x.brand} ${x.model}`.toLowerCase() === want.toLowerCase());
      if (!p) throw new Error(`No printer "${want}". Use slice_options with a query to find its id.`);
      st().set({ printerId: p.id, nozzle: p.nozzles.includes(st().nozzle) ? st().nozzle : p.nozzle, plate: p.plates?.includes(st().plate) ? st().plate : (p.plates?.[0] ?? st().plate) });
    }
    if (a.nozzle !== undefined) {
      const n = Number(a.nozzle);
      if (!st().printer().nozzles.includes(n)) throw new Error(`This printer's nozzles are ${st().printer().nozzles.join(', ')} mm.`);
      st().set({ nozzle: n });
    }
    if (a.plate) {
      const plates = st().printer().plates;
      if (plates && !plates.includes(String(a.plate))) throw new Error(`Build plates for this printer: ${plates.join(', ')}.`);
      st().set({ plate: String(a.plate) });
    }
    if (a.quality) {
      const { presetsFor } = await import('../../slicer/data/process');
      const ids = presetsFor(st().nozzle).map((q) => q.id);
      if (!ids.includes(String(a.quality))) throw new Error(`Quality must be one of ${ids.join(', ')}.`);
      st().set({ presetId: String(a.quality) });
    }
    for (const slot of (a.slots as Array<{ index?: number; material?: string; color?: string }> | undefined) ?? []) {
      const i = Number(slot.index ?? 0);
      if (!(i >= 0 && i < Math.max(st().slots.length, 16))) throw new Error(`Bad filament slot ${i}.`);
      if (slot.material && !st().allMaterials().some((m) => m.id === slot.material)) throw new Error(`No material "${slot.material}". Use slice_options with a query to find its id.`);
      st().setSlot(i, { ...(slot.material ? { material: slot.material } : {}), ...(slot.color ? { color: slot.color } : {}) });
    }
    for (const [k, v] of Object.entries((a.settings as Record<string, unknown> | undefined) ?? {})) st().setUser(k, v === null ? undefined : (v as never));
    if (a.w50_mode) {
      if (st().printerId !== 'bcn3d-w50') throw new Error('w50_mode is only for the BCN3D Epsilon W50.');
      s.setW50Mode(String(a.w50_mode) as never);
    }
    return config(Object.keys((a.settings as object) ?? {}).length ? [...new Set([...COMMON_KEYS, ...Object.keys(a.settings as object)])] : COMMON_KEYS);
  },

  async slice_run(a) {
    const s = await S();
    await showTab('slice');
    const { useSceneStore } = await import('../../store/useSceneStore');
    if (!useSceneStore.getState().objects.some((o) => o.visible && o.role !== 'negative')) throw new Error('There is nothing on the plate. Add a model in the Model tab (or send the CAD part with cad_send_to_model).');
    const r = await s.runSlice(a.plate === undefined ? undefined : Number(a.plate));
    if (!r) throw new Error(s.useSlicerStore.getState().error || 'The slice did not finish.');
    return resultSummary();
  },

  async slice_gcode() {
    const s = await S();
    const st = s.useSlicerStore.getState();
    if (!st.result) throw new Error('Nothing is sliced yet. Run slice_run first.');
    const text = s.finalGcode(st.result);
    return { fileName: `${st.result.fileName}.gcode`, stale: st.stale, data: textB64(text), bytes: text.length };
  },
};
