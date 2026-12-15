// Phase 55: CAD advanced features II — surfacing (offset, thicken, fill, ruled, extend), delete / replace /
// move face, draft, variable fillet, staggered / symmetric / curve / skip patterns, configurations (table,
// switch, export each), script features (+3 examples, errors in the tree), frozen children, repair references.
import { readFileSync } from 'node:fs';
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const PW = process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs';
void PW;
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => localStorage.removeItem('mesh-studio:cad-doc'));
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-toolbar"]', { timeout: 30000 });
await page.evaluate(async () => { window.__cad = await window.__meshStudio.cad(); });

const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;
const settle = async () => {
  await page.waitForTimeout(60);
  await page.waitForFunction(() => { const s = window.__cad.useCadStore.getState(); return !s.dirty && !s.building && !!s.build; }, null, { timeout: 180000 });
  const err = await page.evaluate(() => window.__cad.useCadStore.getState().buildError);
  if (err) { ok(false, `build failed: ${err}`); await page.evaluate(() => window.__cad.useCadStore.setState({ buildError: null })); }
};
const result = () => page.evaluate(() => {
  const b = window.__cad.useCadStore.getState().build;
  return { errors: Object.fromEntries(Object.entries(b.errors).filter(([k]) => k !== '_mesh')), vols: b.bodies.map((x) => x.volume), bbox: b.bodies.map((x) => x.bbox), surfs: (b.surfaces || []).map((x) => x.area), info: b.info || {} };
});
const load = async (features, extra = {}) => {
  await page.evaluate(({ features, extra }) => {
    const s = window.__cad.useCadStore.getState();
    s.setDoc('t', { ...s.doc, variables: [], configs: undefined, activeConfig: undefined, ...extra, features });
    window.__cad.useCadStore.setState({ mode: { kind: 'none' } });
  }, { features, extra });
  await settle();
  return result();
};
const box = (id, a, b, c, pos = ['0', '0', '0'], mode = 'new') => ({ id, type: 'primitive', name: id, shape: 'box', a, b, c, position: pos, mode });
const cyl = (id, d, h, pos, mode) => ({ id, type: 'primitive', name: id, shape: 'cylinder', a: d, b: d, c: h, position: pos, mode });
const P = (id, x, y) => ({ id, t: 'point', x, y });
const L = (id, a, b) => ({ id, t: 'line', a, b });
const sk = (id, entities, plane = { kind: 'std', name: 'XY' }) => ({ id, type: 'sketch', name: id, plane, entities, constraints: [] });
const top = { point: [0, 0, 10], normal: [0, 0, 1] };
const B = box('b1', '20', '20', '10');

