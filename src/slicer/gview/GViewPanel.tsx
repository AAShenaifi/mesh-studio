// "G-code Viewer" tab: open any .gcode/.gco/.nc/.g/.bgcode file (or drop it), 3D preview with the
// full set of colour schemes / layer range / playback, a text editor with search-replace and
// jump-to-layer, and the post-processing tools (resume from layer, object skip labels, heat soak,
// validate) from gtools.ts. Self-contained: its own store (gstore.ts), independent of the
// Prepare/Preview tabs' slice-result viewer.
import { useEffect, useMemo, useRef, useState } from 'react';
import { IS_WEB } from '../../platform';
import { Ico } from '../../ui/Ico';
import { Button } from '../../ui/primitives';
import { saveBlob } from '../../features/export/writers';
import { GFEATURES } from './gparse';
import { useGWork, layerOfLine } from './gstore';
import { GViewCanvas, TOOL_COLORS, colorRange } from './GViewCanvas';
import { heatSoak, labelObjects, resumeFromLayer, validateGcode, type Issue } from './gtools';
import { useSlicerStore } from '../store';
import { useSliceDialogs } from '../ui/dialogs';

const COLOR_OPTIONS: Array<[import('./gstore').GColor, string]> = [
  ['feature', 'Line type'], ['tool', 'Tool'], ['object', 'Object'], ['speed', 'Speed'],
  ['temp', 'Temperature'], ['flow', 'Flow / power'], ['fan', 'Fan'], ['width', 'Width'], ['height', 'Height'], ['layer', 'Layer time'],
];

