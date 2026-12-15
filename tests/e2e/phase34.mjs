// Phase 34: negative parts kept editable in 3MF (PrusaSlicer / Bambu Studio negative volumes) and read back as negative parts.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { launch, ok, finish, settle } from './harness.mjs';

const JSZip = createRequire(import.meta.url)('jszip');
const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);

await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [30, 20, 10], 64, 0));
await settle(page);
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('cylinder', [8, 8, 30], 32, 0));
await settle(page);
await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const [box, cyl] = s.objects;
  s.apply('neg', { objects: [box, { ...cyl, role: 'negative', name: 'Hole cutter', position: [box.position[0] + 5, box.position[1], box.position[2]] }], selectedIds: [] });
});
const boxTris = await page.evaluate(() => window.__meshStudio.scene.getState().objects[0].faceColors.length);
const cylTris = await page.evaluate(() => window.__meshStudio.scene.getState().objects[1].faceColors.length);

const exportFile = async () => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: /^Export / }).click()]);
  return readFileSync(await dl.path());
};
await page.keyboard.press('Control+e');
await page.locator('#ex-format').selectOption('3mf');
ok(await page.locator('#ex-neg').isChecked(), 'the export dialog offers “Keep negative parts editable” (on)');
let zip = await JSZip.loadAsync(await exportFile());
const cfg = await zip.file('Metadata/Slic3r_PE_model.config')?.async('string');
ok(!!cfg && /volume_type" value="NegativeVolume"/.test(cfg) && /volume_type" value="ModelPart"/.test(cfg), 'Slic3r_PE_model.config lists a model part and a negative volume');
ok(new RegExp(`firstid="${boxTris}" lastid="${boxTris + cylTris - 1}"`).test(cfg), 'the negative volume covers the cutter triangles');
let model = await zip.file('3D/3dmodel.model').async('string');
ok((model.match(/<object /g) || []).length === 1 && (model.match(/<triangle /g) || []).length === boxTris + cylTris, 'one object holds the box and the uncut cutter');
const path = '/tmp/mesh-studio-neg.3mf';
(await import('node:fs')).writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));

// reading it back gives a normal part and a negative part in the same place
const before = await page.evaluate(() => window.__meshStudio.scene.getState().objects.map((o) => window.__meshStudio.geo.worldBox(o)).map((b) => [b.min.x, b.min.y, b.min.z]));
await page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open', exact: true }).click()]);
await chooser.setFiles(path);
await settle(page);
const back = await page.evaluate(() => window.__meshStudio.scene.getState().objects.map((o) => ({ role: o.role ?? 'normal', tris: o.faceColors.length, min: (() => { const b = window.__meshStudio.geo.worldBox(o); return [b.min.x, b.min.y, b.min.z]; })() })));
ok(back.length === 2 && back[0].role === 'normal' && back[1].role === 'negative', 'reopened as a part plus a negative part: ' + back.map((b) => b.role).join(', '));
ok(back[0].tris === boxTris && back[1].tris === cylTris, 'triangles split correctly between the two');
const rel = (a, b) => a.map((v, i) => v - b[i]);
const dBefore = rel(before[1], before[0]), dAfter = rel(back[1].min, back[0].min);
ok(dBefore.every((v, i) => Math.abs(v - dAfter[i]) < 1e-3), 'the cutter keeps its place relative to the box');

// switched off: the hole is cut and no config is written
await page.keyboard.press('Control+e');
await page.locator('#ex-format').selectOption('3mf');
await page.locator('#ex-neg').click();
zip = await JSZip.loadAsync(await exportFile());
model = await zip.file('3D/3dmodel.model').async('string');
ok(!zip.file('Metadata/Slic3r_PE_model.config') && (model.match(/<object /g) || []).length === 1 && (model.match(/<triangle /g) || []).length > boxTris, 'switched off, the cutter is cut out before saving');

await finish(browser, problems);
