// Phase 77: CAM laser / plasma / drag-knife cutting, SVG / DXF export, and the CAM workspace UI
// (tool library, operation tree reorder / suppress, playback + stock simulation controls).
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4173/';
const { browser, page, problems } = await launch(BASE_URL);

await page.evaluate(async () => { window.__cam = await window.__meshStudio.cam(); });
const camEval = (fn, ...args) => page.evaluate(fn, ...args);

// ---------------------------------------------------------------- laser cutting from a sketch-less section
// A 50x50x3 plate with a 10x10 square hole cut clean through — laser cut2d from a section near mid-thickness
// should produce an outer loop and an inner (hole) loop, with the beam on only for cutting moves.
const laserInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [
    { op: 'add', kind: 'box', at: [0, 0, 0], size: [50, 50, 3] },
    { op: 'sub', kind: 'box', at: [20, 20, -1], size: [10, 10, 5] },
  ];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'laser-plate', positions });
  const toolId = c.addTool('laser');
  const opId = c.addOp('cut2d', { toolId, mode: 'laser', kerf: 0.15, power: 80, passes: 1 });
  await c.settled();
  const s = c.useCam.getState();
  const r = s.results[opId];
  return {
    error: r?.error, warnings: r?.warnings ?? [], n: r?.kind?.length ?? 0, loops: r?.loops?.length ?? 0,
    pts: Array.from(r?.pts ?? []), kinds: Array.from(r?.kind ?? []), power: Array.from(r?.power ?? []),
  };
});
ok(!laserInfo.error, `laser cut computed without error${laserInfo.error ? ': ' + laserInfo.error : ''}`);
ok(laserInfo.loops === 2, `laser cut found both the outer and inner (hole) loop (${laserInfo.loops})`);
ok(laserInfo.power.some((p) => p > 0), 'the beam power array has on segments');
{
  // the beam must be OFF for every rapid move and ON for cutting moves
  let badOnRapid = 0, onCount = 0;
  for (let i = 0; i < laserInfo.kinds.length; i++) {
    if (laserInfo.kinds[i] === 0 && laserInfo.power[i] > 0) badOnRapid++;
    if (laserInfo.kinds[i] !== 0 && laserInfo.power[i] > 0) onCount++;
  }
  ok(badOnRapid === 0, `beam is never on during a rapid move (${badOnRapid} violations)`);
  ok(onCount > 5, `beam is on for a real number of cutting moves (${onCount})`);
  // all cutting Z should sit at a single plane (laser work is 2D) and within the plate
  let zs = new Set();
  for (let i = 0; i < laserInfo.kinds.length; i++) if (laserInfo.kinds[i] !== 0) zs.add(Math.round(laserInfo.pts[i * 3 + 2] * 100) / 100);
  ok(zs.size <= 2, `laser cutting stays at (nearly) one Z plane (${zs.size} distinct values)`);
}

// ---------------------------------------------------------------- SVG / DXF export of the laser cut
const exportInfo = await camEval(async () => {
  const c = window.__cam;
  const s = c.useCam.getState();
  const opId = s.doc.ops.find((o) => o.type === 'cut2d').id;
  return { svg: c.svgFor(opId), dxf: c.dxfFor(opId) };
});
ok(exportInfo.svg.includes('<svg') && exportInfo.svg.includes('polygon'), 'SVG export contains real polygon geometry');
ok((exportInfo.svg.match(/<polygon/g) ?? []).length === 2, 'SVG export has 2 closed loops (outer + hole)');
ok(exportInfo.dxf.includes('LWPOLYLINE') && exportInfo.dxf.includes('ENTITIES'), 'DXF export contains real LWPOLYLINE entities');
ok((exportInfo.dxf.match(/LWPOLYLINE/g) ?? []).length === 2, 'DXF export has 2 polylines (outer + hole)');

// ---------------------------------------------------------------- plasma cutting: lead-in + pierce delay
const plasmaInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [{ op: 'add', kind: 'box', at: [0, 0, 0], size: [60, 60, 6] }];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'plasma-plate', positions });
  const toolId = c.addTool('plasma');
  const opId = c.addOp('cut2d', { toolId, mode: 'plasma', kerf: 1.5, power: 100, leadIn: 4, pierceDelay: 0.4 });
  await c.settled();
  const s = c.useCam.getState();
  const r = s.results[opId];
  const text = c.gcodeFor([opId], 'linuxcnc');
  return { error: r?.error, dwell: Array.from(r?.dwell ?? []), text };
});
ok(!plasmaInfo.error, `plasma cut computed without error${plasmaInfo.error ? ': ' + plasmaInfo.error : ''}`);
ok(plasmaInfo.dwell.some((d) => Math.abs(d - 0.4) < 1e-6), 'plasma pierce delay dwell is recorded on the path');
ok(/M3/.test(plasmaInfo.text) && /G4 P/.test(plasmaInfo.text), 'plasma G-code turns the torch on and dwells for the pierce delay');

