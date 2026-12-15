// Bottom editors: UV editor (islands over the texture) and the shader node editor.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Ico } from '../../ui/Ico';
import { activeObject, fail, isMesh, updateMaterial, useStudio } from '../store';
import { uvIslands } from '../mesh/uv';
import { packActive, transformActiveUV, unwrapActive } from '../texActions';
import { canvasOf, onTexturesChanged } from '../textures';
import { NODE_DEFS, bakeGraph, imagesReady, makesCycle, nodeId, rgbToHex, hexToRgb, type NodeDef } from '../nodes';
import { selFaces } from '../mesh/select';
import type { NodeGraph, NodeType, ShaderNode, SocketValue, StudioObject } from '../types';

const NO_TEXTURES: import('../types').StudioTexture[] = [];

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');
const TB = ({ children, onClick, title, testid, active }: { children: React.ReactNode; onClick: () => void; title?: string; testid?: string; active?: boolean }) => (
  <button type="button" title={title} data-testid={testid} onClick={onClick} className={cx('inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11.5px] font-bold', active ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink')}>{children}</button>
);

// ================================================================ UV editor

export function UVEditor() {
  const o = useStudio((s) => s.doc.objects.find((x) => x.id === s.active) ?? null);
  const mats = useStudio((s) => s.doc.materials);
  const textures = useStudio((s) => s.doc.textures) ?? NO_TEXTURES;
  const activeTex = useStudio((s) => s.activeTexture);
  const mode = useStudio((s) => s.mode);
  const sel3d = useStudio((s) => s.sel);
  const selectMode = useStudio((s) => s.selectMode);
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ zoom: 1, px: 0, py: 0 });
  const [selIslands, setSelIslands] = useState<Set<number>>(new Set());
  const [drag, setDrag] = useState<{ x0: number; y0: number; dx: number; dy: number } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => onTexturesChanged(() => setTick((t) => t + 1)), []);
  const mesh = o && isMesh(o) ? o.mesh : null;
  const islands = useMemo(() => (mesh?.uv ? uvIslands(mesh) : []), [mesh]);
  const faceIsland = useMemo(() => { const m = new Int32Array(mesh ? mesh.fo.length - 1 : 0).fill(-1); islands.forEach((isl, i) => isl.forEach((f) => { m[f] = i; })); return m; }, [islands, mesh]);
  useEffect(() => setSelIslands(new Set()), [o?.id]);
  const mat = o ? mats.find((m) => m.id === o.materials[0]) : undefined;
  const tex = textures.find((t) => t.id === (mat?.map ?? activeTex)) ?? null;
  const editFaces = useMemo(() => (mesh && mode === 'edit' ? selFaces(mesh, sel3d, selectMode) : new Set<number>()), [mesh, mode, sel3d, selectMode]);

  // layout: square of side S centred, zoom / pan
  const geom = () => {
    const el = canvas.current!;
    const W = el.clientWidth, H = el.clientHeight;
    const S = Math.min(W, H) * 0.86 * view.zoom;
    const ox = (W - S) / 2 + view.px, oy = (H - S) / 2 + view.py;
    return { W, H, S, ox, oy, toPx: (u: number, v: number) => [ox + u * S, oy + (1 - v) * S] as const, toUV: (x: number, y: number) => [(x - ox) / S, 1 - (y - oy) / S] as const };
  };

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = el.clientWidth * dpr;
    el.height = el.clientHeight * dpr;
    const c = el.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const g = geom();
    c.fillStyle = '#16131b';
    c.fillRect(0, 0, g.W, g.H);
    // background: the texture or a checker
    if (tex) c.drawImage(canvasOf(tex), g.ox, g.oy, g.S, g.S);
    else {
      const n = 8;
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { c.fillStyle = (i + j) % 2 ? '#2c2635' : '#24202b'; c.fillRect(g.ox + (i * g.S) / n, g.oy + (j * g.S) / n, g.S / n + 0.5, g.S / n + 0.5); }
    }
    c.strokeStyle = 'rgba(255,255,255,0.35)';
    c.lineWidth = 1;
    c.strokeRect(g.ox, g.oy, g.S, g.S);
    if (!mesh?.uv) return;
    const off = drag ? [drag.dx / g.S, -drag.dy / g.S] : [0, 0];
    for (let f = 0; f < mesh.fo.length - 1; f++) {
      const isl = faceIsland[f]!;
      const sel = selIslands.has(isl);
      const moving = sel && drag;
      c.beginPath();
      for (let k = mesh.fo[f]!; k < mesh.fo[f + 1]!; k++) {
        const [x, y] = g.toPx(mesh.uv[k * 2]! + (moving ? off[0]! : 0), mesh.uv[k * 2 + 1]! + (moving ? off[1]! : 0));
        if (k === mesh.fo[f]) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.closePath();
      c.fillStyle = sel ? 'rgba(255,154,46,0.35)' : editFaces.has(f) ? 'rgba(255,154,46,0.22)' : 'rgba(122,75,208,0.16)';
      c.fill();
      c.strokeStyle = sel ? '#ffb35c' : 'rgba(225,215,240,0.75)';
      c.stroke();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mesh, tex, view, selIslands, drag, faceIsland, editFaces, tick]);

  const faceAt = (x: number, y: number) => {
    if (!mesh?.uv) return -1;
    const g = geom();
    const [u, v] = g.toUV(x, y);
    for (let f = 0; f < mesh.fo.length - 1; f++) {
      let inside = false;
      const s = mesh.fo[f]!, e = mesh.fo[f + 1]!;
      for (let i = s, j = e - 1; i < e; j = i++) {
        const xi = mesh.uv[i * 2]!, yi = mesh.uv[i * 2 + 1]!, xj = mesh.uv[j * 2]!, yj = mesh.uv[j * 2 + 1]!;
        if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) return f;
    }
    return -1;
  };
  const facesOfSel = () => [...selIslands].flatMap((i) => islands[i] ?? []);
  const onDown = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (e.button === 1 || e.altKey) {
      const p0 = { ...view };
      const sx = e.clientX, sy = e.clientY;
      const mv = (ev: PointerEvent) => setView({ ...p0, px: p0.px + ev.clientX - sx, py: p0.py + ev.clientY - sy });
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', mv);
      window.addEventListener('pointerup', up);
      return;
    }
    const f = faceAt(x, y);
    const isl = f >= 0 ? faceIsland[f]! : -1;
    if (isl < 0) { if (!e.shiftKey) setSelIslands(new Set()); return; }
    const next = new Set(e.shiftKey ? selIslands : selIslands.has(isl) ? selIslands : []);
    if (e.shiftKey && next.has(isl)) next.delete(isl); else next.add(isl);
    setSelIslands(next);
    // drag the selection
    const sx = e.clientX, sy = e.clientY;
    let d = { x0: sx, y0: sy, dx: 0, dy: 0 };
    const mv = (ev: PointerEvent) => { d = { ...d, dx: ev.clientX - sx, dy: ev.clientY - sy }; setDrag(d); };
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      setDrag(null);
      if (Math.hypot(d.dx, d.dy) < 2) return;
      const g = geom();
      transformActiveUV({ dx: d.dx / g.S, dy: -d.dy / g.S }, [...next].flatMap((i) => islands[i] ?? []), 'Move UV islands');
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const onWheel = (e: React.WheelEvent) => setView((v) => ({ ...v, zoom: Math.max(0.2, Math.min(12, v.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12))) }));
  const op = (p: Parameters<typeof transformActiveUV>[0], label: string) => {
    const fs = facesOfSel();
    transformActiveUV(p, fs.length ? fs : undefined, label);
  };
  return (
    <div className="flex h-[300px] shrink-0 flex-col border-t border-line bg-surface" data-testid="uv-editor">
      <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line px-2 py-1">
        <span className="mr-2 text-[11.5px] font-extrabold uppercase tracking-[0.8px] text-muted">UV editor</span>
        <TB testid="uved-all" onClick={() => setSelIslands(new Set(islands.map((_, i) => i)))}>Select all</TB>
        <TB onClick={() => op({ rotate: 90 }, 'Rotate UVs')} title="Rotate the selection 90°"><Ico name="rotate" size={14} /> 90°</TB>
        <TB onClick={() => op({ flipU: true }, 'Flip UVs')}>Flip U</TB>
        <TB onClick={() => op({ flipV: true }, 'Flip UVs')}>Flip V</TB>
        <TB testid="uved-grow" onClick={() => op({ scale: 1.1 }, 'Scale UVs')}><Ico name="scale" size={14} /> +10%</TB>
        <TB onClick={() => op({ scale: 1 / 1.1 }, 'Scale UVs')}>−10%</TB>
        <TB testid="uved-pack" onClick={() => packActive()}>Pack</TB>
        <TB onClick={() => unwrapActive('unwrap')}>Unwrap</TB>
        <TB onClick={() => setView({ zoom: 1, px: 0, py: 0 })}><Ico name="fit" size={14} /> Fit</TB>
        <span className="ml-auto pl-2 text-[11px] text-faint">{mesh?.uv ? `${islands.length} islands · ${selIslands.size} selected · click island, drag to move, Alt-drag pans, wheel zooms` : o ? 'Unwrap the mesh (UV panel or U) to edit its UVs.' : 'Select a mesh.'}</span>
        <TB onClick={() => useStudio.setState({ uvEditor: false })} title="Close"><Ico name="close" size={14} /></TB>
      </div>
      <div ref={wrap} className="relative min-h-0 flex-1">
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" data-testid="uv-canvas" onPointerDown={onDown} onWheel={onWheel} />
      </div>
    </div>
  );
}

