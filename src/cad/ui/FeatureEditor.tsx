import { useMemo, type ReactNode } from 'react';
import { Button, SwitchInput } from '../../ui/primitives';
import { useCadStore, FEATURE_LABEL, type PickMode } from '../cadStore';
import { resolveVariables, tryExpr } from '../expr';
import type { BoolMode, CadDoc, Feature, PlaneRef, SketchFeature, Vec3 } from '../types';
import { configVariables } from '../config';
import { ExtraEditor, HelixSelect } from './FeatureEditor2';

const BODY_TYPES = ['extrude', 'revolve', 'primitive', 'loft', 'sweep', 'import', 'sheetmetal', 'coil', 'script', 'thicken', 'text'];

const ISO_HOLES: Record<string, { clearance: number; tap: number; shcsD: number; shcsH: number; fhcsD: number }> = {
  M2:   { clearance: 2.4,  tap: 1.6,  shcsD: 4.4,  shcsH: 2.0,  fhcsD: 4.4 },
  'M2.5': { clearance: 2.9, tap: 2.05, shcsD: 5.4, shcsH: 2.5,  fhcsD: 5.5 },
  M3:   { clearance: 3.4,  tap: 2.5,  shcsD: 6.5,  shcsH: 3.0,  fhcsD: 6.6 },
  M4:   { clearance: 4.5,  tap: 3.3,  shcsD: 8.0,  shcsH: 4.0,  fhcsD: 8.8 },
  M5:   { clearance: 5.5,  tap: 4.2,  shcsD: 9.5,  shcsH: 5.0,  fhcsD: 11.0 },
  M6:   { clearance: 6.6,  tap: 5.0,  shcsD: 11.0, shcsH: 6.0,  fhcsD: 13.2 },
  M8:   { clearance: 9.0,  tap: 6.8,  shcsD: 14.5, shcsH: 8.0,  fhcsD: 17.6 },
  M10:  { clearance: 11.0, tap: 8.5,  shcsD: 17.5, shcsH: 10.0, fhcsD: 22.0 },
  M12:  { clearance: 13.5, tap: 10.2, shcsD: 20.0, shcsH: 12.0, fhcsD: 26.4 },
};

export const CAD_FONTS = ['cairo-bold', 'roboto-bold', 'montserrat-extrabold', 'poppins-extrabold', 'inter-extrabold', 'oswald-bold', 'bungee-regular', 'bangers-regular', 'orbitron-extrabold', 'russo-one-regular', 'righteous-regular', 'staatliches-regular', 'teko-bold', 'audiowide-regular', 'playfair-display-bold', 'cinzel-extrabold', 'lobster-regular', 'dancing-script-bold', 'great-vibes-regular', 'permanent-marker-regular', 'press-start-2p-regular', 'silkscreen-bold', 'space-mono-bold', 'jetbrains-mono-extrabold', 'vt323-regular', 'amiri-bold', 'reem-kufi-bold', 'changa-extrabold', 'el-messiri-bold', 'almarai-extrabold'];

export const inp = 'w-full rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px] outline-none focus:border-accent-hi';

export function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-0.5 py-1 text-[12px] font-semibold text-muted">
      {label}
      {children}
      {hint && <span className="text-[11px] font-normal text-faint">{hint}</span>}
    </label>
  );
}

/** Expression input: numbers or formulas with the part's variables. */
export function ExprInput({ value, onChange, unit, vars, testid }: { value: string; onChange: (v: string) => void; unit?: string; vars: Record<string, number>; testid?: string }) {
  const v = tryExpr(value, vars);
  const bad = !Number.isFinite(v);
  return (
    <span className="flex items-center gap-1.5">
      <input data-testid={testid} value={value} onChange={(e) => onChange(e.target.value)} className={`${inp} font-mono ${bad ? '!border-err' : ''}`} />
      <span className="w-20 shrink-0 text-right font-mono text-[11px] text-faint">{bad ? 'invalid' : /^[\d.\s-]+$/.test(value) ? unit ?? '' : `= ${Number(v.toFixed(3))}${unit ? ' ' + unit : ''}`}</span>
    </span>
  );
}

