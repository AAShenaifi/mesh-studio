// Phase 24: fillet / chamfer — exact volumes on a box, inside-corner fill on an L shape, round rims, clicking edges in the viewport.
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const near = (a, b, e) => Math.abs(a - b) <= e;
const info = () => page.evaluate(async () => {
  const s = window.__meshStudio.scene.getState();
  const o = s.objects.find((x) => x.id === s.selectedIds[0]) ?? s.objects.at(-1);
  const a = await window.__meshStudio.analyze(o);
  return { volume: a.volume, watertight: a.watertight, tris: o.faceColors.length };
});
const clearScene = () => page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
const fillet = async (mode, size, picks, all = false) => {
  await page.evaluate(({ mode, size, picks, all }) => {
    const s = window.__meshStudio.scene.getState();
    const id = s.selectedIds[0];
    window.__meshStudio.model.fillet.getState().set({ mode, size, picks: picks.map((sel) => ({ objectId: id, sel })) });
    return window.__meshStudio.model.applyFillet(all);
  }, { mode, size, picks, all });
  await settle(page);
};
/** The four vertical edges of the selected object's bounding box. */
const verticalEdges = () => page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const b = window.__meshStudio.geo.worldBox(s.objects.find((o) => o.id === s.selectedIds[0]));
  const out = [];
  for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) out.push({ type: 'edge', a: [x, y, b.min.z], b: [x, y, b.max.z] });
  return out;
});

// 1) box 30×20×10: fillet r = 3 on the four vertical edges removes exactly 4·(1 − π/4)·r²·h
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [30, 20, 10], 64, 0));
await settle(page);
const v0 = (await info()).volume;
ok(near(v0, 6000, 0.01), 'box volume 6000 mm³');
await fillet('fillet', 3, await verticalEdges());
let r = await info();
const expFillet = 6000 - 4 * (1 - Math.PI / 4) * 9 * 10;
ok(r.watertight, 'filleted box stays watertight');
ok(near(r.volume, expFillet, 0.6), `fillet r3 on 4 edges: ${r.volume.toFixed(2)} ≈ ${expFillet.toFixed(2)} mm³`);
await shot(page, 'p24-fillet-box');
await page.keyboard.press('Control+z');
await settle(page);
ok(near((await info()).volume, 6000, 0.01), 'undo brings the sharp box back');

// 2) chamfer 2 mm on the same edges removes 4·(2·2/2)·10 = 80 mm³
await fillet('chamfer', 2, await verticalEdges());
r = await info();
ok(r.watertight && near(r.volume, 5920, 0.05), `chamfer 2 mm: ${r.volume.toFixed(2)} ≈ 5920 mm³`);
await page.keyboard.press('Control+z');
await settle(page);

// 3) every sharp edge, r = 1
await fillet('fillet', 1, [], true);
r = await info();
ok(r.watertight, 'all-edge fillet is watertight');
ok(r.volume < 5960 && r.volume > 5935, `all 12 edges rounded r1: ${r.volume.toFixed(2)} mm³ (≈ 6000 − 51.5 + corner overlaps)`);
await shot(page, 'p24-fillet-all');

// 4) inside corner of an L shape gets filled: + (1 − π/4)·r²·length
await clearScene();
await page.evaluate(async () => { const o = await window.__meshStudio.generators.code('L shape', 'cube([30,20,10]); cube([10,20,30]);'); window.__meshStudio.scene.getState().addObjects('add', [o]); });
await settle(page, 120000);
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.select([s.objects.at(-1).id]); });
const lEdge = await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const b = window.__meshStudio.geo.worldBox(s.objects.at(-1));
  return [{ type: 'edge', a: [b.min.x + 10, b.min.y, b.min.z + 10], b: [b.min.x + 10, b.max.y, b.min.z + 10] }];
});
const lv = (await info()).volume;
await fillet('fillet', 3, lEdge);
r = await info();
const expL = lv + (1 - Math.PI / 4) * 9 * 20;
ok(r.watertight && near(r.volume, expL, 0.5), `inside corner filled: ${r.volume.toFixed(2)} ≈ ${expL.toFixed(2)} mm³`);

// 5) round rim of a cylinder (Ø20 × 10)
await clearScene();
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('cylinder', [20, 20, 10], 64, 0));
await settle(page);
const cv = (await info()).volume;
const rim = await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const b = window.__meshStudio.geo.worldBox(s.objects.at(-1));
  return [{ type: 'circle', center: [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, b.max.z], normal: [0, 0, 1], radius: (b.max.x - b.min.x) / 2 }];
});
await fillet('fillet', 2, rim);
r = await info();
// Pappus: removed area (1 − π/4)·r² swept around a centroid radius ≈ R − 0.2234·r
const expRim = cv - (1 - Math.PI / 4) * 4 * 2 * Math.PI * (10 - 0.2234 * 2);
ok(r.watertight, 'rim fillet is watertight');
ok(/1 round/.test(await page.evaluate(() => JSON.stringify(window.__meshStudio.app.getState().status))), 'the rim is cut as one revolved ring');
ok(near(r.volume, expRim, 1.5), `top rim rounded r2: ${r.volume.toFixed(1)} ≈ ${expRim.toFixed(1)} mm³`);
await shot(page, 'p24-fillet-rim');

// 6) UI: pick a box edge by clicking it in the viewport, then Apply
await clearScene();
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [30, 20, 10], 64, 0));
await settle(page);
await page.getByRole('tab', { name: 'Edit' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Fillet / chamfer', true));
const fp = page.locator('[data-panel="Fillet / chamfer"]');
await fp.getByRole('radio', { name: 'Fillet (round)' }).click();
await page.locator('#fillet-size').fill('2');
await page.locator('#fillet-size').press('Enter');
await fp.getByRole('button', { name: 'Pick edges on the model' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().requestCamera('iso', 'selection'));
await page.waitForTimeout(700);
const edgeMid = await page.evaluate(() => {
  const b = window.__meshStudio.geo.worldBox(window.__meshStudio.scene.getState().objects[0]);
  return [(b.min.x + b.max.x) / 2, b.min.y, b.max.z]; // front top edge, along X
});
const [x, y] = await page.evaluate((p) => window.__meshStudio.model.viewport.project(p), edgeMid);
await page.mouse.click(x, y + 1);
await page.waitForTimeout(200);
ok(/1 edge picked/.test(await page.getByTestId('fillet-count').innerText()), 'clicking an edge picks it: ' + (await page.getByTestId('fillet-count').innerText()));
await shot(page, 'p24-picked');
await fp.getByRole('button', { name: 'Apply to picked' }).click();
await settle(page);
r = await info();
const exp1 = 6000 - (1 - Math.PI / 4) * 4 * 30;
ok(r.watertight && near(r.volume, exp1, 0.3), `picked edge filleted r2: ${r.volume.toFixed(2)} ≈ ${exp1.toFixed(2)} mm³`);

// 7) too big a radius is refused with a message, not a broken mesh
await page.evaluate(() => window.__meshStudio.app.getState().dismissError());
await fillet('fillet', 50, [], true);
const err = await page.evaluate(() => window.__meshStudio.app.getState().error || '');
const after = await info();
ok(/removes the whole object|failed/.test(err) || after.watertight, 'oversized fillet either explains or stays watertight: ' + (err || 'watertight'));
await page.evaluate(() => window.__meshStudio.app.getState().dismissError());

await finish(browser, problems);
