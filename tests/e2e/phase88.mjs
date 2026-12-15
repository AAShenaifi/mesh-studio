// Phase 88: files from other CAD programs (SolidWorks .sldprt, Inventor .ipt, …) are recognised and the message says
// what to export instead (STEP / STL), rather than a bare "unsupported file"; the file picker offers them.
import { launch, ok, finish } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const open = (files) => page.evaluate(async (files) => {
  const m = await import('/src/loaders/openFiles.ts');
  const list = files.map((f) => new File([f.body], f.name));
  const ms = window.__meshStudio;
  ms.app.getState().dismissError();
  ms.scene.setState({ objects: [], selectedIds: [] });
  await m.openFiles(list);
  return { error: ms.app.getState().error ?? '', n: ms.scene.getState().objects.length };
}, files);
const TRI = 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\nendloop\nendfacet\nendsolid t\n';

let r = await open([{ name: 'bracket.SLDPRT', body: 'not really a solidworks file' }]);
ok(/SolidWorks part file/.test(r.error), `a .sldprt says it is a SolidWorks part (${r.error.slice(0, 90)}…)`);
ok(/STEP/.test(r.error) && /Save As/.test(r.error), 'and tells you to Save As STEP');
ok(r.n === 0, 'nothing is added to the scene');

r = await open([{ name: 'frame.sldasm', body: 'x' }]);
ok(/SolidWorks assembly/.test(r.error), 'a .sldasm is recognised as an assembly');
r = await open([{ name: 'gear.ipt', body: 'x' }]);
ok(/Inventor/.test(r.error) && /STEP/.test(r.error), 'Inventor parts are recognised too');
r = await open([{ name: 'mystery.xyz', body: 'x' }]);
ok(/Unsupported file/.test(r.error), 'an unknown file still gets the plain unsupported message');

// a good file dropped together with a SolidWorks file still loads, and the hint is shown
r = await open([{ name: 'tri.stl', body: TRI }, { name: 'part.sldprt', body: 'x' }]);
ok(r.n === 1, 'the STL next to it still loads');
ok(/SolidWorks/.test(r.error), 'and the SolidWorks hint is shown for the other file');

// the picker offers the CAD extensions
const accept = await page.evaluate(async () => { const m = await import('/src/loaders/formats.ts'); return m.NATIVE_CAD_ACCEPT; });
ok(accept.includes('.sldprt') && accept.includes('.ipt'), 'the file picker lists .sldprt and other CAD formats');

await finish(browser, problems);
