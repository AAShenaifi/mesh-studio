// Filament Inventory: the spools you own, what is left on each, and the prints made with them.
// The data is the slicer's spool library (src/slicer/spools.ts), so a sliced job that is exported or
// sent takes its filament off the spool and shows up here by itself.
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button, SwitchInput } from '../ui/primitives';
import { Ico } from '../ui/Ico';
import { IS_WEB } from '../platform';
import { useAppStore } from '../store/useAppStore';
import { useSlicerStore } from '../slicer/store';
import type { Material } from '../slicer/data/materials';
import { gramsOfMetres, isLogged, jobUsage, newSpool, stockLevel, usageFile, useSpools, type Spool, type UsageEntry } from '../slicer/spools';
import { SpoolIcon, stickerText } from './SpoolIcon';
import { BRANDS, fixBrand, fixColour, readFilament, swatchOf } from './correct';
import { fetchP2SPrints, guessGrams, printRef, unlogged, type P2SPrint } from './p2sPrints';

const inp = 'w-full rounded-ui-sm border border-line bg-surface-2 min-h-8 px-2.5 py-1 text-[13px] text-ink outline-none focus:border-accent-hi';
const small = '!min-h-7 !px-2 text-xs';
const g = (v: number) => `${v >= 100 || Math.abs(v) < 0.05 ? v.toFixed(0) : v.toFixed(1)} g`;
const pctOf = (s: Spool) => (s.total > 0 ? Math.max(0, Math.min(100, (s.remaining / s.total) * 100)) : 0);
const leftOf = (s: Spool) => pctOf(s) / 100;
const date = (at: number) => new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const prints = (n: number) => `${n} print${n === 1 ? '' : 's'}`;
/** A time as the date-and-time field wants it (local time, to the minute). */
const toField = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
const matLabel = (m: Material) => `${m.brand !== 'Generic' ? `${m.brand} ` : ''}${m.name}`;
/** Common filament colours for the form: one click sets the colour and its name. */
const COLOURS: Array<[string, string]> = [
  ['Black', '#1c1c1e'], ['White', '#f4f4f2'], ['Grey', '#8c9099'], ['Silver', '#c3c7cc'], ['Red', '#d62828'], ['Orange', '#f27a1a'], ['Yellow', '#f7cf1d'],
  ['Green', '#2f9e44'], ['Teal', '#12a5a0'], ['Blue', '#1f6fd6'], ['Purple', '#7a43b6'], ['Pink', '#ef6fa8'], ['Brown', '#7a4b2a'], ['Beige', '#dcc7a1'], ['Gold', '#c99a2e'],
];
/** The W50 takes 2.85 mm filament, everything else here 1.75 mm. */
const thickness = (material: string) => (material.startsWith('w50-') ? 2.85 : 1.75);

function Field({ label, hint, error, className = '', children }: { label: string; hint?: string; error?: string; className?: string; children: ReactNode }) {
  return (
    <label className={`flex flex-col gap-1 text-[12.5px] font-semibold text-muted ${className}`}>
      {label}
      {children}
      {error ? <span role="alert" className="text-[12.5px] font-semibold text-err">{error}</span> : hint && <span className="text-[12px] font-normal text-muted">{hint}</span>}
    </label>
  );
}

/** A form's error sits under its field, and the caret goes there. */
function useFieldError() {
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const fail = (id: string, text: string) => { setError({ id, text }); document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.focus(); };
  return { fail, of: (id: string) => (error?.id === id ? error.text : undefined) };
}

function FormCard({ title, onClose, onSubmit, testId, children }: { title: string; onClose: () => void; onSubmit: () => void; testId: string; children: ReactNode }) {
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(); };
  return (
    <form noValidate onSubmit={submit} className="rounded-xl border border-accent/60 bg-surface p-4 shadow-lg" data-testid={testId}>
      <div className="mb-3 flex items-center justify-between">
        <b className="text-sm text-ink">{title}</b>
        <button type="button" className="text-muted hover:text-ink" onClick={onClose} aria-label="Close form"><Ico name="close" size={16} /></button>
      </div>
      {children}
    </form>
  );
}

