// Does Extend work when you select a face of a SOLID (the natural case)?
import { buildDoc } from '../../src/cad/engine/build';
import type { CadDoc, Feature, FaceRef } from '../../src/cad/types';
import { check, initOC, summary } from './harness';
const r = await initOC();
const base: CadDoc = {
  id: 's', name: 's', units: 'mm', variables: [], material: 'pla', color: '#888',
  features: [{ id: 'bx', name: 'Box', type: 'primitive', shape: 'box', a: '40', b: '30', c: '20', position: ['0','0','0'], mode: 'new' } as Feature],
};
let b = buildDoc(r, base);
let top = b.bodies[0]!.faces[0]!, bz = -Infinity;
for (const fc of b.bodies[0]!.faces) if (fc.normal[2]! > bz) { bz = fc.normal[2]!; top = fc; }
const topRef: FaceRef = { point: top.center, normal: top.normal, name: top.name };
const doc: CadDoc = { ...base, features: [...base.features, { id: 'ext', name: 'Extend', type: 'extendSurface', faces: [topRef], distance: '5' } as Feature] };
b = buildDoc(r, doc);
console.log(`  extend-on-solid-face error = ${b.errors.ext ?? 'NONE'}`);
check(!b.errors.ext, `extend a solid's face should work (got: ${b.errors.ext ?? 'ok'})`);
check((b.surfaces?.length ?? 0) === 1, `it should produce one extended surface (got ${b.surfaces?.length ?? 0})`);
summary();
