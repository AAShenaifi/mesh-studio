// Phase 60: rigging extras — bone constraints (IK with CCD / FABRIK, chain length, pole target,
// limits, Copy Rotation / Location, Track To, Damped Track) evaluated in pose and animation, IK
// targets dragged in Pose mode and G; object constraints (Child Of, Track To, Follow Path, Copy
// Transforms, Limit Location, influence); shape keys (edit a key in Edit mode, values, ranges,
// relative keys, mute, keyframes, new shape from mix, basis edits, GLB morph targets); drivers.
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);
const near = (a, b, e = 1e-3) => a.every((v, i) => Math.abs(v - b[i]) <= e);

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(400);
const vb = await page.locator('[data-testid=studio-viewport]').boundingBox();

// ================= IK on a 2-bone chain
const setup = await S((st) => {
  st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [], textures: [] }, selected: [], active: null, past: [] });
  const a = st.rigActions.addArmature();
  const b0 = st.useStudio.getState().doc.objects[0].armature.bones[0];
  st.rigActions.setBone(b0.id, { head: [0, 0, 0], tail: [0, 0, 20], name: 'Lower' });
  st.useStudio.setState({ activeBone: b0.id });
  const b1 = st.rigActions.addBone({ name: 'Upper' });
  const ik = st.rigTools.addIKWithTarget(a.id, b1.id, 2);
  return { arm: a.id, lower: b0.id, upper: b1.id, target: ik.target, con: ik.constraint.id };
});
const evalSegs = () => S((st, a) => {
  const d = st.evalDoc(st.useStudio.getState().doc);
  const o = d.objects.find((x) => x.id === a);
  return Object.fromEntries([...st.rig.posedSegments(o.armature).entries()].map(([k, v]) => [k, { head: v.head, tail: v.tail }]));
}, setup.arm);
let segs = await evalSegs();
ok(near(segs[setup.upper].tail, [0, 0, 40], 1e-3) && near(segs[setup.target].head, [0, 0, 40]), 'Add IK with target: control bone at the tail, chain still at rest');
// move the IK target bone (pose location) → the chain reaches it
await S((st, s) => st.rigActions.setPose(s.target, { loc: [15, -20, 0] }, 'Move', s.arm), setup);
segs = await evalSegs();
const goal1 = segs[setup.target].head;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
ok(dist(segs[setup.upper].tail, goal1) < 0.05, `CCD IK: the chain tip reaches the target (${goal1.map((v) => v.toFixed(1))}, error ${dist(segs[setup.upper].tail, goal1).toFixed(4)})`);
ok(Math.abs(dist(segs[setup.lower].head, segs[setup.lower].tail) - 20) < 1e-3 && Math.abs(dist(segs[setup.upper].head, segs[setup.upper].tail) - 20) < 1e-3, 'IK keeps the bone lengths');
const stored = await S((st, s) => st.useStudio.getState().doc.objects.find((o) => o.id === s.arm).armature.pose[s.lower], setup);
ok(!stored || stored.rot.every((v) => v === 0), 'the stored pose of the chain is untouched (IK is evaluated, not baked)');
// FABRIK
await S((st, s) => st.rigTools.updateBoneConstraint(s.arm, s.upper, s.con, { solver: 'fabrik' }), setup);
segs = await evalSegs();
ok(dist(segs[setup.upper].tail, goal1) < 0.05, `FABRIK IK reaches the target too (error ${dist(segs[setup.upper].tail, goal1).toFixed(4)})`);
// pole target decides which way the knee bends
await S((st, s) => {
  const arm = st.useStudio.getState().doc.objects.find((o) => o.id === s.arm);
  const pole = st.rig.newBone('Pole', [0, -30, 20], [0, -30, 25]);
  pole.deform = false;
  st.rigActions.updateArmature((a) => ({ ...a, bones: [...a.bones, pole] }), 'Add pole', s.arm);
  st.rigTools.updateBoneConstraint(s.arm, s.upper, s.con, { solver: 'ccd', pole: s.arm, poleSub: pole.id });
  st.rigActions.setPose(s.target, { loc: [0, -12, 0] }, 'Move', s.arm);
  void arm;
}, setup);
segs = await evalSegs();
const kneeA = segs[setup.upper].head;
await S((st, s) => { const a = st.useStudio.getState().doc.objects.find((o) => o.id === s.arm).armature; const pole = a.bones.find((b) => b.name === 'Pole'); st.rigActions.setPose(pole.id, { loc: [0, 0, -60] }, 'Move pole', s.arm); /* world +60 in Y */ }, setup);
segs = await evalSegs();
const kneeB = segs[setup.upper].head;
ok(kneeA[1] < -5 && kneeB[1] > 5 && dist(segs[setup.upper].tail, segs[setup.target].head) < 0.1, `pole target turns the knee toward it (y ${kneeA[1].toFixed(1)} → ${kneeB[1].toFixed(1)})`);
// chain length 1: only the upper bone rotates
await S((st, s) => st.rigTools.updateBoneConstraint(s.arm, s.upper, s.con, { chain: 1, pole: undefined, poleSub: undefined }), setup);
await S((st, s) => st.rigActions.setPose(s.target, { loc: [15, -10, 0] }, 'Move', s.arm), setup);
segs = await evalSegs();
ok(near(segs[setup.lower].tail, [0, 0, 20], 1e-4), 'chain length 1 moves only the tip bone');
// Limit Rotation on the lower bone limits what IK may do
await S((st, s) => {
  st.rigTools.updateBoneConstraint(s.arm, s.upper, s.con, { chain: 2 });
  const c = st.rigTools.addBoneConstraint('limitRotation', { armId: s.arm, boneId: s.lower });
  st.rigTools.updateBoneConstraint(s.arm, s.lower, c.id, { useMin: [true, true, true], useMax: [true, true, true], min: [-0.1, -0.1, -0.1], max: [0.1, 0.1, 0.1] });
  st.rigActions.setPose(s.target, { loc: [25, -25, 0] }, 'Move', s.arm);
}, setup);
const lowerRot = await S((st, s) => st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === s.arm).armature.pose[s.lower].rot, setup);
ok(lowerRot.every((v) => Math.abs(v) <= 0.1 + 1e-6), `Limit Rotation clamps the IK-solved bone (${lowerRot.map((v) => (v * 57.3).toFixed(1)).join(', ')}°)`);
await shot(page, 'p60-ik');