function SpoolForm({ spool, onDone }: { spool: Spool | null; onDone: (id?: string) => void }) {
  const st = useSpools();
  const materials = useSlicerStore().allMaterials();
  const [x, setX] = useState<Spool>(() => spool ?? { ...newSpool('pla-plus'), name: '' });
  const [total, setTotal] = useState(String(x.total));
  const [left, setLeft] = useState<string | null>(null); // null: follows the starting weight
  const { fail, of } = useFieldError();
  const [quick, setQuick] = useState('');
  const before = useRef<{ x: Spool; total: string } | null>(null); // the form as it was before the quick line filled it
  const [fixed, setFixed] = useState<{ field: 'brand' | 'colorName'; from: string; to: string; color: string } | null>(null);
  const kept = useRef(new Set<string>()); // spellings the user put back: never corrected again in this form
  const set = (p: Partial<Spool>) => { before.current = null; setX((s) => ({ ...s, ...p })); };
  /** The quick line fills the fields while it is typed; what it does not mention stays as it was. */
  const read = (text: string) => {
    setQuick(text);
    const b = (before.current ??= { x, total });
    const { grams, ...found } = readFilament(text, materials.map((m) => m.id));
    const price = found.material ? materials.find((m) => m.id === found.material)?.price : undefined;
    setX({ ...b.x, ...found, ...(price ? { costPerKg: price } : {}) });
    setTotal(grams ? String(grams) : b.total);
    setFixed(null);
  };
  const correct = (field: 'brand' | 'colorName', s: Spool): Spool => {
    const from = s[field]?.trim() ?? '';
    const to = field === 'brand' ? fixBrand(from) : fixColour(from);
    return !from || to === from || kept.current.has(from) ? s : { ...s, [field]: to };
  };
  /** Leaving a field corrects it, says so, and lets the user put it back. */
  const leave = (field: 'brand' | 'colorName') => {
    const next = correct(field, x);
    const color = field === 'colorName' ? swatchOf(next.colorName ?? '') : undefined;
    const typed = field === 'colorName' && x.colorName !== entered.current;
    if (next === x && !(typed && color)) return;
    set({ [field]: next[field], ...(typed && color && !picked.current ? { color } : {}) });
    const from = x[field]!.trim(), to = next[field]!;
    // a capital letter alone is not worth a message
    if (from.toLowerCase() !== to.toLowerCase()) setFixed({ field, from, to, color: x.color });
  };
  const entered = useRef<string | undefined>(x.colorName);
  const picked = useRef(false); // a swatch chosen by hand is never replaced
  const start = parseFloat(total);
  // a new starting weight moves what is left by the same amount
  const raw = !Number.isFinite(start) ? 0 : spool ? spool.remaining - (spool.over ?? 0) + start - spool.total : start;
  const mat = materials.find((m) => m.id === x.material);
  const nameOf = (s: Spool) => [s.brand?.trim() || (mat && mat.brand !== 'Generic' ? mat.brand : ''), mat?.name ?? s.material, s.colorName?.trim()].filter(Boolean).join(' ');
  const autoName = nameOf(x);
  const submit = () => {
    const ok = correct('colorName', correct('brand', x)); // Enter in a field saves without leaving it
    if (!(start > 0)) return fail('sf-total', 'Enter the starting weight in grams, for example 1000.');
    const typed = left === null ? null : parseFloat(left);
    if (typed !== null && !(typed >= 0)) return fail('sf-left', 'Enter what is left in grams, 0 or more.');
    if (typed !== null && typed > start) return fail('sf-left', 'What is left cannot be more than the starting weight.');
    st.save({ ...ok, name: x.name.trim() || nameOf(ok), brand: ok.brand?.trim(), colorName: ok.colorName?.trim(), total: start, remaining: typed ?? Math.max(0, raw), over: typed === null ? Math.max(0, -raw) : 0 });
    onDone(x.id);
  };
  return (
    <FormCard title={spool ? `Edit ${spool.name}` : 'Add a spool'} onClose={() => onDone()} onSubmit={submit} testId="spool-form">
      <div className="flex items-start gap-5">
      <SpoolIcon color={x.color} label={mat?.name ?? x.material} left={start > 0 ? (left === null ? Math.max(0, raw) : parseFloat(left) || 0) / start : 0} size={148} className="shrink-0 max-md:hidden" />
      <div className="min-w-0 flex-1">
      {!spool && (
        <div className="mb-4">
          <Field label="Type what it says on the spool" hint="Fills in the fields below and corrects spelling">
            <input autoFocus className={`${inp} !min-h-10 !text-[15px]`} value={quick} placeholder="esun pla plus black 1kg" autoComplete="off" spellCheck={false} data-testid="sf-quick" onChange={(e) => read(e.target.value)} />
          </Field>
        </div>
      )}
      <datalist id="filament-brands">{BRANDS.map((b) => <option key={b} value={b} />)}</datalist>
      <datalist id="filament-colours">{COLOURS.map(([n]) => <option key={n} value={n} />)}</datalist>
      <div className="grid grid-cols-[1fr_1fr_1.25fr] gap-x-4 gap-y-3 max-lg:grid-cols-2 max-sm:grid-cols-1">
        <Field label="Type">
          <select autoFocus={!!spool} className={inp} value={x.material} data-testid="sf-material" onChange={(e) => {
            const m = materials.find((k) => k.id === e.target.value);
            set({ material: e.target.value, ...(spool ? {} : { costPerKg: m?.price ?? x.costPerKg }) });
          }}>
            {!mat && <option value={x.material}>{x.material}</option>}
            {materials.map((m) => <option key={m.id} value={m.id}>{matLabel(m)}</option>)}
          </select>
        </Field>
        <Field label="Brand"><input className={inp} value={x.brand ?? ''} placeholder="eSUN" list="filament-brands" autoComplete="off" spellCheck={false} data-testid="sf-brand" onChange={(e) => set({ brand: e.target.value })} onBlur={() => leave('brand')} /></Field>
        <div className="row-span-2">
        <Field label="Colour">
          <span className="flex gap-1.5">
            <input type="color" aria-label="Colour swatch" className="h-8 w-9 shrink-0" value={x.color} data-testid="sf-color" onChange={(e) => { picked.current = true; set({ color: e.target.value }); }} />
            <input className={inp} aria-label="Colour name" value={x.colorName ?? ''} placeholder="Matte black" list="filament-colours" autoComplete="off" spellCheck={false} data-testid="sf-color-name"
              onFocus={() => { entered.current = x.colorName; }} onChange={(e) => set({ colorName: e.target.value })} onBlur={() => leave('colorName')} />
          </span>
        </Field>
      <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Common colours">
        {COLOURS.map(([name, hex]) => (
          <button key={name} type="button" title={name} aria-label={name} aria-pressed={x.color === hex} onClick={() => { picked.current = false; set({ color: hex, colorName: name }); }}
            className={`h-7 w-7 rounded-full border ${x.color === hex ? 'border-ink ring-2 ring-accent-hi' : 'border-line-strong hover:border-ink'}`} style={{ background: hex }} />
        ))}
      </div>
        </div>
        <Field label="Starting weight (g)" error={of('sf-total')} hint="Filament only, without the empty spool"><input className={inp} type="number" min={1} step="any" value={total} data-testid="sf-total" onChange={(e) => setTotal(e.target.value)} /></Field>
        <Field label="Left now (g)" error={of('sf-left')} hint={spool ? 'Calculated. Change it only if you weighed the spool' : 'Change it if the spool is already used'}>
          <input className={inp} type="number" min={0} step="any" value={left ?? +Math.max(0, raw).toFixed(1)} data-testid="sf-left" onChange={(e) => setLeft(e.target.value)} />
        </Field>
        <Field label="Price per kg"><input className={inp} type="number" min={0} step="any" value={x.costPerKg} data-testid="sf-price" onChange={(e) => set({ costPerKg: Math.max(0, +e.target.value || 0) })} /></Field>
        <Field label="Name" hint="Leave it empty to use the suggested name" className="col-span-2 max-sm:col-span-1"><input className={inp} value={x.name} placeholder={autoName} data-testid="sf-name" onChange={(e) => set({ name: e.target.value })} /></Field>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" className="!min-h-8" icon="check" data-testid="sf-save">{spool ? 'Save changes' : 'Add spool'}</Button>
        <Button variant="ghost" className="!min-h-8" onClick={() => onDone()}>Cancel</Button>
        <div role="status" data-testid="sf-fixed">
          {fixed && (
            <p className="m-0 ml-2 flex items-center gap-1 text-[12.5px] text-muted">Corrected “{fixed.from}” to <b className="text-ink">{fixed.to}</b>
              <Button variant="ghost" className={small} data-testid="sf-undo" onClick={() => { kept.current.add(fixed.from); set({ [fixed.field]: fixed.from, color: fixed.color }); setFixed(null); }}>Undo</Button>
            </p>
          )}
        </div>
      </div>
      </div>
      </div>
    </FormCard>
  );
}

