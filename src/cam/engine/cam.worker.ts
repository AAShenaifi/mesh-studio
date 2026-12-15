/// <reference lib="webworker" />
// CAM worker: holds the part (manifold-3d + BVH) and generates toolpaths off the main thread.
import Module, { type Manifold, type ManifoldToplevel } from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { weld } from '../../geometry/meshOps';
import { cutterOf, DropMesh, profile } from './dropcutter';
import { detectHoles, flatHeights, runOp, stockInfo, tiltPoints, turnedStock, turnPoints, type Ctx, type Curve } from './ops';
import type { Hole, Op, OpResult, Setup, Tool } from '../types';

let wasmP: Promise<ManifoldToplevel> | null = null;
const wasm = () => (wasmP ??= Module({ locateFile: () => wasmUrl }).then((m) => { m.setup(); return m; }));

interface PartState { key: string; mesh: DropMesh; part: Manifold | null; partError: string; holes: Hole[]; flats: number[] }
let state: PartState | null = null;
let source: Float32Array | null = null;
/** The part turned about the rotary axis, per angle. */
const turnedParts = new Map<string, PartState>();

export type CamRequest =
  | { id: number; type: 'part'; key: string; positions: Float32Array }
  | { id: number; type: 'compute'; setup: Setup; ops: Op[]; tools: Tool[]; curves: Record<string, Curve[]> }
  | { id: number; type: 'clearance'; pts: Float32Array; tool: Tool; stride: number; mode: 'ball' | 'heightfield' }
  | { id: number; type: 'testPart'; spec: TestSpec };

/** Tiny CSG description for building test parts: boxes and cylinders, added or subtracted in order. */
export type TestSpec = Array<{ op: 'add' | 'sub'; kind: 'box' | 'cyl' | 'sphere'; at: [number, number, number]; size: [number, number, number]; segs?: number }>;

const post = (msg: unknown, tr: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, tr);

async function buildPart(key: string, positions: Float32Array): Promise<PartState> {
  const M = await wasm();
  const mesh = new DropMesh(positions);
  let part: Manifold | null = null;
  let partError = '';
  try {
    const { index, verts, count } = weld(positions, 1e-5);
    const m = new M.Mesh({ numProp: 3, vertProperties: verts.slice(0, count * 3), triVerts: index });
    m.merge();
    part = new M.Manifold(m);
    if (part.status() !== 'NoError') { partError = `The part is not watertight (${part.status()}) — 2.5D operations need a closed solid. Repair it in the Model tab.`; part.delete(); part = null; }
  } catch (e) {
    partError = `The part is not watertight — 2.5D operations need a closed solid (${e instanceof Error ? e.message : String(e)}).`;
    part = null;
  }
  const mem: Array<{ delete(): void }> = [];
  const track = <T extends { delete(): void }>(x: T) => { mem.push(x); return x; };
  let holes: Hole[] = [];
  try { if (part) holes = detectHoles(part, track, mesh.min[2], mesh.max[2]); } finally { mem.forEach((x) => x.delete()); }
  return { key, mesh, part, partError, holes, flats: flatHeights(positions) };
}

async function setPart(key: string, positions: Float32Array) {
  const next = await buildPart(key, positions);
  state?.part?.delete();
  for (const t of turnedParts.values()) t.part?.delete();
  turnedParts.clear();
  source = positions;
  state = next;
  return { holes: state.holes, flats: state.flats, partError: state.partError, min: state.mesh.min, max: state.mesh.max };
}

async function partAt(deg: number, degC: number, o: [number, number, number]): Promise<PartState> {
  const a = ((deg % 360) + 360) % 360, c = ((degC % 360) + 360) % 360;
  if ((Math.abs(a) < 1e-9 && Math.abs(c) < 1e-9) || !source) return state!;
  const k = `${a}|${c}|${o}`;
  const hit = turnedParts.get(k);
  if (hit) return hit;
  if (turnedParts.size >= 24) { const [old, t] = turnedParts.entries().next().value!; t.part?.delete(); turnedParts.delete(old); }
  // three-mesh-bvh keeps the array it is given: it gets its own copy
  const p = await buildPart(k, tiltPoints(source, a, c, o));
  turnedParts.set(k, p);
  return p;
}

