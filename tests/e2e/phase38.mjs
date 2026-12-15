// Phase 38: Model workspace extras — workspace tabs, copy / cut / paste (objects and pasted images),
// the floating parameter box for generated objects, the lithophane maker (every shape closed and
// watertight, re-tune from the overlay), and assembly tools (flush / concentric mates, materials,
// bill of materials, interference check).
import { launch, ok, finish, settle, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const count = () => page.evaluate(() => window.__meshStudio.scene.getState().objects.length);

// ---- workspace tabs
for (const w of ['cad', 'slice', 'model']) {
  await page.click(`[data-workspace="${w}"]`);
  await page.waitForTimeout(w === 'model' ? 300 : 2500);
  ok(await page.evaluate((w) => window.__meshStudio.app.getState().workspace === w, w), `workspace tab ${w} opens`);
}
ok(await page.isVisible('[data-testid="viewport"]'), 'Model viewport is back after switching tabs');

// ---- generator: parameters float over the model
await page.getByRole('tab', { name: 'Create' }).click();
await page.click('[data-generator="vase"]');
await page.waitForSelector('[data-testid="edit-overlay"]', { timeout: 60000 });
ok(true, 'generating a model opens the floating parameter box');
ok(await page.isVisible('[data-testid="generator-params-overlay"]'), 'the box holds the generator parameters');
const h0 = await page.evaluate(() => { const o = window.__meshStudio.scene.getState().objects[0]; const b = window.__meshStudio.geo.worldBox(o); return b.max.z - b.min.z; });
await page.locator('[data-testid="edit-overlay"] #gp-height').fill('80');
await page.waitForFunction(() => { const o = window.__meshStudio.scene.getState().objects[0]; const b = window.__meshStudio.geo.worldBox(o); return Math.abs(b.max.z - b.min.z - 80) < 1; }, null, { timeout: 60000 });
ok(true, `editing a value in the box re-renders the model (${h0.toFixed(0)} → 80 mm tall)`);
await page.click('[data-testid="edit-overlay"] button[aria-label="Minimise"]');
ok(await page.isVisible('[data-testid="edit-overlay-open"]'), 'the box minimises to a pill');
await page.click('[data-testid="edit-overlay-open"]');
ok(await page.isVisible('[data-testid="edit-overlay"]'), '…and opens again');
await page.getByRole('tab', { name: 'Scene' }).click();
ok(await page.isVisible('[data-testid="edit-params"]'), 'Selection panel has an "Edit parameters" button');
await shot(page, 'p38-overlay');

// ---- copy / cut / paste
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.select([s.objects[0].id]); });
let n = await count();
await page.locator('[data-testid="viewport"] canvas').focus().catch(() => {});
await page.keyboard.press('Control+c');
await page.keyboard.press('Control+v');
await page.waitForTimeout(300);
ok((await count()) === n + 1, 'Ctrl+C, Ctrl+V pastes a copy');
await page.keyboard.press('Control+v');
await page.waitForTimeout(300);
ok((await count()) === n + 2, 'pasting again makes another copy');
const pos = await page.evaluate(() => window.__meshStudio.scene.getState().objects.map((o) => o.position[0]));
ok(new Set(pos.map((x) => x.toFixed(1))).size === pos.length, 'each paste is offset (copies do not overlap)');
await page.keyboard.press('Control+x');
await page.waitForTimeout(200);
ok((await count()) === n + 1, 'Ctrl+X cuts the selection');
await page.getByRole('button', { name: /^Copy/ }).first().isVisible();
// pasting an image from the system clipboard opens the lithophane maker
await page.evaluate(async () => {
  const c = new OffscreenCanvas(64, 48); const g = c.getContext('2d'); g.fillStyle = '#444'; g.fillRect(0, 0, 64, 48); g.fillStyle = '#fff'; g.fillRect(16, 12, 32, 24);
  const blob = await c.convertToBlob({ type: 'image/png' });
  const dt = new DataTransfer(); dt.items.add(new File([blob], 'clip.png', { type: 'image/png' }));
  document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
});
await page.waitForSelector('[data-testid="litho-dialog"]', { timeout: 10000 });
ok(true, 'pasting a picture opens the lithophane maker');
await page.keyboard.press('Escape');

