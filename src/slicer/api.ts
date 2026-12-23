// Test / power-user hooks for the slicer (window.__meshStudio.slicer()).
export { useSlicerStore } from './store';
export { runSlice, configFromStore, openGcodeFile } from './slice';
export { buildJob, makeStack, plateMeshes } from './job';
export { importProfile } from './profileImport';
export { loadCuraLibrary } from './data/curaLibrary';
export { PRINTERS } from './data/printers';
export { MATERIALS } from './data/materials';
export { summarize } from './slice';
export * as passes from './gcode/passes';
export * as layerProfile from './extras/layerProfile';
export { paintWhere, paintOverhangs, clearPaint, paintOf } from './extras/paintOps';
export { parseGcode } from './gcode/parse';
export { surfaceProbe } from './extras/probe';
export { useConnections } from './printers/connections';
export { useSpools, jobUsage } from './spools';
export { computeThermal, applyThermal } from './gcode/thermal';
export { rangePass, layerHeights } from './gcode/ranges';
export { backupPass } from './gcode/backup';
export { nonPlanarPass, warpSurfacePass } from './gcode/nonplanar';
export { fuzzyPaintPass, toGcodeFrame, crossSegments } from './gcode/paintPasses';
export { customGcodePass, MACROS } from './gcode/customGcode';
export { makeWarpField, warpSoupXY } from './extras/warp';
export { topSurface } from './extras/probe';
export * as sequential from './extras/sequential';
export { plateSequence, sequenceObjects, heightRanges } from './slice';
export { interlockBoxes } from './extras/interlockGrid';
export { fetchStatus, cameraOf, layerOffsets, layerAt } from './printers/monitor';
export { deductSpools, finalGcode } from './exportGcode';
import { kernel } from '../geometry/kernel';
/** Beam interlocking of two soups in the geometry worker (test hook). */
export const interlockMeshes = (a: Float32Array, b: Float32Array, o: Record<string, number>) => kernel<{ a: Float32Array; b: Float32Array; flipped: number; zone: number; boxes: number; volumeA?: number; volumeB?: number }>('interlockBeams', { a: a.slice(), b: b.slice(), ...o });
import { createObject } from '../scene/create';
import { useSceneStore } from '../store/useSceneStore';
/** Adds a world-space triangle soup as an object at its place (tests). Returns the id. */
export function addSoup(name: string, positions: number[] | Float32Array, color = 0): string {
  const p = Float32Array.from(positions);
  const o = createObject(name, p, new Uint16Array(p.length / 9).fill(color), { kind: 'primitive' } as never, 'keep');
  useSceneStore.getState().addObjects(`Add ${name}`, [o]);
  return o.id;
}
export { finishW50 } from '../w50/finish';
export { setW50Mode, w50Mode } from '../w50/modes';
export { addCalibration, applyCalibration, calParts, calValues, calProblem, currentValues } from './calibration';
export { plateText, readPlateText, applyPlateText } from './plateText';
export { estimateFlush, flushLength, towerVolumes } from './flush';
export * as plateCmd from './plateCommands';
export * as brimEars from './brimEars';
