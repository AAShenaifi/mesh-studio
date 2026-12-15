// Phase 61: multires (levels, sculpting at a level with stored displacements, switching levels,
// apply base), retopology (Shrinkwrap nearest / project, Poly Build on a reference surface, quad
// remesh, planar decimate) and Grease Pencil (draw in the viewport, thickness / colour / fill,
// layers, frames + onion skin, eraser, SVG export, save / load).
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(400);
const vb = await page.locator('[data-testid=studio-viewport]').boundingBox();

// ================= multires
const mr = await S(async (st) => {
  st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [], textures: [] }, selected: [], active: null, past: [] });
  st.addPrimitive('cube', { size: 20 });
  st.addModifier('multires');
  st.multires.multiresSubdivide();
  st.multires.multiresSubdivide();
  const o = st.useStudio.getState().doc.objects[0];
  const m = await st.evaluatedMesh(o);
  return { id: o.id, levels: o.multires.levels, faces: st.poly.nFaces(m), mod: o.modifiers[0].params };
});
ok(mr.levels === 2 && mr.faces === 96 && mr.mod.levels === 2 && mr.mod.sculpt === 2, `Multires: 2 subdivisions → ${mr.faces} faces at level 2`);
// sculpt at level 2: the mesh in Sculpt mode is the level-2 mesh; a stroke is stored as displacement
await S((st) => { st.useStudio.setState({ selected: [st.useStudio.getState().active] }); st.setMode('sculpt'); });
await page.waitForTimeout(300);
const inSculpt = await S((st) => { const o = st.useStudio.getState().doc.objects[0]; return { nv: o.mesh.v.length / 3, sculpting: o.multires.sculpting?.level }; });
ok(inSculpt.nv === 98 && inSculpt.sculpting === 2, `Sculpt mode works on the level-2 mesh (${inSculpt.nv} verts)`);
// a real brush stroke across the top
await S((st) => st.useStudio.setState((s) => ({ brush: { ...s.brush, type: 'draw', radius: 60, strength: 1 } })));
const top = await S((st) => st.toScreen([0, 0, 10]));
const vBefore = await S((st) => Array.from(st.useStudio.getState().doc.objects[0].mesh.v));
await page.mouse.move(vb.x + top.x - 20, vb.y + top.y);
await page.mouse.down();
await page.mouse.move(vb.x + top.x + 20, vb.y + top.y, { steps: 6 });
await page.mouse.up();
const moved = await S((st, before) => { const v = st.useStudio.getState().doc.objects[0].mesh.v; let n = 0; for (let i = 0; i < v.length; i++) if (Math.abs(v[i] - before[i]) > 1e-4) n++; return n; }, vBefore);
ok(moved > 0, `the sculpt stroke moved ${moved} level-2 coordinates`);
// plus an exact bump on one vertex so the numbers are checkable
const bump = await S((st) => {
  const s = st.useStudio.getState(); const o = s.doc.objects[0];
  const v = o.mesh.v.slice();
  let k = 0; for (let i = 0; i < v.length / 3; i++) if (v[i * 3 + 2] > v[k * 3 + 2]) k = i;
  const z0 = v[k * 3 + 2]; v[k * 3 + 2] = z0 + 6;
  s.commit('Bump', { doc: { ...s.doc, objects: [{ ...o, mesh: { ...o.mesh, v } }] } });
  st.setMode('object');
  return { k, z: z0 + 6 };
});
const lv = (L) => S(async (st, L) => { const s = st.useStudio.getState(); const o = s.doc.objects[0]; const mod = o.modifiers[0]; const m = await st.evaluatedMesh({ ...o, modifiers: [{ ...mod, params: { ...mod.params, render: L } }] }); return { faces: st.poly.nFaces(m), v: Array.from(m.v), top: Math.max(...Array.from(m.v).filter((_, i) => i % 3 === 2)) }; }, L);
const after = await S((st) => { const o = st.useStudio.getState().doc.objects[0]; return { nv: o.mesh.v.length / 3, sculpting: !!o.multires.sculpting, disp: Array.from(o.multires.disp[1]).some((x) => Math.abs(x) > 1e-3) }; });
ok(after.nv === 8 && !after.sculpting && after.disp, 'leaving Sculpt mode restores the base cage and stores level-2 displacements');
let L2 = await lv(2);
ok(Math.abs(L2.v[bump.k * 3 + 2] - bump.z) < 1e-3, `level 2 shows the sculpted detail (vertex z ${L2.v[bump.k * 3 + 2].toFixed(2)})`);
const L1 = await lv(1);
ok(L1.faces === 24 && L1.top < bump.z - 3, 'level 1 has no level-2 detail');
L2 = await lv(2);
ok(Math.abs(L2.v[bump.k * 3 + 2] - bump.z) < 1e-3, 'switching back to level 2 keeps the detail');
// edit at level 1: the level-2 detail rides along (propagation)
await S((st) => { const o = st.useStudio.getState().doc.objects[0]; st.useStudio.getState().commit('t', { doc: { ...st.useStudio.getState().doc, objects: [{ ...o, modifiers: o.modifiers.map((m) => ({ ...m, params: { ...m.params, sculpt: 1 } })) }] } }); st.setMode('sculpt'); });
await page.waitForTimeout(200);
await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects[0]; const v = o.mesh.v.slice(); for (let i = 2; i < v.length; i += 3) v[i] += 4; s.commit('Raise', { doc: { ...s.doc, objects: [{ ...o, mesh: { ...o.mesh, v } }] } }); st.setMode('object'); });
L2 = await lv(2);
ok(Math.abs(L2.v[bump.k * 3 + 2] - (bump.z + 4)) < 0.05, `lower-level edits propagate up with the detail kept (vertex z ${L2.v[bump.k * 3 + 2].toFixed(2)})`);
// apply base: the cage moves toward the sculpt, the top level stays the same
const ab = await S(async (st) => {
  const o0 = st.useStudio.getState().doc.objects[0];
  const cage0 = Array.from(o0.mesh.v);
  st.multires.multiresApplyBase();
  const o = st.useStudio.getState().doc.objects[0];
  let moved = 0; for (let i = 0; i < cage0.length; i++) moved = Math.max(moved, Math.abs(o.mesh.v[i] - cage0[i]));
  return { moved };
});
const L2b = await lv(2);
let maxd = 0; for (let i = 0; i < L2.v.length; i++) maxd = Math.max(maxd, Math.abs(L2.v[i] - L2b.v[i]));
ok(ab.moved > 0.5 && maxd < 1e-3, `Apply Base moves the cage (${ab.moved.toFixed(2)} mm) and keeps the top level (max change ${maxd.toExponential(1)})`);
await page.click('[data-testid=ptab-modifiers]');
ok((await page.textContent('[data-testid=multires-levels]')).includes('2 levels'), 'Multires modifier card shows the stored levels');
await shot(page, 'p61-multires');

