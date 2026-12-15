// Phase 70: serverless cloud features — two browsers connected peer-to-peer through copy/paste codes
// (live sync of Model / CAD / Studio, presence, cursors, follow, chat, permissions, comments),
// Onshape-style branches + three-way merge + compare, release management, workspace backup/restore.
import { launch, ok, finish, settle } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4191/';
const { browser, page: A, problems } = await launch(BASE_URL + '?stun=0');

// second user: another browser context (own storage) in the same browser
const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const B = await ctxB.newPage();
const origin = new URL(BASE_URL).origin;
B.on('console', (m) => {
  const t = m.text();
  if ((m.type() === 'error' || m.type() === 'warning') && !/THREE\.Clock|load failed:|failed: |has been deprecated|has been renamed|KHR_parallel_shader_compile/.test(t)) problems.push(`[B] ${m.type()}: ${t}`);
});
B.on('pageerror', (e) => problems.push(`[B] pageerror: ${e.message}`));
B.on('request', (r) => {
  const u = r.url();
  if (!u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:')) problems.push(`[B] external request: ${u}`);
});
await B.goto(BASE_URL + '?stun=0');
await B.waitForSelector('canvas');
await B.waitForFunction(() => window.__meshStudio);

const C = (p, fn, arg) => p.evaluate(async ({ src, arg }) => {
  const ms = window.__meshStudio;
  const c = await ms.collab();
  const cad = await ms.cad();
  const st = await ms.studio();
  // eslint-disable-next-line no-new-func
  return new Function('ms', 'c', 'cad', 'st', 'arg', `return (async () => { ${src} })()`)(ms, c, cad, st, arg);
}, { src: fn, arg });
/** Polls `src` (async, run in the page like C) until it returns something truthy. */
async function waitFor(p, src, arg, timeout = 20000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await C(p, src, arg).catch((e) => { throw new Error(`waitFor(${src}): ${e.message}`); });
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${src}`);
    await p.waitForTimeout(150);
  }
}

ok((await A.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length))) === 0, 'no service worker under automation (tests never see a cached build)');

ok((await C(A, `return c.useCollab.getState().ice.length`)) === 0, '?stun=0 keeps ICE to host candidates (no external STUN request)');
// local connections only: host candidates, no STUN (the "test flag")
for (const p of [A, B]) await C(p, `c.useIdentity.getState().set({ name: arg }); cad.useCadStore.getState().setDoc('t', { ...cad.useCadStore.getState().doc, features: [] });`, p === A ? 'Alice' : 'Bob');

// ---------------------------------------------------------------- connect through the UI (codes copied by hand)
await A.click('[data-testid=cloud-button]');
await A.click('[data-testid=cloud-tab-live]');
await A.click('[data-testid=collab-host]');
await A.waitForSelector('[data-testid=collab-invite-code]', { timeout: 30000 });
const invite = await A.inputValue('[data-testid=collab-invite-code]');
ok(invite.startsWith('MSI1') && invite.length < 2500, `host shows an invite code (${invite.length} chars)`);
await A.click('[data-testid=collab-invite] >> text=QR code');
await A.waitForSelector('[data-testid=collab-invite-code-qr]');
ok(await A.$eval('[data-testid=collab-invite-code-qr]', (img) => img.src.startsWith('data:image/') && img.naturalWidth > 50), 'invite link is also shown as a QR code');

await B.click('[data-testid=cloud-button]');
await B.click('[data-testid=cloud-tab-live]');
await B.fill('[data-testid=collab-invite-input]', `${BASE_URL}#collab=${invite}`);
await B.click('[data-testid=collab-join]');
await B.waitForSelector('[data-testid=collab-answer]', { timeout: 30000 });
const answer = await B.inputValue('[data-testid=collab-answer]');
ok(answer.startsWith('MSA1'), `guest gets an answer code to send back (${answer.length} chars)`);
await A.fill('[data-testid=collab-answer-input]', answer);
await A.click('[data-testid=collab-connect]');
await waitFor(B, `return c.useCollab.getState().status === 'connected'`);
ok(true, 'the two browsers are connected peer-to-peer');
await A.waitForFunction(() => document.querySelectorAll('[data-testid=collab-person]').length === 2, null, { timeout: 15000 });
await B.waitForFunction(() => document.querySelectorAll('[data-testid=collab-person]').length === 2, null, { timeout: 15000 });
ok(true, 'presence list shows 2 users on both sides');
ok((await A.textContent('[data-testid=cloud-count]')) === '2' && (await B.textContent('[data-testid=cloud-count]')) === '2', 'toolbar shows 2 people in the session');
ok((await B.textContent('[data-testid=collab-people]')).includes('Alice') && (await A.textContent('[data-testid=collab-people]')).includes('Bob'), 'names are shown');

// ---------------------------------------------------------------- Model sync
await A.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [20, 10, 6], 1, 0));
await settle(A);
const aObj = await A.evaluate(() => { const o = window.__meshStudio.scene.getState().objects[0]; return { id: o.id, tris: o.faceColors.length }; });
await B.waitForFunction((id) => window.__meshStudio.scene.getState().objects.some((o) => o.id === id), aObj.id, { timeout: 15000 });
const bObj = await B.evaluate((id) => { const o = window.__meshStudio.scene.getState().objects.find((x) => x.id === id); const b = window.__meshStudio.geo.worldBox(o); return { tris: o.faceColors.length, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z].map((v) => Math.round(v * 100) / 100) }; }, aObj.id);
ok(bObj.tris === aObj.tris && bObj.size.join() === '20,10,6', `object added in A appears in B with the same mesh (${bObj.tris} tris, ${bObj.size.join(' × ')})`);
await B.evaluate((id) => { const s = window.__meshStudio.scene.getState(); s.apply('move', { objects: s.objects.map((o) => (o.id === id ? { ...o, position: [30, 5, 0] } : o)) }); }, aObj.id);
await A.waitForFunction((id) => window.__meshStudio.scene.getState().objects.find((o) => o.id === id)?.position[0] === 30, aObj.id, { timeout: 15000 });
ok(true, 'moving it in B moves it in A');

