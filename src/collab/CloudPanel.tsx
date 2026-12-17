// The Cloud drawer: live collaboration (peer-to-peer), version control, release management,
// comments and backup — all without a server. Non-modal, so the 3D views stay usable next to it.
import { useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { useAppStore } from '../store/useAppStore';
import { Button, FieldRow, Segmented, SwitchInput } from '../ui/primitives';
import { Ico } from '../ui/Ico';
import { useCloudUi, type CloudTab } from './ui';
import { useIdentity } from './identity';
import { DEFAULT_ICE, setStunEnabled, stunEnabled } from './rtc';
import { connectAnswer, createGuestInvite, everyone, follow, joinWithInvite, leave, sendChat, setPermission, useCollab, type Perm } from './session';
import { useComments, threadsOf, repliesOf, type CommentWs } from './commentsStore';
import { addComment, deleteComment, goToComment, reply, resolveThread, stepReview } from './comments';
import {
  backupNow, chooseBackupFolder, downloadWorkspace, eraseWorkspace, folderBackupSupported, reconnectBackupFolder, restoreFromFile, setBackupEvery, useBackup, WORKSPACE_EXT,
} from './backup';
import { IS_WEB } from '../platform';
import { cacheEverything, installApp, usePwa } from './pwa';
import { ReleasePanel, VersionsPanel } from './VcsPanels';

export const input = 'w-full min-w-0 rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px] outline-none focus:border-accent-hi';
export const small = '!h-7 !min-h-7 !px-2 text-xs';
export const label = 'm-0 mt-1 text-xs font-bold uppercase tracking-[0.6px] text-muted';
const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** QR image of `text` (null when it does not fit in a QR code). */
function qrUrl(text: string): string | null {
  try {
    const q = qrcode(0, 'L');
    q.addData(text, 'Byte');
    q.make();
    return q.createDataURL(Math.max(2, Math.min(4, Math.floor(260 / q.getModuleCount()))), 2);
  } catch {
    return null;
  }
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    useAppStore.getState().setReady(`${what} copied`);
  } catch {
    useAppStore.getState().setNotice(`Copying is blocked here: select the ${what.toLowerCase()} and copy it by hand.`);
  }
}

export const inviteLink = (code: string) => `${location.origin}${location.pathname}#collab=${code}`;

function CodeBox({ code, what, link, testid }: { code: string; what: string; link?: boolean; testid: string }) {
  const [showQr, setShowQr] = useState(false);
  const text = link ? inviteLink(code) : code;
  const qr = useMemo(() => (showQr ? qrUrl(text) : null), [showQr, text]);
  return (
    <div className="flex flex-col gap-1">
      <textarea readOnly value={code} rows={3} data-testid={testid} onFocus={(e) => e.target.select()} className={`${input} font-mono text-[10.5px] leading-tight`} aria-label={what} />
      <div className="flex flex-wrap gap-1">
        <Button className={small} onClick={() => void copy(code, what)}>Copy code</Button>
        {link && <Button className={small} onClick={() => void copy(inviteLink(code), 'Invite link')}>Copy link</Button>}
        <Button className={small} aria-pressed={showQr} onClick={() => setShowQr(!showQr)}>QR code</Button>
        <span className="self-center text-[11px] text-faint">{code.length} chars</span>
      </div>
      {showQr && (qr ? <img src={qr} alt={`${what} as a QR code`} data-testid={`${testid}-qr`} className="self-start rounded bg-white p-1" /> : <p className="m-0 text-[12px] text-warn">Too long for a QR code: copy the code instead.</p>)}
    </div>
  );
}

// ---------------------------------------------------------------- Live

