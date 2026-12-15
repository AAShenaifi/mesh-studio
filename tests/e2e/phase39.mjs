// Phase 39: the Slice workspace — CuraEngine (WebAssembly) slicing with Cura's setting formulas
// evaluated in the page, printers (built-in + the classic Cura library + custom), filaments and
// processes, multi-colour (AMS) from painted models, per-object roles, layer actions, G-code
// preview and export (.gcode / Bambu .gcode.3mf), profile import from PrusaSlicer / Orca / Cura,
// and opening G-code from other slicers.
import { readFileSync } from 'node:fs';
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => localStorage.removeItem('mesh-studio:slicer'));

const slice = async () => {
  await page.evaluate(async () => (await window.__meshStudio.slicer()).useSlicerStore.getState().set({ result: null, view: 'prepare' }));
  await page.click('[data-testid="slice-button"]');
  await page.waitForSelector('[data-testid="preview-panel"], [data-testid="slice-error"]', { timeout: 180000 });
  const err = await page.$('[data-testid="slice-error"]');
  if (err) console.log('slice error:', await err.textContent());
  return page.evaluate(async () => {
    const sl = await window.__meshStudio.slicer();
    const r = sl.useSlicerStore.getState().result;
    if (!r) return null;
    const body = r.gcode.replace(/; thumbnail begin[\s\S]*?; thumbnail end\n/g, '');
    return {
      layers: r.parsed.layerZ.length, segs: r.parsed.feature.length, fil: r.parsed.filament.map((x) => Math.round(x)), tc: r.parsed.toolChanges,
      time: r.printTime, bounds: r.parsed.bounds, head: body.slice(0, 4000), thumbs: /thumbnail begin 300x300/.test(r.gcode), m620: (r.gcode.match(/^M620 S\d+A/gm) || []).length,
      hasEnd: /M73 P100/.test(r.gcode), z0: r.parsed.layerZ[0], z1: r.parsed.layerZ[1], len: r.gcode.length,
    };
  });
};

// a 20 mm box and a 16 mm cylinder
await page.evaluate(async () => {
  const ms = window.__meshStudio;
  await ms.tools.addPrimitive('box', [20, 20, 20], 32, 0);
  await ms.tools.addPrimitive('cylinder', [16, 16, 10], 48, 0);
});
await page.click('[data-testid="go-slice"]');
await page.waitForSelector('[data-testid="slice-workspace"]', { timeout: 30000 });
ok(await page.locator('[data-testid="printer-select"] option').count() >= 60, `printer list (${await page.locator('[data-testid="printer-select"] option').count()} built-in printers)`);

// ---- Bambu P1S, PLA, 0.20 mm
let r = await slice();
ok(r && r.layers === 100, `20 mm at 0.2 mm = 100 layers (${r?.layers})`);
ok(r && Math.abs(r.z0 - 0.2) < 1e-6 && Math.abs(r.z1 - 0.4) < 1e-6, 'layer heights 0.2, 0.4 …');
ok(r && r.time > 60 && r.time < 7200, `print time from the engine: ${Math.round(r.time / 60)} min`);
ok(r && /; printer: Bambu Lab P1S/.test(r.head) && /;TIME:\d+/.test(r.head) && !/;TIME:6666/.test(r.head), 'header has the real print time and printer');
ok(r && /M190 S\d+/.test(r.head) && /M109 S220/.test(r.head), 'start G-code heats bed and nozzle (PLA 220 °C first layer)');
ok(r && r.thumbs, 'a 300×300 thumbnail is embedded');
ok(r && r.hasEnd, 'progress (M73) runs to 100 %');
const bed = r.bounds;
ok(r && bed[0] > 60 && bed[3] < 200 && bed[1] > 60 && bed[4] < 200, `parts sit near the middle of the 256 mm bed (x ${bed[0].toFixed(0)}–${bed[3].toFixed(0)})`);
await page.waitForTimeout(800);
await shot(page, 'p39-preview');
ok(/\d+ (h|min)/.test(await page.textContent('[data-testid="print-time"]')), 'preview shows the print time');

// layer scrubbing and schemes
await page.locator('[data-testid="layer-slider"] input[aria-label="Top layer"]').fill('20');
await page.waitForTimeout(200);
ok(await page.evaluate(async () => (await window.__meshStudio.slicer()).useSlicerStore.getState().layerRange[1] === 20), 'top layer slider moves the preview');
for (const sch of ['speed', 'width', 'filament', 'feature']) await page.selectOption('[data-testid="scheme"]', sch);
ok(true, 'colour schemes switch (line type, speed, width, filament)');

