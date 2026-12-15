// A GRBL (laser / CNC) controller on a USB serial port: status, jogging, homing, framing and streaming a program
// with GRBL's character-counting flow control. Works in Chromium (Web Serial) on this PC.
import { create } from 'zustand';

export interface GrblStatus { state: string; mpos: [number, number, number]; wpos: [number, number, number]; feed: number; spindle: number; ov: [number, number, number]; buffer: [number, number]; pins: string }
interface Stream { lines: string[]; sent: number; done: number; started: number; paused: boolean; name: string }
interface GrblState {
  connected: boolean;
  port: string;
  status: GrblStatus | null;
  log: string[];
  stream: Stream | null;
  error: string | null;
  alarm: string | null;
  version: string;
}
export const useGrbl = create<GrblState>()(() => ({ connected: false, port: '', status: null, log: [], stream: null, error: null, alarm: null, version: '' }));

const RX = 127; // GRBL's receive buffer, one byte kept free
type SerialPortLike = { open(o: { baudRate: number }): Promise<void>; close(): Promise<void>; readable: ReadableStream<Uint8Array> | null; writable: WritableStream<Uint8Array> | null; getInfo?: () => { usbVendorId?: number; usbProductId?: number } };

/** The wire to the controller. A fake one stands in for tests. */
export interface Link { write(data: string | Uint8Array): Promise<void>; close(): Promise<void> }
let link: Link | null = null;
let pending: number[] = []; // bytes of every line sent and not yet answered
let poll = 0;
let rxText = '';
const enc = new TextEncoder();

export const serialSupported = () => typeof navigator !== 'undefined' && 'serial' in navigator;
const note = (s: string) => useGrbl.setState((x) => ({ log: [...x.log.slice(-400), s] }));

/** Parses one line from the controller. */
export function onLine(line: string) {
  const l = line.trim();
  if (!l) return;
  if (l.startsWith('<')) { const st = parseStatus(l); if (st) useGrbl.setState({ status: { ...useGrbl.getState().status, ...st } as GrblStatus }); return; }
  if (l === 'ok' || l.startsWith('error')) {
    pending.shift();
    const s = useGrbl.getState().stream;
    if (s) {
      if (l.startsWith('error')) note(`${l} (line ${s.done + 1}: ${s.lines[s.done]})`);
      useGrbl.setState({ stream: { ...s, done: s.done + 1 } });
      pump();
    } else if (l.startsWith('error')) note(l);
    return;
  }
  if (l.startsWith('ALARM')) { useGrbl.setState({ alarm: l }); stopStream('The controller stopped with an alarm.'); }
  if (/^Grbl|^GrblHAL/i.test(l)) { useGrbl.setState({ version: l }); pending = []; }
  note(l);
}

export function parseStatus(l: string): Partial<GrblStatus> | null {
  const m = /^<([^|>]+)\|?(.*)>$/.exec(l);
  if (!m) return null;
  const out: Partial<GrblStatus> = { state: m[1]! };
  for (const part of m[2]!.split('|')) {
    const [k, v = ''] = part.split(':');
    const n = v.split(',').map(Number);
    if (k === 'MPos') out.mpos = [n[0]!, n[1]!, n[2] ?? 0];
    else if (k === 'WPos') out.wpos = [n[0]!, n[1]!, n[2] ?? 0];
    else if (k === 'FS' || k === 'F') { out.feed = n[0]!; out.spindle = n[1] ?? 0; }
    else if (k === 'Ov') out.ov = [n[0]!, n[1]!, n[2]!];
    else if (k === 'Bf') out.buffer = [n[0]!, n[1]!];
    else if (k === 'Pn') out.pins = v;
    else if (k === 'WCO') { const st = useGrbl.getState().status; const mp = out.mpos ?? st?.mpos; if (mp) out.wpos = [mp[0] - n[0]!, mp[1] - n[1]!, mp[2] - (n[2] ?? 0)]; }
  }
  if (out.mpos && !out.wpos) { const st = useGrbl.getState().status; out.wpos = st?.wpos ?? out.mpos; }
  return out;
}

