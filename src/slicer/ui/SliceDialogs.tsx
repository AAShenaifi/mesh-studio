import { useMemo, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CloseIcon } from '../../ui/icons';
import { Button, SwitchInput } from '../../ui/primitives';
import { saveBlob } from '../../features/export/writers';
import { MATERIALS, type Material } from '../data/materials';
import type { Kinematics, PrinterPreset } from '../data/printers';
import { importProfile, type ImportResult } from '../profileImport';
import { CATEGORIES, SETTINGS, SETTING_ORDER } from '../settings/defs';
import { useSlicerStore } from '../store';
import { useSliceDialogs } from './dialogs';
import { defaultHead } from '../extras/sequential';
import { CalibrationDialog, FlushDialog, SceneTextDialog } from './ToolDialogs';
import { SpoolDialog } from './SpoolDialog';
import { SettingRow } from './SettingRow';
import { usePreviewStack } from './usePreviewStack';
import { LayerHeightEditor } from './LayerHeightEditor';
import { ResumeDialog, SendDialog } from './OutputDialogs';
import { P2SSendDialog } from './P2SSendDialog';
import { ExportGcodeDialog } from './ExportGcodeDialog';

export function Shell({ title, children, footer, wide, testid }: { title: string; children: ReactNode; footer?: ReactNode; wide?: boolean; testid?: string }) {
  const close = useSliceDialogs((s) => s.close);
  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content
          data-testid={testid}
          className={`fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-24px)] ${wide ? 'w-[min(980px,calc(100vw-24px))]' : 'w-[min(620px,calc(100vw-24px))]'} -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line-strong bg-surface shadow-2xl outline-none`}
        >
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <Dialog.Title className="m-0 text-base font-extrabold">{title}</Dialog.Title>
            <Dialog.Close aria-label="Close" className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink">
              <CloseIcon />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">{title}</Dialog.Description>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const inp = 'w-full rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px]';
function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-0.5 text-[12px] font-semibold text-muted">
      {label}
      {children}
      {hint && <span className="text-[11px] font-normal text-faint">{hint}</span>}
    </label>
  );
}

