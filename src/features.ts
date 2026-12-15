// Feature modules register their sidebar panels, dialogs, viewport overlays
// and file loaders on import.
import './features/analysis';
import './features/stats';
import './features/cut';
import './features/booleans';
import './features/tools';
import './features/modeltools';
import './features/paint';
import './features/slicePaint';
import './features/prep';
import './features/meshTools';
import './features/export';
import './features/formats';
import './features/imageImport';
import './features/step';
import './features/zipImport';
import './features/measure';
import './features/pointcloud';
import './features/project';
import './features/model';
import './features/generators';
import './features/clipboard';
import './features/lithophane';
import './features/assembly';
// AI designer: talks to /api/ai/* on the desktop app's local server (ai_backend.py, sw_bridge.py), so the
// website leaves it out (the literal env check lets the build drop it).
if (import.meta.env.VITE_MESH_TARGET === 'desktop') void import('./features/ai');
import './features/nameplate';
import './cam/modelPanel';
import './collab';
