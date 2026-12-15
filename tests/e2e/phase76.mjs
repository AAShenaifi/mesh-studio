// Phase 76: CAM 3-axis / finishing operations — adaptive roughing, parallel 3D finish, waterline
// Z-level finish, engraving (text) and chamfer / deburr, against known test-fixture solids.
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4173/';
const { browser, page, problems } = await launch(BASE_URL);

await page.evaluate(async () => { window.__cam = await window.__meshStudio.cam(); });
const camEval = (fn, ...args) => page.evaluate(fn, ...args);

// ---------------------------------------------------------------- adaptive roughing: a stepped part
// A 40x40x10 base with a 20x20x6 raised boss in the middle (added, not cut) — adaptive roughing clears the
// stock at the base's own levels (full stock footprint, since nothing protects it there) and, once it
// reaches the boss's top, must stay clear of the boss's footprint (clearing only the area around it).
const adaptiveInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  c.patchStock({ offXY: 2, offTop: 1, offBottom: 0 });
  const spec = [
    { op: 'add', kind: 'box', at: [0, 0, 0], size: [40, 40, 10] },
    { op: 'add', kind: 'box', at: [10, 10, 10], size: [20, 20, 6] },
  ];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'adaptive-boss', positions });
  const toolId = c.addTool('flat', 6);
  const opId = c.addOp('adaptive', { toolId, stepdown: 2, leaveRadial: 0, leaveAxial: 0 });
  await c.settled();
  const r = c.useCam.getState().results[opId];
  return { error: r?.error, warnings: r?.warnings ?? [], n: r?.kind?.length ?? 0, pts: Array.from(r?.pts ?? []), kinds: Array.from(r?.kind ?? []) };
});
ok(!adaptiveInfo.error, `adaptive roughing computed without error${adaptiveInfo.error ? ': ' + adaptiveInfo.error : ''}`);
ok(adaptiveInfo.n > 20, `adaptive roughing produced a real toolpath (${adaptiveInfo.n} points)`);
{
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const levels = new Set();
  let nearBossTop = 0, gougedBoss = 0;
  for (let i = 0; i < adaptiveInfo.kinds.length; i++) {
    if (adaptiveInfo.kinds[i] === 0) continue; // skip rapids
    const x = adaptiveInfo.pts[i * 3], y = adaptiveInfo.pts[i * 3 + 1], z = adaptiveInfo.pts[i * 3 + 2];
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    levels.add(Math.round(z * 10) / 10);
    if (z > 15.9) nearBossTop++; // at / above the boss top (16): a flat finishing pass right at its surface
    // a real gouge: cutting BELOW the boss top while inside its footprint (i.e. into solid material)
    if (z < 16 - 0.1 && x > 10 + 0.1 && x < 30 - 0.1 && y > 10 + 0.1 && y < 30 - 0.1) gougedBoss++;
  }
  ok(levels.size >= 3, `adaptive roughing cut at multiple Z levels (${levels.size})`);
  // the stock outline used for roughing is grown by ~0.95×tool-radius (2.85 mm) past the stock edge
  ok(minX > -5.5 && maxX < 45.5, `adaptive roughing stays within the stock footprint (x ${minX.toFixed(2)}..${maxX.toFixed(2)})`);
  ok(minZ > -0.5, `adaptive roughing never cuts below the part's lowest surface (min z=${minZ.toFixed(2)})`);
  ok(maxZ <= 17 + 1e-3, `adaptive roughing never cuts above the clearance / stock top (max z=${maxZ.toFixed(2)})`);
  ok(nearBossTop > 0, `adaptive roughing has moves at the boss top level (${nearBossTop})`);
  ok(gougedBoss === 0, `adaptive roughing never cuts below the boss top inside its footprint (${gougedBoss} offending points)`);
}

