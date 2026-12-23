import { W50 } from '../../w50/profile';
/**
 * Printer library. Values are public specs (build volume, kinematics, nozzle,
 * multi-material system). Start/end G-code uses Cura tokens: {setting} and
 * {setting, extruder}. Multi-colour sequences for proprietary systems (AMS,
 * CFS, ACE, IFS, QIDI Box) follow the published community profiles and are
 * marked experimental: check a first print.
 */

export type Kinematics = 'corexy' | 'bedslinger' | 'corexz' | 'delta' | 'idex' | 'toolchanger';
export type Flavor = 'RepRap (Marlin/Sprinter)' | 'RepRap (RepRap)' | 'Griffin' | 'UltiGCode' | 'Repetier' | 'RepRap (Volumetric)' | 'Makerbot';

export interface MultiMaterial {
  /** Brand name of the system (AMS, MMU3, CFS…). */
  kind: string;
  /** Filament slots per unit and the most units a printer can chain. */
  slots: number;
  maxUnits: number;
  /** Shared nozzle (filament changer) vs. separate toolheads. */
  shareNozzle: boolean;
}

export interface PrinterPreset {
  id: string;
  brand: string;
  model: string;
  /** Build plate width x depth, mm. */
  bed: [number, number];
  height: number;
  shape?: 'rectangular' | 'elliptic';
  originCenter?: boolean;
  heatedBed?: boolean;
  /** Heated or enclosed chamber; temperature in °C if actively heated. */
  enclosure?: 'open' | 'enclosed' | 'heated';
  chamberMax?: number;
  flavor: Flavor;
  /** Firmware family for start/end G-code. */
  firmware: 'marlin' | 'klipper' | 'bambu' | 'prusa' | 'reprap' | 'griffin';
  kinematics: Kinematics;
  directDrive: boolean;
  nozzle: number;
  nozzles: number[];
  /** Physical toolheads (independent nozzles). */
  toolheads: number;
  /** Optional filament changer. */
  mm?: MultiMaterial;
  /** Max print speed (mm/s), travel (mm/s), acceleration (mm/s²). */
  speed: number;
  travel: number;
  accel: number;
  maxFlow: number;
  start: string;
  end: string;
  /** Inserted when the active filament / tool changes (before / after the T command). */
  toolStart?: string;
  toolEnd?: string;
  /**
   * Replaces every tool change "Tn" line (filament changers that need a whole
   * sequence, e.g. Bambu AMS). Tokens: {next}, {prev}, {next_temp}, {flush}.
   * The first T line is dropped: the start G-code loads {initial_extruder_nr}.
   */
  toolChange?: string;
  /** Bambu X1 / P1 series: aux fan (P2) and chamber fan (P3) follow Bambu Studio's PLA settings. */
  x1p1?: boolean;
  /** Bambu P2S: start / end / change G-code use the values of src/slicer/gcode/bambuP2S.ts. */
  p2s?: boolean;
  /** Start-of-print load of the first filament from the changer ({initial_extruder_nr}); inserted at {filament_load}. */
  initialLoad?: string;
  /** Second switch to the first filament later in the start G-code (Bambu P2S, after levelling); inserted at {filament_reload}. */
  initialReload?: string;
  /** Build plate types the printer ships with (Bambu style). */
  plates?: string[];
  notes?: string;
  /** Filament diameter, mm (default 1.75). */
  diameter?: number;
  /** Process defaults that replace the generic ones. */
  process?: Record<string, number | string | boolean>;
  /** User-made printers. */
  custom?: boolean;
  /** Extra machine settings (Cura definition overrides), e.g. from the classic Cura library or an imported profile. */
  overrides?: Record<string, { default_value?: unknown; value?: string }>;
  /** Print head clearance for sequential printing: head radius around the nozzle, nozzle tip to head bottom, nozzle tip to gantry (mm). */
  head?: { radius?: number; height?: number; gantry?: number };
  /** Per extruder machine overrides (nozzle offsets…). */
  extruderOverrides?: Array<Record<string, { default_value?: unknown; value?: string }>>;
}

const T0 = '{material_print_temperature_layer_0}';
const B0 = '{material_bed_temperature_layer_0}';

const MARLIN_START = `; -- start (Mesh Studio) --
M140 S${B0} ; bed
M104 S150 ; warm nozzle without oozing
G28 ; home
M190 S${B0}
M104 S${T0}
M109 S${T0}
G92 E0
G1 Z2.0 F3000
G1 X0.1 Y20 Z0.3 F5000.0 ; prime line
G1 X0.1 Y150.0 Z0.3 F1500.0 E15
G1 X0.4 Y150.0 Z0.3 F5000.0
G1 X0.4 Y20 Z0.3 F1500.0 E30
G92 E0
G1 Z2.0 F3000
`;
const MARLIN_START_ABL = MARLIN_START.replace('G28 ; home', 'G28 ; home\nG29 ; auto bed levelling (remove if your printer has none)');
const MARLIN_END = `; -- end --
G91
G1 E-2 F2700
G1 E-2 Z0.2 F2400
G1 X5 Y5 F3000
G1 Z10
G90
G1 X0 Y{machine_depth}
M106 S0
M104 S0
M140 S0
M84 X Y E
`;

const KLIPPER_START = `; -- start (Mesh Studio, Klipper) --
PRINT_START BED=${B0} EXTRUDER=${T0} HOTEND=${T0} CHAMBER={build_volume_temperature}
G92 E0
`;
const KLIPPER_END = `; -- end --
PRINT_END
`;
const CREALITY_KLIPPER_START = `; -- start (Mesh Studio, Creality OS) --
M140 S${B0}
M104 S${T0}
START_PRINT EXTRUDER_TEMP=${T0} BED_TEMP=${B0}
M190 S${B0}
M109 S${T0}
G92 E0
`;
const CREALITY_KLIPPER_END = `; -- end --
END_PRINT
`;

