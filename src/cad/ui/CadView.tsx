import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { GizmoHelper, GizmoViewport, OrbitControls } from '@react-three/drei';
import { BufferGeometry, Color, DoubleSide, GreaterDepth, Float32BufferAttribute, Line, LineBasicMaterial, LineSegments, Mesh, Uint32BufferAttribute, Vector3, type Intersection, type Raycaster } from 'three';
import { useRenderUI } from '../render/store';
import { resolveAppearance } from '../render/appearances';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import { useCadStore, startSketch } from '../cadStore';
import type { BodyMesh, EdgeRef, FaceRef, PlaneRef, SketchFeature, Vec3 } from '../types';
import { STD_FRAMES } from '../engine/build';
import { sketchRegions } from '../sketch/regions';
import { frameOfRef, sketchFrame, type Frame3 } from './frames';
import { RegionFill, SketchLines } from './SketchGraphics';
import { SketchEditor } from './SketchEditor';
import { ExtrudeHandle } from './ExtrudeHandle';
import { bindViewCube, flyTo, syncViewCube } from './ViewCube';
import { sectionPlane, useInspect, type MeasurePick } from '../inspect';
import { SectionCaps, useAnalysisMaterial } from './Inspect';
import { CadCollabLayer } from '../../collab/layers';

/** A cylindrical face whose normal points at its axis is a hole. */
function isHole(f: { center: Vec3; normal: Vec3; axis?: { point: Vec3; dir: Vec3 } }) {
  if (!f.axis) return false;
  const { point: p, dir: d } = f.axis;
  const v: Vec3 = [f.center[0] - p[0], f.center[1] - p[1], f.center[2] - p[2]];
  const t = v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
  const radial: Vec3 = [v[0] - d[0] * t, v[1] - d[1] * t, v[2] - d[2] * t];
  return radial[0] * f.normal[0] + radial[1] * f.normal[1] + radial[2] * f.normal[2] < 0;
}

const sameFace = (a: FaceRef, b: FaceRef) => Math.hypot(a.point[0] - b.point[0], a.point[1] - b.point[1], a.point[2] - b.point[2]) < 1e-3;
const sameEdge = (a: EdgeRef, b: EdgeRef) => Math.hypot(a.point[0] - b.point[0], a.point[1] - b.point[1], a.point[2] - b.point[2]) < 1e-3;

/** Clicks go through the half that the section view hides. */
function cutRaycast(this: Mesh | LineSegments, ray: Raycaster, hits: Intersection[]) {
  const found: Intersection[] = [];
  if (this instanceof LineSegments) LineSegments.prototype.raycast.call(this, ray, found);
  else Mesh.prototype.raycast.call(this, ray, found);
  const s = useInspect.getState();
  const plane = s.section && useCadStore.getState().mode.kind !== 'sketch' ? sectionPlane(s) : null;
  hits.push(...(plane ? found.filter((h) => plane.distanceToPoint(h.point) >= -1e-4) : found));
}

