// Phase 56: assembly motion + simulation — mate limits, drag-to-move, gear / rack / screw relations, motion study
// (timeline, MP4 + PNG export), interference + clearance, exploded-view steps, and voxel FEA (static + modal)
// validated against an analytic cantilever.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => { for (const k of ['cad-doc', 'cad-asm', 'cad-sim', 'cad-drawing']) localStorage.removeItem(`mesh-studio:${k}`); });
await page.click('[data-workspace="cad"]');
await page.waitForSelector('[data-testid="cad-toolbar"]', { timeout: 30000 });
await page.evaluate(async () => {
  window.__cad = await window.__meshStudio.cad();
  const s = window.__cad.useCadStore.getState();
  s.setDoc('t', { ...s.doc, name: 'Block', features: [{ id: 'b1', type: 'primitive', name: 'Box 1', shape: 'box', a: '20', b: '20', c: '20', position: ['0', '0', '0'], mode: 'new' }] });
});
await page.waitForFunction(() => window.__cad.useCadStore.getState().build?.bodies.length >= 1, null, { timeout: 90000 });
await page.click('[data-testid="cad-tab-assembly"]');
await page.click('[data-testid="asm-add-current"]');
await page.click('[data-testid="asm-add-instance"]');
await page.click('[data-testid="asm-add-instance"]');
await page.waitForFunction(() => { const s = window.__cad.useAsm.getState(); return s.asm.instances.length === 3 && Object.values(s.builds).filter(Boolean).length === 1; }, null, { timeout: 90000 });

// ---------------------------------------------------------------- mate limits
const lim = await page.evaluate(() => {
  const C = window.__cad, st = C.useAsm.getState();
  const [a, b, c] = st.asm.instances;
  const body = st.builds[a.partId].bodies[0];
  const top = body.faces.find((f) => f.type === 'PLANE' && f.normal[2] > 0.9);
  const bot = body.faces.find((f) => f.type === 'PLANE' && f.normal[2] < -0.9);
  const P = (i, f) => ({ inst: i.id, kind: 'plane', origin: f.center, dir: f.normal });
  const m1 = C.addMate('revolute', P(a, top), P(b, bot));
  const m2 = C.addMate('revolute', P(a, bot), P(c, top));
  C.updateInstance(a.id, {});
  C.setLimits(m1.id, { angleMin: -45, angleMax: 45 });
  C.useAsm.getState().commit({ ...C.useAsm.getState().asm, mates: C.useAsm.getState().asm.mates.map((m) => (m.id === m1.id ? { ...m, angle: 90 } : m)) });
  const r = C.solveAssembly(C.useAsm.getState().asm);
  const q = r.poses[b.id].q;
  return { eff: r.values[m1.id].angle, atLimit: r.atLimit.includes(m1.id), qz: Math.abs(q[2]), qw: Math.abs(q[3]), m1: m1.id, m2: m2.id, a: a.id, b: b.id, c: c.id };
});
ok(lim.eff === 45 && lim.atLimit, `revolute set to 90° is held at its 45° limit (${lim.eff}°)`);
ok(Math.abs(lim.qz - Math.sin(Math.PI / 8)) < 1e-6 && Math.abs(lim.qw - Math.cos(Math.PI / 8)) < 1e-6, 'the solved pose is the clamped 45° rotation');
await page.click('[data-testid="asm-mates"] li button');
ok(await page.isVisible('[data-testid="asm-limits"]') && await page.isVisible('[data-testid="asm-at-limit"]'), 'mate panel shows limits and the at-limit warning');
ok((await page.$eval('[data-testid="asm-mate-angle"]', (e) => [e.min, e.max].join())) === '-45,45', 'angle slider range follows the limits');
const sl = await page.evaluate(({ m1 }) => {
  const C = window.__cad, s = C.useAsm.getState();
  C.useAsm.getState().commit({ ...s.asm, mates: s.asm.mates.map((m) => (m.id === m1 ? { ...m, type: 'slider', limits: { offsetMin: 0, offsetMax: 30 }, offset: 50, angle: 0 } : m)) });
  const st = C.useAsm.getState();
  const r = C.solveAssembly(st.asm);
  const r2 = C.solveAssembly({ ...st.asm, mates: st.asm.mates.map((m) => (m.id === m1 ? { ...m, offset: -5 } : m)) });
  const base = C.solveAssembly({ ...st.asm, mates: st.asm.mates.map((m) => (m.id === m1 ? { ...m, offset: 0 } : m)) });
  const b = st.asm.instances[1].id;
  return { up: r.poses[b].pos[2] - base.poses[b].pos[2], low: r2.poses[b].pos[2] - base.poses[b].pos[2] };
}, lim);
ok(Math.abs(sl.up - 30) < 1e-6 && Math.abs(sl.low) < 1e-6, `slider travel is clamped to [0, 30] mm (50 → ${sl.up.toFixed(2)}, −5 → ${sl.low.toFixed(2)})`);

