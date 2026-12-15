// Phase 66: Compositor — node maths on known images (blur energy, invert / exposure exactness, chroma
// key, defocus from Z, glare threshold, lens distortion, vignette, filters, denoise, Z combine, colour
// nodes, converters, transforms, masks, time-driven values), render passes (Z, normal, ID matte),
// "Use compositor" on still and animation renders, the node editor UI, worker speed, save / load.
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { launch, ok, finish, shot } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
const S = (fn, arg) => page.evaluate(async ([f, a]) => { const st = await window.__meshStudio.studio(); return (0, eval)(f)(st, a); }, [fn.toString(), arg]);
const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;

await page.click('[data-workspace=studio]');
await page.waitForSelector('[data-testid=studio-viewport] canvas');
await page.waitForTimeout(400);

// In-page helpers: synthetic passes and one-node graphs evaluated on the main thread.
await page.evaluate(async () => {
  const st = await window.__meshStudio.studio();
  const C = st.compositor;
  window.__compEval = C.evaluate;
  window.__ct = {
    img(w, h, f) { const d = new Float32Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(f(x, y), (y * w + x) * 4); return { w, h, ch: 4, d }; },
    one(w, h, f) { const d = new Float32Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = f(x, y); return { w, h, ch: 1, d }; },
    passes(image, depth) { const w = image.w, h = image.h; return { image, alpha: window.__ct.one(w, h, () => 1), depth: depth ?? window.__ct.one(w, h, () => 100), normal: window.__ct.img(w, h, () => [0, 0, 1, 1]) }; },
    /** Render Layers → node(type, values, links into named inputs) → Composite; returns the composite image. */
    run(image, type, values = {}, opts = {}) {
      const w = image.w, h = image.h;
      const nodes = [{ id: 'rl', type: 'rlayers', x: 0, y: 0, values: {} }, { id: 'n', type, x: 0, y: 0, values }, { id: 'co', type: 'composite', x: 0, y: 0, values: {} }];
      const links = [{ from: 'n', out: opts.out ?? 'Image', to: 'co', in: 'Image' }];
      for (const [inp, out] of Object.entries(opts.inputs ?? { Image: 'Image' })) links.push({ from: 'rl', out, to: 'n', in: inp });
      const ctx = { w, h, passes: window.__ct.passes(image, opts.depth), frame: opts.frame ?? 1, fps: 24, start: 1, end: 100, images: opts.images ?? {} };
      return C.evaluate({ nodes: [...nodes, ...(opts.extra ?? [])], links: [...links, ...(opts.links ?? [])] }, ctx);
    },
    px(im, x, y) { return Array.from(im.d.subarray((y * im.w + x) * 4, (y * im.w + x) * 4 + 4)); },
  };
});

// ================= blur: energy preserved, spread matches the radius
const blurR = await page.evaluate(() => {
  const T = window.__ct;
  const dot = T.img(64, 64, (x, y) => (x === 32 && y === 32 ? [1, 1, 1, 1] : [0, 0, 0, 1]));
  const out = {};
  for (const type of ['Gaussian', 'Box', 'Fast Gaussian']) {
    const r = T.run(dot, 'blur', { Type: type, 'Size X': 6, 'Size Y': 6 }).composite;
    let sum = 0, far = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const v = r.d[(y * 64 + x) * 4]; sum += v; if (Math.hypot(x - 32, y - 32) > 9) far += v; }
    out[type] = { sum, center: r.d[(32 * 64 + 32) * 4], r3: r.d[(32 * 64 + 35) * 4], far };
  }
  return out;
});
for (const [type, b] of Object.entries(blurR)) ok(near(b.sum, 1, 0.01) && b.center < 0.1 && b.r3 > 0 && b.far < 1e-3, `${type} blur of a white dot keeps total brightness ${b.sum.toFixed(4)}, spreads it (centre ${b.center.toFixed(4)}, 3 px away ${b.r3.toFixed(4)}) and stays inside the radius`);
ok(blurR.Gaussian.center > blurR.Gaussian.r3 && blurR.Box.r3 > 0 && near(blurR.Box.center, blurR.Box.r3, 1e-6), 'gaussian falls off from the centre, box is flat inside its radius');

