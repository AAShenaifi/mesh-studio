// Multi-material beam interlocking: the interface cells computed by interlockBoxes() are
// cut out of one material's mesh and added to the other (manifold booleans), so the two
// volumes interleave across their boundary like Cura / Orca interlocking beams.
import type { Manifold as ManifoldT } from 'manifold-3d';
import { keep, registerOp, toManifold, wasm } from './kernelCore';
import { interlockBoxes, type InterlockParams } from '../slicer/extras/interlockGrid';

interface Args extends InterlockParams {
  a: Float32Array;
  b: Float32Array;
}

function soupOf(m: ManifoldT): Float32Array {
  const g = m.getMesh();
  const out = new Float32Array(g.numTri * 9);
  const P = g.vertProperties, np = g.numProp, T = g.triVerts;
  for (let t = 0; t < g.numTri; t++) for (let k = 0; k < 3; k++) {
    const v = T[t * 3 + k]!;
    out[t * 9 + k * 3] = P[v * np]!;
    out[t * 9 + k * 3 + 1] = P[v * np + 1]!;
    out[t * 9 + k * 3 + 2] = P[v * np + 2]!;
  }
  return out;
}

async function interlock(args: Args) {
  const { Manifold } = await wasm();
  const boxes = interlockBoxes(args.a, args.b, args);
  if (!boxes.flipped) return { a: args.a, b: args.b, zone: boxes.zone, flipped: 0, boxes: 0 };
  const faces = (n: number) => new Uint16Array(n / 9);
  const A = await toManifold({ positions: args.a, faceColors: faces(args.a.length) }, 'Material A');
  const B = await toManifold({ positions: args.b, faceColors: faces(args.b.length) }, 'Material B');
  const solid = (list: number[]): ManifoldT | null => {
    if (!list.length) return null;
    const parts: ManifoldT[] = [];
    for (let i = 0; i < list.length; i += 6) {
      const [x0, y0, z0, x1, y1, z1] = list.slice(i, i + 6) as [number, number, number, number, number, number];
      parts.push(keep(keep(Manifold.cube([x1 - x0, y1 - y0, z1 - z0])).translate([x0, y0, z0])));
    }
    // the runs never overlap, so they can be composed without a boolean union
    return keep(Manifold.compose(parts));
  };
  const toA = solid(boxes.toA), toB = solid(boxes.toB);
  // A gains the B cells that turn into A (only where B really is) and loses the cells that turn into B
  let a2: ManifoldT = A, b2: ManifoldT = B;
  if (toA) { a2 = keep(a2.add(keep(toA.intersect(B)))); b2 = keep(b2.subtract(toA)); }
  if (toB) { b2 = keep(b2.add(keep(toB.intersect(A)))); a2 = keep(a2.subtract(toB)); }
  return { a: soupOf(a2), b: soupOf(b2), zone: boxes.zone, flipped: boxes.flipped, boxes: (boxes.toA.length + boxes.toB.length) / 6, volumeA: a2.volume(), volumeB: b2.volume() };
}

registerOp('interlockBeams', interlock as never);
