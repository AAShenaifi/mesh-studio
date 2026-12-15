import { useSliceDialogs } from '../slicer/ui/dialogs';
import { useEffect, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useAppStore } from '../store/useAppStore';
import { useSceneStore } from '../store/useSceneStore';
import { useSlicerStore } from '../slicer/store';
import { createObject } from '../scene/create';
import { SETUP_DEFAULTS, SETUP_RANGE, TESTS, loadSetup, saveSetup, type TestModel, type W50Setup } from './setup';
import { MODES, setW50Mode, w50Mode } from './modes';
import { OnlineTab } from './Online';
import type { Status } from './W50Panel';

const btn = 'rounded-ui-sm border border-line bg-surface-2 px-3 py-1.5 text-[13px] font-semibold hover:bg-surface-3 disabled:opacity-45';
const inp = 'w-full rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px]';

const TABS = ['Status', 'Filament', 'Leveling', 'Calibration', 'Print settings', 'Test prints', 'Network', 'Online', 'Maintenance', 'Problems', 'About'] as const;
type Tab = (typeof TABS)[number];

/** Steps done on the printer's own screen, with ticks that are remembered. */
function Steps({ id, steps }: { id: string; steps: ReactNode[] }) {
  const key = `w50:steps:${id}`;
  const [done, setDone] = useState<number[]>(() => {
    try { return JSON.parse(localStorage.getItem(key) ?? '[]') as number[]; } catch { return []; }
  });
  const set = (v: number[]) => {
    setDone(v);
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage blocked */ }
  };
  return (
    <div className="flex flex-col gap-1.5">
      {steps.map((s, i) => (
        <label key={i} className="flex items-start gap-2 rounded-[8px] border border-line p-2">
          <input type="checkbox" className="mt-1" checked={done.includes(i)} onChange={(e) => set(e.target.checked ? [...done, i] : done.filter((x) => x !== i))} />
          <span><b>{i + 1}.</b> {s}</span>
        </label>
      ))}
      <button className={`${btn} self-start`} onClick={() => set([])}>Start again</button>
    </div>
  );
}

const Row = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="flex justify-between gap-4 border-b border-line py-1"><span className="text-muted">{k}</span><span className="text-right font-semibold">{children}</span></div>
);
const Path = ({ children }: { children: ReactNode }) => <b className="rounded bg-surface-3 px-1">{children}</b>;
const H = ({ children }: { children: ReactNode }) => <h3 className="m-0 mt-2 text-[14px] font-extrabold">{children}</h3>;

function StatusTab({ st, onHead }: { st: Status; onHead: () => void }) {
  const [mode, setMode] = useState(w50Mode());
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState('');
  const active = st.ok && (st.state === 'Printing' || st.state === 'Paused');
  const cancel = async () => {
    setConfirm(false);
    try {
      const j = (await (await fetch('/w50/action', { method: 'POST', headers: { 'X-W50': '1' }, body: JSON.stringify({ action: 'cancel' }) })).json()) as { ok: boolean; errors: string[] };
      setMsg(j.ok ? 'Cancel sent. Check that the printer stops; if not, use its screen.' : j.errors.join(' '));
    } catch {
      setMsg('The local server did not answer. Stop the print on the printer.');
    }
  };
  if (!st.ok) return <p>Not connected. {st.error}</p>;
  return (
    <div className="flex flex-col gap-2">
      <Row k="State">{st.state}{st.substate && st.substate !== 'NoSubState' ? ` · ${st.substate}` : ''}</Row>
      <Row k="Left head (T0)">{st.temps?.T0.toFixed(0)} °C · {st.materials?.T0} · {st.nozzles?.T0} mm</Row>
      <Row k="Right head (T1)">{st.temps?.T1.toFixed(0)} °C · {st.materials?.T1} · {st.nozzles?.T1} mm</Row>
      <Row k="Bed">{st.temps?.B.toFixed(0)} °C</Row>
      <Row k="Chamber">{st.temps?.C.toFixed(0)} °C</Row>
      {active && <Row k="Job">{st.file || '-'} · {st.progress ?? 0} % · {Math.round((st.remaining ?? 0) / 60)} min left</Row>}
      <H>Print with</H>
      <div className="flex gap-2">
        {MODES.map((m) => (
          <button key={m.id} aria-pressed={mode === m.id} className={`${btn} flex-1 ${mode === m.id ? 'ring-2 ring-current' : ''}`} onClick={() => { setW50Mode(m.id); setMode(m.id); onHead(); }}>{m.label}</button>
        ))}
      </div>
      {active && (confirm ? (
        <div className="flex gap-2">
          <button data-testid="w50-cancel-yes" className={btn} onClick={() => void cancel()}>Yes, cancel the print</button>
          <button className={btn} onClick={() => setConfirm(false)}>Keep printing</button>
        </div>
      ) : <button data-testid="w50-cancel" className={`${btn} self-start`} onClick={() => setConfirm(true)}>Cancel print…</button>)}
      {msg && <div role="status">{msg}</div>}
      <p className="m-0 text-muted">In an emergency use the printer's power switch.</p>
    </div>
  );
}

