import { BedLabels } from '../../w50/BedLabels';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls, TransformControls } from '@react-three/drei';
import { Box3, BoxGeometry, BufferGeometry, CanvasTexture, FrontSide, CircleGeometry, Color, DoubleSide, EdgesGeometry, ExtrudeGeometry, Float32BufferAttribute, LineBasicMaterial, LineSegments, Plane, Shape, Vector2, Vector3, type Mesh, type PerspectiveCamera } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import { useSceneStore } from '../../store/useSceneStore';
import { worldBox } from '../../scene/geometry';
import type { SceneObject, Vec3 } from '../../scene/types';
import type { PrinterPreset } from '../data/printers';
import { thumbnailSource } from '../slice';
import { useSlicerStore } from '../store';
import { GcodeMesh } from './GcodeMesh';
import { PlateContextMenu, type PlateMenuState } from './PlateContextMenu';
import { flattenPlanes, layOnFace, worldNormal } from '../layOnFace';
import { earWorld, invalidEars, withEars } from '../brimEars';
import { objectPlateIndex, plateOrigin } from '../plates';
import { plateSequence, sequenceObjects } from '../slice';
import { defaultHead } from '../extras/sequential';

/** Sequential printing: each object's head-clearance shadow (red where the order cannot avoid a hit) and the gantry height. */
function Clearance({ printer }: { printer: PrinterPreset }) {
  const on = useSlicerStore((s) => s.extras.sequential);
  const objects = useSceneStore((s) => s.objects);
  const data = useMemo(() => {
    if (!on) return null;
    const plan = plateSequence(objects, printer);
    const heights = new Map(sequenceObjects(objects).map((o) => [o.id, o.height]));
    const bad = new Set(plan.problems.flatMap((p) => [p.a, p.b ?? p.a]));
    const items = Object.entries(plan.shadow).map(([id, poly]) => {
      const shape = new Shape(poly.map(([x, y]) => new Vector2(x, y)));
      const h = Math.max(0.5, Math.min(heights.get(id) ?? 1, printer.height));
      const geo = new ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
      return { id, geo, bad: bad.has(id), edges: new EdgesGeometry(geo, 30) };
    });
    return { items, gantry: defaultHead(printer).gantry };
  }, [on, objects, printer]);
  useEffect(() => {
    // the drawn clearance volumes, for tests and screen readers: "<count>:<colliding>"
    document.querySelector('[data-testid="slice-canvas"]')?.setAttribute('data-clearance', data ? `${data.items.length}:${data.items.filter((i) => i.bad).length}` : '');
    return () => data?.items.forEach((i) => { i.geo.dispose(); i.edges.dispose(); });
  }, [data]);
  if (!data) return null;
  return (
    <group name="sequential-clearance">
      {data.items.map((it) => (
        <group key={it.id} userData={{ clearance: it.id, bad: it.bad }}>
          <mesh geometry={it.geo} raycast={() => {}} renderOrder={4}>
            <meshBasicMaterial color={it.bad ? '#ff4d6d' : '#56cfe1'} transparent opacity={0.12} depthWrite={false} />
          </mesh>
          <lineSegments geometry={it.edges} raycast={() => {}}>
            <lineBasicMaterial color={it.bad ? '#ff4d6d' : '#56cfe1'} transparent opacity={0.6} />
          </lineSegments>
        </group>
      ))}
      <mesh position={[0, 0, data.gantry]} raycast={() => {}} renderOrder={5}>
        <planeGeometry args={[printer.bed[0], printer.bed[1]]} />
        <meshBasicMaterial color="#f0b64e" transparent opacity={0.08} depthWrite={false} side={2} />
      </mesh>
    </group>
  );
}

/** Crisp Bambu-style plate index number ("01", "02"...) rendered at the front-right corner of each plate. */
function PlateBadge({ index, active, locked, pos }: { index: number; active: boolean; locked?: boolean; pos: [number, number, number] }) {
  const tex = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 64;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 128, 64);
      ctx.font = 'bold 42px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = locked ? '#f59e0b' : active ? '#22c55e' : '#8b7da6';
      const label = `${String(index + 1).padStart(2, '0')}${locked ? ' 🔒' : ''}`;
      ctx.fillText(label, 8, 34);
    }
    const t = new CanvasTexture(c);
    t.needsUpdate = true;
    return t;
  }, [index, active, locked]);
  useEffect(() => () => { tex.dispose(); }, [tex]);
  return (
    <mesh position={pos} raycast={() => {}} renderOrder={2}>
      <planeGeometry args={[36, 18]} />
      <meshBasicMaterial map={tex} transparent depthWrite={false} side={DoubleSide} />
    </mesh>
  );
}

