// Phase 62: Studio physics — rigid bodies (Rapier): resting height, bounces, hinge / fixed / slider /
// point / spring constraints, bake to keyframes, drop to floor; cloth (pinning, collisions, self
// collision, wind), soft body (volume), the per-frame cache in the timeline / renders, and the UI.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(400);

// fresh scene helper: objects created with exact meshes / transforms
const reset = (end = 60) => S((st, end) => {
  const s = st.useStudio.getState();
  st.physics.freeAll();
  st.useStudio.setState({ doc: { ...s.doc, objects: [], physicsWorld: undefined, timeline: { start: 1, end, fps: 24, frame: 1 } }, selected: [], active: null, past: [] });
  window.mk = (name, kind, params, pos, extra = {}) => st.addObject(name, st.primitive(kind, params), pos, extra).id;
  window.setPhys = (id, physics) => { const d = st.useStudio.getState().doc; st.useStudio.setState({ doc: { ...d, objects: d.objects.map((o) => (o.id === id ? { ...o, physics: { ...o.physics, ...physics } } : o)) } }); };
}, end);

// ================= rigid bodies: a box falls and rests on a plane
await reset(72);
const rest = await S(async (st) => {
  const P = st.physics;
  const plane = mk('Ground', 'plane', { size: 300 }, [0, 0, 0]);
  const box = mk('Box', 'cube', { size: 20 }, [0, 0, 300]);
  setPhys(plane, { rigid: { ...P.DEFAULT_RIGID, type: 'passive', shape: 'box' } });
  setPhys(box, { rigid: { ...P.DEFAULT_RIGID, type: 'active', shape: 'box', mass: 1 } });
  await P.bakeRigidBodies();
  const t = P.caches.rigid.get(box);
  const z = Array.from({ length: t.pos.length / 3 }, (_, i) => t.pos[i * 3 + 2]);
  st.setFrame(72);
  const live = st.useStudio.getState().doc.objects.find((o) => o.id === box).position[2];
  st.setFrame(1);
  const back = st.useStudio.getState().doc.objects.find((o) => o.id === box).position[2];
  return { z0: z[0], z4: z[3], zEnd: z[z.length - 1], minZ: Math.min(...z), live, back, frames: z.length, info: P.cacheInfo(box) };
});
ok(rest.frames === 72 && rest.z0 === 300, `rigid cache holds every frame (${rest.frames}) starting at the rest height`);
const zf = 300 - 0.5 * 9810 * (3 / 24) ** 2;
ok(near(rest.z4, zf, 2), `free fall follows gravity: z at frame 4 = ${rest.z4.toFixed(2)} (½gt² → ${zf.toFixed(2)})`);
ok(near(rest.zEnd, 10, 0.3) && rest.minZ > 9, `the 20 mm box comes to rest on the plane at z = ${rest.zEnd.toFixed(3)} (half its size), never sinking below ${rest.minZ.toFixed(2)}`);
ok(near(rest.live, rest.zEnd, 1e-4) && rest.back === 300, `scrubbing the timeline plays the cache (frame 72 → ${rest.live.toFixed(2)}, frame 1 → ${rest.back})`);
ok(rest.info.length === 1 && /frames 1–72/.test(rest.info[0]), `cache info: ${rest.info[0]}`);

// ================= bounciness: successive bounce peaks decrease
await reset(120);
const bounce = await S(async (st) => {
  const P = st.physics;
  const plane = mk('Ground', 'plane', { size: 300 }, [0, 0, 0]);
  const ball = mk('Ball', 'uvsphere', { radius: 10 }, [0, 0, 80]);
  setPhys(plane, { rigid: { ...P.DEFAULT_RIGID, type: 'passive', shape: 'box', bounciness: 0.9 } });
  setPhys(ball, { rigid: { ...P.DEFAULT_RIGID, type: 'active', shape: 'sphere', bounciness: 0.9, linearDamping: 0, angularDamping: 0 } });
  await P.bakeRigidBodies();
  const t = P.caches.rigid.get(ball);
  const z = Array.from({ length: t.pos.length / 3 }, (_, i) => t.pos[i * 3 + 2]);
  const peaks = [];
  for (let i = 1; i < z.length - 1; i++) if (z[i] > z[i - 1] && z[i] >= z[i + 1] && z[i] > 11) peaks.push(z[i]);
  return { peaks, min: Math.min(...z) };
});
ok(bounce.peaks.length >= 2 && bounce.peaks.every((p, i) => i === 0 || p < bounce.peaks[i - 1]) && bounce.peaks[0] < 80, `bounce heights decrease: ${bounce.peaks.map((p) => p.toFixed(1)).join(' > ')}`);
ok(bounce.peaks[0] > 30, `restitution 0.9 × 0.9 gives a strong first rebound (${bounce.peaks[0]?.toFixed(1)} mm of 80)`);
ok(bounce.min > 9.5, `the sphere (r = 10) never passes through the ground (lowest centre ${bounce.min.toFixed(2)})`);

