// Cloth and soft bodies: position-based dynamics on the mesh vertices (Blender's Cloth / Soft Body).
// Cloth: stretch (edges), shear (face diagonals) and bend ("skip one" springs) constraints, pinning by
// vertex group, air damping, pressure, collisions and self-collision. Soft body: edge springs, a global
// volume constraint and shape matching (keeps the rest shape), goal vertices, collisions.
import { Matrix4, Quaternion, Vector3, Matrix3 } from 'three';
import { ek, faceOf, nFaces, topo, triangulate, type Poly } from '../mesh/poly';
import { objectMatrix } from '../store';
import type { StudioDoc, StudioObject } from '../types';
import { bumpCache, caches, type VertexTrack } from './cache';
import { collectColliders, placeColliders } from './collide';
import { collectFields, fieldAccel } from './fields';
import { beginBake, currentDoc, docAt, endBake, gravityMM, progress, simRange, worldPhysics } from './sim';
import { DEFAULT_CLOTH, DEFAULT_SOFT } from './types';

interface Springs {
  a: Int32Array;
  b: Int32Array;
  rest: Float64Array;
  k: Float64Array;
}

function buildSprings(m: Poly, x: Float64Array, list: Array<[number, number, number]>, shrink: number): Springs {
  const n = list.length;
  const s: Springs = { a: new Int32Array(n), b: new Int32Array(n), rest: new Float64Array(n), k: new Float64Array(n) };
  list.forEach(([a, b, k], i) => {
    s.a[i] = a;
    s.b[i] = b;
    s.k[i] = k;
    s.rest[i] = Math.hypot(x[b * 3]! - x[a * 3]!, x[b * 3 + 1]! - x[a * 3 + 1]!, x[b * 3 + 2]! - x[a * 3 + 2]!) * (1 + shrink);
  });
  void m;
  return s;
}

/** Edges, face diagonals (shear) and skip-one bend pairs of a mesh. */
export function springPairs(m: Poly, x: Float64Array, kStretch: number, kShear: number, kBend: number): Array<[number, number, number]> {
  const t = topo(m);
  const out: Array<[number, number, number]> = [];
  const seen = new Set<number>();
  const ne = t.edges.length / 2;
  for (let e = 0; e < ne; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    seen.add(ek(a, b));
    out.push([a, b, kStretch]);
  }
  if (kShear > 0) {
    for (let f = 0; f < nFaces(m); f++) {
      const fv = faceOf(m, f);
      if (fv.length < 4) continue;
      for (let i = 0; i < fv.length; i++) for (let j = i + 2; j < fv.length; j++) {
        if (i === 0 && j === fv.length - 1) continue;
        const key = ek(fv[i]!, fv[j]!);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([fv[i]!, fv[j]!, kShear]);
      }
    }
  }
  if (kBend > 0) {
    // for every vertex, connect neighbour pairs that lie on opposite sides (straight lines through it)
    const nv = m.v.length / 3;
    const nb: number[][] = Array.from({ length: nv }, () => []);
    for (let e = 0; e < ne; e++) {
      const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
      nb[a]!.push(b);
      nb[b]!.push(a);
    }
    for (let v = 0; v < nv; v++) {
      const ns = nb[v]!;
      for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
        const a = ns[i]!, b = ns[j]!;
        const ax = x[a * 3]! - x[v * 3]!, ay = x[a * 3 + 1]! - x[v * 3 + 1]!, az = x[a * 3 + 2]! - x[v * 3 + 2]!;
        const bx = x[b * 3]! - x[v * 3]!, by = x[b * 3 + 1]! - x[v * 3 + 1]!, bz = x[b * 3 + 2]! - x[v * 3 + 2]!;
        const c = (ax * bx + ay * by + az * bz) / ((Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz)) || 1);
        if (c > -0.8) continue;
        const key = ek(a, b);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([a, b, kBend]);
      }
    }
  }
  return out;
}

