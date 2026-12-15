// Real Neural Network AI Print Guardian powered by PrintGuard (oliverbravery/PrintGuard, ONNX).
// Runs 100% locally in-browser via onnxruntime-web (224x224 Prototypical Network) with
// one-click few-shot teaching (Teach Good / Teach Bad) + printer telemetry watchdog.
import { create } from 'zustand';

export type Sensitivity = 'low' | 'medium' | 'high';
export type AlertKind = 'spaghetti' | 'detachment' | 'blob' | 'thermal' | 'stalled' | 'camera' | 'test';

export interface AiAlert {
  id: string;
  kind: AlertKind;
  severity: 'warn' | 'critical';
  confidence: number; // 0..100
  title: string;
  message: string;
  at: number; // unix ms
  autoPaused?: boolean;
}

export interface AiGuardState {
  enabled: boolean;
  autoPause: boolean;
  sensitivity: Sensitivity;
  externalUrl: string;
  modelState: 'idle' | 'loading' | 'ready' | 'error';
  modelInfo: string;
  taughtGood: number;
  taughtBad: number;
  score: number; // 0..100 current failure probability
  streak: number;
  label: string;
  activeAlert: AiAlert | null;
  history: AiAlert[];
  setConfig: (patch: Partial<Pick<AiGuardState, 'enabled' | 'autoPause' | 'sensitivity' | 'externalUrl'>>) => void;
  dismissAlert: () => void;
  clearHistory: () => void;
  teachCurrentFrame: (isGood: boolean) => boolean;
  resetTeaching: () => void;
  triggerTestAlert: () => Promise<void>;
}

const STORAGE_KEY = 'mesh-studio:ai-guard';
const HISTORY_KEY = 'mesh-studio:ai-history';
const TAUGHT_KEY = 'mesh-studio:ai-prototypes-v1';

function loadCfg(): { enabled: boolean; autoPause: boolean; sensitivity: Sensitivity; externalUrl: string } {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return {
      enabled: raw.enabled !== false,
      autoPause: !!raw.autoPause,
      sensitivity: raw.sensitivity === 'low' || raw.sensitivity === 'high' ? raw.sensitivity : 'medium',
      externalUrl: typeof raw.externalUrl === 'string' ? raw.externalUrl : '',
    };
  } catch {
    return { enabled: true, autoPause: false, sensitivity: 'medium', externalUrl: '' };
  }
}

function saveCfg(s: Pick<AiGuardState, 'enabled' | 'autoPause' | 'sensitivity' | 'externalUrl'>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      enabled: s.enabled, autoPause: s.autoPause, sensitivity: s.sensitivity, externalUrl: s.externalUrl,
    }));
  } catch { /* ignore */ }
}

function loadHistory(): AiAlert[] {
  try {
    const arr = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(arr) ? arr.slice(0, 25) : [];
  } catch {
    return [];
  }
}

function saveHistory(h: AiAlert[]) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(0, 25))); } catch { /* ignore */ }
}

interface SavedTaught { p0: number[]; p1: number[]; good: number; bad: number }
function loadTaught(): SavedTaught | null {
  try {
    const d = JSON.parse(localStorage.getItem(TAUGHT_KEY) || 'null');
    if (d && Array.isArray(d.p0) && d.p0.length === 1024 && Array.isArray(d.p1) && d.p1.length === 1024) return d;
  } catch { /* ignore */ }
  return null;
}

const initCfg = loadCfg();
const initTaught = loadTaught();

async function syncAlertToServer(alert: AiAlert | null, score: number, enabled: boolean, label: string) {
  try {
    await fetch('/w50/ai-alert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-W50': '1' },
      body: JSON.stringify({ enabled, score: Math.round(score), label, alert }),
    });
  } catch { /* ignore */ }
}

