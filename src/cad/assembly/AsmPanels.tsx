// Assembly side panels: mate limits, mate relations, interference / clearance, exploded-view steps.
import { useEffect, useState } from 'react';
import { Button } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { checkClashes } from './clash';
import { mateFields } from './solve';
import {
  addExplodeStep, addRelation, moveExplodeStep, patternInstance, removeExplodeStep, removeRelation, updateExplodeStep, updateMate, updateRelation, useAsm,
} from './store';
import type { Mate, MateRelation } from './types';
import type { Vec3 } from '../types';
import { assemblyWorld } from './world';
import { useMotionAsm } from './motion';

const inp = 'w-[64px] rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px]';
const sel = 'rounded-md border border-line bg-surface-2 px-1 py-0.5 text-[11.5px]';
const sec = 'border-b border-line px-3 py-2.5';
const h = 'm-0 mb-1.5 text-[11.5px] font-extrabold uppercase tracking-[0.9px] text-muted';

function Opt({ value, onChange, testid, placeholder }: { value: number | undefined; onChange: (v: number | undefined) => void; testid?: string; placeholder?: string }) {
  const [t, setT] = useState(value === undefined ? '' : String(value));
  useEffect(() => setT(value === undefined ? '' : String(value)), [value]);
  return (
    <input
      className={inp}
      value={t}
      placeholder={placeholder ?? '—'}
      data-testid={testid}
      onChange={(e) => {
        setT(e.target.value);
        const raw = e.target.value.trim();
        if (raw === '') onChange(undefined);
        else { const v = Number(raw.replace(',', '.')); if (Number.isFinite(v)) onChange(v); }
      }}
    />
  );
}

/** Min / max limits of a mate's free values. */
export function MateLimits({ mate }: { mate: Mate }) {
  const f = mateFields(mate);
  if (!f.length) return null;
  const L = mate.limits ?? {};
  const set = (p: Partial<NonNullable<Mate['limits']>>) => updateMate(mate.id, { limits: { ...L, ...p } });
  const on = !!mate.limits;
  return (
    <div className="flex flex-col gap-1 rounded-md border border-line p-1.5" data-testid="asm-limits">
      <label className="flex items-center gap-2 font-bold"><input type="checkbox" checked={on} data-testid="asm-limits-on" onChange={(e) => updateMate(mate.id, { limits: e.target.checked ? (f.includes('angle') ? { angleMin: -90, angleMax: 90 } : {}) : undefined })} /> Limits</label>
      {on && f.includes('angle') && (
        <div className="flex items-center justify-between gap-1">Angle °<span className="flex gap-1"><Opt value={L.angleMin} placeholder="min" testid="asm-lim-amin" onChange={(v) => set({ angleMin: v })} /><Opt value={L.angleMax} placeholder="max" testid="asm-lim-amax" onChange={(v) => set({ angleMax: v })} /></span></div>
      )}
      {on && f.includes('offset') && (
        <div className="flex items-center justify-between gap-1">{mate.type === 'planar' ? 'Gap (mm)' : mate.type === 'distance' ? 'Distance (mm)' : 'Travel (mm)'}<span className="flex gap-1"><Opt value={L.offsetMin} placeholder="min" testid="asm-lim-omin" onChange={(v) => set({ offsetMin: v })} /><Opt value={L.offsetMax} placeholder="max" testid="asm-lim-omax" onChange={(v) => set({ offsetMax: v })} /></span></div>
      )}
    </div>
  );
}

