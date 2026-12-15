import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useSlicerStore } from '../slicer/store';
import { finalGcode, exportGcode } from '../slicer/exportGcode';
import { useAppStore } from '../store/useAppStore';
import { useSceneStore } from '../store/useSceneStore';
import { MODES, setW50Mode, w50Mode, type W50Mode } from './modes';
import { ACTIVE, Monitor, btn, primary } from './Monitor';
import { describe, pushStatus } from './StatusBar';
import { SetupMenu } from './SetupMenu';
import { applySetup, loadSetup } from './setup';
import { startCamera, stopCamera, useCamera, setCameraPrintingState } from './camera';
import { analyzeCameraFrame, analyzeTelemetry, useAiGuard, type Sensitivity } from './aiGuardian';

applySetup(loadSetup());

export interface Status {
  ok: boolean;
  error?: string;
  state?: string;
  substate?: string;
  file?: string;
  progress?: number;
  remaining?: number;
  temps?: { T0: number; T1: number; B: number; C: number };
  materials?: Record<string, string>;
  nozzles?: Record<string, string>;
}
interface Report {
  ok: boolean;
  errors: string[];
  warnings: string[];
  facts: Record<string, string | number>;
  token?: string;
  note?: string;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const REMOTE_CAM_KEY = 'mesh-studio:w50-remote-cam';
function formatAccessCode(raw: string): string {
  const clean = raw.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
  return clean.replace(/(.{4})(?=.)/g, '$1-');
}
function loadRemoteCam(): { url: string; code: string } {
  try {
    const j = JSON.parse(localStorage.getItem(REMOTE_CAM_KEY) || '{}');
    return { url: typeof j.url === 'string' ? j.url : '', code: typeof j.code === 'string' ? j.code : '' };
  } catch {
    return { url: '', code: '' };
  }
}

function LiveCamBox({ isPrinting }: { isPrinting: boolean }) {
  const cam = useCamera();
  const vidRef = useRef<HTMLVideoElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [snapUrl, setSnapUrl] = useState<string>('');
  const [zoom, setZoom] = useState(false);
  const saved = useRef(loadRemoteCam());
  const [remoteUrl, setRemoteUrl] = useState(saved.current.url);
  const [remoteCode, setRemoteCode] = useState(saved.current.code);
  const [remoteConnected, setRemoteConnected] = useState(false);
  const [showRemoteForm, setShowRemoteForm] = useState(false);
  const [remoteErr, setRemoteErr] = useState('');
  const [remoteBusy, setRemoteBusy] = useState(false);

  const connectRemote = async (urlVal: string, codeVal: string, silent = false) => {
    const u = urlVal.trim();
    const c = codeVal.trim();
    if (!u || !c) {
      if (!silent) setRemoteErr('Enter the other PC URL and access code.');
      return;
    }
    setRemoteBusy(true);
    setRemoteErr('');
    try {
      const r = await fetch('/remote/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: u, code: c }),
      });
      const j = (await r.json()) as { ok?: boolean; url?: string; error?: string };
      if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
      const normUrl = j.url || u;
      setRemoteUrl(normUrl);
      setRemoteConnected(true);
      setShowRemoteForm(false);
      localStorage.setItem(REMOTE_CAM_KEY, JSON.stringify({ url: normUrl, code: c }));
    } catch (e) {
      setRemoteConnected(false);
      if (!silent) setRemoteErr(e instanceof Error ? e.message : 'Could not connect.');
    } finally {
      setRemoteBusy(false);
    }
  };

  // Auto-reconnect to saved remote PC camera on startup
  useEffect(() => {
    if (saved.current.url && saved.current.code) {
      void connectRemote(saved.current.url, saved.current.code, true);
    }
  }, []);

  useEffect(() => {
    const v = vidRef.current;
    if (!v) return;
    if (cam.on && cam.stream) {
      v.srcObject = cam.stream;
      void v.play().catch(() => {});
    } else {
      v.srcObject = null;
    }
  }, [cam.on, cam.stream]);

  // Poll either connected remote PC camera (/remote/camera) or local server camera (/w50/camera.jpg)
  useEffect(() => {
    if (cam.on && cam.stream) return;
    let alive = true;
    let prev = '';
    const pull = async () => {
      try {
        const endpoint = remoteConnected && remoteUrl
          ? `/remote/camera?url=${encodeURIComponent(remoteUrl)}&t=${Date.now()}`
          : `/w50/camera.jpg?t=${Date.now()}`;
        const r = await fetch(endpoint, { cache: 'no-store' });
        if (!alive) return;
        if (r.status === 401 && remoteConnected) {
          setRemoteConnected(false);
          setRemoteErr('Remote session expired — click Remote PC to reconnect.');
          setSnapUrl('');
          return;
        }
        if (!r.ok) { setSnapUrl(''); return; }
        const blob = await r.blob();
        if (!alive) return;
        const next = URL.createObjectURL(blob);
        if (prev) URL.revokeObjectURL(prev);
        prev = next;
        setSnapUrl(next);
      } catch {
        if (alive) setSnapUrl('');
      }
    };
    void pull();
    const id = setInterval(() => void pull(), 1500);
    return () => {
      alive = false;
      clearInterval(id);
      if (prev) URL.revokeObjectURL(prev);
    };
  }, [cam.on, cam.stream, remoteConnected, remoteUrl]);

