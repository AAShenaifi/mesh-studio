// Phase 54: CAD advanced features I — sheet metal (base flange, open-sketch sheet, edge flange positions,
// bend / corner relief, hem, jog, flat pattern + DXF with bend lines), louver, rib, split, boolean, helix / coil.
import { readFileSync } from 'node:fs';
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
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
  return {
    errors: Object.fromEntries(Object.entries(b.errors).filter(([k]) => k !== '_mesh')),
    vols: b.bodies.map((x) => x.volume),
    bbox: b.bodies.map((x) => x.bbox),
    surfs: (b.surfaces || []).map((x) => x.area),
    info: b.info || {},
    curves: Object.fromEntries(Object.entries(b.curves || {}).map(([k, v]) => [k, v.length / 3])),
    flats: Object.fromEntries(Object.entries(b.flats || {}).map(([k, f]) => [k, { w: f.max[0] - f.min[0], h: f.max[1] - f.min[1], area: f.area, bends: f.bends, outline: f.outline.length, marks: f.marks.length }])),
  };
});
const load = async (features, extra = {}) => {
  await page.evaluate(({ features, extra }) => {
    const s = window.__cad.useCadStore.getState();
    s.setDoc('t', { ...s.doc, variables: [], configs: undefined, activeConfig: undefined, ...extra, features });
    window.__cad.useCadStore.setState({ mode: { kind: 'none' }, flatView: false });
  }, { features, extra });
  await settle();
  return result();
};

// ---- sketch helpers
const P = (id, x, y) => ({ id, t: 'point', x, y });
const L = (id, a, b) => ({ id, t: 'line', a, b });
const sk = (id, entities, plane = { kind: 'std', name: 'XY' }) => ({ id, type: 'sketch', name: id, plane, entities, constraints: [] });
const rect = (x0, y0, x1, y1) => [P('a', x0, y0), P('b', x1, y0), P('c', x1, y1), P('d', x0, y1), L('l1', 'a', 'b'), L('l2', 'b', 'c'), L('l3', 'c', 'd'), L('l4', 'd', 'a')];
const sheet = (x = {}) => ({ id: 'sm', type: 'sheetmetal', name: 'Sheet metal 1', sketch: 's1', thickness: 't', radius: 'R', kFactor: 'K', depth: '20', ...x });
const flange = (id, point, dir, x = {}) => ({ id, type: 'flange', name: id, edges: [{ point, dir }], length: '15', angle: '90', radius: '', position: 'bendOutside', inset0: '0', inset1: '0', relief: 'none', reliefWidth: '', reliefDepth: '', corner: 'none', cornerSize: '', ...x });
const SMV = [{ name: 't', expr: '1' }, { name: 'R', expr: '2' }, { name: 'K', expr: '0.44' }];
const BA90 = (Math.PI / 2) * (2 + 0.44 * 1); // θ (R + K t)

// ================= 1. sheet metal
// --- base flange through the UI: ribbon → Sheet metal → editor → OK
await load([sk('s1', rect(0, 0, 40, 30))], { variables: SMV });
await page.click('[data-ribbon="sheet"]');
ok(await page.isVisible('[data-testid="cad-sheetmetal"]') && await page.isVisible('[data-testid="cad-flange"]') && await page.isVisible('[data-testid="cad-flat"]'), 'Sheet metal ribbon shows Sheet metal / Flange / Flat');
await page.click('[data-testid="cad-sheetmetal"]');
await page.waitForSelector('[data-testid="feature-editor"]');
await page.fill('[data-testid="fe-thickness"]', 't');
await page.fill('[data-testid="fe-radius"]', 'R');
await page.fill('[data-testid="fe-kFactor"]', 'K');
await page.click('[data-testid="feature-ok"]');
await settle();
let r = await result();
const smId = await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.find((f) => f.type === 'sheetmetal').id);
ok(Object.keys(r.errors).length === 0 && near(r.vols[0], 40 * 30 * 1, 1e-6), `base flange from a closed sketch: 40×30×1 plate (${r.vols[0]?.toFixed(3)})`);
ok(r.flats[smId] && near(r.flats[smId].w, 40) && near(r.flats[smId].h, 30) && r.flats[smId].bends.length === 0, 'flat pattern of the plain plate is the plate');

