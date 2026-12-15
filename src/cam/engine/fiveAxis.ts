// Simultaneous 5-axis finishing with a ball end mill: the tool leans with the surface (up to a limit), so steep walls
// are cut with the side of the ball and short tools reach further. Machine angles for a table-on-table (A tilt, C
// turntable) machine are worked out in the post.
import { Ray, Vector3 } from 'three';
import { cutterOf, type DropMesh } from './dropcutter';
import type { Ctx } from './ops';
import type { Op, OpResult, Tool } from '../types';
import { FEED, RAPID } from '../types';

type V = [number, number, number];

/** Tool axis (unit, pointing from the tip up the tool) for a surface normal, leaning at most `maxTilt` degrees from +Z. */
export function leanAxis(n: V, maxTilt: number): V {
  const l = Math.hypot(...n) || 1, z = n[2] / l, tilt = Math.acos(Math.max(-1, Math.min(1, z))), lim = (Math.max(0, Math.min(89, maxTilt)) * Math.PI) / 180;
  // nearly flat ground is cut upright (a dead zone of 5°), so the turntable does not spin round over a hill top
  const lean = Math.min(lim, Math.max(0, tilt - (5 * Math.PI) / 180)), h = Math.hypot(n[0], n[1]);
  if (lean <= 0 || h < 1e-12) return [0, 0, 1];
  return [(n[0] / h) * Math.sin(lean), (n[1] / h) * Math.sin(lean), Math.cos(lean)];
}

/** Table angles that turn the tool axis `d` (in the part) onto the machine's +Z: C about Z first, then A about X. */
export function tableAngles(d: V): { A: number; C: number } {
  const r = Math.hypot(d[0], d[1]);
  return { C: r < 1e-9 ? NaN : (Math.atan2(d[0], d[1]) * 180) / Math.PI, A: (Math.atan2(r, d[2]) * 180) / Math.PI };
}
/** A point of the part where the table stands at A, C (both degrees), about the point `o` where the axes cross. */
export function onTable(p: V, A: number, C: number, o: V): V {
  const c = (C * Math.PI) / 180, a = (A * Math.PI) / 180;
  const x = p[0] - o[0], y = p[1] - o[1], z = p[2] - o[2];
  const x1 = x * Math.cos(c) - y * Math.sin(c), y1 = x * Math.sin(c) + y * Math.cos(c);
  return [o[0] + x1, o[1] + y1 * Math.cos(a) - z * Math.sin(a), o[2] + y1 * Math.sin(a) + z * Math.cos(a)];
}

function normalAt(mesh: DropMesh, x: number, y: number, top: number): { p: V; n: V } | null {
  const ray = new Ray(new Vector3(x, y, top + 1), new Vector3(0, 0, -1));
  const h = mesh.bvh.raycastFirst(ray, 2 as never);
  if (!h || !h.face) return null;
  const n = h.face.normal.clone();
  if (n.z < 0) n.negate();
  return { p: [h.point.x, h.point.y, h.point.z], n: [n.x, n.y, n.z] };
}

