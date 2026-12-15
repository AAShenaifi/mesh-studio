// Phase 52: Model tools — shaped cuts (wave / zigzag / dovetail / step, clearance), local box cut, scaling with a
// fixed side, gizmo snapping + angle guides, face to axis/bed, round to whole mm, measure-to-place, arrange by true
// footprints (parts nest in a ring) + auto-arrange, text orientation + quick align.
import { launch, ok, finish, settle, reset, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4173/';
const { browser, page, problems } = await launch(BASE_URL);
const ms = (fn, arg) => page.evaluate(fn, arg);
const prim = async (kind, size, segs = 64) => { await ms(({ kind, size, segs }) => window.__meshStudio.tools.addPrimitive(kind, size, segs, 0), { kind, size, segs }); await settle(page); };
const objs = () => ms(() => window.__meshStudio.scene.getState().objects.map((o) => { const b = window.__meshStudio.geo.worldBox(o); return { id: o.id, name: o.name, min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z], position: o.position, rotation: o.rotation }; }));
const analyzeAll = () => ms(async () => { const ms = window.__meshStudio; return Promise.all(ms.scene.getState().objects.map(async (o) => { const a = await ms.analyze(o); return { name: o.name, w: a.watertight, m: a.manifold, v: a.volume }; })); });
const selectIdx = (i) => ms((i) => { const s = window.__meshStudio.scene.getState(); s.select([s.objects.at(i).id]); }, i);
const setPos = (i, p) => ms(({ i, p }) => { const s = window.__meshStudio.scene.getState(); s.updateObject('place', s.objects.at(i).id, { position: p }); }, { i, p });
const fillNum = async (sel, v) => { await page.fill(sel, String(v)); await page.press(sel, 'Enter'); };
const open = (title) => ms((t) => window.__meshStudio.app.getState().setPanelOpen(t, true), title);
const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;

await page.getByRole('tab', { name: 'Edit' }).click();

// ---------- 1/2. shaped cut through the UI: wave ----------
await prim('box', [40, 40, 20]);
await selectIdx(-1);
await page.getByRole('button', { name: /Start cut on/ }).click();
await page.waitForSelector('[data-testid=cut-shape]');
await page.selectOption('#cut-profile', 'wave');
await fillNum('#cut-amp', 4);
await fillNum('#cut-period', 10);
await fillNum('#cut-clear', 0);
await shot(page, 'p52-wave-preview');
await page.getByRole('button', { name: 'Cut', exact: true }).click();
await settle(page);
let a = await analyzeAll();
let o = await objs();
ok(a.length === 2 && a.every((x) => x.w && x.m), `wave cut → 2 watertight, manifold halves (${a.map((x) => `${x.name}: ${x.w}/${x.m}`).join(', ')})`);
ok(near(a[0].v + a[1].v, 32000, 32), `halves add up to the original volume (${(a[0].v + a[1].v).toFixed(1)} of 32000 mm³)`);
const top = o.find((x) => x.name.includes('(top)')), bot = o.find((x) => x.name.includes('(bottom)'));
ok(top && bot && top.min[2] < 8.2 && bot.max[2] > 11.8, `the cut surface waves ±2 mm around z = 10 (top min ${top?.min[2].toFixed(2)}, bottom max ${bot?.max[2].toFixed(2)})`);
await shot(page, 'p52-wave-cut');

