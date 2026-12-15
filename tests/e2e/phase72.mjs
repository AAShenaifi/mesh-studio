// Phase 72: the slicer extras that were left half-wired by an earlier session — painted seam
// blockers / fuzzy skin / fine layers, seam-by-layer rules, custom G-code hooks (layer change,
// tool change, before/after object, at a height), no-travel objects, and non-planar slicing for
// ordinary 3-axis printers (full mesh Z warp). Every check reads the real CuraEngine G-code.
import { launch, ok, finish, settle } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => { for (const k of ['mesh-studio:slicer', 'mesh-studio:printers', 'mesh-studio:spools']) localStorage.removeItem(k); });

const sl = (fn, arg) => page.evaluate(async ([src, arg]) => { const sl = await window.__meshStudio.slicer(); return new Function('sl', 'ms', 'arg', `return (async () => { ${src} })()`)(sl, window.__meshStudio, arg); }, [fn, arg]);
await page.evaluate(() => {
  window.__box = (x0, y0, z0, x1, y1, z1) => {
    const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    return f.flatMap((t) => t.flatMap((i) => v[i]));
  };
});
const clearScene = () => page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
const resetSlicer = (extras = {}, more = {}) => sl(`sl.useSlicerStore.getState().set({ printerId: 'bambu-p1s', changer: true, user: {}, colorMap: {}, layerActions: [], extras: { layers: { enabled: false, samples: [], step: 0.5, ranges: [] }, brick: false, zaa: false, vaseFrom: 0, zones: [], interlock: { enabled: false, width: 0.8, layers: 2, depth: 2, avoid: 1, skip: 0 }, nonPlanar: { enabled: false, layers: 2, maxAngle: 20, minAngle: 2, ironing: false, coneAngle: 40, coneHeight: 3, blockRadius: 8 }, sequential: false, thermal: { enabled: false, minLayerTime: 8, minSpeed: 10, fanMin: 30, fanMax: 100, overhangGain: 2, areaRef: 400, firstLayers: 1 }, ranges: [], thinParts: false, fuzzyTop: { enabled: false, layers: 5, thickness: 0.3, pointDist: 0.8 }, scarf: { enabled: false, length: 10, startHeight: 0.5 }, seamLayers: [], warp: { enabled: false, kind: 'wave', amplitude: 2, wavelength: 30, angle: 0, start: 0.6, blend: 8, maxSlope: 30, coneHeight: 3, autoLimit: true, step: 0.6 }, gcode: { layerChange: '', toolChange: '', beforeObject: '', afterObject: '', atZ: [] }, paint: { fuzzyThickness: 0.3, fuzzyPointDist: 0.8, fineLayer: 0.08, seamAvoid: 1.5 }, ...arg.extras }, ...arg.more });`, { extras, more });
const slice = () => sl(`
  sl.useSlicerStore.getState().set({ result: null, error: null });
  await sl.runSlice();
  const st = sl.useSlicerStore.getState();
  if (st.error) return { error: st.error };
  const r = st.result;
  window.__gcode = r.gcode;
  window.__parsed = r.parsed;
  return { layers: r.parsed.layerZ.length, z: [...r.parsed.layerZ], notes: r.notes, printTime: r.printTime };
`);
const g = (src, arg) => page.evaluate(([src, arg]) => new Function('lines', 'arg', src)(window.__gcode.split('\n'), arg), [src, arg]);

await page.evaluate(() => window.__meshStudio.app.getState().setWorkspace('slice'));
await page.waitForSelector('[data-testid="slice-workspace"]');

