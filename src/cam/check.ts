// Looks through a whole job for things that break tools, clamps or machines, before G-code is saved.
import { DropMesh } from './engine/dropcutter';
import { buildProgram, simulateTo, StockSim } from './engine/sim';
import { CylSim } from './engine/rotarySim';
import { tiltPoints, turnedStock } from './engine/ops';
import { RAPID, type CamDoc, type Machine, type Op, type OpResult, type StockInfo, type Tool } from './types';

export interface CheckItem { level: 'error' | 'warn'; text: string; op?: string }
export interface CheckInput { doc: CamDoc; machine: Machine; stock: StockInfo; ops: Op[]; results: Record<string, OpResult>; positions: Float32Array; res?: number }

export const isBeam = (t: Pick<Tool, 'type'>) => t.type === 'laser' || t.type === 'plasma' || t.type === 'knife';
export const turned = (doc: CamDoc, op: Op) => op.type === 'multiaxis' || (doc.setup.rotary.on && (!!op.index || (!!doc.setup.rotary.five && !!op.index2))) || !!op.wrap;
/** Operations the height-map simulation can show. */
export const canSimulate = (doc: CamDoc, op: Op, tool: Tool) => !isBeam(tool) && op.type !== 'thread' && op.type !== 'tap' && op.type !== 'multiaxis' && (!turned(doc, op) || (!doc.setup.rotary.five && (op.type === 'rotary' || !op.wrap)));

/** Clamps in world coordinates. */
export const fixtureBoxes = (doc: CamDoc, stock: StockInfo) => doc.setup.fixtures.map((f) => ({ name: f.name, x0: stock.min[0] + f.x, y0: stock.min[1] + f.y, x1: stock.min[0] + f.x + f.w, y1: stock.min[1] + f.y + f.d, top: stock.min[2] + f.h }));

