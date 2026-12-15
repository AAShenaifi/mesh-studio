// Live collaboration session: one host, any number of guests (star: the host relays).
// Documents sync as keyed entities merged last-writer-wins with Lamport stamps (sync.ts);
// presence (view, camera, 3D cursor, selection), chat, comments and release items ride along.
import { create } from 'zustand';
import { useAppStore, type Workspace } from '../store/useAppStore';
import { useSceneStore } from '../store/useSceneStore';
import { stableEncode } from './codec';
import { initialIce, Link, acceptAnswer, answerInvite, createInvite } from './rtc';
import { makeDomains, domainOfKey, type Domain, type Entry } from './sync';
import { useIdentity, me, PEER_COLORS } from './identity';
import { mergeComments, useComments, type Comment, type V3 } from './commentsStore';
import { mergeItems, usePdm, type PdmItem } from './pdmStore';
import { isWs, pointer, setView, viewOf } from './views';
import { loadedCad, loadedStudio } from './docs';

export type Perm = 'edit' | 'view';
export interface PeerInfo { id: string; name: string; color: string; perm: Perm; host: boolean }
export interface Presence {
  id: string;
  ws: Workspace;
  cam: { pos: V3; target: V3 } | null;
  cursor: V3 | null;
  sel: string[];
  t: number;
}
export interface ChatMsg { id: string; from: string; name: string; color: string; text: string; t: number }
type Stamp = [number, string];
type Op = [key: string, stamp: Stamp, value: unknown];
interface Invite { id: string; code: string; state: 'waiting' | 'connecting' | 'connected' | 'closed'; peerId?: string }

type Msg =
  | { t: 'hello'; peer: Omit<PeerInfo, 'perm' | 'host'> }
  | { t: 'welcome'; perm: Perm; peers: PeerInfo[]; ops: Op[]; chat: ChatMsg[]; comments: Comment[]; pdm: PdmItem[]; session: string }
  | { t: 'peers'; peers: PeerInfo[] }
  | { t: 'presence'; p: Presence }
  | { t: 'ops'; from: string; ops: Op[] }
  | { t: 'chat'; m: ChatMsg }
  | { t: 'comments'; items: Comment[] }
  | { t: 'pdm'; items: PdmItem[] }
  | { t: 'reject'; reason: string }
  | { t: 'end' };

interface CollabState {
  role: 'host' | 'guest' | null;
  session: string | null;
  /** Guest: connecting / connected to the host. */
  status: 'idle' | 'connecting' | 'connected' | 'ended';
  peers: PeerInfo[];
  presence: Record<string, Presence>;
  invites: Invite[];
  /** Guest: the answer code to send back. */
  answer: string | null;
  chat: ChatMsg[];
  unread: number;
  following: string | null;
  myPerm: Perm;
  /** New guests start with this permission. */
  defaultPerm: Perm;
  ice: RTCIceServer[];
  error: string | null;
  note: string | null;
  set: (p: Partial<Omit<CollabState, 'set'>>) => void;
}

export const useCollab = create<CollabState>()((set) => ({
  role: null,
  session: null,
  status: 'idle',
  peers: [],
  presence: {},
  invites: [],
  answer: null,
  chat: [],
  unread: 0,
  following: null,
  myPerm: 'edit',
  defaultPerm: 'edit',
  ice: initialIce(),
  error: null,
  note: null,
  set: (p) => set(p),
}));

const st = () => useCollab.getState();
const links = new Map<string, Link>();
let hostLink: Link | null = null;
let domains: Domain[] = [];
const unsubs: Array<() => void> = [];
const stamps = new Map<string, Stamp>();
let clock = 0;
let applying = 0;
let flushTimer = 0;
let presenceTimer = 0;
let lastPresence = '';
let commentsSeen: Comment[] = [];
let pdmSeen: PdmItem[] = [];

const newer = (a: Stamp, b: Stamp | undefined) => !b || a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
const rid = () => Math.random().toString(36).slice(2, 10);
export const active = () => st().role !== null && (st().role === 'host' || st().status === 'connected');

function send(m: Msg, except?: Link) {
  if (st().role === 'host') {
    for (const l of links.values()) if (l !== except && l.open && l.peerId) l.send(m);
  } else if (hostLink?.open) hostLink.send(m);
}

// ---------------------------------------------------------------- documents

function stampAll(entries: Entry[]): Op[] {
  return entries.map(([k, v]) => {
    const s: Stamp = [++clock, me().id];
    stamps.set(k, s);
    return [k, s, v];
  });
}

