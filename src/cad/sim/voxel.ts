// Voxelises CAD bodies into the FEA grid and turns face supports / loads into node constraints and forces.
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Ray, Uint32BufferAttribute, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { BodyMesh } from '../types';
import type { FeaGrid } from './fea';

export type FixtureMode = 'fixed' | 'roller' | 'symmetry';
export interface FaceRef {
  body: number;
  face: number;
  /** Optional 3-bit DOF mask (1=X, 2=Y, 4=Z). Defaults to 7 (all XYZ fixed) when omitted. */
  dof?: number;
  /** Fixture preset mode for UI & symmetry normal-axis resolution. */
  mode?: FixtureMode;
}
export function symmetryDof(normal: readonly [number, number, number]): number {
  const ax = Math.abs(normal[0]), ay = Math.abs(normal[1]), az = Math.abs(normal[2]);
  if (ax >= ay && ax >= az) return 1;
  if (ay >= az) return 2;
  return 4;
}
export type AxisDir = '-z' | '+z' | '-y' | '+y' | '-x' | '+x';
export interface SimGravity {
  enabled: boolean;
  /** Acceleration magnitude in m/s² (default 9.81). */
  g: number;
  dir: AxisDir;
}
export interface SimLoad {
  id: string;
  faces: FaceRef[];
  kind: 'force' | 'pressure' | 'torque' | 'flux';
  /** force: total N; pressure: MPa (N/mm²); torque: total N·m; flux: total W spread over the faces by area. */
  value: number;
  /** 'normal' pushes into the face (or uses mean face normal as axis for 'torque'); otherwise a world axis. Unused for 'flux'. */
  dir: 'normal' | '+x' | '-x' | '+y' | '-y' | '+z' | '-z';
}

/** Grid over the bodies' bounds: `res` elements along the longest side. When `isotropic` is true, voxels are exact cubes (`hx = hy = hz`). */
export function voxelize(bodies: BodyMesh[], res: number, isotropic = false): FeaGrid {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, b.bbox[0][k]!); hi[k] = Math.max(hi[k]!, b.bbox[1][k]!); }
  const d = [0, 1, 2].map((k) => Math.max(1e-6, hi[k]! - lo[k]!));
  const target = Math.max(...d) / Math.max(2, res);
  const n = d.map((x) => Math.max(1, Math.round(x / target))) as [number, number, number];
  const h: [number, number, number] = isotropic ? [target, target, target] : [d[0]! / n[0], d[1]! / n[1], d[2]! / n[2]];
  const origin: [number, number, number] = isotropic
    ? [0, 1, 2].map((k) => 0.5 * (lo[k]! + hi[k]!) - 0.5 * n[k]! * target) as [number, number, number]
    : [lo[0]!, lo[1]!, lo[2]!];
  const bvh = bvhOf(bodies);
  const [nx, ny, nz] = n;
  const votes = new Uint8Array(nx * ny * nz);
  const ray = new Ray();
  const centre = (k: number, i: number) => origin[k]! + (i + 0.5) * h[k]!;
  // parity along each axis; majority vote of the three makes edge-grazing rays harmless
  for (let axis = 0; axis < 3; axis++) {
    const a1 = (axis + 1) % 3, a2 = (axis + 2) % 3;
    const rayStart = Math.min(lo[axis]!, origin[axis]!) - 1;
    for (let i1 = 0; i1 < n[a1]!; i1++) for (let i2 = 0; i2 < n[a2]!; i2++) {
      const o = [0, 0, 0];
      o[axis] = rayStart;
      o[a1] = centre(a1, i1) + h[a1]! * 1e-4;
      o[a2] = centre(a2, i2) - h[a2]! * 1.3e-4;
      ray.origin.set(o[0]!, o[1]!, o[2]!);
      ray.direction.set(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0);
      const hits = bvh.raycast(ray, DoubleSide).map((x) => x.distance).sort((p, q) => p - q);
      const ts: number[] = [];
      for (const t of hits) if (!ts.length || t - ts[ts.length - 1]! > 1e-6) ts.push(t);
      let hp = 0;
      for (let i = 0; i < n[axis]!; i++) {
        const t = centre(axis, i) - rayStart;
        while (hp < ts.length && ts[hp]! < t) hp++;
        if (hp % 2 === 1) {
          const idx = [0, 0, 0];
          idx[axis] = i; idx[a1] = i1; idx[a2] = i2;
          { const vi = idx[0]! + idx[1]! * nx + idx[2]! * nx * ny; votes[vi] = votes[vi]! + 1; }
        }
      }
    }
  }
  const solid = new Uint8Array(nx * ny * nz);
  for (let e = 0; e < solid.length; e++) solid[e] = votes[e]! >= 2 ? 1 : 0;
  bvh.geometry.dispose();
  return { nx, ny, nz, h, origin, solid };
}

