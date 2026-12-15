// Panels: text, metaballs, lattice, texture baking, Grease Pencil modifiers.
import { useEffect, useState, type ReactNode } from 'react';
import { Ico } from '../../ui/Ico';
import { ColorInput, NumberInput } from '../../ui/primitives';
import { Panel } from './Panels';
import { SurfaceWeights } from './SceneExtras';
import { bakeActive, BAKES, useBake, type BakeType } from '../bake';
import { convertToMesh, newElement, resetLattice, setLattice, setMeta, setText, textFonts } from '../generated';
import { GP_MODS } from '../gpMods';
import { isMesh, sid, updateMaterial, updateObject, useStudio } from '../store';
import type { GPModifier, MetaElement } from '../ext/types';
import type { StudioObject } from '../types';
import type { V3 } from '../mesh/poly';

const sel = 'max-w-[150px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]';
const Row = ({ label, children }: { label: string; children: ReactNode }) => <div className="flex items-center justify-between gap-2 py-[3px]"><span className="min-w-0 truncate text-[12.5px] text-ink">{label}</span><div className="flex shrink-0 items-center gap-1">{children}</div></div>;
const Num = ({ label, v, on, min, max, int, testid }: { label: string; v: number; on: (v: number) => void; min: number; max: number; int?: boolean; testid?: string }) => <Row label={label}><span className="w-[72px]" data-testid={testid}><NumberInput compact value={v} min={min} max={max} integer={int} label={label} onCommit={on} /></span></Row>;
const Vec = ({ v, on, min = -1e6 }: { v: V3; on: (v: V3) => void; min?: number }) => <div className="grid w-[190px] grid-cols-3 gap-1">{[0, 1, 2].map((i) => <NumberInput key={i} compact value={v[i]!} min={min} max={1e6} label={'XYZ'[i]!} onCommit={(x) => { const n = [...v] as V3; n[i] = x; on(n); }} />)}</div>;
const Btn = ({ children, onClick, disabled, testid }: { children: ReactNode; onClick: () => void; disabled?: boolean; testid?: string }) => <button type="button" data-testid={testid} disabled={disabled} onClick={onClick} className="rounded border border-line bg-surface-2 px-1.5 py-1 text-[11.5px] font-bold hover:bg-surface-3 disabled:opacity-40">{children}</button>;

