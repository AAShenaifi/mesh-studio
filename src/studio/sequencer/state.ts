// Sequencer UI state (playhead, selection, view) and the undoable document edits behind the
// editor's menus and keys.
import { create } from 'zustand';
import { fail, say, timelineOf, useStudio } from '../store';
import type { StudioDoc } from '../types';
import { addEffect, addFade, addStrip, clearFades, contentRange, cutStrips, deleteStrips, duplicateStrips, emptySequencer, moveStrips, newStrip, rippleDelete, setSpeed, stripEnd, trimStrip, updateStrip } from './model';
import { hasAudio, kindOf, loadImageSequence, loadMediaFile } from './media';
import type { EffectKind, SeqMedia, SeqStrip, SequencerData, StripType } from './types';

export interface SeqUI {
  open: boolean;
  frame: number;
  selected: string[];
  active: string | null;
  playing: boolean;
  snap: boolean;
  /** Timeline zoom (px per frame) and horizontal scroll (frames). */
  ppf: number;
  scroll: number;
  busy: string;
}
export const useSeqUI = create<SeqUI>()(() => ({ open: false, frame: 1, selected: [], active: null, playing: false, snap: true, ppf: 8, scroll: 0, busy: '' }));

export function seqOf(doc: StudioDoc): SequencerData {
  if (doc.sequencer) return doc.sequencer;
  const tl = timelineOf(doc);
  return emptySequencer(tl.start, tl.end);
}

export function setSeq(next: SequencerData, label: string) {
  const s = useStudio.getState();
  if (s.doc.sequencer === next) return;
  s.commit(label, { doc: { ...s.doc, sequencer: next } });
}
export function edit(label: string, fn: (d: SequencerData) => SequencerData) {
  const d = seqOf(useStudio.getState().doc);
  const n = fn(d);
  if (n !== d) setSeq(n, label);
}
const select = (ids: string[]) => useSeqUI.setState({ selected: ids, active: ids[ids.length - 1] ?? null });

/** Free spot for a new strip: at the playhead, on the lowest channel with room. */
function place(s: SeqStrip, channel?: number): SeqStrip {
  return { ...s, start: s.start ?? useSeqUI.getState().frame, channel: channel ?? 1 };
}

export function addNewStrip(type: Extract<StripType, 'scene' | 'color' | 'text' | 'adjustment'>, p: Partial<SeqStrip> = {}): string {
  const doc = useStudio.getState().doc;
  const tl = timelineOf(doc);
  const frame = useSeqUI.getState().frame;
  const base: Partial<SeqStrip> = type === 'scene' ? { start: frame, length: tl.end - tl.start + 1, offset: tl.start, name: doc.name || 'Scene' } : { start: frame, length: 25 };
  const s = place(newStrip(type, { ...base, ...p }), p.channel);
  edit(`Add ${s.name}`, (d) => addStrip(d, s));
  select([s.id]);
  return s.id;
}

/** Adds strips for files (movies also get their sound on the channel below… above, like Blender). */
export async function addFiles(files: File[], opts: { sequence?: boolean; channel?: number; frame?: number } = {}): Promise<string[]> {
  if (!files.length) return [];
  const fps = timelineOf(useStudio.getState().doc).fps;
  const frame = opts.frame ?? useSeqUI.getState().frame;
  useSeqUI.setState({ busy: 'Reading media…' });
  const made: string[] = [];
  try {
    const media: SeqMedia[] = [];
    const strips: SeqStrip[] = [];
    if (opts.sequence) {
      const imgs = files.filter((f) => kindOf(f) === 'image');
      if (!imgs.length) throw new Error('Pick image files for an image sequence.');
      const m = await loadImageSequence(imgs);
      media.push(m);
      strips.push(newStrip('imageseq', { name: m.name, media: m.id, start: frame, length: m.frames!.length, channel: opts.channel ?? 1 }));
    } else {
      let at = frame;
      for (const f of files) {
        const m = await loadMediaFile(f);
        media.push(m);
        if (m.kind === 'image') { strips.push(newStrip('image', { name: m.name, media: m.id, start: at, length: 25, channel: opts.channel ?? 1 })); at += 25; continue; }
        const len = Math.max(1, Math.round(m.duration * fps));
        if (m.kind === 'movie') {
          const v = newStrip('movie', { name: m.name, media: m.id, start: at, length: len, channel: opts.channel ?? 2 });
          strips.push(v);
          if (await hasAudio(m)) strips.push(newStrip('audio', { name: m.name, media: m.id, start: at, length: len, channel: Math.max(1, v.channel - 1) }));
        } else strips.push(newStrip('audio', { name: m.name, media: m.id, start: at, length: len, channel: opts.channel ?? 1 }));
        at += len;
      }
    }
    edit('Add media', (d) => {
      let n: SequencerData = { ...d, media: [...d.media, ...media] };
      for (const s of strips) n = addStrip(n, s);
      return n;
    });
    made.push(...strips.map((s) => s.id));
    select(made);
    say(`Added ${strips.length} strip${strips.length === 1 ? '' : 's'}`);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  } finally {
    useSeqUI.setState({ busy: '' });
  }
  return made;
}