// ---------------------------------------------------------------- CAD sync: B edits a feature, A rebuilds
await C(A, `const s = cad.useCadStore.getState(); s.setDoc('box', { ...s.doc, features: [{ id: 'b1', type: 'primitive', name: 'Box 1', shape: 'box', a: '20', b: '20', c: '10', position: ['0', '0', '0'], mode: 'new' }] });`);
await waitFor(B, `return cad.useCadStore.getState().doc.features.some((f) => f.id === 'b1')`);
ok(true, 'CAD feature made in A arrives in B');
await waitFor(A, `const b = cad.useCadStore.getState().build; return b && b.bodies.length === 1 && !cad.useCadStore.getState().dirty`, null, 60000);
await C(B, `cad.useCadStore.getState().updateFeature('b1', { a: '50' })`);
await waitFor(A, `const s = cad.useCadStore.getState(); const b = s.build?.bodies[0]; return s.doc.features[0].a === '50' && !s.dirty && b && Math.abs(b.bbox[1][0] - b.bbox[0][0] - 50) < 0.01`, null, 60000);
ok(true, 'feature edited in B → A rebuilds the part (box now 50 mm long)');

// ---------------------------------------------------------------- Studio sync
const stA0 = await C(A, `return st.useStudio.getState().doc.objects.length`);
await C(B, `st.addPrimitive('uvsphere')`);
await waitFor(A, `return st.useStudio.getState().doc.objects.length === arg + 1`, stA0);
ok(true, `Studio object added in B appears in A (${stA0} → ${stA0 + 1})`);

// ---------------------------------------------------------------- chat
await A.fill('[data-testid=chat-input]', 'Hello Bob');
await A.press('[data-testid=chat-input]', 'Enter');
await B.waitForFunction(() => [...document.querySelectorAll('[data-testid=chat-msg]')].some((m) => m.textContent.includes('Hello Bob')), null, { timeout: 15000 });
ok(true, 'chat message reaches the other user');

