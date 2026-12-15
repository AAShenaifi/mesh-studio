import { W50_MATERIALS } from '../../w50/profile';
import type { Layer } from '../settings/stack';

/** Filament profile. Temperatures °C; flow in mm³/s; density g/cm³; price per kg. */
export interface Material {
  id: string;
  name: string;
  type: string;
  brand: string;
  nozzle: number;
  nozzle0?: number;
  /** Bed on PEI / engineering plates, and on a cool plate (undefined = not recommended there). */
  bed: number;
  bedCool?: number;
  fanMin: number;
  fanMax: number;
  /** Seconds a layer must take at least (cooling). */
  minLayerTime: number;
  flowRatio: number;
  maxFlow: number;
  density: number;
  price: number;
  abrasive?: boolean;
  /** Needs an enclosure; target chamber temperature if heated. */
  chamber?: number;
  enclosure?: boolean;
  /** Retraction scale (TPU retracts less). */
  retract?: number;
  /** Soluble / breakaway support material. */
  support?: boolean;
  color: string;
  custom?: boolean;
}

const m = (x: Omit<Material, 'brand' | 'minLayerTime' | 'flowRatio'> & Partial<Pick<Material, 'brand' | 'minLayerTime' | 'flowRatio'>>): Material => ({ brand: 'Generic', minLayerTime: 6, flowRatio: 1, ...x });