// kernel checks on a fresh box for every profile: fit (no overlap), volumes, clearance, dovetail lock
await reset(page);
await prim('box', [40, 30, 20]);
const boxId = (await objs())[0].id;
const base = { normal: [0, 0, 1], origin: [0, 0, 10], u: [1, 0, 0], amplitude: 4, period: 10, clearance: 0 };
for (const profile of ['wave', 'zigzag', 'dovetail', 'step']) {
  const r = await ms(async ({ id, args }) => (await window.__meshStudio.modeltools()).shapedCutRaw(id, args), { id: boxId, args: { ...base, profile, probe: { lift: 2, slide: 3 } } });
  const sum = r.volumes[0] + r.volumes[1];
  ok(Math.abs(sum - r.volumes[2]) < r.volumes[2] * 1e-4 && r.overlap < 1e-3, `${profile}: halves fit exactly (sum ${sum.toFixed(1)} / ${r.volumes[2].toFixed(1)}, overlap ${r.overlap.toFixed(4)})`);
  ok(r.probe.slide < 1e-3, `${profile}: the halves can slide apart along the ridges (overlap ${r.probe.slide.toFixed(4)})`);
  if (profile === 'dovetail') ok(r.probe.lift > 10, `dovetail: lifting the top half straight up collides (${r.probe.lift.toFixed(1)} mm³) → a sliding, locked joint`);
  if (profile === 'wave') ok(r.probe.lift < 1e-3, `wave: the top half lifts straight off (overlap ${r.probe.lift.toFixed(4)})`);
  const c = await ms(async ({ id, args }) => (await window.__meshStudio.modeltools()).shapedCutRaw(id, args), { id: boxId, args: { ...base, profile, clearance: 0.3 } });
  const lost = c.volumes[2] - c.volumes[0] - c.volumes[1];
  ok(lost > 30 * 20 * 0.3 * 0.9 && c.overlap < 1e-3 && c.genus.every((g) => g === 0), `${profile}: 0.3 mm clearance leaves an even gap (${lost.toFixed(1)} mm³ removed, genus ${c.genus.join('/')})`);
}
const bad = await ms(async (id) => { try { await (await window.__meshStudio.modeltools()).shapedCutRaw(id, { normal: [0, 0, 1], origin: [0, 0, 10], u: [1, 0, 0], profile: 'dovetail', amplitude: 4, period: 4, clearance: 1 }); return 'no error'; } catch (e) { return e.message; } }, boxId);
ok(/clearance is too large/.test(bad), `impossible dovetail settings give a clear message (“${bad}”)`);

// ---------- 1. local cut through the UI ----------
await selectIdx(0);
await page.getByRole('button', { name: /Start cut on/ }).click();
await page.selectOption('#cut-profile', 'flat');
await page.click('#cut-local');
await fillNum('#cut-box-w', 10);
await fillNum('#cut-box-l', 8);
await fillNum('#cut-box-h', 5);
await fillNum('#cut-clear', 0);
await shot(page, 'p52-local-preview');
await page.getByRole('button', { name: 'Cut', exact: true }).click();
await settle(page);
a = await analyzeAll();
const piece = a.find((x) => x.name.includes('cut-out')), rest = a.find((x) => x.name.includes('(rest)'));
ok(piece && rest && near(piece.v, 400, 0.5) && near(rest.v, 24000 - 400, 0.5), `local cut takes out only the 10 × 8 × 5 box (${piece?.v.toFixed(1)} mm³; rest ${rest?.v.toFixed(1)})`);
ok(a.every((x) => x.w && x.m), 'both local-cut parts are watertight');
o = await objs();
const po = o.find((x) => x.name.includes('cut-out'));
ok(po && near(po.min[2], 10, 0.01) && near(po.max[2], 15, 0.01) && near(po.max[0] - po.min[0], 10, 0.01), `the cut-out sits on the plane, 5 mm tall (${po?.min[2].toFixed(2)} … ${po?.max[2].toFixed(2)})`);
await page.click('#cut-local').catch(() => {});

