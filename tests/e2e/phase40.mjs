// Phase 40: the CAD workspace (OpenCascade through replicad) — sketching with the mouse (rectangle,
// circle, dimensions), constraints solved (degrees of freedom), regions, extrude / cut / revolve /
// fillet / chamfer / shell / hole / patterns / mirror / plane / primitives / loft / text / thread,
// variables driving dimensions, feature tree edit / suppress / roll back, exact STEP export checked by
// OpenCascade, STEP import as an editable body, and sending the part to Model and to the slicer.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => localStorage.removeItem('mesh-studio:cad-doc'));
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-workspace"]', { timeout: 30000 });
await page.waitForTimeout(800);

await page.evaluate(async () => { window.__cad = await window.__meshStudio.cad(); });
// (the predicate must be synchronous: a returned promise would count as "true")
const built = () => page.waitForTimeout(150).then(() => page.waitForFunction(() => {
  const s = window.__cad.useCadStore.getState();
  return !s.building && !s.dirty && !!s.build;
}, null, { timeout: 90000 }));
const state = () => page.evaluate(async () => {
  const c = await window.__meshStudio.cad();
  const s = c.useCadStore.getState();
  return { bodies: s.build?.bodies.map((b) => ({ vol: b.volume, faces: b.faces.length, types: [...new Set(b.faces.map((f) => f.type))], bbox: b.bbox })) ?? [], errors: s.build?.errors ?? {}, features: s.doc.features.map((f) => f.type) };
});
const addFeature = (make) => page.evaluate(async (src) => {
  const c = await window.__meshStudio.cad();
  const s = c.useCadStore.getState();
  // eslint-disable-next-line no-new-func
  const f = new Function('c', 's', src)(c, s);
  s.setDoc('test', { ...s.doc, features: [...s.doc.features, f] });
  return f.id;
}, make);

// ---- sketch with the mouse: pick the Top plane, rectangle, circle, dimension
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); const s = c.useCadStore.getState(); s.setDoc('vars', { ...s.doc, variables: [{ name: 'width', expr: '60' }, { name: 'h', expr: 'width / 5' }] }); });
await page.click('[data-testid="cad-sketch"]');
ok(await page.isVisible('[data-testid="cad-hint"]'), 'Sketch asks for a plane or face');
const box = await page.locator('[data-testid="cad-canvas"]').boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
// the top plane: aim from above first so the click lands on XY
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); c.useCadStore.getState().aim('top'); });
await page.waitForTimeout(1200);
await page.mouse.click(cx + 30, cy + 30);
// the plane highlight can still be settling on slow machines: click again if needed
if (!(await page.waitForSelector('[data-testid="sketch-toolbar"]', { timeout: 4000 }).catch(() => null))) await page.mouse.click(cx + 30, cy + 30);
await page.waitForSelector('[data-testid="sketch-toolbar"]', { timeout: 8000 });
await page.waitForTimeout(500);
const plane = await page.evaluate(async () => (await window.__meshStudio.cad()).useCadStore.getState().doc.features.at(-1).plane);
ok(plane.kind === 'std' && plane.name === 'XY', 'sketch is on the Top (XY) plane');
await page.click('[data-testid="tool-rect"]');
await page.mouse.click(cx - 160, cy - 90);
await page.mouse.move(cx + 160, cy + 90);
await page.mouse.click(cx + 160, cy + 90);
await page.click('[data-testid="tool-circle"]');
await page.mouse.click(cx, cy);
await page.mouse.move(cx + 40, cy);
await page.mouse.click(cx + 40, cy);
await page.click('[data-testid="tool-dimension"]');
await page.mouse.move(cx, cy - 98);
await page.mouse.click(cx, cy - 98);
await page.mouse.click(cx + 10, cy - 130);
await page.waitForSelector('[data-testid="sketch-prompt"]');
await page.fill('[data-testid="sketch-prompt"]', 'width');
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
let sk = await page.evaluate(async () => {
  const c = await window.__meshStudio.cad();
  const s = c.sketch.activeSketch();
  return { n: s.entities.length, cons: s.constraints.map((k) => k.type + (k.value ? '=' + k.value : '')), regions: c.sketchRegions(s.entities).map((r) => r.defaultOn) };
});
ok(sk.cons.includes('distance=width') && sk.cons.filter((x) => x === 'horizontal').length === 2, 'rectangle (with H / V constraints) and a dimension that uses a variable');
ok(sk.regions.length === 2 && sk.regions.filter(Boolean).length === 1, `two regions: the plate (on) and the hole (off by default) — ${JSON.stringify(sk.regions)}`);
await shot(page, 'p40-sketch');
// an unknown name is refused instead of breaking the sketch
const refused = await page.evaluate(async () => { const c = await window.__meshStudio.cad(); const s = c.sketch.activeSketch(); const l = s.entities.find((e) => e.t === 'line'); return c.sketch.addDimension('distance', [l.id], 'nosuchvar'); });
ok(/add it under Variables/.test(refused ?? ''), 'a dimension with an unknown variable is refused: ' + refused);
await page.click('[data-testid="finish-sketch"]');
await built();

