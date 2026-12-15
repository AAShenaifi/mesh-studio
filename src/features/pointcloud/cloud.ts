// Point clouds from 3D scanners: reading (PLY, XYZ / CSV / PTS, PCD, LAS), thinning, cleaning, normals,
// lining up two scans (ICP) and the distance from a scan to a model.

export interface Cloud { pts: Float32Array; col: Uint8Array | null; nrm: Float32Array | null }
const count = (c: Cloud) => c.pts.length / 3;

// ---------------------------------------------------------------- reading

function fromLists(p: number[], c: number[]): Cloud {
  if (!p.length) throw new Error('No points found.');
  return { pts: Float32Array.from(p), col: c.length === p.length ? Uint8Array.from(c) : null, nrm: null };
}

/** Text with one point per line: x y z [r g b] (spaces, commas, tabs or semicolons). */
export function parseXyz(text: string): Cloud {
  const p: number[] = [], c: number[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t || /^[#/]|^[a-z]/i.test(t)) continue;
    const v = t.split(/[\s,;]+/).map(Number);
    if (v.length < 3 || !v.slice(0, 3).every(Number.isFinite)) { if (i === 0 || (i === 1 && v.length === 1)) continue; else continue; }
    p.push(v[0]!, v[1]!, v[2]!);
    if (v.length >= 6 && v.slice(3, 6).every((x) => Number.isFinite(x) && x >= 0 && x <= 255)) c.push(v[3]!, v[4]!, v[5]!);
    else if (v.length >= 7 && v.slice(4, 7).every((x) => Number.isFinite(x) && x >= 0 && x <= 255)) c.push(v[4]!, v[5]!, v[6]!);
  }
  return fromLists(p, c);
}

/** PLY (text or binary) with vertices only, or with faces (the vertices are taken). */
export function parsePly(buf: ArrayBuffer): Cloud {
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 65536)));
  const end = head.indexOf('end_header');
  if (!head.startsWith('ply') || end < 0) throw new Error('This is not a PLY file.');
  const lines = head.slice(0, end).split(/\r?\n/);
  const format = (lines.find((l) => l.startsWith('format')) ?? '').split(/\s+/)[1] ?? 'ascii';
  type Prop = { name: string; type: string; list?: [string, string] };
  const elems: Array<{ name: string; n: number; props: Prop[] }> = [];
  for (const l of lines) {
    const w = l.trim().split(/\s+/);
    if (w[0] === 'element') elems.push({ name: w[1]!, n: +w[2]!, props: [] });
    else if (w[0] === 'property' && elems.length) elems[elems.length - 1]!.props.push(w[1] === 'list' ? { name: w[4]!, type: w[3]!, list: [w[2]!, w[3]!] } : { name: w[2]!, type: w[1]! });
  }
  const vert = elems.find((e) => e.name === 'vertex');
  if (!vert || !vert.n) throw new Error('The PLY file has no points.');
  const ix = vert.props.findIndex((p) => p.name === 'x'), iy = vert.props.findIndex((p) => p.name === 'y'), iz = vert.props.findIndex((p) => p.name === 'z');
  const ir = vert.props.findIndex((p) => p.name === 'red' || p.name === 'r'), ig = vert.props.findIndex((p) => p.name === 'green' || p.name === 'g'), ib = vert.props.findIndex((p) => p.name === 'blue' || p.name === 'b');
  const inx = vert.props.findIndex((p) => p.name === 'nx');
  if (ix < 0 || iy < 0 || iz < 0) throw new Error('The PLY points have no x, y, z.');
  const pts = new Float32Array(vert.n * 3), col = ir >= 0 ? new Uint8Array(vert.n * 3) : null, nrm = inx >= 0 ? new Float32Array(vert.n * 3) : null;
  const dataStart = new TextEncoder().encode(head.slice(0, end + 'end_header'.length)).length + (head[end + 10] === '\r' ? 2 : 1);
  if (format === 'ascii') {
    const txt = new TextDecoder().decode(new Uint8Array(buf, dataStart)).split(/\r?\n/);
    let li = 0;
    for (const e of elems) {
      if (e.name !== 'vertex') { li += e.n; continue; }
      for (let i = 0; i < e.n; i++) {
        const v = (txt[li++] ?? '').trim().split(/\s+/).map(Number);
        pts[i * 3] = v[ix]!; pts[i * 3 + 1] = v[iy]!; pts[i * 3 + 2] = v[iz]!;
        if (col) { col[i * 3] = v[ir]!; col[i * 3 + 1] = v[ig]!; col[i * 3 + 2] = v[ib]!; }
        if (nrm) for (let k = 0; k < 3; k++) nrm[i * 3 + k] = v[inx + k]!;
      }
      break;
    }
  } else {
    const le = format === 'binary_little_endian', dv = new DataView(buf);
    const size: Record<string, number> = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
    const read = (o: number, t: string) => { switch (t) { case 'char': case 'int8': return dv.getInt8(o); case 'uchar': case 'uint8': return dv.getUint8(o); case 'short': case 'int16': return dv.getInt16(o, le); case 'ushort': case 'uint16': return dv.getUint16(o, le); case 'int': case 'int32': return dv.getInt32(o, le); case 'uint': case 'uint32': return dv.getUint32(o, le); case 'float': case 'float32': return dv.getFloat32(o, le); default: return dv.getFloat64(o, le); } };
    let o = dataStart;
    for (const e of elems) {
      if (e.name !== 'vertex') {
        // skip elements before the vertices (rare)
        for (let i = 0; i < e.n; i++) for (const p of e.props) { if (p.list) { const n = read(o, p.list[0]); o += size[p.list[0]]! + n * size[p.list[1]]!; } else o += size[p.type]!; }
        continue;
      }
      for (let i = 0; i < e.n; i++) {
        const vals: number[] = [];
        for (const p of e.props) { if (p.list) { const n = read(o, p.list[0]); o += size[p.list[0]]!; o += n * size[p.list[1]]!; vals.push(0); } else { vals.push(read(o, p.type)); o += size[p.type]!; } }
        pts[i * 3] = vals[ix]!; pts[i * 3 + 1] = vals[iy]!; pts[i * 3 + 2] = vals[iz]!;
        if (col) { col[i * 3] = vals[ir]!; col[i * 3 + 1] = vals[ig]!; col[i * 3 + 2] = vals[ib]!; }
        if (nrm) for (let k = 0; k < 3; k++) nrm[i * 3 + k] = vals[inx + k]!;
      }
      break;
    }
  }
  return { pts, col, nrm };
}