const BAMBU_START = (mini = false, a1 = false) => `; -- start (Mesh Studio, Bambu Lab) --
; Simplified start sequence. Bambu Studio's adds lidar flow calibration and vibration tests.
M17 X1.2 Y1.2 Z0.75 ; motor current
M220 S100
M221 S100
M140 S${B0}
M104 S140
G28 ; home
${a1 ? 'G29.2 S1 ; turn on ABL\n' : ''}M190 S${B0}
G29 ; auto bed levelling
M104 S${T0}
M109 S${T0}
M106 P3 S0 ; aux fan off
{filament_load}
G90
M83
G1 X${mini ? '-10' : '18'} Y${mini ? '-0.8' : '1.0'} Z0.8 F18000
G1 Z0.3 F1200
G1 X${mini ? '60' : '120'} E15 F1500 ; purge line
G1 X${mini ? '120' : '200'} E10 F3000
G1 Z0.6
M82
G92 E0
`;
// X1 / P1 series: the cutter (X20, Y-3) and the waste chute (X54-100, Y265) are in the same place on all of them.
// Order and moves follow Bambu Studio's "machine: X1-0.4" start G-code (20251031): lower the bed, home XY, cut the old
// filament, load from the AMS, flush into the chute, wipe, then home Z and level with a clean 140 °C nozzle.
// Left out: lidar flow calibration, vibration test, first-layer scan, and rubbing the nozzle on the plate edge.
const BAMBU_X1P1_START = `; -- start (Mesh Studio, Bambu Lab X1 / P1) --
M104 S75 ; turns the hotend fan on
G91
M17 Z0.4 ; low Z motor current while the bed moves down
G380 S2 Z30 F300
G380 S2 Z-25 F300
G1 Z5 F300
G90
M17 X1.2 Y1.2 Z0.75
M220 S100
M221 S100
M221 X0 Y0 Z0 ; soft endstops off (cutter and chute are outside the bed)
G29.1 Z0
M204 S10000
M1002 gcode_claim_action : 54
M140 S${B0}
M190 S${B0}
{pla_start_fan}
M106 P2 S100 ; aux fan cools the toolhead
M104 S${T0}
G91
G0 Z10 F1200
G90
G28 X
M975 S1
G1 X60 F12000
G1 Y245
G1 Y265 F3000
{filament_load}
M412 S1 ; filament runout detection
M83
M109 S{max(250, material_print_temperature_layer_0 - 20)} ; flush temperature
M106 P1 S0
G92 E0
G1 E50 F200 ; flush into the chute
M400
M104 S${T0}
G92 E0
G1 E50 F200
M400
M106 P1 S255
G92 E0
G1 E5 F300
M109 S{material_print_temperature_layer_0 - 20}
G92 E0
G1 E-0.5 F300
G1 X70 F9000
G1 X76 F15000
G1 X65 F15000
G1 X76 F15000
G1 X65 F15000 ; shake off the waste
G1 X80 F6000
G1 X95 F15000
G1 X80 F15000
G1 X165 F15000
M400
M1002 gcode_claim_action : 14
G1 X65 Y230 F18000
G1 Y264 F6000
G1 X100 F18000 ; wipe the nozzle
G1 X60 Y265
M104 S140 ; cool down over the chute so nothing oozes on the plate
M109 S140
G1 X100 F5000
G1 X70 F15000
G1 X100 F5000
G1 X70 F15000
G1 X100 F5000
G1 X70 F15000
G1 X100 F5000
G1 X165 F15000
M400
M106 P1 S0
M1002 gcode_claim_action : 13
G28 ; home with the clean nozzle
G29.2 S1 ; bed levelling data on
M1002 judge_flag g29_before_print_flag
M622 J1
M1002 gcode_claim_action : 1
G29
M400
M500
M623
M975 S1 ; vibration compensation on
M1002 gcode_claim_action : 0
G90
M83
G1 X18 Y1.0 Z0.8 F18000
M109 S${T0}
M106 P2 S0
M106 P3 S0
G1 Z0.2 F1200
G1 E2 F300
G1 X239 E15 F1500 ; purge line
G1 Z0.6 F1200
M82
G92 E0
`;
const BAMBU_X1P1_LOAD = `M620 M ; enable AMS manual mapping
M620 S{initial_extruder_nr}A ; load the first filament (AMS)
M109 S${T0}
G1 X120 F12000
G1 X20 Y50 F12000
G1 Y-3 ; cut the old filament
T{initial_extruder_nr}
G1 X54 F12000
G1 Y265
M400
M621 S{initial_extruder_nr}A
M620.1 E F523 T{min(300, material_print_temperature_layer_0 + 20)}`;
const BAMBU_END = `; -- end --
M400
G92 E0
G1 E-0.8 F1800
G1 Z{machine_height} F600 ; move away (clamped by firmware)
M140 S0
M104 S0
M106 S0
M106 P2 S0
M106 P3 S0
G1 X65 Y245 F12000 ; park
M400
M84
`;
// P2S: ported from Bambu Studio's "Bambu Lab P2S 0.4 nozzle template" machine_start (2026/10/20), machine_end
// (2026/07/29) and change_filament (2026/05/15) G-code, resources/profiles/BBL/machine (master, 2026-10-31).
// Unlike the X1 / P1 the P2S firmware does the chute, cutter and wiper moves itself (G150.x, G130, M620.10/.11),
// so the sequence keeps Bambu's commands and only fills in values Mesh Studio knows (src/slicer/gcode/bambuP2S.ts).
// Checked against a P2S .gcode.3mf from Bambu Studio 2.9.2 (same commands, in the same order).
// Left out: the obstacle scan under the bed for prints of 145 mm and taller, and "hold chamber temperature".
// Bed levelling probes the first-layer area plus 1.8 mm, as Bambu does: {level_box} is filled in by postprocess
// once that area is known (the whole plate when it is not).
const BAMBU_P2S_START = `; -- start (Mesh Studio, Bambu Lab P2S) --
M140 S${B0} ; heat the bed first
M993 A0 B0 C0 ; nozzle camera detection off
M400
M17 ; start sound
M400 S1
M1006 S1
M1006 A53 B9 L50 C53 D9 M50 E53 F9 N50
M1006 A56 B9 L50 C56 D9 M50 E56 F9 N50
M1006 A61 B9 L50 C61 D9 M50 E61 F9 N50
M1006 A53 B9 L50 C53 D9 M50 E53 F9 N50
M1006 A56 B9 L50 C56 D9 M50 E56 F9 N50
M1006 A61 B18 L50 C61 D18 M50 E61 F18 N50
M1006 W
M620 M ; enable AMS remapping
G389
G91
G380 S2 Z22 F1200 ; move off the Z end stop
G380 S2 Z-12 F1200
G90
M204 S10000
M630 S0 P1
G90
M17 D ; default motor current
M960 S5 P1 ; logo lamp on
G90
M220 S100
M1002 set_gcode_claim_speed_level: 5
M221 S100
M73.2 R1.0
G29.1 Z0 ; clear the Z trim
M983.1 M1
M982.2 S1 ; motor noise reduction on
M983.4 S0
M9714 A0
{bambu_airduct}
M1002 gcode_claim_action : 2
M1002 set_filament_type:{filament_type}
M104 S140 A
G29.2 S0
M1002 gcode_claim_action : 13
G28 X T300 ; home X / Y
G150.1 F8000 ; wipe the nozzle mouth
G150.3 ; to the waste chute
M972 S24 P0
M972 S26 P0 C0
M972 S42 P0 T5000
G150.1 F8000
G90
G1 X128 Y128 F30000
G28 Z P0 T400 ; home Z
M400
M1002 gcode_claim_action : 11
M104 S{material_print_temperature_layer_0 - 80} A
M972 S19 P0 T5000 ; build plate detection
M400
M211 X0 Y0 Z0 ; soft end stops off (chute and wiper are outside the plate)
M975 S1 ; input shaping on
G29.2 S0
G150.3
{filament_load}
M104 S${T0}
M400
M106 P1 S0
M400
G29.2 S1
M975 S1
M1002 judge_flag extrude_cali_flag
M622 J0
M983.3 F{flow_cali_f} A0.4 ; dynamic extrusion compensation
M623
M622 J1
M1002 set_filament_type:{filament_type}
M1002 gcode_claim_action : 8
M109 S{material_print_temperature}
G90
M83
M983.3 F{flow_cali_f} A0.4
M400
M106 P1 S255
M400 S5
M106 P1 S0
G150.3
M623
M622 J2
M1002 set_filament_type:{filament_type}
M1002 gcode_claim_action : 8
M109 S{material_print_temperature}
G90
M83
M983.3 F{flow_cali_f} A0.4
M400
M106 P1 S255
M400 S5
M106 P1 S0
G150.3
M623
{bambu_retract_before_wipe}
G150.2
G150.1 F8000
G150.2
G150.1 F8000
G91
G1 Y-16 F12000 ; away from the waste chute
G90
M400
M104 S{material_print_temperature_layer_0 - 80} A
M1002 gcode_claim_action : 14
G150 T${T0} ; wipe the nozzle
M400
{bambu_wipe_temp}
G91
G1 Z5 F1200
G90
M400
G150.1
M1002 gcode_claim_action : 3 ; mechanical mode sweep (vibration test)
G90
G1 X128 Y128 F20000
G1 Z5 F1200
M400 P200
M970.3 Q1 A5 K0 O1
M974 S2 P0
M975 S1
M970.3 Q1 A5 K0 L0 T15 O3 F1 U2
M970.3 Q0 A7 K0 O1
M970.2 Q0 K1 W74 Z0.01
M974 S2 P0
M975 S1
M400
M1002 gcode_claim_action : 54
M190 S${B0}
M109 S140 A
M106 S0
M1002 judge_flag g29_before_print_flag
M622 J1
M1002 gcode_claim_action : 1
G29 A1 {level_box} ; bed levelling (first-layer area)
M400
M623
M622 J2
M1002 gcode_claim_action : 1
G29 A2 {level_box}
M400
M623
M622 J0
G28
M623
G29.2 S1
G28
M985.1 U0 E2
M985.1 U1 E2
M104 S${T0} A
G150.3 ; wait at the waste chute
M190 S${B0}
M960 S1 P0 ; lasers off
M960 S2 P0
M106 S0
M1002 gcode_claim_action : 255
M400
M975 S1
M211 X0 Y0 Z0
G91
G1 Z6 F1200
G90
{filament_reload}
{bambu_z_trim}
M1002 gcode_claim_action : 51
G29.2 S1 ; Z compensation on
G90
M83
M400 P50
M500 D1
M400 S3
M109 S${T0}
G0 X100 Y0 F24000
M400
G130 O0 X100 Y-0.2 Z0.6 F{load_line_f} L40 E12 D4 ; nozzle load line
G90
M83
G1 Z1
M400
M1002 gcode_claim_action : 0
G29.99
{bambu_detect}
M620.6 I{initial_extruder_nr} W1 ; AMS air printing detection
M1010 Q0 B0.023 S0.01
M1010 Q1 B0.005 S0.01
M1010.1 S1
M82
G92 E0
`;
// The AMS load of the first filament (P2S start G-code "prepare print temperature and material").
const BAMBU_P2S_LOAD = `M620.10 A0 F{flush_f} H{machine_nozzle_size} T{min(300, material_print_temperature_layer_0 + 20)} P${T0} S1
M620.10 A1 F{flush_f} H{machine_nozzle_size} T{min(300, material_print_temperature_layer_0 + 20)} P${T0} S1
M620.11 P0 L0 I{initial_extruder_nr} E0
M620.11 K0 I{initial_extruder_nr} R0
M620 S{initial_extruder_nr}A ; load the first filament (AMS)
M1002 gcode_claim_action : 4
M1002 set_filament_type:UNKNOWN
M400
T{initial_extruder_nr}
M400
M628 S0
M629
M400
M1002 set_filament_type:{filament_type}
M621 S{initial_extruder_nr}A`;
const BAMBU_P2S_RELOAD = `M1002 set_filament_type:{filament_type}
M620 S{initial_extruder_nr}A ; switch to the first filament again
M400
T{initial_extruder_nr}
M400
M628 S0
M629
M400
M621 S{initial_extruder_nr}A`;
const BAMBU_P2S_END = `; -- end (Bambu Lab P2S) --
M1003 S0
M400
G92 E0
M211 Z1
G90
G1 Z{end_lift_small} F900 ; lower the bed a little
M1002 judge_flag timelapse_record_flag
M622 J1
G150.3
M400
M991 S0 P-1 ; end the smooth timelapse at a safe position
M400 S5
M623
G90
G1 Z{end_lift} F900
M140 S0 ; bed off
M106 S0
M106 P2 S0
M106 P3 S0
M106 P10 S0
M620 S65535 ; pull the filament back into the AMS
T65535
G150.1 F8000
M621 S65535
G150.3
M104 S0 ; hotend off
M400
M17 S
M17 Z0.4 ; low Z current in case something is under the bed
G1 Z{end_park} F600
G1 Z{end_park_settle}
M400 P100
M17 R
M220 S100
M201.2 K1.0
M73.2 R1.0
M1015.3 S0 ; clog detection off
M1015.4 S0 K0 ; air printing detection off
M622.1 S0 ; air filtration after the print, when set on the printer
M1002 judge_flag print_finish_air_filt_flag
M622 J1
M1002 gcode_claim_action : 66
M145 P1
M106 P2 S255
M400 S180
M106 P2 S0
M623
M622 J2
M1002 gcode_claim_action : 66
M145 P0
M106 P3 S255
M400 S180
M106 P3 S0
M623
M17 ; finish sound
M400 S1
M1006 S1
M1006 A53 B10 L50 C53 D10 M50 E53 F10 N50
M1006 A57 B10 L50 C57 D10 M50 E57 F10 N50
M1006 A0 B15 L0 C0 D15 M0 E0 F15 N0
M1006 A53 B10 L50 C53 D10 M50 E53 F10 N50
M1006 A57 B10 L50 C57 D10 M50 E57 F10 N50
M1006 A0 B15 L0 C0 D15 M0 E0 F15 N0
M1006 A48 B10 L50 C48 D10 M50 E48 F10 N50
M1006 A0 B15 L0 C0 D15 M0 E0 F15 N0
M1006 A60 B10 L50 C60 D10 M50 E60 F10 N50
M1006 W
M400
M18
`;
const BAMBU_P2S_CHANGE = `; -- filament change to slot {next} (Bambu Lab P2S) --
M620 S{next}A
M204 S9000
G1 Z{z_lift} F1200
M400
M106 P1 S0
M620.10 A0 F{prev_flush_f} L{flush} H{machine_nozzle_size} T{prev_flush_temp} P{prev_temp} S1
M620.10 A1 F{next_flush_f} L{flush} H{machine_nozzle_size} T{next_flush_temp} P{next_temp} S1
M620.11 P0 L0 I{prev} E0
M620.11 K0 I{prev} R0
T{next}
M1002 set_filament_type:{next_type}
M400
M83
M620.10 R2
M628 S0
M629
M400
M983.3 F{next_cali_f} A0.4 R2
M400
G1 Y247 F30000
G1 Y217 F18000
G1 Z{z_lift} F3000
M204 S10000
M621 S{next}A
M622.1 S0
M1002 judge_flag powerloss_resume_flag
M622 J1
M983.3 F{next_cali_f} A0.4 R2
M400
G1 Y247 F30000
G1 Y217 F18000
G1 Z{z_lift} F3000
M204 S10000
M1002 set_flag powerloss_resume_flag=0
M623
{next_detect}
M620.6 I{next} W1
G1 Y256 F18000
`;
// The P2S does not take the Cool Plate or the 3D Effect Plate (Bambu Studio: not_support_bed_type).
const BAMBU_P2S_PLATES = ['Textured PEI Plate', 'Smooth PEI / High Temp Plate', 'Cool Plate SuperTack', 'Engineering Plate'];

