// Phase 67: Video Sequence Editor — strips (colour, text, image, image sequence, movie, scene, sound,
// adjustment), editing (add, cut with K, trim handles, drag between channels, snapping, mute / lock,
// multi-select, duplicate, ripple delete, undo), effects (cross, gamma cross, wipe, add / multiply /
// alpha over blends), transform, speed, colour balance, opacity / volume fades, audio mix, preview
// playback and export (WebM / MP4 containers parsed, PNG frames), save / load.
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);
const near = (a, b, eps) => Math.abs(a - b) <= eps;
const TMP = mkdtempSync(join(tmpdir(), 'p67-'));

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(400);
await S((st) => {
  const s = st.useStudio.getState();
  st.useStudio.setState({ doc: { ...s.doc, objects: [], compositor: undefined, sequencer: undefined }, selected: [], active: null, past: [] });
  st.addPrimitive('cube');
  st.addLight('sun');
  st.addCamera();
  const d = st.useStudio.getState().doc;
  st.useStudio.getState().commit('r', { doc: { ...d, render: { ...d.render, engine: 'raster', width: 160, height: 90, scale: 100, transparent: false }, timeline: { ...d.timeline, start: 1, end: 48, fps: 24, frame: 1 } } });
});
// helpers in the page
await page.evaluate(async () => {
  const st = await window.__meshStudio.studio();
  window.__vt = {
    async px(frame, x, y) {
      const doc = st.useStudio.getState().doc;
      const c = await st.sequencer.renderSeqFrame(doc, frame, 160, 90);
      return Array.from(c.getContext('2d').getImageData(x, y, 1, 1).data);
    },
    async frame(frame, w = 160, h = 90) {
      const doc = st.useStudio.getState().doc;
      const c = await st.sequencer.renderSeqFrame(doc, frame, w, h);
      return c.getContext('2d').getImageData(0, 0, w, h).data;
    },
    seq: () => st.useStudio.getState().doc.sequencer,
    strip: (name) => st.useStudio.getState().doc.sequencer.strips.find((s) => s.name === name),
    wav(seconds, freq, amp) {
      const rate = 48000, n = Math.round(seconds * rate);
      const b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
      const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * amp * 32767), true);
      return new File([b], 'tone.wav', { type: 'audio/wav' });
    },
    async png(color, w = 80, h = 45, name = 'img.png') {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      return new File([blob], name, { type: 'image/png' });
    },
  };
});
const P = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, window.__vt, a); }, [fn.toString(), arg]);

// ================= open the editor, add strips from the menu
await page.click('[data-testid=toggle-sequencer]');
await page.waitForSelector('[data-testid=seq-editor]');
ok(await page.isVisible('[data-testid=seq-preview]') && await page.isVisible('[data-testid=seq-timeline]'), 'Video editor: preview monitor and channel timeline');
await page.click('[data-testid=seq-add]');
await page.click('[data-testid=seq-add-color]');
let seq = await P((st, T) => T.seq());
ok(seq.strips.length === 1 && seq.strips[0].type === 'color' && seq.strips[0].channel === 1 && seq.strips[0].start === 1 && seq.strips[0].length === 25, 'Add ▸ Color puts a 25-frame colour strip at the playhead on channel 1');
ok((await page.$$('[data-strip]')).length === 1 && await page.isVisible('[data-testid=seq-props]'), 'strip drawn on the timeline, its properties in the sidebar');
// colour through the sidebar, check the preview pixels
await page.fill('[data-testid=seq-color]', '#ff0000');
await page.waitForTimeout(300);
let p = await P(async (st, T) => T.px(5, 80, 45));
ok(p[0] === 255 && p[1] === 0 && p[2] === 0, `colour strip renders its colour (${p.slice(0, 3)})`);
await page.waitForFunction(() => document.querySelector('[data-testid=seq-preview]')?.dataset.frame !== undefined);
const mon = await page.evaluate(() => { const c = document.querySelector('[data-testid=seq-preview]'); const d = c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data; return [c.width, d[0], d[1]]; });
ok(mon[0] === 160 && mon[1] === 255 && mon[2] === 0, 'preview monitor shows the frame');