/** One OpenCascade body: shaded faces (pickable) and its edges. */
function Body({ body, index, surface }: { body: BodyMesh; index: number; surface?: boolean }) {
  const docColor = useCadStore((s) => s.doc.color);
  const docMaterial = useCadStore((s) => s.doc.material);
  const look0 = useCadStore((s) => s.doc.render?.bodies?.[index]);
  const showAppearance = useRenderUI((s) => s.designAppearance);
  const style = useRenderUI((s) => s.visualStyle);
  // an appearance assigned in the Render tab colours the body here too (Fusion shows appearances in Design)
  const color = surface ? '#5fd3e6' : showAppearance && look0 ? resolveAppearance(look0.appearance, look0.over, docMaterial, docColor).color : docColor;
  const wire = style === 'wireframe' && !surface;
  const mode = useCadStore((s) => s.mode);
  const selFaces = useCadStore((s) => s.selFaces);
  const selEdges = useCadStore((s) => s.selEdges);
  const [hoverFace, setHoverFace] = useState(-1);
  const [hoverEdge, setHoverEdge] = useState(-1);
  const sketching = mode.kind === 'sketch';
  const pick = mode.kind === 'feature' ? mode.pick : mode.kind === 'pickPlane' ? 'plane' : 'select';
  const featFaces0 = mode.kind === 'feature' && 'faces' in mode.feature ? (mode.feature as { faces: FaceRef[] }).faces : mode.kind === 'feature' && (mode.feature.type === 'thread' || mode.feature.type === 'wrap') ? [mode.feature.face] : [];
  const extraRef = mode.kind === 'feature' ? ((mode.feature as { tool?: FaceRef }).tool ?? (mode.feature.type === 'split' ? mode.feature.face : undefined)) : undefined;
  const featFaces = extraRef ? [...featFaces0, extraRef] : featFaces0;
  const bodyPicked = mode.kind === 'feature' && mode.feature.type === 'boolean' && !surface && (mode.feature.targets.includes(index) || mode.feature.tools.includes(index));
  const featEdges = mode.kind === 'feature' && 'edges' in mode.feature ? (mode.feature as { edges: EdgeRef[] }).edges : [];

  const triFace = useMemo(() => {
    const out = new Int32Array(body.triangles.length / 3).fill(-1);
    for (const g of body.faceGroups) for (let t = g.start / 3; t < (g.start + g.count) / 3; t++) out[t] = g.faceId;
    return out;
  }, [body]);
  const segEdge = useMemo(() => {
    const out = new Int32Array(body.lines.length / 6).fill(-1);
    for (const g of body.edgeGroups) for (let s = g.start / 2; s < (g.start + g.count) / 2; s++) out[s] = g.edgeId;
    return out;
  }, [body]);

  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(body.vertices, 3));
    g.setAttribute('normal', new Float32BufferAttribute(body.normals, 3));
    g.setAttribute('color', new Float32BufferAttribute(new Float32Array(body.vertices.length).fill(1), 3));
    g.setIndex(new Uint32BufferAttribute(body.triangles, 1));
    return g;
  }, [body]);
  const edges = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(body.lines, 3));
    g.setAttribute('color', new Float32BufferAttribute(new Float32Array(body.lines.length).fill(0.1), 3));
    return g;
  }, [body]);
  useEffect(() => () => { geometry.dispose(); edges.dispose(); }, [geometry, edges]);

  const section = useInspect((s) => s.section) && !sketching;
  const splane = useInspect((s) => s.plane), sface = useInspect((s) => s.face), soffset = useInspect((s) => s.offset), sflip = useInspect((s) => s.flip);
  const clip = useMemo(() => (section ? [sectionPlane({ plane: splane, face: sface, offset: soffset, flip: sflip })] : []), [section, splane, sface, soffset, sflip]);
  const { mode: look, compile } = useAnalysisMaterial();
  const curvData = useInspect((s) => s.curvData);
  const nBodies = useCadStore((s) => s.build?.bodies.length ?? 0);
  useEffect(() => {
    const d = curvData?.[surface ? nBodies + index : index];
    const n = body.vertices.length / 3;
    geometry.setAttribute('curv', new Float32BufferAttribute(d && d.length === n * 2 ? d : new Float32Array(n * 2), 2));
  }, [geometry, body, curvData, nBodies, index, surface]);

  // face colours: base, hover, selected
  useEffect(() => {
    const base = new Color(color), hi = new Color('#ffd166'), hov = new Color(color).lerp(new Color('#ffffff'), 0.35);
    const col = geometry.getAttribute('color') as Float32BufferAttribute;
    const isSel = (fid: number) => {
      const f = body.faces[fid];
      if (!f) return false;
      const ref = { point: f.center, normal: f.normal };
      return [...selFaces, ...featFaces].some((x) => sameFace(x, ref));
    };
    for (const g of body.faceGroups) {
      const c = isSel(g.faceId) || bodyPicked ? hi : g.faceId === hoverFace ? hov : base;
      for (let i = g.start; i < g.start + g.count; i++) {
        const v = body.triangles[i]!;
        col.setXYZ(v, c.r, c.g, c.b);
      }
    }
    col.needsUpdate = true;
    const ec = edges.getAttribute('color') as Float32BufferAttribute;
    const isSelE = (eid: number) => {
      const e = body.edges[eid];
      return !!e && [...selEdges, ...featEdges].some((x) => sameEdge(x, { point: e.mid }));
    };
    for (const g of body.edgeGroups) {
      const sel = isSelE(g.edgeId), hov2 = g.edgeId === hoverEdge;
      for (let i = g.start; i < g.start + g.count; i++) ec.setXYZ(i, sel ? 1 : hov2 ? 0.95 : wire ? 0.8 : 0.08, sel ? 0.82 : hov2 ? 0.8 : wire ? 0.77 : 0.06, sel ? 0.4 : hov2 ? 1 : wire ? 0.88 : 0.1);
    }
    ec.needsUpdate = true;
  }, [geometry, edges, body, color, hoverFace, hoverEdge, selFaces, selEdges, featFaces, featEdges, bodyPicked, wire]);

  const faceAt = (e: ThreeEvent<PointerEvent | MouseEvent>) => (e.faceIndex !== undefined && e.faceIndex !== null ? triFace[e.faceIndex] ?? -1 : -1);
  const edgeAt = (e: ThreeEvent<PointerEvent | MouseEvent>) => (e.index !== undefined ? segEdge[Math.floor(e.index / 2)] ?? -1 : -1);

  const clickFace = (fid: number, shift: boolean, hitPt?: Vec3) => {
    const f = body.faces[fid];
    if (!f) return;
    const ref: FaceRef = { point: f.center, normal: f.normal, ...(f.name ? { name: f.name } : {}) };
    const s = useCadStore.getState();
    const insp = useInspect.getState();
    if (s.mode.kind === 'none' && insp.measuring) {
      const pickItem: MeasurePick = {
        kind: 'face',
        bodyIndex: index,
        id: fid,
        point: hitPt ?? f.center,
        center: f.axis?.point ?? f.center,
        dir: f.axis?.dir ?? f.normal,
        faceType: f.type,
        area: f.area,
        radius: f.axis?.radius,
      };
      const next = insp.measurePicks.length >= 2 ? [pickItem] : [...insp.measurePicks, pickItem];
      insp.set({ measurePicks: next });
      return;
    }
    if (s.mode.kind === 'pickPlane') {
      if (f.type !== 'PLANE') return;
      const then = s.mode.then;
      useCadStore.setState({ mode: { kind: 'none' } });
      if (then === 'sketch') startSketch({ kind: 'face', face: ref });
      return;
    }
    if (s.mode.kind === 'feature') {
      const ft = s.mode.feature;
      if ((s.mode.pick === 'targets' || s.mode.pick === 'tools') && ft.type === 'boolean' && !surface) {
        const key = s.mode.pick;
        const other = key === 'targets' ? 'tools' : 'targets';
        const list = ft[key];
        const next = list.includes(index) ? list.filter((x) => x !== index) : [...list, index].sort((a, b) => a - b);
        useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, [key]: next, [other]: ft[other].filter((x) => x !== index) } } });
        return;
      }
      if (s.mode.pick === 'tool') {
        if (ft.type === 'replaceFace') useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, tool: ref }, pick: 'none' } });
        else if (ft.type === 'split') useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, face: ref }, pick: 'none' } });
        else if (ft.type === 'extrude' && f.type === 'PLANE') useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, upTo: ref }, pick: 'none' } });
        return;
      }
      if (s.mode.pick === 'plane' && f.type === 'PLANE' && 'neutral' in ft) {
        useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, neutral: { kind: 'face', face: ref } } as typeof ft, pick: 'none' } });
        return;
      }
      if (s.mode.pick === 'faces' && 'face' in ft && (ft.type === 'thread' || ft.type === 'wrap')) {
        const patch = ft.type === 'thread' ? { face: ref, internal: f.axis ? isHole(f) : ft.internal } : { face: ref };
        useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, ...patch } as typeof ft, pick: 'none' } });
      } else if (s.mode.pick === 'faces' && 'faces' in ft) {
        const list = (ft as { faces: FaceRef[] }).faces;
        const has = list.some((x) => sameFace(x, ref));
        useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, faces: has ? list.filter((x) => !sameFace(x, ref)) : [...list, ref] } as typeof ft } });
      } else if ((s.mode.pick === 'plane' || s.mode.pick === 'plane2') && f.type === 'PLANE') {
        const plane: PlaneRef = { kind: 'face', face: ref };
        if (s.mode.pick === 'plane2' && ft.type === 'plane') useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, base2: plane } as typeof ft, pick: 'none' } });
        else if ('base' in ft) useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, base: plane } as typeof ft, pick: 'none' } });
        else if ('plane' in ft) useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, plane } as typeof ft, pick: 'none' } });
      }
      return;
    }
    const has = s.selFaces.some((x) => sameFace(x, ref));
    useCadStore.setState({ selFaces: shift ? (has ? s.selFaces.filter((x) => !sameFace(x, ref)) : [...s.selFaces, ref]) : has ? [] : [ref], selEdges: shift ? s.selEdges : [] });
  };
  const clickEdge = (eid: number, shift: boolean, hitPt?: Vec3) => {
    const e = body.edges[eid];
    if (!e) return;
    const ref: EdgeRef = { point: e.mid, dir: e.dir, ...(e.faces ? { faces: e.faces } : {}) };
    const s = useCadStore.getState();
    const insp = useInspect.getState();
    if (s.mode.kind === 'none' && insp.measuring) {
      const pickItem: MeasurePick = {
        kind: 'edge',
        bodyIndex: index,
        id: eid,
        point: hitPt ?? e.mid,
        center: e.circle?.center ?? e.mid,
        dir: e.dir,
        edgeType: e.type,
        length: e.length,
        radius: e.circle?.radius,
      };
      const next = insp.measurePicks.length >= 2 ? [pickItem] : [...insp.measurePicks, pickItem];
      insp.set({ measurePicks: next });
      return;
    }
    if (s.mode.kind === 'feature' && s.mode.pick === 'edges' && 'edges' in s.mode.feature) {
      const ft = s.mode.feature as typeof s.mode.feature & { edges: EdgeRef[] };
      const has = ft.edges.some((x) => sameEdge(x, ref));
      useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, edges: has ? ft.edges.filter((x) => !sameEdge(x, ref)) : [...ft.edges, ref] } } });
      return;
    }
    if (s.mode.kind !== 'none') return;
    const has = s.selEdges.some((x) => sameEdge(x, ref));
    useCadStore.setState({ selEdges: shift ? (has ? s.selEdges.filter((x) => !sameEdge(x, ref)) : [...s.selEdges, ref]) : has ? [] : [ref], selFaces: shift ? s.selFaces : [] });
  };

  const edgesFirst = pick === 'edges' || pick === 'select';
  return (
    <group name={`body-${index}`}>
      <mesh
        geometry={geometry}
        raycast={cutRaycast}
        userData={{ cadBody: index, cadSurface: !!surface }}
        onPointerMove={(e) => { if (sketching) return; e.stopPropagation(); setHoverFace(faceAt(e)); }}
        onPointerOut={() => setHoverFace(-1)}
        onClick={(e) => {
          if (sketching || e.delta > 4) return;
          // an edge under the cursor wins over the face behind it
          if (edgesFirst && e.intersections.some((x) => x.object.type === 'LineSegments' && x.object.userData.cadEdges)) return;
          e.stopPropagation();
          clickFace(faceAt(e), e.shiftKey, [e.point.x, e.point.y, e.point.z]);
        }}
      >
        <meshStandardMaterial key={look} clippingPlanes={clip} {...(look === 'none' ? {} : { onBeforeCompile: compile, customProgramCacheKey: () => `cad-${look}` })} vertexColors={look === 'none'} roughness={look === 'none' ? 0.45 : 0.85} metalness={look === 'none' ? 0.08 : 0} side={DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} transparent={sketching || surface} opacity={sketching ? 0.35 : surface ? 0.6 : 1} depthWrite={!surface && !wire} colorWrite={!wire} />
      </mesh>
      {style === 'hiddenEdges' && !sketching && (
        <lineSegments geometry={edges} raycast={() => null}>
          <lineBasicMaterial color="#a79fb8" transparent opacity={0.45} depthFunc={GreaterDepth} depthWrite={false} clippingPlanes={clip} />
        </lineSegments>
      )}
      <lineSegments
        geometry={edges}
        raycast={cutRaycast}
        userData={{ cadEdges: true }}
        onPointerMove={(e) => { if (sketching || !edgesFirst) return; e.stopPropagation(); setHoverEdge(edgeAt(e)); }}
        onPointerOut={() => setHoverEdge(-1)}
        onClick={(e) => {
          if (sketching || !edgesFirst || e.delta > 4) return;
          e.stopPropagation();
          clickEdge(edgeAt(e), e.shiftKey, [e.point.x, e.point.y, e.point.z]);
        }}
      >
        <lineBasicMaterial vertexColors clippingPlanes={clip} visible={style !== 'shaded' || sketching} />
      </lineSegments>
    </group>
  );
}

