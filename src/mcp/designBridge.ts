// Design bridge (desktop app only): Claude drives Mesh Studio's tabs through design_mcp.py.
//
// The local server queues Claude's commands (design_bridge.py); this window long-polls for them, runs
// each one with the app's own functions (CAD here, the other tabs in ./tabs), and posts the answer back. Every change goes through
// the normal document store, so it shows up live, lands in undo history and autosaves like a user edit.
import type { CadDoc, Feature, FeatureType, Variable } from '../cad/types';
import { app, frame, r3, round, sleep, toB64, type Args } from './util';
import { COMMON } from './tabs/common';
import { MODEL } from './tabs/model';
import { SLICE } from './tabs/slice';
import { STUDIO } from './tabs/studio';
import { RESIN } from './tabs/resin';
import { DRAFT } from './tabs/draft';
import { CAM } from './tabs/cam';
import { RENDER } from './tabs/render';
import { PRINTERS } from './tabs/printers';

interface Command { id: number; op: string; args: Args }

const cad = () => import('../cad/api');
const store = async () => (await import('../cad/cadStore'));

/** Waits for the rebuild of the latest document to finish (the store rebuilds 90 ms after a change). */
async function settled(maxMs = 170_000) {
  const { useCadStore } = await store();
  await sleep(160);
  const t0 = Date.now();
  for (;;) {
    const s = useCadStore.getState();
    if (!s.dirty && !s.building) return;
    if (Date.now() - t0 > maxMs) throw new Error('The rebuild is taking too long.');
    await sleep(80);
  }
}

/** Opens the CAD workspace and leaves any sketch or feature being edited, so the user sees the change. */
async function focusCad() {
  const { useCadStore, ensureBuilt } = await store();
  (await app()).getState().setWorkspace('cad');
  if (useCadStore.getState().mode.kind !== 'none') useCadStore.setState({ mode: { kind: 'none' } });
  ensureBuilt();
}

/** Compact view of one feature: drops bulky fields (sketch geometry, file bytes, script code). */
function featureSummary(f: Feature, regions?: number) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) {
    if (k === 'entities') out.entityCount = (v as unknown[]).length;
    else if (k === 'constraints') out.constraintCount = (v as unknown[]).length;
    else if (k === 'data') out.dataBytes = String(v).length;
    else if (k === 'code') out.codeLines = String(v).split('\n').length;
    else out[k] = v;
  }
  if (regions !== undefined) out.regions = regions;
  return out;
}

/** Document and last build, the way Claude needs them after every change. */
async function report(touched: string[] = []) {
  const { useCadStore } = await store();
  const s = useCadStore.getState();
  const b = s.build;
  const nameOf = (id: string) => s.doc.features.find((f) => f.id === id)?.name ?? id;
  const bodies = (b?.bodies ?? []).map((m) => ({
    volume_mm3: round(m.volume), area_mm2: round(m.area), bbox: [r3(m.bbox[0]), r3(m.bbox[1])],
    size: r3([0, 1, 2].map((i) => m.bbox[1][i]! - m.bbox[0][i]!)), faces: m.faces.length, edges: m.edges.length,
  }));
  let size: number[] | null = null;
  if (b?.bodies.length) {
    const lo = [0, 1, 2].map((i) => Math.min(...b.bodies.map((m) => m.bbox[0][i]!)));
    const hi = [0, 1, 2].map((i) => Math.max(...b.bodies.map((m) => m.bbox[1][i]!)));
    size = r3(hi.map((v, i) => v - lo[i]!));
  }
  const errors = Object.fromEntries(Object.entries(b?.errors ?? {}).map(([id, m]) => [`${nameOf(id)} (${id})`, m]));
  // OpenCascade sometimes returns a broken solid without an error (e.g. a shell after fillets)
  const warnings: string[] = [];
  (b?.bodies ?? []).forEach((m, i) => {
    if (m.volume <= 0 || m.faces.some((f) => f.area < 0)) warnings.push(`Body ${i} is not a valid solid (inside-out faces or no volume). The last feature probably failed silently: undo it and try another order (shell before fillet) or other sizes.`);
  });
  const changed = touched.map((id) => {
    const sk = b?.sketches[id];
    return { id, name: nameOf(id), ok: !b?.errors[id], error: b?.errors[id],
      ...(sk ? { closedRegions: sk.regions, sketchFrame: { origin: r3(sk.origin), xDir: r3(sk.xDir), yDir: r3(sk.yDir), normal: r3(sk.normal) } } : {}) };
  });
  return {
    part: s.doc.name,
    features: s.doc.features.map((f) => ({ id: f.id, name: f.name, type: f.type, ...(f.suppressed ? { suppressed: true } : {}) })),
    variables: s.doc.variables,
    bodies, overallSize_mm: size, buildMs: b?.ms,
    errors, buildError: s.buildError,
    ...(warnings.length ? { warnings } : {}),
    ...(changed.length ? { changed } : {}),
  };
}

