// Ruida laser controllers (RDC6442, 644XG, 6445 …, as used in many CO2 lasers with RDWorks / LightBurn): an .rd job
// file to load from a USB stick or to open in RDWorks. Written from public protocol notes (EduTechWiki "Ruida",
// S. Schuermans' rdcam notes). Every byte is "swizzled" (bits 0 and 7 swapped, XOR with the controller's magic
// number, +1); numbers are 7-bit groups, most significant first; lengths in µm, speeds in µm/s, power in 1/16384.

export interface RdLayer {
  /** mm/s, % of full power (min is used at corners, max on straights). */
  speed: number;
  minPower: number;
  maxPower: number;
  /** 0xRRGGBB colour shown in RDWorks. */
  color: number;
  /** Paths in mm (X right, Y up as in the CAM view). */
  paths: Array<{ pts: Array<[number, number]>; closed: boolean }>;
}

export const swizzle = (b: number, magic = 0x88) => { let x = b & 255; x ^= (x >> 7) & 0xff; x ^= (x << 7) & 0xff; x ^= (x >> 7) & 0xff; x ^= magic; return (x + 1) & 0xff; };
export const unswizzle = (b: number, magic = 0x88) => { let x = (b - 1) & 0xff; x ^= magic; x ^= (x >> 7) & 0xff; x ^= (x << 7) & 0xff; x ^= (x >> 7) & 0xff; return x; };

/** n 7-bit groups, most significant first (two's complement for negatives). */
function num(v: number, groups: number): number[] {
  let x = BigInt(Math.round(v));
  const bits = BigInt(7 * groups);
  if (x < 0n) x += 1n << bits;
  const out: number[] = [];
  for (let i = groups - 1; i >= 0; i--) out.push(Number((x >> BigInt(7 * i)) & 0x7fn));
  return out;
}
function unnum(b: ArrayLike<number>, at: number, groups: number, signed = false): number {
  let x = 0n;
  for (let i = 0; i < groups; i++) x = (x << 7n) | BigInt(b[at + i]! & 0x7f);
  if (signed && x >> BigInt(7 * groups - 1)) x -= 1n << BigInt(7 * groups);
  return Number(x);
}
const abs = (mm: number) => num(mm * 1000, 5);
const power = (pct: number) => num((Math.max(0, Math.min(100, pct)) * 16384) / 100, 2);

/** The plain (unswizzled) command stream of a job. */
export function rdCommands(layers: RdLayer[]): number[] {
  const used = layers.filter((l) => l.paths.some((p) => p.pts.length > 1));
  if (!used.length) throw new Error('Nothing to cut.');
  if (used.length > 255) throw new Error('Too many layers.');
  // job box; Y is flipped so the job is not mirrored on a machine whose origin is top-left
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of used) for (const p of l.paths) for (const [x, y] of p.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const X = (x: number) => x - x0, Y = (y: number) => y1 - y;
  const W = x1 - x0, H = y1 - y0;
  const c: number[] = [];
  const push = (...b: number[]) => { for (const v of b) c.push(v); };
  // header: work from the current head position, absolute coordinates, start, then the job box
  push(0xd8, 0x10, 0xf0, 0xe6, 0x01, 0xf1, 0x02, 0x00, 0xd8, 0x00);
  push(0xe7, 0x06, ...new Array(10).fill(0));
  push(0xe7, 0x03, ...abs(0), ...abs(0), 0xe7, 0x07, ...abs(W), ...abs(H), 0xe7, 0x50, ...abs(0), ...abs(0), 0xe7, 0x51, ...abs(W), ...abs(H));
  push(0xe7, 0x04, 0x00, 0x01, 0x00, 0x01, ...new Array(10).fill(0), 0xe7, 0x05, 0x00);
  // layer table: speed, powers, colour, box
  used.forEach((l, i) => {
    let a = Infinity, b = Infinity, cc = -Infinity, d = -Infinity;
    for (const p of l.paths) for (const [x, y] of p.pts) { a = Math.min(a, X(x)); cc = Math.max(cc, X(x)); b = Math.min(b, Y(y)); d = Math.max(d, Y(y)); }
    push(0xc9, 0x04, i, ...num(l.speed * 1000, 5));
    push(0xc6, 0x31, i, ...power(l.minPower), 0xc6, 0x32, i, ...power(l.maxPower));
    const bgr = ((l.color & 0xff) << 16) | (l.color & 0xff00) | ((l.color >> 16) & 0xff);
    push(0xca, 0x06, i, ...num(bgr, 5));
    push(0xca, 0x41, i, 0x00);
    push(0xe7, 0x52, i, ...abs(a), ...abs(b), 0xe7, 0x53, i, ...abs(cc), ...abs(d));
    push(0xe7, 0x61, i, ...abs(a), ...abs(b), 0xe7, 0x62, i, ...abs(cc), ...abs(d));
  });
  push(0xca, 0x22, used.length - 1);
  push(0xe7, 0x54, 0x00, ...abs(0), 0xe7, 0x55, 0x00, ...abs(0), 0xf1, 0x03, ...abs(0), ...abs(0), 0xf1, 0x00, 0x00, 0xf1, 0x01, 0x00);
  // body: one block per layer, moves and cuts in absolute coordinates
  used.forEach((l, i) => {
    push(0xca, 0x02, i, 0xca, 0x01, 0x30, 0xca, 0x01, 0x10, 0xca, 0x01, 0x13);
    push(0xc9, 0x02, ...num(l.speed * 1000, 5));
    push(0xc6, 0x01, ...power(l.minPower), 0xc6, 0x02, ...power(l.maxPower));
    for (const p of l.paths) {
      if (p.pts.length < 2) continue;
      const pts = p.closed ? [...p.pts, p.pts[0]!] : p.pts;
      push(0x88, ...abs(X(pts[0]![0])), ...abs(Y(pts[0]![1])));
      for (const q of pts.slice(1)) push(0xa8, ...abs(X(q[0])), ...abs(Y(q[1])));
    }
    push(0xca, 0x01, 0x00);
  });
  push(0xeb, 0xe7, 0x00, 0xd7);
  return c;
}

