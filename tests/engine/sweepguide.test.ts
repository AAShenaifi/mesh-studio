import { initOC, check, summary } from './harness';
import * as R from 'replicad';
await initOC();

const r = R as unknown as {
  makeCircle(radius: number, center: number[], normal: number[]): unknown;
  makeLine(a: number[], b: number[]): unknown;
  assembleWire(edges: unknown[]): unknown;
  genericSweep(wire: unknown, spine: unknown, cfg: Record<string, unknown>, shell: boolean): { boundingBox: { bounds: [number[], number[]] } };
};

// An asymmetric (rectangular) profile, so a change in orientation is visible in the bounding box.
const rect = () => r.assembleWire([
  r.makeLine([-4, -1, 0], [4, -1, 0]),
  r.makeLine([4, -1, 0], [4, 1, 0]),
  r.makeLine([4, 1, 0], [-4, 1, 0]),
  r.makeLine([-4, 1, 0], [-4, -1, 0]),
]);
const straightSpine = () => r.assembleWire([r.makeLine([0, 0, 0], [0, 0, 40])]);
const span = (s: { boundingBox: { bounds: [number[], number[]] } }, ax: number) => {
  const [lo, hi] = s.boundingBox.bounds; return hi[ax]! - lo[ax]!;
};

// Plain sweep of the rectangle up a straight spine: orientation is constant, so y-span stays ≈ 2.
const plain = r.genericSweep(rect(), straightSpine(), { frenet: true, transitionMode: 'round' }, false);
const plainY = span(plain, 1);
check(Math.abs(plainY - 2) < 0.6, `plain sweep keeps the profile's orientation (y-span ${plainY.toFixed(1)} ≈ 2)`);

// Guide rail that moves from the +Y side toward the +X side, turning the profile along the way.
const guide = r.assembleWire([r.makeLine([0, 6, 0], [18, 6, 40])]);
const guided = r.genericSweep(rect(), straightSpine(), { auxiliarySpine: guide, transitionMode: 'round' }, false);
const guidedY = span(guided, 1);
check(guidedY > plainY + 1, `guide rail turns the profile along the path (y-span ${guidedY.toFixed(1)} > plain ${plainY.toFixed(1)})`);

// Each orientation option builds a valid solid.
for (const o of ['frenet', 'keep', 'orthogonal'] as const) {
  const cfg: Record<string, unknown> = { transitionMode: 'round' };
  if (o === 'orthogonal') { cfg.frenet = true; cfg.forceProfileSpineOthogonality = true; }
  else cfg.frenet = o === 'frenet';
  let ok = false;
  try { ok = span(r.genericSweep(rect(), straightSpine(), cfg, false), 0) > 0; } catch { ok = false; }
  check(ok, `orientation '${o}' builds a valid solid`);
}
summary();
