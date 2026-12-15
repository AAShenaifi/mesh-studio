// Lathe turning: the part's outline seen from the side, toolpaths in the X (radius) / Z (along the spindle) plane,
// a check by simulation and G-code for Fanuc-style and LinuxCNC lathes. Z0 is the finished front face, the chuck is
// toward −Z; X in the program is the diameter.
export type P2 = [number, number]; // [z, r]

export interface LatheTool { name: string; nose: number; width: number; feed: number; rpm: number; css: number; maxRpm: number }
export type LatheOpType = 'face' | 'rough' | 'finish' | 'groove' | 'thread' | 'drill' | 'part';
export interface LatheOp {
  id: string; type: LatheOpType; enabled: boolean;
  depth: number; leave: number; leaveZ: number;
  /** Groove / part-off: where (Z of the groove's front edge), bottom diameter, width. */
  z: number; diameter: number; width: number;
  /** Thread: pitch, length from the front, major diameter, passes. */
  pitch: number; length: number; major: number; passes: number;
  /** Drill: diameter, depth, peck. */
  drill: number; drillDepth: number; peck: number;
  tool: LatheTool;
}
export interface LatheJob { profile: P2[]; length: number; stock: { diameter: number; front: number; back: number }; ops: LatheOp[]; clearance: number; post: 'fanuc' | 'linuxcnc' }

export const defaultTool = (o: Partial<LatheTool> = {}): LatheTool => ({ name: 'Turning insert R0.4', nose: 0.4, width: 3, feed: 0.15, rpm: 1200, css: 150, maxRpm: 3000, ...o });
let seq = 0;
export function newOp(type: LatheOpType, job?: Pick<LatheJob, 'length' | 'stock'>): LatheOp {
  return {
    id: `l${Date.now().toString(36)}${(seq++).toString(36)}`, type, enabled: true, depth: type === 'rough' ? 1.5 : 0.5, leave: type === 'rough' ? 0.3 : 0, leaveZ: type === 'rough' ? 0.1 : 0,
    z: -(job?.length ?? 20) / 2, diameter: Math.max(1, (job?.stock.diameter ?? 20) - 4), width: 3, pitch: 1.5, length: 10, major: job?.stock.diameter ?? 20, passes: 6, drill: 5, drillDepth: 10, peck: 2,
    tool: type === 'groove' || type === 'part' ? defaultTool({ name: 'Grooving 3 mm', nose: 0.2, width: 3, feed: 0.05, rpm: 800 }) : type === 'thread' ? defaultTool({ name: 'Thread 60°', nose: 0.1, width: 2, feed: 0, rpm: 600 }) : type === 'drill' ? defaultTool({ name: 'Drill', nose: 0, width: 5, feed: 0.08, rpm: 900 }) : defaultTool(),
  };
}

// ---------------------------------------------------------------- outline of the part

/**
 * Largest radius at each height of a part turned about its own Z axis (through the middle of its footprint).
 * `slice(z)` returns the cut outlines at that height. The result runs from the front face (z = 0) backwards.
 */
export function profileFrom(slice: (z: number) => P2[][], zmin: number, zmax: number, step: number, cx: number, cy: number): { profile: P2[]; length: number } {
  const n = Math.max(2, Math.min(4000, Math.ceil((zmax - zmin) / step))), pts: P2[] = [];
  for (let i = 0; i <= n; i++) {
    const z = zmin + ((zmax - zmin) * i) / n, h = Math.min(zmax - 1e-4, Math.max(zmin + 1e-4, z));
    let r = 0;
    for (const loop of slice(h)) for (const p of loop) r = Math.max(r, Math.hypot(p[0] - cx, p[1] - cy));
    pts.push([z - zmax, r]);
  }
  return { profile: pts.reverse(), length: zmax - zmin };
}
export const radiusAt = (pr: P2[], z: number) => {
  if (z > pr[0]![0] || z < pr[pr.length - 1]![0]) return 0;
  for (let i = 1; i < pr.length; i++) { const a = pr[i - 1]!, b = pr[i]!; if (z <= a[0] + 1e-9 && z >= b[0] - 1e-9) return a[0] === b[0] ? Math.max(a[1], b[1]) : a[1] + ((b[1] - a[1]) * (z - a[0])) / (b[0] - a[0]); }
  return 0;
};

// ---------------------------------------------------------------- toolpaths

export const RAPID = 0, CUT = 1;
export interface Move { k: 0 | 1; z: number; r: number; /** mm per revolution (0 = rapid) */ f: number }
export interface LatheResult { op: string; moves: Move[]; warnings: string[]; cycle?: string[] }

