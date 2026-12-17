// CAD Render workspace (modelled on Fusion 360's Render workspace): appearances per body, scene
// settings (environment, ground, key light, camera), named views, in-canvas path-traced render and
// a local render to an image file with a session gallery.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { DataTexture, FloatType, HalfFloatType, LinearFilter, PCFSoftShadowMap, RGBAFormat, Vector3, type Scene } from 'three';
import { PhysicalCamera, type WebGLPathTracer } from 'three-gpu-pathtracer';
import { Ico } from '../../ui/Ico';
import { saveBlobAs, safeName } from '../../features/export/writers';
import { useCadStore } from '../cadStore';
import { useAppStore } from '../../store/useAppStore';
import type { BodyMesh } from '../types';
import { APPEARANCES, APPEARANCE_GROUPS, resolveAppearance, type Appearance } from './appearances';
import { canvasBlob, newPathTracer, RENDER_LIMIT_MIN, renderImage, type RenderJob } from './finalRender';
import { stoppedEarlyNote, transmissiveBouncesFor } from '../../features/render/denoise';
import { applyEnvironment, boundsOf, buildContent, ENV_PRESETS, loadedHdris, toneMappingOf } from './scene';
import { assignAppearance, QUALITY, renderOf, setRender, tweakAppearance, useRenderUI, type CadRenderSettings, type Quality } from './store';

type Panel = 'appearance' | 'scene' | 'views' | 'render' | 'gallery';

/** The render view's camera and controls, for named views and the final render. */
const view: { camera: PhysicalCamera | null; controls: OrbitControlsImpl | null } = { camera: null, controls: null };