function bvhOf(bodies: BodyMesh[]) {
  let nv = 0, nt = 0;
  for (const b of bodies) { nv += b.vertices.length; nt += b.triangles.length; }
  const pos = new Float32Array(nv), idx = new Uint32Array(nt);
  let ov = 0, ot = 0;
  for (const b of bodies) {
    pos.set(b.vertices, ov);
    for (let i = 0; i < b.triangles.length; i++) idx[ot + i] = b.triangles[i]! + ov / 3;
    ov += b.vertices.length; ot += b.triangles.length;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(new Uint32BufferAttribute(idx, 1));
  return new MeshBVH(g);
}

/** Grid nodes touched by material. */
export function nodeMask(g: FeaGrid): Uint8Array {
  const NX = g.nx + 1, NY = g.ny + 1;
  const m = new Uint8Array(NX * NY * (g.nz + 1));
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    if (!g.solid[i + j * g.nx + k * g.nx * g.ny]) continue;
    for (let c = 0; c < 8; c++) m[i + (c & 1) + (j + ((c >> 1) & 1)) * NX + (k + (c >> 2)) * NX * NY] = 1;
  }
  return m;
}

/**
 * Area samples of the given faces mapped to the nearest material node: returns node → (area mm², area-weighted normal).
 * Every triangle is split into small pieces so a load spreads over the face like a real surface traction.
 */
export function faceNodes(bodies: BodyMesh[], faces: FaceRef[], g: FeaGrid, mask: Uint8Array): Map<number, { area: number; n: [number, number, number] }> {
  const out = new Map<number, { area: number; n: [number, number, number] }>();
  const NX = g.nx + 1, NY = g.ny + 1, NZ = g.nz + 1;
  const hmin = Math.min(...g.h);
  const P = new Vector3(), A = new Vector3(), B = new Vector3(), C = new Vector3(), e1 = new Vector3(), e2 = new Vector3(), N = new Vector3();
  const nearest = (p: Vector3) => {
    const fi = (p.x - g.origin[0]) / g.h[0], fj = (p.y - g.origin[1]) / g.h[1], fk = (p.z - g.origin[2]) / g.h[2];
    const i0 = Math.round(fi), j0 = Math.round(fj), k0 = Math.round(fk);
    let best = -1, bd = Infinity;
    for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const i = i0 + di, j = j0 + dj, k = k0 + dk;
      if (i < 0 || j < 0 || k < 0 || i >= NX || j >= NY || k >= NZ) continue;
      const q = i + j * NX + k * NX * NY;
      if (!mask[q]) continue;
      const d = ((i - fi) * g.h[0]) ** 2 + ((j - fj) * g.h[1]) ** 2 + ((k - fk) * g.h[2]) ** 2;
      if (d < bd) { bd = d; best = q; }
    }
    return best;
  };
  for (const ref of faces) {
    const b = bodies[ref.body];
    const grp = b?.faceGroups.find((x) => x.faceId === ref.face);
    if (!b || !grp) continue;
    for (let t = grp.start; t < grp.start + grp.count; t += 3) {
      A.fromArray(b.vertices, b.triangles[t]! * 3); B.fromArray(b.vertices, b.triangles[t + 1]! * 3); C.fromArray(b.vertices, b.triangles[t + 2]! * 3);
      e1.subVectors(B, A); e2.subVectors(C, A);
      N.crossVectors(e1, e2);
      const area = N.length() / 2;
      if (area < 1e-12) continue;
      N.normalize();
      const m = Math.max(1, Math.min(60, Math.ceil(Math.max(e1.length(), e2.length(), B.distanceTo(C)) / (hmin / 3))));
      const w = area / (m * m);
      // centroids of the m² sub-triangles
      for (let i = 0; i < m; i++) for (let j = 0; j < m - i; j++) {
        for (const up of [0, 1]) {
          if (up && j >= m - i - 1) continue;
          const u = up ? (i + 2 / 3) / m : (i + 1 / 3) / m, v = up ? (j + 2 / 3) / m : (j + 1 / 3) / m;
          P.copy(A).addScaledVector(e1, u).addScaledVector(e2, v);
          const q = nearest(P);
          if (q < 0) continue;
          const o = out.get(q) ?? { area: 0, n: [0, 0, 0] as [number, number, number] };
          o.area += w;
          o.n[0] += N.x * w; o.n[1] += N.y * w; o.n[2] += N.z * w;
          out.set(q, o);
        }
      }
    }
  }
  return out;
}