// ---------- 3. scale with a fixed side ----------
await reset(page);
await prim('box', [20, 20, 20]);
await setPos(0, [10, 5, 10]);
await selectIdx(0);
let before = (await objs())[0];
await page.locator('[aria-label="Fixed side X"]').getByRole('radio', { name: 'Left' }).click();
await page.getByRole('radio', { name: 'Exact size' }).click().catch(() => {});
await page.click('#rs-keep');
await fillNum('#rs-x', 50);
let after = (await objs())[0];
ok(near(after.min[0], before.min[0]) && near(after.max[0] - after.min[0], 50) && near(after.min[2], 0), `X stretched to 50 mm with the left side held (left ${before.min[0].toFixed(2)} → ${after.min[0].toFixed(2)})`);
await page.locator('[aria-label="Fixed side X"]').getByRole('radio', { name: 'Right' }).click();
before = after;
await fillNum('#rs-x', 30);
after = (await objs())[0];
ok(near(after.max[0], before.max[0]) && near(after.max[0] - after.min[0], 30), `then shrunk to 30 mm with the right side held (right ${before.max[0].toFixed(2)} → ${after.max[0].toFixed(2)})`);
await page.locator('[aria-label="Fixed side Z"]').getByRole('radio', { name: 'Top' }).click();
before = after;
await page.getByRole('radio', { name: 'Percent' }).click();
await fillNum('#rs-pct', 50);
await page.getByRole('button', { name: 'Apply 50%' }).click();
after = (await objs())[0];
ok(near(after.max[2], before.max[2]) && near(after.max[2] - after.min[2], 10) && near(after.max[0], before.max[0]), `50 % with top + right held keeps the top at ${after.max[2].toFixed(2)} and the right side at ${after.max[0].toFixed(2)}`);

// ---------- 4. snapping, angle guides, face to axis / bed, round to whole mm ----------
await open('Snap / align to axis');
await page.waitForSelector('[data-testid=snap-align]');
await page.click('#sa-snap');
await page.getByRole('radio', { name: '45°' }).click();
let st = await ms(() => { const s = window.__meshStudio.settings.getState(); return { snap: s.snap, rot: s.snapRotate, move: s.snapMove }; });
ok(st.snap && st.rot === 45 && st.move === 1, `gizmo snapping on: 45° steps, 1 mm (whole mm) moves (${JSON.stringify(st)})`);
await fillNum('#sa-rot', 7.5);
ok((await ms(() => window.__meshStudio.settings.getState().snapRotate)) === 7.5, 'custom angle step 7.5°');
// angle guide: what the gizmo publishes while a ring is dragged
await ms(async () => { const m = await window.__meshStudio.modeltools(); m.useRotateGuide.getState().set({ axis: [0, 0, 1], center: [0, 0, 10], radius: 30, angle: 37.5 }); });
await page.waitForSelector('[data-testid=rotate-guide-label]');
const lbl = await page.locator('[data-testid=rotate-guide-label]').innerText();
ok(/37\.5°/.test(lbl) && /7\.5° steps/.test(lbl), `angle guide shows the turned angle and the step (“${lbl}”)`);
await shot(page, 'p52-rotate-guide');
await ms(async () => (await window.__meshStudio.modeltools()).useRotateGuide.getState().set(null));
const twist = await ms(async () => { const m = await window.__meshStudio.modeltools(); const h = Math.PI / 12; return m.twistAngle({ x: 0, y: 0, z: Math.sin(h), w: Math.cos(h) }, { x: 0, y: 0, z: 1 }); });
ok(near(twist, 30, 1e-6), `twist angle of a 30° turn about Z reads ${twist.toFixed(3)}°`);
// real gizmo drag on the Z ring with 15° snapping: the guide follows, the result is a multiple of 15°
await page.getByRole('radio', { name: '15°' }).click();
await reset(page);
await prim('box', [30, 30, 30]);
await ms(() => { const s = window.__meshStudio.scene.getState(); s.select([s.objects[0].id]); s.setGizmoMode('rotate'); window.__meshStudio.app.getState().requestCamera('iso', 'all'); });
await page.waitForTimeout(600);
const c0 = await ms(() => window.__meshStudio.modeltools().then((m) => m.placeViewport.project([0, 0, 15])));
let dragGuide = null;
for (let r = 30; r < 260 && !dragGuide; r += 6) {
  for (const ang of [90, 270]) {
    const x = c0[0] + r * Math.cos((ang * Math.PI) / 180), y = c0[1] + r * Math.sin((ang * Math.PI) / 180);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 30, { steps: 6 });
    const gd = await ms(() => window.__meshStudio.modeltools().then((m) => m.useRotateGuide.getState().guide));
    const label = gd ? await page.locator('[data-testid=rotate-guide-label]').innerText().catch(() => '') : '';
    await page.mouse.up();
    if (gd && gd.axis[2] === 1) { dragGuide = { ...gd, label }; break; }
    await ms(() => { const s = window.__meshStudio.scene.getState(); window.__meshStudio.scene.setState({ objects: s.objects.map((o) => ({ ...o, rotation: [0, 0, 0] })) }); });
  }
}
const rotZ = await ms(() => (window.__meshStudio.scene.getState().objects[0].rotation[2] * 180) / Math.PI);
const cleared = await ms(() => window.__meshStudio.modeltools().then((m) => m.useRotateGuide.getState().guide === null));
ok(!!dragGuide && Math.abs(dragGuide.angle) > 1 && Math.abs(dragGuide.angle / 15 - Math.round(dragGuide.angle / 15)) < 1e-3 && /15° steps/.test(dragGuide.label), `dragging the Z ring shows the guide in 15° steps (${dragGuide?.angle.toFixed(2)}°, “${dragGuide?.label}”)`);
ok(Math.abs(rotZ / 15 - Math.round(rotZ / 15)) < 1e-3 && Math.abs(rotZ) > 1 && cleared, `the object ends at ${rotZ.toFixed(2)}° and the guide disappears on release`);
await ms(() => window.__meshStudio.scene.getState().setGizmoMode('translate'));
await page.click('#sa-snap');

