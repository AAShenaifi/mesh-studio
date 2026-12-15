// Position Based Fluids (Macklin & Müller 2013) in an axis-aligned box: density constraint with
// tensile correction, XSPH viscosity, box walls and optional colliders. Positions in mm; internally
// the solver works in units of the kernel radius H.

export interface FluidBox {
  min: [number, number, number];
  max: [number, number, number];
}

export interface PbfState {
  n: number;
  x: Float64Array;
  v: Float64Array;
  cap: number;
  /** Particle spacing (mm) and kernel radius (mm). */
  spacing: number;
  H: number;
  rho0: number;
}

const POLY6 = 315 / (64 * Math.PI);
const SPIKY = -45 / Math.PI;

const w6 = (r2: number) => {
  if (r2 >= 1) return 0;
  const d = 1 - r2;
  return POLY6 * d * d * d;
};

export function newPbf(spacing: number, cap: number): PbfState {
  const H = spacing * 2;
  // rest density from a cubic lattice at the particle spacing (normalised units)
  let rho0 = 0;
  const s = spacing / H;
  for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) for (let k = -3; k <= 3; k++) rho0 += w6((i * i + j * j + k * k) * s * s);
  return { n: 0, x: new Float64Array(cap * 3), v: new Float64Array(cap * 3), cap, spacing, H, rho0 };
}

export function addParticle(st: PbfState, x: number, y: number, z: number, vx = 0, vy = 0, vz = 0): boolean {
  if (st.n >= st.cap) return false;
  const i = st.n++;
  st.x[i * 3] = x; st.x[i * 3 + 1] = y; st.x[i * 3 + 2] = z;
  st.v[i * 3] = vx; st.v[i * 3 + 1] = vy; st.v[i * 3 + 2] = vz;
  return true;
}

export interface PbfStepOptions {
  dt: number;
  gravity: [number, number, number];
  box: FluidBox;
  viscosity: number;
  iterations: number;
  /** Extra per-particle acceleration (fields), mm/s². */
  accel?: (i: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, out: Float64Array) => void;
  /** Pushes a point out of obstacles (in mm, in place at p[o..o+2]). */
  collide?: (p: Float64Array, o: number) => void;
}