const sel = () => useSeqUI.getState().selected;

export function cutAtPlayhead(): string[] {
  const f = useSeqUI.getState().frame;
  const ids = sel().length ? sel() : null;
  let made: string[] = [];
  edit('Cut strips', (d) => { const r = cutStrips(d, ids, f); made = r.made; return r.seq; });
  if (!made.length) fail('Nothing to cut under the playhead.');
  return made;
}
export function deleteSelected(ripple = false) {
  const ids = sel();
  if (!ids.length) return;
  edit(ripple ? 'Ripple delete' : 'Delete strips', (d) => (ripple ? rippleDelete(d, ids) : deleteStrips(d, ids)));
  select([]);
}
export function duplicateSelected(): string[] {
  let made: string[] = [];
  edit('Duplicate strips', (d) => { const r = duplicateStrips(d, sel()); made = r.made; return r.seq; });
  if (made.length) select(made);
  return made;
}
export function toggleSelected(key: 'mute' | 'lock') {
  const ids = sel();
  const d = seqOf(useStudio.getState().doc);
  const on = !d.strips.filter((s) => ids.includes(s.id)).every((s) => s[key]);
  edit(key === 'mute' ? 'Mute strips' : 'Lock strips', (x) => ({ ...x, strips: x.strips.map((s) => (ids.includes(s.id) ? { ...s, [key]: on } : s)) }));
}
export function addEffectStrip(kind: EffectKind): string | null {
  const ids = sel();
  if (ids.length !== 2) { fail('Select exactly two strips (Shift+click) for an effect.'); return null; }
  try {
    let id = '';
    edit('Add effect', (d) => { const r = addEffect(d, kind, ids[0]!, ids[1]!); id = r.id; return r.seq; });
    select([id]);
    return id;
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return null;
  }
}
export function fadeSelected(kind: 'in' | 'out' | 'both' | 'clear', frames = 12) {
  const ids = sel();
  edit('Fade', (d) => ({ ...d, strips: d.strips.map((s) => (ids.includes(s.id) ? (kind === 'clear' ? clearFades(s) : addFade(s, kind, frames)) : s)) }));
}
export const moveSelected = (dFrames: number, dChannel: number) => edit('Move strips', (d) => moveStrips(d, sel(), dFrames, dChannel));
export const trim = (id: string, side: 'left' | 'right', delta: number) => edit('Trim strip', (d) => trimStrip(d, id, side, delta));
export const patchStrip = (id: string, patch: Partial<SeqStrip>, label = 'Strip settings') => edit(label, (d) => updateStrip(d, id, patch));
export const retime = (id: string, speed: number) => edit('Change speed', (d) => setSpeed(d, id, speed));
export function setRange(start: number, end: number) {
  edit('Sequencer range', (d) => ({ ...d, start: Math.round(start), end: Math.max(Math.round(start), Math.round(end)) }));
}
export function fitRange() {
  const r = contentRange(seqOf(useStudio.getState().doc));
  if (r) setRange(r[0], r[1]);
}
export const selectAll = () => select(seqOf(useStudio.getState().doc).strips.map((s) => s.id));
export { select as selectStrips, stripEnd };
