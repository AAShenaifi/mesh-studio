// Studio files and the bridges to the Model tab and other programs.
import { Matrix4, Vector3, Mesh, MeshStandardMaterial, Color, Group, Float32BufferAttribute, type Object3D, type BufferGeometry } from 'three';
import { useAppStore } from '../store/useAppStore';
import { droppedToGrid, useSceneStore } from '../store/useSceneStore';
import { createObject } from '../scene/create';
import { paletteIndexFor } from '../scene/palette';
import { worldPositions } from '../scene/geometry';
import { saveBlob, safeName } from '../features/export/writers';
import { faceOf, facesOf, fromSoup, makePoly, matsOf, nFaces, toSoup, type Poly } from './mesh/poly';
import { trisToQuads } from './mesh/ops';
import { evaluatedMesh, renderGeometry } from './eval';
import { addObject, fail, isMesh, newMaterial, objectMatrix, say, saveHelpers, useStudio } from './store';
import { decorateMaterial } from './materialMaps';
import type { StudioDoc, StudioObject } from './types';
import { evalDoc } from './depsgraph';
import { morphTargets } from './shapekeys';

// ---------------------------------------------------------------- .mstudio files

const b64 = (a: ArrayBufferView) => {
  const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
};

// typed arrays inside object data (shape keys, multires, …) are stored as base64
const TYPED: Record<string, { new (b: ArrayBuffer): ArrayBufferView }> = { f32: Float32Array, u32: Uint32Array, i32: Int32Array, u16: Uint16Array, u8: Uint8Array };
const typedReplacer = (_k: string, v: unknown) => {
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
    const t = Object.entries(TYPED).find(([, C]) => v instanceof C)?.[0];
    if (t) return { __typed: t, b64: b64(v) };
  }
  return v;
};
const typedReviver = (_k: string, v: unknown) => {
  if (v && typeof v === 'object' && '__typed' in v && 'b64' in v) {
    const C = TYPED[(v as { __typed: string }).__typed];
    if (C) return new C(unb64((v as { b64: string }).b64));
  }
  return v;
};

export function serializeDoc(doc: StudioDoc): string {
  return JSON.stringify({
    format: 'mesh-studio-studio',
    version: 1,
    ...doc,
    objects: doc.objects.map((o) => ({
      ...o,
      mesh: { v: b64(o.mesh.v), fv: b64(o.mesh.fv), fo: b64(o.mesh.fo), fm: o.mesh.fm ? b64(o.mesh.fm) : null, uv: o.mesh.uv ? b64(o.mesh.uv) : null, seams: o.mesh.seams ?? null },
      groups: o.groups ? Object.fromEntries(Object.entries(o.groups).map(([k, w]) => [k, b64(w)])) : undefined,
    })),
  }, typedReplacer);
}

export function parseDoc(text: string): StudioDoc {
  const d = JSON.parse(text, typedReviver);
  if (d.format !== 'mesh-studio-studio') throw new Error('This is not a Mesh Studio scene file.');
  type Raw = Omit<StudioObject, 'mesh' | 'groups'> & { mesh: { v: string; fv: string; fo: string; fm: string | null; uv?: string | null; seams?: number[] | null }; groups?: Record<string, string> };
  const objects: StudioObject[] = d.objects.map((o: Raw) => {
    const mesh: Poly = { v: new Float32Array(unb64(o.mesh.v)), fv: new Uint32Array(unb64(o.mesh.fv)), fo: new Uint32Array(unb64(o.mesh.fo)) };
    if (o.mesh.fm) mesh.fm = new Uint16Array(unb64(o.mesh.fm));
    if (o.mesh.uv) mesh.uv = new Float32Array(unb64(o.mesh.uv));
    if (o.mesh.seams) mesh.seams = o.mesh.seams;
    const groups = o.groups ? Object.fromEntries(Object.entries(o.groups).map(([k, w]) => [k, new Float32Array(unb64(w))])) : undefined;
    return { ...o, mesh, groups } as StudioObject;
  });
  return { id: d.id, name: d.name, objects, materials: d.materials, cursor: d.cursor ?? [0, 0, 0], world: d.world, render: d.render, activeCamera: d.activeCamera, timeline: d.timeline, textures: d.textures ?? [], ...(d.physicsWorld ? { physicsWorld: d.physicsWorld } : {}), ...(d.actions ? { actions: d.actions } : {}), ...(d.markers ? { markers: d.markers } : {}), ...(d.poseLib ? { poseLib: d.poseLib } : {}), ...(d.collections ? { collections: d.collections } : {}), ...(d.renderExt ? { renderExt: d.renderExt } : {}), ...(d.fonts ? { fonts: d.fonts } : {}), ...(d.iesProfiles ? { iesProfiles: d.iesProfiles } : {}), ...(d.geoTrees ? { geoTrees: d.geoTrees } : {}), ...(d.compositor ? { compositor: d.compositor } : {}), ...(d.sequencer ? { sequencer: d.sequencer } : {}) };
}
saveHelpers.serializeDoc = serializeDoc;
saveHelpers.parseDoc = parseDoc;