export function fiveAxis(ctx: Ctx, op: Op, tool: Tool, warnings: string[]): OpResult & { axis: Float32Array } {
  if (tool.type !== 'ball') throw new Error('5-axis finishing needs a ball end mill.');
  if (!ctx.setup.rotary.on || !ctx.setup.rotary.five) throw new Error('Switch on 5 axes (Rotary axis > 5 axes) first.');
  const c = cutterOf(tool), R = c.R, m = ctx.mesh;
  const step = Math.max(0.02, op.stepover), ds = Math.max(0.05, op.sampleStep), lim = op.tilt ?? 30;
  const a = (op.angle * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const cx = (m.min[0] + m.max[0]) / 2, cy = (m.min[1] + m.max[1]) / 2, half = Math.hypot(m.max[0] - m.min[0], m.max[1] - m.min[1]) / 2 + R;
  const pts: number[] = [], kind: number[] = [], axis: number[] = [];
  const clear = Math.max(2, ctx.setup.retract);
  const safe = (p: V, d: V): V => [p[0] + d[0] * clear * 3, p[1] + d[1] * clear * 3, p[2] + d[2] * clear * 3];
  let gouges = 0, leaned = 0, n = 0, rows = 0, dodged = 0, clashes = 0;
  const limR = (Math.max(0, Math.min(89, lim)) * Math.PI) / 180;
  // shank (tool radius, above the flutes) and holder (40 mm long) along the axis from the ball centre
  const Rh = Math.max(R, tool.holderDiameter / 2), stick = Math.max(tool.stickout, tool.fluteLength + 1);
  const probes: Array<[number, number]> = [];
  for (let t = Math.max(tool.fluteLength, R * 2); t < stick; t += Math.max(0.5, R / 2)) probes.push([t - R, R * 0.98]);
  for (let t = stick; t <= stick + 40; t += Math.max(1, Rh / 2)) probes.push([t - R, Rh]);
  const hits = (c: V, d: V) => probes.some(([t, r]) => m.distance(c[0] + d[0] * t, c[1] + d[1] * t, c[2] + d[2] * t, r) < r);
  const push = (k: number, p: V, d: V) => { pts.push(...p); kind.push(k); axis.push(...d); };
  for (let v = -half, row = 0; v <= half; v += step, row++) {
    const line: Array<{ c: V; d: V; tip: V; n: V }> = [];
    for (let u = -half; u <= half; u += ds) {
      const x = cx + u * ca - v * sa, y = cy + u * sa + v * ca;
      const s = normalAt(m, x, y, m.max[2]);
      if (!s) { if (line.length) break; continue; }
      let d = leanAxis(s.n, lim);
      // ball centre one radius off the surface along the normal; the tip is one radius back along the tool
      let centre: V = [s.p[0] + s.n[0] * R, s.p[1] + s.n[1] * R, s.p[2] + s.n[2] * R];
      // a neighbouring part of the surface may come closer than the radius: then the tool stands upright (drop-cutter)
      if (m.distance(centre[0], centre[1], centre[2], R * 1.01) < R * 0.995) {
        const z = m.drop(c, centre[0], centre[1], -Infinity);
        centre = [centre[0], centre[1], z + R]; d = [0, 0, 1];
        if (m.distance(centre[0], centre[1], centre[2], R * 1.01) < R * 0.98) gouges++;
      }
      if (d[2] < 0.9999) leaned++;
      n++;
      line.push({ c: centre, d, tip: centre, n: s.n });
    }
    if (line.length < 2) continue;
    if (row % 2) line.reverse();
    // smooth the lean along the row so the table does not jump
    for (let k = 1; k < line.length - 1; k++) { const p = line[k - 1]!.d, q = line[k]!.d, r = line[k + 1]!.d; const s: V = [p[0] + 2 * q[0] + r[0], p[1] + 2 * q[1] + r[1], p[2] + 2 * q[2] + r[2]], l = Math.hypot(...s); line[k]!.d = [s[0] / l, s[1] / l, s[2] / l]; }
    // the ball centre stays where it was found (a ball cuts the same whichever way the tool leans): if the shank or
    // holder would touch the part, lean another way
    for (const q of line) {
      if (hits(q.c, q.d)) {
        const n = q.n, h = Math.hypot(n[0], n[1]), full: V = h > 1e-9 ? [(n[0] / h) * Math.sin(limR), (n[1] / h) * Math.sin(limR), Math.cos(limR)] : [0, 0, 1];
        const alt = ([[0, 0, 1], full] as V[]).find((d) => !hits(q.c, d));
        if (alt) { q.d = alt; dodged++; } else clashes++;
      }
      q.tip = [q.c[0] - q.d[0] * R, q.c[1] - q.d[1] * R, q.c[2] - q.d[2] * R];
    }
    const first = line[0]!, last = line[line.length - 1]!;
    push(RAPID, safe(first.tip, first.d), first.d);
    for (const q of line) push(FEED, q.tip, q.d);
    push(FEED, safe(last.tip, last.d), last.d);
    rows++;
  }
  if (!rows) warnings.push('The tool never touches the part.');
  if (dodged) warnings.push(`${dodged} points lean another way so the shank or holder clears the part.`);
  if (clashes) warnings.push(`HOLDER COLLISION: at ${clashes} points the shank or holder touches the part whichever way the tool leans. Use a longer tool or holder.`);
  if (gouges) warnings.push(`${gouges} places come closer to the part than the ball allows: check them.`);
  warnings.push(`${n ? Math.round((100 * leaned) / n) : 0} % of the points lean the tool (at most ${lim}°).`);
  let feedLen = 0, rapidLen = 0;
  for (let i = 1; i < kind.length; i++) { const d = Math.hypot(pts[i * 3]! - pts[i * 3 - 3]!, pts[i * 3 + 1]! - pts[i * 3 - 2]!, pts[i * 3 + 2]! - pts[i * 3 - 1]!); if (kind[i] === RAPID) rapidLen += d; else feedLen += d; }
  return { opId: op.id, pts: Float32Array.from(pts), kind: Uint8Array.from(kind), axis: Float32Array.from(axis), warnings, feedLen, rapidLen, ms: 0 };
}