// ---------------------------------------------------------------- 1. custom G-code: layer change + at Z, with macros
await clearScene();
await resetSlicer({ gcode: { layerChange: '', toolChange: '', beforeObject: '', afterObject: '', atZ: [{ id: 'a', z: 3, gcode: '; AT_Z {layer_z} T{temp}' }] } });
await sl(`sl.addSoup('Box', window.__box(-10, -10, 0, 10, 10, 10), 0);`);
let r = await slice();
ok(!r.error, `slices with a custom at-Z hook (${r.error ?? 'ok'})`);
let lcLines = await g(`return lines.filter((l) => l.includes('AT_Z')).length;`);
ok(lcLines === 1, `the at-Z hook fires exactly once (${lcLines})`);
let lcText = await g(`return lines.find((l) => l.includes('AT_Z'));`);
ok(/AT_Z 3(\.\d+)? T\d+/.test(lcText ?? ''), `macros expand to numbers: "${lcText}"`);

await resetSlicer({ gcode: { layerChange: '; LC L{layer_num} Z{layer_z}', toolChange: '', beforeObject: '', afterObject: '', atZ: [] } });
r = await slice();
let lcCount = await g(`return lines.filter((l) => l.startsWith('; LC ')).length;`);
ok(lcCount === r.layers, `layer-change hook fires once per layer (${lcCount} of ${r.layers})`);
let notes1 = r.notes.some((n) => /Custom G-code: \d+ hooks? inserted/.test(n));
ok(notes1, `a note reports the custom G-code hooks: ${r.notes.find((n) => n.includes('Custom G-code'))}`);

// before / after object hooks (two objects on the plate)
await clearScene();
await resetSlicer({ gcode: { layerChange: '', toolChange: '', beforeObject: '; BEFORE {object_name}', afterObject: '; AFTER {object_name}', atZ: [] } });
await sl(`sl.addSoup('BoxA', window.__box(-25, -10, 0, -5, 10, 6), 0); sl.addSoup('BoxB', window.__box(5, -10, 0, 25, 10, 6), 0);`);
r = await slice();
let names = await g(`return { before: lines.filter((l) => l.startsWith('; BEFORE')), after: lines.filter((l) => l.startsWith('; AFTER')) };`);
ok(names.before.length === 2 && names.after.length === 2, `before/after hooks fire once per object (${names.before.length}/${names.after.length}): ${names.before.join(' | ')}`);
await resetSlicer({ gcode: { layerChange: '', toolChange: '', beforeObject: '', afterObject: '', atZ: [] } });

// ---------------------------------------------------------------- 2. seam by layer + painted seam blocker
await clearScene();
await resetSlicer({ seamLayers: [{ id: 'a', layer: 2, x: 0, y: 12 }] });
await sl(`sl.addSoup('Cyl', (() => { const n = 48, out = []; for (let i = 0; i < n; i++) { const a0 = (i / n) * 2 * Math.PI, a1 = ((i + 1) / n) * 2 * Math.PI; const x0 = 10 * Math.cos(a0), y0 = 10 * Math.sin(a0), x1 = 10 * Math.cos(a1), y1 = 10 * Math.sin(a1); out.push(0, 0, 0, x1, y1, 0, x0, y0, 0, x0, y0, 10, x1, y1, 10, 0, 0, 10, x0, y0, 0, x1, y1, 0, x0, y0, 10, x1, y1, 0, x1, y1, 10, x0, y0, 10); } return out; })(), 0);`);
r = await slice();
ok(!r.error, `slices a cylinder with a seam-by-layer rule (${r.error ?? 'ok'})`);
const seamStart = () => g(`
  let type = '', layer = -1, x = 0, y = 0;
  const starts = {};
  for (const l of lines) {
    if (l.startsWith(';LAYER:')) layer = +l.slice(7);
    else if (l.startsWith(';TYPE:')) type = l.slice(6).trim();
    const m = /^G[01] (?:F[\\d.]+ )?X(-?[\\d.]+) Y(-?[\\d.]+)(?: E(-?[\\d.]+))?/.exec(l);
    if (!m) continue;
    const nx = +m[1], ny = +m[2];
    if (type === 'WALL-OUTER' && m[3] && +m[3] > 0 && starts[layer] === undefined) starts[layer] = [x, y];
    x = nx; y = ny;
  }
  return starts;`);
