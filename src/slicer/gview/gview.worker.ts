// Parses G-code (and decodes .bgcode) off the main thread for the G-code workbench.
import { parseG, transferables, type GParsed } from './gparse';
import { decodeBgcode, isBgcode, type BgcodeFile } from './bgcode';

export type GWorkerIn = { id: number; text?: string; bytes?: ArrayBuffer };
export type GWorkerOut =
  | { id: number; type: 'progress'; f: number }
  | { id: number; type: 'done'; parsed: GParsed; text?: string; bgcode?: Omit<BgcodeFile, 'gcode'> }
  | { id: number; type: 'error'; message: string };

const post = (m: GWorkerOut, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);

self.onmessage = async (ev: MessageEvent<GWorkerIn>) => {
  const { id } = ev.data;
  try {
    let text = ev.data.text;
    let bg: Omit<BgcodeFile, 'gcode'> | undefined;
    if (text === undefined && ev.data.bytes) {
      const bytes = new Uint8Array(ev.data.bytes);
      if (isBgcode(bytes)) {
        const f = await decodeBgcode(bytes);
        text = f.gcode;
        const { gcode: _g, ...rest } = f;
        void _g;
        bg = rest;
      } else text = new TextDecoder().decode(bytes);
    }
    const parsed = parseG(text ?? '', { onProgress: (f) => post({ id, type: 'progress', f }) });
    post({ id, type: 'done', parsed, text: ev.data.text === undefined ? text : undefined, bgcode: bg }, transferables(parsed));
  } catch (e) {
    post({ id, type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
