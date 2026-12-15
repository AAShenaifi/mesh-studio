// Calibration prints: models with their settings, and what to do with the value that came out best.
import { ShapeUtils, Vector2 } from 'three';
import { createObject } from '../scene/create';
import type { SceneObject } from '../scene/types';
import { useSceneStore } from '../store/useSceneStore';
import { configFromStore } from './slice';
import { makeStack } from './job';
import { useSlicerStore } from './store';
import { loadSetup, saveSetup, SETUP_RANGE } from '../w50/setup';

export type CalKind = 'temp' | 'flow' | 'retract' | 'speed' | 'fit';
type Bands = NonNullable<NonNullable<SceneObject['slice']>['calibration']>['bands'];

export interface CalInfo { label: string; why: string; look: string; unit: string; from: string; to: string }
export const CALS: Record<CalKind, CalInfo> = {
  temp: { label: 'Temperature', unit: '°C', from: 'Bottom', to: 'Top', why: 'A tower printed hotter at the bottom and cooler at the top.', look: 'Choose the floor with clean bridges, sharp overhangs and little stringing. Then try to break it: weak layers mean too cold.' },
  flow: { label: 'Flow', unit: '%', from: 'Lowest', to: 'Highest', why: 'Small plates, each with a little more filament.', look: 'Choose the plate with the smoothest top: no gaps between the lines and no ridges.' },
  retract: { label: 'Retraction', unit: 'mm', from: 'Bottom', to: 'Top', why: 'Two posts. Each floor pulls the filament back further.', look: 'Choose the lowest floor without strings between the posts.' },
  speed: { label: 'Speed', unit: 'mm/s', from: 'Bottom', to: 'Top', why: 'A hollow box printed faster on every floor.', look: 'Choose the highest floor whose wall is still even and well bonded. Go a little lower for real parts.' },
  fit: { label: 'Fit', unit: 'mm', from: '', to: '', why: 'A 10 mm pin and holes with 0.05 to 0.40 mm clearance on each side.', look: 'The tightest hole the pin slides into is the clearance to design with. The number is in hundredths of a millimetre.' },
};

const r2 = (v: number) => Math.round(v * 100) / 100;

/** The values of every floor / plate. */
export function calValues(from: number, to: number, step: number): number[] {
  if (![from, to, step].every(Number.isFinite) || !(step > 0)) return [];
  const n = Math.floor(Math.abs(to - from) / step + 1e-6) + 1;
  return n > 60 ? [] : Array.from({ length: n }, (_, i) => r2(from + Math.sign(to - from || 1) * step * i));
}

export function currentValues() {
  const cfg = configFromStore();
  const st = makeStack(cfg, 1);
  const n = (k: string) => Number(st.get(0, k));
  return { temp: n('material_print_temperature'), flow: n('material_flow'), retract: n('retraction_amount'), speed: n('speed_print'), line: n('wall_line_width_0') || cfg.nozzle, layer: n('layer_height'), maxFlow: Math.min(cfg.printer.maxFlow ?? 99, cfg.materials.find((m) => m.id === cfg.slots[0]?.material)?.maxFlow ?? 99), travel: cfg.printer.travel, w50: cfg.printer.id === 'bcn3d-w50', material: cfg.slots[0]?.material ?? '' };
}

/** Sensible start, end and step for the current filament. */
export function calDefaults(k: CalKind): [number, number, number] {
  const c = currentValues();
  const t5 = Math.round(c.temp / 5) * 5;
  if (k === 'temp') return [Math.min(300, t5 + 20), Math.max(150, t5 - 20), 5];
  if (k === 'flow') return [Math.max(50, Math.round(c.flow) - 8), Math.round(c.flow) + 8, 2];
  if (k === 'retract') return [Math.max(0.5, r2(c.retract - 2)), r2(c.retract + 2), 0.5];
  if (k === 'speed') return [Math.max(10, Math.round(c.speed / 10) * 10 - 20), Math.round(c.speed / 10) * 10 + 40, 10];
  return [0.05, 0.4, 0];
}