// IK target animation: keys at frames 1 and 11 → frame 6 tip is between
await S((st, s) => {
  const a = st.useStudio.getState().doc.objects.find((o) => o.id === s.arm).armature;
  const lim = a.bones.find((b) => b.id === s.lower).constraints[0];
  st.rigTools.removeBoneConstraint(s.arm, s.lower, lim.id);
  st.useStudio.setState({ selected: [s.arm], active: s.arm });
  st.setFrame(1);
  st.rigActions.setPose(s.target, { loc: [10, -10, 0] }, 'Move', s.arm);
  st.insertPoseKeyframes(s.arm, [s.target]);
  st.setFrame(11);
  st.rigActions.setPose(s.target, { loc: [-10, -10, 0] }, 'Move', s.arm);
  st.insertPoseKeyframes(s.arm, [s.target]);
  st.setFrame(6);
}, setup);
segs = await evalSegs();
ok(Math.abs(segs[setup.target].head[0]) < 1 && dist(segs[setup.upper].tail, segs[setup.target].head) < 0.05, `IK follows the animated target (frame 6: target x ${segs[setup.target].head[0].toFixed(2)})`);
await S((st) => st.setFrame(1));

// drag the IK target in Pose mode → it moves (not rotates) and the chain follows
await S((st, s) => { st.useStudio.setState({ selected: [s.arm], active: s.arm }); st.setMode('pose'); st.useStudio.setState({ activeBone: null }); }, setup);
await page.waitForTimeout(300);
const tgtScreen = await S((st, s) => { const sg = st.rig.posedSegments(st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === s.arm).armature).get(s.target); return st.toScreen([(sg.head[0] * 3 + sg.tail[0]) / 4, (sg.head[1] * 3 + sg.tail[1]) / 4, (sg.head[2] * 3 + sg.tail[2]) / 4]); }, setup);
const before = (await evalSegs())[setup.target].head;
await page.mouse.move(vb.x + tgtScreen.x, vb.y + tgtScreen.y);
await page.mouse.down();
await page.mouse.move(vb.x + tgtScreen.x - 60, vb.y + tgtScreen.y + 30, { steps: 8 });
await page.mouse.up();
segs = await evalSegs();
const dragged = await S((st) => ({ active: st.useStudio.getState().activeBone, label: st.useStudio.getState().past.at(-1).label }));
ok(dragged.active === setup.target && dist(segs[setup.target].head, before) > 2, `dragging the IK target moves it (${dist(segs[setup.target].head, before).toFixed(1)} mm)`);
ok(dist(segs[setup.upper].tail, segs[setup.target].head) < 0.1 && dragged.label === 'Move IK target', 'the chain follows the dragged target; one undo step');
// G moves the active bone with the mouse; click confirms
const g0 = segs[setup.target].head;
await page.mouse.move(vb.x + 500, vb.y + 300);
await page.keyboard.press('g');
await page.mouse.move(vb.x + 540, vb.y + 280, { steps: 5 });
await page.mouse.click(vb.x + 540, vb.y + 280);
segs = await evalSegs();
ok(dist(segs[setup.target].head, g0) > 1 && (await S((st) => st.useStudio.getState().past.at(-1).label)) === 'Move bone', 'G in Pose mode moves the bone, click confirms');
// UI: bone constraint panel
await page.click('[data-testid=ptab-rig]');
await S((st, s) => st.useStudio.setState({ activeBone: s.upper }), setup);
await page.waitForSelector('[data-testid=con-ik]');
ok(await page.isVisible('[data-testid=ik-chain]') && await page.isVisible('[data-testid=ik-solver]'), 'Bone constraints panel shows the IK settings');
await S((st) => st.setMode('object'));

