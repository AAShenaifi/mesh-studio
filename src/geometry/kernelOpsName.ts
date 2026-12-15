// Name / text display: letters (each with its own height and colour) on an optional base, plus a key-ring loop.
import type { CrossSection as CS, Manifold as ManifoldT } from 'manifold-3d';
import { KernelError, fromManifold, keep, registerOp, tagged, wasm } from './kernelCore';
import type { KernelMesh } from './protocol';

export interface NameLetterArg {
  /** Closed outlines in millimetres (Y up), already positioned; nested contours are holes. */
  contours: Array<Array<[number, number]>>;
  /** Height above the base top (mm). */
  height: number;
  /** Palette index of this letter. */
  color: number;
}

export interface NameBaseArg {
  kind: 'none' | 'plate' | 'pill' | 'contour';
  thickness: number;
  padding: number;
  radius: number;
  color: number;
  /** Contour only: also fill a band through the middle so separate letters stay one piece. */
  join: boolean;
  ring: 'none' | 'left' | 'right' | 'top';
  holeDiameter: number;
  wall: number;
}

export interface NameArgs { letters: NameLetterArg[]; base: NameBaseArg; smooth: number; /** Stand the finished sign upright (text in the XZ plane, bottom on z = 0). */ stand?: boolean; /** Standing: height of the flat foot bar (mm), 0 = none; `baseline` is the y of the last text line's baseline, `footColor` its palette index. */ foot?: number; baseline?: number; footColor?: number; /** Thicken (+) or thin (−) each letter outline by this many mm. */ grow?: number }

registerOp('nameplate', (async (a: NameArgs) => {
  const { CrossSection, Manifold } = await wasm();
  const seg = Math.max(8, Math.round(a.smooth));
  const secs: Array<{ cs: CS; letter: NameLetterArg }> = [];
  for (const l of a.letters) {
    const contours = l.contours.filter((c) => c.length >= 3);
    if (!contours.length || l.height <= 0) continue;
    let cs = new CrossSection(contours, 'NonZero');
    const g = a.grow ?? 0;
    if (Math.abs(g) > 1e-6) cs = cs.offset(g, 'Round', 2, seg);
    secs.push({ cs, letter: l });
  }
  if (!secs.length) throw new KernelError('There is nothing to build: the text has no letters the font can draw.');
  const all = CrossSection.union(secs.map((s) => s.cs));
  const bb = all.bounds();
  const w = bb.max[0] - bb.min[0], h = bb.max[1] - bb.min[1];
  const b = a.base;
  const solids: ManifoldT[] = [];
  let top = 0;
  if (b.kind !== 'none') {
    const pad = Math.max(0, b.padding);
    let shape: CS;
    if (b.kind === 'contour') {
      let src: CS = all;
      if (b.join) {
        const bandH = Math.max(h * 0.32, 1);
        const band = CrossSection.square([w, bandH]).translate([bb.min[0], (bb.min[1] + bb.max[1]) / 2 - bandH / 2]);
        src = CrossSection.union([all, band]);
      }
      shape = src.offset(Math.max(pad, 0.4), 'Round', 2, seg);
      // close tiny gaps between neighbouring letters so the outline is one clean piece
      shape = shape.offset(Math.max(pad, 0.4) * 0.6, 'Round', 2, seg).offset(-Math.max(pad, 0.4) * 0.6, 'Round', 2, seg);
    } else {
      const bw = w + pad * 2, bh = h + pad * 2;
      const r = b.kind === 'pill' ? Math.min(bw, bh) / 2 : Math.max(0, Math.min(b.radius, Math.min(bw, bh) / 2));
      const sq = CrossSection.square([Math.max(bw - 2 * r, 0.01), Math.max(bh - 2 * r, 0.01)]).translate([bb.min[0] - pad + r - (bw - 2 * r < 0.01 ? 0.005 : 0), bb.min[1] - pad + r - (bh - 2 * r < 0.01 ? 0.005 : 0)]);
      shape = r > 0.01 ? sq.offset(r, 'Round', 2, seg) : CrossSection.square([bw, bh]).translate([bb.min[0] - pad, bb.min[1] - pad]);
    }
    if (b.ring !== 'none') {
      const hole = Math.max(1, b.holeDiameter) / 2;
      const wall = Math.max(0.8, b.wall);
      const outer = hole + wall;
      const ov = wall * 1.2; // how far the loop overlaps the plate
      const sb = shape.bounds();
      const midX = (sb.min[0] + sb.max[0]) / 2, midY = (sb.min[1] + sb.max[1]) / 2;
      const px = b.ring === 'left' ? sb.min[0] - outer + ov : b.ring === 'right' ? sb.max[0] + outer - ov : midX;
      const py = b.ring === 'top' ? sb.max[1] + outer - ov : midY;
      const loop = CrossSection.circle(outer, seg * 2).translate([px, py]);
      const hl = CrossSection.circle(hole, seg * 2).translate([px, py]);
      shape = CrossSection.union([shape, loop]).subtract(hl);
    }
    top = Math.max(0.2, b.thickness);
    solids.push(await tagged(keep(Manifold.extrude(shape, top)), b.color));
  }
  // letters sink 0.4 mm into the base so they fuse with it
  const sink = b.kind === 'none' ? 0 : Math.min(0.4, top * 0.5);
  // letters of the same height and colour are merged in 2D first: touching or overlapping script letters then
  // become one clean outline instead of solids that only meet along an edge or at a point
  const groups = new Map<string, { cs: CS[]; letter: NameLetterArg }>();
  for (const { cs, letter } of secs) {
    const key = `${letter.height}|${letter.color}`;
    const g = groups.get(key);
    if (g) g.cs.push(cs); else groups.set(key, { cs: [cs], letter });
  }
  for (const { cs, letter } of groups.values()) {
    const merged = cs.length > 1 ? CrossSection.union(cs) : cs[0]!;
    const m = keep(Manifold.extrude(merged, letter.height + sink)).translate([0, 0, top - sink]);
    solids.push(await tagged(keep(m), letter.color));
  }
  // a flat foot under the text: joins the letters and gives the standing sign a straight edge to rest on
  if (a.stand && (a.foot ?? 0) > 0.01) {
    const baseline = a.baseline ?? 0;
    const y0 = Math.min(bb.min[1], baseline);
    const y1 = Math.max(baseline + a.foot!, y0 + 0.4);
    const depth = Math.max(top + Math.max(...secs.map((x) => x.letter.height)), 0.4);
    const foot = CrossSection.square([w, y1 - y0]).translate([bb.min[0], y0]);
    solids.push(await tagged(keep(Manifold.extrude(foot, depth)), a.footColor ?? (b.kind === 'none' ? secs[0]!.letter.color : b.color)));
  }
  let solid = keep(Manifold.union(solids));
  if (a.stand) {
    // text plane XY -> XZ (up stays up), the letter faces look toward the viewer; rest it on z = 0, centred on x / y
    solid = keep(solid.rotate([90, 0, 0]));
    const sb = solid.boundingBox();
    solid = keep(solid.translate([-(sb.min[0] + sb.max[0]) / 2, -(sb.min[1] + sb.max[1]) / 2, -sb.min[2]]));
  }
  const mesh: KernelMesh = fromManifold(solid, (id) => id);
  return { mesh, size: [solid.boundingBox().max[0] - solid.boundingBox().min[0], solid.boundingBox().max[1] - solid.boundingBox().min[1]] };
}) as never);
