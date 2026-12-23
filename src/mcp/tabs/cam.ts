// CAM tab: what to machine, stock and machine setup, tools, operations, toolpaths and their output.
import { r3, round, showTab, textB64, type Args, type Ops } from '../util';

const C = () => import('../../cam/api');

async function state() {
  const c = await C();
  const s = c.useCam.getState();
  const { OP_LABEL } = await import('../../cam/types');
  let times: unknown = null, checks: unknown = null;
  try { const t = c.times(); times = { total_s: Math.round(t.total), per_op_s: Object.fromEntries(Object.entries(t.per).map(([k, v]) => [k, Math.round(v)])) }; } catch { /* no toolpaths */ }
  try { checks = c.jobCheck(); } catch { /* no toolpaths */ }
  return {
    source: s.source, part: s.part ? { name: s.part.name, min: r3(s.part.info.min), max: r3(s.part.info.max) } : null,
    stock: s.stock ? { kind: s.stock.kind, min: r3(s.stock.min), max: r3(s.stock.max) } : null,
    setup: s.doc.setup, machines: s.doc.machines.map((m) => ({ id: m.id, name: m.name, post: m.post })),
    tools: s.doc.tools.map((t) => ({ id: t.id, number: t.number, name: t.name, type: t.type, diameter: t.diameter, rpm: t.rpm, feed: t.feed, plunge: t.plunge, stepdown: t.stepdown, stepover: t.stepover })),
    ops: s.doc.ops.map((o) => {
      const r = s.results[o.id];
      return { id: o.id, name: o.name, type: o.type, toolId: o.toolId, enabled: o.enabled, stepdown: o.stepdown, stepover: o.stepover, topZ: o.topZ, bottomZ: o.bottomZ, side: o.side, depth: o.depth, source: o.source,
        result: r ? { error: r.error, warnings: r.warnings, feed_mm: Math.round(r.feedLen), rapid_mm: Math.round(r.rapidLen), has2dPaths: !!r.loops?.length } : null };
    }),
    opTypes: OP_LABEL, computing: s.computing || s.loading, error: s.error, times, checks,
  };
}

async function opId(a: Args, key = 'op') {
  const c = await C();
  const ops = c.useCam.getState().doc.ops;
  const o = ops.find((x) => x.id === a[key] || x.name === a[key]);
  if (!o) throw new Error(`No operation "${String(a[key])}". Operations: ${ops.map((x) => `${x.name} (${x.id})`).join(', ') || 'none'}.`);
  return o.id;
}

async function toolId(a: Args, key = 'tool') {
  const c = await C();
  const tools = c.useCam.getState().doc.tools;
  const t = tools.find((x) => x.id === a[key] || x.name === a[key] || x.number === Number(a[key]));
  if (!t) throw new Error(`No tool "${String(a[key])}". Tools: ${tools.map((x) => `T${x.number} ${x.name} (${x.id})`).join(', ')}.`);
  return t.id;
}

