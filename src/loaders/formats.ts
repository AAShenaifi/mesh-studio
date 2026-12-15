export type ModelFormat = 'stl' | 'obj' | 'gltf' | 'glb';

export const MODEL_EXTENSIONS: readonly ModelFormat[] = ['stl', 'obj', 'glb', 'gltf'];

/** Value for <input type="file" accept>. Sidecar files are allowed so .gltf can bring its .bin and textures. */
export const FILE_ACCEPT = '.stl,.obj,.mtl,.glb,.gltf,.bin';

/**
 * CAD programs' own file formats. They are closed formats only the program that wrote them can read, so
 * Mesh Studio cannot open them; we recognise them so the message can say what to export instead.
 */
const NATIVE_CAD: Record<string, { app: string; kind: string }> = {
  sldprt: { app: 'SolidWorks', kind: 'part' },
  sldasm: { app: 'SolidWorks', kind: 'assembly' },
  slddrw: { app: 'SolidWorks', kind: 'drawing' },
  ipt: { app: 'Autodesk Inventor', kind: 'part' },
  iam: { app: 'Autodesk Inventor', kind: 'assembly' },
  f3d: { app: 'Autodesk Fusion', kind: 'design' },
  f3z: { app: 'Autodesk Fusion', kind: 'design' },
  catpart: { app: 'CATIA', kind: 'part' },
  catproduct: { app: 'CATIA', kind: 'assembly' },
  par: { app: 'Solid Edge', kind: 'part' },
  psm: { app: 'Solid Edge', kind: 'sheet-metal part' },
  asm: { app: 'Creo / Solid Edge', kind: 'assembly' },
  x_t: { app: 'Parasolid', kind: 'part' },
  x_b: { app: 'Parasolid', kind: 'part' },
  '3dm': { app: 'Rhino', kind: 'model' },
  skp: { app: 'SketchUp', kind: 'model' },
  blend: { app: 'Blender', kind: 'scene' },
  dwg: { app: 'AutoCAD', kind: 'drawing' },
};
/** Extensions to let the file picker offer, so choosing one gives the export hint instead of nothing. */
export const NATIVE_CAD_ACCEPT = Object.keys(NATIVE_CAD).map((e) => '.' + e);

/** A help message for files in a closed CAD format (null for anything else). */
export function nativeCadHint(name: string): string | null {
  const e = NATIVE_CAD[extensionOf(name)];
  if (!e) return null;
  const how: Record<string, string> = {
    SolidWorks: 'In SolidWorks use File → Save As and pick STEP (.step) for the exact solid (best), or STL / 3MF / OBJ for a mesh.',
    'Autodesk Inventor': 'In Inventor use File → Export → CAD Format and pick STEP, or Save Copy As STL / OBJ.',
    'Autodesk Fusion': 'In Fusion use File → Export and pick STEP (.step), or STL / OBJ / 3MF.',
    CATIA: 'In CATIA use File → Save As and pick STEP (.stp), or STL.',
    'Solid Edge': 'In Solid Edge use File → Save As and pick STEP (.stp), or STL.',
    'Creo / Solid Edge': 'In your CAD program use Save As / Export and pick STEP (.stp), or STL.',
    Parasolid: 'Ask for (or export) the part as STEP (.step) instead.',
    Rhino: 'In Rhino use File → Export Selected and pick STEP, OBJ or STL.',
    SketchUp: 'In SketchUp export as OBJ or STL (or use File → Export → 3D Model).',
    Blender: 'In Blender use File → Export and pick glTF (.glb), OBJ or STL.',
    AutoCAD: 'A .dwg is a 2D drawing. For a 3D part export it as STEP or STL from the program that made it.',
  };
  return `${name} is a ${e.app} ${e.kind} file. This is a closed format that only ${e.app} can read, so Mesh Studio cannot open it directly. ${how[e.app]} Then drop that file here. No ${e.app.split(' ')[0]}? Ask whoever sent it for a STEP or STL.`;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

export function formatOf(name: string): ModelFormat | null {
  const ext = extensionOf(name);
  return (MODEL_EXTENSIONS as readonly string[]).includes(ext) ? (ext as ModelFormat) : null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