// ---- lithophane shapes: closed, watertight, right size
const lith = await page.evaluate(async () => {
  const L = await window.__meshStudio.litho();
  const blob = await L.sampleImage();
  const img = await L.grayOf(blob, 200);
  const out = {};
  for (const shape of ['flat', 'rounded', 'circle', 'oval', 'heart', 'hexagon', 'outer', 'inner', 'cylinder', 'lamp', 'globe']) {
    for (const extra of shape === 'flat' || shape === 'heart' ? [{}, { hanger: true, stand: 8 }] : [{}]) {
      const s = { ...L.useLithoStore.getState().settings, shape, ...extra, resolution: 0.8 };
      const m = L.buildLitho(img, s, 0.8);
      const ms = window.__meshStudio;
      const o = { id: 'x', name: 'x', geometry: null, faceColors: new Uint16Array(m.triangles), position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true, source: { kind: 'tool' } };
      void o;
      // topology check on the raw soup
      const pos = m.positions;
      const key = (i) => `${pos[i].toFixed(4)},${pos[i + 1].toFixed(4)},${pos[i + 2].toFixed(4)}`;
      const ids = new Map(); const vid = (i) => { const k = key(i); let v = ids.get(k); if (v === undefined) { v = ids.size; ids.set(k, v); } return v; };
      const edges = new Map(); let vol = 0;
      for (let t = 0; t < pos.length; t += 9) {
        const a = vid(t), b = vid(t + 3), c = vid(t + 6);
        for (const [p, q] of [[a, b], [b, c], [c, a]]) { const k = `${p},${q}`; edges.set(k, (edges.get(k) ?? 0) + 1); }
        vol += (pos[t] * (pos[t + 4] * pos[t + 8] - pos[t + 5] * pos[t + 7]) - pos[t + 1] * (pos[t + 3] * pos[t + 8] - pos[t + 5] * pos[t + 6]) + pos[t + 2] * (pos[t + 3] * pos[t + 7] - pos[t + 4] * pos[t + 6])) / 6;
      }
      let open = 0;
      for (const [k, c] of edges) { const [p, q] = k.split(','); if (c !== 1 || edges.get(`${q},${p}`) !== 1) open++; }
      out[shape + (extra.hanger ? '+hanger+stand' : '')] = { open, vol: Math.round(vol), size: m.size.map((x) => Math.round(x)) };
      void ms;
    }
  }
  return out;
});
for (const [k, r] of Object.entries(lith)) ok(r.open === 0 && r.vol > 0, `lithophane ${k}: closed solid, outward (${r.vol} mm³, ${r.size.join(' × ')} mm)`);
ok(lith.flat.size[0] === 106, `flat: picture 100 mm + 3 mm frame each side = 106 mm wide (${lith.flat.size[0]})`);
ok(lith['flat+hanger+stand'].size[1] === 8, `the foot makes it stand: 8 mm deep (${lith['flat+hanger+stand'].size[1]})`);

// full build through the dialog, then re-tune from the overlay
await page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [] }));
await page.getByRole('tab', { name: 'Create' }).click();
await page.click('[data-testid="litho-sample"]');
await page.waitForSelector('[data-testid="litho-dialog"]');
await page.click('[data-shape="cylinder"]');
await page.waitForFunction(() => /mm/.test(document.querySelector('[data-testid="litho-stats"]')?.textContent || ''), null, { timeout: 30000 });
await page.locator('#lt-res').fill('0.5');
await page.click('[data-testid="litho-make"]');
await page.waitForFunction(() => window.__meshStudio.scene.getState().objects.some((o) => /Lithophane/.test(o.name)), null, { timeout: 120000 });
await settle(page);
const lo = await page.evaluate(async () => { const ms = window.__meshStudio; const o = ms.scene.getState().objects[0]; const a = await ms.analyze(o); const b = ms.geo.worldBox(o); return { w: a.watertight, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z] }; });
ok(lo.w && Math.abs(lo.size[0] - 80) < 1, `cylinder lithophane made: watertight, Ø${lo.size[0].toFixed(1)} mm`);
await page.waitForSelector('[data-testid="edit-overlay"]');
await page.click('[data-testid="edit-overlay-action"]');
await page.waitForSelector('[data-testid="litho-dialog"]');
ok(await page.locator('[data-shape="cylinder"][aria-pressed="true"]').count() === 1, 'the lithophane re-opens with its settings for re-tuning');
await page.keyboard.press('Escape');
await shot(page, 'p38-litho');

