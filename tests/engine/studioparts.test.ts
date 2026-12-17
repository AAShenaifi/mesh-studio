// Disconnected-part detection (src/studio/printParts.ts): every island except the largest, by the
// editor's shared-vertex connectivity. Pure — just Poly topology and a triangle soup.
import { makePoly } from '../../src/studio/mesh/poly';
import { separateParts } from '../../src/studio/printParts';
import { check, summary } from './harness';

// One triangle: a single island, nothing to highlight.
const one = makePoly([0, 0, 0, 1, 0, 0, 0, 1, 0], [[0, 1, 2]]);
const solo = separateParts(one, undefined);
check(solo.count === 0, `single island → nothing separate (got ${solo.count})`);
check(solo.positions.length === 0, `single island overlay is empty (got ${solo.positions.length})`);

// Two triangles sharing vertices 1 & 2: still one connected island.
const joined = makePoly([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], [[0, 1, 2], [1, 2, 3]]);
check(separateParts(joined, undefined).count === 0, 'triangles sharing a vertex are one island');

// Two disjoint triangles: the second (not in the larger-or-first island) is the separate part.
const twoIslands = makePoly([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 5, 1, 0], [[0, 1, 2], [3, 4, 5]]);
const split = separateParts(twoIslands, undefined);
check(split.count === 1, `two islands → one separate part (got ${split.count})`);
check(split.positions.length === 9, `one triangle highlighted (got ${split.positions.length} floats)`);
let farX = true;
for (let i = 0; i < split.positions.length; i += 3) if (split.positions[i]! < 4) { farX = false; break; }
check(farX, 'the highlighted triangle is the far island (x ≥ 5)');

// A 2-face island plus a lone face: the largest island is kept, only the lone face is separate.
const bigPlusLone = makePoly(
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 10, 0, 0, 11, 0, 0, 10, 1, 0],
  [[0, 1, 2], [1, 2, 3], [4, 5, 6]],
);
const lone = separateParts(bigPlusLone, undefined);
check(lone.count === 1, `main body is the 2-face island (got ${lone.count} separate)`);
check(lone.positions.length === 9, `only the lone face is highlighted (got ${lone.positions.length} floats)`);
let allFar = true;
for (let i = 0; i < lone.positions.length; i += 3) if (lone.positions[i]! < 9) { allFar = false; break; }
check(allFar, 'the highlighted face is the far lone triangle, not the main island');

process.exit(summary());
