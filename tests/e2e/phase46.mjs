// Phase 46: full drawing toolset — centre marks / centre lines, diameter, radius and angle dimensions,
// section views (hatching + cutting line), detail views, notes, GD&T frames, datums, dragging views, exports.
import { readFileSync } from 'node:fs';
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => { localStorage.removeItem('mesh-studio:cad-doc'); localStorage.removeItem('mesh-studio:cad-drawing'); });
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-toolbar"]', { timeout: 30000 });
await page.evaluate(async () => {
  window.__cad = await window.__meshStudio.cad();
  const s = window.__cad.useCadStore.getState();
  s.setDoc('t', { ...s.doc, name: 'Plate', features: [
    { id: 'b1', type: 'primitive', name: 'Box 1', shape: 'box', a: '40', b: '20', c: '10', position: ['0', '0', '0'], mode: 'new' },
    { id: 'h1', type: 'primitive', name: 'Hole', shape: 'cylinder', a: '8', b: '8', c: '10', position: ['10', '0', '0'], mode: 'cut' },
  ] });
});
await page.waitForFunction(() => window.__cad.useCadStore.getState().build?.bodies.length === 1, null, { timeout: 90000 });

// ---- projection API: circles, axes, section loops
const api = await page.evaluate(() => {
  const b = window.__cad.useCadStore.getState().build.bodies;
  const top = window.__cad.projectView(b, 'top'), front = window.__cad.projectView(b, 'front');
  const sec = window.__cad.projectView(b, 'front', { clip: 0 }); // plane Y = 0 through the hole
  return { circles: top.circles, axes: front.axes, cut: sec.cut.length, secHidden: sec.segs.filter((s) => s.hidden).length, secW: sec.max[0] - sec.min[0] };
});
ok(api.circles.length === 1 && Math.abs(api.circles[0].x - 10) < 1e-3 && Math.abs(api.circles[0].r - 4) < 1e-3 && api.circles[0].hole, 'top view finds the Ø8 hole at x = 10 (as a hole)');
ok(api.axes.length === 1 && Math.abs(api.axes[0].x1 - 10) < 1e-3, 'front view finds the hole axis (centre line)');
ok(api.cut === 2, `section through the hole cuts two solid areas (${api.cut})`);
ok(Math.abs(api.secW - 40) < 1e-3, 'section view keeps the full width');

await page.click('[data-testid="cad-tab-drawing"]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid="drawing-sheet"] line[data-layer="visible"]').length > 10, null, { timeout: 30000 });
ok((await page.$$('[data-testid="drawing-sheet"] line[data-layer="center"]')).length >= 4, 'centre marks and centre lines are drawn');
await page.uncheck('[data-testid="drw-centers"]');
await page.waitForTimeout(150);
ok((await page.$$('[data-testid="drawing-sheet"] line[data-layer="center"]')).length === 0, 'centre marks can be switched off');
await page.check('[data-testid="drw-centers"]');

const sheet = async () => page.$eval('[data-testid="drawing-sheet"]', (el) => { const r = el.getBoundingClientRect(); const vb = el.viewBox.baseVal; return { x: r.x, y: r.y, k: r.width / vb.width }; });
const placed = async () => JSON.parse(await page.getAttribute('[data-testid="drawing-sheet"]', 'data-placed'));
const at = async (key, vx, vy) => { const P = (await placed()).find((p) => p.key === key); const S = await sheet(); return [S.x + (P.cx + (vx - P.mx) * P.s) * S.k, S.y + (P.cy - (vy - P.my) * P.s) * S.k]; };
const texts = () => page.$$eval('[data-testid="drawing-sheet"] text', (t) => t.map((x) => x.textContent));
const doc = () => page.evaluate(() => window.__cad.useDrawing.getState().doc);

// ---- diameter / radius
await page.click('[data-testid="drw-tool-dia"]');
let [x, y] = await at('top', 14, 0);
await page.mouse.click(x, y);
ok((await texts()).includes('Ø8'), 'diameter tool labels the hole Ø8');
await page.selectOption('[data-testid="drw-inspector"] select', 'rad');
ok((await texts()).includes('R4'), 'the same dimension can be shown as radius R4');
await page.fill('[data-testid="drw-dim-ang"]', '135');
ok((await doc()).dims[0].b[1] === 135, 'leader angle can be changed');
await page.click('[data-testid="drw-tool-rad"]');
await page.click('[data-testid="drw-tool-rad"]');

// ---- angle: corner of the front view
await page.click('[data-testid="drw-tool-angle"]');
for (const [vx, vy] of [[-20, 0], [20, 0], [-20, 10]]) { [x, y] = await at('front', vx, vy); await page.mouse.click(x, y); }
ok((await texts()).includes('90°'), 'angle dimension measures 90°');
await page.keyboard.press('Escape');

