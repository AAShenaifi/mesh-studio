// Section view and surface analysis: what the 3D view draws, and the panel that controls it.
import { useEffect, useMemo, type ReactNode } from 'react';
import { BufferGeometry, CanvasTexture, Color, DoubleSide, Float32BufferAttribute, RepeatWrapping, Vector3, type WebGLProgramParametersWithUniforms } from 'three';
import { useCadStore } from '../cadStore';
import { analysisAreas, curvRange, ensureCurvature, lowest, sectionCut, sectionFrame, sectionRange, smallestHollow, useInspect, type Analysis } from '../inspect';
import { Ico } from '../../ui/Ico';
import { SwitchInput } from '../../ui/primitives';
import { AxisSelect } from './FeatureEditor';

let hatch: CanvasTexture | null = null;
export function hatchTexture() {
  if (hatch) return hatch;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#d8894a';
  g.fillRect(0, 0, 64, 64);
  g.strokeStyle = '#7a4420';
  g.lineWidth = 6;
  for (const x of [-64, 0, 64]) { g.beginPath(); g.moveTo(x - 8, 72); g.lineTo(x + 72, -8); g.stroke(); }
  hatch = new CanvasTexture(c);
  hatch.wrapS = hatch.wrapT = RepeatWrapping;
  hatch.anisotropy = 4;
  return hatch;
}

function useCuts() {
  const bodies = useCadStore((s) => s.build?.bodies);
  const { section, plane, face, offset } = useInspect();
  return useMemo(() => {
    if (!section || !bodies) return [];
    const { n, base } = sectionFrame({ plane, face, flip: false });
    return bodies.map((b) => sectionCut(b, n, base + offset));
  }, [bodies, section, plane, face, offset]);
}

