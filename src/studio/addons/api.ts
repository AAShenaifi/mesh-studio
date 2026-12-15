// Add-ons and scripts: JavaScript that drives the Studio through a small Blender-like API
// (objects, meshes, operators, modifiers, materials, animation, render settings) and can add
// its own commands to the menus, the F3 search and the Adjust panel.
import { makePoly, nFaces, nVerts, type Poly, type V3 } from '../mesh/poly';
import { primitive, type PrimitiveKind, type PrimitiveParams } from '../mesh/primitives';
import * as ops from '../mesh/ops';
import { newModifier, noise3, type ModType } from '../mesh/modifiers';
import { Matrix4 } from 'three';
import { OPERATORS, type Operator } from '../operators';
import {
  addObject, DEFAULT_RENDER, DEFAULT_WORLD, newMaterial, objectById, objectMatrix, say, sid, uniqueName, useStudio, withObject, type AdjustParam,
} from '../store';
import { insertKeyframes, setFrame } from '../anim';
import type { RenderSettings, StudioMaterial, StudioMode, StudioObject, WorldSettings } from '../types';

export interface AddonParam {
  key: string;
  label: string;
  type: 'number' | 'int' | 'bool' | 'enum';
  default: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<[string, string]>;
}

export interface AddonOperator {
  id: string;
  label: string;
  /** Menu name (default "Add-ons"); "Add" puts it in the Add menu. */
  menu?: string;
  key?: string;
  modes?: StudioMode[];
  params?: AddonParam[];
  description?: string;
  run: (values: Record<string, number | boolean | string>, api: StudioAPI) => void;
}

export interface AddonInfo {
  id: string;
  name: string;
  description: string;
  version: string;
  author: string;
  category: string;
  builtin: boolean;
  enabled: boolean;
  source: string;
  error?: string;
}

/** What scripts can call. */
export type StudioAPI = ReturnType<typeof makeApi>;

