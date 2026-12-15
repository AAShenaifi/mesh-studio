// Appearance library for the CAD Render workspace (Fusion 360-style "Appearance" dialog):
// physically based looks, grouped like Fusion's library. Values are our own, tuned for three.js
// MeshPhysicalMaterial and the path tracer. No textures: grain and weave patterns are flat colours.

export interface Appearance {
  id: string;
  name: string;
  group: 'Metal' | 'Plastic' | 'Glass' | 'Paint' | 'Rubber' | 'Wood' | 'Ceramic & Stone' | 'Emissive';
  color: string;
  metalness: number;
  roughness: number;
  /** 0…1 clear lacquer layer (car paint, glossy plastic). */
  clearcoat?: number;
  /** 0…1 light passing through (glass, clear plastic). */
  transmission?: number;
  ior?: number;
  /** 0…1, below 1 = see-through without refraction. */
  opacity?: number;
  /** Self-lit colour (LEDs, screens). */
  emissive?: string;
  emissiveStrength?: number;
}

/** Per-body tweaks on top of a library appearance (Fusion: "Edit" an appearance in the design). */
export type AppearanceOverride = Partial<Pick<Appearance, 'color' | 'metalness' | 'roughness' | 'clearcoat' | 'transmission' | 'opacity' | 'emissiveStrength'>>;

const M = (id: string, name: string, color: string, roughness: number): Appearance => ({ id, name, group: 'Metal', color, metalness: 1, roughness });
const P = (id: string, name: string, color: string, roughness: number, clearcoat = 0): Appearance => ({ id, name, group: 'Plastic', color, metalness: 0, roughness, clearcoat });