function SettingsTab() {
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(loadSetup()).map(([k, x]) => [k, String(x)])));
  const [msg, setMsg] = useState('');
  const show = (s: W50Setup) => setV(Object.fromEntries(Object.entries(s).map(([k, x]) => [k, String(x)])));
  const save = () => {
    for (const [k, [lo, hi, label, unit]] of Object.entries(SETUP_RANGE)) {
      const n = Number(v[k]);
      if (v[k]?.trim() === '' || !Number.isFinite(n) || n < lo || n > hi) return setMsg(`${label} must be between ${lo} and ${hi} ${unit}. Nothing was saved.`);
    }
    show(saveSetup({ ...Object.fromEntries(Object.keys(SETUP_RANGE).map((k) => [k, Number(v[k])])), adhesion: v.adhesion as W50Setup['adhesion'] }));
    setMsg('Saved. Slice again to use these settings.');
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0">Used by every slice made here for the W50. They do not change the printer itself.</p>
      <div className="grid grid-cols-2 gap-2">
        {Object.entries(SETUP_RANGE).map(([k, [lo, hi, label, unit]]) => (
          <label key={k} className="text-[12px] font-semibold text-muted">{label} ({lo}–{hi} {unit})
            <input className={inp} data-testid={`w50-set-${k}`} inputMode="decimal" value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
          </label>
        ))}
        <label className="text-[12px] font-semibold text-muted">Bed adhesion
          <select className={inp} value={v.adhesion} onChange={(e) => setV({ ...v, adhesion: e.target.value })}>
            <option value="brim">Brim</option><option value="skirt">Skirt</option><option value="raft">Raft</option>
          </select>
        </label>
      </div>
      <div className="flex gap-2">
        <button className={btn} data-testid="w50-set-save" onClick={save}>Save</button>
        <button className={btn} onClick={() => { show(saveSetup(SETUP_DEFAULTS)); setMsg('Defaults restored. Slice again.'); }}>Restore defaults</button>
      </div>
      {msg && <div role="status" data-testid="w50-set-msg">{msg}</div>}
      <p className="m-0 text-muted">Layer height, infill, walls, supports and all other Cura settings are in the Slice tab.</p>
    </div>
  );
}

function TestsTab({ close }: { close: () => void }) {
  const add = (t: TestModel) => {
    const objs = t.parts.map(([name, p]) => {
      const pos = Float32Array.from(p);
      return createObject(name, pos, new Uint16Array(pos.length / 9), { kind: 'primitive' } as never, 'keep');
    });
    useSceneStore.getState().addObjects(`Add ${t.label}`, objs);
    useSlicerStore.getState().set({ printerId: 'bcn3d-w50' });
    useAppStore.setState({ workspace: 'slice' } as never);
    close();
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0">Adds the model to the plate. Remove other models first, then slice and send it from the W50 panel.</p>
      {TESTS.map((t) => (
        <div key={t.id} className="flex items-center justify-between gap-3 rounded-[8px] border border-line p-2">
          <div><b>{t.label}</b><div className="text-muted">{t.why}</div></div>
          <button className={btn} data-testid={`w50-test-${t.id}`} onClick={() => add(t)}>Add</button>
        </div>
      ))}
      <div className="flex items-center justify-between gap-3 rounded-[8px] border border-line p-2">
        <div><b>Calibration prints</b><div className="text-muted">Find the best temperature, flow, retraction, speed and fit, then save it here.</div></div>
        <button className={btn} data-testid="w50-cal" onClick={() => { useSlicerStore.getState().set({ printerId: 'bcn3d-w50' }); useAppStore.setState({ workspace: 'slice' } as never); close(); useSliceDialogs.getState().open('calibration'); }}>Open</button>
      </div>
      <p className="m-0 text-muted">For the tall towers set 3 walls, 0 % infill and an 8 mm brim.</p>
    </div>
  );
}