function makeApi(owner: string) {
  const S = () => useStudio.getState();
  const api = {
    version: '1.0',
    /** Builds meshes. Faces are lists of vertex indices, counter-clockwise seen from outside. */
    mesh: {
      make: (verts: number[][] | number[], faces: number[][]): Poly => makePoly(Array.isArray(verts[0]) ? (verts as number[][]).flat() : (verts as number[]), faces),
      primitive: (kind: PrimitiveKind, params: PrimitiveParams = {}) => primitive(kind, params),
      join: (meshes: Poly[]) => ops.joinMeshes(meshes),
      transform: (m: Poly, fn: (x: number, y: number, z: number, i: number) => [number, number, number]): Poly => {
        const v = m.v.slice();
        for (let i = 0; i < v.length / 3; i++) {
          const p = fn(v[i * 3]!, v[i * 3 + 1]!, v[i * 3 + 2]!, i);
          v[i * 3] = p[0]; v[i * 3 + 1] = p[1]; v[i * 3 + 2] = p[2];
        }
        return { ...m, v };
      },
      stats: (m: Poly) => ({ verts: nVerts(m), faces: nFaces(m) }),
      ops,
    },
    objects: {
      list: () => S().doc.objects.map((o) => ({ id: o.id, name: o.name, kind: o.kind ?? 'mesh' })),
      get: (id: string): StudioObject | null => objectById(id),
      selected: () => S().selected.slice(),
      active: () => S().active,
      add: (name: string, mesh: Poly, opts: { position?: V3; rotation?: V3; scale?: V3; smooth?: boolean; material?: string } = {}) => {
        const o = addObject(name, mesh, opts.position, { rotation: opts.rotation ?? [0, 0, 0], scale: opts.scale ?? [1, 1, 1], smooth: !!opts.smooth, ...(opts.material ? { materials: [opts.material] } : {}) });
        return o.id;
      },
      update: (id: string, patch: Partial<Pick<StudioObject, 'name' | 'position' | 'rotation' | 'scale' | 'visible' | 'smooth' | 'mesh'>>) => {
        const s = S();
        s.commit(`Script: edit ${objectById(id)?.name ?? id}`, { doc: withObject(s.doc, id, patch) });
      },
      remove: (id: string) => {
        const s = S();
        s.commit('Script: delete', { doc: { ...s.doc, objects: s.doc.objects.filter((o) => o.id !== id) }, selected: s.selected.filter((x) => x !== id), active: s.active === id ? null : s.active });
      },
      select: (ids: string[], active?: string) => useStudio.setState({ selected: ids, active: active ?? ids[ids.length - 1] ?? null }),
      duplicate: (id: string, patch: Partial<StudioObject> = {}) => {
        const s = S();
        const o = objectById(id, s);
        if (!o) return null;
        const c: StudioObject = { ...o, ...patch, id: sid(), name: uniqueName(s.doc, patch.name ?? o.name) };
        s.commit('Script: duplicate', { doc: { ...s.doc, objects: [...s.doc.objects, c] } });
        return c.id;
      },
    },
    modifiers: {
      add: (objId: string, type: ModType, params: Record<string, number | boolean | string> = {}) => {
        const s = S();
        const o = objectById(objId, s);
        if (!o) return null;
        const m = newModifier(type, sid('m'));
        Object.assign(m.params, params);
        s.commit(`Script: add ${m.name}`, { doc: withObject(s.doc, objId, { modifiers: [...o.modifiers, m] }) });
        return m.id;
      },
    },
    materials: {
      add: (props: Partial<StudioMaterial> & { name?: string; color?: string }) => {
        const s = S();
        const m = { ...newMaterial(props.name ?? 'Material', props.color ?? '#b9b4c8'), ...props, id: sid('mat') };
        s.commit('Script: add material', { doc: { ...s.doc, materials: [...s.doc.materials, m] } });
        return m.id;
      },
      assign: (objId: string, matId: string, slot = 0) => {
        const o = objectById(objId);
        if (!o) return;
        const mats = [...o.materials];
        mats[slot] = matId;
        const s = S();
        s.commit('Script: assign material', { doc: withObject(s.doc, objId, { materials: mats }) });
      },
    },
    anim: {
      key: (objId: string, channel: string, frame: number, value: number, interp: 'bezier' | 'linear' | 'constant' = 'bezier') => {
        const s = S();
        const o = objectById(objId, s);
        if (!o) return;
        const keys = (o.anim?.[channel] ?? []).filter((k) => k.frame !== frame);
        keys.push({ frame, value, interp });
        keys.sort((a, b) => a.frame - b.frame);
        s.commit('Script: keyframe', { doc: withObject(s.doc, objId, { anim: { ...(o.anim ?? {}), [channel]: keys } }) });
      },
      keySelected: () => insertKeyframes(),
      frame: (f?: number) => { if (f !== undefined) setFrame(f); return S().doc.timeline?.frame ?? 1; },
      range: (start: number, end: number, fps?: number) => {
        const s = S();
        s.commit('Script: frame range', { doc: { ...s.doc, timeline: { start, end, fps: fps ?? s.doc.timeline?.fps ?? 24, frame: s.doc.timeline?.frame ?? start } } });
      },
    },
    scene: {
      cursor: (): V3 => [...S().doc.cursor],
      setCursor: (p: V3) => useStudio.setState({ doc: { ...S().doc, cursor: p } }),
      render: (patch: Partial<RenderSettings>) => { const s = S(); s.commit('Script: render settings', { doc: { ...s.doc, render: { ...DEFAULT_RENDER, ...s.doc.render, ...patch } } }); },
      world: (patch: Partial<WorldSettings>) => { const s = S(); s.commit('Script: world', { doc: { ...s.doc, world: { ...DEFAULT_WORLD, ...s.doc.world, ...patch } } }); },
    },
    ops: {
      list: () => OPERATORS.map((o) => ({ id: o.id, label: o.label, menu: o.menu, key: o.key })),
      run: (id: string) => {
        const op = OPERATORS.find((o) => o.id === id);
        if (!op) throw new Error(`No command "${id}"`);
        op.run();
      },
    },
    ui: {
      message: (text: string) => say(text),
    },
    util: {
      /** World matrix of an object (column-major, 16 numbers). */
      matrixOf: (id: string): number[] => { const o = objectById(id); return o ? objectMatrix(o).toArray() : new Matrix4().toArray(); },
      /** Applies a column-major matrix to a point. */
      apply: (m: number[], p: V3): V3 => { const e = m; return [e[0]! * p[0] + e[4]! * p[1] + e[8]! * p[2] + e[12]!, e[1]! * p[0] + e[5]! * p[1] + e[9]! * p[2] + e[13]!, e[2]! * p[0] + e[6]! * p[1] + e[10]! * p[2] + e[14]!]; },
      /** Seeded random numbers in [0, 1). */
      random: (seed = 1) => { let x = Math.floor(seed * 9973) % 2147483647 || 1; return () => ((x = (x * 16807) % 2147483647) - 1) / 2147483646; },
      noise3: (seed = 1) => noise3(seed),
    },
    /** Registers a command (shown in the menu, F3 search and with an Adjust panel for its parameters). */
    addOperator: (def: AddonOperator) => registerOperator(owner, def, api),
  };
  return api;
}

