import { useEffect, useMemo } from 'react';
import { BufferGeometry, DoubleSide, Float32BufferAttribute } from 'three';
import { useStudio } from '../store';
import { usePrintOverlay } from './printThinStore';

/** A translucent coloured mesh over a world-space triangle soup (9 floats/tri). */
function Layer({ positions, color }: { positions: Float32Array | null; color: string }) {
  const geometry = useMemo(() => {
    if (!positions || !positions.length) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(positions, 3));
    return g;
  }, [positions]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  if (!geometry) return null;
  return (
    <mesh geometry={geometry} renderOrder={3} raycast={() => {}}>
      <meshBasicMaterial color={color} side={DoubleSide} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
    </mesh>
  );
}

/** Thin-wall (red), overhang (amber) and disconnected-part (cyan) highlights from the Print Check panel. */
export function PrintOverlay() {
  const thin = usePrintOverlay((s) => s.thin);
  const overhang = usePrintOverlay((s) => s.overhang);
  const parts = usePrintOverlay((s) => s.parts);
  const forId = usePrintOverlay((s) => s.forId);
  const activeId = useStudio((s) => s.active);
  if (!forId || activeId !== forId) return null;
  return (
    <>
      <Layer positions={thin} color="#ff3b30" />
      <Layer positions={overhang} color="#ff9f0a" />
      <Layer positions={parts} color="#32ade6" />
    </>
  );
}
