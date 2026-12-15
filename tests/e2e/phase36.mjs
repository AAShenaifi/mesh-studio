// Phase 36: STEP with true round faces — holes, cylinders, cones and spheres come out as real CAD surfaces,
// the solid stays closed (checked with OpenCascade when Python + OCP are installed), and the switch turns it off.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch, ok, finish, settle } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);

// a 40 × 30 × 10 block with a Ø12 hole, a cone and a sphere
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [40, 30, 10], 64, 0));
await settle(page);
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('cylinder', [12, 12, 30], 64, 0));
await settle(page);
await page.evaluate(() => {
  const s = window.__meshStudio.scene.getState();
  const [box, cyl] = s.objects;
  const b = window.__meshStudio.geo.worldBox(box), c = window.__meshStudio.geo.worldBox(cyl);
  s.apply('place', { objects: [box, { ...cyl, position: [cyl.position[0] + (b.min.x + b.max.x) / 2 - (c.min.x + c.max.x) / 2, cyl.position[1] + (b.min.y + b.max.y) / 2 - (c.min.y + c.max.y) / 2, cyl.position[2] - 5] }], selectedIds: [box.id, cyl.id] });
});
await page.evaluate(() => window.__meshStudio.tools.runBoolean('subtract'));
await settle(page);
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('cone', [20, 8, 15], 64, 0));
await settle(page);
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('sphere', [16], 64, 0));
await settle(page);
const n = await page.evaluate(() => window.__meshStudio.scene.getState().objects.length);
ok(n === 3, `three parts in the scene (${n})`);

const exportFile = async () => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: /^Export / }).click()]);
  return readFileSync(await dl.path(), 'utf8');
};
await page.evaluate(() => window.__meshStudio.scene.getState().select([]));
await page.keyboard.press('Control+e');
await page.locator('#ex-format').selectOption('step');
ok(await page.locator('#ex-curved').isChecked(), 'STEP offers “True round faces” (on)');
const text = await exportFile();
const count = (re) => (text.match(re) || []).length;
ok(count(/CYLINDRICAL_SURFACE\(/g) >= 2, `the hole is a cylinder (${count(/CYLINDRICAL_SURFACE\(/g)} cylindrical faces)`);
ok(count(/CONICAL_SURFACE\(/g) >= 1, `the cone is a cone (${count(/CONICAL_SURFACE\(/g)})`);
ok(count(/SPHERICAL_SURFACE\(/g) >= 1, `the sphere is a sphere (${count(/SPHERICAL_SURFACE\(/g)})`);
ok(count(/CIRCLE\(/g) >= 4, `round edges are circles (${count(/CIRCLE\(/g)})`);
ok(count(/MANIFOLD_SOLID_BREP\(/g) === 3, 'three solids');
const status = await page.textContent('footer');
ok(/plane|cylinder/.test(status), 'the status line lists the faces found: ' + status.trim().slice(0, 120));

// OpenCascade check (when available): valid solids with the exact volumes of the true shapes
const path = '/tmp/mesh-studio-curved.step';
writeFileSync(path, text);
let occ = null;
try {
  occ = execFileSync('python3', ['-c', `
import json
from OCP.STEPControl import STEPControl_Reader
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.GProp import GProp_GProps
from OCP.BRepGProp import BRepGProp
from OCP.TopExp import TopExp_Explorer
from OCP.TopAbs import TopAbs_SOLID
r=STEPControl_Reader(); r.ReadFile('${path}'); r.TransferRoots(); s=r.OneShape()
vols=[]; e=TopExp_Explorer(s,TopAbs_SOLID)
while e.More():
    p=GProp_GProps(); BRepGProp.VolumeProperties_s(e.Current(),p); vols.append(p.Mass()); e.Next()
print(json.dumps({'valid': BRepCheck_Analyzer(s).IsValid(), 'vols': sorted(vols)}))
`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
} catch { /* no OpenCascade for Python here */ }
if (occ) {
  const r = JSON.parse(occ);
  const pi = Math.PI;
  const want = [pi / 3 * 15 * (100 + 40 + 16), 4 / 3 * pi * 512, 40 * 30 * 10 - pi * 36 * 10].sort((a, b) => a - b);
  ok(r.valid, 'OpenCascade: the shape is valid');
  ok(r.vols.length === 3 && r.vols.every((v, i) => Math.abs(v - want[i]) < 0.01), `OpenCascade: exact volumes of the true shapes ${r.vols.map((v) => v.toFixed(2)).join(', ')} (want ${want.map((v) => v.toFixed(2)).join(', ')})`);
} else console.log('SKIP OpenCascade check (python3 + OCP not installed)');

// switched off: flat facets only
await page.keyboard.press('Control+e');
await page.locator('#ex-format').selectOption('step');
await page.locator('#ex-curved').click();
const flat = await exportFile();
ok(!/CYLINDRICAL_SURFACE|SPHERICAL_SURFACE|CONICAL_SURFACE/.test(flat) && /PLANE\(/.test(flat), 'switched off: every face is flat');

await finish(browser, problems);
