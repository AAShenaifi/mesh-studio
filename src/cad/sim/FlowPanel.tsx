// Flow study: the part in a wind or water tunnel — drag, lift, the speed around it and the pressure on it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { saveBlob } from '../../features/export/writers';
import * as Dialog from '@radix-ui/react-dialog';
import { Button, NumberInput } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import type { BodyMesh } from '../types';
import { voxelize } from './voxel';
import { FLUIDS, flowResult, tunnelScale, type flowPart, type FlowInput, type FlowOutput } from './flow';
import { colormap, colormapGradientCss } from './SimWorkspace';

type Dir = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';
interface AxisSpec { axis: 0 | 1 | 2; sign: 1 | -1; label: string }
interface FlowBasis { flow: AxisSpec; side: AxisSpec; lift: AxisSpec }

/** Right-handed orthonormal bases (eFlow × eSide = eLift, det = +1) for all 6 world flow directions. */
const FLOW_BASIS: Record<Dir, FlowBasis> = {
  '+x': { flow: { axis: 0, sign: 1, label: '+X' }, side: { axis: 1, sign: 1, label: '+Y' }, lift: { axis: 2, sign: 1, label: '+Z' } },
  '-x': { flow: { axis: 0, sign: -1, label: '−X' }, side: { axis: 1, sign: -1, label: '−Y' }, lift: { axis: 2, sign: 1, label: '+Z' } },
  '+y': { flow: { axis: 1, sign: 1, label: '+Y' }, side: { axis: 0, sign: -1, label: '−X' }, lift: { axis: 2, sign: 1, label: '+Z' } },
  '-y': { flow: { axis: 1, sign: -1, label: '−Y' }, side: { axis: 0, sign: 1, label: '+X' }, lift: { axis: 2, sign: 1, label: '+Z' } },
  '+z': { flow: { axis: 2, sign: 1, label: '+Z' }, side: { axis: 0, sign: 1, label: '+X' }, lift: { axis: 1, sign: 1, label: '+Y' } },
  '-z': { flow: { axis: 2, sign: -1, label: '−Z' }, side: { axis: 0, sign: -1, label: '−X' }, lift: { axis: 1, sign: 1, label: '+Y' } },
};

export interface Tunnel {
  nx: number;
  ny: number;
  nz: number;
  solid: Uint8Array;
  /** Uniform cubic voxel size (mm): hx = hy = hz = cell. */
  cell: number;
  length: number;
  front: number;
  /** World-space labels for tunnel +x (flow), +y (side), and +z (lift). */
  axes: { flow: string; side: string; lift: string };
}

/** The part's isotropic cubic voxels in a right-handed tunnel whose +x is the flow direction. */
export function buildTunnel(bodies: BodyMesh[], res: number, dir: Dir): Tunnel {
  const g = voxelize(bodies, res, true);
  const basis = FLOW_BASIS[dir];
  const dims = [g.nx, g.ny, g.nz];
  const L = dims[basis.flow.axis]!, B = dims[basis.side.axis]!, C = dims[basis.lift.axis]!, big = Math.max(L, B, C);
  const up = Math.max(4, Math.round(big * 1)), down = Math.max(8, Math.round(big * 2.5)), side = Math.max(4, Math.round(big * 0.9));
  const nx = up + L + down, ny = B + 2 * side, nz = C + 2 * side, solid = new Uint8Array(nx * ny * nz);
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    if (!g.solid[i + j * g.nx + k * g.nx * g.ny]) continue;
    const idx = [i, j, k];
    const x = up + (basis.flow.sign > 0 ? idx[basis.flow.axis]! : L - 1 - idx[basis.flow.axis]!);
    const y = side + (basis.side.sign > 0 ? idx[basis.side.axis]! : B - 1 - idx[basis.side.axis]!);
    const z = side + (basis.lift.sign > 0 ? idx[basis.lift.axis]! : C - 1 - idx[basis.lift.axis]!);
    solid[x + y * nx + z * nx * ny] = 1;
  }
  const cell = g.h[0]!;
  return {
    nx, ny, nz, solid, cell, length: L * cell, front: up,
    axes: { flow: basis.flow.label, side: basis.side.label, lift: basis.lift.label },
  };
}

