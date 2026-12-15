// Resin workspace state, the worker client and the files the printer reads.
import { create } from 'zustand';
import { useSceneStore } from '../store/useSceneStore';
import { worldPositions } from '../scene/geometry';
import { saveBlob, safeName } from '../features/export/writers';
import { DEFAULT_RESIN, RESIN_PRINTERS, type ResinPrinter, type ResinResult, type ResinSettings } from './types';

const KEY = 'mesh-studio:resin';
interface Saved { printerId: string; custom: ResinPrinter | null; settings: ResinSettings; /** File type chosen instead of the printer's own ('' = the printer's). */ fileType?: '' | ResinPrinter['format'] }
function load(): Saved {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    if (d?.settings) return { ...d, settings: { ...DEFAULT_RESIN, ...d.settings, hollow: { ...DEFAULT_RESIN.hollow, ...d.settings.hollow }, supports: { ...DEFAULT_RESIN.supports, ...d.settings.supports }, resin: { ...DEFAULT_RESIN.resin, ...d.settings.resin } } };
  } catch { /* ignore */ }
  return { printerId: RESIN_PRINTERS[0]!.id, custom: null, settings: DEFAULT_RESIN };
}

interface ResinState extends Saved {
  result: ResinResult | null;
  running: { f: number; what: string } | null;
  error: string | null;
  layer: number;
  view: '3d' | 'layer';
  placingDrain: boolean;
  set: (p: Partial<ResinState>) => void;
}
export const useResin = create<ResinState>()((set) => ({ ...load(), result: null, running: null, error: null, layer: 0, view: '3d', placingDrain: false, set: (p) => set(p) }));
useResin.subscribe((s, p) => {
  if (s.settings === p.settings && s.printerId === p.printerId && s.custom === p.custom && s.fileType === p.fileType) return;
  try { localStorage.setItem(KEY, JSON.stringify({ printerId: s.printerId, custom: s.custom, settings: s.settings, fileType: s.fileType ?? '' })); } catch { /* full */ }
  if (s.result && (s.settings !== p.settings || s.printerId !== p.printerId)) useResin.setState({ result: null });
});
export const printerOf = (s = useResin.getState()): ResinPrinter => (s.printerId === 'custom' && s.custom) || RESIN_PRINTERS.find((p) => p.id === s.printerId) || RESIN_PRINTERS[0]!;
/** The file type that will be written. */
export const fileTypeOf = (s = useResin.getState()): ResinPrinter['format'] => s.fileType || printerOf(s).format;
export const FILE_TYPES: Record<ResinPrinter['format'], string> = { sl1: 'Prusa SL1 / SL1S (.sl1s)', ctb: 'Chitubox (.ctb)', goo: 'Elegoo (.goo)', png: 'Layer pictures (ZIP)' };
export const patch = (p: Partial<ResinSettings>) => useResin.setState((s) => ({ settings: { ...s.settings, ...p } }));

/** Every visible part of the Model tab as one soup. */
export function scenePositions(): Float32Array {
  const objs = useSceneStore.getState().objects.filter((o) => o.visible && o.role !== 'negative');
  const parts = objs.map(worldPositions);
  const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let k = 0;
  for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}

let worker: Worker | null = null, seq = 0;
export async function sliceResin(positions = scenePositions()): Promise<ResinResult | null> {
  if (positions.length < 9) { useResin.setState({ error: 'Add a model in the Model tab first.' }); return null; }
  worker?.terminate();
  worker = new Worker(new URL('./resin.worker.ts', import.meta.url), { type: 'module', name: 'resin' });
  const id = ++seq, s = useResin.getState();
  useResin.setState({ running: { f: 0, what: 'Starting' }, error: null, result: null });
  return new Promise((resolve) => {
    worker!.onmessage = (e: MessageEvent<{ id: number; progress?: number; what?: string; ok?: boolean; result?: ResinResult; error?: string }>) => {
      if (e.data.id !== id) return;
      if (e.data.progress !== undefined) { useResin.setState({ running: { f: e.data.progress, what: e.data.what ?? '' } }); return; }
      if (e.data.ok) { useResin.setState({ result: e.data.result!, running: null, layer: 0 }); resolve(e.data.result!); }
      else { useResin.setState({ error: e.data.error ?? 'Slicing failed.', running: null }); resolve(null); }
      worker?.terminate(); worker = null;
    };
    worker!.postMessage({ id, job: { positions: positions.slice(), printer: printerOf(s), settings: s.settings } });
  });
}
export function cancelResin() { worker?.terminate(); worker = null; useResin.setState({ running: null }); }

const ini = (o: Record<string, string | number>) => Object.entries(o).map(([k, v]) => `${k} = ${v}`).join('\n') + '\n';

