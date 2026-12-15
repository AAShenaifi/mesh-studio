// A camera over the machine: four marks burnt at known places tie the picture to the work area, so a job can be
// placed on the material by eye.
export type H = number[]; // 3x3, row major

/** Homography that takes the four `from` points onto the four `to` points. */
export function homography(from: Array<[number, number]>, to: Array<[number, number]>): H {
  if (from.length !== 4 || to.length !== 4) throw new Error('Four points are needed.');
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i]!, [u, v] = to[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  // Gauss-Jordan with partial pivoting on the 8 x 9 system
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r;
    if (Math.abs(A[p]![c]!) < 1e-12) throw new Error('Three of the points lie on one line. Click the four marks in order.');
    [A[c], A[p]] = [A[p]!, A[c]!];
    const d = A[c]![c]!;
    for (let k = c; k < 9; k++) A[c]![k]! /= d;
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r]![c]!; if (f) for (let k = c; k < 9; k++) A[r]![k]! -= f * A[c]![k]!; }
  }
  return [...A.map((r) => r[8]!), 1];
}
export function apply(h: H, p: [number, number]): [number, number] {
  const w = h[6]! * p[0] + h[7]! * p[1] + h[8]!;
  return [(h[0]! * p[0] + h[1]! * p[1] + h[2]!) / w, (h[3]! * p[0] + h[4]! * p[1] + h[5]!) / w];
}
export function invert(h: H): H {
  const [a, b, c, d, e, f, g, k, l] = h as [number, number, number, number, number, number, number, number, number];
  const A = e * l - f * k, B = -(d * l - f * g), C = d * k - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) throw new Error('The camera calibration is not usable.');
  return [A / det, -(b * l - c * k) / det, (b * f - c * e) / det, B / det, (a * l - c * g) / det, -(a * f - c * d) / det, C / det, -(a * k - b * g) / det, (a * e - b * d) / det];
}

/** Small crosses at four places, burnt at low power: click them in the picture afterwards. */
export function marksProgram(marks: Array<[number, number]>, power: number, feed: number, maxS = 1000): string {
  const S = Math.round((Math.max(1, Math.min(100, power)) / 100) * maxS), out = ['G90 G21', 'M4 S0'];
  for (const [x, y] of marks) out.push(`G0 X${(x - 3).toFixed(2)} Y${y.toFixed(2)}`, `G1 X${(x + 3).toFixed(2)} S${S} F${feed}`, 'G0 S0', `G0 X${x.toFixed(2)} Y${(y - 3).toFixed(2)}`, `G1 Y${(y + 3).toFixed(2)} S${S}`, 'G0 S0');
  out.push('M5 S0', `G0 X${marks[0]![0].toFixed(2)} Y${marks[0]![1].toFixed(2)}`);
  return out.join('\n');
}

/** Moves every X / Y of an absolute program (to place the job where the camera shows it). */
export function shiftProgram(text: string, dx: number, dy: number): string {
  if (!dx && !dy) return text;
  if (/G91(?!\.)/i.test(text.replace(/\(.*?\)|;.*$/gm, ''))) throw new Error('This program uses relative moves (G91) and cannot be moved.');
  if (/G[23](?!\d)/i.test(text) && /\bR-?[\d.]/i.test(text)) { /* R arcs move with their end points */ }
  return text.split(/\r?\n/).map((l) => {
    if (/^\s*[(;%]/.test(l) || /G10|G28|G30|G53|G92/i.test(l)) return l;
    return l.replace(/([XY])(-?\d+(?:\.\d+)?)/gi, (_, a: string, v: string) => `${a}${(Number(v) + (a.toUpperCase() === 'X' ? dx : dy)).toFixed(3).replace(/\.?0+$/, '') || '0'}`);
  }).join('\n');
}
