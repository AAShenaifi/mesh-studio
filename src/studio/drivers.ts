// Drivers: a channel of an object (shape key value, location, bone rotation …) computed every
// evaluation from a Python-like expression over variables read from other objects / bones.
import { evalPy, parsePy, type PyValue } from '../slicer/settings/pyexpr';
import { getChannel, setChannel } from './anim';
import { activeObject, fail, sid, timelineOf, useStudio, withObject } from './store';
import type { StudioDoc, StudioObject } from './types';
import type { Driver, DriverVar } from './rigTypes';

const fn = (f: (...a: number[]) => number) => ((...a: PyValue[]) => f(...a.map(Number))) as PyValue;
const MATH: Record<string, PyValue> = {
  pi: Math.PI, e: Math.E,
  sin: fn(Math.sin), cos: fn(Math.cos), tan: fn(Math.tan), asin: fn(Math.asin), acos: fn(Math.acos), atan: fn(Math.atan), atan2: fn(Math.atan2),
  sqrt: fn(Math.sqrt), abs: fn(Math.abs), min: fn(Math.min), max: fn(Math.max), pow: fn(Math.pow), exp: fn(Math.exp), log: fn(Math.log),
  floor: fn(Math.floor), ceil: fn(Math.ceil), round: fn(Math.round),
  radians: fn((d) => (d * Math.PI) / 180), degrees: fn((r) => (r * 180) / Math.PI),
  clamp: fn((x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x))),
  lerp: fn((a, b, t) => a + (b - a) * t),
};

const parsed = new Map<string, ReturnType<typeof parsePy>>();

/** Evaluates a driver expression (radians for trig; `frame` is the current frame). Throws on errors. */
export function evalDriverExpr(expr: string, vars: Record<string, number>): number {
  const src = expr.trim().replace(/\^/g, '**');
  if (!src) throw new Error('Empty expression');
  let ast = parsed.get(src);
  if (!ast) { ast = parsePy(src); parsed.set(src, ast); }
  const v = evalPy(ast, (name) => {
    if (name in vars) return vars[name]!;
    if (name in MATH) return MATH[name]!;
    throw new Error(`Unknown name "${name}"`);
  });
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('Not a number');
  return n;
}

/** Channel that a driver variable reads. */
export function varChannel(v: DriverVar): string {
  if (v.prop === 'channel') return v.channel ?? '';
  if (v.bone) return `pose.${v.bone}.${v.prop}.${v.axis}`;
  return `${v.prop === 'loc' ? 'position' : v.prop === 'rot' ? 'rotation' : 'scale'}.${v.axis}`;
}

export function readVar(doc: StudioDoc, v: DriverVar): number {
  const o = doc.objects.find((x) => x.id === v.object);
  if (!o) throw new Error(`Variable ${v.name}: no object`);
  const val = getChannel(o, varChannel(v));
  if (val === undefined) throw new Error(`Variable ${v.name}: channel not found`);
  return val;
}

/** Driver results for one object, by channel (errors are reported per driver). */
export function driverValues(doc: StudioDoc, o: StudioObject): Array<{ d: Driver; value: number | null; error: string | null }> {
  const frame = timelineOf(doc).frame;
  return (o.drivers ?? []).map((d) => {
    try {
      const vars: Record<string, number> = { frame };
      for (const v of d.vars) vars[v.name] = readVar(doc, v);
      return { d, value: evalDriverExpr(d.expression, vars), error: null };
    } catch (e) {
      return { d, value: null, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

/** The document with every driven channel set (drivers read the un-driven values). */
export function applyDrivers(doc: StudioDoc): StudioDoc {
  if (!doc.objects.some((o) => o.drivers?.some((d) => d.enabled))) return doc;
  return {
    ...doc,
    objects: doc.objects.map((o) => {
      if (!o.drivers?.some((d) => d.enabled)) return o;
      let out = o;
      for (const r of driverValues(doc, o)) if (r.d.enabled && r.value !== null) out = setChannel(out, r.d.channel, r.value);
      return out;
    }),
  };
}

// ---------------------------------------------------------------- commands

function patchDrivers(o: StudioObject, drivers: Driver[], label: string) {
  const s = useStudio.getState();
  s.commit(label, { doc: withObject(s.doc, o.id, { drivers: drivers.length ? drivers : undefined }) });
}

export function addDriver(channel: string, opts: { expression?: string; vars?: DriverVar[]; id?: string } = {}): Driver | null {
  const s = useStudio.getState();
  const o = opts.id ? s.doc.objects.find((x) => x.id === opts.id) : activeObject(s);
  if (!o) { fail('Select an object.'); return null; }
  if (getChannel(o, channel) === undefined) { fail(`${o.name} has no channel ${channel}.`); return null; }
  const d: Driver = { id: sid('drv'), channel, expression: opts.expression ?? 'var', vars: opts.vars ?? [{ name: 'var', object: o.id, prop: 'loc', axis: 0 }], enabled: true };
  patchDrivers(o, [...(o.drivers ?? []).filter((x) => x.channel !== channel), d], 'Add driver');
  return d;
}

export function updateDriver(objId: string, driverId: string, patch: Partial<Driver>) {
  const o = useStudio.getState().doc.objects.find((x) => x.id === objId);
  if (!o) return;
  patchDrivers(o, (o.drivers ?? []).map((d) => (d.id === driverId ? { ...d, ...patch } : d)), 'Edit driver');
}

export function removeDriver(objId: string, driverId: string) {
  const o = useStudio.getState().doc.objects.find((x) => x.id === objId);
  if (!o) return;
  patchDrivers(o, (o.drivers ?? []).filter((d) => d.id !== driverId), 'Remove driver');
}