const CAD_OPS: Record<string, (a: Args) => Promise<unknown>> = {
  async state() {
    const { useCadStore } = await store();
    const s = useCadStore.getState();
    await settled();
    return { workspace: (await app()).getState().workspace, ...(await report()),
      featureDetails: s.doc.features.map((f) => featureSummary(f, s.build?.sketches[f.id]?.regions)) };
  },

  async get_feature(a) {
    const { useCadStore } = await store();
    const f = useCadStore.getState().doc.features.find((x) => x.id === a.id || x.name === a.id);
    if (!f) throw new Error(`No feature "${String(a.id)}".`);
    return f;
  },

  async get_doc() {
    const { useCadStore } = await store();
    return useCadStore.getState().doc;
  },

  async new_part(a) {
    const { useCadStore, newDoc } = await store();
    await focusCad();
    useCadStore.getState().setDoc('New part (Claude)', newDoc(String(a.name || 'Part 1')));
    useCadStore.setState({ linkedObjectId: null });
    await settled();
    return report();
  },

  async open_doc(a) {
    const { useCadStore } = await store();
    const doc = a.doc as CadDoc;
    if (!doc || !Array.isArray(doc.features) || !Array.isArray(doc.variables)) throw new Error('Not a Mesh Studio CAD part.');
    await focusCad();
    useCadStore.getState().setDoc('Open part (Claude)', { ...doc, units: 'mm' });
    useCadStore.setState({ linkedObjectId: null });
    await settled();
    return report();
  },

  async set_variables(a) {
    const { useCadStore } = await store();
    await focusCad();
    const s = useCadStore.getState();
    const drop = new Set((a.remove as string[] | undefined) ?? []);
    const vars: Variable[] = s.doc.variables.filter((v) => !drop.has(v.name)).map((v) => ({ ...v }));
    for (const v of (a.set as Variable[] | undefined) ?? []) {
      if (!/^[A-Za-z_]\w*$/.test(v.name)) throw new Error(`"${v.name}" is not a valid variable name.`);
      const old = vars.find((x) => x.name === v.name);
      if (old) Object.assign(old, { expr: String(v.expr), ...(v.note !== undefined ? { note: v.note } : {}) });
      else vars.push({ name: v.name, expr: String(v.expr), ...(v.note ? { note: v.note } : {}) });
    }
    s.setDoc('Variables (Claude)', { ...s.doc, variables: vars });
    await settled();
    return report();
  },

  async add_features(a) {
    const { useCadStore, cid, nextName, SW_BASE, FEATURE_LABEL } = await store();
    await focusCad();
    const s = useCadStore.getState();
    let doc = s.doc;
    const added: string[] = [];
    for (const raw of (a.features as Feature[] | undefined) ?? []) {
      if (!raw || typeof raw !== 'object' || !(raw.type in FEATURE_LABEL)) throw new Error(`Unknown feature type "${String((raw as { type?: unknown })?.type)}".`);
      const variant = (raw as { mode?: string }).mode === 'cut' ? `${raw.type}:cut` : (raw as { kind?: string }).kind ? `${raw.type}:${(raw as { kind?: string }).kind}` : raw.type;
      const base = SW_BASE[variant] ?? SW_BASE[raw.type] ?? FEATURE_LABEL[raw.type as FeatureType];
      const f = { ...raw, id: raw.id && !doc.features.some((x) => x.id === raw.id) ? raw.id : cid(raw.type === 'sketch' ? 'sk' : 'f'), name: raw.name || nextName(doc, base) } as Feature;
      doc = { ...doc, features: [...doc.features, f] };
      added.push(f.id);
    }
    if (!added.length) throw new Error('No features given.');
    // a roll-back bar would hide the new features
    s.setDoc('Add features (Claude)', { ...doc, rollback: undefined });
    await settled();
    return report(added);
  },

  async update_feature(a) {
    const { useCadStore } = await store();
    await focusCad();
    const s = useCadStore.getState();
    const f = s.doc.features.find((x) => x.id === a.id || x.name === a.id);
    if (!f) throw new Error(`No feature "${String(a.id)}".`);
    const patch = { ...(a.patch as Partial<Feature>) };
    delete (patch as { id?: string }).id;
    delete (patch as { type?: string }).type;
    s.updateFeature(f.id, patch, `Edit ${f.name} (Claude)`);
    await settled();
    return report([f.id]);
  },

  async delete_feature(a) {
    const { useCadStore } = await store();
    await focusCad();
    const s = useCadStore.getState();
    const f = s.doc.features.find((x) => x.id === a.id || x.name === a.id);
    if (!f) throw new Error(`No feature "${String(a.id)}".`);
    s.setDoc(`Delete ${f.name} (Claude)`, { ...s.doc, features: s.doc.features.filter((x) => x.id !== f.id) });
    await settled();
    return report();
  },

  async undo() {
    const { useCadStore } = await store();
    await focusCad();
    if (!useCadStore.getState().past.length) throw new Error('Nothing to undo.');
    useCadStore.getState().undo();
    await settled();
    return report();
  },

  async redo() {
    const { useCadStore } = await store();
    await focusCad();
    if (!useCadStore.getState().future.length) throw new Error('Nothing to redo.');
    useCadStore.getState().redo();
    await settled();
    return report();
  },

  async geometry(a) {
    const { useCadStore } = await store();
    await settled();
    const bodies = useCadStore.getState().build?.bodies ?? [];
    if (!bodies.length) throw new Error('There is no solid yet.');
    const which = a.body === undefined ? bodies.map((_, i) => i) : [Number(a.body)];
    const off = Math.max(0, Number(a.offset ?? 0)), lim = Math.min(300, Math.max(1, Number(a.limit ?? 100)));
    const rows: unknown[] = [];
    for (const bi of which) {
      const m = bodies[bi];
      if (!m) throw new Error(`No body ${bi}.`);
      if (a.kind === 'edges') for (const e of m.edges) rows.push({ body: bi, id: e.id, type: e.type, mid: r3(e.mid), dir: r3(e.dir), length: round(e.length), faces: e.faces, ...(e.circle ? { circle: { center: r3(e.circle.center), radius: round(e.circle.radius) } } : {}) });
      else for (const f of m.faces) rows.push({ body: bi, id: f.id, type: f.type, name: f.name, center: r3(f.center), normal: r3(f.normal), area: round(f.area),
        ...(f.plane ? { sketchFrame: { origin: r3(f.plane.origin), xDir: r3(f.plane.xDir) } } : {}),
        ...(f.axis ? { axis: { point: r3(f.axis.point), dir: r3(f.axis.dir), radius: round(f.axis.radius) } } : {}) });
    }
    return { total: rows.length, offset: off, items: rows.slice(off, off + lim) };
  },

  async screenshot(a) {
    const { useCadStore } = await store();
    await focusCad();
    await settled();
    const view = String(a.view || 'iso') as Parameters<ReturnType<typeof useCadStore.getState>['aim']>[0];
    useCadStore.getState().aim(view);
    for (let i = 0; i < 8; i++) await frame();
    await sleep(250);
    const host = document.querySelector('[data-testid="cad-canvas"]');
    const canvas = host instanceof HTMLCanvasElement ? host : host?.querySelector('canvas');
    if (!canvas) throw new Error('The CAD view is not on screen.');
    const url = canvas.toDataURL('image/png');
    return { mimeType: 'image/png', data: url.slice(url.indexOf(',') + 1), width: canvas.width, height: canvas.height };
  },

  async export(a) {
    const { useCadStore } = await store();
    await settled();
    if (!useCadStore.getState().build?.bodies.length) throw new Error('There is no solid to export yet.');
    if (a.format === 'step') {
      const r = await (await cad()).stepOfCad(useCadStore.getState().doc);
      return { format: 'step', data: toB64(new TextEncoder().encode(r.step)) };
    }
    const buf = (await import('../cad/io')).stlOfBuild();
    if (!buf) throw new Error('There is no solid to export yet.');
    return { format: 'stl', data: toB64(buf) };
  },

  async send_to_model(a) {
    const { useCadStore } = await store();
    await settled();
    if (!useCadStore.getState().build?.bodies.length) throw new Error('There is no solid to send yet.');
    (await cad()).sendToModel(a.then === 'slice' ? 'slice' : 'model');
    return { sent: useCadStore.getState().doc.name, workspace: (await app()).getState().workspace };
  },

  async openscad(a) {
    const { renderToObject } = await import('../features/generators/generate');
    const { useSceneStore } = await import('../store/useSceneStore');
    const name = String(a.name || 'Claude design');
    const code = String(a.code || '');
    if (!code.trim()) throw new Error('The OpenSCAD code is empty.');
    let obj;
    try {
      obj = await renderToObject(name, code, (a.values as Record<string, string | number | boolean>) ?? {});
    } catch (e) {
      const log = (e as { log?: string }).log;
      throw new Error(`OpenSCAD could not render it: ${log ? log.split('\n').filter((l) => /ERROR|WARNING/i.test(l)).slice(0, 12).join('\n') || log.slice(-1500) : String(e)}`);
    }
    (await app()).getState().setWorkspace('model');
    useSceneStore.getState().addObjects(`Add ${name} (Claude)`, [obj]);
    (await app()).getState().requestCamera('fit', 'selection');
    obj.geometry.computeBoundingBox();
    const bb = obj.geometry.boundingBox!;
    return { object: obj.name, id: obj.id, triangles: obj.faceColors.length, size_mm: r3([bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z]) };
  },
};

