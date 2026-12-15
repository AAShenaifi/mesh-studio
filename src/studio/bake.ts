// Texture baking: what a surface looks like (shadowing, thickness, curvature, detail of another mesh, colour,
// light) is measured per pixel of its UV map and stored as an image.
import { create } from 'zustand';
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Matrix3, Matrix4, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { evalDoc } from './depsgraph';
import { evaluatedMesh } from './eval';
import { bakeGraph, hexToRgb } from './nodes';
import { canvasOf } from './textures';
import { faceNormal, nFaces, topo, triangulateFace, vertexNormals, type Poly, type V3 } from './mesh/poly';
import { activeObject, fail, isMesh, objectById, objectMatrix, say, sid, useStudio, worldOf } from './store';
import type { StudioDoc, StudioObject, StudioTexture } from './types';

export type BakeType = 'ao' | 'thickness' | 'curvature' | 'normal' | 'color' | 'light';
export const BAKES: Record<BakeType, { label: string; why: string; distance?: string; samples?: boolean; base?: boolean }> = {
  ao: { label: 'Ambient occlusion', why: 'Corners and gaps dark, open surfaces white.', distance: 'Reach (mm)', samples: true, base: true },
  thickness: { label: 'Thickness', why: 'Thin walls dark, thick places white.', distance: 'White at (mm)', samples: true },
  curvature: { label: 'Curvature', why: 'Edges bright, hollows dark, flat grey.', distance: 'Full at radius (mm)' },
  normal: { label: 'Normal map', why: 'Detail of a finer mesh, for use on this simpler one.', distance: 'Search distance (mm)' },
  color: { label: 'Base colour', why: 'Material colours, images and nodes in one image.', base: true },
  light: { label: 'Colour with light', why: 'Colour with the scene lights, shadows and sky.', distance: 'Sky shadow reach (mm)', samples: true, base: true },
};

export const useBake = create<{ running: null | { label: string; done: number }; cancel: boolean }>()(() => ({ running: null, cancel: false }));

interface Tris { pos: Float32Array; nor: Float32Array; face: Uint32Array }

/** World triangles of a mesh, with smooth normals where the object is smooth. */
function trisOf(m: Poly, o: StudioObject, M: Matrix4): Tris {
  const N = new Matrix3().getNormalMatrix(M);
  const vn = vertexNormals(m);
  const t = o.smooth && o.autoSmooth ? topo(m) : null;
  const lim = Math.cos((o.autoSmooth * Math.PI) / 180);
  const fn: V3[] = Array.from({ length: nFaces(m) }, (_, f) => faceNormal(m, f));
  const pos: number[] = [], nor: number[] = [], face: number[] = [];
  const p = new Vector3(), tri: number[] = [];
  const flip = M.determinant() < 0;
  for (let f = 0; f < nFaces(m); f++) {
    tri.length = 0;
    triangulateFace(m, f, tri);
    for (let i = 0; i < tri.length; i += 3) {
      face.push(f);
      for (const k of flip ? [0, 2, 1] : [0, 1, 2]) {
        const v = tri[i + k]!;
        p.set(m.v[v * 3]!, m.v[v * 3 + 1]!, m.v[v * 3 + 2]!).applyMatrix4(M);
        pos.push(p.x, p.y, p.z);
        if (!o.smooth) p.set(...fn[f]!);
        else if (!t) p.set(vn[v * 3]!, vn[v * 3 + 1]!, vn[v * 3 + 2]!);
        else { p.set(0, 0, 0); for (let q = t.vfo[v]!; q < t.vfo[v + 1]!; q++) { const g = fn[t.vf[q]!]!; if (g[0] * fn[f]![0] + g[1] * fn[f]![1] + g[2] * fn[f]![2] >= lim) p.add(new Vector3(...g)); } }
        p.applyMatrix3(N).normalize();
        nor.push(p.x, p.y, p.z);
      }
    }
  }
  return { pos: Float32Array.from(pos), nor: Float32Array.from(nor), face: Uint32Array.from(face) };
}
const bvhOf = (list: Tris[]) => {
  const n = list.reduce((a, t) => a + t.pos.length, 0);
  const pos = new Float32Array(n), nor = new Float32Array(n);
  let k = 0;
  for (const t of list) { pos.set(t.pos, k); nor.set(t.nor, k); k += t.pos.length; }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  // three-mesh-bvh reorders the index, so the triangles are addressed through it
  return { bvh: new MeshBVH(g), index: g.index!.array as ArrayLike<number>, nor };
};

