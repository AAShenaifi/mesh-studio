import { FastSlice } from '../w50/FastSlice';
import { IS_WEB } from '../platform';
import { useEffect, useRef } from 'react';
import * as plateCmd from './plateCommands';
import { Ico } from '../ui/Ico';
import { useSceneStore } from '../store/useSceneStore';
import { useAppStore } from '../store/useAppStore';
import { Button, SwitchInput } from '../ui/primitives';
import { arrangeSinglePlate, objectsOnPlate } from './plates';
import { fillBed } from '../features/meshTools/nest';
import { useArrangeStore } from '../features/meshTools/footprint';
import { worldBox } from '../scene/geometry';
import { FEATURES } from './gcode/parse';
import { cancelSlice, openGcodeFile, runSlice, runSliceAllPlates } from './slice';
import { useSlicerStore, type ColorScheme } from './store';
import { SidePanel } from './ui/SidePanel';
import { SliceCanvas } from './ui/SliceCanvas';
import { SliceDialogs } from './ui/SliceDialogs';
import { PlatesBar, SliceToolbar, SliceToolPopover } from './ui/SliceToolbar';
import { cloneObject } from './ui/PlateContextMenu';
import { schemeRange } from './ui/GcodeMesh';
import { GcodeEditor } from './ui/GcodeEditor';
import { useSliceDialogs } from './ui/dialogs';
import { summarize } from './slice';
import { jobUsage, useSpools } from './spools';
import type { ThermalLayer } from './gcode/thermal';
import GViewPanel from './gview/GViewPanel';
import { SETTINGS } from './settings/defs';
import { useState } from 'react';

const fmtTime = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${Math.max(1, m)} min`;
};

function TopBar() {
  const s = useSlicerStore();
  const r = s.result;
  const count = useSceneStore((x) => x.objects.filter((o) => o.visible && o.role !== 'negative').length);
  const bambu = s.printer().firmware === 'bambu';
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2" data-testid="slice-topbar">
      <div role="tablist" className="flex gap-0.5 rounded-[9px] border border-line bg-page p-[3px]">
        {(['prepare', 'preview', 'gview'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={s.view === v} disabled={v === 'preview' && !r} onClick={() => s.set({ view: v })} className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[12.5px] font-bold disabled:opacity-40 ${s.view === v ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`} data-testid={`slice-tab-${v}`}>
            <Ico name={v === 'prepare' ? 'parts' : v === 'preview' ? 'layers' : 'gcode'} size={15} />
            {v === 'prepare' ? 'Prepare' : v === 'preview' ? 'Preview' : 'G-code Viewer'}
          </button>
        ))}
      </div>
      {s.view === 'prepare' && (
        <Button icon="cube" className="!min-h-8" onClick={() => useAppStore.getState().setWorkspace('model')}>Edit models ▸ Model tab</Button>
      )}
      <div className="flex-1" />
      {s.slicing ? (
        <div className="flex items-center gap-2" data-testid="slice-progress">
          <span className="text-[12.5px] text-muted">{s.slicing.stage}…</span>
          <div className="h-2 w-40 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full bg-accent-hi transition-[width]" style={{ width: `${Math.round(s.slicing.progress * 100)}%` }} />
          </div>
          <Button variant="ghost" className="!min-h-8" onClick={cancelSlice}>Cancel</Button>
        </div>
      ) : (
        <>
          <Button variant="primary" className="!min-h-8" data-testid="slice-button" onClick={() => void runSlice()} disabled={!count}>
            {s.plates.length > 1
              ? `Slice plate ${String(s.activePlate + 1).padStart(2, '0')}`
              : r && !s.stale
                ? 'Slice again'
                : 'Slice plate'}
          </Button>
          {s.plates.length > 1 && (
            <Button className="!min-h-8" data-testid="slice-all-button" onClick={() => void runSliceAllPlates()} disabled={!count} title="Slice every non-empty build plate">
              Slice all ({s.plates.length})
            </Button>
          )}
        </>
      )}
      <Button
        variant="ghost"
        className="!min-h-8"
        icon="gcode"
        title="Preview a .gcode file from any slicer"
        onClick={() => {
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = '.gcode,.gco,.g';
          input.onchange = () => input.files?.[0] && void openGcodeFile(input.files[0]);
          input.click();
        }}
      >
        Open G-code
      </Button>
      <FastSlice />
      {!IS_WEB && s.printer().id === 'bcn3d-w50' && <Button variant="primary" icon="print" className="!min-h-8" data-testid="w50-print-top" disabled={!count || !!s.slicing} onClick={() => window.dispatchEvent(new Event('w50:open'))}>Print</Button>}
      {r && (
        <>
          <Button className="!min-h-8" data-testid="export-gcode" onClick={() => useSliceDialogs.getState().open('export', 'gcode')}>Export G-code…</Button>
          {bambu && <Button icon="export" className="!min-h-8" onClick={() => useSliceDialogs.getState().open('export', '3mf')} title="Bambu-style sliced 3MF (experimental)">Export .gcode.3mf…</Button>}
          {!IS_WEB && r.printer.id === 'bambu-p2s' && <Button variant="primary" icon="print" className="!min-h-8" data-testid="p2s-print" onClick={() => useSliceDialogs.getState().open('p2s-send')}>Print plate</Button>}
          {!IS_WEB && r.printer.id !== 'bcn3d-w50' && r.printer.id !== 'bambu-p2s' && <Button icon="print" className="!min-h-8" data-testid="send-printer" onClick={() => useSliceDialogs.getState().open('send')}>Send to printer…</Button>}
        </>
      )}
    </div>
  );
}

