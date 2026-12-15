// FBX, Collada, 3DS, LightWave, KMZ and OFF import. Loaded only when such a file is opened.
import { BufferAttribute, BufferGeometry, Group, LoadingManager, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import type { SceneObject } from '../../scene/types';
import { LoadError } from '../../loaders/parsers';
import { toObject } from './plyAmf';

/** Textures named inside a model are never fetched from anywhere. */
const offline = () => {
  const m = new LoadingManager();
  m.setURLModifier((u) => (/^(data|blob):/i.test(u) ? u : 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='));
  return m;
};

export function parseOff(text: string): Object3D {
  const lines = text.replace(/#.*$/gm, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const m = /^C?OFF\b\s*(.*)$/i.exec(lines[0] ?? '');
  if (!m) throw new Error('it is not a plain OFF file');
  let at = m[1] ? 1 : 2;
  const [nv = 0, nf = 0] = (m[1] || lines[1] || '').split(/\s+/).map(Number);
  if (!(nv > 0 && nf > 0) || lines.length < at + nv + nf) throw new Error('the file is cut off');
  const v: number[][] = [];
  for (let i = 0; i < nv; i++) v.push(lines[at++]!.split(/\s+/).slice(0, 3).map(Number));
  const pos: number[] = [];
  for (let i = 0; i < nf; i++) {
    const f = lines[at++]!.split(/\s+/).map(Number);
    for (let k = 2; k < f[0]!; k++) for (const j of [f[1]!, f[k]!, f[k + 1]!]) {
      if (!v[j] || v[j]!.length < 3) throw new Error('a face uses a point that does not exist');
      pos.push(...v[j]!);
    }
  }
  if (pos.some((x) => !Number.isFinite(x))) throw new Error('a number could not be read');
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  return new Group().add(new Mesh(g, new MeshStandardMaterial()));
}

type Reader = (file: File) => Promise<[Object3D, 'setting' | 'y' | 'z']>;
export const READERS: Record<string, Reader> = {
  fbx: async (f) => {
    const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
    return [new FBXLoader(offline()).parse(await f.arrayBuffer(), ''), 'y'];
  },
  dae: async (f) => {
    const { ColladaLoader } = await import('three/addons/loaders/ColladaLoader.js');
    const c = new ColladaLoader(offline()).parse(await f.text(), '');
    if (!c) throw new Error('it is not a Collada file');
    return [c.scene as unknown as Object3D, 'y'];
  },
  '3ds': async (f) => {
    const { TDSLoader } = await import('three/addons/loaders/TDSLoader.js');
    return [new TDSLoader(offline()).parse(await f.arrayBuffer(), ''), 'z'];
  },
  lwo: async (f) => {
    const { LWOLoader } = await import('three/addons/loaders/LWOLoader.js');
    return [new Group().add(...new LWOLoader(offline()).parse(await f.arrayBuffer(), '', '').meshes), 'y'];
  },
  kmz: async (f) => {
    const { KMZLoader } = await import('three/addons/loaders/KMZLoader.js');
    return [(new KMZLoader(offline()).parse(await f.arrayBuffer()) as unknown as { scene: Object3D }).scene, 'y'];
  },
  off: async (f) => [parseOff(await f.text()), 'setting'],
};

export async function loadMore(ext: string, file: File, existing: SceneObject[]): Promise<SceneObject[]> {
  let got: Awaited<ReturnType<Reader>>;
  try {
    got = await READERS[ext]!(file);
  } catch (err) {
    throw new LoadError(`Could not read ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return toObject(file, got[0], existing, got[1]);
}