// ---------------------------------------------------------------- drag to move (API + real mouse drag)
const dr = await page.evaluate(({ m1, b }) => {
  const C = window.__cad, s = C.useAsm.getState();
  C.useAsm.getState().commit({ ...s.asm, mates: s.asm.mates.map((m) => (m.id === m1 ? { ...m, offset: 10 } : m)) });
  const asm = C.useAsm.getState().asm;
  const solved = C.solveAssembly(asm);
  const p = solved.poses[b].pos;
  // look along -Y at the part; drag the pointer up 12 mm then 100 mm (past the 30 mm limit)
  const ray = (z) => ({ origin: [p[0], p[1] - 200, z], dir: [0, 1, 0] });
  const st = C.beginDrag(asm, solved, b, ray(p[2]), [p[0], p[1] - 10, p[2]], { viewDir: [0, 1, 0] });
  const a1 = C.dragTo(st, ray(p[2] + 12));
  const v1 = C.solveAssembly(a1).values[m1].offset;
  const a2 = C.dragTo(st, ray(p[2] + 100));
  const v2 = C.solveAssembly(a2).values[m1].offset;
  const g = C.beginDrag(asm, solved, asm.instances[0].id, ray(0), [0, -10, 0], { viewDir: [0, 1, 0] });
  return { kind: st.kind, field: st.field, v1, v2, ground: g.kind, reason: g.reason };
}, lim);
ok(dr.kind === 'mate' && dr.field === 'offset', 'dragging a slider-mated part drives the slider');
ok(Math.abs(dr.v1 - 22) < 1e-6, `drag of +12 mm moves the slider 10 → ${dr.v1.toFixed(2)} mm`);
ok(Math.abs(dr.v2 - 30) < 1e-6, 'dragging past the limit stops at 30 mm');
ok(dr.ground === 'none' && /grounded/.test(dr.reason), 'a grounded part cannot be dragged');
// revolute drag about Z
const rd = await page.evaluate(({ m1, b }) => {
  const C = window.__cad, s = C.useAsm.getState();
  C.useAsm.getState().commit({ ...s.asm, mates: s.asm.mates.map((m) => (m.id === m1 ? { ...m, type: 'revolute', offset: 0, angle: 0, limits: { angleMin: -45, angleMax: 45 } } : m)) });
  const asm = C.useAsm.getState().asm, solved = C.solveAssembly(asm);
  const p = solved.poses[b].pos;
  const down = (x, y) => ({ origin: [x, y, p[2] + 300], dir: [0, 0, -1] });
  const st = C.beginDrag(asm, solved, b, down(p[0] + 10, p[1]), [p[0] + 10, p[1], p[2] + 10], { viewDir: [0, 0, -1] });
  const a1 = C.dragTo(st, down(p[0] + 10 * Math.cos(Math.PI / 6), p[1] + 10 * Math.sin(Math.PI / 6)));
  const v1 = C.solveAssembly(a1).values[m1].angle;
  const a2 = C.dragTo(st, down(p[0], p[1] + 10));
  return { v1, v2: C.solveAssembly(a2).values[m1].angle };
}, lim);
ok(Math.abs(rd.v1 - 30) < 0.01, `dragging around the hinge turns it 30° (${rd.v1.toFixed(2)})`);
ok(Math.abs(rd.v2 - 45) < 1e-6, 'and stops at the 45° limit');
// real mouse drag in the viewport on instance B (slider again)
await page.evaluate(({ m1 }) => { const C = window.__cad, s = C.useAsm.getState(); C.useAsm.getState().commit({ ...s.asm, mates: s.asm.mates.map((m) => (m.id === m1 ? { ...m, type: 'slider', offset: 5, limits: { offsetMin: 0, offsetMax: 30 } } : m)) }); C.useAsm.setState({ fit: C.useAsm.getState().fit + 1, selectedMate: null }); }, lim);
await page.waitForTimeout(400);
const scr = await page.evaluate(({ b }) => {
  const C = window.__cad, st = C.useAsm.getState();
  const p = C.solveAssembly(st.asm).poses[b].pos;
  return { from: C.asmToScreen([p[0], p[1] - 10, p[2]]), to: C.asmToScreen([p[0], p[1] - 10, p[2] + 15]) };
}, lim);
const before = await page.evaluate(({ m1 }) => window.__cad.useAsm.getState().asm.mates.find((m) => m.id === m1).offset, lim);
await page.mouse.move(scr.from[0], scr.from[1]);
await page.mouse.down();
for (let i = 1; i <= 8; i++) await page.mouse.move(scr.from[0] + ((scr.to[0] - scr.from[0]) * i) / 8, scr.from[1] + ((scr.to[1] - scr.from[1]) * i) / 8);
const dragMsg = await page.textContent('[data-testid="asm-drag-msg"]').catch(() => '');
await page.mouse.up();
const after = await page.evaluate(({ m1 }) => window.__cad.useAsm.getState().asm.mates.find((m) => m.id === m1).offset, lim);
ok(after - before > 8 && after - before < 22, `mouse drag in the viewport slides the part up (${before} → ${after.toFixed(2)} mm)`);
ok(/: \d+\.\d+ mm/.test(dragMsg ?? ''), `drag shows the live mate value (${dragMsg})`);
await page.keyboard.press('Control+z');
ok((await page.evaluate(({ m1 }) => window.__cad.useAsm.getState().asm.mates.find((m) => m.id === m1).offset, lim)) === before, 'Ctrl+Z undoes the drag in one step');

