// Timeline with playback, keyframe controls and a dope sheet (drag keys to retime them).
import { Ico } from '../../ui/Ico';
import { useEffect, useRef, useState } from 'react';
import { NumberInput } from '../../ui/primitives';
import { cameraOrbit, clearAnimation, deleteKeyframes, insertKeyframes, jumpKey, keyFrames, moveKeys, play, playback, setFrame, setInterpolation, setTimeline, turntable } from '../anim';
import { timelineOf, useStudio } from '../store';
import { useAnimUI } from './GraphEditor';
import { addMarker } from '../extras';
import { MarkerRow } from './SceneExtras';

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');

function usePlaying() {
  const [p, setP] = useState(playback.playing);
  useEffect(() => {
    const l = () => setP(playback.playing);
    playback.listeners.add(l);
    return () => { playback.listeners.delete(l); };
  }, []);
  return p;
}

export function Timeline() {
  const doc = useStudio((s) => s.doc);
  const selected = useStudio((s) => s.selected);
  const autoKey = useStudio((s) => s.autoKey);
  const tl = timelineOf(doc);
  const playing = usePlaying();
  const ui = useAnimUI();
  const [sheet, setSheet] = useState(false);
  const track = useRef<HTMLDivElement>(null);
  const span = Math.max(1, tl.end - tl.start);
  const pct = (f: number) => ((f - tl.start) / span) * 100;
  const frameAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.round(tl.start + ((clientX - r.left) / r.width) * span);
  };
  const scrub = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    setFrame(Math.max(tl.start, Math.min(tl.end, frameAt(e.clientX))));
    const move = (ev: PointerEvent) => setFrame(Math.max(tl.start, Math.min(tl.end, frameAt(ev.clientX))));
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  const selObjs = doc.objects.filter((o) => selected.includes(o.id));
  const keys = keyFrames(selObjs);
  const animated = doc.objects.filter((o) => o.anim && Object.values(o.anim).some((k) => k.length));
  const B = ({ t, onClick, children, active, testid }: { t: string; onClick: () => void; children: React.ReactNode; active?: boolean; testid?: string }) => (
    <button type="button" title={t} data-testid={testid} onClick={onClick} className={cx('inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1.5 text-[12px] font-bold', active ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink')}>{children}</button>
  );
  // drag a key in the dope sheet
  const dragKey = (e: React.PointerEvent, objId: string, frame: number) => {
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    let to = frame;
    const row = el.parentElement!.getBoundingClientRect();
    const at = (x: number) => Math.round(tl.start + ((x - row.left) / row.width) * span);
    const move = (ev: PointerEvent) => { to = at(ev.clientX); el.style.left = `${pct(to)}%`; };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); moveKeys(objId, frame, to); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  return (
    <div className="shrink-0 border-t border-line bg-surface" data-testid="timeline">
      <div className="flex items-center gap-1 px-2 py-1">
        <B t="Jump to start (Shift+←)" onClick={() => setFrame(tl.start)}><Ico name="skipstart" /></B>
        <B t="Previous keyframe (↓)" onClick={() => jumpKey(-1)}><Ico name="keyprev" /></B>
        <B t="Play / pause (Space)" onClick={() => play()} active={playing} testid="play"><Ico name={playing ? 'pause' : 'play'} /></B>
        <B t="Next keyframe (↑)" onClick={() => jumpKey(1)}><Ico name="keynext" /></B>
        <B t="Jump to end (Shift+→)" onClick={() => setFrame(tl.end)}><Ico name="skipend" /></B>
        <span className="ml-1 text-[11px] text-muted">Frame</span>
        <span className="w-[54px]" data-testid="frame-input"><NumberInput compact value={tl.frame} min={-100000} max={100000} integer label="Frame" onCommit={(v) => setFrame(v)} /></span>
        <span className="text-[11px] text-muted">Start</span>
        <span className="w-[50px]"><NumberInput compact value={tl.start} min={-100000} max={100000} integer label="Start" onCommit={(v) => setTimeline({ start: v })} /></span>
        <span className="text-[11px] text-muted">End</span>
        <span className="w-[50px]"><NumberInput compact value={tl.end} min={-100000} max={100000} integer label="End" onCommit={(v) => setTimeline({ end: v })} /></span>
        <span className="text-[11px] text-muted">fps</span>
        <span className="w-[40px]"><NumberInput compact value={tl.fps} min={1} max={240} integer label="fps" onCommit={(v) => setTimeline({ fps: v })} /></span>
        <div className="mx-1 h-4 w-px bg-line" />
        <B t="Insert keyframe: location, rotation, scale (I)" onClick={() => insertKeyframes()} testid="insert-key"><Ico name="key" size={15} /> Key</B>
        <B t="Delete keyframe at this frame (Alt+I)" onClick={() => deleteKeyframes()}><Ico name="keydel" size={15} /> Delete</B>
        <B t="Auto keying: moving objects records keys" onClick={() => useStudio.setState({ autoKey: !autoKey })} active={autoKey}><Ico name="rec" size={15} /> Rec</B>
        <select value="" onChange={(e) => { const v = e.target.value; if (v === 'tt') turntable(1); if (v === 'orbit') cameraOrbit(1); if (v === 'clear') clearAnimation(); if (v === 'bezier' || v === 'linear' || v === 'constant') setInterpolation(v); }} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" data-testid="anim-tools">
          <option value="">Animate…</option>
          <option value="tt">Turntable (selected spin once)</option>
          <option value="orbit">Camera orbit around selection</option>
          <option value="bezier">Interpolation: Bézier (ease)</option>
          <option value="linear">Interpolation: Linear</option>
          <option value="constant">Interpolation: Constant</option>
          <option value="clear">Clear animation of selected</option>
        </select>
        <B t="Add a marker at this frame" testid="add-marker" onClick={() => addMarker()}>Marker</B>
        <B t="Graph editor: animation curves, easing, curve modifiers" testid="toggle-graph" onClick={() => useAnimUI.setState({ graph: !ui.graph })} active={ui.graph}>Graph</B>
        <B t="NLA: animation clips on tracks" testid="toggle-nla" onClick={() => useAnimUI.setState({ nla: !ui.nla })} active={ui.nla}>NLA</B>
        <B t="Dope sheet" onClick={() => setSheet(!sheet)} active={sheet}>Dope sheet</B>
      </div>
      <div className="relative mx-2 mb-1.5 h-6 cursor-ew-resize select-none rounded bg-page" ref={track} onPointerDown={scrub} data-testid="timeline-track">
        {Array.from({ length: 11 }, (_, i) => Math.round(tl.start + (span * i) / 10)).map((f) => (
          <span key={f} className="pointer-events-none absolute top-0 h-full border-l border-line/70 pl-0.5 text-[9.5px] text-muted" style={{ left: `${pct(f)}%` }}>{f}</span>
        ))}
        {keys.map((f) => <span key={f} className="pointer-events-none absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-black/60 bg-[#ffd27a]" style={{ left: `${pct(f)}%` }} />)}
        <span className="pointer-events-none absolute top-0 h-full w-[2px] -translate-x-1/2 bg-accent-hi" style={{ left: `${pct(tl.frame)}%` }} />
      </div>
      <MarkerRow pct={pct} />
      {sheet && (
        <div className="mx-2 mb-1.5 max-h-[150px] overflow-y-auto rounded border border-line" data-testid="dope-sheet">
          {!animated.length && <p className="m-0 p-2 text-[12px] text-muted">No animation yet. Select an object, move it, press I (or ◆ Key), change the frame, move it again, key again.</p>}
          {animated.map((o) => (
            <div key={o.id} className="flex items-center border-b border-line/60 last:border-0">
              <span className={cx('w-[120px] shrink-0 truncate px-2 text-[11.5px]', selected.includes(o.id) && 'font-bold text-accent-hi')}>{o.name}</span>
              <div className="relative h-5 flex-1">
                {keyFrames([o]).map((f) => (
                  <span key={f} title={`Frame ${f} (drag to move)`} onPointerDown={(e) => dragKey(e, o.id, f)} className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 cursor-ew-resize border border-black/60 bg-[#ffd27a] hover:bg-white" style={{ left: `${pct(f)}%` }} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
