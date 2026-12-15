// Phase 41: Studio workspace (Blender-style) — polygon modelling in Edit mode (extrude, inset, bevel,
// loop cut, fill, merge, delete, dissolve, normals, selection tools), Object mode transforms with
// keyboard (G/R/S + axis + typed values), modifiers (sync and async), sculpt brushes and masks,
// materials, the Model-tab bridge and scene / OBJ files.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);
const active = () => S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active); return o ? { faces: st.poly.nFaces(o.mesh), verts: st.poly.nVerts(o.mesh), vol: st.poly.volume(o.mesh), closed: st.poly.isClosed(o.mesh), pos: o.position, rot: o.rotation, scale: o.scale } : null; });
const near = (a, b, eps = 0.5) => Math.abs(a - b) <= eps;

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(600);
const vb = await page.locator('[data-testid=studio-viewport]').boundingBox();
const screen = (p) => S((st, p) => st.toScreen(p), p).then((s) => ({ x: vb.x + s.x, y: vb.y + s.y }));

// ---- start clean with one cube
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null, past: [] }); st.addPrimitive('cube'); });
let a = await active();
ok(a && a.faces === 6 && near(a.vol, 8000) && a.closed, `cube added: ${a?.faces} faces, ${a?.vol.toFixed(0)} mm³`);
ok(near(a.pos[2], 10), 'new primitive rests on the 3D cursor');

// ---- object mode: G Z 15 Enter
let c = await screen([0, 0, 10]);
await page.mouse.move(c.x, c.y);
await page.keyboard.press('g');
await page.keyboard.press('z');
await page.keyboard.type('15');
await page.keyboard.press('Enter');
a = await active();
ok(near(a.pos[2], 25, 0.01), `G Z 15 moves up exactly 15 mm (z = ${a.pos[2]})`);
await page.keyboard.press('r');
await page.keyboard.press('x');
await page.keyboard.type('90');
await page.keyboard.press('Enter');
a = await active();
ok(near(Math.abs(a.rot[0]), Math.PI / 2, 0.01), `R X 90 rotates 90° (${(a.rot[0] * 180 / Math.PI).toFixed(1)}°)`);
await page.keyboard.press('s');
await page.keyboard.type('2');
await page.keyboard.press('Enter');
a = await active();
ok(near(a.scale[0], 2, 0.001) && near(a.scale[2], 2, 0.001), 'S 2 doubles the scale');
await page.keyboard.press('Control+a');
a = await active();
ok(near(a.vol, 64000, 1) && a.scale[0] === 1 && a.rot[0] === 0, `Ctrl+A applies rotation and scale into the mesh (${a.vol.toFixed(0)} mm³)`);
await page.keyboard.press('Control+z');
a = await active();
ok(near(a.scale[0], 2, 0.001), 'undo restores the transform');
await page.keyboard.press('Control+Shift+z');
// cancel with right click / Esc keeps the original
await page.keyboard.press('g');
await page.mouse.move(c.x + 120, c.y + 40, { steps: 4 });
await page.keyboard.press('Escape');
const b = await active();
ok(near(b.pos[0], a.pos[0], 1e-6) && near(b.pos[1], a.pos[1], 1e-6), 'Esc cancels a move');

