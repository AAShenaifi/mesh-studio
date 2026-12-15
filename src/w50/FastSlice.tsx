import { useState } from 'react';
import { IS_WEB } from '../platform';
import * as Dialog from '@radix-ui/react-dialog';
import { useSceneStore } from '../store/useSceneStore';
import { useSlicerStore, type SliceResult } from '../slicer/store';
import { runSlice } from '../slicer/slice';
import { worldPositions } from '../scene/geometry';
import { autoOrientSelected } from '../features/prep/orient';
import type { SceneObject } from '../scene/types';
import type { Layer } from '../slicer/settings/stack';
import type { PrinterPreset } from '../slicer/data/printers';
import { btn, primary } from './Monitor';

/** Thin parts that rest on a small area: most likely tilted. */
export function tilted(objects: SceneObject[]): SceneObject[] {
  return objects.filter((o) => {
    if (!o.visible || (o.role ?? 'normal') === 'negative') return false;
    const p = worldPositions(o);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i++) { lo[i % 3] = Math.min(lo[i % 3]!, p[i]!); hi[i % 3] = Math.max(hi[i % 3]!, p[i]!); }
    const z = lo[2]!;
    let contact = 0, shadow = 0;
    for (let i = 0; i + 8 < p.length; i += 9) {
      const area = Math.abs((p[i + 3]! - p[i]!) * (p[i + 7]! - p[i + 1]!) - (p[i + 6]! - p[i]!) * (p[i + 4]! - p[i + 1]!)) / 2;
      shadow += area / 2; // top and bottom both project onto the bed
      if (p[i + 2]! - z < 0.05 && p[i + 5]! - z < 0.05 && p[i + 8]! - z < 0.05) contact += area;
    }
    const span = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!);
    return hi[2]! - z < span * 0.15 && shadow > 0 && contact < shadow * 0.2;
  });
}

const LABEL: Record<string, [string, string]> = {
  layer_height: ['Layer height', 'mm'], wall_line_count: ['Walls', ''], top_layers: ['Top layers', ''], bottom_layers: ['Bottom layers', ''],
  infill_sparse_density: ['Infill', '%'], infill_pattern: ['Infill pattern', ''], top_bottom_pattern: ['Top/bottom pattern', ''],
  speed_infill: ['Infill speed', 'mm/s'], speed_wall_0: ['Outer wall speed', 'mm/s'], speed_wall_x: ['Inner wall speed', 'mm/s'],
  speed_topbottom: ['Top/bottom speed', 'mm/s'], speed_travel: ['Travel speed', 'mm/s'],
  acceleration_print: ['Acceleration', 'mm/s²'], acceleration_wall_0: ['Outer wall acceleration', 'mm/s²'],
  acceleration_infill: ['Infill acceleration', 'mm/s²'], acceleration_topbottom: ['Top/bottom acceleration', 'mm/s²'], acceleration_travel: ['Travel acceleration', 'mm/s²'],
};
/** Kept on purpose, so the print still sticks and the part stays the right size. */
const KEPT: Array<[string, string, string]> = [
  ['speed_layer_0', 'First layer speed', 'mm/s'], ['material_print_temperature', 'Nozzle', '°C'], ['material_bed_temperature', 'Bed', '°C'],
  ['adhesion_type', 'Bed adhesion', ''], ['brim_width', 'Brim', 'mm'], ['support_enable', 'Supports', ''], ['retraction_amount', 'Retraction', 'mm'],
];

