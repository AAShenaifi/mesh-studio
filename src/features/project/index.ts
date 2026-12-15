import { registerPanel } from '../../ui/panels';
import { registerLoader } from '../../loaders/openFiles';
import { ProjectPanel } from './ProjectPanel';
import { VersionsPanel } from './VersionsPanel';
import { importVersionsFrom, openSharedLink } from './versions';
import { startAutosave } from './autosave';
import { PROJECT_EXT, objectsFromProject, projectFromZip } from './project';
import { useSceneStore } from '../../store/useSceneStore';
import { useAppStore } from '../../store/useAppStore';

registerPanel({ tab: 'scene', title: 'Project', order: 5, Component: ProjectPanel, collapsed: true });
registerPanel({ tab: 'scene', title: 'Versions / share', order: 6, Component: VersionsPanel, collapsed: true });

// Opening a .meshstudio adds its objects to the scene (an empty scene simply becomes the project).
registerLoader(PROJECT_EXT, async (file) => {
  const buf = await file.arrayBuffer();
  const p = await projectFromZip(buf);
  // a project file saved with its history brings the versions along
  void importVersionsFrom(buf).then((n) => n && useAppStore.getState().setReady(`Imported ${n} saved version${n === 1 ? '' : 's'} from ${file.name}`), () => undefined);
  const st = useSceneStore.getState();
  const palette = [...st.palette];
  const taken = new Set(st.objects.map((o) => o.id));
  const objects = objectsFromProject(p, palette).map((o) => (taken.has(o.id) ? { ...o, id: `${o.id}-${Math.random().toString(36).slice(2, 7)}` } : o));
  if (palette.length !== st.palette.length) useSceneStore.setState({ palette });
  return objects;
});

// a share link (#project=…) opens first; the autosaved session only comes back into an empty scene
void openSharedLink().finally(() => void startAutosave());
