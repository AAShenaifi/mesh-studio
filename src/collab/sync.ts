// State-diff sync of the three documents (Model scene, CAD part studio, Studio scene).
// Each document is split into keyed entities (objects, features, materials, order, palette…);
// a change is shipped as [key, value] and merged last-writer-wins with Lamport stamps.
import { useSceneStore } from '../store/useSceneStore';
import { makeGeometry, writeColors } from '../scene/geometry';
import type { SceneObject } from '../scene/types';
import type { CadDoc, Feature } from '../cad/types';
import type { StudioDoc, StudioObject, StudioMaterial } from '../studio/types';
import { stableEncode, stripBlobs } from './codec';
import { cadStore, loadedCad, loadedStudio, studioStore } from './docs';

export type Entry = [key: string, value: unknown];
export type DomainName = 'scene' | 'cad' | 'studio';

export interface Domain {
  name: DomainName;
  /** Loads the store module (CAD / Studio are lazy). */
  load(): Promise<void>;
  /** Every entity as it is now (the welcome snapshot). */
  snapshot(): Entry[];
  /** Local changes since the last mark / remote apply (does not move the baseline: call mark() or revert()). */
  diff(): Entry[];
  /** Puts remote entries into the store; `reset` drops everything not in them first. */
  apply(entries: Entry[], reset: boolean): void;
  /** Puts the last shared state back (view-only peers). */
  revert(): void;
  /** Starts tracking from the current state. */
  mark(): void;
  subscribe(fn: () => void): () => void;
}

const same = (a: unknown, b: unknown) => a === b || stableEncode(a) === stableEncode(b);

// ---------------------------------------------------------------- Model scene

type SceneMeta = Omit<SceneObject, 'geometry' | 'faceColors'>;
const metaOf = (o: SceneObject): SceneMeta => {
  const { geometry: _g, faceColors: _f, ...rest } = o;
  return stripBlobs(rest) as SceneMeta;
};
function colorHash(c: Uint16Array) {
  let h = 2166136261 >>> 0;
  const step = Math.max(1, Math.floor(c.length / 50000));
  for (let i = 0; i < c.length; i += step) h = Math.imul(h ^ c[i]!, 16777619) >>> 0;
  return (h ^ c.length) >>> 0;
}

