// Phase 57: drawing extras — true-length dimensions on the isometric view, auto-dimension, broken views and a
// section made from a broken view, parametric sketch entities driven by expressions, assembly drawing with
// auto balloons linked to the BOM.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => { for (const k of ['cad-doc', 'cad-asm', 'cad-sim', 'cad-drawing']) localStorage.removeItem(`mesh-studio:${k}`); });
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-toolbar"]', { timeout: 30000 });
await page.evaluate(async () => {
  window.__cad = await window.__meshStudio.cad();
  const s = window.__cad.useCadStore.getState();
  s.setDoc('t', { ...s.doc, name: 'Plate', variables: [{ name: 'span', expr: '15' }], features: [
    { id: 'b1', type: 'primitive', name: 'Box 1', shape: 'box', a: '40', b: '20', c: '10', position: ['0', '0', '0'], mode: 'new' },
    { id: 'h1', type: 'primitive', name: 'Hole', shape: 'cylinder', a: '8', b: '8', c: '10', position: ['10', '0', '0'], mode: 'cut' },
    { id: 'h2', type: 'primitive', name: 'Hole 2', shape: 'cylinder', a: '8', b: '8', c: '10', position: ['-10', '0', '0'], mode: 'cut' },
  ] });
});
await page.waitForFunction(() => window.__cad.useCadStore.getState().build?.bodies.length === 1, null, { timeout: 90000 });
await page.click('[data-testid="cad-tab-drawing"]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid="drawing-sheet"] line[data-layer="visible"]').length > 10, null, { timeout: 30000 });

// paper mm → screen
const toScreen = (x, y) => page.evaluate(([x, y]) => { const svg = document.querySelector('[data-testid="drawing-sheet"]'); const p = svg.createSVGPoint(); p.x = x; p.y = y; const q = p.matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; }, [x, y]);
const placed = () => page.evaluate(() => JSON.parse(document.querySelector('[data-testid="drawing-sheet"]').dataset.placed));

// ---------------------------------------------------------------- isometric true-length dimension by clicking
const iso = await page.evaluate(() => {
  const b = window.__cad.useCadStore.getState().build.bodies;
  const v = window.__cad.projectView(b, 'iso');
  const pts = v.snaps.map((s, i) => ({ s, p: v.snaps3[i] })).filter((x) => x.p);
  // front-top X edge: y = ymin, z = zmax, x = ±20
  const [lo, hi] = b[0].bbox;
  const A = pts.find((x) => Math.abs(x.p[0] - lo[0]) < 1e-3 && Math.abs(x.p[1] - lo[1]) < 1e-3 && Math.abs(x.p[2] - hi[2]) < 1e-3);
  const B = pts.find((x) => Math.abs(x.p[0] - hi[0]) < 1e-3 && Math.abs(x.p[1] - lo[1]) < 1e-3 && Math.abs(x.p[2] - hi[2]) < 1e-3);
  return { n3: pts.length, A: A?.s, B: B?.s, proj: A && B ? Math.hypot(A.s[0] - B.s[0], A.s[1] - B.s[1]) : 0 };
});
ok(iso.n3 > 4 && iso.A && iso.B, `isometric snaps carry their 3D points (${iso.n3})`);
const pl = (await placed()).find((p) => p.key === 'iso');
const P = (q) => toScreen(pl.cx + (q[0] - pl.mx) * pl.s, pl.cy - (q[1] - pl.my) * pl.s);
await page.click('[data-testid="drw-tool-aligned"]');
const sa = await P(iso.A), sb = await P(iso.B);
await page.mouse.click(sa[0], sa[1]);
await page.mouse.click(sb[0], sb[1]);
const isoDim = await page.evaluate(() => window.__cad.useDrawing.getState().doc.dims.at(-1));
ok(isoDim?.view === 'iso' && isoDim.a3 && isoDim.b3, 'dimension on the isometric view stores the 3D points');
ok(Math.abs(Math.hypot(isoDim.b3[0] - isoDim.a3[0], isoDim.b3[1] - isoDim.a3[1], isoDim.b3[2] - isoDim.a3[2]) - 40) < 1e-6 && Math.abs(iso.proj - 40) > 1, `true length 40 mm is measured, not the projected ${iso.proj.toFixed(2)} mm`);
ok(await page.$eval(`[data-testid="drawing-sheet"] text[data-owner="dim:${isoDim.id}"]`, (t) => t.textContent) === '40', 'the isometric dimension reads 40');
await page.keyboard.press('Escape');

