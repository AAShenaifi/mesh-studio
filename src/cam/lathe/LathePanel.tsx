// Lathe: outline of the CAM part turned about one of its axes, operations, simulation and G-code.
import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Button, NumberInput } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { saveBlob, safeName } from '../../features/export/writers';
import { useCam } from '../store';
import { latheGcode, newOp, profileFrom, radiusAt, runLatheOp, simulate, type LatheJob, type LatheOp, type LatheOpType, type P2 } from './lathe';

const LABEL: Record<LatheOpType, string> = { face: 'Face', rough: 'Rough turning', finish: 'Finish turning', groove: 'Groove', thread: 'Thread (outside)', drill: 'Drill on the axis', part: 'Part off' };

/** Largest radius per height, straight from the triangles. */
export function profileOfSoup(pos: Float32Array, axis: 'x' | 'y' | 'z', step = 0.05): { profile: P2[]; length: number; radius: number } {
  const a = axis === 'x' ? 0 : axis === 'y' ? 1 : 2, b = (a + 1) % 3, c = (a + 2) % 3;
  let lo = Infinity, hi = -Infinity, bl = Infinity, bh = -Infinity, cl = Infinity, ch = -Infinity;
  for (let i = 0; i < pos.length; i += 3) { lo = Math.min(lo, pos[i + a]!); hi = Math.max(hi, pos[i + a]!); bl = Math.min(bl, pos[i + b]!); bh = Math.max(bh, pos[i + b]!); cl = Math.min(cl, pos[i + c]!); ch = Math.max(ch, pos[i + c]!); }
  const cb = (bl + bh) / 2, cc = (cl + ch) / 2, n = Math.max(2, Math.min(6000, Math.ceil((hi - lo) / step)));
  const R = new Float32Array(n + 1);
  const at = (h: number) => Math.max(0, Math.min(n, Math.round(((h - lo) / (hi - lo)) * n)));
  for (let t = 0; t < pos.length; t += 9) {
    const P = [0, 1, 2].map((k) => [pos[t + k * 3 + a]!, pos[t + k * 3 + b]! - cb, pos[t + k * 3 + c]! - cc]);
    for (const p of P) { const i = at(p[0]!); R[i] = Math.max(R[i]!, Math.hypot(p[1]!, p[2]!)); }
    const zmin = Math.min(P[0]![0]!, P[1]![0]!, P[2]![0]!), zmax = Math.max(P[0]![0]!, P[1]![0]!, P[2]![0]!);
    for (let i = Math.ceil(((zmin - lo) / (hi - lo)) * n); i <= Math.floor(((zmax - lo) / (hi - lo)) * n); i++) {
      const z = lo + ((hi - lo) * i) / n;
      for (let e = 0; e < 3; e++) { const p = P[e]!, q = P[(e + 1) % 3]!; if ((p[0]! - z) * (q[0]! - z) > 0 || p[0] === q[0]) continue; const f = (z - p[0]!) / (q[0]! - p[0]!); R[i] = Math.max(R[i]!, Math.hypot(p[1]! + (q[1]! - p[1]!) * f, p[2]! + (q[2]! - p[2]!) * f)); }
    }
  }
  const { profile, length } = profileFrom((z) => [[[cb + R[at(z)]!, cc]]], lo, hi, (hi - lo) / n, cb, cc);
  return { profile, length, radius: Math.max(...R) };
}