// ---------------------------------------------------------------- cursors, selection, follow
const box = await B.$eval('[data-testid=viewport] canvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
for (let i = 0; i < 6; i++) {
  await B.mouse.move(box.x + box.w * (0.4 + i * 0.02), box.y + box.h * 0.5);
  await B.waitForTimeout(130);
}
await waitFor(A, `const b = Object.values(c.useCollab.getState().presence)[0]; return b && b.cursor && b.ws === 'model'`);
await A.waitForSelector('[data-testid=remote-cursor][data-peer=Bob]', { timeout: 10000 });
ok(true, "B's 3D cursor is drawn in A's Model view with B's name");
await B.evaluate((id) => window.__meshStudio.scene.getState().select([id], 'replace'), aObj.id);
await A.waitForSelector('[data-testid=remote-selection]', { timeout: 10000 });
ok((await A.textContent('[data-testid=remote-selection]')).includes('Bob'), "B's selection is outlined in A");

const bobId = await C(B, `return c.useIdentity.getState().id`);
const aliceId = await C(A, `return c.useIdentity.getState().id`);
await B.click('[data-testid=collab-follow]');
await C(A, `c.setView({ ws: 'model', pos: [123, -45, 67], target: [5, 6, 7] })`);
await waitFor(B, `const v = c.viewOf('model'); return v && Math.abs(v.pos[0] - 123) < 0.01 && Math.abs(v.pos[2] - 67) < 0.01 && Math.abs(v.target[1] - 6) < 0.01`);
ok(true, 'follow mode: B sees exactly what A sees (camera follows)');
await C(B, `c.follow(null)`);

// ---------------------------------------------------------------- comments sync (pinned in 3D, threaded, resolved)
await A.click('[data-testid=cloud-tab-comments]');
await A.click('[data-testid=comment-place]');
const abox = await A.$eval('[data-testid=viewport] canvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
// aim the camera at the box so the click hits it
await C(A, `c.setView({ ws: 'model', pos: [30 + 60, 5 - 90, 70], target: [30, 5, 3] })`);
await A.waitForTimeout(300);
await A.mouse.click(abox.x + abox.w / 2, abox.y + abox.h / 2);
await A.waitForSelector('[data-testid=comment-draft]');
const draftLabel = await A.textContent('[data-testid=comment-draft]');
ok(/Box/.test(draftLabel), `clicking the model pins the comment on it (“${draftLabel.trim().slice(0, 60)}”)`);
await A.fill('[data-testid=comment-text]', 'Make this wall thicker');
await A.click('[data-testid=comment-post]');
await waitFor(B, `return c.useComments.getState().comments.some((x) => x.text === 'Make this wall thicker' && x.anchor && x.anchor.objectId)`);
ok(true, 'pinned comment syncs to B with its 3D anchor');
await B.waitForSelector('[data-testid=comment-pin]', { timeout: 10000 });
ok(true, 'B sees the comment pin in its 3D view');
await B.click('[data-testid=cloud-tab-comments]');
await B.fill('[data-testid=comment-reply-input]', 'Done in rev B');
await B.press('[data-testid=comment-reply-input]', 'Enter');
await A.waitForFunction(() => [...document.querySelectorAll('[data-testid=comment-reply]')].some((r) => r.textContent.includes('Done in rev B')), null, { timeout: 15000 });
ok(true, 'threaded reply from B shows under the thread in A');
await A.click('[data-testid=comment-resolve]');
await waitFor(B, `const t = c.useComments.getState().comments.find((x) => x.text === 'Make this wall thicker'); return t && t.resolved`);
ok(true, 'resolving in A resolves it for B');
// review mode keeps the viewpoint
await C(A, `c.useComments.setState({ review: true }); c.setView({ ws: 'model', pos: [200, 10, 40], target: [0, 0, 0] }); c.addComment('Review: check the fillet', 'model', { point: [0, 0, 6], label: 'Top' });`);
await C(A, `c.setView({ ws: 'model', pos: [-50, -50, 300], target: [0, 0, 0] })`);
const rv = await C(A, `const x = c.useComments.getState().comments.find((y) => y.text.startsWith('Review:')); c.goToComment(x.id); await new Promise((r) => setTimeout(r, 300)); return { saved: x.view, now: c.viewOf('model') };`);
ok(rv.saved && rv.saved.pos[0] === 200 && Math.abs(rv.now.pos[0] - 200) < 0.01, 'review mode: a comment captures the viewpoint and going to it restores the camera');
await waitFor(B, `return c.useComments.getState().comments.some((x) => x.text.startsWith('Review:') && x.view && x.view.pos[0] === 200)`);
ok(true, 'the review viewpoint travels with the comment');

// ---------------------------------------------------------------- permissions: view only
await A.click('[data-testid=cloud-tab-live]');
await A.selectOption('[data-testid=collab-perm]', 'view');
await waitFor(B, `return c.useCollab.getState().myPerm === 'view'`);
ok(true, 'host switches B to view only');
const nA = await A.evaluate(() => window.__meshStudio.scene.getState().objects.length);
await B.evaluate(() => window.__meshStudio.tools.addPrimitive('sphere', [10, 10, 10], 16, 0));
await settle(B);
await B.waitForTimeout(800);
ok((await B.evaluate(() => window.__meshStudio.scene.getState().objects.length)) === nA, 'view-only B: its local edit is undone');
ok((await A.evaluate(() => window.__meshStudio.scene.getState().objects.length)) === nA, 'view-only B: the edit never reaches A');
await C(B, `cad.useCadStore.getState().updateFeature('b1', { a: '99' })`);
await B.waitForTimeout(600);
const voA = await C(A, `return cad.useCadStore.getState().doc.features[0].a`), voB = await C(B, `return cad.useCadStore.getState().doc.features[0].a`);
ok(voA === '50' && voB === '50', `view-only B cannot change CAD features either (A ${voA}, B ${voB})`);
await A.selectOption('[data-testid=collab-perm]', 'edit');
await waitFor(B, `return c.useCollab.getState().myPerm === 'edit'`);
await C(B, `cad.useCadStore.getState().updateFeature('b1', { b: '30' })`);
await waitFor(A, `return cad.useCadStore.getState().doc.features[0].b === '30'`);
ok(true, 'edit access back: B edits reach A again');

// concurrent edit of the same feature: last writer wins, both converge
await Promise.all([C(A, `cad.useCadStore.getState().updateFeature('b1', { c: '11' })`), C(B, `cad.useCadStore.getState().updateFeature('b1', { c: '22' })`)]);
await A.waitForTimeout(1200);
const ca = await C(A, `return cad.useCadStore.getState().doc.features[0].c`), cb = await C(B, `return cad.useCadStore.getState().doc.features[0].c`);
ok(ca === cb && (ca === '11' || ca === '22'), `simultaneous edits of one feature converge (A ${ca}, B ${cb})`);

await C(B, `c.leave()`);
await waitFor(A, `return c.everyone().length === 1`);
ok(true, 'B leaves: presence drops to 1');
await C(A, `c.leave()`);
await ctxB.close();

// ---------------------------------------------------------------- version control: branches, merge, conflicts, compare
const box1 = (id, name, a) => ({ id, type: 'primitive', name, shape: 'box', a: String(a), b: '10', c: '10', position: ['0', '0', '0'], mode: 'new' });
await A.evaluate(() => { const s = window.__meshStudio.scene; s.setState({ objects: [], selectedIds: [], past: [], future: [] }); });
await C(A, `const s = cad.useCadStore.getState(); s.setDoc('base', { ...s.doc, features: arg }); st.useStudio.setState({ doc: { ...st.useStudio.getState().doc, objects: [] } });`, [box1('f1', 'Base', 10), box1('f2', 'Boss', 20)]);
await A.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [5, 5, 5], 1, 0));
await settle(A);
const v1 = await C(A, `const v = await (await ms.versions()).saveVersion('v1'); return v.id`);
ok(!!v1, 'saved version v1 on main (scene + CAD + Studio)');
ok(await C(A, `return (await c.createBranch(arg, 'feature'))`, v1), 'created branch “feature” from v1');
ok((await C(A, `return (await ms.versions()).useVersionStore.getState().branch`)) === 'feature', 'workspace is on the new branch');
await C(A, `cad.useCadStore.getState().updateFeature('f2', { a: '25' }); const s = cad.useCadStore.getState(); s.setDoc('add', { ...s.doc, features: [...s.doc.features, arg] });`, box1('f3', 'Rib', 3));
await A.evaluate(() => window.__meshStudio.tools.addPrimitive('sphere', [8, 8, 8], 16, 0));
await settle(A);
const v2 = await C(A, `return (await (await ms.versions()).saveVersion('v2 feature')).id`);
await C(A, `await c.switchBranch('main')`);
const backOnMain = await C(A, `return { f: cad.useCadStore.getState().doc.features.map((f) => f.id + ':' + f.a).join(','), n: ms.scene.getState().objects.length }`);
ok(backOnMain.f === 'f1:10,f2:20' && backOnMain.n === 1, `switching back to main brings main's state (${backOnMain.f}, ${backOnMain.n} object)`);
await C(A, `cad.useCadStore.getState().updateFeature('f1', { a: '12' }); const s = cad.useCadStore.getState(); s.setDoc('add', { ...s.doc, features: [...s.doc.features, arg] });`, box1('f4', 'Hole pad', 4));
await A.evaluate(() => window.__meshStudio.tools.addPrimitive('cylinder', [6, 6, 6], 24, 0));
await settle(A);
const v3 = await C(A, `return (await (await ms.versions()).saveVersion('v3 main')).id`);
const plan = await C(A, `const p = await c.planMerge('feature'); window.__plan = p; return { base: p.baseId, conflicts: p.summary.conflicts.length, taken: p.summary.fromTheirs }`);
ok(plan.base === v1 && plan.conflicts === 0, `merge base is v1, no conflicts (${plan.taken.length} changes from “feature”)`);
await C(A, `await c.commitMerge(window.__plan)`);
const merged = await C(A, `return { f: cad.useCadStore.getState().doc.features.map((f) => f.id + ':' + f.a).join(','), objs: ms.scene.getState().objects.map((o) => o.name).sort().join(',') }`);
ok(merged.f === 'f1:12,f2:25,f3:3,f4:4', `CAD three-way merge combines both feature lists (${merged.f})`);
ok(merged.objs === 'Box,Cylinder,Sphere', `Model objects merged object by object (${merged.objs})`);
const g = await C(A, `const g = c.versionGraph(); return { nodes: g.nodes.length, merges: g.edges.filter((e) => e.merge).length, lanes: g.lanes }`);
ok(g.nodes === 4 && g.merges === 1 && g.lanes.includes('feature'), `version graph: 4 versions, 1 merge edge, lanes ${g.lanes.join('/')}`);

