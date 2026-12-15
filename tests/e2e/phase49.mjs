// Phase 49: Name display maker — any text with spaces, bundled / uploaded / Arabic fonts, per-letter height and colour,
// base styles, key-ring loop, live editing of the selected name.
import { launch, ok, finish, settle } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4173/';
const { browser, page, problems } = await launch(BASE_URL);
const info = () => page.evaluate(async () => {
  const ms = window.__meshStudio; const st = ms.scene.getState(); const o = st.objects[st.objects.length - 1];
  if (!o) return null;
  const a = await ms.analyze(o); const b = ms.geo.worldBox(o);
  return { n: st.objects.length, name: o.name, w: a.watertight, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z], colors: new Set(o.faceColors).size, id: o.id };
});

await page.getByRole('tab', { name: 'Create' }).click();
if (!(await page.isVisible('[data-testid="name-panel"]'))) await page.click('[data-generator="name-display"]');
await page.waitForSelector('[data-testid="name-panel"]');
ok(!(await page.$('[data-panel="Name display"]')), 'Name display lives inside Generators, not as a separate panel');

// text with spaces → one chip per character, spaces included
await page.fill('[data-testid="name-text"]', 'Ab Cd');
await page.waitForSelector('[data-testid="name-chip-4"]');
ok(await page.isDisabled('[data-testid="name-chip-2"]'), 'a space gets its own slot (and is not editable)');

// build with a plate
await page.click('[data-testid="name-add"]');
await page.waitForFunction(() => window.__meshStudio.scene.getState().objects.length === 1, null, { timeout: 60000 });
let i = await info();
ok(i.w, 'name with a plate is watertight');
ok(Math.abs(i.size[2] - 6) < 0.05, `plate 2 + letters 4 → ${i.size[2].toFixed(2)} mm tall`);
ok(i.colors >= 2, `letters and base have different colours (${i.colors})`);
ok(i.size[0] > 40 && i.size[1] > 20, `size looks right (${i.size[0].toFixed(0)} × ${i.size[1].toFixed(0)} mm)`);
ok(await page.isVisible('[data-testid="name-live"]'), 'the new name is selected for live editing');

// per-letter height and colour
await page.click('[data-testid="name-chip-0"]');
await page.locator('[data-testid="name-letter-height"] input').fill('10');
await page.locator('[data-testid="name-letter-height"] input').press('Enter');
await page.waitForFunction(() => { const st = window.__meshStudio.scene.getState(); const o = st.objects[0]; const b = window.__meshStudio.geo.worldBox(o); return Math.abs(b.max.z - b.min.z - 12) < 0.1; }, null, { timeout: 30000 });
ok(true, 'one letter extruded to 10 mm → whole name 12 mm tall, rebuilt live');
ok((await info()).n === 1, 'live edit replaces the object instead of adding one');
await page.locator('[data-testid="name-letter-editor"] input[type=color]').evaluate((el) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, '#ff0000'); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
await page.waitForFunction(() => window.__meshStudio.scene.getState().palette.includes('#ff0000'), null, { timeout: 30000 });
await page.waitForTimeout(800);
ok((await info()).colors >= 3, 'that letter has its own colour (3 colours now)');

// presets change many letters
await page.click('[data-testid="name-stair"]');
await page.waitForTimeout(1200);
const heights = await page.evaluate(() => JSON.stringify(Object.values(window.__meshStudio.scene.getState().objects[0].source.name.edits).map((e) => e.height)));
ok(JSON.parse(heights).length === 4, `Stairs sets a height for each letter (${heights})`);

// base styles + key ring
for (const [kind, label] of [['pill', 'pill'], ['contour', 'outline'], ['none', 'letters only']]) {
  await page.selectOption('[data-testid="name-base"]', kind);
  await page.waitForTimeout(1500);
  const r = await info();
  ok(r && r.n === 1 && (kind === 'none' || r.w), `${label} base builds${kind === 'none' ? '' : ' and is watertight'} (${r.size.map((v) => v.toFixed(0)).join(' × ')})`);
}
await page.selectOption('[data-testid="name-base"]', 'plate');
await page.waitForTimeout(1200);
const w0 = (await info()).size[0];
await page.selectOption('[data-testid="name-ring"]', 'left');
await page.waitForTimeout(1500);
const r2 = await info();
ok(r2.size[0] > w0 + 4 && r2.w, `key-ring loop adds width (${w0.toFixed(0)} → ${r2.size[0].toFixed(0)} mm) and stays watertight`);

// fonts: bundled switch, uploaded file, Arabic
await page.selectOption('[data-testid="name-font"]', 'lobster-regular');
await page.waitForTimeout(1500);
ok((await info()).w, 'another bundled font works');
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-testid="name-upload"]')]);
await chooser.setFiles('public/fonts/bungee-regular.ttf');
await page.waitForFunction(() => document.querySelector('[data-testid="name-font"]').value.startsWith('custom:'), null, { timeout: 15000 });
await page.waitForTimeout(1500);
ok((await info()).w, 'an uploaded font file is used');
await page.selectOption('[data-testid="name-font"]', 'cairo-bold');
await page.fill('[data-testid="name-text"]', 'محمد');
await page.waitForTimeout(2000);
const ar = await info();
ok(ar.w && ar.size[0] > 15, `Arabic text builds (${ar.size[0].toFixed(0)} mm wide)`);
await page.fill('[data-testid="name-text"]', 'Hi\nthere you');
await page.waitForTimeout(1800);
const ml = await info();
ok(ml.w && ml.size[1] > 25, `two lines work (${ml.size[1].toFixed(0)} mm tall)`);

// missing glyph warning
await page.selectOption('[data-testid="name-font"]', 'oswald-bold');
await page.fill('[data-testid="name-text"]', 'A محمد');
await page.waitForTimeout(1200);
ok(await page.locator('text=has no glyph').count() > 0, 'a font without the needed letters shows a warning');

await finish(browser, problems);
