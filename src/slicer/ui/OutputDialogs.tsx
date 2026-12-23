import { IS_WEB } from '../../platform';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CloseIcon } from '../../ui/icons';
import { Button, SwitchInput } from '../../ui/primitives';
import { saveBlob } from '../../features/export/writers';
import { useSlicerStore } from '../store';
import { useSliceDialogs } from './dialogs';
import { buildGcode3mf, deductSpools, finalGcode } from '../exportGcode';
import { resumeGcode } from '../gcode/passes';
import { cameraOf, fetchStatus, mjpeg, snapshot, type PrinterStatus } from '../printers/monitor';
import { DEFAULT_BRIDGE, KIND_LABEL, newConnection, sendFile, testConnection, useConnections, type PrinterConnection, type PrinterKind } from '../printers/connections';

function Shell({ title, children, footer, testid }: { title: string; children: ReactNode; footer?: ReactNode; testid: string }) {
  const close = useSliceDialogs((s) => s.close);
  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content data-testid={testid} className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-24px)] w-[min(680px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line-strong bg-surface shadow-2xl outline-none">
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <Dialog.Title className="m-0 text-base font-extrabold">{title}</Dialog.Title>
            <Dialog.Close aria-label="Close" className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"><CloseIcon /></Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">{title}</Dialog.Description>
          <div className="min-h-0 flex-1 overflow-y-auto p-4 text-[12.5px]">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const inp = 'w-full rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px]';
const F = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => (
  <label className="flex flex-col gap-0.5 text-[12px] font-semibold text-muted">
    {label}
    {children}
    {hint && <span className="text-[11px] font-normal text-faint">{hint}</span>}
  </label>
);

function ConnectionForm({ c, onDone }: { c: PrinterConnection; onDone: () => void }) {
  const [x, setX] = useState(c);
  const save = useConnections((s) => s.save);
  const t = (k: keyof PrinterConnection) => (e: React.ChangeEvent<HTMLInputElement>) => setX({ ...x, [k]: e.target.value });
  return (
    <div className="mt-2 grid grid-cols-2 gap-2 rounded-[8px] border border-line p-2" data-testid="connection-form">
      <F label="Name"><input className={inp} value={x.name} onChange={t('name')} aria-label="Connection name" /></F>
      <F label="Type">
        <select className={inp} value={x.kind} aria-label="Connection type" onChange={(e) => { const k = e.target.value as PrinterKind; setX({ ...x, kind: k, viaBridge: k === 'bambu' ? true : x.viaBridge }); }}>
          {(Object.keys(KIND_LABEL) as PrinterKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
      </F>
      <F label={x.kind === 'bambu' ? 'Printer IP' : 'Address'} hint={x.kind === 'moonraker' ? 'Moonraker API, e.g. http://192.168.1.40:7125 (or the Mainsail / Fluidd address)' : x.kind === 'bambu' ? 'Printer screen: Settings › Network' : 'e.g. http://192.168.1.40'}>
        <input className={inp} value={x.url} onChange={t('url')} aria-label="Printer address" />
      </F>
      {x.kind !== 'bambu' && (
        <F label="API key" hint={x.kind === 'octoprint' ? 'OctoPrint: Settings › Application keys' : x.kind === 'prusalink' ? 'PrusaLink API key (or user / password below)' : 'Only if Moonraker requires one'}>
          <input className={inp} value={x.apiKey ?? ''} onChange={t('apiKey')} aria-label="API key" />
        </F>
      )}
      {x.kind === 'prusalink' && (
        <>
          <F label="User (digest login)" hint="Needs the bridge"><input className={inp} value={x.user ?? ''} onChange={t('user')} /></F>
          <F label="Password"><input type="password" className={inp} value={x.password ?? ''} onChange={t('password')} /></F>
        </>
      )}
      {x.kind === 'bambu' && (
        <>
          <F label="Serial number"><input className={inp} value={x.serial ?? ''} onChange={t('serial')} aria-label="Serial number" /></F>
          <F label="LAN access code" hint="Printer screen: Settings › WLAN / LAN only"><input className={inp} value={x.accessCode ?? ''} onChange={t('accessCode')} aria-label="Access code" /></F>
        </>
      )}
      <label className="col-span-2 flex items-center justify-between gap-2 text-[12.5px]">
        <span>Through the local bridge {x.kind === 'bambu' ? '(required for Bambu)' : '(needed when this site is https and the printer plain http)'}</span>
        <SwitchInput checked={x.kind === 'bambu' || x.viaBridge} onChange={(v) => setX({ ...x, viaBridge: v })} label="Through the local bridge" />
      </label>
      {(x.kind === 'bambu' || x.viaBridge) && (
        <F label="Bridge address"><input className={inp} value={x.bridge} onChange={t('bridge')} aria-label="Bridge address" /></F>
      )}
      <F label="Camera URL (optional)" hint={x.kind === 'bambu' ? 'Empty = the printer camera through the bridge' : 'MJPEG stream or snapshot URL; empty = the camera the printer lists'}>
        <input className={inp} value={x.camera ?? ''} onChange={t('camera')} aria-label="Camera URL" placeholder="http://192.168.1.40/webcam/?action=snapshot" />
      </F>
      <div className="col-span-2 flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
        <Button variant="primary" data-testid="connection-save" onClick={() => { save(x); onDone(); }}>Save printer</Button>
      </div>
    </div>
  );
}

/** The G-code last sent to each connection (OctoPrint layer from the file position). */
const lastSent = new Map<string, { text: string; name: string }>();

const fmtLeft = (s?: number) => (s === undefined ? '' : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min left` : `${Math.max(0, Math.round(s / 60))} min left`);

/** One-line live status of a printer (polls every few seconds while shown). */
function LiveBadge({ c }: { c: PrinterConnection }) {
  const [st, setSt] = useState<PrinterStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const tick = async () => {
      try {
        const s = await fetchStatus(c, lastSent.get(c.id));
        if (live) { setSt(s); setErr(null); }
      } catch (e) {
        if (live) { setSt(null); setErr(e instanceof Error ? e.message : String(e)); }
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 5000);
    return () => { live = false; window.clearInterval(id); };
  }, [c]);
  const busy = st && /print|run|prepare|pause/i.test(st.state);
  return (
    <p className="m-0 mt-1 flex flex-wrap items-center gap-x-3 font-mono text-[11.5px]" data-testid="live-badge">
      <span className={`inline-block h-2 w-2 rounded-full ${err ? 'bg-err' : busy ? 'bg-accent-hi' : st ? 'bg-[#80ed99]' : 'bg-faint'}`} />
      {err && <span className="text-err">offline: {err}</span>}
      {st && <><b data-testid="live-state">{st.state}</b>{st.progress !== undefined && <span>{Math.round(st.progress * 100)} %</span>}{st.layer !== undefined && <span>layer {st.layer}{st.layers ? `/${st.layers}` : ''}</span>}{st.nozzle !== undefined && <span>nozzle {Math.round(st.nozzle)} °C</span>}{st.bed !== undefined && <span>bed {Math.round(st.bed)} °C</span>}{st.remaining !== undefined && <span>{fmtLeft(st.remaining)}</span>}</>}
    </p>
  );
}

/** Camera picture (snapshot polling or MJPEG) and live status of one printer. */
function PrinterMonitor({ c }: { c: PrinterConnection }) {
  const [status, setStatus] = useState<PrinterStatus | null>(null);
  const [statusErr, setStatusErr] = useState<string | null>(null);
  const [img, setImg] = useState<string | null>(null);
  const [camNote, setCamNote] = useState<string | null>(null);
  const [frames, setFrames] = useState(0);
  const urlRef = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    const tick = async () => {
      try {
        const s = await fetchStatus(c, lastSent.get(c.id));
        if (live) { setStatus(s); setStatusErr(null); }
      } catch (e) {
        if (live) setStatusErr(e instanceof Error ? e.message : String(e));
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 3000);
    return () => { live = false; window.clearInterval(id); };
  }, [c]);
  useEffect(() => {
    const ctl = new AbortController();
    let timer = 0;
    const show = (b: Blob) => {
      const u = URL.createObjectURL(b);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = u;
      setImg(u);
      setFrames((f) => f + 1);
    };
    void (async () => {
      try {
        const cam = await cameraOf(c);
        if (ctl.signal.aborted) return;
        if (cam.note && !cam.snapshot && !cam.stream) { setCamNote(cam.note); return; }
        if (cam.stream && !cam.snapshot) {
          await mjpeg(c, cam.stream, show, ctl.signal);
          return;
        }
        const poll = async () => {
          try {
            show(await snapshot(c, cam.snapshot!, ctl.signal));
            setCamNote(null);
          } catch (e) {
            if (!ctl.signal.aborted) setCamNote(e instanceof Error ? e.message : String(e));
          }
          if (!ctl.signal.aborted) timer = window.setTimeout(() => void poll(), 1000);
        };
        await poll();
      } catch (e) {
        if (!ctl.signal.aborted) setCamNote(`Camera: ${e instanceof Error ? e.message : String(e)}`);
      }
    })();
    return () => {
      ctl.abort();
      window.clearTimeout(timer);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, [c]);
  const t = (a?: number, b?: number) => (a === undefined ? '–' : `${Math.round(a)}${b ? ` / ${Math.round(b)}` : ''} °C`);
  return (
    <div className="mt-2 grid grid-cols-[minmax(0,1fr)_200px] gap-2 max-md:grid-cols-1" data-testid="printer-monitor">
      <div className="grid min-h-[120px] place-items-center overflow-hidden rounded-[8px] border border-line bg-black">
        {img ? <img src={img} alt={`${c.name} camera`} className="max-h-[260px] w-full object-contain" data-testid="camera-image" data-frames={frames} /> : <span className="p-3 text-center text-[12px] text-faint" data-testid="camera-note">{camNote ?? 'Connecting to the camera…'}</span>}
      </div>
      <div className="flex flex-col gap-1 text-[12px]" data-testid="printer-status">
        {statusErr && <p className="m-0 text-err">{statusErr}</p>}
        {status && (
          <>
            <div><b data-testid="status-state">{status.state}</b>{status.file ? <span className="text-faint"> · {status.file}</span> : null}</div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-3"><div className="h-full bg-accent-hi" style={{ width: `${Math.round((status.progress ?? 0) * 100)}%` }} /></div>
            <div className="font-mono" data-testid="status-progress">{status.progress !== undefined ? `${Math.round(status.progress * 100)} %` : '–'} {fmtLeft(status.remaining)}</div>
            <div data-testid="status-layer">Layer {status.layer ?? '–'}{status.layers ? ` / ${status.layers}` : ''}</div>
            <div data-testid="status-nozzle">Nozzle {t(status.nozzle, status.nozzleTarget)}</div>
            <div data-testid="status-bed">Bed {t(status.bed, status.bedTarget)}</div>
          </>
        )}
        {camNote && img && <p className="m-0 text-[11px] text-warn">{camNote}</p>}
      </div>
    </div>
  );
}

/** Printer connections and "send to printer" (upload, upload + start). */
export function SendDialog() {
  const r = useSlicerStore((s) => s.result);
  const conn = useConnections();
  const [editing, setEditing] = useState<PrinterConnection | null>(conn.list.length ? null : newConnection());
  const [busy, setBusy] = useState<string | null>(null);
  const [watch, setWatch] = useState<string | null>(null);
  const [liveAll, setLiveAll] = useState(false);
  const run = async (c: PrinterConnection, what: 'test' | 'upload' | 'print') => {
    setBusy(c.id);
    try {
      if (what === 'test') conn.setStatus(c.id, true, await testConnection(c));
      else {
        if (!r) throw new Error('Slice first.');
        const bambu = c.kind === 'bambu';
        const blob = bambu ? await buildGcode3mf(r) : new Blob([finalGcode(r)], { type: 'text/x.gcode' });
        const name = `${r.fileName}${bambu ? '.gcode.3mf' : '.gcode'}`;
        conn.setStatus(c.id, true, await sendFile(c, name, blob, what === 'print'));
        deductSpools(r, `sent to ${c.name}`);
        lastSent.set(c.id, { text: finalGcode(r), name });
      }
    } catch (e) {
      conn.setStatus(c.id, false, e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Shell title="Send to printer" testid="send-dialog">
      {conn.list.length > 0 && (
        <label className="mb-2 flex items-center justify-between gap-2 text-[12.5px]" title="Poll every connected printer for state, progress, layer and temperatures">
          Live status of all printers
          <SwitchInput checked={liveAll} onChange={setLiveAll} label="Live status of all printers" />
        </label>
      )}
      {conn.list.map((c) => {
        const st = conn.status[c.id];
        return (
          <div key={c.id} className="mb-2 rounded-[8px] border border-line p-2" data-testid="connection-row">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span><b>{c.name}</b> <span className="text-faint">{KIND_LABEL[c.kind].split(' (')[0]} · {c.url}{c.viaBridge || c.kind === 'bambu' ? ' · via bridge' : ''}</span></span>
              <span className="flex gap-1">
                <Button className="!min-h-7 !px-2 text-xs" disabled={busy === c.id} onClick={() => void run(c, 'test')}>Test</Button>
                <Button className="!min-h-7 !px-2 text-xs" disabled={busy === c.id || !r} onClick={() => void run(c, 'upload')}>Upload</Button>
                <Button variant="primary" className="!min-h-7 !px-2 text-xs" disabled={busy === c.id || !r} onClick={() => void run(c, 'print')}>Upload &amp; print</Button>
                <Button variant={watch === c.id ? 'primary' : 'ghost'} className="!min-h-7 !px-2 text-xs" onClick={() => setWatch(watch === c.id ? null : c.id)} data-testid="monitor-toggle">{watch === c.id ? 'Hide camera' : 'Camera & status'}</Button>
                <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => setEditing(c)}>Edit</Button>
                <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => conn.remove(c.id)}>Remove</Button>
              </span>
            </div>
            {busy === c.id && <p className="m-0 mt-1 text-muted">Working…</p>}
            {st && busy !== c.id && <p className={`m-0 mt-1 ${st.ok ? 'text-[#80ed99]' : 'text-err'}`} data-testid="connection-status">{st.text}</p>}
            {liveAll && <LiveBadge c={c} />}
            {watch === c.id && <PrinterMonitor c={c} />}
          </div>
        );
      })}
      {editing ? <ConnectionForm c={editing} onDone={() => setEditing(null)} /> : <Button onClick={() => setEditing(newConnection())} data-testid="add-connection">+ Add printer</Button>}
      <div className="mt-3 rounded-[8px] border border-line p-2 text-[12px] text-muted">
        <b className="text-ink">Local bridge</b> — Bambu Lab printers (LAN mode) need a small helper on this computer: it uploads over FTPS and starts the print over MQTT. It also forwards
        Moonraker / OctoPrint / PrusaLink requests when the browser cannot reach them directly. Run <code className="font-mono">python3 bambu-bridge.py</code> (Bambu also needs <code className="font-mono">pip install paho-mqtt</code>); it listens on {DEFAULT_BRIDGE}.
        <div className="mt-1.5"><a href="/tools/bambu-bridge.py" download="bambu-bridge.py" onClick={(e) => { if (IS_WEB) return; e.preventDefault(); void fetch('/tools/bambu-bridge.py').then((x) => x.blob()).then((b) => saveBlob('bambu-bridge.py', b)); }} className="font-bold text-accent-soft hover:underline" data-testid="bridge-download">Download bambu-bridge.py</a></div>
      </div>
    </Shell>
  );
}

/** Resume a failed print from a layer (Bambu forum request): heat, home X/Y only, continue. */
export function ResumeDialog() {
  const r = useSlicerStore((s) => s.result);
  const hi = useSlicerStore((s) => s.layerRange[1]);
  const close = useSliceDialogs((s) => s.close);
  const [layer, setLayer] = useState(hi + 1);
  const [homeZ, setHomeZ] = useState(false);
  const [clearance, setClearance] = useState(0.4);
  const [err, setErr] = useState<string | null>(null);
  if (!r) return null;
  const n = r.parsed.layerZ.length;
  const L = Math.max(1, Math.min(n, Math.round(layer)));
  const z = r.parsed.layerZ[L - 1] ?? 0;
  const below = L >= 2 ? r.parsed.layerZ[L - 2] ?? 0 : 0;
  const temps = () => ({ bed: Number(r.stack.get(0, 'material_bed_temperature')) || 60, nozzle: Number(r.stack.get(0, 'material_print_temperature')) || 210 });
  const make = async () => {
    try {
      const out = resumeGcode(finalGcode(r), { layer: L - 1, ...temps(), homeZ, clearance, firmware: r.printer.firmware });
      if ((await saveBlob(`${r.fileName}_resume_L${L}.gcode`, out.text, 'text/x-gcode')).status === 'saved') close();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Shell title="Resume print from a layer" testid="resume-dialog" footer={<><Button variant="ghost" onClick={close}>Cancel</Button><Button variant="primary" onClick={make} data-testid="resume-export">Export resume G-code</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <F label={`Resume at layer (1–${n})`} hint={`Prints from Z ${z.toFixed(2)} mm; the finished part is ${below.toFixed(2)} mm tall`}>
          <input type="number" min={1} max={n} className={inp} value={layer} onChange={(e) => setLayer(+e.target.value)} aria-label="Resume layer" />
        </F>
        <F label="Nozzle clearance above the part (mm)" hint="Z is set to the part height plus this, without homing Z">
          <input type="number" step={0.1} min={0} className={inp} value={clearance} onChange={(e) => setClearance(Math.max(0, +e.target.value))} />
        </F>
        <label className="col-span-2 flex items-center justify-between gap-2 text-[12.5px]">
          <span>Home Z too (only if your printer homes Z away from the part, e.g. Z max endstop)</span>
          <SwitchInput checked={homeZ} onChange={setHomeZ} label="Home Z" />
        </label>
      </div>
      <p className="mt-3 text-[12px] text-muted">
        Before printing: leave the part on the plate, move the nozzle up by hand to about {(below + clearance).toFixed(1)} mm above the plate (measure the part), and clear any blob.
        The file heats bed and nozzle ({temps().bed} / {temps().nozzle} °C), homes X and Y only, restores the fan and extrusion state, primes, and continues at layer {L}.
      </p>
      {err && <p role="alert" className="text-err">{err}</p>}
    </Shell>
  );
}
