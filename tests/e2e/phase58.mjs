// Phase 58: CAM workspace — setup (stock / origin / machines), tool library + feeds & speeds, 2.5D and 3D
// operations, toolpath preview, playback + material-removal simulation with collision checks, time estimate,
// G-code posts (GRBL / LinuxCNC / Marlin / Fanuc) and SVG / DXF output of laser paths.
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4173/';
const { browser, page, problems } = await launch(BASE_URL);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ---------------------------------------------------------------- UI: CAM is its own top-level workspace
await page.click('[data-workspace="cam"]');
await page.waitForSelector('[data-testid="cam-workspace"]', { timeout: 60000 });
ok(true, 'CAM is reachable as its own top-level workspace tab (next to Model / Studio / CAD / Slice)');
ok(await page.isVisible('[data-testid="cam-canvas"] canvas, [data-testid="cam-workspace"] canvas'), 'CAM workspace opens with its own 3D view');
await page.evaluate(async () => { window.__cam = await window.__meshStudio.cam(); });

/** Loads a CSG test part into CAM (manifold-built, like a real watertight model). */
const loadPart = (spec, name) => page.evaluate(async ({ spec, name }) => {
  const c = window.__cam;
  const { positions, volume } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name, positions });
  await c.settled();
  const p = c.useCam.getState().part;
  return { volume, holes: p.info.holes, min: p.info.min, max: p.info.max, err: p.info.partError };
}, { spec, name });
/** Replaces the job's operations with the given ones (by type + patch) and waits for the toolpaths. */
const setOps = (list) => page.evaluate(async (list) => {
  const c = window.__cam;
  c.setDoc((d) => ({ ...d, ops: [] }));
  const ids = list.map(([type, patch]) => c.addOp(type, patch ?? {}));
  await c.settled();
  const s = c.useCam.getState();
  return ids.map((id) => { const r = s.results[id]; return { id, error: r?.error ?? null, warnings: r?.warnings ?? [], n: r?.kind.length ?? 0 }; });
}, list);
const toolId = (num) => page.evaluate((num) => window.__cam.useCam.getState().doc.tools.find((t) => t.number === num).id, num);
const pathOf = (id) => page.evaluate((id) => { const r = window.__cam.useCam.getState().results[id]; return { pts: Array.from(r.pts), kind: Array.from(r.kind), power: r.power ? Array.from(r.power) : null, loops: r.loops ?? null, cycles: r.cycles ?? null }; }, id);
const gcode = (ids, machine) => page.evaluate(({ ids, machine }) => window.__cam.gcodeFor(ids ?? undefined, machine), { ids: ids ?? null, machine });
const patch = (fn, arg) => page.evaluate(async ({ fn, arg }) => { const c = window.__cam; new Function('c', 'arg', fn)(c, arg); await c.settled(); }, { fn: `(${fn})(c, arg)`, arg });

/** Parses G-code into absolute moves (modal G0/G1, X/Y/Z, F). */
function parse(text) {
  const moves = [];
  let g = 0, x = 0, y = 0, z = 0, f = 0;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*/, '').replace(/^N\d+\s*/, '').trim();
    if (!line) continue;
    const gm = line.match(/\bG0?([0-3])\b(?!\d)/);
    if (gm && /^G0?[01]\b|\sG0?[01]\b/.test(line)) g = Number(gm[1]);
    const val = (k) => { const m = line.match(new RegExp(`${k}(-?[\\d.]+)`)); return m ? Number(m[1]) : null; };
    if (/\bG(8[0-9]|7[0-9])\b/.test(line) || /^G4\b|^G04\b/.test(line)) continue;
    const nx = val('X'), ny = val('Y'), nz = val('Z'), nf = val('F');
    if (nf !== null) f = nf;
    if (nx === null && ny === null && nz === null) continue;
    if (/^(G28|G91|G43|T\d)/.test(line)) continue;
    const p = { g, x0: x, y0: y, z0: z, x: nx ?? x, y: ny ?? y, z: nz ?? z, f };
    x = p.x; y = p.y; z = p.z;
    moves.push(p);
  }
  return moves;
}
const minZ = (text) => Math.min(...parse(text).map((m) => m.z));

// ---------------------------------------------------------------- setup: stock + origin + machines
const pocketPart = [
  { op: 'add', kind: 'box', at: [0, 0, 0], size: [60, 50, 10] },
  { op: 'sub', kind: 'box', at: [10, 10, 5], size: [40, 30, 6] },
];
let P = await loadPart(pocketPart, 'Pocket block');
ok(!P.err && near(P.max[0] - P.min[0], 60, 1e-4) && near(P.max[2], 10, 1e-4), `part loaded (60 × 50 × 10, watertight: ${!P.err})`);
let txt = await page.textContent('[data-testid="cam-stock-size"]');
ok(/64\.00 × 54\.00 × 11\.00/.test(txt), `box stock = model bounds + offsets (2 side, 1 top): ${txt}`);
await patch((c) => c.patchStock({ kind: 'cylinder', offXY: 1 }));
const cyl = await page.evaluate(() => { const s = window.__cam.useCam.getState().stock; return { r: s.r, kind: s.kind, cx: s.cx, cy: s.cy }; });
ok(cyl.kind === 'cylinder' && near(cyl.r, Math.hypot(60, 50) / 2 + 1, 1e-6) && near(cyl.cx, 30, 1e-6), `cylinder stock fits the part (r = ${cyl.r.toFixed(3)})`);
await patch((c) => c.patchStock({ kind: 'box', offXY: 2, offTop: 0, offBottom: 0 }));
for (const [o, want] of [['center-top', [30, 25, 10]], ['corner-bottom', [-2, -2, 0]], ['corner-top', [-2, -2, 10]]]) {
  await patch((c, o) => c.patchSetup({ origin: o }), o);
  const org = await page.evaluate(() => window.__cam.useCam.getState().stock.origin);
  ok(org.every((v, i) => near(v, want[i], 1e-6)), `work origin "${o}" → (${org.join(', ')})`);
}
const machines = await page.evaluate(() => window.__cam.useCam.getState().doc.machines.map((m) => m.post));
ok(['grbl', 'linuxcnc', 'marlin', 'fanuc'].every((p) => machines.includes(p)), `machine profiles: ${machines.join(', ')}`);