function NetworkTab() {
  const [host, setHost] = useState('');
  const [msg, setMsg] = useState('');
  const [scanning, setScanning] = useState(false);
  useEffect(() => {
    void fetch('/w50/config')
      .then((r) => r.json())
      .then((j: { host: string; discovered?: string }) => setHost(j.host || j.discovered || ''))
      .catch(() => setMsg('The local server is not running.'));
  }, []);
  const save = async (h: string) => {
    setMsg('Testing…');
    try {
      const j = (await (await fetch('/w50/config', { method: 'POST', headers: { 'X-W50': '1' }, body: JSON.stringify({ host: h }) })).json()) as { ok: boolean; errors: string[]; host: string };
      if (j.ok) setHost(j.host);
      setMsg(j.ok ? 'Connected and saved.' : j.errors.join(' '));
    } catch {
      setMsg('The local server did not answer.');
    }
  };
  const scanLan = async () => {
    setScanning(true);
    setMsg('Scanning Wi-Fi / LAN for Epsilon W50…');
    try {
      const j = (await (await fetch('/w50/discover')).json()) as { ok: boolean; found: string[] };
      if (j.ok && j.found[0]) {
        setHost(j.found[0]);
        await save(j.found[0]);
      } else {
        setMsg('No Epsilon W50 found on this Wi-Fi / LAN. Check that the printer is on the same Wi-Fi/router or type its IP.');
      }
    } catch {
      setMsg('Scan failed — local server did not answer.');
    } finally {
      setScanning(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <H>How this app reaches the printer</H>
      <label className="text-[12px] font-semibold text-muted">Printer address (empty = auto-discover Wi-Fi / LAN or Ethernet)
        <input className={inp} data-testid="w50-host" value={host} placeholder="e.g. 192.168.1.60" onChange={(e) => setHost(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={scanning} onClick={() => void scanLan()}>{scanning ? 'Scanning…' : 'Auto-find on Wi-Fi / LAN'}</button>
        <button className={btn} data-testid="w50-host-save" onClick={() => void save(host.trim())}>Test and save</button>
        <button className={btn} onClick={() => void save('')}>Auto (Wi-Fi / Cable)</button>
      </div>
      {msg && <div role="status" data-testid="w50-host-msg">{msg}</div>}
      <H>On the printer</H>
      <ul className="m-0 pl-5">
        <li>Ethernet: <Path>Utilities › Printer setup › Wired settings</Path>. Use DHCP on a factory network.</li>
        <li>Wi-Fi: <Path>Utilities › Printer setup › Wireless settings</Path>. Needs the USB Wi-Fi adapter.</li>
        <li>Cloud: <Path>Utilities › Printer setup › Register printer</Path>, after the old account removes the printer.</li>
      </ul>
    </div>
  );
}

function Body({ tab, st, close, onHead }: { tab: Tab; st: Status; close: () => void; onHead: () => void }) {
  switch (tab) {
    case 'Status': return <StatusTab st={st} onHead={onHead} />;
    case 'Print settings': return <SettingsTab />;
    case 'Test prints': return <TestsTab close={close} />;
    case 'Network': return <NetworkTab />;
    case 'Online': return <OnlineTab />;
    case 'Filament': return (
      <>
        <H>Load filament (on the printer's screen)</H>
        <Steps id="load" steps={[
          <>Check that the filament is <b>2.85 mm</b> thick. 1.75 mm does not work.</>,
          'Cut the end at 45° and straighten the first centimetres.',
          <>Choose <Path>Utilities › Filament › Load</Path>, then the head and the material.</>,
          'Push the filament through the tube until the motor pulls it in.',
          <>Wait for plastic to come out of the nozzle. If it does not, press <b>Extrude</b>. Then press Done.</>,
        ]} />
        <H>Before every print</H>
        <p className="m-0"><Path>Utilities › Filament › Purge</Path> on the head you will use, until the stream is steady.</p>
        <H>Change or remove filament</H>
        <p className="m-0"><Path>Utilities › Filament › Unload</Path>. Store spools sealed and dry.</p>
      </>
    );
    case 'Leveling': return (
      <>
        <p className="m-0">Done on the printer. Keep your hands out while it moves, and switch it off if a nozzle pushes into the glass.</p>
        <Steps id="level" steps={[
          'Let the printer cool. Clean the glass, the plate under it and both nozzle tips.',
          'Put the glass in with the autocalibration square facing down, back clips first, then the side clips. It must not rock.',
          <>Choose <Path>Utilities › Calibration › Build plate leveling</Path>.</>,
          'Wait while it touches three points.',
          'Read the screen: which knob, which direction, how much. Turn only that knob, when the printer is still.',
          <>Press <b>Redo</b>. The next turn should be smaller. If it is larger, undo that turn and press Redo.</>,
          <>Repeat until the screen says <b>Success</b>.</>,
        ]} />
        <a className="underline" href="https://www.youtube.com/watch?v=YLumBQueX0s" target="_blank" rel="noreferrer">BCN3D video for W50 units before 0771</a>
      </>
    );
    case 'Calibration': return (
      <>
        <p className="m-0">Run these after leveling, and again after changing a hotend.</p>
        <Steps id="cal" steps={[
          'Clean both nozzle tips again.',
          <><Path>Utilities › Calibration › Axes Autocalibration</Path>. It sets the X and Y offsets and probes nine points.</>,
          <><Path>Utilities › Calibration › Mesh Mapping</Path>. Repeat it if you rotate or replace the glass.</>,
          <>Print <b>First-layer patches</b> from the Test prints page and adjust the first layer on the print screen.</>,
        ]} />
        <H>Only if autocalibration is not good enough</H>
        <p className="m-0"><Path>Utilities › Calibration › Manual Calibration</Path> prints ten line pairs for X and then Y. Choose the pair that lines up best.</p>
      </>
    );
    case 'Maintenance': return (
      <>
        <ul className="m-0 pl-5">
          <li>Before each print: wash the glass with warm water and soap, check the spring clips, remove plastic from the bed and nozzles.</li>
          <li>Daily: wipe the printer, vacuum filament bits, empty the purge buckets.</li>
          <li>Weekly or after moving it: build plate leveling, clean the lead screws.</li>
          <li>Every 300 printing hours: check the glass for scratches and the captive screws.</li>
          <li>Every 1500 printing hours, or when the printer asks: change the HEPA and carbon filters.</li>
        </ul>
        <H>On the printer</H>
        <ul className="m-0 pl-5">
          <li><Path>Utilities › Maintenance › Move platform</Path></li>
          <li><Path>Utilities › Maintenance › Hotend cleaning assistant</Path></li>
          <li><Path>Utilities › Maintenance › Autotune hotends</Path> after changing a hotend</li>
          <li><Path>Utilities › Printer setup › Change hotend</Path></li>
        </ul>
      </>
    );
    case 'Problems': return (
      <div className="flex flex-col gap-2">
        {([
          ['No plastic comes out', 'Unload and look at the end. Notched: the gear slipped. Swollen tip: heat creep or a clog. Cut at 45°, load again, then run the hotend cleaning assistant.'],
          ['Prints in the air', 'Check that the head in use feeds plastic. Then check the glass, leveling and autocalibration.'],
          ['First layer peels off', 'Wash the glass, use adhesive, lower the nozzle in small steps on the print screen, add brim.'],
          ['Nozzle scrapes the glass', 'Power off at once. Clean the nozzle tips, reseat the glass, level and calibrate again.'],
          ['Corners lift', 'Keep the door closed, use adhesive and a wider brim.'],
          ['Tall prints fail', 'Print the 250 mm tower. Same height each time: check the Z screws and cables. Different heights: adhesion, feeding or heat.'],
          ['Layers shift', 'Switch off and check the belts and pulley screws.'],
          ['SD card not recognised', 'Send files from this app. Try another FAT32 card of 32 GB or less.'],
          ['"Already registered"', 'The old account must remove the printer, or email team@bcn3d.com with the serial number and proof of ownership.'],
        ] as const).map(([q, a]) => (
          <details key={q} className="rounded-[8px] border border-line p-2"><summary className="cursor-pointer font-semibold">{q}</summary><p className="m-0 mt-1">{a}</p></details>
        ))}
      </div>
    );
    case 'About': return (
      <>
        <Row k="Model">BCN3D Epsilon W50</Row>
        <Row k="Serial">040-201019-0277</Row>
        <Row k="OS / SW / FW">2.0.0 / 0.26.0 / 0.32.0</Row>
        <Row k="Build volume">420 × 300 × 400 mm</Row>
        <Row k="Filament">2.85 mm</Row>
        <Row k="Maximum nozzle / bed">300 / 120 °C</Row>
        <p className="m-0">Not possible from a computer: firmware update, factory reset, leveling, loading filament and cloud registration. The printer's local connection does not offer them, so use its screen.</p>
      </>
    );
  }
}

export function SetupMenu({ open, onOpenChange, st, onHead }: { open: boolean; onOpenChange: (o: boolean) => void; st: Status; onHead: () => void }) {
  const [tab, setTab] = useState<Tab>('Status');
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content data-testid="w50-setup" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 flex h-[min(640px,calc(100vh-24px))] w-[min(820px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line-strong bg-surface text-[13px] shadow-2xl outline-none">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <Dialog.Title className="m-0 text-base font-extrabold">Printer setup</Dialog.Title>
            <Dialog.Close className={btn}>Close</Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1">
            <nav className="flex w-[150px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-line p-2" aria-label="Setup pages">
              {TABS.map((t) => (
                <button key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)} className={`rounded-ui-sm px-2 py-1.5 text-left font-semibold hover:bg-surface-3 ${tab === t ? 'bg-surface-3' : ''}`}>{t}</button>
              ))}
            </nav>
            <div key={tab} className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-4" data-testid="w50-setup-body">
              <Body tab={tab} st={st} close={() => onOpenChange(false)} onHead={onHead} />
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
