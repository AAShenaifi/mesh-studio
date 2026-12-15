import { W50 } from './profile';
import { useSlicerStore } from '../slicer/store';

export type W50Mode = 'left' | 'right' | 'dual' | 'duplication' | 'mirror';
export const MODES: Array<{ id: W50Mode; label: string; hint: string }> = [
  { id: 'left', label: 'Left head', hint: 'One filament, printed by the left head.' },
  { id: 'right', label: 'Right head', hint: 'One filament, printed by the right head.' },
  { id: 'dual', label: 'Both: two materials', hint: 'Filament 1 is the left head, filament 2 the right head. Give parts different colours and map them to filaments in the Slice tab.' },
  { id: 'duplication', label: 'Both: duplicate', hint: 'Two identical copies at once. The plate is moved to the left half; parts can be up to 210 mm wide in X, including brim.' },
  { id: 'mirror', label: 'Both: mirror', hint: 'A copy and its mirror image at once. Parts can be up to 183 mm wide in X, including brim.' },
];
/** Usable X for the left head when both heads move together (Stratos's disallowed areas). */
export const HALF: Partial<Record<W50Mode, number>> = { duplication: 210, mirror: 183 };

const KEY = 'w50:mode';
export function w50Mode(): W50Mode {
  try {
    const v = localStorage.getItem(KEY) as W50Mode | null;
    if (v && MODES.some((m) => m.id === v)) return v;
    return localStorage.getItem('w50:head') === '1' ? 'right' : 'left';
  } catch {
    return 'left';
  }
}

/** Stratos's tool change: restore the filament, purge, retract again. `finish` sets the E position after it. */
const toolStart = (t: number) => `;startTC T${t}
M109 T${t} S{material_print_temperature}
G91
G1 Z5 F12000
G90
G92 E-6.5
G1 E0 F300
G1 E1.6 F100
G92 E0
G1 E-6.5 F500
G4 P2000
;endTC
`;

export function applyMode(m: W50Mode) {
  W50.toolheads = m === 'dual' ? 2 : 1;
  W50.extruderOverrides = m === 'dual' ? [0, 1].map((t) => ({ machine_extruder_start_code: { default_value: toolStart(t) } })) : undefined;
  W50.process = { ...W50.process, switch_extruder_retraction_amount: 6.5, switch_extruder_retraction_speeds: 30, switch_extruder_retraction_speed: 30, switch_extruder_prime_speed: 5, prime_tower_size: 20, prime_tower_brim_enable: true };
}

export function setW50Mode(m: W50Mode) {
  try { localStorage.setItem(KEY, m); } catch { /* storage blocked */ }
  const before = W50.toolheads;
  applyMode(m);
  // dual changes the slice itself; the other modes only change how it is finished
  if (before !== W50.toolheads) useSlicerStore.setState({ stale: !!useSlicerStore.getState().result });
}
