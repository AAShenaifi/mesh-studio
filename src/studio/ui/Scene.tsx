import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  BufferGeometry, Color, DoubleSide, EdgesGeometry, Float32BufferAttribute, GridHelper, Mesh, MeshPhysicalMaterial, MeshStandardMaterial,
  PMREMGenerator, RingGeometry, Vector3, Matrix4, Uint32BufferAttribute, MeshBasicMaterial, type LineBasicMaterial, type Material,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import '../../scene/geometry';
import { ek, faceOf, nFaces, nVerts, topo, triangulateFace, type Poly } from '../mesh/poly';
import { edgeRing } from '../mesh/select';
import { edgePositions, renderGeometry, sculptGeometry, useEvaluated } from '../eval';
import { objectMatrix, useStudio } from '../store';
import { buildSession, setPositions, type SculptSession } from '../sculpt';
import { view } from '../viewCtx';
import type { StudioMaterial, StudioObject, StudioTexture } from '../types';
import { onTexturesChanged, threeTexture } from '../textures';
import { decorateMaterial } from '../materialMaps';
import { bboneJoints, boneFrames, posedSegments, boneLength } from '../rig';
import { ImageView, shapeLines } from './SceneExtras';
import { CurveView, GPencilView } from './RigExtrasScene';

export const SEL = '#ff9a2e';
export const ACTIVE = '#ffd27a';

/** Registers a mesh for picking under `key` while mounted. */
function useRegister(key: string, ref: React.RefObject<Mesh | null>, triFace?: Uint32Array) {
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    view.meshes.set(key, m);
    if (triFace) view.triFace.set(key, triFace);
    return () => {
      if (view.meshes.get(key) === m) view.meshes.delete(key);
      view.triFace.delete(key);
    };
  });
}

/** Bumps when a texture finishes loading or a bake becomes possible. */
function useTextureTick() {
  const [tick, setTick] = useState(0);
  useEffect(() => onTexturesChanged(() => setTick((t) => t + 1)), []);
  return tick;
}