export const APPEARANCES: Appearance[] = [
  M('al-polished', 'Aluminum - Polished', '#d9dde2', 0.08),
  M('al-satin', 'Aluminum - Satin', '#c9cdd2', 0.32),
  M('al-brushed', 'Aluminum - Brushed', '#c3c7cc', 0.45),
  { ...M('al-anod-black', 'Aluminum - Anodized Black', '#1c1d20', 0.38) },
  { ...M('al-anod-blue', 'Aluminum - Anodized Blue', '#2f5f9e', 0.35) },
  { ...M('al-anod-red', 'Aluminum - Anodized Red', '#a3262e', 0.35) },
  M('chrome', 'Chrome', '#f2f4f7', 0.03),
  M('steel-satin', 'Steel - Satin', '#9ea3a9', 0.3),
  M('steel-cast', 'Iron - Cast', '#55585c', 0.7),
  M('stainless', 'Stainless Steel - Brushed', '#b6bac0', 0.36),
  M('gold', 'Gold - Polished', '#e8bf5a', 0.12),
  M('brass', 'Brass - Satin', '#c9a44c', 0.28),
  M('copper', 'Copper - Polished', '#d0805a', 0.14),
  M('titanium', 'Titanium - Satin', '#9a9ea8', 0.34),

  P('abs-white', 'Plastic - Glossy (White)', '#f2f2f0', 0.25, 0.3),
  P('abs-black', 'Plastic - Glossy (Black)', '#141416', 0.22, 0.4),
  P('abs-red', 'Plastic - Glossy (Red)', '#c42a2a', 0.25, 0.3),
  P('abs-blue', 'Plastic - Glossy (Blue)', '#2466c8', 0.25, 0.3),
  P('abs-yellow', 'Plastic - Glossy (Yellow)', '#f0c020', 0.25, 0.3),
  P('pla-matte', 'Plastic - Matte (Grey)', '#8d9096', 0.7),
  P('pla-matte-white', 'Plastic - Matte (White)', '#e8e6e2', 0.72),
  P('textured-black', 'Plastic - Textured (Black)', '#202022', 0.85),
  { id: 'acrylic-clear', name: 'Plastic - Translucent (Clear)', group: 'Plastic', color: '#f4fbff', metalness: 0, roughness: 0.05, transmission: 1, ior: 1.49 },
  { id: 'acrylic-smoke', name: 'Plastic - Translucent (Smoke)', group: 'Plastic', color: '#5b6066', metalness: 0, roughness: 0.08, transmission: 0.9, ior: 1.49 },

  { id: 'glass-clear', name: 'Glass - Clear', group: 'Glass', color: '#ffffff', metalness: 0, roughness: 0, transmission: 1, ior: 1.52 },
  { id: 'glass-frosted', name: 'Glass - Frosted', group: 'Glass', color: '#eef4f6', metalness: 0, roughness: 0.35, transmission: 1, ior: 1.52 },
  { id: 'glass-blue', name: 'Glass - Tinted (Blue)', group: 'Glass', color: '#9cc7e6', metalness: 0, roughness: 0, transmission: 1, ior: 1.52 },
  { id: 'glass-green', name: 'Glass - Tinted (Green)', group: 'Glass', color: '#a8d8b0', metalness: 0, roughness: 0, transmission: 1, ior: 1.52 },

  { id: 'paint-red', name: 'Paint - Metallic (Red)', group: 'Paint', color: '#9e1420', metalness: 0.6, roughness: 0.35, clearcoat: 1 },
  { id: 'paint-blue', name: 'Paint - Metallic (Blue)', group: 'Paint', color: '#16408f', metalness: 0.6, roughness: 0.35, clearcoat: 1 },
  { id: 'paint-silver', name: 'Paint - Metallic (Silver)', group: 'Paint', color: '#b8bcc4', metalness: 0.7, roughness: 0.3, clearcoat: 1 },
  { id: 'paint-gloss-white', name: 'Paint - Enamel Glossy (White)', group: 'Paint', color: '#f4f4f2', metalness: 0, roughness: 0.2, clearcoat: 1 },
  { id: 'powder-black', name: 'Powder Coat (Black)', group: 'Paint', color: '#18181a', metalness: 0, roughness: 0.55, clearcoat: 0.15 },
  { id: 'powder-orange', name: 'Powder Coat (Orange)', group: 'Paint', color: '#e06a1c', metalness: 0, roughness: 0.55, clearcoat: 0.15 },

  { id: 'rubber-black', name: 'Rubber - Black', group: 'Rubber', color: '#1a1a1a', metalness: 0, roughness: 0.92 },
  { id: 'rubber-grey', name: 'Rubber - Grey', group: 'Rubber', color: '#55585d', metalness: 0, roughness: 0.9 },
  { id: 'silicone-red', name: 'Silicone - Red', group: 'Rubber', color: '#b8333a', metalness: 0, roughness: 0.6 },

  { id: 'oak', name: 'Oak (flat colour)', group: 'Wood', color: '#a8784a', metalness: 0, roughness: 0.6, clearcoat: 0.2 },
  { id: 'walnut', name: 'Walnut (flat colour)', group: 'Wood', color: '#5e3d26', metalness: 0, roughness: 0.55, clearcoat: 0.3 },
  { id: 'plywood', name: 'Plywood (flat colour)', group: 'Wood', color: '#d4b483', metalness: 0, roughness: 0.7 },

  { id: 'ceramic-white', name: 'Ceramic - Glazed White', group: 'Ceramic & Stone', color: '#f6f5f0', metalness: 0, roughness: 0.12, clearcoat: 1 },
  { id: 'concrete', name: 'Concrete', group: 'Ceramic & Stone', color: '#9a9893', metalness: 0, roughness: 0.95 },
  { id: 'marble', name: 'Marble - White (flat colour)', group: 'Ceramic & Stone', color: '#ecebe7', metalness: 0, roughness: 0.18, clearcoat: 0.6 },

  { id: 'led-white', name: 'LED - White', group: 'Emissive', color: '#ffffff', metalness: 0, roughness: 0.4, emissive: '#ffffff', emissiveStrength: 4 },
  { id: 'led-red', name: 'LED - Red', group: 'Emissive', color: '#ff3030', metalness: 0, roughness: 0.4, emissive: '#ff2020', emissiveStrength: 4 },
  { id: 'led-blue', name: 'LED - Blue', group: 'Emissive', color: '#3080ff', metalness: 0, roughness: 0.4, emissive: '#2a70ff', emissiveStrength: 4 },
];

export const APPEARANCE_GROUPS = [...new Set(APPEARANCES.map((a) => a.group))];
export const appearanceById = (id: string | undefined) => APPEARANCES.find((a) => a.id === id);

/** Fusion links appearance to the physical material: the default look of each engineering material. */
const FROM_MATERIAL: Record<string, string> = {
  al6061: 'al-satin', steel: 'steel-satin', ss304: 'stainless', brass: 'brass', copper: 'copper', titanium: 'titanium',
  acrylic: 'acrylic-clear', glass: 'glass-clear', rubber: 'rubber-black', oak: 'oak', plywood: 'plywood', cf: 'textured-black', 'pa-cf': 'textured-black',
};

/** The appearance a body shows when none is assigned: from the part's material, else a plastic in the part colour. */
export function defaultAppearance(materialId: string, partColor: string): Appearance {
  const a = appearanceById(FROM_MATERIAL[materialId]);
  if (a) return a;
  return { id: '', name: 'Part colour (from material)', group: 'Plastic', color: partColor, metalness: 0, roughness: 0.45, clearcoat: 0.1 };
}

/** Library appearance plus the body's tweaks. */
export function resolveAppearance(id: string | undefined, over: AppearanceOverride | undefined, materialId: string, partColor: string): Appearance {
  const base = appearanceById(id) ?? defaultAppearance(materialId, partColor);
  return over ? { ...base, ...over } : base;
}