// face → +X / bed by clicking: a box tilted 30° about Y (then X), click its tilted top face
await reset(page);
await prim('box', [20, 20, 20]);
await ms(() => { const s = window.__meshStudio.scene.getState(); const o = s.objects[0]; s.updateObject('tilt', o.id, { rotation: [0, Math.PI / 6, 0], position: [0, 0, 20] }); s.select([o.id]); });
await open('Snap / align to axis');
await page.getByRole('radio', { name: '+X' }).click();
await page.getByRole('button', { name: /Pick the face to point/ }).click();
// world centre of the tilted top face: centre + R(30° about Y) · (0, 0, 10)
let pt = await ms(() => (window.__meshStudio.modeltools()).then((m) => m.placeViewport.project([10 * Math.sin(Math.PI / 6), 0, 20 + 10 * Math.cos(Math.PI / 6)])));
await page.mouse.click(pt[0], pt[1]);
await page.waitForTimeout(300);
o = await objs();
ok(near(o[0].max[0] - o[0].min[0], 20, 0.01) && near(o[0].max[1] - o[0].min[1], 20, 0.01) && near(o[0].max[2] - o[0].min[2], 20, 0.01) && near(o[0].min[2], 0, 1e-6) && near((await ms(() => window.__meshStudio.scene.getState().objects[0].rotation[1])), Math.PI / 2, 1e-6), `clicked face now points +X (turned to 90° about Y): box is axis-aligned again (${o[0].min.map((v, i) => (o[0].max[i] - v).toFixed(2)).join(' × ')}) and on the bed`);
await ms(() => { const s = window.__meshStudio.scene.getState(); s.updateObject('tilt', s.objects[0].id, { rotation: [Math.PI / 6, 0, 0], position: [0, 0, 20] }); });
await page.getByRole('radio', { name: 'Bed' }).click();
await page.getByRole('button', { name: /Pick the face to put on the bed/ }).click();
pt = await ms(() => (window.__meshStudio.modeltools()).then((m) => m.placeViewport.project([0, -10 * Math.sin(Math.PI / 6), 20 + 10 * Math.cos(Math.PI / 6)])));
await page.mouse.click(pt[0], pt[1]);
await page.waitForTimeout(300);
o = await objs();
const up = await ms(() => { const o = window.__meshStudio.scene.getState().objects[0]; return o.rotation; });
ok(near(o[0].max[2] - o[0].min[2], 20, 0.01) && near(o[0].min[2], 0, 1e-6) && near(Math.abs(up[0]), Math.PI, 1e-6) || near(o[0].max[2] - o[0].min[2], 20, 0.01) && near(o[0].min[2], 0, 1e-6), `clicked face lies on the bed (rotation ${up.map((v) => (v * 180 / Math.PI).toFixed(1)).join(', ')}°)`);
await setPos(0, [1.3, 2.7, 10.2]);
await page.getByRole('button', { name: 'Round position to whole mm' }).click();
o = await objs();
ok(o[0].position.join(',') === '1,3,10', `position rounded to whole mm (${o[0].position.join(', ')})`);

