import { useEffect, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { useSceneStore } from '../../store/useSceneStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { Button, FieldRow, SwitchInput } from '../../ui/primitives';
import {
  branchFromVersion, compareVersions, deleteVersion, makeShareLink, refreshVersions, restoreVersion, saveProjectFileWithHistory, saveVersion, useVersionStore,
  type CompareRow,
} from './versions';

const input = 'w-full min-w-0 rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px] outline-none focus:border-accent-hi';
const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Named versions of the whole scene: save, restore, branch, compare; plus sharing as a file or a link. */
export function VersionsPanel() {
  const { versions, branch, base, error } = useVersionStore();
  const count = useSceneStore((s) => s.objects.length);
  const busy = useAppStore((s) => !!s.busy);
  const embedPicture = useSettingsStore((s) => s.embedProjectPicture);
  const updateSettings = useSettingsStore((s) => s.update);
  const [name, setName] = useState('');
  const [branching, setBranching] = useState<{ id: string; name: string } | null>(null);
  const [pickA, setPickA] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ title: string; rows: CompareRow[]; trisA: number; trisB: number } | null>(null);
  const [link, setLink] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => void refreshVersions(), []);

  const compare = async (a: string, b: string | 'current') => {
    const na = versions.find((v) => v.id === a)?.name ?? a;
    const nb = b === 'current' ? 'current scene' : versions.find((v) => v.id === b)?.name ?? b;
    try {
      setDiff({ title: `${na} → ${nb}`, ...(await compareVersions(a, b)) });
    } catch (err) {
      useAppStore.getState().setError(`Compare failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    setPickA(null);
  };

  const share = async () => {
    try {
      const url = await makeShareLink();
      let copied = false;
      try {
        await navigator.clipboard.writeText(url);
        copied = true;
      } catch {
        /* clipboard blocked: the link is shown to copy by hand */
      }
      setLink({ ok: true, text: url });
      useAppStore.getState().setReady(`Share link ${copied ? 'copied' : 'ready'} (${(url.length / 1024).toFixed(1)} KB)`);
    } catch (err) {
      setLink({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="flex flex-col gap-1.5" data-testid="versions-panel">
      <p className="m-0 text-xs text-muted">
        Branch <b className="text-ink" data-testid="version-branch">{branch}</b>
        {base ? ` · based on “${versions.find((v) => v.id === base)?.name ?? '…'}”` : ''}
      </p>
      <div className="flex gap-1.5">
        <input aria-label="Version name" data-testid="version-name" placeholder={`Version ${versions.length + 1}`} value={name} onChange={(e) => setName(e.target.value)} className={input} />
        <Button variant="primary" className="shrink-0 whitespace-nowrap" disabled={!count || busy} data-testid="version-save" onClick={async () => { if (await saveVersion(name)) setName(''); }}>
          Save version
        </Button>
      </div>
      <FieldRow label="Embed a picture of the model" htmlFor="proj-embed-pic" hint="Thumbnail shown in the version list; off keeps saved versions smaller">
        <SwitchInput id="proj-embed-pic" checked={embedPicture} onChange={(v) => updateSettings({ embedProjectPicture: v })} />
      </FieldRow>
      {error && <p className="m-0 text-[12px] text-err">Version storage: {error}</p>}
      {pickA && <p className="m-0 text-[12px] text-warn">Pick the second version to compare (or “with current”).</p>}
      <ul className="m-0 flex max-h-[360px] list-none flex-col gap-1 overflow-y-auto p-0" data-testid="version-list">
        {versions.length === 0 && <li className="text-xs text-muted">No versions yet. Save one to keep this state of the whole scene.</li>}
        {versions.map((v) => (
          <li key={v.id} className={`flex gap-2 rounded-md border p-1.5 ${v.id === base ? 'border-accent-hi' : 'border-line'}`} data-testid="version-item">
            {v.thumbnail ? <img src={v.thumbnail} alt="" className="h-[50px] w-[80px] shrink-0 rounded bg-surface-3 object-cover" /> : <div className="h-[50px] w-[80px] shrink-0 rounded bg-surface-3" />}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="truncate text-[13px] font-semibold text-ink" title={v.name}>{v.name}</div>
              <div className="text-[11px] text-muted">
                {when(v.createdAt)} · <span className="rounded bg-surface-3 px-1">{v.branch}</span> · {v.objects.length} obj · {v.tris.toLocaleString()} tris
              </div>
              {branching?.id === v.id ? (
                <div className="flex gap-1">
                  <input aria-label="Branch name" autoFocus value={branching.name} onChange={(e) => setBranching({ id: v.id, name: e.target.value })} className={input} />
                  <Button className="!px-2 text-xs" onClick={async () => { if (await branchFromVersion(v.id, branching.name)) setBranching(null); }}>Create</Button>
                  <Button variant="ghost" className="!px-2 text-xs" onClick={() => setBranching(null)}>✕</Button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-1">
                  <Button className="!h-6 !px-2 text-xs" disabled={busy} onClick={() => void restoreVersion(v.id)}>Restore</Button>
                  <Button className="!h-6 !px-2 text-xs" onClick={() => setBranching({ id: v.id, name: `${v.name} branch` })}>Branch</Button>
                  <Button className="!h-6 !px-2 text-xs" onClick={() => (pickA && pickA !== v.id ? void compare(pickA, v.id) : setPickA(pickA === v.id ? null : v.id))} aria-pressed={pickA === v.id}>
                    {pickA && pickA !== v.id ? 'Compare with this' : 'Compare…'}
                  </Button>
                  {pickA === v.id && <Button className="!h-6 !px-2 text-xs" onClick={() => void compare(v.id, 'current')}>with current</Button>}
                  <Button variant="ghost" className="!h-6 !px-2 text-xs" aria-label={`Delete version ${v.name}`} onClick={() => void deleteVersion(v.id)}>Delete</Button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
      {diff && (
        <div className="rounded-md border border-line p-1.5" data-testid="version-diff">
          <div className="mb-1 flex items-center justify-between text-xs font-semibold text-ink">
            <span className="truncate">{diff.title}</span>
            <Button variant="ghost" className="!h-5 !px-1 text-xs" onClick={() => setDiff(null)} aria-label="Close compare">✕</Button>
          </div>
          <table className="w-full text-[11.5px]">
            <thead className="text-muted"><tr><th className="text-left font-normal">Object</th><th className="text-right font-normal">Before</th><th className="text-right font-normal">After</th><th className="text-right font-normal">Δ tris</th></tr></thead>
            <tbody>
              {diff.rows.map((r, i) => (
                <tr key={i} data-status={r.status} className={r.status === 'added' ? 'text-accent-hi' : r.status === 'removed' ? 'text-err' : r.status === 'changed' ? 'text-warn' : 'text-muted'}>
                  <td className="truncate">{r.name} <span className="text-faint">({r.status})</span></td>
                  <td className="text-right">{r.trisA ? r.trisA.toLocaleString() : '—'}</td>
                  <td className="text-right">{r.trisB ? r.trisB.toLocaleString() : '—'}</td>
                  <td className="text-right">{r.trisB - r.trisA > 0 ? '+' : ''}{(r.trisB - r.trisA).toLocaleString()}</td>
                </tr>
              ))}
              <tr className="font-semibold text-ink"><td>Total</td><td className="text-right">{diff.trisA.toLocaleString()}</td><td className="text-right">{diff.trisB.toLocaleString()}</td><td className="text-right">{diff.trisB - diff.trisA > 0 ? '+' : ''}{(diff.trisB - diff.trisA).toLocaleString()}</td></tr>
            </tbody>
          </table>
        </div>
      )}
      <p className="m-0 mt-2 text-xs font-bold uppercase tracking-[0.6px] text-muted">Share</p>
      <Button disabled={!count || busy} onClick={() => void saveProjectFileWithHistory()}>Save project file with all versions</Button>
      <Button disabled={!count || busy} data-testid="share-link" onClick={() => void share()}>Copy share link</Button>
      {link && (
        <FieldRow label={link.ok ? 'Link' : 'Too big'}>
          {link.ok ? (
            <input aria-label="Share link" data-testid="share-link-text" readOnly value={link.text} onFocus={(e) => e.target.select()} className={input} />
          ) : (
            <span className="text-[12px] text-err" data-testid="share-link-error">{link.text}</span>
          )}
        </FieldRow>
      )}
      <p className="m-0 text-xs text-muted">Versions live in this browser; the project file with all versions carries them to another computer. Links hold small projects only (up to 64 KB compressed).</p>
    </div>
  );
}