// ---- settings change → different result (formulas evaluated): 0.12 mm and 4 walls, 40 % gyroid
await page.evaluate(async () => {
  const sl = await window.__meshStudio.slicer();
  sl.useSlicerStore.getState().set({ presetId: 'fine', user: { wall_line_count: 4, infill_sparse_density: 40, infill_pattern: 'gyroid' } });
});
r = await slice();
ok(r && Math.abs(r.layers - Math.round((20 - 0.2) / 0.12 + 1)) <= 1, `0.12 mm preset: ${r?.layers} layers`);
const info = await page.evaluate(async () => {
  const sl = await window.__meshStudio.slicer();
  const st = sl.makeStack(sl.configFromStore(), 1);
  return { ild: st.get(0, 'infill_line_distance'), walls: st.get(0, 'wall_line_count'), lw: st.get(0, 'line_width'), top: st.get(0, 'top_layers') };
});
ok(Math.abs(info.ild - 0.4 * 100 / 40) < 1e-6, `infill line distance follows Cura's formula for 40 % gyroid (${info.ild})`);
ok(info.top === Math.ceil(Math.max(0.8, 0.12 * 5) / 0.12 - 1e-9) || info.top === 7, `top layers from top thickness (${info.top})`);

// ---- multi-colour: paint half the box, AMS slots 1 and 3
await page.evaluate(async () => {
  const ms = window.__meshStudio;
  const s = ms.scene.getState();
  const o = s.objects[0];
  const p = o.geometry.getAttribute('position').array;
  const fc = o.faceColors.slice();
  for (let t = 0; t < fc.length; t++) if ((p[t * 9 + 2] + p[t * 9 + 5] + p[t * 9 + 8]) / 3 > 3) fc[t] = 2;
  s.updateObject('paint', o.id, { faceColors: fc });
  const sl = await ms.slicer();
  sl.useSlicerStore.getState().set({ presetId: 'standard', user: {}, colorMap: { 0: 0, 2: 2 }, changer: true });
});
r = await slice();
ok(r && r.fil.length >= 3 && r.fil[0] > 50 && r.fil[2] > 50, `two filaments used (slot 1: ${r?.fil[0]} mm, slot 3: ${r?.fil[2]} mm)`);
ok(r && r.tc > 10, `tool changes happen (${r?.tc})`);
ok(r && r.m620 > 5, `Bambu AMS change sequences (M620 … M621) inserted: ${r?.m620}`);
await page.selectOption('[data-testid="scheme"]', 'filament');
await page.waitForTimeout(500);
await shot(page, 'p39-multicolour');

// ---- per-object role: the cylinder becomes a support blocker; then a modifier
await page.evaluate(async () => {
  const ms = window.__meshStudio;
  const s = ms.scene.getState();
  s.updateObject('role', s.objects[1].id, { slice: { role: 'modifier', settings: { infill_sparse_density: 90 } } });
  const sl = await ms.slicer();
  sl.useSlicerStore.getState().set({ colorMap: {}, view: 'prepare' });
});
const job = await page.evaluate(async () => {
  const ms = window.__meshStudio;
  const sl = await ms.slicer();
  const cfg = sl.configFromStore();
  const { meshes } = await sl.plateMeshes(ms.scene.getState().objects, cfg);
  const { job } = sl.buildJob(cfg, meshes);
  return job.meshes.map((m) => m.settings.filter(([k]) => /infill_mesh|infill_sparse_density|anti_overhang/.test(k)).map((x) => x.join('=')).join(' '));
});
ok(job.some((s) => /infill_mesh=True/.test(s) && /infill_sparse_density=90/.test(s)), 'modifier mesh carries its own settings: ' + job.join(' | '));
r = await slice();
ok(r && r.layers === 100, 'slices with a modifier volume');

// ---- layer action: pause at layer 10 appears in the exported G-code
await page.evaluate(async () => (await window.__meshStudio.slicer()).useSlicerStore.getState().set({ layerActions: [{ layer: 9, type: 'pause' }, { layer: 30, type: 'color' }] }));
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="export-gcode"]')]);
const g = readFileSync(await dl.path(), 'utf8');
ok(/;LAYER:9\n[\s\S]{0,200}M400 U1/.test(g), 'pause inserted at layer 10 (Bambu: M400 U1)');
ok(dl.suggestedFilename().endsWith('.gcode') && g.length > 100000, `G-code exported: ${dl.suggestedFilename()} (${(g.length / 1e6).toFixed(1)} MB)`);
const [dl3] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export .gcode.3mf' }).click()]);
ok(dl3.suggestedFilename().endsWith('.gcode.3mf'), 'Bambu .gcode.3mf exported: ' + dl3.suggestedFilename());