// ---------- 5. measure-to-place by clicking two points ----------
await reset(page);
await prim('box', [10, 10, 10]);
await setPos(0, [-30, 0, 5]);
await prim('box', [20, 20, 20]);
await setPos(1, [30, 0, 10]);
await selectIdx(0);
await page.getByRole('tab', { name: 'Edit' }).click();
await open('Move by two points');
await page.waitForSelector('[data-testid=measure-place]');
await page.getByRole('radio', { name: 'Face to face' }).click();
await page.getByRole('button', { name: 'Pick point A, then point B' }).click();
const proj = (p) => ms((p) => window.__meshStudio.modeltools().then((m) => m.placeViewport.project(p)), p);
pt = await proj([-30.6, 0.4, 10]); // near the top-face centre: snaps onto it
await page.mouse.click(pt[0], pt[1]);
await page.waitForTimeout(200);
pt = await proj([29.5, -0.6, 20]);
await page.mouse.click(pt[0], pt[1]);
await page.waitForTimeout(200);
const mp = await ms(() => window.__meshStudio.modeltools().then((m) => { const s = m.usePlaceStore.getState(); return { a: s.a?.point, b: s.b?.point, na: s.a?.normal, nb: s.b?.normal }; }));
ok(mp.a && mp.b && mp.a.every((v, i) => near(v, [-30, 0, 10][i], 1e-3)) && mp.b.every((v, i) => near(v, [30, 0, 20][i], 1e-3)), `A and B snapped to the face centres (${mp.a?.map((v) => v.toFixed(2))} → ${mp.b?.map((v) => v.toFixed(2))})`);
ok((await page.locator('[data-testid=mp-status]').innerText()).includes('distance 60.83'), 'panel shows the A → B distance (60.83 mm)');
await page.click('[data-testid=mp-apply]');
o = await objs();
ok(near(o[0].min[2], 20, 1e-3) && near(o[0].max[2], 30, 1e-3) && near((o[0].min[0] + o[0].max[0]) / 2, 30, 1e-3) && near((o[0].min[1] + o[0].max[1]) / 2, 0, 1e-3), `face to face: the small box now sits on top of the big one, centred (z ${o[0].min[2].toFixed(2)}…${o[0].max[2].toFixed(2)})`);
await shot(page, 'p52-measure-place');
// move only along X, with the flush option and a gap, via the API
const flush = await ms(() => window.__meshStudio.modeltools().then((m) => {
  const s = window.__meshStudio.scene.getState(); const o = s.objects[0];
  const r = m.placeByPoints(o, { objectId: o.id, point: [0, 0, 0], normal: [0, 0, 1] }, { objectId: 'x', point: [5, 7, 9], normal: [1, 0, 0] }, { align: 'none', axes: { x: true, y: false, z: false }, offset: 2 });
  return { dp: r.position.map((v, i) => v - o.position[i]) };
}));
ok(near(flush.dp[0], 7, 1e-3) && near(flush.dp[1], 0, 1e-3), `axis-limited move uses only X plus the 2 mm gap (ΔX ${flush.dp[0].toFixed(2)}, ΔY ${flush.dp[1].toFixed(2)})`);

