import { useEffect, useMemo } from 'react';
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Path, Shape, ShapeGeometry, Vector2 } from 'three';
import { splinePolyline, type Region } from '../sketch/regions';
import type { SkEntity, Vec2 } from '../types';
import { toWorld, type Frame3 } from './frames';

export interface EntityStyle {
  color: string;
  construction: string;
  selected: string;
  hover: string;
}

const TAU = Math.PI * 2;

/** Polyline points (2D) of a curve entity. */
export function curvePoints(e: SkEntity, pts: Map<string, { x: number; y: number }>): Vec2[] {
  if (e.t === 'line') {
    const a = pts.get(e.a), b = pts.get(e.b);
    return a && b ? [[a.x, a.y], [b.x, b.y]] : [];
  }
  if (e.t === 'circle') {
    const c = pts.get(e.c);
    if (!c) return [];
    const n = 96;
    return Array.from({ length: n + 1 }, (_, i) => [c.x + e.r * Math.cos((i / n) * TAU), c.y + e.r * Math.sin((i / n) * TAU)] as Vec2);
  }
  if (e.t === 'arc') {
    const c = pts.get(e.c), a = pts.get(e.a), b = pts.get(e.b);
    if (!c || !a || !b) return [];
    const r = Math.hypot(a.x - c.x, a.y - c.y);
    const t0 = Math.atan2(a.y - c.y, a.x - c.x);
    let sw = Math.atan2(b.y - c.y, b.x - c.x) - t0;
    while (sw <= 1e-9) sw += TAU;
    const n = Math.max(8, Math.round((sw / TAU) * 96));
    return Array.from({ length: n + 1 }, (_, i) => [c.x + r * Math.cos(t0 + (sw * i) / n), c.y + r * Math.sin(t0 + (sw * i) / n)] as Vec2);
  }
  if (e.t === 'ellipse') {
    const c = pts.get(e.c);
    if (!c) return [];
    const cs = Math.cos(e.rot), sn = Math.sin(e.rot), n = 96;
    return Array.from({ length: n + 1 }, (_, i) => {
      const th = (i / n) * TAU, x = e.rx * Math.cos(th), y = e.ry * Math.sin(th);
      return [c.x + x * cs - y * sn, c.y + x * sn + y * cs] as Vec2;
    });
  }
  if (e.t === 'spline') {
    const ctrl = e.pts.map((id) => pts.get(id)).filter((p): p is { x: number; y: number } => !!p).map((p): Vec2 => [p.x, p.y]);
    if (ctrl.length < 2) return [];
    return splinePolyline(ctrl, !!e.closed);
  }
  return [];
}

