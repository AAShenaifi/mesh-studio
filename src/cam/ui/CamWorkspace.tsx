// CAM workspace (Fusion / Onshape CAM style): setup, tool library, operations, toolpath preview,
// playback + material-removal simulation, machining time and G-code / SVG / DXF output.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, NumberInput } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { useSceneStore } from '../../store/useSceneStore';
import { useCadStore } from '../../cad/cadStore';
import { bundledFonts } from '../../features/nameplate/fonts';
import { useCamUi } from '../handoff';
import {
  addOp, addTool, live, machine, moveOp, patchOp, patchSetup, patchStock, patchTool, removeOp, removeTool, resetSim, setDoc, setSimRes, setSource, setTime, simulateAll, stockPreview, useCam,
} from '../store';
import { exportDxf, exportRd, exportSvg, times } from '../output';
import { fmtTime } from '../engine/post';
import { CamView } from './CamView';
import { MachineDialog } from '../machine/MachinePanel';
import { LatheDialog } from '../lathe/LathePanel';
import { ExportDialog, FixturesPanel, MachineExtras, OpExtras, ProbePanel, RotaryPanel } from './CamExtras';
import { chipFor, feedsSpeeds, MATERIALS, OP_LABEL, TOOL_LABEL, type Op, type OpType, type Tool, type ToolType } from '../types';

const sel = 'rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px] text-ink';
const H = ({ children }: { children: ReactNode }) => <h3 className="m-0 text-[11.5px] font-extrabold uppercase tracking-[0.9px] text-muted">{children}</h3>;

function Sec({ title, children, action, open: open0 = true, testid, icon }: { title: string; children: ReactNode; action?: ReactNode; open?: boolean; testid?: string; icon?: string }) {
  const [open, setOpen] = useState(open0);
  return (
    <section className="border-b border-line" data-testid={testid}>
      <div className="flex items-center justify-between px-3 py-2">
        <button type="button" className="flex items-center gap-1.5 text-muted hover:text-ink" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <Ico name="chevron" size={12} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
          {icon && <Ico name={icon} size={15} className="text-accent-hi" />}
          <H>{title}</H>
        </button>
        {action}
      </div>
      {open && <div className="flex flex-col gap-1 px-3.5 pb-3 text-[12.5px]">{children}</div>}
    </section>
  );
}

function Num({ label, value, onCommit, min = -10000, max = 100000, testid, suffix, integer, hint }: { label: string; value: number; onCommit: (v: number) => void; min?: number; max?: number; testid?: string; suffix?: string; integer?: boolean; hint?: string }) {
  return (
    <label className="flex items-center justify-between gap-2" data-testid={testid} title={hint}>
      <span className="min-w-0 truncate text-muted">{label}</span>
      <span className="flex w-[104px] shrink-0 items-center gap-1">
        <NumberInput compact value={value} onCommit={onCommit} min={min} max={max} integer={integer} label={label} />
        {suffix && <span className="w-7 text-[10.5px] text-faint">{suffix}</span>}
      </span>
    </label>
  );
}

function OptNum({ label, value, onCommit, testid, placeholder }: { label: string; value: number | null; onCommit: (v: number | null) => void; testid?: string; placeholder: string }) {
  const [draft, setDraft] = useState(value === null ? '' : String(value));
  useEffect(() => setDraft(value === null ? '' : String(value)), [value]);
  const commit = () => {
    const t = draft.trim();
    if (!t) { if (value !== null) onCommit(null); return; }
    const n = Number(t.replace(',', '.'));
    if (Number.isFinite(n) && n !== value) onCommit(n);
  };
  return (
    <label className="flex items-center justify-between gap-2" data-testid={testid}>
      <span className="text-muted">{label}</span>
      <span className="flex w-[104px] items-center gap-1">
        <input value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} className="w-full min-w-0 rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-right font-mono text-[12px] outline-none focus:border-accent-hi" />
        <span className="w-7 text-[10.5px] text-faint">mm</span>
      </span>
    </label>
  );
}

