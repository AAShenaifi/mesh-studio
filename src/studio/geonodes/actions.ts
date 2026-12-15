// Editing node trees in the Studio document: trees, the Geometry Nodes modifier, node groups
// (make group / ungroup), repeat zones and presets. Every change is one undo step.
import { create } from 'zustand';
import { activeObject, addPrimitive, fail, isMesh, objectById, say, sid, useStudio, withObject } from '../store';
import { newModifier, type Modifier } from '../mesh/modifiers';
import { socketsOf } from './defs';
import { treeMap, treesOf } from './modifier';
import { PRESETS, type PresetKind } from './presets';
import type { GItem, GSock, GeoIface, GeoLink, GeoNode, GeoTree } from './types';
import type { StudioDoc } from '../types';

/** Node editor UI state (which tree, the group path, spreadsheet). */
export const useGeoUI = create<{
  open: boolean;
  /** Tree being edited (top of the path). */
  tree: string | null;
  /** Group nodes entered from the root tree (for the breadcrumb / exit). */
  path: string[];
  spreadsheet: boolean;
  sheetSource: 'output' | 'viewer' | 'input';
  sheetDomain: string;
}>(() => ({ open: false, tree: null, path: [], spreadsheet: true, sheetSource: 'output', sheetDomain: 'mesh:point' }));

export const gid = (p = 'gn') => sid(p);

let coalesceKey = '';
let coalesceAt = 0;
/** Replaces / adds trees in one undo step (rapid value edits on one tree merge). */
export function commitTrees(next: GeoTree[], label: string, extra?: (doc: StudioDoc) => StudioDoc) {
  const s = useStudio.getState();
  const list = treesOf(s.doc);
  const ids = new Set(next.map((t) => t.id));
  let doc: StudioDoc = { ...s.doc, geoTrees: [...list.map((t) => (ids.has(t.id) ? next.find((x) => x.id === t.id)! : t)), ...next.filter((t) => !list.some((x) => x.id === t.id))] };
  if (extra) doc = extra(doc);
  const key = `${next.map((t) => t.id).join()}:${label}`;
  const now = performance.now();
  if (key === coalesceKey && now - coalesceAt < 800 && !extra) useStudio.setState({ doc });
  else s.commit(label, { doc });
  coalesceKey = key;
  coalesceAt = now;
}
export const updateTree = (t: GeoTree, label = 'Edit nodes') => commitTrees([t], label);
export const getTree = (id: string | null | undefined, doc = useStudio.getState().doc) => treesOf(doc).find((t) => t.id === id) ?? null;

function uniqueTreeName(doc: StudioDoc, base: string) {
  const names = new Set(treesOf(doc).map((t) => t.name));
  if (!names.has(base)) return base;
  for (let i = 1; ; i++) { const n = `${base}.${String(i).padStart(3, '0')}`; if (!names.has(n)) return n; }
}

/** Group Input → Group Output passing the geometry through (Blender's "New"). */
export function blankTree(name: string): GeoTree {
  const gi = gid(), go = gid();
  return {
    id: gid('gt'), name,
    nodes: [{ id: gi, type: 'group_input', x: 40, y: 80, values: {} }, { id: go, type: 'group_output', x: 520, y: 80, values: {} }],
    links: [{ from: gi, out: 'Geometry', to: go, in: 'Geometry' }],
    inputs: [{ id: gid('si'), name: 'Geometry', type: 'geometry' }],
    outputs: [{ id: gid('so'), name: 'Geometry', type: 'geometry' }],
  };
}

export function openTree(id: string | null) {
  useGeoUI.setState({ open: true, tree: id, path: [] });
  useStudio.setState({ nodeEditor: false, uvEditor: false });
}

