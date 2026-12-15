import { useEffect, useMemo, createElement } from 'react';
import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { createObject } from '../../scene/create';
import type { ObjectSource, SceneObject } from '../../scene/types';
import type { KernelMesh } from '../../geometry/protocol';

/** Screen position of a world point (set by the model overlay; used by tests and tools). */
export const viewportApi: { project: ((p: [number, number, number]) => [number, number]) | null } = { project: null };

export const app = () => useAppStore.getState();
export const scene = () => useSceneStore.getState();
export const one = () => selectedObjects(useSceneStore.getState())[0];
export const paletteSize = () => useSceneStore.getState().palette.length;

/** Replaces `o` with a new mesh at the same id (keeps name, visibility and role), as one undo step. */
export function replaceMesh(o: SceneObject, mesh: KernelMesh, label: string, source: ObjectSource = { kind: 'tool' }) {
  const next = createObject(o.name, mesh.positions, mesh.faceColors, source, 'keep');
  useSceneStore.getState().replaceObjects(label, [o.id], [{ ...next, id: o.id, visible: o.visible, ...(o.role ? { role: o.role } : {}) }]);
}

/** Adds new objects (one undo step) and selects them. */
export function addMeshes(label: string, meshes: Array<{ name: string; mesh: KernelMesh; role?: 'negative' }>) {
  const made = meshes.map((m) => ({ ...createObject(m.name, m.mesh.positions, m.mesh.faceColors, { kind: 'tool' }, 'keep'), ...(m.role ? { role: m.role } : {}) }));
  useSceneStore.getState().addObjects(label, made);
  return made;
}

/** Thin always-on-top line segments (pairs of points) for highlighting picked edges. */
export function Segments({ points, color }: { points: Vector3[]; color: string }) {
  const g = useMemo(() => {
    const s = new BufferGeometry();
    s.setAttribute('position', new Float32BufferAttribute(points.flatMap((p) => p.toArray()), 3));
    return s;
  }, [points]);
  useEffect(() => () => g.dispose(), [g]);
  return createElement('lineSegments', { geometry: g, renderOrder: 12, raycast: () => {} }, createElement('lineBasicMaterial', { color, depthTest: false, linewidth: 2 }));
}
