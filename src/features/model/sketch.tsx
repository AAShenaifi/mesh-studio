// Sketch and extrude: a 2D shape with typed dimensions, extruded into a new object, or cut into / added onto
// the top of the selected object (pocket / boss).
import { create } from 'zustand';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { kernel, kernelMesh } from '../../geometry/kernel';
import type { KernelMesh } from '../../geometry/protocol';
import { worldBox } from '../../scene/geometry';
import { createObject } from '../../scene/create';
import { Button, FieldRow, NumberInput, Segmented } from '../../ui/primitives';
import { app, paletteSize, replaceMesh } from './shared';

export type SketchShape = 'rect' | 'circle' | 'polygon' | 'slot' | 'ring' | 'points';
type Op = 'new' | 'pocket' | 'boss';
type P = [number, number];

interface SketchState {
  shape: SketchShape;
  width: number;
  height: number;
  radius: number;
  diameter: number;
  inner: number;
  sides: number;
  points: string;
  depth: number;
  op: Op;
  dx: number;
  dy: number;
  angle: number;
  set: (p: Partial<Omit<SketchState, 'set'>>) => void;
}

export const useSketchStore = create<SketchState>()((set) => ({
  shape: 'rect', width: 40, height: 20, radius: 3, diameter: 20, inner: 10, sides: 6, points: '0,0\n30,0\n30,10\n10,25\n0,25', depth: 5, op: 'new', dx: 0, dy: 0, angle: 0,
  set: (p) => set(p),
}));

const arc = (cx: number, cy: number, r: number, a0: number, a1: number, n: number): P[] =>
  Array.from({ length: n + 1 }, (_, i) => { const a = a0 + ((a1 - a0) * i) / n; return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as P; });

/** Closed outlines (outer first, holes after) for the current sketch, in mm, centred on the origin. */
export function sketchContours(s: Omit<SketchState, 'set'>): P[][] {
  const seg = 64;
  let out: P[][];
  switch (s.shape) {
    case 'rect': {
      const w = s.width / 2, h = s.height / 2, r = Math.max(0, Math.min(s.radius, w - 1e-3, h - 1e-3));
      if (r <= 0) out = [[[-w, -h], [w, -h], [w, h], [-w, h]]];
      else {
        const q = 16;
        out = [[...arc(w - r, -h + r, r, -Math.PI / 2, 0, q), ...arc(w - r, h - r, r, 0, Math.PI / 2, q), ...arc(-w + r, h - r, r, Math.PI / 2, Math.PI, q), ...arc(-w + r, -h + r, r, Math.PI, 1.5 * Math.PI, q)]];
      }
      break;
    }
    case 'circle':
      out = [arc(0, 0, s.diameter / 2, 0, 2 * Math.PI, seg).slice(0, -1)];
      break;
    case 'polygon':
      out = [arc(0, 0, s.diameter / 2, Math.PI / 2, Math.PI / 2 + 2 * Math.PI, Math.max(3, Math.round(s.sides))).slice(0, -1)];
      break;
    case 'slot': {
      const r = s.height / 2, l = Math.max(0, s.width / 2 - r);
      out = [[...arc(l, 0, r, -Math.PI / 2, Math.PI / 2, 32), ...arc(-l, 0, r, Math.PI / 2, 1.5 * Math.PI, 32)]];
      break;
    }
    case 'ring':
      out = [arc(0, 0, s.diameter / 2, 0, 2 * Math.PI, seg).slice(0, -1), arc(0, 0, Math.min(s.inner, s.diameter - 0.1) / 2, 0, 2 * Math.PI, seg).slice(0, -1)];
      break;
    case 'points': {
      const pts = s.points.split(/[\n;]+/).map((l) => l.split(/[,\s]+/).filter(Boolean).map(Number)).filter((v) => v.length >= 2 && v.every(Number.isFinite)).map((v) => [v[0]!, v[1]!] as P);
      out = [pts];
      break;
    }
  }
  if (s.angle) {
    const c = Math.cos((s.angle * Math.PI) / 180), sn = Math.sin((s.angle * Math.PI) / 180);
    out = out.map((poly) => poly.map(([x, y]) => [x * c - y * sn, x * sn + y * c] as P));
  }
  return out;
}

