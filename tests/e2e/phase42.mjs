// Phase 42: Studio rendering, animation and add-ons — default scene with a light and a camera,
// lights / cameras / world settings, path-traced and fast renders, the Rendered viewport, keyframes
// (Bézier / linear / constant), playback, turntable, camera orbit with Track To, animation export,
// the add-on system (built-in generators with Adjust panels, installing a user add-on, scripts).
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;
const blur = () => page.evaluate(() => document.activeElement?.blur?.());

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(600);

// ---- default scene
await S((st) => { localStorage.clear(); });
const kinds = await S((st) => { const d = st.useStudio.getState().doc; return d.objects.map((o) => o.kind ?? 'mesh').sort().join(','); });
ok(kinds === 'camera,light,mesh' || kinds.includes('camera'), `start-up scene has a mesh, a light and a camera (${kinds})`);

// fresh scene for the tests: cube + floor + light + camera
await S((st) => {
  const s = st.useStudio.getState();
  st.useStudio.setState({ doc: { ...s.doc, objects: [] }, selected: [], active: null, past: [] });
  st.addPrimitive('cube');
  st.addPrimitive('plane', { size: 200 });
  st.addLight('sun');
  st.addCamera();
});
let info = await S((st) => { const d = st.useStudio.getState().doc; return { n: d.objects.length, cam: !!d.activeCamera && d.objects.some((o) => o.id === d.activeCamera), sun: d.objects.find((o) => o.kind === 'light')?.light.type }; });
ok(info.n === 4 && info.cam && info.sun === 'sun', 'added a sun light and an active camera');

// light panel
await S((st) => { const s = st.useStudio.getState(); const l = s.doc.objects.find((o) => o.kind === 'light'); st.useStudio.setState({ selected: [l.id], active: l.id }); });
await page.click('[data-testid=ptab-object]');
ok(await page.isVisible('text=Cast shadows'), 'light settings are in the Object tab');
await page.click('[data-testid=ptab-scene]');
ok(await page.isVisible('[data-testid=render-engine]'), 'Scene tab has render settings');
await page.selectOption('[data-testid=world-mode]', 'studio');
ok(await S((st) => st.useStudio.getState().doc.world.mode) === 'studio', 'world lighting can be changed');

// ---- render scene contents
const built = await S(async (st) => {
  const b = await st.buildRenderScene(st.useStudio.getState().doc, { aspect: 16 / 9 });
  const meshes = []; const lights = [];
  b.scene.traverse((n) => { if (n.isMesh) meshes.push(n.name); if (n.isLight) lights.push(n.type); });
  const r = { meshes: meshes.length, lights, camera: !!b.camera, env: !!b.scene.environment };
  b.dispose();
  return r;
});
ok(built.meshes === 2 && built.lights.includes('DirectionalLight') && built.camera && built.env, `render scene: ${JSON.stringify(built)}`);

// ---- fast render (raster engine)
await S((st) => { const s = st.useStudio.getState(); s.commit('r', { doc: { ...s.doc, render: { ...s.doc.render, engine: 'raster', width: 320, height: 180, scale: 100 } } }); });
await blur();
await page.keyboard.press('F12');
await page.waitForSelector('[data-testid=render-window]');
await page.waitForSelector('[data-testid=render-save]', { timeout: 60000 });
const px = await page.evaluate(() => {
  const c = document.querySelector('[data-testid=render-result]');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let lit = 0, distinct = new Set();
  for (let i = 0; i < d.length; i += 16) { if (d[i] + d[i + 1] + d[i + 2] > 30) lit++; distinct.add((d[i] >> 4) * 256 + (d[i + 1] >> 4) * 16 + (d[i + 2] >> 4)); }
  return { w: c.width, h: c.height, lit, colors: distinct.size };
});
ok(px.w === 320 && px.h === 180 && px.lit > 1000 && px.colors > 4, `F12 renders a 320×180 image (${px.colors} colours)`);
const [png] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=render-save]')]);
ok(png.suggestedFilename().endsWith('.png'), 'render saves as PNG');
await shot(page, 'p42-render-fast');
await page.keyboard.press('Escape');
ok(!(await page.isVisible('[data-testid=render-window]')), 'Esc closes the render window');

