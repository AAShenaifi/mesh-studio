import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { useCadStore } from '../cadStore';
import { resolveVariables } from '../expr';
import { activeConfig, configVariables } from '../config';
import { exportConfigurations, exportFlatDxf, exportFlatSvg, repairReferences } from '../extraIo';
import type { CadConfig } from '../featuresExtra';

export type Ribbon = 'part' | 'sketch' | 'evaluate' | 'sheet' | 'surface' | 'tools';

/** CommandManager tabs, in SolidWorks order. */
export const RIBBONS: Array<[Ribbon, string]> = [['part', 'Features'], ['sketch', 'Sketch'], ['evaluate', 'Evaluate'], ['sheet', 'Sheet Metal'], ['surface', 'Surfaces'], ['tools', 'Bodies & Curves']];

interface TBProps { label: string; onClick: () => void; active?: boolean; testid?: string; disabled?: boolean; title?: string; icon: string }
export interface DropItem { id: string; label: string; icon: string; title?: string; testid?: string; disabled?: boolean; onSelect: () => void }
interface SplitToolProps { items: DropItem[]; activeId?: string; disabled?: boolean; menuOnly?: boolean; label?: string; icon?: string; cols?: 1 | 2 }

/** Toolbar groups of the extra ribbons (the toolbar renders the buttons with its own TB / Group). */
export function ExtraRibbon({ ribbon, busy, begin, TB, Group, Sep, SplitTool }: { ribbon: Ribbon; busy: boolean; begin: (type: string, variant?: string) => void; TB: (p: TBProps) => ReactNode; Group: (p: { title: string; children: ReactNode }) => ReactNode; Sep: () => ReactNode; SplitTool: (p: SplitToolProps) => ReactNode }) {
  const flatView = useCadStore((s) => s.flatView);
  const hasFlat = useCadStore((s) => Object.keys(s.build?.flats ?? {}).length > 0);
  const hasErrors = useCadStore((s) => Object.keys(s.build?.errors ?? {}).some((k) => k !== '_mesh'));
  if (ribbon === 'sheet') {
    return (
      <>
        <Group title="Sheet Metal">
          <TB label="Base Flange/Tab" icon="sheetmetal" testid="cad-sheetmetal" disabled={busy} onClick={() => begin('sheetmetal')} title="Base flange from a closed sketch, or walls from a chain of lines" />
          <TB label="Edge Flange" icon="flange" testid="cad-flange" disabled={busy} onClick={() => begin('flange')} title="Edge flange on picked wall edges" />
          <TB label="Hem" icon="hem" testid="cad-hem" disabled={busy} onClick={() => begin('hem')} />
          <TB label="Jog" icon="jog" testid="cad-jog" disabled={busy} onClick={() => begin('jog')} title="Two opposite bends along a sketch line" />
          <TB label="Louver" icon="louver" testid="cad-louver" disabled={busy} onClick={() => begin('louver')} title="Formed louver at sketch points" />
          <TB label="Rip" icon="rip" testid="cad-rip" disabled={busy} onClick={() => begin('rip')} title="Slit along a picked edge, to split a thin part into flaps" />
          <TB label="Sketched Bend" icon="jog" testid="cad-sketchbend" disabled={busy} onClick={() => begin('sketchBend')} title="Bend a wall along a line sketched on it" />
          <TB label="Miter Flange" icon="flange" testid="cad-miter" disabled={busy} onClick={() => begin('miterFlange')} title="Flange profile along several edges, mitred at the corners" />
          <TB label="Forming Tool" icon="louver" testid="cad-formed" disabled={busy} onClick={() => begin('formed')} title="Dimple, formed countersink, lance tab or bead" />
          <TB label="Convert to Sheet Metal" icon="sheetmetal" testid="cad-convert" disabled={busy} onClick={() => begin('convertSheet')} title="Turn the faces of a solid into sheet metal that unfolds" />
          <TB label="Lofted-Bend" icon="loft" testid="cad-loftedbend" disabled={busy} onClick={() => begin('loftedBend')} title="Transition between two profiles, with its flat pattern" />
        </Group>
        <Sep />
        <Group title="Flat pattern">
          <TB label="Flatten" icon="flat" testid="cad-flat" active={flatView} disabled={!hasFlat || busy} onClick={() => { useCadStore.setState({ flatView: !flatView }); useCadStore.getState().aim(flatView ? 'iso' : 'top'); }} title="Show the part unfolded (K-factor bend allowance)" />
          <TB label="DXF" icon="dxf" testid="cad-flat-dxf" disabled={!hasFlat} onClick={() => exportFlatDxf()} title="Export the flat pattern with bend lines as DXF" />
          <TB label="SVG" icon="export" testid="cad-flat-svg" disabled={!hasFlat} onClick={() => exportFlatSvg()} title="Export the flat pattern with bend lines as SVG (mm scale)" />
        </Group>
      </>
    );
  }
  if (ribbon === 'surface') {
    return (
      <>
        <Group title="Surfaces">
          <TB label="Offset Surface" icon="surfoffset" testid="cad-offsetsurface" disabled={busy} onClick={() => begin('offsetSurface')} title="Offset (copy) faces as a surface" />
          <TB label="Thicken" icon="thicken" testid="cad-thicken" disabled={busy} onClick={() => begin('thicken')} title="Thicken a surface into a solid" />
          <TB label="Filled Surface" icon="fillsurf" testid="cad-fillsurface" disabled={busy} onClick={() => begin('fillSurface')} title="Boundary / fill surface from a loop of edges" />
          <TB label="Ruled Surface" icon="ruled" testid="cad-ruledsurface" disabled={busy} onClick={() => begin('ruledSurface')} title="Ruled surface between two edges" />
          <TB label="Extend Surface" icon="extendsurf" testid="cad-extendsurface" disabled={busy} onClick={() => begin('extendSurface')} />
        </Group>
        <Sep />
        <Group title="Direct Editing">
          <TB label="Delete Face" icon="delface" testid="cad-deleteface" disabled={busy} onClick={() => begin('deleteFace')} />
          <TB label="Fill Gaps" icon="fillgaps" testid="cad-fillgaps" disabled={busy} onClick={() => begin('fillGaps')} title="Cap every open hole / gap of an open surface and make it solid" />
          <TB label="Replace Face" icon="replaceface" testid="cad-replaceface" disabled={busy} onClick={() => begin('replaceFace')} title="Replace faces with a surface" />
          <TB label="Move Face" icon="moveface" testid="cad-moveface" disabled={busy} onClick={() => begin('moveFace')} title="Offset faces along their normals" />
        </Group>
      </>
    );
  }
  if (ribbon === 'tools') {
    return (
      <>
        <Group title="Features">
          <TB label="Rib" icon="rib" testid="cad-rib" disabled={busy} onClick={() => begin('rib')} />
          <TB label="Draft" icon="draft" testid="cad-draft" disabled={busy} onClick={() => begin('draft')} />
          <TB label="Wrap" icon="wrap" testid="cad-wrap" disabled={busy} onClick={() => begin('wrap')} title="Wrap a sketch onto a cylindrical face (emboss / deboss)" />
          <TB label="Helix" icon="helix" testid="cad-helix" disabled={busy} onClick={() => begin('helix')} title="Helix / spiral path (for sweeps and patterns)" />
          <TB label="Coil" icon="coil" testid="cad-coil" disabled={busy} onClick={() => begin('coil')} title="Coil / spring solid" />
        </Group>
        <Sep />
        <Group title="Bodies">
          <TB label="Split" icon="split" testid="cad-split" disabled={busy} onClick={() => begin('split')} />
          <SplitTool
            disabled={busy}
            items={[
              { id: 'union', label: 'Union', icon: 'boolean', testid: 'cad-union', onSelect: () => begin('boolean', 'union') },
              { id: 'subtract', label: 'Subtract', icon: 'subtract', testid: 'cad-subtract', onSelect: () => begin('boolean', 'subtract') },
              { id: 'intersect', label: 'Intersect', icon: 'intersect', testid: 'cad-intersect', onSelect: () => begin('boolean', 'intersect') },
              { id: 'transformBody', label: 'Move / Scale Body', icon: 'move', testid: 'cad-transform-body', title: 'Move, rotate, copy, or scale bodies', onSelect: () => begin('transformBody', 'move') },
            ]}
          />
        </Group>
        <Sep />
        <Group title="Script">
          <TB label="Script" icon="script" testid="cad-script" disabled={busy} onClick={() => begin('script')} title="Custom feature in JavaScript (FeatureScript-style)" />
          <TB label="Gear" icon="script" disabled={busy} onClick={() => begin('script', 'gear')} title="Script example: involute spur gear" />
          <TB label="Honeycomb" icon="script" disabled={busy} onClick={() => begin('script', 'honeycomb')} title="Script example: honeycomb panel" />
          <TB label="Gridfinity" icon="script" disabled={busy} onClick={() => begin('script', 'gridfinity')} title="Script example: gridfinity bin" />
        </Group>
        <Sep />
        <Group title="References">
          <TB label="Repair" icon="repair" testid="cad-repair" disabled={busy || !hasErrors} onClick={() => void repairReferences()} title="Re-attach broken references to the nearest matching faces / edges" />
        </Group>
      </>
    );
  }
  return null;
}

