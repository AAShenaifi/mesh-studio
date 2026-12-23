import { SettingSearch, findSettings } from '../../w50/SettingSearch';
import { useEffect, useMemo, useState } from 'react';
import { Ico } from '../../ui/Ico';
import { useSceneStore } from '../../store/useSceneStore';
import { Button, SwitchInput } from '../../ui/primitives';
import { PRINTERS, customPrinter, type PrinterPreset } from '../data/printers';
import { loadCuraLibrary } from '../data/curaLibrary';
import { presetsFor } from '../data/process';
import { SETTINGS } from '../settings/defs';
import { presetOf, useSlicerStore } from '../store';
import { QUICK_TABS } from './quickSettings';
import { IS_WEB } from '../../platform';
import { syncFromPrinter } from '../syncPrinter';
import { FASTEST_KEYS, fastestPresetId, fastestSettings, isFastest } from '../fastest';
import { SettingRow } from './SettingRow';
import { useSliceDialogs } from './dialogs';
import { usePreviewStack } from './usePreviewStack';
import { ExtrasSection } from './ExtrasSection';

const sel = 'w-full rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px]';

export function H({ children, action, icon }: { children: React.ReactNode; action?: React.ReactNode; icon?: string }) {
  return (
    <div className="mb-1.5 mt-1 flex items-center justify-between">
      <h3 className="m-0 flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-[0.8px] text-muted">
        {icon && <Ico name={icon} size={15} className="text-accent-hi" />}
        {children}
      </h3>
      {action}
    </div>
  );
}

