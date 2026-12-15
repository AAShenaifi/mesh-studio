// Machine control: connect to a GRBL laser or CNC, jog, home, frame, run the program, camera placement.
import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Button, NumberInput } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { gcodeFor, jobCheck } from '../output';
import { useCam, machine } from '../store';
import { bounds, connect, disconnect, frameProgram, home, jog, jogA, jogCancel, OV, pause, realtime, resume, send, serialSupported, setWork, spindleOff, spindleOn, startStream, stopStream, unlock, useGrbl, zeroHere } from './grbl';
import { useMachinePanel } from './RunBar';
import { apply, homography, invert, marksProgram, shiftProgram } from './camera';

const KEY = 'mesh-studio:machine-camera';
interface CamCal { marks: Array<[number, number]>; clicks: Array<[number, number]>; h: number[] | null }
const loadCal = (): CamCal => { try { return { marks: [[10, 10], [190, 10], [190, 140], [10, 140]], clicks: [], h: null, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return { marks: [[10, 10], [190, 10], [190, 140], [10, 140]], clicks: [], h: null }; } };

function CameraBox({ program, offset, setOffset }: { program: string; offset: [number, number]; setOffset: (o: [number, number]) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [cal, setCal] = useState<CamCal>(loadCal);
  const [on, setOn] = useState(false);
  const [err, setErr] = useState('');
  const [picking, setPicking] = useState(false);
  const [size, setSize] = useState<[number, number]>([640, 480]);
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(cal)); }, [cal]);
  useEffect(() => {
    if (!on) return;
    let stream: MediaStream | null = null;
    navigator.mediaDevices?.getUserMedia({ video: { width: 1280 } }).then((s) => { stream = s; if (video.current) { video.current.srcObject = s; void video.current.play(); } }).catch((e) => { setErr(`No camera: ${e?.message ?? e}`); setOn(false); });
    return () => stream?.getTracks().forEach((t) => t.stop());
  }, [on]);
  const b = useMemo(() => bounds(program), [program]);
  // job outline in the picture
  let outline = '';
  if (cal.h && b) { try { const inv = invert(cal.h); outline = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]].map((p) => apply(inv, [p[0]! + offset[0], p[1]! + offset[1]])).map((p) => `${(p[0] / size[0]) * 100},${(p[1] / size[1]) * 100}`).join(' '); } catch { outline = ''; } }
  const click = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), p: [number, number] = [((e.clientX - r.left) / r.width) * size[0], ((e.clientY - r.top) / r.height) * size[1]];
    if (picking) {
      const clicks = [...cal.clicks, p];
      if (clicks.length === 4) { try { setCal({ ...cal, clicks, h: homography(clicks, cal.marks) }); setErr(''); } catch (x) { setErr(x instanceof Error ? x.message : String(x)); setCal({ ...cal, clicks: [] }); } setPicking(false); }
      else setCal({ ...cal, clicks });
      return;
    }
    // click: the job's lower left corner goes there
    if (cal.h && b) { const w = apply(cal.h, p); setOffset([+(w[0] - b.x0).toFixed(2), +(w[1] - b.y0).toFixed(2)]); }
  };
  return (
    <section className="flex flex-col gap-1.5" data-testid="machine-camera">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button className="!min-h-7 text-xs" onClick={() => setOn(!on)}>{on ? 'Camera off' : 'Camera on'}</Button>
        <Button className="!min-h-7 text-xs" disabled={!useGrbl.getState().connected} title="Burns four small crosses at low power" onClick={() => { try { startStream(marksProgram(cal.marks, 10, 1500, machine().laserMax), 'calibration marks'); } catch (x) { setErr(x instanceof Error ? x.message : String(x)); } }}>Burn 4 marks</Button>
        <Button className="!min-h-7 text-xs" disabled={!on} onClick={() => { setPicking(true); setCal({ ...cal, clicks: [], h: null }); }}>{picking ? `Click mark ${cal.clicks.length + 1} of 4` : 'Calibrate: click the marks'}</Button>
        {cal.h && <span className="text-[11px] text-ok">Calibrated</span>}
      </div>
      <div className="grid grid-cols-4 gap-1 text-[11px] text-muted">{cal.marks.map((m, i) => <label key={i} className="flex items-center gap-1">{i + 1}<input aria-label={`Mark ${i + 1} X`} className="w-[44px] rounded border border-line bg-surface-2 px-1" value={m[0]} onChange={(e) => setCal({ ...cal, h: null, marks: cal.marks.map((q, k) => (k === i ? [+e.target.value || 0, q[1]] : q)) })} /><input aria-label={`Mark ${i + 1} Y`} className="w-[44px] rounded border border-line bg-surface-2 px-1" value={m[1]} onChange={(e) => setCal({ ...cal, h: null, marks: cal.marks.map((q, k) => (k === i ? [q[0], +e.target.value || 0] : q)) })} /></label>)}</div>
      {on && (
        <div className="relative cursor-crosshair overflow-hidden rounded-md border border-line bg-black" onClick={click}>
          <video ref={video} muted playsInline className="block w-full" onLoadedMetadata={(e) => setSize([e.currentTarget.videoWidth || 640, e.currentTarget.videoHeight || 480])} />
          <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
            {outline && <polygon points={outline} fill="rgba(255,140,51,.15)" stroke="#ff8c33" strokeWidth={0.4} vectorEffect="non-scaling-stroke" />}
            {cal.clicks.map((p, i) => <circle key={i} cx={(p[0] / size[0]) * 100} cy={(p[1] / size[1]) * 100} r={0.8} fill="#4dd1ff" />)}
          </svg>
        </div>
      )}
      <p className="m-0 text-[11px] text-faint">{cal.h ? 'Click in the picture where the lower left corner of the job should go.' : 'Lay scrap material, burn the 4 marks, then click them in order 1–4.'}</p>
      {err && <p role="alert" className="m-0 text-[11.5px] text-err">{err}</p>}
    </section>
  );
}

