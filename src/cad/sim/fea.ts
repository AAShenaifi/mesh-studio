// Linear elastic finite elements on a voxel grid: 8-node hexahedra with Wilson–Taylor incompatible modes
// (no shear locking in bending, so a beam two elements thick still bends right), matrix-free preconditioned
// conjugate gradients, Gauss-point stress recovery extrapolated to the nodes, and lumped-mass inverse
// iteration for natural frequencies. Units: mm, N, MPa, tonne/mm³ → s.
// Pure TypeScript (no DOM) — runs in the simulation worker.

export interface FeaGrid {
  nx: number;
  ny: number;
  nz: number;
  /** Element size along x, y, z (mm). */
  h: [number, number, number];
  /** Grid origin (mm). */
  origin: [number, number, number];
  /** 1 = material, index i + j·nx + k·nx·ny. */
  solid: Uint8Array;
}
export interface FeaInput {
  grid: FeaGrid;
  E: number;
  nu: number;
  /** kg/m³ (modal only). */
  density: number;
  /** Per grid node: bit 0/1/2 = x/y/z fixed. */
  fixed: Uint8Array;
  /** Per grid node xyz force (N). */
  force: Float64Array;
  mode: 'static' | 'modal';
  modes?: number;
  tol?: number;
  maxIter?: number;
}
export interface FeaOutput {
  /** Per grid node xyz displacement (static) or the first mode shape (modal, max |u| = 1). */
  u: Float32Array;
  /** Per grid node von Mises stress (MPa), averaged over the elements around it; 0 off the part. */
  vm: Float32Array;
  /** Per grid node directional normal stresses (MPa, static only). */
  sxx?: Float32Array;
  syy?: Float32Array;
  szz?: Float32Array;
  /** Per grid node principal stresses (σ1 ≥ σ2 ≥ σ3) and max shear τmax = ½(σ1 − σ3) (MPa, static only). */
  s1?: Float32Array;
  s3?: Float32Array;
  tauMax?: Float32Array;
  /** Per grid node von Mises equivalent strain (static only). */
  strainEq?: Float32Array;
  /** 1 = node belongs to the solved part. */
  active: Uint8Array;
  maxDisp: number;
  maxVm: number;
  /** Highest element-centre von Mises (MPa). */
  maxVmElem: number;
  iterations: number;
  residual: number;
  /** True when the solver reached its target tolerance within maxIter. */
  converged: boolean;
  /** Sum of reaction forces at the supports (N, xyz). */
  reaction: [number, number, number];
  applied: [number, number, number];
  elements: number;
  dofs: number;
  /** Elements dropped because nothing connects them to a support. */
  floating: number;
  /** Modal: natural frequencies (Hz) and extra mode shapes. */
  freqs?: number[];
  shapes?: Float32Array[];
  ms: number;
}

const NODES: Array<[number, number, number]> = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
const GPV = 1 / Math.sqrt(3);

export function dMatrix(E: number, nu: number): Float64Array {
  const c = E / ((1 + nu) * (1 - 2 * nu));
  const D = new Float64Array(36);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) D[i * 6 + j] = c * (i === j ? 1 - nu : nu);
  for (let i = 3; i < 6; i++) D[i * 6 + i] = c * (1 - 2 * nu) / 2;
  return D;
}

/** Strain-displacement matrices at (ξ, η, ζ): B (6×24) for the nodes, G (6×9) for the incompatible modes. */
function bg(xi: number, eta: number, zeta: number, h: readonly number[]) {
  const B = new Float64Array(6 * 24), G = new Float64Array(6 * 9);
  const sx = 2 / h[0]!, sy = 2 / h[1]!, sz = 2 / h[2]!;
  for (let n = 0; n < 8; n++) {
    const [a, b, c] = NODES[n]!;
    const dx = 0.125 * a * (1 + eta * b) * (1 + zeta * c) * sx;
    const dy = 0.125 * b * (1 + xi * a) * (1 + zeta * c) * sy;
    const dz = 0.125 * c * (1 + xi * a) * (1 + eta * b) * sz;
    const u = 3 * n, v = u + 1, w = u + 2;
    B[0 * 24 + u] = dx; B[1 * 24 + v] = dy; B[2 * 24 + w] = dz;
    B[3 * 24 + u] = dy; B[3 * 24 + v] = dx;
    B[4 * 24 + v] = dz; B[4 * 24 + w] = dy;
    B[5 * 24 + u] = dz; B[5 * 24 + w] = dx;
  }
  const grads: Array<[number, number, number]> = [[-2 * xi * sx, 0, 0], [0, -2 * eta * sy, 0], [0, 0, -2 * zeta * sz]];
  for (let m = 0; m < 3; m++) {
    const [gx, gy, gz] = grads[m]!;
    const a0 = 3 * m;
    G[0 * 9 + a0] = gx; G[3 * 9 + a0] = gy; G[5 * 9 + a0] = gz;
    G[1 * 9 + a0 + 1] = gy; G[3 * 9 + a0 + 1] = gx; G[4 * 9 + a0 + 1] = gz;
    G[2 * 9 + a0 + 2] = gz; G[4 * 9 + a0 + 2] = gy; G[5 * 9 + a0 + 2] = gx;
  }
  return { B, G };
}