// ================================================================ node editor

const W_NODE = 176, HDR = 22, ROW = 20;
const GROUP_COLOR: Record<NodeDef['group'], string> = { Input: '#5b4b7a', Texture: '#8a5a2b', Color: '#7a6a2b', Converter: '#2b5e7a', Vector: '#4b4b8a', Output: '#7a2b4b' };
const SOCK_COLOR = { color: '#e3c84a', float: '#a3a3a3', vector: '#6a6ade' } as const;

interface Layout { h: number; outY: Record<string, number>; inY: Record<string, number>; optY: Record<string, number>; extraY: number }
function layoutNode(n: ShaderNode, def: NodeDef, linked: Set<string>): Layout {
  let y = HDR + 4;
  const outY: Record<string, number> = {}, inY: Record<string, number> = {}, optY: Record<string, number> = {};
  for (const o of def.outputs) { outY[o.name] = y + ROW / 2; y += ROW; }
  for (const o of def.options ?? []) { optY[o.name] = y; y += 24; }
  const extraY = y;
  if (def.image) y += 24;
  if (def.ramp) y += 24 + ((n.values.stops as unknown[] | undefined)?.length ?? 2) * 22;
  for (const i of def.inputs) {
    inY[i.name] = y + ROW / 2;
    y += ROW + (!linked.has(i.name) && i.type === 'vector' && i.name !== 'Vector' ? 22 : 0);
  }
  return { h: y + 6, outY, inY, optY, extraY };
}

