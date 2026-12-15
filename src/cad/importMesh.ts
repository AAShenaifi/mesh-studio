// Mesh-based CAD imports (3MF, OBJ) → a binary STL the kernel turns into a solid
// through replicad's importSTL. 3MF and OBJ are mesh formats by nature. STEP and
// BREP are exact B-rep imports, and IGES is converted to STEP, so none come here.
import JSZip from 'jszip';

type Tris = Float32Array; // flat triangle soup: 9 floats (3 verts * xyz) per triangle

/** Pack triangle soups into one binary STL (facet normals computed per triangle). */
export function trianglesToStl(meshes: Tris[]): Uint8Array {
  const total = meshes.reduce((n, m) => n + m.length / 9, 0);
  const buf = new ArrayBuffer(84 + total * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, total, true);
  let off = 84;
  for (const m of meshes) {
    for (let i = 0; i + 8 < m.length; i += 9) {
      const ax = m[i]!, ay = m[i + 1]!, az = m[i + 2]!;
      const bx = m[i + 3]!, by = m[i + 4]!, bz = m[i + 5]!;
      const cx = m[i + 6]!, cy = m[i + 7]!, cz = m[i + 8]!;
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      dv.setFloat32(off, nx, true); dv.setFloat32(off + 4, ny, true); dv.setFloat32(off + 8, nz, true);
      dv.setFloat32(off + 12, ax, true); dv.setFloat32(off + 16, ay, true); dv.setFloat32(off + 20, az, true);
      dv.setFloat32(off + 24, bx, true); dv.setFloat32(off + 28, by, true); dv.setFloat32(off + 32, bz, true);
      dv.setFloat32(off + 36, cx, true); dv.setFloat32(off + 40, cy, true); dv.setFloat32(off + 44, cz, true);
      off += 50; // 48 bytes of floats + 2-byte attribute (left 0)
    }
  }
  return new Uint8Array(buf);
}

// ---- OBJ ----------------------------------------------------------------

/** Parse an OBJ into a triangle soup (polygons fan-triangulated; normals/UVs ignored). */
export function parseObj(text: string): Tris {
  const vs: number[][] = [];
  const tris: number[] = [];
  const idx = (tok: string, n: number) => { const i = parseInt(tok, 10); return i < 0 ? n + i : i - 1; };
  for (const line of text.split(/\r?\n/)) {
    if (line[0] === 'v' && (line[1] === ' ' || line[1] === '\t')) {
      const p = line.slice(2).trim().split(/\s+/).map(Number);
      vs.push([p[0] ?? 0, p[1] ?? 0, p[2] ?? 0]);
    } else if (line[0] === 'f' && (line[1] === ' ' || line[1] === '\t')) {
      const face = line.slice(2).trim().split(/\s+/).map((t) => idx(t.split('/')[0]!, vs.length));
      for (let k = 1; k + 1 < face.length; k++) { // fan triangulation
        for (const vi of [face[0]!, face[k]!, face[k + 1]!]) {
          const v = vs[vi];
          if (v) tris.push(v[0]!, v[1]!, v[2]!);
        }
      }
    }
  }
  return new Float32Array(tris);
}

// ---- 3MF ----------------------------------------------------------------

const UNIT_MM: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

type Mat = Float64Array; // 4x4 row-major; point as row vector p' = p·M
const IDENT: Mat = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
function mul(a: Mat, b: Mat): Mat {
  const o = new Float64Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { let s = 0; for (let k = 0; k < 4; k++) s += a[r * 4 + k]! * b[k * 4 + c]!; o[r * 4 + c] = s; }
  return o;
}
/** 3MF transform string "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32" → 4x4. */
function parseTransform(s: string | null): Mat {
  if (!s) return IDENT;
  const v = s.trim().split(/\s+/).map(Number);
  if (v.length < 12 || v.some((n) => !Number.isFinite(n))) return IDENT;
  return new Float64Array([v[0]!, v[1]!, v[2]!, 0, v[3]!, v[4]!, v[5]!, 0, v[6]!, v[7]!, v[8]!, 0, v[9]!, v[10]!, v[11]!, 1]);
}
function xform(m: Mat, x: number, y: number, z: number): [number, number, number] {
  return [x * m[0]! + y * m[4]! + z * m[8]! + m[12]!, x * m[1]! + y * m[5]! + z * m[9]! + m[13]!, x * m[2]! + y * m[6]! + z * m[10]! + m[14]!];
}

