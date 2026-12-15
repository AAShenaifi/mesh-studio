// Evaluated meshes (base mesh + modifier stack) and their render geometry.
import { useEffect, useMemo, useState } from 'react';
import { BufferGeometry, Float32BufferAttribute, Matrix4, Uint32BufferAttribute } from 'three';
import { kernel } from '../geometry/kernel';
import { dot, faceNormal, nFaces, topo, triangulateFace, vertexNormals, type Poly, type V3 } from './mesh/poly';
import { evaluate, hasAsync, MODIFIERS, type Modifier } from './mesh/modifiers';
import { objectMatrix, timelineOf, transformVerts, useStudio } from './store';
import { cachedMesh, usePhysicsCache } from './physics/cache';
import type { StudioDoc, StudioMode, StudioObject } from './types';
import { skinMesh } from './rig';
import { latticeDeform } from './mesh/cage';
import { evalDoc } from './depsgraph';
import { multiresEvaluate } from './multires';
import { mixShapeKeys } from './shapekeys';
import { geoRefs, runGeoModifier } from './geonodes/modifier';
import { useGeoKernel } from './geonodes/manifold';

/** Other objects referenced by modifiers (Boolean) in this object's local space, sync stack only. */
function contextFor(o: StudioObject, doc: StudioDoc, render = false) {
  const plainMesh = (x: StudioObject) => evaluate(x.mesh, x.modifiers.filter((m) => m.show && !MODIFIERS[m.type].async && m.type !== 'geonodes')) as Poly;
  return {
    kernel,
    geoNodes: (m: Poly, md: Modifier, last: boolean) => runGeoModifier(m, md, { doc, self: o, meshOf: plainMesh, matrixOf: objectMatrix, record: !render }, last),
    multires: (m: Poly, md: Modifier) => (o.multires?.sculpting ? m : multiresEvaluate(m, o.multires, Number(md.params[render ? 'render' : 'levels'] ?? 0))),
    otherMesh: (id: string) => {
      const other = doc.objects.find((x) => x.id === id);
      if (!other || other.id === o.id) return null;
      const syncMods = other.modifiers.filter((m) => !MODIFIERS[m.type].async);
      const em = evaluate(other.mesh, syncMods) as Poly;
      const m = new Matrix4().copy(objectMatrix(o)).invert().multiply(objectMatrix(other));
      return { ...em, v: transformVerts(em.v, m) };
    },
    lattice: (m: Poly, md: Modifier) => {
      const l = doc.objects.find((x) => x.id === md.params.object);
      if (!l?.lattice || l.id === o.id) return m;
      return latticeDeform(m, l.lattice, mixShapeKeys(l).v, new Matrix4().copy(objectMatrix(l)).invert().multiply(objectMatrix(o)), Number(md.params.strength ?? 1));
    },
    skin: (armId: string, mesh: Poly) => {
      const a = doc.objects.find((x) => x.id === armId);
      if (!a?.armature) return mesh;
      const toArm = new Matrix4().copy(objectMatrix(a)).invert().multiply(objectMatrix(o));
      return skinMesh(mesh, o.groups, a.armature, toArm);
    },
  };
}

// identity of referenced objects as one stable string (memo dependency of fixed size)
const refIds = new WeakMap<object, number>();
let refN = 0;
const refSig = (refs: Array<object | undefined>) => refs.map((r) => (r ? (refIds.get(r) ?? (refIds.set(r, ++refN), refN)) : 0)).join(',');

/** Sculpt works on the base mesh; texture / weight painting see the armature pose but keep the topology. */
const visibleMods = (mods: Modifier[], mode: StudioMode) =>
  mode === 'sculpt' ? [] : mode === 'texture' || mode === 'weight' ? mods.filter((m) => m.show && m.type === 'armature') : mods.filter((m) => m.show);

