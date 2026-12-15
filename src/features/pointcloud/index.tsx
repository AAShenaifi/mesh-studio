// Scans: point clouds in their own window — clean, thin out, line up two scans, make a surface, compare with a model.
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import * as Dialog from '@radix-ui/react-dialog';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { BufferAttribute, BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { Button, NumberInput } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { registerDialog } from '../../ui/dialogs';
import { registerPanel } from '../../ui/panels';
import { registerLoader } from '../../loaders/openFiles';
import { useSceneStore } from '../../store/useSceneStore';
import { worldPositions } from '../../scene/geometry';
import { createObject } from '../../scene/create';
import { kernel } from '../../geometry/kernel';
import { saveBlob } from '../export/writers';
import { cropBox, estimateNormals, icp, mul, readCloud, removeOutliers, roughAlign, transformed, voxelDown, type Cloud } from './cloud';

export interface Scan extends Cloud { id: string; name: string; visible: boolean; dist?: Float32Array }
interface S { open: boolean; scans: Scan[]; active: string | null; busy: string; msg: string; err: string }
export const useScans = create<S>()(() => ({ open: false, scans: [], active: null, busy: '', msg: '', err: '' }));
const setS = (p: Partial<S>) => useScans.setState(p);
const upd = (id: string, p: Partial<Scan>) => useScans.setState((s) => ({ scans: s.scans.map((x) => (x.id === id ? { ...x, ...p } : x)) }));
let sq = 0;
export function addScan(name: string, c: Cloud) {
  const s: Scan = { ...c, id: `sc${Date.now().toString(36)}${sq++}`, name, visible: true };
  useScans.setState((x) => ({ scans: [...x.scans, s], active: s.id, open: true, err: '', msg: `${name}: ${(c.pts.length / 3).toLocaleString()} points` }));
  return s.id;
}
async function work<T>(what: string, f: () => T | Promise<T>): Promise<T | undefined> {
  setS({ busy: what, err: '' });
  await new Promise((r) => setTimeout(r, 30));
  try { return await f(); } catch (e) { setS({ err: e instanceof Error ? e.message : String(e) }); return undefined; } finally { setS({ busy: '' }); }
}

/** Distance from every scan point to the nearest surface of a model (signed: + outside). */
export function cloudToMesh(pts: Float32Array, soup: Float32Array): Float32Array {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(soup.slice(), 3));
  const bvh = new MeshBVH(g), out = new Float32Array(pts.length / 3);
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const pos = g.getAttribute('position'), idx = g.index!;
  const p = new Vector3();
  for (let i = 0; i < out.length; i++) {
    p.set(pts[i * 3]!, pts[i * 3 + 1]!, pts[i * 3 + 2]!);
    bvh.closestPointToPoint(p, hit as never);
    const f = hit.faceIndex, a = idx.getX(f * 3), b = idx.getX(f * 3 + 1), c = idx.getX(f * 3 + 2);
    const ux = pos.getX(b) - pos.getX(a), uy = pos.getY(b) - pos.getY(a), uz = pos.getZ(b) - pos.getZ(a), vx = pos.getX(c) - pos.getX(a), vy = pos.getY(c) - pos.getY(a), vz = pos.getZ(c) - pos.getZ(a);
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const side = (p.x - hit.point.x) * nx + (p.y - hit.point.y) * ny + (p.z - hit.point.z) * nz;
    out[i] = side < 0 ? -hit.distance : hit.distance;
  }
  return out;
}

function Points({ s, color }: { s: Scan; color: string }) {
  const g = useMemo(() => {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(s.pts, 3));
    if (s.dist) {
      const max = Math.max(1e-6, ...Array.from(s.dist, Math.abs)) , c = new Float32Array(s.dist.length * 3);
      s.dist.forEach((d, i) => { const t = Math.max(-1, Math.min(1, d / max)); c.set(t > 0 ? [0.3 + 0.7 * t, 0.85 - 0.6 * t, 0.3] : [0.3, 0.85 + 0.15 * t, 0.3 - 0.7 * t], i * 3); });
      geo.setAttribute('color', new Float32BufferAttribute(c, 3));
    } else if (s.col) geo.setAttribute('color', new Float32BufferAttribute(Float32Array.from(s.col, (v) => v / 255), 3));
    return geo;
  }, [s.pts, s.col, s.dist]);
  useEffect(() => () => g.dispose(), [g]);
  if (!s.visible) return null;
  return <points geometry={g}><pointsMaterial size={2} sizeAttenuation={false} vertexColors={!!(s.col || s.dist)} color={s.col || s.dist ? '#ffffff' : color} /></points>;
}