// ================= invert / exposure / gamma exact
const exact = await page.evaluate(() => {
  const T = window.__ct;
  const im = T.img(4, 4, () => [0.2, 0.5, 0.8, 1]);
  return {
    inv: T.px(T.run(im, 'invert', {}, { inputs: { Color: 'Image' }, out: 'Color' }).composite, 1, 1),
    exp1: T.px(T.run(im, 'exposure', { Exposure: 1 }).composite, 2, 2),
    expm2: T.px(T.run(im, 'exposure', { Exposure: -2 }).composite, 0, 3),
    gam: T.px(T.run(im, 'gamma', { Gamma: 2 }).composite, 0, 0),
    bc: T.px(T.run(im, 'brightcontrast', { Bright: 10, Contrast: 0 }).composite, 0, 0),
  };
});
ok(exact.inv.slice(0, 3).every((v, i) => near(v, [0.8, 0.5, 0.2][i], 1e-6)) && exact.inv[3] === 1, `Invert: (0.2, 0.5, 0.8) → (${exact.inv.slice(0, 3).map((v) => v.toFixed(3))})`);
ok(exact.exp1.slice(0, 3).every((v, i) => near(v, [0.4, 1, 1.6][i], 1e-6)) && exact.expm2.slice(0, 3).every((v, i) => near(v, [0.05, 0.125, 0.2][i], 1e-6)), 'Exposure +1 doubles and −2 quarters the linear values exactly');
ok(exact.gam.slice(0, 3).every((v, i) => near(v, [0.04, 0.25, 0.64][i], 1e-6)), 'Gamma 2 squares the values');
ok(exact.bc.slice(0, 3).every((v, i) => near(v, [0.3, 0.6, 0.9][i], 1e-6)), 'Brightness +10 adds 0.1');

// ================= chroma key
const key = await page.evaluate(() => {
  const T = window.__ct;
  const im = T.img(30, 10, (x) => (x < 10 ? [0.05, 0.9, 0.08, 1] : x < 20 ? [0.8, 0.2, 0.1, 1] : [0.5, 0.5, 0.5, 1]));
  const r = T.run(im, 'keying', { 'Despill Factor': 1, 'Key Color': [0.05, 0.9, 0.08, 1] });
  const spill = T.run(T.img(4, 4, () => [0.3, 0.6, 0.3, 1]), 'keying', {});
  return { g: T.px(r.composite, 3, 5)[3], red: T.px(r.composite, 13, 5)[3], gray: T.px(r.composite, 25, 5)[3], spill: T.px(spill.composite, 1, 1) };
});
ok(key.g < 0.02 && key.red > 0.98 && key.gray > 0.98, `Keying: green screen alpha ${key.g.toFixed(3)}, red ${key.red.toFixed(3)}, grey ${key.gray.toFixed(3)}`);
ok(key.spill[1] < 0.6 - 0.1 && key.spill[1] >= 0.29, `spill suppression pulls green down on a greenish pixel (G 0.6 → ${key.spill[1].toFixed(3)})`);

// ================= defocus from the Z pass
const dof = await page.evaluate(() => {
  const T = window.__ct;
  const w = 96, h = 48;
  // vertical stripes, in focus on the left (z = focus distance), far on the right
  const im = T.img(w, h, (x) => ((x >> 1) % 2 ? [1, 1, 1, 1] : [0, 0, 0, 1]));
  const z = T.one(w, h, (x) => (x < w / 2 ? 150 : 5000));
  const r = T.run(im, 'defocus', { 'Use Scene Camera': false, 'F-Stop': 1.4, 'Focus Distance': 150, 'Focal Length': 50, 'Max Blur': 16 }, { depth: z, inputs: { Image: 'Image', Z: 'Depth' } });
  const varOf = (x0, x1) => { let s = 0, s2 = 0, n = 0; for (let y = 16; y < 32; y++) for (let x = x0; x < x1; x++) { const v = r.composite.d[(y * w + x) * 4]; s += v; s2 += v * v; n++; } return s2 / n - (s / n) ** 2; };
  return { inFocus: varOf(8, 36), far: varOf(60, 88), orig: 0.25 };
});
ok(dof.inFocus > 0.2 && dof.far < 0.02, `Defocus: in-focus stripes keep their contrast (variance ${dof.inFocus.toFixed(3)}), far ones are blurred (${dof.far.toFixed(4)})`);
const cocVals = await S((st) => { const o = { fStop: 2.8, focus: 150, lens: 50, sensor: 36, maxBlur: 100, scale: 1 }; return [st.compositor.ops.cocRadius(150, o, 1000), st.compositor.ops.cocRadius(300, o, 1000), st.compositor.ops.cocRadius(3000, o, 1000)]; });
ok(cocVals[0] < 1e-6 && cocVals[1] > 0 && cocVals[2] > cocVals[1], `circle of confusion grows away from the focus distance (${cocVals.map((v) => v.toFixed(2))} px)`);

