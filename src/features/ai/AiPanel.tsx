import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { safeStorage } from '../../settings/safeStorage';
import { worldBox } from '../../scene/geometry';
import { Button, Segmented } from '../../ui/primitives';
import { ScadError, renderToObject } from '../generators/generate';
import { errorLines } from '../scad/scad';
import { openFiles } from '../../loaders/openFiles';
import { useSlicerStore } from '../../slicer/store';
import { checkPrintability, printerLine, type PrintTarget } from './printability';
import {
  fetchSwFile, getAiConfig, getSwStatus, listModels, plannedBBox, saveAiConfig, splitCode, streamDesign, streamSolidWorks,
  type AiConfig, type ChatMessage, type ModelInfo, type Provider, type SwStatus,
} from './aiClient';

const KEY = 'mesh-studio:ai';
type Mode = 'mesh' | 'solidworks';
interface Prefs {
  mode: Mode;
  provider: Provider;
  models: Record<Provider, string>;
  effort: string;
  autoFix: boolean;
  /** Use the local model when the chosen cloud provider cannot answer. */
  fallbackLocal: boolean;
}
const DEFAULTS: Prefs = {
  mode: 'mesh',
  provider: 'claude',
  models: { claude: 'claude-opus-5-5', gemini: '', local: '' },
  effort: 'medium',
  autoFix: true,
  fallbackLocal: false,
};
const load = (): Prefs => {
  try {
    const raw = JSON.parse((safeStorage.getItem(KEY) as string | null) ?? '{}') as Partial<Prefs>;
    const p: Prefs = { ...DEFAULTS, ...raw, models: { ...DEFAULTS.models, ...(raw.models ?? {}) } };
    if (!['claude', 'gemini', 'local'].includes(p.provider)) p.provider = 'claude';
    if (p.mode !== 'solidworks') p.mode = 'mesh';
    return p;
  } catch {
    return DEFAULTS;
  }
};

