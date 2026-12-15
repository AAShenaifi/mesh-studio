// Particle systems (Blender's Particles): emitters (from faces, vertices or the volume; rate from
// count / frame range, lifetime, velocities, gravity, drag, force fields, collisions) rendered as points
// or instanced objects; and hair (strands grown from the surface with length, segments, children,
// clumping, curl, droop, optional strand dynamics), shown as lines and convertible to curves / meshes.
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { bounds, triangulate, vertexNormals, type Poly } from '../mesh/poly';
import { objectMatrix } from '../store';
import type { StudioDoc, StudioObject } from '../types';
import { bumpCache, caches, type ParticleFrame, type ParticleTrack } from './cache';
import { bvhOf, collectColliders, insideMesh, placeColliders, syncMesh } from './collide';
import { collectFields, fieldAccel } from './fields';
import { beginBake, currentDoc, docAt, endBake, gravityMM, progress, rand, simRange, worldPhysics } from './sim';
import { newParticleSystem, type ParticleSettings } from './types';

export const sysOf = (p: Partial<ParticleSettings>): ParticleSettings => ({ ...newParticleSystem(p.id ?? 'p', p.type ?? 'emitter'), ...p });

// ---------------------------------------------------------------- surface sampling

export interface Sampler {
  /** Local point and normal for sample i. */
  sample: (i: number, seed: number, outP: Vector3, outN: Vector3) => void;
}

const samplers = new WeakMap<Poly, Map<string, Sampler>>();

export function surfaceSampler(mesh: Poly, from: ParticleSettings['emitFrom']): Sampler {
  let m = samplers.get(mesh);
  if (!m) { m = new Map(); samplers.set(mesh, m); }
  const hit = m.get(from);
  if (hit) return hit;
  let s: Sampler;
  const v = mesh.v;
  if (from === 'verts') {
    const vn = vertexNormals(mesh);
    const nv = v.length / 3;
    s = { sample: (i, seed, P, N) => { const k = Math.min(nv - 1, Math.floor(rand(seed, i, 1) * nv)); P.set(v[k * 3]!, v[k * 3 + 1]!, v[k * 3 + 2]!); N.set(vn[k * 3]!, vn[k * 3 + 1]!, vn[k * 3 + 2]!); } };
  } else if (from === 'volume') {
    const b = bounds(v);
    const bvh = bvhOf(mesh).bvh;
    const fallback = surfaceSampler(mesh, 'faces');
    s = {
      sample: (i, seed, P, N) => {
        for (let t = 0; t < 40; t++) {
          P.set(b.min[0] + (b.max[0] - b.min[0]) * rand(seed, i, 10 + t * 3), b.min[1] + (b.max[1] - b.min[1]) * rand(seed, i, 11 + t * 3), b.min[2] + (b.max[2] - b.min[2]) * rand(seed, i, 12 + t * 3));
          if (insideMesh(bvh, P)) {
            N.set(rand(seed, i, 5) - 0.5, rand(seed, i, 6) - 0.5, rand(seed, i, 7) - 0.5).normalize();
            return;
          }
        }
        fallback.sample(i, seed, P, N);
      },
    };
  } else {
    const { tris } = triangulate(mesh);
    const nt = tris.length / 3;
    const cum = new Float64Array(nt + 1);
    const nrm = new Float32Array(nt * 3);
    for (let t = 0; t < nt; t++) {
      const a = tris[t * 3]! * 3, b = tris[t * 3 + 1]! * 3, c = tris[t * 3 + 2]! * 3;
      const e1x = v[b]! - v[a]!, e1y = v[b + 1]! - v[a + 1]!, e1z = v[b + 2]! - v[a + 2]!;
      const e2x = v[c]! - v[a]!, e2y = v[c + 1]! - v[a + 1]!, e2z = v[c + 2]! - v[a + 2]!;
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const l = Math.hypot(nx, ny, nz);
      cum[t + 1] = cum[t]! + l / 2;
      nrm[t * 3] = nx / (l || 1); nrm[t * 3 + 1] = ny / (l || 1); nrm[t * 3 + 2] = nz / (l || 1);
    }
    const total = cum[nt]!;
    s = {
      sample: (i, seed, P, N) => {
        const r = rand(seed, i, 1) * total;
        let lo = 0, hi = nt - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid + 1]! < r) lo = mid + 1; else hi = mid; }
        let u = rand(seed, i, 2), w = rand(seed, i, 3);
        if (u + w > 1) { u = 1 - u; w = 1 - w; }
        const a = tris[lo * 3]! * 3, b = tris[lo * 3 + 1]! * 3, c = tris[lo * 3 + 2]! * 3;
        P.set(v[a]! + (v[b]! - v[a]!) * u + (v[c]! - v[a]!) * w, v[a + 1]! + (v[b + 1]! - v[a + 1]!) * u + (v[c + 1]! - v[a + 1]!) * w, v[a + 2]! + (v[b + 2]! - v[a + 2]!) * u + (v[c + 2]! - v[a + 2]!) * w);
        N.set(nrm[lo * 3]!, nrm[lo * 3 + 1]!, nrm[lo * 3 + 2]!);
      },
    };
  }
  m.set(from, s);
  return s;
}