/** What the print form starts from: a spool, a logged print to change, or a print the P2S reported. */
interface PrintDraft { spool?: string; entry?: UsageEntry; p2s?: P2SPrint }

function PrintForm({ draft, onDone }: { draft: PrintDraft; onDone: (spool?: string) => void }) {
  const st = useSpools();
  const materials = useSlicerStore().allMaterials();
  const { entry, p2s } = draft;
  const guess = useMemo(() => (p2s ? guessGrams(p2s, useSpools.getState().log) : null), [p2s]);
  const [spool, setSpool] = useState(entry?.spool || draft.spool || (st.spools.length === 1 ? st.spools[0]!.id : ''));
  const [file, setFile] = useState(entry ? usageFile(entry) : p2s?.job ?? '');
  const [amount, setAmount] = useState(entry ? String(+entry.grams.toFixed(2)) : guess !== null ? String(guess) : '');
  const [unit, setUnit] = useState<'g' | 'm'>('g');
  const [at, setAt] = useState(() => toField(entry?.at ?? p2s?.ended ?? Date.now()));
  const { fail, of } = useFieldError();
  const sp = st.spools.find((s) => s.id === spool);
  const density = materials.find((m) => m.id === sp?.material)?.density ?? 1.24;
  const n = parseFloat(amount);
  const grams = unit === 'g' ? n : gramsOfMetres(n, density, thickness(sp?.material ?? ''));
  const weightHint = unit === 'm' && grams > 0 ? `= ${g(grams)} (${thickness(sp?.material ?? '')} mm filament)`
    : !p2s ? undefined : guess !== null ? 'Estimated from the last time you logged this file' : 'The printer does not report the weight. Bambu Studio shows it after slicing';
  const submit = () => {
    if (!sp) return fail('pf-spool', 'Pick the spool this print used.');
    if (!file.trim()) return fail('pf-file', 'Enter the file name.');
    if (!(grams > 0)) return fail('pf-amount', 'Enter how much filament the print used.');
    const t = new Date(at).getTime();
    // the field has no seconds: keep the exact time when it was not changed
    const exact = entry?.at ?? p2s?.ended;
    const time = exact !== undefined && toField(exact) === at ? exact : Number.isFinite(t) ? t : Date.now();
    if (entry) st.editUse(entry.id, { spool, file: file.trim(), grams, at: time });
    else st.addUse({ spool, file: file.trim(), grams, at: time, ...(p2s ? { via: 'printed on the P2S', ref: printRef(p2s) } : {}) });
    onDone(spool);
  };
  return (
    <FormCard title={entry ? 'Edit print' : 'Log a print'} onClose={() => onDone()} onSubmit={submit} testId="print-form">
      <div className="grid grid-cols-4 gap-4 max-lg:grid-cols-2 max-sm:grid-cols-1">
        <Field label="Spool" error={of('pf-spool')}>
          <select autoFocus={!spool} className={inp} value={spool} data-testid="pf-spool" onChange={(e) => setSpool(e.target.value)}>
            <option value="">Pick a spool…</option>
            {st.spools.map((s) => <option key={s.id} value={s.id}>{s.name} ({g(s.remaining)} left)</option>)}
          </select>
        </Field>
        <Field label="File name" error={of('pf-file')}><input autoFocus={!!spool} className={inp} value={file} placeholder="Bracket.3mf" data-testid="pf-file" onChange={(e) => setFile(e.target.value)} /></Field>
        <Field label="Filament used" error={of('pf-amount')} hint={weightHint}>
          <span className="flex gap-1.5">
            <input className={inp} type="number" min={0} step="any" aria-label="Filament used" value={amount} data-testid="pf-amount" onChange={(e) => setAmount(e.target.value)} />
            <select className={`${inp} !w-auto`} aria-label="Unit" value={unit} data-testid="pf-unit" onChange={(e) => setUnit(e.target.value as 'g' | 'm')}>
              <option value="g">grams</option>
              <option value="m">metres</option>
            </select>
          </span>
        </Field>
        <Field label="Date"><input className={inp} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>
      </div>
      <div className="mt-4 flex gap-2">
        <Button type="submit" variant="primary" className="!min-h-8" icon="check" data-testid="pf-save">{entry ? 'Save changes' : 'Log print'}</Button>
        <Button variant="ghost" className="!min-h-8" onClick={() => onDone()}>Cancel</Button>
      </div>
    </FormCard>
  );
}