// ================= other bone constraints
const bc = await S((st) => {
  st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null });
  const a = st.rigActions.addArmature();
  const A = st.useStudio.getState().doc.objects[0].armature.bones[0];
  st.rigActions.setBone(A.id, { head: [0, 0, 0], tail: [0, 0, 10], name: 'A' });
  const B = st.rigActions.addBone({ from: '__none__', head: [20, 0, 0], tail: [20, 0, 10], name: 'B' });
  const C = st.rigActions.addBone({ from: '__none__', head: [40, 0, 0], tail: [40, 0, 10], name: 'C' });
  const D = st.rigActions.addBone({ from: '__none__', head: [-20, 0, 0], tail: [-20, 0, 10], name: 'D' });
  st.addEmpty();
  const e = st.useStudio.getState().doc.objects.find((o) => o.kind === 'empty');
  st.useStudio.getState().commit('t', { doc: { ...st.useStudio.getState().doc, objects: st.useStudio.getState().doc.objects.map((o) => (o.id === e.id ? { ...o, position: [-20, 30, 0] } : o)) } });
  st.rigActions.setPose(A.id, { rot: [0.5, 0, 0] }, 'p', a.id);
  st.rigTools.addBoneConstraint('copyRotation', { armId: a.id, boneId: B.id, target: a.id, subtarget: A.id });
  st.rigTools.addBoneConstraint('copyLocation', { armId: a.id, boneId: C.id, target: a.id, subtarget: A.id });
  st.rigTools.addBoneConstraint('dampedTrack', { armId: a.id, boneId: D.id, target: e.id });
  const ev = st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === a.id);
  const sg = st.rig.posedSegments(ev.armature);
  const dir = (id) => { const s = sg.get(id); const d = [s.tail[0] - s.head[0], s.tail[1] - s.head[1], s.tail[2] - s.head[2]]; const l = Math.hypot(...d); return d.map((v) => v / l); };
  return { a: a.id, D: D.id, dirA: dir(A.id), dirB: dir(B.id), headC: sg.get(C.id).head, headA: sg.get(A.id).head, dirD: dir(D.id), e: e.id };
});
ok(near(bc.dirA, bc.dirB, 1e-4), 'Copy Rotation: B points the same way as the posed A');
ok(near(bc.headC, bc.headA, 1e-4), 'Copy Location: C moves onto A');
ok(near(bc.dirD, [0, 1, 0], 1e-4), `Damped Track: D's Y axis points at the empty (${bc.dirD.map((v) => v.toFixed(3))})`);
const tt = await S((st, b) => {
  const a = st.useStudio.getState().doc.objects.find((o) => o.id === b.a);
  const c0 = a.armature.bones.find((x) => x.id === b.D).constraints[0];
  st.rigTools.updateBoneConstraint(b.a, b.D, c0.id, { type: 'trackTo', trackAxis: '+Y', upAxis: '+Z' });
  const ev = st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === b.a);
  const m = st.rig.posedSegments(ev.armature).get(b.D).matrix.elements;
  return { y: [m[4], m[5], m[6]], z: [m[8], m[9], m[10]] };
}, bc);
ok(near(tt.y, [0, 1, 0], 1e-4) && tt.z[2] > 0.99, 'Track To: Y at the target with Z kept up');