// ---------------------------------------------------------------- relations
const rel = await page.evaluate(({ m1, m2, c }) => {
  const C = window.__cad, s = C.useAsm.getState();
  C.useAsm.getState().commit({ ...s.asm, mates: s.asm.mates.map((m) => (m.id === m1 ? { ...m, type: 'revolute', offset: 0, angle: 30, limits: undefined } : m)) });
  const g = C.addRelation('gear', m1, m2, 2);
  const r = C.solveAssembly(C.useAsm.getState().asm);
  const q = r.poses[c].q;
  const gearAng = r.values[m2].angle;
  // rack & pinion: m2 becomes a slider driven by m1 (pitch radius 10)
  let st = C.useAsm.getState();
  C.useAsm.getState().commit({ ...st.asm, mates: st.asm.mates.map((m) => (m.id === m2 ? { ...m, type: 'slider' } : m)), relations: [{ ...g, type: 'rack', ratio: 10 }] });
  st = C.useAsm.getState();
  const rack = C.solveAssembly({ ...st.asm, mates: st.asm.mates.map((m) => (m.id === m1 ? { ...m, angle: 90 } : m)) }).values[m2].offset;
  const screw = C.solveAssembly({ ...st.asm, mates: st.asm.mates.map((m) => (m.id === m1 ? { ...m, angle: 360 } : m)), relations: [{ ...g, type: 'screw', ratio: 2 }] }).values[m2].offset;
  // dragging the driven part moves the driver through the relation
  const back = C.setMateValue({ ...st.asm, relations: [{ ...g, type: 'screw', ratio: 2 }] }, m2, 'offset', 1);
  return { gearAng, qAngle: 2 * Math.atan2(Math.hypot(q[0], q[1], q[2]), Math.abs(q[3])) * 180 / Math.PI, rack, screw, driverBack: back.mates.find((m) => m.id === m1).angle };
}, lim);
ok(Math.abs(rel.gearAng + 60) < 1e-9, `gear 2:1 turns the driven mate −60° for 30° (${rel.gearAng})`);
ok(Math.abs(rel.qAngle - 60) < 1e-6, 'driven part is rotated 60°');
ok(Math.abs(rel.rack - Math.PI * 5) < 1e-9, `rack & pinion r = 10: 90° → ${rel.rack.toFixed(3)} mm (πr/2)`);
ok(Math.abs(rel.screw - 2) < 1e-9, 'screw lead 2: one turn → 2 mm');
ok(Math.abs(rel.driverBack - 180) < 1e-9, 'moving the driven slider 1 mm turns the screw driver 180°');
await page.waitForSelector('[data-testid="asm-relations"]');
ok((await page.textContent('[data-testid="asm-relations"]')).includes('Gear 1'), 'relation is listed in the panel');