function useMaterials(o: StudioObject, shading: 'wire' | 'solid' | 'material' | 'rendered', mats: StudioMaterial[]): Material[] {
  const textures = useStudio((s) => s.doc.textures);
  const tick = useTextureTick();
  const list = useMemo(() => {
    const texs: StudioTexture[] = textures ?? [];
    return (o.materials.length ? o.materials : ['']).map((id) => {
      const m = mats.find((x) => x.id === id) ?? mats[0];
      if ((shading === 'material' || shading === 'rendered') && m) {
        const mat = new MeshPhysicalMaterial({
          color: new Color(m.color), metalness: m.metalness, roughness: m.roughness, emissive: new Color(m.emissive), emissiveIntensity: m.emissiveStrength,
          transmission: m.transmission, ior: m.ior, opacity: m.opacity, transparent: m.opacity < 1 || m.transmission > 0, clearcoat: m.clearcoat, side: DoubleSide,
          thickness: m.transmission > 0 ? 2 : 0,
        });
        decorateMaterial(mat, m, texs);
        return mat;
      }
      // solid shading shows painted textures too (like Blender's Texture colour option)
      const t = m?.map ? texs.find((x) => x.id === m.map) : undefined;
      return new MeshStandardMaterial({ color: new Color(t ? '#ffffff' : m?.color ?? '#b9b4c8'), map: t ? threeTexture(t) : null, roughness: 0.62, metalness: 0.02, side: DoubleSide, wireframe: shading === 'wire', polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.materials, shading, mats, textures, tick]);
  useEffect(() => () => list.forEach((m) => m.dispose()), [list]);
  return list;
}

/** Lights, cameras and empties: line icons plus a small pickable handle. */
function HelperView({ o }: { o: StudioObject }) {
  const selected = useStudio((s) => s.selected.includes(o.id));
  const active = useStudio((s) => s.active === o.id);
  const isActiveCam = useStudio((s) => s.doc.activeCamera === o.id);
  const ref = useRef<Mesh>(null);
  useRegister(o.id, ref);
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const color = active ? ACTIVE : selected ? SEL : o.kind === 'light' ? '#ffe9a8' : '#d8d2e2';
  const lines = useMemo(() => {
    const p: number[] = [];
    const L = o.light;
    if (o.kind === 'camera') {
      const d = 14, w = 7, h = 4.5;
      const c = [[-w, -h, -d], [w, -h, -d], [w, h, -d], [-w, h, -d]];
      for (const q of c) p.push(0, 0, 0, ...q);
      for (let i = 0; i < 4; i++) p.push(...c[i]!, ...c[(i + 1) % 4]!);
      p.push(-w * 0.6, h + 0.6, -d, w * 0.6, h + 0.6, -d, w * 0.6, h + 0.6, -d, 0, h + 3.5, -d, 0, h + 3.5, -d, -w * 0.6, h + 0.6, -d);
    } else if (o.kind === 'empty') {
      p.push(-6, 0, 0, 6, 0, 0, 0, -6, 0, 0, 6, 0, 0, 0, -6, 0, 0, 6);
    } else if (L) {
      const r = 3;
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2, b = ((i + 1) / 24) * Math.PI * 2;
        p.push(Math.cos(a) * r, Math.sin(a) * r, 0, Math.cos(b) * r, Math.sin(b) * r, 0);
      }
      if (L.type === 'sun' || L.type === 'spot') p.push(0, 0, 0, 0, 0, -30);
      if (L.type === 'sun') for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; p.push(Math.cos(a) * 4.5, Math.sin(a) * 4.5, 0, Math.cos(a) * 7, Math.sin(a) * 7, 0); }
      if (L.type === 'spot') {
        const len = 30, rr = Math.tan((L.spotSize * Math.PI) / 360) * len;
        for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2; p.push(0, 0, 0, Math.cos(a) * rr, Math.sin(a) * rr, -len); }
        for (let i = 0; i < 32; i++) { const a = (i / 32) * Math.PI * 2, b = ((i + 1) / 32) * Math.PI * 2; p.push(Math.cos(a) * rr, Math.sin(a) * rr, -len, Math.cos(b) * rr, Math.sin(b) * rr, -len); }
      }
      if (L.type === 'area') {
        const w = L.width / 2, h = L.height / 2;
        p.push(-w, -h, 0, w, -h, 0, w, -h, 0, w, h, 0, w, h, 0, -w, h, 0, -w, h, 0, -w, -h, 0, 0, 0, 0, 0, 0, -15);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(p, 3));
    return g;
  }, [o.kind, o.light]);
  useEffect(() => () => lines.dispose(), [lines]);
  if (!o.visible) return null;
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <lineSegments geometry={lines} raycast={() => {}}>
        <lineBasicMaterial color={color} />
      </lineSegments>
      {o.kind === 'camera' && isActiveCam && (
        <mesh position={[0, 6.2, -14]} raycast={() => {}}>
          <circleGeometry args={[0.9, 12]} />
          <meshBasicMaterial color={color} />
        </mesh>
      )}
      <mesh ref={ref} userData={{ objectId: o.id }}>
        <sphereGeometry args={[o.kind === 'camera' ? 6 : 3.4, 12, 8]} />
        <meshBasicMaterial color={o.light ? o.light.color : color} transparent opacity={o.kind === 'light' ? 0.85 : 0.0} depthWrite={false} />
      </mesh>
    </group>
  );
}

/** One object in Object mode (or a non-active object in Edit / Sculpt mode). */
export function ObjectView({ o }: { o: StudioObject }) {
  if (o.kind === 'armature') return <ArmatureView o={o} />;
  if (o.kind === 'gpencil' && o.gpencil) return <GPencilView o={o} />;
  if (o.kind === 'curve' && o.curve) return <CurveView o={o} />;
  if (o.kind === 'image' && o.image) return <ImageView o={o} />;
  if ((o.kind ?? 'mesh') !== 'mesh') return <HelperView o={o} />;
  // a metaball that melted into another one keeps a handle to grab it by
  if (o.meta && !o.mesh.fv.length) return <HelperView o={{ ...o, kind: 'empty' }} />;
  return <MeshObjectView o={o} />;
}

function MeshObjectView({ o }: { o: StudioObject }) {
  const mode = useStudio((s) => s.mode);
  const selected = useStudio((s) => s.selected.includes(o.id));
  const active = useStudio((s) => s.active === o.id);
  const shading = useStudio((s) => s.shading);
  const mats = useStudio((s) => s.doc.materials);
  const wireOverlay = useStudio((s) => s.wireOverlay);
  const { mesh, pending, error } = useEvaluated(o, 'object');
  const rg = useMemo(() => renderGeometry(mesh, o.smooth, o.autoSmooth, Math.max(1, o.materials.length)), [mesh, o.smooth, o.autoSmooth, o.materials.length]);
  useEffect(() => () => rg.geometry.dispose(), [rg]);
  const materials = useMaterials(o, o.display === 'wire' ? 'wire' : shading, mats);
  const ref = useRef<Mesh>(null);
  useRegister(o.id, ref, rg.triFace);
  const outline = useMemo(() => (selected ? new EdgesGeometry(rg.geometry, 35) : null), [selected, rg]);
  useEffect(() => () => outline?.dispose(), [outline]);
  const wire = useMemo(() => {
    if (!wireOverlay && shading !== 'wire') return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(edgePositions(mesh), 3));
    return g;
  }, [wireOverlay, shading, mesh]);
  useEffect(() => () => wire?.dispose(), [wire]);
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const editing = active && mode !== 'object';
  if (editing) return null;
  void pending;
  void error;
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <mesh ref={ref} geometry={rg.geometry} material={materials.length === 1 ? materials[0] : materials} visible={o.visible} castShadow receiveShadow userData={{ objectId: o.id }} />
      {o.visible && outline && (
        <lineSegments geometry={outline} renderOrder={2}>
          <lineBasicMaterial color={active ? ACTIVE : SEL} depthTest={false} transparent opacity={0.9} />
        </lineSegments>
      )}
      {o.visible && wire && (
        <lineSegments geometry={wire}>
          <lineBasicMaterial color={shading === 'wire' ? '#c9c2d6' : '#1b1622'} transparent opacity={shading === 'wire' ? 0.9 : 0.55} />
        </lineSegments>
      )}
    </group>
  );
}

