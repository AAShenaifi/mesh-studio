// Studio wall-thickness adapter (src/studio/printThickness.ts) — reuses the shared checkThickness
// on a Studio Poly mesh. Runs with three + three-mesh-bvh only (no worker, no React).
import { Matrix4 } from 'three';
import { primitive } from '../../src/studio/mesh/primitives';
import { polyThickness } from '../../src/studio/printThickness';
import { check, summary } from './harness';

// A solid 20 mm cube: the inward ray from any face reaches the opposite wall ~20 mm away.
const cube = primitive('cube');
const solid = polyThickness(cube, undefined, 2);
check(solid.checked === 12, `cube: 12 triangles checked (got ${solid.checked})`);
check(Number.isFinite(solid.min) && Math.abs(solid.min - 20) < 1, `solid cube thinnest wall ~20 mm (got ${solid.min.toFixed(2)})`);
check(solid.thin.length === 0, `solid cube has no walls under 2 mm (got ${solid.thin.length})`);
check(solid.thinPositions.length === 0, `solid cube overlay is empty (got ${solid.thinPositions.length} floats)`);

// Flatten the cube to a 20 × 20 × 1 mm slab: the broad faces are now 1 mm apart.
const slabMatrix = new Matrix4().makeScale(1, 1, 0.05).elements;
const slab = polyThickness(cube, slabMatrix, 2);
check(Math.abs(slab.min - 1) < 0.2, `slab thinnest wall ~1 mm (got ${slab.min.toFixed(2)})`);
check(slab.thin.length > 0, `slab flags thin walls at a 2 mm limit (got ${slab.thin.length})`);
check(slab.thinArea > 0, `slab reports a thin area (got ${slab.thinArea.toFixed(1)} mm²)`);

// Overlay positions: one world-space triangle (9 floats) per thin face, each a flat horizontal face.
check(slab.thinPositions.length === slab.thin.length * 9, `overlay carries every thin triangle (${slab.thinPositions.length} floats for ${slab.thin.length} tris)`);
let flat = true;
for (let t = 0; t < slab.thin.length; t++) {
  const z0 = slab.thinPositions[t * 9 + 2]!, z1 = slab.thinPositions[t * 9 + 5]!, z2 = slab.thinPositions[t * 9 + 8]!;
  if (Math.abs(z0 - z1) > 1e-4 || Math.abs(z0 - z2) > 1e-4) { flat = false; break; }
}
check(flat, 'each overlay triangle is a flat horizontal face (the 1 mm-apart broad faces)');

// Same slab, 0.5 mm limit: a 1 mm wall is thick enough, so nothing is flagged.
const slabOk = polyThickness(cube, slabMatrix, 0.5);
check(slabOk.thin.length === 0, `1 mm walls pass a 0.5 mm limit (flagged ${slabOk.thin.length})`);
check(Math.abs(slabOk.min - 1) < 0.2, `thinnest wall still ~1 mm regardless of limit (got ${slabOk.min.toFixed(2)})`);

process.exit(summary());