export const MATERIALS: Material[] = [
  ...W50_MATERIALS,
  m({ id: 'pla', name: 'PLA', type: 'PLA', nozzle: 215, nozzle0: 220, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 21, density: 1.24, price: 20, color: '#f2f2f2' }),
  m({ id: 'pla-plus', name: 'PLA+', type: 'PLA', nozzle: 220, nozzle0: 225, bed: 60, bedCool: 40, fanMin: 100, fanMax: 100, maxFlow: 20, density: 1.23, price: 22, color: '#ffffff' }),
  m({ id: 'pla-hs', name: 'High-Speed PLA', type: 'PLA', nozzle: 225, nozzle0: 230, bed: 60, bedCool: 40, fanMin: 100, fanMax: 100, maxFlow: 32, density: 1.24, price: 22, color: '#e8e8e8' }),
  m({ id: 'pla-matte', name: 'PLA Matte', type: 'PLA', nozzle: 220, nozzle0: 220, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 22, density: 1.32, price: 22, color: '#d9d4cc' }),
  m({ id: 'pla-silk', name: 'PLA Silk', type: 'PLA', nozzle: 225, nozzle0: 230, bed: 60, bedCool: 35, fanMin: 80, fanMax: 100, maxFlow: 12, density: 1.24, price: 25, color: '#d4a64a', minLayerTime: 8 }),
  m({ id: 'pla-cf', name: 'PLA-CF', type: 'PLA-CF', nozzle: 220, nozzle0: 225, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 15, density: 1.22, price: 30, abrasive: true, color: '#2b2b2b' }),
  m({ id: 'pla-wood', name: 'PLA Wood', type: 'PLA', nozzle: 210, nozzle0: 215, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 12, density: 1.15, price: 28, color: '#a8784a' }),
  m({ id: 'pla-glow', name: 'PLA Glow', type: 'PLA', nozzle: 215, nozzle0: 220, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 15, density: 1.3, price: 28, abrasive: true, color: '#c8f5c0' }),
  m({ id: 'pla-gf', name: 'PLA-GF', type: 'PLA-GF', nozzle: 220, nozzle0: 225, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 15, density: 1.28, price: 30, abrasive: true, color: '#9ca3af' }),
  m({ id: 'pla-marble', name: 'PLA Marble', type: 'PLA', nozzle: 215, nozzle0: 220, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 16, density: 1.25, price: 26, color: '#e5e7eb' }),
  m({ id: 'pla-metal', name: 'PLA Metal', type: 'PLA', nozzle: 220, nozzle0: 225, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 14, density: 1.35, price: 32, abrasive: true, color: '#6b7280' }),
  m({ id: 'petg', name: 'PETG', type: 'PETG', nozzle: 240, nozzle0: 245, bed: 75, fanMin: 30, fanMax: 50, maxFlow: 16, density: 1.27, price: 22, color: '#5aa9e6', retract: 1.2 }),
  m({ id: 'petg-hf', name: 'PETG HF (high flow)', type: 'PETG', nozzle: 245, nozzle0: 250, bed: 70, fanMin: 40, fanMax: 70, maxFlow: 24, density: 1.27, price: 23, color: '#3d8bd9' }),
  m({ id: 'petg-cf', name: 'PETG-CF', type: 'PETG-CF', nozzle: 250, nozzle0: 255, bed: 75, fanMin: 20, fanMax: 40, maxFlow: 14, density: 1.29, price: 35, abrasive: true, color: '#333333' }),
  m({ id: 'pctg', name: 'PCTG', type: 'PCTG', nozzle: 255, nozzle0: 260, bed: 80, fanMin: 20, fanMax: 40, maxFlow: 15, density: 1.23, price: 34, color: '#93c5fd' }),
  m({ id: 'pet-cf', name: 'PET-CF', type: 'PET-CF', nozzle: 280, nozzle0: 285, bed: 85, fanMin: 10, fanMax: 30, maxFlow: 12, density: 1.32, price: 55, abrasive: true, enclosure: true, color: '#1e293b' }),
  m({ id: 'abs', name: 'ABS', type: 'ABS', nozzle: 255, nozzle0: 260, bed: 100, fanMin: 0, fanMax: 30, maxFlow: 18, density: 1.04, price: 22, enclosure: true, chamber: 45, color: '#e9e4d8', minLayerTime: 4 }),
  m({ id: 'abs-gf', name: 'ABS-GF', type: 'ABS-GF', nozzle: 260, nozzle0: 265, bed: 100, fanMin: 0, fanMax: 25, maxFlow: 16, density: 1.15, price: 32, abrasive: true, enclosure: true, chamber: 50, color: '#64748b', minLayerTime: 4 }),
  m({ id: 'abs-cf', name: 'ABS-CF', type: 'ABS-CF', nozzle: 265, nozzle0: 270, bed: 100, fanMin: 0, fanMax: 25, maxFlow: 15, density: 1.12, price: 38, abrasive: true, enclosure: true, chamber: 50, color: '#1f2937', minLayerTime: 4 }),
  m({ id: 'asa', name: 'ASA', type: 'ASA', nozzle: 260, nozzle0: 265, bed: 100, fanMin: 10, fanMax: 40, maxFlow: 18, density: 1.07, price: 25, enclosure: true, chamber: 45, color: '#9aa0a6', minLayerTime: 4 }),
  m({ id: 'asa-cf', name: 'ASA-CF', type: 'ASA-CF', nozzle: 265, nozzle0: 270, bed: 100, fanMin: 10, fanMax: 30, maxFlow: 15, density: 1.14, price: 42, abrasive: true, enclosure: true, chamber: 50, color: '#27272a', minLayerTime: 4 }),
  m({ id: 'tpu98', name: 'TPU 98A', type: 'TPU', nozzle: 230, nozzle0: 230, bed: 45, bedCool: 35, fanMin: 80, fanMax: 100, maxFlow: 5.5, density: 1.21, price: 30, retract: 0.5, color: '#f97316' }),
  m({ id: 'tpu95', name: 'TPU 95A', type: 'TPU', nozzle: 225, nozzle0: 225, bed: 45, bedCool: 35, fanMin: 80, fanMax: 100, maxFlow: 3.6, density: 1.21, price: 30, retract: 0.4, color: '#ff6b6b' }),
  m({ id: 'tpu90', name: 'TPU 90A', type: 'TPU', nozzle: 222, nozzle0: 225, bed: 40, bedCool: 35, fanMin: 80, fanMax: 100, maxFlow: 3.0, density: 1.2, price: 33, retract: 0.3, color: '#fb7185' }),
  m({ id: 'tpu85', name: 'TPU 85A', type: 'TPU', nozzle: 220, nozzle0: 220, bed: 40, bedCool: 35, fanMin: 80, fanMax: 100, maxFlow: 2.5, density: 1.2, price: 35, retract: 0.2, color: '#ff8fab' }),
  m({ id: 'pa', name: 'PA (Nylon)', type: 'PA', nozzle: 270, nozzle0: 275, bed: 90, fanMin: 0, fanMax: 20, maxFlow: 12, density: 1.14, price: 40, enclosure: true, chamber: 50, color: '#f5f1e6' }),
  m({ id: 'pa-cf', name: 'PA-CF', type: 'PA-CF', nozzle: 280, nozzle0: 285, bed: 90, fanMin: 0, fanMax: 20, maxFlow: 12, density: 1.18, price: 60, abrasive: true, enclosure: true, chamber: 55, color: '#262626' }),
  m({ id: 'pa6-cf', name: 'PA6-CF', type: 'PA-CF', nozzle: 285, nozzle0: 290, bed: 95, fanMin: 0, fanMax: 15, maxFlow: 11, density: 1.2, price: 65, abrasive: true, enclosure: true, chamber: 55, color: '#18181b' }),
  m({ id: 'pa6-gf', name: 'PA6-GF', type: 'PA-GF', nozzle: 280, nozzle0: 285, bed: 95, fanMin: 0, fanMax: 15, maxFlow: 11, density: 1.24, price: 58, abrasive: true, enclosure: true, chamber: 55, color: '#475569' }),
  m({ id: 'pa12-cf', name: 'PA12-CF', type: 'PA-CF', nozzle: 275, nozzle0: 280, bed: 90, fanMin: 0, fanMax: 20, maxFlow: 12, density: 1.16, price: 70, abrasive: true, enclosure: true, chamber: 55, color: '#111827' }),
  m({ id: 'paht-cf', name: 'PAHT-CF', type: 'PA-CF', nozzle: 290, nozzle0: 295, bed: 100, fanMin: 0, fanMax: 15, maxFlow: 11, density: 1.23, price: 85, abrasive: true, enclosure: true, chamber: 60, color: '#0f172a' }),
  m({ id: 'pc', name: 'PC', type: 'PC', nozzle: 270, nozzle0: 275, bed: 110, fanMin: 0, fanMax: 20, maxFlow: 14, density: 1.2, price: 35, enclosure: true, chamber: 55, color: '#d6e7f0' }),
  m({ id: 'pc-abs', name: 'PC-ABS', type: 'PC', nozzle: 260, nozzle0: 265, bed: 100, fanMin: 0, fanMax: 20, maxFlow: 15, density: 1.13, price: 32, enclosure: true, chamber: 50, color: '#c7c7c7' }),
  m({ id: 'pc-cf', name: 'PC-CF', type: 'PC-CF', nozzle: 280, nozzle0: 285, bed: 110, fanMin: 0, fanMax: 15, maxFlow: 12, density: 1.25, price: 55, abrasive: true, enclosure: true, chamber: 60, color: '#334155' }),
  m({ id: 'pp', name: 'PP', type: 'PP', nozzle: 230, nozzle0: 235, bed: 90, fanMin: 20, fanMax: 50, maxFlow: 10, density: 0.9, price: 40, color: '#eef6f9' }),
  m({ id: 'pp-gf', name: 'PP-GF', type: 'PP-GF', nozzle: 250, nozzle0: 255, bed: 90, fanMin: 20, fanMax: 40, maxFlow: 10, density: 1.1, price: 52, abrasive: true, color: '#4b5563' }),
  m({ id: 'pvb', name: 'PVB', type: 'PVB', nozzle: 215, nozzle0: 220, bed: 65, fanMin: 80, fanMax: 100, maxFlow: 14, density: 1.1, price: 45, color: '#e0f2fe' }),
  m({ id: 'pom', name: 'POM (Delrin / Acetal)', type: 'POM', nozzle: 215, nozzle0: 220, bed: 110, fanMin: 0, fanMax: 10, maxFlow: 9, density: 1.41, price: 48, enclosure: true, chamber: 55, color: '#f8fafc' }),
  m({ id: 'pps-cf', name: 'PPS-CF', type: 'PPS-CF', nozzle: 320, nozzle0: 325, bed: 110, fanMin: 0, fanMax: 15, maxFlow: 9, density: 1.4, price: 120, abrasive: true, enclosure: true, chamber: 65, color: '#1c1917' }),
  m({ id: 'ultem', name: 'PEI / ULTEM 9085', type: 'PEI', nozzle: 365, nozzle0: 370, bed: 140, fanMin: 0, fanMax: 10, maxFlow: 8, density: 1.34, price: 180, enclosure: true, chamber: 90, color: '#b45309' }),
  m({ id: 'peek', name: 'PEEK', type: 'PEEK', nozzle: 400, nozzle0: 405, bed: 140, fanMin: 0, fanMax: 10, maxFlow: 7, density: 1.3, price: 350, enclosure: true, chamber: 100, color: '#d6d3d1' }),
  m({ id: 'hips', name: 'HIPS', type: 'HIPS', nozzle: 240, nozzle0: 245, bed: 100, fanMin: 0, fanMax: 30, maxFlow: 15, density: 1.04, price: 25, enclosure: true, support: true, color: '#fafafa' }),
  m({ id: 'pva', name: 'PVA (water-soluble support)', type: 'PVA', nozzle: 215, nozzle0: 220, bed: 60, bedCool: 35, fanMin: 50, fanMax: 100, maxFlow: 8, density: 1.23, price: 70, support: true, color: '#fff7c2' }),
  m({ id: 'bvoh', name: 'BVOH (fast water-soluble support)', type: 'BVOH', nozzle: 210, nozzle0: 215, bed: 60, bedCool: 35, fanMin: 60, fanMax: 100, maxFlow: 9, density: 1.14, price: 95, support: true, color: '#fef9c3' }),
  m({ id: 'support-pla', name: 'Support for PLA (breakaway)', type: 'PLA-S', nozzle: 220, nozzle0: 220, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 15, density: 1.25, price: 45, support: true, color: '#f0f0f0' }),
  // Brand profiles (public recommendations)
  m({ id: 'bambu-pla-basic', brand: 'Bambu Lab', name: 'PLA Basic', type: 'PLA', nozzle: 220, nozzle0: 220, bed: 65, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 21, density: 1.26, price: 20, color: '#ffffff', flowRatio: 0.98 }),
  m({ id: 'bambu-pla-matte', brand: 'Bambu Lab', name: 'PLA Matte', type: 'PLA', nozzle: 220, nozzle0: 220, bed: 65, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 22, density: 1.32, price: 20, color: '#e6e1d8', flowRatio: 0.98 }),
  m({ id: 'bambu-petg-hf', brand: 'Bambu Lab', name: 'PETG HF', type: 'PETG', nozzle: 245, nozzle0: 250, bed: 70, fanMin: 40, fanMax: 80, maxFlow: 24, density: 1.25, price: 22, color: '#1f6feb' }),
  m({ id: 'prusament-pla', brand: 'Prusament', name: 'PLA', type: 'PLA', nozzle: 215, nozzle0: 215, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 15, density: 1.24, price: 30, color: '#fa6831' }),
  m({ id: 'prusament-petg', brand: 'Prusament', name: 'PETG', type: 'PETG', nozzle: 240, nozzle0: 230, bed: 85, fanMin: 30, fanMax: 50, maxFlow: 10, density: 1.27, price: 30, color: '#2f81f7' }),
  m({ id: 'polyterra-pla', brand: 'Polymaker', name: 'PolyTerra PLA', type: 'PLA', nozzle: 210, nozzle0: 215, bed: 55, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 15, density: 1.31, price: 22, color: '#86a873' }),
  m({ id: 'esun-pla-plus', brand: 'eSUN', name: 'PLA+', type: 'PLA', nozzle: 215, nozzle0: 220, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 18, density: 1.23, price: 20, color: '#f1f1f1' }),
  m({ id: 'elegoo-pla', brand: 'Elegoo', name: 'PLA', type: 'PLA', nozzle: 210, nozzle0: 215, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 18, density: 1.24, price: 18, color: '#ffffff' }),
  m({ id: 'creality-hyper-pla', brand: 'Creality', name: 'Hyper PLA', type: 'PLA', nozzle: 220, nozzle0: 225, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 30, density: 1.24, price: 20, color: '#ffffff' }),
  m({ id: 'sunlu-pla', brand: 'SUNLU', name: 'PLA', type: 'PLA', nozzle: 210, nozzle0: 215, bed: 60, bedCool: 35, fanMin: 100, fanMax: 100, maxFlow: 15, density: 1.24, price: 17, color: '#ffffff' }),
  m({ id: 'overture-petg', brand: 'Overture', name: 'PETG', type: 'PETG', nozzle: 235, nozzle0: 240, bed: 80, fanMin: 30, fanMax: 50, maxFlow: 14, density: 1.27, price: 20, color: '#14b8a6' }),
];

/** Material settings in Cura keys for one extruder. `plate` picks the bed temperature. */
export function materialLayer(mat: Material, opts: { coolPlate?: boolean; diameter?: number }): Layer {
  const bed = opts.coolPlate && mat.bedCool !== undefined ? mat.bedCool : mat.bed;
  const l: Layer = {
    material_print_temperature: mat.nozzle,
    material_print_temperature_layer_0: mat.nozzle0 ?? mat.nozzle,
    material_initial_print_temperature: Math.max(mat.nozzle - 5, 150),
    material_final_print_temperature: Math.max(mat.nozzle - 5, 150),
    material_bed_temperature: bed,
    material_bed_temperature_layer_0: bed,
    default_material_bed_temperature: bed,
    material_flow: Math.round(mat.flowRatio * 100),
    cool_fan_enabled: mat.fanMax > 0,
    cool_fan_speed_min: mat.fanMin,
    cool_fan_speed_max: mat.fanMax,
    cool_fan_speed: mat.fanMax,
    cool_min_layer_time: mat.minLayerTime,
    material_diameter: opts.diameter ?? 1.75,
  };
  if (mat.chamber) l.build_volume_temperature = mat.chamber;
  return l;
}
