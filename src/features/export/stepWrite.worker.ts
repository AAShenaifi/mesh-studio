// Builds a STEP file off the main thread (finding round surfaces in a big mesh takes a few seconds).
import { lastStepStats, stepFile } from './moreWriters';
import type { ExportPart } from './writers';
import type { Unit } from '../../settings/units';

interface Req { id: number; parts: ExportPart[]; palette: string[]; unit: Unit; fileName: string; curved: boolean }

self.onmessage = (e: MessageEvent<Req>) => {
  const { id, parts, palette, unit, fileName, curved } = e.data;
  try {
    const text = stepFile(parts, palette, unit, fileName, curved);
    (self as unknown as Worker).postMessage({ id, text, stats: lastStepStats.parts });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
