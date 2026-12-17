import { Ico } from '../../ui/Ico';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CloseIcon } from '../../ui/icons';
import { Button, FieldRow, NumberInput, Segmented, SwitchInput } from '../../ui/primitives';
import { PreviewCanvas } from '../imageImport/PreviewCanvas';
import { useImageImportStore } from '../imageImport/store';
import { backlitPreview } from './build';
import { buildInWorker, previewRes } from './client';
import { grayOf, makeLithophane } from './makeLitho';
import { useLithoStore } from './store';
import { isFlat, isRound, SHAPES, type Gray, type LithoMesh, type LithoSettings } from './types';

const PREVIEW_IMAGE = 700;

function Slider({ id, label, value, min, max, step, onChange, fmt }: { id: string; label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt?: (v: number) => string }) {
  return (
    <div className="py-0.5">
      <label htmlFor={id} className="flex justify-between text-xs font-semibold text-muted">
        <span>{label}</span>
        <span className="font-mono">{fmt ? fmt(value) : value}</span>
      </label>
      <input id={id} aria-label={label} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} className="w-full accent-accent-hi" />
    </div>
  );
}

function Mm({ id, label, hint, value, min, max, onCommit }: { id: string; label: string; hint?: string; value: number; min: number; max: number; onCommit: (v: number) => void }) {
  return (
    <FieldRow label={label} htmlFor={id} hint={hint}>
      <NumberInput id={id} value={value} min={min} max={max} suffix="mm" onCommit={onCommit} />
    </FieldRow>
  );
}