// AMS / AMS lite filament change, modelled on the community Bambu "change_filament_gcode":
// cut and retract at the chute, load the next slot, flush into the chute, wipe, resume.
const BAMBU_CHANGE = `; -- filament change to slot {next} (experimental) --
M620 S{next}A
M204 S9000
G1 Z{z_lift} F1200
G1 X70 F21000
G1 Y245
G1 Y265 F3000
M400
M106 P1 S0
M106 P2 S0
M104 S{next_temp}
M620.1 E F523 T{next_temp}
T{next}
M620.1 E F523 T{next_temp}
M109 S{next_temp}
G92 E0
G1 E{flush} F523 ; flush the old colour into the chute
M400
M106 P1 S178
M400 S3
G1 X80 F15000 ; wipe
G1 X60 F15000
G1 X80 F15000
G1 X60 F15000
G1 Y245 F3000
G92 E0
M621 S{next}A
M204 S10000
`;

const PRUSA_START = (model: string) => `; -- start (Mesh Studio, Prusa) --
M862.3 P "${model}" ; printer model check
M17
M140 S${B0}
M104 S170
G28 ; home
G29 ; mesh bed levelling
M104 S${T0}
M190 S${B0}
M109 S${T0}
G92 E0
G1 Z0.2 F720
G1 X0 Y-4 F12000
G1 E2 F2400
G1 X60 E9 F1000 ; purge line
G1 X100 E12.5 F1000
G92 E0
`;
const PRUSA_END = `; -- end --
G1 E-1 F2100
G1 Z{min(machine_height, 220)} F720
G1 X241 Y170 F3600
M104 S0
M140 S0
M107
M84
`;

