// Printers tab: the saved network printers (status, send the current slice, pause/resume/cancel...),
// the W50 status the app already polls (read only: the W50 is controlled through mesh-studio-printer),
// and the USB printer state. No network scan and no USB connect (that needs a click in the window).
import { showTab, type Ops } from '../util';

const P = () => import('../../printers/api');

export const PRINTERS: Ops = {
  async printers_list(a) {
    const p = await P();
    if (a.show) await showTab('printers');
    const w = p.useW50.getState();
    const usb = p.useUsbPrinter.getState();
    const list = p.useConnections.getState().list;
    const live = a.status === false ? [] : await Promise.all(list.map((c) => p.statusOf(c)));
    return {
      w50: { status: p.describeW50(w.st).text, ...(w.st ?? {}), checkedSecondsAgo: w.at ? Math.round((Date.now() - w.at) / 1000) : null,
        note: 'Use the mesh-studio-printer tools to control the W50 or print on it.' },
      network: list.map((c, i) => ({ ...p.publicInfo(c), ...(live[i] ? { status: live[i] } : {}) })),
      usb: { supported: usb.supported, connected: usb.connected, streaming: usb.streaming, error: usb.error },
    };
  },

  async printers_test(a) {
    const p = await P();
    const c = p.findPrinter(String(a.printer || ''));
    return { printer: p.publicInfo(c), result: await p.testConnection(c), status: await p.statusOf(c) };
  },

  async printers_send_slice(a) {
    const p = await P();
    const c = p.findPrinter(String(a.printer || ''));
    const out = await p.sendSlice(c, a.start === true);
    return { printer: p.publicInfo(c), ...out };
  },

  async printers_control(a) {
    const p = await P();
    const c = p.findPrinter(String(a.printer || ''));
    const action = String(a.action || '');
    if (!['pause', 'resume', 'cancel', 'home', 'cooldown', 'light_on', 'light_off'].includes(action)) throw new Error('action must be pause, resume, cancel, home, cooldown, light_on or light_off.');
    const msg = await p.control(c, action as never);
    return { printer: p.publicInfo(c), action, message: msg, status: await p.statusOf(c) };
  },
};
