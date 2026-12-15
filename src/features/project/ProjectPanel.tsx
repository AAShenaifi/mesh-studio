import { useEffect, useState } from 'react';
import { useSceneStore } from '../../store/useSceneStore';
import { pickFiles } from '../../loaders/pickFiles';
import { Button, FieldRow, SwitchInput } from '../../ui/primitives';
import { newScene, saveProjectFile, useProjectStore } from './autosave';

function ago(t: number, now: number) {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : new Date(t).toLocaleString();
}

export function ProjectPanel() {
  const { autosave, lastSaved, error, setAutosave } = useProjectStore();
  const count = useSceneStore((s) => s.objects.length);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="flex flex-col gap-1.5" data-testid="project-panel">
      <FieldRow label="Keep my work in this browser" htmlFor="proj-auto" hint="Saved automatically; reopening the page brings it back">
        <SwitchInput id="proj-auto" checked={autosave} onChange={setAutosave} />
      </FieldRow>
      <p className="m-0 text-xs text-muted" data-testid="project-status">
        {!autosave
          ? 'Autosave is off: closing the tab loses unsaved work.'
          : error
            ? `Autosave failed: ${error}. Save a project file to be safe.`
            : lastSaved
              ? `Saved ${ago(lastSaved, now)}.`
              : count
                ? 'Saving…'
                : 'Nothing to save yet.'}
      </p>
      <Button disabled={!count} onClick={() => void saveProjectFile()}>Save project file (Ctrl+S)</Button>
      <Button onClick={pickFiles}>Open project or model…</Button>
      <Button variant="ghost" disabled={!count} onClick={newScene}>New empty scene</Button>
      <p className="m-0 text-xs text-muted">A project file (.meshstudio) keeps every object, colour and position, to continue on another computer. Undo history is not saved.</p>
    </div>
  );
}