// ---- section A-A
await page.click('[data-testid="drw-add-sec-front"]');
await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="drawing-sheet"]').dataset.placed).some((p) => p.kind === 'sec'), null, { timeout: 20000 });
const t1 = await texts();
ok(t1.includes('SECTION A-A'), 'section view is labelled SECTION A-A');
ok(t1.filter((t) => t === 'A').length >= 2, 'cutting line carries the A labels');
ok((await page.$$('[data-testid="drawing-sheet"] line[data-layer="hatch"]')).length > 10, 'section is hatched');
ok((await page.$$('[data-testid="drawing-sheet"] line[data-owner^="cut:"]')).length === 1, 'cutting-plane line drawn on the top view');
const at0 = (await doc()).sections[0].at;
ok(Math.abs(at0) < 1e-6, 'section plane defaults to the middle of the part (Y = 0)');
await page.$eval('[data-testid="drw-sec-at"]', (el) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, '5'); el.dispatchEvent(new Event('input', { bubbles: true })); });
await page.waitForTimeout(300);
ok(Math.abs((await doc()).sections[0].at - 5) < 1e-6, 'section plane position can be moved');
await shot(page, 'p46-section');

// ---- detail B on the front view
await page.click('[data-testid="drw-tool-detail"]');
[x, y] = await at('front', 14, 5); await page.mouse.click(x, y);
[x, y] = await at('front', 18, 5); await page.mouse.click(x, y);
const dt = (await doc()).details;
ok(dt.length === 1 && dt[0].label === 'B' && Math.abs(dt[0].r - 4) < 0.2, 'detail circle B (r ≈ 4) is created');
ok((await texts()).some((t) => /^DETAIL B \(/.test(t)), 'detail view placed with its label and scale');
await page.selectOption('[data-testid="drw-det-zoom"]', '4');
ok((await doc()).details[0].zoom === 4, 'detail magnification can be changed');

// ---- note, GD&T, datum
await page.click('[data-testid="drw-tool-note"]');
await page.mouse.click((await sheet()).x + 30 * (await sheet()).k, (await sheet()).y + 170 * (await sheet()).k);
await page.fill('[data-testid="drw-note-text"]', 'BREAK ALL EDGES\nDEBURR');
ok((await texts()).includes('BREAK ALL EDGES') && (await texts()).includes('DEBURR'), 'multi-line note on the sheet');
await page.click('[data-testid="drw-tool-gdt"]');
await page.mouse.click((await sheet()).x + 30 * (await sheet()).k, (await sheet()).y + 185 * (await sheet()).k);
await page.selectOption('[data-testid="drw-gdt-sym"]', 'flatness');
await page.fill('[data-testid="drw-gdt-tol"]', '0.05');
const tx = await texts();
ok(tx.includes('Ø0.05') && tx.includes('A') && tx.includes('B'), 'feature control frame shows tolerance and datums');
const gid = (await doc()).notes.find((n) => n.kind === 'gdt').id;
ok((await page.$$(`[data-testid="drawing-sheet"] line[data-owner="note:${gid}"]`)).length >= 8, 'GD&T frame and symbol are drawn as lines');
await page.click('[data-testid="drw-tool-datum"]');
await page.mouse.click((await sheet()).x + 100 * (await sheet()).k, (await sheet()).y + 185 * (await sheet()).k);
ok((await doc()).notes.some((n) => n.kind === 'datum'), 'datum symbol added');

// ---- drag the front view
const before = (await placed()).find((p) => p.key === 'front');
[x, y] = await at('front', -15, 5);
await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 30, y + 20, { steps: 5 }); await page.mouse.up();
const pos = (await doc()).pos.front;
ok(pos && Math.abs(pos[0] - before.cx - 30 / (await sheet()).k) < 1 && Math.abs(pos[1] - before.cy - 20 / (await sheet()).k) < 1, 'front view can be dragged');
await page.click('[data-testid="drw-reset-pos"]');
ok(Object.keys((await doc()).pos).length === 0, 'view positions can be reset');

// ---- select + delete via clicking an annotation
const dimOwner = await page.$eval('[data-testid="drawing-sheet"] text[data-owner^="dim:"]', (t) => t.dataset.owner);
await page.click(`[data-testid="drawing-sheet"] text[data-owner="${dimOwner}"]`);
ok(await page.isVisible('[data-testid="drw-inspector"]'), 'clicking a dimension opens its inspector');
const nDims = (await doc()).dims.length;
await page.keyboard.press('Delete');
ok((await doc()).dims.length === nDims - 1, 'Delete removes it');
await shot(page, 'p46-full');

// ---- exports keep the symbols
const grab = async (sel) => { const [dl] = await Promise.all([page.waitForEvent('download'), page.click(sel)]); return readFileSync(await dl.path(), 'latin1'); };
const pdf = await grab('[data-testid="drw-export-pdf"]');
ok(pdf.includes('\\330') && pdf.includes('DETAIL B') && pdf.includes('SECTION A-A'), 'PDF has the Ø glyph, section and detail labels');
const xref = Number(pdf.match(/startxref\n(\d+)/)[1]);
ok(pdf.slice(xref, xref + 4) === 'xref', 'PDF cross-reference offset is correct');
const dxf = await grab('[data-testid="drw-export-dxf"]');
ok(dxf.includes('%%c') && dxf.includes('HATCH') && dxf.includes('CENTER'), 'DXF has %%c, hatch and centre-line layers');

// ---- bigger sheet
await page.selectOption('[data-testid="drw-sheet"]', 'A3');
await page.waitForTimeout(200);
ok((await page.$eval('[data-testid="drawing-sheet"]', (el) => el.viewBox.baseVal.width)) === 420, 'A3 sheet');
await finish(browser, problems);