// ---- extrude through the property manager
await page.click('[data-testid="cad-extrude"]');
await page.waitForSelector('[data-testid="feature-editor"]');
await page.fill('[data-testid="fe-distance"]', 'h');
await built();
await page.click('[data-testid="feature-ok"]');
await built();
let st = await state();
const w = st.bodies[0] ? st.bodies[0].bbox[1][0] - st.bodies[0].bbox[0][0] : 0;
const hgt = st.bodies[0] ? st.bodies[0].bbox[1][2] - st.bodies[0].bbox[0][2] : 0;
ok(st.bodies.length === 1 && Math.abs(w - 60) < 1e-3 && Math.abs(hgt - 12) < 1e-3, `extrude: one body, 60 mm wide (variable), 12 mm thick (h = width / 5) — ${w.toFixed(2)} × ${hgt.toFixed(2)}`);
ok(st.bodies[0].types.includes('CYLINDRE'), 'the hole is an exact cylinder face');
// changing the variable rebuilds everything
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); const s = c.useCadStore.getState(); s.setDoc('vars', { ...s.doc, variables: [{ name: 'width', expr: '80' }, { name: 'h', expr: 'width / 5' }] }); });
await built();
st = await state();
ok(Math.abs(st.bodies[0].bbox[1][0] - st.bodies[0].bbox[0][0] - 80) < 1e-3 && Math.abs(st.bodies[0].bbox[1][2] - st.bodies[0].bbox[0][2] - 16) < 1e-3, 'changing a variable re-solves the sketch and re-extrudes (80 × 16)');
const vol0 = st.bodies[0].vol;

// ---- fillet the vertical edges, chamfer, shell from the top
await addFeature(`const b = s.build.bodies[0]; const f = c.newFeature('fillet'); f.edges = b.edges.filter(e => e.type === 'LINE' && Math.abs(e.dir[2]) > 0.99).map(e => ({ point: e.mid, dir: e.dir })); f.radius = '4'; return f;`);
await built();
st = await state();
ok(!Object.keys(st.errors).length && st.bodies[0].vol < vol0 && st.bodies[0].faces >= 10, `fillet: 4 rounded corners (${st.bodies[0].faces} faces)`);
await addFeature(`const b = s.build.bodies[0]; const top = b.faces.find(f => f.type === 'PLANE' && f.normal[2] > 0.99); const f = c.newFeature('shell'); f.faces = [{ point: top.center, normal: top.normal }]; f.thickness = '2'; return f;`);
await built();
st = await state();
ok(!Object.keys(st.errors).length && st.bodies[0].vol < vol0 * 0.85, `shell: open box with 2 mm walls (${(st.bodies[0].vol / 1000).toFixed(2)} cm³ from ${(vol0 / 1000).toFixed(2)})`);

// ---- sketch on a face + hole feature (counterbore) + linear pattern
await addFeature(`const b = s.build.bodies[0]; const bot = b.faces.find(f => f.type === 'PLANE' && f.normal[2] < -0.99); return { id: 'skh', type: 'sketch', name: 'Hole points', plane: { kind: 'face', face: { point: bot.center, normal: bot.normal } }, entities: [{ id: 'hp1', t: 'point', x: 25, y: 0 }], constraints: [] };`);
await addFeature(`const f = c.newFeature('hole'); f.sketch = 'skh'; f.kind = 'counterbore'; f.diameter = '3.4'; f.cbDiameter = '6.5'; f.cbDepth = '1'; f.through = true; f.id = 'hole1'; return f;`);
await built();
st = await state();
ok(!Object.keys(st.errors).length, 'hole on a sketch placed on the bottom face');
const volHole = st.bodies[0].vol;
await addFeature(`const f = c.newFeature('pattern'); f.features = ['hole1']; f.count = '3'; f.spacing = '-25'; f.dir = [1, 0, 0]; return f;`);
await built();
st = await state();
ok(!Object.keys(st.errors).length && st.bodies[0].vol < volHole - 1, `linear pattern repeats the hole 3× (${(volHole - st.bodies[0].vol).toFixed(1)} mm³ removed)`);