/** The cut faces, hatched. They also stop clicks from reaching what is behind them. */
export function SectionCaps() {
  const cuts = useCuts();
  const bodies = useCadStore((s) => s.build?.bodies);
  const geos = useMemo(() => {
    const d = Math.max(10, ...(bodies ?? []).map((b) => Math.hypot(b.bbox[1][0] - b.bbox[0][0], b.bbox[1][1] - b.bbox[0][1], b.bbox[1][2] - b.bbox[0][2])));
    return cuts.map((c) => {
      const fill = new BufferGeometry();
      fill.setAttribute('position', new Float32BufferAttribute(c.triangles, 3));
      fill.setAttribute('uv', new Float32BufferAttribute(c.uvs.map((x) => (x * 30) / d), 2));
      const line = new BufferGeometry();
      line.setAttribute('position', new Float32BufferAttribute(c.outline, 3));
      return { fill, line };
    });
  }, [cuts, bodies]);
  useEffect(() => () => geos.forEach((g) => { g.fill.dispose(); g.line.dispose(); }), [geos]);
  return (
    <>
      {geos.map((g, i) => (
        <group key={i} name={`section-${i}`}>
          <mesh geometry={g.fill} onClick={(e) => e.stopPropagation()} onPointerMove={(e) => e.stopPropagation()}>
            <meshBasicMaterial map={hatchTexture()} side={DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
          </mesh>
          <lineSegments geometry={g.line} raycast={() => {}} userData={{ sectionLine: true }}>
            <lineBasicMaterial color="#ffd166" />
          </lineSegments>
        </group>
      ))}
    </>
  );
}

const COL = { good: '#4fbf74', bad: '#ef5b5b', other: '#5a8dee', flat: '#8e8a99', bed: '#8e8a99' };

/** Colours the part by angle, curvature or reflected stripes (per pixel). */
export function useAnalysisMaterial() {
  const s = useInspect();
  const build = useCadStore((x) => x.build);
  const bodies = build?.bodies;
  const bed = useMemo(() => (bodies?.length ? Math.min(...bodies.map(lowest)) : 0), [bodies]);
  const range = useMemo(() => (s.analysis === 'curvature' && s.curvData && s.curv !== 'tool' ? curvRange(s.curvData, s.curv) : 1), [s.analysis, s.curvData, s.curv]);
  const uniforms = useMemo(() => ({
    uPull: { value: new Vector3(0, 0, 1) }, uLimit: { value: 0 }, uBed: { value: 0 }, uRange: { value: 1 }, uTool: { value: 1 }, uStripes: { value: 12 },
    cGood: { value: new Color(COL.good) }, cBad: { value: new Color(COL.bad) }, cOther: { value: new Color(COL.other) }, cFlat: { value: new Color(COL.flat) },
  }), []);
  if (s.analysis === 'overhang') uniforms.uPull.value.set(0, 0, 1);
  else uniforms.uPull.value.set(...s.pull).normalize();
  uniforms.uLimit.value = s.analysis === 'overhang' ? s.overhang : s.draft;
  uniforms.uBed.value = bed;
  uniforms.uRange.value = range;
  uniforms.uTool.value = 2 / Math.max(0.01, s.tool);
  uniforms.uStripes.value = s.stripes;
  const ready = s.analysis !== 'curvature' || (!!s.curvData && s.curvFor === build);
  const mode = !ready || s.analysis === 'none' ? 'none' : s.analysis === 'curvature' ? `curvature-${s.curv}` : s.analysis;
  const compile = useMemo(() => {
    const body: Record<string, string> = {
      draft: 'float a = degrees(asin(clamp(dot(normalize(vN0), uPull), -1.0, 1.0))); diffuseColor.rgb = a >= uLimit - 0.01 ? cGood : a <= -uLimit + 0.01 ? cOther : cBad;',
      overhang: 'float a = -degrees(asin(clamp(dot(normalize(vN0), uPull), -1.0, 1.0))); diffuseColor.rgb = a <= uLimit + 0.01 ? cGood : vP0.z < uBed + 0.02 ? cFlat : cBad;',
      'curvature-mean': 'float k = clamp((vCurv.x + vCurv.y) * 0.5 / uRange, -1.0, 1.0); diffuseColor.rgb = mix(cFlat, k < 0.0 ? cOther : cBad, abs(k));',
      'curvature-gauss': 'float k = clamp(vCurv.x * vCurv.y / uRange, -1.0, 1.0); diffuseColor.rgb = mix(cFlat, k < 0.0 ? cOther : cBad, abs(k));',
      'curvature-tool': 'diffuseColor.rgb = vCurv.x < -uTool * 1.001 ? cBad : vCurv.x < -1e-6 ? cGood : cFlat;',
      zebra: 'vec3 rz = reflect(normalize(vViewPosition) * -1.0, normal); float w = rz.y * uStripes; diffuseColor.rgb = vec3(mix(0.03, 1.0, smoothstep(0.5 - fwidth(w), 0.5 + fwidth(w), abs(fract(w) * 2.0 - 1.0))));',
    };
    return (sh: WebGLProgramParametersWithUniforms) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vN0; varying vec3 vP0; attribute vec2 curv; varying vec2 vCurv;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvN0 = normal; vP0 = position; vCurv = curv;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vN0; varying vec3 vP0; varying vec2 vCurv; uniform vec3 uPull, cGood, cBad, cOther, cFlat; uniform float uLimit, uBed, uRange, uTool, uStripes;')
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n{ ${body[mode] ?? ''} }`);
    };
  }, [mode, uniforms]);
  return { mode, compile };
}

const Btn = ({ on, onClick, children, testid, disabled, title }: { on: boolean; onClick: () => void; children: ReactNode; testid?: string; disabled?: boolean; title?: string }) => (
  <button type="button" data-testid={testid} title={title} disabled={disabled} aria-pressed={on} onClick={onClick} className={`rounded-md border px-1.5 py-1 text-[11.5px] font-bold disabled:opacity-35 ${on ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink'}`}>{children}</button>
);
const Key = ({ c, children }: { c: string; children: ReactNode }) => <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: c }} />{children}</span>;
const Num = ({ label, value, onChange, unit, min, max, step = 1, testid }: { label: string; value: number; onChange: (v: number) => void; unit: string; min: number; max: number; step?: number; testid?: string }) => (
  <label className="flex items-center justify-between gap-2 text-muted">
    {label}
    <span className="flex items-center gap-1"><input data-testid={testid} type="number" min={min} max={max} step={step} value={value} onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) onChange(Math.max(min, Math.min(max, v))); }} className="w-20 rounded border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-ink" /><span className="w-6 text-faint">{unit}</span></span>
  </label>
);
const cm2 = (a: number) => `${(a / 100).toFixed(2)} cm²`;