/** XY / XZ / YZ planes and the origin. */
function OriginPlanes({ size }: { size: number }) {
  const mode = useCadStore((s) => s.mode);
  const picking = mode.kind === 'pickPlane' || (mode.kind === 'feature' && (mode.pick === 'plane' || mode.pick === 'plane2'));
  const [hover, setHover] = useState<string | null>(null);
  const planes: Array<['XY' | 'XZ' | 'YZ', string]> = [['XY', 'Top (XY)'], ['XZ', 'Front (XZ)'], ['YZ', 'Right (YZ)']];
  const choose = (name: 'XY' | 'XZ' | 'YZ') => {
    const s = useCadStore.getState();
    const ref: PlaneRef = { kind: 'std', name };
    if (s.mode.kind === 'pickPlane') {
      useCadStore.setState({ mode: { kind: 'none' } });
      startSketch(ref);
    } else if (s.mode.kind === 'feature') {
      const ft = s.mode.feature;
      if (s.mode.pick === 'plane2' && ft.type === 'plane') useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, base2: ref } as typeof ft, pick: 'none' } });
      else if ('base' in ft) useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, base: ref } as typeof ft, pick: 'none' } });
      else if ('neutral' in ft) useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, neutral: ref } as typeof ft, pick: 'none' } });
      else if ('plane' in ft) useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, plane: ref } as typeof ft, pick: 'none' } });
    }
  };
  return (
    <group>
      {planes.map(([name]) => {
        const f = STD_FRAMES[name];
        const q = new Vector3(...f.normal);
        const rot: [number, number, number] = name === 'XY' ? [0, 0, 0] : name === 'XZ' ? [Math.PI / 2, 0, 0] : [0, Math.PI / 2, 0];
        void q;
        return (
          <mesh
            key={name}
            rotation={rot}
            visible={picking || mode.kind === 'none' || hover === name}
            onPointerOver={(e) => { if (!picking) return; e.stopPropagation(); setHover(name); }}
            onPointerOut={() => setHover(null)}
            onClick={(e) => { if (!picking) return; e.stopPropagation(); choose(name); }}
            raycast={picking ? Mesh.prototype.raycast : () => {}}
          >
            <planeGeometry args={[size, size]} />
            <meshBasicMaterial color={hover === name ? '#ffd166' : '#7fb4ff'} transparent opacity={picking ? (hover === name ? 0.3 : 0.12) : 0.05} side={DoubleSide} depthWrite={false} />
          </mesh>
        );
      })}
      <axesHelper args={[size * 0.35]} raycast={() => {}} />
    </group>
  );
}

