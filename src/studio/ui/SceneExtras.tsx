// Panels and viewport drawing for collections, markers, reference images, motion paths, rig extras and spline weights.
import { useEffect, useMemo, useRef, useState } from 'react';
import { BufferGeometry, DoubleSide, Float32BufferAttribute, type Mesh, type Texture } from 'three';
import { Ico } from '../../ui/Ico';
import { ColorInput, NumberInput } from '../../ui/primitives';
import { addCollection, addInstance, clearMotionPaths, loadIes, moveToCollection, removeCollection, removeMarker, setCollection, setMarker, showMotionPaths, useMotion } from '../extras';
import { setIk } from '../rigPresets';
import { setBone, updateArmature } from '../rigActions';
import { objectMatrix, sid, timelineOf, updateModifier, updateObject, useStudio } from '../store';
import { setFrame } from '../anim';
import { view } from '../viewCtx';
import { imageTexture } from '../imageTexture';
import type { StudioObject } from '../types';
import { Panel } from './Panels';

const sel = 'max-w-[150px] rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]';
const Row = ({ label, children }: { label: string; children: React.ReactNode }) => <div className="flex items-center justify-between gap-2 py-[3px]"><span className="min-w-0 truncate text-[12.5px] text-ink">{label}</span><div className="flex shrink-0 items-center gap-1">{children}</div></div>;
const Num = ({ label, v, on, min, max, int, testid }: { label: string; v: number; on: (v: number) => void; min: number; max: number; int?: boolean; testid?: string }) => <Row label={label}><span className="w-[72px]" data-testid={testid}><NumberInput compact value={v} min={min} max={max} integer={int} label={label} onCommit={on} /></span></Row>;
const Btn = ({ children, onClick, disabled, testid, title }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; testid?: string; title?: string }) => <button type="button" title={title} data-testid={testid} disabled={disabled} onClick={onClick} className="rounded border border-line bg-surface-2 px-1.5 py-1 text-[11.5px] font-bold hover:bg-surface-3 disabled:opacity-40">{children}</button>;

// ---------------------------------------------------------------- collections

export function CollectionsPanel() {
  const cols = useStudio((s) => s.doc.collections);
  const objects = useStudio((s) => s.doc.objects);
  const selected = useStudio((s) => s.selected);
  const [open, setOpen] = useState(false);
  const list = cols ?? [];
  return (
    <section className="border-b border-line px-3 py-1.5" data-testid="collections">
      <div className="flex items-center justify-between">
        <button type="button" data-testid="collections-open" aria-expanded={open} className="text-[11px] font-bold uppercase tracking-[0.8px] text-muted" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} Collections ({list.length})</button>
        <Btn testid="col-add" title="New collection with the selected objects" onClick={() => { addCollection(); setOpen(true); }}>+ Group selected</Btn>
      </div>
      {open && list.map((c) => {
        const n = objects.filter((o) => o.collections?.includes(c.id)).length;
        return (
          <div key={c.id} className="flex items-center gap-1 py-[2px] text-[12px]" data-testid="collection">
            <button type="button" title={c.hidden ? 'Show' : 'Hide'} aria-label={`${c.hidden ? 'Show' : 'Hide'} ${c.name}`} className="text-muted hover:text-ink" onClick={() => setCollection(c.id, { hidden: !c.hidden })}><Ico name={c.hidden ? 'eyeoff' : 'eye'} size={14} /></button>
            <button type="button" title={c.renderHidden ? 'Show in renders' : 'Hide in renders and exports'} aria-label={`Renders of ${c.name}`} className={c.renderHidden ? 'text-faint' : 'text-muted hover:text-ink'} onClick={() => setCollection(c.id, { renderHidden: !c.renderHidden })}><Ico name="camera" size={13} className={c.renderHidden ? 'opacity-30' : ''} /></button>
            <input aria-label="Collection name" className="min-w-0 flex-1 rounded border border-line bg-surface-2 px-1 text-[12px]" defaultValue={c.name} key={c.name} onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && setCollection(c.id, { name: e.target.value.trim().slice(0, 60) })} />
            <button type="button" className="font-mono text-[11px] text-faint hover:text-ink" title="Select its objects" onClick={() => { const ids = objects.filter((o) => o.collections?.includes(c.id)).map((o) => o.id); useStudio.setState({ selected: ids, active: ids[0] ?? null }); }}>{n}</button>
            <button type="button" title="Put the selected objects here" aria-label={`Move to ${c.name}`} disabled={!selected.length} className="text-muted hover:text-ink disabled:opacity-30" onClick={() => moveToCollection(c.id, selected)}><Ico name="plus" size={13} /></button>
            <button type="button" title="Add a linked copy" aria-label={`Copy ${c.name}`} data-testid="col-instance" className="text-muted hover:text-ink" onClick={() => addInstance(c.id)}><Ico name="duplicate" size={13} /></button>
            <button type="button" title="Ungroup" aria-label={`Ungroup ${c.name}`} className="text-muted hover:text-err" onClick={() => removeCollection(c.id)}><Ico name="close" size={12} /></button>
          </div>
        );
      })}
      {open && selected.length > 0 && list.length > 0 && <Btn onClick={() => moveToCollection('', selected)}>Take selected out</Btn>}
    </section>
  );
}