// ================= 6. surfacing
let r = await load([B, { id: 'os', type: 'offsetSurface', name: 'Offset 1', faces: [top], distance: '5' }]);
ok(r.surfs.length === 1 && near(r.surfs[0], 400, 1e-6) && r.vols.length === 1, 'offset surface: a 20×20 surface 5 mm above the top face (solid untouched)');
r = await load([B, { id: 'os', type: 'offsetSurface', name: 'Offset 1', faces: [top], distance: '5' }, { id: 'th', type: 'thicken', name: 'Thicken 1', faces: [{ point: [0, 0, 15], normal: [0, 0, 1] }], thickness: '2', mode: 'new' }]);
ok(r.vols.length === 2 && near(r.vols[1], 800, 1e-6), 'thicken the surface into a new 20×20×2 solid');
r = await load([B, { id: 'th', type: 'thicken', name: 'Thicken 1', faces: [top], thickness: '3', mode: 'add', both: true }]);
ok(r.vols.length === 1 && near(r.vols[0], 4000 + 600, 1e-6), 'thicken both sides of a face and add (half inside the box): +600');
// delete face → open surface → fill (sewn back into a solid)
r = await load([B, { id: 'df', type: 'deleteFace', name: 'Delete face 1', faces: [top], heal: false }]);
ok(r.vols.length === 0 && r.surfs.length === 1 && near(r.surfs[0], 1200, 1e-6), 'delete face without healing: the box becomes an open surface (5 faces)');
const rimEdges = [[0, -10, 10, [1, 0, 0]], [10, 0, 10, [0, 1, 0]], [0, 10, 10, [1, 0, 0]], [-10, 0, 10, [0, 1, 0]]].map(([x, y, z, d]) => ({ point: [x, y, z], dir: d }));
r = await load([B, { id: 'df', type: 'deleteFace', name: 'Delete face 1', faces: [top], heal: false }, { id: 'fs', type: 'fillSurface', name: 'Fill 1', edges: rimEdges, merge: false }]);
ok(r.surfs.length === 2 && near(r.surfs[1], 400, 1e-3), 'fill (boundary) surface over the open rim: 400 mm²');
r = await load([B, { id: 'df', type: 'deleteFace', name: 'Delete face 1', faces: [top], heal: false }, { id: 'fs', type: 'fillSurface', name: 'Fill 1', edges: rimEdges, merge: true }]);
ok(r.vols.length === 1 && near(r.vols[0], 4000, 1e-3) && r.surfs.length === 0, 'fill + sew closes the surface back into the 4000 mm³ solid');
// ruled
r = await load([B, { id: 'rs', type: 'ruledSurface', name: 'Ruled 1', edges: [{ point: [0, -10, 10], dir: [1, 0, 0] }, { point: [0, 10, 0], dir: [1, 0, 0] }] }]);
ok(r.surfs.length === 1 && near(r.surfs[0], 20 * Math.hypot(20, 10), 1e-3), 'ruled surface between two opposite box edges: 20 × √(20² + 10²)');
// extend: plane and cylinder
r = await load([B, { id: 'os', type: 'offsetSurface', name: 'Offset 1', faces: [top], distance: '5' }, { id: 'ex', type: 'extendSurface', name: 'Extend 1', faces: [{ point: [0, 0, 15], normal: [0, 0, 1] }], distance: '3' }]);
ok(near(r.surfs[0], 26 * 26, 1e-3), 'extend a flat surface by 3 on every edge: 26 × 26');
await load([cyl('c1', '20', '10', ['0', '0', '0'], 'new')]);
const cf = await page.evaluate(() => window.__cad.useCadStore.getState().build.bodies[0].faces.find((f) => f.type === 'CYLINDRE'));
await load([cyl('c1', '20', '10', ['0', '0', '0'], 'new'), { id: 'os', type: 'offsetSurface', name: 'Offset 1', faces: [{ point: cf.center, normal: cf.normal }], distance: '2' }]);
const sf = await page.evaluate(() => window.__cad.useCadStore.getState().build.surfaces[0].faces[0]);
r = await load([cyl('c1', '20', '10', ['0', '0', '0'], 'new'), { id: 'os', type: 'offsetSurface', name: 'Offset 1', faces: [{ point: cf.center, normal: cf.normal }], distance: '2' }, { id: 'ex', type: 'extendSurface', name: 'Extend 1', faces: [{ point: sf.center, normal: sf.normal }], distance: '3' }]);
ok(near(r.surfs[0], 2 * Math.PI * 12 * 16, 1e-2), 'extend a cylindrical surface along its axis (R12, 10 → 16 tall)');
await shot(page, 'p55-surface');

// ================= direct edit
await load([B, cyl('h', '6', '10', ['0', '0', '0'], 'cut')]);
const hole = await page.evaluate(() => window.__cad.useCadStore.getState().build.bodies[0].faces.find((f) => f.type === 'CYLINDRE'));
r = await load([B, cyl('h', '6', '10', ['0', '0', '0'], 'cut'), { id: 'df', type: 'deleteFace', name: 'Delete face 1', faces: [{ point: hole.center, normal: hole.normal }], heal: true }]);
ok(r.vols.length === 1 && near(r.vols[0], 4000, 1e-3), 'delete the hole face with heal: the hole is gone (4000 mm³)');
r = await load([B, { id: 'mf', type: 'moveFace', name: 'Move face 1', faces: [top], distance: '5' }]);
ok(near(r.vols[0], 6000, 1e-6) && near(r.bbox[0][1][2], 15, 1e-6), 'move face +5: the box grows to 15 tall');
r = await load([B, { id: 'mf', type: 'moveFace', name: 'Move face 1', faces: [top], distance: '-4' }]);
ok(near(r.vols[0], 2400, 1e-6), 'move face −4: 6 tall');
r = await load([B, cyl('h', '6', '10', ['0', '0', '0'], 'cut'), { id: 'mf', type: 'moveFace', name: 'Move face 1', faces: [{ point: hole.center, normal: hole.normal }], distance: '-1' }]);
ok(near(r.vols[0], 4000 - Math.PI * 16 * 10, 1e-3), 'move the hole face out by 1: Ø6 → Ø8');
const rf = (d) => [B, { id: 'os', type: 'offsetSurface', name: 'Offset 1', faces: [top], distance: d }, { id: 'ex', type: 'extendSurface', name: 'Extend 1', faces: [{ point: [0, 0, 10 + Number(d)], normal: [0, 0, 1] }], distance: '3' }, { id: 'rf', type: 'replaceFace', name: 'Replace face 1', faces: [top], tool: { point: [0, 0, 10 + Number(d)], normal: [0, 0, 1] } }];
r = await load(rf('5'));
ok(near(r.vols[0], 6000, 1e-3), 'replace face up to a surface 5 mm above');
r = await load(rf('-4'));
ok(near(r.vols[0], 2400, 1e-3), 'replace face down to a surface inside the part');

