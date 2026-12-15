// Model-tab placement helpers: gizmo snapping and angle guides, face-to-axis, measure-to-place.
import { registerPanel } from '../../ui/panels';
import { registerOverlay } from '../../viewport/overlays';
import { RotateGuides } from '../../viewport/rotateGuide';
import { MeasurePlacePanel, PlaceMarkers, SnapAlignPanel } from './PlacePanels';
import { PlaceTools } from './placeTools';

registerPanel({ tab: 'edit', title: 'Snap / align to axis', order: 26, Component: SnapAlignPanel, collapsed: true });
registerPanel({ tab: 'edit', title: 'Move by two points', order: 27, Component: MeasurePlacePanel, collapsed: true });
registerOverlay(PlaceTools);
registerOverlay(PlaceMarkers);
registerOverlay(RotateGuides);