// ================= cut with K at the playhead
await page.fill('[data-testid=seq-frame]', '11');
await page.press('[data-testid=seq-frame]', 'Enter');
await page.hover('[data-testid=seq-timeline]');
await page.keyboard.press('k');
seq = await P((st, T) => T.seq());
const halves = seq.strips.map((s) => [s.start, s.length]).sort((a, b) => a[0] - b[0]);
ok(seq.strips.length === 2 && halves[0].join() === '1,10' && halves[1].join() === '11,15', `K cuts the strip at frame 11 into 1–10 and 11–25 (${JSON.stringify(halves)})`);
await page.keyboard.press('Control+z');
ok((await P((st, T) => T.seq().strips.length)) === 1, 'undo restores the uncut strip');
// model-level cut keeps the source in sync (movie at speed 2)
const cutM = await S((st) => {
  const M = st.sequencer.model;
  let d = M.emptySequencer(1, 100);
  const s = M.newStrip('movie', { start: 5, length: 20, offset: 3, speed: 2 });
  d = M.addStrip(d, s);
  const r = M.cutStrips(d, null, 12);
  const [a, b] = r.seq.strips;
  return { a: [a.start, a.length, a.offset], b: [b.start, b.length, b.offset], srcA: M.sourceFrame(a, 11), srcB: M.sourceFrame(b, 12), srcOrig: M.sourceFrame(s, 12) };
});
ok(cutM.a.join() === '5,7,3' && cutM.b.join() === '12,13,17' && cutM.srcB === cutM.srcOrig, `cut movie at speed 2: halves ${cutM.a} / ${cutM.b}, frame 12 still shows source frame ${cutM.srcB}`);

// ================= trim handles, drag to another channel, snapping, multi-select
await S((st) => { const s = st.useStudio.getState(); s.commit('c', { doc: { ...s.doc, sequencer: { ...s.doc.sequencer, strips: [] } } }); st.sequencer.useSeqUI.setState({ frame: 1, ppf: 8, scroll: 0, selected: [] }); });
const mk = async (p) => S((st, p) => { st.sequencer.useSeqUI.setState({ frame: p.start }); return st.sequencer.addNewStrip(p.type, p); }, p);
const idA = await mk({ type: 'color', start: 1, length: 19, color: '#ff0000', name: 'A', channel: 1 });
const idB = await mk({ type: 'color', start: 11, length: 20, color: '#0000ff', name: 'B', channel: 2 });
await page.waitForTimeout(150);
const boxB = await page.locator(`[data-strip="${idB}"]`).boundingBox();
// right handle of B: drag 5 frames (40 px) right
await page.mouse.move(boxB.x + boxB.width - 2, boxB.y + boxB.height / 2);
await page.mouse.down();
await page.mouse.move(boxB.x + boxB.width - 2 + 40, boxB.y + boxB.height / 2, { steps: 6 });
await page.mouse.up();
let B = await P((st, T) => T.strip('B'));
ok(B.start === 11 && B.length === 25, `right trim handle extends B by 5 frames (length ${B.length})`);
// left handle: drag 2 frames right
let bb = await page.locator(`[data-strip="${idB}"]`).boundingBox();
await page.mouse.move(bb.x + 2, bb.y + bb.height / 2);
await page.mouse.down();
await page.mouse.move(bb.x + 2 + 16, bb.y + bb.height / 2, { steps: 4 });
await page.mouse.up();
B = await P((st, T) => T.strip('B'));
ok(B.start === 13 && B.length === 23, `left trim handle: start ${B.start}, length ${B.length}`);
await page.keyboard.press('Control+z');
await page.keyboard.press('Control+z');
B = await P((st, T) => T.strip('B'));
ok(B.start === 11 && B.length === 20, 'trims undo');
// drag B up one channel and 3 frames right (snap off)
await page.click('[data-testid=seq-snap]');
bb = await page.locator(`[data-strip="${idB}"]`).boundingBox();
await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
await page.mouse.down();
await page.mouse.move(bb.x + bb.width / 2 + 24, bb.y + bb.height / 2 - 34, { steps: 8 });
await page.mouse.up();
B = await P((st, T) => T.strip('B'));
ok(B.channel === 3 && B.start === 14, `dragging moves B to channel ${B.channel}, frame ${B.start}`);
// with snapping, a drag that ends 1 frame off A's end snaps onto it
await page.click('[data-testid=seq-snap]');
bb = await page.locator(`[data-strip="${idB}"]`).boundingBox();
await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
await page.mouse.down();
await page.mouse.move(bb.x + bb.width / 2 + 8 * 5, bb.y + bb.height / 2, { steps: 8 });
await page.mouse.up();
B = await P((st, T) => T.strip('B'));
ok(B.start === 20, `snapping lands B's start on A's end (frame ${B.start})`);
// put B back (frame 11, channel 2)
await S((st, id) => st.sequencer.patchStrip(id, { start: 11, channel: 2 }), idB);