function fmtTime(s: number) {
  if (!Number.isFinite(s)) return '—';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.round(s % 60);
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(sec).padStart(2, '0')}s`;
}

/** Opens a file (from an <input> or a drop) by extension; decodes .bgcode in the worker. */
async function openFile(file: File) {
  const g = useGWork.getState();
  if (/\.bgcode$/i.test(file.name)) {
    await g.loadBytes(file.name, await file.arrayBuffer());
  } else {
    await g.load(file.name, await file.text(), 'file');
  }
}

function Dropzone() {
  const [over, setOver] = useState(false);
  const name = useGWork((s) => s.name);
  const parsing = useGWork((s) => s.parsing);
  const error = useGWork((s) => s.error);
  const inputRef = useRef<HTMLInputElement>(null);
  const sliced = useSlicerStore((s) => s.result?.gcode ?? null);
  return (
    <div
      className={`flex flex-1 flex-col items-center justify-center gap-2 rounded-ui border-2 border-dashed p-6 text-center text-[13px] ${over ? 'border-accent bg-accent/10' : 'border-line text-faint'}`}
      data-testid="gview-dropzone"
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault(); setOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void openFile(f);
      }}
    >
      <Ico name="folder" size={28} />
      <p className="m-0">Drop a .gcode / .gco / .nc / .g / .bgcode file here, or</p>
      <div className="flex flex-wrap justify-center gap-2">
        {sliced && <Button variant="primary" data-testid="gview-open-slice" onClick={() => void useGWork.getState().load('Current slice.gcode', sliced, 'slice')}>Open the current slice</Button>}
        <Button onClick={() => inputRef.current?.click()}>Choose a file…</Button>
      </div>
      <input ref={inputRef} type="file" accept=".gcode,.gco,.nc,.g,.bgcode,.mpf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void openFile(f); e.target.value = ''; }} data-testid="gview-file-input" />
      {parsing !== null && <p className="m-0 font-mono text-[12px]">Parsing {name}… {Math.round(parsing * 100)}%</p>}
      {error && <p className="m-0 text-err">{error}</p>}
    </div>
  );
}

function Toolbar() {
  const color = useGWork((s) => s.color);
  const showTravel = useGWork((s) => s.showTravel);
  const showRetracts = useGWork((s) => s.showRetracts);
  const playing = useGWork((s) => s.playing);
  const speed = useGWork((s) => s.speed);
  const name = useGWork((s) => s.name);
  const parsed = useGWork((s) => s.parsed);
  const set = useGWork((s) => s.set);
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2" data-testid="gview-toolbar">
      <b className="truncate text-[12.5px]" title={name}>{name || 'No file open'}</b>
      <div className="flex-1" />
      <label className="flex items-center gap-1 text-[12px]">
        Colour
        <select value={color} onChange={(e) => set({ color: e.target.value as import('./gstore').GColor })} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" data-testid="gview-color">
          {COLOR_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-1 text-[12px]"><input type="checkbox" checked={showTravel} onChange={(e) => set({ showTravel: e.target.checked })} /> Travel</label>
      <label className="flex items-center gap-1 text-[12px]"><input type="checkbox" checked={showRetracts} onChange={(e) => set({ showRetracts: e.target.checked })} /> Retracts</label>
      <Button
        className="!min-h-8"
        disabled={!parsed}
        data-testid="gview-play"
        onClick={() => set({ playing: !playing, clock: playing ? Infinity : 0 })}
      >
        <Ico name={playing ? 'pause' : 'play'} size={14} /> {playing ? 'Pause' : 'Play'}
      </Button>
      <label className="flex items-center gap-1 text-[12px]">
        Speed
        <select value={speed} onChange={(e) => set({ speed: +e.target.value })} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" data-testid="gview-speed">
          {[1, 5, 20, 60, 200].map((v) => <option key={v} value={v}>{v}×</option>)}
        </select>
      </label>
      <Button
        className="!min-h-8"
        disabled={!parsed}
        onClick={() => saveBlob(name || 'output.gcode', useGWork.getState().text(), 'text/plain')}
        data-testid="gview-download"
      >
        Download
      </Button>
      {!IS_WEB && <Button
        className="!min-h-8"
        disabled={!parsed}
        onClick={() => useSliceDialogs.getState().open('send')}
        title="Reuses the Slice tab's Moonraker / OctoPrint / PrusaLink connections"
        data-testid="gview-send"
      >
        Send to printer…
      </Button>}
    </div>
  );
}

/** Animates the playback clock. */
function Playback() {
  const playing = useGWork((s) => s.playing);
  const speed = useGWork((s) => s.speed);
  const parsed = useGWork((s) => s.parsed);
  useEffect(() => {
    if (!playing || !parsed) return;
    let raf = 0, last = performance.now();
    const step = (now: number) => {
      const dt = (now - last) / 1000; last = now;
      const g = useGWork.getState();
      const clock0 = Number.isFinite(g.clock) ? g.clock : 0;
      const total = g.parsed?.time ?? 0;
      const next = clock0 + dt * speed;
      if (next >= total) { g.set({ clock: total, playing: false }); return; }
      g.set({ clock: next });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, parsed]);
  return null;
}

function LayerPanel() {
  const parsed = useGWork((s) => s.parsed);
  const range = useGWork((s) => s.range);
  const set = useGWork((s) => s.set);
  const hidden = useGWork((s) => s.hidden);
  const hiddenObjects = useGWork((s) => s.hiddenObjects);
  if (!parsed) return null;
  const L = parsed.layers.length;
  const totalHeight = parsed.bounds[5] - parsed.bounds[2];
  return (
    <aside className="flex w-[260px] shrink-0 flex-col gap-2 overflow-y-auto border-l border-line bg-surface p-3 text-[12.5px]" data-testid="gview-side">
      <div>
        <div className="mb-1 flex items-center justify-between">
          <b>Layers</b>
          <span className="font-mono text-faint" data-testid="gview-layercount">{range[1] + 1}/{L} · {totalHeight.toFixed(2)} mm total</span>
        </div>
        <input type="range" aria-label="Top layer" min={0} max={Math.max(0, L - 1)} value={range[1]} onChange={(e) => set({ range: [Math.min(range[0], +e.target.value), +e.target.value] })} className="w-full accent-accent-hi" data-testid="gview-top" />
        <input type="range" aria-label="Bottom layer" min={0} max={Math.max(0, L - 1)} value={range[0]} onChange={(e) => set({ range: [+e.target.value, Math.max(range[1], +e.target.value)] })} className="w-full accent-[#56cfe1]" data-testid="gview-bottom" />
        <div className="flex justify-between font-mono text-[11px] text-faint"><span>{range[0] + 1}</span><span>{range[1] + 1}</span></div>
        <button type="button" className="text-[12px] font-bold text-accent-soft" onClick={() => set({ range: [0, L - 1] })}>All layers</button>
      </div>
      <div>
        <b className="mb-1 block">Playback</b>
        <input
          type="range"
          aria-label="Playback clock"
          min={0}
          max={parsed.time || 1}
          step={0.1}
          value={Number.isFinite(useGWork.getState().clock) ? useGWork.getState().clock : parsed.time}
          onChange={(e) => set({ clock: +e.target.value })}
          className="w-full accent-accent-hi"
          data-testid="gview-clock"
        />
        <div className="flex justify-between font-mono text-[11px] text-faint"><span>{fmtTime(useGWork((s) => s.clock))}</span><span>{fmtTime(parsed.time)}</span></div>
      </div>
      <details open>
        <summary className="cursor-pointer font-bold">Feature visibility</summary>
        <div className="mt-1 flex flex-col gap-0.5">
          {GFEATURES.map((f, i) => {
            const t = parsed.featureTime[i] ?? 0;
            if (!t && !parsed.featureLength[i]) return null;
            const h = hidden.includes(i);
            return (
              <button key={f.id} type="button" className={`flex items-center justify-between gap-2 rounded px-1 text-left hover:bg-surface-3 ${h ? 'opacity-40' : ''}`} onClick={() => set({ hidden: h ? hidden.filter((x) => x !== i) : [...hidden, i] })}>
                <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-sm" style={{ background: f.color }} />{f.label}</span>
                <Ico name="eye" size={13} className={h ? 'opacity-30' : ''} />
              </button>
            );
          })}
        </div>
      </details>
      {parsed.objects.length > 0 && (
        <details open>
          <summary className="cursor-pointer font-bold">Objects ({parsed.objects.length})</summary>
          <div className="mt-1 flex flex-col gap-0.5">
            {parsed.objects.map((o, i) => {
              const h = hiddenObjects.includes(i);
              return (
                <button key={o.id} type="button" className={`flex items-center justify-between gap-2 rounded px-1 text-left hover:bg-surface-3 ${h ? 'opacity-40' : ''}`} onClick={() => set({ hiddenObjects: h ? hiddenObjects.filter((x) => x !== i) : [...hiddenObjects, i] })}>
                  <span className="truncate">{o.name}</span>
                  <Ico name="eye" size={13} className={h ? 'opacity-30' : ''} />
                </button>
              );
            })}
          </div>
        </details>
      )}
      <GColorLegend />
      <Tools />
    </aside>
  );
}

function GColorLegend() {
  const color = useGWork((s) => s.color);
  const parsed = useGWork((s) => s.parsed);
  if (!parsed || color === 'feature' || color === 'tool' || color === 'object') return null;
  const [lo, hi] = colorRange(parsed, color);
  return (
    <div>
      <div className="h-2 rounded-full" style={{ background: 'linear-gradient(90deg,#30123b,#2688e6,#21d19f,#f2dc33,#eb4526)' }} />
      <div className="flex justify-between font-mono text-[11px] text-faint"><span>{lo.toFixed(1)}</span><span>{hi.toFixed(1)}</span></div>
    </div>
  );
}

/** Resume-from-layer / object-skip / heat-soak / validate tools (gtools.ts), applied to the open document. */
function Tools() {
  const parsed = useGWork((s) => s.parsed);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const firmware = useSlicerStore((s) => s.printer().firmware) || 'marlin';
  if (!parsed) return null;
  const range = useGWork.getState().range;
  const run = (label: string, fn: () => { text: string; note?: string }) => {
    setBusy(label);
    try {
      const { text, note } = fn();
      const g = useGWork.getState();
      g.set({ lines: text.split('\n'), rev: g.rev + 1 });
      void g.reparse();
      if (note) window.alert(note);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <details open>
      <summary className="cursor-pointer font-bold">Print-control tools</summary>
      <div className="mt-1 flex flex-col gap-1.5">
        <Button
          className="!min-h-8 w-full justify-start"
          disabled={busy !== null}
          data-testid="gview-resume"
          onClick={() => {
            const layer = range[1];
            const r = resumeFromLayer(useGWork.getState().text(), parsed, { layer, firmware, homeZ: false, clearance: 5, prime: 2 });
            run('resume', () => ({ text: r.text, note: r.verify.ok ? `Resume G-code built: starts at layer ${layer + 1}, verified OK.` : `Resume G-code built with warnings:\n${r.verify.messages.join('\n')}` }));
          }}
        >
          Resume from layer {range[1] + 1}…
        </Button>
        <Button
          className="!min-h-8 w-full justify-start"
          disabled={busy !== null || !parsed.objects.length}
          data-testid="gview-skip-labels"
          title={parsed.objects.length ? undefined : 'No per-object markers found in this file'}
          onClick={() => run('labels', () => { const r = labelObjects(useGWork.getState().text(), parsed, { klipper: true, m486: true }); return { text: r.text, note: `Labelled ${r.objects.length} object(s) for EXCLUDE_OBJECT (Klipper) and M486 (Marlin/Prusa).` }; })}
        >
          Add object-skip labels
        </Button>
        <Button
          className="!min-h-8 w-full justify-start"
          disabled={busy !== null}
          data-testid="gview-soak"
          onClick={() => {
            const mins = +(window.prompt('Heat-soak minutes before the first layer:', '10') ?? '');
            if (!mins || mins <= 0) return;
            run('soak', () => ({ text: heatSoak(useGWork.getState().text(), parsed, { minutes: mins, firmware }), note: `Inserted a ${mins}-minute heat soak before the first layer.` }));
          }}
        >
          Heat soak before first layer…
        </Button>
        <Button className="!min-h-8 w-full justify-start" disabled={busy !== null} data-testid="gview-validate" onClick={() => setIssues(validateGcode(useGWork.getState().text(), parsed))}>
          Validate
        </Button>
        {issues && (
          <div className="max-h-40 overflow-y-auto rounded border border-line bg-surface-2 p-1.5 text-[11.5px]" data-testid="gview-issues">
            {issues.length === 0 ? <p className="m-0 text-muted">No issues found.</p> : issues.slice(0, 50).map((it, i) => (
              <button key={i} type="button" className="block w-full truncate text-left hover:underline" title={it.message} onClick={() => useGWork.getState().set({ cursor: it.line })}>
                <span className={it.level === 'error' ? 'text-err' : it.level === 'warning' ? 'text-warn' : 'text-faint'}>[{it.level}]</span> L{it.line + 1}: {it.message}
              </button>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

const ROW_H = 18;

/** Virtualised text editor: only the visible rows (plus a buffer) are real DOM nodes, so a 50MB+
 * file with hundreds of thousands of lines stays responsive. Edits re-run the parser (gstore.edit). */
function Editor() {
  const lines = useGWork((s) => s.lines);
  const cursor = useGWork((s) => s.cursor);
  const parsed = useGWork((s) => s.parsed);
  const autoApply = useGWork((s) => s.autoApply);
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [matches, setMatches] = useState<number[]>([]);
  const [matchIdx, setMatchIdx] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (cursor < 0 || !containerRef.current) return;
    const top = cursor * ROW_H;
    const el = containerRef.current;
    if (top < el.scrollTop || top > el.scrollTop + el.clientHeight - ROW_H) el.scrollTop = Math.max(0, top - el.clientHeight / 2);
  }, [cursor]);

  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 10);
  const visibleCount = Math.ceil(height / ROW_H) + 20;
  const end = Math.min(lines.length, start + visibleCount);
  const rows = useMemo(() => lines.slice(start, end), [lines, start, end]);

  const search = () => {
    if (!query) { setMatches([]); return; }
    const re = useRegex ? new RegExp(query, 'i') : null;
    const out: number[] = [];
    for (let i = 0; i < lines.length && out.length < 5000; i++) {
      const l = lines[i]!;
      if (re ? re.test(l) : l.toLowerCase().includes(query.toLowerCase())) out.push(i);
    }
    setMatches(out);
    setMatchIdx(0);
    if (out.length) useGWork.getState().set({ cursor: out[0]! });
  };

  const replaceAll = () => {
    if (!matches.length) return;
    const g = useGWork.getState();
    const re = useRegex ? new RegExp(query, 'gi') : null;
    const hit = new Set(matches);
    const next = g.lines.map((l, i) => (hit.has(i) ? (re ? l.replace(re, replacement) : l.split(query).join(replacement)) : l));
    g.set({ lines: next, rev: g.rev + 1, undoStack: [...g.undoStack, { at: 0, removed: g.lines, inserted: next, label: 'Replace all' }], redoStack: [] });
    if (autoApply) void g.reparse();
    setMatches([]);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="gview-editor">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-surface-2 px-2 py-1.5">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="w-36 rounded border border-line bg-surface px-1.5 py-0.5 text-[12px]" data-testid="gview-search" onKeyDown={(e) => e.key === 'Enter' && search()} />
        <input value={replacement} onChange={(e) => setReplacement(e.target.value)} placeholder="Replace" className="w-32 rounded border border-line bg-surface px-1.5 py-0.5 text-[12px]" data-testid="gview-replace" />
        <label className="flex items-center gap-1 text-[11.5px]"><input type="checkbox" checked={useRegex} onChange={(e) => setUseRegex(e.target.checked)} /> regex</label>
        <Button className="!min-h-7" onClick={search} data-testid="gview-find-btn">Find</Button>
        <Button className="!min-h-7" disabled={!matches.length} onClick={() => { const i = (matchIdx + 1) % matches.length; setMatchIdx(i); useGWork.getState().set({ cursor: matches[i]! }); }}>Next</Button>
        <Button className="!min-h-7" disabled={!matches.length} onClick={replaceAll} data-testid="gview-replace-all">Replace all ({matches.length})</Button>
        <span className="text-[11.5px] text-faint">{matches.length ? `${matchIdx + 1}/${matches.length}` : ''}</span>
        <div className="flex-1" />
        <label className="flex items-center gap-1 text-[11.5px]" title="Re-parse the preview after each edit"><input type="checkbox" checked={autoApply} onChange={(e) => useGWork.getState().set({ autoApply: e.target.checked })} /> Auto-apply</label>
        <Button className="!min-h-7" disabled={!useGWork.getState().undoStack.length} onClick={() => useGWork.getState().undo()}>Undo</Button>
        <Button className="!min-h-7" disabled={!useGWork.getState().redoStack.length} onClick={() => useGWork.getState().redo()}>Redo</Button>
        <Button className="!min-h-7" onClick={() => void useGWork.getState().reparse()} data-testid="gview-apply">Apply ▸ re-parse</Button>
      </div>
      <div ref={containerRef} className="relative min-h-0 flex-1 overflow-y-auto overflow-x-auto bg-page font-mono text-[12px]" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} data-testid="gview-editor-scroll">
        <div style={{ height: lines.length * ROW_H, position: 'relative' }}>
          <div style={{ position: 'absolute', top: start * ROW_H, left: 0, right: 0 }}>
            {rows.map((l, i) => {
              const idx = start + i;
              const layer = parsed ? layerOfLine(parsed, idx) : -1;
              return (
                <div
                  key={idx}
                  className={`flex cursor-text whitespace-pre px-2 hover:bg-surface-2/60 ${idx === cursor ? 'bg-accent/15' : ''} ${matches.includes(idx) ? 'outline outline-1 outline-warn' : ''}`}
                  style={{ height: ROW_H, lineHeight: `${ROW_H}px` }}
                  onClick={() => useGWork.getState().set({ cursor: idx })}
                >
                  <span className="mr-2 inline-block w-16 shrink-0 select-none text-right text-faint">{idx + 1}{layer >= 0 ? <span className="ml-1 text-[9.5px] text-accent-soft">L{layer + 1}</span> : null}</span>
                  <input
                    className="min-w-0 flex-1 bg-transparent outline-none"
                    value={l}
                    onChange={(e) => useGWork.getState().edit(idx, 1, [e.target.value], 'Edit line')}
                    onFocus={() => useGWork.getState().set({ cursor: idx })}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function GViewPanel() {
  const parsed = useGWork((s) => s.parsed);
  const bgcode = useGWork((s) => s.bgcode);
  const [showEditor, setShowEditor] = useState(false);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="gview-panel">
      <Playback />
      <Toolbar />
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-h-0 flex-1 flex-col">
          {!parsed ? (
            <div className="flex flex-1 p-4"><Dropzone /></div>
          ) : (
            <>
              <div className="relative min-h-[45%] flex-1">
                <GViewCanvas />
                {bgcode && <div className="absolute left-3 top-3 z-10 rounded-[8px] border border-line bg-surface/90 px-2 py-1 text-[11.5px] backdrop-blur" data-testid="gview-bgcode-badge">Prusa .bgcode decoded · {bgcode.thumbnails.length} thumbnail(s){bgcode.badChecksums ? ` · ${bgcode.badChecksums} bad CRC` : ''}</div>}
                <div className="absolute bottom-3 left-3 z-10 flex gap-2">
                  <button type="button" className="rounded-[8px] border border-line bg-surface/90 px-2 py-1 text-[11.5px] font-bold backdrop-blur" onClick={() => setShowEditor((v) => !v)} data-testid="gview-toggle-editor">{showEditor ? 'Hide text editor' : 'Show text editor'}</button>
                  <button type="button" className="rounded-[8px] border border-line bg-surface/90 px-2 py-1 text-[11.5px] font-bold backdrop-blur" onClick={() => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.gcode,.gco,.nc,.g,.bgcode,.mpf'; i.onchange = () => i.files?.[0] && void openFile(i.files[0]); i.click(); }}>Open another file</button>
                </div>
              </div>
              {showEditor && <div className="h-[40%] border-t border-line"><Editor /></div>}
            </>
          )}
        </div>
        {parsed && <LayerPanel />}
      </div>
    </div>
  );
}

/** Toolchange / tool colour swatch, used by the printer-connection file list preview thumbnails (future use). */
export { TOOL_COLORS };