/** The .rd file: the command stream, swizzled for the controller's magic number (0x88 for most 644x / 654x). */
export function rdFile(layers: RdLayer[], magic = 0x88): Uint8Array {
  return Uint8Array.from(rdCommands(layers).map((b) => swizzle(b, magic)));
}

/** UDP packets for port 50200 (16-bit sum of the plain bytes, big-endian, then the swizzled bytes), split at commands. */
export function rdPackets(layers: RdLayer[], magic = 0x88, max = 1000): Uint8Array[] {
  const plain = rdCommands(layers), out: Uint8Array[] = [];
  let start = 0;
  while (start < plain.length) {
    let end = Math.min(plain.length, start + max);
    while (end < plain.length && end > start + 1 && plain[end]! < 0x80) end--; // cut before a command byte
    const part = plain.slice(start, end), sum = part.reduce((a, v) => (a + v) & 0xffff, 0);
    out.push(Uint8Array.from([sum >> 8, sum & 255, ...part.map((b) => swizzle(b, magic))]));
    start = end;
  }
  return out;
}

/** Reads a job back (tests, and a check before sending): moves and cuts in mm, layer speeds and powers. */
export function readRd(file: Uint8Array, magic = 0x88) {
  const b = Array.from(file, (v) => unswizzle(v, magic));
  const moves: Array<{ cut: boolean; x: number; y: number; layer: number }> = [];
  const layers = new Map<number, { speed: number; min: number; max: number; color: number }>();
  let i = 0, layer = 0, eof = false;
  const L = (k: number) => { let v = layers.get(k); if (!v) { v = { speed: 0, min: 0, max: 0, color: 0 }; layers.set(k, v); } return v; };
  while (i < b.length) {
    const op = b[i]!;
    if (op < 0x80) throw new Error(`Byte ${i}: data where a command was expected.`);
    if (op === 0x88 || op === 0xa8) { moves.push({ cut: op === 0xa8, x: unnum(b, i + 1, 5) / 1000, y: unnum(b, i + 6, 5) / 1000, layer }); i += 11; continue; }
    if (op === 0xd7) { eof = true; i++; break; }
    if (op === 0xc9 && b[i + 1] === 0x04) { L(b[i + 2]!).speed = unnum(b, i + 3, 5) / 1000; i += 8; continue; }
    if (op === 0xc6 && (b[i + 1] === 0x31 || b[i + 1] === 0x32)) { const v = (unnum(b, i + 3, 2) * 100) / 16384; if (b[i + 1] === 0x31) L(b[i + 2]!).min = v; else L(b[i + 2]!).max = v; i += 5; continue; }
    if (op === 0xca && b[i + 1] === 0x06) { const bgr = unnum(b, i + 3, 5); L(b[i + 2]!).color = ((bgr & 0xff) << 16) | (bgr & 0xff00) | ((bgr >> 16) & 0xff); i += 8; continue; }
    if (op === 0xca && b[i + 1] === 0x02) { layer = b[i + 2]!; i += 3; continue; }
    // anything else: skip the command and its data bytes
    i++;
    while (i < b.length && b[i]! < 0x80) i++;
  }
  return { moves, layers, eof };
}
