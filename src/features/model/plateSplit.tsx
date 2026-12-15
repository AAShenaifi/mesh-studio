// Split for the print bed: cut an object that is bigger than the printer into a grid of pieces that each fit,
// optionally with dowel holes (plus printed pins) or plugs so the pieces line up when glued.
import { useState } from 'react';
import { create } from 'zustand';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { kernel, kernelMesh } from '../../geometry/kernel';
import type { KernelMesh } from '../../geometry/protocol';
import type { ConnectorArgs } from '../../geometry/kernelCore';
import { worldBox } from '../../scene/geometry';
import { createObject } from '../../scene/create';
import { Button, FieldRow, NumberInput, Segmented } from '../../ui/primitives';
import { CONNECTOR_DEFAULTS } from '../../ported/cut/connectors';
import { app, one, paletteSize } from './shared';

export const BEDS: Array<{ id: string; label: string; size: [number, number, number] }> = [
  { id: 'bambu', label: 'Bambu X1 / P1 / A1 (256 mm)', size: [256, 256, 256] },
  { id: 'a1mini', label: 'Bambu A1 mini (180 mm)', size: [180, 180, 180] },
  { id: 'h2d', label: 'Bambu H2D (325 × 320 mm)', size: [325, 320, 325] },
  { id: 'mk4', label: 'Prusa MK4 (250 × 210 mm)', size: [250, 210, 220] },
  { id: 'mini', label: 'Prusa MINI (180 mm)', size: [180, 180, 180] },
  { id: 'ender3', label: 'Creality Ender-3 (220 mm)', size: [220, 220, 250] },
  { id: 'custom', label: 'Custom size', size: [200, 200, 200] },
];

type Joint = 'none' | 'dowel' | 'plug';

interface SplitState {
  bed: string;
  size: [number, number, number];
  margin: number;
  joint: Joint;
  jointSize: number;
  set: (p: Partial<Omit<SplitState, 'set'>>) => void;
}

export const useSplitStore = create<SplitState>()((set) => ({ bed: 'bambu', size: [256, 256, 256], margin: 6, joint: 'dowel', jointSize: 5, set: (p) => set(p) }));

/** Pieces per axis so that each piece fits in `bed − margin`. */
export function piecesFor(objSize: [number, number, number], bed: [number, number, number], margin: number): [number, number, number] {
  return objSize.map((s, i) => Math.max(1, Math.ceil(s / Math.max(1, bed[i]! - margin) - 1e-9))) as [number, number, number];
}

export async function splitForBed() {
  const o = one();
  if (!o) return;
  const st = useSplitStore.getState();
  const b = worldBox(o);
  const size: [number, number, number] = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
  const n = piecesFor(size, st.size, st.margin);
  if (n[0] * n[1] * n[2] === 1) {
    app().setReady(`${o.name} already fits the bed (${size.map((v) => v.toFixed(0)).join(' × ')} mm). Nothing to split.`);
    return;
  }
  const connectors = (on: boolean): ConnectorArgs => ({
    type: on && st.joint !== 'none' ? st.joint : 'none',
    style: CONNECTOR_DEFAULTS.style,
    shape: 'circle',
    size: st.jointSize,
    depth: Math.max(3, st.jointSize * 1.2),
    sizeTolerance: 0.15,
    depthTolerance: CONNECTOR_DEFAULTS.depthTolerance,
    rotation: 0,
    placement: 'auto2',
    points: [],
    makeDowels: true,
  });
  const result = await app().run('Split for the bed', async () => {
    let pieces: KernelMesh[] = [kernelMesh(o)];
    const pins: KernelMesh[] = [];
    let plain = 0;
    const axes: Array<[number, number, number]> = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const lo = [b.min.x, b.min.y, b.min.z];
    for (let ax = 0; ax < 3; ax++) {
      for (let k = 1; k < n[ax]!; k++) {
        const plane = lo[ax]! + (size[ax]! * k) / n[ax]!;
        const next: KernelMesh[] = [];
        for (const p of pieces) {
          let mn = Infinity, mx = -Infinity;
          for (let i = ax; i < p.positions.length; i += 3) { const v = p.positions[i]!; if (v < mn) mn = v; if (v > mx) mx = v; }
          if (!(mn < plane - 1e-3 && mx > plane + 1e-3)) { next.push(p); continue; }
          const args = (on: boolean) => ({ mesh: { positions: p.positions.slice(), faceColors: p.faceColors.slice() }, normal: axes[ax]!, offset: plane, gap: 0, capColor: null, connectors: connectors(on), groove: null, paletteSize: paletteSize() });
          let r: { above: KernelMesh; below: KernelMesh; pins: KernelMesh[] };
          try {
            r = await kernel('cut', args(true));
          } catch (err) {
            // a cut face too small for joints is still cut, just without them
            if (st.joint === 'none' || !/connector|too small|room/i.test(String(err))) throw err;
            r = await kernel('cut', args(false));
            plain++;
          }
          next.push(r.below, r.above);
          pins.push(...r.pins);
        }
        pieces = next;
      }
    }
    return { pieces, pins, plain };
  });
  if (!result) return;
  const made = result.pieces.map((m, i) => createObject(`${o.name} piece ${i + 1}`, m.positions, m.faceColors, { kind: 'cut' }, 'keep'));
  // printed pins go beside the model
  const pinObjs = result.pins.map((m, i) => createObject(`${o.name} pin ${i + 1}`, m.positions, m.faceColors, { kind: 'cut' }, 'beside', [...useSceneStore.getState().objects, ...made]));
  useSceneStore.getState().replaceObjects(`Split ${o.name} for the bed`, [o.id], [...made, ...pinObjs]);
  app().setReady(
    `Split into ${made.length} pieces (${n.join(' × ')}) that each fit ${st.size.join(' × ')} mm` +
      (st.joint !== 'none' ? `; ${st.joint === 'dowel' ? `${pinObjs.length} dowel pins` : 'plugs'} added` : '') +
      (result.plain ? `; ${result.plain} small cut face${result.plain === 1 ? '' : 's'} without joints` : ''),
  );
}