// ---- edit mode on a fresh cube
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null }); st.addPrimitive('cube'); });
await page.keyboard.press('Tab');
ok(await S((st) => st.useStudio.getState().mode) === 'edit', 'Tab enters Edit mode');
await page.keyboard.press('3');
c = await screen([0, 0, 20]);
await page.mouse.click(c.x, c.y);
let sel = await S((st) => [...st.useStudio.getState().sel.f]);
ok(sel.length === 1, `clicking the top face selects it (${sel})`);
await page.mouse.move(c.x, c.y);
await page.keyboard.press('e');
await page.keyboard.type('10');
await page.keyboard.press('Enter');
a = await active();
ok(a.faces === 10 && near(a.vol, 12000, 0.5) && a.closed, `E 10 extrudes the face 10 mm (${a.faces} faces, ${a.vol.toFixed(0)} mm³)`);
// inset with the mouse, then exact value in the adjust panel
await page.mouse.move(c.x, c.y - 100);
await page.keyboard.press('i');
await page.mouse.move(c.x + 30, c.y - 100, { steps: 3 });
await page.mouse.click(c.x + 30, c.y - 100);
a = await active();
ok(a.faces === 14 && a.closed, `I insets the top face (${a.faces} faces)`);
await page.waitForSelector('[data-testid=adjust-panel]');
const thick = page.locator('[data-testid=adjust-panel] input').first();
await thick.fill('3');
await thick.press('Enter');
await page.waitForTimeout(150);
const insetSize = await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects[0]; const f = [...s.sel.f][0]; const fv = [...st.poly.faceOf(o.mesh, f)]; const xs = fv.map((v) => o.mesh.v[v * 3]); return Math.max(...xs) - Math.min(...xs); });
ok(near(insetSize, 14, 0.01), `Adjust panel sets the inset thickness exactly (inner face ${insetSize.toFixed(2)} mm wide)`);
// bevel all edges of a cube via ctrl+B
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null, mode: 'object' }); st.addPrimitive('cube'); st.setMode('edit'); st.setSelectMode('edge'); });
await page.keyboard.press('a');
await page.mouse.move(c.x + 60, c.y);
await page.keyboard.press('Control+b');
await page.mouse.move(c.x + 80, c.y, { steps: 3 });
await page.mouse.wheel(0, -100);
await page.mouse.wheel(0, -100);
await page.mouse.click(c.x + 80, c.y);
a = await active();
ok(a.faces > 26 && a.closed && a.vol < 8000, `Ctrl+B bevels every edge with 3 segments (${a.faces} faces, closed)`);
const segInput = page.locator('[data-testid=adjust-panel] input').nth(1);
await segInput.fill('1');
await segInput.press('Enter');
await page.waitForTimeout(100);
a = await active();
ok(a.faces === 26 && a.closed, `segments → 1 in the adjust panel gives a chamfered cube (26 faces)`);

// loop cut on a fresh cube
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null, mode: 'object' }); st.addPrimitive('cube'); st.setMode('edit'); });
await page.keyboard.press('Control+r');
const e0 = await screen([10, -10, 10]);
await page.mouse.move(e0.x, e0.y + 3, { steps: 3 });
await page.mouse.wheel(0, -100);
await page.mouse.click(e0.x, e0.y + 3);
a = await active();
ok(a.faces === 14 && a.closed && near(a.vol, 8000), `Ctrl+R loop cut with 2 cuts (${a.faces} faces)`);

// API-level operators
const r = await S((st) => {
  const P = st.primitive('cube');
  const all = new Set([0, 1, 2, 3, 4, 5]);
  const out = {};
  const info = (m) => [st.poly.nFaces(m), Math.round(st.poly.volume(m)), st.poly.isClosed(m)];
  out.subdivide = info(st.ops.subdivide(P, all).mesh);
  out.poke = info(st.ops.pokeFaces(P, new Set([1])).mesh);
  out.dissolve = info(st.ops.dissolveFaces(st.ops.subdivide(P, new Set([1])).mesh, new Set([1, 6, 7, 8])).mesh);
  out.merge = info(st.ops.mergeVerts(P, [4, 5, 6, 7], 'center').mesh);
  const open = st.ops.deleteGeom(P, { v: new Set(), e: new Set(), f: new Set([1]) }, 'faces').mesh;
  out.fill = info(st.ops.fill(open, new Set([0, 1, 2, 3, 4, 5, 6, 7])).mesh);
  out.recalc = info(st.ops.recalcNormals(st.ops.flipFaces(P, new Set([0, 3])).mesh, all).mesh);
  out.tris = info(st.ops.trisToQuads(st.ops.triangulateFaces(P, all).mesh, new Set(Array.from({ length: 12 }, (_, i) => i))).mesh);
  out.spin = info(st.ops.spin(st.poly.makePoly([5, 0, 0, 8, 0, 0, 8, 0, 5, 5, 0, 5], [[0, 1, 2, 3]]), new Set([0, 1, 2, 3]), 360, 16, [0, 0, 0], [0, 0, 1]).mesh);
  const torus = st.primitive('torus');
  out.loop = st.sel.edgeLoop(torus, st.poly.ek(0, 1)).length;
  out.ring = st.sel.edgeRing(st.primitive('cylinder'), st.poly.ek(0, 32)).faces.length;
  return out;
});
ok(r.subdivide[0] === 24 && r.subdivide[2], `subdivide: ${r.subdivide}`);
ok(r.poke[0] === 9 && r.poke[2], `poke: ${r.poke}`);
ok(r.dissolve[0] === 6 && r.dissolve[1] === 8000 && r.dissolve[2], `dissolve faces back to one: ${r.dissolve}`);
ok(r.merge[0] === 5 && r.merge[2], `merge at centre makes a pyramid: ${r.merge}`);
ok(r.fill[0] === 6 && r.fill[1] === 8000 && r.fill[2], `fill closes the hole: ${r.fill}`);
ok(r.recalc[1] === 8000, `recalculate normals fixes flipped faces: ${r.recalc}`);
ok(r.tris[0] === 6, `triangles back to quads: ${r.tris}`);
ok(r.spin[2] && near(r.spin[1], 597, 2), `spin a profile into a ring: ${r.spin}`);
ok(r.loop === 12 && r.ring === 32, `edge loop on a torus (${r.loop}) and edge ring on a cylinder (${r.ring})`);