// ================= shrinkwrap
const sw = await S(async (st) => {
  st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null });
  st.addPrimitive('uvsphere', { radius: 20, segments: 48, rings: 24 });
  const sph = st.useStudio.getState().active;
  st.addPrimitive('grid', { size: 20, subdivisions: 10 });
  const g = st.useStudio.getState().active;
  const set = (id, patch) => st.useStudio.getState().commit('t', { doc: { ...st.useStudio.getState().doc, objects: st.useStudio.getState().doc.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) } });
  set(sph, { position: [0, 0, 0] }); set(g, { position: [0, 0, 30] });
  st.addModifier('shrinkwrap');
  const o = st.useStudio.getState().doc.objects.find((x) => x.id === g);
  st.updateModifier(g, o.modifiers[0].id, { params: { object: sph } });
  const r = (m, oz) => { let lo = 1e9, hi = 0; for (let i = 0; i < m.v.length; i += 3) { const d = Math.hypot(m.v[i], m.v[i + 1], m.v[i + 2] + oz); lo = Math.min(lo, d); hi = Math.max(hi, d); } return [lo, hi]; };
  const near = r(await st.evaluatedMesh(st.useStudio.getState().doc.objects.find((x) => x.id === g)), 30);
  const o2 = st.useStudio.getState().doc.objects.find((x) => x.id === g);
  st.updateModifier(g, o2.modifiers[0].id, { params: { mode: 'project', axis: 'z' } });
  const pm = await st.evaluatedMesh(st.useStudio.getState().doc.objects.find((x) => x.id === g));
  // project along Z: x, y unchanged, z on the sphere's top
  let err = 0; const grid = st.useStudio.getState().doc.objects.find((x) => x.id === g).mesh;
  for (let i = 0; i < pm.v.length; i += 3) { err = Math.max(err, Math.abs(pm.v[i] - grid.v[i]) + Math.abs(pm.v[i + 1] - grid.v[i + 1])); }
  const proj = r(pm, 30);
  return { near, proj, err, sph };
});
ok(sw.near[0] > 19.4 && sw.near[1] <= 20.01, `Shrinkwrap nearest: all vertices on the sphere (r ${sw.near[0].toFixed(2)}–${sw.near[1].toFixed(2)})`);
ok(sw.err < 1e-4 && sw.proj[0] > 19.4 && sw.proj[1] <= 20.01, 'Shrinkwrap project along Z keeps X / Y and lands on the surface');

