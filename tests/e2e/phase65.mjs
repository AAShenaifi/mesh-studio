// Phase 65: Studio physics, continued — ragdolls generated from an armature (free fall, baked cache
// read by scrubbing the timeline, bake to pose keyframes), destruction (cell fracture: piece count,
// volume conservation, pieces fall as real rigid bodies), a ray-cast vehicle (engine force drives the
// chassis), the new joint types (piston / generic / motor) and breakable constraints, and the physics
// preset library (dominoes, bouncing balls, Jenga, curtain, flag in wind, cloth on sphere, bowl of
// fluid, hair on head, glass break) built from real primitives and physics settings.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(400);

const reset = (end = 48) => S((st, end) => {
  const s = st.useStudio.getState();
  st.physics.freeAll();
  st.useStudio.setState({ doc: { ...s.doc, objects: [], physicsWorld: undefined, timeline: { start: 1, end, fps: 24, frame: 1 } }, selected: [], active: null, past: [], activeBone: null });
  window.mk = (name, kind, params, pos, extra = {}) => st.addObject(name, st.primitive(kind, params), pos, extra).id;
  window.setPhys = (id, physics) => { const d = st.useStudio.getState().doc; st.useStudio.setState({ doc: { ...d, objects: d.objects.map((o) => (o.id === id ? { ...o, physics: { ...o.physics, ...physics } } : o)) } }); };
}, end);

// ================= ragdoll: a free 2-bone chain falls like a rigid body, cache reads on scrub, bakes to pose keys
await reset(24);
const rag = await S(async (st) => {
  const P = st.physics;
  const arm = st.rigActions.addArmature();
  const b0 = st.useStudio.getState().doc.objects[0].armature.bones[0];
  st.rigActions.setBone(b0.id, { head: [0, 0, 0], tail: [0, 0, 20], name: 'Lower' });
  st.useStudio.setState({ activeBone: b0.id });
  const b1 = st.rigActions.addBone({ name: 'Upper' });
  const d0 = st.useStudio.getState().doc;
  st.useStudio.setState({
    doc: { ...d0, objects: d0.objects.map((o) => (o.id === arm.id ? { ...o, position: [0, 0, 100], physics: { ragdoll: { ...P.DEFAULT_RAGDOLL, blend: 1, startFrame: 0 } } } : o)) },
  });
  const res = await P.bakeRigid();
  const t = P.caches.ragdoll.get(arm.id);
  const headZ = (frame) => { const d = st.animatedDoc(st.useStudio.getState().doc, frame); const a = d.objects.find((o) => o.id === arm.id); return st.rig.posedSegments(a.armature).get(b0.id).head[2] + a.position[2]; };
  const z1 = headZ(1), z4 = headZ(4), z12 = headZ(12);
  st.setFrame(1);
  const backAtRest = headZ(1);
  // bake to pose keyframes
  const beforeKey = st.useStudio.getState().doc.objects.find((o) => o.id === arm.id).physics.ragdoll;
  P.bakeRigidToKeyframes();
  const after = st.useStudio.getState().doc.objects.find((o) => o.id === arm.id);
  const z4Keyed = headZ(4);
  return {
    bones: t?.bones?.length, count: t?.count, bodies: res.bodies, z1, z4, z12, backAtRest,
    ragdollLeft: !!beforeKey && !!after.physics?.ragdoll, cacheLeft: P.caches.ragdoll.size,
    anim: after.anim ? Object.keys(after.anim).filter((k) => k.startsWith('pose.')).length : 0, z4Keyed,
  };
});
ok(rag.bones === 2 && rag.count === 24, `ragdoll bake: 2 bone capsules, ${rag.count} cached frames`);
ok(near(rag.z1, 100, 0.5), `at frame 1 the chain starts at its rest height (z = ${rag.z1.toFixed(2)})`);
const zf = 100 - 0.5 * 9810 * (3 / 24) ** 2;
ok(near(rag.z4, zf, 6), `free (unanchored) ragdoll chain falls like a rigid body: z at frame 4 = ${rag.z4.toFixed(1)} (½gt² → ${zf.toFixed(1)})`);
ok(rag.z12 < rag.z4 - 20, `…and keeps falling (z at frame 12 = ${rag.z12.toFixed(1)})`);
ok(near(rag.backAtRest, rag.z1, 1e-3), 'scrubbing back to frame 1 re-reads the baked ragdoll cache');
ok(!rag.ragdollLeft, 'bake to keyframes removes the live ragdoll (becomes pose keyframes)');
ok(rag.cacheLeft === 0 && rag.anim === 12, `${rag.anim} pose channels keyed (2 bones × rot/loc × 3 axes)`);
ok(near(rag.z4Keyed, rag.z4, 0.5), `the keyed pose reproduces the simulated motion (z ${rag.z4Keyed.toFixed(1)} vs ${rag.z4.toFixed(1)})`);

