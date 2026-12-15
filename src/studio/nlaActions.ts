// Actions and NLA strips: commands behind the NLA editor.
import { getChannel, setFrame } from './anim';
import { stripEnd } from './fcurve';
import { animatedDoc } from './anim';
import { fail, objectById, say, sid, timelineOf, useStudio, withObject } from './store';
import type { Action, NlaData, NlaStrip } from './ext/types';
import type { Keyframe, StudioDoc, StudioObject } from './types';

const refresh = () => setFrame(timelineOf(useStudio.getState().doc).frame);
const commit = (label: string, doc: StudioDoc) => { useStudio.getState().commit(label, { doc }); refresh(); };
const range = (a: Pick<Action, 'channels'>): [number, number] => {
  const f = Object.values(a.channels).flat().map((k) => k.frame);
  return f.length ? [Math.min(...f), Math.max(...f)] : [1, 2];
};
const usable = (o: StudioObject, ch: Record<string, unknown>) => Object.fromEntries(Object.keys(ch).map((c) => [c, getChannel(o, c)] as const).filter((x): x is readonly [string, number] => x[1] !== undefined));

/** A strip for an action. Its channels' present values become the resting values. */
function strip(a: Action, start: number): NlaStrip {
  const [f0, f1] = range(a);
  return { id: sid('st'), action: a.id, name: a.name, start, actStart: f0, actEnd: Math.max(f0 + 1, f1), repeat: 1, scale: 1, blend: 'replace', influence: 1, blendIn: 0, blendOut: 0, extrapolation: 'hold', mute: false };
}
const withBase = (o: StudioObject, nla: NlaData, a: Action): NlaData => ({ ...nla, base: { ...usable(o, a.channels), ...nla.base } });

/** Turns the object's keys into an action on a new track. */
export function pushDown(id: string): string | null {
  const s = useStudio.getState();
  const o = objectById(id, s);
  const channels = Object.fromEntries(Object.entries(o?.anim ?? {}).filter(([, k]) => k.length)) as Record<string, Keyframe[]>;
  if (!o || !Object.keys(channels).length) { fail('Key the object first (I), then push the keys down.'); return null; }
  if (o.nla?.tweak) { fail('Finish editing the strip first.'); return null; }
  const a: Action = { id: sid('act'), name: `${o.name} action ${(s.doc.actions?.length ?? 0) + 1}`, channels, ...(o.fmods ? { fmods: o.fmods } : {}) };
  const st = strip(a, range(a)[0]);
  const nla = withBase(o, o.nla ?? { tracks: [] }, a);
  const doc = withObject({ ...s.doc, actions: [...(s.doc.actions ?? []), a] }, id, { anim: undefined, fmods: undefined, nla: { ...nla, tracks: [...nla.tracks, { id: sid('tr'), name: `Track ${nla.tracks.length + 1}`, strips: [st], mute: false }] } });
  commit('Push down action', doc);
  say(`"${a.name}" is now a strip.`);
  return st.id;
}

/** Puts an action on the object, at the current frame, on the first track with room. */
export function addStrip(id: string, actionId: string): string | null {
  const s = useStudio.getState();
  const o = objectById(id, s), a = s.doc.actions?.find((x) => x.id === actionId);
  if (!o || !a) return null;
  if (!Object.keys(usable(o, a.channels)).length) { fail('This action animates things that object does not have.'); return null; }
  const nla = withBase(o, o.nla ?? { tracks: [] }, a);
  const st = strip(a, timelineOf(s.doc).frame);
  const free = nla.tracks.find((t) => t.strips.every((x) => stripEnd(st) <= x.start || st.start >= stripEnd(x)));
  const tracks = free ? nla.tracks.map((t) => (t === free ? { ...t, strips: [...t.strips, st] } : t)) : [...nla.tracks, { id: sid('tr'), name: `Track ${nla.tracks.length + 1}`, strips: [st], mute: false }];
  commit('Add strip', withObject(s.doc, id, { nla: { ...nla, tracks } }));
  return st.id;
}

export function setNla(id: string, fn: (n: NlaData) => NlaData, label = 'Edit NLA', undoable = true) {
  const s = useStudio.getState();
  const o = objectById(id, s);
  if (!o?.nla) return;
  const doc = withObject(s.doc, id, { nla: fn(o.nla) });
  if (undoable) commit(label, doc);
  else { useStudio.setState({ doc }); refresh(); }
}
export const setStrip = (id: string, stripId: string, p: Partial<NlaStrip>, undoable = true) =>
  setNla(id, (n) => {
    const next = { ...n, tracks: n.tracks.map((t) => ({ ...t, strips: t.strips.map((x) => (x.id === stripId ? cleanStrip({ ...x, ...p }) : x)) })) };
    return undoable ? apart(next, stripId) : next;
  }, 'Edit strip', undoable);
