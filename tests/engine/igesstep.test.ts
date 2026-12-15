import { initOC, check, summary } from './harness';
import * as R from 'replicad';
import { readFileSync } from 'node:fs';
await initOC();

// STEP bytes produced by the opencascade.js IGES->STEP converter (from a 30x20x10 box via IGES).
// cwd is the repo root when run via `node tests/engine/run.mjs igesstep`.
const stepBytes = readFileSync('tests/engine/_box_from_iges.step');
const shape = (await R.importSTEP(new Blob([stepBytes]))) as unknown as {
  faces: unknown[];
};
const vol = (R as unknown as { measureVolume(s: unknown): number }).measureVolume(shape);
const nf = shape.faces.length;
check(Math.abs(vol - 6000) < 1, `IGES->STEP box imports into replicad EXACT: volume 6000 (got ${vol.toFixed(1)})`);
check(nf === 6, `IGES->STEP box has 6 analytic faces, not a mesh (got ${nf})`);
summary();
