// Geometry node trees (Blender's Geometry Nodes): stored on the Studio document, used by
// "Geometry Nodes" modifiers and as node groups inside other trees.

/** Socket data types. Rotation sockets carry Euler XYZ angles (radians) as vectors. */
export type GSock = 'geometry' | 'float' | 'int' | 'bool' | 'vector' | 'string' | 'object';

/** A repeat-zone state item (name + socket type). */
export interface GItem { name: string; type: GSock }

export type GValue =
  | number | boolean | string | [number, number, number]
  | Array<[number, number]> | string[] | GItem[] | null;

export interface GeoNode {
  id: string;
  /** Node type (key of GEO_NODES), "group" for node groups. */
  type: string;
  x: number;
  y: number;
  /** Unlinked input values (by socket name) and node options (by option key). */
  values: Record<string, GValue>;
}

export interface GeoLink {
  from: string;
  out: string;
  to: string;
  in: string;
}

/** A socket of a tree's interface (exposed on the modifier / group node). */
export interface GeoIface {
  id: string;
  name: string;
  type: GSock;
  def?: GValue;
  min?: number;
  max?: number;
}

export interface GeoTree {
  id: string;
  name: string;
  nodes: GeoNode[];
  links: GeoLink[];
  inputs: GeoIface[];
  outputs: GeoIface[];
}
