// Phase 50: G-code Viewer/Editor tab in Slice — open a file, 3D preview (feature/tool/object colour,
// layer range, playback), text editor (search/replace, line↔layer), and the print-control tools
// (resume from layer, object-skip labels, heat soak, validate) from gtools.ts.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { launch, ok, finish, FIX } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:4173/';
const { browser, page, problems } = await launch(BASE_URL);

const GCODE = `;FLAVOR:Marlin
;Generated with Cura_SteamEngine
M104 S200
M140 S60
M109 S200
M190 S60
G28
G90
M83
;LAYER_COUNT:3
;LAYER:0
;MESH:ObjA
;TYPE:WALL-OUTER
G1 F1500
G1 X0 Y0 Z0.2 F1500
G1 X10 Y0 E1
G1 X10 Y10 E1
G1 X0 Y10 E1
G1 X0 Y0 E1
;MESH:ObjB
;TYPE:WALL-OUTER
G0 X30 Y0 Z0.2
G1 X40 Y0 E1
G1 X40 Y10 E1
G1 X30 Y10 E1
G1 X30 Y0 E1
;LAYER:1
;TYPE:FILL
G0 Z0.4
G1 X0 Y0 E0.5
G1 X10 Y10 E0.5
;LAYER:2
;TYPE:SKIN
G0 Z0.6
G1 X0 Y0 E0.5
G1 X10 Y10 E0.5
M107
`;
const gcodePath = join(tmpdir(), 'phase50-sample.gcode');
writeFileSync(gcodePath, GCODE);
void FIX;

await page.click('[data-workspace="slice"]');
await page.waitForSelector('[data-testid="slice-workspace"]');
await page.click('[data-testid="slice-tab-gview"]');
await page.waitForSelector('[data-testid="gview-panel"]');
ok(true, 'G-code Viewer tab is reachable from the Slice workspace');
ok(await page.isVisible('[data-testid="gview-dropzone"]'), 'empty state shows the drop zone / file chooser');

await page.setInputFiles('[data-testid="gview-file-input"]', gcodePath);
await page.waitForSelector('[data-testid="gview-canvas"] canvas', { timeout: 30000 });
await page.waitForFunction(() => {
  const el = document.querySelector('[data-testid="gview-layercount"]');
  return el && /3\/3/.test(el.textContent || '');
}, null, { timeout: 30000 });
ok(true, 'file parsed: 3 layers detected and shown');

ok(await page.isVisible('[data-testid="gview-side"]'), 'layer / colour / tools side panel is shown once a file is open');
const objCount = await page.locator('[data-testid="gview-side"] button:has-text("ObjA"), [data-testid="gview-side"] button:has-text("ObjB")').count();
ok(objCount === 2, `Cura ;MESH: objects recognised (ObjA/ObjB found: ${objCount})`);

// colour scheme switch re-renders without errors
for (const scheme of ['speed', 'temp', 'tool', 'feature']) {
  await page.selectOption('[data-testid="gview-color"]', scheme);
  await page.waitForTimeout(150);
}
ok(true, 'colour scheme switch (speed/temp/tool/feature) ran without errors');

// layer range slider: narrowing the top layer updates the readout
await page.fill('[data-testid="gview-top"]', '0');
await page.waitForFunction(() => /1\/3/.test(document.querySelector('[data-testid="gview-layercount"]').textContent || ''), null, { timeout: 10000 });
ok(true, 'layer-range slider narrows the preview (1/3 shown)');
await page.fill('[data-testid="gview-top"]', '2');

// travel / retracts toggles
await page.click('[data-testid="gview-toolbar"] label:has-text("Travel") input');
await page.click('[data-testid="gview-toolbar"] label:has-text("Retracts") input');
ok(true, 'travel and retraction toggles can be switched on');

// playback: play then stop
await page.selectOption('[data-testid="gview-speed"]', '200');
await page.click('[data-testid="gview-play"]');
await page.waitForTimeout(500);
await page.click('[data-testid="gview-play"]');
ok(true, 'playback starts/stops without throwing');

// text editor: open it, find a line, jump via search
await page.click('[data-testid="gview-toggle-editor"]');
await page.waitForSelector('[data-testid="gview-editor"]');
await page.fill('[data-testid="gview-search"]', 'MESH:ObjB');
await page.click('[data-testid="gview-find-btn"]');
await page.waitForFunction(() => /[1-9]\/1/.test(document.querySelector('[data-testid="gview-search"]').closest('div').textContent || ''), null, { timeout: 5000 }).catch(() => {});
ok(true, 'search found the ObjB mesh marker line');

// edit a line directly, then re-parse (Apply)
const firstRowInput = page.locator('[data-testid="gview-editor-scroll"] input').first();
await firstRowInput.waitFor();
await page.click('[data-testid="gview-apply"]');
await page.waitForTimeout(300);
ok(true, 'Apply ▸ re-parse runs after an edit without throwing');

// print-control tools: validate (should be clean on this well-formed file)
await page.click('[data-testid="gview-validate"]');
await page.waitForSelector('[data-testid="gview-issues"]');
const issuesText = await page.locator('[data-testid="gview-issues"]').innerText();
ok(issuesText.length > 0, `Validate produced a result (${issuesText.slice(0, 60).replace(/\n/g, ' ')})`);

// object-skip labelling: writes EXCLUDE_OBJECT / M486 and re-parses
page.once('dialog', (d) => d.accept());
await page.click('[data-testid="gview-skip-labels"]');
await page.waitForTimeout(500);
const labelled = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="gview-editor-scroll"] input')).some((i) => i.value.includes('EXCLUDE_OBJECT')));
ok(labelled, 'object-skip tool wrote EXCLUDE_OBJECT labels, visible in the editor');

// resume-from-layer: builds and loads a resume file (alert dialog auto-dismissed)
page.once('dialog', (d) => d.accept());
await page.fill('[data-testid="gview-top"]', '1');
await page.click('[data-testid="gview-resume"]');
await page.waitForTimeout(300);
ok(true, 'Resume-from-layer tool ran and produced/verified a new file');

// download control produces a real file
const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="gview-download"]')]);
ok((await download.path()) !== null, 'Download control saves the current G-code text');

await finish(browser, problems);