/** Build plate with a 10 mm grid and the build volume outline (at [ox, oy]). */
function Bed({
  printer,
  origin = [0, 0],
  index = 0,
  active = true,
  locked = false,
  onSelect,
}: {
  printer: PrinterPreset;
  origin?: [number, number];
  index?: number;
  active?: boolean;
  locked?: boolean;
  onSelect?: () => void;
}) {
  const [W, D] = printer.bed;
  const H = printer.height;
  const round = printer.shape === 'elliptic';
  const grid = useMemo(() => {
    const pts: number[] = [];
    const step = 10;
    for (let x = -W / 2; x <= W / 2 + 1e-6; x += step) pts.push(x, -D / 2, 0.01, x, D / 2, 0.01);
    for (let y = -D / 2; y <= D / 2 + 1e-6; y += step) pts.push(-W / 2, y, 0.01, W / 2, y, 0.01);
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pts, 3));
    return g;
  }, [W, D]);
  const border = useMemo(() => {
    const e = new EdgesGeometry(new BoxGeometry(W, D, 0.2));
    return e;
  }, [W, D]);
  const volume = useMemo(() => {
    const e = new EdgesGeometry(new BoxGeometry(W, D, H));
    const l = new LineSegments(e, new LineBasicMaterial({ color: active ? '#6e57a0' : '#3d314d', transparent: true, opacity: active ? 0.65 : 0.25 }));
    l.position.set(0, 0, H / 2);
    l.raycast = () => {};
    return l;
  }, [W, D, H, active]);
  const circle = useMemo(() => new CircleGeometry(W / 2, 96), [W]);
  useEffect(() => () => { grid.dispose(); border.dispose(); volume.geometry.dispose(); circle.dispose(); }, [grid, border, volume, circle]);
  return (
    <group position={[origin[0], origin[1], 0]}>
      {round ? (
        <mesh
          geometry={circle}
          position={[0, 0, -0.05]}
          renderOrder={-1}
          onClick={(e) => { if (onSelect) { e.stopPropagation(); onSelect(); } }}
        >
          <meshBasicMaterial color={active ? '#4a3a63' : '#2d233d'} transparent opacity={active ? 0.2 : 0.1} depthWrite={false} side={DoubleSide} />
        </mesh>
      ) : (
        <mesh
          position={[0, 0, -0.05]}
          renderOrder={-1}
          onClick={(e) => { if (onSelect) { e.stopPropagation(); onSelect(); } }}
        >
          <planeGeometry args={[W, D]} />
          <meshBasicMaterial color={active ? '#4a3a63' : '#2d233d'} transparent opacity={active ? 0.2 : 0.1} depthWrite={false} side={DoubleSide} />
        </mesh>
      )}
      <lineSegments geometry={grid} raycast={() => {}}>
        <lineBasicMaterial color={active ? '#645282' : '#413554'} transparent opacity={active ? 0.6 : 0.35} />
      </lineSegments>
      <lineSegments geometry={border} position={[0, 0, 0.05]} raycast={() => {}}>
        <lineBasicMaterial color={locked ? '#f59e0b' : active ? '#22c55e' : '#524468'} transparent opacity={active ? 0.95 : 0.5} />
      </lineSegments>
      <primitive object={volume} />
      <PlateBadge index={index} active={active} locked={locked} pos={[W / 2 + 20, -D / 2 + 12, 0.2]} />
      {active && printer.id === 'bcn3d-w50' && <BedLabels bed={printer.bed} />}
    </group>
  );
}

// Bambu's FLATTEN_COLOR {0.96, 0.93, 0.93, 0.5} and FLATTEN_HOVER_COLOR {1, 1, 1, 0.75} (GLGizmoBase.cpp).
const FLATTEN_COLOR = new Color(0.96, 0.93, 0.93);
const FLATTEN_HOVER_COLOR = new Color(1, 1, 1);

