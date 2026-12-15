// Compositor data saved with the Studio scene (doc.compositor).

export type CompValue = number | string | boolean | number[] | string[] | Array<{ pos: number; color: string; alpha?: number }> | Record<string, Array<[number, number]>>;

export interface CompNode {
  id: string;
  type: string;
  x: number;
  y: number;
  /** Unlinked input values and node options. */
  values: Record<string, CompValue>;
  /** Bypass (M in Blender): passes the first image input through. */
  mute?: boolean;
}

export interface CompLink {
  from: string;
  out: string;
  to: string;
  in: string;
}

export interface CompositorData {
  /** "Use compositor": applied to still and animation renders. */
  enabled: boolean;
  nodes: CompNode[];
  links: CompLink[];
  /** Viewer node shown as the editor backdrop. */
  activeViewer?: string;
}
