// Constraints on ellipses (and fixing a spline). Pure solver — no OpenCascade needed.
import { solveSketch } from '../../src/cad/sketch/solver';
import { splinePolyline } from '../../src/cad/sketch/regions';
import type { Constraint, SkEntity } from '../../src/cad/types';
import { check, summary } from './harness';

const E = (id: string, r: ReturnType<typeof solveSketch>) => r.entities.find((e) => e.id === id) as never;

// 1) Dimension the major & minor axes; rotation is a real DOF that must also be pinned.
{
  const ents: SkEntity[] = [
    { id: 'c', t: 'point', x: 0, y: 0 },
    { id: 'el', t: 'ellipse', c: 'c', rx: 12, ry: 7, rot: 0 },
  ];
  const dims: Constraint[] = [
    { id: 'fx', type: 'fix', refs: ['c'] },
    { id: 'kmaj', type: 'majorRadius', refs: ['el'], value: '30' },
    { id: 'kmin', type: 'minorRadius', refs: ['el'], value: '10' },
  ];
  const r = solveSketch(ents, dims, { kmaj: 30, kmin: 10 });
  const el = E('el', r) as { rx: number; ry: number };
  check(r.ok && Math.abs(el.rx - 30) < 1e-4 && Math.abs(el.ry - 10) < 1e-4, `axes driven to 30/10 (got ${el.rx.toFixed(3)}/${el.ry.toFixed(3)})`);
  check(r.dof === 1, `centre + both axes still leaves the rotation DOF (got ${r.dof})`);
  // pin the rotation (major axis horizontal) → fully defined
  const r2 = solveSketch(ents, [...dims, { id: 'hz', type: 'horizontal', refs: ['el'] }], { kmaj: 30, kmin: 10 });
  check(r2.dof === 0, `with the axis pinned horizontal the ellipse has 0 DOF (got ${r2.dof})`);
  check((r2.constrained ?? []).includes('el'), `ellipse reported fully constrained once its axis is pinned`);
}

// 1b) horizontal/vertical orient the major axis.
{
  const ents: SkEntity[] = [
    { id: 'c', t: 'point', x: 0, y: 0 },
    { id: 'el', t: 'ellipse', c: 'c', rx: 20, ry: 8, rot: 0.9 }, // starts tilted
  ];
  const r = solveSketch(ents, [{ id: 'fx', type: 'fix', refs: ['c'] }, { id: 'vt', type: 'vertical', refs: ['el'] }], {});
  const el = E('el', r) as { rot: number };
  const vertical = Math.abs(Math.cos(el.rot)) < 1e-3; // major axis points along ±Y
  check(r.ok && vertical, `vertical constraint turns the major axis to ±90° (rot=${(el.rot * 180 / Math.PI).toFixed(1)}°)`);
}

// 1c) a free ellipse's rotation does NOT drift when unrelated geometry is dragged.
{
  const ents: SkEntity[] = [
    { id: 'c', t: 'point', x: 0, y: 0 }, { id: 'el', t: 'ellipse', c: 'c', rx: 20, ry: 10, rot: 0.4 },
    { id: 'p', t: 'point', x: 50, y: 0 },
  ];
  const r = solveSketch(ents, [{ id: 'fx', type: 'fix', refs: ['c'] }], {}, { point: 'p', to: [50, 30] });
  const el = E('el', r) as { rot: number };
  check(Math.abs(el.rot - 0.4) < 1e-9, `unconstrained ellipse keeps its rotation (rot=${el.rot})`);
}

// 2) point-on-ellipse pulls a free point onto the outline.
{
  const ents: SkEntity[] = [
    { id: 'c', t: 'point', x: 0, y: 0 },
    { id: 'el', t: 'ellipse', c: 'c', rx: 20, ry: 10, rot: 0 },
    { id: 'p', t: 'point', x: 25, y: 6 },
  ];
  const cons: Constraint[] = [
    { id: 'fx', type: 'fix', refs: ['c'] },
    { id: 'hz', type: 'horizontal', refs: ['el'] }, // pin the axis so the test geometry is deterministic
    { id: 'ka', type: 'majorRadius', refs: ['el'], value: '20' },
    { id: 'kb', type: 'minorRadius', refs: ['el'], value: '10' },
    { id: 'poe', type: 'pointOnEllipse', refs: ['p', 'el'] },
  ];
  const r = solveSketch(ents, cons, { ka: 20, kb: 10 });
  const p = E('p', r) as { x: number; y: number };
  const k = Math.hypot(p.x / 20, p.y / 10); // 1 = exactly on the ellipse
  check(r.ok && Math.abs(k - 1) < 1e-3, `point pulled onto ellipse (k=${k.toFixed(4)})`);
}