// ================= cross fade at the midpoint, gamma cross, wipe (effects through the UI)
const ba = await page.locator(`[data-strip="${idA}"]`).boundingBox();
bb = await page.locator(`[data-strip="${idB}"]`).boundingBox();
await page.mouse.click(ba.x + 20, ba.y + 10);
await page.keyboard.down('Shift');
await page.mouse.click(bb.x + bb.width - 30, bb.y + 10);
await page.keyboard.up('Shift');
ok((await S((st) => st.sequencer.useSeqUI.getState().selected.length)) === 2, 'Shift+click selects a second strip');
await page.click('[data-testid=seq-add-effect]');
await page.click('[data-testid=seq-effect-cross]');
seq = await P((st, T) => T.seq());
const fx = seq.strips.find((s) => s.type === 'effect');
ok(fx && fx.start === 11 && fx.length === 9 && fx.channel === 3, `Cross effect spans the overlap 11–19 on channel ${fx?.channel}`);
p = await P(async (st, T) => T.px(15, 80, 45));
ok(near(p[0], 127.5, 1) && p[1] === 0 && near(p[2], 127.5, 1), `cross fade at its midpoint (frame 15) is a 50/50 mix: (${p.slice(0, 3)})`);
const ends = await P(async (st, T) => [await T.px(11, 80, 45), await T.px(19, 80, 45), await T.px(5, 80, 45), await T.px(25, 80, 45)]);
ok(ends[0][0] > ends[0][2] && ends[1][2] > ends[1][0] && ends[2].slice(0, 3).join() === '255,0,0' && ends[3].slice(0, 3).join() === '0,0,255', 'the fade runs from A to B; outside it each strip shows alone');
await S((st, id) => st.sequencer.patchStrip(id, { effect: { ...st.useStudio.getState().doc.sequencer.strips.find((s) => s.id === id).effect, kind: 'gammacross' } }), fx.id);
p = await P(async (st, T) => T.px(15, 80, 45));
ok(near(p[0], 188, 2) && near(p[2], 188, 2), `gamma cross mixes in linear light (${p.slice(0, 3)} ≈ sRGB of 0.5)`);
await S((st, id) => st.sequencer.patchStrip(id, { effect: { ...st.useStudio.getState().doc.sequencer.strips.find((s) => s.id === id).effect, kind: 'wipe' } }), fx.id);
const wipe = await P(async (st, T) => [await T.px(15, 10, 45), await T.px(15, 150, 45), await T.px(12, 150, 45)]);
ok(wipe[0][2] === 255 && wipe[1][0] === 255 && wipe[2][0] === 255, `wipe: half way, one side shows B and the other A (${wipe[0].slice(0, 3)} | ${wipe[1].slice(0, 3)})`);
await S((st, id) => { st.sequencer.selectStrips([id]); st.sequencer.deleteSelected(); }, fx.id);

// ================= blend modes and opacity
const blends = await S(async (st, ids) => {
  const T = window.__vt;
  const out = {};
  st.sequencer.patchStrip(ids.b, { color: '#00ff00', blend: 'add' });
  out.add = await T.px(15, 80, 45);
  st.sequencer.patchStrip(ids.a, { color: '#808080' });
  st.sequencer.patchStrip(ids.b, { color: '#ff8000', blend: 'multiply' });
  out.mul = await T.px(15, 80, 45);
  st.sequencer.patchStrip(ids.b, { color: '#0000ff', blend: 'alphaover', opacity: 0.5 });
  out.over = await T.px(15, 80, 45);
  st.sequencer.patchStrip(ids.b, { blend: 'subtract', opacity: 1, color: '#404040' });
  out.sub = await T.px(15, 80, 45);
  st.sequencer.patchStrip(ids.b, { blend: 'alphaover', opacity: 1 });
  st.sequencer.patchStrip(ids.a, { color: '#ff0000' });
  return out;
}, { a: idA, b: idB });
ok(blends.add.slice(0, 3).join() === '255,255,0', `Add blend: red + green = yellow (${blends.add.slice(0, 3)})`);
ok(near(blends.mul[0], 128, 1) && near(blends.mul[1], 64, 1) && blends.mul[2] === 0, `Multiply blend: grey × orange (${blends.mul.slice(0, 3)})`);
ok(near(blends.over[0], 64, 1) && near(blends.over[2], 191.5, 1), `Alpha Over at opacity 0.5 (${blends.over.slice(0, 3)})`);
ok(near(blends.sub[0], 64, 1), `Subtract blend (${blends.sub.slice(0, 3)})`);