let workers: Worker[] = [];
export const stopFlow = () => { workers.forEach((w) => w.terminate()); workers = []; };
/** Runs the tunnel on every processor core (shared memory), or in one worker where the page cannot share memory. */
export function runFlowWorker(inp: FlowInput, progress: (f: number) => void, cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4): Promise<FlowOutput> {
  stopFlow();
  const mk = () => { const w = new Worker(new URL('./flow.worker.ts', import.meta.url), { type: 'module', name: 'flow' }); workers.push(w); return w; };
  const K = Math.max(1, Math.min(cores - 1 || 1, 12, Math.floor(inp.nz / 3)));
  if (!(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated || K < 2) {
    const w = mk();
    return new Promise((resolve, reject) => {
      w.onmessage = (e: MessageEvent<{ progress?: number; ok?: boolean; out?: FlowOutput; error?: string }>) => {
        if (e.data.progress !== undefined) { progress(e.data.progress); return; }
        stopFlow();
        if (e.data.ok) resolve(e.data.out!); else reject(new Error(e.data.error ?? 'Flow simulation failed'));
      };
      w.onerror = (e) => { stopFlow(); reject(new Error(e.message || 'Flow worker crashed')); };
      w.postMessage({ kind: 'single', inp }, [inp.solid.buffer]);
    });
  }
  const N = inp.nx * inp.ny * inp.nz;
  const f = new SharedArrayBuffer(19 * N * 4), g = new SharedArrayBuffer(19 * N * 4), sums = [0, 1, 2, 3, 4].map(() => new SharedArrayBuffer(N * 8)), ctrl = new SharedArrayBuffer(8);
  const solidS = new SharedArrayBuffer(N); new Uint8Array(solidS).set(inp.solid);
  const shared = { ...inp, solid: new Uint8Array(solidS) };
  const parts: Array<ReturnType<typeof flowPart>> = [];
  return new Promise((resolve, reject) => {
    let left = K;
    for (let id = 0; id < K; id++) {
      const w = mk(), z0 = Math.floor((inp.nz * id) / K), z1 = Math.floor((inp.nz * (id + 1)) / K);
      w.onmessage = (e: MessageEvent<{ progress?: number; ok?: boolean; part?: ReturnType<typeof flowPart>; error?: string }>) => {
        if (e.data.progress !== undefined) { progress(e.data.progress); return; }
        if (!e.data.ok) { stopFlow(); reject(new Error(e.data.error ?? 'Flow simulation failed')); return; }
        parts[id] = e.data.part!;
        if (--left === 0) { stopFlow(); resolve(flowResult(shared, parts, new Float64Array(sums[0]!), new Float64Array(sums[1]!), new Float64Array(sums[2]!), new Float64Array(sums[3]!), new Float64Array(sums[4]!))); }
      };
      w.onerror = (e) => { stopFlow(); reject(new Error(e.message || 'Flow worker crashed')); };
      w.postMessage({ kind: 'part', inp: shared, f, g, sums, ctrl, z0, z1, workers: K, id });
    }
  });
}

export interface FlowResult { out: FlowOutput; tunnel: Tunnel; speed: number; fluid: number; re: number; reSim: number; u: number; drag: number; lift: number; side: number; cd: number; cl: number; cs: number; area: number }

/** Drag, lift and side forces in newtons and dimensionless coefficients from the lattice force. */
export function physical(out: FlowOutput, t: Tunnel, speed: number, fluid: number, u: number) {
  const F = FLUIDS[fluid]!;
  // Isotropic cubic lattice: each projected frontal cell has area cell × cell (mm² -> m²)
  const area = out.frontal * (t.cell * t.cell) * 1e-6;
  const qLat = 0.5 * u * u * Math.max(1, out.frontal);
  const qPhys = 0.5 * F.density * speed * speed * area;
  const cd = out.force[0] / qLat;
  const cs = out.force[1] / qLat;
  const cl = out.force[2] / qLat;
  return { drag: cd * qPhys, side: cs * qPhys, lift: cl * qPhys, cd, cl, cs, area };
}

function fmtMetric(v: number): string {
  if (!Number.isFinite(v)) return '0';
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 1000 || a < 0.01) return v.toExponential(2);
  if (a >= 100) return v.toFixed(1);
  return v.toFixed(2);
}

