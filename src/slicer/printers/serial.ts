// Direct USB Serial printer connection (Marlin / Klipper / RepRap) via browser Web Serial API.
import { create } from 'zustand';

interface SerialPortLike {
  open(opts: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface UsbPrinterState {
  supported: boolean;
  connected: boolean;
  baud: number;
  nozzle?: number;
  nozzleTarget?: number;
  bed?: number;
  bedTarget?: number;
  log: string[];
  streaming: { name: string; sent: number; total: number; paused: boolean } | null;
  error: string | null;
  setBaud: (baud: number) => void;
  clearLog: () => void;
}

export const useUsbPrinter = create<UsbPrinterState>()((set) => ({
  supported: typeof navigator !== 'undefined' && 'serial' in navigator,
  connected: false,
  baud: 115200,
  log: [],
  streaming: null,
  error: null,
  setBaud: (baud) => set({ baud }),
  clearLog: () => set({ log: [] }),
}));

let port: SerialPortLike | null = null;
let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
let waitOk: (() => void) | null = null;
let stopStream = false;

const pushLog = (line: string) =>
  useUsbPrinter.setState((s) => ({ log: [...s.log.slice(-149), line] }));

function parseTemps(line: string) {
  const t = /T:([\d.]+)\s*\/([\d.]+)/.exec(line);
  const b = /B:([\d.]+)\s*\/([\d.]+)/.exec(line);
  if (t || b) {
    useUsbPrinter.setState({
      ...(t ? { nozzle: Number(t[1]), nozzleTarget: Number(t[2]) } : {}),
      ...(b ? { bed: Number(b[1]), bedTarget: Number(b[2]) } : {}),
    });
  }
}

async function readLoop() {
  if (!port?.readable) return;
  reader = port.readable.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        parseTemps(line);
        pushLog(`< ${line}`);
        if (/^ok\b/i.test(line) && waitOk) {
          const fn = waitOk;
          waitOk = null;
          fn();
        }
      }
    }
  } catch {
    /* disconnected */
  } finally {
    try { reader?.releaseLock(); } catch { /* ignore */ }
    reader = null;
  }
}

export async function connectUsbPrinter(): Promise<void> {
  const nav = navigator as unknown as { serial?: { requestPort(): Promise<SerialPortLike> } };
  if (!nav.serial) {
    useUsbPrinter.setState({ error: 'Web Serial requires Chrome or Edge.' });
    return;
  }
  useUsbPrinter.setState({ error: null });
  try {
    const p = await nav.serial.requestPort();
    await p.open({ baudRate: useUsbPrinter.getState().baud });
    port = p;
    writer = p.writable ? p.writable.getWriter() : null;
    useUsbPrinter.setState({ connected: true });
    pushLog(`* Connected at ${useUsbPrinter.getState().baud} baud`);
    void readLoop();
    await sendUsbGcode('M105');
  } catch (e) {
    useUsbPrinter.setState({ error: e instanceof Error ? e.message : String(e) });
  }
}

export async function disconnectUsbPrinter(): Promise<void> {
  stopStream = true;
  try { await reader?.cancel(); } catch { /* ignore */ }
  try { writer?.releaseLock(); } catch { /* ignore */ }
  try { await port?.close(); } catch { /* ignore */ }
  port = null;
  writer = null;
  reader = null;
  waitOk = null;
  useUsbPrinter.setState({ connected: false, streaming: null });
  pushLog('* Disconnected');
}

export async function sendUsbGcode(gcode: string): Promise<void> {
  if (!writer) throw new Error('USB printer is not connected.');
  const enc = new TextEncoder();
  for (const raw of gcode.split('\n')) {
    const line = raw.replace(/;.*$/, '').trim();
    if (!line) continue;
    pushLog(`> ${line}`);
    await writer.write(enc.encode(`${line}\n`));
  }
}

export async function streamUsbGcode(name: string, gcode: string): Promise<void> {
  if (!writer) throw new Error('USB printer is not connected.');
  const lines = gcode
    .split(/\r?\n/)
    .map((l) => l.replace(/;.*$/, '').trim())
    .filter(Boolean);
  if (!lines.length) throw new Error('G-code file has no commands.');
  stopStream = false;
  useUsbPrinter.setState({ streaming: { name, sent: 0, total: lines.length, paused: false }, error: null });
  const enc = new TextEncoder();
  try {
    for (let i = 0; i < lines.length; i++) {
      if (stopStream) break;
      while (useUsbPrinter.getState().streaming?.paused && !stopStream) {
        await new Promise((r) => setTimeout(r, 150));
      }
      if (stopStream) break;
      const line = lines[i]!;
      const okPromise = new Promise<void>((resolve) => {
        waitOk = resolve;
        window.setTimeout(resolve, 15000);
      });
      await writer.write(enc.encode(`${line}\n`));
      await okPromise;
      if (i % 5 === 0 || i === lines.length - 1) {
        useUsbPrinter.setState((s) => (s.streaming ? { streaming: { ...s.streaming, sent: i + 1 } } : s));
      }
    }
    pushLog(stopStream ? `* Stopped ${name}` : `* Finished ${name}`);
  } catch (e) {
    useUsbPrinter.setState({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    useUsbPrinter.setState({ streaming: null });
  }
}

export function toggleUsbPause() {
  useUsbPrinter.setState((s) => (s.streaming ? { streaming: { ...s.streaming, paused: !s.streaming.paused } } : s));
}

export function stopUsbStream() {
  stopStream = true;
}