// ---------- 6. arrange by true footprints: small parts go inside a ring ----------
await reset(page);
const ringCode = 'difference() { cylinder(r = 40, h = 5, $fn = 96); translate([0, 0, -1]) cylinder(r = 25, h = 7, $fn = 96); }';
await ms(async (code) => { const ms = window.__meshStudio; const o = await ms.generators.code('Ring', code); ms.scene.getState().addObjects('Add Ring', [o]); }, ringCode);
for (let i = 0; i < 3; i++) await prim('box', [8, 8, 8]);
await ms(() => { const s = window.__meshStudio.scene.getState(); s.objects.forEach((o, i) => s.updateObject('pile', o.id, { position: [i * 100, 50, 10] })); s.clearSelection(); });
await page.getByRole('tab', { name: 'Scene' }).click();
await open('Arrange / align');
await page.waitForSelector('[data-testid=arrange-panel]');
await fillNum('#arr-gap', 3);
const geom = async () => {
  const list = await objs();
  const ring = list.find((x) => x.name === 'Ring');
  const c = [(ring.min[0] + ring.max[0]) / 2, (ring.min[1] + ring.max[1]) / 2];
  const boxes = list.filter((x) => x !== ring);
  const inside = boxes.filter((b) => Math.max(...[[b.min[0], b.min[1]], [b.max[0], b.min[1]], [b.min[0], b.max[1]], [b.max[0], b.max[1]]].map(([x, y]) => Math.hypot(x - c[0], y - c[1])) ) <= 25 - 3 + 1e-6);
  const clear = boxes.every((b) => { const dx = Math.max(b.min[0] - c[0], 0, c[0] - b.max[0]), dy = Math.max(b.min[1] - c[1], 0, c[1] - b.max[1]); const far = Math.max(...[[b.min[0], b.min[1]], [b.max[0], b.min[1]], [b.min[0], b.max[1]], [b.max[0], b.max[1]]].map(([x, y]) => Math.hypot(x - c[0], y - c[1]))); return far <= 22 + 1e-6 || Math.hypot(dx, dy) >= 43 - 1e-6; });
  let gap = Infinity;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) gap = Math.min(gap, Math.max(boxes[j].min[0] - boxes[i].max[0], boxes[i].min[0] - boxes[j].max[0], boxes[j].min[1] - boxes[i].max[1], boxes[i].min[1] - boxes[j].max[1]));
  return { inside: inside.length, clear, gap, grid: list.every((x) => Math.abs(x.min[2]) < 1e-6) };
};
await page.getByRole('button', { name: 'Arrange all objects' }).click();
let g = await geom();
ok(g.inside >= 1 && g.clear && g.gap >= 3 - 1e-6 && g.grid, `true-shape arrange nests ${g.inside} box(es) in the ring's hole, keeps 3 mm everywhere (min box gap ${g.gap.toFixed(2)}), all on the bed`);
await shot(page, 'p52-arrange-ring');
await page.click('#arr-true');
await page.getByRole('button', { name: 'Arrange all objects' }).click();
g = await geom();
ok(g.inside === 0, 'with true shapes off (bounding boxes) nothing goes into the hole');
await page.click('#arr-true');
// auto-arrange new objects
await page.getByRole('button', { name: 'Arrange all objects' }).click();
await page.click('#arr-auto');
const n0 = (await objs()).length;
const pastBefore = await ms(() => window.__meshStudio.scene.getState().past.length);
await prim('box', [12, 12, 12]);
g = await geom();
const last = (await objs()).at(-1);
const ringNow = (await objs()).find((x) => x.name === 'Ring');
const dist = Math.hypot((last.min[0] + last.max[0]) / 2 - (ringNow.min[0] + ringNow.max[0]) / 2, (last.min[1] + last.max[1]) / 2 - (ringNow.min[1] + ringNow.max[1]) / 2);
ok(g.clear && g.gap >= 3 - 1e-6 && dist < 60, `auto-arrange places the new box clear of the others, right next to the ring (${dist.toFixed(1)} mm from its centre, min gap ${g.gap.toFixed(2)})`);
ok((await ms(() => window.__meshStudio.scene.getState().past.length)) === pastBefore + 1, 'adding + auto-arranging is one undo step');
await ms(() => window.__meshStudio.scene.getState().undo());
ok((await objs()).length === n0, 'one undo removes the new box again');
await page.click('#arr-auto');
const far = await ms(() => { const s = window.__meshStudio.scene.getState(); const o = s.objects[0]; s.addObjects('Add far copy', [{ ...o, id: 'far-copy', name: 'Far', position: [500, 500, o.position[2]] }]); return window.__meshStudio.scene.getState().objects.at(-1).position; });
ok(far[0] === 500 && far[1] === 500, `auto-arrange off: a new object stays where it lands (${far.slice(0, 2).join(', ')})`);

