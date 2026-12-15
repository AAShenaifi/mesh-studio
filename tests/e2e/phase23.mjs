// Phase 23: project save / restore — autosave survives a reload, .meshstudio files round-trip, autosave can be switched off.
import { readFileSync } from 'node:fs';
import { launch, ok, finish, settle, shot, sceneState } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);

await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [30, 20, 10], 64, 0));
await settle(page);
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('cylinder', [12, 12, 25], 48, 0));
await settle(page);
// rename, move and recolour so the restore has something to prove
await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const [a, b] = s.objects;
  s.setPalette('Add colour', [...s.palette, '#12ab34']);
  const st = window.__meshStudio.scene.getState();
  const col = st.palette.length - 1;
  const colors = new Uint16Array(b.faceColors.length).fill(col);
  st.apply('Edit', { objects: st.objects.map((o) => (o.id === a.id ? { ...o, name: 'Box keeper', position: [11, 22, 5] } : o.id === b.id ? { ...o, faceColors: colors } : o)) });
});
const before = await sceneState(page);
const beforeColour = await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); return s.palette[s.objects[1].faceColors[0]]; });
await page.evaluate(() => window.__meshStudio.project.flush());
ok(await page.evaluate(() => !!window.__meshStudio.project.store.getState().lastSaved), 'autosave reports a save time');

await page.reload();
await page.waitForFunction(() => window.__meshStudio && window.__meshStudio.project.store.getState().ready);
await settle(page);
const after = await sceneState(page);
ok(after.objects.length === 2, 'reload restores both objects: ' + after.objects.length);
ok(after.objects[0]?.name === 'Box keeper' && after.objects[0].position.join() === '11,22,5', 'name and position survive the reload');
ok(after.objects.map((o) => o.tris).join() === before.objects.map((o) => o.tris).join(), 'meshes survive the reload (same triangle counts)');
const afterColour = await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); return s.palette[s.objects[1].faceColors[0]]; });
ok(afterColour === beforeColour && afterColour === '#12ab34', 'painted colour survives the reload: ' + afterColour);
ok(after.past === 0, 'undo history starts fresh after a restore');
ok(/Restored your last session/.test(await page.evaluate(() => JSON.stringify(window.__meshStudio.app.getState().status))), 'status says the session was restored');

// .meshstudio project file: Ctrl+S downloads it, opening it brings the scene back
const [dl] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
const path = await dl.path();
ok(dl.suggestedFilename().endsWith('.meshstudio'), 'Ctrl+S saves a .meshstudio file: ' + dl.suggestedFilename());
const size = readFileSync(path).length;
ok(size > 500, 'project file has content: ' + size + ' bytes');
await page.getByRole('tab', { name: 'Scene' }).click();
await page.evaluate(() => window.__meshStudio.app.getState().setPanelOpen('Project', true));
await page.locator('[data-panel="Project"]').getByRole('button', { name: 'New empty scene' }).click();
ok((await sceneState(page)).objects.length === 0, 'New empty scene clears it');
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open', exact: true }).click()]);
await chooser.setFiles(path.endsWith('.meshstudio') ? path : [{ name: 'project.meshstudio', mimeType: 'application/zip', buffer: readFileSync(path) }]);
await settle(page);
const opened = await sceneState(page);
ok(opened.objects.length === 2 && opened.objects.some((o) => o.name === 'Box keeper'), 'opening the project file brings both objects back');
const openedColour = await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); const o = s.objects.find((x) => x.name !== 'Box keeper'); return s.palette[o.faceColors[0]]; });
ok(openedColour === '#12ab34', 'colours come back from the project file');
await shot(page, 'p23-project');

// switching autosave off: a reload starts empty
await page.locator('#proj-auto').click();
ok(/Autosave is off/.test(await page.getByTestId('project-status').innerText()), 'status warns when autosave is off');
page.once('dialog', (d) => d.accept());
await page.reload();
await page.waitForFunction(() => window.__meshStudio && window.__meshStudio.project.store.getState().ready);
await settle(page);
ok((await sceneState(page)).objects.length === 0, 'with autosave off nothing is restored');
await page.evaluate(() => window.__meshStudio.project.store.getState().setAutosave(true));

// broken file gives a clear message
const [ch2] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open', exact: true }).click()]);
await ch2.setFiles([{ name: 'broken.meshstudio', mimeType: 'application/zip', buffer: Buffer.from('not a zip') }]);
await settle(page);
ok(/not a Mesh Studio project/.test(await page.evaluate(() => window.__meshStudio.app.getState().error || '')), 'a broken project file explains itself');
await page.evaluate(() => window.__meshStudio.app.getState().dismissError());

await finish(browser, problems);
