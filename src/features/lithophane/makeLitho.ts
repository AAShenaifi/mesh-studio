import { useAppStore } from '../../store/useAppStore';
import { droppedToGrid, useSceneStore } from '../../store/useSceneStore';
import { createObject } from '../../scene/create';
import { decode } from '../imageImport/client';
import { toGray } from './build';
import { buildInWorker } from './client';
import type { Gray, LithoSettings } from './types';

/** Long side used when building the final mesh (enough for a 0.1 mm grid on a 200 mm print). */
export const LITHO_IMAGE_MAX = 2000;

export async function grayOf(blob: Blob, max: number): Promise<Gray> {
  const r = await decode(blob, max);
  return toGray(r.w, r.h, r.rgba);
}

/** Builds the full-resolution lithophane and adds it (or replaces `editId`). */
export async function makeLithophane(blob: Blob, name: string, s: LithoSettings, editId: string | null) {
  return useAppStore.getState().run(`Building lithophane`, async () => {
    const img = await grayOf(blob, LITHO_IMAGE_MAX);
    const m = await buildInWorker(img, s);
    const base = `Lithophane ${name.replace(/\.[^.]+$/, '')}`;
    const faceColors = new Uint16Array(m.triangles);
    const source = { kind: 'tool' as const, fileName: name, litho: { blob, name, settings: { ...s } } };
    const scene = useSceneStore.getState();
    let obj = droppedToGrid(createObject(base, m.positions, faceColors, source, 'beside'));
    const old = editId ? scene.objects.find((o) => o.id === editId) : undefined;
    if (old) {
      obj = droppedToGrid({ ...obj, id: old.id, name: old.name, position: [old.position[0], old.position[1], 0], rotation: old.rotation, visible: old.visible });
      scene.replaceObjects(`Re-tune ${old.name}`, [old.id], [obj]);
    } else scene.addObjects(`Add ${base}`, [obj]);
    useAppStore.getState().setReady(`Lithophane ready: ${m.triangles.toLocaleString()} triangles`);
    useAppStore.getState().requestCamera('fit', 'selection');
    return obj;
  });
}
