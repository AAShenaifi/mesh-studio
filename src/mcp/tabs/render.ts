// Render tab: appearances per CAD body, scene settings, camera and the final path-traced picture.
import { blobB64, frame, showTab, sleep, type Ops } from '../util';

const RN = () => import('../../cad/render/api');
const cadStore = async () => (await import('../../cad/cadStore')).useCadStore;

async function state() {
  const r = await RN();
  const s = (await cadStore()).getState();
  const set = r.renderOf(s.doc);
  const bodies = (s.build?.bodies ?? []).map((_, i) => ({ body: i, appearance: set.bodies[String(i)]?.appearance ?? null, override: set.bodies[String(i)]?.over ?? null }));
  const { bodies: _b, views, ...scene } = set;
  return {
    part: s.doc.name, bodies, settings: scene, namedViews: views.map((v) => v.name),
    qualities: Object.fromEntries(Object.entries(r.QUALITY).map(([k, q]) => [k, q.samples])),
    environments: r.ENV_PRESETS.map(([id, label]) => ({ id, label })), galleryImages: r.useRenderUI.getState().gallery.length,
  };
}

/** Render tab on screen with its camera ready. */
async function ready() {
  await showTab('render');
  const r = await RN();
  const t0 = Date.now();
  while (!r.view.camera || !r.view.controls) {
    if (Date.now() - t0 > 15000) throw new Error('The Render view did not open.');
    await sleep(100);
  }
  for (let i = 0; i < 4; i++) await frame();
  return r;
}

export const RENDER: Ops = {
  async render_state() { return state(); },

  async render_appearances(a) {
    const r = await RN();
    const q = a.query ? String(a.query).toLowerCase() : '';
    return r.APPEARANCES.filter((x) => !q || `${x.id} ${x.name} ${x.group}`.toLowerCase().includes(q)).map((x) => ({ id: x.id, name: x.name, group: x.group }));
  },

  async render_set(a) {
    const r = await RN();
    const patch = { ...((a.settings as Record<string, unknown>) ?? {}) };
    for (const k of Object.keys(patch)) if (!(k in r.RENDER_DEFAULTS) || k === 'bodies' || k === 'views') throw new Error(`Unknown render setting "${k}". Settings: ${Object.keys(r.RENDER_DEFAULTS).filter((x) => x !== 'bodies' && x !== 'views').join(', ')}.`);
    if (patch.quality !== undefined && !(String(patch.quality) in r.QUALITY)) throw new Error(`quality must be ${Object.keys(r.QUALITY).join(', ')}.`);
    if (Object.keys(patch).length) r.setRender(patch as never, true, 'Render settings (Claude)');
    return state();
  },

  async render_appearance(a) {
    const r = await RN();
    const n = (await cadStore()).getState().build?.bodies.length ?? 0;
    if (!n) throw new Error('There is no CAD part to give appearances to.');
    const idx = a.bodies === undefined || a.bodies === 'all' ? [...Array(n).keys()] : (a.bodies as number[]).map(Number);
    for (const i of idx) if (!(i >= 0 && i < n)) throw new Error(`No body ${i}; the part has ${n}.`);
    if (a.appearance !== undefined) {
      if (a.appearance !== null && !r.appearanceById(String(a.appearance))) throw new Error(`No appearance "${String(a.appearance)}". Use render_appearances to find one.`);
      r.assignAppearance(idx, a.appearance === null ? undefined : String(a.appearance));
    }
    if (a.override) for (const i of idx) r.tweakAppearance(i, a.override as never);
    return state();
  },

  async render_view(a) {
    const r = await ready();
    r.aimRender(String(a.view || 'iso'));
    return { view: a.view || 'iso' };
  },

  async render_image(a) {
    const r = await ready();
    if (a.quality) {
      if (!(String(a.quality) in r.QUALITY)) throw new Error(`quality must be ${Object.keys(r.QUALITY).join(', ')}.`);
      r.setRender({ quality: String(a.quality) as never }, true, 'Render quality (Claude)');
    }
    if (a.view) r.aimRender(String(a.view));
    for (let i = 0; i < 6; i++) await frame();
    const out = await r.renderNow();
    return { fileName: out.name, mimeType: out.blob.type || 'image/png', width: out.width, height: out.height, samples: out.samples, total: out.total, stoppedEarly: out.stoppedEarly, data: await blobB64(out.blob) };
  },

  async render_stop() {
    (await RN()).stopRender();
    return { stopping: true };
  },
};