export function checkJob(c: CheckInput): CheckItem[] {
  const out: CheckItem[] = [];
  const E = (text: string, op?: Op) => out.push({ level: 'error', text, op: op?.name }), W = (text: string, op?: Op) => out.push({ level: 'warn', text, op: op?.name });
  const { doc, machine: m, stock, results } = c;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const fixtures = fixtureBoxes(doc, stock);
  const used = new Map<number, Tool>();
  const sim: Array<{ id: string; tool: Tool; r: OpResult; op: Op }> = [];
  let written = 0;
  for (const op of c.ops) {
    const r = results[op.id], tool = doc.tools.find((t) => t.id === op.toolId);
    if (!tool) { E('No tool is chosen.', op); continue; }
    if (!r) { E('The toolpath is not ready yet.', op); continue; }
    if (r.error) { E(r.error, op); continue; }
    if (!r.kind.length) { W(`Nothing to cut. ${r.warnings.join(' ')}`, op); continue; }
    written++;
    for (const w of r.warnings) if (!w.startsWith('Line width')) W(w, op);
    if (r.pts.some((v) => !Number.isFinite(v))) { E('The path contains invalid positions.', op); continue; }
    const other = used.get(tool.number);
    if (other && other.id !== tool.id) E(`"${tool.name}" and "${other.name}" have the same number T${tool.number}. Give one another number.`, op);
    used.set(tool.number, tool);
    if (!(tool.feed > 0) || !(tool.plunge > 0)) E('The feed or plunge speed is 0.', op);
    if (!isBeam(tool)) {
      if (!(Math.min(tool.rpm, m.maxRpm) > 0)) E('The spindle speed is 0.', op);
      if (tool.rpm > m.maxRpm) W(`${tool.rpm} rpm is more than the machine can do. ${m.maxRpm} rpm will be written.`, op);
      if (m.post === 'marlin') W('Marlin: check that your firmware controls a spindle with M3 and waits at M0.', op);
    }
    if (tool.feed > m.maxFeed) W(`The feed ${tool.feed} is limited to the machine's ${m.maxFeed} mm/min.`, op);
    const isTurned = turned(doc, op);
    if (isTurned && m.post === 'marlin') E('Marlin cannot turn a rotary axis with this output. Choose another machine type.', op);
    if (isTurned && m.post === 'grbl') W('Plain GRBL has no A axis. This needs grblHAL or FluidNC with a 4th axis.', op);
    if (op.wrap && op.type !== 'rotary') {
      let a = Infinity, b = -Infinity;
      for (let i = 1; i < r.pts.length; i += 3) { a = Math.min(a, r.pts[i]!); b = Math.max(b, r.pts[i]!); }
      const R = c.positions.reduce((t, v, i) => (i % 3 === 2 && v > t ? v : t), -Infinity) - stock.origin[2];
      if (b - a > 2 * Math.PI * R + 0.01) W(`The drawing is ${(b - a).toFixed(1)} mm high, but the part is only ${(2 * Math.PI * R).toFixed(1)} mm around: it overlaps itself.`, op);
    }
    if (op.type === 'raster' && (tool.type !== 'laser' || op.mode !== 'laser')) E('Pictures need a laser tool.', op);
    const oy = stock.origin;
    for (let i = 0; i < r.kind.length; i++) for (let k = 0; k < 3; k++) { if (op.wrap && k === 1) continue; const v = r.pts[i * 3 + k]! - oy[k]!; if (v < lo[k]!) lo[k] = v; if (v > hi[k]!) hi[k] = v; }
    if (canSimulate(doc, op, tool)) sim.push({ id: op.id, tool, r, op });
    else if (op.type === 'thread' || op.type === 'tap') W('Threads are checked by calculation, but not shown in the simulation.', op);
    else if (op.type === 'multiaxis') W('5-axis moves are checked against the part by the path itself (ball distance), not shown in the stock simulation. Check reach and holder clearance on your machine.', op);
    else if (isTurned && !isBeam(tool)) W(op.wrap ? 'Wrapped engraving is not simulated.' : 'Work with five axes is not simulated: only cuts into the part are checked.', op);
    if (isTurned) W('The chuck, the tailstock and the table are not known here: check that the tool clears them.', op);
    if (op.type === 'tap' && m.post !== 'fanuc' && m.post !== 'linuxcnc') E('This controller cannot tap. Use thread milling, or another machine.', op);
    if (op.type === 'tap') W('Tapping needs a spindle with an encoder (rigid tapping) or a floating tap holder.', op);
    if (doc.setup.rotary.five && isTurned && (m.post === 'grbl' || m.post === 'marlin')) E('Five axes need a LinuxCNC or Fanuc-style machine.', op);
    // clamps
    if (fixtures.length && !isTurned) {
      const R = isBeam(tool) ? 0 : tool.diameter / 2, hr = Math.max(R, tool.holderDiameter / 2), stick = Math.max(tool.stickout, tool.fluteLength);
      let hit = '';
      for (let i = 1; i < r.kind.length && !hit; i++) {
        const a = i * 3 - 3, b = i * 3;
        const n = Math.max(1, Math.ceil(Math.hypot(r.pts[b]! - r.pts[a]!, r.pts[b + 1]! - r.pts[a + 1]!, r.pts[b + 2]! - r.pts[a + 2]!) / 1));
        for (let s = 0; s <= n && !hit; s++) {
          const x = r.pts[a]! + ((r.pts[b]! - r.pts[a]!) * s) / n, y = r.pts[a + 1]! + ((r.pts[b + 1]! - r.pts[a + 1]!) * s) / n, z = r.pts[a + 2]! + ((r.pts[b + 2]! - r.pts[a + 2]!) * s) / n;
          for (const f of fixtures) {
            const d = Math.hypot(Math.max(f.x0 - x, 0, x - f.x1), Math.max(f.y0 - y, 0, y - f.y1));
            if (z < f.top && d <= R + 1e-9) hit = `The ${r.kind[i] === RAPID ? 'rapid move' : 'tool'} hits the clamp "${f.name}" at X${(x - oy[0]).toFixed(1)} Y${(y - oy[1]).toFixed(1)} Z${(z - oy[2]).toFixed(1)}.`;
            else if (!isBeam(tool) && z + stick < f.top && d < hr) hit = `The tool holder hits the clamp "${f.name}" at X${(x - oy[0]).toFixed(1)} Y${(y - oy[1]).toFixed(1)}.`;
          }
        }
      }
      if (hit) E(hit, op);
    }
  }
  if (!written) E('There is no toolpath to write.');
  else {
    // the program's size against the machine (the position on the table is not known here)
    ['X', 'Y', 'Z'].forEach((n, k) => { const span = hi[k]! - lo[k]!; if (span > m.travel[k]!) E(`The job needs ${span.toFixed(0)} mm in ${n}, but the machine travels ${m.travel[k]} mm.`); });
    const below = stock.min[2] - stock.origin[2] - lo[2]!;
    if (below > 3 && !doc.setup.rotary.on) W(`The tool goes ${below.toFixed(1)} mm below the stock. Check what is under it.`);
  }
  if (sim.length && stock.kind) {
    const rot = doc.setup.rotary;
    const s = rot.on && !rot.five ? new CylSim(stock, doc.setup.stock.kind === 'cylinder', c.res ?? 0.5) : new StockSim(stock, c.res ?? 0.5);
    s.setModel(new DropMesh(c.positions));
    const p = buildProgram(sim.map(({ id, tool, r, op }) => ({ id, tool, r, deg: op.index })), m.rapidXY, m.rapidZ, m.maxFeed);
    simulateTo(s, p, 0, { i: p.kind.length - 1, f: 0 });
    const name = (id?: string) => c.ops.find((o) => o.id === id);
    const at = (kind: string) => name(s.events.find((e) => e.kind === kind)?.op);
    if (s.counts.rapid) E(`A fast (rapid) move goes through material (${s.counts.rapid} places).`, at('rapid'));
    if (s.counts.holder) E(`The tool holder hits material (${s.counts.holder} places). Use a longer stick-out.`, at('holder'));
    if (s.counts.shank) E(`The shank above the cutting edges rubs on material (${s.counts.shank} places).`, at('shank'));
    const g = s.gouges(0.1);
    if (g.cells) E(`The part is cut up to ${g.worst.toFixed(2)} mm too deep near X${((g.at?.[0] ?? 0) - stock.origin[0]).toFixed(1)} Y${((g.at?.[1] ?? 0) - stock.origin[1]).toFixed(1)}.`);
  }
  // five axes: every tilted operation alone, against the part as it stands then
  if (doc.setup.rotary.on && doc.setup.rotary.five) for (const op of c.ops) {
    const r = results[op.id], tool = doc.tools.find((t) => t.id === op.toolId);
    if (!r || r.error || !r.kind.length || !tool || isBeam(tool) || !turned(doc, op) || op.wrap || op.type === 'thread' || op.type === 'tap') continue;
    if (op.type === 'multiaxis') {
      // leaning ball: the distance from each ball centre to the part must not be less than the radius
      if (!r.axis) continue;
      const mesh = new DropMesh(c.positions), R = tool.diameter / 2;
      let worst = 0;
      for (let i = 0; i < r.kind.length; i++) {
        if (r.kind[i] === RAPID) continue;
        const cx = r.pts[i * 3]! + r.axis[i * 3]! * R, cy = r.pts[i * 3 + 1]! + r.axis[i * 3 + 1]! * R, cz = r.pts[i * 3 + 2]! + r.axis[i * 3 + 2]! * R;
        worst = Math.max(worst, R - mesh.distance(cx, cy, cz, R + 1));
      }
      if (worst > 0.1) E(`The ball cuts up to ${worst.toFixed(2)} mm into the part.`, op);
      continue;
    }
    const s = new StockSim(turnedStock(stock, doc.setup, op.index, op.index2), c.res ?? 0.5);
    s.setModel(new DropMesh(tiltPoints(c.positions, op.index, op.index2, stock.origin)));
    const p = buildProgram([{ id: op.id, tool, r }], m.rapidXY, m.rapidZ, m.maxFeed);
    simulateTo(s, p, 0, { i: p.kind.length - 1, f: 0 });
    const g = s.gouges(0.1);
    if (g.cells) E(`The part is cut up to ${g.worst.toFixed(2)} mm too deep.`, op);
  }
  return out;
}
