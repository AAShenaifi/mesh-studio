import JSZip from 'jszip';
import { saveBlob, safeName } from '../features/export/writers';
import { useCadStore } from './cadStore';
import { repairCad, stepOfCad } from './engine/client';
import { flatToDxf, flatToSvg } from './sheetDxf';

/** DXF of a sheet-metal part's flat pattern (the first one when no id is given). */
export function exportFlatDxf(id?: string): string | null {
  const s = useCadStore.getState();
  const flats = s.build?.flats ?? {};
  const key = id ?? Object.keys(flats)[0];
  const flat = key ? flats[key] : undefined;
  if (!flat) {
    useCadStore.setState({ buildError: 'There is no sheet-metal part to flatten yet.' });
    return null;
  }
  const name = s.doc.features.find((f) => f.id === key)?.name ?? 'flat';
  const text = flatToDxf(flat, name);
  saveBlob(`${safeName(s.doc.name)}-${safeName(name)}-flat.dxf`, text, 'image/vnd.dxf');
  return text;
}

/** SVG of a sheet-metal part's flat pattern (the first one when no id is given). */
export function exportFlatSvg(id?: string): string | null {
  const s = useCadStore.getState();
  const flats = s.build?.flats ?? {};
  const key = id ?? Object.keys(flats)[0];
  const flat = key ? flats[key] : undefined;
  if (!flat) {
    useCadStore.setState({ buildError: 'There is no sheet-metal part to flatten yet.' });
    return null;
  }
  const name = s.doc.features.find((f) => f.id === key)?.name ?? 'flat';
  const text = flatToSvg(flat, name);
  saveBlob(`${safeName(s.doc.name)}-${safeName(name)}-flat.svg`, text, 'image/svg+xml');
  return text;
}

/** One STEP file per configuration, zipped. */
export async function exportConfigurations(): Promise<string[]> {
  const s = useCadStore.getState();
  const configs = s.doc.configs ?? [];
  if (!configs.length) {
    useCadStore.setState({ buildError: 'Add a configuration first.' });
    return [];
  }
  useCadStore.setState({ building: true });
  try {
    const zip = new JSZip();
    const names: string[] = [];
    for (const c of configs) {
      const r = await stepOfCad({ ...s.doc, activeConfig: c.name });
      const file = `${safeName(s.doc.name)}-${safeName(c.name)}.step`;
      zip.file(file, r.step);
      names.push(file);
    }
    saveBlob(`${safeName(s.doc.name)}-configurations.zip`, await zip.generateAsync({ type: 'blob' }), 'application/zip');
    return names;
  } catch (e) {
    useCadStore.setState({ buildError: e instanceof Error ? e.message : String(e) });
    return [];
  } finally {
    useCadStore.setState({ building: false });
  }
}

/** Re-attaches broken face / edge / sketch-plane references to the nearest matching geometry. */
export async function repairReferences(): Promise<number> {
  const s = useCadStore.getState();
  useCadStore.setState({ building: true });
  try {
    const res = await repairCad(s.doc);
    if (res.repairs > 0) useCadStore.getState().setDoc('Repair references', { ...s.doc, features: res.doc.features });
    useCadStore.setState({ repairNote: res.repairs ? `Re-attached ${res.repairs} reference${res.repairs === 1 ? '' : 's'}.` : 'No reference could be re-attached.' });
    return res.repairs;
  } catch (e) {
    useCadStore.setState({ buildError: e instanceof Error ? e.message : String(e) });
    return 0;
  } finally {
    useCadStore.setState({ building: false });
  }
}