// ---------------------------------------------------------------- motion study
await page.evaluate(({ m1 }) => {
  const C = window.__cad, s = C.useAsm.getState();
  C.useAsm.getState().commit({ ...s.asm, relations: [], mates: s.asm.mates.map((m) => (m.id === m1 ? { ...m, angle: 0 } : m)) });
}, lim);
await page.click('[data-testid="asm-motion-open"]');
await page.waitForSelector('[data-testid="asm-motion"]');
await page.selectOption('[data-testid="asm-motion-mate"]', lim.m1);
await page.fill('[data-testid="asm-motion-value"]', '0');
await page.click('[data-testid="asm-motion-key"]');
await page.fill('[data-testid="asm-motion-dur"]', '1');
await page.evaluate(() => window.__cad.useAsm.setState({ motionT: 1 }));
await page.fill('[data-testid="asm-motion-value"]', '90');
await page.click('[data-testid="asm-motion-key"]');
await page.fill('[data-testid="asm-motion-fps"]', '12');
const mo = await page.evaluate(({ m1 }) => {
  const C = window.__cad, asm = C.useAsm.getState().asm;
  const tr = asm.motion.tracks[0];
  return { keys: tr.keys, at: C.effectiveValues(C.assemblyAt(asm, 0.5)).values[m1].angle };
}, lim);
ok(mo.keys.length === 2 && mo.keys[1].t === 1 && mo.keys[1].v === 90, 'two keys recorded on the mate track');
ok(Math.abs(mo.at - 45) < 1e-9, `half way the mate is at 45° (${mo.at})`);
await page.fill('[data-testid="asm-motion-scrub"]', '0.25');
await page.waitForTimeout(100);
ok((await page.textContent('[data-testid="asm-motion-time"]')).startsWith('0.25'), 'scrubbing moves the time');
await page.click('[data-testid="asm-motion-play"]');
await page.waitForTimeout(500);
const playing = await page.evaluate(() => window.__cad.useAsm.getState().motionT);
await page.click('[data-testid="asm-motion-play"]');
ok(playing > 0.3 || playing < 0.25, `play advances the time (t = ${playing.toFixed(2)})`);
await shot(page, 'p56-motion');
const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('[data-testid="asm-motion-mp4"]')]);
const mp4 = await page.evaluate(() => window.__lastMotionExport);
ok(dl.suggestedFilename() === 'motion.mp4' && mp4.frames === 13 && mp4.size > 2000, `MP4 exported (${mp4.frames} frames, ${mp4.size} bytes, ${mp4.codec})`);
ok(String.fromCharCode(...mp4.head.slice(4, 8)) === 'ftyp', 'MP4 file starts with an ftyp box');
const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('[data-testid="asm-motion-png"]')]);
const png = await page.evaluate(() => window.__lastMotionExport);
ok(dl2.suggestedFilename() === 'motion-frames.zip' && png.frames === 13 && png.head[0] === 0x50 && png.head[1] === 0x4b, 'PNG frame sequence exported as a zip');
await page.click('[aria-label="Close motion study"]');

