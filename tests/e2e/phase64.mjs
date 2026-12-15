// Phase 64: Geometry Nodes — field evaluation on domains, primitives, distribution, instancing,
// extrude, booleans, curves, repeat zones, node groups, the modifier (exposed inputs, stacking,
// apply, save / load), the spreadsheet, Viewer node and exports of the evaluated result.
import { readFileSync } from 'node:fs';
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(400);

// helpers living in the page: build a tree from nodes/links and run it
await S((st) => {
  const G = st.geonodes;
  let k = 0;
  window.__gn = {
    N: (type, values = {}, id) => ({ id: id ?? `n${k++}`, type, x: 0, y: 0, values }),
    L: (from, out, to, inn) => ({ from, out, to, in: inn }),
    tree: (nodes, links, inputs = [{ id: 'gi0', name: 'Geometry', type: 'geometry' }], outputs = [{ id: 'go0', name: 'Geometry', type: 'geometry' }], id = 'tmp') => ({ id, name: id, nodes, links, inputs, outputs }),
    env: (trees = []) => ({ trees: new Map(trees.map((t) => [t.id, t])), object: () => null, materialSlot: (r) => (r === 'matB' ? 1 : -1) }),
    // runs `tree`; output geometry (first output) + errors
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
        verts: m ? m.pos.length / 3 : 0, faces: m ? m.fo.length - 1 : 0, edges: m ? m.edges.length / 2 : 0, corners: m ? m.fv.length : 0,
        curvePts: c ? c.pos.length / 3 : 0, splines: c ? c.offsets.length - 1 : 0, points: p ? p.pos.length / 3 : 0, instances: i ? i.ref.length : 0,
        min: lo.map(r), max: hi.map(r), size: hi.map((h, a) => r(h - lo[a])),
      };
    },
  };
});
const GN = (fn, arg) => S((st, a) => { const { N, L, tree, run, stats } = window.__gn; return (0, eval)(a.f)(st, { N, L, tree, run, stats }, a.arg); }, { f: fn.toString(), arg });

// ================= primitives
const prims = await GN((st, { N, L, tree, run, stats }) => {
  const one = (type, values = {}, out = 'Mesh') => { const p = N(type, values, 'p'); const o = N('group_output', {}, 'o'); return stats(run(tree([p, o], [L('p', out, 'o', 'Geometry')])).geo); };
  return {
    grid: one('grid', { 'Vertices X': 10, 'Vertices Y': 10 }), cube: one('cube'), cube3: one('cube', { 'Vertices X': 3, 'Vertices Y': 3, 'Vertices Z': 3 }),
    uv: one('uv_sphere'), ico1: one('ico_sphere'), ico2: one('ico_sphere', { Subdivisions: 2 }), cyl: one('cylinder'), cone: one('cone'), line: one('mesh_line'), circle: one('mesh_circle'),
    cline: one('curve_line', {}, 'Curve'), ccircle: one('curve_circle', {}, 'Curve'),
  };
});
ok(prims.grid.verts === 100 && prims.grid.faces === 81 && prims.grid.edges === 180, `Grid 10×10 → 100 points, 81 faces, 180 edges (${prims.grid.verts}/${prims.grid.faces}/${prims.grid.edges})`);
ok(prims.cube.verts === 8 && prims.cube.faces === 6 && prims.cube.size.join() === '10,10,10', `Cube → 8 verts, 6 faces, size 10 (${JSON.stringify(prims.cube.size)})`);
ok(prims.cube3.verts === 26 && prims.cube3.faces === 24, `Cube with 3 vertices per side → 26 verts, 24 faces (${prims.cube3.verts}/${prims.cube3.faces})`);
ok(prims.uv.verts === 482 && prims.uv.faces === 512, `UV Sphere 32×16 → 482 verts, 512 faces (${prims.uv.verts}/${prims.uv.faces})`);
ok(prims.ico1.verts === 12 && prims.ico1.faces === 20 && prims.ico2.verts === 42 && prims.ico2.faces === 80, `Ico Sphere subdivisions 1 / 2 → 12 / 42 verts (${prims.ico1.verts}/${prims.ico2.verts})`);
ok(prims.cyl.verts === 64 && prims.cyl.faces === 34 && prims.cone.verts === 33 && prims.cone.faces === 33, `Cylinder 64 verts 34 faces, Cone 33 verts 33 faces (${prims.cyl.verts}/${prims.cyl.faces}, ${prims.cone.verts}/${prims.cone.faces})`);
ok(prims.line.verts === 10 && prims.line.edges === 9 && prims.line.size[2] === 9 && prims.circle.verts === 32 && prims.circle.edges === 32 && prims.circle.faces === 0, 'Mesh Line 10 verts / 9 edges along Z, Mesh Circle 32 verts / 32 edges');
ok(prims.cline.curvePts === 2 && prims.ccircle.curvePts === 32 && prims.ccircle.splines === 1, 'Curve Line has 2 points, Curve Circle 32 points in one spline');

// ================= fields: domains + interpolation
const fields = await GN((st, { N, L, tree, run }) => {
  // face index stored on faces, read on points (average of the 3 faces around each cube corner)
  const nodes = [N('cube', {}, 'c'), N('index', {}, 'i'), N('store_named_attribute', { data_type: 'Float', domain: 'Face', Name: 'fi' }, 's'),
    N('named_attribute', { data_type: 'Float', Name: 'fi' }, 'r'), N('store_named_attribute', { data_type: 'Float', domain: 'Point', Name: 'pv' }, 's2'),
    N('position', {}, 'p'), N('store_named_attribute', { data_type: 'Vector', domain: 'Face', Name: 'fc' }, 's3'), N('group_output', {}, 'o')];
  const links = [L('c', 'Mesh', 's', 'Geometry'), L('i', 'Index', 's', 'Value'), L('s', 'Geometry', 's2', 'Geometry'), L('r', 'Attribute', 's2', 'Value'),
    L('s2', 'Geometry', 's3', 'Geometry'), L('p', 'Position', 's3', 'Value'), L('s3', 'Geometry', 'o', 'Geometry')];
  const g = run(tree(nodes, links)).geo;
  const m = g.mesh;
  const fi = m.attrs.get('fi'), pv = m.attrs.get('pv'), fc = m.attrs.get('fc');
  // expected average for vertex 0
  const faces0 = [];
  for (let f = 0; f < m.fo.length - 1; f++) for (let c = m.fo[f]; c < m.fo[f + 1]; c++) if (m.fv[c] === 0) faces0.push(f);
  const exp = faces0.reduce((a, b) => a + b, 0) / faces0.length;
  // face centre of face 0
  let cx = 0, cy = 0, cz = 0;
  for (let c = m.fo[0]; c < m.fo[1]; c++) { cx += m.pos[m.fv[c] * 3]; cy += m.pos[m.fv[c] * 3 + 1]; cz += m.pos[m.fv[c] * 3 + 2]; }
  const n = m.fo[1] - m.fo[0];
  return { fiDomain: fi.domain, fiVals: Array.from(fi.data), pv0: pv.data[0], exp, pvDomain: pv.domain, fc0: Array.from(fc.data.slice(0, 3)), fcExp: [cx / n, cy / n, cz / n], faces0: faces0.length };
});
ok(fields.fiDomain === 'face' && fields.fiVals.join() === '0,1,2,3,4,5', 'Index evaluated on the Face domain gives 0…5');
ok(fields.pvDomain === 'point' && Math.abs(fields.pv0 - fields.exp) < 1e-5 && fields.faces0 === 3, `face attribute read on points = average of the 3 adjacent faces (${fields.pv0} vs ${fields.exp})`);
ok(fields.fc0.every((v, i) => Math.abs(v - fields.fcExp[i]) < 1e-5), `Position evaluated on faces = face centre (${fields.fc0})`);

// ================= math / utility nodes through fields on a grid
const util = await GN((st, { N, L, tree, run }) => {
  const nodes = [N('grid', { 'Vertices X': 11, 'Vertices Y': 2 }, 'g'), N('position', {}, 'p'), N('separate_xyz', {}, 'sx'),
    N('map_range', { 'From Min': -5, 'From Max': 5, 'To Min': 0, 'To Max': 10 }, 'mr'),
    N('math', { operation: 'Multiply', B: 2 }, 'mul'), N('clamp', { Min: 0, Max: 1 }, 'cl'),
    N('compare', { data_type: 'Float', operation: 'Greater Than', B: 0 }, 'cmp'), N('boolean_math', { operation: 'Not' }, 'not'),
    N('mix', { data_type: 'Float', Factor: 0.25, A: 0, B: 8 }, 'mix'), N('combine_xyz', { Y: 7 }, 'cxyz'), N('float_curve', { points: [[0, 0], [1, 1]] }, 'fc'),
    N('random_value', { data_type: 'Float', Min: 0, Max: 1, Seed: 3 }, 'rnd'), N('vector_math', { operation: 'Length' }, 'vlen'),
    N('store_named_attribute', { Name: 'mr', domain: 'Point' }, 's1'), N('store_named_attribute', { Name: 'mul', domain: 'Point' }, 's2'),
    N('store_named_attribute', { Name: 'cl', domain: 'Point' }, 's3'), N('store_named_attribute', { Name: 'not', domain: 'Point', data_type: 'Boolean' }, 's4'),
    N('store_named_attribute', { Name: 'mix', domain: 'Point' }, 's5'), N('store_named_attribute', { Name: 'vec', domain: 'Point', data_type: 'Vector' }, 's6'),
    N('store_named_attribute', { Name: 'rnd', domain: 'Point' }, 's7'), N('store_named_attribute', { Name: 'len', domain: 'Point' }, 's8'),
    N('store_named_attribute', { Name: 'fc', domain: 'Point' }, 's9'), N('group_output', {}, 'o')];
  const links = [L('p', 'Position', 'sx', 'Vector'), L('sx', 'X', 'mr', 'Value'), L('sx', 'X', 'mul', 'A'), L('sx', 'X', 'cl', 'Value'), L('sx', 'X', 'cmp', 'A'),
    L('cmp', 'Result', 'not', 'A'), L('sx', 'X', 'cxyz', 'X'), L('cxyz', 'Vector', 'vlen', 'A'), L('mr', 'Result', 'fc', 'Value'),
    L('g', 'Mesh', 's1', 'Geometry'), L('mr', 'Result', 's1', 'Value'), L('s1', 'Geometry', 's2', 'Geometry'), L('mul', 'Value', 's2', 'Value'),
    L('s2', 'Geometry', 's3', 'Geometry'), L('cl', 'Result', 's3', 'Value'), L('s3', 'Geometry', 's4', 'Geometry'), L('not', 'Boolean', 's4', 'Value'),
    L('s4', 'Geometry', 's5', 'Geometry'), L('mix', 'Result', 's5', 'Value'), L('s5', 'Geometry', 's6', 'Geometry'), L('cxyz', 'Vector', 's6', 'Value'),
    L('s6', 'Geometry', 's7', 'Geometry'), L('rnd', 'Value', 's7', 'Value'), L('s7', 'Geometry', 's8', 'Geometry'), L('vlen', 'Value', 's8', 'Value'),
    L('s8', 'Geometry', 's9', 'Geometry'), L('fc', 'Value', 's9', 'Value'), L('s9', 'Geometry', 'o', 'Geometry')];
  const m = run(tree(nodes, links)).geo.mesh;
  const A = (n) => Array.from(m.attrs.get(n).data).slice(0, 11).map((x) => Math.round(x * 1000) / 1000);
  const rnd = Array.from(m.attrs.get('rnd').data);
  return { x: Array.from({ length: 11 }, (_, i) => m.pos[i * 3]), mr: A('mr'), mul: A('mul'), cl: A('cl'), not: A('not'), mix: A('mix')[0], vec: Array.from(m.attrs.get('vec').data.slice(0, 3)), len: A('len'), fc: A('fc'), rndMin: Math.min(...rnd), rndMax: Math.max(...rnd), rndUnique: new Set(rnd).size };
});
ok(util.mr[0] === 0 && util.mr[10] === 10 && util.mr[5] === 5, `Map Range −5…5 → 0…10 (${util.mr})`);
ok(util.mul[0] === -10 && util.mul[10] === 10 && util.cl[0] === 0 && util.cl[10] === 1 && util.cl[6] === 1, 'Math Multiply ×2 and Clamp 0…1 per point');
ok(util.not[0] === 1 && util.not[10] === 0 && util.not[5] === 1, 'Compare (x > 0) → Boolean Math Not per point');
ok(util.mix === 2 && util.vec[0] === -5 && util.vec[1] === 7, `Mix 0.25 of 0…8 = 2, Combine XYZ (${util.vec})`);
ok(Math.abs(util.len[0] - Math.hypot(5, 7)) < 1e-3 && util.fc[10] === 1 && util.fc[0] === 0 && util.fc[1] === 1, `Vector Math Length, Float Curve clamps its 0…1 range (${util.fc.slice(0, 3)})`);
ok(util.rndMin >= 0 && util.rndMax <= 1 && util.rndUnique > 15, `Random Value per point in 0…1 (${util.rndUnique} distinct of 22)`);

