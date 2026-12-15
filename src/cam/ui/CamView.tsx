// 3D view of the CAM job: part, stock, work origin, toolpaths (rapid / feed / plunge colours), the tool during
// playback, the material-removal stock and collision markers.
import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { GizmoHelper, GizmoViewport, OrbitControls } from '@react-three/drei';
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Vector3, type Mesh } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import { activeOps, live, setTime, stockPreview, useCam } from '../store';
import { positionAt } from '../engine/sim';
import { cutterOf, profile } from '../engine/dropcutter';
import { CylSim } from '../engine/rotarySim';
import { fixtureBoxes } from '../check';
import { PLUNGE, RAPID, type StockInfo } from '../types';

function PartMesh() {
  const part = useCam((s) => s.part);
  const show = useCam((s) => s.show);
  const geo = useMemo(() => {
    if (!part) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(part.positions, 3));
    g.computeVertexNormals();
    return g;
  }, [part]);
  useEffect(() => () => geo?.dispose(), [geo]);
  if (!geo || !show.model) return null;
  return (
    <mesh geometry={geo} renderOrder={1}>
      <meshStandardMaterial color="#9b86b3" metalness={0.05} roughness={0.7} transparent={show.sim} opacity={show.sim ? 0.25 : 1} depthWrite={!show.sim} side={DoubleSide} />
    </mesh>
  );
}

function stockLines(s: StockInfo): Float32Array {
  const out: number[] = [];
  const seg = (a: number[], b: number[]) => out.push(...a, ...b);
  if (s.kind === 'box') {
    const [x0, y0, z0] = s.min, [x1, y1, z1] = s.max;
    const c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const;
    for (let i = 0; i < 4; i++) {
      const a = c[i]!, b = c[(i + 1) % 4]!;
      seg([a[0], a[1], z0], [b[0], b[1], z0]);
      seg([a[0], a[1], z1], [b[0], b[1], z1]);
      seg([a[0], a[1], z0], [a[0], a[1], z1]);
    }
  } else {
    const n = 64;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      for (const z of [s.min[2], s.max[2]]) seg([s.cx + s.r * Math.cos(a0), s.cy + s.r * Math.sin(a0), z], [s.cx + s.r * Math.cos(a1), s.cy + s.r * Math.sin(a1), z]);
      if (i % 8 === 0) seg([s.cx + s.r * Math.cos(a0), s.cy + s.r * Math.sin(a0), s.min[2]], [s.cx + s.r * Math.cos(a0), s.cy + s.r * Math.sin(a0), s.max[2]]);
    }
  }
  return Float32Array.from(out);
}

function Stock() {
  const show = useCam((s) => s.show.stock);
  const doc = useCam((s) => s.doc.setup);
  const part = useCam((s) => s.part);
  const st = useMemo(() => (part ? stockPreview() : null), [doc, part]); // eslint-disable-line react-hooks/exhaustive-deps
  const geo = useMemo(() => {
    if (!st) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(stockLines(st), 3));
    return g;
  }, [st]);
  useEffect(() => () => geo?.dispose(), [geo]);
  if (!st || !geo) return null;
  const L = Math.max(5, Math.min(25, (st.max[0] - st.min[0]) / 5));
  const o = st.origin;
  const axis = (d: [number, number, number], c: string) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([o[0], o[1], o[2], o[0] + d[0] * L, o[1] + d[1] * L, o[2] + d[2] * L], 3));
    return <lineSegments key={c} geometry={g}><lineBasicMaterial color={c} depthTest={false} /></lineSegments>;
  };
  return (
    <group>
      {show && <lineSegments geometry={geo}><lineBasicMaterial color="#e9c46a" transparent opacity={0.6} /></lineSegments>}
      <group>
        {axis([1, 0, 0], '#ff6b6b')}
        {axis([0, 1, 0], '#6bdc6b')}
        {axis([0, 0, 1], '#6ba6ff')}
      </group>
    </group>
  );
}