// ---------------------------------------------------------------- interference + clearance
const clash = await page.evaluate(async () => {
  const C = window.__cad, s = C.useAsm.getState();
  const [a, b, c] = s.asm.instances;
  C.useAsm.getState().commit({ ...s.asm, mates: [], relations: [], instances: [{ ...a, pos: [0, 0, 0], fixed: true }, { ...b, pos: [10, 0, 0], q: [0, 0, 0, 1], fixed: false }, { ...c, pos: [0, 45, 0], q: [0, 0, 0, 1], fixed: false }] });
  const st = C.useAsm.getState();
  const r = await C.checkClashes(C.assemblyWorld(st.asm, st.builds), 0);
  const st2 = { ...st.asm, instances: st.asm.instances.map((i, k) => (k === 1 ? { ...i, pos: [25, 0, 0] } : i)) };
  const r2 = await C.checkClashes(C.assemblyWorld(st2, st.builds), 6);
  const r3 = await C.checkClashes(C.assemblyWorld(st2, st.builds), 4);
  return { n: r.pairs.length, vol: r.pairs[0]?.volume, mesh: r.pairs[0]?.mesh?.length ?? 0, gap: r2.pairs.map((p) => p.distance), n3: r3.pairs.length };
});
ok(clash.n === 1 && Math.abs(clash.vol - 4000) < 1, `overlap of two 20 mm cubes shifted 10 mm: ${clash.vol?.toFixed(2)} mm³ (exact 4000)`);
ok(clash.mesh > 0, 'the intersection solid is returned for highlighting');
ok(clash.gap.length === 1 && Math.abs(clash.gap[0] - 5) < 1e-3, `clearance check finds the 5 mm gap under a 6 mm minimum (${clash.gap})`);
ok(clash.n3 === 0, 'no clearance problem with a 4 mm minimum');
await page.click('[data-testid="asm-clash-run"]');
await page.waitForSelector('[data-testid="asm-clash-result"]', { timeout: 60000 });
ok(/4000\.00 mm³/.test(await page.textContent('[data-testid="asm-clash-result"]')), 'UI lists the interference with its volume');
await page.waitForTimeout(200);
await shot(page, 'p56-clash');