// ================= mute / lock / duplicate / ripple delete through keys
await S((st) => st.sequencer.selectStrips([]));
bb = await page.locator(`[data-strip="${idB}"]`).boundingBox();
await page.mouse.click(bb.x + bb.width - 20, bb.y + 10);
await page.keyboard.press('h');
p = await P(async (st, T) => T.px(25, 80, 45));
ok((await P((st, T) => T.strip('B').mute)) && p.slice(0, 3).join() === '0,0,0', 'H mutes B: frame 25 is empty');
await page.keyboard.press('h');
await page.keyboard.press('l');
B = await P((st, T) => T.strip('B'));
bb = await page.locator(`[data-strip="${idB}"]`).boundingBox();
await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
await page.mouse.down();
await page.mouse.move(bb.x + bb.width / 2 + 80, bb.y + bb.height / 2, { steps: 5 });
await page.mouse.up();
ok(B.lock && (await P((st, T) => T.strip('B').start)) === 11, 'L locks B: dragging does not move it');
await page.keyboard.press('l');
await page.mouse.click(bb.x + bb.width - 20, bb.y + 10);
await page.keyboard.press('Shift+D');
seq = await P((st, T) => T.seq());
const dup = seq.strips.find((s) => s.name === 'B.001');
ok(dup && dup.start === 31 && dup.length === 20 && dup.channel === 2, `Shift+D duplicates B after itself (${dup?.start}, ch ${dup?.channel})`);
// ripple: A (1–19), C (20–29) and D (30–39) on channel 1; ripple delete C → D moves to 20
const idC = await mk({ type: 'color', start: 20, length: 10, color: '#00ff00', name: 'C', channel: 1 });
const idD = await mk({ type: 'color', start: 30, length: 10, color: '#ffffff', name: 'D', channel: 1 });
const cbox = await page.locator(`[data-strip="${idC}"]`).boundingBox();
await page.mouse.click(cbox.x + cbox.width / 2, cbox.y + 10);
await page.keyboard.press('Shift+X');
seq = await P((st, T) => T.seq());
const D = seq.strips.find((s) => s.id === idD);
ok(!seq.strips.some((s) => s.id === idC) && D.start === 20 && D.channel === 1, `ripple delete removes C and closes the gap (D now starts at ${D.start})`);
await S((st, ids) => { st.sequencer.selectStrips(ids); st.sequencer.deleteSelected(); }, [idD, dup.id]);

// ================= text strip
const idT = await mk({ type: 'text', start: 1, length: 30, name: 'Title', channel: 4 });
await S((st, id) => { const t = st.useStudio.getState().doc.sequencer.strips.find((s) => s.id === id).text; st.sequencer.patchStrip(id, { text: { ...t, body: 'HELLO', size: 22, x: 0.25, y: 0.75, color: '#ffffff', shadow: false, outline: true, outlineColor: '#00ff00', outlineWidth: 2 } }); st.sequencer.patchStrip(st.useStudio.getState().doc.sequencer.strips.find((s) => s.name === 'A').id, { mute: true }); st.sequencer.patchStrip(st.useStudio.getState().doc.sequencer.strips.find((s) => s.name === 'B').id, { mute: true }); }, idT);
const txt = await P(async (st, T) => {
  const d = await T.frame(5);
  const q = [0, 0, 0, 0];
  let green = 0;
  for (let y = 0; y < 90; y++) for (let x = 0; x < 160; x++) {
    const i = (y * 160 + x) * 4;
    if (d[i] > 200 && d[i + 1] > 200 && d[i + 2] > 200) q[(y < 45 ? 0 : 2) + (x < 80 ? 0 : 1)]++;
    if (d[i + 1] > 200 && d[i] < 80) green++;
  }
  return { q, green };
});
ok(txt.q[0] > 40 && txt.q[1] + txt.q[2] + txt.q[3] < 5 && txt.green > 20, `text strip draws white text only in the top-left quadrant (${txt.q}) with a green outline (${txt.green} px)`);
await shot(page, 'p67-text');

