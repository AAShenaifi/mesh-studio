import { evalPy, parsePy, pyStr, truthy, type PyValue } from './pyexpr';
import { SETTINGS, SETTING_ORDER, type SettingDef } from './defs';

/**
 * Cura-style setting stacks. A value is a literal or a formula ("=expr" in
 * profiles, `value` in definitions). Global settings resolve in the global
 * context; per-extruder settings in each extruder's context, falling back
 * through the layers below (top wins):
 *
 *   extruder: extruder user → user → material → process → extruder definition → printer → defaults
 *   global:   user → process → printer → defaults   (or the setting's `resolve` across extruders)
 */

/** A profile value: literal, or a string starting with "=" holding a Cura formula. */
export type Raw = number | string | boolean | PyValue[];
export type Layer = Record<string, Raw>;
/** Definition-style override (printer files): default_value and/or value formula. */
export interface DefOverride {
  default_value?: unknown;
  value?: string;
  resolve?: string;
  enabled?: string | boolean;
  minimum_value?: string | number;
  maximum_value?: string | number;
}
export type DefOverrides = Record<string, DefOverride>;

export interface StackInput {
  extruderCount: number;
  printer: DefOverrides;
  extruderDefs: DefOverrides[];
  process: Layer;
  material: Layer[];
  user: Layer;
  userExt: Layer[];
}

const PENDING = Symbol('pending');

