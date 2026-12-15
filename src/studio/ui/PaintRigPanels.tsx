// Properties panels for UVs, texture painting, rigging (armature / pose / weights) and node materials.
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Ico } from '../../ui/Ico';
import { ColorInput, NumberInput } from '../../ui/primitives';
import { Panel } from './Panels';
import { updateMaterial, useStudio } from '../store';
import { uvIslands, uvStretch } from '../mesh/uv';
import { assignTexture, exportUVLayout, loadTextureFile, markSeams, newTexture, packActive, removeTexture, renameTexture, saveTexture, seamsFromUVIslands, clearAllSeams, unwrapActive } from '../texActions';
import { addBone, clearPose, deleteBone, mirrorPose, parentToArmature, setBone, setGroups, setPose, symmetrize, updateArmature } from '../rigActions';
import { insertPoseKeyframes } from '../anim';
import { IDENTITY_POSE, autoWeights, boneLength, normalizeGroups } from '../rig';
import { defaultGraph } from '../nodes';
import { objectMatrix } from '../store';
import { Matrix4 } from 'three';
import type { StudioObject, TexBrush, WeightBrush } from '../types';

const NO_TEXTURES: import('../types').StudioTexture[] = [];

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');
type V3 = [number, number, number];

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
function Slider({ label, value, min, max, step = 0.01, onChange, testid }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; testid?: string }) {
  return (
    <Row label={label}>
      <input type="range" min={min} max={max} step={step} value={value} data-testid={testid} onChange={(e) => onChange(+e.target.value)} className="w-[110px]" />
      <span className="w-9 text-right font-mono text-[11px]">{step >= 1 ? Math.round(value) : value.toFixed(2)}</span>
    </Row>
  );
}
function Vec3({ value, onCommit, deg }: { value: V3; onCommit: (v: V3) => void; deg?: boolean }) {
  const f = (x: number) => (deg ? (x * 180) / Math.PI : x), b = (x: number) => (deg ? (x * Math.PI) / 180 : x);
  return (
    <div className="grid w-[198px] grid-cols-3 gap-1">
      {(['X', 'Y', 'Z'] as const).map((ax, i) => (
        <label key={ax} className="flex items-center gap-0.5">
          <span className={cx('w-2.5 text-[10px] font-bold', i === 0 ? 'text-[#ff6b7a]' : i === 1 ? 'text-[#7fd36b]' : 'text-[#6ba8ff]')}>{ax}</span>
          <NumberInput compact value={f(value[i]!)} min={-1e7} max={1e7} label={ax} onCommit={(v) => { const n = [...value] as V3; n[i] = b(v); onCommit(n); }} />
        </label>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- UV

export function UVPanel({ o }: { o: StudioObject }) {
  const mode = useStudio((s) => s.mode);
  const uvEditor = useStudio((s) => s.uvEditor);
  const [angle, setAngle] = useState(66);
  const [margin, setMargin] = useState(0.01);
  const stats = useMemo(() => (o.mesh.uv ? { islands: uvIslands(o.mesh).length, stretch: uvStretch(o.mesh) } : null), [o.mesh]);
  return (
    <>
      <Panel title="Unwrap" right={<button type="button" data-testid="uv-open-editor" className="text-[12px] font-bold text-accent-hi" onClick={() => useStudio.setState({ uvEditor: !uvEditor, nodeEditor: false })}>{uvEditor ? 'Hide' : 'UV editor'}</button>}>
        <div className="grid grid-cols-2 gap-1" data-testid="uv-methods">
          <Btn testid="uv-unwrap" title="Least-squares conformal unwrap along the marked seams (U)" onClick={() => unwrapActive('unwrap', { margin })}>Unwrap</Btn>
          <Btn testid="uv-smart" title="Cuts by angle, projects each piece" onClick={() => unwrapActive('smart', { angle, margin })}>Smart project</Btn>
          <Btn testid="uv-cube" onClick={() => unwrapActive('cube', { margin })}>Cube</Btn>
          <Btn testid="uv-cylinder" onClick={() => unwrapActive('cylinder')}>Cylinder</Btn>
          <Btn testid="uv-sphere" onClick={() => unwrapActive('sphere')}>Sphere</Btn>
          <Btn testid="uv-reset" onClick={() => unwrapActive('reset')}>Reset</Btn>
        </div>
        <Slider label="Smart: angle limit °" value={angle} min={1} max={89} step={1} onChange={setAngle} />
        <Slider label="Island margin" value={margin} min={0} max={0.1} step={0.005} onChange={setMargin} />
        <p className="m-0 pt-1 text-[11px] text-muted">{mode === 'edit' ? 'Edit mode: only the selected faces are unwrapped.' : 'Whole mesh. In Edit mode only the selected faces are unwrapped.'}</p>
      </Panel>
      <Panel title="Seams">
        <div className="grid grid-cols-2 gap-1">
          <Btn testid="uv-mark-seam" disabled={mode !== 'edit'} title="Select edges in Edit mode" onClick={() => markSeams(true)}>Mark seam</Btn>
          <Btn testid="uv-clear-seam" disabled={mode !== 'edit'} onClick={() => markSeams(false)}>Clear seam</Btn>
          <Btn onClick={() => seamsFromUVIslands()}>From islands</Btn>
          <Btn onClick={() => clearAllSeams()}>Clear all</Btn>
        </div>
        <p className="m-0 pt-1 text-[11px] text-muted" data-testid="uv-seam-count">{o.mesh.seams?.length ?? 0} seam edges (shown red in Edit mode)</p>
      </Panel>
      <Panel title="Layout">
        {stats ? (
          <div className="grid grid-cols-2 gap-x-2 font-mono text-[11.5px]" data-testid="uv-stats">
            <span className="text-muted">Islands</span><span>{stats.islands}</span>
            <span className="text-muted">Stretch</span><span title="1.00 = no area distortion">{stats.stretch.toFixed(2)}</span>
          </div>
        ) : <p className="m-0 text-[12px] text-muted">No UVs yet: textures use an automatic box projection until you unwrap.</p>}
        <div className="mt-1.5 grid grid-cols-2 gap-1">
          <Btn testid="uv-pack" disabled={!stats} onClick={() => packActive(margin)}>Pack islands</Btn>
          <Btn disabled={!stats} onClick={() => exportUVLayout()}>Export layout</Btn>
        </div>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- textures + paint

export function TexturesSection({ o }: { o: StudioObject }) {
  const textures = useStudio((s) => s.doc.textures) ?? NO_TEXTURES;
  const mats = useStudio((s) => s.doc.materials);
  const activeTex = useStudio((s) => s.activeTexture);
  const file = useRef<HTMLInputElement>(null);
  const [size, setSize] = useState(1024);
  const [fill, setFill] = useState('#ffffff');
  const mat = mats.find((m) => m.id === o.materials[0]);
  return (
    <Panel title="Textures">
      <ul className="m-0 list-none p-0" data-testid="tex-list">
        {textures.map((t) => (
          <li key={t.id} className={cx('flex items-center gap-1.5 rounded px-1 py-0.5', t.id === activeTex && 'bg-accent/25')}>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px]" onClick={() => useStudio.setState({ activeTexture: t.id })}>
              <img src={t.data} alt="" className="h-6 w-6 shrink-0 rounded border border-line object-cover" />
              <input value={t.name} onChange={(e) => renameTexture(t.id, e.target.value)} onClick={(e) => e.stopPropagation()} className="min-w-0 flex-1 bg-transparent text-[12px]" />
              <span className="font-mono text-[10.5px] text-faint">{t.w}²</span>
            </button>
            {mat && <button type="button" title={mat.map === t.id ? 'Used by the material' : 'Use as the material colour'} onClick={() => assignTexture(mat.id, mat.map === t.id ? undefined : t.id)} className={cx('rounded p-0.5', mat.map === t.id ? 'text-accent-hi' : 'text-faint hover:text-ink')}><Ico name="check" size={14} /></button>}
            <button type="button" title="Save PNG" onClick={() => saveTexture(t.id)} className="rounded p-0.5 text-muted hover:text-ink"><Ico name="save" size={14} /></button>
            <button type="button" title="Delete" onClick={() => removeTexture(t.id)} className="rounded p-0.5 text-muted hover:text-err"><Ico name="delete" size={14} /></button>
          </li>
        ))}
      </ul>
      <div className="mt-1.5 flex items-center gap-1">
        <select value={size} onChange={(e) => setSize(+e.target.value)} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">{[256, 512, 1024, 2048, 4096].map((s) => <option key={s} value={s}>{s}px</option>)}</select>
        <select value={fill} onChange={(e) => setFill(e.target.value)} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" data-testid="tex-fill">
          <option value="#ffffff">White</option><option value="#000000">Black</option><option value="#808080">Grey</option><option value="checker">Checker</option><option value="uvgrid">UV grid</option>
        </select>
        <Btn testid="tex-new" onClick={() => newTexture({ size, fill })}><Ico name="plus" size={13} /> New</Btn>
      </div>
      <div className="mt-1 grid grid-cols-1">
        <Btn onClick={() => file.current?.click()}><Ico name="import" size={13} /> Load image (PNG / JPG / WebP)</Btn>
      </div>
      <input ref={file} type="file" hidden accept="image/*" data-testid="tex-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void loadTextureFile(f); }} />
    </Panel>
  );
}

const TEX_TOOLS: Array<[TexBrush['tool'], string, string]> = [['draw', 'Draw', 'edit'], ['soften', 'Soften', 'sfillet'], ['smear', 'Smear', 'move'], ['clone', 'Clone', 'duplicate'], ['erase', 'Erase', 'delete'], ['fill', 'Fill', 'fill']];
const SWATCHES = ['#000000', '#ffffff', '#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#16a085', '#2980b9', '#8e44ad', '#80519f', '#7f8c8d', '#6d4c41'];

export function PaintPanel({ o }: { o: StudioObject }) {
  const b = useStudio((s) => s.texBrush);
  const set = (p: Partial<TexBrush>) => useStudio.setState((s) => ({ texBrush: { ...s.texBrush, ...p } }));
  return (
    <>
      <Panel title="Paint brush">
        <div className="grid grid-cols-3 gap-1" data-testid="tex-tools">
          {TEX_TOOLS.map(([t, l, i]) => <Btn key={t} testid={`tex-tool-${t}`} active={b.tool === t} onClick={() => set({ tool: t })}><Ico name={i} size={14} /> {l}</Btn>)}
        </div>
        <Row label="Colour"><ColorInput value={b.color} onChange={(v) => set({ color: v })} /></Row>
        <div className="mb-1 flex flex-wrap gap-1">{SWATCHES.map((c) => <button key={c} type="button" title={c} onClick={() => set({ color: c })} className={cx('h-5 w-5 rounded border', b.color === c ? 'border-white' : 'border-line')} style={{ background: c }} />)}</div>
        <Slider label="Radius (px)" value={b.radius} min={1} max={300} step={1} onChange={(v) => set({ radius: v })} testid="tex-radius" />
        <Slider label="Strength" value={b.strength} min={0.01} max={1} onChange={(v) => set({ strength: v })} />
        <Slider label="Hardness" value={b.hardness} min={0} max={1} onChange={(v) => set({ hardness: v })} />
        <Row label="Blend"><select value={b.blend} onChange={(e) => set({ blend: e.target.value as TexBrush['blend'] })} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">{['mix', 'add', 'subtract', 'multiply', 'lighten', 'darken', 'overlay'].map((x) => <option key={x} value={x}>{x[0]!.toUpperCase() + x.slice(1)}</option>)}</select></Row>
        <Row label="Mirror X"><input type="checkbox" checked={b.symmetryX} onChange={(e) => set({ symmetryX: e.target.checked })} /></Row>
        <p className="m-0 pt-1 text-[11px] text-muted">Drag on the model to paint. Clone: Ctrl+click the source first. Fill paints the whole image.</p>
      </Panel>
      <TexturesSection o={o} />
    </>
  );
}

// ---------------------------------------------------------------- material nodes + texture

export function MaterialExtras({ o }: { o: StudioObject }) {
  const mats = useStudio((s) => s.doc.materials);
  const textures = useStudio((s) => s.doc.textures) ?? NO_TEXTURES;
  const nodeEditor = useStudio((s) => s.nodeEditor);
  const m = mats.find((x) => x.id === o.materials[0]);
  if (!m) return null;
  return (
    <Panel title="Textures & nodes">
      <Row label="Base colour image">
        <select value={m.map ?? ''} data-testid="mat-map" onChange={(e) => updateMaterial(m.id, { map: e.target.value || undefined, ...(e.target.value ? { color: '#ffffff' } : {}) })} className="max-w-[150px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
          <option value="">None</option>
          {textures.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </Row>
      <Row label="Use shader nodes">
        <input type="checkbox" data-testid="mat-use-nodes" checked={!!m.nodes} onChange={(e) => updateMaterial(m.id, { nodes: e.target.checked ? defaultGraph(m.color, m.metalness, m.roughness) : undefined })} />
      </Row>
      {m.nodes && <Btn testid="open-node-editor" onClick={() => useStudio.setState({ nodeEditor: !nodeEditor, uvEditor: false })}><Ico name="tree" size={14} /> {nodeEditor ? 'Hide node editor' : 'Open node editor'}</Btn>}
      <p className="m-0 pt-1 text-[11px] text-muted">Nodes are baked to textures over the UVs; use Material preview (Z) to see them.</p>
    </Panel>
  );
}

// ---------------------------------------------------------------- rig

function BoneTree({ o, mode }: { o: StudioObject; mode: string }) {
  const active = useStudio((s) => s.activeBone);
  const arm = o.armature!;
  const kids = (p?: string) => arm.bones.filter((b) => (b.parent ?? undefined) === p || (p === undefined && b.parent && !arm.bones.some((x) => x.id === b.parent)));
  const rows: Array<{ id: string; name: string; depth: number }> = [];
  const walk = (p: string | undefined, d: number) => { for (const b of kids(p)) { rows.push({ id: b.id, name: b.name, depth: d }); if (d < 64) walk(b.id, d + 1); } };
  walk(undefined, 0);
  return (
    <ul className="m-0 max-h-[180px] list-none overflow-y-auto p-0" data-testid="bone-list">
      {rows.map((r) => (
        <li key={r.id}>
          <button type="button" onClick={() => useStudio.setState({ activeBone: r.id })} className={cx('flex w-full items-center gap-1 rounded py-0.5 text-left text-[12.5px]', r.id === active ? 'bg-accent/30 text-ink' : 'text-muted hover:text-ink')} style={{ paddingLeft: 4 + r.depth * 12 }}>
            <Ico name="bone" size={12} /> {r.name}
            {mode === 'pose' && arm.pose[r.id] && <span className="ml-auto pr-1 text-[10px] text-accent-hi">posed</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function ArmaturePanel({ o }: { o: StudioObject }) {
  const mode = useStudio((s) => s.mode);
  const activeBone = useStudio((s) => s.activeBone);
  const arm = o.armature!;
  const b = arm.bones.find((x) => x.id === activeBone);
  const pose = b ? arm.pose[b.id] ?? IDENTITY_POSE : null;
  const editing = mode === 'edit';
  return (
    <>
      <Panel title={`Bones (${arm.bones.length})`} right={<span className="text-[11px] text-muted">{mode === 'pose' ? 'Pose mode' : editing ? 'Edit mode' : 'Object mode'}</span>}>
        <BoneTree o={o} mode={mode} />
        <div className="mt-1.5 grid grid-cols-2 gap-1">
          <Btn testid="bone-extrude" onClick={() => addBone()} title="New bone from the active bone's tail (E in Edit mode)"><Ico name="plus" size={13} /> Extrude</Btn>
          <Btn testid="bone-add" onClick={() => addBone({ from: '__none__' })}>Add root</Btn>
          <Btn testid="bone-delete" disabled={!b} onClick={() => b && deleteBone(b.id)}><Ico name="delete" size={13} /> Delete</Btn>
          <Btn onClick={() => symmetrize()} title="Mirror .L bones to .R across X">Symmetrize</Btn>
        </div>
        <Row label="Show in front"><input type="checkbox" checked={arm.inFront} onChange={(e) => updateArmature((a) => ({ ...a, inFront: e.target.checked }), 'Armature display', o.id)} /></Row>
      </Panel>
      {b && mode !== 'pose' && (
        <Panel title="Bone">
          <Row label="Name"><input value={b.name} data-testid="bone-name" onChange={(e) => setBone(b.id, { name: e.target.value }, 'Rename bone')} className="w-[140px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" /></Row>
          <Row label="Parent">
            <select value={b.parent ?? ''} onChange={(e) => setBone(b.id, { parent: e.target.value || undefined }, 'Parent bone')} className="max-w-[140px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
              <option value="">None</option>
              {arm.bones.filter((x) => x.id !== b.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </Row>
          <div className="py-1 text-[12px]">Head<Vec3 value={b.head} onCommit={(v) => setBone(b.id, { head: v }, 'Move bone head')} /></div>
          <div className="py-1 text-[12px]">Tail<Vec3 value={b.tail} onCommit={(v) => setBone(b.id, { tail: v }, 'Move bone tail')} /></div>
          <Row label="Roll °"><span className="w-[70px]"><NumberInput compact value={(b.roll * 180) / Math.PI} min={-360} max={360} label="Roll" onCommit={(v) => setBone(b.id, { roll: (v * Math.PI) / 180 }, 'Bone roll')} /></span></Row>
          <Row label="Deform meshes"><input type="checkbox" checked={b.deform} onChange={(e) => setBone(b.id, { deform: e.target.checked }, 'Bone deform')} /></Row>
          <p className="m-0 font-mono text-[11px] text-muted">Length {boneLength(b).toFixed(2)} mm</p>
        </Panel>
      )}
      {mode === 'pose' && (
        <Panel title={b ? `Pose · ${b.name}` : 'Pose'}>
          {b && pose ? (
            <>
              <div className="py-1 text-[12px]">Rotation °<Vec3 deg value={pose.rot} onCommit={(v) => setPose(b.id, { rot: v })} /></div>
              {(['X', 'Y', 'Z'] as const).map((ax, i) => (
                <Slider key={ax} label={`Rotate ${ax}`} value={(pose.rot[i]! * 180) / Math.PI} min={-180} max={180} step={1} testid={`pose-rot-${i}`} onChange={(v) => { const r = [...pose.rot] as V3; r[i] = (v * Math.PI) / 180; setPose(b.id, { rot: r }); }} />
              ))}
              <div className="py-1 text-[12px]">Location<Vec3 value={pose.loc} onCommit={(v) => setPose(b.id, { loc: v })} /></div>
              <div className="py-1 text-[12px]">Scale<Vec3 value={pose.scale} onCommit={(v) => setPose(b.id, { scale: v })} /></div>
            </>
          ) : <p className="m-0 text-[12px] text-muted">Click a bone to pose it. Drag a bone to rotate it.</p>}
          <div className="mt-1.5 grid grid-cols-2 gap-1">
            <Btn testid="pose-key" disabled={!b} onClick={() => b && insertPoseKeyframes(o.id, [b.id])}><Ico name="key" size={13} /> Key bone (I)</Btn>
            <Btn onClick={() => insertPoseKeyframes(o.id, arm.bones.map((x) => x.id))}><Ico name="key" size={13} /> Key all</Btn>
            <Btn testid="pose-clear" onClick={() => clearPose(false)}>Clear bone</Btn>
            <Btn onClick={() => clearPose(true)}>Clear pose</Btn>
            <Btn onClick={() => mirrorPose()}>Mirror .L→.R</Btn>
          </div>
        </Panel>
      )}
    </>
  );
}

function MeshRigPanel({ o }: { o: StudioObject }) {
  const mode = useStudio((s) => s.mode);
  const objects = useStudio((s) => s.doc.objects);
  const activeBone = useStudio((s) => s.activeBone);
  const wb = useStudio((s) => s.weightBrush);
  const setW = (p: Partial<WeightBrush>) => useStudio.setState((s) => ({ weightBrush: { ...s.weightBrush, ...p } }));
  const arms = objects.filter((x) => x.kind === 'armature');
  const md = o.modifiers.find((m) => m.type === 'armature');
  const arm = md ? objects.find((x) => x.id === md.params.object) : undefined;
  const [pick, setPick] = useState(arms[0]?.id ?? '');
  const groups = Object.entries(o.groups ?? {});
  const nv = o.mesh.v.length / 3;
  const bone = arm?.armature?.bones.find((b) => b.id === activeBone);
  return (
    <>
      <Panel title="Armature">
        {arm ? <p className="m-0 text-[12.5px]" data-testid="rig-bound">Deformed by <b>{arm.name}</b> (Armature modifier)</p> : <p className="m-0 text-[12.5px] text-muted">Not rigged.</p>}
        {arms.length ? (
          <>
            <Row label="Armature">
              <select value={arm?.id ?? pick} onChange={(e) => setPick(e.target.value)} className="max-w-[140px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">{arms.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
            </Row>
            <div className="grid grid-cols-2 gap-1">
              <Btn testid="rig-auto" onClick={() => parentToArmature('auto', arm?.id ?? pick, [o.id])}>Automatic weights</Btn>
              <Btn onClick={() => parentToArmature('empty', arm?.id ?? pick, [o.id])}>Empty groups</Btn>
            </div>
          </>
        ) : <p className="m-0 pt-1 text-[11px] text-muted">Add an armature (Add → Armature) to rig this mesh.</p>}
      </Panel>
      <Panel title={`Vertex groups (${groups.length})`}>
        <ul className="m-0 max-h-[150px] list-none overflow-y-auto p-0" data-testid="vgroups">
          {groups.map(([name, w]) => {
            const used = w.reduce((a, x) => a + (x > 0.001 ? 1 : 0), 0);
            const b = arm?.armature?.bones.find((x) => x.name === name);
            return (
              <li key={name}>
                <button type="button" onClick={() => b && useStudio.setState({ activeBone: b.id })} className={cx('flex w-full items-center justify-between rounded px-1 py-0.5 text-left text-[12.5px]', bone?.name === name ? 'bg-accent/30' : 'hover:bg-surface-3')}>
                  <span className="truncate">{name}</span><span className="font-mono text-[10.5px] text-faint">{used}/{nv}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {arm?.armature && groups.length > 0 && (
          <div className="mt-1 grid grid-cols-2 gap-1">
            <Btn onClick={() => { const g: Record<string, Float32Array> = {}; for (const [k, w] of groups) g[k] = w.slice(); normalizeGroups(g, arm.armature!.bones.map((b) => b.name)); setGroups(o.id, g, 'Normalize all'); }}>Normalize all</Btn>
            <Btn onClick={() => { const toArm = new Matrix4().copy(objectMatrix(arm)).invert().multiply(objectMatrix(o)); setGroups(o.id, { ...(o.groups ?? {}), ...autoWeights(o.mesh, arm.armature!, toArm) }, 'Automatic weights'); }}>Recompute auto</Btn>
          </div>
        )}
      </Panel>
      {mode === 'weight' && (
        <Panel title={bone ? `Weight brush · ${bone.name}` : 'Weight brush'}>
          {arm?.armature && (
            <Row label="Bone">
              <select value={activeBone ?? ''} data-testid="wp-bone" onChange={(e) => useStudio.setState({ activeBone: e.target.value })} className="max-w-[140px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
                {arm.armature.bones.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Row>
          )}
          <div className="grid grid-cols-4 gap-1">
            {(['add', 'subtract', 'draw', 'blur'] as const).map((t) => <Btn key={t} testid={`wp-tool-${t}`} active={wb.tool === t} onClick={() => setW({ tool: t })}>{t[0]!.toUpperCase() + t.slice(1)}</Btn>)}
          </div>
          <Slider label="Weight" value={wb.weight} min={0} max={1} onChange={(v) => setW({ weight: v })} />
          <Slider label="Radius (px)" value={wb.radius} min={2} max={300} step={1} onChange={(v) => setW({ radius: v })} />
          <Slider label="Strength" value={wb.strength} min={0.01} max={1} onChange={(v) => setW({ strength: v })} />
          <Row label="Mirror X"><input type="checkbox" checked={wb.symmetryX} onChange={(e) => setW({ symmetryX: e.target.checked })} /></Row>
          <Row label="Auto normalize"><input type="checkbox" checked={wb.normalize} onChange={(e) => setW({ normalize: e.target.checked })} /></Row>
          <p className="m-0 pt-1 text-[11px] text-muted">Blue = 0, red = 1. Click a bone to paint its group.</p>
        </Panel>
      )}
    </>
  );
}

export function RigPanel({ o }: { o: StudioObject }) {
  return o.kind === 'armature' ? <ArmaturePanel o={o} /> : <MeshRigPanel o={o} />;
}
