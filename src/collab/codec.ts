// Encoding helpers shared by collaboration, version control and workspace backup:
// JSON with typed arrays (base64), Blob packing, deflate + base64url for short codes, stable hashing.

const TYPED: Record<string, { new (b: ArrayBuffer): ArrayBufferView }> = {
  f32: Float32Array, f64: Float64Array, u32: Uint32Array, i32: Int32Array, u16: Uint16Array, i16: Int16Array, u8: Uint8Array, i8: Int8Array,
};

export function bytesToB64(u: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
export const toB64Url = (u: Uint8Array) => bytesToB64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64Url = (s: string) => b64ToBytes(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));

const viewBytes = (v: ArrayBufferView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();

/** JSON replacer: typed arrays become { __ta, b64 }. Blobs must be packed first (see packBlobs). */
export function replacer(_k: string, v: unknown): unknown {
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
    const t = Object.entries(TYPED).find(([, C]) => v instanceof C)?.[0];
    if (t) return { __ta: t, b64: bytesToB64(viewBytes(v)) };
  }
  if (v instanceof ArrayBuffer) return { __ab: bytesToB64(new Uint8Array(v)) };
  return v;
}
export function reviver(_k: string, v: unknown): unknown {
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.__ta === 'string' && typeof o.b64 === 'string') {
      const C = TYPED[o.__ta];
      if (C) return new C(b64ToBytes(o.b64).buffer as ArrayBuffer);
    }
    if (typeof o.__ab === 'string' && Object.keys(o).length === 1) return b64ToBytes(o.__ab).buffer;
    if (typeof o.__blob === 'string' && typeof o.type === 'string') return new Blob([b64ToBytes(o.__blob) as BlobPart], { type: o.type });
  }
  return v;
}

export const encode = (v: unknown) => JSON.stringify(v, replacer);
export const decode = <T = unknown>(s: string) => JSON.parse(s, reviver) as T;

/** Deep copy with every Blob replaced by { __blob, type } (so the value can go through JSON). */
export async function packBlobs(v: unknown): Promise<unknown> {
  if (v instanceof Blob) return { __blob: bytesToB64(new Uint8Array(await v.arrayBuffer())), type: v.type };
  if (Array.isArray(v)) return Promise.all(v.map(packBlobs));
  if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !(v instanceof ArrayBuffer)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = await packBlobs(x);
    return out;
  }
  return v;
}

/** Drops Blobs (live sync never ships source pictures). */
export function stripBlobs<T>(v: T): T {
  if (v instanceof Blob) return undefined as T;
  if (Array.isArray(v)) return v.map(stripBlobs) as T;
  if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !(v instanceof ArrayBuffer)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      const y = stripBlobs(x);
      if (y !== undefined) out[k] = y;
    }
    return out as T;
  }
  return v;
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
export const deflate = (s: string) => pipe(new TextEncoder().encode(s), new CompressionStream('deflate-raw'));
export const inflate = async (u: Uint8Array) => new TextDecoder().decode(await pipe(u, new DecompressionStream('deflate-raw')));

/** FNV-1a over a string (32-bit, hex). */
export function hashString(s: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** JSON with sorted keys (typed arrays encoded): equal values give equal text. */
export function stableEncode(v: unknown): string {
  const norm = (x: unknown): unknown => {
    const r = replacer('', x);
    if (r !== x) return r;
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === 'object') {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(x).sort()) {
        const val = (x as Record<string, unknown>)[k];
        if (val !== undefined && typeof val !== 'function') o[k] = norm(val);
      }
      return o;
    }
    return x;
  };
  return JSON.stringify(norm(v));
}
export const stableHash = (v: unknown) => hashString(stableEncode(v));