function coerce(def: SettingDef | undefined, v: PyValue): PyValue {
  if (!def) return v;
  switch (def.type) {
    case 'int':
      return typeof v === 'number' ? Math.round(v) : typeof v === 'string' && v.trim() !== '' && !isNaN(+v) ? Math.round(+v) : typeof v === 'boolean' ? Number(v) : v;
    case 'float':
      return typeof v === 'string' && v.trim() !== '' && !isNaN(+v) ? +v : typeof v === 'boolean' ? Number(v) : v;
    case 'bool':
      return typeof v === 'string' ? v === 'True' || v === 'true' || v === '1' : truthy(v);
    case 'extruder':
    case 'optional_extruder':
      return typeof v === 'number' ? String(Math.round(v)) : v;
    case 'polygon':
    case 'polygons':
    case '[int]':
      if (typeof v === 'string') {
        try {
          return JSON.parse(v.replace(/'/g, '"').replace(/\(/g, '[').replace(/\)/g, ']')) as PyValue;
        } catch {
          return v;
        }
      }
      return v;
    default:
      return v;
  }
}

export class SettingStack {
  private memo: Array<Map<string, PyValue | typeof PENDING>>;
  constructor(public input: StackInput) {
    this.memo = Array.from({ length: input.extruderCount + 1 }, () => new Map());
  }

  get extruderCount() {
    return this.input.extruderCount;
  }

  def(key: string): SettingDef | undefined {
    return SETTINGS.get(key);
  }

  /** Value of `key` in context `ext` (-1 = global). */
  get(ext: number, key: string): PyValue {
    if (ext >= this.input.extruderCount) ext = 0;
    const memo = this.memo[ext + 1]!;
    const hit = memo.get(key);
    if (hit === PENDING) return this.fallback(key, ext);
    if (hit !== undefined) return hit;
    memo.set(key, PENDING);
    let v: PyValue;
    try {
      v = this.compute(ext, key);
    } catch {
      v = this.fallback(key, ext);
    }
    v = coerce(this.def(key), v);
    if (typeof v === 'number' && !Number.isFinite(v)) {
      v = coerce(this.def(key), this.fallback(key, ext));
    }
    if (key === 'brim_line_count' && (!Number.isFinite(Number(v)) || (Number(v) <= 0 && Number(this.get(ext, 'brim_width')) > 0 && !(key in this.input.user)))) {
      const bw = Number(this.get(ext, 'brim_width')) || 5;
      const lw = Number(this.get(ext, 'line_width')) || 0.4;
      v = Math.max(1, Math.ceil(bw / Math.max(0.1, lw)));
    }
    memo.set(key, v);
    return v;
  }

  /** Where a value would come from, for the UI (user / process / material / printer / default). */
  source(ext: number, key: string): 'user' | 'process' | 'material' | 'printer' | 'default' {
    const i = this.input;
    if (ext >= 0 && (key in (i.userExt[ext] ?? {}))) return 'user';
    if (key in i.user) return 'user';
    if (ext >= 0 && (key in (i.material[ext] ?? {}))) return 'material';
    if (key in i.process) return 'process';
    if ((ext >= 0 && key in (i.extruderDefs[ext] ?? {})) || key in i.printer) return 'printer';
    return 'default';
  }

  private fallback(key: string, ext: number): PyValue {
    const o = (ext >= 0 ? this.input.extruderDefs[ext]?.[key] : undefined) ?? this.input.printer[key];
    if (o && o.default_value !== undefined) return o.default_value as PyValue;
    return (this.def(key)?.default_value ?? 0) as PyValue;
  }

  private evalRaw(ext: number, raw: Raw): PyValue {
    if (typeof raw === 'string' && raw.startsWith('=')) return this.evaluate(ext, raw.slice(1));
    return raw as PyValue;
  }

  /** Evaluates a formula in context `ext`. */
  evaluate(ext: number, expr: string): PyValue {
    const self = this;
    const ctx = ext;
    const fns: Record<string, PyValue> = {
      extruderValue: ((e: PyValue, k: PyValue) => {
        let n = Number(e);
        if (!Number.isFinite(n) || n < 0) n = 0;
        return self.get(n, String(k));
      }) as PyValue,
      extruderValues: ((k: PyValue) => Array.from({ length: self.input.extruderCount }, (_, i) => self.get(i, String(k)))) as PyValue,
      resolveOrValue: ((k: PyValue) => self.get(-1, String(k))) as PyValue,
      defaultExtruderPosition: (() => '0') as PyValue,
      valueFromContainer: ((k: PyValue) => self.get(ctx, String(k))) as PyValue,
      extruderValueFromContainer: ((e: PyValue, k: PyValue) => self.get(Number(e) || 0, String(k))) as PyValue,
      anyExtruderWithMaterial: ((k: PyValue) => {
        for (let i = 0; i < self.input.extruderCount; i++) if (truthy(self.get(i, String(k)))) return String(i);
        return '0';
      }) as PyValue,
      anyExtruderNrWithOrDefault: ((k: PyValue) => {
        for (let i = 0; i < self.input.extruderCount; i++) if (truthy(self.get(i, String(k)))) return String(i);
        return '0';
      }) as PyValue,
    };
    return evalPy(parsePy(expr), (name) => (name in fns ? fns[name]! : self.get(ctx, name)));
  }

  private compute(ext: number, key: string): PyValue {
    const i = this.input;
    const def = this.def(key);
    if (ext >= 0) {
      if (def && !def.settable_per_extruder) return this.get(-1, key);
      if (def?.limit_to_extruder) {
        try {
          const lim = Number(this.evaluate(-1, def.limit_to_extruder));
          if (Number.isFinite(lim) && lim >= 0 && lim < i.extruderCount && lim !== ext) return this.get(lim, key);
        } catch {
          /* ignore */
        }
      }
      for (const layer of [i.userExt[ext], i.user, i.material[ext], i.process]) if (layer && key in layer) return this.evalRaw(ext, layer[key]!);
      const o = i.extruderDefs[ext]?.[key] ?? i.printer[key];
      return this.fromDef(ext, key, o);
    }
    for (const layer of [i.user, i.process]) if (key in layer) return this.evalRaw(-1, layer[key]!);
    // machine-wide settings that filaments set (bed and chamber temperature): the hottest filament wins
    if (def && !def.settable_per_extruder) {
      const vals = i.material.map((m, e) => (key in m ? this.evalRaw(e, m[key]!) : undefined)).filter((v) => v !== undefined) as PyValue[];
      if (vals.length) return vals.every((v) => typeof v === 'number') ? Math.max(...(vals as number[])) : vals[0]!;
    }
    const resolve = i.printer[key]?.resolve ?? def?.resolve;
    if (resolve && !(key in i.printer && i.printer[key]!.value !== undefined)) {
      try {
        return this.evaluate(-1, resolve);
      } catch {
        /* fall through to value */
      }
    }
    // a global context asking for a per-extruder setting that someone set per extruder: use extruder 0
    if (def?.settable_per_extruder) {
      for (const layer of [i.userExt[0], i.material[0]]) if (layer && key in layer) return this.evalRaw(0, layer[key]!);
    }
    return this.fromDef(-1, key, i.printer[key]);
  }

  private fromDef(ext: number, key: string, o: DefOverride | undefined): PyValue {
    const def = this.def(key);
    // Cura merges a child's properties onto the parent's: a value formula (child's, else parent's) wins over default_value.
    if (o?.value !== undefined) return typeof o.value === 'string' ? this.evaluate(ext, o.value) : (o.value as PyValue);
    if (def?.value !== undefined) return this.evaluate(ext, def.value);
    if (o?.default_value !== undefined) return o.default_value as PyValue;
    return (def?.default_value ?? 0) as PyValue;
  }

  /** Whether a setting applies (its `enabled` formula). */
  enabled(ext: number, key: string): boolean {
    const e = this.input.printer[key]?.enabled ?? this.def(key)?.enabled;
    if (e === undefined) return true;
    if (typeof e === 'boolean') return e;
    try {
      return truthy(this.evaluate(ext, e));
    } catch {
      return true;
    }
  }

  /** Minimum / maximum checks: 'error' | 'warning' | null. */
  check(ext: number, key: string): { level: 'error' | 'warning'; msg: string } | null {
    const def = this.def(key);
    if (!def || !['float', 'int'].includes(def.type)) return null;
    const v = Number(this.get(ext, key));
    const bound = (b: string | number | undefined) => {
      if (b === undefined) return undefined;
      try {
        const x = typeof b === 'number' ? b : Number(this.evaluate(ext, b));
        return Number.isFinite(x) ? x : undefined;
      } catch {
        return undefined;
      }
    };
    const o = this.input.printer[key];
    const min = bound(o?.minimum_value ?? def.minimum_value), max = bound(o?.maximum_value ?? def.maximum_value);
    if (min !== undefined && v < min) return { level: 'error', msg: `below the minimum ${pyStr(min)}` };
    if (max !== undefined && v > max) return { level: 'error', msg: `above the maximum ${pyStr(max)}` };
    const wmin = bound(def.minimum_value_warning), wmax = bound(def.maximum_value_warning);
    if (wmin !== undefined && v < wmin) return { level: 'warning', msg: `lower than usual (${pyStr(wmin)})` };
    if (wmax !== undefined && v > wmax) return { level: 'warning', msg: `higher than usual (${pyStr(wmax)})` };
    return null;
  }

  /** Every setting as engine text, for the global context or one extruder. */
  all(ext: number): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (const key of SETTING_ORDER) {
      const def = this.def(key)!;
      if (def.type === 'category') continue;
      if (ext >= 0 && !def.settable_per_extruder) continue;
      out.push([key, pyStr(this.get(ext, key))]);
    }
    return out;
  }
}

/** Expands Cura start/end G-code tokens: {key}, {key, extruder_nr} and simple formulas like {min(machine_height, 220)}. */
export function expandTokens(code: string, stack: SettingStack, ext = -1, extra: Record<string, string> = {}): string {
  return code.replace(/\{([^{}\n]+)\}/g, (m, body: string) => {
    const simple = /^\s*([a-zA-Z_][a-zA-Z_0-9]*)\s*(?:,\s*(-?\d+|[a-zA-Z_][a-zA-Z_0-9]*)\s*)?$/.exec(body);
    if (simple) {
      const key = simple[1]!, e = simple[2];
      if (key in extra) return extra[key]!;
      if (!SETTINGS.has(key)) return m;
      let n = ext;
      if (e !== undefined) n = /^-?\d+$/.test(e) ? Number(e) : Number(stack.get(-1, e));
      if (!Number.isFinite(n) || n >= stack.extruderCount) n = 0;
      return pyStr(stack.get(n, key));
    }
    try {
      return pyStr(stack.evaluate(ext, body));
    } catch {
      return m;
    }
  });
}
