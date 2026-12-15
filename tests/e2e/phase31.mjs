// Phase 31: text extras — outline-only letters, curved (arc) baseline, saved presets that survive a reload.
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const vol = () => page.evaluate(async () => {
  const o = window.__meshStudio.scene.getState().objects[0];
  const a = await window.__meshStudio.analyze(o);
  return { volume: a.volume, watertight: a.watertight };
});
const shapeSize = (patch) => page.evaluate(async (patch) => {
  const s = { ...window.__meshStudio.text.getState(), ...patch };
  const m = await window.__meshStudio.textShape(s);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < m.positions.length; i += 3) { x0 = Math.min(x0, m.positions[i]); x1 = Math.max(x1, m.positions[i]); y0 = Math.min(y0, m.positions[i + 1]); y1 = Math.max(y1, m.positions[i + 1]); }
  return [x1 - x0, y1 - y0];
}, patch);

await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [80, 30, 10], 64, 0));
await settle(page);
await page.getByRole('tab', { name: 'Edit' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Add text', true));
const panel = page.getByTestId('text-panel');
await page.getByLabel('Text', { exact: true }).fill('ABC');
await page.locator('#tx-size').fill('10');
await page.locator('#tx-size').press('Enter');
const v0 = (await vol()).volume;

// 1) filled engrave (reference)
await page.getByTestId('text-apply').click();
await settle(page, 120000);
const filled = v0 - (await vol()).volume;
ok(filled > 30, 'filled letters engraved: ' + filled.toFixed(1) + ' mm³');
await page.keyboard.press('Control+z');
await settle(page);

// 2) outline only removes less, stays watertight
await panel.getByRole('radio', { name: 'Outline' }).click();
await page.locator('#tx-outline').fill('0.5');
await page.locator('#tx-outline').press('Enter');
await page.getByTestId('text-apply').click();
await settle(page, 120000);
let r = await vol();
const outl = v0 - r.volume;
ok(r.watertight && outl > 5 && outl < filled * 0.9, `outline letters: ${outl.toFixed(1)} mm³ removed (filled ${filled.toFixed(1)})`);
await shot(page, 'p31-outline');
await page.keyboard.press('Control+z');
await settle(page);
await panel.getByRole('radio', { name: 'Filled' }).click();

// 3) arc: the text shape bends (taller box, a little narrower), engraving stays watertight and close in volume
const straight = await shapeSize({ text: 'CURVED TEXT', size: 6, arc: 0, outline: 0, source: 'text' });
const bent = await shapeSize({ text: 'CURVED TEXT', size: 6, arc: 25, outline: 0, source: 'text' });
const smile = await shapeSize({ text: 'CURVED TEXT', size: 6, arc: -25, outline: 0, source: 'text' });
ok(bent[1] > straight[1] + 3 && bent[0] < straight[0], `arc +25 bends the line: ${straight.map((v) => v.toFixed(1))} → ${bent.map((v) => v.toFixed(1))}`);
ok(smile[1] > straight[1] + 3, 'arc −25 bends the other way: ' + smile.map((v) => v.toFixed(1)));
await page.getByLabel('Text', { exact: true }).fill('CURVED TEXT');
await page.locator('#tx-size').fill('6');
await page.locator('#tx-size').press('Enter');
await page.locator('#tx-arc').fill('25');
await page.locator('#tx-arc').press('Enter');
await page.getByTestId('text-apply').click();
await settle(page, 120000);
r = await vol();
ok(r.watertight && v0 - r.volume > 10, `curved text engraved, watertight: ${(v0 - r.volume).toFixed(1)} mm³`);
await shot(page, 'p31-arc');

// 4) presets: save, change, load, survive a reload
await page.getByLabel('Preset name').fill('Curved stamp');
await page.getByTestId('text-presets').getByRole('button', { name: 'Save' }).click();
await page.getByLabel('Text', { exact: true }).fill('OTHER');
await page.locator('#tx-arc').fill('0');
await page.locator('#tx-arc').press('Enter');
await page.getByTestId('text-presets').getByRole('button', { name: 'Load' }).click();
await page.waitForTimeout(200);
let t = await page.evaluate(() => { const s = window.__meshStudio.text.getState(); return [s.text, s.arc, s.size]; });
ok(t[0] === 'CURVED TEXT' && t[1] === 25 && t[2] === 6, 'loading the preset brings text, arc and size back: ' + t.join(', '));
await page.evaluate(() => window.__meshStudio.project.flush());
await page.reload();
await page.waitForFunction(() => window.__meshStudio && window.__meshStudio.project.store.getState().ready);
await settle(page);
await page.getByRole('tab', { name: 'Edit' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Add text', true));
ok(/Curved stamp/.test(await page.getByTestId('text-presets').innerText()), 'presets survive a reload');

await finish(browser, problems);
