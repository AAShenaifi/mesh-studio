import { useMemo, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { Button, Segmented, SwitchInput } from '../../ui/primitives';
import { ENG_MATERIALS, massOf, materialById } from '../../materials';
import { kernel, kernelMesh } from '../../geometry/kernel';
import { worldBox, worldPositions } from '../../scene/geometry';
import { saveBlob } from '../export/writers';
import { useMateStore, type MateKind } from './mate';

/** Signed volume of a world soup (mm³). */
function volumeOf(p: Float32Array) {
  let v = 0;
  for (let i = 0; i < p.length; i += 9) {
    v += (p[i]! * (p[i + 4]! * p[i + 8]! - p[i + 5]! * p[i + 7]!) - p[i + 1]! * (p[i + 3]! * p[i + 8]! - p[i + 5]! * p[i + 6]!) + p[i + 2]! * (p[i + 3]! * p[i + 7]! - p[i + 4]! * p[i + 6]!)) / 6;
  }
  return Math.abs(v);
}

/** Mates, materials, bill of materials and interference check for multi-part models. */
export function AssemblyPanel() {
  const objects = useSceneStore((s) => s.objects);
  const selIds = useSceneStore((s) => s.selectedIds);
  const sel = useMemo(() => selectedObjects({ objects, selectedIds: selIds }), [objects, selIds]);
  const tool = useAppStore((s) => s.activeTool);
  const mate = useMateStore();
  const [clashes, setClashes] = useState<string[] | null>(null);
  const parts = objects.filter((o) => o.role !== 'negative');
  const volumes = useMemo(() => new Map(parts.map((o) => [o.id, volumeOf(worldPositions(o))])), [parts]);
  const rows = useMemo(() => {
    // linked copies and identical meshes count as one part line with a quantity
    const groups = new Map<string, { name: string; qty: number; material: string; mass: number }>();
    for (const o of parts) {
      const key = o.linkId ?? `${o.name.replace(/ copy( \d+)?$/, '')}|${o.faceColors.length}|${o.source.material ?? ''}`;
      const m = materialById(o.source.material);
      const g = groups.get(key) ?? { name: o.name.replace(/ copy( \d+)?$/, ''), qty: 0, material: m?.name ?? 'PLA (default)', mass: massOf(volumes.get(o.id) ?? 0, m) };
      g.qty++;
      groups.set(key, g);
    }
    return [...groups.values()];
  }, [parts, volumes]);
  const total = rows.reduce((a, r) => a + r.mass * r.qty, 0);
  const setMaterial = (id: string) => {
    const s = useSceneStore.getState();
    const ids = new Set(s.selectedIds);
    s.apply('Material', { objects: s.objects.map((o) => (ids.has(o.id) ? { ...o, source: { ...o.source, material: id } } : o)) });
  };
  const exportBom = () => {
    const csv = ['Part,Quantity,Material,Mass each (g),Mass total (g)', ...rows.map((r) => `"${r.name}",${r.qty},"${r.material}",${r.mass.toFixed(2)},${(r.mass * r.qty).toFixed(2)}`), `Total,,,,${total.toFixed(2)}`].join('\n');
    saveBlob('bill-of-materials.csv', csv, 'text/csv');
  };
  const checkClashes = async () => {
    const found: string[] = [];
    const list = parts.filter((o) => o.visible);
    await useAppStore.getState().run('Checking interference', async () => {
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!, b = list[j]!;
        if (!worldBox(a).intersectsBox(worldBox(b))) continue;
        try {
          const r = await kernel<{ mesh: { positions: Float32Array } }>('boolean', { meshes: [kernelMesh(a), kernelMesh(b)], op: 'intersect', paletteSize: useSceneStore.getState().palette.length });
          const v = volumeOf(r.mesh.positions);
          if (v > 0.01) found.push(`${a.name} ↔ ${b.name}: ${v.toFixed(1)} mm³ overlap`);
        } catch {
          /* not watertight: skip */
        }
      }
    });
    setClashes(found);
  };
  return (
    <div className="flex flex-col gap-2" data-testid="assembly-panel">
      <div className="rounded-[8px] border border-line p-2">
        <div className="mb-1 text-[12px] font-bold text-muted">Mate parts</div>
        <Segmented<MateKind> label="Mate type" value={mate.kind} onChange={(kind) => mate.set({ kind, first: null })} options={[{ value: 'flush', label: 'Flush' }, { value: 'concentric', label: 'Concentric' }, { value: 'parallel', label: 'Parallel' }]} />
        <label className="mt-1.5 flex items-center justify-between text-[12.5px]">Flip <SwitchInput checked={mate.flip} onChange={(flip) => mate.set({ flip })} /></label>
        <label className="flex items-center justify-between gap-2 text-[12.5px]">
          Offset (mm)
          <input type="number" value={mate.offset} step={0.5} onChange={(e) => mate.set({ offset: +e.target.value || 0 })} className="w-20 rounded border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-[12px]" />
        </label>
        <Button className="mt-1.5 w-full" variant={tool === 'mate' ? 'primary' : 'default'} data-testid="mate-tool" onClick={() => useAppStore.getState().setActiveTool(tool === 'mate' ? null : 'mate')} disabled={parts.length < 2}>
          {tool === 'mate' ? (mate.first ? 'Now click the part to mate with…' : 'Click the part that moves…') : 'Start mating'}
        </Button>
        <p className="m-0 mt-1 text-[11px] text-faint">First click: the face / hole on the part that moves. Second click: where it goes.</p>
      </div>
      <div className="rounded-[8px] border border-line p-2">
        <div className="mb-1 flex items-center justify-between text-[12px] font-bold text-muted">
          Material {sel.length ? `(${sel.length} selected)` : ''}
        </div>
        <select aria-label="Material" disabled={!sel.length} value={sel[0]?.source.material ?? ''} onChange={(e) => setMaterial(e.target.value)} className="w-full rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px] disabled:opacity-50">
          <option value="">PLA (default)</option>
          {['Printing', 'Metal', 'Plastic', 'Wood & other'].map((g) => (
            <optgroup key={g} label={g}>{ENG_MATERIALS.filter((m) => m.group === g).map((m) => <option key={m.id} value={m.id}>{m.name} ({m.density} g/cm³)</option>)}</optgroup>
          ))}
        </select>
      </div>
      <div className="rounded-[8px] border border-line p-2" data-testid="bom">
        <div className="mb-1 flex items-center justify-between text-[12px] font-bold text-muted">
          Bill of materials
          <button type="button" className="text-accent-soft hover:underline" onClick={exportBom} disabled={!rows.length}>CSV</button>
        </div>
        {rows.map((r, i) => (
          <div key={i} className="flex justify-between gap-2 text-[12px]">
            <span className="min-w-0 truncate">{r.qty}× {r.name} <span className="text-faint">· {r.material}</span></span>
            <span className="shrink-0 font-mono">{(r.mass * r.qty).toFixed(1)} g</span>
          </div>
        ))}
        {rows.length > 0 && <div className="mt-1 flex justify-between border-t border-line pt-1 text-[12px] font-bold"><span>Total</span><span className="font-mono" data-testid="bom-total">{total.toFixed(1)} g</span></div>}
      </div>
      <Button onClick={() => void checkClashes()} disabled={parts.length < 2}>Check interference</Button>
      {clashes && (
        <div className="text-[12px]" data-testid="clashes">
          {clashes.length ? clashes.map((c) => <p key={c} className="m-0 text-warn">{c}</p>) : <p className="m-0 text-ok">No parts overlap.</p>}
        </div>
      )}
    </div>
  );
}
