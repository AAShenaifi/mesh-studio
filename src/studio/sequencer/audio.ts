// Sequencer sound: the offline mix used by exports (sample-exact volume keys, pan, speed) and live
// playback through WebAudio while the preview plays.
import { activeAt, sourceFrame, stripEnd, volumeAt } from './model';
import { AUDIO_RATE, audioBuffer } from './media';
import type { SeqStrip, SequencerData } from './types';

export interface Mix { left: Float32Array; right: Float32Array; rate: number; strips: number }

const audible = (seq: SequencerData) => seq.strips.filter((s) => s.type === 'audio' && !s.mute && s.media && seq.media.some((m) => m.id === s.media));

/** Mixes the sound strips for timeline frames [from, to] (inclusive) at 48 kHz stereo. */
export async function mixAudio(seq: SequencerData, from: number, to: number, fps: number, rate = AUDIO_RATE): Promise<Mix> {
  const n = Math.max(0, Math.round(((to - from + 1) / fps) * rate));
  const left = new Float32Array(n), right = new Float32Array(n);
  const strips = audible(seq);
  for (const s of strips) {
    const m = seq.media.find((x) => x.id === s.media)!;
    let buf: AudioBuffer;
    try { buf = await audioBuffer(m); } catch { continue; }
    const chL = buf.getChannelData(0), chR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : chL;
    const pan = Math.max(-1, Math.min(1, s.pan ?? 0));
    const gl = Math.min(1, 1 - pan), gr = Math.min(1, 1 + pan);
    const i0 = Math.max(0, Math.floor(((s.start - from) / fps) * rate));
    const i1 = Math.min(n, Math.ceil(((stripEnd(s) - from) / fps) * rate));
    for (let i = i0; i < i1; i++) {
      const tf = from + (i / rate) * fps;
      if (!activeAt(s, tf)) continue;
      const src = (sourceFrame(s, tf) / fps) * buf.sampleRate;
      const k = Math.floor(src);
      if (k < 0 || k >= buf.length) continue;
      const f = src - k;
      const k2 = Math.min(buf.length - 1, k + 1);
      const g = volumeAt(s, tf);
      left[i]! += (chL[k]! * (1 - f) + chL[k2]! * f) * g * gl;
      right[i]! += (chR[k]! * (1 - f) + chR[k2]! * f) * g * gr;
    }
  }
  return { left, right, rate, strips: strips.length };
}

export const hasSound = (seq: SequencerData) => audible(seq).length > 0;

// ---------------------------------------------------------------- live playback

let ctx: AudioContext | null = null;
let live: Array<AudioScheduledSourceNode> = [];

export function stopAudio() {
  for (const n of live) { try { n.stop(); } catch { /* already stopped */ } }
  live = [];
}

/** Starts the sound strips from timeline frame `from`, in sync with a preview that plays at fps. */
export async function playAudio(seq: SequencerData, from: number, fps: number): Promise<void> {
  stopAudio();
  const strips = audible(seq).filter((s) => stripEnd(s) > from);
  if (!strips.length) return;
  ctx ??= new AudioContext({ sampleRate: AUDIO_RATE });
  if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
  const now = ctx.currentTime + 0.05;
  for (const s of strips) {
    const m = seq.media.find((x) => x.id === s.media)!;
    let buf: AudioBuffer;
    try { buf = await audioBuffer(m); } catch { continue; }
    const startFrame = Math.max(from, s.start);
    const when = now + (startFrame - from) / fps;
    const offset = sourceFrame(s, startFrame) / fps;
    if (offset >= buf.duration) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = s.speed;
    const gain = ctx.createGain();
    gainCurve(gain.gain, s, startFrame, when, fps);
    const pan = ctx.createStereoPanner();
    pan.pan.value = s.pan ?? 0;
    src.connect(gain).connect(pan).connect(ctx.destination);
    src.start(when, Math.max(0, offset), ((stripEnd(s) - startFrame) * s.speed) / fps);
    live.push(src);
  }
}

function gainCurve(p: AudioParam, s: SeqStrip, startFrame: number, when: number, fps: number) {
  p.setValueAtTime(volumeAt(s, startFrame), when);
  for (const k of [...(s.volumeKeys ?? [])].sort((a, b) => a.frame - b.frame)) {
    if (k.frame <= startFrame) continue;
    p.linearRampToValueAtTime(volumeAt(s, k.frame), when + (k.frame - startFrame) / fps);
  }
}