const COL = { rapid: [1, 0.33, 0.33], feed: [0.3, 0.82, 1], plunge: [1, 0.82, 0.4], laser: [1, 0.55, 0.2], dim: [0.42, 0.42, 0.5] } as const;

/** Paths of turned operations are shown where they touch the part as it is drawn (unturned). */
function Turned({ op, children, at }: { op: string; children: React.ReactNode; at?: number }) {
  const st = useCam((s) => s.stock);
  const o = useCam((s) => (s.doc.setup.rotary.on ? s.doc.ops.find((q) => q.id === op) : undefined));
  const five = useCam((s) => !!s.doc.setup.rotary.five);
  const R = useCam((s) => s.results[op]?.wrapR ?? 0);
  const deg = o?.wrap && R && at !== undefined && st ? ((at - st.origin[1]) / R) * (180 / Math.PI) : o?.wrap ? 0 : o?.index ?? 0;
  const c = five && o && !o.wrap ? o.index2 : 0;
  if (!st || (!deg && !c)) return <>{children}</>;
  return <group position={st.origin} rotation={[0, 0, (-c * Math.PI) / 180]}><group rotation={[(-deg * Math.PI) / 180, 0, 0]}><group position={[-st.origin[0], -st.origin[1], -st.origin[2]]}>{children}</group></group></group>;
}

