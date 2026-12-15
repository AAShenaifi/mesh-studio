// Phase 63: Studio physics — particle emitters (count = rate × time, lifetime, gravity, force fields,
// collisions, instanced objects), hair (strand lengths, children / clumping / curl, dynamics, convert to
// mesh / curves), fluid-lite (particles stay in the domain, marching-cubes surface), renders with
// particles, and the animated GLB export (rigid transforms + cloth morph targets).
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(400);

const reset = (end = 60) => S((st, end) => {
  const s = st.useStudio.getState();
  st.physics.freeAll();
  st.useStudio.setState({ doc: { ...s.doc, objects: [], physicsWorld: undefined, timeline: { start: 1, end, fps: 24, frame: 1 } }, selected: [], active: null, past: [] });
  window.mk = (name, kind, params, pos, extra = {}) => st.addObject(name, st.primitive(kind, params), pos, extra).id;
  window.setPhys = (id, physics) => { const d = st.useStudio.getState().doc; st.useStudio.setState({ doc: { ...d, objects: d.objects.map((o) => (o.id === id ? { ...o, physics: { ...o.physics, ...physics } } : o)) } }); };
  window.sys = (patch) => ({ ...st.physics.newParticleSystem('ps' + Math.random().toString(36).slice(2), patch.type ?? 'emitter'), ...patch });
}, end);

// ================= emitter: count = rate × time, lifetime, gravity
await reset(80);
const em = await S(async (st) => {
  const P = st.physics;
  const e = mk('Emitter', 'plane', { size: 20 }, [0, 0, 0]);
  const a = sys({ count: 100, frameStart: 1, frameEnd: 51, lifetime: 1000, normalVelocity: 0, gravity: 1 });
  const b = sys({ count: 100, frameStart: 1, frameEnd: 51, lifetime: 10, normalVelocity: 0, gravity: 0, seed: 3 });
  setPhys(e, { particles: [a, b] });
  await P.bakeEmitter(e, a.id);
  await P.bakeEmitter(e, b.id);
  const n = (id, f) => P.particleFrame(e, id, f)?.n ?? 0;
  // particle 0 is born at frame 1: after 1 s (frame 25) it fell ½ g t²
  const f25 = P.particleFrame(e, a.id, 25);
  const k0 = Array.from(f25.index).indexOf(0);
  return { n1: n(a.id, 1), n26: n(a.id, 26), n51: n(a.id, 51), n80: n(a.id, 80), life41: n(b.id, 41), life70: n(b.id, 70), z0: f25.pos[k0 * 3 + 2] };
});
ok(em.n1 === 0 && em.n26 === 50 && em.n51 === 100 && em.n80 === 100, `emitter: 100 particles over frames 1–51 (2 / frame): alive at 1 / 26 / 51 / 80 = ${em.n1} / ${em.n26} / ${em.n51} / ${em.n80} (= rate × time)`);
ok(em.life41 >= 19 && em.life41 <= 20 && em.life70 === 0, `lifetime 10 frames: ${em.life41} alive at frame 41 (rate × lifetime = 20), ${em.life70} after emission ends`);
ok(near(em.z0, -4905, 4905 * 0.02), `gravity: a particle falls ½gt² in 1 s (z = ${em.z0.toFixed(0)} mm ≈ −4905)`);