/** The object's mesh after its modifiers (falls back to the base mesh while async modifiers run). */
export function useEvaluated(o: StudioObject, mode: StudioMode = 'object'): { mesh: Poly; pending: boolean; error: string | null } {
  const doc = useStudio((s) => evalDoc(s.doc));
  // cloth / soft body cache: the simulated vertices replace the base mesh in Object mode
  usePhysicsCache((s) => s.version);
  const simulated = mode === 'object' ? cachedMesh(o, timelineOf(doc).frame) : null;
  if (simulated) o = { ...o, mesh: simulated, shapeKeys: undefined };
  const mods = visibleMods(o.modifiers, mode);
  const refs = mods.filter((m) => m.type === 'boolean' || m.type === 'armature' || m.type === 'shrinkwrap' || m.type === 'lattice').map((m) => doc.objects.find((x) => x.id === m.params.object));
  // Geometry Nodes: the trees and the objects they read are inputs too
  const geoKernel = useGeoKernel((s) => s.ready);
  const usesGeo = mods.some((m) => m.type === 'geonodes');
  if (usesGeo) refs.push(doc.geoTrees as unknown as StudioObject, ...geoRefs(o, doc).map((id) => doc.objects.find((x) => x.id === id)));
  const async = hasAsync(mods);
  const sync = useMemo(() => {
    if (async) return null;
    try {
      const r = evaluate(mixShapeKeys(o), mods, contextFor(o, doc));
      // a Geometry Nodes boolean waits for its kernel; geoKernel re-runs this when it is ready
      if (r instanceof Promise) { r.catch(() => {}); return { mesh: o.mesh, error: null }; }
      return { mesh: r, error: null };
    } catch (e) {
      return { mesh: o.mesh, error: e instanceof Error ? e.message : String(e) };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.mesh, o.shapeKeys, o.modifiers, o.groups, o.multires, o.position, o.rotation, o.scale, mode, async, refSig(refs), geoKernel]);
  const [res, setRes] = useState<{ key: unknown[]; mesh: Poly; error: string | null } | null>(null);
  const key = [o.mesh, o.shapeKeys, o.modifiers, o.groups, o.multires, mode, refSig(refs)];
  useEffect(() => {
    if (!async) return;
    let alive = true;
    Promise.resolve(evaluate(mixShapeKeys(o), mods, contextFor(o, doc)))
      .then((mesh) => alive && setRes({ key, mesh, error: null }))
      .catch((e) => alive && setRes({ key, mesh: o.mesh, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, key);
  if (sync) return { ...sync, pending: false };
  const fresh = res && res.key.length === key.length && res.key.every((k, i) => k === key[i]);
  return { mesh: res?.mesh ?? o.mesh, pending: !fresh, error: res?.error ?? null };
}

/** Evaluated mesh for export / sending (always waits for asynchronous modifiers). */
export async function evaluatedMesh(o: StudioObject, doc: StudioDoc = useStudio.getState().doc): Promise<Poly> {
  const cached = cachedMesh(o, timelineOf(doc).frame);
  const src = cached ? { ...o, mesh: cached, shapeKeys: undefined } : o;
  return Promise.resolve(evaluate(mixShapeKeys(src), o.modifiers.filter((m) => m.show), contextFor(o, evalDoc(doc), true)));
}

// ---------------------------------------------------------------- render geometry

export interface RenderGeo {
  geometry: BufferGeometry;
  /** Source face of every triangle. */
  triFace: Uint32Array;
}

/**
 * Triangles with normals: flat (per face), smooth (per vertex) or auto-smooth (per corner, smoothing
 * only across edges flatter than `angle`). Triangles are grouped by material slot.
 */
export function renderGeometry(m: Poly, smooth: boolean, autoSmooth = 0, slots = 1): RenderGeo {
  const nf = nFaces(m);
  const tris: number[] = [];
  const tf: number[] = [];
  for (let f = 0; f < nf; f++) {
    const before = tris.length;
    triangulateFace(m, f, tris);
    for (let i = before; i < tris.length; i += 3) tf.push(f);
  }
  // order by material slot
  const order = Array.from({ length: tf.length }, (_, i) => i);
  const slotOf = (t: number) => Math.min(slots - 1, m.fm?.[tf[t]!] ?? 0);
  if (slots > 1) order.sort((a, b) => slotOf(a) - slotOf(b));
  const n = order.length;
  const pos = new Float32Array(n * 9);
  const nor = new Float32Array(n * 9);
  const uvs = new Float32Array(n * 6);
  // UV of a triangle corner: the mesh's own UVs, or a box projection (so textures still show)
  const hasUv = !!m.uv && m.uv.length === m.fv.length * 2;
  let bb = 1;
  if (!hasUv) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < m.v.length; i++) { lo = Math.min(lo, m.v[i]!); hi = Math.max(hi, m.v[i]!); }
    bb = hi - lo || 1;
  }
  const cornerUV = (f: number, v: number, nn: V3, out: Float32Array, o: number) => {
    if (hasUv) {
      for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) if (m.fv[c] === v) { out[o] = m.uv![c * 2]!; out[o + 1] = m.uv![c * 2 + 1]!; return; }
      return;
    }
    const ax = Math.abs(nn[0]), ay = Math.abs(nn[1]), az = Math.abs(nn[2]);
    const x = m.v[v * 3]! / bb, y = m.v[v * 3 + 1]! / bb, z = m.v[v * 3 + 2]! / bb;
    if (az >= ax && az >= ay) { out[o] = x; out[o + 1] = y; } else if (ax >= ay) { out[o] = y; out[o + 1] = z; } else { out[o] = x; out[o + 1] = z; }
  };
  const triFace = new Uint32Array(n);
  const fn: V3[] = [];
  for (let f = 0; f < nf; f++) fn.push(faceNormal(m, f));
  const vn = smooth && !autoSmooth ? vertexNormals(m) : null;
  // auto smooth: corner normal = average of face normals around the vertex within the angle
  const t = smooth && autoSmooth ? topo(m) : null;
  const lim = Math.cos((autoSmooth * Math.PI) / 180);
  const cornerNormal = (v: number, f: number): V3 => {
    if (!t) return fn[f]!;
    let x = 0, y = 0, z = 0;
    const own = fn[f]!;
    for (let k = t.vfo[v]!; k < t.vfo[v + 1]!; k++) {
      const g = t.vf[k]!;
      if (g !== f && dot(fn[g]!, own) < lim) continue;
      x += fn[g]![0]; y += fn[g]![1]; z += fn[g]![2];
    }
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };
  for (let i = 0; i < n; i++) {
    const ti = order[i]!;
    const f = tf[ti]!;
    triFace[i] = f;
    for (let k = 0; k < 3; k++) {
      const v = tris[ti * 3 + k]!;
      const o = i * 9 + k * 3;
      pos[o] = m.v[v * 3]!;
      pos[o + 1] = m.v[v * 3 + 1]!;
      pos[o + 2] = m.v[v * 3 + 2]!;
      const nn: V3 = !smooth ? fn[f]! : vn ? [vn[v * 3]!, vn[v * 3 + 1]!, vn[v * 3 + 2]!] : cornerNormal(v, f);
      nor[o] = nn[0];
      nor[o + 1] = nn[1];
      nor[o + 2] = nn[2];
      cornerUV(f, v, fn[f]!, uvs, i * 6 + k * 2);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  if (slots > 1) {
    let start = 0;
    for (let s = 0; s < slots; s++) {
      let end = start;
      while (end < n && slotOf(order[end]!) === s) end++;
      if (end > start) g.addGroup(start * 3, (end - start) * 3, s);
      start = end;
    }
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return { geometry: g, triFace };
}

/** Indexed smooth geometry whose vertices are the mesh vertices (for sculpting). */
export function sculptGeometry(m: Poly): RenderGeo {
  const tris: number[] = [];
  const tf: number[] = [];
  for (let f = 0; f < nFaces(m); f++) {
    const before = tris.length;
    triangulateFace(m, f, tris);
    for (let i = before; i < tris.length; i += 3) tf.push(f);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(m.v.slice(), 3));
  g.setAttribute('normal', new Float32BufferAttribute(vertexNormals(m), 3));
  g.setIndex(new Uint32BufferAttribute(Uint32Array.from(tris), 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return { geometry: g, triFace: Uint32Array.from(tf) };
}

/** Edge list for wire overlays (2 vertices per edge). */
export function edgePositions(m: Poly): Float32Array {
  const t = topo(m);
  const ne = t.edges.length / 2;
  const out = new Float32Array(ne * 6);
  for (let e = 0; e < ne; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    out.set(m.v.subarray(a * 3, a * 3 + 3), e * 6);
    out.set(m.v.subarray(b * 3, b * 3 + 3), e * 6 + 3);
  }
  return out;
}

