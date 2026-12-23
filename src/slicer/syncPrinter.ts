// "Sync from printer": read the Bambu P2S (nozzle size and AMS trays) through this app's own server
// (/bambu-phone/status, the same connection the P2S panel uses) and put it in the Slice tab:
// printer = Bambu Lab P2S, nozzle = the printer's nozzle, one filament slot per AMS tray (type and colour).
import { useSlicerStore } from './store';
import type { Slot } from './job';

interface Tray { slot: number; type: string; name: string; color: string; infoIdx?: string }
interface Status { ok?: boolean; configured?: boolean; problem?: string; errors?: string[]; nozzleDiameter?: number | null; ams?: Tray[]; external?: { type: string; color: string } | null }

/** Bambu filament ids (tray_info_idx) that Mesh Studio has its own profile for. */
const BAMBU_IDS: Record<string, string> = { GFA00: 'bambu-pla-basic', GFA01: 'bambu-pla-matte', GFG02: 'bambu-petg-hf' };

function materialFor(t: Tray): string | null {
  const s = useSlicerStore.getState();
  const all = s.allMaterials();
  const known = t.infoIdx ? BAMBU_IDS[t.infoIdx] : undefined;
  if (known && all.some((m) => m.id === known)) return known;
  const type = t.type.trim().toUpperCase();
  if (!type) return null;
  const same = all.filter((m) => m.type.toUpperCase() === type);
  return (same.find((m) => m.brand === 'Generic') ?? same[0])?.id ?? null;
}

export interface SyncResult { ok: boolean; text: string }

export async function syncFromPrinter(): Promise<SyncResult> {
  let st: Status = {};
  // The printer connection may still be starting (first report after the app opened): wait up to 20 s.
  for (let i = 0; i < 14; i++) {
    try {
      const r = await fetch('/bambu-phone/status', { cache: 'no-store' });
      if (!r.ok) return { ok: false, text: `The P2S connection answered ${r.status}. Update Mesh Studio.` };
      st = (await r.json()) as Status;
    } catch {
      return { ok: false, text: 'Could not reach the P2S connection of this app.' };
    }
    if (st.ok || st.configured === false) break;
    await new Promise((res) => setTimeout(res, 1500));
  }
  if (st.configured === false) return { ok: false, text: 'The P2S is not set up on this PC (run bambu_phone_setup.py).' };
  if (!st.ok) return { ok: false, text: st.problem || 'The P2S is not reporting yet. Try again in a few seconds.' };

  const s = useSlicerStore.getState();
  const trays = [...(st.ams ?? [])].sort((a, b) => a.slot - b.slot);
  const unknown: string[] = [];
  const slots: Slot[] = trays.map((t, i) => {
    const id = materialFor(t);
    if (!id && t.type) unknown.push(t.type);
    const keep = s.slots[i];
    return { material: id ?? keep?.material ?? s.defaultMaterial ?? 'pla', color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color.toLowerCase() : keep?.color ?? '#888888' };
  });
  const p2s = s.allPrinters().find((x) => x.id === 'bambu-p2s');
  if (!p2s) return { ok: false, text: 'This version has no Bambu Lab P2S printer profile.' };
  const plate = p2s.plates?.includes(s.plate) ? s.plate : p2s.plates?.[0] ?? '';
  const patch: Record<string, unknown> = { printerId: p2s.id, plate, coolPlate: /cool/i.test(plate), recent: [p2s.id, ...s.recent.filter((x) => x !== p2s.id)].slice(0, 6) };
  const nozzle = Number(st.nozzleDiameter);
  patch.nozzle = p2s.nozzles.includes(nozzle) ? nozzle : p2s.nozzles.includes(s.nozzle) ? s.nozzle : p2s.nozzle;
  if (slots.length) {
    patch.slots = slots;
    patch.changer = true;
  } else if (st.external?.type) {
    const id = materialFor({ slot: 254, type: st.external.type, name: '', color: st.external.color });
    patch.slots = [{ material: id ?? s.slots[0]?.material ?? 'pla', color: st.external.color || '#888888' }];
    patch.changer = false;
  }
  const used = new Set([...s.myMaterials, ...((patch.slots as Slot[] | undefined) ?? []).map((x) => x.material)]);
  patch.myMaterials = [...used];
  // The W50 takes 2.85 mm filament; a W50 default makes no sense on the P2S (1.75 mm).
  const first = (patch.slots as Slot[] | undefined)?.[0]?.material;
  if (first && /^w50-/.test(s.defaultMaterial)) patch.defaultMaterial = first;
  s.set(patch as never);
  const parts = [`Bambu Lab P2S`, p2s.nozzles.includes(nozzle) ? `${String(nozzle)} mm nozzle` : null, slots.length ? `${slots.length} AMS filament${slots.length === 1 ? '' : 's'}` : patch.slots ? 'external spool' : null].filter(Boolean);
  return { ok: true, text: `Synced: ${parts.join(', ')}.${unknown.length ? ` No profile for ${[...new Set(unknown)].join(', ')}; kept the old filament there.` : ''}` };
}
