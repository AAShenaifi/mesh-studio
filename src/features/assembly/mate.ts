// Assembly mates (one-shot placement like SolidWorks / Fusion "joints"):
// flush (face to face), concentric (hole to pin / hole to hole), and parallel
// faces. The first pick is on the part that moves, the second on the part it
// mates with.
import { useEffect } from 'react';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { create } from 'zustand';
import { useAppStore } from '../../store/useAppStore';
import { useSceneStore, withWorldTransform } from '../../store/useSceneStore';
import type { SceneObject } from '../../scene/types';
import { viewportHandlers } from '../../viewport/SceneObjects';
import { pickFeature, type WorldFeature } from '../measure/featureMeasure';
import { originalTriangle } from '../paint/meshQuery';
import { worldBox } from '../../scene/geometry';

export type MateKind = 'flush' | 'concentric' | 'parallel';

interface MateState {
  kind: MateKind;
  first: WorldFeature | null;
  /** Flip the moving part around (insert from the other side / face the same way). */
  flip: boolean;
  offset: number;
  set: (p: Partial<Omit<MateState, 'set'>>) => void;
}

export const useMateStore = create<MateState>()((set) => ({
  kind: 'flush',
  first: null,
  flip: false,
  offset: 0,
  set: (p) => set(p),
}));

const V = (a: number[]) => new Vector3(a[0], a[1], a[2]);

/** Rotation (about `pivot`) taking unit vector `from` onto `to`. */
function rotateOnto(from: Vector3, to: Vector3, pivot: Vector3): Matrix4 {
  const q = new Quaternion().setFromUnitVectors(from.clone().normalize(), to.clone().normalize());
  if (from.clone().normalize().dot(to.clone().normalize()) < -0.999999) {
    // opposite: any perpendicular axis
    const axis = Math.abs(from.x) < 0.9 ? new Vector3(1, 0, 0).cross(from).normalize() : new Vector3(0, 1, 0).cross(from).normalize();
    q.setFromAxisAngle(axis, Math.PI);
  }
  return new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z).multiply(new Matrix4().makeRotationFromQuaternion(q)).multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
}

/** The moving part placed against the target by one mate. */
export function mateTransform(moving: SceneObject, a: WorldFeature, b: WorldFeature, kind: MateKind, flip: boolean, offset: number): SceneObject | string {
  const dirOf = (f: WorldFeature) => (f.type === 'plane' || f.type === 'circle' ? V(f.normal) : null);
  const ptOf = (f: WorldFeature) => (f.type === 'plane' ? V(f.origin) : f.type === 'circle' ? V(f.center) : f.type === 'point' ? V(f.p) : f.type === 'edge' ? V(f.a).add(V(f.b)).multiplyScalar(0.5) : null);
  const na = dirOf(a), nb = dirOf(b), pa = ptOf(a), pb = ptOf(b);
  if (!na || !nb || !pa || !pb) return 'Pick a flat face or a round hole / pin on both parts.';
  if (kind === 'concentric' && (a.type !== 'circle' || b.type !== 'circle')) return 'Concentric needs a round hole, pin or edge on both parts.';
  if (kind === 'flush' && (a.type !== 'plane' || b.type !== 'plane')) return 'Flush needs a flat face on both parts.';
  // turn: flush faces point at each other; concentric axes line up; parallel faces point the same way
  const target = kind === 'flush' ? nb.clone().negate() : nb.clone();
  if (flip) target.negate();
  const rot = rotateOnto(na, target, pa);
  let next: SceneObject = { ...moving, ...withWorldTransform(moving, rot) };
  const pa2 = pa.clone().applyMatrix4(rot);
  // move
  let shift: Vector3;
  if (kind === 'concentric') {
    // line the axes up; along the axis the part stays where it was (plus the offset)
    shift = pb.clone().sub(pa2);
    shift.addScaledVector(nb, -shift.dot(nb) + offset);
  } else if (kind === 'flush') {
    // only along the normal: the face planes coincide (plus offset); the part keeps its place across the face
    const d = pb.clone().sub(pa2).dot(nb) + offset;
    shift = nb.clone().multiplyScalar(d);
  } else {
    shift = new Vector3();
  }
  next = { ...next, position: [next.position[0] + shift.x, next.position[1] + shift.y, next.position[2] + shift.z] };
  return next;
}

/** Viewport tool: two clicks make a mate. */
export function MateTool() {
  const active = useAppStore((s) => s.activeTool === 'mate');
  useEffect(() => {
    if (!active) return;
    useMateStore.getState().set({ first: null });
    viewportHandlers.click = (e, target) => {
      if (e.faceIndex == null) return true;
      const st = useMateStore.getState();
      const tri = originalTriangle(target.geometry, e.faceIndex);
      const b = worldBox(target);
      const limit = Math.max(0.5, b.getSize(new Vector3()).length() * 0.01);
      const f = pickFeature(target, tri, e.point.clone(), { limit, snapPoints: false, onlyPlane: st.kind !== 'concentric' });
      if (!f) return true;
      if (!st.first) {
        useMateStore.getState().set({ first: f });
        useSceneStore.getState().select([target.id]);
        useAppStore.getState().setReady(`Now click the ${st.kind === 'concentric' ? 'hole / pin' : 'face'} on the part it mates with`);
        return true;
      }
      if (st.first.objectId === target.id) {
        useAppStore.getState().setNotice('Pick the second feature on a different part.');
        return true;
      }
      const s = useSceneStore.getState();
      const moving = s.objects.find((o) => o.id === st.first!.objectId);
      if (!moving) return true;
      const res = mateTransform(moving, st.first, f, st.kind, st.flip, st.offset);
      if (typeof res === 'string') {
        useAppStore.getState().setNotice(res);
        useMateStore.getState().set({ first: null });
        return true;
      }
      s.apply(`Mate ${moving.name} (${st.kind})`, { objects: s.objects.map((o) => (o.id === moving.id ? res : o)), selectedIds: [moving.id] });
      useMateStore.getState().set({ first: null });
      useAppStore.getState().setReady(`${moving.name} mated (${st.kind}) to ${target.name}`);
      return true;
    };
    return () => {
      viewportHandlers.click = null;
    };
  }, [active]);
  return null;
}