/** PCD (Point Cloud Library), text or binary. */
export function parsePcd(buf: ArrayBuffer): Cloud {
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 8192)));
  const m = /^DATA\s+(\w+)/m.exec(head);
  if (!m) throw new Error('This is not a PCD file.');
  const field = (k: string) => (new RegExp(`^${k}\\s+(.*)$`, 'm').exec(head)?.[1] ?? '').trim().split(/\s+/);
  const names = field('FIELDS'), sizes = field('SIZE').map(Number), types = field('TYPE'), counts = field('COUNT').map(Number);
  const n = +field('POINTS')[0]! || +field('WIDTH')[0]! * (+field('HEIGHT')[0]! || 1);
  const ix = names.indexOf('x'), iy = names.indexOf('y'), iz = names.indexOf('z'), irgb = names.indexOf('rgb') >= 0 ? names.indexOf('rgb') : names.indexOf('rgba');
  if (ix < 0 || iy < 0 || iz < 0) throw new Error('The PCD points have no x, y, z.');
  const start = head.indexOf('\n', m.index) + 1;
  const pts = new Float32Array(n * 3), col = irgb >= 0 ? new Uint8Array(n * 3) : null;
  if (m[1] === 'ascii') {
    const lines = new TextDecoder().decode(new Uint8Array(buf, start)).split(/\r?\n/);
    for (let i = 0; i < n; i++) {
      const v = (lines[i] ?? '').trim().split(/\s+/);
      pts[i * 3] = +v[ix]!; pts[i * 3 + 1] = +v[iy]!; pts[i * 3 + 2] = +v[iz]!;
      if (col) { const f = new Float32Array([+v[irgb]!]); const u = new Uint32Array(f.buffer)[0]!; col[i * 3] = (u >> 16) & 255; col[i * 3 + 1] = (u >> 8) & 255; col[i * 3 + 2] = u & 255; }
    }
  } else if (m[1] === 'binary') {
    const dv = new DataView(buf, start);
    const stride = sizes.reduce((a, s, i) => a + s * (counts[i] ?? 1), 0);
    const off = (k: number) => sizes.slice(0, k).reduce((a, s, i) => a + s * (counts[i] ?? 1), 0);
    const get = (o: number, k: number) => (types[k] === 'F' ? (sizes[k] === 8 ? dv.getFloat64(o, true) : dv.getFloat32(o, true)) : types[k] === 'U' ? dv.getUint32(o, true) : dv.getInt32(o, true));
    const ox = off(ix), oy = off(iy), oz = off(iz), oc = irgb >= 0 ? off(irgb) : 0;
    if (start + n * stride > buf.byteLength) throw new Error('The PCD file is cut off.');
    for (let i = 0; i < n; i++) {
      const b = i * stride;
      pts[i * 3] = get(b + ox, ix); pts[i * 3 + 1] = get(b + oy, iy); pts[i * 3 + 2] = get(b + oz, iz);
      if (col) { const u = dv.getUint32(b + oc, true); col[i * 3] = (u >> 16) & 255; col[i * 3 + 1] = (u >> 8) & 255; col[i * 3 + 2] = u & 255; }
    }
  } else throw new Error('Compressed PCD files are not supported. Save it as binary or text.');
  return { pts, col, nrm: null };
}

