// Phase 75: CAM engine correctness — pocket, contour (with tabs), drilling, facing, post-processors,
// G-code round-trip, and material-removal simulation, all against known test-fixture solids.
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4173/';
const { browser, page, problems } = await launch(BASE_URL);

// Load the CAM API module once.
await page.evaluate(async () => { window.__cam = await window.__meshStudio.cam(); });

const camEval = (fn, ...args) => page.evaluate(fn, ...args);

// ---------------------------------------------------------------- fixture: 50x50x10 block, 20x20 pocket 6mm deep
const BLOCK = { w: 50, d: 50, h: 10 };
const POCKET = { x0: 15, y0: 15, size: 20, depth: 6 }; // floor at z = h - depth = 4

async function buildBlockWithPocket() {
  return camEval(async ({ BLOCK, POCKET }) => {
    const c = window.__cam;
    const spec = [
      { op: 'add', kind: 'box', at: [0, 0, 0], size: [BLOCK.w, BLOCK.d, BLOCK.h] },
      { op: 'sub', kind: 'box', at: [POCKET.x0, POCKET.y0, BLOCK.h - POCKET.depth], size: [POCKET.size, POCKET.size, POCKET.depth + 2] },
    ];
    const { positions, volume } = await c.testPart(spec);
    await c.setSource({ kind: 'mesh', name: 'pocket-block', positions });
    return { volume, n: positions.length };
  }, { BLOCK, POCKET });
}

const r1 = await buildBlockWithPocket();
ok(r1.n > 0, `test fixture built (${r1.n / 9} triangles, volume ${r1.volume.toFixed(0)} mm^3)`);
const expectedVol = BLOCK.w * BLOCK.d * BLOCK.h - POCKET.size * POCKET.size * POCKET.depth;
ok(Math.abs(r1.volume - expectedVol) < 5, `fixture volume matches analytic (${r1.volume.toFixed(0)} vs ${expectedVol})`);

// ---------------------------------------------------------------- pocket operation
const pocketInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  c.patchStock({ offXY: 2, offTop: 1, offBottom: 0 });
  const toolId = c.addTool('flat', 6);
  const opId = c.addOp('pocket', { toolId });
  await c.settled();
  const s = c.useCam.getState();
  const r = s.results[opId];
  return {
    error: r?.error, warnings: r?.warnings ?? [], n: r?.kind?.length ?? 0,
    pts: Array.from(r?.pts ?? []), kinds: Array.from(r?.kind ?? []),
  };
});
ok(!pocketInfo.error, `pocket op computed without error${pocketInfo.error ? ': ' + pocketInfo.error : ''}`);
ok(pocketInfo.n > 20, `pocket produced a real toolpath (${pocketInfo.n} points)`);

// every cutting point must stay within the pocket hole (15..35 in x & y), tool radius already accounted for
{
  let worstX = 0, worstY = 0, minZ = Infinity, feedPts = 0;
  for (let i = 0; i < pocketInfo.kinds.length; i++) {
    const x = pocketInfo.pts[i * 3], y = pocketInfo.pts[i * 3 + 1], z = pocketInfo.pts[i * 3 + 2];
    if (pocketInfo.kinds[i] !== 0) { // not rapid
      feedPts++;
      worstX = Math.max(worstX, Math.max(15 - x, x - 35));
      worstY = Math.max(worstY, Math.max(15 - y, y - 35));
      minZ = Math.min(minZ, z);
    }
  }
  ok(worstX < 0.2 && worstY < 0.2, `pocket toolpath stays inside the 15..35 hole boundary (overshoot ${worstX.toFixed(3)}, ${worstY.toFixed(3)} mm)`);
  ok(Math.abs(minZ - 4) < 0.15, `pocket reaches the real floor at z=4 (reached ${minZ.toFixed(3)})`);
  ok(feedPts > 10, `pocket has a real number of cutting moves (${feedPts})`);
}

// ---------------------------------------------------------------- simulation: removed volume matches the pocket
const simInfo = await camEval(async () => {
  const c = window.__cam;
  c.setSimRes(0.5);
  const info = c.simulateAll();
  return info;
});
ok(!!simInfo, 'simulation ran');
const pocketVolExpect = POCKET.size * POCKET.size * POCKET.depth;
ok(Math.abs(simInfo.removed - pocketVolExpect) / pocketVolExpect < 0.25, `simulated removed volume ≈ pocket volume (${simInfo.removed.toFixed(0)} vs ${pocketVolExpect} mm^3)`);
ok(simInfo.gouges.cells === 0, `no gouges below the part surface (${simInfo.gouges.cells} cells, worst ${simInfo.gouges.worst.toFixed(3)} mm)`);
ok(simInfo.counts.holder === 0 && simInfo.counts.shank === 0, `no holder / shank collisions (holder ${simInfo.counts.holder}, shank ${simInfo.counts.shank})`);

