// Principal curvatures at every mesh vertex, from the exact surfaces (first and second fundamental forms).
import type * as RT from 'replicad';
import type { BodyMesh } from '../types';

interface V { X(): number; Y(): number; Z(): number; delete(): void }
interface Adaptor { EvalD2(u: number, v: number): { Point: V; D1U: V; D1V: V; D2U: V; D2V: V; D2UV: V }; delete(): void }
interface Tri { NbNodes(): number; HasUVNodes(): boolean; UVNode(i: number): V; Node(i: number): V & { Transformed(t: unknown): V }; isNull?(): boolean }
interface OC {
  TopLoc_Location: new () => { Transformation(): unknown; delete(): void };
  BRep_Tool: { Triangulation(f: unknown, l: unknown, p: number): Tri | null };
}

/** Two numbers per vertex: the smallest and largest curvature in 1/mm. Positive = outward (convex), negative = hollow. */
export function curvatureOf(r: typeof RT, shape: RT.Shape3D, mesh: BodyMesh): Float32Array {
  const oc = r.getOC() as unknown as OC;
  const out = new Float32Array((mesh.vertices.length / 3) * 2);
  const faces = shape.faces;
  for (const g of mesh.faceGroups) {
    const face = faces[g.faceId];
    if (!face || face.geomType === 'PLANE') continue;
    const loc = new oc.TopLoc_Location();
    const tri = oc.BRep_Tool.Triangulation(face.wrapped, loc, 0);
    if (!tri || tri.isNull?.() || !tri.HasUVNodes()) { loc.delete(); continue; }
    let base = Infinity;
    for (let i = g.start; i < g.start + g.count; i++) base = Math.min(base, mesh.triangles[i]!);
    const ad = (face as unknown as { _geomAdaptor(): Adaptor })._geomAdaptor();
    const holes: number[] = [];
    let sum1 = 0, sum2 = 0, n = 0;
    for (let i = 1; i <= tri.NbNodes(); i++) {
      const at = base + i - 1;
      if (at * 3 + 2 >= mesh.vertices.length) break;
      const uv = tri.UVNode(i);
      const d = ad.EvalD2(uv.X(), uv.Y());
      const P = [d.Point.X(), d.Point.Y(), d.Point.Z()];
      const a = [d.D1U.X(), d.D1U.Y(), d.D1U.Z()], b = [d.D1V.X(), d.D1V.Y(), d.D1V.Z()];
      const uu = [d.D2U.X(), d.D2U.Y(), d.D2U.Z()], vv = [d.D2V.X(), d.D2V.Y(), d.D2V.Z()], mix = [d.D2UV.X(), d.D2UV.Y(), d.D2UV.Z()];
      uv.delete();
      for (const x of [d.Point, d.D1U, d.D1V, d.D2U, d.D2V, d.D2UV]) x.delete();
      const dot = (p: number[], q: number[]) => p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!;
      let N = [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
      const l = Math.sqrt(dot(N, N));
      const off = Math.hypot(P[0]! - mesh.vertices[at * 3]!, P[1]! - mesh.vertices[at * 3 + 1]!, P[2]! - mesh.vertices[at * 3 + 2]!);
      const E = dot(a, a), F = dot(a, b), G = dot(b, b);
      // poles have no normal there, and the mesh must be the one the surface was sampled for
      if (l < 1e-9 * Math.max(E, G, 1e-12) || off > 0.01) { holes.push(at); continue; }
      const mn = [mesh.normals[at * 3]!, mesh.normals[at * 3 + 1]!, mesh.normals[at * 3 + 2]!];
      const s = (dot(N, mn) < 0 ? -1 : 1) / l;
      N = N.map((x) => x * s);
      const L = -dot(uu, N), M = -dot(mix, N), K = -dot(vv, N);
      const den = E * G - F * F;
      const gauss = (L * K - M * M) / den;
      const mean = (E * K - 2 * F * M + G * L) / (2 * den);
      const q = Math.sqrt(Math.max(0, mean * mean - gauss));
      if (!Number.isFinite(mean + q)) { holes.push(at); continue; }
      out[at * 2] = mean - q;
      out[at * 2 + 1] = mean + q;
      sum1 += mean - q; sum2 += mean + q; n++;
    }
    for (const at of holes) if (n) { out[at * 2] = sum1 / n; out[at * 2 + 1] = sum2 / n; }
    ad.delete();
    loc.delete();
  }
  return out;
}