// ---------------------------------------------------------------- tool library + feeds & speeds
const fs = await page.evaluate(() => window.__cam.feedsSpeeds({ diameter: 6, flutes: 2 }, 250, 0.04));
ok(fs.rpm === Math.round(250000 / (Math.PI * 6)) && fs.feed === Math.round(fs.rpm * 2 * 0.04), `feeds & speeds: Vc 250 m/min, Ø6, 2 flutes, 0.04 mm/tooth → ${fs.rpm} rpm, ${fs.feed} mm/min`);
const types = await page.evaluate(() => [...new Set(window.__cam.useCam.getState().doc.tools.map((t) => t.type))]);
ok(['flat', 'ball', 'drill', 'vbit', 'chamfer', 'laser'].every((t) => types.includes(t)), `default library: ${types.join(', ')}`);
// UI: add a bull nose, edit it, compute feed from chip load
await page.click('[data-testid="cam-sec-tools"] button[aria-expanded]');
await page.selectOption('[data-testid="cam-add-tool-type"]', 'bull');
await page.click('[data-testid="cam-add-tool"]');
await page.waitForSelector('[data-testid="cam-tool-editor"]');
const setNum = async (sel, v) => { await page.locator(`${sel} input`).fill(String(v)); await page.locator(`${sel} input`).press('Enter'); };
await setNum('[data-testid="cam-tool-rpm"]', 10000);
await setNum('[data-testid="cam-tool-flutes"]', 3);
await setNum('[data-testid="cam-tool-chip"]', 0.05);
await page.click('[data-testid="cam-fs-feed"]');
let bull = await page.evaluate(() => window.__cam.useCam.getState().doc.tools.find((t) => t.type === 'bull'));
ok(bull && bull.feed === 1500 && bull.plunge === 500, `chip-load calculator: 10000 rpm × 3 × 0.05 = ${bull?.feed} mm/min (plunge ${bull?.plunge})`);
await page.selectOption('[data-testid="cam-fs-material"]', 'hardwood');
await page.click('[data-testid="cam-fs-calc"]');
bull = await page.evaluate(() => window.__cam.useCam.getState().doc.tools.find((t) => t.type === 'bull'));
ok(bull.rpm === Math.min(24000, Math.round(400000 / (Math.PI * 6))) && bull.feed === Math.round(bull.rpm * 3 * bull.chipLoad), `material preset → ${bull.rpm} rpm, ${bull.feed} mm/min at ${bull.chipLoad} mm/tooth`);

// ---------------------------------------------------------------- 2D pocket
const T1 = await toolId(1), T2 = await toolId(2), T3 = await toolId(3), T4 = await toolId(4), T5 = await toolId(5), T6 = await toolId(6);
let ops = await setOps([['pocket', { toolId: T1, stepdown: 2, stepover: 2.4 }]]);
ok(!ops[0].error && ops[0].n > 10, `pocket generated (${ops[0].n} moves${ops[0].error ? ', ' + ops[0].error : ''})`);
let g = await gcode();
ok(near(minZ(g), -5, 1e-3), `pocket 40 × 30 × 5: G-code min Z = ${minZ(g)} (origin at stock top)`);
let p = await pathOf(ops[0].id);
let cut = [];
for (let i = 0; i < p.kind.length; i++) if (p.kind[i] !== 0 && p.pts[i * 3 + 2] < 9.99) cut.push([p.pts[i * 3], p.pts[i * 3 + 1], p.pts[i * 3 + 2]]);
const xs = cut.map((q) => q[0]), ys = cut.map((q) => q[1]);
ok(near(Math.min(...xs), 13, 0.01) && near(Math.max(...xs), 47, 0.01) && near(Math.min(...ys), 13, 0.01) && near(Math.max(...ys), 37, 0.01), `pocket tool centre stays one radius inside the walls: x ${Math.min(...xs).toFixed(3)}–${Math.max(...xs).toFixed(3)}, y ${Math.min(...ys).toFixed(3)}–${Math.max(...ys).toFixed(3)}`);
const levelsZ = [...new Set(cut.filter((q) => q[0] > 13.5 && q[0] < 46.5).map((q) => Math.round(q[2] * 1000) / 1000))].sort((a, b) => b - a);
ok(levelsZ.includes(8) && levelsZ.includes(6) && levelsZ.includes(5), `step-downs 2 mm plus the floor: ${levelsZ.slice(0, 6).join(', ')}`);
await patch((c, id) => c.patchOp(id, { leaveAxial: 0.3, leaveRadial: 0.5 }), ops[0].id);
g = await gcode();
p = await pathOf(ops[0].id);
const xs2 = []; for (let i = 0; i < p.kind.length; i++) if (p.kind[i] !== 0 && p.pts[i * 3 + 2] < 9.99) xs2.push(p.pts[i * 3]);
ok(near(minZ(g), -4.7, 1e-3) && near(Math.min(...xs2), 13.5, 0.01), `stock to leave 0.3 floor / 0.5 wall → min Z ${minZ(g)}, min x ${Math.min(...xs2).toFixed(3)}`);
await patch((c, id) => c.patchOp(id, { leaveAxial: 0, leaveRadial: 0, strategy: 'zigzag' }), ops[0].id);
g = await gcode();
ok(near(minZ(g), -5, 1e-3), `zig-zag pocket also reaches the floor (min Z ${minZ(g)})`);
await patch((c, id) => c.patchOp(id, { strategy: 'offset' }), ops[0].id);