function LevelBadge({ s, lowAt }: { s: Spool; lowAt: number }) {
  const l = stockLevel(s, lowAt);
  if (l === 'ok') return null;
  return <span data-testid="spool-level" className={`shrink-0 rounded-md border px-1.5 text-[12px] font-bold ${l === 'empty' ? 'border-err/60 bg-err/12 text-err-ink' : 'border-warn/60 bg-warn/12 text-warn-ink'}`}>{l === 'empty' ? 'Empty' : 'Low'}</span>;
}

function Bar({ s, lowAt }: { s: Spool; lowAt: number }) {
  const l = stockLevel(s, lowAt);
  return (
    <span className="block h-2 w-full overflow-hidden rounded-full bg-surface-3">
      <span className={`block h-full rounded-full transition-[width] duration-300 ease-out ${l === 'ok' ? 'bg-accent-hi' : l === 'low' ? 'bg-warn' : 'bg-err'}`} style={{ width: `${pctOf(s)}%` }} />
    </span>
  );
}

type Show = 'all' | 'low' | 'empty';

/** Over the rack: all that is left, which spools to show, and from which weight a spool counts as low. */
function Overview({ show, onShow }: { show: Show; onShow: (s: Show) => void }) {
  const { spools, lowAt, set } = useSpools();
  const left = spools.reduce((a, s) => a + s.remaining, 0);
  const n = (l: string) => spools.filter((s) => stockLevel(s, lowAt) === l).length;
  const tab = (id: Show, text: string, tone: string) => (
    <button type="button" aria-pressed={show === id} onClick={() => onShow(id)} data-testid={`show-${id}`}
      className={`min-h-8 rounded-ui-sm px-3 text-[13px] font-bold transition-colors ${show === id ? 'bg-surface-3 text-ink' : `${tone} hover:bg-surface-2`}`}>{text}</button>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2" data-testid="filament-overview">
      <p className="m-0 text-[14px] text-muted"><b className="mr-1 text-[28px] leading-none text-ink" data-testid="total-left">{(left / 1000).toFixed(2)} kg</b> left on {spools.length} spool{spools.length === 1 ? '' : 's'}</p>
      {(n('low') > 0 || n('empty') > 0) && (
        <div role="group" aria-label="Show spools" className="flex gap-1">
          {tab('all', 'All', 'text-muted')}
          {n('low') > 0 && tab('low', `${n('low')} low`, 'text-warn')}
          {n('empty') > 0 && tab('empty', `${n('empty')} empty`, 'text-err')}
        </div>
      )}
      <label className="ml-auto flex items-center gap-2 text-[12.5px] text-muted">Low under
        <input type="number" min={0} className={`${inp} !w-20`} value={lowAt} data-testid="low-at" onChange={(e) => set({ lowAt: Math.max(0, +e.target.value || 0) })} /> g
      </label>
    </div>
  );
}