// ---------------------------------------------------------------- contour with tabs
const contourInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [{ op: 'add', kind: 'box', at: [0, 0, 0], size: [40, 30, 8] }];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'contour-block', positions });
  const toolId = c.addTool('flat', 6);
  const opId = c.addOp('contour', { toolId, side: 'outside', tabs: { count: 4, width: 4, height: 2 }, leadRadius: 2 });
  await c.settled();
  const r = c.useCam.getState().results[opId];
  return { error: r?.error, pts: Array.from(r?.pts ?? []), kinds: Array.from(r?.kind ?? []) };
});
ok(!contourInfo.error, `contour op computed without error${contourInfo.error ? ': ' + contourInfo.error : ''}`);
{
  // tool centre offset outward by R=3mm from the 40x30 outline: expect some points beyond the part's footprint
  let maxX = -Infinity, minX = Infinity;
  let tabHeightSeen = false, floorSeen = false;
  for (let i = 0; i < contourInfo.kinds.length; i++) {
    const x = contourInfo.pts[i * 3], z = contourInfo.pts[i * 3 + 2];
    if (contourInfo.kinds[i] !== 0) {
      maxX = Math.max(maxX, x); minX = Math.min(minX, x);
      if (Math.abs(z - 2) < 0.05) tabHeightSeen = true; // tab top (floor 0 + tab height 2)
      if (Math.abs(z - 0) < 0.05) floorSeen = true;
    }
  }
  ok(maxX > 40 + 1 || minX < -1, `contour offsets outward from the 40×30 part (x range ${minX.toFixed(1)}..${maxX.toFixed(1)})`);
  ok(tabHeightSeen, 'the toolpath rises to the tab height at tab locations');
  ok(floorSeen, 'the toolpath reaches the floor between tabs');
}

// ---------------------------------------------------------------- drilling
const drillInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [
    { op: 'add', kind: 'box', at: [0, 0, 0], size: [40, 40, 10] },
    { op: 'sub', kind: 'cyl', at: [10, 10, -1], size: [3, 3, 12] },
    { op: 'sub', kind: 'cyl', at: [30, 30, -1], size: [3, 3, 12] },
  ];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'drill-block', positions });
  const toolId = c.addTool('drill', 6);
  const opId = c.addOp('drill', { toolId, cycle: 'peck', peck: 2 });
  await c.settled();
  const s = c.useCam.getState();
  const r = s.results[opId];
  return { error: r?.error, warnings: r?.warnings ?? [], holes: s.part?.info.holes ?? [], cycles: r?.cycles ?? [] };
});
ok(!drillInfo.error, `drill op computed without error${drillInfo.error ? ': ' + drillInfo.error : ''}`);
ok(drillInfo.holes.length === 2, `both holes detected on the part (${drillInfo.holes.length})`);
ok(drillInfo.cycles.length === 2, `drilling produced 2 peck cycles (${drillInfo.cycles.length})`);
ok(drillInfo.cycles.every((cy) => cy.peck > 0 && cy.z < cy.r), `peck cycles have real pecking depth and go below the retract plane`);

// ---------------------------------------------------------------- facing
const faceInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  c.patchStock({ offXY: 0, offTop: 2, offBottom: 0 });
  const spec = [{ op: 'add', kind: 'box', at: [0, 0, 0], size: [30, 30, 10] }];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'face-block', positions });
  const toolId = c.addTool('flat', 10);
  const opId = c.addOp('face', { toolId, bottomZ: 10, topZ: 12, stepdown: 1 });
  await c.settled();
  const r = c.useCam.getState().results[opId];
  return { error: r?.error, n: r?.kind?.length ?? 0, pts: Array.from(r?.pts ?? []) };
});
ok(!faceInfo.error, `facing op computed without error${faceInfo.error ? ': ' + faceInfo.error : ''}`);
ok(faceInfo.n > 10, `facing produced a toolpath (${faceInfo.n} points)`);