const PROVIDERS: Array<{ value: Provider; label: string }> = [
  { value: 'claude', label: 'Claude' },
  { value: 'gemini', label: 'Gemini' },
  { value: 'local', label: 'Local' },
];
const NAME: Record<Provider, string> = { claude: 'Claude', gemini: 'Gemini', local: 'the local model' };
const ENV: Record<Provider, string> = { claude: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY', local: 'MESH_LOCAL_AI_KEY' };
const FALLBACK_CLAUDE: ModelInfo[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
];
const CAD_FILE = /\.(stl|step|stp|3mf|obj)$/i;

interface Item { kind: 'user' | 'bot' | 'sys'; text: string; pills?: string[] }

const EXAMPLES = [
  'Wall bracket for a 32 mm pipe: U-clamp, 5 mm thick, 20 mm wide, two M4 countersunk screw holes 50 mm apart.',
  'Enclosure for an ESP32 DevKit (51.5 x 28.3 mm board) with a USB cutout on one short side, 2 mm walls.',
  'Holder for 12 hex screwdriver bits (1/4 inch) in 3 rows of 4, 10 mm spacing.',
];

const sel = 'rounded border border-line bg-surface-2 px-1 py-0.5 text-xs';
const field = 'min-w-0 flex-1 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-xs';
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The printer, nozzle and first filament chosen in the Slice tab: what the designer designs for. */
function printTarget(): PrintTarget {
  const s = useSlicerStore.getState();
  const pr = s.printer();
  const mat = s.allMaterials().find((m) => m.id === s.slots[0]?.material);
  return { name: `${pr.brand} ${pr.model}`, bed: pr.bed, height: pr.height, nozzle: s.nozzle || pr.nozzle, filament: mat?.name };
}

/** AI designer: describe a part and get an editable OpenSCAD generator (Claude, Gemini or a local model), or have Claude build it in SolidWorks. */
export function AiPanel() {
  const [prefs, setPrefs] = useState<Prefs>(load);
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [configError, setConfigError] = useState('');
  const [models, setModels] = useState<Record<Provider, ModelInfo[]>>({ claude: FALLBACK_CLAUDE, gemini: [], local: [] });
  const [modelsNote, setModelsNote] = useState('');
  const [keyDraft, setKeyDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const [sw, setSw] = useState<SwStatus | null>(null);
  const [prompt, setPrompt] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState('');
  const [files, setFiles] = useState<string[]>([]);
  const messages = useRef<ChatMessage[]>([]);
  const abort = useRef<AbortController | null>(null);
  const target = useSceneStore((s) => (s.selectedIds.length === 1 ? selectedObjects(s)[0] : undefined));
  // SolidWorks builds run on Claude (tool use); the mesh designer uses the chosen provider.
  const provider: Provider = prefs.mode === 'solidworks' ? 'claude' : prefs.provider;
  const set = (p: Partial<Prefs>) => setPrefs((x) => ({ ...x, ...p }));
  const setModel = (p: Provider, id: string) => setPrefs((x) => ({ ...x, models: { ...x.models, [p]: id } }));
  const say = (it: Item) => setItems((x) => [...x, it]);

  useEffect(() => {
    void safeStorage.setItem(KEY, JSON.stringify(prefs));
  }, [prefs]);

  const refreshConfig = useCallback(async () => {
    try {
      const c = await getAiConfig();
      setConfig(c);
      setUrlDraft(c.local.baseUrl);
      setConfigError('');
    } catch (err) {
      setConfigError(msg(err));
    }
  }, []);
  useEffect(() => { void refreshConfig(); }, [refreshConfig]);

  const refreshModels = useCallback(async (p: Provider) => {
    setModelsNote('');
    try {
      const list = await listModels(p);
      setModels((m) => ({ ...m, [p]: list.length || p !== 'claude' ? list : FALLBACK_CLAUDE }));
      if (!list.length) setModelsNote(p === 'local' ? 'The local server lists no models. Pull one first (for example: ollama pull qwen2.5-coder).' : 'No models were listed for this key.');
      setPrefs((x) => (x.models[p] || !list[0] ? x : { ...x, models: { ...x.models, [p]: list[0].id } }));
    } catch (err) {
      setModelsNote(msg(err));
    }
  }, []);
  // Claude has a known list; Gemini models are listed once a key is there; local models on Refresh.
  useEffect(() => {
    if (!config) return;
    if (provider === 'claude' && config.claude.hasKey) void refreshModels('claude');
    if (provider === 'gemini' && config.gemini.hasKey) void refreshModels('gemini');
  }, [config, provider, refreshModels]);

  useEffect(() => {
    if (prefs.mode !== 'solidworks') return;
    getSwStatus().then((s) => { setSw(s); setFiles(s.files); }).catch((err) => setConfigError(msg(err)));
  }, [prefs.mode]);

  const saveKey = async (value: string) => {
    try {
      setConfig(await saveAiConfig({ [`${provider}Key`]: value }));
      setKeyDraft('');
      if (value && provider !== 'local') void refreshModels(provider);
    } catch (err) {
      setConfigError(msg(err));
    }
  };
  const saveUrl = async () => {
    try {
      setConfig(await saveAiConfig({ localBaseUrl: urlDraft.trim() }));
      void refreshModels('local');
    } catch (err) {
      setConfigError(msg(err));
    }
  };

  const turn = async (budget: number, name: string, signal: AbortSignal, checkPrint = true): Promise<void> => {
    let reply;
    try {
      reply = await streamDesign(
        messages.current,
        { provider, model: prefs.models[provider], effort: prefs.effort, fallbackLocal: provider !== 'local' && prefs.fallbackLocal, localModel: prefs.models.local },
        (t) => setLive(splitCode(t).notes.slice(-600)),
        (note) => say({ kind: 'sys', text: note }),
        signal,
      );
    } catch (err) {
      messages.current.pop();
      if (!signal.aborted) say({ kind: 'sys', text: `AI error: ${msg(err)}` });
      return;
    } finally {
      setLive('');
    }
    messages.current.push({ role: 'assistant', content: reply.text || '(empty)' });
    const { notes, code } = splitCode(reply.text);
    const pills = [`${(reply.inputTokens / 1000).toFixed(1)}k in / ${(reply.outputTokens / 1000).toFixed(1)}k out`];
    if (!code) {
      say({ kind: 'bot', text: notes, pills: [...pills, 'No code in the answer'] });
      return;
    }
    try {
      const obj = await renderToObject(name, code, {});
      useSceneStore.getState().addObjects(`AI: ${name}`, [obj]);
      const planned = plannedBBox(code);
      const b = worldBox(obj);
      const got = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
      const bad = !!planned && planned.some((v, i) => Math.abs(got[i]! - v) > Math.max(0.6, v * 0.02));
      const printer = printTarget();
      const report = checkPrintability(obj, printer);
      say({
        kind: 'bot', text: notes,
        pills: [...pills, 'Rendered', ...(planned ? [bad ? 'Size differs from the plan' : 'Size matches the plan'] : []),
          report.issues.length ? `${report.issues.length} print issue${report.issues.length > 1 ? 's' : ''}` : `Printable on ${printer.name}`],
      });
      if (report.issues.length) say({ kind: 'sys', text: `Design for printing (${report.facts.join(', ')}):\n- ${report.issues.join('\n- ')}` });
      // The size check always asks for a fix; printing problems are sent back once per request so an unavoidable overhang cannot loop.
      const problems = [
        ...(bad ? [`The rendered bounding box is ${got.map((v) => v.toFixed(2)).join(' x ')} mm but you planned ${planned!.join(' x ')} mm.`] : []),
        ...(checkPrint ? report.issues : []),
      ];
      if (problems.length && prefs.autoFix && budget > 0 && !signal.aborted) {
        messages.current.push({ role: 'user', content: `[Automatic check from Mesh Studio] ${problems.join('\n')}\nFix the model and send the complete corrected code.` });
        await turn(budget - 1, name, signal, checkPrint && !report.issues.length);
      }
    } catch (err) {
      const log = err instanceof ScadError ? err.log : [String(err)];
      say({ kind: 'bot', text: notes, pills: [...pills, 'Compile failed'] });
      if (prefs.autoFix && budget > 0 && !signal.aborted) {
        const errs = errorLines(log);
        messages.current.push({ role: 'user', content: `[Automatic check from Mesh Studio] OpenSCAD failed to render your code. Errors:\n${(errs.length ? errs : log.slice(-12)).join('\n')}\nFix the problem and send the complete corrected code.` });
        await turn(budget - 1, name, signal, checkPrint);
      }
    }
  };

  const runSolidWorks = async (text: string, signal: AbortSignal) => {
    let steps = 0;
    let last = '';
    try {
      const r = await streamSolidWorks(text, { model: prefs.models.claude, effort: prefs.effort }, {
        onText: (t) => { last = t; setLive(t.slice(-600)); },
        onTool: (name, state, detail) => {
          if (state === 'run') steps++;
          if (state === 'fail') say({ kind: 'sys', text: `${name.replace(/^solidworks_/, '')} failed: ${detail ?? 'no detail'}` });
        },
        onNotice: (t) => say({ kind: 'sys', text: t }),
      }, signal);
      setFiles(r.files);
      say({ kind: 'bot', text: last || 'SolidWorks build finished.', pills: [`${steps} SolidWorks steps`, `${(r.inputTokens / 1000).toFixed(1)}k in / ${(r.outputTokens / 1000).toFixed(1)}k out`] });
    } catch (err) {
      if (last) say({ kind: 'bot', text: last });
      if (!signal.aborted) say({ kind: 'sys', text: `SolidWorks: ${msg(err)}` });
    } finally {
      setLive('');
    }
  };

  const send = async () => {
    const text = prompt.trim();
    if (!text || busy) return;
    const ac = new AbortController();
    abort.current = ac;
    say({ kind: 'user', text });
    setPrompt('');
    setBusy(true);
    useAppStore.getState().setLoading(prefs.mode === 'solidworks' ? 'SolidWorks build' : 'AI design');
    try {
      if (prefs.mode === 'solidworks') {
        await runSolidWorks(text, ac.signal);
      } else {
        let full = `${text}\n\n${printerLine(printTarget())}`;
        if (target?.source.kind === 'generator' && target.source.scad) {
          full += `\n\nStart from this existing OpenSCAD model (current parameter overrides: ${JSON.stringify(target.source.scad.defines)}):\n\`\`\`openscad\n${target.source.scad.code}\n\`\`\``;
        }
        messages.current.push({ role: 'user', content: full });
        await turn(3, text.split(/\s+/).slice(0, 5).join(' '), ac.signal);
      }
    } finally {
      abort.current = null;
      setBusy(false);
      useAppStore.getState().setReady(ac.signal.aborted ? 'AI stopped' : 'AI turn finished');
    }
  };

  const stop = () => {
    abort.current?.abort();
    say({ kind: 'sys', text: 'Stopped.' });
  };

  const importFile = async (name: string) => {
    try {
      await openFiles([await fetchSwFile(name)]);
    } catch (err) {
      say({ kind: 'sys', text: `Could not open ${name}: ${msg(err)}` });
    }
  };

  const keyState = config?.[provider];
  const keyLine = !config
    ? 'Key status unknown'
    : keyState?.source === 'env'
      ? `Key from ${ENV[provider]}`
      : keyState?.hasKey
        ? 'Key saved on this PC'
        : provider === 'local'
          ? 'No key (most local servers need none)'
          : 'No key yet';
  const modelList = models[provider];
  const current = prefs.models[provider];
  const swBlocked = prefs.mode === 'solidworks' && !!sw && (!sw.solidworks || !sw.pywin32);
  const cadFiles = files.filter((f) => CAD_FILE.test(f));

  return (
    <div className="flex flex-col gap-2" data-testid="ai-panel">
      <Segmented<Mode> label="What the AI makes" value={prefs.mode} onChange={(mode) => set({ mode })} options={[{ value: 'mesh', label: 'Mesh part' }, { value: 'solidworks', label: 'SolidWorks part' }]} />
      {prefs.mode === 'mesh' ? (
        <div className="flex flex-col gap-1">
          <Segmented<Provider> label="AI provider" value={prefs.provider} onChange={(p) => set({ provider: p })} options={PROVIDERS} />
          {prefs.provider === 'local' && <p className="m-0 text-[11.5px] text-muted">Runs on your own model server (Ollama, LM Studio…). Nothing leaves this PC.</p>}
        </div>
      ) : (
        <p className="m-0 text-[11.5px] text-muted" data-testid="sw-note">
          Claude builds the part feature by feature in SolidWorks on this PC, then saves it with an STL you can open here.
          {sw && !sw.solidworks && <span className="block text-warn">SolidWorks is not installed on this PC, so this mode can't run here.</span>}
          {sw && sw.solidworks && !sw.pywin32 && <span className="block text-warn">The SolidWorks link (pywin32) is missing from this build.</span>}
        </p>
      )}

      <details>
        <summary className="cursor-pointer text-[12.5px] font-bold text-muted">AI settings · {provider === 'local' ? 'Local model' : NAME[provider]}</summary>
        <div className="mt-1.5 flex flex-col gap-1.5 text-xs" data-testid="ai-settings">
          {configError && <p className="m-0 text-[11.5px] text-warn" role="alert">{configError}</p>}
          <label className="flex flex-col gap-0.5">Model
            <span className="flex gap-1">
              {modelList.length ? (
                <select aria-label="Model" value={current} onChange={(e) => setModel(provider, e.target.value)} className={`${sel} min-w-0 flex-1`}>
                  {current && !modelList.some((m) => m.id === current) && <option value={current}>{current}</option>}
                  {provider === 'local' && <option value="">First model on the server</option>}
                  {modelList.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              ) : (
                <input aria-label="Model" value={current} onChange={(e) => setModel(provider, e.target.value)} placeholder={provider === 'local' ? 'First model on the server' : 'Press Refresh to list models'} className={field} />
              )}
              <Button variant="ghost" onClick={() => void refreshModels(provider)}>Refresh</Button>
            </span>
          </label>
          {modelsNote && <p className="m-0 text-[11.5px] text-muted" data-testid="ai-models-note">{modelsNote}</p>}
          {provider === 'claude' && (
            <label className="flex flex-col gap-0.5">Thinking effort
              <select aria-label="Thinking effort" value={prefs.effort} onChange={(e) => set({ effort: e.target.value })} className={sel}>
                <option value="low">Low (fastest)</option><option value="medium">Medium</option><option value="high">High</option><option value="xhigh">Extra high</option><option value="max">Max (slowest)</option>
              </select>
            </label>
          )}
          {provider === 'local' && (
            <label className="flex flex-col gap-0.5">Local server address
              <span className="flex gap-1">
                <input aria-label="Local server address" value={urlDraft} disabled={config?.local.baseUrlFromEnv} onChange={(e) => setUrlDraft(e.target.value)} placeholder="http://127.0.0.1:11434/v1" className={field} />
                <Button variant="ghost" disabled={!!config?.local.baseUrlFromEnv || urlDraft.trim() === config?.local.baseUrl} onClick={() => void saveUrl()}>Save</Button>
              </span>
              <span className="text-[11px] text-faint">OpenAI-compatible. Ollama: http://127.0.0.1:11434/v1 · LM Studio: http://127.0.0.1:1234/v1{config?.local.baseUrlFromEnv ? ' · set by MESH_LOCAL_AI_URL' : ''}</span>
            </label>
          )}
          <label className="flex flex-col gap-0.5">{NAME[provider] === 'the local model' ? 'Local server' : NAME[provider]} API key{provider === 'local' ? ' (optional)' : ''}
            <span className="flex gap-1">
              <input type="password" autoComplete="off" aria-label={`${provider} API key`} value={keyDraft} disabled={keyState?.source === 'env'} onChange={(e) => setKeyDraft(e.target.value)} placeholder={keyState?.hasKey ? '•••••••• (saved)' : 'Paste the key'} className={field} />
              <Button variant="ghost" disabled={!keyDraft.trim()} onClick={() => void saveKey(keyDraft.trim())}>Save</Button>
              {keyState?.source === 'file' && <Button variant="ghost" onClick={() => void saveKey('')}>Remove</Button>}
            </span>
            <span className="text-[11px] text-faint" data-testid="ai-key-state">{keyLine}. Keys stay in the Mesh Studio folder on this PC; the page never reads them back.</span>
          </label>
          {prefs.mode === 'mesh' && provider !== 'local' && (
            <label className="flex items-center gap-2"><input type="checkbox" checked={prefs.fallbackLocal} onChange={(e) => set({ fallbackLocal: e.target.checked })} /> Use the local model if {NAME[provider]} can't answer</label>
          )}
          {prefs.mode === 'mesh' && <label className="flex items-center gap-2"><input type="checkbox" checked={prefs.autoFix} onChange={(e) => set({ autoFix: e.target.checked })} /> Auto-fix compile errors and size mismatches</label>}
        </div>
      </details>

      {items.length === 0 && (
        <div className="flex flex-col gap-1">
          {EXAMPLES.map((e) => (
            <button key={e} type="button" onClick={() => setPrompt(e)} className="rounded-ui-sm border border-line bg-surface-2 px-2 py-1.5 text-left text-xs text-muted hover:text-ink">{e}</button>
          ))}
        </div>
      )}
      <div className="flex max-h-72 flex-col gap-1.5 overflow-y-auto" aria-live="polite" data-testid="ai-log">
        {items.map((it, i) => (
          <div key={i} className={`rounded-ui-sm px-2.5 py-1.5 text-[12.5px] ${it.kind === 'user' ? 'self-end bg-surface-3' : it.kind === 'sys' ? 'border border-dashed border-line-strong text-muted' : 'border border-line bg-surface-2'}`}>
            <div className="whitespace-pre-wrap">{it.text.length > 1200 ? it.text.slice(0, 1200) + '…' : it.text}</div>
            {it.pills && <div className="mt-1 flex flex-wrap gap-1">{it.pills.map((p) => <span key={p} className="rounded-full bg-surface-3 px-2 py-0.5 text-[11px] text-muted">{p}</span>)}</div>}
          </div>
        ))}
        {live && <div className="whitespace-pre-wrap rounded-ui-sm border border-line bg-surface-2 px-2.5 py-1.5 text-[12px] text-muted">{live}</div>}
      </div>
      {prefs.mode === 'solidworks' && cadFiles.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="sw-files">
          <span className="text-[11.5px] font-bold text-muted">Files from SolidWorks</span>
          {cadFiles.map((f) => (
            <Button key={f} variant="ghost" className="justify-start" onClick={() => void importFile(f)}>Open {f} here</Button>
          ))}
        </div>
      )}
      <textarea aria-label="Describe the part" value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && void send()} placeholder={prefs.mode === 'mesh' && target?.source.kind === 'generator' ? `Change “${target.name}”…` : 'Describe the part with the sizes you know'} className="min-h-20 w-full resize-y rounded-ui-sm border border-line bg-surface-2 p-2 text-[13px] outline-none focus:border-accent-hi" />
      <div className="flex gap-1.5">
        <Button variant="ghost" disabled={busy} onClick={() => { messages.current = []; setItems([]); }}>New chat</Button>
        {busy ? (
          <Button className="flex-1" onClick={stop} data-testid="ai-stop">Stop</Button>
        ) : (
          <Button variant="primary" className="flex-1" disabled={!prompt.trim() || swBlocked} onClick={() => void send()}>{prefs.mode === 'solidworks' ? 'Build in SolidWorks' : 'Design it'}</Button>
        )}
      </div>
    </div>
  );
}