// ================= force fields on particles
await reset(25);
const fields = await S(async (st) => {
  const P = st.physics;
  const e = mk('Emitter', 'plane', { size: 2 }, [0, 0, 0]);
  const s = sys({ count: 1, frameStart: 1, frameEnd: 1, lifetime: 1000, normalVelocity: 0, gravity: 0 });
  setPhys(e, { particles: [s] });
  const run = async () => { await P.bakeEmitter(e, s.id); const f = P.particleFrame(e, s.id, 25); return [f.pos[0], f.pos[1], f.pos[2]]; };
  const free = await run();
  // wind: field Z turned to +X, 1 m/s² for 1 s → 500 mm
  st.useStudio.setState({ selected: [], active: null });
  P.addForceField('wind');
  const w = st.useStudio.getState().active;
  const patch = (id, rot, field, pos) => { const d = st.useStudio.getState().doc; st.useStudio.setState({ doc: { ...d, objects: d.objects.map((o) => (o.id === id ? { ...o, rotation: rot, position: pos ?? o.position, physics: { field: { ...o.physics.field, ...field } } } : o)) } }); };
  patch(w, [0, Math.PI / 2, 0], { strength: 1 });
  const wind = await run();
  // attractor (negative force) at x = 200
  patch(w, [0, 0, 0], { type: 'force', strength: -1 }, [200, 0, 0]);
  const attract = await run();
  // vortex around Z through x = 100: a particle at the origin is pushed along ±Y
  patch(w, [0, 0, 0], { type: 'vortex', strength: 1 }, [100, 0, 0]);
  const vortex = await run();
  patch(w, [0, 0, 0], { type: 'turbulence', strength: 2, size: 50 }, [0, 0, 0]);
  const turb = await run();
  // falloff: max distance smaller than the particle's distance → no effect
  patch(w, [0, 0, 0], { type: 'force', strength: -1, falloff: 'sphere', maxDistance: 50 }, [200, 0, 0]);
  const far = await run();
  const rel = (v) => v.map((x, i) => x - free[i]);
  return { free: [0, 0, 0], wind: rel(wind), attract: rel(attract), vortex: rel(vortex), turb: rel(turb), far: rel(far) };
});
ok(near(fields.wind[0], 500, 10) && Math.abs(fields.wind[2]) < 1, `wind (1 m/s² along its Z axis) moves it ½at² = ${fields.wind[0].toFixed(1)} mm in 1 s`);
ok(fields.attract[0] > 150 && Math.abs(fields.attract[1]) < 2, `force field with negative strength attracts the particle toward it (x = ${fields.attract[0].toFixed(1)})`);
ok(Math.abs(fields.vortex[1]) > 300 && Math.abs(fields.vortex[2]) < 1e-6, `vortex pushes it around its axis (y = ${fields.vortex[1].toFixed(1)})`);
ok(Math.hypot(...fields.turb) > 10, `turbulence (noise) displaces it (${fields.turb.map((v) => v.toFixed(1)).join(', ')})`);
ok(fields.far.every((v) => Math.abs(v) < 1e-6), 'falloff max distance limits the field');

// ================= collisions, instanced objects, render
await reset(36);
const col = await S(async (st) => {
  const P = st.physics;
  const floor = mk('Floor', 'plane', { size: 400 }, [0, 0, 0]);
  const e = mk('Emitter', 'plane', { size: 20 }, [0, 0, 40]);
  const inst = mk('Pebble', 'icosphere', { radius: 1, subdivisions: 1 }, [200, 0, 0]);
  setPhys(floor, { collision: { ...P.DEFAULT_COLLISION, shape: 'mesh', bounce: 0.2, friction: 0.5 } });
  const s = sys({ count: 60, frameStart: 1, frameEnd: 10, lifetime: 1000, normalVelocity: 0, randomVelocity: 50, render: 'object', instanceObject: inst, size: 1 });
  setPhys(e, { particles: [s] });
  await P.bakeEmitter(e, s.id);
  let minZ = 1e9;
  for (let f = 1; f <= 36; f++) { const pf = P.particleFrame(e, s.id, f); for (let k = 0; k < (pf?.n ?? 0); k++) minZ = Math.min(minZ, pf.pos[k * 3 + 2]); }
  const pf = P.particleFrame(e, s.id, 36);
  const parts = P.physicsRenderParts(st.useStudio.getState().doc, 36);
  const instTris = st.renderGeometry(st.primitive('icosphere', { radius: 1, subdivisions: 1 }), false, 0, 1).geometry.getAttribute('position').count;
  st.setFrame(36);
  const built = await st.buildRenderScene(st.useStudio.getState().doc, { frame: 36 });
  let found = 0;
  built.scene.traverse((n) => { if (n.isMesh && /Particles/.test(n.name)) found = n.geometry.getAttribute('position').count; });
  built.dispose();
  return { minZ, n: pf.n, partVerts: parts[0]?.geometry.getAttribute('position').count, instTris, found, lowAtEnd: Math.max(...Array.from({ length: pf.n }, (_, k) => pf.pos[k * 3 + 2])) };
});
ok(col.minZ > -0.6, `particles collide with the floor and never fall through (lowest z ${col.minZ.toFixed(2)})`);
ok(col.lowAtEnd < 2, `bounce 0.2 lets them settle on the floor (highest at the end ${col.lowAtEnd.toFixed(2)})`);
ok(col.partVerts === col.n * col.instTris, `instanced object render: ${col.n} copies × ${col.instTris} vertices`);
ok(col.found === col.partVerts, 'final renders include the particles at that frame');
await page.waitForTimeout(300);
await shot(page, 'p63-particles');