// ---------------------------------------------------------------- auto-dimension
await page.click('[data-testid="drw-autodim"]');
const ad = await page.evaluate(() => window.__cad.useDrawing.getState().doc.dims.filter((d) => d.id.startsWith('ad')));
const top = ad.filter((d) => d.view === 'top');
const dia = top.find((d) => d.kind === 'dia');
ok(dia && dia.prefix === '2× ' && Math.abs(dia.b[0] - 4) < 1e-3, 'auto-dimension: one "2× Ø8" callout for the two equal holes');
const hpos = top.filter((d) => d.kind === 'h' && Math.abs(d.a[0] + 20) < 1e-3).map((d) => Math.round(Math.abs(d.b[0] - d.a[0]) * 1000) / 1000).sort((a, b) => a - b);
ok(hpos.includes(10) && hpos.includes(30), `hole positions from the left edge: ${hpos.join(', ')} mm`);
const isoAuto = (await page.evaluate(() => window.__cad.useDrawing.getState().doc.dims)).filter((d) => d.view === 'iso').map((d) => Math.round(Math.hypot(d.b3[0] - d.a3[0], d.b3[1] - d.a3[1], d.b3[2] - d.a3[2]))).sort((a, b) => a - b);
ok(isoAuto.join() === '10,20,40', `isometric overall true lengths 40 × 20 × 10, the 40 already placed by hand is not repeated (${isoAuto})`);
const before = ad.length;
await page.click('[data-testid="drw-autodim"]');
ok((await page.evaluate(() => window.__cad.useDrawing.getState().doc.dims.filter((d) => d.id.startsWith('ad')).length)) === before, 'running auto-dimension again adds no duplicates');
ok(await page.isVisible('[data-testid="drawing-sheet"] text:has-text("2× Ø8")'), 'the hole callout is on the sheet');
await shot(page, 'p57-autodim');

// ---------------------------------------------------------------- broken view + section from it
await page.evaluate(() => { const C = window.__cad, s = C.useDrawing.getState(); s.commit({ ...s.doc, dims: s.doc.dims.filter((d) => !d.id.startsWith('ad') && d.view !== 'iso') }); });
const front0 = (await placed()).find((p) => p.key === 'front');
const fr = await toScreen(front0.cx + front0.hw * 0.5, front0.cy);
await page.mouse.click(fr[0], fr[1]);
await page.waitForSelector('[data-testid="drw-break-x"]');
await page.click('[data-testid="drw-break-x"]');
await page.waitForTimeout(300);
const front1 = (await placed()).find((p) => p.key === 'front');
const brk = await page.evaluate(() => window.__cad.useDrawing.getState().doc.breaks);
ok(brk.length === 1 && Math.abs(brk[0].a + 8) < 1e-6 && Math.abs(brk[0].b - 8) < 1e-6, 'break removes the middle 30–70 % of the front view (x −8 … 8)');
ok(Math.abs(front1.hw * 2 - (front0.hw * 2 - 16 * front0.s + 8)) < 0.01, `broken front view is shorter on paper (${(front0.hw * 2).toFixed(1)} → ${(front1.hw * 2).toFixed(1)} mm)`);
ok(await page.isVisible('text=BROKEN FRONT VIEW'), 'view label says broken');
ok((await page.$$('[data-testid="drawing-sheet"] line[data-owner="brk:front"]')).length >= 12, 'zig-zag break lines are drawn');
const overall = await page.$$eval('[data-testid="drawing-sheet"] text[data-layer="dim"]', (t) => t.map((x) => x.textContent));
ok(overall.includes('40'), 'the overall dimension across the break still reads the true 40 mm');
await page.click('[data-testid="drw-break-section"]');
await page.waitForTimeout(500);
const sec = await page.evaluate(() => window.__cad.useDrawing.getState().doc.sections.at(-1));
ok(sec && sec.source === 'top' && sec.breaks?.length === 1, 'section made from the broken front view keeps the break');
const secPl = (await placed()).find((p) => p.key === `sec:${sec.id}`);
ok(secPl && Math.abs(secPl.hw - front1.hw) < 0.01, `section view is broken the same way (half width ${secPl?.hw.toFixed(2)} = ${front1.hw.toFixed(2)})`);
ok((await page.$$(`[data-testid="drawing-sheet"] line[data-owner="brk:sec:${sec.id}"]`)).length >= 12, 'section shows break lines too');
await shot(page, 'p57-broken');