// ================= 7. draft, variable fillet
r = await load([B, { id: 'dr', type: 'draft', name: 'Draft 1', faces: [{ point: [10, 0, 5], normal: [1, 0, 0] }], neutral: { kind: 'std', name: 'XY' }, angle: '10' }]);
ok(near(r.vols[0], 4000 - 0.5 * 10 * Math.tan((10 * Math.PI) / 180) * 10 * 20, 1e-3), 'draft 10° on one side face about the bottom plane (exact wedge removed)');
r = await load([B, { id: 'dr', type: 'draft', name: 'Draft 1', faces: [{ point: [10, 0, 5], normal: [1, 0, 0] }, { point: [-10, 0, 5], normal: [-1, 0, 0] }], neutral: { kind: 'std', name: 'XY' }, angle: '5', flip: true }]);
ok(r.vols[0] > 4000, 'flipped pull direction drafts outward');
const fil = (x) => [B, { id: 'fi', type: 'fillet', name: 'Fillet 1', edges: [{ point: [0, -10, 10], dir: [1, 0, 0] }], radius: '1', ...x }];
const c1 = (await load(fil({}))).vols[0], c3 = (await load(fil({ radius: '3' }))).vols[0];
r = await load(fil({ radius2: '3' }));
ok(Object.keys(r.errors).length === 0 && r.vols[0] < c1 && r.vols[0] > c3, `variable fillet R1 → R3 removes between the R1 and R3 fillets (${r.vols[0].toFixed(2)})`);
// variable fillet through the editor
await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); window.__cad.useCadStore.setState({ mode: { kind: 'feature', feature: structuredClone({ ...s.doc.features[1], radius2: undefined }), isNew: false, pick: 'none' } }); });
await page.click('#fe-variable');
await page.fill('[data-testid="fe-radius2"]', '2.5');
await page.click('[data-testid="feature-ok"]');
await settle();
ok(await page.evaluate(() => window.__cad.useCadStore.getState().doc.features[1].radius2) === '2.5', 'editor: "Variable radius" switch + end radius');