// ================= object constraints
const oc = await S((st) => {
  st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null });
  st.addPrimitive('cube'); const P = st.useStudio.getState().active;
  st.addPrimitive('cube'); const C = st.useStudio.getState().active;
  const set = (id, patch) => st.useStudio.getState().commit('t', { doc: { ...st.useStudio.getState().doc, objects: st.useStudio.getState().doc.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) } });
  set(P, { position: [0, 0, 0] }); set(C, { position: [10, 0, 0] });
  st.useStudio.setState({ selected: [P, C], active: C });
  st.rigTools.addObjectConstraint('childOf');
  const W = () => { const o = st.evalDoc(st.useStudio.getState().doc).objects.find((x) => x.id === C); return o.position; };
  const p0 = W();
  set(P, { position: [0, 20, 0], rotation: [0, 0, Math.PI / 2] });
  const p1 = W();
  return { P, C, p0, p1 };
});
ok(near(oc.p0, [10, 0, 0], 1e-4), 'Child Of (with Set inverse) keeps the child in place');
ok(near(oc.p1, [0, 30, 0], 1e-3), `Child Of: moving / turning the parent carries the child (${oc.p1.map((v) => v.toFixed(2))})`);
const oc2 = await S((st, s) => {
  const set = (id, patch) => st.useStudio.getState().commit('t', { doc: { ...st.useStudio.getState().doc, objects: st.useStudio.getState().doc.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) } });
  st.rigTools.removeObjectConstraint(s.C, st.useStudio.getState().doc.objects.find((o) => o.id === s.C).constraints[0].id);
  set(s.P, { position: [0, 0, 0], rotation: [0, 0, 0] });
  set(s.C, { position: [50, 0, 0] });
  st.rigTools.addObjectConstraint('trackTo', { id: s.C, target: s.P });
  const ev = st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === s.C);
  const m = st.objectMatrix(ev).elements;
  return { negZ: [-m[8], -m[9], -m[10]], y: [m[4], m[5], m[6]] };
}, oc);
ok(near(oc2.negZ, [-1, 0, 0], 1e-4), 'Track To: the object’s −Z axis points at the target (camera style)');
// Follow Path along a straight curve
const fp = await S((st, s) => {
  st.rigTools.addCurve('path');
  const cv = st.useStudio.getState().active;
  const set = (id, patch) => st.useStudio.getState().commit('t', { doc: { ...st.useStudio.getState().doc, objects: st.useStudio.getState().doc.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) } });
  set(cv, { position: [0, 0, 5] });
  set(s.C, { position: [0, 0, 0], constraints: undefined });
  st.useStudio.setState({ selected: [cv, s.C], active: s.C });
  const c = st.rigTools.addObjectConstraint('followPath');
  st.setFrame(1);
  const at = () => { const o = st.evalDoc(st.useStudio.getState().doc).objects.find((x) => x.id === s.C); return { p: o.position, m: st.objectMatrix(o).elements }; };
  const f1 = at();
  st.setFrame(51);
  const f51 = at();
  st.rigTools.updateObjectConstraint(s.C, c.id, { animate: false, offsetFactor: 0.75 });
  const off = at();
  st.setFrame(1);
  return { cv, target: c.target, f1: f1.p, f51: f51.p, yAxis: [f51.m[4], f51.m[5], f51.m[6]], off: off.p };
}, oc);
ok(fp.target === fp.cv && near(fp.f1, [-20, 0, 5], 1e-3) && near(fp.f51, [0, 0, 5], 1e-3), `Follow Path animates along the curve (frame 1 ${fp.f1.map((v) => v.toFixed(1))}, frame 51 ${fp.f51.map((v) => v.toFixed(1))})`);
ok(near(fp.yAxis, [1, 0, 0], 1e-4) && near(fp.off, [10, 0, 5], 1e-3), 'Follow Curve turns the forward axis along the path; offset 0.75 places it 3/4 along');
const lim = await S((st, s) => {
  const set = (id, patch) => st.useStudio.getState().commit('t', { doc: { ...st.useStudio.getState().doc, objects: st.useStudio.getState().doc.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) } });
  set(s.C, { constraints: undefined, position: [3, 4, 10], rotation: [0.3, 0, 0] });
  const c = st.rigTools.addObjectConstraint('copyTransforms', { id: s.P, target: s.C });
  const a = st.objectMatrix(st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === s.P)).elements;
  const b = st.objectMatrix(st.useStudio.getState().doc.objects.find((o) => o.id === s.C)).elements;
  st.rigTools.removeObjectConstraint(s.P, c.id);
  const l = st.rigTools.addObjectConstraint('limitLocation', { id: s.C });
  st.rigTools.updateObjectConstraint(s.C, l.id, { useMax: [false, false, true], max: [0, 0, 5] });
  const z1 = st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === s.C).position[2];
  st.rigTools.updateObjectConstraint(s.C, l.id, { influence: 0.5 });
  const z2 = st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === s.C).position[2];
  return { same: a.every((v, i) => Math.abs(v - b[i]) < 1e-5), z1, z2 };
}, oc);
ok(lim.same, 'Copy Transforms copies the whole world matrix');
ok(Math.abs(lim.z1 - 5) < 1e-5 && Math.abs(lim.z2 - 7.5) < 1e-5, `Limit Location clamps Z to 5 (influence 0.5 → ${lim.z2})`);
// UI: Constraints tab
await S((st, s) => st.useStudio.setState({ selected: [s.C], active: s.C }), oc);
await page.click('[data-testid=ptab-constraints]');
ok(await page.isVisible('[data-testid=con-limitLocation]') && (await page.textContent('[data-testid=con-result]')).includes('7.50'), 'Constraints tab lists the constraint and the evaluated result');
await page.selectOption('[data-testid=constraint-add]', 'trackTo');
ok(await page.isVisible('[data-testid=con-trackTo]'), 'adding a constraint from the Constraints tab');
await shot(page, 'p60-constraints');

