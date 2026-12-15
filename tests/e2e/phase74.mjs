// Phase 72: Geometry Nodes — Volume category (Mesh to Volume, Points to Volume, Volume Cube,
// Volume to Mesh, Distribute Points in Volume, Volume Info) and three new presets (Voxel Remesh,
// Stairs, Fence along Curve) that complete the geometry-nodes task left mid-write by a previous
// session (src/studio/geonodes/volume.ts existed but had no node definitions, no Add-menu entry
// and no preset using it).
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(400);

await S((st) => {
  const G = st.geonodes;
  let k = 0;
  window.__gn = {
    N: (type, values = {}, id) => ({ id: id ?? `n${k++}`, type, x: 0, y: 0, values }),
    L: (from, out, to, inn) => ({ from, out, to, in: inn }),
    tree: (nodes, links, inputs = [{ id: 'gi0', name: 'Geometry', type: 'geometry' }], outputs = [{ id: 'go0', name: 'Geometry', type: 'geometry' }], id = 'tmp') => ({ id, name: id, nodes, links, inputs, outputs }),
    env: (trees = []) => ({ trees: new Map(trees.map((t) => [t.id, t])), object: () => null, materialSlot: () => -1 }),
    run: (tree, input = null, trees = [], extra = {}) => {
      const r = G.runTree(tree, window.__gn.env([tree, ...trees]), { Geometry: input ?? {}, ...extra }, { viewer: true });
      if (r.errors.size) console.log('node errors', JSON.stringify([...r.errors]));
      return { geo: r.outputs[tree.outputs[0].name], r };
    },
    stats: (g) => {
      const m = g?.mesh, c = g?.curve, p = g?.points, i = g?.inst;
      const all = G.geo.allPositions(g ?? {});
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let q = 0; q < all.length; q += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], all[q + a]); hi[a] = Math.max(hi[a], all[q + a]); }
      const r = (x) => Math.round(x * 1000) / 1000;
      return {
        verts: m ? m.pos.length / 3 : 0, faces: m ? m.fo.length - 1 : 0, edges: m ? m.edges.length / 2 : 0,
        curvePts: c ? c.pos.length / 3 : 0, points: p ? p.pos.length / 3 : 0, instances: i ? i.ref.length : 0,
        min: lo.map(r), max: hi.map(r), size: hi.map((h, a) => r(h - lo[a])),
      };
    },
  };
});
const GN = (fn, arg) => S((st, a) => { const { N, L, tree, run, stats } = window.__gn; return (0, eval)(a.f)(st, { N, L, tree, run, stats }, a.arg); }, { f: fn.toString(), arg });

// ================= Mesh to Volume → Volume to Mesh round trip (a 10mm cube should come back close to a 10mm box)
const roundTrip = await GN((st, { N, L, tree, run, stats }) => {
  const t = tree([N('cube', { Size: [10, 10, 10] }, 'c'), N('mesh_to_volume', { 'Voxel Size': 0.5 }, 'v'), N('volume_to_mesh', { Threshold: 0.4 }, 'm'), N('group_output', {}, 'o')],
    [L('c', 'Mesh', 'v', 'Mesh'), L('v', 'Volume', 'm', 'Volume'), L('m', 'Mesh', 'o', 'Geometry')]);
  const g = run(t).geo;
  return { s: stats(g), vol: g.mesh ? st.geonodes.meshVolume(g.mesh) : 0 };
});
ok(roundTrip.s.verts > 50 && roundTrip.s.faces > 50, `Mesh to Volume → Volume to Mesh produces a real surface mesh (${roundTrip.s.verts} verts, ${roundTrip.s.faces} faces)`);
ok(roundTrip.s.size.every((v) => v > 8 && v < 12), `round-tripped cube bounds stay close to the original 10mm box (${roundTrip.s.size})`);
ok(roundTrip.vol > 700 && roundTrip.vol < 1300, `round-tripped volume ≈ 1000mm³ (got ${roundTrip.vol.toFixed(1)})`);

// ================= Points to Volume: a single point with radius 3 should produce a near-spherical blob
const p2v = await GN((st, { N, L, tree, run, stats }) => {
  const t = tree([N('points', { Count: 1, Radius: 3 }, 'p'), N('points_to_volume', { 'Voxel Size': 0.4, Radius: 3 }, 'v'), N('volume_to_mesh', { Threshold: 0.4 }, 'm'), N('group_output', {}, 'o')],
    [L('p', 'Points', 'v', 'Points'), L('v', 'Volume', 'm', 'Volume'), L('m', 'Mesh', 'o', 'Geometry')]);
  const g = run(t).geo;
  return { s: stats(g), vol: g.mesh ? st.geonodes.meshVolume(g.mesh) : 0, sphere: (4 / 3) * Math.PI * 27 };
});
ok(p2v.s.verts > 20, `Points to Volume on one point → a real blob mesh (${p2v.s.verts} verts)`);
ok(p2v.vol > p2v.sphere * 0.5 && p2v.vol < p2v.sphere * 1.5, `volume ≈ a radius-3 sphere's ${p2v.sphere.toFixed(1)}mm³ (got ${p2v.vol.toFixed(1)})`);