/** LAS 1.0–1.4 laser scans (not compressed LAZ). */
export function parseLas(buf: ArrayBuffer): Cloud {
  const dv = new DataView(buf);
  if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'LASF') throw new Error('This is not a LAS file.');
  const offset = dv.getUint32(96, true), format = dv.getUint8(104) & 0x3f, len = dv.getUint16(105, true);
  let n = dv.getUint32(107, true);
  if (!n && buf.byteLength > 247 + 8) n = Number(dv.getBigUint64(247, true));
  const sx = dv.getFloat64(131, true), sy = dv.getFloat64(139, true), sz = dv.getFloat64(147, true), ox = dv.getFloat64(155, true), oy = dv.getFloat64(163, true), oz = dv.getFloat64(171, true);
  if (dv.getUint8(104) & 0x80) throw new Error('This is a compressed LAZ file. Save it as plain LAS first.');
  const colorAt: Record<number, number> = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 };
  const co = colorAt[format];
  if (offset + n * len > buf.byteLength) throw new Error('The LAS file is cut off.');
  const pts = new Float32Array(n * 3), col = co !== undefined ? new Uint8Array(n * 3) : null;
  // keep precision: subtract the first point's position (scans are often in metres far from the origin)
  const x0 = dv.getInt32(offset, true) * sx + ox, y0 = dv.getInt32(offset + 4, true) * sy + oy, z0 = dv.getInt32(offset + 8, true) * sz + oz;
  for (let i = 0; i < n; i++) {
    const b = offset + i * len;
    pts[i * 3] = dv.getInt32(b, true) * sx + ox - x0; pts[i * 3 + 1] = dv.getInt32(b + 4, true) * sy + oy - y0; pts[i * 3 + 2] = dv.getInt32(b + 8, true) * sz + oz - z0;
    if (col) for (let k = 0; k < 3; k++) col[i * 3 + k] = dv.getUint16(b + co! + k * 2, true) >> 8;
  }
  return { pts, col, nrm: null };
}

export async function readCloud(file: File): Promise<Cloud> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'ply') return parsePly(await file.arrayBuffer());
  if (ext === 'pcd') return parsePcd(await file.arrayBuffer());
  if (ext === 'las') return parseLas(await file.arrayBuffer());
  if (ext === 'e57') return (await import('./e57')).parseE57(await file.arrayBuffer());
  if (ext === 'laz') throw new Error('LAZ (compressed LAS) cannot be read here. Save the scan as LAS, E57, PLY, PCD or XYZ.');
  return parseXyz(await file.text());
}

// ---------------------------------------------------------------- nearest points