// ================= constraints
await reset(48);
const cons = await S(async (st) => {
  const P = st.physics;
  const out = {};
  const pairs = {};
  for (const [i, type] of ['hinge', 'point', 'fixed', 'slider', 'spring'].entries()) {
    const y = i * 80;
    const a = mk(`Anchor ${type}`, 'cube', { size: 10 }, [0, y, 100]);
    const b = mk(`Bob ${type}`, 'cube', { size: 10 }, [30, y, 100]);
    setPhys(a, { rigid: { ...P.DEFAULT_RIGID, type: 'passive', shape: 'box' } });
    setPhys(b, { rigid: { ...P.DEFAULT_RIGID, type: 'active', shape: 'box', linearDamping: 0, angularDamping: 0 } });
    st.useStudio.setState({ selected: [a, b], active: b });
    // hinge axis = the constraint's Z: turn it to world Y so the bob swings down in the XZ plane
    const pivot = type === 'fixed' || type === 'slider' ? [15, y, 100] : type === 'spring' ? [30, y, 100] : [0, y, 100];
    const e = P.connectRigidBodies(type, pivot);
    if (type === 'hinge') { const d = st.useStudio.getState().doc; st.useStudio.setState({ doc: { ...d, objects: d.objects.map((o) => (o.id === e ? { ...o, rotation: [Math.PI / 2, 0, 0] } : o)) } }); }
    if (type === 'spring') { const d = st.useStudio.getState().doc; st.useStudio.setState({ doc: { ...d, objects: d.objects.map((o) => (o.id === e ? { ...o, physics: { constraint: { ...o.physics.constraint, stiffness: 1000, damping: 20 } } } : o)) } }); }
    pairs[type] = { b, pivot };
  }
  await P.bakeRigidBodies();
  for (const [type, { b, pivot }] of Object.entries(pairs)) {
    const t = P.caches.rigid.get(b);
    const n = t.pos.length / 3;
    const d = [], z = [], x = [], y = [];
    for (let i = 0; i < n; i++) {
      const p = [t.pos[i * 3], t.pos[i * 3 + 1], t.pos[i * 3 + 2]];
      d.push(Math.hypot(p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]));
      x.push(p[0]); y.push(p[1]); z.push(p[2]);
    }
    out[type] = { dMin: Math.min(...d), dMax: Math.max(...d), zMin: Math.min(...z), xMin: Math.min(...x), xMax: Math.max(...x), yDev: Math.max(...y.map((v) => Math.abs(v - y[0]))), zEnd: z[n - 1], xEnd: x[n - 1] };
  }
  return out;
});
const h = cons.hinge;
ok(h.zMin < 75 && h.dMax - h.dMin < 0.5 && near(h.dMin, 30, 0.5), `hinge: the bob swings down (lowest z ${h.zMin.toFixed(1)}) keeping its 30 mm distance to the pivot (${h.dMin.toFixed(2)}–${h.dMax.toFixed(2)})`);
ok(h.yDev < 0.3, `hinge: motion stays in the plane normal to the axis (|Δy| ≤ ${h.yDev.toFixed(3)})`);
ok(cons.point.zMin < 75 && cons.point.dMax - cons.point.dMin < 0.5, `point: free swing at a constant 30 mm radius (${cons.point.dMin.toFixed(2)}–${cons.point.dMax.toFixed(2)})`);
ok(Math.abs(cons.fixed.zEnd - 100) < 0.5 && Math.abs(cons.fixed.xEnd - 30) < 0.5, `fixed: the bob stays welded to the passive anchor (end ${cons.fixed.xEnd.toFixed(2)}, ${cons.fixed.zEnd.toFixed(2)})`);
ok(Math.abs(cons.slider.zEnd - 100) < 0.5 && cons.slider.yDev < 0.3, `slider (X axis): gravity cannot pull it off its rail (z ${cons.slider.zEnd.toFixed(2)})`);
ok(near(cons.spring.zEnd, 100 - 9.81, 1.5) && near(cons.spring.xEnd, 30, 1), `spring (1000 N/m, 1 kg): the bob settles mg/k = 9.8 mm below its anchor (z ${cons.spring.zEnd.toFixed(2)})`);

