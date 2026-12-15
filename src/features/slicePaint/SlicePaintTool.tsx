import { useEffect, useMemo, useRef } from 'react';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, MOUSE, Quaternion, Vector3, type Mesh } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { useAppStore } from '../../store/useAppStore';
import { useSceneStore } from '../../store/useSceneStore';
import type { SceneObject } from '../../scene/types';
import { viewportHandlers } from '../../viewport/SceneObjects';
import { floodFill, originalTriangle, trianglesInSphere } from '../paint/meshQuery';
import { paintOf, setPaint } from '../../slicer/extras/paintOps';
import { brushColor, useSlicePaint } from './store';

/** Painted triangles of one object as a coloured overlay (local coordinates). */
function PaintOverlay({ o, paint }: { o: SceneObject; paint: Uint8Array }) {
  const geometry = useMemo(() => {
    const pos = o.geometry.getAttribute('position').array as Float32Array;
    let n = 0;
    for (const v of paint) if (v) n++;
    const p = new Float32Array(n * 9), c = new Float32Array(n * 9);
    const col = new Color();
    let k = 0;
    for (let t = 0; t < paint.length; t++) {
      const v = paint[t]!;
      if (!v) continue;
      p.set(pos.subarray(t * 9, t * 9 + 9), k * 9);
      col.set(brushColor(v));
      for (let j = 0; j < 3; j++) { c[k * 9 + j * 3] = col.r; c[k * 9 + j * 3 + 1] = col.g; c[k * 9 + j * 3 + 2] = col.b; }
      k++;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(p, 3));
    g.setAttribute('color', new Float32BufferAttribute(c, 3));
    return g;
  }, [o.geometry, paint]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry} position={o.position} rotation={o.rotation} scale={o.scale} raycast={() => {}} renderOrder={4}>
      <meshBasicMaterial vertexColors side={DoubleSide} transparent opacity={0.85} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
    </mesh>
  );
}

interface Stroke { id: string; paint: Uint8Array; changed: boolean }

/** Viewport side of slicer painting: overlays of the painted regions, and the brush / bucket. */
export function SlicePaintTool() {
  const active = useAppStore((s) => s.activeTool === 'slicePaint');
  const show = useAppStore((s) => s.workspace === 'model' && (s.sidebarTab === 'paint' || s.activeTool === 'slicePaint'));
  const objects = useSceneStore((s) => s.objects);
  const live = useSlicePaint((s) => s.live);
  const radius = useSlicePaint((s) => s.radius);
  const tool = useSlicePaint((s) => s.tool);
  const controls = useThree((s) => s.controls) as OrbitControls | null;
  const invalidate = useThree((s) => s.invalidate);
  const cursor = useRef<Mesh>(null);

  useEffect(() => {
    if (!active || !controls) return;
    const prev = { ...controls.mouseButtons };
    controls.mouseButtons = { LEFT: -1 as MOUSE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE };
    return () => { controls.mouseButtons = prev; };
  }, [active, controls]);

  useEffect(() => {
    if (!active) return;
    let stroke: Stroke | null = null;
    const finish = () => {
      if (stroke?.changed) setPaint(stroke.id, stroke.paint, useSlicePaint.getState().tool === 'bucket' ? 'Slicer paint fill' : 'Slicer paint stroke');
      stroke = null;
      useSlicePaint.getState().set({ live: null });
    };
    const apply = (o: SceneObject, mesh: Mesh, point: Vector3, faceIndex: number | undefined) => {
      if (!stroke) return;
      const st = useSlicePaint.getState();
      let tris: number[];
      if (st.tool === 'bucket') {
        if (faceIndex === undefined) return;
        tris = floodFill(o.geometry, Uint16Array.from(stroke.paint), originalTriangle(o.geometry, faceIndex), st.angle);
      } else {
        const local = mesh.worldToLocal(point.clone());
        const s = mesh.scale;
        const scale = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3 || 1;
        tris = trianglesInSphere(o.geometry, local, st.radius / scale);
      }
      let n = 0;
      for (const t of tris) if (stroke.paint[t] !== st.value) { stroke.paint[t] = st.value; n++; }
      if (!n) return;
      stroke.changed = true;
      st.set({ live: { id: o.id, paint: stroke.paint, version: (st.live?.version ?? 0) + 1 } });
      invalidate();
    };
    const showCursor = (e: ThreeEvent<PointerEvent>) => {
      const c = cursor.current;
      if (!c) return;
      c.visible = useSlicePaint.getState().tool === 'brush';
      c.position.copy(e.point);
      const n = e.face?.normal.clone().transformDirection(e.object.matrixWorld) ?? new Vector3(0, 0, 1);
      c.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), n));
      c.position.addScaledVector(n, 0.05);
      invalidate();
    };
    viewportHandlers.pointer = (e, o, kind) => {
      const mesh = e.object as Mesh;
      if (kind === 'move') showCursor(e);
      if (kind === 'down' && e.button === 0) {
        stroke = { id: o.id, paint: paintOf(o).slice(), changed: false };
        apply(o, mesh, e.point, e.faceIndex ?? undefined);
        if (useSlicePaint.getState().tool === 'bucket') finish();
        return true;
      }
      if (kind === 'move' && stroke && stroke.id === o.id && (e.buttons & 1)) {
        apply(o, mesh, e.point, e.faceIndex ?? undefined);
        return true;
      }
      if (kind === 'up') { finish(); return true; }
      return false;
    };
    viewportHandlers.click = () => true;
    window.addEventListener('pointerup', finish);
    return () => {
      finish();
      viewportHandlers.pointer = null;
      viewportHandlers.click = null;
      window.removeEventListener('pointerup', finish);
    };
  }, [active, invalidate]);

  return (
    <>
      {show && objects.filter((o) => o.visible).map((o) => {
        const paint = live?.id === o.id ? live.paint : o.slice?.paint;
        if (!paint || paint.length !== o.faceColors.length || !paint.some((v) => v)) return null;
        return <PaintOverlay key={`${o.id}:${live?.id === o.id ? live.version : 0}`} o={o} paint={paint} />;
      })}
      {active && (
        <mesh ref={cursor} visible={false} renderOrder={6} raycast={() => {}}>
          <ringGeometry args={[Math.max(radius - Math.max(radius * 0.08, 0.15), 0), radius, 48]} />
          <meshBasicMaterial color={tool === 'brush' ? '#4cc9f0' : '#ffffff'} side={DoubleSide} transparent opacity={0.9} depthTest={false} />
        </mesh>
      )}
    </>
  );
}
