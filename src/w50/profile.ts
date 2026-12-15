import type { PrinterPreset } from '../slicer/data/printers';
import type { Material } from '../slicer/data/materials';

// BCN3D Epsilon W50. Machine limits and the start/end sequence follow BCN3D Stratos 2.3.0's own
// definition (bcn3dw50.def.json), with one difference: the 10 mm start purge is always written.
// T0 stands for the chosen head; finishW50() renames it and fills the header.
export const W50_START = `M141 S40
M140 S{material_bed_temperature_layer_0}
M104 T0 S{material_print_temperature_layer_0}
M190 S{material_bed_temperature_layer_0}
M109 T0 S{material_print_temperature_layer_0}
G21
G90
M82
M204 S2500
M205 X12.5 Y12.5
M107
G28 X0 Y0
G28 Z0
G1 Z5 F200
T0
G92 E0
G1 E10 F30
G92 E0
G4 S2
G1 E-0.5 F1000
G92 E0
G4 P1
G4 P2
G4 P3
`;

const W50_END = `M104 S0 T0
M104 S0 T1
M140 S0
M141 S0
M204 S2500
M205 X12.5 Y12.5
G91
G1 Z+0.5 E-5 Y+10 F12000
G28 X0 Y0
M84
G90
`;

export const W50: PrinterPreset = {
  id: 'bcn3d-w50', brand: 'BCN3D', model: 'Epsilon W50', bed: [420, 300], height: 400,
  heatedBed: true, enclosure: 'enclosed', flavor: 'RepRap (Marlin/Sprinter)', firmware: 'marlin', kinematics: 'idex',
  directDrive: false, nozzle: 0.4, nozzles: [0.4, 0.6, 0.8, 1.0], toolheads: 1, diameter: 2.85,
  speed: 50, travel: 180, accel: 1000, maxFlow: 8, start: W50_START, end: W50_END,
  notes: 'Choose the head, two materials, duplicate or mirror in the W50 panel.',
  process: {
    retraction_amount: 5, retraction_speed: 35, retraction_retract_speed: 35, retraction_prime_speed: 20,
    retraction_hop_enabled: false, retraction_combing: 'infill', retraction_combing_max_distance: 15,
    travel_avoid_other_parts: true, wall_0_wipe_dist: 0.4, coasting_enable: true, coasting_volume: 0.064,
    speed_wall_0: 25, speed_wall_x: 30, speed_topbottom: 30, speed_layer_0: 20, speed_travel: 180,
    skirt_brim_speed: 20, acceleration_print: 1000, acceleration_wall_0: 350, adhesion_type: 'brim', brim_width: 5,
    support_structure: 'normal',
  },
};

const mat = (m: Pick<Material, 'id' | 'name' | 'type' | 'nozzle' | 'bed' | 'fanMin' | 'fanMax' | 'density' | 'color'> & Partial<Material>): Material => ({
  brand: 'W50', minLayerTime: 8, flowRatio: 1, maxFlow: 8, price: 40, ...m,
});

