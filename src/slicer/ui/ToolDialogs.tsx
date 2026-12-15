// Calibration prints, purge volumes and the plate as text.
import { useMemo, useState } from 'react';
import { Button } from '../../ui/primitives';
import { useSceneStore } from '../../store/useSceneStore';
import { addCalibration, applyCalibration, calDefaults, calProblem, CALS, calValues, currentValues, type CalKind } from '../calibration';
import { estimateFlush } from '../flush';
import { applyPlateText, plateText, readPlateText } from '../plateText';
import { useSlicerStore } from '../store';
import { useSliceDialogs } from './dialogs';
import { Shell } from './SliceDialogs';

const inp = 'rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px]';
const Num = ({ label, v, on, unit, testid }: { label: string; v: number; on: (v: number) => void; unit: string; testid?: string }) => (
  <label className="flex flex-col gap-0.5 text-[12px] font-semibold text-muted">
    {label} ({unit})
    <input data-testid={testid} type="number" step="any" className={`${inp} w-28 font-mono`} value={Number.isFinite(v) ? v : ''} onChange={(e) => on(e.target.valueAsNumber)} />
  </label>
);
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function CalibrationDialog() {
  const close = useSliceDialogs((s) => s.close);
  const objects = useSceneStore((s) => s.objects);
  const on = objects.find((o) => o.slice?.calibration);
  const [k, setK] = useState<CalKind>((on?.slice?.calibration?.kind as CalKind) ?? 'temp');
  const [v, setV] = useState<[number, number, number]>(() => calDefaults(k));
  const [best, setBest] = useState(NaN);
  const [msg, setMsg] = useState('');
  const pick = (x: CalKind) => { setK(x); setV(calDefaults(x)); setBest(NaN); setMsg(''); };
  const c = CALS[k];
  const problem = calProblem(k, ...v);
  const values = k === 'fit' ? [] : calValues(...v);
  const now = currentValues();
  const others = objects.filter((o) => o.visible).length;
  const flow = k === 'speed' ? Math.max(v[0], v[1]) * now.line * now.layer : 0;
  const printed = objects.find((o) => o.slice?.calibration?.kind === k)?.slice?.calibration?.values ?? [];
  const choose = printed.length ? printed : values;
  return (
    <Shell title="Calibration prints" testid="calibration-dialog">
      <div className="grid grid-cols-5 gap-1" role="tablist" aria-label="Calibration print">
        {(Object.keys(CALS) as CalKind[]).map((x) => <button key={x} type="button" role="tab" aria-selected={k === x} data-testid={`cal-${x}`} onClick={() => pick(x)} className={`rounded-md border px-1 py-1.5 text-[12px] font-bold ${k === x ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink'}`}>{CALS[x].label}</button>)}
      </div>
      <p className="mb-2 mt-3 text-[13px]">{c.why}</p>
      {k !== 'fit' && (
        <div className="flex gap-3">
          <Num label={c.from} unit={c.unit} v={v[0]} on={(x) => setV([x, v[1], v[2]])} testid="cal-from" />
          <Num label={c.to} unit={c.unit} v={v[1]} on={(x) => setV([v[0], x, v[2]])} testid="cal-to" />
          <Num label="Step" unit={c.unit} v={v[2]} on={(x) => setV([v[0], v[1], x])} testid="cal-step" />
        </div>
      )}
      {problem ? <p role="alert" className="mb-0 mt-2 text-[12.5px] text-err" data-testid="cal-problem">{problem}</p>
        : values.length > 0 && <p className="mb-0 mt-2 text-[12.5px] text-muted" data-testid="cal-values">{k === 'retract' ? 'Floor number = value: ' : 'Values: '}{values.map((x, i) => (k === 'retract' ? `${i + 1} = ${x}` : x)).join(' · ')} {c.unit}</p>}
      {k === 'speed' && flow > now.maxFlow && <p className="mb-0 mt-1 text-[12.5px] text-warn">The fastest floor needs {flow.toFixed(1)} mm³/s. This filament and printer are set to {now.maxFlow} mm³/s, so the upper floors will probably fail. Watch the print.</p>}
      {k !== 'fit' && others > 0 && <p className="mb-0 mt-1 text-[12.5px] text-warn">There {others === 1 ? 'is 1 object' : `are ${others} objects`} on the plate. {k === 'flow' ? 'Move or remove them so that nothing overlaps.' : 'A tower changes the whole plate, so print it alone.'}</p>}
      <div className="mt-2 flex gap-2">
        <Button variant="primary" data-testid="cal-add" disabled={!!problem} onClick={() => { const e = addCalibration(k, ...v); if (e) setMsg(e); else close(); }}>Add to the plate</Button>
      </div>
      <h4 className="mb-1 mt-4 text-[13px] font-extrabold">After printing</h4>
      <p className="m-0 text-[13px]">{c.look}</p>
      {k !== 'fit' && (
        <div className="mt-2 flex items-end gap-2">
          <label className="flex flex-col gap-0.5 text-[12px] font-semibold text-muted">
            Best value ({c.unit})
            <select data-testid="cal-best" className={`${inp} w-36`} value={Number.isFinite(best) ? String(best) : ''} onChange={(e) => setBest(e.target.value === '' ? NaN : Number(e.target.value))}>
              <option value="">Choose…</option>
              {choose.map((x, i) => <option key={x} value={x}>{k === 'retract' ? `Floor ${i + 1}: ${x}` : x}</option>)}
            </select>
          </label>
          <Button data-testid="cal-use" disabled={!Number.isFinite(best)} onClick={() => { try { setMsg(applyCalibration(k, best)); } catch (e) { setMsg(err(e)); } }}>Use this value</Button>
        </div>
      )}
      {k !== 'fit' && <p className="mb-0 mt-1 text-[12px] text-faint">Now: {now[k]} {c.unit}</p>}
      {msg && <p role="status" className="mb-0 mt-2 text-[12.5px] font-semibold" data-testid="cal-msg">{msg}</p>}
    </Shell>
  );
}

