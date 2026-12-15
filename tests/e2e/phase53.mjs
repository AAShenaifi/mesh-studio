// Phase 53: project version history (named versions with thumbnails in IndexedDB, restore, branch, compare)
// and sharing (one project file with every version, compressed link in the URL hash with a size limit).
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4173/';
const { browser, page, problems } = await launch(BASE_URL);
const ms = (fn, arg) => page.evaluate(fn, arg);
const prim = async (kind, size, segs = 32) => { await ms(({ kind, size, segs }) => window.__meshStudio.tools.addPrimitive(kind, size, segs, 0), { kind, size, segs }); await settle(page); };
const V = (fn, arg) => page.evaluate(async ({ fn, arg }) => { const v = await window.__meshStudio.versions(); return new Function('v', 'arg', `return (${fn})(v, arg)`)(v, arg); }, { fn: fn.toString(), arg });
const names = () => ms(() => window.__meshStudio.scene.getState().objects.map((o) => o.name));

// start clean (versions from an earlier run in this profile do not exist: fresh browser context)
await page.getByRole('tab', { name: 'Scene' }).click();
await ms(() => window.__meshStudio.app.getState().setPanelOpen('Versions / share', true));
await page.waitForSelector('[data-testid=versions-panel]');
ok((await page.locator('[data-testid=version-branch]').innerText()) === 'main', 'history starts on branch “main”');

await prim('box', [20, 20, 20]);
await page.fill('[data-testid=version-name]', 'First box');
await page.click('[data-testid=version-save]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid=version-item]').length === 1);
ok(true, 'version 1 saved from the panel');

await prim('sphere', [16, 16, 16]);
await page.fill('[data-testid=version-name]', 'Box and ball');
await page.click('[data-testid=version-save]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid=version-item]').length === 2);
const list = await V((v) => v.useVersionStore.getState().versions.map((x) => ({ id: x.id, name: x.name, branch: x.branch, parent: x.parentId, n: x.objects.length, tris: x.tris, thumb: x.thumbnail.slice(0, 23), at: x.createdAt })));
const [v2, v1] = list;
ok(v1.name === 'First box' && v2.name === 'Box and ball' && v2.parent === v1.id, `two versions, newest first, v2's parent is v1 (${list.map((x) => x.name).join(' / ')})`);
ok(list.every((x) => x.thumb === 'data:image/jpeg;base64,' && x.at > 0), 'each version has a JPEG thumbnail and a date');
ok(v1.n === 1 && v2.n === 2 && v2.tris > v1.tris, `object and triangle counts stored (${v1.n}/${v1.tris} → ${v2.n}/${v2.tris})`);
ok((await page.locator('[data-testid=version-item] img').count()) === 2, 'thumbnails show in the list');
await shot(page, 'p53-versions');

// compare v1 → v2 in the panel
const items = page.locator('[data-testid=version-item]');
await items.nth(1).getByRole('button', { name: 'Compare…' }).click();
await items.nth(0).getByRole('button', { name: 'Compare with this' }).click();
await page.waitForSelector('[data-testid=version-diff]');
const statuses = await page.locator('[data-testid=version-diff] tbody tr[data-status]').evaluateAll((rows) => rows.map((r) => `${r.dataset.status}:${r.cells[0].textContent.split(' (')[0]}`));
ok(statuses.includes('same:Box') && statuses.includes('added:Sphere'), `compare lists the objects (${statuses.join(', ')})`);
const diffText = await page.locator('[data-testid=version-diff]').innerText();
ok(diffText.includes(`+${(v2.tris - v1.tris).toLocaleString()}`), 'compare shows the triangle-count difference');

// edit, compare with the current scene
await ms(() => { const s = window.__meshStudio.scene.getState(); s.updateObject('Move', s.objects[0].id, { position: [50, 0, 10] }); });
const cmp = await V((v, id) => v.compareVersions(id, 'current'), v2.id);
ok(cmp.rows.find((r) => r.name === 'Box')?.status === 'moved', 'compare with current: the moved box shows as moved');

// restore v1 (undoable)
await items.nth(1).getByRole('button', { name: 'Restore' }).click();
await page.waitForFunction(() => window.__meshStudio.scene.getState().objects.length === 1);
ok((await names()).join() === 'Box', 'restore brings back version 1');
await ms(() => window.__meshStudio.scene.getState().undo());
ok((await names()).length === 2, 'undo returns to the scene before the restore');

