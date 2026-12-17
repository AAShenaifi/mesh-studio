// Render workspace state. Scene settings and appearances live in the CAD document (saved with the
// part, like Fusion keeps them in the design); view-only state (open, selection, gallery, visual
// style) lives here.
import { create } from 'zustand';
import { useCadStore } from '../cadStore';
import type { CadDoc, Vec3 } from '../types';
import type { AppearanceOverride } from './appearances';

export type EnvPreset = 'studio-soft' | 'studio-bright' | 'studio-dark' | 'outdoor' | 'overcast' | 'warm-room' | 'hdri';
export type Quality = 'draft' | 'standard' | 'high' | 'final';

export interface NamedView {
  name: string;
  pos: Vec3;
  target: Vec3;
  fov: number;
}

export interface CadRenderSettings {
  /** Appearance per body index (library id + tweaks). */
  bodies: Record<string, { appearance?: string; over?: AppearanceOverride }>;
  /** Layer lines like an FDM print on every body (see printedLayers.ts). */
  printed: boolean;
  /** Layer height of the printed look, mm. */
  layerHeight: number;
  env: EnvPreset;
  /** Environment brightness (×). */
  brightness: number;
  /** Environment rotation about the vertical axis, degrees. */
  rotation: number;
  background: 'environment' | 'color' | 'transparent';
  bgColor: string;
  ground: boolean;
  groundColor: string;
  /** 0 = mirror-like floor … 1 = matte floor. */
  groundRoughness: number;
  keyLight: boolean;
  keyIntensity: number;
  /** Key light direction, degrees. */
  keyAzimuth: number;
  keyElevation: number;
  tone: 'aces' | 'agx' | 'neutral';
  exposure: number;
  fov: number;
  dof: boolean;
  /** Focus distance, mm (0 = the model centre). */
  focus: number;
  fStop: number;
  views: NamedView[];
  width: number;
  height: number;
  quality: Quality;
  /** Samples the in-canvas render stops at. */
  liveQuality: Exclude<Quality, 'draft'>;
  /** Smooth the path tracer's grain in the finished image (not in Draft). */
  denoise: boolean;
  format: 'png' | 'jpeg';
  transparent: boolean;
}

export const RENDER_DEFAULTS: CadRenderSettings = {
  bodies: {},
  printed: false,
  layerHeight: 0.2,
  env: 'studio-soft',
  brightness: 1,
  rotation: 0,
  background: 'environment',
  bgColor: '#f2f2f4',
  ground: true,
  groundColor: '#9a9aa0',
  groundRoughness: 0.6,
  keyLight: true,
  keyIntensity: 2,
  keyAzimuth: 35,
  keyElevation: 55,
  tone: 'aces',
  exposure: 1,
  fov: 35,
  dof: false,
  focus: 0,
  fStop: 4,
  views: [],
  width: 1920,
  height: 1080,
  quality: 'standard',
  liveQuality: 'standard',
  denoise: true,
  format: 'png',
  transparent: false,
};

/** Samples and light bounces per quality level (draft = rasterised, no path tracing). */
export const QUALITY: Record<Quality, { label: string; samples: number; bounces: number }> = {
  draft: { label: 'Draft (fast, rasterised)', samples: 1, bounces: 0 },
  standard: { label: 'Standard (64 samples)', samples: 64, bounces: 4 },
  high: { label: 'High (256 samples)', samples: 256, bounces: 6 },
  final: { label: 'Final (1024 samples)', samples: 1024, bounces: 8 },
};

export const renderOf = (doc: CadDoc): CadRenderSettings => ({ ...RENDER_DEFAULTS, ...doc.render });

/**
 * Changes render settings. `undoable` puts it on the undo stack (appearance assignment); sliders don't,
 * so dragging one does not flood the history. Neither rebuilds the geometry (see docForBuild).
 */
export function setRender(patch: Partial<CadRenderSettings>, undoable = false, label = 'Render settings') {
  const s = useCadStore.getState();
  const doc = { ...s.doc, render: { ...renderOf(s.doc), ...patch } };
  if (undoable) s.setDoc(label, doc);
  else useCadStore.setState({ doc });
}

/** Assigns an appearance (or clears it with undefined) to bodies. */
export function assignAppearance(bodyIdx: number[], id: string | undefined) {
  const r = renderOf(useCadStore.getState().doc);
  const bodies = { ...r.bodies };
  for (const i of bodyIdx) {
    if (id === undefined) delete bodies[i];
    else bodies[i] = { appearance: id };
  }
  setRender({ bodies }, true, 'Assign appearance');
}

/** Per-body tweak of the assigned appearance. */
export function tweakAppearance(bodyIdx: number, over: AppearanceOverride) {
  const r = renderOf(useCadStore.getState().doc);
  const cur = r.bodies[bodyIdx] ?? {};
  setRender({ bodies: { ...r.bodies, [bodyIdx]: { ...cur, over: { ...cur.over, ...over } } } });
}

/** Fusion "Visual Style" of the design (Part Studio) view. */
export type VisualStyle = 'shadedEdges' | 'shaded' | 'hiddenEdges' | 'wireframe';
export const VISUAL_STYLES: Array<[VisualStyle, string]> = [
  ['shadedEdges', 'Shaded with Visible Edges'],
  ['shaded', 'Shaded'],
  ['hiddenEdges', 'Shaded with Hidden Edges'],
  ['wireframe', 'Wireframe'],
];

export interface GalleryItem {
  url: string;
  name: string;
  w: number;
  h: number;
  time: number;
  blob: Blob;
}

interface RenderUI {
  open: boolean;
  /** Bodies picked in the render view (appearance target). */
  sel: number[];
  inCanvas: boolean;
  liveSamples: number;
  visualStyle: VisualStyle;
  /** Show assigned appearance colours in the Part Studio view. */
  designAppearance: boolean;
  gallery: GalleryItem[];
  /** Custom HDR environment loaded this session (not saved in the file). */
  hdriName: string | null;
}

const STYLE_KEY = 'mesh-studio-cad-visual-style';
const saved = (() => {
  try { return JSON.parse(localStorage.getItem(STYLE_KEY) ?? '{}') as Partial<RenderUI>; } catch { return {}; }
})();

export const useRenderUI = create<RenderUI>()(() => ({
  open: false,
  sel: [],
  inCanvas: false,
  liveSamples: 0,
  visualStyle: VISUAL_STYLES.some(([k]) => k === saved.visualStyle) ? saved.visualStyle! : 'shadedEdges',
  designAppearance: saved.designAppearance ?? true,
  gallery: [],
  hdriName: null,
}));

useRenderUI.subscribe((s, p) => {
  if (s.visualStyle === p.visualStyle && s.designAppearance === p.designAppearance) return;
  try { localStorage.setItem(STYLE_KEY, JSON.stringify({ visualStyle: s.visualStyle, designAppearance: s.designAppearance })); } catch { /* ignore */ }
});