function sceneDomain(): Domain {
  let objects = new Map<string, SceneObject>();
  let order: string[] = [];
  let palette: string[] = [];
  let paintVersion = 0;
  const hashes = new Map<string, number>();
  const pendingMeta = new Map<string, SceneMeta>();
  const pendingGeom = new Map<string, { positions: Float32Array; faceColors: Uint16Array }>();
  const geomOf = (o: SceneObject) => ({ positions: (o.geometry.getAttribute('position').array as Float32Array).slice(), faceColors: o.faceColors.slice() });
  const mark = () => {
    const s = useSceneStore.getState();
    objects = new Map(s.objects.map((o) => [o.id, o]));
    order = s.objects.map((o) => o.id);
    palette = s.palette;
    paintVersion = s.paintVersion;
    hashes.clear();
    for (const o of s.objects) hashes.set(o.id, colorHash(o.faceColors));
  };
  return {
    name: 'scene',
    load: async () => undefined,
    snapshot: () => {
      const s = useSceneStore.getState();
      const out: Entry[] = [['sc:pal', [...s.palette]], ['sc:order', s.objects.map((o) => o.id)]];
      for (const o of s.objects) out.push([`sc:o:${o.id}`, metaOf(o)], [`sc:g:${o.id}`, geomOf(o)]);
      return out;
    },
    diff: () => {
      const s = useSceneStore.getState();
      const out: Entry[] = [];
      if (s.palette !== palette && !same(s.palette, palette)) out.push(['sc:pal', [...s.palette]]);
      const painted = s.paintVersion !== paintVersion;
      const now = new Set<string>();
      for (const o of s.objects) {
        now.add(o.id);
        const p = objects.get(o.id);
        if (p === o && !painted) continue;
        const h = painted || !p || p.faceColors !== o.faceColors ? colorHash(o.faceColors) : hashes.get(o.id);
        if (!p || p.geometry !== o.geometry || h !== hashes.get(o.id)) out.push([`sc:g:${o.id}`, geomOf(o)]);
        if (!p || (p !== o && !same(metaOf(p), metaOf(o)))) out.push([`sc:o:${o.id}`, metaOf(o)]);
      }
      for (const id of objects.keys()) if (!now.has(id)) out.push([`sc:o:${id}`, null]);
      const ids = s.objects.map((o) => o.id);
      if (!same(ids, order)) out.push(['sc:order', ids]);
      return out;
    },
    apply: (entries, reset) => {
      const s = useSceneStore.getState();
      let pal = s.palette;
      let ord = s.objects.map((o) => o.id);
      const byId = reset ? new Map<string, SceneObject>() : new Map(s.objects.map((o) => [o.id, o]));
      if (reset) {
        pendingMeta.clear();
        pendingGeom.clear();
      }
      for (const [k, v] of entries) {
        if (k === 'sc:pal') pal = v as string[];
        else if (k === 'sc:order') ord = v as string[];
        else if (k.startsWith('sc:o:')) {
          const id = k.slice(5);
          if (v === null) {
            byId.delete(id);
            pendingMeta.delete(id);
          } else pendingMeta.set(id, v as SceneMeta);
        } else if (k.startsWith('sc:g:')) pendingGeom.set(k.slice(5), v as { positions: Float32Array; faceColors: Uint16Array });
      }
      const rebuilt = new Set<string>();
      for (const id of new Set([...pendingMeta.keys(), ...pendingGeom.keys()])) {
        const base = byId.get(id);
        const meta = pendingMeta.get(id);
        const g = pendingGeom.get(id);
        if (!base && (!meta || !g)) continue;
        const { geometry, faceColors } = g ? { geometry: makeGeometry(g.positions, g.faceColors, pal), faceColors: g.faceColors } : base!;
        byId.set(id, { ...(meta ?? metaOf(base!)), geometry, faceColors } as SceneObject);
        if (g) rebuilt.add(id);
        pendingMeta.delete(id);
        pendingGeom.delete(id);
      }
      const list: SceneObject[] = [];
      for (const id of ord) {
        const o = byId.get(id);
        if (o) list.push(o);
        byId.delete(id);
      }
      list.push(...byId.values());
      if (pal !== s.palette) for (const o of list) if (!rebuilt.has(o.id)) writeColors(o.geometry, o.faceColors, pal);
      const ids = new Set(list.map((o) => o.id));
      useSceneStore.setState({ objects: list, palette: pal, selectedIds: s.selectedIds.filter((id) => ids.has(id)), paintVersion: s.paintVersion + 1 });
      mark();
    },
    revert: () => {
      const st = useSceneStore.getState();
      const list = order.map((id) => objects.get(id)!).filter(Boolean);
      const ids = new Set(list.map((o) => o.id));
      if (palette !== st.palette) for (const o of list) writeColors(o.geometry, o.faceColors, palette);
      useSceneStore.setState({ objects: list, palette, selectedIds: st.selectedIds.filter((id) => ids.has(id)) });
      mark();
    },
    mark,
    subscribe: (fn) => useSceneStore.subscribe((s, p) => {
      if (s.objects !== p.objects || s.palette !== p.palette || s.paintVersion !== p.paintVersion) fn();
    }),
  };
}

// ---------------------------------------------------------------- CAD part studio

type CadMeta = Omit<CadDoc, 'features' | 'variables'>;
const cadMeta = (d: CadDoc): CadMeta => {
  const { features: _f, variables: _v, ...rest } = d;
  return rest;
};

