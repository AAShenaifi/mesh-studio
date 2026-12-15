// Phase 35: face snapping while moving — a block snaps onto a cone's sloped side (not its bounding box), against a
// cylinder's round wall sideways, and nothing happens out of reach.
import { launch, ok, finish, settle } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const near = (a, b, e) => Math.abs(a - b) <= e;
const prim = async (kind, size) => { await page.evaluate(({ kind, size }) => window.__meshStudio.tools.addPrimitive(kind, size, 96, 0), { kind, size }); await settle(page); };
const place = (i, x, y, zBottom) => page.evaluate(({ i, x, y, zBottom }) => {
  const s = window.__meshStudio.scene.getState();
  const objs = s.objects.slice();
  const o = objs[i];
  const b = window.__meshStudio.geo.worldBox(o);
  objs[i] = { ...o, position: [o.position[0] + x - (b.min.x + b.max.x) / 2, o.position[1] + y - (b.min.y + b.max.y) / 2, o.position[2] + zBottom - b.min.z] };
  s.apply('place', { objects: objs });
}, { i, x, y, zBottom });
const snap = (axes) => page.evaluate((axes) => { const s = window.__meshStudio.scene.getState(); return window.__meshStudio.model.faceSnap(s.objects[1].id, axes, 2); }, axes);

// 1) cone Ø20 × 20 (apex up), a 4 mm block hovering 1 mm above its slope
await prim('cone', [20, 0, 20]);
await prim('box', [4, 4, 4]);
const c = await page.evaluate(() => { const b = window.__meshStudio.geo.worldBox(window.__meshStudio.scene.getState().objects[0]); return [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, b.min.z]; });
// the block spans x = 4…8 from the axis; the cone is 12 mm high at r = 4
await place(1, c[0] + 6, c[1], c[2] + 13);
await page.waitForTimeout(300);
let r = await snap('z');
ok(/Z on a face/.test(r.hits) && near(r.dz, -1, 0.05), `block snaps down onto the slope (1 mm), not the cone's box top: dz ${r.dz.toFixed(3)}`);
const boxOnly = await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const box = (o) => { const b = window.__meshStudio.geo.worldBox(o); return [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z]; };
  return window.__meshStudio.snapToObjects(box(s.objects[1]), [box(s.objects[0])], 'z', 2);
});
ok(!/touching/.test(boxOnly.hits), 'bounding-box snapping alone would not have found it: ' + (boxOnly.hits || 'nothing'));

// 1b) a wide plate lowered over the cone tip: the tip is found even between the plate's sample points
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.apply('rm', { objects: [s.objects[0]] }); });
await prim('box', [40, 40, 2]);
await place(1, c[0] + 3.37, c[1] + 1.71, c[2] + 21);
await page.waitForTimeout(300);
r = await snap('z');
ok(/Z on a face/.test(r.hits) && near(r.dz, -1, 0.05), `plate settles on the cone tip: dz ${r.dz.toFixed(3)}`);

// 2) beside a cylinder Ø20: block 1 mm from the round wall (3 mm from the cylinder's box)
await page.evaluate(() => window.__meshStudio.scene.setState({ objects: [], selectedIds: [], past: [], future: [] }));
await prim('cylinder', [20, 20, 10]);
await prim('box', [4, 4, 4]);
const cc = await page.evaluate(() => { const b = window.__meshStudio.geo.worldBox(window.__meshStudio.scene.getState().objects[0]); return [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, b.min.z]; });
// block y 8…12, its −X face at x = 7: the wall is at x = 6 for y = 8
await place(1, cc[0] + 9, cc[1] + 10, cc[2] + 2);
await page.waitForTimeout(300);
r = await snap('x');
ok(/X on a face/.test(r.hits) && near(r.dx, -1, 0.05), `block snaps sideways against the round wall: dx ${r.dx.toFixed(3)}`);

// 3) out of reach: nothing
await place(1, cc[0] + 40, cc[1] + 40, cc[2] + 2);
await page.waitForTimeout(300);
r = await snap('xyz');
ok(!r.hits && r.dx === 0 && r.dy === 0 && r.dz === 0, 'far away: no snapping');

await finish(browser, problems);
