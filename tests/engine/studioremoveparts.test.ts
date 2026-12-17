// Removing whole islands from a Studio mesh (src/studio/printParts.ts → removeParts / partCounts):
// "Keep largest part" and "Remove floating parts" from the Print Check panel. Checks the Poly rebuild
// (vertex remapping, faces, materials, UVs, seams) and the per-vertex / per-face data that follows it.
import { ek, ekA, ekB, makePoly, nFaces, nVerts, type Poly } from '../../src/studio/mesh/poly';
import { partCounts, removeParts } from '../../src/studio/printParts';
import type { ShapeKeyData } from '../../src/studio/rigTypes';
import { check, summary } from './harness';

/** Axis-aligned box of edge `s` with its min corner at (x, y, z): 8 verts, 6 quads (outward). */
function box(x: number, y: number, z: number, s: number): { v: number[]; f: number[][] } {
  const v: number[] = [];
  for (const [a, b, c] of [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]) v.push(x + a! * s, y + b! * s, z + c! * s);
  return { v, f: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]] };
}
/** Several boxes in one Poly (each its own island), face material = box index. */
function boxes(...bs: ReturnType<typeof box>[]): Poly {
  const v: number[] = [], f: number[][] = [], m: number[] = [];
  bs.forEach((b, i) => { const o = v.length / 3; v.push(...b.v); for (const face of b.f) { f.push(face.map((x) => x + o)); m.push(i); } });
  return makePoly(v, f, m);
}
const near = (a: number, b: number, eps = 1e-5) => Math.abs(a - b) <= eps;

// --- Keep largest part: a 20 mm box plus a 2 mm box far away ---------------------------------
const two = boxes(box(0, 0, 0, 20), box(50, 0, 0, 2));
check(nVerts(two) === 16 && nFaces(two) === 12, 'fixture: two boxes, 16 verts, 12 faces');
const kc = partCounts(two, undefined);
check(kc.separate === 1, `partCounts: one part beyond the main body (got ${kc.separate})`);
check(kc.floating === 0, `partCounts: the small box rests on the floor, not floating (got ${kc.floating})`);

// Per-vertex and per-face data, so we can see where every value ends up.
const groups = { g: Float32Array.from({ length: 16 }, (_, i) => i / 100) };
const keyData = Float32Array.from(two.v, (x) => x + 1000);
const shapeKeys: ShapeKeyData = { basisName: 'Basis', active: 0, keys: [{ id: 'k', name: 'Key 1', data: keyData, value: 0.5, min: 0, max: 1 } as ShapeKeyData['keys'][number]] };
const faceSets = Int32Array.from({ length: 12 }, (_, i) => 100 + i);
const uvMesh: Poly = { ...two, uv: Float32Array.from({ length: two.fv.length * 2 }, (_, i) => i), seams: [ek(0, 1), ek(8, 9), ek(3, 7)] };

const keep = removeParts({ mesh: uvMesh, groups, shapeKeys, faceSets }, undefined, 'others');
check(keep !== null && keep.removed === 1, `keep largest removes exactly one part (got ${keep?.removed})`);
const km = keep!.patch.mesh;
check(nVerts(km) === 8 && nFaces(km) === 6, `result is the big box alone: 8 verts, 6 faces (got ${nVerts(km)}, ${nFaces(km)})`);
let inBig = true;
for (let i = 0; i < km.v.length; i += 3) if (km.v[i]! > 20 + 1e-6) inBig = false;
check(inBig, 'every kept vertex belongs to the big box (x ≤ 20)');
let idxOk = true;
for (const x of km.fv) if (x >= nVerts(km)) idxOk = false;
check(idxOk, 'every face index points at a kept vertex');
check([...km.fm!].every((m) => m === 0), 'materials follow their faces (all from box 0)');
check(km.uv!.length === km.fv.length * 2 && near(km.uv![0]!, 0) && near(km.uv![km.uv!.length - 1]!, 47), 'per-corner UVs follow (first and last corner of box 0)');
check(km.seams!.length === 2 && km.seams!.every((k) => ekA(k) < 8 && ekB(k) < 8), `seams of removed edges dropped, kept ones remapped (got ${km.seams!.length})`);
const gk = keep!.patch.groups!.g!;
check(gk.length === 8 && near(gk[7]!, 0.07), 'vertex-group weights follow their vertices');
const kd = keep!.patch.shapeKeys!.keys[0]!.data;
check(kd.length === 24 && kd.every((x, i) => near(x, km.v[i]! + 1000)), 'shape-key positions follow their vertices');
check(keep!.patch.shapeKeys!.keys[0]!.value === 0.5 && keep!.patch.shapeKeys!.basisName === 'Basis', 'shape-key settings are kept');
check(keep!.patch.faceSets!.length === 6 && keep!.patch.faceSets![5] === 105, 'face sets follow their faces');
check('multires' in keep!.patch && keep!.patch.multires === undefined, 'multires is cleared (it depends on the old topology)');

