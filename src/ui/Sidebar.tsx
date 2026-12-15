import { useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useAppStore, type SidebarTab } from '../store/useAppStore';
import { useSceneStore } from '../store/useSceneStore';
import { pickFiles } from '../loaders/pickFiles';
import { ObjectList } from './ObjectList';
import { ObjectProperties } from './ObjectProperties';
import { UploadIcon } from './icons';
import { Button, Section } from './primitives';
import { panelIcon, panels } from './panels';
import { Ico } from './Ico';
import { useToolPrefs } from '../store/useToolPrefs';

const TABS: Array<{ id: SidebarTab; label: string; icon: string; hint: string }> = [
  { id: 'scene', label: 'Scene', icon: 'scene', hint: 'Objects, selection, project, measure and arrange' },
  { id: 'edit', label: 'Edit', icon: 'edit', hint: 'Cut, booleans, repair, resize, fillet and other mesh edits' },
  { id: 'paint', label: 'Paint', icon: 'palette', hint: 'Colours, orientation and slicer paint' },
  { id: 'create', label: 'Create', icon: 'create', hint: 'Shapes, generators, text, images and lithophanes' },
];

function DropZone() {
  const loading = useAppStore((s) => s.status.kind === 'loading');
  return (
    <button
      type="button"
      onClick={pickFiles}
      disabled={loading}
      className="w-full rounded-ui border-2 border-dashed border-line-strong px-3.5 py-5 text-center text-muted transition-colors hover:border-accent-hi hover:bg-accent/10 hover:text-ink"
    >
      <UploadIcon className="mx-auto mb-1.5" width={22} height={22} />
      <b className="block text-ink">Drop models anywhere</b>
      <span className="text-[12.5px]">or click to choose · STL, 3MF, OBJ, STEP, GLB…</span>
      <span className="mt-1 block text-[11.5px] text-muted">Files stay on this device.</span>
    </button>
  );
}

function ScenePanel() {
  const count = useSceneStore((s) => s.objects.length);
  return (
    <>
      <Section icon="parts" title={`Objects (${count})`} action={count > 0 && <Button variant="ghost" icon="plus" className="!min-h-7 !px-2 text-xs" onClick={pickFiles}>Add</Button>}>
        {count ? <ObjectList /> : <DropZone />}
      </Section>
      <Section icon="select" title="Selection">
        <ObjectProperties />
      </Section>
    </>
  );
}

// Extra words people search with, by tool title.
const KEYWORDS: Record<string, string> = {
  'Cut / split': 'slice plane connectors dovetail', Booleans: 'union subtract intersect combine', Hollow: 'shell wall drain',
  'Analysis & repair': 'watertight holes manifold weight volume thickness fix', 'Resize / scale': 'size inches dimensions',
  'Rotate / mirror': 'flip turn', Measure: 'distance ruler angle diameter radius', 'Arrange / align': 'layout distribute bed fill pack',
  'Pattern / copies': 'array linear circular grid duplicate', 'Generators (OpenSCAD)': 'gear box bin hook gridfinity thread parametric',
  'Add text': 'emboss engrave letters font arabic', Paint: 'colour color brush bucket mmu ams', Orientation: 'lay flat auto orient overhang',
  'Lithophane maker': 'photo picture lamp', 'Image import': 'png jpg relief heightmap', 'Fillet / chamfer': 'round bevel edges',
  'Fit / tolerance': 'clearance hole peg', 'Drill hole': 'countersink screw', 'Simplify / smooth / extrude': 'decimate reduce triangles brim ears',
  'Split for the print bed': 'too big large dowel', Supports: 'pillars overhang', 'Slicer paint (supports, seam, modifiers)': 'blocker enforcer seam',
  'Snap / align to axis': 'straighten level', 'Move by two points': 'align place', 'Versions / share': 'history link backup',
};

