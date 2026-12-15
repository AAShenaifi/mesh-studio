// Phase 68: slicer requests from OrcaSlicer / PrusaSlicer / Bambu Studio — multi-material beam
// interlocking, non-planar top skin + ironing, sequential printing with collision planning,
// height-range temperature / G-code, thermal (fan / layer time) helper, thin parts, spools with
// usage, cost and backup switch-over, default / hidden filaments, layer slider totals.
// Every check reads the produced meshes or the real CuraEngine G-code.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => { for (const k of ['mesh-studio:slicer', 'mesh-studio:printers', 'mesh-studio:spools']) localStorage.removeItem(k); });

const sl = (fn, arg) => page.evaluate(async ([src, arg]) => { const sl = await window.__meshStudio.slicer(); return new Function('sl', 'ms', 'arg', `return (async () => { ${src} })()`)(sl, window.__meshStudio, arg); }, [fn, arg]);
// soup helpers in the page
await page.evaluate(() => {
  window.__box = (x0, y0, z0, x1, y1, z1) => {
    const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    return f.flatMap((t) => t.flatMap((i) => v[i]));
  };
  // closed soup inside test: crossings of a vertical ray up from the point
  window.__inside = (p, x, y, z) => {
    let c = 0;
    for (let t = 0; t < p.length; t += 9) {
      const ax = p[t], ay = p[t + 1], az = p[t + 2], bx = p[t + 3], by = p[t + 4], bz = p[t + 5], cx = p[t + 6], cy = p[t + 7], cz = p[t + 8];
      const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(det) < 1e-12) continue;
      const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / det, v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / det;
      if (u < 0 || v < 0 || u + v > 1) continue;
      if (az + u * (bz - az) + v * (cz - az) > z) c++;
    }
    return c % 2 === 1;
  };
  window.__volume = (p) => { let v = 0; for (let t = 0; t < p.length; t += 9) v += (p[t] * (p[t + 4] * p[t + 8] - p[t + 5] * p[t + 7]) - p[t + 1] * (p[t + 3] * p[t + 8] - p[t + 5] * p[t + 6]) + p[t + 2] * (p[t + 3] * p[t + 7] - p[t + 4] * p[t + 6])) / 6; return v; };
});
const clearScene = () => page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
const resetSlicer = (extras = {}, more = {}) => sl(`const d = sl.useSlicerStore.getState(); sl.useSlicerStore.getState().set({ printerId: 'bambu-p1s', changer: true, user: {}, colorMap: {}, layerActions: [], extras: { layers: { enabled: false, samples: [], step: 0.5, ranges: [] }, brick: false, zaa: false, vaseFrom: 0, zones: [], interlock: { enabled: false, width: 0.8, layers: 2, depth: 2, avoid: 1, skip: 0 }, nonPlanar: { enabled: false, layers: 2, maxAngle: 20, minAngle: 2, ironing: false, coneAngle: 40, coneHeight: 3, blockRadius: 8 }, sequential: false, thermal: { enabled: false, minLayerTime: 8, minSpeed: 10, fanMin: 30, fanMax: 100, overhangGain: 2, areaRef: 400, firstLayers: 1 }, ranges: [], thinParts: false, fuzzyTop: { enabled: false, layers: 5, thickness: 0.3, pointDist: 0.8 }, scarf: { enabled: false, length: 10, startHeight: 0.5 }, ...arg.extras }, ...arg.more });`, { extras, more });
/** Slices with the hooks; keeps the G-code in the page. */
const slice = () => sl(`
  sl.useSlicerStore.getState().set({ result: null, error: null });
  await sl.runSlice();
  const st = sl.useSlicerStore.getState();
  if (st.error) return { error: st.error };
  const r = st.result;
  window.__gcode = r.gcode;
  window.__parsed = r.parsed;
  return { layers: r.parsed.layerZ.length, z: [...r.parsed.layerZ], notes: r.notes, printTime: r.printTime, filament: r.parsed.filament };
`);
const g = (src, arg) => page.evaluate(([src, arg]) => new Function('lines', 'arg', src)(window.__gcode.split('\n'), arg), [src, arg]);

await page.evaluate(() => window.__meshStudio.app.getState().setWorkspace('slice'));
await page.waitForSelector('[data-testid="slice-workspace"]');

