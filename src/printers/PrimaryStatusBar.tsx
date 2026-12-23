// The bar under the toolbar for the primary saved printer (chosen with "Make primary" on its card
// in the Printers tab). It replaces the W50 bar while a primary printer is set.
import { useEffect, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import { useConnections, type PrinterConnection } from '../slicer/printers/connections';
import { fetchStatus, type PrinterStatus } from '../slicer/printers/monitor';

const btn = 'rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[12px] text-ink hover:border-accent-hi';

function look(st: PrinterStatus | null, offline: boolean): { text: string; color: string } {
  if (offline) return { text: 'Not connected', color: '#e5484d' };
  if (!st) return { text: 'Connecting…', color: '#8b8b93' };
  const s = st.state || 'Unknown';
  if (/pause/i.test(s)) return { text: 'Paused', color: '#f5a524' };
  if (/print|run|prepare/i.test(s)) return { text: 'Printing', color: '#3d9bff' };
  if (/fail|error/i.test(s)) return { text: 'Last print failed or was stopped', color: '#f5a524' };
  if (/finish/i.test(s)) return { text: 'Finished', color: '#30a46c' };
  if (/idle|ready|standby/i.test(s)) return { text: 'Ready to print', color: '#30a46c' };
  return { text: s, color: '#30a46c' };
}

function Bar({ c }: { c: PrinterConnection }) {
  const [st, setSt] = useState<PrinterStatus | null>(null);
  const [offline, setOffline] = useState(false);
  const [at, setAt] = useState(0);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const s = await fetchStatus(c);
        if (alive) { setSt(s); setOffline(false); setAt(Date.now()); }
      } catch {
        if (alive) { setOffline(true); setAt(Date.now()); }
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 5000);
    return () => { alive = false; window.clearInterval(id); };
  }, [c]);
  const d = look(st, offline);
  const printing = !offline && !!st && /print|run|prepare|pause/i.test(st.state);
  const pct = Math.max(0, Math.min(100, Math.round((st?.progress ?? 0) * 100)));
  const hot = (v?: number) => (v ?? 0) >= 50;
  return (
    <div data-testid="primary-printer-bar" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-surface px-3 py-1.5 text-[12.5px]">
      <span className="flex items-center gap-2" role="status">
        <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />
        <b>{c.name}: {d.text}</b>
      </span>
      {!offline && st && (
        <span className="flex flex-wrap gap-x-3">
          {st.nozzle != null && <span title={hot(st.nozzle) ? 'Hot: do not touch' : undefined}><span className="text-muted">Nozzle</span> <b className={hot(st.nozzle) ? 'text-[#f5a524]' : ''}>{st.nozzle.toFixed(0)}°</b></span>}
          {st.bed != null && <span title={hot(st.bed) ? 'Hot: do not touch' : undefined}><span className="text-muted">Bed</span> <b className={hot(st.bed) ? 'text-[#f5a524]' : ''}>{st.bed.toFixed(0)}°</b></span>}
          {st.ams && st.ams.length > 0 && <span><span className="text-muted">AMS</span> <b>{st.ams.length} trays</b></span>}
        </span>
      )}
      {printing && (
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {st?.file && <span className="truncate" title={st.file}>{st.file}</span>}
          <span className="h-2 w-28 shrink-0 overflow-hidden rounded-full bg-surface-3"><span className="block h-full bg-accent" style={{ width: `${pct}%` }} /></span>
          <b className="shrink-0">{pct}%{st?.remaining ? ` · ${Math.round(st.remaining / 60)} min left` : ''}</b>
        </span>
      )}
      <span className="ml-auto flex items-center gap-2">
        {at > 0 && <span className="text-muted">Updated {new Date(at).toLocaleTimeString()}</span>}
        <button className={btn} data-testid="primary-bar-open" onClick={() => useAppStore.getState().setWorkspace('printers')}>Open Printers</button>
      </span>
    </div>
  );
}

export function PrimaryStatusBar() {
  const c = useConnections((s) => s.list.find((x) => x.id === s.primaryId) ?? null);
  return c ? <Bar c={c} /> : null;
}
