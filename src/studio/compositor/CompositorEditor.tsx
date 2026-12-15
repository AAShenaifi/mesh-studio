// Compositor node editor (bottom area): node tree over a live backdrop of the Viewer output,
// "Use compositor" toggle, fast preview passes of the current frame.
import { useEffect, useRef, useState } from 'react';
import { Ico } from '../../ui/Ico';
import { fail, timelineOf, useStudio } from '../store';
import { COMP_DEFS, makesCycle, type CDef, type COpt, type CSock } from './engine';
import { compId, evalCtx, evaluateAsync, imgToCanvas, lastPasses } from './run';
import { previewPasses } from './preview';
import { ensureCompositor, setCompositor, useCompUI } from './state';
import type { CompNode, CompositorData, CompValue } from './types';

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');
const TB = ({ children, onClick, title, testid, active }: { children: React.ReactNode; onClick: () => void; title?: string; testid?: string; active?: boolean }) => (
  <button type="button" title={title} data-testid={testid} onClick={onClick} className={cx('inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11.5px] font-bold', active ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink')}>{children}</button>
);

const W_NODE = 196, HDR = 22, ROW = 20, OPT = 24;
const GROUP_COLOR: Record<CDef['group'], string> = { Input: '#7a2b4b', Output: '#3b3b3b', Color: '#7a6a2b', Filter: '#4b4b8a', Distort: '#2b6a5e', Matte: '#6a2b7a', Converter: '#2b5e7a' };
const SOCK_COLOR = { color: '#e3c84a', float: '#a3a3a3', vector: '#6a6ade' } as const;
const GROUPS: Array<CDef['group']> = ['Input', 'Output', 'Color', 'Filter', 'Distort', 'Matte', 'Converter'];

interface Layout { h: number; outY: Record<string, number>; inY: Record<string, number>; optY: Record<string, number>; extraY: number; extraH: number }

function specialHeight(n: CompNode, d: CDef, names: string[]): number {
  if (d.special === 'ramp') return 24 + ((n.values.stops as unknown[] | undefined)?.length ?? 2) * 22;
  if (d.special === 'curves') return 24 + 24 + 74;
  if (d.special === 'image') return 50;
  if (d.special === 'crypto') return 4 + Math.min(10, Math.max(1, names.length)) * 18;
  return 0;
}

function layoutNode(n: CompNode, d: CDef, names: string[]): Layout {
  let y = HDR + 4;
  const outY: Record<string, number> = {}, inY: Record<string, number> = {}, optY: Record<string, number> = {};
  for (const o of d.outputs) { outY[o.name] = y + ROW / 2; y += ROW; }
  for (const o of d.options ?? []) { optY[o.name] = y; y += OPT; }
  const extraY = y;
  const extraH = specialHeight(n, d, names);
  y += extraH;
  for (const i of d.inputs) { inY[i.name] = y + ROW / 2; y += ROW; }
  return { h: y + 6, outY, inY, optY, extraY, extraH };
}

function rgbHex(v: CompValue | undefined, def: string): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && typeof v[0] === 'number') {
    const c = v as number[];
    const to = (x: number) => Math.round(Math.max(0, Math.min(1, x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)) * 255).toString(16).padStart(2, '0');
    return `#${to(c[0] ?? 0)}${to(c[1] ?? 0)}${to(c[2] ?? 0)}`;
  }
  return def;
}

