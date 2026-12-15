// Geometry Node editor (bottom area): node canvas with wiring, multi-select, groups, repeat zones,
// the tree interface (exposed inputs / outputs) and the Spreadsheet.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Ico } from '../../ui/Ico';
import { fail, useStudio } from '../store';
import { GEO_NODES, isFieldSock, optValue, socketsOf, type Cat, type SockDef } from './defs';
import { geoMakesCycle, itemsOf, usedTrees } from './evaluate';
import {
  activateViewer, addNode, addPreset, blankTree, commitTrees, deleteNodes, getTree, gid, linkSockets, makeGroup, openTree, setRepeatItems, ungroup, updateTree, useGeoUI,
} from './actions';
import { geoRecordsOf, treeMap, treesOf, useGeoRecords } from './modifier';
import { PRESETS, type PresetKind } from './presets';
import { fmtCell, sheetColumns, sheetDomains } from './sheet';
import { EMPTY } from './geometry';
import type { GItem, GSock, GValue, GeoIface, GeoNode, GeoTree } from './types';

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');
const TB = ({ children, onClick, title, testid, active, disabled }: { children: React.ReactNode; onClick: () => void; title?: string; testid?: string; active?: boolean; disabled?: boolean }) => (
  <button type="button" title={title} data-testid={testid} disabled={disabled} onClick={onClick} className={cx('inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11.5px] font-bold disabled:opacity-40', active ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink')}>{children}</button>
);

export const SOCK_COLOR: Record<GSock, string> = { geometry: '#00d6a3', float: '#a1a1a1', int: '#598c5c', bool: '#cca6d6', vector: '#6363c7', string: '#70b2ff', object: '#ed9e5c' };
const CAT_COLOR: Record<Cat, string> = {
  Input: '#83314a', Geometry: '#1d725e', Mesh: '#1d725e', 'Mesh Primitives': '#1d725e', Curve: '#1d725e', 'Curve Primitives': '#1d725e', Point: '#1d725e', Instances: '#1d725e',
  Volume: '#1d725e', Attribute: '#1d725e', Math: '#246283', Vector: '#3c3c83', Utilities: '#246283', Texture: '#79461d', Group: '#3b5959', Output: '#4d1730',
};
const MENU: Array<{ title: string; cats: Cat[] }> = [
  { title: 'Input', cats: ['Input'] },
  { title: 'Geometry', cats: ['Geometry', 'Attribute', 'Output'] },
  { title: 'Mesh', cats: ['Mesh', 'Mesh Primitives'] },
  { title: 'Curve / Point', cats: ['Curve', 'Curve Primitives', 'Point', 'Instances'] },
  { title: 'Volume', cats: ['Volume'] },
  { title: 'Utilities', cats: ['Utilities', 'Math', 'Vector', 'Texture'] },
];
const W = 196, HDR = 22, ROW = 20;
const SOCK_TYPES: GSock[] = ['geometry', 'float', 'int', 'bool', 'vector', 'string', 'object'];

interface Lay { h: number; outY: Record<string, number>; inY: Record<string, number>; optY: number[]; bodyY: number; bodyH: number; ins: SockDef[]; outs: SockDef[]; vecRow: Set<string> }

function bodyHeight(n: GeoNode, kind: string | undefined): number {
  if (kind === 'curve') return 104;
  if (kind === 'objects') return 26 + (Array.isArray(n.values.objects) ? n.values.objects.length : 0) * 20;
  if (kind === 'items') return 28 + itemsOf(n).length * 22;
  return 0;
}

function layout(n: GeoNode, tree: GeoTree, trees: Map<string, GeoTree>, linked: Set<string>): Lay {
  const s = socketsOf(n, tree, trees);
  const def = GEO_NODES[n.type];
  const outs = [...s.outputs, ...(n.type === 'group_input' ? [{ name: '__new', type: 'float' as GSock }] : [])];
  const ins = [...s.inputs, ...(n.type === 'group_output' ? [{ name: '__new', type: 'float' as GSock }] : [])];
  let y = HDR + 4;
  const outY: Record<string, number> = {}, inY: Record<string, number> = {};
  for (const o of outs) { outY[o.name] = y + ROW / 2; y += ROW; }
  if (n.type === 'group') y += 26;
  const optY: number[] = [];
  for (const _ of def?.options ?? []) { optY.push(y); y += 24; }
  const bodyY = y, bodyH = bodyHeight(n, def?.body);
  y += bodyH;
  const vecRow = new Set<string>();
  for (const i of ins) {
    inY[i.name] = y + ROW / 2;
    y += ROW;
    if (i.type === 'vector' && !i.implicit && !linked.has(i.name)) { vecRow.add(i.name); y += 22; }
  }
  return { h: y + 6, outY, inY, optY, bodyY, bodyH, ins, outs, vecRow };
}

function nodeTitle(n: GeoNode, trees: Map<string, GeoTree>) {
  if (n.type === 'group') return trees.get(String(n.values.tree ?? ''))?.name ?? 'Group';
  return GEO_NODES[n.type]?.label ?? n.type;
}

// ---------------------------------------------------------------- small value editors

function NumIn({ value, onChange, int, testid, w = 62, min, max }: { value: number; onChange: (v: number) => void; int?: boolean; testid?: string; w?: number; min?: number; max?: number }) {
  return <input type="number" step={int ? 1 : 0.1} min={min} max={max} value={Number.isFinite(value) ? +value.toFixed(4) : 0} data-gval={testid} onChange={(e) => { let v = Number(e.target.value); if (int) v = Math.round(v); onChange(v); }} onPointerDown={(e) => e.stopPropagation()} style={{ width: w }} className="rounded border border-line bg-surface-2 px-1 text-[11px]" />;
}

/** Material picker for Set Material: the materials of the open object's slots. */
function MaterialSelect({ value, set, testid }: { value: string; set: (v: string) => void; testid: string }) {
  const obj = useStudio((st) => st.doc.objects.find((x) => x.id === st.active));
  const mats = useStudio((st) => st.doc.materials);
  const slots = useMemo(() => (obj?.materials ?? []).map((id) => mats.find((m) => m.id === id)).filter(Boolean) as Array<{ id: string; name: string }>, [obj?.materials, mats]);
  return (
    <select value={value} data-gval={testid} onChange={(e) => set(e.target.value)} onPointerDown={(e) => e.stopPropagation()} className="w-[100px] rounded border border-line bg-surface-2 px-0.5 text-[11px]">
      <option value="">— material —</option>
      {slots.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select>
  );
}

function SockValue({ s, value, set, testid, objects }: { s: SockDef; value: GValue | undefined; set: (v: GValue) => void; testid: string; objects: Array<{ id: string; name: string }> }) {
  const raw = value ?? (s.def as GValue | undefined);
  if (s.type === 'bool') return <input type="checkbox" checked={!!raw} data-gval={testid} onChange={(e) => set(e.target.checked)} onPointerDown={(e) => e.stopPropagation()} />;
  if (s.type === 'float' || s.type === 'int') return <NumIn value={typeof raw === 'number' ? raw : 0} int={s.type === 'int'} onChange={set} testid={testid} min={s.min} max={s.max} />;
  if (s.type === 'string' && s.name === 'Material') return <MaterialSelect value={typeof raw === 'string' ? raw : ''} set={set} testid={testid} />;
  if (s.type === 'string') return <input type="text" value={typeof raw === 'string' ? raw : ''} data-gval={testid} onChange={(e) => set(e.target.value)} onPointerDown={(e) => e.stopPropagation()} className="w-[96px] rounded border border-line bg-surface-2 px-1 text-[11px]" />;
  if (s.type === 'object') {
    return (
      <select value={typeof raw === 'string' ? raw : ''} data-gval={testid} onChange={(e) => set(e.target.value)} onPointerDown={(e) => e.stopPropagation()} className="w-[100px] rounded border border-line bg-surface-2 px-0.5 text-[11px]">
        <option value="">— object —</option>
        {objects.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    );
  }
  if (s.type === 'vector') {
    const v = (Array.isArray(raw) && typeof raw[0] === 'number' ? raw : [0, 0, 0]) as [number, number, number];
    return <div className="flex gap-0.5">{[0, 1, 2].map((k) => <NumIn key={k} w={52} value={v[k]!} testid={`${testid}:${k}`} onChange={(x) => { const c = [...v] as [number, number, number]; c[k] = x; set(c); }} />)}</div>;
  }
  return null;
}

function CurveBody({ points, set }: { points: Array<[number, number]>; set: (p: Array<[number, number]>) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  const Wc = W - 16, H = 96;
  const drag = (i: number) => (e: React.PointerEvent) => {
    e.stopPropagation();
    const mv = (ev: PointerEvent) => {
      const r = ref.current!.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), y = Math.max(0, Math.min(1, 1 - (ev.clientY - r.top) / r.height));
      set(sorted.map((p, k) => (k === i ? [+x.toFixed(3), +y.toFixed(3)] : p)));
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const path = Array.from({ length: 41 }, (_, k) => {
    const x = k / 40;
    let y = sorted[0]?.[1] ?? 0;
    for (let i = 1; i < sorted.length; i++) if (x >= sorted[i - 1]![0]) { const a = sorted[i - 1]!, b = sorted[i]!; const t = b[0] > a[0] ? Math.min(1, (x - a[0]) / (b[0] - a[0])) : 0; y = a[1] + (b[1] - a[1]) * t * t * (3 - 2 * t); }
    return `${k ? 'L' : 'M'}${x * Wc},${(1 - y) * H}`;
  }).join(' ');
  return (
    <svg ref={ref} width={Wc} height={H} className="rounded bg-[#1d1a22]" onDoubleClick={(e) => { const r = ref.current!.getBoundingClientRect(); set([...sorted, [+((e.clientX - r.left) / r.width).toFixed(3), +(1 - (e.clientY - r.top) / r.height).toFixed(3)]]); }} onPointerDown={(e) => e.stopPropagation()}>
      <path d={path} fill="none" stroke="#ddd" strokeWidth={1.5} />
      {sorted.map((p, i) => <circle key={i} cx={p[0] * Wc} cy={(1 - p[1]) * H} r={4} fill="#ffb35c" onPointerDown={drag(i)} onContextMenu={(e) => { e.preventDefault(); if (sorted.length > 2) set(sorted.filter((_, k) => k !== i)); }} style={{ cursor: 'grab' }} />)}
    </svg>
  );
}

// ---------------------------------------------------------------- editor

export function GeoNodeEditor() {
  const ui = useGeoUI();
  const doc = useStudio((s) => s.doc);
  const active = useStudio((s) => s.doc.objects.find((x) => x.id === s.active) ?? null);
  useGeoRecords((s) => s.v);
  const trees = useMemo(() => treeMap(doc), [doc]);
  const objects = useMemo(() => doc.objects.map((o) => ({ id: o.id, name: o.name })), [doc.objects]);
  // default tree: the active object's first Geometry Nodes modifier
  const fallback = active?.modifiers.find((m) => m.type === 'geonodes')?.params.tree;
  const treeId = ui.tree && trees.has(ui.tree) ? ui.tree : typeof fallback === 'string' && trees.has(fallback) ? fallback : null;
  const tree = treeId ? trees.get(treeId)! : null;
  const [pan, setPan] = useState({ x: 30, y: 20, k: 0.9 });
  const [sel, setSel] = useState<string[]>([]);
  const [wire, setWire] = useState<{ from: string; out: string; x: number; y: number } | null>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [menu, setMenu] = useState(false);
  const [iface, setIface] = useState(false);
  const [live, setLive] = useState<GeoTree | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const hover = useRef(false);
  const t = live && tree && live.id === tree.id ? live : tree;
  const records = active ? geoRecordsOf(active.id) : [];
  const errorOf = (id: string) => { for (const r of records) for (const [k, v] of r.errors) if (k === id || k.endsWith(`/${id}`)) return v; return null; };
  const set = (nt: GeoTree, label = 'Edit nodes') => updateTree(nt, label);

  const doDelete = () => { if (t && sel.length) { set(deleteNodes(t, sel), 'Delete nodes'); setSel([]); } };
  const doGroup = () => {
    if (!t) return;
    const r = makeGroup(t, sel, trees);
    if (!r) return fail('Select nodes to group.');
    commitTrees([r.parent, r.group], 'Make group');
    setSel([r.parent.nodes[r.parent.nodes.length - 1]!.id]);
  };
  const doUngroup = () => {
    if (!t) return;
    const g = sel.map((id) => t.nodes.find((n) => n.id === id)).find((n) => n?.type === 'group');
    if (!g) return fail('Select a group node.');
    const r = ungroup(t, g.id, trees);
    if (r) { set(r, 'Ungroup'); setSel([]); }
  };
  const enter = () => {
    const g = t?.nodes.find((n) => sel.includes(n.id) && n.type === 'group');
    const sub = g ? trees.get(String(g.values.tree ?? '')) : null;
    if (!t || !sub) return;
    useGeoUI.setState({ tree: sub.id, path: [...ui.path, t.id] });
    setSel([]);
  };
  const exit = () => {
    if (!ui.path.length) return;
    useGeoUI.setState({ tree: ui.path[ui.path.length - 1]!, path: ui.path.slice(0, -1) });
    setSel([]);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) return;
      if (!hover.current) return;
      const k = e.key.toLowerCase();
      const handled = () => { e.preventDefault(); e.stopPropagation(); };
      if ((k === 'delete' || k === 'x') && sel.length && !e.ctrlKey) { handled(); doDelete(); }
      else if (k === 'g' && e.ctrlKey && e.altKey) { handled(); doUngroup(); }
      else if (k === 'g' && e.ctrlKey) { handled(); doGroup(); }
      else if (k === 'tab') { handled(); if (t?.nodes.some((n) => sel.includes(n.id) && n.type === 'group')) enter(); else exit(); }
      else if (k === 'a' && e.shiftKey) { handled(); setMenu(true); }
      else if (k === 'a' && !e.ctrlKey && t) { handled(); setSel(t.nodes.map((n) => n.id)); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const header = (
    <div className="relative flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line px-2 py-1">
      <span className="mr-1 text-[11.5px] font-extrabold uppercase tracking-[0.8px] text-muted">Geometry Nodes</span>
      <select value={treeId ?? ''} data-testid="gn-tree" onChange={(e) => { if (e.target.value === '__new') { const nt = blankTree('NodeGroup'); commitTrees([nt], 'New node tree'); openTree(nt.id); } else openTree(e.target.value || null); }} className="h-6 max-w-[160px] rounded border border-line bg-surface-2 px-1 text-[11.5px]">
        <option value="">— node tree —</option>
        {treesOf(doc).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        <option value="__new">+ New tree</option>
      </select>
      {tree && <input value={tree.name} data-testid="gn-tree-name" onChange={(e) => set({ ...tree, name: e.target.value }, 'Rename tree')} className="h-6 w-[110px] rounded border border-line bg-surface-2 px-1 text-[11.5px]" />}
      {ui.path.length > 0 && <TB testid="gn-exit" onClick={exit} title="Back to the parent tree (Tab)"><Ico name="up" size={13} /> Parent</TB>}
      {tree && <TB testid="gn-add" active={menu} onClick={() => setMenu((v) => !v)}><Ico name="plus" size={14} /> Add</TB>}
      {tree && <TB testid="gn-make-group" onClick={doGroup} disabled={!sel.length} title="Make a node group from the selection (Ctrl+G)">Group</TB>}
      {tree && <TB testid="gn-ungroup" onClick={doUngroup} title="Ungroup (Ctrl+Alt+G)">Ungroup</TB>}
      {tree && <TB testid="gn-enter" onClick={enter} title="Edit the selected group (Tab)">Edit group</TB>}
      {tree && <TB testid="gn-iface" active={iface} onClick={() => setIface((v) => !v)} title="Inputs and outputs of this tree">Interface</TB>}
      <TB testid="gn-sheet" active={ui.spreadsheet} onClick={() => useGeoUI.setState({ spreadsheet: !ui.spreadsheet })} title="Spreadsheet">Spreadsheet</TB>
      <span className="ml-auto pl-2 text-[11px] text-faint">Drag sockets to link · Shift-click / Shift-drag selects · X deletes · Ctrl+G groups · Tab enters a group</span>
      <TB onClick={() => useGeoUI.setState({ open: false })} title="Close" testid="gn-close"><Ico name="close" size={14} /></TB>
    </div>
  );

  if (!t) {
    return (
      <div className="flex h-[340px] shrink-0 flex-col border-t border-line bg-surface" data-testid="geo-editor">
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted">
          <p className="m-0 text-[12.5px]">{active ? 'Pick a node tree above, or add a Geometry Nodes modifier.' : 'Select a mesh object.'}</p>
          <div className="flex gap-1">
            {(Object.keys(PRESETS) as PresetKind[]).map((k) => <button key={k} type="button" data-testid={`gn-preset-${k}`} className="rounded border border-line bg-surface-2 px-2 py-0.5 text-[12px] hover:bg-surface-3" onClick={() => addPreset(k)}>{PRESETS[k].label}</button>)}
          </div>
        </div>
      </div>
    );
  }

  const linkedSet = (id: string) => new Set(t.links.filter((l) => l.to === id).map((l) => l.in));
  const lays = new Map(t.nodes.map((n) => [n.id, layout(n, t, trees, linkedSet(n.id))]));
  const toLocal = (e: { clientX: number; clientY: number }) => { const r = svg.current!.getBoundingClientRect(); return { x: (e.clientX - r.left - pan.x) / pan.k, y: (e.clientY - r.top - pan.y) / pan.k }; };
  const setNodeValues = (id: string, values: GeoNode['values'], label = 'Node value') => set({ ...t, nodes: t.nodes.map((x) => (x.id === id ? { ...x, values: { ...x.values, ...values } } : x)) }, label);

  const add = (type: string) => {
    const r = svg.current!.getBoundingClientRect();
    const px = (r.width / 2 - pan.x) / pan.k - W / 2;
    let py = (r.height / 2 - pan.y) / pan.k - 60;
    // slide down until the new node does not sit on top of another one
    for (let i = 0; i < 40 && t.nodes.some((n) => Math.abs(n.x - px) < W && Math.abs(n.y - py) < 120); i++) py += 40;
    const res = addNode(t, type, px, py, {});
    set(res.tree, 'Add node');
    setSel(res.ids);
    setMenu(false);
  };
  const addGroupNode = (gidv: string) => {
    const r = svg.current!.getBoundingClientRect();
    const res = addNode(t, 'group', (r.width / 2 - pan.x) / pan.k - W / 2, (r.height / 2 - pan.y) / pan.k - 60, { tree: gidv });
    set(res.tree, 'Add group');
    setSel(res.ids);
    setMenu(false);
  };
  const startNodeDrag = (e: React.PointerEvent, n: GeoNode) => {
    e.stopPropagation();
    e.preventDefault();
    const ids = e.shiftKey ? (sel.includes(n.id) ? sel.filter((x) => x !== n.id) : [...sel, n.id]) : sel.includes(n.id) ? sel : [n.id];
    setSel(ids);
    if (e.shiftKey) return;
    const p0 = toLocal(e);
    const base = t;
    let moved: GeoTree = base;
    const mv = (ev: PointerEvent) => { const p = toLocal(ev); moved = { ...base, nodes: base.nodes.map((x) => (ids.includes(x.id) ? { ...x, x: x.x + p.x - p0.x, y: x.y + p.y - p0.y } : x)) }; setLive(moved); };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); setLive(null); if (moved !== base) set(moved, 'Move nodes'); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const startWire = (e: React.PointerEvent, n: GeoNode, out: string) => {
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
      const target = el?.closest('[data-gsock-in]')?.getAttribute('data-gsock-in');
      if (!target) return;
      const [to, inn] = target.split('|') as [string, string];
      if (geoMakesCycle(t, n.id, to)) { fail('That link would make a loop.'); return; }
      const toNode = t.nodes.find((x) => x.id === to);
      const multi = !!(toNode && socketsOf(toNode, t, trees).inputs.find((s) => s.name === inn)?.multi);
      set(linkSockets(t, n.id, out, to, inn, trees, multi), 'Link nodes');
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const onBgDown = (e: React.PointerEvent) => {
    setMenu(false);
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (e.shiftKey || e.ctrlKey) {
      const p0 = toLocal(e);
      let b = { x0: p0.x, y0: p0.y, x1: p0.x, y1: p0.y };
      setBox(b);
      const mv = (ev: PointerEvent) => { const p = toLocal(ev); b = { ...b, x1: p.x, y1: p.y }; setBox(b); };
      const up = () => {
        window.removeEventListener('pointermove', mv);
        window.removeEventListener('pointerup', up);
        setBox(null);
        const [x0, x1] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)], [y0, y1] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
        const hit = t.nodes.filter((n) => n.x < x1 && n.x + W > x0 && n.y < y1 && n.y + (lays.get(n.id)?.h ?? 40) > y0).map((n) => n.id);
        setSel((s) => [...new Set([...s, ...hit])]);
      };
      window.addEventListener('pointermove', mv);
      window.addEventListener('pointerup', up);
      return;
    }
    setSel([]);
    const sx = e.clientX, sy = e.clientY, p0 = { ...pan };
    const mv = (ev: PointerEvent) => setPan({ ...p0, x: p0.x + ev.clientX - sx, y: p0.y + ev.clientY - sy });
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const sockOut = (id: string, name: string) => { const n = t.nodes.find((x) => x.id === id); const L = lays.get(id); return n && L ? { x: n.x + W, y: n.y + (L.outY[name] ?? HDR / 2) } : null; };
  const sockIn = (id: string, name: string) => { const n = t.nodes.find((x) => x.id === id); const L = lays.get(id); return n && L ? { x: n.x, y: n.y + (L.inY[name] ?? HDR / 2) } : null; };
  const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => { const dx = Math.max(40, Math.abs(b.x - a.x) / 2); return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`; };
  // groups that may be inserted here (not this tree, not trees that use it)
  const insertable = treesOf(doc).filter((g) => g.id !== t.id && !usedTrees(g, trees).has(t.id));
  const zoneRects = t.nodes.filter((n) => n.type === 'repeat_in').map((a) => {
    const b = t.nodes.find((x) => x.id === a.values.pair);
    if (!b) return null;
    const la = lays.get(a.id)!, lb = lays.get(b.id)!;
    const x0 = Math.min(a.x, b.x) - 14, y0 = Math.min(a.y, b.y) - 14, x1 = Math.max(a.x, b.x) + W + 14, y1 = Math.max(a.y + la.h, b.y + lb.h) + 14;
    return <rect key={a.id} x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={10} fill="#3a2f4a" opacity={0.45} stroke="#7b5ea8" strokeDasharray="5 4" data-gzone={a.id} />;
  });

  return (
    <div className="flex h-[340px] shrink-0 flex-col border-t border-line bg-surface" data-testid="geo-editor">
      {header}
      <div className="flex min-h-0 flex-1">
        {iface && <InterfacePanel tree={t} />}
        <div className="relative min-h-0 flex-1 select-none overflow-hidden bg-[#1a1720]" onPointerEnter={() => { hover.current = true; }} onPointerLeave={() => { hover.current = false; }}>
          {menu && (
            <div className="absolute left-2 top-1 z-20 flex max-h-[300px] gap-3 overflow-auto rounded-lg border border-line-strong bg-surface-2 p-2 shadow-xl" data-testid="gn-add-menu">
              {MENU.map((col) => (
                <div key={col.title} className="flex min-w-[130px] flex-col">
                  <span className="mb-0.5 text-[10.5px] font-extrabold uppercase text-muted">{col.title}</span>
                  {Object.entries(GEO_NODES).filter(([k, d]) => col.cats.includes(d.cat) && !['group', 'group_input', 'group_output', 'repeat_in', 'repeat_out'].includes(k)).map(([k, d]) => (
                    <button key={k} type="button" data-testid={`gn-add-${k}`} onClick={() => add(k)} className="rounded px-1 py-0.5 text-left text-[12px] hover:bg-surface-3">{d.label}</button>
                  ))}
                  {col.title === 'Utilities' && <button type="button" data-testid="gn-add-repeat_zone" onClick={() => add('repeat_zone')} className="rounded px-1 py-0.5 text-left text-[12px] hover:bg-surface-3">Repeat Zone</button>}
                  {col.title === 'Input' && <button type="button" data-testid="gn-add-group_input" onClick={() => add('group_input')} className="rounded px-1 py-0.5 text-left text-[12px] hover:bg-surface-3">Group Input</button>}
                </div>
              ))}
              <div className="flex min-w-[130px] flex-col">
                <span className="mb-0.5 text-[10.5px] font-extrabold uppercase text-muted">Groups</span>
                {insertable.map((g) => <button key={g.id} type="button" data-testid={`gn-add-group-${g.name}`} onClick={() => addGroupNode(g.id)} className="rounded px-1 py-0.5 text-left text-[12px] hover:bg-surface-3">{g.name}</button>)}
                {!insertable.length && <span className="text-[11px] text-faint">Make a group with Ctrl+G</span>}
                <span className="mb-0.5 mt-2 text-[10.5px] font-extrabold uppercase text-muted">Presets (new modifier)</span>
                {(Object.keys(PRESETS) as PresetKind[]).map((k) => <button key={k} type="button" title={PRESETS[k].hint} data-testid={`gn-preset-${k}`} onClick={() => { setMenu(false); addPreset(k); }} className="rounded px-1 py-0.5 text-left text-[12px] hover:bg-surface-3">{PRESETS[k].label}</button>)}
              </div>
            </div>
          )}
          <svg ref={svg} className="absolute inset-0 h-full w-full" onPointerDown={onBgDown} onWheel={(e) => setPan((p) => ({ ...p, k: Math.max(0.25, Math.min(2.5, p.k * (e.deltaY < 0 ? 1.1 : 1 / 1.1))) }))} data-testid="gn-canvas">
            <defs><pattern id="gngrid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="#25212c" strokeWidth="1" /></pattern></defs>
            <rect width="100%" height="100%" fill="url(#gngrid)" />
            <g transform={`translate(${pan.x},${pan.y}) scale(${pan.k})`}>
              {zoneRects}
              {t.links.map((l, i) => {
                const a = sockOut(l.from, l.out), b = sockIn(l.to, l.in);
                if (!a || !b) return null;
                const from = t.nodes.find((n) => n.id === l.from)!;
                const ty = socketsOf(from, t, trees).outputs.find((s) => s.name === l.out)?.type ?? 'float';
                const toTy = socketsOf(t.nodes.find((n) => n.id === l.to)!, t, trees).inputs.find((s) => s.name === l.in)?.type;
                const bad = toTy && ((ty === 'geometry') !== (toTy === 'geometry') || ((ty === 'string' || ty === 'object') !== (toTy === 'string' || toTy === 'object')));
                return <path key={i} d={curve(a, b)} fill="none" stroke={bad ? '#e04848' : SOCK_COLOR[ty]} strokeWidth={2} opacity={0.9} strokeDasharray={isFieldSock(ty) && from.type !== 'value' && from.type !== 'integer' && from.type !== 'group_input' ? '6 3' : undefined} data-glink={`${l.from}:${l.out}>${l.to}:${l.in}`} />;
              })}
              {wire && (() => { const a = sockOut(wire.from, wire.out); return a ? <path d={curve(a, { x: wire.x, y: wire.y })} fill="none" stroke="#fff" strokeWidth={2} strokeDasharray="4 3" /> : null; })()}
              {box && <rect x={Math.min(box.x0, box.x1)} y={Math.min(box.y0, box.y1)} width={Math.abs(box.x1 - box.x0)} height={Math.abs(box.y1 - box.y0)} fill="#ffb35c22" stroke="#ffb35c" strokeDasharray="4 3" />}
              {t.nodes.map((n) => {
                const def = GEO_NODES[n.type];
                const L = lays.get(n.id)!;
                const linked = linkedSet(n.id);
                const isSel = sel.includes(n.id);
                const err = errorOf(n.id);
                const color = def ? CAT_COLOR[def.cat] : '#555';
                return (
                  <g key={n.id} transform={`translate(${n.x},${n.y})`} data-gnode={n.type} data-gnode-id={n.id}>
                    <rect width={W} height={L.h} rx={6} fill="#2a2532" stroke={err ? '#e04848' : isSel ? '#ffb35c' : '#3c3546'} strokeWidth={isSel || err ? 2 : 1} />
                    <path d={`M0,6 a6,6 0 0 1 6,-6 h${W - 12} a6,6 0 0 1 6,6 v${HDR - 6} h-${W} Z`} fill={color} onPointerDown={(e) => startNodeDrag(e, n)} onDoubleClick={() => { if (n.type === 'group') { setSel([n.id]); const sub = trees.get(String(n.values.tree ?? '')); if (sub) { useGeoUI.setState({ tree: sub.id, path: [...ui.path, t.id] }); setSel([]); } } }} style={{ cursor: 'move' }} data-gnode-header={n.id} />
                    <text x={8} y={15} fontSize={11.5} fontWeight={700} fill="#f3eefa" pointerEvents="none">{nodeTitle(n, trees)}</text>
                    {n.type === 'viewer' && (
                      <g onPointerDown={(e) => { e.stopPropagation(); set(activateViewer(t, n.values.active === true ? null : n.id), 'Viewer'); }} style={{ cursor: 'pointer' }} data-gviewer-toggle={n.id}>
                        <rect x={W - 26} y={3} width={20} height={16} rx={3} fill={n.values.active === true ? '#ffb35c' : '#00000040'} />
                        <text x={W - 16} y={15} fontSize={11} textAnchor="middle" fill="#111" pointerEvents="none">👁</text>
                      </g>
                    )}
                    {err && <title>{err}</title>}
                    {L.outs.map((s) => (
                      <g key={s.name}>
                        <text x={W - 12} y={L.outY[s.name]! + 4} fontSize={11} fill={s.name === '__new' ? '#7d748c' : '#d9d2e6'} textAnchor="end" pointerEvents="none">{s.name === '__new' ? '+' : s.name}</text>
                        <circle cx={W} cy={L.outY[s.name]} r={5.5} fill={s.name === '__new' ? 'transparent' : SOCK_COLOR[s.type]} stroke={s.name === '__new' ? '#7d748c' : '#111'} onPointerDown={(e) => startWire(e, n, s.name)} style={{ cursor: 'crosshair' }} data-gsock-out={`${n.id}|${s.name}`} />
                      </g>
                    ))}
                    {n.type === 'group' && (
                      <foreignObject x={8} y={L.outY[L.outs[L.outs.length - 1]?.name ?? ''] !== undefined ? L.outY[L.outs[L.outs.length - 1]!.name]! + ROW / 2 + 2 : HDR + 4} width={W - 16} height={22}>
                        <select value={String(n.values.tree ?? '')} onChange={(e) => setNodeValues(n.id, { tree: e.target.value }, 'Group tree')} onPointerDown={(e) => e.stopPropagation()} className="w-full rounded border border-line bg-surface-2 px-1 text-[11px]" data-gopt={`${n.id}:tree`}>
                          {[...insertable, ...treesOf(doc).filter((g) => g.id === n.values.tree && !insertable.includes(g))].map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                        </select>
                      </foreignObject>
                    )}
                    {(def?.options ?? []).map((o, i) => (
                      <foreignObject key={o.key} x={8} y={L.optY[i]} width={W - 16} height={22}>
                        <select value={optValue(n, o)} onChange={(e) => setNodeValues(n.id, { [o.key]: e.target.value }, 'Node option')} onPointerDown={(e) => e.stopPropagation()} title={o.label} className="w-full rounded border border-line bg-surface-2 px-1 text-[11px]" data-gopt={`${n.id}:${o.key}`}>
                          {o.choices.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </foreignObject>
                    ))}
                    {def?.body === 'curve' && (
                      <foreignObject x={8} y={L.bodyY} width={W - 16} height={L.bodyH}>
                        <CurveBody points={Array.isArray(n.values.points) && Array.isArray(n.values.points[0]) ? (n.values.points as Array<[number, number]>) : [[0, 0], [1, 1]]} set={(p) => setNodeValues(n.id, { points: p }, 'Float curve')} />
                      </foreignObject>
                    )}
                    {def?.body === 'objects' && (
                      <foreignObject x={8} y={L.bodyY} width={W - 16} height={L.bodyH}>
                        <ObjectsBody n={n} objects={objects} set={(ids) => setNodeValues(n.id, { objects: ids }, 'Join objects')} />
                      </foreignObject>
                    )}
                    {def?.body === 'items' && (
                      <foreignObject x={8} y={L.bodyY} width={W - 16} height={L.bodyH}>
                        <ItemsBody items={itemsOf(n)} set={(its) => set(setRepeatItems(t, n.id, its), 'Repeat items')} />
                      </foreignObject>
                    )}
                    {L.ins.map((s) => {
                      const editable = !linked.has(s.name) && s.type !== 'geometry' && !s.implicit && s.name !== '__new' && n.type !== 'group_output';
                      return (
                        <g key={s.name}>
                          {!s.noLink && (
                            <circle cx={0} cy={L.inY[s.name]} r={s.multi ? 6.5 : 5.5} fill={s.name === '__new' ? 'transparent' : SOCK_COLOR[s.type]} stroke={s.name === '__new' ? '#7d748c' : '#111'} data-gsock-in={`${n.id}|${s.name}`}
                              onPointerDown={(e) => { e.stopPropagation(); if (linked.has(s.name)) { const ls = t.links.filter((l) => l.to === n.id && l.in === s.name); const last = ls[ls.length - 1]!; set({ ...t, links: t.links.filter((l) => l !== last) }, 'Unlink'); } }} style={{ cursor: linked.has(s.name) ? 'pointer' : 'default' }} />
                          )}
                          <text x={12} y={L.inY[s.name]! + 4} fontSize={11} fill={s.name === '__new' ? '#7d748c' : '#d9d2e6'} pointerEvents="none">{s.name === '__new' ? '+' : s.name}{s.implicit && !linked.has(s.name) ? ' ·' : ''}</text>
                          {editable && (
                            <foreignObject x={s.type === 'vector' ? 10 : s.type === 'string' || s.type === 'object' ? W - 106 : s.type === 'bool' ? W - 26 : W - 70} y={s.type === 'vector' ? L.inY[s.name]! + 9 : L.inY[s.name]! - 9} width={s.type === 'vector' ? W - 16 : 104} height={20}>
                              <SockValue s={s} value={n.values[s.name]} set={(v) => setNodeValues(n.id, { [s.name]: v })} testid={`${n.id}:${s.name}`} objects={objects.filter((o) => o.id !== active?.id)} />
                            </foreignObject>
                          )}
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </g>
          </svg>
        </div>
        {ui.spreadsheet && <Spreadsheet />}
      </div>
    </div>
  );
}

function ObjectsBody({ n, objects, set }: { n: GeoNode; objects: Array<{ id: string; name: string }>; set: (ids: string[]) => void }) {
  const ids = Array.isArray(n.values.objects) ? (n.values.objects as string[]) : [];
  return (
    <div className="flex flex-col gap-0.5 text-[11px]" onPointerDown={(e) => e.stopPropagation()}>
      {ids.map((id) => (
        <div key={id} className="flex items-center gap-1"><span className="flex-1 truncate">{objects.find((o) => o.id === id)?.name ?? '(missing)'}</span><button type="button" className="text-muted hover:text-err" aria-label="Remove" onClick={() => set(ids.filter((x) => x !== id))}>×</button></div>
      ))}
      <select value="" data-gval={`${n.id}:objects`} onChange={(e) => e.target.value && set([...ids, e.target.value])} className="rounded border border-line bg-surface-2 px-0.5 text-[11px]">
        <option value="">+ object…</option>
        {objects.filter((o) => !ids.includes(o.id)).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    </div>
  );
}

function ItemsBody({ items, set }: { items: GItem[]; set: (i: GItem[]) => void }) {
  return (
    <div className="flex flex-col gap-0.5 text-[11px]" onPointerDown={(e) => e.stopPropagation()}>
      {items.map((it, i) => (
        <div key={i} className="flex items-center gap-1">
          <input value={it.name} onChange={(e) => set(items.map((x, k) => (k === i ? { ...x, name: e.target.value || x.name } : x)))} className="w-[80px] rounded border border-line bg-surface-2 px-1" />
          <span className="flex-1 text-faint">{it.type}</span>
          {items.length > 1 && <button type="button" className="text-muted hover:text-err" aria-label="Remove" onClick={() => set(items.filter((_, k) => k !== i))}>×</button>}
        </div>
      ))}
      <select value="" data-gval="repeat-add-item" onChange={(e) => { const ty = e.target.value as GSock; if (!ty) return; const base = ty[0]!.toUpperCase() + ty.slice(1); let name = base; for (let k = 1; items.some((x) => x.name === name); k++) name = `${base} ${k}`; set([...items, { name, type: ty }]); }} className="rounded border border-line bg-surface-2 px-0.5">
        <option value="">+ state item…</option>
        {SOCK_TYPES.filter((x) => x !== 'object' && x !== 'string').map((x) => <option key={x} value={x}>{x}</option>)}
      </select>
    </div>
  );
}

// ---------------------------------------------------------------- interface panel

function InterfacePanel({ tree }: { tree: GeoTree }) {
  const [addType, setAddType] = useState<GSock>('float');
  const upd = (key: 'inputs' | 'outputs', list: GeoIface[], oldName?: string, newName?: string) => {
    let t: GeoTree = { ...tree, [key]: list };
    if (oldName && newName && oldName !== newName) {
      // keep links to the renamed socket
      const io = key === 'inputs' ? 'group_input' : 'group_output';
      const ids = new Set(t.nodes.filter((n) => n.type === io).map((n) => n.id));
      t = { ...t, links: t.links.map((l) => (key === 'inputs' && ids.has(l.from) && l.out === oldName ? { ...l, out: newName } : key === 'outputs' && ids.has(l.to) && l.in === oldName ? { ...l, in: newName } : l)) };
    }
    updateTree(t, 'Edit interface');
  };
  const section = (key: 'inputs' | 'outputs') => {
    const list = tree[key];
    return (
      <div className="mb-2">
        <div className="mb-0.5 flex items-center justify-between text-[10.5px] font-extrabold uppercase text-muted">
          <span>{key}</span>
          <button type="button" data-testid={`gn-iface-add-${key}`} className="text-accent-hi" onClick={() => { let name = addType[0]!.toUpperCase() + addType.slice(1); for (let k = 1; list.some((x) => x.name === name); k++) name = `${addType[0]!.toUpperCase() + addType.slice(1)} ${k}`; upd(key, [...list, { id: gid(key === 'inputs' ? 'si' : 'so'), name, type: addType }]); }}>+ add</button>
        </div>
        {list.map((s, i) => (
          <div key={s.id} className="mb-1 rounded border border-line bg-surface-2 p-1" data-gn-iface={`${key}:${s.name}`}>
            <div className="flex items-center gap-1">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: SOCK_COLOR[s.type] }} />
              <input value={s.name} onChange={(e) => { const nn = e.target.value; if (!nn || list.some((x, k) => k !== i && x.name === nn)) return; upd(key, list.map((x, k) => (k === i ? { ...x, name: nn } : x)), s.name, nn); }} className="min-w-0 flex-1 rounded border border-line bg-surface px-1 text-[11px]" />
              <button type="button" className="text-[11px] text-muted hover:text-err" aria-label="Remove" onClick={() => upd(key, list.filter((_, k) => k !== i))}>×</button>
            </div>
            {key === 'inputs' && (s.type === 'float' || s.type === 'int') && (
              <div className="mt-0.5 flex items-center gap-1 text-[10.5px] text-muted">
                def <NumIn w={44} value={typeof s.def === 'number' ? s.def : 0} int={s.type === 'int'} onChange={(v) => upd(key, list.map((x, k) => (k === i ? { ...x, def: v } : x)))} />
                min <NumIn w={40} value={s.min ?? -1e4} onChange={(v) => upd(key, list.map((x, k) => (k === i ? { ...x, min: v } : x)))} />
                max <NumIn w={40} value={s.max ?? 1e4} onChange={(v) => upd(key, list.map((x, k) => (k === i ? { ...x, max: v } : x)))} />
              </div>
            )}
            {key === 'inputs' && s.type === 'bool' && <label className="mt-0.5 flex items-center gap-1 text-[10.5px] text-muted"><input type="checkbox" checked={!!s.def} onChange={(e) => upd(key, list.map((x, k) => (k === i ? { ...x, def: e.target.checked } : x)))} /> default</label>}
          </div>
        ))}
      </div>
    );
  };
  return (
    <div className="w-[230px] shrink-0 overflow-y-auto border-r border-line bg-surface p-2" data-testid="gn-interface">
      <div className="mb-2 flex items-center gap-1 text-[11px] text-muted">
        New socket type
        <select value={addType} onChange={(e) => setAddType(e.target.value as GSock)} className="rounded border border-line bg-surface-2 px-0.5 text-[11px]" data-testid="gn-iface-type">
          {SOCK_TYPES.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
      </div>
      {section('inputs')}
      {section('outputs')}
    </div>
  );
}

// ---------------------------------------------------------------- spreadsheet

export function Spreadsheet() {
  const ui = useGeoUI();
  useGeoRecords((s) => s.v);
  const active = useStudio((s) => s.doc.objects.find((x) => x.id === s.active) ?? null);
  const recs = active ? geoRecordsOf(active.id).filter((r) => active.modifiers.some((m) => m.id === r.modId)) : [];
  const viewerRec = recs.find((r) => r.viewer);
  const lastRec = recs.find((r) => r.last) ?? recs[recs.length - 1];
  const src = ui.sheetSource;
  const geo = src === 'viewer' ? viewerRec?.viewer?.geo ?? EMPTY : src === 'input' ? lastRec?.input ?? EMPTY : lastRec?.output ?? EMPTY;
  const doms = sheetDomains(geo);
  const dk = doms.some((d) => d.key === ui.sheetDomain) ? ui.sheetDomain : doms[0]?.key ?? '';
  const data = dk ? sheetColumns(geo, dk, src === 'viewer' ? viewerRec?.viewer?.value ?? null : null) : { count: 0, columns: [] };
  const rows = Math.min(data.count, 300);
  return (
    <div className="flex w-[420px] shrink-0 flex-col border-l border-line bg-surface" data-testid="gn-spreadsheet">
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1 text-[11px]">
        <span className="font-extrabold uppercase text-muted">Spreadsheet</span>
        <select value={src} data-testid="gn-sheet-source" onChange={(e) => useGeoUI.setState({ sheetSource: e.target.value as 'output' })} className="rounded border border-line bg-surface-2 px-0.5 text-[11px]">
          <option value="output">Evaluated</option>
          <option value="viewer">Viewer node</option>
          <option value="input">Original</option>
        </select>
        {lastRec && <span className="ml-auto text-faint">{lastRec.ms.toFixed(1)} ms</span>}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="w-[128px] shrink-0 overflow-y-auto border-r border-line p-1">
          {!doms.length && <p className="m-0 text-[11px] text-faint">{active ? (src === 'viewer' ? 'No active Viewer node.' : 'No evaluated geometry.') : 'Select an object.'}</p>}
          {doms.map((d) => (
            <button key={d.key} type="button" data-testid={`gn-sheet-dom-${d.key}`} data-count={d.count} onClick={() => useGeoUI.setState({ sheetDomain: d.key })} className={cx('flex w-full items-center justify-between rounded px-1 py-0.5 text-left text-[11px]', d.key === dk ? 'bg-accent/30 text-ink' : 'text-muted hover:bg-surface-3')}>
              <span className="truncate">{d.label.split(' · ')[1]}</span><span className="text-faint">{d.count}</span>
            </button>
          ))}
        </div>
        <div className="min-w-0 flex-1 overflow-auto" data-testid="gn-sheet-table" data-rows={data.count} data-columns={data.columns.map((c) => c.name).join(',')}>
          <table className="w-full border-collapse text-[10.5px] tabular-nums">
            <thead className="sticky top-0 bg-surface-2">
              <tr><th className="px-1 text-right font-bold text-muted">#</th>{data.columns.map((c) => <th key={c.name} className="whitespace-nowrap px-1 text-left font-bold text-muted">{c.name}</th>)}</tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, i) => (
                <tr key={i} className="odd:bg-surface-2/40">
                  <td className="px-1 text-right text-faint">{i}</td>
                  {data.columns.map((c) => <td key={c.name} className="whitespace-nowrap px-1">{fmtCell(c, i)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          {data.count > rows && <p className="m-1 text-[10.5px] text-faint">… {data.count - rows} more rows</p>}
        </div>
      </div>
    </div>
  );
}

export { getTree };
