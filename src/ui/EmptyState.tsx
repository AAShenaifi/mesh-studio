import { useAppStore } from '../store/useAppStore';
import { IS_WEB } from '../platform';
import { useSceneStore } from '../store/useSceneStore';
import { pickFiles } from '../loaders/pickFiles';
import { addPrimitive } from '../features/booleans/ops';
import { openModelBrowser } from '../models/ModelBrowser';
import { Ico } from './Ico';

/** Opens a Create-tab tool and scrolls it into view. */
function openTool(title: string) {
  const app = useAppStore.getState();
  app.setSidebarTab('create');
  app.setPanelOpen(title, true);
  window.setTimeout(() => document.querySelector(`[data-panel="${title}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
}

const ACTIONS: Array<{ icon: string; label: string; hint: string; run: () => void }> = [
  { icon: 'folder', label: 'Open a file', hint: 'STL, 3MF, OBJ, STEP, GLB…', run: pickFiles },
  // Find models searches through the desktop app's local server; the website leaves it out.
  ...(IS_WEB ? [] : [{ icon: 'globe', label: 'Find models', hint: 'Free libraries, MakerWorld…', run: openModelBrowser }]),
  { icon: 'cube', label: 'Add a box', hint: '20 mm cube to start from', run: () => void addPrimitive('box', [20, 20, 20], 32, 0) },
  { icon: 'gear', label: 'Generators', hint: 'Boxes, gears, hooks, signs…', run: () => openTool('Generators (OpenSCAD)') },
  { icon: 'lithophane', label: 'Lithophane', hint: 'From a photo', run: () => openTool('Lithophane maker') },
  { icon: 'cadtab', label: 'Design in CAD', hint: 'Sketch and extrude', run: () => useAppStore.getState().setWorkspace('cad') },
];

export function EmptyState() {
  const empty = useSceneStore((s) => s.objects.length === 0);
  const loading = useAppStore((s) => s.status.kind === 'loading');
  if (!empty || loading) return null;
  return (
    <div className="@container pointer-events-none absolute inset-0 grid place-items-center p-5 text-center text-faint">
      <div className="pointer-events-auto w-[min(660px,100%)] rounded-xl border border-line bg-surface/85 p-4 shadow-xl backdrop-blur-sm @max-[260px]:hidden" data-testid="empty-state">
        <b className="block text-base text-ink">Empty workspace</b>
        <span className="text-[12.5px] text-muted">Drop models here, or start with one of these:</span>
        <div className="mt-3 grid grid-cols-6 gap-2 @max-xl:grid-cols-3 @max-md:grid-cols-2">
          {ACTIONS.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={a.run}
              title={a.hint}
              className="flex flex-col items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2 py-3 text-[12px] font-bold text-ink transition-colors hover:border-accent-hi hover:bg-accent/15"
            >
              <span className="grid h-9 w-9 place-items-center rounded-lg bg-accent/20 text-accent-soft">
                <Ico name={a.icon} size={20} />
              </span>
              {a.label}
              <span className="text-[10.5px] font-normal leading-tight text-faint">{a.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
