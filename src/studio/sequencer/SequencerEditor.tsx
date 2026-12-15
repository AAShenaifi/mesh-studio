// Video Sequence Editor: preview monitor with transport, a channel timeline with strips (move,
// trim handles, cut, ripple delete, duplicate, mute / lock, snapping), strip properties and export.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Ico } from '../../ui/Ico';
import { saveBlob, safeName } from '../../features/export/writers';
import { fail, timelineOf, useStudio } from '../store';
import { playAudio, stopAudio } from './audio';
import { exportSequence, type ExportJob, type ExportResult } from './export';
import { peaksOf } from './media';
import { MAX_CHANNEL, snapDelta, sourceFrame, stripEnd } from './model';
import { outputSize, renderSeqFrame } from './render';
import {
  addEffectStrip, addFiles, addNewStrip, cutAtPlayhead, deleteSelected, duplicateSelected, fadeSelected, fitRange, moveSelected, patchStrip,
  retime, selectAll, selectStrips, seqOf, setRange, toggleSelected, trim, useSeqUI,
} from './state';
import type { BlendMode, EffectKind, SeqStrip, SequencerData } from './types';

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');
const CH = 34;
const RULER = 22;
const TYPE_COLOR: Record<SeqStrip['type'], string> = { scene: '#7a8a9a', image: '#8a5a8a', imageseq: '#7a5a9a', movie: '#3a6aa0', color: '#a08a3a', text: '#a06a3a', adjustment: '#6a6a6a', audio: '#2f8a7a', effect: '#8a4a5a' };

const TB = ({ children, onClick, title, testid, active, disabled }: { children: React.ReactNode; onClick: () => void; title?: string; testid?: string; active?: boolean; disabled?: boolean }) => (
  <button type="button" title={title} data-testid={testid} disabled={disabled} onClick={onClick} className={cx('inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11.5px] font-bold disabled:opacity-40', active ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink')}>{children}</button>
);

/** Number field that commits on Enter / blur (one undo step per edit). */
function Num({ value, onCommit, step = 1, min, max, testid, w = 64 }: { value: number; onCommit: (v: number) => void; step?: number; min?: number; max?: number; testid?: string; w?: number }) {
  const [draft, setDraft] = useState(String(+value.toFixed(4)));
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (document.activeElement !== ref.current) setDraft(String(+value.toFixed(4))); }, [value]);
  const commit = () => {
    let v = Number(draft);
    if (!Number.isFinite(v)) { setDraft(String(value)); return; }
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    if (v !== value) onCommit(v);
  };
  return <input ref={ref} type="number" step={step} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { commit(); (e.target as HTMLInputElement).blur(); } }} className="rounded border border-line bg-surface-2 px-1 text-[11.5px]" style={{ width: w }} data-testid={testid} />;
}
const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="flex items-center justify-between gap-2 py-[2px] text-[11.5px]"><span className="text-muted">{label}</span><span className="flex items-center gap-1">{children}</span></label>
);
const Head = ({ children }: { children: React.ReactNode }) => <div className="mt-2 border-b border-line pb-0.5 text-[10.5px] font-extrabold uppercase tracking-[0.8px] text-muted">{children}</div>;

// ================================================================ preview monitor