// --- edge flange through the UI (edges set as the view's pick would)
await page.click('[data-testid="cad-flange"]');
await page.waitForSelector('[data-testid="feature-editor"]');
ok(await page.isVisible('[data-testid="pick-edges"]'), 'flange editor asks for edges');
await page.evaluate(() => {
  const s = window.__cad.useCadStore.getState();
  window.__cad.useCadStore.setState({ mode: { ...s.mode, feature: { ...s.mode.feature, edges: [{ point: [0, 15, 1], dir: [0, 1, 0] }, { point: [40, 15, 1], dir: [0, 1, 0] }] } } });
});
await page.fill('[data-testid="fe-length"]', '15');
await page.click('[data-testid="feature-ok"]');
await settle();
r = await result();
let fl = r.flats[smId];
const expectW = 15 + BA90 + 40 + BA90 + 15;
ok(Object.keys(r.errors).length === 0 && fl.bends.length === 2, 'two 90° edge flanges built (one feature, two edges)');
ok(near(fl.w, expectW, 1e-3), `flat length = 15 + BA + 40 + BA + 15 = ${expectW.toFixed(4)} (got ${fl.w.toFixed(4)})`);
ok(fl.bends.every((b) => near(b.ba, BA90, 1e-9) && near(b.angle, 90) && near(b.radius, 2) && b.up), 'each bend: BA = π/2·(R + K·t), 90°, R2, bends up');
const bendVol = (Math.PI / 4) * ((2 + 1) ** 2 - 2 ** 2) * 30;
ok(near(r.vols[0], 1200 + 2 * 450 + 2 * bendVol, 1e-3), `folded volume = plate + flanges + exact bend sectors (${r.vols[0].toFixed(3)})`);
ok(near(fl.area * 1, 1200 + 2 * 450 + 2 * BA90 * 30, 1e-3), 'flat area = flats + bend-allowance strips');
ok(r.bbox[0][1][2] > 17.9 && r.bbox[0][1][2] < 18.2, 'flanges stand up 15 + R + t above the plate');

// --- flat view + DXF export through the toolbar
await page.click('[data-testid="cad-flat"]');
ok(await page.evaluate(() => window.__cad.useCadStore.getState().flatView), 'Flat button switches the view to the flat pattern');
await shot(page, 'p54-flat');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="cad-flat-dxf"]')]);
const dxf = readFileSync(await dl.path(), 'latin1');
const ents = dxf.split('\n').map((x) => x.trim());
const lines = []; for (let i = 0; i < ents.length; i++) if (ents[i] === 'LINE') lines.push({ layer: ents[i + 2], x1: +ents[i + 4], y1: +ents[i + 6], x2: +ents[i + 10], y2: +ents[i + 12] });
const bendLines = lines.filter((l) => l.layer === 'BEND_UP' || l.layer === 'BEND_DOWN');
const outl = lines.filter((l) => l.layer === 'OUTLINE');
const xs = outl.flatMap((l) => [l.x1, l.x2]);
ok(dl.suggestedFilename().endsWith('-flat.dxf') && dxf.includes('AC1009') && dxf.includes('DASHED'), 'DXF file (R12) with a dashed line type');
ok(bendLines.length === 2 && bendLines.every((l) => l.layer === 'BEND_UP' && near(Math.abs(l.y2 - l.y1), 30, 1e-6)), 'DXF has the two bend centre lines (BEND_UP, full 30 mm)');
ok(near(Math.max(...xs) - Math.min(...xs), expectW, 1e-3), 'DXF outline spans the flat length');
ok(/UP 90%%d R2/.test(dxf), 'DXF bend notes: "UP 90° R2"');
ok(near(bendLines[0].x1, Math.min(...xs) + 15 + BA90 / 2, 1e-3) || near(bendLines[1].x1, Math.min(...xs) + 15 + BA90 / 2, 1e-3), 'bend line sits in the middle of its bend zone');
await page.click('[data-testid="cad-flat"]');