// conflicting change of the same feature on two branches
const vm = await C(A, `return (await ms.versions()).useVersionStore.getState().base`);
await C(A, `await c.createBranch(arg, 'tweak'); cad.useCadStore.getState().updateFeature('f1', { a: '30' }); await (await ms.versions()).saveVersion('tweak f1');`, vm);
await C(A, `await c.switchBranch('main'); cad.useCadStore.getState().updateFeature('f1', { a: '40' }); await (await ms.versions()).saveVersion('main f1');`);
const cp = await C(A, `const p = await c.planMerge('tweak'); window.__plan = p; return p.summary.conflicts.map((x) => x.domain + ':' + x.id + ':' + x.kind)`);
ok(cp.length === 1 && cp[0] === 'cad:f1:both changed', `merge reports the conflict when both branches changed one feature (${cp.join(', ')})`);
await C(A, `await c.commitMerge(window.__plan, { 'cad:f1': 'theirs' })`);
ok((await C(A, `return cad.useCadStore.getState().doc.features.find((f) => f.id === 'f1').a`)) === '30', 'resolving the conflict with “theirs” takes the branch value');

const cmp = await C(A, `const d = await c.compareDocs(arg[0], arg[1]); return d.cad.map((r) => r.name + ':' + r.status).join(',')`, [v1, v2]);
ok(cmp.includes('Boss:changed') && cmp.includes('Rib:added') && cmp.includes('Base:same'), `compare v1 → v2: feature list diff (${cmp})`);
// UI: graph + compare with now
await A.click('[data-testid=cloud-tab-versions]');
await A.waitForSelector('[data-testid=vcs-graph]');
const nv = await C(A, `return (await ms.versions()).useVersionStore.getState().versions.length`);
ok((await A.$$('[data-testid=vcs-node]')).length === nv && nv === 7, `version graph lists every version (${nv})`);
await A.click('[data-testid=vcs-node][data-branch=feature] button');
await A.click('[data-testid=vcs-compare-now]');
await A.waitForSelector('[data-testid=vcs-diff-cad]');
ok((await A.textContent('[data-testid=vcs-diff-cad]')).includes('Hole pad'), 'compare panel shows CAD feature differences');
ok(await C(A, `return c.renameBranch('tweak', 'tweak-2')`), 'rename branch');
ok((await C(A, `return c.branches().map((b) => b.name).join(',')`)).includes('tweak-2'), 'renamed branch is listed');
const del = await C(A, `return c.deleteBranch('tweak-2')`);
ok(del && !(await C(A, `return c.branches().map((b) => b.name).join(',')`)).includes('tweak-2'), `delete branch (${del?.deleted} removed, ${del?.kept} kept because merged into main)`);
ok(await C(A, `return (await ms.versions()).useVersionStore.getState().versions.some((v) => v.id === arg)`, v2), 'versions used by a merge survive branch deletion');

