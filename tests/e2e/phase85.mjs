// Phase 85: Onshape-style sketch dimensions — extension / dimension / leader lines with arrows, labels
// that can be dragged anywhere (the position is saved and follows the geometry), hover shows what a
// dimension measures, and a right-click menu (edit, reset position, delete).
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => localStorage.removeItem('mesh-studio:cad-doc'));
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-sketch"]', { timeout: 30000 });
await page.waitForTimeout(800);
await page.evaluate(async () => { window.__cad = await window.__meshStudio.cad(); });
await page.click('[data-testid="cad-sketch"]');
const box = await page.locator('[data-testid="cad-canvas"]').boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
await page.evaluate(() => window.__cad.useCadStore.getState().aim('top'));
await page.waitForTimeout(1200);
await page.mouse.click(cx + 30, cy + 30);
if (!(await page.waitForSelector('[data-testid="sketch-toolbar"]', { timeout: 4000 }).catch(() => null))) await page.mouse.click(cx + 30, cy + 30);
await page.waitForSelector('[data-testid="sketch-toolbar"]', { timeout: 8000 });
await page.waitForTimeout(400);

await page.click('[data-testid="tool-rect"]');
await page.mouse.click(cx - 200, cy - 100);
await page.mouse.move(cx + 200, cy + 100);
await page.mouse.click(cx + 200, cy + 100);
await page.click('[data-testid="tool-circle"]');
await page.mouse.click(cx - 80, cy);
await page.mouse.move(cx - 30, cy);
await page.mouse.click(cx - 30, cy);
await page.evaluate(() => {
  const c = window.__cad, s = c.sketch.activeSketch();
  const lines = s.entities.filter((e) => e.t === 'line');
  c.sketch.addDimension('distance', [lines[0].id], '50');
  c.sketch.addDimension('diameter', [s.entities.find((e) => e.t === 'circle').id], '12');
});
await page.click('[data-testid="tool-select"]');
await page.waitForTimeout(500);

const labels = () => page.$$eval('[data-dim]', (els) => els.map((e) => { const b = e.getBoundingClientRect(); return { id: e.dataset.dim, t: e.textContent, x: b.x + b.width / 2, y: b.y + b.height / 2 }; }));
const editing = () => page.evaluate(() => { const a = document.activeElement; return !!a && a.tagName === 'INPUT' && a.className.includes('border-accent') && !!a.offsetParent; });
const con = (id) => page.evaluate((id) => window.__cad.sketch.activeSketch().constraints.find((c) => c.id === id), id);
let L = await labels();
const dia = L.find((d) => d.t.startsWith('Ø')), wid = L.find((d) => d.t === '50');
ok(!!dia && !!wid, `dimension labels shown (${L.map((d) => d.t)})`);

// drag the diameter label up and right
await page.mouse.move(dia.x, dia.y);
await page.mouse.down();
await page.mouse.move(dia.x + 90, dia.y - 70, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(300);
let c = await con(dia.id);
ok(Array.isArray(c.label) && c.label.length === 2, `the dragged position is saved (${JSON.stringify(c.label)})`);
L = await labels();
const moved = L.find((d) => d.id === dia.id);
ok(Math.abs(moved.x - (dia.x + 90)) < 6 && Math.abs(moved.y - (dia.y - 70)) < 6, 'the label stays where it was dropped');
ok(!(await editing()), 'a drag does not open the value editor');
ok(c.value === '12', 'dragging does not change the value');

// the label follows the geometry: resize the circle via its dimension
await page.evaluate((id) => window.__cad.sketch.setDimension(id, '20'), dia.id);
await page.waitForTimeout(300);
c = await con(dia.id);
ok(Array.isArray(c.label), 'the saved position survives a value change');

// a click (no drag) still edits
L = await labels();
const w2 = L.find((d) => d.id === wid.id);
await page.mouse.click(w2.x, w2.y);
await page.waitForTimeout(200);
ok(await editing(), 'clicking a label edits its value');
await page.keyboard.press('Escape');

// right-click menu: reset position, delete
const d2 = (await labels()).find((d) => d.id === dia.id);
await page.mouse.click(d2.x, d2.y, { button: 'right' });
ok(await page.isVisible('[data-testid="dim-menu"]'), 'right-click opens the dimension menu');
ok(/Diameter/.test(await page.textContent('[data-testid="dim-menu"]')), 'the menu says what the dimension measures');
await page.click('[data-testid="dim-reset"]');
await page.waitForTimeout(300);
ok((await con(dia.id)).label === undefined, 'Reset position puts it back to the default place');
const d3 = (await labels()).find((d) => d.id === dia.id);
await page.mouse.click(d3.x, d3.y, { button: 'right' });
await page.click('[data-testid="dim-delete"]');
await page.waitForTimeout(300);
ok(!(await con(dia.id)), 'Delete dimension removes it');
await page.keyboard.press('Control+z');
await page.waitForTimeout(300);
ok(!!(await con(dia.id)), 'Ctrl+Z restores it');

await finish(browser, problems);