interface Obj3mf { verts: [number, number, number][]; tris: [number, number, number][]; comps: { objectid: string; transform: string | null }[] }

/** Minimal 3MF model-XML reader (no DOM, so it works in a worker and in tests). Geometry lives entirely in attributes. */
function read3mfModel(text: string): { unit: string; objects: Map<string, Obj3mf>; items: { objectid: string; transform: string | null }[] } {
  const attrs = (s: string): Record<string, string> => {
    const m: Record<string, string> = {};
    for (const a of s.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) m[a[1]!] = a[2]!;
    return m;
  };
  const objects = new Map<string, Obj3mf>();
  const items: { objectid: string; transform: string | null }[] = [];
  let unit = 'millimeter';
  let cur: Obj3mf | null = null; // the object currently open
  let inBuild = false;
  for (const tag of text.matchAll(/<\/?([\w:]+)((?:\s+[\w:]+\s*=\s*"[^"]*")*)\s*(\/?)>/g)) {
    const name = tag[1]!.replace(/^.*:/, ''); // strip namespace prefix
    const closing = tag[0]!.startsWith('</');
    const a = closing ? {} : attrs(tag[2]!);
    if (name === 'model' && !closing) unit = (a.unit || 'millimeter').toLowerCase();
    else if (name === 'build') inBuild = !closing;
    else if (name === 'object') { if (closing) cur = null; else { cur = { verts: [], tris: [], comps: [] }; if (a.id) objects.set(a.id, cur); } }
    else if (name === 'vertex' && cur) cur.verts.push([+a.x!, +a.y!, +a.z!]);
    else if (name === 'triangle' && cur) cur.tris.push([+a.v1!, +a.v2!, +a.v3!]);
    else if (name === 'component' && cur) cur.comps.push({ objectid: a.objectid ?? '', transform: a.transform ?? null });
    else if (name === 'item' && inBuild) items.push({ objectid: a.objectid ?? '', transform: a.transform ?? null });
  }
  return { unit, objects, items };
}

/** Parse a 3MF (ZIP of XML) into one triangle soup in millimetres, honouring build-item and component transforms. */
export async function parse3mf(bytes: Uint8Array): Promise<Tris> {
  const zip = await JSZip.loadAsync(bytes);
  // the model part is normally 3D/3dmodel.model; fall back to the first *.model
  const entry = zip.file(/\.model$/i)[0] ?? zip.file('3D/3dmodel.model');
  if (!entry) throw new Error('3MF: no model part found inside the archive.');
  const { unit, objects, items } = read3mfModel(await entry.async('text'));
  const scale = UNIT_MM[unit] ?? 1;

  const out: number[] = [];
  const seen = new Set<string>(); // guard against cyclic component references
  const emit = (id: string, m: Mat) => {
    const obj = objects.get(id);
    if (!obj || seen.has(id)) return;
    seen.add(id);
    const verts = obj.verts.map((v) => xform(m, v[0] * scale, v[1] * scale, v[2] * scale));
    for (const [v1, v2, v3] of obj.tris) for (const vi of [v1, v2, v3]) { const p = verts[vi]; if (p) out.push(p[0], p[1], p[2]); }
    for (const c of obj.comps) emit(c.objectid, mul(parseTransform(c.transform), m));
    seen.delete(id);
  };

  if (items.length) for (const it of items) emit(it.objectid, parseTransform(it.transform));
  else for (const id of objects.keys()) emit(id, IDENT); // no build section: take every object as-is
  if (!out.length) throw new Error('3MF: the archive contains no mesh geometry.');
  return new Float32Array(out);
}

// ---- entry --------------------------------------------------------------

/** Mesh file (OBJ, 3MF) → binary STL bytes. Returns null for formats that are not mesh imports
 *  (STEP and BREP are exact B-rep imports; IGES is converted to STEP — none come through here). */
export async function meshFileToStl(ext: string, bytes: Uint8Array, text: string): Promise<Uint8Array | null> {
  const e = ext.toLowerCase();
  if (e === 'obj') return trianglesToStl([parseObj(text)]);
  if (e === '3mf') return trianglesToStl([await parse3mf(bytes)]);
  return null;
}