function Fixtures() {
  const doc = useCam((s) => s.doc);
  const part = useCam((s) => s.part);
  const st = useMemo(() => (part ? stockPreview() : null), [doc, part]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!st) return null;
  return <group>{fixtureBoxes(doc, st).map((f, i) => <mesh key={i} position={[(f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, (st.min[2] + f.top) / 2]}><boxGeometry args={[f.x1 - f.x0, f.y1 - f.y0, Math.max(0.1, f.top - st.min[2])]} /><meshStandardMaterial color="#e0803a" transparent opacity={0.6} /></mesh>)}</group>;
}

function Toolpaths() {
  const results = useCam((s) => s.results);
  const ops = useCam((s) => s.doc.ops);
  const sel = useCam((s) => s.selOp);
  const rapids = useCam((s) => s.show.rapids);
  const st = useCam((s) => s.stock);
  const geos = useMemo(() => {
    const out: Array<{ id: string; g: BufferGeometry }> = [];
    for (const op of ops) {
      const r = results[op.id];
      if (!r || !op.visible || !op.enabled || r.kind.length < 2) continue;
      const pos: number[] = [], col: number[] = [];
      const dim = sel && sel !== op.id;
      for (let i = 1; i < r.kind.length; i++) {
        const k = r.kind[i]!;
        if (k === RAPID && !rapids) continue;
        const c = dim ? COL.dim : k === RAPID ? COL.rapid : k === PLUNGE ? COL.plunge : r.power?.[i] ? COL.laser : COL.feed;
        if (r.wrapR && st) {
          // around the part: each point goes where it touches the part as drawn
          for (const q of [i - 1, i]) { const a = (r.pts[q * 3 + 1]! - st.origin[1]) / r.wrapR, h = r.pts[q * 3 + 2]! - st.origin[2]; pos.push(r.pts[q * 3]!, st.origin[1] + h * Math.sin(a), st.origin[2] + h * Math.cos(a)); }
        } else pos.push(r.pts[i * 3 - 3]!, r.pts[i * 3 - 2]!, r.pts[i * 3 - 1]!, r.pts[i * 3]!, r.pts[i * 3 + 1]!, r.pts[i * 3 + 2]!);
        col.push(...c, ...c);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new Float32BufferAttribute(col, 3));
      out.push({ id: op.id, g });
    }
    return out;
  }, [results, ops, sel, rapids, st]);
  useEffect(() => () => geos.forEach((x) => x.g.dispose()), [geos]);
  return <group>{geos.map((x) => <Turned key={x.id} op={x.id}><lineSegments geometry={x.g} renderOrder={3}><lineBasicMaterial vertexColors transparent opacity={0.95} /></lineSegments></Turned>)}</group>;
}

/** Cut-order loop starts (world xyz) of the selected / first laser operation. */
function useOrderPoints(): Array<[number, number, number]> {
  const results = useCam((s) => s.results);
  const ops = useCam((s) => s.doc.ops);
  const show = useCam((s) => s.show.order);
  const sel = useCam((s) => s.selOp);
  return useMemo(() => {
    if (!show) return [];
    const op = ops.find((o) => o.id === sel && o.type === 'cut2d') ?? ops.find((o) => o.type === 'cut2d' && o.visible && o.enabled);
    const r = op && results[op.id];
    if (!r?.loops?.length) return [];
    const z = r.pts.length ? r.pts[2]! : 0;
    return r.loops.slice(0, 150).map((l) => [l.pts[0]!, l.pts[1]!, z] as [number, number, number]);
  }, [results, ops, show, sel]);
}

// DOM labels over the canvas, positioned every frame (plain DOM, no portals into the WebGL tree)
const labelHost: { el: HTMLDivElement | null } = { el: null };
const tmpV = new Vector3();
function OrderProjector({ pts }: { pts: Array<[number, number, number]> }) {
  const { camera, size } = useThree();
  useFrame(() => {
    const host = labelHost.el;
    if (!host) return;
    const kids = host.children;
    for (let i = 0; i < kids.length && i < pts.length; i++) {
      const p = pts[i]!;
      tmpV.set(p[0], p[1], p[2]).project(camera);
      const el = kids[i] as HTMLElement;
      el.style.transform = `translate(${((tmpV.x + 1) / 2) * size.width}px, ${((1 - tmpV.y) / 2) * size.height}px) translate(-50%, -50%)`;
      el.style.display = tmpV.z < 1 ? '' : 'none';
    }
  });
  return null;
}
function OrderLabels({ pts }: { pts: Array<[number, number, number]> }) {
  return (
    <div ref={(el) => { labelHost.el = el; }} className="pointer-events-none absolute inset-0 overflow-hidden">
      {pts.map((_, i) => <span key={i} data-testid="cam-order-label" className="absolute left-0 top-0 rounded bg-[#ff8c33] px-1 font-mono text-[10px] font-bold text-black">{i + 1}</span>)}
    </div>
  );
}

function Holes() {
  const part = useCam((s) => s.part);
  const sel = useCam((s) => s.selOp);
  const isDrill = useCam((s) => s.doc.ops.find((o) => o.id === s.selOp)?.type === 'drill');
  const geo = useMemo(() => {
    if (!part || !isDrill) return null;
    const pts: number[] = [];
    for (const h of part.info.holes) for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2, b = ((i + 1) / 32) * Math.PI * 2, r = h.d / 2;
      pts.push(h.x + r * Math.cos(a), h.y + r * Math.sin(a), h.top + 0.05, h.x + r * Math.cos(b), h.y + r * Math.sin(b), h.top + 0.05);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pts, 3));
    return g;
  }, [part, isDrill, sel]);
  if (!geo) return null;
  return <lineSegments geometry={geo} renderOrder={4}><lineBasicMaterial color="#ffd166" depthTest={false} /></lineSegments>;
}

