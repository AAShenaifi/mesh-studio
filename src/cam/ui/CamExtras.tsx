// CAM: clamps and rotary setup, inputs of the newer operations, and the check before G-code is saved.
import { useMemo, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Button, NumberInput } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { defaultProbe, probeProgram, probeStart, type ProbeJob, type ProbeKind } from '../probe';
import { saveBlob } from '../../features/export/writers';
import { readDrawing, readPicture } from '../files';
import { exportGcode, gcodeFor, jobCheck } from '../output';
import { patchOp, patchSetup, setDoc, useCam } from '../store';
import { camId, type Fixture, type Op } from '../types';

const sel = 'rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px] text-ink';
const Num = ({ label, value, on, min = -1e5, max = 1e5, suffix, integer, testid, hint }: { label: string; value: number; on: (v: number) => void; min?: number; max?: number; suffix?: string; integer?: boolean; testid?: string; hint?: string }) => (
  <label className="flex items-center justify-between gap-2" title={hint} data-testid={testid}><span className="min-w-0 truncate text-muted">{label}</span><span className="flex w-[104px] shrink-0 items-center gap-1"><NumberInput compact value={value} onCommit={on} min={min} max={max} integer={integer} label={label} />{suffix && <span className="w-7 text-[10.5px] text-faint">{suffix}</span>}</span></label>
);
const Check = ({ label, v, on, testid }: { label: string; v: boolean; on: (v: boolean) => void; testid?: string }) => <label className="flex items-center justify-between gap-2"><span className="text-muted">{label}</span><input type="checkbox" data-testid={testid} checked={v} onChange={(e) => on(e.target.checked)} /></label>;
const Opt = ({ label, value, on }: { label: string; value: number | null; on: (v: number | null) => void }) => <label className="flex items-center justify-between gap-2"><span className="text-muted">{label}</span><input className={`${sel} w-[104px]`} placeholder="auto" defaultValue={value ?? ''} key={String(value)} onBlur={(e) => { const v = Number(e.target.value.replace(',', '.')); on(e.target.value.trim() === '' || !Number.isFinite(v) ? null : v); }} /></label>;
const H = ({ children }: { children: ReactNode }) => <h3 className="m-0 mt-1 text-[11.5px] font-extrabold uppercase tracking-[0.9px] text-muted">{children}</h3>;

export function MachineExtras() {
  const m = useCam((s) => s.doc.machines.find((x) => x.id === s.doc.setup.machine) ?? s.doc.machines[0]!);
  const patch = (p: Partial<typeof m>) => setDoc((d) => ({ ...d, machines: d.machines.map((x) => (x.id === m.id ? { ...x, ...p } : x)) }));
  return (
    <>
      <Num label="Spindle start" value={m.spinUp ?? 0} min={0} max={60} suffix="s" testid="cam-spinup" hint="Wait after the spindle is switched on" on={(spinUp) => patch({ spinUp })} />
      <Num label="Max feed" value={m.maxFeed} min={1} max={200000} suffix="/min" on={(maxFeed) => patch({ maxFeed })} />
      {['X', 'Y', 'Z'].map((n, k) => <Num key={n} label={`Travel ${n}`} value={m.travel[k]!} min={1} max={100000} suffix="mm" testid={`cam-travel-${n}`} on={(v) => patch({ travel: m.travel.map((t, i) => (i === k ? v : t)) as [number, number, number] })} />)}
    </>
  );
}