function LivePanel() {
  const c = useCollab();
  const ident = useIdentity();
  const joinCode = useCloudUi((s) => s.joinCode);
  const [invite, setInvite] = useState(joinCode);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [stun, setStun] = useState(stunEnabled);
  const [turn, setTurn] = useState({ url: '', user: '', pass: '' });
  const chatEnd = useRef<HTMLDivElement>(null);
  useEffect(() => setInvite(joinCode), [joinCode]);
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: 'nearest' });
    if (c.unread) useCollab.setState({ unread: 0 });
  }, [c.chat.length, c.unread]);
  const people = everyone();
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      useCollab.setState({ error: null });
    } catch (err) {
      useCollab.setState({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };
  const applyTurn = () => {
    setStunEnabled(stun);
    const ice: RTCIceServer[] = stun ? [...DEFAULT_ICE] : [];
    if (turn.url.trim()) ice.push({ urls: turn.url.trim(), ...(turn.user ? { username: turn.user, credential: turn.pass } : {}) });
    useCollab.setState({ ice });
    useAppStore.getState().setReady(turn.url.trim() ? 'TURN server added for new connections' : stun ? 'Using public STUN only' : 'Local network only (no STUN)');
  };

  return (
    <div className="flex flex-col gap-2" data-testid="cloud-live">
      <FieldRow label="Your name" hint="Shown to collaborators and on comments">
        <input aria-label="Your name" data-testid="collab-name" value={ident.name} onChange={(e) => ident.set({ name: e.target.value.slice(0, 40) })} className={`${input} !w-36`} />
        <input type="color" aria-label="Your colour" value={ident.color} onChange={(e) => ident.set({ color: e.target.value })} className="h-7 w-8 rounded border border-line bg-transparent" />
      </FieldRow>
      {c.error && <p className="m-0 text-[12px] text-err" data-testid="collab-error">{c.error}</p>}

      {!c.role && (
        <>
          <p className={label}>Host</p>
          <p className="m-0 text-xs text-muted">Share your Model scene, CAD part and Studio scene live. Each guest gets an invite code; they send an answer code back. No server is involved: the browsers connect directly.</p>
          <Button variant="primary" disabled={busy} data-testid="collab-host" onClick={() => void run(createGuestInvite)}>Start a session and invite</Button>
          <p className={label}>Join</p>
          <textarea rows={3} placeholder="Paste an invite code or link" value={invite} onChange={(e) => setInvite(e.target.value)} data-testid="collab-invite-input" className={`${input} font-mono text-[10.5px]`} aria-label="Invite code" />
          <Button disabled={busy || !invite.trim()} data-testid="collab-join" onClick={() => void run(() => joinWithInvite(invite))}>Join with this invite</Button>
        </>
      )}

      {c.role === 'guest' && c.status === 'connecting' && c.answer && (
        <div className="flex flex-col gap-1 rounded-md border border-accent-hi p-2" data-testid="collab-answer-box">
          <p className="m-0 text-xs font-semibold text-ink">Send this answer code back to the host. You are connected as soon as they paste it.</p>
          <CodeBox code={c.answer} what="Answer code" testid="collab-answer" />
        </div>
      )}

      {c.role === 'host' && (
        <>
          <FieldRow label="New guests can" hint="Change it per person below at any time">
            <Segmented<Perm> label="Default permission" value={c.defaultPerm} onChange={(v) => useCollab.setState({ defaultPerm: v })} options={[{ value: 'edit', label: 'Edit' }, { value: 'view', label: 'View only' }]} />
          </FieldRow>
          {c.invites.filter((i) => i.state !== 'connected' && i.state !== 'closed').map((inv, n) => (
            <div key={inv.id} className="flex flex-col gap-1 rounded-md border border-line p-2" data-testid="collab-invite">
              <p className="m-0 text-xs font-semibold text-ink">Invite {n + 1} — {inv.state === 'waiting' ? 'send this to one person' : 'connecting…'}</p>
              <CodeBox code={inv.code} what="Invite code" link testid="collab-invite-code" />
              <textarea rows={2} placeholder="Paste their answer code here" value={answers[inv.id] ?? ''} onChange={(e) => setAnswers({ ...answers, [inv.id]: e.target.value })} data-testid="collab-answer-input" className={`${input} font-mono text-[10.5px]`} aria-label="Answer code" />
              <Button disabled={busy || !(answers[inv.id] ?? '').trim()} data-testid="collab-connect" onClick={() => void run(() => connectAnswer(inv.id, answers[inv.id] ?? ''))}>Connect</Button>
            </div>
          ))}
          <Button disabled={busy} data-testid="collab-more" onClick={() => void run(createGuestInvite)}>Invite another person</Button>
        </>
      )}

      {c.role && (c.role === 'host' || c.status === 'connected') && (
        <>
          <p className={label}>In this session ({people.length})</p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="collab-people">
            {people.map((p) => (
              <li key={p.id} className="flex items-center gap-2 rounded-md border border-line px-2 py-1" data-testid="collab-person" data-perm={p.perm}>
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: p.color }} />
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                  {p.name}
                  {p.me ? ' (you)' : ''}
                  {p.host ? ' · host' : ''}
                  <span className="text-faint"> · {c.presence[p.id]?.ws ?? (p.me ? useAppStore.getState().workspace : '…')}</span>
                </span>
                {c.role === 'host' && !p.me ? (
                  <select aria-label={`Permission of ${p.name}`} data-testid="collab-perm" value={p.perm} onChange={(e) => setPermission(p.id, e.target.value as Perm)} className="rounded border border-line bg-surface-2 px-1 text-xs">
                    <option value="edit">Can edit</option>
                    <option value="view">View only</option>
                  </select>
                ) : (
                  <span className="text-[11px] text-muted">{p.perm === 'edit' ? 'can edit' : 'view only'}</span>
                )}
                {!p.me && (
                  <Button className={small} aria-pressed={c.following === p.id} data-testid="collab-follow" onClick={() => follow(c.following === p.id ? null : p.id)}>
                    {c.following === p.id ? 'Stop' : 'Follow'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {c.role === 'guest' && c.myPerm === 'view' && <p className="m-0 text-[12px] text-warn">View only: you can look, follow, chat and comment, but not change the design.</p>}
          <p className={label}>Chat</p>
          <div className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-md border border-line p-1.5" data-testid="collab-chat">
            {!c.chat.length && <span className="text-xs text-faint">No messages yet.</span>}
            {c.chat.map((m) => (
              <div key={m.id} className="text-[12.5px] leading-snug" data-testid="chat-msg">
                <b style={{ color: m.color }}>{m.name}</b> <span className="text-[10px] text-faint">{new Date(m.t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
                <div className="whitespace-pre-wrap break-words text-ink">{m.text}</div>
              </div>
            ))}
            <div ref={chatEnd} />
          </div>
          <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); sendChat(msg); setMsg(''); }}>
            <input aria-label="Chat message" data-testid="chat-input" value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Message" className={input} />
            <Button type="submit" className="shrink-0" disabled={!msg.trim()}>Send</Button>
          </form>
          <Button variant="ghost" data-testid="collab-leave" onClick={leave}>{c.role === 'host' ? 'End the session for everyone' : 'Leave the session'}</Button>
        </>
      )}

      <details className="mt-1 text-xs text-muted">
        <summary className="cursor-pointer font-semibold">Connection notes and TURN</summary>
        <label className="my-1 flex items-center gap-2"><input type="checkbox" data-testid="collab-stun" checked={stun} onChange={(e) => setStun(e.target.checked)} />Use public STUN servers (external request to Google and Cloudflare)</label>
        <p className="my-1">Needed to connect across the internet; turn it off to stay on the local network only (nothing leaves your machine). Applies to new invites after "Use for new invites". Very strict networks (some offices, mobile carriers) block direct connections: add a TURN relay you trust for those.</p>
        <input aria-label="TURN URL" placeholder="turn:turn.example.com:3478" value={turn.url} onChange={(e) => setTurn({ ...turn, url: e.target.value })} className={`${input} mb-1`} />
        <div className="flex gap-1">
          <input aria-label="TURN user" placeholder="user" value={turn.user} onChange={(e) => setTurn({ ...turn, user: e.target.value })} className={input} />
          <input aria-label="TURN password" placeholder="password" type="password" value={turn.pass} onChange={(e) => setTurn({ ...turn, pass: e.target.value })} className={input} />
        </div>
        <Button className={`${small} mt-1`} onClick={applyTurn}>Use for new invites</Button>
        <p className="my-1">Sessions last while the host keeps the page open; the host relays between guests.</p>
      </details>
    </div>
  );
}

// ---------------------------------------------------------------- Comments

const WS_LABEL: Record<CommentWs, string> = { model: 'Model', cad: 'CAD', studio: 'Studio' };

function CommentsPanel() {
  const s = useComments();
  const ws = useAppStore((a) => a.workspace);
  const [text, setText] = useState('');
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [scope, setScope] = useState<'here' | 'all'>('all');
  const canPin = ws === 'model' || ws === 'cad' || ws === 'studio';
  const threads = threadsOf(s.comments).filter((c) => (s.showResolved || !c.resolved) && (scope === 'all' || c.ws === ws));
  const post = () => {
    const d = s.draft;
    if (!d) return;
    if (addComment(text, d.ws, d.anchor, s.review ? d.view : null)) {
      setText('');
      s.set({ draft: null });
    }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="cloud-comments">
      <FieldRow label="Review mode" hint="Each comment keeps the camera viewpoint; clicking it flies there">
        <SwitchInput label="Review mode" checked={s.review} onChange={(v) => s.set({ review: v })} />
      </FieldRow>
      <div className="flex flex-wrap gap-1">
        <Button variant={s.placing ? 'primary' : 'default'} disabled={!canPin} data-testid="comment-place" onClick={() => s.set({ placing: !s.placing, draft: null })}>
          {s.placing ? 'Click on the model… (cancel)' : 'Pin a comment'}
        </Button>
        <Button disabled={!canPin} onClick={() => s.set({ draft: { ws: ws as CommentWs, anchor: null, view: null }, placing: false })}>General comment</Button>
      </div>
      {s.draft && (
        <div className="flex flex-col gap-1 rounded-md border border-accent-hi p-2" data-testid="comment-draft">
          <p className="m-0 text-xs text-muted">{WS_LABEL[s.draft.ws]} · {s.draft.anchor ? `pinned on ${s.draft.anchor.label}` : 'no pin'}{s.review ? ' · viewpoint saved' : ''}</p>
          <textarea autoFocus rows={3} aria-label="Comment" data-testid="comment-text" value={text} onChange={(e) => setText(e.target.value)} className={input} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && post()} />
          <div className="flex gap-1">
            <Button variant="primary" disabled={!text.trim()} data-testid="comment-post" onClick={post}>Post</Button>
            <Button variant="ghost" onClick={() => s.set({ draft: null })}>Cancel</Button>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <Segmented<'here' | 'all'> label="Comments shown" value={scope} onChange={setScope} options={[{ value: 'all', label: 'All views' }, { value: 'here', label: 'This view' }]} />
        <label className="flex items-center gap-1 text-xs text-muted"><input type="checkbox" checked={s.showResolved} onChange={(e) => s.set({ showResolved: e.target.checked })} /> resolved</label>
      </div>
      {s.review && (
        <div className="flex gap-1">
          <Button className={small} onClick={() => stepReview(-1)}>◀ Previous</Button>
          <Button className={small} data-testid="review-next" onClick={() => stepReview(1)}>Next ▶</Button>
        </div>
      )}
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0" data-testid="comment-list">
        {!threads.length && <li className="text-xs text-faint">No comments{s.showResolved ? '' : ' open'}.</li>}
        {threads.map((c) => {
          const rs = repliesOf(s.comments, c.id);
          const pinNo = threadsOf(s.comments, c.ws).filter((x) => x.anchor && (s.showResolved || !x.resolved)).findIndex((x) => x.id === c.id);
          return (
            <li key={c.id} data-testid="comment-thread" data-resolved={c.resolved ? 'yes' : 'no'} className={`rounded-md border p-1.5 ${s.focused === c.id ? 'border-accent-hi' : 'border-line'} ${c.resolved ? 'opacity-60' : ''}`}>
              <div className="flex items-center gap-1.5 text-[11px] text-muted">
                {pinNo >= 0 && <span className="grid h-4 min-w-4 place-items-center rounded-full px-0.5 text-[10px] font-bold text-black" style={{ background: c.color }}>{pinNo + 1}</span>}
                <b style={{ color: c.color }}>{c.author}</b>
                <span className="rounded bg-surface-3 px-1">{WS_LABEL[c.ws]}</span>
                {c.anchor && <span className="truncate">{c.anchor.label}</span>}
                <span className="ml-auto shrink-0">{when(c.createdAt)}</span>
              </div>
              <p className="m-0 whitespace-pre-wrap break-words text-[13px] text-ink" data-testid="comment-body">{c.text}</p>
              {rs.map((r) => (
                <div key={r.id} className="ml-3 mt-1 border-l-2 border-line pl-1.5 text-[12.5px]" data-testid="comment-reply">
                  <b style={{ color: r.color }}>{r.author}</b> <span className="text-[10px] text-faint">{when(r.createdAt)}</span>
                  <div className="whitespace-pre-wrap break-words text-ink">{r.text}</div>
                </div>
              ))}
              <form className="mt-1 flex gap-1" onSubmit={(e) => { e.preventDefault(); if (reply(c.id, replies[c.id] ?? '')) setReplies({ ...replies, [c.id]: '' }); }}>
                <input aria-label="Reply" data-testid="comment-reply-input" placeholder="Reply" value={replies[c.id] ?? ''} onChange={(e) => setReplies({ ...replies, [c.id]: e.target.value })} className={`${input} !py-0.5 text-xs`} />
                <Button type="submit" className={small} disabled={!(replies[c.id] ?? '').trim()}>Reply</Button>
              </form>
              <div className="mt-1 flex flex-wrap gap-1">
                <Button className={small} onClick={() => goToComment(c.id)}>{c.view ? 'Go to viewpoint' : 'Show'}</Button>
                <Button className={small} data-testid="comment-resolve" onClick={() => resolveThread(c.id, !c.resolved)}>{c.resolved ? 'Reopen' : 'Resolve'}</Button>
                {c.authorId === useIdentity.getState().id && <Button variant="ghost" className={small} onClick={() => deleteComment(c.id)}>Delete</Button>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- Backup

function BackupPanel() {
  const b = useBackup();
  const pwa = usePwa();
  const file = useRef<HTMLInputElement>(null);
  const [erase, setErase] = useState(false);
  return (
    <div className="flex flex-col gap-2" data-testid="cloud-backup">
      <p className="m-0 text-xs text-muted">Everything lives in this browser: projects, versions, branches, comments, release data, CAD and Studio documents. Keep a copy outside it.</p>
      <Button variant="primary" data-testid="backup-download" onClick={() => void downloadWorkspace()}>Download whole workspace</Button>
      <Button data-testid="backup-restore" onClick={() => file.current?.click()}>Restore from file…</Button>
      <input ref={file} type="file" accept={`.${WORKSPACE_EXT},.zip`} className="hidden" data-testid="backup-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void restoreFromFile(f); }} />
      <p className="m-0 text-[11px] text-faint">Restoring replaces this browser's workspace with the file, then reloads the page.</p>

      <p className={label}>Auto-backup to a folder</p>
      {folderBackupSupported() || b.folder ? (
        <>
          <FieldRow label="Folder" hint={b.folder ? (b.permission === 'granted' ? 'Backups are written here' : 'The browser needs your OK again after a reload') : 'Pick a folder (for example one your cloud drive syncs)'}>
            <span className="max-w-32 truncate text-xs text-ink" data-testid="backup-folder">{b.folder ?? '—'}</span>
          </FieldRow>
          <div className="flex flex-wrap gap-1">
            <Button className={small} onClick={() => void chooseBackupFolder()}>{b.folder ? 'Change folder' : 'Choose folder…'}</Button>
            {b.folder && b.permission !== 'granted' && <Button className={small} variant="primary" onClick={() => void reconnectBackupFolder()}>Reconnect</Button>}
            {b.folder && <Button className={small} data-testid="backup-now" onClick={() => void backupNow()}>Back up now</Button>}
          </div>
          <FieldRow label="Every" hint="Also after each saved version">
            <Segmented<string> label="Backup interval" value={String(b.every)} onChange={(v) => setBackupEvery(+v)} options={[{ value: '0', label: 'Off' }, { value: '5', label: '5 min' }, { value: '15', label: '15 min' }, { value: '60', label: '1 h' }]} />
          </FieldRow>
          {b.last && <p className="m-0 text-[11px] text-muted" data-testid="backup-last">Last backup {when(b.last)}{b.lastFile ? ` → ${b.lastFile}` : ''}</p>}
          {b.error && <p className="m-0 text-[12px] text-err">{b.error}</p>}
        </>
      ) : (
        <p className="m-0 text-xs text-muted">This browser does not let websites write to a folder on your computer (desktop Chrome and Edge do). Use “Download whole workspace” here.</p>
      )}

      {!IS_WEB && <>
      <p className={label}>Offline app</p>
      <p className="m-0 text-xs text-muted" data-testid="pwa-status">
        {!pwa.supported ? 'This browser cannot run Mesh Studio offline.' : pwa.registered ? `Offline ready (build ${pwa.version ?? '…'}). Workspaces you opened work without a connection.` : 'Offline support starts after the first full load.'}
      </p>
      {pwa.supported && (
        <Button className={small} disabled={pwa.progress !== null} data-testid="pwa-cache-all" onClick={() => void cacheEverything().then((r) => r && useAppStore.getState().setReady(`Available offline: ${r.files} files cached${r.failed ? `, ${r.failed} failed` : ''}`))}>
          {pwa.progress !== null ? `Downloading… ${Math.round(pwa.progress * 100)}%` : 'Make every workspace available offline'}
        </Button>
      )}
      {pwa.installable && <Button className={small} onClick={() => void installApp()}>Install Mesh Studio as an app</Button>}
      </>}

      <p className={label}>Danger zone</p>
      {!erase ? (
        <Button variant="ghost" className={small} onClick={() => setErase(true)}>Erase this browser's workspace…</Button>
      ) : (
        <div className="flex flex-col gap-1 rounded-md border border-err p-2">
          <p className="m-0 text-[12px] text-err">Deletes every project, version, branch, comment and release item kept here. Download a backup first.</p>
          <div className="flex gap-1">
            <Button className={small} onClick={() => void eraseWorkspace()}>Erase and reload</Button>
            <Button variant="ghost" className={small} onClick={() => setErase(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- drawer

const TABS: Array<{ id: CloudTab; label: string }> = [
  ...(IS_WEB ? [] : [{ id: 'live' as CloudTab, label: 'Live' }]),
  { id: 'versions', label: 'Versions' },
  { id: 'release', label: 'Release' },
  { id: 'comments', label: 'Comments' },
  { id: 'backup', label: 'Backup' },
];

export function CloudDrawer() {
  const { open, tab, set } = useCloudUi();
  const unread = useCollab((s) => s.unread);
  const draft = useComments((s) => !!s.draft);
  useEffect(() => {
    if (draft) set({ open: true, tab: 'comments' });
  }, [draft, set]);
  // Escape closes the drawer, like the app's other panels. It stays open while a dialog is on top
  // or while you type in one of its fields (Escape there must not throw away a half-written comment).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      set({ open: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, set]);
  if (!open) return null;
  return (
    <aside aria-label={IS_WEB ? 'Project history' : 'Cloud'} data-testid="cloud-drawer" className="fixed bottom-0 right-0 top-[54px] z-30 flex w-[min(390px,100vw)] flex-col border-l border-line-strong bg-surface shadow-2xl">
      <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
        <Ico name="cloud" size={18} />
        <div role="tablist" aria-label="Cloud sections" className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              data-testid={`cloud-tab-${t.id}`}
              onClick={() => set({ tab: t.id })}
              className={`relative rounded-md px-2 py-1 text-[12.5px] font-bold ${tab === t.id ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}
            >
              {t.label}
              {t.id === 'live' && unread > 0 && tab !== 'live' && <span className="ml-1 rounded-full bg-warn px-1 text-[10px] text-black">{unread}</span>}
            </button>
          ))}
        </div>
        <button type="button" aria-label={IS_WEB ? 'Close project history' : 'Close the cloud panel'} title="Close (Esc)" onClick={() => set({ open: false })} className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink">✕</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {tab === 'live' && !IS_WEB && <LivePanel />}
        {tab === 'versions' && <VersionsPanel />}
        {tab === 'release' && <ReleasePanel />}
        {tab === 'comments' && <CommentsPanel />}
        {tab === 'backup' && <BackupPanel />}
      </div>
    </aside>
  );
}