export function received(chunk: string) {
  rxText += chunk;
  let i;
  while ((i = rxText.search(/\r?\n/)) >= 0) { const line = rxText.slice(0, i); rxText = rxText.slice(i + (rxText[i] === '\r' ? 2 : 1)); onLine(line); }
}

export async function useLink(l: Link, name: string) {
  link = l; pending = []; rxText = '';
  useGrbl.setState({ connected: true, port: name, error: null, alarm: null, log: [] });
  window.clearInterval(poll);
  poll = window.setInterval(() => { void link?.write('?'); }, 250);
  await link.write('\r\n\r\n');
  await link.write(new Uint8Array([0x18]));
}

/** Asks the person for the port (the browser shows the list), then talks at 115200 baud. */
export async function connect(baud = 115200) {
  if (!serialSupported()) throw new Error('This window cannot use USB serial ports. Use Microsoft Edge or Chrome on a computer.');
  const serial = (navigator as unknown as { serial: { requestPort(): Promise<SerialPortLike> } }).serial;
  const port = await serial.requestPort();
  await port.open({ baudRate: baud });
  const writer = port.writable!.getWriter();
  const reader = port.readable!.getReader();
  const dec = new TextDecoder();
  let alive = true;
  void (async () => {
    try { for (;;) { const { value, done } = await reader.read(); if (done || !alive) break; if (value) received(dec.decode(value, { stream: true })); } }
    catch (e) { if (alive) useGrbl.setState({ error: `The connection was lost: ${e instanceof Error ? e.message : String(e)}` }); }
    finally { if (alive) void disconnect(); }
  })();
  const info = port.getInfo?.() ?? {};
  await useLink({
    write: (d) => writer.write(typeof d === 'string' ? enc.encode(d) : d),
    close: async () => { alive = false; try { await reader.cancel(); } catch { /* gone */ } reader.releaseLock(); writer.releaseLock(); await port.close().catch(() => undefined); },
  }, info.usbVendorId ? `USB ${info.usbVendorId.toString(16)}:${(info.usbProductId ?? 0).toString(16)}` : 'Serial port');
}

export async function disconnect() {
  window.clearInterval(poll);
  const l = link;
  link = null;
  useGrbl.setState({ connected: false, stream: null });
  await l?.close().catch(() => undefined);
}

const need = () => { if (!link) throw new Error('Connect to the machine first.'); return link; };
/** One command, answered before the next (not while a program runs). */
export async function send(cmd: string) {
  if (useGrbl.getState().stream) throw new Error('Wait until the program has finished.');
  const c = cmd.trim();
  if (!c) return;
  const n = c.length + 1;
  pending.push(n);
  note(`> ${c}`);
  await need().write(`${c}\n`);
}
/** Real-time keys: they act at once, even while a program runs. */
export const realtime = (b: number | string) => need().write(typeof b === 'string' ? b : new Uint8Array([b]));
export const pause = () => { const s = useGrbl.getState().stream; if (s) useGrbl.setState({ stream: { ...s, paused: true } }); return realtime('!'); };
export const resume = () => { const s = useGrbl.getState().stream; if (s) useGrbl.setState({ stream: { ...s, paused: false } }); return realtime('~'); };
export const unlock = () => send('$X');
export const home = () => send('$H');
/** Selects the active work coordinate system: p 1..6 → G54..G59. */
export const setWork = (p: number) => send(`G${53 + Math.min(6, Math.max(1, Math.round(p)))}`);
/** Sets the given axes to those values in work system p (1..6 → G54..G59), i.e. "zero here". */
export const zeroHere = (axes = 'X0 Y0 Z0', p = 1) => send(`G10 L20 P${Math.min(6, Math.max(1, Math.round(p)))} ${axes}`);
/** Moves by a distance; Jog keys can be stopped with jogCancel. */
export const jog = (dx: number, dy: number, dz: number, feed: number) => send(`$J=G91 G21 ${dx ? `X${dx} ` : ''}${dy ? `Y${dy} ` : ''}${dz ? `Z${dz} ` : ''}F${Math.round(feed)}`);
/** Jogs the 4th (A) axis by a number of degrees. Needs a 4-axis controller (e.g. grblHAL). */
export const jogA = (da: number, feed: number) => send(`$J=G91 G21 A${da} F${Math.round(feed)}`);
export const jogCancel = () => realtime(0x85);
/** Spindle on at an rpm (M3) / off (M5). A relay or PWM speed line must be wired for these to do anything. */
export const spindleOn = (rpm: number) => send(`M3 S${Math.round(rpm)}`);
export const spindleOff = () => send('M5');
/** Overrides: feed and laser / spindle power to 100 %, +10 %, -10 %. */
export const OV = { feed100: 0x90, feedUp: 0x91, feedDown: 0x92, power100: 0x99, powerUp: 0x9a, powerDown: 0x9b } as const;