function PrinterEditor({ initial }: { initial: PrinterPreset }) {
  const [p, setP] = useState<PrinterPreset>({ ...initial });
  const s = useSlicerStore();
  const close = useSliceDialogs((x) => x.close);
  const n = (k: keyof PrinterPreset) => (e: React.ChangeEvent<HTMLInputElement>) => setP({ ...p, [k]: Number(e.target.value) });
  const save = () => {
    const saved = { ...p, custom: true, brand: 'My printers' };
    s.set({ customPrinters: [saved, ...s.customPrinters.filter((x) => x.id !== saved.id)], printerId: saved.id });
    close();
  };
  const remove = () => {
    s.set({ customPrinters: s.customPrinters.filter((x) => x.id !== p.id), printerId: 'bambu-p1s' });
    close();
  };
  return (
    <Shell
      title={initial.custom && s.customPrinters.some((x) => x.id === initial.id) ? `Edit ${initial.model}` : 'New printer'}
      wide
      testid="printer-editor"
      footer={
        <>
          {s.customPrinters.some((x) => x.id === p.id) && <Button variant="ghost" className="mr-auto text-err" onClick={remove}>Delete printer</Button>}
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={save} data-testid="printer-save">Save printer</Button>
        </>
      }
    >
      <div className="grid grid-cols-3 gap-3 max-md:grid-cols-2">
        <Field label="Name"><input className={inp} value={p.model} onChange={(e) => setP({ ...p, model: e.target.value })} /></Field>
        <Field label="Width (X) mm"><input className={inp} type="number" value={p.bed[0]} onChange={(e) => setP({ ...p, bed: [+e.target.value, p.bed[1]] })} /></Field>
        <Field label="Depth (Y) mm"><input className={inp} type="number" value={p.bed[1]} onChange={(e) => setP({ ...p, bed: [p.bed[0], +e.target.value] })} /></Field>
        <Field label="Height (Z) mm"><input className={inp} type="number" value={p.height} onChange={n('height')} /></Field>
        <Field label="Bed shape">
          <select className={inp} value={p.shape ?? 'rectangular'} onChange={(e) => setP({ ...p, shape: e.target.value as 'rectangular' | 'elliptic' })}>
            <option value="rectangular">Rectangular</option>
            <option value="elliptic">Round (delta)</option>
          </select>
        </Field>
        <Field label="Kinematics">
          <select className={inp} value={p.kinematics} onChange={(e) => setP({ ...p, kinematics: e.target.value as Kinematics })}>
            {['corexy', 'bedslinger', 'corexz', 'delta', 'idex', 'toolchanger'].map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </Field>
        <Field label="Firmware">
          <select className={inp} value={p.firmware} onChange={(e) => setP({ ...p, firmware: e.target.value as PrinterPreset['firmware'], flavor: e.target.value === 'reprap' ? 'RepRap (RepRap)' : e.target.value === 'griffin' ? 'Griffin' : 'RepRap (Marlin/Sprinter)' })}>
            <option value="marlin">Marlin</option>
            <option value="klipper">Klipper</option>
            <option value="prusa">Prusa (Buddy / Marlin)</option>
            <option value="bambu">Bambu Lab</option>
            <option value="reprap">RepRapFirmware</option>
            <option value="griffin">Griffin (UltiMaker)</option>
          </select>
        </Field>
        <Field label="Default nozzle mm"><input className={inp} type="number" step={0.05} value={p.nozzle} onChange={(e) => setP({ ...p, nozzle: +e.target.value, nozzles: [...new Set([...p.nozzles, +e.target.value])].sort() })} /></Field>
        <Field label="Tool heads"><input className={inp} type="number" min={1} max={16} value={p.toolheads} onChange={n('toolheads')} /></Field>
        <Field label="Max print speed mm/s"><input className={inp} type="number" value={p.speed} onChange={n('speed')} /></Field>
        <Field label="Travel speed mm/s"><input className={inp} type="number" value={p.travel} onChange={n('travel')} /></Field>
        <Field label="Acceleration mm/s²"><input className={inp} type="number" value={p.accel} onChange={n('accel')} /></Field>
        <Field label="Max flow mm³/s" hint="Hot-end limit; speeds are capped by it"><input className={inp} type="number" value={p.maxFlow} onChange={n('maxFlow')} /></Field>
        <Field label="Filament changer">
          <select className={inp} value={p.mm ? p.mm.kind : ''} onChange={(e) => setP({ ...p, mm: e.target.value ? { kind: e.target.value, slots: e.target.value === 'MMU3' ? 5 : 4, maxUnits: e.target.value === 'AMS' ? 4 : 1, shareNozzle: true } : undefined })}>
            <option value="">None</option>
            {['AMS', 'AMS lite', 'MMU3', 'CFS', 'ACE Pro', 'QIDI Box', 'IFS', 'CANVAS', 'ERCF / Box Turtle', 'Generic changer'].map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </Field>
        <Field label="Head radius mm" hint="Sequential printing: head / fan shroud around the nozzle"><input className={inp} type="number" aria-label="Head radius" value={defaultHead(p).radius} onChange={(e) => setP({ ...p, head: { ...(p.head ?? {}), radius: +e.target.value } })} /></Field>
        <Field label="Head height mm" hint="Nozzle tip to the bottom of the head"><input className={inp} type="number" aria-label="Head height" value={defaultHead(p).height} onChange={(e) => setP({ ...p, head: { ...(p.head ?? {}), height: +e.target.value } })} /></Field>
        <Field label="Gantry height mm" hint="Nozzle tip to the X gantry: only the last object may be taller"><input className={inp} type="number" aria-label="Gantry height" value={defaultHead(p).gantry} onChange={(e) => setP({ ...p, head: { ...(p.head ?? {}), gantry: +e.target.value } })} /></Field>
        <label className="flex items-center justify-between gap-2 text-[12.5px]">Origin at bed centre <SwitchInput checked={!!p.originCenter} onChange={(v) => setP({ ...p, originCenter: v })} /></label>
        <label className="flex items-center justify-between gap-2 text-[12.5px]">Heated bed <SwitchInput checked={p.heatedBed !== false} onChange={(v) => setP({ ...p, heatedBed: v })} /></label>
        <label className="flex items-center justify-between gap-2 text-[12.5px]">Direct drive <SwitchInput checked={p.directDrive} onChange={(v) => setP({ ...p, directDrive: v })} /></label>
        <label className="flex items-center justify-between gap-2 text-[12.5px]">Heated chamber <SwitchInput checked={p.enclosure === 'heated'} onChange={(v) => setP({ ...p, enclosure: v ? 'heated' : 'enclosed' })} /></label>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 max-md:grid-cols-1">
        <Field label="Start G-code" hint="Cura tokens: {material_print_temperature_layer_0}, {material_bed_temperature_layer_0}, {machine_depth}, {initial_extruder_nr}…">
          <textarea spellCheck={false} className={`${inp} h-48 font-mono text-[11.5px]`} value={p.start} onChange={(e) => setP({ ...p, start: e.target.value })} />
        </Field>
        <Field label="End G-code">
          <textarea spellCheck={false} className={`${inp} h-48 font-mono text-[11.5px]`} value={p.end} onChange={(e) => setP({ ...p, end: e.target.value })} />
        </Field>
        <Field label="Tool / filament change G-code (optional)" hint="Replaces each Tn: tokens {next}, {prev}, {next_temp}, {flush}, {z_lift}">
          <textarea spellCheck={false} className={`${inp} h-28 font-mono text-[11.5px]`} value={p.toolChange ?? ''} onChange={(e) => setP({ ...p, toolChange: e.target.value || undefined })} />
        </Field>
        <Field label="Extruder start code (after Tn, optional)">
          <textarea spellCheck={false} className={`${inp} h-28 font-mono text-[11.5px]`} value={p.toolStart ?? ''} onChange={(e) => setP({ ...p, toolStart: e.target.value || undefined })} />
        </Field>
      </div>
    </Shell>
  );
}

function MaterialEditor({ slot, edit }: { slot?: number; edit?: boolean }) {
  const s = useSlicerStore();
  const close = useSliceDialogs((x) => x.close);
  const base = s.allMaterials().find((m) => m.id === s.slots[slot ?? 0]?.material) ?? MATERIALS[0]!;
  // edit = change your own filament in place; otherwise make a copy of the picked one.
  const inPlace = !!edit && !!base.custom;
  const [m, setM] = useState<Material>(inPlace ? { ...base } : { ...base, id: `custom-mat-${Date.now().toString(36)}`, name: `${base.name} (mine)`, brand: 'My filaments', custom: true });
  const n = (k: keyof Material) => (e: React.ChangeEvent<HTMLInputElement>) => setM({ ...m, [k]: Number(e.target.value) });
  const save = () => {
    s.set({ customMaterials: inPlace ? s.customMaterials.map((x) => (x.id === m.id ? m : x)) : [m, ...s.customMaterials] });
    if (slot !== undefined) s.setSlot(slot, { material: m.id });
    close();
  };
  return (
    <Shell title={inPlace ? 'Edit filament' : 'Custom filament'} testid="material-editor" footer={<><Button variant="ghost" onClick={close}>Cancel</Button><Button variant="primary" onClick={save}>{inPlace ? 'Save changes' : 'Save filament'}</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name"><input className={inp} value={m.name} onChange={(e) => setM({ ...m, name: e.target.value })} /></Field>
        <Field label="Type"><input className={inp} value={m.type} onChange={(e) => setM({ ...m, type: e.target.value })} /></Field>
        <Field label="Nozzle °C"><input className={inp} type="number" value={m.nozzle} onChange={n('nozzle')} /></Field>
        <Field label="First layer nozzle °C"><input className={inp} type="number" value={m.nozzle0 ?? m.nozzle} onChange={n('nozzle0')} /></Field>
        <Field label="Bed °C"><input className={inp} type="number" value={m.bed} onChange={n('bed')} /></Field>
        <Field label="Cool plate °C (blank = not allowed)"><input className={inp} type="number" value={m.bedCool ?? ''} onChange={(e) => setM({ ...m, bedCool: e.target.value === '' ? undefined : +e.target.value })} /></Field>
        <Field label="Fan min %"><input className={inp} type="number" value={m.fanMin} onChange={n('fanMin')} /></Field>
        <Field label="Fan max %"><input className={inp} type="number" value={m.fanMax} onChange={n('fanMax')} /></Field>
        <Field label="Flow ratio"><input className={inp} type="number" step={0.01} value={m.flowRatio} onChange={n('flowRatio')} /></Field>
        <Field label="Max volumetric speed mm³/s"><input className={inp} type="number" value={m.maxFlow} onChange={n('maxFlow')} /></Field>
        <Field label="Density g/cm³"><input className={inp} type="number" step={0.01} value={m.density} onChange={n('density')} /></Field>
        <Field label="Price per kg"><input className={inp} type="number" value={m.price} onChange={n('price')} /></Field>
        <Field label="Min layer time s"><input className={inp} type="number" value={m.minLayerTime} onChange={n('minLayerTime')} /></Field>
        <Field label="Chamber °C (0 = none)"><input className={inp} type="number" value={m.chamber ?? 0} onChange={(e) => setM({ ...m, chamber: +e.target.value || undefined })} /></Field>
        <label className="flex items-center justify-between gap-2 text-[12.5px]">Abrasive (needs hardened nozzle) <SwitchInput checked={!!m.abrasive} onChange={(v) => setM({ ...m, abrasive: v })} /></label>
        <label className="flex items-center justify-between gap-2 text-[12.5px]">Support material <SwitchInput checked={!!m.support} onChange={(v) => setM({ ...m, support: v })} /></label>
      </div>
    </Shell>
  );
}

function ImportDialog() {
  const s = useSlicerStore();
  const close = useSliceDialogs((x) => x.close);
  const [res, setRes] = useState<ImportResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const pick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.ini,.json,.cfg,.curaprofile,.3mf,.zip,.orca_printer,.bbscfg,.bbsflmt';
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return;
      setErr(null);
      importProfile(f).then(setRes).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    };
    input.click();
  };
  const apply = () => {
    if (!res) return;
    const patch: Parameters<typeof s.set>[0] = {};
    if (res.printer) {
      patch.customPrinters = [{ ...res.printer, brand: 'My printers' }, ...s.customPrinters];
      patch.printerId = res.printer.id;
      patch.nozzle = res.printer.nozzle;
    }
    if (res.process) patch.user = { ...s.user, ...res.process };
    if (res.materials.length) {
      patch.customMaterials = [...res.materials.map((m) => ({ ...m, brand: 'My filaments' })), ...s.customMaterials];
      patch.slots = s.slots.map((sl, i) => (res.materials[i] ? { ...sl, material: res.materials[i]!.id, color: res.materials[i]!.color } : sl));
    }
    s.set(patch);
    close();
  };
  return (
    <Shell title="Import a profile from another slicer" testid="import-dialog" footer={<><Button variant="ghost" onClick={close}>Cancel</Button><Button variant="primary" disabled={!res} onClick={apply}>Use these settings</Button></>}>
      <p className="m-0 text-[13px] text-muted">
        PrusaSlicer / SuperSlicer <b>.ini</b> (single or bundle), OrcaSlicer / Bambu Studio / Creality Print <b>.json</b> and <b>.3mf</b> projects, Cura <b>.cfg</b> / <b>.curaprofile</b>.
      </p>
      <Button className="mt-2" variant="primary" onClick={pick}>Choose a file…</Button>
      {err && <p role="alert" className="mt-2 text-[12.5px] text-err">{err}</p>}
      {res && (
        <div className="mt-3 flex flex-col gap-1.5 text-[12.5px]" data-testid="import-summary">
          <p className="m-0"><b>{res.source}</b></p>
          {res.printer && <p className="m-0">Printer: <b>{res.printer.model}</b> · {res.printer.bed[0]}×{res.printer.bed[1]}×{res.printer.height} mm · nozzle {res.printer.nozzle}</p>}
          {res.process && <p className="m-0">Process: {Object.keys(res.process).length} settings ({Object.entries(res.process).slice(0, 6).map(([k, v]) => `${SETTINGS.get(k)?.label ?? k} ${String(v)}`).join(', ')}…)</p>}
          {res.materials.map((m) => <p key={m.id} className="m-0">Filament: <b>{m.name}</b> · {m.nozzle} °C / bed {m.bed} °C</p>)}
          {res.skipped.length > 0 && (
            <details>
              <summary className="cursor-pointer text-muted">{res.skipped.length} settings have no equivalent (skipped)</summary>
              <p className="m-0 text-[11.5px] text-faint">{[...new Set(res.skipped)].slice(0, 80).join(', ')}</p>
            </details>
          )}
        </div>
      )}
    </Shell>
  );
}

function AllSettings() {
  const stack = usePreviewStack();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [ext, setExt] = useState(0);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const user = useSlicerStore((s) => s.user);
  const keys = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return SETTING_ORDER.filter((k) => {
      const d = SETTINGS.get(k)!;
      if (cat !== 'all' && d.category !== cat) return false;
      if (onlyChanged && !(k in user)) return false;
      if (!ql) return true;
      return k.includes(ql) || d.label.toLowerCase().includes(ql) || d.description.toLowerCase().includes(ql);
    });
  }, [q, cat, onlyChanged, user]);
  return (
    <Shell title={`All settings (${SETTINGS.size})`} wide testid="all-settings-dialog">
      <div className="sticky top-0 z-10 -mx-4 -mt-4 mb-2 flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2">
        <input autoFocus placeholder="Search settings (name, key or description)…" value={q} onChange={(e) => setQ(e.target.value)} className={`${inp} max-w-[320px]`} />
        <select value={cat} onChange={(e) => setCat(e.target.value)} className={`${inp} max-w-[200px]`}>
          <option value="all">All categories</option>
          {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        {stack.extruderCount > 1 && (
          <select value={ext} onChange={(e) => setExt(+e.target.value)} className={`${inp} max-w-[150px]`}>
            {Array.from({ length: stack.extruderCount }, (_, i) => <option key={i} value={i}>Values for filament {i + 1}</option>)}
          </select>
        )}
        <label className="flex items-center gap-1.5 text-[12.5px]"><SwitchInput checked={onlyChanged} onChange={setOnlyChanged} /> Changed only</label>
        <span className="text-[12px] text-faint">{keys.length} shown</span>
      </div>
      <div className="grid grid-cols-2 gap-x-6 max-md:grid-cols-1">
        {keys.slice(0, 400).map((k) => <SettingRow key={k} k={k} stack={stack} ext={ext} />)}
      </div>
      {keys.length > 400 && <p className="text-[12px] text-faint">Showing the first 400 — search to narrow it down.</p>}
    </Shell>
  );
}

