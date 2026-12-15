// Phase 71: installable offline app (service worker with a versioned cache, offline reload, "make every
// workspace available offline"), and comment pins in the CAD and Studio views (picked faces / objects).
import { launch, ok, finish, settle } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4191/';
const { browser, page, problems } = await launch(BASE_URL + '?sw=1');
const C = (src, arg) => page.evaluate(async ({ src, arg }) => {
  const ms = window.__meshStudio;
  const c = await ms.collab();
  return new Function('ms', 'c', 'arg', `return (async () => { ${src} })()`)(ms, c, arg);
}, { src, arg });
async function waitFor(src, arg, timeout = 30000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await C(src, arg);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${src}`);
    await page.waitForTimeout(200);
  }
}

// ---------------------------------------------------------------- service worker
const manifest = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
ok(manifest.display === 'standalone' && manifest.icons.some((i) => i.sizes === '512x512'), 'web app manifest: standalone with a 512 px icon (installable)');
await waitFor(`return c.usePwa.getState().registered && c.usePwa.getState().version`);
const version = await C(`return c.usePwa.getState().version`);
ok(/^[0-9a-f]{12}$/.test(version), `service worker registered (?sw=1 under automation), build ${version}`);
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
const keys = await page.evaluate(() => caches.keys());
ok(keys.includes(`mesh-studio-${version}`), `cache name carries the build version (${keys.join(', ')})`);
const shell = await page.evaluate(async () => {
  const c = await caches.open((await caches.keys()).find((k) => k.startsWith('mesh-studio-')));
  const reqs = await c.keys();
  return { n: reqs.length, index: !!(await c.match('/index.html')), js: reqs.filter((r) => r.url.includes('/assets/') && r.url.endsWith('.js')).length };
});
ok(shell.index && shell.js >= 2, `app shell precached (${shell.n} files, index.html + ${shell.js} scripts)`);

// a stale cache from an older build is removed when the worker (re)activates
await page.evaluate(async () => {
  await (await caches.open('mesh-studio-0ldbu1ld0000')).put('/old.txt', new Response('old'));
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
});
await C(`await c.registerServiceWorker(true)`);
await page.waitForFunction(async () => !(await caches.keys()).includes('mesh-studio-0ldbu1ld0000'), null, { timeout: 15000, polling: 300 });
ok(true, 'old build caches are deleted on activation (no stale build kept forever)');

// everything offline
const all = await C(`return c.cacheEverything()`);
ok(all && all.failed === 0 && all.files > 50, `“make every workspace available offline” cached ${all?.files} files, ${all?.failed} failed`);
await page.context().setOffline(true);
await page.reload();
await page.waitForFunction(() => window.__meshStudio, null, { timeout: 30000 });
await page.waitForSelector('canvas');
ok(true, 'offline: the app reloads from the cache');
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [10, 10, 10], 1, 0));
await settle(page);
ok((await page.evaluate(() => window.__meshStudio.scene.getState().objects.length)) >= 1, 'offline: the geometry kernel (wasm) works');
await page.locator('[data-workspace=cad]').click();
await page.waitForSelector('[data-testid=cad-canvas]', { timeout: 60000 });
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); const s = c.useCadStore.getState(); s.setDoc('box', { ...s.doc, features: [{ id: 'b1', type: 'primitive', name: 'Box 1', shape: 'box', a: '40', b: '30', c: '20', position: ['0', '0', '0'], mode: 'new' }] }); });
await page.waitForFunction(async () => { const s = (await window.__meshStudio.cad()).useCadStore.getState(); return s.build?.bodies.length === 1 && !s.dirty; }, null, { timeout: 90000, polling: 300 });
ok(true, 'offline: the CAD workspace (OpenCascade) loads and builds a part');
await page.context().setOffline(false);

// ---------------------------------------------------------------- comment pins in CAD (on a face) and Studio (on an object)
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); c.useCadStore.getState().aim('top'); });
await page.waitForTimeout(800);
await C(`c.useCloudUi.setState({ open: true, tab: 'comments' })`);
await page.click('[data-testid=comment-place]');
let r = await page.$eval('[data-testid=cad-canvas]', (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
await page.mouse.click(r.x + r.w / 2, r.y + r.h / 2);
await page.waitForSelector('[data-testid=comment-draft]');
const cadLabel = await page.textContent('[data-testid=comment-draft]');
ok(/Body 1 · face \d+ \(plane\)/.test(cadLabel), `CAD: the pin lands on a face of the part (${cadLabel})`);
await page.fill('[data-testid=comment-text]', 'Chamfer this edge');
await page.click('[data-testid=comment-post]');
await page.waitForSelector('[data-testid=cad-canvas] ~ * [data-testid=comment-pin], [data-testid=comment-pin]', { timeout: 10000 });
const cadC = await C(`return c.useComments.getState().comments.find((x) => x.text === 'Chamfer this edge')`);
ok(cadC.ws === 'cad' && cadC.anchor.face >= 0 && Math.abs(cadC.anchor.point[2] - 20) < 0.01 && cadC.anchor.normal[2] > 0.99, `CAD comment anchored on the top face (z ${cadC.anchor.point[2]}, normal ${cadC.anchor.normal.join(',')})`);

// the release card feeds the drawing title block
const pn = await C(`const cad = await ms.cad(); const d = cad.useCadStore.getState().doc; const it = c.ensureItem('cad', d.id, d.name); c.updateCard(it.key, { description: 'Spacer block', material: 'ABS' }); c.submitForRelease([it.key], 'Dana', ''); await c.approveRelease([it.key], 'Dana'); return it.partNumber;`);
await page.click('[data-testid=cad-tab-drawing]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid="drawing-sheet"] line[data-layer="visible"]').length > 10, null, { timeout: 30000 });
const tb = await page.$$eval('[data-testid="drawing-sheet"] text', (t) => t.map((x) => x.textContent));
ok(tb.includes(pn) && tb.includes('Spacer block') && tb.includes('ABS') && tb.includes('A'), `drawing title block shows the card: ${pn}, rev A, “Spacer block”, ABS`);
await page.click('[data-testid=cad-tab-part]');

await page.locator('[data-workspace=studio]').click();
await page.waitForSelector('[data-testid=studio-canvas]', { timeout: 60000 });
await page.evaluate(async () => { const st = await window.__meshStudio.studio(); st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] } }); st.addPrimitive('cube'); });
await page.waitForTimeout(600);
const cubeName = await page.evaluate(async () => (await window.__meshStudio.studio()).useStudio.getState().doc.objects[0].name);
await C(`c.setView({ ws: 'studio', pos: [6, -8, 6], target: [0, 0, 0] })`);
await page.waitForTimeout(400);
await page.click('[data-testid=comment-place]');
r = await page.$eval('[data-testid=studio-canvas]', (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
await page.mouse.click(r.x + r.w / 2, r.y + r.h / 2);
await page.waitForSelector('[data-testid=comment-draft]');
const stLabel = await page.textContent('[data-testid=comment-draft]');
ok(stLabel.includes(cubeName), `Studio: the pin lands on the object (${cubeName}: ${stLabel})`);
await page.fill('[data-testid=comment-text]', 'Bevel the corners');
await page.click('[data-testid=comment-post]');
await page.waitForSelector('[data-testid=comment-pin]', { timeout: 10000 });
ok(true, 'Studio view shows the comment pin');
const counts = await C(`const t = c.useComments.getState().comments; return ['model', 'cad', 'studio'].map((w) => t.filter((x) => x.ws === w).length).join(',')`);
ok(counts === '0,1,1', `comments are kept per view (model,cad,studio = ${counts})`);
// clicking a pin selects the thread
await page.click('[data-testid=comment-pin]');
ok((await C(`return c.useComments.getState().focused`)) === (await C(`return c.useComments.getState().comments.find((x) => x.text === 'Bevel the corners').id`)), 'clicking a pin focuses its thread');

await page.evaluate(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const k of await caches.keys()) await caches.delete(k); });
await finish(browser, problems);
