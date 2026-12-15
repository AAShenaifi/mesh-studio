// Motion study timeline: keys on mate values, play / scrub, export MP4 or PNG frames.
import { useEffect, useMemo, useState } from 'react';
import { saveBlob } from '../../features/export/writers';
import { Ico } from '../../ui/Ico';
import { exportMotion } from './motion';
import { assemblyAt, effectiveValues, mateFields, trackValue } from './solve';
import { newMotion, patchMotion, removeKey, removeTrack, setKey, setTrackKeys, useAsm } from './store';
import type { MateField, MotionKey, MotionStudy, MotionTrack } from './types';

const inp = 'w-[56px] rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px]';
const sel = 'rounded-md border border-line bg-surface-2 px-1 py-0.5 text-[11.5px]';
const ib = 'rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink disabled:opacity-40';

interface KinematicSample { t: number; pos: number; vel: number; acc: number }

function sampleKinematics(track: MotionTrack, duration: number, ease: MotionStudy['ease'], steps = 80): KinematicSample[] {
  const n = Math.max(4, steps);
  const dur = Math.max(1e-4, duration);
  const dt = dur / n;
  const pos: number[] = [];
  for (let i = 0; i <= n; i++) {
    const ti = (i / n) * dur;
    pos.push(trackValue(track.keys, ti, ease) ?? 0);
  }
  const out: KinematicSample[] = [];
  for (let i = 0; i <= n; i++) {
    const ti = (i / n) * dur;
    const p = pos[i]!;
    const v =
      i === 0
        ? (pos[1]! - pos[0]!) / dt
        : i === n
          ? (pos[n]! - pos[n - 1]!) / dt
          : (pos[i + 1]! - pos[i - 1]!) / (2 * dt);
    const a =
      i === 0
        ? (pos[2]! - 2 * pos[1]! + pos[0]!) / (dt * dt)
        : i === n
          ? (pos[n]! - 2 * pos[n - 1]! + pos[n - 2]!) / (dt * dt)
          : (pos[i + 1]! - 2 * pos[i]! + pos[i - 1]!) / (dt * dt);
    out.push({ t: ti, pos: p, vel: v, acc: a });
  }
  return out;
}

