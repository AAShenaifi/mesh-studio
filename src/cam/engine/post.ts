// Post-processors (GRBL, Mach3/LinuxCNC, Marlin, Fanuc-style), machining-time estimate and
// SVG / DXF export of 2D cut paths. Coordinates are written relative to the work origin.
import { arcFrom } from './arcs';
import { swing } from './ops';
import { onTable, tableAngles } from './fiveAxis';
import { PLUNGE, RAPID, type CamDoc, type Machine, type Op, type OpResult, type StockInfo, type Tool } from '../types';

export interface PostJob {
  doc: CamDoc;
  machine: Machine;
  stock: StockInfo;
  /** Operations to write, in order (already filtered to enabled ones). */
  ops: Op[];
  results: Record<string, OpResult>;
  name: string;
}

/** Controls of any age only read plain ASCII comments. */
const ascii = (s: string) => s.replace(/Ø/g, 'D').replace(/[—–]/g, '-').replace(/×/g, 'x').replace(/°/g, 'deg').replace(/[^\x20-\x7e]/g, '?');

const f3 = (v: number) => {
  const s = (Math.round(v * 1000) / 1000).toFixed(3).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};

export function toolOf(doc: CamDoc, op: Op): Tool | undefined {
  return doc.tools.find((t) => t.id === op.toolId);
}

/** Time in seconds for one operation's path (rapids at machine rates, feeds capped at the machine maximum). */
export function opTime(r: OpResult, tool: Tool, m: Machine): number {
  let t = 0;
  const feed = Math.max(1, Math.min(tool.feed, m.maxFeed)), plunge = Math.max(1, Math.min(tool.plunge, m.maxFeed));
  for (let i = 1; i < r.kind.length; i++) {
    const dx = r.pts[i * 3]! - r.pts[i * 3 - 3]!, dy = r.pts[i * 3 + 1]! - r.pts[i * 3 - 2]!, dz = r.pts[i * 3 + 2]! - r.pts[i * 3 - 1]!;
    const k = r.kind[i]!;
    if (k === RAPID) t += Math.max(Math.hypot(dx, dy) / m.rapidXY, Math.abs(dz) / m.rapidZ) * 60;
    else t += (Math.hypot(dx, dy, dz) / (k === PLUNGE ? plunge : feed)) * 60;
    if (r.dwell) t += r.dwell[i] ?? 0;
  }
  if (r.dwell) t += r.dwell[0] ?? 0;
  return t;
}

/** Per-operation and total time, including tool changes between operations. */
export function jobTime(doc: CamDoc, m: Machine, ops: Op[], results: Record<string, OpResult>) {
  const per: Record<string, number> = {};
  let prevTool = '';
  let total = 0;
  for (const op of ops) {
    const r = results[op.id];
    const tool = toolOf(doc, op);
    if (!r || !tool) continue;
    let t = opTime(r, tool, m);
    if (tool.id !== prevTool && prevTool !== '' && !['laser', 'plasma'].includes(tool.type)) t += m.toolChange;
    prevTool = tool.id;
    per[op.id] = t;
    total += t;
  }
  return { per, total };
}

export const fmtTime = (s: number) => {
  const h = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = Math.round(s % 60);
  return h ? `${h}h ${String(mm).padStart(2, '0')}m` : mm ? `${mm}m ${String(ss).padStart(2, '0')}s` : `${ss}s`;
};

/** Height of the round surface a wrapped path lies on (its cutting height without the depth). */
const surfaceOf = (r: OpResult, op: Op): number => {
  let z = Infinity;
  for (let i = 0; i < r.kind.length; i++) if (r.kind[i] !== RAPID && r.pts[i * 3 + 2]! < z) z = r.pts[i * 3 + 2]!;
  return op.type === 'engrave' ? z + op.depth : z - op.cutZ;
};

class Writer {
  lines: string[] = [];
  n = 10;
  constructor(readonly numbered: boolean) {}
  push(s: string) {
    if (this.numbered && s && !s.startsWith('%') && !s.startsWith('O')) { this.lines.push(`N${this.n} ${s}`); this.n += 10; }
    else this.lines.push(s);
  }
}

const comment = (post: Machine['post'], s: string) => (post === 'marlin' ? `; ${ascii(s)}` : `(${ascii(s).replace(/[()]/g, '')})`);

