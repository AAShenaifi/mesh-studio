// Flow around a part: a lattice-Boltzmann wind / water tunnel (D3Q19, BGK with a Smagorinsky eddy viscosity),
// bounce-back walls and the momentum-exchange force on the part. Pure TypeScript, runs in a worker.

export interface FlowInput {
  nx: number; ny: number; nz: number;
  /** 1 = solid cell, index x + y·nx + z·nx·ny. Flow runs along +x. */
  solid: Uint8Array;
  /** Inlet speed in lattice units (≤ 0.1) and lattice viscosity. */
  u: number;
  nu: number;
  steps: number;
  /** How the sides behave: the free stream far away, or repeating. */
  sides: 'freestream' | 'periodic';
  smagorinsky: number;
}
export interface FlowOutput {
  /** Speed, pressure (lattice: rho / 3), and 3D velocity components per cell at the end, averaged over the last part of the run. */
  speed: Float32Array;
  pressure: Float32Array;
  ux: Float32Array;
  uy: Float32Array;
  uz: Float32Array;
  /** Average force on the solid (lattice units) over the last third, and its history. */
  force: [number, number, number];
  history: Float32Array;
  frontal: number;
  steps: number;
  stable: boolean;
}

const CX = [0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0];
const CY = [0, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 0, 0, 1, -1, 1, -1];
const CZ = [0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, -1, -1, 1, 1, -1, -1, 1];
const W = [1 / 3, 1 / 18, 1 / 18, 1 / 18, 1 / 18, 1 / 18, 1 / 18, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
const OPP = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17];

export interface FlowShare { f: Float32Array; g: Float32Array; sumU: Float64Array; sumP: Float64Array; sumUx: Float64Array; sumUy: Float64Array; sumUz: Float64Array; z0: number; z1: number; barrier: () => void }

