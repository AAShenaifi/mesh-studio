// Phase 47: UVs and texture painting — unwrap methods (smart / cube / LSCM with seams / cylinder / sphere),
// seams in Edit mode, packing, UV editor, textures (new / assign), Texture Paint strokes with undo, fill,
// render maps, scene save / load and GLB export with UVs + images.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);
const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(500);
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [], textures: [] }, selected: [], active: null, past: [] }); st.addPrimitive('cube'); });
const vb = await page.locator('[data-testid=studio-viewport]').boundingBox();

// ---- UV panel + methods
await page.click('[data-testid=ptab-uv]');
ok(await page.isVisible('[data-testid=uv-methods]'), 'UV panel with unwrap methods');
ok(await page.isVisible('text=No UVs yet'), 'mesh starts without UVs (box projection is used)');
await page.click('[data-testid=uv-smart]');
let st = await S((st) => { const o = st.useStudio.getState().doc.objects[0]; return { has: !!o.mesh.uv, len: o.mesh.uv?.length, fv: o.mesh.fv.length, isl: st.uv.uvIslands(o.mesh).length, str: st.uv.uvStretch(o.mesh) }; });
ok(st.has && st.len === st.fv * 2, 'Smart UV Project writes one UV per face corner');
ok(st.isl === 6 && near(st.str, 1, 0.01), `cube: 6 islands, stretch ${st.str.toFixed(3)} (no distortion)`);
ok(await page.isVisible('[data-testid=uv-stats]'), 'layout stats shown');
for (const m of ['cube', 'cylinder', 'sphere', 'reset']) {
  await page.click(`[data-testid=uv-${m}]`);
  const r = await S((st) => { const o = st.useStudio.getState().doc.objects[0]; let lo = 9, hi = -9; for (const x of o.mesh.uv) { lo = Math.min(lo, x); hi = Math.max(hi, x); } return [lo, hi]; });
  ok(r[0] >= -1e-6 && r[1] <= 1 + 1e-6, `${m} projection stays inside 0..1`);
}
await page.keyboard.press('Control+z');
ok(await S((st) => st.useStudio.getState().past.at(-1)?.label ?? ''), 'unwraps are undoable');

// ---- seams in Edit mode + LSCM unwrap
await S((st) => { st.setMode('edit'); st.setSelectMode('edge'); const o = st.useStudio.getState().doc.objects[0]; const t = st.poly.topo(o.mesh); const e = new Set(); for (let i = 0; i < t.edges.length / 2; i++) e.add(st.poly.ek(t.edges[i * 2], t.edges[i * 2 + 1])); st.useStudio.setState({ sel: { v: new Set(), e, f: new Set() } }); });
await page.click('[data-testid=uv-mark-seam]');
ok((await S((st) => st.useStudio.getState().doc.objects[0].mesh.seams.length)) === 12, 'all 12 cube edges marked as seams');
ok(/12 seam edges/.test(await page.textContent('[data-testid=uv-seam-count]')), 'seam count shown');
await shot(page, 'p47-seams');
await S((st) => { const o = st.useStudio.getState().doc.objects[0]; const f = new Set(Array.from({ length: 6 }, (_, i) => i)); st.useStudio.setState({ sel: { v: new Set(), e: new Set(), f }, selectMode: 'face' }); });
await page.click('[data-testid=uv-unwrap]');
st = await S((st) => { const o = st.useStudio.getState().doc.objects[0]; return { isl: st.uv.uvIslands(o.mesh).length, str: st.uv.uvStretch(o.mesh) }; });
ok(st.isl === 6 && near(st.str, 1, 0.01), `LSCM unwrap along seams: ${st.isl} islands, stretch ${st.str.toFixed(3)}`);
await S((st) => st.setMode('object'));