// ---------------------------------------------------------------- emitter

/** Birth frame of particle i (even emission over the frame range, like Blender). */
export const birthFrame = (s: ParticleSettings, i: number) => s.frameStart + (i * Math.max(0, s.frameEnd - s.frameStart)) / Math.max(1, s.count);
export const lifeOf = (s: ParticleSettings, i: number) => Math.max(1e-3, s.lifetime * (1 - s.lifetimeRandom * rand(s.seed, i, 40)));

const keyOf = (objId: string, sysId: string) => `${objId}:${sysId}`;

/** Simulates one emitter over the frame range into its cache. */
export async function bakeEmitter(objId: string, sysId: string, doc0: StudioDoc = currentDoc()): Promise<ParticleTrack> {
  const o0 = doc0.objects.find((x) => x.id === objId);
  const s0 = o0?.physics?.particles?.find((p) => p.id === sysId);
  if (!o0 || !s0) throw new Error('Particle system not found');
  const S = sysOf(s0);
  const { start, end, dtFrame } = simRange(doc0);
  const W = worldPhysics(doc0);
  const mesh = syncMesh(o0);
  const sampler = surfaceSampler(mesh, S.emitFrom);
  const colliders = S.collide ? collectColliders(doc0, objId) : [];
  const fields = collectFields(doc0, 'particles');
  const g = gravityMM(doc0).map((x) => x * S.gravity) as [number, number, number];
  const sub = Math.max(1, Math.round(W.substeps / 2));
  const dt = dtFrame / sub;
  const count = Math.max(0, Math.round(S.count));
  // alive particles (structure of arrays, compacted every frame)
  let n = 0;
  const cap = count;
  const pos = new Float64Array(cap * 3), vel = new Float64Array(cap * 3);
  const idx = new Uint32Array(cap), size = new Float32Array(cap), rot = new Float32Array(cap * 4);
  let next = 0; // next particle to be born
  const P = new Vector3(), N = new Vector3(), Q = new Quaternion(), Z = new Vector3(0, 0, 1);
  const nm = new Matrix3();
  const acc = new Float64Array(3), nrm = new Float64Array(3);
  const frames: ParticleFrame[] = [];
  const snap = (): ParticleFrame => ({ n, pos: Float32Array.from(pos.subarray(0, n * 3)), vel: Float32Array.from(vel.subarray(0, n * 3)), size: size.slice(0, n), index: idx.slice(0, n), rot: rot.slice(0, n * 4) });
  // emitter matrices per frame (animated emitters) and their velocity
  const mats = new Map<number, Matrix4>();
  const matAt = (f: number) => {
    let m = mats.get(f);
    if (!m) { const o = docAt(doc0, f).objects.find((x) => x.id === objId)!; m = objectMatrix(o); mats.set(f, m); }
    return m;
  };
  // particles born before the range start are spawned at the start
  const label = `Particles: ${o0.name}`;
  frames.push(snap());
  beginBake(label);
  try {
    for (let f = start + 1; f <= end; f++) {
      await progress(label, (f - start) / Math.max(1, end - start));
      const M = matAt(f), Mp = matAt(f - 1);
      nm.getNormalMatrix(M);
      const ov = new Vector3().setFromMatrixPosition(M).sub(new Vector3().setFromMatrixPosition(Mp)).divideScalar(dtFrame);
      if (colliders.length) placeColliders(colliders, docAt(doc0, f));
      // births in [f-1, f)
      while (next < count && birthFrame(S, next) < f) {
        const i = next++;
        const tb = birthFrame(S, i);
        const age = f - tb;
        if (age >= lifeOf(S, i)) continue;
        sampler.sample(i, S.seed, P, N);
        P.applyMatrix4(M);
        N.applyMatrix3(nm).normalize();
        const k = n++;
        const rx = rand(S.seed, i, 20) * 2 - 1, ry = rand(S.seed, i, 21) * 2 - 1, rz = rand(S.seed, i, 22) * 2 - 1;
        const rl = Math.hypot(rx, ry, rz) || 1;
        vel[k * 3] = N.x * S.normalVelocity + S.velocity[0] + (rx / rl) * S.randomVelocity * rand(S.seed, i, 23) + ov.x * S.objectVelocity;
        vel[k * 3 + 1] = N.y * S.normalVelocity + S.velocity[1] + (ry / rl) * S.randomVelocity * rand(S.seed, i, 23) + ov.y * S.objectVelocity;
        vel[k * 3 + 2] = N.z * S.normalVelocity + S.velocity[2] + (rz / rl) * S.randomVelocity * rand(S.seed, i, 23) + ov.z * S.objectVelocity;
        // advance from the birth time to the frame (constant acceleration: gravity + fields at the birth point)
        const ta = Math.min(age, 1) * dtFrame;
        const ga = [g[0], g[1], g[2]];
        if (fields.length) {
          acc[0] = 0; acc[1] = 0; acc[2] = 0;
          fieldAccel(fields, P.x, P.y, P.z, vel[k * 3]!, vel[k * 3 + 1]!, vel[k * 3 + 2]!, (tb - start) * dtFrame, acc);
          ga[0]! += acc[0]!; ga[1]! += acc[1]!; ga[2]! += acc[2]!;
        }
        pos[k * 3] = P.x + vel[k * 3]! * ta + 0.5 * ga[0]! * ta * ta;
        pos[k * 3 + 1] = P.y + vel[k * 3 + 1]! * ta + 0.5 * ga[1]! * ta * ta;
        pos[k * 3 + 2] = P.z + vel[k * 3 + 2]! * ta + 0.5 * ga[2]! * ta * ta;
        vel[k * 3]! += ga[0]! * ta; vel[k * 3 + 1]! += ga[1]! * ta; vel[k * 3 + 2]! += ga[2]! * ta;
        idx[k] = i;
        size[k] = S.size * (1 - S.sizeRandom * rand(S.seed, i, 30));
        Q.setFromUnitVectors(Z, N);
        rot[k * 4] = Q.x; rot[k * 4 + 1] = Q.y; rot[k * 4 + 2] = Q.z; rot[k * 4 + 3] = Q.w;
      }
      // integrate everyone born before this frame
      const bornBefore = (k: number) => birthFrame(S, idx[k]!) < f - 1;
      for (let s = 0; s < sub; s++) {
        const t = (f - start - 1) * dtFrame + s * dt;
        for (let k = 0; k < n; k++) {
          if (!bornBefore(k)) continue;
          const o = k * 3;
          acc[0] = g[0]; acc[1] = g[1]; acc[2] = g[2];
          if (fields.length) fieldAccel(fields, pos[o]!, pos[o + 1]!, pos[o + 2]!, vel[o]!, vel[o + 1]!, vel[o + 2]!, t, acc);
          const keep = Math.max(0, 1 - S.drag * dt);
          vel[o] = (vel[o]! + acc[0]! * dt) * keep;
          vel[o + 1] = (vel[o + 1]! + acc[1]! * dt) * keep;
          vel[o + 2] = (vel[o + 2]! + acc[2]! * dt) * keep;
          pos[o]! += vel[o]! * dt; pos[o + 1]! += vel[o + 1]! * dt; pos[o + 2]! += vel[o + 2]! * dt;
          for (const c of colliders) {
            const reach = Math.hypot(vel[o]!, vel[o + 1]!, vel[o + 2]!) * dt * 2;
            if (!c.project(pos, o, nrm, size[k]! * 0.5, reach)) continue;
            if (c.s.kill) { size[k] = -1; break; }
            const vn: number = vel[o]! * nrm[0]! + vel[o + 1]! * nrm[1]! + vel[o + 2]! * nrm[2]!;
            if (vn < 0) {
              const tx: number = vel[o]! - nrm[0]! * vn, ty: number = vel[o + 1]! - nrm[1]! * vn, tz: number = vel[o + 2]! - nrm[2]! * vn;
              const kt = 1 - c.s.friction, kn = -c.s.bounce;
              vel[o] = tx * kt + nrm[0]! * vn * kn; vel[o + 1] = ty * kt + nrm[1]! * vn * kn; vel[o + 2] = tz * kt + nrm[2]! * vn * kn;
            }
          }
        }
      }
      // deaths (age ≥ lifetime, or killed by a collider)
      let w = 0;
      for (let k = 0; k < n; k++) {
        const i = idx[k]!;
        if (size[k]! < 0 || f - birthFrame(S, i) >= lifeOf(S, i)) continue;
        if (w !== k) {
          pos[w * 3] = pos[k * 3]!; pos[w * 3 + 1] = pos[k * 3 + 1]!; pos[w * 3 + 2] = pos[k * 3 + 2]!;
          vel[w * 3] = vel[k * 3]!; vel[w * 3 + 1] = vel[k * 3 + 1]!; vel[w * 3 + 2] = vel[k * 3 + 2]!;
          idx[w] = i; size[w] = size[k]!;
          rot[w * 4] = rot[k * 4]!; rot[w * 4 + 1] = rot[k * 4 + 1]!; rot[w * 4 + 2] = rot[k * 4 + 2]!; rot[w * 4 + 3] = rot[k * 4 + 3]!;
        }
        w++;
      }
      n = w;
      frames.push(snap());
    }
  } finally {
    endBake();
  }
  const track: ParticleTrack = { start, frames };
  caches.particles.set(keyOf(objId, sysId), track);
  bumpCache();
  return track;
}