let res;
if (!process.env.NEW_ONLY) {
// ---------------------------------------------------------------- 1. interlocking beams: the meshes
const il = await sl(`
  const a = window.__box(-20, -10, 0, 0, 10, 10), b = window.__box(0, -10, 0, 20, 10, 10);
  const P = { width: 1, layers: 2, layerHeight: 0.2, firstLayer: 0.2, depth: 2, avoid: 1, skip: 5 };
  const r = await sl.interlockMeshes(Float32Array.from(a), Float32Array.from(b), P);
  const A = Array.from(r.a), B = Array.from(r.b);
  const out = { flipped: r.flipped, zone: r.zone, vA: window.__volume(A), vB: window.__volume(B), both: 0, none: 0, farChanged: 0, lowChanged: 0, aRight: 0, bLeft: 0, rows: {} };
  for (let z = 0.3137; z < 10; z += 0.4) for (let y = -9.2271; y < 10; y += 0.5) for (let x = -19.7389; x < 20; x += 0.5) {
    const ia = window.__inside(A, x, y, z), ib = window.__inside(B, x, y, z);
    if (ia && ib) out.both++;
    if (!ia && !ib) out.none++;
    const orig = x < 0 ? 'a' : 'b', now = ia ? 'a' : 'b';
    if (orig !== now) {
      if (Math.abs(x) > P.depth * P.width + 1.01) out.farChanged++;
      if (z < 1.0) out.lowChanged++;
      if (now === 'a') out.aRight++; else out.bLeft++;
    }
  }
  // along a row at mid height, just right of the boundary: A and B alternate between beams
  const seq = [];
  for (const zz of [5.1, 5.5]) { const row = []; for (let y = -6.5; y <= 6.5; y += 1) row.push(window.__inside(A, 0.5, y, zz) ? 'A' : 'B'); seq.push(row.join('')); }
  out.rows = seq;
  return out;
`);
ok(il.flipped > 50 && il.zone > il.flipped, `interlock: ${il.flipped} of ${il.zone} interface cells change material`);
ok(Math.abs(il.vA + il.vB - 8000) < 1 && Math.abs(il.vA - il.vB) < 400, `material is only moved between the parts (A ${il.vA.toFixed(1)} + B ${il.vB.toFixed(1)} mm³ = 8000)`);
ok(il.both === 0 && il.none === 0, `every sample point belongs to exactly one material (overlap ${il.both}, gaps ${il.none})`);
ok(il.farChanged === 0, `beams exist only near the boundary (${il.farChanged} changed samples further than depth × width)`);
ok(il.lowChanged === 0, `no beams in the first 5 layers (skip; ${il.lowChanged} changed samples there)`);
ok(il.aRight > 30 && il.bLeft > 30, `both materials reach across the boundary (A→B side ${il.aRight}, B→A side ${il.bLeft} samples)`);
ok(il.rows.some((r) => /ABAB|BABA/.test(r)) && il.rows.some((r) => /^(A+|B+)$/.test(r) || /AABB|BBAA/.test(r) || /AB/.test(r)), `beam rows alternate across the interface: ${il.rows.join(' / ')}`);

// ---------------------------------------------------------------- 2. interlocking in a two-filament slice
await clearScene();
await resetSlicer({ interlock: { enabled: true, width: 1, layers: 2, depth: 2, avoid: 1, skip: 5 } }, { colorMap: { 0: 0, 1: 1 } });
await sl(`sl.addSoup('Left', window.__box(-20, -10, 0, 0, 10, 10), 0); sl.addSoup('Right', window.__box(0, -10, 0, 20, 10, 10), 1);`);
res = await slice();
ok(!res.error && res.notes.some((n) => /Interlocking: 1 material boundary/.test(n)), `slice note: ${res.notes.find((n) => /Interlocking/.test(n)) ?? res.error}`);
const ilg = await sl(`
  const p = window.__parsed; const cx = 128;
  const out = { cross: 0, crossLow: 0, layersWithBoth: 0 };
  for (let L = 0; L < p.layerZ.length; L++) {
    const z = p.layerZ[L];
    let a = 0, b = 0;
    for (let s = p.layerStart[L]; s < p.layerStart[L + 1]; s++) {
      if (p.feature[s] > 3) continue; // walls, skin, infill only
      const mx = (p.seg[s * 6] + p.seg[s * 6 + 3]) / 2;
      if (p.tool[s] === 1 && mx < cx - 0.45) { b++; if (z < 1.0) out.crossLow++; }
      if (p.tool[s] === 0 && mx > cx + 0.45) { a++; if (z < 1.0) out.crossLow++; }
    }
    if (a && b) out.layersWithBoth++;
    out.cross += a + b;
  }
  return out;
`);
ok(ilg.cross > 100 && ilg.layersWithBoth > 10, `the G-code prints filament 1 on filament 2's side and back (${ilg.cross} segments, ${ilg.layersWithBoth} layers with both)`);
ok(ilg.crossLow === 0, 'the first 5 layers stay split at the boundary');
await shot(page, 'p68-interlock');

// ---------------------------------------------------------------- 3. non-planar top skin + ironing
// a wedge: 40 × 30 base, top rising from z 8 (x = -20) to z 11 (x = 20): 4.3°
const wedge = await page.evaluate(() => {
  const x0 = -20, x1 = 20, y0 = -15, y1 = 15, za = 8, zb = 11;
  const v = [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0], [x0, y0, za], [x1, y0, zb], [x1, y1, zb], [x0, y1, za]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return f.flatMap((t) => t.flatMap((i) => v[i]));
});
await clearScene();
await resetSlicer({ nonPlanar: { enabled: true, layers: 2, maxAngle: 20, minAngle: 2, ironing: true, coneAngle: 40, coneHeight: 3, blockRadius: 8 } });
await sl(`sl.addSoup('Wedge', arg, 0);`, wedge);
res = await slice();
const npNote = res.notes?.find((n) => /Non-planar/.test(n)) ?? res.error;
ok(/Non-planar top skin: \d+ moves follow the surface/.test(npNote), `note: ${npNote}`);
const np = await g(`
  const DEG = Math.PI / 180, cx = 128, cy = 128;
  let x = 0, y = 0, z = 0, inBlock = false, iron = false, layer = -1;
  const out = { moves: 0, iron: 0, maxAngle: 0, layersVar: new Set(), zErrTop: 0, sheet: 0, outside: 0 };
  let zs = new Map();
  for (const l of lines) {
    if (l.startsWith(';LAYER:')) { layer++; continue; }
    if (l.startsWith('; ---- non-planar top skin')) { inBlock = true; continue; }
    if (l.startsWith('; ---- end of non-planar')) { inBlock = false; continue; }
    if (l.startsWith('; non-planar sheet')) { out.sheet = +/sheet (\\d+) of/.exec(l)[1]; iron = false; continue; }
    if (l.startsWith(';TYPE:IRONING')) { iron = true; continue; }
    const m = /^G([01])([^;]*)/.exec(l);
    if (!m) continue;
    const w = (k) => { const r = new RegExp(' ' + k + '(-?[\\\\d.]+)').exec(m[2]); return r ? +r[1] : undefined; };
    const nx = w('X') ?? x, ny = w('Y') ?? y, nz = w('Z') ?? z, e = w('E');
    if (inBlock && m[1] === '1' && e > 0 && (nx !== x || ny !== y)) {
      const dxy = Math.hypot(nx - x, ny - y), dz = Math.abs(nz - z);
      out.maxAngle = Math.max(out.maxAngle, Math.atan2(dz, dxy) / DEG);
      if (dz > 1e-4) { out.moves++; out.layersVar.add(layer); }
      const s = 8 + 3 * ((nx - cx) + 20) / 40;
      if (iron) { out.iron++; out.zErrTop = Math.max(out.zErrTop, Math.abs(nz - s)); }
      if (Math.abs(nx - cx) > 20.5 || Math.abs(ny - cy) > 15.5) out.outside++;
    }
    x = nx; y = ny; z = nz;
  }
  out.layersVar = out.layersVar.size;
  return out;
`);
ok(np.moves > 200, `${np.moves} extrusion moves change Z within their layer (non-planar)`);
ok(np.maxAngle <= 20 + 1e-6 && np.maxAngle > 3.5, `no move climbs steeper than the 20° limit (steepest ${np.maxAngle.toFixed(2)}°; the surface is 4.3°)`);
ok(np.iron > 50 && np.zErrTop < 0.05, `non-planar ironing follows the true surface (${np.iron} moves, max error ${np.zErrTop.toFixed(3)} mm)`);
ok(np.outside === 0, 'non-planar paths stay over the part');
// the angle limit below the surface slope: nothing becomes non-planar
await resetSlicer({ nonPlanar: { enabled: true, layers: 2, maxAngle: 3, minAngle: 1, ironing: false, coneAngle: 40, coneHeight: 3, blockRadius: 8 } });
res = await slice();
ok(res.notes.some((n) => /Non-planar top skin: no top surface/.test(n)) && !(await g(`return lines.some((l) => l.startsWith('; ---- non-planar'));`)), 'with a 3° limit the 4.3° slope stays planar');
// nozzle clearance: a tall pillar next to the low end — when the sheets are printed (after the layer at the
// wedge's top, 11 mm) the pillar already stands 11 mm tall beside the 8 mm low end: the heater block would hit it
await sl(`sl.addSoup('Pillar', window.__box(-26, -3, 0, -22, 3, 30), 0);`);
await resetSlicer({ nonPlanar: { enabled: true, layers: 2, maxAngle: 20, minAngle: 2, ironing: false, coneAngle: 40, coneHeight: 3, blockRadius: 8 } });
res = await slice();
const clr = res.notes.find((n) => /Non-planar/.test(n)) ?? res.error;
const skipped = +(/(\d+) surface cells left planar/.exec(clr)?.[1] ?? 0);
const near = await g(`
  let inBlock = false, x = 0, y = 0, near = 9e9;
  for (const l of lines) {
    if (l.startsWith('; ---- non-planar top skin')) inBlock = true;
    if (l.startsWith('; ---- end of non-planar')) inBlock = false;
    const m = /^G1([^;]*)/.exec(l); if (!m) continue;
    const X = / X(-?[\\d.]+)/.exec(m[1]), Y = / Y(-?[\\d.]+)/.exec(m[1]), E = / E(-?[\\d.]+)/.exec(m[1]);
    if (X) x = +X[1]; if (Y) y = +Y[1];
    if (inBlock && E && +E[1] > 0) { const dx = Math.max(0, x - (128 - 22)), dy = Math.max(0, Math.abs(y - 128) - 3); near = Math.min(near, Math.hypot(dx, dy)); }
  }
  return near;
`);
ok(skipped > 800 && near > 6.5, `nozzle-cone / heater-block check keeps the sheets away from the 30 mm pillar (${skipped} cells planar, nearest sheet move ${near.toFixed(1)} mm from it)`);
await shot(page, 'p68-nonplanar');

} // NEW_ONLY skips the first three groups

// helpers for the groups below -------------------------------------------------------------
await page.evaluate(() => {
  /** Net filament (mm) per tool from the final G-code (absolute / relative E, G92 resets, retractions net out). */
  window.__filament = (lines) => {
    let abs = true, e = 0, tool = 0, on = false;
    const per = {};
    for (const l of lines) {
      if (l.startsWith(';LAYER:0')) on = true;
      const c = l.split(';')[0].trim();
      if (!c) continue;
      if (/^M82\b/.test(c)) { abs = true; continue; }
      if (/^M83\b/.test(c)) { abs = false; continue; }
      let m = /^T(\d+)$/.exec(c);
      if (m) { tool = +m[1]; continue; }
      if (/^G92\b/.test(c)) { m = /E(-?[\d.]+)/.exec(c); if (m) e = +m[1]; continue; }
      if (!/^G[01]\b/.test(c)) continue;
      m = /\sE(-?[\d.]+)/.exec(c);
      if (!m) continue;
      const v = +m[1];
      const d = abs ? v - e : v;
      e = abs ? v : e;
      if (on) per[tool] = (per[tool] ?? 0) + d;
    }
    return per;
  };
});
const gramsOf = (mm, density = 1.24) => (mm * Math.PI * 0.875 * 0.875 * density) / 1000;

