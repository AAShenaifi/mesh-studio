// Dedicated Printers & Device Hub: unified fleet dashboard for BCN3D W50, Klipper/Moonraker,
// Bambu Lab (LAN), OctoPrint, PrusaLink, Duet/RRF, and direct USB Serial printers.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, SwitchInput } from '../ui/primitives';
import { Ico } from '../ui/Ico';
import { useSlicerStore } from '../slicer/store';
import { useAppStore } from '../store/useAppStore';
import { buildGcode3mf, deductSpools, finalGcode } from '../slicer/exportGcode';
import { useW50, describe as describeW50 } from '../w50/StatusBar';
import {
  controlPrinter,
  DEFAULT_BRIDGE,
  discoverPrinters,
  KIND_LABEL,
  newConnection,
  preheatPrinter,
  sendFile,
  sendGcode,
  testConnection,
  useConnections,
  type ControlAction,
  type DiscoveredPrinter,
  type PrinterConnection,
  type PrinterKind,
} from '../slicer/printers/connections';
import { cameraOf, fetchStatus, mjpeg, snapshot, type PrinterStatus } from '../slicer/printers/monitor';
import {
  connectUsbPrinter,
  disconnectUsbPrinter,
  sendUsbGcode,
  stopUsbStream,
  streamUsbGcode,
  toggleUsbPause,
  useUsbPrinter,
} from '../slicer/printers/serial';

