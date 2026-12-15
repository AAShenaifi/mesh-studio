// Prusa binary G-code (.bgcode) reader: file header, blocks (metadata / G-code / thumbnails),
// CRC32 checks, and the three payload codings PrusaSlicer writes:
//   compression  0 none · 1 deflate (zlib) · 2 heatshrink window 11 lookahead 4 · 3 heatshrink 12/4
//   G-code       0 plain · 1 MeatPack · 2 MeatPack keeping comments
// Format: https://github.com/prusa3d/libbgcode (doc/specifications.md). The MeatPack decoder follows
// libbgcode's unbinarize() (AGPL-3.0, see PORTED.md); heatshrink is the LZSS bit format of
// github.com/atomicobject/heatshrink (ISC).

export interface BgcodeBlock { type: number; compression: number; size: number; encoding?: number }
export interface BgcodeFile {
  version: number;
  checksum: 'none' | 'crc32';
  gcode: string;
  /** key → value of the file / printer / print / slicer metadata blocks (INI encoded). */
  metadata: { file: Record<string, string>; printer: Record<string, string>; print: Record<string, string>; slicer: Record<string, string> };
  thumbnails: Array<{ format: 'png' | 'jpg' | 'qoi'; width: number; height: number; data: Uint8Array }>;
  blocks: BgcodeBlock[];
  /** Blocks whose CRC32 did not match. */
  badChecksums: number;
}

const BLOCK_NAMES = ['file metadata', 'G-code', 'slicer metadata', 'printer metadata', 'print metadata', 'thumbnail'];

let crcTable: Uint32Array | null = null;
export function crc32(data: Uint8Array, crc = 0): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  crc = ~crc >>> 0;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return ~crc >>> 0;
}

/** Heatshrink LZSS decoder (static parameters: window bits, lookahead bits). */
export function heatshrinkDecode(src: Uint8Array, windowBits: number, lookaheadBits: number, expected?: number): Uint8Array {
  let out = new Uint8Array(expected ?? src.length * 3);
  let o = 0;
  let bytePos = 0, bitMask = 0, cur = 0;
  const bits = (count: number): number => {
    let v = 0;
    for (let i = 0; i < count; i++) {
      if (bitMask === 0) {
        if (bytePos >= src.length) return -1;
        cur = src[bytePos++]!;
        bitMask = 0x80;
      }
      v = (v << 1) | (cur & bitMask ? 1 : 0);
      bitMask >>= 1;
    }
    return v;
  };
  const ensure = (k: number) => {
    if (o + k <= out.length) return;
    const b = new Uint8Array(Math.max(out.length * 2, o + k));
    b.set(out);
    out = b;
  };
  for (;;) {
    if (expected !== undefined && o >= expected) break;
    const tag = bits(1);
    if (tag < 0) break;
    if (tag === 1) {
      const b = bits(8);
      if (b < 0) break;
      ensure(1);
      out[o++] = b;
    } else {
      const idx = bits(windowBits);
      if (idx < 0) break;
      const cnt = bits(lookaheadBits);
      if (cnt < 0) break;
      const off = idx + 1, count = cnt + 1;
      if (off > o) throw new Error('heatshrink: back-reference before the start of the data');
      ensure(count);
      for (let i = 0; i < count; i++, o++) out[o] = out[o - off]!;
    }
  }
  return out.subarray(0, o);
}