function ValueEditor({ n, name, type, graph, setGraph }: { n: ShaderNode; name: string; type: 'color' | 'float' | 'vector'; graph: NodeGraph; setGraph: (g: NodeGraph, label?: string) => void }) {
  const def = NODE_DEFS[n.type].inputs.find((x) => x.name === name)!;
  const raw = n.values[name] ?? def.def;
  const set = (v: SocketValue) => setGraph({ ...graph, nodes: graph.nodes.map((x) => (x.id === n.id ? { ...x, values: { ...x.values, [name]: v } } : x)) }, 'Node value');
  if (type === 'color') {
    const hex = typeof raw === 'string' ? raw : Array.isArray(raw) ? rgbToHex(raw as [number, number, number]) : '#cccccc';
    return <input type="color" value={hex} onChange={(e) => set(e.target.value)} className="h-4 w-8 cursor-pointer border-0 bg-transparent p-0" />;
  }
  if (type === 'float') {
    const v = typeof raw === 'number' ? raw : 0;
    return <input type="number" step={0.05} value={+v.toFixed(3)} onChange={(e) => set(Number(e.target.value))} className="w-[58px] rounded border border-line bg-surface-2 px-1 text-[11px]" data-node-input={`${n.id}:${name}`} />;
  }
  if (name === 'Vector') return null;
  const vv = (Array.isArray(raw) ? raw : [0, 0, 0]) as [number, number, number];
  return (
    <div className="flex gap-0.5">
      {[0, 1, 2].map((i) => <input key={i} type="number" step={0.1} value={+vv[i]!.toFixed(3)} onChange={(e) => { const c = [...vv] as [number, number, number]; c[i] = Number(e.target.value); set(c); }} className="w-[44px] rounded border border-line bg-surface-2 px-0.5 text-[10.5px]" />)}
    </div>
  );
}