const inp = 'w-full rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[12.5px] text-ink outline-none focus:border-accent-hi';
const fmtLeft = (s?: number) => (s === undefined ? '' : s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m left` : `${Math.max(0, Math.round(s / 60))}m left`);
const fmtTemp = (a?: number, b?: number) => (a === undefined ? '–' : `${Math.round(a)}°${b ? ` / ${Math.round(b)}°` : ''}`);

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-0.5 text-[11.5px] font-semibold text-muted">
      {label}
      {children}
      {hint && <span className="text-[10.5px] font-normal text-faint">{hint}</span>}
    </label>
  );
}

function AddEditForm({ initial, onDone }: { initial: PrinterConnection; onDone: () => void }) {
  const [x, setX] = useState<PrinterConnection>(initial);
  const save = useConnections((s) => s.save);
  const set = <K extends keyof PrinterConnection>(k: K) => (v: PrinterConnection[K]) => setX((p) => ({ ...p, [k]: v }));
  return (
    <div className="rounded-xl border border-accent/60 bg-surface p-4 shadow-lg" data-testid="printer-form">
      <div className="mb-3 flex items-center justify-between">
        <b className="text-sm text-ink">{initial.name ? `Configure ${initial.name}` : 'Add Network Printer'}</b>
        <button type="button" className="text-muted hover:text-ink" onClick={onDone} aria-label="Close form"><Ico name="close" size={16} /></button>
      </div>
      <div className="grid grid-cols-3 gap-3 max-lg:grid-cols-2 max-sm:grid-cols-1">
        <Field label="Printer Name"><input className={inp} value={x.name} onChange={(e) => set('name')(e.target.value)} data-testid="pf-name" /></Field>
        <Field label="Protocol">
          <select
            className={inp}
            value={x.kind}
            data-testid="pf-kind"
            onChange={(e) => {
              const k = e.target.value as PrinterKind;
              setX((p) => ({
                ...p,
                kind: k,
                viaBridge: k === 'bambu' ? true : p.viaBridge,
                url: p.url || (k === 'moonraker' ? 'http://192.168.1.50:7125' : k === 'bambu' ? '192.168.1.50' : 'http://192.168.1.50'),
              }));
            }}
          >
            {(Object.keys(KIND_LABEL) as PrinterKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </Field>
        <Field label={x.kind === 'bambu' ? 'Printer IP' : 'Address / URL'} hint={x.kind === 'moonraker' ? 'e.g. http://192.168.1.40:7125' : x.kind === 'bambu' ? 'Printer screen › Settings › Network' : 'e.g. http://192.168.1.40'}>
          <input className={inp} value={x.url} onChange={(e) => set('url')(e.target.value)} data-testid="pf-url" />
        </Field>
        {x.kind !== 'bambu' && (
          <Field label="API Key (optional)" hint="OctoPrint / PrusaLink / Moonraker key if required">
            <input className={inp} value={x.apiKey ?? ''} onChange={(e) => set('apiKey')(e.target.value)} />
          </Field>
        )}
        {x.kind === 'prusalink' && (
          <>
            <Field label="Digest User"><input className={inp} value={x.user ?? ''} onChange={(e) => set('user')(e.target.value)} /></Field>
            <Field label="Digest Password"><input type="password" className={inp} value={x.password ?? ''} onChange={(e) => set('password')(e.target.value)} /></Field>
          </>
        )}
        {x.kind === 'bambu' && (
          <>
            <Field label="Serial Number"><input className={inp} value={x.serial ?? ''} onChange={(e) => set('serial')(e.target.value)} data-testid="pf-serial" /></Field>
            <Field label="LAN Access Code" hint="Printer › Settings › WLAN › LAN Only"><input className={inp} value={x.accessCode ?? ''} onChange={(e) => set('accessCode')(e.target.value)} data-testid="pf-code" /></Field>
          </>
        )}
        <Field label="Camera URL (optional)" hint="MJPEG stream or snapshot URL (blank = auto)">
          <input className={inp} value={x.camera ?? ''} onChange={(e) => set('camera')(e.target.value)} placeholder="http://192.168.1.40/webcam/?action=snapshot" />
        </Field>
        <Field label="Local Bridge URL" hint="Built into Mesh Studio on port 8765">
          <input className={inp} value={x.bridge || DEFAULT_BRIDGE} onChange={(e) => set('bridge')(e.target.value)} />
        </Field>
        <label className="flex items-center justify-between gap-2 self-end rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[12px]">
          <span>Use built-in local bridge</span>
          <SwitchInput checked={x.kind === 'bambu' || x.viaBridge} onChange={(v) => set('viaBridge')(v)} label="Use built-in local bridge" />
        </label>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
        <Button variant="primary" data-testid="pf-save" onClick={() => { save(x); onDone(); }}>Save printer</Button>
      </div>
    </div>
  );
}

function CameraBox({ c }: { c: PrinterConnection }) {
  const [img, setImg] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    let timer = 0;
    const show = (b: Blob) => {
      const u = URL.createObjectURL(b);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = u;
      setImg(u);
    };
    void (async () => {
      try {
        const cam = await cameraOf(c);
        if (ctl.signal.aborted) return;
        if (cam.note && !cam.snapshot && !cam.stream) { setNote(cam.note); return; }
        if (cam.stream && !cam.snapshot) { await mjpeg(c, cam.stream, show, ctl.signal); return; }
        const poll = async () => {
          try {
            show(await snapshot(c, cam.snapshot!, ctl.signal));
            setNote(null);
          } catch (e) {
            if (!ctl.signal.aborted) setNote(e instanceof Error ? e.message : String(e));
          }
          if (!ctl.signal.aborted) timer = window.setTimeout(() => void poll(), 1200);
        };
        await poll();
      } catch (e) {
        if (!ctl.signal.aborted) setNote(`Camera: ${e instanceof Error ? e.message : String(e)}`);
      }
    })();
    return () => {
      ctl.abort();
      window.clearTimeout(timer);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, [c]);
  return (
    <div className="grid min-h-[140px] place-items-center overflow-hidden rounded-lg border border-line bg-black">
      {img ? <img src={img} alt={`${c.name} camera`} className="max-h-[220px] w-full object-contain" /> : <span className="p-3 text-center text-[11.5px] text-faint">{note ?? 'Connecting camera…'}</span>}
    </div>
  );
}

function NetworkPrinterCard({ c, livePoll, onEdit }: { c: PrinterConnection; livePoll: boolean; onEdit: () => void }) {
  const sliceResult = useSlicerStore((s) => s.result);
  const remove = useConnections((s) => s.remove);
  const isPrimary = useConnections((s) => s.primaryId === c.id);
  const setPrimary = useConnections((s) => s.setPrimary);
  const [st, setSt] = useState<PrinterStatus | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [showCam, setShowCam] = useState(false);
  const [showConsole, setShowConsole] = useState(false);
  const [amsSlot, setAmsSlot] = useState<number | null>(null);
  const [cmd, setCmd] = useState('');
  const [consoleLog, setConsoleLog] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!livePoll) return;
    let alive = true;
    const tick = async () => {
      try {
        const s = await fetchStatus(c);
        if (alive) setSt(s);
      } catch {
        if (alive) setSt(null);
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 4000);
    return () => { alive = false; window.clearInterval(id); };
  }, [c, livePoll]);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      const text = await fn();
      setMsg({ ok: true, text });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const printCurrentSlice = (start: boolean) =>
    run(async () => {
      if (!sliceResult) throw new Error('Slice a plate in the Slice tab first.');
      const bambu = c.kind === 'bambu';
      const blob = bambu ? await buildGcode3mf(sliceResult) : new Blob([finalGcode(sliceResult)], { type: 'text/x.gcode' });
      const name = `${sliceResult.fileName}${bambu ? '.gcode.3mf' : '.gcode'}`;
      const res = await sendFile(c, name, blob, start, bambu && amsSlot !== null ? { useAms: true, amsMapping: [amsSlot] } : undefined);
      deductSpools(sliceResult, `sent to ${c.name}`);
      return res;
    });

  const uploadLocalFile = (f: File) =>
    run(async () => sendFile(c, f.name, f, true));

  const doCtrl = (a: ControlAction) => run(() => controlPrinter(c, a));

  const sendConsole = async () => {
    const line = cmd.trim();
    if (!line) return;
    setCmd('');
    setConsoleLog((l) => [...l.slice(-39), `> ${line}`]);
    try {
      const res = await sendGcode(c, line);
      setConsoleLog((l) => [...l.slice(-39), `< ${res}`]);
    } catch (e) {
      setConsoleLog((l) => [...l.slice(-39), `! ${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  const printing = st && /print|run|prepare/i.test(st.state);
  const paused = st && /pause/i.test(st.state);
  const pct = Math.round((st?.progress ?? 0) * 100);

  return (
    <article className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-3.5 shadow-sm" data-testid="printer-card">
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${printing ? 'bg-accent-hi' : paused ? 'bg-warn' : st ? 'bg-[#30a46c]' : 'bg-faint'}`} />
            <b className="truncate text-[14px] text-ink">{c.name}</b>
            <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10.5px] font-bold text-muted">{KIND_LABEL[c.kind].split(' (')[0]}</span>
            {isPrimary && <span className="rounded bg-accent/25 px-1.5 py-0.5 text-[10.5px] font-bold text-accent-hi" data-testid="printer-primary-badge">Primary</span>}
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-faint">{c.url}{c.viaBridge || c.kind === 'bambu' ? ' · bridged' : ''}</div>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button variant="ghost" className="!min-h-7 !px-2 text-[11.5px]" onClick={() => setPrimary(isPrimary ? null : c.id)} data-testid="printer-primary-btn" title={isPrimary ? 'Show the W50 first again' : 'Show this printer first and in the bar under the toolbar'}>{isPrimary ? 'Unset primary' : 'Make primary'}</Button>
          <Button variant="ghost" className="!min-h-7 !px-2 text-[11.5px]" disabled={busy} onClick={() => void run(() => testConnection(c))}>Test</Button>
          <Button variant="ghost" className="!min-h-7 !px-2 text-[11.5px]" onClick={onEdit}>Edit</Button>
          <Button variant="ghost" className="!min-h-7 !px-2 text-[11.5px] text-err" onClick={() => remove(c.id)}>Remove</Button>
        </div>
      </header>

      <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-surface-2 p-2 text-center text-[11.5px]">
        <div><div className="text-faint">State</div><b className="text-ink">{st?.state ?? 'Idle / offline'}</b></div>
        <div><div className="text-faint">Nozzle</div><b className="font-mono text-ink">{fmtTemp(st?.nozzle, st?.nozzleTarget)}</b></div>
        <div><div className="text-faint">Bed</div><b className="font-mono text-ink">{fmtTemp(st?.bed, st?.bedTarget)}</b></div>
      </div>

      {st && (printing || paused || pct > 0) && (
        <div className="flex flex-col gap-1 text-[11.5px]">
          <div className="flex justify-between text-muted">
            <span className="truncate">{st.file ?? 'Active job'}</span>
            <span className="shrink-0 font-mono">{pct}% {st.layer ? `· L${st.layer}${st.layers ? `/${st.layers}` : ''}` : ''} {fmtLeft(st.remaining)}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full bg-accent-hi transition-[width]" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}

      {c.kind === 'bambu' && st?.ams && st.ams.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-surface-2 px-2 py-1.5 text-[11px]" data-testid="bambu-ams-trays">
          <span className="font-bold text-faint">AMS</span>
          {st.ams.map((t) => {
            const active = amsSlot === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setAmsSlot(active ? null : t.id)}
                title={`Slot ${t.id + 1}: ${t.type}${t.remain != null && t.remain >= 0 ? ` (${t.remain}%)` : ''} — click to print from this slot`}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono transition-colors ${active ? 'border-accent bg-accent/20 text-ink' : 'border-line bg-surface text-muted hover:text-ink'}`}
              >
                <span className="inline-block h-2.5 w-2.5 rounded-full border border-white/25" style={{ background: t.color }} />
                <span>#{t.id + 1} {t.type}</span>
              </button>
            );
          })}
        </div>
      )}

      {showCam && <CameraBox c={c} />}

      <div className="flex flex-wrap gap-1.5">
        <Button variant="primary" className="!min-h-7 !px-2.5 text-[11.5px]" disabled={busy || !sliceResult} onClick={() => void printCurrentSlice(true)} title={sliceResult ? `Upload & print ${sliceResult.fileName}` : 'Slice a model first'}>
          Print slice
        </Button>
        <Button className="!min-h-7 !px-2 text-[11.5px]" disabled={busy || !sliceResult} onClick={() => void printCurrentSlice(false)}>Upload only</Button>
        <Button className="!min-h-7 !px-2 text-[11.5px]" disabled={busy} onClick={() => fileRef.current?.click()}>Send file…</Button>
        <input ref={fileRef} type="file" accept=".gcode,.gco,.g,.3mf" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadLocalFile(f); }} />
        <Button variant={showCam ? 'primary' : 'ghost'} className="!min-h-7 !px-2 text-[11.5px]" onClick={() => setShowCam((v) => !v)}>Camera</Button>
        {c.kind !== 'prusalink' && <Button variant={showConsole ? 'primary' : 'ghost'} className="!min-h-7 !px-2 text-[11.5px]" onClick={() => setShowConsole((v) => !v)}>Console</Button>}
      </div>

      <div className="flex flex-wrap items-center gap-1 border-t border-line pt-2 text-[11px]">
        <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={busy} onClick={() => void doCtrl('pause')}>Pause</Button>
        <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={busy} onClick={() => void doCtrl('resume')}>Resume</Button>
        <Button variant="ghost" className="!min-h-6 !px-2 text-[11px] text-err" disabled={busy} onClick={() => void doCtrl('cancel')}>Stop</Button>
        {c.kind !== 'prusalink' && (
          <>
            <span className="mx-0.5 h-4 w-px bg-line" />
            <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={busy} onClick={() => void doCtrl('home')}>Home</Button>
            <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={busy} onClick={() => void run(() => preheatPrinter(c, 205, 60))}>PLA 205/60</Button>
            <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={busy} onClick={() => void run(() => preheatPrinter(c, 240, 80))}>PETG 240/80</Button>
            <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={busy} onClick={() => void doCtrl('cooldown')}>Cool</Button>
            {c.kind === 'bambu' && (
              <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={busy} onClick={() => void doCtrl(st?.chamberLight ? 'light_off' : 'light_on')} data-testid="bambu-light-btn">
                {st?.chamberLight ? 'Light off' : 'Light on'}
              </Button>
            )}
          </>
        )}
      </div>

      {showConsole && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-page p-2">
          <div className="max-h-28 overflow-y-auto font-mono text-[11px] text-muted">
            {consoleLog.length ? consoleLog.map((l, i) => <div key={i}>{l}</div>) : <span className="text-faint">Type a G-code command (e.g. G28, M105, M114)…</span>}
          </div>
          <div className="flex gap-1">
            <input className={`${inp} font-mono text-[11.5px]`} value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void sendConsole()} placeholder="G28 / M105 / M114…" />
            <Button className="!min-h-7 !px-2.5 text-xs" onClick={() => void sendConsole()}>Send</Button>
          </div>
        </div>
      )}

      {msg && <div className={`text-[11.5px] font-semibold ${msg.ok ? 'text-[#80ed99]' : 'text-err'}`}>{msg.text}</div>}
    </article>
  );
}

