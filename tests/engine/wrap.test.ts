// Engine test for Wrap (emboss / deboss) onto a cylindrical face, through the full build pipeline.
// Run: node tests/engine/run.mjs wrap
import { buildDoc } from '../../src/cad/engine/build';
import type { CadDoc, Feature, FaceRef, SkEntity } from '../../src/cad/types';
import { check, initOC, summary } from './harness';

const r = await initOC();

// A 10 (around) x 8 (axial) rectangle, centred at sketch (0, 20) so it wraps onto the middle of a
// 40-tall cylinder (axial v = y, so y=20 -> z=20).
const rect: SkEntity[] = [
  { id: 'p1', t: 'point', x: -5, y: 16 }, { id: 'p2', t: 'point', x: 5, y: 16 },
  { id: 'p3', t: 'point', x: 5, y: 24 }, { id: 'p4', t: 'point', x: -5, y: 24 },
  { id: 'l1', t: 'line', a: 'p1', b: 'p2' }, { id: 'l2', t: 'line', a: 'p2', b: 'p3' },
  { id: 'l3', t: 'line', a: 'p3', b: 'p4' }, { id: 'l4', t: 'line', a: 'p4', b: 'p1' },
];

const cyl: Feature = { id: 'cy1', name: 'Cyl', type: 'primitive', shape: 'cylinder', a: '40', b: '40', c: '40', position: ['0', '0', '0'], mode: 'new' };
const sk: Feature = { id: 'sk1', name: 'Sketch1', type: 'sketch', plane: { kind: 'std', name: 'XY' }, entities: rect, constraints: [] };

const doc = (wrap: Partial<Feature>): CadDoc => ({
  id: 'wrap-test', name: 'wrap', units: 'mm', variables: [], material: 'pla', color: '#888',
  features: [cyl, sk, { id: 'wr1', name: 'Wrap1', type: 'wrap', sketch: 'sk1', depth: '3', ...wrap } as Feature],
});

const vol = (b: ReturnType<typeof buildDoc>) => b.bodies[0]?.volume ?? 0;
const CYL_VOL = Math.PI * 20 * 20 * 40; // 50265

// Baseline cylinder volume (no wrap feature at all).
const base = buildDoc(r, { id: 'c', name: 'c', units: 'mm', variables: [], material: 'pla', color: '#888', features: [cyl] });
check(Math.abs(vol(base) - CYL_VOL) < 5, `cylinder volume ${vol(base).toFixed(0)} == ${CYL_VOL.toFixed(0)}`);

// The cylinder's lateral face: a persistent name is stored, so reference it (center on the axis).
const sideFace: FaceRef = { point: [0, 0, 20], normal: [-20, 0, 0], name: '@C|0,0,1|0,0,0|20' };
const topFace: FaceRef = { point: [0, 0, 40], normal: [0, 0, 1] };
const maxXYradius = (b: ReturnType<typeof buildDoc>) => {
  const [lo, hi] = b.bodies[0]!.bbox;
  return Math.max(Math.abs(lo[0]), Math.abs(hi[0]), Math.abs(lo[1]), Math.abs(hi[1]));
};

// Emboss: raises material -> volume grows by ~ 10*8*3 = 240 (a touch more, curved).
const emb = buildDoc(r, doc({ face: sideFace, wrapType: 'emboss' }));
check(!emb.errors.wr1, `emboss builds (${emb.errors.wr1 ?? 'ok'})`);
check(vol(emb) > CYL_VOL + 150, `emboss adds material: ${vol(emb).toFixed(0)} > ${CYL_VOL.toFixed(0)} (+${(vol(emb) - CYL_VOL).toFixed(0)})`);

// Deboss: cuts a groove -> volume drops by ~240.
const deb = buildDoc(r, doc({ face: sideFace, wrapType: 'deboss' }));
check(!deb.errors.wr1, `deboss builds (${deb.errors.wr1 ?? 'ok'})`);
check(vol(deb) < CYL_VOL - 150, `deboss removes material: ${vol(deb).toFixed(0)} < ${CYL_VOL.toFixed(0)} (${(vol(deb) - CYL_VOL).toFixed(0)})`);

// Radial height: the embossed bump reaches R + depth = 20 + 3 = 23 (vs 20 for the bare cylinder),
// confirming the slab follows the curvature radially outward.
check(Math.abs(maxXYradius(emb) - 23) < 0.6, `emboss reaches R+depth: farthest XY radius ${maxXYradius(emb).toFixed(2)} ≈ 23`);
check(Math.abs(maxXYradius(deb) - 20) < 0.3, `deboss stays within the cylinder: farthest XY radius ${maxXYradius(deb).toFixed(2)} ≈ 20`);

// Honest limit: wrap refuses a non-cylindrical (flat) face rather than silently doing nothing.
const flat = buildDoc(r, doc({ face: topFace, wrapType: 'emboss' }));
check(/cylindrical/i.test(flat.errors.wr1 ?? ''), `flat face rejected with a clear message: "${flat.errors.wr1 ?? '(no error)'}"`);

// Depth of zero is rejected.
const zero = buildDoc(r, doc({ face: sideFace, wrapType: 'emboss', depth: '0' }));
check(!!zero.errors.wr1, `zero height rejected (${zero.errors.wr1 ?? 'NO ERROR'})`);

summary();