function LayerSliders() {
  const s = useSlicerStore();
  const r = s.result;
  const [layerMenu, setLayerMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!layerMenu) return;
    const close = () => setLayerMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLayerMenu(null); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [layerMenu]);

  if (!r || s.view !== 'preview') return null;
  const layers = r.parsed.layerZ.length;
  const [lo, hi] = s.layerRange;
  const z = r.parsed.layerZ[hi] ?? 0;
  const maxZ = r.parsed.bounds[5];

  const addAction = (type: 'pause' | 'color' | 'custom') => {
    setLayerMenu(null);
    const gcode = type === 'custom' ? window.prompt(`G-code to run at the start of layer ${hi + 1}:`, 'M117 Hello') ?? undefined : undefined;
    if (type === 'custom' && !gcode) return;
    s.set({ layerActions: [...s.layerActions.filter((a) => !(a.layer === hi && a.type === type)), { layer: hi, type, gcode }].sort((a, b) => a.layer - b.layer) });
  };

  const openSliderMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.max(12, Math.min(e.clientX - 220, window.innerWidth - 245));
    const y = Math.max(12, Math.min(e.clientY - 24, window.innerHeight - 230));
    setLayerMenu({ x, y });
  };

  const hasHere = s.layerActions.some((a) => a.layer === hi);

  return (
    <>
      <div
        className="absolute bottom-16 right-3 top-3 z-10 flex flex-col items-center gap-1 rounded-ui border border-line bg-surface/90 px-1.5 py-2 backdrop-blur"
        data-testid="layer-slider"
        onContextMenu={openSliderMenu}
        title="Drag to inspect layers · Right-click to add Pause / Change Filament"
      >
        <span className="font-mono text-[11px] font-bold text-ink" data-testid="slider-layer" title="Layer / total layers">{hi + 1}<span className="font-normal text-faint">/{layers}</span></span>
        <span className="font-mono text-[10px] text-faint" data-testid="slider-z" title="Height of this layer / total height (mm)">{z.toFixed(2)}<br />/{maxZ.toFixed(2)}</span>
        <button
          type="button"
          onClick={openSliderMenu}
          onContextMenu={openSliderMenu}
          title={`Add Pause / Change Filament at layer ${hi + 1} (or right-click slider)`}
          className="flex h-6 w-6 items-center justify-center rounded-md border border-accent/45 bg-accent/20 text-[13px] font-extrabold text-accent-hi hover:bg-accent hover:text-white"
          data-testid="layer-slider-add"
        >
          +
        </button>
        <div className="relative flex min-h-0 flex-1 items-center justify-center">
          <input
            type="range"
            aria-label="Top layer"
            min={0}
            max={Math.max(0, layers - 1)}
            value={hi}
            onChange={(e) => s.set({ layerRange: [Math.min(lo, +e.target.value), +e.target.value], move: 1 })}
            onContextMenu={openSliderMenu}
            className="h-full min-h-0 accent-accent-hi"
            style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
          />
          {layers > 1 && s.layerActions.map((a, i) => {
            const pct = Math.max(0, Math.min(100, (1 - a.layer / (layers - 1)) * 100));
            const color = a.type === 'pause' ? '#f59e0b' : a.type === 'color' ? '#c084fc' : '#38bdf8';
            return (
              <button
                key={i}
                type="button"
                title={`Layer ${a.layer + 1}: ${a.type === 'pause' ? 'Pause' : a.type === 'color' ? 'Filament change' : 'Custom G-code'} (click to jump)`}
                onClick={(e) => { e.stopPropagation(); s.set({ layerRange: [Math.min(lo, a.layer), a.layer], move: 1 }); }}
                className="absolute -left-1.5 h-2.5 w-2.5 -translate-y-1/2 rounded-full border border-black/60 shadow"
                style={{ top: `${pct}%`, backgroundColor: color }}
              />
            );
          })}
        </div>
        <input
          type="range"
          aria-label="Bottom layer"
          min={0}
          max={Math.max(0, layers - 1)}
          value={lo}
          onChange={(e) => s.set({ layerRange: [+e.target.value, Math.max(hi, +e.target.value)] })}
          className="h-16 accent-[#56cfe1]"
          style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
        />
        <span className="font-mono text-[10px] text-faint">{lo + 1}</span>
      </div>

      {layerMenu && (
        <div
          className="fixed z-50 w-[232px] rounded-xl border border-line-strong bg-surface/95 p-1.5 shadow-2xl backdrop-blur"
          style={{ left: layerMenu.x, top: layerMenu.y }}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          data-testid="layer-context-menu"
        >
          <div className="mb-1 flex items-center justify-between border-b border-line px-2 py-1">
            <span className="text-[11.5px] font-bold text-ink">Layer {hi + 1}</span>
            <span className="font-mono text-[11px] text-muted">Z = {z.toFixed(2)} mm</span>
          </div>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] font-semibold text-ink hover:bg-accent/20"
            onClick={() => addAction('pause')}
          >
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#f59e0b]" />
            <span className="flex-1">Add Pause</span>
            <span className="text-[10.5px] text-muted">NFC / Magnet</span>
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] font-semibold text-ink hover:bg-accent/20"
            onClick={() => addAction('color')}
          >
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#c084fc]" />
            <span className="flex-1">Change Filament</span>
            <span className="text-[10.5px] text-muted">M600</span>
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] font-semibold text-ink hover:bg-accent/20"
            onClick={() => addAction('custom')}
          >
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#38bdf8]" />
            <span className="flex-1">Add Custom G-code…</span>
          </button>
          {hasHere && (
            <>
              <div className="my-1 border-t border-line" />
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] font-semibold text-err hover:bg-err/15"
                onClick={() => {
                  s.set({ layerActions: s.layerActions.filter((a) => a.layer !== hi) });
                  setLayerMenu(null);
                }}
              >
                <span>Remove action at layer {hi + 1}</span>
              </button>
            </>
          )}
        </div>
      )}

      <div className="absolute bottom-3 left-3 right-16 z-10 flex items-center gap-2 rounded-ui border border-line bg-surface/90 px-3 py-1.5 backdrop-blur">
        <span className="text-[11.5px] font-bold text-muted">Moves in layer {hi + 1}</span>
        <input type="range" aria-label="Moves" min={0} max={1000} value={Math.round(s.move * 1000)} onChange={(e) => s.set({ move: +e.target.value / 1000 })} className="flex-1 accent-accent-hi" />
        <button type="button" className="text-[12px] font-bold text-accent-soft" onClick={() => s.set({ layerRange: [0, layers - 1], move: 1 })}>All layers</button>
        <select
          aria-label="Add at this layer"
          value=""
          onChange={(e) => {
            const type = e.target.value as 'pause' | 'color' | 'custom';
            if (!type) return;
            addAction(type);
          }}
          className="rounded-md border border-line bg-surface-2 px-1 py-0.5 text-[12px]"
          data-testid="layer-action"
        >
          <option value="">+ At layer {hi + 1}…</option>
          <option value="pause">Pause</option>
          <option value="color">Filament / colour change</option>
          <option value="custom">Custom G-code</option>
        </select>
        <button type="button" className="text-[12px] font-bold text-accent-soft" title="G-code that continues a failed print from this layer" onClick={() => useSliceDialogs.getState().open('resume')} data-testid="resume-open">Resume from layer…</button>
        <button type="button" className={`text-[12px] font-bold ${s.showCode ? 'text-ink' : 'text-accent-soft'}`} onClick={() => s.set({ showCode: !s.showCode })} data-testid="gcode-toggle">G-code</button>
      </div>
      {s.layerActions.length > 0 && (
        <div className="absolute bottom-14 left-3 z-10 flex max-w-[60%] flex-wrap gap-1" data-testid="layer-actions">
          {s.layerActions.map((a, i) => (
            <span key={i} className="flex items-center gap-1 rounded-full border border-warn bg-surface/90 px-2 py-0.5 text-[11.5px] text-warn-ink">
              <button type="button" onClick={() => s.set({ layerRange: [s.layerRange[0], a.layer], move: 1 })}>L{a.layer + 1}: {a.type === 'pause' ? 'pause' : a.type === 'color' ? 'filament change' : 'custom'}</button>
              <button type="button" aria-label="Remove" onClick={() => s.set({ layerActions: s.layerActions.filter((_, j) => j !== i) })}><Ico name="close" size={14} /></button>
            </span>
          ))}
        </div>
      )}
      {s.showCode && <GcodeEditor layer={hi} />}
    </>
  );
}

