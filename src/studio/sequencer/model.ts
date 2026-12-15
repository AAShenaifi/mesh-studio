// Sequencer edits as pure functions on SequencerData: add, move (with channel shuffling and
// snapping), trim, cut, ripple delete, duplicate, effects between strips, fades, retiming.
import type { BlendMode, EffectKind, SeqKey, SeqStrip, SequencerData, StripType } from './types';

export const MAX_CHANNEL = 32;
let seq = 0;
export const stripId = () => `st${Date.now().toString(36)}${(seq++).toString(36)}`;
export const mediaId = () => `md${Date.now().toString(36)}${(seq++).toString(36)}`;

export const stripEnd = (s: SeqStrip) => s.start + s.length;
export const activeAt = (s: SeqStrip, f: number) => f >= s.start && f < s.start + s.length;
/** Source frame (fractional) shown at timeline frame f. */
export const sourceFrame = (s: SeqStrip, f: number) => s.offset + (f - s.start) * s.speed;
export const isVisual = (s: SeqStrip) => s.type !== 'audio';
const usesSource = (t: StripType) => t === 'movie' || t === 'audio' || t === 'imageseq' || t === 'scene';

export function emptySequencer(start = 1, end = 250): SequencerData {
  return { strips: [], media: [], start, end };
}

export function newStrip(type: StripType, p: Partial<SeqStrip> = {}): SeqStrip {
  const blend: BlendMode = type === 'effect' ? 'replace' : type === 'adjustment' ? 'replace' : 'alphaover';
  return {
    id: stripId(),
    name: p.name ?? ({ scene: 'Scene', image: 'Image', imageseq: 'Image Sequence', movie: 'Movie', color: 'Color', text: 'Text', adjustment: 'Adjustment Layer', audio: 'Sound', effect: 'Effect' } as const)[type],
    type,
    channel: 1,
    start: 1,
    length: 25,
    offset: 0,
    speed: 1,
    blend,
    opacity: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0, fit: 'fit', flipX: false, flipY: false },
    colorBalance: { on: false, lift: [1, 1, 1], gamma: [1, 1, 1], gain: [1, 1, 1], saturation: 1 },
    ...(type === 'color' ? { color: '#808080' } : {}),
    ...(type === 'audio' ? { volume: 1, pan: 0 } : {}),
    ...(type === 'scene' ? { scene: { quality: 'fast' as const, compositor: true } } : {}),
    ...(type === 'text' ? { text: { body: 'Text', font: 'sans-serif', size: 60, color: '#ffffff', bold: true, x: 0.5, y: 0.15, align: 'center' as const, shadow: true, shadowColor: '#000000', outline: false, outlineColor: '#000000', outlineWidth: 4, box: false, boxColor: '#00000099' } } : {}),
    ...p,
  };
}

// ---------------------------------------------------------------- keys

export function keyValue(keys: SeqKey[] | undefined, f: number, def: number): number {
  if (!keys?.length) return def;
  const k = [...keys].sort((a, b) => a.frame - b.frame);
  if (f <= k[0]!.frame) return k[0]!.value;
  if (f >= k[k.length - 1]!.frame) return k[k.length - 1]!.value;
  let i = 0;
  while (i < k.length - 2 && f > k[i + 1]!.frame) i++;
  const a = k[i]!, b = k[i + 1]!;
  const t = b.frame > a.frame ? (f - a.frame) / (b.frame - a.frame) : 0;
  return a.value + (b.value - a.value) * t;
}
export const opacityAt = (s: SeqStrip, f: number) => Math.max(0, Math.min(1, keyValue(s.opacityKeys, f, 1) * s.opacity));
export const volumeAt = (s: SeqStrip, f: number) => Math.max(0, keyValue(s.volumeKeys, f, 1) * (s.volume ?? 1));

/** Fade In / Out / In and Out (Blender's Add Fade): keys the opacity (or volume) of the strip. */
export function addFade(s: SeqStrip, kind: 'in' | 'out' | 'both', frames: number): SeqStrip {
  const prop = s.type === 'audio' ? 'volumeKeys' : 'opacityKeys';
  const n = Math.max(1, Math.min(Math.round(frames), Math.floor(s.length / (kind === 'both' ? 2 : 1))));
  const end = stripEnd(s) - 1;
  // remove existing keys in the faded region
  let keys = (s[prop] ?? []).filter((k) => !((kind !== 'out' && k.frame <= s.start + n) || (kind !== 'in' && k.frame >= end - n)));
  if (kind !== 'out') keys = [...keys, { frame: s.start, value: 0 }, { frame: s.start + n, value: 1 }];
  if (kind !== 'in') keys = [...keys, { frame: end - n, value: 1 }, { frame: end, value: 0 }];
  return { ...s, [prop]: keys.sort((a, b) => a.frame - b.frame) };
}
export const clearFades = (s: SeqStrip): SeqStrip => ({ ...s, opacityKeys: undefined, volumeKeys: undefined });