function Drawing({ job, res, sim }: { job: LatheJob; res: Array<{ op: LatheOp; r: ReturnType<typeof runLatheOp> }>; sim: ReturnType<typeof simulate> | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current; if (!cv) return;
    const W = cv.clientWidth, Hh = cv.clientHeight; cv.width = W * 2; cv.height = Hh * 2;
    const g = cv.getContext('2d')!; g.scale(2, 2); g.fillStyle = '#120d18'; g.fillRect(0, 0, W, Hh);
    const zl = -job.length - job.stock.back - 3, zr = job.stock.front + job.clearance + 3, rt = job.stock.diameter / 2 + job.clearance + 2;
    const k = Math.min((W - 30) / (zr - zl), (Hh - 30) / (rt * 2));
    const X = (z: number) => 15 + (z - zl) * k, Y = (r: number) => Hh / 2 - r * k;
    // the bar (or what is left of it) and the part, both halves
    for (const s of [1, -1]) {
      g.fillStyle = '#3b3346';
      if (sim) { g.beginPath(); g.moveTo(X(sim.z0), Hh / 2); for (let i = 0; i < sim.bar.length; i++) g.lineTo(X(sim.z0 - i * sim.cell), Hh / 2 - s * sim.bar[i]! * k); g.lineTo(X(sim.z0 - (sim.bar.length - 1) * sim.cell), Hh / 2); g.fill(); }
      else g.fillRect(X(-job.length - job.stock.back), s > 0 ? Y(job.stock.diameter / 2) : Hh / 2, (job.length + job.stock.back + job.stock.front) * k, (job.stock.diameter / 2) * k);
      g.strokeStyle = '#b9a7d6'; g.lineWidth = 1.5; g.beginPath();
      job.profile.forEach((p, i) => (i ? g.lineTo(X(p[0]), Hh / 2 - s * p[1] * k) : g.moveTo(X(p[0]), Hh / 2 - s * p[1] * k))); g.stroke();
    }
    g.strokeStyle = '#555'; g.setLineDash([6, 4]); g.beginPath(); g.moveTo(0, Hh / 2); g.lineTo(W, Hh / 2); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#6c6378'; g.fillRect(X(-job.length - job.stock.back) - 30, Y(job.stock.diameter / 2 + 4), 30, (job.stock.diameter + 8) * k); g.fillStyle = '#ddd'; g.font = '11px sans-serif'; g.fillText('chuck', X(-job.length - job.stock.back) - 30, Y(job.stock.diameter / 2 + 5));
    const colors = ['#4dd1ff', '#ffd166', '#8dde8d', '#ff9ecb', '#c39bff', '#ff8a5c', '#9be7e1'];
    res.forEach(({ op, r }, i) => { if (!op.enabled) return; for (let j = 1; j < r.moves.length; j++) { const a = r.moves[j - 1]!, b = r.moves[j]!; g.strokeStyle = b.k ? colors[i % colors.length]! : 'rgba(255,85,85,.55)'; g.lineWidth = b.k ? 1.2 : 0.8; g.beginPath(); g.moveTo(X(a.z), Y(a.r)); g.lineTo(X(b.z), Y(b.r)); g.stroke(); } });
    g.fillStyle = '#ffd166'; g.fillText('Z0', X(0) - 6, Hh - 6); g.fillRect(X(0) - 0.5, Hh / 2 - 6, 1, 12);
  }, [job, res, sim]);
  return <canvas ref={ref} className="h-full w-full" data-testid="lathe-canvas" />;
}

