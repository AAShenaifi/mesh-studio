import { useSceneStore } from '../store/useSceneStore';
import type { ParsedGcode } from './gcode/parse';
import { postprocess } from './gcode/postprocess';
import { buildJob, outOfBounds, plateMeshes, type JobConfig } from './job';
import type { SliceJob, SliceMetadata } from './engine/run';
import { presetOf, useSlicerStore, type SliceResult, type SliceSummary } from './store';
import { parseGcode } from './gcode/parse';
import { brickPass, noTravelPass, seamPass, stitchAtLayer, toRelativeE, unwarpGcode, zaaPass, type LayerWarp, type Zone } from './gcode/passes';
import { layerTops, makeWarp, topOf, warpSoup } from './extras/layerProfile';
import { surfaceProbe, topSurface } from './extras/probe';
import { nonPlanarPass, warpSurfacePass } from './gcode/nonplanar';
import { applyThermal, computeThermal, type ThermalLayer } from './gcode/thermal';
import { rangePass, type RangeSpec } from './gcode/ranges';
import { backupPass, endlessSpoolGroups } from './gcode/backup';
import { defaultHead, hullOfSoup, planSequence, type SeqPlan } from './extras/sequential';
import { fuzzyTopPass, scarfPass } from './gcode/surface';
import { fuzzyPaintPass, toGcodeFrame } from './gcode/paintPasses';
import { customGcodePass } from './gcode/customGcode';
import { makeWarpField, warpSoupXY, type WarpField } from './extras/warp';
import { filamentDiameter, jobUsage, useSpools } from './spools';
import { worldBox, worldPositions } from '../scene/geometry';
import type { SceneObject } from '../scene/types';
import type { PrinterPreset } from './data/printers';
import { kernel } from '../geometry/kernel';
import type { PlateMesh } from './job';
import { flushLength, towerVolumes } from './flush';
import { objectsOnPlate, rebaseObjectsToPlateOrigin } from './plates';

/** Headline numbers of a result (compare panel). */
export function summarize(r: SliceResult, label: string): SliceSummary {
  let grams = 0, mm = 0, cost = 0;
  for (const u of jobUsage(r)) { mm += u.mm; grams += u.grams; cost += u.cost; }
  return { printTime: r.printTime, grams, filamentMm: mm, layers: r.parsed.layerZ.length, cost, label, at: Date.now() };
}

/** Printed parts for sequential printing: XY hull and height above the plate. */
export function sequenceObjects(objects: SceneObject[]) {
  const parts = objects.filter((o) => o.visible && o.role !== 'negative' && (o.slice?.role ?? 'normal') === 'normal');
  let minZ = Infinity;
  for (const o of parts) minZ = Math.min(minZ, worldBox(o).min.z);
  return parts.map((o) => ({ id: o.id, name: o.name, hull: hullOfSoup(worldPositions(o)), height: worldBox(o).max.z - minZ }));
}

/** Print order and collisions for one-at-a-time printing on this printer. */
export function plateSequence(objects: SceneObject[], printer: PrinterPreset): SeqPlan {
  return planSequence(sequenceObjects(objects), defaultHead(printer));
}

/** Height ranges of the panel plus modifier objects that set a nozzle temperature (their Z extent). */
export function heightRanges(objects: SceneObject[]): RangeSpec[] {
  const ex = useSlicerStore.getState().extras;
  const out: RangeSpec[] = ex.ranges.map((r, i) => ({ z0: r.z0, z1: r.z1, temp: r.temp, fan: r.fan, flow: r.flow, speed: r.speed, enter: r.enter, leave: r.leave, label: `height range ${i + 1} (${Math.min(r.z0, r.z1)}–${Math.max(r.z0, r.z1)} mm)` }));
  const parts = objects.filter((o) => o.visible && o.role !== 'negative' && (o.slice?.role ?? 'normal') === 'normal');
  let minZ = Infinity;
  for (const o of parts) minZ = Math.min(minZ, worldBox(o).min.z);
  if (!Number.isFinite(minZ)) return out;
  for (const o of objects) {
    const t = o.visible && o.slice?.role === 'modifier' ? Number(o.slice.settings?.material_print_temperature) : NaN;
    if (!(t > 0)) continue;
    const b = worldBox(o);
    out.push({ z0: Math.max(0, b.min.z - minZ), z1: b.max.z - minZ, temp: t, label: `modifier ${o.name}` });
  }
  // calibration towers carry their own bands, so removing the tower removes the changes
  for (const o of parts) for (const b of o.slice?.calibration?.bands ?? []) {
    const at = worldBox(o).min.z - minZ;
    out.push({ ...b, z0: at + b.z0, z1: at + b.z1 });
  }
  return out;
}

