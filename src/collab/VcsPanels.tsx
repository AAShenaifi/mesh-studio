// Cloud ▸ Versions (branches, version graph, merge, compare) and Cloud ▸ Release (part numbers,
// revisions, release candidates, property cards, where used, BOM).
import { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import { useSceneStore } from '../store/useSceneStore';
import { Button, FieldRow } from '../ui/primitives';
import { compareVersions, refreshVersions, restoreVersion, saveVersion, useVersionStore, type CompareRow } from '../features/project/versions';
import {
  branches, commitMerge, compareDocs, createBranch, deleteBranch, headOf, planMerge, renameBranch, switchBranch, versionGraph, type DocDiffRow, type MergePlan,
} from './vcs';
import { usePdm, STATE_LABEL, type PdmItem } from './pdmStore';
import { approveRelease, ensureItem, exportBom, obsoleteItem, rejectRelease, reviseItem, submitForRelease, updateCard, whereUsed, type WhereUsedRow } from './pdm';
import { cadStore, loadedCad } from './docs';
import { useIdentity } from './identity';

const input = 'w-full min-w-0 rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px] outline-none focus:border-accent-hi';
const small = '!h-7 !min-h-7 !px-2 text-xs';
const label = 'm-0 mt-1 text-xs font-bold uppercase tracking-[0.6px] text-muted';
const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const LANE_COLORS = ['#9a6bba', '#3fb6a8', '#e8833a', '#5b8def', '#d65db1', '#c9b037', '#7bc96f', '#e05d5d'];
const statusColor = (s: string) => (s === 'added' ? 'text-accent-hi' : s === 'removed' ? 'text-err' : s === 'changed' ? 'text-warn' : 'text-muted');

function DiffTable({ title, rows, testid }: { title: string; rows: Array<CompareRow | DocDiffRow>; testid: string }) {
  if (!rows.length) return null;
  return (
    <div data-testid={testid}>
      <p className="m-0 text-[11px] font-bold text-muted">{title}</p>
      <ul className="m-0 list-none p-0 text-[12px]">
        {rows.map((r, i) => (
          <li key={i} data-status={r.status} className={`flex justify-between gap-2 ${statusColor(r.status)}`}>
            <span className="truncate">{r.name}{'kind' in r ? <span className="text-faint"> · {r.kind}</span> : null}</span>
            <span className="shrink-0">{r.status}{'trisA' in r && r.trisB !== r.trisA ? ` (${r.trisB - r.trisA > 0 ? '+' : ''}${r.trisB - r.trisA} tris)` : ''}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- Versions

export function VersionsPanel() {
  const { versions, branch, base } = useVersionStore();
  const busy = useAppStore((s) => !!s.busy);
  const [name, setName] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [pickA, setPickA] = useState<string | null>(null);
  const [branchName, setBranchName] = useState('');
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
  const [diff, setDiff] = useState<{ title: string; scene: CompareRow[]; cad: DocDiffRow[]; studio: DocDiffRow[] } | null>(null);
  const [plan, setPlan] = useState<MergePlan | null>(null);
  const [choices, setChoices] = useState<Record<string, 'ours' | 'theirs'>>({});
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => void refreshVersions(), []);
  const bs = useMemo(() => branches(versions), [versions]);
  const graph = useMemo(() => versionGraph(versions), [versions, base]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = versions.find((v) => v.id === sel) ?? null;
  const guard = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const compare = (a: string, b: string | 'current') =>
    guard(async () => {
      const [sc, docs] = await Promise.all([compareVersions(a, b), compareDocs(a, b)]);
      const na = versions.find((v) => v.id === a)?.name ?? a;
      const nb = b === 'current' ? 'now' : versions.find((v) => v.id === b)?.name ?? b;
      setDiff({ title: `${na} → ${nb}`, scene: sc.rows, cad: docs.cad, studio: docs.studio });
      setPickA(null);
    });

  const ROW = 26, LANE = 16;
  const lanes = Math.max(1, graph.lanes.length);
  const pos = new Map(graph.nodes.map((n) => [n.id, { x: 10 + n.lane * LANE, y: 13 + n.row * ROW }]));

  return (
    <div className="flex flex-col gap-2" data-testid="cloud-versions">
      <p className="m-0 text-xs text-muted">
        Branch <b className="text-ink" data-testid="vcs-branch">{branch}</b>
        {base ? ` · based on “${versions.find((v) => v.id === base)?.name ?? '…'}”` : ' · nothing saved yet'}
      </p>
      <div className="flex gap-1">
        <input aria-label="Version name" data-testid="vcs-version-name" placeholder={`Version ${versions.length + 1}`} value={name} onChange={(e) => setName(e.target.value)} className={input} />
        <Button variant="primary" className="shrink-0" disabled={busy} data-testid="vcs-save" onClick={() => void guard(async () => { if (await saveVersion(name)) setName(''); })}>Save version</Button>
      </div>
      <p className="m-0 text-[11px] text-faint">A version is an immutable snapshot of the Model scene, the CAD part studio and the Studio scene.</p>
      {err && <p className="m-0 text-[12px] text-err" data-testid="vcs-error">{err}</p>}

      <p className={label}>Branches</p>
      <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="vcs-branches">
        {bs.map((b) => {
          const head = headOf(b.name, versions);
          return (
            <li key={b.name} data-testid="vcs-branch-row" data-branch={b.name} className={`rounded-md border px-2 py-1 ${b.name === branch ? 'border-accent-hi' : 'border-line'}`}>
              {renaming?.from === b.name ? (
                <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); void guard(async () => { if (await renameBranch(renaming.from, renaming.to)) setRenaming(null); }); }}>
                  <input autoFocus aria-label="New branch name" value={renaming.to} onChange={(e) => setRenaming({ ...renaming, to: e.target.value })} className={input} />
                  <Button type="submit" className={small}>Rename</Button>
                  <Button variant="ghost" className={small} onClick={() => setRenaming(null)}>✕</Button>
                </form>
              ) : (
                <div className="flex items-center gap-1">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: LANE_COLORS[Math.max(0, graph.lanes.indexOf(b.name)) % LANE_COLORS.length] }} />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{b.name}<span className="text-[11px] text-faint"> · {head ? head.name : 'no versions'}</span></span>
                  {b.name !== branch && <Button className={small} data-testid="vcs-switch" onClick={() => void guard(() => switchBranch(b.name))}>Switch</Button>}
                  {b.name !== branch && head && <Button className={small} data-testid="vcs-merge" onClick={() => void guard(async () => { setChoices({}); setPlan(await planMerge(b.name)); })}>Merge in</Button>}
                  {b.name !== 'main' && <Button variant="ghost" className={small} onClick={() => setRenaming({ from: b.name, to: b.name })}>Rename</Button>}
                  {b.name !== 'main' && b.name !== branch && <Button variant="ghost" className={small} aria-label={`Delete branch ${b.name}`} onClick={() => void guard(() => deleteBranch(b.name))}>Delete</Button>}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {plan && (
        <div className="flex flex-col gap-1 rounded-md border border-accent-hi p-2" data-testid="vcs-merge-plan">
          <p className="m-0 text-xs font-semibold text-ink">Merge “{plan.source}” into “{plan.target}”</p>
          {plan.upToDate && <p className="m-0 text-[12px] text-muted">“{plan.target}” already has everything from “{plan.source}”.</p>}
          {plan.summary.fromTheirs.length > 0 && (
            <ul className="m-0 list-disc pl-4 text-[12px] text-muted" data-testid="vcs-merge-changes">
              {plan.summary.fromTheirs.map((t, i) => <li key={i}>{t}</li>)}
            </ul>
          )}
          {plan.summary.conflicts.length > 0 && (
            <div data-testid="vcs-conflicts">
              <p className="m-0 text-[12px] font-semibold text-warn">{plan.summary.conflicts.length} conflict{plan.summary.conflicts.length === 1 ? '' : 's'}: pick which side to keep</p>
              {plan.summary.conflicts.map((c) => (
                <div key={c.key} className="flex items-center justify-between gap-2 text-[12px]" data-testid="vcs-conflict">
                  <span className="truncate">{c.domain}: {c.name} <span className="text-faint">({c.kind})</span></span>
                  <select aria-label={`Resolve ${c.name}`} value={choices[c.key] ?? 'ours'} onChange={(e) => setChoices({ ...choices, [c.key]: e.target.value as 'ours' | 'theirs' })} className="rounded border border-line bg-surface-2 px-1 text-xs">
                    <option value="ours">Keep {plan.target}</option>
                    <option value="theirs">Take {plan.source}</option>
                  </select>
                </div>
              ))}
            </div>
          )}
          {!plan.summary.fromTheirs.length && !plan.summary.conflicts.length && <p className="m-0 text-[12px] text-muted">No differences to bring over.</p>}
          <div className="flex gap-1">
            <Button variant="primary" className={small} data-testid="vcs-merge-commit" onClick={() => void guard(async () => { await commitMerge(plan, choices); setPlan(null); })}>Merge and save version</Button>
            <Button variant="ghost" className={small} onClick={() => setPlan(null)}>Cancel</Button>
          </div>
        </div>
      )}

      <p className={label}>Version graph</p>
      {pickA && <p className="m-0 text-[12px] text-warn">Pick the second version to compare (or compare with now).</p>}
      {!versions.length ? (
        <p className="m-0 text-xs text-faint">No versions yet.</p>
      ) : (
        <div className="flex rounded-md border border-line" data-testid="vcs-graph">
          <svg width={lanes * LANE + 8} height={graph.nodes.length * ROW} className="shrink-0" aria-hidden="true">
            {graph.edges.map((e, i) => {
              const a = pos.get(e.from), b = pos.get(e.to);
              if (!a || !b) return null;
              const midY = (a.y + b.y) / 2;
              return <path key={i} d={`M${a.x},${a.y} C${a.x},${midY} ${b.x},${midY} ${b.x},${b.y}`} fill="none" stroke={e.merge ? '#c9b037' : '#8a7d99'} strokeWidth={1.5} strokeDasharray={e.merge ? '3 2' : undefined} />;
            })}
            {graph.nodes.map((n) => {
              const p = pos.get(n.id)!;
              return <circle key={n.id} cx={p.x} cy={p.y} r={n.current ? 5.5 : 4} fill={LANE_COLORS[n.lane % LANE_COLORS.length]} stroke={n.current ? '#fff' : '#000'} strokeWidth={n.current ? 2 : 1} />;
            })}
          </svg>
          <ul className="m-0 min-w-0 flex-1 list-none p-0">
            {graph.nodes.map((n) => (
              <li key={n.id} style={{ height: ROW }} data-testid="vcs-node" data-branch={n.branch}>
                <button type="button" onClick={() => (pickA && pickA !== n.id ? void compare(pickA, n.id) : setSel(sel === n.id ? null : n.id))} className={`flex h-full w-full items-center gap-1 px-1 text-left text-[12px] hover:bg-surface-3 ${sel === n.id ? 'bg-surface-3' : ''}`}>
                  <span className="min-w-0 flex-1 truncate text-ink">{n.name}</span>
                  {n.release && <span className="shrink-0 rounded bg-accent px-1 text-[10px] text-white">{n.release}</span>}
                  {n.head && <span className="shrink-0 text-[10px] text-faint">{n.branch}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {selected && (
        <div className="flex flex-col gap-1 rounded-md border border-line p-2" data-testid="vcs-selected">
          <div className="flex gap-2">
            {selected.thumbnail && <img src={selected.thumbnail} alt="" className="h-[44px] w-[70px] shrink-0 rounded bg-surface-3 object-cover" />}
            <div className="min-w-0 text-[12px] text-muted">
              <b className="text-ink">{selected.name}</b> · {when(selected.createdAt)}<br />
              {selected.branch} · {selected.objects.length} obj{selected.features !== undefined ? ` · ${selected.features} CAD features` : ''}{selected.studioObjects !== undefined ? ` · ${selected.studioObjects} Studio objects` : ''}
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            <Button className={small} onClick={() => void restoreVersion(selected.id)}>Open (restore)</Button>
            <Button className={small} onClick={() => setPickA(selected.id)}>Compare with…</Button>
            <Button className={small} data-testid="vcs-compare-now" onClick={() => void compare(selected.id, 'current')}>Compare with now</Button>
          </div>
          <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); void guard(async () => { if (await createBranch(selected.id, branchName)) setBranchName(''); }); }}>
            <input aria-label="New branch name" data-testid="vcs-branch-name" placeholder="New branch name" value={branchName} onChange={(e) => setBranchName(e.target.value)} className={input} />
            <Button type="submit" className={small} disabled={!branchName.trim()} data-testid="vcs-branch-create">Branch from here</Button>
          </form>
        </div>
      )}
      {diff && (
        <div className="flex flex-col gap-1 rounded-md border border-line p-2" data-testid="vcs-diff">
          <div className="flex items-center justify-between text-xs font-semibold text-ink"><span className="truncate">{diff.title}</span><Button variant="ghost" className={small} onClick={() => setDiff(null)}>✕</Button></div>
          <DiffTable title="CAD features" rows={diff.cad} testid="vcs-diff-cad" />
          <DiffTable title="Model objects" rows={diff.scene} testid="vcs-diff-scene" />
          <DiffTable title="Studio objects" rows={diff.studio} testid="vcs-diff-studio" />
          {!diff.cad.length && !diff.scene.length && !diff.studio.length && <p className="m-0 text-xs text-faint">Both are empty.</p>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Release

const STATE_CLS: Record<PdmItem['state'], string> = { inwork: 'bg-surface-3 text-ink', pending: 'bg-warn text-black', released: 'bg-accent text-white', obsolete: 'bg-err text-white' };

function ItemCard({ it }: { it: PdmItem }) {
  const locked = it.state !== 'inwork';
  const [cand, setCand] = useState<{ approver: string; notes: string } | null>(null);
  const [approver, setApprover] = useState(it.candidate?.approver ?? '');
  const [used, setUsed] = useState<WhereUsedRow[] | null>(null);
  const [kv, setKv] = useState({ key: '', value: '' });
  useEffect(() => setApprover(it.candidate?.approver ?? ''), [it.candidate?.approver]);
  useEffect(() => {
    let live = true;
    void whereUsed(it.key).then((r) => live && setUsed(r));
    return () => void (live = false);
  }, [it]);
  const field = (k: 'description' | 'material' | 'vendor', lbl: string) => (
    <FieldRow label={lbl}>
      <input aria-label={lbl} data-testid={`pdm-${k}`} disabled={locked} value={it.props[k]} onChange={(e) => updateCard(it.key, { [k]: e.target.value })} className={`${input} !w-44`} />
    </FieldRow>
  );
  return (
    <div className="flex flex-col gap-1 rounded-md border border-accent-hi p-2" data-testid="pdm-card">
      <FieldRow label="Part number">
        <input aria-label="Part number" data-testid="pdm-partno" disabled={locked} value={it.partNumber} onChange={(e) => updateCard(it.key, { partNumber: e.target.value })} className={`${input} !w-44`} />
      </FieldRow>
      {field('description', 'Description')}
      {field('material', 'Material')}
      {field('vendor', 'Vendor')}
      {it.props.custom.map((c, i) => (
        <FieldRow key={i} label={c.key}>
          <input aria-label={c.key} disabled={locked} value={c.value} onChange={(e) => updateCard(it.key, { custom: it.props.custom.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} className={`${input} !w-36`} />
          {!locked && <button type="button" aria-label={`Remove ${c.key}`} className="text-muted hover:text-err" onClick={() => updateCard(it.key, { custom: it.props.custom.filter((_, j) => j !== i) })}>✕</button>}
        </FieldRow>
      ))}
      {!locked && (
        <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); if (kv.key.trim()) { updateCard(it.key, { custom: [...it.props.custom, { key: kv.key.trim(), value: kv.value }] }); setKv({ key: '', value: '' }); } }}>
          <input aria-label="Property name" placeholder="Property" value={kv.key} onChange={(e) => setKv({ ...kv, key: e.target.value })} className={input} />
          <input aria-label="Property value" placeholder="Value" value={kv.value} onChange={(e) => setKv({ ...kv, value: e.target.value })} className={input} />
          <Button type="submit" className={small}>Add</Button>
        </form>
      )}

      <div className="mt-1 flex flex-wrap gap-1">
        {it.state === 'inwork' && !cand && <Button className={small} variant="primary" data-testid="pdm-submit" onClick={() => setCand({ approver: '', notes: '' })}>Release candidate…</Button>}
        {it.state === 'released' && <Button className={small} data-testid="pdm-revise" onClick={() => reviseItem(it.key)}>Revise (next revision)</Button>}
        {it.state === 'released' && <Button variant="ghost" className={small} data-testid="pdm-obsolete" onClick={() => obsoleteItem(it.key)}>Make obsolete</Button>}
      </div>
      {cand && (
        <div className="flex flex-col gap-1 rounded-md border border-line p-2" data-testid="pdm-candidate" role="dialog" aria-label="Release candidate">
          <p className="m-0 text-xs font-semibold text-ink">Release candidate: {it.partNumber} → revision {it.history.filter((h) => h.state === 'released').length ? 'next' : 'A'}</p>
          <input aria-label="Approver" data-testid="pdm-approver" placeholder="Approver name" value={cand.approver} onChange={(e) => setCand({ ...cand, approver: e.target.value })} className={input} />
          <textarea aria-label="Release notes" data-testid="pdm-notes" rows={2} placeholder="Notes (what changed, why)" value={cand.notes} onChange={(e) => setCand({ ...cand, notes: e.target.value })} className={input} />
          <div className="flex gap-1">
            <Button className={small} variant="primary" disabled={!cand.approver.trim()} data-testid="pdm-submit-go" onClick={() => { submitForRelease([it.key], cand.approver, cand.notes); setCand(null); }}>Submit (Pending)</Button>
            <Button variant="ghost" className={small} onClick={() => setCand(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {it.state === 'pending' && it.candidate && (
        <div className="flex flex-col gap-1 rounded-md border border-warn p-2" data-testid="pdm-pending">
          <p className="m-0 text-[12px] text-muted">Requested by {it.candidate.requestedBy} · approver {it.candidate.approver || '—'}{it.candidate.notes ? ` · “${it.candidate.notes}”` : ''}</p>
          <input aria-label="Approved by" data-testid="pdm-approve-name" placeholder="Approved by" value={approver} onChange={(e) => setApprover(e.target.value)} className={input} />
          <div className="flex gap-1">
            <Button className={small} variant="primary" disabled={!approver.trim()} data-testid="pdm-approve" onClick={() => void approveRelease([it.key], approver)}>Approve and release</Button>
            <Button variant="ghost" className={small} data-testid="pdm-reject" onClick={() => rejectRelease([it.key], approver || useIdentity.getState().name)}>Reject</Button>
          </div>
        </div>
      )}
      {locked && <p className="m-0 text-[11px] text-warn">{STATE_LABEL[it.state]}: the design and this card are read-only.</p>}

      <p className={label}>Where used</p>
      <ul className="m-0 list-none p-0 text-[12px] text-muted" data-testid="pdm-where-used">
        {used === null ? <li>…</li> : used.length ? used.map((u, i) => <li key={i} data-kind={u.kind}>{u.where}{u.qty > 1 ? ` ×${u.qty}` : ''}</li>) : <li>Not used anywhere yet.</li>}
      </ul>
      <p className={label}>History</p>
      <ul className="m-0 list-none p-0 text-[12px] text-muted" data-testid="pdm-history">
        {!it.history.length && <li>No releases yet.</li>}
        {[...it.history].reverse().map((h, i) => (
          <li key={i}>{h.revision ? `Rev ${h.revision}` : '—'} · {STATE_LABEL[h.state]} · {h.by} · {when(h.at)}{h.notes ? ` · ${h.notes}` : ''}</li>
        ))}
      </ul>
    </div>
  );
}

export function ReleasePanel() {
  const { items, prefix } = usePdm();
  const sel = useSceneStore((s) => s.selectedIds);
  const [open, setOpen] = useState<string | null>(null);
  const addCad = async () => {
    const m = loadedCad() ?? (await cadStore());
    const d = m.useCadStore.getState().doc;
    setOpen(ensureItem('cad', d.id, d.name).key);
  };
  const addSel = () => {
    const objs = useSceneStore.getState().objects.filter((o) => sel.includes(o.id));
    let last: string | null = null;
    for (const o of objs) last = ensureItem('object', o.id, o.name).key;
    if (last) setOpen(last);
  };
  const cur = items.find((i) => i.key === open);
  return (
    <div className="flex flex-col gap-2" data-testid="cloud-release">
      <p className="m-0 text-xs text-muted">Give parts numbers and revisions. Released revisions are frozen (read-only) and kept as a version; revise to change them again.</p>
      <div className="flex flex-wrap gap-1">
        <Button className={small} data-testid="pdm-add-cad" onClick={() => void addCad()}>Add the CAD part</Button>
        <Button className={small} disabled={!sel.length} onClick={addSel}>Add selected Model objects</Button>
        <Button className={small} disabled={!items.length} onClick={() => void exportBom()}>Export BOM (CSV)</Button>
      </div>
      <FieldRow label="Part number prefix">
        <input aria-label="Part number prefix" value={prefix} onChange={(e) => usePdm.setState({ prefix: e.target.value.slice(0, 12) })} className={`${input} !w-24`} />
      </FieldRow>
      <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="pdm-items">
        {!items.length && <li className="text-xs text-faint">No items yet.</li>}
        {items.map((it) => (
          <li key={it.key}>
            <button type="button" data-testid="pdm-item" data-state={it.state} onClick={() => setOpen(open === it.key ? null : it.key)} className={`flex w-full items-center gap-2 rounded-md border px-2 py-1 text-left ${open === it.key ? 'border-accent-hi' : 'border-line'}`}>
              <span className="font-mono text-[12px] text-ink">{it.partNumber}</span>
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted">{it.name}{it.kind === 'cad' ? ' (CAD)' : ''}</span>
              <span className="text-[12px] font-bold text-ink" data-testid="pdm-rev">{it.revision || '—'}</span>
              <span className={`rounded px-1 text-[10.5px] font-bold ${STATE_CLS[it.state]}`}>{STATE_LABEL[it.state]}</span>
            </button>
          </li>
        ))}
      </ul>
      {cur && <ItemCard it={cur} />}
    </div>
  );
}