// ---------------------------------------------------------------- placement

const overlap = (a: SeqStrip, b: SeqStrip) => a.channel === b.channel && a.start < stripEnd(b) && b.start < stripEnd(a);

/** The first channel at or above `s.channel` where s fits without overlapping the others. */
export function freeChannel(strips: SeqStrip[], s: SeqStrip, ignore: Set<string> = new Set()): number {
  for (let c = Math.max(1, s.channel); c <= MAX_CHANNEL; c++) {
    const t = { ...s, channel: c };
    if (!strips.some((o) => o.id !== s.id && !ignore.has(o.id) && overlap(o, t))) return c;
  }
  return MAX_CHANNEL;
}

/** Effect strips span the overlap of their inputs (recomputed after edits). */
export function syncEffects(d: SequencerData): SequencerData {
  let changed = false;
  const byId = new Map(d.strips.map((s) => [s.id, s]));
  const strips = d.strips.filter((s) => {
    if (s.type !== 'effect' || !s.effect) return true;
    const ok = byId.has(s.effect.a) && byId.has(s.effect.b);
    if (!ok) changed = true;
    return ok;
  }).map((s) => {
    if (s.type !== 'effect' || !s.effect) return s;
    const a = byId.get(s.effect.a)!, b = byId.get(s.effect.b)!;
    const st = Math.max(a.start, b.start), en = Math.min(stripEnd(a), stripEnd(b));
    const start = en > st ? st : Math.min(a.start, b.start);
    const length = en > st ? en - st : Math.max(stripEnd(a), stripEnd(b)) - start;
    if (start === s.start && length === s.length) return s;
    changed = true;
    return { ...s, start, length };
  });
  return changed ? { ...d, strips } : d;
}

export function addStrip(d: SequencerData, s: SeqStrip): SequencerData {
  const placed = { ...s, channel: freeChannel(d.strips, s) };
  return { ...d, strips: [...d.strips, placed] };
}

/** Points strips snap to: strip starts / ends, the playhead and the range. */
export function snapTargets(d: SequencerData, exclude: Set<string>, playhead: number): number[] {
  const t = new Set<number>([playhead, d.start, d.end + 1]);
  for (const s of d.strips) if (!exclude.has(s.id)) { t.add(s.start); t.add(stripEnd(s)); }
  return [...t];
}
export function snapDelta(d: SequencerData, ids: Set<string>, dFrames: number, playhead: number, threshold: number): number {
  const moving = d.strips.filter((s) => ids.has(s.id));
  if (!moving.length) return dFrames;
  const targets = snapTargets(d, ids, playhead);
  let best = dFrames, bestDist = threshold + 1;
  for (const s of moving) {
    for (const edge of [s.start + dFrames, stripEnd(s) + dFrames]) {
      for (const t of targets) {
        const dist = Math.abs(t - edge);
        if (dist < bestDist && dist <= threshold) { bestDist = dist; best = dFrames + (t - edge); }
      }
    }
  }
  return best;
}

/** Moves strips in time and channel; locked strips stay; collisions shuffle the moved strips up. */
export function moveStrips(d: SequencerData, ids: string[], dFrames: number, dChannel: number): SequencerData {
  const set = new Set(ids.filter((id) => { const s = d.strips.find((x) => x.id === id); return s && !s.lock && s.type !== 'effect'; }));
  if (!set.size) return d;
  let strips = d.strips.map((s) => (set.has(s.id) ? { ...s, start: Math.round(s.start + dFrames), channel: Math.max(1, Math.min(MAX_CHANNEL, s.channel + dChannel)) } : s));
  // resolve overlaps of the moved strips against the rest
  const fixed = strips.filter((s) => !set.has(s.id));
  const placed: SeqStrip[] = [];
  for (const s of strips.filter((x) => set.has(x.id)).sort((a, b) => a.channel - b.channel)) {
    const c = freeChannel([...fixed, ...placed], s);
    placed.push({ ...s, channel: c });
  }
  const byId = new Map(placed.map((s) => [s.id, s]));
  strips = strips.map((s) => byId.get(s.id) ?? s);
  return syncEffects({ ...d, strips });
}