// ---------------------------------------------------------------- small controls
function TB({ label, icon, onClick, active, disabled, title, testid }: { label: string; icon: string; onClick: () => void; active?: boolean; disabled?: boolean; title?: string; testid?: string }) {
  return (
    <button
      type="button" data-testid={testid} title={title ?? label} disabled={disabled} onClick={onClick}
      className={`flex h-[50px] min-w-[46px] shrink-0 flex-col items-center justify-center gap-[3px] rounded-lg px-1.5 text-[10px] font-bold leading-none transition-colors disabled:opacity-35 ${active ? 'bg-accent text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,.18)]' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}
    >
      <Ico name={icon} size={22} />
      <span className="line-clamp-2 max-w-[64px] text-center leading-[1.05]">{label}</span>
    </button>
  );
}
const Sep = () => <div className="mx-1 h-9 w-px shrink-0 bg-line" aria-hidden="true" />;
const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="flex shrink-0 flex-col items-stretch" role="group" aria-label={title}>
    <div className="flex items-center gap-0.5">{children}</div>
    <div className="mt-0.5 text-center text-[8.5px] font-extrabold uppercase tracking-[1.2px] text-faint">{title}</div>
  </div>
);
const inp = 'min-w-0 rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[12px] text-ink outline-none focus:border-accent-hi';
function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="grid grid-cols-[104px_1fr] items-center gap-2 py-1 text-[12px]" title={hint}>
      <span className="text-muted">{label}</span>
      <span className="flex min-w-0 items-center gap-1.5">{children}</span>
    </label>
  );
}
function Slider({ value, min, max, step, onChange, testid, fmt }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; testid?: string; fmt?: (v: number) => string }) {
  return (
    <>
      <input type="range" data-testid={testid} min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} className="min-w-0 flex-1 accent-[var(--color-accent,#8b5cf6)]" />
      <span className="w-12 shrink-0 text-right font-mono text-[11px] text-faint">{fmt ? fmt(value) : value}</span>
    </>
  );
}
function Check({ checked, onChange, label, testid }: { checked: boolean; onChange: (v: boolean) => void; label: string; testid?: string }) {
  return (
    <label className="flex items-center gap-2 py-1 text-[12px]">
      <input type="checkbox" data-testid={testid} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
const H = ({ children }: { children: ReactNode }) => <div className="mb-1 mt-3 text-[10.5px] font-extrabold uppercase tracking-[1px] text-faint first:mt-0">{children}</div>;

/** A CSS swatch that hints at the material (gloss highlight, metal falloff, glass). */
function Swatch({ a, size = 26 }: { a: Appearance; size?: number }) {
  const hi = a.transmission ? 'rgba(255,255,255,.85)' : `rgba(255,255,255,${(1 - a.roughness) * (a.metalness ? 0.9 : 0.55)})`;
  const edge = a.metalness ? 'rgba(0,0,0,.55)' : 'rgba(0,0,0,.28)';
  const bg = a.transmission
    ? `radial-gradient(circle at 32% 28%, ${hi} 0 12%, transparent 30%), linear-gradient(135deg, ${a.color}55, ${a.color}cc), repeating-linear-gradient(45deg, #ccc 0 4px, #999 4px 8px)`
    : `radial-gradient(circle at 32% 28%, ${hi} 0 10%, transparent ${20 + a.roughness * 40}%), radial-gradient(circle at 50% 50%, ${a.color} 45%, ${edge} 100%)`;
  return <span className="inline-block shrink-0 rounded-full border border-line-strong" style={{ width: size, height: size, background: bg, boxShadow: a.emissive ? `0 0 8px ${a.emissive}` : undefined }} />;
}

// ---------------------------------------------------------------- viewport
function fitCamera(bodies: BodyMesh[]) {
  const cam = view.camera, ctl = view.controls;
  if (!cam) return;
  const { center, radius } = boundsOf(bodies);
  const dist = (radius / Math.sin(((cam.fov * Math.PI) / 180) / 2)) * 1.05;
  const dir = new Vector3(1, -1.35, 0.85).normalize();
  cam.position.copy(center).addScaledVector(dir, dist);
  cam.near = Math.max(0.05, dist / 500);
  cam.far = dist * 200;
  cam.updateProjectionMatrix();
  if (ctl) { ctl.target.copy(center); ctl.update(); }
  else cam.lookAt(center);
}

function Content() {
  const bodies = useCadStore((s) => s.build?.bodies) ?? EMPTY;
  const doc = useCadStore((s) => s.doc);
  const sel = useRenderUI((s) => s.sel);
  const inCanvas = useRenderUI((s) => s.inCanvas);
  const hdriName = useRenderUI((s) => s.hdriName);
  const scene = useThree((s) => s.scene);
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera) as PhysicalCamera;
  const r = renderOf(doc);
  // geometry and materials: rebuilt when the bodies, appearances or ground/light change
  const contentKey = JSON.stringify([r.bodies, r.printed, r.layerHeight, r.ground, r.groundColor, r.groundRoughness, r.keyLight, r.keyIntensity, r.keyAzimuth, r.keyElevation, doc.material, doc.color, inCanvas ? [] : sel]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const content = useMemo(() => buildContent(bodies, doc, { shadows: true, highlight: inCanvas ? [] : sel }), [bodies, contentKey]);
  useEffect(() => () => content.dispose(), [content]);
  useEffect(() => {
    applyEnvironment(scene, r, hdriName, false);
    gl.toneMapping = toneMappingOf(r.tone);
    gl.toneMappingExposure = r.exposure;
    if (r.background === 'transparent') scene.background = null;
  }, [scene, gl, r.env, r.brightness, r.rotation, r.background, r.bgColor, r.tone, r.exposure, hdriName]); // eslint-disable-line react-hooks/exhaustive-deps
  // camera lens
  useEffect(() => {
    camera.fov = r.fov;
    const { center } = boundsOf(bodies);
    camera.focusDistance = r.focus > 0 ? r.focus : camera.position.distanceTo(center);
    camera.fStop = r.dof ? Math.max(0.5, r.fStop) : 1e6;
    camera.apertureBlades = r.dof ? 6 : 0;
    camera.updateProjectionMatrix();
  }, [camera, r.fov, r.focus, r.dof, r.fStop, bodies]);
  return (
    <primitive
      object={content.group}
      onClick={(e: { stopPropagation: () => void; delta: number; object: { userData: { cadBody?: number } }; shiftKey?: boolean; nativeEvent: MouseEvent }) => {
        if (e.delta > 4) return;
        const i = e.object.userData.cadBody;
        if (i === undefined) return;
        e.stopPropagation();
        const cur = useRenderUI.getState().sel;
        useRenderUI.setState({ sel: e.nativeEvent.shiftKey ? (cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i]) : [i] });
      }}
    />
  );
}
const EMPTY: BodyMesh[] = [];

/** In-canvas render: the view path traced progressively (Fusion's "In-canvas render"). */
function LivePathTracer() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene) as Scene;
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const size = useThree((s) => s.size);
  const doc = useCadStore((s) => s.doc);
  const bodies = useCadStore((s) => s.build?.bodies);
  const hdriName = useRenderUI((s) => s.hdriName);
  const pt = useRef<WebGLPathTracer | null>(null);
  const ready = useRef(false);
  const r = renderOf(doc);
  const total = QUALITY[r.liveQuality].samples;
  useEffect(() => {
    const p = newPathTracer(gl, true);
    pt.current = p;
    return () => { p.dispose(); pt.current = null; ready.current = false; useRenderUI.setState({ liveSamples: 0 }); };
  }, [gl]);
  // (re)load the scene into the path tracer after changes settle
  useEffect(() => {
    ready.current = false;
    const t = setTimeout(() => {
      const p = pt.current;
      if (!p) return;
      p.bounces = QUALITY[r.liveQuality].bounces;
      p.transmissiveBounces = transmissiveBouncesFor(p.bounces);
      p.setScene(scene, camera);
      ready.current = true;
    }, 300);
    return () => clearTimeout(t);
  }, [doc.render, doc.material, doc.color, bodies, hdriName, scene, camera, r.liveQuality]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!controls) return;
    const onChange = () => pt.current?.updateCamera();
    controls.addEventListener('change', onChange);
    return () => controls.removeEventListener('change', onChange);
  }, [controls]);
  useEffect(() => { pt.current?.updateCamera(); }, [size.width, size.height]);
  useFrame(() => {
    const p = pt.current;
    if (!p || !ready.current) { gl.render(scene, camera); return; }
    p.pausePathTracing = p.samples >= total;
    p.renderSample();
    const n = Math.min(total, Math.floor(p.samples));
    if (n !== useRenderUI.getState().liveSamples) useRenderUI.setState({ liveSamples: n });
  }, 1);
  return null;
}