function solveSprings(s: Springs, p: Float64Array, w: Float64Array, iters: number) {
  const n = s.a.length;
  for (let i = 0; i < n; i++) {
    const a = s.a[i]!, b = s.b[i]!;
    const wa = w[a]!, wb = w[b]!;
    const ws = wa + wb;
    if (ws === 0) continue;
    const dx = p[b * 3]! - p[a * 3]!, dy = p[b * 3 + 1]! - p[a * 3 + 1]!, dz = p[b * 3 + 2]! - p[a * 3 + 2]!;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-12) continue;
    // stiffness independent of the iteration count
    const k = 1 - Math.pow(1 - Math.min(1, s.k[i]!), 1 / iters);
    const c = ((d - s.rest[i]!) / (d * ws)) * k;
    p[a * 3]! += wa * c * dx; p[a * 3 + 1]! += wa * c * dy; p[a * 3 + 2]! += wa * c * dz;
    p[b * 3]! -= wb * c * dx; p[b * 3 + 1]! -= wb * c * dy; p[b * 3 + 2]! -= wb * c * dz;
  }
}

/** Signed volume of a closed triangle mesh. */
export function meshVolume(tris: Uint32Array, p: Float64Array | Float32Array): number {
  let v = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t]! * 3, b = tris[t + 1]! * 3, c = tris[t + 2]! * 3;
    v += p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) - p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) + p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!);
  }
  return v / 6;
}

function solveVolume(tris: Uint32Array, p: Float64Array, w: Float64Array, target: number, k: number, grad: Float64Array) {
  grad.fill(0);
  const V = meshVolume(tris, p);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t]! * 3, b = tris[t + 1]! * 3, c = tris[t + 2]! * 3;
    // ∂V/∂pa = (pb × pc) / 6 etc.
    grad[a]! += (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) / 6;
    grad[a + 1]! += (p[b + 2]! * p[c]! - p[b]! * p[c + 2]!) / 6;
    grad[a + 2]! += (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!) / 6;
    grad[b]! += (p[c + 1]! * p[a + 2]! - p[c + 2]! * p[a + 1]!) / 6;
    grad[b + 1]! += (p[c + 2]! * p[a]! - p[c]! * p[a + 2]!) / 6;
    grad[b + 2]! += (p[c]! * p[a + 1]! - p[c + 1]! * p[a]!) / 6;
    grad[c]! += (p[a + 1]! * p[b + 2]! - p[a + 2]! * p[b + 1]!) / 6;
    grad[c + 1]! += (p[a + 2]! * p[b]! - p[a]! * p[b + 2]!) / 6;
    grad[c + 2]! += (p[a]! * p[b + 1]! - p[a + 1]! * p[b]!) / 6;
  }
  let den = 0;
  const nv = w.length;
  for (let i = 0; i < nv; i++) den += w[i]! * (grad[i * 3]! ** 2 + grad[i * 3 + 1]! ** 2 + grad[i * 3 + 2]! ** 2);
  if (den < 1e-12) return;
  const lambda = (-(V - target) / den) * k;
  for (let i = 0; i < nv; i++) {
    const wi = w[i]! * lambda;
    p[i * 3]! += wi * grad[i * 3]!; p[i * 3 + 1]! += wi * grad[i * 3 + 1]!; p[i * 3 + 2]! += wi * grad[i * 3 + 2]!;
  }
}