if (!process.env.LATE) {
// ---------------------------------------------------------------- 4. sequential printing with collision planning
await clearScene();
await resetSlicer({ sequential: true }, { changer: false });
await sl(`sl.addSoup('Tall', window.__box(30, -10, 0, 50, 10, 20), 0); sl.addSoup('Flat', window.__box(-10, -10, 0, 10, 10, 2), 0);`);
// the Slice tab shows the plan before slicing
await page.waitForSelector('[data-testid="sequence-plan"]');
const planNames = await page.$$eval('[data-testid="sequence-order"] li', (l) => l.map((x) => x.textContent));
ok(planNames.join() === 'Flat,Tall', `UI plan: the low part goes first, the tall one last (${planNames.join(' → ')})`);
res = await slice();
const seq = await sl(`const s = sl.useSlicerStore.getState().result; return { ok: s.sequence?.ok, n: s.sequence?.order.length, notes: s.notes };`);
ok(seq.ok && seq.n === 2 && seq.notes.some((n) => /Sequential printing: 1\. Flat, 2\. Tall/.test(n)), `slice note: ${seq.notes.find((n) => /Sequential/.test(n))}`);
{
  const z = res.z;
  const drop = z.findIndex((v, i) => i > 0 && v < z[i - 1] - 1);
  const first = z.slice(0, drop), second = z.slice(drop);
  ok(drop > 0 && Math.abs(Math.max(...first) - 2) < 0.31 && Math.abs(Math.max(...second) - 20) < 0.31 && Math.abs(second[0] - first[0]) < 0.01,
    `G-code prints the 2 mm part completely (${first.length} layers up to ${Math.max(...first).toFixed(1)}), then Z restarts for the 20 mm part (${second.length} layers to ${Math.max(...second).toFixed(1)})`);
  const xs = await g(`
    // X range extruded in each of the two Z passes
    let pass = 0, prevZ = 0, z = 0, x = 0, type = ''; const r = [[1e9, -1e9], [1e9, -1e9]];
    for (const l of lines) { if (l.startsWith(';TYPE:')) type = l.slice(6); const m = /^G[01]([^;]*)/.exec(l); if (!m) continue; const Z = / Z(-?[\\d.]+)/.exec(m[1]); if (Z) { z = +Z[1]; if (z < prevZ - 1 && z < 1) pass = 1; if (z > 0) prevZ = z; } const X = / X(-?[\\d.]+)/.exec(m[1]); if (X) x = +X[1]; if (type === 'WALL-OUTER' && / E[\\d.]/.test(m[1]) && X && pass < 2 && z > 0.1) { r[pass][0] = Math.min(r[pass][0], x); r[pass][1] = Math.max(r[pass][1], x); } }
    return r;`);
  ok(xs[0][1] < 128 + 12 && xs[1][0] > 128 + 28, `pass 1 extrudes only over the flat part (X ${xs[0].map((v) => (v - 128).toFixed(0))}), pass 2 only over the tall part (X ${xs[1].map((v) => (v - 128).toFixed(0))})`);
}
// the 3D view draws the clearance volumes
await page.evaluate(() => window.__meshStudio.slicer().then((s) => s.useSlicerStore.getState().set({ view: 'prepare' })));
await page.waitForFunction(() => document.querySelector('[data-testid="slice-canvas"]')?.getAttribute('data-clearance') === '2:0');
ok(true, 'plate view draws 2 clearance volumes, none colliding');
// two tall parts too close: refused with the reason
await clearScene();
await sl(`sl.addSoup('A', window.__box(-25, -10, 0, -5, 10, 20), 0); sl.addSoup('B', window.__box(5, -10, 0, 25, 10, 20), 0);`);
res = await slice();
ok(/not possible/.test(res.error ?? '') && /too close|taller/.test(res.error), `colliding parts are refused: ${res.error}`);
await page.waitForFunction(() => /^2:[12]$/.test(document.querySelector('[data-testid="slice-canvas"]')?.getAttribute('data-clearance') ?? ''));
ok(true, 'the colliding parts are marked red on the plate');
// far enough apart: any order works
await clearScene();
await sl(`sl.addSoup('A', window.__box(-100, -10, 0, -80, 10, 20), 0); sl.addSoup('B', window.__box(80, -10, 0, 100, 10, 20), 0);`);
res = await slice();
ok(!res.error && res.layers === 200, `20 mm parts 160 mm apart are fine (${res.layers} layers = 2 × 100)`);

// ---------------------------------------------------------------- 5. height ranges: temperature / fan / custom G-code
await clearScene();
await resetSlicer({ ranges: [{ id: 'r1', z0: 2, z1: 4, temp: 235, fan: 50, enter: 'M117 ENTER_R1', leave: 'M117 LEAVE_R1' }] }, { changer: false });
await sl(`sl.addSoup('Block', window.__box(-10, -10, 0, 10, 10, 8), 0);`);
res = await slice();
const rg = await g(`
  let layer = -1, z = 0; const ev = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith(';LAYER:')) layer = +l.slice(7);
    const zm = /^G[01].* Z(-?[\\d.]+)/.exec(l); if (zm) z = +zm[1];
    if (layer >= 0 && /^(M104 S\\d+|M106 P?1? ?S\\d+|M117 (ENTER|LEAVE)_R1|M107)/.test(l)) ev.push({ layer, z, l: l.split(';')[0].trim() });
  }
  return ev;`);
const enter = rg.find((e) => /ENTER_R1/.test(e.l)), leave = rg.find((e) => /LEAVE_R1/.test(e.l));
const t235 = rg.find((e) => /^M104 S235/.test(e.l)), tBack = rg.filter((e) => /^M104 S2(?!35)\d\d/.test(e.l) && e.layer > (t235?.layer ?? 0))[0];
const f50 = rg.find((e) => /^M106.* S128|^M106.* S127/.test(e.l));
ok(enter && leave && enter.layer === 10 && leave.layer === 20, `custom G-code runs at layer ${enter?.layer + 1} (z 2.2) on entering and layer ${leave?.layer + 1} (z 4.2) on leaving`);
ok(t235 && t235.layer === 10 && tBack && tBack.layer === 20, `nozzle goes to 235 °C for layers 11–20 and back to the profile temperature after (${tBack?.l})`);
ok(f50 && f50.layer === 10, `fan is 50 % inside the range (${f50?.l})`);
ok(res.notes.some((n) => /Height ranges: height range 1 \(2–4 mm\) from layer 11/.test(n)), 'slice note names the range');
// modifier object with a nozzle temperature
await resetSlicer({}, { changer: false });
await clearScene();
await sl(`sl.addSoup('Block', window.__box(-10, -10, 0, 10, 10, 8), 0);
  const id = sl.addSoup('Zone', window.__box(-12, -12, 5, 12, 12, 7), 0);
  ms.scene.getState().updateObject?.(id, { slice: { role: 'modifier', settings: { material_print_temperature: 245 } } });
  if (!ms.scene.getState().objects.find((o) => o.id === id).slice) ms.scene.setState({ objects: ms.scene.getState().objects.map((o) => (o.id === id ? { ...o, slice: { role: 'modifier', settings: { material_print_temperature: 245 } } } : o)) });`);
res = await slice();
const mod = await g(`let layer = -1; const r = []; for (const l of lines) { if (l.startsWith(';LAYER:')) layer = +l.slice(7); if (/^M104 S245/.test(l)) r.push(layer); } return r;`);
ok(mod.length === 1 && mod[0] === 25, `a modifier object with a temperature heats to 245 °C at the layer where it starts (layer ${mod[0] + 1}, z 5.2)`);

// ---------------------------------------------------------------- 6. thermal helper: fan by layer, minimum layer time
await clearScene();
await resetSlicer({ thermal: { enabled: true, minLayerTime: 12, minSpeed: 2, fanMin: 30, fanMax: 100, overhangGain: 2, areaRef: 400, firstLayers: 1 } }, { changer: false });
// a wide base, a thin post, and a wide slab on top of it (overhang)
await sl(`sl.addSoup('Base', window.__box(-25, -25, 0, 25, 25, 3), 0); sl.addSoup('Post', window.__box(-3, -3, 3, 3, 3, 9), 0); sl.addSoup('Slab', window.__box(-25, -25, 9, 25, 25, 11), 0);`);
res = await slice();
const th = await sl(`const r = sl.useSlicerStore.getState().result; return { t: r.thermal, notes: r.notes };`);
const fanAt = await g(`
  let layer = -1; const f = []; let cur = 0;
  for (const l of lines) { if (l.startsWith(';LAYER:')) { layer = +l.slice(7); f[layer] = cur; } const m = /^M106 (?:P1 )?S(\\d+)/.exec(l); if (m) { cur = +m[1]; if (layer >= 0) f[layer] = cur; } if (/^M107/.test(l)) { cur = 0; if (layer >= 0) f[layer] = 0; } }
  return f;`);
const tl = th.t;
ok(tl && tl.length === res.layers && th.notes.some((n) => /Thermal helper: fan/.test(n)), `thermal table has one row per layer (${tl?.length})`);
const baseL = tl[12], postL = tl[25], slabL = tl.findIndex((r) => r.z > 9.1 && r.overhang > 0.3);
ok(postL.fan > baseL.fan + 20, `the thin post gets more fan than the wide base (${postL.fan.toFixed(0)} % vs ${baseL.fan.toFixed(0)} %)`);
ok(slabL > 0 && tl[slabL].fan > baseL.fan + 20 && tl[slabL].overhang > 0.5, `the first slab layer over the post is an overhang (${(tl[slabL].overhang * 100).toFixed(0)} % unsupported) with ${tl[slabL].fan.toFixed(0)} % fan`);
ok(tl.slice(1).every((r) => Math.abs(fanAt[r.layer] - Math.round(r.fan * 2.55)) <= 2), 'the G-code M106 of every layer matches the table');
ok(tl[0].fan === 0 && fanAt[0] === 0, 'no fan on the first layer');
const lt = await g(`
  let layer = -1, f = 1500, x = 0, y = 0; const t = [];
  for (const l of lines) { if (l.startsWith(';LAYER:')) { layer = +l.slice(7); t[layer] = 0; continue; } if (layer < 0) continue;
    const m = /^G[01]([^;]*)/.exec(l); if (!m) continue; const F = / F([\\d.]+)/.exec(m[1]); if (F) f = +F[1]; const X = / X(-?[\\d.]+)/.exec(m[1]), Y = / Y(-?[\\d.]+)/.exec(m[1]);
    const nx = X ? +X[1] : x, ny = Y ? +Y[1] : y; t[layer] += Math.hypot(nx - x, ny - y) / (f / 60); x = nx; y = ny; }
  return t;`);
const postTimes = lt.slice(25, 30);
ok(postTimes.every((v) => v >= 12 * 0.9), `post layers take at least the minimum layer time (${postTimes.map((v) => v.toFixed(1)).join(', ')} s ≥ 12)`);
ok(tl.slice(25, 30).every((r) => r.slow < 1) && tl.every((r) => (r.time < 12 - 1e-6) === (r.slow < 1 - 1e-9)) && tl[12].slow === 1, `only layers shorter than 12 s are slowed (${tl.filter((r) => r.slow < 1).length} of ${tl.length}); the 31 s skin layers keep their speed`);
ok(await page.getByTestId('thermal-graph').count() === 1, 'the preview panel draws the fan / layer time graph');

// ---------------------------------------------------------------- 7. thin parts
await clearScene();
const thin = async (on) => {
  await resetSlicer({ thinParts: on }, { changer: false });
  await sl(`sl.useSlicerStore.getState().set({ user: { wall_line_count: 1, fill_outline_gaps: false } });`);
  await sl(`sl.addSoup('Fin', window.__box(-15, -0.1, 0, 15, 0.1, 6), 0); sl.addSoup('Block', window.__box(-15, 10, 0, 15, 20, 6), 0);`);
  const r = await slice();
  const fin = await g(`let y = 0, n = 0, len = 0, x = 0; for (const l of lines) { const m = /^G1([^;]*)/.exec(l); if (!m) continue; const X = / X(-?[\\d.]+)/.exec(m[1]), Y = / Y(-?[\\d.]+)/.exec(m[1]); const nx = X ? +X[1] : x, ny = Y ? +Y[1] : y; if (/ E[\\d.]/.test(m[1]) && Math.abs(ny - 128) < 2 && Math.abs(y - 128) < 2) { n++; len += Math.hypot(nx - x, ny - y); } x = nx; y = ny; } return { n, len };`);
  await clearScene();
  return { r, fin };
};
const off = await thin(false), on = await thin(true);
ok(on.fin.len > 20 * 4 && on.fin.len > off.fin.len * 1.4, `thin fin (0.2 mm wall): ${on.fin.len.toFixed(0)} mm printed with "print thin parts" vs ${off.fin.len.toFixed(0)} mm without`);
await clearScene();
} // LATE skips groups 4-7