// bake to keyframes
const keys = await S((st) => {
  const P = st.physics;
  const s = st.useStudio.getState();
  const bob = s.doc.objects.find((o) => o.name === 'Bob hinge');
  const t = P.caches.rigid.get(bob.id);
  const want = [t.pos[20 * 3], t.pos[20 * 3 + 2], t.rot[20 * 3 + 1]];
  P.bakeRigidToKeyframes();
  const o = st.useStudio.getState().doc.objects.find((x) => x.id === bob.id);
  const got = [st.evalCurve(o.anim['position.0'], 21), st.evalCurve(o.anim['position.2'], 21), st.evalCurve(o.anim['rotation.1'], 21)];
  return { want, got, keys: o.anim['position.0'].length, rigidLeft: !!o.physics?.rigid, caches: P.caches.rigid.size };
});
ok(keys.keys === 48 && !keys.rigidLeft && keys.caches === 0, `bake to keyframes: ${keys.keys} keys per channel, the rigid body and its cache are removed`);
ok(keys.want.every((w, i) => near(w, keys.got[i], 1e-3)), `keyed values match the simulation (${keys.got.map((v) => v.toFixed(3)).join(', ')})`);

// ================= drop to floor
await reset(24);
const dropRes = await S(async (st) => {
  const P = st.physics;
  const a = mk('Tilted', 'cube', { size: 20 }, [0, 0, 60], { rotation: [0.6, 0.3, 0.2] });
  const b = mk('Table', 'cube', { size: 20 }, [80, 0, 10]);
  const c = mk('On table', 'cube', { size: 10 }, [80, 0, 70]);
  st.useStudio.setState({ selected: [a, c], active: a });
  await P.dropToFloor();
  const s = st.useStudio.getState();
  const minZ = (id) => { const o = s.doc.objects.find((x) => x.id === id); const m = st.objectMatrix(o).elements; let lo = 1e9; for (let i = 0; i < o.mesh.v.length; i += 3) lo = Math.min(lo, m[2] * o.mesh.v[i] + m[6] * o.mesh.v[i + 1] + m[10] * o.mesh.v[i + 2] + m[14]); return lo; };
  return { a: minZ(a), c: minZ(c), table: s.doc.objects.find((x) => x.id === b).position, undo: s.past.at(-1).label };
});
ok(near(dropRes.a, 0, 0.4), `drop to floor: the tilted cube lands flat on the floor (lowest point z = ${dropRes.a.toFixed(3)})`);
ok(near(dropRes.c, 20, 0.4) && dropRes.table[2] === 10, `…and the small cube lands on the (unselected, static) table top at z = ${dropRes.c.toFixed(3)}`);
ok(dropRes.undo === 'Drop to floor', 'drop to floor is one undo step');