/** Local edits → ops (or, for view-only guests, the edit is undone). */
function flush() {
  flushTimer = 0;
  if (!active() || applying) return;
  const ops: Op[] = [];
  for (const d of domains) {
    const entries = d.diff();
    if (!entries.length) continue;
    if (st().role === 'guest' && st().myPerm === 'view') {
      applying++;
      try {
        d.revert();
      } finally {
        applying--;
      }
      useAppStore.getState().setNotice('View only: the host has not given you edit access, so your change was undone.');
      continue;
    }
    d.mark();
    ops.push(...stampAll(entries));
  }
  if (ops.length) send({ t: 'ops', from: me().id, ops });
}
function scheduleFlush() {
  if (applying || flushTimer) return;
  flushTimer = window.setTimeout(flush, 40);
}

/** Remote ops: keeps the newer side of every key; returns the accepted ones. */
function receiveOps(ops: Op[], reset = false): Op[] {
  // local edits not shipped yet get their stamps first, so they compete fairly with the remote ones
  if (!reset) flush();
  const accepted: Op[] = [];
  const per = new Map<string, Entry[]>();
  for (const [k, s, v] of ops) {
    clock = Math.max(clock, s[0]);
    if (!reset && !newer(s, stamps.get(k))) continue;
    stamps.set(k, s);
    accepted.push([k, s, v]);
    const d = domainOfKey(k);
    if (!per.has(d)) per.set(d, []);
    per.get(d)!.push([k, v]);
  }
  applying++;
  try {
    for (const d of domains) {
      const e = per.get(d.name);
      if (e || reset) d.apply(e ?? [], reset);
    }
  } finally {
    applying--;
  }
  return accepted;
}

function snapshotOps(): Op[] {
  flush();
  const out: Op[] = [];
  for (const d of domains) {
    for (const [k, v] of d.snapshot()) {
      let s = stamps.get(k);
      if (!s) {
        s = [++clock, me().id];
        stamps.set(k, s);
      }
      out.push([k, s, v]);
    }
  }
  return out;
}

async function startSync() {
  domains = makeDomains();
  await Promise.all(domains.map((d) => d.load()));
  for (const d of domains) {
    d.mark();
    unsubs.push(d.subscribe(scheduleFlush));
  }
  commentsSeen = useComments.getState().comments;
  pdmSeen = usePdm.getState().items;
  unsubs.push(
    useComments.subscribe((s) => {
      if (s.comments === commentsSeen) return;
      const before = new Map(commentsSeen.map((c) => [c.id, c]));
      commentsSeen = s.comments;
      if (applying || !active()) return;
      const changed = s.comments.filter((c) => before.get(c.id) !== c);
      if (changed.length) send({ t: 'comments', items: changed });
    }),
    usePdm.subscribe((s) => {
      if (s.items === pdmSeen) return;
      const before = new Map(pdmSeen.map((c) => [c.key, c]));
      pdmSeen = s.items;
      if (applying || !active()) return;
      const changed = s.items.filter((c) => before.get(c.key) !== c);
      if (changed.length && !(st().role === 'guest' && st().myPerm === 'view')) send({ t: 'pdm', items: changed });
    }),
  );
  presenceTimer = window.setInterval(sendPresence, 150);
}

function withApplying<T>(fn: () => T): T {
  applying++;
  try {
    return fn();
  } finally {
    applying--;
  }
}

// ---------------------------------------------------------------- presence

function localSelection(ws: Workspace): string[] {
  if (ws === 'model') return useSceneStore.getState().selectedIds;
  if (ws === 'studio') return loadedStudio()?.useStudio.getState().selected ?? [];
  if (ws === 'cad') {
    const c = loadedCad()?.useCadStore.getState();
    return c ? [...c.selFaces.map((f) => `face:${JSON.stringify(f)}`), ...c.selEdges.map((e) => `edge:${JSON.stringify(e)}`)] : [];
  }
  return [];
}

export function myPresence(): Presence {
  const ws = useAppStore.getState().workspace;
  const v = isWs(ws) ? viewOf(ws) : null;
  return { id: me().id, ws, cam: v ? { pos: v.pos, target: v.target } : null, cursor: isWs(ws) ? pointer[ws] ?? null : null, sel: localSelection(ws), t: 0 };
}

function sendPresence() {
  if (!active()) return;
  const p = myPresence();
  const key = stableEncode(p);
  if (key === lastPresence) return;
  lastPresence = key;
  send({ t: 'presence', p: { ...p, t: Date.now() } });
}

function gotPresence(p: Presence) {
  useCollab.setState((s) => ({ presence: { ...s.presence, [p.id]: p } }));
  if (st().following === p.id) followTo(p);
}

function followTo(p: Presence) {
  const app = useAppStore.getState();
  if (app.workspace !== p.ws) app.setWorkspace(p.ws);
  if (p.cam && isWs(p.ws)) setView({ ws: p.ws, pos: p.cam.pos, target: p.cam.target });
}