export function InspectPanel() {
  const s = useInspect();
  const build = useCadStore((x) => x.build);
  const dirty = useCadStore((x) => x.dirty);
  const bodies = build?.bodies;
  const picked = useCadStore((x) => x.selFaces[0]);
  const cuts = useCuts();
  const range = useMemo(() => (s.section && bodies ? sectionRange(bodies, s) : ([0, 1] as [number, number])), [bodies, s.section, s.plane, s.face]); // eslint-disable-line react-hooks/exhaustive-deps
  const areas = useMemo(() => (bodies?.length && (s.analysis === 'draft' || s.analysis === 'overhang') ? analysisAreas(bodies, s.analysis, s) : null), [bodies, s.analysis, s.pull, s.draft, s.overhang]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (s.analysis === 'curvature') ensureCurvature(); }, [s.analysis, build, dirty]);
  if (!s.section && s.analysis === 'none' && !s.measuring) return null;
  const pickedFlat = !!picked && !!bodies?.some((b) => b.faces.some((f) => f.type === 'PLANE' && Math.hypot(f.center[0] - picked.point[0], f.center[1] - picked.point[1], f.center[2] - picked.point[2]) < 1e-3));
  const measured = s.curvFor === build ? s.curvData : null;
  const hollow = measured && s.analysis === 'curvature' ? smallestHollow(measured) : null;
  const usePlane = (plane: 'XY' | 'XZ' | 'YZ') => { const r = sectionRange(bodies ?? [], { plane, face: null, flip: false }); s.set({ plane, face: null, offset: (r[0] + r[1]) / 2 }); };
  const total = areas ? areas[0] + areas[1] + areas[2] : 0;
  const close = (p: Partial<typeof s>) => <button type="button" aria-label="Close" title="Close" className="text-muted hover:text-ink" onClick={() => s.set(p)}><Ico name="close" size={13} /></button>;
  const picks = s.measurePicks;
  const p0 = picks[0];
  const p1 = picks[1];
  const dist3d = p0 && p1 ? Math.hypot(p1.point[0] - p0.point[0], p1.point[1] - p0.point[1], p1.point[2] - p0.point[2]) : 0;
  const dx = p0 && p1 ? p1.point[0] - p0.point[0] : 0;
  const dy = p0 && p1 ? p1.point[1] - p0.point[1] : 0;
  const dz = p0 && p1 ? p1.point[2] - p0.point[2] : 0;
  const c2c = p0 && p1 ? Math.hypot(p1.center[0] - p0.center[0], p1.center[1] - p0.center[1], p1.center[2] - p0.center[2]) : 0;
  let angleDeg: number | null = null;
  if (p0?.dir && p1?.dir) {
    const l0 = Math.hypot(...p0.dir) || 1;
    const l1 = Math.hypot(...p1.dir) || 1;
    const c = Math.max(-1, Math.min(1, (p0.dir[0] * p1.dir[0] + p0.dir[1] * p1.dir[1] + p0.dir[2] * p1.dir[2]) / (l0 * l1)));
    angleDeg = (Math.acos(c) * 180) / Math.PI;
  }
  return (
    <div className="absolute bottom-3 left-3 z-10 flex max-h-[calc(100%-24px)] w-[290px] flex-col overflow-y-auto gap-2 text-[12px]" data-testid="inspect-panel">
      {s.measuring && (
        <section className="flex flex-col gap-1.5 rounded-[9px] border border-line bg-surface/95 p-2.5 backdrop-blur" aria-label="Measure" data-testid="cad-measure-panel">
          <header className="flex items-center justify-between font-extrabold text-ink">
            <span>Measure ({picks.length}/2)</span>
            <span className="flex items-center gap-1.5">
              {picks.length > 0 && (
                <button type="button" data-testid="cad-measure-clear" onClick={() => s.set({ measurePicks: [] })} className="rounded border border-line px-1.5 py-0.5 text-[10.5px] font-semibold text-muted hover:text-ink">Clear</button>
              )}
              {close({ measuring: false, measurePicks: [] })}
            </span>
          </header>
          {picks.length === 0 && (
            <p className="m-0 text-[11.5px] text-muted">Click any face or edge to inspect it, or click two items to measure distance and angle.</p>
          )}
          {picks.length === 1 && p0 && (
            <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-[11.5px]">
              <span className="text-muted">Selection</span>
              <span className="text-right text-ink">{p0.kind === 'face' ? `Face (${p0.faceType ?? 'Face'})` : `Edge (${p0.edgeType ?? 'Edge'})`}</span>
              {p0.kind === 'face' && p0.area !== undefined && (
                <><span className="text-muted">Area</span><span className="text-right text-ink">{p0.area.toFixed(2)} mm² ({cm2(p0.area)})</span></>
              )}
              {p0.kind === 'face' && p0.dir && (
                <><span className="text-muted">Normal</span><span className="text-right text-ink">({p0.dir.map((v) => v.toFixed(3)).join(', ')})</span></>
              )}
              {p0.kind === 'edge' && p0.length !== undefined && (
                <><span className="text-muted">Length</span><span className="text-right text-ink">{p0.length.toFixed(3)} mm</span></>
              )}
              {p0.radius !== undefined && (
                <>
                  <span className="text-muted">Radius</span><span className="text-right text-ink">{p0.radius.toFixed(3)} mm</span>
                  <span className="text-muted">Diameter</span><span className="text-right text-ink">{(p0.radius * 2).toFixed(3)} mm</span>
                </>
              )}
              <span className="text-muted">Point</span>
              <span className="text-right text-ink">({p0.point.map((v) => v.toFixed(2)).join(', ')})</span>
            </div>
          )}
          {picks.length === 2 && p0 && p1 && (
            <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-[11.5px]">
              <span className="text-muted">3D Distance</span>
              <span className="text-right font-bold text-[#22d3ee]" data-testid="cad-measure-dist">{dist3d.toFixed(3)} mm</span>
              <span className="text-muted">ΔX / ΔY / ΔZ</span>
              <span className="text-right text-ink">{dx.toFixed(2)} / {dy.toFixed(2)} / {dz.toFixed(2)} mm</span>
              <span className="text-muted">Center-to-Center</span>
              <span className="text-right text-ink">{c2c.toFixed(3)} mm</span>
              {angleDeg !== null && (
                <>
                  <span className="text-muted">Angle</span>
                  <span className="text-right text-[#facc15]">{angleDeg.toFixed(2)}°</span>
                </>
              )}
            </div>
          )}
        </section>
      )}
      {s.section && (
        <section className="flex flex-col gap-1.5 rounded-[9px] border border-line bg-surface/95 p-2.5 backdrop-blur" aria-label="Section view">
          <header className="flex items-center justify-between font-extrabold text-ink">Section view {close({ section: false })}</header>
          <div className="grid grid-cols-4 gap-1">
            {([['XZ', 'Front'], ['XY', 'Top'], ['YZ', 'Right']] as const).map(([p, l]) => <Btn key={p} on={s.plane === p} onClick={() => usePlane(p)} testid={`section-${p}`}>{l}</Btn>)}
            <Btn on={s.plane === 'face'} disabled={!pickedFlat} title="Click a flat face of the part first" testid="section-face" onClick={() => picked && s.set({ plane: 'face', face: picked, offset: -0.5 })}>Face</Btn>
          </div>
          <div className="flex items-center gap-1.5">
            <input type="range" aria-label="Position of the cut" data-testid="section-slider" className="min-w-0 flex-1" min={range[0]} max={range[1]} step={(range[1] - range[0]) / 400 || 0.01} value={s.offset} onChange={(e) => s.set({ offset: Number(e.target.value) })} />
            <input type="number" aria-label="Position of the cut (mm)" data-testid="section-offset" step={0.5} value={Number(s.offset.toFixed(3))} onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) s.set({ offset: v }); }} className="w-20 rounded border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-ink" /> mm
          </div>
          <div className="flex items-center justify-between text-muted">
            <label className="flex items-center gap-2">Other side <SwitchInput checked={s.flip} onChange={(flip) => s.set({ flip })} /></label>
            <span data-testid="section-area">Cut area {cm2(cuts.reduce((a, c) => a + c.area, 0))}</span>
          </div>
          <p className="m-0 text-[11px] text-faint">Only the view is cut. The part stays whole.</p>
        </section>
      )}
      {s.analysis !== 'none' && (
        <section className="flex flex-col gap-1.5 rounded-[9px] border border-line bg-surface/95 p-2.5 backdrop-blur" aria-label="Surface analysis">
          <header className="flex items-center justify-between font-extrabold text-ink">Surface analysis {close({ analysis: 'none' })}</header>
          <div className="grid grid-cols-4 gap-1">
            {([['draft', 'Draft'], ['overhang', 'Overhang'], ['curvature', 'Curvature'], ['zebra', 'Zebra']] as Array<[Analysis, string]>).map(([a, l]) => <Btn key={a} on={s.analysis === a} onClick={() => s.set({ analysis: a })} testid={`analysis-${a}`}>{l}</Btn>)}
          </div>
          {s.analysis === 'draft' && (
            <>
              <span className="text-muted">Mould opens toward</span>
              <AxisSelect value={s.pull} onChange={(pull) => s.set({ pull })} />
              <Num label="Draft needed" value={s.draft} min={0.1} max={45} step={0.5} unit="°" onChange={(draft) => s.set({ draft })} testid="draft-angle" />
            </>
          )}
          {s.analysis === 'overhang' && <Num label="Steepest overhang without support" value={s.overhang} min={0} max={89} step={5} unit="°" onChange={(overhang) => s.set({ overhang })} testid="overhang-angle" />}
          {areas && s.analysis === 'draft' && (
            <div className="flex flex-col gap-0.5" data-testid="analysis-legend">
              <Key c={COL.good}>Enough draft: {cm2(areas[0])}</Key>
              <Key c={COL.other}>Enough, other half: {cm2(areas[2])}</Key>
              <Key c={COL.bad}>Too little draft: {cm2(areas[1])} ({((100 * areas[1]) / total).toFixed(0)} %)</Key>
            </div>
          )}
          {areas && s.analysis === 'overhang' && (
            <div className="flex flex-col gap-0.5" data-testid="analysis-legend">
              <Key c={COL.good}>Prints without support: {cm2(areas[0])}</Key>
              <Key c={COL.bed}>Lies on the bed: {cm2(areas[2])}</Key>
              <Key c={COL.bad}>Needs support: {cm2(areas[1])}</Key>
              <span className="text-[11px] text-faint">Printed as it stands here, Z up.</span>
            </div>
          )}
          {s.analysis === 'curvature' && (
            <>
              <div className="grid grid-cols-3 gap-1">
                {([['mean', 'Mean'], ['gauss', 'Gaussian'], ['tool', 'Cutter fit']] as const).map(([k, l]) => <Btn key={k} on={s.curv === k} onClick={() => s.set({ curv: k })} testid={`curv-${k}`}>{l}</Btn>)}
              </div>
              {s.curv === 'tool' && <Num label="Cutter diameter" value={s.tool} min={0.1} max={200} step={0.5} unit="mm" onChange={(tool) => s.set({ tool })} testid="curv-tool-d" />}
              {!measured && <span className="text-muted">{s.curvError ?? 'Measuring…'}</span>}
              {measured && (
                <div className="flex flex-col gap-0.5" data-testid="analysis-legend">
                  {s.curv === 'mean' && <><Key c={COL.bad}>Bulges outward</Key><Key c={COL.flat}>Flat</Key><Key c={COL.other}>Hollow</Key></>}
                  {s.curv === 'gauss' && <><Key c={COL.bad}>Dome or bowl</Key><Key c={COL.flat}>Flat or bent one way</Key><Key c={COL.other}>Saddle</Key></>}
                  {s.curv === 'tool' && <><Key c={COL.bad}>Radius smaller than the cutter</Key><Key c={COL.good}>Hollow, cutter fits</Key><Key c={COL.flat}>Flat or outward</Key></>}
                  {s.curv !== 'tool' && <span className="text-faint">Full colour at ±{curvRange(measured, s.curv).toPrecision(3)} {s.curv === 'mean' ? '1/mm' : '1/mm²'}</span>}
                  <span className="text-muted" data-testid="smallest-hollow">{hollow ? `Smallest hollow radius: ${hollow.toFixed(3)} mm` : 'No hollow curved faces.'}</span>
                  {s.curv === 'tool' && <span className="text-[11px] text-faint">Sharp inside corners have no radius and are not coloured: a round cutter never reaches into them.</span>}
                </div>
              )}
            </>
          )}
          {s.analysis === 'zebra' && (
            <>
              <Num label="Stripes" value={s.stripes} min={2} max={60} step={2} unit="" onChange={(stripes) => s.set({ stripes })} />
              <p className="m-0 text-[11px] text-faint">Broken stripes: an edge. Kinked stripes: tangent only. Smooth stripes: curvature flows on.</p>
            </>
          )}
        </section>
      )}
    </div>
  );
}