/** Lay on Face, convex hull mode: the offered planes drawn on the selected object; click one to lay it down. */
function LayPlanes({ o, position }: { o: SceneObject; position: Vec3 }) {
  const { planes } = useMemo(() => flattenPlanes(o), [o]);
  const [hover, setHover] = useState(-1);
  const geos = useMemo(() => planes.map((p) => {
    const g = new BufferGeometry();
    const pos: number[] = [];
    for (let i = 1; i < p.outline.length - 1; i++) for (const v of [p.outline[0]!, p.outline[i]!, p.outline[i + 1]!]) pos.push(v.x, v.y, v.z);
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.computeBoundingSphere();
    return g;
  }), [planes]);
  useEffect(() => () => geos.forEach((g) => g.dispose()), [geos]);
  useEffect(() => {
    const el = document.querySelector('[data-testid="slice-canvas"]');
    el?.setAttribute('data-lay-planes', String(planes.length));
    return () => el?.removeAttribute('data-lay-planes');
  }, [planes]);
  useEffect(() => setHover(-1), [o]);
  return (
    <group position={position} rotation={o.rotation} scale={o.scale} name="lay-planes">
      {geos.map((g, i) => (
        <mesh
          key={i}
          geometry={g}
          renderOrder={10}
          userData={{ layPlane: i }}
          onPointerMove={(e) => { if (e.nativeEvent.ctrlKey) return; e.stopPropagation(); if (hover !== i) setHover(i); }}
          onPointerOut={() => setHover((h) => (h === i ? -1 : h))}
          onPointerDown={(e) => {
            if (e.button !== 0 || e.nativeEvent.ctrlKey) return;
            e.stopPropagation();
            layOnFace(o, worldNormal(o, planes[i]!.normal));
          }}
        >
          <meshBasicMaterial
            color={i === hover ? FLATTEN_HOVER_COLOR : FLATTEN_COLOR}
            transparent
            opacity={i === hover ? 0.75 : 0.5}
            side={FrontSide}
            depthTest={false}
            depthWrite={false}
          />
        </mesh>
      ))}
    </group>
  );
}

