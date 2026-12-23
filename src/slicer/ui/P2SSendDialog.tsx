// "Send print job" for the Bambu Lab P2S, laid out like Bambu Studio's dialog: plate picture, job name,
// time and weight; the printer card (refresh, build plate); one chip per filament the file uses, each mapped
// to an AMS tray; Timelapse, Auto Bed Leveling and Flow Dynamics Calibration; Send.
// It goes through this app's own P2S connection (/bambu-phone/check, /plate, /print): the file is checked
// first, the build plate must be confirmed clear, and only then is it uploaded and started.
import { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CloseIcon } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { useSlicerStore } from '../store';
import { useSliceDialogs } from './dialogs';
import { buildGcode3mf, deductSpools } from '../exportGcode';
import { thumbnailSource } from '../slice';

interface Tray { slot: number; unit: number; tray: number; type: string; name: string; color: string; remain?: number | null }
interface Status {
  ok?: boolean; configured?: boolean; connected?: boolean; problem?: string; name?: string; printer?: string;
  state?: string; gcodeState?: string; nozzleDiameter?: number | null; ams?: Tray[];
  external?: { type: string; color: string } | null; plate?: { state?: string };
}
type Tri = 'auto' | 'on' | 'off';

const BUSY = new Set(['RUNNING', 'PREPARE', 'PAUSE', 'SLICING']);
const POST_H = { 'X-W50': '1' };