/** Follow mode: my view tracks the other user's tab and camera (null stops). */
export function follow(id: string | null) {
  useCollab.setState({ following: id });
  const p = id ? st().presence[id] : null;
  if (p) followTo(p);
}

// ---------------------------------------------------------------- messages

function peerList(): PeerInfo[] {
  const i = me();
  return [{ id: i.id, name: i.name, color: i.color, perm: 'edit', host: true }, ...st().peers.filter((p) => !p.host)];
}

function onHostMessage(l: Link, m: Msg) {
  switch (m.t) {
    case 'hello': {
      l.peerId = m.peer.id;
      const taken = new Set(peerList().map((p) => p.color));
      const color = taken.has(m.peer.color) ? PEER_COLORS.find((c) => !taken.has(c)) ?? m.peer.color : m.peer.color;
      const peer: PeerInfo = { ...m.peer, color, perm: st().defaultPerm, host: false };
      useCollab.setState((s) => ({ peers: [...s.peers.filter((p) => p.id !== peer.id), peer], invites: s.invites.map((x) => (links.get(x.id) === l ? { ...x, state: 'connected', peerId: peer.id } : x)) }));
      l.send({ t: 'welcome', perm: peer.perm, peers: peerList(), ops: snapshotOps(), chat: st().chat, comments: useComments.getState().comments, pdm: usePdm.getState().items, session: st().session! });
      send({ t: 'peers', peers: peerList() }, l);
      useAppStore.getState().setReady(`${peer.name} joined the session`);
      return;
    }
    case 'presence':
      gotPresence(m.p);
      send(m, l);
      return;
    case 'ops': {
      const peer = st().peers.find((p) => p.id === l.peerId);
      if (!peer || peer.perm !== 'edit') {
        l.send({ t: 'reject', reason: 'View only: your edit was not applied.' });
        // put the guest back in line with the shared state
        l.send({ t: 'ops', from: me().id, ops: m.ops.map(([k]) => [k, stamps.get(k) ?? [++clock, me().id], currentValue(k)] as Op) });
        return;
      }
      const ok = receiveOps(m.ops);
      if (ok.length) send({ t: 'ops', from: m.from, ops: ok }, l);
      return;
    }
    case 'chat':
      gotChat(m.m);
      send(m, l);
      return;
    case 'comments': {
      const ch = withApplying(() => mergeComments(m.items));
      if (ch.length) send({ t: 'comments', items: ch }, l);
      return;
    }
    case 'pdm': {
      const peer = st().peers.find((p) => p.id === l.peerId);
      if (peer?.perm !== 'edit') return;
      const ch = withApplying(() => mergeItems(m.items));
      if (ch.length) send({ t: 'pdm', items: ch }, l);
      return;
    }
    default:
  }
}

function currentValue(k: string): unknown {
  for (const d of domains) for (const [kk, v] of d.snapshot()) if (kk === k) return v;
  return null;
}

function onGuestMessage(m: Msg) {
  switch (m.t) {
    case 'welcome': {
      stamps.clear();
      receiveOps(m.ops, true);
      withApplying(() => {
        mergeComments(m.comments);
        mergeItems(m.pdm);
      });
      useCollab.setState({ status: 'connected', session: m.session, myPerm: m.perm, peers: m.peers.filter((p) => p.id !== me().id), chat: m.chat, answer: null });
      useAppStore.getState().setReady(`Connected to ${m.peers.find((p) => p.host)?.name ?? 'the host'}${m.perm === 'view' ? ' (view only)' : ''}`);
      lastPresence = '';
      return;
    }
    case 'peers': {
      const mine = m.peers.find((p) => p.id === me().id);
      useCollab.setState({ peers: m.peers.filter((p) => p.id !== me().id), ...(mine ? { myPerm: mine.perm } : {}) });
      return;
    }
    case 'presence':
      gotPresence(m.p);
      return;
    case 'ops':
      receiveOps(m.ops);
      return;
    case 'chat':
      gotChat(m.m);
      return;
    case 'comments':
      withApplying(() => mergeComments(m.items));
      return;
    case 'pdm':
      withApplying(() => mergeItems(m.items));
      return;
    case 'reject':
      useAppStore.getState().setNotice(m.reason);
      return;
    case 'end':
      endLocal('The host ended the session.');
      return;
    default:
  }
}

function gotChat(c: ChatMsg) {
  useCollab.setState((s) => (s.chat.some((x) => x.id === c.id) ? s : { chat: [...s.chat, c].slice(-300), unread: s.unread + 1 }));
}

// ---------------------------------------------------------------- host / guest