function playAlertBeep() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = i === 2 ? 1046 : 880;
      gain.gain.setValueAtTime(0.001, now + i * 0.2);
      gain.gain.exponentialRampToValueAtTime(0.18, now + i * 0.2 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.2 + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * 0.2);
      osc.stop(now + i * 0.2 + 0.17);
    }
    setTimeout(() => void ctx.close().catch(() => {}), 900);
  } catch { /* ignore */ }
}

// ---- PrintGuard ONNX Runtime state ----
let ortMod: typeof import('onnxruntime-web/wasm') | null = null;
let ortSession: import('onnxruntime-web/wasm').InferenceSession | null = null;
let loadingPromise: Promise<boolean> | null = null;
let baseP0: Float32Array | null = null; // pretrained failure prototype
let baseP1: Float32Array | null = null; // pretrained success prototype
let curP0: Float32Array | null = null;  // active failure prototype
let curP1: Float32Array | null = null;  // active success prototype
let lastEmbedding: Float32Array | null = null;
let inferBusy = false;

const IMG_SIZE = 224;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
let workCanvas: HTMLCanvasElement | null = null;
let smoothRisk = 0;
let lastAlertAt = 0;

// Telemetry tracking
let peakNozzleT0 = 0;
let peakNozzleT1 = 0;
let peakBed = 0;
let lastProgress = -1;
let lastProgressAt = 0;
let wasPrinting = false;

async function ensureModelLoaded(): Promise<boolean> {
  if (ortSession && curP0 && curP1) return true;
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    try {
      useAiGuard.setState({ modelState: 'loading', modelInfo: 'Loading PrintGuard AI…' });
      const ort = await import('onnxruntime-web/wasm');
      ort.env.wasm.wasmPaths = '/ai/';
      ort.env.wasm.numThreads = 1;
      ortMod = ort;

      const [protoRes, modelRes] = await Promise.all([
        fetch('/ai/prototypes.json'),
        fetch('/ai/printguard.onnx'),
      ]);
      if (!protoRes.ok || !modelRes.ok) throw new Error('AI model files missing.');
      const proto = (await protoRes.json()) as { p0: number[]; p1: number[] };
      baseP0 = new Float32Array(proto.p0);
      baseP1 = new Float32Array(proto.p1);
      const saved = loadTaught();
      curP0 = saved ? new Float32Array(saved.p0) : new Float32Array(baseP0);
      curP1 = saved ? new Float32Array(saved.p1) : new Float32Array(baseP1);

      const modelBuf = await modelRes.arrayBuffer();
      ortSession = await ort.InferenceSession.create(new Uint8Array(modelBuf), {
        executionProviders: ['wasm'],
      });
      useAiGuard.setState({ modelState: 'ready', modelInfo: 'PrintGuard ONNX' });
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      useAiGuard.setState({ modelState: 'error', modelInfo: `AI load error: ${msg.slice(0, 60)}` });
      loadingPromise = null;
      return false;
    }
  })();
  return loadingPromise;
}

function sqDist(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i]! - b[i]!;
    s += d * d;
  }
  return s;
}

function failProbFromEmbedding(emb: Float32Array): number {
  if (!curP0 || !curP1) return 0;
  const dFail = sqDist(emb, curP0);
  const dOk = sqDist(emb, curP1);
  const m = Math.min(dFail, dOk);
  const eFail = Math.exp(-(dFail - m));
  const eOk = Math.exp(-(dOk - m));
  return (eFail / (eFail + eOk)) * 100;
}