// ---------------------------------------------------------------- G-code post-processors
const posts = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [
    { op: 'add', kind: 'box', at: [0, 0, 0], size: [50, 50, 10] },
    { op: 'sub', kind: 'box', at: [15, 15, 4], size: [20, 20, 8] },
    { op: 'sub', kind: 'cyl', at: [5, 5, -1], size: [1.5, 1.5, 12] },
  ];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'post-block', positions });
  const millId = c.addTool('flat', 6);
  c.addOp('pocket', { toolId: millId });
  const drillId = c.addTool('drill', 3);
  c.addOp('drill', { toolId: drillId, cycle: 'peck', peck: 2 });
  await c.settled();
  const out = {};
  for (const m of ['grbl', 'linuxcnc', 'marlin', 'fanuc']) out[m] = c.gcodeFor(undefined, m);
  return out;
});
ok(posts.grbl.includes('G21') && posts.grbl.includes('M3 S'), 'GRBL post: metric units + M3 spindle');
ok(!/G43|G83/.test(posts.grbl), 'GRBL post has no tool-length offset or canned cycles (no tool changer)');
ok(/M0/.test(posts.grbl), 'GRBL post pauses (M0) for a manual tool change');
ok(/T\d+ M6/.test(posts.linuxcnc) && /G43/.test(posts.linuxcnc), 'LinuxCNC/Mach3 post: tool changer (M6) + length offset (G43)');
ok(/G83/.test(posts.linuxcnc), 'LinuxCNC post uses a canned peck-drill cycle (G83)');
ok(posts.fanuc.startsWith('%') && /^O\d{4}/m.test(posts.fanuc), 'Fanuc post: % + O-number program header');
ok(/^N\d+/m.test(posts.fanuc), 'Fanuc post is line-numbered');
ok(/G83/.test(posts.fanuc), 'Fanuc post also uses canned drill cycles');
ok(posts.marlin.includes('; ') && !posts.marlin.split('\n').some((l) => l.trim().startsWith('(')), 'Marlin post uses semicolon comments, not Fanuc-style parenthesis comments');
for (const m of ['grbl', 'linuxcnc', 'marlin', 'fanuc']) ok(/M30|M84/.test(posts[m]), `${m} post ends the program`);

// ---------------------------------------------------------------- G-code round-trip (grbl, pocket op only)
const roundTrip = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [{ op: 'add', kind: 'box', at: [0, 0, 0], size: [50, 50, 10] },
    { op: 'sub', kind: 'box', at: [15, 15, 4], size: [20, 20, 8] }];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'rt-block', positions });
  const toolId = c.addTool('flat', 6);
  const opId = c.addOp('pocket', { toolId });
  await c.settled();
  const s = c.useCam.getState();
  const r = s.results[opId];
  const text = c.gcodeFor([opId], 'grbl');
  return { text, pts: Array.from(r.pts), kinds: Array.from(r.kind), origin: s.stock.origin };
});
{
  // Minimal G-code interpreter: track modal X/Y/Z and compare the resulting path to the generator's own points.
  const lines = roundTrip.text.split('\n');
  let x = 0, y = 0, z = 0;
  const parsed = [];
  for (const line of lines) {
    const m = /^(?:N\d+\s+)?(G0|G1)\b(.*)$/.exec(line.trim());
    if (!m) continue;
    const rest = m[2];
    const gx = /X(-?[\d.]+)/.exec(rest), gy = /Y(-?[\d.]+)/.exec(rest), gz = /Z(-?[\d.]+)/.exec(rest);
    if (gx) x = parseFloat(gx[1]);
    if (gy) y = parseFloat(gy[1]);
    if (gz) z = parseFloat(gz[1]);
    parsed.push([x, y, z]);
  }
  ok(parsed.length > 10, `G-code parses back into a real path (${parsed.length} moves)`);
  // the generator's own points, relative to the work origin, deduped the same way the writer does
  const [ox, oy, oz] = roundTrip.origin;
  const gen = [];
  for (let i = 0; i < roundTrip.kinds.length; i++) gen.push([roundTrip.pts[i * 3] - ox, roundTrip.pts[i * 3 + 1] - oy, roundTrip.pts[i * 3 + 2] - oz]);
  // compare the last parsed point and a sample of points along the way against the nearest generator point (within tol)
  const near = (a, b) => Math.abs(a[0] - b[0]) < 1e-2 && Math.abs(a[1] - b[1]) < 1e-2 && Math.abs(a[2] - b[2]) < 1e-2;
  let matched = 0;
  for (const p of parsed) if (gen.some((g) => near(p, g))) matched++;
  ok(matched / parsed.length > 0.95, `${matched}/${parsed.length} G-code moves match a generated toolpath point (round-trip sanity)`);
}

await finish(browser, problems);
