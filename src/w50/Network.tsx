// Factory-network viewing and the camera: settings shown at the top of Printer setup > Online.
import { useEffect, useRef, useState } from 'react';
import { btn, primary } from './Monitor';
import { startCamera, stopCamera, useCamera } from './camera';

interface Info { enabled: boolean; listening: boolean; problem: string; urls: string[]; sessions: number }

export function NetworkAccess() {
  const [i, setI] = useState<Info | null>(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const load = async () => {
    try {
      const r = await fetch('/w50/lan');
      if (r.ok) setI((await r.json()) as Info);
    } catch {
      /* the local server is not running: the section below says so */
    }
  };
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 6000);
    return () => clearInterval(t);
  }, []);
  const act = async (action: string) => {
    setMsg('');
    try {
      const j = (await (await fetch('/w50/lan', { method: 'POST', headers: { 'X-W50': '1' }, body: JSON.stringify({ action }) })).json()) as { ok: boolean; errors: string[]; code?: string };
      if (!j.ok) setMsg(j.errors.join(' '));
      if (j.code) setCode(j.code);
      else if (action === 'disable') setCode('');
    } catch {
      setMsg('The local server did not answer.');
    }
    await load();
  };
  if (!i) return null;
  return (
    <div className="flex flex-col gap-2 rounded-[8px] border border-line p-2" data-testid="w50-lan">
      <b>Factory network (no account)</b>
      <p className="m-0">Phones and PCs on the same network can watch, pause and stop. They cannot start prints or change settings. The connection is not encrypted: use only a network you trust.</p>
      {!i.enabled ? (
        <button className={`${primary} self-start`} data-testid="w50-lan-on" onClick={() => void act('enable')}>Turn network access on</button>
      ) : (
        <>
          {i.listening ? (
            <div>Open on the other device: {i.urls.length ? i.urls.map((u) => <b key={u} className="mr-3 select-all">{u}</b>) : 'this computer has no network address yet.'}</div>
          ) : (
            <div className="font-semibold text-[#e5484d]">{i.problem || 'Not running.'}</div>
          )}
          {code && <div className="rounded-[8px] border border-line p-2">Access code, shown only now: <b className="select-all text-[16px]" data-testid="w50-lan-code">{code}</b></div>}
          <div className="text-muted">Devices logged in: {i.sessions}. If Windows asks, allow Mesh Studio on private networks only.</div>
          <div className="flex flex-wrap gap-2">
            <button className={btn} onClick={() => void act('newcode')}>New code (logs everyone out)</button>
            <button className={btn} data-testid="w50-lan-off" onClick={() => void act('disable')}>Turn network access off</button>
          </div>
        </>
      )}
      {msg && <div role="alert" className="font-semibold text-[#e5484d]">{msg}</div>}
    </div>
  );
}

export function CameraSettings() {
  const c = useCamera();
  const preview = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (preview.current) preview.current.srcObject = c.stream;
  }, [c.stream]);
  return (
    <div className="flex flex-col gap-2 rounded-[8px] border border-line p-2" data-testid="w50-camera">
      <b>Camera</b>
      <p className="m-0">Plug a webcam into this computer to see the print from your other devices. A picture is sent every 2 seconds while Mesh Studio is open. Nothing is recorded.</p>
      {c.on ? (
        <>
          <video ref={preview} autoPlay muted playsInline className="w-full max-w-[360px] rounded-[8px]" />
          {c.devices.length > 1 && (
            <select className="rounded border border-line bg-surface-2 px-2 py-1" value={c.device} onChange={(e) => void startCamera(e.target.value)}>
              <option value="">Default camera</option>
              {c.devices.map((d, n) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${n + 1}`}</option>)}
            </select>
          )}
          <div className="text-muted" data-testid="w50-camera-sent">Pictures sent: {c.sent}</div>
          <button className={`${btn} self-start`} data-testid="w50-camera-off" onClick={stopCamera}>Stop sharing the camera</button>
        </>
      ) : (
        <button className={`${btn} self-start`} data-testid="w50-camera-on" onClick={() => void startCamera()}>Share the camera</button>
      )}
      {c.error && <div role="alert" className="font-semibold text-[#e5484d]">{c.error}</div>}
    </div>
  );
}
