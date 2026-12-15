import { useEffect, useState } from 'react';
import { btn, primary } from './Monitor';
import { CameraSettings, NetworkAccess } from './Network';

interface Info {
  enabled: boolean;
  host: string;
  armedUntil: number;
  port: number;
  sessions: number;
  tailscale: { installed: boolean; running: boolean; name: string; serving: boolean; public: boolean };
}

/** Online access settings. Only this computer may open them. */
export function OnlineTab() {
  const [i, setI] = useState<Info | null>(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const [bed, setBed] = useState(false);
  const load = async () => {
    try {
      const r = await fetch('/w50/remote');
      if (!r.ok) return setMsg(r.status === 403 ? 'Open this page on the computer at the printer to change online access.' : 'Could not read the settings.');
      setI((await r.json()) as Info);
    } catch {
      setMsg('The local server is not running.');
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
      const j = (await (await fetch('/w50/remote', { method: 'POST', headers: { 'X-W50': '1' }, body: JSON.stringify({ action }) })).json()) as { ok: boolean; errors: string[]; code?: string };
      if (!j.ok) setMsg(j.errors.join(' '));
      if (j.code) setCode(j.code);
      else if (action === 'disable') setCode('');
      setBed(false);
    } catch {
      setMsg('The local server did not answer.');
    }
    await load();
  };
  if (!i) return <p>{msg || 'Loading…'}</p>;
  const ts = i.tailscale;
  const cmd = `tailscale serve --bg ${i.port}`;
  const step = (ok: boolean, t: string) => <div>{ok ? '✅' : '⬜'} {t}</div>;
  return (
    <div className="flex flex-col gap-2" data-testid="w50-online">
      <NetworkAccess />
      <CameraSettings />
      <b>From far away (Tailscale)</b>
      <p className="m-0">Watch, stop and print from your phone or another PC, through your own private Tailscale network. Nothing is opened to the public internet. This computer must stay on, awake and connected to the printer.</p>
      {step(ts.installed && ts.running, 'Tailscale runs on this computer')}
      {step(i.enabled, 'Online access is on in this app')}
      {step(ts.serving, 'Tailscale passes the app on to your devices')}
      {ts.public && <div className="font-semibold text-[#e5484d]">Tailscale Funnel is on: this computer is reachable from the public internet. Turn Funnel off.</div>}
      {!i.enabled ? (
        <button className={`${primary} self-start`} data-testid="w50-online-on" disabled={!ts.name || ts.public} onClick={() => void act('enable')}>Turn online access on</button>
      ) : (
        <>
          <div>Address: <b className="select-all">https://{i.host}</b></div>
          {!ts.serving && <div>Run this once in PowerShell on this computer: <code className="select-all rounded bg-surface-3 px-1">{cmd}</code></div>}
          {i.port !== 8765 && <div className="text-[#d9822b]">The app is on port {i.port} this time. Close other copies so it uses 8765 again.</div>}
          {code && <div className="rounded-[8px] border border-line p-2" data-testid="w50-online-code">Access code, shown only now: <b className="select-all text-[16px]">{code}</b></div>}
          <div className="rounded-[8px] border border-line p-2">
            <b>Online printing</b>
            {i.armedUntil ? (
              <>
                <div>One online print is allowed until {new Date(i.armedUntil * 1000).toLocaleTimeString()}.</div>
                <button className={btn} data-testid="w50-online-disarm" onClick={() => void act('disarm')}>Take it back</button>
              </>
            ) : (
              <>
                <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" data-testid="w50-online-bed" checked={bed} onChange={(e) => setBed(e.target.checked)} />I am at the printer: the bed is clear, the glass is in place, plastic flows, and someone will be near it.</label>
                <button className={btn} data-testid="w50-online-arm" disabled={!bed} onClick={() => void act('arm')}>Allow one online print</button>
              </>
            )}
          </div>
          <div className="text-muted">Devices logged in: {i.sessions}</div>
          <div className="flex flex-wrap gap-2">
            <button className={btn} onClick={() => void act('newcode')}>New code (logs everyone out)</button>
            <button className={btn} data-testid="w50-online-off" onClick={() => void act('disable')}>Turn online access off</button>
          </div>
        </>
      )}
      {msg && <div role="alert" className="font-semibold text-[#e5484d]">{msg}</div>}
      <PcOtaCard />
      <p className="m-0 text-muted">The printer has no camera here, so the app cannot see failed prints. Do not run it with nobody in the building.</p>
    </div>
  );
}

const PC_OTA_KEY = 'mesh-studio:pc-ota-source';
function fmtCode(raw: string): string {
  const clean = raw.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
  return clean.replace(/(.{4})(?=.)/g, '$1-');
}

function PcOtaCard() {
  const saved = (() => {
    try { return JSON.parse(localStorage.getItem(PC_OTA_KEY) || '{}') as { url?: string; code?: string }; }
    catch { return {}; }
  })();
  const [url, setUrl] = useState(saved.url ?? '');
  const [code, setCode] = useState(saved.code ?? '');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [isErr, setIsErr] = useState(false);
  const [checkRes, setCheckRes] = useState<{ hasUpdate?: boolean; local?: { builtAt?: string; size?: number }; remote?: { builtAt?: string; size?: number } } | null>(null);

  const save = (u: string, c: string) => {
    try { localStorage.setItem(PC_OTA_KEY, JSON.stringify({ url: u, code: c })); } catch { /* ignore */ }
  };

  const check = async () => {
    if (!url.trim() || !code.trim()) { setIsErr(true); setStatusMsg('Enter the other PC Tailscale URL and its access code.'); return; }
    save(url.trim(), code.trim());
    setBusy(true); setIsErr(false); setStatusMsg('Checking other PC…'); setCheckRes(null);
    try {
      const r = await fetch('/app/ota-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim(), code: code.trim() }),
      });
      const j = (await r.json()) as { ok?: boolean; error?: string; hasUpdate?: boolean; local?: { builtAt?: string; size?: number }; remote?: { builtAt?: string; size?: number } };
      if (!j.ok) { setIsErr(true); setStatusMsg(j.error || 'Could not reach other PC.'); return; }
      setCheckRes(j);
      setStatusMsg(j.hasUpdate ? `Update available! (${j.remote?.builtAt ?? ''})` : 'Already up to date with that PC.');
    } catch {
      setIsErr(true); setStatusMsg('Failed to check remote PC.');
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (!url.trim() || !code.trim()) return;
    save(url.trim(), code.trim());
    setBusy(true); setIsErr(false); setStatusMsg('Downloading & verifying SHA-256…');
    try {
      const r = await fetch('/app/ota-install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim(), code: code.trim() }),
      });
      const j = (await r.json()) as { ok?: boolean; error?: string; message?: string };
      if (!j.ok) { setIsErr(true); setStatusMsg(j.error || 'Update failed.'); return; }
      setStatusMsg(j.message || 'Updated! Restarting Mesh Studio…');
    } catch {
      setIsErr(true); setStatusMsg('Download failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1 flex flex-col gap-2 rounded-[9px] border border-line bg-surface-2/60 p-3">
      <div className="flex items-center justify-between">
        <b className="text-[13px]">PC-to-PC OTA Update</b>
        <span className="text-[11px] text-muted">Pull newest MeshStudio.exe over Tailscale</span>
      </div>
      <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
        <input
          type="text"
          placeholder="Source PC URL (https://my-pc.tailXXXX.ts.net)"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="rounded-ui-sm border border-line bg-surface px-2 py-1.5 font-mono text-[12px] outline-none focus:border-accent-hi"
        />
        <input
          type="text"
          placeholder="xxxx-xxxx-xxxx-xxxx"
          value={code}
          onChange={(e) => setCode(fmtCode(e.target.value))}
          className="rounded-ui-sm border border-line bg-surface px-2 py-1.5 font-mono text-[12px] outline-none focus:border-accent-hi"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} disabled={busy} onClick={() => void check()}>
          {busy ? 'Working…' : 'Check for Update'}
        </button>
        {checkRes?.hasUpdate && (
          <button
            type="button"
            disabled={busy}
            className="rounded-ui-sm bg-accent px-3 py-1.5 text-[12.5px] font-bold text-white hover:opacity-90 disabled:opacity-45"
            onClick={() => void install()}
          >
            Download &amp; Restart to Update
          </button>
        )}
      </div>
      {statusMsg && (
        <div className={`text-[12px] font-semibold ${isErr ? 'text-[#e5484d]' : 'text-[#34d399]'}`}>
          {statusMsg}
        </div>
      )}
    </div>
  );
}