const REPRAP_START = `; -- start (Mesh Studio, RepRapFirmware) --
M140 S${B0}
M104 S${T0}
G28
M190 S${B0}
M109 S${T0}
G29 S1
G92 E0
`;

type Defaults = 'start' | 'end' | 'nozzles' | 'nozzle' | 'toolheads' | 'flavor' | 'speed' | 'travel' | 'accel' | 'maxFlow' | 'directDrive';
type P = Omit<PrinterPreset, Defaults> & Partial<Pick<PrinterPreset, Defaults>>;

const ALL_NOZZLES = [0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1.0, 1.2];

function defaultPlatesFor(x: P): string[] {
  if (x.plates?.length) return [...x.plates];
  const b = (x.brand || '').toLowerCase();
  if (b.includes('bcn3d')) return ['Glass Plate (Standard)', 'Glass Plate + Magigoo', 'Glass Plate + Glue Stick'];
  if (b.includes('bambu')) {
    return /a1/i.test(x.model)
      ? ['Textured PEI Plate', 'Smooth PEI Plate', 'Cool Plate SuperTack']
      : ['Textured PEI Plate', 'Smooth PEI / High Temp Plate', 'Cool Plate SuperTack', 'Cool Plate', 'Engineering Plate'];
  }
  if (b.includes('prusa')) return ['Smooth PEI Sheet', 'Textured Powder-Coated Sheet', 'Satin Powder-Coated Sheet'];
  if (b.includes('anycubic')) return ['Textured PEI Spring Steel', 'Smooth PEI Plate'];
  if (b.includes('creality')) return ['Textured PEI Plate', 'Smooth PEI Plate', 'Glass Plate'];
  return ['Textured PEI Plate', 'Smooth PEI Plate', 'Glass Plate'];
}

function p(x: P): PrinterPreset {
  const fw = x.firmware;
  const nozzles = [...new Set([...ALL_NOZZLES, ...(x.nozzles ?? [])])].sort((a, b) => a - b);
  const plates = defaultPlatesFor(x);
  return {
    nozzle: 0.4,
    flavor: fw === 'griffin' ? 'Griffin' : fw === 'reprap' ? 'RepRap (RepRap)' : 'RepRap (Marlin/Sprinter)',
    toolheads: 1,
    directDrive: true,
    speed: x.kinematics === 'corexy' ? 300 : 150,
    travel: x.kinematics === 'corexy' ? 500 : 200,
    accel: x.kinematics === 'corexy' ? 10000 : 2000,
    maxFlow: x.kinematics === 'corexy' ? 24 : 12,
    start: fw === 'klipper' ? KLIPPER_START : fw === 'prusa' ? PRUSA_START(x.model) : fw === 'reprap' ? REPRAP_START : MARLIN_START_ABL,
    end: fw === 'klipper' ? KLIPPER_END : fw === 'prusa' ? PRUSA_END : MARLIN_END,
    heatedBed: true,
    ...x,
    nozzles,
    plates,
  };
}