/** The cutter (and its holder) at the playback position. */
function ToolModel() {
  const t = useCam((s) => s.play.t);
  const ver = useCam((s) => s.simVersion);
  const oy = useCam((s) => s.stock?.origin[1] ?? 0);
  const p = live.program;
  const info = useMemo(() => {
    if (!p || !p.kind.length) return null;
    const pos = positionAt(p, t);
    const o = p.ops[p.op[pos.i]!]!;
    return { pos, tool: o.tool, id: o.id, wrapR: o.wrapR };
  }, [p, t, ver]); // eslint-disable-line react-hooks/exhaustive-deps
  const geo = useMemo(() => {
    if (!info) return null;
    const c = cutterOf(info.tool);
    // lathe-like profile of the cutting end, then the shank up to the holder
    const n = 24, rings = 12;
    const prof: Array<[number, number]> = [];
    for (let i = 0; i <= rings; i++) { const d = (c.R * i) / rings; prof.push([d, profile(c, d)]); }
    prof.push([c.R, Math.max(info.tool.fluteLength, prof[prof.length - 1]![1] + 1)]);
    prof.push([c.R * 0.98, Math.max(info.tool.stickout, info.tool.fluteLength)]);
    const pos: number[] = [];
    for (let i = 0; i < prof.length - 1; i++) for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
      const [r0, z0] = prof[i]!, [r1, z1] = prof[i + 1]!;
      const v = (r: number, a: number, z: number) => [r * Math.cos(a), r * Math.sin(a), z];
      pos.push(...v(r0, a0, z0), ...v(r1, a0, z1), ...v(r1, a1, z1), ...v(r0, a0, z0), ...v(r1, a1, z1), ...v(r0, a1, z0));
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  }, [info?.tool]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => geo?.dispose(), [geo]);
  if (!info || !geo) return null;
  const { pos, tool } = info;
  const holderZ = Math.max(tool.stickout, tool.fluteLength);
  const beam = ['laser', 'plasma', 'knife'].includes(tool.type);
  return (
    <Turned op={info.id} at={pos.y}><group position={[pos.x, info.wrapR ? oy : pos.y, pos.z]}>
      {beam ? (
        <mesh position={[0, 0, 6]}><coneGeometry args={[3, 12, 16]} /><meshStandardMaterial color="#ff8c33" /></mesh>
      ) : (
        <>
          <mesh geometry={geo}><meshStandardMaterial color="#cfd8e3" metalness={0.6} roughness={0.35} side={DoubleSide} /></mesh>
          <mesh position={[0, 0, holderZ + 15]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[tool.holderDiameter / 2, tool.holderDiameter / 2, 30, 32]} /><meshStandardMaterial color="#6c7a89" transparent opacity={0.45} /></mesh>
        </>
      )}
    </group></Turned>
  );
}

/** Height-map stock as a mesh: top surface plus walls; cut cells lighter, gouges red. */
function CylStock() {
  const on = useCam((s) => s.show.sim);
  const ver = useCam((s) => s.simVersion);
  const sim = live.sim instanceof CylSim ? live.sim : null;
  const geo = useMemo(() => {
    if (!sim) return null;
    const g = new BufferGeometry(), { nx, na } = sim, n = nx * na;
    g.setAttribute('position', new Float32BufferAttribute(new Float32Array((n + 2) * 3), 3));
    g.setAttribute('color', new Float32BufferAttribute(new Float32Array((n + 2) * 3), 3));
    const idx: number[] = [];
    for (let a = 0; a < na; a++) { const p = a * nx, q = ((a + 1) % na) * nx; for (let i = 0; i < nx - 1; i++) idx.push(p + i, q + i, q + i + 1, p + i, q + i + 1, p + i + 1); idx.push(n, q, p, n + 1, p + nx - 1, q + nx - 1); }
    g.setIndex(idx);
    return g;
  }, [sim]);
  useEffect(() => () => geo?.dispose(), [geo]);
  useEffect(() => {
    if (!sim || !geo) return;
    const { nx, na } = sim, P = geo.getAttribute('position') as Float32BufferAttribute, C = geo.getAttribute('color') as Float32BufferAttribute;
    for (let a = 0; a < na; a++) { const s = Math.sin(sim.ang(a)), c = Math.cos(sim.ang(a)); for (let i = 0; i < nx; i++) {
      const k = a * nx + i, r = sim.r[k]!, m = sim.model?.[k] ?? -Infinity;
      P.setXYZ(k, sim.x0 + i * sim.dx(), sim.cy + r * s, sim.cz + r * c);
      const col = m > -Infinity && Math.min(m, sim.init[k]!) - r > 0.02 ? [1, 0.2, 0.2] : r < sim.init[k]! - 1e-3 ? [0.78, 0.72, 0.6] : [0.62, 0.5, 0.36];
      C.setXYZ(k, col[0]!, col[1]!, col[2]!);
    } }
    for (const [k, x] of [[nx * na, sim.x0], [nx * na + 1, sim.x0 + (nx - 1) * sim.dx()]] as const) { P.setXYZ(k, x, sim.cy, sim.cz); C.setXYZ(k, 0.5, 0.42, 0.3); }
    P.needsUpdate = true; C.needsUpdate = true;
    geo.computeVertexNormals(); geo.computeBoundingSphere();
  }, [sim, geo, ver]);
  if (!on || !geo) return null;
  return <mesh geometry={geo}><meshStandardMaterial vertexColors roughness={0.85} side={DoubleSide} /></mesh>;
}