/**
 * The outline the tool's programmed point must follow. The programmed point is the corner of the square around the
 * nose (front and bottom of the nose circle), as lathe controls without nose compensation expect it.
 */
function offsetProfile(pr: P2[], nose: number, leaveR: number, leaveZ: number): P2[] {
  const out: P2[] = [];
  const z0 = pr[0]![0], z1 = pr[pr.length - 1]![0];
  const n = Math.max(2, Math.ceil((z0 - z1) / 0.05)), k = Math.max(1, Math.ceil((2 * nose + leaveZ) / 0.025));
  for (let i = 0; i <= n; i++) {
    const z = z0 + ((z1 - z0) * i) / n;
    let r = 0;
    for (let j = 0; j <= k; j++) {
      const dz = ((2 * nose + leaveZ) * j) / k, zz = z + dz;
      if (zz > z0 + 1e-9 || zz < z1 - 1e-9) continue;
      // within leaveZ of the programmed point the outline counts in full, then the nose curves away
      const c = Math.max(0, dz - leaveZ), up = nose > 0 ? nose - Math.sqrt(Math.max(0, nose * nose - (c - nose) ** 2)) : 0;
      r = Math.max(r, radiusAt(pr, zz) - up);
    }
    out.push([z, Math.max(0, r + leaveR)]);
  }
  return out;
}