// ---------------------------------------------------------------- parametric sketch entities
await page.evaluate(() => { const s = window.__cad.useDrawing.getState(); s.commit({ ...s.doc, sections: [], breaks: [] }); window.__cad.useDrawing.setState({ selected: null }); });
await page.waitForTimeout(200);
await page.click('[data-testid="drw-tool-sk-line"]');
const s1 = await toScreen(30, 40), s2 = await toScreen(50, 40);
await page.mouse.click(s1[0], s1[1]);
await page.mouse.click(s2[0], s2[1]);
let sk = await page.evaluate(() => window.__cad.useDrawing.getState().doc.sketches.at(-1));
ok(sk?.kind === 'line' && !sk.view && sk.dims[0].type === 'length' && Math.abs(Number(sk.dims[0].expr) - 20) < 0.2, `line on the sheet with a driving length (${sk?.dims[0].expr})`);
await page.fill('[data-testid="drw-sk-expr-length"]', 'span * 2');
await page.waitForTimeout(200);
const len = await page.evaluate((id) => { const xs = [...document.querySelectorAll(`[data-testid="drawing-sheet"] line[data-owner="sk:${id}"][data-layer="visible"]`)]; const l = xs[0]; return Math.hypot(l.x2.baseVal.value - l.x1.baseVal.value, l.y2.baseVal.value - l.y1.baseVal.value); }, sk.id);
ok(Math.abs(len - 30) < 1e-6, `expression "span * 2" with variable span = 15 drives the line to ${len.toFixed(3)} mm`);
ok(await page.isVisible(`[data-testid="drawing-sheet"] text[data-owner="sk:${sk.id}"]:has-text("30")`), 'its dimension shows 30');
await page.selectOption('[data-testid="drw-sk-adddim"]', 'angle');
await page.fill('[data-testid="drw-sk-expr-angle"]', '90');
await page.waitForTimeout(150);
const sol = await page.evaluate((id) => { const C = window.__cad; const e = C.useDrawing.getState().doc.sketches.find((x) => x.id === id); return C.solveSketch(e, { span: 15 }).p; }, sk.id);
ok(Math.abs(sol[2] - sol[0]) < 1e-9 && Math.abs(sol[3] - sol[1] - 30) < 1e-9, 'adding an angle dimension of 90° turns the line vertical, length kept');
// circle on the top view
await page.click('[data-testid="drw-tool-sk-circle"]');
const topPl = (await placed()).find((p) => p.key === 'top');
const c1 = await toScreen(topPl.cx + 3, topPl.cy + 3), c2 = await toScreen(topPl.cx + 3 + 5, topPl.cy + 3);
await page.mouse.click(c1[0], c1[1]);
await page.mouse.click(c2[0], c2[1]);
sk = await page.evaluate(() => window.__cad.useDrawing.getState().doc.sketches.at(-1));
ok(sk?.kind === 'circle' && sk.view === 'top' && sk.dims[0].type === 'diameter', 'circle sketched on the top view gets a driving diameter');
await page.fill('[data-testid="drw-sk-expr-diameter"]', '12');
await page.waitForTimeout(150);
ok(await page.isVisible(`[data-testid="drawing-sheet"] text[data-owner="sk:${sk.id}"]:has-text("Ø12")`), 'diameter 12 drives the circle (Ø12 on the sheet)');
await page.click('[data-testid="drw-tool-sk-arc"]');
const a1 = await toScreen(60, 150), a2 = await toScreen(70, 150), a3 = await toScreen(60, 140);
for (const q of [a1, a2, a3]) await page.mouse.click(q[0], q[1]);
sk = await page.evaluate(() => window.__cad.useDrawing.getState().doc.sketches.at(-1));
ok(sk?.kind === 'arc' && Math.abs(sk.p[2] - 10) < 0.1 && Math.abs(sk.p[4] - sk.p[3] - 90) < 1, `arc: centre, start, end → R10 quarter arc (sweep ${(sk.p[4] - sk.p[3]).toFixed(1)}°)`);
await page.keyboard.press('Escape');
const dxf = await page.evaluate(() => { const C = window.__cad; return true; });
void dxf;
await shot(page, 'p57-sketch');

