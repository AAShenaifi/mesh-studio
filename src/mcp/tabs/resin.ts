// Resin tab: resin printer, exposure / supports / hollowing settings, slicing and the print file.
import { blobB64, round, showTab, type Ops } from '../util';

const R = () => import('../../resin/api');

async function state() {
  const r = await R();
  const s = r.useResin.getState();
  const p = r.printerOf();
  const res = s.result;
  return {
    printer: { id: s.printerId, name: p.name, resolution: [p.resX, p.resY], build_mm: [p.width, p.depth, p.height], format: p.format },
    fileType: r.fileTypeOf(), settings: s.settings, running: s.running, error: s.error,
    result: res ? {
      layers: res.layers, print_time_s: Math.round(res.time), print_time: `${Math.floor(res.time / 3600)}h ${Math.floor((res.time % 3600) / 60)}m`,
      resin_ml: round(res.volume / 1000), resin_g: round((res.volume / 1000) * s.settings.resin.density),
      islands: res.islands.length, closedCavities: res.closedCavities, supportPoints: res.supportPoints, warnings: res.warnings,
    } : null,
  };
}

/** Nested settings (supports, hollow, resin) are merged so a partial object only changes what it names. */
const NESTED = ['supports', 'hollow', 'resin'] as const;

export const RESIN: Ops = {
  async resin_options() {
    const r = await R();
    return { printers: r.RESIN_PRINTERS.map((p) => ({ id: p.id, name: p.name, build_mm: [p.width, p.depth, p.height], format: p.format })), fileTypes: r.FILE_TYPES, defaults: r.DEFAULT_RESIN };
  },

  async resin_state() { return state(); },

  async resin_configure(a) {
    const r = await R();
    await showTab('resin');
    const s = () => r.useResin.getState();
    if (a.printer) {
      if (!r.RESIN_PRINTERS.some((p) => p.id === a.printer)) throw new Error(`No resin printer "${String(a.printer)}". Printers: ${r.RESIN_PRINTERS.map((p) => p.id).join(', ')}.`);
      s().set({ printerId: String(a.printer) });
    }
    if (a.file_type !== undefined) {
      const ft = String(a.file_type);
      if (ft && !(ft in r.FILE_TYPES)) throw new Error(`file_type must be "" (the printer's own), ${Object.keys(r.FILE_TYPES).join(', ')}.`);
      s().set({ fileType: ft as never });
    }
    const patch = { ...((a.settings as Record<string, unknown>) ?? {}) };
    const cur = s().settings as unknown as Record<string, unknown>;
    for (const k of Object.keys(patch)) {
      if (!(k in cur)) throw new Error(`Unknown resin setting "${k}". Settings: ${Object.keys(cur).join(', ')}.`);
      if ((NESTED as readonly string[]).includes(k)) patch[k] = { ...(cur[k] as object), ...(patch[k] as object) };
    }
    if (Object.keys(patch).length) r.patch(patch as never);
    return state();
  },

  async resin_slice() {
    const r = await R();
    await showTab('resin');
    const res = await r.sliceResin();
    if (!res) throw new Error(r.useResin.getState().error || 'The resin slice did not finish.');
    return state();
  },

  async resin_file(a) {
    const r = await R();
    if (!r.useResin.getState().result) throw new Error('Nothing is sliced yet. Run resin_slice first.');
    const { blob, file } = await r.resinFile(String(a.name || 'print'));
    return { fileName: file, data: await blobB64(blob), bytes: blob.size };
  },
};