// ---------------------------------------------------------------- edit mode

/** Active object in Edit mode: the surface, its cage and the selection. */
export function EditView({ o }: { o: StudioObject }) {
  const sel = useStudio((s) => s.sel);
  const selectMode = useStudio((s) => s.selectMode);
  const shading = useStudio((s) => s.shading);
  const mats = useStudio((s) => s.doc.materials);
  const xray = useStudio((s) => s.xray);
  const { mesh: evaluated } = useEvaluated(o, 'edit');
  const hasMods = o.modifiers.some((m) => m.show);
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const cage = useMemo(() => renderGeometry(o.mesh, o.smooth && !hasMods, o.autoSmooth, Math.max(1, o.materials.length)), [o.mesh, o.smooth, o.autoSmooth, hasMods, o.materials.length]);
  const surface = useMemo(() => (hasMods ? renderGeometry(evaluated, o.smooth, o.autoSmooth, Math.max(1, o.materials.length)) : null), [hasMods, evaluated, o.smooth, o.autoSmooth, o.materials.length]);
  useEffect(() => () => { cage.geometry.dispose(); surface?.geometry.dispose(); }, [cage, surface]);
  const materials = useMaterials(o, shading, mats);
  const ref = useRef<Mesh>(null);
  useRegister(`cage:${o.id}`, ref, cage.triFace);
  const surfRef = useRef<Mesh>(null);
  useRegister(o.id, hasMods ? surfRef : ref, hasMods ? surface?.triFace : cage.triFace);

  // edges and vertices with selection colours
  const t = useMemo(() => topo(o.mesh), [o.mesh]);
  const lines = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(edgePositions(o.mesh), 3));
    return g;
  }, [o.mesh]);
  useEffect(() => {
    const ne = t.edges.length / 2;
    const col = new Float32Array(ne * 6);
    const on = new Color(SEL), off = new Color(xray ? '#bfb6cc' : '#120d18'), seam = new Color('#ff3b4e');
    const seams = new Set(o.mesh.seams ?? []);
    for (let e = 0; e < ne; e++) {
      const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
      const s = sel.e.has(ek(a, b));
      // UV seams draw red (like Blender)
      const base = seams.has(ek(a, b)) ? seam : off;
      const ca = s || (selectMode === 'vert' && sel.v.has(a)) ? on : base;
      const cb = s || (selectMode === 'vert' && sel.v.has(b)) ? on : base;
      col.set([ca.r, ca.g, ca.b, cb.r, cb.g, cb.b], e * 6);
    }
    lines.setAttribute('color', new Float32BufferAttribute(col, 3));
    view.invalidate();
  }, [lines, sel, selectMode, t, xray, o.mesh.seams]);
  useEffect(() => () => lines.dispose(), [lines]);
  const points = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(o.mesh.v.slice(), 3));
    return g;
  }, [o.mesh]);
  useEffect(() => {
    const n = nVerts(o.mesh);
    const col = new Float32Array(n * 3);
    const on = new Color(SEL), off = new Color('#0b0810');
    for (let i = 0; i < n; i++) { const c = sel.v.has(i) ? on : off; col.set([c.r, c.g, c.b], i * 3); }
    points.setAttribute('color', new Float32BufferAttribute(col, 3));
    view.invalidate();
  }, [points, sel, o.mesh]);
  useEffect(() => () => points.dispose(), [points]);
  // selected faces tint
  const faceTint = useMemo(() => {
    if (!sel.f.size) return null;
    const tris: number[] = [];
    for (const f of sel.f) if (f < nFaces(o.mesh)) triangulateFace(o.mesh, f, tris);
    const pos = new Float32Array(tris.length * 3);
    tris.forEach((v, i) => pos.set(o.mesh.v.subarray(v * 3, v * 3 + 3), i * 3));
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    return g;
  }, [sel, o.mesh]);
  useEffect(() => () => faceTint?.dispose(), [faceTint]);
  const hidden = useMemo(() => new MeshStandardMaterial({ visible: false }), []);
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      {hasMods && surface && <mesh ref={surfRef} geometry={surface.geometry} material={materials.length === 1 ? materials[0] : materials} />}
      <mesh ref={ref} geometry={cage.geometry} material={hasMods ? hidden : materials.length === 1 ? materials[0] : materials} />
      {faceTint && (
        <mesh geometry={faceTint} renderOrder={3}>
          <meshBasicMaterial color={SEL} transparent opacity={0.28} depthTest={!xray} side={DoubleSide} polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1} />
        </mesh>
      )}
      <lineSegments geometry={lines} renderOrder={4}>
        <lineBasicMaterial vertexColors depthTest={!xray} transparent opacity={xray ? 0.75 : 1} />
      </lineSegments>
      {selectMode === 'vert' && (
        <points geometry={points} renderOrder={5}>
          <pointsMaterial vertexColors size={6} sizeAttenuation={false} depthTest={!xray} />
        </points>
      )}
      {selectMode === 'face' && <FaceDots mesh={o.mesh} />}
    </group>
  );
}