// ================= destruction: cell fracture
await reset(36);
const frac = await S(async (st) => {
  const P = st.physics;
  const floor = mk('Floor', 'plane', { size: 300 }, [0, 0, 0]);
  const box = mk('Block', 'cube', { size: 30 }, [0, 0, 80]);
  const o = st.useStudio.getState().doc.objects.find((x) => x.id === box);
  const V0 = st.poly.volume(o.mesh) * Math.abs(o.scale[0] * o.scale[1] * o.scale[2]);
  const t0 = performance.now();
  const ids = await P.fractureObject(box, { count: 8, seed: 7, noise: 0.2 });
  const ms = performance.now() - t0;
  const doc = st.useStudio.getState().doc;
  const pieces = ids.map((id) => doc.objects.find((x) => x.id === id));
  const Vsum = pieces.reduce((s, p) => s + Math.abs(st.poly.volume(p.mesh)), 0);
  const allActive = pieces.every((p) => p.physics?.rigid?.type === 'active');
  setPhys(floor, { rigid: { ...P.DEFAULT_RIGID, type: 'passive', shape: 'box' } });
  await P.bakeRigidBodies();
  let minLow = 1e9, maxLow = -1e9;
  for (const p of pieces) {
    const t = P.caches.rigid.get(p.id);
    const n = t.count ?? t.pos.length / 3;
    const z0 = t.pos[2], zEnd = t.pos[(n - 1) * 3 + 2];
    minLow = Math.min(minLow, zEnd); maxLow = Math.max(maxLow, zEnd);
    if (zEnd >= z0) ok(false, `piece ${p.name} did not fall (z ${z0.toFixed(1)} → ${zEnd.toFixed(1)})`);
  }
  return { originalGone: !doc.objects.some((x) => x.id === box), pieceCount: ids.length, V0, Vsum, allActive, minLow, maxLow, ms };
});
ok(frac.pieceCount >= 5 && frac.pieceCount <= 8, `cell fracture: requested 8 cells, produced ${frac.pieceCount} pieces [${frac.ms.toFixed(0)} ms]`);
ok(frac.originalGone, 'the source object is replaced by its fractured pieces');
ok(frac.allActive, 'every piece is an active rigid body');
ok(frac.Vsum > frac.V0 * 0.8 && frac.Vsum < frac.V0 * 1.2, `fractured pieces conserve volume (Σ ${frac.Vsum.toFixed(0)} mm³ ≈ original ${frac.V0.toFixed(0)})`);
ok(frac.maxLow < 40, `the pieces fall and come to rest on the floor (highest resting centre z = ${frac.maxLow.toFixed(1)})`);
await shot(page, 'p65-fracture');

// ================= vehicle: engine force drives the chassis forward
await reset(48);
const veh = await S(async (st) => {
  const P = st.physics;
  const floor = mk('Ground', 'plane', { size: 1000 }, [0, 0, 0]);
  const chassis = mk('Chassis', 'cube', { size: 1 }, [0, 0, 20], { scale: [60, 30, 15] });
  const corners = [[-20, -18, 8], [20, -18, 8], [-20, 18, 8], [20, 18, 8]].map(([x, y, z], i) => mk(`Wheel ${i}`, 'icosphere', { radius: 1, subdivisions: 0 }, [x, y, z]));
  setPhys(floor, { rigid: { ...P.DEFAULT_RIGID, type: 'passive', shape: 'box' } });
  setPhys(chassis, { rigid: { ...P.DEFAULT_RIGID, type: 'active', shape: 'box', friction: 0.6 }, vehicle: { ...P.DEFAULT_VEHICLE, wheels: corners, driveWheels: [0, 1, 2, 3], steerWheels: [], wheelRadius: 8, engineForce: 4000 } });
  const res = await P.bakeRigidBodies();
  const t = P.caches.rigid.get(chassis);
  const n = t.count ?? t.pos.length / 3;
  const x0 = t.pos[0], xEnd = t.pos[(n - 1) * 3];
  const wheel = P.caches.rigid.get(corners[0]);
  return { x0, xEnd, hasWheelTrack: !!wheel, bodies: res.bodies };
});
ok(veh.hasWheelTrack, 'vehicle wheels get their own baked transform track');
ok(veh.xEnd - veh.x0 > 30, `engine force drives the chassis forward (Δx = ${(veh.xEnd - veh.x0).toFixed(1)} mm)`);