// ================= 8. patterns
const plate = [box('p', '100', '100', '2'), cyl('c1', '4', '10', ['0', '0', '0'], 'cut')];
const holes = (res) => Math.round((20000 - res.vols[0]) / (Math.PI * 4 * 2));
const pat = (x) => ({ id: 'pa', type: 'pattern', name: 'Linear pattern 1', kind: 'linear', features: ['c1'], count: '3', spacing: '10', dir: [1, 0, 0], ...x });
ok(holes(await load([...plate, pat({ symmetric: true })])) === 5, 'bidirectional (symmetric) linear pattern: 3 each way = 5 holes');
ok(holes(await load([...plate, pat({ symmetric: true, dir2: [0, 1, 0], count2: '2', spacing2: '10', symmetric2: true })])) === 15, 'symmetric in both directions: 5 × 3 = 15');
r = await load([...plate, pat({ dir2: [0, 1, 0], count2: '3', spacing2: '10', stagger: '5' })]);
ok(holes(r) === 9 && r.info.pa.note === '9 instances', 'staggered 3 × 3 grid');
const stag = await page.evaluate(() => window.__cad.useCadStore.getState().build.bodies[0].faces.filter((f) => f.type === 'CYLINDRE').map((f) => f.axis.point.slice(0, 2).map((v) => Math.round(v * 100) / 100)));
ok(stag.some(([x, y]) => near(x, 5) && near(y, 10)) && stag.some(([x, y]) => near(x, 0) && near(y, 20)) && stag.some(([x, y]) => near(x, 25) && near(y, 10)), 'odd rows shift by the stagger (5, 10) / (25, 10), even rows do not (0, 20)');
ok(holes(await load([...plate, pat({ dir2: [0, 1, 0], count2: '3', spacing2: '10', skip: '2:2, 3:3' })])) === 7, 'skip instances 2:2 and 3:3 → 7 holes');
const plate2 = [box('p', '100', '100', '2'), cyl('c2', '4', '10', ['30', '0', '0'], 'cut')];
ok(holes(await load([...plate2, { id: 'pa', type: 'pattern', name: 'Circular pattern 1', kind: 'circular', features: ['c2'], count: '8', spacing: '360', dir: [0, 0, 1], skip: '3, 5' }])) === 6, 'circular pattern of 8, skipping 3 and 5 → 6');
const path = sk('pth', [P('a', 0, 0), P('b', 40, 0), P('c', 40, 40), L('l1', 'a', 'b'), L('l2', 'b', 'c')]);
r = await load([...plate, path, { id: 'pa', type: 'pattern', name: 'Curve pattern 1', kind: 'curve', features: ['c1'], count: '5', spacing: '', dir: [1, 0, 0], path: 'pth', align: true }]);
const along = await page.evaluate(() => window.__cad.useCadStore.getState().build.bodies[0].faces.filter((f) => f.type === 'CYLINDRE').map((f) => f.axis.point.slice(0, 2).map((v) => Math.round(v * 10) / 10)));
ok(holes(r) === 5 && along.some(([x, y]) => near(x, 40, 0.05) && near(y, 0, 0.05)) && along.some(([x, y]) => near(x, 40, 0.05) && near(y, 40, 0.05)) && along.some(([x, y]) => near(x, 20, 0.05) && near(y, 0, 0.05)), 'curve-driven pattern: 5 holes spread evenly along an L path (corner and end included)');
// pattern editor shows the new options
await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); window.__cad.useCadStore.setState({ mode: { kind: 'feature', feature: structuredClone(s.doc.features.find((f) => f.type === 'pattern')), isNew: false, pick: 'none' } }); });
await page.selectOption('[data-testid="fe-pattern-kind"]', 'linear');
ok(await page.isVisible('#fe-symmetric') && await page.isVisible('[data-testid="fe-stagger"]') && await page.isVisible('[data-testid="fe-skip"]'), 'pattern editor: symmetric / stagger / skip fields');
await page.selectOption('[data-testid="fe-pattern-kind"]', 'curve');
ok(await page.isVisible('[data-testid="fe-path"]'), 'pattern editor: path picker for curve patterns');
await page.evaluate(() => window.__cad.useCadStore.setState({ mode: { kind: 'none' } }));

// ================= 9. configurations (UI)
await load([box('b1', 'w', '20', '10'), cyl('hole', '6', '10', ['0', '0', '0'], 'cut')], { variables: [{ name: 'w', expr: '20' }] });
await page.click('text=Configurations');
await page.click('[data-testid="cad-config-add"]');
await page.click('[data-testid="cad-config-add"]');
const cfg = () => page.evaluate(() => { const d = window.__cad.useCadStore.getState().doc; return { configs: d.configs, active: d.activeConfig }; });
ok((await cfg()).configs.length === 2, 'two configuration rows added (copying the variable table)');
await page.fill('[data-config="Config 2"] input[data-cfg-var="w"]', '40');
await page.check('[data-config="Config 2"] input[type=radio]');
await settle();
r = await result();
ok((await cfg()).active === 'Config 2' && near(r.vols[0], 8000 - Math.PI * 9 * 10, 1e-3), 'switching to "Config 2" (w = 40) rebuilds the wide part');
ok((await page.textContent('[data-testid="cad-active-config"]')) === 'Config 2', 'active configuration shown in the section header');
await page.click('[data-config="Config 2"] button[aria-label="Suppressed features in Config 2"]');
await page.click('[data-testid="cad-config-suppress"] label:has-text("hole") input');
await settle();
r = await result();
ok(near(r.vols[0], 8000, 1e-3), 'a configuration can suppress features (no hole in Config 2)');
await page.check('[data-config="Config 1"] input[type=radio]');
await settle();
r = await result();
ok(near(r.vols[0], 4000 - Math.PI * 9 * 10, 1e-3), 'Config 1 keeps the table values and the hole');
const [zdl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="cad-config-export"]')]);
const zipBuf = readFileSync(await zdl.path());
const zipText = zipBuf.toString('latin1');
ok(zdl.suggestedFilename().endsWith('-configurations.zip') && zipText.includes('Config 1.step') && zipText.includes('Config 2.step') && zipText.split('.step').length - 1 >= 4, 'export each configuration: a ZIP with one STEP per row');
await page.click('[data-testid="cad-config-default"]');
await settle();
ok((await cfg()).active === undefined && near((await result()).vols[0], 4000 - Math.PI * 9 * 10, 1e-3), '"Use the variable table" switches the configuration off');