function P2SPanelCard() {
  // The Bambu P2S control panel: build plate clear, errors and failed prints, live camera, controls,
  // AMS and recent prints. It is the same /p2s page the iPhone app shows, served by this app's own server.
  return (
    <article className="col-span-2 flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-sm max-xl:col-span-1" data-testid="printer-card-p2s">
      <header className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <b className="text-[14px] text-ink">Bambu Lab P2S</b>
          <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10.5px] font-bold text-muted">LAN · plate, errors, camera</span>
        </div>
      </header>
      <iframe title="Bambu P2S control panel" src="/p2s?app=studio" className="h-[880px] w-full border-0 bg-[#0f0b15]" />
    </article>
  );
}

function W50Card() {
  const { st } = useW50();
  const d = describeW50(st);
  return (
    <article className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-3.5 shadow-sm" data-testid="printer-card-w50">
      <header className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />
            <b className="text-[14px] text-ink">BCN3D Epsilon W50</b>
            <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10.5px] font-bold text-muted">Direct Ethernet / LAN</span>
          </div>
          <div className="mt-0.5 text-[11.5px] text-muted">{d.text}</div>
        </div>
        <div className="flex gap-1">
          <Button variant="ghost" className="!min-h-7 !px-2 text-[11.5px]" onClick={() => window.dispatchEvent(new Event('w50:setup'))}>Setup</Button>
          <Button variant="primary" className="!min-h-7 !px-2.5 text-[11.5px]" onClick={() => window.dispatchEvent(new Event('w50:show'))}>Open W50</Button>
        </div>
      </header>
      <div className="grid grid-cols-4 gap-1.5 rounded-lg bg-surface-2 p-2 text-center text-[11.5px]">
        <div><div className="text-faint">Left</div><b className="font-mono">{st?.temps ? `${st.temps.T0.toFixed(0)}°` : '–'}</b></div>
        <div><div className="text-faint">Right</div><b className="font-mono">{st?.temps ? `${st.temps.T1.toFixed(0)}°` : '–'}</b></div>
        <div><div className="text-faint">Bed</div><b className="font-mono">{st?.temps ? `${st.temps.B.toFixed(0)}°` : '–'}</b></div>
        <div><div className="text-faint">Chamber</div><b className="font-mono">{st?.temps ? `${st.temps.C.toFixed(0)}°` : '–'}</b></div>
      </div>
      <p className="m-0 text-[11.5px] text-faint">Built-in safety checker, dual-extruder mirror/duplication modes, webcam sharing, and optional Tailscale remote monitoring.</p>
    </article>
  );
}

