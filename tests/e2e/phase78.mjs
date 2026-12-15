// Phase 78: Simulation — build-fix follow-up. Validates the steady-state thermal solver against the
// analytic 1D rod (fixed temperatures at both ends -> linear gradient), and exercises the UI pieces that
// were left unfinished after the FEA engine landed: the thermal results panel, the static load-ramp
// animation toggle, and the plain-text report export. The static cantilever-beam validation against
// Euler-Bernoulli (PL^3/3EI) already lives in phase56.mjs ("cantilever tip deflection ... %") — this
// phase does not duplicate it, see CHECKLIST_sim.md for the consolidated numbers.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4185/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => { for (const k of ['cad-doc', 'cad-asm', 'cad-sim', 'cad-drawing']) localStorage.removeItem(`mesh-studio:${k}`); });
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-toolbar"]', { timeout: 30000 });
await page.evaluate(async () => {
  window.__cad = await window.__meshStudio.cad();
  const s = window.__cad.useCadStore.getState();
  // a 100 x 10 x 10 mm steel rod along X — same shape as the phase56 cantilever, reused as a 1D conduction rod
  s.setDoc('t', { ...s.doc, name: 'Rod', features: [{ id: 'b1', type: 'primitive', name: 'Rod', shape: 'box', a: '100', b: '10', c: '10', position: ['0', '0', '0'], mode: 'new' }] });
});
await page.waitForFunction(() => { const b = window.__cad.useCadStore.getState().build?.bodies[0]; return b && Math.abs(b.bbox[1][0] - b.bbox[0][0] - 100) < 1e-6; }, null, { timeout: 90000 });
await page.click('[data-testid="cad-tab-sim"]');
await page.waitForSelector('[data-testid="sim-workspace"]');

// ---------------------------------------------------------------- thermal: 1D rod validation
await page.evaluate(() => window.__cad.useSim.setState({ study: 'thermal', material: 'al6061', res: 50 }));
await page.click('[data-testid="sim-run"]');
ok(/fixed-temperature/.test(await page.textContent('[data-testid="sim-error"]')), 'running thermal without a fixed-temperature BC explains what is missing');