// ================= quad remesh
const qr = await S((st, s) => {
  st.useStudio.setState({ selected: [s.sph], active: s.sph });
  const r = st.rigTools.quadRemeshActive(600, 4);
  const m = st.useStudio.getState().doc.objects.find((x) => x.id === s.sph).mesh;
  const t = st.poly.topo(m);
  let quads = 0; for (let f = 0; f < st.poly.nFaces(m); f++) if (st.poly.faceSize(m, f) === 4) quads++;
  let manifold = 0; for (let e = 0; e < t.edges.length / 2; e++) if (t.efo[e + 1] - t.efo[e] === 2) manifold++;
  let lo = 1e9, hi = 0; for (let i = 0; i < m.v.length; i += 3) { const d = Math.hypot(m.v[i], m.v[i + 1], m.v[i + 2]); lo = Math.min(lo, d); hi = Math.max(hi, d); }
  return { faces: st.poly.nFaces(m), quads, edges: t.edges.length / 2, manifold, lo, hi, vol: st.poly.volume(m), ok: !!r };
}, sw);
ok(qr.ok && qr.quads === qr.faces && qr.faces > 300 && qr.faces < 1000, `Quad remesh: ${qr.faces} faces, all quads (target 600)`);
ok(qr.manifold === qr.edges && qr.lo > 19 && qr.hi < 20.05 && Math.abs(qr.vol - 4 / 3 * Math.PI * 8000) / (4 / 3 * Math.PI * 8000) < 0.05, `the remesh is closed and sits on the surface (r ${qr.lo.toFixed(2)}–${qr.hi.toFixed(2)}, volume ${qr.vol.toFixed(0)})`);
// ================= planar decimate
const pd = await S(async (st) => {
  st.addPrimitive('cube', { size: 10 });
  const id = st.useStudio.getState().active;
  const s = st.useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === id);
  const all = (m) => new Set(Array.from({ length: st.poly.nFaces(m) }, (_, i) => i));
  let m = st.ops.subdivide(o.mesh, all(o.mesh)).mesh; m = st.ops.subdivide(m, all(m)).mesh;
  s.commit('t', { doc: { ...s.doc, objects: s.doc.objects.map((x) => (x.id === id ? { ...x, mesh: m } : x)) } });
  const before = st.poly.nFaces(m);
  st.addModifier('decimate');
  const o2 = st.useStudio.getState().doc.objects.find((x) => x.id === id);
  st.updateModifier(id, o2.modifiers[0].id, { params: { mode: 'planar', angle: 5 } });
  const e = await st.evaluatedMesh(st.useStudio.getState().doc.objects.find((x) => x.id === id));
  return { before, faces: st.poly.nFaces(e), verts: e.v.length / 3, vol: st.poly.volume(e) };
});
ok(pd.before === 96 && pd.faces === 6 && pd.verts === 8 && Math.abs(pd.vol - 1000) < 1e-2, `Decimate planar: ${pd.before} coplanar faces → ${pd.faces} faces / ${pd.verts} verts, same volume`);

