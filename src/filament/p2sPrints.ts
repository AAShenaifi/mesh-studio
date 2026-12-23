// Prints the P2S reports that are not on a spool yet (started from Bambu Studio, the printer's screen or
// its SD card). The printer gives the job name, the result and how far it got, but no filament weight.
import { usageFile, type UsageEntry } from '../slicer/spools';

/** One entry of /bambu-phone/status "history" (bambu_phone.py, times in ms). */
export interface P2SPrint { job: string; result: string; percent: number | null; ended: number; started: number | null }

export const printRef = (p: P2SPrint) => `p2s:${p.ended}`;

const plain = (s: string) => s.toLowerCase().replace(/(\.gcode)?(\.3mf)?$/, '').replace(/[^\p{L}\p{N}]+/gu, '');
const MINUTE = 60e3, DAY = 24 * 3600e3;

/** True when this app logged the print itself while sending it (same job, or sent just before it started). */
function sentByApp(p: P2SPrint, log: UsageEntry[]): boolean {
  const from = p.started ?? p.ended - DAY;
  return log.some((e) => e.via?.startsWith('sent to') && e.at <= p.ended && e.at >= from - 30 * MINUTE
    && (plain(usageFile(e)) === plain(p.job) || (p.started !== null && Math.abs(e.at - p.started) < 5 * MINUTE)));
}

/** The printer's prints that still need logging. */
export const unlogged = (prints: P2SPrint[], log: UsageEntry[], dismissed: string[]) =>
  prints.filter((p) => (p.percent ?? 0) > 0 && !dismissed.includes(printRef(p)) && !log.some((e) => e.ref === printRef(p)) && !sentByApp(p, log));

/** Grams from an earlier log of the same file, scaled by how far this print got (null: never logged). */
export function guessGrams(p: P2SPrint, log: UsageEntry[]): number | null {
  // entries with a ref came from the printer and may have stopped early
  const same = [...log].reverse().find((e) => !e.ref && plain(usageFile(e)) === plain(p.job));
  return same ? +((same.grams * Math.min(100, p.percent ?? 100)) / 100).toFixed(1) : null;
}

export async function fetchP2SPrints(): Promise<P2SPrint[]> {
  const res = await fetch('/bambu-phone/status', { cache: 'no-store' });
  if (!res.ok) return [];
  const j = (await res.json()) as { history?: P2SPrint[] };
  return Array.isArray(j.history) ? j.history : [];
}
