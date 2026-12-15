import { Matrix4, Vector3 } from 'three';
import { droppedToGrid, selectedObjects, useSceneStore, withWorldTransform } from '../../store/useSceneStore';
import { boxOf, worldBox } from '../../scene/geometry';
import type { SceneObject, Vec3 } from '../../scene/types';

/** Applies a world matrix about each selected object's bbox centre, as one undo step. */
export function transformSelected(label: string, m: Matrix4, drop = true) {
  transformObjects(useSceneStore.getState().selectedIds, label, m, drop);
}

/** Applies a world matrix about each listed object's bbox centre, as one undo step. */
export function transformObjects(ids: string[], label: string, m: Matrix4, drop = true) {
  const s = useSceneStore.getState();
  const sel = new Set(ids);
  if (!sel.size) return;
  s.apply(label, {
    objects: s.objects.map((o) => {
      if (!sel.has(o.id)) return o;
      const c = worldBox(o).getCenter(new Vector3());
      const about = new Matrix4().makeTranslation(c.x, c.y, c.z).multiply(m).multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
      const next: SceneObject = { ...o, ...withWorldTransform(o, about) };
      return drop ? droppedToGrid(next) : next;
    }),
  });
}

export const rotate90 = (axis: 'x' | 'y' | 'z', sign: 1 | -1) =>
  transformSelected(`Rotate ${axis.toUpperCase()} ${sign > 0 ? '+' : '−'}90°`, new Matrix4().makeRotationAxis(new Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0), (sign * Math.PI) / 2));

export const mirror = (axis: 'x' | 'y' | 'z') =>
  transformSelected(`Mirror ${axis.toUpperCase()}`, new Matrix4().makeScale(axis === 'x' ? -1 : 1, axis === 'y' ? -1 : 1, axis === 'z' ? -1 : 1));

/** Which side of the bounding box stays put per axis: -1 = min (left / front / bottom), 0 = centre, 1 = max. */
export type ScaleAnchor = [-1 | 0 | 1, -1 | 0 | 1, -1 | 0 | 1];
const DEFAULT_ANCHOR: ScaleAnchor = [0, 0, -1];

/** World point of the selection's bounding box that an anchor keeps fixed. */
export function anchorPoint(objs: SceneObject[], anchor: ScaleAnchor): Vector3 {
  const b = boxOf(objs);
  const pick = (i: number, lo: number, hi: number) => (anchor[i] === -1 ? lo : anchor[i] === 1 ? hi : (lo + hi) / 2);
  return new Vector3(pick(0, b.min.x, b.max.x), pick(1, b.min.y, b.max.y), pick(2, b.min.z, b.max.z));
}

/**
 * Scales the selection by world factors while one side (or corner, or the centre) of its bounding box stays
 * where it is. The default anchor (centre in X/Y, bottom in Z) keeps parts standing on the grid.
 */
export function scaleBy(label: string, k: Vec3, anchor: ScaleAnchor = DEFAULT_ANCHOR) {
  const s = useSceneStore.getState();
  const sel = selectedObjects(s);
  if (!sel.length) return;
  const p = anchorPoint(sel, anchor);
  const m = new Matrix4().makeTranslation(p.x, p.y, p.z).multiply(new Matrix4().makeScale(k[0], k[1], k[2])).multiply(new Matrix4().makeTranslation(-p.x, -p.y, -p.z));
  const ids = new Set(sel.map((o) => o.id));
  s.apply(label, { objects: s.objects.map((o) => (ids.has(o.id) ? { ...o, ...withWorldTransform(o, m) } : o)) });
}

/**
 * Moves every selected object by the same delta so the primary (last) selected object's
 * origin (its position, i.e. the point the gizmo sits on) lands exactly on `point`. Used by
 * the measure tool's "move here" so a measured point (hole centre, corner, edge midpoint…)
 * can position the active tool's target precisely — the same path used to move/rotate an
 * object also moves text, images, modifiers and negative parts, since they are all scene objects.
 */
export function placeSelectionAt(point: Vec3, label = 'Move to measured point') {
  const s = useSceneStore.getState();
  const sel = selectedObjects(s);
  if (!sel.length) return false;
  const primary = sel[sel.length - 1]!;
  const delta: Vec3 = [point[0] - primary.position[0], point[1] - primary.position[1], point[2] - primary.position[2]];
  const ids = new Set(sel.map((o) => o.id));
  s.apply(label, {
    objects: s.objects.map((o) => (ids.has(o.id) ? { ...o, position: [o.position[0] + delta[0], o.position[1] + delta[1], o.position[2] + delta[2]] as Vec3 } : o)),
  });
  return true;
}

export function selectionSize(): Vec3 | null {
  const sel = selectedObjects(useSceneStore.getState());
  if (sel.length !== 1) return null;
  const b = worldBox(sel[0]!);
  return [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
}
