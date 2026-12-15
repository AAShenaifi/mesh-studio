// Repro for "Extend surface doesn't work when I select a face".
// Box -> offset its top face into an open surface -> extend that surface by 5mm.
import { buildDoc } from '../../src/cad/engine/build';
import type { CadDoc, Feature, FaceRef } from '../../src/cad/types';
import { check, initOC, summary } from './harness';

const r = await initOC();

function faceRefByNormal(b: ReturnType<typeof buildDoc>, which: 'body' | 'surf', nz: number): FaceRef {
  const list = which === 'body' ? b.bodies : (b.surfaces ?? []);
  let best = list[0]!.faces[0]!, bd = -Infinity;
  for (const body of list) for (const fc of body.faces) {
    const d = fc.normal[2]! * nz;
    if (d > bd) { bd = d; best = fc; }
  }
  return { point: best.center, normal: best.normal, name: best.name };
}
function surfArea(b: ReturnType<typeof buildDoc>): number {
  return (b.surfaces ?? []).reduce((a, s) => a + s.area, 0);
}
function surfBbox(b: ReturnType<typeof buildDoc>): [number, number] {
  const s = (b.surfaces ?? [])[0];
  if (!s) return [0, 0];
  return [s.bbox[1][0]! - s.bbox[0][0]!, s.bbox[1][1]! - s.bbox[0][1]!]; // dx, dy
}

const base: CadDoc = {
  id: 'ext-test', name: 'ext', units: 'mm', variables: [], material: 'pla', color: '#888',
  features: [
    { id: 'bx', name: 'Box', type: 'primitive', shape: 'box', a: '40', b: '30', c: '20', position: ['0', '0', '0'], mode: 'new' } as Feature,
  ],
};

// 1) Build the box, grab its top (+Z) face.
let b = buildDoc(r, base);
check(b.bodies.length === 1, `box built (${b.bodies.length} body)`);
const topFace = faceRefByNormal(b, 'body', 1);

// 2) Offset the top face into an open surface.
const withSurf: CadDoc = { ...base, features: [...base.features,
  { id: 'off', name: 'Offset', type: 'offsetSurface', faces: [topFace], distance: '2' } as Feature,
] };
b = buildDoc(r, withSurf);
check(!b.errors.off && (b.surfaces?.length ?? 0) === 1, `offset surface created (err: ${b.errors.off ?? 'none'})`);
const areaBefore = surfArea(b);
const [dxBefore, dyBefore] = surfBbox(b);
console.log(`  surface area before = ${areaBefore.toFixed(1)} mm^2, bbox ${dxBefore.toFixed(1)} x ${dyBefore.toFixed(1)}`);

// 3) Extend that surface's face by 5 mm.
const surfFace = faceRefByNormal(b, 'surf', 1);
const withExtend: CadDoc = { ...withSurf, features: [...withSurf.features,
  { id: 'ext', name: 'Extend', type: 'extendSurface', faces: [surfFace], distance: '5' } as Feature,
] };
b = buildDoc(r, withExtend);
check(!b.errors.ext, `extend ran without error (err: ${b.errors.ext ?? 'none'})`);
const areaAfter = surfArea(b);
const [dxAfter, dyAfter] = surfBbox(b);
console.log(`  surface area after  = ${areaAfter.toFixed(1)} mm^2, bbox ${dxAfter.toFixed(1)} x ${dyAfter.toFixed(1)}`);

// A 40x30 face extended 5mm all round -> 50x40 = 2000 mm^2 (was 1200).
check(areaAfter > areaBefore * 1.3, `extend grew the surface area (${areaBefore.toFixed(0)} -> ${areaAfter.toFixed(0)} mm^2)`);
check(Math.abs(dxAfter - 50) < 1 && Math.abs(dyAfter - 40) < 1, `extended bbox is ~50 x 40 (got ${dxAfter.toFixed(1)} x ${dyAfter.toFixed(1)})`);

summary();
