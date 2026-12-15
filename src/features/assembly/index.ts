import { registerPanel } from '../../ui/panels';
import { registerOverlay } from '../../viewport/overlays';
import { AssemblyPanel } from './AssemblyPanel';
import { MateTool } from './mate';

registerOverlay(MateTool);
registerPanel({ tab: 'scene', title: 'Assembly & materials', order: 40, Component: AssemblyPanel, collapsed: true });