// ---------------------------------------------------------------- registration

const owned = new Map<string, string[]>(); // add-on id → operator ids

function registerOperator(owner: string, def: AddonOperator, api: StudioAPI) {
  const id = `addon.${owner}.${def.id}`;
  const existing = OPERATORS.findIndex((o) => o.id === id);
  if (existing >= 0) OPERATORS.splice(existing, 1);
  const params: AdjustParam[] = (def.params ?? []).map((p) => ({
    key: p.key, label: p.label, kind: p.type === 'bool' ? 'bool' : p.type === 'enum' ? 'select' : 'number', min: p.min, max: p.max, step: p.type === 'int' ? 1 : p.step ?? 0.1, options: p.options,
  }));
  const defaults: Record<string, number | boolean | string> = {};
  for (const p of def.params ?? []) defaults[p.key] = p.default;
  const op: Operator = {
    id, label: def.label, menu: def.menu ?? 'Add-ons', key: def.key, modes: def.modes ?? ['object'],
    run: () => runWithAdjust(def, params, defaults, api),
  };
  OPERATORS.push(op);
  owned.set(owner, [...(owned.get(owner) ?? []), id]);
  useStudio.setState((s) => ({ addonsVersion: s.addonsVersion + 1 }));
}

/** Runs once with the defaults, then offers the parameters in the Adjust panel (each change re-runs from the same start). */
function runWithAdjust(def: AddonOperator, params: AdjustParam[], defaults: Record<string, number | boolean | string>, api: StudioAPI) {
  const before = useStudio.getState().past.length;
  const exec = (v: Record<string, number | boolean | string>) => {
    try {
      def.run(v, api);
    } catch (e) {
      useStudio.setState({ error: `${def.label}: ${e instanceof Error ? e.message : String(e)}` });
    }
  };
  exec(defaults);
  if (!params.length) return;
  useStudio.setState({
    lastOp: {
      label: def.label,
      params,
      values: defaults,
      run: (v) => {
        const s = useStudio.getState();
        const prev = s.past[before];
        if (prev) useStudio.setState({ doc: prev.doc, sel: prev.sel, mode: prev.mode, selected: prev.selected, active: prev.active, past: s.past.slice(0, before) });
        exec(v);
        const lo = useStudio.getState().lastOp;
        useStudio.setState({ lastOp: lo ? { ...lo, values: v } : null });
      },
    },
  });
}