/** Rotation part of A (Müller et al. 2016), warm-started from q. */
export function extractRotation(A: Matrix3, q: Quaternion, iters = 12) {
  const R = new Matrix3();
  const m4 = new Matrix4();
  const a = A.elements;
  const om = new Vector3();
  const tq = new Quaternion();
  for (let it = 0; it < iters; it++) {
    m4.makeRotationFromQuaternion(q);
    R.setFromMatrix4(m4);
    const r = R.elements;
    // columns (column-major elements)
    let ox = 0, oy = 0, oz = 0, d = 0;
    for (let c = 0; c < 3; c++) {
      const rx = r[c * 3]!, ry = r[c * 3 + 1]!, rz = r[c * 3 + 2]!;
      const ax = a[c * 3]!, ay = a[c * 3 + 1]!, az = a[c * 3 + 2]!;
      ox += ry * az - rz * ay; oy += rz * ax - rx * az; oz += rx * ay - ry * ax;
      d += rx * ax + ry * ay + rz * az;
    }
    om.set(ox, oy, oz).multiplyScalar(1 / (Math.abs(d) + 1e-9));
    const wl = om.length();
    if (wl < 1e-9) break;
    tq.setFromAxisAngle(om.divideScalar(wl), wl);
    q.premultiply(tq).normalize();
  }
}

function groupMask(o: StudioObject, name: string, nv: number): Uint8Array {
  const out = new Uint8Array(nv);
  const g = name ? o.groups?.[name] : undefined;
  if (g && g.length === nv) for (let i = 0; i < nv; i++) out[i] = g[i]! > 0.5 ? 1 : 0;
  return out;
}

const transform = (m: Matrix4, src: Float32Array | Float64Array, dst: Float64Array | Float32Array) => {
  const e = m.elements;
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i]!, y = src[i + 1]!, z = src[i + 2]!;
    dst[i] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
    dst[i + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
    dst[i + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
  }
};

