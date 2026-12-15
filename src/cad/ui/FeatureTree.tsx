// SolidWorks FeatureManager / Onshape-style hierarchical Feature Tree:
// - Absorbed sketch nesting (sketches consumed by Extrude/Revolve/Loft/Sweep/Hole/SheetMetal nest under their parent)
// - Collapsible Feature Folders (group, rename, suppress all)
// - Search / filter box, Nested vs Flat toggle, Drag-and-drop reorder, Rollback bar, Right-click context menu
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Ico } from '../../ui/Ico';
import { cid, nextName, startSketch, useCadStore } from '../cadStore';
import type { Feature, FeatureType, SketchFeature } from '../types';

const ICON: Partial<Record<FeatureType, string>> = {
  thread: 'thread', text: 'text', sketch: 'sketch', plane: 'planefeat', extrude: 'cadextrude', revolve: 'revolve',
  fillet: 'fillet', chamfer: 'chamfer', shell: 'shell', hole: 'hole', pattern: 'linear', mirror: 'mirror',
  primitive: 'box', loft: 'loft', sweep: 'sweep', import: 'import', sheetmetal: 'sheetmetal', flange: 'flange',
  hem: 'hem', jog: 'jog', louver: 'louver', rip: 'rip', sketchBend: 'jog', miterFlange: 'flange', formed: 'louver',
  convertSheet: 'sheetmetal', loftedBend: 'loft', rib: 'rib', split: 'split', boolean: 'boolean', helix: 'helix',
  coil: 'coil', draft: 'draft', wrap: 'wrap', offsetSurface: 'surfoffset', thicken: 'thicken', fillSurface: 'fillsurf',
  ruledSurface: 'ruled', extendSurface: 'extendsurf', deleteFace: 'delface', fillGaps: 'fillgaps', replaceFace: 'replaceface',
  moveFace: 'moveface', script: 'script',
};

const iconOf = (f: Feature): string => {
  const x = f as { mode?: string; kind?: string };
  if (f.type === 'extrude' && x.mode === 'cut') return 'cut';
  if (f.type === 'pattern') return x.kind === 'circular' ? 'circular' : x.kind === 'fill' ? 'patfill' : x.kind === 'table' ? 'pattable' : x.kind === 'points' ? 'point' : x.kind === 'curve' ? 'sweep' : 'linear';
  if (f.type === 'boolean') return (f as { op: string }).op === 'subtract' ? 'subtract' : (f as { op: string }).op === 'intersect' ? 'intersect' : 'boolean';
  return ICON[f.type] ?? 'box';
};

const STD_PLANES: Array<['XY' | 'XZ' | 'YZ', string]> = [['XY', 'Top plane'], ['XZ', 'Front plane'], ['YZ', 'Right plane']];

