// Graph editor: the animation curves of the active object, with keys, handles, easing and curve modifiers.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { Ico } from '../../ui/Ico';
import { NumberInput } from '../../ui/primitives';
import { animatedDoc, CHANNEL_LABEL, setFrame } from '../anim';
import { curveValue, fcurveValue, handlesOf } from '../fcurve';
import { sid, timelineOf, useStudio, withObject } from '../store';
import type { FModifier } from '../ext/types';
import type { Keyframe, StudioObject } from '../types';

export const useAnimUI = create<{ graph: boolean; nla: boolean }>()(() => ({ graph: false, nla: false }));

const DEG = 180 / Math.PI;
const COLORS = ['#ff6b7a', '#7fd36b', '#6ba8ff', '#f2c14e', '#c58bff', '#5fd3e6', '#ff9a5c', '#b8c0cc'];
const isAngle = (ch: string) => ch.startsWith('rotation.') || /^pose\..+\.rot\.\d$/.test(ch);
export const channelName = (o: StudioObject, ch: string) => {
  if (ch.startsWith('key.')) return `Shape key ${o.shapeKeys?.keys.find((k) => k.id === ch.slice(4))?.name ?? ''}`;
  if (ch.startsWith('pose.')) { const [, b, p, i] = ch.split('.'); return `${o.armature?.bones.find((x) => x.id === b)?.name ?? b} ${p} ${'XYZ'[Number(i)]}`; }
  return CHANNEL_LABEL[ch] ?? ch;
};

const live = (doc: ReturnType<typeof useStudio.getState>['doc']) => useStudio.setState({ doc: animatedDoc(doc, timelineOf(doc).frame) });
/** Replaces one channel's keys (one undo step, or live while dragging). */
export function setKeys(id: string, ch: string, keys: Keyframe[], label = 'Edit curve', undoable = true) {
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === id);
  if (!o) return;
  // two keys can not share a frame: the one that was moved there wins
  const seen = new Map<number, Keyframe>();
  for (const k of keys) { const at = seen.get(k.frame); if (!at || k.sel) seen.set(k.frame, k); }
  const clean = [...seen.values()].sort((a, b) => a.frame - b.frame);
  const anim = { ...o.anim };
  if (clean.length) anim[ch] = clean; else delete anim[ch];
  const doc = withObject(s.doc, id, { anim });
  if (undoable) { s.commit(label, { doc: animatedDoc(doc, timelineOf(doc).frame) }); } else live(doc);
}
export function setFmods(id: string, ch: string, mods: FModifier[]) {
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === id);
  if (!o) return;
  const fmods = { ...o.fmods };
  if (mods.length) fmods[ch] = mods; else delete fmods[ch];
  const doc = withObject(s.doc, id, { fmods });
  s.commit('Curve modifier', { doc: animatedDoc(doc, timelineOf(doc).frame) });
}

/** Key with another handle type (keeps the present shape where it can). */
export function withHandles(keys: Keyframe[], i: number, type: NonNullable<Keyframe['handle']>): Keyframe {
  const k = keys[i]!;
  const { hl: _l, hr: _r, ...bare } = k;
  if (type === 'auto' || type === 'autoClamped') return { ...bare, handle: type };
  const h = handlesOf(keys, i);
  if (type === 'vector') {
    const p = keys[i - 1], q = keys[i + 1];
    return { ...k, handle: type, hl: p ? [k.frame + (p.frame - k.frame) / 3, k.value + (p.value - k.value) / 3] : [k.frame - 4, k.value], hr: q ? [k.frame + (q.frame - k.frame) / 3, k.value + (q.value - k.value) / 3] : [k.frame + 4, k.value] };
  }
  if (type === 'aligned') {
    const len = Math.max(0.1, k.frame - h.l[0]), sl = (h.r[1] - k.value) / Math.max(1e-6, h.r[0] - k.frame);
    return { ...k, handle: type, hl: [k.frame - len, k.value - sl * len], hr: h.r };
  }
  return { ...k, handle: type, hl: h.l, hr: h.r };
}

const MODS: Record<FModifier['type'], { label: string; def: Partial<FModifier> }> = {
  cycles: { label: 'Cycles', def: { before: 'repeat', after: 'repeat' } },
  noise: { label: 'Noise', def: { scale: 10, strength: 1, phase: 0, depth: 0 } },
  stepped: { label: 'Stepped', def: { step: 2, offset: 0 } },
  limits: { label: 'Limits', def: { useMin: false, useMax: false, min: 0, max: 0 } },
  generator: { label: 'Formula (a + b·frame)', def: { coefficients: [0, 0], additive: true } },
};

