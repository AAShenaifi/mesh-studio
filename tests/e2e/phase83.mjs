// Phase 83: per-tool show / hide for the Model sidebar (saved on this device), and the "Tools & reset" dialog:
// reset tools, reset settings, and a confirmed "reset all preferences" that keeps projects.
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => { localStorage.removeItem('mesh-studio:tools'); localStorage.removeItem('mesh-studio:settings'); });
await page.reload();
await page.waitForFunction(() => window.__meshStudio);
await page.waitForSelector('[data-testid="open-tools"]');

const tab = (name) => page.click(`[role="tab"]:has-text("${name}")`);
await tab('Create');
ok(await page.isVisible('[data-panel="Lithophane maker"]'), 'Lithophane maker is shown by default');

await page.click('[data-testid="open-tools"]');
await page.waitForSelector('[data-testid="tools-dialog"]');
const count0 = await page.textContent('[data-testid="tools-count"]');
ok(/^(\d+) of \1 enabled$/.test(count0.trim()), `every tool is enabled by default (${count0})`);
ok(await page.isVisible('[data-tools-group="scene"]') && await page.isVisible('[data-tools-group="create"]'), 'tools are grouped by sidebar tab');
ok((await page.$$('[data-testid="tools-dialog"] li')).length === 0, 'groups start collapsed (no wall of switches)');
await page.click('[data-testid="tools-group-create"]');
ok((await page.$$('[data-testid="tools-dialog"] li')).length > 0, 'a group opens on click');
await page.fill('[data-testid="tools-search"]', 'litho');
ok((await page.$$('[data-testid="tools-dialog"] li')).length === 1, 'search narrows the list');
await page.click('[aria-label="Enable Lithophane maker"]');
await page.fill('[data-testid="tools-search"]', '');
await page.click('[data-tools-group="paint"] button:has-text("Disable all")');
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

ok(!(await page.isVisible('[data-panel="Lithophane maker"]')), 'a hidden tool disappears from its tab');
ok(await page.isVisible('[data-panel="Primitives"]'), 'other tools stay');
ok(!(await page.isVisible('[role="tab"]:has-text("Paint")')), 'a tab whose tools are all hidden disappears');

await page.reload();
await page.waitForFunction(() => window.__meshStudio);
await page.waitForSelector('[data-testid="open-tools"]');
await tab('Create');
ok(!(await page.isVisible('[data-panel="Lithophane maker"]')) && !(await page.isVisible('[role="tab"]:has-text("Paint")')), 'hidden tools stay hidden after a reload');

// reset tools
await page.click('[data-testid="open-tools"]');
await page.click('[data-testid="reset-tools"]');
ok(/enabled again/.test(await page.textContent('[data-testid="reset-done"]')), 'reset tools confirms');
await page.keyboard.press('Escape');
await tab('Create');
ok(await page.isVisible('[data-panel="Lithophane maker"]') && await page.isVisible('[role="tab"]:has-text("Paint")'), 'reset shows every tool again');

// reset settings
await page.evaluate(async () => { const m = await import('/src/store/useSettingsStore.ts'); m.useSettingsStore.getState().update({ gridVisible: false, units: 'in' }); });
await page.click('[data-testid="open-tools"]');
await page.click('[data-testid="reset-settings"]');
const st = await page.evaluate(async () => { const m = await import('/src/store/useSettingsStore.ts'); const s = m.useSettingsStore.getState(); return [s.gridVisible, s.units]; });
ok(st[0] === true && st[1] === 'mm', `reset settings restores the defaults (${st})`);

// reset all preferences: asks first, keeps project data
await page.evaluate(async () => {
  const t = await import('/src/store/useToolPrefs.ts');
  t.useToolPrefs.getState().setEnabled('Measure', false);
  localStorage.setItem('mesh-studio:cad-doc', '{"keep":"me"}');
});
await page.click('[data-testid="reset-prefs"]');
ok(await page.isVisible('[role="alertdialog"][aria-label="Reset all preferences?"]'), 'reset all preferences asks for confirmation');
ok((await page.evaluate(() => localStorage.getItem('mesh-studio:tools') ?? '')).includes('Measure'), 'nothing is cleared before confirming');
await Promise.all([page.waitForEvent('load'), page.click('[data-testid="reset-prefs-yes"]')]);
await page.waitForFunction(() => window.__meshStudio);
const after = await page.evaluate(() => ({ tools: localStorage.getItem('mesh-studio:tools'), cad: localStorage.getItem('mesh-studio:cad-doc') }));
ok(!(after.tools ?? '').includes('Measure'), 'tool visibility is cleared');
ok(after.cad === '{"keep":"me"}', 'project data is kept');
await page.evaluate(() => localStorage.removeItem('mesh-studio:cad-doc'));

await finish(browser, problems);
