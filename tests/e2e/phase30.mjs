// Phase 30: boolean live preview — result volume before applying, updates when objects move, matches the applied result.
import { launch, ok, finish, settle, shot, sceneState } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const prim = async () => { await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [20, 20, 20], 64, 0)); await settle(page); };
await prim();
await prim();
await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const [a, b] = s.objects;
  s.apply('place', { objects: [a, { ...b, position: [a.position[0] + 10, a.position[1], a.position[2]] }], selectedIds: [a.id, b.id] });
});
await page.getByRole('tab', { name: 'Edit' }).click();
const panel = page.getByTestId('bool-preview');
const status = async () => { await page.evaluate(() => window.__meshStudio.model.previewSettled()); await page.waitForTimeout(100); return page.getByTestId('bool-preview-status').innerText(); };
const past0 = (await sceneState(page)).past;

await panel.getByRole('radio', { name: 'Subtract' }).click();
ok(/Result \(green\): 4\.000 cm³/.test(await status()), 'subtract preview: ' + (await status()));
const s1 = await sceneState(page);
ok(s1.objects.length === 2 && s1.past === past0, 'previewing changes nothing in the scene or history');
await shot(page, 'p30-preview-subtract');
await panel.getByRole('radio', { name: 'Union' }).click();
ok(/12\.000 cm³/.test(await status()), 'union preview: ' + (await status()));
await panel.getByRole('radio', { name: 'Intersect' }).click();
ok(/4\.000 cm³/.test(await status()), 'intersect preview: ' + (await status()));

// moving the tool updates the preview
await panel.getByRole('radio', { name: 'Subtract' }).click();
await status();
await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const [a, b] = s.objects;
  s.apply('move', { objects: [a, { ...b, position: [a.position[0] + 15, a.position[1], a.position[2]] }] });
});
ok(/6\.000 cm³/.test(await status()), 'preview follows the moved tool: ' + (await status()));
ok(await page.evaluate(() => !!window.__meshStudio.model.boolPreview.getState().result), 'a preview shape is ready to draw');

// applying gives exactly the previewed volume
await page.locator('[data-testid=boolean-panel]').getByRole('button', { name: 'Subtract', exact: true }).click();
await settle(page);
const v = await page.evaluate(async () => (await window.__meshStudio.analyze(window.__meshStudio.scene.getState().objects[0])).volume);
ok(Math.abs(v - 6000) < 0.01, 'applied subtract equals the preview: ' + v.toFixed(2));
ok(!(await page.getByTestId('bool-preview').count()), 'preview controls go away with one object selected');

// no overlap: the preview says why
await prim();
await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const [a, b] = s.objects;
  s.apply('far', { objects: [a, { ...b, position: [a.position[0] + 100, a.position[1], a.position[2]] }], selectedIds: [a.id, b.id] });
});
await page.getByTestId('bool-preview').getByRole('radio', { name: 'Intersect' }).click();
ok(/do not overlap/.test(await status()), 'non-overlapping intersect is explained in the preview: ' + (await status()));
await page.getByTestId('bool-preview').getByRole('radio', { name: 'Off' }).click();
ok(await page.evaluate(() => !window.__meshStudio.model.boolPreview.getState().result), 'Off removes the preview');

await finish(browser, problems);
