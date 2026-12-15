// Sequencer media: reading files into the document (data URLs) and the runtime caches that
// decode them — images, video elements seeked per frame, WebAudio buffers and waveform peaks.
import { mediaId } from './model';
import type { SeqMedia } from './types';

export const AUDIO_RATE = 48000;

const readUrl = (file: Blob) => new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error ?? new Error('read failed')); fr.readAsDataURL(file); });
const stripExt = (n: string) => n.replace(/\.[^.]+$/, '');

function imageSize(url: string): Promise<{ w: number; h: number }> {
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => rej(new Error('Not a readable image')); im.src = url; });
}

export const kindOf = (f: File): SeqMedia['kind'] | null => {
  const t = f.type, n = f.name.toLowerCase();
  if (t.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/.test(n)) return 'image';
  if (t.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv|mkv)$/.test(n)) return 'movie';
  if (t.startsWith('audio/') || /\.(wav|mp3|ogg|oga|opus|m4a|aac|flac)$/.test(n)) return 'audio';
  return null;
};

/** Reads one image, movie or sound file into a media entry. */
export async function loadMediaFile(file: File): Promise<SeqMedia> {
  const kind = kindOf(file);
  if (!kind) throw new Error(`${file.name}: not an image, movie or sound file.`);
  const url = await readUrl(file);
  const m: SeqMedia = { id: mediaId(), name: stripExt(file.name), kind, url, w: 0, h: 0, duration: 0 };
  if (kind === 'image') Object.assign(m, await imageSize(url));
  else if (kind === 'movie') {
    const v = await videoFor(m);
    m.w = v.videoWidth;
    m.h = v.videoHeight;
    m.duration = Number.isFinite(v.duration) ? v.duration : 0;
  } else {
    const b = await audioBuffer(m);
    m.duration = b.duration;
  }
  return m;
}

/** Image sequence: files sorted by name, one frame each. */
export async function loadImageSequence(files: File[]): Promise<SeqMedia> {
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const frames = await Promise.all(sorted.map(readUrl));
  const size = await imageSize(frames[0]!);
  return { id: mediaId(), name: stripExt(sorted[0]!.name).replace(/[_\-.]?\d+$/, '') || 'Sequence', kind: 'imageseq', url: '', frames, ...size, duration: frames.length };
}

// ---------------------------------------------------------------- images

const images = new Map<string, Promise<HTMLImageElement>>();
export function imageOf(url: string): Promise<HTMLImageElement> {
  let p = images.get(url);
  if (!p) {
    p = new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('image decode failed')); im.src = url; });
    images.set(url, p);
    if (images.size > 400) images.delete(images.keys().next().value!);
  }
  return p;
}

// ---------------------------------------------------------------- video

interface VideoSlot { v: HTMLVideoElement; ready: Promise<void>; queue: Promise<unknown>; url: string }
const videos = new Map<string, VideoSlot>();

async function blobUrl(url: string): Promise<string> {
  if (!url.startsWith('data:')) return url;
  const b = await (await fetch(url)).blob();
  return URL.createObjectURL(b);
}

function slotFor(m: SeqMedia): VideoSlot {
  let s = videos.get(m.id);
  if (s && s.url === m.url) return s;
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.crossOrigin = 'anonymous';
  const ready = (async () => {
    v.src = await blobUrl(m.url);
    await new Promise<void>((res, rej) => {
      if (v.readyState >= 2) { res(); return; }
      v.onloadeddata = () => res();
      v.onerror = () => rej(new Error(`${m.name}: this browser cannot decode the movie.`));
    });
  })();
  s = { v, ready, queue: Promise.resolve(), url: m.url };
  videos.set(m.id, s);
  return s;
}

export async function videoFor(m: SeqMedia): Promise<HTMLVideoElement> {
  const s = slotFor(m);
  await s.ready;
  return s.v;
}

/** The movie at time t (seconds), decoded and ready to draw. Seeks are serialised per movie. */
export function videoAt(m: SeqMedia, t: number): Promise<HTMLVideoElement> {
  const s = slotFor(m);
  const job = s.queue.then(async () => {
    await s.ready;
    const v = s.v;
    const dur = Number.isFinite(v.duration) ? v.duration : m.duration;
    const tt = Math.max(0, Math.min(Math.max(0, dur - 1e-3), t));
    if (Math.abs(v.currentTime - tt) > 1e-4 || v.readyState < 2) {
      await new Promise<void>((res) => {
        const done = () => { clearTimeout(timer); v.removeEventListener('seeked', done); res(); };
        const timer = setTimeout(done, 4000);
        v.addEventListener('seeked', done);
        v.currentTime = tt;
      });
    }
    return v;
  });
  s.queue = job.catch(() => undefined);
  return job;
}

// ---------------------------------------------------------------- audio

const buffers = new Map<string, Promise<AudioBuffer>>();
export function audioBuffer(m: SeqMedia): Promise<AudioBuffer> {
  const key = m.id + ':' + m.url.length;
  let p = buffers.get(key);
  if (!p) {
    p = (async () => {
      const data = await (await fetch(m.url)).arrayBuffer();
      // decoding through a 48 kHz context resamples to the mix rate
      const ctx = new OfflineAudioContext(2, 1, AUDIO_RATE);
      try {
        return await ctx.decodeAudioData(data);
      } catch {
        throw new Error(`${m.name}: no audio this browser can decode.`);
      }
    })();
    buffers.set(key, p);
    p.catch(() => buffers.delete(key));
  }
  return p;
}
/** Decoded buffer if it is ready (for drawing waveforms without waiting). */
const readyBuffers = new Map<string, AudioBuffer>();
export function bufferNow(m: SeqMedia): AudioBuffer | null {
  const key = m.id + ':' + m.url.length;
  const b = readyBuffers.get(key);
  if (b) return b;
  void audioBuffer(m).then((x) => readyBuffers.set(key, x)).catch(() => undefined);
  return null;
}

const peaks = new Map<string, Float32Array>();
/** Waveform: peak |amplitude| per 1/100 s. */
export function peaksOf(m: SeqMedia): Float32Array | null {
  const hit = peaks.get(m.id);
  if (hit) return hit;
  const b = bufferNow(m);
  if (!b) return null;
  const per = Math.max(1, Math.round(b.sampleRate / 100));
  const n = Math.ceil(b.length / per);
  const out = new Float32Array(n);
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) {
      let mx = out[i]!;
      const e = Math.min(d.length, (i + 1) * per);
      for (let k = i * per; k < e; k++) { const a = Math.abs(d[k]!); if (a > mx) mx = a; }
      out[i] = mx;
    }
  }
  peaks.set(m.id, out);
  return out;
}

/** Whether a movie has a sound track this browser can decode (sound strips then use the movie's media). */
export async function hasAudio(m: SeqMedia): Promise<boolean> {
  try {
    const b = await audioBuffer(m);
    return b.length > 0;
  } catch {
    return false;
  }
}