/** Beam interlocking between every pair of touching printed volumes of different filaments. */
async function interlockPlate(meshes: PlateMesh[], o: { width: number; layers: number; depth: number; avoid: number; skip: number }, layerHeight: number, firstLayer: number, notes: string[]) {
  const parts = meshes.filter((m) => !m.role || m.role === 'normal');
  const box = (p: Float32Array) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k]!, p[i + k]!); b[k + 3] = Math.max(b[k + 3]!, p[i + k]!); }
    return b;
  };
  let pairs = 0, cells = 0;
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
    const a = parts[i]!, b = parts[j]!;
    if (a.slot === b.slot) continue;
    const A = box(a.positions), B = box(b.positions);
    let touch = true;
    for (let k = 0; k < 3; k++) if (A[k]! > B[k + 3]! + o.width || B[k]! > A[k + 3]! + o.width) touch = false;
    if (!touch) continue;
    const r = await kernel<{ a: Float32Array; b: Float32Array; flipped: number; zone: number }>('interlockBeams', { a: a.positions.slice(), b: b.positions.slice(), ...o, layerHeight, firstLayer });
    if (!r.flipped) continue;
    a.positions = r.a;
    b.positions = r.b;
    pairs++;
    cells += r.flipped;
  }
  notes.push(pairs ? `Interlocking: ${pairs} material boundar${pairs === 1 ? 'y' : 'ies'}, ${cells} beam cells swapped (beams ${o.width} mm wide, ${o.layers} layers high, ${o.depth} deep${o.skip ? `, not in the first ${o.skip} layers` : ''}).` : 'Interlocking: no touching volumes of different filaments.');
}

let worker: Worker | null = null;
let busy: { reject: (e: Error) => void } | null = null;

/** Hook for the plate view to supply thumbnails (PNG base64) at slice time. */
export const thumbnailSource: { capture: ((w: number, h: number) => string | null) | null } = { capture: null };

export function configFromStore(): JobConfig {
  const s = useSlicerStore.getState();
  const printer = s.printer();
  const nozzle = printer.nozzles.includes(s.nozzle) ? s.nozzle : printer.nozzle;
  const maxSlots = Math.max(printer.toolheads, printer.mm && s.changer ? printer.mm.slots * printer.mm.maxUnits : 1);
  return {
    printer,
    nozzle,
    preset: presetOf(nozzle, s.presetId),
    coolPlate: s.coolPlate,
    plate: s.plate,
    slots: s.slots.length ? s.slots.slice(0, maxSlots) : [{ material: 'pla', color: '#ffffff' }],
    materials: s.allMaterials(),
    colorMap: s.colorMap,
    user: s.user,
    userExt: s.userExt,
    colorDepth: s.colorDepth,
    changer: s.changer,
    purge: printer.mm && s.changer && !printer.toolChange ? towerVolumes(s.extras.flush, maxSlots) : undefined,
  };
}

/** Cancels a running slice. */
export function cancelSlice() {
  worker?.terminate();
  worker = null;
  busy?.reject(new Error('Slicing cancelled'));
  busy = null;
  useSlicerStore.getState().set({ slicing: null });
}

function runWorker(job: SliceJob, onProgress: (p: number, stage?: string) => void) {
  if (busy) {
    worker?.terminate();
    worker = null;
    busy = null;
  }
  if (!worker) {
    worker = new Worker(new URL('./engine/cura.worker.ts', import.meta.url), { type: 'module', name: 'slicer' });
  }
  return new Promise<{ gcode: ArrayBuffer; parsed: ParsedGcode; meta: SliceMetadata | null; sliceMs: number; warnings: string[] }>((resolve, reject) => {
    busy = { reject };
    worker!.onmessage = (e: MessageEvent<{ type: string; progress?: number; stage?: string; error?: string } & Record<string, unknown>>) => {
      const d = e.data;
      if (d.type === 'progress') onProgress(d.progress ?? 0, d.stage);
      else if (d.type === 'error') {
        busy = null;
        reject(new Error(d.error));
      } else if (d.type === 'done') {
        busy = null;
        resolve(d as never);
      }
    };
    worker!.onerror = (e) => {
      busy = null;
      reject(new Error(`The slicer crashed: ${e.message || 'out of memory?'} Try a smaller model or a larger layer height.`));
      worker?.terminate();
      worker = null;
    };
    const transfer = job.meshes.map((m) => m.stl);
    worker!.postMessage({ id: 1, job }, transfer);
  });
}

export const VERSION = '1.0';

