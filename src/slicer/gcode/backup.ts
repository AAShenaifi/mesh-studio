// Backup spools, slicer side: when the spool on a filament slot does not hold enough filament for
// the job, the print switches to the slot's backup spool at the start of the layer in which the
// first spool would run out (planned from the spool weights in the spool manager). Every later
// "Tn" of that slot becomes the backup's tool. The changer sequence of the printer profile is
// applied afterwards (postprocess), like any other tool change.
// The real filament-runout sensor is handled by the printer firmware; see backupNotes().

export interface BackupSlot {
  /** Filament left on the slot's spool, grams (Infinity = unknown / no limit). */
  remaining: number;
  /** Grams per mm of filament. */
  gPerMm: number;
  /** Backup slot (tool index) or -1. */
  backup: number;
}

export interface BackupSwitch { from: number; to: number; layer: number; usedBefore: number }

/** Filament (mm) per tool per layer, relative extrusion. */
function usage(lines: string[]): { perLayer: Array<Map<number, number>>; layerLine: number[] } {
  const perLayer: Array<Map<number, number>> = [];
  const layerLine: number[] = [];
  let tool = 0;
  let cur: Map<number, number> | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.startsWith(';LAYER:')) { cur = new Map(); perLayer.push(cur); layerLine.push(i); continue; }
    const t = /^T(\d+)\s*(;.*)?$/.exec(l);
    if (t) { tool = +t[1]!; continue; }
    if (!cur || l.charCodeAt(0) !== 71) continue;
    const m = /\sE(-?[\d.]+)/.exec(l.split(';')[0]!);
    if (m && +m[1]! > 0) cur.set(tool, (cur.get(tool) ?? 0) + +m[1]!);
  }
  return { perLayer, layerLine };
}

/** Plans and writes the switch-overs. Needs relative extrusion. */
export function backupPass(text: string, slots: BackupSlot[], margin = 0.02): { text: string; switches: BackupSwitch[]; short: Array<{ slot: number; need: number; have: number }> } {
  const lines = text.split('\n');
  const { perLayer, layerLine } = usage(lines);
  const switches: BackupSwitch[] = [];
  const short: Array<{ slot: number; need: number; have: number }> = [];
  // total need per slot
  const need = new Map<number, number>();
  for (const L of perLayer) for (const [t, mm] of L) need.set(t, (need.get(t) ?? 0) + mm);
  for (const [t, mm] of need) {
    const s = slots[t];
    if (!s || !Number.isFinite(s.remaining)) continue;
    const grams = mm * s.gPerMm;
    const have = s.remaining * (1 - margin);
    if (grams <= have) continue;
    if (s.backup < 0 || s.backup === t) { short.push({ slot: t, need: grams, have: s.remaining }); continue; }
    // first layer whose cumulative use passes what the spool holds
    let acc = 0;
    for (let k = 0; k < perLayer.length; k++) {
      const add = (perLayer[k]!.get(t) ?? 0) * s.gPerMm;
      if (acc + add > have) { switches.push({ from: t, to: s.backup, layer: k, usedBefore: acc }); break; }
      acc += add;
    }
    const b = slots[s.backup];
    const rest = ((grams - acc) / s.gPerMm) * (b?.gPerMm ?? s.gPerMm);
    if (b && Number.isFinite(b.remaining) && rest > b.remaining) short.push({ slot: s.backup, need: rest, have: b.remaining });
  }
  if (!switches.length) return { text, switches, short };
  const startAt = new Map(switches.map((s) => [layerLine[s.layer]!, s]));
  const remap = new Map<number, number>();
  const out: string[] = [];
  let tool = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const sw = startAt.get(i);
    if (sw) {
      out.push(l, `; backup spool: filament ${sw.from + 1} runs out here (${sw.usedBefore.toFixed(1)} g used) — continuing with filament ${sw.to + 1}`);
      remap.set(sw.from, sw.to);
      if (tool === sw.from) { out.push(`T${sw.to}`); tool = sw.to; }
      continue;
    }
    const t = /^T(\d+)\s*(;.*)?$/.exec(l);
    if (t) {
      const n = remap.get(+t[1]!) ?? +t[1]!;
      tool = n;
      out.push(`T${n}${t[2] ? ` ${t[2]}` : ''}`);
      continue;
    }
    out.push(l);
  }
  return { text: out.join('\n'), switches, short };
}

/** What happens on a real runout sensor trigger, by firmware (shown in the UI and the G-code header). */
export function backupNotes(fw: string, changer: string | null): string {
  if (fw === 'bambu') return 'Bambu AMS: the printer\'s own "AMS filament backup / auto refill" switches on a runout only between spools of the same type and colour (set it on the printer). The planned switch-over below works for any slot.';
  if (fw === 'klipper') return 'Klipper: runout is handled by the filament sensor\'s runout_gcode. With Happy Hare (ERCF / Tradrack) the "MMU_ENDLESS_SPOOL" groups written into the G-code switch to the backup gate; plain Klipper pauses (M600 / PAUSE).';
  if (fw === 'prusa') return `Prusa${changer ? ` ${changer}` : ''}: a runout runs M600 (filament change prompt); SpoolJoin on the MMU3 is switched on in the printer menu and follows its own order. The planned switch-over below is written as tool changes.`;
  return 'Marlin / RepRap: a runout runs the firmware\'s FILAMENT_RUNOUT_SCRIPT (normally M600, a manual change); the firmware cannot pick another tool by itself. The planned switch-over below is written as tool changes.';
}

/** Happy Hare endless-spool groups: each slot and its backup share a group. */
export function endlessSpoolGroups(slots: number, backup: Record<number, number>): number[] {
  const g = Array.from({ length: slots }, (_, i) => i);
  for (const [a, b] of Object.entries(backup)) {
    const i = +a;
    if (b >= 0 && b < slots && i < slots) {
      const from = g[b]!, to = g[i]!;
      for (let k = 0; k < slots; k++) if (g[k] === from) g[k] = to;
    }
  }
  return g;
}