function FaceDots({ mesh }: { mesh: Poly }) {
  const sel = useStudio((s) => s.sel);
  const g = useMemo(() => {
    const n = nFaces(mesh);
    if (n > 20000) return null;
    const pos = new Float32Array(n * 3);
    for (let f = 0; f < n; f++) {
      const fv = faceOf(mesh, f);
      let x = 0, y = 0, z = 0;
      for (const v of fv) { x += mesh.v[v * 3]!; y += mesh.v[v * 3 + 1]!; z += mesh.v[v * 3 + 2]!; }
      pos.set([x / fv.length, y / fv.length, z / fv.length], f * 3);
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
    return geo;
  }, [mesh]);
  useEffect(() => {
    if (!g) return;
    const n = nFaces(mesh);
    const col = new Float32Array(n * 3);
    const on = new Color(SEL), off = new Color('#2a2233');
    for (let f = 0; f < n; f++) { const c = sel.f.has(f) ? on : off; col.set([c.r, c.g, c.b], f * 3); }
    g.setAttribute('color', new Float32BufferAttribute(col, 3));
  }, [g, sel, mesh]);
  useEffect(() => () => g?.dispose(), [g]);
  if (!g) return null;
  return (
    <points geometry={g} renderOrder={5}>
      <pointsMaterial vertexColors size={4} sizeAttenuation={false} />
    </points>
  );
}

// ---------------------------------------------------------------- sculpt mode

export const sculptRef: { session: SculptSession | null } = { session: null };

/** Active object in Sculpt mode: an indexed smooth mesh deformed in place by strokes. */
export function SculptView({ o }: { o: StudioObject }) {
  const mats = useStudio((s) => s.doc.materials);
  const shading = useStudio((s) => s.shading);
  const masks = useStudio((s) => s.masks);
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const [session, setSession] = useState<SculptSession | null>(null);
  // rebuild only when the topology changes; position-only changes (strokes, undo) update in place
  const topoKey = o.mesh.fv;
  useEffect(() => {
    const cur = sculptRef.session;
    if (cur && cur.objId === o.id && cur.mesh.fv === o.mesh.fv && cur.mesh.v.length === o.mesh.v.length) {
      if (cur.mesh !== o.mesh) setPositions(cur, o.mesh);
      view.invalidate();
      return;
    }
    const rg = sculptGeometry(o.mesh);
    const s = buildSession(o.id, o.mesh, rg.geometry, masks[o.id]);
    useStudio.setState((st) => ({ masks: { ...st.masks, [o.id]: s.mask } }));
    sculptRef.session = s;
    setSession(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.id, topoKey, o.mesh]);
  useEffect(() => () => { if (sculptRef.session?.objId === o.id) { sculptRef.session.geometry.dispose(); sculptRef.session = null; } }, [o.id]);
  const color = (mats.find((m) => m.id === o.materials[0]) ?? mats[0])?.color ?? '#b9b4c8';
  const material = useMemo(() => new MeshStandardMaterial({ color: new Color(color), roughness: shading === 'material' ? 0.45 : 0.7, metalness: 0, vertexColors: true, wireframe: shading === 'wire' }), [color, shading]);
  useEffect(() => () => material.dispose(), [material]);
  const ref = useRef<Mesh>(null);
  useRegister(o.id, ref);
  if (!session) return null;
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <mesh ref={ref} geometry={session.geometry} material={material} />
    </group>
  );
}

/** Circle that follows the surface under the pointer in Sculpt mode. */
export function BrushCursor() {
  const ref = useRef<Mesh>(null);
  const geo = useMemo(() => new RingGeometry(0.94, 1, 64), []);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const c = brushCursor;
    m.visible = c.visible;
    if (!c.visible) return;
    m.position.copy(c.point);
    m.lookAt(c.point.clone().add(c.normal));
    m.scale.setScalar(c.radius);
  });
  return (
    <mesh ref={ref} geometry={geo} renderOrder={10} raycast={() => {}}>
      <meshBasicMaterial color="#ffffff" transparent opacity={0.75} depthTest={false} side={DoubleSide} />
    </mesh>
  );
}
export const brushCursor = { visible: false, point: new Vector3(), normal: new Vector3(0, 0, 1), radius: 1 };

