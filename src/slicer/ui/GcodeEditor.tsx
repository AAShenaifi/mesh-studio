import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../ui/primitives';
import { parseGcode } from '../gcode/parse';
import { exportGcode } from '../exportGcode';
import { useSlicerStore } from '../store';

const MAX_WINDOW = 8000;

/**
 * G-code viewer / editor: shows one layer (or the start code) as editable text,
 * searches the whole file, jumps to layers, and re-previews after an edit.
 */
export function GcodeEditor({ layer }: { layer: number }) {
  const r = useSlicerStore((s) => s.result);
  const set = useSlicerStore((s) => s.set);
  const lines = useMemo(() => (r ? r.gcode.split('\n') : []), [r]);
  const layerLine = useMemo(() => {
    const out: number[] = [];
    // Cura ;LAYER:n, or ;LAYER_CHANGE from other slicers (same rule as the parser)
    const cura = lines.some((l) => l.startsWith(';LAYER:'));
    lines.forEach((l, i) => (cura ? l.startsWith(';LAYER:') : l.startsWith(';LAYER_CHANGE')) && out.push(i));
    return out;
  }, [lines]);
  const [start, setStart] = useState(false);
  const range = useMemo((): [number, number] => {
    if (start || !layerLine.length) return [0, Math.min(lines.length, layerLine[0] ?? lines.length, MAX_WINDOW)];
    const a = layerLine[Math.min(layer, layerLine.length - 1)]!;
    const b = layer + 1 < layerLine.length ? layerLine[layer + 1]! : lines.length;
    return [a, Math.min(b, a + MAX_WINDOW)];
  }, [start, layer, layerLine, lines.length]);
  const original = useMemo(() => lines.slice(range[0], range[1]).join('\n'), [lines, range]);
  const [draft, setDraft] = useState(original);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    setDraft(original);
    setDirty(false);
  }, [original]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<number[] | null>(null);
  const [goto, setGoto] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const pendingSel = useRef<number | null>(null);

  // select a line once the window shows it
  useEffect(() => {
    const idx = pendingSel.current;
    const ta = area.current;
    // wait until the textarea shows the new window
    if (idx === null || !ta || idx < range[0] || idx >= range[1] || draft !== original) return;
    pendingSel.current = null;
    const before = lines.slice(range[0], idx).join('\n');
    const off = idx > range[0] ? before.length + 1 : 0;
    const len = lines[idx]?.length ?? 0;
    ta.focus();
    ta.setSelectionRange(off, off + len);
    const lh = 15;
    ta.scrollTop = Math.max(0, (idx - range[0]) * lh - ta.clientHeight / 2);
  }, [range, lines, draft, original]);

  if (!r) return null;

  const search = () => {
    const s = q.trim().toLowerCase();
    if (!s) return setHits(null);
    const out: number[] = [];
    for (let i = 0; i < lines.length && out.length < 500; i++) if (lines[i]!.toLowerCase().includes(s)) out.push(i);
    setHits(out);
  };
  const layerOfLine = (idx: number) => {
    let lo = 0, hi = layerLine.length - 1, ans = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (layerLine[m]! <= idx) { ans = m; lo = m + 1; } else hi = m - 1;
    }
    return ans;
  };
  const jump = (idx: number) => {
    const L = layerOfLine(idx);
    pendingSel.current = idx;
    if (L < 0) setStart(true);
    else {
      setStart(false);
      const [lo] = useSlicerStore.getState().layerRange;
      set({ layerRange: [Math.min(lo, L), L], move: 1 });
    }
  };
  const apply = () => {
    const next = [...lines.slice(0, range[0]), ...draft.split('\n'), ...lines.slice(range[1])].join('\n');
    const parsed = parseGcode(next);
    const n = parsed.layerZ.length;
    const [lo, hi] = useSlicerStore.getState().layerRange;
    set({ result: { ...r, gcode: next, parsed, edited: true }, layerRange: [Math.min(lo, Math.max(0, n - 1)), Math.min(hi, Math.max(0, n - 1))] });
    setDirty(false);
  };

  return (
    <div className="absolute bottom-16 right-16 top-3 z-10 flex w-[440px] max-w-[calc(100%-90px)] flex-col rounded-ui border border-line bg-surface/95 backdrop-blur" data-testid="gcode-editor">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-2 py-1.5 text-[12px]">
        <b className="text-muted">{start ? 'Start G-code' : `Layer ${layer + 1}`}</b>
        <span className="text-faint">lines {range[0] + 1}–{range[1]} of {lines.length.toLocaleString()}</span>
        {r.edited && <span className="rounded-full border border-warn px-1.5 text-[10.5px] text-[#ffe2a8]">edited</span>}
        <span className="flex-1" />
        <button type="button" className={`text-[11.5px] font-bold ${start ? 'text-ink' : 'text-accent-soft'}`} onClick={() => setStart(!start)}>{start ? 'Layers' : 'Start code'}</button>
      </div>
      <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
        <input placeholder="Search the whole file…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} className="min-w-0 flex-1 rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px]" data-testid="gcode-search" />
        <Button className="!min-h-7 !px-2 text-xs" onClick={search}>Find</Button>
        <input placeholder="Layer" value={goto} onChange={(e) => setGoto(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && +goto >= 1) { setStart(false); set({ layerRange: [0, Math.min(layerLine.length, Math.round(+goto)) - 1], move: 1 }); } }} className="w-14 rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px]" aria-label="Go to layer" data-testid="gcode-goto" />
      </div>
      {hits && (
        <div className="max-h-32 overflow-y-auto border-b border-line px-2 py-1 font-mono text-[11px]" data-testid="search-results">
          <div className="mb-0.5 font-sans text-[11.5px] text-muted">{hits.length >= 500 ? '500+' : hits.length} match{hits.length === 1 ? '' : 'es'}</div>
          {hits.slice(0, 200).map((i) => (
            <button key={i} type="button" className="block w-full truncate rounded px-1 text-left hover:bg-surface-3" onClick={() => jump(i)}>
              <span className="text-faint">{i + 1}: </span>{lines[i]}
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={area}
        spellCheck={false}
        value={draft}
        onChange={(e) => { setDraft(e.target.value); setDirty(true); }}
        className="m-0 min-h-0 flex-1 resize-none bg-transparent p-2 font-mono text-[11px] leading-[15px] text-ink outline-none"
        data-testid="gcode-text"
        aria-label="G-code"
      />
      <div className="flex items-center gap-1.5 border-t border-line px-2 py-1.5">
        <Button variant="primary" className="!min-h-7 !px-2 text-xs" disabled={!dirty} onClick={apply} data-testid="gcode-apply">Apply &amp; re-preview</Button>
        <Button variant="ghost" className="!min-h-7 !px-2 text-xs" disabled={!dirty} onClick={() => { setDraft(original); setDirty(false); }}>Revert</Button>
        <span className="flex-1" />
        <Button className="!min-h-7 !px-2 text-xs" onClick={() => exportGcode(useSlicerStore.getState().result!)}>Export</Button>
      </div>
    </div>
  );
}