function unregister(owner: string) {
  for (const id of owned.get(owner) ?? []) {
    const i = OPERATORS.findIndex((o) => o.id === id);
    if (i >= 0) OPERATORS.splice(i, 1);
  }
  owned.delete(owner);
  useStudio.setState((s) => ({ addonsVersion: s.addonsVersion + 1 }));
}

// ---------------------------------------------------------------- add-on files

/** Reads the `// @name …` header lines. */
export function parseHeader(source: string): Pick<AddonInfo, 'name' | 'description' | 'version' | 'author' | 'category'> {
  const get = (k: string) => new RegExp(`^\\s*//\\s*@${k}\\s+(.+)$`, 'm').exec(source)?.[1]?.trim() ?? '';
  return { name: get('name') || 'Untitled add-on', description: get('description'), version: get('version') || '1.0', author: get('author'), category: get('category') || 'Object' };
}

/** Runs a script with the API in scope as `api` (and `studio`). Returns what it returns. */
export function runScript(source: string, owner = 'script'): unknown {
  const api = makeApi(owner);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function('api', 'studio', `"use strict";\n${source}`);
  return fn(api, api);
}

const STORE_KEY = 'mesh-studio:studio-addons';

interface Saved { user: Array<{ id: string; source: string }>; enabled: Record<string, boolean> }
function load(): Saved {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Saved | null;
    if (d && Array.isArray(d.user)) return d;
  } catch { /* ignore */ }
  return { user: [], enabled: {} };
}
function save(d: Saved) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(d)); } catch { /* storage blocked */ }
}

export const addons: { list: AddonInfo[] } = { list: [] };

function enable(a: AddonInfo) {
  unregister(a.id);
  a.error = undefined;
  try {
    runScript(a.source, a.id);
  } catch (e) {
    a.error = e instanceof Error ? e.message : String(e);
    unregister(a.id);
  }
}

/** Loads built-in and saved add-ons (once). */
export async function initAddons() {
  if (addons.list.length) return;
  const { BUILTIN_ADDONS } = await import('./builtin');
  const saved = load();
  const all: AddonInfo[] = [
    ...BUILTIN_ADDONS.map((b) => ({ ...parseHeader(b.source), id: b.id, source: b.source, builtin: true, enabled: saved.enabled[b.id] ?? true })),
    ...saved.user.map((u) => ({ ...parseHeader(u.source), id: u.id, source: u.source, builtin: false, enabled: saved.enabled[u.id] ?? true })),
  ];
  addons.list = all;
  for (const a of all) if (a.enabled) enable(a);
  useStudio.setState((s) => ({ addonsVersion: s.addonsVersion + 1 }));
}

function persist() {
  save({
    user: addons.list.filter((a) => !a.builtin).map((a) => ({ id: a.id, source: a.source })),
    enabled: Object.fromEntries(addons.list.map((a) => [a.id, a.enabled])),
  });
}

export function setAddonEnabled(id: string, on: boolean) {
  const a = addons.list.find((x) => x.id === id);
  if (!a) return;
  a.enabled = on;
  if (on) enable(a);
  else unregister(id);
  persist();
  useStudio.setState((s) => ({ addonsVersion: s.addonsVersion + 1 }));
}

/** Installs (or replaces) a user add-on from source text. */
export function installAddon(source: string): AddonInfo {
  const head = parseHeader(source);
  const id = `user-${head.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || sid('a')}`;
  const old = addons.list.find((a) => a.id === id);
  if (old) unregister(id);
  const a: AddonInfo = { ...head, id, source, builtin: false, enabled: true };
  addons.list = [...addons.list.filter((x) => x.id !== id), a];
  enable(a);
  persist();
  useStudio.setState((s) => ({ addonsVersion: s.addonsVersion + 1 }));
  return a;
}

export function removeAddon(id: string) {
  unregister(id);
  addons.list = addons.list.filter((a) => a.id !== id || a.builtin);
  persist();
  useStudio.setState((s) => ({ addonsVersion: s.addonsVersion + 1 }));
}