// ---------------------------------------------------------------- helpers in the scene

export function Cursor3D() {
  const p = useStudio((s) => s.doc.cursor);
  return (
    <group position={p} raycast={() => {}}>
      <mesh renderOrder={9} raycast={() => {}}>
        <ringGeometry args={[1.6, 2.1, 32]} />
        <meshBasicMaterial color="#ff4d6d" depthTest={false} side={DoubleSide} transparent opacity={0.9} />
      </mesh>
      <mesh renderOrder={9} raycast={() => {}}>
        <ringGeometry args={[1.0, 1.6, 32]} />
        <meshBasicMaterial color="#ffffff" depthTest={false} side={DoubleSide} transparent opacity={0.9} />
      </mesh>
    </group>
  );
}

/** Yellow preview of the loop cut under the pointer. */
export function LoopCutPreview() {
  const tool = useStudio((s) => s.tool);
  const cuts = useStudio((s) => s.loopCuts);
  const active = useStudio((s) => s.doc.objects.find((o) => o.id === s.active));
  const [edge, setEdge] = useState<number | null>(null);
  useEffect(() => {
    loopHover.set = setEdge;
    return () => { loopHover.set = null; };
  }, []);
  const geo = useMemo(() => {
    if (tool !== 'loopcut' || edge === null || !active) return null;
    const m = active.mesh;
    const ring = edgeRing(m, edge);
    if (!ring.edges.length) return null;
    const pos: number[] = [];
    const P = (a: number, b: number, t: number) => [0, 1, 2].map((k) => m.v[a * 3 + k]! + (m.v[b * 3 + k]! - m.v[a * 3 + k]!) * t);
    const list = ring.closed ? [...ring.edges, ring.edges[0]!] : ring.edges;
    for (let c = 1; c <= cuts; c++) {
      const t = c / (cuts + 1);
      for (let i = 0; i + 1 < list.length; i++) pos.push(...P(list[i]![0], list[i]![1], t), ...P(list[i + 1]![0], list[i + 1]![1], t));
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    return g;
  }, [tool, edge, active, cuts]);
  useEffect(() => () => geo?.dispose(), [geo]);
  if (!geo || !active) return null;
  return (
    <group matrixAutoUpdate={false} matrix={objectMatrix(active)}>
      <lineSegments geometry={geo} renderOrder={8}>
        <lineBasicMaterial color="#ffe35a" depthTest={false} />
      </lineSegments>
    </group>
  );
}
export const loopHover: { set: ((e: number | null) => void) | null } = { set: null };

export function FloorGrid() {
  const grid = useMemo(() => {
    const g = new GridHelper(400, 40, '#5b4f6b', '#2b2333');
    // opaque pass, drawn first, no depth write: models (and a floor plane) always cover it
    (g.material as LineBasicMaterial).depthWrite = false;
    g.renderOrder = -10;
    g.rotation.x = Math.PI / 2;
    g.raycast = () => {};
    return g;
  }, []);
  const axes = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-200, 0, 0, 200, 0, 0, 0, -200, 0, 0, 200, 0], 3));
    g.setAttribute('color', new Float32BufferAttribute([0.9, 0.3, 0.35, 0.9, 0.3, 0.35, 0.45, 0.8, 0.3, 0.45, 0.8, 0.3], 3));
    return g;
  }, []);
  return (
    <>
      <primitive object={grid} />
      <lineSegments geometry={axes} raycast={() => {}} renderOrder={-9}>
        <lineBasicMaterial vertexColors depthWrite={false} />
      </lineSegments>
    </>
  );
}

