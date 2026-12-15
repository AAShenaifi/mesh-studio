// Phase 48: shader nodes and rigging — node editor (add, link by dragging, cycle guard, delete), baking
// checker / noise / ramp graphs into the viewport material; armatures (add, extrude, edit, delete),
// parenting with automatic weights, Pose mode (select + rotate bones, keyframes), Weight Paint strokes,
// and save / load of bones and vertex groups.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(500);
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [], textures: [] }, selected: [], active: null, past: [] }); st.addPrimitive('cube'); st.texActions.unwrapActive('smart'); });

// ================= shader nodes
await page.click('[data-testid=ptab-material]');
await page.check('[data-testid=mat-use-nodes]');
await page.click('[data-testid=open-node-editor]');
await page.waitForSelector('[data-testid=node-canvas]');
ok((await page.$$('[data-node=output]')).length === 1, 'node editor shows the Principled BSDF output');
await page.click('[data-testid=node-add]');
await page.click('[data-testid=node-add-checker]');
ok((await page.$$('[data-node=checker]')).length === 1, 'Checker Texture node added from the Add menu');
// link Checker.Color → Principled.Base Color by dragging between the sockets
const ids = await S((st) => { const s = st.useStudio.getState(); const m = s.doc.materials.find((x) => x.id === s.doc.objects[0].materials[0]); return { out: m.nodes.nodes.find((n) => n.type === 'output').id, chk: m.nodes.nodes.find((n) => n.type === 'checker').id }; });
// move the checker node away from the output so the sockets do not overlap
await S((st, ids) => { const s = st.useStudio.getState(); const m = s.doc.materials.find((x) => x.id === s.doc.objects[0].materials[0]); st.useStudio.getState().commit('t', { doc: { ...s.doc, materials: s.doc.materials.map((x) => (x.id === m.id ? { ...x, nodes: { ...m.nodes, nodes: m.nodes.nodes.map((n) => (n.id === ids.chk ? { ...n, x: 60, y: 20 } : n)) } } : x)) } }); }, ids);
await page.waitForTimeout(100);
const src = await page.locator(`[data-socket-out="${ids.chk}|Color"]`).boundingBox();
const dst = await page.locator(`[data-socket-in="${ids.out}|Base Color"]`).boundingBox();
await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
await page.mouse.down();
await page.mouse.move(dst.x + dst.width / 2, dst.y + dst.height / 2, { steps: 8 });
await page.mouse.up();
const graph = () => S((st) => { const s = st.useStudio.getState(); return s.doc.materials.find((x) => x.id === s.doc.objects[0].materials[0]).nodes; });
let g = await graph();
ok(g.links.length === 1 && g.links[0].from === ids.chk && g.links[0].in === 'Base Color', 'dragging a wire links Checker → Base Color');
ok((await page.$$('[data-link]')).length === 1, 'the link is drawn');
// bake: checker squares alternate the two colours
const bake = await S((st) => {
  const s = st.useStudio.getState();
  const m = s.doc.materials.find((x) => x.id === s.doc.objects[0].materials[0]);
  const b = st.nodes.bakeGraph(m.nodes, s.doc.textures);
  const c = b.canvases.color.getContext('2d');
  const S = b.canvases.color.width;
  const p = (x, y) => Array.from(c.getImageData(x, y, 1, 1).data);
  return { a: p(2, S - 3), b: p(Math.floor(S / 5) + 2, S - 3) };
});
ok(Math.abs(bake.a[0] - 204) < 3 && Math.abs(bake.b[0] - 51) < 3, `checker bakes to light / dark squares (${bake.a[0]}, ${bake.b[0]})`);
await S((st) => st.useStudio.setState({ shading: 'material' }));
await page.waitForTimeout(400);
ok(await S((st) => { const s = st.useStudio.getState(); const m = st.view.meshes.get(s.active); const mat = Array.isArray(m.material) ? m.material[0] : m.material; return !!mat.map && !!mat.roughnessMap; }), 'viewport material uses the baked colour and roughness maps');
await shot(page, 'p48-nodes');
// cycle guard
ok(await S((st, ids) => st.nodes.makesCycle({ nodes: [], links: [{ from: 'a', out: 'x', to: 'b', in: 'y' }], size: 64 }, 'b', 'a'), ids), 'links that would make a loop are refused');
// noise + colour ramp + math graph bakes with variation
const varied = await S((st) => {
  const N = (id, type, values = {}) => ({ id, type, x: 0, y: 0, values });
  const graph = { size: 64, nodes: [N('o', 'output'), N('n', 'noise', { Scale: 8 }), N('r', 'ramp', { stops: [{ pos: 0.3, color: '#000000' }, { pos: 0.7, color: '#ff8800' }] }), N('m', 'math', { Operation: 'Multiply', B: 0.5 })],
    links: [{ from: 'n', out: 'Fac', to: 'r', in: 'Fac' }, { from: 'r', out: 'Color', to: 'o', in: 'Base Color' }, { from: 'n', out: 'Fac', to: 'm', in: 'A' }, { from: 'm', out: 'Value', to: 'o', in: 'Roughness' }] };
  const b = st.nodes.bakeGraph(graph, []);
  const d = b.canvases.color.getContext('2d').getImageData(0, 0, 64, 64).data;
  const r = b.canvases.rm.getContext('2d').getImageData(0, 0, 64, 64).data;
  let lo = 255, hi = 0, rlo = 255, rhi = 0;
  for (let i = 0; i < d.length; i += 4) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); rlo = Math.min(rlo, r[i + 1]); rhi = Math.max(rhi, r[i + 1]); }
  return { lo, hi, rlo, rhi };
});
ok(varied.hi - varied.lo > 120 && varied.rhi <= 130, `noise → ramp gives a varied colour (${varied.lo}–${varied.hi}), math halves the roughness (max ${varied.rhi})`);
// delete node with X
await page.click(`[data-node=checker] path`);
await page.keyboard.press('x');
g = await graph();
ok(!g.nodes.some((n) => n.type === 'checker') && g.links.length === 0, 'X deletes the selected node and its links');
await page.click('[data-testid=toggle-node-editor]');
await S((st) => st.useStudio.setState({ shading: 'solid' }));

