// Network printers: Moonraker (Klipper), OctoPrint, PrusaLink, and Bambu Lab (LAN) through the
// local bridge script (public/tools/bambu-bridge.py). Any connection can also go through the
// bridge, which an https page needs to reach plain-http printers on the LAN.
import { create } from 'zustand';

export type PrinterKind = 'moonraker' | 'octoprint' | 'prusalink' | 'bambu' | 'duet';

export interface PrinterConnection {
  id: string;
  name: string;
  kind: PrinterKind;
  /** Printer address, e.g. http://192.168.1.40 (Moonraker: port 7125 or the web UI address). Bambu: the printer IP. */
  url: string;
  apiKey?: string;
  /** PrusaLink user / password (digest auth, needs the bridge). */
  user?: string;
  password?: string;
  /** Bambu: serial number and LAN access code. */
  serial?: string;
  accessCode?: string;
  /** Send through the local bridge (always for Bambu). */
  viaBridge: boolean;
  bridge: string;
  /** Camera snapshot or MJPEG stream URL (empty = what the printer's API lists). */
  camera?: string;
}

export const DEFAULT_BRIDGE = 'http://127.0.0.1:8765';
export const KIND_LABEL: Record<PrinterKind, string> = {
  moonraker: 'Klipper (Moonraker)',
  octoprint: 'OctoPrint',
  prusalink: 'PrusaLink (Prusa MK4 / XL / MINI / Core One)',
  bambu: 'Bambu Lab (LAN, via bridge)',
  duet: 'Duet / RepRapFirmware',
};

const KEY = 'mesh-studio:printers';
function load(): PrinterConnection[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as PrinterConnection[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

interface ConnState {
  list: PrinterConnection[];
  /** Last result per connection id. */
  status: Record<string, { ok: boolean; text: string }>;
  save: (c: PrinterConnection) => void;
  remove: (id: string) => void;
  setStatus: (id: string, ok: boolean, text: string) => void;
  /** The saved printer shown first and in the bar under the toolbar (null: the W50 stays primary). */
  primaryId: string | null;
  setPrimary: (id: string | null) => void;
}

const PRIMARY_KEY = 'mesh-studio:primary-printer';
function loadPrimary(): string | null {
  try { return localStorage.getItem(PRIMARY_KEY) || null; } catch { return null; }
}

export const useConnections = create<ConnState>()((set, get) => ({
  list: load(),
  status: {},
  primaryId: loadPrimary(),
  setPrimary: (id) => {
    set({ primaryId: id });
    try { if (id) localStorage.setItem(PRIMARY_KEY, id); else localStorage.removeItem(PRIMARY_KEY); } catch { /* storage blocked */ }
  },
  save: (c) => {
    const list = [c, ...get().list.filter((x) => x.id !== c.id)];
    set({ list });
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage blocked */ }
  },
  remove: (id) => {
    const list = get().list.filter((x) => x.id !== id);
    set({ list });
    if (get().primaryId === id) get().setPrimary(null);
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage blocked */ }
  },
  setStatus: (id, ok, text) => set({ status: { ...get().status, [id]: { ok, text } } }),
}));

export function newConnection(kind: PrinterKind = 'moonraker'): PrinterConnection {
  return { id: Math.random().toString(36).slice(2, 10), name: KIND_LABEL[kind].split(' (')[0]!, kind, url: kind === 'moonraker' ? 'http://192.168.1.50:7125' : 'http://192.168.1.50', viaBridge: kind === 'bambu', bridge: DEFAULT_BRIDGE };
}

const base = (u: string) => {
  const t = u.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(t) ? t : `http://${t}`;
};

/** fetch to the printer, directly or through the bridge's /forward endpoint. */
async function call(c: PrinterConnection, path: string, init: { method?: string; headers?: Record<string, string>; body?: BodyInit }): Promise<Response> {
  const target = base(c.url) + path;
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (c.apiKey) headers['X-Api-Key'] = c.apiKey;
  const bridged = c.viaBridge || (c.kind === 'prusalink' && !!c.user);
  if (!bridged) return fetch(target, { method: init.method ?? 'GET', headers, body: init.body });
  const fwd: Record<string, string> = { ...headers, 'X-Target-Url': target, 'X-Target-Method': init.method ?? 'GET' };
  if (c.user) { fwd['X-Target-User'] = c.user; fwd['X-Target-Password'] = c.password ?? ''; }
  return fetch(`${base(c.bridge || DEFAULT_BRIDGE)}/forward`, { method: 'POST', headers: fwd, body: init.body });
}

async function check(r: Response, what: string): Promise<unknown> {
  const text = await r.text();
  if (!r.ok) throw new Error(`${what}: HTTP ${r.status} ${text.slice(0, 200)}`.trim());
  try { return JSON.parse(text); } catch { return text; }
}

