// Phase 27: supports — pillars under a T's arms, gap under the model, no overlap with the model, plate-only, nothing to support.
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const clearScene = () => page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
const gen = async (name, code) => {
  await page.evaluate(async ({ name, code }) => { const o = await window.__meshStudio.generators.code(name, code); window.__meshStudio.scene.getState().addObjects('add', [o]); }, { name, code });
  await settle(page, 120000);
};
const objs = () => page.evaluate(async () => {
  const out = [];
  for (const o of window.__meshStudio.scene.getState().objects) {
    const a = await window.__meshStudio.analyze(o);
    const b = window.__meshStudio.geo.worldBox(o);
    out.push({ name: o.name, volume: a.volume, watertight: a.watertight, min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] });
  }
  return out;
});
const status = () => page.evaluate(() => JSON.stringify(window.__meshStudio.app.getState().status));

// 1) a T: stem 10×10×20, arms 50×10×5 on top → pillars from the plate under both arms
await gen('T', 'cube([10,10,20]); translate([-20,0,20]) cube([50,10,5]);');
await page.getByRole('tab', { name: 'Edit' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Supports', true));
await page.locator('[data-panel="Supports"]').getByRole('button', { name: 'Add supports' }).click();
await settle(page, 120000);
let o = await objs();
const sup = o.find((x) => /supports/.test(x.name)), t = o.find((x) => x.name === 'T');
ok(!!sup && sup.watertight, 'a watertight supports object is added');
const n = Number((await status()).match(/Added (\d+)/)?.[1]);
ok(n >= 12 && n <= 40, 'pillars under both arms: ' + n);
ok(Math.abs(sup.min[2] - t.min[2]) < 1e-3, 'pillars stand on the plate');
ok(Math.abs(sup.max[2] - (t.min[2] + 20 - 0.2)) < 0.01, `tips stop 0.2 mm under the arms: ${sup.max[2].toFixed(3)}`);
ok(sup.min[0] >= t.min[0] - 1.01 && sup.max[0] <= t.max[0] + 1.01, 'pillars stay under the arms');
// no overlap with the model: intersecting them must fail as "do not overlap"
const inter = await page.evaluate(async () => {
  const s = window.__meshStudio.scene.getState();
  s.select(s.objects.map((x) => x.id));
  await window.__meshStudio.tools.runBoolean('intersect', true);
  return window.__meshStudio.app.getState().error || 'overlap!';
});
ok(/do not overlap/.test(inter), 'supports never touch the model: ' + inter);
await page.evaluate(() => window.__meshStudio.app.getState().dismissError());
await shot(page, 'p27-supports');

// 2) a shelf over a lower ledge: pillars on the model unless "only from the plate"
await clearScene();
await gen('Shelf', 'cube([40,10,5]); translate([0,0,5]) cube([10,10,20]); translate([0,0,25]) cube([40,10,4]);');
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.select([s.objects[0].id]); window.__meshStudio.model.supports.getState().set({ plateOnly: false }); return window.__meshStudio.model.addSupports(); });
await settle(page, 120000);
ok(/standing on the model/.test(await status()), 'the shelf is supported from the ledge below: ' + JSON.parse(await status()).message);
o = await objs();
const s2 = o.find((x) => /supports/.test(x.name));
ok(Math.abs(s2.min[2] - (o[0].min[2] + 5.2)) < 0.01, 'pillars start 0.2 mm above the ledge: ' + s2.min[2].toFixed(3));
await page.keyboard.press('Control+z');
await settle(page);
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.select([s.objects[0].id]); window.__meshStudio.model.supports.getState().set({ plateOnly: true }); return window.__meshStudio.model.addSupports(); });
await settle(page, 120000);
ok(/Every overhang is above the model/.test(await page.evaluate(() => window.__meshStudio.app.getState().error || '')), 'plate-only explains when every overhang is above the model');
await page.evaluate(() => window.__meshStudio.app.getState().dismissError());

// 3) a plain box needs nothing
await clearScene();
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [20, 20, 20], 64, 0));
await settle(page);
await page.evaluate(() => { window.__meshStudio.model.supports.getState().set({ plateOnly: false }); return window.__meshStudio.model.addSupports(); });
await settle(page);
ok(/No overhangs/.test(await page.evaluate(() => window.__meshStudio.app.getState().error || '')), 'a box needs no supports');
await page.evaluate(() => window.__meshStudio.app.getState().dismissError());

await finish(browser, problems);