const COLORS = ['#4dd1ff', '#ffd166', '#8dde8d', '#ff9ecb', '#c39bff'];

function ScanDialog() {
  const st = useScans();
  const objects = useSceneStore((s) => s.objects);
  const a = st.scans.find((x) => x.id === st.active);
  const [voxel, setVoxel] = useState(1);
  const [cell, setCell] = useState(0);
  const [other, setOther] = useState('');
  const [model, setModel] = useState('');
  const [crop, setCrop] = useState<[number, number][]>([[-1e6, 1e6], [-1e6, 1e6], [-1e6, 1e6]]);
  const box = useMemo(() => { if (!a) return null; const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < a.pts.length; i++) { lo[i % 3] = Math.min(lo[i % 3]!, a.pts[i]!); hi[i % 3] = Math.max(hi[i % 3]!, a.pts[i]!); } return { lo, hi }; }, [a]);
  useEffect(() => { if (box) setCrop([0, 1, 2].map((k) => [+box.lo[k]!.toFixed(2), +box.hi[k]!.toFixed(2)]) as [number, number][]); }, [box]);
  const centre = box ? [0, 1, 2].map((k) => (box.lo[k]! + box.hi[k]!) / 2) as [number, number, number] : [0, 0, 0] as [number, number, number];
  const r = box ? Math.max(10, Math.hypot(box.hi[0]! - box.lo[0]!, box.hi[1]! - box.lo[1]!, box.hi[2]! - box.lo[2]!)) : 100;
  const stats = a?.dist ? (() => { const d = Array.from(a.dist), abs = d.map(Math.abs).sort((p, q) => p - q); return { mean: d.reduce((s, v) => s + v, 0) / d.length, rms: Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length), p95: abs[Math.floor(abs.length * 0.95)] ?? 0, max: abs[abs.length - 1] ?? 0 }; })() : null;
  return (
    <Dialog.Root open={st.open} onOpenChange={(o) => setS({ open: o })}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content aria-describedby={undefined} data-testid="scan-dialog" className="fixed inset-4 z-50 grid grid-cols-[290px_1fr] gap-3 rounded-xl border border-line bg-surface p-3 text-[12.5px]">
          <div className="flex flex-col gap-1.5 overflow-y-auto">
            <div className="flex items-center justify-between"><Dialog.Title className="m-0 text-base font-extrabold">Scans (point clouds)</Dialog.Title><button type="button" aria-label="Close" onClick={() => setS({ open: false })}><Ico name="close" size={14} /></button></div>
            <label className="cursor-pointer rounded-md border border-line bg-surface-2 px-2 py-1 text-center font-bold">Open scan… (E57, PLY, XYZ, CSV, PTS, PCD, LAS)<input type="file" multiple accept=".e57,.ply,.xyz,.txt,.csv,.pts,.pcd,.las,.asc" className="sr-only" data-testid="scan-file" onChange={async (e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; for (const f of fs) await work(`Reading ${f.name}`, async () => addScan(f.name, await readCloud(f))); }} /></label>
            {st.scans.map((s, i) => (
              <div key={s.id} className={`flex items-center gap-1 rounded px-1 ${s.id === st.active ? 'bg-surface-3' : ''}`} data-testid="scan-row">
                <input type="checkbox" aria-label="Show" checked={s.visible} onChange={(e) => upd(s.id, { visible: e.target.checked })} />
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />
                <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => setS({ active: s.id })}>{s.name} <span className="text-faint">{(s.pts.length / 3).toLocaleString()}</span></button>
                <button type="button" aria-label="Remove" onClick={() => setS({ scans: st.scans.filter((x) => x.id !== s.id), active: st.active === s.id ? null : st.active })}><Ico name="close" size={11} /></button>
              </div>
            ))}
            {a && <>
              <b className="mt-2">Clean up</b>
              <div className="flex items-center gap-1"><span className="flex-1 text-muted">Thin to one point per</span><span className="w-[64px]"><NumberInput compact value={voxel} min={0.01} max={1000} label="Thin size" onCommit={setVoxel} /></span>mm<Button className="!min-h-7 px-2" data-testid="scan-thin" onClick={() => void work('Thinning', () => { const c = voxelDown(a, voxel); upd(a.id, { ...c, dist: undefined }); setS({ msg: `${(c.pts.length / 3).toLocaleString()} points left` }); })}>Thin</Button></div>
              <Button className="!min-h-7" data-testid="scan-outliers" onClick={() => void work('Removing stray points', () => { const r2 = removeOutliers(a); upd(a.id, { ...r2.cloud, dist: undefined }); setS({ msg: `${r2.removed.toLocaleString()} stray points removed` }); })}>Remove stray points</Button>
              {box && <div className="grid grid-cols-[auto_1fr_1fr] items-center gap-1">{['X', 'Y', 'Z'].map((n, k) => <><span key={`l${n}`} className="text-muted">{n}</span><NumberInput key={`a${n}`} compact value={crop[k]![0]} min={-1e7} max={1e7} label={`${n} from`} onCommit={(v) => setCrop(crop.map((c, j) => (j === k ? [v, c[1]] : c)) as [number, number][])} /><NumberInput key={`b${n}`} compact value={crop[k]![1]} min={-1e7} max={1e7} label={`${n} to`} onCommit={(v) => setCrop(crop.map((c, j) => (j === k ? [c[0], v] : c)) as [number, number][])} /></>)}</div>}
              <Button className="!min-h-7" onClick={() => void work('Cropping', () => upd(a.id, { ...cropBox(a, crop.map((c) => c[0]) as [number, number, number], crop.map((c) => c[1]) as [number, number, number]), dist: undefined }))}>Keep only inside the box</Button>
              <b className="mt-2">Line up with another scan</b>
              <select className="rounded border border-line bg-surface-2 px-1" data-testid="scan-target" value={other} onChange={(e) => setOther(e.target.value)}><option value="">(choose the fixed scan)</option>{st.scans.filter((x) => x.id !== a.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
              <Button className="!min-h-7" data-testid="scan-align" disabled={!other} onClick={() => void work('Lining up (ICP)', () => { const b = st.scans.find((x) => x.id === other)!; const M0 = roughAlign(a.pts, b.pts); const r2 = icp(transformed(a.pts, M0), b.pts); const M = mul(r2.M, M0); const nm = a.nrm ? transformed(a.nrm, [...M.slice(0, 12), 0, 0, 0, 1]) : null; upd(a.id, { pts: transformed(a.pts, M), nrm: nm, dist: undefined }); setS({ msg: `Lined up after ${r2.iterations} steps, ${r2.rms.toFixed(3)} mm average gap` }); })}>Line up (ICP)</Button>
              <Button className="!min-h-7" disabled={!other} onClick={() => { const b = st.scans.find((x) => x.id === other)!; const pts = new Float32Array(a.pts.length + b.pts.length); pts.set(a.pts); pts.set(b.pts, a.pts.length); addScan(`${a.name} + ${b.name}`, { pts, col: a.col && b.col ? Uint8Array.from([...a.col, ...b.col]) : null, nrm: a.nrm && b.nrm ? Float32Array.from([...a.nrm, ...b.nrm]) : null }); }}>Merge both into a new scan</Button>
              <b className="mt-2">Surface</b>
              <Button className="!min-h-7" data-testid="scan-normals" onClick={() => void work('Estimating surface directions', () => { upd(a.id, estimateNormals(a)); setS({ msg: 'Surface directions found' }); })}>{a.nrm ? 'Normals: found (again)' : 'Find surface directions'}</Button>
              <div className="flex items-center gap-1"><span className="flex-1 text-muted">Detail (0 = auto)</span><span className="w-[64px]"><NumberInput compact value={cell} min={0} max={100} label="Detail" onCommit={setCell} /></span>mm</div>
              <Button variant="primary" className="!min-h-7" data-testid="scan-mesh" disabled={!a.nrm} onClick={() => void work('Making the surface', async () => { const r2 = await kernel<{ mesh: { positions: Float32Array; faceColors: Uint16Array }; cell: number }>('pointsToMesh', { pts: a.pts.slice(), nrm: a.nrm!.slice(), cell, color: 0 }); const s = useSceneStore.getState(); s.addObjects(`Surface from ${a.name}`, [createObject(a.name.replace(/\.[^.]+$/, ''), r2.mesh.positions, r2.mesh.faceColors, { kind: 'file', format: 'scan', fileName: a.name }, 'keep')]); setS({ msg: `Surface added to the Model tab (detail ${r2.cell.toFixed(2)} mm)` }); })}>Make a closed mesh</Button>
              <b className="mt-2">Compare with a model</b>
              <select className="rounded border border-line bg-surface-2 px-1" data-testid="scan-model" value={model} onChange={(e) => setModel(e.target.value)}><option value="">(choose a model)</option>{objects.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
              <Button className="!min-h-7" data-testid="scan-compare" disabled={!model} onClick={() => void work('Measuring distances', () => { const o = objects.find((x) => x.id === model)!; upd(a.id, { dist: cloudToMesh(a.pts, worldPositions(o)) }); })}>Colour by distance</Button>
              {stats && <div className="rounded-md border border-line p-1.5" data-testid="scan-stats">Average {stats.mean.toFixed(3)} mm · RMS {stats.rms.toFixed(3)} mm<br />95 % within {stats.p95.toFixed(3)} mm · worst {stats.max.toFixed(3)} mm<br /><span className="text-faint">Red: scan outside the model, blue: inside.</span></div>}
              <Button className="!min-h-7" onClick={() => { const n = a.pts.length / 3; const lines = Array.from({ length: n }, (_, i) => `${a.pts[i * 3]!.toFixed(4)} ${a.pts[i * 3 + 1]!.toFixed(4)} ${a.pts[i * 3 + 2]!.toFixed(4)}${a.col ? ` ${a.col[i * 3]} ${a.col[i * 3 + 1]} ${a.col[i * 3 + 2]}` : ''}`); saveBlob(`${a.name.replace(/\.[^.]+$/, '')}.xyz`, lines.join('\n'), 'text/plain'); }}>Save as XYZ</Button><Button className="!min-h-7" data-testid="scan-save-e57" onClick={() => void import('./e57').then(({ writeE57 }) => saveBlob(`${a.name.replace(/\.[^.]+$/, '')}.e57`, new Blob([writeE57(a) as BlobPart]), 'application/octet-stream'))}>Save as E57</Button>
            </>}
            {st.busy && <p className="m-0 text-muted">{st.busy}…</p>}
            {st.msg && !st.busy && <p className="m-0 text-ok" data-testid="scan-msg">{st.msg}</p>}
            {st.err && <p role="alert" className="m-0 text-err">{st.err}</p>}
          </div>
          <div className="relative min-h-0 rounded-lg border border-line">
            <Canvas camera={{ position: [centre[0] + r, centre[1] - r, centre[2] + r * 0.8], up: [0, 0, 1], near: r / 1000, far: r * 100 }} key={`${st.active}${r.toFixed(0)}`} data-testid="scan-canvas">
              <color attach="background" args={['#120d18']} />
              {st.scans.map((s, i) => <Points key={s.id} s={s} color={COLORS[i % COLORS.length]!} />)}
              <OrbitControls makeDefault target={centre} enableDamping={false} />
            </Canvas>
            {!st.scans.length && <div className="pointer-events-none absolute inset-0 grid place-items-center text-muted">Open a scan to start.</div>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ScanPanel() {
  return <div className="flex flex-col gap-1.5"><p className="m-0 text-[12px] text-muted">Point clouds from 3D scanners: clean them, line two scans up, turn them into a mesh, or measure how far a print is from its model.</p><Button data-testid="open-scans" onClick={() => setS({ open: true })}>Open the scan window</Button></div>;
}

registerDialog(ScanDialog);
registerPanel({ tab: 'scene', title: 'Scans (point clouds)', order: 46, Component: ScanPanel, collapsed: true, icon: 'points' });
for (const ext of ['xyz', 'pts', 'pcd', 'las', 'asc', 'e57']) registerLoader(ext, async (file) => { addScan(file.name, await readCloud(file)); return []; });