function UsbSerialCard() {
  const usb = useUsbPrinter();
  const sliceResult = useSlicerStore((s) => s.result);
  const [cmd, setCmd] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const send = () => {
    const t = cmd.trim();
    if (!t) return;
    setCmd('');
    void sendUsbGcode(t).catch((e) => useUsbPrinter.setState({ error: String(e?.message ?? e) }));
  };
  return (
    <article className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-3.5 shadow-sm" data-testid="printer-card-usb">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${usb.connected ? 'bg-[#30a46c]' : 'bg-faint'}`} />
          <b className="text-[14px] text-ink">USB Direct Printer (Serial)</b>
          <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10.5px] font-bold text-muted">Marlin / Klipper / RepRap</span>
        </div>
        <div className="flex items-center gap-1.5">
          <select aria-label="Baud rate" className="rounded-md border border-line bg-surface-2 px-1.5 py-1 text-[11.5px]" value={usb.baud} disabled={usb.connected} onChange={(e) => usb.setBaud(Number(e.target.value))}>
            {[115200, 250000, 57600, 500000].map((b) => <option key={b} value={b}>{b} baud</option>)}
          </select>
          {usb.connected ? (
            <Button variant="ghost" className="!min-h-7 !px-2.5 text-xs text-err" onClick={() => void disconnectUsbPrinter()}>Disconnect</Button>
          ) : (
            <Button variant="primary" className="!min-h-7 !px-2.5 text-xs" disabled={!usb.supported} onClick={() => void connectUsbPrinter()} data-testid="usb-connect">Connect USB…</Button>
          )}
        </div>
      </header>
      {!usb.supported && <p className="m-0 text-[11.5px] text-warn">Direct USB Serial requires Chrome or Edge.</p>}
      <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-surface-2 p-2 text-center text-[11.5px]">
        <div><div className="text-faint">Nozzle</div><b className="font-mono">{fmtTemp(usb.nozzle, usb.nozzleTarget)}</b></div>
        <div><div className="text-faint">Bed</div><b className="font-mono">{fmtTemp(usb.bed, usb.bedTarget)}</b></div>
      </div>
      {usb.streaming && (
        <div className="flex flex-col gap-1 text-[11.5px]">
          <div className="flex items-center justify-between">
            <span className="truncate font-semibold">{usb.streaming.name}</span>
            <span className="font-mono">{usb.streaming.sent} / {usb.streaming.total} lines</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full bg-accent-hi" style={{ width: `${Math.round((usb.streaming.sent / Math.max(1, usb.streaming.total)) * 100)}%` }} />
          </div>
          <div className="flex gap-1.5">
            <Button className="!min-h-6 !px-2 text-[11px]" onClick={toggleUsbPause}>{usb.streaming.paused ? 'Resume' : 'Pause'}</Button>
            <Button variant="ghost" className="!min-h-6 !px-2 text-[11px] text-err" onClick={stopUsbStream}>Stop print</Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button variant="primary" className="!min-h-7 !px-2.5 text-[11.5px]" disabled={!usb.connected || !sliceResult || !!usb.streaming} onClick={() => sliceResult && void streamUsbGcode(`${sliceResult.fileName}.gcode`, finalGcode(sliceResult))}>Print slice over USB</Button>
        <Button className="!min-h-7 !px-2 text-[11.5px]" disabled={!usb.connected || !!usb.streaming} onClick={() => fileRef.current?.click()}>Stream .gcode…</Button>
        <input ref={fileRef} type="file" accept=".gcode,.gco,.g" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void streamUsbGcode(f.name, await f.text()); }} />
        <Button variant="ghost" className="!min-h-7 !px-2 text-[11px]" disabled={!usb.connected} onClick={() => void sendUsbGcode('G28')}>Home</Button>
        <Button variant="ghost" className="!min-h-7 !px-2 text-[11px]" disabled={!usb.connected} onClick={() => void sendUsbGcode('M105')}>Temps</Button>
        <Button variant="ghost" className="!min-h-7 !px-2 text-[11px]" disabled={!usb.connected} onClick={() => void sendUsbGcode('M104 S205\nM140 S60')}>PLA</Button>
        <Button variant="ghost" className="!min-h-7 !px-2 text-[11px]" disabled={!usb.connected} onClick={() => void sendUsbGcode('M104 S0\nM140 S0\nM84')}>Cool / Off</Button>
      </div>
      <div className="flex flex-col gap-1 rounded-lg border border-line bg-page p-2">
        <div className="max-h-24 overflow-y-auto font-mono text-[11px] text-muted">
          {usb.log.length ? usb.log.map((l, i) => <div key={i}>{l}</div>) : <span className="text-faint">Connect a USB cable to stream G-code directly to any Marlin, Klipper, or RepRap printer.</span>}
        </div>
        <div className="flex gap-1">
          <input className={`${inp} font-mono text-[11.5px]`} disabled={!usb.connected} value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} placeholder="Send G-code over USB…" />
          <Button className="!min-h-7 !px-2.5 text-xs" disabled={!usb.connected} onClick={send}>Send</Button>
        </div>
      </div>
      {usb.error && <div className="text-[11.5px] font-semibold text-err">{usb.error}</div>}
    </article>
  );
}