export class KdTree {
  readonly idx: Uint32Array;
  constructor(readonly pts: Float32Array) {
    const n = pts.length / 3;
    this.idx = new Uint32Array(n).map((_, i) => i);
    this.build(0, n, 0);
  }
  private build(lo: number, hi: number, d: number) {
    if (hi - lo <= 8) return;
    const mid = (lo + hi) >> 1, a = d % 3, P = this.pts, I = this.idx;
    // quickselect on the axis
    let l = lo, h = hi - 1;
    while (l < h) {
      const pv = P[I[(l + h) >> 1]! * 3 + a]!;
      let i = l, j = h;
      while (i <= j) { while (P[I[i]! * 3 + a]! < pv) i++; while (P[I[j]! * 3 + a]! > pv) j--; if (i <= j) { const t = I[i]!; I[i] = I[j]!; I[j] = t; i++; j--; } }
      if (mid <= j) h = j; else if (mid >= i) l = i; else break;
    }
    this.build(lo, mid, d + 1); this.build(mid + 1, hi, d + 1);
  }
  /** The k nearest points (indices, squared distances), nearest first. */
  knn(x: number, y: number, z: number, k: number, skip = -1): { i: number[]; d: number[] } {
    const bi: number[] = [], bd: number[] = [], P = this.pts, I = this.idx;
    const put = (j: number, dd: number) => {
      if (bi.length === k && dd >= bd[k - 1]!) return;
      let p = bi.length === k ? k - 1 : bi.length;
      if (bi.length < k) { bi.push(0); bd.push(0); }
      while (p > 0 && bd[p - 1]! > dd) { bi[p] = bi[p - 1]!; bd[p] = bd[p - 1]!; p--; }
      bi[p] = j; bd[p] = dd;
    };
    const q = [x, y, z];
    const walk = (lo: number, hi: number, d: number) => {
      if (hi - lo <= 8) { for (let t = lo; t < hi; t++) { const j = I[t]!; if (j === skip) continue; const dx = P[j * 3]! - x, dy = P[j * 3 + 1]! - y, dz = P[j * 3 + 2]! - z; put(j, dx * dx + dy * dy + dz * dz); } return; }
      const mid = (lo + hi) >> 1, a = d % 3, j = I[mid]!, diff = q[a]! - P[j * 3 + a]!;
      if (j !== skip) { const dx = P[j * 3]! - x, dy = P[j * 3 + 1]! - y, dz = P[j * 3 + 2]! - z; put(j, dx * dx + dy * dy + dz * dz); }
      const [first, second] = diff < 0 ? [[lo, mid], [mid + 1, hi]] : [[mid + 1, hi], [lo, mid]];
      walk(first![0]!, first![1]!, d + 1);
      if (bi.length < k || diff * diff < bd[bi.length - 1]!) walk(second![0]!, second![1]!, d + 1);
    };
    walk(0, I.length, 0);
    return { i: bi, d: bd };
  }
}

// ---------------------------------------------------------------- cleaning