export async function saveScene() {
  const s = useStudio.getState();
  if ((await saveBlob(`${safeName(s.doc.name || 'scene')}.mstudio`, serializeDoc(s.doc), 'application/json')).status === 'saved') say('Scene saved');
}

export async function openScene(file: File) {
  try {
    const doc = parseDoc(await file.text());
    useStudio.setState({ doc, past: [], future: [], selected: [], active: doc.objects[0]?.id ?? null, mode: 'object', lastOp: null });
    say(`Opened ${file.name}`);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}

// ---------------------------------------------------------------- Model tab bridge

/** Brings the Model tab's selected objects (or all) into the Studio as editable meshes. */
export function importFromModel(): number {
  const scene = useSceneStore.getState();
  const objs = scene.selectedIds.length ? scene.objects.filter((o) => scene.selectedIds.includes(o.id)) : scene.objects;
  if (!objs.length) { fail('The Model tab is empty.'); return 0; }
  for (const o of objs) {
    const soup = worldPositions(o);
    let mesh = fromSoup(soup, 1e-4);
    mesh = trisToQuads(mesh, new Set(Array.from({ length: nFaces(mesh) }, (_, i) => i)), 1).mesh;
    // dominant colour → material
    const counts = new Map<number, number>();
    for (const c of o.faceColors) counts.set(c, (counts.get(c) ?? 0) + 1);
    const dom = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
    const hex = scene.palette[dom] ?? '#b9b4c8';
    const st = useStudio.getState();
    let mat = st.doc.materials.find((m) => m.color.toLowerCase() === hex.toLowerCase());
    if (!mat) {
      mat = newMaterial(o.name, hex);
      useStudio.setState({ doc: { ...st.doc, materials: [...st.doc.materials, mat] } });
    }
    // origin at the bottom centre
    const v = mesh.v.slice();
    let minZ = Infinity, cx = 0, cy = 0;
    for (let i = 0; i < v.length; i += 3) { cx += v[i]!; cy += v[i + 1]!; minZ = Math.min(minZ, v[i + 2]!); }
    cx /= v.length / 3; cy /= v.length / 3;
    for (let i = 0; i < v.length; i += 3) { v[i] = v[i]! - cx; v[i + 1] = v[i + 1]! - cy; v[i + 2] = v[i + 2]! - minZ; }
    addObject(o.name, { ...mesh, v }, [cx, cy, minZ], { materials: [mat.id], smooth: false });
  }
  say(`Imported ${objs.length} object${objs.length === 1 ? '' : 's'} from the Model tab`);
  return objs.length;
}

/** Sends the selected (or all visible) Studio objects, with modifiers applied, to the Model tab. */
export async function sendToModel(then: 'model' | 'slice' = 'model') {
  const s0 = useStudio.getState();
  const s = { ...s0, doc: evalDoc(s0.doc) };
  const objs = (s.selected.length ? s.doc.objects.filter((o) => s.selected.includes(o.id)) : s.doc.objects.filter((o) => o.visible && !o.renderHide)).filter((o) => isMesh(o) && !o.lattice);
  if (!objs.length) return fail('Nothing to send: select mesh objects.');
  const scene = useSceneStore.getState();
  const palette = [...scene.palette];
  const added = [];
  for (const o of objs) {
    const em = await evaluatedMesh(o, s.doc);
    if (!nFaces(em)) continue;
    const soup = toSoup(em, objectMatrix(o).elements);
    // colour per triangle from the face's material slot
    const tris = soup.length / 9;
    const fc = new Uint16Array(tris);
    const per = materialColors(o, s.doc).map((hex) => paletteIndexFor(palette, hex));
    if (em.fm && per.length > 1) {
      let t = 0;
      const fm = matsOf(em);
      for (let f = 0; f < nFaces(em); f++) {
        const n = faceOf(em, f).length - 2;
        for (let k = 0; k < n && t < tris; k++) fc[t++] = per[fm[f]!] ?? per[0]!;
      }
    } else fc.fill(per[0] ?? 0);
    added.push(droppedToGrid(createObject(o.name, soup, fc, { kind: 'tool', fileName: `${o.name}.mstudio` }, 'keep')));
  }
  if (palette.length !== scene.palette.length) useSceneStore.setState({ palette });
  scene.addObjects(`Add ${added.length} from Studio`, added);
  useAppStore.getState().setReady(`${added.length} object${added.length === 1 ? '' : 's'} sent from Studio`);
  useAppStore.getState().setWorkspace(then);
}

function materialColors(o: StudioObject, doc: StudioDoc): string[] {
  return (o.materials.length ? o.materials : ['']).map((id) => doc.materials.find((m) => m.id === id)?.color ?? '#b9b4c8');
}

// ---------------------------------------------------------------- export

async function exportTargets() {
  const s0 = useStudio.getState();
  const s = { ...s0, doc: evalDoc(s0.doc) };
  const objs = (s.selected.length ? s.doc.objects.filter((o) => s.selected.includes(o.id)) : s.doc.objects.filter((o) => o.visible && !o.renderHide)).filter((o) => isMesh(o) && !o.lattice);
  const out: Array<{ o: StudioObject; mesh: Poly }> = [];
  for (const o of objs) out.push({ o, mesh: await evaluatedMesh(o, s.doc) });
  return out;
}

/** OBJ keeps quads and n-gons (good for other modelling programs). */
export async function exportObj() {
  const items = await exportTargets();
  if (!items.length) return fail('Nothing to export.');
  const doc = useStudio.getState().doc;
  const lines: string[] = ['# Mesh Studio', 'mtllib scene.mtl'];
  const mtl: string[] = [];
  const usedMats = new Set<string>();
  let off = 1;
  for (const { o, mesh } of items) {
    lines.push(`o ${o.name.replace(/\s+/g, '_')}`);
    const M = objectMatrix(o).elements;
    for (let i = 0; i < mesh.v.length; i += 3) {
      const x = mesh.v[i]!, y = mesh.v[i + 1]!, z = mesh.v[i + 2]!;
      lines.push(`v ${(M[0]! * x + M[4]! * y + M[8]! * z + M[12]!).toFixed(5)} ${(M[1]! * x + M[5]! * y + M[9]! * z + M[13]!).toFixed(5)} ${(M[2]! * x + M[6]! * y + M[10]! * z + M[14]!).toFixed(5)}`);
    }
    const fm = matsOf(mesh);
    let cur = -1;
    facesOf(mesh).forEach((f, i) => {
      if (fm[i] !== cur) {
        cur = fm[i]!;
        const mat = doc.materials.find((m) => m.id === (o.materials[cur] ?? o.materials[0]));
        if (mat) { lines.push(`usemtl ${mat.name.replace(/\s+/g, '_')}`); usedMats.add(mat.id); }
      }
      lines.push(`f ${f.map((v) => v + off).join(' ')}`);
    });
    off += mesh.v.length / 3;
  }
  for (const id of usedMats) {
    const m = doc.materials.find((x) => x.id === id)!;
    const c = new Color(m.color);
    mtl.push(`newmtl ${m.name.replace(/\s+/g, '_')}`, `Kd ${c.r.toFixed(4)} ${c.g.toFixed(4)} ${c.b.toFixed(4)}`, `Ns ${((1 - m.roughness) * 1000).toFixed(0)}`, `d ${m.opacity}`, '');
  }
  if ((await saveBlob(`${safeName(doc.name || 'scene')}.obj`, lines.join('\n'), 'text/plain')).status !== 'saved') return;
  if (mtl.length) await saveBlob('scene.mtl', mtl.join('\n'), 'text/plain');
}

export async function exportStl() {
  const items = await exportTargets();
  if (!items.length) return fail('Nothing to export.');
  const soups = items.map(({ o, mesh }) => toSoup(mesh, objectMatrix(o).elements));
  const n = soups.reduce((a, s) => a + s.length / 9, 0);
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  for (const s of soups) {
    for (let t = 0; t < s.length / 9; t++) {
      const p = s.subarray(t * 9, t * 9 + 9);
      const ux = p[3]! - p[0]!, uy = p[4]! - p[1]!, uz = p[5]! - p[2]!, vx = p[6]! - p[0]!, vy = p[7]! - p[1]!, vz = p[8]! - p[2]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true);
      for (let k = 0; k < 9; k++) dv.setFloat32(o + 12 + k * 4, p[k]!, true);
      o += 50;
    }
  }
  saveBlob(`${safeName(useStudio.getState().doc.name || 'scene')}.stl`, buf, 'model/stl');
}