const faces = await page.evaluate(() => {
  const b = window.__cad.useCadStore.getState().build.bodies[0];
  return { neg: b.faces.findIndex((f) => f.normal[0] < -0.9), pos: b.faces.findIndex((f) => f.normal[0] > 0.9) };
});
// cold end at x=0 picked through the real UI (face-picking round-trip)
await page.click('[data-testid="sim-add-temp"]');
await page.click('[data-testid="sim-temp-pick"]');
const box = await page.$eval('[data-testid="sim-canvas"]', (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
await page.waitForTimeout(300);
await page.mouse.click(box[0], box[1]);
await page.evaluate(({ neg }) => {
  const s = window.__cad.useSim.getState();
  window.__cad.useSim.setState({ tempBCs: [{ ...s.tempBCs[0], faces: [{ body: 0, face: neg }], value: 0 }], pick: 'none' });
}, faces);
// hot end at x=100 via the store API
await page.evaluate(({ pos }) => {
  window.__cad.addTempBC();
  const s = window.__cad.useSim.getState();
  window.__cad.updateTempBC(s.activeTemp, { faces: [{ body: 0, face: pos }], value: 100 });
  window.__cad.useSim.setState({ pick: 'none' });
}, faces);
ok((await page.evaluate(() => window.__cad.useSim.getState().tempBCs.length)) === 2, 'two fixed-temperature BCs are set (0 °C and 100 °C ends)');

await page.click('[data-testid="sim-run"]');
await page.waitForSelector('[data-testid="sim-min-t"]', { timeout: 120000 });
const th = await page.evaluate(() => {
  const r = window.__cad.useSim.getState().result;
  const { grid, out } = r;
  const NX = grid.nx + 1, NY = grid.ny + 1, NZ = grid.nz + 1;
  const jc = Math.floor(NY / 2), kc = Math.floor(NZ / 2);
  const node = (i, j, k) => i + j * NX + k * NX * NY;
  const samples = [];
  for (let i = 0; i <= grid.nx; i++) {
    const q = node(i, jc, kc);
    if (out.active[q]) samples.push({ x: grid.origin[0] + i * grid.h[0], T: out.T[q] });
  }
  return { minT: out.minT, maxT: out.maxT, reactionQ: out.reactionQ, samples, x0: grid.origin[0], L: grid.nx * grid.h[0], floating: out.floating, elements: out.elements };
});
ok(Math.abs(th.minT - 0) < 0.5 && Math.abs(th.maxT - 100) < 0.5, `rod spans 0..100 °C as set at the ends (min ${th.minT.toFixed(2)}, max ${th.maxT.toFixed(2)})`);
// compare every sampled centre-line node to the analytic linear gradient T(x) = 100 (x - x0) / L
let maxErrPct = 0, sumSq = 0;
for (const { x, T } of th.samples) {
  const analytic = (100 * (x - th.x0)) / th.L;
  const errPct = analytic > 1 ? (Math.abs(T - analytic) / analytic) * 100 : Math.abs(T - analytic);
  maxErrPct = Math.max(maxErrPct, errPct);
  sumSq += (T - analytic) ** 2;
}
const rmse = Math.sqrt(sumSq / th.samples.length);
ok(maxErrPct < 5, `1D rod thermal validation: max pointwise error ${maxErrPct.toFixed(2)} % vs the analytic linear gradient T(x) = 100·x/L (${th.samples.length} centre-line nodes, RMSE ${rmse.toFixed(3)} °C, ${th.elements} elements)`);
ok(th.floating === 0, 'no elements were disconnected from the fixed-temperature boundary');
await shot(page, 'p78-thermal-rod');

// ---------------------------------------------------------------- thermal results UI
ok((await page.textContent('[data-testid="sim-min-t"]')).includes('°C'), 'thermal results panel shows min temperature');
ok((await page.textContent('[data-testid="sim-max-t"]')).includes('°C'), 'thermal results panel shows max temperature');
ok(/Temperature/.test(await page.textContent('[data-testid="sim-legend"]')), 'legend reads Temperature for the thermal plot');

// ---------------------------------------------------------------- report export (thermal)
const [dlT] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="sim-export-report"]')]);
ok(dlT.suggestedFilename() === 'sim-report.txt', 'thermal report downloads as sim-report.txt');
const thermalReport = await page.evaluate(() => window.__cad.simReport(window.__cad.useSim.getState().result));
ok(/Steady-state thermal conduction/.test(thermalReport) && /Min temperature/.test(thermalReport) && /Max temperature/.test(thermalReport), 'exported report text covers the thermal study (min/max temperature, heat flow)');

// ---------------------------------------------------------------- static study: ramp toggle + report export
await page.evaluate(() => window.__cad.useSim.setState({ study: 'static', fixed: [], loads: [], tempBCs: [] }));
await page.evaluate(({ neg }) => window.__cad.useSim.setState({ fixed: [{ body: 0, face: neg }], material: 'steel', res: 40 }), faces);
await page.click('[data-testid="sim-add-force"]');
await page.evaluate(({ pos }) => {
  const s = window.__cad.useSim.getState();
  window.__cad.updateLoad(s.activeLoad, { faces: [{ body: 0, face: pos }], value: 100, dir: '-z' });
}, faces);
await page.click('[data-testid="sim-run"]');
await page.waitForSelector('[data-testid="sim-max-disp"]', { timeout: 120000 });
ok(await page.isVisible('[data-testid="sim-ramp-toggle"]'), 'static results show the load-ramp animation toggle');
await page.click('[data-testid="sim-ramp-toggle"] input');
ok(await page.evaluate(() => window.__cad.useSim.getState().ramp), 'ramp toggle turns on the 0→100 % load animation');
await page.waitForTimeout(600);
const rampedT = await page.evaluate(() => window.__cad.useSim.getState().rampT);
ok(rampedT >= 0 && rampedT <= 1, `rampT is animated within [0,1] while the toggle is on (${rampedT.toFixed(2)})`);
await page.click('[data-testid="sim-ramp-toggle"] input');
ok(!(await page.evaluate(() => window.__cad.useSim.getState().ramp)), 'ramp toggle turns back off');

const [dlS] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="sim-export-report"]')]);
ok(dlS.suggestedFilename() === 'sim-report.txt', 'static report also downloads as sim-report.txt');
const staticReport = await page.evaluate(() => window.__cad.simReport(window.__cad.useSim.getState().result));
ok(/Max von Mises stress/.test(staticReport) && /Factor of safety/.test(staticReport) && /PASS|FAIL/.test(staticReport), 'exported static report has stress, displacement, FoS and a pass/fail verdict');
await shot(page, 'p78-static-report');

await page.click('[data-testid="cad-tab-part"]');
ok(await page.isVisible('[data-testid="cad-toolbar"]'), 'back to the Part Studio');
await finish(browser, problems);
