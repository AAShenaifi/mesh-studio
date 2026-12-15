// NLA editor: animation clips (strips) of the active object on tracks, blended from bottom to top.
import { useRef, useState } from 'react';
import { Ico } from '../../ui/Ico';
import { NumberInput } from '../../ui/primitives';
import { stripEnd, stripLength } from '../fcurve';
import { addStrip, bakeNla, deleteAction, duplicateStrip, editStrip, finishEdit, pushDown, removeStrip, renameAction, setNla, setStrip } from '../nlaActions';
import { setFrame } from '../anim';
import { timelineOf, useStudio } from '../store';
import { useAnimUI } from './GraphEditor';
import type { NlaStrip } from '../ext/types';

const cx = (...p: Array<string | false | undefined>) => p.filter(Boolean).join(' ');
const sel = 'rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]';
const btn = 'rounded border border-line px-1.5 py-0.5 text-[11.5px] font-bold text-muted hover:text-ink disabled:opacity-40';
const N = ({ label, v, on, min = -1e6, max = 1e6 }: { label: string; v: number; on: (v: number) => void; min?: number; max?: number }) => (
  <label className="flex items-center justify-between gap-1 text-[11.5px] text-muted">{label}<span className="w-[62px]"><NumberInput compact value={v} min={min} max={max} label={label} onCommit={on} /></span></label>
);