function exportFlowCsv(r: FlowResult, slicePos: number) {
  const F = FLUIDS[r.fluid]!;
  const { nx, ny, nz, solid } = r.tunnel;
  const velScale = r.speed / (r.u || 1);
  const pScale = F.density * velScale * velScale;
  const zIdx = Math.max(0, Math.min(nz - 1, Math.round((slicePos / 100) * (nz - 1))));
  const yIdx = Math.max(0, Math.min(ny - 1, Math.round((slicePos / 100) * (ny - 1))));

  const lines: string[] = [
    '# Mesh Studio CFD Summary',
    `# Fluid,${F.name}`,
    `# Inlet Speed (m/s),${r.speed}`,
    `# Flow Direction,${r.tunnel.axes.flow}`,
    `# Tunnel Grid,${nx}x${ny}x${nz}`,
    `# Cell Size (mm),${r.tunnel.cell.toFixed(4)}`,
    `# Reynolds Number,${r.re.toExponential(3)}`,
    `# Simulated Re,${r.reSim.toFixed(1)}`,
    `# Frontal Area (mm2),${(r.area * 1e6).toFixed(2)}`,
    `# Drag (N),${r.drag.toPrecision(5)}`,
    `# Lift (N),${r.lift.toPrecision(5)}`,
    `# Side (N),${r.side.toPrecision(5)}`,
    `# Cd,${r.cd.toFixed(4)}`,
    `# Cl,${r.cl.toFixed(4)}`,
    `# Cs,${r.cs.toFixed(4)}`,
    `# Slice Position (%),${slicePos}`,
    '',
    'slice,x,y,z,solid,ux_ms,uy_ms,uz_ms,speed_ms,pressure_pa',
  ];

  const pushCell = (sliceName: string, x: number, y: number, z: number) => {
    const n = x + y * nx + z * nx * ny;
    const isSolid = solid[n] ? 1 : 0;
    const ux = isSolid ? 0 : r.out.ux[n]! * velScale;
    const uy = isSolid ? 0 : r.out.uy[n]! * velScale;
    const uz = isSolid ? 0 : r.out.uz[n]! * velScale;
    const sp = isSolid ? 0 : r.out.speed[n]! * velScale;
    const pr = isSolid ? 0 : (r.out.pressure[n]! - 1 / 3) * pScale;
    lines.push(`${sliceName},${x},${y},${z},${isSolid},${ux.toFixed(4)},${uy.toFixed(4)},${uz.toFixed(4)},${sp.toFixed(4)},${pr.toFixed(3)}`);
  };

  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) pushCell(`top_z${zIdx}`, x, y, zIdx);
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) pushCell(`side_y${yIdx}`, x, yIdx, z);

  saveBlob(`cfd-study-${slicePos}pct.csv`, new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
}

