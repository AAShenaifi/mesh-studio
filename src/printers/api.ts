// Test / power-user hooks for the Printers tab (window.__meshStudio.printers()).
// Saved network printers (Klipper, OctoPrint, PrusaLink, Bambu, Duet), the W50 status the app polls,
// and the USB printer state. Controlling the W50 stays with the /w50/* routes (and mesh-studio-printer).
import { buildGcode3mf, deductSpools, finalGcode } from '../slicer/exportGcode';
import { useSlicerStore } from '../slicer/store';
import { controlPrinter, KIND_LABEL, sendFile, testConnection, useConnections, type ControlAction, type PrinterConnection } from '../slicer/printers/connections';
import { fetchStatus } from '../slicer/printers/monitor';

export { useConnections, testConnection, controlPrinter, sendFile, KIND_LABEL, fetchStatus };
export { useW50, describe as describeW50 } from '../w50/StatusBar';
export { useUsbPrinter } from '../slicer/printers/serial';

/** A saved printer without its secrets (API key, password, access code). */
export function publicInfo(c: PrinterConnection) {
  return { id: c.id, name: c.name, kind: c.kind, type: KIND_LABEL[c.kind], url: c.url, viaBridge: c.viaBridge, ...(c.serial ? { serial: c.serial } : {}) };
}

export function findPrinter(idOrName: string): PrinterConnection {
  const list = useConnections.getState().list;
  const c = list.find((x) => x.id === idOrName) ?? list.find((x) => x.name.toLowerCase() === idOrName.toLowerCase());
  if (!c) throw new Error(`No saved printer "${idOrName}". Saved printers: ${list.map((x) => `${x.name} (${x.id})`).join(', ') || 'none (add one in the Printers tab)'}.`);
  return c;
}

/** Live status with a time limit, so one unreachable printer does not hold up the rest. */
export async function statusOf(c: PrinterConnection, ms = 6000) {
  try {
    return await Promise.race([fetchStatus(c), new Promise<never>((_, no) => setTimeout(() => no(new Error('no answer')), ms))]);
  } catch (e) {
    return { state: 'offline', error: e instanceof Error ? e.message : String(e) };
  }
}

/** Sends the current slice to a saved network printer, the same way the printer's card does. */
export async function sendSlice(c: PrinterConnection, start: boolean) {
  const r = useSlicerStore.getState().result;
  if (!r) throw new Error('Slice a plate in the Slice tab first.');
  const bambu = c.kind === 'bambu';
  const blob = bambu ? await buildGcode3mf(r) : new Blob([finalGcode(r)], { type: 'text/x.gcode' });
  const name = `${r.fileName}${bambu ? '.gcode.3mf' : '.gcode'}`;
  const msg = await sendFile(c, name, blob, start);
  deductSpools(r, `sent to ${c.name}`);
  return { file: name, bytes: blob.size, started: start, message: msg, stale: useSlicerStore.getState().stale };
}

export const control = (c: PrinterConnection, action: ControlAction) => controlPrinter(c, action);