/** MeatPack decoder (libbgcode unbinarize, including the spaces it puts back into G lines). */
export function meatpackDecode(src: Uint8Array): string {
  const SIGNAL = 0xff, ENABLE = 251, DISABLE = 250, RESET = 249, NOSPACE_ON = 247, NOSPACE_OFF = 246;
  let unbinarizing = false, nospace = false, cmdActive = false, cmdCount = 0, fullCharQueue = 0, charBuf = 0;
  const outBuf: number[] = [];
  const getChar = (c: number): number => {
    switch (c) {
      case 0b1010: return 46; // .
      case 0b1011: return nospace ? 69 : 32; // E or space
      case 0b1100: return 10;
      case 0b1101: return 71; // G
      case 0b1110: return 88; // X
      default: return c <= 9 ? 48 + c : 0;
    }
  };
  const rx = (c: number) => {
    if (!unbinarizing) { outBuf.push(c); return; }
    if (fullCharQueue > 0) {
      outBuf.push(c);
      if (charBuf > 0) { outBuf.push(charBuf); charBuf = 0; }
      fullCharQueue--;
      return;
    }
    const firstFull = (c & 0x0f) === 0x0f, secondFull = (c & 0xf0) === 0xf0;
    const c0 = firstFull ? 0 : getChar(c & 0xf), c1 = secondFull ? 0 : getChar((c >> 4) & 0xf);
    if (firstFull) {
      fullCharQueue++;
      if (secondFull) fullCharQueue++;
      else charBuf = c1;
    } else {
      outBuf.push(c0);
      if (c0 !== 10) {
        if (secondFull) fullCharQueue++;
        else outBuf.push(c1);
      }
    }
  };
  const PARAMS = new Set([88, 89, 90, 69, 70, 73, 74, 82, 83, 71, 80, 87, 72, 67, 65]); // X Y Z E F I J R S G P W H C A
  const dst: number[] = [];
  let addSpace = false;
  for (let i = 0; i < src.length; i++) {
    const b = src[i]!;
    if (b === SIGNAL) {
      if (cmdCount > 0) { cmdActive = true; cmdCount = 0; } else cmdCount++;
    } else if (cmdActive) {
      if (b === ENABLE) unbinarizing = true;
      else if (b === DISABLE || b === RESET) unbinarizing = false;
      else if (b === NOSPACE_ON) nospace = true;
      else if (b === NOSPACE_OFF) nospace = false;
      cmdActive = false;
    } else {
      if (cmdCount > 0) { rx(SIGNAL); cmdCount = 0; }
      rx(b);
    }
    for (let k = 0; k < outBuf.length; k++) {
      const ch = outBuf[k]!;
      const last = dst.length ? dst[dst.length - 1]! : 10;
      let newLine = false;
      if (ch === 71 && last === 10) { addSpace = true; newLine = true; }
      else if (ch === 10) addSpace = false;
      if (!newLine && addSpace && last !== 32 && PARAMS.has(ch)) dst.push(32);
      if (ch !== 10 || dst.length === 0 || dst[dst.length - 1] !== 10) dst.push(ch);
    }
    outBuf.length = 0;
  }
  // chunked decode to avoid huge argument lists
  let s = '';
  for (let i = 0; i < dst.length; i += 32768) s += String.fromCharCode(...dst.slice(i, i + 32768));
  return s;
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function decompress(data: Uint8Array, compression: number, size: number): Promise<Uint8Array> {
  switch (compression) {
    case 0: return data;
    case 1: return inflate(data);
    case 2: return heatshrinkDecode(data, 11, 4, size);
    case 3: return heatshrinkDecode(data, 12, 4, size);
    default: throw new Error(`bgcode: unknown compression ${compression}`);
  }
}

const parseIni = (text: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const l of text.split('\n')) {
    const i = l.indexOf('=');
    if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return out;
};

export const isBgcode = (b: Uint8Array) => b.length >= 10 && b[0] === 0x47 && b[1] === 0x43 && b[2] === 0x44 && b[3] === 0x45; // GCDE

/** Decodes a whole .bgcode file. */
export async function decodeBgcode(bytes: Uint8Array): Promise<BgcodeFile> {
  if (!isBgcode(bytes)) throw new Error('Not a binary G-code file (no GCDE header).');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);
  const ck = dv.getUint16(8, true);
  if (ck > 1) throw new Error(`bgcode: unknown checksum type ${ck}`);
  const csSize = ck === 1 ? 4 : 0;
  let p = 10;
  const blocks: BgcodeBlock[] = [];
  const meta: BgcodeFile['metadata'] = { file: {}, printer: {}, print: {}, slicer: {} };
  const thumbnails: BgcodeFile['thumbnails'] = [];
  const gparts: string[] = [];
  const dec = new TextDecoder();
  let bad = 0;
  while (p + 8 <= bytes.length) {
    const start = p;
    const type = dv.getUint16(p, true), compression = dv.getUint16(p + 2, true), usize = dv.getUint32(p + 4, true);
    p += 8;
    let csize = usize;
    if (compression !== 0) { csize = dv.getUint32(p, true); p += 4; }
    if (type > 5) throw new Error(`bgcode: unknown block type ${type} at byte ${start}`);
    const paramSize = type === 5 ? 6 : 2;
    const params = bytes.subarray(p, p + paramSize);
    p += paramSize;
    const payload = bytes.subarray(p, p + csize);
    p += csize;
    if (p + csSize > bytes.length) throw new Error(`bgcode: ${BLOCK_NAMES[type]} block is cut off`);
    if (ck === 1) {
      const want = dv.getUint32(p, true);
      if (crc32(bytes.subarray(start, p)) !== want) bad++;
      p += 4;
    }
    const pdv = new DataView(params.buffer, params.byteOffset, params.byteLength);
    const raw = await decompress(payload, compression, usize);
    if (type === 5) {
      const fmt = pdv.getUint16(0, true);
      thumbnails.push({ format: fmt === 0 ? 'png' : fmt === 1 ? 'jpg' : 'qoi', width: pdv.getUint16(2, true), height: pdv.getUint16(4, true), data: raw.slice() });
      blocks.push({ type, compression, size: usize });
      continue;
    }
    const encoding = pdv.getUint16(0, true);
    blocks.push({ type, compression, size: usize, encoding });
    if (type === 1) gparts.push(encoding === 0 ? dec.decode(raw) : meatpackDecode(raw));
    else {
      const ini = parseIni(dec.decode(raw));
      const key = (['file', 'file', 'slicer', 'printer', 'print'] as const)[type]!;
      Object.assign(meta[key], ini);
    }
  }
  return { version, checksum: ck === 1 ? 'crc32' : 'none', gcode: gparts.join(''), metadata: meta, thumbnails, blocks, badChecksums: bad };
}