// --- parametric: thickness / K-factor from variables
r = await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); s.setDoc('t', { ...s.doc, variables: [{ name: 't', expr: '2' }, { name: 'R', expr: '3' }, { name: 'K', expr: '0.3' }] }); });
await settle();
r = await result();
const BA2 = (Math.PI / 2) * (3 + 0.3 * 2);
ok(near(r.flats[smId].w, 30 + 40 + 2 * BA2, 1e-3), `changing t / R / K variables rebuilds the flat (${r.flats[smId].w.toFixed(4)} = 70 + 2·${BA2.toFixed(4)})`);

// --- flange positions
const base0 = [sk('s1', rect(0, 0, 40, 30)), sheet()];
r = await load([...base0, flange('f1', [0, 15, 1], [0, 1, 0], { position: 'materialInside' }), flange('f2', [40, 15, 1], [0, 1, 0], { position: 'materialInside' })], { variables: SMV });
ok(near(r.flats.sm.w, 40 - 2 * 3 + 2 * (BA90 + 15), 1e-3) && near(r.bbox[0][1][0] - r.bbox[0][0][0], 40, 1e-3), 'material inside: outer faces flush with the original 40 mm edges; flat = 40 − 2(R+t) + 2(BA+15)');
r = await load([...base0, flange('f1', [0, 15, 1], [0, 1, 0], { position: 'materialOutside' })], { variables: SMV });
ok(near(r.flats.sm.w, 40 - 2 + BA90 + 15, 1e-3) && near(r.bbox[0][0][0], -1, 1e-3), 'material outside: inner face flush with the edge (sheet sticks out by t)');
r = await load([...base0, flange('f1', [0, 15, 1], [0, 1, 0], { angle: '45' })], { variables: SMV });
ok(near(r.flats.sm.bends[0].ba, (Math.PI / 4) * 2.44, 1e-9) && near(r.flats.sm.w, 40 + (Math.PI / 4) * 2.44 + 15, 1e-3), '45° flange: BA = π/4·(R + K t)');
r = await load([...base0, flange('f1', [0, 15, 1], [0, 1, 0], { flip: true })], { variables: SMV });
ok(near(r.bbox[0][0][2], -17, 0.05) && !r.flats.sm.bends[0].up, 'flipped flange bends down (DOWN in the flat)');

// --- bend relief (insets) and corner relief
r = await load([...base0, flange('f1', [0, 15, 1], [0, 1, 0], { position: 'materialInside', inset0: '5', inset1: '5', relief: 'rect', reliefWidth: '1', reliefDepth: '' })], { variables: SMV });
const reliefCut = 2 * 1 * (3 + 3) * 1; // two notches w=t, depth = setback + R + t
ok(near(r.flats.sm.area, 40 * 30 - 3 * 20 - reliefCut + 20 * BA90 + 20 * 15, 1e-3), `rectangular bend reliefs cut at both ends of the inset flange (flat area ${r.flats.sm.area.toFixed(3)})`);
ok(r.flats.sm.outline > 8, 'relief notches show in the flat outline');
const r2 = await load([...base0, flange('f1', [0, 15, 1], [0, 1, 0], { position: 'materialInside', inset0: '5', inset1: '5', relief: 'obround', reliefWidth: '1' })], { variables: SMV });
ok(r2.flats.sm.area > r.flats.sm.area && r2.flats.sm.area - r.flats.sm.area < 1, 'obround relief (rounded end) removes slightly less than the rectangle');
r = await load([...base0, flange('f1', [20, 0, 1], [1, 0, 0]), flange('f2', [40, 15, 1], [0, 1, 0], { corner: 'square', cornerSize: '4' })], { variables: SMV });
ok(Object.keys(r.errors).length === 0 && r.flats.sm.bends.length === 2 && near(r.flats.sm.w, 40 + BA90 + 15, 1e-3) && near(r.flats.sm.h, 30 + BA90 + 15, 1e-3), 'flanges on two edges meeting at a corner');
const noCorner = await load([...base0, flange('f1', [20, 0, 1], [1, 0, 0]), flange('f2', [40, 15, 1], [0, 1, 0])], { variables: SMV });
ok(noCorner.flats.sm.area - r.flats.sm.area > 3, `square corner relief removes material at the shared corner (${(noCorner.flats.sm.area - r.flats.sm.area).toFixed(2)} mm²)`);