function Slice({
  r,
  axis,
  title,
  slicePos,
  showVectors,
  showStreamlines,
}: {
  r: FlowResult;
  axis: 'z' | 'y';
  title: string;
  slicePos: number;
  showVectors: boolean;
  showStreamlines: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [what, setWhat] = useState<'speed' | 'ux' | 'pressure'>('speed');

  const { lo, hi, layerIdx, layerMax } = useMemo(() => {
    const { ny, nz, solid } = r.tunnel;
    const v = what === 'speed' ? r.out.speed : what === 'ux' ? r.out.ux : r.out.pressure;
    let minV = Infinity, maxV = -Infinity;
    for (let n = 0; n < v.length; n++) if (!solid[n]) {
      const val = v[n]!;
      if (val < minV) minV = val;
      if (val > maxV) maxV = val;
    }
    if (!Number.isFinite(minV)) { minV = 0; maxV = 1; }
    const dim = axis === 'z' ? nz : ny;
    const idx = Math.max(0, Math.min(dim - 1, Math.round((slicePos / 100) * (dim - 1))));
    return { lo: minV, hi: maxV, layerIdx: idx, layerMax: dim - 1 };
  }, [r, axis, what, slicePos]);

  const physScale = useMemo(() => {
    const F = FLUIDS[r.fluid]!;
    const velScale = r.speed / (r.u || 1);
    if (what === 'pressure') {
      const pScale = F.density * velScale * velScale;
      const pLo = (lo - 1 / 3) * pScale;
      const pHi = (hi - 1 / 3) * pScale;
      return { lo: pLo, mid: 0.5 * (pLo + pHi), hi: pHi, unit: 'Pa' };
    }
    const vLo = lo * velScale;
    const vHi = hi * velScale;
    return { lo: vLo, mid: 0.5 * (vLo + vHi), hi: vHi, unit: 'm/s' };
  }, [r, what, lo, hi]);

  useEffect(() => {
    const cv = ref.current; if (!cv) return;
    const { nx, ny, nz, solid } = r.tunnel, H = axis === 'z' ? ny : nz;
    const scale = Math.max(4, Math.min(12, Math.floor(720 / Math.max(1, nx))));
    cv.width = nx * scale;
    cv.height = H * scale;
    const g = cv.getContext('2d')!;

    // Render crisp pixelated field onto an offscreen canvas first
    const off = document.createElement('canvas');
    off.width = nx;
    off.height = H;
    const og = off.getContext('2d')!;
    const img = og.createImageData(nx, H);
    const v = what === 'speed' ? r.out.speed : what === 'ux' ? r.out.ux : r.out.pressure;
    const cellIdx = (x: number, vCoord: number) =>
      axis === 'z' ? x + vCoord * nx + layerIdx * nx * ny : x + layerIdx * nx + vCoord * nx * ny;

    for (let row = 0; row < H; row++) {
      const vCoord = H - 1 - row;
      for (let x = 0; x < nx; x++) {
        const n = cellIdx(x, vCoord);
        const c = solid[n] ? [0.15, 0.13, 0.18] : colormap((v[n]! - lo) / (hi - lo || 1));
        img.data.set([c[0]! * 255, c[1]! * 255, c[2]! * 255, 255], (row * nx + x) * 4);
      }
    }
    og.putImageData(img, 0, 0);

    g.imageSmoothingEnabled = false;
    g.drawImage(off, 0, 0, cv.width, cv.height);

    const vComp = axis === 'z' ? r.out.uy : r.out.uz;

    // 2D Streamlines (RK2 integration with bilinear velocity interpolation)
    if (showStreamlines) {
      const sampleVel = (px: number, pv: number): [number, number] | null => {
        if (px < 0 || px > nx - 1 || pv < 0 || pv > H - 1) return null;
        const x0 = Math.floor(px), v0 = Math.floor(pv);
        const x1 = Math.min(nx - 1, x0 + 1), v1 = Math.min(H - 1, v0 + 1);
        const fx = px - x0, fv = pv - v0;
        const n00 = cellIdx(x0, v0), n10 = cellIdx(x1, v0), n01 = cellIdx(x0, v1), n11 = cellIdx(x1, v1);
        if (solid[n00] || solid[n10] || solid[n01] || solid[n11]) return null;
        const ux =
          (1 - fx) * (1 - fv) * r.out.ux[n00]! +
          fx * (1 - fv) * r.out.ux[n10]! +
          (1 - fx) * fv * r.out.ux[n01]! +
          fx * fv * r.out.ux[n11]!;
        const vv =
          (1 - fx) * (1 - fv) * vComp[n00]! +
          fx * (1 - fv) * vComp[n10]! +
          (1 - fx) * fv * vComp[n01]! +
          fx * fv * vComp[n11]!;
        return [ux, vv];
      };

      const seeds = Math.max(8, Math.min(18, Math.round(H * 0.6)));
      const ds = 0.35;
      const maxSteps = Math.round(nx * 4.5);
      const paths: Array<Array<[number, number]>> = [];

      for (let s = 0; s < seeds; s++) {
        let px = 0.5;
        let pv = 0.5 + ((s + 0.5) / seeds) * (H - 1);
        const pts: Array<[number, number]> = [[(px + 0.5) * scale, (H - 0.5 - pv) * scale]];
        for (let step = 0; step < maxSteps; step++) {
          const v1 = sampleVel(px, pv);
          if (!v1) break;
          const m1 = Math.hypot(v1[0], v1[1]);
          if (m1 < 1e-5) break;
          const mx = px + (v1[0] / m1) * (ds * 0.5);
          const mv = pv + (v1[1] / m1) * (ds * 0.5);
          const v2 = sampleVel(mx, mv);
          if (!v2) break;
          const m2 = Math.hypot(v2[0], v2[1]);
          if (m2 < 1e-5) break;
          px += (v2[0] / m2) * ds;
          pv += (v2[1] / m2) * ds;
          if (px < 0 || px >= nx - 1 || pv < 0 || pv >= H - 1) break;
          pts.push([(px + 0.5) * scale, (H - 0.5 - pv) * scale]);
        }
        if (pts.length > 2) paths.push(pts);
      }

      g.save();
      g.lineCap = 'round';
      g.lineJoin = 'round';
      for (const pass of [0, 1]) {
        g.strokeStyle = pass === 0 ? 'rgba(0, 0, 0, 0.42)' : 'rgba(255, 255, 255, 0.88)';
        g.lineWidth = pass === 0 ? 2.6 : 1.3;
        for (const pts of paths) {
          g.beginPath();
          g.moveTo(pts[0]![0], pts[0]![1]);
          for (let i = 1; i < pts.length; i++) g.lineTo(pts[i]![0], pts[i]![1]);
          g.stroke();
        }
      }
      g.restore();
    }

    // Velocity Vector Arrows
    if (showVectors) {
      const stride = Math.max(2, Math.round(Math.max(nx, H) / 22));
      const maxRef = Math.max(r.u * 1.4, 1e-5);
      const maxLen = stride * scale * 0.78;
      g.save();
      g.lineCap = 'round';
      for (let vCoord = Math.floor(stride / 2); vCoord < H; vCoord += stride) {
        for (let x = Math.floor(stride / 2); x < nx; x += stride) {
          const n = cellIdx(x, vCoord);
          if (solid[n]) continue;
          const vx = r.out.ux[n]!, vv = vComp[n]!;
          const mag = Math.hypot(vx, vv);
          if (mag < 1e-5) continue;
          const len = Math.max(maxLen * 0.25, Math.min(maxLen, (mag / maxRef) * maxLen));
          const cx = (x + 0.5) * scale;
          const cy = (H - 0.5 - vCoord) * scale;
          const dx = (vx / mag) * len;
          const dy = -(vv / mag) * len;
          const x1 = cx - dx * 0.45, y1 = cy - dy * 0.45;
          const x2 = cx + dx * 0.55, y2 = cy + dy * 0.55;
          const ang = Math.atan2(dy, dx);
          const head = Math.max(3, Math.min(6, len * 0.35));

          for (const pass of [0, 1]) {
            g.strokeStyle = pass === 0 ? 'rgba(0, 0, 0, 0.55)' : 'rgba(240, 252, 255, 0.92)';
            g.lineWidth = pass === 0 ? 2.4 : 1.2;
            g.beginPath();
            g.moveTo(x1, y1);
            g.lineTo(x2, y2);
            g.lineTo(x2 - head * Math.cos(ang - 0.55), y2 - head * Math.sin(ang - 0.55));
            g.moveTo(x2, y2);
            g.lineTo(x2 - head * Math.cos(ang + 0.55), y2 - head * Math.sin(ang + 0.55));
            g.stroke();
          }
        }
      }
      g.restore();
    }
  }, [r, axis, what, lo, hi, layerIdx, showVectors, showStreamlines]);

  const savePng = () => {
    const cv = ref.current;
    if (!cv) return;
    const a = document.createElement('a');
    a.href = cv.toDataURL('image/png');
    a.download = `cfd-slice-${axis}-${what}-${slicePos}pct.png`;
    a.click();
  };

  return (
    <figure className="m-0 flex flex-col gap-1">
      <figcaption className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
        <span>{title} <span className="font-mono text-[11px] text-faint">({layerIdx}/{layerMax}, {slicePos}%)</span></span>
        <div className="flex items-center gap-1.5">
          <select className="rounded border border-line bg-surface-2 px-1 text-[11.5px]" data-testid={`flow-slice-field-${axis}`} value={what} onChange={(e) => setWhat(e.target.value as 'speed' | 'ux' | 'pressure')}>
            <option value="speed">Speed</option>
            <option value="ux">Streamwise (Ux)</option>
            <option value="pressure">Pressure</option>
          </select>
          <button type="button" data-testid={`cfd-save-png-${axis}`} onClick={savePng} className="rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-fg hover:bg-surface-3">
            Save PNG
          </button>
        </div>
      </figcaption>
      <canvas ref={ref} data-testid={`flow-slice-${axis}`} className="w-full rounded border border-line" />
      <div className="flex flex-col gap-0.5" data-testid={`cfd-colorbar-${axis}`}>
        <div className="h-2 w-full rounded-sm border border-line/60" style={{ background: colormapGradientCss('rainbow', false, 'to right') }} />
        <div className="flex items-center justify-between font-mono text-[10.5px] text-muted">
          <span>{fmtMetric(physScale.lo)} {physScale.unit}</span>
          <span>{fmtMetric(physScale.mid)} {physScale.unit}</span>
          <span>{fmtMetric(physScale.hi)} {physScale.unit}</span>
        </div>
      </div>
      <span className="text-[10.5px] text-faint">Flow from left to right ({r.tunnel.axes.flow}). Blue {what === 'speed' ? 'slow' : what === 'ux' ? 'reverse / slow' : 'low'}, red {what === 'speed' ? 'fast' : what === 'ux' ? 'fast forward' : 'high'}.</span>
    </figure>
  );
}

export function FlowDialog({ bodies, onClose }: { bodies: BodyMesh[]; onClose: () => void }) {
  const [fluid, setFluid] = useState(0);
  const [speed, setSpeed] = useState(10);
  const [dir, setDir] = useState<Dir>('+x');
  const [res, setRes] = useState(18);
  const [steps, setSteps] = useState(0);
  const [sides, setSides] = useState<'freestream' | 'periodic'>('freestream');
  const [smagorinsky, setSmagorinsky] = useState(0.17);
  const [prog, setProg] = useState<number | null>(null);
  const [res2, setRes2] = useState<FlowResult | null>(null);
  const [err, setErr] = useState('');
  const [slicePos, setSlicePos] = useState(50);
  const [showVectors, setShowVectors] = useState(false);
  const [showStreamlines, setShowStreamlines] = useState(false);
  const tunnel = useMemo(() => (bodies.length ? buildTunnel(bodies, res, dir) : null), [bodies, res, dir]);
  const sc = tunnel ? tunnelScale(tunnel.length, Math.round(tunnel.length / tunnel.cell), speed, FLUIDS[fluid]!) : null;
  const autoSteps = tunnel && sc ? Math.round((2.2 * tunnel.nx) / sc.u) : 0;
  const run = async () => {
    if (!tunnel || !sc) return;
    setErr(''); setRes2(null); setProg(0);
    try {
      const out = await runFlowWorker({ nx: tunnel.nx, ny: tunnel.ny, nz: tunnel.nz, solid: tunnel.solid.slice(), u: sc.u, nu: sc.nu, steps: steps || autoSteps, sides, smagorinsky }, setProg);
      if (!out.stable) throw new Error('The flow became unstable. Use a finer grid or a lower speed.');
      setRes2({ out, tunnel, speed, fluid, re: sc.re, reSim: sc.reSim, u: sc.u, ...physical(out, tunnel, speed, fluid, sc.u) });
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setProg(null); }
  };
  const cells = tunnel ? tunnel.nx * tunnel.ny * tunnel.nz : 0;
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content aria-describedby={undefined} data-testid="flow-dialog" className="fixed inset-4 z-50 grid grid-cols-[280px_1fr] gap-3 overflow-hidden rounded-xl border border-line bg-surface p-3 text-[12.5px]">
          <div className="flex flex-col gap-1.5 overflow-y-auto">
            <div className="flex items-center justify-between"><Dialog.Title className="m-0 text-base font-extrabold">Flow (wind / water tunnel)</Dialog.Title><button type="button" aria-label="Close" onClick={onClose}><Ico name="close" size={14} /></button></div>
            <label className="flex items-center justify-between"><span className="text-muted">Fluid</span><select className="rounded border border-line bg-surface-2 px-1" data-testid="flow-fluid" value={fluid} onChange={(e) => setFluid(+e.target.value)}>{FLUIDS.map((f, i) => <option key={f.name} value={i}>{f.name}</option>)}</select></label>
            <label className="flex items-center justify-between"><span className="text-muted">Speed (m/s)</span><span className="w-[80px]"><NumberInput compact value={speed} min={0.001} max={300} label="Speed" onCommit={setSpeed} /></span></label>
            <label className="flex items-center justify-between"><span className="text-muted">Flow goes toward</span><select className="rounded border border-line bg-surface-2 px-1" data-testid="flow-dir" value={dir} onChange={(e) => setDir(e.target.value as Dir)}>{['+x', '-x', '+y', '-y', '+z', '-z'].map((d) => <option key={d} value={d}>{d.toUpperCase()}</option>)}</select></label>
            <label className="flex items-center justify-between"><span className="text-muted">Cells across the part</span><span className="w-[80px]"><NumberInput compact value={res} min={6} max={48} integer label="Cells" onCommit={setRes} /></span></label>
            <label className="flex items-center justify-between"><span className="text-muted">Steps (0 = auto {autoSteps})</span><span className="w-[80px]"><NumberInput compact value={steps} min={0} max={200000} integer label="Steps" onCommit={setSteps} /></span></label>
            <label className="flex items-center justify-between"><span className="text-muted">Side boundaries</span><select className="rounded border border-line bg-surface-2 px-1" data-testid="flow-sides" value={sides} onChange={(e) => setSides(e.target.value as 'freestream' | 'periodic')}><option value="freestream">Freestream</option><option value="periodic">Periodic</option></select></label>
            <label className="flex items-center justify-between"><span className="text-muted">Smagorinsky Cs</span><span className="w-[80px]"><NumberInput compact value={smagorinsky} min={0} max={0.5} label="Smagorinsky Cs" onCommit={setSmagorinsky} /></span></label>
            {tunnel && sc && <p className="m-0 text-[11.5px] text-faint">Tunnel {tunnel.nx} × {tunnel.ny} × {tunnel.nz} = {(cells / 1000).toFixed(0)} k cubic cells of {tunnel.cell.toFixed(2)} mm. Reynolds number {sc.re.toExponential(2)}{sc.reSim < sc.re * 0.99 ? `; the grid carries ${sc.reSim.toFixed(0)}, so the numbers are an estimate` : ''}.</p>}
            {prog !== null ? <div className="flex items-center gap-2"><progress className="flex-1" max={1} value={prog} /><Button onClick={() => { stopFlow(); setProg(null); }}>Stop</Button></div> : <Button variant="primary" data-testid="flow-run" disabled={!tunnel || cells > 4e6} onClick={() => void run()}>Run</Button>}
            {cells > 4e6 && <p className="m-0 text-err">Too many cells: use fewer cells across the part.</p>}
            {err && <p role="alert" className="m-0 text-err">{err}</p>}
            {res2 && <div className="rounded-md border border-line p-2" data-testid="flow-result">
              <b>Forces on the part</b><br />
              Drag ({res2.tunnel.axes.flow}) {res2.drag.toPrecision(3)} N<br />
              Lift ({res2.tunnel.axes.lift}) {res2.lift.toPrecision(3)} N<br />
              Side ({res2.tunnel.axes.side}) {res2.side.toPrecision(3)} N<br />
              <span className="font-mono text-[11.5px] text-muted">Cd {res2.cd.toFixed(2)} · Cl {res2.cl.toFixed(2)} · Cs {res2.cs.toFixed(2)}</span><br />
              <span className="text-muted">Frontal area {(res2.area * 1e6).toFixed(0)} mm²</span>
            </div>}
            <p className="m-0 text-[11px] text-warn">An estimate for comparing shapes. Real wind tunnel or certified CFD numbers can differ, most of all at high speed (turbulence) and for thin parts.</p>
          </div>
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            {res2 ? <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-[11.5px]">
                <label className="flex items-center gap-2">
                  <span className="text-muted">Slice position</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={slicePos}
                    data-testid="cfd-slice-pos"
                    onChange={(e) => setSlicePos(+e.target.value)}
                    className="w-28 accent-accent"
                  />
                  <span className="w-8 font-mono text-[11px] text-fg">{slicePos}%</span>
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex cursor-pointer items-center gap-1 text-muted">
                    <input type="checkbox" data-testid="cfd-vectors" checked={showVectors} onChange={(e) => setShowVectors(e.target.checked)} />
                    <span>Vectors</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-1 text-muted">
                    <input type="checkbox" data-testid="cfd-streamlines" checked={showStreamlines} onChange={(e) => setShowStreamlines(e.target.checked)} />
                    <span>Streamlines</span>
                  </label>
                  <Button data-testid="cfd-export-csv" onClick={() => exportFlowCsv(res2, slicePos)}>Export CSV</Button>
                </div>
              </div>
              <Slice r={res2} axis="z" slicePos={slicePos} showVectors={showVectors} showStreamlines={showStreamlines} title={`Plane ${res2.tunnel.axes.flow} × ${res2.tunnel.axes.side} (along ${res2.tunnel.axes.lift})`} />
              <Slice r={res2} axis="y" slicePos={slicePos} showVectors={showVectors} showStreamlines={showStreamlines} title={`Plane ${res2.tunnel.axes.flow} × ${res2.tunnel.axes.lift} (along ${res2.tunnel.axes.side})`} />
              <History r={res2} />
            </> : <div className="grid flex-1 place-items-center text-muted">Choose the fluid, speed and direction, then press Run.</div>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function History({ r }: { r: FlowResult }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current; if (!cv) return;
    const h = r.out.history, W = cv.clientWidth, H = 90; cv.width = W * 2; cv.height = H * 2;
    const g = cv.getContext('2d')!; g.scale(2, 2); g.clearRect(0, 0, W, H);
    const tail = Array.from(h.slice(Math.floor(h.length * 0.2)));
    const lo = Math.min(...tail), hi = Math.max(...tail);
    g.strokeStyle = '#4dd1ff'; g.beginPath();
    h.forEach((v, i) => { const x = (i / h.length) * W, y = H - 6 - ((v - lo) / (hi - lo || 1)) * (H - 12); if (i) g.lineTo(x, Math.max(0, Math.min(H, y))); else g.moveTo(x, y); });
    g.stroke(); g.fillStyle = '#aaa'; g.font = '11px sans-serif'; g.fillText('Drag while the flow settles (the average of the last third counts)', 4, 12);
  }, [r]);
  return <canvas ref={ref} className="h-[90px] w-full rounded border border-line" />;
}