// ================= glare: energy only above the threshold
const gl = await page.evaluate(() => {
  const T = window.__ct;
  const low = T.img(48, 48, () => [0.5, 0.5, 0.5, 1]);
  const lowR = T.run(low, 'glare', { 'Glare Type': 'Fog Glow', Threshold: 1 }).composite;
  let maxDiff = 0;
  for (let i = 0; i < lowR.d.length; i++) maxDiff = Math.max(maxDiff, Math.abs(lowR.d[i] - low.d[i]));
  const hot = T.img(48, 48, (x, y) => (x === 24 && y === 24 ? [20, 20, 20, 1] : [0.2, 0.2, 0.2, 1]));
  const res = {};
  for (const type of ['Bloom', 'Fog Glow', 'Streaks', 'Simple Star']) {
    const r = T.run(hot, 'glare', { 'Glare Type': type, Threshold: 1, Mix: 0 }).composite;
    let sumIn = 0, sumOut = 0;
    for (let i = 0; i < r.d.length; i += 4) { sumIn += hot.d[i]; sumOut += r.d[i]; }
    res[type] = { gain: sumOut - sumIn, near: r.d[(24 * 48 + 27) * 4] - 0.2, corner: r.d[0] - 0.2 };
  }
  return { maxDiff, res };
});
ok(gl.maxDiff < 1e-6, `Glare leaves an image below the threshold untouched (max change ${gl.maxDiff})`);
for (const [t, r] of Object.entries(gl.res)) ok(r.gain > 0.5 && r.near > 0, `${t}: adds energy around a bright pixel (+${r.gain.toFixed(2)}, 3 px away +${r.near.toFixed(4)})`);

// ================= lens distortion + dispersion, vignette, filters, denoise
const misc = await page.evaluate(() => {
  const T = window.__ct;
  const w = 64, h = 64;
  const ring = T.img(w, h, (x) => (x >= 56 ? [1, 1, 1, 1] : [0, 0, 0, 1]));
  const ld = T.run(ring, 'lens', { Distortion: 0.3, Dispersion: 0.5 }).composite;
  let rgbDiff = 0;
  for (let i = 0; i < ld.d.length; i += 4) rgbDiff = Math.max(rgbDiff, Math.abs(ld.d[i] - ld.d[i + 2]));
  const centre = T.run(T.img(w, h, (x, y) => [x / w, y / h, 0.5, 1]), 'lens', { Distortion: 0.3 }).composite;
  const flat = T.img(w, h, () => [0.6, 0.6, 0.6, 1]);
  const vig = T.run(flat, 'vignette', { Amount: 1, Softness: 4 }).composite;
  const sob = T.run(flat, 'filter', { Type: 'Sobel' }).composite;
  const edge = T.run(T.img(w, h, (x) => (x < 32 ? [0, 0, 0, 1] : [1, 1, 1, 1])), 'filter', { Type: 'Sobel' }).composite;
  const lap = T.run(flat, 'filter', { Type: 'Laplace' }).composite;
  const sharp = T.run(flat, 'filter', { Type: 'Sharpen' }).composite;
  // denoise: noisy flat halves with a step edge
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const noisy = T.img(w, h, (x) => { const b = x < 32 ? 0.2 : 0.8; const n = (rnd() - 0.5) * 0.1; return [b + n, b + n, b + n, 1]; });
  const dn = T.run(noisy, 'denoise', { Radius: 3, Strength: 0.12 }).composite;
  const v = (im, x0, x1) => { let s = 0, s2 = 0, n = 0; for (let y = 8; y < 56; y++) for (let x = x0; x < x1; x++) { const q = im.d[(y * w + x) * 4]; s += q; s2 += q * q; n++; } return s2 / n - (s / n) ** 2; };
  const step = dn.d[(30 * w + 34) * 4] - dn.d[(30 * w + 29) * 4];
  return {
    rgbDiff, centreSame: Math.abs(centre.d[(32 * w + 32) * 4] - (32.5 / 64)) < 0.02,
    vigC: T.px(vig, 32, 32)[0], vigCorner: T.px(vig, 0, 0)[0],
    sob: Math.max(...sob.d.filter((_, i) => i % 4 < 3)), edge: T.px(edge, 32, 30)[0], lap: Math.max(...lap.d.filter((_, i) => i % 4 < 3).map(Math.abs)), sharp: T.px(sharp, 10, 10)[0],
    noiseBefore: v(noisy, 4, 28), noiseAfter: v(dn, 4, 28), step,
  };
});
ok(misc.rgbDiff > 0.2 && misc.centreSame, `Lens distortion keeps the centre and splits colours at the edge (dispersion: max R−B ${misc.rgbDiff.toFixed(2)})`);
ok(near(misc.vigC, 0.6, 1e-3) && misc.vigCorner < 0.05, `Vignette: centre unchanged (${misc.vigC.toFixed(3)}), corner darkened (${misc.vigCorner.toFixed(3)})`);
ok(misc.sob < 1e-6 && misc.edge > 1 && misc.lap < 1e-6 && near(misc.sharp, 0.6, 1e-5), `Filter: Sobel / Laplace give 0 on a flat image, Sobel finds the edge (${misc.edge.toFixed(2)}), Sharpen keeps flat areas`);
ok(misc.noiseAfter < misc.noiseBefore * 0.4 && misc.step > 0.5, `Denoise: noise variance ${misc.noiseBefore.toExponential(2)} → ${misc.noiseAfter.toExponential(2)}, edge kept (step ${misc.step.toFixed(2)})`);

