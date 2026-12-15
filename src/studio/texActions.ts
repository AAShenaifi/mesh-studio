// UV and texture commands (with undo): unwrapping, seams, UV transforms, textures and material maps.
import { saveBlob, safeName } from '../features/export/writers';
import { selEdges, selFaces } from './mesh/select';
import { pack, seamsFromIslands, setSeams, transformUV, unwrap, type UnwrapMethod, type UnwrapOpts } from './mesh/uv';
import { activeObject, fail, isMesh, say, sid, useStudio, withObject } from './store';
import { canvasOf, newTextureData, snapshot } from './textures';
import type { StudioTexture } from './types';

const facesForOp = () => {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!o) return null;
  if (s.mode === 'edit') {
    const f = [...selFaces(o.mesh, s.sel, s.selectMode)];
    return f.length ? f : null;
  }
  return undefined;
};

/** Unwraps the active mesh (Edit mode: the selected faces). */
export function unwrapActive(method: UnwrapMethod, opts: UnwrapOpts = {}) {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!isMesh(o)) return fail('Select a mesh to unwrap.');
  const faces = facesForOp();
  if (faces === null) return fail('Select faces to unwrap.');
  const t0 = performance.now();
  const mesh = unwrap(o!.mesh, method, { ...opts, faces });
  const names: Record<UnwrapMethod, string> = { unwrap: 'Unwrap', smart: 'Smart UV Project', cube: 'Cube Projection', cylinder: 'Cylinder Projection', sphere: 'Sphere Projection', view: 'Project from View', reset: 'Reset UVs' };
  s.commit(names[method], { doc: withObject(s.doc, o!.id, { mesh }) });
  say(`${names[method]}: ${Math.round(performance.now() - t0)} ms`);
}

/** Marks or clears seams on the selected edges (Edit mode). */
export function markSeams(on: boolean) {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!isMesh(o) || s.mode !== 'edit') return fail('Select edges in Edit mode.');
  const keys = [...selEdges(o!.mesh, s.sel, s.selectMode)];
  if (!keys.length) return fail('Select edges to mark.');
  s.commit(on ? 'Mark seam' : 'Clear seam', { doc: withObject(s.doc, o!.id, { mesh: setSeams(o!.mesh, keys, on) }) });
  say(`${keys.length} edge${keys.length === 1 ? '' : 's'} ${on ? 'marked as' : 'cleared from'} seams`);
}
export function clearAllSeams() {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!isMesh(o)) return;
  s.commit('Clear all seams', { doc: withObject(s.doc, o!.id, { mesh: { ...o!.mesh, seams: [] } }) });
}
export function seamsFromUVIslands() {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!isMesh(o) || !o!.mesh.uv) return fail('The mesh has no UVs yet.');
  s.commit('Seams from islands', { doc: withObject(s.doc, o!.id, { mesh: seamsFromIslands(o!.mesh) }) });
}

/** Moves / rotates / scales UVs of the given faces (all faces when omitted). */
export function transformActiveUV(op: Parameters<typeof transformUV>[2], faces?: number[], label = 'Transform UVs') {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!isMesh(o) || !o!.mesh.uv) return fail('Unwrap the mesh first.');
  const fs = faces ?? Array.from({ length: o!.mesh.fo.length - 1 }, (_, i) => i);
  s.commit(label, { doc: withObject(s.doc, o!.id, { mesh: transformUV(o!.mesh, fs, op) }) });
}
export function packActive(margin = 0.01) {
  const s = useStudio.getState();
  const o = activeObject(s);
  if (!isMesh(o) || !o!.mesh.uv) return fail('Unwrap the mesh first.');
  s.commit('Pack islands', { doc: withObject(s.doc, o!.id, { mesh: pack(o!.mesh, margin) }) });
}

// ------------------------------------------------------------------ textures

