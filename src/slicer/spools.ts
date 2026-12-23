// Filament spool manager: a library of spools (material, colour, filament left, cost per kg),
// which spool sits on which filament slot (and its backup slot), usage deducted when a sliced
// job is exported or sent, and the cost of a print from the spools' prices. The Filament Inventory tab
// (src/filament) shows the same spools with the prints logged on each.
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
  brand?: string;
  /** The colour in words, e.g. "Matte black". */
  colorName?: string;
  /** Grams logged beyond what the spool held, so that deleting such a print gives back the right weight. */
  over?: number;
}

/** One print on a spool. `spool` is empty while a sliced job has not been put on a spool yet. */
export interface UsageEntry {
  id: string;
  at: number;
  /** File name with how it was used, e.g. "Cube (exported)". */
  job: string;
  spool: string;
  grams: number;
  cost: number;
  /** File name alone (entries from before the Filament Inventory tab only have `job`). */
  file?: string;
  /** "exported", "sent to P2S", "by hand"… */
  via?: string;
  /** Material of a job that is on no spool yet. */
  material?: string;
  /** The printer's own record this entry was logged from (printRef). */
  ref?: string;
}

export const usageFile = (e: UsageEntry) => e.file ?? e.job;

/** Takes grams off a spool (negative gives them back); never shows less than 0 but remembers the overrun. */
export function takeOff(s: Spool, grams: number): Spool {
  const raw = +(s.remaining - (s.over ?? 0) - grams).toFixed(3);
  return { ...s, remaining: Math.max(0, raw), over: Math.max(0, -raw) };
}

/** Grams of a length of filament. Density g/cm³, thickness mm. */
export const gramsOfMetres = (metres: number, density: number, diameter = 1.75) => metres * Math.PI * (diameter / 2) ** 2 * density;

/** "empty" at 0 g, "low" under the low-stock limit. */
export const stockLevel = (s: Spool, lowAt: number): 'empty' | 'low' | 'ok' => (s.remaining < 0.5 ? 'empty' : s.remaining < lowAt ? 'low' : 'ok');

const newId = () => Math.random().toString(36).slice(2, 10);
/** Most prints kept in the log. */
const LOG_MAX = 3000;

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
  /** Spools with less than this are low, grams. */
  lowAt: number;
  log: UsageEntry[];
  /** Printer records the user does not want to log (printRef). */
  dismissed: string[];
  save: (s: Spool) => void;
  /** Deletes a spool and the prints logged on it. */
  remove: (id: string) => void;
  /** Logs a print and takes its filament off the spool. */
  addUse: (e: { spool: string; file: string; grams: number; at?: number; via?: string; ref?: string }) => void;
  /** Changes a logged print; the spool (or both spools, when it moves) is corrected. */
  editUse: (id: string, p: Partial<Pick<UsageEntry, 'spool' | 'file' | 'grams' | 'at'>>) => void;
  /** Deletes a logged print and gives its filament back to the spool. */
  removeUse: (id: string) => void;
  dismiss: (ref: string) => void;
  assign: (slot: number, id: string | null) => void;
  setBackup: (slot: number, to: number | null) => void;
  set: (p: Partial<Pick<SpoolState, 'autoDeduct' | 'happyHare' | 'lowAt'>>) => void;
  /**
   * Deducts a job's filament from the assigned spools (once per result); returns the log entries.
   * Filament with no spool assigned is logged without one, to be put on a spool in the Filament Inventory tab.
   */
  deduct: (r: SliceResult, why: string) => UsageEntry[];
}

const KEY = 'mesh-studio:spools';
type Saved = Pick<SpoolState, 'spools' | 'slotSpool' | 'backup' | 'autoDeduct' | 'happyHare' | 'lowAt' | 'log' | 'dismissed'>;
const EMPTY: Saved = { spools: [], slotSpool: {}, backup: {}, autoDeduct: true, happyHare: false, lowAt: 200, log: [], dismissed: [] };

function load(): Saved {
  try {
    const v = { ...EMPTY, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>) };
    // entries of earlier versions have no id
    return { ...v, log: v.log.map((e) => (e.id ? e : { ...e, id: newId() })) };
  } catch {
    return { ...EMPTY };
  }
}

const deducted = new WeakSet<object>();
/** True when this slice's filament was already logged (exported, sent or logged by hand). */
export const isLogged = (r: SliceResult) => deducted.has(r);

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
    const data: Saved = { spools: s.spools, slotSpool: s.slotSpool, backup: s.backup, autoDeduct: s.autoDeduct, happyHare: s.happyHare, lowAt: s.lowAt, log: s.log.slice(-LOG_MAX), dismissed: s.dismissed.slice(-200) };
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* storage blocked */ }
  };
  const take = (id: string, grams: number) => get().spools.map((s) => (s.id === id ? takeOff(s, grams) : s));
  const priceOf = (id: string, grams: number) => (grams / 1000) * (get().spools.find((s) => s.id === id)?.costPerKg ?? 0);
  return {
    ...load(),
    save: (sp) => { set({ spools: [...get().spools.filter((x) => x.id !== sp.id), sp] }); persist(); },
    remove: (id) => {
      const slotSpool = Object.fromEntries(Object.entries(get().slotSpool).filter(([, v]) => v !== id));
      set({ spools: get().spools.filter((x) => x.id !== id), slotSpool, log: get().log.filter((e) => e.spool !== id) });
      persist();
    },
    addUse: ({ spool, file, grams, at = Date.now(), via = 'by hand', ref }) => {
      const entry: UsageEntry = { id: newId(), at, job: `${file} (${via})`, file, via, spool, grams, cost: priceOf(spool, grams), ...(ref ? { ref } : {}) };
      set({ spools: take(spool, grams), log: [...get().log, entry] });
      persist();
    },
    editUse: (id, p) => {
      const old = get().log.find((e) => e.id === id);
      if (!old) return;
      const e = { ...old, ...p };
      e.cost = priceOf(e.spool, e.grams);
      if (p.file !== undefined) e.job = e.via ? `${p.file} (${e.via})` : p.file;
      set({ spools: take(old.spool, -old.grams) });
      set({ spools: take(e.spool, e.grams), log: get().log.map((x) => (x.id === id ? e : x)) });
      persist();
    },
    removeUse: (id) => {
      const e = get().log.find((x) => x.id === id);
      if (!e) return;
      set({ spools: take(e.spool, -e.grams), log: get().log.filter((x) => x.id !== id) });
      persist();
    },
    dismiss: (ref) => { set({ dismissed: [...get().dismissed, ref] }); persist(); },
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
      let spools = st.spools;
      for (const u of jobUsage(r, st)) {
        if (u.grams <= 0) continue;
        const id = u.spool?.id ?? '';
        spools = spools.map((s) => (s.id === id ? takeOff(s, u.grams) : s));
        entries.push({ id: newId(), at: Date.now(), job: `${r.fileName} (${why})`, file: r.fileName, via: why, spool: id, grams: u.grams, cost: u.cost, ...(id ? {} : { material: r.slots[u.slot]?.material }) });
      }
      set({ spools, log: [...st.log, ...entries] });
      persist();
      return entries.filter((e) => e.spool);
    },
  };
});

// A second Mesh Studio window changed the spools: take its version, so this one does not write over it.
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === KEY) useSpools.setState(load()); });

export function newSpool(material = 'pla', color = '#f2f2f2'): Spool {
  return { id: newId(), name: 'New spool', material, color, total: 1000, remaining: 1000, costPerKg: 20 };
}
