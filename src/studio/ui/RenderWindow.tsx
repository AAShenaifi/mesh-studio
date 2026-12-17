import { useEffect, useRef, useState } from 'react';
import { Ico } from '../../ui/Ico';
import { saveBlob, safeName } from '../../features/export/writers';
import { renderAnimation, renderSize, renderStill, type RenderJob } from '../render/renderImage';
import { renderOf, timelineOf, useStudio } from '../store';

/** Blender-style render result window: progress, the image, save. */
export function RenderWindow() {
  const kind = useStudio((s) => s.renderWindow);
  const doc = useStudio((s) => s.doc);
  const [status, setStatus] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [done, setDone] = useState<HTMLCanvasElement | Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [format, setFormat] = useState<'mp4' | 'png'>('mp4');
  const [started, setStarted] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const job = useRef<RenderJob>({ cancelled: false });
  const t0 = useRef(0);

  const show = (c: HTMLCanvasElement) => {
    const h = holder.current;
    if (!h) return;
    if (h.firstChild !== c) { h.innerHTML = ''; c.className = 'h-full w-full object-contain'; c.dataset.testid = 'render-result'; h.appendChild(c); }
  };

  const start = async () => {
    setStarted(true);
    setDone(null);
    setError(null);
    setNote(null);
    job.current = { cancelled: false };
    t0.current = performance.now();
    const fmt = (s: number) => (s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
    try {
      if (kind === 'still') {
        const c = await renderStill(job.current, (p) => { if (p.note) { setNote(p.note); return; } show(p.canvas); setStatus(`Sample ${Math.floor(p.samples)} / ${p.total} · ${fmt((performance.now() - t0.current) / 1000)}`); });
        show(c);
        setDone(c);
        setStatus((s) => `${job.current.cancelled ? 'Stopped' : 'Done'} · ${s.split(' · ').pop()}`);
      } else {
        const r = await renderAnimation(job.current, format, (p) => { if (p.note) { setNote(p.note); return; } show(p.canvas); setStatus(`Frame ${p.frame} / ${p.frames} · sample ${Math.floor(p.samples)} / ${p.total} · ${fmt((performance.now() - t0.current) / 1000)}`); });
        setDone(r.blob);
        setStatus(`${job.current.cancelled ? 'Stopped' : 'Done'} · ${(r.blob.size / 1e6).toFixed(1)} MB · ${fmt((performance.now() - t0.current) / 1000)}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    if (!kind) return;
    setStarted(false);
    setDone(null);
    setStatus('');
    setError(null);
    if (holder.current) holder.current.innerHTML = '';
    if (kind === 'still') void start();
    return () => { job.current.cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  if (!kind) return null;
  const { w, h } = renderSize(doc);
  const r = renderOf(doc);
  const tl = timelineOf(doc);
  const close = () => { job.current.cancelled = true; useStudio.setState({ renderWindow: null }); };
  const save = () => {
    const name = safeName(doc.name || 'render');
    if (done instanceof Blob) saveBlob(`${name}-${format === 'mp4' ? 'animation.mp4' : 'frames.zip'}`, done, done.type);
    else if (done) done.toBlob((b) => b && saveBlob(`${name}.png`, b, 'image/png'), 'image/png');
  };
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/80 p-6" data-testid="render-window" role="dialog" aria-modal="true" aria-label="Render result">
      <div className="mb-2 flex items-center gap-3 rounded-lg border border-line-strong bg-surface px-3 py-2">
        <span className="text-[13px] font-bold">{kind === 'still' ? 'Render' : 'Render animation'}</span>
        <span className="font-mono text-[12px] text-muted">{w}×{h} · {r.engine === 'path' ? `path traced, ${r.samples} samples` : 'fast'}{kind === 'animation' ? ` · frames ${tl.start}–${tl.end} @ ${tl.fps} fps` : ''}</span>
        <span className="font-mono text-[12px] text-accent-hi" data-testid="render-status">{status}</span>
        {error && <span className="text-[12px] font-semibold text-err" role="alert">{error}</span>}
        {note && <span className="text-[12px] text-warn" role="status" data-testid="render-stopped-early">{note}</span>}
        <div className="flex-1" />
        {kind === 'animation' && !started && (
          <>
            <select value={format} onChange={(e) => setFormat(e.target.value as 'mp4' | 'png')} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" data-testid="anim-format">
              <option value="mp4">MP4 video (H.264)</option>
              <option value="png">PNG frames (ZIP)</option>
            </select>
            <button type="button" className="rounded border border-accent bg-accent px-3 py-1 text-[12px] font-bold text-white" onClick={() => void start()} data-testid="anim-start">Render</button>
          </>
        )}
        {started && !done && !error && <button type="button" className="rounded border border-line bg-surface-2 px-3 py-1 text-[12px] font-bold" onClick={() => { job.current.cancelled = true; }}>Stop</button>}
        {done && <button type="button" className="rounded border border-accent bg-accent px-3 py-1 text-[12px] font-bold text-white" onClick={save} data-testid="render-save">Save {done instanceof Blob ? (format === 'mp4' ? 'MP4' : 'ZIP') : 'PNG'}</button>}
        {kind === 'still' && done && <button type="button" className="rounded border border-line bg-surface-2 px-3 py-1 text-[12px] font-bold" onClick={() => void start()}>Render again</button>}
        <button type="button" className="rounded px-2 py-1 text-[14px] text-muted hover:text-ink" onClick={close} title="Close (Esc)" aria-label="Close"><Ico name="close" size={16} /></button>
      </div>
      <div ref={holder} className="flex min-h-0 flex-1 items-center justify-center rounded-lg" style={{ background: 'repeating-conic-gradient(#2a2530 0% 25%, #221e27 0% 50%) 50% / 24px 24px' }} />
    </div>
  );
}