// ---------------------------------------------------------------- exploded view steps
await page.evaluate(() => window.__cad.useAsm.setState({ selected: window.__cad.useAsm.getState().asm.instances[1].id, clash: null }));
await page.click('[data-testid="asm-step-add"]');
await page.fill('[data-testid="asm-step-dist"]', '30');
const ex = await page.evaluate(() => {
  const C = window.__cad, st = C.useAsm.getState();
  const b = st.asm.instances[1].id, c = st.asm.instances[2].id;
  C.addExplodeStep([b, c], [1, 0, 0], 20);
  const a = C.useAsm.getState().asm;
  const o1 = C.explodeOffsets(a, 1), o15 = C.explodeOffsets(a, 1.5), o2 = C.explodeOffsets(a, 2);
  const w0 = C.assemblyWorld(a, st.builds, { stepProgress: 0 }), w2 = C.assemblyWorld(a, st.builds, { stepProgress: 2 });
  return { steps: a.explodeSteps.length, o1: o1[b], o15: o15[b], o2: o2[b], c2: o2[c], dz: w2[1].bodies[0].bbox[0][2] - w0[1].bodies[0].bbox[0][2], prog: C.useAsm.getState().stepProgress };
});
ok(ex.steps === 2 && ex.prog === 2, 'two explode steps');
ok(ex.o1[2] === 30 && ex.o1[0] === 0, 'step 1 lifts the part 30 mm in +Z');
ok(Math.abs(ex.o15[0] - 10) < 1e-9 && ex.o15[2] === 30, 'half of step 2 is animated (10 of 20 mm in +X)');
ok(ex.o2[0] === 20 && ex.c2[0] === 20 && ex.c2[2] === 0, 'step 2 moves both parts; offsets add up per part');
ok(Math.abs(ex.dz - 30) < 1e-6, 'world geometry follows the steps');
await page.fill('[data-testid="asm-step-progress"]', '0');
await page.click('[data-testid="asm-step-play"]');
await page.waitForTimeout(700);
const prog = await page.evaluate(() => window.__cad.useAsm.getState().stepProgress);
ok(prog > 0.2 && prog < 2, `explode animation plays (progress ${prog.toFixed(2)})`);
await page.waitForTimeout(1800);
await shot(page, 'p56-explode');