export function PlateSplitPanel() {
  const o = useSceneStore((s) => (s.selectedIds.length === 1 ? selectedObjects(s)[0] : undefined));
  const busy = useAppStore((s) => !!s.busy);
  const { bed, size, margin, joint, jointSize, set } = useSplitStore();
  const [, force] = useState(0);
  if (!o) return <p className="m-0 text-[12.5px] text-muted">Select one object that is too big for your printer.</p>;
  const b = worldBox(o);
  const objSize: [number, number, number] = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
  const n = piecesFor(objSize, size, margin);
  const total = n[0] * n[1] * n[2];
  const setAxis = (i: number, v: number) => {
    const s = [...size] as [number, number, number];
    s[i] = v;
    set({ size: s, bed: 'custom' });
    force((x) => x + 1);
  };
  return (
    <div className="flex flex-col gap-1.5" data-testid="split-panel">
      <FieldRow label="Printer" htmlFor="split-bed">
        <select id="split-bed" value={bed} onChange={(e) => { const p = BEDS.find((x) => x.id === e.target.value)!; set({ bed: p.id, size: [...p.size] }); }} className="min-w-0 max-w-[170px] rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px]">
          {BEDS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </FieldRow>
      <div className="grid grid-cols-3 gap-1">
        {(['X', 'Y', 'Z'] as const).map((a, i) => (
          <label key={a} className="flex flex-col text-[11px] text-muted">
            Bed {a}
            <NumberInput id={`split-${a}`} value={size[i]!} min={20} max={2000} suffix="mm" onCommit={(v) => setAxis(i, v)} />
          </label>
        ))}
      </div>
      <FieldRow label="Safety margin" htmlFor="split-margin" hint="Kept free on every side">
        <NumberInput id="split-margin" value={margin} min={0} max={50} suffix="mm" onCommit={(v) => set({ margin: v })} />
      </FieldRow>
      <FieldRow label="Joints">
        <Segmented label="Joints between pieces" value={joint} onChange={(v) => set({ joint: v })} options={[{ value: 'none', label: 'None' }, { value: 'dowel', label: 'Dowels' }, { value: 'plug', label: 'Plugs' }]} />
      </FieldRow>
      {joint !== 'none' && (
        <FieldRow label="Joint diameter" htmlFor="split-joint">
          <NumberInput id="split-joint" value={jointSize} min={2} max={30} suffix="mm" onCommit={(v) => set({ jointSize: v })} />
        </FieldRow>
      )}
      <p className="m-0 text-xs text-muted" data-testid="split-plan">
        {objSize.map((v) => v.toFixed(0)).join(' × ')} mm → {total === 1 ? 'fits in one piece' : `${n.join(' × ')} = ${total} pieces`}
      </p>
      <Button variant="primary" disabled={busy || total === 1} onClick={() => void splitForBed()}>
        {total === 1 ? 'Fits the bed' : `Split into ${total} pieces`}
      </Button>
    </div>
  );
}