/** Image-based lighting for Material preview (generated locally, no downloads). */
export function MaterialEnvironment() {
  const shading = useStudio((s) => s.shading);
  const { gl, scene } = useThree();
  useEffect(() => {
    if (shading !== 'material') {
      scene.environment = null;
      return;
    }
    const pm = new PMREMGenerator(gl);
    const env = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    return () => {
      scene.environment = null;
      env.dispose();
      pm.dispose();
    };
  }, [shading, gl, scene]);
  return null;
}


// ---------------------------------------------------------------- texture paint

/** Active mesh in Texture Paint mode: material shading so the painted image shows. */
export function TexturePaintView({ o }: { o: StudioObject }) {
  const mats = useStudio((s) => s.doc.materials);
  const { mesh } = useEvaluated(o, 'texture');
  const rg = useMemo(() => renderGeometry(mesh, o.smooth, o.autoSmooth, Math.max(1, o.materials.length)), [mesh, o.smooth, o.autoSmooth, o.materials.length]);
  useEffect(() => () => rg.geometry.dispose(), [rg]);
  const materials = useMaterials(o, 'material', mats);
  const ref = useRef<Mesh>(null);
  useRegister(o.id, ref, rg.triFace);
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <mesh ref={ref} geometry={rg.geometry} material={materials.length === 1 ? materials[0] : materials} userData={{ objectId: o.id }} />
    </group>
  );
}