/** One slab of the tunnel (layers z0…z1); with several workers each runs one and they meet at the barrier every step. */
export function flowPart(inp: FlowInput, sh: FlowShare, progress: (f: number) => void = () => {}): { force: [number, number, number]; hist: Float32Array; stable: boolean; avgN: number } {
  const { nx, ny, nz, solid } = inp, N = nx * ny * nz;
  const u0 = Math.min(0.12, Math.max(0.005, inp.u));
  const tau0 = 3 * inp.nu + 0.5, Cs2 = inp.smagorinsky * inp.smagorinsky;
  let f = sh.f, g = sh.g;
  const n0 = sh.z0 * nx * ny, n1 = sh.z1 * nx * ny;
  const feq = (q: number, rho: number, ux: number, uy: number, uz: number) => { const cu = 3 * (CX[q]! * ux + CY[q]! * uy + CZ[q]! * uz), uu = 1.5 * (ux * ux + uy * uy + uz * uz); return W[q]! * rho * (1 + cu + 0.5 * cu * cu - uu); };
  const inlet = new Float32Array(19);
  for (let q = 0; q < 19; q++) inlet[q] = feq(q, 1, u0, 0, 0);
  for (let n = n0; n < n1; n++) for (let q = 0; q < 19; q++) f[n * 19 + q] = solid[n] ? W[q]! : inlet[q]!;
  const { sumU, sumP, sumUx, sumUy, sumUz } = sh;
  sh.barrier();
  const hist = new Float32Array(inp.steps);
  let fx = 0, fy = 0, fz = 0, avgN = 0, stable = true;
  const avgFrom = Math.floor(inp.steps * 0.66);
  const xs = new Int32Array(N), ys = new Int32Array(N), zs = new Int32Array(N);
  for (let n = n0; n < n1; n++) { xs[n] = n % nx; ys[n] = Math.floor(n / nx) % ny; zs[n] = Math.floor(n / (nx * ny)); }
  const inner = new Uint8Array(N), OFF = Int32Array.from(CX.map((c, q) => c + CY[q]! * nx + CZ[q]! * nx * ny)), fl = new Float64Array(19), fe = new Float64Array(19);
  for (let n = n0; n < n1; n++) inner[n] = xs[n]! > 0 && xs[n]! < nx - 1 && ys[n]! > 0 && ys[n]! < ny - 1 && zs[n]! > 0 && zs[n]! < nz - 1 ? 1 : 0;
  for (let step = 0; step < inp.steps; step++) {
    let sx = 0, sy = 0, sz = 0;
    const average = step >= avgFrom;
    for (let n = n0; n < n1; n++) {
      if (solid[n]) continue;
      let rho = 0, mx = 0, my = 0, mz = 0;
      for (let q = 0; q < 19; q++) { const v = f[n * 19 + q]!; fl[q] = v; rho += v; mx += CX[q]! * v; my += CY[q]! * v; mz += CZ[q]! * v; }
      const ux = mx / rho, uy = my / rho, uz = mz / rho, uu = 1.5 * (ux * ux + uy * uy + uz * uz);
      for (let q = 0; q < 19; q++) { const cu = 3 * (CX[q]! * ux + CY[q]! * uy + CZ[q]! * uz); fe[q] = W[q]! * rho * (1 + cu + 0.5 * cu * cu - uu); }
      let tau = tau0;
      if (Cs2 > 0) {
        let pxx = 0, pyy = 0, pzz = 0, pxy = 0, pxz = 0, pyz = 0;
        for (let q = 1; q < 19; q++) { const d = fl[q]! - fe[q]!, cx = CX[q]!, cy = CY[q]!, cz = CZ[q]!; pxx += cx * cx * d; pyy += cy * cy * d; pzz += cz * cz * d; pxy += cx * cy * d; pxz += cx * cz * d; pyz += cy * cz * d; }
        const Q = Math.sqrt(2 * (pxx * pxx + pyy * pyy + pzz * pzz + 2 * (pxy * pxy + pxz * pxz + pyz * pyz)));
        tau = 0.5 * (tau0 + Math.sqrt(tau0 * tau0 + (18 * Cs2 * Q) / rho));
      }
      const om = 1 / tau, keepF = 1 - om;
      if (average) { sumU[n]! += Math.sqrt(ux * ux + uy * uy + uz * uz); sumP[n]! += rho / 3; sumUx[n]! += ux; sumUy[n]! += uy; sumUz[n]! += uz; }
      if (inner[n]) {
        // away from the tunnel walls: the neighbours are a fixed step away
        for (let q = 0; q < 19; q++) {
          const post = fl[q]! * keepF + om * fe[q]!, m = n + OFF[q]!;
          if (solid[m]) { g[n * 19 + OPP[q]!] = post; sx += 2 * post * CX[q]!; sy += 2 * post * CY[q]!; sz += 2 * post * CZ[q]!; }
          else g[m * 19 + q] = post;
        }
        continue;
      }
      const x = xs[n]!, y = ys[n]!, z = zs[n]!;
      for (let q = 0; q < 19; q++) {
        const post = fl[q]! * keepF + om * fe[q]!;
        const X = x + CX[q]!;
        let Y = y + CY[q]!, Z = z + CZ[q]!;
        if (inp.sides === 'periodic') { Y = (Y + ny) % ny; Z = (Z + nz) % nz; }
        if (X < 0 || X >= nx || Y < 0 || Y >= ny || Z < 0 || Z >= nz) continue;
        const m = X + Y * nx + Z * nx * ny;
        if (solid[m]) { g[n * 19 + OPP[q]!] = post; sx += 2 * post * CX[q]!; sy += 2 * post * CY[q]!; sz += 2 * post * CZ[q]!; }
        else g[m * 19 + q] = post;
      }
    }
    sh.barrier();
    // boundaries: inlet and far-field sides take the free stream, the outlet copies its neighbour
    for (let z = sh.z0; z < sh.z1; z++) for (let y = 0; y < ny; y++) {
      const a = y * nx + z * nx * ny;
      for (let q = 0; q < 19; q++) { if (!solid[a]) g[a * 19 + q] = inlet[q]!; const o = a + nx - 1; if (!solid[o]) g[o * 19 + q] = g[(o - 1) * 19 + q]!; }
    }
    if (inp.sides === 'freestream') for (let z = sh.z0; z < sh.z1; z++) for (let y = 0; y < ny; y++) {
      if (y !== 0 && y !== ny - 1 && z !== 0 && z !== nz - 1) continue;
      for (let x = 1; x < nx - 1; x++) { const n = x + y * nx + z * nx * ny; if (!solid[n]) for (let q = 0; q < 19; q++) g[n * 19 + q] = inlet[q]!; }
    }
    for (let n = n0; n < n1; n++) if (solid[n]) for (let q = 0; q < 19; q++) g[n * 19 + q] = W[q]!;
    sh.barrier();
    [f, g] = [g, f];
    hist[step] = sx;
    if (average) { fx += sx; fy += sy; fz += sz; avgN++; }
    if (!Number.isFinite(sx) || Math.abs(sx) > 1e9) stable = false;
    if (step % 25 === 0) progress(step / inp.steps);
  }
  return { force: [fx, fy, fz], hist, stable, avgN };
}