/** Settings to try, scaled to the active printer's real max flow, speed, travel, and acceleration. */
export function candidates(nozzle: number, printer?: PrinterPreset): Layer[] {
  const layer = Math.round(nozzle * 0.75 * 100) / 100;
  const maxFlow = printer ? printer.maxFlow * (nozzle >= 0.6 ? 1.3 : nozzle <= 0.25 ? 0.4 : 1) : 8;
  const flowCap = Math.max(20, Math.floor(maxFlow / (nozzle * layer)));
  const maxSp = printer ? Math.max(60, printer.speed) : 60;
  const v = (n: number) => Math.max(20, Math.round(Math.min(n, flowCap, maxSp)));
  const travel = printer ? Math.max(200, Math.round(printer.travel)) : 200;
  const accel = printer ? Math.max(2000, Math.round(printer.accel)) : 2000;
  const wallAccel = Math.round(Math.min(accel, Math.max(1000, accel * 0.5)));
  const base: Layer = {
    layer_height: layer, wall_line_count: 2, top_layers: 3, bottom_layers: 2, infill_sparse_density: 10,
    speed_infill: v(maxSp), speed_wall_0: v(Math.min(220, maxSp * 0.65)), speed_wall_x: v(maxSp * 0.85),
    speed_topbottom: v(maxSp * 0.75), speed_travel: travel,
    acceleration_print: accel, acceleration_wall_0: wallAccel, acceleration_infill: accel,
    acceleration_topbottom: accel, acceleration_travel: accel,
  };
  return (['lines', 'grid', 'zigzag'] as const).flatMap((infill_pattern) => (['lines', 'zigzag'] as const).map((top_bottom_pattern) => ({ ...base, infill_pattern, top_bottom_pattern })));
}

const time = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
const grams = (r: SliceResult) => {
  const rad = (r.printer.diameter ?? 1.75) / 2;
  return r.parsed.filament.reduce((a, mm, i) => a + (mm * Math.PI * rad ** 2 * (r.materials.find((m) => m.id === r.slots[i]?.material)?.density ?? 1.24)) / 1000, 0);
};
const val = (r: SliceResult, k: string) => {
  const v = r.stack.get(0, k);
  return typeof v === 'number' ? String(+v.toFixed(2)) : v === true ? 'on' : v === false ? 'off' : String(v);
};

interface Done { rows: Array<[string, string, string]>; kept: Array<[string, string]>; before: number; after: number; g0: number; g1: number; tried: number; prev: { user: Layer; userExt: Layer[] }; warn: string[]; better: boolean }

async function sliceWith(user: Layer, userExt: Layer[]): Promise<SliceResult> {
  useSlicerStore.getState().set({ user, userExt });
  await runSlice();
  const s = useSlicerStore.getState();
  if (s.error || !s.result || s.stale) throw new Error(s.error ?? 'The slice was cancelled.');
  return s.result;
}

