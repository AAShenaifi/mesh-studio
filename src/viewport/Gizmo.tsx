import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { TransformControls } from '@react-three/drei';
import { Box3, Euler, Quaternion, Vector3, type Mesh } from 'three';
import { twistAngle, useRotateGuide } from './rotateGuide';
import { useSceneStore } from '../store/useSceneStore';
import { useAppStore } from '../store/useAppStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { worldBox } from '../scene/geometry';
import { meshRegistry } from './SceneObjects';
import type { Vec3 } from '../scene/types';
import { snapToFaces, surfaceSamples, worldSamples } from './faceSnap';
import { AlignGuides, constrainDrag, useAlignGuides, useDragModifiers, type AlignGuideLine } from './alignGuides';

const AXES = ['x', 'y', 'z'] as const;

/**
 * Object snapping while moving: on each axis being dragged, the moving box's
 * min / centre / max snaps to another object's min / centre / max (touching or
 * flush), and its bottom to the grid, when within `dist` mm. `at` carries the
 * world coordinate each hit landed on, for drawing a smart-guide line through it.
 */
export function snapToObjects(box: Box3, others: Box3[], axes: string, dist: number): { delta: Vector3; hits: string[]; at: Partial<Record<'x' | 'y' | 'z', number>> } {
  const delta = new Vector3();
  const hits: string[] = [];
  const at: Partial<Record<'x' | 'y' | 'z', number>> = {};
  for (const [i, a] of AXES.entries()) {
    if (!axes.toLowerCase().includes(a)) continue;
    const mine = [box.min[a], (box.min[a] + box.max[a]) / 2, box.max[a]];
    let best = Infinity, bestD = 0, what = '', target = 0;
    const consider = (t: number, from: number, label: string) => {
      const d = t - from;
      if (Math.abs(d) < dist && Math.abs(d) < Math.abs(best)) { best = d; bestD = d; what = label; target = t; }
    };
    for (const o of others) {
      const theirs = [o.min[a], (o.min[a] + o.max[a]) / 2, o.max[a]];
      consider(theirs[0]!, mine[0]!, 'flush'); consider(theirs[2]!, mine[2]!, 'flush'); consider(theirs[1]!, mine[1]!, 'centre');
      consider(theirs[2]!, mine[0]!, 'touching'); consider(theirs[0]!, mine[2]!, 'touching');
    }
    if (a === 'z') consider(0, mine[0]!, 'grid');
    if (best !== Infinity) {
      delta.setComponent(i, bestD);
      hits.push(`${a.toUpperCase()} ${what}`);
      at[a] = target;
    }
  }
  return { delta, hits, at };
}