// ================= hair
await reset(30);
const hair = await S(async (st) => {
  const P = st.physics;
  const e = mk('Head', 'uvsphere', { radius: 10 }, [0, 0, 20]);
  const h = sys({ type: 'hair', count: 50, hairLength: 8, segments: 6 });
  setPhys(e, { particles: [h] });
  const o = () => st.useStudio.getState().doc.objects.find((x) => x.id === e);
  const lens = P.strandLengths(P.hairParents(o(), h));
  // roots on the surface (10 mm from the centre)
  const par = P.hairParents(o(), h);
  let rootErr = 0;
  for (let i = 0; i < par.count; i++) { const q = i * par.pts * 3; rootErr = Math.max(rootErr, Math.abs(Math.hypot(par.p[q], par.p[q + 1], par.p[q + 2] - 20) - 10)); }
  const rnd = P.strandLengths(P.hairParents(o(), { ...h, lengthRandom: 0.5 }));
  const kids = P.hairAt(o(), { ...h, children: 5, childRadius: 2, clump: 1 }, 1);
  let tipGap = 0, rootGap = 0;
  for (let i = 0; i < kids.children.count; i++) {
    const p = Math.floor(i / 5);
    const c = i * kids.children.pts * 3 + (kids.children.pts - 1) * 3, q = p * par.pts * 3 + (par.pts - 1) * 3;
    tipGap = Math.max(tipGap, Math.hypot(kids.children.p[c] - par.p[q], kids.children.p[c + 1] - par.p[q + 1], kids.children.p[c + 2] - par.p[q + 2]));
    rootGap = Math.max(rootGap, Math.hypot(kids.children.p[i * kids.children.pts * 3] - par.p[p * par.pts * 3], kids.children.p[i * kids.children.pts * 3 + 1] - par.p[p * par.pts * 3 + 1]));
  }
  const curl = P.hairAt(o(), { ...h, children: 3, childRadius: 0, curlRadius: 1, curlFrequency: 2 }, 1);
  let curlDev = 0;
  for (let i = 0; i < curl.children.count; i++) { const p = Math.floor(i / 3); const c = i * curl.children.pts * 3 + 3 * 3, q = p * par.pts * 3 + 3 * 3; curlDev = Math.max(curlDev, Math.hypot(curl.children.p[c] - par.p[q], curl.children.p[c + 1] - par.p[q + 1], curl.children.p[c + 2] - par.p[q + 2])); }
  const droop = P.hairParents(o(), { ...h, hairGravity: 4 });
  // dynamics
  setPhys(e, { particles: [{ ...h, dynamics: true, stiffness: 0.05 }] });
  await P.bakeHair(e, h.id);
  const dyn = P.hairAt(o(), { ...h, dynamics: true }, 30).parents;
  const dl = P.strandLengths(dyn);
  let tipDrop = 0;
  for (let i = 0; i < dyn.count; i++) { const q = i * dyn.pts * 3 + (dyn.pts - 1) * 3; tipDrop += par.p[q + 2] - dyn.p[q + 2]; }
  // convert / export
  st.useStudio.setState({ selected: [e], active: e });
  P.hairToMesh(e, h.id);
  const meshObj = st.useStudio.getState().doc.objects.at(-1);
  const objText = P.hairCurvesObj(o(), h.id, 1);
  return {
    count: lens.length, lMin: Math.min(...lens), lMax: Math.max(...lens), rootErr, rMin: Math.min(...rnd), rMax: Math.max(...rnd), kids: kids.children.count, tipGap, rootGap, curlDev,
    droopLen: Math.max(...P.strandLengths(droop).map((l) => Math.abs(l - 8))), dlMax: Math.max(...dl.map((l) => Math.abs(l - 8))), tipDrop: tipDrop / dyn.count,
    meshFaces: st.poly.nFaces(meshObj.mesh), meshName: meshObj.name, lines: objText.split('\n').filter((l) => l.startsWith('l ')).length,
  };
});
ok(hair.count === 50 && near(hair.lMin, 8, 1e-3) && near(hair.lMax, 8, 1e-3), `hair: 50 strands, every one 8 mm long (${hair.lMin.toFixed(4)}–${hair.lMax.toFixed(4)})`);
ok(hair.rootErr < 0.15, `roots sit on the surface (max error ${hair.rootErr.toFixed(4)} mm)`);
ok(hair.rMin >= 4 - 1e-3 && hair.rMax <= 8 + 1e-3 && hair.rMax - hair.rMin > 1, `length random 0.5 → lengths ${hair.rMin.toFixed(2)}–${hair.rMax.toFixed(2)} mm`);
ok(hair.kids === 250 && hair.tipGap < 1e-3 && hair.rootGap > 0.3, `children: 5 per strand (${hair.kids}); clump 1 joins their tips to the parent (gap ${hair.tipGap.toExponential(1)}) while roots spread (${hair.rootGap.toFixed(2)} mm)`);
ok(hair.curlDev > 0.5 && hair.curlDev < 1.01, `curl winds children around the parent (radius ${hair.curlDev.toFixed(2)} mm of 1)`);
ok(hair.droopLen < 1e-3, 'droop bends strands without changing their length');
ok(hair.dlMax < 0.05 && hair.tipDrop > 0.5, `hair dynamics: tips sag ${hair.tipDrop.toFixed(2)} mm under gravity, strand lengths kept (±${hair.dlMax.toFixed(3)})`);
ok(hair.meshFaces === 50 * (6 * 4 + 1) && /hair/.test(hair.meshName), `hair → mesh: ${hair.meshFaces} faces (4-sided tubes + tip caps)`);
ok(hair.lines === 50, `hair → curves: ${hair.lines} OBJ polylines`);
await S((st) => st.useStudio.setState({ selected: [], active: null }));
await shot(page, 'p63-hair');

