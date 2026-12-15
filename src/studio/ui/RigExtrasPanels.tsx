// Properties panels: object & bone constraints, shape keys, drivers, multires, retopology tools,
// grease pencil (brush, layers, frames, onion skin, SVG) and curve points.
import { useState, type ReactNode } from 'react';
import { Ico } from '../../ui/Ico';
import { ColorInput, NumberInput } from '../../ui/primitives';
import { Panel } from './Panels';
import { setMode, timelineOf, useStudio } from '../store';
import { BONE_CONSTRAINTS, CONSTRAINT_LABEL, OBJECT_CONSTRAINTS } from '../constraints';
import {
  addBoneConstraint, addIKWithTarget, addObjectConstraint, applyConstraints, childOfSetInverse, defaultRetopoTarget, moveObjectConstraint, newRetopoMesh, quadRemeshActive,
  removeBoneConstraint, removeObjectConstraint, setCurve, snapToSurface, startPolyBuild, stopPolyBuild, updateBoneConstraint, updateObjectConstraint, useRetopo,
} from '../rigTools';
import { addShapeKey, applyMix, keyShapeValue, removeShapeKey, setActiveShapeKey, setShapeKey, setShapeKeyData } from '../shapekeys';
import { addDriver, driverValues, removeDriver, updateDriver } from '../drivers';
import { multiresApplyBase, multiresDeleteHigher, multiresSubdivide } from '../multires';
import {
  addLayer, deleteGPFrame, exportGPencilSVG, frameAt, gpStats, insertGPFrame, moveLayer, removeLayer, setActiveLayer, setGPBrush, setLayer, setOnion, useGP,
} from '../gpencil';
import { CHANNEL_LABEL, setFrame } from '../anim';
import { evalDoc } from '../depsgraph';
import { GeneratedSections, GPModifiers } from './DataExtras';
import type { StudioObject } from '../types';
import type { Axis, Constraint, ConstraintType, DriverVar } from '../rigTypes';
import type { V3 } from '../mesh/poly';
import { useSyncExternalStore } from 'react';

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');
const DEG = 180 / Math.PI;
const AXES: Axis[] = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'];

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 py-[3px]">
      <span className="min-w-0 truncate text-[12.5px] text-ink">{label}</span>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}
