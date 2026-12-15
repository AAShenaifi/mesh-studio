// E57 (ASTM E2807) laser-scan files: 1024-byte pages ending in a CRC-32C, an XML description and "compressed vector"
// sections of data packets, one byte stream per point field. Floats are stored raw; integers and scaled integers are
// bit-packed (value − minimum, LSB first). Every scan has a pose (rotation quaternion + translation).
// Written from the public libE57Format reader behaviour.
import type { Cloud } from './cloud';

const PAGE = 1024, LPAGE = 1020;
const p2l = (p: number) => Math.floor(p / PAGE) * LPAGE + Math.min(p % PAGE, LPAGE);
const l2p = (l: number) => Math.floor(l / LPAGE) * PAGE + (l % LPAGE);

let crcT: Uint32Array | null = null;
/** CRC-32C (Castagnoli). */
export function crc32c(b: Uint8Array, from = 0, to = b.length): number {
  if (!crcT) { crcT = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1; crcT[i] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = crcT[(c ^ b[i]!) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const bitsFor = (range: number) => (range <= 0 ? 0 : Math.ceil(Math.log2(range + 1)));

interface Field { name: string; type: 'Float' | 'Integer' | 'ScaledInteger'; double: boolean; min: number; max: number; scale: number; offset: number }

function unpack(f: Field, s: Uint8Array, n: number): Float64Array {
  const out = new Float64Array(n);
  if (f.type === 'Float') {
    const sz = f.double ? 8 : 4;
    if (s.length < n * sz) throw new Error(`E57: ${f.name} is short.`);
    const dv = new DataView(s.buffer, s.byteOffset, s.byteLength);
    for (let i = 0; i < n; i++) out[i] = f.double ? dv.getFloat64(i * 8, true) : dv.getFloat32(i * 4, true);
    return out;
  }
  const N = bitsFor(f.max - f.min), conv = (w: number) => (f.type === 'ScaledInteger' ? (f.min + w) * f.scale + f.offset : f.min + w);
  if (N === 0) return out.fill(conv(0));
  if (N > 53) throw new Error(`E57: ${f.name} uses ${N} bits per value.`);
  const pad = new Uint8Array(s.length + 16); pad.set(s);
  const dv = new DataView(pad.buffer);
  for (let k = 0; k < n; k++) {
    const bit = k * N, at = bit >> 3, sh = bit & 7;
    let w: number;
    if (N <= 32) {
      // up to 39 bits from little-endian bytes, the lowest bits first
      const lo = dv.getUint32(at, true), hi = dv.getUint32(at + 4, true), lowBits = 32 - sh;
      w = N <= lowBits ? (lo >>> sh) % 2 ** N : (lo >>> sh) + (hi % 2 ** (N - lowBits)) * 2 ** lowBits;
    } else {
      let x = 0n;
      for (let j = 8; j >= 0; j--) x = (x << 8n) | BigInt(pad[at + j]!);
      w = Number((x >> BigInt(sh)) & ((1n << BigInt(N)) - 1n));
    }
    out[k] = conv(w);
  }
  return out;
}

function quatApply(q: [number, number, number, number], t: [number, number, number], x: number, y: number, z: number): [number, number, number] {
  const [w, a, b, c] = q;
  const r00 = 1 - 2 * (b * b + c * c), r01 = 2 * (a * b - c * w), r02 = 2 * (a * c + b * w);
  const r10 = 2 * (a * b + c * w), r11 = 1 - 2 * (a * a + c * c), r12 = 2 * (b * c - a * w);
  const r20 = 2 * (a * c - b * w), r21 = 2 * (b * c + a * w), r22 = 1 - 2 * (a * a + b * b);
  return [r00 * x + r01 * y + r02 * z + t[0], r10 * x + r11 * y + r12 * z + t[1], r20 * x + r21 * y + r22 * z + t[2]];
}

/** All scans of the file as one cloud, each moved by its pose. Coordinates in metres are turned into mm. */
export function parseE57(buf: ArrayBuffer, unitScale = 1000): Cloud & { scans: number } {
  const phys = new Uint8Array(buf);
  if (new TextDecoder().decode(phys.subarray(0, 8)) !== 'ASTM-E57') throw new Error('Not an E57 file.');
  const hv = new DataView(buf);
  if (Number(hv.getBigUint64(40, true)) !== PAGE || phys.length % PAGE) throw new Error('E57: unexpected page size.');
  // the logical bytes: every page without its checksum
  const pages = phys.length / PAGE, L = new Uint8Array(pages * LPAGE);
  for (let p = 0; p < pages; p++) L.set(phys.subarray(p * PAGE, p * PAGE + LPAGE), p * LPAGE);
  const ldv = new DataView(L.buffer);
  const xmlAt = p2l(Number(hv.getBigUint64(24, true))), xmlLen = Number(hv.getBigUint64(32, true));
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(L.subarray(xmlAt, xmlAt + xmlLen)), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('E57: the description inside the file is broken.');
  const kid = (e: Element | null | undefined, n: string) => (e ? Array.from(e.children).find((c) => c.localName === n) ?? null : null);
  const num = (e: Element | null, d = 0) => (e && e.textContent?.trim() ? +e.textContent : d);
  const root = doc.documentElement, data3D = kid(root, 'data3D');
  if (!data3D) throw new Error('E57: no 3D scans in the file.');
  const P: number[] = [], C: number[] = [];
  let anyColour = false, scans = 0;
  for (const scan of Array.from(data3D.children)) {
    const pts = kid(scan, 'points');
    if (!pts) continue;
    const n = +(pts.getAttribute('recordCount') ?? 0), proto = kid(pts, 'prototype');
    if (!n || !proto) continue;
    const fields: Field[] = Array.from(proto.children).map((c) => {
      const type = c.getAttribute('type') as Field['type'];
      if (type !== 'Float' && type !== 'Integer' && type !== 'ScaledInteger') throw new Error(`E57: field ${c.localName} has type ${type}.`);
      return { name: c.localName, type, double: c.getAttribute('precision') !== 'single', min: +(c.getAttribute('minimum') ?? 0), max: +(c.getAttribute('maximum') ?? 0), scale: +(c.getAttribute('scale') ?? 1), offset: +(c.getAttribute('offset') ?? 0) };
    });
    // the data packets: each field's bytes, continued from packet to packet
    const sec = p2l(+(pts.getAttribute('fileOffset') ?? 0));
    if (L[sec] !== 1) throw new Error('E57: point section not found.');
    const end = sec + Number(ldv.getBigUint64(sec + 8, true));
    let o = p2l(Number(ldv.getBigUint64(sec + 16, true)));
    const parts: Uint8Array[][] = fields.map(() => []);
    while (o < end) {
      const type = L[o]!, len = ldv.getUint16(o + 2, true) + 1;
      if (type === 1) {
        const k = ldv.getUint16(o + 4, true);
        let q = o + 6 + 2 * k;
        for (let s = 0; s < k; s++) { const bl = ldv.getUint16(o + 6 + 2 * s, true); if (s < fields.length) parts[s]!.push(L.subarray(q, q + bl)); q += bl; }
      }
      o += len;
    }
    const cols: Record<string, Float64Array> = {};
    fields.forEach((f, i) => { const tot = parts[i]!.reduce((a, p) => a + p.length, 0), s = new Uint8Array(tot); let w = 0; for (const p of parts[i]!) { s.set(p, w); w += p.length; } cols[f.name] = unpack(f, s, n); });
    const pose = kid(scan, 'pose'), rot = kid(pose, 'rotation'), tr = kid(pose, 'translation');
    const q: [number, number, number, number] = [num(kid(rot, 'w'), 1), num(kid(rot, 'x')), num(kid(rot, 'y')), num(kid(rot, 'z'))];
    const qn = Math.hypot(...q) || 1; q.forEach((v, i) => (q[i] = v / qn));
    const t: [number, number, number] = [num(kid(tr, 'x')), num(kid(tr, 'y')), num(kid(tr, 'z'))];
    const cart = cols.cartesianX && cols.cartesianY && cols.cartesianZ, sph = cols.sphericalRange && cols.sphericalAzimuth && cols.sphericalElevation;
    if (!cart && !sph) throw new Error('E57: the scan has no X Y Z or range / angle fields.');
    const bad = cols.cartesianInvalidState ?? cols.sphericalInvalidState, colour = cols.colorRed && cols.colorGreen && cols.colorBlue;
    const cf = (name: string) => fields.find((f) => f.name === name)!;
    for (let i = 0; i < n; i++) {
      if (bad && bad[i]) continue;
      let x: number, y: number, z: number;
      if (cart) { x = cols.cartesianX![i]!; y = cols.cartesianY![i]!; z = cols.cartesianZ![i]!; }
      else { const r = cols.sphericalRange![i]!, az = cols.sphericalAzimuth![i]!, el = cols.sphericalElevation![i]!; x = r * Math.cos(el) * Math.cos(az); y = r * Math.cos(el) * Math.sin(az); z = r * Math.sin(el); }
      const w = quatApply(q, t, x, y, z);
      P.push(w[0] * unitScale, w[1] * unitScale, w[2] * unitScale);
      if (colour) { anyColour = true; for (const nm of ['colorRed', 'colorGreen', 'colorBlue']) { const f = cf(nm), span = f.max - f.min || 255; C.push(Math.round(((cols[nm]![i]! - (f.type === 'Float' ? 0 : f.min)) / span) * 255)); } }
      else C.push(200, 200, 200);
    }
    scans++;
  }
  if (!P.length) throw new Error('E57: no valid points.');
  return { pts: Float32Array.from(P), col: anyColour ? Uint8Array.from(C) : null, nrm: null, scans };
}

// ------------------------------------------------------------------ writing

export interface E57Options {
  /** Store X Y Z as scaled integers with this step (m) instead of doubles. */
  scaled?: number;
  /** Points per data packet (tests use small numbers so values run across packets). */
  perPacket?: number;
  pose?: { rotation: [number, number, number, number]; translation: [number, number, number] };
  /** Store range / azimuth / elevation instead of X Y Z (points are given in the scanner's frame). */
  spherical?: boolean;
}

/** One scan in an E57 file (points in mm are written in metres). */
export function writeE57(c: Cloud, opt: E57Options = {}): Uint8Array {
  const n = c.pts.length / 3, m = new Float64Array(c.pts.length);
  for (let i = 0; i < m.length; i++) m[i] = c.pts[i]! / 1000;
  type W = { f: Field; vals: Float64Array };
  const ws: W[] = [];
  const axis = (k: number) => m.filter((_, i) => i % 3 === k);
  if (opt.spherical) {
    const r = new Float64Array(n), az = new Float64Array(n), el = new Float64Array(n);
    for (let i = 0; i < n; i++) { const x = m[i * 3]!, y = m[i * 3 + 1]!, z = m[i * 3 + 2]!; r[i] = Math.hypot(x, y, z); az[i] = Math.atan2(y, x); el[i] = Math.asin(r[i] ? z / r[i]! : 0); }
    ws.push({ f: { name: 'sphericalRange', type: 'Float', double: true, min: 0, max: 0, scale: 1, offset: 0 }, vals: r }, { f: { name: 'sphericalAzimuth', type: 'Float', double: true, min: 0, max: 0, scale: 1, offset: 0 }, vals: az }, { f: { name: 'sphericalElevation', type: 'Float', double: false, min: 0, max: 0, scale: 1, offset: 0 }, vals: el });
  } else ['cartesianX', 'cartesianY', 'cartesianZ'].forEach((name, k) => {
    const v = axis(k);
    if (opt.scaled) { const s = opt.scaled, raw = v.map((x) => Math.round(x / s)); let lo = Infinity, hi = -Infinity; for (const x of raw) { lo = Math.min(lo, x); hi = Math.max(hi, x); } ws.push({ f: { name, type: 'ScaledInteger', double: true, min: lo, max: hi, scale: s, offset: 0 }, vals: raw }); }
    else ws.push({ f: { name, type: 'Float', double: true, min: 0, max: 0, scale: 1, offset: 0 }, vals: v });
  });
  if (c.col) ['colorRed', 'colorGreen', 'colorBlue'].forEach((name, k) => ws.push({ f: { name, type: 'Integer', double: true, min: 0, max: 255, scale: 1, offset: 0 }, vals: Float64Array.from({ length: n }, (_, i) => c.col![i * 3 + k]!) }));
  // byte streams of a run of records
  const encode = (w: W, a: number, b: number): Uint8Array => {
    if (w.f.type === 'Float') { const sz = w.f.double ? 8 : 4, out = new Uint8Array((b - a) * sz), dv = new DataView(out.buffer); for (let i = a; i < b; i++) w.f.double ? dv.setFloat64((i - a) * 8, w.vals[i]!, true) : dv.setFloat32((i - a) * 4, w.vals[i]!, true); return out; }
    return new Uint8Array(0);
  };
  // integers are one bit stream over all records, cut into packet-sized byte pieces
  const bitStreams = ws.map((w) => {
    if (w.f.type === 'Float') return null;
    const N = bitsFor(w.f.max - w.f.min), out = new Uint8Array(Math.ceil((n * N) / 8) + 8);
    for (let i = 0; i < n; i++) { let v = w.vals[i]! - w.f.min, bit = i * N; for (let k = 0; k < N; k++, bit++) { if (v % 2) out[bit >> 3]! |= 1 << (bit & 7); v = Math.floor(v / 2); } }
    return { bytes: out.subarray(0, Math.ceil((n * N) / 8)), N, used: 0 };
  });
  const per = Math.max(1, Math.min(opt.perPacket ?? 2000, 2000));
  const packets: Uint8Array[] = [];
  for (let a = 0; a < n; a += per) {
    const b = Math.min(n, a + per);
    const streams = ws.map((w, i) => {
      const bs = bitStreams[i];
      if (!bs) return encode(w, a, b);
      const upto = b === n ? bs.bytes.length : Math.floor((b * bs.N) / 8), piece = bs.bytes.subarray(bs.used, upto); bs.used = upto; return piece;
    });
    const body = 6 + 2 * streams.length + streams.reduce((s, x) => s + x.length, 0), len = Math.ceil(body / 4) * 4;
    if (len > 65536) throw new Error('E57 packet too large.');
    const pk = new Uint8Array(len), dv = new DataView(pk.buffer);
    pk[0] = 1; dv.setUint16(2, len - 1, true); dv.setUint16(4, streams.length, true);
    let q = 6 + 2 * streams.length;
    streams.forEach((s, i) => { dv.setUint16(6 + 2 * i, s.length, true); pk.set(s, q); q += s.length; });
    packets.push(pk);
  }
  // logical layout: header 48, section header 32, packets, then the XML
  const secAt = 48, dataAt = secAt + 32, secLen = 32 + packets.reduce((s, p) => s + p.length, 0);
  const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toPrecision(17));
  const field = (f: Field) => f.type === 'Float' ? `<${f.name} type="Float"${f.double ? '' : ' precision="single"'}/>` : f.type === 'Integer' ? `<${f.name} type="Integer" minimum="${f.min}" maximum="${f.max}"/>` : `<${f.name} type="ScaledInteger" minimum="${f.min}" maximum="${f.max}" scale="${fmt(f.scale)}" offset="0"/>`;
  const pose = opt.pose ?? { rotation: [1, 0, 0, 0], translation: [0, 0, 0] };
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<e57Root type="Structure" xmlns="http://www.astm.org/COMMIT/E57/2010-e57-v1.0"><formatName type="String"><![CDATA[ASTM E57 3D Imaging Data File]]></formatName><guid type="String"><![CDATA[{mesh-studio-${Date.now()}}]]></guid><versionMajor type="Integer">1</versionMajor><versionMinor type="Integer">0</versionMinor><coordinateMetadata type="String"/><data3D type="Vector" allowHeterogeneousChildren="1"><vectorChild type="Structure"><guid type="String"><![CDATA[{scan-1}]]></guid><name type="String"><![CDATA[Mesh Studio scan]]></name><pose type="Structure"><rotation type="Structure"><w type="Float">${fmt(pose.rotation[0])}</w><x type="Float">${fmt(pose.rotation[1])}</x><y type="Float">${fmt(pose.rotation[2])}</y><z type="Float">${fmt(pose.rotation[3])}</z></rotation><translation type="Structure"><x type="Float">${fmt(pose.translation[0])}</x><y type="Float">${fmt(pose.translation[1])}</y><z type="Float">${fmt(pose.translation[2])}</z></translation></pose><points type="CompressedVector" fileOffset="${l2p(secAt)}" recordCount="${n}"><prototype type="Structure">${ws.map((w) => field(w.f)).join('')}</prototype><codecs type="Vector" allowHeterogeneousChildren="1"/></points></vectorChild></data3D><images2D type="Vector" allowHeterogeneousChildren="1"/></e57Root>`;
  while (new TextEncoder().encode(xml).length % 4) xml += ' ';
  const xb = new TextEncoder().encode(xml), xmlAt = secAt + secLen;
  const logical = new Uint8Array(xmlAt + xb.length), ldv = new DataView(logical.buffer);
  logical.set(new TextEncoder().encode('ASTM-E57'));
  ldv.setUint32(8, 1, true); ldv.setUint32(12, 0, true);
  logical[secAt] = 1; ldv.setBigUint64(secAt + 8, BigInt(secLen), true); ldv.setBigUint64(secAt + 16, BigInt(l2p(dataAt)), true); ldv.setBigUint64(secAt + 24, 0n, true);
  let o = dataAt; for (const p of packets) { logical.set(p, o); o += p.length; }
  logical.set(xb, xmlAt);
  const pages = Math.ceil(logical.length / LPAGE), phys = new Uint8Array(pages * PAGE), pdv = new DataView(phys.buffer);
  ldv.setBigUint64(16, BigInt(phys.length), true); ldv.setBigUint64(24, BigInt(l2p(xmlAt)), true); ldv.setBigUint64(32, BigInt(xb.length), true); ldv.setBigUint64(40, BigInt(PAGE), true);
  for (let p = 0; p < pages; p++) {
    phys.set(logical.subarray(p * LPAGE, Math.min(logical.length, (p + 1) * LPAGE)), p * PAGE);
    pdv.setUint32(p * PAGE + LPAGE, crc32c(phys, p * PAGE, p * PAGE + LPAGE), false);
  }
  return phys;
}

/** Pages whose checksum does not match (0 = undamaged). */
export function e57BadPages(buf: ArrayBuffer): number {
  const b = new Uint8Array(buf), dv = new DataView(buf);
  let bad = 0;
  for (let p = 0; p * PAGE < b.length; p++) if (crc32c(b, p * PAGE, p * PAGE + LPAGE) !== dv.getUint32(p * PAGE + LPAGE, false)) bad++;
  return bad;
}