function OptionField({ n, op, set }: { n: CompNode; op: COpt; set: (v: CompValue) => void }) {
  const v = n.values[op.name] ?? op.def;
  const tid = `${n.id}:${op.name}`;
  if (op.kind === 'select') {
    return (
      <label className="flex items-center gap-1 text-[10.5px] text-muted">
        <span className="w-[62px] shrink-0 truncate">{op.name}</span>
        <select value={String(v)} onChange={(e) => set(e.target.value)} className="min-w-0 flex-1 rounded border border-line bg-surface-2 px-0.5 text-[11px] text-ink" data-comp-option={tid}>
          {op.choices!.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
    );
  }
  if (op.kind === 'bool') {
    return (
      <label className="flex items-center gap-1 text-[11px] text-ink">
        <input type="checkbox" checked={v === true} onChange={(e) => set(e.target.checked)} data-comp-option={tid} /> {op.name}
      </label>
    );
  }
  if (op.kind === 'color') {
    return (
      <label className="flex items-center gap-1 text-[10.5px] text-muted">
        <span className="w-[62px] shrink-0 truncate">{op.name}</span>
        <input type="color" value={rgbHex(v, '#ffffff')} onChange={(e) => set(e.target.value)} className="h-4 w-10 cursor-pointer border-0 bg-transparent p-0" data-comp-option={tid} />
      </label>
    );
  }
  if (op.kind === 'text') {
    return <input value={String(v)} onChange={(e) => set(e.target.value)} className="w-full rounded border border-line bg-surface-2 px-1 text-[11px]" data-comp-option={tid} />;
  }
  return (
    <label className="flex items-center gap-1 text-[10.5px] text-muted">
      <span className="w-[62px] shrink-0 truncate">{op.name}</span>
      <input type="number" step={op.step ?? 0.1} min={op.min} max={op.max} value={typeof v === 'number' ? +v.toFixed(4) : 0} onChange={(e) => set(Number(e.target.value))} className="min-w-0 flex-1 rounded border border-line bg-surface-2 px-1 text-[11px] text-ink" data-comp-option={tid} />
    </label>
  );
}

function SocketValueField({ n, s, set }: { n: CompNode; s: CSock; set: (v: CompValue) => void }) {
  const raw = n.values[s.name] ?? s.def;
  if (s.type === 'color') return <input type="color" value={rgbHex(raw as CompValue, '#cccccc')} onChange={(e) => set(e.target.value)} className="h-4 w-8 cursor-pointer border-0 bg-transparent p-0" data-comp-input={`${n.id}:${s.name}`} />;
  if (s.type === 'float') return <input type="number" step={0.05} min={s.min} max={s.max} value={typeof raw === 'number' ? +raw.toFixed(4) : 0} onChange={(e) => set(Number(e.target.value))} className="w-[62px] rounded border border-line bg-surface-2 px-1 text-[11px]" data-comp-input={`${n.id}:${s.name}`} />;
  return null;
}

type Stop = { pos: number; color: string; alpha?: number };
function RampEditor({ stops, onChange }: { stops: Stop[]; onChange: (s: Stop[]) => void }) {
  const sorted = [...stops].sort((a, b) => a.pos - b.pos);
  const grad = `linear-gradient(90deg, ${sorted.map((s) => `${s.color} ${s.pos * 100}%`).join(', ')})`;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-1">
        <div className="h-3.5 flex-1 rounded border border-line" style={{ background: grad }} />
        <button type="button" className="rounded px-1 text-[11px] font-bold text-accent-hi" aria-label="Add colour stop" onClick={() => onChange([...stops, { pos: 0.5, color: '#808080' }])}>+</button>
      </div>
      {stops.map((s, i) => (
        <div key={i} className="flex items-center gap-1">
          <input type="number" min={0} max={1} step={0.05} aria-label={`Stop ${i + 1} position`} value={s.pos} onChange={(e) => onChange(stops.map((x, k) => (k === i ? { ...x, pos: Math.max(0, Math.min(1, Number(e.target.value))) } : x)))} className="w-[52px] rounded border border-line bg-surface-2 px-0.5 text-[10.5px]" />
          <input type="color" aria-label={`Stop ${i + 1} colour`} value={s.color} onChange={(e) => onChange(stops.map((x, k) => (k === i ? { ...x, color: e.target.value } : x)))} className="h-4 w-8 border-0 bg-transparent p-0" />
          {stops.length > 2 && <button type="button" className="text-[11px] text-muted hover:text-err" aria-label="Remove colour stop" onClick={() => onChange(stops.filter((_, k) => k !== i))}>×</button>}
        </div>
      ))}
    </div>
  );
}