  const hasLocal = cam.on && !!cam.stream;
  const hasAny = hasLocal || !!snapUrl;

  return (
    <div className="flex flex-col gap-1.5 rounded-[9px] border border-line bg-page p-1.5" data-testid="w50-cam-box">
      <div
        className="relative aspect-video w-full cursor-pointer overflow-hidden rounded-ui-sm bg-black"
        onClick={() => hasAny && setZoom(true)}
        title={hasAny ? 'Click to enlarge camera' : undefined}
      >
        {hasLocal ? (
          <video ref={vidRef} muted playsInline autoPlay className="h-full w-full object-cover" />
        ) : snapUrl ? (
          <img
            ref={imgRef}
            src={snapUrl}
            alt="Epsilon W50 live camera"
            className="h-full w-full object-cover"
            onLoad={(e) => void analyzeCameraFrame(e.currentTarget, isPrinting)}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 p-2 text-center text-[11.5px] text-muted">
            <span>{remoteConnected ? 'Waiting for camera on remote PC…' : 'No live camera feed yet.'}</span>
            <div className="flex gap-1.5">
              <button type="button" className={btn} onClick={() => setShowRemoteForm((v) => !v)}>Remote PC Cam</button>
              <button type="button" className={btn} onClick={() => void startCamera()}>This PC Cam</button>
            </div>
          </div>
        )}
        {hasAny && (
          <span className="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10.5px] font-bold text-[#a7f3d0]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#34d399]" />
            {remoteConnected && !hasLocal ? 'REMOTE LIVE' : 'LIVE'}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
        <div className="flex gap-1">
          <button
            type="button"
            className={`${btn} ${remoteConnected ? '!border-accent/60 !text-accent-hi' : ''}`}
            onClick={() => setShowRemoteForm((v) => !v)}
          >
            {remoteConnected ? 'Remote PC ✓' : 'Remote PC'}
          </button>
          {hasLocal ? (
            <button type="button" className={btn} onClick={() => stopCamera()}>Stop cam</button>
          ) : (
            <button type="button" className={btn} onClick={() => void startCamera()}>Local cam</button>
          )}
        </div>
        {hasAny && <button type="button" className={btn} onClick={() => setZoom(true)}>Enlarge</button>}
      </div>
      {showRemoteForm && (
        <div className="flex flex-col gap-1.5 rounded-ui-sm border border-line bg-surface-2 p-2 text-[11.5px]">
          <div className="font-bold text-ink">Watch Camera from Another PC</div>
          <input
            type="text"
            placeholder="https://my-pc.tailXXXX.ts.net (or LAN IP:8770)"
            value={remoteUrl}
            onChange={(e) => setRemoteUrl(e.target.value)}
            className="w-full rounded border border-line bg-surface px-2 py-1 font-mono text-[11px] text-ink outline-none focus:border-accent-hi"
          />
          <div className="flex gap-1">
            <input
              type="text"
              placeholder="xxxx-xxxx-xxxx-xxxx"
              value={remoteCode}
              onChange={(e) => setRemoteCode(formatAccessCode(e.target.value))}
              onKeyDown={(e) => { if (e.key === 'Enter') void connectRemote(remoteUrl, remoteCode); }}
              className="flex-1 rounded border border-line bg-surface px-2 py-1 font-mono text-[11px] text-ink outline-none focus:border-accent-hi"
            />
            <button
              type="button"
              disabled={remoteBusy}
              className="rounded-ui-sm bg-accent px-2.5 py-1 text-[11.5px] font-bold text-white hover:opacity-90 disabled:opacity-50"
              onClick={() => void connectRemote(remoteUrl, remoteCode)}
            >
              {remoteBusy ? '…' : 'Connect'}
            </button>
          </div>
          {remoteConnected && (
            <button
              type="button"
              className="self-start text-[11px] text-muted hover:text-err"
              onClick={() => {
                setRemoteConnected(false);
                setSnapUrl('');
                localStorage.removeItem(REMOTE_CAM_KEY);
              }}
            >
              Disconnect remote camera
            </button>
          )}
        </div>
      )}
      {remoteErr && <div className="text-[11px] text-[#e5484d]">{remoteErr}</div>}
      {cam.error && <div className="text-[11px] text-[#e5484d]">{cam.error}</div>}
      {zoom && hasAny && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6"
          onClick={() => setZoom(false)}
        >
          <div role="dialog" aria-modal="true" aria-label="Camera view" className="relative max-h-[90vh] max-w-[90vw] overflow-hidden rounded-xl border border-line-strong bg-black" onClick={(e) => e.stopPropagation()}>
            {hasLocal ? (
              <video
                ref={(el) => { if (el && cam.stream && el.srcObject !== cam.stream) { el.srcObject = cam.stream; void el.play().catch(() => {}); } }}
                muted
                playsInline
                autoPlay
                className="max-h-[85vh] max-w-[85vw] object-contain"
              />
            ) : (
              <img src={snapUrl} alt="Epsilon W50 live camera" className="max-h-[85vh] max-w-[85vw] object-contain" />
            )}
            <button type="button" className={`${btn} absolute right-3 top-3`} onClick={() => setZoom(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}

function AiGuardBox() {
  const ai = useAiGuard();
  const [showAdv, setShowAdv] = useState(false);
  const [showHist, setShowHist] = useState(false);
  const [showPush, setShowPush] = useState(false);
  const [pushOn, setPushOn] = useState(false);
  const [pushTarget, setPushTarget] = useState('');
  const [pushEvents, setPushEvents] = useState<Record<string, boolean>>({
    ai: true, finished: true, paused: true, stopped: true, error: true, started: true, resumed: false,
  });
  const [pushMsg, setPushMsg] = useState('');

  useEffect(() => {
    void fetch('/w50/push', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-W50': '1' }, body: '{}' })
      .then((r) => r.json())
      .then((j: { enabled?: boolean; target?: string; events?: Record<string, boolean> }) => {
        setPushOn(!!j.enabled);
        if (typeof j.target === 'string') setPushTarget(j.target);
        if (j.events) setPushEvents((prev) => ({ ...prev, ...j.events }));
      })
      .catch(() => {});
  }, []);

  const savePush = async (enabled: boolean, target: string, test = false, events = pushEvents) => {
    setPushOn(enabled);
    setPushTarget(target);
    setPushEvents(events);
    try {
      const r = await fetch('/w50/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-W50': '1' },
        body: JSON.stringify({ enabled, target, events, test }),
      });
      if (r.ok) setPushMsg(test ? 'Push sent! Check your iPhone Notification Center.' : 'Saved.');
    } catch {
      setPushMsg('Could not save push settings.');
    }
  };

  const genTopic = () => {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    let s = 'meshstudio-';
    for (let i = 0; i < 10; i++) s += chars[Math.floor(Math.random() * chars.length)];
    void savePush(true, s, false);
  };
  const riskColor = ai.score >= 65 ? '#e5484d' : ai.score >= 35 ? '#f59e0b' : '#34d399';
  return (
    <div className="flex flex-col gap-1.5 rounded-[9px] border border-line bg-surface-2/60 p-2 text-[11.5px]" data-testid="w50-ai-guard">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-bold text-ink">
          <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: !ai.enabled ? '#64748b' : ai.activeAlert ? '#e5484d' : riskColor }} />
          AI Print Guardian
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className={`${btn} !px-1.5 !py-0.5 !text-[10.5px] ${pushOn && pushTarget ? '!border-accent/60 !text-accent-hi' : ''}`}
            onClick={() => setShowPush((v) => !v)}
            title="Configure real iPhone Lock Screen & Notification Center push alerts (ntfy / Discord)"
          >
            Push{pushOn && pushTarget ? ' ✓' : ''}
          </button>
          <button
            type="button"
            className={btn + ' !px-1.5 !py-0.5 !text-[10.5px]'}
            onClick={() => setShowHist((v) => !v)}
            title="View past alerts"
          >
            Log ({ai.history.length})
          </button>
          <button
            type="button"
            className={btn + ' !px-1.5 !py-0.5 !text-[10.5px]'}
            onClick={() => void ai.triggerTestAlert()}
            title="Send a test alert to Desktop + iPhone app"
          >
            Test
          </button>
          <button
            type="button"
            className={`${btn} !px-2 !py-0.5 !text-[10.5px] ${ai.enabled ? '!border-accent/60 !text-accent-hi' : ''}`}
            onClick={() => ai.setConfig({ enabled: !ai.enabled })}
          >
            {ai.enabled ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>

      {ai.activeAlert && (
        <div className="flex flex-col gap-1 rounded-ui-sm border border-[#e5484d]/60 bg-[#e5484d]/15 p-2 text-[11.5px]">
          <div className="flex items-center justify-between gap-1 font-bold text-[#fda4af]">
            <span>⚠ {ai.activeAlert.title} ({ai.activeAlert.confidence}%)</span>
            <button type="button" className="text-[11px] underline hover:text-white" onClick={() => ai.dismissAlert()}>Dismiss</button>
          </div>
          <div className="text-[#ffe4e6]">{ai.activeAlert.message}</div>
        </div>
      )}

      {ai.enabled && (
        <>
          <div className="flex items-center justify-between text-[11px] text-muted">
            <span>{ai.label} <span className="text-[10px] text-faint">({ai.modelInfo})</span></span>
            <span className="font-mono font-bold" style={{ color: riskColor }}>{ai.score}% fail</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full transition-[width]" style={{ width: `${Math.max(4, ai.score)}%`, backgroundColor: riskColor }} />
          </div>
          <div className="flex items-center justify-between gap-1 pt-0.5 text-[10.5px]">
            <button
              type="button"
              className={btn + ' flex-1 !px-1.5 !py-0.5 !text-[10.5px]'}
              onClick={() => ai.teachCurrentFrame(true)}
              title="Teach the PrintGuard neural network that the current camera view is a GOOD print"
            >
              👍 Good{ai.taughtGood > 0 ? ` (${ai.taughtGood})` : ''}
            </button>
            <button
              type="button"
              className={btn + ' flex-1 !px-1.5 !py-0.5 !text-[10.5px]'}
              onClick={() => ai.teachCurrentFrame(false)}
              title="Teach the PrintGuard neural network that the current camera view is a FAILURE"
            >
              👎 Failure{ai.taughtBad > 0 ? ` (${ai.taughtBad})` : ''}
            </button>
            {(ai.taughtGood > 0 || ai.taughtBad > 0) && (
              <button
                type="button"
                className={btn + ' !px-1.5 !py-0.5 !text-[10.5px]'}
                onClick={() => ai.resetTeaching()}
                title="Reset to default pretrained PrintGuard AI"
              >
                ↺
              </button>
            )}
          </div>
          <div className="flex items-center justify-between gap-1 pt-0.5 text-[11px]">
            <label className="flex items-center gap-1 text-muted">
              Sens:
              <select
                value={ai.sensitivity}
                onChange={(e) => ai.setConfig({ sensitivity: e.target.value as Sensitivity })}
                className="rounded border border-line bg-surface px-1 py-0.5 text-[11px] text-ink"
              >
                <option value="low">Low</option>
                <option value="medium">Med</option>
                <option value="high">High</option>
              </select>
            </label>
            <label className="flex items-center gap-1 text-muted" title="Automatically pause print if critical failure is detected">
              <input
                type="checkbox"
                checked={ai.autoPause}
                onChange={(e) => ai.setConfig({ autoPause: e.target.checked })}
              />
              Auto-pause
            </label>
            <button type="button" className="text-[10.5px] text-accent-soft hover:underline" onClick={() => setShowAdv((v) => !v)}>
              {showAdv ? 'Hide ML' : 'ML URL'}
            </button>
          </div>
          {showAdv && (
            <input
              type="url"
              placeholder="Optional Obico / PrintGuard URL (http://localhost:3333/predict)"
              value={ai.externalUrl}
              onChange={(e) => ai.setConfig({ externalUrl: e.target.value })}
              className="mt-0.5 w-full rounded border border-line bg-surface px-1.5 py-1 font-mono text-[10.5px] text-ink outline-none focus:border-accent-hi"
            />
          )}
        </>
      )}
      {showPush && (
        <div className="mt-0.5 flex flex-col gap-1.5 rounded-ui-sm border border-line bg-page p-2 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="font-bold text-ink">iPhone Lock-Screen Push (ntfy / Discord)</span>
            <label className="flex items-center gap-1 text-muted">
              <input type="checkbox" checked={pushOn} onChange={(e) => void savePush(e.target.checked, pushTarget)} />
              Enable
            </label>
          </div>
          <div className="text-[10.5px] text-muted">
            Install free <b>ntfy</b> on iPhone App Store → tap <b>+</b> → subscribe to this topic for instant banners &amp; Notification Center alerts (even when locked &amp; Tailscale is off).
          </div>
          <div className="flex gap-1">
            <input
              type="text"
              placeholder="ntfy topic (e.g. meshstudio-abc123) or Discord webhook"
              value={pushTarget}
              onChange={(e) => setPushTarget(e.target.value)}
              onBlur={() => void savePush(pushOn, pushTarget)}
              className="flex-1 rounded border border-line bg-surface px-1.5 py-1 font-mono text-[10.5px] text-ink outline-none focus:border-accent-hi"
            />
            <button type="button" className={btn + ' !px-2 !py-0.5 !text-[10.5px]'} onClick={genTopic}>New</button>
          </div>
          <div className="grid grid-cols-2 gap-1 rounded-[6px] border border-line/60 bg-surface p-1.5 text-[10.5px]">
            {([
              ['ai', 'AI Failures'],
              ['finished', 'Print Complete'],
              ['paused', 'Print Paused'],
              ['stopped', 'Print Stopped'],
              ['error', 'Printer Error'],
              ['started', 'Print Started'],
              ['resumed', 'Print Resumed'],
            ] as const).map(([k, lbl]) => (
              <label key={k} className="flex items-center gap-1.5 text-ink">
                <input
                  type="checkbox"
                  checked={!!pushEvents[k]}
                  onChange={(e) => void savePush(pushOn, pushTarget, false, { ...pushEvents, [k]: e.target.checked })}
                />
                {lbl}
              </label>
            ))}
          </div>
          <div className="flex items-center justify-between gap-1">
            <button
              type="button"
              disabled={!pushTarget.trim()}
              className="rounded-[6px] bg-accent px-2.5 py-1 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-45"
              onClick={() => void savePush(true, pushTarget, true)}
            >
              Send Test Push
            </button>
            {pushMsg && <span className="text-[10.5px] text-[#34d399]">{pushMsg}</span>}
          </div>
        </div>
      )}

      {showHist && (
        <div className="mt-0.5 flex max-h-36 flex-col gap-1 overflow-y-auto rounded-ui-sm border border-line bg-page p-1.5 text-[11px]">
          <div className="flex items-center justify-between border-b border-line pb-1">
            <span className="font-bold text-ink">Alert History</span>
            {ai.history.length > 0 && (
              <button type="button" className="text-[10.5px] text-muted hover:text-err" onClick={() => ai.clearHistory()}>Clear</button>
            )}
          </div>
          {ai.history.length === 0 ? (
            <div className="py-1 text-center text-muted">No alerts recorded yet.</div>
          ) : (
            ai.history.map((a) => (
              <div key={a.id} className="flex flex-col gap-0.5 border-b border-line/50 pb-1 last:border-0 last:pb-0">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-ink">{a.title}</span>
                  <span className="font-mono text-[10px] text-faint">{new Date(a.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <div className="text-[10.5px] text-muted">{a.message}</div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function PrintSpeedCard({ active, onMsg }: { active: boolean; onMsg: (s: string) => void }) {
  const speed = useSlicerStore((s) => s.speedFactor ?? 100);
  const setSlicer = useSlicerStore((s) => s.set);
  const [sending, setSending] = useState(false);

  const applySpeed = async (nextRaw: number) => {
    const pct = Math.max(0, Math.min(300, Math.round(nextRaw / 5) * 5));
    setSlicer({ speedFactor: pct, stale: true });
    if (!active) return;
    setSending(true);
    try {
      const r = await fetch('/w50/speed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-W50': '1' },
        body: JSON.stringify({ percent: pct }),
      });
      const j = (await r.json()) as { ok?: boolean; live?: boolean; paused?: boolean; errors?: string[]; note?: string };
      if (j.paused) onMsg('Speed 0% → print paused.');
      else if (j.live) onMsg(`Live print speed set to ${pct}%.`);
      else if (j.errors?.[0]) onMsg(j.errors[0]);
      else if (j.note) onMsg(j.note);
    } catch {
      onMsg(`Saved ${pct}% (M220 S${pct}) for next print.`);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5 rounded-[8px] border border-line bg-surface-2/70 p-2" data-testid="w50-speed-card">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-bold text-ink">
          Print Speed {active && <span className="font-normal text-accent-soft">(Live)</span>}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={sending || speed <= 0}
            onClick={() => void applySpeed(speed - 5)}
            className="rounded border border-line bg-surface px-2 py-0.5 font-mono text-[11.5px] font-bold hover:bg-surface-3 disabled:opacity-40"
            title="Decrease speed by 5%"
          >
            −5%
          </button>
          <span className={`min-w-[44px] text-center font-mono text-[12.5px] font-bold ${speed === 100 ? 'text-ink' : speed > 100 ? 'text-amber-300' : 'text-accent-hi'}`}>
            {speed}%
          </span>
          <button
            type="button"
            disabled={sending || speed >= 300}
            onClick={() => void applySpeed(speed + 5)}
            className="rounded border border-line bg-surface px-2 py-0.5 font-mono text-[11.5px] font-bold hover:bg-surface-3 disabled:opacity-40"
            title="Increase speed by 5%"
          >
            +5%
          </button>
        </div>
      </div>
      <input
        type="range"
        min={0}
        max={300}
        step={5}
        value={speed}
        aria-label="Print speed percentage"
        onChange={(e) => setSlicer({ speedFactor: +e.target.value, stale: true })}
        onMouseUp={(e) => { if (active) void applySpeed(+(e.target as HTMLInputElement).value); }}
        onTouchEnd={(e) => { if (active) void applySpeed(+(e.target as HTMLInputElement).value); }}
        className="w-full accent-accent"
      />
      <div className="flex items-center justify-between gap-1">
        {[50, 100, 150, 200, 300].map((p) => (
          <button
            key={p}
            type="button"
            disabled={sending}
            onClick={() => void applySpeed(p)}
            className={`flex-1 rounded border py-0.5 font-mono text-[10.5px] font-semibold ${speed === p ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-muted hover:text-ink'}`}
          >
            {p}%
          </button>
        ))}
      </div>
    </div>
  );
}

function PrinterControlsCard({ active, onMsg }: { active: boolean; onMsg: (s: string) => void }) {
  const [open, setOpen] = useState(false);
  const [lightPct, setLightPct] = useState(100);
  const [lastLightPct, setLastLightPct] = useState(100);
  const [fan, setFan] = useState(100);
  const [flow, setFlow] = useState(100);
  const [t0, setT0] = useState(205);
  const [t1, setT1] = useState(205);
  const [bed, setBed] = useState(60);
  const [chamber, setChamber] = useState(40);
  const [rawGcode, setRawGcode] = useState('');
  const [busy, setBusy] = useState(false);

  const sendCtrl = async (payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch('/w50/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-W50': '1' },
        body: JSON.stringify(payload),
      });
      const j = (await r.json()) as { ok?: boolean; label?: string; errors?: string[] };
      if (j.ok) onMsg(j.label || 'Command sent.');
      else if (j.errors?.[0]) onMsg(j.errors[0]);
    } catch {
      onMsg('Could not reach printer server.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5 rounded-[8px] border border-line bg-surface-2/70 p-2" data-testid="w50-controls-card">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1 text-[11.5px] font-bold text-ink hover:text-accent-hi"
        >
          <span>{open ? '▾' : '▸'} Printer Controls</span>
          <span className="font-normal text-muted">(Light · Temps · Fan · Flow)</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const next = lightPct > 0 ? 0 : Math.max(25, lastLightPct);
            if (next > 0) setLastLightPct(next);
            setLightPct(next);
            void sendCtrl({ kind: 'light', brightness: next });
          }}
          className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${lightPct > 0 ? 'border-amber-400/60 bg-amber-400/20 text-amber-200' : 'border-line bg-surface text-muted hover:text-ink'}`}
          title="Toggle chamber LED light (dimmable 0–100%, M355)"
        >
          💡 {lightPct > 0 ? `${lightPct}%` : 'OFF'}
        </button>
      </div>

      {open && (
        <div className="mt-1 flex flex-col gap-2 border-t border-line/60 pt-2 text-[11.5px]">
          {/* Dimmable Chamber Light */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <span className="text-muted">Chamber Light</span>
              <span className="font-mono font-bold text-amber-200">{lightPct > 0 ? `${lightPct}%` : 'OFF'}</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={lightPct}
              aria-label="Chamber light brightness"
              onChange={(e) => {
                const v = +e.target.value;
                setLightPct(v);
                if (v > 0) setLastLightPct(v);
              }}
              onMouseUp={(e) => void sendCtrl({ kind: 'light', brightness: +(e.target as HTMLInputElement).value })}
              onTouchEnd={(e) => void sendCtrl({ kind: 'light', brightness: +(e.target as HTMLInputElement).value })}
              className="w-full accent-amber-400"
            />
            <div className="flex gap-1">
              {[0, 25, 50, 75, 100].map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setLightPct(p);
                    if (p > 0) setLastLightPct(p);
                    void sendCtrl({ kind: 'light', brightness: p });
                  }}
                  className={`flex-1 rounded border py-0.5 font-mono text-[10px] font-semibold ${lightPct === p ? 'border-amber-400/70 bg-amber-400/25 text-amber-200' : 'border-line bg-surface text-muted hover:text-ink'}`}
                >
                  {p === 0 ? 'OFF' : `${p}%`}
                </button>
              ))}
            </div>
          </div>

          {/* Fan & Flow */}
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-muted">Fan</span>
                <span className="font-mono font-bold text-ink">{fan}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={10}
                value={fan}
                onChange={(e) => setFan(+e.target.value)}
                onMouseUp={(e) => void sendCtrl({ kind: 'fan', percent: +(e.target as HTMLInputElement).value })}
                className="w-full accent-accent"
              />
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-muted">Flow</span>
                <span className="font-mono font-bold text-ink">{flow}%</span>
              </div>
              <input
                type="range"
                min={50}
                max={150}
                step={5}
                value={flow}
                onChange={(e) => setFlow(+e.target.value)}
                onMouseUp={(e) => void sendCtrl({ kind: 'flow', percent: +(e.target as HTMLInputElement).value })}
                className="w-full accent-accent"
              />
            </div>
          </div>

          {/* Temperatures */}
          <div className="grid grid-cols-2 gap-1.5">
            {([
              ['Left T0', 'T0', t0, setT0, 300],
              ['Right T1', 'T1', t1, setT1, 300],
              ['Bed', 'B', bed, setBed, 120],
              ['Chamber', 'C', chamber, setChamber, 65],
            ] as const).map(([label, target, val, setter, max]) => (
              <div key={target} className="flex items-center justify-between gap-1 rounded border border-line bg-surface px-1.5 py-1">
                <span className="text-[10.5px] text-muted">{label}</span>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={0}
                    max={max}
                    step={5}
                    value={val}
                    onChange={(e) => setter(Math.max(0, Math.min(max, +e.target.value)))}
                    className="w-11 rounded border border-line bg-surface-2 px-1 py-0.5 text-right font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void sendCtrl({ kind: 'temp', target, value: val })}
                    className="rounded bg-accent/20 px-1.5 py-0.5 text-[10.5px] font-bold text-accent-hi hover:bg-accent/35"
                  >
                    Set
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Quick Utility Actions */}
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void sendCtrl({ kind: 'temp', target: 'OFF', value: 0 })}
              className="flex-1 rounded border border-line bg-surface px-2 py-1 text-[11px] font-semibold hover:bg-surface-3"
            >
              Cooldown All
            </button>
            <button
              type="button"
              disabled={busy || active}
              onClick={() => void sendCtrl({ kind: 'home' })}
              className="flex-1 rounded border border-line bg-surface px-2 py-1 text-[11px] font-semibold hover:bg-surface-3 disabled:opacity-40"
              title="Home all axes (G28) — idle only"
            >
              Home All
            </button>
            <button
              type="button"
              disabled={busy || active}
              onClick={() => void sendCtrl({ kind: 'steppers_off' })}
              className="flex-1 rounded border border-line bg-surface px-2 py-1 text-[11px] font-semibold hover:bg-surface-3 disabled:opacity-40"
              title="Disable stepper motors (M84) — idle only"
            >
              Motors Off
            </button>
          </div>

          {/* Custom G-code */}
          <div className="flex gap-1">
            <input
              type="text"
              placeholder="Send G-code (e.g. M355 S1, M220 S120)…"
              value={rawGcode}
              onChange={(e) => setRawGcode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && rawGcode.trim()) {
                  void sendCtrl({ kind: 'gcode', gcode: rawGcode.trim() });
                  setRawGcode('');
                }
              }}
              className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 font-mono text-[11px]"
            />
            <button
              type="button"
              disabled={busy || !rawGcode.trim()}
              onClick={() => {
                void sendCtrl({ kind: 'gcode', gcode: rawGcode.trim() });
                setRawGcode('');
              }}
              className="rounded bg-accent px-2.5 py-1 text-[11px] font-bold text-white hover:bg-accent-hi disabled:opacity-40"
            >
              Send
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function W50Panel() {
  const [open, setOpen] = useState(false);
  const [showCam, setShowCam] = useState(true);
  const workspace = useAppStore((s) => s.workspace);
  const [setup, setSetup] = useState(false);
  const [st, setSt] = useState<Status>({ ok: false });
  const [mode, setMode] = useState(w50Mode());
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [job, setJob] = useState<{ name: string; text: string; report: Report } | null>(null);
  const [ready, setReady] = useState(false);
  const [drag, setDrag] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const run = useRef<() => void>(() => undefined);
  const result = useSlicerStore((s) => s.result);
  const stale = useSlicerStore((s) => s.stale);
  const count = useSceneStore((s) => s.objects.filter((o) => o.visible && o.role !== 'negative').length);

  useEffect(() => {
    let live = true;
    let lastTeachId = '';
    const tick = async () => {
      try {
        const j = (await (await fetch('/w50/status')).json()) as Status & { aiGuard?: { teachCmd?: { id: string; good: boolean } } };
        if (live) {
          setSt(j);
          pushStatus(j);
          setCameraPrintingState(j.state === 'Printing');
          analyzeTelemetry(j);
          const cmd = j.aiGuard?.teachCmd;
          if (cmd && cmd.id && cmd.id !== lastTeachId) {
            lastTeachId = cmd.id;
            useAiGuard.getState().teachCurrentFrame(!!cmd.good);
          }
        }
      } catch {
        const off: Status = { ok: false, error: 'The local server is not running.' };
        if (live) { setSt(off); pushStatus(off); }
      }
    };
    void tick();
    const t = setInterval(() => void tick(), 2500);
    return () => { live = false; clearInterval(t); };
  }, []);
  // any change to the slice makes an earlier check out of date
  useEffect(() => setJob(null), [result, stale]);

  const post = (url: string, text: string, token = '') =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-W50': '1', 'X-W50-Token': token }, body: text });

  const check = async (name: string, text: string) => {
    setBusy('Checking…');
    setMsg('');
    setReady(false);
    try {
      const r = await post('/w50/check', text);
      if (!r.ok) throw new Error(`The check failed (${r.status}).`);
      setJob({ name, text, report: (await r.json()) as Report });
    } catch (e) {
      setMsg(errText(e));
    }
    setBusy('');
  };

  /** Print button: slice if needed, then check. */
  const prepare = async () => {
    setOpen(true);
    if (busy) return;
    setMsg('');
    setJob(null);
    if (st.ok && ACTIVE.includes(st.state ?? '')) return;
    if (!count) return setMsg('Open or create a model first, or drop a .gcode file here.');
    if (useSlicerStore.getState().printerId !== 'bcn3d-w50') return setMsg('Select BCN3D Epsilon W50 in the Slice tab.');
    try {
      let s = useSlicerStore.getState();
      if (!s.result || s.stale || s.result.printer.id !== 'bcn3d-w50') {
        setBusy('Slicing…');
        useAppStore.getState().setWorkspace('slice');
        await (await import('../slicer/slice')).runSlice();
        s = useSlicerStore.getState();
        if (s.error || !s.result || s.stale) throw new Error(s.error ?? 'The slice did not finish.');
      }
      await check(s.result.fileName, finalGcode(s.result));
    } catch (e) {
      setMsg(errText(e));
    }
    setBusy('');
  };
  run.current = () => void prepare();
  useEffect(() => {
    const show = () => run.current();
    const reveal = () => setOpen(true);
    const openSetup = () => setSetup(true);
    window.addEventListener('w50:open', show);
    window.addEventListener('w50:show', reveal);
    window.addEventListener('w50:setup', openSetup);
    return () => {
      window.removeEventListener('w50:open', show);
      window.removeEventListener('w50:show', reveal);
      window.removeEventListener('w50:setup', openSetup);
    };
  }, []);

  const save = () => {
    try {
      if (result) exportGcode(result);
    } catch (e) {
      setMsg(errText(e));
    }
  };
  const send = async () => {
    if (!job) return;
    setBusy('Uploading…');
    try {
      const j = (await (await post(`/w50/print?name=${encodeURIComponent(job.name)}`, job.text, job.report.token)).json()) as Report;
      setMsg(j.ok ? j.note ?? 'Sent. Watch the first layer.' : j.errors.join(' '));
      if (j.ok) { setJob(null); setReady(false); }
    } catch {
      setMsg("No clear answer. Look at the printer's screen before trying again.");
    }
    setBusy('');
  };
  const pick = (m: W50Mode) => { setW50Mode(m); setMode(m); setJob(null); };
  const openFile = async (f: File) => {
    if (!/[.]gcode$/i.test(f.name)) return setMsg('Choose a .gcode file. Models open in the Model tab.');
    await check(f.name.replace(/[.]gcode$/i, ''), await f.text());
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDrag(false);
    const f = e.dataTransfer.files[0];
    if (f && !busy) void openFile(f);
  };

  const menu = <SetupMenu open={setup} onOpenChange={setSetup} st={st} onHead={() => { setMode(w50Mode()); setJob(null); }} />;
  const active = st.ok && ACTIVE.includes(st.state ?? '');
  const idle = st.ok && st.state === 'Idle';
  if (!open && workspace !== 'model' && workspace !== 'slice') return <>{menu}</>;
  if (!open) {
    return (
      <>
        {menu}
        <button data-testid="w50-setup-open-min" onClick={() => setSetup(true)} className={`${btn} fixed bottom-28 right-20 z-30 shadow-lg`}>Printer setup</button>
        <button data-testid="w50-open" onClick={() => setOpen(true)} className={`${btn} fixed bottom-16 right-20 z-30 shadow-lg`}>
          W50 · {active ? `${st.state} ${Math.round(st.progress ?? 0)}%` : st.ok ? st.state : 'offline'}
        </button>
      </>
    );
  }
  return (
    <section
      data-testid="w50-panel"
      aria-label="Epsilon W50"
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={drop}
      className={`fixed bottom-16 right-20 z-30 flex max-h-[80vh] w-[320px] flex-col gap-2 overflow-y-auto rounded-xl border bg-surface p-3 text-[12.5px] shadow-2xl ${drag ? 'border-accent' : 'border-line-strong'}`}
    >
      <header className="flex items-center justify-between">
        <b>Epsilon W50</b>
        <span className="flex gap-1">
          <button className={`${btn} ${showCam ? '!border-accent/60 !text-accent-hi' : ''}`} data-testid="w50-cam-toggle" onClick={() => setShowCam((v) => !v)}>Cam</button>
          <button className={btn} data-testid="w50-setup-open" onClick={() => setSetup(true)}>Setup</button>
          <button className={btn} onClick={() => setOpen(false)}>Hide</button>
        </span>
        {menu}
      </header>
      {showCam && <LiveCamBox isPrinting={st.state === 'Printing'} />}
      <AiGuardBox />
      <div data-testid="w50-status">
        {st.ok ? (
          <>
            <b>{describe(st).text}</b>
            <div className="mt-1 grid grid-cols-4 gap-1 text-center">
              {([['Left', st.temps?.T0], ['Right', st.temps?.T1], ['Bed', st.temps?.B], ['Chamber', st.temps?.C]] as const).map(([k, v]) => (
                <div key={k} className="rounded-ui-sm bg-surface-2 p-1"><div className="text-muted">{k}</div><b>{v?.toFixed(0)}°</b></div>
              ))}
            </div>
          </>
        ) : (
          <>Not connected. {st.error}</>
        )}
      </div>
      {active && <Monitor st={st} onMsg={setMsg} />}
      <PrintSpeedCard active={active} onMsg={setMsg} />
      <PrinterControlsCard active={active} onMsg={setMsg} />
      {st.ok && !active && !idle && <div>Not ready: clear the bed and confirm on the printer's screen, or wait for it to finish.</div>}
      {!active && (
        <>
          <label className="flex flex-col gap-1 font-semibold">Print with
            <select data-testid="w50-mode" className="rounded-ui-sm border border-line bg-surface-2 px-2 py-1.5 text-[13px]" value={mode} onChange={(e) => pick(e.target.value as W50Mode)}>
              {MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          <div className="text-muted">{MODES.find((m) => m.id === mode)?.hint}</div>
          <div>Left: {st.materials?.T0 ?? '?'} {st.nozzles?.T0 ?? ''} · Right: {st.materials?.T1 ?? '?'} {st.nozzles?.T1 ?? ''}</div>
          {!job && <button data-testid="w50-prepare" className={primary} disabled={!!busy || !count} onClick={() => void prepare()}>{busy || 'Print this plate'}</button>}
          {job && (
            <div data-testid="w50-report" className="flex flex-col gap-1 rounded-[8px] border border-line p-2">
              <b className="truncate" title={job.name}>{job.name}</b>
              {Object.entries(job.report.facts).map(([k, v]) => <div key={k}>{k}: {v}</div>)}
              {job.report.errors.map((t) => <div key={t} className="font-semibold text-[#e5484d]">Cannot print: {t}</div>)}
              {job.report.warnings.map((t) => <div key={t} className="text-[#d9822b]">Note: {t}</div>)}
              {job.report.ok && (
                <>
                  <label className="flex items-start gap-2 py-1">
                    <input type="checkbox" className="mt-0.5" data-testid="w50-ready" checked={ready} onChange={(e) => setReady(e.target.checked)} />
                    The bed is clear, plastic flows from {mode === 'left' || mode === 'right' ? 'the head' : 'both heads'}, and I am at the printer.
                  </label>
                  <button data-testid="w50-print" className={primary} disabled={!!busy || !idle || !ready} onClick={() => void send()}>{busy || 'Upload and print'}</button>
                </>
              )}
              <button className={btn} disabled={!!busy} onClick={() => setJob(null)}>Back</button>
            </div>
          )}
          <div className="flex gap-2">
            <button className={`${btn} flex-1`} disabled={!!busy} onClick={() => file.current?.click()}>Upload G-code…</button>
            <button className={`${btn} flex-1`} disabled={!result || stale} onClick={save}>Save G-code</button>
          </div>
          <div className="text-muted">You can also drop a .gcode file on this panel.</div>
        </>
      )}
      <input
        ref={file}
        data-testid="w50-file"
        type="file"
        accept=".gcode"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) await openFile(f);
          if (file.current) file.current.value = '';
        }}
      />
      {msg && <div data-testid="w50-msg" role="status" className="font-semibold">{msg}</div>}
    </section>
  );
}