// ---------------------------------------------------------------- drag-knife: swivel offset path
const knifeInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [{ op: 'add', kind: 'box', at: [0, 0, 0], size: [40, 40, 2] }];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'knife-plate', positions });
  const toolId = c.addTool('knife');
  c.patchTool(toolId, { kerf: 1.2 });
  const opId = c.addOp('cut2d', { toolId, mode: 'knife', cutZ: -0.3 });
  await c.settled();
  const r = c.useCam.getState().results[opId];
  return { error: r?.error, n: r?.kind?.length ?? 0, pts: Array.from(r?.pts ?? []), kinds: Array.from(r?.kind ?? []) };
});
ok(!knifeInfo.error, `drag-knife cut computed without error${knifeInfo.error ? ': ' + knifeInfo.error : ''}`);
ok(knifeInfo.n > 8, `drag-knife produced a real toolpath (${knifeInfo.n} points)`);
{
  // swivel offset by 1.2mm: the path should extend past the 40x40 square by roughly that amount at corners
  let maxX = -Infinity;
  for (let i = 0; i < knifeInfo.kinds.length; i++) if (knifeInfo.kinds[i] !== 0) maxX = Math.max(maxX, knifeInfo.pts[i * 3]);
  ok(maxX > 40 && maxX < 40 + 3, `drag-knife swivel offset pushes the path slightly past the 40mm edge (max x=${maxX.toFixed(2)})`);
}

// ---------------------------------------------------------------- UI: tool library, op tree reorder / suppress, playback
await camEval(async () => { window.__cam.resetDoc(); });

const BASE = BASE_URL.endsWith('/') ? BASE_URL : BASE_URL + '/';
await page.goto(BASE);
await page.waitForSelector('canvas');
await page.waitForFunction(() => window.__meshStudio);
await page.evaluate(async () => { window.__cam = await window.__meshStudio.cam(); });
await camEval(() => { window.__cam.resetDoc(); });
// open the CAM tab
await page.locator('[data-workspace="cam"]').click();
await page.waitForSelector('[data-testid="cam-workspace"]', { timeout: 15000 });

// build a simple fixture through the UI's own CAM API (the CAD Part Studio has no body in this fresh session)
await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [
    { op: 'add', kind: 'box', at: [0, 0, 0], size: [40, 40, 8] },
    { op: 'sub', kind: 'box', at: [10, 10, 2], size: [10, 10, 7] },
    { op: 'sub', kind: 'cyl', at: [30, 30, -1], size: [2, 2, 10] },
  ];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'ui-block', positions });
});
await page.waitForSelector('[data-testid="cam-part-info"]', { timeout: 15000 });

// tool library: add a tool, see it listed
const toolsBefore = await page.locator('[data-testid^="cam-tool-row-"]').count();
await page.getByTestId('cam-sec-tools').locator('button').first().click(); // expand the section
await page.getByTestId('cam-add-tool').click();
await page.waitForFunction((n) => document.querySelectorAll('[data-testid^="cam-tool-row-"]').length > n, toolsBefore);
ok(true, `adding a tool grows the tool library list (${toolsBefore} → ${await page.locator('[data-testid^="cam-tool-row-"]').count()})`);

// operations: add two ops, reorder them, suppress one, confirm the op list and total time reflect it
await page.getByTestId('cam-add-op-type').selectOption('pocket');
await page.getByTestId('cam-add-op').click();
await page.getByTestId('cam-add-op-type').selectOption('drill');
await page.getByTestId('cam-add-op').click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="cam-op-row"]').length === 2);
const strip = (s) => s.replace(/^\d+\s*/, '').trim();
const namesBefore = (await page.locator('[data-testid="cam-op-row"] button.flex-1').allTextContents()).map(strip);
// move the 2nd op up
await page.locator('[data-testid="cam-op-row"]').nth(1).hover();
await page.locator('[data-testid="cam-op-row"]').nth(1).locator('button[title="Move up"]').click();
const namesAfter = (await page.locator('[data-testid="cam-op-row"] button.flex-1').allTextContents()).map(strip);
ok(namesBefore[1] === namesAfter[0] && namesBefore[0] === namesAfter[1], `moving an operation up reorders the op list (${JSON.stringify(namesBefore)} → ${JSON.stringify(namesAfter)})`);
// suppress (disable) the first op and confirm its row shows disabled styling + it drops out of the active set
await page.locator('[data-testid="cam-op-row"]').nth(0).locator('[data-testid="cam-op-enabled"]').uncheck();
await page.waitForTimeout(400);
const activeCount = await camEval(() => window.__cam.activeOps().length);
ok(activeCount === 1, `suppressing an operation removes it from the active machining set (active ops: ${activeCount})`);

// playback: scrub the time slider and see the clock move
await page.waitForFunction(() => window.__cam.useCam.getState().doneRev === window.__cam.useCam.getState().rev, { timeout: 15000 });
const total = await camEval(() => (window.__cam.live.program?.total ?? 0));
if (total > 0) {
  await page.getByTestId('cam-time').evaluate((el, v) => {
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, total / 2);
  await page.waitForFunction((t) => Math.abs(window.__cam.useCam.getState().play.t - t) < t * 0.2 + 0.5, total / 2);
  ok(true, 'scrubbing the playback slider moves the simulated time');
} else {
  ok(false, 'playback has a non-zero total time to scrub (program did not build)');
}

// stock simulation: turn it on and read back removed volume / collision stats from the UI state
await page.getByTestId('cam-sim').check();
await page.getByTestId('cam-sim-all').click();
await page.waitForSelector('[data-testid="cam-sim-stats"]', { timeout: 15000 });
const simText = await page.getByTestId('cam-sim-stats').textContent();
ok(/removed/.test(simText) && /gouges/.test(simText), `stock simulation panel shows removed volume and gouge stats ("${simText.trim()}")`);

await finish(browser, problems);