// ---------------------------------------------------------------- assembly drawing: BOM + balloons
await page.evaluate(() => {
  const C = window.__cad;
  const d = C.useCadStore.getState().doc;
  const p1 = C.addPart(d, 'Plate');
  const p2 = C.addPart({ ...d, name: 'Cap', features: [{ id: 'c1', type: 'primitive', name: 'Cap', shape: 'box', a: '40', b: '20', c: '4', position: ['0', '0', '0'], mode: 'new' }] }, 'Cap');
  C.addInstance(p1.id, [0, 0, 0]);
  C.addInstance(p1.id, [60, 0, 0]);
  C.addInstance(p2.id, [0, 0, 20]);
});
await page.waitForFunction(() => { const s = window.__cad.useAsm.getState(); return Object.values(s.builds).filter(Boolean).length === 2; }, null, { timeout: 90000 });
await page.selectOption('[data-testid="drw-source"]', 'assembly');
await page.check('[data-testid="drw-balloons"]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid="drawing-sheet"] text[data-owner^="balloon:"]').length === 2, null, { timeout: 30000 });
const bt = await page.$$eval('[data-testid="drawing-sheet"] text[data-owner="bom"]', (t) => t.map((x) => x.textContent));
ok(bt.includes('ITEM') && bt.includes('Plate') && bt.includes('Cap'), 'BOM table lists both parts');
ok(bt.indexOf('Plate') > 0 && bt[bt.indexOf('Plate') + 1] === '2' && bt[bt.indexOf('Cap') + 1] === '1', 'quantities 2 × Plate, 1 × Cap');
const balloons = await page.$$eval('[data-testid="drawing-sheet"] text[data-owner^="balloon:"]', (t) => t.map((x) => x.textContent).sort());
ok(balloons.join() === '1,2', 'one balloon per BOM item, numbered like the table');
ok((await page.$$('[data-testid="drawing-sheet"] line[data-owner^="balloon:"]')).length >= 2 * 24 + 2, 'balloons have circles and leaders');
// linked: a new part appears in BOM and balloons
await page.evaluate(() => { const C = window.__cad; const d = C.useCadStore.getState().doc; const p3 = C.addPart({ ...d, name: 'Pin', features: [{ id: 'q', type: 'primitive', name: 'Pin', shape: 'cylinder', a: '6', b: '6', c: '30', position: ['0', '0', '0'], mode: 'new' }] }, 'Pin'); C.addInstance(p3.id, [0, 40, 0]); });
await page.waitForFunction(() => document.querySelectorAll('[data-testid="drawing-sheet"] text[data-owner^="balloon:"]').length === 3, null, { timeout: 90000 });
ok((await page.$$eval('[data-testid="drawing-sheet"] text[data-owner="bom"]', (t) => t.map((x) => x.textContent))).includes('Pin'), 'adding a part to the assembly updates the BOM and balloons');
ok(await page.isVisible('text=ISOMETRIC'), 'assembly views are drawn');
await shot(page, 'p57-assembly');
await page.selectOption('[data-testid="drw-source"]', 'part');
await page.waitForTimeout(300);
ok((await page.$$('[data-testid="drawing-sheet"] text[data-owner^="balloon:"]')).length === 0, 'part drawing has no balloons');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="drw-export-dxf"]')]);
ok(/\.dxf$/.test(dl.suggestedFilename()), 'DXF export still works with sketches');
await finish(browser, problems);