// ---------------------------------------------------------------- release management
await A.click('[data-testid=cloud-tab-release]');
await A.click('[data-testid=pdm-add-cad]');
await A.waitForSelector('[data-testid=pdm-card]');
const pn = await A.inputValue('[data-testid=pdm-partno]');
ok(/^PRT-\d{5}$/.test(pn), `CAD part gets a part number (${pn})`);
await A.fill('[data-testid=pdm-description]', 'Mounting bracket');
await A.fill('[data-testid=pdm-material]', 'PETG');
await A.fill('[data-testid=pdm-vendor]', 'Acme Parts');
await A.click('[data-testid=pdm-submit]');
await A.fill('[data-testid=pdm-approver]', 'Dana');
await A.fill('[data-testid=pdm-notes]', 'First release');
await A.click('[data-testid=pdm-submit-go]');
await A.waitForSelector('[data-testid=pdm-item][data-state=pending]');
ok(true, 'release candidate: In work → Pending with approver and notes');
const docKey = await C(A, `return 'cad:' + cad.useCadStore.getState().doc.id`);
await C(A, `cad.useCadStore.getState().updateFeature('f1', { a: '77' })`);
ok((await C(A, `return cad.useCadStore.getState().doc.features.find((f) => f.id === 'f1').a`)) === '30', 'pending item is locked: CAD edit rejected');
await A.click('[data-testid=pdm-approve]');
await A.waitForSelector('[data-testid=pdm-item][data-state=released]');
ok((await A.textContent('[data-testid=pdm-rev]')) === 'A', 'approved → Released, revision A');
await C(A, `cad.useCadStore.getState().updateFeature('f1', { a: '88' })`);
ok((await C(A, `return cad.useCadStore.getState().doc.features.find((f) => f.id === 'f1').a`)) === '30', 'released item rejects edits (feature unchanged)');
ok(await A.isDisabled('[data-testid=pdm-description]'), 'released property card is read-only');
const relV = await C(A, `return (await ms.versions()).useVersionStore.getState().versions.find((v) => v.release === arg + ' rev A')?.id`, pn);
ok(!!relV, 'release saved a frozen version tagged with part number + revision');
await A.click('[data-testid=pdm-revise]');
await A.waitForSelector('[data-testid=pdm-item][data-state=inwork]');
await C(A, `cad.useCadStore.getState().updateFeature('f1', { a: '31' })`);
ok((await C(A, `return cad.useCadStore.getState().doc.features.find((f) => f.id === 'f1').a`)) === '31', 'after Revise the part can be edited again');
await C(A, `c.submitForRelease([arg], 'Dana', 'wider base'); await c.approveRelease([arg], 'Dana')`, docKey);
ok((await C(A, `return c.itemByKey(arg).revision`, docKey)) === 'B', 'second release increments the revision to B');
ok((await C(A, `return c.nextRevision('H')`)) === 'J' && (await C(A, `return c.nextRevision('Y')`)) === 'AA', 'revision letters skip I/O/Q/S/X/Z and roll over to AA');
// where used + BOM + title block card
await C(A, `const d = cad.useCadStore.getState().doc; const p = cad.addPart(d, 'Bracket'); cad.addInstance(p.id); cad.addInstance(p.id);`);
const wu = await C(A, `return (await c.whereUsed(arg)).map((r) => r.kind + ':' + r.where + ':' + r.qty)`, docKey);
ok(wu.some((r) => r.startsWith('assembly:Assembly: Bracket:2')), `where used lists the assembly with quantity (${wu.join(' | ')})`);
const bom = await C(A, `return c.bomRows()`);
const bracket = bom.find((r) => r[4] === 'Bracket');
ok(bracket && bracket[1] === pn && bracket[2] === 'B' && bracket[5] === 'Mounting bracket' && bracket[6] === 'PETG' && bracket[7] === 'Acme Parts' && bracket[8] === '2', `BOM row carries the property card (${bracket?.join(' | ')})`);
ok((await C(A, `const k = c.cardFor(cad.useCadStore.getState().doc.id); return k.partNumber + '/' + k.revision + '/' + k.props.material`)) === `${pn}/B/PETG`, 'card for the drawing title block: part number, revision, material');
// released Model object rejects edits too
const objKey = await C(A, `const o = ms.scene.getState().objects[0]; const it = c.ensureItem('object', o.id, o.name); c.submitForRelease([it.key], 'Dana', ''); await c.approveRelease([it.key], 'Dana'); return it.key`);
const before = await A.evaluate(() => window.__meshStudio.scene.getState().objects[0].position.join());
await A.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.apply('move', { objects: s.objects.map((o, i) => (i === 0 ? { ...o, position: [99, 99, 99] } : o)) }); });
ok((await A.evaluate(() => window.__meshStudio.scene.getState().objects[0].position.join())) === before, `released Model object cannot be moved (${objKey})`);