/** Onshape / SolidWorks-style configuration table: named rows of variable values and suppressed features. */
export function Configurations() {
  const doc = useCadStore((s) => s.doc);
  const configs = doc.configs ?? [];
  const [sup, setSup] = useState<string | null>(null);
  const s = useCadStore.getState();
  const setConfigs = (next: CadConfig[], active = doc.activeConfig) => s.setDoc('Configurations', { ...doc, configs: next, activeConfig: active && next.some((c) => c.name === active) ? active : undefined });
  const add = () => {
    let n = configs.length + 1;
    while (configs.some((c) => c.name === `Config ${n}`)) n++;
    setConfigs([...configs, { name: `Config ${n}`, values: Object.fromEntries(doc.variables.map((v) => [v.name, v.expr])) }]);
  };
  const values = useMemo(() => resolveVariables(configVariables(doc)).values, [doc]);
  const cell = 'min-w-0 rounded border border-line bg-surface-2 px-1 py-0.5 font-mono text-[11.5px]';
  return (
    <div data-testid="cad-configs" className="flex flex-col gap-1.5 text-[12px]">
      {configs.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left text-[10.5px] uppercase tracking-[0.6px] text-faint">
                <th className="pr-1 font-bold">On</th>
                <th className="pr-1 font-bold">Name</th>
                {doc.variables.map((v) => <th key={v.name} className="pr-1 font-mono font-bold normal-case">{v.name}</th>)}
                <th />
              </tr>
            </thead>
            <tbody>
              {configs.map((c, i) => (
                <tr key={i} data-config={c.name}>
                  <td><input type="radio" name="active-config" aria-label={`Use ${c.name}`} checked={doc.activeConfig === c.name} onChange={() => s.setDoc('Switch configuration', { ...doc, activeConfig: c.name })} /></td>
                  <td><input value={c.name} onChange={(e) => { const name = e.target.value; setConfigs(configs.map((x, j) => (j === i ? { ...x, name } : x)), doc.activeConfig === c.name ? name : doc.activeConfig); }} className={`${cell} w-20 font-sans`} aria-label="Configuration name" /></td>
                  {doc.variables.map((v) => (
                    <td key={v.name}><input value={c.values[v.name] ?? ''} placeholder={v.expr} onChange={(e) => setConfigs(configs.map((x, j) => (j === i ? { ...x, values: { ...x.values, [v.name]: e.target.value } } : x)))} className={`${cell} w-14`} aria-label={`${c.name} ${v.name}`} data-cfg-var={v.name} /></td>
                  ))}
                  <td className="whitespace-nowrap">
                    <button type="button" title="Suppressed features" aria-label={`Suppressed features in ${c.name}`} className={`px-0.5 ${c.suppress?.length ? 'text-warn' : 'text-muted'}`} onClick={() => setSup(sup === c.name ? null : c.name)}><Ico name="suppress" size={13} /></button>
                    <button type="button" className="px-0.5 text-err" aria-label={`Remove ${c.name}`} onClick={() => setConfigs(configs.filter((_, j) => j !== i))}><Ico name="close" size={13} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sup && (() => {
        const c = configs.find((x) => x.name === sup);
        if (!c) return null;
        return (
          <div className="rounded-ui-sm border border-line p-1.5" data-testid="cad-config-suppress">
            <div className="mb-1 font-semibold text-muted">Suppressed in {c.name}</div>
            {doc.features.map((f) => (
              <label key={f.id} className="flex items-center gap-1.5">
                <input type="checkbox" checked={!!c.suppress?.includes(f.id)} onChange={(e) => setConfigs(configs.map((x) => (x === c ? { ...x, suppress: e.target.checked ? [...(x.suppress ?? []), f.id] : (x.suppress ?? []).filter((id) => id !== f.id) } : x)))} />
                {f.name}
              </label>
            ))}
          </div>
        );
      })()}
      <div className="flex flex-wrap items-center gap-1">
        <Button variant="ghost" className="!min-h-7 !px-2 text-xs" data-testid="cad-config-add" onClick={add}><span className="inline-flex items-center gap-1"><Ico name="plus" size={13} /> Configuration</span></Button>
        {configs.length > 0 && <Button variant="ghost" className="!min-h-7 !px-2 text-xs" data-testid="cad-config-default" disabled={!doc.activeConfig} onClick={() => s.setDoc('Switch configuration', { ...doc, activeConfig: undefined })}>Use the variable table</Button>}
        {configs.length > 0 && <Button className="!min-h-7 !px-2 text-xs" data-testid="cad-config-export" onClick={() => void exportConfigurations()}>Export each (STEP zip)</Button>}
      </div>
      <p className="m-0 text-[11px] text-faint">
        {activeConfig(doc) ? <>Building <b className="text-ink">{doc.activeConfig}</b>: {doc.variables.map((v) => `${v.name} = ${Number((values[v.name] ?? NaN).toFixed(3))}`).join(', ')}</> : 'Rows override the variable table (empty cell = keep the table value) and can suppress features.'}
      </p>
    </div>
  );
}

/** "Repair references" shortcut shown with the build warnings. */
export function RepairHint() {
  return (
    <span className="pointer-events-auto ml-2 inline-flex items-center gap-1.5">
      <button type="button" data-testid="cad-repair-hint" className="rounded-md border border-warn px-1.5 py-0.5 text-[11.5px] font-bold text-[#ffe2a8] hover:bg-[rgba(240,182,78,0.2)]" onClick={() => void repairReferences()}>Repair references</button>
    </span>
  );
}

/** Outcome of the last "repair references" (dismissable). */
export function RepairNote() {
  const note = useCadStore((s) => s.repairNote);
  if (!note) return null;
  return (
    <div className="pointer-events-auto flex items-center gap-2 rounded-[9px] border border-line bg-surface/90 px-3 py-1 text-[12px] text-muted backdrop-blur" data-testid="cad-repair-note">
      <Ico name="repair" size={14} /> {note}
      <button type="button" aria-label="Dismiss" onClick={() => useCadStore.setState({ repairNote: null })}><Ico name="close" size={13} /></button>
    </div>
  );
}
