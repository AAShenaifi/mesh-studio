// Viewport drawing for grease pencil objects (strokes, fills, onion skin), curves, the stroke being
// drawn and the Poly Build helper points.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useThree } from '@react-three/fiber';
import {
  Box3, BoxGeometry, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, ShapeUtils, Vector2, Vector3, type Object3D,
} from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { objectMatrix, timelineOf, useStudio } from '../store';
import { view } from '../viewCtx';
import { frameAt, onionFrames, useGP } from '../gpencil';
import { gpShown } from '../gpMods';
import { curvePolyline } from '../curves';
import { useRetopo } from '../rigTools';
import type { StudioObject } from '../types';
import type { GPStroke } from '../rigTypes';

const SELC = '#ff9a2e';

function strokeObjects(st: GPStroke, color: string, opacity: number, res: Vector2, withFill = true): Object3D[] {
  const n = st.points.length / 3;
  const out: Object3D[] = [];
  if (n < 1) return out;
  if (withFill && st.fill && n >= 3) {
    // fill: triangulate in the stroke's best-fit plane (Newell normal)
    const P = Array.from({ length: n }, (_, i) => new Vector3(st.points[i * 3], st.points[i * 3 + 1], st.points[i * 3 + 2]));
    const N = new Vector3();
    for (let i = 0; i < n; i++) { const a = P[i]!, b = P[(i + 1) % n]!; N.x += (a.y - b.y) * (a.z + b.z); N.y += (a.z - b.z) * (a.x + b.x); N.z += (a.x - b.x) * (a.y + b.y); }
    if (N.lengthSq() > 1e-12) {
      N.normalize();
      const u = new Vector3(Math.abs(N.x) < 0.9 ? 1 : 0, Math.abs(N.x) < 0.9 ? 0 : 1, 0).cross(N).normalize(), w = N.clone().cross(u);
      const c2 = P.map((p) => new Vector2(p.dot(u), p.dot(w)));
      const tris = ShapeUtils.triangulateShape(c2, []);
      const pos: number[] = [];
      for (const t of tris) for (const k of t) pos.push(P[k]!.x, P[k]!.y, P[k]!.z);
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      const m = new Mesh(g, new MeshBasicMaterial({ color: new Color(st.fill), side: DoubleSide, transparent: opacity < 1, opacity, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      m.raycast = () => {};
      out.push(m);
    }
  }
  const pts = [...st.points];
  if (st.cyclic && n > 2) pts.push(st.points[0]!, st.points[1]!, st.points[2]!);
  if (pts.length === 3) pts.push(pts[0]! + 1e-3, pts[1]!, pts[2]!);
  const geo = new LineGeometry();
  geo.setPositions(pts);
  const mat = new LineMaterial({ color: new Color(color).getHex(), linewidth: st.thickness, worldUnits: true, transparent: opacity < 1, opacity });
  mat.resolution.copy(res);
  const line = new Line2(geo, mat);
  line.computeLineDistances();
  line.raycast = () => {};
  out.push(line);
  return out;
}

function disposeTree(g: Object3D) {
  g.traverse((x) => {
    const m = x as Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as { dispose?: () => void } | undefined;
    mat?.dispose?.();
  });
}

function useRegisterPick(id: string, ref: React.RefObject<Mesh | null>) {
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    view.meshes.set(id, m);
    return () => { if (view.meshes.get(id) === m) view.meshes.delete(id); };
  });
}

/** Grease pencil object: the drawing at the current frame (plus onion skin). */
export function GPencilView({ o }: { o: StudioObject }) {
  const frame = useStudio((s) => timelineOf(s.doc).frame);
  const selected = useStudio((s) => s.selected.includes(o.id));
  const active = useStudio((s) => s.active === o.id);
  const size = useThree((s) => s.size);
  const gp = o.gpencil!;
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const { group, box } = useMemo(() => {
    const res = new Vector2(size.width, size.height);
    const g = new Group();
    const bb = new Box3();
    for (const l of gp.layers) {
      if (!l.visible) continue;
      if (gp.onion.on && active) {
        const on = onionFrames(l, frame, gp.onion.before, gp.onion.after);
        on.before.forEach((f, i) => { for (const st of f.strokes) for (const ob of strokeObjects(st, '#2fae66', gp.onion.opacity * l.opacity / (i + 1), res, false)) { ob.renderOrder = -1; g.add(ob); } });
        on.after.forEach((f, i) => { for (const st of f.strokes) for (const ob of strokeObjects(st, '#3d7fd6', gp.onion.opacity * l.opacity / (i + 1), res, false)) { ob.renderOrder = -1; g.add(ob); } });
      }
      const f = frameAt(l, frame);
      for (const st of gpShown(f?.strokes ?? [], o.gpModifiers, frame)) {
        for (const ob of strokeObjects(st, st.color, l.opacity * (st.alpha ?? 1), res)) g.add(ob);
        for (let i = 0; i < st.points.length; i += 3) bb.expandByPoint(new Vector3(st.points[i], st.points[i + 1], st.points[i + 2]));
      }
    }
    if (bb.isEmpty()) bb.setFromCenterAndSize(new Vector3(), new Vector3(6, 6, 6));
    const sz = bb.getSize(new Vector3()).max(new Vector3(1, 1, 1));
    return { group: g, box: { center: bb.getCenter(new Vector3()), size: sz } };
  }, [gp, o.gpModifiers, frame, size.width, size.height, active]);
  useEffect(() => () => disposeTree(group), [group]);
  const pickGeo = useMemo(() => new BoxGeometry(box.size.x, box.size.y, box.size.z), [box]);
  useEffect(() => () => pickGeo.dispose(), [pickGeo]);
  const ref = useRef<Mesh>(null);
  useRegisterPick(o.id, ref);
  if (!o.visible) return null;
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <primitive object={group} />
      <mesh ref={ref} geometry={pickGeo} position={box.center} userData={{ objectId: o.id }}>
        <meshBasicMaterial visible={false} />
      </mesh>
      {selected && (
        <lineSegments position={box.center} raycast={() => {}}>
          <edgesGeometry args={[pickGeo]} />
          <lineBasicMaterial color={active ? '#ffd27a' : SELC} transparent opacity={0.6} />
        </lineSegments>
      )}
    </group>
  );
}