// ---------------------------------------------------------------- simulation: cantilever
await page.evaluate(() => {
  const s = window.__cad.useCadStore.getState();
  s.setDoc('t', { ...s.doc, name: 'Beam', features: [{ id: 'b1', type: 'primitive', name: 'Beam', shape: 'box', a: '100', b: '10', c: '10', position: ['0', '0', '0'], mode: 'new' }] });
});
await page.waitForFunction(() => { const b = window.__cad.useCadStore.getState().build?.bodies[0]; return b && Math.abs(b.bbox[1][0] - b.bbox[0][0] - 100) < 1e-6; }, null, { timeout: 90000 });
await page.click('[data-testid="cad-tab-sim"]');
await page.waitForSelector('[data-testid="sim-workspace"]');
ok(!(await page.isVisible('[data-testid="cad-toolbar"]')), 'Simulation tab replaces the part toolbar');
await page.click('[data-testid="sim-run"]');
ok(/fixed support/.test(await page.textContent('[data-testid="sim-error"]')), 'running without supports explains what is missing');
// pick a face in the viewport
await page.click('[data-testid="sim-pick-fixed"]');
const box = await page.$eval('[data-testid="sim-canvas"]', (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
await page.waitForTimeout(300);
await page.mouse.click(box[0], box[1]);
ok((await page.evaluate(() => window.__cad.useSim.getState().fixed.length)) === 1, 'clicking a face in pick mode adds a fixture');
const faces = await page.evaluate(() => {
  const b = window.__cad.useCadStore.getState().build.bodies[0];
  return { neg: b.faces.findIndex((f) => f.normal[0] < -0.9), pos: b.faces.findIndex((f) => f.normal[0] > 0.9) };
});
await page.evaluate(({ neg }) => window.__cad.useSim.setState({ fixed: [{ body: 0, face: neg }], pick: 'none', material: 'steel', res: 40 }), faces);
await page.click('[data-testid="sim-add-force"]');
await page.evaluate(({ pos }) => { const s = window.__cad.useSim.getState(); window.__cad.updateLoad(s.activeLoad, { faces: [{ body: 0, face: pos }], value: 100, dir: '-z' }); window.__cad.useSim.setState({ pick: 'none' }); }, faces);
await page.click('[data-testid="sim-run"]');
await page.waitForSelector('[data-testid="sim-max-disp"]', { timeout: 120000 });
const st = await page.evaluate(() => { const r = window.__cad.useSim.getState().result; return { disp: r.out.maxDisp, vm: r.out.maxVm, fos: r.fos, reac: r.out.reaction, el: r.out.elements, E: 200000 }; });
const I = (10 * 10 ** 3) / 12, analytic = (100 * 100 ** 3) / (3 * st.E * I);
ok(Math.abs(st.disp - analytic) / analytic < 0.15, `cantilever tip deflection ${st.disp.toFixed(4)} mm vs PL³/3EI = ${analytic.toFixed(4)} mm (${((st.disp / analytic - 1) * 100).toFixed(1)} %, ${st.el} elements)`);
ok(Math.abs(st.reac[2] - 100) < 0.5 && Math.abs(st.reac[0]) < 0.5, `support reaction balances the 100 N load (${st.reac.map((v) => v.toFixed(2))})`);
ok(Math.abs(st.vm - 60) / 60 < 0.25, `max von Mises ${st.vm.toFixed(1)} MPa vs Mc/I = 60 MPa at the root`);
ok(Math.abs(st.fos - 350 / st.vm) < 1e-9 && /^\d/.test(await page.textContent('[data-testid="sim-fos"]')), `factor of safety = yield / σmax = ${st.fos.toFixed(2)}`);
ok(await page.isVisible('[data-testid="sim-legend"]'), 'colour legend is shown');
const ticks = await page.$$eval('[data-testid="sim-legend-ticks"] span', (e) => e.map((x) => Number(x.textContent)));
ok(Math.abs(ticks[0] - st.vm) / st.vm < 0.01 && ticks[4] === 0, `legend spans 0 … ${ticks[0]} MPa`);
await page.mouse.move(box[0] - 5, box[1] - 5);
await page.mouse.move(box[0], box[1]);
await page.waitForTimeout(200);
ok(/MPa/.test((await page.textContent('[data-testid="sim-probe"]').catch(() => '')) ?? ''), 'hovering the result shows a stress probe');
await page.selectOption('[data-testid="sim-plot"]', 'disp');
await page.waitForTimeout(150);
ok(/Displacement/.test(await page.textContent('[data-testid="sim-legend"]')), 'displacement plot');
await shot(page, 'p56-sim-static');
// pressure: 1 MPa on the 10×10 end, axial
const pr = await page.evaluate(async ({ pos }) => {
  const C = window.__cad, s = C.useSim.getState();
  C.useSim.setState({ loads: [{ id: 'p1', faces: [{ body: 0, face: pos }], kind: 'pressure', value: 1, dir: 'normal' }] });
  const r = await C.runSimulation(C.useCadStore.getState().build.bodies);
  return { disp: r.out.maxDisp, applied: r.out.applied };
}, faces);
ok(Math.abs(pr.applied[0] + 100) < 0.5, `1 MPa on 100 mm² pushes with 100 N along −X (${pr.applied[0].toFixed(2)})`);
ok(Math.abs(pr.disp - 0.0005) / 0.0005 < 0.15, `axial shortening ${pr.disp.toExponential(3)} mm vs PL/EA = 5.000e-4`);
// modal
await page.click('[data-testid="sim-study-modal"]');
await page.selectOption('[data-testid="sim-modes"]', '2');
await page.click('[data-testid="sim-run"]');
await page.waitForSelector('[data-testid="sim-freq"]', { timeout: 180000 });
const fr = await page.evaluate(() => window.__cad.useSim.getState().result.out.freqs);
const f1 = (1.875 ** 2 / (2 * Math.PI)) * Math.sqrt((200000 * I) / (7870e-12 * 100 * 100 ** 4));
ok(fr.length === 2 && Math.abs(fr[0] - f1) / f1 < 0.15, `first natural frequency ${fr[0].toFixed(1)} Hz vs Euler–Bernoulli ${f1.toFixed(1)} Hz`);
ok(Math.abs(fr[1] - f1) / f1 < 0.15, `second mode (other bending plane of the square beam) ${fr[1].toFixed(1)} Hz`);
await shot(page, 'p56-sim-modal');
await page.click('[data-testid="cad-tab-part"]');
ok(await page.isVisible('[data-testid="cad-toolbar"]'), 'back to the Part Studio');
await finish(browser, problems);