// ================= new joint types: piston (limited slide + spin) and breakable constraints
await reset(36);
const joints = await S(async (st) => {
  const P = st.physics;
  // piston axis turned to world Z (so gravity acts along its one free linear axis); anchor above, rod
  // 10 mm below it, pivot at the midpoint — the joint starts satisfied, then gravity pulls the rod down
  // until the ±5 mm limit along the axis stops it.
  const a = mk('Anchor', 'cube', { size: 10 }, [0, 0, 105]);
  const b = mk('Piston rod', 'cube', { size: 10 }, [0, 0, 95]);
  setPhys(a, { rigid: { ...P.DEFAULT_RIGID, type: 'passive', shape: 'box' } });
  setPhys(b, { rigid: { ...P.DEFAULT_RIGID, type: 'active', shape: 'box', linearDamping: 0, angularDamping: 0 } });
  st.useStudio.setState({ selected: [a, b], active: b });
  const e = P.connectRigidBodies('piston', [0, 0, 100]);
  const d = st.useStudio.getState().doc;
  st.useStudio.setState({ doc: { ...d, objects: d.objects.map((o) => (o.id === e ? { ...o, rotation: [0, -Math.PI / 2, 0], physics: { constraint: { ...o.physics.constraint, limit: true, lower: -5, upper: 5 } } } : o)) } });
  await P.bakeRigidBodies();
  const t = P.caches.rigid.get(b);
  const n = t.count ?? t.pos.length / 3;
  let maxX = -1e9, minX = 1e9, maxDY = 0, maxDZ = 0;
  for (let i = 0; i < n; i++) { maxX = Math.max(maxX, t.pos[i * 3 + 2]); minX = Math.min(minX, t.pos[i * 3 + 2]); maxDY = Math.max(maxDY, Math.abs(t.pos[i * 3 + 1])); maxDZ = Math.max(maxDZ, Math.abs(t.pos[i * 3] - 0)); }
  const zStart = t.pos[2], zEnd = t.pos[(n - 1) * 3 + 2];
  // breakable fixed joint: a heavy weight should snap it
  st.physics.freeAll();
  const d2 = st.useStudio.getState().doc;
  st.useStudio.setState({ doc: { ...d2, objects: [] }, selected: [], active: null });
  const anchor2 = mk('Anchor2', 'cube', { size: 10 }, [0, 0, 100]);
  const weight = mk('Weight', 'cube', { size: 10 }, [20, 0, 100]);
  setPhys(anchor2, { rigid: { ...P.DEFAULT_RIGID, type: 'passive', shape: 'box' } });
  setPhys(weight, { rigid: { ...P.DEFAULT_RIGID, type: 'active', shape: 'box', mass: 50 } });
  st.useStudio.setState({ selected: [anchor2, weight], active: weight });
  const fj = P.connectRigidBodies('fixed', [10, 0, 100]);
  const d3 = st.useStudio.getState().doc;
  st.useStudio.setState({ doc: { ...d3, objects: d3.objects.map((o) => (o.id === fj ? { ...o, physics: { constraint: { ...o.physics.constraint, breakable: true, breakThreshold: 0.05 } } } : o)) } });
  await P.bakeRigidBodies();
  return { zStart, zEnd, zRange: maxX - minX, inBounds: maxX <= 95.5 && minX >= 89.5, maxDY, maxDX: maxDZ, broken: P.lastRigidBake.broken.length };
});
ok(joints.inBounds && joints.zRange > 2 && joints.zRange <= 5.5, `piston: slides along its (world-Z) axis within the ±5 mm limit (range ${joints.zRange.toFixed(2)} mm)`);
ok(near(joints.zEnd, 90, 1), `gravity pulls the rod down to its limit (z ${joints.zStart.toFixed(1)} → ${joints.zEnd.toFixed(1)})`);
ok(joints.maxDY < 0.5 && joints.maxDX < 0.5, 'piston: stays on its axis (no drift on the other two linear axes)');
ok(joints.broken >= 1, `breakable constraint: a 50 kg weight snaps a joint with a 0.05 N·s threshold (${joints.broken} broken)`);