const FAV_KEY = 'mesh-studio:setting-favorites';
const loadFavs = (): Set<string> => {
  try { return new Set(JSON.parse(localStorage.getItem(FAV_KEY) ?? '[]')); } catch { return new Set(); }
};
const saveFavs = (f: Set<string>) => { try { localStorage.setItem(FAV_KEY, JSON.stringify([...f])); } catch { /* storage blocked */ } };

/** Role presets: a few common per-object bundles (item 12: role presets). */
const ROLE_PRESETS: Array<{ id: string; label: string; settings: Record<string, number | string | boolean> }> = [
  { id: 'strong', label: 'Strong (internal part)', settings: { wall_line_count: 4, infill_sparse_density: 40, infill_pattern: 'grid' } },
  { id: 'visible', label: 'Visible surface', settings: { top_layers: 6, bottom_layers: 6, wall_line_count: 3 } },
  { id: 'draft', label: 'Fast draft', settings: { wall_line_count: 2, infill_sparse_density: 10, top_layers: 2, bottom_layers: 2 } },
];

/** Search + favourites + copy-between-objects panel for any per-mesh setting (item 12). */
function MoreSettings({ o, settings, setting, applyPreset, resetAll }: { o: ReturnType<typeof useSceneStore.getState>['objects'][number]; settings: Record<string, number | string | boolean>; setting: (k: string, v: number | boolean | string | undefined) => void; applyPreset: (p: Record<string, number | string | boolean>) => void; resetAll: () => void }) {
  const [q, setQ] = useState('');
  const [favs, setFavs] = useState(loadFavs);
  const toggleFav = (k: string) => { const f = new Set(favs); if (f.has(k)) f.delete(k); else f.add(k); setFavs(f); saveFavs(f); };
  const all = [...SETTINGS.values()].filter((d) => d.settable_per_mesh && d.type !== 'category');
  const results = q.trim()
    ? all.filter((d) => d.key.includes(q.toLowerCase()) || d.label.toLowerCase().includes(q.toLowerCase()) || d.description.toLowerCase().includes(q.toLowerCase())).slice(0, 30)
    : all.filter((d) => favs.has(d.key));
  const overridden = Object.keys(settings);
  const selectedIds = useSceneStore((s) => s.selectedIds);
  const others = selectedIds.filter((id) => id !== o.id);
  return (
    <div className="mt-1.5 flex flex-col gap-1 border-t border-line pt-1.5">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-muted">Role presets</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {ROLE_PRESETS.map((p) => (
          <button key={p.id} type="button" data-testid={`role-preset-${p.id}`} className="rounded-full border border-line px-1.5 py-0.5 text-[11px] hover:bg-surface-2" onClick={() => applyPreset(p.settings)}>{p.label}</button>
        ))}
      </div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search settings…" aria-label="Search per-object settings" data-testid="object-settings-search" className="rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[12px]" />
      {results.length > 0 && (
        <ul className="m-0 flex max-h-32 flex-col gap-0.5 overflow-auto p-0" data-testid="object-settings-results">
          {results.map((d) => (
            <li key={d.key} className="flex items-center justify-between gap-1 text-[11.5px]" title={d.description}>
              <button type="button" aria-label={`Star ${d.label}`} onClick={() => toggleFav(d.key)} className={favs.has(d.key) ? 'text-warn' : 'text-faint hover:text-ink'}>★</button>
              <span className="min-w-0 flex-1 truncate">{d.label}</span>
              <input
                type={d.type === 'bool' ? 'checkbox' : d.type === 'str' || d.type === 'enum' ? 'text' : 'number'}
                checked={d.type === 'bool' ? !!settings[d.key] : undefined}
                value={d.type === 'bool' ? undefined : (settings[d.key] as string | number | undefined) ?? ''}
                onChange={(e) => setting(d.key, d.type === 'bool' ? e.target.checked : e.target.value === '' ? undefined : d.type === 'int' || d.type === 'float' ? +e.target.value : e.target.value)}
                className={d.type === 'bool' ? '' : 'w-16 rounded border border-line bg-surface-2 px-1 text-right font-mono text-[11px]'}
              />
            </li>
          ))}
        </ul>
      )}
      {overridden.length > 0 && (
        <div className="flex flex-col gap-0.5" data-testid="object-overrides">
          <span className="text-[11px] text-faint">{overridden.length} override{overridden.length === 1 ? '' : 's'}</span>
          {overridden.map((k) => (
            <div key={k} className="flex items-center justify-between text-[11.5px]">
              <span className="truncate">{SETTINGS.get(k)?.label ?? k}</span>
              <button type="button" className="text-faint hover:text-err" onClick={() => setting(k, undefined)} aria-label={`Reset ${k}`}>Reset</button>
            </div>
          ))}
          <button type="button" className="self-start text-[11px] text-muted hover:text-err" onClick={resetAll}>Reset all</button>
        </div>
      )}
      {others.length > 0 && (
        <button
          type="button"
          data-testid="copy-settings-to-others"
          className="self-start text-[11.5px] font-bold text-accent-soft hover:underline"
          onClick={() => { for (const id of others) useSceneStore.getState().updateObject('Copy slicer settings', id, { slice: { ...(useSceneStore.getState().objects.find((x) => x.id === id)?.slice ?? {}), settings: { ...settings } } }); }}
        >
          Copy these settings to {others.length} other selected object{others.length === 1 ? '' : 's'}
        </button>
      )}
    </div>
  );
}