export function runLatheOp(job: LatheJob, op: LatheOp): LatheResult {
  const W: string[] = [], m: Move[] = [], t = op.tool, R0 = job.stock.diameter / 2, safeR = R0 + job.clearance, front = job.stock.front, pr = job.profile;
  const rapid = (z: number, r: number) => m.push({ k: RAPID, z, r, f: 0 });
  const cut = (z: number, r: number, f = t.feed) => m.push({ k: CUT, z, r, f });
  if (R0 < Math.max(...pr.map((p) => p[1])) - 1e-6) W.push('The bar is thinner than the part.');
  switch (op.type) {
    case 'face': {
      // passes from the stock's front face down to Z0, centre to outside... the tool goes from outside to the centre
      const n = Math.max(1, Math.ceil(front / Math.max(0.05, op.depth)));
      for (let i = 1; i <= n; i++) {
        const z = front - (front * i) / n + op.leaveZ;
        rapid(z + job.clearance, safeR); rapid(z, safeR); cut(z, -t.nose * 0.5); rapid(z + job.clearance, -t.nose * 0.5 + 0.5); rapid(z + job.clearance, safeR);
      }
      if (front <= 0) W.push('There is nothing to face: the bar starts at Z0.');
      break;
    }
    case 'rough': {
      const path = offsetProfile(pr, t.nose, op.leave, op.leaveZ), zEnd = pr[pr.length - 1]![0];
      const levels: number[] = [];
      for (let r = R0 - op.depth; r > Math.min(...path.map((p) => p[1])) - 1e-6; r -= op.depth) levels.push(r);
      const minR = Math.min(...path.map((p) => p[1]));
      if (!levels.length || levels[levels.length - 1]! > minR + 1e-6) levels.push(minR);
      for (const lv of levels) {
        // where the outline is below this level the bar is cut, from the front backwards until it rises above
        let i = 0;
        while (i < path.length) {
          while (i < path.length && path[i]![1] >= lv - 1e-6) i++;
          if (i >= path.length) break;
          const zs = i === 0 ? front + 0.5 : path[i]![0] + 0.02;
          let j = i;
          while (j < path.length && path[j]![1] < lv - 1e-6) j++;
          const ze = j >= path.length ? zEnd : path[j]![0];
          // the bar above this level was taken off by the passes before
          rapid(zs + 1, Math.min(safeR, lv + op.depth + 0.5)); rapid(zs + 1, lv); cut(Math.max(ze, zEnd), lv);
          // pull away at 45° along the outline, then out
          cut(Math.max(ze, zEnd) + 0.5, lv + 0.5); rapid(zs + 1, lv + 0.5);
          i = j;
        }
      }
      rapid(front + job.clearance, safeR);
      if (zEnd > -job.length + 1e-6) W.push('The part reaches beyond its profile.');
      break;
    }
    case 'finish': {
      const path = offsetProfile(pr, t.nose, op.leave, op.leaveZ);
      rapid(front + job.clearance, path[0]![1]); cut(path[0]![0], path[0]![1]);
      const simp: P2[] = [path[0]!];
      for (let i = 1; i < path.length - 1; i++) { const a = simp[simp.length - 1]!, b = path[i]!, c = path[i + 1]!; const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); if (Math.abs(cr) > 1e-5) simp.push(b); }
      simp.push(path[path.length - 1]!);
      for (const p of simp.slice(1)) cut(p[0], p[1]);
      cut(simp[simp.length - 1]![0], safeR); rapid(front + job.clearance, safeR);
      break;
    }
    case 'groove': case 'part': {
      const w = t.width, z0 = op.type === 'part' ? -job.length : op.z, bottom = op.type === 'part' ? -t.nose : op.diameter / 2;
      if (op.type === 'groove' && op.width < w - 1e-6) W.push('The groove is narrower than the tool.');
      if (op.type === 'groove' && radiusAt(pr, z0) > 0 && bottom < radiusAt(pr, z0) - 1e-6 && Math.abs(radiusAt(pr, z0 - op.width / 2) - bottom) > 0.05) W.push('The groove goes deeper than the part outline.');
      const width = op.type === 'part' ? w : Math.max(w, op.width), steps = Math.max(1, Math.ceil((width - w) / (w * 0.8)) + 1);
      // the tool's front edge is its reference point
      for (let s = 0; s < steps; s++) {
        const z = z0 - (steps === 1 ? 0 : ((width - w) * s) / (steps - 1));
        rapid(front + job.clearance, safeR); rapid(z, safeR); rapid(z, R0 + 0.5);
        // pecks for chips
        for (let r = R0 - 1; r > bottom; r -= 1) { cut(z, r); cut(z, r + 0.3, 0); }
        cut(z, bottom); rapid(z, safeR);
      }
      if (op.type === 'part') W.push('Hold the part when it comes off, or use a catcher.');
      break;
    }
    case 'thread': {
      if (!(op.pitch > 0.1)) { W.push('Check the pitch.'); break; }
      const h = 0.6134 * op.pitch, rM = op.major / 2, n = Math.max(1, Math.round(op.passes));
      const zEnd = -op.length;
      for (let p = 1; p <= n; p++) {
        const r = rM - h * Math.sqrt(p / n);
        rapid(op.pitch * 3, safeR); rapid(op.pitch * 3, r); cut(zEnd, r, op.pitch); rapid(zEnd, safeR);
      }
      rapid(front + job.clearance, safeR);
      const P = (v: number) => (v * 1000).toFixed(0);
      // Fanuc-style G76 two-line cycle and the LinuxCNC one-line cycle
      return { op: op.id, moves: m, warnings: W, cycle: job.post === 'fanuc'
        ? ['G0 X' + (op.major + 2).toFixed(3) + ' Z' + (op.pitch * 3).toFixed(3), `G76 P01${'00'}60 Q${P(0.05)} R0.02`, `G76 X${(op.major - 2 * h).toFixed(3)} Z${zEnd.toFixed(3)} P${P(h)} Q${P(h / Math.sqrt(n) * 1)} F${op.pitch}`]
        : ['G0 X' + (op.major + 2).toFixed(3) + ' Z' + (op.pitch * 3).toFixed(3), `G76 P${op.pitch} Z${zEnd.toFixed(3)} I-${1} J${(h / Math.sqrt(n)).toFixed(3)} K${h.toFixed(3)} Q29.5 L2 E${op.pitch}`] };
    }
    case 'drill': {
      rapid(front + job.clearance, 0);
      for (let z = 0; z > -op.drillDepth; z -= Math.max(0.1, op.peck)) { cut(Math.max(-op.drillDepth, z - op.peck), 0); rapid(front + 1, 0); if (Math.max(-op.drillDepth, z - op.peck) > -op.drillDepth) rapid(Math.max(-op.drillDepth, z - op.peck) + 0.5, 0); }
      rapid(front + job.clearance, 0);
      break;
    }
  }
  return { op: op.id, moves: m, warnings: W };
}

// ---------------------------------------------------------------- simulation