// Temperatures from Stratos 2.3.0's W50 0.4 mm Standard profiles.
export const W50_MATERIALS: Material[] = [
  mat({ id: 'w50-pla', name: 'PLA 2.85', type: 'PLA', nozzle: 205, bed: 45, fanMin: 100, fanMax: 100, density: 1.24, color: '#f2f2f2' }),
  mat({ id: 'w50-tough-pla', name: 'Tough PLA 2.85', type: 'PLA', nozzle: 215, bed: 50, fanMin: 100, fanMax: 100, density: 1.22, color: '#e2e8f0' }),
  mat({ id: 'w50-petg', name: 'PETG 2.85', type: 'PET-G', nozzle: 230, bed: 70, fanMin: 50, fanMax: 100, density: 1.27, color: '#5aa9e6' }),
  mat({ id: 'w50-abs', name: 'ABS 2.85', type: 'ABS', nozzle: 250, bed: 95, fanMin: 0, fanMax: 20, density: 1.04, color: '#2b2d42' }),
  mat({ id: 'w50-asa', name: 'ASA 2.85', type: 'ASA', nozzle: 250, bed: 95, fanMin: 0, fanMax: 25, density: 1.07, color: '#4a5568' }),
  mat({ id: 'w50-tpu', name: 'TPU 98A 2.85', type: 'TPU', nozzle: 225, bed: 40, fanMin: 50, fanMax: 100, density: 1.21, color: '#e76f51' }),
  mat({ id: 'w50-pa', name: 'PA (Nylon) 2.85', type: 'PA', nozzle: 260, bed: 95, fanMin: 0, fanMax: 20, density: 1.14, color: '#d9d9d9' }),
  mat({ id: 'w50-paht-cf', name: 'PAHT CF15 2.85', type: 'PA-CF', nozzle: 270, bed: 95, fanMin: 0, fanMax: 20, density: 1.23, abrasive: true, color: '#1f2937' }),
  mat({ id: 'w50-pp', name: 'PP 2.85', type: 'PP', nozzle: 225, bed: 85, fanMin: 20, fanMax: 50, density: 0.9, color: '#eef6f9' }),
  mat({ id: 'w50-pp-gf', name: 'PP GF30 2.85', type: 'PP-GF', nozzle: 250, bed: 90, fanMin: 20, fanMax: 40, density: 1.1, abrasive: true, color: '#374151' }),
  mat({ id: 'w50-pc', name: 'PC 2.85', type: 'PC', nozzle: 270, bed: 105, fanMin: 0, fanMax: 20, density: 1.2, color: '#d6e7f0' }),
  mat({ id: 'w50-pva', name: 'PVA 2.85', type: 'PVA', nozzle: 215, bed: 45, fanMin: 100, fanMax: 100, density: 1.23, support: true, color: '#f4e4ba' }),
  mat({ id: 'w50-bvoh', name: 'BVOH 2.85', type: 'BVOH', nozzle: 210, bed: 55, fanMin: 100, fanMax: 100, density: 1.14, support: true, color: '#fef3c7' }),
  mat({ id: 'w50-hips', name: 'HIPS 2.85', type: 'HIPS', nozzle: 240, bed: 95, fanMin: 0, fanMax: 25, density: 1.04, support: true, color: '#f8fafc' }),
];
export const W50_MATERIAL_NAME: Record<string, string> = {
  'w50-pla': 'PLA', 'w50-tough-pla': 'PLA', 'w50-petg': 'PET-G', 'w50-abs': 'ABS', 'w50-asa': 'ASA', 'w50-tpu': 'TPU',
  'w50-pa': 'PA', 'w50-paht-cf': 'PAHT CF15', 'w50-pp': 'PP', 'w50-pp-gf': 'PP GF30', 'w50-pc': 'PC', 'w50-pva': 'PVA', 'w50-bvoh': 'BVOH', 'w50-hips': 'HIPS',
  pla: 'PLA', 'pla-plus': 'PLA', 'pla-hs': 'PLA', 'pla-matte': 'PLA', 'pla-silk': 'PLA', 'pla-cf': 'PLA', 'pla-gf': 'PLA', 'pla-wood': 'PLA', 'pla-glow': 'PLA', 'pla-marble': 'PLA', 'pla-metal': 'PLA',
  petg: 'PET-G', 'petg-hf': 'PET-G', 'petg-cf': 'PET-G', pctg: 'PCTG', 'pet-cf': 'PET-CF',
  abs: 'ABS', 'abs-gf': 'ABS', 'abs-cf': 'ABS', asa: 'ASA', 'asa-cf': 'ASA',
  tpu: 'TPU', tpu95: 'TPU', tpu98: 'TPU', tpu90: 'TPU', tpu85: 'TPU',
  pa: 'PA', nylon: 'PA', 'pa-cf': 'PA-CF', 'pa6-cf': 'PA-CF', 'pa6-gf': 'PA-GF', 'pa12-cf': 'PA-CF', 'paht-cf': 'PAHT CF15',
  pc: 'PC', 'pc-abs': 'PC', 'pc-cf': 'PC-CF', pp: 'PP', 'pp-gf': 'PP-GF', pva: 'PVA', bvoh: 'BVOH', hips: 'HIPS', pvb: 'PVB', pom: 'POM', 'pps-cf': 'PPS-CF', peek: 'PEEK', ultem: 'PEI',
};
