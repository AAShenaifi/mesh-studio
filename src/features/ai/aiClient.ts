// Client for the AI designer backend in the desktop app (ai_backend.py / sw_bridge.py, /api/ai/*).
// Keys stay on the PC's local server; the page only learns whether each one is set.

export type Provider = 'claude' | 'gemini' | 'local';
export type ContentBlock = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

export interface StreamResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

type KeyState = { hasKey: boolean; source: 'env' | 'file' | null };
export interface AiConfig {
  claude: KeyState;
  gemini: KeyState;
  local: KeyState & { baseUrl: string; baseUrlFromEnv: boolean };
}
export interface ModelInfo { id: string; label: string }
export interface SwStatus { pywin32: boolean; solidworks: boolean; claudeKey: boolean; workspace: string; tools: boolean; files: string[] }

/** Events from the backend stream (Claude-style deltas plus Mesh Studio's own). */
interface Ev {
  type: string;
  delta?: { type: string; text?: string };
  message?: { usage?: { input_tokens?: number } };
  usage?: { output_tokens?: number };
  error?: { message?: string };
  text?: string;
  name?: string;
  ok?: boolean;
  detail?: string;
  files?: string[];
}

export const NOT_HERE = 'The AI designer runs through the Mesh Studio desktop app (its local server answers /api/ai). Open it from MeshStudio.exe, or run server.py on port 8765 next to the dev server.';

async function failure(res: Response): Promise<Error> {
  if (res.status === 404 || res.status === 502 || res.status === 504) return new Error(NOT_HERE);
  if (res.status === 403) return new Error('The AI designer works only on this PC, not through phone or LAN access.');
  try {
    const j = (await res.json()) as { error?: string };
    if (j.error) return new Error(j.error);
  } catch { /* not JSON */ }
  return new Error(`Request failed (${res.status})`);
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error(NOT_HERE);
  }
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

export const getAiConfig = () => json<AiConfig & { ok: boolean }>('/api/ai/config');

/** Set or clear (empty string) keys and the local model address. Keys are never read back. */
export async function saveAiConfig(patch: Partial<{ claudeKey: string; geminiKey: string; localKey: string; localBaseUrl: string }>): Promise<AiConfig> {
  const r = await json<AiConfig & { ok: boolean; error?: string }>('/api/ai/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
  if (!r.ok) throw new Error(r.error ?? 'Could not save the AI settings.');
  return r;
}

export async function listModels(provider: Provider): Promise<ModelInfo[]> {
  const r = await json<{ ok: boolean; models: ModelInfo[]; error?: string }>(`/api/ai/models?provider=${provider}`);
  if (!r.ok) throw new Error(r.error ?? 'Could not list the models.');
  return r.models;
}

export const getSwStatus = () => json<SwStatus & { ok: boolean }>('/api/ai/solidworks/status');

export async function fetchSwFile(name: string): Promise<File> {
  const res = await fetch(`/api/ai/solidworks/file?name=${encodeURIComponent(name)}`);
  if (!res.ok) throw await failure(res);
  return new File([await res.arrayBuffer()], name);
}

/** POSTs and reads the server-sent events until the stream ends. */
async function stream(url: string, body: unknown, on: (ev: Ev) => void, signal?: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error(NOT_HERE);
  }
  if (!res.ok) throw await failure(res);
  if (!res.body) throw new Error('Empty response');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.search(/\r?\n\r?\n/)) > -1) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
      const data = chunk.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
      if (!data) continue;
      let ev: Ev;
      try { ev = JSON.parse(data) as Ev; } catch { continue; }
      if (ev.type === 'error') throw new Error(ev.error?.message ?? 'Stream error');
      on(ev);
    }
  }
}

export interface DesignOpts {
  provider: Provider;
  model: string;
  effort: string;
  /** Let the backend use the local model when the cloud provider cannot answer. */
  fallbackLocal: boolean;
  localModel: string;
}

/** Streams one designer reply. `onDelta` gets the running text; `onNotice` gets backend notes (e.g. "using the local model"). */
export async function streamDesign(
  messages: ChatMessage[],
  opts: DesignOpts,
  onDelta: (text: string) => void,
  onNotice: (text: string) => void,
  signal?: AbortSignal,
): Promise<StreamResult> {
  const out: StreamResult = { text: '', inputTokens: 0, outputTokens: 0 };
  await stream('/api/ai/design', { messages, ...opts }, (ev) => {
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
      out.text += ev.delta.text ?? '';
      onDelta(out.text);
    } else if (ev.type === 'message_start') out.inputTokens = ev.message?.usage?.input_tokens ?? out.inputTokens;
    else if (ev.type === 'message_delta') out.outputTokens = ev.usage?.output_tokens ?? out.outputTokens;
    else if (ev.type === 'notice' && ev.text) onNotice(ev.text);
  }, signal);
  return out;
}

export interface SwEvents {
  onText: (text: string) => void;
  onTool: (name: string, state: 'run' | 'ok' | 'fail', detail?: string) => void;
  onNotice: (text: string) => void;
}

/** Runs a SolidWorks build (Claude + SolidWorks tools on this PC). Resolves with the files in the SolidWorks folder. */
export async function streamSolidWorks(prompt: string, opts: { model: string; effort: string }, on: SwEvents, signal?: AbortSignal): Promise<{ files: string[]; inputTokens: number; outputTokens: number }> {
  const r = { files: [] as string[], inputTokens: 0, outputTokens: 0 };
  let text = '';
  await stream('/api/ai/solidworks', { prompt, ...opts }, (ev) => {
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
      text += ev.delta.text ?? '';
      on.onText(text);
    } else if (ev.type === 'tool' && ev.name) on.onTool(ev.name, 'run');
    else if (ev.type === 'tool_done' && ev.name) on.onTool(ev.name, ev.ok ? 'ok' : 'fail', ev.detail);
    else if (ev.type === 'notice' && ev.text) on.onNotice(ev.text);
    else if (ev.type === 'files') r.files = ev.files ?? [];
    else if (ev.type === 'message_start') r.inputTokens = ev.message?.usage?.input_tokens ?? 0;
    else if (ev.type === 'message_delta') r.outputTokens = ev.usage?.output_tokens ?? 0;
  }, signal);
  return r;
}

/** Splits a reply into prose notes and the last fenced OpenSCAD block. */
export function splitCode(text: string): { notes: string; code: string | null; open: boolean } {
  const re = /```(?:openscad|scad)?[^\n]*\n([\s\S]*?)(```|$)/gi;
  let m: RegExpExecArray | null;
  let last: RegExpExecArray | null = null;
  while ((m = re.exec(text))) last = m;
  if (!last) return { notes: text, code: null, open: false };
  const notes = (text.slice(0, last.index) + text.slice(last.index + last[0].length)).trim();
  return { notes, code: last[2] === '```' ? last[1]! : null, open: last[2] !== '```' };
}

/** `// @bbox [x, y, z]` planned size in the code, if the model states one. */
export const plannedBBox = (code: string): [number, number, number] | null => {
  const m = /@bbox\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/.exec(code);
  return m ? [+m[1]!, +m[2]!, +m[3]!] : null;
};
