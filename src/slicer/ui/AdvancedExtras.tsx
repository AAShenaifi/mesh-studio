import { useMemo } from 'react';
import { useSceneStore } from '../../store/useSceneStore';
import { SwitchInput } from '../../ui/primitives';
import { useSlicerStore, type FuzzyTopSettings, type ScarfSettings, type HeightRange, type InterlockOptions, type NonPlanarSettings, type ThermalSettings, type WarpSettings, type WarpKind, type SeamLayer, type CustomGcode } from '../store';
import { plateSequence } from '../slice';
import { defaultHead } from '../extras/sequential';
import { MACROS } from '../gcode/customGcode';

const num = 'w-16 rounded-md border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-[12px]';

/** A labelled number field (label is also the accessible name). */
function N({ label, value, onChange, step = 1, min, unit, title }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; step?: number; min?: number; unit?: string; title?: string }) {
  return (
    <label className="flex items-center justify-between gap-2 text-[12px]" title={title}>
      <span className="text-muted">{label}</span>
      <span className="flex items-center gap-1">
        <input type="number" step={step} min={min} aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? undefined : +e.target.value)} className={num} />
        {unit && <span className="w-7 text-[11px] text-faint">{unit}</span>}
      </span>
    </label>
  );
}

function Toggle({ label, checked, onChange, title, testid }: { label: string; checked: boolean; onChange: (v: boolean) => void; title: string; testid?: string }) {
  return (
    <label className="flex items-center justify-between gap-2" title={title} data-testid={testid}>
      {label}
      <SwitchInput checked={checked} onChange={onChange} label={label} />
    </label>
  );
}

const box = 'flex flex-col gap-1 rounded-[8px] border border-line p-2';

function InterlockBlock() {
  const s = useSlicerStore();
  const o = s.extras.interlock;
  const up = (p: Partial<InterlockOptions>) => s.setExtras({ interlock: { ...o, ...p } });
  const pos = (v: number | undefined, d: number) => (v === undefined || !(v >= 0) ? d : v);
  return (
    <>
      <Toggle label="Interlocking beams (multi-material)" checked={o.enabled} onChange={(v) => up({ enabled: v })} testid="interlock-toggle" title="Where two filaments touch, beams of each reach into the other in alternating layers so the parts lock together (Cura / Orca beam interlocking)" />
      {o.enabled && (
        <div className={box} data-testid="interlock-options">
          <N label="Beam width" unit="mm" step={0.1} value={o.width} onChange={(v) => up({ width: Math.max(0.2, pos(v, 0.8)) })} />
          <N label="Beam layers" value={o.layers} onChange={(v) => up({ layers: Math.max(1, Math.round(pos(v, 2))) })} />
          <N label="Interlock depth" unit="beams" value={o.depth} onChange={(v) => up({ depth: Math.max(1, Math.round(pos(v, 2))) })} title="How far the beams reach into each material, in beam widths" />
          <N label="Boundary avoidance" unit="beams" value={o.avoid} onChange={(v) => up({ avoid: Math.max(0, Math.round(pos(v, 1))) })} title="No beams this close to the outside surface" />
          <N label="Skip first layers" value={o.skip} onChange={(v) => up({ skip: Math.max(0, Math.round(pos(v, 0))) })} title="Orca: no interlocking in the first N layers (clean first layers)" />
        </div>
      )}
    </>
  );
}