// ================= image strip from the file picker, transform, colour balance, opacity fade
const pngB64 = await P(async (st, T) => { const f = await T.png('#ffffff', 80, 45); const b = new Uint8Array(await f.arrayBuffer()); return btoa(String.fromCharCode(...b)); });
const pngPath = join(TMP, 'white.png');
writeFileSync(pngPath, Buffer.from(pngB64, 'base64'));
await S((st) => { st.sequencer.useSeqUI.setState({ frame: 1 }); st.sequencer.selectStrips([]); });
await page.locator('[data-testid=seq-file]').setInputFiles(pngPath);
await page.waitForFunction(() => window.__vt.seq().strips.some((s) => s.type === 'image'));
const idI = await P((st, T) => T.seq().strips.find((s) => s.type === 'image').id);
await S((st, id) => { const s = st.useStudio.getState().doc.sequencer.strips.find((x) => x.id === id); st.sequencer.patchStrip(id, { transform: { ...s.transform, scale: 0.5 }, channel: 5 }); }, idI);
const tf = await P(async (st, T) => {
  const d = await T.frame(5);
  const at = (x, y) => d[(y * 160 + x) * 4];
  return { centre: at(80, 45), inEdge: at(42, 25), outEdge: at(42, 72), corner: at(5, 85) };
});
ok(tf.centre === 255 && tf.inEdge === 255 && tf.outEdge < 20, `image strip (picked file, fit to frame) at scale 0.5 covers the middle 80×45 only (${JSON.stringify(tf)})`);
await S((st, id) => { const s = st.useStudio.getState().doc.sequencer.strips.find((x) => x.id === id); st.sequencer.patchStrip(id, { transform: { ...s.transform, x: 40, y: 20 } }); }, idI);
const moved = await P(async (st, T) => { const d = await T.frame(5); return [d[(25 * 160 + 115) * 4], d[(60 * 160 + 45) * 4]]; });
ok(moved[0] === 255 && moved[1] < 20, 'transform position moves the image right and up');
await S((st, id) => { const s = st.useStudio.getState().doc.sequencer.strips.find((x) => x.id === id); st.sequencer.patchStrip(id, { transform: { ...s.transform, x: 0, y: 0, scale: 1 }, colorBalance: { ...s.colorBalance, on: true, gain: [0.5, 1, 1] } }); }, idI);
p = await P(async (st, T) => T.px(5, 80, 45));
ok(near(p[0], 128, 2) && p[1] === 255 && p[2] === 255, `colour balance gain 0.5 on red (applied on display values like Blender's Color Balance) → ${p.slice(0, 3)}`);
// fade in over 10 frames: opacity keys 0 → 1
await S((st, id) => { const s = st.useStudio.getState().doc.sequencer.strips.find((x) => x.id === id); st.sequencer.patchStrip(id, { colorBalance: { ...s.colorBalance, on: false }, start: 1 }); st.sequencer.selectStrips([id]); }, idI);
await page.fill('[data-testid=seq-props] input[type=number] >> nth=-1', '10');
await page.press('[data-testid=seq-props] input[type=number] >> nth=-1', 'Enter');
await page.click('[data-testid=seq-fade-in]');
const fade = await P(async (st, T) => [(await T.px(1, 80, 45))[0], (await T.px(6, 80, 45))[0], (await T.px(11, 80, 45))[0], T.seq().strips.find((s) => s.type === 'image').opacityKeys]);
ok(fade[0] === 0 && near(fade[1], 128, 2) && fade[2] === 255, `Fade In keys opacity: frame 1 ${fade[0]}, frame 6 ${fade[1]}, frame 11 ${fade[2]}`);
// adjustment layer above everything: gain 0.5 on red
const idAdj = await mk({ type: 'adjustment', start: 1, length: 30, name: 'Adj', channel: 8 });
await S((st, id) => { const s = st.useStudio.getState().doc.sequencer.strips.find((x) => x.id === id); st.sequencer.patchStrip(id, { colorBalance: { ...s.colorBalance, on: true, gain: [0.5, 0.5, 0.5] } }); }, idAdj);
p = await P(async (st, T) => T.px(20, 80, 45));
ok(near(p[0], 128, 2) && near(p[1], 128, 2), `adjustment layer grades everything below (${p.slice(0, 3)})`);
await S((st, ids) => { st.sequencer.selectStrips(ids); st.sequencer.deleteSelected(); }, [idAdj, idI, idT]);

// ================= image sequence + speed (retime)
const seqStrip = await P(async (st, T) => {
  const files = [await T.png('#ff0000', 16, 9, 'f_0001.png'), await T.png('#00ff00', 16, 9, 'f_0002.png'), await T.png('#0000ff', 16, 9, 'f_0003.png'), await T.png('#ffffff', 16, 9, 'f_0004.png')];
  st.sequencer.useSeqUI.setState({ frame: 1 });
  const [id] = await st.sequencer.addFiles(files, { sequence: true, channel: 6 });
  const s = T.seq().strips.find((x) => x.id === id);
  const before = [];
  for (let f = 1; f <= 4; f++) before.push((await T.px(f, 80, 45)).slice(0, 3).join());
  st.sequencer.retime(id, 2);
  const s2 = T.seq().strips.find((x) => x.id === id);
  const after = [(await T.px(1, 80, 45)).slice(0, 3).join(), (await T.px(2, 80, 45)).slice(0, 3).join()];
  st.sequencer.selectStrips([id]); st.sequencer.deleteSelected();
  return { len: s.length, before, len2: s2.length, after };
});
ok(seqStrip.len === 4 && seqStrip.before.join('|') === '255,0,0|0,255,0|0,0,255|255,255,255', `image sequence strip: one file per frame (${seqStrip.before.join(' | ')})`);
ok(seqStrip.len2 === 2 && seqStrip.after.join('|') === '255,0,0|0,0,255', `speed 2 halves the length (${seqStrip.len2}) and skips every other frame (${seqStrip.after.join(' | ')})`);

