// Phase 28: sketch and extrude — exact areas for each shape, pocket and boss on a selected part.
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const near = (a, b, e) => Math.abs(a - b) <= e;
const last = () => page.evaluate(async () => {
  const s = window.__meshStudio.scene.getState();
  const o = s.objects.find((x) => x.id === s.selectedIds[0]) ?? s.objects.at(-1);
  const a = await window.__meshStudio.analyze(o);
  const b = window.__meshStudio.geo.worldBox(o);
  return { name: o.name, volume: a.volume, watertight: a.watertight, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z].map((v) => Math.round(v * 1000) / 1000), count: s.objects.length };
});
const sketch = async (patch) => { await page.evaluate((p) => { window.__meshStudio.model.sketch.getState().set(p); return window.__meshStudio.model.runSketch(); }, patch); await settle(page); };

// 1) UI: rectangle 40 × 20 × 5
await page.getByRole('tab', { name: 'Create' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Sketch and extrude', true));
const panel = page.locator('[data-panel="Sketch and extrude"]');
await page.locator('#sketch-r').fill('0');
await page.locator('#sketch-r').press('Enter');
await panel.getByRole('button', { name: 'Extrude new object' }).click();
await settle(page);
let r = await last();
ok(r.watertight && near(r.volume, 4000, 0.01) && r.size.join() === '40,20,5', `rectangle 40×20×5: ${r.volume.toFixed(2)} mm³, ${r.size}`);

// 2) rounded corners r3: 800 − (4 − π)·9
await sketch({ shape: 'rect', width: 40, height: 20, radius: 3, depth: 5, op: 'new' });
r = await last();
ok(near(r.volume, (800 - (4 - Math.PI) * 9) * 5, 1), `rounded rectangle: ${r.volume.toFixed(2)} ≈ ${((800 - (4 - Math.PI) * 9) * 5).toFixed(2)}`);

// 3) ring Ø20 / Ø10
await sketch({ shape: 'ring', diameter: 20, inner: 10, depth: 5, op: 'new' });
r = await last();
ok(r.watertight && near(r.volume, Math.PI * 75 * 5, 3), `ring: ${r.volume.toFixed(1)} ≈ ${(Math.PI * 75 * 5).toFixed(1)}`);

// 4) typed points profile (area 600)
await sketch({ shape: 'points', points: '0,0\n30,0\n30,10\n10,25\n0,25', depth: 5, op: 'new' });
r = await last();
ok(near(r.volume, 3000, 0.01) && r.size.join() === '30,25,5', `points profile: ${r.volume.toFixed(2)} mm³, ${r.size}`);

// 5) hexagon, 6 sides across corners 20
await sketch({ shape: 'polygon', sides: 6, diameter: 20, depth: 2, op: 'new' });
r = await last();
ok(near(r.volume, (3 * Math.sqrt(3) / 2) * 100 * 2, 0.05), `hexagon: ${r.volume.toFixed(2)}`);

// 6) pocket 10 × 6 × 4 into a box
await page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [30, 20, 10], 64, 0));
await settle(page);
await sketch({ shape: 'rect', width: 10, height: 6, radius: 0, depth: 4, op: 'pocket', dx: 0, dy: 0, angle: 0 });
r = await last();
ok(r.count === 1 && r.watertight && near(r.volume, 6000 - 240, 0.05) && near(r.size[2], 10, 1e-3), `pocket: ${r.volume.toFixed(2)} mm³, height ${r.size[2]}`);
await shot(page, 'p28-pocket');

// 7) boss Ø10 × 5 on top, offset 8 mm in X
await sketch({ shape: 'circle', diameter: 10, depth: 5, op: 'boss', dx: 8, dy: 0 });
r = await last();
const boss = 0.5 * 64 * 25 * Math.sin((2 * Math.PI) / 64) * 5;
ok(r.watertight && near(r.volume, 5760 + boss, 0.5) && near(r.size[2], 15, 1e-3), `boss: ${r.volume.toFixed(2)} ≈ ${(5760 + boss).toFixed(2)}, height ${r.size[2]}`);

// 8) too few points explains
await sketch({ shape: 'points', points: '0,0\n5,5', op: 'new' });
ok(/at least three points/.test(await page.evaluate(() => window.__meshStudio.app.getState().notice || '')), 'two points are refused with a hint');

await finish(browser, problems);
