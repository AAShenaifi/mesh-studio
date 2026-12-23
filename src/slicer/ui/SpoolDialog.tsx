import { Ico } from '../../ui/Ico';
import * as Dialog from '@radix-ui/react-dialog';
import { CloseIcon } from '../../ui/icons';
import { Button, SwitchInput } from '../../ui/primitives';
import { useSlicerStore } from '../store';
import { newSpool, stockLevel, useSpools, type Spool } from '../spools';
import { backupNotes } from '../gcode/backup';
import { useSliceDialogs } from './dialogs';

const inp = 'w-full rounded-ui-sm border border-line bg-surface-2 px-1.5 py-0.5 text-[12.5px]';

function SpoolRow({ sp }: { sp: Spool }) {
  const st = useSpools();
  const materials = useSlicerStore().allMaterials();
  const up = (p: Partial<Spool>) => st.save({ ...sp, ...p });
  const pct = sp.total > 0 ? Math.max(0, Math.min(1, sp.remaining / sp.total)) : 0;
  return (
    <div className="grid grid-cols-[28px_minmax(0,1.4fr)_minmax(0,1fr)_76px_76px_70px_auto] items-center gap-1.5 border-b border-line py-1 max-md:grid-cols-3" data-testid="spool-row">
      <input type="color" aria-label={`${sp.name} colour`} value={sp.color} onChange={(e) => up({ color: e.target.value })} className="h-6 w-7" />
      <input className={inp} aria-label="Spool name" value={sp.name} onChange={(e) => up({ name: e.target.value })} />
      <select className={inp} aria-label={`${sp.name} material`} value={sp.material} onChange={(e) => up({ material: e.target.value })}>
        {materials.map((m) => <option key={m.id} value={m.id}>{m.brand !== 'Generic' ? `${m.brand} ` : ''}{m.name}</option>)}
      </select>
      <label className="flex flex-col text-[10.5px] text-faint">left g<input className={inp} type="number" aria-label={`${sp.name} grams left`} value={+sp.remaining.toFixed(1)} onChange={(e) => up({ remaining: Math.max(0, +e.target.value), over: 0 })} /></label>
      <label className="flex flex-col text-[10.5px] text-faint">full g<input className={inp} type="number" aria-label={`${sp.name} full weight`} value={sp.total} onChange={(e) => up({ total: Math.max(1, +e.target.value) })} /></label>
      <label className="flex flex-col text-[10.5px] text-faint">cost/kg<input className={inp} type="number" aria-label={`${sp.name} cost per kg`} value={sp.costPerKg} onChange={(e) => up({ costPerKg: Math.max(0, +e.target.value) })} /></label>
      <span className="flex items-center gap-1">
        <span className="inline-block h-2 w-10 overflow-hidden rounded-full bg-surface-3" title={`${Math.round(pct * 100)} % left`}><span className="block h-full bg-accent-hi" style={{ width: `${pct * 100}%` }} /></span>
        <button type="button" className="text-[11.5px] text-muted hover:text-err" onClick={() => {
          const n = st.log.filter((e) => e.spool === sp.id).length;
          if (!n || window.confirm(`Delete "${sp.name}"? Its log of ${n} print${n === 1 ? '' : 's'} is deleted too.`)) st.remove(sp.id);
        }}>Remove</button>
      </span>
    </div>
  );
}

/** Stock per material: spools, grams left, value, low-stock warning. */
function Inventory() {
  const st = useSpools();
  const materials = useSlicerStore().allMaterials();
  const rows = new Map<string, { n: number; left: number; total: number; value: number; empty: number }>();
  for (const sp of st.spools) {
    const r = rows.get(sp.material) ?? { n: 0, left: 0, total: 0, value: 0, empty: 0 };
    r.n++; r.left += sp.remaining; r.total += sp.total; r.value += (sp.remaining / 1000) * sp.costPerKg;
    if (stockLevel(sp, st.lowAt) !== 'ok') r.empty++;
    rows.set(sp.material, r);
  }
  if (!rows.size) return null;
  const sum = [...rows.values()].reduce((a, r) => ({ left: a.left + r.left, value: a.value + r.value, n: a.n + r.n }), { left: 0, value: 0, n: 0 });
  return (
    <div className="mt-3 rounded-[8px] border border-line p-2" data-testid="inventory">
      <div className="mb-1 flex items-center justify-between">
        <b>Inventory</b>
        <label className="flex items-center gap-1 text-[11.5px] text-muted">low stock under
          <input type="number" aria-label="Low stock threshold" value={st.lowAt} min={0} onChange={(e) => st.set({ lowAt: Math.max(0, +e.target.value) })} className={`${inp} !w-14`} /> g
        </label>
      </div>
      <table className="w-full font-mono text-[11.5px]">
        <thead><tr className="text-faint"><th className="text-left font-normal">Material</th><th className="text-right font-normal">spools</th><th className="text-right font-normal">left</th><th className="text-right font-normal">value</th><th /></tr></thead>
        <tbody>
          {[...rows.entries()].map(([id, r]) => (
            <tr key={id} data-inventory={id}>
              <td className="font-sans">{materials.find((m) => m.id === id)?.name ?? id}</td>
              <td className="text-right">{r.n}</td>
              <td className="text-right">{(r.left / 1000).toFixed(2)} kg</td>
              <td className="text-right">{r.value.toFixed(2)}</td>
              <td className="pl-2 text-left font-sans text-warn">{r.empty ? `${r.empty} low` : ''}</td>
            </tr>
          ))}
          <tr className="border-t border-line" data-inventory="total"><td className="font-sans font-bold">Total</td><td className="text-right">{sum.n}</td><td className="text-right">{(sum.left / 1000).toFixed(2)} kg</td><td className="text-right">{sum.value.toFixed(2)}</td><td /></tr>
        </tbody>
      </table>
    </div>
  );
}