// pocket with an island
const islandPart = [...pocketPart, { op: 'add', kind: 'box', at: [25, 20, 4], size: [10, 10, 6] }];
await loadPart(islandPart, 'Island pocket');
g = await gcode();
p = await pathOf(ops[0].id);
let inIsland = 0;
for (let i = 0; i < p.kind.length; i++) { const x = p.pts[i * 3], y = p.pts[i * 3 + 1], z = p.pts[i * 3 + 2]; const dx = Math.max(25 - x, 0, x - 35), dy = Math.max(20 - y, 0, y - 30); if (p.kind[i] !== 0 && z < 9.99 && Math.hypot(dx, dy) < 3 - 1e-3) inIsland++; }
ok(inIsland === 0 && near(minZ(g), -5, 1e-3), `pocket keeps one radius off the island (${inIsland} points inside) and still reaches -5`);
await loadPart(pocketPart, 'Pocket block');

// ---------------------------------------------------------------- removal simulation + collisions
await page.evaluate(() => window.__cam.setSimRes(0.25));
let sim = await page.evaluate(() => { const i = window.__cam.simulateAll(); return { removed: i.removed, gouges: i.gouges.cells, counts: i.counts }; });
const expected = 40 * 30 * 5 - 4 * (9 - (9 * Math.PI) / 4) * 5;
ok(near(sim.removed, expected, expected * 0.02), `removal sim volume ${sim.removed.toFixed(0)} mm³ ≈ expected ${expected.toFixed(0)} mm³ (pocket minus tool-radius corners)`);
ok(sim.gouges === 0 && sim.counts.holder === 0 && sim.counts.rapid === 0, `no gouges or collisions (${JSON.stringify(sim.counts)})`);
await page.waitForSelector('[data-testid="cam-sim-stats"]');
ok(/removed 5\.9\d cm³/.test(await page.textContent('[data-testid="cam-sim-stats"]')), 'simulation stats shown under the view');
await patch((c, id) => c.patchTool(id, { stickout: 3, fluteLength: 3 }), T1);
sim = await page.evaluate(() => { const i = window.__cam.simulateAll(); return { counts: i.counts, events: i.events.length }; });
ok(sim.counts.holder > 0, `short stick-out (3 mm) in a 5 mm pocket → holder collisions flagged (${sim.counts.holder})`);
let r = await page.evaluate((id) => window.__cam.useCam.getState().results[id].warnings, ops[0].id);
ok(r.some((w) => /longer than the 3 mm flutes/.test(w)), `flute-length warning: ${r[0]}`);
await patch((c, id) => c.patchTool(id, { stickout: 30, fluteLength: 18 }), T1);
// a deliberately gouging pocket (negative stock to leave) is caught
await patch((c, id) => c.patchOp(id, { leaveAxial: -0.5 }), ops[0].id);
sim = await page.evaluate(() => { const i = window.__cam.simulateAll(); return { gouges: i.gouges.cells, worst: i.gouges.worst }; });
ok(sim.gouges > 100 && near(sim.worst, 0.5, 0.02), `gouge check flags cutting 0.5 mm below the floor (${sim.gouges} cells, worst ${sim.worst.toFixed(3)} mm)`);
await patch((c, id) => c.patchOp(id, { leaveAxial: 0 }), ops[0].id);

// playback
const pb = await page.evaluate(() => {
  const c = window.__cam;
  const total = c.live.program.total;
  c.setTime(total / 2);
  const half = c.useCam.getState().simInfo.removed;
  c.setTime(total);
  return { total, half, full: c.useCam.getState().simInfo.removed, t: c.useCam.getState().play.t };
});
ok(pb.half > 0 && pb.half < pb.full && near(pb.t, pb.total, 1e-6), `playback scrubbing re-simulates (half-way ${pb.half.toFixed(0)} of ${pb.full.toFixed(0)} mm³)`);
await page.evaluate(() => window.__cam.setTime(0));
await page.click('[data-testid="cam-play"]');
await page.waitForTimeout(1200);
await page.click('[data-testid="cam-play"]');
const tPlay = await page.evaluate(() => window.__cam.useCam.getState().play.t);
ok(tPlay > 1, `Play advances the tool along the program (t = ${tPlay.toFixed(1)} s)`);

