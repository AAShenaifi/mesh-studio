import { Ico } from '../../ui/Ico';
import { useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CloseIcon } from '../../ui/icons';
import { Button, SwitchInput } from '../../ui/primitives';
import { useSceneStore } from '../../store/useSceneStore';
import { worldPositions } from '../../scene/geometry';
import { adaptiveSamples, heightAt, heightLimits, layerTops, smoothSamples, type LayerProfile } from '../extras/layerProfile';
import { usePreviewStack } from './usePreviewStack';
import { useSlicerStore } from '../store';
import { useSliceDialogs } from './dialogs';

/** Printed parts in plate coordinates (bottom on z = 0). */
function plateSoups(): Float32Array[] {
  const objs = useSceneStore.getState().objects.filter((o) => o.visible && o.role !== 'negative' && (o.slice?.role ?? 'normal') === 'normal');
  const soups = objs.map((o) => worldPositions(o));
  let minZ = Infinity;
  for (const p of soups) for (let i = 2; i < p.length; i += 3) minZ = Math.min(minZ, p[i]!);
  if (Number.isFinite(minZ)) for (const p of soups) for (let i = 2; i < p.length; i += 3) p[i] = p[i]! - minZ;
  return soups;
}

const W = 520, Hpx = 420, PAD = { l: 46, r: 14, t: 12, b: 30 };

/**
 * Variable layer height editor (like PrusaSlicer's): the curve is layer height
 * against Z. Drag on the chart to paint heights (left of the line = thinner,
 * right = thicker), add fixed ranges, or let Adaptive derive the curve from the
 * model's slopes.
 */