// box select (edit mode, vertex)
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null, mode: 'object' }); st.addPrimitive('cube'); st.setMode('edit'); st.setSelectMode('vert'); });
await page.keyboard.press('Alt+z'); // x-ray to reach the back vertices too
const t1 = await screen([-12, -12, 22]);
const t2 = await screen([12, 12, 18]);
await page.mouse.move(Math.min(t1.x, t2.x) - 40, Math.min(t1.y, t2.y) - 40);
await page.mouse.down();
await page.mouse.move(Math.max(t1.x, t2.x) + 40, (Math.max(t1.y, t2.y) + Math.min(t1.y, t2.y)) / 2 + 6, { steps: 4 });
await page.mouse.up();
sel = await S((st) => [...st.useStudio.getState().sel.v]);
ok(sel.length >= 2, `box select picks vertices (${sel.length})`);
await page.keyboard.press('Alt+z');
await page.keyboard.press('a');
ok((await S((st) => st.useStudio.getState().sel.v.size)) === 8, 'A selects all 8 vertices');
await page.keyboard.press('Alt+a');
ok((await S((st) => st.useStudio.getState().sel.v.size)) === 0, 'Alt+A deselects');
await page.keyboard.press('Tab');

// ---- modifiers
const mods = await S(async (st) => {
  const out = {};
  const base = st.primitive('cube');
  const run = async (type, params = {}, mesh = base) => {
    const m = st.mods.newModifier(type, 'x');
    Object.assign(m.params, params);
    const r = await st.mods.evaluate(mesh, [m], { kernel: st.kernel });
    return [st.poly.nFaces(r), Math.round(st.poly.volume(r)), st.poly.isClosed(r)];
  };
  out.subsurf = await run('subsurf', { levels: 2 });
  out.solidify = await run('solidify', { thickness: 1 }, st.primitive('plane'));
  out.bevel = await run('bevel', { width: 1, segments: 2 });
  out.array = await run('array', { count: 4 });
  out.mirror = await run('mirror', { x: true, bisect: true }, st.primitive('uvsphere'));
  out.twist = await run('deform', { mode: 'twist', angle: 90 }, st.ops.loopCut(base, st.poly.ek(0, 4), 8).mesh);
  out.wire = await run('wireframe', { thickness: 0.5 });
  out.screw = await run('screw', { angle: 360, steps: 24 }, st.poly.makePoly([5, 0, 0, 8, 0, 0, 8, 0, 5], [[0, 1, 2]]));
  out.displace = await run('displace', { strength: 1 }, st.primitive('icosphere', { subdivisions: 3 }));
  return out;
});
ok(mods.subsurf[0] === 96 && mods.subsurf[2] && mods.subsurf[1] < 8000, `Subdivision Surface level 2: ${mods.subsurf}`);
ok(mods.solidify[0] === 6 && mods.solidify[2] && near(mods.solidify[1], 400, 1), `Solidify a plane into a 1 mm plate: ${mods.solidify}`);
ok(mods.bevel[2] && mods.bevel[1] < 8000, `Bevel modifier: ${mods.bevel}`);
ok(mods.array[0] === 24 && mods.array[1] === 32000, `Array ×4: ${mods.array}`);
ok(mods.mirror[2] && near(mods.mirror[1], 4122, 5), `Mirror with bisect stays closed: ${mods.mirror}`);
ok(mods.twist[2] && mods.twist[0] > 6, `Simple deform twist: ${mods.twist}`);
ok(mods.wire[2] && mods.wire[0] > 12, `Wireframe: ${mods.wire}`);
ok(mods.screw[2] && near(mods.screw[1], 326, 3), `Screw: ${mods.screw}`);
ok(mods.displace[2], `Displace (noise): ${mods.displace}`);