/** Adds a Geometry Nodes modifier (with a new or given tree) to an object. */
export function addGeoModifier(objId?: string, tree?: GeoTree | string): Modifier | null {
  const s = useStudio.getState();
  const o = objId ? objectById(objId, s) : activeObject(s);
  if (!o || !isMesh(o)) { fail('Geometry Nodes work on mesh objects.'); return null; }
  let t: GeoTree | null = typeof tree === 'string' ? getTree(tree, s.doc) : tree ?? null;
  const fresh = !t || (typeof tree !== 'string' && !getTree(t.id, s.doc));
  if (!t) t = blankTree(uniqueTreeName(s.doc, 'Geometry Nodes'));
  else if (fresh) t = { ...t, name: uniqueTreeName(s.doc, t.name) };
  const md = newModifier('geonodes', sid('m'));
  md.name = t.name;
  md.params.tree = t.id;
  const tt = t;
  const doc0 = fresh ? { ...s.doc, geoTrees: [...treesOf(s.doc), tt] } : s.doc;
  s.commit(`Add ${md.name}`, { doc: withObject(doc0, o.id, { modifiers: [...o.modifiers, md] }) });
  openTree(tt.id);
  return md;
}

/** Points a modifier at another tree (or a new one). */
export function setModifierTree(objId: string, modId: string, treeId: string | 'new') {
  const s = useStudio.getState();
  const o = objectById(objId, s);
  if (!o) return;
  let doc = s.doc;
  let id = treeId;
  if (treeId === 'new') {
    const t = blankTree(uniqueTreeName(doc, 'Geometry Nodes'));
    doc = { ...doc, geoTrees: [...treesOf(doc), t] };
    id = t.id;
  }
  const name = getTree(id, doc)?.name ?? 'Geometry Nodes';
  s.commit('Node tree', { doc: withObject(doc, objId, { modifiers: o.modifiers.map((m) => (m.id === modId ? { ...m, name, params: { ...m.params, tree: id } } : m)) }) });
  openTree(id);
}

export function addPreset(kind: PresetKind) {
  if (!isMesh(activeObject())) addPrimitive('cube');
  const t = PRESETS[kind].build();
  const md = addGeoModifier(undefined, t);
  if (md) say(`Added the ${PRESETS[kind].label} node tree`);
  return md;
}

// ---------------------------------------------------------------- tree editing helpers

export function addNode(t: GeoTree, type: string, x: number, y: number, values: GeoNode['values'] = {}): { tree: GeoTree; ids: string[] } {
  if (type === 'repeat_zone') {
    const a = gid(), b = gid();
    const nodes: GeoNode[] = [
      { id: a, type: 'repeat_in', x, y, values: { pair: b, Iterations: 1 } },
      { id: b, type: 'repeat_out', x: x + 380, y, values: { pair: a, items: [{ name: 'Geometry', type: 'geometry' }] } },
    ];
    return { tree: { ...t, nodes: [...t.nodes, ...nodes], links: [...t.links, { from: a, out: 'Geometry', to: b, in: 'Geometry' }] }, ids: [a, b] };
  }
  const n: GeoNode = { id: gid(), type, x, y, values: type === 'float_curve' ? { points: [[0, 0], [0.5, 0.25], [1, 1]] } : values };
  return { tree: { ...t, nodes: [...t.nodes, n] }, ids: [n.id] };
}

/** Removes nodes (a repeat zone's partner goes too; Group Input / Output stay). */
export function deleteNodes(t: GeoTree, ids: string[]): GeoTree {
  const kill = new Set(ids);
  for (const n of t.nodes) if (kill.has(n.id) && (n.type === 'repeat_in' || n.type === 'repeat_out')) kill.add(String(n.values.pair ?? ''));
  for (const n of t.nodes) if (n.type === 'group_output' || (n.type === 'group_input' && t.nodes.filter((x) => x.type === 'group_input').length === 1)) kill.delete(n.id);
  return { ...t, nodes: t.nodes.filter((n) => !kill.has(n.id)), links: t.links.filter((l) => !kill.has(l.from) && !kill.has(l.to)) };
}

export function socketType(t: GeoTree, nodeId: string, sock: string, dir: 'in' | 'out', trees: Map<string, GeoTree>): GSock | null {
  const n = t.nodes.find((x) => x.id === nodeId);
  if (!n) return null;
  const s = socketsOf(n, t, trees);
  return (dir === 'in' ? s.inputs : s.outputs).find((x) => x.name === sock)?.type ?? null;
}