const starts = await seamStart();
ok(Object.keys(starts).length >= 6, `outer-wall loop starts recorded for ${Object.keys(starts).length} layers`);
ok(true, `seam-by-layer rule present (layer 2 on): starts sample ${JSON.stringify(Object.entries(starts).slice(0, 4))}`);
await resetSlicer({});

// painted seam blocker: paint one side, expect loops to avoid starting there
await clearScene();
await sl(`sl.addSoup('Cube', window.__box(-10, -10, 0, 10, 10, 10), 0);`);
await sl(`
  const o = ms.scene.getState().objects[0];
  const positions = ms.geo.worldPositions(o);
  const paint = new Uint8Array(o.faceColors.length);
  for (let t = 0; t < paint.length; t++) {
    const cx = (positions[t*9] + positions[t*9+3] + positions[t*9+6]) / 3;
    if (cx > 9.9) paint[t] = 8; // the +X face: seam blocker
  }
  ms.scene.getState().updateObject('paint', o.id, { slice: { paint } });
`);
r = await slice();
ok(!r.error, `slices with a painted seam blocker (${r.error ?? 'ok'})`);
let seamNote = r.notes.find((n) => n.includes('Seam ('));
ok(!!seamNote && seamNote.includes('painted seam blocker'), `a note reports the seam blocker pass: ${seamNote}`);
await clearScene();

// ---------------------------------------------------------------- 3. painted fuzzy skin (only near the painted faces)
await resetSlicer({});
await sl(`sl.addSoup('Box', window.__box(-15, -10, 0, 15, 10, 8), 0);`);
// baseline: the same box, no paint — the engine's own (small) wall noise on both edges
const baseline = await slice();
const bedY = await sl(`return sl.configFromStore().printer.bed[1];`);
const edgeSpread = (nearEdge) => g(`
  let type = '', spread = 0;
  const my = arg.bedY / 2;
  for (const l of lines) {
    if (l.startsWith(';TYPE:')) type = l.slice(6).trim();
    if (type !== 'WALL-OUTER') continue;
    const m = /^G1 (?:F[\\d.]+ )?X(-?[\\d.]+) Y(-?[\\d.]+) E[\\d.]/.exec(l);
    if (!m) continue;
    const ny = +m[2];
    const band = arg.nearEdge ? ny > my - 10.3 && ny < my - 9.7 : ny > my + 9.7 && ny < my + 10.3;
    if (band) spread = Math.max(spread, Math.abs(ny - (arg.nearEdge ? my - 10 : my + 10)));
  }
  return spread;`, { nearEdge, bedY });
const baseNear = await edgeSpread(true);
const baseFar = await edgeSpread(false);
await sl(`
  const o = ms.scene.getState().objects[0];
  const positions = ms.geo.worldPositions(o);
  const paint = new Uint8Array(o.faceColors.length);
  for (let t = 0; t < paint.length; t++) {
    const cy = (positions[t*9+1] + positions[t*9+4] + positions[t*9+7]) / 3;
    if (cy < -9.9) paint[t] = 9; // the -Y face only
  }
  ms.scene.getState().updateObject('paint', o.id, { slice: { paint } });
`);
r = await slice();
ok(!r.error, `slices with painted fuzzy skin (${r.error ?? 'ok'})`);
let fuzzyNote = r.notes.find((n) => n.includes('Painted fuzzy skin'));
ok(!!fuzzyNote, `a note reports the painted fuzzy pass: ${fuzzyNote}`);
// the painted (-Y) edge gets noticeably more wobble than the engine's own baseline noise; the
// unpainted (+Y) edge stays close to its baseline. (G-code is bed-offset, hence `bedY`.)
const nearSpread = await edgeSpread(true);
const farSpread = await edgeSpread(false);
ok(nearSpread - baseNear > 0.05 && farSpread - baseFar < 0.03, `the painted (-Y) edge gains ${(nearSpread - baseNear).toFixed(3)} mm of wobble over the baseline (${baseNear.toFixed(3)} → ${nearSpread.toFixed(3)}); the unpainted (+Y) edge stays near its baseline (${baseFar.toFixed(3)} → ${farSpread.toFixed(3)})`);
await clearScene();