// cylinder: seams around the caps and one side line → 3 islands, distortion-free
await S((st) => {
  st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null });
  st.addPrimitive('cylinder');
  const o = st.useStudio.getState().doc.objects[0];
  const m = o.mesh, t = st.poly.topo(m);
  let z0 = 1e9, z1 = -1e9; for (let i = 2; i < m.v.length; i += 3) { z0 = Math.min(z0, m.v[i]); z1 = Math.max(z1, m.v[i]); }
  const keys = [];
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = t.edges[e * 2], b = t.edges[e * 2 + 1];
    const A = [m.v[a * 3], m.v[a * 3 + 1], m.v[a * 3 + 2]], B = [m.v[b * 3], m.v[b * 3 + 1], m.v[b * 3 + 2]];
    const ring = Math.abs(A[2] - B[2]) < 1e-6 && (Math.abs(A[2] - z0) < 1e-6 || Math.abs(A[2] - z1) < 1e-6);
    const side = Math.abs(A[1]) < 1e-6 && Math.abs(B[1]) < 1e-6 && A[0] > 0 && B[0] > 0 && Math.abs(A[2] - B[2]) > 1e-6;
    if (ring || side) keys.push(st.poly.ek(a, b));
  }
  const s = st.useStudio.getState();
  s.commit('seams', { doc: { ...s.doc, objects: [{ ...o, mesh: st.uv.setSeams(m, keys, true) }] } });
  st.texActions.unwrapActive('unwrap');
});
st = await S((st) => { const o = st.useStudio.getState().doc.objects[0]; return { isl: st.uv.uvIslands(o.mesh).length, str: st.uv.uvStretch(o.mesh) }; });
ok(st.isl === 3 && near(st.str, 1, 0.01), `cylinder unwraps into 3 flat pieces, stretch ${st.str.toFixed(3)}`);

// ---- texture + texture paint
await page.click('[data-testid=ptab-material]').catch(() => {});
await page.click('[data-testid=ptab-uv]');
await page.selectOption('[data-testid=tex-fill]', '#ffffff').catch(() => {});
await S((st) => st.texActions.newTexture({ size: 256, fill: '#ffffff' }));
ok(await S((st) => { const s = st.useStudio.getState(); const m = s.doc.materials.find((x) => x.id === s.doc.objects[0].materials[0]); return !!s.doc.textures[0] && m.map === s.doc.textures[0].id; }), 'new texture created and assigned to the material');
await S((st) => { st.setMode('texture'); });
await page.waitForSelector('[data-testid=tex-tools]');
ok(await page.isVisible('[data-testid=tex-tool-draw]'), 'Texture Paint mode shows the paint panel');
await page.waitForTimeout(500);
await S((st) => st.useStudio.getState().view('frame'));
await page.waitForTimeout(400);
await S((st) => st.useStudio.setState((s) => ({ texBrush: { ...s.texBrush, color: '#ff0000', radius: 40, strength: 1, hardness: 0.9, tool: 'draw' } })));
// stroke across the middle of the cylinder
const cx = vb.x + vb.width / 2, cy = vb.y + vb.height / 2;
await page.mouse.move(cx - 30, cy);
await page.mouse.down();
for (let i = 0; i <= 10; i++) await page.mouse.move(cx - 30 + i * 6, cy);
await page.mouse.up();
await page.waitForTimeout(300);
const painted = await S((st) => {
  const s = st.useStudio.getState();
  const t = s.doc.textures[0];
  // count red pixels in the stored image
  const c = st.textures.canvasOf(t), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let red = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 80 && d[i + 2] < 80) red++;
  return { red, label: s.past.at(-1)?.label, stored: t.data.length };
});
ok(painted.red > 30, `the stroke painted ${painted.red} red texels`);
ok(painted.label === 'Texture paint', 'stroke is one undo step');
await shot(page, 'p47-texture-paint');
await page.keyboard.press('Control+z');
await page.waitForTimeout(400);
const afterUndo = await S((st) => { const t = st.useStudio.getState().doc.textures[0]; const c = st.textures.canvasOf(t), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let red = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 80) red++; return red; });
ok(afterUndo === 0, 'undo restores the image');
// fill
await page.click('[data-testid=tex-tool-fill]');
await S((st) => st.useStudio.setState((s) => ({ texBrush: { ...s.texBrush, color: '#0000ff' } })));
await page.mouse.click(cx, cy);
await page.waitForTimeout(200);
ok(await S((st) => { const t = st.useStudio.getState().doc.textures[0]; const p = st.textures.sampleTexture(t, 0.5, 0.5); return p[2] > 200 && p[0] < 40; }), 'fill paints the whole image');
ok(await S((st) => { const s = st.useStudio.getState(); const m = st.view.meshes.get(s.active); const mat = Array.isArray(m.material) ? m.material[0] : m.material; return !!mat.map; }), 'the painted texture is on the viewport material');

