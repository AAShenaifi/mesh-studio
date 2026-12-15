// Animation curves: every interpolation, Bézier handles, curve modifiers, and NLA strips. No store access.
import type { FModifier, NlaData, NlaStrip, Action } from './ext/types';
import type { Keyframe } from './types';

// ---------------------------------------------------------------- one curve

const easeIn: Record<string, (t: number) => number> = {
  sine: (t) => 1 - Math.cos((t * Math.PI) / 2),
  quad: (t) => t * t,
  cubic: (t) => t ** 3,
  quart: (t) => t ** 4,
  quint: (t) => t ** 5,
  expo: (t) => (t <= 0 ? 0 : (2 ** (10 * (t - 1)) - 2 ** -10) / (1 - 2 ** -10)),
  circ: (t) => 1 - Math.sqrt(Math.max(0, 1 - t * t)),
  back: (t) => t * t * (2.70158 * t - 1.70158),
  bounce: (t) => 1 - bounceOut(1 - t),
  elastic: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : -(2 ** (10 * (t - 1))) * Math.sin(((t - 1.075) * 2 * Math.PI) / 0.3)),
};
function bounceOut(t: number): number {
  const n = 7.5625, d = 2.75;
  if (t < 1 / d) return n * t * t;
  if (t < 2 / d) return n * (t - 1.5 / d) ** 2 + 0.75;
  if (t < 2.5 / d) return n * (t - 2.25 / d) ** 2 + 0.9375;
  return n * (t - 2.625 / d) ** 2 + 0.984375;
}
/** Eased fraction 0…1 of a dynamic interpolation. */
export function ease(kind: string, mode: Keyframe['easing'], t: number): number {
  const f = easeIn[kind];
  if (!f) return t;
  const m = !mode || mode === 'auto' ? (kind === 'back' || kind === 'bounce' || kind === 'elastic' ? 'out' : 'in') : mode;
  if (m === 'in') return f(t);
  if (m === 'out') return 1 - f(1 - t);
  return t < 0.5 ? f(t * 2) / 2 : 1 - f((1 - t) * 2) / 2;
}

/** Automatic slope at a key: flat at ends and at local extremes, so the curve never overshoots there. */
export function autoSlope(keys: Keyframe[], i: number): number {
  const p = keys[i - 1], c = keys[i]!, q = keys[i + 1];
  if (!p || !q || (c.value - p.value) * (q.value - c.value) <= 0) return 0;
  return (q.value - p.value) / (q.frame - p.frame);
}

/** Both handles of a key (stored or automatic). */
export function handlesOf(keys: Keyframe[], i: number): { l: [number, number]; r: [number, number] } {
  const k = keys[i]!, p = keys[i - 1], q = keys[i + 1];
  const s = autoSlope(keys, i);
  const dl = p ? (k.frame - p.frame) / 3 : 4, dr = q ? (q.frame - k.frame) / 3 : 4;
  return { l: k.hl ?? [k.frame - dl, k.value - s * dl], r: k.hr ?? [k.frame + dr, k.value + s * dr] };
}

/** Value between the keys (constant outside them). */
export function curveValue(keys: Keyframe[], frame: number): number {
  const n = keys.length;
  if (!n) return 0;
  if (frame <= keys[0]!.frame) return keys[0]!.value;
  if (frame >= keys[n - 1]!.frame) return keys[n - 1]!.value;
  let i = 0;
  while (i < n - 1 && keys[i + 1]!.frame <= frame) i++;
  const a = keys[i]!, b = keys[i + 1]!;
  const dt = b.frame - a.frame, t = (frame - a.frame) / dt;
  if (a.interp === 'constant') return a.value;
  if (a.interp === 'linear') return a.value + (b.value - a.value) * t;
  if (a.interp !== 'bezier') return a.value + (b.value - a.value) * ease(a.interp, a.easing, t);
  if (!a.hr && !b.hl) {
    const m0 = autoSlope(keys, i) * dt, m1 = autoSlope(keys, i + 1) * dt, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * a.value + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * b.value + (t3 - t2) * m1;
  }
  const clampX = (h: [number, number], from: Keyframe): [number, number] => {
    // a handle longer than the segment is shortened along its own direction, so the curve stays a function
    const d = h[0] - from.frame, max = from === a ? dt : -dt;
    if (d === 0 || d / max <= 0) return [from.frame, d === 0 ? h[1] : from.value];
    return Math.abs(d) <= dt ? h : [from.frame + max, from.value + ((h[1] - from.value) * max) / d];
  };
  const p1 = clampX(handlesOf(keys, i).r, a), p2 = clampX(handlesOf(keys, i + 1).l, b);
  const bez = (k: 0 | 1, u: number) => { const w = 1 - u; const A = k ? a.value : a.frame, B = k ? b.value : b.frame; return w * w * w * A + 3 * w * w * u * p1[k] + 3 * w * u * u * p2[k] + u * u * u * B; };
  let lo = 0, hi = 1;
  for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (bez(0, mid) < frame) lo = mid; else hi = mid; }
  return bez(1, (lo + hi) / 2);
}

// ---------------------------------------------------------------- curve modifiers

const hash = (n: number) => { let x = (Math.trunc(n) ^ 0x9e3779b9) | 0; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return ((x ^ (x >>> 16)) >>> 0) / 2147483648 - 1; };
function noise1(x: number, depth: number): number {
  let v = 0, amp = 1, sum = 0;
  for (let o = 0; o <= depth; o++) {
    const i = Math.floor(x), f = x - i, s = f * f * f * (f * (f * 6 - 15) + 10);
    v += (hash(i + o * 1013) * (1 - s) + hash(i + 1 + o * 1013) * s) * amp;
    sum += amp;
    amp /= 2;
    x *= 2;
  }
  return v / sum;
}

