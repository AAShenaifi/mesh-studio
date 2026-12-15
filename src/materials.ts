/** Engineering materials for mass, BOM and appearance (CAD parts and Model assemblies). Density g/cm³. */
export interface EngMaterial {
  id: string;
  name: string;
  group: 'Printing' | 'Metal' | 'Plastic' | 'Wood & other';
  density: number;
  color: string;
  /** Rough price per kg (any currency), for estimates. */
  price?: number;
}

export const ENG_MATERIALS: EngMaterial[] = [
  { id: 'pla', name: 'PLA', group: 'Printing', density: 1.24, color: '#e8e2f0', price: 20 },
  { id: 'petg', name: 'PETG', group: 'Printing', density: 1.27, color: '#7fb4ff', price: 22 },
  { id: 'abs', name: 'ABS', group: 'Printing', density: 1.04, color: '#e9e4d8', price: 22 },
  { id: 'asa', name: 'ASA', group: 'Printing', density: 1.07, color: '#9aa0a6', price: 25 },
  { id: 'tpu', name: 'TPU 95A', group: 'Printing', density: 1.21, color: '#ff6b6b', price: 30 },
  { id: 'pa', name: 'Nylon (PA)', group: 'Printing', density: 1.14, color: '#f5f1e6', price: 40 },
  { id: 'pa-cf', name: 'PA-CF', group: 'Printing', density: 1.18, color: '#2a2a2a', price: 60 },
  { id: 'pc', name: 'Polycarbonate', group: 'Printing', density: 1.2, color: '#d6e7f0', price: 35 },
  { id: 'resin', name: 'Standard resin (SLA)', group: 'Printing', density: 1.15, color: '#b9b9c8', price: 40 },
  { id: 'al6061', name: 'Aluminium 6061', group: 'Metal', density: 2.7, color: '#c7ccd1', price: 6 },
  { id: 'steel', name: 'Steel (mild)', group: 'Metal', density: 7.85, color: '#8a8f96', price: 2 },
  { id: 'ss304', name: 'Stainless steel 304', group: 'Metal', density: 8.0, color: '#b8bcc2', price: 5 },
  { id: 'brass', name: 'Brass', group: 'Metal', density: 8.5, color: '#c9a44c', price: 9 },
  { id: 'copper', name: 'Copper', group: 'Metal', density: 8.96, color: '#c27a4a', price: 10 },
  { id: 'titanium', name: 'Titanium Ti-6Al-4V', group: 'Metal', density: 4.43, color: '#9a9ea8', price: 30 },
  { id: 'acrylic', name: 'Acrylic (PMMA)', group: 'Plastic', density: 1.18, color: '#cfe8ef', price: 6 },
  { id: 'pom', name: 'Acetal (POM)', group: 'Plastic', density: 1.41, color: '#f2f2f2', price: 8 },
  { id: 'hdpe', name: 'HDPE', group: 'Plastic', density: 0.95, color: '#ededed', price: 4 },
  { id: 'cf', name: 'Carbon fibre sheet', group: 'Plastic', density: 1.6, color: '#1e1e1e', price: 80 },
  { id: 'oak', name: 'Oak', group: 'Wood & other', density: 0.75, color: '#a8784a', price: 3 },
  { id: 'plywood', name: 'Plywood', group: 'Wood & other', density: 0.6, color: '#d4b483', price: 2 },
  { id: 'glass', name: 'Glass', group: 'Wood & other', density: 2.5, color: '#bfe3e8', price: 3 },
  { id: 'rubber', name: 'Rubber', group: 'Wood & other', density: 1.1, color: '#2b2b2b', price: 4 },
];

export const materialById = (id: string | undefined) => ENG_MATERIALS.find((m) => m.id === id);

/** Mass in grams for a volume in mm³. */
export const massOf = (volumeMm3: number, m: EngMaterial | undefined) => (Math.abs(volumeMm3) / 1000) * (m?.density ?? 1.24);
