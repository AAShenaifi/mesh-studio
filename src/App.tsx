import { lazy, Suspense } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Viewport } from './viewport/Viewport';
import { TopToolbar } from './ui/TopToolbar';
import { Sidebar } from './ui/Sidebar';
import { SettingsDialog } from './ui/SettingsDialog';
import { SetupWizard } from './ui/SetupWizard';
import { ToolsDialog } from './ui/ToolsDialog';
import { ShortcutsDialog } from './ui/ShortcutsDialog';
import { StatusBar } from './ui/StatusBar';
import { PrimaryStatusBar } from './printers/PrimaryStatusBar';
import { useConnections } from './slicer/printers/connections';
import { ErrorBanner } from './ui/ErrorBanner';
import { SaveErrorBanner } from './ui/SaveErrorBanner';
import { NoticeBar } from './ui/NoticeBar';
import { EmptyState } from './ui/EmptyState';
import { BusyOverlay } from './ui/BusyOverlay';
import { DropOverlay } from './ui/DropOverlay';
import { ViewportErrorBoundary } from './ui/ViewportErrorBoundary';
import { WorkspaceErrorBoundary } from './ui/WorkspaceErrorBoundary';
import { useShortcuts } from './ui/useShortcuts';
import { dialogs } from './ui/dialogs';
import { viewportPanels } from './ui/viewportPanels';
import { ModelBrowser } from './models/ModelBrowser';
import { useAppStore } from './store/useAppStore';
import { MachineRunBar } from './cam/machine/RunBar';
import { IS_WEB } from './platform';

// CAD (OpenCascade) and the slicer (CuraEngine) are large: they load the first time their tab opens.
const CadWorkspace = lazy(() => import('./cad/CadWorkspace'));
const SliceWorkspace = lazy(() => import('./slicer/SliceWorkspace'));
const StudioWorkspace = lazy(() => import('./studio/StudioWorkspace'));
const ResinWorkspace = lazy(() => import('./resin/ResinWorkspace'));
const DraftWorkspace = lazy(() => import('./draft/DraftWorkspace'));
const CamWorkspace = lazy(() => import('./cam/ui/CamWorkspace').then((m) => ({ default: m.CamWorkspace })));
const PrintersWorkspace = lazy(() => import('./printers/PrintersWorkspace'));
const FilamentWorkspace = lazy(() => import('./filament/FilamentWorkspace'));
// The Epsilon W50 bar and panel talk to the desktop app's local server; the website never loads them.
// (The literal env check lets the website build leave these modules out.)
const DESKTOP = import.meta.env.VITE_MESH_TARGET === 'desktop';
const W50Panel = DESKTOP ? lazy(() => import('./w50/W50Panel').then((m) => ({ default: m.W50Panel }))) : null;
const W50StatusBar = DESKTOP ? lazy(() => import('./w50/StatusBar').then((m) => ({ default: m.W50StatusBar }))) : null;

function Loading({ what }: { what: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-page text-muted" role="status">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-line-strong border-t-accent-hi" aria-hidden="true" />
      <span className="text-[13px] font-semibold">Loading {what}…</span>
    </div>
  );
}

export function App() {
  useShortcuts();
  const workspace = useAppStore((s) => s.workspace);
  const hasPrimary = useConnections((s) => !!s.primaryId && s.list.some((x) => x.id === s.primaryId));
  return (
    <Tooltip.Provider delayDuration={350}>
      <div className="flex h-full flex-col">
        <TopToolbar />
        {hasPrimary ? <PrimaryStatusBar /> : W50StatusBar && <Suspense fallback={null}><W50StatusBar /></Suspense>}
        {/* The Model workspace stays mounted (hidden) so its camera, tools and scene survive tab switches. */}
        <div className={workspace === 'model' ? 'flex min-h-0 flex-1' : 'hidden'}>
          <Sidebar />
          <main className="flex min-w-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1" data-testid="viewport">
              <ViewportErrorBoundary>
                <Viewport />
              </ViewportErrorBoundary>
              <EmptyState />
              {viewportPanels.map((P, i) => (
                <P key={i} />
              ))}
              <BusyOverlay />
              <ErrorBanner />
              <NoticeBar />
            </div>
            <StatusBar />
          </main>
        </div>
        {workspace === 'studio' && (
          <WorkspaceErrorBoundary key="studio" name="Studio" onResetWorkspace={() => useAppStore.getState().setWorkspace('model')}>
            <Suspense fallback={<Loading what="the Studio" />}>
              <StudioWorkspace />
            </Suspense>
          </WorkspaceErrorBoundary>
        )}
        {/* Render is the CAD workspace opened on its Render view: same component, so switching keeps the part */}
        {(workspace === 'cad' || workspace === 'render') && (
          <WorkspaceErrorBoundary key="cad" name="CAD" onResetWorkspace={() => useAppStore.getState().setWorkspace('model')}>
            <Suspense fallback={<Loading what="CAD" />}>
              <CadWorkspace />
            </Suspense>
          </WorkspaceErrorBoundary>
        )}
        {workspace === 'slice' && (
          <WorkspaceErrorBoundary key="slice" name="Slice" onResetWorkspace={() => useAppStore.getState().setWorkspace('model')}>
            <Suspense fallback={<Loading what="the slicer" />}>
              <SliceWorkspace />
            </Suspense>
          </WorkspaceErrorBoundary>
        )}
        {workspace === 'resin' && (
          <WorkspaceErrorBoundary key="resin" name="Resin" onResetWorkspace={() => useAppStore.getState().setWorkspace('model')}>
            <Suspense fallback={<Loading what="the resin slicer" />}>
              <ResinWorkspace />
            </Suspense>
          </WorkspaceErrorBoundary>
        )}
        {workspace === 'draft' && (
          <WorkspaceErrorBoundary key="draft" name="Draft" onResetWorkspace={() => useAppStore.getState().setWorkspace('model')}>
            <Suspense fallback={<Loading what="the drafting tab" />}>
              <DraftWorkspace />
            </Suspense>
          </WorkspaceErrorBoundary>
        )}
        {workspace === 'cam' && (
          <WorkspaceErrorBoundary key="cam" name="CAM" onResetWorkspace={() => useAppStore.getState().setWorkspace('model')}>
            <Suspense fallback={<Loading what="CAM" />}>
              <CamWorkspace />
            </Suspense>
          </WorkspaceErrorBoundary>
        )}
        {workspace === 'printers' && !IS_WEB && (
          <WorkspaceErrorBoundary key="printers" name="Printers" onResetWorkspace={() => useAppStore.getState().setWorkspace('model')}>
            <Suspense fallback={<Loading what="Printers" />}>
              <PrintersWorkspace />
            </Suspense>
          </WorkspaceErrorBoundary>
        )}
        {workspace === 'filament' && (
          <WorkspaceErrorBoundary key="filament" name="Filament Inventory" onResetWorkspace={() => useAppStore.getState().setWorkspace('model')}>
            <Suspense fallback={<Loading what="the filament inventory" />}>
              <FilamentWorkspace />
            </Suspense>
          </WorkspaceErrorBoundary>
        )}
      </div>
      <SettingsDialog />
      <SetupWizard />
      <ToolsDialog />
      <ShortcutsDialog />
      {dialogs.map((D, i) => (
        <D key={i} />
      ))}
      <ModelBrowser />
      {W50Panel && <Suspense fallback={null}><W50Panel /></Suspense>}
      <DropOverlay />
      <SaveErrorBanner />
      <MachineRunBar />
    </Tooltip.Provider>
  );
}