export function MachineDialog({ onClose }: { onClose: () => void }) {
  const g = useGrbl();
  const results = useCam((s) => s.results);
  const [step, setStep] = useState(10);
  const [feed, setFeed] = useState(1500);
  const [baud, setBaud] = useState(115200);
  const [rpm, setRpm] = useState(10000);
  const [wcs, setWcs] = useState(1); // 1..6 -> G54..G59
  const rotary = useCam((s) => s.doc.setup.rotary.on);
  const [cmd, setCmd] = useState('');
  const [err, setErr] = useState('');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [offset, setOffset] = useState<[number, number]>([0, 0]);
  const laser = useCam((s) => s.doc.ops.some((o) => o.enabled && (o.type === 'cut2d' || o.type === 'raster')));
  const program = useMemo(() => { if (file) return file.text; try { return gcodeFor(); } catch { return ''; } }, [file, results]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (f: () => unknown) => { setErr(''); try { await f(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };
  const st = g.status, s = g.stream;
  const W = st?.wpos ?? [0, 0, 0];
  const mach = machine();
  const post = mach.post;
  // Safety gate before streaming to the machine: GRBL-only, and (for the CAM job) the same travel /
  // gouge / clamp checks the save dialog runs — never reached on the live-run path before.
  const preRunCheck = () => {
    if (post !== 'grbl') throw new Error('The machine chosen in CAM is not a GRBL machine; this panel speaks GRBL only. Pick a GRBL machine, or save G-code and run it in your own control software.');
    if (file) return; // an opened file is not the CAM job: it can't be checked against the model here
    const bad = jobCheck().filter((i) => i.level === 'error');
    if (bad.length) throw new Error(`The job has problems — open "Check and save G-code" and fix these first:\n• ${bad.map((b) => b.text).join('\n• ')}`);
  };
  useEffect(() => { useMachinePanel.setState({ open: true }); return () => useMachinePanel.setState({ open: false }); }, []);
  // While a program runs, Esc or a click outside must not hide STOP; the close button still works (the run bar takes over).
  const keepOpen = (e: Event) => { if (useGrbl.getState().stream) e.preventDefault(); };
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content aria-describedby={undefined} data-testid="machine-dialog" onEscapeKeyDown={keepOpen} onInteractOutside={keepOpen}className="fixed left-1/2 top-1/2 z-50 grid max-h-[calc(100vh-24px)] w-[min(980px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 grid-cols-[1fr_1fr] gap-3 overflow-y-auto rounded-xl border border-line bg-surface p-4 text-[12.5px] max-md:grid-cols-1">
          <div className="flex flex-col gap-2">
            <Dialog.Title className="m-0 text-base font-extrabold">Machine control (GRBL)</Dialog.Title>
            <div className="flex flex-wrap items-center gap-2">
              {g.connected ? <Button onClick={() => void disconnect()}>Disconnect</Button> : <Button variant="primary" data-testid="machine-connect" disabled={!serialSupported()} onClick={() => void run(() => connect(baud))}>Connect by USB…</Button>}
              {!g.connected && <label className="flex items-center gap-1 text-[11.5px] text-muted">Baud
                <select aria-label="Baud rate" data-testid="machine-baud" className="rounded border border-line bg-surface-2 px-1 py-0.5 font-mono" value={baud} onChange={(e) => setBaud(+e.target.value)}>
                  {[115200, 250000, 57600, 38400, 19200, 9600].map((b) => <option key={b} value={b}>{b}</option>)}
                </select></label>}
              <span data-testid="machine-state" className={/Alarm/i.test(st?.state ?? '') ? 'font-bold text-err' : 'text-muted'}>{g.connected ? `${g.port} · ${st?.state ?? 'waiting'}` : serialSupported() ? 'Not connected' : 'This window has no USB serial: open the app in Edge or Chrome.'}</span>
            </div>
            {g.version && <span className="text-[11px] text-faint">{g.version}</span>}
            {post !== 'grbl' && <p className="m-0 text-[11.5px] text-warn">The machine chosen in CAM is not a GRBL machine. This panel speaks GRBL only.</p>}
            {mach.connectWarn && <p className="m-0 rounded-md border border-warn/40 bg-warn/10 px-2 py-1 text-[11.5px] text-warn" data-testid="machine-connect-warn">{mach.connectWarn}</p>}
            <div className="grid grid-cols-3 gap-1 font-mono text-[13px]" data-testid="machine-dro">{['X', 'Y', 'Z'].map((a, i) => <div key={a} className="rounded-md border border-line bg-page px-2 py-1"><span className="text-faint">{a}</span> {W[i]!.toFixed(3)}</div>)}</div>
            <div className="grid grid-cols-[repeat(4,auto)] items-center gap-1" aria-label="Jog">
              <span />
              <Button aria-label="Y+" disabled={!g.connected || !!s} onClick={() => void run(() => jog(0, step, 0, feed))}>Y+</Button>
              <span />
              <Button aria-label="Z+" disabled={!g.connected || !!s} onClick={() => void run(() => jog(0, 0, Math.min(step, 10), feed / 3))}>Z+</Button>
              <Button aria-label="X-" disabled={!g.connected || !!s} onClick={() => void run(() => jog(-step, 0, 0, feed))}>X−</Button>
              <Button aria-label="Stop jog" disabled={!g.connected} onClick={() => void run(jogCancel)}>■</Button>
              <Button aria-label="X+" disabled={!g.connected || !!s} onClick={() => void run(() => jog(step, 0, 0, feed))}>X+</Button>
              <Button aria-label="Z-" disabled={!g.connected || !!s} onClick={() => void run(() => jog(0, 0, -Math.min(step, 10), feed / 3))}>Z−</Button>
              <span />
              <Button aria-label="Y-" disabled={!g.connected || !!s} onClick={() => void run(() => jog(0, -step, 0, feed))}>Y−</Button>
            </div>
            {rotary && (
              <div className="flex flex-wrap items-center gap-1" aria-label="Jog A" data-testid="machine-jog-a">
                <span className="text-muted">4th axis (A)</span>
                <Button aria-label="A-" disabled={!g.connected || !!s} onClick={() => void run(() => jogA(-step, feed))}>A−</Button>
                <Button aria-label="A+" disabled={!g.connected || !!s} onClick={() => void run(() => jogA(step, feed))}>A+</Button>
                <span className="text-[11px] text-faint">{step}° · needs a 4-axis controller (grblHAL)</span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted">Step</span>{[0.1, 1, 10, 50].map((v) => <button key={v} type="button" aria-pressed={step === v} onClick={() => setStep(v)} className={`rounded px-1.5 font-mono ${step === v ? 'bg-accent text-white' : 'bg-surface-2'}`}>{v}</button>)}
              <span className="text-muted">Feed</span><span className="w-[70px]"><NumberInput compact value={feed} min={10} max={20000} integer label="Jog feed" onCommit={setFeed} /></span>
            </div>
            <div className="flex flex-wrap items-center gap-1" data-testid="machine-spindle">
              <Button disabled={!g.connected || !!s} onClick={() => void run(() => spindleOn(rpm))}>Spindle on (M3)</Button>
              <Button disabled={!g.connected || !!s} onClick={() => void run(spindleOff)}>Off (M5)</Button>
              <span className="w-[76px]"><NumberInput compact value={rpm} min={0} max={100000} integer label="Spindle rpm" onCommit={setRpm} /></span>
              <span className="text-muted">rpm</span>
            </div>
            <div className="flex flex-wrap items-center gap-1" data-testid="machine-wcs">
              <span className="text-muted">Work offset</span>
              {[1, 2, 3, 4, 5, 6].map((p) => <button key={p} type="button" aria-pressed={wcs === p} disabled={!g.connected || !!s} onClick={() => { setWcs(p); void run(() => setWork(p)); }} className={`rounded px-1.5 font-mono disabled:opacity-40 ${wcs === p ? 'bg-accent text-white' : 'bg-surface-2'}`}>{`G${53 + p}`}</button>)}
            </div>
            <div className="flex flex-wrap gap-1">
              <Button disabled={!g.connected || !!s} onClick={() => void run(home)}>Home ($H)</Button>
              <Button disabled={!g.connected || !!s} onClick={() => void run(unlock)}>Unlock ($X)</Button>
              <Button disabled={!g.connected || !!s} onClick={() => void run(() => zeroHere('X0 Y0', wcs))}>{`Set X Y zero (G${53 + wcs})`}</Button>
              <Button disabled={!g.connected || !!s} onClick={() => void run(() => zeroHere('Z0', wcs))}>{`Set Z zero (G${53 + wcs})`}</Button>
            </div>
            <div className="flex gap-1"><input aria-label="Command" data-testid="machine-cmd" className="min-w-0 flex-1 rounded-md border border-line bg-surface-2 px-2 font-mono" placeholder="Command, e.g. $$ or G0 X10" value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { void run(() => send(cmd)); setCmd(''); } }} /><Button disabled={!g.connected || !!s} onClick={() => { void run(() => send(cmd)); setCmd(''); }}>Send</Button></div>
            <pre className="m-0 h-[120px] overflow-y-auto rounded-md border border-line bg-page p-1.5 text-[11px]" data-testid="machine-log">{g.log.slice(-60).join('\n')}</pre>
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between"><b>Program</b><button type="button" aria-label="Close" onClick={onClose} className="text-muted hover:text-ink"><Ico name="close" size={14} /></button></div>
            {mach.connectWarn && <p className="m-0 rounded-md border border-line bg-surface-2 px-2 py-1 text-[11.5px] text-muted" data-testid="machine-stock-path">Stock STEPCRAFT (WinPC-NC or UCCNC)? This panel can't drive those over USB. Instead use <b>Output ▸ Check and save G-code</b>, then open the file in your control software. The saved program is standard G0–G3 / M3 / M5 G-code — UCCNC (Mach3-style) and WinPC-NC (DIN/ISO) both import it. Not tested on that software here.</p>}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted">{file ? file.name : 'The CAM job'}{program ? ` · ${program.split('\n').length} lines` : ' · nothing to run yet'}</span>
              <label className="cursor-pointer rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[12px] font-bold">Open G-code…<input type="file" accept=".nc,.gcode,.ngc,.tap,.txt" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setFile({ name: f.name, text: await f.text() }); }} /></label>
              {file && <button type="button" className="text-[12px] text-accent-hi" onClick={() => setFile(null)}>Use the CAM job</button>}
            </div>
            <div className="flex items-center gap-2 text-muted">Move the job by<span className="w-[64px]"><NumberInput compact value={offset[0]} min={-5000} max={5000} label="Move X" onCommit={(x) => setOffset([x, offset[1]])} /></span>X<span className="w-[64px]"><NumberInput compact value={offset[1]} min={-5000} max={5000} label="Move Y" onCommit={(y) => setOffset([offset[0], y])} /></span>Y mm</div>
            <div className="flex flex-wrap gap-1">
              <Button disabled={!g.connected || !!s || !program || post !== 'grbl'} title={laser ? 'Laser at a faint glow' : 'Spindle off'} onClick={() => void run(() => { const b = bounds(shiftProgram(program, offset[0], offset[1])); if (!b) throw new Error('The program cuts nothing.'); startStream(frameProgram(b, 3000, laser), 'frame'); })}>Frame</Button>
              {!s ? <Button variant="primary" data-testid="machine-start" disabled={!g.connected || !program || post !== 'grbl'} onClick={() => void run(() => { preRunCheck(); startStream(shiftProgram(program, offset[0], offset[1]), file?.name ?? 'CAM job'); })}>Start</Button>
                : s.paused ? <Button variant="primary" onClick={() => void run(resume)}>Resume</Button> : <Button onClick={() => void run(pause)}>Pause</Button>}
              <Button disabled={!g.connected} className="!border-err !text-err" onClick={() => stopStream('Stopped by you. Unlock ($X) before moving on.')}>STOP</Button>
            </div>
            {s && <div data-testid="machine-progress"><progress className="w-full" max={s.lines.length} value={s.done} /><span className="text-[11.5px] text-muted">{s.name}: line {s.done} of {s.lines.length}</span></div>}
            <div className="flex flex-wrap items-center gap-1 text-[11.5px]">
              <span className="text-muted">Feed {st?.ov?.[0] ?? 100}%</span>
              <Button className="!min-h-6 px-1.5" disabled={!g.connected} onClick={() => void run(() => realtime(OV.feedDown))}>−10</Button><Button className="!min-h-6 px-1.5" disabled={!g.connected} onClick={() => void run(() => realtime(OV.feed100))}>100</Button><Button className="!min-h-6 px-1.5" disabled={!g.connected} onClick={() => void run(() => realtime(OV.feedUp))}>+10</Button>
              <span className="ml-2 text-muted">Power {st?.ov?.[2] ?? 100}%</span>
              <Button className="!min-h-6 px-1.5" disabled={!g.connected} onClick={() => void run(() => realtime(OV.powerDown))}>−10</Button><Button className="!min-h-6 px-1.5" disabled={!g.connected} onClick={() => void run(() => realtime(OV.power100))}>100</Button><Button className="!min-h-6 px-1.5" disabled={!g.connected} onClick={() => void run(() => realtime(OV.powerUp))}>+10</Button>
            </div>
            <CameraBox program={program} offset={offset} setOffset={setOffset} />
            {(err || g.error || g.alarm) && <p role="alert" className="m-0 text-err" data-testid="machine-error">{err || g.error || g.alarm}</p>}
            <p className="m-0 text-[11px] text-warn">Stay at the machine, wear the right eye protection and keep a hand near the emergency stop. Run new programs above the material first.</p>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
