// Geometry Nodes commands in the Studio command table (Add menu presets, F3 search).
import { OPERATORS, type Operator } from '../operators';
import { addGeoModifier, addPreset, openTree, useGeoUI } from './actions';
import { PRESETS, type PresetKind } from './presets';

const GEO_OPERATORS: Operator[] = [
  { id: 'geonodes.add', label: 'Geometry Nodes: add modifier', menu: 'Object', modes: ['object'], run: () => void addGeoModifier() },
  { id: 'geonodes.editor', label: 'Geometry Node editor', menu: 'View', modes: ['object', 'edit'], run: () => (useGeoUI.getState().open ? useGeoUI.setState({ open: false }) : openTree(useGeoUI.getState().tree)) },
  ...(Object.keys(PRESETS) as PresetKind[]).map((k): Operator => ({ id: `geonodes.preset.${k}`, label: `Geometry Nodes: ${PRESETS[k].label}`, menu: 'Add', modes: ['object'], hint: PRESETS[k].hint, run: () => void addPreset(k) })),
];

let registered = false;
export function registerGeoOperators() {
  if (registered) return;
  registered = true;
  for (const op of GEO_OPERATORS) if (!OPERATORS.some((o) => o.id === op.id)) OPERATORS.push(op);
}
registerGeoOperators();
