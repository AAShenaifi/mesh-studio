// Render tab "Printed look" (src/cad/render/printedLayers.ts): the texture coordinates and tangents
// that place layer lines on each body. How the lines look is checked in the app.
import { layerAttributes, layerTextures } from '../../src/cad/render/printedLayers';
import { check, summary } from './harness';

// a vertical wall facing +X at heights 0 and 1, a flat top facing +Z, and a 45° slope
const normals = [1, 0, 0, 1, 0, 0, 0, 0, 1, 0, -Math.SQRT1_2, Math.SQRT1_2];
const positions = [5, 0, 10, 5, 0, 11, 0, 0, 12, 0, 0, 10.4];
const { uv, tangent } = layerAttributes(normals, positions, 10, 0.2);

const v = (i: number) => uv[i * 2 + 1]!;
check(Math.abs(v(0)) < 1e-9, 'the print bed is layer 0');
check(Math.abs((v(1) - v(0)) * 8 - 5) < 1e-6, '1 mm above the bed at 0.2 mm layers is 5 layers up');
check(uv[0]! > 0.9 && uv[0]! < 1, 'a vertical wall gets full-strength lines');
check(uv[4]! > 0 && uv[4]! < 0.1, 'a flat top gets no lines');
check(uv[6]! > uv[4]! && uv[6]! < uv[0]!, 'a 45° slope gets lines in between');
check(tangent[2] === 0 && Math.hypot(tangent[0]!, tangent[1]!) > 0.999, 'tangents are horizontal and unit length');
check(Math.abs(tangent[0]! * normals[0]! + tangent[1]! * normals[1]!) < 1e-9, 'a tangent lies along its surface');
check(Math.abs(Math.hypot(tangent[8]!, tangent[9]!) - 1) < 1e-9, 'a flat top still gets a valid tangent');
const thin = layerAttributes([1, 0, 0], [0, 0, 1], 0, 0).uv;
check(Number.isFinite(thin[1]!), 'a zero layer height does not divide by zero');

let textures = true;
try { const t = layerTextures(); textures = t.normal !== t.colour && layerTextures() === t; } catch { textures = false; }
check(textures, 'the two textures are made once and shared');

summary('render printed look');
