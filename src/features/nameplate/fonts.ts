// Fonts for the name maker: the bundled Google fonts, fonts you upload, and (in Chrome / Edge) the fonts installed on your computer.
import opentype from 'opentype.js';
import { FONT_LIST, type FontGroup } from '../tools/fonts';

export interface NameFont { id: string; label: string; group: 'bundled' | 'custom' | 'system'; sub?: FontGroup; file?: string }

const custom = new Map<string, { label: string; data: ArrayBuffer }>();
const system = new Map<string, { label: string; family: string; load: () => Promise<ArrayBuffer> }>();
const cache = new Map<string, Promise<opentype.Font>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export const onFontsChanged = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

export const bundledFonts = (): NameFont[] => FONT_LIST.filter((f) => f.file).map((f) => ({ id: f.id, label: f.label, group: 'bundled', sub: f.group, file: f.file }));
export const customFonts = (): NameFont[] => [...custom].map(([id, v]) => ({ id, label: v.label, group: 'custom' }));
export const systemFonts = (): NameFont[] => [...system].map(([id, v]) => ({ id, label: v.label, group: 'system' }));
export const allNameFonts = (): NameFont[] => [...customFonts(), ...bundledFonts(), ...systemFonts()];
export const fontLabel = (id: string) => allNameFonts().find((f) => f.id === id)?.label ?? id;

function parse(buf: ArrayBuffer, what: string): opentype.Font {
  try {
    return opentype.parse(buf);
  } catch (e) {
    throw new Error(`“${what}” could not be read as a font (${e instanceof Error ? e.message : String(e)}). Use a .ttf, .otf or .woff file.`);
  }
}

/** Loads (and caches) the parsed font behind an id. */
export function loadFont(id: string): Promise<opentype.Font> {
  let p = cache.get(id);
  if (p) return p;
  p = (async () => {
    const c = custom.get(id);
    if (c) return parse(c.data.slice(0), c.label);
    const sys = system.get(id);
    if (sys) return parse(await sys.load(), sys.label);
    const b = bundledFonts().find((f) => f.id === id);
    if (!b) throw new Error('That font is not loaded in this session. Pick it again or upload the file.');
    const r = await fetch(`/fonts/${b.file}`);
    if (!r.ok) throw new Error(`Could not load the font “${b.label}” (${r.status}).`);
    return parse(await r.arrayBuffer(), b.label);
  })();
  p.catch(() => cache.delete(id));
  cache.set(id, p);
  return p;
}

/** Registers an uploaded font file. */
export async function addFontFile(file: File): Promise<string> {
  const data = await file.arrayBuffer();
  const f = parse(data.slice(0), file.name);
  const fam = f.names.fontFamily?.en ?? f.names.fullName?.en ?? file.name.replace(/\.[^.]+$/, '');
  const sub = f.names.fontSubfamily?.en;
  const label = `${fam}${sub && sub !== 'Regular' ? ` ${sub}` : ''}`;
  let id = `custom:${label}`;
  for (let i = 2; custom.has(id); i++) id = `custom:${label}#${i}`;
  custom.set(id, { label, data });
  cache.set(id, Promise.resolve(f));
  emit();
  return id;
}

interface LocalFontData { family: string; fullName: string; postscriptName: string; style: string; blob: () => Promise<Blob> }
export const canUseSystemFonts = () => typeof (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts === 'function';

/** Asks permission and lists the fonts installed on this computer. Returns how many were found. */
export async function loadSystemFonts(): Promise<number> {
  const q = (window as unknown as { queryLocalFonts?: () => Promise<LocalFontData[]> }).queryLocalFonts;
  if (!q) throw new Error('Your browser cannot list installed fonts. Use Chrome or Edge, or upload the font file instead.');
  const list = await q.call(window);
  system.clear();
  for (const f of list) {
    const id = `sys:${f.postscriptName}`;
    system.set(id, { label: f.fullName || `${f.family} ${f.style}`, family: f.family, load: async () => (await f.blob()).arrayBuffer() });
  }
  emit();
  return system.size;
}
