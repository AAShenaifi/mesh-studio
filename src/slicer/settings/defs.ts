import fdmprinterText from '../engine/defs/fdmprinter.def.json?raw';
import fdmextruderText from '../engine/defs/fdmextruder.def.json?raw';

const fdmprinter: unknown = JSON.parse(fdmprinterText);
const fdmextruder: unknown = JSON.parse(fdmextruderText);
/** Raw definition texts (written into CuraEngine's file system). */
export const DEF_TEXT = { fdmprinter: fdmprinterText, fdmextruder: fdmextruderText };

/** One Cura setting (merged from fdmprinter + fdmextruder). */
export interface SettingDef {
  key: string;
  label: string;
  description: string;
  type: string;
  unit?: string;
  default_value?: unknown;
  value?: string;
  resolve?: string;
  enabled?: string | boolean;
  options?: Record<string, string>;
  minimum_value?: string | number;
  maximum_value?: string | number;
  minimum_value_warning?: string | number;
  maximum_value_warning?: string | number;
  settable_per_extruder?: boolean;
  settable_per_mesh?: boolean;
  limit_to_extruder?: string;
  /** Top-level category id and label (Quality, Walls, …). */
  category: string;
  categoryLabel: string;
  depth: number;
  parent?: string;
}

interface RawNode {
  label?: string;
  description?: string;
  type?: string;
  children?: Record<string, RawNode>;
  [k: string]: unknown;
}

function flatten(tree: Record<string, RawNode>, out: Map<string, SettingDef>, order: string[]) {
  for (const [catId, cat] of Object.entries(tree)) {
    const walk = (nodes: Record<string, RawNode> | undefined, depth: number, parent?: string) => {
      for (const [key, n] of Object.entries(nodes ?? {})) {
        if (n.type && n.type !== 'category') {
          const prev = out.get(key);
          const def = { ...(prev ?? {}), ...n, key, label: n.label ?? key, description: n.description ?? '', type: n.type, category: prev?.category ?? catId, categoryLabel: prev?.categoryLabel ?? cat.label ?? catId, depth, parent } as SettingDef;
          delete (def as unknown as RawNode).children;
          if (!prev) order.push(key);
          out.set(key, def);
        }
        walk(n.children, depth + 1, key);
      }
    };
    walk(cat.children, 0);
  }
}

const map = new Map<string, SettingDef>();
const order: string[] = [];
flatten((fdmprinter as { settings: Record<string, RawNode> }).settings, map, order);
flatten((fdmextruder as { settings: Record<string, RawNode> }).settings, map, order);
// Cura's property defaults: settable per extruder / per mesh unless the definition says otherwise
for (const d of map.values()) {
  if (d.settable_per_extruder === undefined) d.settable_per_extruder = true;
  if (d.settable_per_mesh === undefined) d.settable_per_mesh = true;
}
// fdmextruder's own settings are always per extruder
for (const k of Object.keys((fdmextruder as { settings: { machine_settings: RawNode } }).settings.machine_settings.children ?? {})) {
  const d = map.get(k);
  if (d) d.settable_per_extruder = true;
}

export const SETTINGS: ReadonlyMap<string, SettingDef> = map;
export const SETTING_ORDER: readonly string[] = order;

export const CATEGORIES: Array<{ id: string; label: string }> = Object.entries((fdmprinter as { settings: Record<string, RawNode> }).settings).map(([id, n]) => ({ id, label: n.label ?? id }));

/** fdmprinter's machine defaults (for printers built from scratch). */
export const FDM_METADATA = (fdmprinter as { metadata?: Record<string, unknown> }).metadata ?? {};