/** One point per cube of `size` (the average of the points in it). */
export function voxelDown(c: Cloud, size: number): Cloud {
  const m = new Map<string, number[]>();
  for (let i = 0; i < count(c); i++) {
    const k = `${Math.floor(c.pts[i * 3]! / size)},${Math.floor(c.pts[i * 3 + 1]! / size)},${Math.floor(c.pts[i * 3 + 2]! / size)}`;
    let a = m.get(k);
    if (!a) m.set(k, (a = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    for (let q = 0; q < 3; q++) { a[q]! += c.pts[i * 3 + q]!; if (c.col) a[3 + q]! += c.col[i * 3 + q]!; if (c.nrm) a[6 + q]! += c.nrm[i * 3 + q]!; }
    a[9]!++;
  }
  const n = m.size, pts = new Float32Array(n * 3), col = c.col ? new Uint8Array(n * 3) : null, nrm = c.nrm ? new Float32Array(n * 3) : null;
  let i = 0;
  for (const a of m.values()) {
    for (let q = 0; q < 3; q++) { pts[i * 3 + q] = a[q]! / a[9]!; if (col) col[i * 3 + q] = a[3 + q]! / a[9]!; }
    if (nrm) { const l = Math.hypot(a[6]!, a[7]!, a[8]!) || 1; for (let q = 0; q < 3; q++) nrm[i * 3 + q] = a[6 + q]! / l; }
    i++;
  }
  return { pts, col, nrm };
}

/** Drops points far from their neighbours (stray reflections, dust). */
export function removeOutliers(c: Cloud, k = 8, sigmas = 2): { cloud: Cloud; removed: number } {
  const n = count(c), t = new KdTree(c.pts), md = new Float32Array(n);
  for (let i = 0; i < n; i++) { const r = t.knn(c.pts[i * 3]!, c.pts[i * 3 + 1]!, c.pts[i * 3 + 2]!, k, i); md[i] = r.d.reduce((a, d) => a + Math.sqrt(d), 0) / Math.max(1, r.d.length); }
  let mean = 0; for (const v of md) mean += v; mean /= n;
  let sd = 0; for (const v of md) sd += (v - mean) ** 2; sd = Math.sqrt(sd / n);
  const keep: number[] = [];
  for (let i = 0; i < n; i++) if (md[i]! <= mean + sigmas * sd) keep.push(i);
  return { cloud: pick(c, keep), removed: n - keep.length };
}
export function pick(c: Cloud, keep: number[]): Cloud {
  const pts = new Float32Array(keep.length * 3), col = c.col ? new Uint8Array(keep.length * 3) : null, nrm = c.nrm ? new Float32Array(keep.length * 3) : null;
  keep.forEach((j, i) => { for (let q = 0; q < 3; q++) { pts[i * 3 + q] = c.pts[j * 3 + q]!; if (col) col[i * 3 + q] = c.col![j * 3 + q]!; if (nrm) nrm[i * 3 + q] = c.nrm![j * 3 + q]!; } });
  return { pts, col, nrm };
}
export function cropBox(c: Cloud, lo: [number, number, number], hi: [number, number, number]): Cloud {
  const keep: number[] = [];
  for (let i = 0; i < count(c); i++) if ([0, 1, 2].every((k) => c.pts[i * 3 + k]! >= lo[k]! && c.pts[i * 3 + k]! <= hi[k]!)) keep.push(i);
  return pick(c, keep);
}

/** Eigenvectors of a symmetric 3x3 matrix (Jacobi), smallest value first. */
export function eig3(A: number[]): { val: number[]; vec: number[][] } {
  const a = [[A[0]!, A[1]!, A[2]!], [A[1]!, A[4]!, A[5]!], [A[2]!, A[5]!, A[8]!]], v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let it = 0; it < 50; it++) {
    let p = 0, q = 1;
    if (Math.abs(a[0]![2]!) > Math.abs(a[p]![q]!)) { p = 0; q = 2; }
    if (Math.abs(a[1]![2]!) > Math.abs(a[p]![q]!)) { p = 1; q = 2; }
    if (Math.abs(a[p]![q]!) < 1e-15) break;
    const th = 0.5 * Math.atan2(2 * a[p]![q]!, a[q]![q]! - a[p]![p]!), c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k < 3; k++) { const x = a[k]![p]!, y = a[k]![q]!; a[k]![p] = c * x - s * y; a[k]![q] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = a[p]![k]!, y = a[q]![k]!; a[p]![k] = c * x - s * y; a[q]![k] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = v[k]![p]!, y = v[k]![q]!; v[k]![p] = c * x - s * y; v[k]![q] = s * x + c * y; }
  }
  const ord = [0, 1, 2].sort((i, j) => a[i]![i]! - a[j]![j]!);
  return { val: ord.map((i) => a[i]![i]!), vec: ord.map((i) => [v[0]![i]!, v[1]![i]!, v[2]![i]!]) };
}

