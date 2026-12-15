// Live boolean preview: the result of union / subtract / intersect of the selected objects is computed in the
// background as they move and drawn as a see-through green shape, before anything is applied.
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { BufferGeometry, Float32BufferAttribute } from 'three';
import { useThree } from '@react-three/fiber';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { useAppStore } from '../../store/useAppStore';
import { kernel, kernelMesh } from '../../geometry/kernel';
import type { KernelMesh } from '../../geometry/protocol';
import type { BoolOp } from './ops';

export const PREVIEW_LIMIT = 400_000;

interface PreviewState {
  op: 'off' | BoolOp;
  computing: boolean;
  result: { positions: Float32Array; volume: number } | null;
  error: string | null;
  /** Selection + transforms the current result belongs to. */
  key: string;
  set: (p: Partial<Omit<PreviewState, 'set'>>) => void;
}

export const usePreviewStore = create<PreviewState>()((set) => ({ op: 'off', computing: false, result: null, error: null, key: '', set: (p) => set(p) }));

let seq = 0;

/** Recomputes the preview for the current selection (debounced by the caller). */
async function compute() {
  const st = usePreviewStore.getState();
  const s = useSceneStore.getState();
  const sel = selectedObjects(s);
  if (st.op === 'off' || sel.length < 2) {
    st.set({ result: null, error: null, computing: false, key: '' });
    return;
  }
  const tris = sel.reduce((n, o) => n + o.faceColors.length, 0);
  if (tris > PREVIEW_LIMIT) {
    st.set({ result: null, error: `Too many triangles for a live preview (${tris.toLocaleString()}). Apply to see the result.`, computing: false });
    return;
  }
  const id = ++seq;
  const key = keyOf();
  st.set({ computing: true });
  try {
    const res = await kernel<{ mesh: KernelMesh; volume: number }>('boolean', { meshes: sel.map(kernelMesh), op: st.op, paletteSize: s.palette.length });
    if (id !== seq) return;
    usePreviewStore.getState().set({ result: { positions: res.mesh.positions, volume: res.volume }, error: null, computing: false, key });
  } catch (err) {
    if (id !== seq) return;
    usePreviewStore.getState().set({ result: null, error: err instanceof Error ? err.message : String(err), computing: false, key });
  }
}

function keyOf() {
  const s = useSceneStore.getState();
  const st = usePreviewStore.getState();
  return JSON.stringify([st.op, selectedObjects(s).map((o) => [o.id, o.position, o.rotation, o.scale, o.faceColors.length])]);
}

let timer: ReturnType<typeof setTimeout> | null = null;
function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void compute(); }, 200);
}

/** Waits for the preview to match the current selection (tests). */
export async function previewSettled(): Promise<void> {
  for (let i = 0; i < 600; i++) {
    const st = usePreviewStore.getState();
    if (!timer && !st.computing && (st.op === 'off' || st.key === keyOf() || selectedObjects(useSceneStore.getState()).length < 2)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Viewport overlay: the see-through result shape. */
export function BooleanPreview() {
  const op = usePreviewStore((s) => s.op);
  const result = usePreviewStore((s) => s.result);
  const invalidate = useThree((s) => s.invalidate);
  // recompute when the op, the selection or a selected object changes
  useEffect(() => {
    if (op === 'off') {
      seq++;
      usePreviewStore.getState().set({ result: null, error: null, computing: false, key: '' });
      return;
    }
    let last = keyOf();
    schedule();
    const unsub = useSceneStore.subscribe(() => {
      const k = keyOf();
      if (k !== last) { last = k; schedule(); }
    });
    return () => unsub();
  }, [op]);
  const geometry = useMemo(() => {
    if (!result) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(result.positions, 3));
    g.computeVertexNormals();
    return g;
  }, [result]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  useEffect(() => invalidate(), [geometry, invalidate]);
  const active = useSceneStore((s) => s.selectedIds.length >= 2);
  const tab = useAppStore((s) => s.sidebarTab);
  if (!geometry || !active || tab !== 'edit') return null;
  return (
    <group renderOrder={20}>
      <mesh geometry={geometry} renderOrder={20} raycast={() => {}}>
        <meshStandardMaterial color="#5ad1a0" transparent opacity={0.55} depthTest={false} depthWrite={false} />
      </mesh>
      <lineSegments renderOrder={21} raycast={() => {}}>
        <edgesGeometry args={[geometry, 25]} />
        <lineBasicMaterial color="#c9ffe8" depthTest={false} />
      </lineSegments>
    </group>
  );
}