// ================= preset library
await reset(60);
const presets = await S(async (st) => {
  const P = st.physics;
  const out = {};
  const run = (name, fn) => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null }); out[name] = fn(); };
  run('dominoes', () => P.presetDominoes(6));
  run('balls', () => P.presetBouncingBalls(4));
  run('jenga', () => P.presetJenga(4));
  run('curtain', () => P.presetCurtain());
  run('flag', () => P.presetFlagInWind());
  run('clothsphere', () => P.presetClothOnSphere());
  run('bowl', () => P.presetBowlOfFluid());
  run('hair', () => P.presetHairOnHead());
  out.glass = await (async () => { st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null }); return P.presetGlassBreak(); })();
  const doc = () => st.useStudio.getState().doc;
  // sanity: dominoes bake and the first one topples into the row (real physics, not just placed objects)
  st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null });
  const dIds = P.presetDominoes(5);
  await P.bakeRigidBodies();
  const last = dIds[dIds.length - 1];
  const t = P.caches.rigid.get(last);
  const n = t.count ?? t.pos.length / 3;
  const upright0 = Math.abs(t.rot[1]) < 0.05;
  const fellOver = Math.abs(t.rot[(n - 1) * 3 + 1]) > 0.5;
  return {
    dominoes: out.dominoes.length > 1, balls: out.balls.length === 5, jenga: out.jenga.length === 1 + 4 * 3,
    curtain: out.curtain.length === 1, flag: out.flag.length === 2, clothsphere: out.clothsphere.length === 2,
    bowl: out.bowl.length === 1, hair: out.hair.length === 1, glass: out.glass.length >= 3, upright0, fellOver,
  };
});
for (const [k, v] of Object.entries(presets)) if (k !== 'upright0' && k !== 'fellOver') ok(v, `preset "${k}" builds the expected objects`);
ok(presets.upright0 && presets.fellOver, 'preset "dominoes" topples under real rigid-body physics (last tile starts upright, ends tipped over)');

// ================= UI: Ragdoll / Vehicle / Destruction sections, and the extended Physics menu
await reset(24);
await S((st) => {
  const a = st.rigActions.addArmature();
  st.useStudio.setState({ selected: [a.id], active: a.id, panel: 'physics' });
});
await page.waitForSelector('[data-testid=physics-panel]');
ok(await page.isVisible('[data-testid=phys-ragdoll]'), 'Physics tab shows a Ragdoll section for an armature object');
await page.click('[data-testid=phys-ragdoll-add]');
ok(await S((st) => !!st.useStudio.getState().doc.objects[0].physics?.ragdoll), 'Generate ragdoll button adds ragdoll physics to the armature');

await reset(24);
await S((st) => { const id = mk('Crate', 'cube', { size: 20 }, [0, 0, 40]); st.useStudio.setState({ selected: [id], active: id, panel: 'physics' }); });
await page.waitForSelector('[data-testid=physics-panel]');
ok(await page.isVisible('[data-testid=phys-fracture]'), 'Physics tab shows a Destruction (fracture) section for a mesh object');
await page.click('[data-testid=phys-add-rigid]');
await page.waitForSelector('[data-testid=phys-rigid]');
ok(await page.isVisible('[data-testid=phys-vehicle]'), 'Physics tab shows a Vehicle section once the object has a rigid body');
await page.click('[data-testid=menu-physics]');
ok(await page.isVisible('text=Preset: dominoes') && await page.isVisible('text=Ragdoll: generate from armature') && await page.isVisible('text=Connect: piston') && await page.isVisible('text=Destruction: glass shatter'), 'Physics menu lists ragdoll / vehicle / destruction / preset commands');
await page.keyboard.press('Escape');
await shot(page, 'p65-physics-panel');

await finish(browser, problems);