// ---------------------------------------------------------------- time estimate vs. G-code
const est = await page.evaluate(() => window.__cam.times());
const tool1 = await page.evaluate((id) => window.__cam.useCam.getState().doc.tools.find((t) => t.id === id), T1);
const mv = parse(await gcode());
let secs = 0;
for (const m of mv) {
  const dxy = Math.hypot(m.x - m.x0, m.y - m.y0), dz = Math.abs(m.z - m.z0);
  secs += m.g === 0 ? Math.max(dxy / 3000, dz / 1000) * 60 : (Math.hypot(dxy, dz) / m.f) * 60;
}
// the G-code starts from the machine's unknown position; ignore the first move
const first = mv[0];
secs -= first.g === 0 ? Math.max(Math.hypot(first.x - first.x0, first.y - first.y0) / 3000, Math.abs(first.z - first.z0) / 1000) * 60 : 0;
ok(near(est.total, secs, est.total * 0.01 + 0.5), `estimated time ${est.total.toFixed(1)} s matches the G-code (${secs.toFixed(1)} s at F${tool1.feed}/F${tool1.plunge}, rapids 3000/1000)`);
ok(/\d/.test(await page.textContent('[data-testid="cam-total-time"]')), `total shown in the operations list: ${await page.textContent('[data-testid="cam-total-time"]')}`);

// ---------------------------------------------------------------- 2D contour: offset, depths, tabs, lead-in, climb
ops = await setOps([['contour', { toolId: T1, stepdown: 2.5, leadRadius: 3, tabs: { count: 4, width: 4, height: 2 } }]]);
p = await pathOf(ops[0].id);
const dRect = (x, y) => { const dx = Math.max(0 - x, 0, x - 60), dy = Math.max(0 - y, 0, y - 50); return Math.hypot(dx, dy); };
const bottomPts = [], allD = [];
for (let i = 0; i < p.kind.length; i++) { const x = p.pts[i * 3], y = p.pts[i * 3 + 1], z = p.pts[i * 3 + 2]; if (p.kind[i] !== 0 && z < 9.9) { allD.push(dRect(x, y)); if (near(z, 0, 1e-6)) bottomPts.push([x, y]); } }
const onOffset = allD.filter((d) => near(d, 3, 0.005)).length / allD.length;
ok(Math.min(...allD) > 3 - 0.005 && onOffset > 0.6 && allD.every((d) => d < 3 + 2 * 3 + 0.01), `contour offset = tool radius: min distance ${Math.min(...allD).toFixed(4)} mm, ${(onOffset * 100).toFixed(0)} % of points exactly 3 mm (rest = lead arcs within 2 × lead radius)`);
const zLevels = [...new Set(p.pts.filter((_, i) => i % 3 === 2 && p.kind[(i - 2) / 3] !== 0).map((z) => Math.round(z * 1000) / 1000))].sort((a, b) => b - a);
ok([7.5, 5, 2.5, 0].every((z) => zLevels.includes(z)) && zLevels.includes(2), `multiple depths ${zLevels.join(', ')} (tab tops at 2)`);
let area = 0; for (let i = 0; i < bottomPts.length; i++) { const a = bottomPts[i], b = bottomPts[(i + 1) % bottomPts.length]; area += a[0] * b[1] - b[0] * a[1]; }
ok(area < 0, 'climb milling: outside contour runs clockwise');
const tabRuns = (() => { let n = 0, inTab = false; for (let i = 0; i < p.kind.length; i++) { const z = p.pts[i * 3 + 2]; const t = near(z, 2, 1e-6); if (t && !inTab) n++; inTab = t; } return n; })();
ok(tabRuns === 4, `4 tabs left on the last pass (${tabRuns} raised runs at Z 2)`);
const leadPts = allD.filter((d) => d > 3.01).length;
ok(leadPts >= 8, `lead-in / lead-out arcs outside the part (${leadPts} points)`);
await patch((c, id) => c.patchOp(id, { side: 'inside', source: 'section', sectionZ: 7, tabs: { count: 0, width: 4, height: 2 }, bottomZ: 5 }), ops[0].id);
p = await pathOf(ops[0].id);
const ins = []; for (let i = 0; i < p.kind.length; i++) if (p.kind[i] !== 0 && p.pts[i * 3 + 2] < 9.9) ins.push([p.pts[i * 3], p.pts[i * 3 + 1]]);
ok(ins.length && ins.every(([x, y]) => x >= 13 - 1e-3 && x <= 47 + 1e-3 && y >= 13 - 1e-3 && y <= 37 + 1e-3) && ins.some(([x]) => near(x, 13, 1e-3)), 'inside contour of the pocket walls sits one radius inside');

// ---------------------------------------------------------------- facing
await patch((c) => c.patchStock({ offTop: 1 }));
ops = await setOps([['face', { toolId: T1, stepover: 4 }]]);
g = await gcode();
p = await pathOf(ops[0].id);
const fx = []; for (let i = 0; i < p.kind.length; i++) if (p.kind[i] !== 0) fx.push(p.pts[i * 3]);
ok(near(minZ(g), -1, 1e-3) && Math.min(...fx) < -2 && Math.max(...fx) > 62, `facing removes the 1 mm top stock (min Z ${minZ(g)}) across the whole stock (x ${Math.min(...fx).toFixed(1)}…${Math.max(...fx).toFixed(1)})`);
await patch((c) => c.patchStock({ offTop: 0 }));

