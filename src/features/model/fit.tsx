// Fit / tolerance: make holes bigger, pegs thinner or flat faces move in by a clearance, for parts that must fit together.
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { Vector3 } from 'three';
import { useThree } from '@react-three/fiber';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { kernel, kernelMesh } from '../../geometry/kernel';
import type { KernelMesh } from '../../geometry/protocol';
import type { FitPick } from '../../geometry/kernelOpsModel';
import { worldPositions } from '../../scene/geometry';
import type { SceneObject } from '../../scene/types';
import { viewportHandlers } from '../../viewport/SceneObjects';
import { originalTriangle } from '../paint/meshQuery';
import { worldFaceNormal } from '../prep/orient';
import { pickFeature, type WorldFeature } from '../measure/featureMeasure';
import { Button, FieldRow, NumberInput } from '../../ui/primitives';
import { Segments, app, one, paletteSize, replaceMesh } from './shared';

type Pick = { objectId: string; pick: FitPick; label: string };

interface FitState {
  clearance: number;
  picks: Pick[];
  set: (p: Partial<Omit<FitState, 'set'>>) => void;
}

export const useFitStore = create<FitState>()((set) => ({ clearance: 0.2, picks: [], set: (p) => set(p) }));

/** Turns a measure feature at a hit into a fit pick (hole / peg from a curved wall, or a flat face). */
export function fitPickFrom(o: SceneObject, f: WorldFeature | null, hitNormal: Vector3, hitPoint: Vector3): Pick | null {
  if (f?.type === 'circle' && f.cylinder) {
    const axis = new Vector3(...f.normal);
    const toHit = hitPoint.clone().sub(new Vector3(...f.center));
    toHit.addScaledVector(axis, -toHit.dot(axis));
    const type = hitNormal.dot(toHit) < 0 ? 'hole' : 'peg';
    return { objectId: o.id, pick: { type, center: f.center, normal: f.normal, radius: f.radius, length: f.cylinder.length }, label: `${type === 'hole' ? 'Hole' : 'Peg'} Ø${(f.radius * 2).toFixed(2)} mm` };
  }
  if (f?.type === 'plane' && f.triangles?.length) {
    const all = worldPositions(o);
    const tris = new Float32Array(f.triangles.length * 9);
    f.triangles.forEach((t, i) => tris.set(all.subarray(t * 9, t * 9 + 9), i * 9));
    return { objectId: o.id, pick: { type: 'face', normal: f.normal, origin: f.origin, triangles: tris }, label: `Face ${(f.area ?? 0).toFixed(1)} mm²` };
  }
  return null;
}

export async function applyFit() {
  const o = one();
  if (!o) return;
  const st = useFitStore.getState();
  const picks = st.picks.filter((p) => p.objectId === o.id);
  if (!picks.length) {
    app().setNotice('Pick holes, pegs or faces on the model first.');
    return;
  }
  const res = await app().run('Fit / tolerance', () =>
    kernel<{ mesh: KernelMesh; report: string[]; volume: number; before: number }>('fit', { mesh: kernelMesh(o), picks: picks.map((p) => p.pick), clearance: st.clearance, paletteSize: paletteSize() }),
  );
  if (!res) return;
  replaceMesh(o, res.mesh, `Clearance ${st.clearance} mm on ${o.name}`);
  st.set({ picks: [] });
  useAppStore.getState().setActiveTool(null);
  app().setReady(`Clearance ${st.clearance} mm: ${res.report.join(', ')}`);
}