export function LatheDialog({ onClose }: { onClose: () => void }) {
  const part = useCam((s) => s.part);
  const [axis, setAxis] = useState<'x' | 'y' | 'z'>('z');
  const [post, setPost] = useState<'fanuc' | 'linuxcnc'>('fanuc');
  const base = useMemo(() => (part ? profileOfSoup(part.positions, axis) : null), [part, axis]);
  const [stock, setStock] = useState({ diameter: 0, front: 1, back: 10 });
  useEffect(() => { if (base) setStock((s) => ({ ...s, diameter: Math.ceil(base.radius * 2 + 2) })); }, [base]);
  const job0 = { length: base?.length ?? 0, stock };
  const [ops, setOps] = useState<LatheOp[]>(() => [newOp('face', job0), newOp('rough', job0), newOp('finish', job0)]);
  const [sel, setSel] = useState<string | null>(null);
  const job: LatheJob | null = base && stock.diameter > 0 ? { profile: base.profile, length: base.length, stock, ops, clearance: 2, post } : null;
  const res = useMemo(() => (job ? ops.map((op) => ({ op, r: runLatheOp(job, op) })) : []), [job?.profile, stock, ops, post]); // eslint-disable-line react-hooks/exhaustive-deps
  const sim = useMemo(() => (job ? simulate(job, res.filter((x) => x.op.enabled)) : null), [res]); // eslint-disable-line react-hooks/exhaustive-deps
  const o = ops.find((x) => x.id === sel);
  const P = (p: Partial<LatheOp>) => o && setOps(ops.map((x) => (x.id === o.id ? { ...x, ...p } : x)));
  const T = (p: Partial<LatheOp['tool']>) => o && P({ tool: { ...o.tool, ...p } });
  const N = ({ l, v, on, min = 0, max = 10000 }: { l: string; v: number; on: (v: number) => void; min?: number; max?: number }) => <label className="flex items-center justify-between gap-2"><span className="text-muted">{l}</span><span className="w-[84px]"><NumberInput compact value={v} min={min} max={max} label={l} onCommit={on} /></span></label>;
  return (
    <Dialog.Root open onOpenChange={(x) => !x && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content aria-describedby={undefined} data-testid="lathe-dialog" className="fixed inset-3 z-50 grid grid-cols-[260px_1fr_260px] gap-3 rounded-xl border border-line bg-surface p-3 text-[12.5px]">
          <div className="flex flex-col gap-1.5 overflow-y-auto">
            <Dialog.Title className="m-0 text-base font-extrabold">Lathe</Dialog.Title>
            {!part ? <p className="m-0 text-muted">Load a part in CAM first.</p> : <>
              <label className="flex items-center justify-between"><span className="text-muted">Turning axis of the part</span><select data-testid="lathe-axis" className="rounded border border-line bg-surface-2 px-1" value={axis} onChange={(e) => setAxis(e.target.value as 'z')}><option value="x">X</option><option value="y">Y</option><option value="z">Z</option></select></label>
              <p className="m-0 text-faint">Part {base?.length.toFixed(2)} mm long, largest Ø{((base?.radius ?? 0) * 2).toFixed(2)} mm.</p>
              <N l="Bar diameter" v={stock.diameter} min={0.5} on={(diameter) => setStock({ ...stock, diameter })} />
              <N l="Extra at the front" v={stock.front} on={(front) => setStock({ ...stock, front })} />
              <N l="Extra to the chuck" v={stock.back} on={(back) => setStock({ ...stock, back })} />
              <label className="flex items-center justify-between"><span className="text-muted">Control</span><select className="rounded border border-line bg-surface-2 px-1" data-testid="lathe-post" value={post} onChange={(e) => setPost(e.target.value as 'fanuc')}><option value="fanuc">Fanuc-style</option><option value="linuxcnc">LinuxCNC</option></select></label>
              <b className="mt-2">Operations</b>
              {ops.map((x, i) => <div key={x.id} className={`flex items-center gap-1 rounded px-1 ${sel === x.id ? 'bg-surface-3' : ''}`} data-testid="lathe-op"><input type="checkbox" checked={x.enabled} onChange={(e) => setOps(ops.map((q) => (q.id === x.id ? { ...q, enabled: e.target.checked } : q)))} /><button type="button" className="flex-1 text-left" onClick={() => setSel(x.id)}>{i + 1} {LABEL[x.type]}</button>{res[i]?.r.warnings.length ? <span className="text-warn" title={res[i]!.r.warnings.join('\n')}>!</span> : null}<button type="button" aria-label="Remove" className="text-muted" onClick={() => setOps(ops.filter((q) => q.id !== x.id))}><Ico name="close" size={11} /></button></div>)}
              <select data-testid="lathe-add" className="rounded border border-accent bg-accent px-1 py-0.5 font-bold text-white" value="" onChange={(e) => { const op = newOp(e.target.value as LatheOpType, job0); setOps([...ops, op]); setSel(op.id); }}><option value="">+ Add operation</option>{(Object.keys(LABEL) as LatheOpType[]).map((k) => <option key={k} value={k}>{LABEL[k]}</option>)}</select>
            </>}
          </div>
          <div className="relative min-h-0 rounded-lg border border-line">{job ? <Drawing job={job} res={res} sim={sim} /> : null}</div>
          <div className="flex flex-col gap-1.5 overflow-y-auto">
            <div className="flex justify-end"><button type="button" aria-label="Close" onClick={onClose} className="text-muted hover:text-ink"><Ico name="close" size={14} /></button></div>
            {o && <>
              <b>{LABEL[o.type]}</b>
              {(o.type === 'face' || o.type === 'rough') && <N l="Depth of cut" v={o.depth} min={0.05} max={20} on={(depth) => P({ depth })} />}
              {(o.type === 'rough' || o.type === 'finish') && <><N l="Leave on the diameter (radius)" v={o.leave} min={0} max={5} on={(leave) => P({ leave })} /><N l="Leave on faces" v={o.leaveZ} min={0} max={5} on={(leaveZ) => P({ leaveZ })} /></>}
              {o.type === 'groove' && <><N l="Front edge at Z" v={o.z} min={-10000} max={0} on={(z) => P({ z })} /><N l="Bottom diameter" v={o.diameter} min={0} on={(diameter) => P({ diameter })} /><N l="Width" v={o.width} min={0.1} on={(width) => P({ width })} /></>}
              {o.type === 'thread' && <><N l="Thread diameter" v={o.major} min={0.5} on={(major) => P({ major })} /><N l="Pitch" v={o.pitch} min={0.1} max={20} on={(pitch) => P({ pitch })} /><N l="Length" v={o.length} min={0.5} on={(length) => P({ length })} /><N l="Passes" v={o.passes} min={1} max={50} on={(passes) => P({ passes })} /></>}
              {o.type === 'drill' && <><N l="Drill diameter" v={o.drill} min={0.5} on={(drill) => P({ drill })} /><N l="Depth" v={o.drillDepth} min={0.1} on={(drillDepth) => P({ drillDepth })} /><N l="Peck" v={o.peck} min={0.1} on={(peck) => P({ peck })} /></>}
              <b className="mt-1">Tool</b>
              <input className="rounded border border-line bg-surface-2 px-1" aria-label="Tool name" value={o.tool.name} onChange={(e) => T({ name: e.target.value })} />
              <N l="Nose radius" v={o.tool.nose} min={0} max={5} on={(nose) => T({ nose })} />
              {(o.type === 'groove' || o.type === 'part') && <N l="Blade width" v={o.tool.width} min={0.3} max={20} on={(width) => T({ width })} />}
              {o.type !== 'thread' && <N l="Feed per turn" v={o.tool.feed} min={0.005} max={2} on={(feed) => T({ feed })} />}
              <N l="Cutting speed (m/min, 0 = fixed rpm)" v={o.tool.css} min={0} max={2000} on={(css) => T({ css })} />
              <N l="Spindle rpm" v={o.tool.rpm} min={10} max={20000} on={(rpm) => T({ rpm })} />
              <N l="Spindle limit" v={o.tool.maxRpm} min={10} max={20000} on={(maxRpm) => T({ maxRpm })} />
              {res.find((x) => x.op.id === o.id)?.r.warnings.map((w, i) => <p key={i} className="m-0 text-warn">{w}</p>)}
            </>}
            {sim && <div className="mt-2 rounded-md border border-line p-2" data-testid="lathe-check">
              <b>Check</b><br />
              <span className={sim.gouge > 0.02 ? 'text-err' : 'text-ok'}>{sim.gouge > 0.02 ? `Cuts ${sim.gouge.toFixed(2)} mm into the part at Z${sim.gougeAt.toFixed(2)}` : 'Does not cut into the part'}</span><br />
              <span className={sim.rapidHits ? 'text-err' : 'text-muted'}>Rapid moves through material: {sim.rapidHits}</span><br />
              <span className="text-muted">Most left on the part: {sim.left.toFixed(2)} mm</span>
            </div>}
            {job && <Button variant="primary" data-testid="lathe-save" onClick={() => saveBlob(`${safeName(part?.name ?? 'lathe')}-lathe.${post === 'fanuc' ? 'nc' : 'ngc'}`, latheGcode(job, res, part?.name ?? 'lathe'), 'text/plain')}>Save lathe G-code</Button>}
            <p className="m-0 text-[11px] text-warn">Not tried on a real lathe. Check tool numbers, offsets and the thread cycle of your control, and run the program in the air first.</p>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export { radiusAt };
