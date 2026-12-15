// Values some generators need computed in JavaScript before OpenSCAD runs (OpenSCAD cannot do them well).
// A generator asks for one with a comment line:  // mesh-studio:prep=qr
import qrcode from 'qrcode-generator';
import type { ParamGroup } from '../scad/customizer';

type Values = Record<string, number | string | boolean>;

/** QR code modules as one string of 0/1 (row by row) plus its size. */
function qr(v: Values): Record<string, string> {
  const text = String(v.qr_text ?? '');
  const level = (['L', 'M', 'Q', 'H'].includes(String(v.qr_ecc)) ? String(v.qr_ecc) : 'M') as 'L' | 'M' | 'Q' | 'H';
  const q = qrcode(0, level);
  q.addData(text || ' ', 'Byte');
  q.make();
  const n = q.getModuleCount();
  let bits = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) bits += q.isDark(r, c) ? '1' : '0';
  return { qr_bits: JSON.stringify(bits), qr_n: String(n) };
}

const PREPS: Record<string, (v: Values) => Record<string, string>> = { qr };

/** Extra -D defines for code that asks for a prep step (defaults merged with the chosen values). */
export function prepDefines(code: string, groups: ParamGroup[], values: Values): Record<string, string> {
  const m = /mesh-studio:prep=([a-z0-9_-]+)/.exec(code);
  const fn = m ? PREPS[m[1]!] : undefined;
  if (!fn) return {};
  const all: Values = {};
  for (const g of groups) for (const p of g.params) all[p.name] = p.value as number | string | boolean;
  Object.assign(all, values);
  return fn(all);
}
