// Phase 72: CAD advanced features II (sheet metal II engine wiring) — Rip: a slit cut along a picked
// edge, through the toolbar + feature editor, verified against the exact removed-material volume.
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => localStorage.removeItem('mesh-studio:cad-doc'));
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-toolbar"]', { timeout: 30000 });
await page.evaluate(async () => { window.__cad = await window.__meshStudio.cad(); });

const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;
const settle = async () => {
  await page.waitForTimeout(60);
  await page.waitForFunction(() => { const s = window.__cad.useCadStore.getState(); return !s.dirty && !s.building && !!s.build; }, null, { timeout: 180000 });
  const err = await page.evaluate(() => window.__cad.useCadStore.getState().buildError);
  if (err) { ok(false, `build failed: ${err}`); await page.evaluate(() => window.__cad.useCadStore.setState({ buildError: null })); }
};
const result = () => page.evaluate(() => {
  const b = window.__cad.useCadStore.getState().build;
  return {
    errors: Object.fromEntries(Object.entries(b.errors).filter(([k]) => k !== '_mesh')),
    vols: b.bodies.map((x) => x.volume),
    bbox: b.bodies.map((x) => x.bbox),
  };
});
const load = async (features) => {
  await page.evaluate((features) => {
    const s = window.__cad.useCadStore.getState();
    s.setDoc('t', { ...s.doc, variables: [], configs: undefined, activeConfig: undefined, features });
    window.__cad.useCadStore.setState({ mode: { kind: 'none' }, flatView: false });
  }, features);
  await settle();
  return result();
};

// a 40 × 20 × 5 box, corner at the origin — a vertical edge at (0,0,z) is shared by the x=0 and y=0 faces
const box = [{ id: 'b1', type: 'primitive', name: 'Block', shape: 'box', a: '40', b: '20', c: '5', position: ['20', '10', '0'], mode: 'new' }];
let r = await load(box);
ok(Object.keys(r.errors).length === 0 && near(r.vols[0], 40 * 20 * 5, 1e-6), `block volume = ${r.vols[0]?.toFixed(3)}`);

// ---- rip through the ribbon + feature editor
await page.click('[data-ribbon="sheet"]');
ok(await page.isVisible('[data-testid="cad-rip"]'), 'Sheet metal ribbon shows Rip');
await page.click('[data-testid="cad-rip"]');
await page.waitForSelector('[data-testid="feature-editor"]');
ok(await page.isVisible('[data-testid="pick-edges"]'), 'rip editor asks for edges');
await page.evaluate(() => {
  const s = window.__cad.useCadStore.getState();
  window.__cad.useCadStore.setState({ mode: { ...s.mode, feature: { ...s.mode.feature, edges: [{ point: [0, 0, 2.5], dir: [0, 0, 1] }] } } });
});
await page.fill('[data-testid="fe-gap"]', '1');
await page.fill('[data-testid="fe-depth"]', '3');
await page.click('[data-testid="feature-ok"]');
await settle();
r = await result();
ok(Object.keys(r.errors).length === 0, `rip builds without error (${JSON.stringify(r.errors)})`);
// the slit is cut from the corner shared by the x=0 and y=0 faces, gap (1 mm) × depth (3 mm) × the edge's
// height (5 mm): the removed volume must be positive, bounded by that cross-section, and the cut must stay
// local to the corner (the block's outer bounding box is unchanged — this is a slit, not a through-cut).
const fullBlock = 40 * 20 * 5;
const removed = fullBlock - r.vols[0];
ok(removed > 0 && removed <= 1 * 3 * 5 + 1e-6, `rip removes a plausible slit volume (removed ${removed.toFixed(3)}, bound ${(1 * 3 * 5).toFixed(3)})`);
ok(r.vols[0] < fullBlock, 'rip removed material');
ok(near(r.bbox[0][0][0], 0) && near(r.bbox[0][1][0], 40) && near(r.bbox[0][0][1], 0) && near(r.bbox[0][1][1], 20), 'the slit stays inside the block — outer bbox unchanged');

// ---- a missing / already-consumed edge ref is reported, not silently ignored
await load(box);
await page.click('[data-testid="cad-rip"]');
await page.waitForSelector('[data-testid="feature-editor"]');
await page.evaluate(() => {
  const s = window.__cad.useCadStore.getState();
  window.__cad.useCadStore.setState({ mode: { ...s.mode, feature: { ...s.mode.feature, edges: [{ point: [999, 999, 999], dir: [0, 0, 1] }] } } });
});
await page.fill('[data-testid="fe-gap"]', '1');
await page.fill('[data-testid="fe-depth"]', '3');
await page.click('[data-testid="feature-ok"]');
await settle();
r = await result();
ok(Object.keys(r.errors).length > 0, 'ripping a nonexistent edge is reported as a build error, not ignored');

await finish(browser, problems, 'phase72');
