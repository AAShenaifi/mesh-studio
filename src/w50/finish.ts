import { W50_MATERIAL_NAME } from './profile';
import { toAbsoluteE } from '../slicer/gcode/passes';
import { useSlicerStore } from '../slicer/store';
import { HALF, type W50Mode } from './modes';

const DROP = /^;(FLAVOR|TIME|Filament used|Layer height|MINX|MINY|MINZ|MAXX|MAXY|MAXZ|TARGET_MACHINE\.NAME|Generated with)\b/;

/**
 * The moves between a tool change and the first extrusion. The engine lowers the nozzle where the
 * other head stopped, then drags it across the part, and primes on the way. Here it travels raised,
 * lowers at the destination and primes there.
 */
function landing(src: string[], from: number): { lines: string[]; next: number } {
  const keep: string[] = [];
  let x = NaN, y = NaN, zEnd = NaN, prime = NaN, f = '4500', i = from;
  for (; i < src.length; i++) {
    const l = src[i]!;
    const move = /^G[01] /.test(l);
    const X = /\bX(-?[\d.]+)/.exec(l), Y = /\bY(-?[\d.]+)/.exec(l), Z = /\bZ(-?[\d.]+)/.exec(l), E = /\bE(-?[\d.]+)/.exec(l);
    if (move && E && (X || Y)) break; // the first extrusion
    if (/^T\d/.test(l)) break;
    if (/^;LAYER:/.test(l) || (!move && !/^G92 E/.test(l))) { if (l.trim()) keep.push(l); continue; }
    if (move && E) prime = Number(E[1]); // the last filament move before extruding restores the full position
    if (!move) continue;
    if (X) x = Number(X[1]);
    if (Y) y = Number(Y[1]);
    if (Z) zEnd = Number(Z[1]);
    const F = /^G0 F(\d+)/.exec(l);
    if (F) f = F[1]!;
  }
  if ([x, y, zEnd, prime].some(Number.isNaN)) throw new Error('A tool change could not be made safe. Use Stratos for this plate.');
  return { lines: [`G92 E${+(prime - 6.5).toFixed(5)}`, ...keep, `G0 F${f} X${x} Y${y}`, `G1 F600 Z${+(zEnd + 0.4).toFixed(3)}`, `G1 F300 Z${zEnd}`, `G1 F300 E${prime}`], next: i };
}

/**
 * Turns a Mesh Studio slice into a W50 job. The start block is rebuilt for the print mode with
 * the same commands and order as BCN3D Stratos 2.3.0, always with the start purge.
 */
