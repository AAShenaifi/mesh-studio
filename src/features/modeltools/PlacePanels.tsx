import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { Vector3 } from 'three';
import { useAppStore } from '../../store/useAppStore';
import { useSceneStore } from '../../store/useSceneStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { Button, FieldRow, NumberInput, Segmented, SwitchInput } from '../../ui/primitives';
import { Segments } from '../model/shared';
import { applyPlaceByPoints, roundPositions, usePlaceStore, type AxisDir } from './placeTools';

const Sub = ({ children }: { children: string }) => <p className="m-0 mt-2 text-xs font-bold uppercase tracking-[0.6px] text-muted">{children}</p>;
const STEPS = [5, 15, 30, 45, 90];

/** Gizmo snapping (angle steps, whole-mm moves), rounding positions and turning a picked face to an axis or the bed. */
export function SnapAlignPanel() {
  const { snap, snapRotate, snapMove, update } = useSettingsStore();
  const hasSel = useSceneStore((s) => s.selectedIds.length > 0);
  const one = useSceneStore((s) => s.selectedIds.length === 1);
  const tool = useAppStore((s) => s.activeTool);
  const setActiveTool = useAppStore((s) => s.setActiveTool);
  const { faceTarget, set } = usePlaceStore();
  const preset = STEPS.includes(snapRotate) ? String(snapRotate) : 'custom';
  return (
    <div className="flex flex-col gap-1" data-testid="snap-align">
      <FieldRow label="Snap the gizmo" htmlFor="sa-snap" hint="Moves in steps (1 mm = whole millimetres), rotations in angle steps; the angle guide shows while you turn">
        <SwitchInput id="sa-snap" checked={snap} onChange={(v) => update({ snap: v })} />
      </FieldRow>
      <FieldRow label="Angle step">
        <Segmented label="Rotation snap step" value={preset} onChange={(v) => v !== 'custom' && update({ snapRotate: +v })} options={[...STEPS.map((s) => ({ value: String(s), label: `${s}°` })), { value: 'custom', label: '…' }]} />
      </FieldRow>
      <FieldRow label="Custom angle step" htmlFor="sa-rot">
        <NumberInput id="sa-rot" value={snapRotate} min={0.1} max={180} suffix="°" onCommit={(v) => update({ snapRotate: v })} />
      </FieldRow>
      <FieldRow label="Move step" htmlFor="sa-move">
        <NumberInput id="sa-move" value={snapMove} min={0.01} max={1000} suffix="mm" onCommit={(v) => update({ snapMove: v })} />
      </FieldRow>
      <Button disabled={!hasSel} onClick={() => roundPositions(1)}>Round position to whole mm</Button>
      <Sub>Turn a face to</Sub>
      <Segmented<AxisDir>
        label="Face direction"
        value={faceTarget}
        onChange={(v) => set({ faceTarget: v })}
        options={[{ value: '-z', label: 'Bed' }, { value: '+z', label: '+Z' }, { value: '+x', label: '+X' }, { value: '-x', label: '−X' }, { value: '+y', label: '+Y' }, { value: '-y', label: '−Y' }]}
      />
      <Button variant={tool === 'alignface' ? 'primary' : 'default'} disabled={!one} onClick={() => setActiveTool(tool === 'alignface' ? null : 'alignface')}>
        {tool === 'alignface' ? 'Click a face of the selected object… (Esc)' : faceTarget === '-z' ? 'Pick the face to put on the bed' : `Pick the face to point ${faceTarget.toUpperCase()}`}
      </Button>
    </div>
  );
}

const fmt = (v: number) => (Math.abs(v) < 0.005 ? '0' : v.toFixed(2));