/** Printer, nozzle and plate. */
function PrinterSection() {
  const s = useSlicerStore();
  const printer = s.printer();
  const dialogs = useSliceDialogs();
  const [lib, setLib] = useState<PrinterPreset[] | null>(null);
  const [libQuery, setLibQuery] = useState('');
  const groups = useMemo(() => {
    const all = [...s.customPrinters, ...PRINTERS];
    const by = new Map<string, PrinterPreset[]>();
    for (const p of all) {
      const g = by.get(p.brand) ?? [];
      g.push(p);
      by.set(p.brand, g);
    }
    return [...by.entries()];
  }, [s.customPrinters]);
  const pick = (id: string) => {
    const p = s.allPrinters().find((x) => x.id === id);
    if (!p) return;
    const nextPlate = p.plates?.includes(s.plate) ? s.plate : p.plates?.[0] ?? '';
    s.set({ printerId: id, nozzle: p.nozzles.includes(s.nozzle) ? s.nozzle : p.nozzle, recent: [id, ...s.recent.filter((x) => x !== id)].slice(0, 6), plate: nextPlate, coolPlate: /cool/i.test(nextPlate) });
  };
  return (
    <section className="border-b border-line px-3.5 py-3" data-testid="slice-printer">
      <H action={<span className="text-[11px] text-faint">{printer.bed[0]}×{printer.bed[1]}×{printer.height} mm</span>} icon="print">Printer</H>
      <select aria-label="Printer" value={printer.id} onChange={(e) => pick(e.target.value)} className={sel} data-testid="printer-select">
        {groups.map(([brand, list]) => (
          <optgroup key={brand} label={brand}>
            {list.map((p) => (
              <option key={p.id} value={p.id}>{p.model}{p.mm ? ` · ${p.mm.kind}` : ''}{p.toolheads > 1 ? ` · ${p.toolheads} heads` : ''}</option>
            ))}
          </optgroup>
        ))}
      </select>
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        <label className="flex flex-col text-[11.5px] font-semibold text-muted">
          Nozzle
          <select aria-label="Nozzle" value={s.nozzle} onChange={(e) => s.set({ nozzle: +e.target.value })} className={sel}>
            {printer.nozzles.map((n) => <option key={n} value={n}>{n} mm</option>)}
          </select>
        </label>
        {printer.plates ? (
          <label className="flex flex-col text-[11.5px] font-semibold text-muted">
            Plate
            <select aria-label="Build plate" value={printer.plates.includes(s.plate) ? s.plate : printer.plates[0] ?? ''} onChange={(e) => s.set({ plate: e.target.value, coolPlate: /cool/i.test(e.target.value) })} className={sel}>
              {printer.plates.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
        ) : (
          <label className="flex items-end justify-between gap-2 text-[11.5px] font-semibold text-muted">
            Cool plate
            <SwitchInput checked={s.coolPlate} onChange={(v) => s.set({ coolPlate: v })} label="Cool plate" />
          </label>
        )}
      </div>
      {printer.notes && <p className="m-0 mt-1 text-[11px] text-faint">{printer.notes}</p>}
      <div className="mt-1.5 flex flex-wrap gap-1">
        <Button variant="ghost" icon="sparkle" className="!min-h-7 !px-2 text-xs" onClick={() => window.dispatchEvent(new Event('ms:wizard'))}>
          Setup Wizard…
        </Button>
        <Button variant="ghost" icon="sliders" className="!min-h-7 !px-2 text-xs" onClick={() => dialogs.open('printer', printer.custom ? printer : customPrinter(printer))}>
          {printer.custom ? 'Edit printer' : 'Customise…'}
        </Button>
        <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => dialogs.open('printer', customPrinter())}>New printer</Button>
        <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => dialogs.open('import')}>Import profile…</Button>
        <Button variant="ghost" className="!min-h-7 !px-2 text-xs" icon="list" data-testid="cura-library" onClick={() => void loadCuraLibrary().then(setLib)}>More printers…</Button>
      </div>
      {lib && (
        <div className="mt-2 rounded-[8px] border border-line p-2">
          <div className="mb-1 flex items-center gap-1">
            <input autoFocus placeholder={`Search ${lib.length} classic printers…`} value={libQuery} onChange={(e) => setLibQuery(e.target.value)} className={sel} />
            <button type="button" className="px-1 text-muted hover:text-ink" aria-label="Close library" onClick={() => setLib(null)}><Ico name="close" size={14} /></button>
          </div>
          <div className="max-h-48 overflow-y-auto">
            {lib
              .filter((p) => !libQuery || `${p.brand} ${p.model}`.toLowerCase().includes(libQuery.toLowerCase()))
              .slice(0, 150)
              .map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="block w-full truncate rounded px-1.5 py-0.5 text-left text-[12px] hover:bg-surface-3"
                  onClick={() => {
                    const added = { ...p, custom: true, brand: 'My printers' };
                    s.set({ customPrinters: [added, ...s.customPrinters.filter((x) => x.id !== p.id)] });
                    pick(p.id);
                    setLib(null);
                  }}
                >
                  <b>{p.model}</b> <span className="text-faint">{p.brand.replace(' (Cura library)', '')} · {p.bed[0]}×{p.bed[1]}×{p.height}</span>
                </button>
              ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** Set once the P2S filaments were read this app session (reset when another printer is picked). */
let autoSynced = false;

/** Filament slots (AMS / MMU / tool heads) and which model colour prints with which filament. */
function FilamentSection() {
  const s = useSlicerStore();
  const printer = s.printer();
  const materials = s.allMaterials();
  const dialogs = useSliceDialogs();
  const palette = useSceneStore((x) => x.palette);
  const objects = useSceneStore((x) => x.objects);
  const used = useMemo(() => {
    const set = new Set<number>();
    for (const o of objects) if (o.visible && o.role !== 'negative') for (const c of new Set(o.faceColors)) set.add(c);
    return [...set].sort((a, b) => a - b);
  }, [objects]);
  const maxSlots = Math.max(printer.toolheads, printer.mm && s.changer ? printer.mm.slots * printer.mm.maxUnits : 1);
  const slots = s.slots.slice(0, maxSlots);
  const slotOf = (c: number) => Math.min(slots.length - 1, s.colorMap[c] ?? 0);
  const autoMap = () => {
    const map: Record<number, number> = {};
    used.forEach((c, i) => (map[c] = Math.min(i, slots.length - 1)));
    const next = [...s.slots];
    used.forEach((c, i) => {
      if (i < next.length) next[i] = { ...next[i]!, color: palette[c] ?? next[i]!.color };
    });
    s.set({ colorMap: map, slots: next });
  };
  const used2 = new Set([...slots.map((x) => x.material), s.defaultMaterial, ...s.myMaterials]);
  const listed = s.hideUnused ? materials.filter((m) => used2.has(m.id)) : materials;
  const pickMaterial = (i: number, id: string) => {
    s.setSlot(i, { material: id });
    if (!s.myMaterials.includes(id)) s.set({ myMaterials: [...s.myMaterials, id] });
  };
  // Delete one of your own filaments; slots that used it fall back to the default filament.
  const deleteMaterial = (id: string) => {
    const name = materials.find((m) => m.id === id)?.name ?? 'this filament';
    if (!window.confirm(`Delete "${name}"? Slots that use it switch to the default filament.`)) return;
    const fallback = materials.find((m) => !m.custom && m.id === s.defaultMaterial)?.id ?? materials.find((m) => !m.custom)?.id ?? 'pla';
    s.set({
      customMaterials: s.customMaterials.filter((m) => m.id !== id),
      myMaterials: s.myMaterials.filter((x) => x !== id),
      slots: s.slots.map((sl) => (sl.material === id ? { ...sl, material: fallback } : sl)),
      defaultMaterial: s.defaultMaterial === id ? fallback : s.defaultMaterial,
    });
  };
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const sync = async () => {
    setSyncing(true);
    setSyncMsg(await syncFromPrinter());
    setSyncing(false);
  };
  // Like Bambu Studio: when the P2S is the printer, read its nozzle and AMS by itself (once per app start,
  // and again each time the P2S is picked). The button stays for a manual refresh.
  useEffect(() => {
    if (IS_WEB || printer.id !== 'bambu-p2s' || autoSynced) return;
    autoSynced = true;
    void sync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [printer.id]);
  useEffect(() => {
    if (printer.id !== 'bambu-p2s') autoSynced = false;
  }, [printer.id]);
  const system = printer.mm ? `${printer.mm.kind}${printer.mm.maxUnits > 1 ? ` (up to ${printer.mm.maxUnits} × ${printer.mm.slots})` : ` (${printer.mm.slots} slots)`}` : printer.toolheads > 1 ? `${printer.toolheads} tool heads` : 'single filament';
  return (
    <section className="border-b border-line px-3.5 py-3" data-testid="slice-filaments">
      <H action={<span className="text-[11px] text-faint">{system}</span>} icon="spool">Filaments</H>
      {!IS_WEB && (
        <div className="mb-1.5 flex flex-col gap-1">
          <Button variant="primary" className="!min-h-7 !px-2 text-xs" icon="spool" disabled={syncing} onClick={() => void sync()} data-testid="sync-printer" title="Read the Bambu P2S nozzle and AMS filaments (type and colour) into these slots">
            {syncing ? 'Reading the P2S…' : 'Sync from printer (P2S + AMS)'}
          </Button>
          {syncMsg && <div role="status" className={`text-[11.5px] ${syncMsg.ok ? 'text-ok' : 'text-err'}`} data-testid="sync-printer-msg">{syncMsg.text}</div>}
        </div>
      )}
      {printer.mm && (
        <label className="mb-1.5 flex items-center justify-between text-[12.5px]">
          <span>{printer.mm.kind} connected</span>
          <SwitchInput checked={s.changer} onChange={(v) => s.set({ changer: v })} label={`${printer.mm.kind} connected`} />
        </label>
      )}
      <div className="flex flex-col gap-1">
        {slots.map((slot, i) => (
          <div key={i} className="flex items-center gap-1.5" data-slot={i}>
            <span className="w-5 text-center font-mono text-[11px] font-bold text-muted">{printer.mm ? `${String.fromCharCode(65 + Math.floor(i / printer.mm.slots))}${(i % printer.mm.slots) + 1}` : `T${i}`}</span>
            <input type="color" aria-label={`Filament ${i + 1} colour`} value={slot.color} onChange={(e) => s.setSlot(i, { color: e.target.value })} className="h-6 w-7" />
            <select aria-label={`Filament ${i + 1} material`} value={slot.material} onChange={(e) => (e.target.value === '__new' ? dialogs.open('material', { slot: i }) : e.target.value === '__all' ? s.set({ hideUnused: false }) : pickMaterial(i, e.target.value))} className={`${sel} !py-0.5 !text-[12px]`}>
              {[...new Set(listed.map((m) => m.brand))].map((b) => (
                <optgroup key={b} label={b}>
                  {listed.filter((m) => m.brand === b).map((m) => <option key={m.id} value={m.id}>{m.name}{m.abrasive ? ' (abrasive)' : ''}{m.id === s.defaultMaterial ? ' ★' : ''}</option>)}
                </optgroup>
              ))}
              {s.hideUnused && <option value="__all">Show all {materials.length} filaments…</option>}
              <option value="__new">+ Custom filament…</option>
            </select>
            <button type="button" title={materials.find((m) => m.id === slot.material)?.custom ? 'Edit this filament' : 'Edit a copy of this filament'} aria-label={`Edit filament ${i + 1}`} data-testid={`edit-filament-${i}`} onClick={() => dialogs.open('material', { slot: i, edit: true })} className="h-6 w-6 shrink-0 cursor-pointer rounded border-0 bg-transparent text-[13px] text-muted hover:bg-white/10 hover:text-white">✎</button>
            {materials.find((m) => m.id === slot.material)?.custom && (
              <button type="button" title="Delete this filament" aria-label={`Delete filament ${i + 1}`} data-testid={`delete-filament-${i}`} onClick={() => deleteMaterial(slot.material)} className="h-6 w-6 shrink-0 cursor-pointer rounded border-0 bg-transparent text-[13px] text-muted hover:bg-white/10 hover:text-red-400">🗑</button>
            )}
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1">
        {slots.length < maxSlots && (
          <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => s.set({ slots: [...s.slots.slice(0, slots.length), { material: s.defaultMaterial || (s.slots[slots.length - 1]?.material ?? 'pla'), color: '#888888' }] })}>
            Add filament
          </Button>
        )}
        {slots.length > 1 && (
          <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => s.set({ slots: s.slots.slice(0, slots.length - 1) })}>
            Remove last
          </Button>
        )}
        <Button variant="ghost" className="!min-h-7 !px-2 text-xs" icon="spool" onClick={() => dialogs.open('spools')} data-testid="open-spools">Spools…</Button>
        {printer.mm && s.changer && slots.length > 1 && <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => dialogs.open('flush')} data-testid="open-flush">Purge…</Button>}
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        <label className="flex flex-col text-[11.5px] font-semibold text-muted">
          Default filament
          <select aria-label="Default filament" value={s.defaultMaterial} onChange={(e) => s.set({ defaultMaterial: e.target.value })} className={`${sel} !py-0.5 !text-[12px]`}>
            {materials.map((m) => <option key={m.id} value={m.id}>{m.brand !== 'Generic' ? `${m.brand} ` : ''}{m.name}</option>)}
          </select>
        </label>
        <label className="flex items-end justify-between gap-2 text-[11.5px] font-semibold text-muted" title="The filament lists show only the filaments you have used, the default and the ones on the slots">
          Hide unused filaments
          <SwitchInput checked={s.hideUnused} onChange={(v) => s.set({ hideUnused: v })} label="Hide unused filaments" />
        </label>
      </div>
      {used.length > 0 && (
        <div className="mt-2 rounded-[8px] border border-line p-2" data-testid="color-map">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[11.5px] font-bold text-muted">Model colour → filament</span>
            <button type="button" className="text-[11.5px] font-bold text-accent-soft hover:underline" onClick={autoMap}>Auto</button>
          </div>
          {used.map((c) => (
            <div key={c} className="flex items-center justify-between gap-2 py-0.5">
              <span className="flex items-center gap-1.5 text-[12px]">
                <span className="inline-block h-4 w-4 rounded border border-line-strong" style={{ background: palette[c] }} />
                {palette[c]}
              </span>
              <select aria-label={`Filament for ${palette[c]}`} value={slotOf(c)} onChange={(e) => s.set({ colorMap: { ...s.colorMap, [c]: +e.target.value } })} className="rounded-md border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
                {slots.map((sl, i) => (
                  <option key={i} value={i}>Filament {i + 1} ({materials.find((m) => m.id === sl.material)?.name ?? sl.material})</option>
                ))}
              </select>
            </div>
          ))}
          {used.length > 1 && (
            <label className="mt-1 flex items-center justify-between gap-2 text-[12px]" title="Painted colours are printed this deep into the part; the inside uses the main colour.">
              Painted colour depth
              <input type="number" min={0.4} max={10} step={0.2} value={s.colorDepth} onChange={(e) => +e.target.value > 0 && s.set({ colorDepth: +e.target.value })} className="w-16 rounded-md border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-[12px]" />
            </label>
          )}
        </div>
      )}
    </section>
  );
}

/** Process preset and the main settings by tab. */
function ProcessSection() {
  const s = useSlicerStore();
  const printer = s.printer();
  const dialogs = useSliceDialogs();
  const [tab, setTab] = useState('quality');
  const [pq, setPq] = useState('');
  const nozzle = printer.nozzles.includes(s.nozzle) ? s.nozzle : printer.nozzle;
  const presets = presetsFor(nozzle);
  const stack = usePreviewStack();
  const changed = Object.keys(s.user).length;
  const t = QUICK_TABS.find((x) => x.id === tab)!;
  const searchActive = !!pq.trim();
  const searchRes = useMemo(() => (searchActive ? findSettings(pq, 25) : { keys: [], total: 0 }), [pq, searchActive]);
  const adhesionType = String(stack.get(-1, 'adhesion_type') ?? 'brim');
  const showSkirtBrimToggle = (tab === 'adhesion' && !searchActive) || /skirt|brim|adhesion|حافة|بريم|التصاق/i.test(pq);
  const showSpeedFactor = (tab === 'speed' && !searchActive) || /speed|feed|m220|سرعة/i.test(pq);
  const speedFactor = s.speedFactor ?? 100;
  const setSpeedFactor = (v: number) => s.set({ speedFactor: Math.max(0, Math.min(300, Math.round(v / 5) * 5)), stale: true });
  const showAntiStringToggle = (tab === 'travel' && !searchActive) || /string|ooze|blob|comb|wipe|coast|clean|retract|خيوط/i.test(pq);
  const antiStringActive =
    s.user.retraction_combing === 'infill' &&
    s.user.retraction_combing_max_distance === 15 &&
    s.user.coasting_enable === true &&
    s.user.material_flow === 96;
  const toggleAntiString = (on: boolean) => {
    const keys = [
      'retraction_combing',
      'retraction_combing_max_distance',
      'travel_avoid_other_parts',
      'retraction_hop_enabled',
      'wall_0_wipe_dist',
      'coasting_enable',
      'coasting_volume',
      'material_flow',
      'z_seam_type',
      'speed_travel',
      'retraction_amount',
      'retraction_speed',
    ];
    const next = { ...s.user };
    if (on) {
      next.retraction_combing = 'infill';
      next.retraction_combing_max_distance = 15;
      next.travel_avoid_other_parts = true;
      next.retraction_hop_enabled = false;
      next.wall_0_wipe_dist = 0.4;
      next.coasting_enable = true;
      next.coasting_volume = 0.064;
      next.material_flow = 96;
      next.z_seam_type = 'sharpest_corner';
      next.speed_travel = Math.max(180, Math.round(printer.travel));
      next.retraction_amount = printer.directDrive ? 1.0 : 5.0;
      next.retraction_speed = printer.directDrive ? 40 : 35;
    } else {
      for (const k of keys) delete next[k];
    }
    s.set({ user: next, stale: true });
  };
  const fastMats = s.slots.map((sl) => s.allMaterials().find((m) => m.id === sl.material)).filter((m): m is NonNullable<typeof m> => !!m);
  const fastWant = fastestSettings(printer, nozzle, fastMats);
  const fastOn = !!s.fastestBackup && s.presetId === fastestPresetId(nozzle) && isFastest(s.user, fastWant);
  const toggleFastest = () => {
    if (fastOn && s.fastestBackup) {
      const b = s.fastestBackup;
      const next = { ...s.user };
      for (const k of FASTEST_KEYS) delete next[k];
      for (const k of FASTEST_KEYS) if (k in b.user) next[k] = b.user[k]!;
      s.set({ user: next, presetId: b.presetId, fastestBackup: null, stale: true });
      return;
    }
    const old: typeof s.user = {};
    for (const k of FASTEST_KEYS) if (k in s.user) old[k] = s.user[k]!;
    s.set({ user: { ...s.user, ...fastWant }, presetId: fastestPresetId(nozzle), fastestBackup: { presetId: s.presetId, user: old }, stale: true });
  };
  const fastTip = `Fastest print: ${presetsFor(nozzle).find((p) => p.id === fastestPresetId(nozzle))!.layer} mm layers, 2 walls, 3 top / 3 bottom, 10% grid infill, no skirt or brim, no Z-hop, no ironing; speeds up to ${fastWant.speed_print} mm/s (capped by filament flow), accel ${fastWant.acceleration_print} / outer wall ${fastWant.acceleration_wall_0}. Supports are not changed.`;
  return (
    <section className="px-3.5 py-3" data-testid="slice-process">
      <H action={changed ? <button type="button" className="text-[11.5px] font-bold text-accent-soft hover:underline" onClick={() => s.set({ user: {} })}>Reset {changed} change{changed === 1 ? '' : 's'}</button> : undefined} icon="sliders">Process</H>
      <select aria-label="Process preset" value={presetOf(nozzle, s.presetId).id} onChange={(e) => s.set({ presetId: e.target.value })} className={sel}>
        {presets.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>
      <button
        type="button"
        data-testid="process-fastest"
        aria-pressed={fastOn}
        title={fastOn ? 'Go back to the settings you had before Fastest' : fastTip}
        onClick={toggleFastest}
        className={`mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-[12px] font-bold ${fastOn ? 'border-accent bg-accent text-white' : 'border-accent/50 bg-accent/10 text-ink hover:bg-accent/20'}`}
      >
        <Ico name="speed" size={15} />
        {fastOn ? 'Fastest on · Revert' : 'Fastest'}
      </button>
      <div className="relative mt-2">
        <input
          type="text"
          role="searchbox"
          dir="auto"
          aria-label="Search process settings"
          data-testid="process-search"
          placeholder="Search settings: brim, skirt, infill, speed…"
          value={pq}
          onChange={(e) => setPq(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setPq(''); } }}
          className="w-full rounded-ui-sm border border-line bg-surface-2 py-1.5 pl-2.5 pr-8 text-[12.5px] outline-none focus:border-accent-hi"
        />
        {searchActive && (
          <button
            type="button"
            aria-label="Clear process search"
            onClick={() => setPq('')}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[12px] text-muted hover:text-ink"
          >
            ✕
          </button>
        )}
      </div>
      {searchActive ? (
        <div className="mt-2" data-testid="process-search-results">
          <div className="pb-1 text-[11px] text-muted">
            {searchRes.total ? `${searchRes.total} setting${searchRes.total === 1 ? '' : 's'}${searchRes.total > searchRes.keys.length ? ` (top ${searchRes.keys.length} shown)` : ''}` : 'Nothing found. Try another word.'}
          </div>
          {showSkirtBrimToggle && (
            <label className="mb-1.5 flex items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-1.5 text-[12px] font-semibold text-ink">
              <span>Skirt + Brim <span className="font-normal text-muted">(print skirt around brim)</span></span>
              <SwitchInput checked={!!s.skirtWithBrim} onChange={(v) => s.set({ skirtWithBrim: v, stale: true })} label="Skirt + Brim" />
            </label>
          )}
          {showAntiStringToggle && (
            <label className="mb-1.5 flex items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-1.5 text-[12px] font-semibold text-ink" title="Sets Combing Within Infill, Max Comb 15 mm, Wipe 0.4 mm, Coasting ON, Flow 96%, Z-Hop OFF, and fast travel">
              <span>Anti-Stringing / Clean Walls <span className="font-normal text-muted">(infill comb · coast · 96% flow)</span></span>
              <SwitchInput checked={antiStringActive} onChange={toggleAntiString} label="Anti-Stringing / Clean Walls" />
            </label>
          )}
          {searchRes.keys.map((k) => (
            <div key={k} className="border-b border-line/60 py-0.5">
              <div className="text-[10px] text-faint">{SETTINGS.get(k)?.categoryLabel}</div>
              <SettingRow k={k} stack={stack} compact />
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="mt-2 grid grid-cols-3 gap-1" role="tablist" aria-label="Setting groups">
            {QUICK_TABS.map((x) => (
              <button key={x.id} type="button" role="tab" title={x.label} aria-selected={tab === x.id} onClick={() => setTab(x.id)} className={`flex min-w-0 items-center gap-1.5 rounded-md border px-1.5 py-1 text-[11.5px] font-bold ${tab === x.id ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:bg-surface-2 hover:text-ink'}`}>
                <Ico name={x.icon} size={15} className="shrink-0" />
                <span className="truncate">{x.label}</span>
              </button>
            ))}
          </div>
          <div className="mt-1.5">
            {showAntiStringToggle && (
              <label className="mb-1.5 flex items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-1.5 text-[12px] font-semibold text-ink" title="Sets Combing Within Infill, Max Comb 15 mm, Wipe 0.4 mm, Coasting ON, Flow 96%, Z-Hop OFF, and fast travel">
                <span>Anti-Stringing / Clean Walls <span className="font-normal text-muted">(infill comb · coast · 96% flow)</span></span>
                <SwitchInput checked={antiStringActive} onChange={toggleAntiString} label="Anti-Stringing / Clean Walls" />
              </label>
            )}
            {showSpeedFactor && (
              <div className="mb-1.5 flex flex-col gap-1.5 rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-2 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink">Print Speed Multiplier <span className="font-normal text-muted">(M220)</span></span>
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={() => setSpeedFactor(speedFactor - 5)} disabled={speedFactor <= 0} className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[11px] font-bold hover:bg-surface-3 disabled:opacity-40">−5%</button>
                    <span className="min-w-[40px] text-center font-mono text-[12px] font-bold text-accent-hi">{speedFactor}%</span>
                    <button type="button" onClick={() => setSpeedFactor(speedFactor + 5)} disabled={speedFactor >= 300} className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[11px] font-bold hover:bg-surface-3 disabled:opacity-40">+5%</button>
                  </div>
                </div>
                <input type="range" min={0} max={300} step={5} value={speedFactor} onChange={(e) => setSpeedFactor(+e.target.value)} className="w-full accent-accent" />
                <div className="flex gap-1">
                  {[50, 100, 150, 200, 300].map((p) => (
                    <button key={p} type="button" onClick={() => setSpeedFactor(p)} className={`flex-1 rounded border py-0.5 font-mono text-[10px] font-semibold ${speedFactor === p ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-muted hover:text-ink'}`}>{p}%</button>
                  ))}
                </div>
              </div>
            )}
            {t.keys.filter((k) => SETTINGS.has(k)).map((k) => (
              <div key={k}>
                <SettingRow k={k} stack={stack} compact />
                {k === 'adhesion_type' && showSkirtBrimToggle && (adhesionType === 'brim' || adhesionType === 'raft') && (
                  <label className="my-1 flex items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-1.5 text-[12px] font-semibold text-ink" title="Prints outer skirt loops around the Brim or Raft using Skirt Line Count and Skirt Gap">
                    <span>Also print Skirt <span className="font-normal text-muted">(Skirt + {adhesionType === 'raft' ? 'Raft' : 'Brim'})</span></span>
                    <SwitchInput checked={!!s.skirtWithBrim} onChange={(v) => s.set({ skirtWithBrim: v, stale: true })} label="Also print Skirt" />
                  </label>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        <Button icon="list" onClick={() => dialogs.open('all')} data-testid="all-settings">All {SETTINGS.size} settings…</Button>
        <Button icon="save" onClick={() => dialogs.open('profiles')}>Save / load…</Button>
        <Button icon="layers" onClick={() => dialogs.open('calibration')} data-testid="open-calibration">Calibration…</Button>
        <Button icon="edit" onClick={() => dialogs.open('scene')} data-testid="open-scene">Plate as text…</Button>
      </div>
    </section>
  );
}

export function SidePanel() {
  const [searching, setSearching] = useState(false);
  return (
    <aside className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-r border-line bg-surface max-md:w-[290px]" data-testid="slice-side">
      <SettingSearch onActive={setSearching} />
      <div className={searching ? 'hidden' : undefined}>
        <PrinterSection />
        <FilamentSection />
        <ProcessSection />
        <ExtrasSection />
      </div>
    </aside>
  );
}
