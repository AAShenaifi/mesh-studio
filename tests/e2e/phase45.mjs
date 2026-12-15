// Phase 45: CAD Drawing tab — projected views with hidden lines, auto + user dimensions, title block,
// scale / projection options, PDF / DXF / SVG export.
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

// projection maths straight from the API
const pv = await page.evaluate(() => {
  const bodies = window.__cad.useCadStore.getState().build.bodies;
  const f = window.__cad.projectView(bodies, 'front');
  const t = window.__cad.projectView(bodies, 'top');
  return { fmin: f.min, fmax: f.max, fHidden: f.segs.filter((s) => s.hidden).length, fVis: f.segs.filter((s) => !s.hidden).length, tmin: t.min, tmax: t.max, tHiddenVertical: t.segs.filter((s) => s.hidden).length };
});
ok(Math.abs(pv.fmax[0] - pv.fmin[0] - 40) < 1e-3 && Math.abs(pv.fmax[1] - pv.fmin[1] - 10) < 1e-3, `front view is 40 × 10 (${(pv.fmax[0] - pv.fmin[0]).toFixed(2)} × ${(pv.fmax[1] - pv.fmin[1]).toFixed(2)})`);
ok(Math.abs(pv.tmax[1] - pv.tmin[1] - 20) < 1e-3, 'top view depth is 20');
ok(pv.fHidden >= 2, `front view shows the hidden hole as dashed lines (${pv.fHidden} hidden segments)`);
ok(pv.fVis >= 4, 'front view outline is visible');

await page.click('[data-testid="cad-tab-drawing"]');
await page.waitForSelector('[data-testid="drawing-sheet"]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid="drawing-sheet"] line[data-layer="visible"]').length > 10, null, { timeout: 30000 });
ok(!(await page.isVisible('[data-testid="cad-toolbar"]')), 'part toolbar hidden in the drawing tab');
const counts = await page.$$eval('[data-testid="drawing-sheet"] line', (ls) => ({ vis: ls.filter((l) => l.dataset.layer === 'visible').length, hid: ls.filter((l) => l.dataset.layer === 'hidden').length, dim: ls.filter((l) => l.dataset.layer === 'dim').length }));
ok(counts.hid > 0 && counts.dim >= 9, `sheet draws visible (${counts.vis}), hidden (${counts.hid}) and dimension (${counts.dim}) lines`);
const texts = await page.$$eval('[data-testid="drawing-sheet"] text', (t) => t.map((x) => x.textContent));
ok(['40', '10', '20'].every((v) => texts.includes(v)), 'overall dimensions 40 / 10 / 20 are shown');
ok(texts.includes('Plate') && texts.some((t) => /^\d+(\.\d+)?:\d+|^1:\d+/.test(t)) && texts.some((t) => /g$/.test(t)), 'title block has name, scale and mass');
ok(texts.includes('FRONT VIEW') && texts.includes('TOP VIEW') && texts.includes('RIGHT VIEW') && texts.includes('ISOMETRIC'), 'four labelled views');
await shot(page, 'p45-drawing');

// third angle: top above front, right to the right
const placed = async () => JSON.parse(await page.getAttribute('[data-testid="drawing-sheet"]', 'data-placed'));
let P = await placed();
const by = (v) => P.find((p) => p.key === v);
ok(by('top').cy < by('front').cy && by('right').cx > by('front').cx, 'third-angle layout (top above front, right on the right)');
await page.selectOption('[data-testid="drw-proj"]', 'first');
await page.waitForTimeout(150);
P = await placed();
ok(by('top').cy > by('front').cy && by('right').cx < by('front').cx, 'first-angle layout (top below front, right view on the left)');
await page.selectOption('[data-testid="drw-proj"]', 'third');

// scale
await page.selectOption('[data-testid="drw-scale"]', '1');
await page.waitForTimeout(150);
ok((await page.getAttribute('[data-testid="drawing-sheet"]', 'data-scale')) === '1', 'scale can be set to 1:1');
ok((await page.$$eval('[data-testid="drawing-sheet"] text', (t) => t.map((x) => x.textContent))).includes('1:1'), 'title block shows 1:1');