/** Curve with its modifiers (in order). */
export function fcurveValue(keys: Keyframe[], mods: FModifier[] | undefined, frame: number): number {
  const list = (mods ?? []).filter((m) => !m.mute && !(m.useRange && (frame < (m.start ?? -Infinity) || frame > (m.end ?? Infinity))));
  let x = frame, add = 0;
  for (const m of list) {
    if (m.type === 'stepped') { const st = Math.max(0.001, m.step ?? 2); x = Math.floor((x - (m.offset ?? 0)) / st) * st + (m.offset ?? 0); }
    if (m.type === 'cycles' && keys.length > 1) {
      const f0 = keys[0]!.frame, f1 = keys[keys.length - 1]!.frame, span = f1 - f0;
      const how = x < f0 ? m.before ?? 'repeat' : x > f1 ? m.after ?? 'repeat' : 'none';
      if (how !== 'none' && span > 0) {
        const n = x > f1 ? Math.ceil((x - f1) / span) : Math.floor((x - f0) / span);
        const local = x - f0 - n * span;
        x = f0 + (how === 'mirror' && Math.abs(n) % 2 ? span - local : local);
        if (how === 'offset') add += n * (keys[keys.length - 1]!.value - keys[0]!.value);
      }
    }
  }
  let v = curveValue(keys, x) + add;
  for (const m of list) {
    if (m.type === 'noise') v += (m.strength ?? 1) * noise1((frame - (m.offset ?? 0)) / Math.max(0.01, m.scale ?? 10) + (m.phase ?? 0) * 7.31, Math.min(6, Math.max(0, Math.round(m.depth ?? 0))));
    if (m.type === 'generator') { const g = (m.coefficients ?? [0, 0]).reduce((s, c, i) => s + c * frame ** i, 0); v = m.additive ? v + g : g; }
    if (m.type === 'limits') { if (m.useMin) v = Math.max(m.min ?? 0, v); if (m.useMax) v = Math.min(m.max ?? 0, v); }
  }
  return v;
}

// ---------------------------------------------------------------- NLA

export const stripLength = (s: NlaStrip) => Math.max(0.0001, (s.actEnd - s.actStart) * s.scale * s.repeat);
export const stripEnd = (s: NlaStrip) => s.start + stripLength(s);

/** Frame inside the action that a strip shows at a timeline frame. */
export function actionFrame(s: NlaStrip, frame: number): number {
  const period = Math.max(0.0001, s.actEnd - s.actStart);
  const t = Math.max(0, Math.min(stripLength(s), frame - s.start)) / s.scale;
  const n = Math.min(Math.max(0, Math.ceil(s.repeat - 1e-9) - 1), Math.floor(t / period + 1e-9));
  const local = Math.min(period, t - n * period);
  return s.reversed ? s.actEnd - local : s.actStart + local;
}

/** Strength of a strip at a frame: influence with fades (1 outside, when it holds). */
export function stripWeight(s: NlaStrip, frame: number): number {
  let w = s.influence;
  if (s.blendIn > 0 && frame < s.start + s.blendIn) w *= Math.max(0, (frame - s.start) / s.blendIn);
  const end = stripEnd(s);
  if (s.blendOut > 0 && frame > end - s.blendOut) w *= Math.max(0, (end - frame) / s.blendOut);
  return Math.max(0, Math.min(1, w));
}

const blendValue = (ch: string, cur: number, v: number, w: number, how: NlaStrip['blend']): number =>
  how === 'add' ? cur + v * w
    : how === 'subtract' ? cur - v * w
      : how === 'multiply' ? cur * (1 - w + v * w)
        : how === 'combine' ? (/scale/.test(ch) ? cur * (1 + (v - 1) * w) : cur + v * w)
          : cur * (1 - w) + v * w;

/** The strip of a track that counts at a frame (one at a time), if any. */
export function activeStrip(strips: NlaStrip[], frame: number): NlaStrip | null {
  const list = strips.filter((s) => !s.mute).sort((a, b) => a.start - b.start);
  const at = [...list].reverse().find((s) => frame >= s.start && frame <= stripEnd(s) + 1e-9);
  if (at) return at;
  const before = [...list].reverse().find((s) => frame > stripEnd(s));
  if (before && before.extrapolation !== 'nothing') return before;
  const first = list[0];
  return !before && first && frame < first.start && first.extrapolation === 'hold' ? first : null;
}

/** Channel values of all tracks at a frame. `base` = value a channel has without animation. */
export function nlaValues(nla: NlaData, actions: Action[], frame: number, base: (ch: string) => number | undefined): Map<string, number> {
  const byId = new Map(actions.map((a) => [a.id, a]));
  const solo = nla.tracks.some((t) => t.solo);
  const out = new Map<string, number>();
  for (const t of nla.tracks) for (const s of t.strips) for (const ch of Object.keys(byId.get(s.action)?.channels ?? {})) {
    const b = base(ch);
    if (b !== undefined) out.set(ch, b);
  }
  for (const t of nla.tracks) {
    if (t.mute || (solo && !t.solo)) continue;
    const s = activeStrip(t.strips, frame);
    const a = s && byId.get(s.action);
    if (!s || !a) continue;
    const w = stripWeight(s, Math.max(s.start, Math.min(stripEnd(s), frame)));
    if (w <= 0) continue;
    const f = actionFrame(s, frame);
    for (const [ch, keys] of Object.entries(a.channels)) {
      const cur = out.get(ch);
      if (cur === undefined || !keys.length) continue;
      out.set(ch, blendValue(ch, cur, fcurveValue(keys, a.fmods?.[ch], f), w, s.blend));
    }
  }
  return out;
}

export { blendValue };