export function LayerHeightEditor() {
  const close = useSliceDialogs((s) => s.close);
  const s = useSlicerStore();
  const stack = usePreviewStack();
  const base = Number(stack.get(-1, 'layer_height'));
  const h0 = Number(stack.get(-1, 'layer_height_0'));
  const nozzle = s.nozzle;
  const [lo, hi] = heightLimits(nozzle);
  const soups = useMemo(plateSoups, []);
  const height = useMemo(() => {
    let m = 0;
    for (const p of soups) for (let i = 2; i < p.length; i += 3) m = Math.max(m, p[i]!);
    return m || 20;
  }, [soups]);
  const [p, setP] = useState<LayerProfile>(() => ({ ...s.extras.layers, enabled: true }));
  const [quality, setQuality] = useState(0.5);
  const [brush, setBrush] = useState(Math.max(1, Math.round(height / 12)));
  const [range, setRange] = useState({ from: 0, to: Math.round(height / 2), height: base });
  const drag = useRef(false);
  const svg = useRef<SVGSVGElement>(null);

  const step = p.step || 0.5;
  const nS = Math.ceil(height / step) + 1;
  const xOf = (h: number) => PAD.l + ((h - lo) / (hi - lo || 1)) * (W - PAD.l - PAD.r);
  const yOf = (z: number) => Hpx - PAD.b - (z / height) * (Hpx - PAD.t - PAD.b);
  const tops = useMemo(() => layerTops(p, height, base, h0, nozzle), [p, height, base, h0, nozzle]);
  const uniform = Math.ceil((height - h0) / base - 1e-6) + 1;
  const curve = useMemo(() => {
    const pts: string[] = [];
    for (let z = 0; z <= height + 1e-9; z += Math.max(0.05, height / 300)) pts.push(`${xOf(heightAt(p, z, base, nozzle)).toFixed(1)},${yOf(z).toFixed(1)}`);
    return pts.join(' ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p, height, base, nozzle, lo, hi]);

  const paintAt = (clientX: number, clientY: number) => {
    const r = svg.current?.getBoundingClientRect();
    if (!r) return;
    const x = ((clientX - r.left) / r.width) * W, y = ((clientY - r.top) / r.height) * Hpx;
    const z = ((Hpx - PAD.b - y) / (Hpx - PAD.t - PAD.b)) * height;
    const target = Math.max(lo, Math.min(hi, lo + ((x - PAD.l) / (W - PAD.l - PAD.r)) * (hi - lo)));
    const samples = p.samples.length === nS ? p.samples.slice() : Array.from({ length: nS }, (_, i) => heightAt({ ...p, samples: [] }, i * step, base, nozzle));
    for (let i = 0; i < nS; i++) {
      const d = Math.abs(i * step - z);
      if (d > brush) continue;
      const k = 0.5 * (1 + Math.cos((Math.PI * d) / brush)); // smooth falloff
      samples[i] = Math.round((samples[i]! + (target - samples[i]!) * k) * 1000) / 1000;
    }
    setP({ ...p, samples, step });
  };

  const save = () => {
    s.setExtras({ layers: p });
    close();
  };

  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content data-testid="layer-editor" className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-24px)] w-[min(900px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line-strong bg-surface shadow-2xl outline-none">
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <Dialog.Title className="m-0 flex min-w-0 items-center gap-2 text-base font-extrabold"><Ico name="layers" size={19} className="shrink-0 text-accent-hi" />Variable layer height</Dialog.Title>
            <Dialog.Close aria-label="Close" className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"><CloseIcon /></Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Layer height profile along Z</Dialog.Description>
          <div className="flex min-h-0 flex-1 gap-4 overflow-y-auto p-4 max-md:flex-col">
            <div className="flex flex-col gap-1">
              <svg
                ref={svg}
                viewBox={`0 0 ${W} ${Hpx}`}
                className="w-[min(520px,90vw)] touch-none select-none rounded-[8px] border border-line bg-page"
                data-testid="layer-chart"
                onPointerDown={(e) => { drag.current = true; (e.target as Element).setPointerCapture?.(e.pointerId); paintAt(e.clientX, e.clientY); }}
                onPointerMove={(e) => drag.current && paintAt(e.clientX, e.clientY)}
                onPointerUp={() => (drag.current = false)}
              >
                {/* layer boundaries */}
                {tops.length < 1500 && tops.map((z, i) => <line key={i} x1={PAD.l - 8} x2={PAD.l - 2} y1={yOf(z)} y2={yOf(z)} stroke="#5a4a6e" strokeWidth={0.6} />)}
                {p.ranges.map((r, i) => <rect key={i} x={PAD.l} width={W - PAD.l - PAD.r} y={yOf(Math.max(r.from, r.to))} height={Math.abs(yOf(r.from) - yOf(r.to))} fill="#4cc9f0" opacity={0.12} />)}
                <line x1={xOf(base)} x2={xOf(base)} y1={PAD.t} y2={Hpx - PAD.b} stroke="#80519f" strokeDasharray="4 4" />
                <polyline points={curve} fill="none" stroke="#e1cce8" strokeWidth={2} />
                <line x1={PAD.l} x2={W - PAD.r} y1={Hpx - PAD.b} y2={Hpx - PAD.b} stroke="#5a4a6e" />
                <line x1={PAD.l} x2={PAD.l} y1={PAD.t} y2={Hpx - PAD.b} stroke="#5a4a6e" />
                {[lo, base, hi].map((h) => <text key={h} x={xOf(h)} y={Hpx - 10} fill="#a89bb5" fontSize={11} textAnchor="middle">{h.toFixed(2)}</text>)}
                {[0, height / 2, height].map((z) => <text key={z} x={PAD.l - 10} y={yOf(z) + 4} fill="#a89bb5" fontSize={11} textAnchor="end">{z.toFixed(1)}</text>)}
              </svg>
              <p className="m-0 text-[11.5px] text-faint">Drag on the chart: left = thinner layers, right = thicker. Z (mm) up, layer height (mm) across; dashed = process height.</p>
            </div>
            <div className="flex min-w-[240px] flex-1 flex-col gap-2 text-[12.5px]">
              <label className="flex items-center justify-between gap-2">Use this profile <SwitchInput checked={p.enabled} onChange={(v) => setP({ ...p, enabled: v })} label="Use variable layer height" /></label>
              <p className="m-0 font-mono text-[12px]" data-testid="layer-summary">{tops.length} layers ({uniform} uniform) · {lo.toFixed(2)}–{hi.toFixed(2)} mm allowed</p>
              <label className="flex items-center justify-between gap-2">Brush (Z mm) <input type="number" min={0.2} step={0.5} value={brush} onChange={(e) => setBrush(Math.max(0.2, +e.target.value || 1))} className="w-20 rounded-md border border-line bg-surface-2 px-1 py-0.5 text-right font-mono" /></label>
              <div className="rounded-[8px] border border-line p-2">
                <label className="flex items-center justify-between gap-2">Adaptive quality <input type="range" min={0} max={1} step={0.05} value={quality} onChange={(e) => setQuality(+e.target.value)} aria-label="Adaptive quality" /></label>
                <div className="mt-1 flex gap-1.5">
                  <Button className="!min-h-8 flex-1" data-testid="layers-adaptive" onClick={() => setP({ ...p, enabled: true, step, samples: adaptiveSamples(soups, height, step, quality, nozzle) })}>Adaptive</Button>
                  <Button className="!min-h-8 flex-1" disabled={!p.samples.length} onClick={() => setP({ ...p, samples: smoothSamples(p.samples, 3) })}>Smooth</Button>
                  <Button variant="ghost" className="!min-h-8" onClick={() => setP({ ...p, samples: [], ranges: [] })}>Reset</Button>
                </div>
              </div>
              <div className="rounded-[8px] border border-line p-2">
                <b className="text-[12px]">Height ranges</b>
                {p.ranges.map((r, i) => (
                  <div key={i} className="mt-1 flex items-center justify-between font-mono text-[12px]" data-testid="range-row">
                    <span>{r.from}–{r.to} mm → {r.height} mm</span>
                    <button type="button" className="text-muted hover:text-err" onClick={() => setP({ ...p, ranges: p.ranges.filter((_, j) => j !== i) })}>Remove</button>
                  </div>
                ))}
                <div className="mt-1.5 grid grid-cols-3 gap-1">
                  {(['from', 'to', 'height'] as const).map((k) => (
                    <label key={k} className="flex flex-col text-[10.5px] text-faint">
                      {k === 'height' ? 'Layer mm' : `${k === 'from' ? 'From' : 'To'} Z`}
                      <input type="number" step={k === 'height' ? 0.02 : 0.5} aria-label={`Range ${k}`} value={range[k]} onChange={(e) => setRange({ ...range, [k]: +e.target.value })} className="rounded-md border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-[12px]" />
                    </label>
                  ))}
                </div>
                <Button className="mt-1 !min-h-7 w-full text-xs" data-testid="add-range" onClick={() => setP({ ...p, enabled: true, ranges: [...p.ranges, { ...range, height: Math.max(lo, Math.min(hi, range.height)) }] })}>Add range</Button>
              </div>
              <p className="m-0 text-[11px] text-faint">How it prints: the slicer stretches the model in Z so these layers become uniform engine layers, then maps the G-code back and scales each layer's flow to its real thickness.</p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button variant="primary" onClick={save} data-testid="layers-save">Apply</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