/** Evenly spread directions over the half sphere, denser near the axis (cosine), fixed for every pixel. */
export const hemisphere = (n: number): V3[] => Array.from({ length: n }, (_, i) => { const u = (i + 0.5) / n, a = i * 2.399963229728653, r = Math.sqrt(u); return [r * Math.cos(a), r * Math.sin(a), Math.sqrt(1 - u)]; });

/** Mean curvature per vertex (1/mm, outward positive). */
export function vertexCurvature(m: Poly): Float32Array {
  const t = topo(m), n = vertexNormals(m);
  const sum = new Float32Array(m.v.length / 3), cnt = new Float32Array(sum.length);
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    const d = [0, 1, 2].map((k) => m.v[b * 3 + k]! - m.v[a * 3 + k]!), l2 = d[0]! ** 2 + d[1]! ** 2 + d[2]! ** 2;
    if (l2 < 1e-12) continue;
    const k = [0, 1, 2].reduce((s, c) => s + (n[b * 3 + c]! - n[a * 3 + c]!) * d[c]!, 0) / l2;
    for (const v of [a, b]) { sum[v]! += k; cnt[v]!++; }
  }
  return sum.map((x, i) => (cnt[i] ? x / cnt[i]! : 0));
}

const srgb = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.max(0, x) ** (1 / 2.4) - 0.055);
const lin = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

/** Linear base colour of a material at a UV. */
function colorSampler(doc: StudioDoc, id: string | undefined): (u: number, v: number) => V3 {
  const m = doc.materials.find((x) => x.id === id);
  if (!m) return () => [0.5, 0.5, 0.5];
  let cv: HTMLCanvasElement | null = null;
  if (m.nodes) cv = bakeGraph(m.nodes, doc.textures ?? []).canvases.color;
  else if (m.map) { const t = doc.textures?.find((x) => x.id === m.map); if (t) cv = canvasOf(t); }
  if (!cv) { const c = hexToRgb(m.color).map(lin) as V3; return () => c; }
  const { width: w, height: h } = cv;
  const d = cv.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  return (u, v) => { const x = Math.min(w - 1, Math.floor((u - Math.floor(u)) * w)), y = Math.min(h - 1, Math.floor((1 - (v - Math.floor(v))) * h)), i = (Math.max(0, y) * w + x) * 4; return [lin(d[i]! / 255), lin(d[i + 1]! / 255), lin(d[i + 2]! / 255)]; };
}

export interface BakeOptions { type: BakeType; size: number; samples: number; distance: number; source?: string; margin?: number; /** Light baking: how often light is reflected on its way (0 = direct light and sky only). */ bounces?: number }
export interface Baked { pixels: Uint8ClampedArray; covered: number; note: string }

