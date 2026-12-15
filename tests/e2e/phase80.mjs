// Phase 80: finishing the Gizmo work left mid-task — Ctrl/Shift drag-axis constraint and
// PowerPoint-style snap-guide lines — plus two smaller gaps closed in the same pass: the
// optional project-picture (version thumbnail) checkbox, and a stable Mesh Studio object id
// written into exported 3MF files for other tools (slicer / printer agents) to reference.
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync } from 'node:fs';
import JSZip from 'jszip';
import { launch, ok, finish, settle } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4188/';
const { browser, page, problems } = await launch(BASE_URL);
const ms = (fn, arg) => page.evaluate(fn, arg);
const prim = async (kind, size, pos) => {
  await ms(({ kind, size }) => window.__meshStudio.tools.addPrimitive(kind, size, 32, 0), { kind, size });
  await settle(page);
  if (pos) await ms(({ pos }) => {
    const s = window.__meshStudio.scene.getState();
    const o = s.objects.at(-1);
    s.apply('move', { objects: s.objects.map((x) => (x.id === o.id ? { ...x, position: pos } : x)) });
  }, { pos });
};

// ---------- 1. constrainDrag (pure function): Ctrl locks X/Y, Shift locks Z, neither passes through ----------
const cd = (start, pos, ctrl, shift) => ms(({ start, pos, ctrl, shift }) => window.__meshStudio.constrainDrag(start, pos, ctrl, shift), { start, pos, ctrl, shift });
ok(JSON.stringify(await cd([1, 2, 3], [10, 20, 30], true, false)) === JSON.stringify([1, 2, 30]), 'Ctrl: X/Y snap back to the drag start, Z follows the drag');
ok(JSON.stringify(await cd([1, 2, 3], [10, 20, 30], false, true)) === JSON.stringify([10, 20, 3]), 'Shift: Z snaps back to the drag start, X/Y follow the drag');
ok(JSON.stringify(await cd([1, 2, 3], [10, 20, 30], false, false)) === JSON.stringify([10, 20, 30]), 'neither held: the dragged position passes through unchanged');
ok(JSON.stringify(await cd([1, 2, 3], [10, 20, 30], true, true)) === JSON.stringify([1, 2, 30]), 'both held: Ctrl wins');

// ---------- 2. snapToObjects reports the world coordinate each hit landed on (for the guide line) ----------
let r = await ms(() => window.__meshStudio.snapToObjects([0, 0, 0, 10, 10, 10], [[11.2, 0, 0, 21.2, 10, 10]], 'x', 2));
ok(Math.abs(r.dx - 1.2) < 1e-6 && /touching/.test(r.hits) && Math.abs(r.at.x - 11.2) < 1e-6, `touching snap reports its world coordinate (at.x=${r.at.x})`);
r = await ms(() => window.__meshStudio.snapToObjects([0.5, 0, 0, 10.5, 10, 10], [[0, 30, 0, 10, 40, 10]], 'xy', 2));
ok(Math.abs(r.at.x - 0) < 1e-6 && r.at.y === undefined, 'flush snap reports the matched edge; the unmatched axis has no guide value');

// ---------- 3. end-to-end: dragging the gizmo with Ctrl / Shift held constrains the move ----------
await prim('box', [20, 20, 20], [0, 0, 10]);
await page.keyboard.press('Escape');
await page.locator('[data-object-id]').first().click();
const canvas = await page.$('canvas');
const cb = await canvas.boundingBox();
const cx = cb.x + cb.width / 2, cy = cb.y + cb.height / 2;

/** Drags the gizmo's horizontal (X) arrow in top view, trying a few grab offsets; returns the final position. */
async function dragXHandle(dy) {
  await ms(() => window.__meshStudio.app.getState().requestCamera('top', 'selection'));
  await page.waitForTimeout(400);
  for (const dx of [50, 70, 90, 110]) {
    await page.mouse.move(cx + dx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + dx + 70, cy + dy, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);
  }
  return ms(() => window.__meshStudio.scene.getState().objects.at(-1).position);
}
/** Drags the gizmo's vertical (Z) arrow in front view; returns the final position. */
async function dragZHandle(dx) {
  await ms(() => window.__meshStudio.app.getState().requestCamera('front', 'selection'));
  await page.waitForTimeout(400);
  for (const dy of [40, 55, 70, 85]) {
    await page.mouse.move(cx + dx, cy - dy);
    await page.mouse.down();
    await page.mouse.move(cx + dx, cy - dy - 60, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);
  }
  return ms(() => window.__meshStudio.scene.getState().objects.at(-1).position);
}

const start = await ms(() => window.__meshStudio.scene.getState().objects.at(-1).position);

// Ctrl: the X arrow cannot move the object at all (X snaps straight back); the Z arrow still can.
await page.keyboard.down('Control');
const afterCtrlX = await dragXHandle(0);
await page.keyboard.up('Control');
ok(Math.abs(afterCtrlX[0] - start[0]) < 1e-6 && Math.abs(afterCtrlX[1] - start[1]) < 1e-6, `Ctrl+drag on the X arrow leaves X/Y unchanged (${start.slice(0, 2)} → ${afterCtrlX.slice(0, 2)})`);