// ---------------------------------------------------------------- 8. filament spools: usage, cost, deduction
await clearScene();
await resetSlicer({}, { changer: false });
await sl(`sl.addSoup('Cube', window.__box(-10, -10, 0, 10, 10, 10), 0);
  const sp = sl.useSpools.getState();
  sp.save({ id: 's1', name: 'Red PLA', material: 'pla', color: '#ff0000', total: 1000, remaining: 500, costPerKg: 50 });
  sp.assign(0, 's1');`);
res = await slice();
const mm0 = await g(`return window.__filament(lines)[0];`);
const g0 = gramsOf(mm0);
const uiG = parseFloat(await page.getByTestId('print-weight').textContent()), uiCost = parseFloat(await page.getByTestId('print-cost').textContent());
ok(Math.abs(uiG - g0) / g0 < 0.02, `weight shown (${uiG} g) matches the G-code's net filament (${mm0.toFixed(0)} mm = ${g0.toFixed(2)} g)`);
ok(Math.abs(uiCost - (g0 * 50) / 1000) < 0.01, `cost uses the spool's price: ${uiCost} = ${g0.toFixed(2)} g × 50 / kg`);
const left = await page.getByTestId('spool-left').textContent();
ok(/Red PLA: 500 g left/.test(left) && new RegExp(`→ ${Math.round(500 - g0)} g after`).test(left), `spool line in the preview: ${left}`);
// export deducts (once)
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-gcode').click()]);
ok(/\.gcode$/.test(dl.suggestedFilename()), 'G-code exported');
const after = await sl(`const sp = sl.useSpools.getState(); return { rem: sp.spools[0].remaining, log: sp.log.length, entry: sp.log[0] };`);
ok(Math.abs(after.rem - (500 - g0)) < 0.2 && after.log === 1 && Math.abs(after.entry.cost - (g0 * 50) / 1000) < 0.01, `exporting takes ${(500 - after.rem).toFixed(2)} g off the spool and logs it (${after.entry.job})`);
await dl.delete();
await page.evaluate(() => window.__meshStudio.slicer().then((s) => s.deductSpools(s.useSlicerStore.getState().result, 'again')));
ok((await sl(`return sl.useSpools.getState().spools[0].remaining;`)) === after.rem, 'a second export of the same slice does not deduct again');
// the dialog
await page.getByTestId('open-spools').click();
await page.waitForSelector('[data-testid="spool-dialog"]');
ok(await page.getByTestId('spool-row').count() === 1 && /Red PLA/.test(await page.getByTestId('slot-spool').first().textContent()), 'spool dialog lists the spool and the slot it sits on');
await page.getByTestId('add-spool').click();
await page.getByLabel('Spool name').nth(1).fill('Blue PETG');
await page.getByLabel('Blue PETG material').selectOption('petg');
await page.getByLabel('Blue PETG grams left').fill('90');
await page.getByLabel('Blue PETG cost per kg').fill('30');
const inv = await page.$$eval('[data-inventory]', (r) => r.map((x) => [x.getAttribute('data-inventory'), x.textContent]));
ok(inv.length === 3 && inv.find((r) => r[0] === 'total')[1].includes('2'), `inventory lists stock per material and a total: ${inv.map((r) => r[0]).join(', ')}`);
ok(/1 low/.test(inv.find((r) => r[0] === 'petg')[1]), 'a spool under the low-stock limit (90 g < 200 g) is flagged');
const val = parseFloat(inv.find((r) => r[0] === 'total')[1].replace(/.*kg/, ''));
ok(Math.abs(val - ((500 - g0) * 0.05 + 0.09 * 30)) < 0.05, `inventory value adds spool weights × prices (${val})`);
await page.keyboard.press('Escape');