// branch from v2
await items.nth(0).getByRole('button', { name: 'Branch' }).click();
await page.fill('[aria-label="Branch name"]', 'experiment');
await page.getByRole('button', { name: 'Create' }).click();
await page.waitForFunction(() => document.querySelector('[data-testid=version-branch]')?.textContent === 'experiment');
ok(true, 'branch “experiment” is now current');
await prim('cylinder', [10, 10, 30]);
await page.fill('[data-testid=version-name]', 'With pillar');
await page.click('[data-testid=version-save]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid=version-item]').length === 3);
const v3 = (await V((v) => v.useVersionStore.getState().versions[0]));
ok(v3.branch === 'experiment' && v3.parentId === v2.id && v3.objects.length === 3, `the new version is on the branch and descends from the branched version (${v3.branch}, ${v3.objects.length} objects)`);
const dup = await V((v, id) => v.branchFromVersion(id, 'experiment'), v1.id);
ok(dup === false, 'a branch name cannot be used twice');
await ms(() => window.__meshStudio.app.getState().setNotice(null));

// ---------- share link ----------
await page.click('[data-testid=share-link]');
await page.waitForSelector('[data-testid=share-link-text]');
const url = await page.locator('[data-testid=share-link-text]').inputValue();
ok(url.includes('#project=') && url.length < 64 * 1024 + 200, `share link made (${(url.length / 1024).toFixed(1)} KB)`);
const p2 = await browser.contexts()[0].newPage();
const p2problems = [];
p2.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/THREE\.Clock|has been deprecated|KHR_parallel_shader_compile/.test(m.text())) p2problems.push(m.text()); });
await p2.goto(url);
await p2.waitForFunction(() => window.__meshStudio && window.__meshStudio.scene.getState().objects.length === 3, null, { timeout: 30000 });
const opened = await p2.evaluate(() => ({ names: window.__meshStudio.scene.getState().objects.map((o) => o.name).sort().join(), hash: location.hash, tris: window.__meshStudio.scene.getState().objects.reduce((a, o) => a + o.faceColors.length, 0) }));
ok(opened.names === 'Box,Cylinder,Sphere' && opened.hash === '' && opened.tris === v3.tris, `the link opens the same 3 objects in a new tab (${opened.names}, ${opened.tris} tris), hash cleared`);
ok(p2problems.length === 0, `no console problems in the opened link (${p2problems.join(' | ')})`);
await p2.close();

// too big for a link: clear error
await prim('sphere', [80, 80, 80], 400);
await page.click('[data-testid=share-link]');
await page.waitForSelector('[data-testid=share-link-error]');
const err = await page.locator('[data-testid=share-link-error]').innerText();
ok(/too big for a link/.test(err) && /KB/.test(err) && /Save project file/.test(err), `too-big project explains itself (“${err.slice(0, 90)}…”)`);
await ms(() => window.__meshStudio.scene.getState().undo());

// broken link
const bad = await V(async (v) => { const ok = await v.openSharedLink('#project=AAAA'); return { ok, err: window.__meshStudio.app.getState().error }; });
ok(!bad.ok && /could not be opened/.test(bad.err ?? ''), `a broken link gives a message (“${bad.err}”)`);
await ms(() => window.__meshStudio.app.getState().dismissError());

// ---------- one file with the whole history ----------
const sizes = await V(async (v) => {
  const blob = await v.projectFileWithHistory();
  const ids = v.useVersionStore.getState().versions.map((x) => x.id);
  for (const id of ids) await v.deleteVersion(id);
  const empty = v.useVersionStore.getState().versions.length;
  const added = await v.importVersionsFrom(blob);
  const back = v.useVersionStore.getState().versions.map((x) => `${x.name}@${x.branch}`).sort();
  const data = await v.loadVersionData(v.useVersionStore.getState().versions.find((x) => x.name === 'With pillar').id);
  return { size: blob.size, empty, added, back, n: data.objects.length };
});
ok(sizes.empty === 0 && sizes.added === 3 && sizes.n === 3, `project file carries all versions: deleted → re-imported ${sizes.added} (${sizes.back.join(', ')})`);
// and through the normal Open path (the loader imports the history too)
const viaOpen = await V(async (v) => {
  const blob = await v.projectFileWithHistory();
  for (const x of v.useVersionStore.getState().versions) await v.deleteVersion(x.id);
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
});
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open', exact: true }).click()]);
await chooser.setFiles({ name: 'history.meshstudio', mimeType: 'application/zip', buffer: Buffer.from(viaOpen) });
await settle(page);
await page.waitForFunction(() => document.querySelectorAll('[data-testid=version-item]').length === 3, null, { timeout: 15000 }).catch(() => {});
ok((await page.locator('[data-testid=version-item]').count()) === 3, 'opening that file brings the versions into the list');

// versions survive a reload (IndexedDB)
await page.reload();
await page.waitForFunction(() => window.__meshStudio);
const after = await V(async (v) => (await v.refreshVersions()).length);
ok(after === 3, `versions are still there after reloading the page (${after})`);

// delete from the panel
await page.getByRole('tab', { name: 'Scene' }).click();
await ms(() => window.__meshStudio.app.getState().setPanelOpen('Versions / share', true));
await page.waitForSelector('[data-testid=version-item]');
await page.getByRole('button', { name: 'Delete version First box' }).click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid=version-item]').length === 2);
ok(true, 'a version can be deleted');

await finish(browser, problems);