// user dimension: click the two bottom corners of the front view
P = await placed();
const sheetBox = await page.$eval('[data-testid="drawing-sheet"]', (el) => { const r = el.getBoundingClientRect(); const vb = el.viewBox.baseVal; return { x: r.x, y: r.y, k: r.width / vb.width }; });
const f = by('front');
const scr = (vx, vy) => [sheetBox.x + (f.cx + (vx - f.mx) * f.s) * sheetBox.k, sheetBox.y + (f.cy - (vy - f.my) * f.s) * sheetBox.k];
await page.click('[data-testid="drw-tool-h"]');
ok(await page.isVisible('[data-testid="drw-hint"]'), 'dimension tool shows a hint');
const p1 = scr(pv.fmin[0], pv.fmax[1]), p2 = scr(pv.fmax[0], pv.fmax[1]);
await page.mouse.click(p1[0], p1[1]);
await page.mouse.click(p2[0], p2[1]);
const dims = await page.evaluate(() => window.__cad.useDrawing.getState().doc.dims);
ok(dims.length === 1 && dims[0].view === 'front' && Math.abs(Math.abs(dims[0].b[0] - dims[0].a[0]) - 40) < 1e-3, 'clicking two corners adds a 40 mm horizontal dimension');
ok((await page.$$('[data-testid="drw-dims"] li')).length === 1, 'dimension listed');
await page.keyboard.press('Escape');
await page.keyboard.press('Delete');
ok((await page.evaluate(() => window.__cad.useDrawing.getState().doc.dims.length)) === 0, 'Delete removes the selected dimension');
await page.keyboard.press('Control+z');
ok((await page.evaluate(() => window.__cad.useDrawing.getState().doc.dims.length)) === 1, 'undo brings it back');
ok((await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.length)) === 2, 'Ctrl+Z in the drawing does not undo part edits');

// exports
const grab = async (sel) => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(sel)]);
  return readFileSync(await dl.path(), 'latin1');
};
const pdf = await grab('[data-testid="drw-export-pdf"]');
ok(pdf.length > 8000 && pdf.startsWith('%PDF-1.4') && pdf.includes('/Helvetica') && /%%EOF$/.test(pdf) && pdf.includes(' l S'), `PDF export is a vector PDF (${pdf.length} bytes)`);
const xref = Number(pdf.match(/startxref\n(\d+)/)[1]);
ok(pdf.slice(xref, xref + 4) === 'xref', 'PDF cross-reference offset is correct');
const dxf = await grab('[data-testid="drw-export-dxf"]');
ok(dxf.includes('LINE') && dxf.includes('HIDDEN') && dxf.includes('TEXT') && dxf.trim().endsWith('EOF'), 'DXF export has lines, hidden layer and text');
const svg = await grab('[data-testid="drw-export-svg"]');
ok(svg.startsWith('<svg') && svg.includes('stroke-dasharray'), 'SVG export with dashed hidden lines');

// views can be switched off
await page.uncheck('[data-testid="drw-view-iso"]');
await page.waitForFunction(() => !JSON.parse(document.querySelector('[data-testid="drawing-sheet"]').dataset.placed).some((p) => p.key === "iso"));
ok(true, 'isometric view can be turned off');
await page.check('[data-testid="drw-view-iso"]');
await page.uncheck('[data-testid="drw-hidden"]');
await page.waitForTimeout(200);
ok((await page.$$('[data-testid="drawing-sheet"] line[data-layer="hidden"]')).length === 0, 'hidden lines can be hidden');
await page.check('[data-testid="drw-hidden"]');

await page.click('[data-testid="cad-tab-part"]');
ok(await page.isVisible('[data-testid="cad-toolbar"]'), 'back to the Part Studio');
await finish(browser, problems);