// ================= fluid
await reset(30);
const fluid = await S(async (st) => {
  const P = st.physics;
  P.addFluidDomain(40);
  const d = st.useStudio.getState().active;
  const dd = st.useStudio.getState().doc;
  st.useStudio.setState({ doc: { ...dd, objects: dd.objects.map((o) => (o.id === d ? { ...o, physics: { fluid: { ...o.physics.fluid, domain: { ...o.physics.fluid.domain, resolution: 12, fillHeight: 0.4 } } } } : o)) } });
  const t0 = performance.now();
  const tr = await P.bakeFluid(d);
  const ms = performance.now() - t0;
  const box = P.domainBox(st.useStudio.getState().doc, d);
  let out = 0, n0 = tr.frames[0].length / 3, sameN = true;
  for (const f of tr.frames) {
    if (f.length / 3 !== n0) sameN = false;
    for (let i = 0; i < f.length; i += 3) for (let a = 0; a < 3; a++) if (f[i + a] < box.min[a] - 1e-3 || f[i + a] > box.max[a] + 1e-3) out++;
  }
  const meanZ = (f) => { let s = 0; for (let i = 2; i < f.length; i += 3) s += f[i]; return s / (f.length / 3); };
  const surf = P.fluidMesh(d, 30);
  const vol = P.meshVolume(Uint32Array.from(st.poly.triangulate(surf).tris), surf.v);
  st.useStudio.setState({ selected: [d], active: d });
  st.setFrame(30);
  P.fluidToMesh(d);
  const liquid = st.useStudio.getState().doc.objects.at(-1);
  return { n0, sameN, out, frames: tr.frames.length, ms, z0: meanZ(tr.frames[0]), z1: meanZ(tr.frames.at(-1)), faces: st.poly.nFaces(surf), vol, liquidFaces: st.poly.nFaces(liquid.mesh), box };
});
ok(fluid.n0 > 500 && fluid.sameN && fluid.frames === 30, `fluid: ${fluid.n0} particles filled 40 % of the domain, kept over ${fluid.frames} frames [${fluid.ms.toFixed(0)} ms]`);
ok(fluid.out === 0, 'every fluid particle stays inside the domain box in every frame');
ok(fluid.z1 < fluid.z0 + 0.5, `the liquid settles under gravity (mean z ${fluid.z0.toFixed(2)} → ${fluid.z1.toFixed(2)})`);
const expectVol = 40 * 40 * 16;
ok(fluid.faces > 100 && fluid.vol > expectVol * 0.5 && fluid.vol < expectVol * 1.6, `marching-cubes surface: ${fluid.faces} triangles enclosing ${fluid.vol.toFixed(0)} mm³ (fill ≈ ${expectVol})`);
ok(fluid.liquidFaces === fluid.faces, 'liquid → mesh adds the surface as an object');
await S((st) => st.useStudio.setState({ selected: [], active: null }));
await shot(page, 'p63-fluid');