const bambuHeaders = (c: PrinterConnection): Record<string, string> => ({ 'X-Printer-Ip': c.url.replace(/^https?:\/\//, '').replace(/[:/].*$/, ''), 'X-Printer-Serial': c.serial ?? '', 'X-Access-Code': c.accessCode ?? '' });

/** Checks the printer answers; returns a short status line. */
export async function testConnection(c: PrinterConnection): Promise<string> {
  try {
    switch (c.kind) {
      case 'moonraker': {
        const j = (await check(await call(c, '/server/info', {}), 'Moonraker')) as { result?: { klippy_state?: string; moonraker_version?: string } };
        return `Moonraker ${j.result?.moonraker_version ?? ''} · Klipper ${j.result?.klippy_state ?? '?'}`.replace(/\s+/g, ' ');
      }
      case 'octoprint': {
        const j = (await check(await call(c, '/api/version', {}), 'OctoPrint')) as { server?: string; text?: string };
        return `${j.text ?? 'OctoPrint'} ${j.server ?? ''}`.trim();
      }
      case 'prusalink': {
        const j = (await check(await call(c, '/api/version', {}), 'PrusaLink')) as { server?: string; hostname?: string; text?: string };
        return `${j.text ?? 'PrusaLink'} ${j.server ?? ''} ${j.hostname ?? ''}`.trim();
      }
      case 'bambu': {
        const j = (await check(await fetch(`${base(c.bridge || DEFAULT_BRIDGE)}/bambu/status`, { headers: bambuHeaders(c) }), 'Bridge')) as { gcode_state?: string; mc_percent?: number; nozzle_temper?: number };
        return `Bambu ${j.gcode_state ?? 'connected'}${j.mc_percent !== undefined ? ` · ${j.mc_percent} %` : ''}${j.nozzle_temper !== undefined ? ` · nozzle ${Math.round(j.nozzle_temper)} °C` : ''}`;
      }
      case 'duet': {
        const j = (await check(await call(c, '/rr_status?type=1', {}), 'Duet')) as { status?: string; temps?: { bed?: { current?: number }; current?: number[] } };
        return `Duet / RRF · state ${j.status ?? 'connected'}${j.temps?.current?.[1] !== undefined ? ` · nozzle ${Math.round(j.temps.current[1]!)} °C` : ''}`;
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) {
      throw new Error(c.viaBridge || c.kind === 'bambu'
        ? `The bridge at ${c.bridge || DEFAULT_BRIDGE} does not answer. Start bambu-bridge.py on this computer.`
        : `No answer from ${c.url}. Check the address, CORS on the printer (OctoPrint: allow CORS; Moonraker: cors_domains), or turn on "Through the local bridge" (needed when this site is on https and the printer on http).`);
    }
    throw e;
  }
}

/** Uploads a file and (optionally) starts it. Returns what the printer said. */
export async function sendFile(
  c: PrinterConnection,
  fileName: string,
  data: Blob,
  start: boolean,
  opts?: { useAms?: boolean; amsMapping?: number[] },
): Promise<string> {
  switch (c.kind) {
    case 'moonraker': {
      const fd = new FormData();
      fd.append('file', data, fileName);
      if (start) fd.append('print', 'true');
      const j = (await check(await call(c, '/server/files/upload', { method: 'POST', body: fd }), 'Moonraker upload')) as { item?: { path?: string }; print_started?: boolean };
      return `Uploaded ${j.item?.path ?? fileName}${j.print_started ? ' · printing' : ''}`;
    }
    case 'octoprint': {
      const fd = new FormData();
      fd.append('file', data, fileName);
      if (start) { fd.append('select', 'true'); fd.append('print', 'true'); }
      const j = (await check(await call(c, '/api/files/local', { method: 'POST', body: fd }), 'OctoPrint upload')) as { done?: boolean; files?: { local?: { name?: string } } };
      return `Uploaded ${j.files?.local?.name ?? fileName}${start ? ' · printing' : ''}`;
    }
    case 'prusalink': {
      await check(await call(c, `/api/v1/files/usb/${encodeURIComponent(fileName)}`, { method: 'PUT', headers: { 'Content-Type': 'text/x.gcode', 'Print-After-Upload': start ? '?1' : '?0', Overwrite: '?1' }, body: data }), 'PrusaLink upload');
      return `Uploaded ${fileName} to USB${start ? ' · printing' : ''}`;
    }
    case 'bambu': {
      const qs = new URLSearchParams({ start: start ? '1' : '0' });
      if (opts?.useAms) {
        qs.set('use_ams', '1');
        if (opts.amsMapping?.length) qs.set('ams_mapping', opts.amsMapping.join(','));
      }
      const r = await fetch(`${base(c.bridge || DEFAULT_BRIDGE)}/bambu/print?${qs.toString()}`, { method: 'POST', headers: { ...bambuHeaders(c), 'X-File-Name': fileName, 'Content-Type': 'application/octet-stream' }, body: data });
      const j = (await check(r, 'Bambu bridge')) as { uploaded?: string; started?: boolean };
      return `Uploaded ${j.uploaded ?? fileName}${j.started ? ' · printing' : ''}`;
    }
    case 'duet': {
      await check(await call(c, `/rr_upload?name=${encodeURIComponent(`0:/gcodes/${fileName}`)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: data }), 'Duet upload');
      if (start) await check(await call(c, `/rr_gcode?gcode=${encodeURIComponent(`M32 "${fileName}"`)}`, {}), 'Duet start');
      return `Uploaded ${fileName}${start ? ' · printing' : ''}`;
    }
  }
}

export type ControlAction = 'pause' | 'resume' | 'cancel' | 'home' | 'cooldown' | 'light_on' | 'light_off';

/** Send a raw G-code command to a connected printer. */
export async function sendGcode(c: PrinterConnection, gcode: string): Promise<string> {
  const cmd = gcode.trim();
  if (!cmd) return 'Empty command.';
  switch (c.kind) {
    case 'moonraker':
      await check(await call(c, `/printer/gcode/script?script=${encodeURIComponent(cmd)}`, { method: 'POST' }), 'Moonraker G-code');
      return `Sent: ${cmd}`;
    case 'octoprint':
      await check(await call(c, '/api/printer/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commands: cmd.split('\n').map((s) => s.trim()).filter(Boolean) }) }), 'OctoPrint G-code');
      return `Sent: ${cmd}`;
    case 'duet':
      await check(await call(c, `/rr_gcode?gcode=${encodeURIComponent(cmd)}`, {}), 'Duet G-code');
      return `Sent: ${cmd}`;
    case 'bambu': {
      const r = await fetch(`${base(c.bridge || DEFAULT_BRIDGE)}/bambu/control`, { method: 'POST', headers: { ...bambuHeaders(c), 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'gcode', gcode: cmd }) });
      await check(r, 'Bambu G-code');
      return `Sent: ${cmd}`;
    }
    case 'prusalink':
      throw new Error('PrusaLink LAN API does not accept arbitrary G-code commands.');
  }
}

/** Pause, resume, cancel, home, or cool down a connected printer. */
export async function controlPrinter(c: PrinterConnection, action: ControlAction): Promise<string> {
  if (action === 'home') return sendGcode(c, 'G28');
  if (action === 'cooldown') return sendGcode(c, 'M104 S0\nM140 S0');
  switch (c.kind) {
    case 'moonraker':
      await check(await call(c, `/printer/print/${action}`, { method: 'POST' }), `Moonraker ${action}`);
      return `Sent ${action}.`;
    case 'octoprint': {
      const body = action === 'pause' ? { command: 'pause', action: 'pause' } : action === 'resume' ? { command: 'pause', action: 'resume' } : { command: 'cancel' };
      await check(await call(c, '/api/job', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), `OctoPrint ${action}`);
      return `Sent ${action}.`;
    }
    case 'prusalink': {
      const j = (await check(await call(c, '/api/v1/job', {}), 'PrusaLink job')) as { id?: number };
      if (!j?.id) throw new Error('No active job on PrusaLink.');
      if (action === 'cancel') await check(await call(c, `/api/v1/job/${j.id}`, { method: 'DELETE' }), 'PrusaLink cancel');
      else await check(await call(c, `/api/v1/job/${j.id}/${action}`, { method: 'PUT' }), `PrusaLink ${action}`);
      return `Sent ${action}.`;
    }
    case 'duet':
      return sendGcode(c, action === 'pause' ? 'M25' : action === 'resume' ? 'M24' : 'M0');
    case 'bambu': {
      const act = action === 'cancel' ? 'stop' : action;
      const r = await fetch(`${base(c.bridge || DEFAULT_BRIDGE)}/bambu/control`, { method: 'POST', headers: { ...bambuHeaders(c), 'Content-Type': 'application/json' }, body: JSON.stringify({ action: act }) });
      await check(r, `Bambu ${act}`);
      return `Sent ${act.replace('_', ' ')}.`;
    }
  }
}

/** Preheat nozzle and bed temperatures (°C). */
export async function preheatPrinter(c: PrinterConnection, nozzle: number, bed: number): Promise<string> {
  return sendGcode(c, `M104 S${Math.round(nozzle)}\nM140 S${Math.round(bed)}`);
}

export interface DiscoveredPrinter {
  name: string;
  kind: PrinterKind;
  url: string;
  detail: string;
}

/** Scan local LAN subnets through the built-in local bridge for 3D printers. */
export async function discoverPrinters(bridge = DEFAULT_BRIDGE): Promise<{ subnets: string[]; elapsed_ms: number; printers: DiscoveredPrinter[] }> {
  const r = await fetch(`${base(bridge)}/printers/discover`, { cache: 'no-store' });
  const j = (await check(r, 'LAN discovery')) as { subnets?: string[]; elapsed_ms?: number; printers?: DiscoveredPrinter[] };
  return { subnets: j.subnets ?? [], elapsed_ms: j.elapsed_ms ?? 0, printers: j.printers ?? [] };
}