export function FastSlice() {
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [bent, setBent] = useState<SceneObject[]>([]);
  const [done, setDone] = useState<Done | null>(null);
  const count = useSceneStore((s) => s.objects.filter((o) => o.visible && o.role !== 'negative').length);
  const slicing = useSlicerStore((s) => !!s.slicing);

  const go = async (ignoreTilt = false) => {
    setErr('');
    setDone(null);
    const bad = ignoreTilt ? [] : tilted(useSceneStore.getState().objects);
    setBent(bad);
    if (bad.length) return;
    const s0 = useSlicerStore.getState();
    const prev = { user: { ...s0.user }, userExt: s0.userExt.map((l) => ({ ...l })) };
    try {
      setBusy('Slicing your settings…');
      const before = await sliceWith(prev.user, prev.userExt);
      let best: { r: SliceResult; user: Layer; ext: Layer[] } | null = null;
      const list = candidates(Number(before.stack.get(0, 'machine_nozzle_size')), before.printer);
      for (const [i, c] of list.entries()) {
        setBusy(`Trying ${i + 1} of ${list.length}…`);
        const user = { ...prev.user, ...c };
        // a value set per filament would hide the candidate's
        const ext = prev.userExt.map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => !(k in c))) as Layer);
        const r = await sliceWith(user, ext);
        if (!best || r.printTime < best.r.printTime) best = { r, user, ext };
      }
      const b = best!;
      const better = b.r.printTime < before.printTime;
      // slice the winner again, so that the plate shows and sends exactly this one
      setBusy('Finishing…');
      const final = better ? await sliceWith(b.user, b.ext) : await sliceWith(prev.user, prev.userExt);
      const rows = Object.entries(LABEL).map(([k, [l, u]]) => [l, `${val(before, k)} ${u}`.trim(), `${val(final, k)} ${u}`.trim()] as [string, string, string]).filter(([, x, y]) => x !== y);
      const warn: string[] = [];
      if (better) {
        warn.push('Weaker and rougher than before: fewer solid layers, less infill and thicker layers. Do not use it for load-bearing parts.');
        if (Number(final.stack.get(0, 'bottom_layers')) * Number(final.stack.get(0, 'layer_height')) < 0.8) warn.push('The bottom is thin. Add a bottom layer if it must be stiff or watertight.');
      }
      setDone({ rows, kept: KEPT.map(([k, l, u]) => [l, `${val(final, k)} ${u}`.trim()]), before: before.printTime, after: final.printTime, g0: grams(before), g1: grams(final), tried: list.length, prev, warn, better });
    } catch (e) {
      useSlicerStore.getState().set(prev);
      setErr(`${e instanceof Error ? e.message : String(e)} Your settings were restored.`);
    }
    setBusy('');
  };
  const undo = async () => {
    if (!done) return;
    const { prev } = done;
    setBusy('Restoring…');
    setDone(null);
    try { await sliceWith(prev.user, prev.userExt); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy('');
  };
  const flatten = async () => {
    for (const o of bent) {
      useSceneStore.setState({ selectedIds: [o.id] } as never);
      autoOrientSelected();
    }
    setBent([]);
    await go();
  };
  const close = () => { setDone(null); setBent([]); setErr(''); };
  const open = !!busy || !!done || !!bent.length || !!err;
  return (
    <>
      <button data-testid="w50-fast" title="Finds the quickest safe settings and shows what changed" className={btn} disabled={!count || slicing || !!busy} onClick={() => void go()}>{busy || '⚡ Fastest'}</button>
      <Dialog.Root open={open} onOpenChange={(o) => { if (!o && !busy) close(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
          <Dialog.Content data-testid="w50-fast-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-24px)] w-[min(560px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-2 overflow-y-auto rounded-xl border border-line-strong bg-surface p-4 text-[13px] shadow-2xl outline-none">
            <Dialog.Title className="m-0 text-base font-extrabold">Fastest slice</Dialog.Title>
            {busy && <div role="status">{busy}</div>}
            {!busy && err && <div role="alert" className="font-semibold text-[#e5484d]">{err}</div>}
            {!busy && !!bent.length && (
              <>
                <div><b>{bent.map((o) => o.name).join(', ')}</b> does not seem to lie flat on the bed. A tilted part takes longer and sticks badly.</div>
                <div className="flex gap-2">
                  <button data-testid="w50-fast-flat" className={primary} onClick={() => void flatten()}>Lay flat and continue</button>
                  <button data-testid="w50-fast-ignore" className={btn} onClick={() => void go(true)}>Continue as it is</button>
                </div>
              </>
            )}
            {!busy && done && (
              <>
                <div className="text-[18px] font-extrabold" data-testid="w50-fast-time">
                  {done.better ? `${time(done.before)} → ${time(done.after)} (${Math.round((1 - done.after / done.before) * 100)}% less)` : `Your settings are already the fastest of the ${done.tried} tried: ${time(done.before)}`}
                </div>
                <div>Filament {done.g0.toFixed(1)} g → {done.g1.toFixed(1)} g · {done.tried} combinations tried · times are estimates</div>
                {!!done.rows.length && (
                  <table className="w-full border-collapse" data-testid="w50-fast-rows">
                    <thead><tr className="text-left text-muted"><th>Changed</th><th>Before</th><th>Now</th></tr></thead>
                    <tbody>{done.rows.map(([l, a, b]) => <tr key={l} className="border-t border-line"><td>{l}</td><td className="text-muted">{a}</td><td className="font-bold">{b}</td></tr>)}</tbody>
                  </table>
                )}
                <details><summary className="cursor-pointer font-semibold">Not changed</summary>{done.kept.map(([l, v]) => <div key={l} className="flex justify-between"><span className="text-muted">{l}</span><b>{v}</b></div>)}</details>
                {done.warn.map((w) => <div key={w} className="text-[#d9822b]">{w}</div>)}
                <div className="flex flex-wrap gap-2">
                  <button data-testid="w50-fast-keep" className={primary} onClick={close}>Keep</button>
                  {!IS_WEB && done.better && <button data-testid="w50-fast-print" className={btn} onClick={() => { close(); window.dispatchEvent(new Event('w50:open')); }}>Keep and print…</button>}
                  {done.better && <button data-testid="w50-fast-undo" className={btn} onClick={() => void undo()}>Restore my settings</button>}
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
