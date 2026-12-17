// Render denoising (src/features/render/denoise.ts): how strongly the finished image is smoothed for a
// sample count, and the notice shown when a render's time limit cut it short. The blur itself runs on
// the GPU and is checked in the app.
import { denoiseParams, stoppedEarlyNote, transmissiveBouncesFor } from '../../src/features/render/denoise';
import { check, summary } from './harness';

// --- Strength follows the grain: fewer samples, stronger smoothing --------------------------------
const t = (n: number) => denoiseParams(n).threshold;
check(t(16) > t(64) && t(64) > t(256), 'threshold falls as samples rise (16 > 64 > 256)');
check(Math.abs(t(64) - 0.05) < 1e-9, '64 samples (CAD Standard) → threshold 0.05');
check(t(1) === 0.12 && t(0) === 0.12, 'very few samples are capped at 0.12 (edges still kept)');
check(t(1024) >= 0.03 && t(100000) === 0.03, 'many samples never go below 0.03');
check(denoiseParams(64).sigma > 0 && denoiseParams(64).kSigma > 0, 'blur radius is positive');

// --- Glass bounces never shrink the sample table below the library default ------------------------
check(transmissiveBouncesFor(4) === 10 && transmissiveBouncesFor(5) === 10, 'CAD Standard (4) and Studio default (5) bounces → 10, not 6 or 5');
check(transmissiveBouncesFor(12) === 12, 'more bounces than 10 are kept');

// --- The early-stop notice ------------------------------------------------------------------------
const still = stoppedEarlyNote(212.7, 1024, 30);
check(still.includes('212 of 1024 samples') && still.includes('30-minute'), 'still: samples reached, asked and the limit');
check(still.includes('this image'), 'still: speaks of the image');
const anim = stoppedEarlyNote(40, 128, 20, { early: 3, total: 48 });
check(anim.startsWith('3 of 48 frames') && anim.includes('40 of 128 samples') && !anim.includes('this image'), 'animation: frames cut short and the lowest count');

process.exit(summary());
