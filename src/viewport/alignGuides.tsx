// PowerPoint-style smart guides while dragging an object with the gizmo: a dashed line is
// drawn through whichever coordinate the moving object's box just snapped to (another
// object's edge or centre, or the grid), on top of the numeric snapping in Gizmo.tsx.
// Also tracks Ctrl/Shift while a drag is in progress, so Gizmo.tsx can constrain the move
// to the vertical axis (Ctrl) or the horizontal plane (Shift) no matter which handle was grabbed.
import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { Vector3 } from 'three';
import { create } from 'zustand';
import { Segments } from '../features/model/shared';

export interface AlignGuideLine {
  axis: 'x' | 'y' | 'z';
  /** World coordinate the line is drawn at, in the plane perpendicular to `axis`. */
  value: number;
  label: string;
}

export const useAlignGuides = create<{ lines: AlignGuideLine[]; set: (lines: AlignGuideLine[]) => void; clear: () => void }>()((set) => ({
  lines: [],
  set: (lines) => set({ lines }),
  clear: () => set({ lines: [] }),
}));

/** Ctrl = constrain the drag to the vertical (Z) axis only; Shift = constrain to the horizontal (X/Y) plane. */
export const useDragModifiers = create<{ ctrl: boolean; shift: boolean }>()(() => ({ ctrl: false, shift: false }));

/**
 * Applies the Ctrl/Shift drag-axis constraint: Ctrl snaps X and Y back to where the drag
 * started (so only Z, the vertical axis, moves); Shift snaps Z back (so only X/Y, the
 * horizontal plane, moves). Neither held: `pos` passes through unchanged. Used for moving
 * objects, negative parts, modifiers and text with the viewport gizmo.
 */
export function constrainDrag(start: Vector3, pos: Vector3, ctrl: boolean, shift: boolean): Vector3 {
  if (ctrl) return new Vector3(start.x, start.y, pos.z);
  if (shift) return new Vector3(pos.x, pos.y, start.z);
  return pos.clone();
}

if (typeof window !== 'undefined') {
  const update = (e: KeyboardEvent) => useDragModifiers.setState({ ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
  window.addEventListener('keydown', update, true);
  window.addEventListener('keyup', update, true);
  window.addEventListener('blur', () => useDragModifiers.setState({ ctrl: false, shift: false }));
}

const SIZE = 2000;

/** Renders every current align guide as a long dashed line across the plate, centred on the box it is drawn for. */
export function AlignGuides({ center }: { center: [number, number, number] }) {
  const lines = useAlignGuides((s) => s.lines);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => invalidate(), [lines, invalidate]);
  const segs = useMemo(() => {
    const c = new Vector3(...center);
    return lines.map((l) => {
      const a = c.clone(), b = c.clone();
      if (l.axis === 'x') { a.set(l.value, c.y - SIZE, c.z); b.set(l.value, c.y + SIZE, c.z); }
      else if (l.axis === 'y') { a.set(c.x - SIZE, l.value, c.z); b.set(c.x + SIZE, l.value, c.z); }
      else { a.set(c.x, c.y, l.value); b.set(c.x, c.y, l.value); a.z = l.value; b.z = l.value; a.x -= SIZE; b.x += SIZE; }
      return [a, b];
    });
  }, [lines, center]);
  if (!segs.length) return null;
  return (
    <group renderOrder={8}>
      {segs.map((pts, i) => (
        <Segments key={i} points={pts} color="#ff5db1" />
      ))}
    </group>
  );
}
