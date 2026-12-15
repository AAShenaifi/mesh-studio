// Filament spool manager: a library of spools (material, colour, filament left, cost per kg),
// which spool sits on which filament slot (and its backup slot), usage deducted when a sliced
// job is exported or sent, and the cost of a print from the spools' prices.
import { create } from 'zustand';
import type { SliceResult } from './store';

export interface Spool {
  id: string;
  name: string;
  /** Material profile id (filament library). */
  material: string;
  color: string;
  /** Net filament on a full spool and what is left, grams. */
  total: number;
  remaining: number;
  /** Price per kg of filament. */
  costPerKg: number;
}

export interface UsageEntry { at: number; job: string; spool: string; grams: number; cost: number }

interface SpoolState {
  spools: Spool[];
  /** Filament slot → spool id. */
  slotSpool: Record<number, string>;
  /** Filament slot → backup slot. */
  backup: Record<number, number>;
  /** Deduct automatically when a job is exported / sent. */
  autoDeduct: boolean;
  /** Write Happy Hare endless-spool groups into the G-code (Klipper + Happy Hare MMU). */
  happyHare: boolean;
  log: UsageEntry[];
  save: (s: Spool) => void;
  remove: (id: string) => void;
  assign: (slot: number, id: string | null) => void;
  setBackup: (slot: number, to: number | null) => void;
  set: (p: Partial<Pick<SpoolState, 'autoDeduct' | 'happyHare'>>) => void;
  /** Deducts a job's filament from the assigned spools (once per result); returns the log entries. */
  deduct: (r: SliceResult, why: string) => UsageEntry[];
}

const KEY = 'mesh-studio:spools';
type Saved = Pick<SpoolState, 'spools' | 'slotSpool' | 'backup' | 'autoDeduct' | 'happyHare' | 'log'>;
const EMPTY: Saved = { spools: [], slotSpool: {}, backup: {}, autoDeduct: true, happyHare: false, log: [] };

function load(): Saved {
  try {
    return { ...EMPTY, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>) };
  } catch {
    return { ...EMPTY };
  }
}

const deducted = new WeakSet<object>();

/** Filament per slot of a result: mm, grams, and cost (spool price when a spool is assigned). */
export function jobUsage(r: Pick<SliceResult, 'parsed' | 'slots' | 'materials' | 'stack'>, st: Pick<SpoolState, 'spools' | 'slotSpool'> = useSpools.getState()) {
  return r.parsed.filament.map((mm, i) => {
    const slot = r.slots[i];
    const spool = st.spools.find((s) => s.id === st.slotSpool[i]);
    const mat = r.materials.find((m) => m.id === (spool?.material ?? slot?.material));
    const density = mat?.density ?? 1.24;
    const grams = (mm * Math.PI * (filamentDiameter(r.stack, i) / 2) ** 2 * density) / 1000;
    const perKg = spool ? spool.costPerKg : mat?.price ?? 20;
    return { slot: i, mm, grams, cost: (grams / 1000) * perKg, spool: spool ?? null, density };
  });
}

/** Filament thickness of a slot, mm (the W50 uses 2.85). */
export const filamentDiameter = (stack: { get(e: number, k: string): unknown; extruderCount: number }, slot: number) => Number(stack.get(Math.max(0, Math.min(slot, stack.extruderCount - 1)), 'material_diameter')) || 1.75;

export const useSpools = create<SpoolState>()((set, get) => {
  const persist = () => {
    const s = get();
    const data: Saved = { spools: s.spools, slotSpool: s.slotSpool, backup: s.backup, autoDeduct: s.autoDeduct, happyHare: s.happyHare, log: s.log.slice(-200) };
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* storage blocked */ }
  };
  return {
    ...load(),
    save: (sp) => { set({ spools: [...get().spools.filter((x) => x.id !== sp.id), sp] }); persist(); },
    remove: (id) => {
      const slotSpool = Object.fromEntries(Object.entries(get().slotSpool).filter(([, v]) => v !== id));
      set({ spools: get().spools.filter((x) => x.id !== id), slotSpool });
      persist();
    },
    assign: (slot, id) => {
      const slotSpool = { ...get().slotSpool };
      if (id) slotSpool[slot] = id;
      else delete slotSpool[slot];
      set({ slotSpool });
      persist();
    },
    setBackup: (slot, to) => {
      const backup = { ...get().backup };
      if (to === null || to === slot) delete backup[slot];
      else backup[slot] = to;
      set({ backup });
      persist();
    },
    set: (p) => { set(p); persist(); },
    deduct: (r, why) => {
      if (deducted.has(r)) return [];
      deducted.add(r);
      const st = get();
      const entries: UsageEntry[] = [];
      const spools = st.spools.map((s) => ({ ...s }));
      for (const u of jobUsage(r, st)) {
        if (u.grams <= 0 || !u.spool) continue;
        const sp = spools.find((s) => s.id === u.spool!.id)!;
        sp.remaining = Math.max(0, +(sp.remaining - u.grams).toFixed(3));
        entries.push({ at: Date.now(), job: `${r.fileName} (${why})`, spool: sp.id, grams: u.grams, cost: u.cost });
      }
      set({ spools, log: [...st.log, ...entries] });
      persist();
      return entries;
    },
  };
});

export function newSpool(material = 'pla', color = '#f2f2f2'): Spool {
  return { id: Math.random().toString(36).slice(2, 10), name: 'New spool', material, color, total: 1000, remaining: 1000, costPerKg: 20 };
}