/** Curve object: the spline and its control points. */
export function CurveView({ o }: { o: StudioObject }) {
  const selected = useStudio((s) => s.selected.includes(o.id));
  const active = useStudio((s) => s.active === o.id);
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const c = o.curve!;
  const color = active ? '#ffd27a' : selected ? SELC : '#d8d2e2';
  const { line, pts, box } = useMemo(() => {
    const pl = curvePolyline(c);
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pl.flat(), 3));
    const p = new BufferGeometry();
    p.setAttribute('position', new Float32BufferAttribute(c.points.flat(), 3));
    const bb = new Box3();
    for (const q of pl) bb.expandByPoint(new Vector3(...q));
    const size = bb.getSize(new Vector3()).max(new Vector3(1, 1, 1));
    const ln = new Line(g, new LineBasicMaterial({ color: '#d8d2e2' }));
    ln.raycast = () => {};
    return { line: ln, pts: p, box: { center: bb.getCenter(new Vector3()), size } };
  }, [c]);
  useEffect(() => { (line.material as LineBasicMaterial).color.set(color); view.invalidate(); }, [line, color]);
  useEffect(() => () => { line.geometry.dispose(); (line.material as LineBasicMaterial).dispose(); pts.dispose(); }, [line, pts]);
  const pickGeo = useMemo(() => new BoxGeometry(box.size.x, box.size.y, box.size.z), [box]);
  useEffect(() => () => pickGeo.dispose(), [pickGeo]);
  const ref = useRef<Mesh>(null);
  useRegisterPick(o.id, ref);
  if (!o.visible) return null;
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <primitive object={line} />
      {(selected || active) && (
        <points geometry={pts} raycast={() => {}}>
          <pointsMaterial color="#ffffff" size={6} sizeAttenuation={false} />
        </points>
      )}
      <mesh ref={ref} geometry={pickGeo} position={box.center} userData={{ objectId: o.id }}>
        <meshBasicMaterial visible={false} />
      </mesh>
    </group>
  );
}

function useRetopoState() {
  return useSyncExternalStore(useRetopo.subscribe, () => useRetopo.get().pending.join(',') + (useRetopo.get().on ? '+' : '-'));
}

/** Stroke being drawn and Poly Build's pending vertices. */
export function RigExtrasOverlay() {
  const live = useGP((s) => s.live);
  const brush = useGP((s) => s.brush);
  const size = useThree((s) => s.size);
  const retopoKey = useRetopoState();
  const objects = useStudio((s) => s.doc.objects);
  const active = useStudio((s) => s.active);
  const liveObj = live ? objects.find((x) => x.id === live.objId) : null;
  const liveGroup = useMemo(() => {
    if (!live || !liveObj || live.points.length < 3) return null;
    const g = new Group();
    for (const ob of strokeObjects({ points: live.points, pressure: live.pressure, color: brush.color, thickness: brush.thickness, fill: null, cyclic: false }, brush.color, 1, new Vector2(size.width, size.height))) g.add(ob);
    return g;
  }, [live, liveObj, brush.color, brush.thickness, size.width, size.height]);
  useEffect(() => () => { if (liveGroup) disposeTree(liveGroup); }, [liveGroup]);
  const ao = objects.find((x) => x.id === active);
  const [pendingGeo, setPendingGeo] = useState<BufferGeometry | null>(null);
  useEffect(() => {
    const st = useRetopo.get();
    if (!st.on || !ao || !st.pending.length) { setPendingGeo(null); return; }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(st.pending.flatMap((i) => [ao.mesh.v[i * 3]!, ao.mesh.v[i * 3 + 1]!, ao.mesh.v[i * 3 + 2]!]), 3));
    setPendingGeo(g);
    return () => g.dispose();
  }, [retopoKey, ao]);
  return (
    <>
      {liveGroup && liveObj && (
        <group matrixAutoUpdate={false} matrix={objectMatrix(liveObj)}>
          <primitive object={liveGroup} />
        </group>
      )}
      {pendingGeo && ao && (
        <group matrixAutoUpdate={false} matrix={objectMatrix(ao)}>
          <points geometry={pendingGeo} renderOrder={12} raycast={() => {}}>
            <pointsMaterial color="#5ef0a0" size={11} sizeAttenuation={false} depthTest={false} />
          </points>
        </group>
      )}
    </>
  );
}