const AMS: MultiMaterial = { kind: 'AMS', slots: 4, maxUnits: 4, shareNozzle: true };
const AMS2: MultiMaterial = { kind: 'AMS 2 Pro / AMS HT', slots: 4, maxUnits: 4, shareNozzle: true };
const AMS_LITE: MultiMaterial = { kind: 'AMS lite', slots: 4, maxUnits: 1, shareNozzle: true };
const MMU3: MultiMaterial = { kind: 'MMU3', slots: 5, maxUnits: 1, shareNozzle: true };
const CFS: MultiMaterial = { kind: 'CFS', slots: 4, maxUnits: 4, shareNozzle: true };
const ACE: MultiMaterial = { kind: 'ACE Pro', slots: 4, maxUnits: 2, shareNozzle: true };
const QBOX: MultiMaterial = { kind: 'QIDI Box', slots: 4, maxUnits: 4, shareNozzle: true };
const IFS: MultiMaterial = { kind: 'IFS', slots: 4, maxUnits: 1, shareNozzle: true };
const CANVAS: MultiMaterial = { kind: 'CANVAS', slots: 4, maxUnits: 1, shareNozzle: true };

const BAMBU_PLATES = ['Textured PEI Plate', 'Smooth PEI / High Temp Plate', 'Cool Plate SuperTack', 'Cool Plate', 'Engineering Plate'];
const BAMBU_A1_PLATES = ['Textured PEI Plate', 'Smooth PEI Plate', 'Cool Plate SuperTack'];
const bambu = (x: Omit<P, 'brand' | 'firmware' | 'kinematics'> & { kinematics?: Kinematics; mini?: boolean; a1?: boolean; x1p1?: boolean; p2s?: boolean }): PrinterPreset =>
  p({
    brand: 'Bambu Lab',
    firmware: 'bambu',
    kinematics: x.kinematics ?? 'corexy',
    start: x.p2s ? BAMBU_P2S_START : x.x1p1 ? BAMBU_X1P1_START : BAMBU_START(!!x.mini, !!x.a1),
    end: x.p2s ? BAMBU_P2S_END : BAMBU_END,
    toolChange: x.p2s ? BAMBU_P2S_CHANGE : BAMBU_CHANGE,
    // A1 and H2 have other cutter and chute positions: no T here until their sequence is checked against real Bambu Studio files.
    initialLoad: x.p2s ? BAMBU_P2S_LOAD : x.x1p1 ? BAMBU_X1P1_LOAD : 'M620 M ; enable AMS manual mapping\nM620 S{initial_extruder_nr}A ; load the first filament (AMS)\nM621 S{initial_extruder_nr}A',
    ...(x.p2s ? { initialReload: BAMBU_P2S_RELOAD } : {}),
    plates: x.p2s ? BAMBU_P2S_PLATES : x.a1 ? BAMBU_A1_PLATES : BAMBU_PLATES,
    speed: 500,
    travel: 500,
    accel: 10000,
    maxFlow: 28,
    nozzles: [0.2, 0.4, 0.6, 0.8],
    ...x,
  });