/** Objects of the Model workspace on the plate; supports XY drag, 3D Move/Rotate/Scale gizmo, Lay on Face, Cut plane, and Measure. */
function PlateObjects({ printer, onObjectContextMenu }: { printer: PrinterPreset; onObjectContextMenu: (o: SceneObject, x: number, y: number) => void }) {
  const objects = useSceneStore((s) => s.objects);
  const selectedIds = useSceneStore((s) => s.selectedIds);
  const selected = useSlicerStore((s) => s.selected);
  const plates = useSlicerStore((s) => s.plates);
  const tool = useSlicerStore((s) => s.tool);
  const layMode = useSlicerStore((s) => s.layMode);
  const [layTri, setLayTri] = useState<BufferGeometry | null>(null);
  useEffect(() => () => { layTri?.dispose(); }, [layTri]);
  useEffect(() => { if (tool !== 'lay' || layMode !== 'triangle') setLayTri(null); }, [tool, layMode]);
  const cutZ = useSlicerStore((s) => s.cutZ);
  const measurePts = useSlicerStore((s) => s.measurePts);
  const set = useSlicerStore((s) => s.set);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const invalidate = useThree((s) => s.invalidate);
  const [drag, setDrag] = useState<{ id: string; start: Vector3; offset: Vector3 } | null>(null);
  const meshMap = useRef<Map<string, Mesh>>(new Map());
  const [gizmoMesh, setGizmoMesh] = useState<Mesh | null>(null);
  const plane = useMemo(() => new Plane(new Vector3(0, 0, 1), 0), []);
  const minZ = useMemo(() => {
    let z = Infinity;
    for (const o of objects) if (o.visible && o.role !== 'negative') z = Math.min(z, worldBox(o).min.z);
    return Number.isFinite(z) ? z : 0;
  }, [objects]);

  const gizmoMode = tool === 'move' ? 'translate' : tool === 'rotate' ? 'rotate' : tool === 'scale' ? 'scale' : null;
  const selectedObj = objects.find((o) => o.id === selected && o.visible) ?? null;

  useEffect(() => {
    if (!selected || !gizmoMode) {
      setGizmoMesh(null);
      return;
    }
    const id = requestAnimationFrame(() => {
      const m = meshMap.current.get(selected) ?? null;
      setGizmoMesh(m && m.parent ? m : null);
      invalidate();
    });
    return () => cancelAnimationFrame(id);
  }, [selected, gizmoMode, objects, invalidate]);

  const [W, D] = printer.bed;
  const outside = (o: SceneObject) => {
    const b = worldBox(o);
    const pIdx = objectPlateIndex(o, plates, printer);
    const [ox, oy] = plateOrigin(pIdx, printer);
    return b.min.x < ox - W / 2 || b.max.x > ox + W / 2 || b.min.y < oy - D / 2 || b.max.y > oy + D / 2 || b.max.z - minZ > printer.height;
  };
  const onDown = (o: SceneObject) => (e: ThreeEvent<PointerEvent>) => {
    if (e.button !== 0) return;
    const pIdx = objectPlateIndex(o, plates, printer);
    const isLocked = !!plates[pIdx]?.locked;
    if (tool === 'lay') {
      // A plane of the selected object under the cursor takes the click (Bambu picks planes ahead of the mesh).
      if (e.intersections.some((i) => i.object.userData.layPlane !== undefined)) return;
      e.stopPropagation();
      set({ selected: o.id, activePlate: pIdx });
      useSceneStore.getState().select([o.id]);
      // Triangular facet mode: the clicked triangle goes down. Convex hull mode: only a highlighted plane does.
      if (layMode === 'triangle' && o.id === selected && e.face && !isLocked && !e.nativeEvent.ctrlKey) {
        layOnFace(o, worldNormal(o, e.face.normal));
        setLayTri(null);
      }
      return;
    }
    e.stopPropagation();
    // Brim ears: left click on the selected model adds an ear at that spot on the first layer.
    if (tool === 'ears' && o.id === selected && !isLocked) {
      const ears = useSlicerStore.getState().ears;
      const next = withEars(o, [[e.point.x, e.point.y]], ears.diameter / 2);
      useSceneStore.getState().updateObject('Add brim ear', o.id, { slice: { ...(o.slice ?? {}), ears: next } });
      return;
    }
    if (tool === 'measure') {
      const pt: [number, number, number] = [e.point.x, e.point.y, e.point.z + minZ];
      set({ measurePts: measurePts.length >= 2 ? [pt] : [...measurePts, pt] });
      return;
    }
    // Bambu: Ctrl+click adds / removes an object from the selection (Shift+click adds too).
    if ((e.nativeEvent.ctrlKey || e.nativeEvent.metaKey || e.nativeEvent.shiftKey) && tool === 'select') {
      const sc = useSceneStore.getState();
      const cur = sc.selectedIds.length ? sc.selectedIds : selected ? [selected] : [];
      const has = cur.includes(o.id);
      const next = e.nativeEvent.shiftKey && !e.nativeEvent.ctrlKey ? (has ? cur : [...cur, o.id]) : has ? cur.filter((id) => id !== o.id) : [...cur, o.id];
      sc.select(next);
      set({ selected: next.includes(o.id) ? o.id : next[0] ?? null, activePlate: pIdx });
      return;
    }
    set({ selected: o.id, activePlate: pIdx });
    useSceneStore.getState().select([o.id]);
    // When a 3D transform gizmo is active or the plate is locked, skip XY-plane drag
    if (gizmoMode || isLocked) return;
    const hit = new Vector3();
    if (!e.ray.intersectPlane(plane, hit)) return;
    (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
    if (controls) controls.enabled = false;
    setDrag({ id: o.id, start: hit, offset: new Vector3() });
  };
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    if (!drag) return;
    const hit = new Vector3();
    if (!e.ray.intersectPlane(plane, hit)) return;
    setDrag({ ...drag, offset: hit.sub(drag.start) });
  };
  const onUp = () => {
    if (!drag) return;
    if (controls) controls.enabled = true;
    const { id, offset } = drag;
    setDrag(null);
    if (offset.lengthSq() < 0.01) return;
    const o = useSceneStore.getState().objects.find((x) => x.id === id);
    if (o) useSceneStore.getState().updateObject('Move on plate', id, { position: [o.position[0] + offset.x, o.position[1] + offset.y, o.position[2]] });
  };

  const commitGizmo = () => {
    if (controls) controls.enabled = true;
    if (!gizmoMesh || !selectedObj) return;
    const pos = gizmoMesh.position.toArray() as Vec3;
    const rot: Vec3 = [gizmoMesh.rotation.x, gizmoMesh.rotation.y, gizmoMesh.rotation.z];
    const scl = gizmoMesh.scale.toArray() as Vec3;
    const same = (a: Vec3, b: Vec3) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-6);
    if (same(pos, selectedObj.position) && same(rot, selectedObj.rotation) && same(scl, selectedObj.scale)) return;
    const label = gizmoMode === 'translate' ? 'Move' : gizmoMode === 'rotate' ? 'Rotate' : 'Scale';
    useSceneStore.getState().updateObject(label, selectedObj.id, { position: pos, rotation: rot, scale: scl });
  };

  const cutBox = tool === 'cut' && selectedObj ? worldBox(selectedObj) : null;
  const measureLineGeo = useMemo(() => {
    if (measurePts.length !== 2) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([...measurePts[0]!, ...measurePts[1]!], 3));
    return g;
  }, [measurePts]);
  useEffect(() => () => { measureLineGeo?.dispose(); }, [measureLineGeo]);

  return (
    <group position={[0, 0, -minZ]} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp}>
      {objects.filter((o) => o.visible).map((o) => {
        const d = drag?.id === o.id ? drag.offset : null;
        const neg = o.role === 'negative';
        const helper = o.slice?.role && o.slice.role !== 'normal' ? o.slice.role : null;
        const helperColor = helper === 'blocker' ? '#ff4d6d' : helper === 'enforcer' ? '#2ec4b6' : '#4cc9f0';
        const bad = !neg && !helper && outside(o);
        return (
          <mesh
            key={o.id}
            geometry={o.geometry}
            position={[o.position[0] + (d?.x ?? 0), o.position[1] + (d?.y ?? 0), o.position[2]]}
            rotation={o.rotation}
            scale={o.scale}
            onPointerDown={onDown(o)}
            onPointerMove={tool === 'lay' && layMode === 'triangle' && o.id === selected ? (e) => {
              if (e.faceIndex == null || e.nativeEvent.ctrlKey) return;
              // Bambu: the hovered triangle in world space, nudged 0.05 along its normal, drawn in the hover colour.
              const p = o.geometry.getAttribute('position').array as ArrayLike<number>;
              const m = e.object.matrixWorld;
              const n = worldNormal(o, e.face!.normal).multiplyScalar(0.05);
              const out: number[] = [];
              for (let k = 0; k < 3; k++) {
                const b = e.faceIndex * 9 + k * 3;
                const v = new Vector3(p[b]!, p[b + 1]!, p[b + 2]!).applyMatrix4(m).add(n);
                out.push(v.x, v.y, v.z + minZ);
              }
              const g = new BufferGeometry();
              g.setAttribute('position', new Float32BufferAttribute(out, 3));
              setLayTri(g);
            } : undefined}
            onPointerOut={tool === 'lay' && layMode === 'triangle' ? () => setLayTri(null) : undefined}
            onContextMenu={(e) => {
              // an ear under the cursor takes the right click (deletes it), even behind the model
              if (tool === 'ears' && e.intersections.some((i) => i.object.userData.ear !== undefined)) return;
              e.stopPropagation();
              e.nativeEvent.preventDefault();
              set({ selected: o.id });
              // keep a multi-selection that includes this object (Bambu's menu then acts on all of them)
              if (!useSceneStore.getState().selectedIds.includes(o.id)) useSceneStore.getState().select([o.id]);
              onObjectContextMenu(o, e.nativeEvent.clientX, e.nativeEvent.clientY);
            }}
            ref={(m: Mesh | null) => {
              if (m) {
                m.userData.objectId = o.id;
                meshMap.current.set(o.id, m);
              } else {
                meshMap.current.delete(o.id);
              }
            }}
          >
            <meshStandardMaterial
              vertexColors={!bad && !helper}
              color={bad ? '#ff5d6c' : neg ? '#ff4d4d' : helper ? helperColor : '#ffffff'}
              transparent={neg || !!helper}
              opacity={neg ? 0.35 : helper ? 0.45 : 1}
              roughness={0.55}
              metalness={0.05}
              emissive={selected === o.id || (selectedIds.length > 1 && selectedIds.includes(o.id)) ? new Color('#3a2350') : new Color('#000000')}
            />
          </mesh>
        );
      })}
      {tool === 'lay' && layMode === 'hull' && selectedObj && !plates[objectPlateIndex(selectedObj, plates, printer)]?.locked && (
        <LayPlanes key={selectedObj.id} o={selectedObj} position={selectedObj.position} />
      )}
      {tool === 'ears' && selectedObj && <EarMarks o={selectedObj} minZ={minZ} />}
      {layTri && (
        <mesh geometry={layTri} raycast={() => {}} renderOrder={10}>
          <meshBasicMaterial color={FLATTEN_HOVER_COLOR} transparent opacity={0.75} side={DoubleSide} depthWrite={false} />
        </mesh>
      )}
      {gizmoMode && gizmoMesh && selectedObj && gizmoMesh.userData.objectId === selectedObj.id && gizmoMesh.parent && (
        <TransformControls
          object={gizmoMesh}
          mode={gizmoMode}
          size={0.85}
          onMouseDown={() => { if (controls) controls.enabled = false; }}
          onMouseUp={commitGizmo}
          onObjectChange={() => invalidate()}
        />
      )}
      {cutBox && (
        <mesh
          position={[(cutBox.min.x + cutBox.max.x) / 2, (cutBox.min.y + cutBox.max.y) / 2, cutZ]}
          raycast={() => {}}
          renderOrder={6}
        >
          <planeGeometry args={[Math.max(30, cutBox.max.x - cutBox.min.x + 24), Math.max(30, cutBox.max.y - cutBox.min.y + 24)]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.28} side={DoubleSide} depthWrite={false} />
        </mesh>
      )}
      {measurePts.map((p, idx) => (
        <mesh key={idx} position={p} raycast={() => {}} renderOrder={7}>
          <sphereGeometry args={[1.6, 16, 16]} />
          <meshBasicMaterial color="#facc15" depthTest={false} />
        </mesh>
      ))}
      {measureLineGeo && (
        <lineSegments geometry={measureLineGeo} raycast={() => {}} renderOrder={7}>
          <lineBasicMaterial color="#facc15" depthTest={false} />
        </lineSegments>
      )}
    </group>
  );
}

