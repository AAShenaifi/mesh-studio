// Bambu Lab P2S G-code (src/slicer/data/printers.ts BAMBU_P2S_*, src/slicer/gcode/bambuP2S.ts): the start
// G-code expanded by buildJob, and the filament changes and end G-code filled in by postprocess. Also checks
// that the X1 Carbon keeps its own sequence and that the AMS pull-back (T65535) at the end is not mistaken
// for a filament change.
import { PRINTERS } from '../../src/slicer/data/printers';
import { MATERIALS } from '../../src/slicer/data/materials';
import { presetsFor } from '../../src/slicer/data/process';
import { buildJob, type JobConfig, type PlateMesh } from '../../src/slicer/job';
import { postprocess } from '../../src/slicer/gcode/postprocess';
import { SettingStack } from '../../src/slicer/settings/stack';
import { endHeights, levelBox, zTrim } from '../../src/slicer/gcode/bambuP2S';
import { check, summary } from './harness';

const p2s = PRINTERS.find((p) => p.id === 'bambu-p2s')!;
const x1c = PRINTERS.find((p) => p.id === 'bambu-x1c')!;

/** A 20 mm cube standing on the plate, as a triangle soup. */
function cube(s = 20): Float32Array {
  const c = [[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0], [0, 0, s], [s, 0, s], [s, s, s], [0, s, s]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return new Float32Array(f.flatMap((t) => t.flatMap((i) => c[i]!)));
}

function cfg(printer: typeof p2s, slots: string[], changer: boolean, plate = 'Textured PEI Plate'): JobConfig {
  return {
    printer, nozzle: 0.4, preset: presetsFor(0.4)[0]!, coolPlate: false, plate,
    slots: slots.map((material) => ({ material, color: '#ffffff' })), materials: MATERIALS,
    colorMap: {}, user: {}, userExt: [], colorDepth: 1, changer,
  } as JobConfig;
}
const meshes = (slots: number[]): PlateMesh[] => slots.map((slot, i) => ({ name: `cube${i}`, slot, positions: cube() }));
const startOf = (c: JobConfig, m: PlateMesh[]) => String(buildJob(c, m).job.global.find(([k]) => k === 'machine_start_gcode')![1]);
const endOf = (c: JobConfig, m: PlateMesh[]) => String(buildJob(c, m).job.global.find(([k]) => k === 'machine_end_gcode')![1]);
const leftover = (s: string) => (s.match(/\{[^{}\n]*\}/g) ?? []).filter((t) => !t.startsWith('{end_') && t !== '{level_box}');

// --- printer entry ------------------------------------------------------------------------------------------
check(!!p2s.p2s && p2s.bed[0] === 256 && p2s.bed[1] === 256 && p2s.height === 256, 'P2S entry: 256 x 256 x 256 mm, P2S sequences');
check(!p2s.plates!.includes('Cool Plate') && p2s.plates!.includes('Textured PEI Plate'), 'P2S plates: no Cool Plate (Bambu: not supported), Textured PEI kept');
check(x1c.plates!.includes('Cool Plate') && !x1c.p2s, 'X1 Carbon plates and flags unchanged');

// --- start G-code, one PLA slot from the AMS ------------------------------------------------------------------
const s1 = startOf(cfg(p2s, ['bambu-pla-basic'], true), meshes([0]));
check(s1.includes('Bambu Lab P2S') && s1.includes('G150.3') && s1.includes('G130 O0 X100 Y-0.2 Z0.6'), 'P2S start: P2S sequence with waste chute (G150.3) and load line (G130)');
check(leftover(s1).length === 0, `P2S start: every token filled in (left: ${leftover(s1).join(' ') || 'none'})`);
check(/M620 S0A[^\n]*\nM1002 gcode_claim_action : 4\nM1002 set_filament_type:UNKNOWN\nM400\nT0\n/.test(s1), 'P2S start: AMS loads slot 1 with T0 between M620 and M621');
check((s1.match(/^T0$/gm) ?? []).length === 2, 'P2S start: first filament switched twice (load, then again after levelling), as Bambu does');
check(s1.includes('M620.10 A0 F523.8432 H0.4 T240 P220 S1'), 'P2S start: flush set-up from PLA Basic (21 mm³/s → F523.84, 220 °C → flush 240 °C)');
check(s1.includes('M1002 set_filament_type:PLA'), 'P2S start: filament type PLA');
check(s1.includes('M145 P0 ; air duct: cooling mode'), 'P2S start: PLA → air duct cooling mode');
check(s1.includes('G29.1 Z0.01 ; Textured PEI Plate'), 'P2S start: Textured PEI Z trim +0.01 at 65 °C bed');
check(s1.includes('M1015.3 S1 H0.4') && s1.includes('M1015.4 S1 K1 H0.4'), 'P2S start: clog and air-printing detection on for PLA');
check(s1.includes('M109 S140 A') && s1.includes('G1 E-3 F1800'), 'P2S start: 140 °C wipe and retraction before the wipe for PLA');
check(s1.includes('G29 A1 {level_box}') && s1.includes('G29 A2 {level_box}'), 'P2S start: levelling box left for postprocess');
check(s1.includes('M1006 A61 B18 L50 C61 D18 M50 E61 F18 N50') && s1.includes('M970.2 Q0 K1 W74 Z0.01'), 'P2S start: start sound and mechanical sweep (as in Bambu Studio 2.9.2)');
// Bambu Studio 2.9.2, P2S: first layer X 92.039..163.961, Y 109.802..146.198 → G29 A1 X90.2375 Y108 I75.5249 J40
const ref = new Float32Array([92.039, 109.802, 0.2, 163.961, 146.198, 0.2]);
check(levelBox(ref, 0, 1) === 'X90.239 Y108.002 I75.522 J39.996', `levelBox: Bambu's box to 0.005 mm (${levelBox(ref, 0, 1)})`);
check(levelBox(new Float32Array([0.5, 1, 0.2, 255, 255.5, 0.2]), 0, 1) === 'X0 Y0 I256 J256', 'levelBox: kept on the plate');
check(levelBox(undefined, 0, 0) === 'X0 Y0 I256 J256', 'levelBox: whole plate without a first layer');
check(!s1.includes('G1 Y265') && !s1.includes('G1 Y-3 ; cut'), 'P2S start: no X1 chute / cutter coordinates');

// --- start G-code, no AMS: no filament load --------------------------------------------------------------------
const s0 = startOf(cfg(p2s, ['bambu-pla-basic'], false, 'Smooth PEI / High Temp Plate'), meshes([0]));
check(!/^T\d+$/m.test(s0) && !s0.includes('M620 S0A'), 'P2S start without AMS: no load, no T');
check(s0.includes('G29.1 Z-0.02') && !s0.includes('Textured'), 'P2S start: smooth plate Z trim -0.02 (the tuned value, see bambuP2S.ts)');
check(leftover(s0).length === 0, 'P2S start without AMS: every token filled in');

// --- PETG and ABS ----------------------------------------------------------------------------------------------
const sPetg = startOf(cfg(p2s, ['petg'], true), meshes([0]));
check(sPetg.includes('M145 P1 ; air duct: heating mode') && sPetg.includes('M106 P2 S127'), 'P2S start: PETG → heating mode, filter fan 50 %');
check(sPetg.includes('set_filament_type:PETG') && sPetg.includes('M1015.4 S1 K1'), 'P2S start: PETG type and air-printing detection');
const abs = MATERIALS.find((m) => m.type === 'ABS')!;
const sAbs = startOf(cfg(p2s, [abs.id], true), meshes([0]));
check(sAbs.includes('M1015.3 S0 ; clog detection off') && sAbs.includes('M1015.4 S0 K0'), 'P2S start: ABS → detection off');
check(zTrim('Textured PEI Plate', 100) === 'G29.1 Z-0.02 ; Textured PEI Plate' && zTrim('Engineering Plate', 100) === 'G29.1 Z0.00', 'zTrim: hot bed values');

// --- X1 Carbon unchanged ---------------------------------------------------------------------------------------
const sx = startOf(cfg(x1c, ['bambu-pla-basic'], true), meshes([0]));
check(sx.includes('Bambu Lab X1 / P1') && sx.includes('G1 Y-3 ; cut the old filament') && !sx.includes('G150'), 'X1 Carbon start: its own X1 / P1 sequence');

// --- end G-code and filament changes through postprocess ---------------------------------------------------------
const c2 = cfg(p2s, ['bambu-pla-basic', 'petg'], true);
const m2 = meshes([0, 1]);
const { stack } = buildJob(c2, m2);
const start2 = startOf(c2, m2), end2 = endOf(c2, m2);
check(start2.includes('M145 P0 ; air duct: cooling mode'), 'P2S start: PLA + PETG → cooling mode (Bambu uses the lowest vitrification temperature)');
check(end2.includes('{end_park}') && end2.includes('T65535'), 'P2S end (before postprocess): park tokens and AMS pull-back');
// what CuraEngine writes: start, first T, layers with a change to slot 2, end
const raw = [';FLAVOR:Marlin', ';TIME:600', start2, 'T0', ';LAYER:0', 'G1 X10 Y10 E1', ';LAYER:1', 'T1', 'G1 X20 Y20 E1', ';TIME_ELAPSED:600', end2].join('\n');
const parsed = { filament: [100, 50], bounds: [0, 0, 0, 20, 20, 30.2], layerZ: [0.2, 30.2], seg: new Float32Array([10, 10, 0.2, 20, 20, 0.2, 10, 10, 30.2, 20, 20, 30.2]), layer: new Uint32Array([0, 1]), layerStart: new Uint32Array([0, 1]) } as never;
const out = postprocess(raw, {
  printer: p2s, stack: stack as SettingStack, printTime: 600, parsed, filamentNames: ['PLA Basic', 'PETG'],
  filamentTypes: ['PLA', 'PETG'], filamentMaxFlow: [21, 16], changer: true, flush: () => 180, version: 'test',
});
check(out.includes('; -- filament change to slot 1 (Bambu Lab P2S) --'), 'change: P2S change sequence used');
check(out.includes('M620.10 A0 F523.8432 L180 H0.4 T240 P220 S1'), 'change: old filament PLA flush values (F523.84, 240 / 220 °C, 180 mm)');
check(out.includes('M620.10 A1 F399.1186 L180 H0.4 T260 P240 S1'), 'change: new filament PETG flush values (16 mm³/s → F399.12, 260 / 240 °C)');
check(out.includes('M1002 set_filament_type:PETG') && out.includes('M620.6 I1 W1'), 'change: new type and AMS detection for slot 2');
check(/M620\.11 P0 L0 I0 E0\nM620\.11 K0 I0 R0\nT1\n/.test(out), 'change: cut slot 1, then T1');
check((out.match(/^T0$/gm) ?? []).length === 2, 'postprocess: engine T0 dropped, the start G-code T0 lines kept');
check(/M620 S65535[^\n]*\nT65535\nG150\.1 F8000\nM621 S65535/.test(out), 'end: AMS pull-back T65535 kept as it is (not turned into a filament change)');
const eh = endHeights(30.2, 256);
check(out.includes(`G1 Z${eh.end_lift_small} F900`) && out.includes(`G1 Z${eh.end_park} F600`), `end: heights from the top of the print (${eh.end_lift_small}, park ${eh.end_park})`);
check(out.includes('G29 A1 X8.2 Y8.2 I13.6 J13.6') && out.includes('G29 A2 X8.2 Y8.2 I13.6 J13.6'), 'postprocess: levelling box from the first layer');
check(out.includes('M1002 judge_flag print_finish_air_filt_flag') && out.includes('M1006 A60 B10 L50 C60 D10 M50 E60 F10 N50'), 'end: air filtration (printer setting) and finish sound');
check(eh.end_park === '95.10' && eh.end_park_settle === '93.10', 'endHeights: 30.2 mm print parks at 95.1 then 93.1 (Bambu formula)');
check(endHeights(7.4, 256).end_park === '83.70' && endHeights(7.4, 256).end_park_settle === '81.70' && endHeights(7.4, 256).end_lift === '17.40', 'endHeights: 7.4 mm print → 17.4, 83.7, 81.7 as in the Bambu Studio file');
check(endHeights(200, 256).end_park === '204.00' && endHeights(254, 256).end_park_settle === '256.00', 'endHeights: tall prints +4, clamped to 256');
check(!/\{[a-z_]+\}/.test(out.replace(/\{if[^}]*\}/g, '')), `postprocess: no tokens left (${(out.match(/\{[a-z_]+\}/g) ?? []).join(' ') || 'none'})`);

process.exit(summary());