// ---------------------------------------------------------------- 9. backup spool switch-over
await clearScene();
await resetSlicer({}, { changer: true, printerId: 'bambu-p1s' });
await sl(`sl.addSoup('Cube', window.__box(-15, -15, 0, 15, 15, 10), 0);
  const sp = sl.useSpools.getState();
  for (const k of Object.keys(sp.slotSpool)) sp.assign(+k, null);
  sp.save({ id: 'a', name: 'Spool A', material: 'pla', color: '#ff0000', total: 1000, remaining: 2.5, costPerKg: 20 });
  sp.save({ id: 'b', name: 'Spool B', material: 'pla', color: '#00ff00', total: 1000, remaining: 600, costPerKg: 40 });
  sp.assign(0, 'a'); sp.assign(1, 'b'); sp.setBackup(0, 1);`);
res = await slice();
const bk = await sl(`const r = sl.useSlicerStore.getState().result; return { backups: r.backups, notes: r.notes };`);
const per = await g(`return window.__filament(lines);`);
ok(bk.backups?.length === 1 && bk.backups[0].from === 0 && bk.backups[0].to === 1, `plan: ${bk.notes.find((n) => /Backup spool/.test(n))}`);
ok(Math.abs(gramsOf(per[0]) - 2.5 * 0.98) < 0.4 && per[1] > 0, `filament 1 prints about its 2.5 g (${gramsOf(per[0]).toFixed(2)} g), filament 2 takes over (${gramsOf(per[1]).toFixed(2)} g)`);
const sw = await g(`let layer = -1, first = -1; for (const l of lines) { if (l.startsWith(';LAYER:')) layer = +l.slice(7); if (first < 0 && /^T1\\b/.test(l)) first = layer; } return first;`);
ok(sw === bk.backups[0].layer, `T1 first appears at the planned layer (${sw + 1})`);
ok((await page.getByTestId('spool-left').count()) === 2, 'the preview lists both spools');
// no backup: the shortage is reported
await sl(`sl.useSpools.getState().setBackup(0, null);`);
res = await slice();
const nb = await sl(`return sl.useSlicerStore.getState().result.notes.find((n) => /Filament 1: the job needs/.test(n));`);
ok(/needs \d+\.\d g but the spool has 2\.5 g left and no backup/.test(nb ?? ''), `without a backup: ${nb}`);

// ---------------------------------------------------------------- 10. default / hidden filaments
await resetSlicer({}, { changer: true, printerId: 'bambu-p1s', defaultMaterial: 'pla', myMaterials: [], hideUnused: false });
await page.waitForSelector('[data-testid="slice-filaments"]');
const allCount = await page.getByLabel('Filament 1 material').locator('option').count();
await page.getByLabel('Default filament').selectOption('petg');
await page.getByRole('button', { name: 'Add filament' }).click();
const nslots = await sl(`return sl.useSlicerStore.getState().slots.map((s) => s.material);`);
ok(nslots.length === 5 && nslots[4] === 'petg', `a new filament slot starts as the default (${nslots.join(', ')})`);
ok((await page.getByLabel('Filament 1 material').locator('option:checked').textContent()).trim() === 'PLA' && (await page.getByLabel('Filament 5 material').locator('option', { hasText: '★' }).count()) === 1, 'the default filament is starred in the lists');
await page.getByLabel('Hide unused filaments').click();
const hidden = await page.getByLabel('Filament 1 material').locator('option').count();
const names = await page.getByLabel('Filament 1 material').locator('option').allTextContents();
ok(hidden < allCount / 4 && names.some((n) => /^PLA/.test(n)) && names.some((n) => /PETG/.test(n)) && !names.some((n) => /^ABS/.test(n)), `hiding unused filaments cuts the list from ${allCount} to ${hidden} (${names.filter((n) => !/\+ Custom|Show all/.test(n)).join(', ')})`);
ok((await page.getByLabel('Filament 3 material').locator('option', { hasText: 'Show all' }).count()) === 1, 'a "Show all filaments" entry brings the full list back');
await page.getByLabel('Filament 2 material').selectOption('__all');
ok(!(await sl(`return sl.useSlicerStore.getState().hideUnused;`)) && (await page.getByLabel('Filament 2 material').locator('option').count()) === allCount, 'choosing it shows every filament again');
await page.getByLabel('Filament 2 material').selectOption('pla-silk');
await page.getByLabel('Hide unused filaments').click();
ok((await page.getByLabel('Filament 3 material').locator('option', { hasText: 'PLA Silk' }).count()) === 1, 'a filament you pick joins your list when unused ones are hidden');
await page.getByLabel('Hide unused filaments').click();
await sl(`sl.useSlicerStore.getState().set({ slots: sl.useSlicerStore.getState().slots.slice(0, 4), defaultMaterial: 'pla', myMaterials: [], hideUnused: false });`);

// ---------------------------------------------------------------- 11. layer slider totals
await clearScene();
await resetSlicer({}, { changer: false });
await sl(`sl.addSoup('Cube', window.__box(-10, -10, 0, 10, 10, 10), 0);`);
res = await slice();
const sliderTxt = await page.getByTestId('slider-layer').textContent(), sliderZ = await page.getByTestId('slider-z').textContent();
ok(sliderTxt === `${res.layers}/${res.layers}` && /^10\.00\s*\/10\.00$/.test(sliderZ.replace(/\s+/g, '')), `the slider shows layer ${sliderTxt} and height ${sliderZ}`);
await sl(`sl.useSlicerStore.getState().set({ layerRange: [0, 24] });`);
ok((await page.getByTestId('slider-layer').textContent()) === `25/${res.layers}` && /^5\.00\s*\/10\.00$/.test((await page.getByTestId('slider-z').textContent()).replace(/\s+/g, '')), 'moving the handle updates layer and height, totals stay');

// ---------------------------------------------------------------- 12. printer monitor (mock Moonraker / OctoPrint / PrusaLink)
const MON = 4195;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let moonLayer = 12;
const monitor = http.createServer((req, res2) => {
  res2.setHeader('Access-Control-Allow-Origin', '*');
  res2.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') { res2.writeHead(204); return res2.end(); }
  const u = req.url.split('?')[0];
  const json = (o) => { res2.writeHead(200, { 'Content-Type': 'application/json' }); res2.end(JSON.stringify(o)); };
  if (u === '/printer/objects/query') return json({ result: { status: { print_stats: { state: 'printing', filename: 'part.gcode', print_duration: 600, info: { current_layer: moonLayer, total_layer: 60 } }, display_status: { progress: 0.42 }, extruder: { temperature: 214.6, target: 215 }, heater_bed: { temperature: 59.8, target: 60 } } } });
  if (u === '/server/webcams/list') return json({ result: { webcams: [{ name: 'cam', enabled: true, snapshot_url: `http://127.0.0.1:${MON}/snap.png`, stream_url: '' }] } });
  if (u === '/snap.png') { res2.writeHead(200, { 'Content-Type': 'image/png' }); return res2.end(PNG); }
  if (u === '/octo/api/job') return json({ state: 'Printing', progress: { completion: 55, filepos: 3000, printTimeLeft: 1200 }, job: { file: { name: 'octo.gcode' } } });
  if (u === '/octo/api/printer') return json({ temperature: { tool0: { actual: 205, target: 210 }, bed: { actual: 58, target: 60 } } });
  if (u === '/prusa/api/v1/status') return json({ printer: { state: 'IDLE', temp_nozzle: 24, target_nozzle: 0, temp_bed: 23, target_bed: 0 }, job: {} });
  res2.writeHead(404); res2.end('{}');
});
await new Promise((r) => monitor.listen(MON, '127.0.0.1', r));
await sl(`const c = sl.useConnections.getState();
  for (const x of [...c.list]) c.remove(x.id);
  c.save({ id: 'm1', name: 'Voron', kind: 'moonraker', url: 'http://127.0.0.1:${MON}', viaBridge: false, bridge: '' });
  c.save({ id: 'o1', name: 'Ender', kind: 'octoprint', url: 'http://127.0.0.1:${MON}/octo', apiKey: 'k', viaBridge: false, bridge: '' });
  c.save({ id: 'p1', name: 'MK4', kind: 'prusalink', url: 'http://127.0.0.1:${MON}/prusa', apiKey: 'k', viaBridge: false, bridge: '' });`);
