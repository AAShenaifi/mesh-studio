// Fillet / chamfer: round or bevel picked edges (or every sharp edge) of one object.
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { Vector3 } from 'three';
import { useThree } from '@react-three/fiber';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { kernel, kernelMesh } from '../../geometry/kernel';
import type { KernelMesh } from '../../geometry/protocol';
import type { EdgeSelector } from '../../geometry/kernelOpsModel';
import { viewportHandlers } from '../../viewport/SceneObjects';
import { originalTriangle } from '../paint/meshQuery';
import { pickFeature } from '../measure/featureMeasure';
import { Button, FieldRow, NumberInput, Segmented } from '../../ui/primitives';
import { Segments, app, one, paletteSize, replaceMesh, viewportApi } from './shared';

interface FilletState {
  mode: 'fillet' | 'chamfer';
  size: number;
  sharpAngle: number;
  /** Picked edges (world space) of the selected object. */
  picks: Array<{ objectId: string; sel: EdgeSelector }>;
  set: (p: Partial<Omit<FilletState, 'set'>>) => void;
}

export const useFilletStore = create<FilletState>()((set) => ({
  mode: 'fillet',
  size: 2,
  sharpAngle: 30,
  picks: [],
  set: (p) => set(p),
}));

const same = (a: EdgeSelector, b: EdgeSelector) => JSON.stringify(a) === JSON.stringify(b);

export async function applyFillet(all: boolean) {
  const o = one();
  if (!o) return;
  const st = useFilletStore.getState();
  const selectors = all ? [] : st.picks.filter((p) => p.objectId === o.id).map((p) => p.sel);
  if (!all && !selectors.length) {
    app().setNotice('Pick one or more edges on the model first (or use “All sharp edges”).');
    return;
  }
  const word = st.mode === 'fillet' ? 'Fillet' : 'Chamfer';
  const res = await app().run(word, () =>
    kernel<{ mesh: KernelMesh; edges: number; rings: number; skipped: number; volume: number; before: number }>('fillet', { mesh: kernelMesh(o), mode: st.mode, size: st.size, selectors, sharpAngle: st.sharpAngle, paletteSize: paletteSize() }),
  );
  if (!res) return;
  replaceMesh(o, res.mesh, `${word} ${st.size} mm on ${o.name}`);
  st.set({ picks: [] });
  useAppStore.getState().setActiveTool(null);
  const dv = res.volume - res.before;
  app().setReady(`${word} ${st.size} mm on ${res.edges} edge${res.edges === 1 ? '' : 's'}${res.rings ? ` (${res.rings} round)` : ''} (${dv >= 0 ? '+' : ''}${(dv / 1000).toFixed(3)} cm³)${res.skipped ? `, ${res.skipped} skipped (too flat)` : ''}`);
}

