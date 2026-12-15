// Release management data (SolidWorks PDM / Onshape release style): part numbers, revisions,
// lifecycle states and the property card. Kept light: the drawing title block and BOM read it.
import { create } from 'zustand';

export type ItemKind = 'cad' | 'object';
export type ReleaseState = 'inwork' | 'pending' | 'released' | 'obsolete';

export interface PropertyCard {
  description: string;
  material: string;
  vendor: string;
  custom: Array<{ key: string; value: string }>;
}
export interface HistoryEntry {
  revision: string;
  state: ReleaseState;
  at: number;
  by: string;
  notes: string;
  /** Version saved when the revision was released (frozen copy). */
  versionId?: string;
}
export interface PdmItem {
  /** cad:<doc id> or obj:<scene object id>. */
  key: string;
  kind: ItemKind;
  refId: string;
  name: string;
  partNumber: string;
  /** Current revision letter ('' until the first release; then A, B, C…). */
  revision: string;
  state: ReleaseState;
  props: PropertyCard;
  history: HistoryEntry[];
  /** Open release candidate. */
  candidate?: { requestedBy: string; approver: string; notes: string; at: number };
  /** Fingerprint of the content when it was released (read-only check). */
  frozen?: string;
  updatedAt: number;
  updatedBy: string;
}

interface PdmState {
  items: PdmItem[];
  prefix: string;
  next: number;
  set: (p: Partial<Omit<PdmState, 'set'>>) => void;
}

const KEY = 'mesh-studio:pdm';
function load(): Pick<PdmState, 'items' | 'prefix' | 'next'> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Pick<PdmState, 'items' | 'prefix' | 'next'> | null;
    if (v && Array.isArray(v.items)) return { items: v.items, prefix: v.prefix ?? 'PRT-', next: v.next ?? 1 };
  } catch {
    /* ignore */
  }
  return { items: [], prefix: 'PRT-', next: 1 };
}

export const usePdm = create<PdmState>()((set) => ({ ...load(), set: (p) => set(p) }));
usePdm.subscribe((s, p) => {
  if (s.items === p.items && s.next === p.next && s.prefix === p.prefix) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ items: s.items, prefix: s.prefix, next: s.next }));
  } catch {
    /* ignore */
  }
});

export const itemByKey = (key: string) => usePdm.getState().items.find((i) => i.key === key);
export const isLocked = (i: PdmItem | undefined) => !!i && i.state !== 'inwork';
export const STATE_LABEL: Record<ReleaseState, string> = { inwork: 'In work', pending: 'Pending', released: 'Released', obsolete: 'Obsolete' };

/** Card values for a CAD document (title block / BOM), or null when it has no item. */
export function cardFor(docId: string): { partNumber: string; revision: string; state: ReleaseState; props: PropertyCard } | null {
  const i = itemByKey(`cad:${docId}`);
  return i ? { partNumber: i.partNumber, revision: i.revision, state: i.state, props: i.props } : null;
}

/** ASME Y14.35 revision letters: A…Y without I, O, Q, S, X, Z; then AA, AB… */
const LETTERS = 'ABCDEFGHJKLMNPRTUVWY';
export function nextRevision(rev: string): string {
  if (!rev) return 'A';
  const digits = [...rev].map((c) => LETTERS.indexOf(c));
  if (digits.some((d) => d < 0)) return 'A';
  let i = digits.length - 1;
  while (i >= 0) {
    if (digits[i]! < LETTERS.length - 1) {
      digits[i]!++;
      return digits.map((d) => LETTERS[d]).join('');
    }
    digits[i] = 0;
    i--;
  }
  return 'A' + digits.map((d) => LETTERS[d]).join('');
}

/** Merges items from a collaborator (newer update wins). */
export function mergeItems(incoming: PdmItem[]): PdmItem[] {
  const cur = usePdm.getState().items;
  const byKey = new Map(cur.map((i) => [i.key, i]));
  const changed: PdmItem[] = [];
  for (const i of incoming) {
    const have = byKey.get(i.key);
    if (!have || i.updatedAt > have.updatedAt || (i.updatedAt === have.updatedAt && i.updatedBy > have.updatedBy && JSON.stringify(i) !== JSON.stringify(have))) {
      byKey.set(i.key, i);
      changed.push(i);
    }
  }
  if (changed.length) usePdm.setState({ items: [...byKey.values()] });
  return changed;
}
