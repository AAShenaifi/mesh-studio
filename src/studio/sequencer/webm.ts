// Minimal WebM (Matroska) muxer for WebCodecs output: one VP8 / VP9 / AV1 video track and an
// optional Opus track, clusters per video keyframe, cues for seeking, written in memory.

type Bytes = Uint8Array;

function idBytes(id: number): Bytes {
  const out: number[] = [];
  let v = id;
  while (v > 0) { out.unshift(v & 0xff); v = Math.floor(v / 256); }
  return new Uint8Array(out);
}
function sizeBytes(n: number): Bytes {
  let len = 1;
  while (len < 8 && n >= 2 ** (7 * len) - 1) len++;
  const out = new Uint8Array(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) { out[i] = v & 0xff; v = Math.floor(v / 256); }
  out[0]! |= 1 << (8 - len);
  return out;
}
function concat(parts: Bytes[]): Bytes {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function el(id: number, ...children: Bytes[]): Bytes {
  const body = concat(children);
  return concat([idBytes(id), sizeBytes(body.length), body]);
}
function uint(id: number, v: number, width?: number): Bytes {
  const out: number[] = [];
  let x = v;
  do { out.unshift(x & 0xff); x = Math.floor(x / 256); } while (x > 0);
  while (width && out.length < width) out.unshift(0);
  return el(id, new Uint8Array(out));
}
function float(id: number, v: number): Bytes {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v);
  return el(id, b);
}
const str = (id: number, s: string) => el(id, new TextEncoder().encode(s));

interface Frame { track: 1 | 2; ts: number; key: boolean; data: Bytes }

export interface WebmVideo { codec: 'V_VP8' | 'V_VP9' | 'V_AV1'; width: number; height: number; fps: number }
export interface WebmAudio { sampleRate: number; channels: number; /** OpusHead (decoderConfig.description) when the encoder gives one. */ description?: Bytes }

export class WebmMuxer {
  private frames: Frame[] = [];
  constructor(private video: WebmVideo, private audio?: WebmAudio) {}

  addVideoChunk(c: EncodedVideoChunk) {
    const data = new Uint8Array(c.byteLength);
    c.copyTo(data);
    this.frames.push({ track: 1, ts: c.timestamp, key: c.type === 'key', data });
  }
  addAudioChunk(c: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) {
    if (meta?.decoderConfig?.description && this.audio && !this.audio.description) {
      const d = meta.decoderConfig.description;
      this.audio.description = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice() : new Uint8Array(d as ArrayBuffer).slice();
    }
    const data = new Uint8Array(c.byteLength);
    c.copyTo(data);
    this.frames.push({ track: 2, ts: c.timestamp, key: true, data });
  }

  private opusHead(): Bytes {
    if (this.audio?.description?.length) return this.audio.description;
    const b = new Uint8Array(19);
    b.set(new TextEncoder().encode('OpusHead'));
    const dv = new DataView(b.buffer);
    b[8] = 1;
    b[9] = this.audio?.channels ?? 2;
    dv.setUint16(10, 312, true);
    dv.setUint32(12, this.audio?.sampleRate ?? 48000, true);
    dv.setInt16(16, 0, true);
    b[18] = 0;
    return b;
  }

