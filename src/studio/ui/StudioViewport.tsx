import { MotionPaths } from './SceneExtras';
import { useEffect, useRef, useState } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { GizmoHelper, GizmoViewport, OrbitControls, OrthographicCamera, PerspectiveCamera } from '@react-three/drei';
import { Box3, Euler, MOUSE, Vector3 } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import { activeObject, objectMatrix, useStudio } from '../store';
import { emptySel, fullSel, selectLoop, selectRing, selectLinked } from '../mesh/select';
import { ekA, ekB } from '../mesh/poly';
import { boxSelectElements, boxSelectObjects, edgeUnder, pickElement, pickObject, pointUnder } from '../pick';
import { cancelModal, confirmModal, modalActive, modalMove, modalWheel } from '../modal';
import { applyLoopCut } from '../operators';
import { beginStroke, dab, endStroke, grabStart, grabTo } from '../sculpt';
import { pickBone, rayAt, view, worldPerPixel } from '../viewCtx';
import { PathTracedView } from '../render/PathTracedView';
import { cameraObject } from '../render/renderScene';
import { PhysicsViews } from '../physics/PhysicsViews';
import { GeoOverlay } from '../geonodes/GeoPanels';
import { BrushCursor, brushCursor, Cursor3D, EditView, FloorGrid, LoopCutPreview, loopHover, MaterialEnvironment, ObjectView, SculptView, sculptRef, TexturePaintView, WeightView } from './Scene';
import { paintDown, paintMove, paintUp } from './paintInput';
import { routeDown, routeMove, routeUp } from '../viewInput';
import { evalDoc } from '../depsgraph';
import { RigExtrasOverlay } from './RigExtrasScene';
import { PrintOverlay } from './PrintOverlay';
import { StudioCollabLayer } from '../../collab/layers';