export function ModeSelect({ value, onChange, hasBody }: { value: BoolMode; onChange: (m: BoolMode) => void; hasBody: boolean }) {
  const opts: Array<[BoolMode, string]> = [['new', 'New body'], ['add', 'Add'], ['cut', 'Cut'], ['intersect', 'Intersect']];
  return (
    <div className="grid grid-cols-4 gap-1">
      {opts.map(([m, l]) => (
        <button key={m} type="button" disabled={!hasBody && m !== 'new'} onClick={() => onChange(m)} className={`rounded-ui-sm border px-1 py-1 text-[11.5px] font-bold disabled:opacity-35 ${value === m ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink'}`}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function SketchSelect({ doc, value, onChange, before }: { doc: CadDoc; value: string; onChange: (id: string) => void; before?: string }) {
  const end = before ? doc.features.findIndex((f) => f.id === before) : -1;
  const list = doc.features.slice(0, end >= 0 ? end : undefined).filter((f): f is SketchFeature => f.type === 'sketch');
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={inp}>
      <option value="">— pick a sketch —</option>
      {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  );
}

export function PlaneSelect({ doc, value, onChange, featureId }: { doc: CadDoc; value: PlaneRef; onChange: (p: PlaneRef) => void; featureId: string }) {
  const planes = doc.features.slice(0, Math.max(0, doc.features.findIndex((f) => f.id === featureId)) || undefined).filter((f) => f.type === 'plane');
  const key = value.kind === 'std' ? value.name : value.kind === 'feature' ? value.id : 'face';
  return (
    <select
      value={key}
      onChange={(e) => {
        const v = e.target.value;
        if (v === 'XY' || v === 'XZ' || v === 'YZ') onChange({ kind: 'std', name: v });
        else if (v !== 'face') onChange({ kind: 'feature', id: v });
      }}
      className={inp}
    >
      <option value="XY">Top plane (XY)</option>
      <option value="XZ">Front plane (XZ)</option>
      <option value="YZ">Right plane (YZ)</option>
      {planes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      {value.kind === 'face' && <option value="face">Picked face</option>}
    </select>
  );
}

const AXES: Array<[string, Vec3]> = [['X', [1, 0, 0]], ['Y', [0, 1, 0]], ['Z', [0, 0, 1]], ['−X', [-1, 0, 0]], ['−Y', [0, -1, 0]], ['−Z', [0, 0, -1]]];
export function AxisSelect({ value, onChange }: { value: Vec3; onChange: (v: Vec3) => void }) {
  const cur = AXES.find(([, v]) => v.every((x, i) => Math.abs(x - value[i]!) < 1e-9))?.[0] ?? 'custom';
  return (
    <div className="grid grid-cols-6 gap-1">
      {AXES.map(([l, v]) => (
        <button key={l} type="button" onClick={() => onChange(v)} className={`rounded border px-1 py-0.5 text-[11.5px] font-bold ${cur === l ? 'border-accent bg-accent text-white' : 'border-line text-muted'}`}>{l}</button>
      ))}
    </div>
  );
}

export function PickButton({ mode, current, label, count }: { mode: PickMode; current: PickMode; label: string; count?: number }) {
  const active = mode === current;
  return (
    <button
      type="button"
      data-testid={`pick-${mode}`}
      onClick={() => {
        const s = useCadStore.getState();
        if (s.mode.kind === 'feature') useCadStore.setState({ mode: { ...s.mode, pick: active ? 'none' : mode } });
      }}
      className={`w-full rounded-ui-sm border px-2 py-1.5 text-left text-[12.5px] font-bold ${active ? 'border-[#ffd166] bg-[#ffd166]/15 text-[#ffd166]' : 'border-line text-muted hover:text-ink'}`}
    >
      {active ? '◉ ' : '○ '}{label}{count !== undefined ? ` (${count} picked)` : ''}
    </button>
  );
}

/** OK: puts the feature being made or edited into the part. */
export function commitFeature() {
  const s = useCadStore.getState();
  const mode = s.mode;
  if (mode.kind !== 'feature') return;
  const f = mode.feature, d = s.doc;
  const exists = d.features.some((x) => x.id === f.id);
  s.setDoc(mode.isNew ? `Add ${f.name}` : `Edit ${f.name}`, { ...d, features: exists ? d.features.map((x) => (x.id === f.id ? f : x)) : [...d.features, f] });
  useCadStore.setState({ mode: { kind: 'none' }, selFaces: [], selEdges: [] });
}

/** Property manager for the feature being created / edited. */
export function FeatureEditor() {
  const mode = useCadStore((s) => s.mode);
  const doc = useCadStore((s) => s.doc);
  const build = useCadStore((s) => s.build);
  const vars = useMemo(() => resolveVariables(configVariables(doc)).values, [doc]);
  if (mode.kind !== 'feature') return null;
  const f = mode.feature;
  const set = (patch: Partial<Feature>) => useCadStore.setState({ mode: { ...mode, feature: { ...f, ...patch } as Feature } });
  const hasBody = !!build?.bodies.length || doc.features.slice(0, Math.max(0, doc.features.findIndex((x) => x.id === f.id))).some((x) => BODY_TYPES.includes(x.type)) || (mode.isNew && doc.features.some((x) => BODY_TYPES.includes(x.type)));
  const err = build?.errors[f.id];
  const cancel = () => useCadStore.setState({ mode: { kind: 'none' } });
  const sketches = doc.features.filter((x): x is SketchFeature => x.type === 'sketch');
  const sketchLines = (id: string) => (build?.solved[id]?.entities ?? sketches.find((s) => s.id === id)?.entities ?? []).filter((e) => e.t === 'line');

  let body: ReactNode = null;
  switch (f.type) {
    case 'extrude':
      body = (
        <>
          <Row label="Sketch"><SketchSelect doc={doc} value={f.sketch} onChange={(sketch) => set({ sketch, regions: [] })} before={mode.isNew ? undefined : f.id} /></Row>
          <PickButton mode="regions" current={mode.pick} label="Pick regions in the view" count={f.regions?.length || undefined} />
          <Row label="Extent">
            <select value={f.extent} onChange={(e) => set({ extent: e.target.value as typeof f.extent })} className={inp}>
              <option value="one">Blind</option>
              <option value="through">Through All</option>
              <option value="next">Up To Next</option>
              <option value="surface">Up To Surface</option>
              <option value="body">Up To Body</option>
              <option value="offset">Offset From Surface</option>
              <option value="symmetric">Mid Plane</option>
              <option value="two">Two Directions</option>
            </select>
          </Row>
          {(f.extent === 'surface' || f.extent === 'offset') && (
            <>
              <PickButton mode="tool" current={mode.pick} label={f.upTo ? 'End face picked (click to change)' : 'Pick the end face (flat)'} count={f.upTo ? 1 : undefined} />
              {f.extent === 'offset' && <Row label="Offset distance" hint="Measured from the face back toward the sketch"><ExprInput testid="fe-upto-offset" value={f.upToOffset ?? '5'} onChange={(upToOffset) => set({ upToOffset })} unit="mm" vars={vars} /></Row>}
            </>
          )}
          {f.extent === 'next' && <p className="m-0 text-[12.5px] text-muted">Stops at the nearest flat face the extrusion runs into. Flip the direction if it goes the wrong way.</p>}
          {f.extent === 'body' && (
            <Row label="Stop at body" hint="The extrusion ends where it meets this body">
              <select value={f.upToBody ?? ''} onChange={(e) => set({ upToBody: e.target.value === '' ? undefined : Number(e.target.value) })} className={inp} data-testid="fe-upto-body">
                <option value="">— pick a body —</option>
                {Array.from({ length: build?.bodies.length ?? 0 }, (_, i) => <option key={i} value={i}>Body {i + 1}</option>)}
              </select>
            </Row>
          )}
          {f.extent !== 'through' && f.extent !== 'surface' && f.extent !== 'offset' && f.extent !== 'next' && f.extent !== 'body' && <Row label={f.extent === 'two' ? 'Distance 1' : 'Distance'}><ExprInput testid="fe-distance" value={f.distance} onChange={(distance) => set({ distance })} unit="mm" vars={vars} /></Row>}
          {f.extent === 'two' && <Row label="Distance 2"><ExprInput value={f.distance2 ?? f.distance} onChange={(distance2) => set({ distance2 })} unit="mm" vars={vars} /></Row>}
          <label className="flex items-center justify-between py-1 text-[12.5px]">Reverse direction <SwitchInput checked={!!f.flip} onChange={(flip) => set({ flip })} /></label>
          <Row label="Draft angle" hint="Tapers the sides (0 = straight)"><ExprInput value={f.draft ?? '0'} onChange={(draft) => set({ draft })} unit="°" vars={vars} /></Row>
          <label className="flex items-center justify-between py-1 text-[12.5px]">Thin feature (wall) <SwitchInput id="fe-thin" checked={!!f.thin} onChange={(thin) => set({ thin, ...(thin && f.thinThickness === undefined ? { thinThickness: 2, thinSide: 'out' } : {}) })} /></label>
          {f.thin && (
            <>
              <Row label="Wall thickness (mm)">
                <input data-testid="fe-thin-thickness" type="number" min={0.05} step={0.5} value={f.thinThickness ?? 2} onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v) && v > 0) set({ thinThickness: v }); }} className={`${inp} font-mono`} />
              </Row>
              <Row label="Wall side">
                <div className="grid grid-cols-3 gap-1">
                  {([['out', 'Outward'], ['in', 'Inward'], ['mid', 'Mid-plane']] as const).map(([side, lbl]) => (
                    <button key={side} type="button" onClick={() => set({ thinSide: side })} className={`rounded-ui-sm border px-1 py-1 text-[11.5px] font-bold ${(f.thinSide ?? 'out') === side ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink'}`}>{lbl}</button>
                  ))}
                </div>
              </Row>
            </>
          )}
          <Row label="Result"><ModeSelect value={f.mode} onChange={(m) => set({ mode: m, ...(m === 'cut' && !f.flip && mode.isNew ? { flip: true } : {}) })} hasBody={hasBody} /></Row>
        </>
      );
      break;
    case 'revolve': {
      const lines = sketchLines(f.sketch);
      body = (
        <>
          <Row label="Sketch"><SketchSelect doc={doc} value={f.sketch} onChange={(sketch) => set({ sketch })} before={mode.isNew ? undefined : f.id} /></Row>
          <PickButton mode="regions" current={mode.pick} label="Pick regions in the view" count={f.regions?.length || undefined} />
          <Row label="Axis">
            <select value={f.axis} onChange={(e) => set({ axis: e.target.value })} className={inp}>
              <option value="Y">Sketch vertical axis (Y)</option>
              <option value="X">Sketch horizontal axis (X)</option>
              {lines.map((l, i) => <option key={l.id} value={l.id}>Line {i + 1}{(l as { construction?: boolean }).construction ? ' (construction)' : ''}</option>)}
            </select>
          </Row>
          <Row label="Revolve type">
            <select data-testid="fe-revtype" value={f.revType ?? 'one'} onChange={(e) => set({ revType: e.target.value as 'one' | 'mid' | 'two' })} className={inp}>
              <option value="one">Blind</option>
              <option value="mid">Mid Plane</option>
              <option value="two">Two Directions</option>
            </select>
          </Row>
          <Row label={f.revType === 'two' ? 'Angle 1' : 'Angle'}><ExprInput value={f.angle} onChange={(angle) => set({ angle })} unit="°" vars={vars} /></Row>
          {f.revType === 'two' && <Row label="Angle 2"><ExprInput value={f.angle2 ?? '90'} onChange={(angle2) => set({ angle2 })} unit="°" vars={vars} /></Row>}
          <Row label="Result"><ModeSelect value={f.mode} onChange={(m) => set({ mode: m })} hasBody={hasBody} /></Row>
        </>
      );
      break;
    }
    case 'fillet':
    case 'chamfer':
      body = (
        <>
          <PickButton mode="edges" current={mode.pick} label="Pick edges in the view" count={f.edges.length} />
          <label className="flex items-center justify-between py-1 text-[12.5px]">All edges <SwitchInput checked={!!f.all} onChange={(all) => set({ all })} /></label>
          {f.type === 'chamfer' && (
            <Row label="Chamfer mode">
              <div className="grid grid-cols-3 gap-1" data-testid="fe-chamfer-mode">
                {([['equal', 'Equal'], ['twoDist', '2 Distances'], ['distAngle', 'Dist × Angle']] as const).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => set({
                      chamferMode: m,
                      ...(m === 'twoDist' && f.distance2 === undefined ? { distance2: Number(f.radius) || 1 } : {}),
                      ...(m === 'distAngle' && f.chamferAngle === undefined ? { chamferAngle: 45 } : {}),
                    })}
                    className={`rounded-ui-sm border px-1 py-1 text-[11px] font-bold ${(f.chamferMode ?? 'equal') === m ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink'}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </Row>
          )}
          <Row label={f.type === 'fillet' ? (f.radius2 !== undefined ? 'Start radius' : 'Radius') : (f.chamferMode === 'twoDist' ? 'Distance 1' : 'Distance')}><ExprInput testid="fe-radius" value={f.radius} onChange={(radius) => set({ radius })} unit="mm" vars={vars} /></Row>
          {f.type === 'chamfer' && f.chamferMode === 'twoDist' && (
            <Row label="Distance 2 (mm)">
              <input data-testid="fe-distance2" type="number" min={0.05} step={0.5} value={f.distance2 ?? 1} onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v) && v > 0) set({ distance2: v }); }} className={`${inp} font-mono`} />
            </Row>
          )}
          {f.type === 'chamfer' && f.chamferMode === 'distAngle' && (
            <Row label="Chamfer angle (°)">
              <input data-testid="fe-chamfer-angle" type="number" min={1} max={89} step={1} value={f.chamferAngle ?? 45} onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) set({ chamferAngle: Math.max(1, Math.min(89, v)) }); }} className={`${inp} font-mono`} />
            </Row>
          )}
          {f.type === 'fillet' && <label className="flex items-center justify-between py-1 text-[12.5px]">Variable radius (start → end) <SwitchInput id="fe-variable" checked={f.radius2 !== undefined} onChange={(on) => set({ radius2: on ? f.radius : undefined })} /></label>}
          {f.type === 'fillet' && f.radius2 !== undefined && <Row label="End radius" hint="Along each edge, from its start to its end"><ExprInput testid="fe-radius2" value={f.radius2} onChange={(radius2) => set({ radius2 })} unit="mm" vars={vars} /></Row>}
          {f.edges.length > 0 && <Button variant="ghost" className="!min-h-7 text-xs" onClick={() => set({ edges: [] })}>Clear picked edges</Button>}
        </>
      );
      break;
    case 'shell':
      body = (
        <>
          <PickButton mode="faces" current={mode.pick} label="Pick faces to open (remove)" count={f.faces.length} />
          <Row label="Wall thickness" hint="Inward from the outside. No faces picked = closed hollow part."><ExprInput value={f.thickness} onChange={(thickness) => set({ thickness })} unit="mm" vars={vars} /></Row>
        </>
      );
      break;
    case 'hole': {
      const applyIso = (standard: string, fit: string) => {
        const row = ISO_HOLES[standard];
        if (!row) {
          set({ standard: standard === 'Custom' ? undefined : standard, fit: standard === 'Custom' ? undefined : fit });
          return;
        }
        if (fit === 'tap') {
          set({ standard, fit, kind: 'simple', diameter: String(row.tap) });
        } else if (fit === 'shcs') {
          set({ standard, fit, kind: 'counterbore', diameter: String(row.clearance), cbDiameter: String(row.shcsD), cbDepth: String(row.shcsH) });
        } else if (fit === 'fhcs') {
          set({ standard, fit, kind: 'countersink', diameter: String(row.clearance), cbDiameter: String(row.fhcsD), csAngle: '90' });
        } else {
          set({ standard, fit: 'clearance', kind: 'simple', diameter: String(row.clearance) });
        }
      };
      body = (
        <>
          <Row label="Sketch with hole centres" hint="Points or circles mark the centres. The hole goes into the face the sketch is on."><SketchSelect doc={doc} value={f.sketch} onChange={(sketch) => set({ sketch })} before={mode.isNew ? undefined : f.id} /></Row>
          <div className="grid grid-cols-2 gap-1.5">
            <Row label="ISO Metric Preset">
              <select data-testid="fe-hole-std" value={f.standard ?? 'Custom'} onChange={(e) => applyIso(e.target.value, f.fit ?? 'clearance')} className={inp}>
                <option value="Custom">Custom</option>
                {Object.keys(ISO_HOLES).map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </Row>
            <Row label="Fit / Fastener">
              <select data-testid="fe-hole-fit" disabled={!f.standard || f.standard === 'Custom'} value={f.fit ?? 'clearance'} onChange={(e) => applyIso(f.standard ?? 'M4', e.target.value)} className={`${inp} disabled:opacity-40`}>
                <option value="clearance">Clearance</option>
                <option value="tap">Tap drill</option>
                <option value="shcs">SHCS (C'bore)</option>
                <option value="fhcs">FHCS (C'sink)</option>
              </select>
            </Row>
          </div>
          <Row label="Type">
            <select value={f.kind} onChange={(e) => set({ kind: e.target.value as typeof f.kind })} className={inp}>
              <option value="simple">Simple</option>
              <option value="counterbore">Counterbore</option>
              <option value="countersink">Countersink</option>
            </select>
          </Row>
          <Row label="Diameter"><ExprInput value={f.diameter} onChange={(diameter) => set({ diameter, standard: undefined })} unit="mm" vars={vars} /></Row>
          <label className="flex items-center justify-between py-1 text-[12.5px]">Through all <SwitchInput checked={f.through} onChange={(through) => set({ through })} /></label>
          {!f.through && <Row label="Depth"><ExprInput value={f.depth} onChange={(depth) => set({ depth })} unit="mm" vars={vars} /></Row>}
          {f.kind !== 'simple' && <Row label={f.kind === 'counterbore' ? 'Counterbore diameter' : 'Countersink diameter'}><ExprInput value={f.cbDiameter ?? ''} onChange={(cbDiameter) => set({ cbDiameter })} unit="mm" vars={vars} /></Row>}
          {f.kind === 'counterbore' && <Row label="Counterbore depth"><ExprInput value={f.cbDepth ?? ''} onChange={(cbDepth) => set({ cbDepth })} unit="mm" vars={vars} /></Row>}
          {f.kind === 'countersink' && <Row label="Countersink angle"><ExprInput value={f.csAngle ?? '90'} onChange={(csAngle) => set({ csAngle })} unit="°" vars={vars} /></Row>}
        </>
      );
      break;
    }
    case 'pattern': {
      const at = doc.features.findIndex((x) => x.id === f.id);
      const tools = doc.features.slice(0, at < 0 ? undefined : at).filter((x) => ['extrude', 'revolve', 'hole', 'primitive', 'loft', 'sweep', 'text', 'coil', 'rib'].includes(x.type));
      const placed = f.kind === 'fill' || f.kind === 'table' || f.kind === 'points';
      body = (
        <>
          <Row label="Kind">
            <select data-testid="fe-pattern-kind" value={f.kind} onChange={(e) => set({ kind: e.target.value as typeof f.kind, ...(e.target.value === 'circular' ? { spacing: '360', dir: [0, 0, 1] as Vec3 } : e.target.value === 'curve' ? { spacing: '' } : e.target.value === 'fill' ? { spacing: '10', layout: f.layout ?? 'hex', margin: f.margin ?? '4', angle: f.angle ?? '0' } : e.target.value === 'table' ? { table: f.table ?? '20, 0\n20, 20' } : e.target.value === 'points' ? {} : { spacing: '20', dir: [1, 0, 0] as Vec3 }) })} className={inp}>
              <option value="linear">Linear</option>
              <option value="circular">Circular</option>
              <option value="curve">Along a curve</option>
              <option value="fill">Fill a shape</option>
              <option value="table">Table of positions</option>
              <option value="points">Sketch points</option>
            </select>
          </Row>
          <Row label="Features to repeat" hint="None ticked = the whole body">
            <div className="flex max-h-28 flex-col overflow-y-auto rounded-ui-sm border border-line p-1">
              {tools.map((t) => (
                <label key={t.id} className="flex items-center gap-1.5 text-[12.5px] text-ink">
                  <input type="checkbox" checked={f.features.includes(t.id)} onChange={(e) => set({ features: e.target.checked ? [...f.features, t.id] : f.features.filter((x) => x !== t.id) })} />
                  {t.name}
                </label>
              ))}
              {!tools.length && <span className="text-[12px] text-faint">No features yet.</span>}
            </div>
          </Row>
          {f.kind === 'curve' && <Row label="Path" hint="A sketch (lines / arcs) or a helix"><HelixSelect doc={doc} value={f.path ?? ''} onChange={(path) => set({ path })} before={mode.isNew ? undefined : f.id} /></Row>}
          {(f.kind === 'fill' || f.kind === 'points') && <Row label={f.kind === 'fill' ? 'Shape to fill' : 'Sketch with the points'} hint={f.kind === 'fill' ? 'A sketch with a closed shape. Holes in it stay empty.' : 'Every free point gets a copy of the original.'}><SketchSelect doc={doc} value={f.boundary ?? ''} onChange={(boundary) => set({ boundary, regions: [] })} before={mode.isNew ? undefined : f.id} /></Row>}
          {f.kind === 'fill' && (
            <>
              <PickButton mode="regions" current={mode.pick} label="Pick regions in the view" count={f.regions?.length || undefined} />
              <Row label="Layout">
                <select data-testid="fe-layout" value={f.layout ?? 'hex'} onChange={(e) => set({ layout: e.target.value as 'hex' })} className={inp}>
                  <option value="hex">Hexagonal (staggered)</option>
                  <option value="grid">Square grid</option>
                  <option value="rings">Rings around the original</option>
                </select>
              </Row>
              <Row label="Spacing (middle to middle)"><ExprInput testid="fe-spacing" value={f.spacing} onChange={(spacing) => set({ spacing })} unit="mm" vars={vars} /></Row>
              <Row label="Margin" hint="Least distance from a copy's middle to the outline (half its size + the wall you want)"><ExprInput testid="fe-margin" value={f.margin ?? '0'} onChange={(margin) => set({ margin })} unit="mm" vars={vars} /></Row>
              <Row label="Turn the layout"><ExprInput value={f.angle ?? '0'} onChange={(angle) => set({ angle })} unit="°" vars={vars} /></Row>
            </>
          )}
          {f.kind === 'table' && (
            <>
              <Row label="Copies (one per line): X, Y, Z, angle" hint="Y, Z and the angle may be left out (an empty Z keeps the height). Paste from a spreadsheet, or use formulas and variables.">
                <textarea data-testid="fe-table" rows={7} spellCheck={false} value={f.table ?? ''} onChange={(e) => set({ table: e.target.value })} className={`${inp} font-mono`} />
              </Row>
              <label className="flex items-center justify-between py-1 text-[12.5px]">Positions from the origin (not from the original) <SwitchInput checked={!!f.absolute} onChange={(absolute) => set({ absolute })} /></label>
            </>
          )}
          {!placed && f.kind !== 'curve' && <Row label={f.kind === 'linear' ? 'Direction' : 'Axis direction'}><AxisSelect value={f.dir} onChange={(dir) => set({ dir })} /></Row>}
          {f.kind === 'circular' && (
            <Row label="Axis goes through X / Y / Z">
              <div className="grid grid-cols-3 gap-1">
                {[0, 1, 2].map((k) => <input key={k} type="number" step="any" aria-label={`Axis ${'XYZ'[k]}`} data-testid={`fe-axis-${k}`} value={f.axisPoint?.[k] ?? 0} onChange={(e) => { const p: Vec3 = [...(f.axisPoint ?? [0, 0, 0])]; p[k] = e.target.valueAsNumber || 0; set({ axisPoint: p }); }} className={`${inp} font-mono`} />)}
              </div>
            </Row>
          )}
          {!placed && <Row label="Count"><ExprInput testid="fe-count" value={f.count} onChange={(count) => set({ count })} vars={vars} /></Row>}
          {placed ? null : f.kind === 'curve'
            ? <Row label="Spacing along the path" hint="Empty = spread evenly over the whole path"><input data-testid="fe-spacing" value={f.spacing} onChange={(e) => set({ spacing: e.target.value })} className={`${inp} font-mono`} /></Row>
            : <Row label={f.kind === 'linear' ? 'Spacing' : 'Total angle'}><ExprInput testid="fe-spacing" value={f.spacing} onChange={(spacing) => set({ spacing })} unit={f.kind === 'linear' ? 'mm' : '°'} vars={vars} /></Row>}
          {!placed && f.kind !== 'curve' && <label className="flex items-center justify-between py-1 text-[12.5px]">{f.kind === 'linear' ? 'Both directions (symmetric)' : 'Both ways round'} <SwitchInput id="fe-symmetric" checked={!!f.symmetric} onChange={(symmetric) => set({ symmetric })} /></label>}
          {f.kind === 'curve' && <label className="flex items-center justify-between py-1 text-[12.5px]">Turn copies with the path <SwitchInput checked={!!f.align} onChange={(align) => set({ align })} /></label>}
          {f.kind === 'linear' && (
            <>
              <Row label="Second direction (optional)"><AxisSelect value={f.dir2 ?? [0, 1, 0]} onChange={(dir2) => set({ dir2 })} /></Row>
              <Row label="Count 2"><ExprInput testid="fe-count2" value={f.count2 ?? '1'} onChange={(count2) => set({ count2 })} vars={vars} /></Row>
              <Row label="Spacing 2"><ExprInput value={f.spacing2 ?? '20'} onChange={(spacing2) => set({ spacing2 })} unit="mm" vars={vars} /></Row>
              <label className="flex items-center justify-between py-1 text-[12.5px]">Direction 2 both ways <SwitchInput checked={!!f.symmetric2} onChange={(symmetric2) => set({ symmetric2 })} /></label>
              <Row label="Stagger" hint="Every other row shifts this far along direction 1 (0 = straight grid)"><ExprInput testid="fe-stagger" value={f.stagger ?? '0'} onChange={(stagger) => set({ stagger })} unit="mm" vars={vars} /></Row>
            </>
          )}
          <Row label="Skip instances" hint={f.kind === 'linear' && (f.count2 ?? '1') !== '1' ? 'column:row pairs, e.g. 2:3, 4:1 (1:1 is the original; negative = the other side)' : 'numbers, e.g. 3, 5 (1 is the original; negative = the other side)'}><input data-testid="fe-skip" value={f.skip ?? ''} onChange={(e) => set({ skip: e.target.value })} className={`${inp} font-mono`} placeholder="none" /></Row>
          {build?.info?.[f.id]?.note && <p className="m-0 text-[11.5px] text-faint" data-testid="fe-pattern-note">{build.info[f.id]!.note}</p>}
        </>
      );
      break;
    }
    case 'mirror':
      body = (
        <>
          <Row label="Mirror plane"><PlaneSelect doc={doc} value={f.plane} onChange={(plane) => set({ plane })} featureId={f.id} /></Row>
          <PickButton mode="plane" current={mode.pick} label="…or pick a flat face" />
          <label className="flex items-center justify-between py-1 text-[12.5px]">Keep the original (merge) <SwitchInput checked={f.merge} onChange={(merge) => set({ merge })} /></label>
        </>
      );
      break;
    case 'plane': {
      const pMode = f.planeMode ?? 'offset';
      const pts: [Vec3, Vec3, Vec3] = f.pts ?? [[0, 0, 0], [20, 0, 0], [0, 20, 0]];
      const setPt = (pi: 0 | 1 | 2, k: 0 | 1 | 2, val: number) => {
        const next: [Vec3, Vec3, Vec3] = [[...pts[0]], [...pts[1]], [...pts[2]]];
        next[pi][k] = val;
        set({ pts: next });
      };
      body = (
        <>
          <Row label="Mode">
            <div className="grid grid-cols-3 gap-1" data-testid="fe-plane-mode">
              {([['offset', 'Offset'], ['midplane', 'Midplane'], ['threePoint', '3 Points']] as const).map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => set({
                    planeMode: m,
                    ...(m === 'midplane' && !f.base2 ? { base2: { kind: 'std', name: 'XY' } } : {}),
                    ...(m === 'threePoint' && !f.pts ? { pts: [[0, 0, 0], [20, 0, 0], [0, 20, 0]] } : {}),
                  })}
                  className={`rounded-ui-sm border px-1 py-1 text-[11px] font-bold ${pMode === m ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink'}`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </Row>
          {pMode === 'offset' && (
            <>
              <Row label="Based on"><PlaneSelect doc={doc} value={f.base} onChange={(base) => set({ base })} featureId={f.id} /></Row>
              <PickButton mode="plane" current={mode.pick} label="…or pick a flat face" />
              <Row label="Offset"><ExprInput value={f.offset} onChange={(offset) => set({ offset })} unit="mm" vars={vars} /></Row>
              <Row label="Tilt"><ExprInput value={f.angle ?? '0'} onChange={(angle) => set({ angle })} unit="°" vars={vars} /></Row>
            </>
          )}
          {pMode === 'midplane' && (
            <>
              <Row label="Plane 1"><PlaneSelect doc={doc} value={f.base} onChange={(base) => set({ base })} featureId={f.id} /></Row>
              <PickButton mode="plane" current={mode.pick} label="…or pick face 1" />
              <Row label="Plane 2"><PlaneSelect doc={doc} value={f.base2 ?? { kind: 'std', name: 'XY' }} onChange={(base2) => set({ base2 })} featureId={f.id} /></Row>
              <PickButton mode="plane2" current={mode.pick} label="…or pick face 2" />
            </>
          )}
          {pMode === 'threePoint' && (
            <>
              {([0, 1, 2] as const).map((pi) => (
                <Row key={pi} label={`Point ${pi + 1} (X / Y / Z mm)`}>
                  <div className="grid grid-cols-3 gap-1">
                    {([0, 1, 2] as const).map((k) => (
                      <input
                        key={k}
                        type="number"
                        step="any"
                        aria-label={`Point ${pi + 1} ${'XYZ'[k]}`}
                        value={pts[pi][k]}
                        onChange={(e) => setPt(pi, k, e.target.valueAsNumber || 0)}
                        className={`${inp} font-mono`}
                      />
                    ))}
                  </div>
                </Row>
              ))}
            </>
          )}
        </>
      );
      break;
    }
    case 'primitive':
      body = (
        <>
          <Row label="Shape">
            <select value={f.shape} onChange={(e) => set({ shape: e.target.value as typeof f.shape })} className={inp}>
              <option value="box">Box</option>
              <option value="cylinder">Cylinder</option>
              <option value="sphere">Sphere</option>
              <option value="cone">Cone</option>
              <option value="torus">Torus</option>
            </select>
          </Row>
          <Row label={f.shape === 'box' ? 'Width (X)' : f.shape === 'torus' ? 'Ring diameter' : 'Diameter'}><ExprInput value={f.a} onChange={(a) => set({ a })} unit="mm" vars={vars} /></Row>
          {(f.shape === 'box' || f.shape === 'cone' || f.shape === 'torus') && <Row label={f.shape === 'box' ? 'Depth (Y)' : f.shape === 'cone' ? 'Top diameter' : 'Tube diameter'}><ExprInput value={f.b} onChange={(b) => set({ b })} unit="mm" vars={vars} /></Row>}
          {(f.shape === 'box' || f.shape === 'cylinder' || f.shape === 'cone') && <Row label="Height (Z)"><ExprInput value={f.c} onChange={(c) => set({ c })} unit="mm" vars={vars} /></Row>}
          <Row label="Position X / Y / Z">
            <div className="grid grid-cols-3 gap-1">
              {[0, 1, 2].map((i) => <input key={i} value={f.position[i]} onChange={(e) => { const p = [...f.position] as [string, string, string]; p[i] = e.target.value; set({ position: p }); }} className={`${inp} font-mono`} />)}
            </div>
          </Row>
          <Row label="Result"><ModeSelect value={f.mode} onChange={(m) => set({ mode: m })} hasBody={hasBody} /></Row>
        </>
      );
      break;
    case 'loft':
      body = (
        <>
          <Row label="Profiles, in order" hint="Each sketch's first closed shape">
            <div className="flex max-h-32 flex-col overflow-y-auto rounded-ui-sm border border-line p-1">
              {sketches.map((s) => (
                <label key={s.id} className="flex items-center gap-1.5 text-[12.5px] text-ink">
                  <input type="checkbox" checked={f.sketches.includes(s.id)} onChange={(e) => set({ sketches: e.target.checked ? [...f.sketches, s.id] : f.sketches.filter((x) => x !== s.id) })} />
                  {s.name}{f.sketches.includes(s.id) ? ` (#${f.sketches.indexOf(s.id) + 1})` : ''}
                </label>
              ))}
            </div>
          </Row>
          <label className="flex items-center justify-between py-1 text-[12.5px]">Straight sides (ruled) <SwitchInput checked={!!f.ruled} onChange={(ruled) => set({ ruled })} /></label>
          <label className="flex items-center justify-between py-1 text-[12.5px]" title="Taper the first profile down to a single point (a cone or dome)">Start at a point <SwitchInput checked={!!f.startPoint} onChange={(on) => set({ startPoint: on ? ['0', '0', '-20'] : undefined })} /></label>
          {f.startPoint && (
            <Row label="Start point X / Y / Z (mm)">
              <div className="grid grid-cols-3 gap-1">
                {[0, 1, 2].map((i) => <input key={i} value={f.startPoint![i]} onChange={(e) => { const p = [...f.startPoint!] as [string, string, string]; p[i] = e.target.value; set({ startPoint: p }); }} className={`${inp} font-mono`} />)}
              </div>
            </Row>
          )}
          <label className="flex items-center justify-between py-1 text-[12.5px]" title="Taper the last profile up to a single point (a cone or dome)">End at a point <SwitchInput checked={!!f.endPoint} onChange={(on) => set({ endPoint: on ? ['0', '0', '50'] : undefined })} /></label>
          {f.endPoint && (
            <Row label="End point X / Y / Z (mm)">
              <div className="grid grid-cols-3 gap-1">
                {[0, 1, 2].map((i) => <input key={i} value={f.endPoint![i]} onChange={(e) => { const p = [...f.endPoint!] as [string, string, string]; p[i] = e.target.value; set({ endPoint: p }); }} className={`${inp} font-mono`} />)}
              </div>
            </Row>
          )}
          <Row label="Result"><ModeSelect value={f.mode} onChange={(m) => set({ mode: m })} hasBody={hasBody} /></Row>
        </>
      );
      break;
    case 'sweep':
      body = (
        <>
          <Row label="Profile sketch"><SketchSelect doc={doc} value={f.profile} onChange={(profile) => set({ profile })} before={mode.isNew ? undefined : f.id} /></Row>
          <Row label="Path" hint="A sketch (connected lines / arcs) or a helix; start the path at the profile"><HelixSelect doc={doc} value={f.path} onChange={(path) => set({ path })} before={mode.isNew ? undefined : f.id} /></Row>
          <Row label="Guide rail" hint="Optional: a second sketch or helix that steers how the profile is turned along the path (an orientation guide; it does not scale the profile to the rail)">
            <HelixSelect doc={doc} value={f.guide ?? ''} onChange={(guide) => set({ guide: guide || undefined })} before={mode.isNew ? undefined : f.id} />
          </Row>
          {!f.guide && (
            <Row label="Orientation" hint="How the profile is turned along the path">
              <select value={f.orient ?? 'frenet'} onChange={(e) => set({ orient: e.target.value as 'frenet' | 'keep' | 'orthogonal' })} className={inp}>
                <option value="frenet">Follow path (corrected)</option>
                <option value="keep">Keep orientation</option>
                <option value="orthogonal">Perpendicular to path</option>
              </select>
            </Row>
          )}
          <Row label="Result"><ModeSelect value={f.mode} onChange={(m) => set({ mode: m })} hasBody={hasBody} /></Row>
        </>
      );
      break;
    case 'import':
      body = (
        <>
          <p className="m-0 text-[12.5px] text-muted">{f.fileName}: an exact body. Fillet its edges, sketch on its faces and cut into it like any other part.</p>
          <Row label="Result"><ModeSelect value={f.mode} onChange={(m) => set({ mode: m })} hasBody={hasBody} /></Row>
        </>
      );
      break;
    case 'text':
      body = (
        <>
          <Row label="Text"><input data-testid="fe-text" value={f.text} onChange={(e) => set({ text: e.target.value })} className={inp} dir="auto" /></Row>
          <Row label="Font">
            <select value={f.font} onChange={(e) => set({ font: e.target.value })} className={inp}>
              {CAD_FONTS.map((x) => <option key={x} value={x}>{x.replace(/-/g, ' ')}</option>)}
            </select>
          </Row>
          <Row label="On"><PlaneSelect doc={doc} value={f.plane} onChange={(plane) => set({ plane })} featureId={f.id} /></Row>
          <PickButton mode="plane" current={mode.pick} label="…or pick a flat face" />
          <Row label="Size"><ExprInput value={f.size} onChange={(size) => set({ size })} unit="mm" vars={vars} /></Row>
          <Row label="Depth"><ExprInput value={f.depth} onChange={(depth) => set({ depth })} unit="mm" vars={vars} /></Row>
          <Row label="Centre X / Y on the plane">
            <div className="grid grid-cols-2 gap-1">
              <input value={f.x} onChange={(e) => set({ x: e.target.value })} className={`${inp} font-mono`} />
              <input value={f.y} onChange={(e) => set({ y: e.target.value })} className={`${inp} font-mono`} />
            </div>
          </Row>
          <Row label="Result">
            <div className="grid grid-cols-3 gap-1">
              {([['add', 'Emboss'], ['cut', 'Engrave'], ['new', 'New body']] as const).map(([m, l]) => (
                <button key={m} type="button" onClick={() => set({ mode: m })} className={`rounded-ui-sm border px-1 py-1 text-[11.5px] font-bold ${f.mode === m ? 'border-accent bg-accent text-white' : 'border-line text-muted'}`}>{l}</button>
              ))}
            </div>
          </Row>
          <p className="m-0 text-[11px] text-faint">Arabic letters are placed one by one (not joined) in CAD text; use the Model tab's text tool for joined Arabic.</p>
        </>
      );
      break;
    case 'thread':
      body = (
        <>
          <PickButton mode="faces" current={mode.pick} label={f.face.point.some((v) => v !== 0) ? 'Cylindrical face picked ✓ (pick again)' : 'Pick a pin or hole face'} />
          <label className="flex items-center justify-between py-1 text-[12.5px]">Internal (cut into a hole) <SwitchInput checked={f.internal} onChange={(internal) => set({ internal })} /></label>
          <Row label="Pitch" hint="M3 0.5 · M4 0.7 · M5 0.8 · M6 1 · M8 1.25 · M10 1.5"><ExprInput value={f.pitch} onChange={(pitch) => set({ pitch })} unit="mm" vars={vars} /></Row>
          <Row label="Thread depth"><ExprInput value={f.depth} onChange={(depth) => set({ depth })} unit="mm" vars={vars} /></Row>
          <Row label="Length" hint="Defaults to the whole face"><ExprInput value={f.length} onChange={(length) => set({ length })} unit="mm" vars={vars} /></Row>
        </>
      );
      break;
    default:
      body = <ExtraEditor f={f} set={set} doc={doc} vars={vars} pick={mode.pick} isNew={mode.isNew} build={build} hasBody={hasBody} />;
  }
  return (
    <aside className="flex w-[300px] shrink-0 flex-col border-l border-line bg-surface" data-testid="feature-editor">
      <header className="border-b border-line px-3.5 py-2.5">
        <span className="block text-[11px] font-bold uppercase tracking-[0.8px] text-accent-soft">{mode.isNew ? 'New' : 'Edit'} {FEATURE_LABEL[f.type]}</span>
        <input value={f.name} onChange={(e) => set({ name: e.target.value })} className="mt-0.5 w-full bg-transparent text-[14px] font-extrabold text-ink outline-none" />
      </header>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2"
        onKeyDown={(k) => { const el = k.target as HTMLInputElement; if (k.key === 'Enter' && el.tagName === 'INPUT' && el.type !== 'checkbox') commitFeature(); }}
      >
        {body}
        {err && <p role="alert" className="mt-2 rounded-ui-sm border border-err bg-err/10 px-2 py-1.5 text-[12px] text-[#ffd3d6]" data-testid="feature-error">{err}</p>}
      </div>
      <footer className="flex gap-2 border-t border-line px-3.5 py-2.5">
        <Button variant="ghost" className="flex-1" onClick={cancel}>Cancel</Button>
        <Button variant="primary" className="flex-1" onClick={commitFeature} data-testid="feature-ok">OK ✓</Button>
      </footer>
    </aside>
  );
}