/** glTF binary with materials (for game engines, web, Blender). */
/** glTF binary with materials and shape keys as morph targets (for game engines, web, Blender). */
export async function buildGlb(): Promise<ArrayBuffer | null> {
  const items = await exportTargets();
  if (!items.length) return null;
  const doc = useStudio.getState().doc;
  const group = new Group();
  for (const { o, mesh } of items) {
    // shape keys → morph targets (base = Basis through the modifiers, one target per key)
    const raw = doc.objects.find((x) => x.id === o.id);
    const morph = raw?.shapeKeys?.keys.length ? await morphTargets(raw, doc) : null;
    const rg = renderGeometry(morph ? morph.base : mesh, o.smooth, o.autoSmooth, Math.max(1, o.materials.length));
    const mats = (o.materials.length ? o.materials : ['']).map((id) => {
      const m = doc.materials.find((x) => x.id === id) ?? doc.materials[0];
      const mat = new MeshStandardMaterial({ name: m?.name, color: new Color(m?.color ?? '#b9b4c8'), metalness: m?.metalness ?? 0, roughness: m?.roughness ?? 0.5, emissive: new Color(m?.emissive ?? '#000'), emissiveIntensity: m?.emissiveStrength ?? 0, transparent: (m?.opacity ?? 1) < 1, opacity: m?.opacity ?? 1 });
      decorateMaterial(mat, m, doc.textures);
      return mat;
    });
    const node = new Mesh(rg.geometry, mats.length === 1 ? mats[0] : mats);
    if (morph) {
      const base = rg.geometry.getAttribute('position').array as Float32Array;
      const targets = [];
      const dict: Record<string, number> = {};
      const weights: number[] = [];
      for (const t of morph.targets) {
        const tg = renderGeometry(t.mesh, o.smooth, o.autoSmooth, Math.max(1, o.materials.length));
        const p = tg.geometry.getAttribute('position').array as Float32Array;
        if (p.length !== base.length) { tg.geometry.dispose(); continue; }
        const d = new Float32Array(p.length);
        for (let i = 0; i < d.length; i++) d[i] = p[i]! - base[i]!;
        tg.geometry.dispose();
        const attr = new Float32BufferAttribute(d, 3);
        attr.name = t.name;
        dict[t.name] = targets.length;
        targets.push(attr);
        weights.push(t.weight);
      }
      if (targets.length) {
        rg.geometry.morphAttributes.position = targets;
        rg.geometry.morphTargetsRelative = true;
        node.updateMorphTargets();
        node.morphTargetDictionary = dict;
        node.morphTargetInfluences = weights;
      }
    }
    node.name = o.name;
    node.position.set(...o.position);
    node.rotation.set(...o.rotation);
    node.scale.set(...o.scale);
    group.add(node);
  }
  // glTF is Y-up in metres; Mesh Studio is Z-up in millimetres
  group.rotation.x = -Math.PI / 2;
  group.scale.setScalar(0.001);
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  return (await new GLTFExporter().parseAsync(group, { binary: true })) as ArrayBuffer;
}

