import type { CadDoc, EdgeRef, FaceRef, Feature } from '../types';
import type { ExtraFeature } from '../featuresExtra';
import { SCRIPT_EXAMPLES } from '../scriptExamples';
import type { PickMode } from '../cadStore';

interface Ctx {
  id: string;
  name: string;
  doc: CadDoc;
  lastSketch: string;
  selFaces: FaceRef[];
  selEdges: EdgeRef[];
  body: boolean;
  bodies: number;
}

/** Defaults for the advanced features (from the current selection where it helps). */
export function newExtraFeature(type: ExtraFeature['type'], c: Ctx, variant?: string): Feature | null {
  const { id, name, lastSketch: sketch } = c;
  const flange = { edges: c.selEdges, length: '15', angle: '90', radius: '', position: 'bendOutside' as const, inset0: '0', inset1: '0', relief: 'rect' as const, reliefWidth: '', reliefDepth: '', corner: 'none' as const, cornerSize: '' };
  const helix = { plane: { kind: 'std' as const, name: 'XY' as const }, cx: '0', cy: '0', radius: '10', pitch: '5', turns: '5', taper: '0', start: '0' };
  switch (type) {
    case 'sheetmetal':
      return { id, name, type, sketch, thickness: '1.5', radius: '1.5', kFactor: '0.44', depth: '30' };
    case 'flange':
      return { id, name, type, ...flange };
    case 'hem':
      return { id, name, type, ...flange, length: '8', angle: '180', radius: '1', position: 'materialInside', relief: 'none', hemType: 'open' };
    case 'rip':
      return { id, name, type, edges: c.selEdges, gap: '0.5', depth: '5' };
    case 'sketchBend':
      return { id, name, type, sketch, angle: '90', radius: '', position: 'centerline' };
    case 'miterFlange':
      return { id, name, type, edges: c.selEdges, length: '15', angle: '90', length2: '0', angle2: '90', radius: '', gap: '0.5' };
    case 'formed':
      return { id, name, type, kind: 'dimple', sketch, size: '10', size2: '5', height: '3', angle: '30', thickness: '1.5' };
    case 'convertSheet':
      return { id, name, type, faces: c.selFaces.slice(0, 1), edges: c.selEdges, thickness: '1', radius: '1', kFactor: '0.44', gap: '0.5' };
    case 'loftedBend': {
      const sketches = c.doc.features.filter((x) => x.type === 'sketch');
      return { id, name, type, sketch: sketches[sketches.length - 2]?.id ?? '', sketch2: sketches[sketches.length - 1]?.id ?? '', thickness: '1', facets: '24' };
    }
    case 'jog':
      return { id, name, type, sketch, offset: '5', angle: '90' };
    case 'louver':
      return { id, name, type, sketch, length: '20', width: '6', height: '3', thickness: '1.5' };
    case 'rib':
      return { id, name, type, sketch, thickness: '3', direction: 'parallel', symmetric: true };
    case 'split':
      return { id, name, type, by: c.selFaces[0] ? 'face' : 'plane', plane: { kind: 'std', name: 'YZ' }, face: c.selFaces[0], extend: true, keep: 'both' };
    case 'boolean':
      return { id, name, type, op: variant === 'subtract' ? 'subtract' : variant === 'intersect' ? 'intersect' : 'union', targets: c.bodies > 0 ? [0] : [], tools: c.bodies > 1 ? [c.bodies - 1] : [], keepTools: false };
    case 'transformBody':
      return { id, name, type, targets: [], op: variant === 'scale' ? 'scale' : 'move', dx: '0', dy: '0', dz: '0', rx: '0', ry: '0', rz: '0', sx: '1', sy: '1', sz: '1', uniform: true, copy: false };
    case 'helix':
      return { id, name, type, ...helix };
    case 'coil':
      return { id, name, type, ...helix, turns: '6', wire: '2', section: 'round', closedTurns: '0', ground: false, mode: c.body ? 'new' : 'new' };
    case 'draft':
      return { id, name, type, faces: c.selFaces, neutral: { kind: 'std', name: 'XY' }, angle: '3' };
    case 'wrap':
      return { id, name, type, sketch, face: c.selFaces[0] ?? { point: [0, 0, 0], normal: [0, 0, 1] }, wrapType: 'emboss', depth: '1', around: '0', along: '0' };
    case 'offsetSurface':
      return { id, name, type, faces: c.selFaces, distance: '2' };
    case 'thicken':
      return { id, name, type, faces: c.selFaces, thickness: '2', mode: c.body ? 'add' : 'new' };
    case 'fillSurface':
      return { id, name, type, edges: c.selEdges, merge: true };
    case 'ruledSurface':
      return { id, name, type, edges: c.selEdges };
    case 'extendSurface':
      return { id, name, type, faces: c.selFaces, distance: '5' };
    case 'deleteFace':
      return { id, name, type, faces: c.selFaces, heal: true };
    case 'fillGaps':
      return { id, name, type, faces: c.selFaces, solidify: true };
    case 'replaceFace':
      return { id, name, type, faces: c.selFaces.slice(0, 1), tool: c.selFaces[1] };
    case 'moveFace':
      return { id, name, type, faces: c.selFaces, distance: '2' };
    case 'script': {
      const ex = SCRIPT_EXAMPLES.find((x) => x.id === variant) ?? SCRIPT_EXAMPLES[0]!;
      return { id, name: variant ? ex.name : name, type, code: ex.code, params: ex.params.map((p) => ({ ...p })), mode: c.body ? 'new' : 'new' };
    }
  }
  return null;
}

/** What clicks in the view pick first when the feature opens. */
export function firstPick(type: string, f: Feature): PickMode {
  if (['flange', 'hem', 'fillSurface', 'ruledSurface', 'rip', 'miterFlange'].includes(type)) return (f as { edges: EdgeRef[] }).edges.length ? 'none' : 'edges';
  if (['draft', 'offsetSurface', 'thicken', 'extendSurface', 'deleteFace', 'fillGaps', 'replaceFace', 'moveFace', 'convertSheet'].includes(type)) return (f as { faces: FaceRef[] }).faces.length ? (type === 'replaceFace' && !(f as { tool?: FaceRef }).tool ? 'tool' : 'none') : 'faces';
  return 'none';
}
