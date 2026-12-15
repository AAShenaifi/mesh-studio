// Printer-native resin files: Chitubox .ctb (version 2 layout, layer data not encrypted: key 0, which is how
// Chitubox writes files with encryption off) and Elegoo .goo (Elegoo's published open format). Written from public format descriptions:
// cbiffle/catibo "cbddlp-ctb" notes and the msla_format GOO reader. Each writer has a reader, so files are checked
// by reading them back.

export interface ResinFileInfo {
  resX: number; resY: number; width: number; depth: number; height: number;
  layer: number; bottomLayers: number; exposure: number; bottomExposure: number;
  lift: number; liftSpeed: number; retractSpeed: number; lightOff: number;
  mirror: boolean; printTime: number; volumeMl: number; machine: string;
}

// ------------------------------------------------------------------ layer pictures (our grey PNGs)

/** Grey pixels (resX × resY, one byte each) of a PNG made by greyPng (8-bit grey, filter 0 on every row). */
export async function pngPixels(blob: Blob): Promise<{ w: number; h: number; px: Uint8Array }> {
  const b = new Uint8Array(await blob.arrayBuffer()), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 8, w = 0, h = 0;
  const idat: Uint8Array[] = [];
  while (o < b.length) {
    const len = dv.getUint32(o), type = String.fromCharCode(...b.subarray(o + 4, o + 8));
    if (type === 'IHDR') { w = dv.getUint32(o + 8); h = dv.getUint32(o + 12); if (b[o + 16] !== 8 || b[o + 17] !== 0) throw new Error('Not an 8-bit grey picture.'); }
    if (type === 'IDAT') idat.push(b.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = new Uint8Array(await new Response(new Blob(idat as BlobPart[]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (w + 1)]!;
    const row = raw.subarray(y * (w + 1) + 1, (y + 1) * (w + 1));
    if (f === 0) px.set(row, y * w);
    else if (f === 1) { let a = 0; for (let x = 0; x < w; x++) { a = (row[x]! + a) & 255; px[y * w + x] = a; } }
    else if (f === 2) for (let x = 0; x < w; x++) px[y * w + x] = (row[x]! + (y ? px[(y - 1) * w + x]! : 0)) & 255;
    else throw new Error(`PNG filter ${f} is not supported here.`);
  }
  return { w, h, px };
}

/** Adds a layer to a small preview: the most-lit value of each block over all layers (white part on black). */
export function addPreview(out: Uint8Array, L: Uint8Array, w: number, h: number, pw: number, ph: number) {
  for (let y = 0; y < ph; y++) {
    const sy = Math.min(h - 1, Math.floor(((y + 0.5) * h) / ph));
    for (let x = 0; x < pw; x++) { const v = L[sy * w + Math.min(w - 1, Math.floor(((x + 0.5) * w) / pw))]!; if (v > out[y * pw + x]!) out[y * pw + x] = v; }
  }
}
/** Layers are read one at a time (a 12K screen is 59 million pixels per layer): encoded data and previews are kept. */
export type LayerSource = { count: number; get: (i: number) => Promise<Uint8Array> };
async function encodeAll(src: LayerSource, info: ResinFileInfo, enc: (px: Uint8Array) => Uint8Array, sizes: Array<[number, number]>, progress?: (f: number) => void) {
  const prev = sizes.map(([w, h]) => new Uint8Array(w * h)), data: Uint8Array[] = [];
  for (let i = 0; i < src.count; i++) {
    const L = await src.get(i);
    if (L.length !== info.resX * info.resY) throw new Error('A layer does not match the printer screen.');
    sizes.forEach(([w, h], k) => addPreview(prev[k]!, L, info.resX, info.resY, w, h));
    data.push(enc(L));
    progress?.((i + 1) / src.count);
  }
  return { prev, data };
}
const rgb565 = (g: number) => (((g >> 3) << 11) | ((g >> 2) << 5) | (g >> 3)) & 0xffff;

class Out {
  buf = new Uint8Array(1 << 16); n = 0;
  private room(k: number) { if (this.n + k <= this.buf.length) return; let c = this.buf.length; while (c < this.n + k) c *= 2; const b = new Uint8Array(c); b.set(this.buf.subarray(0, this.n)); this.buf = b; }
  u8(v: number) { this.room(1); this.buf[this.n++] = v & 255; }
  bytes(a: ArrayLike<number>) { this.room(a.length); this.buf.set(a, this.n); this.n += a.length; }
  u16(v: number, le: boolean) { this.room(2); new DataView(this.buf.buffer).setUint16(this.n, v, le); this.n += 2; }
  u32(v: number, le: boolean) { this.room(4); new DataView(this.buf.buffer).setUint32(this.n, v >>> 0, le); this.n += 4; }
  f32(v: number, le: boolean) { this.room(4); new DataView(this.buf.buffer).setFloat32(this.n, v, le); this.n += 4; }
  zero(k: number) { this.room(k); this.buf.fill(0, this.n, this.n + k); this.n += k; }
  str(s: string, len: number) { const t = new TextEncoder().encode(s).subarray(0, len); this.bytes(t); this.zero(len - t.length); }
  setU32(at: number, v: number, le: boolean) { new DataView(this.buf.buffer).setUint32(at, v >>> 0, le); }
  done() { return this.buf.slice(0, this.n); }
}

/** Runs of equal values (value, count) over a picture. Long runs are skipped 4 bytes at a time. */
function runs(px: Uint8Array, map: ((v: number) => number) | null, each: (v: number, n: number) => void) {
  const n = px.length, words = px.byteOffset % 4 === 0 ? new Uint32Array(px.buffer, px.byteOffset, n >> 2) : null;
  let i = 0, pend = -1, pendN = 0;
  while (i < n) {
    const raw = px[i]!;
    let j = i + 1;
    if (words) {
      while (j < n && (j & 3) && px[j] === raw) j++;
      if (!(j & 3) && j < n && px[j] === raw) { const w = raw * 0x01010101; let k = j >> 2; while (k < words.length && words[k] === w) k++; j = k << 2; }
    }
    while (j < n && px[j] === raw) j++;
    const v = map ? map(raw) : raw;
    // neighbouring raw values that map to the same value are one run
    if (v === pend) pendN += j - i; else { if (pendN) each(pend, pendN); pend = v; pendN = j - i; }
    i = j;
  }
  if (pendN) each(pend, pendN);
}

// ------------------------------------------------------------------ Chitubox .ctb

const CTB_MAGIC = 0x12fd0086, CTB_HEAD = 0x70, CTB_LAYER = 36, CTB_EXT = 0x3c, CTB_EXT2 = 0x4c;

/** Chitubox layer RLE: 7-bit grey; bit 7 set = a run, whose length (big-endian, 1–4 bytes) follows. */
export function ctbLayer(px: Uint8Array): Uint8Array {
  const o = new Out();
  runs(px, (v) => v >> 1, (v, n) => {
    while (n > 0) {
      const k = Math.min(n, 0x0fffffff);
      if (k === 1) o.u8(v);
      else {
        o.u8(v | 0x80);
        if (k < 0x80) o.u8(k);
        else if (k < 0x4000) { o.u8(0x80 | (k >> 8)); o.u8(k); }
        else if (k < 0x200000) { o.u8(0xc0 | (k >> 16)); o.u8(k >> 8); o.u8(k); }
        else { o.u8(0xe0 | (k >> 24)); o.u8(k >> 16); o.u8(k >> 8); o.u8(k); }
      }
      n -= k;
    }
  });
  return o.done();
}
export function ctbLayerDecode(d: Uint8Array, count: number): Uint8Array {
  const px = new Uint8Array(count);
  let i = 0, p = 0;
  while (i < d.length) {
    const b = d[i++]!, v = b & 0x7f;
    let n = 1;
    if (b & 0x80) {
      const c = d[i++]!;
      if ((c & 0x80) === 0) n = c;
      else if ((c & 0xc0) === 0x80) n = ((c & 0x3f) << 8) | d[i++]!;
      else if ((c & 0xe0) === 0xc0) { n = ((c & 0x1f) << 16) | (d[i]! << 8) | d[i + 1]!; i += 2; }
      else { n = (c & 0x0f) * 0x1000000 + (d[i]! << 16) + (d[i + 1]! << 8) + d[i + 2]!; i += 3; }
    }
    const g = v === 0x7f ? 255 : v << 1;
    px.fill(g, p, Math.min(count, p + n)); p += n;
  }
  if (p !== count) throw new Error(`Layer has ${p} pixels, expected ${count}.`);
  return px;
}
/** Chitubox preview RLE: RGB565 words with bit 5 marking a run; the next word 0x3nnn holds the extra copies. */
function ctbPreview(o: Out, grey: Uint8Array) {
  runs(grey, null, (v, n) => {
    const c = rgb565(v) & ~0x20;
    while (n > 0) { const k = Math.min(n, 0xfff + 1); if (k === 1) o.u16(c, true); else { o.u16(c | 0x20, true); o.u16(0x3000 | (k - 1), true); } n -= k; }
  });
}

export async function writeCtb(info: ResinFileInfo, src: LayerSource, progress?: (f: number) => void): Promise<Uint8Array> {
  const { prev: pv, data: enc } = await encodeAll(src, info, ctbLayer, [[400, 300], [200, 125]], progress);
  const o = new Out(), le = true, N = src.count;
  o.zero(CTB_HEAD);
  // previews
  const prev = (pw: number, ph: number, g: Uint8Array) => { const at = o.n; o.zero(32); const data = o.n; ctbPreview(o, g); const end = o.n; o.setU32(at, pw, le); o.setU32(at + 4, ph, le); o.setU32(at + 8, data, le); o.setU32(at + 12, end - data, le); return at; };
  const large = prev(400, 300, pv[0]!), small = prev(200, 125, pv[1]!);
  // print parameters
  const ext = o.n;
  o.f32(info.lift, le); o.f32(info.liftSpeed, le); o.f32(info.lift, le); o.f32(info.liftSpeed, le); o.f32(info.retractSpeed, le);
  o.f32(info.volumeMl, le); o.f32(0, le); o.f32(0, le); o.f32(info.lightOff, le); o.f32(info.lightOff, le); o.u32(info.bottomLayers, le);
  o.zero(CTB_EXT - (o.n - ext));
  // slicer info + machine name
  const ext2 = o.n;
  o.zero(CTB_EXT2);
  const mName = o.n; const mBytes = new TextEncoder().encode(info.machine); o.bytes(mBytes);
  o.setU32(ext2 + 0x1c, mName, le); o.setU32(ext2 + 0x20, mBytes.length, le); o.setU32(ext2 + 0x24, 0xf, le); o.setU32(ext2 + 0x28, 0, le);
  o.setU32(ext2 + 0x2c, 1, le); o.setU32(ext2 + 0x30, 0x01090000, le); o.setU32(ext2 + 0x34, 0x200, le);
  // layer table, then the layers
  const table = o.n; o.zero(N * CTB_LAYER);
  enc.forEach((d, i) => {
    const at = o.n; o.bytes(d);
    const t = table + i * CTB_LAYER, dv = new DataView(o.buf.buffer);
    dv.setFloat32(t, +(info.layer * (i + 1)).toFixed(5), le); dv.setFloat32(t + 4, i < info.bottomLayers ? info.bottomExposure : info.exposure, le); dv.setFloat32(t + 8, info.lightOff, le);
    dv.setUint32(t + 12, at, le); dv.setUint32(t + 16, d.length, le);
  });
  const dv = new DataView(o.buf.buffer);
  const h = (off: number, v: number, f = false) => (f ? dv.setFloat32(off, v, le) : dv.setUint32(off, v >>> 0, le));
  h(0x00, CTB_MAGIC); h(0x04, 2); h(0x08, info.width, true); h(0x0c, info.depth, true); h(0x10, info.height, true);
  h(0x1c, info.layer * N, true); h(0x20, info.layer, true); h(0x24, info.exposure, true); h(0x28, info.bottomExposure, true); h(0x2c, info.lightOff, true);
  h(0x30, info.bottomLayers); h(0x34, info.resX); h(0x38, info.resY); h(0x3c, large); h(0x40, table); h(0x44, N); h(0x48, small);
  h(0x4c, Math.round(info.printTime)); h(0x50, info.mirror ? 1 : 0); h(0x54, ext); h(0x58, CTB_EXT); h(0x5c, 1);
  dv.setUint16(0x60, 255, le); dv.setUint16(0x62, 255, le); h(0x64, 0); h(0x68, ext2); h(0x6c, CTB_EXT2);
  return o.done();
}

export function readCtb(b: Uint8Array) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), le = true;
  if (dv.getUint32(0, le) !== CTB_MAGIC) throw new Error('Not a .ctb file.');
  if (dv.getUint32(0x64, le) !== 0) throw new Error('Encrypted .ctb layers are not read here.');
  const resX = dv.getUint32(0x34, le), resY = dv.getUint32(0x38, le), N = dv.getUint32(0x44, le), table = dv.getUint32(0x40, le);
  const ext2 = dv.getUint32(0x68, le);
  const layers = Array.from({ length: N }, (_, i) => {
    const t = table + i * CTB_LAYER;
    const at = dv.getUint32(t + 12, le), len = dv.getUint32(t + 16, le);
    return { z: dv.getFloat32(t, le), exposure: dv.getFloat32(t + 4, le), data: b.subarray(at, at + len) };
  });
  return {
    version: dv.getUint32(4, le), resX, resY, width: dv.getFloat32(8, le), depth: dv.getFloat32(12, le), layer: dv.getFloat32(0x20, le), bottomLayers: dv.getUint32(0x30, le),
    exposure: dv.getFloat32(0x24, le), bottomExposure: dv.getFloat32(0x28, le), machine: new TextDecoder().decode(b.subarray(dv.getUint32(ext2 + 0x1c, le), dv.getUint32(ext2 + 0x1c, le) + dv.getUint32(ext2 + 0x20, le))),
    layers, pixels: (i: number) => ctbLayerDecode(layers[i]!.data, resX * resY),
  };
}

// ------------------------------------------------------------------ Elegoo .goo (big-endian)

const GOO_MAGIC = [0x07, 0x00, 0x00, 0x00, 0x44, 0x4c, 0x50, 0x00], GOO_END = [0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x00, 0x44, 0x4c, 0x50, 0x00], GOO_HEAD = 0x2fb95;

/** GOO layer RLE: top two bits 00 = black, 11 = white, 01 = grey (value byte follows); the run length is split into 4 low bits and 0–3 more bytes. */
export function gooLayer(px: Uint8Array): Uint8Array {
  const o = new Out();
  runs(px, null, (v, n) => {
    while (n > 0) {
      const k = Math.min(n, 0x0fffffff), type = v === 0 ? 0 : v === 255 ? 3 : 1;
      const more = k < 0x10 ? 0 : k < 0x1000 ? 1 : k < 0x100000 ? 2 : 3;
      o.u8((type << 6) | (more << 4) | (k & 15));
      if (type === 1) o.u8(v);
      const hi = k >> 4;
      if (more === 3) o.u8(hi >> 16);
      if (more >= 2) o.u8(hi >> 8);
      if (more >= 1) o.u8(hi);
      n -= k;
    }
  });
  return o.done();
}
export function gooLayerDecode(d: Uint8Array, count: number): Uint8Array {
  const px = new Uint8Array(count);
  let i = 0, p = 0, colour = 0;
  while (i < d.length) {
    const h = d[i++]!, type = h >> 6;
    let n: number;
    if (type === 2) {
      const diff = h & 15; colour = h & 0x20 ? colour - diff : colour + diff;
      n = h & 0x10 ? d[i++]! : 1;
    } else {
      colour = type === 0 ? 0 : type === 3 ? 255 : d[i++]!;
      const more = (h >> 4) & 3; n = h & 15;
      if (more === 1) n += d[i++]! << 4;
      else if (more === 2) { n += (d[i]! << 12) + (d[i + 1]! << 4); i += 2; }
      else if (more === 3) { n += d[i]! * 0x100000 + (d[i + 1]! << 12) + (d[i + 2]! << 4); i += 3; }
    }
    px.fill(colour, p, Math.min(count, p + n)); p += n;
  }
  if (p !== count) throw new Error(`Layer has ${p} pixels, expected ${count}.`);
  return px;
}
const gooSum = (d: Uint8Array) => { let s = 0; for (let i = 0; i < d.length; i++) s = (s + d[i]!) & 255; return ~s & 255; };

export async function writeGoo(info: ResinFileInfo, src: LayerSource, progress?: (f: number) => void): Promise<Uint8Array> {
  const { prev: pv, data: enc } = await encodeAll(src, info, gooLayer, [[116, 116], [290, 290]], progress);
  const o = new Out(), be = false, N = src.count;
  o.str('V3.0', 4); o.bytes(GOO_MAGIC); o.str('Mesh Studio', 32); o.str('1.9', 24);
  o.str(new Date().toISOString().slice(0, 19).replace('T', ' '), 24); o.str(info.machine, 32); o.str('Default', 32); o.str('Mesh Studio', 32);
  o.u16(0, be); o.u16(0, be); o.u16(0, be);
  for (const g of pv) { for (const v of g) o.u16(rgb565(v), be); o.bytes([0x0d, 0x0a]); }
  o.u32(N, be); o.u16(info.resX, be); o.u16(info.resY, be); o.u8(info.mirror ? 1 : 0); o.u8(0);
  o.f32(info.width, be); o.f32(info.depth, be); o.f32(info.height, be); o.f32(info.layer, be); o.f32(info.exposure, be);
  o.u8(0); o.f32(info.lightOff, be);
  for (let k = 0; k < 6; k++) o.f32(0, be); // waits before / after lift and retract
  o.f32(info.bottomExposure, be); o.u32(info.bottomLayers, be);
  o.f32(info.lift, be); o.f32(info.liftSpeed, be); o.f32(info.lift, be); o.f32(info.liftSpeed, be);
  o.f32(info.lift, be); o.f32(info.retractSpeed, be); o.f32(info.lift, be); o.f32(info.retractSpeed, be);
  for (let k = 0; k < 8; k++) o.f32(0, be); // second lift / retract stages
  o.u16(255, be); o.u16(255, be); o.u8(0);
  o.u32(Math.round(info.printTime), be); o.f32(info.volumeMl * 1000, be); o.f32(0, be); o.f32(0, be); o.str('$', 8);
  o.u32(GOO_HEAD, be); o.u8(1); o.u16(0, be);
  if (o.n !== GOO_HEAD) throw new Error(`GOO header is ${o.n} bytes, expected ${GOO_HEAD}.`);
  enc.forEach((d, i) => {
    o.u16(0, be); o.f32(info.height, be); o.f32(+(info.layer * (i + 1)).toFixed(5), be); o.f32(i < info.bottomLayers ? info.bottomExposure : info.exposure, be); o.f32(info.lightOff, be);
    o.f32(0, be); o.f32(0, be); o.f32(0, be);
    o.f32(info.lift, be); o.f32(info.liftSpeed, be); o.f32(0, be); o.f32(0, be); o.f32(info.lift, be); o.f32(info.retractSpeed, be); o.f32(0, be); o.f32(0, be);
    o.u16(255, be); o.bytes([0x0d, 0x0a]); o.u32(d.length + 2, be); o.u8(0x55); o.bytes(d); o.u8(gooSum(d)); o.bytes([0x0d, 0x0a]);
  });
  o.bytes(GOO_END);
  return o.done();
}

export function readGoo(b: Uint8Array) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (GOO_MAGIC.some((v, i) => b[4 + i] !== v)) throw new Error('Not a .goo file.');
  const N = dv.getUint32(195310), resX = dv.getUint16(195314), resY = dv.getUint16(195316);
  if (dv.getUint32(195470) !== GOO_HEAD) throw new Error('Unexpected GOO header size.');
  let o = GOO_HEAD;
  const layers: Array<{ z: number; exposure: number; data: Uint8Array; sumOk: boolean }> = [];
  for (let i = 0; i < N; i++) {
    const z = dv.getFloat32(o + 6), exposure = dv.getFloat32(o + 10);
    if (b[o + 64] !== 0x0d || b[o + 65] !== 0x0a) throw new Error(`Layer ${i + 1}: missing separator.`);
    const len = dv.getUint32(o + 66) - 2;
    if (b[o + 70] !== 0x55) throw new Error(`Layer ${i + 1}: missing start byte.`);
    const data = b.subarray(o + 71, o + 71 + len);
    layers.push({ z, exposure, data, sumOk: gooSum(data) === b[o + 71 + len] });
    o += 74 + len;
  }
  if (GOO_END.some((v, k) => b[o + k] !== v) || o + GOO_END.length !== b.length) throw new Error('GOO end marker missing.');
  return { resX, resY, width: dv.getFloat32(195320), layer: dv.getFloat32(195332), exposure: dv.getFloat32(195336), bottomExposure: dv.getFloat32(195369), bottomLayers: dv.getUint32(195373), layers, pixels: (i: number) => gooLayerDecode(layers[i]!.data, resX * resY) };
}
