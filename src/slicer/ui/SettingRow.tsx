import { useEffect, useState } from 'react';
import { SwitchInput } from '../../ui/primitives';
import { SETTINGS } from '../settings/defs';
import { pyStr, type PyValue } from '../settings/pyexpr';
import type { SettingStack } from '../settings/stack';
import { useSlicerStore } from '../store';

const SOURCE_STYLE: Record<string, string> = {
  user: 'bg-accent text-white',
  process: 'bg-surface-3 text-muted',
  material: 'bg-[#2c4a3a] text-[#bfe8cf]',
  printer: 'bg-[#2d3a52] text-[#c4d6ff]',
  default: 'bg-transparent text-faint',
};

function NumberField({ value, onCommit, unit, int }: { value: number; onCommit: (v: number) => void; unit?: string; int?: boolean }) {
  const fmt = (v: number) => (int ? String(Math.round(v)) : String(Number(v.toFixed(4))));
  const [draft, setDraft] = useState(fmt(value));
  useEffect(() => setDraft(fmt(value)), [value]);
  const commit = () => {
    const n = Number(draft.replace(',', '.'));
    if (draft.trim() === '' || !Number.isFinite(n)) return setDraft(fmt(value));
    if (n !== value) onCommit(int ? Math.round(n) : n);
  };
  return (
    <span className="inline-flex items-center gap-1">
      <input
        type="text"
        inputMode="decimal"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        className="w-[76px] rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-right font-mono text-[12px] outline-none focus:border-accent-hi"
      />
      {unit && <span className="w-9 text-[11px] text-faint">{unit}</span>}
    </span>
  );
}

/** One editable setting with its source badge and reset. */
export function SettingRow({ k, stack, ext = -1, compact }: { k: string; stack: SettingStack; ext?: number; compact?: boolean }) {
  const def = SETTINGS.get(k);
  const setUser = useSlicerStore((s) => s.setUser);
  const isUser = useSlicerStore((s) => k in s.user);
  if (!def) return null;
  const ctx = def.settable_per_extruder ? Math.max(0, ext) : -1;
  const v = stack.get(ctx, k);
  const enabled = stack.enabled(ctx, k);
  const issue = stack.check(ctx, k);
  const src = stack.source(ctx, k);
  const set = (x: PyValue) => setUser(k, x as never);
  let control: React.ReactNode;
  if (def.type === 'bool') control = <SwitchInput checked={!!v} onChange={(x) => set(x)} label={def.label} />;
  else if (def.type === 'enum' && def.options)
    control = (
      <select value={String(v)} onChange={(e) => set(e.target.value)} className="max-w-[150px] rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px]">
        {Object.entries(def.options).map(([val, label]) => (
          <option key={val} value={val}>{label}</option>
        ))}
      </select>
    );
  else if (def.type === 'float' || def.type === 'int') control = <NumberField value={Number(v)} unit={def.unit} int={def.type === 'int'} onCommit={(x) => set(x)} />;
  else if (def.type === 'extruder' || def.type === 'optional_extruder')
    control = (
      <select value={String(v)} onChange={(e) => set(e.target.value)} className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px]">
        {def.type === 'optional_extruder' && <option value="-1">Not overridden</option>}
        {Array.from({ length: Math.max(1, stack.extruderCount) }, (_, i) => (
          <option key={i} value={String(i)}>Filament {i + 1}</option>
        ))}
      </select>
    );
  else if (def.type === 'str' && /gcode|code$/.test(k))
    control = (
      <textarea
        defaultValue={String(v)}
        onBlur={(e) => e.target.value !== String(v) && set(e.target.value)}
        spellCheck={false}
        className="h-28 w-full rounded-md border border-line bg-page p-1.5 font-mono text-[11px]"
      />
    );
  else control = <input defaultValue={pyStr(v)} onBlur={(e) => e.target.value !== pyStr(v) && set(e.target.value)} className="w-[150px] rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[12px]" />;
  const wide = def.type === 'str' && /gcode|code$/.test(k);
  return (
    <div className={`py-1 ${enabled ? '' : 'opacity-45'}`} data-setting={k} title={def.description}>
      <div className={wide ? 'flex flex-col gap-1' : 'flex items-center justify-between gap-2'}>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12.5px] font-semibold text-ink">{def.label}</span>
          {!compact && <span className="block truncate text-[10.5px] text-faint">{k}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {control}
          <span className={`rounded px-1 text-[9.5px] font-bold uppercase ${SOURCE_STYLE[src]}`} title={`Value comes from: ${src}`}>
            {src === 'default' ? '' : src[0]}
          </span>
          {isUser && (
            <button type="button" aria-label={`Reset ${def.label}`} title="Reset to the profile value" onClick={() => setUser(k, undefined)} className="text-[13px] text-muted hover:text-ink">
              ↺
            </button>
          )}
        </span>
      </div>
      {issue && <p className={`m-0 text-[11px] ${issue.level === 'error' ? 'text-err' : 'text-warn'}`}>{def.label} is {issue.msg}</p>}
    </div>
  );
}