/** Role and own settings for the object picked on the plate (like per-object settings in Orca / Prusa / Cura). */
function ObjectCard() {
  const selected = useSlicerStore((s) => s.selected);
  const view = useSlicerStore((s) => s.view);
  const tool = useSlicerStore((s) => s.tool);
  const o = useSceneStore((s) => s.objects.find((x) => x.id === selected));
  if (!o || view !== 'prepare') return null;
  const b = worldBox(o);
  const sz = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
  const st = o.slice ?? {};
  const set = (patch: Partial<NonNullable<typeof o.slice>>) => useSceneStore.getState().updateObject('Slicer settings', o.id, { slice: { ...st, ...patch } });
  const setting = (k: string, v: number | boolean | string | undefined) => {
    const settings = { ...(o.slice?.settings ?? {}) };
    if (v === undefined || v === '') delete settings[k];
    else settings[k] = v;
    set({ settings });
  };
  const applyPreset = (p: Record<string, number | string | boolean>) => set({ settings: { ...(o.slice?.settings ?? {}), ...p } });
  const resetAllSettings = () => set({ settings: {} });
  const num = (k: string, label: string, unit: string, step = 1) => (
    <label className="flex items-center justify-between gap-2 py-0.5">
      <span>{label}</span>
      <span className="flex items-center gap-1">
        <input type="number" step={step} placeholder="profile" value={st.settings?.[k] as number | undefined ?? ''} onChange={(e) => setting(k, e.target.value === '' ? undefined : +e.target.value)} className="w-20 rounded border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-[12px]" />
        <span className="w-6 text-[11px] text-faint">{unit}</span>
      </span>
    </label>
  );
  const setTool = (t: 'move' | 'rotate' | 'scale') => useSlicerStore.getState().set({ tool: tool === t ? 'select' : t });
  return (
    <aside className="absolute right-3 top-3 z-10 w-[270px] rounded-[12px] border border-line bg-surface/95 p-3 text-[12.5px] shadow-xl backdrop-blur" data-testid="object-card">
      <div className="mb-1 flex items-center justify-between">
        <b className="truncate">{o.name}</b>
        <button type="button" onClick={() => useSlicerStore.getState().set({ selected: null, tool: 'select' })} aria-label="Close"><Ico name="close" size={14} /></button>
      </div>
      <div className="mb-2 flex items-center justify-between font-mono text-[11px] text-faint">
        <span>{sz[0]!.toFixed(1)} × {sz[1]!.toFixed(1)} × {sz[2]!.toFixed(1)} mm</span>
        <span>Z {b.min.z.toFixed(1)}</span>
      </div>
      <div className="mb-2 grid grid-cols-5 gap-1">
        <button type="button" onClick={() => setTool('move')} className={`rounded border px-1 py-1 text-[11px] font-semibold ${tool === 'move' ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-ink hover:bg-surface-3'}`} title="Move (M)">Move</button>
        <button type="button" onClick={() => setTool('rotate')} className={`rounded border px-1 py-1 text-[11px] font-semibold ${tool === 'rotate' ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-ink hover:bg-surface-3'}`} title="Rotate (R)">Rot</button>
        <button type="button" onClick={() => setTool('scale')} className={`rounded border px-1 py-1 text-[11px] font-semibold ${tool === 'scale' ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-ink hover:bg-surface-3'}`} title="Scale (S)">Scale</button>
        <button type="button" onClick={() => cloneObject(o)} className="rounded border border-line bg-surface-2 px-1 py-1 text-[11px] font-semibold text-ink hover:bg-surface-3" title="Clone (Ctrl+D)">Clone</button>
        <button type="button" onClick={() => { useSceneStore.getState().replaceObjects(`Delete ${o.name}`, [o.id], []); useSlicerStore.getState().set({ selected: null, tool: 'select' }); }} className="rounded border border-line bg-surface-2 px-1 py-1 text-[11px] font-semibold text-err hover:bg-err/15" title="Delete (Del)">Del</button>
      </div>
      <label className="flex items-center justify-between gap-2 py-0.5">
        <span>Role</span>
        <select value={st.role ?? 'normal'} onChange={(e) => set({ role: e.target.value as 'normal' })} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" data-testid="object-role">
          <option value="normal">Printed part</option>
          <option value="modifier">Modifier (its settings apply inside it)</option>
          <option value="blocker">Support blocker</option>
          <option value="enforcer">Support enforcer</option>
          <option value="notravel">No-travel zone (travel moves avoid it)</option>
        </select>
      </label>
      {(st.role ?? 'normal') !== 'blocker' && st.role !== 'enforcer' && st.role !== 'notravel' && (
        <>
          {num('infill_sparse_density', 'Infill', '%')}
          {num('wall_line_count', 'Walls', '')}
          {num('top_layers', 'Top layers', '')}
          {num('bottom_layers', 'Bottom layers', '')}
          <label className="flex items-center justify-between gap-2 py-0.5">
            <span>Infill pattern</span>
            <select value={(st.settings?.infill_pattern as string) ?? ''} onChange={(e) => setting('infill_pattern', e.target.value || undefined)} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
              <option value="">profile</option>
              {['grid', 'lines', 'triangles', 'trihexagon', 'cubic', 'cubicsubdiv', 'tetrahedral', 'quarter_cubic', 'concentric', 'zigzag', 'cross', 'cross_3d', 'gyroid'].map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 py-0.5">
            <span>Supports</span>
            <select value={st.settings?.support_enable === undefined ? '' : String(st.settings.support_enable)} onChange={(e) => setting('support_enable', e.target.value === '' ? undefined : e.target.value === 'true')} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
              <option value="">profile</option>
              <option value="true">on</option>
              <option value="false">off</option>
            </select>
          </label>
        </>
      )}
      {(st.role ?? 'normal') !== 'blocker' && st.role !== 'enforcer' && st.role !== 'notravel' && <MoreSettings o={o} settings={st.settings ?? {}} setting={setting} applyPreset={applyPreset} resetAll={resetAllSettings} />}
      {(st.role ?? 'normal') === 'normal' && (
        <button
          type="button"
          className="mt-1 text-[12px] font-bold text-accent-soft hover:underline"
          data-testid="card-fill-bed"
          onClick={() => {
            const p = useSlicerStore.getState().printer();
            const a = useArrangeStore.getState();
            fillBed(o.id, { w: p.bed[0], d: p.bed[1], round: p.shape === 'elliptic' }, a.objSpacing[o.id] ?? a.spacing);
          }}
        >
          Fill the bed with copies
        </button>
      )}
      <p className="m-0 mt-1 text-[11px] text-faint">Empty = the process profile. Drag parts on the plate to move them.</p>
    </aside>
  );
}

function PreviewPanel() {
  const s = useSlicerStore();
  const spoolState = useSpools();
  const r = s.result;
  if (!r || s.view !== 'preview') return null;
  const p = r.parsed;
  const totalFeat = p.featureTime.reduce((a, b) => a + b, 0) || 1;
  const filament = jobUsage(r, spoolState).map((u) => {
    const slot = r.slots[u.slot];
    const mat = r.materials.find((m) => m.id === slot?.material);
    return { i: u.slot, mm: u.mm, grams: u.grams, cost: u.cost, color: u.spool?.color ?? slot?.color ?? '#ccc', name: u.spool ? `${u.spool.name}` : mat?.name ?? '?', spool: u.spool };
  }).filter((f) => f.mm > 0.5);
  const totalG = filament.reduce((a, f) => a + f.grams, 0);
  const totalCost = filament.reduce((a, f) => a + f.cost, 0);
  const range = s.scheme === 'speed' || s.scheme === 'width' || s.scheme === 'layer' ? schemeRange(p, s.scheme) : null;
  return (
    <aside className="absolute left-3 top-3 z-10 flex max-h-[calc(100%-80px)] w-[270px] flex-col gap-2 overflow-y-auto rounded-[12px] border border-line bg-surface/95 p-3 text-[12.5px] shadow-xl backdrop-blur" data-testid="preview-panel">
      <div className="grid grid-cols-2 gap-1.5">
        <div className="rounded-[8px] border border-line bg-surface-2 px-2 py-1"><div className="text-[10.5px] font-bold uppercase text-faint">Print time</div><div className="font-mono font-bold" data-testid="print-time">{fmtTime(r.printTime)}</div></div>
        <div className="rounded-[8px] border border-line bg-surface-2 px-2 py-1"><div className="text-[10.5px] font-bold uppercase text-faint">Filament</div><div className="font-mono font-bold" data-testid="print-weight">{totalG.toFixed(1)} g</div></div>
        <div className="rounded-[8px] border border-line bg-surface-2 px-2 py-1"><div className="text-[10.5px] font-bold uppercase text-faint">Layers</div><div className="font-mono font-bold" data-testid="layer-count">{p.layerZ.length}</div></div>
        <div className="rounded-[8px] border border-line bg-surface-2 px-2 py-1"><div className="text-[10.5px] font-bold uppercase text-faint" title="From the spools' price per kg (or the filament profile's price)">Cost</div><div className="font-mono font-bold" data-testid="print-cost">{totalCost.toFixed(2)}</div></div>
      </div>
      {s.stale && <div className="rounded-[8px] border border-warn bg-warn/12 px-2 py-1 text-[12px] font-semibold text-warn-ink" data-testid="stale-badge">Outdated preview — the model or settings changed. Slice again to update.</div>}
      {s.previous && <Compare />}
      {filament.length > 1 && <p className="m-0 text-muted">{p.toolChanges} filament changes</p>}
      <div className="flex flex-col gap-0.5">
        {filament.map((f) => (
          <div key={f.i} className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-sm border border-line-strong" style={{ background: f.color }} />{f.i + 1}. {f.name}</span>
            <span className="font-mono text-[11.5px]">{(f.mm / 1000).toFixed(2)} m · {f.grams.toFixed(1)} g</span>
          </div>
        ))}
        {filament.filter((f) => f.spool).map((f) => (
          <p key={`sp${f.i}`} className={`m-0 text-[11px] ${f.spool!.remaining < f.grams ? 'text-warn' : 'text-faint'}`} data-testid="spool-left">
            {f.spool!.name}: {f.spool!.remaining.toFixed(0)} g left{f.spool!.remaining < f.grams ? ` — not enough for ${f.grams.toFixed(0)} g` : ` → ${(f.spool!.remaining - f.grams).toFixed(0)} g after this print`}
          </p>
        ))}
      </div>
      {r.thermal && <ThermalGraph rows={r.thermal} />}
      {r.sequence && r.sequence.ok && (
        <p className="m-0 text-[11.5px] text-muted" data-testid="preview-sequence">One at a time: {r.sequence.order.length} objects, printed in the planned order.</p>
      )}
      <label className="flex items-center justify-between gap-2">
        <span className="font-bold text-muted">Colour by</span>
        <select value={s.scheme} onChange={(e) => s.set({ scheme: e.target.value as ColorScheme })} className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px]" data-testid="scheme">
          <option value="feature">Line type</option>
          <option value="filament">Filament</option>
          <option value="speed">Speed</option>
          <option value="width">Line width</option>
          <option value="layer">Layer height</option>
        </select>
      </label>
      {s.scheme === 'feature' && (
        <div className="flex flex-col gap-0.5">
          {FEATURES.map((f, i) => {
            const t = p.featureTime[i] ?? 0;
            if (!t) return null;
            const hidden = s.hiddenFeatures.includes(i);
            return (
              <button key={f.id} type="button" onClick={() => s.set({ hiddenFeatures: hidden ? s.hiddenFeatures.filter((x) => x !== i) : [...s.hiddenFeatures, i] })} className={`flex items-center justify-between gap-2 rounded px-1 text-left hover:bg-surface-3 ${hidden ? 'opacity-40' : ''}`}>
                <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-sm" style={{ background: f.color }} />{f.label}</span>
                <span className="font-mono text-[11px] text-muted">{Math.round((t / totalFeat) * 100)}%</span>
              </button>
            );
          })}
        </div>
      )}
      {range && (
        <div>
          <div className="h-2 rounded-full" style={{ background: 'linear-gradient(90deg,#30123b,#2688e6,#21d19f,#f2dc33,#eb4526)' }} />
          <div className="flex justify-between font-mono text-[11px] text-muted"><span>{range[0].toFixed(2)}</span><span>{range[1].toFixed(2)}{s.scheme === 'speed' ? ' mm/s' : ' mm'}</span></div>
        </div>
      )}
      <label className="flex items-center gap-2"><input type="checkbox" checked={s.showTravel} onChange={(e) => s.set({ showTravel: e.target.checked })} /> Show travel moves</label>
      {(r.notes.length > 0 || r.warnings.length > 0) && (
        <details>
          <summary className="cursor-pointer font-bold text-warn">{r.notes.length + r.warnings.length} note(s)</summary>
          {[...r.notes, ...r.warnings].map((w, i) => <p key={i} className="m-0 text-[11.5px] text-muted">{w.replace(/^\[WARNING\]\s*/, '')}</p>)}
        </details>
      )}
      <p className="m-0 text-[11px] text-faint">Sliced in {(r.sliceMs / 1000).toFixed(1)} s · {r.printer.brand} {r.printer.model}</p>
    </aside>
  );
}