// async modifiers through the geometry worker (UI path)
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null, mode: 'object' }); st.addPrimitive('cube'); st.addPrimitive('cylinder', { radius: 5, depth: 40 }); });
await S((st) => { const s = st.useStudio.getState(); const [cube, cyl] = s.doc.objects; st.useStudio.setState({ active: cube.id, selected: [cube.id, cyl.id] }); st.addModifier('boolean'); });
const boolInfo = await S(async (st) => {
  const s = st.useStudio.getState();
  const cube = s.doc.objects[0];
  const m = await st.evaluatedMesh(s.doc.objects.find((o) => o.id === cube.id), s.doc);
  return [Math.round(st.poly.volume(m)), st.poly.isClosed(m), s.doc.objects[1].display];
});
ok(near(boolInfo[0], 8000 - Math.PI * 25 * 20, 60) && boolInfo[1], `Boolean modifier cuts the hole (${boolInfo[0]} mm³)`);
ok(boolInfo[2] === 'wire', 'the cutter is shown as wire');
await page.click('[data-testid=ptab-modifiers]');
await page.waitForSelector('[data-testid=modifier-boolean]');
const dec = await S(async (st) => {
  const m = st.mods.newModifier('decimate', 'd');
  m.params.ratio = 0.25;
  const s = st.useStudio.getState();
  const sphere = st.primitive('uvsphere');
  const obj = { ...s.doc.objects[0], mesh: sphere, modifiers: [m] };
  const r = await st.evaluatedMesh(obj, s.doc);
  const rm = st.mods.newModifier('remesh', 'r');
  rm.params.voxel = 1.5;
  const r2 = await st.evaluatedMesh({ ...obj, modifiers: [rm] }, s.doc);
  return [st.poly.nFaces(sphere), st.poly.nFaces(r), st.poly.isClosed(r2), Math.round(st.poly.volume(r2))];
});
ok(dec[1] < dec[0] / 2, `Decimate 25 %: ${dec[0]} → ${dec[1]} faces`);
ok(dec[2] && near(dec[3], 4122, 300), `Voxel remesh stays closed (${dec[3]} mm³)`);
await shot(page, 'p41-modifiers');

// ---- sculpt
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null, mode: 'object' }); st.addPrimitive('quadsphere', { radius: 20, subdivisions: 12 }); st.setMode('sculpt'); });
await page.waitForTimeout(500);
const center = await S((st) => { const o = st.useStudio.getState().doc.objects[0]; return o.position; });
const sc = await screen(center);
const vol0 = (await active()).vol;
const stroke = async (dx0, dy0, mods = []) => {
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(sc.x + dx0, sc.y + dy0);
  await page.mouse.down();
  for (let i = 0; i <= 10; i++) await page.mouse.move(sc.x + dx0 + i * 8, sc.y + dy0 + Math.sin(i) * 4);
  await page.mouse.up();
  for (const m of mods) await page.keyboard.up(m);
  await page.waitForTimeout(100);
};
await stroke(-40, -10);
const vol1 = (await active()).vol;
ok(vol1 > vol0 + 20, `Draw brush adds volume (${vol0.toFixed(0)} → ${vol1.toFixed(0)})`);
await stroke(-40, -10, ['Control']);
const vol2 = (await active()).vol;
ok(vol2 < vol1, `Ctrl subtracts (${vol2.toFixed(0)})`);
await page.keyboard.press('Control+z');
ok(near((await active()).vol, vol1, 0.5), 'undo restores the stroke');
// mask: paint mask everywhere under the stroke then draw → no change there
await page.keyboard.press('m');
await stroke(-40, -10);
await page.keyboard.press('x');
const vm = (await active()).vol;
await page.evaluate(() => {}); // noop
await stroke(-40, -10);
const vm2 = (await active()).vol;
ok(Math.abs(vm2 - vm) < Math.abs(vol1 - vol0) * 0.6, `masked area resists the Draw brush (${(vm2 - vm).toFixed(1)} vs ${(vol1 - vol0).toFixed(1)})`);
await page.keyboard.press('Alt+m');
// brushes via API (clay, inflate, smooth, flatten, pinch, crease, layer, blob, grab)
const br = await S((st) => {
  const ses = st.sculptRef.session;
  const s = st.useStudio.getState();
  const out = {};
  const pos0 = ses.pos.slice();
  for (const type of ['clay', 'inflate', 'smooth', 'flatten', 'fill', 'scrape', 'pinch', 'crease', 'layer', 'blob']) {
    ses.pos.set(pos0);
    st.beginStroke(ses);
    st.dab(ses, { ...s.brush, type, strength: 0.8, symmetry: { x: false, y: false, z: false } }, [0, 0, 20], [0, 0, 1], 8, { invert: false, smooth: false });
    let moved = 0;
    for (let i = 0; i < pos0.length; i++) moved += Math.abs(ses.pos[i] - pos0[i]);
    st.endStroke(ses);
    out[type] = +moved.toFixed(2);
  }
  ses.pos.set(pos0);
  st.beginStroke(ses);
  st.grabStart(ses, s.brush, [0, 0, 20], 8);
  st.grabTo(ses, s.brush, [0, 0, 26]);
  let top = -Infinity;
  for (let i = 2; i < ses.pos.length; i += 3) top = Math.max(top, ses.pos[i]);
  out.grabTop = +top.toFixed(2);
  st.endStroke(ses);
  ses.pos.set(pos0);
  return out;
});
ok(Object.entries(br).filter(([k]) => k !== 'grabTop').every(([, v]) => v > 0), `every brush moves vertices: ${JSON.stringify(br)}`);
ok(br.grabTop > 23, `Grab pulls the top up (${br.grabTop})`);
await shot(page, 'p41-sculpt');
await page.selectOption('[data-testid=studio-mode]', 'object');