// ---------------------------------------------------------------- hair

export interface HairStrands {
  /** Strand count and points per strand. */
  count: number;
  pts: number;
  /** World points (count × pts × 3). */
  p: Float32Array;
}

/** Parent strands in world space for the object's current placement (rest shape, droop applied). */
export function hairParents(o: StudioObject, s0: ParticleSettings, M = objectMatrix(o)): HairStrands {
  const S = sysOf(s0);
  const mesh = syncMesh(o);
  const count = Math.max(0, Math.round(S.count));
  const seg = Math.max(1, Math.round(S.segments));
  const pts = seg + 1;
  const p = new Float32Array(count * pts * 3);
  if (!mesh.v.length) return { count: 0, pts, p: new Float32Array(0) };
  const sampler = surfaceSampler(mesh, S.emitFrom === 'volume' ? 'faces' : S.emitFrom);
  const nm = new Matrix3().getNormalMatrix(M);
  const P = new Vector3(), N = new Vector3(), D = new Vector3();
  for (let i = 0; i < count; i++) {
    sampler.sample(i, S.seed, P, N);
    P.applyMatrix4(M);
    N.applyMatrix3(nm).normalize();
    const L = Math.max(0, S.hairLength * (1 - S.lengthRandom * rand(S.seed, i, 50)));
    const segL = L / seg;
    const droop = S.hairGravity / Math.max(1e-6, L);
    let x = P.x, y = P.y, z = P.z;
    const o = i * pts * 3;
    p[o] = x; p[o + 1] = y; p[o + 2] = z;
    for (let k = 1; k <= seg; k++) {
      const t = (k - 0.5) / seg;
      // bend toward −Z with the droop amount; every segment keeps its length
      D.copy(N).addScaledVector(new Vector3(0, 0, -1), droop * 2 * t).normalize();
      x += D.x * segL; y += D.y * segL; z += D.z * segL;
      p[o + k * 3] = x; p[o + k * 3 + 1] = y; p[o + k * 3 + 2] = z;
    }
  }
  return { count, pts, p };
}

