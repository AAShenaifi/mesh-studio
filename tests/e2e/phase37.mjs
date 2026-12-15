// Phase 37: new makers — switch clicker, keycaps, QR codes (computed in the page), bento tray, photo frame,
// dice, ornament, vase, lantern, swatch, fit test, hinge, ring — all render as closed solids; the clicker's
// switch hole and keycap socket have the right sizes; a QR code grows with its text; curved and cylinder
// lithophanes come out of the image dialog watertight.
import { launch, ok, finish, settle, drop, objectSize, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);

const NEW = ['switch-clicker', 'custom-keycap', 'qr-code', 'bento-tray', 'photo-frame', 'dice-set', 'spin-ornament', 'vase', 'lantern', 'filament-swatch', 'fit-test', 'print-hinge', 'text-ring'];
const render = (id, values = {}) => page.evaluate(async ({ id, values }) => {
  const ms = window.__meshStudio;
  const g = ms.generators.list.find((x) => x.id === id);
  if (!g) return { missing: true };
  const o = await ms.generators.codeWith(g.name, g.scad, values);
  ms.scene.setState({ objects: [o], selectedIds: [o.id], past: [], future: [] });
  const a = await ms.analyze(o);
  const b = ms.geo.worldBox(o);
  return { watertight: a.watertight, tris: o.faceColors.length, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z], info: o.source.info ?? [] };
}, { id, values });

for (const id of NEW) {
  const r = await render(id);
  ok(!r.missing && r.watertight && r.tris > 10, `${id}: closed solid (${r.tris} triangles, ${r.size?.map((x) => x.toFixed(1)).join(' × ')} mm)`);
}

// clicker: plate hole 14.0 + 0.1 mm for MX, 13.8 + 0.1 for Choc; four keys make four caps
const holeWidth = (values) => page.evaluate(async (values) => {
  const ms = window.__meshStudio;
  const g = ms.generators.list.find((x) => x.id === 'switch-clicker');
  // body only, sliced through the plate: the hole is the gap in the middle of the slice
  const o = await ms.generators.codeWith('clicker', g.scad + '\n', { ...values, caps: false, ring: 'none' });
  const p = ms.geo.worldPositions(o);
  const b = ms.geo.worldBox(o);
  const zPlate = b.min.z + (values.switch_type === 'choc' ? 1.2 + 5.6 : 1.2 + 7.4) + 0.5;
  const cy = (b.min.y + b.max.y) / 2, cx = (b.min.x + b.max.x) / 2;
  // walk along x on the centre line at plate height: find the faces of the hole nearest the centre
  let left = -Infinity, right = Infinity;
  for (let i = 0; i < p.length; i += 9) {
    const xs = [p[i], p[i + 3], p[i + 6]], ys = [p[i + 1], p[i + 4], p[i + 7]], zs = [p[i + 2], p[i + 5], p[i + 8]];
    if (Math.max(...xs) - Math.min(...xs) > 1e-4) continue; // walls facing x only
    if (Math.min(...zs) > zPlate || Math.max(...zs) < zPlate || Math.min(...ys) > cy || Math.max(...ys) < cy) continue;
    const x = xs[0] - cx;
    if (x < 0 && x > left) left = x;
    if (x > 0 && x < right) right = x;
  }
  return right - left;
}, values);
let w = await holeWidth({ switch_type: 'mx' });
ok(Math.abs(w - 14.1) < 0.02, `MX plate hole is 14.1 mm (14.0 + 0.1 fit): ${w.toFixed(3)}`);
w = await holeWidth({ switch_type: 'choc' });
ok(Math.abs(w - 13.9) < 0.02, `Choc plate hole is 13.9 mm: ${w.toFixed(3)}`);
let r = await render('switch-clicker', { keys_x: 2, keys_y: 2, icon: 'heart' });
ok(r.watertight && r.info.some((s) => /43\.1 × 43\.1/.test(s)), '2 × 2 clicker body is 43.1 mm square: ' + r.info[0]);
await page.evaluate(() => window.__meshStudio.app.getState().requestCamera('iso', 'all'));
await page.waitForTimeout(600);
await shot(page, 'p37-clicker-2x2');

// QR: the code is computed in the page; longer text → more squares
r = await render('qr-code', { qr_text: 'hi' });
const small = r.info.find((s) => /QR version/.test(s));
r = await render('qr-code', { qr_text: 'https://makerworld.com/en/models/2423745-pocket-1-key-mechanical-fidget-keychain' });
const big = r.info.find((s) => /QR version/.test(s));
ok(/version 1 \(21/.test(small) && /version [4-6] /.test(big), `QR grows with the text: "${small}" → "${big}"`);
await page.evaluate(() => window.__meshStudio.app.getState().requestCamera('top', 'all'));
await page.waitForTimeout(600);
await shot(page, 'p37-qr');

// lithophane shapes from the image dialog
const lith = async (shape) => {
  await page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
  await drop(page, ['gradient.png']);
  await page.waitForSelector('[data-testid=image-overlay][data-selected]:not([data-selected=""])');
  await page.getByRole('dialog').getByRole('radio', { name: 'Relief' }).click();
  await page.getByRole('dialog').getByRole('radio', { name: shape }).click();
  await page.locator('#ii-width').fill('120');
  await page.locator('#ii-width').press('Enter');
  await page.waitForTimeout(400);
  await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
  await page.waitForFunction(() => !window.__meshStudio.imageImport.getState().open, null, { timeout: 60000 });
  await settle(page);
  const a = await page.evaluate(async () => { const o = window.__meshStudio.scene.getState().objects[0]; return window.__meshStudio.analyze(o); });
  return { a, sz: await objectSize(page) };
};
let L = await lith('Cylinder');
ok(L.a.watertight && L.a.genus === 1 && Math.abs(L.sz[0] - L.sz[1]) < 0.5 && Math.abs(L.sz[0] - 2 * (120 / (2 * Math.PI) + 3.6)) < 0.6, `cylinder lithophane: closed tube, Ø ${L.sz[0].toFixed(1)} mm for a 120 mm wide image (base 0.6 + relief 3 mm)`);
await page.evaluate(() => window.__meshStudio.app.getState().requestCamera('iso', 'all'));
await page.waitForTimeout(600);
await shot(page, 'p37-lithophane-cylinder');
L = await lith('Curved');
ok(L.a.watertight && L.a.genus === 0 && L.sz[2] > 50, `curved lithophane: closed, standing ${L.sz[2].toFixed(1)} mm tall`);

await finish(browser, problems);