export const useAiGuard = create<AiGuardState>()((set, get) => ({
  ...initCfg,
  modelState: 'idle',
  modelInfo: 'PrintGuard ONNX',
  taughtGood: initTaught?.good ?? 0,
  taughtBad: initTaught?.bad ?? 0,
  score: 0,
  streak: 0,
  label: initCfg.enabled ? 'Loading AI…' : 'Off',
  activeAlert: null,
  history: loadHistory(),
  setConfig(patch) {
    set((s) => {
      const next = { ...s, ...patch };
      saveCfg(next);
      if (!next.enabled) {
        next.score = 0;
        next.streak = 0;
        next.label = 'Off';
      } else if (next.label === 'Off') {
        next.label = 'Watching';
      }
      void syncAlertToServer(next.activeAlert, next.score, next.enabled, next.label);
      return next;
    });
  },
  dismissAlert() {
    set((s) => {
      void syncAlertToServer(null, 0, s.enabled, s.enabled ? 'Healthy' : 'Off');
      return { activeAlert: null, score: 0, streak: 0, label: s.enabled ? 'Healthy' : 'Off' };
    });
  },
  clearHistory() {
    saveHistory([]);
    set({ history: [], activeAlert: null });
    void fetch('/w50/ai-clear', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-W50': '1' }, body: '{}' }).catch(() => {});
  },
  teachCurrentFrame(isGood: boolean) {
    if (!lastEmbedding || !curP0 || !curP1) return false;
    const st = get();
    // Few-shot prototype update: blend this printer's frame into the target class prototype
    const alpha = 0.25;
    const target = isGood ? curP1 : curP0;
    for (let i = 0; i < target.length; i++) {
      target[i] = target[i]! * (1 - alpha) + lastEmbedding[i]! * alpha;
    }
    const nextGood = st.taughtGood + (isGood ? 1 : 0);
    const nextBad = st.taughtBad + (isGood ? 0 : 1);
    try {
      localStorage.setItem(TAUGHT_KEY, JSON.stringify({
        p0: Array.from(curP0), p1: Array.from(curP1), good: nextGood, bad: nextBad,
      }));
    } catch { /* ignore */ }
    const newProb = failProbFromEmbedding(lastEmbedding);
    smoothRisk = newProb;
    set({
      taughtGood: nextGood,
      taughtBad: nextBad,
      score: Math.round(newProb),
      streak: 0,
      label: isGood ? 'Learned: Good Print' : 'Learned: Failure',
    });
    return true;
  },
  resetTeaching() {
    localStorage.removeItem(TAUGHT_KEY);
    if (baseP0) curP0 = new Float32Array(baseP0);
    if (baseP1) curP1 = new Float32Array(baseP1);
    smoothRisk = lastEmbedding ? failProbFromEmbedding(lastEmbedding) : 0;
    set({ taughtGood: 0, taughtBad: 0, score: Math.round(smoothRisk), streak: 0, label: 'Reset to default AI' });
  },
  async triggerTestAlert() {
    const alert: AiAlert = {
      id: `test-${Date.now()}`,
      kind: 'test',
      severity: 'warn',
      confidence: 95,
      title: 'Test Print Alert',
      message: 'PrintGuard AI is connected and sending alerts to Desktop + iPhone.',
      at: Date.now(),
    };
    playAlertBeep();
    set((s) => {
      const history = [alert, ...s.history].slice(0, 25);
      saveHistory(history);
      return { activeAlert: alert, score: 95, label: 'Test Alert', history };
    });
    await syncAlertToServer(alert, 95, get().enabled, 'Test Alert');
  },
}));

export function resetAiBaseline() {
  smoothRisk = 0;
  peakNozzleT0 = 0;
  peakNozzleT1 = 0;
  peakBed = 0;
  lastProgress = -1;
  lastProgressAt = 0;
}

async function raiseAlert(kind: AlertKind, severity: 'warn' | 'critical', confidence: number, title: string, message: string, isPrinting: boolean) {
  const now = Date.now();
  const st = useAiGuard.getState();
  if (st.activeAlert && st.activeAlert.kind === kind && now - lastAlertAt < 45_000) return;
  lastAlertAt = now;

  let autoPaused = false;
  if (st.autoPause && severity === 'critical' && isPrinting) {
    try {
      const r = await fetch('/w50/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-W50': '1' },
        body: JSON.stringify({ action: 'pause' }),
      });
      const j = (await r.json()) as { ok?: boolean };
      if (j.ok) autoPaused = true;
    } catch { /* ignore */ }
  }

  const alert: AiAlert = {
    id: `${kind}-${now}`,
    kind,
    severity,
    confidence: Math.round(confidence),
    title,
    message: autoPaused ? `${message} Print was auto-paused.` : message,
    at: now,
    autoPaused,
  };
  playAlertBeep();
  useAiGuard.setState((s) => {
    const history = [alert, ...s.history].slice(0, 25);
    saveHistory(history);
    return { activeAlert: alert, score: Math.round(confidence), label: title, history };
  });
  await syncAlertToServer(alert, confidence, st.enabled, title);
}