export function FixturesPanel() {
  const list = useCam((s) => s.doc.setup.fixtures);
  const put = (f: Fixture[]) => patchSetup({ fixtures: f });
  const set = (id: string, p: Partial<Fixture>) => put(list.map((f) => (f.id === id ? { ...f, ...p } : f)));
  return (
    <>
      <p className="m-0 text-[11.5px] text-faint">Boxes the tool must not touch, measured from the stock's lower left corner and from the table up.</p>
      {list.map((f) => (
        <div key={f.id} className="flex flex-col gap-1 rounded-md border border-line p-1.5" data-testid="cam-fixture">
          <div className="flex gap-1"><input aria-label="Clamp name" className={`${sel} min-w-0 flex-1`} value={f.name} onChange={(e) => set(f.id, { name: e.target.value.slice(0, 40) })} /><button type="button" aria-label={`Delete ${f.name}`} className="text-muted hover:text-err" onClick={() => put(list.filter((x) => x.id !== f.id))}><Ico name="close" size={13} /></button></div>
          <div className="grid grid-cols-2 gap-x-2">{(['x', 'y', 'w', 'd', 'h'] as const).map((k) => <label key={k} className="flex items-center gap-1 text-[11.5px] text-muted"><span className="w-9">{{ x: 'X', y: 'Y', w: 'Width', d: 'Depth', h: 'Height' }[k]}</span><NumberInput compact label={k} value={f[k]} min={k === 'x' || k === 'y' ? -5000 : 0.1} max={5000} onCommit={(v) => set(f.id, { [k]: v })} /></label>)}</div>
        </div>
      ))}
      <Button className="!min-h-7 text-xs" data-testid="cam-add-fixture" onClick={() => put([...list, { id: camId('f'), name: `Clamp ${list.length + 1}`, x: -20, y: 0, w: 20, d: 20, h: 30 }])}>Add clamp</Button>
    </>
  );
}

export function RotaryPanel() {
  const rot = useCam((s) => s.doc.setup.rotary);
  const on = rot.on;
  const m = useCam((s) => s.doc.machines.find((x) => x.id === s.doc.setup.machine) ?? s.doc.machines[0]!);
  return (
    <>
      <Check label="4th axis (A, along X)" v={on} testid="cam-rotary" on={(v) => patchSetup({ rotary: { ...rot, on: v } })} />
      {on && <>
        <Check label="A turns the other way" v={!!m.reverseA} testid="cam-reverse-a" on={(reverseA) => setDoc((d) => ({ ...d, machines: d.machines.map((x) => (x.id === m.id ? { ...x, reverseA } : x)) }))} />
        <p className="m-0 text-[11.5px] text-warn">Y0 and Z0 must be the middle of rotation. Try the program without a tool and with the spindle off first: the direction of A differs between machines.</p>
        <Check label="5 axes (3+2): table C on A" v={!!rot.five} testid="cam-five" on={(five) => patchSetup({ rotary: { ...rot, five } })} />
        {rot.five && <>
          <Check label="C turns the other way" v={!!m.reverseC} on={(reverseC) => setDoc((d) => ({ ...d, machines: d.machines.map((x) => (x.id === m.id ? { ...x, reverseC } : x)) }))} />
          <p className="m-0 text-[11.5px] text-faint">Each operation is cut at one fixed tilt. X0 Y0 Z0 must be the point where both axes cross.</p>
        </>}
        <p className="m-0 text-[11.5px] text-faint">Round bar: choose the Cylinder stock. It lies along X here.</p>
      </>}
    </>
  );
}

function FileButton({ label, accept, onFile, testid }: { label: string; accept: string; onFile: (f: File) => Promise<void>; testid?: string }) {
  const [err, setErr] = useState('');
  return (
    <>
      <label className="flex min-h-7 cursor-pointer items-center justify-center rounded-md border border-line bg-surface-2 text-[12px] font-bold hover:bg-surface-3">{label}<input type="file" data-testid={testid} accept={accept} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; setErr(''); if (f) onFile(f).catch((x) => setErr(x instanceof Error ? x.message : String(x))); }} /></label>
      {err && <p role="alert" className="m-0 text-[11.5px] text-err">{err}</p>}
    </>
  );
}