// ================= Poly Build on a reference surface
await S((st, s) => {
  const d = st.useStudio.getState().doc;
  st.useStudio.setState({ doc: { ...d, objects: d.objects.filter((o) => o.id !== st.useStudio.getState().active) } });
  st.addPrimitive('uvsphere', { radius: 20, segments: 48, rings: 24 });
  const sph = st.useStudio.getState().active;
  const keep = new Set([sph]);
  const d2 = st.useStudio.getState().doc;
  st.useStudio.getState().commit('t', { doc: { ...d2, objects: d2.objects.filter((o) => keep.has(o.id)).map((o) => ({ ...o, position: [0, 0, 0] })) }, selected: [sph], active: sph });
  st.rigTools.newRetopoMesh();
}, sw);
await page.waitForTimeout(400);
const pb = await S((st) => {
  const c = st.view.camera.position;
  const n = [c.x, c.y, c.z]; const l = Math.hypot(...n); const d = n.map((v) => v / l);
  const u = [d[1], -d[0], 0]; const ul = Math.hypot(...u); const U = u.map((v) => v / ul);
  const W = [d[1] * U[2] - d[2] * U[1], d[2] * U[0] - d[0] * U[2], d[0] * U[1] - d[1] * U[0]];
  const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => { const p = d.map((v, i) => v + 0.25 * (a * U[i] + b * W[i])); const pl = Math.hypot(...p); return st.toScreen(p.map((v) => (v / pl) * 20)); });
  return { pts, on: st.rigTools.useRetopo.get().on, mode: st.useStudio.getState().mode };
});
ok(pb.on && pb.mode === 'edit', 'New retopo mesh: Edit mode with Poly Build on');
for (const p of pb.pts) await page.mouse.click(vb.x + p.x, vb.y + p.y);
const quad = await S((st) => {
  const o = st.useStudio.getState().doc.objects.find((x) => x.id === st.useStudio.getState().active);
  const m = o.mesh;
  const r = []; for (let i = 0; i < m.v.length; i += 3) r.push(Math.hypot(m.v[i], m.v[i + 1], m.v[i + 2]));
  const nrm = st.poly.nFaces(m) ? st.poly.faceNormal(m, 0) : [0, 0, 0];
  const c = st.poly.nFaces(m) ? st.poly.faceCenter(m, 0) : [0, 0, 0];
  return { nv: m.v.length / 3, nf: st.poly.nFaces(m), size: st.poly.nFaces(m) ? st.poly.faceSize(m, 0) : 0, r, out: nrm[0] * c[0] + nrm[1] * c[1] + nrm[2] * c[2], mod: o.modifiers[0]?.type };
});
ok(quad.nv === 4 && quad.nf === 1 && quad.size === 4 && quad.out > 0, 'Poly Build: four clicks on the reference make one outward-facing quad');
ok(quad.r.every((x) => x > 19.3 && x <= 20.01) && quad.mod === 'shrinkwrap', `its vertices snap to the reference surface (r ${quad.r.map((x) => x.toFixed(2)).join(', ')}); Shrinkwrap keeps it there`);
// next quad shares two vertices (click them again) + 2 new ones
const pb2 = await S((st) => {
  const c = st.view.camera.position;
  const n = [c.x, c.y, c.z]; const l = Math.hypot(...n); const d = n.map((v) => v / l);
  const u = [d[1], -d[0], 0]; const ul = Math.hypot(...u); const U = u.map((v) => v / ul);
  const W = [d[1] * U[2] - d[2] * U[1], d[2] * U[0] - d[0] * U[2], d[0] * U[1] - d[1] * U[0]];
  const o = st.useStudio.getState().doc.objects.find((x) => x.id === st.useStudio.getState().active);
  const vtx = (i) => st.toScreen([o.mesh.v[i * 3], o.mesh.v[i * 3 + 1], o.mesh.v[i * 3 + 2]]);
  const nw = [[3, -1], [3, 1]].map(([a, b]) => { const p = d.map((v, i) => v + 0.25 * (a * U[i] + b * W[i])); const pl = Math.hypot(...p); return st.toScreen(p.map((v) => (v / pl) * 20)); });
  return [vtx(1), nw[0], nw[1], vtx(2)];
});
for (const p of pb2) await page.mouse.click(vb.x + p.x, vb.y + p.y);
const q2 = await S((st) => { const o = st.useStudio.getState().doc.objects.find((x) => x.id === st.useStudio.getState().active); const t = st.poly.topo(o.mesh); let shared = 0; for (let e = 0; e < t.edges.length / 2; e++) if (t.efo[e + 1] - t.efo[e] === 2) shared++; return { nv: o.mesh.v.length / 3, nf: st.poly.nFaces(o.mesh), shared }; });
ok(q2.nv === 6 && q2.nf === 2 && q2.shared === 1, 'clicking existing vertices reuses them: the second quad shares an edge');
await shot(page, 'p61-polybuild');
await page.keyboard.press('Escape');
await S((st) => st.setMode('object'));

