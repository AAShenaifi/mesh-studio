// G-code / SVG / DXF output of the CAM job.
import { saveBlob, safeName } from '../features/export/writers';
import { jobTime, loopsToDxf, loopsToSvg, postProcess } from './engine/post';
import { machine, useCam } from './store';
import { checkJob, type CheckItem } from './check';

/** G-code for the given operations (all enabled ones when omitted), in document order. */
export function gcodeFor(opIds?: string[], machineId?: string): string {
  const s = useCam.getState();
  if (!s.stock) throw new Error('Generate toolpaths first.');
  const m = (machineId && s.doc.machines.find((x) => x.id === machineId)) || machine();
  const ops = s.doc.ops.filter((o) => o.enabled && (!opIds || opIds.includes(o.id)));
  const name = opIds?.length === 1 ? `${s.part?.name ?? 'job'} ${ops[0]?.name ?? ''}` : s.part?.name ?? 'job';
  return postProcess({ doc: s.doc, machine: m, stock: s.stock, ops, results: s.results, name });
}

/** Everything that could go wrong with the program, before it is saved. */
export function jobCheck(opIds?: string[]): CheckItem[] {
  const s = useCam.getState();
  if (!s.stock || !s.part) return [{ level: 'error', text: 'Generate toolpaths first.' }];
  if (s.computing || s.doneRev !== s.rev) return [{ level: 'error', text: 'The toolpaths are still being made. Try again in a moment.' }];
  return checkJob({ doc: s.doc, machine: machine(), stock: s.stock, ops: s.doc.ops.filter((o) => o.enabled && (!opIds || opIds.includes(o.id))), results: s.results, positions: s.part.positions });
}

export function times() {
  const s = useCam.getState();
  return jobTime(s.doc, machine(), s.doc.ops.filter((o) => o.enabled), s.results);
}

const ext = (post: string) => (post === 'fanuc' ? 'nc' : post === 'linuxcnc' ? 'ngc' : 'gcode');

export function exportGcode(opIds?: string[]) {
  const s = useCam.getState();
  const text = gcodeFor(opIds);
  const op = opIds?.length === 1 ? s.doc.ops.find((o) => o.id === opIds[0]) : undefined;
  saveBlob(`${safeName(s.part?.name ?? 'job')}${op ? '-' + safeName(op.name) : ''}.${ext(machine().post)}`, text, 'text/plain');
}

function loopsOf(opId: string) {
  const s = useCam.getState();
  const r = s.results[opId];
  if (!r?.loops?.length || !s.stock) throw new Error('This operation has no 2D cut paths.');
  return { loops: r.loops, origin: s.stock.origin, name: s.doc.ops.find((o) => o.id === opId)?.name ?? 'cut' };
}
export const svgFor = (opId: string) => { const l = loopsOf(opId); return loopsToSvg(l.loops, l.origin); };
export const dxfFor = (opId: string) => { const l = loopsOf(opId); return loopsToDxf(l.loops, l.origin); };
export function exportSvg(opId: string) { const l = loopsOf(opId); saveBlob(`${safeName(l.name)}.svg`, loopsToSvg(l.loops, l.origin), 'image/svg+xml'); }
export function exportDxf(opId: string) { const l = loopsOf(opId); saveBlob(`${safeName(l.name)}.dxf`, loopsToDxf(l.loops, l.origin), 'application/dxf'); }

/** Ruida .rd job of the enabled laser cutting operations (one Ruida layer each). */
export async function rdFor(magic = 0x88): Promise<Uint8Array> {
  const s = useCam.getState();
  if (!s.stock) throw new Error('Generate toolpaths first.');
  const { rdFile } = await import('./machine/ruida');
  const COLORS = [0x000000, 0xff0000, 0x0000ff, 0x00a000, 0xc0a000, 0xa000c0, 0x00a0c0, 0x808080];
  const layers = s.doc.ops.filter((o) => o.enabled && o.type === 'cut2d' && o.mode === 'laser').map((o, i) => {
    const r = s.results[o.id], t = s.doc.tools.find((x) => x.id === o.toolId);
    if (!r?.loops?.length || !t) return null;
    return { speed: t.feed / 60, minPower: o.power, maxPower: o.power, color: COLORS[i % COLORS.length]!, paths: r.loops.map((l) => ({ pts: Array.from({ length: l.pts.length / 2 }, (_, k) => [l.pts[k * 2]!, l.pts[k * 2 + 1]!] as [number, number]), closed: l.closed })) };
  }).filter((l) => !!l);
  if (!layers.length) throw new Error('Ruida files hold laser cutting: add a "Laser / plasma / knife" operation with a laser tool.');
  return rdFile(layers, magic);
}
export async function exportRd() {
  const s = useCam.getState();
  saveBlob(`${safeName(s.part?.name ?? 'job')}.rd`, new Blob([(await rdFor()) as BlobPart]), 'application/octet-stream');
}