/** Spool library, spools on the filament slots, backup slots, usage log. */
export function SpoolDialog() {
  const close = useSliceDialogs((s) => s.close);
  const st = useSpools();
  const sl = useSlicerStore();
  const printer = sl.printer();
  const r = sl.result;
  const maxSlots = Math.max(printer.toolheads, printer.mm && sl.changer ? printer.mm.slots * printer.mm.maxUnits : 1);
  const slots = sl.slots.slice(0, maxSlots);
  const multi = (sl.changer && !!printer.mm) || printer.toolheads > 1;
  const name = (id: string) => st.spools.find((x) => x.id === id)?.name ?? 'no spool';
  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content data-testid="spool-dialog" className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-24px)] w-[min(820px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line-strong bg-surface shadow-2xl outline-none">
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <Dialog.Title className="m-0 flex min-w-0 items-center gap-2 text-base font-extrabold"><Ico name="spool" size={19} className="shrink-0 text-accent-hi" />Filament spools</Dialog.Title>
            <Dialog.Close aria-label="Close" className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"><CloseIcon /></Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Spool library, slot assignment and backup spools</Dialog.Description>
          <div className="min-h-0 flex-1 overflow-y-auto p-4 text-[12.5px]">
            <div className="mb-1 flex items-center justify-between">
              <b>Library ({st.spools.length})</b>
              <Button className="!min-h-7 !px-2 text-xs" data-testid="add-spool" onClick={() => st.save({ ...newSpool(sl.defaultMaterial), name: `Spool ${st.spools.length + 1}` })}>+ Add spool</Button>
            </div>
            {st.spools.map((sp) => <SpoolRow key={sp.id} sp={sp} />)}
            {!st.spools.length && <p className="text-faint">No spools yet. Add the spools you own: the slicer takes each print's filament off them and prices prints from their cost.</p>}
            <Inventory />
            <h4 className="mb-1 mt-3 text-[12px] font-bold uppercase text-muted">On the printer</h4>
            {slots.map((slot, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 py-0.5" data-testid="slot-spool">
                <span className="inline-block h-3.5 w-3.5 rounded-sm border border-line-strong" style={{ background: slot.color }} />
                <span className="w-20 font-mono text-[11.5px]">Filament {i + 1}</span>
                <select className={`${inp} !w-auto`} aria-label={`Spool on filament ${i + 1}`} value={st.slotSpool[i] ?? ''} onChange={(e) => st.assign(i, e.target.value || null)}>
                  <option value="">no spool (profile price)</option>
                  {st.spools.map((sp) => <option key={sp.id} value={sp.id}>{sp.name} · {sp.remaining.toFixed(0)} g</option>)}
                </select>
                <label className="flex items-center gap-1 text-[12px] text-muted">
                  backup
                  <select className={`${inp} !w-auto`} aria-label={`Backup for filament ${i + 1}`} disabled={!multi} value={st.backup[i] ?? ''} onChange={(e) => st.setBackup(i, e.target.value === '' ? null : +e.target.value)}>
                    <option value="">none</option>
                    {slots.map((_, j) => (j === i ? null : <option key={j} value={j}>filament {j + 1}{st.slotSpool[j] ? ` (${name(st.slotSpool[j]!)})` : ''}</option>))}
                  </select>
                </label>
              </div>
            ))}
            <div className="mt-2 rounded-[8px] border border-line p-2 text-[12px] text-muted" data-testid="backup-notes">
              <b className="text-ink">Backup spools</b> — {multi ? 'when a slot\'s spool holds less than the job needs, the slicer switches that filament to its backup slot at the layer where it would run out (planned from the weights above, written as tool changes).' : 'need a filament changer or several tool heads; this printer has one filament path.'}
              <p className="m-0 mt-1">On a real runout: {backupNotes(printer.firmware, printer.mm?.kind ?? null)}</p>
              {printer.firmware === 'klipper' && (
                <label className="mt-1 flex items-center justify-between gap-2">
                  <span>Write Happy Hare endless-spool groups (MMU_ENDLESS_SPOOL) into the G-code</span>
                  <SwitchInput checked={st.happyHare} onChange={(v) => st.set({ happyHare: v })} label="Happy Hare endless spool" />
                </label>
              )}
            </div>
            <label className="mt-2 flex items-center justify-between gap-2">
              <span>Take the filament off the spools when a sliced job is exported or sent</span>
              <SwitchInput checked={st.autoDeduct} onChange={(v) => st.set({ autoDeduct: v })} label="Deduct automatically" />
            </label>
            {r && <Button className="mt-1 !min-h-7 !px-2 text-xs" onClick={() => st.deduct(r, 'by hand')} data-testid="deduct-now">Deduct this slice now</Button>}
            {st.log.length > 0 && (
              <details className="mt-2" data-testid="spool-log">
                <summary className="cursor-pointer font-bold text-muted">Usage ({st.log.length})</summary>
                {st.log.slice(-30).reverse().map((e, i) => (
                  <p key={i} className="m-0 font-mono text-[11px] text-faint">{new Date(e.at).toLocaleString()} · {name(e.spool)} −{e.grams.toFixed(1)} g · {e.cost.toFixed(2)} · {e.job}</p>
                ))}
              </details>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
