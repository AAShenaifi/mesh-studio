// Model tab: objects in the mesh scene. Every change goes through the scene store (undoable, like a user edit).
import { Vector3 } from 'three';
import type { SceneObject } from '../../scene/types';
import { blobB64, deg, num, r3, round, showTab, toDeg, vec3, viaApp, type Args, type Ops } from '../util';

const scene = async () => (await import('../../store/useSceneStore')).useSceneStore;
const geo = () => import('../../scene/geometry');

async function summary(o: SceneObject, selected: string[]) {
  const b = (await geo()).worldBox(o);
  return {
    id: o.id, name: o.name, visible: o.visible, selected: selected.includes(o.id),
    position: r3(o.position), rotation_deg: o.rotation.map(toDeg), scale: r3(o.scale),
    size_mm: r3([b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z]),
    bbox: [r3([b.min.x, b.min.y, b.min.z]), r3([b.max.x, b.max.y, b.max.z])],
    triangles: o.faceColors.length, source: o.source?.kind, ...(o.role ? { role: o.role } : {}),
  };
}

async function list(onlyIds?: string[]) {
  const s = (await scene()).getState();
  const objs = onlyIds ? s.objects.filter((o) => onlyIds.includes(o.id)) : s.objects;
  return Promise.all(objs.map((o) => summary(o, s.selectedIds)));
}

/** Object ids from ids or names (all visible objects when none are given and `all` is allowed). */
async function resolve(a: Args, key = 'ids', all = false): Promise<string[]> {
  const s = (await scene()).getState();
  const raw = a[key] === undefined ? [] : Array.isArray(a[key]) ? (a[key] as unknown[]) : [a[key]];
  if (!raw.length) {
    if (all) return s.objects.filter((o) => o.visible).map((o) => o.id);
    throw new Error(`Name the object${key === 'ids' ? 's' : ''} (${key}). Objects: ${s.objects.map((o) => `${o.name} (${o.id})`).join(', ') || 'none'}.`);
  }
  return raw.map((r) => {
    const o = s.objects.find((x) => x.id === r) ?? s.objects.find((x) => x.name === r);
    if (!o) throw new Error(`No object "${String(r)}" in the Model tab. Objects: ${s.objects.map((x) => `${x.name} (${x.id})`).join(', ') || 'none'}.`);
    return o.id;
  });
}

async function focus(ids?: string[]) {
  await showTab('model');
  if (ids) (await scene()).getState().select(ids);
}

/** What the scene holds after an operation, with the objects it selected (the results). */
async function after(note: Record<string, unknown> = {}) {
  const s = (await scene()).getState();
  return { ...note, result: await list(s.selectedIds), objectCount: s.objects.length };
}