const AXIS: Record<string, [number, number, number]> = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };

/** Fixed-node flags and nodal forces for the supports, surface loads, torque, and gravity. */
export function boundaryConditions(
  bodies: BodyMesh[],
  g: FeaGrid,
  fixedFaces: FaceRef[],
  loads: SimLoad[],
  gravity?: SimGravity,
  density?: number,
) {
  const mask = nodeMask(g);
  const nn = mask.length;
  const NX = g.nx + 1, NY = g.ny + 1;
  const fixed = new Uint8Array(nn);
  for (const ref of fixedFaces) {
    const fn = faceNodes(bodies, [ref], g, mask);
    if (ref.mode === 'symmetry') {
      const faceNorm = bodies[ref.body]?.faces[ref.face]?.normal ?? [0, 0, 1];
      for (const [q, v] of fn) {
        const nrm: readonly [number, number, number] = Math.hypot(...v.n) > 1e-12 ? v.n : faceNorm;
        fixed[q] = fixed[q]! | symmetryDof(nrm);
      }
    } else {
      const dof = ref.dof !== undefined ? ref.dof & 7 : 7;
      for (const q of fn.keys()) fixed[q] = fixed[q]! | dof;
    }
  }
  const force = new Float64Array(nn * 3);
  for (const L of loads) {
    const fn = faceNodes(bodies, L.faces, g, mask);
    let total = 0;
    for (const v of fn.values()) total += v.area;
    if (!total) continue;
    if (L.kind === 'torque') {
      let cx = 0, cy = 0, cz = 0;
      let nxSum = 0, nySum = 0, nzSum = 0;
      const pts: Array<{ q: number; area: number; px: number; py: number; pz: number }> = [];
      for (const [q, v] of fn) {
        const i = q % NX;
        const j = Math.floor(q / NX) % NY;
        const k = Math.floor(q / (NX * NY));
        const px = g.origin[0] + i * g.h[0];
        const py = g.origin[1] + j * g.h[1];
        const pz = g.origin[2] + k * g.h[2];
        pts.push({ q, area: v.area, px, py, pz });
        cx += px * v.area; cy += py * v.area; cz += pz * v.area;
        nxSum += v.n[0]; nySum += v.n[1]; nzSum += v.n[2];
      }
      cx /= total; cy /= total; cz /= total;
      let ax = 0, ay = 0, az = 1;
      if (L.dir === 'normal') {
        const nl = Math.hypot(nxSum, nySum, nzSum);
        if (nl > 1e-6 * total) {
          ax = nxSum / nl; ay = nySum / nl; az = nzSum / nl;
        } else {
          const f0 = L.faces[0];
          const axisDir = f0 ? bodies[f0.body]?.faces[f0.face]?.axis?.dir : undefined;
          if (axisDir) {
            const al = Math.hypot(axisDir[0], axisDir[1], axisDir[2]) || 1;
            ax = axisDir[0] / al; ay = axisDir[1] / al; az = axisDir[2] / al;
          }
        }
      } else {
        const a = AXIS[L.dir]!;
        ax = a[0]; ay = a[1]; az = a[2];
      }
      const tNmm = L.value * 1000; // N·m -> N·mm
      const tangents: Array<{ q: number; area: number; tx: number; ty: number; tz: number }> = [];
      let J = 0;
      for (const p of pts) {
        const dx = p.px - cx, dy = p.py - cy, dz = p.pz - cz;
        const proj = dx * ax + dy * ay + dz * az;
        const rx = dx - proj * ax;
        const ry = dy - proj * ay;
        const rz = dz - proj * az;
        // t_i = a × r_i
        const tx = ay * rz - az * ry;
        const ty = az * rx - ax * rz;
        const tz = ax * ry - ay * rx;
        J += (tx * tx + ty * ty + tz * tz) * p.area;
        tangents.push({ q: p.q, area: p.area, tx, ty, tz });
      }
      if (J > 1e-12) {
        const coeff = tNmm / J;
        for (const t of tangents) {
          const w = coeff * t.area;
          force[t.q * 3] = force[t.q * 3]! + w * t.tx;
          force[t.q * 3 + 1] = force[t.q * 3 + 1]! + w * t.ty;
          force[t.q * 3 + 2] = force[t.q * 3 + 2]! + w * t.tz;
        }
      }
      continue;
    }
    for (const [q, v] of fn) {
      // pressure along normal: F_q = ∫ (-p n) dA = -p * v.n directly (v.n is already area-weighted)
      if (L.kind === 'pressure' && L.dir === 'normal') {
        for (let c = 0; c < 3; c++) force[q * 3 + c] = force[q * 3 + c]! - L.value * v.n[c]!;
      } else {
        const mag = L.kind === 'force' ? (L.value * v.area) / total : L.value * v.area;
        let d: [number, number, number];
        if (L.dir === 'normal') {
          const l = Math.hypot(...v.n);
          d = l > 1e-12 ? [-v.n[0] / l, -v.n[1] / l, -v.n[2] / l] : [0, 0, 0];
        } else {
          d = AXIS[L.dir]!;
        }
        for (let c = 0; c < 3; c++) force[q * 3 + c] = force[q * 3 + c]! + mag * d[c]!;
      }
    }
  }
  if (gravity?.enabled && gravity.g !== 0 && density && density > 0) {
    const d = AXIS[gravity.dir] ?? [0, 0, -1];
    // Element body force (N): rho (kg/m³) * (hx * hy * hz * 1e-9 m³) * g (m/s²), distributed equally across 8 corner nodes
    const feCorner = (density * g.h[0] * g.h[1] * g.h[2] * 1e-9 * gravity.g) / 8;
    const fx = feCorner * d[0], fy = feCorner * d[1], fz = feCorner * d[2];
    for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
      if (!g.solid[i + j * g.nx + k * g.nx * g.ny]) continue;
      for (let c = 0; c < 8; c++) {
        const q = i + (c & 1) + (j + ((c >> 1) & 1)) * NX + (k + (c >> 2)) * NX * NY;
        force[q * 3] = force[q * 3]! + fx;
        force[q * 3 + 1] = force[q * 3 + 1]! + fy;
        force[q * 3 + 2] = force[q * 3 + 2]! + fz;
      }
    }
  }
  return { fixed, force, mask };
}