// ================= cloth: pinned corners stay, the rest falls; collisions
await reset(30);
const cloth = await S(async (st) => {
  const P = st.physics;
  const g = mk('Cloth', 'grid', { size: 40, subdivisions: 12 }, [0, 0, 50]);
  const o = st.useStudio.getState().doc.objects.find((x) => x.id === g);
  const v = o.mesh.v, nv = v.length / 3;
  // pin the two corners at +Y
  let maxY = -1e9, minX = 1e9, maxX = -1e9;
  for (let i = 0; i < nv; i++) { maxY = Math.max(maxY, v[i * 3 + 1]); minX = Math.min(minX, v[i * 3]); maxX = Math.max(maxX, v[i * 3]); }
  const pin = new Float32Array(nv);
  const corners = [];
  for (let i = 0; i < nv; i++) if (Math.abs(v[i * 3 + 1] - maxY) < 1e-4 && (Math.abs(v[i * 3] - minX) < 1e-4 || Math.abs(v[i * 3] - maxX) < 1e-4)) { pin[i] = 1; corners.push(i); }
  const d = st.useStudio.getState().doc;
  st.useStudio.setState({ doc: { ...d, objects: d.objects.map((x) => (x.id === g ? { ...x, groups: { Pin: pin }, physics: { cloth: { ...P.DEFAULT_CLOTH, pinGroup: 'Pin' } } } : x)) } });
  const t0 = performance.now();
  const tr = await P.bakeDeformable(g, 'cloth');
  const ms = performance.now() - t0;
  const last = tr.frames[tr.frames.length - 1];
  const cornerMove = Math.max(...corners.map((i) => Math.hypot(last[i * 3] - v[i * 3], last[i * 3 + 1] - v[i * 3 + 1], last[i * 3 + 2] - v[i * 3 + 2])));
  let meanZ = 0, minZ = 1e9;
  for (let i = 0; i < nv; i++) { meanZ += last[i * 3 + 2]; minZ = Math.min(minZ, last[i * 3 + 2]); }
  meanZ /= nv;
  // stretch: edge lengths stay near the rest length
  const t = st.poly.topo(o.mesh);
  let maxStretch = 0;
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = t.edges[e * 2], b = t.edges[e * 2 + 1];
    const L0 = Math.hypot(v[a * 3] - v[b * 3], v[a * 3 + 1] - v[b * 3 + 1], v[a * 3 + 2] - v[b * 3 + 2]);
    const L1 = Math.hypot(last[a * 3] - last[b * 3], last[a * 3 + 1] - last[b * 3 + 1], last[a * 3 + 2] - last[b * 3 + 2]);
    maxStretch = Math.max(maxStretch, L1 / L0);
  }
  // timeline: scrub to frame 15 → the viewport / export mesh is that cache frame
  st.setFrame(15);
  const em = await st.evaluatedMesh(st.useStudio.getState().doc.objects.find((x) => x.id === g));
  const f15 = tr.frames[14];
  let same = true;
  for (let i = 0; i < f15.length; i++) if (Math.abs(em.v[i] - f15[i]) > 1e-5) { same = false; break; }
  return { corners: corners.length, cornerMove, meanZ, minZ, maxStretch, frames: tr.frames.length, same, ms };
});
ok(cloth.corners === 2 && cloth.cornerMove < 1e-4, `cloth: the 2 pinned corners stay put (moved ${cloth.cornerMove.toExponential(1)} mm)`);
ok(cloth.meanZ < -10 && cloth.minZ < -25, `cloth: the free part hangs down (mean local z ${cloth.meanZ.toFixed(1)}, lowest ${cloth.minZ.toFixed(1)})`);
ok(cloth.maxStretch < 1.12, `cloth: stretch stiffness keeps edges within ${((cloth.maxStretch - 1) * 100).toFixed(1)} % of their rest length`);
ok(cloth.frames === 30 && cloth.same, `cloth cache: ${cloth.frames} frames; scrubbing to frame 15 shows that frame (evaluated mesh = cache) [${cloth.ms.toFixed(0)} ms]`);
const view = await S((st) => {
  const s = st.useStudio.getState();
  const id = s.doc.objects[0].id;
  const pos = () => Array.from(st.view.meshes.get(id).geometry.getAttribute('position').array.slice(0, 600));
  return new Promise((r) => { st.setFrame(1); setTimeout(() => { const a = pos(); st.setFrame(30); setTimeout(() => { const b = pos(); r(a.some((x, i) => Math.abs(x - b[i]) > 1)); }, 300); }, 300); });
});
ok(view, 'the viewport mesh changes as the timeline moves through the cloth cache');