const Btn = ({ children, onClick, testid, title, active, disabled }: { children: ReactNode; onClick: () => void; testid?: string; title?: string; active?: boolean; disabled?: boolean }) => (
  <button type="button" title={title} disabled={disabled} data-testid={testid} onClick={onClick} className={cx('inline-flex items-center justify-center gap-1 rounded border px-1.5 py-1 text-[11.5px] font-bold disabled:opacity-40', active ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-ink hover:bg-surface-3')}>
    {children}
  </button>
);
const Sel = ({ value, onChange, children, testid, wide }: { value: string; onChange: (v: string) => void; children: ReactNode; testid?: string; wide?: boolean }) => (
  <select value={value} data-testid={testid} onChange={(e) => onChange(e.target.value)} className={cx('rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]', wide ? 'max-w-[170px]' : 'max-w-[140px]')}>{children}</select>
);
const Num = ({ value, onCommit, min = -1e7, max = 1e7, integer, label, testid }: { value: number; onCommit: (v: number) => void; min?: number; max?: number; integer?: boolean; label: string; testid?: string }) => (
  <span className="w-[72px]" data-testid={testid}><NumberInput compact value={value} min={min} max={max} integer={integer} label={label} onCommit={onCommit} /></span>
);
const Check = ({ checked, onChange, testid, title }: { checked: boolean; onChange: (v: boolean) => void; testid?: string; title?: string }) => (
  <input type="checkbox" title={title} data-testid={testid} checked={checked} onChange={(e) => onChange(e.target.checked)} />
);
function Vec3({ value, onCommit, deg }: { value: V3; onCommit: (v: V3) => void; deg?: boolean }) {
  return (
    <div className="grid w-[198px] grid-cols-3 gap-1">
      {(['X', 'Y', 'Z'] as const).map((ax, i) => (
        <NumberInput key={ax} compact value={deg ? value[i]! * DEG : value[i]!} min={-1e7} max={1e7} label={ax} onCommit={(v) => { const n = [...value] as V3; n[i] = deg ? v / DEG : v; onCommit(n); }} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- constraint editor

function ObjectPick({ value, onChange, exclude, filter, testid, allowSelf }: { value: string; onChange: (v: string) => void; exclude?: string; filter?: (o: StudioObject) => boolean; testid?: string; allowSelf?: string }) {
  const objects = useStudio((s) => s.doc.objects);
  return (
    <Sel value={value} onChange={onChange} testid={testid}>
      <option value="">(none)</option>
      {allowSelf && <option value={allowSelf}>(this armature)</option>}
      {objects.filter((x) => x.id !== exclude && x.id !== allowSelf && (!filter || filter(x))).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
    </Sel>
  );
}

function BonePick({ armId, value, onChange, testid }: { armId: string | undefined; value: string; onChange: (v: string) => void; testid?: string }) {
  const arm = useStudio((s) => s.doc.objects.find((x) => x.id === armId));
  if (!arm?.armature) return null;
  return (
    <Row label="Bone">
      <Sel value={value} onChange={onChange} testid={testid}>
        <option value="">(object)</option>
        {arm.armature.bones.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </Sel>
    </Row>
  );
}

function MinMax({ c, set, angular }: { c: Constraint; set: (p: Partial<Constraint>) => void; angular: boolean }) {
  const k = angular ? DEG : 1;
  return (
    <>
      {(['X', 'Y', 'Z'] as const).map((ax, a) => (
        <div key={ax} className="flex items-center gap-1 py-[2px] text-[11.5px]">
          <span className="w-3 font-bold">{ax}</span>
          <Check checked={!!c.useMin?.[a]} testid={`lim-usemin-${a}`} onChange={(v) => { const u = [...(c.useMin ?? [false, false, false])] as [boolean, boolean, boolean]; u[a] = v; set({ useMin: u }); }} title="Limit minimum" />
          <Num label={`Min ${ax}`} testid={`lim-min-${a}`} value={(c.min?.[a] ?? 0) * k} onCommit={(v) => { const m = [...(c.min ?? [0, 0, 0])] as V3; m[a] = v / k; set({ min: m }); }} />
          <Check checked={!!c.useMax?.[a]} testid={`lim-usemax-${a}`} onChange={(v) => { const u = [...(c.useMax ?? [false, false, false])] as [boolean, boolean, boolean]; u[a] = v; set({ useMax: u }); }} title="Limit maximum" />
          <Num label={`Max ${ax}`} testid={`lim-max-${a}`} value={(c.max?.[a] ?? 0) * k} onCommit={(v) => { const m = [...(c.max ?? [0, 0, 0])] as V3; m[a] = v / k; set({ max: m }); }} />
        </div>
      ))}
    </>
  );
}

function ConstraintCard({ c, owner, selfId, set, remove, move }: { c: Constraint; owner: 'object' | 'bone'; selfId: string; set: (p: Partial<Constraint>) => void; remove: () => void; move?: (d: -1 | 1) => void }) {
  const [open, setOpen] = useState(true);
  const targetIsArm = useStudio((s) => !!s.doc.objects.find((x) => x.id === (c.target || (owner === 'bone' ? selfId : '')))?.armature);
  const poleIsArm = useStudio((s) => !!s.doc.objects.find((x) => x.id === (c.pole || (owner === 'bone' ? selfId : '')))?.armature);
  const needsTarget = !['limitRotation', 'limitLocation'].includes(c.type);
  const axes = (key: 'axes') => (
    <Row label="Axes">
      {(['X', 'Y', 'Z'] as const).map((ax, a) => (
        <label key={ax} className="flex items-center gap-0.5 text-[11.5px]"><Check checked={c[key]?.[a] ?? true} onChange={(v) => { const x = [...(c[key] ?? [true, true, true])] as [boolean, boolean, boolean]; x[a] = v; set({ [key]: x }); }} />{ax}</label>
      ))}
    </Row>
  );
  return (
    <div className="rounded-md border border-line bg-surface-2" data-testid={`con-${c.type}`}>
      <div className="flex items-center gap-1 px-2 py-1">
        <button type="button" className="text-[11px] text-muted" aria-label={open ? 'Collapse' : 'Expand'} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'}</button>
        <Check checked={c.enabled} onChange={(v) => set({ enabled: v })} title="Enabled" testid="con-enabled" />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-bold">{c.name}</span>
        {move && <button type="button" className="px-0.5 text-muted" title="Move up" onClick={() => move(-1)}><Ico name="up" size={13} /></button>}
        {move && <button type="button" className="px-0.5 text-muted" title="Move down" onClick={() => move(1)}><Ico name="down" size={13} /></button>}
        <button type="button" className="px-1 text-muted hover:text-err" title="Remove" data-testid="con-remove" onClick={remove}><Ico name="close" size={13} /></button>
      </div>
      {open && (
        <div className="border-t border-line px-2 py-1">
          {needsTarget && (
            <>
              <Row label={c.type === 'followPath' ? 'Curve' : 'Target'}>
                <ObjectPick value={c.target ?? ''} testid="con-target" exclude={owner === 'object' ? selfId : undefined} allowSelf={owner === 'bone' ? selfId : undefined} filter={c.type === 'followPath' ? (x) => x.kind === 'curve' : undefined} onChange={(v) => set({ target: v || undefined, subtarget: undefined })} />
              </Row>
              {c.type !== 'followPath' && targetIsArm && <BonePick armId={c.target || selfId} value={c.subtarget ?? ''} testid="con-subtarget" onChange={(v) => set({ subtarget: v || undefined })} />}
            </>
          )}
          {c.type === 'ik' && (
            <>
              <Row label="Pole target"><ObjectPick value={c.pole ?? ''} allowSelf={selfId} onChange={(v) => set({ pole: v || undefined, poleSub: undefined })} /></Row>
              {(c.pole || c.poleSub) && poleIsArm && <BonePick armId={c.pole || selfId} value={c.poleSub ?? ''} onChange={(v) => set({ poleSub: v || undefined })} />}
              {c.pole && <Row label="Pole angle °"><Num label="Pole angle" value={(c.poleAngle ?? 0) * DEG} onCommit={(v) => set({ poleAngle: v / DEG })} /></Row>}
              <Row label="Chain length (0 = all)"><Num label="Chain length" testid="ik-chain" integer min={0} max={255} value={c.chain ?? 2} onCommit={(v) => set({ chain: v })} /></Row>
              <Row label="Iterations"><Num label="Iterations" integer min={1} max={500} value={c.iterations ?? 50} onCommit={(v) => set({ iterations: v })} /></Row>
              <Row label="Solver"><Sel value={c.solver ?? 'ccd'} testid="ik-solver" onChange={(v) => set({ solver: v as 'ccd' })}><option value="ccd">CCD</option><option value="fabrik">FABRIK</option></Sel></Row>
              <Row label="Use tail"><Check checked={c.useTail !== false} onChange={(v) => set({ useTail: v })} /></Row>
            </>
          )}
          {(c.type === 'copyRotation' || c.type === 'copyLocation') && axes('axes')}
          {c.type === 'copyLocation' && <Row label="Offset"><Check checked={!!c.offset} onChange={(v) => set({ offset: v })} /></Row>}
          {(c.type === 'trackTo' || c.type === 'dampedTrack') && (
            <Row label="Track axis"><Sel value={c.trackAxis ?? '+Y'} testid="con-track" onChange={(v) => set({ trackAxis: v as Axis })}>{AXES.map((a) => <option key={a} value={a}>{a}</option>)}</Sel></Row>
          )}
          {c.type === 'trackTo' && (
            <Row label="Up axis"><Sel value={c.upAxis ?? '+Z'} onChange={(v) => set({ upAxis: v as Axis })}>{AXES.map((a) => <option key={a} value={a}>{a}</option>)}</Sel></Row>
          )}
          {c.type === 'limitRotation' && <MinMax c={c} set={set} angular />}
          {c.type === 'limitLocation' && <MinMax c={c} set={set} angular={false} />}
          {c.type === 'childOf' && owner === 'object' && (
            <div className="grid grid-cols-2 gap-1 py-1">
              <Btn testid="childof-set" onClick={() => childOfSetInverse(selfId, c.id)}>Set inverse</Btn>
              <Btn onClick={() => childOfSetInverse(selfId, c.id, true)}>Clear inverse</Btn>
            </div>
          )}
          {c.type === 'followPath' && (
            <>
              <Row label="Offset (0–1)"><Num label="Offset" testid="path-offset" min={-100} max={100} value={c.offsetFactor ?? 0} onCommit={(v) => set({ offsetFactor: v })} /></Row>
              <Row label="Follow curve"><Check checked={!!c.followCurve} onChange={(v) => set({ followCurve: v })} /></Row>
              {c.followCurve && <Row label="Forward axis"><Sel value={c.forwardAxis ?? '+Y'} onChange={(v) => set({ forwardAxis: v as Axis })}>{AXES.map((a) => <option key={a} value={a}>{a}</option>)}</Sel></Row>}
              <Row label="Animate path"><Check checked={!!c.animate} testid="path-animate" onChange={(v) => set({ animate: v })} /></Row>
              {c.animate && <Row label="Frames along the path"><Num label="Duration" integer min={1} max={100000} value={c.duration ?? 100} onCommit={(v) => set({ duration: v })} /></Row>}
            </>
          )}
          <Row label="Influence">
            <input type="range" min={0} max={1} step={0.01} value={c.influence} data-testid="con-influence" onChange={(e) => set({ influence: +e.target.value })} className="w-[110px]" />
            <span className="w-9 text-right font-mono text-[11px]">{c.influence.toFixed(2)}</span>
          </Row>
        </div>
      )}
    </div>
  );
}

export function ObjectConstraintsPanel({ o }: { o: StudioObject }) {
  const list = o.constraints ?? [];
  return (
    <Panel title="Object constraints" right={
      <select value="" data-testid="constraint-add" onChange={(e) => { if (e.target.value) addObjectConstraint(e.target.value as ConstraintType, { id: o.id }); }} className="rounded border border-accent bg-accent px-1.5 py-0.5 text-[12px] font-bold text-white">
        <option value="">+ Add constraint</option>
        {OBJECT_CONSTRAINTS.map((t) => <option key={t} value={t}>{CONSTRAINT_LABEL[t]}</option>)}
      </select>
    }>
      {!list.length && <p className="m-0 text-[12px] text-muted">No constraints. They aim, attach or limit this object without changing its own values (select a target first to fill it in).</p>}
      <div className="flex flex-col gap-2">
        {list.map((c) => (
          <ConstraintCard key={c.id} c={c} owner="object" selfId={o.id} set={(p) => updateObjectConstraint(o.id, c.id, p)} remove={() => removeObjectConstraint(o.id, c.id)} move={(d) => moveObjectConstraint(o.id, c.id, d)} />
        ))}
      </div>
      {list.length > 0 && <div className="mt-1.5"><Btn onClick={() => applyConstraints(o.id)} title="Bake the constrained transform and remove the constraints">Apply constraints</Btn></div>}
    </Panel>
  );
}

export function BoneConstraintsPanel({ o }: { o: StudioObject }) {
  const activeBone = useStudio((s) => s.activeBone);
  const b = o.armature?.bones.find((x) => x.id === activeBone);
  if (!o.armature) return null;
  return (
    <Panel title={b ? `Bone constraints · ${b.name}` : 'Bone constraints'} right={b ? (
      <select value="" data-testid="bone-constraint-add" onChange={(e) => { if (e.target.value) addBoneConstraint(e.target.value as ConstraintType, { armId: o.id, boneId: b.id }); }} className="rounded border border-accent bg-accent px-1.5 py-0.5 text-[12px] font-bold text-white">
        <option value="">+ Add</option>
        {BONE_CONSTRAINTS.map((t) => <option key={t} value={t}>{CONSTRAINT_LABEL[t]}</option>)}
      </select>
    ) : undefined}>
      {!b ? <p className="m-0 text-[12px] text-muted">Select a bone to add IK, Copy Rotation, Track To, limits …</p> : (
        <>
          <div className="flex flex-col gap-2">
            {(b.constraints ?? []).map((c) => (
              <ConstraintCard key={c.id} c={c} owner="bone" selfId={o.id} set={(p) => updateBoneConstraint(o.id, b.id, c.id, p)} remove={() => removeBoneConstraint(o.id, b.id, c.id)} />
            ))}
          </div>
          <div className="mt-1.5"><Btn testid="bone-add-ik" onClick={() => addIKWithTarget(o.id, b.id)} title="IK on this bone with a new target bone at its tail (Shift+I)"><Ico name="plus" size={13} /> IK with new target</Btn></div>
          <p className="m-0 pt-1 text-[11px] text-muted">IK targets and poles move (instead of rotating) when you drag them in Pose mode; G moves the active bone.</p>
        </>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- shape keys

function ShapeKeysSection({ o }: { o: StudioObject }) {
  const sk = o.shapeKeys;
  const frame = useStudio((s) => timelineOf(s.doc).frame);
  const editing = !!sk?.editing;
  const groups = Object.keys(o.groups ?? {});
  const act = sk && sk.active > 0 ? sk.keys[sk.active - 1] : null;
  return (
    <Panel title="Shape keys" right={
      <div className="flex gap-1">
        <Btn testid="sk-add" title="Add a shape key (the first one is the Basis)" disabled={editing} onClick={() => (sk ? addShapeKey({ id: o.id, name: `Key ${sk.keys.length + 1}` }) : addShapeKey({ id: o.id }))}><Ico name="plus" size={13} /></Btn>
        <Btn testid="sk-remove" title="Remove the active key" disabled={!sk || editing} onClick={() => sk && removeShapeKey(sk.active, o.id)}><Ico name="delete" size={13} /></Btn>
      </div>
    }>
      {!sk ? <p className="m-0 text-[12px] text-muted">No shape keys. + adds the Basis, then named keys you edit in Edit mode.</p> : (
        <>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0" data-testid="sk-list">
            <li>
              <button type="button" disabled={editing} onClick={() => setActiveShapeKey(0, o.id)} className={cx('flex w-full items-center rounded px-1 py-0.5 text-left text-[12.5px]', sk.active === 0 ? 'bg-accent/30' : 'hover:bg-surface-3')}>{sk.basisName}<span className="ml-auto text-[10.5px] text-faint">Basis</span></button>
            </li>
            {sk.keys.map((k, i) => {
              const animated = !!o.anim?.[`key.${k.id}`]?.length;
              const keyed = !!o.anim?.[`key.${k.id}`]?.some((x) => x.frame === frame);
              const driven = o.drivers?.some((d) => d.channel === `key.${k.id}` && d.enabled);
              return (
                <li key={k.id} className={cx('rounded px-1 py-0.5', sk.active === i + 1 ? 'bg-accent/30' : '')} data-testid={`sk-row-${i + 1}`}>
                  <div className="flex items-center gap-1">
                    <button type="button" disabled={editing} onClick={() => setActiveShapeKey(i + 1, o.id)} className="min-w-0 flex-1 truncate text-left text-[12.5px]">{k.name}</button>
                    <input type="range" min={k.min} max={k.max} step={0.01} value={k.value} disabled={driven} data-testid={`sk-value-${i + 1}`} onChange={(e) => setShapeKey(k.id, { value: +e.target.value }, `Shape key ${k.name}`, o.id)} className={cx('w-[86px]', animated && 'accent-[#e3c04a]', driven && 'accent-[#b07cf0]')} />
                    <span className="w-8 text-right font-mono text-[10.5px]">{k.value.toFixed(2)}</span>
                    <button type="button" title="Keyframe the value" data-testid={`sk-key-${i + 1}`} onClick={() => keyShapeValue(k.id, o.id)} className={cx('px-0.5', keyed ? 'text-[#e3c04a]' : 'text-muted hover:text-ink')}><Ico name="key" size={12} /></button>
                    <Check checked={!k.mute} title="Enabled (unchecked = muted)" onChange={(v) => setShapeKey(k.id, { mute: !v }, 'Mute shape key', o.id)} />
                  </div>
                </li>
              );
            })}
          </ul>
          {act && (
            <div className="mt-1 border-t border-line pt-1">
              <Row label="Name"><input value={act.name} data-testid="sk-name" onChange={(e) => setShapeKey(act.id, { name: e.target.value }, 'Rename shape key', o.id)} className="w-[130px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" /></Row>
              <Row label="Range min / max"><Num label="Min" value={act.min} min={-10} max={10} onCommit={(v) => setShapeKey(act.id, { min: Math.min(v, act.max) }, 'Shape key range', o.id)} /><Num label="Max" value={act.max} min={-10} max={10} onCommit={(v) => setShapeKey(act.id, { max: Math.max(v, act.min) }, 'Shape key range', o.id)} /></Row>
              <Row label="Relative to">
                <Sel value={act.relativeTo} onChange={(v) => setShapeKey(act.id, { relativeTo: v }, 'Relative key', o.id)}>
                  <option value="">{sk.basisName}</option>
                  {sk.keys.filter((x) => x.id !== act.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Sel>
              </Row>
              <Row label="Vertex group">
                <Sel value={act.vertexGroup ?? ''} onChange={(v) => setShapeKey(act.id, { vertexGroup: v || undefined }, 'Shape key group', o.id)}>
                  <option value="">(all vertices)</option>
                  {groups.map((g) => <option key={g} value={g}>{g}</option>)}
                </Sel>
              </Row>
            </div>
          )}
          <Row label="Show only the active key (pin)"><Check checked={!!sk.pin} onChange={(v) => setShapeKeyData({ pin: v }, o.id)} /></Row>
          <div className="mt-1 grid grid-cols-2 gap-1">
            <Btn testid="sk-from-mix" disabled={editing} onClick={() => addShapeKey({ id: o.id, fromMix: true })} title="A new key from the current mix of all keys">New shape from mix</Btn>
            <Btn disabled={editing} onClick={() => applyMix(o.id)} title="Bake the current mix into the mesh and remove the keys">Apply mix</Btn>
          </div>
          <p className="m-0 pt-1 text-[11px] text-muted">{editing ? 'Editing the active key in Edit / Sculpt mode: leave the mode to store it.' : 'Select a key and press Tab to edit its shape; exported to GLB as morph targets.'}</p>
        </>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- drivers

function channelsOf(o: StudioObject): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const k of o.shapeKeys?.keys ?? []) out.push([`key.${k.id}`, `Shape key: ${k.name}`]);
  for (const ch of ['position.0', 'position.1', 'position.2', 'rotation.0', 'rotation.1', 'rotation.2', 'scale.0', 'scale.1', 'scale.2']) out.push([ch, CHANNEL_LABEL[ch] ?? ch]);
  for (const b of o.armature?.bones ?? []) for (const [p, l] of [['rot', 'rotation'], ['loc', 'location']] as const) for (let i = 0; i < 3; i++) out.push([`pose.${b.id}.${p}.${i}`, `${b.name} ${l} ${'XYZ'[i]}`]);
  return out;
}

function VarEditor({ v, onChange, onRemove }: { v: DriverVar; onChange: (p: Partial<DriverVar>) => void; onRemove: () => void }) {
  const src = useStudio((s) => s.doc.objects.find((x) => x.id === v.object));
  return (
    <div className="rounded border border-line p-1" data-testid="driver-var">
      <div className="flex items-center gap-1">
        <input value={v.name} onChange={(e) => onChange({ name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') || 'var' })} className="w-[64px] rounded border border-line bg-surface-2 px-1 py-0.5 font-mono text-[12px]" title="Variable name" />
        <ObjectPick value={v.object} testid="driver-var-object" onChange={(x) => onChange({ object: x, bone: undefined })} />
        <button type="button" className="ml-auto px-1 text-muted hover:text-err" onClick={onRemove} title="Remove variable"><Ico name="close" size={12} /></button>
      </div>
      {src?.armature && (
        <Row label="Bone"><Sel value={v.bone ?? ''} testid="driver-var-bone" onChange={(x) => onChange({ bone: x || undefined })}><option value="">(object)</option>{src.armature.bones.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Sel></Row>
      )}
      <Row label="Reads">
        <Sel value={v.prop} testid="driver-var-prop" onChange={(x) => onChange({ prop: x as DriverVar['prop'] })}><option value="loc">Location</option><option value="rot">Rotation (rad)</option><option value="scale">Scale</option><option value="channel">Shape key value</option></Sel>
        {v.prop !== 'channel' ? (
          <Sel value={String(v.axis)} testid="driver-var-axis" onChange={(x) => onChange({ axis: Number(x) as 0 })}><option value="0">X</option><option value="1">Y</option><option value="2">Z</option></Sel>
        ) : (
          <Sel value={v.channel ?? ''} onChange={(x) => onChange({ channel: x })}><option value="">—</option>{(src?.shapeKeys?.keys ?? []).map((k) => <option key={k.id} value={`key.${k.id}`}>{k.name}</option>)}</Sel>
        )}
      </Row>
    </div>
  );
}

function DriversSection({ o }: { o: StudioObject }) {
  const doc = useStudio((s) => s.doc);
  const [ch, setCh] = useState('');
  const chans = channelsOf(o);
  const results = driverValues(doc, o);
  return (
    <Panel title="Drivers">
      <div className="flex items-center gap-1">
        <Sel value={ch} onChange={setCh} testid="driver-channel" wide><option value="">Drive a property…</option>{chans.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Sel>
        <Btn testid="driver-add" disabled={!ch} onClick={() => { addDriver(ch, { id: o.id }); setCh(''); }}><Ico name="plus" size={13} /> Add</Btn>
      </div>
      <div className="mt-1 flex flex-col gap-1.5">
        {results.map(({ d, value, error }) => (
          <div key={d.id} className="rounded-md border border-line bg-surface-2 p-1.5" data-testid="driver">
            <div className="flex items-center gap-1">
              <Check checked={d.enabled} onChange={(v) => updateDriver(o.id, d.id, { enabled: v })} title="Enabled" />
              <span className="min-w-0 flex-1 truncate text-[12px] font-bold">{chans.find(([k]) => k === d.channel)?.[1] ?? d.channel}</span>
              <span className={cx('font-mono text-[11px]', error ? 'text-err' : 'text-accent-hi')} data-testid="driver-value">{error ? 'error' : value!.toFixed(3)}</span>
              <button type="button" className="px-1 text-muted hover:text-err" onClick={() => removeDriver(o.id, d.id)} title="Remove driver"><Ico name="close" size={12} /></button>
            </div>
            <input defaultValue={d.expression} key={d.expression} data-testid="driver-expr" onBlur={(e) => e.target.value !== d.expression && updateDriver(o.id, d.id, { expression: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} className="mt-1 w-full rounded border border-line bg-page px-1 py-0.5 font-mono text-[12px]" title="Python-style expression: variables below, frame, sin/cos/clamp/min/max/radians …" />
            {error && <p className="m-0 text-[11px] text-err">{error}</p>}
            <div className="mt-1 flex flex-col gap-1">
              {d.vars.map((v, i) => (
                <VarEditor key={i} v={v} onChange={(p) => updateDriver(o.id, d.id, { vars: d.vars.map((x, j) => (j === i ? { ...x, ...p } : x)) })} onRemove={() => updateDriver(o.id, d.id, { vars: d.vars.filter((_, j) => j !== i) })} />
              ))}
              <Btn onClick={() => updateDriver(o.id, d.id, { vars: [...d.vars, { name: `var${d.vars.length + 1}`, object: o.id, prop: 'loc', axis: 0 }] })}><Ico name="plus" size={12} /> Variable</Btn>
            </div>
          </div>
        ))}
      </div>
      {!results.length && <p className="m-0 pt-1 text-[11px] text-muted">A driver computes a property from others, e.g. a shape key from a bone's rotation: expression <code>var * 2</code>.</p>}
    </Panel>
  );
}

// ---------------------------------------------------------------- multires (also shown in the modifier card)

export function MultiresControls({ o }: { o: StudioObject }) {
  const levels = o.multires?.levels ?? 0;
  return (
    <div className="pt-1">
      <p className="m-0 pb-1 text-[11px] text-muted" data-testid="multires-levels">{levels} level{levels === 1 ? '' : 's'} stored{o.multires?.sculpting ? ` · sculpting level ${o.multires.sculpting.level}` : ''}</p>
      <div className="grid grid-cols-3 gap-1">
        <Btn testid="multires-subdivide" onClick={() => multiresSubdivide(o.id)} title="Add a subdivision level">Subdivide</Btn>
        <Btn disabled={!levels} onClick={() => multiresDeleteHigher(o.id)} title="Delete the levels above the viewport level">Del. higher</Btn>
        <Btn testid="multires-apply-base" disabled={!levels} onClick={() => multiresApplyBase(o.id)} title="Fit the base mesh to the sculpt">Apply base</Btn>
      </div>
      <p className="m-0 pt-1 text-[11px] text-muted">Sculpt mode sculpts at the Sculpt level; detail is kept per level.</p>
    </div>
  );
}

// ---------------------------------------------------------------- retopology

function RetopoSection({ o }: { o: StudioObject }) {
  const mode = useStudio((s) => s.mode);
  useSyncExternalStore(useRetopo.subscribe, () => `${useRetopo.get().on}|${useRetopo.get().target}|${useRetopo.get().pending.length}`);
  const st = useRetopo.get();
  const [faces, setFaces] = useState(1000);
  const [relax, setRelax] = useState(4);
  const target = st.target || defaultRetopoTarget();
  return (
    <Panel title="Retopology">
      <Row label="Reference mesh"><ObjectPick value={target} testid="retopo-target" exclude={o.id} filter={(x) => (x.kind ?? 'mesh') === 'mesh'} onChange={(v) => useRetopo.set({ target: v })} /></Row>
      <div className="grid grid-cols-2 gap-1 py-1">
        <Btn testid="retopo-polybuild" active={st.on} disabled={mode !== 'edit'} title="Edit mode: click on the reference to place vertices; 4 make a quad" onClick={() => (st.on ? stopPolyBuild() : startPolyBuild(target))}>{st.on ? 'Stop Poly Build' : 'Poly Build'}</Btn>
        <Btn onClick={() => snapToSurface(target)} title="Move the selected (or all) vertices onto the reference surface">Snap to surface</Btn>
      </div>
      {mode === 'object' && <Btn onClick={newRetopoMesh} title="New empty mesh with Shrinkwrap to the active object, in Poly Build">New retopo mesh from active</Btn>}
      <div className="mt-1.5 border-t border-line pt-1.5">
        <Row label="Quad remesh: target faces"><Num label="Target faces" testid="qr-faces" integer min={20} max={200000} value={faces} onCommit={setFaces} /></Row>
        <Row label="Relax iterations"><Num label="Relax" integer min={0} max={50} value={relax} onCommit={setRelax} /></Row>
        <Btn testid="qr-run" disabled={mode !== 'object'} onClick={() => quadRemeshActive(faces, relax)} title="Rebuilds this (closed) mesh as all quads following the surface">Quad remesh</Btn>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- grease pencil

function GPencilSection({ o }: { o: StudioObject }) {
  const brush = useGP((s) => s.brush);
  const frame = useStudio((s) => timelineOf(s.doc).frame);
  const mode = useStudio((s) => s.mode);
  const gp = o.gpencil!;
  const layer = gp.layers.find((l) => l.id === gp.active) ?? gp.layers[0];
  const stats = gpStats(o, frame);
  const shown = layer ? frameAt(layer, frame) : null;
  return (
    <>
      <Panel title="Grease pencil" right={<span className="font-mono text-[11px] text-muted" data-testid="gp-stats">{stats.strokes} strokes · {stats.points} pts</span>}>
        {mode !== 'draw' && <Btn testid="gp-draw-mode" onClick={() => setMode('draw')}>Draw mode</Btn>}
        <div className="mt-1 grid grid-cols-2 gap-1">
          <Btn testid="gp-tool-draw" active={brush.tool === 'draw'} onClick={() => setGPBrush({ tool: 'draw' })}>Draw (D)</Btn>
          <Btn testid="gp-tool-erase" active={brush.tool === 'erase'} onClick={() => setGPBrush({ tool: 'erase' })}>Erase (E)</Btn>
        </div>
        {brush.tool === 'draw' ? (
          <>
            <Row label="Colour"><ColorInput value={brush.color} onChange={(v) => setGPBrush({ color: v })} label="Stroke colour" /></Row>
            <Row label="Thickness (mm)"><Num label="Thickness" testid="gp-thickness" min={0.01} max={50} value={brush.thickness} onCommit={(v) => setGPBrush({ thickness: v })} /></Row>
            <Row label="Fill"><Check checked={!!brush.fill} testid="gp-fill" onChange={(v) => setGPBrush({ fill: v ? '#f2c14e' : null })} />{brush.fill && <ColorInput value={brush.fill} onChange={(v) => setGPBrush({ fill: v })} label="Fill colour" />}</Row>
            <Row label="Close strokes"><Check checked={brush.cyclic} onChange={(v) => setGPBrush({ cyclic: v })} /></Row>
            <Row label="Drawing plane">
              <Sel value={brush.placement} testid="gp-placement" onChange={(v) => setGPBrush({ placement: v as typeof brush.placement })}>
                <option value="view">View (through 3D cursor)</option><option value="front">Front (XZ)</option><option value="top">Top (XY)</option><option value="side">Side (YZ)</option><option value="surface">Surface</option>
              </Sel>
            </Row>
            <Row label="New keys copy the drawing"><Check checked={brush.additive} onChange={(v) => setGPBrush({ additive: v })} /></Row>
          </>
        ) : (
          <>
            <Row label="Eraser"><Sel value={brush.eraser} testid="gp-eraser" onChange={(v) => setGPBrush({ eraser: v as 'point' })}><option value="point">Points (splits strokes)</option><option value="stroke">Whole strokes</option></Sel></Row>
            <Row label="Radius (px)"><Num label="Radius" integer min={2} max={300} value={brush.eraserRadius} onCommit={(v) => setGPBrush({ eraserRadius: v })} /></Row>
          </>
        )}
      </Panel>
      <Panel title="Layers" right={<Btn testid="gp-layer-add" onClick={() => addLayer('Layer', o.id)}><Ico name="plus" size={13} /></Btn>}>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0" data-testid="gp-layers">
          {[...gp.layers].reverse().map((l) => (
            <li key={l.id} className={cx('flex items-center gap-1 rounded px-1 py-0.5', l.id === gp.active ? 'bg-accent/30' : '')}>
              <button type="button" className="min-w-0 flex-1 truncate text-left text-[12.5px]" onClick={() => setActiveLayer(l.id, o.id)}>{l.name}</button>
              <span className="font-mono text-[10px] text-faint">{l.frames.length}k</span>
              <button type="button" title={l.visible ? 'Hide' : 'Show'} onClick={() => setLayer(l.id, { visible: !l.visible }, o.id)} className="text-muted"><Ico name={l.visible ? 'eye' : 'eyeoff'} size={13} /></button>
              <button type="button" title={l.locked ? 'Unlock' : 'Lock'} onClick={() => setLayer(l.id, { locked: !l.locked }, o.id)} className={cx('text-[11px]', l.locked ? 'text-warn' : 'text-muted')}>{l.locked ? '🔒' : '🔓'}</button>
              <button type="button" title="Move up" onClick={() => moveLayer(l.id, 1, o.id)} className="text-muted"><Ico name="up" size={12} /></button>
              <button type="button" title="Move down" onClick={() => moveLayer(l.id, -1, o.id)} className="text-muted"><Ico name="down" size={12} /></button>
              <button type="button" title="Remove layer" onClick={() => removeLayer(l.id, o.id)} className="text-muted hover:text-err"><Ico name="close" size={12} /></button>
            </li>
          ))}
        </ul>
        {layer && (
          <>
            <Row label="Name"><input value={layer.name} onChange={(e) => setLayer(layer.id, { name: e.target.value }, o.id)} className="w-[130px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" /></Row>
            <Row label="Opacity"><input type="range" min={0} max={1} step={0.01} value={layer.opacity} onChange={(e) => setLayer(layer.id, { opacity: +e.target.value }, o.id)} className="w-[110px]" /></Row>
          </>
        )}
      </Panel>
      <GPModifiers o={o} />
      <Panel title="Frames (2D animation)">
        <div className="flex flex-wrap gap-1" data-testid="gp-frames">
          {(layer?.frames ?? []).map((f) => (
            <button key={f.frame} type="button" onClick={() => setFrame(f.frame)} className={cx('rounded border px-1.5 py-0.5 font-mono text-[11px]', shown === f ? 'border-accent bg-accent/30' : 'border-line')}>{f.frame}</button>
          ))}
          {!layer?.frames.length && <span className="text-[11px] text-muted">Draw to create a keyframe at the current frame.</span>}
        </div>
        <div className="mt-1 grid grid-cols-3 gap-1">
          <Btn testid="gp-frame-blank" onClick={() => insertGPFrame('blank', o.id)}>Blank</Btn>
          <Btn testid="gp-frame-dup" onClick={() => insertGPFrame('duplicate', o.id)}>Duplicate</Btn>
          <Btn onClick={() => deleteGPFrame(o.id)}>Delete</Btn>
        </div>
        <Row label="Onion skin"><Check checked={gp.onion.on} testid="gp-onion" onChange={(v) => setOnion({ on: v }, o.id)} /></Row>
        {gp.onion.on && (
          <>
            <Row label="Keys before / after"><Num label="Before" integer min={0} max={10} value={gp.onion.before} onCommit={(v) => setOnion({ before: v }, o.id)} /><Num label="After" integer min={0} max={10} value={gp.onion.after} onCommit={(v) => setOnion({ after: v }, o.id)} /></Row>
            <Row label="Opacity"><input type="range" min={0.05} max={1} step={0.05} value={gp.onion.opacity} onChange={(e) => setOnion({ opacity: +e.target.value }, o.id)} className="w-[110px]" /></Row>
          </>
        )}
      </Panel>
      <Panel title="Export">
        <div className="grid grid-cols-3 gap-1">
          <Btn testid="gp-svg-front" onClick={() => void exportGPencilSVG('front')}>SVG front</Btn>
          <Btn onClick={() => void exportGPencilSVG('top')}>SVG top</Btn>
          <Btn onClick={() => void exportGPencilSVG('view')}>SVG view</Btn>
        </div>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- curves

function CurveSection({ o }: { o: StudioObject }) {
  const c = o.curve!;
  return (
    <Panel title={`Curve (${c.points.length} points)`}>
      <Row label="Smooth (spline)"><Check checked={c.smooth} onChange={(v) => setCurve(o.id, { smooth: v })} /></Row>
      <Row label="Closed (cyclic)"><Check checked={c.closed} onChange={(v) => setCurve(o.id, { closed: v })} /></Row>
      <div className="flex flex-col gap-1" data-testid="curve-points">
        {c.points.map((p, i) => (
          <div key={i} className="flex items-center gap-1">
            <span className="w-4 font-mono text-[10.5px] text-faint">{i}</span>
            <Vec3 value={p} onCommit={(v) => setCurve(o.id, { points: c.points.map((q, j) => (j === i ? v : q)) }, 'Move curve point')} />
            <button type="button" className="text-muted hover:text-err" title="Delete point" disabled={c.points.length <= 2} onClick={() => setCurve(o.id, { points: c.points.filter((_, j) => j !== i) }, 'Delete curve point')}><Ico name="close" size={12} /></button>
          </div>
        ))}
      </div>
      <div className="mt-1"><Btn onClick={() => { const a = c.points[c.points.length - 1]!, b = c.points[c.points.length - 2] ?? [0, 0, 0]; setCurve(o.id, { points: [...c.points, [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]]] }, 'Extrude curve point'); }}><Ico name="plus" size={12} /> Extrude point</Btn></div>
    </Panel>
  );
}

// ---------------------------------------------------------------- the Data tab

export function DataPanel({ o }: { o: StudioObject }) {
  if (o.kind === 'gpencil' && o.gpencil) return <GPencilSection o={o} />;
  if (o.kind === 'curve' && o.curve) return <CurveSection o={o} />;
  if ((o.kind ?? 'mesh') !== 'mesh') return <DriversSection o={o} />;
  const mr = o.modifiers.some((m) => m.type === 'multires');
  return (
    <>
      <GeneratedSections o={o} />
      {!o.text && !o.meta && <ShapeKeysSection o={o} />}
      <DriversSection o={o} />
      {mr && <Panel title="Multires"><MultiresControls o={o} /></Panel>}
      <RetopoSection o={o} />
    </>
  );
}

/** Evaluated (constrained) transform readout for the Constraints tab. */
export function ConstraintsTab({ o }: { o: StudioObject }) {
  const ev = useStudio((s) => evalDoc(s.doc).objects.find((x) => x.id === o.id));
  return (
    <>
      <ObjectConstraintsPanel o={o} />
      {o.kind === 'armature' && <BoneConstraintsPanel o={o} />}
      {o.kind !== 'armature' && <DriversSection o={o} />}
      {ev && o.constraints?.length ? (
        <Panel title="Result">
          <p className="m-0 font-mono text-[11px] text-muted" data-testid="con-result">
            loc {ev.position.map((v) => v.toFixed(2)).join(', ')}<br />rot {ev.rotation.map((v) => (v * DEG).toFixed(1)).join(', ')}°
          </p>
        </Panel>
      ) : null}
    </>
  );
}