// --- hem (open, gap 1 → R 0.5) and closed
r = await load([...base0, { ...flange('h1', [0, 15, 1], [0, 1, 0], { position: 'materialInside', length: '8', radius: '1' }), type: 'hem', angle: '180', hemType: 'open' }], { variables: SMV });
const BAh = Math.PI * (0.5 + 0.44);
ok(Object.keys(r.errors).length === 0 && near(r.flats.sm.bends[0].angle, 180) && near(r.flats.sm.w, 40 - 1.5 + BAh + 8, 1e-3), 'open hem: 180° fold, gap 1, flat = 40 − (R+t) + π(R+Kt) + 8');
ok(near(r.bbox[0][1][2] - r.bbox[0][0][2], 3, 1e-3), 'hem lies back over the wall (t + gap + t = 3 mm tall)');
r = await load([...base0, { ...flange('h1', [0, 15, 1], [0, 1, 0], { position: 'materialInside', length: '8' }), type: 'hem', angle: '180', hemType: 'closed' }], { variables: SMV });
ok(Object.keys(r.errors).length === 0 && r.bbox[0][1][2] - r.bbox[0][0][2] < 2.1, 'closed hem is flattened onto the wall');

// --- sheet from an open sketch line: U channel
const ush = [P('a', 0, 0), P('b', 0, 20), P('c', 40, 20), P('d', 40, 0), L('l1', 'a', 'b'), L('l2', 'b', 'c'), L('l3', 'c', 'd')];
r = await load([sk('s1', ush), sheet({ depth: '30' })], { variables: SMV });
ok(Object.keys(r.errors).length === 0 && r.flats.sm.bends.length === 2, 'open sketch line → three walls and two bends');
ok(near(r.flats.sm.h, (20 - 2) + (40 - 4) + (20 - 2) + 2 * BA90, 1e-3) && near(r.flats.sm.w, 30, 1e-6), 'open-sheet flat length = Σ(line − setbacks) + 2·BA');
ok(near(r.bbox[0][1][1] - r.bbox[0][0][1], 21, 1e-3), 'channel height = line height + t');

// --- jog
r = await load([...base0, sk('s2', [P('p', 0, -20), P('q', 0, 20), L('l', 'p', 'q')], { kind: 'face', face: { point: [20, 15, 1], normal: [0, 0, 1] } }), { id: 'jg', type: 'jog', name: 'Jog 1', sketch: 's2', offset: '8', angle: '90' }], { variables: SMV });
ok(Object.keys(r.errors).length === 0 && r.flats.sm.bends.length === 2 && r.flats.sm.bends[0].up !== r.flats.sm.bends[1].up, 'jog: two opposite bends');
ok(near(r.bbox[0][1][2] - r.bbox[0][0][2], 9, 1e-3), 'jogged part is offset by 8 (+ t)');
ok(near(r.flats.sm.w, 40 + 2 * BA90 + 3, 1e-3), 'jog flat = plate + 2·BA + middle wall (8 − R − (R+t) = 3)');

// ================= 2. louver on the sheet
r = await load([sk('s1', rect(0, 0, 60, 40)), sheet(), sk('s2', [P('c1', -10, 0), P('c2', 10, 0)], { kind: 'face', face: { point: [30, 20, 1], normal: [0, 0, 1] } }), { id: 'lv', type: 'louver', name: 'Louver 1', sketch: 's2', length: '14', width: '6', height: '3', thickness: '1' }], { variables: SMV });
ok(Object.keys(r.errors).length === 0 && r.vols.length === 1, 'two louvers formed into the sheet (still one part)');
ok(near(r.bbox[0][1][2], 1 + 3, 0.15), `louver hoods rise 3 mm above the sheet (top ${r.bbox[0][1][2].toFixed(2)})`);
ok(r.flats.sm.marks === 2, 'louver outlines are marked on the flat pattern (FORM layer)');
ok(r.vols[0] < 60 * 40 * 1 + 2 * 14 * 6.5 && r.vols[0] > 60 * 40 - 2 * 14 * 6, 'louver volume is plausible (opening cut, hood added)');