/** Move/rotate/scale gizmo on the primary (last) selected object. Commits one undo step per drag. */
export function Gizmo() {
  const primary = useSceneStore((s) => s.selectedIds[s.selectedIds.length - 1]);
  const objects = useSceneStore((s) => s.objects);
  const mode = useSceneStore((s) => s.gizmoMode);
  const activeTool = useAppStore((s) => s.activeTool);
  const exploded = useAppStore((s) => s.explode > 0);
  const { snap, snapMove, snapRotate, snapScale, snapToObjects: objSnap, objectSnapDistance } = useSettingsStore(
    useShallow((s) => ({ snap: s.snap, snapMove: s.snapMove, snapRotate: s.snapRotate, snapScale: s.snapScale, snapToObjects: s.snapToObjects, objectSnapDistance: s.objectSnapDistance })),
  );
  const [mesh, setMesh] = useState<Mesh | null>(null);
  const drag = useRef<{ start: Vector3; box: Box3; others: Box3[]; samples: Vector3[]; meshes: Mesh[] } | null>(null);
  const controls = useRef<{ axis: string | null } | null>(null);

  useEffect(() => {
    // The mesh registers on mount; wait a frame for it.
    const id = requestAnimationFrame(() => setMesh(primary ? meshRegistry.get(primary) ?? null : null));
    return () => cancelAnimationFrame(id);
  }, [primary, objects]);

  const target = objects.find((o) => o.id === primary);
  // The mesh state can lag one frame behind the selection; never attach to a stale or detached mesh.
  if (!mesh || !target || !target.visible || activeTool || exploded || mesh.userData.objectId !== target.id || !mesh.parent) return null;

  const commit = () => {
    drag.current = null;
    if (useRotateGuide.getState().guide) useRotateGuide.getState().set(null);
    if (useAlignGuides.getState().lines.length) useAlignGuides.getState().clear();
    const pos = mesh.position.toArray() as Vec3;
    const rot: Vec3 = [mesh.rotation.x, mesh.rotation.y, mesh.rotation.z];
    const scl = mesh.scale.toArray() as Vec3;
    const same = (a: Vec3, b: Vec3) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-9);
    if (same(pos, target.position) && same(rot, target.rotation) && same(scl, target.scale)) return;
    const label = mode === 'translate' ? 'Move' : mode === 'rotate' ? 'Rotate' : 'Scale';
    useSceneStore.getState().updateObject(label, target.id, { position: pos, rotation: rot, scale: scl });
  };

  const onChange = () => {
    if (mode === 'rotate') {
      // angle guides: how far the dragged ring has turned from where the drag started
      const ax = controls.current?.axis;
      if (ax !== 'X' && ax !== 'Y' && ax !== 'Z') return;
      const axis = new Vector3(ax === 'X' ? 1 : 0, ax === 'Y' ? 1 : 0, ax === 'Z' ? 1 : 0);
      const q0 = new Quaternion().setFromEuler(new Euler(...target.rotation, 'XYZ'));
      const delta = mesh.quaternion.clone().multiply(q0.invert());
      const b = worldBox(target);
      const size = b.getSize(new Vector3()).length();
      useRotateGuide.getState().set({ axis: axis.toArray() as Vec3, center: b.getCenter(new Vector3()).toArray() as Vec3, radius: Math.max(5, size * 0.6), angle: twistAngle(delta, axis) });
      return;
    }
    if (mode !== 'translate') { useAlignGuides.getState().clear(); return; }
    if (!drag.current) {
      const sel = new Set(useSceneStore.getState().selectedIds);
      drag.current = {
        start: new Vector3(...target.position),
        box: worldBox(target),
        others: objects.filter((o) => o.visible && !sel.has(o.id)).map((o) => worldBox(o)),
        samples: surfaceSamples(target),
        meshes: objects.filter((o) => o.visible && !sel.has(o.id)).map((o) => meshRegistry.get(o.id)).filter((m): m is Mesh => !!m),
      };
    }
    const d = drag.current;
    // Ctrl constrains the move to the vertical (Z) axis only; Shift constrains it to the
    // horizontal (X/Y) plane — whichever handle was grabbed, the other axes snap back to
    // where the drag started.
    const { ctrl, shift } = useDragModifiers.getState();
    mesh.position.copy(constrainDrag(d.start, mesh.position, ctrl, shift));
    if (!objSnap) { useAlignGuides.getState().clear(); return; }
    const box = d.box.clone().translate(mesh.position.clone().sub(d.start));
    const axes = ctrl ? 'z' : shift ? 'xy' : controls.current?.axis ?? 'xyz';
    const { delta, hits, at } = snapToObjects(box, d.others, axes, objectSnapDistance);
    // real faces win over bounding boxes on the axes where they are found
    const faces = snapToFaces(worldSamples(d.samples, target, mesh.position.clone().sub(d.start)), d.meshes, axes, objectSnapDistance, mesh);
    for (const [i, a] of (['x', 'y', 'z'] as const).entries()) {
      if (!faces.hits.some((h) => h.startsWith(a.toUpperCase()))) continue;
      delta.setComponent(i, faces.delta.getComponent(i));
      const k = hits.findIndex((h) => h.startsWith(a.toUpperCase()));
      if (k >= 0) hits.splice(k, 1);
      delete at[a];
      hits.push(`${a.toUpperCase()} on a face`);
    }
    if (hits.length) {
      mesh.position.add(delta);
      // Only write the status when it changes: this runs on every drag frame.
      const note = `Snapped: ${hits.join(', ')}`;
      const st = useAppStore.getState().status;
      if (st.kind !== 'ready' || st.message !== note) useAppStore.getState().setReady(note);
    }
    // PowerPoint-style guide lines through every bounding-box snap (face-touch snaps have
    // no single clean coordinate to draw a line through, so those are left out).
    const lines: AlignGuideLine[] = (['x', 'y', 'z'] as const)
      .filter((a) => at[a] != null)
      .map((a) => ({ axis: a, value: at[a]!, label: hits.find((h) => h.startsWith(a.toUpperCase())) ?? a.toUpperCase() }));
    useAlignGuides.getState().set(lines);
  };

  return (
    <>
      <TransformControls
        ref={controls as never}
        object={mesh}
        mode={mode}
        size={0.85}
        translationSnap={snap ? snapMove : null}
        rotationSnap={snap ? (snapRotate * Math.PI) / 180 : null}
        scaleSnap={snap ? snapScale / 100 : null}
        onObjectChange={onChange}
        onMouseUp={commit}
      />
      {mode === 'translate' && <AlignGuides center={mesh.position.toArray() as Vec3} />}
    </>
  );
}