// ================= bake all + animated GLB (rigid transforms, cloth morphs)
await reset(24);
const glb = await S(async (st) => {
  const P = st.physics;
  const floor = mk('Floor', 'plane', { size: 200 }, [0, 0, 0]);
  const box = mk('Falling box', 'cube', { size: 10 }, [0, 0, 60]);
  const cloth = mk('Sheet', 'grid', { size: 20, subdivisions: 6 }, [50, 0, 30]);
  setPhys(floor, { rigid: { ...P.DEFAULT_RIGID, type: 'passive', shape: 'box' }, collision: { ...P.DEFAULT_COLLISION, shape: 'plane' } });
  setPhys(box, { rigid: { ...P.DEFAULT_RIGID, shape: 'box' } });
  setPhys(cloth, { cloth: { ...P.DEFAULT_CLOTH } });
  const msg = await P.bakeAll();
  const { data, tracks, morphFrames } = await P.buildAnimatedGlb();
  const dv = new DataView(data);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, jsonLen)));
  const anim = json.animations?.[0];
  const sheetMesh = json.meshes.find((m) => m.primitives[0].targets);
  const input = json.accessors[anim.samplers[0].input];
  return { msg, tracks, morphFrames, channels: anim.channels.length, paths: [...new Set(anim.channels.map((c) => c.target.path))], targets: sheetMesh?.primitives[0].targets.length, tMax: input.max[0], magic: dv.getUint32(0, true) };
});
ok(/rigid/.test(glb.msg) && /cloth/.test(glb.msg), `Bake all: ${glb.msg}`);
ok(glb.magic === 0x46546c67 && glb.paths.includes('translation') && glb.paths.includes('rotation'), `animated GLB: node translation / rotation channels for the rigid body (${glb.channels} channels)`);
ok(glb.paths.includes('weights') && glb.targets === glb.morphFrames && glb.targets >= 20, `cloth exported as ${glb.targets} morph targets with a weights track`);
ok(near(glb.tMax, 23 / 24, 1e-3), `animation lasts the frame range (${glb.tMax.toFixed(3)} s)`);

await finish(browser, problems);