/** No-travel zones as red boxes (plate coordinates). */
function Zones({ printer }: { printer: PrinterPreset }) {
  const zones = useSlicerStore((s) => s.extras.zones);
  return (
    <group>
      {zones.map((z) => {
        const z0 = Math.max(0, Math.min(z.z0, z.z1)), z1 = Math.min(printer.height, Math.max(z.z0, z.z1));
        const h = Math.max(0.2, z1 - z0);
        return (
          <mesh key={z.id} position={[z.x, z.y, z0 + h / 2]} raycast={() => {}} renderOrder={3}>
            <boxGeometry args={[Math.max(0.5, z.w), Math.max(0.5, z.d), h]} />
            <meshBasicMaterial color="#ff4d6d" transparent opacity={0.16} depthWrite={false} />
          </mesh>
        );
      })}
    </group>
  );
}

function Framing({ printer }: { printer: PrinterPreset }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const invalidate = useThree((s) => s.invalidate);
  const activePlate = useSlicerStore((s) => s.activePlate);
  const plateFocusNonce = useSlicerStore((s) => s.plateFocusNonce);
  const view = useSlicerStore((s) => s.view);
  const key = `${printer.bed[0]}x${printer.bed[1]}x${printer.height}`;
  useEffect(() => {
    const r = Math.max(printer.bed[0], printer.bed[1], printer.height * 0.8);
    const [ox, oy] = view === 'prepare' ? plateOrigin(activePlate, printer) : [0, 0];
    camera.up.set(0, 0, 1);
    camera.position.set(ox + r * 0.35, oy - r * 1.75, r * 1.35);
    camera.near = 0.5;
    camera.far = r * 80;
    camera.updateProjectionMatrix();
    controls?.target.set(ox, oy, printer.height * 0.15);
    controls?.update();
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, controls, plateFocusNonce, view]);
  return null;
}