// ---- materials: two slots on a cube, assign the top face
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null, mode: 'object' }); st.addPrimitive('cube'); });
await S((st) => {
  const s = st.useStudio.getState();
  const o = s.doc.objects[0];
  const red = { ...s.doc.materials[0], id: 'mat-red', name: 'Red', color: '#e03030' };
  st.useStudio.setState({ doc: { ...s.doc, materials: [...s.doc.materials, red], objects: [{ ...o, materials: [o.materials[0], 'mat-red'] }] } });
  st.setMode('edit');
  st.setSelectMode('face');
  st.useStudio.setState({ sel: { v: new Set(), e: new Set(), f: new Set([1]) } });
});
await page.click('[data-testid=ptab-material]');
await page.click('[data-testid=slot-1]');
await page.click('text=Assign to selected faces');
const fm = await S((st) => Array.from(st.useStudio.getState().doc.objects[0].mesh.fm ?? []));
ok(fm[1] === 1 && fm.filter((x) => x === 1).length === 1, `top face uses material slot 2 (${fm})`);
await page.keyboard.press('Tab');

// ---- Model tab bridge
const sent = await S(async (st) => { await st.sendToModel('model'); return 1; });
void sent;
let model = await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); return s.objects.map((o) => ({ tris: o.faceColors.length, colors: new Set(o.faceColors).size, z: window.__meshStudio.geo.worldBox(o).min.z })); });
ok(model.length >= 1 && model.at(-1).tris === 12 && model.at(-1).colors === 2, `sent to the Model tab with both colours (${JSON.stringify(model.at(-1))})`);
ok(await page.evaluate(() => window.__meshStudio.app.getState().workspace) === 'model', 'switches to the Model tab');
await page.click('[data-workspace=studio]');
const imported = await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null, mode: 'object' }); return st.importFromModel(); });
a = await active();
ok(imported >= 1 && a.faces === 6, `import from the Model tab rebuilds quads (${a.faces} faces)`);

// ---- files
const files = await S((st) => {
  const doc = st.useStudio.getState().doc;
  const text = st.serializeDoc(doc);
  const back = st.parseDoc(text);
  const objText = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1\nf 1 4 3 2\nf 5 6 7 8\nf 1 2 6 5\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\n';
  const parts = st.parseObjPolys(objText);
  return { same: back.objects.length === doc.objects.length && back.objects[0].mesh.v.length === doc.objects[0].mesh.v.length, quads: st.poly.nFaces(parts[0].mesh), vol: st.poly.volume(parts[0].mesh) };
});
ok(files.same, 'scene file round-trips');
ok(files.quads === 6 && near(files.vol, 1, 1e-6), 'OBJ import keeps quads');
const [dl] = await Promise.all([page.waitForEvent('download'), S((st) => st.exportObj())]);
ok(dl.suggestedFilename().endsWith('.obj'), 'OBJ export downloads');
const [dl2] = await Promise.all([page.waitForEvent('download', { predicate: (d) => d.suggestedFilename().endsWith('.glb') }), S((st) => st.exportGlb())]);
ok(dl2.suggestedFilename().endsWith('.glb'), 'GLB export downloads');

// ---- F3 search runs a command
await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2);
await page.keyboard.press('F3');
await page.waitForSelector('[data-testid=command-palette]');
await page.keyboard.type('UV Sphere');
await page.keyboard.press('Enter');
await page.waitForTimeout(200);
ok((await S((st) => st.useStudio.getState().doc.objects.at(-1).name)).startsWith('UV Sphere'), 'F3 search adds a UV sphere');
await page.keyboard.press('Shift+a');
await page.waitForSelector('[data-testid=popup-menu]');
ok(await page.isVisible('[data-testid=popup-menu] >> text=Torus'), 'Shift+A opens the Add menu');
await page.keyboard.press('Escape');
await shot(page, 'p41-studio');

await finish(browser, problems);
