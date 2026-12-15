// Production-like check: repo root served like Cloudflare Pages (tests/e2e/static-site.mjs),
// committed /mesh-studio/ build, hub service worker active.
// Usage: node tests/e2e/static-site.mjs 8788 &  node tests/e2e/deploy.mjs http://localhost:8788/
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ok, failed, pick, drop, settle, sceneState, objectSize, SHOTS, FIX } from './harness.mjs';
import { makePhase6Fixtures } from './fixtures.mjs';

await makePhase6Fixtures();
const SITE = (process.argv[2] || 'http://localhost:8788/').replace(/\/$/, '');
const PW = process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs';
let chromium;
try {
  ({ chromium } = await import(PW));
} catch (e) {
  console.error(`Playwright not found at ${PW}. Install it (npm i -D playwright) and set PLAYWRIGHT_MODULE to its index.mjs.`);
  throw e;
}
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
const problems = [];
page.on('console', (m) => {
  const t = m.text();
  if ((m.type() === 'error' || m.type() === 'warning') && !/THREE\.Clock|load failed:/.test(t)) problems.push(`${m.type()}: ${t} [on ${page.url()}]`);
});
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message} [on ${page.url()}]`));
const shot = (n) => page.screenshot({ path: join(SHOTS, n + '.png') });
const DL = join(tmpdir(), 'mesh-studio-downloads');
mkdirSync(DL, { recursive: true });
const meshUrl = `${SITE}/mesh-studio/`;
const isolatedText = () => page.textContent('footer');

// ---------- hub: service worker + card ----------
await page.goto(`${SITE}/`);
await page.evaluate(() => navigator.serviceWorker.ready);
await page.reload(); // now controlled by the hub service worker
ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'hub service worker installed and controlling');
const card = page.locator('a.tool', { hasText: 'Mesh Studio' });
ok((await card.getAttribute('href')) === '/mesh-studio/', 'hub card links to /mesh-studio/');
await card.click();
await page.waitForURL(meshUrl);
await page.waitForFunction(() => window.__meshStudio, null, { timeout: 60000 });
ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'Mesh Studio page is controlled by the hub service worker');
ok(await page.evaluate(() => crossOriginIsolated && typeof SharedArrayBuffer === 'function'), 'Mesh Studio is cross-origin isolated under the service worker');
ok((await isolatedText()).includes('Isolated ✓'), 'status bar shows Isolated ✓');
const hdr = await page.request.get(meshUrl);
ok(hdr.headers()['cross-origin-opener-policy'] === 'same-origin' && hdr.headers()['cross-origin-embedder-policy'] === 'require-corp', '_headers: COOP same-origin + COEP require-corp on /mesh-studio/');
for (const p of ['/', '/stl-studio/', '/config.js', '/physio-timer/']) {
  const h = (await page.request.get(SITE + p)).headers();
  ok(!h['cross-origin-embedder-policy'] && !h['cross-origin-opener-policy'], `no isolation headers on ${p}`);
}
const redirect = await page.request.get(`${SITE}/mesh-studio`, { maxRedirects: 0 });
ok(redirect.status() === 308 && redirect.headers().location === '/mesh-studio/', '/mesh-studio redirects to /mesh-studio/');

// ---------- imports ----------
for (const [file, size] of [['box.stl', [20, 30, 40]], ['box.obj', [20, 30, 40]], ['box.glb', [20, 40, 30]]]) {
  await pick(page, [file]);
  ok(JSON.stringify(await objectSize(page)) === JSON.stringify(size), `${file} imports at ${size.join(' × ')}`);
}
// image dialog
await drop(page, ['ring.png']);
await page.waitForSelector('[data-testid=image-overlay][data-selected]:not([data-selected=""])', { timeout: 60000 });
ok(await page.getByRole('dialog').isVisible(), 'image dialog opens with the live overlay');
await page.waitForTimeout(500);
await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
await page.waitForFunction(() => !window.__meshStudio.imageImport.getState().open, null, { timeout: 60000 });
await settle(page);
ok((await sceneState(page)).objects.length === 4, 'image imported as a fourth object');
await shot('deploy-mesh');
// export
await page.keyboard.press('Control+a');
await page.keyboard.press('Control+e');
await page.selectOption('#ex-format', 'stl');
await page.locator('#ex-name').fill('deploy_check');
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: /^Export / }).click()]);
const path = join(DL, dl.suggestedFilename());
await dl.saveAs(path);
const bytes = readFileSync(path);
ok(bytes.length > 84 && bytes.readUInt32LE(80) === (bytes.length - 84) / 50, `exported ${dl.suggestedFilename()} is a valid binary STL (${bytes.readUInt32LE(80)} triangles)`);
await page.keyboard.press('Escape');

// ---------- tabs: Mesh Studio → STL Studio → back ----------
await page.getByRole('navigation', { name: 'Studios' }).getByRole('link', { name: 'STL Studio' }).click();
await page.waitForURL(`${SITE}/stl-studio/`);
await page.waitForFunction(() => /Engine ready/.test(document.querySelector('#statusText')?.textContent || ''), null, { timeout: 120000 });
ok(true, 'STL Studio loads and its OpenSCAD engine is ready');
ok(await page.evaluate(() => !crossOriginIsolated), 'STL Studio is not isolated (unchanged behaviour)');
await page.locator('.tab[data-pane=gen]').click();
await page.waitForFunction(() => /rendered in/.test(document.querySelector('#statusText')?.textContent || ''), null, { timeout: 120000 });
ok(true, 'STL Studio renders a generator');
await shot('deploy-stl-studio');
await page.locator('.studio-tabs a', { hasText: 'Mesh Studio' }).click();
await page.waitForURL(meshUrl);
await page.waitForFunction(() => window.__meshStudio, null, { timeout: 60000 });
ok(await page.evaluate(() => crossOriginIsolated), 'back in Mesh Studio: isolated again');

// ---------- service worker vs. redeploys ----------
const original = readFileSync(new URL('../../../../mesh-studio/index.html', import.meta.url), 'utf8');
await page.request.post(`${SITE}/__override?path=/mesh-studio/index.html`, { data: original.replace('<head>', '<head><meta name="build" content="redeploy-2">') });
await page.reload();
await page.waitForFunction(() => window.__meshStudio, null, { timeout: 60000 });
ok(await page.evaluate(() => document.querySelector('meta[name=build]')?.content === 'redeploy-2'), 'after a redeploy the very next load gets the new index.html (no stale page from the service worker)');
ok(await page.evaluate(() => crossOriginIsolated), 'still isolated after the redeploy');
await page.request.delete(`${SITE}/__override`);
// offline: the cached app still opens
await page.reload();
await page.waitForFunction(() => window.__meshStudio, null, { timeout: 60000 });
await context.setOffline(true);
await page.reload();
const offlineOk = await page.waitForFunction(() => window.__meshStudio && crossOriginIsolated, null, { timeout: 30000 }).then(() => true).catch(() => false);
ok(offlineOk, 'offline: Mesh Studio opens from the service-worker cache and stays isolated');
await context.setOffline(false);

const own = problems.filter((p) => !/\[on [^\]]*(\/stl-studio\/|localhost:\d+\/\])/.test(p) || /pageerror/.test(p) && /mesh-studio/.test(p));
console.log('--- console problems (Mesh Studio pages) ---\n' + (own.join('\n') || '(none)'));
ok(own.length === 0, 'no console errors on Mesh Studio pages');
await browser.close();
console.log(failed() ? `\n${failed()} FAILED` : '\nALL PASSED');
process.exitCode = failed() ? 1 : 0;
void FIX;
