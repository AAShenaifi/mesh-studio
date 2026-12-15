// Client side of the IGES → exact STEP converter. Spawns the opencascade.js worker lazily
// (its ~65 MB Wasm loads only on first use) and returns the STEP file bytes.
let worker: Worker | null = null;
let seq = 0;

/** Convert an IGES file (bytes) to a STEP file (bytes) using the full OpenCascade kernel. */
export function igesToStep(data: ArrayBuffer): Promise<ArrayBuffer> {
  worker ??= new Worker(new URL('./igesToStep.worker.ts', import.meta.url), { type: 'module', name: 'opencascade-iges' });
  const w = worker;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const onMsg = (e: MessageEvent<{ id: number; ok: boolean; step?: ArrayBuffer; error?: string }>) => {
      if (e.data.id !== id) return;
      w.removeEventListener('message', onMsg);
      if (e.data.ok) resolve(e.data.step!);
      else reject(new Error(e.data.error));
    };
    w.addEventListener('message', onMsg);
    w.onerror = (ev) => {
      reject(new Error(`The IGES converter failed: ${ev.message || 'unknown error'}`));
      worker?.terminate();
      worker = null;
    };
    w.postMessage({ id, data }, [data]);
  });
}