function Profiles() {
  const s = useSlicerStore();
  const close = useSliceDialogs((x) => x.close);
  const [name, setName] = useState('');
  const exportAll = () => {
    const data = { app: 'mesh-studio-slicer', version: 1, printer: s.printer(), nozzle: s.nozzle, presetId: s.presetId, user: s.user, slots: s.slots, materials: s.customMaterials, colorMap: s.colorMap };
    saveBlob('mesh-studio-profile.json', JSON.stringify(data, null, 2), 'application/json');
  };
  const importOwn = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const d = JSON.parse(await f.text());
      if (d.app !== 'mesh-studio-slicer') return alert('Not a Mesh Studio slicer profile. Use Import profile for other slicers.');
      const p = { ...d.printer, custom: true, brand: 'My printers' } as PrinterPreset;
      s.set({ customPrinters: [p, ...s.customPrinters.filter((x) => x.id !== p.id)], printerId: p.id, nozzle: d.nozzle, presetId: d.presetId, user: d.user, slots: d.slots, customMaterials: [...d.materials, ...s.customMaterials], colorMap: d.colorMap ?? {} });
      close();
    };
    input.click();
  };
  return (
    <Shell title="Process profiles" testid="profiles-dialog">
      <div className="flex gap-2">
        <input placeholder="Name for the current changes" value={name} onChange={(e) => setName(e.target.value)} className={inp} />
        <Button variant="primary" disabled={!name.trim()} onClick={() => { s.set({ savedProcesses: { ...s.savedProcesses, [name.trim()]: s.user } }); setName(''); }}>Save</Button>
      </div>
      <div className="mt-2 flex flex-col gap-1">
        {Object.entries(s.savedProcesses).map(([n, l]) => (
          <div key={n} className="flex items-center justify-between rounded-ui-sm border border-line px-2 py-1 text-[13px]">
            <span><b>{n}</b> <span className="text-faint">{Object.keys(l).length} settings</span></span>
            <span className="flex gap-1">
              <Button className="!min-h-7" onClick={() => { s.set({ user: { ...l } }); close(); }}>Load</Button>
              <Button variant="ghost" className="!min-h-7" onClick={() => { const next = { ...s.savedProcesses }; delete next[n]; s.set({ savedProcesses: next }); }}>Delete</Button>
            </span>
          </div>
        ))}
        {!Object.keys(s.savedProcesses).length && <p className="m-0 text-[12.5px] text-muted">No saved profiles yet.</p>}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button onClick={exportAll}>Export everything (.json)</Button>
        <Button onClick={importOwn}>Import Mesh Studio profile</Button>
      </div>
    </Shell>
  );
}

export function SliceDialogs() {
  const { which, arg } = useSliceDialogs();
  if (which === 'printer') return <PrinterEditor initial={arg as PrinterPreset} />;
  if (which === 'material') return <MaterialEditor slot={(arg as { slot?: number; edit?: boolean } | null)?.slot} edit={(arg as { edit?: boolean } | null)?.edit} />;
  if (which === 'import') return <ImportDialog />;
  if (which === 'all') return <AllSettings />;
  if (which === 'profiles') return <Profiles />;
  if (which === 'layers') return <LayerHeightEditor />;
  if (which === 'send') return <SendDialog />;
  if (which === 'p2s-send') return <P2SSendDialog />;
  if (which === 'resume') return <ResumeDialog />;
  if (which === 'calibration') return <CalibrationDialog />;
  if (which === 'scene') return <SceneTextDialog />;
  if (which === 'flush') return <FlushDialog />;
  if (which === 'spools') return <SpoolDialog />;
  if (which === 'export') return <ExportGcodeDialog initialFormat={arg === '3mf' ? '3mf' : 'gcode'} />;
  return null;
}