/** The print file: Prusa SL1 / SL1S archive, or a plain ZIP of layer pictures with the settings. */
export async function resinFile(name = 'print'): Promise<{ blob: Blob; file: string }> {
  const s = useResin.getState(), r = s.result, P0 = printerOf(s), S = s.settings;
  if (!r) throw new Error('Slice first.');
  const P = { ...P0, format: fileTypeOf(s) };
  if (P.format === 'ctb' || P.format === 'goo') {
    const { pngPixels, writeCtb, writeGoo } = await import('./formats');
    const layers = { count: r.images.length, get: async (i: number) => { const d = await pngPixels(r.images[i]!); if (d.w !== P.resX || d.h !== P.resY) throw new Error('The layers do not match the printer screen. Slice again.'); return d.px; } };
    const progress = (f: number) => useResin.setState({ running: { f, what: `Writing the ${P.format === 'ctb' ? 'Chitubox' : 'Elegoo'} file` } });
    const info = { resX: P.resX, resY: P.resY, width: P.width, depth: P.depth, height: P.height, layer: S.layer, bottomLayers: S.bottomLayers, exposure: S.exposure, bottomExposure: S.bottomExposure, lift: S.lift, liftSpeed: S.liftSpeed, retractSpeed: S.retractSpeed, lightOff: S.lightOff, mirror: !!P.mirror, printTime: r.time, volumeMl: r.volume / 1000, machine: P.name };
    let bytes: Uint8Array;
    try { bytes = P.format === 'ctb' ? await writeCtb(info, layers, progress) : await writeGoo(info, layers, progress); } finally { useResin.setState({ running: null }); }
    const job = safeName(name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30) || 'print';
    return { blob: new Blob([bytes as BlobPart], { type: 'application/octet-stream' }), file: `${job}.${P.format}` };
  }
  const JSZip = (await import('jszip')).default;
  const z = new JSZip();
  const job = safeName(name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30) || 'print';
  const ml = r.volume / 1000;
  if (P.format === 'sl1') {
    z.file('config.ini', ini({ action: 'print', jobDir: job, expTime: S.exposure, expTimeFirst: S.bottomExposure, fileCreationTimestamp: new Date().toISOString().slice(0, 19).replace('T', ' at '), layerHeight: S.layer, materialName: S.resin.name, numFade: Math.max(0, S.bottomLayers), numFast: r.layers, numSlow: 0, printProfile: `${S.layer} mm`, printTime: Math.round(r.time), printerModel: P.id === 'prusa-sl1' ? 'SL1' : 'SL1S', printerProfile: P.name, printerVariant: 'default', prusaSlicerVersion: 'Mesh Studio', usedMaterial: ml.toFixed(3) }));
    z.file('prusaslicer.ini', ini({ display_height: P.depth, display_width: P.width, display_pixels_x: P.resX, display_pixels_y: P.resY, display_orientation: 'portrait', display_mirror_x: 1, display_mirror_y: 0, layer_height: S.layer, exposure_time: S.exposure, initial_exposure_time: S.bottomExposure, faded_layers: S.bottomLayers, printer_model: P.id === 'prusa-sl1' ? 'SL1' : 'SL1S', printer_technology: 'SLA' }));
  } else {
    z.file('settings.ini', ini({ printer: P.name, pixels_x: P.resX, pixels_y: P.resY, width_mm: P.width, depth_mm: P.depth, mirrored: P.mirror ? 1 : 0, layer_height_mm: S.layer, layers: r.layers, bottom_layers: S.bottomLayers, bottom_exposure_s: S.bottomExposure, exposure_s: S.exposure, lift_mm: S.lift, lift_speed_mm_min: S.liftSpeed, retract_speed_mm_min: S.retractSpeed, light_off_s: S.lightOff, resin: S.resin.name, resin_ml: ml.toFixed(2), print_time_s: Math.round(r.time) }));
  }
  r.images.forEach((b, i) => z.file(P.format === 'sl1' ? `${job}${String(i).padStart(5, '0')}.png` : `layers/${String(i + 1).padStart(5, '0')}.png`, b));
  const blob = await z.generateAsync({ type: 'blob', compression: 'STORE' });
  return { blob, file: `${job}.${P.format === 'sl1' ? (P.id === 'prusa-sl1' ? 'sl1' : 'sl1s') : 'zip'}` };
}
export async function exportResin() {
  const name = useSceneStore.getState().objects.find((o) => o.visible)?.name ?? 'print';
  const f = await resinFile(name);
  saveBlob(f.file, f.blob, f.file.endsWith('.ctb') || f.file.endsWith('.goo') ? 'application/octet-stream' : 'application/zip');
}