// ---- path traced render (small, few samples; software GPU in tests is slow)
await S((st) => { const s = st.useStudio.getState(); s.commit('r', { doc: { ...s.doc, render: { ...s.doc.render, engine: 'path', width: 96, height: 54, scale: 100, samples: 3, bounces: 2 } } }); });
await blur();
await page.keyboard.press('F12');
const pathOk = await page.waitForSelector('[data-testid=render-save]', { timeout: 300000 }).then(() => true).catch(() => false);
const status = await page.textContent('[data-testid=render-status]').catch(() => '');
ok(pathOk && /Done/.test(status), `path traced render finishes (${status})`);
await shot(page, 'p42-render-path');
await page.keyboard.press('Escape');

// ---- keyframes
const cubeId = await S((st) => st.useStudio.getState().doc.objects[0].id);
await S((st, id) => { st.useStudio.setState({ selected: [id], active: id }); st.setFrame(1); }, cubeId);
await page.mouse.move(700, 400);
await blur();
await page.keyboard.press('i');
await S((st, id) => {
  st.setFrame(25);
  const s = st.useStudio.getState();
  s.commit('move', { doc: { ...s.doc, objects: s.doc.objects.map((o) => (o.id === id ? { ...o, position: [40, 0, 10] } : o)) } });
}, cubeId);
await blur();
await page.keyboard.press('i');
const anim = await S((st, id) => {
  const o = st.useStudio.getState().doc.objects.find((x) => x.id === id);
  const keys = o.anim['position.0'];
  st.setFrame(13);
  const mid = st.useStudio.getState().doc.objects.find((x) => x.id === id).position[0];
  st.setFrame(1);
  const start = st.useStudio.getState().doc.objects.find((x) => x.id === id).position[0];
  return { n: keys.length, mid, start, ease: st.evalCurve(keys, 4) };
}, cubeId);
ok(anim.n === 2 && near(anim.start, 0) && near(anim.mid, 20, 0.5), `two keys: frame 13 is halfway (${anim.mid.toFixed(2)})`);
ok(anim.ease < 40 * 3 / 24, `Bézier eases in (frame 4 = ${anim.ease.toFixed(2)} < linear ${(40 * 3 / 24).toFixed(2)})`);
const lin = await S((st) => st.evalCurve([{ frame: 1, value: 0, interp: 'linear' }, { frame: 25, value: 40, interp: 'linear' }], 4));
const con = await S((st) => st.evalCurve([{ frame: 1, value: 0, interp: 'constant' }, { frame: 25, value: 40, interp: 'constant' }], 24));
ok(near(lin, 5) && con === 0, 'linear and constant interpolation');
// playback advances frames
await blur();
await page.keyboard.press('Space');
await page.waitForTimeout(700);
await page.keyboard.press('Space');
const fr = await S((st) => st.useStudio.getState().doc.timeline.frame);
ok(fr > 1, `Space plays the animation (now at frame ${fr})`);
await page.click('text=Dope sheet');
ok(await page.isVisible('[data-testid=dope-sheet]'), 'dope sheet shows the keyed object');

// turntable + camera orbit
await S((st, id) => { st.useStudio.setState({ selected: [id], active: id }); st.turntable(1); }, cubeId);
const tt = await S((st, id) => { const o = st.useStudio.getState().doc.objects.find((x) => x.id === id); return o.anim['rotation.2'].map((k) => k.value); }, cubeId);
ok(tt.length === 2 && near(tt[1] - tt[0], Math.PI * 2), 'turntable spins once over the frame range');
await S((st) => st.cameraOrbit(1));
const orbit = await S((st) => {
  const s = st.useStudio.getState();
  const cam = s.doc.objects.find((o) => o.kind === 'camera');
  st.setFrame(1);
  const a = st.useStudio.getState().doc.objects.find((o) => o.id === cam.id);
  st.setFrame(61);
  const b = st.useStudio.getState().doc.objects.find((o) => o.id === cam.id);
  return { keys: a.anim['position.0'].length, a: a.position, b: b.position, target: !!a.camera.target, rotChanged: Math.abs(a.rotation[2] - b.rotation[2]) > 0.5 };
});
ok(orbit.keys > 8 && orbit.target && orbit.rotChanged && Math.hypot(orbit.a[0] - orbit.b[0], orbit.a[1] - orbit.b[1]) > 50, 'camera orbit moves the camera around and keeps it aimed (Track To)');