// ================= sound: waveform, volume, fades, mix
const audio = await P(async (st, T) => {
  st.sequencer.useSeqUI.setState({ frame: 1 });
  const [id] = await st.sequencer.addFiles([T.wav(1, 440, 0.8)], { channel: 7 });
  const seq = T.seq();
  const s = seq.strips.find((x) => x.id === id);
  const peak = (a, i0 = 0, i1 = a.length) => { let m = 0; for (let i = i0; i < i1; i++) m = Math.max(m, Math.abs(a[i])); return m; };
  const m1 = await st.sequencer.mixAudio(seq, 1, 24, 24);
  st.sequencer.patchStrip(id, { volume: 0.5 });
  const m2 = await st.sequencer.mixAudio(T.seq(), 1, 24, 24);
  st.sequencer.patchStrip(id, { volume: 1, pan: -1 });
  const m3 = await st.sequencer.mixAudio(T.seq(), 1, 24, 24);
  st.sequencer.patchStrip(id, { pan: 0 });
  st.sequencer.selectStrips([id]);
  st.sequencer.fadeSelected('out', 12);
  const m4 = await st.sequencer.mixAudio(T.seq(), 1, 24, 24);
  return { type: s.type, len: s.length, n: m1.left.length, p1: peak(m1.left), p2: peak(m2.left), p3l: peak(m3.left), p3r: peak(m3.right), fadeEnd: peak(m4.left, m4.left.length - 480), fadeMid: peak(m4.left, 24000 + 4000, 24000 + 6000), id };
});
ok(audio.type === 'audio' && audio.len === 24 && audio.n === 48000, `sound strip from a WAV: 1 s = 24 frames, mixed to ${audio.n} samples at 48 kHz`);
ok(near(audio.p1, 0.8, 0.01) && near(audio.p2 / audio.p1, 0.5, 0.005), `volume 0.5 scales the mix exactly (peak ${audio.p1.toFixed(3)} → ${audio.p2.toFixed(3)})`);
ok(near(audio.p3l, 0.8, 0.01) && audio.p3r < 1e-6, 'pan −1 sends the sound to the left channel only');
ok(audio.fadeEnd < 0.1 && audio.fadeMid > 0.5, `Fade Out keys the volume: last 10 ms peak ${audio.fadeEnd.toFixed(3)}, before the fade ${audio.fadeMid.toFixed(3)}`);
await page.waitForTimeout(300);
await S((st) => st.sequencer.useSeqUI.setState({ scroll: 0, ppf: 8 }));
await page.waitForTimeout(300);
ok(await page.locator(`[data-strip="${audio.id}"] polygon`).count() === 1, 'the sound strip shows its waveform');

// ================= scene strip (Studio scene through the camera, compositor applied)
await S((st) => { const s = st.useStudio.getState(); for (const x of s.doc.sequencer.strips) if (x.type !== 'audio') { st.sequencer.selectStrips([x.id]); st.sequencer.deleteSelected(); } });
await S((st) => { st.sequencer.useSeqUI.setState({ frame: 1 }); });
await page.click('[data-testid=seq-add]');
await page.click('[data-testid=seq-add-scene]');
const scene = await P(async (st, T) => {
  const s = T.seq().strips.find((x) => x.type === 'scene');
  const doc = st.useStudio.getState().doc;
  const d = await T.frame(1);
  const direct = await st.renderStill({ cancelled: false }, () => {});
  const dd = direct.getContext('2d').getImageData(0, 0, 160, 90).data;
  let diff = 0, lit = 0;
  for (let i = 0; i < d.length; i += 4) { diff = Math.max(diff, Math.abs(d[i] - dd[i]), Math.abs(d[i + 1] - dd[i + 1])); if (d[i] + d[i + 1] + d[i + 2] > 60) lit++; }
  // with the compositor inverting the scene, the strip shows the inverted render
  const s0 = st.useStudio.getState();
  s0.commit('c', { doc: { ...s0.doc, compositor: { enabled: true, nodes: [{ id: 'rl', type: 'rlayers', x: 0, y: 0, values: {} }, { id: 'iv', type: 'invert', x: 0, y: 0, values: {} }, { id: 'co', type: 'composite', x: 0, y: 0, values: {} }], links: [{ from: 'rl', out: 'Image', to: 'iv', in: 'Color' }, { from: 'iv', out: 'Color', to: 'co', in: 'Image' }] } } });
  const inv = await T.frame(1);
  const I = st.compositor.image;
  let worst = 0;
  for (let i = 0; i < d.length; i += 4 * 29) worst = Math.max(worst, Math.abs(Math.round(I.linearToSrgb(1 - I.srgbToLinear(d[i] / 255)) * 255) - inv[i]));
  const s1 = st.useStudio.getState();
  s1.commit('c', { doc: { ...s1.doc, compositor: undefined } });
  return { len: s.length, offset: s.offset, diff, lit, worst, tl: doc.timeline.end - doc.timeline.start + 1 };
});
ok(scene.len === scene.tl && scene.offset === 1 && scene.lit > 500 && scene.diff <= 3, `scene strip renders the camera view like F12 (max diff ${scene.diff}, ${scene.lit} lit px), spans the scene range`);
ok(scene.worst <= 2, `scene strips go through the compositor (inverted, worst error ${scene.worst})`);

