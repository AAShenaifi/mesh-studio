// Test / power-user hooks for the model placement tools (window.__meshStudio.modeltools()).
export { placeByPoints, applyPlaceByPoints, usePlaceStore, faceToward, roundPositions, snapPick } from './placeTools';
export { packFootprints, arrangeByFootprint, useArrangeStore, rasterFootprint } from '../meshTools/footprint';
export { fillBed, stack3D, slicerBed } from '../meshTools/nest';
export { scaleBy, anchorPoint } from '../tools/transformOps';
export { useScaleAnchor } from '../tools/ResizePanel';
export { useRotateGuide, twistAngle } from '../../viewport/rotateGuide';
export { quickAlign, flatFaceAround, textFrame } from '../tools/textAlign';
export { runCut } from '../cut/CutPanel';
export { profilePoints } from '../../geometry/cutProfile';
export { placeViewport } from './PlacePanels';
import { kernel, kernelMesh } from '../../geometry/kernel';
import { useSceneStore } from '../../store/useSceneStore';

/** Runs the shaped/local cut kernel on an object without changing the scene; returns volumes and the halves' overlap. */
export async function shapedCutRaw(id: string, args: Record<string, unknown>) {
  const s = useSceneStore.getState();
  const o = s.objects.find((x) => x.id === id);
  if (!o) throw new Error('no such object');
  const r = await kernel<{ volumes: number[]; overlap: number; genus: number[]; probe: { lift: number; slide: number } | null }>('cutShaped', { mesh: kernelMesh(o), gap: 0, region: null, paletteSize: s.palette.length, ...args });
  return { volumes: r.volumes, overlap: r.overlap, genus: r.genus, probe: r.probe };
}