type Curves = Record<string, Array<[number, number]>>;
const fmtPts = (p: Array<[number, number]>) => p.map(([x, y]) => `${+x.toFixed(3)},${+y.toFixed(3)}`).join(' ');
function CurvesEditor({ curves, onChange, id }: { curves: Curves; onChange: (c: Curves) => void; id: string }) {
  const [ch, setCh] = useState<'C' | 'R' | 'G' | 'B'>('C');
  const pts = curves[ch] ?? [[0, 0], [1, 1]];
  const [text, setText] = useState(fmtPts(pts));
  useEffect(() => setText(fmtPts(curves[ch] ?? [[0, 0], [1, 1]])), [ch, curves]);
  const svgRef = useRef<SVGSVGElement>(null);
  const W = W_NODE - 16, H = 70;
  const sorted = [...pts].sort((a, b) => a[0] - b[0]);
  const path = sorted.map(([x, y], i) => `${i ? 'L' : 'M'}${x * W},${(1 - y) * H}`).join(' ');
  const commit = (p: Array<[number, number]>) => onChange({ ...curves, [ch]: p });
  const addPoint = (e: React.PointerEvent) => {
    e.stopPropagation();
    const r = svgRef.current!.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
    const near = pts.findIndex(([px, py]) => Math.abs(px - x) < 0.05 && Math.abs(py - y) < 0.08);
    if (near >= 0) { if (pts.length > 2 && e.shiftKey) commit(pts.filter((_, i) => i !== near)); return; }
    commit([...pts, [x, y]]);
  };
  const col = { C: '#ddd', R: '#e66', G: '#6d6', B: '#69f' }[ch];
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex gap-0.5">
        {(['C', 'R', 'G', 'B'] as const).map((c) => <button key={c} type="button" onClick={() => setCh(c)} className={cx('flex-1 rounded text-[10.5px] font-bold', ch === c ? 'bg-accent text-white' : 'bg-surface-2 text-muted')}>{c}</button>)}
      </div>
      <svg ref={svgRef} width={W} height={H} className="rounded border border-line bg-[#141118]" onPointerDown={addPoint}>
        <path d={`M0,${H} L${W},0`} stroke="#333" />
        <path d={path} stroke={col} fill="none" strokeWidth={1.5} />
        {pts.map(([x, y], i) => <circle key={i} cx={x * W} cy={(1 - y) * H} r={3} fill={col} />)}
      </svg>
      <input value={text} onChange={(e) => setText(e.target.value)} onBlur={() => {
        const p = text.trim().split(/\s+/).map((s) => s.split(',').map(Number) as [number, number]).filter((q) => q.length === 2 && q.every(Number.isFinite));
        if (p.length >= 2) commit(p);
      }} title="Points x,y (0…1), space separated. Click the graph to add a point, Shift+click removes." className="w-full rounded border border-line bg-surface-2 px-1 font-mono text-[10px]" data-comp-curves={`${id}:${ch}`} />
    </div>
  );
}