// ================= 10. script feature (UI + examples)
await load([]);
await page.click('[data-ribbon="tools"]');
await page.click('[data-testid="cad-script"]');
await page.waitForSelector('[data-testid="fe-script-code"]');
await settle();
r = await result();
ok(Object.keys(r.errors).length === 0 && r.vols.length === 1, 'Script opens with the gear example and builds it live');
const gearVol = r.vols[0];
ok(near(r.bbox[0][1][0], 22, 0.05) && near(r.bbox[0][1][2], 8, 1e-6), 'gear: tip radius m·z/2 + m = 22, 8 thick');
await page.fill('[data-param="teeth"]', '30');
await settle();
r = await result();
ok(near(r.bbox[0][1][0], 32, 0.05) && r.vols[0] > gearVol, 'changing the "teeth" input rebuilds a 30-tooth gear (tip radius 32)');
await page.click('[data-testid="feature-ok"]');
await settle();
await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); const f = s.doc.features[0]; s.setDoc('t', { ...s.doc, variables: [{ name: 'z', expr: '12' }], features: [{ ...f, params: f.params.map((p) => (p.name === 'teeth' ? { ...p, expr: 'z' } : p)) }] }); });
await settle();
ok(near((await result()).bbox[0][1][0], 14, 0.05), 'script inputs can use variables (teeth = z = 12 → tip radius 14)');
for (const id of ['honeycomb', 'gridfinity']) {
  await page.click(`[data-testid="cad-script"] ~ button[title*="${id === 'honeycomb' ? 'honeycomb' : 'gridfinity'}"]`);
  await page.waitForSelector('[data-testid="fe-script-code"]');
  await page.click('[data-testid="feature-ok"]');
  await settle();
}
r = await result();
const sc = await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.map((f) => f.name));
ok(Object.keys(r.errors).length === 0 && r.vols.length === 3 && sc.includes('Honeycomb panel') && sc.includes('Gridfinity bin'), 'honeycomb panel and gridfinity bin examples build as new parts');
const hc = r.vols.find((v, i) => near(r.bbox[i][1][0] - r.bbox[i][0][0], 80, 1e-3));
ok(hc !== undefined && hc < 80 * 50 * 3 - 1000, 'honeycomb: 80 × 50 plate with hexagonal cells cut out');
ok(r.bbox.some((b) => near(b[1][0] - b[0][0], 83.5, 0.05) && near(b[1][1] - b[0][1], 41.5, 0.05) && near(b[1][2], 25.4, 0.05)), 'gridfinity bin 2 × 1: 83.5 × 41.5, 3 units + lip = 25.4 tall');
// a broken script shows its error (with the line) in the tree
await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); s.setDoc('t', { ...s.doc, features: [...s.doc.features, { id: 'bad', type: 'script', name: 'Broken', code: 'const a = 1;\nreturn a.b.c;', params: [], mode: 'new' }] }); });
await settle();
r = await result();
ok(/line 2/.test(r.errors.bad ?? '') && (await page.$('[data-feature="bad"] [data-ico="warning"]')) !== null, `script errors are reported in the tree with the line ("${r.errors.bad}")`);
await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); s.setDoc('t', { ...s.doc, features: [...s.doc.features.filter((f) => f.id !== 'bad'), { id: 'bad2', type: 'script', name: 'Sneaky', code: 'return fetch("https://example.com");', params: [], mode: 'new' }] }); });
await settle();
ok(/fetch is not a function/.test((await result()).errors.bad2 ?? ''), 'scripts cannot reach the network (fetch is shadowed)');
await shot(page, 'p55-scripts');

