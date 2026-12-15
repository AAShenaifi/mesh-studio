// Cloud features without a server: peer-to-peer collaboration, version control with branches and merges,
// release management, comments and workspace backup / offline app.
import { registerDialog } from '../ui/dialogs';
import { registerOverlay } from '../viewport/overlays';
import { CloudDrawer } from './CloudPanel';
import { ModelCollabLayer } from './layers';
import { startGuards } from './pdm';
import { startAutoBackup } from './backup';
import { startPwa } from './pwa';
import { isInvite } from './rtc';
import { useCloudUi } from './ui';
import { IS_WEB } from '../platform';

registerDialog(CloudDrawer);
registerOverlay(ModelCollabLayer);
startGuards();
void startAutoBackup().catch((err) => console.info('[mesh-studio] auto-backup unavailable:', err));
// The website keeps nothing online: no live sessions (WebRTC reaches STUN servers) and no service worker
// (its /sw.js is not generated). Both stay in the desktop app.
if (!IS_WEB) startPwa();

// an invite link (#collab=MSI1…) opens the Live tab with the code filled in
if (!IS_WEB && location.hash.startsWith('#collab=') && isInvite(location.hash)) {
  useCloudUi.setState({ open: true, tab: 'live', joinCode: decodeURIComponent(location.hash.slice(8)) });
  try {
    history.replaceState(null, '', location.pathname + location.search);
  } catch {
    /* ignore */
  }
}