/** Measures the image (no changes to the scene). */
export async function bakePixels(o0: StudioObject, b: BakeOptions, doc0: StudioDoc = useStudio.getState().doc, progress: (f: number) => boolean = () => true): Promise<Baked> {
  const doc = evalDoc(doc0);
  const o = doc.objects.find((x) => x.id === o0.id) ?? o0;
  const size = Math.max(16, Math.min(4096, Math.round(b.size)));
  const dist = Math.max(0.001, b.distance);
  let m = await evaluatedMesh(o, doc0);
  let note = '';
  const hasUv = (x: Poly) => !!x.uv && x.uv.length === x.fv.length * 2 && x.uv.some((q) => q !== 0);
  if (!hasUv(m)) {
    if (!hasUv(o.mesh)) throw new Error('This mesh has no UV map. Unwrap it first (UV tab, Smart UV).');
    m = o.mesh;
    note = 'Baked without the modifiers: they remove the UV map. Apply them and unwrap to include them.';
  }
  const M = objectMatrix(o);
  const own = trisOf(m, o, M);
  const n = own.face.length;
  // triangles of everything that can cast shadows or carry the detail
  let bvh: ReturnType<typeof bvhOf> | null = null;
  const owners: StudioObject[] = [], slots: Array<Uint16Array | undefined> = [], triOwner: number[] = [], triFaceOf: number[] = [];
  if (b.type === 'ao' || b.type === 'light') {
    const list = [own];
    owners.push(o);
    for (const x of doc.objects) if (x.id !== o.id && isMesh(x) && x.visible && !x.renderHide && x.mesh.fv.length) { const em = await evaluatedMesh(x, doc0); list.push(trisOf(em, x, objectMatrix(x))); owners.push(x); slots.push(em.fm); }
    slots.unshift(m.fm);
    list.forEach((t, k) => { for (let q = 0; q < t.face.length; q++) { triOwner.push(k); triFaceOf.push(t.face[q]!); } });
    bvh = bvhOf(list);
  } else if (b.type === 'thickness') bvh = bvhOf([own]);
  else if (b.type === 'normal') {
    const src = doc.objects.find((x) => x.id === b.source);
    if (!src || !isMesh(src) || src.id === o.id) throw new Error('Choose the finer mesh that has the detail.');
    bvh = bvhOf([trisOf(await evaluatedMesh(src, doc0), src, objectMatrix(src))]);
  }
  const curv = b.type === 'curvature' ? vertexCurvature(m) : null;
  const colors = o.materials.map((id) => colorSampler(doc, id));
  const dirs = hemisphere(Math.max(1, Math.min(1024, Math.round(b.samples))));
  const lights = b.type === 'light' ? doc.objects.filter((x) => x.visible && x.light).map((x) => ({ L: x.light!, M: objectMatrix(x), c: new Color(x.light!.color) })) : [];
  const w = worldOf(doc);
  const sky = (w.mode === 'color' ? [w.horizon, w.horizon] : w.mode === 'sky' ? [w.top, w.horizon] : ['#ffffff', '#ffffff']).map((c) => hexToRgb(c).map(lin));
  const px = new Uint8ClampedArray(size * size * 4);
  const ray = new Ray(), P = new Vector3(), N = new Vector3(), T = new Vector3(), B = new Vector3(), d = new Vector3();
  const eps = Math.max(1e-4, dist * 1e-4);
  const hit = (from: Vector3, dir: Vector3, far: number) => { ray.origin.copy(from); ray.direction.copy(dir); return bvh!.bvh.raycastFirst(ray, DoubleSide, 0, far); };
  const frame = (nn: Vector3) => { T.set(Math.abs(nn.x) < 0.8 ? 1 : 0, Math.abs(nn.x) < 0.8 ? 0 : 1, 0).cross(nn).normalize(); B.copy(nn).cross(T); };
  const open = (p: Vector3, nn: Vector3) => {
    frame(nn);
    let free = 0;
    for (const q of dirs) { d.set(0, 0, 0).addScaledVector(T, q[0]).addScaledVector(B, q[1]).addScaledVector(nn, q[2]); if (!hit(p, d, dist)) free++; }
    return free / dirs.length;
  };
  const bounces = b.type === 'light' ? Math.max(0, Math.min(8, Math.round(b.bounces ?? 0))) : 0;
  /** Light that reaches a point straight from the lamps. */
  const direct = (p: Vector3, nn: Vector3): V3 => {
    const sum: V3 = [0, 0, 0];
    for (const { L, M: LM, c: lc } of lights) {
      const lp = new Vector3().setFromMatrixPosition(LM), ax = new Vector3(0, 0, -1).transformDirection(LM);
      const to = L.type === 'sun' ? ax.clone().negate() : lp.clone().sub(p);
      const far = L.type === 'sun' ? 1e6 : to.length();
      to.normalize();
      let k = nn.dot(to);
      if (k <= 0) continue;
      if (L.type === 'sun') k *= L.power;
      else {
        // the same light strengths as the renderer
        k *= (L.type === 'area' ? L.power * 4 * Math.max(0, -to.dot(ax)) : L.power * 10) / Math.max(1, far * far);
        if (L.type === 'spot') { const co = -to.dot(ax), c0 = Math.cos((L.spotSize * Math.PI) / 360), c1 = Math.cos((L.spotSize * Math.PI * (1 - L.spotBlend)) / 360); k *= c1 > c0 ? Math.max(0, Math.min(1, (co - c0) / (c1 - c0))) : co >= c0 ? 1 : 0; }
        if (L.ies) { const pr = doc.iesProfiles?.find((x) => x.id === L.ies); if (pr) { const deg = (Math.acos(Math.max(-1, Math.min(1, -to.dot(ax)))) * 180) / Math.PI; k *= (pr.candela[Math.round(deg)] ?? 0) / (Math.max(...pr.candela) || 1); } }
      }
      if (k > 0 && !(L.castShadow && hit(p, to, far - eps))) [lc.r, lc.g, lc.b].forEach((x, q) => { sum[q]! += (x * k) / Math.PI; });
    }
    return sum;
  };
  // average colour and own light of every material, for what is seen in reflections
  const mean = new Map<string, { c: V3; e: V3 }>();
  const look = (id: string | undefined) => {
    const key = id ?? '';
    let v = mean.get(key);
    if (!v) {
      const f = colorSampler(doc, id), c: V3 = [0, 0, 0], mt = doc.materials.find((x) => x.id === id);
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) f((x + 0.5) / 8, (y + 0.5) / 8).forEach((q, k) => { c[k]! += q / 64; });
      const em = mt && mt.emissiveStrength > 0 ? hexToRgb(mt.emissive).map((q) => lin(q) * mt.emissiveStrength) as V3 : [0, 0, 0] as V3;
      mean.set(key, (v = { c, e: em }));
    }
    return v;
  };
  let seed = 1;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  /** Light arriving along a ray. */
  const incoming = (from: Vector3, way: Vector3, left: number): V3 => {
    const h = hit(from, way, 1e6);
    if (!h || h.faceIndex == null) { const up = way.z * 0.5 + 0.5; return [0, 1, 2].map((k) => (sky[0]![k]! * up + sky[1]![k]! * (1 - up)) * w.strength) as V3; }
    const tri = Math.floor(Math.min(bvh!.index[h.faceIndex * 3]!, bvh!.index[h.faceIndex * 3 + 1]!, bvh!.index[h.faceIndex * 3 + 2]!) / 3);
    const own2 = owners[triOwner[tri]!]!, slot = slots[triOwner[tri]!]?.[triFaceOf[tri]!] ?? 0;
    const mat = look(own2.materials[Math.min(own2.materials.length - 1, slot)]);
    const nn = h.face!.normal.clone();
    if (nn.dot(way) > 0) nn.negate();
    const p = h.point.clone().addScaledVector(nn, eps);
    const e = direct(p, nn);
    if (left > 0) {
      const u = rnd(), a = rnd() * 2 * Math.PI, r = Math.sqrt(u), t = new Vector3(Math.abs(nn.x) < 0.8 ? 1 : 0, Math.abs(nn.x) < 0.8 ? 0 : 1, 0).cross(nn).normalize(), bt = nn.clone().cross(t);
      const dd = new Vector3().addScaledVector(t, r * Math.cos(a)).addScaledVector(bt, r * Math.sin(a)).addScaledVector(nn, Math.sqrt(1 - u));
      incoming(p, dd, left - 1).forEach((x, k) => { e[k]! += x; });
    }
    return [0, 1, 2].map((k) => mat.e[k]! + mat.c[k]! * e[k]!) as V3;
  };
  const corner = (f: number, v: number) => { for (let c = m.fo[f]!; c < m.fo[f + 1]!; c++) if (m.fv[c] === v) return c; return m.fo[f]!; };
  let covered = 0, last = performance.now();
  const tri: number[] = [];
  let ti = 0;
  const flip = M.determinant() < 0;
  for (let f = 0; f < nFaces(m); f++) {
    tri.length = 0;
    triangulateFace(m, f, tri);
    const color = colors[Math.min(colors.length - 1, m.fm?.[f] ?? 0)] ?? (() => [0.5, 0.5, 0.5] as V3);
    for (let i = 0; i < tri.length; i += 3, ti++) {
      const vs = (flip ? [0, 2, 1] : [0, 1, 2]).map((k) => tri[i + k]!);
      const uv = vs.map((v) => { const c = corner(f, v); return [m.uv![c * 2]!, m.uv![c * 2 + 1]!] as [number, number]; });
      const [a, e, g] = uv as [[number, number], [number, number], [number, number]];
      const det = (e[0] - a[0]) * (g[1] - a[1]) - (g[0] - a[0]) * (e[1] - a[1]);
      if (Math.abs(det) < 1e-14) continue;
      const pos = [0, 1, 2].map((k) => new Vector3().fromArray(own.pos, ti * 9 + k * 3)), nor = [0, 1, 2].map((k) => new Vector3().fromArray(own.nor, ti * 9 + k * 3));
      // direction of growing U and V on the surface (tangent space of the normal map)
      const E1 = pos[1]!.clone().sub(pos[0]!), E2 = pos[2]!.clone().sub(pos[0]!);
      const tu = E1.clone().multiplyScalar(g[1] - a[1]).addScaledVector(E2, -(e[1] - a[1])).divideScalar(det);
      const x0 = Math.max(0, Math.floor(Math.min(a[0], e[0], g[0]) * size - 0.5)), x1 = Math.min(size - 1, Math.ceil(Math.max(a[0], e[0], g[0]) * size));
      const y0 = Math.max(0, Math.floor(Math.min(a[1], e[1], g[1]) * size - 0.5)), y1 = Math.min(size - 1, Math.ceil(Math.max(a[1], e[1], g[1]) * size));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const u = (x + 0.5) / size, v = (y + 0.5) / size;
          const l1 = ((u - a[0]) * (g[1] - a[1]) - (g[0] - a[0]) * (v - a[1])) / det, l2 = ((e[0] - a[0]) * (v - a[1]) - (u - a[0]) * (e[1] - a[1])) / det, l0 = 1 - l1 - l2;
          if (l0 < -1e-9 || l1 < -1e-9 || l2 < -1e-9) continue;
          const at = ((size - 1 - y) * size + x) * 4;
          P.set(0, 0, 0).addScaledVector(pos[0]!, l0).addScaledVector(pos[1]!, l1).addScaledVector(pos[2]!, l2);
          N.set(0, 0, 0).addScaledVector(nor[0]!, l0).addScaledVector(nor[1]!, l1).addScaledVector(nor[2]!, l2).normalize();
          let r = 0, gg = 0, bb = 0;
          if (b.type === 'ao') { P.addScaledVector(N, eps); r = gg = bb = open(P, N); }
          else if (b.type === 'thickness') {
            frame(N);
            let s = 0;
            P.addScaledVector(N, -eps);
            for (const q of dirs) { d.set(0, 0, 0).addScaledVector(T, q[0]).addScaledVector(B, q[1]).addScaledVector(N, -q[2]); const h = hit(P, d, dist); s += h ? h.distance / dist : 1; }
            r = gg = bb = s / dirs.length;
          } else if (curv) { r = gg = bb = 0.5 + 0.5 * Math.max(-1, Math.min(1, (curv[vs[0]!]! * l0 + curv[vs[1]!]! * l1 + curv[vs[2]!]! * l2) * dist)); }
          else if (b.type === 'normal') {
            const out = hit(P, d.copy(N), dist), inn = hit(P, B.copy(N).negate(), dist);
            const h = !out ? inn : !inn ? out : out.distance <= inn.distance ? out : inn;
            const q = N.clone();
            if (h && h.face) {
              const [ia, ib, ic] = [h.face.a, h.face.b, h.face.c];
              const A = new Vector3().fromBufferAttribute(bvh!.bvh.geometry.getAttribute('position') as never, ia), BB = new Vector3().fromBufferAttribute(bvh!.bvh.geometry.getAttribute('position') as never, ib), C = new Vector3().fromBufferAttribute(bvh!.bvh.geometry.getAttribute('position') as never, ic);
              const n0 = BB.clone().sub(A).cross(C.clone().sub(A)), area = n0.lengthSq() || 1;
              const wa = BB.clone().sub(h.point).cross(C.clone().sub(h.point)).dot(n0) / area, wb = C.clone().sub(h.point).cross(A.clone().sub(h.point)).dot(n0) / area, wc = 1 - wa - wb;
              q.set(0, 0, 0);
              for (const [vi, ww] of [[ia, wa], [ib, wb], [ic, wc]] as const) q.addScaledVector(new Vector3().fromArray(bvh!.nor, vi * 3), ww);
              q.normalize();
              if (q.dot(N) < 0) q.copy(N);
            }
            const t = tu.clone().addScaledVector(N, -tu.dot(N)).normalize();
            const bt = N.clone().cross(t).multiplyScalar(det < 0 ? -1 : 1);
            r = q.dot(t) * 0.5 + 0.5; gg = q.dot(bt) * 0.5 + 0.5; bb = q.dot(N) * 0.5 + 0.5;
          } else {
            const c = color(u, v);
            if (b.type === 'color') [r, gg, bb] = c.map(srgb) as V3;
            else {
              P.addScaledVector(N, eps);
              const sum = direct(P, N);
              if (bounces) {
                seed = (at * 2654435761 + 12345) >>> 0;
                frame(N);
                const T2 = T.clone(), B2 = B.clone(), P2 = P.clone(), N2 = N.clone(), tw = rnd() * 2 * Math.PI, ct = Math.cos(tw), st = Math.sin(tw), got: V3 = [0, 0, 0];
                for (const q of dirs) { const way = new Vector3().addScaledVector(T2, q[0] * ct - q[1] * st).addScaledVector(B2, q[0] * st + q[1] * ct).addScaledVector(N2, q[2]); incoming(P2, way, bounces - 1).forEach((x, k) => { got[k]! += x; }); }
                got.forEach((x, k) => { sum[k]! += x / dirs.length; });
              } else {
                const free = open(P, N), up = N.z * 0.5 + 0.5;
                for (let k = 0; k < 3; k++) sum[k]! += (sky[0]![k]! * up + sky[1]![k]! * (1 - up)) * w.strength * free;
              }
              [r, gg, bb] = c.map((x, q) => srgb(Math.min(1, x * sum[q]!))) as V3;
            }
          }
          px[at] = Math.round(r * 255); px[at + 1] = Math.round(gg * 255); px[at + 2] = Math.round(bb * 255);
          if (!px[at + 3]) covered++;
          px[at + 3] = 255;
        }
        if (performance.now() - last > 60) {
          if (!progress(ti / n)) throw new Error('Baking stopped.');
          await new Promise((res) => setTimeout(res, 0));
          last = performance.now();
        }
      }
    }
  }
  if (!covered) throw new Error('Nothing to bake: the UV map is outside the image. Pack it first (UV tab).');
  // grow the islands a little, so that no background shows at their edges
  for (let k = 0; k < (b.margin ?? Math.max(2, Math.round(size / 128))); k++) {
    const prev = px.slice();
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      if (prev[i + 3]) continue;
      let c = 0, r = 0, g = 0, q = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
        const X = x + dx, Y = y + dy, j = (Y * size + X) * 4;
        if (X < 0 || Y < 0 || X >= size || Y >= size || !prev[j + 3]) continue;
        r += prev[j]!; g += prev[j + 1]!; q += prev[j + 2]!; c++;
      }
      if (c) { px[i] = r / c; px[i + 1] = g / c; px[i + 2] = q / c; px[i + 3] = 255; }
    }
  }
  const bg = b.type === 'normal' ? [128, 128, 255] : b.type === 'curvature' ? [128, 128, 128] : [0, 0, 0];
  for (let i = 0; i < px.length; i += 4) if (!px[i + 3]) { px[i] = bg[0]!; px[i + 1] = bg[1]!; px[i + 2] = bg[2]!; px[i + 3] = 255; }
  return { pixels: px, covered, note };
}

