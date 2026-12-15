// Text orientation (horizontal / vertical) and quick align: put the text at the centre, a side or a corner of
// the picked flat face (or of the top face) with a margin.
import { useState } from 'react';
import { Vector3 } from 'three';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { worldBox, worldPositions } from '../../scene/geometry';
import type { SceneObject } from '../../scene/types';
import { weld } from '../../geometry/meshOps';
import { Button, FieldRow, NumberInput, Segmented } from '../../ui/primitives';
import { flatShape, halfSize, useTextStore } from './surfaceText';

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Same tangent frame as the surface-text kernel: z = normal, y = world-up projected, x = y × z, turned by `rotation`. */
export function textFrame(n0: V3, rotation: number): [V3, V3, V3] {
  const n = unit(n0);
  let up: V3 = [0, 0, 1];
  if (Math.abs(dot(up, n)) > 0.95) up = Math.abs(n[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0];
  const y0 = unit([up[0] - n[0] * dot(up, n), up[1] - n[1] * dot(up, n), up[2] - n[2] * dot(up, n)]);
  const x0 = cross(y0, n);
  const r = (rotation * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const x: V3 = [x0[0] * c + y0[0] * s, x0[1] * c + y0[1] * s, x0[2] * c + y0[2] * s];
  const y: V3 = [-x0[0] * s + y0[0] * c, -x0[1] * s + y0[1] * c, -x0[2] * s + y0[2] * c];
  return [x, y, n];
}

/**
 * The flat face of `o` around `point` (coplanar triangles connected to the one under the point), as world
 * vertex positions. Empty when the point is not on a flat area.
 */
export function flatFaceAround(o: SceneObject, point: V3, normal: V3): Float32Array {
  const p = worldPositions(o);
  const n = unit(normal);
  const tris = p.length / 9;
  const box = worldBox(o);
  const tol = Math.max(1e-3, box.getSize(new Vector3()).length() * 1e-5);
  const d0 = dot(n, point);
  const coplanar: number[] = [];
  for (let t = 0; t < tris; t++) {
    const a: V3 = [p[t * 9]!, p[t * 9 + 1]!, p[t * 9 + 2]!];
    const b: V3 = [p[t * 9 + 3]!, p[t * 9 + 4]!, p[t * 9 + 5]!];
    const c: V3 = [p[t * 9 + 6]!, p[t * 9 + 7]!, p[t * 9 + 8]!];
    const fn = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    if (Math.hypot(...fn) < 1e-12) continue;
    if (dot(unit(fn), n) < 0.9998) continue;
    if (Math.abs(dot(n, a) - d0) > tol || Math.abs(dot(n, b) - d0) > tol || Math.abs(dot(n, c) - d0) > tol) continue;
    coplanar.push(t);
  }
  if (!coplanar.length) return new Float32Array(0);
  // connected pieces of the coplanar set (shared corners)
  const sub = new Float32Array(coplanar.length * 9);
  coplanar.forEach((t, i) => sub.set(p.subarray(t * 9, t * 9 + 9), i * 9));
  const { index, count } = weld(sub, tol);
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  for (let i = 0; i < coplanar.length; i++) {
    const r0 = find(index[i * 3]!);
    parent[find(index[i * 3 + 1]!)] = r0;
    parent[find(index[i * 3 + 2]!)] = find(r0);
  }
  // the triangle under (or nearest to) the point
  let best = 0, bestD = Infinity;
  for (let i = 0; i < coplanar.length; i++) {
    const cx = (sub[i * 9]! + sub[i * 9 + 3]! + sub[i * 9 + 6]!) / 3, cy = (sub[i * 9 + 1]! + sub[i * 9 + 4]! + sub[i * 9 + 7]!) / 3, cz = (sub[i * 9 + 2]! + sub[i * 9 + 5]! + sub[i * 9 + 8]!) / 3;
    // inside test: same side of all three edges (in the plane)
    let inside = true;
    for (let k = 0; k < 3 && inside; k++) {
      const a: V3 = [sub[i * 9 + k * 3]!, sub[i * 9 + k * 3 + 1]!, sub[i * 9 + k * 3 + 2]!];
      const b: V3 = [sub[i * 9 + ((k + 1) % 3) * 3]!, sub[i * 9 + ((k + 1) % 3) * 3 + 1]!, sub[i * 9 + ((k + 1) % 3) * 3 + 2]!];
      if (dot(cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [point[0] - a[0], point[1] - a[1], point[2] - a[2]]), n) < -1e-9) inside = false;
    }
    const d = inside ? -1 : Math.hypot(cx - point[0], cy - point[1], cz - point[2]);
    if (d < bestD) { bestD = d; best = i; }
  }
  const root = find(index[best * 3]!);
  const out: number[] = [];
  for (let i = 0; i < coplanar.length; i++) if (find(index[i * 3]!) === root) for (let k = 0; k < 9; k++) out.push(sub[i * 9 + k]!);
  return Float32Array.from(out);
}

export type HAlign = 'left' | 'center' | 'right';
export type VAlign = 'top' | 'middle' | 'bottom';

/** New position for the text so it sits at `h`/`v` of the face with `margin` mm to the edges (null = not possible). */
export async function quickAlign(h: HAlign, v: VAlign, margin: number): Promise<string | null> {
  const t = useTextStore.getState();
  const shape = await flatShape(t);
  const [hx, hy] = halfSize(shape.positions);
  const pos = (lo: number, hi: number, half: number, where: 'lo' | 'mid' | 'hi') =>
    where === 'lo' ? lo + margin + half : where === 'hi' ? hi - margin - half : (lo + hi) / 2;
  const hw = h === 'left' ? 'lo' : h === 'right' ? 'hi' : 'mid';
  const vw = v === 'bottom' ? 'lo' : v === 'top' ? 'hi' : 'mid';
  if (t.placement === 'top') {
    const s = useSceneStore.getState();
    const o = s.selectedIds.length === 1 ? selectedObjects(s)[0] : undefined;
    if (!o) return 'Select one object first.';
    const b = worldBox(o);
    const r = (t.rotation * Math.PI) / 180, c = Math.abs(Math.cos(r)), sn = Math.abs(Math.sin(r));
    const ex = c * hx + sn * hy, ey = sn * hx + c * hy;
    if (2 * ex + 2 * margin > b.max.x - b.min.x + 1e-6 || 2 * ey + 2 * margin > b.max.y - b.min.y + 1e-6) return 'The text is larger than the top face with this margin.';
    const cx = (b.min.x + b.max.x) / 2, cy = (b.min.y + b.max.y) / 2;
    t.set({ dx: +(pos(b.min.x, b.max.x, ex, hw) - cx).toFixed(3), dy: +(pos(b.min.y, b.max.y, ey, vw) - cy).toFixed(3) });
    return null;
  }
  const anchor = t.anchor;
  if (!anchor) return 'Pick the spot on the model first.';
  const o = useSceneStore.getState().objects.find((x) => x.id === anchor.objectId);
  if (!o) return 'The picked object is gone. Pick the spot again.';
  const face = flatFaceAround(o, anchor.point, anchor.normal);
  if (face.length < 9) return 'Quick align needs a flat face. Pick a spot on a flat face.';
  const [X, Y, N] = textFrame(anchor.normal, t.rotation);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < face.length; i += 3) {
    const d: V3 = [face[i]! - anchor.point[0], face[i + 1]! - anchor.point[1], face[i + 2]! - anchor.point[2]];
    const x = dot(d, X), y = dot(d, Y);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (2 * hx + 2 * margin > x1 - x0 + 1e-6 || 2 * hy + 2 * margin > y1 - y0 + 1e-6) return 'The text is larger than this face with this margin.';
  const u = pos(x0, x1, hx, hw), w = pos(y0, y1, hy, vw);
  const p: V3 = [anchor.point[0] + X[0] * u + Y[0] * w, anchor.point[1] + X[1] * u + Y[1] * w, anchor.point[2] + X[2] * u + Y[2] * w];
  // stay exactly on the face plane
  const off = dot(N, p) - dot(N, anchor.point);
  t.set({ anchor: { ...anchor, point: [p[0] - N[0] * off, p[1] - N[1] * off, p[2] - N[2] * off], normal: N } });
  return null;
}

const GRID: Array<[VAlign, HAlign, string]> = [
  ['top', 'left', '↖'], ['top', 'center', '↑'], ['top', 'right', '↗'],
  ['middle', 'left', '←'], ['middle', 'center', '•'], ['middle', 'right', '→'],
  ['bottom', 'left', '↙'], ['bottom', 'center', '↓'], ['bottom', 'right', '↘'],
];

/** Horizontal / vertical text and the 3 × 3 quick-align grid with a margin. */
export function TextOrientAlign() {
  const t = useTextStore();
  const busy = useAppStore((s) => !!s.busy);
  const [margin, setMargin] = useState(2);
  const [msg, setMsg] = useState('');
  const vertical = Math.abs(((t.rotation % 180) + 180) % 180 - 90) < 1e-6;
  const ready = t.placement === 'top' || !!t.anchor;
  return (
    <div className="flex flex-col gap-1" data-testid="text-align">
      <FieldRow label="Direction">
        <Segmented label="Text direction" value={vertical ? 'v' : 'h'} onChange={(v) => t.set({ rotation: v === 'v' ? 90 : 0 })} options={[{ value: 'h', label: 'Horizontal' }, { value: 'v', label: 'Vertical' }]} />
      </FieldRow>
      <FieldRow label="Quick align" hint={ready ? `Snaps the text to the ${t.placement === 'top' ? 'top face' : 'picked flat face'}` : 'Pick the spot first'}>
        <div className="grid grid-cols-3 gap-0.5">
          {GRID.map(([v, h, icon]) => (
            <Button
              key={`${v}-${h}`}
              className="!h-6 !min-w-0 !px-1.5 text-xs"
              aria-label={`Align text ${v} ${h}`}
              disabled={!ready || busy}
              onClick={async () => setMsg((await quickAlign(h, v, margin).catch((e: unknown) => (e instanceof Error ? e.message : String(e)))) ?? '')}
            >
              {icon}
            </Button>
          ))}
        </div>
      </FieldRow>
      <FieldRow label="Margin" htmlFor="tx-margin">
        <NumberInput id="tx-margin" value={margin} min={0} max={500} suffix="mm" onCommit={setMargin} />
      </FieldRow>
      {msg && <p className="m-0 text-[12px] text-warn" data-testid="text-align-msg">{msg}</p>}
    </div>
  );
}
