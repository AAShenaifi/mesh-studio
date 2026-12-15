import { kernel } from '../../geometry/kernel';
import type { KernelMesh } from '../../geometry/protocol';
import type { NameArgs } from '../../geometry/kernelOpsName';
import { paletteIndexFor } from '../../scene/palette';
import { createObject } from '../../scene/create';
import { writeColors } from '../../scene/geometry';
import type { SceneObject } from '../../scene/types';
import { useSceneStore } from '../../store/useSceneStore';
import { loadFont, fontLabel } from './fonts';
import { layoutText, type Layout } from './layout';
import type { NameSettings } from './types';

export interface NameBuild { mesh: KernelMesh; palette: string[]; layout: Layout }

/** Lays the text out and builds the solid (letters + base + loop) in the geometry worker. */
export async function renderName(s: NameSettings, palette: string[]): Promise<NameBuild> {
  const font = await loadFont(s.fontId);
  const layout = layoutText(font, s);
  const pal = [...palette];
  const idx = (hex: string) => paletteIndexFor(pal, hex);
  const letters: NameArgs['letters'] = layout.slots
    .filter((sl) => sl.contours.length)
    .map((sl) => {
      const e = s.edits[sl.index] ?? {};
      return { contours: sl.contours, height: Math.max(0.2, e.height ?? s.height), color: idx(e.color ?? s.color) };
    });
  if (!letters.length) throw new Error(layout.missing.length ? `This font has no letters for “${layout.missing.join('')}”. Pick another font.` : 'Type a name first.');
  const args: NameArgs = {
    letters,
    smooth: 12,
    grow: s.grow ?? 0,
    stand: !!s.stand,
    foot: s.foot ?? 3,
    baseline: -(Math.max(1, s.text.split(/\r?\n/).length) - 1) * s.size * s.lineSpacing,
    footColor: s.base === 'none' ? idx(s.color) : idx(s.baseColor),
    base: { kind: s.base, thickness: s.thickness, padding: s.padding, radius: s.radius, color: idx(s.baseColor), join: s.join, ring: s.ring, holeDiameter: s.holeDiameter, wall: s.wall },
  };
  const { mesh } = await kernel<{ mesh: KernelMesh }>('nameplate', args);
  return { mesh, palette: pal, layout };
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((c, i) => c === b[i]);
const halfZ = (o: SceneObject) => { const bb = o.geometry.boundingBox; return bb ? (bb.max.z - bb.min.z) / 2 : 0; };

/** Adds a new name object (or, with `replaceId`, rebuilds that one in place, keeping where it sits). */
export async function placeName(s: NameSettings, replaceId?: string): Promise<{ id: string; layout: Layout }> {
  const st = useSceneStore.getState();
  const built = await renderName(s, st.palette);
  const name = `Name “${s.text.replace(/\s+/g, ' ').trim().slice(0, 24)}” · ${fontLabel(s.fontId)}`;
  const old = replaceId ? useSceneStore.getState().objects.find((o) => o.id === replaceId) : undefined;
  const obj = createObject(name, built.mesh.positions, built.mesh.faceColors, { kind: 'tool', name: structuredClone(s) }, old ? 'keep' : 'beside', old ? [] : undefined);
  const palette = same(built.palette, useSceneStore.getState().palette) ? undefined : built.palette;
  if (old) {
    const next: SceneObject = {
      ...obj,
      id: old.id,
      rotation: old.rotation,
      scale: old.scale,
      visible: old.visible,
      position: [old.position[0], old.position[1], old.position[2] - halfZ(old) * old.scale[2] + halfZ(obj) * old.scale[2]],
    };
    const cur = useSceneStore.getState();
    writeColors(next.geometry, next.faceColors, palette ?? cur.palette);
    cur.apply('Edit name display', { objects: cur.objects.map((o) => (o.id === old.id ? next : o)), ...(palette ? { palette } : {}) }, true);
    return { id: old.id, layout: built.layout };
  }
  const cur = useSceneStore.getState();
  if (palette) cur.apply('Add name display', { objects: cur.objects, palette });
  useSceneStore.getState().addObjects('Add name display', [obj]);
  return { id: obj.id, layout: built.layout };
}
