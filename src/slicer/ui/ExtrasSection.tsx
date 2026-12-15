import { Ico } from '../../ui/Ico';
import { useAppStore } from '../../store/useAppStore';
import { useSceneStore } from '../../store/useSceneStore';
import { Button, SwitchInput } from '../../ui/primitives';
import { useSlicerStore, type NoTravelZone } from '../store';
import { useSliceDialogs } from './dialogs';
import { AdvancedExtras } from './AdvancedExtras';

const num = 'w-16 rounded-md border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-[12px]';

function H({ children, icon }: { children: React.ReactNode; icon?: string }) {
  return (
    <h3 className="m-0 mb-1.5 mt-1 flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-[0.8px] text-muted">
      {icon && <Ico name={icon} size={15} className="text-accent-hi" />}
      {children}
    </h3>
  );
}

function ZoneRow({ z, i }: { z: NoTravelZone; i: number }) {
  const s = useSlicerStore();
  const upd = (p: Partial<NoTravelZone>) => s.setExtras({ zones: s.extras.zones.map((x) => (x.id === z.id ? { ...x, ...p } : x)) });
  const f = (k: keyof NoTravelZone, label: string) => (
    <label className="flex flex-col text-[10.5px] text-faint">
      {label}
      <input type="number" step={1} aria-label={`Zone ${i + 1} ${label}`} value={z[k] as number} onChange={(e) => e.target.value !== '' && upd({ [k]: +e.target.value })} className={num} />
    </label>
  );
  return (
    <div className="rounded-[8px] border border-line p-1.5" data-testid="zone-row">
      <div className="mb-1 flex items-center justify-between text-[12px]">
        <b>Zone {i + 1}</b>
        <button type="button" className="text-[11.5px] text-muted hover:text-err" onClick={() => s.setExtras({ zones: s.extras.zones.filter((x) => x.id !== z.id) })}>Remove</button>
      </div>
      <div className="grid grid-cols-3 gap-1">
        {f('x', 'X')}{f('y', 'Y')}{f('w', 'Width')}{f('d', 'Depth')}{f('z0', 'From Z')}{f('z1', 'To Z')}
      </div>
    </div>
  );
}

/** Advanced options around the engine: variable layers, brick layers, Z anti-aliasing, vase from layer N, no-travel zones, painted regions. */
export function ExtrasSection() {
  const s = useSlicerStore();
  const ex = s.extras;
  const dialogs = useSliceDialogs();
  const painted = useSceneStore((x) => x.objects.filter((o) => o.visible && o.slice?.paint?.some((v) => v > 0)).length);
  const lp = ex.layers;
  const hasProfile = lp.samples.length > 0 || lp.ranges.length > 0;
  return (
    <section className="border-t border-line px-3.5 py-3" data-testid="slice-extras">
      <H icon="wrench">Advanced</H>
      <div className="flex flex-col gap-1.5 text-[12.5px]">
        <div className="flex items-center justify-between gap-2">
          <span title="Different layer heights along Z (curve, ranges or adaptive)">Variable layer height</span>
          <span className="flex items-center gap-1.5">
            <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => dialogs.open('layers')} data-testid="edit-layers">Edit…</Button>
            <SwitchInput checked={lp.enabled} onChange={(v) => s.setExtras({ layers: { ...lp, enabled: v } })} label="Variable layer height" />
          </span>
        </div>
        {lp.enabled && !hasProfile && <p className="m-0 text-[11px] text-warn">No profile yet — open Edit… and paint a curve, add ranges or press Adaptive.</p>}
        <label className="flex items-center justify-between gap-2" title="Every other inner wall is printed half a layer higher so walls interlock (stronger across layers)">
          Brick layers (staggered walls)
          <SwitchInput checked={ex.brick} onChange={(v) => s.setExtras({ brick: v })} label="Brick layers" />
        </label>
        <label className="flex items-center justify-between gap-2" title="Top surfaces follow the true model surface within ± half a layer (less stair-stepping on gentle slopes)">
          Z anti-aliasing (smooth tops)
          <SwitchInput checked={ex.zaa} onChange={(v) => s.setExtras({ zaa: v })} label="Z anti-aliasing" />
        </label>
        <label className="flex items-center justify-between gap-2" title="Normal layers below, one continuous spiral wall from this layer up. 0 = off.">
          Spiral vase from layer
          <input type="number" min={0} step={1} aria-label="Spiral vase from layer" value={ex.vaseFrom} onChange={(e) => s.setExtras({ vaseFrom: Math.max(0, Math.round(+e.target.value || 0)) })} className={num} data-testid="vase-from" />
        </label>
        <AdvancedExtras />
        <div className="mt-1 flex items-center justify-between">
          <span className="font-semibold text-muted">No-travel zones</span>
          <button
            type="button"
            className="text-[11.5px] font-bold text-accent-soft hover:underline"
            data-testid="add-zone"
            onClick={() => s.setExtras({ zones: [...ex.zones, { id: Math.random().toString(36).slice(2, 9), x: 0, y: 0, w: 20, d: 20, z0: 0, z1: 300 }] })}
          >
            + Add zone
          </button>
        </div>
        {ex.zones.map((z, i) => <ZoneRow key={z.id} z={z} i={i} />)}
        {ex.zones.length > 0 && <p className="m-0 text-[11px] text-faint">Plate coordinates (0, 0 = bed centre). Travels go around the boxes; red boxes on the plate.</p>}
        <div className="mt-1 rounded-[8px] border border-line p-2">
          <div className="flex items-center justify-between gap-2">
            <span>{painted ? `${painted} part${painted === 1 ? '' : 's'} with painted supports / seam / modifiers` : 'Paint supports, seams or modifier areas on the model'}</span>
          </div>
          <Button
            variant="ghost"
            className="mt-1 !min-h-7 !px-2 text-xs"
            onClick={() => {
              const app = useAppStore.getState();
              app.setWorkspace('model');
              app.setSidebarTab('paint');
            }}
          >
            Slicer paint ▸ Model tab
          </Button>
        </div>
      </div>
    </section>
  );
}
