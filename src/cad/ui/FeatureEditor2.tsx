import type { ReactNode } from 'react';
import { Button, SwitchInput } from '../../ui/primitives';
import type { PickMode } from '../cadStore';
import type { CadBuild } from '../engine/client';
import type { CadDoc, Feature, SketchFeature } from '../types';
import type { BendRule, BendTableRow, ExtraFeature } from '../featuresExtra';
import { SCRIPT_EXAMPLES } from '../scriptExamples';
import { ExprInput, inp, ModeSelect, PickButton, PlaneSelect, Row, SketchSelect } from './FeatureEditor';

function Toggle({ id, label, checked, onChange }: { id?: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-2 py-1 text-[12.5px]" htmlFor={id}>
      {label} <SwitchInput id={id} checked={checked} onChange={onChange} />
    </label>
  );
}

function Choice<T extends string>({ value, options, onChange, testid }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; testid?: string }) {
  const tight = options.length >= 5;
  return (
    <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }} data-testid={testid}>
      {options.map(([v, l]) => (
        <button key={v} type="button" data-value={v} onClick={() => onChange(v)} className={`truncate rounded-ui-sm border py-1 font-bold ${tight ? 'px-0.5 text-[10.5px]' : 'px-1 text-[11.5px]'} ${value === v ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink'}`}>{l}</button>
      ))}
    </div>
  );
}

/** Sketches and helix features before a feature (paths for sweeps / curve patterns). */
export function HelixSelect({ doc, value, onChange, before }: { doc: CadDoc; value: string; onChange: (id: string) => void; before?: string }) {
  const end = before ? doc.features.findIndex((f) => f.id === before) : -1;
  const list = doc.features.slice(0, end >= 0 ? end : undefined).filter((f) => f.type === 'sketch' || f.type === 'helix');
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={inp} data-testid="fe-path">
      <option value="">— pick a path —</option>
      {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  );
}

function BodyList({ count, value, onChange, testid, exclude }: { count: number; value: number[]; onChange: (v: number[]) => void; testid: string; exclude?: number[] }) {
  return (
    <div className="flex flex-wrap gap-1" data-testid={testid}>
      {Array.from({ length: count }, (_, i) => i).map((i) => (
        <label key={i} className={`flex items-center gap-1 rounded-ui-sm border px-1.5 py-0.5 text-[12px] ${value.includes(i) ? 'border-accent text-ink' : 'border-line text-muted'} ${exclude?.includes(i) ? 'opacity-40' : ''}`}>
          <input type="checkbox" checked={value.includes(i)} disabled={exclude?.includes(i)} onChange={(e) => onChange(e.target.checked ? [...value, i].sort((a, b) => a - b) : value.filter((x) => x !== i))} />
          Body {i + 1}
        </label>
      ))}
      {!count && <span className="text-[12px] text-faint">No parts before this feature.</span>}
    </div>
  );
}

interface Props {
  f: Feature;
  set: (patch: Partial<Feature>) => void;
  doc: CadDoc;
  vars: Record<string, number>;
  pick: PickMode;
  isNew: boolean;
  build: CadBuild | null;
  hasBody: boolean;
}