/** Measure-to-place: pick point A and point B on any objects, then move the selected object so A lands on B. */
export function MeasurePlacePanel() {
  const one = useSceneStore((s) => s.selectedIds.length === 1);
  const tool = useAppStore((s) => s.activeTool);
  const setActiveTool = useAppStore((s) => s.setActiveTool);
  const st = usePlaceStore();
  if (!one) return <p className="m-0 text-[12.5px] text-muted">Select the object to move, then pick a point A (on it or anywhere) and a point B: the object moves so A lands on B, optionally turning so the faces meet.</p>;
  const picking = tool === 'measureplace';
  const d = st.a && st.b ? new Vector3(...st.b.point).sub(new Vector3(...st.a.point)) : null;
  return (
    <div className="flex flex-col gap-1" data-testid="measure-place">
      <Button
        variant={picking ? 'primary' : 'default'}
        onClick={() => {
          if (picking) return setActiveTool(null);
          st.set({ a: null, b: null, picking: 'a' });
          setActiveTool('measureplace');
        }}
      >
        {picking ? (st.picking === 'a' ? 'Click point A (what moves)… (Esc)' : 'Click point B (where it goes)… (Esc)') : 'Pick point A, then point B'}
      </Button>
      <p className="m-0 text-xs text-muted" data-testid="mp-status">
        A: {st.a ? st.a.point.map(fmt).join(', ') : '—'} · B: {st.b ? st.b.point.map(fmt).join(', ') : '—'}
        {d && ` · distance ${d.length().toFixed(2)} mm (ΔX ${fmt(d.x)}, ΔY ${fmt(d.y)}, ΔZ ${fmt(d.z)})`}
      </p>
      <FieldRow label="Snap to corners" htmlFor="mp-snap" hint="Clicks near a corner or edge middle jump onto it (mm)">
        <NumberInput id="mp-snap" value={st.snapMm} min={0} max={20} suffix="mm" onCommit={(snapMm) => st.set({ snapMm })} />
      </FieldRow>
      <FieldRow label="Align faces">
        <Segmented label="Align faces" value={st.align} onChange={(align) => st.set({ align })} options={[{ value: 'none', label: 'Move only' }, { value: 'mate', label: 'Face to face' }, { value: 'flush', label: 'Flush' }]} />
      </FieldRow>
      <FieldRow label="Gap along B’s normal" htmlFor="mp-off">
        <NumberInput id="mp-off" value={st.offset} min={-1000} max={1000} suffix="mm" onCommit={(offset) => st.set({ offset })} />
      </FieldRow>
      <FieldRow label="Move along">
        <div className="flex gap-2 text-xs">
          {(['x', 'y', 'z'] as const).map((k) => (
            <label key={k} className="flex items-center gap-1">
              <input type="checkbox" aria-label={`Move along ${k.toUpperCase()}`} checked={st.axes[k]} onChange={(e) => st.set({ axes: { ...st.axes, [k]: e.target.checked } })} />
              {k.toUpperCase()}
            </label>
          ))}
        </div>
      </FieldRow>
      <Button variant="primary" disabled={!st.a || !st.b} data-testid="mp-apply" onClick={() => applyPlaceByPoints()}>
        Move selected: A → B
      </Button>
    </div>
  );
}

/** Markers for the picked points and the A → B line. */
/** Page coordinates of a world point (tests). */
export const placeViewport: { project: ((p: [number, number, number]) => [number, number]) | null } = { project: null };

export function PlaceMarkers() {
  const { a, b } = usePlaceStore();
  const tool = useAppStore((s) => s.activeTool);
  const invalidate = useThree((s) => s.invalidate);
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  useEffect(() => invalidate(), [a, b, tool, invalidate]);
  useEffect(() => {
    placeViewport.project = (p) => {
      const r = gl.domElement.getBoundingClientRect();
      const q = new Vector3(...p).project(get().camera);
      return [r.left + ((q.x + 1) / 2) * r.width, r.top + ((1 - q.y) / 2) * r.height];
    };
    return () => { placeViewport.project = null; };
  }, [gl, get]);
  if (!a && !b) return null;
  const pts = a && b ? [new Vector3(...a.point), new Vector3(...b.point)] : [];
  return (
    <group>
      {[a, b].map((p, i) =>
        p ? (
          <mesh key={i} position={p.point} renderOrder={12} raycast={() => {}}>
            <sphereGeometry args={[0.9, 16, 12]} />
            <meshBasicMaterial color={i === 0 ? '#ffd166' : '#5ad1a0'} depthTest={false} />
          </mesh>
        ) : null,
      )}
      {pts.length > 0 && <Segments points={pts} color="#ffd166" />}
    </group>
  );
}
