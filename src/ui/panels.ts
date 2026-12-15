import type { ComponentType } from 'react';
import type { SidebarTab } from '../store/useAppStore';

export interface PanelDef {
  tab: SidebarTab;
  title: string;
  order: number;
  Component: ComponentType;
  /** Collapsed by default. */
  collapsed?: boolean;
  /** Ico name for the header; defaults to the title map below. */
  icon?: string;
}

/** Sidebar sections contributed by feature modules (each phase adds its own). */
export const panels: PanelDef[] = [];
export function registerPanel(def: PanelDef) {
  panels.push(def);
  panels.sort((a, b) => a.order - b.order);
}

/** Icon (from the shared Ico set) shown next to each sidebar tool's title. */
const PANEL_ICONS: Record<string, string> = {
  'AI designer': 'sparkle',
  'Add text': 'text',
  'Analysis & repair': 'analyze',
  'Arrange / align': 'arrange',
  'Assembly & materials': 'assembly',
  Booleans: 'boolean',
  'CNC / laser (CAM)': 'cam',
  'Cut / split': 'scissors',
  'Drill hole': 'hole',
  'Extrude SVG': 'extrude',
  'Fillet / chamfer': 'fillet',
  'Fit / tolerance': 'tolerance',
  'Generator parameters': 'sliders',
  'Generators (OpenSCAD)': 'gear',
  Hollow: 'shell',
  'Image import': 'image',
  'Lithophane maker': 'lithophane',
  Measure: 'ruler',
  'Move by two points': 'points',
  'Name display': 'tag',
  Orientation: 'layflat',
  Paint: 'brush',
  Parts: 'parts',
  'Pattern / copies': 'linear',
  Primitives: 'shapes',
  Project: 'folder',
  'Resize / scale': 'resize',
  'Rotate / mirror': 'mirror',
  'Simplify / smooth / extrude': 'mesh',
  'Sketch and extrude': 'sketch',
  'Slicer paint (supports, seam, modifiers)': 'support',
  'Snap / align to axis': 'snap',
  'Split for the print bed': 'split',
  Supports: 'support',
  Symmetrize: 'symmetric',
  'Versions / share': 'history',
};

export const panelIcon = (def: Pick<PanelDef, 'title' | 'icon'>) => def.icon ?? PANEL_ICONS[def.title] ?? 'wrench';