// ---------------------------------------------------------------- markers

export function MarkerRow({ pct }: { pct: (f: number) => number }) {
  const markers = useStudio((s) => s.doc.markers);
  const objects = useStudio((s) => s.doc.objects);
  const [edit, setEdit] = useState<string | null>(null);
  const m = markers?.find((x) => x.id === edit);
  if (!markers?.length) return null;
  return (
    <div className="mx-2 mb-1" data-testid="markers">
      <div className="relative h-4 overflow-hidden">
        {markers.map((k) => <button key={k.id} type="button" data-testid="marker" title={`${k.name}, frame ${k.frame}${k.camera ? `, camera ${objects.find((o) => o.id === k.camera)?.name ?? ''}` : ''}`} onClick={() => { setEdit(edit === k.id ? null : k.id); setFrame(k.frame); }} className={`absolute top-0 whitespace-nowrap rounded px-1 text-[10px] font-bold leading-4 ${edit === k.id ? 'bg-accent text-white' : 'bg-surface-3 text-ink'}`} style={{ left: `${pct(k.frame)}%` }}>{k.camera ? '● ' : ''}{k.name}</button>)}
      </div>
      {m && (
        <div className="flex flex-wrap items-center gap-2 pt-1 text-[12px]" data-testid="marker-edit">
          <input aria-label="Marker name" className="w-[130px] rounded border border-line bg-surface-2 px-1 py-0.5" value={m.name} onChange={(e) => setMarker(m.id, { name: e.target.value.slice(0, 60) })} />
          <span className="text-muted">Frame</span><span className="w-[58px]"><NumberInput compact value={m.frame} min={-100000} max={100000} integer label="Marker frame" onCommit={(frame) => setMarker(m.id, { frame })} /></span>
          <span className="text-muted">Camera from here</span>
          <select className={sel} data-testid="marker-camera" value={m.camera ?? ''} onChange={(e) => setMarker(m.id, { camera: e.target.value || undefined })}><option value="">(no change)</option>{objects.filter((o) => o.kind === 'camera').map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
          <Btn onClick={() => { removeMarker(m.id); setEdit(null); }}>Delete marker</Btn>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- reference images

export function ImagePanel({ o }: { o: StudioObject }) {
  const im = o.image!;
  const set = (p: Partial<typeof im>) => updateObject(o.id, { image: { ...im, ...p } }, 'Reference image');
  return (
    <Panel title="Reference image" icon="image">
      <Num label="Width (mm)" v={im.width} min={0.1} max={1e5} testid="img-width" on={(width) => set({ width, height: (im.height / im.width) * width })} />
      <Num label="Height (mm)" v={im.height} min={0.1} max={1e5} on={(height) => set({ height, width: (im.width / im.height) * height })} />
      <Num label="Opacity" v={im.opacity} min={0.02} max={1} testid="img-opacity" on={(opacity) => set({ opacity })} />
      <Row label="In front of everything"><input type="checkbox" checked={im.front} data-testid="img-front" onChange={(e) => set({ front: e.target.checked })} /></Row>
      <Row label="Show in renders"><input type="checkbox" checked={im.render} data-testid="img-render" onChange={(e) => set({ render: e.target.checked })} /></Row>
    </Panel>
  );
}

export function ImageView({ o }: { o: StudioObject }) {
  const im = o.image!;
  const selected = useStudio((s) => s.selected.includes(o.id));
  const [tex, setTex] = useState<Texture | null>(null);
  useEffect(() => { let on = true; imageTexture(im.src).then((t) => on && setTex(t)).catch(() => undefined); return () => { on = false; }; }, [im.src]);
  const ref = useRef<Mesh>(null);
  useEffect(() => { const m = ref.current; if (!m) return; view.meshes.set(o.id, m); return () => { if (view.meshes.get(o.id) === m) view.meshes.delete(o.id); }; });
  const matrix = useMemo(() => objectMatrix(o), [o.position, o.rotation, o.scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const frame = useMemo(() => { const w = im.width / 2, h = im.height / 2, g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute([-w, -h, 0, w, -h, 0, w, -h, 0, w, h, 0, w, h, 0, -w, h, 0, -w, h, 0, -w, -h, 0], 3)); return g; }, [im.width, im.height]);
  useEffect(() => () => frame.dispose(), [frame]);
  if (!o.visible) return null;
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <mesh ref={ref} renderOrder={im.front ? 8 : 0}>
        <planeGeometry args={[im.width, im.height]} />
        <meshBasicMaterial key={`${tex?.uuid}${im.front}`} map={tex} transparent opacity={im.opacity} depthTest={!im.front} depthWrite={false} side={DoubleSide} toneMapped={false} />
      </mesh>
      {selected && <lineSegments geometry={frame} raycast={() => {}}><lineBasicMaterial color="#ff9a2e" depthTest={false} /></lineSegments>}
    </group>
  );
}

// ---------------------------------------------------------------- motion paths

export function MotionPaths() {
  const paths = useMotion((s) => s.paths);
  const frame = useStudio((s) => timelineOf(s.doc).frame);
  const geos = useMemo(() => paths.map((p) => {
    const line = new BufferGeometry(), n = p.pts.length / 3, seg = new Float32Array(Math.max(0, n - 1) * 6);
    for (let i = 0; i + 1 < n; i++) { seg.set(p.pts.subarray(i * 3, i * 3 + 6), i * 6); }
    line.setAttribute('position', new Float32BufferAttribute(seg, 3));
    const dots = new BufferGeometry();
    dots.setAttribute('position', new Float32BufferAttribute(p.pts, 3));
    return { p, line, dots };
  }), [paths]);
  useEffect(() => () => geos.forEach((g) => { g.line.dispose(); g.dots.dispose(); }), [geos]);
  return (
    <>
      {geos.map(({ p, line, dots }) => {
        const i = Math.max(0, Math.min(p.pts.length / 3 - 1, frame - p.start)) * 3;
        return (
          <group key={p.id} name="motion-path">
            <lineSegments geometry={line} raycast={() => {}} renderOrder={6}><lineBasicMaterial color="#4dd1ff" depthTest={false} transparent opacity={0.8} /></lineSegments>
            <points geometry={dots} raycast={() => {}} renderOrder={6}><pointsMaterial color="#ffffff" size={3} sizeAttenuation={false} depthTest={false} /></points>
            <mesh position={[p.pts[i] ?? 0, p.pts[i + 1] ?? 0, p.pts[i + 2] ?? 0]} raycast={() => {}} renderOrder={7}><sphereGeometry args={[0.8, 10, 8]} /><meshBasicMaterial color="#ffd166" depthTest={false} /></mesh>
          </group>
        );
      })}
    </>
  );
}
export function MotionPathPanel() {
  const n = useMotion((s) => s.paths.length);
  return (
    <Panel title="Motion path" icon="play">
      <div className="flex gap-1"><Btn testid="motion-show" onClick={showMotionPaths}>{n ? 'Update' : 'Show path'}</Btn><Btn disabled={!n} onClick={clearMotionPaths}>Hide</Btn></div>
    </Panel>
  );
}

// ---------------------------------------------------------------- light profile

export function IesRow({ o }: { o: StudioObject }) {
  const list = useStudio((s) => s.doc.iesProfiles);
  const L = o.light!;
  if (L.type !== 'point' && L.type !== 'spot') return null;
  return (
    <>
      <Row label="Light profile (IES)">
        <select className={sel} data-testid="ies-select" value={L.ies ?? ''} onChange={(e) => updateObject(o.id, { light: { ...L, ies: e.target.value || undefined } }, 'Light profile')}><option value="">None</option>{(list ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </Row>
      <label className="block cursor-pointer rounded border border-line bg-surface-2 py-1 text-center text-[11.5px] font-bold hover:bg-surface-3">Load .ies file…<input type="file" accept=".ies" className="sr-only" data-testid="ies-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void loadIes(f, o.id); }} /></label>
      {L.ies && L.type === 'point' && <p className="m-0 pt-1 text-[11px] text-muted">With a profile a point light shines in its −Z direction, up to 85° to the side.</p>}
    </>
  );
}

// ---------------------------------------------------------------- rig extras

const SHAPES = ['circle', 'square', 'sphere', 'cube', 'arrow', 'gear', 'diamond', 'line'] as const;
export function RigExtras({ o }: { o: StudioObject }) {
  const id = useStudio((s) => s.activeBone);
  const a = o.armature!, b = a.bones.find((x) => x.id === id);
  const cols = a.collections ?? [];
  const put = (c: typeof cols) => updateArmature((x) => ({ ...x, collections: c }), 'Bone groups', o.id);
  const ik = a.bones.filter((x) => x.constraints?.some((c) => c.type === 'ik'));
  return (
    <>
      <Panel title={`Bone groups (${cols.length})`} icon="layers" right={<Btn testid="bonecol-add" onClick={() => put([...cols, { id: sid('bc'), name: `Group ${cols.length + 1}`, visible: true, color: '#8ab8ff' }])}>+ Add</Btn>}>
        {cols.map((c) => (
          <div key={c.id} className="flex items-center gap-1 py-[2px]" data-testid="bonecol">
            <button type="button" aria-label={`${c.visible ? 'Hide' : 'Show'} ${c.name}`} className="text-muted hover:text-ink" onClick={() => put(cols.map((x) => (x.id === c.id ? { ...x, visible: !x.visible } : x)))}><Ico name={c.visible ? 'eye' : 'eyeoff'} size={14} /></button>
            <input aria-label="Group name" className="min-w-0 flex-1 rounded border border-line bg-surface-2 px-1 text-[12px]" value={c.name} onChange={(e) => put(cols.map((x) => (x.id === c.id ? { ...x, name: e.target.value.slice(0, 40) } : x)))} />
            <ColorInput value={c.color ?? '#8ab8ff'} label={`Colour of ${c.name}`} onChange={(color) => put(cols.map((x) => (x.id === c.id ? { ...x, color } : x)))} />
            <input type="checkbox" title="The active bone is in this group" aria-label={`Active bone in ${c.name}`} disabled={!b} checked={!!b?.collections?.includes(c.id)} onChange={(e) => b && setBone(b.id, { collections: e.target.checked ? [...(b.collections ?? []), c.id] : (b.collections ?? []).filter((x) => x !== c.id) }, 'Bone groups')} />
            <button type="button" aria-label={`Delete ${c.name}`} className="text-muted hover:text-err" onClick={() => put(cols.filter((x) => x !== c))}><Ico name="close" size={12} /></button>
          </div>
        ))}
        <Row label="Draw bones as"><select className={sel} data-testid="bone-display" value={a.display ?? 'octahedral'} onChange={(e) => updateArmature((x) => ({ ...x, display: e.target.value as 'stick' }), 'Bone display', o.id)}><option value="octahedral">Octahedra</option><option value="stick">Sticks</option><option value="bbone">Bent bones</option></select></Row>
      </Panel>
      {b && (
        <Panel title={`Bone extras: ${b.name}`} icon="bone">
          <Row label="Handle shape"><select className={sel} data-testid="bone-shape" value={b.shape ?? ''} onChange={(e) => setBone(b.id, { shape: (e.target.value || undefined) as typeof b.shape }, 'Bone shape')}><option value="">Bone</option>{SHAPES.map((s) => <option key={s} value={s}>{s[0]!.toUpperCase() + s.slice(1)}</option>)}</select></Row>
          {b.shape && <><Num label="Size" v={b.shapeScale ?? 1} min={0.01} max={100} on={(shapeScale) => setBone(b.id, { shapeScale }, 'Bone shape')} /><Row label="Colour"><ColorInput value={b.shapeColor ?? '#ffd166'} label="Shape colour" onChange={(shapeColor) => setBone(b.id, { shapeColor }, 'Bone shape')} /></Row></>}
          <Num label="Bend in pieces" v={b.bbone?.segments ?? 1} min={1} max={32} int testid="bone-bb" on={(segments) => setBone(b.id, { bbone: segments > 1 ? { segments, easeIn: b.bbone?.easeIn ?? 1, easeOut: b.bbone?.easeOut ?? 1 } : undefined }, 'Bendy bone')} />
          {b.bbone && <><Num label="Curve at the start" v={b.bbone.easeIn} min={0} max={3} on={(easeIn) => setBone(b.id, { bbone: { ...b.bbone!, easeIn } }, 'Bendy bone')} /><Num label="Curve at the end" v={b.bbone.easeOut} min={0} max={3} on={(easeOut) => setBone(b.id, { bbone: { ...b.bbone!, easeOut } }, 'Bendy bone')} /></>}
          <Row label="Hide"><input type="checkbox" checked={!!b.hide} onChange={(e) => setBone(b.id, { hide: e.target.checked }, 'Hide bone')} /></Row>
        </Panel>
      )}
      {ik.length > 0 && (
        <Panel title="Handles (IK)" icon="link">
          {ik.map((x) => { const c = x.constraints!.find((k) => k.type === 'ik')!; return <label key={x.id} className="flex items-center gap-2 py-[2px] text-[12px]" data-testid="ik-slider"><span className="w-[100px] truncate">{x.name}</span><input className="min-w-0 flex-1" type="range" min={0} max={1} step={0.05} value={c.influence} onChange={(e) => setIk(o.id, x.id, +e.target.value)} /><span className="w-8 text-right font-mono text-[11px] text-muted">{c.influence.toFixed(2)}</span></label>; })}
          <p className="m-0 text-[11px] text-muted">1 follows the handle, 0 turns the bones themselves.</p>
        </Panel>
      )}
      {a.bones.some((x) => x.hide) && <div className="px-3 pb-2"><Btn onClick={() => updateArmature((x) => ({ ...x, bones: x.bones.map((q) => ({ ...q, hide: undefined })) }), 'Show bones', o.id)}>Show hidden bones</Btn></div>}
      <MotionPathPanel />
    </>
  );
}

/** Line segments of a handle shape of size 1 around the middle of a bone (Y along the bone). */
export function shapeLines(s: string): number[] {
  const out: number[] = [];
  const ring = (f: (a: number) => [number, number, number], n = 32) => { for (let i = 0; i < n; i++) out.push(...f((i / n) * 2 * Math.PI), ...f(((i + 1) / n) * 2 * Math.PI)); };
  const poly = (p: number[][], close = true) => { for (let i = 0; i < p.length - (close ? 0 : 1); i++) out.push(...p[i]!, ...p[(i + 1) % p.length]!); };
  const c = Math.cos, n = Math.sin;
  if (s === 'circle') ring((a) => [c(a), 0, n(a)]);
  else if (s === 'sphere') { ring((a) => [c(a), n(a), 0]); ring((a) => [c(a), 0, n(a)]); ring((a) => [0, c(a), n(a)]); }
  else if (s === 'square') poly([[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1]]);
  else if (s === 'cube') { for (const y of [-1, 1]) poly([[-1, y, -1], [1, y, -1], [1, y, 1], [-1, y, 1]]); for (const x of [-1, 1]) for (const z of [-1, 1]) out.push(x, -1, z, x, 1, z); }
  else if (s === 'arrow') poly([[-0.25, -1, 0], [-0.25, 0.3, 0], [-0.6, 0.3, 0], [0, 1.2, 0], [0.6, 0.3, 0], [0.25, 0.3, 0], [0.25, -1, 0]]);
  else if (s === 'gear') { const t = 12, p: number[][] = []; for (let i = 0; i < t * 4; i++) { const a = (i / (t * 4)) * 2 * Math.PI, r = i % 4 < 2 ? 1 : 0.75; p.push([c(a) * r, 0, n(a) * r]); } poly(p); }
  else if (s === 'diamond') { const t = [0, 1, 0], b = [0, -1, 0], m = [[0.6, 0, 0], [0, 0, 0.6], [-0.6, 0, 0], [0, 0, -0.6]]; poly(m); for (const q of m) out.push(...t, ...q, ...b, ...q); }
  else out.push(0, -1, 0, 0, 1, 0);
  return out;
}

// ---------------------------------------------------------------- spline surface weights

export function SurfaceWeights({ o }: { o: StudioObject }) {
  const md = o.modifiers.find((m) => m.type === 'surface');
  const mode = useStudio((s) => s.mode);
  const verts = useStudio((s) => s.sel.v);
  if (!md) return null;
  const n = o.mesh.v.length / 3;
  const w = String(md.params.weights ?? '').split(',').map(Number);
  const at = (i: number) => (w[i] && w[i]! > 0 ? w[i]! : 1);
  const picked = mode === 'edit' ? [...verts].filter((v) => v < n) : [];
  const put = (v: number) => updateModifier(o.id, md.id, { params: { weights: Array.from({ length: n }, (_, i) => (picked.includes(i) ? v : at(i))).join(',') } });
  return (
    <Panel title="Point weights" icon="vertex">
      {picked.length ? <Num label={picked.length === 1 ? 'Weight of the point' : `Weight of ${picked.length} points`} v={at(picked[0]!)} min={0.01} max={1000} testid="surf-weight" on={put} /> : <p className="m-0 text-[12px] text-muted">In Edit mode, select control points. A higher weight pulls the surface closer to them (a true circle arc needs the middle point at 0.7071).</p>}
      {w.some((x) => x && x !== 1) && <Btn onClick={() => updateModifier(o.id, md.id, { params: { weights: '' } })}>All weights to 1</Btn>}
    </Panel>
  );
}