/** Starts hosting (if not yet) and makes a new invite code for one guest. */
export async function createGuestInvite(): Promise<Invite> {
  if (st().role === 'guest') throw new Error('You are a guest in another session. Leave it first.');
  if (!st().role) {
    useCollab.setState({ role: 'host', session: rid(), status: 'connected', peers: [], presence: {}, chat: [], error: null, myPerm: 'edit' });
    await startSync();
  }
  const { link, code } = await createInvite(st().ice, me().name, st().session!);
  const id = rid();
  links.set(id, link);
  link.onMessage = (m) => onHostMessage(link, m as Msg);
  link.onClose = () => {
    links.delete(id);
    const pid = link.peerId;
    useCollab.setState((s) => ({
      invites: s.invites.map((x) => (x.id === id ? { ...x, state: 'closed' } : x)),
      peers: s.peers.filter((p) => p.id !== pid),
      presence: Object.fromEntries(Object.entries(s.presence).filter(([k]) => k !== pid)),
      following: s.following === pid ? null : s.following,
    }));
    if (pid) {
      send({ t: 'peers', peers: peerList() });
      useAppStore.getState().setNotice('A collaborator left the session.');
    }
  };
  const inv: Invite = { id, code, state: 'waiting' };
  useCollab.setState((s) => ({ invites: [...s.invites, inv] }));
  return inv;
}

/** Host: pastes the guest's answer code for an invite. */
export async function connectAnswer(inviteId: string, answer: string) {
  const link = links.get(inviteId);
  if (!link) throw new Error('This invite is no longer open. Create a new one.');
  await acceptAnswer(link, answer);
  useCollab.setState((s) => ({ invites: s.invites.map((x) => (x.id === inviteId ? { ...x, state: 'connecting' } : x)) }));
}

/** Guest: answers an invite code; returns the answer code for the host. */
export async function joinWithInvite(code: string): Promise<string> {
  if (st().role === 'host') throw new Error('You are hosting a session. End it before joining another one.');
  hostLink?.close();
  const i = me();
  const { link, code: answer } = await answerInvite(st().ice, code, i.name);
  hostLink = link;
  useCollab.setState({ role: 'guest', status: 'connecting', answer, peers: [], presence: {}, chat: [], error: null });
  link.onOpen = () => link.send({ t: 'hello', peer: { id: i.id, name: i.name, color: i.color } } satisfies Msg);
  link.onMessage = (m) => onGuestMessage(m as Msg);
  link.onClose = () => {
    if (hostLink === link) endLocal(st().status === 'connected' ? 'Disconnected from the host.' : null);
  };
  await startSync();
  return answer;
}

function endLocal(note: string | null) {
  for (const u of unsubs.splice(0)) u();
  window.clearInterval(presenceTimer);
  window.clearTimeout(flushTimer);
  flushTimer = 0;
  const ls = [...links.values()];
  links.clear();
  const h = hostLink;
  hostLink = null;
  for (const l of ls) l.close();
  h?.close();
  stamps.clear();
  domains = [];
  lastPresence = '';
  useCollab.setState({ role: null, session: null, status: note ? 'ended' : 'idle', peers: [], presence: {}, invites: [], answer: null, following: null, myPerm: 'edit', note });
  if (note) useAppStore.getState().setNotice(note);
}

/** Leaves (guest) or ends (host) the session. */
export function leave() {
  if (st().role === 'host') send({ t: 'end' });
  endLocal(null);
}

/** Host: changes what a guest may do. */
export function setPermission(peerId: string, perm: Perm) {
  if (st().role !== 'host') return;
  useCollab.setState((s) => ({ peers: s.peers.map((p) => (p.id === peerId ? { ...p, perm } : p)) }));
  send({ t: 'peers', peers: peerList() });
}

export function sendChat(text: string) {
  const t = text.trim();
  if (!t || !active()) return;
  const i = me();
  const m: ChatMsg = { id: rid(), from: i.id, name: i.name, color: i.color, text: t.slice(0, 2000), t: Date.now() };
  useCollab.setState((s) => ({ chat: [...s.chat, m].slice(-300) }));
  send({ t: 'chat', m });
}

/** Everyone in the session, me first. */
export function everyone(): Array<PeerInfo & { me: boolean }> {
  const s = st();
  const i = useIdentity.getState();
  if (!s.role) return [];
  const mine: PeerInfo & { me: boolean } = { id: i.id, name: i.name, color: i.color, perm: s.role === 'host' ? 'edit' : s.myPerm, host: s.role === 'host', me: true };
  return [mine, ...s.peers.map((p) => ({ ...p, me: false }))];
}

/** For tests: the stamp table size and pending timers. */
export const debugSync = () => ({ keys: stamps.size, clock, links: links.size, applying, pending: !!flushTimer });
