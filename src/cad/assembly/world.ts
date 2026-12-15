// World-space copies of assembly instances (drawings of assemblies, interference, clearance).
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { CadBuild } from '../engine/client';
import type { BodyMesh, Vec3 } from '../types';
import { explodeOffsets, solveAssembly } from './solve';
import type { Assembly, Pose, SolveResult } from './types';

export function poseMatrix(p: Pose, shift?: readonly number[]): Matrix4 {
  const t = new Vector3(p.pos[0], p.pos[1], p.pos[2]);
  if (shift) t.add(new Vector3(shift[0], shift[1], shift[2]));
  return new Matrix4().compose(t, new Quaternion(p.q[0], p.q[1], p.q[2], p.q[3]), new Vector3(1, 1, 1));
}

/** A body moved by a rigid transform (vertices, normals, edges, face infos, bounds). */
export function transformBody(b: BodyMesh, m: Matrix4): BodyMesh {
  const nm = new Matrix4().extractRotation(m);
  const v = new Vector3();
  const tp = (a: Float32Array) => {
    const o = new Float32Array(a.length);
    for (let i = 0; i + 2 < a.length; i += 3) { v.set(a[i]!, a[i + 1]!, a[i + 2]!).applyMatrix4(m); o[i] = v.x; o[i + 1] = v.y; o[i + 2] = v.z; }
    return o;
  };
  const tn = (a: Float32Array) => {
    const o = new Float32Array(a.length);
    for (let i = 0; i + 2 < a.length; i += 3) { v.set(a[i]!, a[i + 1]!, a[i + 2]!).applyMatrix4(nm); o[i] = v.x; o[i + 1] = v.y; o[i + 2] = v.z; }
    return o;
  };
  const P = (q: Vec3): Vec3 => { v.set(q[0], q[1], q[2]).applyMatrix4(m); return [v.x, v.y, v.z]; };
  const N = (q: Vec3): Vec3 => { v.set(q[0], q[1], q[2]).applyMatrix4(nm); return [v.x, v.y, v.z]; };
  const vertices = tp(b.vertices);
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < vertices.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, vertices[i + k]!); hi[k] = Math.max(hi[k]!, vertices[i + k]!); }
  return {
    ...b,
    vertices,
    normals: tn(b.normals),
    lines: tp(b.lines),
    faces: b.faces.map((f) => ({
      ...f,
      center: P(f.center),
      normal: N(f.normal),
      plane: f.plane ? { origin: P(f.plane.origin), xDir: N(f.plane.xDir), normal: N(f.plane.normal) } : undefined,
      axis: f.axis ? { ...f.axis, point: P(f.axis.point), dir: N(f.axis.dir) } : undefined,
    })),
    edges: b.edges.map((e) => ({ ...e, mid: P(e.mid), dir: N(e.dir) })),
    center: P(b.center),
    bbox: [lo, hi],
  };
}

export interface WorldInstance { inst: string; partId: string; name: string; bodies: BodyMesh[] }

export function partCentre(bodies: BodyMesh[]): Vec3 {
  if (!bodies.length) return [0, 0, 0];
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, b.bbox[0][k]!); hi[k] = Math.max(hi[k]!, b.bbox[1][k]!); }
  return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
}

/** Radial explode offset per instance: pushes each part's world centre away from the assembly midpoint by `explode`. */
export function radialExplodeOffsets(
  asm: Assembly,
  builds: Record<string, CadBuild | null | undefined>,
  solved: SolveResult,
  explode: number,
): Record<string, Vec3> {
  if (!explode) return {};
  const centres = asm.instances.filter((i) => !i.suppressed).map((i) => {
    const c = partCentre(builds[i.partId]?.bodies ?? []);
    const p = solved.poses[i.id];
    const w = p
      ? new Vector3(c[0], c[1], c[2]).applyQuaternion(new Quaternion(p.q[0], p.q[1], p.q[2], p.q[3])).add(new Vector3(p.pos[0], p.pos[1], p.pos[2]))
      : new Vector3(c[0], c[1], c[2]);
    return { id: i.id, c: w };
  });
  const mid = centres.reduce((a, x) => a.add(x.c), new Vector3()).multiplyScalar(1 / Math.max(1, centres.length));
  const out: Record<string, Vec3> = {};
  for (const x of centres) {
    const d = x.c.clone().sub(mid).multiplyScalar(explode);
    out[x.id] = [d.x, d.y, d.z];
  }
  return out;
}

/** Every visible instance in world space, solved (and optionally exploded by steps / the explode slider). */
export function assemblyWorld(
  asm: Assembly,
  builds: Record<string, CadBuild | null | undefined>,
  opts: { solved?: SolveResult; stepProgress?: number; explode?: number } = {},
): WorldInstance[] {
  const solved = opts.solved ?? solveAssembly(asm);
  const steps = opts.stepProgress ? explodeOffsets(asm, opts.stepProgress) : {};
  const radial = opts.explode ? radialExplodeOffsets(asm, builds, solved, opts.explode) : {};
  const out: WorldInstance[] = [];
  for (const i of asm.instances) {
    if (i.hidden || i.suppressed) continue;
    const b = builds[i.partId];
    const p = solved.poses[i.id];
    if (!b || !p) continue;
    const st = steps[i.id];
    const rd = radial[i.id];
    const shift: Vec3 | undefined = st || rd
      ? [(st?.[0] ?? 0) + (rd?.[0] ?? 0), (st?.[1] ?? 0) + (rd?.[1] ?? 0), (st?.[2] ?? 0) + (rd?.[2] ?? 0)]
      : undefined;
    const m = poseMatrix(p, shift);
    out.push({ inst: i.id, partId: i.partId, name: i.name, bodies: b.bodies.map((x) => transformBody(x, m)) });
  }
  return out;
}

/** Triangle soup (9 floats per triangle) of bodies, for the geometry kernel. */
export function soupOf(bodies: BodyMesh[]): Float32Array {
  let n = 0;
  for (const b of bodies) n += b.triangles.length;
  const out = new Float32Array(n * 3);
  let o = 0;
  for (const b of bodies) for (let i = 0; i < b.triangles.length; i++) {
    const v = b.triangles[i]! * 3;
    out[o++] = b.vertices[v]!; out[o++] = b.vertices[v + 1]!; out[o++] = b.vertices[v + 2]!;
  }
  return out;
}

export function boundsOf(bodies: BodyMesh[]): [Vec3, Vec3] {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, b.bbox[0][k]!); hi[k] = Math.max(hi[k]!, b.bbox[1][k]!); }
  return [lo, hi];
}