function invert(A: Float64Array, n: number): Float64Array {
  const M = Float64Array.from(A), I = new Float64Array(n * n);
  for (let i = 0; i < n; i++) I[i * n + i] = 1;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]!) > Math.abs(M[p * n + c]!)) p = r;
    if (p !== c) for (let k = 0; k < n; k++) { [M[c * n + k], M[p * n + k]] = [M[p * n + k]!, M[c * n + k]!]; [I[c * n + k], I[p * n + k]] = [I[p * n + k]!, I[c * n + k]!]; }
    const d = M[c * n + c]!;
    for (let k = 0; k < n; k++) { M[c * n + k] = M[c * n + k]! / d; I[c * n + k] = I[c * n + k]! / d; }
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r * n + c]!;
      if (!f) continue;
      for (let k = 0; k < n; k++) { M[r * n + k] = M[r * n + k]! - f * M[c * n + k]!; I[r * n + k] = I[r * n + k]! - f * I[c * n + k]!; }
    }
  }
  return I;
}

export interface HexElement {
  /** Condensed stiffness (24×24, row major). */
  K: Float64Array;
  /** α = −R·u_e (9×24). */
  R: Float64Array;
  D: Float64Array;
  gp: Array<{ B: Float64Array; G: Float64Array }>;
  centre: Float64Array;
}

/** Element matrices of one h-sized brick (all voxels share them). */
export function hexElement(h: readonly number[], E: number, nu: number): HexElement {
  const D = dMatrix(E, nu);
  const det = (h[0]! * h[1]! * h[2]!) / 8;
  const Kuu = new Float64Array(576), Kua = new Float64Array(24 * 9), Kaa = new Float64Array(81);
  const gp: HexElement['gp'] = [];
  const DB = new Float64Array(6 * 24), DG = new Float64Array(6 * 9);
  for (const [a, b, c] of NODES) {
    const { B, G } = bg(a * GPV, b * GPV, c * GPV, h);
    gp.push({ B, G });
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 24; j++) { let s = 0; for (let k = 0; k < 6; k++) s += D[i * 6 + k]! * B[k * 24 + j]!; DB[i * 24 + j] = s; }
      for (let j = 0; j < 9; j++) { let s = 0; for (let k = 0; k < 6; k++) s += D[i * 6 + k]! * G[k * 9 + j]!; DG[i * 9 + j] = s; }
    }
    for (let r = 0; r < 24; r++) {
      for (let q = 0; q < 24; q++) { let s = 0; for (let k = 0; k < 6; k++) s += B[k * 24 + r]! * DB[k * 24 + q]!; Kuu[r * 24 + q] = Kuu[r * 24 + q]! + s * det; }
      for (let q = 0; q < 9; q++) { let s = 0; for (let k = 0; k < 6; k++) s += B[k * 24 + r]! * DG[k * 9 + q]!; Kua[r * 9 + q] = Kua[r * 9 + q]! + s * det; }
    }
    for (let r = 0; r < 9; r++) for (let q = 0; q < 9; q++) { let s = 0; for (let k = 0; k < 6; k++) s += G[k * 9 + r]! * DG[k * 9 + q]!; Kaa[r * 9 + q] = Kaa[r * 9 + q]! + s * det; }
  }
  const Ai = invert(Kaa, 9);
  // R = Kaa⁻¹ · Kauᵀ  (9×24);  K = Kuu − Kua · R
  const R = new Float64Array(9 * 24);
  for (let r = 0; r < 9; r++) for (let q = 0; q < 24; q++) { let s = 0; for (let k = 0; k < 9; k++) s += Ai[r * 9 + k]! * Kua[q * 9 + k]!; R[r * 24 + q] = s; }
  const K = new Float64Array(576);
  for (let r = 0; r < 24; r++) for (let q = 0; q < 24; q++) { let s = 0; for (let k = 0; k < 9; k++) s += Kua[r * 9 + k]! * R[k * 24 + q]!; K[r * 24 + q] = Kuu[r * 24 + q]! - s; }
  // symmetrise round-off
  for (let r = 0; r < 24; r++) for (let q = r + 1; q < 24; q++) { const m = (K[r * 24 + q]! + K[q * 24 + r]!) / 2; K[r * 24 + q] = m; K[q * 24 + r] = m; }
  return { K, R, D, gp, centre: bg(0, 0, 0, h).B };
}

