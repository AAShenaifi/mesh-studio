// Studio mesh engine (src/studio/mesh/ops.ts) — pure operations on the Poly half-edge soup.
// These run without the geometry worker or OpenCascade.
import { primitive } from '../../src/studio/mesh/primitives';
import { isClosed, makePoly, nFaces, nVerts, triangulate, volume } from '../../src/studio/mesh/poly';
import { extrudeFaces, inset, mergeByDistance, recalcNormals, subdivide } from '../../src/studio/mesh/ops';
import { check, summary } from './harness';

const allFaces = (m: ReturnType<typeof primitive>) => {
  const s = new Set<number>();
  for (let i = 0; i < nFaces(m); i++) s.add(i);
  return s;
};

// A default cube: 8 verts, 6 quad faces, closed, positive (outward) volume.
const cube = primitive('cube');
check(nVerts(cube) === 8 && nFaces(cube) === 6, `cube: 8 verts / 6 faces (got ${nVerts(cube)} / ${nFaces(cube)})`);
check(isClosed(cube), 'cube is a closed solid');
const v0 = volume(cube);
check(v0 > 0, `cube volume is positive / outward (${v0.toFixed(2)})`);

// A quad cube triangulates to 12 triangles (what toSoup / the kernel see).
check(triangulate(cube).tris.length / 3 === 12, `cube triangulates to 12 tris (got ${triangulate(cube).tris.length / 3})`);

// Subdivide: each quad -> 4, and a linear subdivision of planar faces keeps the volume.
const sub = subdivide(cube, allFaces(cube), 0).mesh;
check(nFaces(sub) === 24, `subdivide all faces: 6 -> 24 (got ${nFaces(sub)})`);
check(Math.abs(volume(sub) - v0) < v0 * 0.01, `subdivide preserves volume (${volume(sub).toFixed(2)} vs ${v0.toFixed(2)})`);

// Recalculate normals: face count unchanged, volume stays positive (outward).
const rn = recalcNormals(cube, allFaces(cube), false).mesh;
check(nFaces(rn) === 6 && volume(rn) > 0, `recalcNormals keeps 6 faces, outward (${volume(rn).toFixed(2)})`);
// Flipping the faces makes the volume negative; recalc puts it right again.
const flipped = makePoly(cube.v, [...allFaces(cube)].map((f) => Array.from({ length: 4 }, (_, k) => cube.fv[cube.fo[f]! + (4 - 1 - k)]!)));
check(volume(flipped) < 0, `flipped cube has inward volume (${volume(flipped).toFixed(2)})`);
check(volume(recalcNormals(flipped, allFaces(flipped), false).mesh) > 0, 'recalcNormals repairs inside-out normals');

// Extrude one face: new geometry is added (the cap plus side walls), vertices grow.
const beforeF = nFaces(cube);
const ex = extrudeFaces(cube, new Set([0])).mesh;
check(nFaces(ex) > beforeF, `extrude one face adds faces (${beforeF} -> ${nFaces(ex)})`);
check(nVerts(ex) > nVerts(cube), `extrude adds vertices (${nVerts(cube)} -> ${nVerts(ex)})`);

// Inset one face: adds the inner face plus a ring of faces.
const ins = inset(cube, new Set([0]), 0.2, 0, false).mesh;
check(nFaces(ins) > beforeF, `inset one face adds faces (${beforeF} -> ${nFaces(ins)})`);

// Merge by distance: two triangles built from coincident vertices weld down to one set.
const dup = makePoly([0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 2, 0], [[0, 1, 2], [3, 4, 5]]);
const mg = mergeByDistance(dup, null, 1e-3);
check(mg.removed === 3 && nVerts(mg.mesh) === 3, `mergeByDistance welds 3 coincident verts (removed ${mg.removed}, left ${nVerts(mg.mesh)})`);
// Nothing to merge on a clean cube.
check(mergeByDistance(cube, null, 1e-3).removed === 0, 'mergeByDistance removes nothing from a clean cube');

process.exit(summary());