// One row of the rack: the spools stand on the board's top edge, the captions hang under it.
const STAND = 140, BOARD = 26, ROW = 236;

/** The spools on one rack. The boards run the full width, and a price tag on the board's edge names each
 *  material and what is left of it. Click a spool to open it. */
function Rack({ spools, materialName, selected, onSelect }: { spools: Spool[]; materialName: (id: string) => string; selected?: string; onSelect: (id: string) => void }) {
  const { lowAt, spools: all } = useSpools(); // the tags count every spool, also the ones a filter hides
  const board = `linear-gradient(to bottom, transparent ${STAND}px, var(--color-line-strong) ${STAND}px, var(--color-line-strong) ${STAND + 3}px, var(--color-surface-3) ${STAND + 3}px, var(--color-surface-3) ${STAND + BOARD}px, transparent ${STAND + BOARD}px)`;
  return (
    <div className="grid min-w-0 content-start self-start grid-cols-[repeat(auto-fill,minmax(148px,1fr))] px-2" data-testid="rack"
      style={{ gridAutoRows: ROW, backgroundImage: board, backgroundSize: `100% ${ROW}px` }}>
      {spools.map((s, i) => {
        const on = s.id === selected;
        const name = materialName(s.material);
        const first = !i || materialName(spools[i - 1]!.material) !== name;
        const level = stockLevel(s, lowAt);
        const left = `${g(s.remaining)} left, ${Math.round(pctOf(s))}%`;
        return (
          <button key={s.id} type="button" aria-pressed={on} onClick={() => onSelect(s.id)} data-testid="spool-item" title={s.name} data-material={name}
            aria-label={`${s.name}, ${name}, ${left}${level === 'ok' ? '' : `, ${level}`}`}
            className="group flex min-w-0 flex-col items-stretch rounded-ui-sm border-0 bg-transparent p-0 text-center">
            <span className={`flex shrink-0 items-end justify-center rounded-t-ui transition-colors ${on ? 'bg-accent/30' : 'group-hover:bg-surface-2'}`} style={{ height: STAND }}>
              <SpoolIcon color={s.color} left={leftOf(s)} label={name} size={132} className="-mb-[8px]" />
            </span>
            <span className={`flex shrink-0 items-center px-1 ${on ? 'border-t-[3px] border-accent-hi' : 'border-t-[3px] border-transparent'}`} style={{ height: BOARD }}>
              {first && (
                <span className="flex max-w-full items-baseline gap-1.5 rounded-[3px] bg-[#f6f1f8] px-1.5 text-[12px] leading-[18px] text-[#1b1322]" data-testid="shelf-tag">
                  <b className="truncate font-extrabold">{stickerText(name)}</b>
                  <span className="shrink-0">{g(all.filter((k) => materialName(k.material) === name).reduce((a, k) => a + k.remaining, 0))}</span>
                </span>
              )}
            </span>
            <span className="w-full truncate px-1.5 pt-1.5 text-[13.5px] font-bold">{s.colorName || s.name}</span>
            <span className="flex items-center justify-center gap-1.5 text-[12.5px] tabular-nums text-muted">{g(s.remaining)}, {Math.round(pctOf(s))}%<LevelBadge s={s} lowAt={lowAt} /></span>
          </button>
        );
      })}
    </div>
  );
}