// ---------------------------------------------------------------- parallel 3D finishing: same dome
const parallelInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [
    { op: 'add', kind: 'box', at: [0, 0, 0], size: [40, 40, 10] },
    { op: 'add', kind: 'sphere', at: [20, 20, 10], size: [12, 12, 12], segs: 48 },
  ];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'parallel-dome', positions });
  const toolId = c.addTool('ball', 6);
  const opId = c.addOp('parallel', { toolId, stepover: 1, sampleStep: 0.5, boundary: 'model' });
  await c.settled();
  const r = c.useCam.getState().results[opId];
  return { error: r?.error, n: r?.kind?.length ?? 0, pts: Array.from(r?.pts ?? []), kinds: Array.from(r?.kind ?? []) };
});
ok(!parallelInfo.error, `parallel 3D finish computed without error${parallelInfo.error ? ': ' + parallelInfo.error : ''}`);
ok(parallelInfo.n > 50, `parallel finish produced a dense toolpath (${parallelInfo.n} points)`);
{
  // the ball-nose centre should follow the dome surface: max z reached should be close to the dome apex (z=22,
  // ball radius 3mm so the ball centre at the apex sits at z=22+3=25 when tangent on top) within a couple mm,
  // and points away from the dome (near the box corners) should sit near the box top (z=10, +R for ball centre = 13)
  let maxZ = -Infinity, apex = null;
  for (let i = 0; i < parallelInfo.kinds.length; i++) {
    if (parallelInfo.kinds[i] === 0) continue;
    const x = parallelInfo.pts[i * 3], y = parallelInfo.pts[i * 3 + 1], z = parallelInfo.pts[i * 3 + 2];
    if (z > maxZ) { maxZ = z; apex = [x, y]; }
  }
  ok(maxZ > 20 && maxZ < 27, `parallel finish reaches near the dome apex (max z=${maxZ.toFixed(2)} at ${apex?.map((v) => v.toFixed(1))})`);
  ok(Math.hypot(apex[0] - 20, apex[1] - 20) < 4, `the highest point is near the dome centre (20,20) — got ${apex.map((v) => v.toFixed(1))}`);
}

// ---------------------------------------------------------------- waterline Z-level finishing: same dome
const waterlineInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [
    { op: 'add', kind: 'box', at: [0, 0, 0], size: [40, 40, 10] },
    { op: 'add', kind: 'sphere', at: [20, 20, 10], size: [12, 12, 12], segs: 48 },
  ];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'waterline-dome', positions });
  const toolId = c.addTool('ball', 6);
  const opId = c.addOp('waterline', { toolId, stepdown: 1, sampleStep: 0.5, bottomZ: 15 });
  await c.settled();
  const r = c.useCam.getState().results[opId];
  return { error: r?.error, warnings: r?.warnings ?? [], n: r?.kind?.length ?? 0, pts: Array.from(r?.pts ?? []), kinds: Array.from(r?.kind ?? []) };
});
ok(!waterlineInfo.error, `waterline finish computed without error${waterlineInfo.error ? ': ' + waterlineInfo.error : ''}`);
ok(waterlineInfo.n > 20, `waterline finish produced contour loops (${waterlineInfo.n} points)`);
{
  // every cutting move's radial distance from the dome centre, at its own Z, should correspond to the sphere's
  // actual radius there (r_xy = sqrt(12^2 - (z-10)^2)) within a couple mm — i.e. the contours trace the dome, not junk
  let worst = 0, checked = 0;
  for (let i = 0; i < waterlineInfo.kinds.length; i++) {
    if (waterlineInfo.kinds[i] === 0) continue;
    const x = waterlineInfo.pts[i * 3], y = waterlineInfo.pts[i * 3 + 1], z = waterlineInfo.pts[i * 3 + 2];
    if (z <= 15.5 || z >= 21.5) continue; // only check levels clearly on the dome, away from the ball-radius offset at the base
    const expectR = Math.sqrt(Math.max(0, 144 - (z - 10) ** 2));
    const gotR = Math.hypot(x - 20, y - 20);
    worst = Math.max(worst, Math.abs(gotR - expectR));
    checked++;
  }
  ok(checked > 5, `enough waterline levels checked against the dome's analytic radius (${checked} points)`);
  ok(worst < 2.5, `waterline contours track the dome surface within tolerance (worst ${worst.toFixed(2)} mm)`);
}