// ================= rigging
await S((st) => {
  st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null });
  st.addPrimitive('cylinder', { radius: 4, depth: 40, vertices: 16 });
});
// make the cylinder tall with loop cuts so it can bend
await S((st) => {
  const s = st.useStudio.getState(); const o = s.doc.objects[0];
  const mods = [{ id: 'sub', type: 'subsurf', name: 'x', show: true, params: { levels: 2, simple: true } }];
  const m = st.mods.evaluate(o.mesh, mods);
  s.commit('t', { doc: { ...s.doc, objects: [{ ...o, mesh: m, position: [0, 0, 0] }] } });
});
const meshInfo = await S((st) => { const m = st.useStudio.getState().doc.objects[0].mesh; let z0 = 1e9, z1 = -1e9; for (let i = 2; i < m.v.length; i += 3) { z0 = Math.min(z0, m.v[i]); z1 = Math.max(z1, m.v[i]); } return { z0, z1, nv: m.v.length / 3 }; });
// Add → Armature (menu)
await page.click('[data-testid=menu-add]');
await page.click('text=Armature');
ok(await S((st) => st.useStudio.getState().doc.objects.some((o) => o.kind === 'armature')), 'Add → Armature creates an armature');
await S((st, mi) => {
  const s = st.useStudio.getState();
  const a = s.doc.objects.find((o) => o.kind === 'armature');
  const mid = (mi.z0 + mi.z1) / 2;
  st.useStudio.setState({ doc: st.useStudio.getState().doc });
  const b0 = a.armature.bones[0];
  st.rigActions.setBone(b0.id, { head: [0, 0, mi.z0], tail: [0, 0, mid], name: 'Lower' });
  st.useStudio.setState({ activeBone: b0.id });
  st.rigActions.addBone();
  const a2 = st.useStudio.getState().doc.objects.find((o) => o.kind === 'armature');
  const b1 = a2.armature.bones[1];
  st.rigActions.setBone(b1.id, { head: [0, 0, mid], tail: [0, 0, mi.z1], name: 'Upper' });
}, meshInfo);
let arm = await S((st) => st.useStudio.getState().doc.objects.find((o) => o.kind === 'armature').armature);
ok(arm.bones.length === 2 && arm.bones[1].parent === arm.bones[0].id && arm.bones[1].name === 'Upper', 'extruded bone is a child of the first');
await page.click('[data-testid=ptab-rig]');
ok((await page.$$('[data-testid=bone-list] li')).length === 2, 'Bones panel lists both bones');
// parent the cylinder with automatic weights (select mesh + armature, Ctrl+P)
await S((st) => { const s = st.useStudio.getState(); const m = s.doc.objects.find((o) => o.kind !== 'armature'); const a = s.doc.objects.find((o) => o.kind === 'armature'); st.useStudio.setState({ selected: [m.id, a.id], active: a.id }); });
await page.mouse.move(400, 300);
await page.keyboard.press('Control+p');
const bound = await S((st) => {
  const m = st.useStudio.getState().doc.objects.find((o) => o.kind !== 'armature');
  const g = m.groups; const L = g.Lower, U = g.Upper;
  let maxErr = 0; for (let i = 0; i < L.length; i++) maxErr = Math.max(maxErr, Math.abs(L[i] + U[i] - 1));
  // bottom vertex mostly Lower, top vertex mostly Upper
  let zi = 0, zj = 0; for (let i = 0; i < L.length; i++) { if (m.mesh.v[i * 3 + 2] < m.mesh.v[zi * 3 + 2]) zi = i; if (m.mesh.v[i * 3 + 2] > m.mesh.v[zj * 3 + 2]) zj = i; }
  return { mod: m.modifiers[0]?.type, maxErr, bottom: L[zi], top: U[zj] };
});
ok(bound.mod === 'armature', 'Ctrl+P adds an Armature modifier');
ok(bound.maxErr < 1e-4 && bound.bottom > 0.9 && bound.top > 0.9, `automatic weights: bottom → Lower (${bound.bottom.toFixed(2)}), top → Upper (${bound.top.toFixed(2)}), sums to 1`);