function CameraRig() {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const req = useStudio((s) => s.viewReq);
  useEffect(() => {
    view.camera = camera;
    view.dom = gl.domElement;
    view.invalidate = invalidate;
  }, [camera, gl, invalidate]);
  useEffect(() => {
    if (controls) view.controls = controls as unknown as typeof view.controls;
  }, [controls]);
  useEffect(() => {
    if (!controls || !req.seq) return;
    const s = useStudio.getState();
    const target = controls.target.clone();
    const dist = camera.position.distanceTo(target) || 150;
    const dirs: Record<string, [number, number, number]> = { front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1] };
    if (dirs[req.kind]) {
      const d = new Vector3(...dirs[req.kind]!);
      camera.position.copy(target.clone().addScaledVector(d, dist));
      camera.up.set(0, 0, 1);
      if (req.kind === 'top' || req.kind === 'bottom') camera.up.set(0, 1, 0);
    } else if (req.kind === 'all' || req.kind === 'frame') {
      const box = new Box3();
      const ids = req.kind === 'frame' && s.selected.length ? s.selected : s.doc.objects.filter((o) => o.visible).map((o) => o.id);
      for (const id of ids) { const m = view.meshes.get(id); if (m) box.expandByObject(m); const b = view.bones.get(id); if (b) for (const p of b.picks) { box.expandByPoint(new Vector3(...p.head).applyMatrix4(b.matrix)); box.expandByPoint(new Vector3(...p.tail).applyMatrix4(b.matrix)); } }
      if (req.kind === 'frame' && s.mode === 'edit') {
        const o = activeObject(s);
        const vs = [...s.sel.v];
        if (o && vs.length) {
          box.makeEmpty();
          const M = objectMatrix(o);
          for (const v of vs) box.expandByPoint(new Vector3(o.mesh.v[v * 3]!, o.mesh.v[v * 3 + 1]!, o.mesh.v[v * 3 + 2]!).applyMatrix4(M));
        }
      }
      if (box.isEmpty()) box.setFromCenterAndSize(new Vector3(), new Vector3(40, 40, 40));
      const c = box.getCenter(new Vector3());
      const r = Math.max(box.getSize(new Vector3()).length() / 2, 2);
      const dir = camera.position.clone().sub(controls.target).normalize();
      controls.target.copy(c);
      camera.position.copy(c.clone().addScaledVector(dir.lengthSq() ? dir : new Vector3(1, -1, 0.8).normalize(), r * 2.8));
      if ('zoom' in camera && (camera as { isOrthographicCamera?: boolean }).isOrthographicCamera) {
        (camera as unknown as { zoom: number; updateProjectionMatrix: () => void }).zoom = Math.min(gl.domElement.clientWidth, gl.domElement.clientHeight) / (r * 2.4);
        (camera as unknown as { updateProjectionMatrix: () => void }).updateProjectionMatrix();
      }
    } else if (req.kind === 'camera' || req.kind === 'cameraToView') {
      const camObj = s.doc.objects.find((o) => o.id === s.doc.activeCamera && o.kind === 'camera') ?? s.doc.objects.find((o) => o.kind === 'camera');
      if (camObj && req.kind === 'camera') {
        const c = cameraObject(camObj, gl.domElement.clientWidth / Math.max(1, gl.domElement.clientHeight));
        camera.position.copy(c.position);
        camera.quaternion.copy(c.quaternion);
        if ((camera as { isPerspectiveCamera?: boolean }).isPerspectiveCamera) {
          (camera as unknown as { fov: number; updateProjectionMatrix: () => void }).fov = c.fov;
          (camera as unknown as { updateProjectionMatrix: () => void }).updateProjectionMatrix();
        }
        const fwd = new Vector3(0, 0, -1).applyQuaternion(c.quaternion);
        controls.target.copy(c.position.clone().addScaledVector(fwd, camObj.camera?.focusDistance ?? 150));
        controls.update();
        invalidate();
        return;
      }
      if (camObj && req.kind === 'cameraToView') {
        const e = new Euler().setFromQuaternion(camera.quaternion, 'XYZ');
        const st = useStudio.getState();
        st.commit('Camera to view', { doc: { ...st.doc, objects: st.doc.objects.map((o) => (o.id === camObj.id ? { ...o, position: [camera.position.x, camera.position.y, camera.position.z], rotation: [e.x, e.y, e.z], camera: { ...o.camera!, target: undefined } } : o)) } });
        return;
      }
    } else if (req.kind === 'toggleOrtho') {
      useStudio.setState((st) => ({ ortho: !st.ortho }));
    }
    camera.lookAt(controls.target);
    controls.update();
    invalidate();
  }, [req, camera, controls, gl, invalidate]);
  return null;
}

function Cameras() {
  const ortho = useStudio((s) => s.ortho);
  const last = useRef<{ pos: Vector3; target: Vector3 } | null>(null);
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  // keep the view when switching between perspective and orthographic
  useEffect(() => {
    if (!controls) return;
    if (last.current) {
      camera.position.copy(last.current.pos);
      controls.target.copy(last.current.target);
      if ((camera as { isOrthographicCamera?: boolean }).isOrthographicCamera) {
        const d = last.current.pos.distanceTo(last.current.target);
        (camera as unknown as { zoom: number; updateProjectionMatrix: () => void }).zoom = 700 / Math.max(d, 1);
        (camera as unknown as { updateProjectionMatrix: () => void }).updateProjectionMatrix();
      }
      camera.up.set(0, 0, 1);
      camera.lookAt(controls.target);
      controls.update();
    }
    return () => {
      last.current = { pos: camera.position.clone(), target: controls.target.clone() };
    };
  }, [ortho, camera, controls]);
  return ortho ? (
    <OrthographicCamera makeDefault near={-50000} far={50000} position={[80, -110, 80]} up={[0, 0, 1]} zoom={4} />
  ) : (
    <PerspectiveCamera makeDefault fov={40} near={0.1} far={100000} position={[80, -110, 80]} up={[0, 0, 1]} />
  );
}

