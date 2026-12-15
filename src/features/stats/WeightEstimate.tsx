import { useState } from 'react';
import type { AnalysisResult } from '../analysis/analysisStore';
import { safeStorage } from '../../settings/safeStorage';

// STL Studio stats port: weight and filament length for FDM printing, plus a rough print time and filament cost.
const MATERIALS = [
  ['PLA', 1.24], ['PETG', 1.27], ['ABS', 1.04], ['ASA', 1.07], ['TPU', 1.21], ['Nylon', 1.14],
] as const;
const INFILL = [0.1, 0.15, 0.2, 0.4, 1] as const;
/** Average volumetric flow (mm³/s at 0.2 mm layers, including slow outer walls and acceleration) and per-layer overhead (s). */
export const PRINTERS = [
  { id: 'bambu', label: 'Bambu Lab (X1 / P1 / A1)', flow: 8, layer: 3 },
  { id: 'mk4', label: 'Prusa MK4 / Core One', flow: 6, layer: 3.5 },
  { id: 'mk3', label: 'Prusa MK3 / MINI', flow: 3.5, layer: 4 },
  { id: 'ender', label: 'Ender-3 / bed slinger', flow: 2.5, layer: 4 },
] as const;
const LAYERS = [0.08, 0.12, 0.16, 0.2, 0.24, 0.28] as const;

export function estimate(volumeMm3: number, areaMm2: number, density: number, infill: number) {
  const shell = Math.min(volumeMm3, areaMm2 * 0.8); // ~0.8 mm of walls/skins
  const extruded = shell + (volumeMm3 - shell) * infill;
  const grams = (extruded / 1000) * density;
  const metres = grams / density / (Math.PI * 0.0875 * 0.0875) / 100; // 1.75 mm filament
  return { grams, metres, extruded };
}

/** Rough print time in seconds: extrusion at the printer's average flow (scaled by layer height) plus a per-layer overhead. */
export function printTime(extrudedMm3: number, heightMm: number, layer: number, printer: { flow: number; layer: number }) {
  const flow = printer.flow * (layer / 0.2);
  const layers = Math.max(1, Math.ceil(heightMm / layer));
  return extrudedMm3 / flow + layers * printer.layer;
}

export function formatDuration(s: number) {
  const m = Math.round(s / 60);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, '0')} min`;
}

const PREF = 'mesh-studio:print-estimate';
function loadPrefs() {
  try {
    const v = JSON.parse(safeStorage.getItem(PREF) as string ?? '{}');
    return { mat: Number(v.mat) || 0, inf: Number.isInteger(v.inf) ? v.inf : 1, printer: Number(v.printer) || 0, layer: Number.isInteger(v.layer) ? v.layer : 3, price: Number(v.price) >= 0 ? Number(v.price) : 80 };
  } catch {
    return { mat: 0, inf: 1, printer: 0, layer: 3, price: 80 };
  }
}

export function WeightEstimate({ result }: { result: AnalysisResult }) {
  const [p, setP] = useState(loadPrefs);
  const set = (patch: Partial<typeof p>) => {
    const next = { ...p, ...patch };
    setP(next);
    safeStorage.setItem(PREF, JSON.stringify(next));
  };
  if (!result.manifold && !result.watertight) return null;
  const { grams, metres, extruded } = estimate(Math.abs(result.volume), result.area, MATERIALS[p.mat]![1], INFILL[p.inf]!);
  const height = result.bboxMax[2] - result.bboxMin[2];
  const layer = LAYERS[p.layer]!;
  const seconds = printTime(extruded, height, layer, PRINTERS[p.printer]!);
  const sel = 'rounded border border-line bg-surface-2 px-1 py-0.5 text-xs';
  return (
    <div className="mt-1.5 rounded-ui-sm border border-line p-2 text-[12.5px]" data-testid="weight">
      <div className="mb-1 flex gap-1.5">
        <select aria-label="Material" value={p.mat} onChange={(e) => set({ mat: +e.target.value })} className={`flex-1 ${sel}`}>
          {MATERIALS.map((m, i) => <option key={m[0]} value={i}>{m[0]} ({m[1]} g/cm³)</option>)}
        </select>
        <select aria-label="Infill" value={p.inf} onChange={(e) => set({ inf: +e.target.value })} className={sel}>
          {INFILL.map((v, i) => <option key={v} value={i}>{v * 100}% infill</option>)}
        </select>
      </div>
      <div className="flex justify-between"><span className="text-muted">Weight</span><span className="font-mono" data-testid="an-weight">≈ {grams.toFixed(1)} g</span></div>
      <div className="flex justify-between"><span className="text-muted">Filament (1.75 mm)</span><span className="font-mono">≈ {metres.toFixed(2)} m</span></div>
      <div className="mt-1.5 flex gap-1.5">
        <select aria-label="Printer" value={p.printer} onChange={(e) => set({ printer: +e.target.value })} className={`flex-1 ${sel}`}>
          {PRINTERS.map((x, i) => <option key={x.id} value={i}>{x.label}</option>)}
        </select>
        <select aria-label="Layer height" value={p.layer} onChange={(e) => set({ layer: +e.target.value })} className={sel}>
          {LAYERS.map((v, i) => <option key={v} value={i}>{v} mm</option>)}
        </select>
      </div>
      <div className="flex justify-between"><span className="text-muted">Print time</span><span className="font-mono" data-testid="an-time">≈ {formatDuration(seconds)}</span></div>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="an-price" className="text-muted">Filament price / kg</label>
        <input id="an-price" type="number" min={0} step={1} value={p.price} onChange={(e) => set({ price: Math.max(0, +e.target.value || 0) })} className="w-16 rounded border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-xs" />
      </div>
      <div className="flex justify-between"><span className="text-muted">Filament cost</span><span className="font-mono" data-testid="an-cost">≈ {((grams / 1000) * p.price).toFixed(2)}</span></div>
      <p className="m-0 mt-1 text-[11px] text-faint">Rough guide (±30 %); your slicer gives the exact time. Supports are not counted.</p>
    </div>
  );
}