/** A clip that now covers another one on its track moves to the next track with room (a new one if needed). */
function apart(n: NlaData, stripId: string): NlaData {
  const at = n.tracks.findIndex((t) => t.strips.some((x) => x.id === stripId));
  const st = n.tracks[at]?.strips.find((x) => x.id === stripId);
  const room = (strips: NlaStrip[]) => strips.every((x) => x.id === stripId || stripEnd(st!) <= x.start + 1e-6 || st!.start >= stripEnd(x) - 1e-6);
  if (!st || room(n.tracks[at]!.strips)) return n;
  const tracks = n.tracks.map((t) => ({ ...t, strips: t.strips.filter((x) => x.id !== stripId) }));
  const to = tracks.findIndex((t, i) => i > at && room(t.strips));
  if (to >= 0) tracks[to] = { ...tracks[to]!, strips: [...tracks[to]!.strips, st] };
  else tracks.splice(at + 1, 0, { id: sid('tr'), name: `Track ${tracks.length + 1}`, strips: [st], mute: false });
  return { ...n, tracks };
}
const cleanStrip = (x: NlaStrip): NlaStrip => ({ ...x, scale: Math.max(0.05, Math.min(100, x.scale)), repeat: Math.max(0.1, Math.min(1000, x.repeat)), influence: Math.max(0, Math.min(1, x.influence)), blendIn: Math.max(0, x.blendIn), blendOut: Math.max(0, x.blendOut), actEnd: Math.max(x.actStart + 0.1, x.actEnd) });
export const removeStrip = (id: string, stripId: string) => setNla(id, (n) => ({ ...n, tracks: n.tracks.map((t) => ({ ...t, strips: t.strips.filter((x) => x.id !== stripId) })).filter((t) => t.strips.length) }), 'Delete strip');
export const duplicateStrip = (id: string, stripId: string) =>
  setNla(id, (n) => ({ ...n, tracks: n.tracks.map((t) => { const x = t.strips.find((q) => q.id === stripId); return x ? { ...t, strips: [...t.strips, { ...x, id: sid('st'), start: Math.max(...t.strips.map(stripEnd)) + 1 }] } : t; }) }), 'Duplicate strip');

/** Opens a strip's action as keys on the object (Graph editor and timeline edit it). */
export function editStrip(id: string, stripId: string) {
  const s = useStudio.getState();
  const o = objectById(id, s);
  if (!o?.nla) return;
  if (Object.values(o.anim ?? {}).some((k) => k.length)) return fail('This object has its own keys. Push them down first.');
  const t = o.nla.tracks.find((x) => x.strips.some((q) => q.id === stripId));
  const a = s.doc.actions?.find((x) => x.id === t?.strips.find((q) => q.id === stripId)?.action);
  if (!t || !a) return;
  commit('Edit strip action', withObject(s.doc, id, { anim: a.channels, fmods: a.fmods, nla: { ...o.nla, tweak: { track: t.id, strip: stripId } } }));
}
export function finishEdit(id: string) {
  const s = useStudio.getState();
  const o = objectById(id, s);
  const w = o?.nla?.tweak;
  if (!o?.nla || !w) return;
  const actId = o.nla.tracks.flatMap((t) => t.strips).find((x) => x.id === w.strip)?.action;
  const old = s.doc.actions?.find((a) => a.id === actId);
  const channels = Object.fromEntries(Object.entries(o.anim ?? {}).filter(([, k]) => k.length));
  const { tweak: _t, ...rest } = o.nla;
  let nla: NlaData = rest;
  let actions = s.doc.actions ?? [];
  if (old) {
    const a: Action = { ...old, channels, fmods: o.fmods };
    actions = actions.map((x) => (x.id === a.id ? a : x));
    nla = withBase(o, nla, a);
    // a strip that showed the whole action keeps doing so
    const was = range(old), now = range(a);
    const fit = (x: NlaStrip): NlaStrip => (x.action === a.id && x.actStart === was[0] && Math.abs(x.actEnd - Math.max(was[0] + 1, was[1])) < 1e-6 ? { ...x, actStart: now[0], actEnd: Math.max(now[0] + 1, now[1]) } : x);
    nla = { ...nla, tracks: nla.tracks.map((t) => ({ ...t, strips: t.strips.map(fit) })) };
  }
  commit('Finish strip edit', withObject({ ...s.doc, actions }, id, { anim: undefined, fmods: undefined, nla }));
}

/** Writes what the tracks (and keys) produce as plain keys and removes the tracks. */
export function bakeNla(id: string) {
  const s = useStudio.getState();
  const o = objectById(id, s);
  if (!o?.nla?.tracks.length) return;
  if (o.nla.tweak) return fail('Finish editing the strip first.');
  const tl = timelineOf(s.doc);
  const used = new Set([...Object.keys(o.anim ?? {}), ...o.nla.tracks.flatMap((t) => t.strips).flatMap((x) => Object.keys(s.doc.actions?.find((a) => a.id === x.action)?.channels ?? {}))]);
  const anim: Record<string, Keyframe[]> = {};
  for (let f = tl.start; f <= tl.end; f++) {
    const at = animatedDoc(s.doc, f).objects.find((x) => x.id === id)!;
    for (const ch of used) { const v = getChannel(at, ch); if (v !== undefined) (anim[ch] ??= []).push({ frame: f, value: v, interp: 'linear' }); }
  }
  for (const [ch, k] of Object.entries(anim)) anim[ch] = k.filter((x, i) => i === 0 || i === k.length - 1 || Math.abs(x.value * 2 - k[i - 1]!.value - k[i + 1]!.value) > 1e-6);
  commit('Bake NLA to keys', withObject(s.doc, id, { anim, fmods: undefined, nla: undefined }));
  say('The tracks are now plain keys.');
}

export const renameAction = (id: string, name: string) => { const s = useStudio.getState(); s.commit('Rename action', { doc: { ...s.doc, actions: s.doc.actions?.map((a) => (a.id === id ? { ...a, name } : a)) } }); };
export function deleteAction(id: string) {
  const s = useStudio.getState();
  if (s.doc.objects.some((o) => o.nla?.tracks.some((t) => t.strips.some((x) => x.action === id)))) return fail('This action is used by a strip. Delete the strip first.');
  s.commit('Delete action', { doc: { ...s.doc, actions: s.doc.actions?.filter((a) => a.id !== id) } });
}