export interface SimTempBC { id: string; faces: FaceRef[]; value: number }
export interface SimConvBC {
  id: string;
  faces: FaceRef[];
  /** Convection film coefficient h in W/(m²·K). */
  h: number;
  /** Bulk ambient temperature T∞ in °C. */
  tInf: number;
}

/** Fixed-temperature nodes, nodal heat input (W), and lumped convection BCs for a thermal study. Flux loads reuse `SimLoad` with
 * kind 'flux' (value = total W over the picked faces, spread by area, same convention as 'force'). */
export function thermalBoundary(
  bodies: BodyMesh[],
  g: FeaGrid,
  tempBCs: SimTempBC[],
  fluxLoads: SimLoad[],
  convBCs: SimConvBC[] = [],
) {
  const mask = nodeMask(g);
  const nn = mask.length;
  const fixedT = new Uint8Array(nn);
  const tValue = new Float64Array(nn);
  for (const bc of tempBCs) for (const q of faceNodes(bodies, bc.faces, g, mask).keys()) { fixedT[q] = 1; tValue[q] = bc.value; }
  const flux = new Float64Array(nn);
  for (const L of fluxLoads) {
    const fn = faceNodes(bodies, L.faces, g, mask);
    let total = 0;
    for (const v of fn.values()) total += v.area;
    if (!total) continue;
    for (const [q, v] of fn) flux[q] = flux[q]! + (L.value * v.area) / total;
  }
  const convH = new Float64Array(nn);
  const convHTinf = new Float64Array(nn);
  for (const bc of convBCs) {
    if (!(bc.h > 0) || !bc.faces.length) continue;
    const hMm = bc.h * 1e-6; // W/(m²·K) -> W/(mm²·K)
    const fn = faceNodes(bodies, bc.faces, g, mask);
    for (const [q, v] of fn) {
      const ha = hMm * v.area;
      convH[q] = convH[q]! + ha;
      convHTinf[q] = convHTinf[q]! + ha * bc.tInf;
    }
  }
  return { fixedT, tValue, flux, convH, convHTinf, mask };
}