/** Sketches that are not being edited, shown thin. */
function SketchOverlays() {
  const doc = useCadStore((s) => s.doc);
  const build = useCadStore((s) => s.build);
  const mode = useCadStore((s) => s.mode);
  const show = useCadStore((s) => s.showSketches);
  const regionPick = mode.kind === 'feature' && mode.pick === 'regions'
    ? ('sketch' in mode.feature
        ? { sketch: (mode.feature as { sketch: string; regions?: number[] }).sketch, regions: (mode.feature as { regions?: number[] }).regions }
        : 'boundary' in mode.feature && (mode.feature as { boundary?: string }).boundary
          ? { sketch: (mode.feature as { boundary?: string }).boundary!, regions: (mode.feature as { regions?: number[] }).regions }
          : null)
    : null;
  const used = useMemo(
    () =>
      new Set(
        doc.features.flatMap((f) => {
          const refs: string[] = [];
          if ('sketch' in f && typeof (f as { sketch?: unknown }).sketch === 'string') refs.push((f as { sketch: string }).sketch);
          if ('sketch2' in f && typeof (f as { sketch2?: unknown }).sketch2 === 'string') refs.push((f as { sketch2: string }).sketch2);
          if ('boundary' in f && typeof (f as { boundary?: unknown }).boundary === 'string') refs.push((f as { boundary: string }).boundary);
          if ('profile' in f && typeof (f as { profile?: unknown }).profile === 'string') refs.push((f as { profile: string }).profile);
          if ('path' in f && typeof (f as { path?: unknown }).path === 'string') refs.push((f as { path: string }).path);
          if ('sketches' in f && Array.isArray((f as { sketches?: unknown }).sketches)) refs.push(...(f as { sketches: string[] }).sketches);
          return refs;
        }),
      ),
    [doc],
  );
  const sketches = doc.features.filter((f): f is SketchFeature => f.type === 'sketch');
  const plain = useMemo(() => () => '#9fb6d8', []);
  const consumed = useMemo(() => () => '#6f87aa', []);
  const ptc = useMemo(() => () => '#c7d3e6', []);
  return (
    <>
      {sketches.map((sk) => {
        if (mode.kind === 'sketch' && mode.id === sk.id) return null;
        if (sk.suppressed) return null;
        const solvedEnts = build?.solved[sk.id]?.entities ?? sk.entities;
        const frame = sketchFrame(sk, build);
        const isPick = regionPick?.sketch === sk.id;
        const isUsed = used.has(sk.id);
        if (!isPick && isUsed && !show) return null;
        return (
          <group key={sk.id}>
            <SketchLines frame={frame} entities={solvedEnts} colorOf={isUsed && !isPick ? consumed : plain} pointColorOf={isPick ? undefined : ptc} />
            {isPick && <RegionPicker sk={sk} frame={frame} entities={solvedEnts} picked={regionPick!.regions} />}
          </group>
        );
      })}
    </>
  );
}

