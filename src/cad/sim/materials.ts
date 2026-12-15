// Material library for the linear static / modal / thermal solver. Units: E and yield in MPa (N/mm²), density in kg/m³,
// thermal conductivity k in W/(m·K) (published nominal values).
// Printed plastics are treated as isotropic (real FDM parts are weaker across layers — see the safety note in the UI).
// Densities match the Model/CAD mass-properties material list (src/materials.ts, g/cm³ there, kg/m³ here) so a part's
// mass agrees between the two tools; the lists stay separate because FEA needs E/ν/yield/k that mass properties doesn't.
export interface SimMaterial { id: string; name: string; E: number; nu: number; yield: number; density: number; k: number; note?: string }

export const SIM_MATERIALS: SimMaterial[] = [
  { id: 'pla', name: 'PLA (printed, nominal)', E: 3500, nu: 0.36, yield: 50, density: 1240, k: 0.13, note: 'FDM: expect 50–70 % of this across layers' },
  { id: 'petg', name: 'PETG (printed, nominal)', E: 2100, nu: 0.38, yield: 45, density: 1270, k: 0.2, note: 'FDM: expect 50–70 % of this across layers' },
  { id: 'abs', name: 'ABS (printed, nominal)', E: 2300, nu: 0.35, yield: 40, density: 1040, k: 0.17, note: 'FDM: expect 50–70 % of this across layers' },
  { id: 'al6061', name: 'Aluminium 6061-T6', E: 68900, nu: 0.33, yield: 276, density: 2700, k: 167 },
  { id: 'steel', name: 'Steel AISI 1020', E: 200000, nu: 0.29, yield: 350, density: 7870, k: 51.9 },
  { id: 'ss304', name: 'Stainless steel 304', E: 193000, nu: 0.29, yield: 215, density: 8000, k: 16.2 },
  { id: 'ti64', name: 'Titanium Ti-6Al-4V', E: 113800, nu: 0.34, yield: 880, density: 4430, k: 6.7 },
];
export const DEFAULT_CUSTOM_MATERIAL: SimMaterial = {
  id: 'custom',
  name: 'Custom material',
  E: 10000,
  nu: 0.33,
  yield: 100,
  density: 2000,
  k: 20,
};

export const simMaterial = (id: string, customMat?: SimMaterial): SimMaterial => {
  if (id === 'custom') {
    const m = customMat ?? DEFAULT_CUSTOM_MATERIAL;
    return {
      ...DEFAULT_CUSTOM_MATERIAL,
      ...m,
      id: 'custom',
      name: m.name || 'Custom material',
      E: Math.max(1e-3, Number.isFinite(m.E) ? m.E : DEFAULT_CUSTOM_MATERIAL.E),
      nu: Math.max(0, Math.min(0.495, Number.isFinite(m.nu) ? m.nu : DEFAULT_CUSTOM_MATERIAL.nu)),
      yield: Math.max(1e-3, Number.isFinite(m.yield) ? m.yield : DEFAULT_CUSTOM_MATERIAL.yield),
      density: Math.max(1e-3, Number.isFinite(m.density) ? m.density : DEFAULT_CUSTOM_MATERIAL.density),
      k: Math.max(1e-4, Number.isFinite(m.k) ? m.k : DEFAULT_CUSTOM_MATERIAL.k),
    };
  }
  return SIM_MATERIALS.find((m) => m.id === id) ?? SIM_MATERIALS[0]!;
};