/** Prints that used filament but are on no spool: sliced jobs sent without a spool, and prints the P2S reports. */
function ToLog({ p2s, onLog }: { p2s: P2SPrint[]; onLog: (d: PrintDraft) => void }) {
  const [all, setAll] = useState(false);
  const st = useSpools();
  const materials = useSlicerStore().allMaterials();
  const loose = st.log.filter((e) => !e.spool).sort((a, b) => b.at - a.at);
  const fromPrinter = unlogged(p2s, st.log, st.dismissed);
  if (!loose.length && !fromPrinter.length) return null;
  const row = 'flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-1.5 text-[13px]';
  const rows = loose.length + fromPrinter.length, cap = all ? rows : 3;
  const none = !st.spools.length;
  return (
    <section className="rounded-xl border border-line bg-surface p-4 text-[12.5px]" data-testid="to-log">
      <b className="text-sm">Not on a spool yet</b>
      <p className="m-0 mb-2 mt-0.5 text-muted">{none ? 'These prints used filament. Add a spool first, then say which one they used.' : 'Say which spool these prints used and their filament is taken off it.'}</p>
      {loose.slice(0, cap).map((e) => (
        <div key={e.id} className={row} data-testid="loose-print">
          <span className="min-w-0 flex-1 truncate" title={usageFile(e)}>{usageFile(e)}</span>
          <span className="text-[13px] tabular-nums">{g(e.grams)}</span>
          <span className="text-[12.5px] text-muted">{[materials.find((m) => m.id === e.material)?.name, e.via, date(e.at)].filter(Boolean).join(', ')}</span>
          <select className={`${inp} !w-44`} aria-label={`Spool for ${usageFile(e)}`} value="" disabled={none} onChange={(ev) => ev.target.value && st.editUse(e.id, { spool: ev.target.value })}>
            <option value="">Put on a spool…</option>
            {st.spools.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <Button variant="ghost" icon={false} className={small} aria-label={`Ignore ${usageFile(e)}`} title="It was not printed, or you do not want to log it" onClick={() => st.removeUse(e.id)}>Ignore</Button>
        </div>
      ))}
      {fromPrinter.slice(0, Math.max(0, cap - loose.length)).map((p) => (
        <div key={printRef(p)} className={row} data-testid="p2s-print">
          <span className="min-w-0 flex-1 truncate" title={p.job}>{p.job}</span>
          <span className={`text-[12.5px] ${p.result === 'finished' ? 'text-muted' : 'text-warn'}`}>P2S, {p.result === 'finished' ? 'finished' : `${p.result} at ${p.percent}%`}, {date(p.ended)}</span>
          <Button className={small} icon={false} disabled={none} onClick={() => onLog({ p2s: p })}>Log on a spool</Button>
          <Button variant="ghost" icon={false} className={small} aria-label={`Ignore ${p.job}`} onClick={() => st.dismiss(printRef(p))}>Ignore</Button>
        </div>
      ))}
      {rows > 3 && <Button variant="ghost" icon={false} className={`${small} mt-1`} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows}`}</Button>}
    </section>
  );
}

/** The current slice, and which spool sits on each filament of the Slice tab. */
function SliceLink() {
  const st = useSpools();
  const sl = useSlicerStore();
  const r = sl.result;
  const printer = sl.printer();
  const max = Math.max(printer.toolheads, printer.mm && sl.changer ? printer.mm.slots * printer.mm.maxUnits : 1);
  const slots = sl.slots.slice(0, max);
  const total = r ? jobUsage(r, st).reduce((a, u) => a + u.grams, 0) : 0;
  return (
    <section className="rounded-xl border border-line bg-surface p-4 text-[12.5px]" data-testid="slice-link">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b className="text-sm">Spools on the Slice tab's filaments</b>
        <label className="flex items-center gap-2 text-muted">Log prints when a slice is exported or sent
          <SwitchInput checked={st.autoDeduct} onChange={(v) => st.set({ autoDeduct: v })} label="Log prints automatically" />
        </label>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
        {slots.map((slot, i) => (
          <label key={i} className="flex items-center gap-1.5 text-muted">{(() => { const s = st.spools.find((k) => k.id === st.slotSpool[i]); return <SpoolIcon color={s?.color ?? slot.color} left={s ? leftOf(s) : 1} size={26} className={s ? '' : 'opacity-50'} />; })()}Filament {i + 1}
            <select className={`${inp} !w-44`} value={st.slotSpool[i] ?? ''} data-testid={`slot-${i}`} onChange={(e) => st.assign(i, e.target.value || null)}>
              <option value="">No spool</option>
              {st.spools.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        ))}
      </div>
      {r && total > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-2" data-testid="current-slice">
          <span className="min-w-0">Current slice: <b>{r.fileName}</b>, <span className="tabular-nums">{g(total)}</span></span>
          {isLogged(r) ? <span className="text-ok">Logged</span> : <Button className={small} icon={false} data-testid="log-slice" onClick={() => st.deduct(r, 'by hand')}>Log as printed</Button>}
        </div>
      )}
    </section>
  );
}

function SpoolCard({ s, material, onEdit, onLog }: { s: Spool; material: string; onEdit: () => void; onLog: (d: PrintDraft) => void }) {
  const st = useSpools();
  const log = st.log.filter((e) => e.spool === s.id).sort((a, b) => b.at - a.at);
  const used = log.reduce((a, e) => a + e.grams, 0);
  // filament gone that no logged print explains: used before tracking, or corrected by weighing
  const other = s.total - s.remaining + (s.over ?? 0) - used;
  const [all, setAll] = useState(false);
  const shown = all ? log : log.slice(0, 8);
  const remove = () => {
    if (window.confirm(`Delete "${s.name}"?${log.length ? ` Its log of ${prints(log.length)} is deleted too.` : ''}`)) st.remove(s.id);
  };
  const removePrint = (e: UsageEntry) => {
    if (window.confirm(`Delete "${usageFile(e)}" from the log? ${g(e.grams)} goes back on the spool.`)) st.removeUse(e.id);
  };
  return (
    <article className="flex flex-col gap-4 self-start rounded-xl border border-line bg-surface p-5 text-[13px] xl:sticky xl:top-0" data-testid="spool-card" data-spool={s.id}>
      <div className="flex items-center gap-3">
        <SpoolIcon color={s.color} left={leftOf(s)} label={material} size={124} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-[19px] font-extrabold leading-tight [overflow-wrap:anywhere]">{s.name}</h2>
          <div className="mt-0.5 text-muted">{[s.brand, material, s.colorName].filter(Boolean).join(', ')}</div>
          <div className="-ml-2 mt-1 flex items-center">
            <Button variant="ghost" className={small} aria-label={`Edit ${s.name}`} onClick={onEdit}>Edit</Button>
            <Button variant="ghost" className={`${small} hover:!text-err`} aria-label={`Delete ${s.name}`} onClick={remove}>Delete</Button>
          </div>
        </div>
      </div>
      <div>
        <div className="mb-1 flex items-baseline justify-between gap-2">
          <span><b className="mr-0.5 text-[28px] leading-none tabular-nums" data-testid="spool-remaining">{g(s.remaining)}</b> <span className="text-muted">left of {g(s.total)}</span> <LevelBadge s={s} lowAt={st.lowAt} /></span>
          <b className="text-[15px] tabular-nums" data-testid="spool-percent">{Math.round(pctOf(s))}%</b>
        </div>
        <Bar s={s} lowAt={st.lowAt} />
        {(s.over ?? 0) > 0.5 && <p className="m-0 mt-1 text-warn">The log uses {g(s.over!)} more than this spool held. Check the logged weights, or weigh the spool and edit what is left.</p>}
      </div>
      <div className="border-t border-line pt-2">
        <div className="flex items-center justify-between gap-2">
          <b data-testid="log-title">{log.length ? `Printed with it: ${prints(log.length)}, ${g(used)}` : 'Nothing printed with it yet'}</b>
          <Button className={small} icon="plus" data-testid="log-print" onClick={() => onLog({ spool: s.id })}>Log a print</Button>
        </div>
        {shown.length > 0 && (
          <table className="mt-1.5 w-full table-fixed">
            <colgroup><col /><col className="w-16" /><col className="w-28" /><col className="w-[72px]" /></colgroup>
            <thead className="sr-only"><tr><th>File</th><th>Filament used</th><th>Date</th><th>Actions</th></tr></thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id} className="border-t border-line first:border-t-0" data-testid="log-row">
                  <td className="truncate py-1 pr-2" title={e.via ? `${usageFile(e)} (${e.via})` : e.job}>{usageFile(e)}</td>
                  <td className="py-1 text-right text-[13px] tabular-nums">{g(e.grams)}</td>
                  <td className="py-1 text-right text-[12.5px] text-muted">{date(e.at)}</td>
                  <td className="py-1 text-right">
                    <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-ui-sm text-muted hover:bg-surface-3 hover:text-ink" aria-label={`Edit ${usageFile(e)}`} title="Edit" onClick={() => onLog({ entry: e })}><Ico name="edit" size={14} /></button>
                    <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-ui-sm text-muted hover:bg-surface-3 hover:text-err" aria-label={`Delete ${usageFile(e)} from the log`} title="Delete and give the filament back" onClick={() => removePrint(e)}><Ico name="delete" size={14} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {log.length > 8 && <Button variant="ghost" icon={false} className={`${small} mt-1`} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${log.length}`}</Button>}
        {other > 0.5 && <p className="m-0 mt-1 text-[12.5px] text-muted">Plus {g(other)} used before logging or corrected by hand.</p>}
      </div>
    </article>
  );
}