/** Simulates the cloth or soft body of an object over the frame range and stores its vertex cache. */
export async function bakeDeformable(id: string, kind: 'cloth' | 'soft', doc0: StudioDoc = currentDoc()): Promise<VertexTrack> {
  const o0 = doc0.objects.find((x) => x.id === id);
  if (!o0) throw new Error('Object not found');
  const settings = kind === 'cloth' ? o0.physics?.cloth : o0.physics?.soft;
  if (!settings) throw new Error(`${o0.name} has no ${kind === 'cloth' ? 'cloth' : 'soft body'} settings`);
  const C = { ...DEFAULT_CLOTH, ...(kind === 'cloth' ? o0.physics!.cloth : {}) };
  const S = { ...DEFAULT_SOFT, ...(kind === 'soft' ? o0.physics!.soft : {}) };
  caches.vertex.delete(id);
  const { start, end, dtFrame } = simRange(doc0);
  const W = worldPhysics(doc0);
  const mesh = o0.mesh;
  const nv = mesh.v.length / 3;
  const startDoc = docAt(doc0, start);
  const oStart = startDoc.objects.find((x) => x.id === id)!;
  const x = new Float64Array(nv * 3);
  transform(objectMatrix(oStart), mesh.v, x);
  const v = new Float64Array(nv * 3);
  const p = new Float64Array(nv * 3);
  const prev = new Float64Array(nv * 3);
  const pin = groupMask(o0, kind === 'cloth' ? C.pinGroup : S.goalGroup, nv);
  const w = new Float64Array(nv);
  for (let i = 0; i < nv; i++) w[i] = pin[i] ? 0 : 1;
  const springs = kind === 'cloth'
    ? buildSprings(mesh, x, springPairs(mesh, x, C.stretch, C.shear, C.bend), C.shrink)
    : buildSprings(mesh, x, springPairs(mesh, x, S.stiffness, S.stiffness * 0.8, S.stiffness * 0.4), 0);
  const iters = Math.max(1, Math.round(kind === 'cloth' ? C.quality : S.quality));
  // long-range attachments: free vertices may not get further from a pin than along the surface at rest
  const tether = kind === 'cloth' && C.stretch > 0.5 ? buildTethers(mesh, x, w) : null;
  const { tris } = triangulate(mesh);
  const closed = topo(mesh).edges.length > 0 && (() => {
    // every edge has exactly two faces
    const t = topo(mesh);
    for (let e = 0; e < t.edges.length / 2; e++) if (t.efo[e + 1]! - t.efo[e]! !== 2) return false;
    return true;
  })();
  const V0 = closed ? meshVolume(tris, x) : 0;
  const volTarget = kind === 'soft' ? V0 : V0 * (1 + C.pressure);
  const volK = kind === 'soft' ? S.volume : C.pressure > 0 ? 1 : 0;
  const grad = new Float64Array(nv * 3);
  // shape matching (soft)
  let cx0 = 0, cy0 = 0, cz0 = 0;
  for (let i = 0; i < nv; i++) { cx0 += x[i * 3]!; cy0 += x[i * 3 + 1]!; cz0 += x[i * 3 + 2]!; }
  cx0 /= nv; cy0 /= nv; cz0 /= nv;
  const q0 = new Float64Array(nv * 3);
  for (let i = 0; i < nv; i++) { q0[i * 3] = x[i * 3]! - cx0; q0[i * 3 + 1] = x[i * 3 + 1]! - cy0; q0[i * 3 + 2] = x[i * 3 + 2]! - cz0; }
  const rot = new Quaternion();
  const Apq = new Matrix3();
  const Rm = new Matrix4();
  // neighbours (self-collision skips them)
  const adj = new Set<number>();
  if (kind === 'cloth' && C.selfCollision) for (let i = 0; i < springs.a.length; i++) adj.add(ek(springs.a[i]!, springs.b[i]!));
  const colliders = collectColliders(doc0, id);
  const fields = collectFields(doc0, kind === 'cloth' ? 'cloth' : 'soft');
  const g = gravityMM(doc0);
  const sub = Math.max(1, Math.round(W.substeps));
  const dt = dtFrame / sub;
  const damping = kind === 'cloth' ? C.airDamping : S.damping;
  const fieldScale = kind === 'cloth' ? DEFAULT_CLOTH.mass / Math.max(1e-3, C.mass) : DEFAULT_SOFT.mass / Math.max(1e-3, S.mass);
  const thick = kind === 'cloth' ? C.thickness : S.thickness;
  const n = new Float64Array(3);
  const acc = new Float64Array(3);
  const vn = new Float64Array(nv * 3);
  const restLocal = mesh.v;
  const pinA = new Float64Array(nv * 3);
  const pinB = new Float64Array(nv * 3);
  const frames: Float32Array[] = [mesh.v.slice()];
  const track: VertexTrack = { start, frames, nv, nf: nFaces(mesh), kind, polys: [], base: mesh };
  let Mprev = objectMatrix(oStart);
  const label = `${kind === 'cloth' ? 'Cloth' : 'Soft body'}: ${o0.name}`;
  beginBake(label);
  try {
    for (let f = start + 1; f <= end; f++) {
      await progress(label, (f - start) / Math.max(1, end - start));
      const dF = docAt(doc0, f);
      const oF = dF.objects.find((x) => x.id === id)!;
      const Mf = objectMatrix(oF);
      placeColliders(colliders, dF);
      transform(Mprev, restLocal, pinA);
      transform(Mf, restLocal, pinB);
      // vertex normals for wind on cloth
      if (kind === 'cloth' && fields.length) {
        vn.fill(0);
        for (let t = 0; t < tris.length; t += 3) {
          const a = tris[t]! * 3, b = tris[t + 1]! * 3, c = tris[t + 2]! * 3;
          const e1x = x[b]! - x[a]!, e1y = x[b + 1]! - x[a + 1]!, e1z = x[b + 2]! - x[a + 2]!;
          const e2x = x[c]! - x[a]!, e2y = x[c + 1]! - x[a + 1]!, e2z = x[c + 2]! - x[a + 2]!;
          const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
          for (const k of [a, b, c]) { vn[k]! += nx; vn[k + 1]! += ny; vn[k + 2]! += nz; }
        }
        for (let i = 0; i < nv; i++) {
          const l = Math.hypot(vn[i * 3]!, vn[i * 3 + 1]!, vn[i * 3 + 2]!) || 1;
          vn[i * 3]! /= l; vn[i * 3 + 1]! /= l; vn[i * 3 + 2]! /= l;
        }
      }
      for (let s = 0; s < sub; s++) {
        const tNow = (f - start - 1) * dtFrame + (s + 1) * dt;
        const alpha = (s + 1) / sub;
        prev.set(x);
        for (let i = 0; i < nv; i++) {
          const o = i * 3;
          if (!w[i]) {
            p[o] = pinA[o]! + (pinB[o]! - pinA[o]!) * alpha;
            p[o + 1] = pinA[o + 1]! + (pinB[o + 1]! - pinA[o + 1]!) * alpha;
            p[o + 2] = pinA[o + 2]! + (pinB[o + 2]! - pinA[o + 2]!) * alpha;
            continue;
          }
          acc[0] = 0; acc[1] = 0; acc[2] = 0;
          if (fields.length) {
            fieldAccel(fields, x[o]!, x[o + 1]!, x[o + 2]!, v[o]!, v[o + 1]!, v[o + 2]!, tNow, acc, fieldScale);
            if (kind === 'cloth') {
              // cloth catches the wind with its faces: keep the normal component
              const d = acc[0]! * vn[o]! + acc[1]! * vn[o + 1]! + acc[2]! * vn[o + 2]!;
              acc[0] = vn[o]! * d; acc[1] = vn[o + 1]! * d; acc[2] = vn[o + 2]! * d;
            }
          }
          const keep = Math.max(0, 1 - damping * dt);
          v[o] = (v[o]! + (g[0] + acc[0]!) * dt) * keep;
          v[o + 1] = (v[o + 1]! + (g[1] + acc[1]!) * dt) * keep;
          v[o + 2] = (v[o + 2]! + (g[2] + acc[2]!) * dt) * keep;
          p[o] = x[o]! + v[o]! * dt;
          p[o + 1] = x[o + 1]! + v[o + 1]! * dt;
          p[o + 2] = x[o + 2]! + v[o + 2]! * dt;
        }
        for (let it = 0; it < iters; it++) {
          solveSprings(springs, p, w, iters);
          if (volK > 0 && closed) solveVolume(tris, p, w, volTarget, 1 - Math.pow(1 - Math.min(1, volK), 1 / iters), grad);
          if (tether) solveTethers(tether, p);
        }
        if (kind === 'soft' && S.shape > 0) {
          let cx = 0, cy = 0, cz = 0;
          for (let i = 0; i < nv; i++) { cx += p[i * 3]!; cy += p[i * 3 + 1]!; cz += p[i * 3 + 2]!; }
          cx /= nv; cy /= nv; cz /= nv;
          const e = Apq.elements;
          e.fill(0);
          for (let i = 0; i < nv; i++) {
            const px = p[i * 3]! - cx, py = p[i * 3 + 1]! - cy, pz = p[i * 3 + 2]! - cz;
            const qx = q0[i * 3]!, qy = q0[i * 3 + 1]!, qz = q0[i * 3 + 2]!;
            // column-major: e[col*3 + row] = Σ p[row] q[col]
            e[0]! += px * qx; e[1]! += py * qx; e[2]! += pz * qx;
            e[3]! += px * qy; e[4]! += py * qy; e[5]! += pz * qy;
            e[6]! += px * qz; e[7]! += py * qz; e[8]! += pz * qz;
          }
          extractRotation(Apq, rot);
          Rm.makeRotationFromQuaternion(rot);
          const r = Rm.elements;
          const k = S.shape;
          for (let i = 0; i < nv; i++) {
            if (!w[i]) continue;
            const qx = q0[i * 3]!, qy = q0[i * 3 + 1]!, qz = q0[i * 3 + 2]!;
            const gx = r[0]! * qx + r[4]! * qy + r[8]! * qz + cx, gy = r[1]! * qx + r[5]! * qy + r[9]! * qz + cy, gz = r[2]! * qx + r[6]! * qy + r[10]! * qz + cz;
            p[i * 3]! += (gx - p[i * 3]!) * k; p[i * 3 + 1]! += (gy - p[i * 3 + 1]!) * k; p[i * 3 + 2]! += (gz - p[i * 3 + 2]!) * k;
          }
        }
        if (volK > 0 && closed && kind === 'soft') solveVolume(tris, p, w, volTarget, volK, grad);
        // collisions with friction
        if (colliders.length) {
          for (let i = 0; i < nv; i++) {
            if (!w[i]) continue;
            const o = i * 3;
            const reach = Math.hypot(p[o]! - prev[o]!, p[o + 1]! - prev[o + 1]!, p[o + 2]! - prev[o + 2]!) * 2 + thick;
            for (const c of colliders) {
              const bx = p[o]!, by = p[o + 1]!, bz = p[o + 2]!;
              if (!c.project(p, o, n, thick, reach)) continue;
              // Coulomb friction (position based): static below μ × push-out depth, kinetic above
              const mu = Math.max(c.s.friction, kind === 'soft' ? S.friction : 0) * 2;
              const depth = Math.hypot(p[o]! - bx, p[o + 1]! - by, p[o + 2]! - bz);
              const dx = p[o]! - prev[o]!, dy = p[o + 1]! - prev[o + 1]!, dz = p[o + 2]! - prev[o + 2]!;
              const dn = dx * n[0]! + dy * n[1]! + dz * n[2]!;
              const tx = dx - n[0]! * dn, ty = dy - n[1]! * dn, tz = dz - n[2]! * dn;
              const tl = Math.hypot(tx, ty, tz);
              const k = tl < mu * depth ? 1 : tl > 0 ? Math.min(1, (mu * depth) / tl) : 0;
              p[o]! -= tx * k; p[o + 1]! -= ty * k; p[o + 2]! -= tz * k;
            }
          }
        }
        // soft bodies: restore the volume lost against colliders, then resolve contacts once more
        if (kind === 'soft' && volK > 0 && closed && colliders.length) {
          for (let r = 0; r < 2; r++) {
            solveVolume(tris, p, w, volTarget, volK, grad);
            for (let i = 0; i < nv; i++) if (w[i]) for (const c of colliders) c.project(p, i * 3, n, thick, thick * 4);
          }
        }
        if (kind === 'cloth' && C.selfCollision) selfCollide(p, w, C.selfDistance, adj);
        for (let i = 0; i < nv * 3; i++) {
          v[i] = (p[i]! - x[i]!) / dt;
          x[i] = p[i]!;
        }
      }
      Mprev = Mf;
      const inv = new Matrix4().copy(Mf).invert();
      const local = new Float32Array(nv * 3);
      transform(inv, x, local);
      frames.push(local);
    }
  } finally {
    endBake();
  }
  caches.vertex.set(id, track);
  bumpCache();
  return track;
}