/**
 * Bambu Studio's camera views (Ctrl+0 default, 1 top, 2 bottom, 3 front, 4 behind, 5 left, 6 right, 7 isometric)
 * and Z (fit to the selection, or to the scene when nothing is selected).
 */
function CameraViews({ printer }: { printer: PrinterPreset }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const invalidate = useThree((s) => s.invalidate);
  const req = useSlicerStore((s) => s.camRequest);
  useEffect(() => {
    if (!req || !controls) return;
    const st = useSlicerStore.getState();
    if (req.kind === 'default') { st.set({ plateFocusNonce: st.plateFocusNonce + 1 }); return; }
    const sc = useSceneStore.getState();
    const visible = sc.objects.filter((o) => o.visible);
    const ids = new Set(sc.selectedIds.length ? sc.selectedIds : st.selected ? [st.selected] : []);
    const chosen = visible.filter((o) => ids.has(o.id));
    let minZ = Infinity;
    for (const o of visible) if (o.role !== 'negative') minZ = Math.min(minZ, worldBox(o).min.z);
    if (!Number.isFinite(minZ)) minZ = 0;
    const box = new Box3();
    for (const o of req.kind === 'fit' && chosen.length ? chosen : visible) box.union(worldBox(o));
    const [ox, oy] = st.view === 'prepare' ? plateOrigin(st.activePlate, printer) : [0, 0];
    if (box.isEmpty() || req.kind !== 'fit') box.set(new Vector3(ox - printer.bed[0] / 2, oy - printer.bed[1] / 2, 0), new Vector3(ox + printer.bed[0] / 2, oy + printer.bed[1] / 2, 0));
    else box.translate(new Vector3(0, 0, -minZ));
    const centre = box.getCenter(new Vector3());
    const radius = Math.max(10, box.getSize(new Vector3()).length() / 2);
    const fov = 'fov' in camera ? ((camera as { fov: number }).fov * Math.PI) / 180 : Math.PI / 4;
    const dist = (radius / Math.sin(fov / 2)) * (req.kind === 'fit' ? 1.25 : 1.05);
    const dirs: Record<string, [number, number, number]> = {
      top: [0, -0.002, 1], bottom: [0, 0.002, -1], front: [0, -1, 0], rear: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0], iso: [1, -1, 1],
    };
    const d = req.kind === 'fit' ? camera.position.clone().sub(controls.target).normalize() : new Vector3(...dirs[req.kind]!).normalize();
    camera.position.copy(centre).addScaledVector(d, dist);
    camera.up.set(0, 0, 1);
    camera.far = Math.max(camera.far, dist * 20);
    camera.updateProjectionMatrix();
    controls.target.copy(centre);
    controls.update();
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req]);
  return null;
}