// --- Remove floating parts: one part floats above the floor, one rests on it -------------------
const three = boxes(box(0, 0, 0, 20), box(30, 0, 30, 2), box(50, 0, 0, 2));
const fc = partCounts(three, undefined);
check(fc.separate === 2 && fc.floating === 1, `partCounts: 2 separate, 1 floating (got ${fc.separate}, ${fc.floating})`);
const fl = removeParts({ mesh: three }, undefined, 'floating');
check(fl !== null && fl.removed === 1, `remove floating removes only the floating part (got ${fl?.removed})`);
check(nVerts(fl!.patch.mesh) === 16 && nFaces(fl!.patch.mesh) === 12, 'the resting small part stays');
let noHigh = true;
for (let i = 2; i < fl!.patch.mesh.v.length; i += 3) if (fl!.patch.mesh.v[i]! > 20 + 1e-6) noHigh = false;
check(noHigh, 'nothing above the main body remains (the floating box at z 30 is gone)');
check(!('groups' in fl!.patch) && !('shapeKeys' in fl!.patch), 'no per-vertex data is invented when the object has none');

// The world matrix decides what floats: lift the whole object and nothing changes; the rule is relative.
const lifted = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 100, 1];
check(partCounts(three, lifted).floating === 1, 'floating is measured from the model floor, not from Z = 0');

// --- Loose vertices (in no face) are kept; nothing to do on a single island -----------------
const loose = makePoly([...box(0, 0, 0, 20).v, ...box(40, 0, 0, 2).v, 99, 99, 99], [...box(0, 0, 0, 20).f, ...box(0, 0, 0, 2).f.map((f) => f.map((x) => x + 8))]);
const lr = removeParts({ mesh: loose }, undefined, 'others');
check(lr !== null && nVerts(lr.patch.mesh) === 9, `a loose vertex survives the rebuild (got ${lr ? nVerts(lr.patch.mesh) : 'null'} verts)`);
check(removeParts({ mesh: boxes(box(0, 0, 0, 5)) }, undefined, 'others') === null, 'a single island → nothing to remove (null)');
check(removeParts({ mesh: boxes(box(0, 0, 0, 20), box(50, 0, 0, 2)) }, undefined, 'floating') === null, 'no floating part → nothing to remove (null)');

// --- The main body is the largest by area, not by face count ---------------------------------
// Island A: one big triangle (area 50). Island B: two tiny triangles (area 1 in total).
const byArea = makePoly([0, 0, 0, 10, 0, 0, 0, 10, 0, 20, 0, 0, 21, 0, 0, 20, 1, 0, 21, 1, 0], [[0, 1, 2], [3, 4, 5], [4, 6, 5]]);
const ba = removeParts({ mesh: byArea }, undefined, 'others');
check(ba !== null && nFaces(ba.patch.mesh) === 1 && near(ba.patch.mesh.v[3]!, 10), 'the big one-triangle island is kept over the two-triangle sliver');

// --- Regression: two equal parts, the FIRST one (lower indices) floating ---------------------
// Found in the live smoke test: with a size tie the floating island became the "main" one and
// "Remove floating parts" found nothing. Now a tie goes to the island resting lowest, and the
// floating rule never protects an island just for being largest.
const tie = boxes(box(0, 0, 60, 20), box(0, 0, 0, 20));
const tc = partCounts(tie, undefined);
check(tc.separate === 1 && tc.floating === 1, `equal parts, first one floating: 1 separate, 1 floating (got ${tc.separate}, ${tc.floating})`);
const tf = removeParts({ mesh: tie }, undefined, 'floating')!;
let tfLow = true;
for (let i = 2; i < tf.patch.mesh.v.length; i += 3) if (tf.patch.mesh.v[i]! > 20 + 1e-6) tfLow = false;
check(tf.removed === 1 && nVerts(tf.patch.mesh) === 8 && tfLow, 'remove floating drops the high part even though it came first');
const tk = removeParts({ mesh: tie }, undefined, 'others')!;
let tkLow = true;
for (let i = 2; i < tk.patch.mesh.v.length; i += 3) if (tk.patch.mesh.v[i]! > 20 + 1e-6) tkLow = false;
check(tk.removed === 1 && tkLow, 'keep largest, on a size tie, keeps the part resting on the floor');

process.exit(summary());
