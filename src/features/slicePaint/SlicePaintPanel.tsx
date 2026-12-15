import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { useSceneStore } from '../../store/useSceneStore';
import { Button, FieldRow, NumberInput, Segmented } from '../../ui/primitives';
import { clearPaint, paintOverhangs } from '../../slicer/extras/paintOps';
import { MOD_GROUPS } from '../../slicer/extras/paintVolumes';
import { useSlicerStore } from '../../slicer/store';
import { SLICE_BRUSHES, useSlicePaint } from './store';

type ModSettings = { settings: Record<string, number | string | boolean>; depth: number };
const PATTERNS = ['grid', 'lines', 'triangles', 'trihexagon', 'cubic', 'gyroid', 'concentric', 'zigzag'];

/** Settings shared by every painted fuzzy / fine-layer / seam-blocker region (Slice tab "Extras" also has these). */
function PaintSettingsNote() {
  const ex = useSlicerStore((s) => s.extras);
  const setExtras = useSlicerStore((s) => s.setExtras);
  const value = useSlicePaint((s) => s.value);
  const up = (p: Partial<typeof ex.paint>) => setExtras({ paint: { ...ex.paint, ...p } });
  return (
    <div className="flex flex-col gap-1 rounded-[8px] border border-line p-2" data-testid="paint-settings-note">
      {value === 9 && (
        <>
          <FieldRow label="Fuzzy thickness" htmlFor="sp-fz-th"><NumberInput id="sp-fz-th" value={ex.paint.fuzzyThickness} min={0.05} max={2} suffix="mm" onCommit={(v) => up({ fuzzyThickness: v })} compact /></FieldRow>
          <FieldRow label="Fuzzy point distance" htmlFor="sp-fz-pd"><NumberInput id="sp-fz-pd" value={ex.paint.fuzzyPointDist} min={0.2} max={5} suffix="mm" onCommit={(v) => up({ fuzzyPointDist: v })} compact /></FieldRow>
        </>
      )}
      {value === 10 && (
        <FieldRow label="Fine layer height" htmlFor="sp-fine" hint="Applies to the whole Z band the painted faces span, every object included">
          <NumberInput id="sp-fine" value={ex.paint.fineLayer} min={0.02} max={0.3} suffix="mm" onCommit={(v) => up({ fineLayer: v })} compact />
        </FieldRow>
      )}
      {value === 8 && (
        <FieldRow label="Seam avoid distance" htmlFor="sp-avoid"><NumberInput id="sp-avoid" value={ex.paint.seamAvoid} min={0.2} max={10} suffix="mm" onCommit={(v) => up({ seamAvoid: v })} compact /></FieldRow>
      )}
    </div>
  );
}