export async function exportGlb() {
  const data = await buildGlb();
  if (!data) return fail('Nothing to export.');
  saveBlob(`${safeName(useStudio.getState().doc.name || 'scene')}.glb`, data, 'model/gltf-binary');
}

// ---------------------------------------------------------------- import

/** OBJ parser that keeps quads and n-gons (three's OBJLoader triangulates). */
export function parseObjPolys(text: string): Array<{ name: string; mesh: Poly }> {
  const verts: number[] = [];
  const groups: Array<{ name: string; faces: number[][] }> = [];
  let cur = { name: 'Object', faces: [] as number[][] };
  groups.push(cur);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const t = line.split(/\s+/);
    if (t[0] === 'v') verts.push(+t[1]!, +t[2]!, +t[3]!);
    else if (t[0] === 'o' || t[0] === 'g') {
      if (cur.faces.length) { cur = { name: t.slice(1).join(' ') || 'Object', faces: [] }; groups.push(cur); }
      else cur.name = t.slice(1).join(' ') || cur.name;
    } else if (t[0] === 'f') {
      const f = t.slice(1).map((x) => {
        const i = parseInt(x.split('/')[0]!, 10);
        return i < 0 ? verts.length / 3 + i : i - 1;
      });
      if (f.length >= 3) cur.faces.push(f);
    }
  }
  return groups.filter((g) => g.faces.length).map((g) => {
    const used = new Map<number, number>();
    const v: number[] = [];
    const faces = g.faces.map((f) => f.map((i) => {
      let k = used.get(i);
      if (k === undefined) { k = v.length / 3; used.set(i, k); v.push(verts[i * 3]!, verts[i * 3 + 1]!, verts[i * 3 + 2]!); }
      return k;
    }));
    return { name: g.name, mesh: makePoly(v, faces) };
  });
}