/** Faces of solid voxels that touch empty space: quads over grid nodes (for the result display). */
export function voxelSurface(g: FeaGrid, active?: Uint8Array): Uint32Array {
  const { nx, ny, nz, solid } = g;
  const NX = nx + 1, NY = ny + 1;
  const S = (i: number, j: number, k: number) => i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && !!solid[i + j * nx + k * nx * ny];
  const N = (i: number, j: number, k: number) => i + j * NX + k * NX * NY;
  const tris: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => {
    if (active && !(active[a] && active[b] && active[c] && active[d])) return;
    tris.push(a, b, c, a, c, d);
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!S(i, j, k)) continue;
    if (!S(i - 1, j, k)) quad(N(i, j, k), N(i, j, k + 1), N(i, j + 1, k + 1), N(i, j + 1, k));
    if (!S(i + 1, j, k)) quad(N(i + 1, j, k), N(i + 1, j + 1, k), N(i + 1, j + 1, k + 1), N(i + 1, j, k + 1));
    if (!S(i, j - 1, k)) quad(N(i, j, k), N(i + 1, j, k), N(i + 1, j, k + 1), N(i, j, k + 1));
    if (!S(i, j + 1, k)) quad(N(i, j + 1, k), N(i, j + 1, k + 1), N(i + 1, j + 1, k + 1), N(i + 1, j + 1, k));
    if (!S(i, j, k - 1)) quad(N(i, j, k), N(i, j + 1, k), N(i + 1, j + 1, k), N(i + 1, j, k));
    if (!S(i, j, k + 1)) quad(N(i, j, k + 1), N(i + 1, j, k + 1), N(i + 1, j + 1, k + 1), N(i, j + 1, k + 1));
  }
  return Uint32Array.from(tris);
}