function SimStock() {
  const on = useCam((s) => s.show.sim);
  const ver = useCam((s) => s.simVersion);
  const ref = useRef<Mesh>(null);
  const sim = live.sim instanceof CylSim ? null : live.sim;
  const geo = useMemo(() => {
    if (!sim) return null;
    const { nx, ny } = sim;
    const g = new BufferGeometry();
    // top grid + 4 walls (2 rows each)
    const nTop = nx * ny, nWall = 2 * (2 * nx + 2 * ny);
    g.setAttribute('position', new Float32BufferAttribute(new Float32Array((nTop + nWall) * 3), 3));
    g.setAttribute('color', new Float32BufferAttribute(new Float32Array((nTop + nWall) * 3), 3));
    const idx: number[] = [];
    const inside = (i: number, j: number) => sim.init[j * nx + i]! > -Infinity;
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      if (!inside(i, j) || !inside(i + 1, j) || !inside(i, j + 1) || !inside(i + 1, j + 1)) continue;
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
    if (sim.stock.kind === 'box') {
      let base = nTop;
      const wall = (cells: number[]) => {
        for (let k = 0; k < cells.length - 1; k++) { const t0 = base + k * 2, t1 = base + (k + 1) * 2; idx.push(t0, t1, t1 + 1, t0, t1 + 1, t0 + 1); }
        base += cells.length * 2;
      };
      const row = (j: number) => Array.from({ length: nx }, (_, i) => j * nx + i);
      const col = (i: number) => Array.from({ length: ny }, (_, j) => j * nx + i);
      wall(row(0)); wall(row(ny - 1).reverse()); wall(col(0).reverse()); wall(col(nx - 1));
    }
    g.setIndex(idx);
    return g;
  }, [sim]);
  useEffect(() => () => geo?.dispose(), [geo]);
  useEffect(() => {
    if (!sim || !geo) return;
    const { nx, ny, h, x0, y0, res, bottom } = sim;
    const P = geo.getAttribute('position') as Float32BufferAttribute, C = geo.getAttribute('color') as Float32BufferAttribute;
    const pa = P.array as Float32Array, ca = C.array as Float32Array;
    const model = sim.model;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const z = Math.max(bottom, h[k]!);
      pa[k * 3] = x0 + i * res; pa[k * 3 + 1] = y0 + j * res; pa[k * 3 + 2] = Number.isFinite(z) ? z : bottom;
      const cut = h[k]! < sim.init[k]! - 1e-3;
      const gouge = model && model[k]! > -Infinity && model[k]! - h[k]! > 0.02;
      const c = gouge ? [1, 0.2, 0.2] : cut ? [0.78, 0.72, 0.6] : [0.62, 0.5, 0.36];
      ca[k * 3] = c[0]!; ca[k * 3 + 1] = c[1]!; ca[k * 3 + 2] = c[2]!;
    }
    if (sim.stock.kind === 'box') {
      let base = nx * ny;
      const wall = (cells: number[]) => {
        for (const k of cells) {
          for (let s = 0; s < 2; s++) {
            const v = base * 3;
            pa[v] = pa[k * 3]!; pa[v + 1] = pa[k * 3 + 1]!; pa[v + 2] = s === 0 ? bottom : pa[k * 3 + 2]!;
            ca[v] = 0.55; ca[v + 1] = 0.44; ca[v + 2] = 0.32;
            base++;
          }
        }
      };
      const row = (j: number) => Array.from({ length: nx }, (_, i) => j * nx + i);
      const col = (i: number) => Array.from({ length: ny }, (_, j) => j * nx + i);
      wall(row(0)); wall(row(ny - 1).reverse()); wall(col(0).reverse()); wall(col(nx - 1));
    }
    P.needsUpdate = true;
    C.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }, [sim, geo, ver]);
  if (!on || !geo) return null;
  return <mesh ref={ref} geometry={geo}><meshStandardMaterial vertexColors roughness={0.85} side={DoubleSide} /></mesh>;
}

