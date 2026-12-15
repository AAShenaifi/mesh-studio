import { initOC, check, summary } from './harness';
import * as R from 'replicad';
await initOC();
const r = R as any;

const c0 = () => r.drawCircle(10).sketchOnPlane('XY', 0);
const c1 = () => r.drawCircle(6).sketchOnPlane('XY', 20);
const vol = (s: any) => r.measureVolume(s);

// Plain two-profile loft: a frustum, capped top and bottom (4 faces: side + 2 caps + ... count stable).
const plain = c0().loftWith([c1()], { ruled: false });
const plainFaces = plain.faces.length;
check(vol(plain) > 0, `plain loft builds a solid (vol ${vol(plain).toFixed(0)})`);

// Loft the two profiles up to an apex: adds the tip cone, replaces the top cap with a point.
const toEnd = c0().loftWith([c1()], { ruled: false, endPoint: [0, 0, 32] });
check(vol(toEnd) > vol(plain), `end point tapers to an apex above (vol ${vol(toEnd).toFixed(0)} > ${vol(plain).toFixed(0)})`);
check(toEnd.faces.length !== plainFaces, `apex changes the face layout (${toEnd.faces.length} vs ${plainFaces})`);

// Both ends to points: a spindle.
const spindle = c0().loftWith([c1()], { ruled: false, startPoint: [0, 0, -12], endPoint: [0, 0, 32] });
check(vol(spindle) > vol(toEnd), `start + end points add both tips (vol ${vol(spindle).toFixed(0)})`);

// A SINGLE profile lofted to a point is a valid cone/dome (what the build allows with one sketch).
const cone = c0().loftWith([], { ruled: false, endPoint: [0, 0, 25] });
const coneVol = vol(cone);
const ideal = (Math.PI * 100 * 25) / 3; // cone r=10 h=25
check(Math.abs(coneVol - ideal) / ideal < 0.02, `one profile to a point is a cone (vol ${coneVol.toFixed(0)} ≈ ${ideal.toFixed(0)})`);

// Honest limit: closed/periodic loft is not available — loftWith ignores a `closed` flag.
const closed = c0().loftWith([c1()], { ruled: false, closed: true } as any);
check(Math.abs(vol(closed) - vol(plain)) < 1, `closed loft is unsupported: the flag is ignored (vol ${vol(closed).toFixed(0)} == plain ${vol(plain).toFixed(0)})`);

summary();