// ---- assembly: flush and concentric mates, materials, BOM, interference
const asm = await page.evaluate(async () => {
  const ms = window.__meshStudio;
  ms.scene.setState({ objects: [], selectedIds: [] });
  await ms.tools.addPrimitive('box', [40, 40, 10], 32, 0);
  await ms.tools.addPrimitive('cylinder', [10, 10, 30], 48, 1);
  const s = ms.scene.getState();
  const [plate, pin] = s.objects;
  const A = await ms.assembly();
  const bp = ms.geo.worldBox(plate), bn = ms.geo.worldBox(pin);
  // flush: the pin's bottom face onto the plate's top face
  const top = { objectId: plate.id, type: 'plane', normal: [0, 0, 1], origin: [(bp.min.x + bp.max.x) / 2, (bp.min.y + bp.max.y) / 2, bp.max.z] };
  const bottom = { objectId: pin.id, type: 'plane', normal: [0, 0, -1], origin: [(bn.min.x + bn.max.x) / 2, (bn.min.y + bn.max.y) / 2, bn.min.z] };
  const flushed = A.mateTransform(pin, bottom, top, 'flush', false, 0);
  const bf = ms.geo.worldBox(flushed);
  // concentric: the pin's circle onto a circle in the middle of the plate, pointing down into it
  const pinCircle = { objectId: pin.id, type: 'circle', center: [(bn.min.x + bn.max.x) / 2, (bn.min.y + bn.max.y) / 2, bn.min.z], normal: [0, 0, 1], radius: 5 };
  const hole = { objectId: plate.id, type: 'circle', center: [(bp.min.x + bp.max.x) / 2, (bp.min.y + bp.max.y) / 2, bp.max.z], normal: [0, 0, 1], radius: 5 };
  const conc = A.mateTransform(pin, pinCircle, hole, 'concentric', false, 0);
  const bc = ms.geo.worldBox(conc);
  return {
    flushZ: bf.min.z - bp.max.z,
    concXY: [(bc.min.x + bc.max.x) / 2 - (bp.min.x + bp.max.x) / 2, (bc.min.y + bc.max.y) / 2 - (bp.min.y + bp.max.y) / 2],
    err: A.mateTransform(pin, pinCircle, top, 'flush', false, 0),
  };
});
ok(Math.abs(asm.flushZ) < 1e-3, `flush mate puts the pin on the plate's top face (gap ${asm.flushZ.toFixed(4)} mm)`);
ok(Math.hypot(...asm.concXY) < 1e-3, `concentric mate lines the pin up with the hole axis (off by ${Math.hypot(...asm.concXY).toFixed(4)} mm)`);
ok(typeof asm.err === 'string', 'a mate between the wrong feature kinds is refused: ' + asm.err);
await page.getByRole('tab', { name: 'Scene' }).click();
await page.locator('[data-panel="Assembly & materials"] summary').click();
await page.waitForSelector('[data-testid="assembly-panel"]');
ok(await page.isVisible('[data-testid="mate-tool"]'), 'mate tool is available for two or more parts');
await page.click('[data-testid="mate-tool"]');
ok(await page.evaluate(() => window.__meshStudio.app.getState().activeTool === 'mate'), 'mate tool turns on');
await page.click('[data-testid="mate-tool"]');
// materials and BOM
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.select([s.objects[0].id]); });
await page.locator('[data-testid="assembly-panel"] select[aria-label="Material"]').selectOption('al6061');
await page.waitForTimeout(200);
const bom = await page.textContent('[data-testid="bom"]');
ok(/Aluminium 6061/.test(bom), 'the material shows in the bill of materials');
const total = parseFloat(await page.textContent('[data-testid="bom-total"]'));
const expect = 40 * 40 * 10 / 1000 * 2.7 + Math.PI * 25 * 30 / 1000 * 1.24;
ok(Math.abs(total - expect) < 0.5, `BOM mass is right: ${total} g (want ≈ ${expect.toFixed(1)} g)`);
// interference: move the pin into the plate
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); const [p, q] = s.objects; s.updateObject('move', q.id, { position: [p.position[0], p.position[1], p.position[2]] }); });
await page.getByRole('button', { name: 'Check interference' }).click();
await page.waitForSelector('[data-testid="clashes"]', { timeout: 30000 });
ok(/overlap/.test(await page.textContent('[data-testid="clashes"]')), 'interference check finds the overlapping parts');
await shot(page, 'p38-assembly');

await finish(browser, problems);