/** Per-layer fan (bars) and layer time (line) from the thermal helper. */
function ThermalGraph({ rows }: { rows: ThermalLayer[] }) {
  const W = 240, H = 64;
  const n = Math.max(1, rows.length);
  const tMax = Math.max(1, ...rows.map((r) => r.slowTime));
  const bw = W / n;
  const line = rows.map((r, i) => `${(i + 0.5) * bw},${H - (r.slowTime / tMax) * (H - 4)}`).join(' ');
  return (
    <div data-testid="thermal-graph">
      <div className="flex justify-between text-[11px] font-bold uppercase text-faint"><span>Fan % per layer</span><span className="text-[#f0b64e]">layer time</span></div>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="rounded bg-surface-2" role="img" aria-label="Fan speed and layer time per layer">
        {rows.map((r, i) => <rect key={i} x={i * bw} y={H - (r.fan / 100) * H} width={Math.max(0.5, bw - (bw > 2 ? 0.5 : 0))} height={(r.fan / 100) * H} fill={r.overhang > 0.1 ? '#4cc9f0' : '#2f80ed'} opacity={0.85} />)}
        <polyline points={line} fill="none" stroke="#f0b64e" strokeWidth={1} />
      </svg>
      <div className="flex justify-between font-mono text-[10.5px] text-faint"><span>layer 1</span><span>max {tMax.toFixed(0)} s</span><span>{rows.length}</span></div>
    </div>
  );
}

