import { useEffect, useRef, useState } from 'react';
import { Ico } from '../../ui/Ico';
import { SwitchInput } from '../../ui/primitives';
import { addons, installAddon, removeAddon, runScript, setAddonEnabled } from '../addons/api';
import { SAMPLE_SCRIPT } from '../addons/builtin';
import { useStudio } from '../store';

const cx = (...p: Array<string | false | null | undefined>) => p.filter(Boolean).join(' ');

const TEMPLATE = `// @name My Add-on
// @description What it does
// @category Add Mesh
// @version 1.0
// @author You
api.addOperator({
  id: 'my-op', label: 'My object', menu: 'Add',
  params: [{ key: 'size', label: 'Size (mm)', type: 'number', default: 10, min: 1, max: 1000 }],
  run(v, api) {
    const mesh = api.mesh.primitive('cube', { size: v.size });
    api.objects.add('My object', mesh, { position: api.scene.cursor() });
  },
});
`;

/** Preferences ▸ Add-ons, plus a script editor (Blender's Text editor + Run Script). */
export function AddonManager() {
  const open = useStudio((s) => s.addonsOpen);
  useStudio((s) => s.addonsVersion);
  const [tab, setTab] = useState<'addons' | 'script'>('addons');
  const [code, setCode] = useState(() => { try { return localStorage.getItem('mesh-studio:studio-script') ?? SAMPLE_SCRIPT; } catch { return SAMPLE_SCRIPT; } });
  const [out, setOut] = useState<string | null>(null);
  const [view, setView] = useState<string | null>(null);
  const [paste, setPaste] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { try { localStorage.setItem('mesh-studio:studio-script', code); } catch { /* ignore */ } }, [code]);
  if (!open) return null;
  const close = () => useStudio.setState({ addonsOpen: false });
  const run = () => {
    try {
      const r = runScript(code, 'script');
      setOut(r === undefined ? 'Done.' : `Result: ${JSON.stringify(r)}`);
    } catch (e) {
      setOut(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const install = (src: string) => {
    const a = installAddon(src);
    setOut(a.error ? `Installed "${a.name}" but it failed: ${a.error}` : `Installed "${a.name}".`);
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onMouseDown={close} data-testid="addon-manager">
      <div role="dialog" aria-modal="true" aria-label="Add-ons" className="flex h-[78vh] w-[860px] max-w-[95vw] flex-col rounded-lg border border-line-strong bg-surface shadow-2xl" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-1 border-b border-line px-3 py-2">
          {(['addons', 'script'] as const).map((t) => (
            <button key={t} type="button" data-testid={`addon-tab-${t}`} onClick={() => setTab(t)} className={cx('rounded-md px-3 py-1 text-[13px] font-bold', tab === t ? 'bg-accent text-white' : 'text-muted hover:text-ink')}>{t === 'addons' ? 'Add-ons' : 'Script editor'}</button>
          ))}
          <div className="flex-1" />
          <button type="button" className="px-2 text-[15px] text-muted hover:text-ink" onClick={close} aria-label="Close"><Ico name="close" size={16} /></button>
        </div>
        {tab === 'addons' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-2 border-b border-line px-3 py-2">
              <button type="button" className="rounded border border-accent bg-accent px-3 py-1 text-[12px] font-bold text-white" onClick={() => fileRef.current?.click()}>Install from file (.js)…</button>
              <button type="button" className="rounded border border-line bg-surface-2 px-3 py-1 text-[12px] font-bold" onClick={() => setPaste(TEMPLATE)} data-testid="addon-new">New add-on…</button>
              <span className="text-[11.5px] text-muted">Add-ons are JavaScript using the Studio API (Blender's Python add-ons cannot run in a browser).</span>
              <input ref={fileRef} type="file" accept=".js,.txt" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) install(await f.text()); }} />
            </div>
            {paste !== null && (
              <div className="border-b border-line p-3">
                <textarea value={paste} onChange={(e) => setPaste(e.target.value)} spellCheck={false} className="h-56 w-full rounded border border-line bg-page p-2 font-mono text-[12px]" data-testid="addon-source" />
                <div className="mt-1 flex gap-2">
                  <button type="button" className="rounded border border-accent bg-accent px-3 py-1 text-[12px] font-bold text-white" onClick={() => { install(paste); setPaste(null); }} data-testid="addon-install">Install</button>
                  <button type="button" className="rounded border border-line bg-surface-2 px-3 py-1 text-[12px] font-bold" onClick={() => setPaste(null)}>Cancel</button>
                </div>
              </div>
            )}
            {out && <p className="m-0 border-b border-line px-3 py-1.5 font-mono text-[12px] text-accent-hi">{out}</p>}
            <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-2" data-testid="addon-list">
              {addons.list.map((a) => (
                <li key={a.id} className="mb-1.5 rounded-md border border-line bg-surface-2 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <SwitchInput checked={a.enabled} onChange={(v) => setAddonEnabled(a.id, v)} label={`Enable ${a.name}`} />
                    <span className="text-[13px] font-bold">{a.name}</span>
                    <span className="rounded bg-surface-3 px-1.5 text-[10.5px] text-muted">{a.category}</span>
                    <span className="text-[11px] text-muted">v{a.version}{a.author ? ` · ${a.author}` : ''}{a.builtin ? ' · built-in' : ''}</span>
                    <div className="flex-1" />
                    <button type="button" className="text-[12px] text-muted hover:text-ink" onClick={() => setView(view === a.id ? null : a.id)}>{view === a.id ? 'Hide code' : 'Code'}</button>
                    {!a.builtin && <button type="button" className="text-[12px] text-muted hover:text-err" onClick={() => removeAddon(a.id)}>Remove</button>}
                  </div>
                  {a.description && <p className="m-0 mt-0.5 text-[12px] text-muted">{a.description}</p>}
                  {a.error && <p className="m-0 mt-0.5 text-[12px] text-err">Error: {a.error}</p>}
                  {view === a.id && <pre className="mt-1 max-h-60 overflow-auto rounded bg-page p-2 text-[11px] leading-snug">{a.source}</pre>}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col p-3">
            <textarea value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} className="min-h-0 w-full flex-1 resize-none rounded border border-line bg-page p-2 font-mono text-[12.5px] leading-snug" data-testid="script-code" />
            <div className="mt-2 flex items-center gap-2">
              <button type="button" className="rounded border border-accent bg-accent px-4 py-1 text-[12.5px] font-bold text-white" onClick={run} data-testid="script-run">Run script</button>
              <button type="button" className="rounded border border-line bg-surface-2 px-3 py-1 text-[12px] font-bold" onClick={() => setCode(SAMPLE_SCRIPT)}>Example</button>
              <button type="button" className="rounded border border-line bg-surface-2 px-3 py-1 text-[12px] font-bold" onClick={() => install(code)} title="Turn this script into an add-on (needs an @name header and api.addOperator)">Install as add-on</button>
              {out && <span className="font-mono text-[12px] text-accent-hi" data-testid="script-out">{out}</span>}
            </div>
            <details className="mt-2 text-[11.5px] text-muted">
              <summary className="cursor-pointer font-bold">API reference</summary>
              <pre className="mt-1 max-h-48 overflow-auto rounded bg-page p-2 leading-snug">{`api.mesh.make(verts, faces)        api.mesh.primitive('cube'|'uvsphere'|…, params)
api.mesh.join([meshes])           api.mesh.transform(mesh, (x,y,z,i) => [x,y,z])
api.mesh.ops.*                     (extrudeFaces, inset, bevelEdges, subdivide, …)
api.objects.add(name, mesh, {position, rotation, scale, smooth, material}) → id
api.objects.get(id) / list() / selected() / active() / select(ids) / update(id, patch) / remove(id) / duplicate(id, patch)
api.modifiers.add(objId, 'subsurf'|'mirror'|'array'|…, params)
api.materials.add({name, color, metalness, roughness, …}) → id   api.materials.assign(objId, matId, slot)
api.anim.key(objId, 'position.2', frame, value, 'bezier'|'linear'|'constant')   api.anim.frame(f)   api.anim.range(start, end, fps)
api.scene.cursor() / setCursor(p) / render(patch) / world(patch)
api.ops.list() / run('mesh.extrude' …)     api.ui.message(text)
api.util.matrixOf(id) / apply(m, p) / random(seed) / noise3(seed)
api.addOperator({ id, label, menu, key, params: [{key,label,type:'number'|'int'|'bool'|'enum',default,min,max}], run(values, api) })`}</pre>
            </details>
          </div>
        )}
      </div>
    </div>
  );
}
