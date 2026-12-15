import { initOC, check, summary } from './harness';
import * as R from 'replicad';
await initOC();
const r = R as any;

// Guards the kernel operations that the extrude "Up To Next / Up To Body" build path relies on:
// probe the profile as a long prism, intersect it with a candidate body, and read the distance to
// the nearest planar face the prism runs into. (OpenCascade's BRepFeat "until" prism is absent from
// this kernel build, so the stop face is resolved this way instead.)

const dot = (a: number[], b: number[]) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const sub = (a: number[], b: number[]) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const n = [0, 0, 1];
const origin = [0, 0, 10];

// A long prism of a circle (r=5) rising from z=10, and two target slabs ahead at z30..40 and z50..60.
const probe = r.drawCircle(5).sketchOnPlane('XY', 10).extrude(200);
const near = r.makeBaseBox(40, 30, 10).translate([0, 0, 30]);
const far = r.makeBaseBox(40, 30, 10).translate([0, 0, 50]);

const nearestStop = (target: any): number => {
  const common = target.intersect(probe);
  let best = Infinity;
  for (const f of common.faces) {
    // Skip faces parallel to the prism axis (its sides): only faces it runs INTO are stops.
    let nz = 0; try { nz = Math.abs(dot(f.normalAt().toTuple(), n)); } catch { /* */ }
    if (nz < 1e-3) continue;
    for (const e of f.edges) for (const p of [e.startPoint.toTuple(), e.endPoint.toTuple()]) {
      const t = dot(sub(p, origin), n);
      if (t > 1e-6) best = Math.min(best, t);
    }
  }
  return best;
};

check(Math.abs(nearestStop(near) - 20) < 1e-6, `prism stops at the near slab underside (z=30, distance ${nearestStop(near).toFixed(2)} from z=10)`);
check(Math.abs(nearestStop(far) - 40) < 1e-6, `against the far slab alone the stop is z=50 (distance ${nearestStop(far).toFixed(2)})`);

// Choosing the minimum across both candidates (what "Up To Next" does) gives the nearer slab.
check(Math.min(nearestStop(near), nearestStop(far)) === 20, 'Up To Next picks the nearest body ahead');

// A target that is NOT ahead of the prism yields no forward stop (empty / behind) → the build errors.
const behind = r.makeBaseBox(40, 30, 10).translate([0, 0, -40]); // z -40..-30, below the start
const commonBehind = (() => { try { return behind.intersect(probe); } catch { return null; } })();
const behindStop = commonBehind && commonBehind.faces.length ? nearestStop(behind) : Infinity;
check(!(behindStop < Infinity), 'a body behind the sketch is not a forward stop');

summary();