// ---------------------------------------------------------------- drilling: hole detection, peck cycles, posts
const holePart = [
  { op: 'add', kind: 'box', at: [0, 0, 0], size: [80, 60, 10] },
  ...[[15, 15], [65, 15], [15, 45], [65, 45]].map(([x, y]) => ({ op: 'sub', kind: 'cyl', at: [x, y, -1], size: [3, 3, 12], segs: 48 })),
  { op: 'sub', kind: 'cyl', at: [40, 30, 6], size: [5, 5, 5], segs: 64 },
];
P = await loadPart(holePart, 'Hole plate');
const d6 = P.holes.filter((h) => near(h.d, 6, 0.05)), d10 = P.holes.filter((h) => near(h.d, 10, 0.05));
ok(P.holes.length === 5 && d6.length === 4 && d10.length === 1, `hole detection: ${P.holes.length} holes (${d6.length}× Ø6 through, ${d10.length}× Ø10)`);
ok(d6.every((h) => h.through) && !d10[0].through && near(d10[0].bottom, 6, 0.01) && near(d10[0].top, 10, 0.01), `through / blind and depth found (blind Ø10 from ${d10[0].top.toFixed(3)} to ${d10[0].bottom.toFixed(3)})`);
ops = await setOps([['drill', { toolId: T3, cycle: 'peck', peck: 3 }], ['drill', { toolId: T3, dMin: 9, dMax: 11, cycle: 'drill', name: 'Big hole' }]]);
p = await pathOf(ops[0].id);
ok(p.cycles.length === 4, `Ø6 drill finds the 4 matching holes (${p.cycles.length})`);
const tip = 3 / Math.tan((59 * Math.PI) / 180);
ok(p.cycles.every((c) => near(c.z, -0.5 - tip, 1e-3)) && /Z-12\.303/.test(await gcode([ops[0].id], 'linuxcnc')), `through holes drilled to −(breakthrough + tip) = ${(-0.5 - tip).toFixed(3)} below the bottom (Z−12.303 from the top)`);
g = await gcode([ops[0].id], 'linuxcnc');
const g83 = g.split('\n').filter((l) => /G83/.test(l));
const cycleLines = g.slice(g.indexOf('G83'), g.lastIndexOf('G80')).split('\n').filter((l) => /X-?[\d.]+ Y-?[\d.]+ Z/.test(l));
ok(g83.length === 1 && cycleLines.length === 4 && /Q3/.test(g83[0]) && /G80/.test(g), `LinuxCNC: canned G83 peck cycle with 4 holes (${g83[0]})`);
g = await gcode([ops[0].id], 'grbl');
const plunges = parse(g).filter((m) => m.g === 1 && m.z < m.z0).length;
ok(!/G8[0-3]/.test(g) && plunges >= 4 * 4, `GRBL: pecks expanded into moves (${plunges} feed plunges, no canned cycles)`);
const big = await pathOf(ops[1].id);
ok(big.cycles?.length === 1 && near(big.cycles[0].z, 6, 1e-3) && near(big.cycles[0].x, 40, 0.01), `diameter range filter picks the blind Ø10 hole, drilled to its bottom (world Z ${big.cycles?.[0]?.z.toFixed(3)})`);