/** Children around each parent strand (clumping toward the parent, curl around it). */
export function hairChildren(par: HairStrands, s0: ParticleSettings): HairStrands {
  const S = sysOf(s0);
  const per = Math.max(0, Math.round(S.children));
  const { count, pts } = par;
  const out = new Float32Array(count * per * pts * 3);
  if (!per) return { count: 0, pts, p: out };
  const T = new Vector3(), U = new Vector3(), V = new Vector3(), ref = new Vector3();
  let c = 0;
  for (let i = 0; i < count; i++) {
    const o = i * pts * 3;
    for (let j = 0; j < per; j++, c++) {
      const a = rand(S.seed + 101, c, 1) * Math.PI * 2;
      const r = S.childRadius * Math.sqrt(rand(S.seed + 101, c, 2));
      const phase = rand(S.seed + 101, c, 3) * Math.PI * 2;
      const oc = c * pts * 3;
      for (let k = 0; k < pts; k++) {
        const t = k / (pts - 1);
        const kk = Math.min(pts - 2, k);
        T.set(par.p[o + (kk + 1) * 3]! - par.p[o + kk * 3]!, par.p[o + (kk + 1) * 3 + 1]! - par.p[o + kk * 3 + 1]!, par.p[o + (kk + 1) * 3 + 2]! - par.p[o + kk * 3 + 2]!).normalize();
        ref.set(Math.abs(T.z) < 0.9 ? 0 : 1, 0, Math.abs(T.z) < 0.9 ? 1 : 0);
        U.crossVectors(T, ref).normalize();
        V.crossVectors(T, U);
        const rr = r * (1 - S.clump * t);
        const th = a;
        const curl = 2 * Math.PI * S.curlFrequency * t + phase;
        const ox = (Math.cos(th) * U.x + Math.sin(th) * V.x) * rr + (Math.cos(curl) * U.x + Math.sin(curl) * V.x) * S.curlRadius * Math.min(1, t * 4);
        const oy = (Math.cos(th) * U.y + Math.sin(th) * V.y) * rr + (Math.cos(curl) * U.y + Math.sin(curl) * V.y) * S.curlRadius * Math.min(1, t * 4);
        const oz = (Math.cos(th) * U.z + Math.sin(th) * V.z) * rr + (Math.cos(curl) * U.z + Math.sin(curl) * V.z) * S.curlRadius * Math.min(1, t * 4);
        out[oc + k * 3] = par.p[o + k * 3]! + ox;
        out[oc + k * 3 + 1] = par.p[o + k * 3 + 1]! + oy;
        out[oc + k * 3 + 2] = par.p[o + k * 3 + 2]! + oz;
      }
    }
  }
  return { count: count * per, pts, p: out };
}