// ================= 11. keep children frozen + repair references
const chain = [B,
  sk('s1', [P('c', 0, 0), { id: 'ci', t: 'circle', c: 'c', r: 4 }], { kind: 'face', face: { point: [0, 0, 10], normal: [0, 0, 1] } }),
  { id: 'e1', type: 'extrude', name: 'Boss', sketch: 's1', distance: '5', extent: 'one', mode: 'add' },
  sk('s2', [P('c', 0, 0), { id: 'ci', t: 'circle', c: 'c', r: 2 }], { kind: 'face', face: { point: [0, 0, 15], normal: [0, 0, 1] } }),
  { id: 'e2', type: 'extrude', name: 'Pin', sketch: 's2', distance: '5', extent: 'one', mode: 'add' }];
r = await load(chain);
const sum = (v) => v.reduce((a, b) => a + b, 0);
ok(near(sum(r.vols), 4000 + Math.PI * 16 * 5 + Math.PI * 4 * 5, 1e-3) && r.bbox.some((b) => near(b[1][2], 20, 1e-3)), 'box + boss + pin on the boss');
// suppress the boss, then "keep children frozen" from the tree
await page.hover('[data-feature="e1"]');
await page.click('[data-feature="e1"] button[title="Suppress"]');
await settle();
await page.hover('[data-feature="e1"]');
await page.click('[data-feature="e1"] button[title^="Keep children frozen"]');
await settle();
r = await result();
ok(await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.find((f) => f.id === 'e1').freezeChildren), 'tree: suppressed feature offers "keep children frozen"');
ok(r.info.s2?.frozen && Object.keys(r.errors).length === 0, 'the sketch on the suppressed boss keeps its last plane (frozen, no error)');
ok(near(sum(r.vols), 4000 + Math.PI * 4 * 5, 1e-3) && r.vols.some((v) => near(v, Math.PI * 4 * 5, 1e-3)) && r.bbox.some((b) => near(b[0][2], 15, 1e-3)), 'the pin is still built at z = 15 from its frozen references (boss gone)');
ok((await page.$('[data-feature="s2"] [data-testid="frozen-badge"]')) !== null, 'frozen children are marked in the tree');
await page.hover('[data-feature="e1"]');
await page.click('[data-feature="e1"] button[title="Unsuppress"]');
await settle();
r = await result();
ok(near(sum(r.vols), 4000 + Math.PI * 16 * 5 + Math.PI * 4 * 5, 1e-3) && !r.info.s2?.frozen, 'unsuppressing the parent rebuilds the children normally');
// repair: an edge reference left behind by a variable change
r = await load([box('b1', '20', 'd', '10'), { id: 'fi', type: 'fillet', name: 'Fillet 1', edges: [{ point: [0, 10, 10], dir: [1, 0, 0] }], radius: '2' }], { variables: [{ name: 'd', expr: '20' }] });
ok(Object.keys(r.errors).length === 0, 'fillet on the back top edge (d = 20)');
await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); s.setDoc('t', { ...s.doc, variables: [{ name: 'd', expr: '30' }] }); });
await settle();
r = await result();
ok(!!r.errors.fi, 'deepening the box (d = 30) moves the edge and breaks the fillet reference');
ok(await page.isVisible('[data-testid="cad-repair-hint"]'), '"Repair references" is offered with the build warning');
await page.click('[data-testid="cad-repair-hint"]');
await settle();
r = await result();
const fe = await page.evaluate(() => window.__cad.useCadStore.getState().doc.features[1].edges[0].point);
ok(Object.keys(r.errors).length === 0 && near(fe[0], 0, 1e-6) && near(fe[1], 15, 1e-6) && near(fe[2], 10, 1e-6), 'repair re-attaches the fillet to the nearest matching edge (now at y = 15) and it builds');
ok(/Re-attached 1 reference/.test((await page.textContent('[data-testid="cad-repair-note"]')) ?? ''), 'repair reports how many references it re-attached');
ok(near(r.vols[0], 6000 - (4 - Math.PI) * 20, 1e-3), 'repaired fillet removes (4 − π)·20 mm³');
await page.evaluate(() => window.__cad.useCadStore.getState().undo());
await settle();
ok(!!(await result()).errors.fi, 'repair is one undo step');

await finish(browser, problems);
