// Phase 33: per-stroke subdivision — a brush stroke on a big flat face paints the stroke's own shape, only the border
// is split, the mesh stays watertight, undo restores the coarse mesh, and switching it off keeps whole triangles.
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const info = () => page.evaluate(async () => {
  const s = window.__meshStudio.scene.getState();
  const o = s.objects[0];
  const a = await window.__meshStudio.analyze(o);
  // painted area (colour 3) on the whole object
  const p = window.__meshStudio.geo.worldPositions(o);
  let area = 0;
  for (let t = 0; t < o.faceColors.length; t++) {
    if (o.faceColors[t] !== 3) continue;
    const v = (k) => [p[t * 9 + k * 3], p[t * 9 + k * 3 + 1], p[t * 9 + k * 3 + 2]];
    const [A, B, C] = [v(0), v(1), v(2)];
    const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], w = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    area += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
  }
  return { tris: o.faceColors.length, area, watertight: a.watertight, volume: a.volume };
});

await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [40, 40, 10], 64, 0));
await settle(page);
await page.evaluate(() => window.__meshStudio.app.getState().requestCamera('top', 'selection'));
await page.getByRole('tab', { name: 'Paint' }).click();
await page.getByRole('radio', { name: /Colour 4 / }).click();
await page.locator('#pt-radius').fill('3');
await page.locator('#pt-radius').press('Enter');
ok(await page.locator('#pt-fine').isChecked(), 'fine edges is on by default');
await page.getByRole('button', { name: 'Start painting' }).click();
await page.waitForTimeout(500);
const top = await page.evaluate(() => { const b = window.__meshStudio.geo.worldBox(window.__meshStudio.scene.getState().objects[0]); return { cx: (b.min.x + b.max.x) / 2, cy: (b.min.y + b.max.y) / 2, z: b.max.z }; });
const scr = (x, y) => page.evaluate((p) => window.__meshStudio.model.viewport.project(p), [x, y, top.z]);
const before = await info();
const [x0, y0] = await scr(top.cx - 8, top.cy);
const [x1, y1] = await scr(top.cx + 8, top.cy);
await page.mouse.move(x0, y0);
await page.mouse.down();
await page.mouse.move(x1, y1, { steps: 30 });
await page.mouse.up();
await page.waitForTimeout(300);
let r = await info();
const capsule = 16 * 6 + Math.PI * 9;
ok(r.tris > before.tris && r.tris < 4000, `only the stroke border is split: ${before.tris} → ${r.tris} triangles`);
ok(r.watertight && Math.abs(r.volume - before.volume) < 1e-3, 'mesh stays watertight with the same volume');
ok(Math.abs(r.area - capsule) < capsule * 0.15, `painted area follows the stroke: ${r.area.toFixed(1)} mm² ≈ ${capsule.toFixed(1)} mm²`);
await shot(page, 'p33-fine-stroke');
await page.keyboard.press('Control+z');
await settle(page);
r = await info();
ok(r.tris === before.tris && r.area === 0, 'undo restores the coarse, unpainted mesh');

// fine edges off: whole triangles get painted (the big top face is just 2 of them)
await page.locator('#pt-fine').click();
await page.mouse.move(x0, y0);
await page.mouse.down();
await page.mouse.move(x1, y1, { steps: 30 });
await page.mouse.up();
await page.waitForTimeout(300);
r = await info();
ok(r.tris === before.tris && r.area > 700, `without fine edges whole triangles are painted: ${r.area.toFixed(0)} mm²`);

await finish(browser, problems);