/** Every command the window understands: the CAD workspace's, then one table per tab (src/mcp/tabs). */
const OPS = { ...CAD_OPS, ...COMMON, ...MODEL, ...SLICE, ...STUDIO, ...RESIN, ...DRAFT, ...CAM, ...RENDER, ...PRINTERS };

async function run(cmd: Command) {
  const fn = OPS[cmd.op];
  if (!fn) return { ok: false, error: `Unknown design command "${cmd.op}".` };
  try {
    return { ok: true, result: await fn(cmd.args ?? {}) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Bumped when the window learns new commands: the server then prefers this window over older ones. */
const BRIDGE_VERSION = 2;
/** Tells this window apart from other Mesh Studio windows (each has its own document). */
const WINDOW_ID = Math.random().toString(36).slice(2, 12);

let started = false;
/** Starts the long-poll loop (once per window). */
export function startDesignBridge() {
  if (started) return;
  started = true;
  void (async () => {
    let backoff = 1000;
    for (;;) {
      try {
        const vis = document.visibilityState === 'visible' ? 1 : 0;
        const r = await fetch(`/mcp/design/next?w=${WINDOW_ID}&v=${BRIDGE_VERSION}&vis=${vis}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const { command } = (await r.json()) as { command: Command | null };
        backoff = 1000;
        if (!command) continue;
        const answer = await run(command);
        await fetch('/mcp/design/result', { method: 'POST', headers: { 'X-W50': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: command.id, ...answer }) });
      } catch {
        // server restarting or closed: try again a little later
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 15000);
      }
    }
  })();
}
