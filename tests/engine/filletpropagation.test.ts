import { initOC, check, summary } from './harness';
import * as R from 'replicad';
await initOC();
const r = R as any;

// Guards the modelling behaviour that OpenCascade already provides natively: picking ONE edge of a
// tangent-continuous chain and filleting/chamfering it propagates the round along the whole chain,
// the way SolidWorks/Onshape/Fusion do by default. No Mesh Studio code implements this — the kernel
// does — so this test just pins it down against kernel changes.
//
// Setup: a box with its four vertical corners rounded. The top face is then bounded by a smooth loop
// of 8 edges (4 straight + 4 quarter-circle arcs), every junction tangent (G1).

const mkRounded = () => r.makeBaseBox(40, 30, 20).fillet(5, (e: any) => e.inDirection('Z'));
const base = mkRounded().faces.length; // box + 4 corner fillets = 10 faces
const faces = (s: any) => s.faces.length;
const frontTopEdge = (f: any) => f.containsPoint([0, -15, 20]); // one straight edge of the top loop

check(base === 10, `rounded box has ${base} faces`);

// Filleting that single edge rounds the whole 8-edge top loop (base + 8 fillet faces).
const fil = mkRounded().fillet(2, frontTopEdge);
check(faces(fil) === base + 8, `fillet of one top edge propagates to the whole tangent loop (${faces(fil)} === ${base + 8} faces)`);

// Chamfering a single edge propagates the same way.
const cha = mkRounded().chamfer(2, frontTopEdge);
check(faces(cha) === base + 8, `chamfer of one top edge propagates to the whole tangent loop (${faces(cha)} === ${base + 8} faces)`);

// Honest limit: because the kernel always propagates across tangent joins, there is no supported way
// here to round ONLY the single picked edge of such a chain — the round cannot be confined to it.
summary();
