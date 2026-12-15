// Hole milling, thread milling and picture engraving.
import { orderNearest } from './geom2d';
import type { Ctx, PathBuilder } from './ops';
import type { Hole, Op, Tool } from '../types';

function holesFor(ctx: Ctx, op: Op, tool: Tool, warnings: string[]): Hole[] {
  const auto = op.dMin <= 0 && op.dMax <= 0;
  const list = ctx.holes.filter((h) => (auto ? h.d > tool.diameter + 0.05 : h.d >= op.dMin - 1e-6 && h.d <= op.dMax + 1e-6));
  const fit = list.filter((h) => h.d > tool.diameter + 0.05);
  if (fit.length < list.length) warnings.push(`${list.length - fit.length} hole${list.length - fit.length === 1 ? ' is' : 's are'} too small for this tool and left out.`);
  if (!fit.length) warnings.push('No holes that this tool fits into.');
  return orderNearest(fit, (h) => [h.x, h.y], ctx.stock.min[0], ctx.stock.min[1]);
}

/** Helix around a hole from z0 to z1 (either direction), one point every few degrees. */
export function helix(pb: PathBuilder, x: number, y: number, r: number, z0: number, z1: number, pitch: number, ccw: boolean) {
  const turns = Math.abs(z1 - z0) / Math.max(1e-3, pitch);
  const per = Math.max(24, Math.min(180, Math.ceil((2 * Math.PI * r) / 0.4)));
  const n = Math.max(1, Math.ceil(turns * per));
  for (let i = 1; i <= n; i++) { const t = i / n, a = (ccw ? 1 : -1) * 2 * Math.PI * turns * t; pb.feed(x + r * Math.cos(a), y + r * Math.sin(a), z0 + (z1 - z0) * t); }
  return (ccw ? 1 : -1) * 2 * Math.PI * turns;
}

/** Mills holes wider than the cutter: a helix down, then wider and wider. */
export function bore(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const D = tool.diameter, ccw = op.direction === 'climb';
  for (const h of holesFor(ctx, op, tool, warnings)) {
    const top = op.topZ ?? Math.max(h.top, ctx.stock.max[2]);
    const bottom = (op.bottomZ ?? (h.through ? h.bottom - op.breakthrough : h.bottom)) + (h.through ? 0 : op.leaveAxial);
    const end = (h.d - D) / 2 - op.leaveRadial;
    if (end <= 0.01 || bottom >= top) continue;
    // the first helix is narrower than the cutter, so that no pillar stays in the middle
    const radii = [Math.min(end, D * 0.45)];
    while (radii[radii.length - 1]! < end - 1e-6) radii.push(Math.min(end, radii[radii.length - 1]! + Math.max(0.05, Math.min(D * 0.9, op.stepover))));
    radii.forEach((r, i) => {
      const pitch = Math.min(Math.max(0.05, op.stepdown), Math.tan((Math.max(0.5, Math.min(45, op.rampAngle)) * Math.PI) / 180) * 2 * Math.PI * r);
      const from = top + 0.2;
      // later rings start in the hole the ring before has opened
      const prev = i ? radii[i - 1]! : 0;
      pb.approach(h.x + prev, h.y, i ? Math.min(pb.retractZ, from + 0.5) : pb.retractZ);
      pb.feed(h.x + r, h.y, from);
      const a = helix(pb, h.x, h.y, r, from, bottom, pitch, ccw);
      const n = Math.max(24, Math.min(180, Math.ceil((2 * Math.PI * r) / 0.4)));
      for (let k = 1; k <= n; k++) { const t = a + ((ccw ? 1 : -1) * 2 * Math.PI * k) / n; pb.feed(h.x + r * Math.cos(t), h.y + r * Math.sin(t), bottom); }
      pb.feed(h.x, h.y, bottom);
      pb.up();
    });
  }
}