function NonPlanarBlock() {
  const s = useSlicerStore();
  const o = s.extras.nonPlanar;
  const up = (p: Partial<NonPlanarSettings>) => s.setExtras({ nonPlanar: { ...o, ...p } });
  return (
    <>
      <Toggle label="Non-planar top skin" checked={o.enabled} onChange={(v) => up({ enabled: v })} testid="nonplanar-toggle" title="The top layers of gently sloped surfaces are printed as sheets that follow the surface (Z changes along the moves), where the nozzle cone clears the part" />
      {o.enabled && (
        <div className={box} data-testid="nonplanar-options">
          <N label="Non-planar sheets" value={o.layers} onChange={(v) => up({ layers: Math.max(1, Math.min(6, Math.round(v ?? 2))) })} />
          <N label="Max surface angle" unit="°" value={o.maxAngle} onChange={(v) => up({ maxAngle: Math.max(1, Math.min(60, v ?? 20)) })} title="Steeper surfaces stay planar; no move climbs faster than this" />
          <N label="Min surface angle" unit="°" step={0.5} value={o.minAngle} onChange={(v) => up({ minAngle: Math.max(0, Math.min(o.maxAngle - 0.5, v ?? 2)) })} title="Flatter tops are already smooth and stay planar" />
          <N label="Nozzle cone angle" unit="°" value={o.coneAngle} onChange={(v) => up({ coneAngle: Math.max(5, Math.min(85, v ?? 40)) })} title="Angle of the nozzle's side from horizontal" />
          <N label="Nozzle cone height" unit="mm" step={0.5} value={o.coneHeight} onChange={(v) => up({ coneHeight: Math.max(0.5, v ?? 3) })} title="Nozzle tip to the heater block" />
          <N label="Heater block radius" unit="mm" step={0.5} value={o.blockRadius} onChange={(v) => up({ blockRadius: Math.max(1, v ?? 8) })} />
          <Toggle label="Non-planar ironing" checked={o.ironing} onChange={(v) => up({ ironing: v })} title="One more pass on the surface itself with a trace of flow, following the slope" />
        </div>
      )}
    </>
  );
}