function Events() {
  const info = useCam((s) => s.simInfo);
  const on = useCam((s) => s.show.sim);
  if (!on || !info) return null;
  return (
    <group>
      {info.events.slice(0, 40).map((e, i) => (
        <mesh key={i} position={[e.x, e.y, e.z]}><sphereGeometry args={[1.2, 12, 8]} /><meshBasicMaterial color={e.kind === 'rapid' ? '#ff3b3b' : '#ff9f1c'} /></mesh>
      ))}
      {info.gouges.at && live.sim && !(live.sim instanceof CylSim) && <mesh position={[info.gouges.at[0], info.gouges.at[1], live.sim?.model?.[0] ?? 0]}><sphereGeometry args={[1, 12, 8]} /><meshBasicMaterial color="#ff2d55" /></mesh>}
    </group>
  );
}

function Player() {
  useFrame((_, dt) => {
    const s = useCam.getState();
    if (!s.play.playing || !live.program) return;
    setTime(s.play.t + Math.min(0.1, dt) * s.play.speed);
  });
  return null;
}

function Fit() {
  const part = useCam((s) => s.part);
  const { camera, controls } = useThree();
  useEffect(() => {
    if (!part || !controls) return;
    const lo = part.info.min, hi = part.info.max;
    const c = new Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
    const r = Math.max(20, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
    const dir = new Vector3(0.75, -1, 0.85).normalize();
    camera.position.copy(c).addScaledVector(dir, r * 3.6);
    camera.up.set(0, 0, 1);
    const oc = controls as unknown as OrbitControlsImpl;
    oc.target.copy(c);
    oc.update();
  }, [part, controls, camera]);
  return null;
}

export function CamView() {
  const order = useOrderPoints();
  return (
    <>
    <Canvas className="!absolute inset-0" frameloop="always" dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true }} camera={{ fov: 35, near: 0.1, far: 50000, position: [90, -120, 100], up: [0, 0, 1] }} data-testid="cam-canvas">
      <color attach="background" args={['#120d18']} />
      <hemisphereLight args={['#ffffff', '#2a2233', 1.3]} position={[0, 0, 1]} />
      <directionalLight intensity={1.5} position={[1, -1.5, 2.2]} />
      <directionalLight intensity={0.5} position={[-1.6, -0.6, 0.6]} />
      <PartMesh />
      <Stock />
      <SimStock />
      <CylStock />
      <Toolpaths />
      <Fixtures />
      <Holes />
      <OrderProjector pts={order} />
      <ToolModel />
      <Events />
      <Player />
      <OrbitControls makeDefault enableDamping={false} screenSpacePanning />
      <Fit />
      <GizmoHelper alignment="bottom-right" margin={[64, 64]}>
        <GizmoViewport axisColors={['#ff8a8a', '#8dde8d', '#8ab8ff']} labelColor="#0e0a13" />
      </GizmoHelper>
    </Canvas>
    <OrderLabels pts={order} />
    </>
  );
}

export { activeOps };