const IB = ({ title, onClick, children, danger }: { title: string; onClick: () => void; children: ReactNode; danger?: boolean }) => (
  <button type="button" title={title} aria-label={title} onClick={onClick} className={`flex h-5 w-5 items-center justify-center rounded ${danger ? 'text-err hover:bg-[rgba(239,107,115,.15)]' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}>{children}</button>
);

/** Returns the sketch feature IDs consumed by feature `f` (for SolidWorks-style absorbed sketch nesting). */
function consumedSketchIds(f: Feature, sketchIds: Set<string>): string[] {
  const x = f as unknown as Record<string, unknown>;
  const out: string[] = [];
  const push = (v: unknown) => { if (typeof v === 'string' && sketchIds.has(v) && !out.includes(v)) out.push(v); };
  push(x.sketch);
  push(x.profile);
  push(x.path);
  push(x.boundary);
  if (Array.isArray(x.sketches)) for (const id of x.sketches) push(id);
  return out;
}

interface CtxMenu {
  x: number;
  y: number;
  feature: Feature;
  index: number;
}

export function FeatureTree() {
  const doc = useCadStore((s) => s.doc);
  const build = useCadStore((s) => s.build);
  const mode = useCadStore((s) => s.mode);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [originOpen, setOriginOpen] = useState(false);
  const [nested, setNested] = useState(true);
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [folderOpen, setFolderOpen] = useState<Record<string, boolean>>({});
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dropIdx, setDropIdx] = useState<number | null>(null);
  const [ctx, setCtx] = useState<CtxMenu | null>(null);
  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [customFolders, setCustomFolders] = useState<string[]>([]);

  const picking = mode.kind === 'pickPlane';
  useEffect(() => { if (picking) setOriginOpen(true); }, [picking]);
  useEffect(() => {
    if (!ctx) return;
    const close = () => setCtx(null);
    window.addEventListener('click', close);
    window.addEventListener('keydown', close);
    return () => { window.removeEventListener('click', close); window.removeEventListener('keydown', close); };
  }, [ctx]);

  const limit = doc.rollback ?? doc.features.length;
  const idle = mode.kind === 'none' || (mode.kind === 'pickPlane' && mode.then === 'sketch');
  const s = useCadStore.getState();

  const edit = (f: Feature) => {
    if (mode.kind !== 'none') return;
    if (f.type === 'sketch') {
      useCadStore.setState({ mode: { kind: 'sketch', id: f.id, isNew: false, original: f as SketchFeature }, tool: 'select', sketchSel: [] });
      useCadStore.getState().aim('normal');
    } else {
      useCadStore.setState({ mode: { kind: 'feature', feature: structuredClone(f), isNew: false, pick: 'none' } });
    }
  };

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= doc.features.length) return;
    const fs = [...doc.features];
    const [item] = fs.splice(from, 1);
    if (!item) return;
    fs.splice(to, 0, item);
    s.setDoc('Reorder', { ...doc, features: fs });
  };

  const duplicateFeature = (f: Feature, index: number) => {
    const copy = structuredClone(f);
    copy.id = cid(f.type.slice(0, 2));
    copy.name = nextName(doc, f.name.replace(/\s*\d+$/, ''));
    const fs = [...doc.features];
    fs.splice(index + 1, 0, copy);
    s.setDoc(`Duplicate ${f.name}`, { ...doc, features: fs });
  };

  const setLimit = (n: number) => s.setDoc('Roll back', { ...doc, rollback: n >= doc.features.length ? undefined : n });

  // Build SolidWorks-style absorbed sketch map (parent feature id -> child sketch features)
  const { absorbedBy, childrenOf } = useMemo(() => {
    const skIds = new Set(doc.features.filter((f) => f.type === 'sketch').map((f) => f.id));
    const absorbed = new Map<string, string>(); // sketchId -> first parent featureId
    const kids = new Map<string, Feature[]>(); // parentFeatureId -> child sketches
    const byId = new Map(doc.features.map((f) => [f.id, f]));
    for (const f of doc.features) {
      if (f.type === 'sketch') continue;
      const refs = consumedSketchIds(f, skIds);
      for (const sid of refs) {
        if (!absorbed.has(sid)) {
          absorbed.set(sid, f.id);
          const list = kids.get(f.id) ?? [];
          const sk = byId.get(sid);
          if (sk) list.push(sk);
          kids.set(f.id, list);
        }
      }
    }
    return { absorbedBy: absorbed, childrenOf: kids };
  }, [doc.features]);

  const allFolders = useMemo(() => {
    const set = new Set<string>(customFolders);
    for (const f of doc.features) if (f.folder) set.add(f.folder);
    return [...set];
  }, [doc.features, customFolders]);

  const q = filter.trim().toLowerCase();
  const matches = (f: Feature): boolean => {
    if (!q) return true;
    if (f.name.toLowerCase().includes(q) || f.type.toLowerCase().includes(q) || (f.folder ?? '').toLowerCase().includes(q)) return true;
    const kids = childrenOf.get(f.id) ?? [];
    return kids.some((k) => k.name.toLowerCase().includes(q));
  };

  const Gap = ({ at }: { at: number }) =>
    at === limit ? (
      <div className="group/rb relative my-0.5 h-[7px] cursor-pointer" data-testid="rollback-bar" title={doc.rollback === undefined ? 'Rollback bar: click a gap above to roll the model back' : 'Rollback bar (click the bottom gap to roll forward)'} onClick={() => setLimit(doc.features.length)}>
        <div className="absolute inset-x-0 top-[3px] h-[3px] rounded-full bg-accent-hi" />
        <div className="absolute -left-1 top-[1px] h-[5px] w-[5px] rounded-full bg-accent-soft" />
      </div>
    ) : (
      <div className="group/rb relative h-[4px] cursor-pointer" onClick={() => setLimit(at)} title="Roll back to here">
        <div className="absolute inset-x-1 top-[2px] h-px bg-transparent group-hover/rb:bg-accent-hi" />
      </div>
    );

  const renderRow = (f: Feature, i: number, isChild = false) => {
    const err = build?.errors[f.id];
    const fi = build?.info?.[f.id];
    const solved = f.type === 'sketch' ? build?.solved[f.id] : undefined;
    const rolled = i >= limit;
    const kids = nested && !isChild ? (childrenOf.get(f.id) ?? []) : [];
    const isExp = expanded[f.id] ?? false;

    return (
      <div key={f.id}>
        {!isChild && i === 0 && !q && <Gap at={0} />}
        <div
          draggable={!isChild && mode.kind === 'none'}
          onDragStart={() => setDragIdx(i)}
          onDragOver={(e) => { if (dragIdx !== null && dragIdx !== i && !isChild) { e.preventDefault(); setDropIdx(i); } }}
          onDragLeave={() => { if (dropIdx === i) setDropIdx(null); }}
          onDrop={(e) => {
            e.preventDefault();
            if (dragIdx !== null && !isChild) move(dragIdx, i);
            setDragIdx(null);
            setDropIdx(null);
          }}
          onDragEnd={() => { setDragIdx(null); setDropIdx(null); }}
          onContextMenu={(e) => { e.preventDefault(); setCtx({ x: e.clientX, y: e.clientY, feature: f, index: i }); }}
          className={`group flex items-center gap-1 rounded-ui-sm px-1 py-[4px] hover:bg-surface-3 ${rolled || f.suppressed ? 'opacity-40' : ''} ${err ? 'bg-[rgba(239,107,115,.08)]' : ''} ${dropIdx === i ? 'ring-1 ring-accent-hi' : ''}`}
          data-feature={f.id}
        >
          {!isChild && (
            kids.length > 0 ? (
              <button
                type="button"
                aria-label={isExp ? `Collapse ${f.name}` : `Expand ${f.name}`}
                data-testid={`tree-expand-${f.id}`}
                onClick={() => setExpanded((m) => ({ ...m, [f.id]: !isExp }))}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted hover:text-ink"
              >
                <Ico name="chevron" size={11} className={`transition-transform ${isExp ? 'rotate-90' : ''}`} />
              </button>
            ) : (
              <span className="inline-block h-4 w-4 shrink-0" />
            )
          )}
          {err ? (
            <button type="button" title={err} aria-label={`Error: ${err}`} data-testid="feature-error" onClick={() => s.set({ buildError: `${f.name}: ${err}` })} className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-err hover:bg-[rgba(239,107,115,.15)]">
              <Ico name="warning" size={14} />
            </button>
          ) : (
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-accent-soft"><Ico name={iconOf(f)} size={15} /></span>
          )}
          {renaming === f.id ? (
            <input autoFocus defaultValue={f.name} onBlur={(e) => { s.updateFeature(f.id, { name: e.target.value || f.name }, 'Rename'); setRenaming(null); }} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} className="min-w-0 flex-1 rounded border border-line bg-surface-2 px-1 text-[12px]" />
          ) : (
            <button
              type="button"
              className={`min-w-0 flex-1 truncate text-left font-semibold ${err ? 'text-err' : picking && f.type === 'plane' && !f.suppressed ? 'text-accent-soft' : 'text-ink'}`}
              onClick={() => {
                if (picking && f.type === 'plane' && !f.suppressed) {
                  useCadStore.setState({ mode: { kind: 'none' } });
                  startSketch({ kind: 'feature', id: f.id });
                }
              }}
              onDoubleClick={() => edit(f)}
              title={err ?? (picking && f.type === 'plane' && !f.suppressed ? 'Click to sketch on this plane' : 'Double-click to edit · Right-click for options')}
            >
              {f.name}
              {solved && <span className={`ml-1 text-[10px] font-normal ${solved.dof === 0 ? 'text-ok' : 'text-info'}`}>{solved.dof === 0 ? 'fully defined' : `${solved.dof} free`}</span>}
              {fi?.frozen && <span className="ml-1 text-[10px] font-normal text-info" data-testid="frozen-badge" title={fi.note}>frozen</span>}
              {f.suppressed && f.freezeChildren && <span className="ml-1 text-[10px] font-normal text-info">frozen</span>}
            </button>
          )}
          <span className={`${confirmDel === f.id ? 'hidden' : 'hidden group-hover:flex'} shrink-0 items-center gap-0.5`}>
            <IB title="Edit" onClick={() => edit(f)}><Ico name="edit" size={12} /></IB>
            <IB title={f.suppressed ? 'Unsuppress' : 'Suppress'} onClick={() => s.updateFeature(f.id, { suppressed: !f.suppressed }, 'Suppress')}><Ico name={f.suppressed ? 'active' : 'suppress'} size={12} /></IB>
            {!isChild && <IB title="Move up" onClick={() => move(i, i - 1)}><Ico name="up" size={12} /></IB>}
            {!isChild && <IB title="Move down" onClick={() => move(i, i + 1)}><Ico name="down" size={12} /></IB>}
            <IB title="Delete…" danger onClick={() => setConfirmDel(f.id)}><Ico name="delete" size={12} /></IB>
          </span>
        </div>

        {confirmDel === f.id && (
          <div role="alertdialog" aria-label={`Delete ${f.name}?`} className="mx-1 mb-1 flex flex-col gap-1 rounded-md border border-err p-1.5" data-testid="confirm-delete">
            <p className="m-0 text-[11.5px] text-err">Delete “{f.name}”? Features that use it may fail. Ctrl+Z undoes it.</p>
            <div className="flex gap-1">
              <button type="button" autoFocus className="rounded border border-err px-2 py-0.5 text-[11.5px] font-bold text-err hover:bg-[rgba(239,107,115,.15)]" data-testid="confirm-delete-yes" onClick={() => { setConfirmDel(null); s.setDoc(`Delete ${f.name}`, { ...doc, features: doc.features.filter((x) => x.id !== f.id), rollback: undefined }); }}>Delete</button>
              <button type="button" className="rounded border border-line px-2 py-0.5 text-[11.5px] text-muted hover:bg-surface-3" data-testid="confirm-delete-no" onClick={() => setConfirmDel(null)}>Cancel</button>
            </div>
          </div>
        )}

        {kids.length > 0 && (isExp || !!q) && (
          <div className="ml-5 border-l border-line pl-1.5" data-testid={`tree-children-${f.id}`}>
            {kids.map((k) => {
              const ki = doc.features.findIndex((x) => x.id === k.id);
              return renderRow(k, ki >= 0 ? ki : i, true);
            })}
          </div>
        )}
        {!isChild && !q && <Gap at={i + 1} />}
      </div>
    );
  };

  // Group top-level items into folders (preserving order of first appearance)
  const topItems = doc.features
    .map((f, i) => ({ f, i }))
    .filter(({ f }) => !(nested && f.type === 'sketch' && absorbedBy.has(f.id)))
    .filter(({ f }) => matches(f));

  const renderedFolders = new Set<string>();

  return (
    <div data-testid="feature-tree" className="text-[12.5px]">
      {/* Filter & Nested/Folder controls */}
      <div className="mb-1.5 flex items-center gap-1">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter features…"
          aria-label="Filter features"
          data-testid="tree-filter"
          className="min-w-0 flex-1 rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[11.5px] text-ink outline-none focus:border-accent-hi"
        />
        <button
          type="button"
          data-testid="tree-mode-toggle"
          title={nested ? 'SolidWorks nested tree (click for flat Onshape list)' : 'Flat feature list (click for SolidWorks nested tree)'}
          onClick={() => setNested((v) => !v)}
          className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-bold ${nested ? 'border-accent bg-accent/20 text-accent-soft' : 'border-line text-muted hover:text-ink'}`}
        >
          {nested ? 'Nested' : 'Flat'}
        </button>
        <button
          type="button"
          data-testid="tree-add-folder"
          title="Create a feature folder"
          onClick={() => { setAddingFolder((v) => !v); setNewFolderName(`Folder ${allFolders.length + 1}`); }}
          className="rounded-md border border-line px-1.5 py-0.5 text-[10.5px] font-bold text-muted hover:bg-surface-3 hover:text-ink"
        >
          + Folder
        </button>
      </div>

      {addingFolder && (
        <form
          className="mb-1.5 flex items-center gap-1 rounded-md border border-accent/60 bg-surface-2 p-1"
          onSubmit={(e) => {
            e.preventDefault();
            const n = newFolderName.trim();
            if (n && !allFolders.includes(n)) setCustomFolders((fl) => [...fl, n]);
            setAddingFolder(false);
          }}
        >
          <input autoFocus value={newFolderName} onChange={(e) => setNewFolderName(e.target.value)} placeholder="Folder name" className="min-w-0 flex-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[11.5px] text-ink outline-none" />
          <button type="submit" className="rounded bg-accent px-1.5 py-0.5 text-[11px] font-bold text-white">Add</button>
          <button type="button" aria-label="Cancel new folder" onClick={() => setAddingFolder(false)} className="px-1 text-[11px] text-muted hover:text-ink">×</button>
        </form>
      )}

      {/* Origin + Standard Planes */}
      <button type="button" className="flex w-full items-center gap-1.5 rounded-ui-sm px-1 py-1 text-left text-muted hover:bg-surface-3" onClick={() => setOriginOpen((v) => !v)} aria-expanded={originOpen}>
        <Ico name="chevron" size={12} className={`transition-transform ${originOpen ? 'rotate-90' : ''}`} />
        <Ico name="origin" size={15} />
        <span className="font-semibold">Origin</span>
      </button>
      {originOpen && (
        <div className="ml-4 border-l border-line pl-1">
          {STD_PLANES.map(([n, label]) => (
            <button key={n} type="button" disabled={!idle} onClick={() => startSketch({ kind: 'std', name: n })} title={`Sketch on the ${label.toLowerCase()}`} className="flex w-full items-center gap-1.5 rounded-ui-sm px-1.5 py-1 text-left text-muted hover:bg-surface-3 hover:text-ink disabled:opacity-40" data-plane={n}>
              <Ico name="planefeat" size={14} /> {label}
            </button>
          ))}
        </div>
      )}

      {/* Features & Folders */}
      {topItems.map(({ f, i }) => {
        if (f.folder && nested) {
          if (renderedFolders.has(f.folder)) return null;
          renderedFolders.add(f.folder);
          const folderName = f.folder;
          const items = topItems.filter((x) => x.f.folder === folderName);
          const open = folderOpen[folderName] ?? true;
          const allSup = items.every((x) => x.f.suppressed);
          return (
            <div key={`folder-${folderName}`} className="my-0.5" data-testid={`tree-folder-${folderName}`}>
              <div className="group flex items-center gap-1 rounded-ui-sm px-1 py-1 hover:bg-surface-3">
                <button type="button" onClick={() => setFolderOpen((m) => ({ ...m, [folderName]: !open }))} className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-bold text-ink">
                  <Ico name="chevron" size={11} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
                  <Ico name="tree" size={14} className="text-warn" />
                  <span className="truncate">{folderName}</span>
                  <span className="text-[10.5px] font-normal text-faint">({items.length})</span>
                </button>
                <span className="hidden gap-0.5 group-hover:flex">
                  <IB title={allSup ? 'Unsuppress folder' : 'Suppress folder'} onClick={() => s.setDoc(`Toggle ${folderName}`, { ...doc, features: doc.features.map((x) => (x.folder === folderName ? { ...x, suppressed: !allSup } : x)) })}><Ico name={allSup ? 'active' : 'suppress'} size={12} /></IB>
                  <IB title="Ungroup folder" onClick={() => s.setDoc(`Ungroup ${folderName}`, { ...doc, features: doc.features.map((x) => (x.folder === folderName ? { ...x, folder: undefined } : x)) })}><Ico name="close" size={12} /></IB>
                </span>
              </div>
              {open && (
                <div className="ml-4 border-l border-line pl-1.5">
                  {items.map((x) => renderRow(x.f, x.i, false))}
                </div>
              )}
            </div>
          );
        }
        return renderRow(f, i, false);
      })}

      {/* Empty custom folders ready to accept features */}
      {allFolders.filter((fn) => !renderedFolders.has(fn)).map((fn) => (
        <div key={`empty-folder-${fn}`} className="flex items-center gap-1.5 rounded-ui-sm px-1 py-1 text-muted">
          <Ico name="tree" size={14} className="text-warn" />
          <span className="flex-1 truncate font-semibold">{fn}</span>
          <span className="text-[10px] text-faint">(empty · right-click feature to move)</span>
        </div>
      ))}

      {doc.rollback !== undefined && (
        <button type="button" className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-ui-sm border border-dashed border-accent px-2 py-1 text-[12px] font-bold text-accent-soft" onClick={() => setLimit(doc.features.length)}>
          <Ico name="rollback" size={14} /> Rolled back: show all features
        </button>
      )}
      {!doc.features.length && <p className="m-0 mt-2 text-[12.5px] text-muted">Start with <b>Sketch</b>: pick the Top plane, draw a rectangle or circle, add dimensions, then <b>Extrude</b>.</p>}

      {/* SolidWorks / Onshape Right-Click Context Menu */}
      {ctx && (
        <div
          role="menu"
          style={{ left: Math.min(ctx.x, window.innerWidth - 200), top: Math.min(ctx.y, window.innerHeight - 260) }}
          className="fixed z-50 w-48 rounded-lg border border-line-strong bg-surface py-1 text-[12px] shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="border-b border-line px-3 py-1 text-[11px] font-bold text-muted">{ctx.feature.name}</div>
          {ctx.feature.type === 'plane' && !ctx.feature.suppressed && (
            <button type="button" role="menuitem" data-testid="ctx-sketch-on-plane" className="block w-full px-3 py-1.5 text-left font-semibold text-accent-soft hover:bg-surface-3" onClick={() => { startSketch({ kind: 'feature', id: ctx.feature.id }); setCtx(null); }}>Sketch on plane</button>
          )}
          <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-ink hover:bg-surface-3" onClick={() => { edit(ctx.feature); setCtx(null); }}>Edit {ctx.feature.type === 'sketch' ? 'sketch' : 'feature'}</button>
          <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-ink hover:bg-surface-3" onClick={() => { setRenaming(ctx.feature.id); setCtx(null); }}>Rename</button>
          <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-ink hover:bg-surface-3" onClick={() => { s.updateFeature(ctx.feature.id, { suppressed: !ctx.feature.suppressed }, 'Suppress'); setCtx(null); }}>{ctx.feature.suppressed ? 'Unsuppress' : 'Suppress'}</button>
          <button type="button" role="menuitem" data-testid="ctx-freeze-children" title="Keep dependent children frozen at their last built geometry while this feature is suppressed" className="block w-full px-3 py-1.5 text-left text-ink hover:bg-surface-3" onClick={() => { s.updateFeature(ctx.feature.id, { freezeChildren: !ctx.feature.freezeChildren }, ctx.feature.freezeChildren ? 'Unfreeze children' : 'Freeze children'); setCtx(null); }}>{ctx.feature.freezeChildren ? 'Unfreeze children' : 'Freeze children'}</button>
          <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-ink hover:bg-surface-3" onClick={() => { duplicateFeature(ctx.feature, ctx.index); setCtx(null); }}>Duplicate</button>
          <button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-ink hover:bg-surface-3" onClick={() => { setLimit(ctx.index + 1); setCtx(null); }}>Roll back to here</button>
          {allFolders.length > 0 && (
            <div className="border-t border-line py-1">
              <div className="px-3 py-0.5 text-[10.5px] font-bold uppercase text-faint">Move to folder</div>
              {allFolders.map((fn) => (
                <button key={fn} type="button" role="menuitem" className="block w-full px-3 py-1 text-left text-ink hover:bg-surface-3" onClick={() => { s.updateFeature(ctx.feature.id, { folder: fn }, `Move to ${fn}`); setCtx(null); }}>
                  {ctx.feature.folder === fn ? '✓ ' : ''}{fn}
                </button>
              ))}
              {ctx.feature.folder && (
                <button type="button" role="menuitem" className="block w-full px-3 py-1 text-left text-muted hover:bg-surface-3" onClick={() => { s.updateFeature(ctx.feature.id, { folder: undefined }, 'Remove from folder'); setCtx(null); }}>
                  Remove from folder
                </button>
              )}
            </div>
          )}
          <button type="button" role="menuitem" className="block w-full border-t border-line px-3 py-1.5 text-left text-err hover:bg-surface-3" onClick={() => { setConfirmDel(ctx.feature.id); setCtx(null); }}>Delete…</button>
        </div>
      )}
    </div>
  );
}
