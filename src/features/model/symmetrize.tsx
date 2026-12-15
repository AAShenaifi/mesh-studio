// Symmetrize: keep one side of a plane through the object and mirror it onto the other side.
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { Vector3 } from 'three';
import { useThree } from '@react-three/fiber';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { kernel, kernelMesh } from '../../geometry/kernel';
import type { KernelMesh } from '../../geometry/protocol';
import { worldBox } from '../../scene/geometry';
import { Button, FieldRow, NumberInput, Segmented } from '../../ui/primitives';
import { Segments, app, one, paletteSize, replaceMesh } from './shared';

const AX = ['X', 'Y', 'Z'] as const;

interface SymState {
  axis: 0 | 1 | 2;
  /** Offset of the plane from the object's centre (mm). */
  offset: number;
  keep: 1 | -1;
  set: (p: Partial<Omit<SymState, 'set'>>) => void;
}

export const useSymStore = create<SymState>()((set) => ({ axis: 0, offset: 0, keep: -1, set: (p) => set(p) }));

export async function runSymmetrize() {
  const o = one();
  if (!o) return;
  const st = useSymStore.getState();
  const b = worldBox(o);
  const at = (b.min.getComponent(st.axis) + b.max.getComponent(st.axis)) / 2 + st.offset;
  const res = await app().run('Symmetrize', () =>
    kernel<{ mesh: KernelMesh; volume: number; before: number }>('symmetrize', { mesh: kernelMesh(o), axis: st.axis, at, keep: st.keep, paletteSize: paletteSize() }),
  );
  if (!res) return;
  replaceMesh(o, res.mesh, `Symmetrize ${o.name} (${AX[st.axis]})`);
  app().setReady(`Mirrored the ${st.keep > 0 ? '+' : '−'}${AX[st.axis]} side onto the other (${(res.before / 1000).toFixed(2)} → ${(res.volume / 1000).toFixed(2)} cm³)`);
}

/** Outline of the mirror plane around the selected object, drawn while the panel is open. */
export function SymmetryPlane() {
  const show = useAppStore((s) => s.sidebarTab === 'edit' && s.panelOpen['Symmetrize'] === true);
  const { axis, offset } = useSymStore();
  const o = useSceneStore((s) => (s.selectedIds.length === 1 ? selectedObjects(s)[0] : undefined));
  const invalidate = useThree((s) => s.invalidate);
  const pts = useMemo(() => {
    if (!o || !show) return [];
    const b = worldBox(o);
    const c = b.getCenter(new Vector3());
    const at = c.getComponent(axis) + offset;
    const pad = 3;
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const corner = (su: number, sv: number) => {
      const p = new Vector3();
      p.setComponent(axis, at);
      p.setComponent(u, su < 0 ? b.min.getComponent(u) - pad : b.max.getComponent(u) + pad);
      p.setComponent(v, sv < 0 ? b.min.getComponent(v) - pad : b.max.getComponent(v) + pad);
      return p;
    };
    const q = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    return [q[0]!, q[1]!, q[1]!, q[2]!, q[2]!, q[3]!, q[3]!, q[0]!, q[0]!, q[2]!, q[1]!, q[3]!];
  }, [o, show, axis, offset]);
  useEffect(() => invalidate(), [pts, invalidate]);
  if (!pts.length) return null;
  return <Segments points={pts} color="#ff7ab6" />;
}

export function SymmetrizePanel() {
  const o = useSceneStore((s) => (s.selectedIds.length === 1 ? selectedObjects(s)[0] : undefined));
  const busy = useAppStore((s) => !!s.busy);
  const { axis, offset, keep, set } = useSymStore();
  if (!o) return <p className="m-0 text-[12.5px] text-muted">Select one object to make it mirror-symmetric.</p>;
  return (
    <div className="flex flex-col gap-1.5" data-testid="symmetrize-panel">
      <FieldRow label="Mirror across">
        <Segmented label="Symmetry axis" value={AX[axis]} onChange={(v) => set({ axis: AX.indexOf(v) as 0 | 1 | 2 })} options={AX.map((a) => ({ value: a, label: `${a} plane` }))} />
      </FieldRow>
      <FieldRow label="Plane offset from centre" htmlFor="sym-off">
        <NumberInput id="sym-off" value={offset} min={-10000} max={10000} suffix="mm" onCommit={(v) => set({ offset: v })} />
      </FieldRow>
      <FieldRow label="Keep side">
        <Segmented label="Side to keep" value={keep > 0 ? 'plus' : 'minus'} onChange={(v) => set({ keep: v === 'plus' ? 1 : -1 })} options={[{ value: 'minus', label: `−${AX[axis]}` }, { value: 'plus', label: `+${AX[axis]}` }]} />
      </FieldRow>
      <Button variant="primary" disabled={busy} onClick={() => void runSymmetrize()}>Symmetrize</Button>
      <p className="m-0 text-xs text-muted">The pink plane shows the mirror. The kept half is copied onto the other side and both halves are fused.</p>
    </div>
  );
}
