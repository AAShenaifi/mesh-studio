// Placement helpers: turn a picked face towards an axis or the bed, move by two picked points
// (measure-to-place, optionally mating or flushing the faces), round positions to whole millimetres.
import { useEffect } from 'react';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { create } from 'zustand';
import { droppedToGrid, selectedObjects, useSceneStore, withWorldTransform } from '../../store/useSceneStore';
import { useAppStore } from '../../store/useAppStore';
import { objectMatrix, worldBox } from '../../scene/geometry';
import type { SceneObject, Vec3 } from '../../scene/types';
import { viewportHandlers } from '../../viewport/SceneObjects';
import { originalTriangle } from '../paint/meshQuery';
import { worldFaceNormal } from '../prep/orient';

export type AxisDir = '-z' | '+z' | '-x' | '+x' | '-y' | '+y';
export const AXIS_VEC: Record<AxisDir, Vec3> = { '-z': [0, 0, -1], '+z': [0, 0, 1], '-x': [-1, 0, 0], '+x': [1, 0, 0], '-y': [0, -1, 0], '+y': [0, 1, 0] };

/** A picked surface point. */
export interface Pick {
  objectId: string;
  point: Vec3;
  normal: Vec3;
}

interface PlaceState {
  /** Face → direction tool. */
  faceTarget: AxisDir;
  /** Measure-to-place picks. */
  a: Pick | null;
  b: Pick | null;
  /** Which point the next click sets. */
  picking: 'a' | 'b';
  /** Rotate too: 'mate' = face A against face B (normals opposite), 'flush' = same direction (coplanar). */
  align: 'none' | 'mate' | 'flush';
  /** Move only along these world axes. */
  axes: { x: boolean; y: boolean; z: boolean };
  /** Extra distance along B's normal (a gap between mated faces). */
  offset: number;
  /** Snap picks to the nearest corner / edge midpoint of the clicked triangle within this many mm (0 = off). */
  snapMm: number;
  set: (p: Partial<Omit<PlaceState, 'set'>>) => void;
}

export const usePlaceStore = create<PlaceState>()((set) => ({
  faceTarget: '-z',
  a: null,
  b: null,
  picking: 'a',
  align: 'none',
  axes: { x: true, y: true, z: true },
  offset: 0,
  snapMm: 1.5,
  set: (p) => set(p),
}));

const rotAbout = (c: Vector3, q: Quaternion) =>
  new Matrix4().makeTranslation(c.x, c.y, c.z).multiply(new Matrix4().makeRotationFromQuaternion(q)).multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));

/** `o` turned (about its bbox centre) so world direction `n` points along `dir`, then set on the grid. */
export function faceToward(o: SceneObject, n: Vector3, dir: AxisDir): SceneObject {
  const q = new Quaternion().setFromUnitVectors(n.clone().normalize(), new Vector3(...AXIS_VEC[dir]));
  const c = worldBox(o).getCenter(new Vector3());
  return droppedToGrid({ ...o, ...withWorldTransform(o, rotAbout(c, q)) });
}

/**
 * Measure-to-place: moves `o` so point A lands on point B (plus `offset` along B's normal). With 'mate' the
 * object first turns about A so face A looks opposite to face B (the faces touch); with 'flush' so both face
 * the same way. Only the enabled axes of the move are used.
 */
export function placeByPoints(o: SceneObject, a: Pick, b: Pick, opts: { align: 'none' | 'mate' | 'flush'; axes: { x: boolean; y: boolean; z: boolean }; offset: number }): SceneObject {
  let out = o;
  const A = new Vector3(...a.point);
  const nb = new Vector3(...b.normal).normalize();
  if (opts.align !== 'none') {
    const want = opts.align === 'mate' ? nb.clone().negate() : nb.clone();
    const q = new Quaternion().setFromUnitVectors(new Vector3(...a.normal).normalize(), want);
    out = { ...out, ...withWorldTransform(out, rotAbout(A, q)) };
  }
  const target = new Vector3(...b.point).addScaledVector(nb, opts.offset);
  const d = target.sub(A);
  if (!opts.axes.x) d.x = 0;
  if (!opts.axes.y) d.y = 0;
  if (!opts.axes.z) d.z = 0;
  return { ...out, position: [out.position[0] + d.x, out.position[1] + d.y, out.position[2] + d.z] };
}