/** Parents (dynamics cache when baked) plus children, for display / export at a frame. */
export function hairAt(o: StudioObject, s: ParticleSettings, frame: number): { parents: HairStrands; children: HairStrands } {
  const rest = hairParents(o, s);
  const t = caches.hair.get(keyOf(o.id, s.id));
  let parents = rest;
  if (s.dynamics && t && t.frames.length) {
    const f = t.frames[Math.max(0, Math.min(t.frames.length - 1, Math.round(frame) - t.start))]!;
    if (f.length === rest.p.length) parents = { ...rest, p: f };
  }
  return { parents, children: hairChildren(parents, s) };
}

/** Hair dynamics: strands as chains (roots follow the surface), segment lengths kept, stiffness pulls back to the groomed shape. */
export async function bakeHair(objId: string, sysId: string, doc0: StudioDoc = currentDoc()): Promise<void> {
  const o0 = doc0.objects.find((x) => x.id === objId);
  const s0 = o0?.physics?.particles?.find((p) => p.id === sysId);
  if (!o0 || !s0) throw new Error('Hair system not found');
  const S = sysOf(s0);
  const { start, end, dtFrame } = simRange(doc0);
  const W = worldPhysics(doc0);
  const restAt = (f: number) => { const d = docAt(doc0, f); const o = d.objects.find((x) => x.id === objId)!; return hairParents(o, S, objectMatrix(o)); };
  const r0 = restAt(start);
  const { count, pts } = r0;
  const segL = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * pts * 3;
    segL[i] = Math.hypot(r0.p[o + 3]! - r0.p[o]!, r0.p[o + 4]! - r0.p[o + 1]!, r0.p[o + 5]! - r0.p[o + 2]!);
  }
  const x = Float64Array.from(r0.p), v = new Float64Array(x.length), p = new Float64Array(x.length);
  const colliders = S.collide ? collectColliders(doc0, objId) : [];
  const fields = collectFields(doc0, 'particles');
  const g = gravityMM(doc0).map((q) => q * S.gravity) as [number, number, number];
  const sub = Math.max(2, Math.round(W.substeps));
  const dt = dtFrame / sub;
  const acc = new Float64Array(3), nrm = new Float64Array(3);
  const frames: Float32Array[] = [Float32Array.from(x)];
  const label = `Hair: ${o0.name}`;
  beginBake(label);
  try {
    let prevRest = r0;
    for (let f = start + 1; f <= end; f++) {
      await progress(label, (f - start) / Math.max(1, end - start));
      const rest = restAt(f);
      if (colliders.length) placeColliders(colliders, docAt(doc0, f));
      for (let s = 0; s < sub; s++) {
        const al = (s + 1) / sub;
        const t = (f - start - 1) * dtFrame + s * dt;
        for (let i = 0; i < count; i++) {
          const o = i * pts * 3;
          for (let k = 0; k < pts; k++) {
            const q = o + k * 3;
            if (k === 0) {
              for (let a = 0; a < 3; a++) p[q + a] = prevRest.p[q + a]! + (rest.p[q + a]! - prevRest.p[q + a]!) * al;
              continue;
            }
            acc[0] = g[0]; acc[1] = g[1]; acc[2] = g[2];
            if (fields.length) fieldAccel(fields, x[q]!, x[q + 1]!, x[q + 2]!, v[q]!, v[q + 1]!, v[q + 2]!, t, acc);
            const keep = Math.max(0, 1 - S.hairDamping * 10 * dt);
            for (let a = 0; a < 3; a++) {
              v[q + a] = (v[q + a]! + acc[a]! * dt) * keep;
              p[q + a] = x[q + a]! + v[q + a]! * dt;
            }
          }
          // stiffness: toward the groomed shape (interpolated rest)
          const k0 = 1 - Math.pow(1 - Math.min(0.999, S.stiffness), 1 / sub);
          for (let k = 1; k < pts; k++) {
            const q = o + k * 3;
            for (let a = 0; a < 3; a++) {
              const r = prevRest.p[q + a]! + (rest.p[q + a]! - prevRest.p[q + a]!) * al;
              p[q + a]! += (r - p[q + a]!) * k0 * 0.2;
            }
          }
          // segment lengths (root fixed: one-sided projection walking out)
          for (let it = 0; it < 4; it++) {
            for (let k = 1; k < pts; k++) {
              const a0 = o + (k - 1) * 3, b0 = o + k * 3;
              const dx = p[b0]! - p[a0]!, dy = p[b0 + 1]! - p[a0 + 1]!, dz = p[b0 + 2]! - p[a0 + 2]!;
              const d = Math.hypot(dx, dy, dz) || 1;
              const L = segL[i]!;
              if (k === 1) {
                p[b0] = p[a0]! + (dx / d) * L; p[b0 + 1] = p[a0 + 1]! + (dy / d) * L; p[b0 + 2] = p[a0 + 2]! + (dz / d) * L;
              } else {
                const c = (d - L) / d / 2;
                p[a0]! += dx * c; p[a0 + 1]! += dy * c; p[a0 + 2]! += dz * c;
                p[b0]! -= dx * c; p[b0 + 1]! -= dy * c; p[b0 + 2]! -= dz * c;
              }
            }
          }
          for (let k = 1; k < pts && colliders.length; k++) for (const c of colliders) c.project(p, o + k * 3, nrm, S.hairThickness, segL[i]!);
          // final exact length pass from the root (keeps strand length exact)
          for (let k = 1; k < pts; k++) {
            const a0 = o + (k - 1) * 3, b0 = o + k * 3;
            const dx = p[b0]! - p[a0]!, dy = p[b0 + 1]! - p[a0 + 1]!, dz = p[b0 + 2]! - p[a0 + 2]!;
            const d = Math.hypot(dx, dy, dz) || 1;
            const L = segL[i]!;
            p[b0] = p[a0]! + (dx / d) * L; p[b0 + 1] = p[a0 + 1]! + (dy / d) * L; p[b0 + 2] = p[a0 + 2]! + (dz / d) * L;
          }
          for (let k = 0; k < pts; k++) {
            const q = o + k * 3;
            for (let a = 0; a < 3; a++) {
              v[q + a] = (p[q + a]! - x[q + a]!) / dt;
              x[q + a] = p[q + a]!;
            }
          }
        }
      }
      prevRest = rest;
      frames.push(Float32Array.from(x));
    }
  } finally {
    endBake();
  }
  caches.hair.set(keyOf(objId, sysId), { start, frames });
  bumpCache();
}

/** Total length of every strand (for checks / statistics). */
export function strandLengths(h: HairStrands): number[] {
  const out: number[] = [];
  for (let i = 0; i < h.count; i++) {
    let L = 0;
    const o = i * h.pts * 3;
    for (let k = 1; k < h.pts; k++) L += Math.hypot(h.p[o + k * 3]! - h.p[o + (k - 1) * 3]!, h.p[o + k * 3 + 1]! - h.p[o + (k - 1) * 3 + 1]!, h.p[o + k * 3 + 2]! - h.p[o + (k - 1) * 3 + 2]!);
    out.push(L);
  }
  return out;
}