/** Brim ear discs of the object under the ears tool; right click one to delete it (Bambu). */
function EarMarks({ o, minZ }: { o: SceneObject; minZ: number }) {
  const ears = o.slice?.ears ?? [];
  const bad = new Set(invalidEars(o));
  return (
    <group position={[0, 0, -minZ]}>
      {ears.map((ear, i) => {
        const c = earWorld(o, ear.p);
        return (
          <mesh key={i} position={[c.x, c.y, c.z + 0.15]} rotation={[Math.PI / 2, 0, 0]} renderOrder={11} userData={{ ear: i }}
            onContextMenu={(e) => {
              e.stopPropagation();
              e.nativeEvent.preventDefault();
              const left = ears.filter((_, k) => k !== i);
              useSceneStore.getState().updateObject('Delete brim ear', o.id, { slice: { ...(o.slice ?? {}), ears: left.length ? left : undefined } });
            }}>
            <cylinderGeometry args={[ear.r, ear.r, 0.3, 32]} />
            <meshBasicMaterial color={bad.has(i) ? '#ff5050' : '#4cc9f0'} transparent opacity={0.6} depthTest={false} depthWrite={false} />
          </mesh>
        );
      })}
    </group>
  );
}

/** Lets slicing grab thumbnails of the plate (square crop of the canvas). */
function Thumbnailer() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    thumbnailSource.capture = (w, h) => {
      try {
        gl.render(scene, camera);
        const src = gl.domElement;
        const side = Math.min(src.width, src.height);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(src, (src.width - side) / 2, (src.height - side) / 2, side, side, 0, 0, w, h);
        return c.toDataURL('image/png').split(',')[1] ?? null;
      } catch {
        return null;
      }
    };
    return () => {
      thumbnailSource.capture = null;
    };
  }, [gl, scene, camera]);
  return null;
}