/** Puts the slabs' sums together. */
export function flowResult(inp: FlowInput, parts: Array<ReturnType<typeof flowPart>>, sumU: Float64Array, sumP: Float64Array, sumUx: Float64Array, sumUy: Float64Array, sumUz: Float64Array): FlowOutput {
  const { nx, ny, nz, solid } = inp, N = nx * ny * nz, k = Math.max(1, parts[0]?.avgN ?? 1);
  const speed = new Float32Array(N), pressure = new Float32Array(N), uxo = new Float32Array(N), uyo = new Float32Array(N), uzo = new Float32Array(N);
  for (let n = 0; n < N; n++) { speed[n] = sumU[n]! / k; pressure[n] = sumP[n]! / k; uxo[n] = sumUx[n]! / k; uyo[n] = sumUy[n]! / k; uzo[n] = sumUz[n]! / k; }
  const hist = new Float32Array(inp.steps);
  for (const p of parts) for (let i = 0; i < hist.length; i++) hist[i]! += p.hist[i]!;
  const force: [number, number, number] = [0, 1, 2].map((c) => parts.reduce((a, p) => a + p.force[c]!, 0) / k) as [number, number, number];
  let frontal = 0;
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) { for (let x = 0; x < nx; x++) if (solid[x + y * nx + z * nx * ny]) { frontal++; break; } }
  return { speed, pressure, ux: uxo, uy: uyo, uz: uzo, force, history: hist, frontal, steps: inp.steps, stable: parts.every((p) => p.stable) };
}

export function runFlow(inp: FlowInput, progress: (f: number) => void = () => {}): FlowOutput {
  const N = inp.nx * inp.ny * inp.nz;
  const sh: FlowShare = { f: new Float32Array(19 * N), g: new Float32Array(19 * N), sumU: new Float64Array(N), sumP: new Float64Array(N), sumUx: new Float64Array(N), sumUy: new Float64Array(N), sumUz: new Float64Array(N), z0: 0, z1: inp.nz, barrier: () => {} };
  return flowResult(inp, [flowPart(inp, sh, progress)], sh.sumU, sh.sumP, sh.sumUx, sh.sumUy, sh.sumUz);
}

export interface Fluid { name: string; density: number; viscosity: number }
export const FLUIDS: Fluid[] = [{ name: 'Air (20 °C)', density: 1.204, viscosity: 1.516e-5 }, { name: 'Water (20 °C)', density: 998.2, viscosity: 1.004e-6 }];

/**
 * Sets up the tunnel for a part `length` mm long (along the flow) at `speed` m/s. The lattice cannot resolve very high
 * Reynolds numbers, so the viscosity is raised to what the grid can carry; the result is then an estimate.
 */
export function tunnelScale(lengthMm: number, cells: number, speed: number, fluid: Fluid) {
  const re = (speed * lengthMm * 1e-3) / fluid.viscosity, u = 0.08;
  // the eddy-viscosity model keeps it stable down to tau ≈ 0.5005
  const nuMin = Math.max(0.0012, (u * cells) / 2000);
  const nu = Math.max(nuMin, (u * cells) / re), reSim = (u * cells) / nu;
  return { re, reSim, u, nu };
}