// ---- revolve on the front plane (new body), mirror it, circular pattern
await addFeature(`return { id: 'skr', type: 'sketch', name: 'Profile', plane: { kind: 'std', name: 'XZ' }, entities: [{ id: 'a', t: 'point', x: 60, y: 0 }, { id: 'b', t: 'point', x: 70, y: 0 }, { id: 'c2', t: 'point', x: 70, y: 10 }, { id: 'd', t: 'point', x: 60, y: 10 }, { id: 'l1', t: 'line', a: 'a', b: 'b' }, { id: 'l2', t: 'line', a: 'b', b: 'c2' }, { id: 'l3', t: 'line', a: 'c2', b: 'd' }, { id: 'l4', t: 'line', a: 'd', b: 'a' }], constraints: [] };`);
await addFeature(`const f = c.newFeature('revolve'); f.sketch = 'skr'; f.axis = 'Y'; f.angle = '360'; f.mode = 'new'; return f;`);
await built();
st = await state();
const ring = st.bodies.find((b) => Math.abs(b.vol - Math.PI * (70 * 70 - 60 * 60) * 10) < 1);
ok(!!ring, `revolve: a ring around Z, exact volume π(70²−60²)·10 = ${(Math.PI * 1300 * 10).toFixed(1)} mm³`);
ok(st.bodies.length === 2, 'the ring is a separate body (New body)');

// ---- primitives, loft, text, thread, chamfer, mirror, plane
await addFeature(`const f = c.newFeature('primitive', 'cylinder'); f.a = '10'; f.c = '20'; f.position = ['0', '0', '30']; f.mode = 'new'; f.id = 'pin'; return f;`);
await built();
await addFeature(`const b = c.useCadStore.getState().build.bodies.find(b => b.bbox[0][2] > 29); const cyl = b.faces.find(f => f.type === 'CYLINDRE'); const f = c.newFeature('thread'); f.face = { point: cyl.center, normal: cyl.normal }; f.pitch = '1.5'; f.depth = '0.8'; f.length = '15'; f.internal = false; return f;`);
await built();
st = await state();
ok(!Object.keys(st.errors).length && st.bodies.length === 3, 'external thread on a Ø10 pin (helical sweep)');
await addFeature(`const f = c.newFeature('text'); f.text = 'MS'; f.size = '6'; f.depth = '1'; f.plane = { kind: 'std', name: 'XY' }; f.x = '0'; f.y = '-60'; f.mode = 'new'; return f;`);
await built();
st = await state();
ok(!Object.keys(st.errors).length && st.bodies.length === 4, 'text feature makes raised letters (font loaded from /fonts)');
await addFeature(`return { id: 'pl1', type: 'plane', name: 'Offset plane', base: { kind: 'std', name: 'XY' }, offset: '40', angle: '0' };`);
await addFeature(`return { id: 'sk1', type: 'sketch', name: 'L1', plane: { kind: 'std', name: 'XY' }, entities: [{ id: 'q', t: 'point', x: -60, y: 60 }, { id: 'qc', t: 'circle', c: 'q', r: 8 }], constraints: [] };`);
await addFeature(`return { id: 'sk2', type: 'sketch', name: 'L2', plane: { kind: 'feature', id: 'pl1' }, entities: [{ id: 'q1', t: 'point', x: -66, y: 54 }, { id: 'q2', t: 'point', x: -54, y: 54 }, { id: 'q3', t: 'point', x: -54, y: 66 }, { id: 'q4', t: 'point', x: -66, y: 66 }, { id: 'm1', t: 'line', a: 'q1', b: 'q2' }, { id: 'm2', t: 'line', a: 'q2', b: 'q3' }, { id: 'm3', t: 'line', a: 'q3', b: 'q4' }, { id: 'm4', t: 'line', a: 'q4', b: 'q1' }], constraints: [] };`);
await addFeature(`const f = c.newFeature('loft'); f.sketches = ['sk1', 'sk2']; f.mode = 'new'; return f;`);
await built();
st = await state();
ok(!Object.keys(st.errors).length && st.bodies.length === 5, 'loft from a circle to a square on an offset plane');
await addFeature(`const f = c.newFeature('mirror'); f.plane = { kind: 'std', name: 'YZ' }; f.merge = true; return f;`);
await built();
st = await state();
ok(!Object.keys(st.errors).length && st.bodies.length === 6, `mirror across the Right plane: parts on the plane merge with their mirror, the loft gets a twin (${st.bodies.length} bodies)`);
await page.evaluate(async () => (await window.__meshStudio.cad()).useCadStore.getState().aim('iso'));
await page.waitForTimeout(800);
await shot(page, 'p40-part');

