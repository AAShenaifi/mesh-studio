// Phase 86: after drawing a rectangle / circle / line its sizes are suggested right away (click a blue chip or just
// type a number); and the Select tool drags a selection box (left→right = fully inside, right→left = touching;
// Shift adds, Ctrl toggles, Alt removes).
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

const chips = () => page.$$eval('[data-suggest]', (e) => e.map((x) => x.textContent));
const dims = () => page.evaluate(() => window.__cad.sketch.activeSketch().constraints.filter((c) => c.value !== undefined).map((c) => c.type + '=' + c.value));

// rectangle → two suggested sizes
await page.click('[data-testid="tool-rect"]');
await page.mouse.click(cx - 200, cy - 100);
await page.mouse.move(cx + 200, cy + 100);
await page.mouse.click(cx + 200, cy + 100);
await page.waitForTimeout(300);
let c = await chips();
ok(c.length === 2, `drawing a rectangle suggests its two sizes (${c})`);
// calibrate sketch mm → screen px from the rectangle we just drew (400 × 200 px)
const P0 = await page.evaluate(() => window.__cad.sketch.activeSketch().entities.filter((e) => e.t === 'point').map((e) => [e.x, e.y]));
const minX = Math.min(...P0.map((q) => q[0])), maxX = Math.max(...P0.map((q) => q[0])), minY = Math.min(...P0.map((q) => q[1]));
const K = 400 / (maxX - minX);
const px = (x, y) => [cx - 200 + (x - minX) * K, cy + 100 - (y - minY) * K];
const edgeMid = async (which) => {
  const pts = await page.evaluate(() => window.__cad.sketch.activeSketch().entities.filter((e) => e.t === 'point' && Math.abs(e.x) < 1e3).map((e) => [e.x, e.y]));
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  const x = which === 'left' ? Math.min(...xs) : Math.max(...xs);
  const y = (Math.min(...ys) + Math.max(...ys)) / 2;
  return px(x, y);
};
await page.keyboard.type('60');
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
let d = await dims();
ok(d.includes('distance=60'), `typing a number right after drawing sets the first size (${d})`);
ok((await chips()).length === 1, 'the other size is still suggested');
await page.click('[data-suggest]');
await page.waitForTimeout(150);
await page.keyboard.type('30');
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
d = await dims();
ok(d.length === 2 && d.includes('distance=30'), `clicking the chip and typing sets the other (${d})`);
ok((await chips()).length === 0, 'suggestions are gone once both are set');

// circle → one diameter chip, Escape dismisses
await page.click('[data-testid="tool-circle"]');
await page.mouse.click(cx - 60, cy);
await page.mouse.move(cx - 30, cy);
await page.mouse.click(cx - 30, cy);
await page.waitForTimeout(300);
c = await chips();
ok(c.length === 1 && c[0].startsWith('Ø'), `drawing a circle suggests its diameter (${c})`);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);
ok((await chips()).length === 0 && !(await dims()).some((x) => x.startsWith('diameter')), 'Escape dismisses the suggestion without adding a dimension');
// ...and a click elsewhere also clears
await page.click('[data-testid="tool-circle"]');
await page.mouse.click(cx + 90, cy + 5);
await page.mouse.move(cx + 110, cy + 5);
await page.mouse.click(cx + 110, cy + 5);
await page.waitForTimeout(200);
ok((await chips()).length === 1, 'a second circle suggests its diameter');
await page.click('[data-suggest]');
await page.keyboard.type('8');
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
ok((await dims()).includes('diameter=8'), 'the circle takes the typed diameter');

// ---- selection box
await page.click('[data-testid="tool-select"]');
const sel = () => page.evaluate(() => window.__cad.useCadStore.getState().sketchSel.length);
const kinds = () => page.evaluate(() => { const sk = window.__cad.sketch.activeSketch(); const ids = window.__cad.useCadStore.getState().sketchSel; return ids.map((i) => sk.entities.find((e) => e.id === i)?.t); });
const total = await page.evaluate(() => window.__cad.sketch.activeSketch().entities.length);
const drag = async (x0, y0, x1, y1, mod) => {
  if (mod) await page.keyboard.down(mod);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  const showing = await page.isVisible('[data-testid="sketch-box"]').catch(() => false);
  await page.mouse.up();
  if (mod) await page.keyboard.up(mod);
  await page.waitForTimeout(200);
  return showing;
};
// the rectangle is now 60 × 30 mm around the origin; circles sit inside it. Window around everything:
await drag(cx - 420, cy - 300, cx + 420, cy + 300);
ok((await sel()) === total, `a left→right box that holds everything selects everything (${await sel()} of ${total})`);
await page.mouse.click(cx + 380, cy - 280); // empty space clears
await page.waitForTimeout(150);
ok((await sel()) === 0, 'clicking empty space clears the selection');

const lines = await page.evaluate(() => window.__cad.sketch.activeSketch().entities.filter((e) => e.t === 'line').length);
const L = await edgeMid('left'), R = await edgeMid('right');
// right→left (crossing) over the left edge picks it; left→right (window) over the same area picks nothing
await drag(L[0] + 25, L[1] - 18, L[0] - 25, L[1] + 18);
const k = await kinds();
ok(k.includes('line'), `a right→left box that touches the left edge selects it (${k})`);
await page.mouse.click(cx + 380, cy - 280);
await page.waitForTimeout(150);
await drag(L[0] - 25, L[1] - 18, L[0] + 25, L[1] + 18);
ok((await sel()) === 0, `a left→right box that only touches the edge selects nothing (${await sel()})`);

// modifiers: shift adds, ctrl toggles, alt removes
await drag(L[0] + 25, L[1] - 18, L[0] - 25, L[1] + 18);
const one = await sel();
await drag(R[0] + 25, R[1] - 18, R[0] - 25, R[1] + 18, 'Shift');
ok((await sel()) > one, `Shift adds to the selection (${one} → ${await sel()})`);
const two = await sel();
await drag(L[0] + 25, L[1] - 18, L[0] - 25, L[1] + 18, 'Control');
ok((await sel()) < two, `Ctrl toggles (${two} → ${await sel()})`);
await drag(cx - 420, cy - 300, cx + 420, cy + 300, 'Shift');
const all = await sel();
await drag(R[0] + 25, R[1] - 18, R[0] - 25, R[1] + 18, 'Alt');
ok((await sel()) < all, `Alt removes (${all} → ${await sel()})`);
ok(lines >= 4, 'sketch still has its rectangle');
ok((await page.evaluate(() => window.__cad.sketch.activeSketch().entities.length)) === total, 'selecting never changes the sketch');

await finish(browser, problems);
