import type { BufferGeometry } from 'three';

export type Vec3 = [number, number, number];

/** Where an object came from; generator objects keep their source so they can be re-rendered or exported as .scad. */
export interface ObjectSource {
  kind: 'file' | 'cut' | 'boolean' | 'primitive' | 'generator' | 'extrude' | 'duplicate' | 'split' | 'repair' | 'tool';
  format?: string;
  fileName?: string;
  scad?: { code: string; defines: Record<string, string> };
  /** Generator id (catalogue entry) and current parameter values. */
  generatorId?: string;
  values?: Record<string, number | string | boolean>;
  /** Image import: original file and the settings used, so the dialog can re-tune it. */
  image?: { blob: Blob; name: string; settings: import('../features/imageImport/types').ImageSettings };
  /** Lithophane: original picture and settings, so it can be re-tuned. */
  litho?: { blob: Blob; name: string; settings: import('../features/lithophane/types').LithoSettings };
  /** Name display: the settings it was built from, so the panel can edit it again. */
  name?: import('../features/nameplate/types').NameSettings;
  /** CAD part: the parametric document it was made from (re-opened in the CAD tab). */
  cad?: { docId: string; doc: unknown; bodyIndex?: number };
  /** Material assigned for mass / BOM (id in the material library). */
  material?: string;
  /** INFO lines echoed by the last OpenSCAD render. */
  info?: string[];
}

/**
 * One editable object. Records are immutable: every edit creates a new record
 * (history keeps old ones). `geometry` is non-indexed, in local millimetres,
 * with its bounding-box centre at the origin.
 */
export interface SceneObject {
  id: string;
  name: string;
  geometry: BufferGeometry;
  /** Palette index per triangle (length = triangle count). */
  faceColors: Uint16Array;
  position: Vec3;
  /** Euler XYZ, radians. */
  rotation: Vec3;
  scale: Vec3;
  visible: boolean;
  source: ObjectSource;
  /** Linked copies share one mesh (geometry + colours); painting one paints all, a mesh edit unlinks that copy. */
  linkId?: string;
  /** 'negative': a cutter kept as its own part; it is subtracted from overlapping objects on export (or on Apply). */
  role?: 'negative';
  /** Slicer: what this object is on the plate and its own settings (Cura keys, like per-object settings). */
  slice?: {
    role?: 'normal' | 'blocker' | 'enforcer' | 'modifier' | 'notravel';
    settings?: Record<string, number | string | boolean>;
    /** Painted slicer regions per triangle: 0 none, 1 support enforcer, 2 support blocker, 3 seam, 4–7 modifier groups 1–4,
     *  8 seam blocker, 9 fuzzy skin, 10 fine layers. */
    paint?: Uint8Array;
    /** Settings of the painted modifier groups (index 0 = paint value 4) and how deep they reach into the part (mm).
     *  mode: 'infill' = infill mesh (keeps the part's walls), 'region' = cutting mesh (every setting, own walls). */
    paintMods?: Array<{ settings: Record<string, number | string | boolean>; depth: number; mode?: 'infill' | 'region' }>;
    /** Brim ears (Bambu Studio's Brim Ears gizmo): points in object coordinates and their radius (mm). Printed as
     *  first-layer discs on the plate under each point. */
    ears?: Array<{ p: Vec3; r: number }>;
    /** Modifier objects: G-code when the print enters / leaves its height range, and how it applies (infill / region). */
    enter?: string;
    leave?: string;
    mode?: 'infill' | 'region';
    /** Own variable layer height profile (merged with the plate's: the finest layer wins). */
    layers?: { samples: number[]; step: number; ranges: Array<{ from: number; to: number; height: number }> };
    /** Prints with whatever filament was just loaded (purge into this object instead of the tower). */
    purge?: boolean;
    /** Calibration print: what its height bands (mm above its bottom) change, and the values to choose from afterwards. */
    calibration?: { kind: string; bands: Array<{ z0: number; z1: number; temp?: number; speedAbs?: number; retract?: number; label: string }>; values: number[] };
  };
}

export const triCount = (o: { geometry: BufferGeometry }) => o.geometry.getAttribute('position').count / 3;
