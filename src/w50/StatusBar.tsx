import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { useSlicerStore } from '../slicer/store';
import type { Status } from './W50Panel';
import { ACTIVE, btn, clock } from './Monitor';

type Temps = NonNullable<Status['temps']>;
interface Live { st: Status | null; trend: Partial<Record<keyof Temps, string>>; past: Array<{ at: number; t: Temps }>; at: number }
export const useW50 = create<Live>()(() => ({ st: null, trend: {}, past: [], at: 0 }));

/** Stores a status reading; arrows compare with the reading about 10 seconds earlier. */
export function pushStatus(st: Status) {
  const now = Date.now();
  const old = useW50.getState().past.filter((p) => now - p.at < 20_000);
  if (!st.ok || !st.temps) return useW50.setState({ st, trend: {}, past: [], at: now });
  const past = [...old, { at: now, t: st.temps }];
  const ref = past.find((p) => now - p.at <= 12_000) ?? past[0]!;
  const trend: Live['trend'] = {};
  for (const k of ['T0', 'T1', 'B', 'C'] as const) {
    const d = st.temps[k] - ref.t[k];
    trend[k] = d > 1 ? '↑' : d < -1 ? '↓' : '';
  }
  useW50.setState({ st, trend, past, at: now });
}

/** The printer's state in plain words, with a colour. */
export function describe(st: Status | null): { text: string; color: string } {
  if (!st) return { text: 'Connecting…', color: '#8b8b93' };
  if (!st.ok) return { text: 'Not connected', color: '#e5484d' };
  switch (st.state) {
    case 'Idle': return { text: 'Ready to print', color: '#30a46c' };
    case 'Printing': return { text: (st.progress ?? 0) > 0 ? 'Printing' : 'Starting (heating, homing or first moves)', color: '#3d9bff' };
    case 'Paused': return { text: 'Paused', color: '#f5a524' };
    case 'PrintFinished': return { text: 'Finished: clear the bed and confirm on the screen', color: '#f5a524' };
    case 'Dirty': return { text: 'Clear the bed and confirm on the screen', color: '#f5a524' };
    case 'Busy': return { text: 'Busy with a task on its screen', color: '#f5a524' };
    case 'Halted': return { text: 'Error: look at the printer', color: '#e5484d' };
    case 'Off': case 'Initializing': return { text: 'Starting up', color: '#8b8b93' };
    case 'Updating': return { text: 'Updating firmware: do not switch off', color: '#e5484d' };
    default: return { text: st.state ?? 'Unknown', color: '#8b8b93' };
  }
}

/** Always-visible printer status under the toolbar, on every tab (hidden if user configured non-W50 printers in Setup Wizard). */
export function W50StatusBar() {
  const { st, trend, at } = useW50();
  const isW50Selected = useSlicerStore((s) => s.printerId === 'bcn3d-w50');
  const [showPref, setShowPref] = useState(() => {
    try { return localStorage.getItem('mesh-studio:show-w50') !== '0'; } catch { return true; }
  });
  useEffect(() => {
    const sync = () => {
      try { setShowPref(localStorage.getItem('mesh-studio:show-w50') !== '0'); } catch { setShowPref(true); }
    };
    window.addEventListener('ms:w50-bar-changed', sync);
    return () => window.removeEventListener('ms:w50-bar-changed', sync);
  }, []);
  if (!showPref && !isW50Selected) return null;
  const d = describe(st);
  const active = !!st?.ok && ACTIVE.includes(st.state ?? '');
  const pct = Math.max(0, Math.min(100, Math.round(st?.progress ?? 0)));
  return (
    <div data-testid="w50-bar" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-surface px-3 py-1.5 text-[12.5px]">
      <span className="flex items-center gap-2" role="status">
        <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />
        <b>Epsilon W50: {d.text}</b>
      </span>
      {st?.ok && st.temps && (
        <span className="flex flex-wrap gap-x-3">
          {([['Left', 'T0'], ['Right', 'T1'], ['Bed', 'B'], ['Chamber', 'C']] as const).map(([label, k]) => {
            const hot = k !== 'C' && st.temps![k] >= 50;
            return <span key={k} title={hot ? 'Hot: do not touch' : undefined}><span className="text-muted">{label}</span> <b className={hot ? 'text-[#f5a524]' : ''}>{st.temps![k].toFixed(0)}°{trend[k]}</b></span>;
          })}
        </span>
      )}
      {active && (
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate" title={st.file}>{st.file}</span>
          <span className="h-2 w-28 shrink-0 overflow-hidden rounded-full bg-surface-3"><span className="block h-full bg-accent" style={{ width: `${pct}%` }} /></span>
          <b className="shrink-0">{pct}% · {clock(st.remaining)} left</b>
        </span>
      )}
      <span className="ml-auto flex items-center gap-2">
        {at > 0 && <span className="text-muted">Updated {new Date(at).toLocaleTimeString()}</span>}
        <button className={btn} data-testid="w50-bar-setup" onClick={() => window.dispatchEvent(new Event('w50:setup'))}>Printer setup</button>
        <button className={btn} data-testid="w50-bar-open" onClick={() => window.dispatchEvent(new Event('w50:show'))}>{active ? 'Controls' : 'Open panel'}</button>
      </span>
    </div>
  );
}