// ================= preview playback (software GL renders a scene frame in seconds, so the clock is checked on a light edit)
await S((st) => {
  for (const x of st.useStudio.getState().doc.sequencer.strips.filter((x) => x.type === 'scene')) { st.sequencer.selectStrips([x.id]); st.sequencer.deleteSelected(); }
  st.sequencer.addNewStrip('color', { start: 1, length: 48, color: '#336699', name: 'Play', channel: 1 });
  st.sequencer.setRange(1, 5000); // long enough that a stalled machine cannot play past the end
});
await S((st) => st.sequencer.useSeqUI.setState({ frame: 1 }));
await page.click('[data-testid=seq-play]');
await page.waitForTimeout(450);
const playing = await S((st) => st.sequencer.useSeqUI.getState());
await page.click('[data-testid=seq-play]');
ok(playing.playing && playing.frame > 4, `Play advances the playhead in real time at the scene fps (frame ${playing.frame} after 0.45 s)`);
ok(!(await S((st) => st.sequencer.useSeqUI.getState().playing)), 'pause stops playback');
// scrub by clicking the ruler
const ruler = await page.locator('[data-testid=seq-ruler]').boundingBox();
await page.mouse.click(ruler.x + 40 + 20 * 8, ruler.y + 10);
ok((await S((st) => st.sequencer.useSeqUI.getState().frame)) === 20, 'clicking the ruler scrubs to frame 20');

// ================= export: WebM (parsed), MP4 (parsed), PNG frames, movie strip round trip
await S((st) => {
  const s = st.useStudio.getState();
  for (const x of s.doc.sequencer.strips.filter((x) => x.type === 'scene')) { st.sequencer.selectStrips([x.id]); st.sequencer.deleteSelected(); }
  st.sequencer.useSeqUI.setState({ frame: 1 });
  st.sequencer.addNewStrip('color', { start: 1, length: 12, color: '#ff0000', name: 'R', channel: 1 });
  st.sequencer.useSeqUI.setState({ frame: 13 });
  st.sequencer.addNewStrip('color', { start: 13, length: 12, color: '#0000ff', name: 'Bl', channel: 1 });
  st.sequencer.setRange(1, 24);
});
const webm = await S(async (st) => {
  const doc = st.useStudio.getState().doc;
  const r = await st.sequencer.exportSequence(doc, 'webm', { cancelled: false }, () => {});
  const buf = await r.blob.arrayBuffer();
  const info = st.sequencer.inspectWebm(buf);
  // round trip: the WebM as a movie strip
  const file = new File([r.blob], 'clip.webm', { type: 'video/webm' });
  st.sequencer.useSeqUI.setState({ frame: 30 });
  const ids = await st.sequencer.addFiles([file], { channel: 3, frame: 30 });
  const T = window.__vt;
  const movie = T.seq().strips.find((s) => s.id === ids[0]);
  const early = await T.px(32, 80, 45), late = await T.px(48, 80, 45);
  const snd = T.seq().strips.filter((s) => ids.includes(s.id) && s.type === 'audio');
  let b64 = ''; const u8 = new Uint8Array(buf); for (let i = 0; i < u8.length; i += 0x8000) b64 += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return { info, frames: r.frames, chunks: r.videoChunks, achunks: r.audioChunks, codec: r.videoCodec, acodec: r.audioCodec, movieLen: movie?.length, movieType: movie?.type, early, late, snd: snd.length, size: r.blob.size, b64: btoa(b64) };
});
ok(webm.info.blocks[1] === 24 && webm.chunks === 24 && near(webm.info.durationMs, 1000, 1) && webm.info.codecs[0].startsWith('V_VP') && webm.info.width === 160, `WebM export: ${webm.info.blocks[1]} video blocks for 24 frames, duration ${webm.info.durationMs.toFixed(0)} ms, ${webm.info.codecs.join(' + ')} ${webm.info.width}×${webm.info.height}`);
ok(webm.acodec === 'opus' && webm.info.codecs.includes('A_OPUS') && webm.info.blocks[2] > 10 && webm.achunks === webm.info.blocks[2], `sound strips are mixed into the WebM as Opus (${webm.info.blocks[2]} audio blocks)`);
writeFileSync(join(TMP, 'export.webm'), Buffer.from(webm.b64, 'base64'));
ok(webm.movieType === 'movie' && near(webm.movieLen, 24, 1) && webm.snd === 1, `the exported WebM loads back as a movie strip (${webm.movieLen} frames) with its sound strip`);
ok(webm.early[0] > 200 && webm.early[2] < 60 && webm.late[2] > 200 && webm.late[0] < 60, `movie strip decodes the right frames (frame 3: ${webm.early.slice(0, 3)}, frame 19: ${webm.late.slice(0, 3)})`);