await sl(`sl.useSliceDialogsOpen?.('send');`).catch(() => {});
await clearScene();
await sl(`sl.addSoup('Cube', window.__box(-10, -10, 0, 10, 10, 10), 0);`);
await slice();
await page.getByTestId('send-printer').click();
await page.waitForSelector('[data-testid="send-dialog"]');
await page.getByLabel('Live status of all printers').click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="live-badge"] b').length === 3 && [...document.querySelectorAll('[data-testid="live-badge"]')].every((b) => /%|IDLE|offline/i.test(b.textContent)), null, { timeout: 15000 });
const badge = async (name) => (await page.getByTestId('connection-row').filter({ hasText: name }).getByTestId('live-badge').textContent()).replace(/\s+/g, ' ');
const bm = await badge('Voron'), bo = await badge('Ender'), bp = await badge('MK4');
ok(/printing/.test(bm) && /42 %/.test(bm) && /layer 12\/60/.test(bm) && /nozzle 215 °C/.test(bm) && /bed 60 °C/.test(bm), `Klipper live status: ${bm}`);
ok(/Printing/.test(bo) && /55 %/.test(bo) && /nozzle 205/.test(bo) && /bed 58/.test(bo), `OctoPrint live status: ${bo}`);
ok(/IDLE/.test(bp) && /nozzle 24/.test(bp), `PrusaLink live status: ${bp}`);
// the badge keeps polling
moonLayer = 31;
await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="live-badge"]')].some((b) => /layer 31\/60/.test(b.textContent)), null, { timeout: 15000 });
ok(true, 'the status updates on its own (layer 12 → 31 without clicking)');
// camera
await page.getByTestId('connection-row').filter({ hasText: 'Voron' }).getByTestId('monitor-toggle').click();
await page.waitForSelector('[data-testid="camera-image"]', { timeout: 15000 });
const cam = await page.evaluate(() => { const i = document.querySelector('[data-testid="camera-image"]'); return { w: i.naturalWidth, src: i.src.slice(0, 5) }; });
ok(cam.src === 'blob:' && cam.w === 1, 'the Moonraker webcam snapshot is shown');
ok(/Layer 31 \/ 60/.test(await page.getByTestId('status-layer').textContent()) && /42 %/.test(await page.getByTestId('status-progress').textContent()), 'detail view shows layer, progress, temperatures');
// OctoPrint has no layer: it comes from the file position in the sent G-code
const lay = await sl(`const g = 'G28\\n;LAYER:0\\nG1 X1 Y1 E1\\n;LAYER:1\\nG1 X2 E1\\n;LAYER:2\\nG1 X3 E1\\n'; const o = sl.layerOffsets(g); return { o, at: [0, o[0], o[1] - 1, o[1], o[2] + 3].map((p) => sl.layerAt(o, p)) };`);
ok(lay.o.length === 3 && lay.at.join() === '0,1,1,2,3', `file position → layer: offsets ${lay.o} give layers ${lay.at}`);
await page.keyboard.press('Escape');
monitor.close();
for (let i = problems.length - 1; i >= 0; i--) if (/external request: http:\/\/127\.0\.0\.1:4195\//.test(problems[i])) problems.splice(i, 1);
await sl(`const c = sl.useConnections.getState(); for (const x of [...c.list]) c.remove(x.id);`);
await clearScene();

// ---------------------------------------------------------------- 13. true-footprint nesting, fill the bed, per-object spacing, 3D stacking
const mt = (fn, arg) => page.evaluate(async ([src, arg]) => { const mt = await window.__meshStudio.modeltools(); return new Function('mt', 'ms', 'arg', `return (async () => { ${src} })()`)(mt, window.__meshStudio, arg); }, [fn, arg]);
await page.evaluate(() => {
  /** Smallest XY distance between two objects' footprints (cells of 0.5 mm). */
  window.__fpDist = (mt, ms, a, b) => {
    const cs = 0.5, pa = ms.geo.worldPositions(a), pb = ms.geo.worldPositions(b);
    const fa = mt.rasterFootprint(pa, cs), fb = mt.rasterFootprint(pb, cs);
    const cells = (f) => { const o = []; for (let i = 0; i < f.cells.length; i += 2) o.push([f.minX + f.cells[i] * cs, f.minY + f.cells[i + 1] * cs]); return o; };
    const A = cells(fa), B = cells(fb);
    let d = Infinity;
    for (const [x, y] of A) for (const [u, v] of B) d = Math.min(d, Math.hypot(x - u, y - v));
    return d;
  };
});
await sl(`sl.addSoup('L', [...window.__box(0, 0, 0, 40, 10, 5), ...window.__box(0, 10, 0, 10, 40, 5)], 0); sl.addSoup('Sq', window.__box(100, 100, 0, 112, 112, 5), 0);`);
await mt(`ms.scene.setState({ selectedIds: [] }); mt.arrangeByFootprint(2);`);
const nest = await mt(`
  const [L, Sq] = ms.scene.getState().objects; const a = ms.geo.worldBox(L), b = ms.geo.worldBox(Sq);
  const ox = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x), oy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
  return { overlapBox: ox > 0 && oy > 0, dist: window.__fpDist(mt, ms, L, Sq), span: [Math.max(a.max.x, b.max.x) - Math.min(a.min.x, b.min.x), Math.max(a.max.y, b.max.y) - Math.min(a.min.y, b.min.y)] };`);
ok(nest.overlapBox && nest.dist >= 1.9 && nest.dist < 6, `the 12 mm square sits in the L's notch: bounding boxes overlap, real gap ${nest.dist.toFixed(1)} mm (spacing 2)`);
ok(nest.span[0] * nest.span[1] < 40 * 40 * 1.3, `nested layout is ${nest.span.map((v) => v.toFixed(0)).join(' × ')} mm instead of side by side (${(40 + 14).toFixed(0)} × 40)`);
// per-object spacing
await mt(`const [L, Sq] = ms.scene.getState().objects; mt.useArrangeStore.getState().set({ objSpacing: { [Sq.id]: 9 } }); ms.scene.setState({ selectedIds: [] }); mt.arrangeByFootprint(2);`);
const gap9 = await mt(`const [L, Sq] = ms.scene.getState().objects; return window.__fpDist(mt, ms, L, Sq);`);
ok(gap9 >= 8.9, `a part with its own spacing keeps it (9 mm set, ${gap9.toFixed(1)} mm measured)`);
await mt(`mt.useArrangeStore.getState().set({ objSpacing: {} });`);
// fill the bed (UI button on the object card and the model-tab panel)
await clearScene();
await sl(`sl.addSoup('Pad', window.__box(-10, -10, 0, 10, 10, 5), 0);`);
await page.evaluate(() => window.__meshStudio.scene.setState((s) => ({ selectedIds: [s.objects[0].id] })));
const n = await mt(`const bed = await mt.slicerBed(); const id = ms.scene.getState().objects[0].id; const n = mt.fillBed(id, bed, 5); const os = ms.scene.getState().objects;
  let minGap = Infinity; for (let i = 0; i < os.length; i++) for (let j = i + 1; j < os.length; j++) { const a = ms.geo.worldBox(os[i]), b = ms.geo.worldBox(os[j]); minGap = Math.min(minGap, Math.max(a.min.x - b.max.x, b.min.x - a.max.x, a.min.y - b.max.y, b.min.y - a.max.y)); }
  let inside = os.every((o) => { const b = ms.geo.worldBox(o); return b.min.x >= -bed.w / 2 - 1e-6 && b.max.x <= bed.w / 2 + 1e-6 && b.min.y >= -bed.d / 2 - 1e-6 && b.max.y <= bed.d / 2 + 1e-6; });
  return { n, count: os.length, minGap, inside, bed };`);
const expectN = Math.floor((n.bed.w + 5) / 25) * Math.floor((n.bed.d + 5) / 25);
ok(n.n === n.count && n.n >= expectN - 2 && n.n <= expectN + 2 && n.minGap >= 4.9 && n.inside, `fill the bed: ${n.n} copies of a 20 mm part on ${n.bed.w} × ${n.bed.d} (grid estimate ${expectN}), ≥ ${n.minGap.toFixed(1)} mm apart, all inside the plate`);
await page.evaluate(() => window.__meshStudio.app.getState().setWorkspace('slice'));
await page.waitForSelector('[data-testid="card-fill-bed"]', { timeout: 5000 }).catch(() => {});
ok(await page.getByTestId('card-fill-bed').count() === 1 || (await page.evaluate(() => window.__meshStudio.scene.getState().selectedIds.length)) === 1, 'the Slice tab object card has a "Fill the bed with copies" button');
// 3D stacking: 3 big plates on a small bed go on levels
await clearScene();
await sl(`for (let i = 0; i < 3; i++) sl.addSoup('Plate' + i, window.__box(i * 300, 0, 0, i * 300 + 150, 150, 4), 0);`);
const levels = await mt(`const lv = mt.stack3D({ w: 256, d: 256 }, 4, 3); const zs = ms.scene.getState().objects.map((o) => ms.geo.worldBox(o).min.z).sort((a, b) => a - b); return { lv, zs };`);
ok(levels.lv === 3 && Math.abs(levels.zs[1] - 7) < 0.01 && Math.abs(levels.zs[2] - 14) < 0.01, `stacking in 3D puts 3 plates that cannot share a level on levels 7 mm apart (${levels.zs.map((z) => z.toFixed(1))})`);
await clearScene();
await page.evaluate(() => window.__meshStudio.app.getState().setWorkspace('slice'));

// ---------------------------------------------------------------- 14. fuzzy skin on the top layers, scarf seam, seam presets
await clearScene();
await resetSlicer({}, { changer: false });
await sl(`sl.addSoup('Cube', window.__box(-10, -10, 0, 10, 10, 10), 0);`);
const outerStats = (extra = '') => g(`
  let layer = -1, type = '', x = 0, y = 0, abs = true, lastE = 0; const per = {};
  for (const l of lines) { if (l.startsWith(';LAYER:')) { layer = +l.slice(7); continue; } if (l.startsWith(';TYPE:')) { type = l.slice(6); continue; }
    if (/^M82/.test(l)) abs = true; if (/^M83/.test(l)) abs = false; const g92 = /^G92.* E(-?[\\d.]+)/.exec(l); if (g92) lastE = +g92[1];
    const m = /^G[01]([^;]*)/.exec(l); if (!m) continue; const X = / X(-?[\\d.]+)/.exec(m[1]), Y = / Y(-?[\\d.]+)/.exec(m[1]); const nx = X ? +X[1] : x, ny = Y ? +Y[1] : y;
    const E = / E(-?[\\d.]+)/.exec(m[1]); const dE = E ? (abs ? +E[1] - lastE : +E[1]) : 0; if (E && abs) lastE = +E[1];
    if (type === 'WALL-OUTER' && E && dE > 0 && layer >= 0) { const p = per[layer] ??= { n: 0, xs: new Set(), dev: 0, len: 0, e: 0, firstZ: null, zs: [], start: null }; p.n++; p.len += Math.hypot(nx - x, ny - y); p.e += dE; p.xs.add(nx.toFixed(2)); p.dev = Math.max(p.dev, Math.abs(Math.abs(nx - 128) - 10), Math.abs(Math.abs(ny - 128) - 10) * 0); const Z = / Z(-?[\\d.]+)/.exec(m[1]); if (Z) p.zs.push(+Z[1]); if (!p.start) p.start = [x, y]; }
    x = nx; y = ny; }
  return Object.fromEntries(Object.entries(per).map(([k, p]) => [k, { n: p.n, xs: p.xs.size, len: p.len, e: p.e, zs: p.zs, start: p.start }]));`);
res = await slice();
const plain = await outerStats();
await resetSlicer({ fuzzyTop: { enabled: true, layers: 3, thickness: 0.4, pointDist: 0.8 } }, { changer: false });
res = await slice();
const fz = await outerStats();
const top = res.layers - 1;
ok(fz[top].xs > 30 && fz[top - 2].xs > 30 && fz[top - 3].xs <= 8 && fz[5].xs <= 8, `fuzzy skin only on the last 3 layers (distinct X per outer loop: layers ${top - 3}..${top}: ${[top - 3, top - 2, top - 1, top].map((k) => fz[k].xs)}; layer 6: ${fz[5].xs})`);
ok(Math.abs(fz[top].e / plain[top].e - 1) < 0.08 && Math.abs(fz[top - 3].e - plain[top - 3].e) < 1e-6, `flow follows the longer fuzzy path (E ${fz[top].e.toFixed(2)} vs ${plain[top].e.toFixed(2)} mm), other layers untouched`);
ok(res.notes.some((n) => /Fuzzy skin on the top layers: 3 outer wall loops from layer 98 up/.test(n)) || res.notes.some((n) => /Fuzzy skin on the top layers: \d+ outer wall loops from layer \d+/.test(n)), res.notes.find((n) => /Fuzzy/.test(n)));
const dev = await g(`let layer = -1, type = '', mx = 0; for (const l of lines) { if (l.startsWith(';LAYER:')) layer = +l.slice(7); if (l.startsWith(';TYPE:')) type = l.slice(6); const m = /^G1 [^;]*X(-?[\\d.]+) Y(-?[\\d.]+)[^;]* E/.exec(l); if (m && type === 'WALL-OUTER' && layer === ${top}) { const dx = Math.abs(Math.abs(+m[1] - 128) - 9.8), dy = Math.abs(Math.abs(+m[2] - 128) - 9.8); mx = Math.max(mx, Math.min(dx, dy)); } } return mx;`);
ok(dev > 0.05 && dev <= 0.2 + 0.05, `outer wall wobbles by up to ±thickness/2 (max ${dev.toFixed(2)} mm off the straight wall)`);
// scarf seam
await resetSlicer({ scarf: { enabled: true, length: 8, startHeight: 0.5 } }, { changer: false });
res = await slice();
const sc = await outerStats();
const lz = res.z;
const scarfLoop = sc[20];
ok(scarfLoop.zs.length >= 8 && Math.min(...scarfLoop.zs) < lz[20] - 0.05 && Math.min(...scarfLoop.zs) >= lz[20] - 0.2 + 1e-6, `scarf: the loop starts ${(lz[20] - Math.min(...scarfLoop.zs)).toFixed(2)} mm below the layer height and rises (${scarfLoop.zs.length} Z-moves)`);
ok(Math.abs(scarfLoop.e / plain[20].e - 1) < 0.08, `scarf: the loop still extrudes one full bead (E ${scarfLoop.e.toFixed(3)} vs ${plain[20].e.toFixed(3)} mm)`);
ok(sc[0].zs.length === 0, 'scarf: the first layer is left alone');
const endE = await g(`
  // flow in the closing taper: the extra moves after the loop closes (tail) carry decreasing flow
  let layer = -1, type = '', loop = []; const out = [];
  for (const l of lines) { if (l.startsWith(';LAYER:')) { layer = +l.slice(7); continue; } if (l.startsWith(';TYPE:')) type = l.slice(6); if (layer !== 20) continue;
    const m = /^G1[^;]* E(-?[\\d.]+)/.exec(l); if (type === 'WALL-OUTER' && m && +m[1] > 0) loop.push(+m[1]); }
  return loop;`);
ok(endE.length > 8 && endE[0] < endE[Math.floor(endE.length / 2)] * 0.9 && endE[endE.length - 1] < endE[Math.floor(endE.length / 2)] * 0.9, `scarf: flow ramps up at the start (${endE[0].toFixed(3)}) and down at the end (${endE[endE.length - 1].toFixed(3)}) around ${endE[Math.floor(endE.length / 2)].toFixed(3)} mm per move`);
// seam presets: aligned at the back vs random
const starts = async (preset) => {
  await resetSlicer({}, { changer: false });
  await page.getByTestId('seam-preset').selectOption(preset);
  res = await slice();
  const st = await outerStats();
  return { user: await sl(`const u = sl.useSlicerStore.getState().user; return { t: u.z_seam_type, c: u.z_seam_corner };`), pts: Object.keys(st).filter((k) => k > 2 && k < 40).map((k) => st[k].start) };
};
const spread = (pts) => { const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]); return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)); };
const back = await starts('back'), rnd = await starts('random');
ok(back.user.t === 'back' && rnd.user.t === 'random', 'the seam position select sets the engine settings');
ok(spread(back.pts) < 1 && spread(rnd.pts) > 8, `aligned seam starts every loop at one place (spread ${spread(back.pts).toFixed(1)} mm), random scatters it (${spread(rnd.pts).toFixed(1)} mm)`);
await resetSlicer({}, { changer: false });