// ================= colour / converter / distort / matte nodes
const nodesR = await page.evaluate(() => {
  const T = window.__ct;
  const im = T.img(8, 8, () => [0.2, 0.5, 0.8, 1]);
  const r = {};
  r.mulMix = T.px(T.run(im, 'mix', { Blend: 'Multiply', Fac: 1, Image_001: [0.5, 0.5, 0.5, 1] }, { inputs: { Image: 'Image' } }).composite, 0, 0);
  r.addMix = T.px(T.run(im, 'mix', { Blend: 'Add', Fac: 0.5, Image_001: [0.2, 0.2, 0.2, 1] }, { inputs: { Image: 'Image' } }).composite, 0, 0);
  r.hsv0 = T.px(T.run(im, 'hsv', { Saturation: 0 }).composite, 0, 0);
  r.cbNeutral = T.px(T.run(im, 'colorbalance', {}).composite, 0, 0);
  r.cbGain = T.px(T.run(im, 'colorbalance', { 'Gain ×': 2 }).composite, 0, 0);
  r.curvesInv = T.px(T.run(im, 'curves', { curves: { C: [[0, 1], [1, 0]] } }).composite, 0, 0);
  r.setAlpha = T.px(T.run(im, 'setalpha', { Alpha: 0.25, Mode: 'Replace Alpha' }).composite, 0, 0);
  const half = T.img(8, 8, (x) => [1, 0, 0, x < 4 ? 1 : 0]);
  r.alphaOver = T.px(T.run(half, 'alphaover', { Image: [0, 0, 1, 1] }, { inputs: { Image_001: 'Image' } }).composite, 1, 0).concat(T.px(T.run(half, 'alphaover', { Image: [0, 0, 1, 1] }, { inputs: { Image_001: 'Image' } }).composite, 6, 0));
  const grad = T.img(16, 4, (x) => [x / 15, x / 15, x / 15, 1]);
  r.ramp = T.px(T.run(grad, 'ramp', { stops: [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ff0000' }] }, { inputs: { Fac: 'Image' } }).composite, 15, 0);
  r.math = T.run(im, 'math', { Operation: 'Power', Value_001: 2 }, { inputs: { Value: 'Alpha' }, out: 'Value' }).composite.d[0];
  // separate → combine round trip, HSV round trip
  const sep = { nodes: [{ id: 'rl', type: 'rlayers', x: 0, y: 0, values: {} }, { id: 's', type: 'sepHSV', x: 0, y: 0, values: {} }, { id: 'c', type: 'combHSV', x: 0, y: 0, values: {} }, { id: 'co', type: 'composite', x: 0, y: 0, values: {} }],
    links: [{ from: 'rl', out: 'Image', to: 's', in: 'Image' }, ...['H', 'S', 'V', 'A'].map((k) => ({ from: 's', out: k, to: 'c', in: k })), { from: 'c', out: 'Image', to: 'co', in: 'Image' }] };
  const ctx = { w: 8, h: 8, passes: T.passes(im), frame: 1, fps: 24, start: 1, end: 10, images: {} };
  r.hsvTrip = T.px(window.__compEval(sep, ctx).composite, 3, 3);
  const pt = T.img(32, 32, (x, y) => (x === 10 && y === 16 ? [1, 1, 1, 1] : [0, 0, 0, 1]));
  const tr = T.run(pt, 'translate', { X: 5, Y: 0 }).composite;
  r.translated = tr.d[(16 * 32 + 15) * 4];
  const fl = T.run(pt, 'flip', { Axis: 'X' }).composite;
  r.flipped = fl.d[(16 * 32 + 21) * 4];
  const ro = T.run(pt, 'rotate', { Degr: 180, Filter: 'Nearest' }).composite;
  r.rotated = ro.d[(15 * 32 + 21) * 4];
  const sc = T.run(T.img(32, 32, () => [1, 1, 1, 1]), 'scale', { X: 0.5, Y: 0.5 }).composite;
  r.scaledCorner = sc.d[3]; r.scaledCentre = sc.d[(16 * 32 + 16) * 4 + 3];
  const cr = T.run(T.img(32, 32, () => [1, 1, 1, 1]), 'crop', { Left: 8 }).composite;
  r.crop = [cr.d[(5 * 32 + 4) * 4 + 3], cr.d[(5 * 32 + 12) * 4 + 3]];
  const em = T.run(T.img(100, 100, () => [0, 0, 0, 1]), 'ellipsemask', { Width: 0.5, Height: 0.5 }, { inputs: {}, out: 'Mask' }).composite;
  let area = 0; for (let i = 0; i < em.d.length; i += 4) area += em.d[i];
  r.ellipseArea = area / 10000;
  const bm = T.run(T.img(100, 100, () => [0, 0, 0, 1]), 'boxmask', { Width: 0.5, Height: 0.2 }, { inputs: {}, out: 'Mask' }).composite;
  area = 0; for (let i = 0; i < bm.d.length; i += 4) area += bm.d[i];
  r.boxArea = area / 10000;
  // time-driven: Time Curve 1→11 drives a mix factor
  const timeGraph = (frame) => window.__compEval({ nodes: [{ id: 't', type: 'time', x: 0, y: 0, values: { Start: 1, End: 11 } }, { id: 'm', type: 'mix', x: 0, y: 0, values: { Image: [0, 0, 0, 1], Image_001: [1, 1, 1, 1] } }, { id: 'co', type: 'composite', x: 0, y: 0, values: {} }],
    links: [{ from: 't', out: 'Fac', to: 'm', in: 'Fac' }, { from: 'm', out: 'Image', to: 'co', in: 'Image' }] }, { ...ctx, frame }).composite.d[0];
  r.time = [timeGraph(1), timeGraph(6), timeGraph(11)];
  // Z combine: nearer image wins per pixel
  const zc = window.__compEval({ nodes: [{ id: 'z', type: 'zcombine', x: 0, y: 0, values: { Image: [1, 0, 0, 1], Image_001: [0, 0, 1, 1], 'Anti-Alias Z': false } }, { id: 'rl', type: 'rlayers', x: 0, y: 0, values: {} }, { id: 'co', type: 'composite', x: 0, y: 0, values: {} }],
    links: [{ from: 'rl', out: 'Depth', to: 'z', in: 'Z' }, { from: 'z', out: 'Image', to: 'co', in: 'Image' }] }, { ...ctx, passes: T.passes(im, T.one(8, 8, (x) => (x < 4 ? 0.5 : 2))) }).composite;
  r.zc = [T.px(zc, 1, 1).slice(0, 3), T.px(zc, 6, 1).slice(0, 3)];
  return r;
}).catch((e) => ({ error: e.message }));
if (nodesR.error) ok(false, 'colour nodes: ' + nodesR.error);
else {
  ok(nodesR.mulMix.slice(0, 3).every((v, i) => near(v, [0.1, 0.25, 0.4][i], 1e-6)), 'Mix Multiply: × 0.5 exactly');
  ok(nodesR.addMix.slice(0, 3).every((v, i) => near(v, [0.3, 0.6, 0.9][i], 1e-6)), 'Mix Add at factor 0.5 adds half');
  ok(near(nodesR.hsv0[0], nodesR.hsv0[1], 1e-6) && near(nodesR.hsv0[1], nodesR.hsv0[2], 1e-6) && near(nodesR.hsv0[0], 0.8, 1e-6), 'Hue/Saturation/Value: saturation 0 gives grey at the HSV value');
  ok(nodesR.cbNeutral.slice(0, 3).every((v, i) => near(v, [0.2, 0.5, 0.8][i], 1e-5)) && nodesR.cbGain[0] > 0.4, 'Color Balance: neutral wheels are an identity, gain brightens');
  ok(nodesR.curvesInv.slice(0, 3).every((v, i) => near(v, [0.8, 0.5, 0.2][i], 2e-3)), 'RGB Curves: a falling curve inverts');
  ok(near(nodesR.setAlpha[3], 0.25), 'Set Alpha replaces alpha');
  ok(nodesR.alphaOver.slice(0, 3).join() === '1,0,0' && nodesR.alphaOver.slice(4, 7).join() === '0,0,1', 'Alpha Over: opaque foreground covers, transparent shows the background');
  ok(nodesR.ramp[0] > 0.99 && nodesR.ramp[1] < 1e-6, 'Color Ramp maps 1 to the last stop (red)');
  ok(near(nodesR.math, 1), 'Math Power on the alpha pass (1² = 1)');
  ok(nodesR.hsvTrip.slice(0, 3).every((v, i) => near(v, [0.2, 0.5, 0.8][i], 1e-5)), 'Separate HSVA → Combine HSVA round trip');
  ok(nodesR.translated > 0.99 && nodesR.flipped > 0.99 && nodesR.rotated > 0.99, 'Translate moves 5 px, Flip mirrors, Rotate 180° moves the dot through the centre');
  ok(nodesR.scaledCorner < 1e-6 && nodesR.scaledCentre > 0.99 && nodesR.crop[0] === 0 && nodesR.crop[1] === 1, 'Scale 0.5 shrinks to the centre, Crop clears the left 8 px');
  ok(near(nodesR.ellipseArea, Math.PI * 0.25 * 0.25, 0.01) && near(nodesR.boxArea, 0.1, 0.01), `Ellipse mask area ${nodesR.ellipseArea.toFixed(4)} (π·0.25²), box mask ${nodesR.boxArea.toFixed(4)}`);
  ok(near(nodesR.time[0], 0) && near(nodesR.time[1], 0.5) && near(nodesR.time[2], 1), `Time Curve drives a value per frame (${nodesR.time.map((v) => v.toFixed(2))})`);
  ok(nodesR.zc[0].join() === '1,0,0' && nodesR.zc[1].join() === '0,0,1', 'Z Combine keeps the nearer image per pixel');
}

// ================= real scene: passes, cryptomatte, "Use compositor" on renders
await S((st) => {
  const s = st.useStudio.getState();
  st.useStudio.setState({ doc: { ...s.doc, objects: [], compositor: undefined }, selected: [], active: null, past: [] });
  st.addPrimitive('cube');
  st.addLight('sun');
  st.addCamera();
  const d = st.useStudio.getState().doc;
  st.useStudio.getState().commit('r', { doc: { ...d, render: { ...d.render, engine: 'raster', width: 160, height: 90, scale: 100, transparent: false } } });
});
const passes = await S(async (st) => {
  const doc = st.useStudio.getState().doc;
  const p = await st.compositor.previewPasses(doc, 1, 160);
  const { w, h } = p.image;
  const cube = doc.objects.find((o) => (o.kind ?? 'mesh') === 'mesh');
  // expected depth at the centre: ray from the camera through the image centre
  const b = await st.buildRenderScene(doc, { aspect: w / h });
  const cam = b.camera;
  const dir = cam.getWorldDirection(cam.position.clone().set(0, 0, 0));
  let hitD = null;
  b.scene.traverse((n) => {
    if (!n.isMesh || hitD !== null) return;
    n.geometry.computeBoundingBox();
  });
  // ray-march the centre against the cube's world bbox (the cube faces the camera through its bbox)
  const mesh = []; b.scene.traverse((n) => { if (n.isMesh) mesh.push(n); });
  const box = mesh[0].geometry.boundingBox.clone().applyMatrix4(mesh[0].matrixWorld);
  const o = cam.position.clone();
  let tmin = -Infinity, tmax = Infinity;
  for (const ax of ['x', 'y', 'z']) {
    const inv = 1 / dir[ax];
    let t0 = (box.min[ax] - o[ax]) * inv, t1 = (box.max[ax] - o[ax]) * inv;
    if (t0 > t1) [t0, t1] = [t1, t0];
    tmin = Math.max(tmin, t0); tmax = Math.min(tmax, t1);
  }
  hitD = tmax >= tmin ? tmin : null;
  b.dispose();
  const ci = Math.floor(h / 2) * w + Math.floor(w / 2);
  const n = Array.from(p.normal.d.subarray(ci * 4, ci * 4 + 3));
  const graph = { nodes: [{ id: 'rl', type: 'rlayers', x: 0, y: 0, values: {} }, { id: 'cm', type: 'cryptomatte', x: 0, y: 0, values: { names: [cube.name] } }, { id: 'co', type: 'composite', x: 0, y: 0, values: {} }],
    links: [{ from: 'rl', out: 'Image', to: 'cm', in: 'Image' }, { from: 'cm', out: 'Matte', to: 'co', in: 'Image' }] };
  const r = st.compositor.evaluate(graph, st.compositor.evalCtx(doc, p, 1, w, h));
  return { w, h, depthC: p.depth.d[ci], depthCorner: p.depth.d[0], hitD, nLen: Math.hypot(...n), matteC: r.composite.d[ci * 4], matteCorner: r.composite.d[0], alphaC: p.alpha.d[ci], alphaCorner: p.alpha.d[0], ids: !!p.ids, cam: p.camera };
});
ok(passes.hitD !== null && Math.abs(passes.depthC - passes.hitD) / passes.hitD < 0.02 && passes.depthCorner > 1e9, `Z pass: centre depth ${passes.depthC.toFixed(1)} matches the camera ray hit ${passes.hitD?.toFixed(1)}, background is far`);
ok(near(passes.nLen, 1, 0.01), 'Normal pass holds unit normals');
ok(passes.matteC === 1 && passes.matteCorner === 0 && passes.ids, 'Cryptomatte (object ID pass) isolates the cube');
ok(passes.alphaC === 1 && passes.alphaCorner === 0, 'Alpha pass: object coverage');

// still render with "Use compositor": Render Layers → Invert → Composite
const still = await S(async (st) => {
  const s = st.useStudio.getState();
  s.commit('c', { doc: { ...s.doc, compositor: { enabled: false, nodes: [], links: [] } } });
  const job = { cancelled: false };
  const off = await st.renderStill(job, () => {});
  const offPx = off.getContext('2d').getImageData(0, 0, off.width, off.height).data;
  const comp = { enabled: true, nodes: [{ id: 'rl', type: 'rlayers', x: 0, y: 0, values: {} }, { id: 'iv', type: 'invert', x: 0, y: 0, values: {} }, { id: 'co', type: 'composite', x: 0, y: 0, values: {} }],
    links: [{ from: 'rl', out: 'Image', to: 'iv', in: 'Color' }, { from: 'iv', out: 'Color', to: 'co', in: 'Image' }] };
  const s2 = st.useStudio.getState();
  s2.commit('c', { doc: { ...s2.doc, compositor: comp } });
  const on = await st.renderStill(job, () => {});
  const onPx = on.getContext('2d').getImageData(0, 0, on.width, on.height).data;
  const I = st.compositor.image;
  let worst = 0, n = 0;
  for (let i = 0; i < offPx.length; i += 4 * 37) {
    for (let k = 0; k < 3; k++) {
      const want = Math.round(I.linearToSrgb(1 - I.srgbToLinear(offPx[i + k] / 255)) * 255);
      worst = Math.max(worst, Math.abs(want - onPx[i + k]));
    }
    n++;
  }
  return { worst, n, w: on.width, h: on.height };
});
ok(still.w === 160 && still.h === 90 && still.worst <= 2, `F12 with "Use compositor": every sampled pixel is the inverse of the plain render (worst error ${still.worst} / 255 over ${still.n} pixels)`);

// animation (PNG frames) goes through the compositor too
await S((st) => { const s = st.useStudio.getState(); s.commit('r', { doc: { ...s.doc, render: { ...s.doc.render, width: 64, height: 36 }, timeline: { ...s.doc.timeline, start: 1, end: 2, frame: 1 } } }); });
const anim = await S(async (st) => {
  const r = await st.renderAnimation({ cancelled: false }, 'png', () => {});
  const buf = new Uint8Array(await r.blob.arrayBuffer());
  let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
});
const zip = Buffer.from(anim, 'base64');
const pngs = [];
for (let p = 0; p + 30 < zip.length;) {
  if (zip.readUInt32LE(p) !== 0x04034b50) break;
  const method = zip.readUInt16LE(p + 8), csize = zip.readUInt32LE(p + 18), nlen = zip.readUInt16LE(p + 26), xlen = zip.readUInt16LE(p + 28);
  const data = zip.subarray(p + 30 + nlen + xlen, p + 30 + nlen + xlen + csize);
  pngs.push((method === 8 ? inflateRawSync(data) : data).toString('base64'));
  p += 30 + nlen + xlen + csize;
}
const animCheck = await S(async (st, pngs) => {
  // the composited frame vs a plain still of the same frame (inverted)
  const s = st.useStudio.getState();
  const comp = s.doc.compositor;
  s.commit('c', { doc: { ...s.doc, compositor: { ...comp, enabled: false }, timeline: { ...s.doc.timeline, frame: 1 } } });
  const plain = await st.renderStill({ cancelled: false }, () => {});
  const pp = plain.getContext('2d').getImageData(0, 0, plain.width, plain.height).data;
  const im = new Image(); im.src = 'data:image/png;base64,' + pngs[0]; await im.decode();
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; c.getContext('2d').drawImage(im, 0, 0);
  const fp = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const I = st.compositor.image;
  let worst = 0;
  for (let i = 0; i < fp.length; i += 4 * 13) for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(Math.round(I.linearToSrgb(1 - I.srgbToLinear(pp[i + k] / 255)) * 255) - fp[i + k]));
  const s2 = st.useStudio.getState();
  s2.commit('c', { doc: { ...s2.doc, compositor: { ...comp, enabled: true } } });
  return { worst, w: c.width, plainW: plain.width };
}, pngs);
ok(pngs.length === 2 && animCheck.w === 64 && animCheck.worst <= 2, `animation render (PNG frames): ${pngs.length} frames, frame 1 is composited (worst error ${animCheck.worst})`);

// ================= worker speed at 1280×720
const perf = await S(async (st) => {
  const w = 1280, h = 720;
  const d = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { const x = i % w; d.set([x / w, 0.5, (i / w) / h, 1], i * 4); }
  const image = { w, h, ch: 4, d };
  const passes = { image, alpha: { w, h, ch: 1, d: new Float32Array(w * h).fill(1) }, depth: { w, h, ch: 1, d: new Float32Array(w * h).fill(100) }, normal: { w, h, ch: 4, d: new Float32Array(w * h * 4) } };
  const graph = { nodes: [{ id: 'rl', type: 'rlayers', x: 0, y: 0, values: {} }, { id: 'b', type: 'blur', x: 0, y: 0, values: { 'Size X': 8, 'Size Y': 8 } }, { id: 'cb', type: 'colorbalance', x: 0, y: 0, values: { 'Gain ×': 1.2 } }, { id: 'co', type: 'composite', x: 0, y: 0, values: {} }],
    links: [{ from: 'rl', out: 'Image', to: 'b', in: 'Image' }, { from: 'b', out: 'Image', to: 'cb', in: 'Image' }, { from: 'cb', out: 'Image', to: 'co', in: 'Image' }] };
  const t0 = performance.now();
  const r = await st.compositor.evaluateAsync(graph, { w, h, passes, frame: 1, fps: 24, start: 1, end: 1, images: {} });
  return { ms: performance.now() - t0, inner: r.ms, ok: r.composite?.w === 1280 };
});
ok(perf.ok && perf.ms < 8000, `1280×720 blur + colour balance in the worker: ${perf.ms.toFixed(0)} ms (graph ${perf.inner.toFixed(0)} ms)`);

// ================= editor UI
await S((st) => { const s = st.useStudio.getState(); s.commit('c', { doc: { ...s.doc, compositor: undefined } }); });
await page.click('[data-testid=toggle-compositor]');
await page.waitForSelector('[data-testid=comp-editor]');
await page.click('[data-testid=comp-use-nodes]');
await page.waitForSelector('[data-testid=comp-canvas]');
let g = await S((st) => st.useStudio.getState().doc.compositor);
ok(g.enabled && g.nodes.length === 3 && g.links.length === 2, 'Use Nodes: Render Layers → Composite + Viewer, compositor on');
await page.click('[data-testid=comp-add]');
await page.click('[data-testid=comp-add-invert]');
g = await S((st) => st.useStudio.getState().doc.compositor);
const inv = g.nodes.find((n) => n.type === 'invert');
const rl = g.nodes.find((n) => n.type === 'rlayers');
const vw = g.nodes.find((n) => n.type === 'viewer');
await S((st, ids) => { const s = st.useStudio.getState(); const c = s.doc.compositor; s.commit('m', { doc: { ...s.doc, compositor: { ...c, nodes: c.nodes.map((n) => (n.id === ids.inv ? { ...n, x: 280, y: 200 } : n.id === ids.vw ? { ...n, x: 560, y: 200 } : n)) } } }); }, { inv: inv.id, vw: vw.id });
await page.waitForTimeout(150);
const drag = async (from, to) => {
  const a = await page.locator(`[data-comp-out="${from}"]`).boundingBox();
  const b = await page.locator(`[data-comp-in="${to}"]`).boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
};
await drag(`${rl.id}|Image`, `${inv.id}|Color`);
await drag(`${inv.id}|Color`, `${vw.id}|Image`);
g = await S((st) => st.useStudio.getState().doc.compositor);
ok(g.links.some((l) => l.from === rl.id && l.to === inv.id && l.in === 'Color') && g.links.some((l) => l.from === inv.id && l.to === vw.id), 'dragging wires links Render Layers → Invert → Viewer');
await page.click('[data-testid=comp-render-passes]');
await page.waitForFunction(() => /ms/.test(document.querySelector('[data-testid=comp-status]')?.textContent ?? ''), null, { timeout: 60000 });
await page.waitForTimeout(400);
const back = await page.evaluate(() => { const c = document.querySelector('[data-testid=comp-backdrop-canvas]'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let bright = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200) bright++; return { w: c.width, bright, n: d.length / 4 }; });
ok(back.w > 0 && back.bright > back.n * 0.3, `backdrop shows the Viewer output (inverted render: ${back.bright} of ${back.n} pixels bright)`);
await shot(page, 'p66-compositor');
// mute + delete with keys over the editor
await page.click(`[data-comp-header="${inv.id}"]`);
await page.keyboard.press('m');
ok(await S((st, id) => st.useStudio.getState().doc.compositor.nodes.find((n) => n.id === id).mute, inv.id), 'M mutes the selected node');
await page.keyboard.press('x');
g = await S((st) => st.useStudio.getState().doc.compositor);
ok(!g.nodes.some((n) => n.id === inv.id) && !g.links.some((l) => l.from === inv.id || l.to === inv.id) && g.nodes.length === 3, 'X deletes the node and its links (the 3D scene is untouched)');
ok((await S((st) => st.useStudio.getState().doc.objects.length)) === 3, 'scene objects are not deleted by keys over the compositor');
// option editing through the UI (blur size)
await page.click('[data-testid=comp-add]');
await page.click('[data-testid=comp-add-blur]');
const bl = await S((st) => st.useStudio.getState().doc.compositor.nodes.find((n) => n.type === 'blur').id);
await page.fill(`[data-comp-option="${bl}:Size X"]`, '12');
ok((await S((st, id) => st.useStudio.getState().doc.compositor.nodes.find((n) => n.id === id).values['Size X'], bl)) === 12, 'node options are edited in place');
await page.uncheck('[data-testid=comp-enabled]');
ok((await S((st) => st.useStudio.getState().doc.compositor.enabled)) === false, '"Use compositor" toggles off');
await page.check('[data-testid=comp-enabled]');

// ================= save / load
const rt = await S((st) => { const d = st.useStudio.getState().doc; const back = st.parseDoc(st.serializeDoc(d)); return { a: JSON.stringify(d.compositor), b: JSON.stringify(back.compositor) }; });
ok(rt.a === rt.b && rt.a.length > 50, 'compositor tree saves and loads with the scene');
await page.click('[data-testid=comp-close]');
ok(!(await page.isVisible('[data-testid=comp-editor]')), 'compositor editor closes');

await finish(browser, problems);