// ---------------------------------------------------------------- G-code posts: tool change, spindle, coolant
await patch((c) => c.patchSetup({ coolant: 'flood' }));
ops = await setOps([['contour', { toolId: T1, stepdown: 5 }], ['drill', { toolId: T3, cycle: 'drill' }]]);
const fan = await gcode(undefined, 'fanuc');
ok(/^%\nO1001/.test(fan) && /\nN10 /.test(fan) && /T1 M06/.test(fan) && /T3 M06/.test(fan) && /G43 H3/.test(fan) && /S\d+ M03/.test(fan) && /M08/.test(fan) && /G98 G81/.test(fan) && /M30\n%\n$/.test(fan), 'Fanuc post: %, O-number, N-lines, T M06 + G43 H, S M03, M08, G81, M30');
const lcnc = await gcode(undefined, 'linuxcnc');
ok(/T3 M6/.test(lcnc) && /M3 S12000/.test(lcnc) && /M8/.test(lcnc) && /M9/.test(lcnc), 'LinuxCNC post: T3 M6, M3 S12000, M8 … M9');
const grbl = await gcode(undefined, 'grbl');
ok(/\(T3 M6/.test(grbl) && /\nM0\n/.test(grbl) && !/\nT\d M6/.test(grbl) && /M3 S/.test(grbl), 'GRBL post: M0 pause + commented M6 for the manual tool change');
const per = await gcode([ops[1].id], 'grbl');
ok(!/T1/.test(per.split('\n').filter((l) => !l.startsWith('(')).join('\n')) && /G1/.test(per), 'G-code export per operation');
await patch((c) => c.patchSetup({ coolant: 'off' }));

// ---------------------------------------------------------------- 3D: adaptive roughing, parallel + waterline finishing
const dome = [
  { op: 'add', kind: 'box', at: [0, 0, 0], size: [60, 60, 10] },
  { op: 'add', kind: 'sphere', at: [30, 30, 0], size: [20, 20, 20], segs: 96 },
  { op: 'sub', kind: 'box', at: [-50, -50, -100], size: [200, 200, 100] },
];
await loadPart(dome, 'Dome');
ops = await setOps([['adaptive', { toolId: T1, stepdown: 3, stepover: 2.5, leaveRadial: 0.5, leaveAxial: 0.3 }]]);
ok(!ops[0].error && ops[0].n > 50, `3D adaptive (Z-level) roughing generated (${ops[0].n} moves${ops[0].error ? ' ' + ops[0].error : ''})`);
let cl = await page.evaluate(async ({ id, t }) => { const c = window.__cam; const s = c.useCam.getState(); const tool = s.doc.tools.find((x) => x.id === t); const r = s.results[id]; const q = []; for (let i = 0; i < r.kind.length; i++) if (r.kind[i] !== 0) q.push(r.pts[i * 3], r.pts[i * 3 + 1], r.pts[i * 3 + 2]); return c.clearance(Float32Array.from(q), tool, 2, 'heightfield'); }, { id: ops[0].id, t: T1 });
ok(cl.worst >= 0.3 - 0.02, `roughing keeps ≥ the stock to leave above the part (worst clearance ${cl.worst.toFixed(3)} mm)`);
sim = await page.evaluate(() => { const i = window.__cam.simulateAll(); return { gouges: i.gouges.cells, removed: i.removed }; });
ok(sim.gouges === 0 && sim.removed > 1000, `roughing sim: ${sim.removed.toFixed(0)} mm³ removed, ${sim.gouges} gouged cells`);
await page.evaluate(() => window.__cam.setSimRes(0.5));

ops = await setOps([['parallel', { toolId: T2, stepover: 0.6, sampleStep: 0.3 }]]);
cl = await page.evaluate(async ({ id, t }) => { const c = window.__cam; const s = c.useCam.getState(); const tool = s.doc.tools.find((x) => x.id === t); const r = s.results[id]; const q = []; for (let i = 0; i < r.kind.length; i++) if (r.kind[i] !== 0) q.push(r.pts[i * 3], r.pts[i * 3 + 1], r.pts[i * 3 + 2]); return c.clearance(Float32Array.from(q), tool, 1, 'ball'); }, { id: ops[0].id, t: T2 });
ok(cl.worst > -0.002, `parallel ball finishing never goes below the surface (worst ball-centre clearance ${cl.worst.toFixed(4)} mm, exact distance to the mesh)`);
ok(cl.mean < 0.02, `…and rides on it (mean clearance ${cl.mean.toFixed(4)} mm)`);
p = await pathOf(ops[0].id);
const pz = p.pts.filter((_, i) => i % 3 === 2 && p.kind[(i - 2) / 3] !== 0);
ok(near(Math.max(...pz), 20, 0.01) && Math.min(...pz) > 9.9 - 3, `ball tip reaches the dome top (max ${Math.max(...pz).toFixed(3)}) and stays on the part (min ${Math.min(...pz).toFixed(3)})`);
// flat and bull-nose drop-cutter
for (const [label, patchTool] of [['flat end mill', { type: 'flat' }], ['bull nose', { type: 'bull', cornerRadius: 1 }], ['V-bit', { type: 'vbit', angle: 90 }]]) {
  await patch((c, a) => c.patchTool(a.id, a.p), { id: T2, p: patchTool });
  cl = await page.evaluate(async ({ id, t }) => { const c = window.__cam; const s = c.useCam.getState(); const tool = s.doc.tools.find((x) => x.id === t); const r = s.results[id]; const q = []; for (let i = 0; i < r.kind.length; i++) if (r.kind[i] !== 0) q.push(r.pts[i * 3], r.pts[i * 3 + 1], r.pts[i * 3 + 2]); return c.clearance(Float32Array.from(q), tool, 7, 'heightfield'); }, { id: ops[0].id, t: T2 });
  ok(cl.worst > -0.005 && cl.mean < 0.4, `parallel finishing with a ${label}: no gouge (worst ${cl.worst.toFixed(4)}, mean ${cl.mean.toFixed(3)} mm)`);
}
await patch((c, id) => c.patchTool(id, { type: 'ball', cornerRadius: 0, angle: 0 }), T2);

ops = await setOps([['waterline', { toolId: T2, stepdown: 1, sampleStep: 0.15 }]]);
cl = await page.evaluate(async ({ id, t }) => { const c = window.__cam; const s = c.useCam.getState(); const tool = s.doc.tools.find((x) => x.id === t); const r = s.results[id]; const q = []; for (let i = 0; i < r.kind.length; i++) if (r.kind[i] !== 0) q.push(r.pts[i * 3], r.pts[i * 3 + 1], r.pts[i * 3 + 2]); return c.clearance(Float32Array.from(q), tool, 1, 'ball'); }, { id: ops[0].id, t: T2 });
p = await pathOf(ops[0].id);
const wl = [...new Set(p.pts.filter((_, i) => i % 3 === 2 && p.kind[(i - 2) / 3] !== 0).map((z) => Math.round(z * 1000) / 1000))];
ok(cl.worst > -0.02 && cl.mean < 0.03 && wl.length >= 9, `waterline finishing: ${wl.length} Z levels, worst clearance ${cl.worst.toFixed(4)} mm, mean ${cl.mean.toFixed(4)} mm`);

// ---------------------------------------------------------------- engraving (text, V-bit) + chamfer
await loadPart(pocketPart, 'Pocket block');
ops = await setOps([['engrave', { toolId: T4, source: 'text', text: { value: 'CAM', font: 'cairo-bold', size: 8, x: 0, y: -19 }, depth: 0.5, stepdown: 0.5 }]]);
g = await gcode();
p = await pathOf(ops[0].id);
const ex = [], ey = []; for (let i = 0; i < p.kind.length; i++) if (p.kind[i] !== 0) { ex.push(p.pts[i * 3]); ey.push(p.pts[i * 3 + 1]); }
ok(!ops[0].error && near(minZ(g), -0.5, 1e-3) && near(Math.max(...ey) - Math.min(...ey), 8, 0.6) && Math.min(...ey) > 0, `text "CAM" engraved 0.5 mm deep with the V-bit (min Z ${minZ(g)}, ${(Math.max(...ex) - Math.min(...ex)).toFixed(1)} × ${(Math.max(...ey) - Math.min(...ey)).toFixed(1)} mm)`);
ok(ops[0].warnings.some((w) => /Line width at the surface ≈ 0\.58/.test(w)), `engraved width reported (${ops[0].warnings.join('; ')})`);

ops = await setOps([['chamfer', { toolId: T5, width: 0.5, tipOffset: 0.3 }]]);
g = await gcode();
p = await pathOf(ops[0].id);
const cd = []; for (let i = 0; i < p.kind.length; i++) if (p.kind[i] !== 0) { const x = p.pts[i * 3], y = p.pts[i * 3 + 1]; if (x < -0.01 || x > 60.01 || y < -0.01 || y > 50.01) cd.push(dRect(x, y)); }
ok(near(minZ(g), -0.8, 1e-3) && cd.length > 4 && cd.every((d) => near(d, 0.55, 0.01)), `chamfer 0.5 mm with a 90° Ø0.5-tip mill: depth ${minZ(g)}, offset ${cd.length ? Math.min(...cd).toFixed(3) : '-'} mm from the edge`);
const inner = []; for (let i = 0; i < p.kind.length; i++) if (p.kind[i] !== 0) { const x = p.pts[i * 3], y = p.pts[i * 3 + 1]; if (x > 5 && x < 55 && y > 5 && y < 45) inner.push([x, y]); }
ok(inner.length > 4 && inner.every(([x, y]) => x > 10.5 - 0.01 && x < 49.5 + 0.01 && y > 10.5 - 0.01 && y < 39.5 + 0.01), 'chamfer also runs around the pocket rim (deburr all top edges)');

// ---------------------------------------------------------------- laser / plasma / drag knife
const plate = [{ op: 'add', kind: 'box', at: [0, 0, 0], size: [40, 30, 3] }, { op: 'sub', kind: 'cyl', at: [20, 15, -1], size: [5, 5, 5], segs: 96 }];
await loadPart(plate, 'Plate');
await patch((c, id) => c.patchTool(id, { feed: 1200 }), T6);
ops = await setOps([['cut2d', { toolId: T6, kerf: 0.2, power: 80, passes: 3, zStep: 1 }]]);
p = await pathOf(ops[0].id);
ok(p.loops?.length === 2 && p.loops[0].inner && !p.loops[1].inner, `cut order: the hole first, then the outline (${p.loops?.map((l) => (l.inner ? 'inner' : 'outer')).join(' → ')})`);
const bx = (l) => { const x = l.pts.filter((_, i) => i % 2 === 0), y = l.pts.filter((_, i) => i % 2 === 1); return [Math.max(...x) - Math.min(...x), Math.max(...y) - Math.min(...y)]; };
const ob = bx(p.loops[1]), ib = bx(p.loops[0]);
ok(near(ob[0], 40.2, 0.002) && near(ob[1], 30.2, 0.002) && near(ib[0], 9.8, 0.01), `kerf compensation 0.2: outline ${ob.map((v) => v.toFixed(3)).join(' × ')}, hole Ø${ib[0].toFixed(3)}`);
g = await gcode(undefined, 'grbl');
const lz = [...new Set(parse(g).filter((m) => m.g === 1).map((m) => m.z))].sort((a, b) => b - a);
ok(lz.length === 3 && near(lz[0], 0, 1e-6) && near(lz[1], -1, 1e-6) && near(lz[2], -2, 1e-6), `3 passes stepping Z down 1 mm: ${lz.join(', ')}`);
ok(/M4 S0/.test(g) && /G1 .*S800/.test(g) && /\nM5\n/.test(g), 'GRBL laser: M4 dynamic mode, S800 (80 % of S1000) on cutting moves, M5 at the end');
const marlin = await gcode(undefined, 'marlin');
ok(/M3 S204/.test(marlin) && /\nM5/.test(marlin) && /^; /.test(marlin), 'Marlin laser: M3 S204 (80 % of 255) / M5 per cut, ; comments');
const svg = await page.evaluate((id) => window.__cam.svgFor(id), ops[0].id);
const dxf = await page.evaluate((id) => window.__cam.dxfFor(id), ops[0].id);
ok((svg.match(/<polygon/g) || []).length === 2 && /data-order="1"/.test(svg) && /width="42\.2mm"/.test(svg), 'SVG export: 2 closed paths, numbered in cut order, true size');
ok((dxf.match(/LWPOLYLINE/g) || []).length === 2 && /INNER/.test(dxf) && /\nEOF\n$/.test(dxf), 'DXF export: 2 LWPOLYLINEs on INNER / OUTER layers');
if (!(await page.isVisible('[data-testid="cam-op-editor"]'))) await page.click(`[data-testid="cam-op-row"][data-op="${ops[0].id}"] button.min-w-0`);
await page.waitForSelector('[data-testid="cam-op-editor"]');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="cam-export-dxf"]')]);
ok(/\.dxf$/.test(dl.suggestedFilename()), `DXF download from the operation panel (${dl.suggestedFilename()})`);
ok((await page.locator('[data-testid="cam-order-label"]').count()) === 2, 'cut-order numbers shown in the 3D view');
// plasma: pierce delay + lead-in ; drag knife: swivel compensation
await patch((c, id) => c.patchOp(id, { mode: 'plasma', leadIn: 2, pierceDelay: 0.7, passes: 1, zStep: 0 }), ops[0].id);
g = await gcode(undefined, 'linuxcnc');
ok(/M3\nG4 P0\.7/.test(g) && (g.match(/\nM5/g) || []).length >= 2, 'plasma: torch on, G4 pierce delay, torch off per cut');
await patch((c, a) => { c.patchTool(a.t, { kerf: 0.5 }); c.patchOp(a.id, { mode: 'knife', leadIn: 0, cutZ: -0.3 }); }, { id: ops[0].id, t: T6 });
p = await pathOf(ops[0].id);
const kn = []; for (let i = 0; i < p.kind.length; i++) if (p.kind[i] !== 0 && near(p.pts[i * 3 + 2], 2.7, 1e-6)) kn.push([p.pts[i * 3], p.pts[i * 3 + 1]]);
const overshoot = kn.filter(([x, y]) => x > 40.01 || x < -0.01 || y > 30.01 || y < -0.01).length;
ok(overshoot >= 4 * 3, `drag knife: blade-offset swivel arcs at the corners (${overshoot} points past the corners), cut at Z −0.3`);

