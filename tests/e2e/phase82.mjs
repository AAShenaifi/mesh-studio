// Phase 82: sketch dimension on a circle (the label click can land on the circle's own centre — that used
// to create an unsolvable centre-to-centre distance, turning the sketch red with the DOF unchanged), a
// conflicting dimension is refused instead of breaking the sketch, and the feature tree never deletes
// without asking (its warning icon no longer sits where the hover Delete button appears).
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

const info = () => page.evaluate(() => {
  const c = window.__cad;
  const s = c.sketch.activeSketch();
  const st = c.useCadStore.getState();
  return { r: s.entities.find((e) => e.t === 'circle')?.r, cons: s.constraints.map((k) => k.type + '=' + k.value), err: Object.values(st.build?.errors ?? {}), dof: st.build?.solved[s.id]?.dof, toast: st.buildError };
});

// circle, then Dimension: click its edge, then place the label right on its centre
await page.click('[data-testid="tool-circle"]');
await page.mouse.click(cx, cy);
await page.mouse.move(cx + 60, cy);
await page.mouse.click(cx + 60, cy);
await page.waitForTimeout(300);
const before = await info();
await page.click('[data-testid="tool-dimension"]');
await page.mouse.move(cx + 60, cy);
await page.mouse.click(cx + 60, cy);
await page.mouse.click(cx + 1, cy + 1);
await page.waitForSelector('[data-testid="sketch-prompt"]');
const shown = await page.inputValue('[data-testid="sketch-prompt"]');
ok(Number(shown) > 1, `the prompt offers the circle's diameter, not a zero distance (${shown})`);
await page.fill('[data-testid="sketch-prompt"]', '20');
await page.keyboard.press('Enter');
await page.waitForTimeout(600);
let s = await info();
ok(s.cons.includes('diameter=20'), `a diameter dimension is added (${s.cons})`);
ok(Math.abs(s.r - 10) < 1e-6, `the circle resizes to Ø20 (r = ${s.r})`);
ok(s.err.length === 0, `the sketch has no error (${s.err})`);
ok(s.dof === before.dof - 1, `degrees of freedom drop by one (${before.dof} → ${s.dof})`);

// a second, conflicting diameter is refused and leaves the sketch healthy
const refused = await page.evaluate(() => {
  const c = window.__cad;
  const circle = c.sketch.activeSketch().entities.find((e) => e.t === 'circle');
  return c.sketch.addDimension('diameter', [circle.id], '30');
});
await page.waitForTimeout(400);
s = await info();
ok(/not added/.test(refused ?? '') && s.cons.length === 1 && s.err.length === 0 && Math.abs(s.r - 10) < 1e-6, `a conflicting dimension is refused, sketch unchanged (${refused})`);

await page.keyboard.press('Escape');
await page.click('[data-testid="finish-sketch"]');
await page.waitForTimeout(600);

// a broken sketch in the tree: the warning is a button that explains, and never deletes
await page.evaluate(() => {
  const s = window.__cad.useCadStore.getState();
  const bad = { id: 'skbad', type: 'sketch', name: 'Broken', plane: { kind: 'std', name: 'XY' }, entities: [{ id: 'bp', t: 'point', x: 5, y: 5 }, { id: 'bc', t: 'circle', c: 'bp', r: 4 }], constraints: [{ id: 'bd', type: 'distance', refs: ['bp', 'bp'], value: '20' }] };
  s.setDoc('test', { ...s.doc, features: [...s.doc.features, bad] });
});
await page.waitForTimeout(800);
const nBefore = await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.length);
await page.hover('[data-feature="skbad"]');
await page.click('[data-feature="skbad"] [data-testid="feature-error"]');
await page.waitForTimeout(300);
let st = await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); return { n: s.doc.features.length, toast: s.buildError }; });
ok(st.n === nBefore && /Broken/.test(st.toast ?? ''), `clicking the warning shows the error and keeps the sketch (${st.toast})`);

// Delete asks first; Cancel keeps it, Delete removes it
await page.hover('[data-feature="skbad"]');
await page.click('[data-feature="skbad"] [aria-label="Delete…"]');
ok(await page.isVisible('[data-testid="confirm-delete"]'), 'Delete asks for confirmation');
ok((await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.length)) === nBefore, 'nothing is deleted before confirming');
await page.click('[data-testid="confirm-delete-no"]');
ok(!(await page.isVisible('[data-testid="confirm-delete"]')) && (await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.length)) === nBefore, 'Cancel keeps the feature');
await page.hover('[data-feature="skbad"]');
await page.click('[data-feature="skbad"] [aria-label="Delete…"]');
await page.click('[data-testid="confirm-delete-yes"]');
await page.waitForTimeout(300);
st = await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.map((f) => f.id));
ok(!st.includes('skbad') && st.length === nBefore - 1, 'confirmed Delete removes it');
await page.keyboard.press('Control+z');
await page.waitForTimeout(300);
ok((await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.some((f) => f.id === 'skbad'))), 'Ctrl+Z brings it back');

await finish(browser, problems);
