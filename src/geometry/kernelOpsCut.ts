// Shaped and local cuts: the cut surface follows a wave, zigzag, dovetail row or a step instead of a flat plane,
// and/or the cut only happens inside a box on the plane (a local cut). Both halves come from one cutter solid,
// so they are watertight and fit into each other; a clearance shrinks the upper half and grows the hole in
// the lower half by half of it each, leaving an even gap of `clearance` all along the cut surface.
import type { CrossSection as CrossSectionT, Manifold as ManifoldT, Mat4, Vec3 } from 'manifold-3d';
import { KernelError, TOOL_ID, fromManifold, keep, registerOp, tagged, toManifold, wasm } from './kernelCore';
import { dominantColor } from './meshOps';
import type { KernelMesh } from './protocol';
import { profilePoints, type CutProfile } from './cutProfile';
export type { CutProfile };

export interface ShapedCutArgs {
  mesh: KernelMesh;
  /** Plane normal (unit) and a point on the plane (the profile / box is centred there). */
  normal: Vec3;
  origin: Vec3;
  /** In-plane direction along which the profile undulates (unit, ⟂ normal). The ridges run along normal × u. */
  u: Vec3;
  profile: CutProfile;
  /** Peak-to-peak height of the profile (mm). */
  amplitude: number;
  /** Length of one wave / zigzag / dovetail repeat along u (mm). */
  period: number;
  /** Gap between the two halves, measured across the cut surface (mm). */
  clearance: number;
  /** Local cut: only inside this box (width along u, length along v, height above the plane; 0 = no limit). */
  region: { width: number; length: number; height: number } | null;
  /** Move the halves apart along the normal (mm). */
  gap: number;
  paletteSize: number;
  /** Tests: overlap volume after lifting the upper half along the normal / sliding it along the ridges by these distances. */
  probe?: { lift: number; slide: number };
}

async function shapedCut(a: ShapedCutArgs) {
  const { CrossSection, Manifold } = await wasm();
  const m = await toManifold(a.mesh);
  const n = a.normal, o = a.origin;
  const u = a.u;
  const v: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  const bb = m.boundingBox();
  // every point of the object is within `R` of the origin (the origin lies in the object's bbox or near it)
  const R = Math.max(...[0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) =>
    Math.hypot((i ? bb.max[0] : bb.min[0]) - o[0], (j ? bb.max[1] : bb.min[1]) - o[1], (k ? bb.max[2] : bb.min[2]) - o[2]))))) + 2;
  const A = Math.max(0, a.amplitude), P = Math.max(0.5, a.period), c = Math.max(0, a.clearance);
  if (a.profile !== 'flat' && !(A > 0)) throw new KernelError('The cut shape needs a height (amplitude) above 0.');
  if ((a.profile === 'wave' || a.profile === 'zigzag' || a.profile === 'dovetail') && (2 * R) / P > 4000) throw new KernelError('The repeat length is too small for this object.');
  if (a.profile === 'dovetail' && c >= P * 0.2) throw new KernelError('The clearance is too large for this dovetail size. Use a longer repeat or less clearance.');
  const U = R + 2 * P;
  const H = R + A + c + 10;
  // Cross-section in (X = u, Y = height along the normal); extruded along Z, which maps to -v.
  const line = profilePoints(a.profile, A, P, U);
  const poly: Array<[number, number]> = [...line, [U, H], [-U, H]];
  const cs = new CrossSection([poly], 'NonZero');
  const sections: CrossSectionT[] = [cs];
  // even clearance across the surface: the upper half shrinks by c/2, the hole in the lower half grows by c/2
  const upCs = c > 0 ? cs.offset(-c / 2, 'Miter', 3) : cs;
  const downCs = c > 0 ? cs.offset(c / 2, 'Miter', 3) : cs;
  if (c > 0) sections.push(upCs, downCs);
  const L = R + 5;
  const extr = (s: CrossSectionT) => keep(keep(Manifold.extrude(s, 2 * L)).translate([0, 0, -L]));
  let up: ManifoldT = extr(upCs), down: ManifoldT = extr(downCs);
  for (const s of sections) s.delete();
  if (a.region) {
    const { width, length, height } = a.region;
    if (!(width > 0 && length > 0)) throw new KernelError('The local cut box needs a width and a length above 0.');
    const top = height > 0 ? height : H;
    const box = (grow: number) => keep(keep(Manifold.cube([width + 2 * grow, top + H + grow, length + 2 * grow])).translate([-width / 2 - grow, -H, -length / 2 - grow]));
    up = keep(up.intersect(box(-c / 2)));
    down = keep(down.intersect(box(c / 2)));
  }
  // local (X, Y, Z) → world: X along u, Y along n, Z along -v (a proper rotation: u · (n × -v) = 1)
  const M: Mat4 = [u[0], u[1], u[2], 0, n[0], n[1], n[2], 0, -v[0], -v[1], -v[2], 0, o[0], o[1], o[2], 1];
  const upW = keep((await tagged(up, TOOL_ID)).transform(M));
  const downW = keep((await tagged(down, TOOL_ID)).transform(M));
  let above = keep(m.intersect(upW));
  let below = keep(m.subtract(downW));
  if (above.isEmpty() || below.isEmpty()) throw new KernelError(a.region ? 'The cut box does not take anything off. Move or resize it so it overlaps the object.' : 'The cut does not pass through the object. Move the plane inside the object first.');
  let probe: { lift: number; slide: number } | null = null;
  if (a.probe) {
    const moved = (d: Vec3) => keep(keep(above.translate(d)).intersect(below)).volume();
    probe = { lift: moved([n[0] * a.probe.lift, n[1] * a.probe.lift, n[2] * a.probe.lift]), slide: moved([v[0] * a.probe.slide, v[1] * a.probe.slide, v[2] * a.probe.slide]) };
  }
  if (a.gap > 0) {
    above = keep(above.translate([(n[0] * a.gap) / 2, (n[1] * a.gap) / 2, (n[2] * a.gap) / 2]));
    below = keep(below.translate([(-n[0] * a.gap) / 2, (-n[1] * a.gap) / 2, (-n[2] * a.gap) / 2]));
  }
  const cap = dominantColor(a.mesh.faceColors);
  const map = (id: number) => (id < a.paletteSize ? id : cap);
  return {
    above: fromManifold(above, map),
    below: fromManifold(below, map),
    volumes: [above.volume(), below.volume(), m.volume()],
    /** Volume the two halves share (0 when they fit without overlapping). */
    overlap: keep(above.intersect(below)).volume(),
    genus: [above.genus(), below.genus()],
    probe,
  };
}

registerOp('cutShaped', shapedCut as never);