function Objects() {
  const objects = useStudio((s) => evalDoc(s.doc).objects);
  const mode = useStudio((s) => s.mode);
  const active = useStudio((s) => s.active);
  return (
    <>
      {objects.map((o) => <ObjectView key={o.id} o={o} />)}
      {mode === 'edit' && objects.filter((o) => o.id === active && o.kind !== 'armature').map((o) => <EditView key={`e${o.id}`} o={o} />)}
      {mode === 'texture' && objects.filter((o) => o.id === active).map((o) => <TexturePaintView key={`t${o.id}`} o={o} />)}
      {mode === 'weight' && objects.filter((o) => o.id === active).map((o) => <WeightView key={`w${o.id}`} o={o} />)}
      {mode === 'sculpt' && objects.filter((o) => o.id === active).map((o) => <SculptView key={`s${o.id}`} o={o} />)}
    </>
  );
}

/** Local (object) space point / direction for the active object. */
function toLocal(p: Vector3, dir?: Vector3) {
  const o = activeObject();
  if (!o) return { p, d: dir };
  const inv = objectMatrix(o).invert();
  return { p: p.clone().applyMatrix4(inv), d: dir ? dir.clone().transformDirection(inv) : undefined };
}

export function StudioViewport() {
  const wrap = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const leftOrbit = useStudio((s) => s.leftOrbit);
  const mode = useStudio((s) => s.mode);
  const tool = useStudio((s) => s.tool);
  const shading = useStudio((s) => s.shading);
  const [alt, setAlt] = useState(false);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let press: { x: number; y: number; button: number; shift: boolean; ctrl: boolean; alt: boolean } | null = null;
    let stroking: { lastPoint: Vector3 | null; grab: boolean; invert: boolean; smooth: boolean; plane?: { p: Vector3; n: Vector3 } } | null = null;
    const local = (e: PointerEvent | WheelEvent | MouseEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const sculptHit = (x: number, y: number) => {
      const s = useStudio.getState();
      const m = s.active ? view.meshes.get(s.active) : null;
      if (!m) return null;
      const h = rayAt(x, y).intersectObject(m, false)[0];
      if (!h) return null;
      const n = h.face ? h.face.normal.clone().transformDirection(m.matrixWorld) : new Vector3(0, 0, 1);
      return { point: h.point.clone(), normal: n };
    };
    const brushRadiusWorld = (p: Vector3) => useStudio.getState().brush.radius * worldPerPixel(p);

    const doDab = (x: number, y: number, ev: PointerEvent) => {
      const ses = sculptRef.session;
      if (!ses || !stroking) return;
      const s = useStudio.getState();
      if (stroking.grab && stroking.plane) {
        const r = rayAt(x, y).ray;
        const { p, n } = stroking.plane;
        const denom = n.dot(r.direction);
        if (Math.abs(denom) < 1e-6) return;
        const t = p.clone().sub(r.origin).dot(n) / denom;
        const world = r.origin.clone().addScaledVector(r.direction, t);
        const lp = toLocal(world).p;
        grabTo(ses, s.brush, [lp.x, lp.y, lp.z]);
        view.invalidate();
        return;
      }
      const hit = sculptHit(x, y);
      if (!hit) return;
      const R = brushRadiusWorld(hit.point);
      // spacing between dabs
      if (stroking.lastPoint && stroking.lastPoint.distanceTo(hit.point) < R * s.brush.spacing) return;
      const steps = stroking.lastPoint ? Math.min(20, Math.max(1, Math.floor(stroking.lastPoint.distanceTo(hit.point) / (R * s.brush.spacing)))) : 1;
      const from = stroking.lastPoint ?? hit.point;
      const eye = new Vector3();
      view.camera?.getWorldPosition(eye);
      for (let i = 1; i <= steps; i++) {
        const pt = from.clone().lerp(hit.point, i / steps);
        const L = toLocal(pt, eye.clone().sub(pt).normalize());
        const o = activeObject(s)!;
        const scale = (Math.abs(o.scale[0]) + Math.abs(o.scale[1]) + Math.abs(o.scale[2])) / 3 || 1;
        dab(ses, s.brush, [L.p.x, L.p.y, L.p.z], [L.d!.x, L.d!.y, L.d!.z], R / scale, { invert: stroking.invert !== s.brush.invert, smooth: stroking.smooth, pressure: ev.pressure && ev.pointerType === 'pen' ? ev.pressure : 1 });
      }
      stroking.lastPoint = hit.point;
      view.invalidate();
    };

    const finishStroke = () => {
      const ses = sculptRef.session;
      stroking = null;
      if (!ses) return;
      const v = endStroke(ses);
      if (!v) return;
      const s = useStudio.getState();
      const o = s.doc.objects.find((x) => x.id === ses.objId);
      if (!o) return;
      const mesh = { ...o.mesh, v };
      ses.mesh = mesh;
      s.commit(`${s.brush.type[0]!.toUpperCase()}${s.brush.type.slice(1)} stroke`, { doc: { ...s.doc, objects: s.doc.objects.map((x) => (x.id === o.id ? { ...x, mesh } : x)) } });
    };

    const onDown = (e: PointerEvent) => {
      const { x, y } = local(e);
      view.mouse = { x, y };
      const s = useStudio.getState();
      if (modalActive()) {
        e.stopPropagation();
        e.preventDefault();
        if (e.button === 0) confirmModal();
        else cancelModal();
        return;
      }
      // extra tools (grease pencil, Poly Build, bone drag) take the press first
      if (routeDown(x, y, e)) { e.stopPropagation(); e.preventDefault(); el.setPointerCapture(e.pointerId); return; }
      if (e.button === 2) {
        e.preventDefault();
        if (e.shiftKey) {
          // Shift + right click places the 3D cursor
          const p = pointUnder(x, y);
          useStudio.setState({ doc: { ...s.doc, cursor: p } });
          e.stopPropagation();
          return;
        }
        if (s.tool) { useStudio.setState({ tool: null, message: null }); e.stopPropagation(); return; }
        press = { x, y, button: 2, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey };
        return;
      }
      if (e.button !== 0 || (e.altKey && !(s.mode === 'edit')) || s.leftOrbit) return; // let the camera handle it
      if (s.tool === 'loopcut') {
        e.stopPropagation();
        const k = edgeUnder(x, y);
        if (k !== null) applyLoopCut(k, s.loopCuts);
        useStudio.setState({ tool: null, message: null });
        loopHover.set?.(null);
        return;
      }
      if (s.mode === 'texture' || s.mode === 'weight' || s.mode === 'pose' || (s.mode === 'edit' && activeObject(s)?.kind === 'armature')) {
        if (paintDown(x, y, e)) { e.stopPropagation(); el.setPointerCapture(e.pointerId); return; }
        if (s.mode !== 'edit') return; // empty space orbits
      }
      if (s.mode === 'sculpt') {
        const hit = sculptHit(x, y);
        if (!hit || !sculptRef.session) return; // empty space orbits
        e.stopPropagation();
        el.setPointerCapture(e.pointerId);
        const ses = sculptRef.session;
        beginStroke(ses);
        stroking = { lastPoint: null, grab: s.brush.type === 'grab' && !e.shiftKey, invert: e.ctrlKey, smooth: e.shiftKey };
        if (stroking.grab) {
          const L = toLocal(hit.point);
          const o = activeObject(s)!;
          const scale = (Math.abs(o.scale[0]) + Math.abs(o.scale[1]) + Math.abs(o.scale[2])) / 3 || 1;
          grabStart(ses, s.brush, [L.p.x, L.p.y, L.p.z], brushRadiusWorld(hit.point) / scale);
          const n = new Vector3();
          view.camera?.getWorldDirection(n);
          stroking.plane = { p: hit.point.clone(), n };
        } else doDab(x, y, e);
        return;
      }
      press = { x, y, button: 0, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey };
    };

    const onMove = (e: PointerEvent) => {
      const { x, y } = local(e);
      view.mouse = { x, y };
      const s = useStudio.getState();
      if (modalActive()) {
        modalMove(x, y, { shift: e.shiftKey, ctrl: e.ctrlKey });
        return;
      }
      if (routeMove(x, y, e)) return;
      if (stroking) { doDab(x, y, e); return; }
      if (paintMove(x, y, e)) return;
      if (s.mode === 'sculpt') {
        const hit = sculptHit(x, y);
        brushCursor.visible = !!hit;
        if (hit) { brushCursor.point.copy(hit.point); brushCursor.normal.copy(hit.normal); brushCursor.radius = brushRadiusWorld(hit.point); }
        view.invalidate();
      }
      if (s.tool === 'loopcut') loopHover.set?.(edgeUnder(x, y));
      if (press && press.button === 0 && Math.hypot(x - press.x, y - press.y) > 4) setBox({ x0: press.x, y0: press.y, x1: x, y1: y });
    };

    const onUp = (e: PointerEvent) => {
      const { x, y } = local(e);
      if (routeUp(x, y, e)) return;
      if (stroking) { finishStroke(); return; }
      if (paintUp()) return;
      const p = press;
      press = null;
      if (!p) return;
      const s = useStudio.getState();
      if (p.button === 2) {
        if (Math.hypot(x - p.x, y - p.y) < 5) contextMenu.open?.(e.clientX, e.clientY);
        return;
      }
      setBox(null);
      const how: 'set' | 'add' | 'sub' = p.shift ? 'add' : p.ctrl ? 'sub' : 'set';
      if (Math.hypot(x - p.x, y - p.y) > 4) {
        const rect = { x0: p.x, y0: p.y, x1: x, y1: y };
        if (s.mode === 'edit') useStudio.setState({ sel: boxSelectElements(rect, s.selectMode, how) });
        else if (s.mode === 'object') {
          const ids = boxSelectObjects(rect);
          const selected = how === 'set' ? ids : how === 'add' ? [...new Set([...s.selected, ...ids])] : s.selected.filter((i) => !ids.includes(i));
          useStudio.setState({ selected, active: selected.includes(s.active ?? '') ? s.active : selected[selected.length - 1] ?? null });
        }
        return;
      }
      // click
      if (s.mode === 'object') {
        // bones are thin: a click near one selects its armature
        const pb = pickBone(x, y);
        const hit = pickObject(x, y) ?? (pb ? { id: pb.arm } : null);
        if (!hit) { if (!p.shift) useStudio.setState({ selected: [] }); return; }
        if (p.shift) {
          const has = s.selected.includes(hit.id);
          if (has && s.active === hit.id) useStudio.setState({ selected: s.selected.filter((i) => i !== hit.id) });
          else useStudio.setState({ selected: has ? s.selected : [...s.selected, hit.id], active: hit.id });
        } else useStudio.setState({ selected: [hit.id], active: hit.id });
        return;
      }
      if (s.mode === 'edit') {
        const o = activeObject(s);
        if (!o) return;
        if (p.alt) {
          // Alt-click: edge loop; Ctrl+Alt-click: edge ring
          const k = edgeUnder(x, y);
          if (k === null) return;
          useStudio.setState({ sel: p.ctrl ? selectRing(o.mesh, k, s.selectMode) : selectLoop(o.mesh, k, s.selectMode, p.shift ? s.sel : null) });
          return;
        }
        const el2 = pickElement(x, y, s.selectMode);
        if (!el2) { if (!p.shift) useStudio.setState({ sel: emptySel() }); return; }
        const key = el2.kind === 'vert' ? 'v' : el2.kind === 'edge' ? 'e' : 'f';
        const base = p.shift ? new Set<number>(s.sel[key]) : new Set<number>();
        if (p.shift && base.has(el2.id)) base.delete(el2.id);
        else base.add(el2.id);
        useStudio.setState({ sel: fullSel(o.mesh, { ...emptySel(), [key]: base }, s.selectMode) });
      }
    };

    const onWheel = (e: WheelEvent) => {
      const s = useStudio.getState();
      if (modalActive()) {
        e.preventDefault();
        e.stopPropagation();
        modalWheel(e.deltaY);
        return;
      }
      if (s.tool === 'loopcut') {
        e.preventDefault();
        e.stopPropagation();
        useStudio.setState({ loopCuts: Math.max(1, Math.min(64, s.loopCuts + (e.deltaY > 0 ? -1 : 1))) });
      }
    };
    const onContext = (e: MouseEvent) => e.preventDefault();
    const onKey = (e: KeyboardEvent) => setAlt(e.altKey);
    // L: select linked under the pointer (edit mode)
    const onKeyL = (e: KeyboardEvent) => {
      const s = useStudio.getState();
      if (s.mode !== 'edit' || e.key.toLowerCase() !== 'l' || e.ctrlKey || e.metaKey || modalActive()) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const o = activeObject(s);
      if (!o) return;
      const el2 = pickElement(view.mouse.x, view.mouse.y, 'vert') ?? pickElement(view.mouse.x, view.mouse.y, 'edge');
      if (!el2) return;
      const seeds = el2.kind === 'vert' ? [el2.id] : [ekA(el2.id), ekB(el2.id)];
      const linked = selectLinked(o.mesh, s.sel, s.selectMode, seeds);
      const key = s.selectMode === 'vert' ? 'v' : s.selectMode === 'edge' ? 'e' : 'f';
      const merged = e.shiftKey ? new Set([...s.sel[key]].filter((x) => !linked[key].has(x))) : new Set([...s.sel[key], ...linked[key]]);
      useStudio.setState({ sel: fullSel(o.mesh, { ...emptySel(), [key]: merged }, s.selectMode) });
      e.stopPropagation();
    };
    el.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    el.addEventListener('wheel', onWheel, { capture: true, passive: false });
    el.addEventListener('contextmenu', onContext);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('keydown', onKeyL);
    return () => {
      el.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      el.removeEventListener('wheel', onWheel, true);
      el.removeEventListener('contextmenu', onContext);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('keydown', onKeyL);
    };
  }, []);

  const leftAction = leftOrbit || (alt && mode !== 'edit') || mode === 'sculpt' || mode === 'texture' || mode === 'weight' || mode === 'pose' || mode === 'draw' ? MOUSE.ROTATE : (null as unknown as MOUSE);
  return (
    <div ref={wrap} className="absolute inset-0" data-testid="studio-viewport" style={{ cursor: tool === 'loopcut' ? 'crosshair' : undefined }}>
      <Canvas frameloop="always" dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true }} data-testid="studio-canvas">
        <color attach="background" args={['#1d1a22']} />
        <Cameras />
        <hemisphereLight args={['#ffffff', '#3a3344', 1.25]} position={[0, 0, 1]} />
        <directionalLight intensity={1.5} position={[1, -1.5, 2.2]} />
        <directionalLight intensity={0.5} position={[-1.6, -0.6, 0.6]} />
        <directionalLight intensity={0.55} position={[-0.4, 1.8, 1.2]} />
        <MaterialEnvironment />
        {shading === 'rendered' && <PathTracedView />}
        <FloorGrid />
        <PhysicsViews />
        <GeoOverlay />
        <Objects />
        <Cursor3D />
        <LoopCutPreview />
        <RigExtrasOverlay />
        <PrintOverlay />
        <MotionPaths />
        <StudioCollabLayer />
        {(mode === 'sculpt' || mode === 'texture' || mode === 'weight') && <BrushCursor />}
        <OrbitControls makeDefault enableDamping={false} screenSpacePanning zoomToCursor mouseButtons={{ LEFT: leftAction, MIDDLE: MOUSE.ROTATE, RIGHT: null as unknown as MOUSE }} />
        <CameraRig />
        <GizmoHelper alignment="top-right" margin={[60, 60]}>
          <GizmoViewport axisColors={['#ff6b7a', '#7fd36b', '#6ba8ff']} labelColor="#0e0a13" />
        </GizmoHelper>
      </Canvas>
      {box && (
        <div
          className="pointer-events-none absolute border border-dashed border-white/80 bg-white/5"
          style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }}
        />
      )}
    </div>
  );
}

export const contextMenu: { open: ((x: number, y: number) => void) | null } = { open: null };