// ---------------------------------------------------------------- steady-state thermal conduction
// Same voxel grid, trilinear hex elements (no incompatible modes needed — scalar diffusion doesn't lock),
// one temperature DOF per node. Dirichlet (fixed temperature) + Neumann (nodal heat input, W) boundary
// conditions, PCG with Jacobi preconditioning. Units: mm, K (or °C, since only differences matter), W.
export interface ThermalGrid extends FeaGrid {}
export interface ThermalInput {
  grid: FeaGrid;
  /** Conductivity, W/(m·K) — converted internally to W/(mm·K). */
  k: number;
  /** Per grid node: 1 = temperature fixed. */
  fixedT: Uint8Array;
  /** Per grid node: the fixed temperature (°C), where fixedT is set. */
  tValue: Float64Array;
  /** Per grid node: heat input (W), e.g. from a flux load spread over nearby nodes. */
  flux: Float64Array;
  /** Per grid node: lumped convection conductance h_mm * A (W/K). */
  convH?: Float64Array;
  /** Per grid node: lumped convection ambient term h_mm * A * T_inf (W). */
  convHTinf?: Float64Array;
  tol?: number;
  maxIter?: number;
}
export interface ThermalOutput {
  /** Per grid node temperature (°C); 0 off the part. */
  T: Float32Array;
  active: Uint8Array;
  minT: number;
  maxT: number;
  iterations: number;
  residual: number;
  /** True when PCG reached target tolerance within maxIter. */
  converged: boolean;
  elements: number;
  dofs: number;
  floating: number;
  /** Net algebraic heat reaction at fixed-temperature nodes (W, balances applied flux). */
  reactionQ: number;
  /** Total boundary heat throughput (W): max(heat entering fixed boundaries, heat leaving fixed boundaries). */
  heatFlow: number;
  ms: number;
}

function gradN(xi: number, eta: number, zeta: number, h: readonly number[]): Float64Array {
  const g = new Float64Array(24);
  const sx = 2 / h[0]!, sy = 2 / h[1]!, sz = 2 / h[2]!;
  for (let n = 0; n < 8; n++) {
    const [a, b, c] = NODES[n]!;
    g[n * 3] = 0.125 * a * (1 + eta * b) * (1 + zeta * c) * sx;
    g[n * 3 + 1] = 0.125 * b * (1 + xi * a) * (1 + zeta * c) * sy;
    g[n * 3 + 2] = 0.125 * c * (1 + xi * a) * (1 + eta * b) * sz;
  }
  return g;
}

/** 8×8 conductivity matrix of one h-sized brick (2×2×2 Gauss quadrature, exact for a linear field). */
export function hexConductivity(h: readonly number[], kmm: number): Float64Array {
  const det = (h[0]! * h[1]! * h[2]!) / 8;
  const K = new Float64Array(64);
  for (const [a, b, c] of NODES) {
    const g = gradN(a * GPV, b * GPV, c * GPV, h);
    for (let r = 0; r < 8; r++) for (let q = 0; q < 8; q++) {
      let s = 0;
      for (let d = 0; d < 3; d++) s += g[r * 3 + d]! * g[q * 3 + d]!;
      K[r * 8 + q] = K[r * 8 + q]! + kmm * s * det;
    }
  }
  return K;
}