// ---------------------------------------------------------------- workspace backup: export → erase → restore
const d0 = await C(A, `const d = await c.dumpWorkspace(); return { digest: c.workspaceDigest(d), versions: d.databases.find((x) => x.name === 'mesh-studio-versions').stores.find((s) => s.name === 'meta').entries.length, keys: Object.keys(d.localStorage).length }`);
ok(d0.versions >= 6 && d0.keys >= 4, `workspace dump has ${d0.versions} versions and ${d0.keys} stored documents`);
const file = await C(A, `const b = await c.workspaceFile(); const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s);`);
await C(A, `await c.eraseWorkspace(false)`);
await A.reload();
await A.waitForFunction(() => window.__meshStudio);
const empty = await C(A, `const d = await c.dumpWorkspace(); return { v: (d.databases.find((x) => x.name === 'mesh-studio-versions')?.stores.find((s) => s.name === 'meta')?.entries.length) ?? 0, comments: c.useComments.getState().comments.length, items: c.usePdm.getState().items.length, objects: ms.scene.getState().objects.length }`);
ok(empty.v === 0 && empty.comments === 0 && empty.items === 0 && empty.objects === 0, `erased: nothing left (${JSON.stringify(empty)})`);
await A.click('[data-testid=cloud-button]');
await A.click('[data-testid=cloud-tab-backup]');
const nav = A.waitForNavigation();
await A.setInputFiles('[data-testid=backup-file]', { name: 'backup.meshworkspace', mimeType: 'application/zip', buffer: Buffer.from(file, 'base64') });
await nav;
await A.waitForFunction(() => window.__meshStudio);
await settle(A);
const d1 = await C(A, `const d = await c.dumpWorkspace(); return { digest: c.workspaceDigest(d) }`);
ok(d1.digest === d0.digest, `restore from file round-trips the workspace exactly (digest ${d0.digest} = ${d1.digest})`);
const after = await C(A, `return { v: (await (await ms.versions()).refreshVersions()).length, comments: c.useComments.getState().comments.length, rev: c.itemByKey(arg).revision, objects: ms.scene.getState().objects.length, f: cad.useCadStore.getState().doc.features.length }`, docKey);
ok(after.v === d0.versions && after.comments >= 3 && after.rev === 'B' && after.objects === 3 && after.f === 4, `restored: versions, comments, release items, scene and CAD part are back (${JSON.stringify(after)})`);

