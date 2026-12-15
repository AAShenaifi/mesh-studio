// Phase 87: Name display lives inside the Generators panel (a tile, not its own panel) and has script-sign
// presets (thick joined letters) with a Boldness setting.
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.getByRole('tab', { name: 'Create' }).click();
ok(!(await page.$('[data-panel="Name display"]')), 'there is no separate Name display panel');
ok(await page.isVisible('[data-generator="name-display"]'), 'a Name display tile is in the generator library');
await page.click('[data-generator="name-display"]');
await page.waitForSelector('[data-testid="name-panel"]');
ok(await page.isVisible('[data-testid="name-back"]'), 'it opens inside the Generators panel with a way back');
await page.click('[data-testid="name-back"]');
ok(await page.isVisible('[data-generator="name-display"]') && !(await page.isVisible('[data-testid="name-panel"]')), 'back returns to the generator list');
await page.click('[data-generator="name-display"]');
await page.waitForSelector('[data-testid="name-panel"]');

const info = () => page.evaluate(async () => {
  const ms = window.__meshStudio; const st = ms.scene.getState(); const o = st.objects[st.objects.length - 1];
  const a = await ms.analyze(o); const b = ms.geo.worldBox(o); const p = ms.geo.worldPositions(o);
  let minZ = Infinity, minX = Infinity, maxX = -Infinity;
  for (let i = 0; i < p.length; i += 3) minZ = Math.min(minZ, p[i + 2]);
  for (let i = 0; i < p.length; i += 3) if (p[i + 2] - minZ < 0.05) { minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]); }
  return { n: st.objects.length, w: a.watertight, comps: a.components, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z], minZ, flatSpan: maxX - minX };
});
await page.fill('[data-testid="name-text"]', 'Charlotte');
await page.click('[data-preset="script"]');
await page.waitForTimeout(300);
ok((await page.inputValue('[data-testid="name-grow"] input')) === '0.9', 'the Script sign preset sets Boldness');
ok((await page.inputValue('[data-testid="name-font"]')) === 'lobster-regular', 'and a script font');
await page.click('[data-testid="name-add"]');
await page.waitForFunction(() => window.__meshStudio.scene.getState().objects.length === 1, null, { timeout: 60000 });
const a = await info();
ok(a.w, 'the script sign is one watertight piece');
ok(a.size[1] > 9.9 && a.size[1] < 10.1, `10 mm deep (${a.size[1].toFixed(2)})`);
ok(a.size[0] > 100 && a.size[2] > 25, `a big, chunky sign (${a.size[0].toFixed(0)} wide × ${a.size[2].toFixed(0)} tall mm)`);
ok(Math.abs(a.minZ) < 0.01, 'it stands upright with its bottom on the desk (z = 0)');
ok(a.flatSpan > a.size[0] * 0.98, `the bottom is flat across the whole width (${a.flatSpan.toFixed(0)} of ${a.size[0].toFixed(0)} mm touches the desk)`);
ok(a.comps === 1, 'the joined script and foot are one piece');

// the foot can be removed and the sign laid flat again
ok(await page.isVisible('[data-testid="name-foot"]'), 'a Flat foot setting appears while standing');
await page.getByRole('switch', { name: 'Stand upright' }).click();
await page.waitForFunction(() => { const ms = window.__meshStudio; const b = ms.geo.worldBox(ms.scene.getState().objects[0]); return b.max.y - b.min.y > 30; }, null, { timeout: 30000 });
ok(!(await page.isVisible('[data-testid="name-foot"]')), 'switching Stand upright off lays it flat again (no foot setting)');
await page.getByRole('switch', { name: 'Stand upright' }).click();
await page.waitForFunction(() => { const ms = window.__meshStudio; const b = ms.geo.worldBox(ms.scene.getState().objects[0]); return b.max.y - b.min.y < 11; }, null, { timeout: 30000 });

// Boldness thickens the letters live
await page.locator('[data-testid="name-grow"] input').fill('2');
await page.locator('[data-testid="name-grow"] input').press('Enter');
await page.waitForFunction((w) => { const ms = window.__meshStudio; const o = ms.scene.getState().objects[0]; const b = ms.geo.worldBox(o); return b.max.x - b.min.x > w + 1; }, a.size[0], { timeout: 30000 });
ok((await info()).n === 1, 'raising Boldness rebuilds the same object and makes it wider');
await page.locator('[data-testid="name-grow"] input').fill('0');
await page.locator('[data-testid="name-grow"] input').press('Enter');
await page.waitForTimeout(1500);

// selecting the name again brings its editor up inside Generators
await page.click('[data-testid="name-back"]');
await page.evaluate(() => window.__meshStudio.scene.setState({ selectedIds: [] }));
await page.waitForTimeout(300);
await page.evaluate(() => { const ms = window.__meshStudio; ms.scene.setState({ selectedIds: [ms.scene.getState().objects[0].id] }); });
await page.waitForSelector('[data-testid="name-panel"]', { timeout: 5000 });
ok(true, 'selecting a name object reopens its editor inside Generators');

await finish(browser, problems);