/** Click regions of a sketch to choose what an extrude / revolve uses. */
function RegionPicker({ sk, frame, entities, picked }: { sk: SketchFeature; frame: Frame3; entities: SketchFeature['entities']; picked?: number[] }) {
  const regions = useMemo(() => sketchRegions(entities), [entities]);
  const on = useMemo(() => new Set(picked?.length ? picked : regions.map((r, i) => (r.defaultOn ? i : -1)).filter((i) => i >= 0)), [picked, regions]);
  const plane = useMemo(() => {
    const { origin: o, xDir: x, yDir: y, normal: n } = frame;
    return { o, x, y, n };
  }, [frame]);
  const toggle = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const p = e.point;
    const d: Vec3 = [p.x - plane.o[0], p.y - plane.o[1], p.z - plane.o[2]];
    const loc: [number, number] = [d[0] * plane.x[0] + d[1] * plane.x[1] + d[2] * plane.x[2], d[0] * plane.y[0] + d[1] * plane.y[1] + d[2] * plane.y[2]];
    // smallest region containing the click
    let best = -1, area = Infinity;
    regions.forEach((r, i) => {
      const inside = pointIn(loc, r.outer.poly) && !r.holes.some((h) => pointIn(loc, h.poly));
      if (inside && r.area < area) { best = i; area = r.area; }
    });
    if (best < 0) return;
    const s = useCadStore.getState();
    if (s.mode.kind !== 'feature') return;
    const next = new Set(on);
    if (next.has(best)) next.delete(best);
    else next.add(best);
    useCadStore.setState({ mode: { ...s.mode, feature: { ...s.mode.feature, regions: [...next].sort((a, b) => a - b) } as typeof s.mode.feature } });
  };
  void sk;
  const m = [plane.x[0], plane.y[0], plane.n[0], plane.o[0], plane.x[1], plane.y[1], plane.n[1], plane.o[1], plane.x[2], plane.y[2], plane.n[2], plane.o[2], 0, 0, 0, 1] as const;
  return (
    <group>
      <RegionFill frame={frame} regions={regions} on={on} opacity={0.12} onOpacity={0.5} onColor="#ffd166" />
      <group matrixAutoUpdate={false} ref={(g) => { if (g) { g.matrix.set(...m); g.matrixWorldNeedsUpdate = true; } }}>
        <mesh onClick={toggle}>
          <planeGeometry args={[100000, 100000]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} side={DoubleSide} />
        </mesh>
      </group>
    </group>
  );
}