function soupOfObject(root: Object3D): Float32Array {
  const parts: Float32Array[] = [];
  root.updateMatrixWorld(true);
  root.traverse((n) => {
    if (!(n instanceof Mesh)) return;
    const g = n.geometry as BufferGeometry;
    const geo = g.index ? g.toNonIndexed() : g;
    const p = geo.getAttribute('position');
    const out = new Float32Array(p.count * 3);
    const e = n.matrixWorld.elements;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      out[i * 3] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
      out[i * 3 + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
      out[i * 3 + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
    }
    parts.push(out);
  });
  const n = parts.reduce((a, p) => a + p.length, 0);
  const all = new Float32Array(n);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return all;
}

/** FBX, Collada and USD scenes: every mesh becomes an object with its materials' colours. */
async function importScene(file: File, ext: string, base: string): Promise<number> {
  let root: Object3D, unit = 10;
  if (ext === 'fbx' || ext === 'dae') {
    const { READERS } = await import('../features/formats/moreFormats');
    root = (await READERS[ext]!(file))[0];
    // Collada says what its unit is (the loader makes metres of it), FBX counts in centimetres
    if (ext === 'dae') { root.updateMatrixWorld(true); unit = 1000; }
  } else {
    const { USDLoader } = await import('three/addons/loaders/USDLoader.js');
    const buf = await file.arrayBuffer();
    const isText = new TextDecoder().decode(buf.slice(0, 5)) === '#usda';
    root = new USDLoader().parse(isText ? new TextDecoder().decode(buf) : buf);
    unit = 1000;
  }
  const up = new Matrix4().makeRotationX(Math.PI / 2).multiply(new Matrix4().makeScale(unit, unit, unit));
  root.updateMatrixWorld(true);
  const found: Array<{ name: string; mesh: Poly; colors: Array<{ name: string; hex: string }> }> = [];
  root.traverse((n) => {
    if (!(n instanceof Mesh)) return;
    const src = n.geometry as BufferGeometry;
    const geo = src.index ? src.toNonIndexed() : src;
    const p = geo.getAttribute('position');
    if (!p || p.count < 3) return;
    const M = up.clone().multiply(n.matrixWorld), v = new Vector3(), out = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); if ((n as { isSkinnedMesh?: boolean }).isSkinnedMesh) (n as unknown as { applyBoneTransform(i: number, v: Vector3): Vector3 }).applyBoneTransform(src.index ? src.index.getX(i) : i, v); v.applyMatrix4(M); out.set([v.x, v.y, v.z], i * 3); }
    if (M.determinant() < 0) for (let i = 0; i + 8 < out.length; i += 9) for (let k = 0; k < 3; k++) { const t = out[i + 3 + k]!; out[i + 3 + k] = out[i + 6 + k]!; out[i + 6 + k] = t; }
    const mats = Array.isArray(n.material) ? n.material : [n.material];
    const pick = new Uint16Array(p.count / 3);
    for (const g of geo.groups) for (let t = Math.floor(g.start / 3); t < Math.min(pick.length, (g.start + g.count) / 3); t++) pick[t] = Math.min(mats.length - 1, g.materialIndex ?? 0);
    let mesh = fromSoup(out, 1e-4);
    if (mats.length > 1 && nFaces(mesh) === pick.length) mesh = { ...mesh, fm: pick };
    if (!nFaces(mesh)) return;
    const quads = trisToQuads(mesh, new Set(Array.from({ length: nFaces(mesh) }, (_, i) => i)), 1).mesh;
    found.push({ name: n.name || base, mesh: quads, colors: mats.map((m, i) => ({ name: m?.name || `${n.name || base} ${i + 1}`, hex: `#${((m as { color?: Color } | undefined)?.color ?? new Color('#b9b4c8')).getHexString()}` })) });
  });
  if (!found.length) throw new Error(`${file.name} has no meshes.`);
  if (found.length > 2000) throw new Error(`${file.name} has ${found.length} meshes. Open it in the Model tab.`);
  const ids: string[] = [];
  for (const f of found) {
    const st = useStudio.getState(), add: typeof st.doc.materials = [];
    const mats = f.colors.map((c) => { let m = [...st.doc.materials, ...add].find((x) => x.name === c.name && x.color === c.hex); if (!m) { m = newMaterial(c.name, c.hex); add.push(m); } return m.id; });
    if (add.length) useStudio.setState({ doc: { ...st.doc, materials: [...st.doc.materials, ...add] } });
    ids.push(addObject(f.name, f.mesh, [0, 0, 0], { materials: mats, smooth: false }).id);
  }
  useStudio.setState({ selected: ids, active: ids[0] ?? null });
  return 1;
}