export const MODEL: Ops = {
  async model_list() {
    const s = (await scene()).getState();
    return { objects: await list(), selected: s.selectedIds, palette: s.palette, canUndo: s.past.length > 0 };
  },

  async model_transform(a) {
    const ids = await resolve(a);
    await focus(ids);
    const st = await scene();
    const rel = !!a.relative;
    for (const id of ids) {
      const o = st.getState().objects.find((x) => x.id === id)!;
      const patch: Partial<SceneObject> = {};
      if (a.position !== undefined) { const p = vec3(a.position, 'position'); patch.position = rel ? [o.position[0] + p[0], o.position[1] + p[1], o.position[2] + p[2]] : p; }
      if (a.rotation !== undefined) { const r = vec3(a.rotation, 'rotation').map(deg) as [number, number, number]; patch.rotation = rel ? [o.rotation[0] + r[0], o.rotation[1] + r[1], o.rotation[2] + r[2]] : r; }
      if (a.scale !== undefined) {
        const s = typeof a.scale === 'number' || typeof a.scale === 'string' ? [num(a.scale, 'scale'), num(a.scale, 'scale'), num(a.scale, 'scale')] : vec3(a.scale, 'scale');
        if (s.some((v) => v <= 0)) throw new Error('scale must be above 0.');
        patch.scale = (rel ? [o.scale[0] * s[0]!, o.scale[1] * s[1]!, o.scale[2] * s[2]!] : s) as [number, number, number];
      }
      if (a.size !== undefined) {
        // target size in mm along x, y, z (null keeps that axis in proportion to the others given)
        const want = a.size as (number | null)[];
        const b = (await geo()).worldBox({ ...o, ...patch } as SceneObject);
        const cur = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
        const f = want.map((w, i) => (w ? Number(w) / cur[i]! : null));
        const uni = f.find((x) => x !== null) ?? 1;
        const base = patch.scale ?? o.scale;
        patch.scale = [0, 1, 2].map((i) => base[i]! * (f[i] ?? (a.keep_proportions === false ? 1 : uni))) as [number, number, number];
      }
      if (!Object.keys(patch).length) throw new Error('Give position, rotation, scale or size.');
      st.getState().updateObject(`Transform ${o.name} (Claude)`, id, patch);
    }
    if (a.drop_to_bed) st.getState().dropSelectedToGrid();
    return after();
  },

  async model_delete(a) {
    const ids = await resolve(a);
    await focus(ids);
    (await scene()).getState().removeSelected();
    return { deleted: ids, objects: await list() };
  },

  async model_duplicate(a) {
    const ids = await resolve(a);
    await focus(ids);
    const n = Math.max(1, Math.min(50, Math.round(Number(a.count ?? 1))));
    const made: string[] = [];
    for (let i = 0; i < n; i++) {
      (await scene()).getState().duplicateSelected();
      made.push(...(await scene()).getState().selectedIds);
    }
    (await scene()).getState().select(made);
    return after();
  },

  async model_boolean(a) {
    const op = String(a.op || 'union');
    if (!['union', 'subtract', 'intersect'].includes(op)) throw new Error('op must be union, subtract or intersect.');
    const base = (await resolve(a, 'base'))[0]!;
    const tools = await resolve(a, 'tools');
    if (!tools.length) throw new Error('Give at least one tool object.');
    await focus([base, ...tools.filter((t) => t !== base)]);
    const { runBoolean } = await import('../../features/booleans/ops');
    await viaApp(`${op} (Claude)`, () => runBoolean(op as 'union', !!a.keep_tools).then(() => true));
    return after({ op });
  },

  async model_plane_cut(a) {
    const id = (await resolve(a, 'id'))[0]!;
    await focus([id]);
    const { useCutStore, quatFor } = await import('../../features/cut/cutStore');
    const { runCut } = await import('../../features/cut/CutPanel');
    const o = (await scene()).getState().objects.find((x) => x.id === id)!;
    const b = (await geo()).worldBox(o);
    const c = b.getCenter(new Vector3());
    let normal: Vector3, point: Vector3;
    if (a.normal) {
      normal = new Vector3(...vec3(a.normal, 'normal')).normalize();
      point = a.point ? new Vector3(...vec3(a.point, 'point')) : c;
    } else {
      const axis = String(a.axis || 'z').toLowerCase();
      const i = 'xyz'.indexOf(axis);
      if (i < 0) throw new Error('axis must be x, y or z (or give normal).');
      normal = new Vector3(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0);
      point = c.clone();
      if (a.at !== undefined) point.setComponent(i, num(a.at, 'at'));
    }
    const keep = String(a.keep || 'both');
    if (!['both', 'upper', 'lower'].includes(keep)) throw new Error('keep must be both, upper or lower.');
    useCutStore.getState().set({ mode: 'plane', slabs: 1, position: point.toArray() as [number, number, number], quaternion: quatFor(normal), keep: keep as 'both',
      gap: Number(a.gap ?? 0), layFlat: !!a.lay_flat, face: { ...useCutStore.getState().face, profile: 'flat' }, region: { ...useCutStore.getState().region, enabled: false } });
    useCutStore.getState().setConnectors({ type: (a.connectors as never) ?? 'none', points: [] });
    const ok = await runCut();
    if (!ok) throw new Error((await import('../../store/useAppStore')).useAppStore.getState().error || 'The cut did not work (does the plane cross the object?).');
    return after({ plane: { point: r3(point.toArray()), normal: r3(normal.toArray()) } });
  },

  async model_repair(a) {
    const id = (await resolve(a, 'id'))[0]!;
    await focus([id]);
    const o = (await scene()).getState().objects.find((x) => x.id === id)!;
    const action = String(a.action || 'analyze');
    const { analyzeObject } = await import('../../features/analysis/analysisStore');
    const check = async (obj: SceneObject) => {
      const r = (await analyzeObject(obj)) as unknown as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r)) {
        if (v && typeof v === 'object' && 'x' in (v as object)) { const p = v as Vector3; out[k] = r3([p.x, p.y, p.z]); }
        else if (typeof v === 'number') out[k] = round(v);
        else if (typeof v !== 'object') out[k] = v;
        else if (Array.isArray(v) && v.length <= 20) out[k] = v;
      }
      return out;
    };
    if (action === 'analyze') return { object: o.name, analysis: await check(o) };
    const ops = await import('../../features/meshTools/ops');
    let report: unknown = null;
    if (action === 'fill_holes') report = await ops.fillHolesSelected(o);
    else if (action === 'fix_normals') await ops.fixNormalsSelected();
    else if (action === 'rebuild') await ops.remeshSelected(Number(a.resolution ?? 0.5));
    else if (action === 'merge_shells') await ops.mergeShellsSelected();
    else throw new Error('action must be analyze, fill_holes, fix_normals, merge_shells or rebuild.');
    const err = (await import('../../store/useAppStore')).useAppStore.getState().error;
    if (err) throw new Error(err);
    const s = (await scene()).getState();
    const now = s.objects.find((x) => x.id === s.selectedIds[0]) ?? s.objects.find((x) => x.id === id);
    return { action, report, after: now ? { ...(await summary(now, s.selectedIds)), analysis: await check(now) } : null };
  },

  async model_place(a) {
    const what = String(a.action || 'drop');
    const ids = await resolve(a, 'ids', true);
    await focus(ids);
    const st = (await scene()).getState();
    if (what === 'drop') st.dropSelectedToGrid();
    else if (what === 'center') st.centerSelected();
    else if (what === 'arrange') (await import('../../features/meshTools/arrange')).arrange(Number(a.spacing ?? 5));
    else if (what === 'orient') await (await import('../../features/meshTools/ops')).autoOrientForPrinting();
    else throw new Error('action must be drop, center, arrange or orient.');
    return { action: what, objects: await list(ids) };
  },

  async model_add_primitive(a) {
    const kind = String(a.kind || 'box');
    if (!['box', 'cylinder', 'sphere', 'cone'].includes(kind)) throw new Error('kind must be box, cylinder, sphere or cone.');
    await focus();
    const size = a.size === undefined ? [20, 20, 20] : vec3(a.size, 'size');
    const { addPrimitive } = await import('../../features/booleans/ops');
    await viaApp(`Add ${kind} (Claude)`, () => addPrimitive(kind as 'box', size as [number, number, number], Number(a.segments ?? 64), Number(a.color ?? 0)).then(() => true));
    const st = (await scene()).getState();
    const id = st.selectedIds[0];
    if (id && (a.position || a.name)) {
      const patch: Partial<SceneObject> = {};
      if (a.position) patch.position = vec3(a.position, 'position');
      if (a.name) patch.name = String(a.name);
      st.updateObject('Place primitive (Claude)', id, patch);
    }
    return after();
  },

  async model_rename(a) {
    const id = (await resolve(a, 'id'))[0]!;
    const st = (await scene()).getState();
    const patch: Partial<SceneObject> = {};
    if (a.name !== undefined) patch.name = String(a.name);
    if (a.visible !== undefined) patch.visible = !!a.visible;
    st.updateObject('Edit object (Claude)', id, patch);
    return { objects: await list([id]) };
  },

  async model_export(a) {
    const ids = a.ids === undefined ? null : await resolve(a);
    const { buildExport } = await import('../../features/export/runExport');
    const { exportFormats } = await import('../../features/export/formats');
    const fmt = String(a.format || 'stl');
    if (!exportFormats.some((f) => f.id === fmt)) throw new Error(`Unknown format "${fmt}". Formats: ${exportFormats.map((f) => f.id).join(', ')}.`);
    const st = (await scene()).getState();
    const keepSel = st.selectedIds;
    if (ids) st.select(ids);
    try {
      const out = await buildExport({ format: fmt, scope: ids ? 'selected' : 'visible', merge: a.merge !== false, units: (a.units as 'mm') ?? 'mm', upAxis: 'z', fileName: String(a.name || 'model') });
      return { name: out.name, files: out.files, data: await blobB64(out.blob) };
    } finally {
      if (ids) (await scene()).getState().select(keepSel);
    }
  },

  async model_formats() {
    const { exportFormats } = await import('../../features/export/formats');
    return exportFormats.map((f) => ({ id: f.id, ext: f.ext, label: (f as { label?: string }).label }));
  },
};
