// Engine test for revolve types Blind / Mid Plane / Two Directions, and revolve naming.
// Run: node tests/engine/run.mjs revolve
import { buildDoc } from '../../src/cad/engine/build';
import type { CadDoc, Feature, SkEntity } from '../../src/cad/types';
import { check, initOC, summary } from './harness';

const r = await initOC();
const rect: SkEntity[] = [
  { id: 'p1', t: 'point', x: 10, y: 0 }, { id: 'p2', t: 'point', x: 20, y: 0 },
  { id: 'p3', t: 'point', x: 20, y: 10 }, { id: 'p4', t: 'point', x: 10, y: 10 },
  { id: 'bottom', t: 'line', a: 'p1', b: 'p2' }, { id: 'outer', t: 'line', a: 'p2', b: 'p3' },
  { id: 'top', t: 'line', a: 'p3', b: 'p4' }, { id: 'inner', t: 'line', a: 'p4', b: 'p1' },
];
const doc = (rv: Partial<Feature>): CadDoc => ({
  id: 'rev-test', name: 'rev', units: 'mm', variables: [], material: 'pla', color: '#888',
  features: [
    { id: 'sk1', name: 'Sketch1', type: 'sketch', plane: { kind: 'std', name: 'XY' }, entities: rect, constraints: [] },
    { id: 'rv1', name: 'Revolve1', type: 'revolve', sketch: 'sk1', axis: 'Y', angle: '90', mode: 'new', ...rv } as Feature,
  ],
});
const z = (b: ReturnType<typeof buildDoc>) => [b.bodies[0]!.bbox[0][2], b.bodies[0]!.bbox[1][2]];
const f = (v: number) => v.toFixed(2);

let b = buildDoc(r, doc({}));
let [z0, z1] = z(b);
check(!b.errors.rv1 && (Math.abs(z0) < 1e-3 || Math.abs(z1) < 1e-3) && Math.abs(Math.abs(z0 + z1) - 20) < 1e-2, `Blind 90°: one side only (z ${f(z0)}..${f(z1)})`);
const names = b.bodies[0]!.faces.map((x) => x.name);
check(names.includes('rv1:side:outer') && names.includes('rv1:start') && names.includes('rv1:end'), `revolve faces named (${names.join(', ')})`);

b = buildDoc(r, doc({ revType: 'mid' }));
[z0, z1] = z(b);
const half = 20 * Math.sin(Math.PI / 4);
check(!b.errors.rv1 && Math.abs(z0 + half) < 1e-2 && Math.abs(z1 - half) < 1e-2, `Mid Plane 90°: 45° each side (z ${f(z0)}..${f(z1)}, expected ±${f(half)})`);

b = buildDoc(r, doc({ revType: 'two', angle2: '45' }));
[z0, z1] = z(b);
const lo = Math.min(Math.abs(z0), Math.abs(z1)), hi = Math.max(Math.abs(z0), Math.abs(z1));
check(!b.errors.rv1 && b.bodies.length === 1 && Math.abs(hi - 20) < 1e-2 && Math.abs(lo - half) < 1e-2, `Two Directions 90° + 45°: one solid, reaches 20 and ${f(half)} (z ${f(z0)}..${f(z1)})`);

b = buildDoc(r, doc({ revType: 'two', angle: '200', angle2: '200' }));
check(!b.errors.rv1 && b.bodies.length === 1, `Two Directions over 360° becomes a full revolve (${b.errors.rv1 ?? 'ok'})`);

summary();
