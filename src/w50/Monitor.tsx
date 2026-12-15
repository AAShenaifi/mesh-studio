import { useState } from 'react';
import type { Status } from './W50Panel';

export const btn = 'rounded-ui-sm border border-line bg-surface-2 px-2.5 py-1.5 text-[12.5px] font-semibold hover:bg-surface-3 disabled:opacity-45';
export const primary = 'rounded-[8px] bg-accent px-3 py-2.5 text-[14px] font-extrabold text-white hover:opacity-90 disabled:opacity-45';
/** Printer states with a job in progress. */
export const ACTIVE = ['Printing', 'Paused'];
export const clock =(s = 0) => [Math.floor(s / 3600), Math.floor((s % 3600) / 60), Math.floor(s % 60)].map((n) => String(n).padStart(2, '0')).join(':');

type Action = 'cancel' | 'pause' | 'resume';
async function action(a: Action): Promise<string> {
  try {
    const r = await fetch('/w50/action', { method: 'POST', headers: { 'X-W50': '1' }, body: JSON.stringify({ action: a }) });
    const j = (await r.json()) as { ok: boolean; errors: string[] };
    return j.ok ? `${a === 'cancel' ? 'Stop' : a === 'pause' ? 'Pause' : 'Resume'} sent. Check the printer.` : j.errors.join(' ');
  } catch {
    return "The local server did not answer. Use the printer's screen.";
  }
}

/** The live printing page: what BCN3D's own page shows, with stop, pause and resume. */
export function Monitor({ st, onMsg }: { st: Status; onMsg: (m: string) => void }) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = async (a: Action) => {
    setAsk(false);
    setBusy(true);
    onMsg(await action(a));
    setBusy(false);
  };
  const pct = Math.max(0, Math.min(100, st.progress ?? 0));
  return (
    <div className="flex flex-col gap-2" data-testid="w50-monitor">
      <div className="flex items-end justify-between">
        <span className="text-[22px] font-extrabold">{clock(st.remaining)}</span>
        <span className="text-[28px] font-light">{Math.round(pct)}%</span>
      </div>
      <div className="truncate" title={st.file}>{st.file}</div>
      <div className="h-2.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Print progress">
        <div className="h-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
      </div>
      <div className="flex gap-2">
        {ask ? (
          <>
            <button className={`${btn} flex-1`} data-testid="w50-stop-yes" onClick={() => void act('cancel')}>Yes, stop the print</button>
            <button className={`${btn} flex-1`} onClick={() => setAsk(false)}>Keep printing</button>
          </>
        ) : (
          <>
            <button className={`${btn} flex-1`} data-testid="w50-stop" disabled={busy} onClick={() => setAsk(true)}>Stop</button>
            {st.state === 'Paused'
              ? <button className={`${btn} flex-1`} data-testid="w50-resume" disabled={busy} onClick={() => void act('resume')}>Resume</button>
              : <button className={`${btn} flex-1`} data-testid="w50-pause" disabled={busy} onClick={() => void act('pause')}>Pause</button>}
          </>
        )}
      </div>
      <div className="text-muted">In an emergency use the printer's power switch.</div>
    </div>
  );
}