function TextSection({ o }: { o: StudioObject }) {
  const t = o.text!;
  const [body, setBody] = useState(t.body);
  useEffect(() => setBody(t.body), [o.id, t.body]);
  return (
    <Panel title="Text">
      <textarea data-testid="text-body" aria-label="Text" dir="auto" rows={3} value={body} className="w-full rounded border border-line bg-surface-2 px-1.5 py-1 text-[13px]" onChange={(e) => { setBody(e.target.value); void setText(o.id, { body: e.target.value }); }} />
      <Row label="Font"><select data-testid="text-font" className={sel} value={t.font} onChange={(e) => void setText(o.id, { font: e.target.value })}>{textFonts().map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select></Row>
      <Num label="Letter height (mm)" v={t.size} min={0.5} max={1000} on={(size) => void setText(o.id, { size })} testid="text-size" />
      <Num label="Thickness (mm)" v={t.extrude} min={0.01} max={1000} on={(extrude) => void setText(o.id, { extrude })} />
      <Num label="Bevel (mm)" v={t.bevel} min={0} max={100} testid="text-bevel" on={(bevel) => void setText(o.id, { bevel })} />
      {t.bevel > 0 && <Num label="Bevel steps (1 = flat)" v={t.bevelSegments} min={1} max={6} int on={(bevelSegments) => void setText(o.id, { bevelSegments })} />}
      <Row label="Align"><select className={sel} value={t.align} onChange={(e) => void setText(o.id, { align: e.target.value as 'left' })}><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></select></Row>
      <Num label="Letter spacing (mm)" v={t.letterSpacing} min={-100} max={1000} on={(letterSpacing) => void setText(o.id, { letterSpacing })} />
      <Num label="Line spacing" v={t.lineSpacing} min={0.1} max={10} on={(lineSpacing) => void setText(o.id, { lineSpacing })} />
      <Num label="Curve detail" v={t.resolution} min={1} max={32} int on={(resolution) => void setText(o.id, { resolution })} />
      <Btn testid="to-mesh" onClick={() => convertToMesh(o.id)}>Convert to mesh</Btn>
    </Panel>
  );
}

function MetaSection({ o }: { o: StudioObject }) {
  const m = o.meta!;
  const put = (elements: MetaElement[]) => setMeta(o.id, { elements });
  const set = (id: string, p: Partial<MetaElement>) => put(m.elements.map((e) => (e.id === id ? { ...e, ...p } : e)));
  return (
    <Panel title={`Metaballs (${m.elements.length})`} right={<Btn testid="meta-add" onClick={() => put([...m.elements, { ...newElement('ball', [(m.elements[m.elements.length - 1]?.co[0] ?? 0) + 12, 0, 0]) }])}>+ Add</Btn>}>
      <Num label="Detail (mm)" v={m.resolution} min={0.05} max={50} on={(resolution) => setMeta(o.id, { resolution })} />
      <Row label="Melt with other metaballs"><input type="checkbox" data-testid="meta-merge" checked={m.merge !== false} onChange={(e) => setMeta(o.id, { merge: e.target.checked })} /></Row>
      <Num label="Threshold" v={m.threshold} min={0.05} max={1.9} on={(threshold) => setMeta(o.id, { threshold })} />
      {m.elements.map((e, i) => (
        <div key={e.id} className="mt-1 rounded border border-line p-1" data-testid="meta-element">
          <div className="flex items-center justify-between gap-1">
            <select className={sel} aria-label={`Shape ${i + 1}`} value={e.type} onChange={(x) => set(e.id, { type: x.target.value as 'ball' })}><option value="ball">Ball</option><option value="capsule">Capsule</option><option value="cube">Rounded cube</option><option value="ellipsoid">Ellipsoid</option></select>
            <label className="flex items-center gap-1 text-[11.5px]"><input type="checkbox" checked={!!e.negative} onChange={(x) => set(e.id, { negative: x.target.checked })} />Cuts away</label>
            <button type="button" title="Delete" disabled={m.elements.length < 2} className="text-muted hover:text-err disabled:opacity-30" onClick={() => put(m.elements.filter((x) => x !== e))}><Ico name="close" size={12} /></button>
          </div>
          <Vec v={e.co} on={(co) => set(e.id, { co })} />
          <Num label="Radius (mm)" v={e.radius} min={0.05} max={1000} on={(radius) => set(e.id, { radius })} />
          {e.type !== 'ball' && <Row label={e.type === 'capsule' ? 'Half length' : 'Half size'}><Vec v={e.size ?? [10, 10, 10]} min={0.01} on={(size) => set(e.id, { size })} /></Row>}
          <Num label="Pull" v={e.stiffness} min={0.1} max={10} on={(stiffness) => set(e.id, { stiffness })} />
        </div>
      ))}
      <div className="mt-1"><Btn testid="to-mesh" onClick={() => convertToMesh(o.id)}>Convert to mesh</Btn></div>
    </Panel>
  );
}

function LatticeSection({ o }: { o: StudioObject }) {
  const l = o.lattice!;
  return (
    <Panel title="Lattice">
      {(['u', 'v', 'w'] as const).map((k, i) => <Num key={k} label={`Points ${'XYZ'[i]}`} v={l[k]} min={2} max={8} int on={(x) => setLattice(o.id, { [k]: x })} testid={`lat-${k}`} />)}
      <Row label="Bends"><select className={sel} value={l.interp} onChange={(e) => setLattice(o.id, { interp: e.target.value as 'linear' })}><option value="bspline">Smoothly</option><option value="linear">In straight lines</option></select></Row>
      <Btn testid="lat-reset" onClick={() => resetLattice(o.id)}>Reset shape</Btn>
      <p className="m-0 pt-1 text-[11px] text-muted">Tab, then move the points. Other meshes can use it too: add a Lattice modifier to them. Changing the point count resets the shape.</p>
    </Panel>
  );
}

/** Top of the Data tab for objects made from settings. */
export function GeneratedSections({ o }: { o: StudioObject }) {
  return <>{o.text && <TextSection o={o} />}{o.meta && <MetaSection o={o} />}{o.lattice && <LatticeSection o={o} />}<SurfaceWeights o={o} /></>;
}

export function BakePanel({ o }: { o: StudioObject }) {
  const objects = useStudio((s) => s.doc.objects);
  const running = useBake((s) => s.running);
  const mat = useStudio((s) => s.doc.materials.find((m) => m.id === o.materials[0]));
  const textures = useStudio((s) => s.doc.textures);
  const [type, setType] = useState<BakeType>('ao');
  const [size, setSize] = useState(512);
  const [samples, setSamples] = useState(32);
  const [distance, setDistance] = useState(10);
  const [source, setSource] = useState('');
  const [bounces, setBounces] = useState(1);
  const [use, setUse] = useState(false);
  const b = BAKES[type];
  return (
    <Panel title="Bake to texture">
      <Row label="What"><select className={sel} data-testid="bake-type" value={type} onChange={(e) => { const t = e.target.value as BakeType; setType(t); setUse(t === 'normal'); setDistance(t === 'curvature' ? 5 : t === 'normal' ? 2 : 10); }}>{(Object.keys(BAKES) as BakeType[]).map((t) => <option key={t} value={t}>{BAKES[t].label}</option>)}</select></Row>
      <p className="m-0 pb-1 text-[11px] text-muted">{b.why}</p>
      {type === 'normal' && <Row label="Finer mesh"><select className={sel} data-testid="bake-source" value={source} onChange={(e) => setSource(e.target.value)}><option value="">(choose)</option>{objects.filter((x) => x.id !== o.id && isMesh(x) && x.mesh.fv.length).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Row>}
      <Row label="Image size"><select className={sel} data-testid="bake-size" value={size} onChange={(e) => setSize(+e.target.value)}>{[128, 256, 512, 1024, 2048].map((x) => <option key={x} value={x}>{x} × {x}</option>)}</select></Row>
      {b.samples && <Num label="Quality (rays)" v={samples} min={1} max={1024} int on={setSamples} />}
      {type === 'light' && <Num label="Light bounces" v={bounces} min={0} max={8} int testid="bake-bounces" on={setBounces} />}
      {b.distance && !(type === 'light' && bounces > 0) && <Num label={b.distance} v={distance} min={0.001} max={1e5} on={setDistance} />}
      {(b.base || type === 'normal') && <Row label={type === 'normal' ? 'Use as normal map' : 'Use as base colour'}><input type="checkbox" data-testid="bake-use" checked={use} onChange={(e) => setUse(e.target.checked)} /></Row>}
      {running ? <div className="flex items-center gap-2"><progress className="flex-1" max={1} value={running.done} /><Btn onClick={() => useBake.setState({ cancel: true })}>Stop</Btn></div>
        : <Btn testid="bake-run" onClick={() => void bakeActive({ type, size, samples, distance, source, bounces }, use && (!!b.base || type === 'normal'))}>Bake</Btn>}
      {mat && !mat.nodes && <Row label="Normal map"><select className={sel} data-testid="mat-normal" value={mat.normalMap ?? ''} onChange={(e) => updateMaterial(mat.id, { normalMap: e.target.value || undefined })}><option value="">None</option>{(textures ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Row>}
      <p className="m-0 pt-1 text-[11px] text-muted">Needs a UV map. Images are in the Paint and UV tabs, where they can be saved.</p>
    </Panel>
  );
}

export function GPModifiers({ o }: { o: StudioObject }) {
  const mods = o.gpModifiers ?? [];
  const put = (m: GPModifier[]) => updateObject(o.id, { gpModifiers: m }, 'Stroke modifiers');
  const set = (id: string, p: Partial<GPModifier>) => put(mods.map((m) => (m.id === id ? { ...m, ...p } : m)));
  const move = (i: number, d: number) => { const n = [...mods], j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j]!, n[i]!]; put(n); };
  return (
    <Panel title="Stroke modifiers" icon="wrench" right={
      <select className="rounded border border-accent bg-accent px-1 py-0.5 text-[12px] font-bold text-white" data-testid="gp-add-mod" value="" onChange={(e) => { const t = e.target.value as GPModifier['type']; if (GP_MODS[t]) put([...mods, { id: sid('gm'), type: t, show: true, factor: GP_MODS[t].def, ...(t === 'tint' ? { color: '#e5383b' } : {}), ...(t === 'offset' ? { offset: [0, 0, 5] as V3 } : {}), ...(GP_MODS[t].repeat ? { repeat: 1 } : {}) }]); }}>
        <option value="">+ Add</option>
        {(Object.keys(GP_MODS) as Array<GPModifier['type']>).map((t) => <option key={t} value={t}>{GP_MODS[t].label}</option>)}
      </select>
    }>
      {!mods.length && <p className="m-0 text-[12px] text-muted">They change how the drawing looks. The strokes themselves stay as drawn.</p>}
      {mods.map((m, i) => (
        <div key={m.id} className="mt-1 rounded border border-line p-1" data-testid={`gpmod-${m.type}`}>
          <div className="flex items-center gap-1 text-[12.5px] font-bold">
            <input type="checkbox" aria-label="Show" checked={m.show} onChange={(e) => set(m.id, { show: e.target.checked })} /><span className="flex-1">{GP_MODS[m.type].label}</span>
            <button type="button" title="Move up" className="text-muted" onClick={() => move(i, -1)}><Ico name="up" size={12} /></button>
            <button type="button" title="Move down" className="text-muted" onClick={() => move(i, 1)}><Ico name="down" size={12} /></button>
            <button type="button" title="Remove" className="text-muted hover:text-err" onClick={() => put(mods.filter((x) => x !== m))}><Ico name="close" size={12} /></button>
          </div>
          {GP_MODS[m.type].factor && <Num label={GP_MODS[m.type].factor} v={m.factor} min={GP_MODS[m.type].min} max={GP_MODS[m.type].max} on={(factor) => set(m.id, { factor })} />}
          {GP_MODS[m.type].repeat && <Num label="Repeat" v={m.repeat ?? 1} min={1} max={6} int on={(repeat) => set(m.id, { repeat })} />}
          {m.type === 'noise' && <Num label="Seed" v={m.seed ?? 0} min={0} max={9999} int on={(seed) => set(m.id, { seed })} />}
          {m.type === 'tint' && <Row label="Colour"><ColorInput value={m.color ?? '#e5383b'} onChange={(color) => set(m.id, { color })} label="Tint" /></Row>}
          {m.type === 'offset' && <Vec v={m.offset ?? [0, 0, 0]} on={(offset) => set(m.id, { offset })} />}
        </div>
      ))}
    </Panel>
  );
}