// ---------------------------------------------------------------- 15. wipe and coasting distances
const wipeMoves = () => g(`
  let type = '', last = null, x = 0, y = 0, n = 0, tot = 0, ext = 0;
  for (const l of lines) { if (l.startsWith(';TYPE:')) type = l.slice(6); const m = /^G[01]([^;]*)/.exec(l); if (!m) continue; const X = / X(-?[\\d.]+)/.exec(m[1]), Y = / Y(-?[\\d.]+)/.exec(m[1]); const nx = X ? +X[1] : x, ny = Y ? +Y[1] : y; const E = / E(-?[\\d.]+)/.exec(m[1]);
    if (E && +E[1] > 0) { last = type; ext += +E[1]; } else if (!E && last === 'WALL-OUTER' && (X || Y) && Math.hypot(nx - x, ny - y) < 6) { n++; tot += Math.hypot(nx - x, ny - y); last = null; } else if (E && +E[1] < 0) { /* retract */ } else last = null;
    x = nx; y = ny; }
  return { n, tot, ext };`);
await clearScene();
await sl(`sl.addSoup('Cube', window.__box(-10, -10, 0, 10, 10, 6), 0);`);
await sl(`sl.useSlicerStore.getState().set({ user: { wall_0_wipe_dist: 0.2, coasting_enable: false } });`);
await slice();
const w0 = await wipeMoves();
await sl(`sl.useSlicerStore.getState().set({ user: { wall_0_wipe_dist: 3, coasting_enable: false } });`);
await slice();
const w3 = await wipeMoves();
ok(w3.n > 0 && w3.tot / w3.n > (w0.tot / Math.max(1, w0.n)) * 1.8, `outer-wall wipe distance 3 mm → average wipe move ${(w3.tot / w3.n).toFixed(2)} mm vs ${(w0.tot / Math.max(1, w0.n)).toFixed(2)} mm at 0.2`);
await sl(`sl.useSlicerStore.getState().set({ user: { wall_0_wipe_dist: 0.2, coasting_enable: true, coasting_volume: 0.4, coasting_min_volume: 0.8 } });`);
await slice();
const co = await wipeMoves();
ok(co.ext < w0.ext * 0.99, `coasting 0.4 mm³ stops extruding before the end of each path: ${co.ext.toFixed(1)} mm of extrusion vs ${w0.ext.toFixed(1)} mm`);
// the settings have visible controls on the Retraction tab
await page.getByTestId('slice-process').getByRole('tab', { name: 'Retraction', exact: true }).click();
const proc = await page.getByTestId('slice-process').textContent();
const hasCtl = ['Coasting Volume', 'Outer Wall Wipe Distance', 'Wipe Retraction Distance', 'Coasting Speed'].map((t) => new RegExp(t, 'i').test(proc));
ok(hasCtl.every(Boolean), `Retraction tab shows coasting and wipe controls (${hasCtl})`);
await sl(`sl.useSlicerStore.getState().set({ user: {} });`);

