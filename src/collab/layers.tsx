// The collaboration layer for each 3D view (lazy views import it directly).
import { CollabLayer } from './CollabLayer';

export const ModelCollabLayer = () => <CollabLayer ws="model" />;
export const CadCollabLayer = () => <CollabLayer ws="cad" />;
export const StudioCollabLayer = () => <CollabLayer ws="studio" />;