export function NodeEditor() {
  const o = useStudio((s) => s.doc.objects.find((x) => x.id === s.active) ?? null);
  const mats = useStudio((s) => s.doc.materials);
  const textures = useStudio((s) => s.doc.textures) ?? NO_TEXTURES;
  const mat = o ? mats.find((m) => m.id === o.materials[0]) : undefined;
  const graph = mat?.nodes;
  const [pan, setPan] = useState({ x: 20, y: 10, k: 1 });
  const [sel, setSel] = useState<string | null>(null);
  const [wire, setWire] = useState<{ from: string; out: string; x: number; y: number } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [live, setLive] = useState<NodeGraph | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const g = live ?? graph;
  const setGraph = (ng: NodeGraph, label = 'Edit nodes') => { if (mat) { useStudio.getState(); updateMaterial(mat.id, { nodes: ng }); void label; } };
  const preview = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!graph || !preview.current || !imagesReady(graph, textures)) return;
    const b = bakeGraph(graph, textures);
    const c = preview.current.getContext('2d')!;
    c.clearRect(0, 0, 96, 96);
    c.drawImage(b.canvases.color, 0, 0, 96, 96);
  }, [graph, textures]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName)) return;
      if ((e.key === 'Delete' || e.key === 'x' || e.key === 'X') && sel && graph) {
        const n = graph.nodes.find((x) => x.id === sel);
        if (!n || n.type === 'output') return;
        e.stopPropagation();
        setGraph({ ...graph, nodes: graph.nodes.filter((x) => x.id !== sel), links: graph.links.filter((l) => l.from !== sel && l.to !== sel) }, 'Delete node');
        setSel(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  if (!o || !mat) return <div className="flex h-[320px] shrink-0 items-center justify-center border-t border-line bg-surface text-muted" data-testid="node-editor">Select an object with a material.</div>;
  if (!g) {
    return (
      <div className="flex h-[320px] shrink-0 flex-col items-center justify-center gap-2 border-t border-line bg-surface text-muted" data-testid="node-editor">
        <p className="m-0">{mat.name} does not use nodes.</p>
        <button type="button" data-testid="node-enable" className="rounded border border-accent bg-accent px-3 py-1 font-bold text-white" onClick={() => setGraph({ nodes: [{ id: nodeId(), type: 'output', x: 420, y: 40, values: { 'Base Color': mat.color, Metallic: mat.metalness, Roughness: mat.roughness } }], links: [], size: 512 }, 'Use nodes')}>Use nodes</button>
      </div>
    );
  }
  const linkedInputs = (id: string) => new Set(g.links.filter((l) => l.to === id).map((l) => l.in));
  const layouts = new Map(g.nodes.map((n) => [n.id, layoutNode(n, NODE_DEFS[n.type], linkedInputs(n.id))]));
  const toLocal = (e: { clientX: number; clientY: number }) => { const r = svg.current!.getBoundingClientRect(); return { x: (e.clientX - r.left - pan.x) / pan.k, y: (e.clientY - r.top - pan.y) / pan.k }; };
  const addNode = (type: NodeType) => {
    const r = svg.current!.getBoundingClientRect();
    const n: ShaderNode = { id: nodeId(), type, x: (r.width / 2 - pan.x) / pan.k - W_NODE, y: (r.height / 2 - pan.y) / pan.k - 60, values: type === 'ramp' ? { stops: [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }] } : type === 'image' ? { image: textures[0]?.id ?? '' } : {} };
    setGraph({ ...g, nodes: [...g.nodes, n] }, 'Add node');
    setSel(n.id);
    setAddOpen(false);
  };
  const startNodeDrag = (e: React.PointerEvent, n: ShaderNode) => {
    e.stopPropagation();
    setSel(n.id);
    const p0 = toLocal(e);
    const base = g;
    let moved: NodeGraph = base;
    const mv = (ev: PointerEvent) => { const p = toLocal(ev); moved = { ...base, nodes: base.nodes.map((x) => (x.id === n.id ? { ...x, x: n.x + p.x - p0.x, y: n.y + p.y - p0.y } : x)) }; setLive(moved); };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); setLive(null); if (moved !== base) setGraph(moved, 'Move node'); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const startWire = (e: React.PointerEvent, n: ShaderNode, out: string) => {
    e.stopPropagation();
    const p = toLocal(e);
    setWire({ from: n.id, out, x: p.x, y: p.y });
    const mv = (ev: PointerEvent) => { const q = toLocal(ev); setWire((w) => (w ? { ...w, x: q.x, y: q.y } : w)); };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      setWire(null);
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const target = el?.closest('[data-socket-in]')?.getAttribute('data-socket-in');
      if (!target) return;
      const [to, inn] = target.split('|') as [string, string];
      if (to === n.id) return;
      if (makesCycle(g, n.id, to)) { fail('That link would make a loop.'); return; }
      setGraph({ ...g, links: [...g.links.filter((l) => !(l.to === to && l.in === inn)), { from: n.id, out, to, in: inn }] }, 'Link nodes');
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
  const sockOut = (id: string, name: string) => { const n = g.nodes.find((x) => x.id === id)!; return { x: n.x + W_NODE, y: n.y + layouts.get(id)!.outY[name]! }; };
  const sockIn = (id: string, name: string) => { const n = g.nodes.find((x) => x.id === id)!; return { x: n.x, y: n.y + (layouts.get(id)!.inY[name] ?? 0) }; };
  const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => { const dx = Math.max(40, Math.abs(b.x - a.x) / 2); return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`; };
  const groups = ['Input', 'Texture', 'Color', 'Vector', 'Converter'] as const;
  const setNode = (id: string, values: ShaderNode['values'], label: string) => setGraph({ ...g, nodes: g.nodes.map((x) => (x.id === id ? { ...x, values: { ...x.values, ...values } } : x)) }, label);
  return (
    <div className="flex h-[320px] shrink-0 flex-col border-t border-line bg-surface" data-testid="node-editor">
      <div className="relative flex shrink-0 items-center gap-0.5 border-b border-line px-2 py-1">
        <span className="mr-2 text-[11.5px] font-extrabold uppercase tracking-[0.8px] text-muted">Shader · {mat.name}</span>
        <TB testid="node-add" active={addOpen} onClick={() => setAddOpen((v) => !v)}><Ico name="plus" size={14} /> Add node</TB>
        <span className="ml-1 text-[11px] text-faint">Bake</span>
        <select value={g.size} onChange={(e) => setGraph({ ...g, size: Number(e.target.value) }, 'Bake size')} className="rounded border border-line bg-surface-2 px-1 text-[11.5px]">{[128, 256, 512, 1024, 2048].map((s) => <option key={s} value={s}>{s}px</option>)}</select>
        <span className="ml-auto pl-2 text-[11px] text-faint">Drag from an output dot to an input dot to link · drag a node header to move · X deletes · drag the background to pan · wheel zooms</span>
        <TB onClick={() => useStudio.setState({ nodeEditor: false })} title="Close"><Ico name="close" size={14} /></TB>
        {addOpen && (
          <div className="absolute left-2 top-8 z-20 grid grid-cols-5 gap-2 rounded-lg border border-line-strong bg-surface-2 p-2 shadow-xl" data-testid="node-add-menu">
            {groups.map((gr) => (
              <div key={gr} className="flex min-w-[120px] flex-col">
                <span className="mb-0.5 text-[10.5px] font-extrabold uppercase text-muted">{gr}</span>
                {(Object.keys(NODE_DEFS) as NodeType[]).filter((t) => NODE_DEFS[t].group === gr).map((t) => (
                  <button key={t} type="button" data-testid={`node-add-${t}`} onClick={() => addNode(t)} className="rounded px-1 py-0.5 text-left text-[12px] hover:bg-surface-3">{NODE_DEFS[t].label}</button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden bg-[#1a1720]">
        <svg ref={svg} className="absolute inset-0 h-full w-full" onPointerDown={onBgDown} onWheel={(e) => setPan((p) => ({ ...p, k: Math.max(0.3, Math.min(2.5, p.k * (e.deltaY < 0 ? 1.1 : 1 / 1.1))) }))} data-testid="node-canvas">
          <defs><pattern id="ngrid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="#25212c" strokeWidth="1" /></pattern></defs>
          <rect width="100%" height="100%" fill="url(#ngrid)" />
          <g transform={`translate(${pan.x},${pan.y}) scale(${pan.k})`}>
            {g.links.map((l, i) => {
              if (!g.nodes.some((n) => n.id === l.from) || !g.nodes.some((n) => n.id === l.to)) return null;
              const t = NODE_DEFS[g.nodes.find((n) => n.id === l.from)!.type].outputs.find((x) => x.name === l.out)?.type ?? 'float';
              return <path key={i} d={curve(sockOut(l.from, l.out), sockIn(l.to, l.in))} fill="none" stroke={SOCK_COLOR[t]} strokeWidth={2} opacity={0.9} data-link={`${l.from}:${l.out}>${l.to}:${l.in}`} />;
            })}
            {wire && <path d={curve(sockOut(wire.from, wire.out), { x: wire.x, y: wire.y })} fill="none" stroke="#fff" strokeWidth={2} strokeDasharray="4 3" />}
            {g.nodes.map((n) => {
              const d = NODE_DEFS[n.type];
              const L = layouts.get(n.id)!;
              const linked = linkedInputs(n.id);
              return (
                <g key={n.id} transform={`translate(${n.x},${n.y})`} data-node={n.type}>
                  <rect width={W_NODE} height={L.h} rx={6} fill="#2a2532" stroke={sel === n.id ? '#ffb35c' : '#3c3546'} strokeWidth={sel === n.id ? 2 : 1} />
                  <path d={`M0,6 a6,6 0 0 1 6,-6 h${W_NODE - 12} a6,6 0 0 1 6,6 v${HDR - 6} h-${W_NODE} Z`} fill={GROUP_COLOR[d.group]} onPointerDown={(e) => startNodeDrag(e, n)} style={{ cursor: 'move' }} />
                  <text x={8} y={15} fontSize={11.5} fontWeight={700} fill="#f3eefa" pointerEvents="none">{d.label}</text>
                  {d.outputs.map((s) => (
                    <g key={s.name}>
                      <text x={W_NODE - 12} y={L.outY[s.name]! + 4} fontSize={11} fill="#d9d2e6" textAnchor="end" pointerEvents="none">{s.name}</text>
                      <circle cx={W_NODE} cy={L.outY[s.name]} r={5.5} fill={SOCK_COLOR[s.type]} stroke="#111" onPointerDown={(e) => startWire(e, n, s.name)} style={{ cursor: 'crosshair' }} data-socket-out={`${n.id}|${s.name}`} />
                    </g>
                  ))}
                  {(d.options ?? []).map((op) => (
                    <foreignObject key={op.name} x={8} y={L.optY[op.name]} width={W_NODE - 16} height={22}>
                      <select value={String(n.values[op.name] ?? op.def)} onChange={(e) => setNode(n.id, { [op.name]: e.target.value }, 'Node option')} className="w-full rounded border border-line bg-surface-2 px-1 text-[11px]" data-node-option={`${n.id}:${op.name}`}>
                        {op.choices.map((c) => <option key={c} value={c}>{op.name === 'Bump strength' ? `Bump ×${c}` : c}</option>)}
                      </select>
                    </foreignObject>
                  ))}
                  {d.image && (
                    <foreignObject x={8} y={L.extraY} width={W_NODE - 16} height={22}>
                      <select value={String(n.values.image ?? '')} onChange={(e) => setNode(n.id, { image: e.target.value }, 'Node image')} className="w-full rounded border border-line bg-surface-2 px-1 text-[11px]" data-node-image={n.id}>
                        <option value="">— image —</option>
                        {textures.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                    </foreignObject>
                  )}
                  {d.ramp && (
                    <foreignObject x={8} y={L.extraY} width={W_NODE - 16} height={24 + ((n.values.stops as unknown[] | undefined)?.length ?? 2) * 22}>
                      <RampEditor stops={(n.values.stops as Array<{ pos: number; color: string }> | undefined) ?? [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }]} onChange={(stops) => setNode(n.id, { stops }, 'Color ramp')} />
                    </foreignObject>
                  )}
                  {d.inputs.map((s) => (
                    <g key={s.name}>
                      <circle cx={0} cy={L.inY[s.name]} r={5.5} fill={SOCK_COLOR[s.type]} stroke="#111" data-socket-in={`${n.id}|${s.name}`}
                        onPointerDown={(e) => { e.stopPropagation(); if (linked.has(s.name)) setGraph({ ...g, links: g.links.filter((l) => !(l.to === n.id && l.in === s.name)) }, 'Unlink'); }} style={{ cursor: linked.has(s.name) ? 'pointer' : 'default' }} />
                      <text x={12} y={L.inY[s.name]! + 4} fontSize={11} fill="#d9d2e6" pointerEvents="none">{s.name}</text>
                      {!linked.has(s.name) && !(s.type === 'vector' && s.name === 'Vector') && (
                        <foreignObject x={s.type === 'vector' ? 12 : W_NODE - 70} y={s.type === 'vector' ? L.inY[s.name]! + 8 : L.inY[s.name]! - 9} width={s.type === 'vector' ? W_NODE - 20 : 64} height={20}>
                          <ValueEditor n={n} name={s.name} type={s.type} graph={g} setGraph={setGraph} />
                        </foreignObject>
                      )}
                    </g>
                  ))}
                </g>
              );
            })}
          </g>
        </svg>
        <div className="pointer-events-none absolute bottom-2 right-2 rounded border border-line bg-surface/90 p-1 text-center text-[10px] text-muted">
          <canvas ref={preview} width={96} height={96} className="block rounded" data-testid="node-preview" />
          Base colour bake
        </div>
      </div>
    </div>
  );
}

function RampEditor({ stops, onChange }: { stops: Array<{ pos: number; color: string }>; onChange: (s: Array<{ pos: number; color: string }>) => void }) {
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

void hexToRgb;
export const _unused = (x: StudioObject | null) => activeObject() ?? x;
