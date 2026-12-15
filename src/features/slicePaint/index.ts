import { registerPanel } from '../../ui/panels';
import { registerOverlay } from '../../viewport/overlays';
import { SlicePaintPanel } from './SlicePaintPanel';
import { SlicePaintTool } from './SlicePaintTool';

registerPanel({ tab: 'paint', title: 'Slicer paint (supports, seam, modifiers)', order: 2, Component: SlicePaintPanel });
registerOverlay(SlicePaintTool);