/** Property manager bodies of the advanced features. */
export function ExtraEditor({ f: f0, set: set0, doc, vars, pick, isNew, build, hasBody }: Props) {
  const f = f0 as ExtraFeature;
  const set = set0 as (p: Partial<ExtraFeature>) => void;
  const X = (label: string, key: string, unit?: string, hint?: string) => (
    <Row label={label} hint={hint}><ExprInput testid={`fe-${key}`} value={String((f as unknown as Record<string, string>)[key] ?? '')} onChange={(v) => set({ [key]: v } as Partial<ExtraFeature>)} unit={unit} vars={vars} /></Row>
  );
  const sketchSel = (label: string, hint?: string) => <Row label={label} hint={hint}><SketchSelect doc={doc} value={(f as { sketch: string }).sketch} onChange={(sketch) => set({ sketch } as Partial<ExtraFeature>)} before={isNew ? undefined : f.id} /></Row>;
  const facesPick = (label: string) => <PickButton mode="faces" current={pick} label={label} count={(f as { faces: unknown[] }).faces.length} />;
  const edgesPick = (label: string) => <PickButton mode="edges" current={pick} label={label} count={(f as { edges: unknown[] }).edges.length} />;
  const clear = (key: 'faces' | 'edges') => ((f as unknown as Record<string, unknown[]>)[key]!.length > 0 ? <Button variant="ghost" className="!min-h-7 text-xs" onClick={() => set({ [key]: [] } as Partial<ExtraFeature>)}>Clear picked {key}</Button> : null);
  const info = build?.info?.[f.id];
  let body: ReactNode = null;
  switch (f.type) {
    case 'sheetmetal': {
      const rule: BendRule = f.bendRule ?? 'k';
      const rows: BendTableRow[] = f.bendTable ?? [];
      const setRow = (i: number, patch: Partial<BendTableRow>) =>
        set({ bendTable: rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
      body = (
        <>
          {sketchSel('Sketch', 'A closed shape makes a base flange; a chain of lines makes walls with bends at the corners.')}
          {X('Thickness', 'thickness', 'mm')}
          {X('Bend radius (inside)', 'radius', 'mm')}
          <Row label="Bend allowance rule">
            <select
              data-testid="fe-bendrule"
              value={rule}
              onChange={(e) => {
                const bendRule = e.target.value as BendRule;
                set({
                  bendRule,
                  ...(bendRule === 'ba' && !f.bendValue ? { bendValue: '3.0' } : {}),
                  ...(bendRule === 'bd' && !f.bendValue ? { bendValue: '2.5' } : {}),
                  ...(bendRule === 'table' && !rows.length ? { bendTable: [{ angle: 90, radius: 2, ba: 3.8 }] } : {}),
                });
              }}
              className={inp}
            >
              <option value="k">K-factor</option>
              <option value="ba">Bend allowance (90°)</option>
              <option value="bd">Bend deduction (90°)</option>
              <option value="table">Bend table</option>
            </select>
          </Row>
          {rule === 'k' && X('K-factor', 'kFactor', '', 'Where the neutral layer sits in the thickness (0.3–0.5). Bend allowance = angle × (R + K·t).')}
          {rule === 'ba' && X('Bend allowance (90°)', 'bendValue', 'mm', 'Developed bend length for a 90° bend; other angles scale linearly.')}
          {rule === 'bd' && X('Bend deduction (90°)', 'bendValue', 'mm', 'Material deducted for a 90° bend: BA₉₀ = 2(R + t) − BD.')}
          {rule === 'table' && (
            <Row label="Bend table" hint="Angle (°), inside radius (mm), thickness (opt), BA (mm)">
              <div className="flex flex-col gap-1" data-testid="fe-bendtable">
                <div className="grid grid-cols-[1fr_1fr_1fr_1fr_auto] gap-1 text-[10px] font-bold uppercase text-faint">
                  <span>Ang°</span><span>Rad</span><span>Thick</span><span>BA</span><span />
                </div>
                {rows.map((r, i) => (
                  <div key={i} className="grid grid-cols-[1fr_1fr_1fr_1fr_auto] items-center gap-1">
                    <input type="number" step="any" aria-label={`Row ${i + 1} angle`} value={r.angle} onChange={(e) => setRow(i, { angle: e.target.valueAsNumber || 0 })} className={`${inp} !px-1 font-mono text-[11.5px]`} />
                    <input type="number" step="any" aria-label={`Row ${i + 1} radius`} value={r.radius} onChange={(e) => setRow(i, { radius: e.target.valueAsNumber || 0 })} className={`${inp} !px-1 font-mono text-[11.5px]`} />
                    <input type="number" step="any" aria-label={`Row ${i + 1} thickness`} placeholder="any" value={r.thickness ?? ''} onChange={(e) => setRow(i, { thickness: e.target.value === '' ? undefined : e.target.valueAsNumber })} className={`${inp} !px-1 font-mono text-[11.5px]`} />
                    <input type="number" step="any" aria-label={`Row ${i + 1} BA`} value={r.ba} onChange={(e) => setRow(i, { ba: e.target.valueAsNumber || 0 })} className={`${inp} !px-1 font-mono text-[11.5px]`} />
                    <button type="button" className="px-0.5 text-err" aria-label={`Remove row ${i + 1}`} onClick={() => set({ bendTable: rows.filter((_, j) => j !== i) })}>×</button>
                  </div>
                ))}
                <Button variant="ghost" className="!min-h-7 text-xs" onClick={() => set({ bendTable: [...rows, { angle: 90, radius: rows[rows.length - 1]?.radius ?? 2, ba: 3.8 }] })}>+ Bend row</Button>
              </div>
            </Row>
          )}
          {X('Depth (open sketch)', 'depth', 'mm', 'How far the line profile is extruded')}
          <Toggle id="fe-flip" label="Material on the other side" checked={!!f.flip} onChange={(flip) => set({ flip })} />
          <Toggle label="Depth to the other side" checked={!!f.flipDepth} onChange={(flipDepth) => set({ flipDepth })} />
        </>
      );
      break;
    }
    case 'flange':
    case 'hem': {
      const hem = f.type === 'hem';
      body = (
        <>
          {edgesPick('Pick wall edges in the view')}
          {clear('edges')}
          {X(hem ? 'Hem length' : 'Length', 'length', 'mm', 'Flat length after the bend')}
          {!hem && X('Angle', 'angle', '°')}
          {hem ? (
            <>
              <Row label="Hem"><Choice value={f.hemType ?? 'open'} options={[['open', 'Open'], ['closed', 'Closed'], ['teardrop', 'Tear-drop'], ['rolled', 'Rolled']]} onChange={(hemType) => set({ hemType, hemAngle: hemType === 'rolled' ? '270' : '210', ...(hemType === 'teardrop' ? { radius: '2', length: '6' } : {}) })} testid="fe-hemtype" /></Row>
              {(f.hemType === 'teardrop' || f.hemType === 'rolled') && X('Curl angle', 'hemAngle', '°')}
              {f.hemType !== 'closed' && X(f.hemType === 'teardrop' || f.hemType === 'rolled' ? 'Curl radius' : 'Gap', 'radius', 'mm', 'Space between the hem and the wall')}
            </>
          ) : (
            <Row label="Bend radius" hint="Empty = the sheet's radius"><input data-testid="fe-radius" value={f.radius} onChange={(e) => set({ radius: e.target.value })} className={`${inp} font-mono`} placeholder="sheet default" /></Row>
          )}
          <Row label="Position">
            <select data-testid="fe-position" value={f.position} onChange={(e) => set({ position: e.target.value as typeof f.position })} className={inp}>
              <option value="bendOutside">Bend outside (added past the edge)</option>
              <option value="materialInside">Material inside (flush with the edge)</option>
              <option value="materialOutside">Material outside</option>
            </select>
          </Row>
          <Toggle id="fe-flip" label="Bend the other way" checked={!!f.flip} onChange={(flip) => set({ flip })} />
          <div className="grid grid-cols-2 gap-1">
            {X('Inset start', 'inset0', 'mm')}
            {X('Inset end', 'inset1', 'mm')}
          </div>
          <Row label="Bend relief" hint="Cut where an inset flange meets the wall">
            <Choice testid="fe-relief" value={f.relief} options={[['none', 'None'], ['rect', 'Rect'], ['obround', 'Obround'], ['tear', 'Tear']]} onChange={(relief) => set({ relief })} />
          </Row>
          {f.relief !== 'none' && (
            <div className="grid grid-cols-2 gap-1">
              <Row label="Relief width"><input value={f.reliefWidth} onChange={(e) => set({ reliefWidth: e.target.value })} className={`${inp} font-mono`} placeholder="= t" /></Row>
              <Row label="Relief depth"><input value={f.reliefDepth} onChange={(e) => set({ reliefDepth: e.target.value })} className={`${inp} font-mono`} placeholder="= R + t" /></Row>
            </div>
          )}
          <Row label="Corner relief" hint="Where this flange meets another bend at a corner">
            <Choice testid="fe-corner" value={f.corner} options={[['none', 'None'], ['square', 'Square'], ['round', 'Round'], ['obround', 'Obround'], ['tear', 'Tear']]} onChange={(corner) => set({ corner })} />
          </Row>
          {f.corner !== 'none' && <Row label="Corner relief size"><input value={f.cornerSize} onChange={(e) => set({ cornerSize: e.target.value })} className={`${inp} font-mono`} placeholder="= R + t" /></Row>}
        </>
      );
      break;
    }
    case 'jog':
      body = (
        <>
          {sketchSel('Jog line sketch', 'Sketch on a wall face; its first line is where the wall steps.')}
          {X('Offset', 'offset', 'mm')}
          {X('Angle', 'angle', '°')}
          <Toggle label="Move the other side" checked={!!f.flipSide} onChange={(flipSide) => set({ flipSide })} />
          <Toggle id="fe-flip" label="Jog toward the other face" checked={!!f.flip} onChange={(flip) => set({ flip })} />
        </>
      );
      break;
    case 'louver':
      body = (
        <>
          {sketchSel('Sketch with louver centres', 'Points on a face of the part (a sheet-metal wall or any plate).')}
          {X('Length', 'length', 'mm')}
          {X('Width (opening)', 'width', 'mm')}
          {X('Height', 'height', 'mm')}
          {X('Sheet thickness', 'thickness', 'mm', 'Used when the face is not on a sheet-metal part')}
          <Toggle label="Long side along the sketch Y axis" checked={!!f.alongY} onChange={(alongY) => set({ alongY })} />
          <Toggle id="fe-flip" label="Form toward the other side" checked={!!f.flip} onChange={(flip) => set({ flip })} />
          <Toggle label="Open the other way" checked={!!f.reverse} onChange={(reverse) => set({ reverse })} />
        </>
      );
      break;
    case 'rip':
      body = (
        <>
          {edgesPick('Pick the edges to rip')}
          {clear('edges')}
          {X('Gap', 'gap', 'mm', 'Width of the slit')}
          {X('Depth', 'depth', 'mm', 'How far the slit cuts in from the edge')}
        </>
      );
      break;
    case 'sketchBend':
      body = (
        <>
          {sketchSel('Bend line sketch', 'Sketch on a wall face; its first line is the bend line.')}
          {X('Angle', 'angle', '°')}
          <Row label="Bend radius" hint="Empty = the sheet's radius"><input data-testid="fe-radius" value={f.radius} onChange={(e) => set({ radius: e.target.value })} className={`${inp} font-mono`} placeholder="sheet default" /></Row>
          <Row label="The line is"><Choice value={f.position} options={[['centerline', 'Bend centre'], ['start', 'Bend start'], ['end', 'Bend end']]} onChange={(position) => set({ position })} /></Row>
          <Toggle label="Move the other side" checked={!!f.flipSide} onChange={(flipSide) => set({ flipSide })} />
          <Toggle id="fe-flip" label="Bend toward the other face" checked={!!f.flip} onChange={(flip) => set({ flip })} />
        </>
      );
      break;
    case 'miterFlange':
      body = (
        <>
          {edgesPick('Pick the wall edges (neighbours meet in a mitre)')}
          {clear('edges')}
          {X('Length', 'length', 'mm')}
          {X('Angle', 'angle', '°')}
          {X('Second leg', 'length2', 'mm', '0 = only one leg')}
          {X('Second angle', 'angle2', '°')}
          <Toggle label="Second leg bends back (Z shape)" checked={!!f.back} onChange={(back) => set({ back })} />
          <Row label="Bend radius" hint="Empty = the sheet's radius"><input data-testid="fe-radius" value={f.radius} onChange={(e) => set({ radius: e.target.value })} className={`${inp} font-mono`} placeholder="sheet default" /></Row>
          {X('Gap at corners', 'gap', 'mm')}
          <Toggle id="fe-flip" label="Bend the other way" checked={!!f.flip} onChange={(flip) => set({ flip })} />
        </>
      );
      break;
    case 'formed':
      body = (
        <>
          <Row label="Form"><Choice testid="fe-form" value={f.kind} options={[['dimple', 'Dimple'], ['countersink', 'Countersink'], ['lance', 'Lance'], ['bead', 'Bead']]} onChange={(kind) => set({ kind, ...({ dimple: { size: '10', height: '3', angle: '30' }, countersink: { size: '10', size2: '5', angle: '90' }, lance: { size: '12', size2: '8', height: '30' }, bead: { size: '8' } }[kind]) })} /></Row>
          {sketchSel(f.kind === 'bead' ? 'Sketch with lines' : 'Sketch with points', 'A sketch on a face of the part.')}
          {X(f.kind === 'lance' ? 'Length' : f.kind === 'bead' ? 'Width' : 'Diameter', 'size', 'mm')}
          {(f.kind === 'countersink' || f.kind === 'lance') && X(f.kind === 'lance' ? 'Width' : 'Hole diameter', 'size2', 'mm')}
          {(f.kind === 'dimple' || f.kind === 'lance') && X(f.kind === 'lance' ? 'Tab angle' : 'Height', 'height', f.kind === 'lance' ? '°' : 'mm')}
          {(f.kind === 'dimple' || f.kind === 'countersink') && X(f.kind === 'dimple' ? 'Wall angle' : 'Cone angle', 'angle', '°')}
          {X('Sheet thickness', 'thickness', 'mm', 'Used when the face is not on a sheet-metal part')}
        </>
      );
      break;
    case 'convertSheet':
      body = (
        <>
          {facesPick('Pick the face that stays in place')}
          {clear('faces')}
          {edgesPick('Pick the edges that become bends')}
          {clear('edges')}
          {X('Thickness', 'thickness', 'mm')}
          {X('Bend radius', 'radius', 'mm')}
          {X('K-factor', 'kFactor')}
          {X('Gap at open corners', 'gap', 'mm')}
          <Toggle label="Material outside the solid" checked={!!f.outside} onChange={(outside) => set({ outside })} />
        </>
      );
      break;
    case 'loftedBend':
      body = (
        <>
          {sketchSel('First profile')}
          <Row label="Second profile"><SketchSelect doc={doc} value={f.sketch2} onChange={(sketch2) => set({ sketch2 })} before={isNew ? undefined : f.id} /></Row>
          {X('Thickness', 'thickness', 'mm')}
          {X('Facets', 'facets', '', 'More facets = smoother, and more bend lines on the flat')}
        </>
      );
      break;
    case 'rib':
      body = (
        <>
          {sketchSel('Rib sketch', 'Open lines; each is extended until it meets the part.')}
          {X('Thickness', 'thickness', 'mm')}
          <Row label="Grows">
            <Choice testid="fe-direction" value={f.direction} options={[['parallel', 'In the sketch plane'], ['normal', 'Along the normal']]} onChange={(direction) => set({ direction })} />
          </Row>
          <Toggle label="Thickness on both sides of the line" checked={f.symmetric !== false} onChange={(symmetric) => set({ symmetric })} />
          <Toggle id="fe-flip" label="Try the other side first" checked={!!f.flip} onChange={(flip) => set({ flip })} />
        </>
      );
      break;
    case 'split':
      body = (
        <>
          <Row label="Split with"><Choice testid="fe-by" value={f.by} options={[['plane', 'Plane'], ['face', 'Face / surface']]} onChange={(by) => set({ by })} /></Row>
          {f.by === 'plane' ? (
            <>
              <Row label="Plane"><PlaneSelect doc={doc} value={f.plane} onChange={(plane) => set({ plane })} featureId={f.id} /></Row>
              <PickButton mode="plane" current={pick} label="…or pick a flat face" />
            </>
          ) : (
            <>
              <PickButton mode="tool" current={pick} label={f.face ? 'Cutting face picked ✓ (pick again)' : 'Pick the cutting face'} />
              <Toggle label="Extend flat faces to a full plane" checked={!!f.extend} onChange={(extend) => set({ extend })} />
            </>
          )}
          <Row label="Keep"><Choice testid="fe-keep" value={f.keep} options={[['both', 'Both'], ['positive', 'Front side'], ['negative', 'Back side']]} onChange={(keep) => set({ keep })} /></Row>
        </>
      );
      break;
    case 'boolean': {
      const n = info?.bodiesBefore ?? build?.bodies.length ?? 0;
      body = (
        <>
          <Row label="Operation"><Choice testid="fe-op" value={f.op} options={[['union', 'Union'], ['subtract', 'Subtract'], ['intersect', 'Intersect']]} onChange={(op) => set({ op })} /></Row>
          <Row label="Targets"><BodyList testid="fe-targets" count={n} value={f.targets} onChange={(targets) => set({ targets })} exclude={f.tools} /></Row>
          <PickButton mode="targets" current={pick} label="…or click target parts" />
          <Row label={f.op === 'union' ? 'Also merge' : 'Tools'}><BodyList testid="fe-tools" count={n} value={f.tools} onChange={(tools) => set({ tools })} exclude={f.targets} /></Row>
          <PickButton mode="tools" current={pick} label="…or click tool parts" />
          <Toggle id="fe-keep-tools" label="Keep the tools" checked={!!f.keepTools} onChange={(keepTools) => set({ keepTools })} />
        </>
      );
      break;
    }
    case 'transformBody': {
      const n = info?.bodiesBefore ?? build?.bodies.length ?? 0;
      const numTargets = f.targets.map((t) => Number(t)).filter((x) => Number.isInteger(x) && x >= 0);
      body = (
        <>
          <Row label="Operation"><Choice testid="fe-transform-op" value={f.op} options={[['move', 'Move / Rotate'], ['scale', 'Scale']]} onChange={(op) => set({ op })} /></Row>
          <Row label="Bodies" hint="None ticked = all bodies"><BodyList testid="fe-transform-targets" count={n} value={numTargets} onChange={(v) => set({ targets: v.map(String) })} /></Row>
          {f.op === 'move' ? (
            <>
              <div className="grid grid-cols-3 gap-1">
                {X('ΔX', 'dx', 'mm')}
                {X('ΔY', 'dy', 'mm')}
                {X('ΔZ', 'dz', 'mm')}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {X('Rot X', 'rx', '°')}
                {X('Rot Y', 'ry', '°')}
                {X('Rot Z', 'rz', '°')}
              </div>
            </>
          ) : (
            <>
              <Toggle id="fe-uniform" label="Uniform scale" checked={!!f.uniform} onChange={(uniform) => set({ uniform })} />
              {f.uniform ? (
                X('Scale factor', 'sx', '×')
              ) : (
                <div className="grid grid-cols-3 gap-1">
                  {X('Scale X', 'sx', '×')}
                  {X('Scale Y', 'sy', '×')}
                  {X('Scale Z', 'sz', '×')}
                </div>
              )}
            </>
          )}
          <Toggle id="fe-copy" label="Keep original (copy)" checked={!!f.copy} onChange={(copy) => set({ copy })} />
        </>
      );
      break;
    }
    case 'helix':
    case 'coil':
      body = (
        <>
          <Row label="Base plane (axis = its normal)"><PlaneSelect doc={doc} value={f.plane} onChange={(plane) => set({ plane })} featureId={f.id} /></Row>
          <PickButton mode="plane" current={pick} label="…or pick a flat face" />
          <div className="grid grid-cols-2 gap-1">{X('Centre X', 'cx', 'mm')}{X('Centre Y', 'cy', 'mm')}</div>
          {X('Radius', 'radius', 'mm')}
          {X('Pitch', 'pitch', 'mm')}
          {X('Turns', 'turns')}
          {X('Taper angle', 'taper', '°', 'Positive widens, negative narrows')}
          {X('Start angle', 'start', '°')}
          <Toggle label="Left-handed" checked={!!f.leftHand} onChange={(leftHand) => set({ leftHand })} />
          {f.type === 'coil' && (
            <>
              {X('Wire size', 'wire', 'mm')}
              <Row label="Wire section"><Choice value={f.section} options={[['round', 'Round'], ['square', 'Square']]} onChange={(section) => set({ section })} /></Row>
              {X('Closed end turns', 'closedTurns', '', 'Dead turns at each end, pitched at the wire size')}
              <Toggle id="fe-ground" label="Ground (flat) ends" checked={!!f.ground} onChange={(ground) => set({ ground })} />
              <Row label="Result"><ModeSelect value={f.mode} onChange={(mode) => set({ mode })} hasBody={hasBody} /></Row>
            </>
          )}
          {info?.length !== undefined && <p className="m-0 text-[11.5px] text-faint" data-testid="fe-helix-length">Path length {info.length.toFixed(2)} mm{f.type === 'helix' ? ' — use it as a Sweep path or a curve pattern.' : ''}</p>}
        </>
      );
      break;
    case 'draft':
      body = (
        <>
          {facesPick('Pick faces to draft')}
          {clear('faces')}
          <Row label="Neutral plane (pull direction = its normal)"><PlaneSelect doc={doc} value={f.neutral} onChange={(neutral) => set({ neutral })} featureId={f.id} /></Row>
          <PickButton mode="plane" current={pick} label="…or pick a flat face" />
          {X('Draft angle', 'angle', '°')}
          <Toggle id="fe-flip" label="Reverse the pull direction" checked={!!f.flip} onChange={(flip) => set({ flip })} />
        </>
      );
      break;
    case 'wrap':
      body = (
        <>
          {sketchSel('Sketch to wrap', 'Its closed shapes wrap onto the cylinder: the sketch X goes around (as arc length), the sketch Y runs along the axis.')}
          <PickButton mode="faces" current={pick} label="Pick the cylindrical face" count={f.face && (f.face.name || f.face.point.some((v) => v !== 0)) ? 1 : 0} />
          <Row label="Type">
            <select data-testid="fe-wraptype" value={f.wrapType} onChange={(e) => set({ wrapType: e.target.value as 'emboss' | 'deboss' })} className={inp}>
              <option value="emboss">Emboss (raise)</option>
              <option value="deboss">Deboss (groove)</option>
            </select>
          </Row>
          {X('Height / depth', 'depth', 'mm', 'Radial height of the raised shape, or depth of the groove.')}
          {X('Offset around', 'around', 'mm', 'Shift the shape around the cylinder (arc length).')}
          {X('Offset along axis', 'along', 'mm', 'Shift the shape along the cylinder axis.')}
          <Toggle id="fe-flip" label="Mirror (wrap the other way round)" checked={!!f.flip} onChange={(flip) => set({ flip })} />
          <p className="px-1 text-[11px] leading-snug text-faint">Cylindrical faces only. Scribe (split without adding or removing material) is not available yet.</p>
        </>
      );
      break;
    case 'offsetSurface':
      body = (<>{facesPick('Pick faces to copy')}{clear('faces')}{X('Offset', 'distance', 'mm', 'Along the face normal; 0 copies the faces')}</>);
      break;
    case 'thicken':
      body = (
        <>
          {facesPick('Pick surface faces')}
          {clear('faces')}
          {X('Thickness', 'thickness', 'mm')}
          <Toggle id="fe-flip" label="Other side" checked={!!f.flip} onChange={(flip) => set({ flip })} />
          <Toggle label="Both sides (centred)" checked={!!f.both} onChange={(both) => set({ both })} />
          <Row label="Result"><ModeSelect value={f.mode} onChange={(mode) => set({ mode })} hasBody={hasBody} /></Row>
        </>
      );
      break;
    case 'fillSurface':
      body = (
        <>
          {edgesPick('Pick a closed loop of edges')}
          {clear('edges')}
          <Toggle id="fe-merge" label="Sew into the open surface (make it solid)" checked={!!f.merge} onChange={(merge) => set({ merge })} />
        </>
      );
      break;
    case 'ruledSurface':
      body = (<>{edgesPick('Pick two edges (first curve, then second)')}{clear('edges')}<p className="m-0 text-[11.5px] text-faint">Straight lines join the two curves. With more than two edges, the first half is curve 1.</p></>);
      break;
    case 'extendSurface':
      body = (<>{facesPick('Pick a surface face, or a face of a solid')}{clear('faces')}{X('Distance', 'distance', 'mm', 'Grows every open edge of the face')}<p className="m-0 text-[11.5px] text-faint">A solid face is copied and extended into a new surface; the solid is left unchanged.</p></>);
      break;
    case 'deleteFace':
      body = (
        <>
          {facesPick('Pick faces to delete')}
          {clear('faces')}
          <Toggle id="fe-heal" label="Heal (close the part again)" checked={f.heal} onChange={(heal) => set({ heal })} />
          <p className="m-0 text-[11.5px] text-faint">Without healing, the part becomes an open surface you can extend, fill or thicken.</p>
        </>
      );
      break;
    case 'fillGaps':
      body = (
        <>
          {facesPick('Pick a face of an open surface, or pick nothing to fill every open body')}
          {clear('faces')}
          <Toggle id="fe-solidify" label="Make solid (rebuild as a solid once closed)" checked={f.solidify} onChange={(solidify) => set({ solidify })} />
          <p className="m-0 text-[11.5px] text-faint">Caps every open hole / gap of the picked surfaces (or all open bodies). A finished solid has no gaps — to remove a boss or hole from a solid, use Delete Face with Heal.</p>
        </>
      );
      break;
    case 'replaceFace':
      body = (
        <>
          {facesPick('Pick faces to replace')}
          <PickButton mode="tool" current={pick} label={f.tool ? 'Replacement surface picked ✓ (pick again)' : 'Pick the replacement surface'} />
        </>
      );
      break;
    case 'moveFace':
      body = (<>{facesPick('Pick faces to move')}{clear('faces')}{X('Offset', 'distance', 'mm', 'Positive moves out of the part, negative into it')}</>);
      break;
    case 'script': {
      const setParam = (i: number, patch: Partial<{ name: string; expr: string }>) => set({ params: f.params.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
      body = (
        <>
          <Row label="Start from an example">
            <select data-testid="fe-script-example" value="" onChange={(e) => { const ex = SCRIPT_EXAMPLES.find((x) => x.id === e.target.value); if (ex) set({ code: ex.code, params: ex.params.map((p) => ({ ...p })), name: ex.name }); }} className={inp}>
              <option value="">— load an example —</option>
              {SCRIPT_EXAMPLES.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </Row>
          <Row label="Inputs" hint="Read them as p.name in the script; values can use the part's variables">
            <div className="flex flex-col gap-1" data-testid="fe-script-params">
              {f.params.map((p, i) => (
                <div key={i} className="grid grid-cols-[1fr_1.2fr_auto] gap-1">
                  <input value={p.name} onChange={(e) => setParam(i, { name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') })} className={`${inp} font-mono`} aria-label="Input name" />
                  <input value={p.expr} onChange={(e) => setParam(i, { expr: e.target.value })} className={`${inp} font-mono`} aria-label={`${p.name} value`} data-param={p.name} />
                  <button type="button" className="px-1 text-err" aria-label={`Remove ${p.name}`} onClick={() => set({ params: f.params.filter((_, j) => j !== i) })}>×</button>
                </div>
              ))}
              <Button variant="ghost" className="!min-h-7 text-xs" onClick={() => set({ params: [...f.params, { name: `v${f.params.length + 1}`, expr: '10' }] })}>+ Input</Button>
            </div>
          </Row>
          <Row label="Script" hint="JavaScript: build with api.draw…/api.make…, return a solid (or a list). Runs in the CAD kernel without network or storage access.">
            <textarea data-testid="fe-script-code" value={f.code} spellCheck={false} onChange={(e) => set({ code: e.target.value })} className={`${inp} h-56 resize-y whitespace-pre font-mono text-[11.5px] leading-[1.35]`} />
          </Row>
          <Row label="Result"><ModeSelect value={f.mode} onChange={(mode) => set({ mode })} hasBody={hasBody} /></Row>
        </>
      );
      break;
    }
  }
  return <>{body}{info?.frozen && <p className="mt-2 rounded-ui-sm border border-info bg-info/10 px-2 py-1.5 text-[12px] text-ink">{info.note}</p>}</>;
}

export type { SketchFeature };
