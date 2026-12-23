import { useAppStore, type ViewPreset } from '../store/useAppStore';
import { useSceneStore, type GizmoMode } from '../store/useSceneStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { pickFiles } from '../loaders/pickFiles';
import {
  CameraIcon, CopyIcon, DownloadIcon, FitIcon, GridIcon, KeyboardIcon, MoveIcon, OpenIcon, RedoIcon,
  RotateIcon, SaveIcon, ScaleIcon, SettingsIcon, TrashIcon, UndoIcon,
} from './icons';
import { ToolButton, ToolGroup } from './primitives';
import { saveSnapshot } from './snapshot';
import { saveProjectFile } from '../features/project/autosave';
import { copySelected, cutSelected, hasClipboard, pasteClipboard, useClipboardStore } from '../features/clipboard/clipboard';
import { fillHolesSelected } from '../features/meshTools/ops';
import type { Workspace } from '../store/useAppStore';
import { Ico } from './Ico';
import { openModelBrowser } from '../models/ModelBrowser';
import { CloudButton } from '../collab/CloudButton';
import { WORKSPACE_KEYS } from './useShortcuts';
import { DESKTOP_EXE_URL, IS_IOS_APP, IS_WEB } from '../platform';
import { PrivacyChip } from './PrivacyNote';

const WORKSPACES: Array<{ id: Workspace; label: string; hint: string; icon: string }> = [
  { icon: 'cube', id: 'model', label: 'Model', hint: 'Mesh modeling, generators, paint and print prep' },
  { icon: 'studio', id: 'studio', label: 'Studio', hint: 'Blender-style modelling: edit mode, modifiers, sculpting, materials' },
  { icon: 'cadtab', id: 'cad', label: 'CAD', hint: 'Parametric part design: sketch, extrude, revolve, fillet…' },
  { icon: 'render', id: 'render', label: 'Render', hint: 'Realistic render of the CAD part: appearances, scene, in-canvas render and images' },
  { icon: 'slicetab', id: 'slice', label: 'Slice', hint: 'Slice for your printer and export G-code' },
  { icon: 'layers', id: 'resin', label: 'Resin', hint: 'Resin (LCD / SLA) printing: supports, hollowing, layer pictures' },
  { icon: 'sketch', id: 'draft', label: 'Draft', hint: '2D drafting like AutoCAD: lines, arcs, dimensions, layers, DXF' },
  { icon: 'cam', id: 'cam', label: 'CAM', hint: 'CNC milling, drilling, engraving and laser / plasma / knife toolpaths' },
  { icon: 'print', id: 'printers', label: 'Printers', hint: 'Connect, auto-discover, monitor and control all your 3D printers (LAN & USB)' },
  { icon: 'spool', id: 'filament', label: 'Filament Inventory', hint: 'Your filament spools: what is left on each and what was printed with it' },
];

export const IOS_HIDDEN: Set<Workspace> = new Set(['studio', 'resin', 'draft', 'cam', 'printers', 'filament']);
/** Workspaces the website leaves out: Printers reaches printers through the desktop app's local server. */
export const WEB_HIDDEN: Set<Workspace> = new Set(IS_WEB ? ['printers'] : []);
/** True when the app runs in the stripped-down iOS layout (?ios=1). */
export const isIosMode = () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('ios') === '1';

/** Model | CAD | Slice switcher. */
export function WorkspaceTabs() {
  const ws = useAppStore((s) => s.workspace);
  const setWs = useAppStore((s) => s.setWorkspace);
  const tabs = (isIosMode() ? WORKSPACES.filter((w) => !IOS_HIDDEN.has(w.id)) : WORKSPACES).filter((w) => !WEB_HIDDEN.has(w.id));
  return (
    <div role="tablist" aria-label="Workspace" className="flex shrink-0 gap-0.5 rounded-[9px] border border-line bg-page p-[3px]" data-testid="workspaces">
      {tabs.map((w) => (
        <button
          key={w.id}
          type="button"
          role="tab"
          title={`${w.hint} (Alt+${(WORKSPACE_KEYS.indexOf(w.id as (typeof WORKSPACE_KEYS)[number]) + 1) % 10})`}
          aria-selected={ws === w.id}
          data-workspace={w.id}
          onClick={() => setWs(w.id)}
          className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] max-[1439px]:px-2.5 font-extrabold transition-colors ${ws === w.id ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}
        >
          <Ico name={w.icon} size={17} />
          {/* Below 1440 px only the open tab shows its name; the others keep it for screen readers and in the tooltip. */}
          <span className={ws === w.id ? '' : 'max-[1439px]:sr-only'}>{w.label}</span>
        </button>
      ))}
    </div>
  );
}

const VIEWS: Array<{ view: ViewPreset; label: string; icon: string }> = [
  { view: 'front', label: 'Front view (1)', icon: 'front' },
  { view: 'right', label: 'Right view (3)', icon: 'right' },
  { view: 'top', label: 'Top view (7)', icon: 'top' },
];