// ---------------------------------------------------------------- per-operation visibility
ops = await setOps([['contour', { toolId: T1, stepdown: 3 }], ['cut2d', { toolId: T6 }]]);
await page.locator(`[data-testid="cam-op-row"][data-op="${ops[0].id}"] [data-testid="cam-op-eye"]`).click();
ok(await page.evaluate((id) => !window.__cam.useCam.getState().doc.ops.find((o) => o.id === id).visible, ops[0].id), 'eye button hides one operation\'s toolpath');

// ---------------------------------------------------------------- Part Studio source + sketch engraving
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-tab-part"]');
await page.click('[data-testid="cad-tab-part"]');
await page.evaluate(async () => {
  window.__cad = await window.__meshStudio.cad();
  const s = window.__cad.useCadStore.getState();
  s.setDoc('t', { ...s.doc, variables: [], features: [
    { id: 'b1', type: 'primitive', name: 'Block', shape: 'box', a: '50', b: '40', c: '12', position: ['0', '0', '0'], mode: 'new' },
    { id: 'sk1', type: 'sketch', name: 'Logo', plane: { kind: 'std', name: 'XY' }, entities: [{ id: 'p1', t: 'point', x: 0, y: 0 }, { id: 'c1', t: 'circle', c: 'p1', r: 8 }, { id: 'p2', t: 'point', x: -10, y: -12 }, { id: 'p3', t: 'point', x: 10, y: -12 }, { id: 'l1', t: 'line', a: 'p2', b: 'p3' }], constraints: [] },
  ] });
});
await page.waitForFunction(() => { const s = window.__cad.useCadStore.getState(); return !s.dirty && !s.building && s.build?.bodies.length === 1; }, null, { timeout: 120000 });
await page.click('[data-workspace="cam"]');
await page.waitForSelector('[data-testid="cam-workspace"]');
await page.selectOption('[data-testid="cam-source"]', 'cad');
await page.click('[data-testid="cam-load"]');
await page.waitForFunction(() => window.__cam.useCam.getState().part?.name !== 'Plate' && !window.__cam.useCam.getState().loading, null, { timeout: 60000 });
const cadPart = await page.evaluate(() => { const p = window.__cam.useCam.getState().part; return { size: [0, 1, 2].map((k) => p.info.max[k] - p.info.min[k]), min: p.info.min }; });
ok(cadPart.size.every((v, i) => near(v, [50, 40, 12][i], 1e-3)), `Part Studio part loads into CAM (${cadPart.size.map((v) => v.toFixed(1)).join(' × ')})`);
ops = await setOps([['engrave', { toolId: T4, source: 'sketch', sketchId: 'sk1', depth: 0.4, stepdown: 1 }]]);
p = await pathOf(ops[0].id);
const sk = []; for (let i = 0; i < p.kind.length; i++) if (p.kind[i] !== 0) sk.push([p.pts[i * 3], p.pts[i * 3 + 1], p.pts[i * 3 + 2]]);
const top = cadPart.min[2] + 12;
const circ = sk.filter(([x, y]) => near(Math.hypot(x, y), 8, 0.05)).length, line = sk.filter(([, y]) => near(y, -12, 1e-3)).length;
ok(!ops[0].error && circ > 20 && line >= 2 && sk.every((q) => near(q[2], top - 0.4, 1e-3)), `CAD sketch engraved: circle R8 (${circ} pts) + line, ${0.4} mm deep`);