export async function runSketch() {
  const st = useSketchStore.getState();
  const contours = sketchContours(st);
  if (contours[0]!.length < 3) {
    app().setNotice('Enter at least three points (one “x, y” per line).');
    return;
  }
  const scene = useSceneStore.getState();
  const target = st.op === 'new' ? undefined : selectedObjects(scene)[0];
  if (st.op !== 'new' && !target) {
    app().setNotice('Select the object to cut the pocket into / add the boss onto.');
    return;
  }
  const name = { rect: 'Rectangle', circle: 'Circle', polygon: `${Math.round(st.sides)}-gon`, slot: 'Slot', ring: 'Ring', points: 'Profile' }[st.shape];
  const res = await app().run('Sketch', async () => {
    const shape = await kernel<{ mesh: KernelMesh; area: number }>('extrude2d', {
      regions: [{ contours, fillRule: 'EvenOdd' }], depth: st.op === 'pocket' ? st.depth + 0.02 : st.depth + (st.op === 'boss' ? 0.02 : 0), scale: 1, flipY: false, color: 0, minArea: 0,
    });
    if (!target) return { shape, out: null as KernelMesh | null };
    // place the extrusion on the target's top face centre (+ offset): a pocket reaches down `depth`, a boss rises `depth`
    const b = worldBox(target);
    const cx = (b.min.x + b.max.x) / 2 + st.dx, cy = (b.min.y + b.max.y) / 2 + st.dy;
    const z0 = st.op === 'pocket' ? b.max.z - st.depth : b.max.z - 0.02;
    const p = shape.mesh.positions;
    for (let i = 0; i < p.length; i += 3) { p[i] = p[i]! + cx; p[i + 1] = p[i + 1]! + cy; p[i + 2] = p[i + 2]! + z0; }
    shape.mesh.faceColors.fill(target.faceColors[0] ?? 0);
    const out = await kernel<{ mesh: KernelMesh }>('boolean', { meshes: [kernelMesh(target), shape.mesh], op: st.op === 'pocket' ? 'subtract' : 'union', paletteSize: paletteSize() });
    return { shape, out: out.mesh };
  });
  if (!res) return;
  if (target && res.out) {
    replaceMesh(target, res.out, `${st.op === 'pocket' ? 'Pocket' : 'Boss'} ${name} on ${target.name}`);
    app().setReady(`${st.op === 'pocket' ? 'Cut' : 'Added'} a ${name.toLowerCase()} ${st.depth} mm ${st.op === 'pocket' ? 'deep into' : 'high on'} ${target.name} (${res.shape.area.toFixed(1)} mm²)`);
  } else {
    const o = createObject(name, res.shape.mesh.positions, res.shape.mesh.faceColors, { kind: 'primitive' }, 'beside');
    useSceneStore.getState().addObjects(`Sketch ${name}`, [o]);
    app().setReady(`${name}: ${res.shape.area.toFixed(1)} mm² × ${st.depth} mm`);
  }
}

const SHAPES: Array<{ value: SketchShape; label: string }> = [
  { value: 'rect', label: 'Rectangle' }, { value: 'circle', label: 'Circle' }, { value: 'polygon', label: 'Polygon' },
  { value: 'slot', label: 'Slot' }, { value: 'ring', label: 'Ring' }, { value: 'points', label: 'Points' },
];

export function SketchPanel() {
  const s = useSketchStore();
  const busy = useAppStore((x) => !!x.busy);
  const hasSel = useSceneStore((x) => x.selectedIds.length === 1);
  const num = (id: string, label: string, key: 'width' | 'height' | 'radius' | 'diameter' | 'inner' | 'sides' | 'depth' | 'dx' | 'dy' | 'angle', min: number, max: number, suffix = 'mm', hint?: string) => (
    <FieldRow label={label} htmlFor={id} hint={hint}>
      <NumberInput id={id} value={s[key]} min={min} max={max} suffix={suffix} integer={key === 'sides'} onCommit={(v) => s.set({ [key]: v })} />
    </FieldRow>
  );
  return (
    <div className="flex flex-col gap-1.5" data-testid="sketch-panel">
      <label className="flex items-center justify-between gap-2 text-[13px]">
        <span>Shape</span>
        <select id="sketch-shape" value={s.shape} onChange={(e) => s.set({ shape: e.target.value as SketchShape })} className="rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px]">
          {SHAPES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        </select>
      </label>
      {(s.shape === 'rect' || s.shape === 'slot') && num('sketch-w', s.shape === 'slot' ? 'Length' : 'Width', 'width', 0.1, 5000)}
      {(s.shape === 'rect' || s.shape === 'slot') && num('sketch-h', s.shape === 'slot' ? 'Width' : 'Height', 'height', 0.1, 5000)}
      {s.shape === 'rect' && num('sketch-r', 'Corner radius', 'radius', 0, 1000)}
      {(s.shape === 'circle' || s.shape === 'polygon' || s.shape === 'ring') && num('sketch-d', s.shape === 'polygon' ? 'Across corners' : 'Diameter', 'diameter', 0.1, 5000)}
      {s.shape === 'ring' && num('sketch-in', 'Inner diameter', 'inner', 0.1, 5000)}
      {s.shape === 'polygon' && num('sketch-n', 'Sides', 'sides', 3, 200, '')}
      {s.shape === 'points' && (
        <label className="flex flex-col gap-1 text-[13px]">
          <span>Points (x, y per line, mm)</span>
          <textarea id="sketch-points" rows={5} value={s.points} onChange={(e) => s.set({ points: e.target.value })} className="rounded-ui-sm border border-line bg-surface-2 px-2 py-1 font-mono text-[12.5px]" />
        </label>
      )}
      {num('sketch-angle', 'Turn', 'angle', -360, 360, '°')}
      {num('sketch-depth', 'Extrude', 'depth', 0.05, 5000)}
      <FieldRow label="Result">
        <Segmented label="Sketch result" value={s.op} onChange={(v) => s.set({ op: v })} options={[{ value: 'new', label: 'New object' }, { value: 'pocket', label: 'Pocket' }, { value: 'boss', label: 'Boss' }]} />
      </FieldRow>
      {s.op !== 'new' && num('sketch-dx', 'Offset X from top centre', 'dx', -5000, 5000)}
      {s.op !== 'new' && num('sketch-dy', 'Offset Y from top centre', 'dy', -5000, 5000)}
      <Button variant="primary" disabled={busy || (s.op !== 'new' && !hasSel)} onClick={() => void runSketch()}>
        {s.op === 'new' ? 'Extrude new object' : s.op === 'pocket' ? 'Cut pocket into selected' : 'Add boss on selected'}
      </Button>
      {s.op !== 'new' && <p className="m-0 text-xs text-muted">Placed on the top face of the selected object, at its centre plus the offset.</p>}
    </div>
  );
}
