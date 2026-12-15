// Exports the edit: MP4 (H.264 → VP9 → AV1 via WebCodecs + mp4-muxer, AAC or Opus sound),
// WebM (VP9 / VP8 + Opus, own muxer) or a ZIP of PNG frames.
import { timelineOf } from '../store';
import type { StudioDoc } from '../types';
import { hasSound, mixAudio } from './audio';
import { outputSize, renderSeqFrame } from './render';
import { WebmMuxer } from './webm';

export interface ExportJob { cancelled: boolean }
export interface ExportResult { blob: Blob; name: string; frames: number; videoChunks: number; audioChunks: number; videoCodec: string; audioCodec: string | null; note: string }

type VCand = [string, 'avc' | 'vp9' | 'av1' | 'vp8'];

async function pickVideo(cands: VCand[], w: number, h: number, bitrate: number, fps: number): Promise<VCand | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const c of cands) {
    try {
      const sup = await VideoEncoder.isConfigSupported({ codec: c[0], width: w, height: h, bitrate, framerate: fps });
      if (sup.supported) return c;
    } catch { /* next */ }
  }
  return null;
}
async function pickAudio(cands: Array<[string, 'aac' | 'opus']>): Promise<[string, 'aac' | 'opus'] | null> {
  if (typeof AudioEncoder === 'undefined') return null;
  for (const c of cands) {
    try {
      const sup = await AudioEncoder.isConfigSupported({ codec: c[0], sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 });
      if (sup.supported) return c;
    } catch { /* next */ }
  }
  return null;
}

export async function exportSequence(doc: StudioDoc, format: 'mp4' | 'webm' | 'png', job: ExportJob, onProgress: (frame: number, frames: number, canvas: HTMLCanvasElement) => void): Promise<ExportResult> {
  const seq = doc.sequencer;
  if (!seq) throw new Error('The sequencer is empty.');
  const fps = timelineOf(doc).fps;
  const { w, h } = outputSize(doc);
  const from = seq.start, to = seq.end;
  const frames = Math.max(0, to - from + 1);
  const canvas = document.createElement('canvas');
  if (format === 'png') {
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();
    let n = 0;
    for (let f = from; f <= to && !job.cancelled; f++) {
      await renderSeqFrame(doc, f, w, h, { final: true, transparent: true, into: canvas });
      onProgress(f - from + 1, frames, canvas);
      const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/png'));
      zip.file(`frame_${String(f).padStart(4, '0')}.png`, blob);
      n++;
    }
    return { blob: await zip.generateAsync({ type: 'blob' }), name: 'sequence-frames.zip', frames: n, videoChunks: n, audioChunks: 0, videoCodec: 'png', audioCodec: null, note: hasSound(seq) ? 'PNG frames carry no sound.' : '' };
  }
  if (typeof VideoEncoder === 'undefined') throw new Error('This browser cannot encode video (no WebCodecs). Export PNG frames instead, or use Chrome / Edge.');
  const pixels = w * h;
  const bitrate = Math.max(500_000, Math.round(pixels * fps * 0.25));
  const vc = format === 'mp4'
    ? await pickVideo([[pixels <= 921600 ? 'avc1.42001f' : pixels <= 2088960 ? 'avc1.640028' : 'avc1.640033', 'avc'], ['vp09.00.40.08', 'vp9'], ['av01.0.08M.08', 'av1']], w, h, bitrate, fps)
    : await pickVideo([['vp09.00.40.08', 'vp9'], ['vp8', 'vp8'], ['av01.0.08M.08', 'av1']], w, h, bitrate, fps);
  if (!vc) throw new Error(`This browser cannot encode ${format.toUpperCase()} video. Try the other format or PNG frames.`);
  const sound = hasSound(seq);
  const ac = sound ? await pickAudio(format === 'mp4' ? [['mp4a.40.2', 'aac'], ['opus', 'opus']] : [['opus', 'opus']]) : null;
  const notes: string[] = [];
  if (vc[1] !== 'avc' && format === 'mp4') notes.push(`H.264 is not available here: the MP4 uses ${vc[1].toUpperCase()}.`);
  if (sound && !ac) notes.push('This browser cannot encode audio: the video has no sound.');

  let videoChunks = 0, audioChunks = 0;
  let encError: Error | null = null;
  const fail = (e: unknown) => { encError = e instanceof Error ? e : new Error(String(e)); };
  let addV: (c: EncodedVideoChunk, m?: EncodedVideoChunkMetadata) => void;
  let addA: (c: EncodedAudioChunk, m?: EncodedAudioChunkMetadata) => void;
  let finish: () => ArrayBuffer;
  if (format === 'mp4') {
    const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
    const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: vc[1] as 'avc' | 'vp9' | 'av1', width: w, height: h, frameRate: fps }, ...(ac ? { audio: { codec: ac[1], numberOfChannels: 2, sampleRate: 48000 } } : {}), fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
    addV = (c, m) => muxer.addVideoChunk(c, m);
    addA = (c, m) => muxer.addAudioChunk(c, m);
    finish = () => { muxer.finalize(); return muxer.target.buffer; };
  } else {
    const muxer = new WebmMuxer({ codec: vc[1] === 'vp8' ? 'V_VP8' : vc[1] === 'av1' ? 'V_AV1' : 'V_VP9', width: w, height: h, fps }, ac ? { sampleRate: 48000, channels: 2 } : undefined);
    addV = (c) => muxer.addVideoChunk(c);
    addA = (c, m) => muxer.addAudioChunk(c, m);
    finish = () => muxer.finalize();
  }
  const enc = new VideoEncoder({ output: (c, m) => { videoChunks++; addV(c, m); }, error: fail });
  enc.configure({ codec: vc[0], width: w, height: h, bitrate, framerate: fps });
  for (let f = from; f <= to && !job.cancelled; f++) {
    await renderSeqFrame(doc, f, w, h, { final: true, into: canvas });
    onProgress(f - from + 1, frames, canvas);
    const i = f - from;
    const vf = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    enc.encode(vf, { keyFrame: i % Math.max(1, Math.round(fps * 2)) === 0 });
    vf.close();
    // keep the encoder queue short
    while (enc.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 5));
    if (encError) throw encError;
  }
  await enc.flush();
  enc.close();
  if (ac && !job.cancelled) {
    const mix = await mixAudio(seq, from, to, fps);
    const aenc = new AudioEncoder({ output: (c, m) => { audioChunks++; addA(c, m); }, error: fail });
    aenc.configure({ codec: ac[0], sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 });
    const block = 4800;
    for (let i = 0; i < mix.left.length; i += block) {
      const n = Math.min(block, mix.left.length - i);
      const data = new Float32Array(n * 2);
      data.set(mix.left.subarray(i, i + n), 0);
      data.set(mix.right.subarray(i, i + n), n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data });
      aenc.encode(ad);
      ad.close();
    }
    await aenc.flush();
    aenc.close();
    if (encError) throw encError;
  }
  const buf = finish();
  return {
    blob: new Blob([buf], { type: format === 'mp4' ? 'video/mp4' : 'video/webm' }),
    name: `sequence.${format}`,
    frames: Math.min(frames, videoChunks),
    videoChunks,
    audioChunks,
    videoCodec: vc[0],
    audioCodec: ac ? ac[0] : null,
    note: notes.join(' '),
  };
}