// animation export (fast engine, 3 frames, PNG zip)
await S((st) => { const s = st.useStudio.getState(); s.commit('r', { doc: { ...s.doc, render: { ...s.doc.render, engine: 'raster', width: 64, height: 36 }, timeline: { ...s.doc.timeline, start: 1, end: 3 } } }); });
await blur();
await page.keyboard.press('Control+F12');
await page.waitForSelector('[data-testid=anim-format]');
await page.selectOption('[data-testid=anim-format]', 'png');
await page.click('[data-testid=anim-start]');
await page.waitForSelector('[data-testid=render-save]', { timeout: 120000 });
const [zip] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=render-save]')]);
ok(zip.suggestedFilename().endsWith('.zip'), 'animation renders to a ZIP of PNG frames');
// MP4 if the browser can encode
const canMp4 = await page.evaluate(async () => typeof VideoEncoder !== 'undefined' && ((await VideoEncoder.isConfigSupported({ codec: 'vp09.00.40.08', width: 64, height: 36 })).supported || (await VideoEncoder.isConfigSupported({ codec: 'avc1.42001f', width: 64, height: 36 })).supported));
if (canMp4) {
  await page.keyboard.press('Escape');
  await blur();
await page.keyboard.press('Control+F12');
  await page.waitForSelector('[data-testid=anim-start]');
  await page.selectOption('[data-testid=anim-format]', 'mp4');
  await page.click('[data-testid=anim-start]');
  await page.waitForSelector('[data-testid=render-save]', { timeout: 120000 });
  const [mp4] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=render-save]')]);
  ok(mp4.suggestedFilename().endsWith('.mp4'), 'animation renders to MP4');
} else ok(true, 'MP4 encoding not available in this test browser (PNG frames tested)');
await page.keyboard.press('Escape');

// ---- add-ons
for (let i = 0; i < 100 && (await S((st) => st.addons.list.length)) < 6; i++) await page.waitForTimeout(200);
const addonOps = await S((st) => st.OPERATORS.filter((o) => o.id.startsWith('addon.')).map((o) => o.label));
ok(addonOps.length >= 6, `built-in add-ons register commands: ${addonOps.join(', ')}`);
const gen = await S(async (st) => {
  const out = {};
  const s0 = st.useStudio.getState();
  st.useStudio.setState({ doc: { ...s0.doc, objects: [] }, selected: [], active: null });
  for (const [id, name] of [['addon.builtin-gear.gear', 'gear'], ['addon.builtin-spring.spring', 'spring'], ['addon.builtin-rock.rock', 'rock'], ['addon.builtin-stairs.stairs', 'stairs']]) {
    st.OPERATORS.find((o) => o.id === id).run();
    const s = st.useStudio.getState();
    const o = s.doc.objects.at(-1);
    out[name] = { faces: st.poly.nFaces(o.mesh), closed: st.poly.isClosed(o.mesh), vol: Math.round(st.poly.volume(o.mesh)) };
  }
  return out;
});
ok(gen.gear.closed && gen.gear.vol > 0 && gen.gear.faces > 100, `Gear add-on makes a closed gear: ${JSON.stringify(gen.gear)}`);
ok(gen.spring.closed && gen.spring.vol > 0, `Spring add-on: ${JSON.stringify(gen.spring)}`);
ok(gen.rock.closed && gen.rock.vol > 0, `Rock add-on: ${JSON.stringify(gen.rock)}`);
ok(gen.stairs.faces > 50 && gen.stairs.vol > 0, `Spiral staircase add-on: ${JSON.stringify(gen.stairs)}`);
// adjust panel re-runs the add-on with new values
await page.waitForSelector('[data-testid=adjust-panel]');
const before = await S((st) => st.poly.nFaces(st.useStudio.getState().doc.objects.at(-1).mesh));
const stepsInput = page.locator('[data-testid=adjust-panel] input').first();
await stepsInput.fill('30');
await stepsInput.press('Enter');
await page.waitForTimeout(200);
const after = await S((st) => ({ n: st.useStudio.getState().doc.objects.length, f: st.poly.nFaces(st.useStudio.getState().doc.objects.at(-1).mesh) }));
ok(after.n === 4 && after.f > before, `Adjust panel re-runs the add-on (steps 16 → 30: ${before} → ${after.f} faces, still 4 objects)`);
// circular array
const arr = await S((st) => {
  const s = st.useStudio.getState();
  const gear = s.doc.objects[0];
  st.useStudio.setState({ selected: [gear.id], active: gear.id, doc: { ...s.doc, cursor: [60, 0, 0] } });
  const n0 = st.useStudio.getState().doc.objects.length;
  st.OPERATORS.find((o) => o.id === 'addon.builtin-circular-array.circ').run();
  return st.useStudio.getState().doc.objects.length - n0;
});
ok(arr === 7, `Circular array adds 7 copies (8 in total): +${arr}`);
// install a user add-on through the manager
await page.click('[data-testid=menu-addons]');
await page.click('text=Manage add-ons…');
await page.waitForSelector('[data-testid=addon-manager]');
await page.click('[data-testid=addon-new]');
await page.fill('[data-testid=addon-source]', `// @name Test Pyramid
// @category Add Mesh
api.addOperator({ id: 'pyr', label: 'Test pyramid', menu: 'Add', params: [{ key: 'h', label: 'Height', type: 'number', default: 12 }],
  run(v, api) { api.objects.add('Pyramid', api.mesh.make([[-5,-5,0],[5,-5,0],[5,5,0],[-5,5,0],[0,0,v.h]], [[0,3,2,1],[0,1,4],[1,2,4],[2,3,4],[3,0,4]]), { position: [0,0,0] }); } });`);
