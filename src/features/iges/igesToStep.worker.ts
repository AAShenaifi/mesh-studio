/// <reference lib="webworker" />
// IGES → exact STEP conversion with the full OpenCascade kernel (opencascade.js, LGPL-2.1,
// local Wasm). The main replicad kernel has no IGES reader, so IGES was previously imported
// as a tessellated mesh. Here the full kernel reads the IGES B-rep and re-writes it as STEP;
// the caller then feeds that STEP to replicad's exact importSTEP. The two kernels only ever
// exchange STEP bytes — never in-memory shapes — so their OpenCascade versions need not match.
//
// This worker (and its ~65 MB Wasm) is created lazily, only when the first IGES file is imported.
/* eslint-disable @typescript-eslint/no-explicit-any */
// @ts-expect-error — opencascade.js ships no type declarations
import ocFactory from 'opencascade.js/dist/opencascade.wasm.js';
import wasmUrl from 'opencascade.js/dist/opencascade.wasm.wasm?url';

let ocPromise: Promise<any> | null = null;

self.onmessage = async (e: MessageEvent<{ id: number; data: ArrayBuffer }>) => {
  const { id, data } = e.data;
  try {
    ocPromise ??= new (ocFactory as any)({ locateFile: (p: string) => (p.endsWith('.wasm') ? wasmUrl : p) });
    const oc = await ocPromise;
    const RetDone = oc.IFSelect_ReturnStatus.IFSelect_RetDone;
    oc.IGESControl_Controller.Init();

    // Relative names resolve against the MEMFS working directory; a leading "/" tripped the
    // in-browser build's writer (it reported an FS error), while relative names work in both.
    const inName = `in_${id}.iges`;
    const outName = `out_${id}.step`;
    oc.FS.writeFile(inName, new Uint8Array(data));
    let reader: any, writer: any, shape: any;
    try {
      reader = new oc.IGESControl_Reader_1();
      if (reader.ReadFile(inName) !== RetDone) throw new Error('OpenCascade could not read the IGES file.');
      reader.TransferRoots();
      if (reader.NbShapes() < 1) throw new Error('The IGES file contains no transferable geometry.');
      shape = reader.OneShape();
      if (!shape || shape.IsNull()) throw new Error('The IGES file produced an empty shape.');

      writer = new oc.STEPControl_Writer_1();
      if (writer.Transfer(shape, oc.STEPControl_StepModelType.STEPControl_AsIs, true) !== RetDone)
        throw new Error('OpenCascade could not translate the IGES geometry to STEP.');
      if (writer.Write(outName) !== RetDone) throw new Error('OpenCascade could not write the STEP output.');

      const step = oc.FS.readFile(outName) as Uint8Array;
      const buf = step.buffer.slice(step.byteOffset, step.byteOffset + step.byteLength) as ArrayBuffer;
      (self as unknown as Worker).postMessage({ id, ok: true, step: buf }, [buf]);
    } finally {
      try { reader?.delete?.(); } catch { /* ignore */ }
      try { writer?.delete?.(); } catch { /* ignore */ }
      try { shape?.delete?.(); } catch { /* ignore */ }
      try { oc.FS.unlink(inName); } catch { /* ignore */ }
      try { oc.FS.unlink(outName); } catch { /* ignore */ }
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