function polylinePath(samples: KinematicSample[], pick: (s: KinematicSample) => number, dur: number, w: number, h: number, padX: number, padY: number): { d: string; min: number; max: number } {
  let min = Infinity, max = -Infinity;
  for (const s of samples) {
    const v = pick(s);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) { min = 0; max = 1; }
  const span = Math.abs(max - min) < 1e-6 ? 1 : max - min;
  const iw = w - padX * 2;
  const ih = h - padY * 2;
  const pts = samples.map((s) => {
    const x = padX + (s.t / Math.max(1e-4, dur)) * iw;
    const y = padY + ih - ((pick(s) - min) / span) * ih;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return { d: pts.join(' '), min, max };
}

export function MotionPanel() {
  const asm = useAsm((s) => s.asm);
  const t = useAsm((s) => s.motionT);
  const playing = useAsm((s) => s.playing);
  const selMate = useAsm((s) => s.selectedMate);
  const mo = asm.motion ?? newMotion();
  const movable = asm.mates.filter((m) => mateFields(m).length && !m.suppressed);
  const [mate, setMate] = useState('');
  const m = movable.find((x) => x.id === (mate || selMate)) ?? movable[0];
  const [field, setField] = useState<MateField>('angle');
  const f: MateField = m && mateFields(m).includes(field) ? field : (m ? mateFields(m)[0]! : 'angle');
  const cur = m ? effectiveValues(assemblyAt(asm, t)).values[m.id]![f] : 0;
  const [val, setVal] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [motorOpen, setMotorOpen] = useState(false);
  const [motorKind, setMotorKind] = useState<'const' | 'sine'>('const');
  const [motorSpeed, setMotorSpeed] = useState(15); // RPM for angle, mm/s for offset
  const [motorAmp, setMotorAmp] = useState(45);
  const [motorFreq, setMotorFreq] = useState(0.5);
  const [plotOpen, setPlotOpen] = useState(false);
  useEffect(() => setVal(String(Math.round(cur * 1000) / 1000)), [cur, m?.id, f]);

  const plotTrack = mo.tracks.find((tr) => tr.mate === m?.id && tr.field === f) ?? mo.tracks[0];
  const samples = useMemo(
    () => (plotTrack && plotTrack.keys.length >= 2 ? sampleKinematics(plotTrack, mo.duration, mo.ease, 80) : []),
    [plotTrack, mo.duration, mo.ease],
  );
  const curSample = useMemo(() => {
    if (!samples.length) return null;
    const idx = Math.max(0, Math.min(samples.length - 1, Math.round((t / Math.max(1e-4, mo.duration)) * (samples.length - 1))));
    return samples[idx]!;
  }, [samples, t, mo.duration]);

  const applyMotor = () => {
    if (!m) return;
    const dur = Math.max(0.1, mo.duration);
    const v0 = Number(val.replace(',', '.'));
    const base = Number.isFinite(v0) ? v0 : cur;
    const keys: MotionKey[] = [];
    if (motorKind === 'const') {
      // RPM -> deg/s = rpm * 6; linear offset -> mm/s directly
      const rate = f === 'angle' ? motorSpeed * 6 : motorSpeed;
      const steps = 24;
      for (let i = 0; i <= steps; i++) {
        const ti = Math.round(((i / steps) * dur) * 1000) / 1000;
        const vi = Math.round((base + rate * ti) * 1000) / 1000;
        keys.push({ t: ti, v: vi });
      }
    } else {
      const freq = Math.max(0.01, motorFreq);
      const steps = Math.max(24, Math.min(120, Math.ceil(dur * freq * 16)));
      for (let i = 0; i <= steps; i++) {
        const ti = Math.round(((i / steps) * dur) * 1000) / 1000;
        const vi = Math.round((base + motorAmp * Math.sin(2 * Math.PI * freq * ti)) * 1000) / 1000;
        keys.push({ t: ti, v: vi });
      }
    }
    setTrackKeys(m.id, f, keys);
    setMotorOpen(false);
  };

  const exportCsv = () => {
    if (!plotTrack) return;
    const steps = Math.max(20, Math.min(600, Math.round(mo.duration * mo.fps)));
    const rows = sampleKinematics(plotTrack, mo.duration, mo.ease, steps);
    const lines = ['t,position,velocity,acceleration'];
    for (const s of rows) {
      lines.push(`${s.t.toFixed(4)},${s.pos.toFixed(4)},${s.vel.toFixed(4)},${s.acc.toFixed(4)}`);
    }
    saveBlob('motion-kinematics.csv', new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
  };

  // playback
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const s = useAsm.getState();
      const d = s.asm.motion?.duration ?? 4;
      let nt = s.motionT + (now - last) / 1000;
      last = now;
      if (nt >= d) {
        if (s.asm.motion?.loop) nt %= d || 1;
        else { useAsm.setState({ motionT: d, playing: false }); return; }
      }
      useAsm.setState({ motionT: nt });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const doExport = async (fmt: 'mp4' | 'png') => {
    const c = document.querySelector('[data-testid="asm-canvas"] canvas') as HTMLCanvasElement | null;
    if (!c) return;
    setErr('');
    try {
      const r = await exportMotion(c, fmt, (i, n) => setBusy(`Frame ${i} / ${n}`));
      (window as unknown as { __lastMotionExport?: unknown }).__lastMotionExport = { name: r.name, size: r.blob.size, frames: r.frames, codec: r.codec, width: r.width, height: r.height, head: Array.from(new Uint8Array(await r.blob.slice(0, 16).arrayBuffer())) };
      saveBlob(r.name, r.blob);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy('');
  };
  const name = (id: string) => asm.mates.find((x) => x.id === id)?.name ?? '(deleted)';
  const pct = (x: number) => `${(x / (mo.duration || 1)) * 100}%`;
  return (
    <div className="flex max-h-[340px] shrink-0 flex-col gap-1.5 overflow-y-auto border-t border-line bg-surface px-3 py-2 text-[12px]" data-testid="asm-motion">
      <div className="flex flex-wrap items-center gap-1.5">
        <strong className="mr-1 text-[11.5px] uppercase tracking-[0.9px] text-muted">Motion study</strong>
        <button type="button" className={ib} aria-label="To start" onClick={() => useAsm.setState({ motionT: 0 })}><Ico name="skipstart" size={15} /></button>
        <button type="button" className={ib} aria-label={playing ? 'Pause' : 'Play'} data-testid="asm-motion-play" disabled={!mo.tracks.length} onClick={() => useAsm.setState({ playing: !playing, motionT: !playing && t >= mo.duration ? 0 : t })}><Ico name={playing ? 'pause' : 'play'} size={15} /></button>
        <button type="button" className={ib} aria-label="To end" onClick={() => useAsm.setState({ motionT: mo.duration })}><Ico name="skipend" size={15} /></button>
        <span className="w-[86px] font-mono text-[11.5px]" data-testid="asm-motion-time">{t.toFixed(2)} / {mo.duration.toFixed(1)} s</span>
        <label className="flex items-center gap-1">Length s<input className={inp} type="number" min={0.1} step={0.5} value={mo.duration} data-testid="asm-motion-dur" onChange={(e) => { const v = Number(e.target.value); if (v > 0) patchMotion({ duration: v }); }} /></label>
        <label className="flex items-center gap-1">FPS<input className={inp} type="number" min={1} max={120} value={mo.fps} data-testid="asm-motion-fps" onChange={(e) => { const v = Number(e.target.value); if (v >= 1) patchMotion({ fps: v }); }} /></label>
        <select className={sel} value={mo.ease} aria-label="Interpolation" onChange={(e) => patchMotion({ ease: e.target.value as 'linear' | 'smooth' })}><option value="linear">Linear</option><option value="smooth">Ease in / out</option></select>
        <label className="flex items-center gap-1"><input type="checkbox" checked={mo.loop} onChange={(e) => patchMotion({ loop: e.target.checked })} />Loop</label>
        <span className="ml-auto flex items-center gap-1">
          {busy && <span className="text-muted">{busy}</span>}
          <button type="button" className="rounded-md border border-line px-2 py-0.5 font-bold text-muted hover:bg-surface-3 hover:text-ink disabled:opacity-40" data-testid="asm-motion-mp4" disabled={!!busy || !mo.tracks.length} onClick={() => void doExport('mp4')}>Export MP4</button>
          <button type="button" className="rounded-md border border-line px-2 py-0.5 font-bold text-muted hover:bg-surface-3 hover:text-ink disabled:opacity-40" data-testid="asm-motion-png" disabled={!!busy || !mo.tracks.length} onClick={() => void doExport('png')}>PNG frames</button>
          <button type="button" className={ib} aria-label="Close motion study" onClick={() => useAsm.setState({ motionOpen: false, playing: false })}><Ico name="close" size={14} /></button>
        </span>
      </div>
      {err && <p className="m-0 text-err">{err}</p>}
      <div className="relative h-6">
        <input type="range" min={0} max={mo.duration} step={0.001} value={Math.min(t, mo.duration)} data-testid="asm-motion-scrub" aria-label="Time" onChange={(e) => useAsm.setState({ motionT: Number(e.target.value), playing: false })} className="absolute inset-x-0 top-1 w-full" />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-muted">Key</span>
        <select className={sel} value={m?.id ?? ''} data-testid="asm-motion-mate" onChange={(e) => setMate(e.target.value)}>{movable.length ? movable.map((x) => <option key={x.id} value={x.id}>{x.name}</option>) : <option value="">Add a revolute / slider mate</option>}</select>
        {m && mateFields(m).length > 1 && <select className={sel} value={f} onChange={(e) => setField(e.target.value as MateField)}><option value="angle">angle °</option><option value="offset">travel mm</option></select>}
        <span className="text-muted">{f === 'angle' ? '°' : m?.type === 'planar' ? 'Gap (mm)' : 'mm'}</span>
        <input className={inp} value={val} data-testid="asm-motion-value" onChange={(e) => setVal(e.target.value)} />
        <button type="button" className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 font-bold text-muted hover:bg-surface-3 hover:text-ink disabled:opacity-40" disabled={!m} data-testid="asm-motion-key" onClick={() => { const v = Number(val.replace(',', '.')); if (m && Number.isFinite(v)) setKey(m.id, f, Math.round(t * 1000) / 1000, v); }}><Ico name="key" size={13} /> Key at {t.toFixed(2)} s</button>
        <button type="button" className={`rounded-md border px-2 py-0.5 font-bold disabled:opacity-40 ${motorOpen ? 'border-accent-soft bg-accent-soft/20 text-ink' : 'border-line text-muted hover:bg-surface-3 hover:text-ink'}`} disabled={!m} data-testid="asm-motor-toggle" onClick={() => setMotorOpen((v) => !v)}>+ Motor</button>
        <button type="button" className={`rounded-md border px-2 py-0.5 font-bold disabled:opacity-40 ${plotOpen ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200' : 'border-line text-muted hover:bg-surface-3 hover:text-ink'}`} disabled={!mo.tracks.length} data-testid="asm-plot-toggle" onClick={() => setPlotOpen((v) => !v)}>Plot</button>
        {!mo.tracks.length && <span className="text-faint">Set a key at 0 s and another later on, or add a Motor, then press play.</span>}
      </div>
      {motorOpen && m && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-surface-2/60 px-2 py-1 text-[11.5px]" data-testid="asm-motor-panel">
          <span className="font-bold text-accent-soft">Motor</span>
          <select className={sel} value={motorKind} data-testid="asm-motor-kind" onChange={(e) => setMotorKind(e.target.value as 'const' | 'sine')}>
            <option value="const">Constant speed</option>
            <option value="sine">Oscillating sine</option>
          </select>
          {motorKind === 'const' ? (
            <label className="flex items-center gap-1">
              {f === 'angle' ? 'RPM' : 'mm/s'}
              <input className={inp} type="number" step={1} value={motorSpeed} data-testid="asm-motor-speed" onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setMotorSpeed(v); }} />
            </label>
          ) : (
            <>
              <label className="flex items-center gap-1">
                Amp ({f === 'angle' ? '°' : 'mm'})
                <input className={inp} type="number" step={1} value={motorAmp} data-testid="asm-motor-amp" onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setMotorAmp(v); }} />
              </label>
              <label className="flex items-center gap-1">
                Freq (Hz)
                <input className={inp} type="number" min={0.05} step={0.1} value={motorFreq} data-testid="asm-motor-freq" onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0) setMotorFreq(v); }} />
              </label>
            </>
          )}
          <button type="button" className="rounded-md bg-accent px-2 py-0.5 font-bold text-white hover:opacity-90" data-testid="asm-motor-apply" onClick={applyMotor}>Generate keys</button>
        </div>
      )}
      {plotOpen && plotTrack && samples.length > 1 && (() => {
        const W = 420, H = 104, px = 8, py = 10;
        const posCurve = polylinePath(samples, (s) => s.pos, mo.duration, W, H, px, py);
        const velCurve = polylinePath(samples, (s) => s.vel, mo.duration, W, H, px, py);
        const playX = px + (Math.min(t, mo.duration) / Math.max(1e-4, mo.duration)) * (W - px * 2);
        const unit = plotTrack.field === 'angle' ? '°' : 'mm';
        return (
          <div className="flex flex-col gap-1 rounded-md border border-line bg-surface-2/50 p-2" data-testid="asm-kinematic-plot">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="font-bold text-ink">{name(plotTrack.mate)} · {plotTrack.field}</span>
              <span className="inline-flex items-center gap-1 text-[#a78bfa]"><span className="inline-block h-0.5 w-3 bg-[#a78bfa]" />Pos ({posCurve.min.toFixed(1)}..{posCurve.max.toFixed(1)} {unit})</span>
              <span className="inline-flex items-center gap-1 text-[#22d3ee]"><span className="inline-block h-0.5 w-3 border-t border-dashed border-[#22d3ee]" />Vel ({velCurve.min.toFixed(1)}..{velCurve.max.toFixed(1)} {unit}/s)</span>
              {curSample && (
                <span className="font-mono text-muted">
                  p={curSample.pos.toFixed(1)}{unit} · v={curSample.vel.toFixed(1)}{unit}/s · a={curSample.acc.toFixed(1)}{unit}/s²
                </span>
              )}
              <button type="button" className="ml-auto rounded-md border border-line px-2 py-0.5 font-bold text-muted hover:bg-surface-3 hover:text-ink" data-testid="asm-motion-csv" onClick={exportCsv}>Export CSV</button>
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} className="h-[96px] w-full rounded bg-surface/80" preserveAspectRatio="none">
              <line x1={px} y1={H / 2} x2={W - px} y2={H / 2} stroke="currentColor" strokeOpacity={0.12} />
              <polyline fill="none" stroke="#a78bfa" strokeWidth={2} points={posCurve.d} />
              <polyline fill="none" stroke="#22d3ee" strokeWidth={1.6} strokeDasharray="4 3" points={velCurve.d} />
              <line x1={playX} y1={2} x2={playX} y2={H - 2} stroke="#ffd166" strokeWidth={1.2} />
            </svg>
          </div>
        );
      })()}
      <ul className="m-0 list-none p-0" data-testid="asm-motion-tracks">
        {mo.tracks.map((tr) => {
          const tm = asm.mates.find((x) => x.id === tr.mate);
          const fieldLabel = tr.field === 'angle' ? 'angle' : tm?.type === 'planar' ? 'Gap (mm)' : 'travel';
          return (
          <li key={tr.id} className="flex items-center gap-2 py-0.5">
            <span className="w-[150px] shrink-0 truncate">{name(tr.mate)} · {fieldLabel}</span>
            <span className="w-[54px] shrink-0 text-right font-mono text-[11px]">{(trackValue(tr.keys, t, mo.ease) ?? 0).toFixed(1)}</span>
            <div className="relative h-4 min-w-0 flex-1 rounded bg-surface-2">
              <div className="absolute top-0 h-4 w-px bg-accent" style={{ left: pct(Math.min(t, mo.duration)) }} />
              {tr.keys.map((k) => (
                <button key={k.t} type="button" title={`${k.t} s → ${k.v} (double-click to delete)`} aria-label={`Key at ${k.t} s`} onClick={() => useAsm.setState({ motionT: k.t, playing: false })} onDoubleClick={() => removeKey(tr.id, k.t)} className="absolute top-0.5 h-3 w-3 -translate-x-1/2 rotate-45 rounded-[2px] border border-accent-hi bg-accent" style={{ left: pct(k.t) }} />
              ))}
            </div>
            <button type="button" className={ib} aria-label="Delete track" onClick={() => removeTrack(tr.id)}><Ico name="delete" size={13} /></button>
          </li>
          );
        })}
      </ul>
    </div>
  );
}
