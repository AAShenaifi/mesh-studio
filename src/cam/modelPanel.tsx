// Model tab: "Send to CAM" for the selected object (machining / laser cutting in the CAD tab's CAM workspace).
import { registerPanel } from '../ui/panels';
import { Button } from '../ui/primitives';
import { Ico } from '../ui/Ico';
import { useSceneStore } from '../store/useSceneStore';
import { openCamWith } from './handoff';

function CamPanel() {
  const objects = useSceneStore((s) => s.objects);
  const selected = useSceneStore((s) => s.selectedIds);
  const o = objects.find((x) => x.id === selected[0]) ?? (objects.length === 1 ? objects[0] : undefined);
  return (
    <div className="flex flex-col gap-2" data-testid="cam-model-panel">
      <p className="m-0 text-xs leading-snug text-muted">Make CNC milling, drilling, engraving or laser / plasma / drag-knife toolpaths for an object and export G-code.</p>
      <Button variant="primary" data-testid="send-to-cam" disabled={!o} onClick={() => o && openCamWith({ kind: 'model', id: o.id, name: o.name })}>
        <span className="inline-flex items-center gap-1.5"><Ico name="cam" size={15} /> Send {o ? `“${o.name}”` : 'selection'} to CAM</span>
      </Button>
    </div>
  );
}

registerPanel({ tab: 'scene', title: 'CNC / laser (CAM)', order: 45, Component: CamPanel, collapsed: true });
