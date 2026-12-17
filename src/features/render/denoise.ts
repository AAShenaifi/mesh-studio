// Denoising for finished path-traced images (CAD Render and Studio F12). A path tracer averages random
// light paths per pixel; with a few hundred samples every pixel keeps some random error, which shows as
// grain. This runs an edge-preserving blur (three-gpu-pathtracer's DenoiseMaterial, "smart denoise")
// once over the finished, tone-mapped picture on the renderer's canvas: neighbouring pixels of a similar
// colour are averaged, while edges, where the colour jumps, are kept.
import { CanvasTexture, LinearSRGBColorSpace, NearestFilter, NoColorSpace, NoToneMapping, type WebGLRenderer } from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { DenoiseMaterial } from 'three-gpu-pathtracer';

/**
 * How strongly to smooth for a sample count. Grain falls with the square root of the samples, so the
 * colour threshold (how different a neighbour may be and still count as "the same surface") follows it.
 * The small radius keeps edges: measured against a 1024-sample reference, a 64-sample image lost about
 * 60 % of its grain on flat areas while edges stayed within 4 % of the raw image.
 */
export function denoiseParams(samples: number) {
  const spp = Math.max(1, samples);
  return { sigma: 1.5, kSigma: 2, threshold: Math.min(0.12, Math.max(0.03, 0.4 / Math.sqrt(spp))) };
}

/** Smooths the grain of the finished frame on `renderer`'s canvas, in place. */
export function denoiseCanvas(renderer: WebGLRenderer, samples: number) {
  const canvas = renderer.domElement;
  // the picture as it is now (tone mapped, sRGB): denoising in display space makes the threshold match
  // what the eye sees, in dark and bright areas alike
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  copy.getContext('2d')!.drawImage(canvas, 0, 0);
  const tex = new CanvasTexture(copy);
  tex.colorSpace = NoColorSpace;
  tex.minFilter = tex.magFilter = NearestFilter;
  tex.generateMipmaps = false;
  const p = denoiseParams(samples);
  const mat = new DenoiseMaterial();
  mat.uniforms.map!.value = tex;
  mat.uniforms.sigma!.value = p.sigma;
  mat.uniforms.kSigma!.value = p.kSigma;
  mat.uniforms.threshold!.value = p.threshold;
  // the copy is already tone mapped and sRGB; the shader returns premultiplied colour
  mat.toneMapped = false;
  mat.premultipliedAlpha = false;
  const quad = new FullScreenQuad(mat);
  const prev = { target: renderer.getRenderTarget(), space: renderer.outputColorSpace, tone: renderer.toneMapping, clear: renderer.autoClear };
  try {
    renderer.setRenderTarget(null);
    renderer.outputColorSpace = LinearSRGBColorSpace;
    renderer.toneMapping = NoToneMapping;
    // the quad covers every pixel without blending, so nothing needs clearing
    renderer.autoClear = false;
    quad.render(renderer);
  } finally {
    renderer.setRenderTarget(prev.target);
    renderer.outputColorSpace = prev.space;
    renderer.toneMapping = prev.tone;
    renderer.autoClear = prev.clear;
    quad.dispose();
    mat.dispose();
    tex.dispose();
  }
}

/**
 * Light passes allowed through glass for a bounce count. Never below the library's default (10): the
 * path tracer sizes its table of random samples from bounces + this + 5, and some sizes (15 and 18 were
 * measured: 4 + 6 for CAD Standard, 5 + 5 for Studio's default) give structured, maze-like grain about
 * 2.5x stronger than the default size, in scenes with no glass at all.
 */
export function transmissiveBouncesFor(bounces: number) {
  return Math.max(10, bounces);
}

/**
 * The line shown when a render stopped at its time limit before reaching the samples asked for. For an
 * animation, `frames` says how many frames of how many were cut short (`reached` is the lowest count).
 */
export function stoppedEarlyNote(reached: number, asked: number, minutes: number, frames?: { early: number; total: number }) {
  const fix = 'Render smaller, or ask for fewer samples, to reach every sample.';
  if (frames) return `${frames.early} of ${frames.total} frames stopped at the ${minutes}-minute limit, one after only ${Math.floor(reached)} of ${asked} samples, so they are grainier than the setting asks for. ${fix}`;
  return `Stopped at the ${minutes}-minute limit after ${Math.floor(reached)} of ${asked} samples, so this image is grainier than the setting asks for. ${fix}`;
}
