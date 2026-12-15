// Saved text / logo presets: the current text settings under a name, kept in this browser.
import { Ico } from '../../ui/Ico';
import { useState } from 'react';
import { safeStorage } from '../../settings/safeStorage';
import { useAppStore } from '../../store/useAppStore';
import { Button } from '../../ui/primitives';
import { useTextStore, type TextSettings } from './surfaceText';

const KEY = 'mesh-studio:text-presets';
const FIELDS = ['text', 'font', 'size', 'mode', 'depth', 'rotation', 'source', 'svg', 'svgWidth', 'imgThreshold', 'imgInvert', 'outline', 'arc', 'wrap'] as const;
type Stored = Pick<TextSettings, (typeof FIELDS)[number]> & { image?: { name: string; dataUrl: string } | null };
export interface Preset { name: string; settings: Stored }

export function loadPresets(): Preset[] {
  try {
    const v = JSON.parse(safeStorage.getItem(KEY) as string ?? '[]');
    return Array.isArray(v) ? v.filter((p) => p && typeof p.name === 'string' && p.settings) : [];
  } catch {
    return [];
  }
}
function store(list: Preset[]) {
  safeStorage.setItem(KEY, JSON.stringify(list));
}

const toDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(b); });

export async function savePreset(name: string): Promise<Preset[]> {
  const t = useTextStore.getState();
  const settings = Object.fromEntries(FIELDS.map((f) => [f, t[f]])) as Stored;
  if (t.source === 'image' && t.image) {
    if (t.image.blob.size > 1_500_000) throw new Error('The picture is too large to keep in a preset (over 1.5 MB).');
    settings.image = { name: t.image.name, dataUrl: await toDataUrl(t.image.blob) };
  }
  const list = [...loadPresets().filter((p) => p.name !== name), { name, settings }];
  store(list);
  return list;
}

export async function applyPreset(p: Preset) {
  const { image, ...rest } = p.settings;
  const patch: Partial<TextSettings> = { ...rest };
  if (image) patch.image = { name: image.name, blob: await (await fetch(image.dataUrl)).blob() };
  useTextStore.getState().set(patch);
}

export function deletePreset(name: string): Preset[] {
  const list = loadPresets().filter((p) => p.name !== name);
  store(list);
  return list;
}

export function TextPresets() {
  const [list, setList] = useState(loadPresets);
  const [name, setName] = useState('');
  const [pick, setPick] = useState('');
  const chosen = list.find((p) => p.name === pick) ?? list[0];
  const msg = (m: string) => useAppStore.getState().setReady(m);
  return (
    <div className="mt-1 flex flex-col gap-1 rounded-md border border-line px-2 py-1.5" data-testid="text-presets">
      <b className="text-[12px] uppercase tracking-[0.5px] text-muted">Presets</b>
      {list.length > 0 && (
        <div className="flex gap-1">
          <select aria-label="Saved presets" value={chosen?.name ?? ''} onChange={(e) => setPick(e.target.value)} className="min-w-0 flex-1 rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px]">
            {list.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
          </select>
          <Button onClick={() => chosen && void applyPreset(chosen).then(() => msg(`Preset “${chosen.name}” loaded`))}>Load</Button>
          <Button variant="ghost" onClick={() => chosen && setList(deletePreset(chosen.name))} aria-label="Delete preset"><Ico name="close" size={14} /></Button>
        </div>
      )}
      <div className="flex gap-1">
        <input aria-label="Preset name" placeholder="Name, e.g. Logo stamp" value={name} onChange={(e) => setName(e.target.value)} className="min-w-0 flex-1 rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px]" />
        <Button
          disabled={!name.trim()}
          onClick={() =>
            void savePreset(name.trim())
              .then((l) => { setList(l); setPick(name.trim()); msg(`Preset “${name.trim()}” saved`); setName(''); })
              .catch((e) => useAppStore.getState().setNotice(e instanceof Error ? e.message : String(e)))
          }
        >
          Save
        </Button>
      </div>
    </div>
  );
}
