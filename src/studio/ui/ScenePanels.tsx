// Light, camera, render, world and output settings.
import { useRef, useState, type ReactNode } from 'react';
import { ColorInput, NumberInput, SwitchInput } from '../../ui/primitives';
import { DEFAULT_RENDER, DEFAULT_WORLD, renderOf, updateObject, useStudio, worldOf } from '../store';
import { hdris, hdriState } from '../render/renderScene';
import type { CameraSettings, LightSettings, RenderSettings, StudioObject, WorldSettings } from '../types';
import { Panel } from './Panels';
import { IesRow } from './SceneExtras';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 py-[3px]">
      <span className="min-w-0 truncate text-[12.5px] text-ink">{label}</span>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}
const Num = ({ value, min, max, onCommit, label, integer }: { value: number; min: number; max: number; onCommit: (v: number) => void; label: string; integer?: boolean }) => (
  <span className="w-[86px]"><NumberInput compact value={value} min={min} max={max} integer={integer} label={label} onCommit={onCommit} /></span>
);
const Sel = <T extends string>({ value, options, onChange, testid }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; testid?: string }) => (
  <select value={value} data-testid={testid} onChange={(e) => onChange(e.target.value as T)} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
    {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
  </select>
);

export function LightPanel({ o }: { o: StudioObject }) {
  const L = o.light!;
  const set = (p: Partial<LightSettings>) => updateObject(o.id, { light: { ...L, ...p } }, `Light ${Object.keys(p).join()}`);
  return (
    <Panel title="Light">
      <Row label="Type"><Sel value={L.type} options={[['point', 'Point'], ['sun', 'Sun'], ['spot', 'Spot'], ['area', 'Area']]} onChange={(v) => set({ type: v })} /></Row>
      <Row label="Colour"><ColorInput value={L.color} onChange={(v) => set({ color: v })} /></Row>
      <Row label={L.type === 'sun' ? 'Strength' : 'Power (W)'}><Num value={L.power} min={0} max={1e7} label="Power" onCommit={(v) => set({ power: v })} /></Row>
      {(L.type === 'point' || L.type === 'spot') && <Row label="Radius (soft shadows, mm)"><Num value={L.radius} min={0} max={1000} label="Radius" onCommit={(v) => set({ radius: v })} /></Row>}
      {L.type === 'spot' && (
        <>
          <Row label="Spot size (°)"><Num value={L.spotSize} min={1} max={180} label="Spot size" onCommit={(v) => set({ spotSize: v })} /></Row>
          <Row label="Blend"><Num value={L.spotBlend} min={0} max={1} label="Blend" onCommit={(v) => set({ spotBlend: v })} /></Row>
        </>
      )}
      {L.type === 'area' && (
        <>
          <Row label="Width (mm)"><Num value={L.width} min={0.1} max={10000} label="Width" onCommit={(v) => set({ width: v })} /></Row>
          <Row label="Height (mm)"><Num value={L.height} min={0.1} max={10000} label="Height" onCommit={(v) => set({ height: v })} /></Row>
        </>
      )}
      <IesRow o={o} />
      <Row label="Cast shadows"><SwitchInput checked={L.castShadow} onChange={(v) => set({ castShadow: v })} /></Row>
      <p className="m-0 pt-1 text-[11px] text-muted">Lights show in the Rendered view (Z) and in renders (F12). The direction is the object's −Z axis: rotate it with R.</p>
    </Panel>
  );
}

export function CameraPanel({ o }: { o: StudioObject }) {
  const C = o.camera!;
  const objects = useStudio((s) => s.doc.objects);
  const activeCam = useStudio((s) => s.doc.activeCamera);
  const set = (p: Partial<CameraSettings>) => updateObject(o.id, { camera: { ...C, ...p } }, `Camera ${Object.keys(p).join()}`);
  return (
    <Panel title="Camera">
      <Row label="Render camera">
        {activeCam === o.id ? <span className="text-[12px] font-bold text-accent-hi">Active</span> : (
          <button type="button" className="rounded border border-line bg-surface-2 px-2 py-0.5 text-[12px] font-bold" onClick={() => { const s = useStudio.getState(); s.commit('Set active camera', { doc: { ...s.doc, activeCamera: o.id } }); }}>Make active</button>
        )}
      </Row>
      <Row label="Focal length (mm)"><Num value={C.lens} min={1} max={5000} label="Focal length" onCommit={(v) => set({ lens: v })} /></Row>
      <Row label="Clip start / end">
        <span className="w-[60px]"><NumberInput compact value={C.clipStart} min={0.001} max={1e6} label="Clip start" onCommit={(v) => set({ clipStart: v })} /></span>
        <span className="w-[70px]"><NumberInput compact value={C.clipEnd} min={1} max={1e8} label="Clip end" onCommit={(v) => set({ clipEnd: v })} /></span>
      </Row>
      <Row label="Look at (Track To)">
        <Sel value={C.target ?? ''} options={[['', '(none)'], ...objects.filter((x) => x.id !== o.id).map((x) => [x.id, x.name] as [string, string])]} onChange={(v) => set({ target: v || undefined })} />
      </Row>
      <Row label="Depth of field"><SwitchInput checked={C.dof} onChange={(v) => set({ dof: v })} /></Row>
      {C.dof && (
        <>
          <Row label="Focus distance (mm)"><Num value={C.focusDistance} min={0.1} max={1e6} label="Focus distance" onCommit={(v) => set({ focusDistance: v })} /></Row>
          <Row label="F-stop"><Num value={C.fStop} min={0.1} max={128} label="F-stop" onCommit={(v) => set({ fStop: v })} /></Row>
        </>
      )}
      <div className="mt-1 grid grid-cols-2 gap-1">
        <button type="button" className="rounded border border-line bg-surface-2 py-1 text-[12px] font-bold hover:bg-surface-3" onClick={() => useStudio.getState().view('camera')} title="Numpad 0">View through</button>
        <button type="button" className="rounded border border-line bg-surface-2 py-1 text-[12px] font-bold hover:bg-surface-3" onClick={() => useStudio.getState().view('cameraToView')} title="Ctrl+Alt+Numpad 0">Camera to view</button>
      </div>
    </Panel>
  );
}

function setRender(p: Partial<RenderSettings>) {
  const s = useStudio.getState();
  s.commit('Render settings', { doc: { ...s.doc, render: { ...DEFAULT_RENDER, ...s.doc.render, ...p } } });
}
function setWorld(p: Partial<WorldSettings>) {
  const s = useStudio.getState();
  s.commit('World', { doc: { ...s.doc, world: { ...DEFAULT_WORLD, ...s.doc.world, ...p } } });
}

const PRESETS: Array<[string, number, number]> = [['HD 1280×720', 1280, 720], ['Full HD 1920×1080', 1920, 1080], ['4K 3840×2160', 3840, 2160], ['Square 1080', 1080, 1080], ['Portrait 1080×1920', 1080, 1920], ['Instagram 1080×1350', 1080, 1350]];

export function ScenePanel() {
  const doc = useStudio((s) => s.doc);
  const r = renderOf(doc);
  const w = worldOf(doc);
  const cams = doc.objects.filter((o) => o.kind === 'camera');
  const hdrRef = useRef<HTMLInputElement>(null);
  const [hdrName, setHdrName] = useState(hdriState.current);
  const loadHdr = async (f: File) => {
    const ext = f.name.toLowerCase().split('.').pop();
    const buf = await f.arrayBuffer();
    let tex;
    if (ext === 'exr') {
      const { EXRLoader } = await import('three/addons/loaders/EXRLoader.js');
      const d = new EXRLoader().parse(buf);
      const { DataTexture, FloatType, HalfFloatType, LinearFilter, RGBAFormat } = await import('three');
      tex = new DataTexture(d.data as never, d.width, d.height, RGBAFormat, d.type === FloatType ? FloatType : HalfFloatType);
      tex.minFilter = tex.magFilter = LinearFilter;
      tex.flipY = true;
    } else if (ext === 'hdr') {
      const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js');
      const d = new HDRLoader().parse(buf);
      const { DataTexture, LinearFilter, RGBAFormat } = await import('three');
      tex = new DataTexture(d!.data as never, d!.width, d!.height, RGBAFormat, d!.type);
      tex.minFilter = tex.magFilter = LinearFilter;
      tex.flipY = true;
    } else {
      const { TextureLoader, SRGBColorSpace } = await import('three');
      const url = URL.createObjectURL(f);
      tex = await new TextureLoader().loadAsync(url);
      tex.colorSpace = SRGBColorSpace;
    }
    tex.needsUpdate = true;
    hdris.set(f.name, tex);
    hdriState.current = f.name;
    setHdrName(f.name);
    setWorld({ mode: 'hdri' });
  };
  return (
    <>
      <Panel title="Render">
        <Row label="Engine"><Sel testid="render-engine" value={r.engine} options={[['path', 'Path traced (Cycles-like)'], ['raster', 'Fast (Eevee-like)']]} onChange={(v) => setRender({ engine: v })} /></Row>
        <Row label="Camera">
          <Sel value={doc.activeCamera ?? ''} options={[['', cams.length ? '(first camera)' : '(add a camera)'], ...cams.map((c) => [c.id, c.name] as [string, string])]} onChange={(v) => { const s = useStudio.getState(); s.commit('Render camera', { doc: { ...s.doc, activeCamera: v || undefined } }); }} />
        </Row>
        {r.engine === 'path' && (
          <>
            <Row label="Samples"><Num value={r.samples} min={1} max={100000} integer label="Samples" onCommit={(v) => setRender({ samples: v })} /></Row>
            <Row label="Light bounces"><Num value={r.bounces} min={1} max={32} integer label="Bounces" onCommit={(v) => setRender({ bounces: v })} /></Row>
            <Row label="Denoise"><SwitchInput checked={r.denoise} onChange={(v) => setRender({ denoise: v })} /></Row>
          </>
        )}
        <Row label="Tone mapping"><Sel value={r.tone} options={[['agx', 'AgX'], ['aces', 'ACES Filmic'], ['neutral', 'Khronos Neutral'], ['none', 'Standard']]} onChange={(v) => setRender({ tone: v })} /></Row>
        <Row label="Exposure"><Num value={r.exposure} min={0.01} max={20} label="Exposure" onCommit={(v) => setRender({ exposure: v })} /></Row>
        <Row label="Transparent background"><SwitchInput checked={r.transparent} onChange={(v) => setRender({ transparent: v })} /></Row>
      </Panel>
      <Panel title="Output">
        <Row label="Preset">
          <select value="" onChange={(e) => { const p = PRESETS.find((x) => x[0] === e.target.value); if (p) setRender({ width: p[1], height: p[2] }); }} className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
            <option value="">Choose…</option>
            {PRESETS.map(([n]) => <option key={n} value={n}>{n}</option>)}
          </select>
        </Row>
        <Row label="Resolution X / Y">
          <span className="w-[62px]"><NumberInput compact value={r.width} min={16} max={16384} integer label="Width" onCommit={(v) => setRender({ width: v })} /></span>
          <span className="w-[62px]"><NumberInput compact value={r.height} min={16} max={16384} integer label="Height" onCommit={(v) => setRender({ height: v })} /></span>
        </Row>
        <Row label="Scale (%)"><Num value={r.scale} min={1} max={400} integer label="Scale" onCommit={(v) => setRender({ scale: v })} /></Row>
        <p className="m-0 font-mono text-[11px] text-muted">{Math.round((r.width * r.scale) / 100)} × {Math.round((r.height * r.scale) / 100)} px</p>
        <div className="mt-1.5 grid grid-cols-2 gap-1">
          <button type="button" data-testid="render-still" className="rounded border border-accent bg-accent py-1 text-[12px] font-bold text-white" onClick={() => useStudio.setState({ renderWindow: 'still' })} title="F12">Render image</button>
          <button type="button" data-testid="render-anim" className="rounded border border-line bg-surface-2 py-1 text-[12px] font-bold hover:bg-surface-3" onClick={() => useStudio.setState({ renderWindow: 'animation' })} title="Ctrl+F12">Render animation</button>
        </div>
      </Panel>
      <Panel title="World">
        <Row label="Lighting">
          <Sel testid="world-mode" value={w.mode} options={[['sky', 'Sky gradient'], ['studio', 'Studio'], ['color', 'Single colour'], ['hdri', 'HDRI image']]} onChange={(v) => (v === 'hdri' && !hdriState.current ? hdrRef.current?.click() : setWorld({ mode: v }))} />
        </Row>
        {w.mode === 'hdri' && (
          <Row label={hdrName ?? 'No image'}>
            <button type="button" className="rounded border border-line bg-surface-2 px-2 py-0.5 text-[12px] font-bold" onClick={() => hdrRef.current?.click()}>Load .hdr / .exr / .jpg…</button>
          </Row>
        )}
        {(w.mode === 'sky' || w.mode === 'color') && <Row label={w.mode === 'color' ? 'Colour' : 'Sky (top)'}><ColorInput value={w.top} onChange={(v) => setWorld({ top: v })} /></Row>}
        {w.mode === 'sky' && <Row label="Horizon"><ColorInput value={w.horizon} onChange={(v) => setWorld({ horizon: v })} /></Row>}
        {w.mode === 'sky' && <Row label="Ground"><ColorInput value={w.bottom} onChange={(v) => setWorld({ bottom: v })} /></Row>}
        <Row label="Strength"><Num value={w.strength} min={0} max={100} label="Strength" onCommit={(v) => setWorld({ strength: v })} /></Row>
        <Row label="Rotation (°)"><Num value={w.rotation} min={-360} max={360} label="Rotation" onCommit={(v) => setWorld({ rotation: v })} /></Row>
        <Row label="Show as background"><SwitchInput checked={w.showBackground} onChange={(v) => setWorld({ showBackground: v })} /></Row>
        <input ref={hdrRef} type="file" hidden accept=".hdr,.exr,.jpg,.jpeg,.png,.webp" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void loadHdr(f); }} />
      </Panel>
    </>
  );
}