const MODES: Array<{ mode: GizmoMode; label: string; Icon: typeof MoveIcon }> = [
  { mode: 'translate', label: 'Move (W)', Icon: MoveIcon },
  { mode: 'rotate', label: 'Rotate (E)', Icon: RotateIcon },
  { mode: 'scale', label: 'Scale (R)', Icon: ScaleIcon },
];

export function TopToolbar() {
  const requestCamera = useAppStore((s) => s.requestCamera);
  const setDialog = useAppStore((s) => s.setDialog);
  const loading = useAppStore((s) => s.status.kind === 'loading');
  const gridVisible = useSettingsStore((s) => s.gridVisible);
  const update = useSettingsStore((s) => s.update);
  const canUndo = useSceneStore((s) => s.past.length > 0);
  const canRedo = useSceneStore((s) => s.future.length > 0);
  const undoLabel = useSceneStore((s) => s.past[s.past.length - 1]?.label);
  const redoLabel = useSceneStore((s) => s.future[0]?.label);
  const hasSel = useSceneStore((s) => s.selectedIds.length > 0);
  const hasObjects = useSceneStore((s) => s.objects.length > 0);
  const mode = useSceneStore((s) => s.gizmoMode);
  const scene = useSceneStore.getState;
  const showEdges = useAppStore((s) => s.showEdges);
  const printedLook = useAppStore((s) => s.printedLook);
  const togglePrintedLook = useAppStore((s) => s.togglePrintedLook);
  const printLayer = useSettingsStore((s) => s.printLayerHeight);
  const toggleEdges = useAppStore((s) => s.toggleEdges);
  const measuring = useAppStore((s) => s.activeTool === 'measure');
  const setActiveTool = useAppStore((s) => s.setActiveTool);
  const workspace = useAppStore((s) => s.workspace);
  const canPaste = useClipboardStore((s) => s.count > 0);

  return (
    <>
    <header className="flex h-[54px] shrink-0 items-center gap-3 border-b border-line bg-surface px-3.5">
      <div className="flex items-center gap-2">
        <img src="/icon-192.png" alt="" aria-hidden="true" width={24} height={24} className="inline-block h-6 w-6 shrink-0 rounded-md" />
        <div className="flex flex-col leading-tight max-lg:hidden">
          <div className="flex items-center gap-1.5 text-[15px] font-extrabold tracking-[0.2px]">
            <span>Mesh Studio</span>
            <span className="rounded bg-accent/20 px-1 py-0.5 font-mono text-[10px] font-bold text-accent-hi">4.0</span>
          </div>
          <a
            href="https://aashenaifi.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[12px] font-semibold text-ink/90 hover:text-accent-hi hover:underline"
            title="Made by aashenaifi (https://aashenaifi.com) © 2026"
          >
            by aashenaifi · 2026
          </a>
        </div>
      </div>
      <div className="mx-1 h-6 w-px bg-line" aria-hidden="true" />
      <WorkspaceTabs />
      <div className="flex-1" />

      {IS_WEB && <PrivacyChip />}
      {IS_WEB && !IS_IOS_APP && (
        <a
          href={DESKTOP_EXE_URL}
          data-testid="download-desktop"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Download Mesh Studio Desktop for Windows (.exe, opens GitHub)"
          title="Download the Windows desktop app (.exe) from GitHub. It adds network printer control and the AI designer. Windows may warn about an unknown publisher: the file is not code-signed."
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-ui-sm border border-accent bg-accent px-3 text-[13px] font-extrabold text-white transition-[background-color,transform] hover:bg-[#6b4386] active:translate-y-px"
        >
          <DownloadIcon />
          <span>Download Desktop</span>
        </a>
      )}

      <ToolGroup label="App">
        {!IS_WEB && (
          <ToolButton label="Find models: free libraries, MakerWorld, Printables, Thingiverse, Thangs, GrabCAD…" onClick={openModelBrowser} data-testid="open-models">
            <Ico name="globe" size={18} />
            <span className="pr-0.5 max-xl:hidden">Find models</span>
          </ToolButton>
        )}
        <CloudButton />
        <ToolButton label="Keyboard shortcuts (?)" onClick={() => setDialog('shortcuts')}>
          <KeyboardIcon />
        </ToolButton>
        <ToolButton label="Tools & reset" onClick={() => setDialog('tools')} data-testid="open-tools">
          <Ico name="wrench" size={18} />
        </ToolButton>
        <ToolButton label="Settings" onClick={() => setDialog('settings')}>
          <SettingsIcon />
        </ToolButton>
      </ToolGroup>
    </header>

      {/* Model tools get their own row: the header has no room for them beside nine workspace tabs. */}
      {workspace === 'model' && (
      <nav aria-label="Model tools" data-testid="model-toolbar" className="flex h-11 shrink-0 items-center gap-2 overflow-x-auto border-b border-line bg-surface px-3.5">
        <ToolGroup label="File">
          <ToolButton label="Open" showLabel onClick={pickFiles} disabled={loading}>
            <OpenIcon />
          </ToolButton>
          <ToolButton label="Save project (Ctrl+S)" onClick={() => void saveProjectFile()} disabled={!hasObjects}>
            <SaveIcon />
          </ToolButton>
          <ToolButton label="Export (Ctrl+E)" onClick={() => setDialog('export')} disabled={!hasObjects}>
            <DownloadIcon />
          </ToolButton>
          <ToolButton label="Save image (PNG)" onClick={saveSnapshot} disabled={!hasObjects}>
            <CameraIcon />
          </ToolButton>
          <ToolButton label="Print: open the slicer with these models" onClick={() => useAppStore.getState().setWorkspace('slice')} disabled={!hasObjects} data-testid="go-slice">
            <Ico name="print" size={18} />
            <span className="pr-0.5 max-xl:hidden">Slice</span>
          </ToolButton>
        </ToolGroup>
        <ToolGroup label="History">
          <ToolButton label={canUndo ? `Undo ${undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)'} onClick={() => scene().undo()} disabled={!canUndo}>
            <UndoIcon />
          </ToolButton>
          <ToolButton label={canRedo ? `Redo ${redoLabel} (Ctrl+Y)` : 'Redo (Ctrl+Y)'} onClick={() => scene().redo()} disabled={!canRedo}>
            <RedoIcon />
          </ToolButton>
        </ToolGroup>
        <ToolGroup label="Transform">
          {MODES.map(({ mode: m, label, Icon }) => (
            <ToolButton key={m} label={label} active={mode === m} onClick={() => scene().setGizmoMode(m)}>
              <Icon />
            </ToolButton>
          ))}
        </ToolGroup>
        <ToolGroup label="Object">
          <ToolButton label="Cut (Ctrl+X)" onClick={cutSelected} disabled={!hasSel}>
            <Ico name="scissors" size={18} />
          </ToolButton>
          <ToolButton label="Copy (Ctrl+C)" onClick={copySelected} disabled={!hasSel}>
            <Ico name="copy" size={18} />
          </ToolButton>
          <ToolButton label="Paste (Ctrl+V) — objects, or an image from your clipboard" onClick={() => void pasteClipboard()} data-can-paste={canPaste || hasClipboard() ? 'yes' : 'no'}>
            <Ico name="paste" size={18} />
          </ToolButton>
          <ToolButton label="Duplicate (Ctrl+D)" onClick={() => scene().duplicateSelected()} disabled={!hasSel}>
            <CopyIcon />
          </ToolButton>
          <ToolButton label="Delete (Del)" onClick={() => scene().removeSelected()} disabled={!hasSel}>
            <TrashIcon />
          </ToolButton>
        </ToolGroup>
        <ToolGroup label="Repair">
          <ToolButton label="Fill holes: close gaps and cracks so the mesh is watertight (does not remove embossed text/logos)" onClick={() => void fillHolesSelected()} disabled={!hasSel} data-testid="fill-holes">
            <Ico name="fillgaps" size={18} />
          </ToolButton>
        </ToolGroup>
        <ToolGroup label="Camera">
          <ToolButton label="Fit view (F: selection, Shift+F: all)" onClick={() => requestCamera('fit', hasSel ? 'selection' : 'all')}>
            <FitIcon />
          </ToolButton>
          <ToolButton label="Isometric view (0)" onClick={() => requestCamera('iso')}>
            <Ico name="iso" size={18} />
          </ToolButton>
          {VIEWS.map((v) => (
            <ToolButton key={v.view} label={v.label} onClick={() => requestCamera(v.view)}>
              <Ico name={v.icon} size={18} />
            </ToolButton>
          ))}
        </ToolGroup>
        <ToolGroup label="Display">
          <ToolButton label="Grid (G)" active={gridVisible} onClick={() => update({ gridVisible: !gridVisible })}>
            <GridIcon />
          </ToolButton>
          <ToolButton label="Edges (K)" active={showEdges} onClick={toggleEdges}>
            <Ico name="wireoverlay" size={18} />
          </ToolButton>
          <ToolButton label={`Printed look: layer lines (${printLayer.toFixed(2)} mm, change in Settings), matte plastic (B)`} active={printedLook} onClick={togglePrintedLook} data-testid="printed-look">
            <Ico name="printedlook" size={18} />
          </ToolButton>
          <ToolButton label="Measure two points (M)" active={measuring} onClick={() => setActiveTool(measuring ? null : 'measure')} disabled={!hasObjects}>
            <Ico name="ruler" size={18} />
          </ToolButton>
        </ToolGroup>
      </nav>
      )}
    </>
  );
}