// pose mode: rotate the upper bone 90° → the top of the cylinder swings over
await S((st) => { const a = st.useStudio.getState().doc.objects.find((o) => o.kind === 'armature'); st.useStudio.setState({ selected: [a.id], active: a.id }); st.setMode('pose'); });
ok(await page.isVisible('[data-testid=menu-pose]'), 'Pose mode with its Pose menu');
// click the upper bone in the viewport
const upper = await S((st) => { const s = st.useStudio.getState(); const a = s.doc.objects.find((o) => o.kind === 'armature'); const b = a.armature.bones.find((x) => x.name === 'Upper'); const mid = [(b.head[0] + b.tail[0]) / 2, (b.head[1] + b.tail[1]) / 2, (b.head[2] + b.tail[2]) / 2]; return { id: b.id, p: st.toScreen(mid) }; });
const vb = await page.locator('[data-testid=studio-viewport]').boundingBox();
await page.mouse.click(vb.x + upper.p.x, vb.y + upper.p.y);
ok((await S((st) => st.useStudio.getState().activeBone)) === upper.id, 'clicking a bone selects it in Pose mode');
await page.fill('[data-testid=pose-rot-0]', '90');
await page.waitForTimeout(200);
const bent = await S(async (st) => { const m = st.useStudio.getState().doc.objects.find((o) => o.kind !== 'armature'); const e = await st.evaluatedMesh(m); let z1 = -1e9, ymax = 0; for (let i = 0; i < e.v.length; i += 3) { z1 = Math.max(z1, e.v[i + 2]); ymax = Math.max(ymax, Math.abs(e.v[i + 1])); } return { z1, ymax }; });
ok(bent.z1 < meshInfo.z1 - 5 && bent.ymax > 10, `posing bends the mesh (top ${meshInfo.z1.toFixed(1)} → ${bent.z1.toFixed(1)}, sideways ${bent.ymax.toFixed(1)})`);
await shot(page, 'p48-pose');
// keyframes: 90° at frame 1, 0° at frame 21 → half way at frame 11
await page.click('[data-testid=pose-key]');
await S((st, id) => { st.setFrame(21); st.rigActions.setPose(id, { rot: [0, 0, 0] }); st.insertPoseKeyframes(st.useStudio.getState().active, [id]); }, upper.id);
const mid = await S((st, id) => { const d = st.animatedDoc(st.useStudio.getState().doc, 11); const a = d.objects.find((o) => o.kind === 'armature'); return a.armature.pose[id].rot[0]; }, upper.id);
ok(mid > 0.3 && mid < 1.3, `pose animates between keys (frame 11: ${(mid * 180 / Math.PI).toFixed(0)}°)`);
await S((st) => st.setFrame(1));
// drag-rotate the bone in the viewport
const before = await S((st, id) => st.useStudio.getState().doc.objects.find((o) => o.kind === 'armature').armature.pose[id]?.rot.slice(), upper.id);
const up2 = await S((st, id) => { const a = st.useStudio.getState().doc.objects.find((o) => o.kind === 'armature'); const seg = st.rig.posedSegments(a.armature).get(id); const m = [(seg.head[0] + seg.tail[0]) / 2, (seg.head[1] + seg.tail[1]) / 2, (seg.head[2] + seg.tail[2]) / 2]; return st.toScreen(m); }, upper.id);
await page.mouse.move(vb.x + up2.x, vb.y + up2.y);
await page.mouse.down();
await page.mouse.move(vb.x + up2.x + 40, vb.y + up2.y + 60, { steps: 6 });
await page.mouse.up();
const after = await S((st, id) => st.useStudio.getState().doc.objects.find((o) => o.kind === 'armature').armature.pose[id]?.rot.slice(), upper.id);
ok(after && before && after.some((v, i) => Math.abs(v - before[i]) > 0.05), 'dragging a bone rotates it');
ok((await S((st) => st.useStudio.getState().past.at(-1).label)) === 'Rotate bone', 'the drag is one undo step');

