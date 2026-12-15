import { useEffect, useRef, useState } from 'react';
import { selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { Button, ColorInput, FieldRow, NumberInput, Segmented, SwitchInput } from '../../ui/primitives';
import { addFontFile, bundledFonts, canUseSystemFonts, customFonts, loadFont, loadSystemFonts, onFontsChanged, systemFonts } from './fonts';
import { layoutText, type Slot } from './layout';
import { placeName } from './build';
import { useNameStore } from './store';
import { PRESETS, type BaseKind, type RingKind } from './types';

const sel = 'rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px] min-w-0 max-w-full';
const GROUP: Record<string, string> = { arabic: 'Arabic', sans: 'Sans-serif & display', serif: 'Serif', tech: 'Tech & mono', script: 'Script & fun', builtin: 'Built-in', custom: 'Your fonts' };

function useFontVersion() {
  const [, setV] = useState(0);
  useEffect(() => onFontsChanged(() => setV((v) => v + 1)), []);
}

/** Letter slots for the current text + font (cheap, no geometry). */
function useSlots(): Slot[] {
  const text = useNameStore((s) => s.s.text);
  const fontId = useNameStore((s) => s.s.fontId);
  const size = useNameStore((s) => s.s.size);
  const spacing = useNameStore((s) => s.s.spacing);
  const [slots, setSlots] = useState<Slot[]>([]);
  useEffect(() => {
    let live = true;
    loadFont(fontId)
      .then((f) => {
        if (!live) return;
        const lay = layoutText(f, { ...useNameStore.getState().s, text, size, spacing, edits: {} }, 2);
        setSlots(lay.slots);
        useNameStore.getState().status({ warn: lay.missing.length ? `This font has no glyph for: ${lay.missing.join(' ')}` : '', error: '' });
      })
      .catch((e) => live && useNameStore.getState().status({ error: e instanceof Error ? e.message : String(e) }));
    return () => { live = false; };
  }, [text, fontId, size, spacing]);
  return slots;
}

function num(label: string, v: number, min: number, max: number, onCommit: (n: number) => void, suffix = 'mm', testid?: string) {
  return (
    <FieldRow label={label}>
      <span data-testid={testid}><NumberInput label={label} value={v} min={min} max={max} suffix={suffix} onCommit={onCommit} /></span>
    </FieldRow>
  );
}

export function NamePanel() {
  useFontVersion();
  const st = useNameStore();
  const { s, sel: picked, boundId } = st;
  const slots = useSlots();
  const objects = useSceneStore((o) => o.objects);
  const selectedIds = useSceneStore((o) => o.selectedIds);
  const lastSig = useRef('');
  const [note, setNote] = useState('');

  // Selecting a name object loads it for editing.
  useEffect(() => {
    const cur = selectedObjects({ objects, selectedIds });
    const o = cur.length === 1 ? cur[0] : undefined;
    const cfg = o?.source.name;
    if (o && cfg) {
      if (useNameStore.getState().boundId !== o.id) {
        lastSig.current = JSON.stringify(cfg);
        useNameStore.getState().load(cfg, o.id);
      }
    } else if (useNameStore.getState().boundId && !objects.some((x) => x.id === useNameStore.getState().boundId)) {
      useNameStore.getState().load(useNameStore.getState().s, null);
    }
  }, [objects, selectedIds]);

  // Live rebuild of the bound object while settings change.
  useEffect(() => {
    if (!boundId) return;
    const sig = JSON.stringify(s);
    if (sig === lastSig.current) return;
    const t = setTimeout(() => {
      lastSig.current = sig;
      useNameStore.getState().status({ busy: true });
      placeName(s, boundId)
        .then(() => useNameStore.getState().status({ busy: false, error: '' }))
        .catch((e) => useNameStore.getState().status({ busy: false, error: e instanceof Error ? e.message : String(e) }));
    }, 350);
    return () => clearTimeout(t);
  }, [s, boundId]);

  const add = async () => {
    st.status({ busy: true, error: '' });
    try {
      const r = await placeName(s);
      lastSig.current = JSON.stringify(useNameStore.getState().s);
      useNameStore.setState({ boundId: r.id });
    } catch (e) {
      st.status({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      st.status({ busy: false });
    }
  };

  const letters = slots.filter((x) => !x.space);
  const first = picked.length ? s.edits[picked[0]!] : undefined;
  const heightOf = (i: number) => s.edits[i]?.height ?? s.height;
  const preset = (f: (k: number, n: number) => number) => {
    const n = letters.length;
    letters.forEach((l, k) => st.editLetters({ height: Math.max(0.4, +(s.height * f(k, n)).toFixed(2)) }, [l.index]));
  };

  return (
    <div className="flex flex-col gap-2" data-testid="name-panel">
      <p className="m-0 text-[12.5px] text-muted">Type a name, pick a style or any font, then click letters below to give them their own height, size and colour. Raise Boldness and tighten the spacing to join script letters into one piece.</p>
      <textarea
        aria-label="Name text"
        data-testid="name-text"
        rows={2}
        value={s.text}
        spellCheck={false}
        onChange={(e) => st.set({ text: e.target.value })}
        className="w-full resize-y rounded-ui-sm border border-line bg-surface-2 p-2 text-[15px] outline-none focus:border-accent-hi"
      />
      <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Style presets" data-testid="name-presets">
        {PRESETS.map((p) => (
          <Button key={p.id} variant="ghost" title={p.hint} data-preset={p.id} onClick={() => st.set(p.set)}>{p.label}</Button>
        ))}
      </div>
      <FieldRow label="Font">
        <select aria-label="Font" data-testid="name-font" value={s.fontId} onChange={(e) => st.set({ fontId: e.target.value })} className={sel} style={{ width: 190 }}>
          {customFonts().length > 0 && <optgroup label="Your fonts">{customFonts().map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</optgroup>}
          {Object.keys(GROUP).filter((g) => g !== 'custom' && bundledFonts().some((f) => f.sub === g)).map((g) => (
            <optgroup key={g} label={GROUP[g]}>{bundledFonts().filter((f) => f.sub === g).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</optgroup>
          ))}
          {systemFonts().length > 0 && <optgroup label={`Installed on this computer (${systemFonts().length})`}>{systemFonts().map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</optgroup>}
        </select>
      </FieldRow>
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          data-testid="name-upload"
          onClick={() => {
            const i = document.createElement('input');
            i.type = 'file';
            i.accept = '.ttf,.otf,.woff,font/ttf,font/otf,font/woff';
            i.onchange = () => {
              const f = i.files?.[0];
              if (f) addFontFile(f).then((id) => { st.set({ fontId: id }); setNote(''); }).catch((e) => st.status({ error: String(e instanceof Error ? e.message : e) }));
            };
            i.click();
          }}
        >
          Upload font…
        </Button>
        <Button
          disabled={!canUseSystemFonts()}
          title={canUseSystemFonts() ? 'List the fonts installed on your computer' : 'Needs Chrome or Edge'}
          onClick={() => loadSystemFonts().then((n) => setNote(`${n} installed fonts added to the list.`)).catch((e) => st.status({ error: String(e instanceof Error ? e.message : e) }))}
        >
          My computer’s fonts
        </Button>
      </div>
      {note && <p className="m-0 text-[12px] text-muted">{note}</p>}
      {num('Letter size', s.size, 3, 200, (v) => st.set({ size: v }), 'mm', 'name-size')}
      {num('Letter spacing', s.spacing, -20, 30, (v) => st.set({ spacing: v }))}
      {num('Boldness', s.grow ?? 0, -2, 8, (v) => st.set({ grow: v }), 'mm', 'name-grow')}
      {s.text.includes('\n') && num('Line spacing', s.lineSpacing, 0.6, 3, (v) => st.set({ lineSpacing: v }), '×')}
      <FieldRow label="Align"><Segmented label="Align" value={s.align} options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Centre' }, { value: 'right', label: 'Right' }]} onChange={(v) => st.set({ align: v })} /></FieldRow>

      <h4 className="m-0 mt-1 text-[12px] font-bold uppercase tracking-wider text-muted">Letters</h4>
      {num('Extrusion height', s.height, 0.4, 100, (v) => st.set({ height: v }), 'mm', 'name-height')}
      <FieldRow label="Letter colour"><ColorInput label="Letter colour" value={s.color} onChange={(v) => st.set({ color: v })} /></FieldRow>

      <div className="flex flex-wrap items-center gap-1" data-testid="name-chips" aria-label="Letters">
        {slots.map((l, i) => {
          const prevLine = i > 0 ? slots[i - 1]!.line : l.line;
          const color = s.edits[l.index]?.color ?? s.color;
          return (
            <span key={l.index} className="contents">
              {l.line !== prevLine && <span className="basis-full" />}
              <button
                type="button"
                data-testid={`name-chip-${l.index}`}
                data-edited={s.edits[l.index] ? 'true' : undefined}
                title={l.space ? `Space (slot ${l.index + 1})` : `“${l.ch}” · ${heightOf(l.index)} mm`}
                disabled={l.space}
                onClick={(e) => st.pick(l.index, e.shiftKey || e.ctrlKey || e.metaKey)}
                className={`relative flex h-8 min-w-8 items-center justify-center rounded-md border px-1 text-[15px] font-bold disabled:opacity-40 ${picked.includes(l.index) ? 'border-accent-hi ring-2 ring-accent-hi' : 'border-line-strong'}`}
                style={l.space ? undefined : { background: color, color: lum(color) > 0.55 ? '#111' : '#fff' }}
              >
                {l.space ? '␣' : l.ch}
                {!l.space && s.edits[l.index]?.height !== undefined && <span className="absolute -bottom-1 right-0 rounded bg-page px-0.5 text-[9px] font-mono text-ink">{s.edits[l.index]!.height}</span>}
              </button>
            </span>
          );
        })}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <Button variant="ghost" onClick={() => st.setSel(letters.map((l) => l.index))}>All letters</Button>
        <Button variant="ghost" onClick={() => st.setSel([])}>None</Button>
        <Button variant="ghost" data-testid="name-reset-all" onClick={() => st.clearEdits()}>Reset all</Button>
      </div>
      <p className="m-0 text-[11.5px] text-faint">Click a letter to edit it. Shift- or Ctrl-click to pick several.</p>

      {picked.length > 0 && (
        <div className="flex flex-col gap-0.5 rounded-lg border border-line bg-page/60 px-2.5 py-1.5" data-testid="name-letter-editor">
          <p className="m-0 text-[12.5px] font-bold">{picked.length === 1 ? `Letter “${slots.find((x) => x.index === picked[0])?.ch ?? ''}”` : `${picked.length} letters`}</p>
          {num('Height', first?.height ?? s.height, 0.4, 100, (v) => st.editLetters({ height: v }), 'mm', 'name-letter-height')}
          <FieldRow label="Colour"><ColorInput label="Letter colour" value={first?.color ?? s.color} onChange={(v) => st.editLetters({ color: v })} /></FieldRow>
          {num('Size', Math.round((first?.scale ?? 1) * 100), 20, 300, (v) => st.editLetters({ scale: v / 100 }), '%')}
          {num('Move up / down', first?.dy ?? 0, -50, 50, (v) => st.editLetters({ dy: v }))}
          <Button variant="ghost" onClick={() => st.clearEdits(picked)}>Reset these letters</Button>
        </div>
      )}
      <div className="grid grid-cols-3 gap-1.5">
        <Button data-testid="name-stair" onClick={() => preset((k, n) => 0.6 + (0.9 * k) / Math.max(1, n - 1))}>Stairs</Button>
        <Button data-testid="name-wave" onClick={() => preset((k) => 1 + 0.45 * Math.sin(k * 1.1))}>Wave</Button>
        <Button data-testid="name-alt" onClick={() => preset((k) => (k % 2 ? 0.6 : 1.5))}>Alternate</Button>
      </div>

      <h4 className="m-0 mt-1 text-[12px] font-bold uppercase tracking-wider text-muted">Standing</h4>
      <FieldRow label="Stand upright" hint="Like a desk sign: the text faces front, the bottom is flat and rests on the table"><SwitchInput label="Stand upright" checked={!!s.stand} onChange={(v) => st.set({ stand: v })} /></FieldRow>
      {s.stand && num('Flat foot', s.foot ?? 3, 0, 20, (v) => st.set({ foot: v }), 'mm', 'name-foot')}
      {s.stand && <p className="m-0 text-[11.5px] text-faint">The foot is a bar along the bottom that joins the letters. Set it to 0 to stand on the letters themselves.</p>}

      <h4 className="m-0 mt-1 text-[12px] font-bold uppercase tracking-wider text-muted">Base</h4>
      <FieldRow label="Style">
        <select aria-label="Base style" data-testid="name-base" value={s.base} onChange={(e) => st.set({ base: e.target.value as BaseKind })} className={sel}>
          <option value="plate">Rounded plate</option>
          <option value="pill">Pill / capsule</option>
          <option value="contour">Outline (follows letters)</option>
          <option value="none">Letters only</option>
        </select>
      </FieldRow>
      {s.base !== 'none' && (
        <>
          {num('Base thickness', s.thickness, 0.4, 20, (v) => st.set({ thickness: v }))}
          {num('Margin around text', s.padding, 0, 30, (v) => st.set({ padding: v }))}
          {s.base === 'plate' && num('Corner radius', s.radius, 0, 30, (v) => st.set({ radius: v }))}
          {s.base === 'contour' && <FieldRow label="Join letters" hint="A bar through the middle keeps it one piece"><SwitchInput label="Join letters" checked={s.join} onChange={(v) => st.set({ join: v })} /></FieldRow>}
          <FieldRow label="Base colour"><ColorInput label="Base colour" value={s.baseColor} onChange={(v) => st.set({ baseColor: v })} /></FieldRow>
          <FieldRow label="Key-ring loop">
            <select aria-label="Key-ring loop" data-testid="name-ring" value={s.ring} onChange={(e) => st.set({ ring: e.target.value as RingKind })} className={sel}>
              <option value="none">None</option><option value="left">Left</option><option value="right">Right</option><option value="top">Top</option>
            </select>
          </FieldRow>
          {s.ring !== 'none' && (<>{num('Hole diameter', s.holeDiameter, 1.5, 20, (v) => st.set({ holeDiameter: v }))}{num('Loop wall', s.wall, 0.8, 8, (v) => st.set({ wall: v }))}</>)}
        </>
      )}
      {s.base === 'none' && <p className="m-0 text-[11.5px] text-faint">Without a base the letters are separate pieces.</p>}

      {st.warn && <div className="rounded border-l-[3px] border-warn bg-warn/10 px-2 py-1 text-[12px]" role="status">{st.warn}</div>}
      {st.error && <div className="rounded border-l-[3px] border-err bg-err/10 px-2 py-1 text-[12px]" role="alert" data-testid="name-error">{st.error}</div>}
      <div className="grid grid-cols-1 gap-1.5">
        <Button variant="primary" data-testid="name-add" disabled={st.busy} onClick={() => void add()}>
          {st.busy ? 'Building…' : boundId ? 'Add another copy' : 'Create name'}
        </Button>
        {boundId && <p className="m-0 text-[11.5px] text-muted" data-testid="name-live">Editing the selected name live. Select something else to stop.</p>}
      </div>
    </div>
  );
}

function lum(hex: string) {
  const v = parseInt(hex.slice(1), 16);
  return (0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255;
}