export function FlushDialog() {
  const s = useSlicerStore();
  const printer = s.printer();
  const f = s.extras.flush;
  const slots = s.slots.slice(0, Math.max(printer.toolheads, printer.mm && s.changer ? printer.mm.slots * printer.mm.maxUnits : 1));
  const set = (matrix: number[][]) => s.setExtras({ flush: { ...f, matrix } });
  const value = (i: number, j: number) => f.matrix[i]?.[j];
  const put = (i: number, j: number, v: number) => set(slots.map((_, a) => slots.map((_, b) => (a === i && b === j ? v : value(a, b) ?? (a === b ? 0 : 140)))));
  return (
    <Shell title="Purge volumes (mm³)" testid="flush-dialog" footer={<><Button onClick={() => s.setExtras({ flush: { ...f, matrix: [], multiplier: 1 } })}>Use the default</Button><Button variant="primary" data-testid="flush-auto" onClick={() => set(estimateFlush(slots.map((x) => x.color)))}>Estimate from the colours</Button></>}>
      <p className="m-0 mb-2 text-[13px]">{printer.toolChange ? 'Filament flushed at each change, by pair.' : 'Filament purged into the prime tower. The tower keeps one amount per filament: the largest in its column.'}</p>
      <table className="border-collapse text-[12.5px]">
        <thead><tr><th className="p-1 text-left text-muted">From \ to</th>{slots.map((x, j) => <th key={j} className="p-1"><span className="inline-block h-4 w-4 rounded border border-line-strong" style={{ background: x.color }} /> {j + 1}</th>)}</tr></thead>
        <tbody>
          {slots.map((x, i) => (
            <tr key={i}>
              <th className="p-1 text-left"><span className="inline-block h-4 w-4 rounded border border-line-strong" style={{ background: x.color }} /> {i + 1}</th>
              {slots.map((_, j) => <td key={j} className="p-0.5">{i === j ? <span className="text-faint">–</span> : <input type="number" min={0} max={900} step={10} aria-label={`From ${i + 1} to ${j + 1}`} className={`${inp} w-20 text-right font-mono`} placeholder="default" value={value(i, j) ?? ''} onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) put(i, j, Math.max(0, Math.min(900, v))); }} />}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <label className="mt-2 flex items-center gap-2 text-[12.5px]">Multiply by <input type="number" min={0.1} max={3} step={0.1} className={`${inp} w-20 font-mono`} value={f.multiplier} onChange={(e) => { const v = e.target.valueAsNumber; if (v >= 0.1 && v <= 3) s.setExtras({ flush: { ...f, multiplier: v } }); }} /></label>
      <p className="mb-0 mt-2 text-[12px] text-faint">Estimates are a starting point. Raise a pair when the old colour still shows.</p>
    </Shell>
  );
}

export function SceneTextDialog() {
  const close = useSliceDialogs((s) => s.close);
  const [text, setText] = useState(plateText);
  const [msg, setMsg] = useState('');
  const state = useMemo(() => { try { return { changes: readPlateText(text).changes, bad: '' }; } catch (e) { return { changes: [] as string[], bad: err(e) }; } }, [text]);
  return (
    <Shell wide title="Plate as text" testid="scene-dialog" footer={<>
      <Button onClick={() => { void navigator.clipboard.writeText(text).then(() => setMsg('Copied.'), () => setMsg('Copying was not allowed. Select the text and press Ctrl+C.')); }}>Copy</Button>
      <Button onClick={() => setText(plateText())}>Start again</Button>
      <Button variant="primary" data-testid="scene-apply" disabled={!!state.bad || !state.changes.length} onClick={() => { try { applyPlateText(text); close(); } catch (e) { setMsg(err(e)); } }}>Apply</Button>
    </>}>
      <p className="m-0 mb-2 text-[13px]">Position and size in mm, rotation in degrees. Object changes can be undone in the Model tab, process changes with undo here. Objects you leave out stay as they are.</p>
      <textarea aria-label="Plate as text" data-testid="scene-text" spellCheck={false} rows={20} className={`${inp} w-full font-mono !text-[12px]`} value={text} onChange={(e) => setText(e.target.value)} />
      {state.bad ? <p role="alert" className="mb-0 mt-1 text-[12.5px] text-err" data-testid="scene-bad">{state.bad}</p> : <p className="mb-0 mt-1 text-[12.5px] text-muted" data-testid="scene-changes">{state.changes.length ? `Will change ${state.changes.join('; ')}.` : 'No changes yet.'}</p>}
      {msg && <p role="status" className="mb-0 mt-1 text-[12.5px]">{msg}</p>}
    </Shell>
  );
}
