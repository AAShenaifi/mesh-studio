import { useSlicerStore } from '../slicer/store';
import { applyMode, w50Mode } from './modes';
import { W50, W50_MATERIALS, W50_START } from './profile';

/** Printer setup values the user can change. Applied to the W50 profile in place. */
export interface W50Setup {
  purge: number;
  retract: number;
  speed: number;
  brim: number;
  adhesion: 'brim' | 'skirt' | 'raft';
  fan: number;
  plaNozzle: number;
  plaBed: number;
  petgNozzle: number;
  petgBed: number;
}

export const SETUP_DEFAULTS: W50Setup = { purge: 10, retract: 4, speed: 50, brim: 5, adhesion: 'brim', fan: 100, plaNozzle: 205, plaBed: 45, petgNozzle: 230, petgBed: 70 };

/** Allowed ranges: inside the machine's limits (300 / 120 °C) and sensible for these filaments. */
export const SETUP_RANGE: Record<Exclude<keyof W50Setup, 'adhesion'>, [number, number, string, string]> = {
  plaNozzle: [185, 235, 'PLA nozzle', '°C'],
  plaBed: [0, 70, 'PLA bed', '°C'],
  petgNozzle: [215, 260, 'PETG nozzle', '°C'],
  petgBed: [40, 90, 'PETG bed', '°C'],
  purge: [5, 60, 'Start purge', 'mm'],
  retract: [0, 8, 'Retraction', 'mm'],
  speed: [15, 60, 'Print speed', 'mm/s'],
  brim: [0, 20, 'Brim width', 'mm'],
  fan: [0, 100, 'PLA fan', '%'],
};

export function cleanSetup(v: Partial<W50Setup>): W50Setup {
  const out = { ...SETUP_DEFAULTS };
  for (const [k, [lo, hi]] of Object.entries(SETUP_RANGE) as Array<[keyof typeof SETUP_RANGE, [number, number, string, string]]>) {
    const n = v[k];
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = Math.min(hi, Math.max(lo, n));
  }
  if (v.adhesion === 'skirt' || v.adhesion === 'raft') out.adhesion = v.adhesion;
  return out;
}

const KEY = 'w50:setup';
export function loadSetup(): W50Setup {
  try { return cleanSetup(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<W50Setup>); } catch { return { ...SETUP_DEFAULTS }; }
}

export function applySetup(s: W50Setup) {
  W50.start = W50_START.replace('G1 E10 F30', `G1 E${s.purge} F30`);
  W50.speed = s.speed;
  W50.process = {
    ...W50.process, retraction_amount: s.retract, adhesion_type: s.adhesion, brim_width: s.brim,
    speed_wall_0: Math.min(25, s.speed), speed_wall_x: Math.min(30, s.speed), speed_topbottom: Math.min(30, s.speed), speed_layer_0: Math.min(20, s.speed),
  };
  applyMode(w50Mode());
  for (const m of W50_MATERIALS) {
    const pla = m.id === 'w50-pla';
    m.nozzle = pla ? s.plaNozzle : s.petgNozzle;
    m.bed = pla ? s.plaBed : s.petgBed;
    if (pla) { m.fanMin = s.fan; m.fanMax = s.fan; }
  }
}

export function saveSetup(v: Partial<W50Setup>): W50Setup {
  const s = cleanSetup(v);
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ }
  applySetup(s);
  const st = useSlicerStore.getState();
  // an earlier slice no longer matches the settings
  useSlicerStore.setState({ stale: !!st.result });
  return s;
}

/** Box as a triangle soup, bottom on z = 0. */
export function box(w: number, d: number, h: number, cx = 0, cy = 0): number[] {
  const v: number[][] = [];
  for (const z of [0, h]) for (const y of [cy - d / 2, cy + d / 2]) for (const x of [cx - w / 2, cx + w / 2]) v.push([x, y, z]);
  const out: number[] = [];
  for (const f of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] as const) {
    for (const i of [f[0], f[1], f[2], f[0], f[2], f[3]]) out.push(...v[i]!);
  }
  return out;
}

export interface TestModel {
  id: string;
  label: string;
  why: string;
  parts: Array<[string, number[]]>;
}
export const TESTS: TestModel[] = [
  { id: 'cube', label: '20 mm cube', why: 'First print after setup. Each side should measure 20 mm.', parts: [['Test cube 20 mm', box(20, 20, 20)]] },
  { id: 'layer', label: 'First-layer patches', why: 'Five thin squares at the centre and near the corners. All should look the same.', parts: [[0, 0], [-160, -100], [160, -100], [-160, 100], [160, 100]].map(([x, y], i) => [`First layer ${i + 1}`, box(35, 35, 0.2, x, y)] as [string, number[]]) },
  { id: 'tower', label: 'Tall tower 250 mm', why: 'For the tall-print problem. Write down the height if it fails.', parts: [['Tall tower 250 mm', box(60, 60, 250)]] },
  { id: 'tower380', label: 'Tall tower 380 mm', why: 'Only after the 250 mm tower succeeds.', parts: [['Tall tower 380 mm', box(60, 60, 380)]] },
];