function Monitor({ seq }: { seq: SequencerData }) {
  const doc = useStudio((s) => s.doc);
  const frame = useSeqUI((s) => s.frame);
  const playing = useSeqUI((s) => s.playing);
  const canvas = useRef<HTMLCanvasElement>(null);
  const busy = useRef(false);
  const want = useRef<{ doc: typeof doc; frame: number } | null>(null);
  const [info, setInfo] = useState('');
  const out = outputSize(doc);
  const k = Math.min(1, 640 / out.w);
  const pw = Math.max(2, Math.round(out.w * k)), ph = Math.max(2, Math.round(out.h * k));
  useEffect(() => {
    want.current = { doc, frame };
    const pump = async () => {
      if (busy.current || !want.current) return;
      const job = want.current;
      want.current = null;
      busy.current = true;
      const t0 = performance.now();
      try {
        await renderSeqFrame(job.doc, job.frame, pw, ph, { into: canvas.current ?? undefined });
        if (canvas.current) canvas.current.dataset.frame = String(job.frame);
        setInfo(`${(performance.now() - t0).toFixed(0)} ms`);
      } catch (e) {
        setInfo(e instanceof Error ? e.message : String(e));
      } finally {
        busy.current = false;
        if (want.current) void pump();
      }
    };
    void pump();
  }, [doc, frame, pw, ph]);
  const tl = timelineOf(doc);
  const fps = tl.fps;
  const setFrame = (f: number) => useSeqUI.setState({ frame: Math.round(f) });
  const play = () => {
    const ui = useSeqUI.getState();
    if (ui.playing) { useSeqUI.setState({ playing: false }); stopAudio(); return; }
    const f0 = ui.frame >= seq.end || ui.frame < seq.start ? seq.start : ui.frame;
    useSeqUI.setState({ playing: true, frame: f0 });
    void playAudio(seq, f0, fps);
  };
  // playback clock (drops frames when rendering is slower than the scene fps)
  useEffect(() => {
    if (!playing) return;
    const d0 = useStudio.getState().doc;
    const s0 = seqOf(d0);
    const f0 = useSeqUI.getState().frame;
    const t0 = performance.now();
    let raf = 0;
    const tick = () => {
      const f = f0 + Math.floor(((performance.now() - t0) / 1000) * fps);
      if (f > s0.end) { useSeqUI.setState({ playing: false, frame: s0.end }); stopAudio(); return; }
      if (f !== useSeqUI.getState().frame) useSeqUI.setState({ frame: f });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); stopAudio(); };
  }, [playing, fps]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-[#121015] p-2">
        <canvas ref={canvas} width={pw} height={ph} className="max-h-full max-w-full border border-line-strong bg-black object-contain" style={{ aspectRatio: `${pw} / ${ph}` }} data-testid="seq-preview" />
        <span className="absolute right-2 top-2 font-mono text-[10.5px] text-faint">{out.w}×{out.h} · {fps} fps · {info}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1 border-t border-line px-2 py-1">
        <TB title="Jump to start (Shift+Left)" onClick={() => setFrame(seq.start)} testid="seq-start"><Ico name="skipstart" size={14} /></TB>
        <TB title="Previous frame (Left)" onClick={() => setFrame(frame - 1)}><Ico name="keyprev" size={14} /></TB>
        <TB title="Play / pause (Space)" onClick={play} testid="seq-play" active={playing}><Ico name={playing ? 'pause' : 'play'} size={14} /></TB>
        <TB title="Next frame (Right)" onClick={() => setFrame(frame + 1)}><Ico name="keynext" size={14} /></TB>
        <TB title="Jump to end (Shift+Right)" onClick={() => setFrame(seq.end)}><Ico name="skipend" size={14} /></TB>
        <span className="ml-2 text-[11.5px] text-muted">Frame</span>
        <Num value={frame} onCommit={setFrame} testid="seq-frame" w={60} />
        <span className="ml-2 text-[11.5px] text-muted">Range</span>
        <Num value={seq.start} onCommit={(v) => setRange(v, seq.end)} testid="seq-range-start" w={56} />
        <Num value={seq.end} onCommit={(v) => setRange(seq.start, v)} testid="seq-range-end" w={56} />
        <TB onClick={fitRange} title="Set the range to the strips">Fit</TB>
        <span className="ml-auto font-mono text-[11px] text-muted">{((frame - seq.start) / fps).toFixed(2)} s</span>
      </div>
    </div>
  );
}

// ================================================================ timeline

interface Drag { kind: 'move' | 'left' | 'right'; id: string; dx: number; dc: number }

function StripBox({ s, x0, nCh, ppf, selected, active, drag, media }: { s: SeqStrip; x0: number; nCh: number; ppf: number; selected: boolean; active: boolean; drag: Drag | null; media: SequencerData['media'] }) {
  let start = s.start, len = s.length, ch = s.channel;
  if (drag && selected && drag.kind === 'move' && !s.lock && s.type !== 'effect') { start += drag.dx; ch = Math.max(1, Math.min(MAX_CHANNEL, ch + drag.dc)); }
  if (drag && drag.id === s.id && drag.kind === 'left') { start += drag.dx; len -= drag.dx; }
  if (drag && drag.id === s.id && drag.kind === 'right') len += drag.dx;
  const left = (start - x0) * ppf, width = Math.max(3, len * ppf);
  const top = (nCh - ch) * CH + 2;
  const m = s.media ? media.find((x) => x.id === s.media) : undefined;
  let wave: string | null = null;
  if (s.type === 'audio' && m && width > 4) {
    const pk = peaksOf(m);
    if (pk) {
      const pts: string[] = [];
      const steps = Math.min(400, Math.round(width / 2));
      for (let i = 0; i <= steps; i++) {
        const f = s.start + (i / steps) * s.length;
        const t = sourceFrame(s, f) / (useStudio.getState().doc.timeline?.fps ?? 24);
        const v = pk[Math.min(pk.length - 1, Math.max(0, Math.floor(t * 100)))] ?? 0;
        pts.push(`${(i / steps) * width},${(CH - 6) / 2 - v * (CH - 8) / 2}`);
      }
      for (let i = steps; i >= 0; i--) {
        const f = s.start + (i / steps) * s.length;
        const t = sourceFrame(s, f) / (useStudio.getState().doc.timeline?.fps ?? 24);
        const v = pk[Math.min(pk.length - 1, Math.max(0, Math.floor(t * 100)))] ?? 0;
        pts.push(`${(i / steps) * width},${(CH - 6) / 2 + v * (CH - 8) / 2}`);
      }
      wave = pts.join(' ');
    }
  }
  const fades = s.type === 'audio' ? s.volumeKeys : s.opacityKeys;
  return (
    <div
      className={cx('absolute overflow-hidden rounded-[3px] border text-[10.5px] leading-tight text-white', active ? 'border-[#ffb35c]' : selected ? 'border-white' : 'border-black/50', s.mute && 'opacity-45')}
      style={{ left, width, top, height: CH - 4, background: s.type === 'color' ? s.color : TYPE_COLOR[s.type], backgroundImage: s.lock ? 'repeating-linear-gradient(45deg, transparent 0 6px, rgba(0,0,0,.25) 6px 9px)' : undefined }}
      data-strip={s.id} data-strip-type={s.type} data-channel={s.channel} data-start={s.start} data-length={s.length}
    >
      {wave && <svg className="pointer-events-none absolute inset-0" width={width} height={CH - 6}><polygon points={wave} fill="rgba(255,255,255,.45)" /></svg>}
      {fades && fades.length > 1 && (
        <svg className="pointer-events-none absolute inset-0" width={width} height={CH - 6}>
          <polyline fill="none" stroke="#ffd36b" strokeWidth={1.2} points={[...fades].sort((a, b) => a.frame - b.frame).map((k) => `${(k.frame - s.start) * ppf},${(1 - k.value) * (CH - 8) + 1}`).join(' ')} />
        </svg>
      )}
      <span className="pointer-events-none relative block truncate px-1.5 pt-0.5 font-bold drop-shadow">{s.name}{s.speed !== 1 ? ` ×${+s.speed.toFixed(2)}` : ''}{s.lock ? ' (locked)' : ''}</span>
      <span className="pointer-events-none relative block truncate px-1.5 text-[9.5px] opacity-80">{s.type === 'effect' ? s.effect?.kind : s.type} · {len}f</span>
      <div className="absolute inset-y-0 left-0 w-[6px] cursor-ew-resize bg-white/0 hover:bg-white/40" data-handle="left" />
      <div className="absolute inset-y-0 right-0 w-[6px] cursor-ew-resize bg-white/0 hover:bg-white/40" data-handle="right" />
    </div>
  );
}