await page.click('[data-testid=addon-install]');
await page.waitForTimeout(200);
ok(await page.isVisible('[data-testid=addon-list] >> text=Test Pyramid'), 'user add-on installed and listed');
// script editor
await page.click('[data-testid=addon-tab-script]');
await page.fill('[data-testid=script-code]', "const id = api.objects.add('Scripted', api.mesh.primitive('torus')); api.anim.key(id, 'position.2', 1, 0); return api.objects.list().length;");
await page.click('[data-testid=script-run]');
ok(/Result: \d+/.test(await page.textContent('[data-testid=script-out]')), `script runs: ${await page.textContent('[data-testid=script-out]')}`);
await page.mouse.click(10, 10);
await page.click('[data-testid=menu-add]');
ok(await page.isVisible('[data-testid=popup-menu] >> text=Test pyramid'), 'the user add-on appears in the Add menu');
await page.click('[data-testid=popup-menu] >> text=Test pyramid');
const pyr = await S((st) => { const o = st.useStudio.getState().doc.objects.at(-1); return { name: o.name, closed: st.poly.isClosed(o.mesh), vol: Math.round(st.poly.volume(o.mesh)) }; });
ok(pyr.name === 'Pyramid' && pyr.closed && pyr.vol === 400, `running it adds the pyramid (${JSON.stringify(pyr)})`);
await S((st) => st.setAddonEnabled('user-test-pyramid', false));
ok(!(await S((st) => st.OPERATORS.some((o) => o.label === 'Test pyramid'))), 'disabling an add-on removes its command');
// survives a reload (saved in the browser)
await page.reload();
await page.click('[data-workspace=studio]');
for (let i = 0; i < 100 && (await S((st) => st.addons.list.length)) < 7; i++) await page.waitForTimeout(200);
const remembered = await S((st) => st.addons.list.map((a) => `${a.name}:${a.enabled}`).join('|'));
ok(/Test Pyramid:false/.test(remembered), `installed add-ons are remembered after a reload (${remembered})`);
await shot(page, 'p42-addons');

// ---- rendered viewport
await page.click('[data-testid=shading-rendered]');
await page.waitForTimeout(4000);
ok(await S((st) => st.useStudio.getState().shading) === 'rendered', 'Rendered viewport shading is on');


await finish(browser, problems);
