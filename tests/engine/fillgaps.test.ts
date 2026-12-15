// Engine test for Fill Gaps (auto-cap open boundary loops -> solid), through the full build pipeline.
// Run: node tests/engine/run.mjs fillgaps
import { buildDoc } from '../../src/cad/engine/build';
import type { CadDoc, Feature, FaceRef } from '../../src/cad/types';
import { check, initOC, summary } from './harness';

const r = await initOC();

// 20 x 20 x 20 box: makeBox([-10,-10,0], [10,10,20]).  Top face centre (0,0,20), normal +Z.
const box: Feature = { id: 'bx1', name: 'Box', type: 'primitive', shape: 'box', a: '20', b: '20', c: '20', position: ['0', '0', '0'], mode: 'new' };
const topFace: FaceRef = { point: [0, 0, 20], normal: [0, 0, 1] };
// Delete the top face WITHOUT healing -> leaves an open surface body (five sides, a square hole on top).
const openTop: Feature = { id: 'df1', name: 'DelFace1', type: 'deleteFace', faces: [topFace], heal: false } as Feature;

const doc = (feats: Feature[]): CadDoc => ({
  id: 'fg-test', name: 'fillgaps', units: 'mm', variables: [], material: 'pla', color: '#888', features: feats,
});
const vol = (b: ReturnType<typeof buildDoc>) => b.bodies[0]?.volume ?? 0;
const BOX_VOL = 20 * 20 * 20; // 8000

// Baseline: the closed box is one solid of volume 8000, no surfaces.
const base = buildDoc(r, doc([box]));
check(Math.abs(vol(base) - BOX_VOL) < 5, `box is a solid of volume ${vol(base).toFixed(0)} == ${BOX_VOL}`);
check(base.surfaces.length === 0, `closed box has no open surfaces (${base.surfaces.length})`);

// Opening the top turns the solid into one open surface body (no solid volume).
const opened = buildDoc(r, doc([box, openTop]));
check(!opened.errors.df1, `delete-face (no heal) opens the box (${opened.errors.df1 ?? 'ok'})`);
check(opened.bodies.length === 0 && opened.surfaces.length === 1, `opened box is a surface, not a solid (bodies ${opened.bodies.length}, surfaces ${opened.surfaces.length})`);

// Fill Gaps + solidify: caps the hole and rebuilds a closed solid of ~the original volume.
const fg: Feature = { id: 'fg1', name: 'Fill1', type: 'fillGaps', solidify: true } as Feature;
const filled = buildDoc(r, doc([box, openTop, fg]));
check(!filled.errors.fg1, `fill gaps builds (${filled.errors.fg1 ?? 'ok'})`);
check(filled.bodies.length === 1 && filled.surfaces.length === 0, `fill gaps makes it solid again (bodies ${filled.bodies.length}, surfaces ${filled.surfaces.length})`);
check(Math.abs(vol(filled) - BOX_VOL) < 5, `filled solid volume ${vol(filled).toFixed(0)} == ${BOX_VOL} (the cap is flat, so volume is restored)`);

// Fill Gaps without solidify: closes the opening but leaves a (now watertight) surface, not a solid.
const fgSurf: Feature = { id: 'fg2', name: 'Fill2', type: 'fillGaps', solidify: false } as Feature;
const filledSurf = buildDoc(r, doc([box, openTop, fgSurf]));
check(!filledSurf.errors.fg2, `fill gaps (no solidify) builds (${filledSurf.errors.fg2 ?? 'ok'})`);
check(filledSurf.bodies.length === 0 && filledSurf.surfaces.length === 1, `without solidify it stays a surface (bodies ${filledSurf.bodies.length}, surfaces ${filledSurf.surfaces.length})`);

// Honest limit 1: a finished solid has no gaps -> picking its face is rejected with a clear message.
const onSolid: Feature = { id: 'fg3', name: 'Fill3', type: 'fillGaps', faces: [topFace], solidify: true } as Feature;
const rejSolid = buildDoc(r, doc([box, onSolid]));
check(/gap|Delete Face|open surface/i.test(rejSolid.errors.fg3 ?? ''), `closed-solid face rejected: "${rejSolid.errors.fg3 ?? '(no error)'}"`);

// Honest limit 2: with nothing open anywhere, fill-all reports there is nothing to fill.
const fillAllClosed: Feature = { id: 'fg4', name: 'Fill4', type: 'fillGaps', solidify: true } as Feature;
const rejAll = buildDoc(r, doc([box, fillAllClosed]));
check(/no open surfaces|nothing to fill|gaps to fill/i.test(rejAll.errors.fg4 ?? ''), `no-gaps case reported: "${rejAll.errors.fg4 ?? '(no error)'}"`);

summary();
