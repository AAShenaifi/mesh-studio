import { create } from 'zustand';
import { selectedObjects, useSceneStore } from '../store/useSceneStore';
import { useAppStore } from '../store/useAppStore';
import { GeneratorParams } from '../features/generators/GeneratorsPanel';
import { useImageImportStore } from '../features/imageImport/store';
import { useLithoStore } from '../features/lithophane/store';
import { Button } from './primitives';
import type { SceneObject } from '../scene/types';

/** Floating edit box state: minimised or not (re-opens whenever a new editable object is made). */
export const useEditOverlay = create<{ collapsed: boolean; set: (c: boolean) => void }>()((set) => ({
  collapsed: false,
  set: (collapsed) => set({ collapsed }),
}));

/** What kind of live editing an object supports, if any. */
export function editKind(o: SceneObject | undefined): 'generator' | 'image' | 'litho' | 'cad' | null {
  if (!o) return null;
  if (o.source.kind === 'generator' && o.source.scad) return 'generator';
  if (o.source.litho) return 'litho';
  if (o.source.image) return 'image';
  if (o.source.cad) return 'cad';
  return null;
}

/** Opens the editor that made an object (generator overlay, image dialog, lithophane dialog, CAD). */
export function openEditor(o: SceneObject) {
  const k = editKind(o);
  if (k === 'generator') useEditOverlay.getState().set(false);
  else if (k === 'litho') useLithoStore.getState().openFor(o.source.litho!.blob, o.source.litho!.name, o.id, o.source.litho!.settings);
  else if (k === 'image') useImageImportStore.getState().openFor(o.source.image!.blob, o.source.image!.name, o.id, o.source.image!.settings);
  else if (k === 'cad') void import('../cad/cadStore').then((m) => m.openCadPart(o));
}

const LABEL = { generator: 'Parameters', image: 'Image settings', litho: 'Lithophane settings', cad: 'CAD part' } as const;

/** Parameters float over the model while an editable object is selected, so it is obvious where to edit it. */
export function EditOverlay() {
  const o = useSceneStore((s) => (s.selectedIds.length === 1 ? selectedObjects(s)[0] : undefined));
  const collapsed = useEditOverlay((s) => s.collapsed);
  const setCollapsed = useEditOverlay((s) => s.set);
  const tool = useAppStore((s) => s.activeTool);
  const kind = editKind(o);
  if (!o || !kind || (tool && tool !== 'measure')) return null;
  if (collapsed)
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        data-testid="edit-overlay-open"
        className="absolute right-3 top-3 z-10 rounded-full border border-accent bg-surface/95 px-3 py-1.5 text-[12.5px] font-bold text-ink shadow-lg backdrop-blur hover:bg-surface-3"
      >
        ⚙ {LABEL[kind]}: {o.name} ▸
      </button>
    );
  return (
    <section
      aria-label={`${LABEL[kind]} for ${o.name}`}
      data-testid="edit-overlay"
      className="absolute right-3 top-3 z-10 flex max-h-[calc(100%-24px)] w-[310px] flex-col overflow-hidden rounded-[12px] border border-accent/70 bg-surface/95 shadow-2xl backdrop-blur max-md:w-[260px]"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-bold uppercase tracking-[0.8px] text-accent-soft">{LABEL[kind]}</span>
          <span className="block truncate text-[13.5px] font-extrabold">{o.name}</span>
        </span>
        <button type="button" aria-label="Minimise" title="Minimise" onClick={() => setCollapsed(true)} className="rounded px-2 py-0.5 text-lg leading-none text-muted hover:bg-surface-3 hover:text-ink">
          –
        </button>
      </header>
      <div className="min-h-0 overflow-y-auto px-3 py-2.5">
        {kind === 'generator' ? (
          <GeneratorParams o={o} compact />
        ) : (
          <div className="flex flex-col gap-2 text-[12.5px] text-muted">
            <p className="m-0">
              {kind === 'cad'
                ? 'This part came from the CAD tab. Open it there to change sketches, dimensions and features.'
                : 'Change the picture, size, shape and depth, then press Update.'}
            </p>
            <Button variant="primary" onClick={() => openEditor(o)} data-testid="edit-overlay-action">
              {kind === 'cad' ? 'Edit in CAD' : 'Edit settings'}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