/** Hard limits of each test. Outside them nothing is made. */
export function calProblem(k: CalKind, from: number, to: number, step: number): string {
  if (k === 'fit') return '';
  const v = calValues(from, to, step);
  if (v.length < 2) return 'Choose a start, an end and a step that give at least two values.';
  const c = currentValues();
  const max = k === 'flow' || k === 'retract' ? 9 : 12;
  if (v.length > max) return `${v.length} values are too many (${max} at most). Use a larger step.`;
  const lim: Record<'temp' | 'flow' | 'retract' | 'speed', [number, number]> = { temp: [150, 300], flow: [50, 150], retract: [0.1, 12], speed: [5, Math.min(300, c.travel)] };
  const [lo, hi] = lim[k];
  if (Math.min(from, to) < lo || Math.max(from, to) > hi) return `Keep the values between ${lo} and ${hi} ${CALS[k].unit}.`;
  if (k === 'retract' && !(c.retract > 0)) return 'Retraction is off. Set a retraction distance first, then slice the tower.';
  return '';
}

// ---- geometry: triangle soups, z up

type Soup = number[];
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Soup {
  return prism([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], [], z0, z1);
}
function prism(outer: Array<[number, number]>, holes: Array<Array<[number, number]>>, z0: number, z1: number): Soup {
  const o = outer.map((p) => new Vector2(...p)), h = holes.map((l) => l.map((p) => new Vector2(...p)));
  if (ShapeUtils.isClockWise(o)) o.reverse();
  for (const l of h) if (!ShapeUtils.isClockWise(l)) l.reverse();
  const pts = [...o, ...h.flat()];
  const out: Soup = [];
  for (const [a, b, c] of ShapeUtils.triangulateShape(o, h) as Array<[number, number, number]>) {
    const A = pts[a]!, B = pts[b]!, C = pts[c]!;
    out.push(A.x, A.y, z1, B.x, B.y, z1, C.x, C.y, z1, A.x, A.y, z0, C.x, C.y, z0, B.x, B.y, z0);
  }
  for (const l of [o, ...h]) l.forEach((p, i) => {
    const q = l[(i + 1) % l.length]!;
    out.push(p.x, p.y, z0, q.x, q.y, z0, q.x, q.y, z1, p.x, p.y, z0, q.x, q.y, z1, p.x, p.y, z1);
  });
  return out;
}
/** Prism with its outline in the X / Z plane (overhang wedges). */
function wedge(outline: Array<[number, number]>, y0: number, y1: number): Soup {
  const s = prism(outline, [], 0, 1);
  // (x, y, z) -> (x, depth, y): mirrored, so the triangles are turned round
  for (let i = 0; i < s.length; i += 3) { const y = s[i + 1]!, z = s[i + 2]!; s[i + 1] = z > 0.5 ? y1 : y0; s[i + 2] = y; }
  for (let t = 0; t < s.length; t += 9) for (let k = 0; k < 3; k++) { const a = s[t + 3 + k]!; s[t + 3 + k] = s[t + 6 + k]!; s[t + 6 + k] = a; }
  return s;
}
const SEG = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgedc', 'abc', 'abcdefg', 'abcdfg'];
/** Seven-segment digits as rectangles [u0, v0, u1, v1]; width of one digit is 0.6 h, the gap 0.2 h. */
function digits(text: string, h: number): { rects: Array<[number, number, number, number]>; width: number } {
  const w = 0.55 * h, t = 0.17 * h, gap = 0.22 * h;
  const rects: Array<[number, number, number, number]> = [];
  let x = 0;
  for (const ch of text) {
    if (ch === '.') { rects.push([x, 0, x + t, t]); x += t + gap; continue; }
    const on = (s: string) => SEG[+ch]!.includes(s), m = h / 2;
    if (on('a')) rects.push([x, h - t, x + w, h]);
    if (on('g')) rects.push([x, m - t / 2, x + w, m + t / 2]);
    if (on('d')) rects.push([x, 0, x + w, t]);
    if (on('f')) rects.push([x, m - t / 2, x + t, h]);
    if (on('b')) rects.push([x + w - t, m - t / 2, x + w, h]);
    if (on('e')) rects.push([x, 0, x + t, m + t / 2]);
    if (on('c')) rects.push([x + w - t, 0, x + w, m + t / 2]);
    x += w + gap;
  }
  return { rects, width: x - gap };
}
/** Raised digits on a front wall (facing -Y), centred on x. */
const onWall = (text: string, h: number, x: number, y: number, z: number) => { const d = digits(text, h); return d.rects.flatMap(([a, b, c, e]) => box(x - d.width / 2 + a, y - 0.6, z + b, x - d.width / 2 + c, y + 0.3, z + e)); };
/** Raised digits on a top face, readable from the front. */
const onTop = (text: string, h: number, x: number, y: number, z: number) => { const d = digits(text, h); return d.rects.flatMap(([a, b, c, e]) => box(x - d.width / 2 + a, y - h / 2 + b, z - 0.2, x - d.width / 2 + c, y - h / 2 + e, z + 0.6)); };
const ring = (x: number, y: number, r: number, n = 96): Array<[number, number]> => Array.from({ length: n }, (_, i) => [x + r * Math.cos((2 * Math.PI * i) / n), y + r * Math.sin((2 * Math.PI * i) / n)]);