const cx = (...p: Array<string | false | undefined>) => p.filter(Boolean).join(' ');
const sel = 'rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px] disabled:opacity-40';
const N = ({ label, v, on, min = -1e6, max = 1e6 }: { label: string; v: number; on: (v: number) => void; min?: number; max?: number }) => (
  <label className="flex items-center justify-between gap-1 text-[11.5px] text-muted">{label}<span className="w-[68px]"><NumberInput compact value={v} min={min} max={max} label={label} onCommit={on} /></span></label>
);
const Btn = ({ children, onClick, title, testid, on }: { children: ReactNode; onClick: () => void; title?: string; testid?: string; on?: boolean }) => <button type="button" title={title} data-testid={testid} onClick={onClick} className={cx('rounded border px-1.5 py-0.5 text-[11.5px] font-bold', on ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink')}>{children}</button>;

export function GraphEditor() {
  const o = useStudio((s) => s.doc.objects.find((x) => x.id === s.active));
  const doc = useStudio((s) => s.doc);
  const tl = timelineOf(doc);
  const [ch, setCh] = useState('');
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [picked, setPicked] = useState<number[]>([]);
  const [v, setV] = useState({ f0: 0, f1: 120, v0: -10, v1: 10 });
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600, h: 220 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: Math.max(50, el.clientWidth), h: Math.max(50, el.clientHeight) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const chans = useMemo(() => Object.entries(o?.anim ?? {}).filter(([, k]) => k.length).map(([c]) => c), [o?.anim]);
  const cur = chans.includes(ch) ? ch : chans[0] ?? '';
  const keys = o?.anim?.[cur] ?? [];
  const mods = o?.fmods?.[cur] ?? [];
  const unit = (c: string) => (isAngle(c) ? DEG : 1);
  const X = (f: number) => ((f - v.f0) / (v.f1 - v.f0)) * size.w;
  const Y = (y: number) => size.h - ((y - v.v0) / (v.v1 - v.v0)) * size.h;
  const fit = (list = chans.filter((c) => !hidden[c])) => {
    if (!o) return;
    let f0 = Infinity, f1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const c of list) for (const k of o.anim![c]!) { f0 = Math.min(f0, k.frame); f1 = Math.max(f1, k.frame); }
    if (!Number.isFinite(f0)) return;
    if (f1 - f0 < 2) { f0 -= 10; f1 += 10; }
    for (const c of list) for (let i = 0; i <= 100; i++) { const y = fcurveValue(o.anim![c]!, o.fmods?.[c], f0 + ((f1 - f0) * i) / 100) * unit(c); v0 = Math.min(v0, y); v1 = Math.max(v1, y); }
    const pf = (f1 - f0) * 0.08, pv = Math.max(0.5, (v1 - v0) * 0.15);
    setV({ f0: f0 - pf, f1: f1 + pf, v0: v0 - pv, v1: v1 + pv });
  };
  useEffect(() => { setPicked([]); fit(); }, [o?.id, chans.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setPicked([]), [cur]);
  const put = (next: Keyframe[], label?: string, undo = true) => o && setKeys(o.id, cur, next, label, undo);
  const pickedKeys = () => keys.map((k, i) => ({ k, i })).filter(({ k }) => picked.includes(k.frame));
  const change = (fn: (k: Keyframe, i: number) => Keyframe, label: string) => put(keys.map((k, i) => (!picked.length || picked.includes(k.frame) ? fn(k, i) : k)), label);
  const del = () => { if (picked.length) { put(keys.filter((k) => !picked.includes(k.frame)), 'Delete keys'); setPicked([]); } };
  const local = (e: { clientX: number; clientY: number }) => { const r = box.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const toF = (x: number) => v.f0 + (x / size.w) * (v.f1 - v.f0);
  const toV = (y: number) => v.v0 + ((size.h - y) / size.h) * (v.v1 - v.v0);
  /** Runs a drag as one undo step. */
  const drag = (e: React.PointerEvent, move: (dx: number, dy: number, ev: PointerEvent) => void, commit: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    const a = local(e);
    const el = box.current!;
    const before = useStudio.getState().doc;
    let moved = false;
    const mv = (ev: PointerEvent) => { const b = local(ev); if (!moved && Math.hypot(b.x - a.x, b.y - a.y) < 3) return; moved = true; move(b.x - a.x, b.y - a.y, ev); };
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      if (commit && moved) { const doc = useStudio.getState().doc; useStudio.setState({ doc: before }); useStudio.getState().commit('Move keys', { doc }); }
    };
    void el;
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const dragKey = (e: React.PointerEvent, c: string, frame: number) => {
    if (e.button !== 0 || !o) return;
    if (c !== cur) { setCh(c); setPicked([frame]); return e.stopPropagation(); }
    const set = e.shiftKey ? (picked.includes(frame) ? picked.filter((f) => f !== frame) : [...picked, frame]) : picked.includes(frame) ? picked : [frame];
    setPicked(set);
    const k0 = keys, id = o.id, u = unit(c);
    drag(e, (dx, dy, ev) => {
      const df = Math.round((dx / size.w) * (v.f1 - v.f0)), dv = ev.ctrlKey ? 0 : ((-dy / size.h) * (v.v1 - v.v0)) / u;
      const moved = k0.map((k) => (set.includes(k.frame) ? { ...k, frame: k.frame + df, value: k.value + dv, ...(k.hl ? { hl: [k.hl[0] + df, k.hl[1] + dv] as [number, number] } : {}), ...(k.hr ? { hr: [k.hr[0] + df, k.hr[1] + dv] as [number, number] } : {}), sel: true } : k));
      setKeys(id, c, moved.map(({ sel: s, ...k }) => ({ ...k, ...(s ? { sel: true } : {}) })), 'Move keys', false);
      setPicked(set.map((f) => f + df));
    }, true);
  };
  const dragHandle = (e: React.PointerEvent, i: number, side: 'hl' | 'hr') => {
    if (!o) return;
    const base = keys.map((k, j) => (j === i && !(k.hl && k.hr) ? withHandles(keys, i, 'aligned') : k));
    const k = base[i]!, id = o.id, h0 = k[side]!;
    drag(e, (dx, dy) => {
      const f = h0[0] + (dx / size.w) * (v.f1 - v.f0), y = h0[1] + ((-dy / size.h) * (v.v1 - v.v0)) / unit(cur);
      const h: [number, number] = [side === 'hl' ? Math.min(k.frame - 0.01, f) : Math.max(k.frame + 0.01, f), y];
      let n: Keyframe = { ...k, [side]: h, handle: k.handle === 'free' ? 'free' : 'aligned' };
      if (n.handle === 'aligned') { const other = side === 'hl' ? 'hr' : 'hl', o2 = k[other]!, s = (h[1] - k.value) / (h[0] - k.frame); n = { ...n, [other]: [o2[0], k.value + s * (o2[0] - k.frame)] }; }
      setKeys(id, cur, base.map((x, j) => (j === i ? n : x)), 'Move handle', false);
    }, true);
  };
  const background = (e: React.PointerEvent) => {
    if (e.button === 0 && e.ctrlKey && o && cur) {
      const p = local(e);
      const f = Math.round(toF(p.x));
      put([...keys.filter((k) => k.frame !== f), { frame: f, value: toV(p.y) / unit(cur), interp: 'bezier' }], 'Add key');
      return setPicked([f]);
    }
    const s = { ...v };
    let moved = false;
    drag(e, (dx, dy) => { moved = true; const df = (-dx / size.w) * (s.f1 - s.f0), dv = (dy / size.h) * (s.v1 - s.v0); setV({ f0: s.f0 + df, f1: s.f1 + df, v0: s.v0 + dv, v1: s.v1 + dv }); }, false);
    const end = () => { window.removeEventListener('pointerup', end); if (!moved) setPicked([]); };
    window.addEventListener('pointerup', end);
  };
  const wheel = (e: React.WheelEvent) => {
    const p = local(e), k = e.deltaY > 0 ? 1.15 : 1 / 1.15, f = toF(p.x), y = toV(p.y);
    const only = e.shiftKey ? 'v' : e.ctrlKey ? 'f' : '';
    const kf = only === 'v' ? 1 : k, kv = only === 'f' ? 1 : k;
    if ((v.f1 - v.f0) * kf < 1 || (v.f1 - v.f0) * kf > 1e6 || (v.v1 - v.v0) * kv < 1e-4 || (v.v1 - v.v0) * kv > 1e8) return;
    setV({ f0: f - (f - v.f0) * kf, f1: f + (v.f1 - f) * kf, v0: y - (y - v.v0) * kv, v1: y + (v.v1 - y) * kv });
  };
  const step = (range: number, n: number) => { const raw = range / n, p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 5, 10].map((x) => x * p).find((x) => x >= raw)!; };
  const sf = Math.max(1, step(v.f1 - v.f0, 10)), sv = step(v.v1 - v.v0, 6);
  const grid: ReactNode[] = [];
  for (let f = Math.ceil(v.f0 / sf) * sf; f <= v.f1; f += sf) grid.push(<g key={`f${f}`}><line x1={X(f)} x2={X(f)} y1={0} y2={size.h} stroke="#ffffff14" /><text x={X(f) + 2} y={size.h - 3} fontSize={9.5} fill="#8f8a9c">{Math.round(f)}</text></g>);
  for (let y = Math.ceil(v.v0 / sv) * sv; y <= v.v1 + 1e-9; y += sv) grid.push(<g key={`v${y.toFixed(6)}`}><line x1={0} x2={size.w} y1={Y(y)} y2={Y(y)} stroke={Math.abs(y) < sv / 1e3 ? '#ffffff40' : '#ffffff14'} /><text x={2} y={Y(y) - 2} fontSize={9.5} fill="#8f8a9c">{Number(y.toPrecision(5))}</text></g>);
  const path = (c: string, plain = false) => {
    const pts: string[] = [];
    const k = o!.anim![c]!, u = unit(c);
    for (let x = 0; x <= size.w; x += 2) { const y = Y((plain ? curveValue(k, toF(x)) : fcurveValue(k, o!.fmods?.[c], toF(x))) * u); pts.push(`${x ? 'L' : 'M'}${x} ${Math.max(-1e5, Math.min(1e5, y)).toFixed(1)}`); }
    return pts.join('');
  };
  const pk = pickedKeys();
  const first = pk[0]?.k ?? keys[0];
  const setMod = (i: number, p: Partial<FModifier>) => o && setFmods(o.id, cur, mods.map((m, j) => (j === i ? { ...m, ...p } : m)));
  return (
    <section className="flex h-[300px] shrink-0 flex-col border-t border-line bg-surface" data-testid="graph-editor" tabIndex={0} aria-label="Graph editor" onKeyDown={(e) => { if ((e.target as HTMLElement).tagName === 'INPUT') return; if (e.key === 'Delete' || e.key === 'x') { e.preventDefault(); del(); } if (e.key === 'Home') fit(); }}>
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-2 py-1">
        <b className="mr-1 text-[12px]">Graph editor</b>
        <select className={sel} data-testid="graph-interp" aria-label="Interpolation" disabled={!cur} value={first?.interp ?? 'bezier'} onChange={(e) => change((k) => ({ ...k, interp: e.target.value as Keyframe['interp'] }), 'Interpolation')}>
          {(['bezier', 'linear', 'constant', 'sine', 'quad', 'cubic', 'quart', 'quint', 'expo', 'circ', 'back', 'bounce', 'elastic'] as const).map((x) => <option key={x} value={x}>{x[0]!.toUpperCase() + x.slice(1)}</option>)}
        </select>
        <select className={sel} data-testid="graph-ease" aria-label="Easing" disabled={!cur || !first || ['bezier', 'linear', 'constant'].includes(first.interp)} value={first?.easing ?? 'auto'} onChange={(e) => change((k) => ({ ...k, easing: e.target.value as Keyframe['easing'] }), 'Easing')}>
          <option value="auto">Easing: automatic</option><option value="in">Ease in</option><option value="out">Ease out</option><option value="inout">Ease in and out</option>
        </select>
        <select className={sel} data-testid="graph-handle" aria-label="Handles" disabled={!cur || first?.interp !== 'bezier'} value={first?.handle ?? (first?.hl || first?.hr ? 'free' : 'auto')} onChange={(e) => change((_, i) => withHandles(keys, i, e.target.value as 'auto'), 'Handles')}>
          <option value="auto">Handles: automatic</option><option value="vector">Straight</option><option value="aligned">Aligned</option><option value="free">Free</option>
        </select>
        <Btn testid="graph-fit" title="Show all curves (Home)" onClick={() => fit()}>Show all</Btn>
        <Btn title="Delete the picked keys (X)" onClick={del}>Delete</Btn>
        {pk.length === 1 && <><span className="w-[62px]"><NumberInput compact integer label="Key frame" value={pk[0]!.k.frame} min={-1e5} max={1e5} onCommit={(f) => { const d = f - pk[0]!.k.frame; put(keys.map((k, i) => (i === pk[0]!.i ? { ...k, frame: f, ...(k.hl ? { hl: [k.hl[0] + d, k.hl[1]] as [number, number] } : {}), ...(k.hr ? { hr: [k.hr[0] + d, k.hr[1]] as [number, number] } : {}), sel: true } : k)), 'Move key'); setPicked([f]); }} /></span><span className="w-[74px]"><NumberInput compact label="Key value" value={pk[0]!.k.value * unit(cur)} min={-1e7} max={1e7} onCommit={(y) => { const d = y / unit(cur) - pk[0]!.k.value; put(keys.map((k, i) => (i === pk[0]!.i ? { ...k, value: k.value + d, ...(k.hl ? { hl: [k.hl[0], k.hl[1] + d] as [number, number] } : {}), ...(k.hr ? { hr: [k.hr[0], k.hr[1] + d] as [number, number] } : {}) } : k)), 'Key value'); }} /></span></>}
        <span className="ml-1 truncate text-[11px] text-faint">Drag keys and handles · Ctrl+click adds a key · wheel zooms</span>
        <div className="flex-1" />
        <button type="button" aria-label="Close the graph editor" className="text-muted hover:text-ink" onClick={() => useAnimUI.setState({ graph: false })}><Ico name="close" size={14} /></button>
      </div>
      <div className="flex min-h-0 flex-1">
        <ul className="m-0 w-[170px] shrink-0 list-none overflow-y-auto border-r border-line p-1" data-testid="graph-channels">
          {!chans.length && <li className="p-1 text-[12px] text-muted">{o ? `${o.name} has no keys. Press I to add some.` : 'Select an object.'}</li>}
          {chans.map((c, i) => (
            <li key={c} className={cx('flex items-center gap-1 rounded px-1', c === cur && 'bg-accent/30')}>
              <input type="checkbox" aria-label={`Show ${channelName(o!, c)}`} checked={!hidden[c]} onChange={(e) => setHidden({ ...hidden, [c]: !e.target.checked })} />
              <button type="button" onClick={() => setCh(c)} className="min-w-0 flex-1 truncate py-0.5 text-left text-[12px]" style={{ color: COLORS[i % COLORS.length] }}>{channelName(o!, c)}{o!.fmods?.[c]?.length ? ' ƒ' : ''}</button>
            </li>
          ))}
        </ul>
        <div ref={box} className="relative min-w-0 flex-1 overflow-hidden bg-page" onWheel={wheel}>
          <svg width={size.w} height={size.h} className="absolute inset-0 select-none" data-testid="graph-svg" onPointerDown={background}>
            {grid}
            <line x1={X(tl.frame)} x2={X(tl.frame)} y1={0} y2={size.h} stroke="var(--color-accent-hi)" strokeWidth={2} />
            <rect x={0} y={0} width={size.w} height={12} fill="#ffffff0c" style={{ cursor: 'ew-resize' }} onPointerDown={(e) => { const go = (x: number) => setFrame(Math.round(toF(x))); go(local(e).x); const x0 = local(e).x; drag(e, (dx) => go(x0 + dx), false); }} />
            {o && chans.filter((c) => !hidden[c]).map((c) => {
              const col = COLORS[chans.indexOf(c) % COLORS.length], u = unit(c), list = o.anim![c]!;
              return (
                <g key={c} opacity={c === cur ? 1 : 0.4}>
                  {!!o.fmods?.[c]?.length && c === cur && <path d={path(c, true)} fill="none" stroke={col} strokeDasharray="3 4" opacity={0.5} />}
                  <path d={path(c)} fill="none" stroke={col} strokeWidth={c === cur ? 1.8 : 1.1} />
                  {c === cur && list.map((k, i) => {
                    if (!picked.includes(k.frame)) return null;
                    const h = handlesOf(list, i);
                    const left = list[i - 1]?.interp === 'bezier', right = k.interp === 'bezier' && i < list.length - 1;
                    return <g key={`h${k.frame}`}>{([['hl', h.l, left], ['hr', h.r, right]] as const).map(([side, p, on]) => on && <g key={side}><line x1={X(k.frame)} y1={Y(k.value * u)} x2={X(p[0])} y2={Y(p[1] * u)} stroke="#ffd27a" /><circle data-testid={`graph-${side}`} cx={X(p[0])} cy={Y(p[1] * u)} r={4.5} fill="#1b1522" stroke="#ffd27a" style={{ cursor: 'move' }} onPointerDown={(e) => dragHandle(e, i, side)} /></g>)}</g>;
                  })}
                  {list.map((k) => <rect key={k.frame} data-testid={c === cur ? 'graph-key' : undefined} x={X(k.frame) - 4.5} y={Y(k.value * u) - 4.5} width={9} height={9} transform={`rotate(45 ${X(k.frame)} ${Y(k.value * u)})`} fill={c === cur && picked.includes(k.frame) ? '#ffd27a' : col} stroke="#000a" style={{ cursor: 'move' }} onPointerDown={(e) => dragKey(e, c, k.frame)} />)}
                </g>
              );
            })}
          </svg>
        </div>
        <div className="flex w-[190px] shrink-0 flex-col gap-1.5 overflow-y-auto border-l border-line p-1.5" data-testid="graph-mods">
          <select className={sel} aria-label="Add curve modifier" data-testid="graph-add-mod" disabled={!cur} value="" onChange={(e) => { const t = e.target.value as FModifier['type']; if (o && MODS[t]) setFmods(o.id, cur, t === 'stepped' || t === 'cycles' ? [{ id: sid('fm'), type: t, ...MODS[t].def }, ...mods] : [...mods, { id: sid('fm'), type: t, ...MODS[t].def }]); }}>
            <option value="">+ Curve modifier</option>
            {(Object.keys(MODS) as Array<FModifier['type']>).map((t) => <option key={t} value={t}>{MODS[t].label}</option>)}
          </select>
          {mods.map((m, i) => (
            <div key={m.id} className="flex flex-col gap-0.5 rounded border border-line p-1">
              <div className="flex items-center justify-between text-[12px] font-bold">
                <label className="flex items-center gap-1"><input type="checkbox" checked={!m.mute} onChange={(e) => setMod(i, { mute: !e.target.checked })} />{MODS[m.type].label}</label>
                <button type="button" aria-label="Remove modifier" className="text-muted hover:text-err" onClick={() => o && setFmods(o.id, cur, mods.filter((x) => x !== m))}><Ico name="close" size={12} /></button>
              </div>
              {m.type === 'cycles' && (['before', 'after'] as const).map((k) => <label key={k} className="flex items-center justify-between text-[11.5px] text-muted">{k === 'before' ? 'Before' : 'After'}<select className={sel} value={m[k] ?? 'repeat'} onChange={(e) => setMod(i, { [k]: e.target.value })}><option value="none">No</option><option value="repeat">Repeat</option><option value="offset">Repeat and add</option><option value="mirror">Mirror</option></select></label>)}
              {m.type === 'noise' && <><N label="Strength" v={(m.strength ?? 1) * unit(cur)} on={(x) => setMod(i, { strength: x / unit(cur) })} /><N label="Scale (frames)" v={m.scale ?? 10} min={0.01} on={(x) => setMod(i, { scale: x })} /><N label="Seed" v={m.phase ?? 0} on={(x) => setMod(i, { phase: x })} /><N label="Detail" v={m.depth ?? 0} min={0} max={6} on={(x) => setMod(i, { depth: x })} /></>}
              {m.type === 'stepped' && <><N label="Hold (frames)" v={m.step ?? 2} min={0.01} on={(x) => setMod(i, { step: x })} /><N label="Offset" v={m.offset ?? 0} on={(x) => setMod(i, { offset: x })} /></>}
              {m.type === 'limits' && (['Min', 'Max'] as const).map((k) => <div key={k} className="flex items-center gap-1"><input type="checkbox" aria-label={`Use ${k}`} checked={!!m[`use${k}`]} onChange={(e) => setMod(i, { [`use${k}`]: e.target.checked })} /><div className="flex-1"><N label={k} v={(m[k.toLowerCase() as 'min'] ?? 0) * unit(cur)} on={(x) => setMod(i, { [k.toLowerCase()]: x / unit(cur) })} /></div></div>)}
              {m.type === 'generator' && <><N label="Start (a)" v={(m.coefficients?.[0] ?? 0) * unit(cur)} on={(x) => setMod(i, { coefficients: [x / unit(cur), m.coefficients?.[1] ?? 0] })} /><N label="Per frame (b)" v={(m.coefficients?.[1] ?? 0) * unit(cur)} on={(x) => setMod(i, { coefficients: [m.coefficients?.[0] ?? 0, x / unit(cur)] })} /><label className="flex items-center gap-1 text-[11.5px] text-muted"><input type="checkbox" checked={!!m.additive} onChange={(e) => setMod(i, { additive: e.target.checked })} />Add to the keys</label></>}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