// ---- soften / erase run without errors
for (const t of ['soften', 'smear', 'erase']) {
  await page.click(`[data-testid=tex-tool-${t}]`);
  await page.mouse.move(cx - 10, cy); await page.mouse.down(); await page.mouse.move(cx + 10, cy, { steps: 4 }); await page.mouse.up();
}
ok(true, 'soften, smear and erase strokes run');
await S((st) => st.setMode('object'));

// ---- UV editor
await page.click('[data-testid=toggle-uv-editor]');
ok(await page.isVisible('[data-testid=uv-canvas]'), 'UV editor opens');
const before = await S((st) => Array.from(st.useStudio.getState().doc.objects[0].mesh.uv.slice(0, 4)));
await page.click('[data-testid=uved-all]');
await page.click('[data-testid=uved-grow]');
const grown = await S((st) => Array.from(st.useStudio.getState().doc.objects[0].mesh.uv.slice(0, 4)));
ok(grown.some((v, i) => Math.abs(v - before[i]) > 1e-4), 'scale +10% changes the UVs');
await page.click('[data-testid=uved-pack]');
ok(await S((st) => { const u = st.useStudio.getState().doc.objects[0].mesh.uv; return u.every((x) => x >= -1e-6 && x <= 1 + 1e-6); }), 'pack brings the islands back into 0..1');
// drag an island in the editor
const box = await page.locator('[data-testid=uv-canvas]').boundingBox();
const u0 = await S((st) => st.useStudio.getState().doc.objects[0].mesh.uv[0]);
const islPt = await S((st) => { const m = st.useStudio.getState().doc.objects[0].mesh; const k = m.fo[0]; let u = 0, v = 0, n = 0; for (let c = k; c < m.fo[1]; c++) { u += m.uv[c * 2]; v += m.uv[c * 2 + 1]; n++; } return [u / n, v / n]; });
const Sx = Math.min(box.width, box.height) * 0.86, ox = box.x + (box.width - Sx) / 2, oy = box.y + (box.height - Sx) / 2;
await page.mouse.move(ox + islPt[0] * Sx, oy + (1 - islPt[1]) * Sx);
await page.mouse.down();
await page.mouse.move(ox + islPt[0] * Sx + 30, oy + (1 - islPt[1]) * Sx, { steps: 5 });
await page.mouse.up();
const u1 = await S((st) => st.useStudio.getState().doc.objects[0].mesh.uv[0]);
ok(Math.abs(u1 - u0 - 30 / Sx) < 0.01, 'dragging an island in the UV editor moves it');
await shot(page, 'p47-uv-editor');
await page.click('[data-testid=toggle-uv-editor]');

// ---- save / load keeps UVs, seams and images
const rt = await S((st) => {
  const d = st.useStudio.getState().doc;
  const back = st.parseDoc(st.serializeDoc(d));
  const a = d.objects[0].mesh, b = back.objects[0].mesh;
  return { uv: b.uv?.length === a.uv.length && b.uv.every((x, i) => x === a.uv[i]), seams: b.seams?.length === a.seams.length, tex: back.textures?.length === 1 && back.textures[0].data === d.textures[0].data };
});
ok(rt.uv && rt.seams && rt.tex, 'scene file keeps UVs, seams and textures');

// ---- GLB carries UVs and the image
const [dl] = await Promise.all([page.waitForEvent('download'), S((st) => st.exportGlb())]);
const { readFileSync } = await import('node:fs');
const glb = readFileSync(await dl.path()).toString('latin1');
ok(glb.includes('TEXCOORD_0') && glb.includes('image/png'), 'GLB export includes UVs and the texture');
await finish(browser, problems);