function ToolSearch({ shown }: { shown: typeof panels }) {
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const hits = term
    ? shown.filter((p) => `${p.title} ${KEYWORDS[p.title] ?? ''}`.toLowerCase().includes(term)).slice(0, 8)
    : [];
  const open = (title: string, tab: SidebarTab) => {
    const app = useAppStore.getState();
    app.setSidebarTab(tab);
    app.setPanelOpen(title, true);
    setQ('');
    window.setTimeout(() => document.querySelector(`[data-panel="${CSS.escape(title)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
  };
  return (
    <div className="relative shrink-0 border-b border-line px-2 py-1.5">
      <label className="flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2 text-muted focus-within:border-accent-hi">
        <Ico name="search" size={15} className="shrink-0" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) open(hits[0].title, hits[0].tab);
            if (e.key === 'Escape') setQ('');
          }}
          placeholder="Find a tool… (press /)"
          aria-label="Find a tool"
          data-testid="sidebar-search"
          className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-faint"
        />
      </label>
      {term && (
        <ul className="absolute left-2 right-2 top-full z-30 m-0 mt-0.5 list-none overflow-hidden rounded-md border border-line-strong bg-surface p-1 shadow-xl" role="list" aria-label="Tools found">
          {hits.length ? hits.map((p) => (
            <li key={p.title}>
              <button type="button" onClick={() => open(p.title, p.tab)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] text-ink hover:bg-surface-3">
                <Ico name={panelIcon(p)} size={16} className="shrink-0 text-accent-hi" />
                <span className="min-w-0 flex-1 truncate">{p.title}</span>
                <span className="text-[11px] text-faint">{TABS.find((t) => t.id === p.tab)?.label}</span>
              </button>
            </li>
          )) : <li className="px-2 py-1.5 text-[12px] text-muted">No tool matches “{q.trim()}”.</li>}
        </ul>
      )}
    </div>
  );
}

export function Sidebar() {
  const tab = useAppStore((s) => s.sidebarTab);
  const setTab = useAppStore((s) => s.setSidebarTab);
  const panelOpen = useAppStore((s) => s.panelOpen);
  const setPanelOpen = useAppStore((s) => s.setPanelOpen);
  const hidden = useToolPrefs((s) => s.hidden);
  const shownPanels = panels.filter((p) => !hidden.includes(p.title));
  const visibleTabs = TABS.filter((t) => t.id === 'scene' || shownPanels.some((p) => p.tab === t.id));
  // a tab whose tools are all hidden falls back to Scene
  const current = visibleTabs.some((t) => t.id === tab) ? tab : 'scene';
  const setDialog = useAppStore((s) => s.setDialog);
  return (
    <aside className="flex w-[320px] shrink-0 flex-col border-r border-line bg-surface max-md:w-[280px]">
      <Tabs.Root value={current} onValueChange={(v) => setTab(v as SidebarTab)} className="flex min-h-0 flex-1 flex-col">
        <Tabs.List aria-label="Sidebar" className="flex shrink-0 gap-1 border-b border-line bg-surface p-1.5">
          {visibleTabs.map((t) => (
            <Tabs.Trigger
              key={t.id}
              value={t.id}
              title={t.hint}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-bold text-muted hover:bg-surface-2 hover:text-ink data-[state=active]:bg-accent data-[state=active]:text-white"
            >
              <Ico name={t.icon} size={15} />
              {t.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <ToolSearch shown={shownPanels} />
        {visibleTabs.map((t) => (
          <Tabs.Content key={t.id} value={t.id} className="min-h-0 flex-1 overflow-y-auto outline-none">
            {t.id === 'scene' && <ScenePanel />}
            {shownPanels
              .filter((p) => p.tab === t.id)
              .map((p) => (
                <details
                  key={p.title}
                  open={panelOpen[p.title] ?? !p.collapsed}
                  onToggle={(e) => {
                    const open = (e.currentTarget as HTMLDetailsElement).open;
                    if (open !== (panelOpen[p.title] ?? !p.collapsed)) setPanelOpen(p.title, open);
                  }}
                  className="group border-b border-line"
                  data-panel={p.title}
                >
                  <summary className="flex cursor-pointer list-none items-center gap-2.5 px-4 py-2.5 text-[12.5px] font-bold text-muted hover:bg-surface-2 hover:text-ink group-open:text-ink">
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-surface-2 text-accent-hi group-open:bg-accent/20">
                      <Ico name={panelIcon(p)} size={17} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{p.title}</span>
                    <Ico name="chevron" size={14} className="shrink-0 text-faint transition-transform group-open:rotate-90" />
                  </summary>
                  <div className="px-4 pb-3.5">
                    <p.Component />
                  </div>
                </details>
              ))}
            <button type="button" onClick={() => setDialog('tools')} className="m-3 inline-flex items-center gap-1.5 text-[12px] text-muted underline-offset-2 hover:text-ink hover:underline" data-testid="customize-tools">
              <Ico name="sliders" size={14} />
              Enable tools…
            </button>
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </aside>
  );
}