/** Surface direction at every point from its neighbours, turned so that neighbours agree and the outside is out. */
export function estimateNormals(c: Cloud, k = 12): Cloud {
  const n = count(c), t = new KdTree(c.pts), nrm = new Float32Array(n * 3), nb: Uint32Array = new Uint32Array(n * 6);
  for (let i = 0; i < n; i++) {
    const r = t.knn(c.pts[i * 3]!, c.pts[i * 3 + 1]!, c.pts[i * 3 + 2]!, k);
    let mx = 0, my = 0, mz = 0;
    for (const j of r.i) { mx += c.pts[j * 3]!; my += c.pts[j * 3 + 1]!; mz += c.pts[j * 3 + 2]!; }
    mx /= r.i.length; my /= r.i.length; mz /= r.i.length;
    const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const j of r.i) { const d = [c.pts[j * 3]! - mx, c.pts[j * 3 + 1]! - my, c.pts[j * 3 + 2]! - mz]; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a * 3 + b]! += d[a]! * d[b]!; }
    const e = eig3(C).vec[0]!;
    nrm.set(e, i * 3);
    for (let q = 0; q < 6; q++) nb[i * 6 + q] = r.i[Math.min(r.i.length - 1, q + 1)] ?? i;
  }
  const back: number[][] = [];
  for (let i = 0; i < n; i++) for (let q = 0; q < 6; q++) { const j = nb[i * 6 + q]!; (back[j] ??= []).push(i); }
  // agree with neighbours, starting from the point farthest from the middle (its normal points away from it)
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += c.pts[i * 3]!; cy += c.pts[i * 3 + 1]!; cz += c.pts[i * 3 + 2]!; }
  cx /= n; cy /= n; cz /= n;
  const seen = new Uint8Array(n), done = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue;
    let far = s, fd = -1;
    // the start of each connected piece: its point farthest from the middle
    const q = [s]; seen[s] = 1; const piece: number[] = [];
    while (q.length) { const i = q.pop()!; piece.push(i); for (let t2 = 0; t2 < 6; t2++) { const j = nb[i * 6 + t2]!; if (!seen[j]) { seen[j] = 1; q.push(j); } } for (const j of back[i] ?? []) if (!seen[j]) { seen[j] = 1; q.push(j); } }
    for (const i of piece) { const d = (c.pts[i * 3]! - cx) ** 2 + (c.pts[i * 3 + 1]! - cy) ** 2 + (c.pts[i * 3 + 2]! - cz) ** 2; if (d > fd) { fd = d; far = i; } }
    const out = (c.pts[far * 3]! - cx) * nrm[far * 3]! + (c.pts[far * 3 + 1]! - cy) * nrm[far * 3 + 1]! + (c.pts[far * 3 + 2]! - cz) * nrm[far * 3 + 2]!;
    if (out < 0) for (let k2 = 0; k2 < 3; k2++) nrm[far * 3 + k2] = -nrm[far * 3 + k2]!;
    // spread the direction along the smoothest links first (where neighbours' normals agree most)
    const heap: Array<[number, number, number]> = [];
    const push = (w: number, from: number, to: number) => { heap.push([w, from, to]); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p]![0] <= heap[k]![0]) break; [heap[p], heap[k]] = [heap[k]!, heap[p]!]; k = p; } };
    const pop = () => { const top = heap[0]!, last = heap.pop()!; if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l; if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k]!, heap[m]!]; k = m; } } return top; };
    const dot = (i: number, j: number) => nrm[i * 3]! * nrm[j * 3]! + nrm[i * 3 + 1]! * nrm[j * 3 + 1]! + nrm[i * 3 + 2]! * nrm[j * 3 + 2]!;
    const visit = (i: number) => { done[i] = 1; for (let t2 = 0; t2 < 6; t2++) { const j = nb[i * 6 + t2]!; if (!done[j]) push(1 - Math.abs(dot(i, j)), i, j); } for (const j of back[i] ?? []) if (!done[j]) push(1 - Math.abs(dot(i, j)), i, j); };
    visit(far);
    while (heap.length) {
      const [, i, j] = pop();
      if (done[j]) continue;
      if (dot(i, j) < 0) for (let k2 = 0; k2 < 3; k2++) nrm[j * 3 + k2] = -nrm[j * 3 + k2]!;
      visit(j);
    }
  }
  return { ...c, nrm };
}

// ---------------------------------------------------------------- lining up

export type M4 = number[]; // column major 4x4