export const CAM: Ops = {
  async cam_state() { return state(); },

  async cam_set_source(a) {
    const c = await C();
    await showTab('cam');
    const from = String(a.from || 'cad');
    if (from === 'cad') await c.setSource({ kind: 'cad' } as never);
    else if (from === 'model') {
      const { useSceneStore } = await import('../../store/useSceneStore');
      const objs = useSceneStore.getState().objects;
      const o = objs.find((x) => x.id === a.object || x.name === a.object) ?? (a.object === undefined && objs.length === 1 ? objs[0] : undefined);
      if (!o) throw new Error(`Name the Model object (object). Objects: ${objs.map((x) => `${x.name} (${x.id})`).join(', ') || 'none'}.`);
      await c.setSource({ kind: 'model', id: o.id, name: o.name } as never);
    } else throw new Error('from must be cad or model.');
    const s = c.useCam.getState();
    if (!s.part) throw new Error(s.error || 'Could not load the part into CAM.');
    return state();
  },

  async cam_setup(a) {
    const c = await C();
    await showTab('cam');
    const s = c.useCam.getState();
    const setup: Record<string, unknown> = {};
    if (a.machine) {
      if (!s.doc.machines.some((m) => m.id === a.machine)) throw new Error(`No machine "${String(a.machine)}". Machines: ${s.doc.machines.map((m) => m.id).join(', ')}.`);
      setup.machine = a.machine;
    }
    for (const k of ['origin', 'clearance', 'retract', 'coolant'] as const) if (a[k] !== undefined) setup[k] = a[k];
    if (Object.keys(setup).length) c.patchSetup(setup as never);
    if (a.stock) c.patchStock(a.stock as never);
    return state();
  },

  async cam_tool(a) {
    const c = await C();
    const action = String(a.action || 'add');
    if (action === 'add') {
      const id = c.addTool(String(a.type || 'flat') as never, Number(a.diameter ?? 6));
      if (a.patch) c.patchTool(id, a.patch as never);
      return { added: id, ...(await state()) };
    }
    const id = await toolId(a);
    if (action === 'update') c.patchTool(id, (a.patch ?? {}) as never);
    else if (action === 'remove') (await import('../../cam/store')).removeTool(id);
    else throw new Error('action must be add, update or remove.');
    return state();
  },

  async cam_op(a) {
    const c = await C();
    await showTab('cam');
    const action = String(a.action || 'add');
    const patch = { ...((a.patch as Record<string, unknown>) ?? {}) };
    if (a.tool !== undefined) patch.toolId = await toolId(a);
    if (action === 'add') {
      const { OP_LABEL } = await import('../../cam/types');
      if (!(String(a.type) in OP_LABEL)) throw new Error(`Unknown operation type "${String(a.type)}". Types: ${Object.keys(OP_LABEL).join(', ')}.`);
      const id = c.addOp(String(a.type) as never, patch as never);
      return { added: id, ...(await state()) };
    }
    const id = await opId(a);
    if (action === 'update') c.patchOp(id, patch as never);
    else if (action === 'remove') c.removeOp(id);
    else if (action === 'move') c.moveOp(id, Number(a.direction) < 0 ? -1 : 1);
    else throw new Error('action must be add, update, remove or move.');
    return state();
  },

  async cam_generate() {
    const c = await C();
    if (!c.useCam.getState().part) throw new Error('Choose what to machine first (cam_set_source).');
    await c.regenerate();
    await c.settled(280_000);
    return state();
  },

  async cam_simulate() {
    const c = await C();
    await c.settled(280_000);
    const r = c.simulateAll() as unknown as Record<string, unknown> | null;
    if (!r) throw new Error('Nothing to simulate: generate toolpaths first.');
    const g = r.gouges as { cells?: number; worst?: number } | undefined;
    return { removed_mm3: typeof r.removed === 'number' ? round(r.removed) : r.removed, gouges: g ? { cells: g.cells, worst_mm: g.worst !== undefined ? round(g.worst) : undefined } : null, counts: r.counts };
  },

  async cam_export(a) {
    const c = await C();
    await c.settled(280_000);
    const fmt = String(a.format || 'gcode');
    if (fmt === 'gcode') {
      const ids = a.ops ? await Promise.all((a.ops as unknown[]).map((o) => opId({ op: o }))) : undefined;
      const text = c.gcodeFor(ids, a.machine ? String(a.machine) : undefined);
      return { format: 'gcode', data: textB64(text), bytes: text.length };
    }
    if (fmt === 'svg' || fmt === 'dxf') {
      const id = await opId(a);
      const text = fmt === 'svg' ? c.svgFor(id) : c.dxfFor(id);
      return { format: fmt, data: textB64(text), bytes: text.length };
    }
    throw new Error('format must be gcode, svg or dxf.');
  },

  async cam_reset() {
    const c = await C();
    c.resetDoc();
    return state();
  },
};
