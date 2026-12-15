// Mesh import parsers: OBJ and 3MF → triangles → binary STL. Pure, no OpenCascade.
import JSZip from 'jszip';
import { parseObj, parse3mf, trianglesToStl } from '../../src/cad/importMesh';
import { check, summary } from './harness';

// read a binary STL back: returns triangle count and all vertices
function readStl(stl: Uint8Array): { tris: number; verts: number[][] } {
  const dv = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const tris = dv.getUint32(80, true);
  const verts: number[][] = [];
  for (let t = 0; t < tris; t++) {
    const o = 84 + t * 50 + 12; // skip the normal
    for (let v = 0; v < 3; v++) verts.push([dv.getFloat32(o + v * 12, true), dv.getFloat32(o + v * 12 + 4, true), dv.getFloat32(o + v * 12 + 8, true)]);
  }
  return { tris, verts };
}

// ---------- OBJ: a quad (two triangles via fan) + negative indices ----------
{
  const obj = `
v 0 0 0
v 10 0 0
v 10 10 0
v 0 10 0
f 1 2 3 4
`;
  const tri = parseObj(obj);
  check(tri.length === 2 * 9, `OBJ quad fans into 2 triangles (${tri.length / 9})`);
  const stl = trianglesToStl([tri]);
  const back = readStl(stl);
  check(back.tris === 2, `STL round-trip keeps 2 triangles (${back.tris})`);
  // the four corners must all appear among the written vertices
  const has = (x: number, y: number) => back.verts.some((p) => Math.abs(p[0]! - x) < 1e-4 && Math.abs(p[1]! - y) < 1e-4);
  check(has(0, 0) && has(10, 0) && has(10, 10) && has(0, 10), `STL vertices cover the quad corners`);
}

// ---------- OBJ negative (relative) face indices ----------
{
  const obj = `v 0 0 0\nv 1 0 0\nv 0 1 0\nf -3 -2 -1\n`;
  const tri = parseObj(obj);
  check(tri.length === 9 && tri[3] === 1 && tri[7] === 1, `OBJ negative indices resolve (last vertex (${tri[6]},${tri[7]}))`);
}

// ---------- 3MF: one triangle, unit cm (→ x10), with a build-item translation ----------
{
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/>
          <vertex x="1" y="0" z="0"/>
          <vertex x="0" y="1" z="0"/>
        </vertices>
        <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></build>
</model>`;
  const zip = new JSZip();
  zip.file('3D/3dmodel.model', model);
  const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
  const tri = await parse3mf(bytes);
  check(tri.length === 9, `3MF yields 1 triangle (${tri.length / 9})`);
  // cm → mm scales by 10, then the item translates +5mm in x
  // vertex (1,0,0) cm → (10,0,0) mm → +5 → (15,0,0)
  check(Math.abs(tri[3]! - 15) < 1e-4 && Math.abs(tri[0]! - 5) < 1e-4, `3MF applies unit scale (cm→mm) and item transform (got x0=${tri[0]}, x1=${tri[3]})`);
}

// ---------- 3MF: a component instance (assembly) with its own transform ----------
{
  const model = `<?xml version="1.0"?>
<model unit="millimeter">
  <resources>
    <object id="1"><mesh>
      <vertices><vertex x="0" y="0" z="0"/><vertex x="2" y="0" z="0"/><vertex x="0" y="2" z="0"/></vertices>
      <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
    </mesh></object>
    <object id="2"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 0 100 0"/></components></object>
  </resources>
  <build><item objectid="2"/></build>
</model>`;
  const zip = new JSZip();
  zip.file('3D/3dmodel.model', model);
  const tri = await parse3mf(new Uint8Array(await zip.generateAsync({ type: 'uint8array' })));
  check(tri.length === 9 && Math.abs(tri[1]! - 100) < 1e-4, `3MF component transform places the part at y=100 (got y=${tri[1]})`);
}

summary();