  finalize(): ArrayBuffer {
    const v = this.video;
    const frames = [...this.frames].sort((a, b) => a.ts - b.ts || a.track - b.track);
    const lastVideo = frames.filter((f) => f.track === 1).pop();
    const durMs = lastVideo ? lastVideo.ts / 1000 + 1000 / v.fps : 0;
    const header = el(0x1a45dfa3, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), str(0x4282, 'webm'), uint(0x4287, 4), uint(0x4285, 2));
    const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000), str(0x4d80, 'Mesh Studio'), str(0x5741, 'Mesh Studio'), float(0x4489, durMs));
    const tracksList = [el(0xae, uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), str(0x86, v.codec), uint(0x23e383, Math.round(1e9 / v.fps)), el(0xe0, uint(0xb0, v.width), uint(0xba, v.height)))];
    if (this.audio) tracksList.push(el(0xae, uint(0xd7, 2), uint(0x73c5, 2), uint(0x83, 2), str(0x86, 'A_OPUS'), el(0x63a2, this.opusHead()), uint(0x56aa, 6_500_000), uint(0x56bb, 80_000_000), el(0xe1, float(0xb5, this.audio.sampleRate), uint(0x9f, this.audio.channels))));
    const tracks = el(0x1654ae6b, ...tracksList);
    // clusters: a new one at every video keyframe (and before the 16-bit relative time runs out)
    const clusters: Array<{ time: number; bytes: Bytes }> = [];
    let cur: { time: number; blocks: Bytes[] } | null = null;
    const flush = () => { if (cur) clusters.push({ time: cur.time, bytes: el(0x1f43b675, uint(0xe7, cur.time), ...cur.blocks) }); cur = null; };
    for (const f of frames) {
      const ms = Math.round(f.ts / 1000);
      if (!cur || (f.track === 1 && f.key) || ms - cur.time > 30000) { flush(); cur = { time: ms, blocks: [] }; }
      const hdr = new Uint8Array(4);
      hdr[0] = 0x80 | f.track;
      new DataView(hdr.buffer).setInt16(1, ms - cur.time);
      hdr[3] = f.key ? 0x80 : 0;
      cur.blocks.push(el(0xa3, hdr, f.data));
    }
    flush();
    // cues before the clusters, with fixed-width positions so their size is known up front
    const cueFor = (time: number, pos: number) => el(0xbb, uint(0xb3, time), el(0xb7, uint(0xf7, 1), uint(0xf1, pos, 8)));
    const cuesSize = el(0x1c53bb6b, ...clusters.map((c) => cueFor(c.time, 0))).length;
    let pos = info.length + tracks.length + cuesSize;
    const cuePoints: Bytes[] = [];
    for (const c of clusters) { cuePoints.push(cueFor(c.time, pos)); pos += c.bytes.length; }
    const cues = el(0x1c53bb6b, ...cuePoints);
    const segment = el(0x18538067, info, tracks, cues, ...clusters.map((c) => c.bytes));
    const out = concat([header, segment]);
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  }
}

/** Reads a WebM back: duration (ms) and block counts per track (used by tests and the export report). */
export function inspectWebm(buf: ArrayBuffer): { durationMs: number; blocks: Record<number, number>; codecs: string[]; width: number; height: number } {
  const b = new Uint8Array(buf);
  const dv = new DataView(buf);
  const res = { durationMs: 0, blocks: {} as Record<number, number>, codecs: [] as string[], width: 0, height: 0 };
  const vint = (p: number, keepMarker: boolean): [number, number] => {
    const first = b[p]!;
    let len = 1;
    while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
    let v = keepMarker ? first : first & (0xff >> len);
    for (let i = 1; i < len; i++) v = v * 256 + b[p + i]!;
    return [v, len];
  };
  const MASTERS = new Set([0x18538067, 0x1654ae6b, 0xae, 0xe0, 0xe1, 0x1f43b675, 0x1549a966]);
  const walk = (start: number, end: number) => {
    let p = start;
    while (p < end) {
      const [id, il] = vint(p, true);
      const [size, sl] = vint(p + il, false);
      const body = p + il + sl;
      if (MASTERS.has(id)) walk(body, Math.min(end, body + size));
      else if (id === 0x4489) res.durationMs = size === 8 ? dv.getFloat64(body) : dv.getFloat32(body);
      else if (id === 0x86) res.codecs.push(new TextDecoder().decode(b.subarray(body, body + size)));
      else if (id === 0xb0 || id === 0xba) { let v = 0; for (let i = 0; i < size; i++) v = v * 256 + b[body + i]!; if (id === 0xb0) res.width = v; else res.height = v; }
      else if (id === 0xa3) { const [tn] = vint(body, false); res.blocks[tn] = (res.blocks[tn] ?? 0) + 1; }
      p = body + size;
    }
  };
  walk(0, b.length);
  return res;
}