// ================= 3. rib between two walls
const Lb = [{ id: 'b1', type: 'primitive', name: 'Base', shape: 'box', a: '50', b: '20', c: '5', position: ['25', '10', '0'], mode: 'new' }, { id: 'b2', type: 'primitive', name: 'Wall', shape: 'box', a: '5', b: '20', c: '50', position: ['2.5', '10', '0'], mode: 'add' }, { id: 'mp', type: 'plane', name: 'Mid', base: { kind: 'std', name: 'XZ' }, offset: '-10', angle: '0' }];
r = await load([...Lb, sk('rs', [P('a', 5, 30), P('b', 30, 5), L('l', 'a', 'b')], { kind: 'feature', id: 'mp' }), { id: 'rb', type: 'rib', name: 'Rib 1', sketch: 'rs', thickness: '4', direction: 'parallel', symmetric: true }]);
ok(Object.keys(r.errors).length === 0 && near(r.vols[0], 9500 + 0.5 * 25 * 25 * 4, 1e-3), `rib fills the triangle between the walls (+${(r.vols[0] - 9500).toFixed(2)} = ½·25·25·4)`);
const U = [{ id: 'u1', type: 'primitive', name: 'Block', shape: 'box', a: '40', b: '20', c: '20', position: ['0', '0', '0'], mode: 'new' }, { id: 'u2', type: 'primitive', name: 'Pocket', shape: 'box', a: '30', b: '20', c: '15', position: ['0', '0', '5'], mode: 'cut' }, { id: 'tp', type: 'plane', name: 'Top', base: { kind: 'std', name: 'XY' }, offset: '20', angle: '0' }];
r = await load([...U, sk('rs', [P('a', -20, 0), P('b', 20, 0), L('l', 'a', 'b')], { kind: 'feature', id: 'tp' }), { id: 'rb', type: 'rib', name: 'Rib 1', sketch: 'rs', thickness: '2', direction: 'normal', symmetric: true }]);
ok(Object.keys(r.errors).length === 0 && near(r.vols[0], 16000 - 9000 + 30 * 2 * 15, 1e-3), 'rib along the sketch normal grows down to the pocket floor, between the side walls');

// ================= 4. split and boolean
const twoBodies = [{ id: 'b1', type: 'primitive', name: 'Box', shape: 'box', a: '20', b: '20', c: '10', position: ['0', '0', '0'], mode: 'new' }, { id: 'c1', type: 'primitive', name: 'Pin', shape: 'cylinder', a: '10', b: '10', c: '30', position: ['0', '0', '-10'], mode: 'new' }];
r = await load([twoBodies[0], { id: 'sp', type: 'split', name: 'Split 1', by: 'plane', plane: { kind: 'std', name: 'YZ' }, keep: 'both' }]);
ok(r.vols.length === 2 && r.vols.every((v) => near(v, 2000, 1e-6)), 'split by the right plane: two halves of 2000 mm³');
r = await load([twoBodies[0], { id: 'sp', type: 'split', name: 'Split 1', by: 'plane', plane: { kind: 'std', name: 'YZ' }, keep: 'positive' }]);
ok(r.vols.length === 1 && r.bbox[0][0][0] > -1e-6, 'split keeping one side');
r = await load(twoBodies);
const cylFace = await page.evaluate(() => window.__cad.useCadStore.getState().build.bodies[1].faces.find((f) => f.type === 'CYLINDRE'));
r = await load([...twoBodies, { id: 'sp', type: 'split', name: 'Split 2', by: 'face', face: { point: cylFace.center, normal: cylFace.normal }, keep: 'both' }]);
ok(r.vols.length === 3 && r.vols.some((v) => near(v, 4000 - Math.PI * 25 * 10, 1e-3)) && r.vols.some((v) => near(v, Math.PI * 25 * 10, 1e-3)), 'split by a (curved) face of another part');
// boolean via the UI
r = await load(twoBodies);
await page.click('[data-ribbon="tools"]');
await page.click('[data-testid="cad-subtract"]');
await page.waitForSelector('[data-testid="fe-targets"]');
ok(await page.isVisible('[data-testid="fe-tools"]'), 'Subtract opens the boolean editor with target / tool part lists');
await page.click('[data-testid="feature-ok"]');
await settle();
r = await result();
ok(r.vols.length === 1 && near(r.vols[0], 4000 - Math.PI * 25 * 10, 1e-3), 'subtract: box minus pin (pin consumed)');
r = await load([...twoBodies, { id: 'bo', type: 'boolean', name: 'B', op: 'subtract', targets: [0], tools: [1], keepTools: true }]);
ok(r.vols.length === 2 && r.vols.some((v) => near(v, Math.PI * 25 * 30, 1e-3)), 'subtract with "keep tools" leaves the pin');
r = await load([...twoBodies, { id: 'bo', type: 'boolean', name: 'B', op: 'intersect', targets: [0], tools: [1] }]);
ok(r.vols.length === 1 && near(r.vols[0], Math.PI * 25 * 10, 1e-3), 'intersect keeps the common volume');
r = await load([...twoBodies, { id: 'bo', type: 'boolean', name: 'B', op: 'union', targets: [0], tools: [1] }]);
ok(r.vols.length === 1 && near(r.vols[0], 4000 + Math.PI * 25 * 20, 1e-3), 'union merges into one part');
// picking parts in the view while editing shows the parts before the feature
await page.evaluate(() => { const s = window.__cad.useCadStore.getState(); window.__cad.useCadStore.setState({ mode: { kind: 'feature', feature: structuredClone(s.doc.features[2]), isNew: false, pick: 'targets' } }); });
await settle();
ok((await result()).vols.length === 2, 'body pick mode rolls the view back to the parts before the boolean');
await page.evaluate(() => window.__cad.useCadStore.setState({ mode: { kind: 'none' } }));