/** Stops at once (soft reset); the machine then needs $X. */
export function stopStream(why?: string) {
  if (link) void realtime(0x18);
  pending = [];
  if (why) useGrbl.setState({ error: why });
  useGrbl.setState({ stream: null });
}

/** Sends as many lines as fit in the controller's buffer. */
function pump() {
  const s = useGrbl.getState().stream;
  if (!s || !link) return;
  let used = pending.reduce((a, b) => a + b, 0), sent = s.sent;
  const out: string[] = [];
  while (sent < s.lines.length) {
    const line = s.lines[sent]!, n = line.length + 1;
    if (n > RX) { useGrbl.setState({ error: `Line ${sent + 1} is longer than the controller can take.` }); stopStream(); return; }
    if (used + n > RX) break;
    used += n; pending.push(n); out.push(line); sent++;
  }
  if (out.length) { void link.write(out.join('\n') + '\n'); useGrbl.setState({ stream: { ...s, sent } }); }
  if (s.done >= s.lines.length) { note(`Finished ${s.name} in ${Math.round((performance.now() - s.started) / 1000)} s.`); useGrbl.setState({ stream: null }); }
}

/** Plain lines of a program: no comments, no blank lines, upper case. */
export function cleanProgram(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase()).filter((l) => l && l !== '%' && !/^O\d+/.test(l));
}

export function startStream(text: string, name = 'program') {
  need();
  if (useGrbl.getState().stream) throw new Error('A program is running.');
  const st = useGrbl.getState().status?.state ?? '';
  if (/Alarm/i.test(st)) throw new Error('The machine is in alarm: home it or unlock it ($X) first.');
  const lines = cleanProgram(text);
  if (!lines.length) throw new Error('The program is empty.');
  pending = [];
  useGrbl.setState({ stream: { lines, sent: 0, done: 0, started: performance.now(), paused: false, name }, error: null, alarm: null });
  pump();
}

/** Corners of a program in work coordinates (for framing). */
export function bounds(text: string): { x0: number; y0: number; x1: number; y1: number } | null {
  let x = 0, y = 0, abs = true, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, cut = false;
  for (const l of cleanProgram(text)) {
    if (/G91(?!\.)/.test(l)) abs = false; if (/G90(?!\.)/.test(l)) abs = true;
    const g = /G0*([0-3])(?!\d)/.exec(l); if (g) cut = g[1] !== '0';
    const mx = /X(-?[\d.]+)/.exec(l), my = /Y(-?[\d.]+)/.exec(l);
    if ((mx || my) && cut) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (mx) x = abs ? +mx[1]! : x + +mx[1]!;
    if (my) y = abs ? +my[1]! : y + +my[1]!;
    if ((mx || my) && cut) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}
/** Traces the outline of the job, laser at a glow (S1) or off, so the person sees where it will cut. */
export function frameProgram(b: { x0: number; y0: number; x1: number; y1: number }, feed: number, laser: boolean): string {
  const on = laser ? 'M4 S1' : 'M5';
  return ['G90 G21', `G0 X${b.x0.toFixed(3)} Y${b.y0.toFixed(3)}`, on, `G1 X${b.x1.toFixed(3)} F${Math.round(feed)}`, `G1 Y${b.y1.toFixed(3)}`, `G1 X${b.x0.toFixed(3)}`, `G1 Y${b.y0.toFixed(3)}`, 'M5 S0'].join('\n');
}