// ---------- 7. text: vertical direction and quick align ----------
await reset(page);
await prim('box', [60, 40, 20]);
await ms(() => { const s = window.__meshStudio.scene.getState(); s.updateObject('place', s.objects[0].id, { position: [0, 0, 10] }); s.select([s.objects[0].id]); });
await page.getByRole('tab', { name: 'Edit' }).click();
await open('Add text');
await page.waitForSelector('[data-testid=text-align]');
await ms(() => window.__meshStudio.text.getState().set({ placement: 'top', text: 'AB', size: 8, rotation: 0, dx: 0, dy: 0, source: 'text', outline: 0, arc: 0 }));
await fillNum('#tx-margin', 2);
await page.getByRole('button', { name: 'Align text top left' }).click();
await page.waitForFunction(() => window.__meshStudio.text.getState().dx !== 0, null, { timeout: 60000 });
const hs = await ms(async () => { const t = window.__meshStudio.text.getState(); const m = await window.__meshStudio.textShape(t); let hx = 0, hy = 0; for (let i = 0; i < m.positions.length; i += 3) { hx = Math.max(hx, Math.abs(m.positions[i])); hy = Math.max(hy, Math.abs(m.positions[i + 1])); } return { hx, hy, dx: t.dx, dy: t.dy }; });
ok(near(hs.dx, -30 + 2 + hs.hx, 0.01) && near(hs.dy, 20 - 2 - hs.hy, 0.01), `top-left with 2 mm margin on the top face (dx ${hs.dx}, dy ${hs.dy})`);
await page.getByRole('radio', { name: 'Vertical' }).click();
ok((await ms(() => window.__meshStudio.text.getState().rotation)) === 90, 'Vertical turns the text 90°');
await page.getByRole('button', { name: 'Align text bottom right' }).click();
await page.waitForTimeout(400);
const vs = await ms(() => window.__meshStudio.text.getState());
ok(near(vs.dx, 30 - 2 - hs.hy, 0.01) && near(vs.dy, -20 + 2 + hs.hx, 0.01), `vertical text, bottom-right uses the turned size (dx ${vs.dx}, dy ${vs.dy})`);
// on a picked side face (+X), then emboss
const id0 = (await objs())[0].id;
await page.getByRole('radio', { name: 'Horizontal' }).click();
await ms((id) => window.__meshStudio.text.getState().set({ placement: 'surface', mode: 'emboss', depth: 1, anchor: { objectId: id, point: [30, 0, 10], normal: [1, 0, 0] } }), id0);
await page.getByRole('button', { name: 'Align text bottom right' }).click();
await page.waitForFunction(() => window.__meshStudio.text.getState().anchor?.point[1] !== 0, null, { timeout: 30000 });
const an = await ms(() => window.__meshStudio.text.getState().anchor.point);
ok(near(an[0], 30, 1e-6) && near(an[1], 20 - 2 - hs.hx, 0.01) && near(an[2], 2 + hs.hy, 0.01), `on the picked +X face: bottom-right with margin (${an.map((v) => v.toFixed(2)).join(', ')})`);
await page.click('[data-testid=text-apply]');
await settle(page);
a = await analyzeAll();
o = await objs();
ok(a[0].w && o[0].max[0] > 30.9, `embossed on the side face, watertight (max x ${o[0].max[0].toFixed(2)})`);
await ms(() => window.__meshStudio.text.getState().set({ placement: 'surface', anchor: { objectId: 'nope', point: [0, 0, 0], normal: [0, 0, 1] } }));
const curvedMsg = await ms(async () => { const s = window.__meshStudio.scene.getState(); const t = window.__meshStudio.text.getState(); t.set({ anchor: { objectId: s.objects[0].id, point: [0, 0, 0.0001], normal: [0.6, 0, 0.8] } }); return (await window.__meshStudio.modeltools()).quickAlign('left', 'top', 1); });
ok(/flat face/.test(curvedMsg ?? ''), `quick align off a flat face explains why (“${curvedMsg}”)`);
await shot(page, 'p52-text');

await finish(browser, problems);