// cloth on a sphere collider (and a floor plane)
await reset(36);
const drape = await S(async (st) => {
  const P = st.physics;
  const ball = mk('Ball', 'uvsphere', { radius: 10, segments: 24, rings: 12 }, [0, 0, 0]);
  const floor = mk('Floor', 'plane', { size: 200 }, [0, 0, -10]);
  const g = mk('Cloth', 'grid', { size: 40, subdivisions: 14 }, [0, 0, 16]);
  setPhys(ball, { collision: { ...P.DEFAULT_COLLISION, shape: 'mesh', thickness: 0.5 } });
  setPhys(floor, { collision: { ...P.DEFAULT_COLLISION, shape: 'plane', thickness: 0.5 } });
  setPhys(g, { cloth: { ...P.DEFAULT_CLOTH, bend: 0.05 } });
  const tr = await P.bakeDeformable(g, 'cloth');
  const last = tr.frames[tr.frames.length - 1];
  let inside = 0, minR = 1e9, lowest = 1e9, top = -1e9;
  for (let i = 0; i < last.length; i += 3) {
    const x = last[i], y = last[i + 1], z = last[i + 2] + 16;
    const r = Math.hypot(x, y, z);
    minR = Math.min(minR, r);
    if (r < 9.9) inside++;
    lowest = Math.min(lowest, z);
    if (Math.hypot(x, y) < 2) top = Math.max(top, z);
  }
  let mx = 0, my = 0;
  for (let i = 0; i < last.length; i += 3) { mx += last[i]; my += last[i + 1]; }
  return { inside, minR, lowest, top, mx: mx / (last.length / 3), my: my / (last.length / 3) };
});
ok(drape.inside === 0 && drape.minR > 9.9, `cloth drapes over the mesh sphere collider: no vertex inside (closest ${drape.minR.toFixed(2)} mm from the centre, r = 10)`);
ok(near(drape.top, 10.5, 1.2), `the cloth rests on top of the sphere (centre at z ${drape.top.toFixed(2)} ≈ 10 + thickness; drift ${drape.mx.toFixed(2)}, ${drape.my.toFixed(2)})`);
ok(drape.lowest > -10.2, `and stops on the floor plane (lowest z ${drape.lowest.toFixed(2)} ≥ −10)`);

// self collision + wind
const selfc = await S(async (st) => {
  const P = st.physics;
  st.physics.freeAll();
  const d0 = st.useStudio.getState().doc;
  st.useStudio.setState({ doc: { ...d0, objects: [] } });
  const g = mk('Flag', 'grid', { size: 30, subdivisions: 10 }, [0, 0, 40], { rotation: [Math.PI / 2, 0, 0] });
  const o = st.useStudio.getState().doc.objects.find((x) => x.id === g);
  const nv = o.mesh.v.length / 3;
  const pin = new Float32Array(nv);
  for (let i = 0; i < nv; i++) if (o.mesh.v[i * 3] < -14.9) pin[i] = 1;
  const d = st.useStudio.getState().doc;
  st.useStudio.setState({ doc: { ...d, objects: d.objects.map((x) => (x.id === g ? { ...x, groups: { Pin: pin }, physics: { cloth: { ...P.DEFAULT_CLOTH, pinGroup: 'Pin', selfCollision: true } } } : x)) } });
  const calm = await P.bakeDeformable(g, 'cloth');
  P.addForceField('wind');
  const w = st.useStudio.getState().active;
  const d2 = st.useStudio.getState().doc;
  // wind along world −Y (the flag's normal): field Z axis turned to −Y
  st.useStudio.setState({ doc: { ...d2, objects: d2.objects.map((x) => (x.id === w ? { ...x, rotation: [Math.PI / 2, 0, 0], physics: { field: { ...x.physics.field, strength: 3 } } } : x)) } });
  const windy = await P.bakeDeformable(g, 'cloth');
  const meanY = (f) => { let s = 0; for (let i = 0; i < f.length; i += 3) s += f[i + 1]; return s / (f.length / 3); };
  // local y of the flag = −world z … compare in world: rotation x 90° maps local (x,y,z) → (x, −z, y)
  const worldY = (f) => -meanY(f.map((v, i) => (i % 3 === 1 ? f[i + 1] : v)));
  return { calm: worldY(calm.frames.at(-1)), windy: worldY(windy.frames.at(-1)) };
});
ok(selfc.windy < selfc.calm - 2, `wind field blows the pinned flag along its axis (mean world y ${selfc.calm.toFixed(2)} → ${selfc.windy.toFixed(2)})`);