const mp4 = await S(async (st) => {
  const s = st.useStudio.getState();
  for (const x of s.doc.sequencer.strips.filter((x) => x.start >= 30)) { st.sequencer.selectStrips([x.id]); st.sequencer.deleteSelected(); }
  const doc = st.useStudio.getState().doc;
  const r = await st.sequencer.exportSequence(doc, 'mp4', { cancelled: false }, () => {});
  const u8 = new Uint8Array(await r.blob.arrayBuffer());
  let b = ''; for (let i = 0; i < u8.length; i += 0x8000) b += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return { b64: btoa(b), codec: r.videoCodec, acodec: r.audioCodec, note: r.note, chunks: r.videoChunks };
});
// parse the MP4: per track handler, sample count (stsz) and duration (mdhd)
const mbuf = Buffer.from(mp4.b64, 'base64');
const tracks = [];
const walk = (s, e, path) => {
  let q = s;
  while (q + 8 <= e) {
    let size = mbuf.readUInt32BE(q);
    const type = mbuf.toString('latin1', q + 4, q + 8);
    let hdr = 8;
    if (size === 1) { size = Number(mbuf.readBigUInt64BE(q + 8)); hdr = 16; }
    if (size < 8) break;
    const body = q + hdr;
    if (type === 'trak') tracks.push({});
    const t = tracks[tracks.length - 1];
    if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) walk(body, q + size, path + '/' + type);
    else if (type === 'hdlr' && t) t.handler = mbuf.toString('latin1', body + 8, body + 12);
    else if (type === 'mdhd' && t) { const v = mbuf[body]; t.timescale = v === 1 ? mbuf.readUInt32BE(body + 20) : mbuf.readUInt32BE(body + 12); t.duration = v === 1 ? Number(mbuf.readBigUInt64BE(body + 24)) : mbuf.readUInt32BE(body + 16); }
    else if (type === 'stsz' && t) t.samples = mbuf.readUInt32BE(body + 8);
    else if (type === 'stsd' && t) t.codec = mbuf.toString('latin1', body + 12, body + 16);
    q += size;
  }
};
walk(0, mbuf.length, '');
const vt = tracks.find((t) => t.handler === 'vide'), at = tracks.find((t) => t.handler === 'soun');
ok(vt && vt.samples === 24 && near(vt.duration / vt.timescale, 1, 0.01), `MP4 export: video track ${vt?.codec} with ${vt?.samples} samples, ${(vt?.duration / vt?.timescale).toFixed(3)} s${mp4.note ? ` (${mp4.note})` : ''}`);
ok(at && at.samples > 10 && near(at.duration / at.timescale, 1, 0.05), `MP4 sound track ${at?.codec} (${mp4.acodec}), ${(at?.duration / at?.timescale).toFixed(3)} s`);

// PNG frames through the UI export button
await page.selectOption('[data-testid=seq-format]', 'png');
await page.click('[data-testid=seq-export]');
await page.waitForSelector('[data-testid=seq-save]', { timeout: 120000 });
ok(/Done · 24 frames/.test(await page.textContent('[data-testid=seq-export-status]')), 'Export button: PNG frames done (24 frames)');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=seq-save]')]);
const zbuf = readFileSync(await dl.path());
let files = 0;
for (let q = 0; q + 4 < zbuf.length;) { if (zbuf.readUInt32LE(q) !== 0x04034b50) break; files++; const cs = zbuf.readUInt32LE(q + 18), nl = zbuf.readUInt16LE(q + 26), xl = zbuf.readUInt16LE(q + 28); q += 30 + nl + xl + cs; }
ok(dl.suggestedFilename().endsWith('.zip') && files === 24, `PNG sequence ZIP holds ${files} frames`);
await shot(page, 'p67-vse');

// ================= save / load
const rt = await S((st) => { const d = st.useStudio.getState().doc; const back = st.parseDoc(st.serializeDoc(d)); return { a: JSON.stringify(d.sequencer), b: JSON.stringify(back.sequencer), n: back.sequencer.strips.length, media: back.sequencer.media.length }; });
ok(rt.a === rt.b && rt.n >= 3 && rt.media >= 1, `the edit (${rt.n} strips, ${rt.media} media files) saves and loads with the scene`);
await page.click('[data-testid=seq-close]');
ok(!(await page.isVisible('[data-testid=seq-editor]')) && await page.isVisible('[data-testid=studio-viewport]'), 'closing the editor brings back the 3D viewport');

await finish(browser, problems);
