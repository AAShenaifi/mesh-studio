import { useEffect, useMemo, useState } from 'react';
import { IS_WEB } from '../../platform';
import * as Dialog from '@radix-ui/react-dialog';
import { CloseIcon } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { safeName, saveBlob, saveBlobAs } from '../../features/export/writers';
import { useSlicerStore } from '../store';
import { buildGcode3mf, deductSpools, finalGcode } from '../exportGcode';
import { useSliceDialogs } from './dialogs';

interface RemovableDrive {
  root: string;
  label: string;
  fs: string;
  free_bytes: number;
  total_bytes: number;
}

const fmtBytes = (b: number) =>
  b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.round(b / 1e3)} KB`;

const fmtShortTime = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.max(1, Math.round((s % 3600) / 60));
  return h ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m`;
};

const inp = 'w-full rounded-ui-sm border border-line bg-surface-2 px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-accent-hi';

export function ExportGcodeDialog({ initialFormat }: { initialFormat?: 'gcode' | '3mf' }) {
  const r = useSlicerStore((s) => s.result);
  const close = useSliceDialogs((s) => s.close);
  const isBambu = r?.printer.firmware === 'bambu';
  const [format, setFormat] = useState<'gcode' | '3mf'>(initialFormat ?? (isBambu ? '3mf' : 'gcode'));
  const [baseName, setBaseName] = useState(() => safeName(r?.fileName ?? 'print'));
  const [drives, setDrives] = useState<RemovableDrive[]>([]);
  const [loadingDrives, setLoadingDrives] = useState(false);
  const [busy, setBusy] = useState(false);
  const [autoEject, setAutoEject] = useState(false);
  const [lastDrive, setLastDrive] = useState<RemovableDrive | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const presets = useMemo(() => {
    if (!r) return [];
    const base = safeName(r.fileName);
    const mat = safeName(r.materials.find((m) => m.id === r.slots[0]?.material)?.type ?? 'PLA');
    const lh = Number(r.stack.get(0, 'layer_height')) || 0.2;
    const t = fmtShortTime(r.parsed.estimatedTime);
    const printer = safeName(r.printer.model.replace(/\s+/g, '_'));
    return [
      { label: 'Model only', value: base },
      { label: '+ Material & time', value: `${base}_${mat}_${t}` },
      { label: '+ Layer & time', value: `${base}_${lh.toFixed(2)}mm_${t}` },
      { label: '+ Printer & material', value: `${base}_${printer}_${mat}_${lh.toFixed(2)}mm_${t}` },
    ];
  }, [r]);

  const refreshDrives = async () => {
    setLoadingDrives(true);
    try {
      const resp = await fetch('/drives', { cache: 'no-store' });
      if (resp.ok) {
        const j = (await resp.json()) as { drives?: RemovableDrive[] };
        setDrives(j.drives ?? []);
      } else {
        setDrives([]);
      }
    } catch {
      setDrives([]);
    } finally {
      setLoadingDrives(false);
    }
  };

  useEffect(() => {
    if (!IS_WEB) void refreshDrives(); // the SD / USB list comes from the desktop app's local server
  }, []);

  if (!r) return null;

  const ext = format === '3mf' ? '.gcode.3mf' : '.gcode';
  const fullName = `${safeName(baseName)}${ext}`;

  const buildPayload = async (): Promise<{ blob: Blob; mime: string }> => {
    if (format === '3mf') {
      return {
        blob: await buildGcode3mf(r),
        mime: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml',
      };
    }
    return {
      blob: new Blob([finalGcode(r)], { type: 'text/x-gcode' }),
      mime: 'text/x-gcode',
    };
  };

  const handleSaveAs = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const { blob, mime } = await buildPayload();
      const res = await saveBlobAs(fullName, blob, mime, {
        description: format === '3mf' ? 'Bambu Sliced 3MF' : 'G-code print file',
        extensions: format === '3mf' ? ['.3mf'] : ['.gcode', '.gco', '.g'],
      });
      if (res.status === 'saved') {
        deductSpools(r, 'exported');
        setStatus({ ok: true, text: `Saved ${res.name}` });
      }
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleEjectDrive = async (drive: RemovableDrive) => {
    setBusy(true);
    try {
      const resp = await fetch('/drives/eject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ root: drive.root }),
      });
      const j = (await resp.json()) as { ok?: boolean; drive?: string; error?: string };
      if (!resp.ok || !j.ok) throw new Error(j.error ?? `Eject failed (${resp.status})`);
      setLastDrive(null);
      setStatus({ ok: true, text: `Ejected ${j.drive ?? drive.root.replace('\\', '')} — safe to unplug SD card / USB!` });
      void refreshDrives();
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveToDrive = async (drive: RemovableDrive) => {
    setBusy(true);
    setStatus(null);
    setLastDrive(null);
    try {
      const { blob } = await buildPayload();
      const resp = await fetch('/drives/save', {
        method: 'POST',
        headers: {
          'X-Drive-Root': drive.root,
          'X-File-Name': fullName,
          'Content-Type': 'application/octet-stream',
        },
        body: blob,
      });
      const j = (await resp.json()) as { ok?: boolean; path?: string; error?: string };
      if (!resp.ok || !j.ok) throw new Error(j.error ?? `Save failed (${resp.status})`);
      deductSpools(r, `saved to ${drive.root}`);
      if (autoEject) {
        const er = await fetch('/drives/eject', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ root: drive.root }),
        });
        const ej = (await er.json()) as { ok?: boolean; error?: string };
        if (er.ok && ej.ok) {
          setStatus({ ok: true, text: `Saved to ${j.path} and safely ejected ${drive.root.replace('\\', '')}!` });
          void refreshDrives();
        } else {
          setLastDrive(drive);
          setStatus({ ok: true, text: `Saved to ${j.path} (auto-eject failed: ${ej.error ?? 'try Eject button'}).` });
        }
      } else {
        setLastDrive(drive);
        setStatus({ ok: true, text: `Saved to ${j.path}` });
      }
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleQuickDownload = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const { blob, mime } = await buildPayload();
      if ((await saveBlob(fullName, blob, mime)).status !== 'saved') return;
      deductSpools(r, 'exported');
      setStatus({ ok: true, text: `Downloaded ${fullName} to Downloads.` });
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content
          data-testid="export-gcode-dialog"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-24px)] w-[min(560px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line-strong bg-surface shadow-2xl outline-none"
        >
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <Dialog.Title className="m-0 text-base font-extrabold">Save G-code</Dialog.Title>
            <Dialog.Close aria-label="Close" className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink">
              <CloseIcon />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Choose file name, format, folder, or removable drive for your G-code.</Dialog.Description>
          <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4 text-[12.5px]">
            <label className="flex flex-col gap-1 font-semibold text-muted">
              File name
              <div className="flex items-center gap-1.5">
                <input
                  className={`${inp} font-mono`}
                  value={baseName}
                  onChange={(e) => setBaseName(e.target.value)}
                  data-testid="export-gcode-name"
                />
                <span className="shrink-0 rounded-md border border-line bg-surface-3 px-2 py-1.5 font-mono text-[12px] text-muted">{ext}</span>
              </div>
            </label>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11.5px] font-semibold text-faint">Naming:</span>
              {presets.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => setBaseName(p.value)}
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors ${baseName === p.value ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-muted hover:text-ink'}`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2">
              <span className="font-semibold text-muted">Format</span>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setFormat('gcode')}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-bold ${format === 'gcode' ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}
                >
                  Standard .gcode
                </button>
                <button
                  type="button"
                  onClick={() => setFormat('3mf')}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-bold ${format === '3mf' ? 'bg-accent text-white' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}
                >
                  Bambu .gcode.3mf
                </button>
              </div>
            </div>

            {!IS_WEB && (
            <div className="flex flex-col gap-2 rounded-lg border border-line bg-page p-3" data-testid="removable-drives">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-[12px] uppercase tracking-wide text-muted">Removable Drives (SD Card / USB)</b>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] text-muted">
                    <input type="checkbox" checked={autoEject} onChange={(e) => setAutoEject(e.target.checked)} className="accent-accent" />
                    Auto-eject after save
                  </label>
                  <Button variant="ghost" className="!min-h-6 !px-2 text-[11px]" disabled={loadingDrives} onClick={() => void refreshDrives()}>
                    {loadingDrives ? 'Checking…' : 'Refresh'}
                  </Button>
                </div>
              </div>
              {drives.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  {drives.map((d) => (
                    <div key={d.root} className="flex items-center justify-between gap-2 rounded-md border border-line bg-surface px-2.5 py-1.5">
                      <div className="min-w-0">
                        <b className="text-[12.5px] text-ink">{d.label} ({d.root.replace('\\', '')})</b>
                        <div className="font-mono text-[11px] text-faint">{d.fs || 'USB/SD'} · {fmtBytes(d.free_bytes)} free of {fmtBytes(d.total_bytes)}</div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button variant="primary" className="!min-h-7 !px-2.5 text-xs" disabled={busy} onClick={() => void handleSaveToDrive(d)}>
                          Save to {d.root.replace('\\', '')}
                        </Button>
                        <Button variant="ghost" className="!min-h-7 !px-2 text-xs" disabled={busy} onClick={() => void handleEjectDrive(d)} title={`Safely eject ${d.root.replace('\\', '')}`}>
                          ⏏ Eject
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="m-0 text-[11.5px] text-faint">No SD card or USB drive detected. Plug one in and click Refresh, or use Save As… below.</p>
              )}
            </div>
            )}

            {status && (
              <div role="status" className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12px] font-semibold ${status.ok ? 'border-[#30a46c]/50 bg-[#30a46c]/10 text-[#80ed99]' : 'border-err/50 bg-err/10 text-err'}`}>
                <span>{status.text}</span>
                {status.ok && lastDrive && (
                  <Button variant="primary" className="!min-h-7 !px-2.5 text-xs" disabled={busy} onClick={() => void handleEjectDrive(lastDrive)} data-testid="export-eject-btn">
                    ⏏ Eject {lastDrive.root.replace('\\', '')}
                  </Button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3">
            {IS_WEB ? <Button variant="ghost" className="text-xs" disabled={busy} onClick={() => void handleQuickDownload()}>
              Quick save to Downloads
            </Button> : <span />}
            <div className="flex gap-2">
              <Button variant="ghost" onClick={close}>Close</Button>
              <Button variant="primary" disabled={busy} onClick={() => void handleSaveAs()} data-testid="export-gcode-saveas">
                <Ico name="export" size={15} />
                Save As… (Choose folder)
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
