import { useSceneStore } from '../../store/useSceneStore';
import { worldPositions } from '../../scene/geometry';
import type { SceneObject } from '../../scene/types';
import { triNormal } from './paintVolumes';

/** The object's slicer paint, sized to its triangles (a fresh zero array when missing or stale). */
export function paintOf(o: SceneObject): Uint8Array {
  const p = o.slice?.paint;
  return p && p.length === o.faceColors.length ? p : new Uint8Array(o.faceColors.length);
}

/** Writes a new paint array for an object (one undo step). */
export function setPaint(id: string, paint: Uint8Array, label = 'Slicer paint') {
  const s = useSceneStore.getState();
  const o = s.objects.find((x) => x.id === id);
  if (!o) return;
  s.updateObject(label, id, { slice: { ...(o.slice ?? {}), paint } });
}

/**
 * Paints every triangle of an object that passes a test on its world centroid
 * and normal (used by "paint overhangs" and the test hooks). Returns the count.
 */
export function paintWhere(id: string, value: number, test: (c: [number, number, number], n: [number, number, number]) => boolean, label = 'Slicer paint'): number {
  const o = useSceneStore.getState().objects.find((x) => x.id === id);
  if (!o) return 0;
  const p = worldPositions(o);
  const paint = paintOf(o).slice();
  let n = 0;
  for (let t = 0; t < paint.length; t++) {
    const c: [number, number, number] = [(p[t * 9]! + p[t * 9 + 3]! + p[t * 9 + 6]!) / 3, (p[t * 9 + 1]! + p[t * 9 + 4]! + p[t * 9 + 7]!) / 3, (p[t * 9 + 2]! + p[t * 9 + 5]! + p[t * 9 + 8]!) / 3];
    if (test(c, triNormal(p, t)) && paint[t] !== value) { paint[t] = value; n++; }
  }
  if (n) setPaint(id, paint, label);
  return n;
}

/** Paints the faces that overhang more than `angle` degrees from vertical (as support enforcers). */
export function paintOverhangs(id: string, angle: number, value = 1): number {
  const limit = -Math.sin((Math.max(0, Math.min(89, angle)) * Math.PI) / 180);
  const o = useSceneStore.getState().objects.find((x) => x.id === id);
  if (!o) return 0;
  const p = worldPositions(o);
  let minZ = Infinity;
  for (let i = 2; i < p.length; i += 3) minZ = Math.min(minZ, p[i]!);
  // faces on the plate need no support
  return paintWhere(id, value, (c, n) => n[2] < limit && c[2] > minZ + 0.3, 'Paint overhangs');
}

/** Clears one paint value (or all with value < 0) on an object. */
export function clearPaint(id: string, value = -1) {
  const o = useSceneStore.getState().objects.find((x) => x.id === id);
  if (!o?.slice?.paint) return;
  const paint = value < 0 ? new Uint8Array(o.faceColors.length) : o.slice.paint.map((v) => (v === value ? 0 : v));
  setPaint(id, paint, 'Clear slicer paint');
}
