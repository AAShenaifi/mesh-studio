import { buildLitho } from './build';
import type { Gray, LithoSettings } from './types';

self.onmessage = (e: MessageEvent<{ id: number; img: Gray; s: LithoSettings; res?: number }>) => {
  const { id, img, s, res } = e.data;
  try {
    const m = buildLitho(img, s, res);
    (self as unknown as Worker).postMessage({ id, ok: true, result: m }, [m.positions.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