export function FitPickTool() {
  const active = useAppStore((s) => s.activeTool === 'fit');
  const picks = useFitStore((s) => s.picks);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    if (!active) return;
    viewportHandlers.click = (e, target) => {
      const sel = selectedObjects(useSceneStore.getState())[0];
      if (!sel || target.id !== sel.id || e.faceIndex == null) {
        app().setReady('Click a hole, peg or face of the selected object');
        return true;
      }
      const tri = originalTriangle(target.geometry, e.faceIndex);
      const f = pickFeature(target, tri, e.point.clone(), { limit: Math.max(e.distance * 0.004, 0.02), snapPoints: false, onlyPlane: false });
      const flat = f && f.type !== 'circle' ? pickFeature(target, tri, e.point.clone(), { limit: 0.001, onlyPlane: true, snapPoints: false }) : f;
      const p = fitPickFrom(target, flat, worldFaceNormal(target, tri), e.point.clone());
      if (!p) {
        app().setReady('Click on the wall of a hole or peg, or on a flat face');
        return true;
      }
      const st = useFitStore.getState();
      const key = (x: Pick) => JSON.stringify({ ...x.pick, triangles: undefined });
      const exists = st.picks.find((x) => x.objectId === target.id && key(x) === key(p));
      st.set({ picks: exists ? st.picks.filter((x) => x !== exists) : [...st.picks.filter((x) => x.objectId === target.id), p] });
      app().setReady(exists ? `${p.label} removed` : `${p.label} picked`);
      return true;
    };
    return () => {
      viewportHandlers.click = null;
    };
  }, [active]);
  const lines = useMemo(() => {
    const pts: Vector3[] = [];
    for (const { pick } of picks) {
      if (pick.type === 'face') {
        const t = pick.triangles;
        for (let i = 0; i < t.length; i += 9) {
          const a = new Vector3(t[i], t[i + 1], t[i + 2]), b = new Vector3(t[i + 3], t[i + 4], t[i + 5]), c = new Vector3(t[i + 6], t[i + 7], t[i + 8]);
          pts.push(a, b, b, c, c, a);
        }
        continue;
      }
      const n = new Vector3(...pick.normal).normalize();
      const u = new Vector3(1, 0, 0).cross(n);
      if (u.lengthSq() < 1e-6) u.set(0, 1, 0).cross(n);
      u.normalize();
      const w = n.clone().cross(u);
      for (const s of [-0.5, 0.5]) {
        const c = new Vector3(...pick.center).addScaledVector(n, s * pick.length);
        for (let i = 0; i < 48; i++) {
          const a0 = (i / 48) * Math.PI * 2, a1 = ((i + 1) / 48) * Math.PI * 2;
          pts.push(c.clone().addScaledVector(u, Math.cos(a0) * pick.radius).addScaledVector(w, Math.sin(a0) * pick.radius));
          pts.push(c.clone().addScaledVector(u, Math.cos(a1) * pick.radius).addScaledVector(w, Math.sin(a1) * pick.radius));
        }
      }
    }
    return pts;
  }, [picks]);
  useEffect(() => invalidate(), [lines, invalidate]);
  if (!lines.length) return null;
  return <Segments points={lines} color="#7fd3ff" />;
}

export function FitPanel() {
  const o = useSceneStore((s) => (s.selectedIds.length === 1 ? selectedObjects(s)[0] : undefined));
  const busy = useAppStore((s) => !!s.busy);
  const picking = useAppStore((s) => s.activeTool === 'fit');
  const setActiveTool = useAppStore((s) => s.setActiveTool);
  const { clearance, picks, set } = useFitStore();
  if (!o) return <p className="m-0 text-[12.5px] text-muted">Select one object, then pick the holes, pegs or faces that must fit another part.</p>;
  const mine = picks.filter((p) => p.objectId === o.id);
  return (
    <div className="flex flex-col gap-1.5" data-testid="fit-panel">
      <FieldRow label="Clearance per side" htmlFor="fit-c" hint="0.1–0.3 mm suits most FDM printers; negative = tighter">
        <NumberInput id="fit-c" value={clearance} min={-5} max={5} suffix="mm" onCommit={(v) => set({ clearance: v })} />
      </FieldRow>
      <Button variant={picking ? 'primary' : 'default'} onClick={() => setActiveTool(picking ? null : 'fit')}>
        {picking ? 'Click holes, pegs or faces… (Esc)' : 'Pick holes, pegs or faces'}
      </Button>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12.5px]" data-testid="fit-picks">
        {mine.map((p, i) => (
          <li key={i} className="flex justify-between rounded border border-line px-2 py-0.5">
            <span>{p.label}</span>
            <span className="font-mono text-muted">
              {p.pick.type === 'hole' ? `→ Ø${((p.pick.radius + clearance) * 2).toFixed(2)}` : p.pick.type === 'peg' ? `→ Ø${((p.pick.radius - clearance) * 2).toFixed(2)}` : `${clearance >= 0 ? 'in' : 'out'} ${Math.abs(clearance)} mm`}
            </span>
          </li>
        ))}
      </ul>
      {!mine.length && <p className="m-0 text-xs text-muted">Holes get bigger, pegs thinner and faces move in by the clearance, so printed parts slide together.</p>}
      <div className="grid grid-cols-2 gap-1">
        <Button variant="primary" disabled={busy || !mine.length} onClick={() => void applyFit()}>Apply clearance</Button>
        <Button disabled={!mine.length} onClick={() => set({ picks: [] })}>Clear picks</Button>
      </div>
    </div>
  );
}
