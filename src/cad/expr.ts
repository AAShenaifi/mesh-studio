import { evalPy, parsePy, type PyValue } from '../slicer/settings/pyexpr';
import type { Variable } from './types';

const MATH: Record<string, PyValue> = {
  pi: Math.PI,
  sqrt: ((x: PyValue) => Math.sqrt(Number(x))) as PyValue,
  sin: ((x: PyValue) => Math.sin((Number(x) * Math.PI) / 180)) as PyValue,
  cos: ((x: PyValue) => Math.cos((Number(x) * Math.PI) / 180)) as PyValue,
  tan: ((x: PyValue) => Math.tan((Number(x) * Math.PI) / 180)) as PyValue,
  asin: ((x: PyValue) => (Math.asin(Number(x)) * 180) / Math.PI) as PyValue,
  acos: ((x: PyValue) => (Math.acos(Number(x)) * 180) / Math.PI) as PyValue,
  atan: ((x: PyValue) => (Math.atan(Number(x)) * 180) / Math.PI) as PyValue,
  floor: ((x: PyValue) => Math.floor(Number(x))) as PyValue,
  ceil: ((x: PyValue) => Math.ceil(Number(x))) as PyValue,
  in: 25.4,
  inch: 25.4,
  cm: 10,
  mm: 1,
};

/** Variable values, resolved in order (a variable may use the ones above it and any earlier result). */
export function resolveVariables(vars: Variable[]): { values: Record<string, number>; errors: Record<string, string> } {
  const values: Record<string, number> = {};
  const errors: Record<string, string> = {};
  // a few passes so order does not matter much; cycles end up as errors
  for (let pass = 0; pass < 3; pass++) {
    for (const v of vars) {
      if (v.name in values && pass > 0) continue;
      try {
        const x = evalExpr(v.expr, values);
        values[v.name] = x;
        delete errors[v.name];
      } catch (e) {
        errors[v.name] = e instanceof Error ? e.message : String(e);
      }
    }
  }
  return { values, errors };
}

/** Evaluates a number expression with the given variables (degrees for trig). Throws on unknown names. */
export function evalExpr(expr: string | number, vars: Record<string, number>): number {
  if (typeof expr === 'number') return expr;
  const s = String(expr).trim().replace(/,/g, '.').replace(/\^/g, '**');
  if (s === '') throw new Error('Empty value');
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  const v = evalPy(parsePy(s), (name) => {
    if (name in vars) return vars[name]!;
    if (name in MATH) return MATH[name]!;
    throw new Error(`Unknown name "${name}"`);
  });
  const n = typeof v === 'boolean' ? Number(v) : Number(v);
  if (!Number.isFinite(n)) throw new Error(`"${expr}" is not a number`);
  return n;
}

/** Safe evaluation for UI previews: NaN on error. */
export function tryExpr(expr: string | number | undefined, vars: Record<string, number>, fallback = NaN): number {
  if (expr === undefined) return fallback;
  try {
    return evalExpr(expr, vars);
  } catch {
    return fallback;
  }
}