export async function importFiles(files: File[]) {
  let count = 0;
  for (const file of files) {
    const ext = file.name.toLowerCase().split('.').pop() ?? '';
    const base = file.name.replace(/\.[^.]+$/, '');
    try {
      if (ext === 'mstudio') { await openScene(file); count++; continue; }
      if (ext === 'obj') {
        for (const part of parseObjPolys(await file.text())) { addObject(part.name || base, part.mesh, [0, 0, 0]); count++; }
        continue;
      }
      if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) { const { addRefImage } = await import('./extras'); await addRefImage(file); count++; continue; }
      if (ext === 'bvh') { const { importBvh } = await import('./rigPresets'); importBvh(await file.text(), base); count++; continue; }
      if (['fbx', 'dae', 'usdz', 'usda', 'usdc', 'usd'].includes(ext)) { count += await importScene(file, ext, base); continue; }
      const { parseStl, parseGltf } = await import('../loaders/parsers');
      const buf = await file.arrayBuffer();
      let root: Object3D | null = null;
      if (ext === 'stl') root = parseStl(buf);
      else if (ext === 'glb' || ext === 'gltf') {
        root = await parseGltf(buf, []);
        // glTF is Y-up metres
        const g = new Group();
        g.add(root);
        g.rotation.x = Math.PI / 2;
        g.scale.setScalar(1000);
        root = g;
      } else throw new Error(`${file.name}: open .obj, .stl, .glb / .gltf, .fbx, .dae, .usd, .bvh, pictures or .mstudio files here (other formats: open them in the Model tab, then use "From Model").`);
      let mesh = fromSoup(soupOfObject(root), 1e-4);
      mesh = trisToQuads(mesh, new Set(Array.from({ length: nFaces(mesh) }, (_, i) => i)), 1).mesh;
      addObject(base, mesh, [0, 0, 0]);
      count++;
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }
  if (count) say(`Imported ${count} file${count === 1 ? '' : 's'}`);
}