/** Pushes apart vertices closer than `dist` that are not connected (spatial hash). */
function selfCollide(p: Float64Array, w: Float64Array, dist: number, adj: Set<number>) {
  const nv = w.length;
  const cell = Math.max(1e-4, dist);
  const map = new Map<number, number[]>();
  const key = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  for (let i = 0; i < nv; i++) {
    const k = key(Math.floor(p[i * 3]! / cell), Math.floor(p[i * 3 + 1]! / cell), Math.floor(p[i * 3 + 2]! / cell));
    const l = map.get(k);
    if (l) l.push(i); else map.set(k, [i]);
  }
  const d2 = dist * dist;
  for (let i = 0; i < nv; i++) {
    const cx = Math.floor(p[i * 3]! / cell), cy = Math.floor(p[i * 3 + 1]! / cell), cz = Math.floor(p[i * 3 + 2]! / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const l = map.get(key(cx + dx, cy + dy, cz + dz));
      if (!l) continue;
      for (const j of l) {
        if (j <= i || adj.has(ek(i, j))) continue;
        const ex = p[j * 3]! - p[i * 3]!, ey = p[j * 3 + 1]! - p[i * 3 + 1]!, ez = p[j * 3 + 2]! - p[i * 3 + 2]!;
        const l2 = ex * ex + ey * ey + ez * ez;
        if (l2 >= d2 || l2 < 1e-14) continue;
        const ws = w[i]! + w[j]!;
        if (!ws) continue;
        const d = Math.sqrt(l2);
        const c = (d - dist) / (d * ws);
        p[i * 3]! += w[i]! * c * ex; p[i * 3 + 1]! += w[i]! * c * ey; p[i * 3 + 2]! += w[i]! * c * ez;
        p[j * 3]! -= w[j]! * c * ex; p[j * 3 + 1]! -= w[j]! * c * ey; p[j * 3 + 2]! -= w[j]! * c * ez;
      }
    }
  }
}

