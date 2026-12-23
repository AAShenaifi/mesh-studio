import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Fonts are bundled locally: COEP require-corp blocks Google Fonts.
import '@fontsource/cairo/400.css';
import '@fontsource/cairo/600.css';
import '@fontsource/cairo/700.css';
import '@fontsource/cairo/800.css';
import './index.css';
import './features';
import { App } from './App';
import { AppErrorBoundary } from './ui/AppErrorBoundary';
import { useAppStore } from './store/useAppStore';
import { useSceneStore } from './store/useSceneStore';
import { useSettingsStore } from './store/useSettingsStore';
import * as geo from './scene/geometry';
import { analyzeObject } from './features/analysis/analysisStore';
import { useCutStore } from './features/cut/cutStore';
import { useImageImportStore } from './features/imageImport/store';
import { addPrimitive, runBoolean } from './features/booleans/ops';
import { snapToObjects } from './viewport/Gizmo';
import { constrainDrag, useAlignGuides, useDragModifiers } from './viewport/alignGuides';
import { GENERATORS } from './features/generators/catalog';
import { renderToObject } from './features/generators/generate';
import { Box3, Vector3 } from 'three';
import { measure, measureViewport, pickFeature, useMeasureStore } from './features/measure/featureMeasure';
import { flatShape, useTextStore } from './features/tools/surfaceText';
import { ghostInfo } from './features/tools/TextGhost';
import * as projectApi from './features/project/project';
import { applyFillet, useFilletStore } from './features/model/fillet';
import { viewportApi } from './features/model/shared';
import { applyFit, fitPickFrom, useFitStore } from './features/model/fit';
import { splitForBed, useSplitStore } from './features/model/plateSplit';
import { addSupports, useSupportStore } from './features/model/supports';
import { runSketch, useSketchStore } from './features/model/sketch';
import { runSymmetrize, useSymStore } from './features/model/symmetrize';
import { previewSettled, usePreviewStore } from './features/booleans/preview';
import { snapToFaces, surfaceSamples, worldSamples } from './viewport/faceSnap';
import { meshRegistry } from './viewport/SceneObjects';
import { flushAutosave, hasUnsavedWork, useProjectStore } from './features/project/autosave';
import { IS_WEB } from './platform';
import { lastStepStats, stepFile } from './features/export/moreWriters';

// Small inspection hook for automated tests and power users (read the stores, call actions).
(window as unknown as { __meshStudio: unknown }).__meshStudio = { model: { viewport: viewportApi, fillet: useFilletStore, applyFillet, fit: useFitStore, applyFit, fitPickFrom, split: useSplitStore, splitForBed, supports: useSupportStore, addSupports, sketch: useSketchStore, runSketch, sym: useSymStore, runSymmetrize, boolPreview: usePreviewStore, previewSettled,
    /** Face snap of object `id` at its current place against the other visible objects (tests). */
    faceSnap: (id: string, axes: string, dist: number) => {
      const s = useSceneStore.getState();
      const o = s.objects.find((x) => x.id === id)!;
      const meshes = s.objects.filter((x) => x.id !== id && x.visible).map((x) => meshRegistry.get(x.id)).filter((m) => !!m) as never[];
      const r = snapToFaces(worldSamples(surfaceSamples(o), o, new Vector3()), meshes, axes, dist, meshRegistry.get(id));
      return { dx: r.delta.x, dy: r.delta.y, dz: r.delta.z, hits: r.hits.join(', ') };
    } }, project: { ...projectApi, flush: flushAutosave, store: useProjectStore }, text: useTextStore, textShape: flatShape, ghost: ghostInfo, app: useAppStore, scene: useSceneStore, settings: useSettingsStore, geo, analyze: analyzeObject, cut: useCutStore, imageImport: useImageImportStore, tools: { addPrimitive, runBoolean }, measure: { pickFeature, measure, store: useMeasureStore, viewport: measureViewport },
  /** STEP text of the given objects (all when omitted) plus the surfaces found per part (tests). */
  step: (ids?: string[], curved = true) => {
    const s = useSceneStore.getState();
    const objs = s.objects.filter((o) => (ids ? ids.includes(o.id) : true));
    const text = stepFile(objs.map((o) => ({ name: o.name, positions: geo.worldPositions(o), faceColors: o.faceColors })), s.palette, 'mm', 'test.step', curved);
    return { text, parts: lastStepStats.parts };
  },
  generators: { list: GENERATORS, code: (name: string, code: string) => renderToObject(name, code, {}), codeWith: (name: string, code: string, values: Record<string, string | number | boolean>) => renderToObject(name, code, values), render: (id: string) => { const g = GENERATORS.find((x) => x.id === id)!; return renderToObject(g.name, g.scad, {}, g.id); } },
  /** Lazily loaded workspaces and tools (tests). */
  slicer: () => import('./slicer/api'),
  cad: () => import('./cad/api'),
  studio: () => import('./studio/api'),
  cam: () => import('./cam/api'),
  resin: () => import('./resin/api'),
  draft: () => import('./draft/api'),
  render: () => import('./cad/render/api'),
  printers: () => import('./printers/api'),
  scans: () => import('./features/pointcloud/api'),
  assembly: () => import('./features/assembly/mate'),
  litho: () => import('./features/lithophane/api'),
  clipboard: () => import('./features/clipboard/clipboard'),
  modeltools: () => import('./features/modeltools/api'),
  versions: () => import('./features/project/versions'),
  collab: () => import('./collab/api'),
  /** Object-snap maths for tests: boxes as [minX,minY,minZ,maxX,maxY,maxZ]. */
  snapToObjects: (box: number[], others: number[][], axes: string, d: number) => {
    const b = (a: number[]) => new Box3(new Vector3(a[0], a[1], a[2]), new Vector3(a[3], a[4], a[5]));
    const r = snapToObjects(b(box), others.map(b), axes, d);
    return { dx: r.delta.x, dy: r.delta.y, dz: r.delta.z, hits: r.hits.join(', '), at: r.at };
  },
  /** Ctrl/Shift drag-axis constraint (tests). */
  dragModifiers: useDragModifiers,
  alignGuides: useAlignGuides,
  constrainDrag: (start: [number, number, number], pos: [number, number, number], ctrl: boolean, shift: boolean) => {
    const r = constrainDrag(new Vector3(...start), new Vector3(...pos), ctrl, shift);
    return [r.x, r.y, r.z];
  },
};

// Anything that escapes a handler becomes a visible message instead of a silent failure.
const benign = /ResizeObserver loop|AbortError|The user aborted/;
window.addEventListener('unhandledrejection', (e) => {
  const msg = e.reason instanceof Error ? e.reason.message : String(e.reason);
  if (benign.test(msg)) return;
  console.warn('[mesh-studio] unhandled rejection:', e.reason);
  useAppStore.getState().setError(`Something went wrong: ${msg}`);
});
window.addEventListener('error', (e) => {
  if (!e.message || benign.test(e.message)) return;
  useAppStore.getState().setError(`Something went wrong: ${e.message}`);
});
// Warn before leaving with edits that only live in this tab.
window.addEventListener('beforeunload', (e) => {
  if (hasUnsavedWork()) {
    e.preventDefault();
  }
});
// Notify the local desktop server when the window closes so MeshStudio.exe exits cleanly.
if (!IS_WEB) window.addEventListener('pagehide', () => {
  try { navigator.sendBeacon('/app/closing'); } catch { /* ignore */ }
});
// Desktop app: take CAD commands from Claude (design_mcp.py → local server → this window).
if (!IS_WEB) void import('./mcp/designBridge').then((m) => m.startDesignBridge());

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing from index.html');

createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