/** Settings of one painted modifier group on the selected object. */
function ModifierSettings({ group }: { group: number }) {
  const o = useSceneStore((s) => s.objects.find((x) => s.selectedIds.includes(x.id)));
  if (!o) return <p className="m-0 text-xs text-muted">Select the painted object to set what modifier {group + 1} changes.</p>;
  const mods: ModSettings[] = Array.from({ length: MOD_GROUPS }, (_, i) => o.slice?.paintMods?.[i] ?? { settings: {}, depth: 3 });
  const m = mods[group]!;
  const write = (next: ModSettings) => {
    const all = mods.map((x, i) => (i === group ? next : x));
    useSceneStore.getState().updateObject('Modifier settings', o.id, { slice: { ...(o.slice ?? {}), paintMods: all } });
  };
  const num = (k: string, label: string, unit: string, max: number) => (
    <FieldRow label={label} htmlFor={`spm-${k}`}>
      <input
        id={`spm-${k}`}
        type="number"
        placeholder="profile"
        value={(m.settings[k] as number | undefined) ?? ''}
        min={0}
        max={max}
        onChange={(e) => {
          const settings = { ...m.settings };
          if (e.target.value === '') delete settings[k];
          else settings[k] = +e.target.value;
          write({ ...m, settings });
        }}
        className="w-20 rounded border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-[12px]"
      />
      <span className="text-[11px] text-faint">{unit}</span>
    </FieldRow>
  );
  return (
    <div className="flex flex-col gap-1 rounded-[8px] border border-line p-2" data-testid="modifier-settings">
      <b className="text-xs">Modifier {group + 1} on {o.name}</b>
      <FieldRow label="Depth into the part" htmlFor="spm-depth" hint="The settings apply this deep under the painted faces">
        <NumberInput id="spm-depth" value={m.depth} min={0.2} max={100} suffix="mm" onCommit={(v) => write({ ...m, depth: v })} compact />
      </FieldRow>
      {num('infill_sparse_density', 'Infill density', '%', 100)}
      {num('wall_line_count', 'Walls', '', 20)}
      {num('top_layers', 'Top layers', '', 50)}
      {num('bottom_layers', 'Bottom layers', '', 50)}
      <FieldRow label="Infill pattern" htmlFor="spm-pattern">
        <select
          id="spm-pattern"
          value={(m.settings.infill_pattern as string) ?? ''}
          onChange={(e) => {
            const settings = { ...m.settings };
            if (!e.target.value) delete settings.infill_pattern;
            else settings.infill_pattern = e.target.value;
            write({ ...m, settings });
          }}
          className="rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]"
        >
          <option value="">profile</option>
          {PATTERNS.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </FieldRow>
    </div>
  );
}

/** Model tab: paint support enforcers / blockers, seams and modifier areas for the slicer. */
export function SlicePaintPanel() {
  const active = useAppStore((s) => s.activeTool === 'slicePaint');
  const setActiveTool = useAppStore((s) => s.setActiveTool);
  const sel = useSceneStore((s) => s.selectedIds);
  const objects = useSceneStore((s) => s.objects);
  const st = useSlicePaint();
  const [angle, setAngle] = useState(45);
  const targets = sel.length ? sel : objects.filter((o) => o.visible).map((o) => o.id);
  const counts = new Map<number, number>();
  for (const o of objects) if (targets.includes(o.id) && o.slice?.paint?.length === o.faceColors.length) for (const v of o.slice.paint) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return (
    <div className="flex flex-col gap-2" data-testid="slice-paint-panel">
      <p className="m-0 text-xs text-muted">Painted regions are used by the Slice tab: supports appear or disappear, wall seams start on the paint, modifier areas get their own settings.</p>
      <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label="Slicer paint">
        {SLICE_BRUSHES.map((b) => (
          <button
            key={b.value}
            type="button"
            role="radio"
            aria-checked={st.value === b.value}
            title={b.hint}
            onClick={() => st.set({ value: b.value })}
            className={`flex items-center gap-1.5 rounded-md border px-1.5 py-1 text-left text-[12px] ${st.value === b.value ? 'border-ink bg-surface-3' : 'border-line hover:bg-surface-2'}`}
          >
            <span className="inline-block h-3 w-3 shrink-0 rounded-sm" style={{ background: b.color }} />
            <span className="truncate">{b.label}</span>
            {counts.get(b.value) ? <span className="ml-auto font-mono text-[10.5px] text-faint">{counts.get(b.value)}</span> : null}
          </button>
        ))}
      </div>
      <FieldRow label="Tool">
        <Segmented<'brush' | 'bucket'> label="Slicer paint tool" value={st.tool} onChange={(t) => st.set({ tool: t })} options={[{ value: 'brush', label: 'Brush' }, { value: 'bucket', label: 'Face fill' }]} />
      </FieldRow>
      {st.tool === 'brush' ? (
        <FieldRow label="Brush radius" htmlFor="sp-radius">
          <NumberInput id="sp-radius" value={st.radius} min={0.05} max={500} suffix="mm" onCommit={(v) => st.set({ radius: v })} />
        </FieldRow>
      ) : (
        <FieldRow label="Stop at edges sharper than" htmlFor="sp-angle">
          <NumberInput id="sp-angle" value={st.angle} min={0} max={180} suffix="°" onCommit={(v) => st.set({ angle: v })} />
        </FieldRow>
      )}
      <Button variant={active ? 'default' : 'primary'} className="w-full" disabled={!objects.length} onClick={() => setActiveTool(active ? null : 'slicePaint')} data-testid="slice-paint-toggle">
        {active ? 'Stop slicer painting (Esc)' : 'Start slicer painting'}
      </Button>
      {active && <p className="m-0 text-xs text-muted">Left-drag paints, right-drag orbits. Tip: Paint ▸ Refine splits big triangles for finer borders.</p>}
      <div>
        <FieldRow label="Overhang angle (from vertical)" htmlFor="sp-ovh">
          <NumberInput id="sp-ovh" value={angle} min={0} max={89} suffix="°" onCommit={setAngle} compact />
        </FieldRow>
        <Button
          className="mt-1 w-full"
          disabled={!targets.length}
          data-testid="paint-overhangs"
          onClick={() => {
            const n = targets.reduce((a, id) => a + paintOverhangs(id, angle, 1), 0);
            useAppStore.getState().setReady(n ? `Painted ${n.toLocaleString()} overhanging faces as support enforcers` : 'No overhangs at that angle');
          }}
        >
          Enforce supports on overhangs
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Button disabled={!targets.length} onClick={() => targets.forEach((id) => clearPaint(id, st.value || -1))}>Clear {st.value ? SLICE_BRUSHES.find((b) => b.value === st.value)!.label.toLowerCase() : 'all'}</Button>
        <Button disabled={!targets.length} onClick={() => targets.forEach((id) => clearPaint(id))}>Clear all</Button>
      </div>
      {st.value >= 4 && st.value <= 7 && <ModifierSettings group={st.value - 4} />}
      {(st.value === 8 || st.value === 9 || st.value === 10) && <PaintSettingsNote />}
    </div>
  );
}