async function compute(setup: Setup, ops: Op[], tools: Tool[], curves: Record<string, Curve[]>) {
  const M = await wasm();
  if (!state) throw new Error('No part loaded.');
  const st = state;
  const stock = stockInfo(setup, st.mesh.min, st.mesh.max);
  const results: Record<string, OpResult> = {};
  for (const op of ops) {
    const tool = tools.find((t) => t.id === op.toolId);
    const mem: Array<{ delete(): void }> = [];
    try {
      const rot = setup.rotary.on;
      const c5 = rot && setup.rotary.five ? op.index2 : 0, tilted = rot && (op.index || c5);
      const p = tilted ? await partAt(op.index, c5, stock.origin) : st;
      const own = tilted ? turnedStock(stock, setup, op.index, c5) : stock;
      const ctx: Ctx = { M, part: p.part, partError: p.partError, mesh: p.mesh, stock: own, setup, holes: p.holes, flats: p.flats, curves: curves[op.id] ?? [], rest: tools.find((t) => t.id === op.restTool), track: (x) => { mem.push(x); return x; } };
      if (op.image) ctx.pixels = Uint8Array.from(atob(op.image.data), (c) => c.charCodeAt(0));
      // turning needs room for the whole swing of the stock, not only for this face
      if (rot) ctx.stock = { ...own, max: [own.max[0], own.max[1], own.max[2]] };
      if (op.wrap) {
        if (!rot) throw new Error('Wrapping needs the rotary axis (Setup).');
        if (!['engrave', 'cut2d', 'raster', 'rotary'].includes(op.type)) throw new Error('Only engraving and laser work can be wrapped.');
        if (op.index || c5) throw new Error('A wrapped operation starts at 0°. Set its angle to 0.');
      }
      if (op.type === 'rotary') {
        if (!rot || !op.wrap) throw new Error('Switch the 4th axis on first (Rotary axis).');
        const near = new Map<number, DropMesh>();
        ctx.turned = (deg) => { let m = near.get(deg); if (!m) { near.clear(); m = new DropMesh(turnPoints(source!, deg, stock.origin[1], stock.origin[2])); near.set(deg, m); } return m; };
      }
      if (!tool) throw new Error('Pick a tool for this operation.');
      results[op.id] = runOp(ctx, op, tool);
    } catch (e) {
      results[op.id] = { opId: op.id, pts: new Float32Array(0), kind: new Uint8Array(0), warnings: [], error: e instanceof Error ? e.message : String(e), feedLen: 0, rapidLen: 0, ms: 0 };
    } finally {
      mem.forEach((x) => { try { x.delete(); } catch { /* already freed */ } });
    }
  }
  return { results, stock };
}

/**
 * Gouge check of a path against the part: 'ball' = exact distance from the ball centre to the mesh minus R
 * (negative = gouge); 'heightfield' = the tool's bottom surface sampled against the part's top surface.
 */
function clearance(pts: Float32Array, tool: Tool, stride: number, mode: 'ball' | 'heightfield') {
  if (!state) throw new Error('No part loaded.');
  const c = cutterOf(tool);
  let worst = Infinity, at = -1, sum = 0, cnt = 0;
  for (let i = 0; i < pts.length / 3; i += Math.max(1, stride)) {
    const x = pts[i * 3]!, y = pts[i * 3 + 1]!, z = pts[i * 3 + 2]!;
    let v: number;
    if (mode === 'ball') v = state.mesh.distance(x, y, z + c.R, c.R + 5) - c.R;
    else {
      v = Infinity;
      for (const fr of [0, 0.25, 0.5, 0.75, 0.95]) {
        const n = fr === 0 ? 1 : 16;
        for (let k = 0; k < n; k++) {
          const d = c.R * fr, a = (k / n) * 2 * Math.PI;
          const sz = state.mesh.surfaceZ(x + Math.cos(a) * d, y + Math.sin(a) * d);
          if (Number.isFinite(sz)) v = Math.min(v, z + profile(c, d) - sz);
        }
      }
    }
    if (v < worst) { worst = v; at = i; }
    if (Number.isFinite(v)) { sum += v; cnt++; }
  }
  return { worst, at, mean: cnt ? sum / cnt : NaN };
}

async function testPart(spec: TestSpec) {
  const M = await wasm();
  let acc: Manifold | null = null;
  const mem: Manifold[] = [];
  for (const s of spec) {
    let m: Manifold;
    if (s.kind === 'box') m = M.Manifold.cube(s.size, false).translate(s.at);
    else if (s.kind === 'sphere') m = M.Manifold.sphere(s.size[0], s.segs ?? 64).translate(s.at);
    else m = M.Manifold.cylinder(s.size[2], s.size[0], s.size[0], s.segs ?? 64, false).translate(s.at);
    mem.push(m);
    acc = acc ? (s.op === 'add' ? acc.add(m) : acc.subtract(m)) : m;
    mem.push(acc);
  }
  if (!acc) throw new Error('empty spec');
  const g = acc.getMesh();
  const out = new Float32Array(g.numTri * 9);
  for (let t = 0; t < g.numTri; t++) for (let k = 0; k < 3; k++) {
    const v = g.triVerts[t * 3 + k]!;
    for (let j = 0; j < 3; j++) out[t * 9 + k * 3 + j] = g.vertProperties[v * g.numProp + j]!;
  }
  const vol = acc.volume();
  mem.forEach((m) => { try { m.delete(); } catch { /* shared */ } });
  return { positions: out, volume: vol };
}

self.onmessage = async (e: MessageEvent<CamRequest>) => {
  const req = e.data;
  try {
    if (req.type === 'part') post({ id: req.id, ok: true, result: await setPart(req.key, req.positions) });
    else if (req.type === 'compute') {
      const r = await compute(req.setup, req.ops, req.tools, req.curves);
      const tr: Transferable[] = [];
      for (const x of Object.values(r.results)) { tr.push(x.pts.buffer as ArrayBuffer, x.kind.buffer as ArrayBuffer); if (x.power) tr.push(x.power.buffer as ArrayBuffer); }
      post({ id: req.id, ok: true, result: r }, tr);
    } else if (req.type === 'clearance') post({ id: req.id, ok: true, result: clearance(req.pts, req.tool, req.stride, req.mode) });
    else if (req.type === 'testPart') { const r = await testPart(req.spec); post({ id: req.id, ok: true, result: r }, [r.positions.buffer]); }
  } catch (err) {
    post({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
