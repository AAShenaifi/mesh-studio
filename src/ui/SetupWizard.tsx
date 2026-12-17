import { useEffect, useMemo, useState } from 'react';
import { IS_WEB } from '../platform';
import * as Dialog from '@radix-ui/react-dialog';
import { PRINTERS } from '../slicer/data/printers';
import { presetsFor } from '../slicer/data/process';
import { useSlicerStore } from '../slicer/store';
import { useSpools } from '../slicer/spools';
import { useAppStore } from '../store/useAppStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { MESH_STUDIO_ATTRIBUTION_NOTICE, MESH_STUDIO_CREDIT } from '../attribution';
import { Ico } from './Ico';

const WIZARD_KEY = 'mesh-studio:wizard-done';
const W50_BAR_KEY = 'mesh-studio:show-w50';

const STEPS = ['Welcome', 'Printers', 'Filaments', 'Profile'] as const;

export function SetupWizard() {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(WIZARD_KEY) !== '1';
    } catch {
      return false;
    }
  });
  const [step, setStep] = useState(0);

  // Step 1: Welcome & workspace
  const units = useSettingsStore((s) => s.units);
  const updateSettings = useSettingsStore((s) => s.update);
  const [startWs, setStartWs] = useState<'slice' | 'model' | 'cad'>('slice');

  // Step 2: Printers
  const currentPrinterId = useSlicerStore((s) => s.printerId);
  const currentNozzle = useSlicerStore((s) => s.nozzle);
  const currentPlate = useSlicerStore((s) => s.plate);
  const [brandFilter, setBrandFilter] = useState('All');
  const [printerQuery, setPrinterQuery] = useState('');
  const [pickedPrinters, setPickedPrinters] = useState<string[]>(() => [currentPrinterId || 'bambu-x1c']);
  const [primaryPrinterId, setPrimaryPrinterId] = useState<string>(() => currentPrinterId || 'bambu-x1c');
  const [nozzle, setNozzle] = useState<number>(() => currentNozzle || 0.4);
  const [plate, setPlate] = useState<string>(() => currentPlate || 'Textured PEI Plate');

  // Step 3: Filaments
  const customMaterials = useSlicerStore((s) => s.customMaterials);
  const allMaterials = useMemo(() => useSlicerStore.getState().allMaterials(), [customMaterials]);
  const [matQuery, setMatQuery] = useState('');
  const [matTypeFilter, setMatTypeFilter] = useState('All');
  const [pickedMats, setPickedMats] = useState<string[]>(() => ['pla', 'pla-matte', 'petg', 'tpu']);
  const [defaultMat, setDefaultMat] = useState<string>('pla');

  // Step 4: Profile & finishing options
  const [presetId, setPresetId] = useState('standard');
  const [antiString, setAntiString] = useState(true);
  const [autoDeduct, setAutoDeduct] = useState(true);

  useEffect(() => {
    const onOpen = () => {
      const s = useSlicerStore.getState();
      setPrimaryPrinterId(s.printerId || 'bambu-x1c');
      const savedPrinters = [...new Set([s.printerId, ...(s.recent ?? [])].filter(Boolean))];
      setPickedPrinters(savedPrinters.length ? savedPrinters : ['bambu-x1c']);
      setNozzle(s.nozzle || 0.4);
      setPlate(s.plate || 'Textured PEI Plate');
      const savedMats = s.myMaterials?.length ? [...new Set([s.defaultMaterial, ...s.myMaterials].filter(Boolean))] : ['pla', 'pla-matte', 'petg', 'tpu'];
      setPickedMats(savedMats);
      setDefaultMat(s.defaultMaterial || savedMats[0] || 'pla');
      setPresetId(s.presetId || 'standard');
      setStep(0);
      setOpen(true);
    };
    window.addEventListener('ms:wizard', onOpen);
    return () => window.removeEventListener('ms:wizard', onOpen);
  }, []);

  const primaryPrinter = useMemo(
    () => PRINTERS.find((p) => p.id === primaryPrinterId) ?? PRINTERS[0]!,
    [primaryPrinterId],
  );

  // Keep nozzle & plate valid when switching primary printer
  useEffect(() => {
    if (!primaryPrinter.nozzles.includes(nozzle)) {
      setNozzle(primaryPrinter.nozzle);
    }
    if (primaryPrinter.plates?.length && !primaryPrinter.plates.includes(plate)) {
      setPlate(primaryPrinter.plates[primaryPrinter.plates.length - 1]!);
    }
    // Auto-select matching 2.85mm vs 1.75mm starter filaments
    if (primaryPrinter.id === 'bcn3d-w50') {
      setPickedMats((prev) => (prev.some((id) => id.startsWith('w50-')) ? prev : ['w50-pla', 'w50-petg', 'w50-abs', 'w50-tpu']));
      setDefaultMat((prev) => (prev.startsWith('w50-') ? prev : 'w50-pla'));
    } else if (defaultMat.startsWith('w50-')) {
      setPickedMats(['pla', 'pla-matte', 'petg', 'tpu']);
      setDefaultMat('pla');
    }
  }, [primaryPrinter.id]);

  const brands = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const p of PRINTERS) set.add(p.brand);
    return [...set];
  }, []);

  const filteredPrinters = useMemo(() => {
    const q = printerQuery.trim().toLowerCase();
    return PRINTERS.filter((p) => {
      if (brandFilter !== 'All' && p.brand !== brandFilter) return false;
      if (!q) return true;
      return `${p.brand} ${p.model}`.toLowerCase().includes(q);
    });
  }, [brandFilter, printerQuery]);

  const matTypes = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const m of allMaterials) set.add(m.type);
    return [...set].slice(0, 12);
  }, [allMaterials]);

  const filteredMaterials = useMemo(() => {
    const q = matQuery.trim().toLowerCase();
    const isW50 = primaryPrinter.id === 'bcn3d-w50';
    return allMaterials.filter((m) => {
      if (!isW50 && m.id.startsWith('w50-')) return false;
      if (matTypeFilter !== 'All' && m.type !== matTypeFilter) return false;
      if (!q) return true;
      return `${m.brand} ${m.name} ${m.type}`.toLowerCase().includes(q);
    });
  }, [allMaterials, matQuery, matTypeFilter, primaryPrinter.id]);

  const togglePrinter = (id: string) => {
    setPickedPrinters((prev) => {
      if (prev.includes(id)) {
        const next = prev.filter((x) => x !== id);
        if (!next.length) return prev;
        if (primaryPrinterId === id) setPrimaryPrinterId(next[0]!);
        return next;
      }
      return [...prev, id];
    });
  };

  const toggleMaterial = (id: string) => {
    setPickedMats((prev) => {
      if (prev.includes(id)) {
        const next = prev.filter((x) => x !== id);
        if (!next.length) return prev;
        if (defaultMat === id) setDefaultMat(next[0]!);
        return next;
      }
      return [...prev, id];
    });
  };

  const presets = useMemo(() => presetsFor(nozzle), [nozzle]);

  const finish = () => {
    const slicer = useSlicerStore.getState();
    const hasW50 = pickedPrinters.includes('bcn3d-w50') || primaryPrinterId === 'bcn3d-w50';
    const nextUser = { ...slicer.user };
    if (antiString) {
      nextUser.retraction_combing = 'infill';
      nextUser.retraction_combing_max_distance = 15;
      nextUser.travel_avoid_other_parts = true;
      nextUser.retraction_hop_enabled = false;
      nextUser.wall_0_wipe_dist = 0.4;
      nextUser.coasting_enable = true;
      nextUser.coasting_volume = 0.064;
    }

    const firstMats = [defaultMat, ...pickedMats.filter((m) => m !== defaultMat)];
    const nextSlots = slicer.slots.map((sl, i) => ({
      ...sl,
      material: firstMats[i] ?? defaultMat,
    }));

    slicer.set({
      printerId: primaryPrinterId,
      nozzle,
      plate: primaryPrinter.plates?.includes(plate) ? plate : primaryPrinter.plates?.[primaryPrinter.plates.length - 1] ?? '',
      coolPlate: /cool/i.test(plate),
      recent: [primaryPrinterId, ...pickedPrinters.filter((x) => x !== primaryPrinterId)].slice(0, 6),
      defaultMaterial: defaultMat,
      myMaterials: pickedMats,
      hideUnused: pickedMats.length > 0,
      slots: nextSlots,
      presetId,
      user: nextUser,
      stale: true,
    });

    useSpools.setState({ autoDeduct });
    useAppStore.getState().setWorkspace(startWs);

    try {
      localStorage.setItem(WIZARD_KEY, '1');
      localStorage.setItem(W50_BAR_KEY, hasW50 ? '1' : '0');
      window.dispatchEvent(new Event('ms:w50-bar-changed'));
    } catch {
      /* ignore storage errors */
    }
    setOpen(false);
  };

  const skip = () => {
    try {
      localStorage.setItem(WIZARD_KEY, '1');
    } catch {
      /* ignore */
    }
    setOpen(false);
  };

  if (!open) return null;

  return (
    <Dialog.Root open={open} onOpenChange={(v) => !v && skip()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Content
          data-testid="setup-wizard"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[min(740px,calc(100vh-28px))] w-[min(760px,calc(100vw-28px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-line-strong bg-surface shadow-2xl outline-none"
        >
          {/* Header & Stepper */}
          <div className="flex flex-col gap-3 border-b border-line bg-page/80 px-6 py-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/20 text-accent-hi">
                  <Ico name="sparkle" size={20} />
                </div>
                <div>
                  <Dialog.Title className="m-0 text-[16px] font-extrabold text-ink">
                    Mesh Studio 4.0 Setup Wizard
                  </Dialog.Title>
                  <Dialog.Description className="m-0 text-[12px] text-muted">
                    Configure your 3D printers, filaments, and default slicing profile in seconds.
                  </Dialog.Description>
                </div>
              </div>
              <button
                type="button"
                onClick={skip}
                className="rounded-md px-2.5 py-1 text-[12px] font-semibold text-muted hover:bg-surface-3 hover:text-ink"
              >
                Skip for now
              </button>
            </div>

            <div className="grid grid-cols-4 gap-2">
              {STEPS.map((label, i) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setStep(i)}
                  aria-current={step === i ? 'step' : undefined}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[12px] font-bold transition-colors ${
                    step === i
                      ? 'border-accent bg-accent/15 text-accent-soft'
                      : i < step
                        ? 'border-accent/40 bg-surface text-ink'
                        : 'border-line bg-surface-2/60 text-muted'
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] ${
                      step === i ? 'bg-accent text-white' : i < step ? 'bg-accent/25 text-accent-hi' : 'bg-surface-3 text-muted'
                    }`}
                  >
                    {i < step ? '✓' : i + 1}
                  </span>
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Step Body */}
          <div className="flex-1 overflow-y-auto px-6 py-4">
            {step === 0 && (
              <div className="flex flex-col gap-4">
                <div className="rounded-xl border border-accent/30 bg-accent/10 p-4">
                  <h3 className="m-0 text-[14px] font-extrabold text-ink">Welcome to Mesh Studio 4.0</h3>
                  <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-muted">
                    All-in-one 3D modeling, parametric CAD, multi-plate FDM &amp; resin slicing, PrintFins stabilizers,
                    and {IS_WEB ? 'CNC / laser toolpaths' : 'live printer monitoring'}. Pick your preferences below — you can re-run this wizard anytime from{' '}
                    <b className="text-ink">Settings</b>.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
                  <div className="flex flex-col gap-2 rounded-xl border border-line bg-page/60 p-3.5">
                    <span className="text-[12px] font-bold uppercase tracking-wider text-muted">Starting Workspace</span>
                    {(
                      [
                        ['slice', 'Slice (3D Printing)', 'Go straight to build plates, supports & slicing'],
                        ['model', 'Model (3D Studio)', 'Sculpt, edit meshes, repair & paint models'],
                        ['cad', 'CAD (Part Studio)', 'Sketch & build parametric engineering parts'],
                      ] as const
                    ).map(([id, title, sub]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setStartWs(id)}
                        aria-pressed={startWs === id}
                        className={`flex flex-col rounded-lg border px-3 py-2 text-left ${
                          startWs === id ? 'border-accent bg-accent/15' : 'border-line bg-surface hover:bg-surface-2'
                        }`}
                      >
                        <b className="text-[12.5px] text-ink">{title}</b>
                        <span className="text-[11px] text-muted">{sub}</span>
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-col gap-2 rounded-xl border border-line bg-page/60 p-3.5">
                    <span className="text-[12px] font-bold uppercase tracking-wider text-muted">Display Units</span>
                    <div className="grid grid-cols-3 gap-2">
                      {(['mm', 'cm', 'in'] as const).map((u) => (
                        <button
                          key={u}
                          type="button"
                          onClick={() => updateSettings({ units: u })}
                          aria-pressed={units === u}
                          className={`rounded-lg border px-3 py-3 text-center font-mono text-[13px] font-bold ${
                            units === u ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-ink hover:bg-surface-2'
                          }`}
                        >
                          {u}
                        </button>
                      ))}
                    </div>
                    <p className="m-0 text-[11px] text-muted">
                      3D printing standard is <b className="text-ink">mm</b> (millimetres).
                    </p>
                    <p className="m-0 mt-auto text-[11px] text-faint" title={MESH_STUDIO_ATTRIBUTION_NOTICE}>
                      {MESH_STUDIO_CREDIT}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {step === 1 && (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    placeholder="Search printers (Bambu X1C, Kobra 3, Ender, Prusa, W50…)"
                    value={printerQuery}
                    onChange={(e) => setPrinterQuery(e.target.value)}
                    className="min-w-[220px] flex-1 rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-[12.5px] outline-none focus:border-accent-hi"
                  />
                  <span className="text-[11.5px] font-semibold text-muted">
                    {pickedPrinters.length} selected · Primary: <b className="text-accent-soft">{primaryPrinter.brand} {primaryPrinter.model}</b>
                  </span>
                </div>

                <div className="flex flex-wrap gap-1">
                  {brands.map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setBrandFilter(b)}
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                        brandFilter === b ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-muted hover:text-ink'
                      }`}
                    >
                      {b}
                    </button>
                  ))}
                </div>

                <div className="grid max-h-[250px] grid-cols-2 gap-1.5 overflow-y-auto pr-1 max-sm:grid-cols-1">
                  {filteredPrinters.map((p) => {
                    const checked = pickedPrinters.includes(p.id);
                    const isPrimary = primaryPrinterId === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] ${
                          isPrimary
                            ? 'border-accent bg-accent/15'
                            : checked
                              ? 'border-accent/45 bg-surface-2'
                              : 'border-line bg-page/50 hover:bg-surface-2'
                        }`}
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePrinter(p.id)}
                            className="accent-accent"
                          />
                          <div className="min-w-0">
                            <div className="truncate font-bold text-ink">
                              {p.brand} {p.model}
                            </div>
                            <div className="font-mono text-[10.5px] text-faint">
                              {p.bed[0]}×{p.bed[1]}×{p.height} mm{p.mm ? ` · ${p.mm.kind}` : ''}
                            </div>
                          </div>
                        </label>
                        {checked && (
                          <button
                            type="button"
                            onClick={() => setPrimaryPrinterId(p.id)}
                            title="Set as primary printer"
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-bold ${
                              isPrimary ? 'bg-accent text-white' : 'border border-line text-muted hover:text-ink'
                            }`}
                          >
                            {isPrimary ? '★ Primary' : 'Set primary'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {filteredPrinters.length === 0 && (
                    <p className="col-span-2 m-0 rounded-lg border border-dashed border-line px-3 py-4 text-center text-[12px] text-muted max-sm:col-span-1" data-testid="wizard-no-printers">
                      No printers match{printerQuery.trim() ? ` “${printerQuery.trim()}”` : ''}{brandFilter !== 'All' ? ` in ${brandFilter}` : ''}.{' '}
                      <button type="button" className="font-bold text-accent-soft underline" onClick={() => { setPrinterQuery(''); setBrandFilter('All'); }}>Show all printers</button>
                    </p>
                  )}
                </div>

                {/* Primary Printer Nozzle & Plate */}
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-line bg-page/60 p-3">
                  <label className="flex flex-col gap-1 text-[11.5px] font-semibold text-muted">
                    Primary Nozzle ({primaryPrinter.model})
                    <select
                      value={nozzle}
                      onChange={(e) => setNozzle(+e.target.value)}
                      className="rounded-md border border-line bg-surface-2 px-2 py-1 text-[12.5px] text-ink"
                    >
                      {primaryPrinter.nozzles.map((n) => (
                        <option key={n} value={n}>{n} mm</option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-[11.5px] font-semibold text-muted">
                    Build Plate
                    {primaryPrinter.plates?.length ? (
                      <select
                        value={plate}
                        onChange={(e) => setPlate(e.target.value)}
                        className="rounded-md border border-line bg-surface-2 px-2 py-1 text-[12.5px] text-ink"
                      >
                        {primaryPrinter.plates.map((pl) => (
                          <option key={pl} value={pl}>{pl}</option>
                        ))}
                      </select>
                    ) : (
                      <div className="rounded-md border border-line bg-surface-2 px-2 py-1 text-[12px] text-muted">Standard Heated Bed</div>
                    )}
                  </label>
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    placeholder="Search filaments (PLA, PETG, ABS, ASA, TPU, PA-CF…)"
                    value={matQuery}
                    onChange={(e) => setMatQuery(e.target.value)}
                    className="min-w-[200px] flex-1 rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-[12.5px] outline-none focus:border-accent-hi"
                  />
                  <span className="text-[11.5px] font-semibold text-muted">
                    {pickedMats.length} active · Default: <b className="text-accent-soft">{allMaterials.find((m) => m.id === defaultMat)?.name ?? defaultMat}</b>
                  </span>
                </div>

                <div className="flex flex-wrap gap-1">
                  {matTypes.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setMatTypeFilter(t)}
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                        matTypeFilter === t ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-muted hover:text-ink'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>

                <div className="grid max-h-[290px] grid-cols-2 gap-1.5 overflow-y-auto pr-1 max-sm:grid-cols-1">
                  {filteredMaterials.map((m) => {
                    const checked = pickedMats.includes(m.id);
                    const isDef = defaultMat === m.id;
                    return (
                      <div
                        key={m.id}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] ${
                          isDef
                            ? 'border-accent bg-accent/15'
                            : checked
                              ? 'border-accent/45 bg-surface-2'
                              : 'border-line bg-page/50 hover:bg-surface-2'
                        }`}
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleMaterial(m.id)}
                            className="accent-accent"
                          />
                          <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-line-strong" style={{ background: m.color }} />
                          <div className="min-w-0">
                            <div className="truncate font-bold text-ink">{m.name}</div>
                            <div className="font-mono text-[10.5px] text-faint">
                              {m.nozzle}°C nozzle · {m.bed}°C bed
                            </div>
                          </div>
                        </label>
                        {checked && (
                          <button
                            type="button"
                            onClick={() => setDefaultMat(m.id)}
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-bold ${
                              isDef ? 'bg-accent text-white' : 'border border-line text-muted hover:text-ink'
                            }`}
                          >
                            {isDef ? '★ Default' : 'Default'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {filteredMaterials.length === 0 && (
                    <p className="col-span-2 m-0 rounded-lg border border-dashed border-line px-3 py-4 text-center text-[12px] text-muted max-sm:col-span-1" data-testid="wizard-no-filaments">
                      No filaments match{matQuery.trim() ? ` “${matQuery.trim()}”` : ''}{matTypeFilter !== 'All' ? ` in ${matTypeFilter}` : ''}.{' '}
                      <button type="button" className="font-bold text-accent-soft underline" onClick={() => { setMatQuery(''); setMatTypeFilter('All'); }}>Show all filaments</button>
                    </p>
                  )}
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-bold uppercase tracking-wider text-muted">Default Print Quality</span>
                  <div className="grid grid-cols-2 gap-1.5 max-sm:grid-cols-1">
                    {presets.map((pr) => (
                      <button
                        key={pr.id}
                        type="button"
                        onClick={() => setPresetId(pr.id)}
                        className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-[12.5px] ${
                          presetId === pr.id ? 'border-accent bg-accent/15 font-bold text-ink' : 'border-line bg-page/60 text-muted hover:bg-surface-2'
                        }`}
                      >
                        <span>{pr.label}</span>
                        <span className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-faint">{pr.style}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-2 rounded-xl border border-line bg-page/60 p-3 text-[12.5px]">
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <div>
                      <b className="text-ink">Anti-Stringing / Clean Walls</b>
                      <div className="text-[11px] text-muted">Enables infill combing, 15 mm max comb retract, outer wall wipe &amp; coasting.</div>
                    </div>
                    <input type="checkbox" checked={antiString} onChange={(e) => setAntiString(e.target.checked)} className="h-4 w-4 accent-accent" />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between gap-3 border-t border-line/60 pt-2">
                    <div>
                      <b className="text-ink">Track Filament Spool Usage</b>
                      <div className="text-[11px] text-muted">Automatically deducts estimated filament grams from your Spools inventory on export.</div>
                    </div>
                    <input type="checkbox" checked={autoDeduct} onChange={(e) => setAutoDeduct(e.target.checked)} className="h-4 w-4 accent-accent" />
                  </label>
                </div>

                <div className="rounded-xl border border-accent/35 bg-accent/10 p-3 text-[12px]">
                  <div className="font-extrabold text-ink">Ready to Slice!</div>
                  <div className="mt-1 grid grid-cols-2 gap-1 text-muted">
                    <div>Printer: <b className="text-ink">{primaryPrinter.brand} {primaryPrinter.model}</b></div>
                    <div>Nozzle: <b className="text-ink">{nozzle} mm</b></div>
                    <div>Filaments: <b className="text-ink">{pickedMats.length} selected</b></div>
                    <div>Profile: <b className="text-ink">{presets.find((x) => x.id === presetId)?.label ?? presetId}</b></div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Footer Navigation */}
          <div className="flex items-center justify-between border-t border-line bg-page/80 px-6 py-3">
            <button
              type="button"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="rounded-lg border border-line bg-surface px-4 py-1.5 text-[12.5px] font-bold text-ink hover:bg-surface-2 disabled:opacity-35"
            >
              ← Back
            </button>
            <div className="text-[11.5px] font-semibold text-faint">
              Step {step + 1} of {STEPS.length}
            </div>
            {step < STEPS.length - 1 ? (
              <button
                type="button"
                onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}
                className="rounded-lg bg-accent px-5 py-1.5 text-[12.5px] font-bold text-white hover:bg-accent-hi"
              >
                Next →
              </button>
            ) : (
              <button
                type="button"
                onClick={finish}
                data-testid="setup-wizard-finish"
                className="rounded-lg bg-accent px-5 py-1.5 text-[12.5px] font-bold text-white hover:bg-accent-hi"
              >
                Finish &amp; Start ✓
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