/** Slices the active build plate (or `targetPlateIdx` if provided) with the current printer, filaments and process. */
export async function runSlice(targetPlateIdx?: number, opts?: { switchView?: boolean }): Promise<SliceResult | null> {
  const st = useSlicerStore.getState();
  const cfg = configFromStore();
  const plateIdx = targetPlateIdx ?? st.activePlate;
  const plate = st.plates[plateIdx] ?? st.plates[0];
  const plateLabel = `Plate ${String(plateIdx + 1).padStart(2, '0')}`;
  const allObjects = useSceneStore.getState().objects;
  const rawPlateObjs = st.plates.length > 1
    ? objectsOnPlate(allObjects, plateIdx, st.plates, cfg.printer)
    : allObjects;
  if (!rawPlateObjs.some((o) => o.visible && o.role !== 'negative')) {
    st.set({ error: `Nothing to slice on ${plateLabel}. Move or add a model onto this plate.` });
    return null;
  }
  const objects = rebaseObjectsToPlateOrigin(rawPlateObjs, plateIdx, cfg.printer);
  const outside = outOfBounds(objects, cfg.printer);
  if (outside.length) {
    st.set({ error: `${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside ${plateLabel} (${cfg.printer.model} build volume). Use Arrange, scale down, or pick a bigger printer.` });
    return null;
  }
  const towers = objects.filter((o) => o.visible && o.role !== 'negative' && o.slice?.calibration?.bands.length);
  const bad = towers.length > 1 ? 'Print one calibration tower at a time: each changes the whole plate.'
    : towers.length && st.extras.sequential ? 'A calibration tower cannot be printed with "One at a time". Turn that off.'
    : towers.some((o) => o.scale.some((v) => Math.abs(v - 1) > 1e-6) || Math.abs(o.rotation[0]) > 1e-6 || Math.abs(o.rotation[1]) > 1e-6) ? 'A calibration tower must stand upright at its own size. Add it again.'
    : towers.length && st.extras.ranges.length ? 'Remove the height ranges in the advanced options first: they would mix with the calibration tower.' : '';
  if (bad) { st.set({ error: bad }); return null; }
  st.set({ slicing: { progress: 0, stage: 'Preparing the plate' }, error: null });
  try {
    const { meshes, notes, seam, painted, noTravel } = await plateMeshes(objects, cfg, (stage) => useSlicerStore.getState().set({ slicing: { progress: 0, stage } }));
    if (!meshes.length) throw new Error('Nothing printable on the plate.');
    if (towers.length && new Set(meshes.map((m) => m.slot)).size > 1) throw new Error('Print a calibration tower with one filament. Remove the other colours from the plate.');
    const ex = useSlicerStore.getState().extras;
    const probeStack = (await import('./job')).makeStack(cfg, 1);
    const base = Number(probeStack.get(-1, 'layer_height'));
    const h0 = Number(probeStack.get(-1, 'layer_height_0'));
    const extrasNotes: string[] = [];
    // sequential printing: order the objects so the head never hits a finished one
    let sequence: SeqPlan | undefined;
    if (ex.sequential) {
      sequence = plateSequence(objects, cfg.printer);
      if (!sequence.ok) throw new Error(`One-at-a-time printing is not possible: ${sequence.problems.map((p) => p.reason).join('; ')}.`);
      const names = new Map(objects.map((o) => [o.id, o.name]));
      extrasNotes.push(`Sequential printing: ${sequence.order.map((id, i) => `${i + 1}. ${names.get(id)}`).join(', ')} (head radius ${defaultHead(cfg.printer).radius} mm, gantry ${defaultHead(cfg.printer).gantry} mm).`);
    }
    if (ex.interlock.enabled) {
      useSlicerStore.getState().set({ slicing: { progress: 0, stage: 'Interlocking the materials' } });
      await interlockPlate(meshes, ex.interlock, base, h0, extrasNotes);
    }
    const normals = meshes.filter((m) => !m.role || m.role === 'normal').map((m) => m.positions);
    // painted fine layers (item 1f): the Z band the painted triangles span gets a finer layer height
    // (CuraEngine, like every FDM slicer, only varies layer height by Z, never by XY within one layer,
    // so a small painted patch still refines every layer across its whole height range).
    let fineRange: { from: number; to: number; height: number } | null = null;
    if (painted.fine.length) {
      let z0 = Infinity, z1 = -Infinity;
      for (const soup of painted.fine) for (let i = 2; i < soup.length; i += 3) { z0 = Math.min(z0, soup[i]!); z1 = Math.max(z1, soup[i]!); }
      if (Number.isFinite(z0)) fineRange = { from: Math.max(0, z0 - base), to: z1 + base, height: Math.max(0.02, Math.min(base, ex.paint.fineLayer)) };
    }
    const effLayers = fineRange ? { ...ex.layers, enabled: true, ranges: [...ex.layers.ranges, fineRange] } : ex.layers;
    // variable layer height: stretch the meshes so the wanted layers are uniform engine layers
    let warp: LayerWarp | null = null;
    let meshWarp: WarpField | null = null;
    let jobMeshes = meshes;
    if (effLayers.enabled && (effLayers.samples.length || effLayers.ranges.length) && !(ex.warp.enabled && !sequence)) {
      useSlicerStore.getState().set({ slicing: { progress: 0, stage: 'Preparing variable layer heights' } });
      const tops = layerTops(effLayers, topOf(normals), base, h0, cfg.nozzle);
      warp = makeWarp(tops, base);
      const w = warp;
      jobMeshes = meshes.map((m) => ({ ...m, positions: warpSoup(m.positions, tops, w) }));
      if (fineRange) extrasNotes.push(`Painted fine layers: ${fineRange.height} mm layers from ${fineRange.from.toFixed(1)} to ${fineRange.to.toFixed(1)} mm (the whole plate, not just the painted area — layer height cannot vary across one layer).`);
    } else if (ex.warp.enabled && !sequence) {
      // non-planar slicing for ordinary 3-axis printers: warp the meshes with a smooth Z field,
      // slice flat, then map the G-code Z back (warpSurfacePass) so each layer is a curved sheet
      useSlicerStore.getState().set({ slicing: { progress: 0, stage: 'Warping the mesh for non-planar slicing' } });
      const wp = ex.warp;
      const topProbe = wp.kind === 'top' ? topSurface(normals, [0, 0]) : null;
      meshWarp = makeWarpField({ kind: wp.kind, amplitude: wp.amplitude, wavelength: wp.wavelength, angle: wp.angle, start: wp.start, blend: wp.blend, maxSlope: wp.maxSlope, coneHeight: wp.coneHeight, blockRadius: 8, autoLimit: wp.autoLimit, step: wp.step }, normals, topProbe);
      const field = meshWarp;
      jobMeshes = meshes.map((m) => ({ ...m, positions: warpSoupXY(m.positions, field, Math.max(0.4, wp.step)) }));
      extrasNotes.push(`Non-planar slicing: steepest layer slope ${field.steepest.toFixed(1)}° (allowed ${field.allowed.toFixed(1)}°), field at ${(field.scale * 100).toFixed(0)}% of what was asked${field.notes.length ? `; ${field.notes.join('; ')}` : ''}.`);
      if (fineRange) extrasNotes.push('Painted fine layers are off: they cannot be combined with non-planar slicing (both change Z).');
    }
    if (ex.warp.enabled && sequence) extrasNotes.push('Non-planar slicing is off: it cannot be combined with one-at-a-time printing.');
    // the engine's own adaptive layers would break the layer grid the Z warp relies on
    const vase = sequence || meshWarp ? 0 : Math.max(0, Math.round(ex.vaseFrom));
    if (sequence && ex.vaseFrom > 0) extrasNotes.push('Spiral vase is off: it cannot be combined with one-at-a-time printing.');
    if (meshWarp && ex.vaseFrom > 0) extrasNotes.push('Spiral vase is off: it cannot be combined with non-planar slicing.');
    let engineCfg = warp || meshWarp ? { ...cfg, user: { ...cfg.user, adaptive_layer_height_enabled: false } } : cfg;
    if (ex.thinParts) engineCfg = { ...engineCfg, user: { ...engineCfg.user, fill_outline_gaps: true, filter_out_tiny_gaps: false } };
    if (sequence) engineCfg = { ...engineCfg, user: { ...engineCfg.user, print_sequence: 'one_at_a_time' } };
    // vase from layer 1 is the engine's plain spiral vase mode
    const { job, stack } = buildJob(vase === 1 ? { ...engineCfg, user: { ...engineCfg.user, magic_spiralize: true } } : engineCfg, jobMeshes, sequence?.order);
    useSlicerStore.getState().set({ slicing: { progress: 0, stage: 'Slicing' } });
    const prog = (k: number, n: number) => (p: number, stage?: string) => useSlicerStore.getState().set({ slicing: { progress: (k + p) / n, stage: stage === 'preview' ? 'Building the preview' : n > 1 ? `Slicing (pass ${k + 1} of ${n})` : 'Slicing' } });
    const r = await runWorker(job, prog(0, vase > 1 ? 2 : 1));
    let raw = new TextDecoder().decode(r.gcode);
    let changed = false;
    if (vase > 1) {
      // second pass in spiral-vase mode; the first `vase - 1` layers come from the normal slice
      const spiralCfg = { ...engineCfg, user: { ...engineCfg.user, magic_spiralize: true, initial_bottom_layers: vase - 1, bottom_layers: Math.min(vase - 1, Number(stack.get(0, 'bottom_layers'))) } };
      const r2 = await runWorker(buildJob(spiralCfg, jobMeshes).job, prog(1, 2));
      raw = stitchAtLayer(raw, new TextDecoder().decode(r2.gcode), vase - 1);
      extrasNotes.push(`Spiral vase from layer ${vase}: layers 1–${vase - 1} are normal, the rest is one continuous spiral.`);
      changed = true;
    }
    const offset: [number, number] = cfg.printer.originCenter ? [0, 0] : [cfg.printer.bed[0] / 2, cfg.printer.bed[1] / 2];
    const zones: Zone[] = ex.zones.map((z) => ({ x0: z.x - z.w / 2 + offset[0], x1: z.x + z.w / 2 + offset[0], y0: z.y - z.d / 2 + offset[1], y1: z.y + z.d / 2 + offset[1], z0: Math.min(z.z0, z.z1), z1: Math.max(z.z0, z.z1) }));
    // no-travel objects (slice role "notravel"): their box, in G-code coordinates, added as a zone
    for (const soup of noTravel) {
      const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = 0; i < soup.length; i += 3) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k]!, soup[i + k]!); b[k + 3] = Math.max(b[k + 3]!, soup[i + k]!); }
      if (!Number.isFinite(b[0])) continue;
      zones.push({ x0: b[0]! + offset[0], x1: b[3]! + offset[0], y0: b[1]! + offset[1], y1: b[4]! + offset[1], z0: b[2]!, z1: b[5]! });
    }
    const ranges = heightRanges(objects);
    const spools = useSpools.getState();
    const backupMap = Object.entries(spools.backup).filter(([a, b]) => +a < cfg.slots.length && b < cfg.slots.length);
    const assigned = Object.keys(spools.slotSpool).length > 0;
    const multi = (cfg.changer && !!cfg.printer.mm) || cfg.printer.toolheads > 1;
    const nonPlanar = ex.nonPlanar.enabled && !sequence && !meshWarp;
    if (ex.nonPlanar.enabled && sequence) extrasNotes.push('Non-planar top skin is off: it cannot be combined with one-at-a-time printing.');
    if (ex.nonPlanar.enabled && meshWarp) extrasNotes.push('Non-planar top skin is off: it cannot be combined with non-planar (mesh warp) slicing.');
    const gc = ex.gcode;
    const hasCustomGcode = !!(gc.layerChange.trim() || gc.toolChange.trim() || gc.beforeObject.trim() || gc.afterObject.trim() || gc.atZ.length);
    let thermal: ThermalLayer[] | undefined;
    let backups: SliceResult['backups'];
    if (warp || meshWarp || seam.length || ex.seamLayers.length || painted.seamBlock.length || painted.fuzzy.length || ex.fuzzyTop.enabled || ex.scarf.enabled || ex.zaa || ex.brick || zones.length || nonPlanar || ex.thermal.enabled || ranges.length || backupMap.length || hasCustomGcode) {
      useSlicerStore.getState().set({ slicing: { progress: 1, stage: 'Post-processing' } });
      raw = toRelativeE(raw);
      changed = true;
      if (warp) {
        raw = unwarpGcode(raw, warp);
        const hs = warp.z.slice(1).map((z, k) => z - warp!.z[k]!);
        extrasNotes.push(`Variable layer height: ${Math.min(...hs).toFixed(2)}–${Math.max(...hs).toFixed(2)} mm layers.`);
      }
      if (meshWarp) {
        const res = warpSurfacePass(raw, meshWarp, base, Math.max(0.4, ex.warp.step));
        raw = res.text;
        extrasNotes.push(`Non-planar slicing: ${res.moves} moves with Z changing within their layer (steepest ${res.steepest.toFixed(1)}°).`);
      }
      if (seam.length || ex.seamLayers.length || painted.seamBlock.length) {
        const all = new Float32Array(seam.reduce((a, b) => a + b.length, 0));
        let o = 0;
        for (const t of seam) { all.set(t, o); o += t.length; }
        for (let i = 0; i < all.length; i += 3) { all[i] = all[i]! + offset[0]; all[i + 1] = all[i + 1]! + offset[1]; }
        const block = painted.seamBlock.length ? toGcodeFrame(painted.seamBlock, offset) : undefined;
        const rules = ex.seamLayers.map((s) => ({ layer: s.layer, x: s.x + offset[0], y: s.y + offset[1] }));
        const res = seamPass(raw, all, 6, { rules, block, avoid: ex.paint.seamAvoid });
        raw = res.text;
        if (seam.length && !rules.length && !block) {
          // keep the plain wording when only the painted seam is in play (older notes rely on it)
          extrasNotes.push(`Painted seam: ${res.moved} wall loops start on the painted area.`);
        } else {
          const bits: string[] = [];
          if (seam.length) bits.push('painted seam');
          if (rules.length) bits.push(`${rules.length} seam-by-layer rule${rules.length === 1 ? '' : 's'}`);
          if (block) bits.push('a painted seam blocker');
          extrasNotes.push(`Seam (${bits.join(', ')}): ${res.moved} wall loops start where asked.`);
        }
      }
      if (painted.fuzzy.length && !vase) {
        const fz = toGcodeFrame(painted.fuzzy, offset);
        const res = fuzzyPaintPass(raw, fz, { thickness: ex.paint.fuzzyThickness, pointDist: ex.paint.fuzzyPointDist, reach: Math.max(1, ex.paint.fuzzyThickness * 3) });
        raw = res.text;
        extrasNotes.push(`Painted fuzzy skin: ${res.points} points roughened on ${res.layers} layer${res.layers === 1 ? '' : 's'} (${ex.paint.fuzzyThickness} mm, a point every ${ex.paint.fuzzyPointDist} mm).`);
      }
      if (ex.zaa && !meshWarp) {
        const res = zaaPass(raw, surfaceProbe(normals, offset));
        raw = res.text;
        extrasNotes.push(`Z anti-aliasing: ${res.moves} top-surface moves follow the model surface.`);
      }
      if (ex.fuzzyTop.enabled && !vase && !meshWarp) {
        const f = ex.fuzzyTop;
        const res = fuzzyTopPass(raw, { layers: f.layers, thickness: f.thickness, pointDist: f.pointDist });
        raw = res.text;
        extrasNotes.push(`Fuzzy skin on the top layers: ${res.loops} outer wall loops from layer ${res.fromLayer + 1} up (${f.thickness} mm rough, a point every ${f.pointDist} mm).`);
      }
      if (ex.scarf.enabled && !vase && !meshWarp) {
        const sc = ex.scarf;
        const res = scarfPass(raw, { length: sc.length, layerHeight: base, startHeight: sc.startHeight, step: 0.6 });
        raw = res.text;
        extrasNotes.push(`Scarf seam: ${res.loops} outer wall loops start and end in a ${sc.length} mm taper${res.skipped ? ` (${res.skipped} loops too short, left as they are)` : ''}.`);
      }
      if (nonPlanar) {
        const np = ex.nonPlanar;
        const res = nonPlanarPass(raw, topSurface(normals, offset), {
          layers: np.layers, maxAngle: np.maxAngle, minAngle: np.minAngle, coneAngle: np.coneAngle, coneHeight: np.coneHeight, blockRadius: np.blockRadius,
          layerHeight: base, lineWidth: Number(stack.get(0, 'skin_line_width')) || cfg.nozzle, speed: Number(stack.get(0, 'speed_topbottom')) || 40,
          travelSpeed: Number(stack.get(0, 'speed_travel')) || 150, retract: Number(stack.get(0, 'retraction_amount')) || 0.8,
          filamentDiameter: Number(stack.get(0, 'material_diameter')) || 1.75, ironing: np.ironing, ironFlow: 0.1, ironSpacing: 0.15,
        });
        raw = res.text;
        extrasNotes.push(res.regions
          ? `Non-planar top skin: ${res.moves} moves follow the surface in ${res.regions} region${res.regions === 1 ? '' : 's'} (${np.layers} sheets, steepest step ${res.steepest.toFixed(1)}° ≤ ${np.maxAngle}°${np.ironing ? `, ${res.ironMoves} ironing moves` : ''}; ${res.clearanceSkipped} surface cells left planar by the nozzle-cone check).`
          : `Non-planar top skin: no top surface between ${np.minAngle}° and ${np.maxAngle}° that the nozzle can reach (${res.clearanceSkipped} cells failed the clearance check).`);
      }
      if (ex.brick && !meshWarp) {
        const res = brickPass(raw);
        raw = res.text;
        extrasNotes.push(`Brick layers: ${res.shifted} inner wall loops raised half a layer.`);
      }
      if (zones.length) {
        const res = noTravelPass(raw, zones);
        raw = res.text;
        extrasNotes.push(`No-travel zones: ${res.rerouted} travel moves re-routed${noTravel.length ? ` (${noTravel.length} from painted/role no-travel objects)` : ''}.`);
      }
      const fanPrefix = cfg.printer.firmware === 'bambu' ? 'P1' : '';
      if (ex.thermal.enabled) {
        const t = ex.thermal;
        thermal = computeThermal(raw, { ...t, filamentDiameter: Number(stack.get(0, 'material_diameter')) || 1.75, fanPrefix });
        const res = applyThermal(raw, thermal, { minSpeed: t.minSpeed, fanPrefix });
        raw = res.text;
        const fans = thermal.map((l) => l.fan);
        extrasNotes.push(`Thermal helper: fan ${Math.min(...fans)}–${Math.max(...fans)} % by layer area, layer time and overhangs; ${res.slowed} short layer${res.slowed === 1 ? '' : 's'} slowed to the ${t.minLayerTime} s minimum.`);
      }
      if (ranges.length) {
        const res = rangePass(raw, ranges, (tool) => Number(stack.get(Math.min(tool, stack.extruderCount - 1), 'material_print_temperature')), stack.extruderCount, fanPrefix, (tool) => Number(stack.get(Math.min(tool, stack.extruderCount - 1), 'retraction_amount')));
        raw = res.text;
        const entered = res.events.filter((e) => e.kind === 'enter');
        extrasNotes.push(`Height ranges: ${entered.map((e) => `${ranges[e.range]!.label} from layer ${e.layer + 1}`).join(', ') || 'no layer inside the ranges'}.`);
      }
      if (backupMap.length) {
        if (!multi) extrasNotes.push('Backup spools need a filament changer or several tool heads: ignored for this printer.');
        else {
          const slotsInfo = cfg.slots.map((sl, i) => {
            const sp = spools.spools.find((x) => x.id === spools.slotSpool[i]);
            const mat = cfg.materials.find((m) => m.id === (sp?.material ?? sl.material));
            return { remaining: sp ? sp.remaining : Infinity, gPerMm: (Math.PI * (filamentDiameter(stack, i) / 2) ** 2 * (mat?.density ?? 1.24)) / 1000, backup: spools.backup[i] ?? -1 };
          });
          const res = backupPass(raw, slotsInfo);
          raw = res.text;
          backups = res.switches.map((w) => ({ from: w.from, to: w.to, layer: w.layer }));
          for (const w of res.switches) extrasNotes.push(`Backup spool: filament ${w.from + 1} runs out at layer ${w.layer + 1}; the print continues with filament ${w.to + 1}.`);
          for (const q of res.short) extrasNotes.push(`Filament ${q.slot + 1}: the job needs ${q.need.toFixed(1)} g but the spool has ${q.have.toFixed(1)} g left${spools.backup[q.slot] === undefined ? ' and no backup' : ''}.`);
          if (!res.switches.length && !res.short.length) extrasNotes.push(`Backup spools: every spool holds enough for this job (backups ${backupMap.map(([a, b]) => `${+a + 1}→${b + 1}`).join(', ')} stay for runouts).`);
        }
        if (cfg.printer.firmware === 'klipper' && spools.happyHare && multi) {
          const groups = endlessSpoolGroups(cfg.slots.length, spools.backup);
          raw = raw.replace(/\n;LAYER:0\n/, `\nMMU_ENDLESS_SPOOL ENABLE=1 GROUPS=${groups.join(',')} ; backup spools (Happy Hare)\n;LAYER:0\n`);
        }
      }
      if (hasCustomGcode) {
        const bedTemp = Number(stack.get(-1, 'material_bed_temperature')) || 0;
        const res = customGcodePass(raw, { layerChange: gc.layerChange, toolChange: gc.toolChange, beforeObject: gc.beforeObject, afterObject: gc.afterObject, atZ: gc.atZ.map((a) => ({ z: a.z, gcode: a.gcode })) }, {
          temp: (tool) => Number(stack.get(Math.min(tool, stack.extruderCount - 1), 'material_print_temperature')) || 0,
          bedTemp,
        });
        raw = res.text;
        if (res.inserted) extrasNotes.push(`Custom G-code: ${res.inserted} hook${res.inserted === 1 ? '' : 's'} inserted.`);
      }
    }
    if (!backupMap.length && assigned) {
      // spools on the slots but no backup: say so when one is too light for the job
      r.parsed.filament.forEach((mm, i) => {
        const sp = spools.spools.find((x) => x.id === spools.slotSpool[i]);
        if (!sp || mm <= 0) return;
        const mat = cfg.materials.find((m) => m.id === sp.material);
        const need = (mm * Math.PI * (filamentDiameter(stack, i) / 2) ** 2 * (mat?.density ?? 1.24)) / 1000;
        if (need > sp.remaining) extrasNotes.push(`Filament ${i + 1}: the job needs ${need.toFixed(1)} g but the spool has ${sp.remaining.toFixed(1)} g left and no backup.`);
      });
    }
    // Skirt + Brim / Raft: inject outer skirt loops at the start of layer 0 before the brim prints
    const adhesionType = String(stack.get(-1, 'adhesion_type') ?? 'brim');
    if (useSlicerStore.getState().skirtWithBrim && (adhesionType === 'brim' || adhesionType === 'raft')) {
      const idx = raw.indexOf(';LAYER:0\n');
      if (idx >= 0) {
        const linesCount = Math.max(1, Math.min(20, Math.round(Number(stack.get(0, 'skirt_line_count')) || 2)));
        const gap = Math.max(0.5, Number(stack.get(0, 'skirt_gap')) || 3);
        const lw = Math.max(0.2, Number(stack.get(0, 'line_width')) || 0.4);
        const lh0 = Math.max(0.08, Number(stack.get(0, 'layer_height_0')) || 0.2);
        const f0 = Math.max(300, Math.round((Number(stack.get(0, 'speed_layer_0')) || 20) * 60));
        const dia = filamentDiameter(stack, 0);
        const ePerMm = (lw * lh0) / (Math.PI * (dia / 2) ** 2);
        const [bx0, by0, , bx1, by1] = r.parsed.bounds;
        const bedW = cfg.printer.bed[0], bedD = cfg.printer.bed[1];
        const skirtLines: string[] = [';TYPE:SKIRT', '; Skirt + Brim outer loops'];
        let eAcc = 0;
        for (let l = 0; l < linesCount; l++) {
          const pad = gap + l * lw;
          const x0 = Math.max(2, bx0 - pad);
          const y0 = Math.max(2, by0 - pad);
          const x1 = Math.min(bedW - 2, bx1 + pad);
          const y1 = Math.min(bedD - 2, by1 + pad);
          if (x1 <= x0 + 2 || y1 <= y0 + 2) continue;
          const cr = Math.min(3, (x1 - x0) / 4, (y1 - y0) / 4);
          const pts: Array<[number, number]> = [
            [x0 + cr, y0], [x1 - cr, y0], [x1, y0 + cr], [x1, y1 - cr],
            [x1 - cr, y1], [x0 + cr, y1], [x0, y1 - cr], [x0, y0 + cr], [x0 + cr, y0],
          ];
          const [sx, sy] = pts[0]!;
          skirtLines.push(`G0 F6000 X${sx.toFixed(3)} Y${sy.toFixed(3)} Z${lh0.toFixed(3)}`);
          for (let p = 1; p < pts.length; p++) {
            const [px, py] = pts[p - 1]!;
            const [nx, ny] = pts[p]!;
            eAcc += Math.hypot(nx - px, ny - py) * ePerMm;
            skirtLines.push(`G1 F${f0} X${nx.toFixed(3)} Y${ny.toFixed(3)} E${eAcc.toFixed(5)}`);
          }
        }
        skirtLines.push('G92 E0');
        raw = raw.slice(0, idx + 9) + skirtLines.join('\n') + '\n' + raw.slice(idx + 9);
        changed = true;
        extrasNotes.push(`Skirt + ${adhesionType === 'raft' ? 'Raft' : 'Brim'}: ${linesCount} outer skirt loop${linesCount === 1 ? '' : 's'} added (${gap} mm gap).`);
      }
    }
    const parsed = changed ? parseGcode(raw) : r.parsed;
    const engineTime = r.meta?.printTime && r.meta.printTime !== 6666 ? r.meta.printTime : r.parsed.estimatedTime;
    const baseTime = changed && r.parsed.estimatedTime > 0 ? engineTime * (parsed.estimatedTime / r.parsed.estimatedTime) : engineTime;
    const speedFactor = Math.max(0, Math.min(300, Math.round((useSlicerStore.getState().speedFactor ?? 100) / 5) * 5));
    const printTime = speedFactor > 0 && speedFactor !== 100 ? baseTime * (100 / speedFactor) : baseTime;
    if (speedFactor > 0 && speedFactor !== 100) {
      extrasNotes.push(`Print speed override: ${speedFactor}% (M220 S${speedFactor}).`);
    }
    const thumbs: Array<{ w: number; h: number; png: string }> = [];
    for (const [w, h] of [[300, 300], [96, 96]] as const) {
      const png = thumbnailSource.capture?.(w, h);
      if (png) thumbs.push({ w, h, png });
    }
    const usedSlots = stack.extruderCount;
    let gcode = postprocess(raw, {
      printer: cfg.printer,
      stack,
      printTime,
      parsed,
      filamentNames: cfg.slots.slice(0, usedSlots).map((s) => cfg.materials.find((m) => m.id === s.material)?.name ?? s.material),
      filamentTypes: cfg.slots.slice(0, usedSlots).map((s) => cfg.materials.find((m) => m.id === s.material)?.type ?? ''),
      filamentMaxFlow: cfg.slots.slice(0, usedSlots).map((s) => cfg.materials.find((m) => m.id === s.material)?.maxFlow ?? 12),
      thumbnails: thumbs,
      changer: cfg.changer,
      flush: (prev, next) => flushLength(useSlicerStore.getState().extras.flush, prev, next, filamentDiameter(stack, next)),
      version: VERSION,
    });
    if (speedFactor > 0 && speedFactor !== 100 && cfg.printer.id !== 'bcn3d-w50') {
      const layer0 = gcode.indexOf(';LAYER:0');
      if (layer0 >= 0) {
        gcode = `${gcode.slice(0, layer0)}M220 S${speedFactor} ; Mesh Studio speed override\n${gcode.slice(layer0)}`;
      } else {
        gcode = `M220 S${speedFactor} ; Mesh Studio speed override\n${gcode}`;
      }
      gcode += '\nM220 S100 ; restore default speed\n';
    }
    const names = objects.filter((o) => o.visible && o.role !== 'negative').map((o) => o.name);
    const plateSuffix = st.plates.length > 1 ? `_plate${String(plateIdx + 1).padStart(2, '0')}` : '';
    const fileName = `${(names.length === 1 ? names[0]! : 'plate').replace(/[^\w\-. ]+/g, '_')}${plateSuffix}_${Number(Number(stack.get(-1, 'layer_height')).toFixed(3)) || cfg.preset.layer}mm_${cfg.printer.model.replace(/[^\w]+/g, '')}`;
    const layers = parsed.layerZ.length;
    const before = useSlicerStore.getState().result;
    const sliceRes: SliceResult = { gcode, parsed, meta: r.meta, sliceMs: r.sliceMs, warnings: r.warnings, notes: [...notes, ...extrasNotes], stack, printer: cfg.printer, slots: cfg.slots, materials: cfg.materials, printTime, fileName, extrasNotes, thermal, sequence, backups };
    const nextPlateResults = { ...useSlicerStore.getState().plateResults };
    if (plate) nextPlateResults[plate.id] = sliceRes;
    useSlicerStore.getState().set({
      previous: before && !useSlicerStore.getState().pinBaseline ? summarize(before, 'Previous slice') : useSlicerStore.getState().previous,
      result: sliceRes,
      plateResults: nextPlateResults,
      activePlate: plateIdx,
      slicing: null,
      stale: false,
      ...(opts?.switchView === false ? {} : { view: 'preview' as const }),
      layerRange: [0, Math.max(0, layers - 1)],
      move: 1,
    });
    return sliceRes;
  } catch (err) {
    useSlicerStore.getState().set({ slicing: null, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Slices every non-empty build plate sequentially and stores each plate's preview & G-code in `plateResults`. */
export async function runSliceAllPlates(): Promise<number> {
  const st = useSlicerStore.getState();
  const printer = st.printer();
  const allObjects = useSceneStore.getState().objects;
  const nonEmpty: number[] = [];
  for (let i = 0; i < st.plates.length; i++) {
    const objs = st.plates.length > 1 ? objectsOnPlate(allObjects, i, st.plates, printer) : allObjects;
    if (objs.some((o) => o.visible && o.role !== 'negative')) nonEmpty.push(i);
  }
  if (!nonEmpty.length) {
    st.set({ error: 'No plates have printable models to slice.' });
    return 0;
  }
  let sliced = 0;
  let lastIdx = nonEmpty[0]!;
  for (let k = 0; k < nonEmpty.length; k++) {
    const idx = nonEmpty[k]!;
    useSlicerStore.getState().set({ slicing: { progress: 0.05, stage: `Plate ${String(idx + 1).padStart(2, '0')} (${k + 1}/${nonEmpty.length})` } });
    const res = await runSlice(idx, { switchView: false });
    if (!res) return sliced;
    sliced++;
    lastIdx = idx;
  }
  const finalState = useSlicerStore.getState();
  const showIdx = nonEmpty.includes(st.activePlate) ? st.activePlate : lastIdx;
  const showPlate = finalState.plates[showIdx];
  const showRes = showPlate ? finalState.plateResults[showPlate.id] ?? finalState.result : finalState.result;
  finalState.set({
    activePlate: showIdx,
    ...(showRes ? { result: showRes, layerRange: [0, Math.max(0, showRes.parsed.layerZ.length - 1)], move: 1 } : {}),
    view: 'preview',
    slicing: null,
  });
  return sliced;
}

/** Opens a G-code file for the preview (from any slicer). */
export async function openGcodeFile(file: File) {
  const st = useSlicerStore.getState();
  try {
    st.set({ slicing: { progress: 0.5, stage: `Reading ${file.name}` }, error: null });
    const text = await file.text();
    const { parseGcode } = await import('./gcode/parse');
    const parsed = parseGcode(text);
    if (!parsed.feature.length) throw new Error(`${file.name} has no extrusion moves.`);
    const cfg = configFromStore();
    const { makeStack } = await import('./job');
    const stack = makeStack(cfg, Math.max(1, parsed.filament.length));
    const timeLine = /;\s*(?:TIME|estimated printing time[^=]*=)\s*:?\s*([^\n]+)/i.exec(text.slice(0, 20000));
    let printTime = parsed.estimatedTime;
    if (timeLine) {
      const t = timeLine[1]!.trim();
      if (/^\d+$/.test(t)) printTime = Number(t);
      else {
        const m = /(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/.exec(t);
        if (m) printTime = (+(m[1] ?? 0)) * 86400 + (+(m[2] ?? 0)) * 3600 + (+(m[3] ?? 0)) * 60 + (+(m[4] ?? 0)) || printTime;
      }
    }
    const before = useSlicerStore.getState().result;
    useSlicerStore.getState().set({
      previous: before && !useSlicerStore.getState().pinBaseline ? summarize(before, 'Previous preview') : useSlicerStore.getState().previous,
      result: { gcode: text, parsed, meta: null, sliceMs: 0, warnings: [], notes: [`Opened ${file.name} (G-code from another slicer: the preview uses its moves; time from its header when present).`], stack, printer: cfg.printer, slots: cfg.slots, materials: cfg.materials, printTime, fileName: file.name.replace(/\.(gcode|gco|g|bgcode)$/i, '') },
      slicing: null,
      stale: false,
      view: 'preview',
      layerRange: [0, Math.max(0, parsed.layerZ.length - 1)],
      move: 1,
    });
  } catch (e) {
    useSlicerStore.getState().set({ slicing: null, error: e instanceof Error ? e.message : String(e) });
  }
}