// weight paint: subtract the Upper group under the brush
await S((st) => { const s = st.useStudio.getState(); const m = s.doc.objects.find((o) => o.kind !== 'armature'); const a = s.doc.objects.find((o) => o.kind === 'armature'); st.rigActions.clearPose(true); st.setMode('object'); st.useStudio.setState({ selected: [m.id], active: m.id }); st.setMode('weight'); st.useStudio.setState({ activeBone: a.armature.bones.find((b) => b.name === 'Upper').id }); });
await page.waitForSelector('[data-testid=wp-tool-subtract]');
await page.click('[data-testid=wp-tool-subtract]');
await S((st) => st.useStudio.setState((s) => ({ weightBrush: { ...s.weightBrush, radius: 80, strength: 1, weight: 1, normalize: false } })));
const sumBefore = await S((st) => st.useStudio.getState().doc.objects.find((o) => o.kind !== 'armature').groups.Upper.reduce((a, b) => a + b, 0));
const topPt = await S((st, mi) => st.toScreen([0, -4, mi.z1 - 4]), meshInfo);
await page.mouse.move(vb.x + topPt.x - 10, vb.y + topPt.y);
await page.mouse.down();
await page.mouse.move(vb.x + topPt.x + 10, vb.y + topPt.y, { steps: 4 });
await page.mouse.up();
const sumAfter = await S((st) => st.useStudio.getState().doc.objects.find((o) => o.kind !== 'armature').groups.Upper.reduce((a, b) => a + b, 0));
ok(sumAfter < sumBefore - 1, `weight paint lowers the Upper weights (${sumBefore.toFixed(1)} → ${sumAfter.toFixed(1)})`);
ok((await S((st) => st.useStudio.getState().past.at(-1).label)) === 'Weight paint', 'weight stroke is undoable');
await shot(page, 'p48-weights');
await page.keyboard.press('Control+z');
ok(Math.abs((await S((st) => st.useStudio.getState().doc.objects.find((o) => o.kind !== 'armature').groups.Upper.reduce((a, b) => a + b, 0))) - sumBefore) < 1e-3, 'undo restores the weights');

// armature edit mode: E extrudes, X deletes
await S((st) => { st.setMode('object'); const a = st.useStudio.getState().doc.objects.find((o) => o.kind === 'armature'); st.useStudio.setState({ selected: [a.id], active: a.id, activeBone: a.armature.bones[1].id }); st.setMode('edit'); });
ok(await page.isVisible('[data-testid=menu-armature]'), 'Edit mode on an armature shows the Armature menu');
await page.mouse.move(vb.x + 200, vb.y + 200);
await page.keyboard.press('e');
ok((await S((st) => st.useStudio.getState().doc.objects.find((o) => o.kind === 'armature').armature.bones.length)) === 3, 'E extrudes a new bone');
await page.keyboard.press('x');
ok((await S((st) => st.useStudio.getState().doc.objects.find((o) => o.kind === 'armature').armature.bones.length)) === 2, 'X deletes the active bone');
await S((st) => st.setMode('object'));

// save / load keeps bones, pose keys and vertex groups
const rt = await S((st) => {
  const d = st.useStudio.getState().doc;
  const back = st.parseDoc(st.serializeDoc(d));
  const a = back.objects.find((o) => o.kind === 'armature'), m = back.objects.find((o) => o.kind !== 'armature');
  return { bones: a.armature.bones.length, keys: Object.keys(a.anim ?? {}).length, groups: m.groups.Upper instanceof Float32Array && m.groups.Upper.length === m.mesh.v.length / 3 };
});
ok(rt.bones === 2 && rt.keys >= 9 && rt.groups, 'scene file keeps bones, pose keyframes and vertex groups');
await finish(browser, problems);