/** Before / after numbers of the last two slices. */
function Compare() {
  const prev = useSlicerStore((s) => s.previous);
  const r = useSlicerStore((s) => s.result);
  if (!prev || !r) return null;
  const now = summarize(r, 'This slice');
  const pinned = useSlicerStore((s) => s.pinBaseline);
  const rows: Array<[string, number, number, (v: number) => string]> = [
    ['Time', prev.printTime, now.printTime, fmtTime],
    ['Filament', prev.grams, now.grams, (v) => `${v.toFixed(1)} g`],
    ['Cost', prev.cost, now.cost, (v) => v.toFixed(2)],
    ['Length', prev.filamentMm / 1000, now.filamentMm / 1000, (v) => `${v.toFixed(2)} m`],
    ['Layers', prev.layers, now.layers, (v) => String(Math.round(v))],
  ];
  return (
    <details className="rounded-[8px] border border-line px-2 py-1" data-testid="compare-panel" open>
      <summary className="cursor-pointer text-[11.5px] font-bold uppercase text-faint">Compare with the previous slice</summary>
      <table className="mt-1 w-full font-mono text-[11.5px]">
        <thead><tr className="text-faint"><th className="text-left font-normal" /><th className="text-right font-normal">before</th><th className="text-right font-normal">after</th><th className="text-right font-normal">Δ</th></tr></thead>
        <tbody>
          {rows.map(([k, a, b, f]) => {
            const d = a ? ((b - a) / a) * 100 : 0;
            return (
              <tr key={k} data-compare={k}>
                <td className="font-sans">{k}</td>
                <td className="text-right">{f(a)}</td>
                <td className="text-right">{f(b)}</td>
                <td className={`text-right ${Math.abs(d) < 0.5 ? 'text-faint' : d < 0 ? 'text-[#80ed99]' : 'text-warn'}`}>{Math.abs(d) < 0.05 ? '=' : `${d > 0 ? '+' : ''}${d.toFixed(1)}%`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <label className="mt-1 flex items-center justify-between gap-2 text-[11.5px] text-muted" title="Keep comparing every new slice with this one instead of the slice before it">
        Keep this as the baseline
        <SwitchInput checked={pinned} onChange={(v) => useSlicerStore.getState().set({ pinBaseline: v })} label="Keep the comparison baseline" />
      </label>
      <p className="m-0 text-[10.5px] text-faint" data-testid="compare-label">Baseline: {prev.label}, {new Date(prev.at).toLocaleTimeString()}</p>
    </details>
  );
}

function Banner() {
  const s = useSlicerStore();
  if (s.error) return (
    <div role="alert" className="absolute left-1/2 top-3 z-20 flex max-w-[620px] -translate-x-1/2 items-start gap-2 rounded-[9px] border border-err bg-err/18 px-3 py-2 text-[12.5px] font-semibold text-err-ink backdrop-blur" data-testid="slice-error">
      <span className="flex-1">{s.error}</span>
      <button type="button" aria-label="Dismiss" onClick={() => s.set({ error: null })}><Ico name="close" size={14} /></button>
    </div>
  );
  if (s.result && s.stale && s.view === 'preview') return (
    <div className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 rounded-[9px] border border-warn bg-warn/16 px-3 py-1.5 text-[12.5px] font-semibold text-warn-ink backdrop-blur" data-testid="stale-banner">
      Outdated preview: the model or settings changed — this is the previous slice.
      <button type="button" className="rounded-md border border-warn px-2 py-0.5 text-[12px] hover:bg-warn/20" onClick={() => void runSlice()}>Slice again</button>
    </div>
  );
  return null;
}

function Empty() {
  const count = useSceneStore((x) => x.objects.filter((o) => o.visible && o.role !== 'negative').length);
  if (count) return null;
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center p-5 text-center text-faint">
      <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-2.5 rounded-xl border border-line bg-surface/95 p-5 shadow-xl backdrop-blur">
        <b className="block text-sm text-ink">The plate is empty</b>
        <p className="m-0 text-[12.5px] text-muted">Open or make a model in the Model tab, or design a part in CAD, then come back to slice it.</p>
        <div className="flex gap-2">
          <Button variant="primary" icon="cube" onClick={() => useAppStore.getState().setWorkspace('model')}>Go to Model tab</Button>
          <Button icon="cadtab" onClick={() => useAppStore.getState().setWorkspace('cad')}>Design in CAD</Button>
        </div>
      </div>
    </div>
  );
}

export default function SliceWorkspace() {
  const s = useSlicerStore();
  const oneLayerFrom = useRef<number | null>(null);
  // the preview stays until the next slice, but is marked outdated when the plate changes
  useEffect(() => useSceneStore.subscribe((now, before) => {
    if (now.objects === before.objects) return;
    const st = useSlicerStore.getState();
    if (st.result && !st.slicing && !st.stale) st.set({ stale: true });
  }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') { e.preventDefault(); void runSlice(); return; }
      // Bambu Studio: Ctrl+Z undo, Ctrl+Shift+Z / Ctrl+Y redo (the plate shares the Model tab's history).
      if (s.view !== 'gview' && (e.ctrlKey || e.metaKey) && !e.altKey && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) {
        e.preventDefault();
        if (e.key.toLowerCase() === 'y' || e.shiftKey) plateCmd.redo(); else plateCmd.undo();
        return;
      }
      // Bambu Studio camera views: Ctrl+0 default, 1 top, 2 bottom, 3 front, 4 behind, 5 left, 6 right, 7 isometric.
      if (s.view !== 'gview' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && /^[0-7]$/.test(e.key)) {
        e.preventDefault();
        const kinds = ['default', 'top', 'bottom', 'front', 'rear', 'left', 'right', 'iso'] as const;
        s.set({ camRequest: { kind: kinds[Number(e.key)]!, nonce: Date.now() } });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const scene = useSceneStore.getState();
        const onPlate = objectsOnPlate(scene.objects, s.activePlate, s.plates, s.printer()).filter((o) => o.visible);
        if (onPlate.length) {
          scene.select(onPlate.map((o) => o.id));
          s.set({ selected: onPlate[0]!.id });
          useAppStore.getState().setReady(`Selected ${onPlate.length} object${onPlate.length === 1 ? '' : 's'} on Plate ${String(s.activePlate + 1).padStart(2, '0')}.`);
        }
        return;
      }
      if (s.view === 'prepare') {
        const k = e.key.toLowerCase();
        const selObj = s.selected ? useSceneStore.getState().objects.find((x) => x.id === s.selected) ?? null : null;
        if ((e.ctrlKey || e.metaKey) && (k === 'd' || k === 'k') && !e.shiftKey && selObj) { e.preventDefault(); cloneObject(selObj); return; }
        // Bambu Studio: Ctrl+C / Ctrl+X / Ctrl+V clipboard, Ctrl+Shift+D delete all.
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
          if (k === 'c' && !e.shiftKey) { if (plateCmd.copySelection()) e.preventDefault(); return; }
          if (k === 'x' && !e.shiftKey) { if (plateCmd.cutSelection()) e.preventDefault(); return; }
          if (k === 'v' && !e.shiftKey) { if (plateCmd.pasteClipboard()) e.preventDefault(); return; }
          if (k === 'd' && e.shiftKey) { e.preventDefault(); plateCmd.deleteAll(); return; }
        }
        if (!e.ctrlKey && !e.metaKey && !e.altKey) {
          // Arrows move the selection 10 mm (Shift: 1 mm), as in Bambu Studio.
          const arrow = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
          if (arrow && plateCmd.selectedIds().length) {
            e.preventDefault();
            const step = e.shiftKey ? 1 : 10;
            plateCmd.nudgeSelection(arrow[0]! * step, arrow[1]! * step);
            return;
          }
          if (e.key === 'Escape') {
            // a tool closes first; with no tool open, Esc deselects all (Bambu)
            if (s.tool !== 'select') s.set({ tool: 'select' }); else plateCmd.deselectAll();
            return;
          }
          if (k === 'z' && !e.shiftKey) { s.set({ camRequest: { kind: 'fit', nonce: Date.now() } }); return; }
          if (e.key === 'Delete' || e.key === 'Backspace') {
            const scene = useSceneStore.getState();
            const ids = scene.selectedIds.length > 1 ? scene.selectedIds : selObj ? [selObj.id] : [];
            if (ids.length) {
              e.preventDefault();
              scene.replaceObjects(ids.length > 1 ? `Delete ${ids.length} objects` : `Delete ${selObj?.name ?? 'object'}`, ids, []);
              s.set({ selected: null, tool: 'select' });
              return;
            }
          }
          if (k === 'm' && selObj) { s.set({ tool: s.tool === 'move' ? 'select' : 'move' }); return; }
          if (k === 'r' && selObj) { s.set({ tool: s.tool === 'rotate' ? 'select' : 'rotate' }); return; }
          if (k === 's' && selObj) { s.set({ tool: s.tool === 'scale' ? 'select' : 'scale' }); return; }
          if (k === 'f' && selObj) { s.set({ tool: s.tool === 'lay' ? 'select' : 'lay' }); return; }
          if (k === 'c' && selObj) {
            const b = worldBox(selObj);
            s.set({ tool: s.tool === 'cut' ? 'select' : 'cut', cutZ: Number(((b.min.z + b.max.z) / 2).toFixed(2)) });
            return;
          }
          if (k === 't') { s.set({ tool: s.tool === 'text' ? 'select' : 'text' }); return; }
          if (k === 'u') { s.set({ tool: s.tool === 'measure' ? 'select' : 'measure', measurePts: [] }); return; }
          if (k === 'a') {
            const ensurePlate = (idx: number) => {
              while (useSlicerStore.getState().plates.length <= idx) useSlicerStore.getState().addPlate();
            };
            arrangeSinglePlate(s.activePlate, s.plates, s.printer(), 6, ensurePlate);
            s.set({ stale: true });
            return;
          }
        }
      }
      if (!s.result || s.view !== 'preview') return;
      const layers = s.result.parsed.layerZ.length;
      const [lo, hi] = s.layerRange;
      // Bambu: Shift moves the sliders 5x faster; L toggles one-layer mode of the vertical slider.
      const n = e.shiftKey ? 5 : 1;
      if (e.key.toLowerCase() === 'l' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (lo === hi && oneLayerFrom.current !== null) { s.set({ layerRange: [Math.min(oneLayerFrom.current, hi), hi] }); oneLayerFrom.current = null; }
        else { oneLayerFrom.current = lo; s.set({ layerRange: [hi, hi] }); }
        return;
      }
      const single = lo === hi && oneLayerFrom.current !== null;
      if (e.key === 'ArrowUp') { const h = Math.min(layers - 1, hi + n); s.set({ layerRange: [single ? h : lo, h], move: 1 }); }
      if (e.key === 'ArrowDown') { const h = Math.max(0, hi - n); s.set({ layerRange: [single ? h : Math.min(lo, h), h], move: 1 }); }
      if (e.key === 'ArrowRight') s.set({ move: Math.min(1, s.move + 0.02 * n) });
      if (e.key === 'ArrowLeft') s.set({ move: Math.max(0, s.move - 0.02 * n) });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s]);
  return (
    <div className="flex min-h-0 flex-1" data-testid="slice-workspace">
      <SidePanel />
      <main className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <SliceToolbar />
        {s.view === 'gview' ? (
          <GViewPanel />
        ) : (
          <div className="relative min-h-0 flex-1">
            <SliceCanvas />
            <Empty />
            <SliceToolPopover />
            <PlatesBar />
            <PreviewPanel />
            <ObjectCard />
            <LayerSliders />
            <Banner />
          </div>
        )}
      </main>
      <SliceDialogs />
    </div>
  );
}
