// Support helper: pillars with pointed tips under overhangs, as their own object (easy to break off, or to delete).
import { create } from 'zustand';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { kernel, kernelMesh } from '../../geometry/kernel';
import type { KernelMesh } from '../../geometry/protocol';
import { Button, FieldRow, NumberInput, SwitchInput } from '../../ui/primitives';
import { addMeshes, app, one } from './shared';

interface SupportState {
  spacing: number;
  diameter: number;
  tip: number;
  gap: number;
  plateOnly: boolean;
  set: (p: Partial<Omit<SupportState, 'set'>>) => void;
}

export const useSupportStore = create<SupportState>()((set) => ({ spacing: 4, diameter: 2, tip: 0.8, gap: 0.2, plateOnly: false, set: (p) => set(p) }));

export async function addSupports() {
  const o = one();
  if (!o) return;
  const st = useSupportStore.getState();
  const angle = useAppStore.getState().overhang.angle;
  const colour = (() => {
    // a light grey that is easy to tell from the model
    const s = useSceneStore.getState();
    const at = s.palette.findIndex((c) => c.toLowerCase() === '#b8b8c0');
    if (at >= 0) return at;
    s.setPalette('Add support colour', [...s.palette, '#b8b8c0']);
    return useSceneStore.getState().palette.length - 1;
  })();
  const res = await app().run('Add supports', () =>
    kernel<{ mesh: KernelMesh; count: number; onModel: number; skipped: number }>('supports', { mesh: kernelMesh(o), angle, spacing: st.spacing, diameter: st.diameter, tip: st.tip, gap: st.gap, plateOnly: st.plateOnly, color: colour }),
  );
  if (!res) return;
  addMeshes(`Supports for ${o.name}`, [{ name: `${o.name} supports`, mesh: res.mesh }]);
  app().setReady(`Added ${res.count} support pillar${res.count === 1 ? '' : 's'}${res.onModel ? ` (${res.onModel} standing on the model)` : ''}${res.skipped ? `; ${res.skipped} spots skipped (too close to a wall${st.plateOnly ? ' or above the model' : ''})` : ''}`);
}

export function SupportsPanel() {
  const o = useSceneStore((s) => (s.selectedIds.length === 1 ? selectedObjects(s)[0] : undefined));
  const busy = useAppStore((s) => !!s.busy);
  const angle = useAppStore((s) => s.overhang.angle);
  const setOverhang = useAppStore((s) => s.setOverhang);
  const { spacing, diameter, tip, gap, plateOnly, set } = useSupportStore();
  if (!o) return <p className="m-0 text-[12.5px] text-muted">Select the object that needs supports (lay it in its print orientation first).</p>;
  return (
    <div className="flex flex-col gap-1.5" data-testid="supports-panel">
      <FieldRow label="Overhang threshold" htmlFor="sup-angle" hint="Faces flatter than this from horizontal get pillars (also used by the overhang shading)">
        <NumberInput id="sup-angle" value={angle} min={5} max={85} suffix="°" onCommit={(v) => setOverhang({ angle: v })} />
      </FieldRow>
      <FieldRow label="Spacing" htmlFor="sup-spacing">
        <NumberInput id="sup-spacing" value={spacing} min={1} max={50} suffix="mm" onCommit={(v) => set({ spacing: v })} />
      </FieldRow>
      <FieldRow label="Pillar diameter" htmlFor="sup-d">
        <NumberInput id="sup-d" value={diameter} min={0.6} max={20} suffix="mm" onCommit={(v) => set({ diameter: v })} />
      </FieldRow>
      <FieldRow label="Tip diameter" htmlFor="sup-tip">
        <NumberInput id="sup-tip" value={tip} min={0.2} max={10} suffix="mm" onCommit={(v) => set({ tip: v })} />
      </FieldRow>
      <FieldRow label="Air gap" htmlFor="sup-gap" hint="Between the tip and the model, so it breaks off">
        <NumberInput id="sup-gap" value={gap} min={0} max={2} suffix="mm" onCommit={(v) => set({ gap: v })} />
      </FieldRow>
      <FieldRow label="Only from the plate" htmlFor="sup-plate">
        <SwitchInput id="sup-plate" checked={plateOnly} onChange={(v) => set({ plateOnly: v })} />
      </FieldRow>
      <Button variant="primary" disabled={busy} onClick={() => void addSupports()}>Add supports</Button>
      <p className="m-0 text-xs text-muted">Supports become their own grey object. Your slicer’s own supports usually work better; use these when you want them exactly here, or to see what needs support.</p>
    </div>
  );
}
