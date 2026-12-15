// Phase 84: Onshape-style sketch inferencing — while drawing, the cursor snaps to and glows on end points,
// centres, line midpoints, curves and horizontal / vertical alignment, shows the constraint it will make,
// and clicking there adds that constraint (midpoint, point on line / circle). Alt draws freely.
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

const badge = () => page.$eval('[data-testid="sketch-inference"]', (e) => e.dataset.kind + ':' + e.textContent).catch(() => null);
const hoverAt = async (x, y, alt = false) => {
  if (alt) await page.keyboard.down('Alt');
  await page.mouse.move(x, y, { steps: 3 });
  await page.waitForTimeout(150);
  const b = await badge();
  if (alt) await page.keyboard.up('Alt');
  return b;
};
const cons = () => page.evaluate(() => window.__cad.sketch.activeSketch().constraints.map((c) => c.type));

// a horizontal line
await page.click('[data-testid="tool-line"]');
await page.mouse.click(cx - 150, cy - 60);
await page.mouse.move(cx + 150, cy - 60);
await page.mouse.click(cx + 150, cy - 60);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

ok((await hoverAt(cx + 2, cy - 61))?.startsWith('mid:M'), 'snaps to the line midpoint (M)');
ok((await hoverAt(cx + 152, cy - 58))?.startsWith('point:'), 'snaps to the end point (coincident)');
ok((await hoverAt(cx + 70, cy - 59))?.startsWith('onLine:'), 'snaps onto the line');
ok((await hoverAt(cx + 260, cy - 58))?.startsWith('align:H'), 'horizontal alignment with a point (H)');
ok((await hoverAt(cx + 2, cy - 61, true)) === null, 'Alt draws freely (no snap)');

// a line from the midpoint straight down: midpoint constraint + vertical
await page.mouse.move(cx + 2, cy - 61);
await page.waitForTimeout(100);
await page.mouse.click(cx + 2, cy - 61);
ok((await hoverAt(cx + 3, cy + 80))?.startsWith('align:V'), 'vertical alignment with the start (V)');
await page.mouse.click(cx + 3, cy + 80);
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
let c = await cons();
ok(c.includes('midpoint') && c.filter((x) => x === 'vertical').length === 1, `starting on the midpoint adds a midpoint constraint (${c})`);

// a circle, then a point placed on it: point-on-circle; a line from its centre is coincident with it
await page.click('[data-testid="tool-circle"]');
await page.mouse.click(cx - 120, cy + 110);
await page.mouse.move(cx - 70, cy + 110);
await page.mouse.click(cx - 70, cy + 110);
await page.waitForTimeout(200);
await page.click('[data-testid="tool-line"]');
ok((await hoverAt(cx - 120, cy + 111))?.startsWith('center:'), 'snaps to the circle centre');
await page.keyboard.press('Escape');
await page.click('[data-testid="tool-point"]');
// the radius snaps to the grid, so find the circle's edge to the right of the centre
let edge = null;
for (let dx = 30; dx <= 80 && !edge; dx += 2) if ((await hoverAt(cx - 120 + dx, cy + 125))?.startsWith('onCircle:')) edge = [cx - 120 + dx, cy + 125];
ok(!!edge, 'snaps onto the circle');
await page.mouse.move(edge[0], edge[1]);
await page.waitForTimeout(100);
await page.mouse.click(edge[0], edge[1]);
await page.waitForTimeout(300);
c = await cons();
ok(c.includes('pointOnCircle'), `a point placed on the circle gets point-on-circle (${c})`);
const st = await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); return Object.keys(s.build?.errors ?? {}).length; });
ok(st === 0, 'the sketch still solves');

await finish(browser, problems);