export function finishW50(gcode: string, mode: W50Mode, materials: string[], nozzle: number, temps: number[]): string {
  // the advanced passes work with relative extrusion; this printer's start sequence is absolute
  if (/^M83 ; (relative extrusion|was M82)/m.test(gcode)) gcode = toAbsoluteE(gcode);
  const lines = gcode.split('\n');
  const a = lines.indexOf('M141 S40');
  const b = lines.indexOf('G4 P3', a);
  const end = lines.indexOf('M104 S0 T0');
  if (a < 0 || b < 0 || end < 0) throw new Error('The slice does not have the W50 start and end sequences. Reset the printer start/end G-code and slice again.');
  const body0 = lines.slice(b + 1, end);
  const layer0 = body0.findIndex((l) => l.startsWith(';LAYER:'));
  const changes = body0.slice(Math.max(0, layer0)).filter((l) => /^T\d+\s*$/.test(l)).map((l) => Number(l.slice(1)));
  const first = Number([...lines.slice(0, a)].reverse().find((l) => /^T\d+\s*$/.test(l))?.slice(1) ?? 0);
  const used = new Set([first, ...changes]);
  if ([...used].some((t) => t > 1)) throw new Error('The W50 has two heads. Use at most two filaments.');
  if (mode !== 'dual' && used.size > 1) throw new Error('This plate uses two filaments. Choose "Both: two materials" and slice again.');
  if (mode !== 'dual' && first !== 0) throw new Error('Map every colour to filament 1 in the Slice tab, or choose "Both: two materials".');
  if (mode === 'dual' && used.size < 2) throw new Error('Only one filament is used. Map a colour to the other filament, or choose a single head.');

  const both = mode !== 'left' && mode !== 'right';
  const single = mode === 'right' ? 1 : 0;
  // slot (filament) printed by each head
  const heads = mode === 'dual' ? [0, 1] : both ? [0, 1] : [single];
  const slotOf = (h: number) => (mode === 'dual' ? h : 0);
  const names = heads.map((h) => {
    const id = (materials[slotOf(h)] ?? '').toLowerCase();
    const mapped = W50_MATERIAL_NAME[id];
    if (mapped) return mapped;
    if (id.includes('abs')) return 'ABS';
    if (id.includes('asa')) return 'ASA';
    if (id.includes('petg') || id.includes('pet-g')) return 'PET-G';
    if (id.includes('tpu') || id.includes('flex')) return 'TPU';
    if (id.includes('pva')) return 'PVA';
    if (id.includes('nylon') || id.includes('pa')) return 'PA';
    if (id.includes('pla')) return 'PLA';
    return (id.replace(/^w50-/, '').split('-')[0] || 'PLA').toUpperCase();
  });
  const temp = (h: number) => temps[slotOf(h)]!;
  const bed = /S([\d.]+)/.exec(lines.slice(a, b).find((l) => l.startsWith('M190')) ?? '')?.[1];
  const purge = lines.slice(a, b).map((l) => /^G1 (?:F30 )?E([\d.]+)(?: F30)?$/.exec(l)?.[1]).find(Boolean);
  if (!bed || !purge) throw new Error('The W50 start sequence is damaged. Slice again.');

  const purgeHead = (h: number, retract: string) => [`T${h}`, 'G92 E0', `G1 E${purge} F30`, 'G92 E0', 'G4 S2', `G1 E-${retract} F1000`, 'G92 E0'];
  const startHeads = both ? (mode === 'dual' ? [0, 1] : [1, 0]) : [single];
  const start = [
    'M141 S40', `M140 S${bed}`,
    ...startHeads.map((h) => `M104 T${h} S${temp(h)}`),
    `M190 S${bed}`,
    ...startHeads.map((h) => `M109 T${h} S${temp(h)}`),
    'G21', 'G90', 'M82', 'M204 S2500', 'M205 X12.5 Y12.5', 'M107', 'G28 X0 Y0', 'G28 Z0', 'G1 Z5 F200',
    // the head that prints first is purged last, so it is the active one; each head's first change restores 6.5 mm
    ...(mode === 'dual' ? [...purgeHead(1 - first, '6.5'), ...purgeHead(first, '6.5')] : both ? [...purgeHead(1, '0.5'), ...purgeHead(0, '0.5')] : purgeHead(single, '0.5')),
    ...(mode === 'mirror' ? ['M605 S6'] : mode === 'duplication' ? ['M605 S5'] : []),
    ...(() => {
      const sf = Math.max(0, Math.min(300, Math.round((useSlicerStore.getState().speedFactor ?? 100) / 5) * 5));
      return sf > 0 && sf !== 100 ? [`M220 S${sf}`] : [];
    })(),
    'G4 P1', 'G4 P2', 'G4 P3',
  ];

  // body
  const get = (k: string) => lines.find((l) => l.startsWith(k))?.slice(k.length).trim() ?? '0';
  const half = HALF[mode];
  const shift = half ? half / 2 - 210 : 0;
  const body: string[] = [];
  const bodyIn: string[] = [];
  for (let i = 0; i < body0.length; i++) {
    const l = body0[i]!;
    bodyIn.push(l);
    if (mode !== 'dual') continue;
    if (l === ';endTC') {
      // the filament is retracted by 6.5 mm here: the landing restores it at the destination
      const r = landing(body0, i + 1);
      bodyIn.push(...r.lines);
      i = r.next - 1;
    }
  }
  for (let l of bodyIn) {
    if (DROP.test(l)) continue;
    if (mode !== 'dual') l = l.replace(/^T0\s*$/, `T${single}`).replace(/^(M10[49]) T0 /, `$1 T${single} `);
    if (shift) l = l.replace(/^(G[01] [^;]*?\bX)(-?[\d.]+)/, (_, p: string, x: string) => `${p}${+(Number(x) + shift).toFixed(3)}`);
    body.push(l);
    // both heads print the same: a temperature change goes to both
    if (both && mode !== 'dual' && /^M10[49] (T0 )?S\d/.test(l)) body.push(l.replace(/^(M10[49]) (T0 )?/, '$1 T1 '));
  }
  const moved = (k: string) => (k.endsWith('X') ? String(+(Number(get(`;${k}:`)) + shift).toFixed(3)) : get(`;${k}:`));
  const fil = (gcode.match(/^; filament used \[mm\] = (.+)$/m)?.[1] ?? '0').split(',').map((x) => (Number(x) / 1000).toFixed(5));
  const usedM = mode === 'dual' ? `${fil[0] ?? 0}m, ${fil[1] ?? 0}m` : both ? `${fil[0]}m, ${fil[0]}m` : single ? `0m, ${fil[0]}m` : `${fil[0]}m, 0m`;
  const tag = (f: (h: number, i: number) => string | number) => heads.map((h, i) => `T${h} ${f(h, i)}`).join(' ');
  return [
    ';FLAVOR:Marlin', `;TIME:${get(';TIME:')}`, `;Filament used: ${usedM}`, `;Layer height: ${get(';Layer height:')}`,
    ...['MINX', 'MINY', 'MINZ', 'MAXX', 'MAXY', 'MAXZ'].map((k) => `;${k}:${moved(k)}`),
    ';TARGET_MACHINE.NAME:Epsilon W50', ';Generated with Mesh Studio',
    `T${mode === 'dual' ? first : both ? 0 : single}`, 'M82 ;absolute extrusion mode', ';Machine Model: Epsilon W50',
    `;Materials used: ${tag((_, i) => names[i]!)}`, `;Materials brand: ${tag(() => 'Generic')}`, `;Extruders used: ${tag(() => nozzle)} `,
    `;Print mode: ${both ? mode : `singleT${single}`} `,
    ...start, ...body, ...lines.slice(end),
  ].join('\n');
}
