// Serverless WebRTC: the host's offer and the guest's answer travel as short codes (copy / QR / link)
// instead of through a signalling server. Messages are JSON, chunked to 16 KB with back-pressure.
import { decode, deflate, encode, fromB64Url, inflate, toB64Url } from './codec';
import { IS_WEB } from '../platform';

/** Public STUN only (no TURN): very strict NATs / corporate firewalls may not connect. */
export const DEFAULT_ICE: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];

const STUN_KEY = 'meshstudio.collab.stun';
/** Public STUN is an external request the user opts into (Live tab switch). `?stun=0` forces it off (tests, offline LANs). */
export function stunEnabled(): boolean {
  try {
    if (new URLSearchParams(location.search).get('stun') === '0') return false;
    return localStorage.getItem(STUN_KEY) !== '0';
  } catch {
    return true;
  }
}
export function setStunEnabled(on: boolean) {
  try {
    localStorage.setItem(STUN_KEY, on ? '1' : '0');
  } catch {
    /* storage blocked: the choice only lasts this session */
  }
}
export const initialIce = (): RTCIceServer[] => (stunEnabled() ? DEFAULT_ICE : []);

const INVITE = 'MSI1';
const ANSWER = 'MSA1';
const CHUNK = 15_000;
const HIGH_WATER = 1 << 20;

export interface InvitePayload { sdp: string; host: string; session: string }
export interface AnswerPayload { sdp: string; guest: string }

async function pack(prefix: string, v: unknown) {
  return prefix + toB64Url(await deflate(JSON.stringify(v)));
}
async function unpack<T>(prefix: string, code: string): Promise<T> {
  let c = code.trim();
  const hash = c.indexOf('#collab=');
  if (hash >= 0) c = c.slice(hash + 8);
  c = c.replace(/\s+/g, '');
  if (!c.startsWith(prefix)) throw new Error(prefix === INVITE ? 'This is not a Mesh Studio invite code.' : 'This is not a Mesh Studio answer code.');
  try {
    return JSON.parse(await inflate(fromB64Url(c.slice(prefix.length)))) as T;
  } catch {
    throw new Error('The code is damaged or incomplete (copy all of it).');
  }
}
export const encodeInvite = (p: InvitePayload) => pack(INVITE, p);
export const decodeInvite = (c: string) => unpack<InvitePayload>(INVITE, c);
export const encodeAnswer = (p: AnswerPayload) => pack(ANSWER, p);
export const decodeAnswer = (c: string) => unpack<AnswerPayload>(ANSWER, c);
export const isInvite = (c: string) => c.replace(/^.*#collab=/, '').trim().startsWith(INVITE);

/** Waits until ICE gathering finishes (or `ms`, then uses the candidates found so far). */
function gathered(pc: RTCPeerConnection, ms = 4000) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t);
        resolve();
      }
    });
  });
}

/** One peer connection with its data channel. */
export class Link {
  readonly pc: RTCPeerConnection;
  dc: RTCDataChannel | null = null;
  /** Peer id once the hello arrived. */
  peerId: string | null = null;
  onMessage: (m: unknown) => void = () => {};
  onOpen: () => void = () => {};
  onClose: () => void = () => {};
  private parts = new Map<string, string[]>();
  private queue: string[] = [];
  private closed = false;
  private seq = 0;

  constructor(ice: RTCIceServer[]) {
    // The website promises that nothing leaves the device; live sessions (STUN servers, peers) are desktop-only.
    if (IS_WEB) throw new Error('Live sessions are available in the Mesh Studio desktop app only.');
    this.pc = new RTCPeerConnection({ iceServers: ice });
    this.pc.addEventListener('connectionstatechange', () => {
      const st = this.pc.connectionState;
      if (st === 'failed' || st === 'closed') this.close();
    });
    this.pc.addEventListener('datachannel', (e) => this.attach(e.channel));
  }

  attach(dc: RTCDataChannel) {
    this.dc = dc;
    dc.bufferedAmountLowThreshold = HIGH_WATER / 4;
    dc.onopen = () => this.onOpen();
    dc.onclose = () => this.close();
    dc.onbufferedamountlow = () => this.pump();
    dc.onmessage = (e) => this.receive(String(e.data));
  }

  get open() {
    return this.dc?.readyState === 'open';
  }

  send(m: unknown) {
    if (this.closed) return;
    const text = encode(m);
    if (text.length <= CHUNK) this.queue.push('M' + text);
    else {
      const id = `${(this.seq++).toString(36)}`;
      const n = Math.ceil(text.length / CHUNK);
      for (let i = 0; i < n; i++) this.queue.push(`C${id}|${i}|${n}|${text.slice(i * CHUNK, (i + 1) * CHUNK)}`);
    }
    this.pump();
  }

  private pump() {
    const dc = this.dc;
    if (!dc || dc.readyState !== 'open') return;
    while (this.queue.length && dc.bufferedAmount < HIGH_WATER) dc.send(this.queue.shift()!);
  }

  private receive(data: string) {
    if (data[0] === 'M') return this.deliver(data.slice(1));
    if (data[0] !== 'C') return;
    const a = data.indexOf('|'), b = data.indexOf('|', a + 1), c = data.indexOf('|', b + 1);
    const id = data.slice(1, a), i = +data.slice(a + 1, b), n = +data.slice(b + 1, c);
    const parts = this.parts.get(id) ?? new Array<string>(n);
    parts[i] = data.slice(c + 1);
    this.parts.set(id, parts);
    let full = true;
    for (let k = 0; k < n; k++) if (parts[k] === undefined) full = false;
    if (full) {
      this.parts.delete(id);
      this.deliver(parts.join(''));
    }
  }

  private deliver(text: string) {
    try {
      this.onMessage(decode(text));
    } catch (err) {
      console.warn('[mesh-studio] collaboration message dropped:', err);
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.dc?.close();
      this.pc.close();
    } catch {
      /* already closed */
    }
    this.onClose();
  }
}

/** Host: a new connection and its offer as an invite code. */
export async function createInvite(ice: RTCIceServer[], host: string, session: string): Promise<{ link: Link; code: string }> {
  const link = new Link(ice);
  link.attach(link.pc.createDataChannel('mesh-studio', { ordered: true }));
  await link.pc.setLocalDescription(await link.pc.createOffer());
  await gathered(link.pc);
  const code = await encodeInvite({ sdp: link.pc.localDescription!.sdp, host, session });
  return { link, code };
}

/** Guest: answers an invite; the answer code goes back to the host. */
export async function answerInvite(ice: RTCIceServer[], invite: string, guest: string): Promise<{ link: Link; code: string; info: InvitePayload }> {
  const info = await decodeInvite(invite);
  const link = new Link(ice);
  await link.pc.setRemoteDescription({ type: 'offer', sdp: info.sdp });
  await link.pc.setLocalDescription(await link.pc.createAnswer());
  await gathered(link.pc);
  const code = await encodeAnswer({ sdp: link.pc.localDescription!.sdp, guest });
  return { link, code, info };
}

/** Host: completes the connection with the guest's answer code. */
export async function acceptAnswer(link: Link, answer: string): Promise<AnswerPayload> {
  const a = await decodeAnswer(answer);
  await link.pc.setRemoteDescription({ type: 'answer', sdp: a.sdp });
  return a;
}