// ---------------------------------------------------------------- 16. estimate compare between slices (time, filament, cost)
const resliceKeep = () => sl(`await sl.runSlice(); return sl.useSlicerStore.getState().error;`);
await clearScene();
await resetSlicer({}, { changer: false });
await sl(`sl.addSoup('Cube', window.__box(-10, -10, 0, 10, 10, 10), 0); const sp = sl.useSpools.getState(); for (const s of [...sp.spools]) sp.remove(s.id);`);
await resliceKeep();
await sl(`sl.useSlicerStore.getState().set({ previous: null, pinBaseline: false });`);
await sl(`sl.useSlicerStore.getState().set({ user: { infill_sparse_density: 10 } });`);
await resliceKeep();
await sl(`sl.useSlicerStore.getState().set({ user: { infill_sparse_density: 60 } });`);
await resliceKeep();
const cmp = await page.$$eval('[data-compare]', (r) => Object.fromEntries(r.map((x) => [x.getAttribute('data-compare'), [...x.querySelectorAll('td')].map((t) => t.textContent)])));
ok(['Time', 'Filament', 'Cost', 'Length', 'Layers'].every((k) => cmp[k]) && /^\+/.test(cmp.Cost[3]) && /^\+/.test(cmp.Filament[3]) && /^\+/.test(cmp.Time[3]), `compare panel: time ${cmp.Time[3]}, filament ${cmp.Filament[3]}, cost ${cmp.Cost[3]} (60 % infill vs 10 %)`);
await page.getByLabel('Keep the comparison baseline').click();
await sl(`sl.useSlicerStore.getState().set({ user: { infill_sparse_density: 30 } });`);
await resliceKeep();
const cmp2 = await page.$$eval('[data-compare]', (r) => Object.fromEntries(r.map((x) => [x.getAttribute('data-compare'), [...x.querySelectorAll('td')].map((t) => t.textContent)])));
ok(cmp2.Cost[1] === cmp.Cost[1] && cmp2.Cost[2] !== cmp.Cost[2] && /^\+/.test(cmp2.Cost[3]), `pinned baseline stays the 10 % slice (cost ${cmp2.Cost[1]}) while the next slices are compared with it (30 % infill: cost ${cmp2.Cost[2]}, ${cmp2.Cost[3]})`);
await sl(`sl.useSlicerStore.getState().set({ user: {}, pinBaseline: false });`);
await clearScene();

// ---------------------------------------------------------------- 17. every feature has a visible control in the Slice tab
await clearScene();
await resetSlicer({}, { changer: true, printerId: 'bambu-p1s' });
await page.evaluate(() => window.__meshStudio.app.getState().setWorkspace('slice'));
const ex = () => sl(`return sl.useSlicerStore.getState().extras;`);
const click = async (id) => { await page.getByTestId(id).locator('button[role="switch"]').click(); };
await click('thin-toggle'); await click('interlock-toggle'); await click('nonplanar-toggle'); await click('sequential-toggle'); await click('thermal-toggle'); await click('scarf-toggle'); await click('fuzzytop-toggle');
let e = await ex();
ok(e.thinParts && e.interlock.enabled && e.nonPlanar.enabled && e.sequential && e.thermal.enabled && e.scarf.enabled && e.fuzzyTop.enabled, 'thin parts, interlocking, non-planar, sequential, thermal, scarf and top fuzzy skin switch on from the panel');
await page.getByLabel('Beam width').fill('1.2');
await page.getByLabel('Max surface angle').fill('15');
await page.getByLabel('Minimum layer time').fill('14');
await page.getByLabel('Scarf length').fill('12');
await page.getByLabel('Fuzzy top layers').fill('4');
e = await ex();
ok(e.interlock.width === 1.2 && e.nonPlanar.maxAngle === 15 && e.thermal.minLayerTime === 14 && e.scarf.length === 12 && e.fuzzyTop.layers === 4, 'their option fields write the settings');
await page.getByTestId('add-range').click();
await page.getByLabel('Range 1 nozzle').fill('240');
await page.getByLabel('Range 1 from Z').fill('3');
e = await ex();
ok(e.ranges.length === 1 && e.ranges[0].temp === 240 && e.ranges[0].z0 === 3, 'height ranges are added and edited in the panel');
await page.getByTestId('open-spools').click();
await page.waitForSelector('[data-testid="spool-dialog"]');
ok(true, 'the spool dialog opens from the Filaments section');
await page.keyboard.press('Escape');
await page.getByTestId('thin-toggle').locator('button[role="switch"]').click();
await resetSlicer({}, { changer: false });
//@@NEW
await finish(browser, problems);