/** Solves steady-state conduction (K T = q) on the voxel mesh. */
export function solveThermal(inp: ThermalInput, onProgress?: (msg: string, frac: number) => void): ThermalOutput {
  const t0 = Date.now();
  const { nx, ny, nz, h, solid } = inp.grid;
  const NX = nx + 1, NY = ny + 1, NZ = nz + 1, nn = NX * NY * NZ;
  const node = (i: number, j: number, k: number) => i + j * NX + k * NX * NY;
  const elems: number[] = [];
  for (let e = 0; e < solid.length; e++) if (solid[e]) elems.push(e);
  const corners = (e: number, out: Int32Array) => {
    const i = e % nx, j = Math.floor(e / nx) % ny, k = Math.floor(e / (nx * ny));
    for (let n = 0; n < 8; n++) { const [a, b, c] = NODES[n]!; out[n] = node(i + (a > 0 ? 1 : 0), j + (b > 0 ? 1 : 0), k + (c > 0 ? 1 : 0)); }
  };
  const nodeElems = new Map<number, number[]>();
  const cn = new Int32Array(8);
  for (const e of elems) { corners(e, cn); for (const q of cn) { const l = nodeElems.get(q); if (l) l.push(e); else nodeElems.set(q, [e]); } }
  const keepE = new Uint8Array(solid.length);
  const stack: number[] = [];
  const hasConv = (q: number) => Boolean(inp.convH && inp.convH[q]! > 0);
  for (const e of elems) { corners(e, cn); if ([...cn].some((q) => inp.fixedT[q] || hasConv(q))) { keepE[e] = 1; stack.push(e); } }
  if (!stack.length) throw new Error('Add at least one fixed-temperature or convection face: without one the temperature field is undetermined.');
  while (stack.length) {
    const e = stack.pop()!;
    corners(e, cn);
    for (const q of [...cn]) for (const f of nodeElems.get(q) ?? []) if (!keepE[f]) { keepE[f] = 1; stack.push(f); }
  }
  const live = elems.filter((e) => keepE[e]);
  const floating = elems.length - live.length;
  const act = new Int32Array(nn).fill(-1);
  let na = 0;
  for (const e of live) { corners(e, cn); for (const q of cn) if (act[q]! < 0) act[q] = na++; }
  const nd = na;
  const ne = live.length;
  const ed = new Int32Array(ne * 8);
  live.forEach((e, ei) => { corners(e, cn); for (let n = 0; n < 8; n++) ed[ei * 8 + n] = act[cn[n]!]!; });
  const fixedDof = new Uint8Array(nd);
  const b = new Float64Array(nd);
  const Tfix = new Float64Array(nd);
  const cH = new Float64Array(nd);
  const cHT = new Float64Array(nd);
  for (let q = 0; q < nn; q++) {
    const a = act[q]!;
    if (a < 0) continue;
    if (inp.fixedT[q]) { fixedDof[a] = 1; Tfix[a] = inp.tValue[q]!; }
    b[a] = b[a]! + inp.flux[q]!;
    if (inp.convH) cH[a] = cH[a]! + inp.convH[q]!;
    if (inp.convHTinf) cHT[a] = cHT[a]! + inp.convHTinf[q]!;
  }
  // Convert conductivity from W/(m·K) to W/(mm·K): 1 W/(m·K) = 1e-3 W/(mm·K)
  const K = hexConductivity(h, inp.k / 1000);
  const ue = new Float64Array(8);
  const matvec = (x: Float64Array, y: Float64Array, keepFixed = false) => {
    y.fill(0);
    for (let e = 0; e < ne; e++) {
      const o = e * 8;
      for (let r = 0; r < 8; r++) ue[r] = x[ed[o + r]!]!;
      for (let r = 0; r < 8; r++) {
        let s = 0;
        const kr = r * 8;
        for (let c = 0; c < 8; c++) s += K[kr + c]! * ue[c]!;
        y[ed[o + r]!] = y[ed[o + r]!]! + s;
      }
    }
    for (let d = 0; d < nd; d++) if (cH[d]) y[d] = y[d]! + cH[d]! * x[d]!;
    if (!keepFixed) for (let d = 0; d < nd; d++) if (fixedDof[d]) y[d] = 0;
  };
  const diag = new Float64Array(nd);
  for (let e = 0; e < ne; e++) for (let r = 0; r < 8; r++) diag[ed[e * 8 + r]!] = diag[ed[e * 8 + r]!]! + K[r * 8 + r]!;
  for (let d = 0; d < nd; d++) diag[d] = diag[d]! + cH[d]!;
  // move the known temperatures to the RHS: b += cHT - K_fc * T_fixed, then solve the free block
  const x0 = new Float64Array(nd);
  for (let d = 0; d < nd; d++) if (fixedDof[d]) x0[d] = Tfix[d]!;
  const Kx0 = new Float64Array(nd);
  matvec(x0, Kx0, true);
  const rhs = new Float64Array(nd);
  for (let d = 0; d < nd; d++) rhs[d] = fixedDof[d] ? 0 : b[d]! + cHT[d]! - Kx0[d]!;
  const tol = inp.tol ?? 1e-8;
  const maxIter = inp.maxIter ?? Math.max(2000, Math.round(Math.cbrt(ne) * 400));
  const r = new Float64Array(nd), z = new Float64Array(nd), p = new Float64Array(nd), Ap = new Float64Array(nd);
  const x = new Float64Array(nd);
  let bn = 0;
  for (let d = 0; d < nd; d++) bn += fixedDof[d] ? 0 : rhs[d]! * rhs[d]!;
  bn = Math.sqrt(bn) || 1;
  for (let d = 0; d < nd; d++) r[d] = rhs[d]!;
  let rz = 0;
  for (let d = 0; d < nd; d++) { z[d] = r[d]! / (diag[d] || 1); p[d] = z[d]!; rz += r[d]! * z[d]!; }
  let it = 0, rn = 0, iterations = 0, residual = 0, converged = false;
  for (; it < maxIter; it++) {
    rn = 0;
    for (let d = 0; d < nd; d++) rn += r[d]! * r[d]!;
    rn = Math.sqrt(rn) / bn;
    if (rn < tol) { converged = true; break; }
    matvec(p, Ap);
    let pAp = 0;
    for (let d = 0; d < nd; d++) pAp += p[d]! * Ap[d]!;
    if (!(pAp > 0)) break;
    const al = rz / pAp;
    let rz2 = 0;
    for (let d = 0; d < nd; d++) { x[d] = x[d]! + al * p[d]!; r[d] = r[d]! - al * Ap[d]!; z[d] = r[d]! / (diag[d] || 1); rz2 += r[d]! * z[d]!; }
    const be = rz2 / rz;
    rz = rz2;
    for (let d = 0; d < nd; d++) p[d] = z[d]! + be * p[d]!;
    if (onProgress && it % 50 === 0) onProgress(`Solving: iteration ${it}, residual ${rn.toExponential(1)}`, Math.min(0.95, Math.log10(1 / Math.max(rn, 1e-30)) / Math.log10(1 / tol)));
  }
  if (!converged) {
    rn = 0;
    for (let d = 0; d < nd; d++) rn += r[d]! * r[d]!;
    rn = Math.sqrt(rn) / bn;
    converged = rn < tol;
  }
  iterations = it;
  residual = rn;
  // total temperature = fixed value + free solution
  const Tall = new Float64Array(nd);
  for (let d = 0; d < nd; d++) Tall[d] = fixedDof[d] ? Tfix[d]! : x[d]!;
  const KT = new Float64Array(nd);
  matvec(Tall, KT, true);
  let reactionQ = 0, qIn = 0, qOut = 0;
  for (let d = 0; d < nd; d++) {
    if (fixedDof[d]) {
      const q = KT[d]! - cH[d]! * Tall[d]! - b[d]!;
      reactionQ += q;
      if (q > 0) qIn += q; else qOut -= q;
    } else if (cH[d]! > 0) {
      const q = cHT[d]! - cH[d]! * Tall[d]!;
      reactionQ += q;
      if (q > 0) qIn += q; else qOut -= q;
    }
  }
  const heatFlow = Math.max(qIn, qOut);
  const T = new Float32Array(nn);
  const active = new Uint8Array(nn);
  let minT = Infinity, maxT = -Infinity;
  for (let q = 0; q < nn; q++) {
    const a = act[q]!;
    if (a < 0) continue;
    active[q] = 1;
    T[q] = Tall[a]!;
    if (T[q]! < minT) minT = T[q]!;
    if (T[q]! > maxT) maxT = T[q]!;
  }
  if (!Number.isFinite(minT)) { minT = 0; maxT = 0; }
  onProgress?.('Done', 1);
  return { T, active, minT, maxT, iterations, residual, converged, elements: ne, dofs: nd, floating, reactionQ, heatFlow, ms: Date.now() - t0 };
}

