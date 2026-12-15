// Phase 25: fit / tolerance — holes grow, pegs shrink (base untouched), faces move in, negative clearance tightens, clicking picks.
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const near = (a, b, e) => Math.abs(a - b) <= e;
const prim = async (kind, size) => { await page.evaluate(({ kind, size }) => window.__meshStudio.tools.addPrimitive(kind, size, 64, 0), { kind, size }); await settle(page); };
const info = () => page.evaluate(async () => {
  const s = window.__meshStudio.scene.getState();
  const o = s.objects.find((x) => x.id === s.selectedIds[0]) ?? s.objects.at(-1);
  const a = await window.__meshStudio.analyze(o);
  const b = window.__meshStudio.geo.worldBox(o);
  return { volume: a.volume, watertight: a.watertight, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z] };
});
const clearScene = () => page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
/** Builds a pick on the curved wall whose axis passes through (ax, ay) with radius ≈ r, or on the face with normal n. */
const pickOn = (q) => page.evaluate((q) => {
  const ms = window.__meshStudio;
  const s = ms.scene.getState();
  const o = s.objects.find((x) => x.id === s.selectedIds[0]);
  const p = ms.geo.worldPositions(o);
  for (let t = 0; t < p.length / 9; t++) {
    const v = (k) => [p[t * 9 + k * 3], p[t * 9 + k * 3 + 1], p[t * 9 + k * 3 + 2]];
    const [a, b, c] = [v(0), v(1), v(2)];
    const cen = [0, 1, 2].map((i) => (a[i] + b[i] + c[i]) / 3);
    const e1 = [0, 1, 2].map((i) => b[i] - a[i]), e2 = [0, 1, 2].map((i) => c[i] - a[i]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const l = Math.hypot(...n);
    const nu = n.map((x) => x / l);
    let hit = false;
    if (q.n) hit = nu.every((x, i) => Math.abs(x - q.n[i]) < 1e-3);
    else hit = Math.abs(nu[2]) < 0.01 && Math.abs(Math.hypot(cen[0] - q.ax, cen[1] - q.ay) - q.r) < q.r * 0.05;
    if (!hit) continue;
    const V = ms.geo.worldBox(o).min.constructor;
    const point = new V(...cen);
    const f = ms.measure.pickFeature(o, t, point, { limit: 0.01, snapPoints: false, onlyPlane: !!q.n });
    const pick = ms.model.fitPickFrom(o, f, new V(...nu), point);
    if (!pick) continue;
    ms.model.fit.getState().set({ picks: [pick] });
    return pick.label + ' ' + pick.pick.type;
  }
  return null;
}, q);
const apply = async (c) => { await page.evaluate((c) => { window.__meshStudio.model.fit.getState().set({ clearance: c }); return window.__meshStudio.model.applyFit(); }, c); await settle(page); };

// 1) box with a Ø8 through hole → clearance 0.2 makes it Ø8.4
const holeBox = async () => {
  await clearScene();
  await prim('box', [30, 20, 10]);
  await prim('cylinder', [8, 8, 30]);
  await page.evaluate(() => {
    const s = window.__meshStudio.scene.getState();
    const [box, cyl] = s.objects;
    s.apply('place', { objects: [box, { ...cyl, position: [box.position[0] + 5, box.position[1], box.position[2]] }], selectedIds: [box.id, cyl.id] });
  });
  await page.evaluate(() => window.__meshStudio.tools.runBoolean('subtract', false));
  await settle(page);
  return page.evaluate(() => { const b = window.__meshStudio.geo.worldBox(window.__meshStudio.scene.getState().objects[0]); return [(b.min.x + b.max.x) / 2 + 5, (b.min.y + b.max.y) / 2]; });
};
let [hx, hy] = await holeBox();
let v0 = (await info()).volume;
const label = await pickOn({ ax: hx, ay: hy, r: 4 });
ok(/Hole Ø8\.\d+ mm hole/.test(label || ''), 'the hole wall is recognised as a hole: ' + label);
await apply(0.2);
let r = await info();
ok(r.watertight && near(v0 - r.volume, 52.0, 0.8), `hole Ø8 → Ø8.4 removes ≈ 52 mm³: ${(v0 - r.volume).toFixed(2)}`);
const again = await pickOn({ ax: hx, ay: hy, r: 4.2 });
ok(/Ø8\.(39|4)/.test(again || ''), 'the new hole measures Ø8.4: ' + again);
ok(near(r.size[2], 10, 0.001), 'through hole: the box height is unchanged');
await shot(page, 'p25-hole');

// 2) negative clearance tightens the hole: Ø8 → Ø7.6
[hx, hy] = await holeBox();
v0 = (await info()).volume;
await pickOn({ ax: hx, ay: hy, r: 4 });
await apply(-0.2);
r = await info();
ok(r.watertight && near(r.volume - v0, 48.5, 1.2), `hole Ø8 → Ø7.6 adds ≈ 48.5 mm³: ${(r.volume - v0).toFixed(2)}`);

// 3) peg Ø6 on a plate: clearance 0.2 → Ø5.6, the plate itself is not grooved
await clearScene();
await prim('box', [30, 20, 4]);
await prim('cylinder', [6, 6, 10]);
await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const [box, cyl] = s.objects;
  s.apply('place', { objects: [box, { ...cyl, position: [box.position[0], box.position[1], 4 + 5 - 0.001] }], selectedIds: [box.id, cyl.id] });
});
await page.evaluate(() => window.__meshStudio.tools.runBoolean('union', false));
await settle(page);
const [px, py] = await page.evaluate(() => { const b = window.__meshStudio.geo.worldBox(window.__meshStudio.scene.getState().objects[0]); return [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2]; });
v0 = (await info()).volume;
const pegLabel = await pickOn({ ax: px, ay: py, r: 3 });
ok(/peg$/.test(pegLabel || ''), 'the peg wall is recognised as a peg: ' + pegLabel);
await apply(0.2);
r = await info();
ok(r.watertight && near(v0 - r.volume, 36.2, 0.7), `peg Ø6 → Ø5.6 removes ≈ 36.2 mm³ (no groove in the plate): ${(v0 - r.volume).toFixed(2)}`);
await shot(page, 'p25-peg');