/** Always in sight under the view cube (the toolbar may be scrolled). */
export function InspectButtons() {
  const section = useInspect((s) => s.section), analysis = useInspect((s) => s.analysis);
  const some = useCadStore((s) => !!s.build?.bodies.length);
  const b = 'flex h-7 w-7 items-center justify-center rounded-md border disabled:opacity-35';
  const look = (on: boolean) => (on ? 'border-accent bg-accent text-white' : 'border-line bg-surface/80 text-muted hover:text-ink');
  return (
    <div className="absolute right-[26px] top-[156px] z-10 flex gap-1" role="group" aria-label="Inspect">
      <button type="button" disabled={!some} aria-pressed={section} title="Section view: cut the view open to look inside" aria-label="Section view" className={`${b} ${look(section)}`} onClick={toggleSection}><Ico name="section" size={15} /></button>
      <button type="button" disabled={!some} aria-pressed={analysis !== 'none'} title="Surface analysis: draft, overhang, curvature, cutter fit, zebra" aria-label="Surface analysis" className={`${b} ${look(analysis !== 'none')}`} onClick={() => useInspect.setState({ analysis: analysis === 'none' ? 'draft' : 'none' })}><Ico name="analysis" size={15} /></button>
    </div>
  );
}

/** Turns the section view on, cutting through the middle of the part (or just under a picked flat face). */
export function toggleSection() {
  const s = useInspect.getState();
  if (s.section) return s.set({ section: false });
  const r = sectionRange(useCadStore.getState().build?.bodies ?? [], s);
  const keep = s.offset > r[0] && s.offset < r[1];
  s.set({ section: true, offset: keep ? s.offset : (r[0] + r[1]) / 2 });
}