/** Drags the left or right handle by `delta` frames (content stays put in time, like Blender). */
export function trimStrip(d: SequencerData, id: string, side: 'left' | 'right', delta: number): SequencerData {
  const s = d.strips.find((x) => x.id === id);
  if (!s || s.lock || s.type === 'effect') return d;
  let dl = Math.round(delta);
  let n: SeqStrip;
  if (side === 'left') {
    dl = Math.min(dl, s.length - 1);
    if (usesSource(s.type) && s.type !== 'scene') dl = Math.max(dl, -Math.floor(s.offset / s.speed));
    n = { ...s, start: s.start + dl, length: s.length - dl, offset: usesSource(s.type) ? s.offset + dl * s.speed : s.offset };
  } else {
    dl = Math.max(dl, 1 - s.length);
    n = { ...s, length: s.length + dl };
  }
  const others = d.strips.filter((x) => x.id !== id);
  if (others.some((o) => overlap(o, n))) return d;
  return syncEffects({ ...d, strips: d.strips.map((x) => (x.id === id ? n : x)) });
}

/** K: cuts strips under frame f into two (soft cut: both halves keep the full source). */
export function cutStrips(d: SequencerData, ids: string[] | null, f: number): { seq: SequencerData; made: string[] } {
  const made: string[] = [];
  const out: SeqStrip[] = [];
  const pieces = new Map<string, [SeqStrip, SeqStrip]>();
  for (const s of d.strips) {
    const pick = ids ? ids.includes(s.id) : true;
    if (!pick || s.lock || s.type === 'effect' || !(f > s.start && f < stripEnd(s))) { out.push(s); continue; }
    const k = f - s.start;
    const a: SeqStrip = { ...s, length: k };
    const b: SeqStrip = { ...s, id: stripId(), start: f, length: s.length - k, offset: usesSource(s.type) ? s.offset + k * s.speed : s.offset };
    out.push(a, b);
    made.push(b.id);
    pieces.set(s.id, [a, b]);
  }
  // effects follow whichever half they overlap
  const strips = out.map((s) => {
    if (s.type !== 'effect' || !s.effect) return s;
    const pickHalf = (id: string) => {
      const p = pieces.get(id);
      if (!p) return id;
      const mid = s.start + s.length / 2;
      return mid >= f ? p[1].id : p[0].id;
    };
    return { ...s, effect: { ...s.effect, a: pickHalf(s.effect.a), b: pickHalf(s.effect.b) } };
  });
  return { seq: syncEffects({ ...d, strips }), made };
}

export function deleteStrips(d: SequencerData, ids: string[]): SequencerData {
  const set = new Set(ids.filter((id) => !d.strips.find((s) => s.id === id)?.lock));
  return syncEffects({ ...d, strips: d.strips.filter((s) => !set.has(s.id)) });
}

/** Deletes and closes the gaps: later strips in the same channel move left by the deleted length. */
export function rippleDelete(d: SequencerData, ids: string[]): SequencerData {
  const del = d.strips.filter((s) => ids.includes(s.id) && !s.lock).sort((a, b) => b.start - a.start);
  let strips = d.strips.filter((s) => !del.some((x) => x.id === s.id));
  for (const g of del) {
    strips = strips.map((s) => (s.channel === g.channel && s.start >= stripEnd(g) && !s.lock && s.type !== 'effect' ? { ...s, start: s.start - g.length } : s));
  }
  return syncEffects({ ...d, strips });
}