const uniqName = (list: Array<{ name: string }>, base: string) => {
  const names = new Set(list.map((x) => x.name));
  if (!names.has(base)) return base;
  for (let i = 1; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
};

/**
 * Links two sockets. Dragging from Group Input's empty socket or to Group Output's empty socket
 * adds an interface socket of the other end's type (Blender's "connect to the empty socket").
 */
export function linkSockets(t: GeoTree, from: string, out: string, to: string, inn: string, trees: Map<string, GeoTree>, multi = false): GeoTree {
  let tree = t;
  if (out === '__new') {
    const type = socketType(t, to, inn, 'in', trees) ?? 'float';
    const name = uniqName(t.inputs, inn);
    const toNode = t.nodes.find((n) => n.id === to);
    const curVal = toNode?.values[inn];
    const iface: GeoIface = { id: gid('si'), name, type, ...(curVal !== undefined && curVal !== null ? { def: curVal } : {}) };
    tree = { ...tree, inputs: [...tree.inputs, iface] };
    out = name;
  }
  if (inn === '__new') {
    const type = socketType(t, from, out, 'out', trees) ?? 'float';
    const name = uniqName(t.outputs, out);
    tree = { ...tree, outputs: [...tree.outputs, { id: gid('so'), name, type }] };
    inn = name;
  }
  const links = multi ? tree.links.filter((l) => !(l.to === to && l.in === inn && l.from === from && l.out === out)) : tree.links.filter((l) => !(l.to === to && l.in === inn));
  return { ...tree, links: [...links, { from, out, to, in: inn }] };
}

/** Collapses the selected nodes into a new node group used in their place (Ctrl+G). */
export function makeGroup(t: GeoTree, ids: string[], trees: Map<string, GeoTree>, name = 'NodeGroup'): { parent: GeoTree; group: GeoTree } | null {
  const sel = new Set(t.nodes.filter((n) => ids.includes(n.id) && n.type !== 'group_input' && n.type !== 'group_output').map((n) => n.id));
  // a repeat zone moves as a whole
  for (const n of t.nodes) if (sel.has(n.id) && (n.type === 'repeat_in' || n.type === 'repeat_out')) sel.add(String(n.values.pair ?? ''));
  if (!sel.size) return null;
  const inside = t.nodes.filter((n) => sel.has(n.id));
  const gi = gid(), go = gid();
  const minX = Math.min(...inside.map((n) => n.x)), maxX = Math.max(...inside.map((n) => n.x));
  const cy = inside.reduce((s, n) => s + n.y, 0) / inside.length;
  const inputs: GeoIface[] = [], outputs: GeoIface[] = [];
  const glinks: GeoLink[] = t.links.filter((l) => sel.has(l.from) && sel.has(l.to));
  const outerIn = new Map<string, string>(); // "from|out" → iface name
  const parentLinks: GeoLink[] = t.links.filter((l) => !sel.has(l.from) && !sel.has(l.to));
  const groupNode = gid();
  for (const l of t.links) {
    if (!sel.has(l.from) && sel.has(l.to)) {
      const key = `${l.from}|${l.out}`;
      let name = outerIn.get(key);
      if (!name) {
        const type = socketType(t, l.to, l.in, 'in', trees) ?? 'float';
        name = uniqName(inputs, l.in);
        inputs.push({ id: gid('si'), name, type });
        outerIn.set(key, name);
        parentLinks.push({ from: l.from, out: l.out, to: groupNode, in: name });
      }
      glinks.push({ from: gi, out: name, to: l.to, in: l.in });
    }
  }
  const outerOut = new Map<string, string>();
  for (const l of t.links) {
    if (sel.has(l.from) && !sel.has(l.to)) {
      const key = `${l.from}|${l.out}`;
      let name = outerOut.get(key);
      if (!name) {
        const type = socketType(t, l.from, l.out, 'out', trees) ?? 'float';
        name = uniqName(outputs, l.out);
        outputs.push({ id: gid('so'), name, type });
        outerOut.set(key, name);
        glinks.push({ from: l.from, out: l.out, to: go, in: name });
      }
      parentLinks.push({ from: groupNode, out: name, to: l.to, in: l.in });
    }
  }
  const group: GeoTree = {
    id: gid('gt'), name: uniqName([...trees.values()], name),
    nodes: [{ id: gi, type: 'group_input', x: minX - 240, y: cy, values: {} }, ...inside, { id: go, type: 'group_output', x: maxX + 240, y: cy, values: {} }],
    links: glinks, inputs, outputs,
  };
  const parent: GeoTree = {
    ...t,
    nodes: [...t.nodes.filter((n) => !sel.has(n.id)), { id: groupNode, type: 'group', x: (minX + maxX) / 2, y: cy, values: { tree: group.id } }],
    links: parentLinks,
  };
  return { parent, group };
}

/** Replaces a group node by a copy of its contents (Ctrl+Alt+G). */
export function ungroup(t: GeoTree, nodeId: string, trees: Map<string, GeoTree>): GeoTree | null {
  const gn = t.nodes.find((n) => n.id === nodeId && n.type === 'group');
  const g = gn ? trees.get(String(gn.values.tree ?? '')) : undefined;
  if (!gn || !g) return null;
  const map = new Map<string, string>();
  const gi = g.nodes.filter((n) => n.type === 'group_input').map((n) => n.id);
  const go = g.nodes.find((n) => n.type === 'group_output')?.id;
  const body = g.nodes.filter((n) => n.type !== 'group_input' && n.type !== 'group_output');
  const cx = body.reduce((s, n) => s + n.x, 0) / Math.max(1, body.length), cy = body.reduce((s, n) => s + n.y, 0) / Math.max(1, body.length);
  for (const n of body) map.set(n.id, gid());
  const nodes = body.map((n) => ({ ...n, id: map.get(n.id)!, x: gn.x + n.x - cx, y: gn.y + n.y - cy, values: n.type === 'repeat_in' || n.type === 'repeat_out' ? { ...n.values, pair: map.get(String(n.values.pair)) ?? '' } : n.values }));
  const links: GeoLink[] = t.links.filter((l) => l.from !== gn.id && l.to !== gn.id);
  for (const l of g.links) {
    if (map.has(l.from) && map.has(l.to)) links.push({ ...l, from: map.get(l.from)!, to: map.get(l.to)! });
    else if (gi.includes(l.from) && map.has(l.to)) for (const o of t.links.filter((x) => x.to === gn.id && x.in === l.out)) links.push({ from: o.from, out: o.out, to: map.get(l.to)!, in: l.in });
    else if (l.to === go && map.has(l.from)) for (const o of t.links.filter((x) => x.from === gn.id && x.out === l.in)) links.push({ from: map.get(l.from)!, out: l.out, to: o.to, in: o.in });
    else if (gi.includes(l.from) && l.to === go) for (const a of t.links.filter((x) => x.to === gn.id && x.in === l.out)) for (const b of t.links.filter((x) => x.from === gn.id && x.out === l.in)) links.push({ from: a.from, out: a.out, to: b.to, in: b.in });
  }
  return { ...t, nodes: [...t.nodes.filter((n) => n.id !== gn.id), ...nodes], links };
}

export function setRepeatItems(t: GeoTree, outId: string, items: GItem[]): GeoTree {
  return { ...t, nodes: t.nodes.map((n) => (n.id === outId ? { ...n, values: { ...n.values, items } } : n)) };
}

/** Makes `viewerId` the active Viewer (only one at a time). */
export function activateViewer(t: GeoTree, viewerId: string | null): GeoTree {
  return { ...t, nodes: t.nodes.map((n) => (n.type === 'viewer' ? { ...n, values: { ...n.values, active: n.id === viewerId } } : n)) };
}

export { treeMap };