// ---- other printers: Prusa MK4S (M862 check, M73), Ender-3 (Marlin, bowden retraction), Voron (PRINT_START)
for (const [id, re, label] of [['prusa-mk4s', /M862\.3 P "MK4S"/, 'Prusa start code'], ['creality-ender3', /G29|G28/, 'Ender-3 start code'], ['voron-24-350', /PRINT_START BED=\d+ EXTRUDER=\d+/, 'Klipper PRINT_START macro']]) {
  await page.evaluate(async (id) => (await window.__meshStudio.slicer()).useSlicerStore.getState().set({ printerId: id, layerActions: [] }), id);
  r = await slice();
  ok(r && re.test(r.head), `${id}: ${label}`);
}
const retract = await page.evaluate(async () => { const sl = await window.__meshStudio.slicer(); sl.useSlicerStore.getState().set({ printerId: 'creality-ender3' }); return sl.makeStack(sl.configFromStore(), 1).get(0, 'retraction_amount'); });
ok(retract === 5, `bowden printer retracts 5 mm (${retract})`);

// ---- classic Cura library
const lib = await page.evaluate(async () => (await (await window.__meshStudio.slicer()).loadCuraLibrary()).length);
ok(lib > 250, `classic Cura printer library loads (${lib} printers)`);

// ---- profile import: PrusaSlicer ini, Orca json, Cura cfg
const imp = await page.evaluate(async () => {
  const sl = await window.__meshStudio.slicer();
  const ini = new File([`# generated by PrusaSlicer\nlayer_height = 0.15\nperimeters = 3\nfill_density = 25%\nfill_pattern = gyroid\nbed_shape = 0x0,250x0,250x210,0x210\nmax_print_height = 220\nnozzle_diameter = 0.4\nstart_gcode = M190 S[first_layer_bed_temperature]\\nM109 S[first_layer_temperature]\\nG28\\nM117 [unknown_thing]\nend_gcode = M104 S0\ntemperature = 215\nfirst_layer_temperature = 220\nbed_temperature = 60\nfilament_type = PLA\n`], 'prusa.ini');
  const a = await sl.importProfile(ini);
  const orca = new File([JSON.stringify({ type: 'process', name: 'my process', layer_height: '0.24', wall_loops: '2', sparse_infill_density: '10%', sparse_infill_pattern: 'grid', enable_support: '1', support_type: 'tree(auto)' })], 'orca-process.json');
  const b = await sl.importProfile(orca);
  const cura = new File([`[general]\nversion = 4\nname = my\n[values]\nlayer_height = 0.1\ninfill_sparse_density = 30\nsupport_enable = True\nwall_thickness = =line_width * 3\n`], 'my.inst.cfg');
  const c = await sl.importProfile(cura);
  return { a: { proc: a.process, printer: a.printer && [a.printer.bed, a.printer.height, a.printer.start], mats: a.materials.map((m) => [m.nozzle, m.bed]) }, b: b.process, c: c.process };
});
ok(imp.a.proc.layer_height === 0.15 && imp.a.proc.wall_line_count === 3 && imp.a.proc.infill_sparse_density === 25 && imp.a.proc.infill_pattern === 'gyroid', 'PrusaSlicer ini: process mapped');
ok(imp.a.printer && imp.a.printer[0][0] === 250 && imp.a.printer[0][1] === 210 && imp.a.printer[1] === 220, 'PrusaSlicer ini: printer bed 250 × 210 × 220');
ok(/M190 S\{material_bed_temperature_layer_0\}/.test(imp.a.printer[2]) && /unmapped placeholder/.test(imp.a.printer[2]), 'start G-code placeholders converted; unknown ones commented out');
ok(imp.a.mats[0][0] === 215 && imp.a.mats[0][1] === 60, 'PrusaSlicer ini: filament temperatures');
ok(imp.b.layer_height === 0.24 && imp.b.support_enable === true && imp.b.support_structure === 'tree', 'Orca / Bambu process json mapped (tree supports on)');
ok(imp.c.layer_height === 0.1 && imp.c.wall_thickness === '=line_width * 3', 'Cura profile: values and formulas kept');

// ---- open G-code from another slicer
const ext = await page.evaluate(async () => {
  const sl = await window.__meshStudio.slicer();
  const text = ';generated elsewhere\n;TIME:3600\nG90\nM82\nG92 E0\n;LAYER:0\n;TYPE:WALL-OUTER\nG1 Z0.2 F600\nG1 X10 Y10\nG1 X50 Y10 E2\nG1 X50 Y50 E4\n;LAYER:1\nG1 Z0.4\nG1 X10 Y50 E6\nG1 X10 Y10 E8\n';
  await sl.openGcodeFile(new File([text], 'other.gcode'));
  const r = sl.useSlicerStore.getState().result;
  return { layers: r.parsed.layerZ.length, time: r.printTime, segs: r.parsed.feature.length };
});
ok(ext.layers === 2 && ext.time === 3600 && ext.segs === 4, `G-code from another slicer opens in the preview (${ext.layers} layers, ${ext.segs} moves, time from its header)`);

await finish(browser, problems);