interface RemoteStatus {
  ok?: boolean;
  state?: string;
  file?: string;
  progress?: number;
  remaining?: number;
  camera?: boolean;
  temps?: { T0: number; T1: number; B: number; C: number };
}

function RemoteCameraCard() {
  const [url, setUrl] = useState(() => {
    try { return localStorage.getItem('mesh-studio:remote-cam-url') ?? ''; } catch { return ''; }
  });
  const [code, setCode] = useState('');
  const [connectedUrl, setConnectedUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [st, setSt] = useState<RemoteStatus | null>(null);
  const [img, setImg] = useState<string | null>(null);
  const [camNote, setCamNote] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const urlRef = useRef<string | null>(null);

  const connect = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`${DEFAULT_BRIDGE}/remote/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim(), code: code.trim() }),
      });
      const j = (await r.json()) as { ok?: boolean; url?: string; error?: string };
      if (!r.ok || !j.ok || !j.url) throw new Error(j.error || `HTTP ${r.status}`);
      try { localStorage.setItem('mesh-studio:remote-cam-url', j.url); } catch { /* ignore */ }
      setUrl(j.url);
      setConnectedUrl(j.url);
      setMsg({ ok: true, text: `Connected to ${j.url}` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!connectedUrl) return;
    let alive = true;
    const enc = encodeURIComponent(connectedUrl);
    const pollStatus = async () => {
      try {
        const r = await fetch(`${DEFAULT_BRIDGE}/remote/status?url=${enc}`, { cache: 'no-store' });
        if (r.status === 401) {
          if (alive) { setConnectedUrl(null); setMsg({ ok: false, text: 'Session expired — enter the access code and connect again.' }); }
          return;
        }
        if (r.ok && alive) setSt((await r.json()) as RemoteStatus);
      } catch { /* retry next tick */ }
    };
    const pollCam = async () => {
      try {
        const r = await fetch(`${DEFAULT_BRIDGE}/remote/camera?url=${enc}`, { cache: 'no-store' });
        if (!alive) return;
        if (r.status === 404) {
          const j = (await r.json().catch(() => ({}))) as { error?: string };
          setCamNote(j.error || "Click 'Share the camera' on the other PC (Printer setup → Online).");
          return;
        }
        if (!r.ok) {
          setCamNote(`Camera HTTP ${r.status}`);
          return;
        }
        const blob = await r.blob();
        if (!alive || !blob.size) return;
        const next = URL.createObjectURL(blob);
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = next;
        setImg(next);
        setCamNote(null);
      } catch (e) {
        if (alive) setCamNote(e instanceof Error ? e.message : String(e));
      }
    };
    void pollStatus();
    void pollCam();
    const sId = window.setInterval(() => void pollStatus(), 3500);
    const cId = window.setInterval(() => void pollCam(), 2000);
    return () => {
      alive = false;
      window.clearInterval(sId);
      window.clearInterval(cId);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, [connectedUrl]);

  const sendAction = async (action: 'pause' | 'resume' | 'cancel') => {
    if (!connectedUrl) return;
    setBusy(true);
    try {
      const r = await fetch(`${DEFAULT_BRIDGE}/remote/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: connectedUrl, action }),
      });
      const j = (await r.json()) as { ok?: boolean; errors?: string[]; error?: string };
      if (!r.ok || !j.ok) throw new Error(j.error || j.errors?.join(' ') || `Action failed`);
      setMsg({ ok: true, text: `Sent ${action} to remote printer.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-3.5 shadow-sm" data-testid="remote-camera-card">
      <header className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className={`inline-block h-2.5 w-2.5 rounded-full ${connectedUrl ? 'bg-[#30a46c]' : 'bg-faint'}`} />
            <b className="text-[14px] text-ink">Watch Other PC Camera (In-App)</b>
            <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10.5px] font-bold text-muted">LAN / Tailscale</span>
          </div>
          <div className="mt-0.5 text-[11.5px] text-muted">
            {connectedUrl ? `Watching ${connectedUrl}${st?.state ? ` · ${st.state}` : ''}` : 'Watch the webcam & printer shared from another Mesh Studio PC right here.'}
          </div>
        </div>
        {connectedUrl && (
          <Button variant="ghost" className="!min-h-7 !px-2 text-[11.5px]" onClick={() => { setConnectedUrl(null); setImg(null); setSt(null); }}>
            Disconnect
          </Button>
        )}
      </header>

      {!connectedUrl ? (
        <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
          <label className="flex flex-col gap-1 text-[11.5px] text-muted">
            Other PC address (port 8770 or Tailscale)
            <input className={`${inp} font-mono text-[11.5px]`} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://192.168.1.50:8770" data-testid="remote-cam-url" />
          </label>
          <label className="flex flex-col gap-1 text-[11.5px] text-muted">
            Access code (from other PC → Printer setup → Online)
            <div className="flex gap-1.5">
              <input className={`${inp} font-mono text-[11.5px]`} value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void connect()} placeholder="abcd-efgh-ijkl-mnop" data-testid="remote-cam-code" />
              <Button variant="primary" className="!min-h-8 shrink-0 !px-3 text-xs" disabled={busy || !url.trim() || !code.trim()} onClick={() => void connect()} data-testid="remote-cam-connect">
                {busy ? '…' : 'Watch'}
              </Button>
            </div>
          </label>
        </div>
      ) : (
        <>
          <div className="grid min-h-[180px] place-items-center overflow-hidden rounded-lg border border-line bg-black">
            {img ? (
              <img src={img} alt="Remote printer camera" className="max-h-[300px] w-full object-contain" />
            ) : (
              <span className="p-3 text-center text-[12px] text-faint">{camNote ?? 'Loading remote camera…'}</span>
            )}
          </div>
          {st?.temps && (
            <div className="grid grid-cols-4 gap-1.5 rounded-lg bg-surface-2 p-2 text-center text-[11.5px]">
              <div><div className="text-faint">Left</div><b className="font-mono">{st.temps.T0.toFixed(0)}°</b></div>
              <div><div className="text-faint">Right</div><b className="font-mono">{st.temps.T1.toFixed(0)}°</b></div>
              <div><div className="text-faint">Bed</div><b className="font-mono">{st.temps.B.toFixed(0)}°</b></div>
              <div><div className="text-faint">Chamber</div><b className="font-mono">{st.temps.C.toFixed(0)}°</b></div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5 border-t border-line pt-2 text-[11px]">
            <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={busy} onClick={() => void sendAction('pause')}>Pause</Button>
            <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={busy} onClick={() => void sendAction('resume')}>Resume</Button>
            <Button variant="ghost" className="!min-h-6 !px-2 text-[11px] text-err" disabled={busy} onClick={() => void sendAction('cancel')}>Stop</Button>
            {st?.progress != null && st.progress > 0 && (
              <span className="ml-auto font-mono text-muted">{st.file ? `${st.file} · ` : ''}{st.progress}%</span>
            )}
          </div>
        </>
      )}

      {msg && <div className={`text-[11.5px] font-semibold ${msg.ok ? 'text-[#80ed99]' : 'text-err'}`}>{msg.text}</div>}
    </article>
  );
}

export default function PrintersWorkspace() {
  const conn = useConnections();
  const sliceResult = useSlicerStore((s) => s.result);
  const [editing, setEditing] = useState<PrinterConnection | null>(null);
  const [livePoll, setLivePoll] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanInfo, setScanInfo] = useState<string | null>(null);
  const [found, setFound] = useState<DiscoveredPrinter[]>([]);
  const primary = conn.list.find((c) => c.id === conn.primaryId) ?? null;

  const scan = async () => {
    setScanning(true);
    setScanInfo(null);
    try {
      const res = await discoverPrinters(DEFAULT_BRIDGE);
      setFound(res.printers);
      setScanInfo(
        res.printers.length
          ? `Found ${res.printers.length} printer${res.printers.length === 1 ? '' : 's'} on ${res.subnets.join(', ') || 'LAN'} in ${(res.elapsed_ms / 1000).toFixed(1)}s.`
          : `No network printers responded on ${res.subnets.join(', ') || 'LAN'} (${(res.elapsed_ms / 1000).toFixed(1)}s). You can still add any printer manually by IP.`
      );
    } catch (e) {
      setScanInfo(`Scan needs the Mesh Studio local bridge running on ${DEFAULT_BRIDGE} (${e instanceof Error ? e.message : String(e)}).`);
    } finally {
      setScanning(false);
    }
  };

  const addDiscovered = (p: DiscoveredPrinter) => {
    const baseConn = newConnection(p.kind);
    const created: PrinterConnection = { ...baseConn, name: p.name, url: p.url, viaBridge: true };
    if (p.kind === 'bambu') {
      setEditing(created);
    } else {
      conn.save(created);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page" data-testid="printers-workspace">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2.5">
        <Button variant="primary" icon="globe" className="!min-h-8" disabled={scanning} onClick={() => void scan()} data-testid="printers-scan">
          {scanning ? 'Scanning LAN…' : 'Scan network for printers'}
        </Button>
        <Button className="!min-h-8" onClick={() => setEditing(newConnection('moonraker'))} data-testid="printers-add">+ Add printer</Button>
        <label className="ml-2 flex items-center gap-2 text-[12.5px] text-muted">
          Live polling
          <SwitchInput checked={livePoll} onChange={setLivePoll} label="Live polling" />
        </label>
        <div className="flex-1" />
        {sliceResult ? (
          <div className="flex items-center gap-2 rounded-lg border border-accent/50 bg-surface-2 px-3 py-1 text-[12px]">
            <Ico name="layers" size={14} className="text-accent-hi" />
            <span>Ready to print: <b className="text-ink">{sliceResult.fileName}</b></span>
          </div>
        ) : (
          <Button variant="ghost" icon="slicetab" className="!min-h-8 text-xs" onClick={() => useAppStore.getState().setWorkspace('slice')}>Slice a model first →</Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto flex max-w-[1360px] flex-col gap-4">
          {scanInfo && (
            <div className="rounded-xl border border-line bg-surface p-3 text-[12.5px]" data-testid="printers-scan-result">
              <div className="font-semibold text-ink">{scanInfo}</div>
              {found.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {found.map((p, i) => (
                    <div key={`${p.url}-${i}`} className="flex items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5">
                      <div>
                        <b className="text-[12.5px] text-ink">{p.name}</b>
                        <div className="font-mono text-[11px] text-faint">{p.detail} · {p.url}</div>
                      </div>
                      <Button variant="primary" className="!min-h-7 !px-2 text-xs" onClick={() => addDiscovered(p)}>Add</Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {editing && <AddEditForm initial={editing} onDone={() => setEditing(null)} />}

          <div className="grid grid-cols-2 gap-4 max-xl:grid-cols-1">
            <P2SPanelCard />
            {primary && <NetworkPrinterCard key={primary.id} c={primary} livePoll={livePoll} onEdit={() => setEditing(primary)} />}
            <W50Card />
            {conn.list.filter((c) => c.id !== primary?.id).map((c) => (
              <NetworkPrinterCard key={c.id} c={c} livePoll={livePoll} onEdit={() => setEditing(c)} />
            ))}
            <UsbSerialCard />
            <RemoteCameraCard />
          </div>

          {!conn.list.length && !editing && (
            <div className="rounded-xl border border-dashed border-line bg-surface/60 p-6 text-center">
              <b className="text-sm text-ink">Connect all your workshop printers in one place</b>
              <p className="mx-auto my-1.5 max-w-xl text-[12.5px] text-muted">
                Click <b>Scan network for printers</b> to auto-discover Klipper (Moonraker), Bambu Lab (LAN), OctoPrint, PrusaLink, and Duet / RepRapFirmware printers on your LAN, or click <b>+ Add printer</b> to enter an IP address directly.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