// auto-backup to a folder (File System Access API; the origin's private file system stands in for a picked folder)
const fsb = await C(A, `const dir = await navigator.storage.getDirectory(); await c.setBackupFolder(dir); const name = await c.backupNow(); const f = await (await dir.getFileHandle(name)).getFile(); const d = await c.readWorkspaceFile(f); return { name, size: f.size, same: c.workspaceDigest(d) === arg }`, d0.digest);
ok(fsb.name && fsb.size > 1000 && fsb.same, `auto-backup writes the workspace into the chosen folder (${fsb.name}, ${(fsb.size / 1024).toFixed(0)} KB, same content)`);
const auto = await C(A, `const dir = await navigator.storage.getDirectory(); const before = c.useBackup.getState().last; await (await ms.versions()).saveVersion('after backup'); await new Promise((r) => setTimeout(r, 1500)); const f = await (await dir.getFileHandle('mesh-studio-workspace-latest.meshworkspace')).getFile(); const d = await c.readWorkspaceFile(f); return { newer: c.useBackup.getState().last > before, hasNew: d.databases.find((x) => x.name === 'mesh-studio-versions').stores.find((s) => s.name === 'meta').entries.some(([, v]) => v.name === 'after backup') }`);
ok(auto.newer && auto.hasNew, 'saving a version triggers a folder backup that contains it');

await finish(browser, problems);