function Pick<T extends string>({ label, value, options, onChange, testid }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void; testid?: string }) {
  return (
    <label className="flex items-center justify-between gap-2">
      <span className="text-muted">{label}</span>
      <select data-testid={testid} className={`${sel} max-w-[150px]`} value={value} onChange={(e) => onChange(e.target.value as T)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    </label>
  );
}

function Check({ label, checked, onChange, testid }: { label: string; checked: boolean; onChange: (v: boolean) => void; testid?: string }) {
  return <label className="flex items-center gap-2"><input type="checkbox" data-testid={testid} checked={checked} onChange={(e) => onChange(e.target.checked)} /> <span className="text-muted">{label}</span></label>;
}

// ---------------------------------------------------------------- source

function SourcePicker() {
  const objects = useSceneStore((s) => s.objects);
  const cadBodies = useCadStore((s) => s.build?.bodies.length ?? 0);
  const source = useCam((s) => s.source);
  const part = useCam((s) => s.part);
  const loading = useCam((s) => s.loading);
  const cur = source?.kind === 'model' ? `model:${source.id}` : source?.kind === 'cad' ? 'cad' : '';
  const fallbackPick = !cadBodies && objects.length ? `model:${objects[0]!.id}` : 'cad';
  const [pick, setPick] = useState(cur || fallbackPick);
  useEffect(() => { if (cur) setPick(cur); }, [cur]);
  const load = () => {
    if (pick === 'cad') void setSource({ kind: 'cad' });
    else {
      const o = objects.find((x) => `model:${x.id}` === pick);
      if (o) void setSource({ kind: 'model', id: o.id, name: o.name });
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-1.5">
        <select data-testid="cam-source" className={`${sel} min-w-0 flex-1`} value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="cad">Part Studio part{cadBodies ? '' : ' (empty)'}</option>
          {objects.map((o) => <option key={o.id} value={`model:${o.id}`}>Model: {o.name}</option>)}
        </select>
        <Button className="!min-h-7 px-2 text-xs" data-testid="cam-load" onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Load'}</Button>
      </div>
      {part && (
        <p className="m-0 text-[11.5px] text-faint" data-testid="cam-part-info">
          {part.name}: {(part.info.max[0] - part.info.min[0]).toFixed(1)} × {(part.info.max[1] - part.info.min[1]).toFixed(1)} × {(part.info.max[2] - part.info.min[2]).toFixed(1)} mm · {part.info.holes.length} hole{part.info.holes.length === 1 ? '' : 's'} found
        </p>
      )}
      {part?.info.partError && <p className="m-0 text-[11.5px] text-warn">{part.info.partError}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- setup

function SetupPanel() {
  const setup = useCam((s) => s.doc.setup);
  const machines = useCam((s) => s.doc.machines);
  const part = useCam((s) => s.part);
  const st = useMemo(() => (part ? stockPreview() : null), [part, setup]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = machines.find((x) => x.id === setup.machine) ?? machines[0]!;
  const patchMachine = (p: Partial<typeof m>) => setDoc((d) => ({ ...d, machines: d.machines.map((x) => (x.id === m.id ? { ...x, ...p } : x)) }));
  return (
    <>
      <Pick label="Stock" testid="cam-stock-kind" value={setup.stock.kind} options={[['box', 'Box from model'], ['cylinder', 'Cylinder (round bar)']]} onChange={(kind) => patchStock({ kind })} />
      <Num label="Side offset" testid="cam-off-xy" value={setup.stock.offXY} min={0} max={500} suffix="mm" onCommit={(offXY) => patchStock({ offXY })} />
      <Num label="Top offset" testid="cam-off-top" value={setup.stock.offTop} min={0} max={500} suffix="mm" onCommit={(offTop) => patchStock({ offTop })} />
      <Num label="Bottom offset" testid="cam-off-bottom" value={setup.stock.offBottom} min={0} max={500} suffix="mm" onCommit={(offBottom) => patchStock({ offBottom })} />
      {setup.stock.kind === 'cylinder' && <Num label="Diameter (0 = fit)" testid="cam-stock-dia" value={setup.stock.diameter} min={0} max={5000} suffix="mm" onCommit={(diameter) => patchStock({ diameter })} />}
      {st && <p className="m-0 font-mono text-[11px] text-faint" data-testid="cam-stock-size">Stock {(st.max[0] - st.min[0]).toFixed(2)} × {(st.max[1] - st.min[1]).toFixed(2)} × {(st.max[2] - st.min[2]).toFixed(2)} mm</p>}
      <Pick label="Work origin" testid="cam-origin" value={setup.origin} options={[['corner-top', 'Stock corner, top'], ['center-top', 'Stock centre, top'], ['corner-bottom', 'Stock corner, bottom'], ['center-bottom', 'Stock centre, bottom'], ['model', 'Model origin']]} onChange={(origin) => patchSetup({ origin })} />
      <Pick label="Machine" testid="cam-machine" value={setup.machine} options={machines.map((x) => [x.id, x.name] as [string, string])} onChange={(machine) => { patchSetup({ machine }); }} />
      <p className="m-0 text-[11px] text-faint">Post: {m.post === 'grbl' ? 'GRBL (no tool changer, M0 pauses)' : m.post === 'linuxcnc' ? 'Mach3 / LinuxCNC (M6, G43, canned cycles)' : m.post === 'marlin' ? 'Marlin (M3/M5 laser, M0 pauses)' : 'Fanuc (O-number, N-lines, G28, canned cycles)'}</p>
      <Pick label="Circles" testid="cam-arcs" value={m.arcs ? 'arcs' : 'lines'} options={[['lines', 'Short lines (works everywhere)'], ['arcs', 'G2 / G3 arcs (smaller, smoother)']]} onChange={(v) => patchMachine({ arcs: v === 'arcs' })} />
      <MachineExtras />
      <Num label="Rapid XY" testid="cam-rapid-xy" value={m.rapidXY} min={10} max={100000} suffix="/min" onCommit={(rapidXY) => patchMachine({ rapidXY })} />
      <Num label="Max spindle" value={m.maxRpm} min={0} max={100000} suffix="rpm" integer onCommit={(maxRpm) => patchMachine({ maxRpm })} />
      <Num label="Clearance" testid="cam-clearance" value={setup.clearance} min={0.5} max={200} suffix="mm" onCommit={(clearance) => patchSetup({ clearance })} hint="Rapid height above the stock top" />
      <Num label="Retract" value={setup.retract} min={0.1} max={100} suffix="mm" onCommit={(retract) => patchSetup({ retract })} hint="Plunges start this far above the stock" />
      <Pick label="Coolant" testid="cam-coolant" value={setup.coolant} options={[['off', 'Off'], ['flood', 'Flood (M8)'], ['mist', 'Mist (M7)']]} onChange={(coolant) => patchSetup({ coolant })} />
    </>
  );
}

// ---------------------------------------------------------------- tools

function ToolEditor({ t }: { t: Tool }) {
  const [mat, setMat] = useState('aluminium');
  const m = machine();
  const mm = MATERIALS.find((x) => x.id === mat) ?? MATERIALS[0]!;
  const beam = ['laser', 'plasma', 'knife'].includes(t.type);
  const P = (p: Partial<Tool>) => patchTool(t.id, p);
  return (
    <div className="mt-1 flex flex-col gap-1 rounded-lg border border-line bg-surface-2 p-2" data-testid="cam-tool-editor">
      <input className={sel} value={t.name} onChange={(e) => P({ name: e.target.value })} data-testid="cam-tool-name" />
      <Pick label="Type" testid="cam-tool-type" value={t.type} options={(Object.keys(TOOL_LABEL) as ToolType[]).map((k) => [k, TOOL_LABEL[k]])} onChange={(type) => P({ type })} />
      <Num label="Number (T)" value={t.number} min={0} max={999} integer onCommit={(number) => P({ number })} />
      {!beam && <>
        <Num label="Diameter" testid="cam-tool-dia" value={t.diameter} min={0.05} max={200} suffix="mm" onCommit={(diameter) => P({ diameter })} />
        <Num label="Flutes" testid="cam-tool-flutes" value={t.flutes} min={1} max={12} integer onCommit={(flutes) => P({ flutes })} />
        {t.type === 'bull' && <Num label="Corner radius" value={t.cornerRadius} min={0} max={t.diameter / 2} suffix="mm" onCommit={(cornerRadius) => P({ cornerRadius })} />}
        {['vbit', 'chamfer', 'drill'].includes(t.type) && <Num label="Included angle" testid="cam-tool-angle" value={t.angle} min={10} max={170} suffix="°" onCommit={(angle) => P({ angle })} />}
        {['vbit', 'chamfer'].includes(t.type) && <Num label="Tip diameter" value={t.tipDiameter} min={0} max={t.diameter} suffix="mm" onCommit={(tipDiameter) => P({ tipDiameter })} />}
        <Num label="Flute length" value={t.fluteLength} min={0.1} max={500} suffix="mm" onCommit={(fluteLength) => P({ fluteLength })} />
        <Num label="Stick-out" testid="cam-tool-stickout" value={t.stickout} min={0.1} max={500} suffix="mm" onCommit={(stickout) => P({ stickout })} hint="Tip to holder face" />
        <Num label="Holder Ø" value={t.holderDiameter} min={1} max={300} suffix="mm" onCommit={(holderDiameter) => P({ holderDiameter })} />
        <Num label="Spindle" testid="cam-tool-rpm" value={t.rpm} min={0} max={100000} suffix="rpm" integer onCommit={(rpm) => P({ rpm })} />
      </>}
      {beam && <Num label={t.type === 'knife' ? 'Blade offset' : 'Kerf'} testid="cam-tool-kerf" value={t.kerf} min={0} max={20} suffix="mm" onCommit={(kerf) => P({ kerf })} />}
      <Num label="Feed" testid="cam-tool-feed" value={t.feed} min={1} max={100000} suffix="/min" onCommit={(feed) => P({ feed })} />
      <Num label="Plunge" testid="cam-tool-plunge" value={t.plunge} min={1} max={100000} suffix="/min" onCommit={(plunge) => P({ plunge })} />
      {!beam && <>
        <Num label="Step-down" value={t.stepdown} min={0.01} max={100} suffix="mm" onCommit={(stepdown) => P({ stepdown })} />
        <Num label="Step-over" value={t.stepover} min={0.01} max={200} suffix="mm" onCommit={(stepover) => P({ stepover })} />
        <div className="mt-1 flex flex-col gap-1 border-t border-line pt-1.5">
          <H>Feeds &amp; speeds</H>
          <Pick label="Material" testid="cam-fs-material" value={mat} options={MATERIALS.map((x) => [x.id, x.label] as [string, string])} onChange={setMat} />
          <Num label="Chip load" testid="cam-tool-chip" value={t.chipLoad} min={0.001} max={2} suffix="mm" onCommit={(chipLoad) => P({ chipLoad })} />
          <p className="m-0 text-[11px] text-faint">Feed = rpm × flutes × chip load = {Math.round(t.rpm * t.flutes * t.chipLoad)} mm/min</p>
          <div className="grid grid-cols-2 gap-1">
            <Button className="!min-h-7 text-[11.5px]" data-testid="cam-fs-feed" onClick={() => P({ feed: Math.round(t.rpm * t.flutes * t.chipLoad), plunge: Math.round((t.rpm * t.flutes * t.chipLoad) / 3) })}>Feed from chip load</Button>
            <Button className="!min-h-7 text-[11.5px]" data-testid="cam-fs-calc" onClick={() => { const chip = chipFor(mm, t.diameter); const r = feedsSpeeds(t, mm.vc, chip, m.maxRpm); P({ ...r, chipLoad: chip }); }}>From material</Button>
          </div>
        </div>
      </>}
      <button type="button" className="self-start text-[11.5px] font-bold text-err" onClick={() => removeTool(t.id)}>Delete tool</button>
    </div>
  );
}

function ToolsPanel() {
  const tools = useCam((s) => s.doc.tools);
  const selTool = useCam((s) => s.selTool);
  const [type, setType] = useState<ToolType>('flat');
  const t = tools.find((x) => x.id === selTool);
  return (
    <>
      <div className="flex flex-col">
        {tools.map((x) => (
          <button key={x.id} type="button" data-testid={`cam-tool-row-${x.number}`} onClick={() => useCam.setState({ selTool: selTool === x.id ? null : x.id })} className={`flex items-center justify-between rounded-md px-1.5 py-1 text-left ${selTool === x.id ? 'bg-surface-3 text-ink' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}>
            <span className="truncate"><span className="font-mono text-faint">T{x.number}</span> {x.name}</span>
            <span className="shrink-0 font-mono text-[11px] text-faint">{['laser', 'plasma', 'knife'].includes(x.type) ? '' : `Ø${x.diameter}`}</span>
          </button>
        ))}
      </div>
      <div className="flex gap-1.5">
        <select data-testid="cam-add-tool-type" className={`${sel} min-w-0 flex-1`} value={type} onChange={(e) => setType(e.target.value as ToolType)}>{(Object.keys(TOOL_LABEL) as ToolType[]).map((k) => <option key={k} value={k}>{TOOL_LABEL[k]}</option>)}</select>
        <Button className="!min-h-7 px-2 text-xs" data-testid="cam-add-tool" onClick={() => addTool(type)}>Add tool</Button>
      </div>
      {t && <ToolEditor t={t} />}
    </>
  );
}

// ---------------------------------------------------------------- operations

function OpsPanel() {
  const ops = useCam((s) => s.doc.ops);
  const results = useCam((s) => s.results);
  const selOp = useCam((s) => s.selOp);
  const [type, setType] = useState<OpType>('pocket');
  const tm = useMemo(() => times(), [results, ops]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="flex gap-1.5">
        <select data-testid="cam-add-op-type" className={`${sel} min-w-0 flex-1`} value={type} onChange={(e) => setType(e.target.value as OpType)}>{(Object.keys(OP_LABEL) as OpType[]).map((k) => <option key={k} value={k}>{OP_LABEL[k]}</option>)}</select>
        <Button className="!min-h-7 px-2 text-xs" data-testid="cam-add-op" onClick={() => addOp(type)}>Add</Button>
      </div>
      {!ops.length && <p className="m-0 text-[11.5px] text-faint">Add operations in machining order: facing, roughing, finishing, drilling, then chamfers.</p>}
      <div className="flex flex-col gap-0.5" data-testid="cam-op-list">
        {ops.map((o, i) => {
          const r = results[o.id];
          const bad = !!r?.error;
          const warn = !bad && (r?.warnings.some((w) => !w.startsWith('Line width')) ?? false);
          return (
            <div key={o.id} data-testid="cam-op-row" data-op={o.id} className={`group flex items-center gap-1 rounded-md px-1 py-0.5 ${selOp === o.id ? 'bg-surface-3' : 'hover:bg-surface-3'}`}>
              <button type="button" title={o.visible ? 'Hide toolpath' : 'Show toolpath'} className="text-muted hover:text-ink" onClick={() => patchOp(o.id, { visible: !o.visible })} data-testid="cam-op-eye"><Ico name={o.visible ? 'eye' : 'eyeoff'} size={14} /></button>
              <input type="checkbox" title="Include in the program" checked={o.enabled} onChange={(e) => patchOp(o.id, { enabled: e.target.checked })} data-testid="cam-op-enabled" />
              <button type="button" className={`min-w-0 flex-1 truncate text-left ${o.enabled ? 'text-ink' : 'text-faint line-through'}`} onClick={() => useCam.setState({ selOp: selOp === o.id ? null : o.id })}>
                <span className="font-mono text-faint">{i + 1}</span> {o.name}
              </button>
              {bad && <span title={r!.error} className="text-err"><Ico name="warning" size={13} /></span>}
              {warn && <span title={r!.warnings.join('\n')} className="text-warn"><Ico name="warning" size={13} /></span>}
              <span className="shrink-0 font-mono text-[10.5px] text-faint">{tm.per[o.id] !== undefined ? fmtTime(tm.per[o.id]!) : ''}</span>
              <span className="hidden gap-0.5 group-hover:flex">
                <button type="button" title="Move up" onClick={() => moveOp(o.id, -1)} className="text-muted hover:text-ink"><Ico name="up" size={12} /></button>
                <button type="button" title="Move down" onClick={() => moveOp(o.id, 1)} className="rotate-180 text-muted hover:text-ink"><Ico name="up" size={12} /></button>
                <button type="button" title="Delete" onClick={() => removeOp(o.id)} className="text-muted hover:text-err"><Ico name="delete" size={12} /></button>
              </span>
            </div>
          );
        })}
      </div>
      {ops.length > 0 && <p className="m-0 mt-1 text-[12px]" data-testid="cam-total-time">Total machining time: <b className="font-mono">{fmtTime(tm.total)}</b></p>}
    </>
  );
}

function OpEditor({ op }: { op: Op }) {
  const tools = useCam((s) => s.doc.tools);
  const r = useCam((s) => s.results[op.id]);
  const part = useCam((s) => s.part);
  const cadDoc = useCadStore((s) => s.doc);
  const P = (p: Partial<Op>) => patchOp(op.id, p);
  const t = op.type;
  const [saving, setSaving] = useState(false);
  const only = useMemo(() => [op.id], [op.id]);
  const sketches = cadDoc.features.filter((f) => f.type === 'sketch');
  const curvesSrc = t === 'engrave' || t === 'cut2d' || t === 'chamfer' || t === 'contour' || t === 'pocket';
  const srcOptions0: Array<[Op['source'], string]> = t === 'engrave' ? [['text', 'Text'], ['sketch', 'CAD sketch']] : t === 'cut2d' ? [['section', 'Section of the part'], ['silhouette', 'Silhouette (top view)'], ['sketch', 'CAD sketch'], ['text', 'Text']] : t === 'chamfer' ? [['section', 'Part edges'], ['sketch', 'CAD sketch'], ['text', 'Text']] : t === 'pocket' ? [['section', 'Pockets in the part'], ['sketch', 'CAD sketch'], ['text', 'Text']] : [['silhouette', 'Silhouette'], ['section', 'Section at height'], ['sketch', 'CAD sketch'], ['text', 'Text']];
  const srcOptions: Array<[Op['source'], string]> = [...srcOptions0, ['file', 'SVG / DXF file']];
  const fonts = bundledFonts();
  return (
    <aside className="flex w-[280px] shrink-0 flex-col overflow-y-auto border-l border-line bg-surface text-[12.5px] max-md:w-[240px]" data-testid="cam-op-editor">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <input className={`${sel} min-w-0 flex-1 font-bold`} value={op.name} onChange={(e) => P({ name: e.target.value })} data-testid="cam-op-name" />
        <button type="button" className="ml-1 text-muted hover:text-ink" onClick={() => useCam.setState({ selOp: null })} title="Close"><Ico name="close" size={14} /></button>
      </div>
      <div className="flex flex-col gap-1 px-3.5 py-2">
        <p className="m-0 text-[11px] font-bold uppercase tracking-wide text-faint">{OP_LABEL[t]}</p>
        <Pick label="Tool" testid="cam-op-tool" value={op.toolId} options={tools.map((x) => [x.id, `T${x.number} ${x.name}`] as [string, string])} onChange={(toolId) => P({ toolId })} />
        {curvesSrc && <Pick label="Geometry" testid="cam-op-source" value={op.source} options={srcOptions} onChange={(source) => P({ source })} />}
        {curvesSrc && op.source === 'sketch' && <Pick label="Sketch" testid="cam-op-sketch" value={op.sketchId} options={[['', sketches.length ? 'Pick a sketch' : 'No sketches in the Part Studio'], ...sketches.map((f) => [f.id, f.name] as [string, string])]} onChange={(sketchId) => P({ sketchId })} />}
        {curvesSrc && op.source === 'text' && <>
          <input className={sel} value={op.text.value} onChange={(e) => P({ text: { ...op.text, value: e.target.value } })} data-testid="cam-op-text" placeholder="Text" />
          <Pick label="Font" value={op.text.font} options={fonts.map((f) => [f.id, f.label] as [string, string])} onChange={(font) => P({ text: { ...op.text, font } })} />
          <Num label="Text height" value={op.text.size} min={0.5} max={500} suffix="mm" onCommit={(size) => P({ text: { ...op.text, size } })} />
          <Num label="Offset X" value={op.text.x} suffix="mm" onCommit={(x) => P({ text: { ...op.text, x } })} />
          <Num label="Offset Y" value={op.text.y} suffix="mm" onCommit={(y) => P({ text: { ...op.text, y } })} />
        </>}
        {(op.source === 'section' && (t === 'contour' || t === 'cut2d')) && <OptNum label="Section height" testid="cam-op-sectionz" value={op.sectionZ} placeholder="auto" onCommit={(sectionZ) => P({ sectionZ })} />}
        {t === 'contour' && <Pick label="Side" testid="cam-op-side" value={op.side} options={[['outside', 'Outside'], ['inside', 'Inside']]} onChange={(side) => P({ side })} />}
        {!['drill', 'cut2d', 'thread', 'raster', 'pencil', 'tap', 'rotary'].includes(t) && <Pick label="Direction" value={op.direction} options={[['climb', 'Climb'], ['conventional', 'Conventional']]} onChange={(direction) => P({ direction })} />}
        {['face', 'pocket', 'adaptive'].includes(t) && <Pick label="Strategy" testid="cam-op-strategy" value={t === 'face' ? 'zigzag' : op.strategy} options={t === 'face' ? [['zigzag', 'Zig-zag']] : [['offset', 'Offset (spiral)'], ['zigzag', 'Zig-zag'], ['load', 'Constant load']]} onChange={(strategy) => P({ strategy })} />}
        {(['face', 'parallel'].includes(t) || (op.strategy === 'zigzag' && ['pocket', 'adaptive'].includes(t))) && <Num label="Angle" value={op.angle} min={-180} max={180} suffix="°" onCommit={(angle) => P({ angle })} />}
        {['pocket', 'adaptive'].includes(t) && op.strategy !== 'load' && <Pick label="Entry" value={op.entry} options={[['ramp', 'Ramp'], ['plunge', 'Plunge']]} onChange={(entry) => P({ entry })} />}
        {['pocket', 'adaptive'].includes(t) && (op.entry === 'ramp' || op.strategy === 'load') && <Num label="Ramp angle" value={op.rampAngle} min={0.5} max={45} suffix="°" onCommit={(rampAngle) => P({ rampAngle })} />}
        <H>Heights</H>
        <OptNum label="Top" testid="cam-op-top" value={op.topZ} placeholder="auto" onCommit={(topZ) => P({ topZ })} />
        {!['engrave', 'chamfer', 'cut2d', 'raster'].includes(t) && <OptNum label="Bottom" testid="cam-op-bottom" value={op.bottomZ} placeholder="auto" onCommit={(bottomZ) => P({ bottomZ })} />}
        {['face', 'contour', 'pocket', 'adaptive', 'waterline', 'engrave'].includes(t) && <Num label="Step-down" testid="cam-op-stepdown" value={op.stepdown} min={0.01} max={200} suffix="mm" onCommit={(stepdown) => P({ stepdown })} />}
        {['face', 'pocket', 'adaptive', 'parallel'].includes(t) && <Num label="Step-over" testid="cam-op-stepover" value={op.stepover} min={0.01} max={200} suffix="mm" onCommit={(stepover) => P({ stepover })} />}
        {['contour', 'pocket', 'adaptive'].includes(t) && <Num label="Stock to leave (side)" testid="cam-op-leave-r" value={op.leaveRadial} min={-5} max={50} suffix="mm" onCommit={(leaveRadial) => P({ leaveRadial })} />}
        {['face', 'contour', 'pocket', 'adaptive', 'parallel', 'waterline'].includes(t) && <Num label="Stock to leave (floor)" testid="cam-op-leave-a" value={op.leaveAxial} min={-5} max={50} suffix="mm" onCommit={(leaveAxial) => P({ leaveAxial })} />}
        {['parallel', 'waterline'].includes(t) && <Num label={t === 'waterline' ? 'Grid resolution' : 'Sample step'} value={op.sampleStep} min={0.02} max={10} suffix="mm" onCommit={(sampleStep) => P({ sampleStep })} />}
        {t === 'parallel' && <Pick label="Boundary" value={op.boundary} options={[['model', 'Model only'], ['stock', 'Whole stock']]} onChange={(boundary) => P({ boundary })} />}
        {t === 'contour' && <>
          <Num label="Extra depth" value={op.extraDepth} min={0} max={50} suffix="mm" onCommit={(extraDepth) => P({ extraDepth })} hint="Cut below the bottom (through cuts)" />
          <Num label="Lead-in / out radius" testid="cam-op-lead" value={op.leadRadius} min={0} max={50} suffix="mm" onCommit={(leadRadius) => P({ leadRadius })} />
          <H>Tabs</H>
          <Num label="Count" testid="cam-op-tabs" value={op.tabs.count} min={0} max={64} integer onCommit={(count) => P({ tabs: { ...op.tabs, count } })} />
          <Num label="Width" value={op.tabs.width} min={0.1} max={100} suffix="mm" onCommit={(width) => P({ tabs: { ...op.tabs, width } })} />
          <Num label="Height" value={op.tabs.height} min={0.05} max={100} suffix="mm" onCommit={(height) => P({ tabs: { ...op.tabs, height } })} />
        </>}
        {t === 'drill' && <>
          <Pick label="Cycle" testid="cam-op-cycle" value={op.cycle} options={[['drill', 'Drill (G81)'], ['peck', 'Deep peck (G83)'], ['chipbreak', 'Chip-break (G73)'], ['dwell', 'Drill + dwell (G82)']]} onChange={(cycle) => P({ cycle })} />
          {(op.cycle === 'peck' || op.cycle === 'chipbreak') && <Num label="Peck depth" value={op.peck} min={0.05} max={100} suffix="mm" onCommit={(peck) => P({ peck })} />}
          {op.cycle === 'dwell' && <Num label="Dwell" value={op.dwell} min={0} max={60} suffix="s" onCommit={(dwell) => P({ dwell })} />}
          <Num label="Breakthrough" value={op.breakthrough} min={0} max={20} suffix="mm" onCommit={(breakthrough) => P({ breakthrough })} />
          <Num label="Hole Ø from (0 = tool)" testid="cam-op-dmin" value={op.dMin} min={0} max={1000} suffix="mm" onCommit={(dMin) => P({ dMin })} />
          <Num label="Hole Ø to (0 = tool)" testid="cam-op-dmax" value={op.dMax} min={0} max={1000} suffix="mm" onCommit={(dMax) => P({ dMax })} />
          {part && <p className="m-0 text-[11px] text-faint" data-testid="cam-holes">Holes found: {part.info.holes.length ? [...new Set(part.info.holes.map((h) => `Ø${h.d.toFixed(2)}`))].map((d) => `${part.info.holes.filter((h) => `Ø${h.d.toFixed(2)}` === d).length}× ${d}`).join(', ') : 'none'} · drilling {r?.cycles?.length ?? 0}</p>}
        </>}
        {t === 'engrave' && <Num label="Depth" testid="cam-op-depth" value={op.depth} min={0.01} max={50} suffix="mm" onCommit={(depth) => P({ depth })} />}
        {t === 'pocket' && (op.source === 'sketch' || op.source === 'text') && <Num label="Depth" value={op.depth} min={0.01} max={200} suffix="mm" onCommit={(depth) => P({ depth })} />}
        {t === 'chamfer' && <>
          <Num label="Chamfer width" testid="cam-op-width" value={op.width} min={0.01} max={50} suffix="mm" onCommit={(width) => P({ width })} />
          <Num label="Tip offset" value={op.tipOffset} min={0} max={50} suffix="mm" onCommit={(tipOffset) => P({ tipOffset })} />
        </>}
        {t === 'cut2d' && <>
          <Pick label="Process" testid="cam-op-mode" value={op.mode} options={[['laser', 'Laser'], ['plasma', 'Plasma'], ['knife', 'Drag knife']]} onChange={(mode) => P({ mode })} />
          {op.mode !== 'knife' && <Num label="Kerf width" testid="cam-op-kerf" value={op.kerf} min={0} max={20} suffix="mm" onCommit={(kerf) => P({ kerf })} />}
          {op.mode !== 'knife' && <Num label="Power" testid="cam-op-power" value={op.power} min={1} max={100} suffix="%" onCommit={(power) => P({ power })} />}
          <Num label="Passes" testid="cam-op-passes" value={op.passes} min={1} max={100} integer onCommit={(passes) => P({ passes })} />
          <Num label="Z step per pass" testid="cam-op-zstep" value={op.zStep} min={0} max={50} suffix="mm" onCommit={(zStep) => P({ zStep })} />
          <Num label={op.mode === 'knife' ? 'Cut depth (Z)' : 'Head Z offset'} value={op.cutZ} min={-100} max={100} suffix="mm" onCommit={(cutZ) => P({ cutZ })} />
          {op.mode === 'plasma' && <><Num label="Pierce delay" value={op.pierceDelay} min={0} max={10} suffix="s" onCommit={(pierceDelay) => P({ pierceDelay })} /><Num label="Lead-in" value={op.leadIn} min={0} max={20} suffix="mm" onCommit={(leadIn) => P({ leadIn })} /></>}
        </>}
        <OpExtras op={op} />
        {t !== 'cut2d' && t !== 'raster' && <Pick label="Coolant" value={op.coolant} options={[['setup', 'As setup'], ['off', 'Off'], ['flood', 'Flood'], ['mist', 'Mist']]} onChange={(coolant) => P({ coolant })} />}
        <div className="mt-2 rounded-md border border-line bg-surface-2 p-2 text-[11.5px]" data-testid="cam-op-status">
          {!r ? <span className="text-faint">Generating…</span> : r.error ? <span className="text-err">{r.error}</span> : <>
            <div>{r.kind.length} moves · cut {(r.feedLen / 1000).toFixed(2)} m · rapid {(r.rapidLen / 1000).toFixed(2)} m</div>
            {r.cycles && <div>{r.cycles.length} holes</div>}
            {r.loops && <div>{r.loops.length} cut paths (inner features first)</div>}
            {r.warnings.map((w, i) => <div key={i} className={w.startsWith('Line width') ? 'text-faint' : 'text-warn'}>{w}</div>)}
          </>}
        </div>
        <div className="mt-1 grid grid-cols-2 gap-1.5">
          <Button className="!min-h-7 text-[11.5px]" data-testid="cam-export-op" disabled={!r || !!r.error} onClick={() => setSaving(true)}>G-code (this op)</Button>{saving && <ExportDialog ids={only} onClose={() => setSaving(false)} />}
          {t === 'cut2d' && <><Button className="!min-h-7 text-[11.5px]" data-testid="cam-export-svg" disabled={!r?.loops?.length} onClick={() => exportSvg(op.id)}>SVG</Button><Button className="!min-h-7 text-[11.5px]" data-testid="cam-export-dxf" disabled={!r?.loops?.length} onClick={() => exportDxf(op.id)}>DXF</Button><Button className="!min-h-7 text-[11.5px]" data-testid="cam-export-rd" disabled={!r?.loops?.length || op.mode !== 'laser'} title="Ruida laser job (all laser cutting operations): copy it to a USB stick for the controller, or open it in RDWorks" onClick={() => void exportRd().catch((e) => useCam.setState({ error: String(e?.message ?? e) }))}>RD (Ruida)</Button></>}
        </div>
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- playback / simulation bar

function PlayBar() {
  const play = useCam((s) => s.play);
  const show = useCam((s) => s.show);
  const info = useCam((s) => s.simInfo);
  const simRes = useCam((s) => s.simRes);
  useCam((s) => s.simVersion);
  const total = live.program?.total ?? 0;
  const setShow = (p: Partial<typeof show>) => {
    useCam.setState((s) => ({ show: { ...s.show, ...p } }));
    if (p.sim !== undefined) resetSim();
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-surface px-3 py-1.5 text-[12px]" data-testid="cam-playbar">
      <button type="button" data-testid="cam-play" title={play.playing ? 'Pause' : 'Play'} disabled={!total} onClick={() => { if (!play.playing && play.t >= total) setTime(0); useCam.setState((s) => ({ play: { ...s.play, playing: !s.play.playing } })); }} className="flex h-7 w-7 items-center justify-center rounded-md bg-surface-3 text-ink disabled:opacity-40"><Ico name={play.playing ? 'pause' : 'play'} size={15} /></button>
      <button type="button" title="To start" onClick={() => setTime(0)} className="text-muted hover:text-ink"><Ico name="skipstart" size={15} /></button>
      <input type="range" data-testid="cam-time" min={0} max={Math.max(0.001, total)} step={Math.max(0.001, total / 2000)} value={Math.min(play.t, total)} onChange={(e) => setTime(Number(e.target.value))} className="min-w-[160px] flex-1" />
      <button type="button" title="To end" onClick={() => setTime(total)} className="text-muted hover:text-ink"><Ico name="skipend" size={15} /></button>
      <span className="font-mono text-[11.5px] text-muted" data-testid="cam-clock">{fmtTime(play.t)} / {fmtTime(total)}</span>
      <select className={sel} value={play.speed} onChange={(e) => useCam.setState((s) => ({ play: { ...s.play, speed: Number(e.target.value) } }))} title="Playback speed">{[1, 5, 20, 100, 500].map((v) => <option key={v} value={v}>{v}×</option>)}</select>
      <span className="mx-1 h-5 w-px bg-line" />
      <Check label="Stock sim" testid="cam-sim" checked={show.sim} onChange={(sim) => setShow({ sim })} />
      {show.sim && <select className={sel} value={simRes} onChange={(e) => setSimRes(Number(e.target.value))} title="Simulation cell size">{[1, 0.5, 0.25, 0.1].map((v) => <option key={v} value={v}>{v} mm</option>)}</select>}
      <Button className="!min-h-7 px-2 text-[11.5px]" data-testid="cam-sim-all" disabled={!total} onClick={() => simulateAll()}>Simulate all</Button>
      <Check label="Model" checked={show.model} onChange={(model) => setShow({ model })} />
      <Check label="Stock" checked={show.stock} onChange={(stock) => setShow({ stock })} />
      <Check label="Rapids" testid="cam-show-rapids" checked={show.rapids} onChange={(rapids) => setShow({ rapids })} />
      <Check label="Cut order" checked={show.order} onChange={(order) => setShow({ order })} />
      {show.sim && info && (
        <span className="font-mono text-[11px]" data-testid="cam-sim-stats">
          removed {(info.removed / 1000).toFixed(2)} cm³ ·{' '}
          <span className={info.gouges.cells ? 'text-err' : 'text-muted'}>gouges {info.gouges.cells ? `${info.gouges.cells} (${info.gouges.worst.toFixed(2)} mm)` : 0}</span> ·{' '}
          <span className={info.counts.holder + info.counts.rapid + info.counts.shank ? 'text-err' : 'text-muted'}>collisions: holder {info.counts.holder}, rapid {info.counts.rapid}, shank {info.counts.shank}</span>
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- workspace

export function CamWorkspace() {
  const req = useCamUi((s) => s.request);
  const part = useCam((s) => s.part);
  const source = useCam((s) => s.source);
  const selOp = useCam((s) => s.doc.ops.find((o) => o.id === s.selOp));
  const computing = useCam((s) => s.computing);
  const error = useCam((s) => s.error);
  const loading = useCam((s) => s.loading);
  const machineName = useCam((s) => (s.doc.machines.find((m) => m.id === s.doc.setup.machine) ?? s.doc.machines[0]!).name);
  const [saving, setSaving] = useState(false);
  const [control, setControl] = useState(false);
  const [lathe, setLathe] = useState(false);
  const hasOps = useCam((s) => s.doc.ops.some((o) => o.enabled));
  // load requested sources ("Send to CAM"), or auto-load Part Studio / Model object the first time
  useEffect(() => {
    if (req) void setSource(req.source);
    else if (!useCam.getState().part && !useCam.getState().source) {
      const cadBodies = useCadStore.getState().build?.bodies.length ?? 0;
      const scene = useSceneStore.getState();
      const selObj = scene.objects.find((o) => scene.selectedIds.includes(o.id) && o.visible && o.role !== 'negative')
        ?? scene.objects.find((o) => o.visible && o.role !== 'negative');
      if (cadBodies > 0) void setSource({ kind: 'cad' });
      else if (selObj) void setSource({ kind: 'model', id: selObj.id, name: selObj.name });
      else void setSource({ kind: 'cad' });
    }
  }, [req?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex min-h-0 flex-1" data-testid="cam-workspace">
      <aside className="flex w-[300px] shrink-0 flex-col overflow-y-auto border-r border-line bg-surface max-md:w-[250px]">
        <Sec icon="cube" title="Part" testid="cam-sec-part"><SourcePicker /></Sec>
        <Sec icon="stock" title="Setup" testid="cam-sec-setup"><SetupPanel /></Sec>
        <Sec icon="stock" title="Clamps" testid="cam-sec-fixtures" open={false}><FixturesPanel /></Sec>
        <Sec icon="rotate" title="Rotary axis" testid="cam-sec-rotary" open={false}><RotaryPanel /></Sec>
        <Sec icon="endmill" title="Probing" testid="cam-sec-probe" open={false}><ProbePanel /></Sec>
        <Sec icon="endmill" title="Tool library" testid="cam-sec-tools" open={false}><ToolsPanel /></Sec>
        <Sec icon="list" title="Operations" testid="cam-sec-ops"><OpsPanel /></Sec>
        <Sec icon="export" title="Output" testid="cam-sec-output">
          <p className="m-0 text-[11.5px] text-faint">Machine: {machineName}</p>
          <Button variant="primary" className="!min-h-8 text-xs" data-testid="cam-export-gcode" disabled={!part || !hasOps} onClick={() => setSaving(true)}>Check and save G-code</Button>
          {saving && <ExportDialog onClose={() => setSaving(false)} />}
          <Button className="!min-h-8 text-xs" data-testid="cam-machine-control" onClick={() => setControl(true)}>Machine control (USB)…</Button>
          {control && <MachineDialog onClose={() => setControl(false)} />}
          <Button className="!min-h-8 text-xs" data-testid="cam-lathe" disabled={!part} onClick={() => setLathe(true)}>Lathe (turning)…</Button>
          {lathe && <LatheDialog onClose={() => setLathe(false)} />}
        </Sec>
      </aside>
      <main className="relative flex min-w-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
          <CamView />
          <div className="pointer-events-none absolute left-3 top-2 flex flex-col gap-1 text-[12px]">
            {!part && !loading && <span className="rounded-md bg-surface/90 px-2 py-1 text-muted">{source?.kind === 'cad' || !source ? 'Build a part in the Part Studio, or use “Send to CAM” on a Model object.' : 'Load a part.'}</span>}
            {(computing || loading) && <span className="rounded-md bg-surface/90 px-2 py-1 text-muted" data-testid="cam-busy">{loading ? 'Loading part…' : 'Generating toolpaths…'}</span>}
            {error && <span className="rounded-md bg-surface/90 px-2 py-1 text-err" role="status">{error}</span>}
            <span className="rounded-md bg-surface/80 px-2 py-0.5 text-[11px] text-faint"><span style={{ color: '#ff5555' }}>■</span> rapid <span style={{ color: '#4dd1ff' }}>■</span> feed <span style={{ color: '#ffd166' }}>■</span> plunge <span style={{ color: '#ff8c33' }}>■</span> beam on</span>
          </div>
        </div>
        <PlayBar />
      </main>
      {selOp && <OpEditor op={selOp} />}
    </div>
  );
}