/** Extra fields of an operation. */
export function OpExtras({ op }: { op: Op }) {
  const tools = useCam((s) => s.doc.tools);
  const rotary = useCam((s) => s.doc.setup.rotary.on);
  const five = useCam((s) => !!s.doc.setup.rotary.five);
  const P = (p: Partial<Op>) => patchOp(op.id, p);
  const tool = tools.find((t) => t.id === op.toolId);
  const T = op.thread;
  const place = <><Num label="Offset X" value={op.text.x} suffix="mm" on={(x) => P({ text: { ...op.text, x } })} /><Num label="Offset Y" value={op.text.y} suffix="mm" on={(y) => P({ text: { ...op.text, y } })} /></>;
  return (
    <>
      {op.source === 'file' && ['engrave', 'cut2d', 'chamfer', 'contour', 'pocket'].includes(op.type) && <>
        <FileButton label={op.file ? `Change drawing (${op.file.name})` : 'Choose SVG or DXF…'} accept=".svg,.dxf" testid="cam-file" onFile={async (f) => { const c = await readDrawing(f); P({ file: c, fileScale: 1 }); }} />
        {op.file && <p className="m-0 text-[11.5px] text-faint" data-testid="cam-file-info">{(op.file.width * op.fileScale).toFixed(2)} × {(op.file.height * op.fileScale).toFixed(2)} mm · {op.file.curves.length} lines. {op.file.note}</p>}
        <Num label="Scale" value={op.fileScale} min={0.001} max={1000} on={(fileScale) => P({ fileScale })} />
        {place}
      </>}
      {['pocket', 'adaptive'].includes(op.type) && (
        <label className="flex items-center justify-between gap-2" title="Cut only what this larger, earlier tool could not reach"><span className="text-muted">Only the rest after</span>
          <select className={`${sel} max-w-[150px]`} data-testid="cam-rest" value={op.restTool} onChange={(e) => P({ restTool: e.target.value })}><option value="">(everything)</option>{tools.filter((t) => ['flat', 'bull', 'ball'].includes(t.type) && t.diameter > (tool?.diameter ?? 0)).map((t) => <option key={t.id} value={t.id}>T{t.number} {t.name}</option>)}</select>
        </label>
      )}
      {op.type === 'bore' && <>
        <Num label="Ramp angle" value={op.rampAngle} min={0.5} max={45} suffix="°" on={(rampAngle) => P({ rampAngle })} />
        <Num label="Step-down per turn" value={op.stepdown} min={0.01} max={100} suffix="mm" on={(stepdown) => P({ stepdown })} />
        <Num label="Step-over" value={op.stepover} min={0.01} max={200} suffix="mm" on={(stepover) => P({ stepover })} />
        <Num label="Stock to leave (side)" value={op.leaveRadial} min={-5} max={50} suffix="mm" on={(leaveRadial) => P({ leaveRadial })} />
        <Num label="Below through holes" value={op.breakthrough} min={0} max={20} suffix="mm" on={(breakthrough) => P({ breakthrough })} />
      </>}
      {op.type === 'thread' && <>
        <Num label="Thread Ø (M…)" value={T.major} min={1} max={500} suffix="mm" testid="cam-thread-major" on={(major) => P({ thread: { ...T, major } })} />
        <Num label="Pitch" value={T.pitch} min={0.1} max={20} suffix="mm" testid="cam-thread-pitch" on={(pitch) => P({ thread: { ...T, pitch } })} />
        <Num label="Passes" value={T.passes} min={1} max={20} integer on={(passes) => P({ thread: { ...T, passes } })} />
        <Check label="Left-hand thread" v={T.left} on={(left) => P({ thread: { ...T, left } })} />
        <label className="flex items-center justify-between gap-2"><span className="text-muted">Where</span><select className={sel} data-testid="cam-thread-side" value={op.threadSide} onChange={(e) => P({ threadSide: e.target.value as 'inside' })}><option value="inside">In holes</option><option value="outside">On pins</option></select></label>
        {op.threadSide === 'outside' && <p className="m-0 text-[11.5px] text-faint">The pin must already be milled to Ø{T.major} mm. Set "Hole Ø" for pins of another size.</p>}
        {op.threadSide === 'inside' && <p className="m-0 text-[11.5px] text-faint">Core hole Ø{(T.major - 1.0825 * T.pitch).toFixed(2)} mm. The tool diameter is measured over the cutting tip.</p>}
      </>}
      {op.type === 'tap' && <>
        <Num label="Thread Ø (M…)" value={T.major} min={1} max={100} suffix="mm" testid="cam-tap-major" on={(major) => P({ thread: { ...T, major } })} />
        <Num label="Pitch" value={T.pitch} min={0.1} max={10} suffix="mm" testid="cam-tap-pitch" on={(pitch) => P({ thread: { ...T, pitch } })} />
        <Check label="Left-hand thread" v={T.left} on={(left) => P({ thread: { ...T, left } })} />
        <p className="m-0 text-[11.5px] text-faint">Drill Ø{(T.major - T.pitch).toFixed(2)} mm first. The feed follows from speed × pitch: {Math.round((tool?.rpm ?? 0) * T.pitch)} mm/min.</p>
      </>}
      {op.type === 'pencil' && <>
        <Num label="Corner from" value={op.cornerAngle} min={5} max={80} suffix="°" testid="cam-corner" on={(cornerAngle) => P({ cornerAngle })} hint="Inside corners that turn less than this are left out" />
        <Num label="Passes" value={op.passes} min={1} max={20} integer testid="cam-pencil-passes" on={(passes) => P({ passes })} hint="1 = only the corner; more adds passes on both sides" />
        {op.passes > 1 && <Num label="Step-over" value={op.stepover} min={0.01} max={50} suffix="mm" on={(stepover) => P({ stepover })} />}
        <Num label="Grid resolution" value={op.sampleStep} min={0.05} max={10} suffix="mm" on={(sampleStep) => P({ sampleStep })} />
        <Num label="Stock to leave (floor)" value={op.leaveAxial} min={-5} max={50} suffix="mm" on={(leaveAxial) => P({ leaveAxial })} />
      </>}
      {op.type === 'multiaxis' && <>
        <Num label="Most lean" value={op.tilt ?? 30} min={0} max={80} suffix="°" testid="cam-5x-tilt" on={(tilt) => P({ tilt })} hint="How far the tool may tilt from upright to follow the surface" />
        <Num label="Step-over" value={op.stepover} min={0.02} max={50} suffix="mm" testid="cam-5x-step" on={(stepover) => P({ stepover })} />
        <Num label="Sample step" value={op.sampleStep} min={0.05} max={10} suffix="mm" on={(sampleStep) => P({ sampleStep })} />
        <Num label="Direction" value={op.angle} min={-180} max={180} suffix="°" on={(angle) => P({ angle })} />
        <p className="m-0 text-[11.5px] text-faint">Ball end mill, table-on-table A/C machine (LinuxCNC or Fanuc style). The tip is written in table coordinates, so the control needs no TCP.</p>
      </>}
      {op.type === 'rotary' && <>
        <label className="flex items-center justify-between gap-2"><span className="text-muted">Direction</span><select className={sel} data-testid="cam-rot-style" value={op.rotary.style} onChange={(e) => P({ rotary: { ...op.rotary, style: e.target.value as 'around' } })}><option value="around">Around the part</option><option value="along">Along the axis</option></select></label>
        <Check label="Rough in layers" v={op.rotary.rough} testid="cam-rot-rough" on={(rough) => P({ rotary: { ...op.rotary, rough } })} />
        {op.rotary.rough && <Num label="Step-down" value={op.stepdown} min={0.05} max={50} suffix="mm" on={(stepdown) => P({ stepdown })} />}
        <Num label="Step-over" value={op.stepover} min={0.02} max={50} suffix="mm" testid="cam-rot-step" on={(stepover) => P({ stepover })} />
        <Num label="Sample step" value={op.sampleStep} min={0.05} max={10} suffix="mm" on={(sampleStep) => P({ sampleStep })} />
        <Num label="Stock to leave" value={op.leaveRadial} min={0} max={50} suffix="mm" testid="cam-rot-leave" on={(leaveRadial) => P({ leaveRadial })} />
        <Opt label="Start X" value={op.rotary.x0} on={(x0) => P({ rotary: { ...op.rotary, x0 } })} />
        <Opt label="End X" value={op.rotary.x1} on={(x1) => P({ rotary: { ...op.rotary, x1 } })} />
        <p className="m-0 text-[11.5px] text-faint">X as in the 3D view. Leave the ends that the chuck and the tailstock hold.</p>
      </>}
      {(op.type === 'bore' || op.type === 'thread' || op.type === 'tap') && <>
        <Num label="Hole Ø from (0 = auto)" value={op.dMin} min={0} max={1000} suffix="mm" on={(dMin) => P({ dMin })} />
        <Num label="Hole Ø to (0 = auto)" value={op.dMax} min={0} max={1000} suffix="mm" on={(dMax) => P({ dMax })} />
      </>}
      {op.type === 'raster' && <>
        <FileButton label={op.image ? `Change picture (${op.image.name})` : 'Choose a picture…'} accept="image/*" testid="cam-image" onFile={async (f) => P({ image: await readPicture(f) })} />
        {op.image && <p className="m-0 text-[11.5px] text-faint">{op.raster.width.toFixed(1)} × {((op.raster.width * op.image.h) / op.image.w).toFixed(1)} mm</p>}
        <Num label="Width" value={op.raster.width} min={1} max={5000} suffix="mm" on={(width) => P({ raster: { ...op.raster, width } })} />
        <Num label="Lines per mm" value={op.raster.lines} min={0.5} max={40} on={(lines) => P({ raster: { ...op.raster, lines } })} />
        <label className="flex items-center justify-between gap-2"><span className="text-muted">Shades</span><select className={sel} value={op.raster.mode} onChange={(e) => P({ raster: { ...op.raster, mode: e.target.value as 'gray' } })}><option value="gray">Power by darkness</option><option value="dither">Dots (dither)</option></select></label>
        <Num label="Power for light grey" value={op.raster.min} min={0} max={100} suffix="%" on={(min) => P({ raster: { ...op.raster, min } })} />
        <Num label="Power for black" value={op.power} min={1} max={100} suffix="%" on={(power) => P({ power })} />
        <Num label="Run-up at the ends" value={op.raster.overscan} min={0} max={50} suffix="mm" on={(overscan) => P({ raster: { ...op.raster, overscan } })} />
        <Check label="Negative" v={op.raster.invert} on={(invert) => P({ raster: { ...op.raster, invert } })} />
        <Num label="Head Z offset" value={op.cutZ} min={-100} max={100} suffix="mm" on={(cutZ) => P({ cutZ })} />
        {place}
      </>}
      {rotary && <>
        <H>4th axis</H>
        {!op.wrap && <Num label="Turn the part to" value={op.index} min={-360} max={360} suffix="°" testid="cam-index" on={(index) => P({ index })} />}
        {!op.wrap && five && <Num label="Turn the table (C) to" value={op.index2} min={-360} max={360} suffix="°" testid="cam-index2" on={(index2) => P({ index2 })} />}
        {['engrave', 'cut2d', 'raster'].includes(op.type) && <Check label="Wrap around the part" v={op.wrap} testid="cam-wrap" on={(wrap) => P({ wrap, ...(wrap ? { index: 0 } : {}) })} />}
      </>}
    </>
  );
}

