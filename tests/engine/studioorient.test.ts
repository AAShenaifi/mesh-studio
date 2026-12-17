// "Apply best orientation" (src/studio/printOrient.ts → orientTransform): turns an object so the
// auto-orient "up" points to +Z and sets it on the plate, by changing only position and rotation.
// The new transform is checked against the exact expected world points, also with non-uniform scale.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { makePoly, toSoup, type V3 } from '../../src/studio/mesh/poly';
import { orientTransform } from '../../src/studio/printOrient';
import { check, summary } from './harness';

// A 20 mm cube centred on its origin (like the Studio's default cube primitive).
const h = 10;
const cube = makePoly(
  [-h, -h, -h, h, -h, -h, h, h, -h, -h, h, -h, -h, -h, h, h, -h, h, h, h, h, -h, h, h],
  [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
);
/** Same composition as the Studio's objectMatrix (Euler XYZ). */
const trs = (p: V3, r: V3, s: V3) => new Matrix4().compose(new Vector3(...p), new Quaternion().setFromEuler(new Euler(r[0], r[1], r[2], 'XYZ')), new Vector3(...s));
const soupOf = (p: V3, r: V3, s: V3) => toSoup(cube, trs(p, r, s).elements);
const deg = Math.PI / 180;
function bounds(soup: Float32Array) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < soup.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k]!, soup[i]!); hi[k] = Math.max(hi[k]!, soup[i]!); }
  return { lo, hi, cx: (lo[0]! + hi[0]!) / 2, cy: (lo[1]! + hi[1]!) / 2 };
}
/** World direction the object's local +Z points to. */
const localZ = (r: V3) => new Vector3(0, 0, 1).applyQuaternion(new Quaternion().setFromEuler(new Euler(r[0], r[1], r[2], 'XYZ')));

// --- A cube tilted 20° about X, asked to stand on its own bottom face ---------------------------
const pos: V3 = [5, -3, 12], rot: V3 = [20 * deg, 0, 0], scl: V3 = [1, 1, 1];
const before = soupOf(pos, rot, scl);
const b0 = bounds(before);
const up = localZ(rot);
const t = orientTransform(pos, rot, before, [up.x, up.y, up.z]);
check(t !== null, 'a tilted cube gets a new transform');
check(Math.abs(t!.turn - 20) < 1e-3, `it turns by the tilt, 20° (got ${t!.turn.toFixed(4)}°)`);
const z = localZ(t!.rotation);
check(z.distanceTo(new Vector3(0, 0, 1)) < 1e-6, 'its local +Z (the chosen up) now points to world +Z');
const after = soupOf(t!.position, t!.rotation, scl);
const b1 = bounds(after);
check(Math.abs(b1.lo[2]!) < 1e-4, `it sits on the plate: lowest point Z = 0 (got ${b1.lo[2]!.toFixed(6)})`);
check(Math.abs(b1.cx - b0.cx) < 1e-4 && Math.abs(b1.cy - b0.cy) < 1e-4, 'its bounding-box centre stays put in X and Y');
check(Math.abs(b1.hi[2]! - 20) < 1e-4, `upright, the 20 mm cube is 20 mm tall (got ${b1.hi[2]!.toFixed(4)})`);

// --- Already upright and on the plate: nothing to do ---------------------------------------------
check(orientTransform([0, 0, 10], [0, 0, 0], soupOf([0, 0, 10], [0, 0, 0], scl), [0, 0, 1]) === null, 'upright on the plate → null (no change, no undo step)');

// --- Upright but floating: only drops, rotation untouched ----------------------------------------
const fl = orientTransform([0, 0, 50], [0, 0, 0.3], soupOf([0, 0, 50], [0, 0, 0.3], scl), [0, 0, 1]);
check(fl !== null && Math.abs(fl.drop - 40) < 1e-4 && fl.turn < 0.01, `a floating upright cube only drops 40 mm (got drop ${fl?.drop.toFixed(4)}, turn ${fl?.turn.toFixed(4)})`);
check(fl!.rotation[2] === 0.3 && Math.abs(fl!.position[2] - 10) < 1e-4, 'its yaw is untouched and its centre lands at Z = 10');

// --- Lying on its side: up = +X ------------------------------------------------------------------
const side = orientTransform([0, 0, 10], [0, 0, 0], soupOf([0, 0, 10], [0, 0, 0], scl), [1, 0, 0]);
check(side !== null && Math.abs(side.turn - 90) < 1e-3, `turning +X up is a 90° turn (got ${side?.turn.toFixed(3)}°)`);
const sideSoup = soupOf(side!.position, side!.rotation, scl);
check(Math.abs(bounds(sideSoup).lo[2]!) < 1e-4, 'after a 90° turn it still sits on the plate');
check(new Vector3(1, 0, 0).applyQuaternion(new Quaternion().setFromEuler(new Euler(...side!.rotation, 'XYZ'))).distanceTo(new Vector3(0, 0, 1)) < 1e-6, 'local +X now points up');

// --- Non-uniform scale and a compound rotation: the result is exact, with no shear ------------------
const p2: V3 = [-7, 4, 30], r2: V3 = [35 * deg, -50 * deg, 110 * deg], s2: V3 = [1, 2.5, 0.4];
const w2 = soupOf(p2, r2, s2);
const up2 = new Vector3(0.3, -0.5, 0.81).normalize();
const t2 = orientTransform(p2, r2, w2, [up2.x, up2.y, up2.z])!;
const got = soupOf(t2.position, t2.rotation, s2);
// Expected: every world point turned about the old bbox centre, then dropped onto the plate.
const q = new Quaternion().setFromUnitVectors(up2, new Vector3(0, 0, 1));
const b2 = bounds(w2);
const c = new Vector3((b2.lo[0]! + b2.hi[0]!) / 2, (b2.lo[1]! + b2.hi[1]!) / 2, (b2.lo[2]! + b2.hi[2]!) / 2);
let maxErr = 0;
for (let i = 0; i < w2.length; i += 3) {
  const e = new Vector3(w2[i]!, w2[i + 1]!, w2[i + 2]!).sub(c).applyQuaternion(q).add(c);
  e.z -= t2.drop;
  maxErr = Math.max(maxErr, e.distanceTo(new Vector3(got[i]!, got[i + 1]!, got[i + 2]!)));
}
check(maxErr < 1e-3, `non-uniform scale: every point lands exactly where expected (max error ${maxErr.toExponential(2)} mm)`);
check(Math.abs(bounds(got).lo[2]!) < 1e-4, 'and the scaled object sits on the plate');

// --- Degenerate input ---------------------------------------------------------------------------
check(orientTransform([0, 0, 0], [0, 0, 0], new Float32Array(0), [0, 0, 1]) === null, 'no geometry → null');
check(orientTransform([0, 0, 10], [0, 0, 0], soupOf([0, 0, 10], [0, 0, 0], scl), [0, 0, 0]) === null, 'a zero up vector → null');

process.exit(summary());