function pointIn(pt: [number, number], poly: Array<[number, number]>) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a[1] > pt[1] !== b[1] > pt[1] && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Reference planes made with the Plane feature. */
function PlaneFeatures() {
  const build = useCadStore((s) => s.build);
  const mode = useCadStore((s) => s.mode);
  const [hover, setHover] = useState<string | null>(null);
  if (!build) return null;
  const picking = mode.kind === 'pickPlane' || (mode.kind === 'feature' && (mode.pick === 'plane' || mode.pick === 'plane2'));
  const choose = (id: string) => {
    const s = useCadStore.getState();
    const ref: PlaneRef = { kind: 'feature', id };
    if (s.mode.kind === 'pickPlane') {
      useCadStore.setState({ mode: { kind: 'none' } });
      startSketch(ref);
    } else if (s.mode.kind === 'feature') {
      const ft = s.mode.feature;
      if (ft.id === id) return;
      if (s.mode.pick === 'plane2' && ft.type === 'plane') useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, base2: ref } as typeof ft, pick: 'none' } });
      else if ('base' in ft) useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, base: ref } as typeof ft, pick: 'none' } });
      else if ('neutral' in ft) useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, neutral: ref } as typeof ft, pick: 'none' } });
      else if ('plane' in ft) useCadStore.setState({ mode: { ...s.mode, feature: { ...ft, plane: ref } as typeof ft, pick: 'none' } });
    }
  };
  return (
    <>
      {Object.entries(build.planes).map(([id, p]) => {
        const f: Frame3 = { origin: p.origin, xDir: p.xDir, normal: p.normal, yDir: [p.normal[1] * p.xDir[2] - p.normal[2] * p.xDir[1], p.normal[2] * p.xDir[0] - p.normal[0] * p.xDir[2], p.normal[0] * p.xDir[1] - p.normal[1] * p.xDir[0]] };
        const m = [f.xDir[0], f.yDir[0], f.normal[0], f.origin[0], f.xDir[1], f.yDir[1], f.normal[1], f.origin[1], f.xDir[2], f.yDir[2], f.normal[2], f.origin[2], 0, 0, 0, 1] as const;
        const canPick = picking && !(mode.kind === 'feature' && mode.feature.id === id);
        return (
          <group key={id} matrixAutoUpdate={false} ref={(g) => { if (g) { g.matrix.set(...m); g.matrixWorldNeedsUpdate = true; } }}>
            <mesh
              raycast={canPick ? Mesh.prototype.raycast : () => {}}
              onPointerOver={(e) => { if (!canPick) return; e.stopPropagation(); setHover(id); }}
              onPointerOut={() => setHover((h) => (h === id ? null : h))}
              onClick={(e) => { if (!canPick) return; e.stopPropagation(); choose(id); }}
            >
              <planeGeometry args={[60, 60]} />
              <meshBasicMaterial color={hover === id ? '#ffd166' : '#56cfe1'} transparent opacity={canPick ? (hover === id ? 0.35 : 0.2) : 0.1} side={DoubleSide} depthWrite={false} />
            </mesh>
          </group>
        );
      })}
    </>
  );
}

/** Aims the camera when asked (iso / front / top / right / normal to the active sketch). */
function CameraRig() {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const invalidate = useThree((s) => s.invalidate);
  const seq = useCadStore((s) => s.viewSeq);
  const ref = useRef(-1);
  useFrame(() => syncViewCube(camera));
  useEffect(() => {
    if (!controls) return;
    bindViewCube({ camera, controls, invalidate });
    return () => bindViewCube(null);
  }, [camera, controls, invalidate]);
  useEffect(() => {
    if (!controls || ref.current === seq) return;
    const first = ref.current === -1;
    ref.current = seq;
    const s = useCadStore.getState();
    let lo: Vec3 = [-30, -30, 0], hi: Vec3 = [30, 30, 30];
    const flats = s.flatView ? Object.values(s.build?.flats ?? {}) : [];
    if (flats.length) {
      // the flat patterns are laid out side by side from x = 0 (see FlatView)
      let x = 0, h0 = Infinity, h1 = -Infinity;
      for (const f of flats) { x += f.max[0] - f.min[0] + 20; h0 = Math.min(h0, f.min[1]); h1 = Math.max(h1, f.max[1]); }
      lo = [0, h0, 0];
      hi = [x - 20, h1, flats[0]!.thickness];
    } else if (s.build?.bodies.length) {
      lo = [Infinity, Infinity, Infinity];
      hi = [-Infinity, -Infinity, -Infinity];
      for (const b of s.build.bodies) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, b.bbox[0][k]!); hi[k] = Math.max(hi[k]!, b.bbox[1][k]!); }
    }
    const c = new Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
    const r = Math.max(30, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
    let dir = new Vector3(0.75, -1, 0.8);
    let up = new Vector3(0, 0, 1);
    if (s.view === 'front') dir = new Vector3(0, -1, 0);
    if (s.view === 'top') { dir = new Vector3(0, 0, 1); up = new Vector3(0, 1, 0); }
    if (s.view === 'right') dir = new Vector3(1, 0, 0);
    if (s.view === 'back') dir = new Vector3(0, 1, 0);
    if (s.view === 'left') dir = new Vector3(-1, 0, 0);
    if (s.view === 'bottom') { dir = new Vector3(0, 0, -1); up = new Vector3(0, 1, 0); }
    if (s.view === 'custom' && s.viewDir) {
      dir = new Vector3(...s.viewDir);
      up = s.viewUp ? new Vector3(...s.viewUp) : new Vector3(0, 0, 1);
      // a pure top / bottom direction needs a horizontal up
      if (Math.abs(dir.clone().normalize().dot(up.clone().normalize())) > 0.999) up = new Vector3(0, 1, 0);
    }
    if (s.view === 'normal' && s.mode.kind === 'sketch') {
      const sk = s.doc.features.find((f) => f.id === (s.mode as { id: string }).id) as SketchFeature | undefined;
      if (sk) {
        const f = sketchFrame(sk, s.build) ?? frameOfRef(sk.plane, s.build);
        dir = new Vector3(...f.normal);
        up = new Vector3(...f.yDir);
        c.set(...f.origin);
      }
    }
    camera.near = r / 100;
    camera.far = r * 400;
    camera.updateProjectionMatrix();
    up.projectOnPlane(dir.normalize()).normalize();
    flyTo(c.clone().add(dir.multiplyScalar(r * 3.2)), up, c, first ? 0 : 300);
  }, [seq, controls, camera, invalidate]);
  return null;
}