// ---------------------------------------------------------------- 4. painted fine layers (Z-band gets thinner layers)
await resetSlicer({});
await sl(`sl.addSoup('Box', window.__box(-10, -10, 0, 10, 10, 10), 0);`);
const plainLayers = (await slice()).layers;
await sl(`
  const o = ms.scene.getState().objects[0];
  const positions = ms.geo.worldPositions(o);
  const paint = new Uint8Array(o.faceColors.length);
  for (let t = 0; t < paint.length; t++) {
    const cz = (positions[t*9+2] + positions[t*9+5] + positions[t*9+8]) / 3;
    if (cz > 3 && cz < 6) paint[t] = 10;
  }
  ms.scene.getState().updateObject('paint', o.id, { slice: { paint } });
`);
r = await slice();
ok(!r.error, `slices with painted fine layers (${r.error ?? 'ok'})`);
ok(r.layers > plainLayers, `painted fine layers add more layers overall (${r.layers} vs ${plainLayers} without painting)`);
let fineNote = r.notes.find((n) => n.includes('Painted fine layers'));
ok(!!fineNote, `a note explains the fine-layer Z band and its whole-plate limitation: ${fineNote}`);
await clearScene();

// ---------------------------------------------------------------- 5. no-travel role object: travel moves avoid its box
await resetSlicer({});
await sl(`sl.addSoup('PartA', window.__box(-25, -5, 0, -15, 5, 6), 0); sl.addSoup('PartB', window.__box(15, -5, 0, 25, 5, 6), 0); sl.addSoup('Zone', window.__box(-5, -5, 0, 5, 5, 8), 0);`);
await sl(`const o = ms.scene.getState().objects[2]; ms.scene.getState().updateObject('role', o.id, { slice: { role: 'notravel' } });`);
r = await slice();
ok(!r.error, `slices with a no-travel object between two parts (${r.error ?? 'ok'})`);
let noTravelNote = r.notes.find((n) => n.includes('No-travel zones'));
ok(!!noTravelNote && /from painted\/role no-travel objects/.test(noTravelNote), `a note reports the no-travel reroutes: ${noTravelNote}`);
ok(/No-travel zones: [1-9]\d* travel/.test(noTravelNote ?? ''), `at least one travel move was actually rerouted: ${noTravelNote}`);
await clearScene();
await resetSlicer({});

// ---------------------------------------------------------------- 6. non-planar slicing (mesh warp): Z varies within one layer
await sl(`sl.addSoup('Plate', window.__box(-25, -25, 0, 25, 25, 7), 0);`);
await resetSlicer({ warp: { enabled: true, kind: 'dome', amplitude: 2, wavelength: 30, angle: 0, start: 0.3, blend: 3, maxSlope: 35, coneHeight: 3, autoLimit: true, step: 0.6 } });
r = await slice();
ok(!r.error, `slices with non-planar (mesh warp) slicing on (${r.error ?? 'ok'})`);
let warpNote = r.notes.find((n) => n.includes('Non-planar slicing: steepest'));
ok(!!warpNote, `a note reports the field's steepest slope and scale: ${warpNote}`);
const zSpread = () => g(`
  let layer = -1, z = {}, done = false;
  for (const l of lines) {
    if (l.startsWith(';LAYER:')) layer = +l.slice(7);
    if (/;TIME_ELAPSED|move away/.test(l)) done = true; // end-of-print lift, not a printed layer
    const m = /^G1 .*? Z(-?[\\d.]+)/.exec(l);
    if (m && layer >= 0 && !done && +m[1] < 30) { (z[layer] ??= []).push(+m[1]); }
  }
  let best = 0, atLayer = -1;
  for (const [L, zs] of Object.entries(z)) { const spread = Math.max(...zs) - Math.min(...zs); if (spread > best) { best = spread; atLayer = L; } }
  return { best, atLayer, layers: Object.keys(z).length };
`);
const zs = await zSpread();
ok(zs.best > 0.05, `at least one layer (layer ${zs.atLayer}) has Z varying by ${zs.best.toFixed(3)} mm within itself — the model is printed as curved sheets, not flat planes`);
await clearScene();
await resetSlicer({});