// 3) equal between two ellipses: axes match.
{
  const ents: SkEntity[] = [
    { id: 'c1', t: 'point', x: 0, y: 0 }, { id: 'e1', t: 'ellipse', c: 'c1', rx: 25, ry: 12, rot: 0 },
    { id: 'c2', t: 'point', x: 60, y: 0 }, { id: 'e2', t: 'ellipse', c: 'c2', rx: 8, ry: 5, rot: 0 },
  ];
  const cons: Constraint[] = [
    { id: 'f1', type: 'fix', refs: ['c1'] }, { id: 'f2', type: 'fix', refs: ['c2'] },
    { id: 'ka', type: 'majorRadius', refs: ['e1'], value: '25' }, { id: 'kb', type: 'minorRadius', refs: ['e1'], value: '12' },
    { id: 'eq', type: 'equal', refs: ['e1', 'e2'] },
  ];
  const r = solveSketch(ents, cons, { ka: 25, kb: 12 });
  const e2 = E('e2', r) as { rx: number; ry: number };
  check(r.ok && Math.abs(e2.rx - 25) < 1e-3 && Math.abs(e2.ry - 12) < 1e-3, `equal copied axes 25/12 (got ${e2.rx.toFixed(2)}/${e2.ry.toFixed(2)})`);
}

// 4) fix locks an ellipse's axes: a majorRadius dim then conflicts / cannot move it.
{
  const ents: SkEntity[] = [
    { id: 'c', t: 'point', x: 0, y: 0 }, { id: 'el', t: 'ellipse', c: 'c', rx: 15, ry: 9, rot: 0 },
  ];
  const r = solveSketch(ents, [{ id: 'fx', type: 'fix', refs: ['el'] }], {});
  const el = E('el', r) as { rx: number; ry: number };
  check(el.rx === 15 && el.ry === 9 && r.dof === 0, `fixed ellipse keeps its axes and has 0 DOF (${el.rx}/${el.ry}, dof ${r.dof})`);
}

// 5) fixing a spline locks all its points (a drag cannot move them).
{
  const ents: SkEntity[] = [
    { id: 'a', t: 'point', x: 0, y: 0 }, { id: 'b', t: 'point', x: 10, y: 5 }, { id: 'd', t: 'point', x: 20, y: 0 },
    { id: 'sp', t: 'spline', pts: ['a', 'b', 'd'], closed: false },
  ];
  const r = solveSketch(ents, [{ id: 'fx', type: 'fix', refs: ['sp'] }], {}, { point: 'b', to: [10, 40] });
  const b = E('b', r) as { x: number; y: number };
  check(Math.abs(b.x - 10) < 1e-6 && Math.abs(b.y - 5) < 1e-6, `fixed spline: a drag cannot move its point (b at ${b.x},${b.y})`);
}

// 6) tangent: a line is driven until it just touches an ellipse.
{
  const ents: SkEntity[] = [
    { id: 'c', t: 'point', x: 0, y: 0 }, { id: 'el', t: 'ellipse', c: 'c', rx: 20, ry: 10, rot: 0 },
    // a horizontal line well above the ellipse (top is at y=10); it should drop to y=10
    { id: 'la', t: 'point', x: -30, y: 25 }, { id: 'lb', t: 'point', x: 30, y: 25 },
    { id: 'ln', t: 'line', a: 'la', b: 'lb' },
  ];
  const cons: Constraint[] = [
    { id: 'fx', type: 'fix', refs: ['c'] },
    { id: 'ka', type: 'majorRadius', refs: ['el'], value: '20' }, { id: 'kb', type: 'minorRadius', refs: ['el'], value: '10' },
    { id: 'eh', type: 'horizontal', refs: ['el'] },        // pin the ellipse axis-aligned
    { id: 'hz', type: 'horizontal', refs: ['ln'] },        // keep the line horizontal
    { id: 'tg', type: 'tangent', refs: ['ln', 'el'] },     // tangent to the ellipse
  ];
  const r = solveSketch(ents, cons, { ka: 20, kb: 10 });
  const a = E('la', r) as { y: number };
  check(r.ok && Math.abs(Math.abs(a.y) - 10) < 1e-3, `horizontal line became tangent at the ellipse top (y=${a.y.toFixed(4)}, want ±10)`);
}

// 7) point-on-spline: a point snaps onto the drawn spline curve.
{
  const ents: SkEntity[] = [
    { id: 'a', t: 'point', x: 0, y: 0 }, { id: 'b', t: 'point', x: 20, y: 20 }, { id: 'd', t: 'point', x: 40, y: 0 },
    { id: 'sp', t: 'spline', pts: ['a', 'b', 'd'], closed: false },
    { id: 'p', t: 'point', x: 20, y: 0 }, // below the arch; should rise onto the curve
  ];
  const cons: Constraint[] = [
    { id: 'fa', type: 'fix', refs: ['a'] }, { id: 'fb', type: 'fix', refs: ['b'] }, { id: 'fd', type: 'fix', refs: ['d'] },
    { id: 'ps', type: 'pointOnSpline', refs: ['p', 'sp'] },
  ];
  const r = solveSketch(ents, cons, {});
  const p = E('p', r) as { x: number; y: number };
  // distance from the solved point to the spline polyline should be ~0
  const poly = splinePolyline([[0, 0], [20, 20], [40, 0]], false);
  let d = Infinity;
  for (let i = 0; i + 1 < poly.length; i++) {
    const [ax, ay] = poly[i]!, [bx, by] = poly[i + 1]!;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9;
    let t = ((p.x - ax) * dx + (p.y - ay) * dy) / l2; t = Math.max(0, Math.min(1, t));
    d = Math.min(d, Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy)));
  }
  check(r.ok && d < 1e-2, `point sits on the spline curve (off by ${d.toFixed(4)} mm, rose to y=${p.y.toFixed(2)})`);
}

summary();