export const vonMises = (s: ArrayLike<number>) =>
  Math.sqrt(0.5 * ((s[0]! - s[1]!) ** 2 + (s[1]! - s[2]!) ** 2 + (s[2]! - s[0]!) ** 2) + 3 * (s[3]! ** 2 + s[4]! ** 2 + s[5]! ** 2));

/**
 * Analytical eigenvalues (λ1 ≥ λ2 ≥ λ3) of the 3×3 symmetric Cauchy stress tensor:
 *   [ sxx  txy  tzx ]
 *   [ txy  syy  tyz ]
 *   [ tzx  tyz  szz ]
 */
export function principalStresses(sxx: number, syy: number, szz: number, txy: number, tyz: number, tzx: number): [number, number, number] {
  const p1 = txy * txy + tyz * tyz + tzx * tzx;
  if (p1 === 0) {
    let a = sxx, b = syy, c = szz;
    if (a < b) [a, b] = [b, a];
    if (b < c) [b, c] = [c, b];
    if (a < b) [a, b] = [b, a];
    return [a, b, c];
  }
  const m = (sxx + syy + szz) / 3;
  const dxx = sxx - m, dyy = syy - m, dzz = szz - m;
  const p2 = dxx * dxx + dyy * dyy + dzz * dzz + 2 * p1;
  const p = Math.sqrt(p2 / 6);
  if (!(p > 1e-30)) return [m, m, m];
  const invP = 1 / p;
  const b00 = dxx * invP, b11 = dyy * invP, b22 = dzz * invP;
  const b01 = txy * invP, b12 = tyz * invP, b02 = tzx * invP;
  const detB = b00 * (b11 * b22 - b12 * b12) - b01 * (b01 * b22 - b12 * b02) + b02 * (b01 * b12 - b11 * b02);
  const r = detB * 0.5;
  const phi = r <= -1 ? Math.PI / 3 : r >= 1 ? 0 : Math.acos(r) / 3;
  const l1 = m + 2 * p * Math.cos(phi);
  const l3 = m + 2 * p * Math.cos(phi + (2 * Math.PI) / 3);
  const l2 = 3 * m - l1 - l3;
  return [l1, l2, l3];
}