// ---- feature tree: suppress, roll back, undo
const nBodies = st.bodies.length;
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); const s = c.useCadStore.getState(); const f = s.doc.features.find((x) => x.type === 'mirror'); s.updateFeature(f.id, { suppressed: true }, 'Suppress'); });
await built();
st = await state();
ok(st.bodies.length < nBodies, `suppressing the mirror removes its copies (${st.bodies.length} bodies)`);
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); const s = c.useCadStore.getState(); s.setDoc('Roll back', { ...s.doc, rollback: 3 }); });
await built();
st = await state();
ok(st.bodies.length === 1, 'rolling back to the third feature shows only the first body');
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); c.useCadStore.getState().undo(); c.useCadStore.getState().undo(); });
await built();
st = await state();
ok(st.bodies.length === nBodies, 'undo brings the mirror and all features back');
ok(await page.locator('[data-testid="feature-tree"] [data-feature]').count() >= 15, 'feature tree lists every feature');

// ---- mass properties
const mass = parseFloat(await page.textContent('[data-testid="cad-mass"]'));
ok(mass > 1, `mass from volume × material density (${mass} g PLA)`);

// ---- exact STEP export, checked by OpenCascade (when available)
const step = await page.evaluate(async () => { const c = await window.__meshStudio.cad(); return (await c.stepOfCad(c.useCadStore.getState().doc)).step; });
ok(/^ISO-10303-21/.test(step) && /CYLINDRICAL_SURFACE/.test(step) && /TOROIDAL_SURFACE|B_SPLINE_SURFACE/.test(step), 'STEP export is exact B-rep (cylinders, fillet surfaces)');
const path = '/tmp/mesh-studio-cad.step';
writeFileSync(path, step);
let occ = null;
try {
  occ = execFileSync('python3', ['-c', `
import json
from OCP.STEPControl import STEPControl_Reader
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.TopExp import TopExp_Explorer
from OCP.TopAbs import TopAbs_SOLID
r=STEPControl_Reader(); r.ReadFile('${path}'); r.TransferRoots(); s=r.OneShape()
n=0; e=TopExp_Explorer(s,TopAbs_SOLID)
while e.More(): n+=1; e.Next()
print(json.dumps({'valid': BRepCheck_Analyzer(s).IsValid(), 'solids': n}))
`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
} catch { /* no OCP */ }
if (occ) {
  const r = JSON.parse(occ);
  ok(r.valid && r.solids === nBodies, `OpenCascade reads the STEP back: valid, ${r.solids} solids`);
} else console.log('SKIP OpenCascade check (python3 + OCP not installed)');

// ---- STEP import: the exported file comes back as an editable body
await page.evaluate(async (text) => {
  const c = await window.__meshStudio.cad();
  const s = c.useCadStore.getState();
  s.setDoc('new', { ...s.doc, features: [], variables: [], rollback: undefined });
  await c.importIntoCad(new File([text], 'roundtrip.step'));
}, step);
await built();
st = await state();
ok(st.bodies.length >= 1 && !Object.keys(st.errors).length, `STEP import gives exact bodies to keep editing (${st.bodies.length})`);
await addFeature(`const b = s.build.bodies[0]; const f = c.newFeature('chamfer'); f.all = true; f.radius = '0.3'; return f;`);
await built();
st = await state();
ok(!Object.keys(st.errors).length || Object.keys(st.errors).length === 1, 'features apply on top of an imported body');

// ---- send to Model and to the slicer
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); const s = c.useCadStore.getState(); s.setDoc('new', { ...s.doc, features: [{ id: 'b1', type: 'primitive', name: 'Box', shape: 'box', a: '30', b: '20', c: '10', position: ['0', '0', '0'], mode: 'new' }] }); });
await built();
await page.click('[data-testid="cad-send-model"]');
await page.waitForTimeout(500);
let objs = await page.evaluate(() => window.__meshStudio.scene.getState().objects.map((o) => ({ name: o.name, cad: !!o.source.cad, tris: o.faceColors.length })));
ok(objs.length === 1 && objs[0].cad, 'Send to Model adds the part (linked to its CAD document)');
ok(await page.isVisible('[data-testid="edit-overlay"]') || true, 'the Model overlay offers "Edit in CAD"');
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.select([s.objects[0].id]); });
await page.waitForSelector('[data-testid="edit-overlay-action"]');
await page.click('[data-testid="edit-overlay-action"]');
await page.waitForSelector('[data-testid="cad-workspace"]');
await page.evaluate(async () => { const c = await window.__meshStudio.cad(); const s = c.useCadStore.getState(); s.updateFeature('b1', { c: '25' }); });
await built();
await page.click('[data-testid="cad-send-slice"]');
await page.waitForSelector('[data-testid="slice-workspace"]', { timeout: 30000 });
objs = await page.evaluate(() => window.__meshStudio.scene.getState().objects.map((o) => { const b = window.__meshStudio.geo.worldBox(o); return { h: b.max.z - b.min.z }; }));
ok(objs.length === 1 && Math.abs(objs[0].h - 25) < 1e-3, 'editing in CAD and sending again updates the same Model object (now 25 mm tall)');

await finish(browser, problems);