// ================= 5. helix (as sweep path), coil / spring
const helix = { id: 'hx', type: 'helix', name: 'Helix 1', plane: { kind: 'std', name: 'XY' }, cx: '0', cy: '0', radius: '10', pitch: '5', turns: '4', taper: '0', start: '0' };
const Lh = 4 * Math.hypot(2 * Math.PI * 10, 5);
r = await load([helix]);
ok(near(r.info.hx.length, Lh, 1e-3) && r.curves.hx > 100, `helix path: length 4·√((2π·10)² + 5²) = ${Lh.toFixed(3)} and drawn in the view`);
r = await load([helix, sk('pr', [P('c', 10, 0), { id: 'ci', t: 'circle', c: 'c', r: 1 }], { kind: 'std', name: 'XZ' }), { id: 'sw', type: 'sweep', name: 'Sweep 1', profile: 'pr', path: 'hx', mode: 'new' }]);
ok(Object.keys(r.errors).length === 0 && near(r.vols[0], Math.PI * Lh, 0.05), `sweep along the helix: π·1²·L (${r.vols[0].toFixed(3)})`);
const coil = { ...helix, id: 'co', type: 'coil', name: 'Coil 1', wire: '2', section: 'round', closedTurns: '0', mode: 'new' };
r = await load([coil]);
ok(near(r.vols[0], Math.PI * Lh, 0.05) && near(r.bbox[0][1][2], 21, 0.05), 'coil solid: round wire Ø2 along the helix');
r = await load([{ ...coil, closedTurns: '1' }]);
ok(Object.keys(r.errors).length === 0 && r.bbox[0][1][2] < 18 && r.bbox[0][1][2] > 13, 'spring with closed (dead) end turns is shorter');
r = await load([{ ...coil, ground: true }]);
ok(r.vols[0] < Math.PI * Lh - 5, 'ground ends cut the wire flat at both ends');
r = await load([{ ...coil, taper: '6' }]);
ok(Object.keys(r.errors).length === 0 && r.bbox[0][1][0] > 12, 'tapered (conical) spring widens toward the top');
r = await load([{ ...coil, section: 'square' }]);
ok(near(r.vols[0], 4 * Lh, 0.5), 'square-wire coil: 2×2 section × length');
await shot(page, 'p54-coil');

await finish(browser, problems);
