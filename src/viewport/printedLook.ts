// "Printed look" display mode for the Model viewport: shades every object like an FDM print, with
// layer lines on the walls (each layer a rounded bead with a groove between beads), a slight
// per-layer colour variation and a matte plastic surface. Display only: the mesh is not changed.
//
// It is a few lines of fragment shader added to the objects' existing material (see SceneObjects),
// driven by shared uniforms, so switching it on or off or changing the layer height never
// recompiles a shader or touches geometry. The cost is a constant per pixel, whatever the model's
// triangle count. Lines thinner than about a pixel fade out instead of shimmering.

import type { WebGLRenderer } from 'three';

/** Shared by every object material. uPrintOn: 0/1. uPrintLines: 0 = matte only (software rendering). */
export const printedLookUniforms = {
  uPrintOn: { value: 0 },
  uPrintLines: { value: 1 },
  uLayerH: { value: 0.2 },
};

/** Roughness / metalness of the objects with the printed look on (matte PLA-like plastic). */
export const PRINTED_ROUGHNESS = 0.82;

/**
 * True when WebGL runs on the CPU (the browser's "Use graphics acceleration when available" is off,
 * or no usable GPU): SwiftShader, llvmpipe and similar. Unknown renderers count as hardware.
 */
export function isSoftwareRenderer(gl: WebGLRenderer): boolean {
  try {
    const ctx = gl.getContext();
    const ext = ctx.getExtension('WEBGL_debug_renderer_info');
    const name = String(ctx.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : ctx.RENDERER) ?? '');
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  } catch {
    return false;
  }
}

/** Fragment declarations; `vOhWorld` (world position) and `uMinZ` (object's lowest Z) come from the overhang code. */
export const PRINTED_LOOK_PARS = /* glsl */ `
uniform float uPrintOn;
uniform float uPrintLines;
uniform float uLayerH;
// Layer coordinate, the bead's height across the layer (0 at the grooves, 1 mid-layer), its slope,
// and how much of it shows here (0 on flat tops and bottoms, and where layers are under a pixel).
float plZ = 0.0, plBead = 1.0, plSlope = 0.0, plShow = 0.0;
`;

/** After `color_fragment`: work out the layer, then darken the grooves and vary each layer a little. */
export const PRINTED_LOOK_COLOR = /* glsl */ `
if (uPrintOn > 0.5 && uPrintLines > 0.5) {
  plZ = (vOhWorld.z - uMinZ) / max(uLayerH, 0.001);
  float plX = fract(plZ) * 2.0 - 1.0;
  plBead = 1.0 - plX * plX;
  plSlope = -2.0 * plX;
  vec3 plN = normalize(cross(dFdx(vOhWorld), dFdy(vOhWorld)));
  float plWall = sqrt(max(0.0, 1.0 - plN.z * plN.z));
  plShow = plWall * (1.0 - smoothstep(0.3, 0.75, fwidth(plZ)));
  float plJitter = fract(sin(floor(plZ) * 12.9898) * 43758.5453) - 0.5;
  diffuseColor.rgb *= mix(1.0, (0.8 + 0.2 * plBead) * (1.0 + 0.05 * plJitter), plShow);
}
`;

/** After `normal_fragment_maps`: tilt the normal across each bead so the light catches the ridges. */
export const PRINTED_LOOK_NORMAL = /* glsl */ `
if (plShow > 0.001) {
  vec3 plUp = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
  vec3 plT = plUp - dot(plUp, normal) * normal;
  float plLen = length(plT);
  if (plLen > 1e-4) normal = normalize(normal - (plT / plLen) * plSlope * 0.32 * plShow);
}
`;