export function CompositorEditor() {
  const comp = useStudio((s) => s.doc.compositor);
  const objects = useStudio((s) => s.doc.objects);
  const materials = useStudio((s) => s.doc.materials);
  const textures = useStudio((s) => s.doc.textures);
  const ui = useCompUI();
  const [pan, setPan] = useState({ x: 20, y: 10, k: 0.9 });
  const [sel, setSel] = useState<string | null>(null);
  const [wire, setWire] = useState<{ from: string; out: string; x: number; y: number } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [live, setLive] = useState<CompositorData | null>(null);
  const [passVer, setPassVer] = useState(0);
  const svg = useRef<SVGSVGElement>(null);
  const back = useRef<HTMLCanvasElement>(null);
  const g = live ?? comp;
  const set = (c: CompositorData, label?: string) => setCompositor(c, label);

  const renderPreview = async () => {
    const doc = useStudio.getState().doc;
    useCompUI.setState({ busy: true, status: 'Rendering passes…' });
    try {
      const f = timelineOf(doc).frame;
      lastPasses.passes = await previewPasses(doc, f);
      lastPasses.frame = f;
      setPassVer((v) => v + 1);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
      useCompUI.setState({ status: '' });
    } finally {
      useCompUI.setState({ busy: false });
    }
  };
  // first open: render passes for the backdrop
  useEffect(() => {
    if (comp && !lastPasses.passes && useStudio.getState().doc.objects.some((o) => o.kind === 'camera')) void renderPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!comp]);
  // evaluate the tree whenever it or the passes change (debounced, in the worker)
  useEffect(() => {
    if (!comp || !lastPasses.passes) return;
    let stale = false;
    const t = setTimeout(async () => {
      const p = lastPasses.passes!;
      const doc = useStudio.getState().doc;
      const r = await evaluateAsync(comp, evalCtx(doc, p, lastPasses.frame, p.image.w, p.image.h), comp.activeViewer);
      if (stale) return;
      const im = r.viewer ?? r.composite;
      if (im && back.current) imgToCanvas(im, back.current);
      useCompUI.setState((s) => ({ status: `${p.image.w}×${p.image.h} · ${r.ms.toFixed(0)} ms`, errors: r.errors, version: s.version + 1 }));
    }, 120);
    return () => { stale = true; clearTimeout(t); };
  }, [comp, passVer, textures]);
  // keys while the mouse is over the editor
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName)) return;
      if (!document.querySelector('[data-testid=comp-editor]:hover') || !comp) return;
      const n = comp.nodes.find((x) => x.id === sel);
      if ((e.key === 'Delete' || e.key === 'x' || e.key === 'X') && n) {
        e.preventDefault();
        set({ ...comp, nodes: comp.nodes.filter((x) => x.id !== sel), links: comp.links.filter((l) => l.from !== sel && l.to !== sel) }, 'Delete node');
        setSel(null);
      } else if ((e.key === 'm' || e.key === 'M') && n) {
        e.preventDefault();
        set({ ...comp, nodes: comp.nodes.map((x) => (x.id === sel ? { ...x, mute: !x.mute } : x)) }, 'Mute node');
      } else if (e.key === 'D' && e.shiftKey && n) {
        e.preventDefault();
        const c = { ...n, id: compId(), x: n.x + 30, y: n.y + 30, values: { ...n.values } };
        set({ ...comp, nodes: [...comp.nodes, c] }, 'Duplicate node');
        setSel(c.id);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const close = () => useCompUI.setState({ open: false });
  if (!g) {
    return (
      <div className="flex h-[360px] shrink-0 flex-col items-center justify-center gap-2 border-t border-line bg-surface text-muted" data-testid="comp-editor">
        <p className="m-0">The compositor post-processes renders with nodes (blur, glare, defocus, keying, colour grading…).</p>
        <div className="flex gap-2">
          <button type="button" data-testid="comp-use-nodes" className="rounded border border-accent bg-accent px-3 py-1 font-bold text-white" onClick={() => ensureCompositor()}>Use Nodes</button>
          <button type="button" className="rounded border border-line px-3 py-1" onClick={close}>Close</button>
        </div>
      </div>
    );
  }
  const namesFor = (n: CompNode) => (n.type !== 'cryptomatte' ? [] : n.values.Source === 'Material' ? materials.map((m) => m.name) : objects.filter((o) => (o.kind ?? 'mesh') === 'mesh').map((o) => o.name));
  const layouts = new Map(g.nodes.map((n) => [n.id, layoutNode(n, COMP_DEFS[n.type] ?? COMP_DEFS.value!, namesFor(n))]));
  const linkedInputs = (id: string) => new Set(g.links.filter((l) => l.to === id).map((l) => l.in));
  const toLocal = (e: { clientX: number; clientY: number }) => { const r = svg.current!.getBoundingClientRect(); return { x: (e.clientX - r.left - pan.x) / pan.k, y: (e.clientY - r.top - pan.y) / pan.k }; };
  const setNode = (id: string, values: Record<string, CompValue>, label = 'Node value') => set({ ...g, nodes: g.nodes.map((x) => (x.id === id ? { ...x, values: { ...x.values, ...values } } : x)) }, label);
  const addNode = (type: string) => {
    const r = svg.current!.getBoundingClientRect();
    const values: Record<string, CompValue> = type === 'ramp' ? { stops: [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }] } : type === 'image' ? { image: textures?.[0]?.id ?? '' } : type === 'curves' ? { curves: { C: [[0, 0], [1, 1]] } } : type === 'cryptomatte' ? { names: [] } : {};
    const n: CompNode = { id: compId(), type, x: (r.width / 2 - pan.x) / pan.k - W_NODE / 2, y: (r.height / 2 - pan.y) / pan.k - 60, values };
    const next: CompositorData = { ...g, nodes: [...g.nodes, n] };
    if (type === 'viewer') next.activeViewer = n.id;
    set(next, 'Add node');
    setSel(n.id);
    setAddOpen(false);
  };
  const startNodeDrag = (e: React.PointerEvent, n: CompNode) => {
    e.stopPropagation();
    e.preventDefault();
    setSel(n.id);
    if (n.type === 'viewer' && g.activeViewer !== n.id) set({ ...g, activeViewer: n.id }, 'Active viewer');
    const p0 = toLocal(e);
    const base = g;
    let moved = base;
    const mv = (ev: PointerEvent) => { const p = toLocal(ev); moved = { ...base, nodes: base.nodes.map((x) => (x.id === n.id ? { ...x, x: n.x + p.x - p0.x, y: n.y + p.y - p0.y } : x)) }; setLive(moved); };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); setLive(null); if (moved !== base) set(moved, 'Move node'); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const startWire = (e: React.PointerEvent, n: CompNode, out: string) => {
    e.stopPropagation();
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    const p = toLocal(e);
    setWire({ from: n.id, out, x: p.x, y: p.y });
    const mv = (ev: PointerEvent) => { const q = toLocal(ev); setWire((w) => (w ? { ...w, x: q.x, y: q.y } : w)); };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      setWire(null);
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const target = el?.closest('[data-comp-in]')?.getAttribute('data-comp-in');
      if (!target) return;
      const [to, inn] = target.split('|') as [string, string];
      if (to === n.id) return;
      if (makesCycle(g, n.id, to)) { fail('That link would make a loop.'); return; }
      set({ ...g, links: [...g.links.filter((l) => !(l.to === to && l.in === inn)), { from: n.id, out, to, in: inn }] }, 'Link nodes');
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const onBgDown = (e: React.PointerEvent) => {
    setSel(null);
    setAddOpen(false);
    const sx = e.clientX, sy = e.clientY, p0 = { ...pan };
    const mv = (ev: PointerEvent) => setPan({ ...p0, x: p0.x + ev.clientX - sx, y: p0.y + ev.clientY - sy });
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const sockOut = (id: string, name: string) => { const n = g.nodes.find((x) => x.id === id)!; return { x: n.x + W_NODE, y: n.y + (layouts.get(id)!.outY[name] ?? 0) }; };
  const sockIn = (id: string, name: string) => { const n = g.nodes.find((x) => x.id === id)!; return { x: n.x, y: n.y + (layouts.get(id)!.inY[name] ?? 0) }; };
  const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => { const dx = Math.max(40, Math.abs(b.x - a.x) / 2); return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`; };
  const loadImage = (n: CompNode, file: File) => {
    const fr = new FileReader();
    fr.onload = () => {
      const url = String(fr.result);
      const img = new Image();
      img.onload = () => {
        const s = useStudio.getState();
        const id = `tx${Date.now().toString(36)}`;
        const tex = { id, name: file.name.replace(/\.[^.]+$/, ''), w: img.naturalWidth, h: img.naturalHeight, data: url };
        const c = s.doc.compositor!;
        s.commit('Load image', { doc: { ...s.doc, textures: [...(s.doc.textures ?? []), tex], compositor: { ...c, nodes: c.nodes.map((x) => (x.id === n.id ? { ...x, values: { ...x.values, image: id } } : x)) } } });
      };
      img.onerror = () => fail(`Could not read ${file.name}`);
      img.src = url;
    };
    fr.readAsDataURL(file);
  };
  return (
    <div className="flex h-[380px] shrink-0 flex-col border-t border-line bg-surface" data-testid="comp-editor">
      <div className="relative flex shrink-0 items-center gap-0.5 border-b border-line px-2 py-1">
        <span className="mr-2 text-[11.5px] font-extrabold uppercase tracking-[0.8px] text-muted">Compositor</span>
        <label className="mr-1 flex items-center gap-1 text-[11.5px] font-bold" title="Apply the node tree to still and animation renders (F12 / Ctrl+F12) and to sequencer scene strips">
          <input type="checkbox" checked={g.enabled} onChange={(e) => set({ ...g, enabled: e.target.checked }, 'Use compositor')} data-testid="comp-enabled" /> Use compositor
        </label>
        <TB testid="comp-add" active={addOpen} onClick={() => setAddOpen((v) => !v)}><Ico name="plus" size={14} /> Add node</TB>
        <TB testid="comp-render-passes" onClick={() => void renderPreview()} title="Render the current frame (fast raster) with Z, normal and ID passes for the backdrop"><Ico name="render" size={14} /> {ui.busy ? 'Rendering…' : 'Update passes'}</TB>
        <TB testid="comp-backdrop" active={ui.backdrop} onClick={() => useCompUI.setState({ backdrop: !ui.backdrop })} title="Show the Viewer output behind the nodes">Backdrop</TB>
        <span className="ml-2 font-mono text-[11px] text-accent-hi" data-testid="comp-status">{ui.status}</span>
        {ui.errors.length > 0 && <span className="ml-2 truncate text-[11px] text-warn" title={ui.errors.join('\n')}>{ui.errors[0]}</span>}
        <span className="ml-auto pl-2 text-[11px] text-faint">Drag output → input to link · M mute · X delete · Shift+D duplicate · click a Viewer to show it</span>
        <TB onClick={close} title="Close" testid="comp-close"><Ico name="close" size={14} /></TB>
        {addOpen && (
          <div className="absolute left-2 top-8 z-20 grid grid-cols-7 gap-2 rounded-lg border border-line-strong bg-surface-2 p-2 shadow-xl" data-testid="comp-add-menu">
            {GROUPS.map((gr) => (
              <div key={gr} className="flex min-w-[118px] flex-col">
                <span className="mb-0.5 text-[10.5px] font-extrabold uppercase text-muted">{gr}</span>
                {Object.entries(COMP_DEFS).filter(([, d]) => d.group === gr).map(([t, d]) => (
                  <button key={t} type="button" data-testid={`comp-add-${t}`} onClick={() => addNode(t)} className="rounded px-1 py-0.5 text-left text-[12px] hover:bg-surface-3">{d.label}</button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="relative min-h-0 flex-1 select-none overflow-hidden bg-[#1a1720]" onDragStart={(e) => e.preventDefault()}>
        <canvas ref={back} className={cx('pointer-events-none absolute inset-0 h-full w-full object-contain', !ui.backdrop && 'hidden')} data-testid="comp-backdrop-canvas" style={{ opacity: 0.85 }} />
        <svg ref={svg} className="absolute inset-0 h-full w-full" onPointerDown={onBgDown} onWheel={(e) => setPan((p) => ({ ...p, k: Math.max(0.3, Math.min(2.5, p.k * (e.deltaY < 0 ? 1.1 : 1 / 1.1))) }))} data-testid="comp-canvas">
          <g transform={`translate(${pan.x},${pan.y}) scale(${pan.k})`}>
            {g.links.map((l, i) => {
              const from = g.nodes.find((n) => n.id === l.from);
              if (!from || !g.nodes.some((n) => n.id === l.to)) return null;
              const t = COMP_DEFS[from.type]?.outputs.find((x) => x.name === l.out)?.type ?? 'float';
              return <path key={i} d={curve(sockOut(l.from, l.out), sockIn(l.to, l.in))} fill="none" stroke={SOCK_COLOR[t]} strokeWidth={2} opacity={0.9} data-comp-link={`${l.from}:${l.out}>${l.to}:${l.in}`} />;
            })}
            {wire && <path d={curve(sockOut(wire.from, wire.out), { x: wire.x, y: wire.y })} fill="none" stroke="#fff" strokeWidth={2} strokeDasharray="4 3" />}
            {g.nodes.map((n) => {
              const d = COMP_DEFS[n.type];
              if (!d) return null;
              const L = layouts.get(n.id)!;
              const linked = linkedInputs(n.id);
              const names = namesFor(n);
              const picked = Array.isArray(n.values.names) ? (n.values.names as unknown[]).map(String) : [];
              return (
                <g key={n.id} transform={`translate(${n.x},${n.y})`} data-comp-node={n.type} data-comp-id={n.id} opacity={n.mute ? 0.55 : 1}>
                  <rect width={W_NODE} height={L.h} rx={6} fill="#2a2532" fillOpacity={0.94} stroke={sel === n.id ? '#ffb35c' : g.activeViewer === n.id ? '#7fd0ff' : '#3c3546'} strokeWidth={sel === n.id ? 2 : 1} />
                  <path d={`M0,6 a6,6 0 0 1 6,-6 h${W_NODE - 12} a6,6 0 0 1 6,6 v${HDR - 6} h-${W_NODE} Z`} fill={GROUP_COLOR[d.group]} onPointerDown={(e) => startNodeDrag(e, n)} style={{ cursor: 'move' }} data-comp-header={n.id} />
                  <text x={8} y={15} fontSize={11.5} fontWeight={700} fill="#f3eefa" pointerEvents="none">{d.label}{n.mute ? ' (muted)' : ''}</text>
                  {d.outputs.map((s) => (
                    <g key={s.name}>
                      <text x={W_NODE - 12} y={L.outY[s.name]! + 4} fontSize={11} fill="#d9d2e6" textAnchor="end" pointerEvents="none">{s.name}</text>
                      <circle cx={W_NODE} cy={L.outY[s.name]} r={5.5} fill={SOCK_COLOR[s.type]} stroke="#111" onPointerDown={(e) => startWire(e, n, s.name)} style={{ cursor: 'crosshair' }} data-comp-out={`${n.id}|${s.name}`} />
                    </g>
                  ))}
                  {(d.options ?? []).map((op) => (
                    <foreignObject key={op.name} x={8} y={L.optY[op.name]! + 1} width={W_NODE - 16} height={OPT - 2}>
                      <OptionField n={n} op={op} set={(v) => setNode(n.id, { [op.name]: v }, 'Node option')} />
                    </foreignObject>
                  ))}
                  {d.special && (
                    <foreignObject x={8} y={L.extraY} width={W_NODE - 16} height={L.extraH}>
                      {d.special === 'ramp' && <RampEditor stops={(n.values.stops as Stop[] | undefined) ?? [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }]} onChange={(stops) => setNode(n.id, { stops }, 'Color ramp')} />}
                      {d.special === 'curves' && <CurvesEditor id={n.id} curves={(n.values.curves as Curves | undefined) ?? {}} onChange={(curves) => setNode(n.id, { curves }, 'Curves')} />}
                      {d.special === 'image' && (
                        <div className="flex flex-col gap-1">
                          <select value={String(n.values.image ?? '')} onChange={(e) => setNode(n.id, { image: e.target.value }, 'Node image')} className="w-full rounded border border-line bg-surface-2 px-1 text-[11px]" data-comp-image={n.id}>
                            <option value="">— image —</option>
                            {(textures ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                          </select>
                          <label className="cursor-pointer rounded border border-line bg-surface-2 px-1 text-center text-[11px] font-bold hover:bg-surface-3">
                            Open image…
                            <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) loadImage(n, f); }} data-comp-image-file={n.id} />
                          </label>
                        </div>
                      )}
                      {d.special === 'crypto' && (
                        <div className="flex max-h-full flex-col overflow-auto">
                          {names.length === 0 && <span className="text-[11px] text-faint">Nothing to pick</span>}
                          {names.slice(0, 10).map((nm) => (
                            <label key={nm} className="flex items-center gap-1 text-[11px]">
                              <input type="checkbox" checked={picked.includes(nm)} onChange={(e) => setNode(n.id, { names: e.target.checked ? [...picked, nm] : picked.filter((x) => x !== nm) }, 'Cryptomatte pick')} data-comp-crypto={`${n.id}:${nm}`} /> {nm}
                            </label>
                          ))}
                        </div>
                      )}
                    </foreignObject>
                  )}
                  {d.inputs.map((s) => (
                    <g key={s.name}>
                      <circle cx={0} cy={L.inY[s.name]} r={5.5} fill={SOCK_COLOR[s.type]} stroke="#111" data-comp-in={`${n.id}|${s.name}`}
                        onPointerDown={(e) => { e.stopPropagation(); if (linked.has(s.name)) set({ ...g, links: g.links.filter((l) => !(l.to === n.id && l.in === s.name)) }, 'Unlink'); }} style={{ cursor: linked.has(s.name) ? 'pointer' : 'default' }} />
                      <text x={12} y={L.inY[s.name]! + 4} fontSize={11} fill="#d9d2e6" pointerEvents="none">{s.name.replace('_001', ' 2').replace('_002', ' 3')}</text>
                      {!linked.has(s.name) && s.type !== 'vector' && (
                        <foreignObject x={W_NODE - 76} y={L.inY[s.name]! - 9} width={70} height={20}>
                          <SocketValueField n={n} s={s} set={(v) => setNode(n.id, { [s.name]: v })} />
                        </foreignObject>
                      )}
                    </g>
                  ))}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
}
