// Studio tab: objects, primitives, transforms and modifiers in the mesh-modelling workspace.
import type { StudioObject } from '../../studio/types';
import { deg, num, r3, showTab, toDeg, vec3, type Args, type Ops } from '../util';

const ST = () => import('../../studio/api');
const STORE = () => import('../../studio/store');

function objSummary(o: StudioObject, sel: string[], active: string | null) {
  return {
    id: o.id, name: o.name, kind: o.kind ?? 'mesh', visible: o.visible, selected: sel.includes(o.id), active: o.id === active,
    position: r3(o.position), rotation_deg: o.rotation.map(toDeg), scale: r3(o.scale),
    ...(o.mesh ? { vertices: o.mesh.v.length / 3, faces: Math.max(0, o.mesh.fo.length - 1) } : {}),
    modifiers: (o.modifiers ?? []).map((m) => ({ id: m.id, type: m.type, name: m.name, show: m.show, params: m.params })),
    smooth: o.smooth, ...(o.parent ? { parent: o.parent } : {}),
  };
}

async function state() {
  const { useStudio } = await ST();
  const s = useStudio.getState();
  return {
    scene: s.doc.name, mode: s.mode, active: s.active, selected: s.selected,
    objects: s.doc.objects.map((o) => objSummary(o, s.selected, s.active)),
    materials: s.doc.materials.map((m) => ({ id: m.id, name: m.name })), cursor: r3(s.doc.cursor),
    message: s.message, error: s.error, canUndo: s.past.length > 0,
  };
}

async function resolve(a: Args, key = 'ids'): Promise<string[]> {
  const { useStudio } = await ST();
  const objs = useStudio.getState().doc.objects;
  const raw = a[key] === undefined ? [] : Array.isArray(a[key]) ? (a[key] as unknown[]) : [a[key]];
  if (!raw.length) throw new Error(`Name the Studio object(s) (${key}). Objects: ${objs.map((o) => `${o.name} (${o.id})`).join(', ') || 'none'}.`);
  return raw.map((r) => {
    const o = objs.find((x) => x.id === r) ?? objs.find((x) => x.name === r);
    if (!o) throw new Error(`No Studio object "${String(r)}". Objects: ${objs.map((x) => `${x.name} (${x.id})`).join(', ')}.`);
    return o.id;
  });
}

/** Studio tab on screen, in object mode, with these objects selected (the first one active). */
async function focus(ids?: string[]) {
  await showTab('studio');
  const st = await ST();
  if (st.useStudio.getState().mode !== 'object') st.setMode('object');
  if (ids?.length) st.useStudio.setState({ selected: ids, active: ids[0]! });
}

function transformPatch(o: StudioObject, a: Args): Partial<StudioObject> {
  const rel = !!a.relative;
  const patch: Partial<StudioObject> = {};
  if (a.position !== undefined) { const p = vec3(a.position, 'position'); patch.position = rel ? [o.position[0] + p[0], o.position[1] + p[1], o.position[2] + p[2]] : p; }
  if (a.rotation !== undefined) { const r = vec3(a.rotation, 'rotation').map(deg) as [number, number, number]; patch.rotation = rel ? [o.rotation[0] + r[0], o.rotation[1] + r[1], o.rotation[2] + r[2]] : r; }
  if (a.scale !== undefined) {
    const s = typeof a.scale === 'number' || typeof a.scale === 'string' ? [num(a.scale, 'scale'), num(a.scale, 'scale'), num(a.scale, 'scale')] : vec3(a.scale, 'scale');
    patch.scale = (rel ? [o.scale[0] * s[0]!, o.scale[1] * s[1]!, o.scale[2] * s[2]!] : s) as [number, number, number];
  }
  return patch;
}