/** Bakes the active object into a new texture, and uses it in the material when asked. */
export async function bakeActive(b: BakeOptions, use: boolean): Promise<StudioTexture | null> {
  const o = activeObject();
  if (!o || !isMesh(o)) { fail('Select a mesh.'); return null; }
  if (useBake.getState().running) return null;
  useBake.setState({ running: { label: BAKES[b.type].label, done: 0 }, cancel: false });
  try {
    const size = Math.max(16, Math.min(4096, Math.round(b.size)));
    const r = await bakePixels(o, b, undefined, (done) => { useBake.setState((s) => ({ running: s.running && { ...s.running, done } })); return !useBake.getState().cancel; });
    const c = document.createElement('canvas');
    c.width = c.height = size;
    c.getContext('2d')!.putImageData(new ImageData(r.pixels as never, size, size), 0, 0);
    const t: StudioTexture = { id: sid('t'), name: `${o.name} ${BAKES[b.type].label.toLowerCase()}`, w: size, h: size, data: c.toDataURL('image/png') };
    const s = useStudio.getState();
    const now = objectById(o.id, s);
    let doc: StudioDoc = { ...s.doc, textures: [...(s.doc.textures ?? []), t] };
    const id = now?.materials[0];
    if (use && id) doc = { ...doc, materials: doc.materials.map((m) => (m.id !== id ? m : b.type === 'normal' ? { ...m, normalMap: t.id } : { ...m, map: t.id, color: '#ffffff', nodes: undefined })) };
    s.commit(`Bake ${BAKES[b.type].label.toLowerCase()}`, { doc });
    useStudio.setState({ activeTexture: t.id });
    say(`Baked "${t.name}".${r.note ? ` ${r.note}` : ''}`);
    return t;
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return null;
  } finally {
    useBake.setState({ running: null });
  }
}