// ================= distribute points
const dist = await GN((st, { N, L, tree, run, stats }) => {
  const mk = (seed, density, method = 'Random', extra = {}) => tree([N('grid', { 'Size X': 10, 'Size Y': 10, 'Vertices X': 5, 'Vertices Y': 5 }, 'g'), N('distribute_points', { distribute_method: method, Density: density, Seed: seed, ...extra }, 'd'), N('group_output', {}, 'o')],
    [L('g', 'Mesh', 'd', 'Mesh'), L('d', 'Points', 'o', 'Geometry')]);
  const a = run(mk(1, 2)).geo, b = run(mk(1, 2)).geo, c = run(mk(2, 2)).geo;
  const onCube = run(tree([N('cube', {}, 'c'), N('distribute_points', { Density: 1, Seed: 4 }, 'd'), N('group_output', {}, 'o')], [L('c', 'Mesh', 'd', 'Mesh'), L('d', 'Points', 'o', 'Geometry')])).geo;
  let maxDev = 0;
  for (let i = 0; i < onCube.points.pos.length; i += 3) { const m = Math.max(Math.abs(onCube.points.pos[i]), Math.abs(onCube.points.pos[i + 1]), Math.abs(onCube.points.pos[i + 2])); maxDev = Math.max(maxDev, Math.abs(m - 5)); }
  const pois = run(mk(3, 0, 'Poisson Disk', { 'Distance Min': 0.8, 'Density Max': 10 })).geo;
  let minD = Infinity;
  const P = pois.points.pos;
  for (let i = 0; i < P.length; i += 3) for (let j = i + 3; j < P.length; j += 3) minD = Math.min(minD, Math.hypot(P[i] - P[j], P[i + 1] - P[j + 1], P[i + 2] - P[j + 2]));
  const ids = a.points.attrs.get('id');
  return { a: stats(a), same: Array.from(a.points.pos).join() === Array.from(b.points.pos).join(), diff: Array.from(a.points.pos).join() !== Array.from(c.points.pos).join(), cube: stats(onCube), maxDev, pois: stats(pois), minD, hasId: !!ids };
});
ok(dist.a.points >= 160 && dist.a.points <= 240 && dist.a.max[2] === 0 && dist.a.min[2] === 0 && dist.a.max[0] <= 5 && dist.a.min[0] >= -5, `Distribute density 2 on a 10×10 grid → ${dist.a.points} points (expected ≈200), all on the plane`);
ok(dist.same && dist.diff && dist.hasId, 'same seed → identical points, another seed → different points; points get an id');
ok(dist.cube.points >= 500 && dist.cube.points <= 700 && dist.maxDev < 1e-4, `${dist.cube.points} points on a 10 mm cube (area 600) all lie on its surface (max deviation ${dist.maxDev.toExponential(1)})`);
ok(dist.pois.points > 40 && dist.minD >= 0.8 - 1e-6, `Poisson disk: ${dist.pois.points} points, minimum spacing ${dist.minD.toFixed(3)} ≥ 0.8`);