/** Shift+D: copies placed right after the originals (same channels, shuffled up when taken). */
export function duplicateStrips(d: SequencerData, ids: string[]): { seq: SequencerData; made: string[] } {
  const src = d.strips.filter((s) => ids.includes(s.id) && s.type !== 'effect');
  if (!src.length) return { seq: d, made: [] };
  const span = Math.max(...src.map(stripEnd)) - Math.min(...src.map((s) => s.start));
  let next = d;
  const made: string[] = [];
  const map = new Map<string, string>();
  for (const s of src) {
    const c: SeqStrip = { ...s, id: stripId(), name: `${s.name}.001`, start: s.start + span, opacityKeys: s.opacityKeys?.map((k) => ({ ...k, frame: k.frame + span })), volumeKeys: s.volumeKeys?.map((k) => ({ ...k, frame: k.frame + span })) };
    map.set(s.id, c.id);
    next = addStrip(next, c);
    made.push(c.id);
  }
  // effects whose both inputs were copied are copied too
  for (const e of d.strips.filter((s) => s.type === 'effect' && s.effect && ids.includes(s.id) && map.has(s.effect.a) && map.has(s.effect.b))) {
    const c: SeqStrip = { ...e, id: stripId(), effect: { ...e.effect!, a: map.get(e.effect!.a)!, b: map.get(e.effect!.b)! } };
    next = addStrip(next, c);
    made.push(c.id);
  }
  return { seq: syncEffects(next), made };
}

/** Effect strip between two strips (A then B), over their overlap. */
export function addEffect(d: SequencerData, kind: EffectKind, aId: string, bId: string): { seq: SequencerData; id: string } {
  const a = d.strips.find((s) => s.id === aId), b = d.strips.find((s) => s.id === bId);
  if (!a || !b) throw new Error('Select two strips for an effect.');
  if (!isVisual(a) || !isVisual(b)) throw new Error('Effects work on image strips, not sounds.');
  // A is the strip that starts first (or the lower channel)
  const [A, B] = a.start < b.start || (a.start === b.start && a.channel <= b.channel) ? [a, b] : [b, a];
  const st = Math.max(A.start, B.start), en = Math.min(stripEnd(A), stripEnd(B));
  if (en <= st && (kind === 'cross' || kind === 'gammacross' || kind === 'wipe')) throw new Error('The two strips must overlap in time for a transition.');
  const label = { cross: 'Cross', gammacross: 'Gamma Cross', wipe: 'Wipe', add: 'Add', subtract: 'Subtract', multiply: 'Multiply', alphaover: 'Alpha Over', alphaunder: 'Alpha Under' }[kind];
  const s = newStrip('effect', {
    name: label, channel: Math.max(A.channel, B.channel) + 1, start: st, length: Math.max(1, en - st),
    effect: { kind, a: A.id, b: B.id, wipe: { type: 'single', angle: 0, blur: 0, reverse: false }, auto: true, factor: 1 },
  });
  return { seq: syncEffects(addStrip(d, s)), id: s.id };
}

/** Effect progress at frame f (0…1; transitions never sit exactly on either input). */
export function effectFactor(s: SeqStrip, f: number): number {
  if (!s.effect?.auto) return s.effect?.factor ?? 1;
  return Math.max(0, Math.min(1, (f - s.start + 1) / (s.length + 1)));
}

/** Retime: changes the speed and keeps the source span (the strip gets longer / shorter). */
export function setSpeed(d: SequencerData, id: string, speed: number, keepLength = false): SequencerData {
  const s = d.strips.find((x) => x.id === id);
  if (!s || !(speed > 0)) return d;
  const srcSpan = s.length * s.speed;
  const n = { ...s, speed, length: keepLength ? s.length : Math.max(1, Math.round(srcSpan / speed)) };
  const strips = d.strips.map((x) => (x.id === id ? n : x));
  const placed = { ...n, channel: freeChannel(strips, n) };
  return syncEffects({ ...d, strips: strips.map((x) => (x.id === id ? placed : x)) });
}

export function updateStrip(d: SequencerData, id: string, patch: Partial<SeqStrip>): SequencerData {
  return syncEffects({ ...d, strips: d.strips.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
}

/** Strips that make up the picture at frame f, bottom channel first (effect inputs are consumed). */
export function visibleAt(d: SequencerData, f: number): SeqStrip[] {
  const act = d.strips.filter((s) => !s.mute && isVisual(s) && activeAt(s, f));
  const consumed = new Set<string>();
  for (const s of act) if (s.type === 'effect' && s.effect) { consumed.add(s.effect.a); consumed.add(s.effect.b); }
  return act.filter((s) => !consumed.has(s.id)).sort((a, b) => a.channel - b.channel);
}

/** The whole edit's frame span (for "fit range"). */
export function contentRange(d: SequencerData): [number, number] | null {
  if (!d.strips.length) return null;
  return [Math.min(...d.strips.map((s) => s.start)), Math.max(...d.strips.map(stripEnd)) - 1];
}
