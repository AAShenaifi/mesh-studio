import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { GeoModifierPanel } from '../geonodes/GeoPanels';
import { Ico } from '../../ui/Ico';
import { ColorInput, NumberInput, SwitchInput } from '../../ui/primitives';
import { MODIFIERS, meshStats, type ModType, type Modifier, type ParamDef } from '../mesh/modifiers';
import { nFaces, type V3 } from '../mesh/poly';
import { selFaces } from '../mesh/select';
import {
  addModifier, moveModifier, newMaterial, removeModifier, updateMaterial, updateModifier, updateObject, useStudio, withObject, fail,
} from '../store';
import { evaluatedMesh } from '../eval';
import { OPERATORS, setBrush, sculptActions, type Operator } from '../operators';
import { maskHandlers } from '../operators';
import { clearMask, invertMask } from '../sculpt';
import { sculptRef } from './Scene';
import { CameraPanel, LightPanel } from './ScenePanels';
import type { BrushType, StudioObject } from '../types';
import { MultiresControls } from './RigExtrasPanels';
import { ImagePanel } from './SceneExtras';

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');

// Header icons by the panel title's first words (titles can carry counts or names after them).
const PANEL_ICONS: Array<[string, string]> = [
  ['Armature', 'bone'], ['Bone', 'bone'], ['Pose', 'bone'], ['Weight brush', 'brush'], ['Vertex groups', 'vertex'],
  ['Brush', 'brush'], ['Paint brush', 'brush'], ['Cache', 'save'], ['Camera', 'camera'], ['Detail', 'subdiv'],
  ['Drivers', 'variables'], ['Empty', 'origin'], ['Export', 'export'], ['Frames', 'play'], ['Grease pencil', 'sketch'],
  ['Layers', 'layers'], ['Layout', 'arrange'], ['Light', 'light'], ['Mesh', 'mesh'], ['Multires', 'subdiv'],
  ['Object constraints', 'link'], ['Output', 'output'], ['Physics', 'sim'], ['Scene physics', 'sim'], ['Render', 'render'],
  ['Result', 'image'], ['Retopology', 'mesh'], ['Seams', 'scissors'], ['Shading', 'material'], ['Shape keys', 'key'],
  ['Surface', 'material'], ['Symmetry', 'symmetric'], ['Textures', 'image'], ['Transform', 'move'], ['Unwrap', 'parts'],
  ['World', 'globe'], ['Curve', 'arc'], ['Scene', 'scene'],
];
const panelIcon = (title: string) => PANEL_ICONS.find(([t]) => title === t || title.startsWith(`${t} `))?.[1];

export function Panel({ title, children, right, icon }: { title: string; children: ReactNode; right?: ReactNode; icon?: string }) {
  const glyph = icon ?? panelIcon(title);
  return (
    <section className="border-b border-line px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="m-0 flex min-w-0 items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.8px] text-muted">
          {glyph && <Ico name={glyph} size={15} className="shrink-0 text-accent-hi" />}
          <span className="truncate">{title}</span>
        </h3>
        {right}
      </div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 py-[3px]">
      <span className="min-w-0 truncate text-[12.5px] text-ink">{label}</span>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}