function cadDomain(): Domain {
  let last: CadDoc | null = null;
  const pending = new Map<string, Feature>();
  const doc = () => loadedCad()!.useCadStore.getState().doc;
  const all = (d: CadDoc): Entry[] => [['cad:meta', cadMeta(d)], ['cad:vars', d.variables], ['cad:order', d.features.map((f) => f.id)], ...d.features.map((f): Entry => [`cad:f:${f.id}`, f])];
  return {
    name: 'cad',
    load: async () => void (await cadStore()),
    snapshot: () => (loadedCad() ? all(doc()) : []),
    mark: () => void (last = loadedCad() ? doc() : null),
    diff: () => {
      if (!loadedCad()) return [];
      const d = doc();
      const p = last;
      if (!p || p === d) return p ? [] : all(d);
      if (p.id !== d.id) return [...all(d), ...p.features.filter((f) => !d.features.some((x) => x.id === f.id)).map((f): Entry => [`cad:f:${f.id}`, null])];
      const out: Entry[] = [];
      const before = new Map(p.features.map((f) => [f.id, f]));
      for (const f of d.features) {
        const b = before.get(f.id);
        if (!b || (b !== f && !same(b, f))) out.push([`cad:f:${f.id}`, f]);
        before.delete(f.id);
      }
      for (const id of before.keys()) out.push([`cad:f:${id}`, null]);
      const ids = d.features.map((f) => f.id);
      if (!same(ids, p.features.map((f) => f.id))) out.push(['cad:order', ids]);
      if (d.variables !== p.variables && !same(d.variables, p.variables)) out.push(['cad:vars', d.variables]);
      if (!same(cadMeta(d), cadMeta(p))) out.push(['cad:meta', cadMeta(d)]);
      return out;
    },
    apply: (entries, reset) => {
      const m = loadedCad();
      if (!m) return;
      const cur = m.useCadStore.getState().doc;
      let meta: CadMeta = cadMeta(cur);
      let vars = cur.variables;
      let order = cur.features.map((f) => f.id);
      const byId = reset ? new Map<string, Feature>() : new Map(cur.features.map((f) => [f.id, f]));
      if (reset) pending.clear();
      for (const [k, v] of entries) {
        if (k === 'cad:meta') meta = v as CadMeta;
        else if (k === 'cad:vars') vars = v as CadDoc['variables'];
        else if (k === 'cad:order') order = v as string[];
        else if (k.startsWith('cad:f:')) {
          const id = k.slice(6);
          if (v === null) byId.delete(id);
          else byId.set(id, v as Feature);
        }
      }
      for (const [id, f] of pending) if (!byId.has(id)) byId.set(id, f);
      pending.clear();
      const features: Feature[] = [];
      for (const id of order) {
        const f = byId.get(id);
        if (f) features.push(f);
        byId.delete(id);
      }
      // features whose order entry has not arrived yet go last
      features.push(...byId.values());
      const next: CadDoc = { ...meta, variables: vars, features } as CadDoc;
      const mode = m.useCadStore.getState().mode;
      const editing = mode.kind === 'sketch' ? mode.id : mode.kind === 'feature' ? mode.feature.id : null;
      m.useCadStore.setState({ doc: next, ...(editing && !features.some((f) => f.id === editing) ? { mode: { kind: 'none' as const } } : {}), ...(cur.id !== next.id ? { past: [], future: [] } : {}) });
      last = m.useCadStore.getState().doc;
    },
    revert: () => {
      const m = loadedCad();
      if (m && last) m.useCadStore.setState({ doc: last });
    },
    subscribe: (fn) => {
      let unsub: (() => void) | null = null;
      let dead = false;
      void cadStore().then((m) => {
        if (dead) return;
        unsub = m.useCadStore.subscribe((s, p) => s.doc !== p.doc && fn());
      });
      return () => {
        dead = true;
        unsub?.();
      };
    },
  };
}

// ---------------------------------------------------------------- Studio

type StObj = Omit<StudioObject, 'mesh'>;
const stObj = (o: StudioObject): StObj => {
  const { mesh: _m, ...rest } = o;
  return rest;
};
type StMeta = Omit<StudioDoc, 'objects' | 'materials'>;
const stMeta = (d: StudioDoc): StMeta => {
  const { objects: _o, materials: _m, ...rest } = d;
  return rest;
};

