// Phase 81: Onshape-style CAD view cube — every face label reads correctly when looked at straight on
// (TOP used to be mirrored), 26 clickable views (faces, edges, corners), 90° rotate / roll arrows,
// drag-to-orbit, translucent faces and the views menu (isometric / dimetric / trimetric / zoom to fit).
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => localStorage.removeItem('mesh-studio:cad-doc'));
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="viewcube"]', { timeout: 30000 });
await page.waitForTimeout(800);
await page.evaluate(async () => { window.__cad = await window.__meshStudio.cad(); });
const st = () => page.evaluate(() => { const s = window.__cad.useCadStore.getState(); return { view: s.view, dir: s.viewDir }; });

// label orientation: looking straight at a face, cube rotation × face transform must be the identity
// (no mirror, no rotation) in screen space
for (const f of ['front', 'back', 'left', 'right', 'top', 'bottom']) {
  await page.evaluate((f) => window.__cad.useCadStore.getState().aim(f), f);
  await page.waitForTimeout(700);
  const m = await page.evaluate((f) => {
    const inner = getComputedStyle(document.getElementById('viewcube-inner')).transform;
    const face = getComputedStyle(document.querySelector(`[data-viewcube-side="${f}"]`)).transform;
    const r = new DOMMatrix(inner).multiply(new DOMMatrix(face));
    return [r.m11, r.m12, r.m21, r.m22, r.m33];
  }, f);
  ok(Math.abs(m[0] - 1) < 0.02 && Math.abs(m[3] - 1) < 0.02 && Math.abs(m[4] - 1) < 0.02 && Math.abs(m[1]) < 0.02 && Math.abs(m[2]) < 0.02, `${f} label faces the viewer upright, not mirrored (${m.map((x) => x.toFixed(2)).join(' ')})`);
}

ok((await page.$$('[data-viewcube-face]')).length === 6, '6 face zones');
ok((await page.$$('[data-viewcube-edge]')).length === 24, '12 edges (2 zones each)');
ok((await page.$$('[data-viewcube-corner]')).length === 24, '8 corners (3 zones each)');

const bg = await page.$eval('[data-viewcube-side="front"]', (el) => getComputedStyle(el).backgroundColor);
const alpha = Number((/(?:,|\/)\s*([\d.]+)\s*\)$/.exec(bg) ?? [])[1] ?? 1);
ok(alpha < 0.8, `faces are translucent (${bg})`);

await page.evaluate(() => window.__cad.useCadStore.getState().aim('iso'));
await page.waitForTimeout(600);
await page.$eval('[data-viewcube-corner="top-front-right"]', (b) => b.click());
let s = await st();
ok(s.view === 'custom' && JSON.stringify(s.dir) === '[1,-1,1]', 'corner click aims along (1,-1,1)');
await page.$eval('[data-viewcube-edge="top-front"]', (b) => b.click());
s = await st();
ok(JSON.stringify(s.dir) === '[0,-1,1]', 'edge click aims along (0,-1,1)');

const look = () => page.evaluate(() => {
  const el = document.getElementById('viewcube-inner');
  const m = new DOMMatrix(getComputedStyle(el).transform);
  // which world axis points at the viewer: screen z row of the cube rotation, mapped back from CSS-local
  return [m.m13, m.m33, -m.m23].map((x) => Math.round(x * 100) / 100); // world x, y, z components of the view-facing axis
});

await page.$eval('[data-viewcube-face="front"]', (b) => b.click());
await page.waitForTimeout(700);
await page.click('[data-testid="viewcube-rot-left"]');
await page.waitForTimeout(700);
let L = await look();
ok(L[0] === 1 && L[1] === 0 && L[2] === 0, `left arrow from Front shows the right side (${L})`);
await page.click('[data-testid="viewcube-rot-up"]');
await page.waitForTimeout(700);
L = await look();
ok(L[0] === 0 && L[1] === 0 && L[2] === -1, `up arrow then shows the bottom (${L})`);
await page.$eval('[data-viewcube-face="front"]', (b) => b.click());
await page.waitForTimeout(700);
await page.click('[data-testid="viewcube-roll-cw"]');
await page.waitForTimeout(700);
const rolled = await page.evaluate(() => {
  const inner = getComputedStyle(document.getElementById('viewcube-inner')).transform;
  const face = getComputedStyle(document.querySelector('[data-viewcube-side="front"]')).transform;
  const r = new DOMMatrix(inner).multiply(new DOMMatrix(face));
  return [Math.round(r.m11), Math.round(r.m12)];
});
ok(rolled[0] === 0 && rolled[1] === 1, `roll clockwise turns the FRONT label 90° clockwise (${rolled})`);

// drag the cube to orbit
const before = await page.evaluate(() => getComputedStyle(document.getElementById('viewcube-inner')).transform);
const d = await page.$eval('[data-testid="viewcube-drag"]', (el) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
await page.mouse.move(d.x, d.y);
await page.mouse.down();
await page.mouse.move(d.x + 40, d.y + 20, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(200);
const after = await page.evaluate(() => getComputedStyle(document.getElementById('viewcube-inner')).transform);
ok(before !== after && (await st()).view === 'custom', 'dragging the cube orbits the view');

// views menu
await page.click('[data-testid="viewcube-menu"]');
for (const p of ['iso', 'dimetric', 'trimetric', 'front', 'top', 'fit']) ok(await page.isVisible(`[data-viewcube-preset="${p}"]`), `views menu has ${p}`);
await page.click('[data-viewcube-preset="dimetric"]');
s = await st();
ok(s.view === 'custom' && Math.abs(s.dir[2] - 0.3535) < 1e-3, 'Dimetric preset aims the camera');
ok(!(await page.isVisible('[data-viewcube-preset="iso"]')), 'menu closes after picking');
await page.click('[data-testid="viewcube-menu"]');
await page.click('[data-viewcube-preset="fit"]');
await page.waitForTimeout(500);
s = await st();
ok(s.view === 'custom' && Math.abs(s.dir[2] - 0.3535) < 0.01, 'Zoom to fit keeps the view direction');

await finish(browser, problems);