export const PRINTERS: PrinterPreset[] = [
  { ...W50, nozzles: [...new Set([...ALL_NOZZLES, ...W50.nozzles])].sort((a, b) => a - b), plates: ['Glass Plate (Standard)', 'Glass Plate + Magigoo', 'Glass Plate + Glue Stick'] },
  // ---------------- Bambu Lab
  bambu({ x1p1: true, id: 'bambu-x1c', model: 'X1 Carbon', bed: [256, 256], height: 256, enclosure: 'enclosed', mm: AMS, accel: 20000 }),
  bambu({ x1p1: true, id: 'bambu-x1e', model: 'X1E', bed: [256, 256], height: 256, enclosure: 'heated', chamberMax: 60, mm: AMS, accel: 20000 }),
  bambu({ x1p1: true, id: 'bambu-p1s', model: 'P1S', bed: [256, 256], height: 256, enclosure: 'enclosed', mm: AMS }),
  bambu({ x1p1: true, id: 'bambu-p1p', model: 'P1P', bed: [256, 256], height: 256, enclosure: 'open', mm: AMS }),
  bambu({ p2s: true, id: 'bambu-p2s', model: 'P2S', bed: [256, 256], height: 256, enclosure: 'enclosed', mm: AMS2, accel: 20000 }),
  bambu({ id: 'bambu-a1', model: 'A1', bed: [256, 256], height: 256, kinematics: 'bedslinger', enclosure: 'open', mm: AMS_LITE, a1: true, accel: 10000 }),
  bambu({ id: 'bambu-a1mini', model: 'A1 mini', bed: [180, 180], height: 180, kinematics: 'bedslinger', enclosure: 'open', mm: AMS_LITE, mini: true, a1: true, accel: 10000 }),
  bambu({ id: 'bambu-h2d', model: 'H2D (dual nozzle)', bed: [325, 320], height: 325, enclosure: 'heated', chamberMax: 65, toolheads: 2, mm: AMS2, accel: 20000, notes: 'Both nozzles: 300 × 320 mm usable.' }),
  bambu({ id: 'bambu-h2s', model: 'H2S', bed: [340, 320], height: 340, enclosure: 'heated', chamberMax: 65, mm: AMS2, accel: 20000 }),

  // ---------------- Prusa Research
  p({ id: 'prusa-core-one', brand: 'Prusa', model: 'CORE One', bed: [250, 220], height: 270, firmware: 'prusa', kinematics: 'corexy', enclosure: 'enclosed', mm: MMU3, speed: 300, travel: 400, accel: 8000, maxFlow: 24, plates: ['Smooth PEI', 'Textured PEI', 'Satin'] }),
  p({ id: 'prusa-mk4s', brand: 'Prusa', model: 'MK4S', bed: [250, 210], height: 220, firmware: 'prusa', kinematics: 'bedslinger', mm: MMU3, speed: 250, travel: 300, accel: 4000, maxFlow: 20, plates: ['Smooth PEI', 'Textured PEI', 'Satin'] }),
  p({ id: 'prusa-mk4', brand: 'Prusa', model: 'MK4', bed: [250, 210], height: 220, firmware: 'prusa', kinematics: 'bedslinger', mm: MMU3, speed: 200, travel: 300, accel: 4000, maxFlow: 15, plates: ['Smooth PEI', 'Textured PEI', 'Satin'] }),
  p({ id: 'prusa-mk3s', brand: 'Prusa', model: 'MK3S+', bed: [250, 210], height: 210, firmware: 'prusa', kinematics: 'bedslinger', mm: MMU3, speed: 120, travel: 180, accel: 1250, maxFlow: 11 }),
  p({ id: 'prusa-mini', brand: 'Prusa', model: 'MINI+', bed: [180, 180], height: 180, firmware: 'prusa', kinematics: 'bedslinger', directDrive: false, speed: 120, travel: 180, accel: 1250, maxFlow: 11 }),
  p({ id: 'prusa-xl', brand: 'Prusa', model: 'XL (1–5 toolheads)', bed: [360, 360], height: 360, firmware: 'prusa', kinematics: 'toolchanger', toolheads: 5, speed: 250, travel: 400, accel: 5000, maxFlow: 20 }),

  // ---------------- Creality
  p({ id: 'creality-k2plus', brand: 'Creality', model: 'K2 Plus', bed: [350, 350], height: 350, firmware: 'klipper', kinematics: 'corexy', enclosure: 'heated', chamberMax: 60, mm: CFS, start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 600, travel: 600, accel: 20000, maxFlow: 32 }),
  p({ id: 'creality-k2pro', brand: 'Creality', model: 'K2 Pro', bed: [300, 300], height: 300, firmware: 'klipper', kinematics: 'corexy', enclosure: 'heated', chamberMax: 60, mm: CFS, start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 600, travel: 600, accel: 20000, maxFlow: 32 }),
  p({ id: 'creality-k1max', brand: 'Creality', model: 'K1 Max', bed: [300, 300], height: 300, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 600, travel: 600, accel: 20000, maxFlow: 32 }),
  p({ id: 'creality-k1c', brand: 'Creality', model: 'K1C', bed: [220, 220], height: 250, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', mm: CFS, start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 600, travel: 600, accel: 20000, maxFlow: 32 }),
  p({ id: 'creality-k1', brand: 'Creality', model: 'K1', bed: [220, 220], height: 250, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 600, travel: 600, accel: 20000, maxFlow: 32 }),
  p({ id: 'creality-hi', brand: 'Creality', model: 'Hi (Combo)', bed: [260, 260], height: 300, firmware: 'klipper', kinematics: 'bedslinger', mm: CFS, start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 500, travel: 500, accel: 12000, maxFlow: 28 }),
  p({ id: 'creality-ender3v3', brand: 'Creality', model: 'Ender-3 V3 (CoreXZ)', bed: [220, 220], height: 250, firmware: 'klipper', kinematics: 'corexz', start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 600, travel: 600, accel: 20000, maxFlow: 24 }),
  p({ id: 'creality-ender3v3ke', brand: 'Creality', model: 'Ender-3 V3 KE', bed: [220, 220], height: 240, firmware: 'klipper', kinematics: 'bedslinger', start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 500, travel: 500, accel: 8000, maxFlow: 20 }),
  p({ id: 'creality-ender3v3se', brand: 'Creality', model: 'Ender-3 V3 SE', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', speed: 250, travel: 250, accel: 2500, maxFlow: 15 }),
  p({ id: 'creality-ender3v3plus', brand: 'Creality', model: 'Ender-3 V3 Plus', bed: [300, 300], height: 330, firmware: 'klipper', kinematics: 'corexz', start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 600, travel: 600, accel: 20000, maxFlow: 24 }),
  p({ id: 'creality-ender3s1pro', brand: 'Creality', model: 'Ender-3 S1 Pro', bed: [220, 220], height: 270, firmware: 'marlin', kinematics: 'bedslinger', speed: 150, travel: 180, accel: 1000, maxFlow: 12 }),
  p({ id: 'creality-ender3v2', brand: 'Creality', model: 'Ender-3 V2 / Neo', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', directDrive: false, start: MARLIN_START, speed: 100, travel: 150, accel: 500, maxFlow: 10 }),
  p({ id: 'creality-ender3', brand: 'Creality', model: 'Ender-3 / Pro', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', directDrive: false, start: MARLIN_START, speed: 80, travel: 150, accel: 500, maxFlow: 10 }),
  p({ id: 'creality-ender5s1', brand: 'Creality', model: 'Ender-5 S1', bed: [220, 220], height: 280, firmware: 'marlin', kinematics: 'corexy', speed: 250, travel: 250, accel: 2000, maxFlow: 15 }),
  p({ id: 'creality-cr10se', brand: 'Creality', model: 'CR-10 SE', bed: [220, 220], height: 265, firmware: 'klipper', kinematics: 'bedslinger', start: CREALITY_KLIPPER_START, end: CREALITY_KLIPPER_END, speed: 500, travel: 500, accel: 10000, maxFlow: 20 }),

  // ---------------- Elegoo
  p({ id: 'elegoo-cc', brand: 'Elegoo', model: 'Centauri Carbon', bed: [256, 256], height: 256, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', mm: CANVAS, speed: 500, travel: 500, accel: 20000, maxFlow: 28, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'elegoo-n4', brand: 'Elegoo', model: 'Neptune 4', bed: [225, 225], height: 265, firmware: 'klipper', kinematics: 'bedslinger', speed: 500, travel: 500, accel: 10000, maxFlow: 20, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'elegoo-n4pro', brand: 'Elegoo', model: 'Neptune 4 Pro', bed: [225, 225], height: 265, firmware: 'klipper', kinematics: 'bedslinger', speed: 500, travel: 500, accel: 10000, maxFlow: 20, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'elegoo-n4plus', brand: 'Elegoo', model: 'Neptune 4 Plus', bed: [320, 320], height: 385, firmware: 'klipper', kinematics: 'bedslinger', speed: 500, travel: 500, accel: 8000, maxFlow: 20, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'elegoo-n4max', brand: 'Elegoo', model: 'Neptune 4 Max', bed: [420, 420], height: 480, firmware: 'klipper', kinematics: 'bedslinger', speed: 500, travel: 500, accel: 6000, maxFlow: 20, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'elegoo-n3pro', brand: 'Elegoo', model: 'Neptune 3 Pro', bed: [225, 225], height: 280, firmware: 'marlin', kinematics: 'bedslinger', speed: 150, travel: 180, accel: 1000, maxFlow: 12 }),

  // ---------------- Anycubic
  p({ id: 'anycubic-kobra-s1', brand: 'Anycubic', model: 'Kobra S1 (Combo)', bed: [250, 250], height: 250, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', mm: ACE, speed: 600, travel: 600, accel: 20000, maxFlow: 32, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'anycubic-kobra3v2', brand: 'Anycubic', model: 'Kobra 3 V2 (Combo)', bed: [255, 255], height: 260, firmware: 'klipper', kinematics: 'bedslinger', mm: ACE, speed: 600, travel: 600, accel: 20000, maxFlow: 28, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'anycubic-kobra3', brand: 'Anycubic', model: 'Kobra 3 (Combo)', bed: [250, 250], height: 260, firmware: 'klipper', kinematics: 'bedslinger', mm: ACE, speed: 500, travel: 500, accel: 10000, maxFlow: 24, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'anycubic-kobra3max', brand: 'Anycubic', model: 'Kobra 3 Max', bed: [420, 420], height: 500, firmware: 'klipper', kinematics: 'bedslinger', mm: ACE, speed: 500, travel: 500, accel: 8000, maxFlow: 24, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'anycubic-kobra2', brand: 'Anycubic', model: 'Kobra 2', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', speed: 250, travel: 250, accel: 2500, maxFlow: 15 }),
  p({ id: 'anycubic-kobra2neo', brand: 'Anycubic', model: 'Kobra 2 Neo', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', speed: 250, travel: 250, accel: 2500, maxFlow: 15 }),
  p({ id: 'anycubic-kobra2pro', brand: 'Anycubic', model: 'Kobra 2 Pro', bed: [220, 220], height: 250, firmware: 'klipper', kinematics: 'bedslinger', speed: 500, travel: 500, accel: 10000, maxFlow: 20, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'anycubic-kobra2plus', brand: 'Anycubic', model: 'Kobra 2 Plus', bed: [320, 320], height: 400, firmware: 'klipper', kinematics: 'bedslinger', speed: 500, travel: 500, accel: 8000, maxFlow: 20, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'anycubic-kobra2max', brand: 'Anycubic', model: 'Kobra 2 Max', bed: [420, 420], height: 500, firmware: 'klipper', kinematics: 'bedslinger', speed: 500, travel: 500, accel: 6000, maxFlow: 20, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'anycubic-kobra', brand: 'Anycubic', model: 'Kobra', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', speed: 150, travel: 180, accel: 1500, maxFlow: 12 }),
  p({ id: 'anycubic-kobra-neo', brand: 'Anycubic', model: 'Kobra Neo', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', speed: 150, travel: 180, accel: 1500, maxFlow: 12 }),
  p({ id: 'anycubic-kobra-go', brand: 'Anycubic', model: 'Kobra Go', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', directDrive: false, speed: 120, travel: 150, accel: 1000, maxFlow: 10 }),
  p({ id: 'anycubic-kobra-plus', brand: 'Anycubic', model: 'Kobra Plus', bed: [300, 300], height: 350, firmware: 'marlin', kinematics: 'bedslinger', directDrive: false, speed: 150, travel: 180, accel: 1000, maxFlow: 12 }),
  p({ id: 'anycubic-kobra-max', brand: 'Anycubic', model: 'Kobra Max', bed: [400, 400], height: 450, firmware: 'marlin', kinematics: 'bedslinger', directDrive: false, speed: 150, travel: 180, accel: 1000, maxFlow: 12 }),

  // ---------------- QIDI
  p({ id: 'qidi-plus4', brand: 'QIDI', model: 'Plus4', bed: [305, 305], height: 280, firmware: 'klipper', kinematics: 'corexy', enclosure: 'heated', chamberMax: 65, mm: QBOX, speed: 600, travel: 600, accel: 20000, maxFlow: 32 }),
  p({ id: 'qidi-q1pro', brand: 'QIDI', model: 'Q1 Pro', bed: [245, 245], height: 240, firmware: 'klipper', kinematics: 'corexy', enclosure: 'heated', chamberMax: 60, speed: 600, travel: 600, accel: 20000, maxFlow: 28 }),
  p({ id: 'qidi-xplus3', brand: 'QIDI', model: 'X-Plus 3', bed: [280, 280], height: 270, firmware: 'klipper', kinematics: 'corexy', enclosure: 'heated', chamberMax: 60, speed: 600, travel: 600, accel: 20000, maxFlow: 28 }),
  p({ id: 'qidi-xmax3', brand: 'QIDI', model: 'X-Max 3', bed: [325, 325], height: 315, firmware: 'klipper', kinematics: 'corexy', enclosure: 'heated', chamberMax: 60, speed: 600, travel: 600, accel: 20000, maxFlow: 28 }),
  p({ id: 'qidi-xsmart3', brand: 'QIDI', model: 'X-Smart 3', bed: [175, 180], height: 170, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', speed: 500, travel: 500, accel: 20000, maxFlow: 24 }),

  // ---------------- Voron & open source
  p({ id: 'voron-24-350', brand: 'Voron', model: 'Voron 2.4 350', bed: [350, 350], height: 340, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', speed: 300, travel: 500, accel: 10000, maxFlow: 24 }),
  p({ id: 'voron-24-300', brand: 'Voron', model: 'Voron 2.4 300', bed: [300, 300], height: 280, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', speed: 300, travel: 500, accel: 10000, maxFlow: 24 }),
  p({ id: 'voron-24-250', brand: 'Voron', model: 'Voron 2.4 250', bed: [250, 250], height: 230, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', speed: 300, travel: 500, accel: 10000, maxFlow: 24 }),
  p({ id: 'voron-trident-300', brand: 'Voron', model: 'Trident 300', bed: [300, 300], height: 250, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', speed: 300, travel: 500, accel: 10000, maxFlow: 24 }),
  p({ id: 'voron-trident-250', brand: 'Voron', model: 'Trident 250', bed: [250, 250], height: 250, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', speed: 300, travel: 500, accel: 10000, maxFlow: 24 }),
  p({ id: 'voron-02', brand: 'Voron', model: 'Voron 0.2', bed: [120, 120], height: 120, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', speed: 300, travel: 400, accel: 10000, maxFlow: 20 }),
  p({ id: 'ratrig-vcore4-400', brand: 'RatRig', model: 'V-Core 4 400', bed: [400, 400], height: 400, firmware: 'klipper', kinematics: 'corexy', speed: 400, travel: 500, accel: 15000, maxFlow: 30 }),

  // ---------------- Sovol
  p({ id: 'sovol-sv08', brand: 'Sovol', model: 'SV08', bed: [350, 350], height: 345, firmware: 'klipper', kinematics: 'corexy', speed: 500, travel: 700, accel: 20000, maxFlow: 28 }),
  p({ id: 'sovol-sv07', brand: 'Sovol', model: 'SV07', bed: [220, 220], height: 250, firmware: 'klipper', kinematics: 'bedslinger', speed: 500, travel: 500, accel: 8000, maxFlow: 20 }),
  p({ id: 'sovol-sv06plus', brand: 'Sovol', model: 'SV06 Plus', bed: [300, 300], height: 340, firmware: 'marlin', kinematics: 'bedslinger', speed: 150, travel: 180, accel: 1000, maxFlow: 15 }),
  p({ id: 'sovol-sv06', brand: 'Sovol', model: 'SV06', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', speed: 150, travel: 180, accel: 1000, maxFlow: 15 }),

  // ---------------- FlashForge
  p({ id: 'flashforge-ad5x', brand: 'FlashForge', model: 'AD5X', bed: [220, 220], height: 220, firmware: 'klipper', kinematics: 'corexy', mm: IFS, speed: 600, travel: 600, accel: 20000, maxFlow: 32, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'flashforge-5mpro', brand: 'FlashForge', model: 'Adventurer 5M Pro', bed: [220, 220], height: 220, firmware: 'klipper', kinematics: 'corexy', enclosure: 'enclosed', speed: 600, travel: 600, accel: 20000, maxFlow: 32, start: MARLIN_START_ABL, end: MARLIN_END }),
  p({ id: 'flashforge-5m', brand: 'FlashForge', model: 'Adventurer 5M', bed: [220, 220], height: 220, firmware: 'klipper', kinematics: 'corexy', speed: 600, travel: 600, accel: 20000, maxFlow: 32, start: MARLIN_START_ABL, end: MARLIN_END }),

  // ---------------- Others
  p({ id: 'snapmaker-u1', brand: 'Snapmaker', model: 'U1 (4 toolheads)', bed: [270, 270], height: 270, firmware: 'klipper', kinematics: 'toolchanger', toolheads: 4, speed: 500, travel: 500, accel: 20000, maxFlow: 28 }),
  p({ id: 'snapmaker-j1', brand: 'Snapmaker', model: 'J1 / J1s (IDEX)', bed: [300, 200], height: 200, firmware: 'marlin', kinematics: 'idex', toolheads: 2, speed: 350, travel: 350, accel: 10000, maxFlow: 20 }),
  p({ id: 'ultimaker-s5', brand: 'UltiMaker', model: 'S5', bed: [330, 240], height: 300, firmware: 'griffin', kinematics: 'corexy', toolheads: 2, directDrive: false, speed: 150, travel: 250, accel: 3000, maxFlow: 15, start: '; start handled by the printer (Griffin)\nG92 E0\n', end: '; end handled by the printer\n' }),
  p({ id: 'ultimaker-s3', brand: 'UltiMaker', model: 'S3', bed: [230, 190], height: 200, firmware: 'griffin', kinematics: 'corexy', toolheads: 2, directDrive: false, speed: 150, travel: 250, accel: 3000, maxFlow: 15, start: '; start handled by the printer (Griffin)\nG92 E0\n', end: '; end handled by the printer\n' }),
  p({ id: 'raise3d-pro3', brand: 'Raise3D', model: 'Pro3', bed: [300, 300], height: 300, firmware: 'marlin', kinematics: 'corexy', toolheads: 2, enclosure: 'enclosed', speed: 150, travel: 300, accel: 2000, maxFlow: 15 }),
  p({ id: 'artillery-x4plus', brand: 'Artillery', model: 'Sidewinder X4 Plus', bed: [300, 300], height: 400, firmware: 'klipper', kinematics: 'bedslinger', speed: 500, travel: 500, accel: 7000, maxFlow: 20 }),
  p({ id: 'artillery-x2', brand: 'Artillery', model: 'Sidewinder X2', bed: [300, 300], height: 400, firmware: 'marlin', kinematics: 'bedslinger', speed: 120, travel: 150, accel: 800, maxFlow: 12 }),
  p({ id: 'kingroon-klp1', brand: 'Kingroon', model: 'KLP1', bed: [210, 210], height: 210, firmware: 'klipper', kinematics: 'corexy', speed: 500, travel: 500, accel: 20000, maxFlow: 24 }),
  p({ id: 'twotrees-sk1', brand: 'Two Trees', model: 'SK1', bed: [256, 256], height: 256, firmware: 'klipper', kinematics: 'corexy', speed: 600, travel: 600, accel: 20000, maxFlow: 28 }),
  p({ id: 'biqu-b1', brand: 'BIQU', model: 'B1', bed: [235, 235], height: 270, firmware: 'marlin', kinematics: 'bedslinger', directDrive: false, speed: 100, travel: 150, accel: 500, maxFlow: 10 }),
  p({ id: 'delta-generic', brand: 'Generic', model: 'Delta (round bed Ø200)', bed: [200, 200], height: 300, shape: 'elliptic', originCenter: true, firmware: 'marlin', kinematics: 'delta', directDrive: false, speed: 150, travel: 300, accel: 3000, maxFlow: 12, start: MARLIN_START.replace(/G1 X0\.1[\s\S]*?G92 E0\n/, 'G92 E0\n') }),
  p({ id: 'generic-klipper', brand: 'Generic', model: 'Klipper printer (PRINT_START macro)', bed: [235, 235], height: 250, firmware: 'klipper', kinematics: 'corexy' }),
  p({ id: 'generic-marlin', brand: 'Generic', model: 'Marlin bed slinger', bed: [220, 220], height: 250, firmware: 'marlin', kinematics: 'bedslinger', speed: 120, travel: 150, accel: 1000, maxFlow: 12 }),
  p({ id: 'generic-reprap', brand: 'Generic', model: 'RepRapFirmware (Duet)', bed: [300, 300], height: 300, firmware: 'reprap', kinematics: 'corexy' }),
];

export const BRANDS = [...new Set(PRINTERS.map((x) => x.brand))];

/** A blank editable printer. */
export function customPrinter(from?: PrinterPreset): PrinterPreset {
  const base = from ?? PRINTERS.find((x) => x.id === 'generic-marlin')!;
  return { ...base, id: `custom-${Date.now().toString(36)}`, brand: 'My printers', model: from ? `${from.model} (custom)` : 'My printer', custom: true };
}
