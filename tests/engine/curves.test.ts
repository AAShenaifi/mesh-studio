// True ellipse & spline sketch entities must feed OpenCascade as EXACT curves, not faceted polylines.
import { buildDoc } from '../../src/cad/engine/build';
import type { CadDoc, Constraint, Feature, SkEntity } from '../../src/cad/types';
import { check, initOC, summary } from './harness';

const r = await initOC();

function doc(entities: SkEntity[], extra: Partial<Feature> = {}, constraints: Constraint[] = []): CadDoc {
  return {
    id: 'c', name: 'c', units: 'mm', variables: [], material: 'pla', color: '#888',
    features: [
      { id: 'sk', name: 'Sketch', type: 'sketch', plane: { kind: 'std', name: 'XY' }, entities, constraints } as Feature,
      { id: 'ex', name: 'Extrude', type: 'extrude', sketch: 'sk', distance: '5', extent: 'one', mode: 'new', ...extra } as Feature,
    ],
  };
}

// ---------- Ellipse: rx=20, ry=10 ----------
{
  const ents: SkEntity[] = [
    { id: 'ec', t: 'point', x: 0, y: 0 },
    { id: 'el', t: 'ellipse', c: 'ec', rx: 20, ry: 10, rot: 0 },
  ];
  const b = buildDoc(r, doc(ents));
  check(!b.errors.ex && b.bodies.length === 1, `ellipse extrudes to a solid (${b.errors.ex ?? 'ok'})`);
  const faces = b.bodies[0]!.faces;
  console.log(`  ellipse solid faces = ${faces.length} (exact: ~3; faceted 64-gon: ~66)`);
  check(faces.length <= 8, `ellipse side is a smooth face, not many facets (${faces.length} faces)`);
  const flat = faces.filter((f) => f.type === 'PLANE');
  const top = flat.sort((a, c) => c.area - a.area)[0]!;
  const want = Math.PI * 20 * 10; // 628.319
  console.log(`  ellipse end-face area = ${top.area.toFixed(3)} mm^2 (exact pi*rx*ry = ${want.toFixed(3)})`);
  check(Math.abs(top.area - want) < 0.5, `ellipse end-face area is exact (${top.area.toFixed(2)} vs ${want.toFixed(2)})`);
}

// ---------- Closed spline through 4 points (a rounded blob) ----------
{
  const ents: SkEntity[] = [
    { id: 'q1', t: 'point', x: 20, y: 0 }, { id: 'q2', t: 'point', x: 0, y: 14 },
    { id: 'q3', t: 'point', x: -20, y: 0 }, { id: 'q4', t: 'point', x: 0, y: -14 },
    { id: 'sp', t: 'spline', pts: ['q1', 'q2', 'q3', 'q4'], closed: true },
  ];
  const b = buildDoc(r, doc(ents));
  check(!b.errors.ex && b.bodies.length === 1, `closed spline extrudes to a solid (${b.errors.ex ?? 'ok'})`);
  const faces = b.bodies[0]!.faces;
  console.log(`  spline solid faces = ${faces.length} (exact smooth: few; faceted: ~100)`);
  check(faces.length <= 12, `spline side is smooth, not many facets (${faces.length} faces)`);
  // the profile passes through x=+-20, y=+-14 -> the solid bbox should match closely
  const [lo, hi] = b.bodies[0]!.bbox;
  console.log(`  spline bbox x ${lo[0]!.toFixed(1)}..${hi[0]!.toFixed(1)}, y ${lo[1]!.toFixed(1)}..${hi[1]!.toFixed(1)}`);
  check(Math.abs(hi[0]! - 20) < 0.5 && Math.abs(hi[1]! - 14) < 1.0, `spline passes through its points (x~20, y~14)`);
}

// ---------- Dimension-driven ellipse: axes start wrong, constraints drive them, kernel sees the driven size ----------
{
  const ents: SkEntity[] = [
    { id: 'ec', t: 'point', x: 0, y: 0 },
    { id: 'el', t: 'ellipse', c: 'ec', rx: 12, ry: 7, rot: 0 }, // deliberately off
  ];
  const cons: Constraint[] = [
    { id: 'fx', type: 'fix', refs: ['ec'] },
    { id: 'ka', type: 'majorRadius', refs: ['el'], value: '30' },
    { id: 'kb', type: 'minorRadius', refs: ['el'], value: '10' },
  ];
  const b = buildDoc(r, doc(ents, {}, cons));
  check(!b.errors.ex && b.bodies.length === 1, `constrained ellipse extrudes to a solid (${b.errors.ex ?? 'ok'})`);
  const flat = b.bodies[0]!.faces.filter((f) => f.type === 'PLANE');
  const top = flat.sort((a, c) => c.area - a.area)[0]!;
  const want = Math.PI * 30 * 10; // 942.478 — the DRIVEN size, not the 12x7 the entity started at
  console.log(`  driven ellipse end-face area = ${top.area.toFixed(3)} mm^2 (pi*30*10 = ${want.toFixed(3)}; the un-driven 12x7 would be ${(Math.PI * 12 * 7).toFixed(1)})`);
  check(Math.abs(top.area - want) < 0.5, `dimensions drove the ellipse the kernel built (${top.area.toFixed(2)} vs ${want.toFixed(2)})`);
}

summary();