/** Helix / coil paths. */
function Curves() {
  const curves = useCadStore((s) => s.build?.curves);
  const lines = useMemo(() => Object.entries(curves ?? {}).map(([id, pts]) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pts, 3));
    const l = new Line(g, new LineBasicMaterial({ color: '#ffb86b' }));
    l.raycast = () => {};
    l.userData = { cadCurve: id };
    return l;
  }), [curves]);
  useEffect(() => () => lines.forEach((l) => { l.geometry.dispose(); (l.material as LineBasicMaterial).dispose(); }), [lines]);
  return <>{lines.map((l) => <primitive key={l.userData.cadCurve as string} object={l} />)}</>;
}

/** Sheet-metal flat patterns, with dashed bend lines (up: green, down: red). */
function FlatView() {
  const flats = useCadStore((s) => s.build?.flats);
  const items = useMemo(() => {
    let x = 0;
    return Object.entries(flats ?? {}).map(([id, f]) => {
      const dx = x - f.min[0];
      x += f.max[0] - f.min[0] + 20;
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(f.mesh.vertices, 3));
      g.setAttribute('normal', new Float32BufferAttribute(f.mesh.normals, 3));
      g.setIndex(new Uint32BufferAttribute(f.mesh.triangles, 1));
      const e = new BufferGeometry();
      e.setAttribute('position', new Float32BufferAttribute(f.mesh.lines, 3));
      const bends = f.bends.map((b) => {
        const bg = new BufferGeometry();
        bg.setAttribute('position', new Float32BufferAttribute([b.a[0], b.a[1], f.thickness + 0.02, b.b[0], b.b[1], f.thickness + 0.02], 3));
        return { g: bg, up: b.up };
      });
      return { id, dx, g, e, bends };
    });
  }, [flats]);
  useEffect(() => () => items.forEach((it) => { it.g.dispose(); it.e.dispose(); it.bends.forEach((b) => b.g.dispose()); }), [items]);
  return (
    <>
      {items.map((it) => (
        <group key={it.id} position={[it.dx, 0, 0]} name={`flat-${it.id}`}>
          <mesh geometry={it.g} raycast={() => {}}>
            <meshStandardMaterial color="#c9ccd6" roughness={0.5} metalness={0.3} side={DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
          </mesh>
          <lineSegments geometry={it.e} raycast={() => {}}>
            <lineBasicMaterial color="#1a1420" />
          </lineSegments>
          {it.bends.map((b, i) => (
            <lineSegments key={i} geometry={b.g} raycast={() => {}} onUpdate={(l) => l.computeLineDistances()}>
              <lineDashedMaterial color={b.up ? '#46d17a' : '#ff6b74'} dashSize={2} gapSize={1.2} />
            </lineSegments>
          ))}
        </group>
      ))}
    </>
  );
}

/** 3D Measure tool overlay: endpoint spheres and cyan/yellow measurement line. */
function MeasureOverlay({ size }: { size: number }) {
  const measuring = useInspect((s) => s.measuring);
  const picks = useInspect((s) => s.measurePicks);
  const lineGeo = useMemo(() => {
    if (!measuring || picks.length < 2) return null;
    const g = new BufferGeometry();
    const a = picks[0]!.point, b = picks[1]!.point;
    g.setAttribute('position', new Float32BufferAttribute([a[0], a[1], a[2], b[0], b[1], b[2]], 3));
    return g;
  }, [measuring, picks]);
  useEffect(() => () => { lineGeo?.dispose(); }, [lineGeo]);
  if (!measuring || !picks.length) return null;
  const r = Math.max(0.6, size * 0.014);
  return (
    <group name="measure-overlay" renderOrder={999}>
      {picks.map((p, i) => (
        <mesh key={i} position={p.point} raycast={() => {}} renderOrder={1000}>
          <sphereGeometry args={[r, 16, 12]} />
          <meshBasicMaterial color={i === 0 ? '#22d3ee' : '#facc15'} depthTest={false} />
        </mesh>
      ))}
      {lineGeo && (
        <lineSegments geometry={lineGeo} raycast={() => {}} renderOrder={999}>
          <lineBasicMaterial color="#22d3ee" depthTest={false} />
        </lineSegments>
      )}
    </group>
  );
}