/** Inside threads with a single-point thread mill: one helix per pass, from the bottom up. */
export function thread(ctx: Ctx, op: Op, tool: Tool, pb: PathBuilder, warnings: string[]) {
  const { major, pitch, left, passes } = op.thread;
  if (!(pitch > 0.1) || !(major > tool.diameter)) throw new Error('Check the thread: its diameter must be larger than the tool, and the pitch above 0.1 mm.');
  const minor = major - 1.0825 * pitch;
  const rows = ctx.holes.filter((h) => (op.dMin > 0 || op.dMax > 0 ? h.d >= op.dMin - 1e-6 && h.d <= op.dMax + 1e-6 : Math.abs(h.d - minor) <= Math.max(0.25, pitch * 0.35)));
  if (!rows.length) { warnings.push(`No holes of about Ø${minor.toFixed(2)} mm for this thread.`); return; }
  const list = orderNearest(rows, (h) => [h.x, h.y], ctx.stock.min[0], ctx.stock.min[1]);
  for (const h of list) {
    if (h.d <= tool.diameter + 0.1) { warnings.push(`A Ø${h.d.toFixed(2)} hole is too small for the Ø${tool.diameter} tool.`); continue; }
    if (h.d < minor - 0.05) warnings.push(`The Ø${h.d.toFixed(2)} hole is smaller than the Ø${minor.toFixed(2)} core: too much material for the thread mill.`);
    const top = (op.topZ ?? h.top) + pitch * 0.5;
    const bottom = Math.max(op.bottomZ ?? h.bottom + (h.through ? -pitch * 0.5 : pitch * 0.5), h.through ? -Infinity : h.bottom + 0.1);
    if (bottom >= top) continue;
    const r0 = (h.d - tool.diameter) / 2, r1 = (major - tool.diameter) / 2;
    const n = Math.max(1, Math.min(20, Math.round(passes)));
    pb.approach(h.x, h.y, pb.retractZ);
    for (let p = 1; p <= n; p++) {
      // the same chip area on every pass: deep first, thin last
      const r = r0 + (r1 - r0) * Math.sqrt(p / n);
      pb.rapid(h.x, h.y, bottom);
      pb.feed(h.x + r, h.y, bottom);
      // upward and counter-clockwise makes a right-hand thread (and climb milling)
      const a = helix(pb, h.x, h.y, r, bottom, top, pitch, !left);
      pb.feed(h.x + r0 * 0.5 * Math.cos(a), h.y + r0 * 0.5 * Math.sin(a), top);
      pb.feed(h.x, h.y, top);
    }
    pb.up();
  }
}

/** A picture burnt line by line with changing laser power. */
export function raster(ctx: Ctx, op: Op, pb: PathBuilder, warnings: string[]) {
  const im = op.image, R = op.raster;
  if (!im || !ctx.pixels || ctx.pixels.length !== im.w * im.h) { warnings.push('Choose a picture.'); return; }
  const W = R.width, H = (W * im.h) / im.w;
  const d = 1 / Math.max(0.5, Math.min(40, R.lines));
  const nx = Math.max(1, Math.round(W / d)), ny = Math.max(1, Math.round(H / d));
  if (nx * ny > 4_000_000) throw new Error('This picture needs too many points. Use fewer lines per mm or a smaller size.');
  const x0 = (ctx.mesh.min[0] + ctx.mesh.max[0]) / 2 + op.text.x - W / 2, y0 = (ctx.mesh.min[1] + ctx.mesh.max[1]) / 2 + op.text.y - H / 2;
  const z = (op.topZ ?? ctx.mesh.max[2]) + op.cutZ;
  // how dark each dot is, 0…1
  const dark = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = ctx.pixels[Math.min(im.h - 1, Math.floor(((ny - 1 - j + 0.5) * im.h) / ny)) * im.w + Math.min(im.w - 1, Math.floor(((i + 0.5) * im.w) / nx))]! / 255;
    dark[j * nx + i] = R.invert ? v : 1 - v;
  }
  if (R.mode === 'dither') for (let j = ny - 1; j >= 0; j--) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, v = dark[k]!, q = v >= 0.5 ? 1 : 0, e = v - q;
    dark[k] = q;
    if (i + 1 < nx) dark[k + 1]! += (e * 7) / 16;
    if (j > 0) { if (i > 0) dark[k - nx - 1]! += (e * 3) / 16; dark[k - nx]! += (e * 5) / 16; if (i + 1 < nx) dark[k - nx + 1]! += e / 16; }
  }
  const lo = Math.max(0, Math.min(100, R.min)), hi = Math.max(lo, Math.min(100, op.power));
  const pw = (v: number) => (v < 0.02 ? 0 : Math.max(1, Math.round(lo + (hi - lo) * Math.min(1, v))));
  let dir = 1;
  for (let j = 0; j < ny; j++) {
    const row = Array.from({ length: nx }, (_, i) => pw(dark[j * nx + i]!));
    let a = row.findIndex((v) => v > 0);
    if (a < 0) continue;
    let b = nx - 1;
    while (row[b] === 0) b--;
    const y = y0 + (j + 0.5) * d * (H / (ny * d)), sx = W / nx;
    const order: Array<[number, number, number]> = [];
    for (let i = a; i <= b;) { let e = i; while (e + 1 <= b && row[e + 1] === row[i]) e++; order.push([x0 + i * sx, x0 + (e + 1) * sx, row[i]!]); i = e + 1; }
    if (dir < 0) { order.reverse(); for (const o of order) [o[0], o[1]] = [o[1], o[0]]; }
    const start = order[0]![0] - dir * R.overscan;
    if (!pb.started) pb.approach(start, y, z); else pb.rapid(start, y, z);
    // the head reaches its speed before the first dot, with the beam off
    if (R.overscan > 0) pb.feed(order[0]![0], y, z, 0);
    for (const [, e, p] of order) pb.feed(e, y, z, p);
    if (R.overscan > 0) pb.feed(order[order.length - 1]![1] + dir * R.overscan, y, z, 0);
    dir = -dir;
    a = b;
  }
  if (!pb.started) warnings.push('The picture is blank: nothing to burn.');
}
