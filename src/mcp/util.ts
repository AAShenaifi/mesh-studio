// Helpers shared by the design bridge's command tables (src/mcp/designBridge.ts, src/mcp/tabs/*).
import type { Workspace } from '../store/useAppStore';

export type Args = Record<string, unknown>;
export type Ops = Record<string, (a: Args) => Promise<unknown>>;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** One screen refresh, or 50 ms when the window is hidden or minimised (it then draws rarely or never). */
export const frame = () => new Promise((r) => { const t = setTimeout(() => r(null), 50); requestAnimationFrame(() => { clearTimeout(t); r(null); }); });
export const app = async () => (await import('../store/useAppStore')).useAppStore;

export const round = (v: number) => Math.round(v * 1000) / 1000;
export const r3 = (v: readonly number[]) => v.map(round);

export function toB64(buf: ArrayBuffer | Uint8Array) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export const textB64 = (s: string) => toB64(new TextEncoder().encode(s));
export const blobB64 = async (b: Blob) => toB64(await b.arrayBuffer());

export const TABS: Workspace[] = ['model', 'studio', 'cad', 'render', 'slice', 'resin', 'cam', 'draft', 'printers', 'filament'];

/** Where each tab draws (data-testid of the canvas or its wrapper); the Model view has no test id of its own. */
export const CANVAS: Partial<Record<Workspace, string>> = {
  model: '[data-testid="viewport"] canvas', cad: '[data-testid="cad-canvas"]', render: '[data-testid="render-canvas"]',
  slice: '[data-testid="slice-canvas"]', studio: '[data-testid="studio-canvas"]', resin: '[data-testid="resin-canvas"]',
  cam: '[data-testid="cam-canvas"]', draft: '[data-testid="draft-canvas"]',
};
const WORKSPACE_ROOT: Partial<Record<Workspace, string>> = {
  slice: '[data-testid="slice-workspace"]', studio: '[data-testid="studio-workspace"]', resin: '[data-testid="resin-workspace"]',
  cam: '[data-testid="cam-workspace"]', draft: '[data-testid="draft-workspace"]', render: '[data-testid="render-workspace"]',
  filament: '[data-testid="filament-workspace"]',
};

/** Switches to a tab and waits until its lazily loaded view is on screen. */
export async function showTab(tab: Workspace, maxMs = 15000) {
  if (!TABS.includes(tab)) throw new Error(`Unknown tab "${tab}". Tabs: ${TABS.join(', ')}.`);
  const a = await app();
  if (tab === 'printers' && (await import('../platform')).IS_WEB) throw new Error('The Printers tab exists only in the desktop app.');
  if (a.getState().workspace !== tab) a.getState().setWorkspace(tab);
  const sel = CANVAS[tab] ?? WORKSPACE_ROOT[tab];
  const t0 = Date.now();
  for (;;) {
    await frame();
    if (!sel) break; // Model and Printers have nothing lazy to wait for
    const el = document.querySelector(sel);
    if (el && (el as HTMLElement).offsetParent !== null) break;
    if (Date.now() - t0 > maxMs) break; // the caller reports what is missing
  }
  for (let i = 0; i < 4; i++) await frame();
}

/** PNG of whatever the given tab draws (its 3D or 2D canvas). */
export async function captureTab(tab: Workspace) {
  const sel = CANVAS[tab];
  if (!sel) throw new Error(`The ${tab} tab has no drawing area to take a picture of. Read its state instead.`);
  for (let i = 0; i < 8; i++) await frame();
  await sleep(250);
  // the slicer swaps in a separate G-code view; take whichever canvas is showing
  const host = [...document.querySelectorAll(sel), ...(tab === 'slice' ? document.querySelectorAll('[data-testid="gview-canvas"]') : [])]
    .find((e) => (e as HTMLElement).offsetParent !== null) ?? document.querySelector(sel);
  const canvas = host instanceof HTMLCanvasElement ? host : host?.querySelector('canvas');
  if (!canvas || !canvas.width) throw new Error(`The ${tab} view is not on screen yet.`);
  const url = canvas.toDataURL('image/png');
  return { mimeType: 'image/png', data: url.slice(url.indexOf(',') + 1), width: canvas.width, height: canvas.height };
}

/** Runs a job through the app's busy wrapper and turns its stored error into a thrown one. */
export async function viaApp<T>(label: string, job: () => Promise<T>): Promise<T> {
  const a = await app();
  const out = await a.getState().run(label, job);
  if (out === undefined && a.getState().error) throw new Error(a.getState().error!);
  return out as T;
}

export const num = (v: unknown, name: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number.`);
  return n;
};
export const vec3 = (v: unknown, name: string): [number, number, number] => {
  if (!Array.isArray(v) || v.length !== 3) throw new Error(`${name} must be [x, y, z].`);
  return [num(v[0], name), num(v[1], name), num(v[2], name)];
};
export const deg = (v: number) => (v * Math.PI) / 180;
export const toDeg = (v: number) => round((v * 180) / Math.PI);
