/// <reference lib="webworker" />
// CAD kernel worker: OpenCascade (replicad build, LGPL-2.1) loaded once, documents rebuilt on request.
import opencascade from 'replicad-opencascadejs';
import wasmUrl from 'replicad-opencascadejs/wasm?url';
import * as r from 'replicad';
import { buildDoc, type BuildSnapshot, type LastGood } from './build';
import { brepToShape, stlToSolid } from './meshSolid';

const cache = new Map<string, BuildSnapshot>();
const lastGood = new Map<string, LastGood>();
import type { CadDoc } from '../types';

let ready: Promise<void> | null = null;
function init() {
  ready ??= (opencascade as unknown as (o: Record<string, unknown>) => Promise<unknown>)({ locateFile: () => wasmUrl }).then((oc) => {
    r.setOC(oc as never);
  });
  return ready;
}

const importCache = new Map<string, r.Shape3D>();
async function loadImports(doc: CadDoc) {
  const out = new Map<string, r.Shape3D>();
  for (const f of doc.features) {
    if (f.type !== 'import') continue;
    const key = `${f.id}:${f.data.length}:${f.data.slice(0, 64)}`;
    let s = importCache.get(key);
    if (!s) {
      const bin = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      const fmt = f.format ?? (/\.stl$/i.test(f.fileName) ? 'stl' : 'step'); // older docs: infer from the name
      s = fmt === 'stl' ? stlToSolid(bin)
        : fmt === 'brep' ? brepToShape(new TextDecoder().decode(bin))
        : (await r.importSTEP(new Blob([bin])) as r.Shape3D);
      importCache.set(key, s);
    }
    out.set(f.id, s);
  }
  return out;
}

const fonts = new Set<string>();
async function loadFonts(doc: CadDoc) {
  for (const f of doc.features) {
    if (f.type !== 'text' || fonts.has(f.font)) continue;
    try {
      const res = await fetch(`/fonts/${f.font}.ttf`);
      if (!res.ok) continue;
      await r.loadFont(await res.arrayBuffer(), f.font);
      fonts.add(f.font);
    } catch {
      /* missing font: the feature reports it */
    }
  }
  return fonts;
}

function transferables(v: unknown, out: Transferable[] = []): Transferable[] {
  if (ArrayBuffer.isView(v)) out.push(v.buffer as ArrayBuffer);
  else if (Array.isArray(v)) v.forEach((x) => transferables(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => transferables(x, out));
  return [...new Set(out)];
}

self.onmessage = async (e: MessageEvent<{ id: number; type: 'build' | 'step' | 'repair' | 'curvature'; doc: CadDoc; tolerance?: number; names?: string[] }>) => {
  const { id, type, doc } = e.data;
  const post = (msg: Record<string, unknown>) => (self as unknown as Worker).postMessage({ id, ...msg }, transferables(msg));
  try {
    await init();
    const imports = await loadImports(doc);
    await loadFonts(doc);
    if (type === 'build') {
      const res = buildDoc(r, doc, { tolerance: e.data.tolerance, imports, fonts, cache, lastGood });
      post({ ok: true, result: res });
      return;
    }
    if (type === 'repair') {
      // the refs in this copy of the document are re-attached in place
      const res = buildDoc(r, doc, { imports, fonts, repair: true, lastGood });
      post({ ok: true, result: { doc, repairs: res.repairs ?? 0, errors: res.errors } });
      return;
    }
    if (type === 'curvature') {
      const res = buildDoc(r, doc, { tolerance: e.data.tolerance, imports, fonts, cache, lastGood, curvature: true });
      post({ ok: true, result: res.curv ?? [] });
      return;
    }
    const res = buildDoc(r, doc, { keepShapes: true, imports, fonts, cache });
    const shapes = res.shapes ?? [];
    if (!shapes.length) throw new Error('Nothing to export: the part has no solid yet.');
    const blob = r.exportSTEP(shapes.map((s, i) => ({ shape: s, name: shapes.length > 1 ? `${doc.name} ${i + 1}` : doc.name, color: doc.color })), { unit: 'MM' as never });
    post({ ok: true, result: { step: await blob.text(), errors: res.errors } });
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
