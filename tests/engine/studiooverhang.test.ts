// Overhang-face detection (src/studio/printOverhang.ts): the faces a support pass would cover, in the
// object's world orientation. Pure math on a triangle soup — no worker, no three beyond Matrix4.
import { Matrix4 } from 'three';
import { primitive } from '../../src/studio/mesh/primitives';
import { overhangFaces } from '../../src/studio/printOverhang';
import { check, summary } from './harness';

// A cube sitting flat: its base is on the plate (excluded), every other face points up or sideways.
const cube = primitive('cube');
const flat = overhangFaces(cube, undefined, 45);
check(flat.count === 0, `flat cube needs no supports (got ${flat.count})`);
check(flat.positions.length === 0, `flat cube overlay is empty (got ${flat.positions.length} floats)`);

// Tilt it 20° about X: the former base is now a ~20°-from-horizontal down-facing face, lifted off the
// plate, so it needs support at a 45° threshold.
const tilt = new Matrix4().makeRotationX((20 * Math.PI) / 180).elements;
const tilted = overhangFaces(cube, tilt, 45);
check(tilted.count > 0, `tilted cube flags overhang faces at 45° (got ${tilted.count})`);
check(tilted.positions.length === tilted.count * 9, `overlay carries every overhang triangle (${tilted.positions.length} floats for ${tilted.count} tris)`);

// Raise the threshold so even a gentle tilt is "steep enough": a 20° tilt is no longer an overhang at 10°.
const strict = overhangFaces(cube, tilt, 10);
check(strict.count === 0, `20° tilt is not an overhang under a 10° threshold (got ${strict.count})`);

process.exit(summary());