const REL: Array<{ type: MateRelation['type']; label: string; hint: string; driver: Mate['type'][]; driven: Mate['type'][]; unit: string; def: number }> = [
  { type: 'gear', label: 'Gear', hint: 'Two revolutes turn together (ratio = driver teeth ÷ driven teeth)', driver: ['revolute', 'cylindrical', 'concentric'], driven: ['revolute', 'cylindrical', 'concentric'], unit: 'ratio', def: 1 },
  { type: 'rack', label: 'Rack & pinion', hint: 'A revolute drives a slider (ratio = pinion pitch radius, mm)', driver: ['revolute', 'cylindrical', 'concentric'], driven: ['slider', 'cylindrical', 'concentric'], unit: 'radius mm', def: 10 },
  { type: 'screw', label: 'Screw', hint: 'A revolute drives a slider (ratio = lead, mm per turn)', driver: ['revolute', 'cylindrical', 'concentric'], driven: ['slider', 'cylindrical', 'concentric'], unit: 'lead mm', def: 2 },
  { type: 'linear', label: 'Linear', hint: 'A slider drives another slider (ratio)', driver: ['slider', 'cylindrical', 'concentric'], driven: ['slider', 'cylindrical', 'concentric'], unit: 'ratio', def: 1 },
];

export function RelationsPanel() {
  const asm = useAsm((s) => s.asm);
  const [type, setType] = useState<MateRelation['type']>('gear');
  const def = REL.find((r) => r.type === type)!;
  const drivers = asm.mates.filter((m) => def.driver.includes(m.type));
  const drivens = asm.mates.filter((m) => def.driven.includes(m.type));
  const [driver, setDriver] = useState('');
  const [driven, setDriven] = useState('');
  const [ratio, setRatio] = useState(def.def);
  const dv = drivers.find((m) => m.id === driver)?.id ?? drivers[0]?.id ?? '';
  const dn = drivens.find((m) => m.id === driven && m.id !== dv)?.id ?? drivens.find((m) => m.id !== dv)?.id ?? '';
  const rels = asm.relations ?? [];
  const name = (id: string) => asm.mates.find((m) => m.id === id)?.name ?? '?';
  return (
    <section className={sec} data-testid="asm-relations">
      <h3 className={h}><Ico name="gear" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Mate relations ({rels.length})</h3>
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1 text-[11.5px]">
        <span className="text-muted">Type</span>
        <select className={sel} value={type} data-testid="asm-rel-type" title={def.hint} onChange={(e) => { const t = e.target.value as MateRelation['type']; setType(t); setRatio(REL.find((r) => r.type === t)!.def); }}>{REL.map((r) => <option key={r.type} value={r.type}>{r.label}</option>)}</select>
        <span className="text-muted">Driver</span>
        <select className={sel} value={dv} data-testid="asm-rel-driver" onChange={(e) => setDriver(e.target.value)}>{drivers.length ? drivers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>) : <option value="">needs a {def.driver[0]} mate</option>}</select>
        <span className="text-muted">Driven</span>
        <select className={sel} value={dn} data-testid="asm-rel-driven" onChange={(e) => setDriven(e.target.value)}>{drivens.filter((m) => m.id !== dv).length ? drivens.filter((m) => m.id !== dv).map((m) => <option key={m.id} value={m.id}>{m.name}</option>) : <option value="">needs a {def.driven[0]} mate</option>}</select>
        <span className="text-muted">{def.unit}</span>
        <Opt value={ratio} testid="asm-rel-ratio" onChange={(v) => setRatio(v ?? def.def)} />
      </div>
      <Button className="mt-1.5 !min-h-7 w-full text-xs" data-testid="asm-rel-add" disabled={!dv || !dn} onClick={() => addRelation(type, dv, dn, ratio)}>Add {def.label.toLowerCase()} relation</Button>
      <ul className="m-0 mt-1.5 list-none p-0">
        {rels.map((r) => (
          <li key={r.id} className="flex items-center gap-1 py-0.5 text-[11.5px]">
            <Ico name="gear" size={14} />
            <span className="min-w-0 flex-1 truncate" title={`${name(r.driver)} → ${name(r.driven)}`}>{r.name}: {name(r.driver)} → {name(r.driven)}</span>
            <Opt value={r.ratio} onChange={(v) => v !== undefined && updateRelation(r.id, { ratio: v })} />
            <label title="Reverse" className="flex items-center"><input type="checkbox" checked={r.reverse} onChange={(e) => updateRelation(r.id, { reverse: e.target.checked })} />↺</label>
            <button type="button" aria-label="Delete relation" onClick={() => removeRelation(r.id)} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name="delete" size={13} /></button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ClashPanel() {
  const clash = useAsm((s) => s.clash);
  const asm = useAsm((s) => s.asm);
  const live = useMotionAsm();
  const builds = useAsm((s) => s.builds);
  const [clear, setClear] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const name = (id: string) => asm.instances.find((i) => i.id === id)?.name ?? '?';
  const run = async () => {
    setBusy(true); setErr('');
    try {
      const st = useAsm.getState();
      const world = assemblyWorld(live, builds, { stepProgress: st.stepProgress, explode: st.explode });
      useAsm.setState({ clash: await checkClashes(world, clear) });
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  return (
    <section className={sec} data-testid="asm-clash">
      <h3 className={h}><Ico name="clash" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Interference &amp; clearance</h3>
      <div className="flex items-center gap-1.5 text-[11.5px]">
        <span className="text-muted">Min clearance mm</span>
        <Opt value={clear} testid="asm-clash-clear" onChange={(v) => setClear(Math.max(0, v ?? 0))} />
        <Button className="!min-h-7 flex-1 text-xs" data-testid="asm-clash-run" disabled={busy || asm.instances.filter((i) => !i.suppressed).length < 2} onClick={() => void run()}><span className="inline-flex items-center gap-1"><Ico name="clash" size={14} />{busy ? 'Checking…' : 'Check'}</span></Button>
      </div>
      {err && <p className="m-0 mt-1 text-[11.5px] text-err">{err}</p>}
      {clash && (
        <div className="mt-1.5 text-[11.5px]" data-testid="asm-clash-result">
          {clash.pairs.length === 0 ? <p className="m-0 text-muted">No interference{clash.clearance > 0 ? ` and every gap ≥ ${clash.clearance} mm` : ''} ({clash.checked} pair{clash.checked === 1 ? '' : 's'} near each other).</p> : (
            <ul className="m-0 list-none p-0">
              {clash.pairs.map((p, i) => (
                <li key={i} className="flex items-center gap-1 py-0.5">
                  <span className={p.volume > 0 ? 'text-err' : 'text-warn'}><Ico name={p.volume > 0 ? 'clash' : 'warning'} size={13} /></span>
                  <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => useAsm.setState({ selected: p.a })}>{name(p.a)} ↔ {name(p.b)}</button>
                  <span className="font-mono" data-testid="asm-clash-value">{p.error ? 'not watertight' : p.volume > 0 ? `${p.volume.toFixed(2)} mm³` : p.distance < 1e-4 ? 'touching' : `gap ${p.distance.toFixed(2)} mm`}</span>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="mt-0.5 text-[11px] font-bold text-accent-soft" onClick={() => useAsm.setState({ clash: null })}>Clear highlight</button>
        </div>
      )}
    </section>
  );
}

const DIRS: Array<[string, [number, number, number]]> = [['+X', [1, 0, 0]], ['−X', [-1, 0, 0]], ['+Y', [0, 1, 0]], ['−Y', [0, -1, 0]], ['+Z', [0, 0, 1]], ['−Z', [0, 0, -1]]];
const dirName = (d: readonly number[]) => DIRS.find(([, v]) => v[0] === d[0] && v[1] === d[1] && v[2] === d[2])?.[0] ?? 'custom';

export function ExplodeStepsPanel() {
  const asm = useAsm((s) => s.asm);
  const selected = useAsm((s) => s.selected);
  const progress = useAsm((s) => s.stepProgress);
  const trails = useAsm((s) => s.showTrails);
  const steps = asm.explodeSteps ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const p = useAsm.getState().stepProgress + (now - last) / 1000;
      last = now;
      if (p >= steps.length) { useAsm.setState({ stepProgress: steps.length }); setPlaying(false); return; }
      useAsm.setState({ stepProgress: p });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, steps.length]);
  return (
    <section className={sec} data-testid="asm-steps">
      <h3 className={h}><Ico name="explode" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />Exploded view steps ({steps.length})</h3>
      <Button className="!min-h-7 w-full text-xs" data-testid="asm-step-add" disabled={!selected} title="Moves the selected part; add more parts to the step below" onClick={() => { const st = addExplodeStep([selected!], [0, 0, 1], 30); setOpen(st.id); }}>
        <span className="inline-flex items-center gap-1"><Ico name="explode" size={14} />{selected ? 'Add step for the selected part' : 'Select a part to add a step'}</span>
      </Button>
      <ol className="m-0 mt-1.5 list-none p-0">
        {steps.map((st, i) => (
          <li key={st.id} className="rounded-md text-[11.5px]">
            <div className={`flex items-center gap-1 px-1 py-0.5 ${open === st.id ? 'bg-accent-soft/20' : ''}`}>
              <span className="w-4 font-mono text-faint">{i + 1}</span>
              <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => setOpen(open === st.id ? null : st.id)}>{st.name} · {st.insts.length} part{st.insts.length === 1 ? '' : 's'} · {dirName(st.dir)} {st.dist} mm</button>
              <button type="button" aria-label="Move up" onClick={() => moveExplodeStep(st.id, -1)} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name="up" size={12} /></button>
              <button type="button" aria-label="Move down" onClick={() => moveExplodeStep(st.id, 1)} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name="down" size={12} /></button>
              <button type="button" aria-label="Delete step" onClick={() => removeExplodeStep(st.id)} className="rounded p-0.5 text-muted hover:bg-surface-3"><Ico name="delete" size={12} /></button>
            </div>
            {open === st.id && (
              <div className="ml-5 flex flex-col gap-1 py-1" data-testid="asm-step-edit">
                <label className="flex items-center justify-between">Direction
                  <select className={sel} value={dirName(st.dir)} data-testid="asm-step-dir" onChange={(e) => { const d = DIRS.find(([n]) => n === e.target.value); if (d) updateExplodeStep(st.id, { dir: d[1] }); }}>{DIRS.map(([n]) => <option key={n}>{n}</option>)}{dirName(st.dir) === 'custom' && <option>custom</option>}</select>
                </label>
                <label className="flex items-center justify-between">Distance mm<Opt value={st.dist} testid="asm-step-dist" onChange={(v) => v !== undefined && updateExplodeStep(st.id, { dist: v })} /></label>
                <div className="flex flex-col">
                  {asm.instances.map((inst) => (
                    <label key={inst.id} className="flex items-center gap-1.5"><input type="checkbox" checked={st.insts.includes(inst.id)} onChange={(e) => updateExplodeStep(st.id, { insts: e.target.checked ? [...st.insts, inst.id] : st.insts.filter((x) => x !== inst.id) })} />{inst.name}</label>
                  ))}
                </div>
              </div>
            )}
          </li>
        ))}
      </ol>
      {steps.length > 0 && (
        <div className="mt-1.5 flex items-center gap-1.5">
          <button type="button" aria-label={playing ? 'Pause' : 'Play explode'} data-testid="asm-step-play" onClick={() => { if (!playing && progress >= steps.length) useAsm.setState({ stepProgress: 0 }); setPlaying(!playing); }} className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"><Ico name={playing ? 'pause' : 'play'} size={15} /></button>
          <input type="range" min={0} max={steps.length} step={0.01} value={progress} data-testid="asm-step-progress" aria-label="Explode progress" onChange={(e) => useAsm.setState({ stepProgress: Number(e.target.value) })} className="min-w-0 flex-1" />
          <label className="flex items-center gap-1 text-[11px]"><input type="checkbox" checked={trails} onChange={(e) => useAsm.setState({ showTrails: e.target.checked })} />Trails</label>
        </div>
      )}
    </section>
  );
}

/** Compact collapsible component pattern panel (Linear & Circular). */
export function PatternPanel() {
  const asm = useAsm((s) => s.asm);
  const selected = useAsm((s) => s.selected);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<'linear' | 'circular'>('linear');
  const [count, setCount] = useState(3);
  const [spacing, setSpacing] = useState(40);
  const [totalAngle, setTotalAngle] = useState(360);
  const [axisName, setAxisName] = useState('+X');
  const [circAxisName, setCircAxisName] = useState('+Z');
  const [cx, setCx] = useState(0);
  const [cy, setCy] = useState(0);
  const [cz, setCz] = useState(0);

  const activeInsts = asm.instances.filter((i) => !i.suppressed);
  const seed = activeInsts.find((i) => i.id === selected) ?? activeInsts[0];

  const run = () => {
    if (!seed) return;
    if (kind === 'linear') {
      const dir = (DIRS.find(([n]) => n === axisName)?.[1] ?? [1, 0, 0]) as Vec3;
      patternInstance(seed.id, { kind: 'linear', count, spacing, axis: dir });
    } else {
      const dir = (DIRS.find(([n]) => n === circAxisName)?.[1] ?? [0, 0, 1]) as Vec3;
      patternInstance(seed.id, { kind: 'circular', count, totalAngle, axis: dir, center: [cx, cy, cz] });
    }
  };

  return (
    <section className={sec} data-testid="asm-pattern">
      <button
        type="button"
        className="flex w-full items-center justify-between text-left"
        data-testid="asm-pattern-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        <h3 className={`${h} !mb-0`}>
          <Ico name="duplicate" size={15} className="mr-1.5 inline-block align-[-3px] text-accent-hi" />
          Pattern
        </h3>
        <span className="text-[11px] font-bold text-muted">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="mt-2 flex flex-col gap-1.5 text-[11.5px]">
          <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1">
            <span className="text-muted">Seed</span>
            <span className="truncate font-medium text-ink">{seed ? seed.name : 'Select an instance'}</span>
            <span className="text-muted">Type</span>
            <select
              className={sel}
              value={kind}
              data-testid="asm-pattern-kind"
              onChange={(e) => setKind(e.target.value as 'linear' | 'circular')}
            >
              <option value="linear">Linear</option>
              <option value="circular">Circular</option>
            </select>
            <span className="text-muted">Count</span>
            <Opt value={count} testid="asm-pattern-count" onChange={(v) => v !== undefined && setCount(Math.max(2, Math.round(v)))} />
            {kind === 'linear' ? (
              <>
                <span className="text-muted">Spacing mm</span>
                <Opt value={spacing} testid="asm-pattern-spacing" onChange={(v) => v !== undefined && setSpacing(v)} />
                <span className="text-muted">Axis</span>
                <select className={sel} value={axisName} data-testid="asm-pattern-axis" onChange={(e) => setAxisName(e.target.value)}>
                  {DIRS.map(([n]) => <option key={n} value={n}>{n}</option>)}
                </select>
              </>
            ) : (
              <>
                <span className="text-muted">Total °</span>
                <Opt value={totalAngle} testid="asm-pattern-angle" onChange={(v) => v !== undefined && setTotalAngle(v)} />
                <span className="text-muted">Axis</span>
                <select className={sel} value={circAxisName} data-testid="asm-pattern-axis" onChange={(e) => setCircAxisName(e.target.value)}>
                  {DIRS.map(([n]) => <option key={n} value={n}>{n}</option>)}
                </select>
                <span className="text-muted">Center</span>
                <div className="grid grid-cols-3 gap-1">
                  <Opt value={cx} placeholder="X" testid="asm-pattern-cx" onChange={(v) => setCx(v ?? 0)} />
                  <Opt value={cy} placeholder="Y" testid="asm-pattern-cy" onChange={(v) => setCy(v ?? 0)} />
                  <Opt value={cz} placeholder="Z" testid="asm-pattern-cz" onChange={(v) => setCz(v ?? 0)} />
                </div>
              </>
            )}
          </div>
          <Button
            className="!min-h-7 w-full text-xs"
            data-testid="asm-pattern-run"
            disabled={!seed}
            onClick={run}
          >
            Create {kind} pattern ({Math.max(2, count)}×)
          </Button>
        </div>
      )}
    </section>
  );
}