// ================= Volume Cube: uniform density → Volume to Mesh gives back (close to) the box
const vcube = await GN((st, { N, L, tree, run, stats }) => {
  const t = tree([N('volume_cube', { Density: 1, Min: [-5, -5, -5], Max: [5, 5, 5], 'Resolution X': 24, 'Resolution Y': 24, 'Resolution Z': 24 }, 'v'), N('volume_to_mesh', { Threshold: 0.5 }, 'm'), N('group_output', {}, 'o')],
    [L('v', 'Volume', 'm', 'Volume'), L('m', 'Mesh', 'o', 'Geometry')]);
  const g = run(t).geo;
  return { s: stats(g) };
});
ok(vcube.s.verts > 50 && vcube.s.size.every((v) => v > 8 && v <= 10.5), `Volume Cube → uniform density box, bounds ≈10 (${vcube.s.size})`);

// ================= Distribute Points in Volume: random points land inside the cube's volume only
const dpv = await GN((st, { N, L, tree, run, stats }) => {
  const t = tree([N('cube', { Size: [10, 10, 10] }, 'c'), N('mesh_to_volume', { 'Voxel Size': 0.5 }, 'v'), N('distribute_points_in_volume', { Density: 0.05, Seed: 7, Threshold: 0.4 }, 'd'), N('group_output', {}, 'o')],
    [L('c', 'Mesh', 'v', 'Mesh'), L('v', 'Volume', 'd', 'Volume'), L('d', 'Points', 'o', 'Geometry')]);
  const g = run(t).geo;
  return { s: stats(g) };
});
ok(dpv.s.points > 10 && dpv.s.size.every((v) => v <= 10.6), `Distribute Points in Volume: ${dpv.s.points} points, all within the cube's bounds (${dpv.s.size})`);

// ================= Volume Info
const vinfo = await GN((st, { N, L, tree, run }) => {
  const t = tree([N('cube', { Size: [10, 10, 10] }, 'c'), N('mesh_to_volume', { 'Voxel Size': 0.5 }, 'v'), N('volume_info', {}, 'i'), N('store_named_attribute', { Name: 'vc' }, 's'), N('points', { Count: 1 }, 'p'), N('group_output', {}, 'o')],
    [L('c', 'Mesh', 'v', 'Mesh'), L('v', 'Volume', 'i', 'Volume'), L('p', 'Points', 's', 'Geometry'), L('i', 'Voxel Count', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')]);
  const g = run(t).geo;
  return { vc: g.points.attrs.get('vc').data[0] };
});
ok(vinfo.vc > 100, `Volume Info reports a real voxel count (${vinfo.vc})`);

// ================= the three new presets build and evaluate to real geometry
const presets = await GN((st, { run, stats }) => {
  const P = st.geonodes.PRESETS;
  const C = st.geonodes.fields.constF; // group-input overrides must be Fields, not raw JS values (modifierInputs() does the same wrapping for the real UI path)
  const cube = { mesh: st.geonodes.meshops.cubeG([10, 10, 10], 2, 2, 2) };
  const r1 = run(P.voxel_remesh.build(), cube, [], { 'Voxel Size': C('float', 0.5), Threshold: C('float', 0.08), Smoothing: C('int', 1) });
  const r2 = run(P.stairs.build(), null, [], { Count: C('int', 6), 'Step Width': C('vector', [10, 10, 2]), 'Step Depth': C('float', 10), 'Step Height': C('float', 2) });
  const r3 = run(P.fence_curve.build(), null, [], { Curve: { curve: st.geonodes.meshops.curveCircleG(32, 30) }, 'Post Spacing': C('float', 15), 'Post Height': C('float', 20), 'Post Radius': C('float', 1), 'Rail Radius': C('float', 0.6) });
  return { remesh: stats(r1.geo), stairs: stats(r2.geo), fence: stats(r3.geo) };
});
ok(presets.remesh.verts > 20 && presets.remesh.faces > 20, `Voxel Remesh preset evaluates to a real mesh (${presets.remesh.verts} verts, ${presets.remesh.faces} faces)`);
ok(presets.stairs.verts >= 8 * 6 && presets.stairs.size[2] > 10, `Stairs preset (repeat zone ×6) builds a real stepped mesh, height ${presets.stairs.size[2]}, ${presets.stairs.verts} verts`);
ok(presets.fence.verts > 0 && presets.fence.size[0] > 40, `Fence along Curve preset instances posts + a swept rail around the circle (${presets.fence.verts} verts, span ${presets.fence.size[0]})`);

// ================= UI: Volume category appears in the node editor's Add menu, presets list shows the new entries
await S((st) => { st.addPrimitive('cube'); });
await page.click('[data-testid=ptab-modifiers]');
await page.selectOption('[data-testid=add-modifier]', 'geonodes');
await page.waitForSelector('[data-testid=gn-mod-edit]');
await page.click('[data-testid=gn-mod-edit]');
await page.waitForSelector('[data-testid=gn-canvas]');
await page.click('[data-testid=gn-add]');
const menuHas = await page.$$eval('[data-testid^="gn-add-"]', (els) => els.map((e) => e.getAttribute('data-testid').slice(7)));
const wantVol = ['mesh_to_volume', 'points_to_volume', 'volume_cube', 'volume_to_mesh', 'distribute_points_in_volume', 'volume_info'];
ok(wantVol.every((k) => menuHas.includes(k)), `Add menu lists every new Volume node (${wantVol.filter((k) => !menuHas.includes(k)).join(',') || 'all present'})`);
await page.keyboard.press('Escape');
await shot(page, 'p72-volume-add-menu');

await finish(browser, problems);