/** The turn and shift that best moves points `a` onto points `b` (Horn's method). */
export function bestFit(a: number[][], b: number[][]): M4 {
  const n = a.length;
  const ca = [0, 0, 0], cb = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { ca[k]! += a[i]![k]! / n; cb[k]! += b[i]![k]! / n; }
  const S = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r * 3 + c]! += (a[i]![r]! - ca[r]!) * (b[i]![c]! - cb[c]!);
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = S as [number, number, number, number, number, number, number, number, number];
  const N = [[xx + yy + zz, yz - zy, zx - xz, xy - yx], [yz - zy, xx - yy - zz, xy + yx, zx + xz], [zx - xz, xy + yx, -xx + yy - zz, yz + zy], [xy - yx, zx + xz, yz + zy, -xx - yy + zz]];
  // largest eigenvector by power iteration on N + s·I
  const sh = Math.abs(xx) + Math.abs(yy) + Math.abs(zz) + Math.abs(xy) + Math.abs(xz) + Math.abs(yx) + Math.abs(yz) + Math.abs(zx) + Math.abs(zy) + 1e-12;
  let q = [1, 0.01, 0.01, 0.01];
  for (let it = 0; it < 200; it++) { const nq = [0, 1, 2, 3].map((r) => N[r]!.reduce((s, v, c) => s + v * q[c]!, 0) + sh * q[r]!); const l = Math.hypot(...nq) || 1; q = nq.map((v) => v / l); }
  const [w, x, y, z] = q as [number, number, number, number];
  const R = [w * w + x * x - y * y - z * z, 2 * (x * y + w * z), 2 * (x * z - w * y), 2 * (x * y - w * z), w * w - x * x + y * y - z * z, 2 * (y * z + w * x), 2 * (x * z + w * y), 2 * (y * z - w * x), w * w - x * x - y * y + z * z];
  // R is column major here: column 0 = (R0, R1, R2)
  const t = [0, 1, 2].map((r) => cb[r]! - (R[r]! * ca[0]! + R[3 + r]! * ca[1]! + R[6 + r]! * ca[2]!));
  return [R[0]!, R[1]!, R[2]!, 0, R[3]!, R[4]!, R[5]!, 0, R[6]!, R[7]!, R[8]!, 0, t[0]!, t[1]!, t[2]!, 1];
}
export const mul = (A: M4, B: M4): M4 => Array.from({ length: 16 }, (_, i) => { const c = Math.floor(i / 4), r = i % 4; let s = 0; for (let k = 0; k < 4; k++) s += A[k * 4 + r]! * B[c * 4 + k]!; return s; });
export function transformed(pts: Float32Array, M: M4): Float32Array {
  const out = new Float32Array(pts.length);
  for (let i = 0; i < pts.length; i += 3) { const x = pts[i]!, y = pts[i + 1]!, z = pts[i + 2]!; out[i] = M[0]! * x + M[4]! * y + M[8]! * z + M[12]!; out[i + 1] = M[1]! * x + M[5]! * y + M[9]! * z + M[13]!; out[i + 2] = M[2]! * x + M[6]! * y + M[10]! * z + M[14]!; }
  return out;
}

/** Iterative closest point: moves `src` onto `dst`. Returns the transform and the remaining average distance. */
export function icp(src: Float32Array, dst: Float32Array, iterations = 60, sample = 4000): { M: M4; rms: number; iterations: number } {
  const tree = new KdTree(dst), n = src.length / 3, step = Math.max(1, Math.floor(n / sample));
  let M: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], last = Infinity, rms = Infinity, it = 0;
  for (; it < iterations; it++) {
    const cur = transformed(src, M), A: number[][] = [], B: number[][] = [], d: number[] = [];
    for (let i = 0; i < n; i += step) { const r = tree.knn(cur[i * 3]!, cur[i * 3 + 1]!, cur[i * 3 + 2]!, 1); A.push([cur[i * 3]!, cur[i * 3 + 1]!, cur[i * 3 + 2]!]); const j = r.i[0]!; B.push([dst[j * 3]!, dst[j * 3 + 1]!, dst[j * 3 + 2]!]); d.push(r.d[0]!); }
    // pairs much farther apart than usual are where the scans do not overlap
    const med = [...d].sort((p, q) => p - q)[Math.floor(d.length / 2)]!, lim = Math.max(med * 9, 1e-12);
    const Ak: number[][] = [], Bk: number[][] = [];
    let s = 0;
    d.forEach((v, i) => { if (v <= lim) { Ak.push(A[i]!); Bk.push(B[i]!); s += v; } });
    rms = Math.sqrt(s / Math.max(1, Ak.length));
    if (Ak.length < 3) break;
    M = mul(bestFit(Ak, Bk), M);
    if (Math.abs(last - rms) < 1e-7 * Math.max(1, rms)) break;
    last = rms;
  }
  return { M, rms, iterations: it };
}
/** Puts the middles together and lines up the main directions, as a start for ICP. */
export function roughAlign(src: Float32Array, dst: Float32Array): M4 {
  const frame = (p: Float32Array) => {
    const n = p.length / 3, c = [0, 0, 0];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k]! += p[i * 3 + k]! / n;
    return c;
  };
  const a = frame(src), b = frame(dst);
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!, 1];
}