function fmtTime(s: number) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.round(s % 60);
  return h ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m${String(sec).padStart(2, '0')}s`;
}
const rgb = (hex: string) => {
  const h = hex.replace('#', '').padEnd(6, '0');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) || 0);
};
const dist = (a: string, b: string) => rgb(a).reduce((t, v, i) => t + (v - rgb(b)[i]!) ** 2, 0);
const trayLabel = (t: Tray) => `${String.fromCharCode(64 + t.unit)}${t.tray}`;
const darkText = (hex: string) => { const [r, g, b] = rgb(hex); return r! * 0.299 + g! * 0.587 + b! * 0.114 > 150; };

/** The AMS tray that best fits a filament: same type and nearest colour, else nearest colour. */
function bestTray(trays: Tray[], type: string, color: string, taken: Set<number>): number {
  const pool = trays.filter((t) => t.type);
  const sameType = pool.filter((t) => t.type.toUpperCase() === type.toUpperCase());
  const pick = (list: Tray[]) => [...list].sort((a, b) => Number(taken.has(a.slot)) - Number(taken.has(b.slot)) || dist(a.color, color) - dist(b.color, color))[0];
  return (pick(sameType) ?? pick(pool))?.slot ?? -1;
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-0.5 rounded-[4px] bg-[#3e3e44] p-[3px]">
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`min-w-[46px] cursor-pointer rounded-[3px] border-0 px-2.5 py-[3px] text-[12.5px] ${value === v ? 'bg-[#2d2d31] text-[#00ae42] shadow-[inset_0_0_0_1px_#00ae42]' : 'bg-transparent text-[#c8c8cc] hover:text-white'}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function P2SSendDialog() {
  const r = useSlicerStore((s) => s.result);
  const plate = useSlicerStore((s) => s.plate);
  const close = useSliceDialogs((s) => s.close);
  const open = useSliceDialogs((s) => s.open);
  const [st, setSt] = useState<Status | null>(null);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState(r?.fileName ?? 'print');
  const [editName, setEditName] = useState(false);
  const [map, setMap] = useState<Record<number, number>>({});
  const [timelapse, setTimelapse] = useState<'on' | 'off'>('off');
  const [leveling, setLeveling] = useState<Tri>('auto');
  const [flow, setFlow] = useState<Tri>('auto');
  const [phase, setPhase] = useState<'idle' | 'checking' | 'plate' | 'sending' | 'done'>('idle');
  const [msgs, setMsgs] = useState<{ errors: string[]; warnings: string[] }>({ errors: [], warnings: [] });
  const [pending, setPending] = useState<{ blob: Blob; token: string; file: string } | null>(null);
  const thumb = useMemo(() => thumbnailSource.capture?.(256, 256) ?? null, []);

  const used = useMemo(() => {
    if (!r) return [];
    const p = r.parsed;
    return r.slots.map((s, i) => {
      const mat = r.materials.find((m) => m.id === s.material);
      const mm = p.filament[i] ?? 0;
      const d = Number(r.stack.get(i, 'material_diameter')) || 1.75;
      return { i, mm, type: mat?.type ?? 'PLA', color: s.color, grams: (mm * Math.PI * (d / 2) ** 2 * (mat?.density ?? 1.24)) / 1000 };
    }).filter((f) => f.mm > 0);
  }, [r]);
  const grams = used.reduce((a, f) => a + f.grams, 0);
  const trays = (st?.ams ?? []).filter((t) => t.type);

  const refresh = async () => {
    setLoading(true);
    try {
      const res = await fetch('/bambu-phone/status', { cache: 'no-store' });
      setSt((await res.json()) as Status);
    } catch {
      setSt({ ok: false, problem: 'Could not reach the P2S connection of this app.' });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void refresh(); }, []);
  // First time the trays are known: pick the best tray for each filament (like Bambu Studio's auto mapping).
  useEffect(() => {
    if (!trays.length || Object.keys(map).length) return;
    const taken = new Set<number>();
    const m: Record<number, number> = {};
    for (const f of used) {
      const slot = bestTray(trays, f.type, f.color, taken);
      m[f.i] = slot;
      taken.add(slot);
    }
    setMap(m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st]);

  if (!r) return null;
  const busy = !!st?.gcodeState && BUSY.has(st.gcodeState);
  const notReady = !st?.ok || !st.connected;
  const mappingOk = used.every((f) => (map[f.i] ?? -1) >= 0);
  const typeMismatch = used.filter((f) => {
    const t = trays.find((x) => x.slot === map[f.i]);
    return t && t.type.toUpperCase() !== f.type.toUpperCase();
  });
  const nozzleOk = !st?.nozzleDiameter || Math.abs((Number(r.stack.get(0, 'machine_nozzle_size')) || 0.4) - st.nozzleDiameter) < 0.01;
  const fileName = `${(name.trim() || 'print').replace(/[^\w.-]+/g, '_')}.gcode.3mf`;
  const mapping = () => r.slots.map((_, i) => (used.some((f) => f.i === i) ? map[i] ?? -1 : -1));

  const start = async (blob: Blob, token: string, file: string) => {
    setPhase('sending');
    const res = await fetch('/bambu-phone/print', {
      method: 'POST', body: blob,
      headers: {
        ...POST_H, 'X-File-Name': encodeURIComponent(file), 'X-Bambu-Token': token, 'X-Use-Ams': '1',
        'X-Ams-Mapping': mapping().join(','), 'X-Timelapse': timelapse === 'on' ? '1' : '0',
        'X-Bed-Leveling': leveling === 'off' ? '0' : '1', 'X-Flow-Cali': flow === 'off' ? '0' : '1',
        'X-Task-Name': encodeURIComponent(name.trim() || r.fileName),
      },
    });
    const j = (await res.json()) as { ok?: boolean; errors?: string[]; warnings?: string[] };
    if (!j.ok) {
      setMsgs({ errors: j.errors ?? ['The printer did not take the file.'], warnings: [] });
      setPhase('idle');
      return;
    }
    deductSpools(r, `sent to ${st?.name ?? 'P2S'}`);
    setMsgs({ errors: [], warnings: j.warnings ?? [] });
    setPhase('done');
  };

  const send = async () => {
    setMsgs({ errors: [], warnings: [] });
    setPhase('checking');
    try {
      const blob = await buildGcode3mf(r);
      const res = await fetch('/bambu-phone/check', { method: 'POST', body: blob, headers: { ...POST_H, 'X-File-Name': encodeURIComponent(fileName) } });
      const j = (await res.json()) as { ok?: boolean; errors?: string[]; warnings?: string[]; token?: string };
      if (!j.ok || !j.token) {
        setMsgs({ errors: j.errors?.length ? j.errors : ['The file check failed.'], warnings: j.warnings ?? [] });
        setPhase('idle');
        return;
      }
      if (st?.plate?.state !== 'clear') {
        setPending({ blob, token: j.token, file: fileName });
        setMsgs({ errors: [], warnings: (j.warnings ?? []).filter((w) => !/build plate/i.test(w)) });
        setPhase('plate');
        return;
      }
      await start(blob, j.token, fileName);
    } catch (e) {
      setMsgs({ errors: [e instanceof Error ? e.message : String(e)], warnings: [] });
      setPhase('idle');
    }
  };

  const plateClear = async () => {
    if (!pending) return;
    const res = await fetch('/bambu-phone/plate', { method: 'POST', body: JSON.stringify({ clear: true }), headers: { ...POST_H, 'Content-Type': 'application/json' } });
    const j = (await res.json()) as { ok?: boolean; errors?: string[] };
    if (!j.ok) {
      setMsgs({ errors: j.errors ?? ['Could not confirm the plate.'], warnings: [] });
      setPhase('idle');
      return;
    }
    setSt((s) => (s ? { ...s, plate: { ...s.plate, state: 'clear' } } : s));
    await start(pending.blob, pending.token, pending.file);
  };

  const working = phase === 'checking' || phase === 'sending';
  const blocker = notReady ? (st?.problem || 'The printer is not reporting yet. Click refresh.') : busy ? `The printer is ${st?.state}. Wait for it to finish.` : !mappingOk ? 'Pick an AMS slot for every filament.' : null;

  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content data-testid="p2s-send-dialog" className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-24px)] w-[min(700px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[6px] border border-line-strong bg-[#2d2d31] text-[13px] text-ink shadow-2xl outline-none">
          <div className="flex items-center justify-between px-4 py-2.5">
            <Dialog.Title className="m-0 text-[13.5px] font-semibold">Send print job</Dialog.Title>
            <Dialog.Close aria-label="Close" className="rounded-md p-1 text-muted hover:bg-white/10 hover:text-ink"><CloseIcon /></Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Send this sliced plate to the Bambu Lab P2S</Dialog.Description>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
            {/* job */}
            <div className="mt-2 flex gap-5 max-sm:flex-col">
              <div className="grid h-[200px] w-[200px] shrink-0 place-items-center rounded-[4px] bg-[repeating-conic-gradient(#3a3a3f_0%_25%,#333337_0%_50%)] bg-[length:16px_16px]">
                {thumb ? <img src={`data:image/png;base64,${thumb}`} alt="Plate preview" className="max-h-full max-w-full" /> : <span className="text-faint">No preview</span>}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  {editName ? (
                    <input autoFocus aria-label="Job name" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => setEditName(false)} onKeyDown={(e) => e.key === 'Enter' && setEditName(false)} className="w-full rounded-[3px] border border-line bg-surface-2 px-2 py-0.5 text-[15px] font-bold" />
                  ) : (
                    <>
                      <b className="truncate text-[15px]" data-testid="job-name">{name}</b>
                      <button type="button" aria-label="Rename job" title="Rename" onClick={() => setEditName(true)} className="cursor-pointer border-0 bg-transparent text-muted hover:text-ink">✎</button>
                    </>
                  )}
                </div>
                <div className="mt-1.5 flex gap-6 text-[12.5px]">
                  <span title="Print time">◔ {fmtTime(r.printTime)}</span>
                  <span title="Filament">⦿ {grams.toFixed(2)} g</span>
                </div>
                <div className="mt-6 flex items-center gap-2 text-[12px] text-muted">Printer <span className="h-px flex-1 bg-white/15" /></div>
                <div className="mt-2 flex gap-2">
                  <div className="flex flex-1 items-center gap-3 rounded-[4px] border border-white/15 px-3 py-2.5" data-testid="printer-card">
                    <span className="grid h-10 w-10 place-items-center rounded-[3px] bg-[#1d1d20] text-[18px]">🖨</span>
                    <span className="min-w-0 flex-1">
                      <b className="block truncate">{st?.name || 'P2S'}</b>
                      <span className="text-[12px] text-muted">{st?.printer || 'Bambu Lab P2S'} {st?.nozzleDiameter ? `${st.nozzleDiameter}mm` : ''}</span>
                      <span className={`block text-[11.5px] ${notReady || busy || st?.gcodeState === 'FAILED' ? 'text-warn' : 'text-[#00ae42]'}`} data-testid="printer-state">{loading ? 'Checking…' : notReady ? (st?.problem || 'Not reporting') : st?.gcodeState === 'FAILED' ? 'Ready (last print failed)' : st?.gcodeState === 'FINISH' ? 'Ready (last print finished)' : st?.state}</span>
                    </span>
                    <button type="button" aria-label="Refresh printer" title="Refresh" onClick={() => void refresh()} className={`cursor-pointer border-0 bg-transparent text-[20px] text-[#00ae42] ${loading ? 'animate-spin' : ''}`}>⟳</button>
                  </div>
                  <div className="flex w-[100px] flex-col items-center justify-center rounded-[4px] border border-white/15 p-1.5 text-center" title={`Build plate (set in the Printer section): ${plate}`}>
                    <span className="mb-1 h-6 w-6 rounded-[2px] bg-[#555]" />
                    <span className="line-clamp-2 text-[10.5px] leading-tight text-muted" data-testid="plate-type">{plate}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* filaments */}
            <div className="mt-5 flex items-center gap-2 text-[12px] text-muted">Filament <span className="h-px flex-1 bg-white/15" /></div>
            <div className="mt-2 flex flex-wrap gap-2 rounded-[4px] bg-[#38383d] p-4" data-testid="filament-map">
              {used.map((f) => {
                const t = trays.find((x) => x.slot === map[f.i]);
                return (
                  <label key={f.i} className={`flex w-[66px] flex-col overflow-hidden rounded-[4px] border-2 ${t ? (t.type.toUpperCase() === f.type.toUpperCase() ? 'border-[#00ae42]' : 'border-warn') : 'border-err'}`} title={`Filament ${f.i + 1}: ${f.type}, ${f.grams.toFixed(1)} g`}>
                    <span className="py-0.5 text-center text-[11.5px] font-semibold" style={{ background: f.color, color: darkText(f.color) ? '#111' : '#fff' }}>{f.type}</span>
                    <span className="relative flex items-center justify-center gap-1 bg-[#2b2b2f] py-1">
                      <span className="h-4 w-2.5 rounded-[2px] border border-white/40" style={{ background: t?.color ?? 'transparent' }} />
                      <b className="text-[12.5px]">{t ? trayLabel(t) : '?'}</b>
                      <span className="text-[10px]">⌄</span>
                      <select aria-label={`AMS slot for filament ${f.i + 1}`} value={map[f.i] ?? -1} onChange={(e) => setMap({ ...map, [f.i]: Number(e.target.value) })} className="absolute inset-0 cursor-pointer opacity-0">
                        <option value={-1}>Pick a slot…</option>
                        {trays.map((x) => <option key={x.slot} value={x.slot}>{trayLabel(x)} · {x.type}{x.name ? ` (${x.name})` : ''}{x.remain != null && x.remain >= 0 ? ` · ${x.remain}%` : ''}</option>)}
                      </select>
                    </span>
                  </label>
                );
              })}
              {!trays.length && <span className="text-muted">{loading ? 'Reading the AMS…' : 'No AMS trays reported. Click refresh.'}</span>}
            </div>
            {typeMismatch.length > 0 && <p className="m-0 mt-1.5 text-[12px] text-warn">Filament {typeMismatch.map((f) => f.i + 1).join(', ')}: the AMS slot holds a different material type than the file was sliced for.</p>}
            {!nozzleOk && <p className="m-0 mt-1.5 text-[12px] text-warn">The printer has a {st?.nozzleDiameter} mm nozzle, but this file was sliced for {Number(r.stack.get(0, 'machine_nozzle_size')) || 0.4} mm.</p>}

            {/* options */}
            <div className="mt-5 h-px bg-white/15" />
            <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2.5 max-sm:grid-cols-1">
              <div className="flex items-center justify-between gap-2"><span>Timelapse</span><Seg label="Timelapse" value={timelapse} onChange={setTimelapse} options={[['on', 'On'], ['off', 'Off']]} /></div>
              <div className="flex items-center justify-between gap-2"><span title="Measure the bed before printing">Auto Bed Leveling</span><Seg label="Auto Bed Leveling" value={leveling} onChange={setLeveling} options={[['auto', 'Auto'], ['on', 'On'], ['off', 'Off']]} /></div>
              <div className="flex items-center justify-between gap-2"><span title="Calibrate pressure advance for this filament before printing">Flow Dynamics Calibration</span><Seg label="Flow Dynamics Calibration" value={flow} onChange={setFlow} options={[['auto', 'Auto'], ['on', 'On'], ['off', 'Off']]} /></div>
            </div>

            {/* messages */}
            {phase === 'plate' && (
              <div className="mt-4 rounded-[4px] border border-warn/60 bg-warn/10 p-3" role="alert" data-testid="plate-confirm">
                <b>Is the build plate empty and clean?</b>
                <p className="m-0 mt-1 text-[12px] text-muted">The last print is not marked as removed. Look at the printer (or its camera) first.</p>
                <div className="mt-2 flex gap-2">
                  <Button variant="primary" className="!min-h-7 !px-3 text-xs" onClick={() => void plateClear()} data-testid="plate-clear-send">Plate is clear, send</Button>
                  <Button variant="ghost" className="!min-h-7 !px-3 text-xs" onClick={() => { setPhase('idle'); setPending(null); }}>Cancel</Button>
                </div>
              </div>
            )}
            {msgs.errors.map((e) => <p key={e} role="alert" className="m-0 mt-2 text-[12.5px] text-err">{e}</p>)}
            {msgs.warnings.map((w) => <p key={w} className="m-0 mt-1 text-[12px] text-warn">{w}</p>)}
            {phase === 'done' && <p className="m-0 mt-3 text-[13px] font-semibold text-[#00ae42]" data-testid="send-done">Sent. The P2S is starting “{name}”. Watch it in the Printers tab.</p>}

            <div className="mt-5 flex items-center justify-between gap-3">
              <button type="button" onClick={() => open('send')} className="cursor-pointer border-0 bg-transparent p-0 text-[12px] text-muted underline hover:text-ink">Other printers / upload only…</button>
              <span className="flex items-center gap-3">
                {blocker && phase !== 'done' && <span className="text-[12px] text-warn" data-testid="send-blocker">{blocker}</span>}
                {phase === 'done' ? (
                  <button type="button" onClick={close} className="min-w-[86px] cursor-pointer rounded-[4px] border-0 bg-[#00ae42] px-5 py-2 text-[14px] text-white">Close</button>
                ) : (
                  <button type="button" data-testid="p2s-send" disabled={!!blocker || working || phase === 'plate'} onClick={() => void send()} className="min-w-[86px] cursor-pointer rounded-[4px] border-0 bg-[#00ae42] px-5 py-2 text-[14px] text-white disabled:cursor-not-allowed disabled:opacity-40">
                    {phase === 'checking' ? 'Checking…' : phase === 'sending' ? 'Sending…' : 'Send'}
                  </button>
                )}
              </span>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