// 4) flat face: top of a box moves in 0.5 mm
await clearScene();
await prim('box', [30, 20, 10]);
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.select([s.objects[0].id]); });
await pickOn({ n: [0, 0, 1] });
await apply(0.5);
r = await info();
ok(r.watertight && near(r.size[2], 9.5, 0.001) && near(r.volume, 5700, 0.05), `top face moved in 0.5 mm: height ${r.size[2].toFixed(3)}, ${r.volume.toFixed(2)} mm³`);

// 5) UI: click the top face in the viewport while picking
await page.keyboard.press('Control+z');
await settle(page);
await page.getByRole('tab', { name: 'Edit' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Fit / tolerance', true));
const panel = page.locator('[data-panel="Fit / tolerance"]');
await page.locator('#fit-c').fill('0.2');
await page.locator('#fit-c').press('Enter');
await panel.getByRole('button', { name: 'Pick holes, pegs or faces' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().requestCamera('iso', 'selection'));
await page.waitForTimeout(700);
const top = await page.evaluate(() => { const b = window.__meshStudio.geo.worldBox(window.__meshStudio.scene.getState().objects[0]); return [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, b.max.z]; });
const [x, y] = await page.evaluate((p) => window.__meshStudio.model.viewport.project(p), top);
await page.mouse.click(x, y);
await page.waitForTimeout(200);
ok(/Face 600\.0 mm².*in 0\.2 mm/s.test(await page.getByTestId('fit-picks').innerText()), 'clicking the top face lists it: ' + (await page.getByTestId('fit-picks').innerText()).replace(/\s+/g, ' '));
await panel.getByRole('button', { name: 'Apply clearance' }).click();
await settle(page);
r = await info();
ok(near(r.size[2], 9.8, 0.001), 'Apply from the panel moves the face by the default 0.2 mm: ' + r.size[2].toFixed(3));

await finish(browser, problems);