// ================= soft body keeps its volume when it lands
await reset(36);
const soft = await S(async (st) => {
  const P = st.physics;
  const floor = mk('Floor', 'plane', { size: 200 }, [0, 0, 0]);
  const b = mk('Jelly', 'icosphere', { radius: 10, subdivisions: 2 }, [0, 0, 25]);
  setPhys(floor, { collision: { ...P.DEFAULT_COLLISION, shape: 'plane', thickness: 0.3 } });
  setPhys(b, { soft: { ...P.DEFAULT_SOFT } });
  const o = st.useStudio.getState().doc.objects.find((x) => x.id === b);
  const { tris } = st.poly.triangulate(o.mesh);
  const tr = await P.bakeDeformable(b, 'soft');
  const V0 = P.meshVolume(tris, tr.frames[0]);
  const vols = tr.frames.map((f) => P.meshVolume(tris, f) / V0);
  const last = tr.frames.at(-1);
  let minZ = 1e9, cz = 0;
  for (let i = 0; i < last.length; i += 3) { minZ = Math.min(minZ, last[i + 2] + 25); cz += last[i + 2] + 25; }
  return { vMin: Math.min(...vols), vMax: Math.max(...vols), minZ, cz: cz / (last.length / 3) };
});
ok(soft.cz < 14 && soft.minZ > -0.5, `soft body falls and lands on the floor (centre z ${soft.cz.toFixed(2)}, lowest ${soft.minZ.toFixed(2)})`);
ok(soft.vMin > 0.85 && soft.vMax < 1.15, `soft body keeps its volume while squashing (${(soft.vMin * 100).toFixed(1)}–${(soft.vMax * 100).toFixed(1)} %)`);

// ================= render / export use the cache
const rend = await S(async (st) => {
  const doc = st.useStudio.getState().doc;
  const b = doc.objects.find((x) => x.name === 'Jelly');
  const z = async (frame) => { const built = await st.buildRenderScene(doc, { frame }); let lo = 1e9; built.scene.traverse((n) => { if (n.isMesh && n.name === 'Jelly') { n.updateMatrixWorld(); const p = n.geometry.getAttribute('position'); for (let i = 0; i < p.count; i++) lo = Math.min(lo, p.getZ(i) + n.matrixWorld.elements[14]); } }); built.dispose(); return lo; };
  return { f1: await z(1), f36: await z(36), id: b.id };
});
ok(rend.f1 > 14 && rend.f36 < 1, `final renders use the cache at each frame (lowest z frame 1: ${rend.f1.toFixed(2)}, frame 36: ${rend.f36.toFixed(2)})`);

// ================= UI: Physics tab, add a rigid body, bake from the panel
await reset(24);
await S((st) => { const id = mk('UI cube', 'cube', { size: 20 }, [0, 0, 40]); st.useStudio.setState({ selected: [id], active: id, panel: 'physics' }); });
await page.waitForSelector('[data-testid=physics-panel]');
await page.click('[data-testid=phys-add-rigid]');
await page.waitForSelector('[data-testid=phys-rigid]');
await page.selectOption('[data-testid=rigid-shape]', 'box');
ok(await S((st) => st.useStudio.getState().doc.objects[0].physics.rigid.shape === 'box'), 'Physics tab: Rigid body added and its shape set from the panel');
await page.click('[data-testid=menu-physics]');
ok(await page.isVisible('text=Rigid body: add passive') && await page.isVisible('text=Force field: vortex'), 'Physics menu lists the commands');
await page.keyboard.press('Escape');
await page.click('[data-testid=phys-bake]');
await page.waitForFunction(() => document.querySelector('[data-testid=phys-cache-info]')?.textContent.includes('Rigid body'));
ok(true, 'Bake from the panel fills the rigid body cache (shown in the Cache section)');
await shot(page, 'p62-physics-panel');

// ================= save / load keeps physics settings
const saved = await S((st) => {
  const d = st.useStudio.getState().doc;
  const back = st.parseDoc(st.serializeDoc({ ...d, physicsWorld: { gravity: [0, 0, -3], substeps: 7, solverIterations: 9, speed: 1, enabled: true } }));
  return { rigid: back.objects[0].physics?.rigid?.shape, g: back.physicsWorld?.gravity?.[2], sub: back.physicsWorld?.substeps };
});
ok(saved.rigid === 'box' && saved.g === -3 && saved.sub === 7, 'saving the scene keeps physics settings and scene gravity / substeps');

await finish(browser, problems);
