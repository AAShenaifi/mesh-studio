// While a GRBL program is streaming, keeps Pause and STOP on screen in every workspace, so closing the
// machine dialog or switching away from CAM never leaves a running machine without an on-screen stop.
import { create } from 'zustand';
import { pause, resume, stopStream, useGrbl } from './grbl';

/** True while the machine dialog is open: it has its own STOP, and its modal overlay blocks this bar. */
export const useMachinePanel = create<{ open: boolean }>()(() => ({ open: false }));

export function MachineRunBar() {
  const s = useGrbl((g) => g.stream);
  const panelOpen = useMachinePanel((p) => p.open);
  if (!s || panelOpen) return null;
  return (
    <div role="region" aria-label="Machine running" data-testid="machine-runbar" className="fixed bottom-9 left-1/2 z-[60] flex -translate-x-1/2 items-center gap-2 rounded-ui border border-err/50 bg-surface px-3 py-1.5 text-[12.5px] shadow-lg">
      <span className="font-bold text-ink">{s.paused ? 'Machine paused' : 'Machine running'}</span>
      <span className="text-muted">{s.name}: line {s.done} of {s.lines.length}</span>
      <button type="button" className="rounded-ui-sm border border-line bg-surface-2 px-2 py-0.5 font-bold" onClick={() => { try { void (s.paused ? resume() : pause()).catch((e: unknown) => useGrbl.setState({ error: String(e) })); } catch (e) { useGrbl.setState({ error: e instanceof Error ? e.message : String(e) }); } }}>{s.paused ? 'Resume' : 'Pause'}</button>
      <button type="button" data-testid="machine-runbar-stop" className="rounded-ui-sm border border-err bg-err/16 px-3 py-0.5 font-extrabold text-err-ink" onClick={() => stopStream('Stopped by you. Unlock ($X) before moving on.')}>STOP</button>
    </div>
  );
}
