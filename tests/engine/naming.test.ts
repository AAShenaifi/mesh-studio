// Engine test for persistent face / edge naming (no browser needed).
// Run: node tests/engine/run.mjs naming
import { buildDoc } from '../../src/cad/engine/build';
import type { CadDoc, EdgeRef, FaceRef, Feature, SkEntity } from '../../src/cad/types';
import { check, initOC, summary } from './harness';

const r = await initOC();

/** Rectangle sketch on XY, corner at the origin. Entity ids stay the same whatever the size. */
function rect(w: number, h: number): SkEntity[] {
  return [
    { id: 'p1', t: 'point', x: 0, y: 0 }, { id: 'p2', t: 'point', x: w, y: 0 },
    { id: 'p3', t: 'point', x: w, y: h }, { id: 'p4', t: 'point', x: 0, y: h },
    { id: 'bottom', t: 'line', a: 'p1', b: 'p2' }, { id: 'right', t: 'line', a: 'p2', b: 'p3' },
    { id: 'top', t: 'line', a: 'p3', b: 'p4' }, { id: 'left', t: 'line', a: 'p4', b: 'p1' },
  ];
}
function doc(w: number, h: number, depth: number, extra: Feature[] = []): CadDoc {
  return {
    id: 'naming-test', name: 'naming', units: 'mm', variables: [], material: 'pla', color: '#888',
    features: [
      { id: 'sk1', name: 'Sketch1', type: 'sketch', plane: { kind: 'std', name: 'XY' }, entities: rect(w, h), constraints: [] },
      { id: 'ex1', name: 'Boss-Extrude1', type: 'extrude', sketch: 'sk1', distance: String(depth), extent: 'one', mode: 'new' },
      ...extra,
    ],
  };
}
const near = (a: number[], b: number[], tol = 1e-3) => a.every((v, i) => Math.abs(v - b[i]!) < tol);

// ---- 1. names appear on faces and edges
const b1 = buildDoc(r, doc(100, 50, 10));
const body1 = b1.bodies[0]!;
const fnames = body1.faces.map((f) => f.name);
check(fnames.includes('ex1:end') && fnames.includes('ex1:start'), 'caps are named ex1:start / ex1:end');
check(['bottom', 'right', 'top', 'left'].every((s) => fnames.includes(`ex1:side:${s}`)), 'each side wall is named after its sketch line');
const corner = body1.edges.find((e) => near(e.mid, [100, 50, 5]))!;
check(!!corner?.faces && corner.faces.includes('ex1:side:right') && corner.faces.includes('ex1:side:top'), `the corner edge is named by its two walls (${corner?.faces?.join(' + ')})`);

// ---- 2. a fillet on that corner survives the width changing from 100 to 30
const named: EdgeRef = { point: corner.mid, dir: corner.dir, faces: corner.faces };
const legacy: EdgeRef = { point: corner.mid, dir: corner.dir };
const fillet = (ref: EdgeRef): Feature => ({ id: 'fl1', name: 'Fillet1', type: 'fillet', edges: [ref], radius: '5' });

const withNamed = buildDoc(r, doc(30, 50, 10, [fillet(structuredClone(named))]));
const cyl = withNamed.bodies[0]?.faces.find((f) => f.type === 'CYLINDRE');
check(!withNamed.errors.fl1, `named fillet builds after the width change (${withNamed.errors.fl1 ?? 'ok'})`);
check(!!cyl?.axis && near(cyl.axis.point.slice(0, 2), [25, 45]), `the fillet stays on the same corner, now at x=30 (axis at ${cyl?.axis?.point.slice(0, 2).map((v) => v.toFixed(2))})`);
check(!!cyl?.name?.startsWith('@C|'), `the fillet face gets a geometric name (${cyl?.name})`);

const withLegacy = buildDoc(r, doc(30, 50, 10, [fillet(structuredClone(legacy))]));
check(!!withLegacy.errors.fl1, `(control) the old position-only reference loses the edge: "${withLegacy.errors.fl1 ?? 'no error'}"`);

// ---- 3. a sketch on a named face follows the face when the depth changes, a boss on it lands on top
const top1 = body1.faces.find((f) => f.name === 'ex1:end')!;
const topRef: FaceRef = { point: top1.center, normal: top1.normal, name: top1.name };
const boss = (ref: FaceRef): Feature[] => [
  { id: 'sk2', name: 'Sketch2', type: 'sketch', plane: { kind: 'face', face: ref }, entities: [{ id: 'c', t: 'point', x: 0, y: 0 }, { id: 'ci', t: 'circle', c: 'c', r: 5 }], constraints: [] },
  { id: 'ex2', name: 'Boss-Extrude2', type: 'extrude', sketch: 'sk2', distance: '7', extent: 'one', mode: 'add' },
];
const deeper = buildDoc(r, doc(100, 50, 25, boss(structuredClone(topRef))));
const zTop = Math.max(...deeper.bodies.map((b) => b.bbox[1][2]));
check(!deeper.errors.sk2 && !deeper.errors.ex2 && Math.abs(zTop - 32) < 1e-3, `boss on the named top face follows the depth change 10 → 25 (top at z=${zTop.toFixed(2)})`);
check(deeper.bodies.length === 1, `Merge result: the boss touching the top face fuses into one body (${deeper.bodies.length} bodies)`);

// ---- 4. a hole edge keeps its name through a later cut (history names survive booleans)
const hole: Feature[] = [
  { id: 'sk3', name: 'Sketch3', type: 'sketch', plane: { kind: 'std', name: 'XY' }, entities: [{ id: 'hc', t: 'point', x: 20, y: 25 }, { id: 'hole', t: 'circle', c: 'hc', r: 4 }], constraints: [] },
  { id: 'ex3', name: 'Cut-Extrude1', type: 'extrude', sketch: 'sk3', distance: '10', extent: 'through', mode: 'cut' },
];
const holed = buildDoc(r, doc(100, 50, 10, hole));
const holeEdge = holed.bodies[0]!.edges.find((e) => e.circle && near(e.circle.center, [20, 25, 10]));
check(!!holeEdge?.faces && holeEdge.faces.includes('ex3:side:hole') && holeEdge.faces.includes('ex1:end'), `the hole's top edge is named ex3:side:hole + ex1:end (${holeEdge?.faces?.join(' + ')})`);
const holeFillet: Feature = { id: 'fl2', name: 'Fillet2', type: 'fillet', edges: [{ point: holeEdge!.mid, dir: holeEdge!.dir, faces: holeEdge!.faces }], radius: '1' };
// move the hole and make the plate thicker: the edge moves in X and Z, the name still finds it
const moved = structuredClone(hole);
((moved[0] as { entities: SkEntity[] }).entities[0] as { x: number }).x = 60;
const holed2 = buildDoc(r, doc(100, 50, 16, [...moved, holeFillet]));
const tor = holed2.bodies[0]?.faces.find((f) => f.type === 'TORUS');
check(!holed2.errors.fl2 && !!tor && near(tor.center.slice(0, 2), [60, 25], 0.5), `fillet on the hole edge follows the hole to x=60 and the top to z=16 (${holed2.errors.fl2 ?? 'ok'})`);

process.exit(summary());
