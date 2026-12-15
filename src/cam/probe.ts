// G-code that finds the work zero with a touch probe or a touch plate.
import type { PostKind } from './types';

export type ProbeKind = 'z' | 'corner' | 'hole' | 'boss' | 'tool';
export interface ProbeJob {
  kind: ProbeKind;
  /** Corner: which one, seen from above. */
  corner: 'fl' | 'fr' | 'bl' | 'br';
  /** Diameter of the probe ball (or of the tool, with a plate). */
  tip: number;
  /** Plate: its thickness in Z and its wall in X / Y (0 = the probe touches the part itself). */
  plateZ: number;
  plateXY: number;
  /** Approximate size of the hole or boss. */
  size: number;
  /** How far down the side is probed, how far to look, and the retract. */
  depth: number;
  search: number;
  back: number;
  fast: number;
  slow: number;
}
export const defaultProbe = (): ProbeJob => ({ kind: 'z', corner: 'fl', tip: 3, plateZ: 0, plateXY: 0, size: 30, depth: 4, search: 15, back: 2, fast: 100, slow: 25 });

export const PROBE_POSTS: PostKind[] = ['grbl', 'linuxcnc'];
const f = (v: number) => { const s = (Math.round(v * 1000) / 1000).toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };

/** What the person has to do before starting. */
export const probeStart = (j: ProbeJob) => ({
  z: 'Put the probe about 5 mm above the surface.',
  tool: 'Put the new tool about 5 mm above the plate. Only Z is set, so it fits between two operations.',
  corner: `Put the probe about 5 mm above the part, ${f(Math.max(5, j.tip))} mm in from the corner in X and Y.`,
  hole: 'Put the probe near the middle of the hole, with the ball below the top edge.',
  boss: 'Put the probe about 5 mm above the middle of the pin or block.',
}[j.kind]);

export function probeProgram(j: ProbeJob, post: PostKind): string {
  if (!PROBE_POSTS.includes(post)) throw new Error('Probing is written for GRBL and LinuxCNC. Other controls use their own macros.');
  const bad = [j.tip, j.size, j.depth, j.search, j.back, j.fast, j.slow].some((v) => !(v > 0)) || j.plateZ < 0 || j.plateXY < 0;
  if (bad) throw new Error('All sizes and speeds must be above 0.');
  if (j.back >= j.search) throw new Error('The retract must be shorter than the search distance.');
  const out: string[] = [];
  const P = (s: string) => out.push(s), C = (s: string) => out.push(`(${s.replace(/[()]/g, '')})`);
  const r = j.tip / 2;
  if (post === 'linuxcnc') P('%');
  C(`Mesh Studio probing: ${j.kind}`); C(probeStart(j)); C('Check that the probe works: touch it by hand and look at the status first.');
  P('G21 G17 G90 G94 G54'); P('M5');
  /** Fast touch, back off, slow touch. G38.2 stops with an alarm when nothing is found. */
  const touch = (axis: 'X' | 'Y' | 'Z', dir: 1 | -1, far = j.search) => {
    P('G91');
    P(`G38.2 ${axis}${f(dir * far)} F${f(j.fast)}`);
    P(`G0 ${axis}${f(-dir * Math.min(j.back, 1))}`);
    P(`G38.2 ${axis}${f(dir * (Math.min(j.back, 1) + 1))} F${f(j.slow)}`);
    P('G90');
  };
  const set = (axis: 'X' | 'Y' | 'Z', v: number) => P(`G10 L20 P1 ${axis}${f(v)}`);
  const rel = (s: string) => { P('G91'); P(`G0 ${s}`); P('G90'); };
  if (j.kind === 'z' || j.kind === 'tool') { touch('Z', -1); set('Z', j.plateZ); rel(`Z${f(j.back + 5)}`); }
  else if (j.kind === 'corner') {
    const sx = j.corner[1] === 'l' ? 1 : -1, sy = j.corner[0] === 'f' ? 1 : -1, inn = Math.max(5, j.tip), out2 = inn + j.plateXY + r + j.back + 4;
    touch('Z', -1); set('Z', j.plateZ); rel(`Z${f(j.back + 3)}`);
    for (const [ax, s] of [['X', sx], ['Y', sy]] as const) {
      rel(`${ax}${f(-s * out2)}`);
      // down beside the part: G38.3 stops without an alarm if something is in the way
      P('G91'); P(`G38.3 Z${f(-(j.back + 3 + j.plateZ + j.depth))} F${f(j.fast)}`); P('G90');
      touch(ax, s, out2 + 5);
      set(ax, -s * (r + j.plateXY));
      rel(`${ax}${f(-s * j.back)}`);
      P('G90'); P(`G0 Z${f(j.plateZ + j.back + 3)}`);
      P(`G0 ${ax}${f(s * inn)}`);
    }
    P('G0 X0 Y0');
  } else {
    const inside = j.kind === 'hole';
    if (!inside) { touch('Z', -1); set('Z', j.plateZ); rel(`Z${f(j.back + 3)}`); }
    // both sides of one axis: the zero is put on one side, then moved to the middle of the two touches
    const both = (ax: 'X' | 'Y') => {
      if (inside) {
        touch(ax, 1, j.size);
        if (post === 'linuxcnc') {
          // both walls are measured: the middle is exact whatever the diameter is
          const v = ax === 'X' ? '#5061' : '#5062';
          P(`#100 = ${v}`); rel(`${ax}${f(-Math.min(j.back, 1))}`); touch(ax, -1, j.size * 1.2); P(`#101 = ${v}`);
          P(`G0 ${ax}[[#100 + #101] / 2]`); set(ax, 0);
        } else { set(ax, (j.size - j.tip) / 2); P(`G0 ${ax}0`); }
      } else {
        const w = j.size / 2 + r + j.back + 4;
        rel(`${ax}${f(w)}`);
        P('G91'); P(`G38.3 Z${f(-(j.back + 3 + j.depth))} F${f(j.fast)}`); P('G90');
        touch(ax, -1, w); set(ax, j.size / 2 + r);
        rel(`${ax}${f(j.back)}`); P(`G0 Z${f(j.plateZ + j.back + 3)}`); P(`G0 ${ax}0`);
      }
    };
    both('X'); both('Y');
    if (inside && post !== 'linuxcnc') C('GRBL cannot calculate: the middle comes from the diameter you entered.');
  }
  C('Work zero is set. Check it before you cut.');
  P(post === 'linuxcnc' ? 'M2' : 'M30');
  if (post === 'linuxcnc') P('%');
  return out.join('\n') + '\n';
}