function Vec({ value, onCommit, deg, step }: { value: V3; onCommit: (v: V3) => void; deg?: boolean; step?: number }) {
  void step;
  const f = (x: number) => (deg ? (x * 180) / Math.PI : x);
  const b = (x: number) => (deg ? (x * Math.PI) / 180 : x);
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

// ---------------------------------------------------------------- outliner

export function Outliner() {
  const objects = useStudio((s) => s.doc.objects);
  const selected = useStudio((s) => s.selected);
  const active = useStudio((s) => s.active);
  const mode = useStudio((s) => s.mode);
  const [renaming, setRenaming] = useState<string | null>(null);
  return (
    <Panel title={`Scene (${objects.length})`}>
      <ul className="m-0 max-h-[220px] list-none overflow-y-auto p-0" data-testid="studio-outliner">
        {objects.map((o) => (
          <li
            key={o.id}
            className={cx('flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-[3px] text-[12.5px]', selected.includes(o.id) ? 'bg-accent/30' : 'hover:bg-surface-3', o.id === active && 'font-bold')}
            onClick={(e) => {
              if (mode !== 'object') return;
              const s = useStudio.getState();
              if (e.shiftKey || e.ctrlKey) useStudio.setState({ selected: s.selected.includes(o.id) ? s.selected.filter((x) => x !== o.id) : [...s.selected, o.id], active: o.id });
              else useStudio.setState({ selected: [o.id], active: o.id });
            }}
            onDoubleClick={() => setRenaming(o.id)}
          >
            <Ico name={o.kind === 'light' ? 'light' : o.kind === 'camera' ? 'camera' : o.kind === 'empty' ? 'origin' : o.kind === 'armature' ? 'bone' : 'cube'} size={15} className="shrink-0 text-muted" />
            {renaming === o.id ? (
              <input
                autoFocus
                defaultValue={o.name}
                className="min-w-0 flex-1 rounded border border-line bg-surface-2 px-1 text-[12px]"
                onBlur={(e) => { updateObject(o.id, { name: e.target.value || o.name }, 'Rename'); setRenaming(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null); }}
              />
            ) : (
              <span className="min-w-0 flex-1 truncate">{o.name}</span>
            )}
            {o.modifiers.length > 0 && <span className="text-[10px] text-accent-hi" title="Has modifiers"><Ico name="wrench" size={11} className="inline" /> {o.modifiers.length}</span>}
            <button type="button" title={o.visible ? 'Hide' : 'Show'} className="px-1 text-[12px] text-muted hover:text-ink" onClick={(e) => { e.stopPropagation(); updateObject(o.id, { visible: !o.visible }, 'Visibility'); }}>
              <Ico name={o.visible ? 'eye' : 'eyeoff'} size={15} />
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

// ---------------------------------------------------------------- object properties

export function ObjectPanel({ o }: { o: StudioObject }) {
  if ((o.kind ?? 'mesh') !== 'mesh') {
    return (
      <>
        <Panel title="Transform">
          <Row label="Location"><Vec value={o.position} onCommit={(v) => updateObject(o.id, { position: v }, 'Location')} /></Row>
          <Row label="Rotation °"><Vec deg value={o.rotation} onCommit={(v) => updateObject(o.id, { rotation: v }, 'Rotation')} /></Row>
        </Panel>
        {o.kind === 'image' && o.image && <ImagePanel o={o} />}
        {o.kind === 'light' && <LightPanel o={o} />}
        {o.kind === 'camera' && <CameraPanel o={o} />}
        {o.kind === 'empty' && <Panel title="Empty"><p className="m-0 text-[12px] text-muted">A helper point: use it as a camera target (Track To) or a pivot.</p></Panel>}
      </>
    );
  }
  return <MeshObjectPanel o={o} />;
}

function MeshObjectPanel({ o }: { o: StudioObject }) {
  const mesh = o.mesh;
  const stats = useMemo(() => meshStats(mesh), [mesh]);
  const [evalStats, setEvalStats] = useState<string>('');
  useEffect(() => {
    let alive = true;
    if (!o.modifiers.some((m) => m.show)) { setEvalStats(''); return; }
    evaluatedMesh(o).then((m) => alive && setEvalStats(`${nFaces(m).toLocaleString()} faces with modifiers`)).catch(() => {});
    return () => { alive = false; };
  }, [o]);
  return (
    <>
      <Panel title="Transform">
        <Row label="Location"><Vec value={o.position} onCommit={(v) => updateObject(o.id, { position: v }, 'Location')} /></Row>
        <Row label="Rotation °"><Vec deg value={o.rotation} onCommit={(v) => updateObject(o.id, { rotation: v }, 'Rotation')} /></Row>
        <Row label="Scale"><Vec value={o.scale} onCommit={(v) => updateObject(o.id, { scale: v }, 'Scale')} /></Row>
      </Panel>
      <Panel title="Shading">
        <Row label="Smooth shading"><SwitchInput checked={o.smooth} onChange={(v) => updateObject(o.id, { smooth: v }, 'Shading')} label="Smooth shading" /></Row>
        {o.smooth && (
          <Row label="Auto smooth (angle °, 0 = off)">
            <NumberInput compact value={o.autoSmooth} min={0} max={180} label="Auto smooth" onCommit={(v) => updateObject(o.id, { autoSmooth: v }, 'Auto smooth')} />
          </Row>
        )}
        <Row label="Display">
          <select value={o.display ?? 'solid'} onChange={(e) => updateObject(o.id, { display: e.target.value as StudioObject['display'] }, 'Display')} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
            <option value="solid">Solid</option>
            <option value="wire">Wire</option>
          </select>
        </Row>
        <Row label="Hide in renders / exports"><SwitchInput checked={!!o.renderHide} onChange={(v) => updateObject(o.id, { renderHide: v }, 'Render visibility')} /></Row>
      </Panel>
      <Panel title="Mesh">
        <p className="m-0 font-mono text-[11.5px] leading-relaxed text-muted" data-testid="studio-stats">
          {stats.verts.toLocaleString()} verts · {stats.edges.toLocaleString()} edges · {stats.faces.toLocaleString()} faces · {stats.tris.toLocaleString()} tris
          {evalStats && <><br />{evalStats}</>}
        </p>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- modifiers

function ParamField({ def, value, onChange, objects, selfId }: { def: ParamDef; value: number | string | boolean; onChange: (v: number | string | boolean) => void; objects: StudioObject[]; selfId: string }) {
  if (def.kind === 'bool') return <Row label={def.label}><SwitchInput checked={!!value} onChange={onChange} label={def.label} /></Row>;
  if (def.kind === 'select')
    return (
      <Row label={def.label}>
        <select value={String(value)} onChange={(e) => onChange(e.target.value)} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
          {def.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Row>
    );
  if (def.kind === 'object')
    return (
      <Row label={def.label}>
        <select value={String(value)} onChange={(e) => onChange(e.target.value)} className="max-w-[140px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
          <option value="">(none)</option>
          {objects.filter((x) => x.id !== selfId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </Row>
    );
  return (
    <Row label={`${def.label}${def.unit ? ` (${def.unit})` : ''}`}>
      <span className="w-[78px]"><NumberInput compact value={Number(value)} min={def.min ?? -1e7} max={def.max ?? 1e7} integer={def.step === 1} label={def.label} onCommit={onChange} /></span>
    </Row>
  );
}

async function applyModifier(o: StudioObject, m: Modifier) {
  // bakes this modifier and every one above it into the mesh
  const idx = o.modifiers.indexOf(m);
  const upto = o.modifiers.slice(0, idx + 1).map((x) => ({ ...x, show: true }));
  try {
    const mesh = await evaluatedMesh({ ...o, modifiers: upto }, useStudio.getState().doc);
    const s = useStudio.getState();
    s.commit(`Apply ${m.name}`, { doc: withObject(s.doc, o.id, { mesh, modifiers: o.modifiers.slice(idx + 1) }) });
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}

export function ModifierPanel({ o }: { o: StudioObject }) {
  const objects = useStudio((s) => s.doc.objects);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const groups = ['Generate', 'Deform', 'Clean'] as const;
  return (
    <Panel
      title="Modifiers"
      right={
        <select
          value=""
          data-testid="add-modifier"
          onChange={(e) => { if (e.target.value) addModifier(e.target.value as ModType); }}
          className="rounded border border-accent bg-accent px-1.5 py-0.5 text-[12px] font-bold text-white"
        >
          <option value="">+ Add modifier</option>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {(Object.keys(MODIFIERS) as ModType[]).filter((t) => MODIFIERS[t].group === g).map((t) => <option key={t} value={t}>{MODIFIERS[t].label}</option>)}
            </optgroup>
          ))}
        </select>
      }
    >
      {!o.modifiers.length && <p className="m-0 text-[12px] text-muted">No modifiers. They change the shape without touching the mesh until you apply them.</p>}
      <div className="flex flex-col gap-2">
        {o.modifiers.map((m, i) => {
          const isOpen = open[m.id] ?? true;
          return (
            <div key={m.id} className="rounded-md border border-line bg-surface-2" data-testid={`modifier-${m.type}`}>
              <div className="flex items-center gap-1 px-2 py-1">
                <button type="button" className="text-[11px] text-muted" aria-label={isOpen ? 'Collapse modifier' : 'Expand modifier'} aria-expanded={isOpen} onClick={() => setOpen({ ...open, [m.id]: !isOpen })}>{isOpen ? '▾' : '▸'}</button>
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-bold">{m.name}</span>
                <button type="button" title={m.show ? 'Hide in viewport' : 'Show in viewport'} className={cx('rounded px-1 text-[12px]', m.show ? 'text-ink' : 'text-muted')} onClick={() => updateModifier(o.id, m.id, { show: !m.show })}>{m.show ? '🖥' : '▢'}</button>
                <button type="button" title="Move up" disabled={i === 0} className="px-0.5 text-[12px] text-muted disabled:opacity-30" onClick={() => moveModifier(o.id, m.id, -1)}><Ico name="up" size={14} /></button>
                <button type="button" title="Move down" disabled={i === o.modifiers.length - 1} className="px-0.5 text-[12px] text-muted disabled:opacity-30" onClick={() => moveModifier(o.id, m.id, 1)}><Ico name="down" size={14} /></button>
                <button type="button" title="Apply (bake into the mesh)" className="rounded px-1 text-[11px] font-bold text-accent-hi hover:bg-surface-3" onClick={() => void applyModifier(o, m)}>Apply</button>
                <button type="button" title="Remove" className="px-1 text-[12px] text-muted hover:text-err" onClick={() => removeModifier(o.id, m.id)}><Ico name="close" size={14} /></button>
              </div>
              {isOpen && (
                <div className="border-t border-line px-2 py-1">
                  {MODIFIERS[m.type].params.map((p) => (
                    <ParamField key={p.key} def={p} value={m.params[p.key] ?? p.def} objects={objects} selfId={o.id} onChange={(v) => updateModifier(o.id, m.id, { params: { [p.key]: v } })} />
                  ))}
                  {MODIFIERS[m.type].async && <p className="m-0 pt-1 text-[11px] text-muted">Runs in the background; the view updates when it is done.</p>}
                  {m.type === 'multires' && <MultiresControls o={o} />}
                  {m.type === 'geonodes' && <GeoModifierPanel o={o} m={m} />}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- materials

export function MaterialPanel({ o }: { o: StudioObject }) {
  const mats = useStudio((s) => s.doc.materials);
  const mode = useStudio((s) => s.mode);
  const [slot, setSlot] = useState(0);
  const mid = o.materials[slot] ?? o.materials[0];
  const m = mats.find((x) => x.id === mid);
  const assign = () => {
    const s = useStudio.getState();
    const f = selFaces(o.mesh, s.sel, s.selectMode);
    if (!f.size) return fail('Select faces in Edit mode first.');
    const fm = new Uint16Array(nFaces(o.mesh));
    if (o.mesh.fm) fm.set(o.mesh.fm);
    for (const x of f) fm[x] = slot;
    s.commit('Assign material', { doc: withObject(s.doc, o.id, { mesh: { ...o.mesh, fm } }) });
  };
  const setSlotMaterial = (id: string) => {
    const list = [...o.materials];
    list[slot] = id;
    updateObject(o.id, { materials: list }, 'Material');
  };
  return (
    <>
      <Panel
        title="Material slots"
        right={<button type="button" className="text-[12px] font-bold text-accent-hi" onClick={() => { updateObject(o.id, { materials: [...o.materials, o.materials[0] ?? mats[0]?.id ?? ''] }, 'Add slot'); setSlot(o.materials.length); }}>+ Slot</button>}
      >
        <ul className="m-0 list-none p-0">
          {o.materials.map((id, i) => {
            const mm = mats.find((x) => x.id === id);
            return (
              <li key={i} data-testid={`slot-${i}`} onClick={() => setSlot(i)} className={cx('flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[12.5px]', i === slot ? 'bg-accent/30' : 'hover:bg-surface-3')}>
                <span className="h-3.5 w-3.5 rounded-full border border-line" style={{ background: mm?.color }} />
                <span className="flex-1 truncate">{mm?.name ?? '(empty)'}</span>
                {o.materials.length > 1 && <button type="button" className="text-[11px] text-muted hover:text-err" aria-label="Remove material slot" onClick={(e) => { e.stopPropagation(); updateObject(o.id, { materials: o.materials.filter((_, k) => k !== i) }, 'Remove slot'); setSlot(0); }}><Ico name="close" size={12} /></button>}
              </li>
            );
          })}
        </ul>
        {mode === 'edit' && o.materials.length > 1 && <button type="button" className="mt-1 w-full rounded border border-line bg-surface-2 py-1 text-[12px] font-bold hover:bg-surface-3" onClick={assign}>Assign to selected faces</button>}
        <Row label="Material">
          <select value={mid} onChange={(e) => {
            if (e.target.value === '__new') {
              const nm = newMaterial(`Material.${String(mats.length).padStart(3, '0')}`, '#8f7bb0');
              const s = useStudio.getState();
              s.commit('New material', { doc: { ...s.doc, materials: [...s.doc.materials, nm] } });
              setSlotMaterial(nm.id);
            } else setSlotMaterial(e.target.value);
          }} className="max-w-[150px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
            {mats.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            <option value="__new">+ New material</option>
          </select>
        </Row>
      </Panel>
      {m && (
        <Panel title="Surface (Principled)">
          <Row label="Name"><input value={m.name} onChange={(e) => updateMaterial(m.id, { name: e.target.value })} className="w-[140px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]" /></Row>
          <Row label="Base colour"><ColorInput value={m.color} onChange={(v) => updateMaterial(m.id, { color: v })} /></Row>
          {([['metalness', 'Metallic'], ['roughness', 'Roughness'], ['transmission', 'Transmission (glass)'], ['opacity', 'Opacity'], ['clearcoat', 'Clearcoat']] as const).map(([k, l]) => (
            <Row key={k} label={l}>
              <input type="range" min={0} max={1} step={0.01} value={m[k]} onChange={(e) => updateMaterial(m.id, { [k]: +e.target.value })} className="w-[110px]" />
              <span className="w-8 text-right font-mono text-[11px] text-muted">{m[k].toFixed(2)}</span>
            </Row>
          ))}
          <Row label="IOR"><span className="w-[70px]"><NumberInput compact value={m.ior} min={1} max={3} label="IOR" onCommit={(v) => updateMaterial(m.id, { ior: v })} /></span></Row>
          <Row label="Emission colour"><ColorInput value={m.emissive} onChange={(v) => updateMaterial(m.id, { emissive: v })} /></Row>
          <Row label="Emission strength"><span className="w-[70px]"><NumberInput compact value={m.emissiveStrength} min={0} max={100} label="Emission" onCommit={(v) => updateMaterial(m.id, { emissiveStrength: v })} /></span></Row>
          <p className="m-0 pt-1 text-[11px] text-muted">Switch the viewport to Material preview (Z) to see metal, glass and emission.</p>
        </Panel>
      )}
    </>
  );
}

// ---------------------------------------------------------------- sculpt brush

const BRUSHES: Array<[BrushType, string]> = [
  ['draw', 'Draw'], ['clay', 'Clay'], ['inflate', 'Inflate'], ['blob', 'Blob'], ['crease', 'Crease'], ['smooth', 'Smooth'],
  ['flatten', 'Flatten'], ['fill', 'Fill'], ['scrape', 'Scrape'], ['pinch', 'Pinch'], ['grab', 'Grab'], ['layer', 'Layer'], ['mask', 'Mask'],
];

export function BrushPanel() {
  const brush = useStudio((s) => s.brush);
  const set = (p: Partial<typeof brush>) => useStudio.setState((s) => ({ brush: { ...s.brush, ...p } }));
  return (
    <>
      <Panel title="Brush">
        <div className="grid grid-cols-4 gap-1" data-testid="brush-grid">
          {BRUSHES.map(([t, l]) => (
            <button key={t} type="button" title={l} data-testid={`brush-${t}`} onClick={() => setBrush(t)} className={cx('flex flex-col items-center gap-0.5 rounded border py-1 text-[10.5px] font-bold', brush.type === t ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-muted hover:text-ink')}>
              <Ico name={`sc-${t}`} size={18} />{l}
            </button>
          ))}
        </div>
        <Row label="Radius (px) — F">
          <input type="range" min={4} max={400} value={brush.radius} onChange={(e) => set({ radius: +e.target.value })} className="w-[110px]" />
          <span className="w-8 text-right font-mono text-[11px]">{Math.round(brush.radius)}</span>
        </Row>
        <Row label="Strength — Shift+F">
          <input type="range" min={0.01} max={1} step={0.01} value={brush.strength} onChange={(e) => set({ strength: +e.target.value })} className="w-[110px]" />
          <span className="w-8 text-right font-mono text-[11px]">{brush.strength.toFixed(2)}</span>
        </Row>
        <Row label="Subtract (or hold Ctrl)"><SwitchInput checked={brush.invert} onChange={(v) => set({ invert: v })} /></Row>
        <Row label="Falloff">
          <select value={brush.falloff} onChange={(e) => set({ falloff: e.target.value as typeof brush.falloff })} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
            <option value="smooth">Smooth</option><option value="sphere">Sphere</option><option value="sharp">Sharp</option><option value="linear">Linear</option><option value="constant">Constant</option>
          </select>
        </Row>
        <Row label="Spacing"><input type="range" min={0.03} max={1} step={0.01} value={brush.spacing} onChange={(e) => set({ spacing: +e.target.value })} className="w-[110px]" /></Row>
        {brush.type === 'layer' && <Row label="Layer height (mm)"><span className="w-[70px]"><NumberInput compact value={brush.layerHeight} min={0.01} max={100} label="Layer height" onCommit={(v) => set({ layerHeight: v })} /></span></Row>}
        <Row label="Front faces only"><SwitchInput checked={brush.frontOnly} onChange={(v) => set({ frontOnly: v })} /></Row>
      </Panel>
      <Panel title="Symmetry">
        <div className="flex gap-1">
          {(['x', 'y', 'z'] as const).map((a) => (
            <button key={a} type="button" onClick={() => set({ symmetry: { ...brush.symmetry, [a]: !brush.symmetry[a] } })} className={cx('flex-1 rounded border py-1 text-[12px] font-bold', brush.symmetry[a] ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-muted')}>{a.toUpperCase()}</button>
          ))}
        </div>
      </Panel>
      <Panel title="Detail">
        <div className="grid grid-cols-2 gap-1">
          <button type="button" className="rounded border border-line bg-surface-2 py-1 text-[12px] font-bold hover:bg-surface-3" onClick={sculptActions.subdivide} title="Catmull-Clark: 4× the faces, smoother">Subdivide</button>
          <button type="button" className="rounded border border-line bg-surface-2 py-1 text-[12px] font-bold hover:bg-surface-3" onClick={sculptActions.remesh} title="Even triangles all over (Ctrl+R)">Voxel remesh</button>
          <button type="button" className="rounded border border-line bg-surface-2 py-1 text-[12px] font-bold hover:bg-surface-3" onClick={() => maskHandlers.action?.('clear')}>Clear mask</button>
          <button type="button" className="rounded border border-line bg-surface-2 py-1 text-[12px] font-bold hover:bg-surface-3" onClick={() => maskHandlers.action?.('invert')}>Invert mask</button>
        </div>
        <p className="m-0 pt-1.5 text-[11px] leading-snug text-muted">Hold Shift to smooth, Ctrl to subtract. Drag on empty space to orbit. Sculpting needs many vertices: subdivide or remesh first.</p>
      </Panel>
    </>
  );
}

maskHandlers.action = (a) => {
  const s = sculptRef.session;
  if (!s) return;
  if (a === 'clear') clearMask(s, 0);
  else if (a === 'fill') clearMask(s, 1);
  else invertMask(s);
};

// ---------------------------------------------------------------- adjust last operation (F9)

export function AdjustPanel() {
  const lo = useStudio((s) => s.lastOp);
  const [open, setOpen] = useState(true);
  if (!lo || !lo.params.length) return null;
  return (
    <div className="pointer-events-auto absolute bottom-3 left-3 z-20 w-[250px] rounded-lg border border-line-strong bg-surface/95 shadow-xl backdrop-blur" data-testid="adjust-panel">
      <button type="button" className="flex w-full items-center gap-1 px-2.5 py-1.5 text-left text-[12.5px] font-bold" onClick={() => setOpen(!open)}>
        <span className="text-muted">{open ? '▾' : '▸'}</span>{lo.label}
      </button>
      {open && (
        <div className="border-t border-line px-2.5 py-1.5">
          {lo.params.map((p) => (
            <Row key={p.key} label={p.label}>
              {p.kind === 'bool' ? (
                <SwitchInput checked={!!lo.values[p.key]} onChange={(v) => lo.run({ ...lo.values, [p.key]: v })} />
              ) : p.kind === 'select' ? (
                <select value={String(lo.values[p.key])} onChange={(e) => lo.run({ ...lo.values, [p.key]: e.target.value })} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
                  {p.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              ) : (
                <span className="w-[86px]"><NumberInput compact value={Number(lo.values[p.key])} min={p.min ?? -1e7} max={p.max ?? 1e7} integer={p.step === 1} label={p.label} onCommit={(v) => lo.run({ ...lo.values, [p.key]: v })} /></span>
              )}
            </Row>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- F3 search / context menu

export function CommandPalette() {
  const open = useStudio((s) => s.paletteOpen);
  const mode = useStudio((s) => s.mode);
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const list = useMemo(() => {
    const seen = new Set<string>();
    return OPERATORS.filter((o) => o.modes.includes(mode) && o.label.toLowerCase().includes(q.toLowerCase()) && !seen.has(o.label + o.menu) && seen.add(o.label + o.menu));
  }, [q, mode]);
  useEffect(() => { setI(0); }, [q]);
  if (!open) return null;
  const close = () => { useStudio.setState({ paletteOpen: false }); setQ(''); };
  const run = (o: Operator) => { close(); setTimeout(o.run, 0); };
  return (
    <div className="absolute inset-0 z-40 flex items-start justify-center bg-black/30 pt-24" onMouseDown={close}>
      <div className="w-[420px] rounded-lg border border-line-strong bg-surface shadow-2xl" onMouseDown={(e) => e.stopPropagation()} data-testid="command-palette">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search commands…"
          className="w-full rounded-t-lg border-b border-line bg-surface-2 px-3 py-2 text-[13px] outline-none"
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            if (e.key === 'ArrowDown') { setI(Math.min(list.length - 1, i + 1)); e.preventDefault(); }
            if (e.key === 'ArrowUp') { setI(Math.max(0, i - 1)); e.preventDefault(); }
            if (e.key === 'Enter' && list[i]) run(list[i]!);
            e.stopPropagation();
          }}
        />
        <ul className="m-0 max-h-[360px] list-none overflow-y-auto p-1">
          {list.map((o, k) => (
            <li key={o.id} onMouseEnter={() => setI(k)} onClick={() => run(o)} className={cx('flex cursor-pointer items-center justify-between rounded px-2 py-1 text-[12.5px]', k === i ? 'bg-accent text-white' : '')}>
              <span>{o.label} <span className="text-[11px] opacity-60">· {o.menu}</span></span>
              {o.key && <span className="font-mono text-[11px] opacity-70">{o.key}</span>}
            </li>
          ))}
          {!list.length && <li className="px-2 py-1 text-[12px] text-muted">No match</li>}
        </ul>
      </div>
    </div>
  );
}

export function PopupMenu({ x, y, items, onClose }: { x: number; y: number; items: Operator[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    setTimeout(() => window.addEventListener('mousedown', h), 0);
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('mousedown', h); window.removeEventListener('keydown', k); };
  }, [onClose]);
  const left = Math.min(x, window.innerWidth - 250);
  const top = Math.min(y, window.innerHeight - Math.min(480, items.length * 26 + 16));
  return (
    <div ref={ref} className="fixed z-50 max-h-[480px] w-[240px] overflow-y-auto rounded-lg border border-line-strong bg-surface p-1 shadow-2xl" style={{ left, top }} data-testid="popup-menu">
      {items.map((o) => (
        <button key={o.id} type="button" onClick={() => { onClose(); setTimeout(o.run, 0); }} className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-[12.5px] hover:bg-accent hover:text-white">
          <span>{o.label}</span>
          {o.key && <span className="font-mono text-[10.5px] opacity-60">{o.key}</span>}
        </button>
      ))}
    </div>
  );
}

