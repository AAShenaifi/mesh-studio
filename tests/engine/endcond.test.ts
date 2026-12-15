// Engine test for the SolidWorks extrude end conditions Up To Surface and Offset From Surface.
// Run: node tests/engine/run.mjs endcond
import { buildDoc } from '../../src/cad/engine/build';
import type { CadDoc, Feature, SkEntity } from '../../src/cad/types';
import { check, initOC, summary } from './harness';

const r = await initOC();

function rect(w: number, h: number): SkEntity[] {
  return [
    { id: 'p1', t: 'point', x: 0, y: 0 }, { id: 'p2', t: 'point', x: w, y: 0 },
    { id: 'p3', t: 'point', x: w, y: h }, { id: 'p4', t: 'point', x: 0, y: h },
    { id: 'bottom', t: 'line', a: 'p1', b: 'p2' }, { id: 'right', t: 'line', a: 'p2', b: 'p3' },
    { id: 'top', t: 'line', a: 'p3', b: 'p4' }, { id: 'left', t: 'line', a: 'p4', b: 'p1' },
  ];
}
const circle = (x: number, y: number, rad: number): SkEntity[] => [{ id: 'c', t: 'point', x, y }, { id: 'ci', t: 'circle', c: 'c', r: rad }];
function doc(depth: number, extra: Feature[]): CadDoc {
  return {
    id: 'endcond-test', name: 'endcond', units: 'mm', variables: [], material: 'pla', color: '#888',
    features: [
      { id: 'sk1', name: 'Sketch1', type: 'sketch', plane: { kind: 'std', name: 'XY' }, entities: rect(100, 50), constraints: [] },
      { id: 'ex1', name: 'Boss-Extrude1', type: 'extrude', sketch: 'sk1', distance: String(depth), extent: 'one', mode: 'new' },
      ...extra,
    ],
  };
}
const top = (depth: number) => ({ point: [50, 25, depth] as [number, number, number], normal: [0, 0, 1] as [number, number, number], name: 'ex1:end' });
const pin = (cx: number, extent: 'surface' | 'offset', face: ReturnType<typeof top>, more: object = {}): Feature[] => [
  { id: 'sk2', name: 'Sketch2', type: 'sketch', plane: { kind: 'std', name: 'XY' }, entities: circle(cx, 25, 5), constraints: [] },
  { id: 'ex2', name: 'Boss-Extrude2', type: 'extrude', sketch: 'sk2', distance: '10', extent, upTo: face, mode: 'new', ...more } as Feature,
];
const bodyAtX = (b: ReturnType<typeof buildDoc>, x: number) => b.bodies.find((bd) => bd.bbox[0][0] < x && bd.bbox[1][0] > x && bd.bbox[1][0] - bd.bbox[0][0] < 20);

// ---- 1. Up To Surface: a pin beside the block ends level with the block's top
let b = buildDoc(r, doc(30, pin(150, 'surface', top(30))));
let p = bodyAtX(b, 150);
check(!b.errors.ex2 && !!p && Math.abs(p.bbox[1][2] - 30) < 1e-3, `pin ends on the top face (z max ${p?.bbox[1][2]?.toFixed(3)}, error ${b.errors.ex2 ?? 'none'})`);

// ---- 2. the block grows to 45: the pin follows (named face)
b = buildDoc(r, doc(45, pin(150, 'surface', top(30))));
p = bodyAtX(b, 150);
check(!!p && Math.abs(p.bbox[1][2] - 45) < 1e-3, `pin follows the top face to z=45 (z max ${p?.bbox[1][2]?.toFixed(3)})`);

// ---- 3. Offset From Surface 5 mm
b = buildDoc(r, doc(30, pin(150, 'offset', top(30), { upToOffset: '5' })));
p = bodyAtX(b, 150);
check(!!p && Math.abs(p.bbox[1][2] - 25) < 1e-3, `offset from surface stops 5 mm short (z max ${p?.bbox[1][2]?.toFixed(3)})`);

// ---- 4. an inclined end face: chamfer the block's top-right edge, end a pin on the chamfer
const chamfer: Feature = { id: 'ch1', name: 'Chamfer1', type: 'chamfer', edges: [{ point: [100, 25, 30], dir: [0, 1, 0] }], radius: '10' };
const s2 = Math.SQRT1_2;
const slope = { point: [95, 25, 25] as [number, number, number], normal: [s2, 0, s2] as [number, number, number] };
b = buildDoc(r, doc(30, [chamfer, ...pin(95, 'surface', slope as ReturnType<typeof top>, {})].map((f) => (f.id === 'sk2' ? { ...f, entities: circle(95, 25, 2) } as Feature : f))));
p = bodyAtX(b, 95);
// the chamfer plane is x + z = 120: over x in [93, 97] the pin top runs from z = 27 down to z = 23
check(!b.errors.ex2 && !!p && Math.abs(p.bbox[1][2] - 27) < 0.05 && p.bbox[1][2] < 29, `pin ends on the 45° chamfer (z max ${p?.bbox[1][2]?.toFixed(3)}, error ${b.errors.ex2 ?? 'none'})`);

// ---- 5. a face behind the sketch is refused with a clear message
const bottomFace = { point: [50, 25, 0] as [number, number, number], normal: [0, 0, -1] as [number, number, number], name: 'ex1:start' };
b = buildDoc(r, doc(30, pin(150, 'surface', bottomFace as ReturnType<typeof top>)));
check(/behind the sketch/.test(b.errors.ex2 ?? ''), `face in the sketch plane is refused (${b.errors.ex2})`);

// ---- 6. no face picked yet
b = buildDoc(r, doc(30, pin(150, 'surface', undefined as unknown as ReturnType<typeof top>)));
check(/Pick the face/.test(b.errors.ex2 ?? ''), `missing face asks for a pick (${b.errors.ex2})`);

summary();
