// The Resin tab: printer, exposure, hollowing, supports, layer preview and the print file.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Canvas } from '@react-three/fiber';
import { GizmoHelper, GizmoViewport, OrbitControls } from '@react-three/drei';
import { BufferGeometry, DoubleSide, Float32BufferAttribute } from 'three';
import { Button, NumberInput } from '../ui/primitives';
import { Ico } from '../ui/Ico';
import { useSceneStore } from '../store/useSceneStore';
import { useAppStore } from '../store/useAppStore';
import { cancelResin, exportResin, FILE_TYPES, patch, printerOf, scenePositions, sliceResin, useResin } from './store';
import { RESIN_PRINTERS, type ResinPrinter } from './types';

const sel = 'rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px] text-ink';
const H = ({ children }: { children: ReactNode }) => <h3 className="m-0 mt-2 text-[11.5px] font-extrabold uppercase tracking-[0.9px] text-muted">{children}</h3>;
const Num = ({ label, value, on, min, max, unit, testid, integer, hint }: { label: string; value: number; on: (v: number) => void; min: number; max: number; unit?: string; testid?: string; integer?: boolean; hint?: string }) => (
  <label className="flex items-center justify-between gap-2 text-[12.5px]" title={hint}><span className="min-w-0 truncate text-muted">{label}</span><span className="flex w-[110px] shrink-0 items-center gap-1" data-testid={testid}><NumberInput compact value={value} min={min} max={max} integer={integer} label={label} onCommit={on} />{unit && <span className="w-7 text-[11px] text-faint">{unit}</span>}</span></label>
);
const Check = ({ label, v, on, testid }: { label: string; v: boolean; on: (v: boolean) => void; testid?: string }) => <label className="flex items-center justify-between gap-2 text-[12.5px]"><span className="text-muted">{label}</span><input type="checkbox" data-testid={testid} checked={v} onChange={(e) => on(e.target.checked)} /></label>;
const fmt = (s: number) => { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`; };

function Side() {
  const st = useResin();
  const S = st.settings, P = printerOf(st);
  const cp = st.custom ?? { ...P, id: 'custom', name: 'My printer', custom: true };
  const setCustom = (p: Partial<ResinPrinter>) => st.set({ custom: { ...cp, ...p } });
  return (
    <aside className="flex w-[300px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-line bg-surface px-3 py-2" data-testid="resin-side">
      <H>Printer</H>
      <select className={sel} data-testid="resin-printer" value={st.printerId} onChange={(e) => st.set({ printerId: e.target.value })}>
        {RESIN_PRINTERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option value="custom">Other printer (enter its screen)</option>
      </select>
      {st.printerId === 'custom' && <>
        <Num label="Pixels across" value={cp.resX} min={64} max={20000} integer on={(resX) => setCustom({ resX })} />
        <Num label="Pixels deep" value={cp.resY} min={64} max={20000} integer on={(resY) => setCustom({ resY })} />
        <Num label="Screen width" value={cp.width} min={5} max={1000} unit="mm" on={(width) => setCustom({ width })} />
        <Num label="Screen depth" value={cp.depth} min={5} max={1000} unit="mm" on={(depth) => setCustom({ depth })} />
        <Num label="Height" value={cp.height} min={5} max={2000} unit="mm" on={(height) => setCustom({ height })} />
        <Check label="Picture mirrored" v={!!cp.mirror} on={(mirror) => setCustom({ mirror })} />
      </>}
      <p className="m-0 text-[11px] text-faint">{P.resX} × {P.resY} px, {((P.width / P.resX) * 1000).toFixed(1)} µm pixels, {P.width} × {P.depth} × {P.height} mm. </p>
      <label className="flex items-center justify-between gap-2 text-[12.5px]"><span className="text-muted">File type</span><select className={sel} data-testid="resin-filetype" value={st.fileType || ''} onChange={(e) => st.set({ fileType: e.target.value as '' })}><option value="">{FILE_TYPES[P.format]} (this printer)</option>{(Object.keys(FILE_TYPES) as Array<keyof typeof FILE_TYPES>).filter((k) => k !== P.format).map((k) => <option key={k} value={k}>{FILE_TYPES[k]}</option>)}</select></label>
      <H>Exposure</H>
      <Num label="Layer height" value={S.layer} min={0.01} max={0.3} unit="mm" testid="resin-layer" on={(layer) => patch({ layer })} />
      <Num label="Bottom layers" value={S.bottomLayers} min={0} max={50} integer on={(bottomLayers) => patch({ bottomLayers })} />
      <Num label="Bottom exposure" value={S.bottomExposure} min={0.1} max={300} unit="s" on={(bottomExposure) => patch({ bottomExposure })} />
      <Num label="Exposure" value={S.exposure} min={0.1} max={120} unit="s" testid="resin-exposure" on={(exposure) => patch({ exposure })} />
      <Num label="Lift" value={S.lift} min={0.5} max={30} unit="mm" on={(lift) => patch({ lift })} />
      <Num label="Lift speed" value={S.liftSpeed} min={1} max={1000} unit="/min" on={(liftSpeed) => patch({ liftSpeed })} />
      <Num label="Return speed" value={S.retractSpeed} min={1} max={1000} unit="/min" on={(retractSpeed) => patch({ retractSpeed })} />
      <Num label="Light off pause" value={S.lightOff} min={0} max={30} unit="s" on={(lightOff) => patch({ lightOff })} />
      <Num label="Smooth edges" value={S.antialias} min={1} max={16} integer hint="Grey pixels at the edges: 1 = off" on={(antialias) => patch({ antialias })} />
      <H>Resin</H>
      <input className={sel} aria-label="Resin name" value={S.resin.name} onChange={(e) => patch({ resin: { ...S.resin, name: e.target.value.slice(0, 60) } })} />
      <Num label="Density" value={S.resin.density} min={0.5} max={3} unit="g/ml" on={(density) => patch({ resin: { ...S.resin, density } })} />
      <Num label="Price per litre" value={S.resin.price} min={0} max={10000} on={(price) => patch({ resin: { ...S.resin, price } })} />
      <H>Hollowing</H>
      <Check label="Hollow the model" v={S.hollow.on} testid="resin-hollow" on={(on) => patch({ hollow: { ...S.hollow, on } })} />
      {S.hollow.on && <>
        <Num label="Wall" value={S.hollow.wall} min={0.6} max={20} unit="mm" testid="resin-wall" on={(wall) => patch({ hollow: { ...S.hollow, wall } })} />
        <Button className="!min-h-7 text-xs" data-testid="resin-drain" onClick={() => st.set({ placingDrain: !st.placingDrain, view: '3d', ...(st.result ? { result: null } : {}) })}>{st.placingDrain ? 'Click the model… (Esc to stop)' : 'Add drain holes by clicking'}</Button>
        {S.hollow.drains.map((d, i) => (
          <div key={d.id} className="flex items-center gap-2 text-[12px]" data-testid="resin-drain-row">
            <span className="flex-1 font-mono text-faint">{i + 1}: {d.at.map((v) => v.toFixed(1)).join(', ')}</span>
            <span className="w-[64px]"><NumberInput compact value={d.diameter} min={0.5} max={20} label="Hole diameter" onCommit={(diameter) => patch({ hollow: { ...S.hollow, drains: S.hollow.drains.map((x) => (x.id === d.id ? { ...x, diameter } : x)) } })} /></span>
            <button type="button" aria-label="Remove hole" className="text-muted hover:text-err" onClick={() => patch({ hollow: { ...S.hollow, drains: S.hollow.drains.filter((x) => x.id !== d.id) } })}><Ico name="close" size={12} /></button>
          </div>
        ))}
        <p className="m-0 text-[11px] text-faint">Put two holes near the bottom so that resin can run out and air can get in.</p>
      </>}
      <H>Supports</H>
      <Check label="Automatic supports" v={S.supports.on} testid="resin-supports" on={(on) => patch({ supports: { ...S.supports, on } })} />
      {S.supports.on && <>
        <Num label="Lift off the plate" value={S.supports.lift} min={1} max={30} unit="mm" on={(lift) => patch({ supports: { ...S.supports, lift } })} />
        <Num label="Density" value={S.supports.density} min={0.5} max={30} testid="resin-density" on={(density) => patch({ supports: { ...S.supports, density } })} />
        <Num label="Needs support under" value={S.supports.angle} min={5} max={85} unit="°" hint="Surfaces flatter than this (from horizontal) get supports" on={(angle) => patch({ supports: { ...S.supports, angle } })} />
        <Num label="Tip diameter" value={S.supports.tip} min={0.1} max={3} unit="mm" on={(tip) => patch({ supports: { ...S.supports, tip } })} />
        <Num label="Tip length" value={S.supports.tipLength} min={0.5} max={10} unit="mm" on={(tipLength) => patch({ supports: { ...S.supports, tipLength } })} />
        <Num label="Pillar diameter" value={S.supports.shaft} min={0.3} max={6} unit="mm" on={(shaft) => patch({ supports: { ...S.supports, shaft } })} />
        <Num label="Raft" value={S.supports.raft} min={0} max={5} unit="mm" on={(raft) => patch({ supports: { ...S.supports, raft } })} />
        <Check label="Also on the part itself" v={S.supports.minis} on={(minis) => patch({ supports: { ...S.supports, minis } })} />
      </>}
    </aside>
  );
}

function soupGeo(p: Float32Array) { const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(p, 3)); g.computeVertexNormals(); return g; }

function View3D() {
  const r = useResin((s) => s.result);
  const placing = useResin((s) => s.placingDrain);
  const drains = useResin((s) => s.settings.hollow.drains);
  const objects = useSceneStore((s) => s.objects);
  const src = useMemo(() => scenePositions(), [objects]); // eslint-disable-line react-hooks/exhaustive-deps
  const P = useResin((s) => printerOf(s));
  const model = useMemo(() => soupGeo(r ? r.mesh : src), [r, src]);
  const sup = useMemo(() => (r?.supportMesh.length ? soupGeo(r.supportMesh) : null), [r]);
  useEffect(() => () => { model.dispose(); sup?.dispose(); }, [model, sup]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') useResin.setState({ placingDrain: false }); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  return (
    <Canvas className="!absolute inset-0" camera={{ fov: 35, near: 0.5, far: 20000, position: [140, -200, 160], up: [0, 0, 1] }} gl={{ preserveDrawingBuffer: true }} data-testid="resin-canvas">
      <color attach="background" args={['#120d18']} />
      <hemisphereLight args={['#ffffff', '#2a2233', 1.2]} position={[0, 0, 1]} />
      <directionalLight intensity={1.5} position={[1, -1.5, 2]} />
      <mesh position={[0, 0, -0.05]} renderOrder={-1}><planeGeometry args={[P.width, P.depth]} /><meshBasicMaterial color="#3c334d" transparent opacity={0.22} depthWrite={false} side={DoubleSide} /></mesh>
      <mesh geometry={model} onClick={(e) => {
        if (!placing || r || !e.face) return;
        e.stopPropagation();
        const n = e.face.normal.clone().transformDirection(e.object.matrixWorld);
        const S = useResin.getState().settings;
        patch({ hollow: { ...S.hollow, drains: [...S.hollow.drains, { id: `d${Date.now().toString(36)}`, at: [e.point.x, e.point.y, e.point.z], dir: [n.x, n.y, n.z], diameter: 3 }] } });
      }}>
        <meshStandardMaterial color={r ? '#5fb7a8' : '#b9a7d6'} roughness={0.5} side={DoubleSide} transparent={!!r?.supportMesh.length} opacity={0.97} />
      </mesh>
      {sup && <mesh geometry={sup}><meshStandardMaterial color="#e8b04a" roughness={0.6} /></mesh>}
      {!r && drains.map((d) => <mesh key={d.id} position={d.at}><sphereGeometry args={[d.diameter / 2, 16, 12]} /><meshBasicMaterial color="#ff5d5d" /></mesh>)}
      <OrbitControls makeDefault enableDamping={false} />
      <GizmoHelper alignment="bottom-right" margin={[60, 60]}><GizmoViewport axisColors={['#ff8a8a', '#8dde8d', '#8ab8ff']} labelColor="#0e0a13" /></GizmoHelper>
    </Canvas>
  );
}

function LayerView() {
  const r = useResin((s) => s.result)!;
  const layer = useResin((s) => s.layer);
  const [url, setUrl] = useState('');
  useEffect(() => { const b = r.images[layer]; if (!b) return; const u = URL.createObjectURL(b); setUrl(u); return () => URL.revokeObjectURL(u); }, [r, layer]);
  const isl = r.islands.filter((i) => i.layer === layer);
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black p-3">
      {url && <img src={url} alt={`Layer ${layer + 1}`} data-testid="resin-layer-img" className="max-h-[calc(100%-50px)] max-w-full border border-line [image-rendering:pixelated]" />}
      <div className="text-[12px] text-muted">Layer {layer + 1} of {r.layers} · {(layer + 1) * useResin.getState().settings.layer > 0 ? ((layer + 1) * useResin.getState().settings.layer).toFixed(2) : 0} mm · lit {r.areas[layer]!.toFixed(1)} mm²{isl.length ? <b className="text-err"> · {isl.length} island{isl.length > 1 ? 's' : ''} start here</b> : null}</div>
    </div>
  );
}

export default function ResinWorkspace() {
  const st = useResin();
  const r = st.result, S = st.settings;
  const ml = r ? r.volume / 1000 : 0;
  const count = useSceneStore((s) => s.objects.filter((o) => o.visible && o.role !== 'negative').length);
  const largestLayer = r && r.areas.length ? Math.max(...r.areas) : 0;
  return (
    <div className="flex min-h-0 flex-1" data-testid="resin-workspace">
      <Side />
      <main className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2">
          <div role="tablist" className="flex gap-0.5 rounded-[9px] border border-line bg-page p-[3px]">
            {(['3d', 'layer'] as const).map((v) => <button key={v} type="button" role="tab" aria-selected={st.view === v} disabled={v === 'layer' && !r} data-testid={`resin-view-${v}`} onClick={() => st.set({ view: v })} className={`h-7 rounded-md px-3 text-[12.5px] font-bold disabled:opacity-40 ${st.view === v ? 'bg-accent text-white' : 'text-muted'}`}>{v === '3d' ? 'Model' : 'Layers'}</button>)}
          </div>
          {st.running ? <><progress className="w-40" max={1} value={st.running.f} /><span className="text-[12px] text-muted">{st.running.what}</span><Button onClick={cancelResin}>Stop</Button></>
            : <Button variant="primary" icon="slicetab" data-testid="resin-slice" disabled={!count} onClick={() => void sliceResin()}>Slice</Button>}
          {r && <Button icon="export" data-testid="resin-export" onClick={() => void exportResin().catch((e) => st.set({ error: String(e?.message ?? e) }))}>Save print file</Button>}
          {r && <Button variant="ghost" className="!min-h-8 text-xs" data-testid="resin-reset" onClick={() => st.set({ result: null, view: '3d' })}>Edit model</Button>}
          {st.error && <span role="alert" className="text-[12px] text-err" data-testid="resin-error">{st.error}</span>}
        </div>
        <div className="relative min-h-0 flex-1">
          {st.view === 'layer' && r ? <LayerView /> : <View3D />}
          {!count && !r && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center p-6">
              <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-2.5 rounded-xl border border-line bg-surface/95 p-5 text-center shadow-xl backdrop-blur">
                <b className="text-sm text-ink">No models on the plate</b>
                <p className="m-0 text-[12.5px] text-muted">Open or create a 3D model in the Model tab, then return here to hollow, support and slice for resin printing.</p>
                <Button variant="primary" icon="cube" onClick={() => useAppStore.getState().setWorkspace('model')}>Go to Model tab</Button>
              </div>
            </div>
          )}
        </div>
        {r && st.view === 'layer' && <input type="range" aria-label="Layer" data-testid="resin-layer-slider" min={0} max={r.layers - 1} value={st.layer} onChange={(e) => st.set({ layer: +e.target.value })} className="mx-3 my-2" />}
      </main>
      <aside className="flex w-[260px] shrink-0 flex-col gap-1.5 overflow-y-auto border-l border-line bg-surface px-3 py-2 text-[12.5px]" data-testid="resin-result">
        <H>Result</H>
        {!r ? <p className="m-0 text-faint">Put the model in the Model tab, then press Slice.</p> : <>
          <div data-testid="resin-stats">{r.layers} layers · {fmt(r.time)}<br />{ml.toFixed(1)} ml resin ({(ml * S.resin.density).toFixed(1)} g, {((ml / 1000) * S.resin.price).toFixed(2)})<br />{r.supportPoints} supports</div>
          <div className="text-faint">Largest layer {largestLayer.toFixed(0)} mm²: the bigger the layer, the harder it pulls off the film.</div>
          {r.islands.length > 0 && <div className="flex flex-col gap-0.5" data-testid="resin-islands"><b className="text-err">Islands</b>{r.islands.slice(0, 30).map((i, k) => <button key={k} type="button" className="text-left text-[12px] text-ink hover:underline" onClick={() => st.set({ view: 'layer', layer: i.layer })}>Layer {i.layer + 1} at X{i.x.toFixed(1)} Y{i.y.toFixed(1)} ({i.area.toFixed(1)} mm²)</button>)}</div>}
          {r.warnings.map((w, i) => <p key={i} className="m-0 text-warn">{w}</p>)}
          {!r.warnings.length && <p className="m-0 text-ok">No problems found.</p>}
        </>}
        <p className="m-0 mt-2 text-[11px] text-faint">Chitubox files are written unencrypted (version 2), which Chitubox-board printers read; some newest printers only take encrypted files: then open the ZIP in the free program UVtools. Anycubic: use the ZIP with UVtools. Check exposure with a test print first.</p>
      </aside>
    </div>
  );
}
