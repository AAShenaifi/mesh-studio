// Phase 43: the redesigned UI — one icon family (no emoji/text glyph icons in the toolbars), the
// Onshape-style CAD tab (grouped toolbar, origin + planes, rollback bar, parts list, view cube,
// document tabs) and the Studio shelf/timeline icons.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => localStorage.removeItem('mesh-studio:cad-doc'));
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-toolbar"]', { timeout: 30000 });
await page.waitForTimeout(800);
await page.evaluate(async () => { window.__cad = await window.__meshStudio.cad(); });

const icons = await page.$$eval('[data-testid="cad-toolbar"] svg[data-ico]', (n) => n.length);
ok(icons >= 27, `CAD toolbar draws ${icons} SVG icons`);
const glyphs = await page.$eval('[data-testid="cad-toolbar"]', (el) => /[✎⬆⬇⟳🔩◜◸⊙⋯✲⫴▱▣⌭●▲◎↶↷⬙▯▭]/.test(el.textContent));
ok(!glyphs, 'no text-glyph icons left in the CAD toolbar');
for (const g of ['Sketch', 'Boss / Cut', 'Modify', 'Pattern / Reference', 'Primitives', 'History', 'View']) ok(await page.isVisible(`[role="group"][aria-label="${g}"]`), `toolbar group "${g}"`);

// origin + planes
await page.click('text=Origin');
ok((await page.$$('[data-plane]')).length === 3, 'Origin expands to Top / Front / Right planes');

// view cube
ok(await page.isVisible('[data-testid="viewcube"]'), 'view cube is shown');
const dir = () => page.evaluate(() => { const s = window.__cad.useCadStore.getState(); return s.view; });
for (const f of ['front', 'right', 'top', 'back', 'left', 'bottom']) {
  await page.$eval(`[data-viewcube-face="${f}"]`, (b) => b.click());
  ok((await dir()) === f, `view cube face "${f}" aims the camera`);
}
await page.click('[data-testid="viewcube-home"]');
ok((await dir()) === 'iso', 'view cube home returns to isometric');
const tf1 = await page.$eval('#viewcube-inner', (e) => e.style.transform);
ok(/^matrix3d\(/.test(tf1), 'view cube follows the camera (matrix3d transform)');

// feature + rollback bar
await page.evaluate(async () => {
  const s = window.__cad.useCadStore.getState();
  s.setDoc('t', { ...s.doc, features: [
    { id: 'sk1', type: 'sketch', name: 'Sketch 1', plane: { kind: 'std', name: 'XY' }, entities: [{ id: 'e1', type: 'rect', p1: [-10, -10], p2: [10, 10] }].slice(0, 0), constraints: [] },
    { id: 'b1', type: 'primitive', name: 'Box 1', shape: 'box', a: '20', b: '20', c: '20', position: ['0', '0', '0'], mode: 'new' },
    { id: 'b2', type: 'primitive', name: 'Box 2', shape: 'box', a: '10', b: '10', c: '30', position: ['30', '0', '0'], mode: 'new' },
  ] });
});
await page.waitForFunction(() => window.__cad.useCadStore.getState().build?.bodies.length >= 1, null, { timeout: 90000 });
ok(await page.isVisible('[data-testid="rollback-bar"]'), 'rollback bar is visible at the end of the list');
ok((await page.$$('[data-feature]')).length === 3, 'three features listed');
ok(await page.isVisible('[data-testid="parts-list"]'), 'Parts list shows the solids');
// roll back: click the gap after the first box
const gaps = await page.$$('[title="Roll back to here"]');
await gaps[1].click();
const rb = await page.evaluate(() => window.__cad.useCadStore.getState().doc.rollback);
ok(rb !== undefined && rb < 3, `clicking a gap rolls the model back (rollback = ${rb})`);
await page.click('text=Rolled back');
ok((await page.evaluate(() => window.__cad.useCadStore.getState().doc.rollback)) === undefined, 'roll forward restores all features');

// sketch mode through the Top plane row
await page.click('[data-plane="XY"]');
await page.waitForSelector('[data-testid="sketch-toolbar"]');
const sk = await page.$$eval('[data-testid="sketch-toolbar"] svg[data-ico]', (n) => n.length);
ok(sk >= 28, `sketch toolbar draws ${sk} SVG icons (tools + constraints)`);
ok(!(await page.$eval('[data-testid="sketch-toolbar"]', (el) => /[↖╱▭⊡◯⌒⬡⊂•✂↔╮∥⊥⇹⚓🗑↶↷]/.test(el.textContent))), 'no text-glyph icons in the sketch toolbar');
await shot(page, 'p43-sketch');
await page.click('text=Cancel');
await page.waitForSelector('[data-testid="cad-toolbar"]');

// document tabs
ok(await page.isVisible('[data-testid="cad-doc-tabs"]'), 'document tabs (Part Studio / Assembly / Print)');

// Studio shelf + timeline
await page.click('[data-workspace="studio"]');
await page.waitForSelector('[data-testid="studio-tools"]');
const sIcons = await page.$$eval('[data-testid="studio-tools"] svg[data-ico]', (n) => n.length);
ok(sIcons >= 8, `Studio shelf draws ${sIcons} SVG icons`);
ok(!(await page.$eval('[data-testid="studio-tools"]', (el) => /[✥⟳⤡⬆▣◢⊟▦⬠⟲✕●⌭◎▱⧉]/.test(el.textContent))), 'no text-glyph icons in the Studio shelf');
ok((await page.$$eval('[data-testid="timeline"] svg[data-ico]', (n) => n.length)) >= 6, 'timeline transport uses SVG icons');
ok((await page.$$eval('[data-testid="workspaces"] svg[data-ico]', (n) => n.length)) === 5, 'workspace tabs have icons (Model/Studio/CAD/Slice/CAM)');
await shot(page, 'p43-studio');

await finish(browser, problems);