export const STUDIO: Ops = {
  async studio_state() {
    const st = await ST();
    const types = Object.entries(st.mods.MODIFIERS).map(([type, d]) => ({ type, label: d.label, params: Object.fromEntries(d.params.map((p) => [p.key, p.def])) }));
    return { ...(await state()), primitiveKinds: ['plane', 'cube', 'circle', 'uvsphere', 'icosphere', 'quadsphere', 'cylinder', 'cone', 'torus', 'grid', 'tube'], modifierTypes: types };
  },

  async studio_add_primitive(a) {
    await focus();
    const st = await ST();
    const kind = String(a.kind || 'cube');
    const before = st.useStudio.getState().doc.objects.length;
    st.addPrimitive(kind as never, (a.params as object) ?? {});
    const s = st.useStudio.getState();
    if (s.doc.objects.length === before || !s.active) throw new Error(s.error || `Could not add "${kind}". Kinds: plane, cube, circle, uvsphere, icosphere, quadsphere, cylinder, cone, torus, grid, tube.`);
    const o = s.doc.objects.find((x) => x.id === s.active)!;
    const patch = { ...transformPatch(o, a), ...(a.name ? { name: String(a.name) } : {}) };
    if (Object.keys(patch).length) (await STORE()).updateObject(o.id, patch, 'Place primitive (Claude)');
    return state();
  },

  async studio_transform(a) {
    const ids = await resolve(a);
    await focus(ids);
    const { useStudio } = await ST();
    const s = useStudio.getState();
    let doc = s.doc;
    for (const id of ids) {
      const o = doc.objects.find((x) => x.id === id)!;
      const patch = { ...transformPatch(o, a), ...(a.name ? { name: String(a.name) } : {}), ...(a.visible !== undefined ? { visible: !!a.visible } : {}) };
      if (!Object.keys(patch).length) throw new Error('Give position, rotation, scale, name or visible.');
      doc = { ...doc, objects: doc.objects.map((x) => (x.id === id ? { ...x, ...patch } : x)) };
    }
    s.commit('Transform (Claude)', { doc });
    return state();
  },

  async studio_modifier(a) {
    const id = (await resolve(a, 'object'))[0]!;
    await focus([id]);
    const st = await ST();
    const store = await STORE();
    const action = String(a.action || 'add');
    const obj = () => st.useStudio.getState().doc.objects.find((x) => x.id === id)!;
    const modOf = (want: unknown) => {
      const m = obj().modifiers.find((x) => x.id === want || x.name === want || x.type === want);
      if (!m) throw new Error(`"${obj().name}" has no modifier "${String(want)}". It has: ${obj().modifiers.map((x) => `${x.name} (${x.id}, ${x.type})`).join(', ') || 'none'}.`);
      return m;
    };
    if (action === 'add') {
      const type = String(a.type || '');
      if (!(type in st.mods.MODIFIERS)) throw new Error(`Unknown modifier type "${type}". Types: ${Object.keys(st.mods.MODIFIERS).join(', ')}.`);
      st.addModifier(type as never);
      const m = obj().modifiers.at(-1)!;
      if (a.params || a.name) st.updateModifier(id, m.id, { ...(a.params ? { params: a.params as never } : {}), ...(a.name ? { name: String(a.name) } : {}) });
    } else if (action === 'update') {
      const m = modOf(a.modifier);
      st.updateModifier(id, m.id, { ...(a.params ? { params: a.params as never } : {}), ...(a.show !== undefined ? { show: !!a.show } : {}), ...(a.name ? { name: String(a.name) } : {}) });
    } else if (action === 'remove') {
      store.removeModifier(id, modOf(a.modifier).id);
    } else if (action === 'move') {
      store.moveModifier(id, modOf(a.modifier).id, Number(a.direction) < 0 ? -1 : 1);
    } else throw new Error('action must be add, update, remove or move.');
    const s = st.useStudio.getState();
    return { object: objSummary(obj(), s.selected, s.active), error: s.error };
  },

  async studio_object_op(a) {
    const action = String(a.action || '');
    const ids = action === 'select_none' ? [] : await resolve(a);
    await focus(ids);
    const st = await ST();
    if (action === 'select' || action === 'select_none') { if (!ids.length) st.useStudio.setState({ selected: [], active: null }); }
    else if (action === 'delete') st.deleteSelected();
    else if (action === 'duplicate') st.duplicateSelected();
    else if (action === 'join') st.joinSelected();
    else if (action === 'separate') st.separate('loose');
    else if (action === 'apply_transform') st.applyTransform({ location: true, rotation: true, scale: true });
    else if (action === 'origin_to_geometry') st.setOrigin('geometry');
    else if (action === 'origin_to_bottom') st.setOrigin('bottom');
    else if (action === 'shade_smooth' || action === 'shade_flat') {
      const s = st.useStudio.getState();
      s.commit(`Shade ${action === 'shade_smooth' ? 'smooth' : 'flat'} (Claude)`, { doc: { ...s.doc, objects: s.doc.objects.map((o) => (ids.includes(o.id) ? { ...o, smooth: action === 'shade_smooth' } : o)) } });
    } else throw new Error('action must be select, select_none, delete, duplicate, join, separate, apply_transform, origin_to_geometry, origin_to_bottom, shade_smooth or shade_flat.');
    return state();
  },

  async studio_send_to_model(a) {
    const st = await ST();
    if (a.ids !== undefined) { const ids = await resolve(a); st.useStudio.setState({ selected: ids, active: ids[0]! }); }
    else st.useStudio.setState({ selected: [] });
    await st.sendToModel(a.then === 'slice' ? 'slice' : 'model');
    const s = st.useStudio.getState();
    if (s.error) throw new Error(s.error);
    return { sent: true, message: s.message, workspace: (await import('../../store/useAppStore')).useAppStore.getState().workspace };
  },
};
