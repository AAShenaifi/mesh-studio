// Mesh formats (OBJ, 3MF) -> binary STL -> a real sewn SOLID in the kernel.
import JSZip from 'jszip';
import { parseObj, parse3mf, trianglesToStl } from '../../src/cad/importMesh';
import { stlToSolid, brepToShape } from '../../src/cad/engine/meshSolid';
import { initOC, check, summary } from './harness';
import * as R from 'replicad';
await initOC();

// BREP imports as an EXACT B-rep (analytic faces), not a mesh.
{
  const oc = (R as unknown as { getOC(): { BRepToolsWrapper: { Write(s: unknown): string } } }).getOC();
  const brepText = oc.BRepToolsWrapper.Write((R.makeBaseBox(20, 20, 20) as unknown as { wrapped: unknown }).wrapped);
  const shape = brepToShape(brepText);
  const vol = (R as unknown as { measureVolume(s: unknown): number }).measureVolume(shape);
  const nf = (shape as unknown as { faces: unknown[] }).faces.length;
  check(Math.abs(vol - 8000) < 1 && nf === 6, `BREP imports EXACT: 6 analytic faces, volume 8000 (got ${nf} faces, ${vol.toFixed(1)})`);
}

// OBJ cube -> solid, volume 20^3 = 8000
{
  const obj = `v 0 0 0
v 20 0 0
v 20 20 0
v 0 20 0
v 0 0 20
v 20 0 20
v 20 20 20
v 0 20 20
f 1 4 3
f 1 3 2
f 5 6 7
f 5 7 8
f 1 2 6
f 1 6 5
f 2 3 7
f 2 7 6
f 3 4 8
f 3 8 7
f 4 1 5
f 4 5 8`;
  const shape = stlToSolid(trianglesToStl([parseObj(obj)]));
  const vol = (R as any).measureVolume(shape);
  check(Math.abs(vol - 8000) < 50, `OBJ cube imports as a solid, volume ~8000 (got ${vol.toFixed(1)})`);
}

// 3MF cube (unit mm) -> solid, same volume; proves the 3MF parse + sew chain
{
  const V = [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]];
  const F = [[0,3,2],[0,2,1],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
  const verts = V.map((v) => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`).join('');
  const tris = F.map((f) => `<triangle v1="${f[0]}" v2="${f[1]}" v3="${f[2]}"/>`).join('');
  const model = `<?xml version="1.0"?><model unit="millimeter"><resources><object id="1"><mesh><vertices>${verts}</vertices><triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const zip = new JSZip(); zip.file('3D/3dmodel.model', model);
  const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
  const tri = await parse3mf(bytes);
  check(tri.length === 12 * 9, `3MF cube parses to 12 triangles (${tri.length / 9})`);
  const shape = stlToSolid(trianglesToStl([tri]));
  const vol = (R as any).measureVolume(shape);
  check(Math.abs(vol - 8000) < 50, `3MF cube imports as a solid, volume ~8000 (got ${vol.toFixed(1)})`);
}
summary();