// ---------------------------------------------------------------- Model tab: Send to CAM
await page.click('[data-workspace="model"]');
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [30, 20, 8], 4, 0));
await page.waitForFunction(() => window.__meshStudio.scene.getState().objects.length === 1);
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.select ? s.select([s.objects[0].id]) : window.__meshStudio.scene.setState({ selectedIds: [s.objects[0].id] }); });
await page.getByRole('tab', { name: 'Scene' }).click();
if (!(await page.isVisible('[data-testid="send-to-cam"]'))) await page.click('details[data-panel="CNC / laser (CAM)"] summary');
await page.click('[data-testid="send-to-cam"]');
await page.waitForSelector('[data-testid="cam-workspace"]');
await page.waitForFunction(() => window.__cam.useCam.getState().part?.name === 'Box' && !window.__cam.useCam.getState().loading, null, { timeout: 60000 });
const mp = await page.evaluate(() => { const p = window.__cam.useCam.getState().part; return [0, 1, 2].map((k) => p.info.max[k] - p.info.min[k]); });
ok(mp.every((v, i) => near(v, [30, 20, 8][i], 1e-3)), `"Send to CAM" from the Model tab loads that object (${mp.join(' × ')})`);
ops = await setOps([['contour', { toolId: T1, stepdown: 4 }]]);
ok(!ops[0].error && ops[0].n > 10, 'Model object machined with a contour');

await finish(browser, problems);
