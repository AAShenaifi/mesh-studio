// Phase 89: easier UI with icons — icon sub-tabs and tool headers in the Model sidebar, the toolbar as
// icons, "Find a tool" search (and the / shortcut), the empty-workspace start card, verb icons on
// buttons in every tab, and icons in the Slice, CAM and Studio side panels.
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const ico = (sel) => page.$$eval(`${sel} svg[data-ico]`, (n) => n.map((e) => e.getAttribute('data-ico')));

// sidebar sub-tabs and every tool header carry an icon
const tabIcons = await ico('[aria-label="Sidebar"]');
ok(tabIcons.length === 4 && !tabIcons.includes('undefined'), `sidebar tabs have icons (${tabIcons.join(', ')})`);
for (const tab of ['Scene', 'Edit', 'Paint', 'Create']) {
  await page.getByRole('tab', { name: tab, exact: true }).click();
  const missing = await page.$$eval('[data-panel] > summary', (s) => s.filter((x) => !x.querySelector('svg[data-ico]:not([data-ico="chevron"])')).map((x) => x.textContent));
  const total = await page.$$eval('[data-panel] > summary', (s) => s.length);
  ok(total > 0 && missing.length === 0, `${tab}: all ${total} tool headers have an icon${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
}
await page.getByRole('tab', { name: 'Scene', exact: true }).click();

// toolbar: no text-only buttons left in the Object / Camera / Display groups
for (const g of ['Object', 'Camera', 'Display']) {
  const bare = await page.$$eval(`[role="group"][aria-label="${g}"] button`, (b) => b.filter((x) => !x.querySelector('svg')).length);
  ok(bare === 0, `toolbar group "${g}" is all icons`);
}
ok((await ico('[data-testid="go-slice"]')).includes('print'), 'Slice button has the printer icon');

// empty workspace: start card with quick actions
ok(await page.isVisible('[data-testid="empty-state"]'), 'empty workspace shows the start card');
const actions = await page.$$eval('[data-testid="empty-state"] button', (b) => b.map((x) => !!x.querySelector('svg[data-ico]')));
ok(actions.length === 5 && actions.every(Boolean), 'start card has 5 actions, each with an icon');
await page.getByRole('button', { name: /Add a box/ }).click();
await settle(page);
ok(await page.evaluate(() => window.__meshStudio.scene.getState().objects.length === 1), '"Add a box" adds a box');
ok(!(await page.isVisible('[data-testid="empty-state"]')), 'start card hides once there is an object');
ok((await ico('[aria-label="Objects"]')).includes('shapes'), 'object list shows the object kind as an icon');

// the Add text preview ("V1") must not appear on a selected object while the tool is collapsed
await page.getByRole('tab', { name: 'Edit', exact: true }).click();
await page.waitForTimeout(600);
ok(await page.evaluate(() => window.__meshStudio.text.getState().previewOn === false && window.__meshStudio.ghost.verts === 0), 'collapsed Add text draws no sample-text preview');
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Add text', true));
await page.waitForTimeout(300);
ok(await page.evaluate(() => window.__meshStudio.text.getState().previewOn === true), 'opening Add text turns the preview on');
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Add text', false));
await page.waitForTimeout(300);
ok(await page.evaluate(() => window.__meshStudio.text.getState().previewOn === false), 'closing Add text turns the preview off again');
await page.getByRole('tab', { name: 'Scene', exact: true }).click();

// Find a tool: '/' focuses it, typing lists tools with icons, Enter opens the first one
await page.mouse.click(900, 600);
await page.keyboard.press('/');
ok(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'sidebar-search'), '"/" focuses Find a tool');
await page.keyboard.type('gear');
const hits = await page.$$eval('[aria-label="Tools found"] button', (b) => b.map((x) => x.textContent));
ok(hits.some((t) => t.includes('Generators')), `searching "gear" finds the generators (${hits.join(' | ')})`);
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
ok(await page.evaluate(() => window.__meshStudio.app.getState().sidebarTab === 'create'), 'Enter switches to the Create tab');
ok(await page.$eval('[data-panel="Generators (OpenSCAD)"]', (d) => d.open), '…and opens the Generators tool');
await page.locator('[data-testid="sidebar-search"]').fill('zzzz');
ok(await page.isVisible('text=No tool matches'), 'no match says so');
await page.locator('[data-testid="sidebar-search"]').fill('');
await page.getByTestId('sidebar-search').fill('watertight');
ok((await page.$$eval('[aria-label="Tools found"] button', (b) => b.map((x) => x.textContent))).some((t) => t.includes('Analysis')), 'keywords work ("watertight" → Analysis & repair)');
await page.keyboard.press('Escape');

// verb icons on buttons, and shape icons in the primitive picker
await page.getByRole('tab', { name: 'Create', exact: true }).click();
const prim = await ico('[data-panel="Primitives"] [role="radiogroup"]');
ok(['cube', 'cylinder', 'sphere', 'cone'].every((n) => prim.includes(n)), 'primitive picker shows shape icons');
await page.getByRole('tab', { name: 'Edit', exact: true }).click();
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); window.__meshStudio.scene.setState({ selectedIds: [s.objects[0].id] }); });
await page.waitForTimeout(200);
const cutBtn = page.getByRole('button', { name: /Start cut/ });
ok((await cutBtn.locator('svg[data-ico]').getAttribute('data-ico')) === 'scissors', '"Start cut" button gets the scissors icon from its verb');
const doubled = await page.$$eval('button', (b) => b.filter((x) => x.querySelectorAll(':scope > svg').length > 1 && !x.closest('[data-testid="viewcube"]')).length);
ok(doubled === 0, 'no button shows two icons');
await shot(page, 'phase86-model');

// align buttons are icon buttons with the same names
await page.getByRole('tab', { name: 'Scene', exact: true }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Arrange / align', true));
await page.waitForTimeout(200);
ok((await page.getByRole('button', { name: 'Align Centre X' }).locator('svg[data-ico]').getAttribute('data-ico')) === 'alignxmid', 'Align Centre X has its icon');

// Slice: view tabs, section headings and setting groups have icons
await page.click('[data-workspace="slice"]');
await page.waitForSelector('[data-testid="slice-side"]', { timeout: 30000 });
ok((await ico('[data-testid="slice-topbar"] [role="tablist"]')).length === 3, 'Prepare / Preview / G-code Viewer have icons');
ok((await ico('[data-testid="slice-side"] h3')).length >= 4, 'Slice section headings have icons');
const groups = await page.$$eval('[aria-label="Setting groups"] [role="tab"]', (b) => b.map((x) => !!x.querySelector('svg[data-ico]')));
ok(groups.length === 9 && groups.every(Boolean), 'all 9 setting groups have icons');
await page.getByRole('tab', { name: 'Cooling' }).click();
ok(await page.getByRole('tab', { name: 'Cooling' }).getAttribute('aria-selected') === 'true', 'setting group tabs still switch');
ok((await ico('[data-testid="slice-button"]')).includes('print'), 'Slice plate button has the printer icon');
await shot(page, 'phase86-slice');

// CAM and Studio headers
await page.click('[data-workspace="cam"]');
await page.waitForSelector('[data-testid="cam-sec-part"]', { timeout: 30000 });
for (const s of ['part', 'setup', 'tools', 'ops', 'output']) ok((await ico(`[data-testid="cam-sec-${s}"] > div button`)).length >= 2, `CAM section "${s}" has an icon`);
await page.click('[data-workspace="studio"]');
await page.waitForSelector('[data-testid="studio-header"]', { timeout: 30000 });
for (const s of ['wire', 'solid', 'material', 'rendered']) ok((await ico(`[data-testid="shading-${s}"]`)).includes(`shade${s}`), `Studio shading "${s}" is an icon`);
const over = await page.$eval('[data-testid="studio-header"]', (e) => e.scrollWidth - e.clientWidth);
ok(over <= 1, `Studio header fits at 1440 px (overflow ${over}px)`);
ok((await ico('[data-testid="studio-properties"] h3')).length >= 1, 'Studio panel headings have icons');

await finish(browser, problems);