const PK: Array<[ProbeKind, string]> = [['z', 'Top (Z)'], ['corner', 'Corner (X, Y, Z)'], ['hole', 'Middle of a hole'], ['boss', 'Middle of a pin or block'], ['tool', 'Length of the next tool (Z)']];
/** Programs that find the work zero. */
export function ProbePanel() {
  const m = useCam((s) => s.doc.machines.find((x) => x.id === s.doc.setup.machine) ?? s.doc.machines[0]!);
  const [j, setJ] = useState(defaultProbe);
  const P = (p: Partial<ProbeJob>) => setJ({ ...j, ...p });
  let text = '', bad = '';
  try { text = probeProgram(j, m.post); } catch (e) { bad = e instanceof Error ? e.message : String(e); }
  return (
    <>
      <select className={sel} data-testid="cam-probe-kind" aria-label="What to probe" value={j.kind} onChange={(e) => P({ kind: e.target.value as ProbeKind })}>{PK.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      {j.kind === 'corner' && <select className={sel} aria-label="Corner" value={j.corner} onChange={(e) => P({ corner: e.target.value as 'fl' })}><option value="fl">Front left</option><option value="fr">Front right</option><option value="bl">Back left</option><option value="br">Back right</option></select>}
      <Num label="Probe ball Ø" value={j.tip} min={0.1} max={50} suffix="mm" on={(tip) => P({ tip })} />
      {j.kind !== 'hole' && <Num label="Plate thickness" value={j.plateZ} min={0} max={100} suffix="mm" testid="cam-probe-plate" hint="0 = the probe touches the part itself" on={(plateZ) => P({ plateZ })} />}
      {j.kind === 'corner' && <Num label="Plate wall" value={j.plateXY} min={0} max={100} suffix="mm" on={(plateXY) => P({ plateXY })} />}
      {(j.kind === 'hole' || j.kind === 'boss') && <Num label="Its size" value={j.size} min={1} max={1000} suffix="mm" on={(size) => P({ size })} />}
      {(j.kind === 'corner' || j.kind === 'boss') && <Num label="Depth beside the part" value={j.depth} min={0.5} max={100} suffix="mm" on={(depth) => P({ depth })} />}
      <Num label="Search distance" value={j.search} min={1} max={200} suffix="mm" on={(search) => P({ search })} />
      <Num label="Retract" value={j.back} min={0.2} max={50} suffix="mm" on={(back) => P({ back })} />
      <Num label="Fast feed" value={j.fast} min={1} max={2000} suffix="/min" on={(fast) => P({ fast })} />
      <Num label="Slow feed" value={j.slow} min={1} max={500} suffix="/min" on={(slow) => P({ slow })} />
      <p className="m-0 text-[11.5px] text-warn">{probeStart(j)} The spindle is off. Test the probe by hand first.</p>
      {bad && <p role="alert" className="m-0 text-[11.5px] text-err" data-testid="cam-probe-error">{bad}</p>}
      {text && <textarea readOnly aria-label="Probing program" data-testid="cam-probe-text" rows={5} className="w-full rounded-md border border-line bg-page p-1.5 font-mono text-[10.5px]" value={text} />}
      <Button className="!min-h-7 text-xs" data-testid="cam-probe-save" disabled={!text} onClick={() => saveBlob(`probe-${j.kind}.${m.post === 'linuxcnc' ? 'ngc' : 'gcode'}`, text, 'text/plain')}>Save probing program</Button>
    </>
  );
}

/** Checks the job, shows the program, and saves it. Serious problems must be confirmed. */
export function ExportDialog({ ids, onClose }: { ids?: string[]; onClose: () => void }) {
  const results = useCam((s) => s.results);
  const items = useMemo(() => jobCheck(ids), [results, ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const text = useMemo(() => { try { return { g: gcodeFor(ids), bad: '' }; } catch (e) { return { g: '', bad: e instanceof Error ? e.message : String(e) }; } }, [results, ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sure, setSure] = useState(false);
  const errors = items.filter((x) => x.level === 'error');
  const lines = text.g.split('\n');
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content aria-describedby={undefined} data-testid="cam-export-dialog" className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-24px)] w-[min(760px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-2 rounded-xl border border-line-strong bg-surface p-4 text-[13px] shadow-2xl outline-none">
          <Dialog.Title className="m-0 text-base font-extrabold">Check and save G-code</Dialog.Title>
          <div className="max-h-[38vh] overflow-y-auto" data-testid="cam-check">
            {!items.length && <p className="m-0 text-ok">No problems found by the check.</p>}
            {items.map((x, i) => <div key={i} className={x.level === 'error' ? 'text-err' : 'text-warn'}><b>{x.level === 'error' ? 'Problem' : 'Note'}{x.op ? `, ${x.op}` : ''}:</b> {x.text}</div>)}
            {text.bad && <div className="text-err">{text.bad}</div>}
          </div>
          <p className="m-0 text-[12px] text-faint">The check cannot see your machine: clamps you did not enter, a wrong zero point or a worn tool. Run new programs above the part first.</p>
          <textarea readOnly aria-label="G-code" data-testid="cam-preview" rows={12} className="w-full rounded-md border border-line bg-page p-2 font-mono text-[11.5px]" value={lines.length > 4000 ? `${lines.slice(0, 4000).join('\n')}\n… ${lines.length - 4000} more lines in the file` : text.g} />
          {!!errors.length && <label className="flex items-center gap-2 font-bold text-err"><input type="checkbox" data-testid="cam-sure" checked={sure} onChange={(e) => setSure(e.target.checked)} />I have looked at the problems and want this file anyway.</label>}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" data-testid="cam-save" disabled={!text.g || (!!errors.length && !sure)} onClick={() => { exportGcode(ids); onClose(); }}>Save ({lines.length} lines)</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
