// Modelling tools added after the gap review: fillet / chamfer, tolerance, plate split, supports, sketch, symmetrize.
import { registerPanel } from '../../ui/panels';
import { registerOverlay } from '../../viewport/overlays';
import { FilletPanel, FilletPickTool } from './fillet';
import { FitPanel, FitPickTool } from './fit';
import { PlateSplitPanel } from './plateSplit';
import { SupportsPanel } from './supports';
import { SketchPanel } from './sketch';
import { SymmetrizePanel, SymmetryPlane } from './symmetrize';

registerPanel({ tab: 'edit', title: 'Fillet / chamfer', order: 17, Component: FilletPanel, collapsed: true });
registerOverlay(FilletPickTool);
registerPanel({ tab: 'edit', title: 'Fit / tolerance', order: 18, Component: FitPanel, collapsed: true });
registerOverlay(FitPickTool);
registerPanel({ tab: 'edit', title: 'Symmetrize', order: 21, Component: SymmetrizePanel, collapsed: true });
registerOverlay(SymmetryPlane);
registerPanel({ tab: 'create', title: 'Sketch and extrude', order: 3, Component: SketchPanel, collapsed: true });
registerPanel({ tab: 'edit', title: 'Supports', order: 19, Component: SupportsPanel, collapsed: true });
registerPanel({ tab: 'edit', title: 'Split for the print bed', order: 9, Component: PlateSplitPanel, collapsed: true });
