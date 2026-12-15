// Phase 29: symmetrize — an L shape becomes a symmetric T, offsets and the kept side matter, colours survive.
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const near = (a, b, e) => Math.abs(a - b) <= e;
const info = () => page.evaluate(async () => {
  const s = window.__meshStudio.scene.getState();
  const o = s.objects[0];
  const a = await window.__meshStudio.analyze(o);
  const b = window.__meshStudio.geo.worldBox(o);
  return { volume: a.volume, watertight: a.watertight, min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] };
});
const load = async () => {
  await page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
  // 40 wide foot with a 10 wide post at the left end: not symmetric in X
  await page.evaluate(async () => { const o = await window.__meshStudio.generators.code('L', 'cube([40,10,5]); cube([10,10,30]);'); window.__meshStudio.scene.getState().addObjects('add', [o]); });
  await settle(page, 120000);
};
const sym = async (p) => { await page.evaluate((p) => { window.__meshStudio.model.sym.getState().set(p); return window.__meshStudio.model.runSymmetrize(); }, p); await settle(page); };

// 1) UI: keep −X half around the centre → post on both ends, width stays 40
await load();
let r0 = await info();
await page.getByRole('tab', { name: 'Edit' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Symmetrize', true));
await shot(page, 'p29-plane');
const panel = page.locator('[data-panel="Symmetrize"]');
await panel.getByRole('radio', { name: 'X plane' }).click();
await panel.getByRole('radio', { name: '−X' }).click();
await panel.getByRole('button', { name: 'Symmetrize' }).click();
await settle(page);
let r = await info();
// left half: 20×10×5 foot + 10×10×25 post; mirrored → 2·(1000 + 2500)
ok(r.watertight && near(r.volume, 7000, 0.05), `−X half mirrored: ${r.volume.toFixed(2)} mm³ (expect 7000)`);
ok(near(r.min[0], r0.min[0], 1e-3) && near(r.max[0], r0.max[0], 1e-3), 'width unchanged (plane at the centre)');
await shot(page, 'p29-sym');

// 2) keep +X instead → a 40-wide foot with no posts beyond… the +X half is just foot: 2·1000
await load();
await sym({ axis: 0, offset: 0, keep: 1 });
r = await info();
ok(r.watertight && near(r.volume, 2000, 0.05), `+X half mirrored: ${r.volume.toFixed(2)} mm³ (expect 2000)`);

// 3) plane offset: keep −X of a plane 10 mm left of centre → only the 10 mm post (3000), mirrored = 6000, width 20
await load();
r0 = await info();
await sym({ axis: 0, offset: -10, keep: -1 });
r = await info();
ok(near(r.volume, 6000, 0.05) && near(r.max[0] - r.min[0], 20, 1e-3), `offset plane: ${r.volume.toFixed(2)} mm³, width ${(r.max[0] - r.min[0]).toFixed(2)}`);

// 4) plane outside the object on the kept side → explained
await load();
await sym({ axis: 0, offset: -100, keep: -1 });
ok(/Nothing of the object/.test(await page.evaluate(() => window.__meshStudio.app.getState().error || '')), 'an empty kept side is explained');
await page.evaluate(() => window.__meshStudio.app.getState().dismissError());

// 5) colours survive: paint the post, symmetrize, both posts keep the colour
await load();
await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  s.setPalette('c', [...s.palette, '#ff0000']);
  const st = window.__meshStudio.scene.getState();
  const o = st.objects[0];
  const col = st.palette.length - 1;
  st.apply('paint', { objects: [{ ...o, faceColors: new Uint16Array(o.faceColors.length).fill(col) }] });
});
await sym({ axis: 0, offset: 0, keep: -1 });
const red = await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); const o = s.objects[0]; let n = 0; for (const c of o.faceColors) if (s.palette[c] === '#ff0000') n++; return n / o.faceColors.length; });
ok(red > 0.8, 'painted colour carries over to the mirrored half: ' + (red * 100).toFixed(0) + '%');

await finish(browser, problems);