export function NlaEditor() {
  const o = useStudio((s) => s.doc.objects.find((x) => x.id === s.active));
  const actions = useStudio((s) => s.doc.actions);
  const doc = useStudio((s) => s.doc);
  const tl = timelineOf(doc);
  const [pick, setPick] = useState('');
  const lane = useRef<HTMLDivElement>(null);
  const tracks = o?.nla?.tracks ?? [];
  const all = tracks.flatMap((t) => t.strips);
  const st = all.find((x) => x.id === pick);
  const f0 = Math.min(tl.start, ...all.map((x) => x.start)) - 5, f1 = Math.max(tl.end, ...all.map(stripEnd)) + 5;
  const pct = (f: number) => ((f - f0) / (f1 - f0)) * 100;
  const hasKeys = Object.values(o?.anim ?? {}).some((k) => k.length);
  const tweak = o?.nla?.tweak;
  const drag = (e: React.PointerEvent, x: NlaStrip, edge: boolean) => {
    if (!o || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setPick(x.id);
    const w = lane.current!.clientWidth, x0 = e.clientX, before = useStudio.getState().doc;
    let moved = false;
    const mv = (ev: PointerEvent) => {
      const df = ((ev.clientX - x0) / w) * (f1 - f0);
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true;
      if (edge) setStrip(o.id, x.id, { scale: Math.max(1, Math.round(stripLength(x) + df)) / ((x.actEnd - x.actStart) * x.repeat) }, false);
      else setStrip(o.id, x.id, { start: Math.round(x.start + df) }, false);
    };
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      if (!moved) return;
      const now = useStudio.getState().doc.objects.find((q) => q.id === o.id)?.nla?.tracks.flatMap((t) => t.strips).find((q) => q.id === x.id);
      useStudio.setState({ doc: before });
      if (now) setStrip(o.id, x.id, { start: now.start, scale: now.scale });
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const track = (id: string, p: object, label: string) => o && setNla(o.id, (n) => ({ ...n, tracks: n.tracks.map((t) => (t.id === id ? { ...t, ...p } : t)) }), label);
  const moveTrack = (id: string, d: number) => o && setNla(o.id, (n) => { const t = [...n.tracks], i = t.findIndex((x) => x.id === id), j = i + d; if (j < 0 || j >= t.length) return n; [t[i], t[j]] = [t[j]!, t[i]!]; return { ...n, tracks: t }; }, 'Move track');
  const set = (p: Partial<NlaStrip>) => o && st && setStrip(o.id, st.id, p);
  const act = actions?.find((a) => a.id === st?.action);
  return (
    <section className="flex h-[240px] shrink-0 flex-col border-t border-line bg-surface" data-testid="nla-editor" tabIndex={0} aria-label="NLA editor" onKeyDown={(e) => { if ((e.target as HTMLElement).tagName === 'INPUT') return; if (o && st && (e.key === 'Delete' || e.key === 'x')) { e.preventDefault(); removeStrip(o.id, st.id); } }}>
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-2 py-1">
        <b className="mr-1 text-[12px]">NLA: animation clips</b>
        <button type="button" className={btn} data-testid="nla-push" disabled={!o || !hasKeys || !!tweak} title="Turns this object's keys into a clip on a new track" onClick={() => { const id = o && pushDown(o.id); if (id) setPick(id); }}>Push keys down</button>
        <select className={sel} data-testid="nla-add" aria-label="Add a clip" disabled={!o || !actions?.length || !!tweak} value="" onChange={(e) => { const id = o && addStrip(o.id, e.target.value); if (id) setPick(id); }}>
          <option value="">+ Add clip at frame {tl.frame}</option>
          {actions?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        {tweak ? <button type="button" className="rounded border border-accent bg-accent px-1.5 py-0.5 text-[11.5px] font-bold text-white" data-testid="nla-done" onClick={() => finishEdit(o!.id)}>Finish editing the clip</button> : <button type="button" className={btn} data-testid="nla-bake" disabled={!tracks.length} title="Writes the result as plain keys and removes the tracks" onClick={() => o && bakeNla(o.id)}>Bake to keys</button>}
        {hasKeys && !!tracks.length && !tweak && <span className="text-[11px] text-warn">This object's own keys play over the clips.</span>}
        {tweak && <span className="text-[11px] text-warn">Only this clip's keys play while you edit it.</span>}
        <div className="flex-1" />
        <button type="button" aria-label="Close the NLA editor" className="text-muted hover:text-ink" onClick={() => useAnimUI.setState({ nla: false })}><Ico name="close" size={14} /></button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
          {!tracks.length && <p className="m-0 p-2 text-[12px] text-muted">{o ? 'No clips. Key the object (I), then press "Push keys down".' : 'Select an object.'}</p>}
          {[...tracks].reverse().map((t) => (
            <div key={t.id} className="flex items-center border-b border-line/60" data-testid="nla-track">
              <div className="flex w-[170px] shrink-0 items-center gap-1 px-1">
                <input aria-label="Track name" className="min-w-0 flex-1 bg-transparent text-[12px]" defaultValue={t.name} key={t.name} onBlur={(e) => e.target.value.trim() && e.target.value !== t.name && track(t.id, { name: e.target.value }, 'Rename track')} />
                <button type="button" title={t.mute ? 'Play this track' : 'Mute'} className={t.mute ? 'text-faint' : 'text-ink'} onClick={() => track(t.id, { mute: !t.mute }, 'Mute track')}><Ico name={t.mute ? 'eyeoff' : 'eye'} size={14} /></button>
                <button type="button" title="Only this track" className={cx('text-[11px] font-bold', t.solo ? 'text-accent-hi' : 'text-faint')} onClick={() => track(t.id, { solo: !t.solo }, 'Solo track')}>S</button>
                <button type="button" title="Move up" className="text-muted" onClick={() => moveTrack(t.id, 1)}><Ico name="up" size={12} /></button>
                <button type="button" title="Move down" className="text-muted" onClick={() => moveTrack(t.id, -1)}><Ico name="down" size={12} /></button>
              </div>
              <div ref={lane} className="relative h-7 flex-1 overflow-hidden bg-page">
                {t.strips.map((x) => (
                  <div key={x.id} data-testid="nla-strip" title={`${x.name}: frames ${x.start} to ${stripEnd(x).toFixed(0)}`} onPointerDown={(e) => drag(e, x, false)} onDoubleClick={() => editStrip(o!.id, x.id)} className={cx('absolute top-0.5 flex h-6 cursor-grab items-center overflow-hidden rounded border text-[11px] font-bold', x.id === pick ? 'border-[#ffd27a]' : 'border-black/50', (x.mute || t.mute) && 'opacity-40', tweak?.strip === x.id ? 'bg-ok/70 text-black' : 'bg-accent/70 text-white')} style={{ left: `${pct(x.start)}%`, width: `${(stripLength(x) / (f1 - f0)) * 100}%` }}>
                    <span className="truncate px-1.5">{x.name}</span>
                    <span className="absolute right-0 top-0 h-full w-1.5 cursor-ew-resize bg-black/30" onPointerDown={(e) => drag(e, x, true)} />
                  </div>
                ))}
                <span className="pointer-events-none absolute top-0 h-full w-[2px] bg-accent-hi" style={{ left: `${pct(tl.frame)}%` }} />
              </div>
            </div>
          ))}
          <div className="min-h-[14px] flex-1 cursor-ew-resize" onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); setFrame(Math.round(f0 + ((e.clientX - r.left - 170) / Math.max(1, r.width - 170)) * (f1 - f0))); }} />
        </div>
        {st && (
          <div className="flex w-[220px] shrink-0 flex-col gap-0.5 overflow-y-auto border-l border-line p-1.5" data-testid="nla-props">
            <input aria-label="Clip name" className={sel} defaultValue={act?.name ?? st.name} key={st.id} onBlur={(e) => { const name = e.target.value.trim(); if (name && act && name !== act.name) { renameAction(act.id, name); set({ name }); } }} />
            <N label="Start" v={st.start} on={(v) => set({ start: v })} />
            <N label="Speed ×" v={1 / st.scale} min={0.01} max={20} on={(v) => set({ scale: 1 / v })} />
            <N label="Repeat" v={st.repeat} min={0.1} max={1000} on={(v) => set({ repeat: v })} />
            <N label="From clip frame" v={st.actStart} on={(v) => set({ actStart: v })} />
            <N label="To clip frame" v={st.actEnd} on={(v) => set({ actEnd: v })} />
            <N label="Influence" v={st.influence} min={0} max={1} on={(v) => set({ influence: v })} />
            <N label="Fade in" v={st.blendIn} min={0} on={(v) => set({ blendIn: v })} />
            <N label="Fade out" v={st.blendOut} min={0} on={(v) => set({ blendOut: v })} />
            <label className="flex items-center justify-between text-[11.5px] text-muted">Blend<select className={sel} data-testid="nla-blend" value={st.blend} onChange={(e) => set({ blend: e.target.value as NlaStrip['blend'] })}><option value="replace">Replace</option><option value="combine">Combine</option><option value="add">Add</option><option value="subtract">Subtract</option><option value="multiply">Multiply</option></select></label>
            <label className="flex items-center justify-between text-[11.5px] text-muted">Outside<select className={sel} value={st.extrapolation} onChange={(e) => set({ extrapolation: e.target.value as NlaStrip['extrapolation'] })}><option value="hold">Hold</option><option value="holdForward">Hold after</option><option value="nothing">Nothing</option></select></label>
            <label className="flex items-center gap-1 text-[11.5px] text-muted"><input type="checkbox" checked={!!st.reversed} onChange={(e) => set({ reversed: e.target.checked })} />Backwards</label>
            <label className="flex items-center gap-1 text-[11.5px] text-muted"><input type="checkbox" checked={st.mute} onChange={(e) => set({ mute: e.target.checked })} />Muted</label>
            <div className="mt-1 grid grid-cols-2 gap-1">
              <button type="button" className={btn} data-testid="nla-edit" disabled={!!tweak} title="Edit the clip's keys (double-click)" onClick={() => { editStrip(o!.id, st.id); useAnimUI.setState({ graph: true }); }}>Edit keys</button>
              <button type="button" className={btn} onClick={() => duplicateStrip(o!.id, st.id)}>Duplicate</button>
              <button type="button" className={btn} data-testid="nla-delete" disabled={!!tweak} onClick={() => removeStrip(o!.id, st.id)}>Delete clip</button>
            </div>
          </div>
        )}
        {!st && !!actions?.length && (
          <ul className="m-0 w-[220px] shrink-0 list-none overflow-y-auto border-l border-line p-1.5" aria-label="Actions">
            {actions.map((a) => <li key={a.id} className="flex items-center justify-between gap-1 text-[12px]"><span className="truncate">{a.name}</span><button type="button" title="Delete this action" className="text-muted hover:text-err" onClick={() => deleteAction(a.id)}><Ico name="close" size={12} /></button></li>)}
          </ul>
        )}
      </div>
    </section>
  );
}