function SequentialBlock() {
  const s = useSlicerStore();
  const objects = useSceneStore((x) => x.objects);
  const printer = s.printer();
  const plan = useMemo(() => (s.extras.sequential ? plateSequence(objects, printer) : null), [s.extras.sequential, objects, printer]);
  const head = defaultHead(printer);
  const names = new Map(objects.map((o) => [o.id, o.name]));
  return (
    <>
      <Toggle label="One at a time (sequential)" checked={s.extras.sequential} onChange={(v) => s.setExtras({ sequential: v })} testid="sequential-toggle" title="Each object is printed completely before the next; the order avoids collisions with the head and gantry" />
      {plan && (
        <div className={box} data-testid="sequence-plan">
          <span className="text-[11px] text-faint">Head clearance: radius {head.radius} mm, {head.height} mm under the head, gantry {head.gantry} mm (printer profile).</span>
          {plan.ok ? (
            <ol className="m-0 pl-5 text-[12px]" data-testid="sequence-order">
              {plan.order.map((id) => <li key={id}>{names.get(id) ?? id}</li>)}
            </ol>
          ) : (
            <div className="text-[12px] text-err" role="alert" data-testid="sequence-problems">
              {plan.problems.map((p, i) => <p key={i} className="m-0">{p.reason}</p>)}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function ThermalBlock() {
  const s = useSlicerStore();
  const o = s.extras.thermal;
  const up = (p: Partial<ThermalSettings>) => s.setExtras({ thermal: { ...o, ...p } });
  return (
    <>
      <Toggle label="Thermal helper (fan / layer time)" checked={o.enabled} onChange={(v) => up({ enabled: v })} testid="thermal-toggle" title="Per-layer fan speed and minimum layer time from each layer's printed area, print time and overhang share (an approximation, not a heat simulation)" />
      {o.enabled && (
        <div className={box} data-testid="thermal-options">
          <N label="Minimum layer time" unit="s" value={o.minLayerTime} onChange={(v) => up({ minLayerTime: Math.max(0, v ?? 8) })} />
          <N label="Minimum speed" unit="mm/s" value={o.minSpeed} onChange={(v) => up({ minSpeed: Math.max(1, v ?? 10) })} />
          <N label="Fan min" unit="%" value={o.fanMin} onChange={(v) => up({ fanMin: Math.max(0, Math.min(100, v ?? 30)) })} />
          <N label="Fan max" unit="%" value={o.fanMax} onChange={(v) => up({ fanMax: Math.max(0, Math.min(100, v ?? 100)) })} />
          <N label="Overhang gain" step={0.5} value={o.overhangGain} onChange={(v) => up({ overhangGain: Math.max(0, v ?? 2) })} title="Overhang share × gain pushes the fan towards the maximum" />
          <N label="Small layer area" unit="mm²" step={50} value={o.areaRef} onChange={(v) => up({ areaRef: Math.max(0, v ?? 400) })} title="Layers with less printed area than this get more fan" />
          <N label="No fan for first layers" value={o.firstLayers} onChange={(v) => up({ firstLayers: Math.max(0, Math.round(v ?? 1)) })} />
        </div>
      )}
    </>
  );
}

function RangeRow({ r, i }: { r: HeightRange; i: number }) {
  const s = useSlicerStore();
  const upd = (p: Partial<HeightRange>) => s.setExtras({ ranges: s.extras.ranges.map((x) => (x.id === r.id ? { ...x, ...p } : x)) });
  return (
    <div className="rounded-[8px] border border-line p-1.5" data-testid="range-row">
      <div className="mb-1 flex items-center justify-between text-[12px]">
        <b>Range {i + 1}</b>
        <button type="button" className="text-[11.5px] text-muted hover:text-err" onClick={() => s.setExtras({ ranges: s.extras.ranges.filter((x) => x.id !== r.id) })}>Remove</button>
      </div>
      <div className="grid grid-cols-2 gap-x-2 gap-y-1">
        <N label={`Range ${i + 1} from Z`} unit="mm" step={0.1} value={r.z0} onChange={(v) => upd({ z0: v ?? 0 })} />
        <N label={`Range ${i + 1} to Z`} unit="mm" step={0.1} value={r.z1} onChange={(v) => upd({ z1: v ?? 0 })} />
        <N label={`Range ${i + 1} nozzle`} unit="°C" value={r.temp} onChange={(v) => upd({ temp: v })} />
        <N label={`Range ${i + 1} fan`} unit="%" value={r.fan} onChange={(v) => upd({ fan: v })} />
        <N label={`Range ${i + 1} flow`} unit="%" min={10} value={r.flow} onChange={(v) => upd({ flow: v })} />
        <N label={`Range ${i + 1} speed`} unit="%" min={5} value={r.speed} onChange={(v) => upd({ speed: v })} />
      </div>
      <label className="mt-1 flex flex-col text-[11px] text-faint">
        G-code when entering
        <textarea aria-label={`Range ${i + 1} enter G-code`} rows={1} value={r.enter ?? ''} onChange={(e) => upd({ enter: e.target.value })} className="rounded-md border border-line bg-surface-2 px-1 font-mono text-[11.5px] text-ink" />
      </label>
      <label className="flex flex-col text-[11px] text-faint">
        G-code when leaving
        <textarea aria-label={`Range ${i + 1} leave G-code`} rows={1} value={r.leave ?? ''} onChange={(e) => upd({ leave: e.target.value })} className="rounded-md border border-line bg-surface-2 px-1 font-mono text-[11.5px] text-ink" />
      </label>
    </div>
  );
}

function RangesBlock() {
  const s = useSlicerStore();
  const ranges = s.extras.ranges;
  return (
    <>
      <div className="mt-1 flex items-center justify-between">
        <span className="font-semibold text-muted" title="Between two heights: nozzle temperature, fan, and custom G-code when the print enters / leaves (modifier objects with a nozzle temperature work the same way)">Height ranges</span>
        <button type="button" className="text-[11.5px] font-bold text-accent-soft hover:underline" data-testid="add-range" onClick={() => s.setExtras({ ranges: [...ranges, { id: Math.random().toString(36).slice(2, 9), z0: 5, z1: 10 }] })}>
          + Add range
        </button>
      </div>
      {ranges.map((r, i) => <RangeRow key={r.id} r={r} i={i} />)}
    </>
  );
}

/** Seam presets: the engine's seam type + corner preference. */
const SEAMS: Array<{ id: string; label: string; type?: string; corner?: string }> = [
  { id: 'default', label: 'Engine default (sharpest corner)' },
  { id: 'hidden', label: 'Hidden in inner corners', type: 'sharpest_corner', corner: 'z_seam_corner_inner' },
  { id: 'smart', label: 'Smart hiding (corners, away from view)', type: 'sharpest_corner', corner: 'z_seam_corner_weighted' },
  { id: 'back', label: 'Aligned at the back', type: 'back', corner: 'z_seam_corner_none' },
  { id: 'shortest', label: 'Shortest travel', type: 'shortest', corner: 'z_seam_corner_none' },
  { id: 'random', label: 'Random (scattered)', type: 'random', corner: 'z_seam_corner_none' },
];

function SeamBlock() {
  const s = useSlicerStore();
  const cur = SEAMS.find((x) => x.type === s.user.z_seam_type && x.corner === s.user.z_seam_corner)?.id ?? (s.user.z_seam_type === undefined && s.user.z_seam_corner === undefined ? 'default' : 'custom');
  const sc = s.extras.scarf;
  const up = (p: Partial<ScarfSettings>) => s.setExtras({ scarf: { ...sc, ...p } });
  return (
    <>
      <label className="flex items-center justify-between gap-2 text-[12px]" title="Where each wall loop starts and ends">
        <span className="text-muted">Seam position</span>
        <select aria-label="Seam position" data-testid="seam-preset" value={cur} onChange={(e) => {
          const p = SEAMS.find((x) => x.id === e.target.value);
          if (!p) return;
          s.set({ user: Object.fromEntries(Object.entries(s.user).filter(([k]) => k !== 'z_seam_type' && k !== 'z_seam_corner').concat(p.type ? [['z_seam_type', p.type], ['z_seam_corner', p.corner!]] : [])) as typeof s.user });
        }} className="max-w-[150px] rounded-md border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
          {cur === 'custom' && <option value="custom">Custom (All settings)</option>}
          {SEAMS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </label>
      <Toggle label="Scarf seam" checked={sc.enabled} onChange={(v) => up({ enabled: v })} testid="scarf-toggle" title="The start of each outer wall loop rises from a lower, thinner bead while its end tapers off over the same path, so the join is a long diagonal instead of a bump" />
      {sc.enabled && (
        <div className={box} data-testid="scarf-options">
          <N label="Scarf length" unit="mm" step={1} value={sc.length} onChange={(v) => up({ length: Math.max(2, Math.min(60, v ?? 10)) })} title="Length of the tapered start and end (capped to under half the loop)" />
          <N label="Scarf start height" unit="%" step={5} value={Math.round(sc.startHeight * 100)} onChange={(v) => up({ startHeight: Math.max(10, Math.min(95, v ?? 50)) / 100 })} title="Bead height at the very start, as a share of the layer" />
        </div>
      )}
    </>
  );
}

function FuzzyTopBlock() {
  const s = useSlicerStore();
  const o = s.extras.fuzzyTop;
  const up = (p: Partial<FuzzyTopSettings>) => s.setExtras({ fuzzyTop: { ...o, ...p } });
  return (
    <>
      <Toggle label="Fuzzy skin on top layers only" checked={o.enabled} onChange={(v) => up({ enabled: v })} testid="fuzzytop-toggle" title="Random roughness on the outer wall of the last layers only; the rest of the part stays smooth (the normal fuzzy skin setting covers every layer)" />
      {o.enabled && (
        <div className={box} data-testid="fuzzytop-options">
          <N label="Fuzzy top layers" value={o.layers} onChange={(v) => up({ layers: Math.max(1, Math.round(v ?? 5)) })} title="Counted from the top of the print" />
          <N label="Fuzzy thickness" unit="mm" step={0.05} value={o.thickness} onChange={(v) => up({ thickness: Math.max(0.05, Math.min(2, v ?? 0.3)) })} />
          <N label="Fuzzy point distance" unit="mm" step={0.1} value={o.pointDist} onChange={(v) => up({ pointDist: Math.max(0.2, Math.min(5, v ?? 0.8)) })} />
        </div>
      )}
    </>
  );
}

const WARP_KINDS: Array<{ id: WarpKind; label: string }> = [
  { id: 'wave', label: 'Wave (one direction)' },
  { id: 'ripple', label: 'Ripple (circular)' },
  { id: 'dome', label: 'Dome (raised middle)' },
  { id: 'top', label: 'Follow the top surface' },
];

/** Non-planar slicing for ordinary 3-axis printers: warps the meshes, slices flat, unwarps the G-code Z. */
function WarpBlock() {
  const s = useSlicerStore();
  const o = s.extras.warp;
  const up = (p: Partial<WarpSettings>) => s.setExtras({ warp: { ...o, ...p } });
  return (
    <>
      <Toggle label="Non-planar slicing (mesh warp)" checked={o.enabled} onChange={(v) => up({ enabled: v })} testid="warp-toggle" title="Warps the model with a smooth Z field before slicing, then maps the G-code Z back so every layer is a curved sheet (S4-Slicer / CurviSlicer idea). Cannot combine with variable layer height, sequential printing, spiral vase, or the other Z-shaping passes (brick, Z anti-aliasing, scarf, non-planar top skin)." />
      {o.enabled && (
        <div className={box} data-testid="warp-options">
          <label className="flex items-center justify-between gap-2 text-[12px]">
            <span className="text-muted">Shape</span>
            <select aria-label="Non-planar shape" data-testid="warp-kind" value={o.kind} onChange={(e) => up({ kind: e.target.value as WarpKind })} className="rounded-md border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
              {WARP_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select>
          </label>
          {o.kind !== 'top' && (
            <>
              <N label="Amplitude" unit="mm" step={0.5} value={o.amplitude} onChange={(v) => up({ amplitude: v ?? 2 })} title="Peak height of the field, before the nozzle-clearance check scales it down" />
              <N label="Wavelength" unit="mm" step={1} value={o.wavelength} onChange={(v) => up({ wavelength: Math.max(2, v ?? 30) })} />
              {o.kind === 'wave' && <N label="Direction" unit="°" value={o.angle} onChange={(v) => up({ angle: v ?? 0 })} />}
            </>
          )}
          <N label="Starts above the plate" unit="mm" step={0.2} value={o.start} onChange={(v) => up({ start: Math.max(0, v ?? 0.6) })} title="The first layers stay flat; the field blends in above this height" />
          {o.kind !== 'top' && <N label="Blend-in height" unit="mm" step={0.5} value={o.blend} onChange={(v) => up({ blend: Math.max(0.5, v ?? 8) })} />}
          <N label="Max layer slope" unit="°" value={o.maxSlope} onChange={(v) => up({ maxSlope: Math.max(1, Math.min(80, v ?? 30)) })} title="No point on a layer climbs faster than this; the nozzle cone also limits it" />
          <N label="Nozzle cone height" unit="mm" step={0.5} value={o.coneHeight} onChange={(v) => up({ coneHeight: Math.max(0.5, v ?? 3) })} />
          <N label="Move splitting" unit="mm" step={0.1} value={o.step} onChange={(v) => up({ step: Math.max(0.2, v ?? 0.6) })} title="Long G-code moves are cut into pieces this long so the curve is followed" />
          <Toggle label="Reduce automatically to fit the nozzle" checked={o.autoLimit} onChange={(v) => up({ autoLimit: v })} title="If the shape is too steep for the nozzle cone / heater block, scale it down instead of failing" />
        </div>
      )}
    </>
  );
}

function SeamLayersBlock() {
  const s = useSlicerStore();
  const rows = s.extras.seamLayers;
  const upd = (id: string, p: Partial<SeamLayer>) => s.setExtras({ seamLayers: rows.map((r) => (r.id === id ? { ...r, ...p } : r)) });
  return (
    <>
      <div className="mt-1 flex items-center justify-between">
        <span className="font-semibold text-muted" title="From the given layer on, wall loops start at the nearest point to (X, Y) on the plate; a painted seam (if any) still wins">Seam by layer</span>
        <button type="button" className="text-[11.5px] font-bold text-accent-soft hover:underline" data-testid="add-seam-layer" onClick={() => s.setExtras({ seamLayers: [...rows, { id: Math.random().toString(36).slice(2, 9), layer: 1, x: 0, y: 0 }] })}>
          + Add rule
        </button>
      </div>
      {rows.map((r, i) => (
        <div key={r.id} className="rounded-[8px] border border-line p-1.5" data-testid="seam-layer-row">
          <div className="mb-1 flex items-center justify-between text-[12px]">
            <b>Rule {i + 1}</b>
            <button type="button" className="text-[11.5px] text-muted hover:text-err" onClick={() => s.setExtras({ seamLayers: rows.filter((x) => x.id !== r.id) })}>Remove</button>
          </div>
          <div className="grid grid-cols-3 gap-x-2 gap-y-1">
            <N label={`Rule ${i + 1} from layer`} value={r.layer} onChange={(v) => upd(r.id, { layer: Math.max(0, Math.round(v ?? 0)) })} />
            <N label={`Rule ${i + 1} X`} unit="mm" value={r.x} onChange={(v) => upd(r.id, { x: v ?? 0 })} />
            <N label={`Rule ${i + 1} Y`} unit="mm" value={r.y} onChange={(v) => upd(r.id, { y: v ?? 0 })} />
          </div>
        </div>
      ))}
    </>
  );
}

function GcodeTextarea({ label, value, onChange, testid }: { label: string; value: string; onChange: (v: string) => void; testid: string }) {
  return (
    <label className="flex flex-col text-[11px] text-faint">
      {label}
      <textarea aria-label={label} data-testid={testid} rows={2} value={value} onChange={(e) => onChange(e.target.value)} className="rounded-md border border-line bg-surface-2 px-1 font-mono text-[11.5px] text-ink" />
    </label>
  );
}

/** Custom G-code at layer change, tool change, before/after each object, and at a height — with macros. */
function CustomGcodeBlock() {
  const s = useSlicerStore();
  const o = s.extras.gcode;
  const up = (p: Partial<CustomGcode>) => s.setExtras({ gcode: { ...o, ...p } });
  return (
    <>
      <span className="mt-1 font-semibold text-muted" title={MACROS.map(([k, d]) => `{${k}}: ${d}`).join(' · ')}>Custom G-code (macros: {MACROS.slice(0, 4).map(([k]) => `{${k}}`).join(', ')}…)</span>
      <div className={box} data-testid="custom-gcode-options">
        <GcodeTextarea label="At every layer change" value={o.layerChange} onChange={(v) => up({ layerChange: v })} testid="gcode-layerchange" />
        <GcodeTextarea label="At every filament change" value={o.toolChange} onChange={(v) => up({ toolChange: v })} testid="gcode-toolchange" />
        <GcodeTextarea label="Before each object" value={o.beforeObject} onChange={(v) => up({ beforeObject: v })} testid="gcode-beforeobject" />
        <GcodeTextarea label="After each object" value={o.afterObject} onChange={(v) => up({ afterObject: v })} testid="gcode-afterobject" />
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-faint">At a height (Z)</span>
          <button type="button" className="text-[11.5px] font-bold text-accent-soft hover:underline" data-testid="add-gcode-z" onClick={() => up({ atZ: [...o.atZ, { id: Math.random().toString(36).slice(2, 9), z: 1, gcode: '' }] })}>+ Add</button>
        </div>
        {o.atZ.map((a, i) => (
          <div key={a.id} className="rounded-[8px] border border-line p-1.5" data-testid="gcode-atz-row">
            <div className="mb-1 flex items-center justify-between">
              <N label={`At Z rule ${i + 1}`} unit="mm" step={0.1} value={a.z} onChange={(v) => up({ atZ: o.atZ.map((x) => (x.id === a.id ? { ...x, z: v ?? 0 } : x)) })} />
              <button type="button" className="text-[11.5px] text-muted hover:text-err" onClick={() => up({ atZ: o.atZ.filter((x) => x.id !== a.id) })}>Remove</button>
            </div>
            <textarea aria-label={`At Z rule ${i + 1} G-code`} rows={2} value={a.gcode} onChange={(e) => up({ atZ: o.atZ.map((x) => (x.id === a.id ? { ...x, gcode: e.target.value } : x)) })} className="w-full rounded-md border border-line bg-surface-2 px-1 font-mono text-[11.5px] text-ink" />
          </div>
        ))}
      </div>
    </>
  );
}

/** The newer advanced options (interlocking, non-planar, sequential, thermal, height ranges, thin parts). */
export function AdvancedExtras() {
  const s = useSlicerStore();
  return (
    <div className="flex flex-col gap-1.5" data-testid="advanced-extras">
      <Toggle label="Print thin parts (< nozzle)" checked={s.extras.thinParts} onChange={(v) => s.setExtras({ thinParts: v })} testid="thin-toggle" title="Walls and fins thinner than the nozzle are printed as single lines instead of being dropped (gap fill everywhere, tiny gaps kept)" />
      <SeamBlock />
      <SeamLayersBlock />
      <FuzzyTopBlock />
      <InterlockBlock />
      <NonPlanarBlock />
      <WarpBlock />
      <SequentialBlock />
      <ThermalBlock />
      <RangesBlock />
      <CustomGcodeBlock />
    </div>
  );
}