/** Adds an image to the document (and to the active object's material as its base colour). */
export function newTexture(opts: { name?: string; size?: number; fill?: string; assign?: boolean } = {}): StudioTexture {
  const s = useStudio.getState();
  const size = opts.size ?? 1024;
  const t: StudioTexture = { id: sid('t'), name: opts.name ?? `Texture ${(s.doc.textures?.length ?? 0) + 1}`, w: size, h: size, data: newTextureData(size, size, opts.fill ?? '#ffffff') };
  let doc = { ...s.doc, textures: [...(s.doc.textures ?? []), t] };
  const o = activeObject(s);
  if ((opts.assign ?? true) && o && isMesh(o)) {
    const matId = o.materials[0];
    if (matId) doc = { ...doc, materials: doc.materials.map((m) => (m.id === matId ? { ...m, map: t.id, color: '#ffffff' } : m)) };
  }
  s.commit('New texture', { doc });
  useStudio.setState({ activeTexture: t.id });
  return t;
}

export async function loadTextureFile(file: File, assign = true): Promise<StudioTexture | null> {
  const data = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
  const img = new Image();
  await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('Not an image')); img.src = data; });
  // re-encode as PNG (consistent storage, size cap)
  const max = 4096;
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * k));
  c.height = Math.max(1, Math.round(img.height * k));
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const s = useStudio.getState();
  const t: StudioTexture = { id: sid('t'), name: file.name.replace(/\.[^.]+$/, ''), w: c.width, h: c.height, data: c.toDataURL('image/png') };
  let doc = { ...s.doc, textures: [...(s.doc.textures ?? []), t] };
  const o = activeObject(s);
  if (assign && o && isMesh(o) && o.materials[0]) doc = { ...doc, materials: doc.materials.map((m) => (m.id === o.materials[0] ? { ...m, map: t.id, color: '#ffffff' } : m)) };
  s.commit('Load image', { doc });
  useStudio.setState({ activeTexture: t.id });
  return t;
}

export function assignTexture(materialId: string, textureId: string | undefined) {
  const s = useStudio.getState();
  s.commit(textureId ? 'Assign texture' : 'Remove texture', { doc: { ...s.doc, materials: s.doc.materials.map((m) => (m.id === materialId ? { ...m, map: textureId } : m)) } });
}

export function removeTexture(id: string) {
  const s = useStudio.getState();
  s.commit('Delete texture', {
    doc: {
      ...s.doc,
      textures: (s.doc.textures ?? []).filter((t) => t.id !== id),
      materials: s.doc.materials.map((m) => (m.map === id ? { ...m, map: undefined } : m)),
    },
  });
  if (s.activeTexture === id) useStudio.setState({ activeTexture: null });
}

export function renameTexture(id: string, name: string) {
  const s = useStudio.getState();
  useStudio.setState({ doc: { ...s.doc, textures: (s.doc.textures ?? []).map((t) => (t.id === id ? { ...t, name } : t)) } });
}

/** Stores the painted pixels in the document (undoable step). */
export function commitTexture(id: string, label = 'Texture paint') {
  const data = snapshot(id);
  if (!data) return;
  const s = useStudio.getState();
  s.commit(label, { doc: { ...s.doc, textures: (s.doc.textures ?? []).map((t) => (t.id === id ? { ...t, data } : t)) } });
}

export function saveTexture(id: string) {
  const s = useStudio.getState();
  const t = (s.doc.textures ?? []).find((x) => x.id === id);
  if (!t) return;
  canvasOf(t).toBlob((b) => b && saveBlob(`${safeName(t.name)}.png`, b, 'image/png'), 'image/png');
}

/** UV layout as a PNG (like Blender's Export UV Layout). */
export function exportUVLayout(size = 1024) {
  const o = activeObject();
  if (!isMesh(o) || !o!.mesh.uv) return fail('Unwrap the mesh first.');
  const m = o!.mesh;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d')!;
  x.strokeStyle = '#000';
  x.lineWidth = 1;
  x.fillStyle = 'rgba(122,75,208,0.18)';
  for (let f = 0; f < m.fo.length - 1; f++) {
    x.beginPath();
    for (let k = m.fo[f]!; k < m.fo[f + 1]!; k++) {
      const u = m.uv![k * 2]! * size, v = (1 - m.uv![k * 2 + 1]!) * size;
      if (k === m.fo[f]) x.moveTo(u, v); else x.lineTo(u, v);
    }
    x.closePath();
    x.fill();
    x.stroke();
  }
  c.toBlob((b) => b && saveBlob(`${safeName(o!.name)}-uv.png`, b, 'image/png'), 'image/png');
}