// ================= shape keys
const sk = await S((st) => {
  st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] }, selected: [], active: null });
  st.addPrimitive('cube', { size: 20 });
  const id = st.useStudio.getState().active;
  st.shapekeys.addShapeKey();
  const k = st.shapekeys.addShapeKey({ name: 'Up' });
  const o = st.useStudio.getState().doc.objects[0];
  return { id, key: k.id, active: o.shapeKeys.active, keys: o.shapeKeys.keys.length, zmax: Math.max(...Array.from(o.mesh.v).filter((_, i) => i % 3 === 2)) };
});
ok(sk.keys === 1 && sk.active === 1, 'Basis + a named key; the new key is active');
// edit the key in Edit mode: raise the top vertices by 10
await S((st, s) => {
  st.setMode('edit');
  st.editOp('Raise top', (m) => { const v = m.v.slice(); for (let i = 2; i < v.length; i += 3) if (v[i] > s.zmax - 1e-3) v[i] += 10; return { mesh: { ...m, v }, sel: st.useStudio.getState().sel }; });
  st.setMode('object');
}, sk);
const zTop = (mesh) => Math.max(...Array.from(mesh.v).filter((_, i) => i % 3 === 2));
const k1 = await S((st, s) => {
  const o = st.useStudio.getState().doc.objects[0];
  const keyZ = Math.max(...Array.from(o.shapeKeys.keys[0].data).filter((_, i) => i % 3 === 2));
  return { baseZ: Math.max(...Array.from(o.mesh.v).filter((_, i) => i % 3 === 2)), keyZ, editing: !!o.shapeKeys.editing };
}, sk);
ok(Math.abs(k1.baseZ - sk.zmax) < 1e-4 && Math.abs(k1.keyZ - sk.zmax - 10) < 1e-4 && !k1.editing, 'editing the key in Edit mode stores the key; the basis is unchanged');
const evalTop = () => S(async (st) => { const o = st.useStudio.getState().doc.objects[0]; const m = await st.evaluatedMesh(o); return Math.max(...Array.from(m.v).filter((_, i) => i % 3 === 2)); });
ok(Math.abs((await evalTop()) - sk.zmax) < 1e-4, 'value 0 → basis shape');
await S((st, s) => st.shapekeys.setShapeKey(s.key, { value: 0.5 }), sk);
ok(Math.abs((await evalTop()) - sk.zmax - 5) < 1e-4, 'value 0.5 mixes half of the key');
await S((st, s) => st.shapekeys.setShapeKey(s.key, { min: -1, max: 2, value: 2 }), sk);
ok(Math.abs((await evalTop()) - sk.zmax - 20) < 1e-4, 'range up to 2 extrapolates the key');
await S((st, s) => st.shapekeys.setShapeKey(s.key, { mute: true }), sk);
ok(Math.abs((await evalTop()) - sk.zmax) < 1e-4, 'muted key has no effect');
await S((st, s) => st.shapekeys.setShapeKey(s.key, { mute: false, value: 1 }), sk);
// viewport mesh shows the mix
await page.waitForTimeout(300);
const viewTop = await S((st, s) => { const m = st.view.meshes.get(s.id); m.geometry.computeBoundingBox(); return m.geometry.boundingBox.max.z; }, sk);
ok(Math.abs(viewTop - sk.zmax - 10) < 1e-3, 'the viewport shows the mixed shape');
// relative key: Wide relative to Up adds only its own difference
const rel = await S((st, s) => {
  const w = st.shapekeys.addShapeKey({ name: 'Wide' });
  const o = st.useStudio.getState().doc.objects[0];
  const up = o.shapeKeys.keys.find((k) => k.id === s.key).data;
  const d = up.slice(); for (let i = 0; i < d.length; i += 3) d[i] *= 2;
  st.shapekeys.setShapeKey(w.id, { data: d, relativeTo: s.key, value: 1 });
  st.shapekeys.setShapeKey(s.key, { value: 0 });
  return w.id;
}, sk);
const xz = await S(async (st) => { const m = await st.evaluatedMesh(st.useStudio.getState().doc.objects[0]); let x = 0, z = -1e9; for (let i = 0; i < m.v.length; i += 3) { x = Math.max(x, m.v[i]); z = Math.max(z, m.v[i + 2]); } return { x, z }; });
ok(Math.abs(xz.x - 20) < 1e-3 && Math.abs(xz.z - sk.zmax) < 1e-3, `relative-to key adds only its difference from Up (x ${xz.x.toFixed(2)}, top ${xz.z.toFixed(2)})`);
// keyframe values: Up 0 at frame 1, 1 at frame 11 → frame 6 ≈ 0.5
await S((st, s) => {
  st.shapekeys.setShapeKey(s.wide, { value: 0 });
  st.setFrame(1); st.shapekeys.setShapeKey(s.key, { value: 0 }); st.shapekeys.keyShapeValue(s.key);
  st.setFrame(11); st.shapekeys.setShapeKey(s.key, { value: 1 }); st.shapekeys.keyShapeValue(s.key);
  st.setFrame(6);
}, { ...sk, wide: rel });
const mid = await S((st, s) => st.useStudio.getState().doc.objects[0].shapeKeys.keys.find((k) => k.id === s.key).value, sk);
ok(Math.abs(mid - 0.5) < 0.01 && Math.abs((await evalTop()) - sk.zmax - 10 * mid) < 1e-3, `shape key value animates (frame 6: ${mid.toFixed(3)})`);
// new shape from mix
const fromMix = await S((st) => { const k = st.shapekeys.addShapeKey({ fromMix: true }); const o = st.useStudio.getState().doc.objects[0]; return { n: o.shapeKeys.keys.length, z: Math.max(...Array.from(k.data).filter((_, i) => i % 3 === 2)), name: k.name }; });
ok(fromMix.n === 3 && Math.abs(fromMix.z - sk.zmax - 10 * mid) < 1e-3, `New shape from mix captures the current mix ("${fromMix.name}")`);
// editing the basis carries over to the keys
await S((st) => {
  st.setFrame(1);
  st.shapekeys.setActiveShapeKey(0);
  st.setMode('edit');
  st.editOp('Move all', (m) => { const v = m.v.slice(); for (let i = 0; i < v.length; i += 3) v[i] += 5; return { mesh: { ...m, v }, sel: st.useStudio.getState().sel }; });
  st.setMode('object');
});
const basisEd = await S((st, s) => { const o = st.useStudio.getState().doc.objects[0]; const up = o.shapeKeys.keys.find((k) => k.id === s.key).data; return { bx: Math.min(...Array.from(o.mesh.v).filter((_, i) => i % 3 === 0)), ux: Math.min(...Array.from(up).filter((_, i) => i % 3 === 0)), uz: Math.max(...Array.from(up).filter((_, i) => i % 3 === 2)) }; }, sk);
ok(Math.abs(basisEd.bx + 5) < 1e-4 && Math.abs(basisEd.ux + 5) < 1e-4 && Math.abs(basisEd.uz - sk.zmax - 10) < 1e-4, 'editing the Basis moves the keys along (they keep their offsets)');
// topology change while editing a key keeps the other keys
await S((st, s) => {
  const o = st.useStudio.getState().doc.objects[0];
  st.shapekeys.setActiveShapeKey(o.shapeKeys.keys.findIndex((k) => k.id === s.key) + 1);
  st.setMode('edit');
  st.editOp('Subdivide', (m) => st.ops.subdivide(m, new Set(Array.from({ length: st.poly.nFaces(m) }, (_, i) => i))));
  st.setMode('object');
}, sk);
const topoK = await S((st, s) => { const o = st.useStudio.getState().doc.objects[0]; const up = o.shapeKeys.keys.find((k) => k.id === s.key).data; return { nv: o.mesh.v.length, nk: up.length, all: o.shapeKeys.keys.every((k) => k.data.length === o.mesh.v.length), bz: Math.max(...Array.from(o.mesh.v).filter((_, i) => i % 3 === 2)), uz: Math.max(...Array.from(up).filter((_, i) => i % 3 === 2)) }; }, sk);
ok(topoK.nv > 24 && topoK.all && Math.abs(topoK.bz - sk.zmax) < 1e-3 && Math.abs(topoK.uz - sk.zmax - 10) < 1e-3, `subdividing while editing a key resizes every key (${topoK.nv / 3} verts) and keeps the basis`);
// UI: Data tab lists the keys; keyframe button
await page.click('[data-testid=ptab-data]');
ok((await page.$$('[data-testid=sk-list] li')).length === 4, 'Data tab lists Basis + 3 keys');
await S((st) => st.setFrame(30));
await page.click('[data-testid=sk-key-1]');
ok(await S((st, s) => st.useStudio.getState().doc.objects[0].anim[`key.${s.key}`].some((k) => k.frame === 30), sk), 'the key button keyframes the value at the current frame');
await S((st) => st.setFrame(1));
await shot(page, 'p60-shapekeys');
// GLB morph targets
const glb = await S(async (st, s) => {
  st.shapekeys.setShapeKey(s.key, { value: 0.25 });
  st.useStudio.setState({ selected: [] });
  const buf = await st.buildGlb();
  const dv = new DataView(buf);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
  const m = json.meshes[0];
  const prim = m.primitives[0];
  const acc = json.accessors[prim.targets[0].POSITION];
  return { targets: prim.targets.length, names: m.extras?.targetNames, weights: m.weights, max: acc.max, min: acc.min };
}, sk);
ok(glb.targets === 3 && glb.names?.includes('Up') && glb.names.includes('Wide'), `GLB export has one morph target per key (${glb.names})`);
ok(Math.abs(glb.weights[glb.names.indexOf('Up')] - 0.25) < 1e-6 && Math.abs(glb.max[2] - 10) < 1e-3 && Math.abs(glb.min[2]) < 1e-3, 'morph target deltas and default weights match the keys');

