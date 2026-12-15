import { useEffect, useMemo } from 'react';
import { BufferGeometry, CanvasTexture, DoubleSide, Float32BufferAttribute, LineBasicMaterial, LineLoop } from 'three';
import { useSlicerStore } from '../slicer/store';

function Label({ text, x, y, w, color, turn = 0 }: { text: string; x: number; y: number; w: number; color: string; turn?: number }) {
  const tex = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 96;
    const g = c.getContext('2d')!;
    g.font = '800 64px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = color;
    g.fillText(text, 256, 50, 500);
    const t = new CanvasTexture(c);
    t.anisotropy = 8;
    return t;
  }, [text, color]);
  useEffect(() => () => tex.dispose(), [tex]);
  return (
    <mesh position={[x, y, 0.05]} rotation={[0, 0, turn]} raycast={() => {}}>
      <planeGeometry args={[w, (w * 96) / 512]} />
      <meshBasicMaterial map={tex} transparent depthWrite={false} side={DoubleSide} toneMapped={false} />
    </mesh>
  );
}

/**
 * Names of the bed's sides, seen as if standing at the printer's door.
 * The scene is centred on the bed: front is -Y, left is -X.
 */
export function BedLabels({ bed, outline = false }: { bed: [number, number]; outline?: boolean }) {
  const [W, D] = bed;
  const loop = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-W / 2, -D / 2, 0.03, W / 2, -D / 2, 0.03, W / 2, D / 2, 0.03, -W / 2, D / 2, 0.03], 3));
    const l = new LineLoop(g, new LineBasicMaterial({ color: '#8a7aa0' }));
    l.raycast = () => {};
    return l;
  }, [W, D]);
  const front = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-W / 2, -D / 2, 0.04, W / 2, -D / 2, 0.04, W / 2, -D / 2 - 3, 0.04, -W / 2, -D / 2, 0.04, W / 2, -D / 2 - 3, 0.04, -W / 2, -D / 2 - 3, 0.04], 3));
    return g;
  }, [W, D]);
  useEffect(() => () => { loop.geometry.dispose(); loop.material.dispose(); front.dispose(); }, [loop, front]);
  return (
    <group>
      {outline && <primitive object={loop} />}
      <mesh geometry={front} raycast={() => {}}><meshBasicMaterial color="#f5a524" side={DoubleSide} toneMapped={false} /></mesh>
      <Label text="FRONT (door)" x={0} y={-D / 2 - 22} w={170} color="#f5a524" />
      <Label text="BACK" x={0} y={D / 2 + 18} w={150} color="#cfc4dd" />
      <Label text="LEFT" x={-W / 2 - 18} y={0} w={140} color="#cfc4dd" turn={Math.PI / 2} />
      <Label text="RIGHT" x={W / 2 + 18} y={0} w={140} color="#cfc4dd" turn={-Math.PI / 2} />
      <Label text="X0 Y0" x={-W / 2 + 30} y={-D / 2 - 14} w={62} color="#8a7aa0" />
    </group>
  );
}

/** Bed outline and side names in the Model tab, when the W50 is the selected printer. */
export function W50ModelBed() {
  const on = useSlicerStore((s) => s.printerId === 'bcn3d-w50');
  return on ? <BedLabels bed={[420, 300]} outline /> : null;
}