/** Bar as radius per Z cell; every cut lowers it. Returns where the part was cut into and where rapids cut. */
export function simulate(job: LatheJob, results: Array<{ op: LatheOp; r: LatheResult }>, cell = 0.05) {
  const z0 = job.stock.front, z1 = -job.length - job.stock.back, n = Math.ceil((z0 - z1) / cell) + 1;
  const bar = new Float32Array(n).fill(job.stock.diameter / 2);
  const zOf = (i: number) => z0 - i * cell;
  let rapidHits = 0;
  for (const { op, r } of results) {
    const t = op.tool, nose = Math.max(0.01, t.nose), w = op.type === 'groove' || op.type === 'part' ? t.width : 0;
    if (op.type === 'thread' || op.type === 'drill') continue;
    for (let k = 1; k < r.moves.length; k++) {
      const a = r.moves[k - 1]!, b = r.moves[k]!, L = Math.hypot(b.z - a.z, b.r - a.r), steps = Math.max(1, Math.ceil(L / (cell * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const z = a.z + ((b.z - a.z) * s) / steps, rr = a.r + ((b.r - a.r) * s) / steps;
        // the tool: a nose circle (and a blade behind it for grooving tools) — the tip is its lowest point
        const lo = Math.max(0, Math.floor((z0 - (z + 2 * nose)) / cell)), hi = Math.min(n - 1, Math.ceil((z0 - (z - w)) / cell));
        for (let i = lo; i <= hi; i++) {
          const dz = zOf(i) - z, inBlade = w > 0 && dz <= 0 && dz >= -w;
          // nose circle in front of and above the programmed point
          const tip = inBlade ? rr : dz >= 0 && dz <= 2 * nose ? rr + nose - Math.sqrt(Math.max(0, nose * nose - (dz - nose) ** 2)) : Infinity;
          const t2 = Math.max(0, tip);
          if (t2 < bar[i]! - 1e-4) { if (b.k === RAPID) rapidHits++; bar[i] = t2; }
        }
      }
    }
  }
  let gouge = 0, at = 0, left = 0;
  for (let i = 0; i < n; i++) {
    const z = zOf(i);
    if (z > 0 || z < -job.length) continue;
    // at a shoulder both radii are right: the smaller one counts
    const want = Math.min(radiusAt(job.profile, z), radiusAt(job.profile, z - cell), radiusAt(job.profile, z + cell)), d = want - bar[i]!;
    if (d > gouge) { gouge = d; at = z; }
    left = Math.max(left, bar[i]! - Math.max(radiusAt(job.profile, z), radiusAt(job.profile, z - cell), radiusAt(job.profile, z + cell)));
  }
  return { bar, z0, cell, gouge, gougeAt: at, rapidHits, left };
}

// ---------------------------------------------------------------- G-code

const f3 = (v: number) => { const s = (Math.round(v * 1000) / 1000).toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };

export function latheGcode(job: LatheJob, results: Array<{ op: LatheOp; r: LatheResult }>, name: string): string {
  const F = job.post === 'fanuc';
  const N = (v: number) => { const s = f3(v); return F && !s.includes('.') ? `${s}.` : s; };
  const out: string[] = ['%'];
  if (F) out.push('O1000 (' + name.replace(/[()]/g, '').slice(0, 24).toUpperCase() + ')');
  out.push(`(${name.replace(/[()]/g, '')} - Mesh Studio lathe)`, '(X = diameter, Z0 = finished front face)', F ? 'G21 G18 G40 G80 G99' : 'G21 G18 G7 G40 G80 G95 G90');
  let tn = 0;
  for (const { op, r } of results) {
    if (!op.enabled || !r.moves.length) continue;
    tn++;
    const t = op.tool;
    out.push('', `(${op.type} - ${t.name.replace(/[()]/g, '')})`);
    out.push(F ? `T${String(tn).padStart(2, '0')}${String(tn).padStart(2, '0')}` : `T${tn} M6`);
    if (op.type === 'thread' || op.type === 'drill' || t.css <= 0) out.push(F ? `G97 S${t.rpm} M03` : `G97 S${t.rpm} M3`);
    else out.push(F ? `G50 S${t.maxRpm}` : '', F ? `G96 S${t.css} M03` : `G96 D${t.maxRpm} S${t.css} M3`);
    out.push(F ? 'M08' : 'M8');
    if (r.cycle) { out.push(...r.cycle); }
    else {
      let lastF = -1, mode = '';
      for (const mv of r.moves) {
        const g = mv.k === RAPID ? 'G0' : 'G1';
        const parts = [g !== mode ? g : '', `X${N(mv.r * 2)}`, `Z${N(mv.z)}`];
        mode = g;
        if (mv.k === CUT && mv.f > 0 && mv.f !== lastF) { parts.push(`F${N(mv.f)}`); lastF = mv.f; }
        out.push(parts.filter(Boolean).join(' '));
      }
    }
    out.push(F ? 'M09' : 'M9', F ? 'G28 U0. W0.' : `G0 X${N(job.stock.diameter + 2 * job.clearance)} Z${N(job.stock.front + job.clearance)}`);
  }
  out.push('', F ? 'M05' : 'M5', F ? 'M30' : 'M2', '%');
  return out.filter((l) => l !== '').join('\n').replace(/\n\(/g, '\n\n(') + '\n';
}
