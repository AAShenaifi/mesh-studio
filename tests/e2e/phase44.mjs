// Phase 44: CAD Assembly tab — insert parts, mate them (fastened / slider / revolute), BOM, explode.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => { localStorage.removeItem('mesh-studio:cad-doc'); localStorage.removeItem('mesh-studio:cad-asm'); });
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-toolbar"]', { timeout: 30000 });
await page.evaluate(async () => {
  window.__cad = await window.__meshStudio.cad();
  const s = window.__cad.useCadStore.getState();
  s.setDoc('t', { ...s.doc, name: 'Block', features: [
    { id: 'b1', type: 'primitive', name: 'Box 1', shape: 'box', a: '20', b: '20', c: '20', position: ['0', '0', '0'], mode: 'new' },
  ] });
});
await page.waitForFunction(() => window.__cad.useCadStore.getState().build?.bodies.length >= 1, null, { timeout: 90000 });

ok(await page.isVisible('[data-testid="cad-tab-assembly"]'), 'Assembly tab exists in the CAD document tabs');
await page.click('[data-testid="cad-tab-assembly"]');
await page.waitForSelector('[data-testid="asm-workspace"]');
ok(!(await page.isVisible('[data-testid="cad-toolbar"]')), 'part toolbar is hidden in the assembly tab');
ok(await page.isVisible('text=Empty assembly'), 'empty assembly hint');

await page.click('[data-testid="asm-add-current"]');
await page.click('[data-testid="asm-add-instance"]');
await page.waitForFunction(() => { const s = window.__cad.useAsm.getState(); return s.asm.instances.length === 2 && Object.values(s.builds).filter(Boolean).length === 1; }, null, { timeout: 90000 });
ok((await page.$$('[data-testid="asm-instances"] li')).length === 2, 'two instances listed');
const grounded = await page.evaluate(() => window.__cad.useAsm.getState().asm.instances.map((i) => i.fixed));
ok(grounded[0] === true && grounded[1] === false, 'first instance is grounded');
ok(await page.isVisible('[data-testid="asm-mate-fastened"]') && !(await page.$eval('[data-testid="asm-mate-fastened"]', (b) => b.disabled)), 'mate buttons enable with two instances');
ok(/g$/.test(await page.textContent('[data-testid="asm-total-mass"]')), 'BOM shows total mass');
await shot(page, 'p44-two-blocks');

// solver: top of A meets bottom of B
const r = await page.evaluate(() => {
  const st = window.__cad.useAsm.getState();
  const [a, b] = st.asm.instances;
  const body = st.builds[a.partId].bodies[0];
  const top = body.faces.find((f) => f.type === 'PLANE' && f.normal[2] > 0.9);
  const bot = body.faces.find((f) => f.type === 'PLANE' && f.normal[2] < -0.9);
  const m1 = window.__cad.addMate('fastened', { inst: a.id, kind: 'plane', origin: top.center, dir: top.normal }, { inst: b.id, kind: 'plane', origin: bot.center, dir: bot.normal });
  const res = window.__cad.solveAssembly(window.__cad.useAsm.getState().asm);
  const pb = res.poses[b.id];
  return { issues: res.issues, pos: pb.pos, topZ: top.center[2], botZ: bot.center[2], loose: res.loose, m: m1.id };
});
ok(Object.keys(r.issues).length === 0, 'fastened mate solves without issues');
ok(Math.abs(r.pos[2] + r.botZ - r.topZ) < 1e-6, `B's bottom face sits on A's top (B z = ${r.pos[2].toFixed(2)})`);
ok(r.loose.length === 0, 'no loose parts after the mate');
ok((await page.$$('[data-testid="asm-mates"] li')).length === 1, 'mate is listed');

// gap / offset
await page.click('[data-testid="asm-mates"] li button');
await page.waitForSelector('[data-testid="asm-mate-props"]');
await page.fill('[data-testid="asm-mate-offset"]', '15');
await page.waitForTimeout(200);
const z2 = await page.evaluate(() => { const st = window.__cad.useAsm.getState(); const res = window.__cad.solveAssembly(st.asm); return res.poses[st.asm.instances[1].id].pos[2]; });
ok(Math.abs(z2 - (r.pos[2] + 15)) < 1e-6, 'offset slider moves B along the mate normal (z + 15)');

// revolute: spins B about the normal, keeps the connector origin fixed
const rev = await page.evaluate(() => {
  const st = window.__cad.useAsm.getState();
  const m = st.asm.mates[0];
  window.__cad.useAsm.getState().commit({ ...st.asm, mates: [{ ...m, type: 'revolute', offset: 0, angle: 90 }] });
  const a2 = window.__cad.useAsm.getState().asm;
  const res = window.__cad.solveAssembly(a2);
  const p = res.poses[a2.instances[1].id];
  const q = p.q;
  return { z: p.pos[2], qz: Math.abs(q[2]), qw: Math.abs(q[3]) };
});
ok(Math.abs(rev.qz - Math.SQRT1_2) < 1e-3 && Math.abs(rev.qw - Math.SQRT1_2) < 1e-3, 'revolute 90° rotates B a quarter turn about the axis');

// redundant mate gets flagged
const red = await page.evaluate(() => {
  const st = window.__cad.useAsm.getState();
  const m = st.asm.mates[0];
  window.__cad.useAsm.getState().commit({ ...st.asm, mates: [m, { ...m, id: 'dup', name: 'dup' }] });
  return window.__cad.solveAssembly(window.__cad.useAsm.getState().asm).issues.dup;
});
ok(/Redundant/.test(red ?? ''), 'a second mate between the same fixed parts is reported as redundant');

// explode
await page.evaluate(() => window.__cad.useAsm.getState().commit({ ...window.__cad.useAsm.getState().asm, mates: window.__cad.useAsm.getState().asm.mates.slice(0, 1) }));
await page.fill('[data-testid="asm-explode"]', '1');
await page.waitForTimeout(300);
await shot(page, 'p44-exploded');

// face pick flow in the UI
await page.fill('[data-testid="asm-explode"]', '0');
await page.evaluate(() => { const s = window.__cad.useAsm.getState(); window.__cad.useAsm.getState().commit({ ...s.asm, mates: [] }); });
await page.click('[data-testid="asm-mate-slider"]');
ok(await page.isVisible('[data-testid="asm-pick-hint"]'), 'mate picking shows a hint');
await page.keyboard.press('Escape');
ok(!(await page.isVisible('[data-testid="asm-pick-hint"]')), 'Esc cancels mate picking');

// survives reload (autosave)
await page.reload();
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-workspace"]');
await page.evaluate(async () => { window.__cad = await window.__meshStudio.cad(); });
await page.click('[data-testid="cad-tab-assembly"]');
ok((await page.$$('[data-testid="asm-instances"] li')).length === 2, 'assembly is restored after reload');

const before = await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.length);
await page.keyboard.press('Control+z');
ok((await page.evaluate(() => window.__cad.useCadStore.getState().doc.features.length)) === before, 'Ctrl+Z in the assembly does not undo part edits');
await page.click('[data-testid="cad-tab-part"]');
ok(await page.isVisible('[data-testid="cad-toolbar"]'), 'back to the Part Studio');
await finish(browser, problems);
