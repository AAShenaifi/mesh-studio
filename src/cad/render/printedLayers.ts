// "Printed look" for the Render tab: layer lines like an FDM print, in every render (the view, the
// in-canvas path tracer and the final image). The Model tab draws its printed look with a custom
// shader, which the path tracer cannot run, so here the lines come from two small textures that
// both renderers understand: a normal map that tilts the light across each rounded bead, and a
// colour map that darkens the grooves and varies each layer a little.
//
// Each body gets texture coordinates measured from the print bed (v = height / layer height) and a
// horizontal tangent, so the lines stay level and evenly spaced whatever the part's shape. The
// strength follows the surface: full on walls, none on flat tops and bottoms, which print smooth.
import {
  ClampToEdgeWrapping, DataTexture, Float32BufferAttribute, LinearFilter, LinearMipmapLinearFilter, NoColorSpace,
  RepeatWrapping, RGBAFormat, SRGBColorSpace, UnsignedByteType, type BufferGeometry, type Texture,
} from 'three';

/** Texture columns from no lines (u = 0) to full lines (u = 1), and layers in one texture repeat. */
const COLS = 8;
const LAYERS = 8;
const PX = 16;
/** How far the bead tilts the light, and how dark the groove is (same as the Model tab's look). */
const TILT = 0.32;
const GROOVE = 0.2;
const JITTER = 0.05;

let cached: { normal: Texture; colour: Texture } | null = null;

const srgb = (lin: number) => (lin <= 0.0031308 ? lin * 12.92 : 1.055 * lin ** (1 / 2.4) - 0.055);

/** The shared normal and colour textures (made once; shared by every body, never disposed). */
export function layerTextures(): { normal: Texture; colour: Texture } {
  if (cached) return cached;
  const H = LAYERS * PX;
  const n = new Uint8Array(COLS * H * 4), c = new Uint8Array(COLS * H * 4);
  const jitter = Array.from({ length: LAYERS }, (_, l) => { const v = Math.sin((l + 1) * 12.9898) * 43758.5453; return v - Math.floor(v); });
  for (let y = 0; y < H; y++) {
    const layer = Math.floor(y / PX);
    const x = (((y % PX) + 0.5) / PX) * 2 - 1; // -1 at a groove, 0 mid-bead, +1 at the next groove
    const bead = 1 - x * x;
    const slope = -2 * x;
    for (let col = 0; col < COLS; col++) {
      const s = col / (COLS - 1);
      // tangent space: x along the layer, y up the wall, z out of the surface
      const ty = -slope * TILT * s, len = Math.hypot(ty, 1);
      const i = (y * COLS + col) * 4;
      n[i] = 128; n[i + 1] = Math.round(((ty / len) * 0.5 + 0.5) * 255); n[i + 2] = Math.round(((1 / len) * 0.5 + 0.5) * 255); n[i + 3] = 255;
      const f = 1 + s * ((1 - GROOVE + GROOVE * bead) * (1 + JITTER * (jitter[layer]! - 0.5)) - 1);
      const v = Math.round(srgb(Math.min(1, f)) * 255);
      c[i] = c[i + 1] = c[i + 2] = v; c[i + 3] = 255;
    }
  }
  const make = (data: Uint8Array, colour: boolean) => {
    const t = new DataTexture(data, COLS, H, RGBAFormat, UnsignedByteType);
    t.wrapS = ClampToEdgeWrapping;
    t.wrapT = RepeatWrapping;
    t.magFilter = LinearFilter;
    t.minFilter = LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = colour ? SRGBColorSpace : NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  cached = { normal: make(n, false), colour: make(c, true) };
  return cached;
}

/**
 * Texture coordinates and tangents for the layer lines on one body's geometry.
 * u = how much of a wall the surface is (0 flat … 1 vertical), v = layers above the bed / LAYERS.
 */
export function layerAttributes(normals: ArrayLike<number>, positions: ArrayLike<number>, bedZ: number, layerHeight: number) {
  const count = Math.floor(positions.length / 3);
  const uv = new Float32Array(count * 2), tangent = new Float32Array(count * 4);
  const h = Math.max(0.01, layerHeight) * LAYERS;
  for (let i = 0; i < count; i++) {
    const nx = normals[i * 3]!, ny = normals[i * 3 + 1]!, nz = normals[i * 3 + 2]!;
    const nl = Math.hypot(nx, ny, nz) || 1;
    const wall = Math.sqrt(Math.max(0, 1 - (nz / nl) ** 2));
    uv[i * 2] = (0.5 + wall * (COLS - 1)) / COLS;
    uv[i * 2 + 1] = (positions[i * 3 + 2]! - bedZ) / h;
    // horizontal direction along the surface: up × normal (any horizontal one on flat faces)
    let tx = -ny, ty = nx;
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-6) { tx = 1; ty = 0; } else { tx /= tl; ty /= tl; }
    tangent.set([tx, ty, 0, 1], i * 4);
  }
  return { uv, tangent };
}

/** Adds the layer-line attributes to a body's geometry. */
export function addLayerAttributes(g: BufferGeometry, bedZ: number, layerHeight: number) {
  const { uv, tangent } = layerAttributes(g.getAttribute('normal').array, g.getAttribute('position').array, bedZ, layerHeight);
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setAttribute('tangent', new Float32BufferAttribute(tangent, 4));
}