/** Run real PrintGuard ONNX neural network on the live camera frame. */
export async function analyzeCameraFrame(source: HTMLVideoElement | HTMLImageElement, isPrinting: boolean) {
  const st = useAiGuard.getState();
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  if (!st.enabled || !srcW || !srcH || inferBusy) return;

  inferBusy = true;
  try {
    const ready = await ensureModelLoaded();
    if (!ready || !ortSession || !ortMod) return;

    if (!workCanvas) {
      workCanvas = document.createElement('canvas');
      workCanvas.width = IMG_SIZE;
      workCanvas.height = IMG_SIZE;
    }
    const ctx = workCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    // Center-crop square or full frame resized to 224x224 for PrintGuard
    ctx.drawImage(source, 0, 0, srcW, srcH, 0, 0, IMG_SIZE, IMG_SIZE);
    const rgba = ctx.getImageData(0, 0, IMG_SIZE, IMG_SIZE).data;

    // NCHW float32 with ImageNet normalization
    const area = IMG_SIZE * IMG_SIZE;
    const input = new Float32Array(3 * area);
    for (let i = 0, p = 0; i < area; i++, p += 4) {
      input[i] = (rgba[p]! / 255 - MEAN[0]!) / STD[0]!;
      input[area + i] = (rgba[p + 1]! / 255 - MEAN[1]!) / STD[1]!;
      input[2 * area + i] = (rgba[p + 2]! / 255 - MEAN[2]!) / STD[2]!;
    }

    const tensor = new ortMod.Tensor('float32', input, [1, 3, IMG_SIZE, IMG_SIZE]);
    const out = await ortSession.run({ input: tensor });
    const outTensor = out['output'] ?? Object.values(out)[0];
    if (!outTensor) return;
    const emb = new Float32Array(outTensor.data as Float32Array);
    lastEmbedding = emb;

    let rawRisk = failProbFromEmbedding(emb);

    // Optional external Obico / PrintGuard ML endpoint
    if (st.externalUrl.trim()) {
      try {
        const blob = await new Promise<Blob | null>((r) => workCanvas!.toBlob(r, 'image/jpeg', 0.85));
        if (blob) {
          const fd = new FormData();
          fd.append('image', blob, 'frame.jpg');
          const res = await fetch(st.externalUrl.trim(), { method: 'POST', body: fd });
          if (res.ok) {
            const j = (await res.json()) as { detections?: Array<{ score?: number; confidence?: number }>; probability?: number; failure_prob?: number };
            const extProb = typeof j.probability === 'number' ? j.probability * 100
              : typeof j.failure_prob === 'number' ? j.failure_prob * 100
              : Math.max(0, ...(j.detections ?? []).map((d) => (d.score ?? d.confidence ?? 0) * 100));
            if (extProb > rawRisk) rawRisk = Math.min(100, extProb);
          }
        }
      } catch { /* ignore */ }
    }

    // Smooth with EMA so single passing frames don't jitter
    smoothRisk = smoothRisk === 0 ? rawRisk : smoothRisk * 0.65 + rawRisk * 0.35;
    const risk = Math.min(100, Math.max(0, smoothRisk));

    const thresh = st.sensitivity === 'high' ? 45 : st.sensitivity === 'low' ? 75 : 60;
    const needStreak = st.sensitivity === 'high' ? 2 : st.sensitivity === 'low' ? 6 : 4;

    const nextStreak = isPrinting && risk >= thresh ? st.streak + 1 : Math.max(0, st.streak - 1);
    const label = !isPrinting
      ? (risk >= thresh ? 'Idle (anomaly)' : 'Healthy (Idle)')
      : nextStreak >= needStreak
        ? 'Print Failure Detected!'
        : risk >= thresh * 0.75
          ? 'Watching closely…'
          : 'Healthy Print';

    useAiGuard.setState({ score: Math.round(risk), streak: nextStreak, label });
    void syncAlertToServer(useAiGuard.getState().activeAlert, risk, st.enabled, label);

    if (isPrinting && nextStreak >= needStreak) {
      await raiseAlert(
        'spaghetti',
        risk >= thresh + 12 ? 'critical' : 'warn',
        risk,
        'PrintGuard AI: Print Failure Detected',
        `Neural network detected a likely print failure (${Math.round(risk)}% confidence). Check the live camera.`,
        isPrinting,
      );
    }
  } finally {
    inferBusy = false;
  }
}

