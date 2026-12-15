// Fast passes for the compositor editor's backdrop: a rasterised render of the current frame at
// preview size, with Z / normal / ID passes, without touching the final render settings.
import { buildRenderScene, toneMappingOf } from '../render/renderScene';
import { makeRenderer, renderSize } from '../render/renderImage';
import { renderOf } from '../store';
import type { StudioDoc } from '../types';
import type { Passes } from './engine';
import { renderPasses } from './passes';

export async function previewPasses(doc: StudioDoc, frame: number, maxW = 640): Promise<Passes> {
  const r = renderOf(doc);
  const full = renderSize(doc);
  const k = Math.min(1, maxW / full.w);
  const w = Math.max(16, Math.round(full.w * k)), h = Math.max(16, Math.round(full.h * k));
  const renderer = makeRenderer(w, h, r.transparent);
  const built = await buildRenderScene(doc, { aspect: w / h, frame, shadows: true });
  try {
    if (!built.camera) throw new Error('Add a camera first (Add ▸ Camera): the compositor works on the camera render.');
    renderer.toneMapping = toneMappingOf(r.tone);
    renderer.toneMappingExposure = r.exposure;
    renderer.render(built.scene, built.camera);
    return renderPasses(renderer, built.scene, built.camera, renderer.domElement, doc, r.transparent);
  } finally {
    built.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