/** 3D Center-of-Mass marker: sphere + orthogonal crosshair axes at combined CoM. */
function ComMarker({ size }: { size: number }) {
  const showCom = useCadStore((s) => s.showCom);
  const bodies = useCadStore((s) => s.build?.bodies);
  const com = useMemo<Vec3 | null>(() => {
    if (!showCom || !bodies?.length) return null;
    let vol = 0, cx = 0, cy = 0, cz = 0;
    for (const b of bodies) {
      const c = b.com ?? b.center;
      const v = Math.max(0, b.volume);
      vol += v;
      cx += c[0] * v;
      cy += c[1] * v;
      cz += c[2] * v;
    }
    if (vol <= 1e-12) return bodies[0]!.com ?? bodies[0]!.center;
    return [cx / vol, cy / vol, cz / vol];
  }, [showCom, bodies]);
  const crossGeo = useMemo(() => {
    if (!com) return null;
    const arm = Math.max(3, size * 0.09);
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([
      -arm, 0, 0, arm, 0, 0,
      0, -arm, 0, 0, arm, 0,
      0, 0, -arm, 0, 0, arm,
    ], 3));
    return g;
  }, [com, size]);
  useEffect(() => () => { crossGeo?.dispose(); }, [crossGeo]);
  if (!com || !crossGeo) return null;
  const r = Math.max(0.8, size * 0.018);
  return (
    <group position={com} name="com-marker" renderOrder={998}>
      <mesh raycast={() => {}} renderOrder={999}>
        <sphereGeometry args={[r, 16, 12]} />
        <meshBasicMaterial color="#f59e0b" depthTest={false} />
      </mesh>
      <lineSegments geometry={crossGeo} raycast={() => {}} renderOrder={998}>
        <lineBasicMaterial color="#fde047" depthTest={false} />
      </lineSegments>
    </group>
  );
}

export function CadView() {
  const build = useCadStore((s) => s.build);
  const mode = useCadStore((s) => s.mode);
  const flatView = useCadStore((s) => s.flatView) && !!build?.flats && Object.keys(build.flats).length > 0 && mode.kind !== 'sketch';
  const size = useMemo(() => {
    if (!build?.bodies.length) return 60;
    let r = 0;
    for (const b of build.bodies) r = Math.max(r, ...b.bbox[1].map(Math.abs), ...b.bbox[0].map(Math.abs));
    return Math.max(40, r * 2.4);
  }, [build]);
  return (
    <Canvas
      className="!absolute inset-0"
      frameloop="always"
      dpr={[1, 2]}
      gl={{ antialias: true, preserveDrawingBuffer: true }}
      onCreated={({ gl }) => { gl.localClippingEnabled = true; }}
      camera={{ fov: 35, near: 0.1, far: 50000, position: [90, -120, 100], up: [0, 0, 1] }}
      raycaster={{ params: { Line: { threshold: 0.6 }, Points: { threshold: 1 }, Mesh: {}, LOD: {}, Sprite: {} } }}
      onPointerMissed={(e) => {
        if (e.type !== 'click') return;
        const s = useCadStore.getState();
        if (s.mode.kind === 'none') useCadStore.setState({ selFaces: [], selEdges: [] });
      }}
      data-testid="cad-canvas"
    >
      <color attach="background" args={['#120d18']} />
      <hemisphereLight args={['#ffffff', '#2a2233', 1.3]} position={[0, 0, 1]} />
      <directionalLight intensity={1.6} position={[1, -1.5, 2.2]} />
      <directionalLight intensity={0.55} position={[-1.6, -0.6, 0.6]} />
      <directionalLight intensity={0.6} position={[-0.4, 1.8, 1.2]} />
      <OriginPlanes size={size} />
      <PlaneFeatures />
      {!flatView && build?.bodies.map((b, i) => <Body key={i} body={b} index={i} />)}
      {!flatView && build?.surfaces?.map((b, i) => <Body key={`s${i}`} body={b} index={i} surface />)}
      {!flatView && mode.kind !== 'sketch' && <SectionCaps />}
      {!flatView && mode.kind !== 'sketch' && <MeasureOverlay size={size} />}
      {!flatView && mode.kind !== 'sketch' && <ComMarker size={size} />}
      {!flatView && <Curves />}
      {flatView && <FlatView />}
      <SketchOverlays />
      <CadCollabLayer />
      {mode.kind === 'sketch' && <SketchEditor />}
      <ExtrudeHandle />
      <OrbitControls makeDefault enableDamping={false} screenSpacePanning />
      <CameraRig />
      <GizmoHelper alignment="bottom-right" margin={[64, 64]}>
        <GizmoViewport axisColors={['#ff8a8a', '#8dde8d', '#8ab8ff']} labelColor="#0e0a13" />
      </GizmoHelper>
    </Canvas>
  );
}