function studioDomain(): Domain {
  let last: StudioDoc | null = null;
  const pendingObj = new Map<string, StObj>();
  const pendingMesh = new Map<string, StudioObject['mesh']>();
  const doc = () => loadedStudio()!.useStudio.getState().doc;
  const all = (d: StudioDoc): Entry[] => [
    ['st:meta', stMeta(d)],
    ['st:order', d.objects.map((o) => o.id)],
    ...d.materials.map((m): Entry => [`st:mat:${m.id}`, m]),
    ...d.objects.flatMap((o): Entry[] => [[`st:o:${o.id}`, stObj(o)], [`st:mesh:${o.id}`, o.mesh]]),
  ];
  return {
    name: 'studio',
    load: async () => void (await studioStore()),
    snapshot: () => (loadedStudio() ? all(doc()) : []),
    mark: () => void (last = loadedStudio() ? doc() : null),
    diff: () => {
      if (!loadedStudio()) return [];
      const d = doc();
      const p = last;
      if (!p) return all(d);
      if (p === d) return [];
      const out: Entry[] = [];
      const before = new Map(p.objects.map((o) => [o.id, o]));
      for (const o of d.objects) {
        const b = before.get(o.id);
        before.delete(o.id);
        if (b === o) continue;
        if (!b || b.mesh !== o.mesh) out.push([`st:mesh:${o.id}`, o.mesh]);
        if (!b || !same(stObj(b), stObj(o))) out.push([`st:o:${o.id}`, stObj(o)]);
      }
      for (const id of before.keys()) out.push([`st:o:${id}`, null]);
      const mats = new Map(p.materials.map((m) => [m.id, m]));
      for (const m of d.materials) {
        const b = mats.get(m.id);
        mats.delete(m.id);
        if (!b || (b !== m && !same(b, m))) out.push([`st:mat:${m.id}`, m]);
      }
      for (const id of mats.keys()) out.push([`st:mat:${id}`, null]);
      const ids = d.objects.map((o) => o.id);
      if (!same(ids, p.objects.map((o) => o.id))) out.push(['st:order', ids]);
      const mp = stMeta(p), md = stMeta(d);
      if (Object.keys({ ...mp, ...md }).some((k) => (mp as Record<string, unknown>)[k] !== (md as Record<string, unknown>)[k]) && !same(mp, md)) out.push(['st:meta', md]);
      return out;
    },
    apply: (entries, reset) => {
      const m = loadedStudio();
      if (!m) return;
      const st = m.useStudio.getState();
      const cur = st.doc;
      let meta = stMeta(cur);
      let order = cur.objects.map((o) => o.id);
      const objs = reset ? new Map<string, StudioObject>() : new Map(cur.objects.map((o) => [o.id, o]));
      const mats = reset ? new Map<string, StudioMaterial>() : new Map(cur.materials.map((x) => [x.id, x]));
      if (reset) {
        pendingObj.clear();
        pendingMesh.clear();
      }
      for (const [k, v] of entries) {
        if (k === 'st:meta') meta = v as StMeta;
        else if (k === 'st:order') order = v as string[];
        else if (k.startsWith('st:mat:')) {
          if (v === null) mats.delete(k.slice(7));
          else mats.set(k.slice(7), v as StudioMaterial);
        } else if (k.startsWith('st:o:')) {
          const id = k.slice(5);
          if (v === null) {
            objs.delete(id);
            pendingObj.delete(id);
          } else pendingObj.set(id, v as StObj);
        } else if (k.startsWith('st:mesh:')) pendingMesh.set(k.slice(8), v as StudioObject['mesh']);
      }
      for (const id of new Set([...pendingObj.keys(), ...pendingMesh.keys()])) {
        const base = objs.get(id);
        const o = pendingObj.get(id);
        const mesh = pendingMesh.get(id);
        if (!base && (!o || !mesh)) continue;
        objs.set(id, { ...(o ?? stObj(base!)), mesh: mesh ?? base!.mesh } as StudioObject);
        pendingObj.delete(id);
        pendingMesh.delete(id);
      }
      const objects: StudioObject[] = [];
      for (const id of order) {
        const o = objs.get(id);
        if (o) objects.push(o);
        objs.delete(id);
      }
      objects.push(...objs.values());
      const next: StudioDoc = { ...meta, objects, materials: [...mats.values()] } as StudioDoc;
      const ids = new Set(objects.map((o) => o.id));
      m.useStudio.setState({ doc: next, selected: st.selected.filter((id) => ids.has(id)), active: st.active && ids.has(st.active) ? st.active : null });
      last = m.useStudio.getState().doc;
    },
    revert: () => {
      const m = loadedStudio();
      if (m && last) m.useStudio.setState({ doc: last });
    },
    subscribe: (fn) => {
      let unsub: (() => void) | null = null;
      let dead = false;
      void studioStore().then((m) => {
        if (dead) return;
        unsub = m.useStudio.subscribe((s, p) => s.doc !== p.doc && fn());
      });
      return () => {
        dead = true;
        unsub?.();
      };
    },
  };
}

export const makeDomains = (): Domain[] => [sceneDomain(), cadDomain(), studioDomain()];
export const domainOfKey = (k: string): DomainName => (k.startsWith('sc:') ? 'scene' : k.startsWith('cad:') ? 'cad' : 'studio');