export interface CalPart { name: string; soup: Soup; settings?: Record<string, number | string | boolean>; bands?: Bands }
const BASE = 1;

export function calParts(k: CalKind, values: number[]): CalPart[] {
  const s: Soup = [];
  const top = (h: number) => BASE + values.length * h;
  if (k === 'temp') {
    const h = 10;
    s.push(...box(-27, -8, 0, 22, 8, BASE), ...box(-20, -5, 0, -2, 5, top(h)), ...box(14, -5, 0, 20, 5, top(h)));
    values.forEach((v, i) => {
      const z = BASE + i * h;
      s.push(...box(-2.2, -4, z + 7.5, 14.2, 4, z + 9), ...wedge([[-19.8, z + 2], [-19.8, z + 9], [-26, z + 9]], -4, 4), ...onWall(String(v), 5.5, -11, -5, z + 2));
    });
    return [{ name: `Temperature tower ${values[0]}-${values[values.length - 1]}`, soup: s, bands: values.map((v, i) => ({ z0: BASE + i * h, z1: BASE + (i + 1) * h, temp: v, label: `${v} °C` })) }];
  }
  if (k === 'retract') {
    const h = 6;
    s.push(...box(-30, -8, 0, 30, 8, BASE), ...box(-26, -4, 0, -18, 4, top(h)), ...box(18, -4, 0, 26, 4, top(h)));
    values.forEach((_, i) => {
      const z = BASE + i * h;
      for (const x of [-22, 22]) s.push(...box(x - 4.4, -4.4, z - 0.01, x + 4.4, 4.4, z + 0.4));
      s.push(...onWall(String(i + 1), 3.6, -22, -4, z + 1.4));
    });
    return [{ name: `Retraction tower ${values[0]}-${values[values.length - 1]}`, soup: s, bands: values.map((v, i) => ({ z0: BASE + i * h, z1: BASE + (i + 1) * h, retract: v, label: `retraction ${v} mm` })) }];
  }
  if (k === 'speed') {
    const h = 5;
    s.push(...box(-45, -25, 0, 45, 25, top(h)));
    values.forEach((v, i) => s.push(...onWall(String(v), 3, 0, -25, BASE + i * h + 1)));
    return [{ name: `Speed tower ${values[0]}-${values[values.length - 1]}`, soup: s, settings: { wall_line_count: 2, infill_sparse_density: 0, top_layers: 0 }, bands: values.map((v, i) => ({ z0: BASE + i * h, z1: BASE + (i + 1) * h, speedAbs: v, label: `${v} mm/s` })) }];
  }
  if (k === 'flow') {
    const cols = 3;
    return values.map((v, i) => {
      const x = ((i % cols) - 1) * 40, y = (1 - Math.floor(i / cols)) * 52;
      return { name: `Flow ${v} %`, soup: [...box(x - 15, y - 15, 0, x + 15, y + 15, 3), ...box(x - 9, y - 25, 0, x + 9, y - 14.5, 1), ...onTop(String(Math.round(v)), 6, x, y - 20, 1)], settings: { material_flow: v, infill_sparse_density: 20, top_layers: 4, bottom_layers: 3 } };
    });
  }
  const c = [0.05, 0.1, 0.15, 0.2, 0.3, 0.4];
  const x = (i: number) => (i - 2.5) * 17;
  return [
    { name: 'Fit test plate', soup: [...prism([[-53, -14], [53, -14], [53, 10], [-53, 10]], c.map((d, i) => ring(x(i), 1, 5 + d)), 0, 6), ...c.flatMap((d, i) => onTop(String(Math.round(d * 100)).padStart(2, '0'), 4, x(i), -10, 6))] },
    { name: 'Fit test pin 10 mm', soup: [...prism(ring(0, 32, 9), [], 0, 3), ...prism(ring(0, 32, 5), [], 2.8, 18)] },
  ];
}