function ViewBinder() {
  const camera = useThree((s) => s.camera) as PhysicalCamera;
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const bodies = useCadStore((s) => s.build?.bodies) ?? EMPTY;
  const framed = useRef(false);
  useEffect(() => { view.camera = camera; view.controls = controls; return () => { view.camera = null; view.controls = null; }; }, [camera, controls]);
  // frame the model once the camera and controls exist and the model is there
  useEffect(() => {
    if (framed.current || !controls || !bodies.length) return;
    framed.current = true;
    fitCamera(bodies);
  }, [controls, bodies]);
  return null;
}

/** The part of the view the render will show (Fusion shows the render region the same way). */
function RenderFrame({ aspect }: { aspect: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const va = box.w / Math.max(1, box.h);
  const fw = aspect > va ? box.w : box.h * aspect, fh = aspect > va ? box.w / aspect : box.h;
  return (
    <div ref={ref} className="pointer-events-none absolute inset-0 overflow-hidden" data-testid="render-frame">
      {box.w > 0 && <div className="absolute border-2 border-dashed border-accent-hi/80" style={{ left: (box.w - fw) / 2, top: (box.h - fh) / 2, width: fw, height: fh, boxShadow: '0 0 0 9999px rgba(0,0,0,.35)' }} />}
    </div>
  );
}

/** Shown instead of an empty grey view: says what Render shows and how to get there. */
function NothingToRender() {
  const building = useCadStore((s) => s.building);
  const nFeat = useCadStore((s) => s.doc.features.length);
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-page/70 p-6" data-testid="render-empty">
      <div className="max-w-[420px] rounded-[12px] border border-line bg-surface p-5 text-center shadow-lg">
        <Ico name="render" size={28} />
        <div className="mt-2 text-[15px] font-extrabold text-ink">{building ? 'Building the part…' : 'Nothing to render yet'}</div>
        {!building && (
          <>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
              Render shows the solid part from CAD. {nFeat ? 'Your part has no solid body yet: ' : ''}Sketch a profile in the Part Studio, then Extrude or Revolve it, and come back here.
            </p>
            <button type="button" data-testid="render-open-part" onClick={() => useAppStore.getState().setWorkspace('cad')} className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-extrabold text-white hover:bg-accent-hi">
              <Ico name="cube" size={15} /> Open Part Studio
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function Viewport({ showFrame }: { showFrame: boolean }) {
  const inCanvas = useRenderUI((s) => s.inCanvas);
  const liveSamples = useRenderUI((s) => s.liveSamples);
  const doc = useCadStore((s) => s.doc);
  const hasBody = useCadStore((s) => (s.build?.bodies.length ?? 0) > 0);
  const r = renderOf(doc);
  const camera = useMemo(() => {
    const c = new PhysicalCamera(35, 1, 0.1, 50000);
    c.up.set(0, 0, 1);
    c.position.set(120, -160, 110);
    return c;
  }, []);
  return (
    <main className="relative min-w-0 flex-1" style={r.background === 'transparent' ? { background: 'repeating-conic-gradient(#3a3440 0 25%, #2a2430 0 50%) 0 0 / 20px 20px' } : { background: '#120d18' }}>
      <Canvas
        className="!absolute inset-0"
        data-testid="render-canvas"
        camera={camera}
        shadows={{ type: PCFSoftShadowMap }}
        dpr={[1, 2]}
        gl={{ antialias: true, preserveDrawingBuffer: true, alpha: true }}
        onPointerMissed={(e) => { if (e.type === 'click') useRenderUI.setState({ sel: [] }); }}
      >
        <Content />
        {inCanvas && <LivePathTracer />}
        <OrbitControls makeDefault enableDamping={false} screenSpacePanning />
        <ViewBinder />
      </Canvas>
      {showFrame && hasBody && <RenderFrame aspect={r.width / Math.max(1, r.height)} />}
      {!hasBody && <NothingToRender />}
      {inCanvas && (
        <div className="absolute left-3 top-3 rounded-[9px] border border-line bg-surface/90 px-3 py-1.5 font-mono text-[12px] text-muted backdrop-blur" data-testid="render-live-status">
          {liveSamples > 0 ? <>In-canvas render: {liveSamples} / {QUALITY[r.liveQuality].samples} samples</> : 'In-canvas render: preparing the ray tracer (the first sample can take several seconds)…'}
        </div>
      )}
    </main>
  );
}

// ---------------------------------------------------------------- panels
function BodiesBrowser() {
  const bodies = useCadStore((s) => s.build?.bodies) ?? EMPTY;
  const doc = useCadStore((s) => s.doc);
  const sel = useRenderUI((s) => s.sel);
  const r = renderOf(doc);
  return (
    <aside className="flex w-[230px] shrink-0 flex-col overflow-y-auto border-r border-line bg-surface p-2" data-testid="render-bodies">
      <div className="mb-1 flex items-center justify-between text-[11px] font-extrabold uppercase tracking-[1px] text-faint">
        <span>Bodies</span>
        <button type="button" className="text-[11px] font-semibold normal-case tracking-normal text-accent-soft hover:underline" onClick={() => useRenderUI.setState({ sel: bodies.map((_, i) => i) })}>Select all</button>
      </div>
      {!bodies.length && <p className="m-0 text-[12px] text-muted">No bodies yet.</p>}
      {bodies.map((b, i) => {
        const a = resolveAppearance(r.bodies[i]?.appearance, r.bodies[i]?.over, doc.material, doc.color);
        return (
          <button
            key={i} type="button" data-testid={`render-body-${i}`}
            onClick={(e) => { const cur = useRenderUI.getState().sel; useRenderUI.setState({ sel: e.shiftKey ? (cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i]) : [i] }); }}
            className={`flex items-center gap-2 rounded-ui-sm px-1.5 py-1 text-left text-[12.5px] ${sel.includes(i) ? 'bg-accent/25 text-ink' : 'hover:bg-surface-3'}`}
          >
            <Swatch a={a} size={18} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{bodies.length === 1 ? doc.name : `Body ${i + 1}`}</span>
              <span className="block truncate text-[10.5px] text-faint">{a.name}{r.bodies[i]?.over ? ' (edited)' : ''}</span>
            </span>
            <span className="font-mono text-[10px] text-faint">{(b.volume / 1000).toFixed(1)} cm³</span>
          </button>
        );
      })}
      <p className="mt-2 text-[11px] leading-snug text-faint">Click a body here or in the view (Shift adds), then pick an appearance.</p>
    </aside>
  );
}

function AppearancePanel() {
  const doc = useCadStore((s) => s.doc);
  const nBodies = useCadStore((s) => s.build?.bodies.length ?? 0);
  const sel = useRenderUI((s) => s.sel);
  const [q, setQ] = useState('');
  const r = renderOf(doc);
  const targets = sel.length ? sel : Array.from({ length: nBodies }, (_, i) => i);
  const inUse = useMemo(() => {
    const m = new Map<string, { a: Appearance; n: number }>();
    for (let i = 0; i < nBodies; i++) {
      const a = resolveAppearance(r.bodies[i]?.appearance, undefined, doc.material, doc.color);
      const k = a.id || '(default)';
      m.set(k, { a, n: (m.get(k)?.n ?? 0) + 1 });
    }
    return [...m.values()];
  }, [r.bodies, nBodies, doc.material, doc.color]);
  const one = sel.length === 1 ? sel[0]! : null;
  const cur = one !== null ? resolveAppearance(r.bodies[one]?.appearance, r.bodies[one]?.over, doc.material, doc.color) : null;
  const ql = q.trim().toLowerCase();
  return (
    <div data-testid="render-appearance">
      <p className="m-0 mb-2 text-[11.5px] text-muted">{sel.length ? `Applies to ${sel.length} selected bod${sel.length === 1 ? 'y' : 'ies'}.` : 'Nothing selected: applies to all bodies.'}</p>
      <H>In this design</H>
      <div className="flex flex-col gap-0.5">
        {inUse.map(({ a, n }) => (
          <div key={a.id || 'def'} className="flex items-center gap-2 text-[12px]"><Swatch a={a} size={18} /><span className="min-w-0 flex-1 truncate">{a.name}</span><span className="text-faint">{n}×</span></div>
        ))}
      </div>
      {cur && one !== null && (
        <>
          <H>Edit appearance (body {one + 1})</H>
          <Row label="Colour"><input type="color" data-testid="render-edit-color" value={cur.color} onChange={(e) => tweakAppearance(one, { color: e.target.value })} className="h-6 w-10 rounded border border-line bg-transparent" /></Row>
          <Row label="Roughness"><Slider value={cur.roughness} min={0} max={1} step={0.01} onChange={(v) => tweakAppearance(one, { roughness: v })} fmt={(v) => v.toFixed(2)} /></Row>
          <Row label="Metallic"><Slider value={cur.metalness} min={0} max={1} step={0.01} onChange={(v) => tweakAppearance(one, { metalness: v })} fmt={(v) => v.toFixed(2)} /></Row>
          <Row label="Clear coat"><Slider value={cur.clearcoat ?? 0} min={0} max={1} step={0.01} onChange={(v) => tweakAppearance(one, { clearcoat: v })} fmt={(v) => v.toFixed(2)} /></Row>
          <Row label="Transparency"><Slider value={cur.transmission ?? 0} min={0} max={1} step={0.01} onChange={(v) => tweakAppearance(one, { transmission: v })} fmt={(v) => v.toFixed(2)} /></Row>
          <button type="button" className="mt-1 text-[11.5px] font-semibold text-accent-soft hover:underline" onClick={() => setRender({ bodies: { ...r.bodies, [one]: { appearance: r.bodies[one]?.appearance } } }, true, 'Reset appearance')}>Reset edits</button>
        </>
      )}
      <H>Library</H>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search appearances…" className={`${inp} mb-1 w-full`} data-testid="render-appearance-search" />
      <button type="button" className="mb-1 text-[11.5px] font-semibold text-accent-soft hover:underline" onClick={() => assignAppearance(targets, undefined)} title="Use the look of the part's physical material">Use material default</button>
      {APPEARANCE_GROUPS.map((g) => {
        const items = APPEARANCES.filter((a) => a.group === g && (!ql || a.name.toLowerCase().includes(ql)));
        if (!items.length) return null;
        return (
          <div key={g}>
            <div className="mt-2 text-[11px] font-bold text-muted">{g}</div>
            <div className="grid grid-cols-1 gap-0.5">
              {items.map((a) => (
                <button key={a.id} type="button" data-testid={`appearance-${a.id}`} disabled={!nBodies} onClick={() => assignAppearance(targets, a.id)} className="flex items-center gap-2 rounded-md px-1 py-0.5 text-left text-[12px] hover:bg-surface-3 disabled:opacity-40" title={`Apply ${a.name}`}>
                  <Swatch a={a} size={20} /><span className="truncate">{a.name}</span>
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ScenePanel() {
  const doc = useCadStore((s) => s.doc);
  const hdriName = useRenderUI((s) => s.hdriName);
  const fileRef = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const r = renderOf(doc);
  const set = (p: Partial<CadRenderSettings>) => setRender(p);
  const loadHdr = async (f: File) => {
    setErr(null);
    try {
      const ext = f.name.toLowerCase().split('.').pop();
      const buf = await f.arrayBuffer();
      let tex: DataTexture;
      if (ext === 'exr') {
        const { EXRLoader } = await import('three/addons/loaders/EXRLoader.js');
        const d = new EXRLoader().parse(buf);
        tex = new DataTexture(d.data as never, d.width, d.height, RGBAFormat, d.type === FloatType ? FloatType : HalfFloatType);
      } else {
        const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js');
        const d = new HDRLoader().parse(buf);
        if (!d) throw new Error('Not a Radiance .hdr file.');
        tex = new DataTexture(d.data as never, d.width, d.height, RGBAFormat, d.type);
      }
      tex.minFilter = tex.magFilter = LinearFilter;
      tex.flipY = true;
      tex.needsUpdate = true;
      loadedHdris.set(f.name, tex);
      useRenderUI.setState({ hdriName: f.name });
      set({ env: 'hdri' });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div data-testid="render-scene">
      <H>Environment</H>
      <Row label="Environment">
        <select data-testid="render-env" value={r.env} onChange={(e) => { const v = e.target.value as CadRenderSettings['env']; if (v === 'hdri' && !hdriName) fileRef.current?.click(); else set({ env: v }); }} className={`${inp} flex-1`}>
          {ENV_PRESETS.map(([k, l]) => <option key={k} value={k}>{k === 'hdri' && hdriName ? `HDR: ${hdriName}` : l}</option>)}
        </select>
      </Row>
      <button type="button" className="text-[11.5px] font-semibold text-accent-soft hover:underline" onClick={() => fileRef.current?.click()}>Load HDR / EXR environment…</button>
      <input ref={fileRef} type="file" accept=".hdr,.exr" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void loadHdr(f); e.target.value = ''; }} />
      {r.env === 'hdri' && !hdriName && <p className="m-0 text-[11px] text-warn">The HDR image is not saved in the part file: load it again (Soft Studio is used meanwhile).</p>}
      {err && <p className="m-0 text-[11px] text-err">{err}</p>}
      <Row label="Brightness"><Slider testid="render-brightness" value={r.brightness} min={0} max={4} step={0.05} onChange={(brightness) => set({ brightness })} fmt={(v) => `${v.toFixed(2)}×`} /></Row>
      <Row label="Rotation"><Slider value={r.rotation} min={0} max={360} step={1} onChange={(rotation) => set({ rotation })} fmt={(v) => `${v}°`} /></Row>
      <Row label="Background">
        <select data-testid="render-bg" value={r.background} onChange={(e) => set({ background: e.target.value as CadRenderSettings['background'] })} className={`${inp} flex-1`}>
          <option value="environment">Environment</option>
          <option value="color">Solid colour</option>
          <option value="transparent">Transparent</option>
        </select>
        {r.background === 'color' && <input type="color" value={r.bgColor} onChange={(e) => set({ bgColor: e.target.value })} className="h-6 w-10 rounded border border-line bg-transparent" />}
      </Row>
      <H>Printed look</H>
      <Check testid="render-printed" checked={r.printed} onChange={(printed) => set({ printed })} label="Layer lines like a 3D print" />
      {r.printed && (
        <Row label="Layer height" hint="The layer height you print at. Lines start at the bottom of the part.">
          <Slider testid="render-layer-height" value={r.layerHeight} min={0.04} max={0.6} step={0.01} onChange={(layerHeight) => set({ layerHeight })} fmt={(v) => `${v.toFixed(2)} mm`} />
        </Row>
      )}
      <H>Ground</H>
      <Check testid="render-ground" checked={r.ground} onChange={(ground) => set({ ground })} label="Ground plane (shadows and reflections)" />
      {r.ground && (
        <>
          <Row label="Colour"><input type="color" value={r.groundColor} onChange={(e) => set({ groundColor: e.target.value })} className="h-6 w-10 rounded border border-line bg-transparent" /></Row>
          <Row label="Reflections" hint="Left: mirror-like floor. Right: matte floor."><Slider value={1 - r.groundRoughness} min={0} max={1} step={0.01} onChange={(v) => set({ groundRoughness: 1 - v })} fmt={(v) => `${Math.round(v * 100)}%`} /></Row>
        </>
      )}
      <H>Key light</H>
      <Check checked={r.keyLight} onChange={(keyLight) => set({ keyLight })} label="Key light (sun) in addition to the environment" />
      {r.keyLight && (
        <>
          <Row label="Intensity"><Slider value={r.keyIntensity} min={0} max={8} step={0.1} onChange={(keyIntensity) => set({ keyIntensity })} /></Row>
          <Row label="Direction"><Slider value={r.keyAzimuth} min={-180} max={180} step={1} onChange={(keyAzimuth) => set({ keyAzimuth })} fmt={(v) => `${v}°`} /></Row>
          <Row label="Height"><Slider value={r.keyElevation} min={5} max={90} step={1} onChange={(keyElevation) => set({ keyElevation })} fmt={(v) => `${v}°`} /></Row>
        </>
      )}
      <H>Camera</H>
      <Row label="Field of view"><Slider testid="render-fov" value={r.fov} min={10} max={90} step={1} onChange={(fov) => set({ fov })} fmt={(v) => `${v}°`} /></Row>
      <Row label="Exposure"><Slider value={r.exposure} min={0.2} max={3} step={0.05} onChange={(exposure) => set({ exposure })} fmt={(v) => v.toFixed(2)} /></Row>
      <Row label="Tone mapping">
        <select value={r.tone} onChange={(e) => set({ tone: e.target.value as CadRenderSettings['tone'] })} className={`${inp} flex-1`}>
          <option value="aces">Filmic (ACES)</option>
          <option value="agx">AgX</option>
          <option value="neutral">Neutral</option>
        </select>
      </Row>
      <Check testid="render-dof" checked={r.dof} onChange={(dof) => set({ dof })} label="Depth of field (path traced renders)" />
      {r.dof && (
        <>
          <Row label="Focus distance" hint="0 = focus on the model centre"><input type="number" min={0} step={1} value={r.focus} onChange={(e) => set({ focus: Math.max(0, +e.target.value || 0) })} className={`${inp} w-20`} /><span className="text-faint">mm</span></Row>
          <Row label="Aperture"><Slider value={r.fStop} min={0.5} max={32} step={0.5} onChange={(fStop) => set({ fStop })} fmt={(v) => `f/${v}`} /></Row>
        </>
      )}
    </div>
  );
}

function ViewsPanel() {
  const doc = useCadStore((s) => s.doc);
  const bodies = useCadStore((s) => s.build?.bodies) ?? EMPTY;
  const r = renderOf(doc);
  const [name, setName] = useState('');
  const save = () => {
    const cam = view.camera, ctl = view.controls;
    if (!cam) return;
    const n = name.trim() || `View ${r.views.length + 1}`;
    const v = { name: n, pos: cam.position.toArray() as [number, number, number], target: (ctl?.target ?? new Vector3()).toArray() as [number, number, number], fov: r.fov };
    setRender({ views: [...r.views.filter((x) => x.name !== n), v] }, true, 'Save named view');
    setName('');
  };
  const restore = (i: number) => {
    const v = r.views[i], cam = view.camera, ctl = view.controls;
    if (!v || !cam) return;
    cam.position.set(...v.pos);
    if (ctl) { ctl.target.set(...v.target); ctl.update(); } else cam.lookAt(new Vector3(...v.target));
    if (v.fov !== r.fov) setRender({ fov: v.fov });
  };
  return (
    <div data-testid="render-views">
      <H>Named views</H>
      <div className="flex gap-1">
        <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} placeholder={`View ${r.views.length + 1}`} className={`${inp} flex-1`} data-testid="render-view-name" />
        <button type="button" onClick={save} className="rounded-md bg-accent px-2 py-0.5 text-[12px] font-bold text-white" data-testid="render-view-save">Save view</button>
      </div>
      <div className="mt-2 flex flex-col gap-0.5">
        {!r.views.length && <p className="m-0 text-[12px] text-muted">No saved views yet. Orbit to a view you like and save it.</p>}
        {r.views.map((v, i) => (
          <div key={v.name} className="flex items-center gap-1 rounded-md px-1 py-0.5 text-[12.5px] hover:bg-surface-3">
            <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => restore(i)} data-testid={`render-view-${i}`}><Ico name="camera" size={14} /><span className="truncate">{v.name}</span></button>
            <button type="button" aria-label={`Delete ${v.name}`} className="text-faint hover:text-err" onClick={() => setRender({ views: r.views.filter((_, j) => j !== i) }, true, 'Delete named view')}><Ico name="close" size={12} /></button>
          </div>
        ))}
      </div>
      <H>Standard</H>
      <button type="button" className="text-[12px] font-semibold text-accent-soft hover:underline" onClick={() => fitCamera(bodies)}>Home (fit the model)</button>
    </div>
  );
}

const SIZES: Array<[string, number, number]> = [['HD 1280 × 720', 1280, 720], ['Full HD 1920 × 1080', 1920, 1080], ['Square 1080 × 1080', 1080, 1080], ['Portrait 1080 × 1350', 1080, 1350], ['4K 3840 × 2160', 3840, 2160]];

function RenderPanel({ onRender, busy }: { onRender: () => void; busy: boolean }) {
  const doc = useCadStore((s) => s.doc);
  const r = renderOf(doc);
  const set = (p: Partial<CadRenderSettings>) => setRender(p);
  const preset = SIZES.find(([, w, h]) => w === r.width && h === r.height)?.[0] ?? 'custom';
  return (
    <div data-testid="render-output">
      <H>Image size</H>
      <Row label="Preset">
        <select value={preset} onChange={(e) => { const s = SIZES.find(([l]) => l === e.target.value); if (s) set({ width: s[1], height: s[2] }); }} className={`${inp} flex-1`} data-testid="render-size">
          {SIZES.map(([l]) => <option key={l} value={l}>{l}</option>)}
          <option value="custom">Custom</option>
        </select>
      </Row>
      <Row label="Width × height">
        <input type="number" min={16} max={8192} value={r.width} onChange={(e) => set({ width: Math.max(16, Math.min(8192, +e.target.value || 16)) })} className={`${inp} w-[70px]`} data-testid="render-width" />
        <span className="text-faint">×</span>
        <input type="number" min={16} max={8192} value={r.height} onChange={(e) => set({ height: Math.max(16, Math.min(8192, +e.target.value || 16)) })} className={`${inp} w-[70px]`} data-testid="render-height" />
      </Row>
      <H>Quality</H>
      <Row label="Render quality">
        <select value={r.quality} onChange={(e) => set({ quality: e.target.value as Quality })} className={`${inp} flex-1`} data-testid="render-quality">
          {(Object.keys(QUALITY) as Quality[]).map((k) => <option key={k} value={k}>{QUALITY[k].label}</option>)}
        </select>
      </Row>
      <Row label="In-canvas stops at">
        <select value={r.liveQuality} onChange={(e) => set({ liveQuality: e.target.value as CadRenderSettings['liveQuality'] })} className={`${inp} flex-1`}>
          {(['standard', 'high', 'final'] as const).map((k) => <option key={k} value={k}>{QUALITY[k].label}</option>)}
        </select>
      </Row>
      <Check testid="render-denoise" checked={r.denoise} onChange={(denoise) => set({ denoise })} label="Denoise the finished image (smooths grain)" />
      <H>File</H>
      <Row label="Format">
        <select value={r.format} onChange={(e) => set({ format: e.target.value as 'png' | 'jpeg' })} className={`${inp} flex-1`} data-testid="render-format">
          <option value="png">PNG</option>
          <option value="jpeg">JPEG</option>
        </select>
      </Row>
      <Check checked={r.transparent} onChange={(transparent) => set({ transparent })} label="Transparent background (PNG)" />
      <button type="button" disabled={busy} onClick={onRender} className="mt-3 w-full rounded-lg bg-accent px-3 py-1.5 text-[13px] font-bold text-white disabled:opacity-40" data-testid="render-start">
        Render {r.width} × {r.height}
      </button>
      <p className="mt-1 text-[11px] leading-snug text-faint">Renders the current view. The result goes to the Render Gallery, where you save it to a file.</p>
    </div>
  );
}

function GalleryPanel() {
  const gallery = useRenderUI((s) => s.gallery);
  const save = (i: number) => {
    const g = gallery[i];
    if (!g) return;
    const png = g.blob.type === 'image/png';
    void saveBlobAs(g.name, g.blob, g.blob.type, { description: png ? 'PNG image' : 'JPEG image', extensions: [png ? '.png' : '.jpg'] });
  };
  return (
    <div data-testid="render-gallery">
      <H>Render gallery (this session)</H>
      {!gallery.length && <p className="m-0 text-[12px] text-muted">No renders yet.</p>}
      <div className="flex flex-col gap-2">
        {gallery.map((g, i) => (
          <div key={g.url} className="rounded-lg border border-line p-1.5">
            <img src={g.url} alt={g.name} className="block w-full rounded" />
            <div className="mt-1 flex items-center gap-1 text-[11.5px]">
              <span className="min-w-0 flex-1 truncate text-muted">{g.w} × {g.h} · {new Date(g.time).toLocaleTimeString()}</span>
              <button type="button" className="rounded-md bg-accent px-2 py-0.5 font-bold text-white" onClick={() => save(i)} data-testid={`render-gallery-save-${i}`}>Save image…</button>
              <button type="button" aria-label="Remove" className="text-faint hover:text-err" onClick={() => { URL.revokeObjectURL(g.url); useRenderUI.setState({ gallery: gallery.filter((_, j) => j !== i) }); }}><Ico name="close" size={13} /></button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- workspace
export function RenderWorkspace() {
  const [panel, setPanel] = useState<Panel>('appearance');
  const inCanvas = useRenderUI((s) => s.inCanvas);
  const hasBody = useCadStore((s) => (s.build?.bodies.length ?? 0) > 0);
  const [job, setJob] = useState<{ job: RenderJob; samples: number; total: number; preview: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const toggle = (p: Panel) => setPanel(p);

  const startRender = async () => {
    const s = useCadStore.getState();
    const bodies = s.build?.bodies ?? [];
    if (!bodies.length || !view.camera) return;
    setErr(null);
    setNote(null);
    const r = renderOf(s.doc);
    const j: RenderJob = { cancelled: false };
    setJob({ job: j, samples: 0, total: QUALITY[r.quality].samples, preview: null });
    // the in-canvas path tracer and the final render would compete for the GPU
    const wasLive = useRenderUI.getState().inCanvas;
    if (wasLive) useRenderUI.setState({ inCanvas: false });
    try {
      let lastPreview = 0;
      const { canvas, samples, total, stoppedEarly } = await renderImage(s.doc, bodies, view.camera, useRenderUI.getState().hdriName, j, (p) => {
        const now = performance.now();
        if (now - lastPreview > 400 || p.samples >= p.total) {
          lastPreview = now;
          setJob((cur) => (cur ? { ...cur, samples: Math.floor(p.samples), total: p.total, preview: p.canvas.toDataURL('image/jpeg', 0.7) } : cur));
        }
      });
      // "Stop and keep" also lands here: the image so far goes to the gallery
      {
        const blob = await canvasBlob(canvas, r.format);
        const ext = r.format === 'png' ? 'png' : 'jpg';
        const item = { url: URL.createObjectURL(blob), name: `${safeName(s.doc.name)}-render.${ext}`, w: canvas.width, h: canvas.height, time: Date.now(), blob };
        useRenderUI.setState({ gallery: [item, ...useRenderUI.getState().gallery] });
        setPanel('gallery');
        if (stoppedEarly) setNote(stoppedEarlyNote(samples, total, RENDER_LIMIT_MIN));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setJob(null);
      if (wasLive) useRenderUI.setState({ inCanvas: true });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="render-workspace">
      <div className="flex shrink-0 items-start gap-0.5 overflow-x-auto border-b border-line bg-surface px-2 py-1" data-testid="render-toolbar">
        <Group title="Setup">
          <TB label="Appearance" icon="material" testid="render-tb-appearance" active={panel === 'appearance'} onClick={() => toggle('appearance')} title="Appearance (A): assign realistic materials to bodies" />
          <TB label="Scene Settings" icon="scene" testid="render-tb-scene" active={panel === 'scene'} onClick={() => toggle('scene')} title="Environment, background, ground, light and camera" />
          <TB label="Named Views" icon="camera" testid="render-tb-views" active={panel === 'views'} onClick={() => toggle('views')} title="Save and restore camera views" />
        </Group>
        <Sep />
        <Group title="In-Canvas Render">
          <TB label={inCanvas ? 'Stop' : 'In-Canvas Render'} icon={inCanvas ? 'pause' : 'shaderendered'} testid="render-tb-incanvas" active={inCanvas} disabled={!hasBody || !!job} onClick={() => useRenderUI.setState({ inCanvas: !inCanvas })} title="Path trace the view progressively (ray traced reflections, glass and soft shadows)" />
        </Group>
        <Sep />
        <Group title="Render">
          <TB label="Render" icon="render" testid="render-tb-render" active={panel === 'render'} disabled={!hasBody} onClick={() => toggle('render')} title="Render the view to an image" />
          <TB label="Render Gallery" icon="image" testid="render-tb-gallery" active={panel === 'gallery'} onClick={() => toggle('gallery')} title="Renders of this session: save them as image files" />
        </Group>
      </div>
      <div className="flex min-h-0 flex-1">
        <BodiesBrowser />
        <Viewport showFrame={panel === 'render'} />
        <aside className="w-[300px] shrink-0 overflow-y-auto border-l border-line bg-surface p-3" data-testid="render-panel">
          {panel === 'appearance' && <AppearancePanel />}
          {panel === 'scene' && <ScenePanel />}
          {panel === 'views' && <ViewsPanel />}
          {panel === 'render' && <RenderPanel onRender={() => void startRender()} busy={!!job} />}
          {panel === 'gallery' && <GalleryPanel />}
          {err && <p className="mt-2 text-[12px] text-err" role="alert">{err}</p>}
          {note && <p className="mt-2 text-[12px] text-warn" role="status" data-testid="render-stopped-early">{note}</p>}
        </aside>
      </div>
      {job && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55" data-testid="render-progress">
          <div role="dialog" aria-modal="true" aria-label="Rendering" className="w-[min(720px,90vw)] rounded-xl border border-line-strong bg-surface p-3 shadow-2xl">
            <div className="mb-2 flex items-center justify-between text-[13px] font-bold">
              <span>Rendering… {job.total > 1 ? `${job.samples} / ${job.total} samples` : ''}</span>
              <button type="button" className="rounded-md border border-line px-2 py-0.5 text-[12px]" onClick={() => { job.job.cancelled = true; }} data-testid="render-cancel">Stop and keep</button>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-surface-3"><div className="h-full bg-accent" style={{ width: `${Math.round((job.samples / Math.max(1, job.total)) * 100)}%` }} /></div>
            {job.preview && <img src={job.preview} alt="Render preview" className="mt-2 max-h-[60vh] w-full rounded object-contain" />}
          </div>
        </div>
      )}
    </div>
  );
}