/** Sketch curves and points drawn on their plane. */
export function SketchLines({ frame, entities, colorOf, pointColorOf, pointSize = 7, lift = 0.02 }: { frame: Frame3; entities: SkEntity[]; colorOf: (e: SkEntity) => string | null; pointColorOf?: (e: SkEntity) => string | null; pointSize?: number; lift?: number }) {
  const geo = useMemo(() => {
    const pts = new Map(entities.filter((e) => e.t === 'point').map((e) => [e.id, e as { x: number; y: number }]));
    const pos: number[] = [], col: number[] = [];
    const ppos: number[] = [], pcol: number[] = [];
    const off: [number, number, number] = [frame.normal[0] * lift, frame.normal[1] * lift, frame.normal[2] * lift];
    const hex = (h: string) => {
      const n = parseInt(h.slice(1), 16);
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    };
    for (const e of entities) {
      if (e.t === 'point') {
        const c = pointColorOf?.(e);
        if (!c) continue;
        const w = toWorld(frame, [e.x, e.y]);
        ppos.push(w[0] + off[0], w[1] + off[1], w[2] + off[2]);
        pcol.push(...hex(c));
        continue;
      }
      const c = colorOf(e);
      if (!c) continue;
      const poly = curvePoints(e, pts);
      const rgb = hex(c);
      for (let i = 0; i + 1 < poly.length; i++) {
        // construction geometry is drawn dashed (every other piece)
        if ((e as { construction?: boolean }).construction && e.t === 'line') {
          const a = poly[0]!, b = poly[1]!;
          const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const n = Math.max(2, Math.round(L / 2));
          for (let k = 0; k < n; k += 2) {
            const p = toWorld(frame, [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
            const q = toWorld(frame, [a[0] + ((b[0] - a[0]) * Math.min(n, k + 1)) / n, a[1] + ((b[1] - a[1]) * Math.min(n, k + 1)) / n]);
            pos.push(p[0] + off[0], p[1] + off[1], p[2] + off[2], q[0] + off[0], q[1] + off[1], q[2] + off[2]);
            col.push(...rgb, ...rgb);
          }
          break;
        }
        if ((e as { construction?: boolean }).construction && i % 2 === 1) continue;
        const p = toWorld(frame, poly[i]!), q = toWorld(frame, poly[i + 1]!);
        pos.push(p[0] + off[0], p[1] + off[1], p[2] + off[2], q[0] + off[0], q[1] + off[1], q[2] + off[2]);
        col.push(...rgb, ...rgb);
      }
    }
    const lines = new BufferGeometry();
    lines.setAttribute('position', new Float32BufferAttribute(pos, 3));
    lines.setAttribute('color', new Float32BufferAttribute(col, 3));
    const points = new BufferGeometry();
    points.setAttribute('position', new Float32BufferAttribute(ppos, 3));
    points.setAttribute('color', new Float32BufferAttribute(pcol, 3));
    return { lines, points };
  }, [frame, entities, colorOf, pointColorOf, lift]);
  useEffect(() => () => { geo.lines.dispose(); geo.points.dispose(); }, [geo]);
  return (
    <group>
      <lineSegments geometry={geo.lines} raycast={() => {}} renderOrder={5}>
        <lineBasicMaterial vertexColors depthTest={false} transparent />
      </lineSegments>
      <points geometry={geo.points} raycast={() => {}} renderOrder={6}>
        <pointsMaterial vertexColors size={pointSize} sizeAttenuation={false} depthTest={false} transparent />
      </points>
    </group>
  );
}

/** Closed regions filled on their plane (selected ones brighter). */
export function RegionFill({ frame, regions, on, color = '#9a6bba', opacity = 0.18, onColor = '#9a6bba', onOpacity = 0.45 }: { frame: Frame3; regions: Region[]; on?: Set<number>; color?: string; opacity?: number; onColor?: string; onOpacity?: number }) {
  const geos = useMemo(
    () =>
      regions.map((r) => {
        const s = new Shape(r.outer.poly.map((p) => new Vector2(p[0], p[1])));
        for (const h of r.holes) s.holes.push(new Path(h.poly.map((p) => new Vector2(p[0], p[1]))));
        return new ShapeGeometry(s);
      }),
    [regions],
  );
  useEffect(() => () => geos.forEach((g) => g.dispose()), [geos]);
  const m = useMemo(() => {
    // local (x, y) → world via the frame basis
    const { origin: o, xDir: x, yDir: y, normal: n } = frame;
    return [x[0], y[0], n[0], o[0], x[1], y[1], n[1], o[1], x[2], y[2], n[2], o[2], 0, 0, 0, 1] as const;
  }, [frame]);
  return (
    <group matrixAutoUpdate={false} matrix={undefined} ref={(g) => { if (g) { g.matrix.set(...m); g.matrixWorldNeedsUpdate = true; } }}>
      {geos.map((g, i) => (
        <mesh key={i} geometry={g} raycast={() => {}} renderOrder={2}>
          <meshBasicMaterial color={on?.has(i) ? onColor : color} transparent opacity={on?.has(i) ? onOpacity : opacity} side={DoubleSide} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}