// ---------------------------------------------------------------- weight paint

/** Blue (0) → green → yellow → red (1), Blender's weight colours. */
export function weightColor(w: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, w));
  if (x < 0.25) return [0, x * 4, 1];
  if (x < 0.5) return [0, 1, 1 - (x - 0.25) * 4];
  if (x < 0.75) return [(x - 0.5) * 4, 1, 0];
  return [1, 1 - (x - 0.75) * 4, 0];
}

export const weightRef: { positions: Float32Array | null; colorsFor: ((w: Float32Array) => void) | null } = { positions: null, colorsFor: null };

/** Active mesh in Weight Paint mode: vertex colours show the active bone's weights. */
export function WeightView({ o }: { o: StudioObject }) {
  const bone = useStudio((s) => s.activeBone);
  const doc = useStudio((s) => s.doc);
  const { mesh } = useEvaluated(o, 'weight');
  const arm = doc.objects.find((x) => o.modifiers.some((m) => m.type === 'armature' && m.params.object === x.id) && x.armature);
  const name = arm?.armature?.bones.find((b) => b.id === bone)?.name ?? '';
  const geo = useMemo(() => {
    const g = sculptGeometry(mesh).geometry;
    g.setAttribute('color', new Float32BufferAttribute(new Float32Array(mesh.v.length), 3));
    return g;
  }, [mesh]);
  useEffect(() => () => geo.dispose(), [geo]);
  const paint = useMemo(() => (w: Float32Array | undefined) => {
    const col = geo.getAttribute('color') as Float32BufferAttribute;
    for (let i = 0; i < col.count; i++) { const c = weightColor(w?.[i] ?? 0); col.setXYZ(i, c[0], c[1], c[2]); }
    col.needsUpdate = true;
    view.invalidate();
  }, [geo]);
  useEffect(() => { paint(o.groups?.[name]); }, [paint, o.groups, name]);
  useEffect(() => {
    weightRef.positions = mesh.v;
    weightRef.colorsFor = (w) => paint(w);
    return () => { weightRef.positions = null; weightRef.colorsFor = null; };
  }, [mesh, paint]);
  const material = useMemo(() => new MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 }), []);
  useEffect(() => () => material.dispose(), [material]);
  const ref = useRef<Mesh>(null);
  useRegister(o.id, ref);
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <mesh ref={ref} geometry={geo} material={material} userData={{ objectId: o.id, weight: true }} />
    </group>
  );
}

// ---------------------------------------------------------------- armatures