// ================= grease pencil
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [], cursor: [0, 0, 0] }, selected: [], active: null }); st.setFrame(1); });
await page.click('[data-testid=menu-add]');
await page.click('text=Grease Pencil');
await page.waitForTimeout(200);
const gp0 = await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active); return { kind: o.kind, mode: s.mode, layers: o.gpencil.layers.length }; });
ok(gp0.kind === 'gpencil' && gp0.mode === 'draw' && gp0.layers === 1, 'Add ▸ Grease Pencil creates a stroke object in Draw mode');
await S((st) => st.gpencil.setGPBrush({ color: '#c0392b', thickness: 1.5, placement: 'view' }));
const c0 = await S((st) => st.toScreen([0, 0, 0]));
const drawLine = async (x0, y0, x1, y1, steps = 12) => { await page.mouse.move(vb.x + x0, vb.y + y0); await page.mouse.down(); await page.mouse.move(vb.x + x1, vb.y + y1, { steps }); await page.mouse.up(); };
await drawLine(c0.x - 120, c0.y, c0.x + 120, c0.y, 24);
const gp1 = await S((st) => {
  const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active);
  const f = o.gpencil.layers[0].frames; const stroke = f[0]?.strokes[0];
  const dir = st.view.camera.getWorldDirection(new st.view.camera.position.constructor());
  let plane = 0; for (let i = 0; i < stroke.points.length; i += 3) plane = Math.max(plane, Math.abs(stroke.points[i] * dir.x + stroke.points[i + 1] * dir.y + stroke.points[i + 2] * dir.z));
  return { frames: f.length, frame: f[0]?.frame, n: stroke.points.length / 3, color: stroke.color, th: stroke.thickness, plane, label: s.past.at(-1).label };
});
ok(gp1.frames === 1 && gp1.frame === 1 && gp1.n >= 10 && gp1.label === 'Draw stroke', `dragging draws a stroke (${gp1.n} points) into a keyframe at frame 1`);
ok(gp1.color === '#c0392b' && gp1.th === 1.5 && gp1.plane < 1e-3, 'the stroke has the brush colour / thickness and lies on the view plane through the 3D cursor');
await shot(page, 'p61-gp-stroke');
// a filled closed stroke on a second layer
await page.click('[data-testid=gp-layer-add]');
await S((st) => st.gpencil.setGPBrush({ fill: '#f2c14e', color: '#222222', thickness: 0.5 }));
await page.mouse.move(vb.x + c0.x - 40, vb.y + c0.y - 80);
await page.mouse.down();
for (const [dx, dy] of [[40, -80], [40, -20], [-40, -20], [-40, -78]]) await page.mouse.move(vb.x + c0.x + dx, vb.y + c0.y + dy, { steps: 6 });
await page.mouse.up();
const gp2 = await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active); return { layers: o.gpencil.layers.map((l) => l.frames[0]?.strokes.length ?? 0), fill: o.gpencil.layers[1].frames[0]?.strokes[0]?.fill, cyclic: o.gpencil.layers[1].frames[0]?.strokes[0]?.cyclic, stats: st.gpencil.gpStats(o) }; });
ok(gp2.layers.join() === '1,1' && gp2.fill === '#f2c14e' && gp2.cyclic, 'a filled, closed stroke goes onto the new active layer');
// hiding a layer hides its strokes (stats / SVG)
const svg1 = await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active); return st.gpencil.gpencilSVG(o, { projection: 'front' }); });
ok((svg1.match(/<path /g) ?? []).length === 2 && svg1.includes('fill="#f2c14e"') && svg1.includes('stroke="#c0392b"') && svg1.includes('stroke-width="1.500"') && (svg1.match(/<g id=/g) ?? []).length === 2, 'SVG export: one path per stroke with colour, width and fill, one group per layer');
// frames: draw at frame 10 → a new keyframe; frame 5 still shows frame 1
await S((st) => { st.setFrame(10); st.gpencil.setGPBrush({ fill: null, color: '#1155cc' }); });
await drawLine(c0.x - 60, c0.y + 60, c0.x + 60, c0.y + 90);
const fr = await S((st) => {
  const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active);
  const l = o.gpencil.layers.find((x) => x.id === o.gpencil.active);
  const at5 = st.gpencil.frameAt(l, 5).frame, at12 = st.gpencil.frameAt(l, 12).frame;
  const on = st.gpencil.onionFrames(l, 10, 1, 1);
  return { keys: l.frames.map((f) => f.frame), at5, at12, before: on.before.map((f) => f.frame), s10: st.gpencil.gpStats(o, 10).strokes, s5: st.gpencil.gpStats(o, 5).strokes };
});
ok(fr.keys.join() === '1,10' && fr.at5 === 1 && fr.at12 === 10 && fr.before.join() === '1', `2D animation: keyframes ${fr.keys}, frame 5 shows frame 1, onion skin shows frame 1 before frame 10`);
ok(fr.s10 === 2 && fr.s5 === 2, 'each frame shows its own drawing per layer');
await shot(page, 'p61-gp-onion');
// eraser (points): cut the first stroke in the middle → two strokes
await S((st) => { st.setFrame(1); st.gpencil.setGPBrush({ tool: 'erase', eraser: 'point', eraserRadius: 15 }); const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active); st.gpencil.setActiveLayer(o.gpencil.layers[0].id); });
await drawLine(c0.x, c0.y - 30, c0.x, c0.y + 30, 10);
const er = await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active); return { n: o.gpencil.layers[0].frames[0].strokes.length, label: s.past.at(-1).label }; });
ok(er.n === 2 && er.label === 'Erase', 'point eraser splits the stroke in two (one undo step)');
await S((st) => st.gpencil.setGPBrush({ eraser: 'stroke' }));
await drawLine(c0.x - 100, c0.y - 10, c0.x - 100, c0.y + 10, 4);
const er2 = await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active); return o.gpencil.layers[0].frames[0].strokes.length; });
ok(er2 === 1, 'stroke eraser deletes the whole stroke it touches');
await page.keyboard.press('Control+z');
ok((await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects.find((x) => x.id === s.active); return o.gpencil.layers[0].frames[0].strokes.length; })) === 2, 'undo brings the erased stroke back');
// panel + round trip
await page.click('[data-testid=ptab-data]');
ok((await page.$$('[data-testid=gp-layers] li')).length === 2 && await page.isVisible('[data-testid=gp-svg-front]'), 'Data panel: layers, frames and SVG export');
const rt = await S((st) => { const back = st.parseDoc(st.serializeDoc(st.useStudio.getState().doc)); const o = back.objects.find((x) => x.kind === 'gpencil'); return o.gpencil.layers.reduce((a, l) => a + l.frames.length, 0); });
ok(rt === 3, 'scene file keeps the grease pencil layers and frames');
await S((st) => st.setMode('object'));
await finish(browser, problems);