function TimelineArea({ seq }: { seq: SequencerData }) {
  const ui = useSeqUI();
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [width, setWidth] = useState(800);
  const maxCh = Math.max(0, ...seq.strips.map((s) => s.channel));
  const nCh = Math.min(MAX_CHANNEL, Math.max(7, maxCh + 2));
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const x0 = ui.scroll;
  const ppf = ui.ppf;
  const frameAt = (clientX: number) => { const r = box.current!.getBoundingClientRect(); return x0 + (clientX - r.left - 40) / ppf; };
  const scrub = (e: React.PointerEvent) => {
    e.stopPropagation();
    const go = (cx2: number) => useSeqUI.setState({ frame: Math.round(frameAt(cx2)) });
    go(e.clientX);
    const mv = (ev: PointerEvent) => go(ev.clientX);
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const onStripDown = (e: React.PointerEvent) => {
    const el = (e.target as HTMLElement).closest('[data-strip]') as HTMLElement | null;
    if (!el) {
      if (!e.shiftKey) selectStrips([]);
      return;
    }
    e.stopPropagation();
    const id = el.dataset.strip!;
    const handle = (e.target as HTMLElement).dataset.handle as 'left' | 'right' | undefined;
    const cur = useSeqUI.getState().selected;
    if (e.shiftKey) selectStrips(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
    else if (!cur.includes(id) || handle) selectStrips([id]);
    else useSeqUI.setState({ active: id });
    const s = seq.strips.find((x) => x.id === id)!;
    if (s.lock) return;
    const sx = e.clientX, sy = e.clientY;
    const kind: Drag['kind'] = handle ?? 'move';
    let last: Drag = { kind, id, dx: 0, dc: 0 };
    let moved = false;
    const mv = (ev: PointerEvent) => {
      let dx = Math.round((ev.clientX - sx) / ppf);
      const dc = kind === 'move' ? -Math.round((ev.clientY - sy) / CH) : 0;
      if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 3) moved = true;
      if (useSeqUI.getState().snap && kind === 'move') dx = snapDelta(seq, new Set(useSeqUI.getState().selected), dx, useSeqUI.getState().frame, Math.max(1, Math.round(8 / ppf)));
      else if (useSeqUI.getState().snap) {
        // snap the dragged handle to the playhead / other edges
        const edge = kind === 'left' ? s.start + dx : stripEnd(s) + dx;
        const targets = [useSeqUI.getState().frame, ...seq.strips.filter((o) => o.id !== id).flatMap((o) => [o.start, stripEnd(o)])];
        const th = Math.max(1, Math.round(8 / ppf));
        const best = targets.reduce((b, t) => (Math.abs(t - edge) < Math.abs(b - edge) ? t : b), edge + th + 1);
        if (Math.abs(best - edge) <= th) dx += best - edge;
      }
      last = { kind, id, dx, dc };
      setDrag(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      setDrag(null);
      if (!moved) return;
      if (last.kind === 'move' && (last.dx || last.dc)) moveSelected(last.dx, last.dc);
      else if (last.kind !== 'move' && last.dx) trim(id, last.kind, last.dx);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      const f = frameAt(e.clientX);
      const k = Math.max(0.5, Math.min(60, ppf * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      const r = box.current!.getBoundingClientRect();
      useSeqUI.setState({ ppf: k, scroll: f - (e.clientX - r.left - 40) / k });
    } else useSeqUI.setState({ scroll: x0 + (e.deltaY + e.deltaX) / ppf });
  };
  // ruler ticks
  const span = (width - 40) / ppf;
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 250, 500, 1000].find((s) => s * ppf >= 50) ?? 1000;
  const ticks: number[] = [];
  for (let f = Math.ceil(x0 / step) * step; f <= x0 + span; f += step) ticks.push(f);
  const px = (f: number) => 40 + (f - x0) * ppf;
  return (
    <div ref={box} className="relative h-full min-h-0 select-none overflow-hidden bg-[#1a1720]" onWheel={onWheel} data-testid="seq-timeline">
      <div className="absolute inset-x-0 top-0 z-10 cursor-col-resize border-b border-line bg-surface-2" style={{ height: RULER }} onPointerDown={scrub} data-testid="seq-ruler">
        {ticks.map((f) => <span key={f} className="absolute top-0 border-l border-line pl-0.5 font-mono text-[10px] text-muted" style={{ left: px(f), height: RULER }}>{f}</span>)}
      </div>
      <div className="absolute inset-x-0 bottom-0 overflow-y-auto overflow-x-hidden" style={{ top: RULER }}>
        <div className="relative" style={{ height: nCh * CH }} onPointerDown={onStripDown}>
          {Array.from({ length: nCh }, (_, i) => (
            <div key={i} className={cx('absolute inset-x-0 border-b border-black/30', i % 2 ? 'bg-white/[0.015]' : '')} style={{ top: i * CH, height: CH }}>
              <span className="absolute left-0 top-0 flex h-full w-[38px] items-center justify-center border-r border-line bg-surface-2 font-mono text-[10.5px] text-muted">{nCh - i}</span>
            </div>
          ))}
          {/* out-of-range shade */}
          <div className="pointer-events-none absolute inset-y-0 bg-black/30" style={{ left: 40, width: Math.max(0, px(seq.start) - 40) }} />
          <div className="pointer-events-none absolute inset-y-0 right-0 bg-black/30" style={{ left: Math.max(40, px(seq.end + 1)) }} />
          <div className="absolute inset-y-0 overflow-hidden" style={{ left: 40, right: 0 }}>
            {seq.strips.map((s) => <StripBox key={s.id} s={s} x0={x0} nCh={nCh} ppf={ppf} selected={ui.selected.includes(s.id)} active={ui.active === s.id} drag={drag} media={seq.media} />)}
          </div>
        </div>
      </div>
      <div className="pointer-events-none absolute bottom-0 z-20 w-px bg-[#5aa0ff]" style={{ left: px(ui.frame), top: 0 }} data-testid="seq-playhead">
        <span className="absolute -left-3 top-0 rounded bg-[#5aa0ff] px-1 font-mono text-[10px] text-white">{ui.frame}</span>
      </div>
    </div>
  );
}

// ================================================================ properties

const COLOR3 = ({ v, on }: { v: [number, number, number]; on: (c: [number, number, number]) => void }) => (
  <>{[0, 1, 2].map((i) => <Num key={i} value={v[i]!} step={0.05} w={46} onCommit={(x) => { const c = [...v] as [number, number, number]; c[i] = x; on(c); }} />)}</>
);

function StripProps({ s, seq }: { s: SeqStrip; seq: SequencerData }) {
  const p = (patch: Partial<SeqStrip>, label?: string) => patchStrip(s.id, patch, label);
  const t = s.transform, cb = s.colorBalance;
  const [fadeN, setFadeN] = useState(12);
  const visual = s.type !== 'audio';
  return (
    <div className="flex flex-col" data-testid="seq-props">
      <Row label="Name"><input value={s.name} onChange={(e) => p({ name: e.target.value }, 'Rename strip')} className="w-[140px] rounded border border-line bg-surface-2 px-1 text-[11.5px]" data-testid="seq-name" /></Row>
      <Row label="Type"><span className="text-[11.5px] font-bold">{s.type === 'effect' ? `Effect · ${s.effect?.kind}` : s.type}</span></Row>
      <Row label="Channel"><Num value={s.channel} min={1} max={MAX_CHANNEL} onCommit={(v) => moveSelectedTo(s, 0, Math.round(v) - s.channel)} testid="seq-channel" /></Row>
      {s.type !== 'effect' && <Row label="Start"><Num value={s.start} onCommit={(v) => moveSelectedTo(s, Math.round(v) - s.start, 0)} testid="seq-startf" /></Row>}
      {s.type !== 'effect' && <Row label="Length"><Num value={s.length} min={1} onCommit={(v) => trim(s.id, 'right', Math.round(v) - s.length)} testid="seq-length" /></Row>}
      {['movie', 'audio', 'imageseq', 'scene'].includes(s.type) && <Row label={s.type === 'scene' ? 'Scene frame' : 'Source offset'}><Num value={s.offset} onCommit={(v) => p({ offset: v })} testid="seq-offset" /></Row>}
      {['movie', 'audio', 'imageseq', 'scene'].includes(s.type) && <Row label="Speed (retime)"><Num value={s.speed} step={0.1} min={0.05} max={20} onCommit={(v) => retime(s.id, v)} testid="seq-speed" /></Row>}
      <Row label="Mute / Lock">
        <input type="checkbox" checked={!!s.mute} onChange={(e) => p({ mute: e.target.checked }, 'Mute strip')} data-testid="seq-mute" />
        <input type="checkbox" checked={!!s.lock} onChange={(e) => p({ lock: e.target.checked }, 'Lock strip')} data-testid="seq-lock" />
      </Row>
      {s.type === 'scene' && (
        <>
          <Head>Scene</Head>
          <Row label="Export quality"><select value={s.scene?.quality ?? 'fast'} onChange={(e) => p({ scene: { quality: e.target.value as 'fast' | 'final', compositor: s.scene?.compositor ?? true } })} className="rounded border border-line bg-surface-2 text-[11.5px]"><option value="fast">Fast (raster)</option><option value="final">Final (render engine)</option></select></Row>
          <Row label="Use compositor"><input type="checkbox" checked={s.scene?.compositor ?? true} onChange={(e) => p({ scene: { quality: s.scene?.quality ?? 'fast', compositor: e.target.checked } })} /></Row>
        </>
      )}
      {s.type === 'color' && <><Head>Color</Head><Row label="Color"><input type="color" value={s.color ?? '#808080'} onChange={(e) => p({ color: e.target.value }, 'Strip colour')} data-testid="seq-color" /></Row></>}
      {s.type === 'text' && s.text && <TextProps s={s} />}
      {s.type === 'effect' && s.effect && (
        <>
          <Head>Effect</Head>
          <Row label="Type"><select value={s.effect.kind} onChange={(e) => p({ effect: { ...s.effect!, kind: e.target.value as EffectKind } })} className="rounded border border-line bg-surface-2 text-[11.5px]" data-testid="seq-effect-kind">{(['cross', 'gammacross', 'wipe', 'add', 'subtract', 'multiply', 'alphaover', 'alphaunder'] as const).map((k) => <option key={k} value={k}>{k}</option>)}</select></Row>
          <Row label="Inputs"><span className="truncate text-[11px]">{seq.strips.find((x) => x.id === s.effect!.a)?.name} → {seq.strips.find((x) => x.id === s.effect!.b)?.name}</span></Row>
          <Row label="Auto progress"><input type="checkbox" checked={s.effect.auto} onChange={(e) => p({ effect: { ...s.effect!, auto: e.target.checked } })} /></Row>
          {!s.effect.auto && <Row label="Factor"><Num value={s.effect.factor} step={0.05} min={0} max={1} onCommit={(v) => p({ effect: { ...s.effect!, factor: v } })} /></Row>}
          {s.effect.kind === 'wipe' && (
            <>
              <Row label="Wipe"><select value={s.effect.wipe.type} onChange={(e) => p({ effect: { ...s.effect!, wipe: { ...s.effect!.wipe, type: e.target.value as 'single' } } })} className="rounded border border-line bg-surface-2 text-[11.5px]">{['single', 'double', 'iris', 'clock'].map((k) => <option key={k} value={k}>{k}</option>)}</select></Row>
              <Row label="Angle / blur"><Num value={s.effect.wipe.angle} onCommit={(v) => p({ effect: { ...s.effect!, wipe: { ...s.effect!.wipe, angle: v } } })} w={50} /><Num value={s.effect.wipe.blur} step={0.05} min={0} max={1} onCommit={(v) => p({ effect: { ...s.effect!, wipe: { ...s.effect!.wipe, blur: v } } })} w={50} /></Row>
              <Row label="Reverse"><input type="checkbox" checked={s.effect.wipe.reverse} onChange={(e) => p({ effect: { ...s.effect!, wipe: { ...s.effect!.wipe, reverse: e.target.checked } } })} /></Row>
            </>
          )}
        </>
      )}
      {visual && (
        <>
          <Head>Compositing</Head>
          <Row label="Blend"><select value={s.blend} onChange={(e) => p({ blend: e.target.value as BlendMode }, 'Blend mode')} className="rounded border border-line bg-surface-2 text-[11.5px]" data-testid="seq-blend">{(['replace', 'alphaover', 'alphaunder', 'add', 'subtract', 'multiply', 'screen', 'darken', 'lighten', 'overlay', 'difference'] as const).map((k) => <option key={k} value={k}>{k}</option>)}</select></Row>
          <Row label="Opacity"><Num value={s.opacity} step={0.05} min={0} max={1} onCommit={(v) => p({ opacity: v }, 'Opacity')} testid="seq-opacity" /></Row>
          {s.type !== 'color' && s.type !== 'effect' && (
            <>
              <Head>Transform</Head>
              <Row label="Position X / Y"><Num value={t.x} onCommit={(v) => p({ transform: { ...t, x: v } })} w={56} testid="seq-tx" /><Num value={t.y} onCommit={(v) => p({ transform: { ...t, y: v } })} w={56} testid="seq-ty" /></Row>
              <Row label="Scale / Rotation"><Num value={t.scale} step={0.05} min={0.01} onCommit={(v) => p({ transform: { ...t, scale: v } })} w={56} testid="seq-scale" /><Num value={t.rotation} onCommit={(v) => p({ transform: { ...t, rotation: v } })} w={56} testid="seq-rot" /></Row>
              {s.type !== 'text' && s.type !== 'adjustment' && <Row label="Fit"><select value={t.fit} onChange={(e) => p({ transform: { ...t, fit: e.target.value as 'fit' } })} className="rounded border border-line bg-surface-2 text-[11.5px]">{['fit', 'fill', 'stretch', 'original'].map((k) => <option key={k} value={k}>{k}</option>)}</select></Row>}
              <Row label="Flip X / Y"><input type="checkbox" checked={t.flipX} onChange={(e) => p({ transform: { ...t, flipX: e.target.checked } })} /><input type="checkbox" checked={t.flipY} onChange={(e) => p({ transform: { ...t, flipY: e.target.checked } })} /></Row>
            </>
          )}
          <Head>Color balance</Head>
          <Row label="Enabled"><input type="checkbox" checked={cb.on} onChange={(e) => p({ colorBalance: { ...cb, on: e.target.checked } }, 'Color balance')} data-testid="seq-cb-on" /></Row>
          {cb.on && (
            <>
              <Row label="Lift"><COLOR3 v={cb.lift} on={(c) => p({ colorBalance: { ...cb, lift: c } })} /></Row>
              <Row label="Gamma"><COLOR3 v={cb.gamma} on={(c) => p({ colorBalance: { ...cb, gamma: c } })} /></Row>
              <Row label="Gain"><COLOR3 v={cb.gain} on={(c) => p({ colorBalance: { ...cb, gain: c } })} /></Row>
              <Row label="Saturation"><Num value={cb.saturation} step={0.05} min={0} max={4} onCommit={(v) => p({ colorBalance: { ...cb, saturation: v } })} /></Row>
            </>
          )}
        </>
      )}
      {s.type === 'audio' && (
        <>
          <Head>Sound</Head>
          <Row label="Volume"><Num value={s.volume ?? 1} step={0.05} min={0} max={10} onCommit={(v) => p({ volume: v }, 'Volume')} testid="seq-volume" /></Row>
          <Row label="Pan"><Num value={s.pan ?? 0} step={0.1} min={-1} max={1} onCommit={(v) => p({ pan: v }, 'Pan')} /></Row>
        </>
      )}
      {s.type !== 'effect' && (
        <>
          <Head>Fade ({s.type === 'audio' ? 'volume' : 'opacity'} keys)</Head>
          <div className="flex flex-wrap items-center gap-1 py-1">
            <Num value={fadeN} min={1} onCommit={setFadeN} w={48} />
            <span className="text-[11px] text-muted">frames</span>
            <TB onClick={() => fadeSelected('in', fadeN)} testid="seq-fade-in">In</TB>
            <TB onClick={() => fadeSelected('out', fadeN)} testid="seq-fade-out">Out</TB>
            <TB onClick={() => fadeSelected('both', fadeN)}>Both</TB>
            <TB onClick={() => fadeSelected('clear')}>Clear</TB>
          </div>
        </>
      )}
    </div>
  );
}

function moveSelectedTo(s: SeqStrip, dFrames: number, dChannel: number) {
  const ui = useSeqUI.getState();
  if (!ui.selected.includes(s.id)) selectStrips([s.id]);
  moveSelected(dFrames, dChannel);
}

function TextProps({ s }: { s: SeqStrip }) {
  const t = s.text!;
  const p = (patch: Partial<NonNullable<SeqStrip['text']>>) => patchStrip(s.id, { text: { ...t, ...patch } }, 'Text');
  return (
    <>
      <Head>Text</Head>
      <textarea value={t.body} onChange={(e) => p({ body: e.target.value })} rows={2} className="w-full rounded border border-line bg-surface-2 px-1 text-[12px]" data-testid="seq-text-body" />
      <Row label="Font"><select value={t.font} onChange={(e) => p({ font: e.target.value })} className="rounded border border-line bg-surface-2 text-[11.5px]">{['sans-serif', 'serif', 'monospace', 'Georgia', 'Impact', 'Arial', 'Courier New'].map((f) => <option key={f} value={f}>{f}</option>)}</select></Row>
      <Row label="Size / Bold"><Num value={t.size} min={1} onCommit={(v) => p({ size: v })} w={56} testid="seq-text-size" /><input type="checkbox" checked={t.bold} onChange={(e) => p({ bold: e.target.checked })} /></Row>
      <Row label="Color"><input type="color" value={t.color} onChange={(e) => p({ color: e.target.value })} /></Row>
      <Row label="Location X / Y"><Num value={t.x} step={0.01} onCommit={(v) => p({ x: v })} w={56} testid="seq-text-x" /><Num value={t.y} step={0.01} onCommit={(v) => p({ y: v })} w={56} testid="seq-text-y" /></Row>
      <Row label="Align"><select value={t.align} onChange={(e) => p({ align: e.target.value as 'center' })} className="rounded border border-line bg-surface-2 text-[11.5px]">{['left', 'center', 'right'].map((a) => <option key={a} value={a}>{a}</option>)}</select></Row>
      <Row label="Shadow"><input type="checkbox" checked={t.shadow} onChange={(e) => p({ shadow: e.target.checked })} /><input type="color" value={t.shadowColor} onChange={(e) => p({ shadowColor: e.target.value })} /></Row>
      <Row label="Outline"><input type="checkbox" checked={t.outline} onChange={(e) => p({ outline: e.target.checked })} /><input type="color" value={t.outlineColor} onChange={(e) => p({ outlineColor: e.target.value })} /><Num value={t.outlineWidth} min={0} onCommit={(v) => p({ outlineWidth: v })} w={44} /></Row>
      <Row label="Box"><input type="checkbox" checked={t.box} onChange={(e) => p({ box: e.target.checked })} /></Row>
    </>
  );
}

// ================================================================ editor

export function SequencerEditor() {
  const doc = useStudio((s) => s.doc);
  const seq = useMemo(() => seqOf(doc), [doc]);
  const ui = useSeqUI();
  const [addOpen, setAddOpen] = useState<null | 'add' | 'effect'>(null);
  const [fmt, setFmt] = useState<'mp4' | 'webm' | 'png'>('mp4');
  const [exp, setExp] = useState<{ status: string; result?: ExportResult; error?: string } | null>(null);
  const job = useRef<ExportJob>({ cancelled: false });
  const fileRef = useRef<HTMLInputElement>(null);
  const seqRef = useRef<HTMLInputElement>(null);
  const active = seq.strips.find((s) => s.id === ui.active) ?? null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName)) return;
      if (!document.querySelector('[data-testid=seq-editor]:hover')) return;
      const k = e.key;
      const st = useSeqUI.getState();
      let used = true;
      if (k === 'k' || k === 'K') cutAtPlayhead();
      else if ((k === 'Delete' || k === 'x' || k === 'X') && e.shiftKey) deleteSelected(true);
      else if (k === 'Delete' || k === 'x' || k === 'X') deleteSelected(false);
      else if (k === 'D' && e.shiftKey) duplicateSelected();
      else if (k === 'h' || k === 'H') toggleSelected('mute');
      else if (k === 'l' || k === 'L') toggleSelected('lock');
      else if (k === 'a' || k === 'A') { if (e.altKey) selectStrips([]); else selectAll(); }
      else if (k === ' ') (document.querySelector('[data-testid=seq-play]') as HTMLButtonElement | null)?.click();
      else if (k === 'ArrowLeft') useSeqUI.setState({ frame: e.shiftKey ? seq.start : st.frame - 1 });
      else if (k === 'ArrowRight') useSeqUI.setState({ frame: e.shiftKey ? seq.end : st.frame + 1 });
      else if (k === 'Home') { const span = seq.end - seq.start + 1; const wpx = (document.querySelector('[data-testid=seq-timeline]')?.clientWidth ?? 800) - 60; useSeqUI.setState({ ppf: Math.max(0.5, wpx / span), scroll: seq.start - 2 }); }
      else if (k === 'z' && (e.ctrlKey || e.metaKey)) { if (e.shiftKey) useStudio.getState().redo(); else useStudio.getState().undo(); }
      else used = false;
      if (used) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [seq]);
  const doExport = async () => {
    job.current = { cancelled: false };
    setExp({ status: 'Starting…' });
    useSeqUI.setState({ playing: false });
    try {
      const r = await exportSequence(useStudio.getState().doc, fmt, job.current, (f, n) => setExp({ status: `Frame ${f} / ${n}` }));
      setExp({ status: `Done · ${r.frames} frames · ${(r.blob.size / 1e6).toFixed(2)} MB · ${r.videoCodec}${r.audioCodec ? ` + ${r.audioCodec}` : ''}${r.note ? ` · ${r.note}` : ''}`, result: r });
    } catch (e) {
      setExp({ status: '', error: e instanceof Error ? e.message : String(e) });
    }
  };
  const save = () => {
    const r = exp?.result;
    if (r) saveBlob(`${safeName(doc.name || 'sequence')}-${r.name}`, r.blob, r.blob.type || 'application/zip');
  };
  const menuItem = (label: string, run: () => void, testid: string) => <button key={testid} type="button" className="rounded px-2 py-1 text-left text-[12px] hover:bg-surface-3" data-testid={testid} onClick={() => { setAddOpen(null); run(); }}>{label}</button>;
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface" data-testid="seq-editor">
      <div className="relative flex shrink-0 flex-wrap items-center gap-0.5 border-b border-line px-2 py-1">
        <span className="mr-2 text-[11.5px] font-extrabold uppercase tracking-[0.8px] text-muted">Video Sequencer</span>
        <TB testid="seq-add" active={addOpen === 'add'} onClick={() => setAddOpen((v) => (v === 'add' ? null : 'add'))}><Ico name="plus" size={14} /> Add</TB>
        <TB testid="seq-add-effect" active={addOpen === 'effect'} onClick={() => setAddOpen((v) => (v === 'effect' ? null : 'effect'))}>Effect</TB>
        <div className="mx-1 h-4 w-px bg-line" />
        <TB testid="seq-cut" onClick={() => cutAtPlayhead()} title="Cut the selected strips (or all under the playhead) at the playhead (K)">Cut</TB>
        <TB testid="seq-delete" onClick={() => deleteSelected(false)} title="Delete (X)"><Ico name="delete" size={14} /></TB>
        <TB testid="seq-ripple" onClick={() => deleteSelected(true)} title="Ripple delete: close the gap (Shift+X)">Ripple</TB>
        <TB testid="seq-duplicate" onClick={() => duplicateSelected()} title="Duplicate (Shift+D)"><Ico name="duplicate" size={14} /></TB>
        <TB testid="seq-mute-btn" onClick={() => toggleSelected('mute')} title="Mute / unmute (H)"><Ico name="eyeoff" size={14} /></TB>
        <TB testid="seq-lock-btn" onClick={() => toggleSelected('lock')} title="Lock / unlock (L)">Lock</TB>
        <TB testid="seq-snap" active={ui.snap} onClick={() => useSeqUI.setState({ snap: !ui.snap })} title="Snap to strip edges and the playhead"><Ico name="snap" size={14} /></TB>
        <div className="mx-1 h-4 w-px bg-line" />
        <select value={fmt} onChange={(e) => setFmt(e.target.value as 'mp4')} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[11.5px]" data-testid="seq-format">
          <option value="mp4">MP4 (H.264 + AAC)</option>
          <option value="webm">WebM (VP9 + Opus)</option>
          <option value="png">PNG frames (ZIP)</option>
        </select>
        <TB testid="seq-export" onClick={() => void doExport()} title="Render the range and encode it"><Ico name="render" size={14} /> Export</TB>
        {exp && <span className={cx('ml-1 max-w-[460px] truncate font-mono text-[11px]', exp.error ? 'text-err' : 'text-accent-hi')} data-testid="seq-export-status" title={exp.error ?? exp.status}>{exp.error ?? exp.status}</span>}
        {exp && !exp.result && !exp.error && <TB onClick={() => { job.current.cancelled = true; }}>Stop</TB>}
        {exp?.result && <TB testid="seq-save" onClick={save}>Save {exp.result.name.split('.').pop()?.toUpperCase()}</TB>}
        {ui.busy && <span className="ml-1 text-[11px] text-muted">{ui.busy}</span>}
        <div className="flex-1" />
        <TB onClick={() => useSeqUI.setState({ open: false, playing: false })} title="Back to the 3D viewport" testid="seq-close"><Ico name="close" size={14} /></TB>
        <input ref={fileRef} type="file" multiple hidden accept="image/*,video/*,audio/*" data-testid="seq-file" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void addFiles(f); }} />
        <input ref={seqRef} type="file" multiple hidden accept="image/*" data-testid="seq-file-sequence" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void addFiles(f, { sequence: true }); }} />
        {addOpen === 'add' && (
          <div className="absolute left-2 top-8 z-30 flex w-[220px] flex-col rounded-lg border border-line-strong bg-surface-2 p-1 shadow-xl" data-testid="seq-add-menu">
            {menuItem('Scene (this Studio scene)', () => addNewStrip('scene'), 'seq-add-scene')}
            {menuItem('Image / Movie / Sound…', () => fileRef.current?.click(), 'seq-add-media')}
            {menuItem('Image sequence…', () => seqRef.current?.click(), 'seq-add-imageseq')}
            {menuItem('Color', () => addNewStrip('color'), 'seq-add-color')}
            {menuItem('Text', () => addNewStrip('text'), 'seq-add-text')}
            {menuItem('Adjustment layer', () => addNewStrip('adjustment'), 'seq-add-adjustment')}
          </div>
        )}
        {addOpen === 'effect' && (
          <div className="absolute left-16 top-8 z-30 flex w-[220px] flex-col rounded-lg border border-line-strong bg-surface-2 p-1 shadow-xl" data-testid="seq-effect-menu">
            <span className="px-2 py-0.5 text-[10.5px] text-faint">Between two selected strips</span>
            {([['cross', 'Cross fade'], ['gammacross', 'Gamma cross'], ['wipe', 'Wipe'], ['add', 'Add'], ['subtract', 'Subtract'], ['multiply', 'Multiply'], ['alphaover', 'Alpha over'], ['alphaunder', 'Alpha under']] as const).map(([k, l]) => menuItem(l, () => addEffectStrip(k), `seq-effect-${k}`))}
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-[1.15] flex-col"><Monitor seq={seq} /></div>
          <div className="min-h-[200px] flex-1 border-t border-line-strong"><TimelineArea seq={seq} /></div>
        </div>
        <aside className="w-[280px] shrink-0 overflow-y-auto border-l border-line bg-surface px-3 py-2">
          {active ? <StripProps key={active.id} s={active} seq={seq} /> : (
            <div className="text-[12px] text-muted" data-testid="seq-props-empty">
              <p className="m-0 mb-2">Add strips with <b>Add</b>, or drop files on the timeline. Click a strip to edit it; Shift+click selects more.</p>
              <p className="m-0 mb-1"><b>K</b> cut · <b>X</b> delete · <b>Shift+X</b> ripple delete · <b>Shift+D</b> duplicate · <b>H</b> mute · <b>L</b> lock · <b>Space</b> play · <b>Ctrl+wheel</b> zoom · <b>Home</b> view all</p>
              <p className="m-0">Output {outputSize(doc).w}×{outputSize(doc).h} @ {timelineOf(doc).fps} fps (Scene tab render settings).</p>
            </div>
          )}
        </aside>
      </div>
      <DropZone />
    </div>
  );
}

function DropZone() {
  useEffect(() => {
    const el = document.querySelector('[data-testid=seq-editor]') as HTMLElement | null;
    if (!el) return;
    const over = (e: DragEvent) => { e.preventDefault(); };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) void addFiles(files);
      else fail('Drop image, movie or sound files.');
    };
    el.addEventListener('dragover', over);
    el.addEventListener('drop', drop, true);
    return () => { el.removeEventListener('dragover', over); el.removeEventListener('drop', drop, true); };
  }, []);
  return null;
}
