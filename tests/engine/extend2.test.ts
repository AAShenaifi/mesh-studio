// Harder extend cases: curved surface, and a trimmed (non-rectangular) surface.
import { buildDoc } from '../../src/cad/engine/build';
import type { CadDoc, Feature, FaceRef, SkEntity } from '../../src/cad/types';
import { check, initOC, summary } from './harness';

const r = await initOC();

function biggestSurfFace(b: ReturnType<typeof buildDoc>): FaceRef {
  let best = (b.surfaces ?? [])[0]!.faces[0]!, ba = -Infinity;
  for (const s of b.surfaces ?? []) for (const fc of s.faces) if (fc.area > ba) { ba = fc.area; best = fc; }
  return { point: best.center, normal: best.normal, name: best.name };
}
const surfArea = (b: ReturnType<typeof buildDoc>) => (b.surfaces ?? []).reduce((a, s) => a + s.area, 0);
const zSpan = (b: ReturnType<typeof buildDoc>) => {
  const s = (b.surfaces ?? [])[0]!;
  return s.bbox[1][2]! - s.bbox[0][2]!;
};

// ---- Case B: cylindrical surface (offset the side face of a cylinder), extend along axis.
{
  const base: CadDoc = {
    id: 'cyl', name: 'cyl', units: 'mm', variables: [], material: 'pla', color: '#888',
    features: [{ id: 'cy', name: 'Cyl', type: 'primitive', shape: 'cylinder', a: '10', b: '20', c: '0', position: ['0', '0', '0'], mode: 'new' } as Feature],
  };
  let b = buildDoc(r, base);
  // side face: normal roughly horizontal (nz ~ 0), pick the biggest-area one
  let side = b.bodies[0]!.faces[0]!, ba = -Infinity;
  for (const fc of b.bodies[0]!.faces) { const horiz = 1 - Math.abs(fc.normal[2]!); if (fc.area * horiz > ba) { ba = fc.area * horiz; side = fc; } }
  const sideRef: FaceRef = { point: side.center, normal: side.normal, name: side.name };
  const withSurf: CadDoc = { ...base, features: [...base.features, { id: 'off', name: 'Off', type: 'offsetSurface', faces: [sideRef], distance: '2' } as Feature] };
  b = buildDoc(r, withSurf);
  check(!b.errors.off && (b.surfaces?.length ?? 0) === 1, `cyl: offset side -> surface (${b.errors.off ?? 'ok'})`);
  const zBefore = zSpan(b);
  const sf = biggestSurfFace(b);
  const withExt: CadDoc = { ...withSurf, features: [...withSurf.features, { id: 'ext', name: 'Ext', type: 'extendSurface', faces: [sf], distance: '5' } as Feature] };
  b = buildDoc(r, withExt);
  check(!b.errors.ext, `cyl: extend ran (${b.errors.ext ?? 'ok'})`);
  const zAfter = zSpan(b);
  console.log(`  cyl z-span ${zBefore.toFixed(1)} -> ${zAfter.toFixed(1)} (expect ~+10)`);
  check(Math.abs(zAfter - (zBefore + 10)) < 1.5, `cyl: axial length grew ~10mm (${zBefore.toFixed(1)} -> ${zAfter.toFixed(1)})`);
}

// ---- Case D: a TRIMMED (non-rectangular) planar surface. Make an L-shaped sketch, extrude to a solid,
// offset its top (L-shaped) face into a surface, then extend. The L outline should grow, area should
// increase modestly. If the code rebuilds from the raw plane UV, it produces a full rectangle (far too big).
{
  const L: SkEntity[] = [
    { id: 'a', t: 'point', x: 0, y: 0 }, { id: 'b', t: 'point', x: 40, y: 0 },
    { id: 'c', t: 'point', x: 40, y: 10 }, { id: 'd', t: 'point', x: 10, y: 10 },
    { id: 'e', t: 'point', x: 10, y: 40 }, { id: 'g', t: 'point', x: 0, y: 40 },
    { id: 'l1', t: 'line', a: 'a', b: 'b' }, { id: 'l2', t: 'line', a: 'b', b: 'c' },
    { id: 'l3', t: 'line', a: 'c', b: 'd' }, { id: 'l4', t: 'line', a: 'd', b: 'e' },
    { id: 'l5', t: 'line', a: 'e', b: 'g' }, { id: 'l6', t: 'line', a: 'g', b: 'a' },
  ];
  const base: CadDoc = {
    id: 'ltest', name: 'L', units: 'mm', variables: [], material: 'pla', color: '#888',
    features: [
      { id: 'sk', name: 'Sketch', type: 'sketch', plane: { kind: 'std', name: 'XY' }, entities: L, constraints: [] } as Feature,
      { id: 'ex', name: 'Extrude', type: 'extrude', sketch: 'sk', distance: '5', extent: 'one', mode: 'new' } as Feature,
    ],
  };
  let b = buildDoc(r, base);
  // top face (+Z) of the L solid; L area = 40*10 + 10*30 = 700
  let top = b.bodies[0]!.faces[0]!, bz = -Infinity;
  for (const fc of b.bodies[0]!.faces) if (fc.normal[2]! > bz) { bz = fc.normal[2]!; top = fc; }
  const topRef: FaceRef = { point: top.center, normal: top.normal, name: top.name };
  const withSurf: CadDoc = { ...base, features: [...base.features, { id: 'off', name: 'Off', type: 'offsetSurface', faces: [topRef], distance: '2' } as Feature] };
  b = buildDoc(r, withSurf);
  const areaBefore = surfArea(b);
  check(!b.errors.off && Math.abs(areaBefore - 700) < 5, `L: offset top -> surface area ~700 (got ${areaBefore.toFixed(0)})`);
  const sf = biggestSurfFace(b);
  const withExt: CadDoc = { ...withSurf, features: [...withSurf.features, { id: 'ext', name: 'Ext', type: 'extendSurface', faces: [sf], distance: '5' } as Feature] };
  b = buildDoc(r, withExt);
  check(!b.errors.ext, `L: extend ran (${b.errors.ext ?? 'ok'})`);
  const areaAfter = surfArea(b);
  // Honest extend of an L by 5mm all round grows area to roughly ~1200-1400 mm^2.
  // A raw-UV rebuild would give the full bounding rectangle (50x50 = 2500) -> WRONG.
  console.log(`  L area ${areaBefore.toFixed(0)} -> ${areaAfter.toFixed(0)} mm^2 (honest ~1200-1400; raw-rectangle bug ~2500)`);
  check(areaAfter > areaBefore && areaAfter < 1800, `L: stays L-shaped after extend (area ${areaAfter.toFixed(0)}, not a full ~2500 rectangle)`);
}

summary();