// ================= drivers
const drv = await S((st) => {
  const s0 = st.useStudio.getState();
  const mesh = s0.doc.objects[0];
  const a = st.rigActions.addArmature();
  const bone = st.useStudio.getState().doc.objects.find((o) => o.id === a.id).armature.bones[0];
  const key = mesh.shapeKeys.keys.find((k) => k.name === 'Up');
  st.useStudio.setState({ selected: [mesh.id], active: mesh.id });
  const d = st.drivers.addDriver(`key.${key.id}`, { expression: 'clamp(var * 2, 0, 1)', vars: [{ name: 'var', object: a.id, bone: bone.id, prop: 'rot', axis: 0 }] });
  st.rigActions.setPose(bone.id, { rot: [0.2, 0, 0] }, 'p', a.id);
  const ev = st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === mesh.id);
  return { mesh: mesh.id, arm: a.id, bone: bone.id, key: key.id, d: d.id, top: Math.max(...Array.from(ev.mesh.v).filter((_, i) => i % 3 === 2)) };
});
ok(Math.abs(drv.top - sk.zmax - 4) < 1e-3, `driver: bone rotation 0.2 rad × 2 drives the Up key to 0.4 (top +${(drv.top - sk.zmax).toFixed(2)})`);
const drv2 = await S((st, d) => {
  st.drivers.addDriver('position.2', { id: d.mesh, expression: 'var + 1', vars: [{ name: 'var', object: d.arm, prop: 'loc', axis: 0 }] });
  st.useStudio.getState().commit('t', { doc: { ...st.useStudio.getState().doc, objects: st.useStudio.getState().doc.objects.map((o) => (o.id === d.arm ? { ...o, position: [7, 0, 0] } : o)) } });
  const z = st.evalDoc(st.useStudio.getState().doc).objects.find((o) => o.id === d.mesh).position[2];
  const bad = st.drivers.addDriver('position.0', { id: d.mesh, expression: 'nope * 2', vars: [] });
  const r = st.drivers.driverValues(st.useStudio.getState().doc, st.useStudio.getState().doc.objects.find((o) => o.id === d.mesh)).find((x) => x.d.id === bad.id);
  return { z, err: r.error };
}, drv);
ok(Math.abs(drv2.z - 8) < 1e-6 && /Unknown name/.test(drv2.err ?? ''), 'driver on Z location from another object\'s X; bad expressions report an error');
await page.click('[data-testid=ptab-data]');
ok((await page.$$('[data-testid=driver]')).length === 3 && (await page.$$eval('[data-testid=driver-value]', (e) => e.map((x) => x.textContent))).includes('0.400'), 'Drivers panel lists the drivers with their values');
// round trip
const rt = await S((st) => {
  const back = st.parseDoc(st.serializeDoc(st.useStudio.getState().doc));
  const o = back.objects.find((x) => x.shapeKeys);
  return { keys: o.shapeKeys.keys.length, f32: o.shapeKeys.keys[0].data instanceof Float32Array && o.shapeKeys.keys[0].data.length === o.mesh.v.length, drivers: o.drivers.length };
});
ok(rt.keys === 3 && rt.f32 && rt.drivers === 3, 'scene file keeps shape keys (as Float32Array) and drivers');
await finish(browser, problems);