interface Tethers {
  v: Int32Array;
  pin: Int32Array;
  d: Float64Array;
}

/** For every free vertex, its surface (Dijkstra) distance to the nearest few pinned vertices. */
function buildTethers(m: Poly, x: Float64Array, w: Float64Array): Tethers | null {
  const nv = w.length;
  const pins: number[] = [];
  for (let i = 0; i < nv; i++) if (!w[i]) pins.push(i);
  if (!pins.length || pins.length > 64 || pins.length === nv) return null;
  const t = topo(m);
  const nb: Array<Array<[number, number]>> = Array.from({ length: nv }, () => []);
  for (let e = 0; e < t.edges.length / 2; e++) {
    const a = t.edges[e * 2]!, b = t.edges[e * 2 + 1]!;
    const L = Math.hypot(x[a * 3]! - x[b * 3]!, x[a * 3 + 1]! - x[b * 3 + 1]!, x[a * 3 + 2]! - x[b * 3 + 2]!);
    nb[a]!.push([b, L]);
    nb[b]!.push([a, L]);
  }
  const vs: number[] = [], ps: number[] = [], ds: number[] = [];
  for (const pin of pins) {
    const dist = new Float64Array(nv).fill(Infinity);
    dist[pin] = 0;
    // binary-heap Dijkstra
    const heap: Array<[number, number]> = [[0, pin]];
    const push = (it: [number, number]) => { heap.push(it); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p]![0] <= heap[i]![0]) break; [heap[p], heap[i]] = [heap[i]!, heap[p]!]; i = p; } };
    const pop = () => { const top = heap[0]!; const last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m2 = i; if (l < heap.length && heap[l]![0] < heap[m2]![0]) m2 = l; if (r < heap.length && heap[r]![0] < heap[m2]![0]) m2 = r; if (m2 === i) break; [heap[m2], heap[i]] = [heap[i]!, heap[m2]!]; i = m2; } } return top; };
    while (heap.length) {
      const [d, v] = pop();
      if (d > dist[v]!) continue;
      for (const [u, L] of nb[v]!) if (d + L < dist[u]!) { dist[u] = d + L; push([d + L, u]); }
    }
    for (let i = 0; i < nv; i++) if (w[i] && Number.isFinite(dist[i]!)) { vs.push(i); ps.push(pin); ds.push(dist[i]!); }
  }
  return { v: Int32Array.from(vs), pin: Int32Array.from(ps), d: Float64Array.from(ds) };
}

function solveTethers(t: Tethers, p: Float64Array) {
  for (let k = 0; k < t.v.length; k++) {
    const i = t.v[k]! * 3, j = t.pin[k]! * 3;
    const dx = p[i]! - p[j]!, dy = p[i + 1]! - p[j + 1]!, dz = p[i + 2]! - p[j + 2]!;
    const d = Math.hypot(dx, dy, dz);
    const L = t.d[k]!;
    if (d <= L || d < 1e-12) continue;
    const s = L / d;
    p[i] = p[j]! + dx * s; p[i + 1] = p[j + 1]! + dy * s; p[i + 2] = p[j + 2]! + dz * s;
  }
}