/** Puts the calibration print on the plate. */
export function addCalibration(k: CalKind, from: number, to: number, step: number): string {
  const problem = calProblem(k, from, to, step);
  if (problem) return problem;
  const values = k === 'fit' ? [] : calValues(from, to, step);
  const objs = calParts(k, values).map((p) => {
    const soup = Float32Array.from(p.soup);
    const o = createObject(p.name, soup, new Uint16Array(soup.length / 9), { kind: 'primitive' } as never, 'keep');
    return { ...o, slice: { ...(p.settings ? { settings: p.settings } : {}), calibration: { kind: k, bands: p.bands ?? [], values } } };
  });
  useSceneStore.getState().addObjects(`Add ${CALS[k].label} test`, objs);
  return '';
}

/** Uses the best value from now on. Returns what was changed. */
export function applyCalibration(k: CalKind, v: number): string {
  const s = useSlicerStore.getState();
  const c = currentValues();
  if (!Number.isFinite(v)) throw new Error('Type the best value.');
  const set = (key: string) => {
    s.setUser(key, v);
    // a value kept for one filament would hide it
    if (s.userExt.some((l) => key in l)) useSlicerStore.getState().set({ userExt: useSlicerStore.getState().userExt.map((l) => Object.fromEntries(Object.entries(l).filter(([x]) => x !== key)) as typeof l) });
  };
  if (k === 'flow') {
    if (v < 50 || v > 150) throw new Error('Flow must be between 50 and 150 %.');
    set('material_flow');
    return `Flow is now ${v} % for every print until you change it.`;
  }
  const lim = { temp: [150, 300], retract: [0, 12], speed: [5, 300] } as const;
  if (k !== 'fit' && (v < lim[k][0] || v > lim[k][1])) throw new Error(`Choose a value between ${lim[k][0]} and ${lim[k][1]}.`);
  if (c.w50 && k !== 'fit') {
    const key = k === 'temp' ? (c.material === 'w50-petg' ? 'petgNozzle' : c.material === 'w50-pla' ? 'plaNozzle' : null) : k;
    if (key) {
      const [lo, hi] = SETUP_RANGE[key as keyof typeof SETUP_RANGE];
      if (v < lo || v > hi) throw new Error(`Printer setup allows ${lo} to ${hi} for this value.`);
      saveSetup({ ...loadSetup(), [key]: v });
      const user = { ...useSlicerStore.getState().user };
      const own = k === 'temp' ? 'material_print_temperature' : k === 'retract' ? 'retraction_amount' : 'speed_print';
      if (own in user) { delete user[own]; useSlicerStore.getState().set({ user }); }
      return `Saved in Printer setup: ${v} ${CALS[k].unit}. Slice again.`;
    }
  }
  if (k === 'temp') set('material_print_temperature');
  if (k === 'retract') set('retraction_amount');
  if (k === 'speed') set('speed_print');
  return `${CALS[k].label} is now ${v} ${CALS[k].unit}. Slice again.`;
}