export function SliceCanvas() {
  const printer = useSlicerStore((s) => s.printer());
  const view = useSlicerStore((s) => s.view);
  const hasResult = useSlicerStore((s) => !!s.result);
  const plates = useSlicerStore((s) => s.plates);
  const activePlate = useSlicerStore((s) => s.activePlate);
  const selectPlate = useSlicerStore((s) => s.selectPlate);
  const set = useSlicerStore((s) => s.set);
  const ref = useRef<HTMLDivElement>(null);
  const rightDown = useRef<{ x: number; y: number } | null>(null);
  const handledMeshMenu = useRef(false);
  const [menu, setMenu] = useState<PlateMenuState | null>(null);

  const openMenuIfTap = (x: number, y: number, objectId: string | null) => {
    const start = rightDown.current;
    if (start && Math.hypot(x - start.x, y - start.y) > 6) return;
    setMenu({ x, y, objectId });
  };

  useEffect(() => {
    const onOpen = (e: Event) => {
      const det = (e as CustomEvent<{ x?: number; y?: number; objectId?: string | null }>).detail;
      setMenu({ x: det?.x ?? 260, y: det?.y ?? 120, objectId: det?.objectId ?? useSlicerStore.getState().selected });
    };
    window.addEventListener('slice:open-menu', onOpen);
    return () => window.removeEventListener('slice:open-menu', onOpen);
  }, []);

  return (
    <div
      ref={ref}
      className="absolute inset-0"
      data-testid="slice-canvas"
      onPointerDown={(e) => {
        if (e.button === 2) {
          rightDown.current = { x: e.clientX, y: e.clientY };
          handledMeshMenu.current = false;
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (handledMeshMenu.current) {
          handledMeshMenu.current = false;
          return;
        }
        if (view === 'prepare') openMenuIfTap(e.clientX, e.clientY, null);
      }}
    >
      <Canvas
        frameloop="demand"
        dpr={[1, 2]}
        gl={{ antialias: true, preserveDrawingBuffer: true }}
        camera={{ fov: 35, near: 1, far: 20000, position: [80, -350, 280], up: [0, 0, 1] }}
        onPointerMissed={(e) => e.type === 'click' && set({ selected: null })}
      >
        <color attach="background" args={['#120d18']} />
        <hemisphereLight args={['#ffffff', '#2a2233', 1.3]} position={[0, 0, 1]} />
        <directionalLight intensity={1.7} position={[1, -1.5, 2.2]} />
        <directionalLight intensity={0.55} position={[-1.6, -0.6, 0.6]} />
        <directionalLight intensity={0.6} position={[-0.4, 1.8, 1.2]} />
        {view === 'preview' && hasResult ? (
          <>
            <Bed printer={printer} index={activePlate} active />
            <GcodeMesh printer={printer} />
          </>
        ) : (
          <>
            {plates.map((p, i) => (
              <Bed
                key={p.id}
                printer={printer}
                origin={plateOrigin(i, printer)}
                index={i}
                active={i === activePlate}
                locked={p.locked}
                onSelect={() => selectPlate(i)}
              />
            ))}
            <PlateObjects
              printer={printer}
              onObjectContextMenu={(o, x, y) => {
                handledMeshMenu.current = true;
                openMenuIfTap(x, y, o.id);
              }}
            />
          </>
        )}
        <Zones printer={printer} />
        {view === 'prepare' && <Clearance printer={printer} />}
        <OrbitControls
          makeDefault
          enableDamping={false}
          screenSpacePanning
          zoomToCursor
          minDistance={2}
          maxDistance={6000}
          onChange={(e) => {
            // near plane follows the zoom so close-ups do not clip into the model
            const c = e?.target as OrbitControlsImpl | undefined;
            if (!c) return;
            const cam = c.object as PerspectiveCamera;
            const near = Math.min(5, Math.max(0.05, cam.position.distanceTo(c.target) * 0.02));
            if (Math.abs(cam.near - near) > near * 0.05) {
              cam.near = near;
              cam.updateProjectionMatrix();
            }
          }}
        />
        <Framing printer={printer} />
        <CameraViews printer={printer} />
        <Thumbnailer />
      </Canvas>
      <PlateContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}