/** 3dp.rocks-style lithophane maker with a live 3D preview and a backlit view. */
export function LithoDialog() {
  const { open, blob, name, editId, settings: s, set, close } = useLithoStore();
  const [img, setImg] = useState<Gray | null>(null);
  const [mesh, setMesh] = useState<LithoMesh | null>(null);
  const [view, setView] = useState<'3d' | 'light'>('3d');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const token = useRef(0);
  const lightCanvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!open || !blob) return;
    let alive = true;
    setImg(null);
    setMesh(null);
    setError(null);
    grayOf(blob, PREVIEW_IMAGE)
      .then((g) => alive && setImg(g))
      .catch((e) => alive && setError(`Could not read ${name}: ${e instanceof Error ? e.message : String(e)}`));
    return () => {
      alive = false;
    };
  }, [open, blob, name]);

  // live 3D preview, coarse grid, debounced (latest wins)
  useEffect(() => {
    if (!img) return;
    const my = ++token.current;
    setWorking(true);
    const t = window.setTimeout(() => {
      buildInWorker(img, s, previewRes(s, img.h / img.w))
        .then((m) => my === token.current && (setMesh(m), setError(null)))
        .catch((e) => my === token.current && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => my === token.current && setWorking(false));
    }, 150);
    return () => window.clearTimeout(t);
  }, [img, s]);

  useEffect(() => {
    const c = lightCanvas.current;
    if (!c || !img || view !== 'light') return;
    const d = backlitPreview(img, s, 520);
    if (!d) return;
    c.width = d.width;
    c.height = d.height;
    c.getContext('2d')?.putImageData(d, 0, 0);
  }, [img, s, view]);

  const zeros = useMemo(() => (mesh ? new Uint8Array(mesh.triangles) : null), [mesh]);
  const flat = isFlat(s.shape), round = isRound(s.shape), curved = s.shape === 'outer' || s.shape === 'inner';
  const make = async () => {
    if (!blob) return;
    const o = await makeLithophane(blob, name, s, editId);
    if (o) close();
  };
  const estTris = useMemo(() => {
    if (!img) return 0;
    const w = round ? Math.PI * s.diameter : s.size + 2 * s.border;
    const h = round ? w * (img.h / img.w) : s.size * (img.h / img.w) + 2 * s.border;
    return Math.round(((w * h) / (s.resolution * s.resolution)) * 4);
  }, [img, s, round]);
  const set1 = (p: Partial<LithoSettings>) => set(p);

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content
          data-testid="litho-dialog"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-24px)] w-[min(1100px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line-strong bg-surface shadow-2xl outline-none"
          onEscapeKeyDown={(e) => {
            const a = document.activeElement;
            if (a instanceof HTMLElement && a.dataset.dirty === 'true') e.preventDefault();
          }}
        >
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <Dialog.Title className="m-0 flex min-w-0 items-center gap-2 truncate text-base font-extrabold"><Ico name="lithophane" size={19} className="shrink-0 text-accent-hi" />{editId ? 'Re-tune lithophane' : 'Lithophane maker'} · {name}</Dialog.Title>
            <Dialog.Close aria-label="Close lithophane maker" className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink">
              <CloseIcon />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Turn a photo into a lithophane: thin where the picture is bright, thick where it is dark.</Dialog.Description>
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_360px] gap-4 overflow-y-auto p-4 max-md:grid-cols-1">
            <div className="sticky top-0 flex h-[max(320px,calc(100vh-190px))] min-h-[320px] flex-col gap-2 self-start max-md:static max-md:h-auto">
              <div className="flex items-center justify-between">
                <Segmented<'3d' | 'light'> label="Preview" value={view} onChange={setView} options={[{ value: '3d', label: '3D model' }, { value: 'light', label: 'With light behind' }]} />
                <span className="text-xs text-muted" data-testid="litho-stats">
                  {mesh ? `${mesh.size.map((v) => v.toFixed(1)).join(' × ')} mm · final ≈ ${estTris.toLocaleString()} triangles${estTris > 2_000_000 ? ' (heavy: raise the mesh spacing if the app gets slow)' : ''}` : ''}
                  {working ? ' · updating…' : ''}
                </span>
              </div>
              <div className="relative min-h-[300px] flex-1 overflow-hidden rounded-ui border border-line">
                {view === '3d' ? (
                  <PreviewCanvas positions={mesh?.positions ?? null} triColor={zeros} colors={[]} base="#f3ecdc" fitKey={`${s.shape}-${s.upright}`} />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center bg-black p-3">
                    <canvas ref={lightCanvas} aria-label="Backlit preview" className="max-h-full max-w-full object-contain" />
                  </div>
                )}
                {!img && <p className="absolute inset-0 grid place-items-center text-[13px] text-muted">{error ?? 'Reading image…'}</p>}
              </div>
              {error && img && <p role="alert" className="m-0 text-xs text-err">{error}</p>}
              <p className="m-0 text-xs text-muted">Print tips: 100% infill (or many walls), white PLA, 0.1–0.12 mm layers, standing up. The backlit view is a rough guide.</p>
            </div>
            <div className="flex flex-col gap-1" data-testid="litho-settings">
              <h4 className="m-0 text-xs font-bold uppercase tracking-[0.8px] text-accent-soft">Shape</h4>
              <div className="grid grid-cols-3 gap-1">
                {SHAPES.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    data-shape={x.id}
                    aria-pressed={s.shape === x.id}
                    onClick={() => set1({ shape: x.id })}
                    className={`rounded-ui-sm border px-1.5 py-1.5 text-[11.5px] font-bold leading-tight ${s.shape === x.id ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-muted hover:text-ink'}`}
                  >
                    {x.label}
                  </button>
                ))}
              </div>

              <h4 className="m-0 mt-2 text-xs font-bold uppercase tracking-[0.8px] text-accent-soft">Size</h4>
              {round ? (
                <>
                  <Mm id="lt-dia" label={s.shape === 'lamp' ? 'Bottom diameter' : 'Diameter'} value={s.diameter} min={20} max={400} onCommit={(v) => set1({ diameter: v })} />
                  {s.shape === 'lamp' && <Mm id="lt-top" label="Top diameter" value={s.topDiameter} min={20} max={400} onCommit={(v) => set1({ topDiameter: v })} />}
                  {s.shape === 'globe' ? (
                    <Slider id="lt-open" label="Light opening at the bottom" value={s.globeOpening} min={15} max={120} step={1} fmt={(v) => `${v}°`} onChange={(v) => set1({ globeOpening: v })} />
                  ) : (
                    <Mm id="lt-band" label="Solid band top and bottom" value={s.band} min={0} max={40} onCommit={(v) => set1({ band: v })} />
                  )}
                </>
              ) : (
                <Mm id="lt-size" label="Picture width" hint="Height follows the picture" value={s.size} min={10} max={400} onCommit={(v) => set1({ size: v })} />
              )}
              {!round && <Mm id="lt-border" label="Frame width" value={s.border} min={0} max={30} onCommit={(v) => set1({ border: v })} />}
              {curved && <Slider id="lt-curve" label="Curve" value={s.curve} min={10} max={350} step={5} fmt={(v) => `${v}°`} onChange={(v) => set1({ curve: v })} />}

              <h4 className="m-0 mt-2 text-xs font-bold uppercase tracking-[0.8px] text-accent-soft">Thickness</h4>
              <Mm id="lt-max" label="Thickest (dark)" value={s.maxThickness} min={0.5} max={20} onCommit={(v) => set1({ maxThickness: v, frameThickness: Math.max(v, s.frameThickness === s.maxThickness ? v : s.frameThickness) })} />
              <Mm id="lt-min" label="Thinnest (bright)" value={s.minThickness} min={0.2} max={10} onCommit={(v) => set1({ minThickness: v })} />
              {(!round || s.band > 0) && <Mm id="lt-frame" label="Frame thickness" value={s.frameThickness} min={0.5} max={30} onCommit={(v) => set1({ frameThickness: v })} />}

              <h4 className="m-0 mt-2 text-xs font-bold uppercase tracking-[0.8px] text-accent-soft">Picture</h4>
              <Slider id="lt-bright" label="Brightness" value={s.brightness} min={-100} max={100} step={1} onChange={(v) => set1({ brightness: v })} />
              <Slider id="lt-contrast" label="Contrast" value={s.contrast} min={-100} max={100} step={1} onChange={(v) => set1({ contrast: v })} />
              <Slider id="lt-gamma" label="Gamma" value={s.gamma} min={0.3} max={3} step={0.05} fmt={(v) => v.toFixed(2)} onChange={(v) => set1({ gamma: v })} />
              <FieldRow label="Negative" htmlFor="lt-neg" hint="Bright parts become thick">
                <SwitchInput id="lt-neg" checked={s.negative} onChange={(v) => set1({ negative: v })} />
              </FieldRow>
              <FieldRow label="Mirror" htmlFor="lt-mirror">
                <SwitchInput id="lt-mirror" checked={s.mirror} onChange={(v) => set1({ mirror: v })} />
              </FieldRow>

              {flat && (
                <>
                  <h4 className="m-0 mt-2 text-xs font-bold uppercase tracking-[0.8px] text-accent-soft">Extras</h4>
                  <FieldRow label="Stand upright" htmlFor="lt-upright" hint="Best print quality">
                    <SwitchInput id="lt-upright" checked={s.upright} onChange={(v) => set1({ upright: v })} />
                  </FieldRow>
                  {s.upright && <Mm id="lt-stand" label="Foot depth" hint="0 = no foot" value={s.stand} min={0} max={60} onCommit={(v) => set1({ stand: v })} />}
                  <FieldRow label="Hanger hole" htmlFor="lt-hanger">
                    <SwitchInput id="lt-hanger" checked={s.hanger} onChange={(v) => set1({ hanger: v })} />
                  </FieldRow>
                  {s.hanger && <Mm id="lt-hd" label="Hole diameter" value={s.hangerDiameter} min={1} max={20} onCommit={(v) => set1({ hangerDiameter: v })} />}
                </>
              )}

              <h4 className="m-0 mt-2 text-xs font-bold uppercase tracking-[0.8px] text-accent-soft">Quality</h4>
              <Slider id="lt-res" label="Detail (mesh spacing)" value={s.resolution} min={0.1} max={1} step={0.05} fmt={(v) => `${v.toFixed(2)} mm`} onChange={(v) => set1({ resolution: v })} />
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
            <Button
              variant="ghost"
              onClick={() => {
                if (!blob) return;
                close();
                useImageImportStore.getState().openFor(blob, name);
              }}
            >
              Use as outline / relief instead
            </Button>
            <div className="flex gap-2">
              <Dialog.Close asChild>
                <Button variant="ghost">Cancel</Button>
              </Dialog.Close>
              <Button variant="primary" data-testid="litho-make" disabled={!img} onClick={() => void make()}>
                {editId ? 'Update lithophane' : 'Make lithophane'}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