/** One time step. */
export function stepPbf(st: PbfState, opt: PbfStepOptions) {
  const { n, H } = st;
  if (!n) return;
  const inv = 1 / H;
  const dt = opt.dt;
  const x = st.x, v = st.v;
  const p = new Float64Array(n * 3);
  const acc = new Float64Array(3);
  const r = st.spacing * 0.5;
  const lo = opt.box.min.map((m) => (m + r) * inv) as [number, number, number];
  const hi = opt.box.max.map((m) => (m - r) * inv) as [number, number, number];
  // predict (normalised units)
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    acc[0] = opt.gravity[0]; acc[1] = opt.gravity[1]; acc[2] = opt.gravity[2];
    opt.accel?.(i, x[o]!, x[o + 1]!, x[o + 2]!, v[o]!, v[o + 1]!, v[o + 2]!, acc);
    v[o]! += acc[0]! * dt; v[o + 1]! += acc[1]! * dt; v[o + 2]! += acc[2]! * dt;
    p[o] = (x[o]! + v[o]! * dt) * inv; p[o + 1] = (x[o + 1]! + v[o + 1]! * dt) * inv; p[o + 2] = (x[o + 2]! + v[o + 2]! * dt) * inv;
  }
  // walls (a tiny jitter breaks the symmetry of particles stacked exactly on a wall)
  let seed = 12345;
  const jit = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 1e-3;
  const clamp = () => {
    for (let i = 0; i < n * 3; i++) {
      const a = i % 3;
      if (p[i]! < lo[a]!) p[i] = lo[a]! + jit();
      else if (p[i]! > hi[a]!) p[i] = hi[a]! - jit();
    }
  };
  clamp();
  // neighbour grid (cell = H = 1): counting sort into a hashed table
  const TB = 1 << Math.max(10, Math.ceil(Math.log2(n * 2)));
  const hash = (a: number, b: number, c: number) => (((a * 73856093) ^ (b * 19349663) ^ (c * 83492791)) >>> 0) & (TB - 1);
  const cellStart = new Int32Array(TB + 1);
  const pc = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const h = hash(Math.floor(p[i * 3]!), Math.floor(p[i * 3 + 1]!), Math.floor(p[i * 3 + 2]!));
    pc[i] = h;
    cellStart[h + 1]!++;
  }
  for (let h = 0; h < TB; h++) cellStart[h + 1]! += cellStart[h]!;
  const fill = cellStart.slice(0, TB);
  const sorted = new Int32Array(n);
  for (let i = 0; i < n; i++) sorted[fill[pc[i]!]!++] = i;
  const nbStart = new Int32Array(n + 1);
  let nbList = new Int32Array(n * 40);
  let nb = 0;
  const hs = new Int32Array(27);
  for (let i = 0; i < n; i++) {
    nbStart[i] = nb;
    const px = p[i * 3]!, py = p[i * 3 + 1]!, pz = p[i * 3 + 2]!;
    const a = Math.floor(px), b = Math.floor(py), c = Math.floor(pz);
    let nh = 0;
    for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) for (let dc = -1; dc <= 1; dc++) {
      const h = hash(a + da, b + db, c + dc);
      // two neighbour cells can share a hash bucket: visit each bucket once
      let seen = false;
      for (let q = 0; q < nh; q++) if (hs[q] === h) { seen = true; break; }
      if (seen) continue;
      hs[nh++] = h;
      for (let k = cellStart[h]!; k < cellStart[h + 1]!; k++) {
        const j = sorted[k]!;
        if (j === i) continue;
        const dx = px - p[j * 3]!, dy = py - p[j * 3 + 1]!, dz = pz - p[j * 3 + 2]!;
        if (dx * dx + dy * dy + dz * dz >= 1) continue;
        if (nb >= nbList.length) { const g = new Int32Array(nbList.length * 2); g.set(nbList); nbList = g; }
        nbList[nb++] = j;
      }
    }
  }
  nbStart[n] = nb;
  const lambda = new Float64Array(n);
  const dp = new Float64Array(n * 3);
  const rho0 = st.rho0;
  const eps = 0.05 * rho0 * rho0;
  const dq = 0.3;
  const wq = w6(dq * dq);
  for (let it = 0; it < opt.iterations; it++) {
    for (let i = 0; i < n; i++) {
      let rho = POLY6; // self
      let gx = 0, gy = 0, gz = 0, sum2 = 0;
      for (let k = nbStart[i]!; k < nbStart[i + 1]!; k++) {
        const j = nbList[k]!;
        const dx = p[i * 3]! - p[j * 3]!, dy = p[i * 3 + 1]! - p[j * 3 + 1]!, dz = p[i * 3 + 2]! - p[j * 3 + 2]!;
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 >= 1) continue;
        rho += w6(r2);
        const rl = Math.sqrt(r2);
        if (rl < 1e-9) continue;
        const g = (SPIKY * (1 - rl) * (1 - rl)) / rl; // ∇W = g * d
        const gxj = g * dx, gyj = g * dy, gzj = g * dz;
        gx += gxj; gy += gyj; gz += gzj;
        sum2 += gxj * gxj + gyj * gyj + gzj * gzj;
      }
      sum2 += gx * gx + gy * gy + gz * gz;
      const C = rho / rho0 - 1;
      // unilateral: only push apart (free surface)
      lambda[i] = C > 0 ? (-C * rho0 * rho0) / (sum2 + eps) : 0;
    }
    dp.fill(0);
    for (let i = 0; i < n; i++) {
      let ax = 0, ay = 0, az = 0;
      for (let k = nbStart[i]!; k < nbStart[i + 1]!; k++) {
        const j = nbList[k]!;
        const dx = p[i * 3]! - p[j * 3]!, dy = p[i * 3 + 1]! - p[j * 3 + 1]!, dz = p[i * 3 + 2]! - p[j * 3 + 2]!;
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 >= 1) continue;
        const rl = Math.sqrt(r2);
        if (rl < 1e-9) continue;
        const wr = w6(r2) / wq;
        const scorr = -0.01 * wr * wr * wr * wr;
        const g = (SPIKY * (1 - rl) * (1 - rl)) / rl;
        const s = lambda[i]! + lambda[j]! + scorr;
        ax += s * g * dx; ay += s * g * dy; az += s * g * dz;
      }
      dp[i * 3] = ax / rho0; dp[i * 3 + 1] = ay / rho0; dp[i * 3 + 2] = az / rho0;
    }
    for (let i = 0; i < n * 3; i++) p[i]! += dp[i]!;
    if (opt.collide) {
      for (let i = 0; i < n * 3; i++) p[i]! *= H;
      for (let i = 0; i < n; i++) opt.collide(p, i * 3);
      for (let i = 0; i < n * 3; i++) p[i]! *= inv;
    }
    clamp();
  }
  // velocities, XSPH viscosity
  for (let i = 0; i < n * 3; i++) {
    const pm = p[i]! * H;
    v[i] = (pm - x[i]!) / dt;
    x[i] = pm;
  }
  if (opt.viscosity > 0) {
    const nv = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      let sx = 0, sy = 0, sz = 0;
      for (let k = nbStart[i]!; k < nbStart[i + 1]!; k++) {
        const j = nbList[k]!;
        const dx = p[i * 3]! - p[j * 3]!, dy = p[i * 3 + 1]! - p[j * 3 + 1]!, dz = p[i * 3 + 2]! - p[j * 3 + 2]!;
        const w = w6(dx * dx + dy * dy + dz * dz) / st.rho0;
        sx += (v[j * 3]! - v[i * 3]!) * w; sy += (v[j * 3 + 1]! - v[i * 3 + 1]!) * w; sz += (v[j * 3 + 2]! - v[i * 3 + 2]!) * w;
      }
      nv[i * 3] = v[i * 3]! + opt.viscosity * sx; nv[i * 3 + 1] = v[i * 3 + 1]! + opt.viscosity * sy; nv[i * 3 + 2] = v[i * 3 + 2]! + opt.viscosity * sz;
    }
    v.set(nv);
  }
}