export default function FilamentWorkspace() {
  const st = useSpools();
  const materials = useSlicerStore().allMaterials();
  const hasSlice = useSlicerStore((s) => !!s.result);
  const [form, setForm] = useState<{ kind: 'spool'; spool: Spool | null } | { kind: 'print'; draft: PrintDraft } | null>(null);
  const [picked, setPicked] = useState<string>();
  const [show, setShow] = useState<Show>('all');
  const [p2s, setP2s] = useState<P2SPrint[]>([]);
  useEffect(() => {
    if (IS_WEB) return;
    let alive = true;
    const read = () => fetchP2SPrints().then((h) => { if (alive) setP2s(h); }, () => { /* no P2S set up, or the app's server is closing */ });
    void read();
    const id = window.setInterval(() => void read(), 30000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);
  // the form sits at the top: bring it into view when it was opened from a card further down
  useEffect(() => { if (form) document.getElementById('filament-form')?.scrollIntoView({ block: 'nearest' }); }, [form]);
  const materialName = (id: string) => materials.find((m) => m.id === id)?.name ?? id;
  const spools = [...st.spools].sort((a, b) => materialName(a.material).localeCompare(materialName(b.material)) || a.name.localeCompare(b.name));
  const openPrint = (draft: PrintDraft) => setForm({ kind: 'print', draft });
  /** Closes the form and opens the spool it changed, so the change is in view. */
  const saved = (id?: string) => { if (id) { setPicked(id); setShow('all'); } setForm(null); };
  const matches = spools.filter((s) => show === 'all' || stockLevel(s, st.lowAt) === show);
  const shown = matches.length ? matches : spools; // the last low spool was refilled: back to all
  const open = shown.find((s) => s.id === picked) ?? shown[0];
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page" data-testid="filament-workspace">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2.5">
        <Button variant="primary" className="!min-h-8" onClick={() => setForm({ kind: 'spool', spool: null })} data-testid="filament-add">Add spool</Button>
        <Button className="!min-h-8" icon="note" disabled={!st.spools.length} title={st.spools.length ? undefined : 'Add a spool first'} onClick={() => openPrint({})} data-testid="filament-log">Log a print</Button>
        <div className="flex-1" />
        {!hasSlice && <Button variant="ghost" icon="slicetab" className="!min-h-8 text-xs" onClick={() => useAppStore.getState().setWorkspace('slice')}>Open the slicer</Button>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-5">
          {form && (
            <div id="filament-form">
              {form.kind === 'spool' && <SpoolForm key={form.spool?.id ?? 'new'} spool={form.spool} onDone={saved} />}
              {form.kind === 'print' && <PrintForm key={`${form.draft.spool}|${form.draft.entry?.id}|${form.draft.p2s?.ended}`} draft={form.draft} onDone={saved} />}
            </div>
          )}
          {!spools.length && !form && (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-line bg-surface/60 p-8 text-center">
              <span className="flex gap-2"><SpoolIcon color="#1f6fd6" left={0.9} label="PLA+" size={112} /><SpoolIcon color="#f27a1a" left={0.6} label="PETG" size={112} /><SpoolIcon color="#f4f4f2" left={0.25} label="ABS" size={112} /></span>
              <b className="mt-3 text-base text-ink">Put your first spool on the shelf</b>
              <p className="mx-auto my-1.5 max-w-xl text-[13px] text-muted">Each print you export, send or log takes its filament off the spool, so you always see what is left and what was printed with it.</p>
              <Button variant="primary" className="mt-2 !min-h-8" onClick={() => setForm({ kind: 'spool', spool: null })}>Add spool</Button>
            </div>
          )}
          <ToLog p2s={p2s} onLog={openPrint} />
          {open && (
            <>
              <Overview show={matches.length ? show : 'all'} onShow={setShow} />
              <div className="grid grid-cols-[minmax(0,1fr)_430px] gap-8 max-xl:grid-cols-1">
                <Rack spools={shown} materialName={materialName} selected={open.id} onSelect={setPicked} />
                <SpoolCard key={open.id} s={open} material={materialName(open.material)} onEdit={() => setForm({ kind: 'spool', spool: open })} onLog={openPrint} />
              </div>
            </>
          )}
          {open && <SliceLink />}
        </div>
      </div>
    </div>
  );
}