// ================= instance on points + realize
const inst = await GN((st, { N, L, tree, run, stats }) => {
  const base = (extra = [], links = [], scale) => tree([N('cube', { Size: [10, 10, 10] }, 'pts'), N('cube', { Size: [1, 1, 1] }, 'c'), N('instance_on_points', scale ? { Scale: scale } : {}, 'i'), N('realize_instances', {}, 'r'), N('group_output', {}, 'o'), ...extra],
    [L('pts', 'Mesh', 'i', 'Points'), L('c', 'Mesh', 'i', 'Instance'), L('i', 'Instances', 'r', 'Geometry'), L('r', 'Geometry', 'o', 'Geometry'), ...links]);
  const unreal = run(tree([N('cube', {}, 'pts'), N('cube', { Size: [1, 1, 1] }, 'c'), N('instance_on_points', {}, 'i'), N('group_output', {}, 'o')], [L('pts', 'Mesh', 'i', 'Points'), L('c', 'Mesh', 'i', 'Instance'), L('i', 'Instances', 'o', 'Geometry')])).geo;
  const r = stats(run(base()).geo);
  const big = stats(run(base([], [], [2, 2, 2])).geo);
  // align X to +Y: rotation Z = 90°
  const al = run(tree([N('align_euler_to_vector', { axis: 'X', Vector: [0, 1, 0] }, 'a'), N('grid', { 'Vertices X': 2, 'Vertices Y': 1 }, 'g'), N('store_named_attribute', { Name: 'rot', data_type: 'Vector' }, 's'), N('group_output', {}, 'o')],
    [L('g', 'Mesh', 's', 'Geometry'), L('a', 'Rotation', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')])).geo;
  return { unreal: stats(unreal), r, big, rot: Array.from(al.mesh.attrs.get('rot').data.slice(0, 3)) };
});
ok(inst.unreal.instances === 8 && inst.unreal.verts === 0, 'Instance on Points: 8 instances on the cube corners');
ok(inst.r.verts === 64 && inst.r.faces === 48 && inst.r.size.join() === '11,11,11', `Realize Instances → 8×8 = ${inst.r.verts} vertices, ${inst.r.faces} faces, bounds 11`);
ok(inst.big.size.join() === '12,12,12', `Scale field 2 → instance size 2 (bounds ${inst.big.size})`);
ok(Math.abs(inst.rot[2] - Math.PI / 2) < 1e-4 && Math.abs(inst.rot[0]) < 1e-4, `Align Euler to Vector X→+Y gives Z rotation 90° (${inst.rot.map((x) => x.toFixed(3))})`);

// ================= extrude
const ext = await GN((st, { N, L, tree, run, stats }) => {
  const top = tree([N('cube', {}, 'c'), N('normal', {}, 'n'), N('separate_xyz', {}, 'sx'), N('compare', { operation: 'Greater Than', B: 0.5 }, 'cmp'), N('extrude_mesh', { mode: 'Faces', 'Offset Scale': 1, Individual: false }, 'e'), N('group_output', {}, 'o')],
    [L('c', 'Mesh', 'e', 'Mesh'), L('n', 'Normal', 'sx', 'Vector'), L('sx', 'Z', 'cmp', 'A'), L('cmp', 'Result', 'e', 'Selection'), L('e', 'Mesh', 'o', 'Geometry')]);
  const all = tree([N('cube', {}, 'c'), N('extrude_mesh', { mode: 'Faces', Individual: true }, 'e'), N('group_output', {}, 'o')], [L('c', 'Mesh', 'e', 'Mesh'), L('e', 'Mesh', 'o', 'Geometry')]);
  const region = tree([N('cube', {}, 'c'), N('extrude_mesh', { mode: 'Faces', Individual: false, 'Offset Scale': 2 }, 'e'), N('group_output', {}, 'o')], [L('c', 'Mesh', 'e', 'Mesh'), L('e', 'Mesh', 'o', 'Geometry')]);
  const edges = tree([N('grid', { 'Vertices X': 2, 'Vertices Y': 2 }, 'g'), N('extrude_mesh', { mode: 'Edges', Offset: [0, 0, 3] }, 'e'), N('group_output', {}, 'o')], [L('g', 'Mesh', 'e', 'Mesh'), L('e', 'Mesh', 'o', 'Geometry')]);
  const verts = tree([N('grid', { 'Vertices X': 2, 'Vertices Y': 2 }, 'g'), N('extrude_mesh', { mode: 'Vertices', Offset: [0, 0, 1] }, 'e'), N('group_output', {}, 'o')], [L('g', 'Mesh', 'e', 'Mesh'), L('e', 'Mesh', 'o', 'Geometry')]);
  // Top output: scale the top faces of an individual extrude
  const topSel = tree([N('cube', {}, 'c'), N('extrude_mesh', { mode: 'Faces', Individual: true }, 'e'), N('store_named_attribute', { Name: 'top', domain: 'Face', data_type: 'Boolean' }, 's'), N('store_named_attribute', { Name: 'side', domain: 'Face', data_type: 'Boolean' }, 's2'), N('group_output', {}, 'o')],
    [L('c', 'Mesh', 'e', 'Mesh'), L('e', 'Mesh', 's', 'Geometry'), L('e', 'Top', 's', 'Value'), L('s', 'Geometry', 's2', 'Geometry'), L('e', 'Side', 's2', 'Value'), L('s2', 'Geometry', 'o', 'Geometry')]);
  const tg = run(topSel).geo.mesh;
  const sum = (n) => Array.from(tg.attrs.get(n).data).reduce((a, b) => a + b, 0);
  return { top: stats(run(top).geo), all: stats(run(all).geo), region: stats(run(region).geo), edges: stats(run(edges).geo), verts: stats(run(verts).geo), top6: sum('top'), side24: sum('side') };
});
ok(ext.top.size.join() === '10,10,11' && ext.top.max[2] === 6 && ext.top.verts === 12 && ext.top.faces === 10, `Extrude the top face (selection field) by 1 → bounds Z grows by 1 (${ext.top.size}), 12 verts / 10 faces`);
ok(ext.all.size.join() === '12,12,12' && ext.all.verts === 32 && ext.all.faces === 30, `Extrude all faces individually by 1 → bounds 12, 32 verts / 30 faces (${ext.all.verts}/${ext.all.faces})`);
ok(ext.region.size.join() === '11.333,11.333,11.333' && ext.region.verts === 8 && ext.region.faces === 6, `Region extrude of a closed cube moves every corner by the mean face offset (bounds ${ext.region.size}), no side faces`);
ok(ext.edges.faces === 5 && ext.edges.size[2] === 3 && ext.edges.verts === 8, `Extrude edges of a quad up by 3 → 4 side faces + 1 (${ext.edges.faces}), height 3`);
ok(ext.verts.verts === 8 && ext.verts.edges === 8 && ext.verts.size[2] === 1, 'Extrude vertices → 4 new vertices and edges');
ok(ext.top6 === 6 && ext.side24 === 24, `Extrude Top / Side outputs select the 6 moved and 24 new faces (${ext.top6}/${ext.side24})`);

// ================= delete / separate / merge / flip / scale / subdivide
const ops = await GN((st, { N, L, tree, run, stats }) => {
  const zsel = (type, values, out = 'Geometry', sock = 'Selection') => tree([N('uv_sphere', { Segments: 16, Rings: 8 }, 's'), N('position', {}, 'p'), N('separate_xyz', {}, 'sx'), N('compare', { operation: 'Greater Than', B: 0.001 }, 'cmp'), N(type, values, 'x'), N('group_output', {}, 'o')],
    [L('s', 'Mesh', 'x', 'Geometry'), L('p', 'Position', 'sx', 'Vector'), L('sx', 'Z', 'cmp', 'A'), L('cmp', 'Result', 'x', sock), L('x', out, 'o', 'Geometry')]);
  const del = stats(run(zsel('delete_geometry', { domain: 'Point' })).geo);
  const delF = stats(run(zsel('delete_geometry', { domain: 'Face', mode: 'Only Faces' })).geo);
  const sepA = stats(run(zsel('separate_geometry', { domain: 'Point' }, 'Selection')).geo);
  const sepB = stats(run(zsel('separate_geometry', { domain: 'Point' }, 'Inverted')).geo);
  const merge = stats(run(tree([N('grid', { 'Vertices X': 10, 'Vertices Y': 10 }, 'a'), N('grid', { 'Vertices X': 10, 'Vertices Y': 10 }, 'b'), N('join', {}, 'j'), N('merge_by_distance', { Distance: 0.01 }, 'm'), N('group_output', {}, 'o')],
    [L('a', 'Mesh', 'j', 'Geometry'), L('b', 'Mesh', 'j', 'Geometry'), L('j', 'Geometry', 'm', 'Geometry'), L('m', 'Geometry', 'o', 'Geometry')])).geo);
  const joined = stats(run(tree([N('grid', { 'Vertices X': 10, 'Vertices Y': 10 }, 'a'), N('grid', { 'Vertices X': 10, 'Vertices Y': 10 }, 'b'), N('join', {}, 'j'), N('group_output', {}, 'o')],
    [L('a', 'Mesh', 'j', 'Geometry'), L('b', 'Mesh', 'j', 'Geometry'), L('j', 'Geometry', 'o', 'Geometry')])).geo);
  const flipTree = tree([N('grid', { 'Vertices X': 2, 'Vertices Y': 2 }, 'g'), N('flip_faces', {}, 'f'), N('group_output', {}, 'o')], [L('g', 'Mesh', 'f', 'Mesh'), L('f', 'Mesh', 'o', 'Geometry')]);
  const fm = run(flipTree).geo.mesh;
  const nrm = st.geonodes.geo.faceNormals(fm);
  const scaled = run(tree([N('grid', { 'Vertices X': 3, 'Vertices Y': 3 }, 'g'), N('scale_elements', { Scale: 0.5 }, 's'), N('group_output', {}, 'o')], [L('g', 'Mesh', 's', 'Geometry'), L('s', 'Geometry', 'o', 'Geometry')])).geo.mesh;
  const area = (m) => Array.from(st.geonodes.geo.faceAreas(m)).reduce((a, b) => a + b, 0);
  const subd = stats(run(tree([N('cube', {}, 'c'), N('subdivision_surface', { Level: 1 }, 's'), N('group_output', {}, 'o')], [L('c', 'Mesh', 's', 'Mesh'), L('s', 'Mesh', 'o', 'Geometry')])).geo);
  const subd2 = stats(run(tree([N('cube', {}, 'c'), N('subdivide_mesh', { Level: 2 }, 's'), N('group_output', {}, 'o')], [L('c', 'Mesh', 's', 'Mesh'), L('s', 'Mesh', 'o', 'Geometry')])).geo);
  const sm = run(tree([N('cube', {}, 'c'), N('subdivision_surface', { Level: 1 }, 's'), N('group_output', {}, 'o')], [L('c', 'Mesh', 's', 'Mesh'), L('s', 'Mesh', 'o', 'Geometry')])).geo.mesh;
  let subdR = 0;
  for (let i = 0; i < sm.pos.length; i += 3) subdR = Math.max(subdR, Math.hypot(sm.pos[i], sm.pos[i + 1], sm.pos[i + 2]));
  return { subdR, del, delF, sepA, sepB, merge, joined, flipZ: nrm[2], scaledArea: area(scaled), subd, subd2 };
});
ok(ops.del.verts === 16 * 4 + 1 && ops.del.max[2] <= 0.001, `Delete Geometry (points with z > 0) keeps the lower half (${ops.del.verts} verts)`);
ok(ops.delF.verts === 114 && ops.delF.faces < 128, `Delete faces only keeps all vertices (${ops.delF.verts}) and drops faces (${ops.delF.faces})`);
ok(ops.sepA.verts === 49 && ops.sepB.verts === 65 && ops.sepA.min[2] > 0, `Separate Geometry splits into selection (${ops.sepA.verts}) and inverted (${ops.sepB.verts})`);
ok(ops.joined.verts === 200 && ops.merge.verts === 100 && ops.merge.faces === 81, `Join two grids → 200 verts; Merge by Distance → ${ops.merge.verts} verts, ${ops.merge.faces} faces`);
ok(Math.abs(ops.flipZ + 1) < 1e-6, `Flip Faces turns the grid normal to −Z (${ops.flipZ})`);
ok(Math.abs(ops.scaledArea - 25) < 1e-3, `Scale Elements 0.5 on a connected grid scales its area by ¼ (${ops.scaledArea.toFixed(3)})`);
ok(ops.subd.verts === 26 && ops.subd.faces === 24 && ops.subdR < 8.6 && ops.subd2.verts === 98 && ops.subd2.size[0] === 10, `Subdivision Surface (26 verts, corners pulled in to r=${ops.subdR.toFixed(2)}) / Subdivide Mesh level 2 (98 verts, keeps the box)`);

// ================= mesh boolean / hull / bounding box
const bool = await GN(async (st, { N, L, tree, run }) => {
  await st.geonodes.loadManifold();
  const vol = (g) => st.geonodes.meshVolume(g.mesh);
  const mk = (op) => tree([N('cube', {}, 'a'), N('cube', {}, 'b0'), N('transform', { Translation: [5, 0, 0] }, 'b'), N('mesh_boolean', { operation: op }, 'm'), N('group_output', {}, 'o')],
    [L('b0', 'Mesh', 'b', 'Geometry'), ...(op === 'Difference' ? [L('a', 'Mesh', 'm', 'Mesh 1')] : [L('a', 'Mesh', 'm', 'Mesh 2')]), L('b', 'Geometry', 'm', 'Mesh 2'), L('m', 'Mesh', 'o', 'Geometry')]);
  const hull = run(tree([N('uv_sphere', { Segments: 32, Rings: 16, Radius: 10 }, 's'), N('mesh_to_points', {}, 'p'), N('convex_hull', {}, 'h'), N('group_output', {}, 'o')],
    [L('s', 'Mesh', 'p', 'Mesh'), L('p', 'Points', 'h', 'Geometry'), L('h', 'Convex Hull', 'o', 'Geometry')])).geo;
  const bb = run(tree([N('uv_sphere', { Radius: 3 }, 's'), N('bounding_box', {}, 'b'), N('group_output', {}, 'o')], [L('s', 'Mesh', 'b', 'Geometry'), L('b', 'Bounding Box', 'o', 'Geometry')])).geo;
  return { diff: vol(run(mk('Difference')).geo), union: vol(run(mk('Union')).geo), inter: vol(run(mk('Intersect')).geo), hull: vol(hull), sphere: (4 / 3) * Math.PI * 1000, bb: vol(bb) };
});
ok(Math.abs(bool.diff - 500) < 0.01 && Math.abs(bool.union - 1500) < 0.01 && Math.abs(bool.inter - 500) < 0.01, `Mesh Boolean volumes: difference ${bool.diff.toFixed(2)} (500), union ${bool.union.toFixed(2)} (1500), intersect ${bool.inter.toFixed(2)} (500)`);
ok(bool.hull > bool.sphere * 0.95 && bool.hull < bool.sphere, `Convex Hull of the sphere points: volume ${bool.hull.toFixed(1)} just under the sphere's ${bool.sphere.toFixed(1)}`);
ok(Math.abs(bool.bb - 216) < 1e-3, `Bounding Box of a radius-3 sphere has volume 6³ = ${bool.bb.toFixed(2)}`);

// ================= curves
const curves = await GN((st, { N, L, tree, run, stats }) => {
  const sweep = (caps) => tree([N('curve_line', { End: [0, 0, 10] }, 'c'), N('resample_curve', { Count: 5 }, 'r'), N('curve_circle', { Resolution: 8, Radius: 2 }, 'p'), N('curve_to_mesh', { 'Fill Caps': caps }, 'm'), N('group_output', {}, 'o')],
    [L('c', 'Curve', 'r', 'Curve'), L('r', 'Curve', 'm', 'Curve'), L('p', 'Curve', 'm', 'Profile Curve'), L('m', 'Mesh', 'o', 'Geometry')]);
  const res = stats(run(tree([N('curve_circle', { Resolution: 4 }, 'c'), N('resample_curve', { Count: 20 }, 'r'), N('group_output', {}, 'o')], [L('c', 'Curve', 'r', 'Curve'), L('r', 'Curve', 'o', 'Geometry')])).geo);
  const m2c = stats(run(tree([N('cube', {}, 'c'), N('mesh_to_curve', {}, 'm'), N('group_output', {}, 'o')], [L('c', 'Mesh', 'm', 'Mesh'), L('m', 'Curve', 'o', 'Geometry')])).geo);
  const fillT = stats(run(tree([N('curve_circle', { Resolution: 32 }, 'c'), N('fill_curve', { mode: 'Triangles' }, 'f'), N('group_output', {}, 'o')], [L('c', 'Curve', 'f', 'Curve'), L('f', 'Mesh', 'o', 'Geometry')])).geo);
  const fillN = stats(run(tree([N('curve_circle', { Resolution: 32 }, 'c'), N('fill_curve', { mode: 'N-gons' }, 'f'), N('group_output', {}, 'o')], [L('c', 'Curve', 'f', 'Curve'), L('f', 'Mesh', 'o', 'Geometry')])).geo);
  const caps = run(sweep(true)).geo;
  const p2v = stats(run(tree([N('grid', { 'Vertices X': 4, 'Vertices Y': 4 }, 'g'), N('mesh_to_points', { mode: 'Faces' }, 'p'), N('points_to_vertices', {}, 'v'), N('group_output', {}, 'o')], [L('g', 'Mesh', 'p', 'Mesh'), L('p', 'Points', 'v', 'Points'), L('v', 'Mesh', 'o', 'Geometry')])).geo);
  const param = run(tree([N('curve_line', { End: [0, 0, 10] }, 'c'), N('resample_curve', { Count: 11 }, 'r'), N('spline_parameter', {}, 'sp'), N('store_named_attribute', { Name: 'f' }, 's'), N('group_output', {}, 'o')],
    [L('c', 'Curve', 'r', 'Curve'), L('r', 'Curve', 's', 'Geometry'), L('sp', 'Factor', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')])).geo;
  return { sweep: stats(run(sweep(false)).geo), caps: stats(caps), capsVol: st.geonodes.meshVolume(caps.mesh), res, m2c, fillT, fillN, p2v, f: Array.from(param.curve.attrs.get('f').data).map((x) => Math.round(x * 100) / 100) };
});
ok(curves.sweep.verts === 40 && curves.sweep.faces === 32 && curves.sweep.size[2] === 10 && curves.caps.faces === 34, `Curve to Mesh: 5 points × 8 profile points = ${curves.sweep.verts} verts, ${curves.sweep.faces} faces; Fill Caps adds 2`);
ok(curves.capsVol > 0 && Math.abs(curves.capsVol - 10 * 8 * 0.5 * 4 * Math.sin(Math.PI / 4)) < 0.05, `capped pipe is closed: volume ${curves.capsVol.toFixed(2)} = octagon area × 10`);
ok(curves.res.curvePts === 20 && curves.m2c.splines >= 1 && curves.m2c.curvePts >= 12, `Resample Curve → 20 points; Mesh to Curve on the cube edges → ${curves.m2c.splines} splines`);
ok(curves.fillT.faces === 30 && curves.fillN.faces === 1, `Fill Curve: 30 triangles / 1 n-gon for a 32-point circle (${curves.fillT.faces}/${curves.fillN.faces})`);
ok(curves.p2v.verts === 9 && curves.p2v.faces === 0, 'Mesh to Points (faces) → Points to Vertices gives 9 loose vertices');
ok(curves.f[0] === 0 && curves.f[5] === 0.5 && curves.f[10] === 1, `Spline Parameter factor 0…1 along the curve (${curves.f.slice(0, 3)}…)`);

// ================= set position + noise determinism
const noise = await GN((st, { N, L, tree, run }) => {
  const mk = (scale, seedOff) => tree([N('grid', { 'Size X': 10, 'Size Y': 10, 'Vertices X': 20, 'Vertices Y': 20 }, 'g'), N('position', {}, 'p'), N('vector_math', { operation: 'Add', B: seedOff }, 'add'), N('noise_texture', { Scale: scale }, 'n'), N('combine_xyz', {}, 'cz'), N('set_position', {}, 's'), N('group_output', {}, 'o')],
    [L('g', 'Mesh', 's', 'Geometry'), L('p', 'Position', 'add', 'A'), L('add', 'Vector', 'n', 'Vector'), L('n', 'Fac', 'cz', 'Z'), L('cz', 'Vector', 's', 'Offset'), L('s', 'Geometry', 'o', 'Geometry')]);
  const z = (g) => Array.from(g.mesh.pos).filter((_, i) => i % 3 === 2);
  const a = z(run(mk(0.3, [0, 0, 0])).geo), b = z(run(mk(0.3, [0, 0, 0])).geo), c = z(run(mk(0.3, [17, 3, 0])).geo);
  return { same: a.join() === b.join(), diff: a.join() !== c.join(), spread: Math.max(...a) - Math.min(...a), mean: a.reduce((x, y) => x + y, 0) / a.length };
});
ok(noise.same && noise.diff && noise.spread > 0.2 && noise.mean > 0.3 && noise.mean < 0.7, `Set Position with Noise Texture: deterministic for the same input, different with another offset (spread ${noise.spread.toFixed(3)}, mean ${noise.mean.toFixed(3)})`);

// ================= repeat zone
const rep = await GN((st, { N, L, tree, run, stats }) => {
  const mk = (n) => tree([N('cube', {}, 'c'), N('repeat_in', { pair: 'ro', Iterations: n }, 'ri'), N('transform', { Translation: [2, 0, 0] }, 't'), N('repeat_out', { pair: 'ri', items: [{ name: 'Geometry', type: 'geometry' }] }, 'ro'), N('group_output', {}, 'o')],
    [L('c', 'Mesh', 'ri', 'Geometry'), L('ri', 'Geometry', 't', 'Geometry'), L('t', 'Geometry', 'ro', 'Geometry'), L('ro', 'Geometry', 'o', 'Geometry')]);
  // extrude the top face each iteration, scaling with the iteration index (state item + Iteration output)
  const ext = (n) => tree([N('cube', {}, 'c'), N('repeat_in', { pair: 'ro', Iterations: n }, 'ri'), N('normal', {}, 'nm'), N('separate_xyz', {}, 'sx'), N('compare', { B: 0.5 }, 'cmp'),
    N('extrude_mesh', { Individual: false }, 'e'), N('math', { operation: 'Add', B: 1 }, 'it'), N('repeat_out', { pair: 'ri', items: [{ name: 'Geometry', type: 'geometry' }, { name: 'Sum', type: 'float' }] }, 'ro'),
    N('math', { operation: 'Add' }, 'acc'), N('store_named_attribute', { Name: 'sum', domain: 'Point' }, 'st'), N('group_output', {}, 'o')],
    [L('c', 'Mesh', 'ri', 'Geometry'), L('ri', 'Geometry', 'e', 'Mesh'), L('nm', 'Normal', 'sx', 'Vector'), L('sx', 'Z', 'cmp', 'A'), L('cmp', 'Result', 'e', 'Selection'),
      L('e', 'Mesh', 'ro', 'Geometry'), L('ri', 'Iteration', 'it', 'A'), L('ri', 'Sum', 'acc', 'A'), L('it', 'Value', 'acc', 'B'), L('acc', 'Value', 'ro', 'Sum'),
      L('ro', 'Geometry', 'st', 'Geometry'), L('ro', 'Sum', 'st', 'Value'), L('st', 'Geometry', 'o', 'Geometry')]);
  const e4 = run(ext(4)).geo;
  return { r0: stats(run(mk(0)).geo), r5: stats(run(mk(5)).geo), e4: stats(e4), sum: e4.mesh.attrs.get('sum').data[0] };
});
ok(rep.r0.min[0] === -5 && rep.r5.min[0] === 5 && rep.r5.max[0] === 15, `Repeat Zone: 0 iterations leaves the cube, 5 × translate 2 moves it by 10 (min x ${rep.r5.min[0]})`);
ok(rep.e4.size[2] === 14 && rep.e4.verts === 8 + 4 * 4 && rep.e4.faces === 6 + 4 * 4, `Repeat Zone extruding the top 4 times → height 14, ${rep.e4.verts} verts, ${rep.e4.faces} faces`);
ok(rep.sum === 1 + 2 + 3 + 4, `extra float state item accumulates Iteration+1 over 4 iterations (${rep.sum})`);


// ================================================================ added nodes: dual mesh, triangulate, fillet, trim, sampling, raycast, textures ...
const added = await GN((st, { N, L, tree, run, stats }) => {
  const out = {};
  const chain = (nodes, links, outId = 'o', outSock = 'Geometry') => run(tree([...nodes, N('group_output', {}, 'o')], [...links, L(outId === 'o' ? nodes[nodes.length - 1].id : outId, outSock, 'o', 'Geometry')]));
  const pts1 = (extra = {}) => N('points', { Count: 1, ...extra }, 'pts');
  // Dual Mesh
  const dual = (prim, vals, keep) => { const g = run(tree([N(prim, vals, 'a'), N('dual_mesh', { 'Keep Boundaries': keep }, 'd'), N('group_output', {}, 'o')], [L('a', 'Mesh', 'd', 'Mesh'), L('d', 'Dual Mesh', 'o', 'Geometry')])).geo; const s = stats(g); let ok = true; if (g.mesh) for (let f = 0; f < g.mesh.fo.length - 1; f++) if (g.mesh.fo[f + 1] - g.mesh.fo[f] < 3) ok = false; return { ...s, ok }; };
  out.dualCube = dual('cube', {}, false);
  out.dualIco = dual('ico_sphere', { Subdivisions: 1 }, false);
  out.dualGrid = dual('grid', { 'Vertices X': 3, 'Vertices Y': 3 }, false);
  out.dualGridKeep = dual('grid', { 'Vertices X': 3, 'Vertices Y': 3 }, true);
  // dual faces face outwards (ico sphere): normal · position > 0
  { const g = run(tree([N('ico_sphere', { Subdivisions: 1 }, 'a'), N('dual_mesh', {}, 'd'), N('group_output', {}, 'o')], [L('a', 'Mesh', 'd', 'Mesh'), L('d', 'Dual Mesh', 'o', 'Geometry')])).geo.mesh;
    let good = 0; const nf = g.fo.length - 1;
    for (let f = 0; f < nf; f++) { const a = g.fv[g.fo[f]] * 3, b = g.fv[g.fo[f] + 1] * 3, c = g.fv[g.fo[f] + 2] * 3; const e1 = [0, 1, 2].map((k) => g.pos[b + k] - g.pos[a + k]), e2 = [0, 1, 2].map((k) => g.pos[c + k] - g.pos[a + k]); const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]; if (n[0] * g.pos[a] + n[1] * g.pos[a + 1] + n[2] * g.pos[a + 2] > 0) good++; }
    out.dualOut = `${good}/${nf}`; }
  // Triangulate
  { const g = run(tree([N('cylinder', {}, 'a'), N('triangulate', {}, 't'), N('group_output', {}, 'o')], [L('a', 'Mesh', 't', 'Mesh'), L('t', 'Mesh', 'o', 'Geometry')])).geo.mesh;
    let all3 = true; for (let f = 0; f < g.fo.length - 1; f++) if (g.fo[f + 1] - g.fo[f] !== 3) all3 = false;
    out.tri = { faces: g.fo.length - 1, verts: g.pos.length / 3, all3 }; }
  // Fillet Curve: square (4 points, radius 10) with radius 2, 3 arc points
  out.fillet = stats(run(tree([N('curve_circle', { Resolution: 4, Radius: 10 }, 'c'), N('curve_fillet', { Count: 3, Radius: 2 }, 'f'), N('group_output', {}, 'o')], [L('c', 'Curve', 'f', 'Curve'), L('f', 'Curve', 'o', 'Geometry')])).geo);
  // Trim Curve
  const trim = (vals, mode = 'Factor', curve = 'curve_line') => { const g = run(tree([N(curve, curve === 'curve_line' ? { End: [0, 0, 10] } : { Resolution: 4, Radius: 10 }, 'c'), N('curve_trim', { mode, ...vals }, 't'), N('group_output', {}, 'o')], [L('c', 'Curve', 't', 'Curve'), L('t', 'Curve', 'o', 'Geometry')])).geo; return { ...stats(g), cyc: g.curve ? g.curve.cyclic[0] : -1 }; };
  out.trimF = trim({ Start: 0.25, End: 0.75 });
  out.trimL = trim({ Start: 2, End: 7 }, 'Length');
  out.trimC = trim({ Start: 0, End: 0.5 }, 'Factor', 'curve_circle');
  // Reverse, cyclic, length
  out.rev = run(tree([N('curve_line', { End: [0, 0, 10] }, 'c'), N('reverse_curve', {}, 'r'), N('group_output', {}, 'o')], [L('c', 'Curve', 'r', 'Curve'), L('r', 'Curve', 'o', 'Geometry')])).geo.curve.pos[2];
  out.cyc = run(tree([N('curve_line', { End: [0, 0, 10] }, 'c'), N('set_spline_cyclic', { Cyclic: true }, 'r'), N('group_output', {}, 'o')], [L('c', 'Curve', 'r', 'Geometry'), L('r', 'Geometry', 'o', 'Geometry')])).geo.curve.cyclic[0];
  out.len = run(tree([pts1(), N('curve_line', { End: [0, 3, 4] }, 'c'), N('curve_length', {}, 'l'), N('store_named_attribute', { Name: 'len' }, 's'), N('group_output', {}, 'o')],
    [L('c', 'Curve', 'l', 'Curve'), L('pts', 'Points', 's', 'Geometry'), L('l', 'Length', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')])).geo.points.attrs.get('len').data[0];
  // Curve to Points + tangent
  { const g = run(tree([N('curve_line', { End: [0, 0, 10] }, 'c'), N('curve_to_points', { Count: 6 }, 'p'), N('store_named_attribute', { Name: 'tg', data_type: 'Vector' }, 's'), N('group_output', {}, 'o')],
      [L('c', 'Curve', 'p', 'Curve'), L('p', 'Points', 's', 'Geometry'), L('p', 'Tangent', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')])).geo.points;
    out.c2p = { n: g.pos.length / 3, z: Array.from(g.pos).filter((_, i) => i % 3 === 2).map((v) => Math.round(v * 100) / 100), tg: Array.from(g.attrs.get('tg').data.slice(0, 3)).map((v) => Math.round(v * 100) / 100) }; }
  // Sample Index: all points read cube vertex 5; and a varying index
  { const cube = run(tree([N('cube', {}, 'a'), N('group_output', {}, 'o')], [L('a', 'Mesh', 'o', 'Geometry')])).geo.mesh;
    const g = run(tree([N('points', { Count: 3 }, 'p'), N('cube', {}, 'c'), N('position', {}, 'pos'), N('sample_index', { data_type: 'Vector', domain: 'Point' }, 'si'), N('store_named_attribute', { Name: 'v', data_type: 'Vector' }, 's'), N('index', {}, 'i'), N('sample_index', { data_type: 'Vector', domain: 'Point' }, 'si2'), N('store_named_attribute', { Name: 'w', data_type: 'Vector' }, 's2'), N('group_output', {}, 'o')],
      [L('c', 'Mesh', 'si', 'Geometry'), L('pos', 'Position', 'si', 'Value'), L('p', 'Points', 's', 'Geometry'), L('si', 'Value', 's', 'Value'),
        L('c', 'Mesh', 'si2', 'Geometry'), L('pos', 'Position', 'si2', 'Value'), L('i', 'Index', 'si2', 'Index'), L('s', 'Geometry', 's2', 'Geometry'), L('si2', 'Value', 's2', 'Value'), L('s2', 'Geometry', 'o', 'Geometry')]));
    const pts = g.geo.points;
    const vv = (nm) => Array.from(pts.attrs.get(nm).data);
    // si Index defaults to 0 (constant): all points read vertex 0
    out.sidx = { v0: vv('v').slice(0, 3).join() === Array.from(cube.pos.slice(0, 3)).join() && vv('v').slice(6, 9).join() === Array.from(cube.pos.slice(0, 3)).join(), w: [0, 1, 2].every((k) => vv('w').slice(k * 3, k * 3 + 3).join() === Array.from(cube.pos.slice(k * 3, k * 3 + 3)).join()) }; }
  // Sample Nearest (vertex + face) at a position above the top of the cube
  { const cube = run(tree([N('cube', {}, 'a'), N('group_output', {}, 'o')], [L('a', 'Mesh', 'o', 'Geometry')])).geo.mesh;
    const near = (domain, p) => { const g = run(tree([N('points', { Count: 1 }, 'pt'), N('vector', { Vector: p }, 'v'), N('cube', {}, 'c'), N('sample_nearest', { domain }, 'sn'), N('store_named_attribute', { Name: 'n', data_type: 'Integer' }, 's'), N('group_output', {}, 'o')],
      [L('v', 'Vector', 'sn', 'Sample Position'), L('c', 'Mesh', 'sn', 'Geometry'), L('pt', 'Points', 's', 'Geometry'), L('sn', 'Index', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')])).geo.points; return g.attrs.get('n').data[0]; };
    const vi = near('Point', [4.9, 4.8, 4.7]);
    out.nearV = [cube.pos[vi * 3], cube.pos[vi * 3 + 1], cube.pos[vi * 3 + 2]].join();
    const fi = near('Face', [0.1, 0.2, 30]);
    let cz = 0; for (let c = cube.fo[fi]; c < cube.fo[fi + 1]; c++) cz += cube.pos[cube.fv[c] * 3 + 2]; out.nearFz = cz / (cube.fo[fi + 1] - cube.fo[fi]);
    const ei = near('Edge', [0, 0, 5.2]); out.nearE = [cube.pos[cube.edges[ei * 2] * 3 + 2], cube.pos[cube.edges[ei * 2 + 1] * 3 + 2]].join(); }
  // Raycast down onto the cube from above
  { const ray = (dir, p = [1, 2, 20]) => { const g = run(tree([N('points', { Count: 1 }, 'pt'), N('vector', { Vector: p }, 'v'), N('vector', { Vector: dir }, 'd'), N('cube', {}, 'c'), N('raycast', {}, 'r'),
        N('store_named_attribute', { Name: 'hit', data_type: 'Boolean' }, 's1'), N('store_named_attribute', { Name: 'hp', data_type: 'Vector' }, 's2'), N('store_named_attribute', { Name: 'hn', data_type: 'Vector' }, 's3'), N('store_named_attribute', { Name: 'hd' }, 's4'), N('set_position', {}, 'sp'), N('group_output', {}, 'o')],
        [L('c', 'Mesh', 'r', 'Target Geometry'), L('v', 'Vector', 'r', 'Source Position'), L('d', 'Vector', 'r', 'Ray Direction'), L('pt', 'Points', 's1', 'Geometry'), L('r', 'Is Hit', 's1', 'Value'), L('s1', 'Geometry', 's2', 'Geometry'), L('r', 'Hit Position', 's2', 'Value'),
          L('s2', 'Geometry', 's3', 'Geometry'), L('r', 'Hit Normal', 's3', 'Value'), L('s3', 'Geometry', 's4', 'Geometry'), L('r', 'Hit Distance', 's4', 'Value'), L('s4', 'Geometry', 'o', 'Geometry')])).geo.points.attrs;
      const r = (n) => Array.from(g.get(n).data).map((x) => Math.round(x * 1000) / 1000); return { hit: r('hit')[0], hp: r('hp'), hn: r('hn'), hd: r('hd')[0] }; };
    out.rayDown = ray([0, 0, -1]); out.rayUp = ray([0, 0, 1]); out.rayShort = ray([0, 0, -1]); }
  // Set Material / Material Index
  { const sm = (mat, sel) => { const nodes = [N('cube', {}, 'c'), N('index', {}, 'i'), N('compare', { data_type: 'Integer', operation: 'Greater Than', B: 2 }, 'cmp'), N('set_material', { Material: mat }, 'm'), N('material_index', {}, 'mi'), N('store_named_attribute', { Name: 'mi2', domain: 'Face', data_type: 'Integer' }, 's'), N('group_output', {}, 'o')];
      const links = [L('c', 'Mesh', 'm', 'Geometry'), L('m', 'Geometry', 's', 'Geometry'), L('mi', 'Material Index', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')];
      if (sel) links.push(L('i', 'Index', 'cmp', 'A'), L('cmp', 'Result', 'm', 'Selection'));
      const r = run(tree(nodes, links)); return { mi: r.geo.mesh ? Array.from(r.geo.mesh.attrs.get('material_index')?.data ?? []).join() : '', mi2: r.geo.mesh ? Array.from(r.geo.mesh.attrs.get('mi2')?.data ?? []).join() : '', errs: [...r.r.errors.values()].join('|') }; };
    out.mat = sm('matB', true); out.matMissing = sm('nope', false); }
  // Voronoi + Gradient textures
  { const g = run(tree([N('grid', { 'Vertices X': 30, 'Vertices Y': 30, 'Size X': 6, 'Size Y': 6 }, 'g'), N('voronoi_texture', { Scale: 2 }, 'v1'), N('voronoi_texture', { Scale: 2, feature: 'F2' }, 'v2'), N('voronoi_texture', { Scale: 2, feature: 'Distance to Edge' }, 'v3'),
      N('store_named_attribute', { Name: 'f1' }, 's1'), N('store_named_attribute', { Name: 'f2' }, 's2'), N('store_named_attribute', { Name: 'ed' }, 's3'), N('group_output', {}, 'o')],
      [L('g', 'Mesh', 's1', 'Geometry'), L('v1', 'Distance', 's1', 'Value'), L('s1', 'Geometry', 's2', 'Geometry'), L('v2', 'Distance', 's2', 'Value'), L('s2', 'Geometry', 's3', 'Geometry'), L('v3', 'Distance', 's3', 'Value'), L('s3', 'Geometry', 'o', 'Geometry')])).geo.mesh.attrs;
    const f1 = Array.from(g.get('f1').data), f2 = Array.from(g.get('f2').data), ed = Array.from(g.get('ed').data);
    const mean = f1.reduce((a, b) => a + b, 0) / f1.length;
    out.vor = { n: f1.length, order: f1.every((v, i) => v <= f2[i] + 1e-6 && v >= 0 && ed[i] >= -1e-6), mean: Math.round(mean * 100) / 100, spread: Math.max(...f1) - Math.min(...f1) > 0.3 };
    const g2 = run(tree([N('grid', { 'Vertices X': 30, 'Vertices Y': 30, 'Size X': 6, 'Size Y': 6 }, 'g'), N('voronoi_texture', { Scale: 2 }, 'v1'), N('store_named_attribute', { Name: 'f1' }, 's1'), N('group_output', {}, 'o')], [L('g', 'Mesh', 's1', 'Geometry'), L('v1', 'Distance', 's1', 'Value'), L('s1', 'Geometry', 'o', 'Geometry')])).geo.mesh.attrs.get('f1').data;
    out.vorSame = Array.from(g2).join() === f1.join(); }
  { const grad = (type, p) => { const g = run(tree([N('points', { Count: 1 }, 'pt'), N('vector', { Vector: p }, 'v'), N('gradient_texture', { type }, 'gt'), N('store_named_attribute', { Name: 'f' }, 's'), N('group_output', {}, 'o')],
      [L('v', 'Vector', 'gt', 'Vector'), L('pt', 'Points', 's', 'Geometry'), L('gt', 'Fac', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')])).geo.points.attrs.get('f').data[0]; return Math.round(g * 1000) / 1000; };
    out.grad = [grad('Linear', [0.3, 0, 0]), grad('Linear', [2, 0, 0]), grad('Quadratic', [0.5, 0, 0]), grad('Easing', [0.5, 0, 0]), grad('Diagonal', [0.4, 0.8, 0]), grad('Spherical', [0.25, 0, 0]), grad('Radial', [0, 1, 0])]; }
  // Rotate / Scale Instances
  { const inst = (mid) => { const nodes = [N('points', { Count: 1 }, 'pt'), N('cube', { Size: [2, 1, 1] }, 'c'), N('instance_on_points', {}, 'iop'), ...mid.nodes, N('realize_instances', {}, 'ri'), N('group_output', {}, 'o')];
      return stats(run(tree(nodes, [L('pt', 'Points', 'iop', 'Points'), L('c', 'Mesh', 'iop', 'Instance'), ...mid.links, L('ri', 'Geometry', 'o', 'Geometry')])).geo); };
    out.rot = inst({ nodes: [N('rotate_instances', { Rotation: [0, 0, Math.PI / 2] }, 'r')], links: [L('iop', 'Instances', 'r', 'Instances'), L('r', 'Instances', 'ri', 'Geometry')] });
    out.rotG = inst({ nodes: [N('rotate_instances', { Rotation: [0, 0, Math.PI / 2], 'Pivot Point': [5, 0, 0], 'Local Space': false }, 'r')], links: [L('iop', 'Instances', 'r', 'Instances'), L('r', 'Instances', 'ri', 'Geometry')] });
    out.scl = inst({ nodes: [N('scale_instances', { Scale: [1, 3, 1] }, 'r')], links: [L('iop', 'Instances', 'r', 'Instances'), L('r', 'Instances', 'ri', 'Geometry')] }); }
  // Vector Rotate, Float to Integer
  { const vr = (mode, vals, v = [1, 0, 0]) => { const g = run(tree([N('points', { Count: 1 }, 'pt'), N('vector', { Vector: v }, 'v'), N('vector_rotate', { mode, ...vals }, 'vr'), N('store_named_attribute', { Name: 'r', data_type: 'Vector' }, 's'), N('group_output', {}, 'o')],
      [L('v', 'Vector', 'vr', 'Vector'), L('pt', 'Points', 's', 'Geometry'), L('vr', 'Vector', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')])).geo.points.attrs.get('r').data; return Array.from(g).map((x) => Math.round(x * 1000) / 1000).join(); };
    out.vrot = [vr('Z Axis', { Angle: Math.PI / 2 }), vr('Axis Angle', { Axis: [1, 0, 0], Angle: Math.PI / 2 }, [0, 1, 0]), vr('Euler', { Rotation: [0, 0, Math.PI] }), vr('Z Axis', { Angle: Math.PI / 2, Center: [1, 1, 0] })];
    const fi = (mode, v) => run(tree([N('points', { Count: 1 }, 'pt'), N('float_to_int', { mode, Float: v }, 'f'), N('store_named_attribute', { Name: 'i', data_type: 'Integer' }, 's'), N('group_output', {}, 'o')],
      [L('pt', 'Points', 's', 'Geometry'), L('f', 'Integer', 's', 'Value'), L('s', 'Geometry', 'o', 'Geometry')])).geo.points.attrs.get('i').data[0];
    out.f2i = [fi('Round', 2.5), fi('Floor', -1.5), fi('Ceiling', 1.2), fi('Truncate', -1.7)]; }
  { const cp = (type, vals) => stats(run(tree([N(type, vals, 'c'), N('group_output', {}, 'o')], [L('c', 'Curve', 'o', 'Geometry')])).geo);
    out.arc = cp('curve_arc', { Resolution: 5, Radius: 2, 'Sweep Angle': Math.PI }); out.quad = cp('curve_quadrilateral', { Width: 4, Height: 2 }); out.star = cp('curve_star', { Points: 5, 'Inner Radius': 1, 'Outer Radius': 3 }); }
  return out;
});
ok(added.arc.curvePts === 5 && Math.abs(added.arc.min[0] + 2) < 1e-3 && Math.abs(added.arc.max[1] - 2) < 1e-3 && added.quad.size.join() === '4,2,0' && added.quad.curvePts === 4 && added.star.curvePts === 10 && Math.abs(added.star.max[0] - 3) < 1e-3, `Arc (5 points on a half circle), Quadrilateral 4×2, Star (10 points, outer radius 3)`);
ok(added.dualCube.verts === 6 && added.dualCube.faces === 8 && added.dualCube.edges === 12 && added.dualCube.ok, `Dual Mesh of a cube is an octahedron (6 verts, 8 faces, 12 edges: ${added.dualCube.verts}/${added.dualCube.faces}/${added.dualCube.edges})`);
ok(added.dualIco.verts === 20 && added.dualIco.faces === 12 && added.dualIco.corners === 60 && added.dualOut === '12/12', `Dual Mesh of an icosahedron is a dodecahedron (20 verts, 12 pentagons, faces outward ${added.dualOut})`);
ok(added.dualGrid.faces === 1 && added.dualGrid.corners === 4 && added.dualGridKeep.faces === 9, `Dual Mesh of an open 3×3 grid: only the inner vertex becomes a face, Keep Boundaries keeps all 9 (${added.dualGrid.faces} / ${added.dualGridKeep.faces})`);
ok(added.tri.all3 && added.tri.faces === 124 && added.tri.verts === 64, `Triangulate cylinder: 32 quads + 2 × 32-gon → ${added.tri.faces} triangles on the same ${added.tri.verts} vertices`);
ok(added.fillet.curvePts === 20 && Math.abs(added.fillet.max[0] - 9.172) < 0.01 && Math.abs(added.fillet.min[0] + 9.172) < 0.01, `Fillet Curve: square → 4 arcs of 5 points; radius 2 pulls the corner in to ±9.172 (${added.fillet.curvePts} points, x max ${added.fillet.max[0]})`);
ok(added.trimF.curvePts === 2 && added.trimF.min[2] === 2.5 && added.trimF.max[2] === 7.5, `Trim Curve factor 0.25–0.75 of a 10 m line → z 2.5…7.5 (${added.trimF.min[2]}…${added.trimF.max[2]})`);
ok(added.trimL.min[2] === 2 && added.trimL.max[2] === 7, `Trim Curve by length 2…7 → z 2…7 (${added.trimL.min[2]}…${added.trimL.max[2]})`);
ok(added.trimC.cyc === 0 && added.trimC.curvePts >= 3, `Trimming a cyclic curve opens it (cyclic=${added.trimC.cyc}, ${added.trimC.curvePts} points)`);
ok(added.rev === 10 && added.cyc === 1 && Math.abs(added.len - 5) < 1e-4, `Reverse Curve starts at z=10, Set Spline Cyclic sets the flag, Curve Length of a 3-4-5 line = ${added.len}`);
ok(added.c2p.n === 6 && added.c2p.z.join() === '0,2,4,6,8,10' && added.c2p.tg.join() === '0,0,1', `Curve to Points (count 6): z ${added.c2p.z}, tangent ${added.c2p.tg}`);
ok(added.sidx.v0 && added.sidx.w, 'Sample Index reads a fixed index for every element and a per-element Index field');
ok(added.nearV === '5,5,5' && added.nearFz === 5 && added.nearE === '5,5', `Sample Nearest: vertex (${added.nearV}), face (top face z ${added.nearFz}), edge (${added.nearE})`);
ok(added.rayDown.hit === 1 && added.rayDown.hp.join() === '1,2,5' && added.rayDown.hn.join() === '0,0,1' && added.rayDown.hd === 15, `Raycast down onto the cube: hit (${added.rayDown.hp}) normal (${added.rayDown.hn}) distance ${added.rayDown.hd}`);
ok(added.rayUp.hit === 0 && added.rayUp.hd === 0, 'Raycast away from the cube misses');
ok(added.mat.mi === '0,0,0,1,1,1' && added.mat.mi2 === '0,0,0,1,1,1' && !added.mat.errs, `Set Material (selection index > 2) writes slot 1; Material Index reads it back (${added.mat.mi})`);
ok(/not one of this object/.test(added.matMissing.errs), `Set Material with an unassigned material reports a node error (${added.matMissing.errs})`);
ok(added.vor.n === 900 && added.vor.order && added.vor.spread && added.vor.mean > 0.3 && added.vor.mean < 0.9 && added.vorSame, `Voronoi: F1 ≤ F2, edge distance ≥ 0, deterministic, mean F1 ${added.vor.mean}`);
ok(added.grad.join() === '0.3,1,0.25,0.5,0.6,0.75,0.75', `Gradient Texture Linear/clamp/Quadratic/Easing/Diagonal/Spherical/Radial (${added.grad})`);
ok(added.rot.size.join() === '1,2,1' && added.scl.size.join() === '2,3,1', `Rotate Instances 90° turns a 2×1×1 box into 1×2×1, Scale Instances ×3 on Y gives 2×3×1 (${added.rot.size} / ${added.scl.size})`);
ok(Math.abs(added.rotG.min[0] - 4.5) < 1e-3 && Math.abs(added.rotG.max[1] - -4) < 1e-3, `Rotate Instances in global space about pivot (5,0,0): box centre → (5,-5,0) (x ${added.rotG.min[0]}…${added.rotG.max[0]}, y max ${added.rotG.max[1]})`);
ok(added.vrot.join('|') === '0,1,0|0,0,1|-1,0,0|2,1,0' && added.f2i.join() === '3,-2,2,-1', `Vector Rotate (${added.vrot.join(' ; ')}) and Float to Integer (${added.f2i})`);

// ================================================================ the modifier in the Studio (UI)
const evalStats = (id) => S(async (st, id) => {
  const s = st.useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === (id ?? s.active));
  const m = await st.evaluatedMesh(o, s.doc);
  let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < m.v.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], m.v[i + a]); hi[a] = Math.max(hi[a], m.v[i + a]); }
  const r = (x) => Math.round(x * 1000) / 1000;
  const corners = (() => { let c = 0; for (let i = 0; i < m.v.length; i += 3) if ([0, 1, 2].every((a) => m.v[i + a] === lo[a] || m.v[i + a] === hi[a])) c++; return c; })();
  return { corners, verts: m.v.length / 3, faces: m.fo.length - 1, tris: st.poly.triangulate(m).tris.length / 3, min: lo.map(r), max: hi.map(r) };
}, id);
await S((st) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [], geoTrees: [] }, selected: [], active: null, past: [] }); st.addPrimitive('cube'); });
const cubeId = await S((st) => st.useStudio.getState().active);
await page.click('[data-testid=ptab-modifiers]');
await page.selectOption('[data-testid=add-modifier]', 'geonodes');
await page.waitForSelector('[data-testid=gn-modifier]');
ok(await page.isVisible('[data-testid=gn-mod-edit]'), 'Geometry Nodes modifier added; its panel offers New');
await page.click('[data-testid=gn-mod-edit]');
await page.waitForSelector('[data-testid=gn-canvas]');
let tr = await S((st) => { const s = st.useStudio.getState(); const md = s.doc.objects[0].modifiers[0]; return { tree: s.doc.geoTrees.find((t) => t.id === md.params.tree), md }; });
ok(tr.tree && tr.tree.nodes.length === 2 && tr.tree.links.length === 1 && (await page.$$('[data-gnode=group_input]')).length === 1 && (await page.$$('[data-gnode=group_output]')).length === 1, 'New tree: Group Input → Group Output, shown in the Geometry Node editor');
let es = await evalStats();
ok(es.verts === 8 && es.faces === 6, 'pass-through tree keeps the cube');
// add Set Position from the Add menu and wire it by dragging
await page.click('[data-testid=gn-add]');
await page.click('[data-testid=gn-add-set_position]');
tr = await S((st) => { const s = st.useStudio.getState(); return s.doc.geoTrees[0]; });
const ids = { gi: tr.nodes.find((n) => n.type === 'group_input').id, go: tr.nodes.find((n) => n.type === 'group_output').id, sp: tr.nodes.find((n) => n.type === 'set_position').id };
// spread the nodes out so sockets do not overlap
await S((st, ids) => { const G = st.geonodes; const t = G.getTree(st.useStudio.getState().doc.geoTrees[0].id); G.updateTree({ ...t, nodes: t.nodes.map((n) => ({ ...n, x: n.id === ids.gi ? 0 : n.id === ids.sp ? 260 : 560, y: 30 })) }, 'layout'); }, ids);
await page.waitForTimeout(150);
const drag = async (fromSel, toSel) => {
  const a = await page.locator(fromSel).boundingBox(), b = await page.locator(toSel).boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(120);
};
await drag(`[data-gsock-out="${ids.gi}|Geometry"]`, `[data-gsock-in="${ids.sp}|Geometry"]`);
await drag(`[data-gsock-out="${ids.sp}|Geometry"]`, `[data-gsock-in="${ids.go}|Geometry"]`);
tr = await S((st) => st.useStudio.getState().doc.geoTrees[0]);
ok(tr.links.length === 2 && tr.links.some((l) => l.from === ids.sp && l.to === ids.go) && (await page.$$('[data-glink]')).length === 2, `dragging wires links Group Input → Set Position → Group Output (old link replaced) ${JSON.stringify(tr.links)}`);
await page.fill(`[data-gval="${ids.sp}:Offset:2"]`, '3');
await page.waitForTimeout(150);
es = await evalStats();
ok(es.min[2] === -7 && es.max[2] === 13, `Offset Z = 3 typed on the node moves the evaluated cube up by 3 (z ${es.min[2]}…${es.max[2]})`);
const viewMeshZ = () => S((st, id) => { const m = st.view.meshes.get(id); m.geometry.computeBoundingBox(); return Math.round(m.geometry.boundingBox.min.z * 1000) / 1000; }, cubeId);
ok(await viewMeshZ() === -7, 'the viewport shows the evaluated result live');
// cycle guard
ok(await S((st, ids) => st.geonodes.geoMakesCycle(st.useStudio.getState().doc.geoTrees[0], ids.go, ids.sp) && st.geonodes.geoMakesCycle(st.useStudio.getState().doc.geoTrees[0], ids.sp, ids.sp), ids), 'links that would make a loop are refused');
// expose the Offset as a modifier input: drag from Group Input's empty socket
await drag(`[data-gsock-out="${ids.gi}|__new"]`, `[data-gsock-in="${ids.sp}|Offset"]`);
tr = await S((st) => st.useStudio.getState().doc.geoTrees[0]);
ok(tr.inputs.some((i) => i.name === 'Offset' && i.type === 'vector') && tr.links.some((l) => l.from === ids.gi && l.out === 'Offset'), 'linking from the empty Group Input socket adds an "Offset" vector input');
await page.waitForSelector('[data-testid="gn-in-Offset-2"]');
ok(await page.inputValue('[data-testid="gn-in-Offset-2"]') === '3', 'the exposed input appears on the modifier panel with the node\'s value as default');
await page.fill('[data-testid="gn-in-Offset-2"]', '5');
await page.waitForTimeout(150);
es = await evalStats();
ok(es.min[2] === -5 && await viewMeshZ() === -5, `editing the exposed input on the modifier panel re-evaluates (z min ${es.min[2]})`);
// interface panel lists it
await page.click('[data-testid=gn-iface]');
ok(await page.isVisible('[data-gn-iface="inputs:Offset"]'), 'Interface panel lists the tree inputs');
await page.click('[data-testid=gn-iface]');

// ================= spreadsheet
await page.click('[data-testid="gn-sheet-dom-mesh:point"]');
ok(await page.getAttribute('[data-testid=gn-sheet-table]', 'data-rows') === '8' && (await page.getAttribute('[data-testid=gn-sheet-table]', 'data-columns')).startsWith('position,normal'), 'Spreadsheet: 8 vertices with position and normal columns');
const counts = await page.$$eval('[data-testid^="gn-sheet-dom-mesh"]', (els) => els.map((e) => `${e.getAttribute('data-testid').split(':')[1]}=${e.getAttribute('data-count')}`).join(' '));
ok(counts === 'point=8 edge=12 face=6 corner=24', `Spreadsheet domains with counts (${counts})`);
const firstZ = await page.$eval('[data-testid=gn-sheet-table] tbody tr td:nth-child(2)', (e) => e.textContent);
ok(firstZ.trim().split(/\s+/)[2] === '-5.000', `position column shows evaluated values (${firstZ.trim()})`);

// ================= stacking with other modifiers, viewer, groups
await S((st) => st.addModifier('subsurf'));
await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects[0]; st.updateModifier(o.id, o.modifiers[1].id, { params: { levels: 1 } }); });
es = await evalStats();
ok(es.faces === 24 && es.verts === 26 && es.corners === 0 && es.min[2] === -5, `stacks with Subdivision Surface after it (24 faces, ${es.verts} verts, ${es.corners} sharp corners left, z min ${es.min[2]})`);
// a Viewer node on the Group Input geometry with the Index as value
await S((st, ids) => {
  const G = st.geonodes; const t = st.useStudio.getState().doc.geoTrees[0];
  const v = { id: 'viewer1', type: 'viewer', x: 260, y: 260, values: {} }, ix = { id: 'idx1', type: 'index', x: 0, y: 300, values: {} };
  G.updateTree({ ...t, nodes: [...t.nodes, v, ix], links: [...t.links, { from: ids.sp, out: 'Geometry', to: 'viewer1', in: 'Geometry' }, { from: 'idx1', out: 'Index', to: 'viewer1', in: 'Value' }] }, 'viewer');
}, ids);
await page.waitForSelector('[data-gviewer-toggle=viewer1]');
await page.locator('[data-gviewer-toggle=viewer1]').dispatchEvent('pointerdown');
await page.waitForTimeout(200);
await page.selectOption('[data-testid=gn-sheet-source]', 'viewer');
await page.click('[data-testid="gn-sheet-dom-mesh:face"]');
ok((await page.getAttribute('[data-testid=gn-sheet-table]', 'data-columns')).endsWith('Viewer') && await page.getAttribute('[data-testid=gn-sheet-table]', 'data-rows') === '6', 'Viewer node (eye toggle) shows its geometry and value in the spreadsheet (6 faces)');
const viewerVals = await page.$$eval('[data-testid=gn-sheet-table] tbody tr', (rows) => rows.map((r) => r.lastElementChild.textContent).join(','));
ok(viewerVals.split(',').map(Number).join() === '0,1,2,3,4,5', `Viewer value (Index on faces) = ${viewerVals}`);
ok(await S((st, id) => { const r = st.geonodes.geoRecordsOf(id).find((x) => x.viewer); return !!r && r.viewer.geo.mesh.pos.length === 24; }, cubeId), 'viewer geometry recorded for the viewport overlay');
await page.selectOption('[data-testid=gn-sheet-source]', 'output');
await shot(page, 'p64-editor');

// make a node group from Set Position + an extra Math node via shift-click + the Group button
const before = await evalStats();
await S((st, ids) => { const G = st.geonodes; const t = st.useStudio.getState().doc.geoTrees[0]; G.updateTree({ ...t, nodes: t.nodes.filter((n) => n.type !== 'viewer' && n.type !== 'index') , links: t.links.filter((l) => l.to !== 'viewer1') }, 'rm viewer'); }, ids);
await page.waitForTimeout(300);
{ const bb = await page.locator(`[data-gnode-header="${ids.sp}"]`).boundingBox();
  await page.mouse.click(bb.x + 20, bb.y + 8); await page.waitForTimeout(150);   // plain click selects only this node
  ok(await page.$eval(`[data-gnode-id="${ids.sp}"] rect`, (e) => e.getAttribute('stroke')) === '#ffb35c', 'clicking a node header selects it');
  await page.keyboard.down('Shift'); await page.mouse.click(bb.x + 20, bb.y + 8); await page.keyboard.up('Shift'); await page.waitForTimeout(150);
  ok(await page.isDisabled('[data-testid=gn-make-group]'), 'shift-click toggles the node out of the selection');
  await page.keyboard.down('Shift'); await page.mouse.click(bb.x + 20, bb.y + 8); await page.keyboard.up('Shift'); await page.waitForTimeout(150); }
await page.click('[data-testid=gn-make-group]');
const grouped = await S((st) => { const s = st.useStudio.getState(); const root = s.doc.geoTrees[0]; const g = s.doc.geoTrees[1]; return { rootTypes: root.nodes.map((n) => n.type).sort(), group: g && { types: g.nodes.map((n) => n.type).sort(), inputs: g.inputs.map((i) => `${i.name}:${i.type}`), outputs: g.outputs.map((i) => `${i.name}:${i.type}`) }, gid: g?.id }; });
ok(grouped.group && grouped.rootTypes.join() === 'group,group_input,group_output' && grouped.group.types.join() === 'group_input,group_output,set_position', `Make Group: Set Position moved into a new group (${grouped.group?.types})`);
ok(grouped.group.inputs.join() === 'Geometry:geometry,Offset:vector' && grouped.group.outputs.join() === 'Geometry:geometry', `group interface from the cut links (${grouped.group.inputs} → ${grouped.group.outputs})`);
const after = await evalStats();
ok(JSON.stringify(after) === JSON.stringify(before), 'grouped tree evaluates identically');
// enter the group (Edit group), check the breadcrumb, go back
await page.locator('[data-gnode=group] [data-gnode-header]').dispatchEvent('pointerdown');
await page.click('[data-testid=gn-enter]');
ok(await page.inputValue('[data-testid=gn-tree]') === grouped.gid && (await page.$$('[data-gnode=set_position]')).length === 1, 'Edit group shows the group\'s inside');
await page.fill(`[data-gval="${ids.sp}:Offset:0"]`, '0').catch(() => {});
await page.click('[data-testid=gn-exit]');
ok((await page.$$('[data-gnode=group]')).length === 1, 'Parent returns to the modifier tree');
// reuse the group in another object's tree
const reuse = await S(async (st, gid) => {
  const G = st.geonodes;
  st.addPrimitive('cube');
  const s = st.useStudio.getState();
  const o2 = s.doc.objects[s.doc.objects.length - 1];
  const md = G.addGeoModifier(o2.id);
  let t = G.getTree(md.params.tree);
  const gi = t.nodes.find((n) => n.type === 'group_input').id, go = t.nodes.find((n) => n.type === 'group_output').id;
  t = { ...t, nodes: [...t.nodes, { id: 'grp', type: 'group', x: 200, y: 0, values: { tree: gid, Offset: [0, 0, 5] } }], links: [{ from: gi, out: 'Geometry', to: 'grp', in: 'Geometry' }, { from: 'grp', out: 'Geometry', to: go, in: 'Geometry' }] };
  G.updateTree(t, 'reuse');
  const s2 = st.useStudio.getState();
  const a = await st.evaluatedMesh({ ...s2.doc.objects[0], modifiers: [s2.doc.objects[0].modifiers[0]] }, s2.doc);
  const b = await st.evaluatedMesh(s2.doc.objects[s2.doc.objects.length - 1], s2.doc);
  return { same: Array.from(a.v).join() === Array.from(b.v).join() && a.fv.join() === b.fv.join(), nv: b.v.length / 3, zmin: Math.min(...Array.from(b.v).filter((_, i) => i % 3 === 2)) };
}, grouped.gid);
ok(reuse.same && reuse.zmin === -5, `the same group used in a second object's tree gives identical results (z min ${reuse.zmin})`);
// Ungroup restores a plain Set Position
const ungrouped = await S((st) => { const G = st.geonodes; const s = st.useStudio.getState(); const t = s.doc.geoTrees[0]; const gn = t.nodes.find((n) => n.type === 'group'); const r = G.ungroup(t, gn.id, new Map(s.doc.geoTrees.map((x) => [x.id, x]))); return r.nodes.map((n) => n.type).sort().join() + '|' + r.links.length; });
ok(ungrouped === 'group_input,group_output,set_position|3', `Ungroup puts the nodes back (${ungrouped})`);

// ================= save / load keeps the trees
const saved = await S(async (st) => {
  const s = st.useStudio.getState();
  const text = st.serializeDoc(s.doc);
  const d = st.parseDoc(text);
  const a = await st.evaluatedMesh(s.doc.objects[0], s.doc);
  const b = await st.evaluatedMesh(d.objects[0], d);
  return { trees: d.geoTrees.length, same: Array.from(a.v).join() === Array.from(b.v).join(), hasGroup: d.geoTrees.some((t) => t.nodes.some((n) => n.type === 'set_position')) };
});
ok(saved.trees === 3 && saved.same && saved.hasGroup, 'scene file round trip keeps all 3 trees (root, group, second object) and evaluates the same mesh');

// ================= exports / render / send to Model use the evaluated geometry
await S((st, id) => { const s = st.useStudio.getState(); st.useStudio.setState({ doc: { ...s.doc, objects: s.doc.objects.filter((o) => o.id === id) }, selected: [id], active: id }); }, cubeId);
es = await evalStats(cubeId);
const [stl] = await Promise.all([page.waitForEvent('download', { predicate: (d) => d.suggestedFilename().endsWith('.stl') }), S((st) => st.exportStl())]);
const stlBuf = readFileSync(await stl.path());
ok(stlBuf.readUInt32LE(80) === es.tris && es.tris === 48, `exported STL has the evaluated triangle count (${stlBuf.readUInt32LE(80)} = ${es.tris})`);
const [obj] = await Promise.all([page.waitForEvent('download', { predicate: (d) => d.suggestedFilename().endsWith('.obj') }), S((st) => st.exportObj())]);
const objText = readFileSync(await obj.path(), 'utf8');
ok(objText.split('\n').filter((l) => l.startsWith('f ')).length === es.faces && objText.split('\n').filter((l) => l.startsWith('v ')).length === es.verts, `exported OBJ has the evaluated ${es.verts} vertices / ${es.faces} faces`);
const glbTris = await S(async (st) => { const buf = await st.buildGlb(); const dv = new DataView(buf); const len = dv.getUint32(12, true); const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, len))); const prim = json.meshes[0].primitives[0]; return prim.indices !== undefined ? json.accessors[prim.indices].count / 3 : json.accessors[prim.attributes.POSITION].count / 3; });
ok(glbTris === es.tris, `GLB holds the evaluated ${glbTris} triangles`);
const renderTris = await S(async (st) => { const s = st.useStudio.getState(); const b = await st.buildRenderScene(s.doc); let n = 0; b.scene.traverse((x) => { if (x.isMesh && x.name === s.doc.objects[0].name) n = x.geometry.getAttribute('position').count / 3; }); b.dispose(); return n; });
ok(renderTris === es.tris, `render scene uses the evaluated mesh (${renderTris} triangles)`);
await S((st) => st.sendToModel('model'));
await page.waitForTimeout(300);
const modelTris = await page.evaluate(() => { const o = window.__meshStudio.scene.getState().objects.at(-1); return o.faceColors.length; });
ok(modelTris === es.tris, `Send to Model carries the evaluated ${modelTris} triangles`);
await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');

// ================= apply (bake)
await page.click('[data-testid=ptab-modifiers]');
await page.locator('[data-testid=modifier-geonodes] button', { hasText: 'Apply' }).click();
await page.waitForTimeout(200);
const applied = await S((st) => { const o = st.useStudio.getState().doc.objects[0]; return { mods: o.modifiers.map((m) => m.type).join(), zmin: Math.min(...Array.from(o.mesh.v).filter((_, i) => i % 3 === 2)), nv: o.mesh.v.length / 3 }; });
ok(applied.mods === 'subsurf' && applied.zmin === -5 && applied.nv === 8, `Apply bakes the node result into the mesh (z min ${applied.zmin}, Subdivision left in the stack)`);

// ================= added nodes in the editor: Add menu lists them, Set Material picks one of the object's slots
await S((st) => { const s = st.useStudio.getState(); const o = s.doc.objects[0]; const m = { ...s.doc.materials[0], id: 'mat-second', name: 'Second' }; st.useStudio.setState({ doc: { ...s.doc, materials: [...s.doc.materials, m], objects: s.doc.objects.map((x) => (x.id === o.id ? { ...x, materials: [x.materials[0], 'mat-second'] } : x)) } }); });
await page.selectOption('[data-testid=add-modifier]', 'geonodes');
await page.waitForSelector('[data-testid=gn-mod-edit]');
await page.click('[data-testid=gn-mod-edit]');
await page.waitForSelector('[data-testid=gn-canvas]');
await page.click('[data-testid=gn-add]');
const menuHas = await page.$$eval('[data-testid^="gn-add-"]', (els) => els.map((e) => e.getAttribute('data-testid').slice(7)));
const want = ['dual_mesh', 'triangulate', 'curve_fillet', 'curve_trim', 'curve_to_points', 'sample_index', 'sample_nearest', 'raycast', 'set_material', 'material_index', 'voronoi_texture', 'gradient_texture', 'rotate_instances', 'scale_instances', 'vector_rotate'];
ok(want.every((k) => menuHas.includes(k)), `Add menu lists the added nodes (${want.filter((k) => !menuHas.includes(k)).join(',') || 'all present'})`);
await page.click('[data-testid=gn-add-set_material]');
const smId = await S((st) => st.useStudio.getState().doc.geoTrees.at(-1).nodes.find((n) => n.type === 'set_material').id);
const opts = await page.$$eval(`[data-gval="${smId}:Material"] option`, (o) => o.map((x) => x.textContent));
ok(opts.length === 3 && opts.includes('Second'), `Set Material offers the object's slots (${opts.join(' / ')})`);
await page.selectOption(`[data-gval="${smId}:Material"]`, 'mat-second');
await S((st, id) => { const G = st.geonodes; const t = st.useStudio.getState().doc.geoTrees.at(-1); const gi = t.nodes.find((n) => n.type === 'group_input').id, go = t.nodes.find((n) => n.type === 'group_output').id;
  G.updateTree({ ...t, links: [{ from: gi, out: 'Geometry', to: id, in: 'Geometry' }, { from: id, out: 'Geometry', to: go, in: 'Geometry' }] }, 'wire'); }, smId);
const slots = await S(async (st) => { const s = st.useStudio.getState(); const o = s.doc.objects[0]; const m = await st.evaluatedMesh(o, s.doc); return Array.from(m.fm ?? []).join(); });
ok(slots.split(',').length >= 6 && slots.split(',').every((v) => v === '1'), `Set Material through the UI assigns slot 1 to every face (${slots})`);
await shot(page, 'p64-added-nodes');

await finish(browser, problems);