/** Check W50 printer telemetry for thermal drops or stalled progress during Printing. */
export function analyzeTelemetry(st: {
  ok?: boolean;
  state?: string;
  progress?: number;
  temps?: { T0: number; T1: number; B: number; C: number };
}) {
  const guard = useAiGuard.getState();
  if (!guard.enabled || !st.ok) return;
  const printing = st.state === 'Printing';
  if (!printing) {
    if (wasPrinting) {
      wasPrinting = false;
      resetAiBaseline();
    }
    return;
  }
  if (!wasPrinting) {
    wasPrinting = true;
    resetAiBaseline();
    lastProgress = st.progress ?? 0;
    lastProgressAt = Date.now();
  }

  const t0 = st.temps?.T0 ?? 0;
  const t1 = st.temps?.T1 ?? 0;
  const bed = st.temps?.B ?? 0;

  if (t0 > 175) peakNozzleT0 = Math.max(peakNozzleT0, t0);
  if (t1 > 175) peakNozzleT1 = Math.max(peakNozzleT1, t1);
  if (bed > 40) peakBed = Math.max(peakBed, bed);

  if (peakNozzleT0 > 180 && t0 < peakNozzleT0 - 15) {
    void raiseAlert('thermal', 'critical', 92, 'Left Nozzle Temp Drop', `Left nozzle dropped from ${peakNozzleT0.toFixed(0)}°C to ${t0.toFixed(0)}°C during print.`, true);
  } else if (peakNozzleT1 > 180 && t1 < peakNozzleT1 - 15) {
    void raiseAlert('thermal', 'critical', 92, 'Right Nozzle Temp Drop', `Right nozzle dropped from ${peakNozzleT1.toFixed(0)}°C to ${t1.toFixed(0)}°C during print.`, true);
  } else if (peakBed > 45 && bed < peakBed - 12) {
    void raiseAlert('thermal', 'warn', 85, 'Bed Temp Drop', `Heated bed dropped from ${peakBed.toFixed(0)}°C to ${bed.toFixed(0)}°C (warping / detachment risk).`, true);
  }

  const prog = st.progress ?? 0;
  if (Math.abs(prog - lastProgress) >= 0.5) {
    lastProgress = prog;
    lastProgressAt = Date.now();
  } else if (lastProgressAt > 0 && Date.now() - lastProgressAt > 18 * 60_000) {
    void raiseAlert('stalled', 'warn', 80, 'Print Appears Stalled', `Print progress has stayed at ${Math.round(prog)}% for over 18 minutes.`, true);
    lastProgressAt = Date.now();
  }
}