/** Writes the G-code program. */
export function postProcess(job: PostJob): string {
  const { doc, machine: m, stock, ops, results } = job;
  const P = m.post;
  const w = new Writer(P === 'fanuc');
  const C = (s: string) => w.push(comment(P, s));
  const [ox, oy, oz] = stock.origin;
  // Fanuc controls read "X10" as 0.010 mm unless a setting says otherwise: always write the decimal point
  const n3 = (v: number) => { const t = f3(v); return P === 'fanuc' && !t.includes('.') ? `${t}.` : t; };
  const X = (v: number) => n3(v - ox), Y = (v: number) => n3(v - oy), Z = (v: number) => n3(v - oz);
  const rotary = doc.setup.rotary.on;
  const A = (deg: number) => n3(m.reverseA ? -deg : deg);
  for (const op of ops) for (const v of results[op.id]?.pts ?? []) if (!Number.isFinite(v)) throw new Error(`${op.name} contains invalid positions. Nothing was written.`);
  const canned = P === 'linuxcnc' || P === 'fanuc';
  const toolChanger = P === 'linuxcnc' || P === 'fanuc';
  // ---- header
  if (P === 'fanuc' || P === 'linuxcnc') w.push('%');
  if (P === 'fanuc') w.push(`O${String(doc.setup.program).padStart(4, '0')} (${ascii(job.name.toUpperCase()).replace(/[()]/g, '').slice(0, 24)})`);
  C(`${job.name} — Mesh Studio CAM, ${m.name}`);
  C(`Stock ${f3(stock.max[0] - stock.min[0])} x ${f3(stock.max[1] - stock.min[1])} x ${f3(stock.max[2] - stock.min[2])} mm, origin ${doc.setup.origin}`);
  for (const t of doc.tools.filter((t) => ops.some((o) => o.toolId === t.id))) C(`T${t.number} ${t.name} D${f3(t.diameter)}`);
  w.push(P === 'fanuc' ? 'G21 G17 G40 G49 G80 G90' : P === 'linuxcnc' ? 'G21 G17 G40 G49 G80 G90 G94' : P === 'marlin' ? 'G21\nG90' : 'G21 G17 G90 G94');
  if (P === 'fanuc') { w.push('G28 G91 Z0.'); w.push('G90'); }
  if (P !== 'marlin') w.push('G54');
  // a turning part swings out to its corners: that is the safe height then
  const safeZ = (rotary ? stock.origin[2] + swing(stock, doc.setup) : stock.max[2]) + doc.setup.clearance;
  if (rotary) C(`4th axis A along X, Y0 Z0 = middle of rotation, safe Z${f3(safeZ - oz)}`);
  let first = true, lastA = NaN, lastC = NaN;
  const five = rotary && !!doc.setup.rotary.five;
  if (five) C('5 axes (3+2): table C sits on axis A, X0 Y0 Z0 = the point where both axes cross');
  let curTool: Tool | null = null;
  let spindleOn = false;
  let coolant = '';
  for (const op of ops) {
    const r = results[op.id];
    const tool = toolOf(doc, op);
    if (!r || !tool || r.error || r.kind.length === 0) continue;
    const beam = op.type === 'cut2d' || op.type === 'raster';
    const pic = op.type === 'raster';
    const laser = beam && (pic || op.mode === 'laser');
    const plasma = beam && op.mode === 'plasma';
    const knife = beam && op.mode === 'knife';
    w.push('');
    C(`${op.name} (${tool.name})`);
    // ---- tool change
    if (!curTool || curTool.id !== tool.id) {
      if (spindleOn) { w.push(P === 'fanuc' ? 'M05' : 'M5'); spindleOn = false; }
      if (coolant) { w.push(P === 'fanuc' ? 'M09' : 'M9'); coolant = ''; }
      if (curTool || !beam) {
        if (toolChanger) {
          if (P === 'fanuc') { w.push('G91 G28 Z0.'); w.push('G90'); }
          w.push(P === 'fanuc' ? `T${tool.number} M06` : `T${tool.number} M6`);
          w.push(`G43 H${tool.number}`);
          first = true;
        } else if (curTool) {
          // GRBL / Marlin have no tool changer: stop and ask for the tool (M6 written as a comment)
          w.push(`G0 Z${Z(safeZ)}`);
          C(`T${tool.number} M6 — change to ${tool.name}`);
          w.push(P === 'marlin' ? `M0 Insert T${tool.number} ${ascii(tool.name).replace(/[;()]/g, '')}` : 'M0');
          C('set Z zero for the new tool before you continue');
          first = true;
        } else C(`T${tool.number} M6 — load ${tool.name}`);
      }
      curTool = tool;
    }
    const feed = Math.min(tool.feed, m.maxFeed), plungeF = Math.min(tool.plunge, m.maxFeed);
    // ---- spindle / beam
    if (!beam && !spindleOn) {
      const rpm = Math.min(tool.rpm, m.maxRpm);
      w.push(op.type === 'tap' && r.cycles?.[0]?.left ? (P === 'fanuc' ? `S${rpm} M04` : `M4 S${rpm}`) : P === 'fanuc' ? `S${rpm} M03` : `M3 S${rpm}`);
      spindleOn = true;
      const wait = m.spinUp ?? 0;
      if (wait > 0) w.push(P === 'fanuc' ? `G04 P${Math.round(wait * 1000)}` : P === 'marlin' ? `G4 P${Math.round(wait * 1000)}` : `G4 P${f3(wait)}`);
    }
    if (laser && P === 'grbl') { w.push('M4 S0'); spindleOn = true; }
    const want = beam ? '' : op.coolant === 'setup' ? doc.setup.coolant : op.coolant;
    const code = want === 'flood' ? 'M8' : want === 'mist' ? 'M7' : '';
    if (code !== coolant) {
      if (coolant && !code) w.push(P === 'fanuc' ? 'M09' : 'M9');
      if (code) w.push(P === 'fanuc' ? code.replace('M', 'M0') : code);
      coolant = code;
    }
    // ---- up first, then turn, then across: never diagonally from an unknown height
    if (first || rotary) { w.push(`G0 Z${Z(safeZ)}`); first = false; }
    if (P === 'marlin' && (op.wrap || (rotary && (op.index || (five && op.index2))))) throw new Error('Marlin cannot turn a rotary axis with this output. Choose another machine type.');
    const turn = rotary ? (op.wrap ? 0 : op.index) : 0;
    if (rotary && (Number.isNaN(lastA) || Math.abs(turn - lastA) > 1e-9)) { w.push(`G0 A${A(turn)}`); lastA = turn; }
    if (five) { const c = op.wrap ? 0 : op.index2; if (Number.isNaN(lastC) || Math.abs(c - lastC) > 1e-9) { w.push(`G0 C${n3(m.reverseC ? -c : c)}`); lastC = c; } }
    const wrapR = op.wrap ? (r.wrapR ?? (op.topZ ?? surfaceOf(r, op)) - oz) : 0;
    const angle = (y: number) => ((y - oy) / wrapR) * (180 / Math.PI);
    // ---- moves
    let mode = '', lastF = -1;
    let px = NaN, py = NaN, pz = NaN;
    let beamOn = false, picS = 0;
    const S = (pw: number) => Math.round((Math.min(100, pw) / 100) * m.laserMax);
    const move = (i: number) => {
      const x = r.pts[i * 3]!, y = r.pts[i * 3 + 1]!, z = r.pts[i * 3 + 2]!;
      const k = r.kind[i]!;
      const g = k === RAPID ? 'G0' : 'G1';
      const parts: string[] = [];
      if (op.wrap) {
        // around the part: Y becomes A, and each line says how long it takes (G93), because degrees are not mm
        if (Number.isNaN(px)) w.push(`G0 Y${Y(oy)}`);
        const len = Number.isNaN(px) ? 0 : Math.hypot(x - px, r.wrapR ? ((y - py) * Math.max(0.5, Math.max(z, pz) - oz)) / wrapR : y - py, z - pz);
        if (g !== mode) { if (g === 'G1') w.push('G93'); parts.push(g); mode = g; }
        if (Number.isNaN(px) || Math.abs(x - px) > 5e-4) parts.push(`X${X(x)}`);
        if (Number.isNaN(py) || Math.abs(y - py) > 5e-4) parts.push(`A${A(angle(y))}`);
        if (Number.isNaN(pz) || Math.abs(z - pz) > 5e-4) parts.push(`Z${Z(z)}`);
        lastA = angle(y);
        px = x; py = y; pz = z;
        if (!parts.some((q) => /^[XAZ]/.test(q))) return;
        if (k !== RAPID) { if (laser && P === 'grbl') parts.push(`S${S(r.power?.[i] ? (pic ? r.power[i]! : op.power) : 0)}`); parts.push(`F${f3(Math.max(0.01, (k === PLUNGE ? plungeF : feed) / Math.max(1e-4, len)))}`); if (!parts.includes('G1')) parts.unshift('G1'); }
        w.push(parts.join(' '));
        return;
      }
      if (g !== mode) { parts.push(g); mode = g; }
      if (Number.isNaN(px) || Math.abs(x - px) > 5e-4) parts.push(`X${X(x)}`);
      if (Number.isNaN(py) || Math.abs(y - py) > 5e-4) parts.push(`Y${Y(y)}`);
      if (Number.isNaN(pz) || Math.abs(z - pz) > 5e-4) parts.push(`Z${Z(z)}`);
      px = x; py = y; pz = z;
      if (parts.length === 0 || (parts.length === 1 && parts[0] === g)) return;
      if (k !== RAPID) {
        const fv = k === PLUNGE ? plungeF : feed;
        if (laser && P === 'grbl') parts.push(`S${S(r.power?.[i] ? (pic ? r.power[i]! : op.power) : 0)}`);
        if (fv !== lastF) { parts.push(`F${Math.round(fv)}`); lastF = fv; }
      }
      w.push(parts.join(' '));
    };
    // an arc may cover moves i.. of one kind, height and beam state, with no pauses between them
    let noArcBefore = 0;
    const arcAt = (i: number) => {
      const same = (k: number) => r.kind[k] === r.kind[i] && Math.abs(r.pts[k * 3 + 2]! - r.pts[i * 3 - 1]!) < 5e-4 && !!r.power?.[k] === !!r.power?.[i] && !(r.dwell?.[k]);
      let last = i - 1;
      while (last + 1 < r.kind.length && same(last + 1) && last - i < 2000) last++;
      const a = last - i + 1 >= 4 ? arcFrom(r.pts, i - 1, last, ox, oy) : null;
      if (!a && last - i + 1 < 4) noArcBefore = last + 1;
      return a;
    };
    if (op.type === 'multiaxis') {
      // simultaneous 5 axes: every point gets its own table angles; the tool tip is written where it lands once the
      // table has turned, and each cut says how long it takes (G93), because the angles move too
      if (!five || !r.axis) throw new Error(`${op.name} needs 5 axes switched on (Setup > Rotary axis > 5 axes).`);
      if (P !== 'linuxcnc' && P !== 'fanuc') throw new Error('Simultaneous 5-axis output needs a LinuxCNC or Fanuc-style machine.');
      C('simultaneous 5 axes, table-table A/C, tool tip programmed (TCP done here, not by the control)');
      let cPrev = Number.isNaN(lastC) ? 0 : lastC, inv = false, lp: [number, number, number] | null = null;
      for (let i = 0; i < r.kind.length; i++) {
        const p: [number, number, number] = [r.pts[i * 3]!, r.pts[i * 3 + 1]!, r.pts[i * 3 + 2]!];
        const d: [number, number, number] = [r.axis[i * 3]!, r.axis[i * 3 + 1]!, r.axis[i * 3 + 2]!];
        // every direction has two settings (A, C) and (−A, C + 180°): take the one that turns the table least
        const ang = tableAngles(d);
        const near = (v: number) => { while (v - cPrev > 180) v -= 360; while (v - cPrev < -180) v += 360; return v; };
        let c = cPrev;
        if (!Number.isNaN(ang.C)) {
          const c1 = near(ang.C), c2 = near(ang.C + 180);
          if (Math.abs(c2 - cPrev) < Math.abs(c1 - cPrev)) { c = c2; ang.A = -ang.A; } else c = c1;
        }
        const q = onTable(p, ang.A, c, stock.origin);
        const AC = `A${A(ang.A)} C${n3(m.reverseC ? -c : c)}`;
        if (r.kind[i] === RAPID) {
          if (inv) { w.push('G94'); inv = false; }
          w.push(`G0 Z${Z(safeZ)}`);
          w.push(`G0 ${AC}`);
          w.push(`G0 X${X(q[0])} Y${Y(q[1])}`);
          w.push(`G0 Z${Z(q[2])}`);
        } else {
          if (!inv) { w.push('G93'); inv = true; }
          const len = lp ? Math.hypot(p[0] - lp[0], p[1] - lp[1], p[2] - lp[2]) : 0;
          const fv = r.kind[i] === PLUNGE ? plungeF : feed;
          w.push(`G1 X${X(q[0])} Y${Y(q[1])} Z${Z(q[2])} ${AC} F${f3(Math.max(0.01, fv / Math.max(1e-4, len)))}`);
        }
        lp = p; cPrev = c; lastA = ang.A; lastC = c;
      }
      if (inv) w.push('G94');
      w.push(`G0 Z${Z(safeZ)}`);
      mode = '';
    } else if (op.type === 'tap') {
      // the machine turns the spindle and feeds together: one pitch per turn
      if (!canned) throw new Error('This controller cannot tap. Use thread milling, or choose a Fanuc-style or LinuxCNC / Mach3 machine.');
      const rpm = Math.min(tool.rpm, m.maxRpm);
      w.push(`G0 Z${Z(safeZ)}`);
      for (const c of r.cycles ?? []) {
        w.push(`G0 X${X(c.x)} Y${Y(c.y)}`);
        if (P === 'fanuc') w.push(`M29 S${rpm}`);
        w.push(`G98 ${c.left ? 'G74' : 'G84'} X${X(c.x)} Y${Y(c.y)} Z${Z(c.z)} R${Z(c.r)} F${n3((c.pitch ?? 1) * rpm)}`);
        w.push('G80');
      }
      w.push(`G0 Z${Z(safeZ)}`);
      // a tapping cycle leaves the spindle off or turning the other way
      w.push(P === 'fanuc' ? 'M05' : 'M5');
      spindleOn = false;
      mode = '';
    } else if (op.type === 'drill' && canned && r.cycles?.length && !rotary) {
      // canned cycles: G81 drill, G82 dwell, G83 peck, G73 chip-break; G98 returns to the initial Z
      const hole0 = r.cycles[0]!;
      w.push(`G0 Z${Z(safeZ)}`);
      w.push(`G0 X${X(hole0.x)} Y${Y(hole0.y)}`);
      r.cycles.forEach((c, i) => {
        const xy = `X${X(c.x)} Y${Y(c.y)}`;
        if (i === 0) {
          const head = c.kind === 'peck' ? 'G98 G83' : c.kind === 'chipbreak' ? 'G98 G73' : c.kind === 'dwell' ? 'G98 G82' : 'G98 G81';
          const extra = c.kind === 'peck' || c.kind === 'chipbreak' ? ` Q${n3(c.peck)}` : c.kind === 'dwell' ? ` P${P === 'fanuc' ? Math.round(c.dwell * 1000) : f3(c.dwell)}` : '';
          w.push(`${head} ${xy} Z${Z(c.z)} R${Z(c.r)}${extra} F${Math.round(plungeF)}`);
        } else w.push(`${xy} Z${Z(c.z)} R${Z(c.r)}`);
      });
      w.push('G80');
      mode = '';
    } else {
      for (let i = 0; i < r.kind.length; i++) {
        const powered = beam && !knife && !!r.power?.[i] && r.kind[i] !== RAPID;
        // laser on GRBL works with M4 and S on every move; a plasma torch is always switched with M3 / M5
        if (pic && P !== 'grbl') {
          const want = powered ? S(r.power![i]!) : 0;
          if (want !== picS) { w.push(want ? `M3 S${want}` : P === 'fanuc' ? 'M05' : 'M5'); picS = want; beamOn = want > 0; }
        } else if (beam && !knife && (P !== 'grbl' || plasma)) {
          if (powered && !beamOn) { w.push(P === 'marlin' ? `M3 S${S(op.power)}` : laser ? `M3 S${S(op.power)}` : 'M3'); beamOn = true; if (plasma && op.pierceDelay > 0) w.push(P === 'fanuc' ? `G04 P${Math.round(op.pierceDelay * 1000)}` : P === 'marlin' ? `G4 P${Math.round(op.pierceDelay * 1000)}` : `G4 P${f3(op.pierceDelay)}`); }
          if (!powered && beamOn && r.kind[i] === RAPID) { w.push(P === 'fanuc' ? 'M05' : 'M5'); beamOn = false; }
        }
        const arc = m.arcs && !op.wrap && !pic && i > 0 && r.kind[i] !== RAPID && r.kind[i] !== PLUNGE && i >= noArcBefore ? arcAt(i) : null;
        if (arc) {
          const e = arc.end;
          const parts: string[] = [arc.ccw ? 'G3' : 'G2'];
          mode = parts[0]!;
          px = r.pts[e * 3]!; py = r.pts[e * 3 + 1]!;
          parts.push(`X${X(px)}`, `Y${Y(py)}`, `I${n3(arc.i)}`, `J${n3(arc.j)}`);
          if (laser && P === 'grbl') parts.push(`S${S(r.power?.[i] ? op.power : 0)}`);
          if (feed !== lastF) { parts.push(`F${Math.round(feed)}`); lastF = feed; }
          w.push(parts.join(' '));
          i = e;
        } else move(i);
        const dw = r.dwell?.[i] ?? 0;
        if (dw > 0 && !plasma) w.push(P === 'fanuc' ? `G04 P${Math.round(dw * 1000)}` : P === 'marlin' ? `G4 P${Math.round(dw * 1000)}` : `G4 P${f3(dw)}`);
      }
      if (beamOn) { w.push(P === 'fanuc' ? 'M05' : 'M5'); beamOn = false; }
    }
    if (op.wrap) w.push('G94');
    if (laser && P === 'grbl') { w.push('M5'); spindleOn = false; }
    if (beam) first = true;
  }
  if (five && Math.abs(lastC || 0) > 1e-9) { w.push(`G0 Z${Z(safeZ)}`); w.push(`G0 C${n3(0)}`); }
  if (rotary && !Number.isNaN(lastA) && Math.abs(lastA) > 1e-9) { w.push(`G0 Z${Z(safeZ)}`); w.push(`G0 A${A(0)}`); }
  // ---- footer
  w.push('');
  if (spindleOn) w.push(P === 'fanuc' ? 'M05' : 'M5');
  if (coolant) w.push(P === 'fanuc' ? 'M09' : 'M9');
  if (P === 'fanuc') { w.push('G91 G28 Z0.'); w.push('G90'); w.push('M30'); w.push('%'); }
  else if (P === 'linuxcnc') { w.push(`G0 Z${Z(safeZ)}`); w.push('M30'); w.push('%'); }
  else if (P === 'grbl') { w.push(`G0 Z${Z(safeZ)}`); w.push('M30'); }
  else { w.push(`G0 Z${Z(safeZ)}`); w.push('M84'); }
  return w.lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

// ---------------------------------------------------------------- SVG / DXF of 2D cut loops

export function loopsToSvg(loops: NonNullable<OpResult['loops']>, origin: [number, number, number], order = true): string {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of loops) for (let i = 0; i < l.pts.length; i += 2) { const x = l.pts[i]! - origin[0], y = l.pts[i + 1]! - origin[1]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (!Number.isFinite(x0)) { x0 = y0 = 0; x1 = y1 = 1; }
  const pad = 1;
  const W = x1 - x0 + 2 * pad, H = y1 - y0 + 2 * pad;
  const body = loops.map((l, i) => {
    const pts: string[] = [];
    for (let k = 0; k < l.pts.length; k += 2) pts.push(`${f3(l.pts[k]! - origin[0] - x0 + pad)},${f3(y1 + pad - (l.pts[k + 1]! - origin[1]))}`);
    const tag = l.closed ? 'polygon' : 'polyline';
    return `  <${tag} ${order ? `data-order="${i + 1}" ` : ''}points="${pts.join(' ')}" fill="none" stroke="${l.inner ? '#d33' : '#000'}" stroke-width="0.1"/>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${f3(W)}mm" height="${f3(H)}mm" viewBox="0 0 ${f3(W)} ${f3(H)}">\n${body.join('\n')}\n</svg>\n`;
}

export function loopsToDxf(loops: NonNullable<OpResult['loops']>, origin: [number, number, number]): string {
  const out: string[] = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  loops.forEach((l, i) => {
    const n = l.pts.length / 2;
    out.push('0', 'LWPOLYLINE', '8', l.inner ? 'INNER' : 'OUTER', '100', 'AcDbEntity', '100', 'AcDbPolyline', '90', String(n), '70', l.closed ? '1' : '0');
    for (let k = 0; k < n; k++) out.push('10', f3(l.pts[k * 2]! - origin[0]), '20', f3(l.pts[k * 2 + 1]! - origin[1]));
    void i;
  });
  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n') + '\n';
}