// ---------------------------------------------------------------- engraving (text)
const engraveInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [{ op: 'add', kind: 'box', at: [0, 0, 0], size: [60, 30, 8] }];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'engrave-block', positions });
  const toolId = c.addTool('vbit', 3);
  const opId = c.addOp('engrave', { toolId, source: 'text', text: { value: 'CAM', font: 'cairo-bold', size: 10, x: 0, y: 0 }, depth: 0.4 });
  await c.settled();
  const r = c.useCam.getState().results[opId];
  return { error: r?.error, warnings: r?.warnings ?? [], n: r?.kind?.length ?? 0, pts: Array.from(r?.pts ?? []), kinds: Array.from(r?.kind ?? []) };
});
ok(!engraveInfo.error, `engraving computed without error${engraveInfo.error ? ': ' + engraveInfo.error : ''}`);
ok(engraveInfo.n > 20, `engraving produced a real toolpath (${engraveInfo.n} points)`);
{
  let minZ = Infinity, maxZ = -Infinity, feedPts = 0;
  for (let i = 0; i < engraveInfo.kinds.length; i++) {
    if (engraveInfo.kinds[i] === 0) continue;
    feedPts++;
    minZ = Math.min(minZ, engraveInfo.pts[i * 3 + 2]);
    maxZ = Math.max(maxZ, engraveInfo.pts[i * 3 + 2]);
  }
  ok(feedPts > 10, `engraving has real cutting moves (${feedPts})`);
  ok(maxZ <= 8 + 0.05, `engraving never cuts above the block top (z≤8), got max ${maxZ.toFixed(2)}`);
  ok(Math.abs(minZ - (8 - 0.4)) < 0.1, `engraving reaches the requested depth (z≈7.6), got ${minZ.toFixed(2)}`);
}

// ---------------------------------------------------------------- chamfer / deburr
const chamferInfo = await camEval(async () => {
  const c = window.__cam;
  c.resetDoc();
  const spec = [{ op: 'add', kind: 'box', at: [0, 0, 0], size: [30, 30, 10] }];
  const { positions } = await c.testPart(spec);
  await c.setSource({ kind: 'mesh', name: 'chamfer-block', positions });
  const toolId = c.addTool('chamfer', 10);
  c.patchTool(toolId, { angle: 90, tipDiameter: 1 });
  const opId = c.addOp('chamfer', { toolId, width: 1, tipOffset: 0 });
  await c.settled();
  const r = c.useCam.getState().results[opId];
  return { error: r?.error, warnings: r?.warnings ?? [], n: r?.kind?.length ?? 0, pts: Array.from(r?.pts ?? []), kinds: Array.from(r?.kind ?? []) };
});
ok(!chamferInfo.error, `chamfer computed without error${chamferInfo.error ? ': ' + chamferInfo.error : ''}`);
ok(chamferInfo.n > 8, `chamfer produced a real toolpath (${chamferInfo.n} points)`);
{
  // chamfer mill offset outward from the 30x30 square edge (tool tip radius 0.5 + width 1 => center offset ~1.5mm outward)
  let maxX = -Infinity;
  for (let i = 0; i < chamferInfo.kinds.length; i++) if (chamferInfo.kinds[i] !== 0) maxX = Math.max(maxX, chamferInfo.pts[i * 3]);
  ok(maxX > 30, `chamfer toolpath offsets outward from the 30mm edge (max x=${maxX.toFixed(2)})`);
}

await finish(browser, problems);
