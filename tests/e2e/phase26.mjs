// Phase 26: split for the print bed — grid of pieces that fit, dowel pins, plugs, thin parts fall back to plain cuts.
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const prim = async (kind, size) => { await page.evaluate(({ kind, size }) => window.__meshStudio.tools.addPrimitive(kind, size, 64, 0), { kind, size }); await settle(page); };
const clearScene = () => page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
const all = () => page.evaluate(async () => {
  const out = [];
  for (const o of window.__meshStudio.scene.getState().objects) {
    const a = await window.__meshStudio.analyze(o);
    const b = window.__meshStudio.geo.worldBox(o);
    out.push({ name: o.name, volume: a.volume, watertight: a.watertight, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z] });
  }
  return out;
});

// 1) 400 × 300 × 50 on a 256 mm Bambu bed → 2 × 2 pieces with dowels (UI)
await prim('box', [400, 300, 50]);
await page.getByRole('tab', { name: 'Edit' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Split for the print bed', true));
const panel = page.locator('[data-panel="Split for the print bed"]');
ok(/2 × 2 × 1 = 4 pieces/.test(await page.getByTestId('split-plan').innerText()), 'plan: ' + (await page.getByTestId('split-plan').innerText()));
await panel.getByRole('button', { name: /Split into 4 pieces/ }).click();
await settle(page, 180000);
let objs = await all();
const pieces = objs.filter((o) => /piece/.test(o.name)), pins = objs.filter((o) => /pin/.test(o.name));
ok(pieces.length === 4, '4 pieces made: ' + pieces.length);
ok(pieces.every((p) => p.size[0] <= 250 && p.size[1] <= 250 && p.size[2] <= 250), 'every piece fits 256 − 6 mm: ' + pieces.map((p) => p.size.map((v) => v.toFixed(0)).join('×')).join(', '));
ok(pieces.every((p) => p.watertight), 'every piece is watertight');
ok(pins.length === 6 && pins.every((p) => p.watertight), 'dowel pins printed separately (2 per cut face): ' + pins.length);
const sum = pieces.reduce((s, p) => s + p.volume, 0);
ok(sum < 6e6 && sum > 6e6 * 0.999, `pieces add up to the box minus the dowel holes: ${(sum / 1000).toFixed(1)} of 6000 cm³`);
await page.evaluate(() => window.__meshStudio.app.getState().requestCamera('iso'));
await shot(page, 'p26-split');

// 2) plugs, Prusa MK4 (250 × 210): 300 × 100 × 30 → 2 pieces, one with plugs
await clearScene();
await prim('box', [300, 100, 30]);
await page.evaluate(() => { const s = window.__meshStudio.model.split.getState(); s.set({ bed: 'mk4', size: [250, 210, 220], joint: 'plug' }); return window.__meshStudio.model.splitForBed(); });
await settle(page, 180000);
objs = await all();
ok(objs.length === 2 && objs.every((p) => p.size[0] <= 244), 'plug split: 2 pieces under 244 mm: ' + objs.map((p) => p.size[0].toFixed(1)).join(', '));
ok(Math.abs(objs[0].volume - objs[1].volume) > 50, 'one piece carries the plugs, the other the sockets');

// 3) already fits → nothing happens, says so
await clearScene();
await prim('box', [50, 50, 50]);
await page.evaluate(() => window.__meshStudio.model.splitForBed());
await settle(page);
ok((await all()).length === 1 && /already fits/.test(await page.evaluate(() => JSON.stringify(window.__meshStudio.app.getState().status))), 'a part that fits is left alone');

// 4) a thin strip too small for 5 mm dowels is still split, without joints
await clearScene();
await prim('box', [600, 20, 2]);
await page.evaluate(() => { const s = window.__meshStudio.model.split.getState(); s.set({ bed: 'bambu', size: [256, 256, 256], joint: 'dowel' }); return window.__meshStudio.model.splitForBed(); });
await settle(page, 180000);
objs = await all();
ok(objs.length === 3 && objs.every((p) => p.size[0] <= 250), 'thin strip split into 3 pieces: ' + objs.length);
ok(/without joints/.test(await page.evaluate(() => JSON.stringify(window.__meshStudio.app.getState().status))), 'the message says which cuts got no joints');

await finish(browser, problems);
