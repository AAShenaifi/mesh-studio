// Profile lines for shaped cuts (pure maths, shared by the kernel worker and the cut-plane preview).
export type CutProfile = 'flat' | 'wave' | 'zigzag' | 'dovetail' | 'step';

/** The profile line z(u) from u = -U to U as points (u, z), left to right. */
export function profilePoints(kind: CutProfile, A: number, P: number, U: number): Array<[number, number]> {
  const h = A / 2;
  const pts: Array<[number, number]> = [];
  if (kind === 'flat' || A <= 0) return [[-U, 0], [U, 0]];
  if (kind === 'step') return [[-U, -h], [0, -h], [0, h], [U, h]];
  if (kind === 'wave') {
    const n = Math.max(8, Math.ceil(((2 * U) / P) * 32));
    for (let i = 0; i <= n; i++) {
      const x = -U + (2 * U * i) / n;
      pts.push([x, h * Math.sin((2 * Math.PI * x) / P)]);
    }
    return pts;
  }
  if (kind === 'zigzag') {
    // corners every half period; z = +h at u = P/4 + kP, -h at u = -P/4 + kP (so it crosses 0 at the origin)
    const k0 = Math.floor((-U - P / 4) / (P / 2)) - 1, k1 = Math.ceil((U - P / 4) / (P / 2)) + 1;
    for (let k = k0; k <= k1; k++) pts.push([P / 4 + (k * P) / 2, (k % 2 === 0 ? 1 : -1) * h]);
    return pts;
  }
  // dovetail row: tabs of the lower half centred at u = kP, narrow (b) at the bottom, wide (t) at the top
  const b = P * 0.34, t = P * 0.56;
  const k0 = Math.floor(-U / P) - 1, k1 = Math.ceil(U / P) + 1;
  for (let k = k0; k <= k1; k++) {
    const c = k * P;
    pts.push([c - P / 2, -h], [c - b / 2, -h], [c - t / 2, h], [c + t / 2, h], [c + b / 2, -h]);
  }
  pts.push([(k1 + 0.5) * P, -h]);
  return pts;
}