await page.keyboard.down('Control');
const afterCtrlZ = await dragZHandle(0);
await page.keyboard.up('Control');
ok(afterCtrlZ[2] !== afterCtrlX[2] && Math.abs(afterCtrlZ[0] - afterCtrlX[0]) < 1e-6 && Math.abs(afterCtrlZ[1] - afterCtrlX[1]) < 1e-6, `Ctrl+drag on the Z arrow moves Z only (${afterCtrlX[2]} → ${afterCtrlZ[2]})`);

// Shift: the Z arrow cannot move the object (Z snaps straight back); the X arrow still can.
await page.keyboard.down('Shift');
const afterShiftZ = await dragZHandle(0);
await page.keyboard.up('Shift');
ok(Math.abs(afterShiftZ[2] - afterCtrlZ[2]) < 1e-6, `Shift+drag on the Z arrow leaves Z unchanged (${afterCtrlZ[2]} → ${afterShiftZ[2]})`);

await page.keyboard.down('Shift');
const afterShiftX = await dragXHandle(0);
await page.keyboard.up('Shift');
ok(Math.abs(afterShiftX[2] - afterShiftZ[2]) < 1e-6 && (afterShiftX[0] !== afterShiftZ[0] || afterShiftX[1] !== afterShiftZ[1]), `Shift+drag on the X arrow moves X/Y only, Z stays (${afterShiftZ[2]} → ${afterShiftX[2]})`);

// ---------- 4. snap-guide lines: dragging an object close to another populates alignGuides, and
// clear once the drag ends ----------
await page.keyboard.press('Escape');
await ms(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
await prim('box', [20, 20, 20], [0, 0, 10]);
await prim('box', [20, 20, 20], [40.2, 0, 10]); // 0.2 mm from touching the first box on X (within the 2 mm default snap distance)
await page.locator('[data-object-id]').nth(0).click();
await ms(() => window.__meshStudio.app.getState().requestCamera('top', 'selection'));
await page.waitForTimeout(400);
await page.mouse.move(cx, cy);
await page.mouse.down();
await page.mouse.move(cx + 28, cy, { steps: 10 }); // toward the second box, within snap range
await page.waitForTimeout(150);
const linesDuring = await ms(() => window.__meshStudio.alignGuides.getState().lines.length);
await page.mouse.up();
await page.waitForTimeout(150);
const linesAfter = await ms(() => window.__meshStudio.alignGuides.getState().lines.length);
ok(linesDuring > 0, `align guide line(s) show while snapping during a drag (${linesDuring})`);
ok(linesAfter === 0, 'align guide lines clear once the drag ends');

// ---------- 5. project-info picture: optional thumbnail on saved versions ----------
await ms(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
await ms(() => window.__meshStudio.app.getState().setPanelOpen('Versions / share', true));
await page.getByRole('tab', { name: 'Scene' }).click();
await page.waitForSelector('[data-testid=versions-panel]');
await prim('box', [20, 20, 20]);
ok(await ms(() => window.__meshStudio.settings.getState().embedProjectPicture) === true, 'project picture is embedded by default');
await page.fill('[data-testid=version-name]', 'With picture');
await page.click('[data-testid=version-save]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid=version-item]').length === 1);
const V = (fn, arg) => page.evaluate(async ({ fn, arg }) => { const v = await window.__meshStudio.versions(); return new Function('v', 'arg', `return (${fn})(v, arg)`)(v, arg); }, { fn: fn.toString(), arg });
let thumbs = await V((v) => v.useVersionStore.getState().versions.map((x) => x.thumbnail));
ok(thumbs[0].startsWith('data:image/jpeg'), 'with the setting on, the saved version carries a JPEG thumbnail');

await page.locator('#proj-embed-pic').click();
ok(await ms(() => window.__meshStudio.settings.getState().embedProjectPicture) === false, 'the checkbox turns the setting off');
await prim('sphere', [16, 16, 16]);
await page.fill('[data-testid=version-name]', 'No picture');
await page.click('[data-testid=version-save]');
await page.waitForFunction(() => document.querySelectorAll('[data-testid=version-item]').length === 2);
thumbs = await V((v) => v.useVersionStore.getState().versions.map((x) => x.thumbnail));
ok(thumbs[0] === '', 'with the setting off, the new version has no embedded picture');
ok(thumbs[1] !== '', 'the earlier version (saved while the setting was on) keeps its picture');
await page.locator('#proj-embed-pic').click(); // restore for later tests sharing this profile

// ---------- 6. 3MF export carries Mesh Studio's own stable object id ----------
await ms(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
await prim('box', [20, 20, 20]);
const objId = await ms(() => window.__meshStudio.scene.getState().objects.at(-1).id);
await page.keyboard.press('Control+e');
await page.selectOption('#ex-format', '3mf-std');
await page.getByRole('dialog').getByRole('radio', { name: 'All' }).click();
await page.locator('#ex-name').fill('idtest');
const DL = join(tmpdir(), 'mesh-studio-downloads-p80');
mkdirSync(DL, { recursive: true });
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: /^Export / }).click()]);
const path = join(DL, dl.suggestedFilename());
await dl.saveAs(path);
const zip = await JSZip.loadAsync(await (await import('node:fs/promises')).readFile(path));
const model = await zip.file('3D/3dmodel.model').async('string');
ok(model.includes(`<metadata name="MeshStudio:id">${objId}</metadata>`), `exported 3MF carries the scene object's own id (${objId})`);

await finish(browser, problems);