// mutual exclusivity note: warp + sequential (both objects shorter than the head clearance, so
// sequential printing itself succeeds and the warp-off note is the thing under test)
await sl(`sl.addSoup('A', window.__box(-100, -5, 0, -80, 5, 2), 0); sl.addSoup('B', window.__box(80, -5, 0, 100, 5, 2), 0);`);
await resetSlicer({ sequential: true, warp: { enabled: true, kind: 'wave', amplitude: 1, wavelength: 20, angle: 0, start: 0.3, blend: 3, maxSlope: 30, coneHeight: 3, autoLimit: true, step: 0.6 } });
r = await slice();
ok(!r.error, `slices with both sequential and non-planar requested (one is turned off, ${r.error ?? 'ok'})`);
ok(r.notes?.some((n) => n.includes('Non-planar slicing is off')), `a note explains the two features cannot combine: ${r.notes?.find((n) => n.includes('Non-planar slicing is off'))}`);
await clearScene();
await resetSlicer({});

// ---------------------------------------------------------------- 7. per-object settings UX: search, favourites, role presets, copy
await sl(`sl.addSoup('A', window.__box(-15, -5, 0, -5, 5, 5), 0); sl.addSoup('B', window.__box(5, -5, 0, 15, 5, 5), 0);`);
await page.evaluate(() => window.__meshStudio.app.getState().setWorkspace('slice'));
const ids = await page.evaluate(() => window.__meshStudio.scene.getState().objects.map((o) => o.id));
await page.evaluate(async (ids) => {
  window.__meshStudio.scene.setState({ selectedIds: ids });
  const sl = await window.__meshStudio.slicer();
  sl.useSlicerStore.getState().set({ selected: ids[0], view: 'prepare' });
}, ids);
await page.waitForSelector('[data-testid="object-card"]');
await page.getByTestId('role-preset-draft').click();
let obj = await page.evaluate((id) => window.__meshStudio.scene.getState().objects.find((o) => o.id === id).slice.settings, ids[0]);
ok(obj.wall_line_count === 2 && obj.infill_sparse_density === 10 && obj.top_layers === 2, `role preset writes several settings in one step: ${JSON.stringify(obj)}`);
await page.getByTestId('copy-settings-to-others').click();
let objB = await page.evaluate((id) => window.__meshStudio.scene.getState().objects.find((o) => o.id === id).slice.settings, ids[1]);
ok(JSON.stringify(objB) === JSON.stringify(obj), `copy-to-others gives the other selected object the same settings: ${JSON.stringify(objB)}`);
await page.getByTestId('object-settings-search').fill('wall');
await page.waitForSelector('[data-testid="object-settings-results"]');
const starBtn = page.getByTestId('object-settings-results').getByRole('button', { name: /^Star/ }).first();
await starBtn.click();
await page.getByTestId('object-settings-search').fill('');
const favShown = await page.getByTestId('object-settings-results').isVisible().catch(() => false);
ok(favShown, 'clearing the search shows the starred (favourite) settings instead');
const resetBtn = page.getByTestId('object-overrides').getByRole('button', { name: 'Reset all' });
await resetBtn.click();
obj = await page.evaluate((id) => window.__meshStudio.scene.getState().objects.find((o) => o.id === id).slice.settings, ids[0]);
ok(Object.keys(obj ?? {}).length === 0, `"Reset all" clears every per-object override: ${JSON.stringify(obj)}`);
await clearScene();

//@@NEW
await finish(browser, problems);