/** Solves the problem (static: K u = f; modal: K φ = ω² M φ). */
export function solveFea(inp: FeaInput, onProgress?: (msg: string, frac: number) => void): FeaOutput {
  const t0 = Date.now();
  const { nx, ny, nz, h, solid } = inp.grid;
  const NX = nx + 1, NY = ny + 1, NZ = nz + 1, nn = NX * NY * NZ;
  const node = (i: number, j: number, k: number) => i + j * NX + k * NX * NY;
  // elements connected to a support (flood fill through shared nodes)
  const elems: number[] = [];
  for (let e = 0; e < solid.length; e++) if (solid[e]) elems.push(e);
  const corners = (e: number, out: Int32Array) => {
    const i = e % nx, j = Math.floor(e / nx) % ny, k = Math.floor(e / (nx * ny));
    for (let n = 0; n < 8; n++) { const [a, b, c] = NODES[n]!; out[n] = node(i + (a > 0 ? 1 : 0), j + (b > 0 ? 1 : 0), k + (c > 0 ? 1 : 0)); }
  };
  const nodeElems = new Map<number, number[]>();
  const cn = new Int32Array(8);
  for (const e of elems) { corners(e, cn); for (const q of cn) { const l = nodeElems.get(q); if (l) l.push(e); else nodeElems.set(q, [e]); } }
  const keepE = new Uint8Array(solid.length);
  const stack: number[] = [];
  for (const e of elems) { corners(e, cn); if ([...cn].some((q) => inp.fixed[q])) { keepE[e] = 1; stack.push(e); } }
  if (!stack.length) throw new Error('Add at least one fixed support: without one the part can fly away (rigid-body motion).');
  while (stack.length) {
    const e = stack.pop()!;
    corners(e, cn);
    for (const q of [...cn]) for (const f of nodeElems.get(q) ?? []) if (!keepE[f]) { keepE[f] = 1; stack.push(f); }
  }
  const live = elems.filter((e) => keepE[e]);
  const floating = elems.length - live.length;
  // dof numbering
  const act = new Int32Array(nn).fill(-1);
  let na = 0;
  for (const e of live) { corners(e, cn); for (const q of cn) if (act[q]! < 0) act[q] = na++; }
  const nd = na * 3;
  const ne = live.length;
  const ed = new Int32Array(ne * 24);
  live.forEach((e, ei) => { corners(e, cn); for (let n = 0; n < 8; n++) for (let c = 0; c < 3; c++) ed[ei * 24 + n * 3 + c] = act[cn[n]!]! * 3 + c; });
  const fixedDof = new Uint8Array(nd);
  const f = new Float64Array(nd);
  const applied: [number, number, number] = [0, 0, 0];
  for (let q = 0; q < nn; q++) {
    const a = act[q]!;
    if (a < 0) continue;
    for (let c = 0; c < 3; c++) {
      if (inp.fixed[q]! & (1 << c)) fixedDof[a * 3 + c] = 1;
      f[a * 3 + c] = inp.force[q * 3 + c]!;
      applied[c] = applied[c]! + inp.force[q * 3 + c]!;
    }
  }
  const el = hexElement(h, inp.E, inp.nu);
  const K = el.K;
  const ue = new Float64Array(24);
  const matvec = (x: Float64Array, y: Float64Array, keepFixed = false) => {
    y.fill(0);
    for (let e = 0; e < ne; e++) {
      const o = e * 24;
      for (let r = 0; r < 24; r++) ue[r] = x[ed[o + r]!]!;
      for (let r = 0; r < 24; r++) {
        let s = 0;
        const kr = r * 24;
        for (let c = 0; c < 24; c++) s += K[kr + c]! * ue[c]!;
        y[ed[o + r]!] = y[ed[o + r]!]! + s;
      }
    }
    if (!keepFixed) for (let d = 0; d < nd; d++) if (fixedDof[d]) y[d] = 0;
  };
  const diag = new Float64Array(nd);
  for (let e = 0; e < ne; e++) for (let r = 0; r < 24; r++) diag[ed[e * 24 + r]!] = diag[ed[e * 24 + r]!]! + K[r * 24 + r]!;
  const tol = inp.tol ?? 1e-7;
  const maxIter = inp.maxIter ?? Math.max(2000, Math.round(Math.cbrt(ne) * 400));
  const r = new Float64Array(nd), z = new Float64Array(nd), p = new Float64Array(nd), Ap = new Float64Array(nd);
  let iterations = 0, residual = 0, lastConverged = false;
  /** PCG for K x = b (x is the start value and the answer). */
  const pcg = (b: Float64Array, x: Float64Array, tl: number, label: string) => {
    for (let d = 0; d < nd; d++) if (fixedDof[d]) x[d] = 0;
    matvec(x, Ap);
    let bn = 0;
    for (let d = 0; d < nd; d++) { r[d] = fixedDof[d] ? 0 : b[d]! - Ap[d]!; bn += fixedDof[d] ? 0 : b[d]! * b[d]!; }
    bn = Math.sqrt(bn) || 1;
    let rz = 0;
    for (let d = 0; d < nd; d++) { z[d] = r[d]! / (diag[d] || 1); p[d] = z[d]!; rz += r[d]! * z[d]!; }
    let it = 0, rn = 0, ok = false;
    for (; it < maxIter; it++) {
      rn = 0;
      for (let d = 0; d < nd; d++) rn += r[d]! * r[d]!;
      rn = Math.sqrt(rn) / bn;
      if (rn < tl) { ok = true; break; }
      matvec(p, Ap);
      let pAp = 0;
      for (let d = 0; d < nd; d++) pAp += p[d]! * Ap[d]!;
      if (!(pAp > 0)) break;
      const al = rz / pAp;
      let rz2 = 0;
      for (let d = 0; d < nd; d++) { x[d] = x[d]! + al * p[d]!; r[d] = r[d]! - al * Ap[d]!; z[d] = r[d]! / (diag[d] || 1); rz2 += r[d]! * z[d]!; }
      const be = rz2 / rz;
      rz = rz2;
      for (let d = 0; d < nd; d++) p[d] = z[d]! + be * p[d]!;
      if (onProgress && it % 50 === 0) onProgress(`${label}: iteration ${it}, residual ${rn.toExponential(1)}`, Math.min(0.95, Math.log10(1 / Math.max(rn, 1e-30)) / Math.log10(1 / tl)));
    }
    if (!ok) {
      rn = 0;
      for (let d = 0; d < nd; d++) rn += r[d]! * r[d]!;
      rn = Math.sqrt(rn) / bn;
      ok = rn < tl;
    }
    iterations += it;
    residual = rn;
    lastConverged = ok;
    return x;
  };

  const toGrid = (x: Float64Array, scale = 1) => {
    const u = new Float32Array(nn * 3);
    for (let q = 0; q < nn; q++) { const a = act[q]!; if (a >= 0) for (let c = 0; c < 3; c++) u[q * 3 + c] = x[a * 3 + c]! * scale; }
    return u;
  };
  const active = new Uint8Array(nn);
  for (let q = 0; q < nn; q++) if (act[q]! >= 0) active[q] = 1;
  const maxNorm = (x: Float64Array) => { let m = 0; for (let a = 0; a < na; a++) m = Math.max(m, Math.hypot(x[a * 3]!, x[a * 3 + 1]!, x[a * 3 + 2]!)); return m; };

  if (inp.mode === 'modal') {
    const rho = inp.density * 1e-12;
    const M = new Float64Array(nd);
    const me = (rho * h[0] * h[1] * h[2]) / 8;
    for (let e = 0; e < ne; e++) for (let r2 = 0; r2 < 24; r2++) M[ed[e * 24 + r2]!] = M[ed[e * 24 + r2]!]! + me;
    const nm = Math.max(1, Math.min(4, inp.modes ?? 1));
    const found: Float64Array[] = [];
    const lambdas: number[] = [];
    let modalConverged = true;
    const modalTol = Math.min(tol, 1e-8);
    const mdot = (a: Float64Array, b: Float64Array) => { let s = 0; for (let d = 0; d < nd; d++) if (!fixedDof[d]) s += a[d]! * M[d]! * b[d]!; return s; };
    const deflate = (x: Float64Array) => { for (const q of found) { const c = mdot(q, x); for (let d = 0; d < nd; d++) x[d] = x[d]! - c * q[d]!; } };
    for (let m = 0; m < nm; m++) {
      let x = new Float64Array(nd);
      // smooth, deterministic start (bends the part in several directions)
      for (let a = 0; a < na; a++) for (let c = 0; c < 3; c++) x[a * 3 + c] = 1 + 0.3 * Math.sin(a * 0.7 + c * 1.3 + m);
      for (let d = 0; d < nd; d++) if (fixedDof[d]) x[d] = 0;
      deflate(x);
      let nrm = Math.sqrt(mdot(x, x)) || 1;
      for (let d = 0; d < nd; d++) x[d] = x[d]! / nrm;
      let lam = 0, y = new Float64Array(nd), modeOk = false;
      const b = new Float64Array(nd);
      for (let it = 0; it < 60; it++) {
        for (let d = 0; d < nd; d++) b[d] = M[d]! * x[d]!;
        // warm start: y ≈ x / λ
        if (lam > 0) for (let d = 0; d < nd; d++) y[d] = x[d]! / lam;
        pcg(b, y, modalTol, `Mode ${m + 1}`);
        deflate(y);
        const yMx = mdot(y, x), yMy = mdot(y, y);
        const nl = yMx / yMy;
        nrm = Math.sqrt(yMy) || 1;
        x = Float64Array.from(y, (v) => v / nrm);
        onProgress?.(`Mode ${m + 1}: ${(Math.sqrt(Math.max(nl, 0)) / (2 * Math.PI)).toFixed(2)} Hz`, (m + Math.min(1, it / 15)) / nm);
        if (lam > 0 && Math.abs(nl - lam) / Math.max(Math.abs(nl), 1e-30) < 1e-7) { lam = nl; modeOk = lastConverged; break; }
        lam = nl;
      }
      if (!modeOk) modalConverged = false;
      found.push(x);
      lambdas.push(lam);
    }
    const shapes = found.map((x) => toGrid(x, 1 / (maxNorm(x) || 1)));
    return {
      u: shapes[0]!, vm: new Float32Array(nn), active, maxDisp: 1, maxVm: 0, maxVmElem: 0, iterations, residual, converged: modalConverged,
      reaction: [0, 0, 0], applied: [0, 0, 0], elements: ne, dofs: nd, floating,
      freqs: lambdas.map((l) => Math.sqrt(Math.max(0, l)) / (2 * Math.PI)), shapes, ms: Date.now() - t0,
    };
  }

  // ---- static
  const x = pcg(f, new Float64Array(nd), tol, 'Solving');
  const converged = lastConverged;
  // reactions: K u at the supports
  const Ku = new Float64Array(nd);
  matvec(x, Ku, true);
  const reaction: [number, number, number] = [0, 0, 0];
  for (let d = 0; d < nd; d++) if (fixedDof[d]) reaction[d % 3] = reaction[d % 3]! + Ku[d]! - f[d]!;
  // stresses: Gauss points → nodes (extrapolation), averaged
  const sum = new Float64Array(nn * 6), cnt = new Uint16Array(nn);
  const alpha = new Float64Array(9), eps = new Float64Array(6), sig = new Float64Array(6 * 8);
  const ext = new Float64Array(64);
  for (let n = 0; n < 8; n++) for (let g = 0; g < 8; g++) {
    let w = 0.125;
    for (let c = 0; c < 3; c++) w *= 1 + Math.sqrt(3) * NODES[n]![c]! * NODES[g]![c]!;
    ext[n * 8 + g] = w;
  }
  let maxVmElem = 0;
  const D = el.D;
  for (let e = 0; e < ne; e++) {
    const o = e * 24;
    for (let r2 = 0; r2 < 24; r2++) ue[r2] = x[ed[o + r2]!]!;
    for (let a = 0; a < 9; a++) { let s = 0; for (let q = 0; q < 24; q++) s -= el.R[a * 24 + q]! * ue[q]!; alpha[a] = s; }
    for (let g = 0; g < 8; g++) {
      const { B, G } = el.gp[g]!;
      for (let i = 0; i < 6; i++) { let s = 0; for (let q = 0; q < 24; q++) s += B[i * 24 + q]! * ue[q]!; for (let q = 0; q < 9; q++) s += G[i * 9 + q]! * alpha[q]!; eps[i] = s; }
      for (let i = 0; i < 6; i++) { let s = 0; for (let k = 0; k < 6; k++) s += D[i * 6 + k]! * eps[k]!; sig[g * 6 + i] = s; }
    }
    // centre stress = mean of the Gauss points (exact for this element's linear field)
    const sc = new Float64Array(6);
    for (let g = 0; g < 8; g++) for (let i = 0; i < 6; i++) sc[i] = sc[i]! + sig[g * 6 + i]! / 8;
    maxVmElem = Math.max(maxVmElem, vonMises(sc));
    corners(live[e]!, cn);
    for (let n = 0; n < 8; n++) {
      const q = cn[n]!;
      for (let i = 0; i < 6; i++) { let s = 0; for (let g = 0; g < 8; g++) s += ext[n * 8 + g]! * sig[g * 6 + i]!; sum[q * 6 + i] = sum[q * 6 + i]! + s; }
      cnt[q] = cnt[q]! + 1;
    }
  }
  const vm = new Float32Array(nn);
  const sxx = new Float32Array(nn);
  const syy = new Float32Array(nn);
  const szz = new Float32Array(nn);
  const s1 = new Float32Array(nn);
  const s3 = new Float32Array(nn);
  const tauMax = new Float32Array(nn);
  const strainEq = new Float32Array(nn);
  const invE = 1 / Math.max(inp.E, 1e-12);
  let maxVm = 0;
  for (let q = 0; q < nn; q++) {
    if (!cnt[q]) continue;
    const invC = 1 / cnt[q]!;
    const s0 = sum[q * 6]! * invC, s1v = sum[q * 6 + 1]! * invC, s2 = sum[q * 6 + 2]! * invC;
    const s3v = sum[q * 6 + 3]! * invC, s4 = sum[q * 6 + 4]! * invC, s5 = sum[q * 6 + 5]! * invC;
    sxx[q] = s0;
    syy[q] = s1v;
    szz[q] = s2;
    const [p1, , p3] = principalStresses(s0, s1v, s2, s3v, s4, s5);
    s1[q] = p1;
    s3[q] = p3;
    tauMax[q] = 0.5 * (p1 - p3);
    const vmq = vonMises([s0, s1v, s2, s3v, s4, s5]);
    vm[q] = vmq;
    // Isotropic linear elastic von Mises equivalent strain: eps_eq = sigma_vm / E
    strainEq[q] = vmq * invE;
    if (vmq > maxVm) maxVm = vmq;
  }
  onProgress?.('Done', 1);
  return { u: toGrid(x), vm, sxx, syy, szz, s1, s3, tauMax, strainEq, active, maxDisp: maxNorm(x), maxVm, maxVmElem, iterations, residual, converged, reaction, applied, elements: ne, dofs: nd, floating, ms: Date.now() - t0 };
}