/** Viewport tool: click edges to add / remove them; picked edges are drawn in yellow. */
export function FilletPickTool() {
  const active = useAppStore((s) => s.activeTool === 'fillet');
  const picks = useFilletStore((s) => s.picks);
  const invalidate = useThree((s) => s.invalidate);
  const gl = useThree((s) => s.gl);
  const getState = useThree((s) => s.get);
  useEffect(() => {
    viewportApi.project = (p) => {
      const r = gl.domElement.getBoundingClientRect();
      const q = new Vector3(...p).project(getState().camera);
      return [r.left + ((q.x + 1) / 2) * r.width, r.top + ((1 - q.y) / 2) * r.height];
    };
    return () => {
      viewportApi.project = null;
    };
  }, [gl, getState]);
  useEffect(() => {
    if (!active) return;
    viewportHandlers.click = (e, target) => {
      const sel = selectedObjects(useSceneStore.getState())[0];
      if (!sel || target.id !== sel.id || e.faceIndex == null) {
        app().setReady('Click an edge of the selected object');
        return true;
      }
      const f = pickFeature(target, originalTriangle(target.geometry, e.faceIndex), e.point.clone(), { limit: Math.max(e.distance * 0.015, 0.05), snapPoints: false });
      let s: EdgeSelector | null = null;
      if (f?.type === 'edge') s = { type: 'edge', a: f.a, b: f.b };
      else if (f?.type === 'circle') s = { type: 'circle', center: f.center, normal: f.normal, radius: f.radius };
      if (!s) {
        app().setReady('That is a face; click closer to an edge');
        return true;
      }
      const st = useFilletStore.getState();
      const exists = st.picks.find((p) => p.objectId === target.id && same(p.sel, s!));
      st.set({ picks: exists ? st.picks.filter((p) => p !== exists) : [...st.picks.filter((p) => p.objectId === target.id), { objectId: target.id, sel: s }] });
      app().setReady(exists ? 'Edge removed' : s.type === 'circle' ? `Round edge picked (Ø ${(s.radius * 2).toFixed(2)} mm)` : `Edge picked (${new Vector3(...s.a).distanceTo(new Vector3(...s.b)).toFixed(2)} mm)`);
      return true;
    };
    return () => {
      viewportHandlers.click = null;
    };
  }, [active]);
  const lines = useMemo(() => {
    const pts: Vector3[] = [];
    for (const { sel } of picks) {
      if (sel.type === 'edge') pts.push(new Vector3(...sel.a), new Vector3(...sel.b));
      else {
        const n = new Vector3(...sel.normal).normalize();
        const u = new Vector3(1, 0, 0).cross(n);
        if (u.lengthSq() < 1e-6) u.set(0, 1, 0).cross(n);
        u.normalize();
        const w = n.clone().cross(u);
        const c = new Vector3(...sel.center);
        for (let i = 0; i < 64; i++) {
          const a0 = (i / 64) * Math.PI * 2, a1 = ((i + 1) / 64) * Math.PI * 2;
          pts.push(c.clone().addScaledVector(u, Math.cos(a0) * sel.radius).addScaledVector(w, Math.sin(a0) * sel.radius));
          pts.push(c.clone().addScaledVector(u, Math.cos(a1) * sel.radius).addScaledVector(w, Math.sin(a1) * sel.radius));
        }
      }
    }
    return pts;
  }, [picks]);
  useEffect(() => invalidate(), [lines, invalidate]);
  if (!lines.length) return null;
  return <Segments points={lines} color="#ffd166" />;
}

export function FilletPanel() {
  const o = useSceneStore((s) => (s.selectedIds.length === 1 ? selectedObjects(s)[0] : undefined));
  const busy = useAppStore((s) => !!s.busy);
  const picking = useAppStore((s) => s.activeTool === 'fillet');
  const setActiveTool = useAppStore((s) => s.setActiveTool);
  const { mode, size, sharpAngle, picks, set } = useFilletStore();
  const mine = o ? picks.filter((p) => p.objectId === o.id).length : 0;
  if (!o) return <p className="m-0 text-[12.5px] text-muted">Select one object, then pick the edges to round or bevel.</p>;
  return (
    <div className="flex flex-col gap-1.5" data-testid="fillet-panel">
      <FieldRow label="Type">
        <Segmented label="Fillet or chamfer" value={mode} onChange={(m) => set({ mode: m })} options={[{ value: 'fillet', label: 'Fillet (round)' }, { value: 'chamfer', label: 'Chamfer' }]} />
      </FieldRow>
      <FieldRow label={mode === 'fillet' ? 'Radius' : 'Setback'} htmlFor="fillet-size">
        <NumberInput id="fillet-size" value={size} min={0.05} max={500} suffix="mm" onCommit={(v) => set({ size: v })} />
      </FieldRow>
      <Button variant={picking ? 'primary' : 'default'} onClick={() => setActiveTool(picking ? null : 'fillet')}>
        {picking ? 'Click edges on the model… (Esc)' : 'Pick edges on the model'}
      </Button>
      <p className="m-0 text-xs text-muted" data-testid="fillet-count">
        {mine ? `${mine} edge${mine === 1 ? '' : 's'} picked (click again to remove).` : 'Click straight edges or round rims; picked edges turn yellow.'}
      </p>
      <div className="grid grid-cols-2 gap-1">
        <Button variant="primary" disabled={busy || !mine} onClick={() => void applyFillet(false)}>Apply to picked</Button>
        <Button disabled={!mine} onClick={() => set({ picks: [] })}>Clear picks</Button>
      </div>
      <FieldRow label="Edges sharper than" htmlFor="fillet-angle" hint="For “All sharp edges”">
        <NumberInput id="fillet-angle" value={sharpAngle} min={5} max={175} suffix="°" onCommit={(v) => set({ sharpAngle: v })} />
      </FieldRow>
      <Button disabled={busy} onClick={() => void applyFillet(true)}>{mode === 'fillet' ? 'Round' : 'Bevel'} all sharp edges</Button>
      <p className="m-0 text-xs text-muted">Outside edges are cut, inside corners are filled. Best on flat-faced parts; the size must fit on the faces next to the edge.</p>
    </div>
  );
}