/** Applies measure-to-place to the selected object (one undo step). */
export function applyPlaceByPoints(): boolean {
  const st = usePlaceStore.getState();
  const s = useSceneStore.getState();
  const o = selectedObjects(s)[0];
  if (!o || !st.a || !st.b) return false;
  const next = placeByPoints(o, st.a, st.b, st);
  const d = new Vector3(...next.position).sub(new Vector3(...o.position));
  s.apply(`Move ${o.name} by two points`, { objects: s.objects.map((x) => (x.id === o.id ? next : x)) });
  useAppStore.getState().setReady(`Moved ${o.name} ${d.length().toFixed(2)} mm${st.align !== 'none' ? `, faces ${st.align === 'mate' ? 'mated' : 'flush'}` : ''}`);
  usePlaceStore.getState().set({ a: null, b: null, picking: 'a' });
  return true;
}

/** Rounds the selected objects' positions to whole millimetres (one undo step). */
export function roundPositions(step = 1) {
  const s = useSceneStore.getState();
  const ids = new Set(s.selectedIds);
  if (!ids.size) return;
  const r = (v: number) => Math.round(v / step) * step;
  s.apply('Snap position to grid', { objects: s.objects.map((o) => (ids.has(o.id) ? { ...o, position: [r(o.position[0]), r(o.position[1]), r(o.position[2])] as Vec3 } : o)) });
}

/** World triangle of a clicked face. */
function worldTri(o: SceneObject, tri: number): Vector3[] {
  const p = o.geometry.getAttribute('position').array as Float32Array;
  const m = objectMatrix(o);
  return [0, 1, 2].map((k) => new Vector3(p[tri * 9 + k * 3]!, p[tri * 9 + k * 3 + 1]!, p[tri * 9 + k * 3 + 2]!).applyMatrix4(m));
}

/** Snaps a hit point to the nearest corner or edge midpoint of its triangle when within `mm`. */
export function snapPick(tri: Vector3[], point: Vector3, mm: number): Vector3 {
  if (!(mm > 0)) return point;
  const cand = [...tri, tri[0]!.clone().add(tri[1]!).multiplyScalar(0.5), tri[1]!.clone().add(tri[2]!).multiplyScalar(0.5), tri[2]!.clone().add(tri[0]!).multiplyScalar(0.5)];
  let best = point, bd = mm;
  for (const c of cand) {
    const d = c.distanceTo(point);
    if (d <= bd) { bd = d; best = c; }
  }
  return best.clone();
}

/** Viewport tools: 'alignface' (click a face of the selected object) and 'measureplace' (click A, then B). */
export function PlaceTools() {
  const tool = useAppStore((s) => s.activeTool);
  useEffect(() => {
    if (tool === 'alignface') {
      viewportHandlers.click = (e, target) => {
        const s = useSceneStore.getState();
        const o = selectedObjects(s)[0];
        if (!o || e.faceIndex == null) return true;
        if (target.id !== o.id) {
          useAppStore.getState().setReady('Click a face of the selected object');
          return true;
        }
        const n = worldFaceNormal(o, originalTriangle(o.geometry, e.faceIndex));
        const dir = usePlaceStore.getState().faceTarget;
        const next = faceToward(o, n, dir);
        s.apply(`Turn face of ${o.name} to ${dir === '-z' ? 'the bed' : dir.toUpperCase()}`, { objects: s.objects.map((x) => (x.id === o.id ? next : x)) });
        useAppStore.getState().setActiveTool(null);
        useAppStore.getState().setReady(dir === '-z' ? `${o.name} now lies on that face` : `That face of ${o.name} now points ${dir.toUpperCase()}`);
        return true;
      };
      return () => { viewportHandlers.click = null; };
    }
    if (tool === 'measureplace') {
      viewportHandlers.click = (e, target) => {
        if (e.faceIndex == null) return true;
        const st = usePlaceStore.getState();
        const tri = originalTriangle(target.geometry, e.faceIndex);
        const pick: Pick = {
          objectId: target.id,
          point: snapPick(worldTri(target, tri), e.point.clone(), st.snapMm).toArray() as Vec3,
          normal: worldFaceNormal(target, tri).toArray() as Vec3,
        };
        if (st.picking === 'a') st.set({ a: pick, b: null, picking: 'b' });
        else {
          st.set({ b: pick, picking: 'a' });
          useAppStore.getState().setActiveTool(null);
        }
        return true;
      };
      return () => { viewportHandlers.click = null; };
    }
    return undefined;
  }, [tool]);
  return null;
}