/** Octahedral bones (Blender's default display), posed in Pose mode and in renders of the pose. */
export function ArmatureView({ o }: { o: StudioObject }) {
  const mode = useStudio((s) => s.mode);
  const active = useStudio((s) => s.active === o.id);
  const selected = useStudio((s) => s.selected.includes(o.id));
  const activeBone = useStudio((s) => s.activeBone);
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const arm = o.armature!;
  const editing = active && mode === 'edit';
  const segs = useMemo(() => posedSegments(arm, editing ? {} : arm.pose), [arm, editing]);
  const { fill, lines, picks } = useMemo(() => {
    const pos: number[] = [], col: number[] = [], idx: number[] = [], ln: number[] = [], lc: number[] = [];
    const picks: Array<{ id: string; head: [number, number, number]; tail: [number, number, number] }> = [];
    const F = boneFrames(arm, editing ? {} : arm.pose);
    for (const b of arm.bones) {
      const sg = segs.get(b.id);
      if (!sg) continue;
      const cols = arm.collections ?? [];
      const mine = cols.filter((q) => b.collections?.includes(q.id));
      if (!editing && (b.hide || (mine.length > 0 && !mine.some((q) => q.visible)))) continue;
      picks.push({ id: b.id, head: sg.head, tail: sg.tail });
      const L = boneLength(b);
      const act = b.id === activeBone && (active || mode === 'weight');
      const tint = new Color(act ? '#ffe29a' : b.shapeColor ?? mine[0]?.color ?? '#b8b0c8');
      if (!editing && b.shape) {
        const k = L * 0.5 * (b.shapeScale ?? 1), P = shapeLines(b.shape), q = new Vector3(), y = ['circle', 'square', 'gear'].includes(b.shape) ? 0 : L * 0.5;
        for (let i = 0; i < P.length; i += 3) { q.set(P[i]! * k, P[i + 1]! * k + y, P[i + 2]! * k).applyMatrix4(sg.matrix); ln.push(q.x, q.y, q.z); lc.push(tint.r, tint.g, tint.b); }
        continue;
      }
      if (!editing && (arm.display === 'stick' || (arm.display === 'bbone' && b.bbone))) {
        const J = arm.display === 'bbone' ? bboneJoints(arm, b, F.posed).map((m) => new Vector3().setFromMatrixPosition(m)) : [new Vector3(...sg.head), new Vector3(...sg.tail)];
        for (let i = 0; i + 1 < J.length; i++) { ln.push(J[i]!.x, J[i]!.y, J[i]!.z, J[i + 1]!.x, J[i + 1]!.y, J[i + 1]!.z); lc.push(tint.r, tint.g, tint.b, tint.r, tint.g, tint.b); }
        continue;
      }
      const w = L * 0.1;
      const loc = [[0, 0, 0], [w, L * 0.1, 0], [0, L * 0.1, w], [-w, L * 0.1, 0], [0, L * 0.1, -w], [0, L, 0]];
      const base = pos.length / 3;
      const M: Matrix4 = sg.matrix;
      const isAct = b.id === activeBone && (active || mode === 'weight');
      const c = isAct ? [1, 0.82, 0.48] : selected ? [0.92, 0.6, 0.25] : [0.55, 0.52, 0.62];
      for (const q of loc) { const v = new Vector3(q[0], q[1], q[2]).applyMatrix4(M); pos.push(v.x, v.y, v.z); col.push(c[0]!, c[1]!, c[2]!); }
      for (const [a, bb, cc] of [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1], [5, 2, 1], [5, 3, 2], [5, 4, 3], [5, 1, 4]]) idx.push(base + a!, base + bb!, base + cc!);
      for (const [a, bb] of [[0, 1], [0, 2], [0, 3], [0, 4], [5, 1], [5, 2], [5, 3], [5, 4], [1, 2], [2, 3], [3, 4], [4, 1]]) {
        for (const k of [a!, bb!]) { ln.push(pos[(base + k) * 3]!, pos[(base + k) * 3 + 1]!, pos[(base + k) * 3 + 2]!); lc.push(...(isAct ? [1, 0.9, 0.6] : [0.08, 0.06, 0.1])); }
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new Float32BufferAttribute(col, 3));
    g.setIndex(new Uint32BufferAttribute(Uint32Array.from(idx), 1));
    g.computeVertexNormals();
    const l = new BufferGeometry();
    l.setAttribute('position', new Float32BufferAttribute(ln, 3));
    l.setAttribute('color', new Float32BufferAttribute(lc, 3));
    return { fill: g, lines: l, picks };
  }, [arm, segs, activeBone, active, selected, mode, editing]);
  useEffect(() => () => { fill.dispose(); lines.dispose(); }, [fill, lines]);
  useEffect(() => {
    view.bones.set(o.id, { matrix, picks });
    return () => { view.bones.delete(o.id); };
  }, [o.id, matrix, picks]);
  const mat = useMemo(() => new MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthTest: !arm.inFront, side: DoubleSide }), [arm.inFront]);
  useEffect(() => () => mat.dispose(), [mat]);
  if (!o.visible) return null;
  return (
    <group matrixAutoUpdate={false} matrix={matrix} userData={{ objectId: o.id, armature: true }}>
      <mesh geometry={fill} material={mat} renderOrder={arm.inFront ? 5 : 0} userData={{ objectId: o.id }} />
      <lineSegments geometry={lines} renderOrder={arm.inFront ? 6 : 0}>
        <lineBasicMaterial vertexColors depthTest={!arm.inFront} transparent opacity={0.95} />
      </lineSegments>
    </group>
  );
}
