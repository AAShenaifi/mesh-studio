// Motion study helpers: the assembly as the motion study drives it, and video / frame export.
import { useMemo } from 'react';
import { assemblyAt } from './solve';
import { useAsm } from './store';
import type { Assembly } from './types';

/** Assembly with the motion study applied (when its panel is open). */
export function liveAssembly(s: { asm: Assembly; motionOpen: boolean; motionT: number }): Assembly {
  return s.motionOpen ? assemblyAt(s.asm, s.motionT) : s.asm;
}
export function useMotionAsm(): Assembly {
  const asm = useAsm((s) => s.asm);
  const open = useAsm((s) => s.motionOpen);
  const t = useAsm((s) => s.motionT);
  return useMemo(() => liveAssembly({ asm, motionOpen: open, motionT: t }), [asm, open, t]);
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

export interface MotionExport { blob: Blob; name: string; frames: number; codec?: string; width: number; height: number }

/** Renders every frame of the motion study from the assembly viewport and encodes MP4 (WebCodecs) or a PNG sequence (zip). */
export async function exportMotion(canvas: HTMLCanvasElement, format: 'mp4' | 'png', onProgress?: (f: number, n: number) => void): Promise<MotionExport> {
  const st = useAsm.getState();
  const mo = st.asm.motion;
  if (!mo || !mo.tracks.length) throw new Error('Add keys to the motion study first.');
  const fps = Math.max(1, Math.min(120, Math.round(mo.fps)));
  const n = Math.max(1, Math.round(mo.duration * fps) + 1);
  const t0 = st.motionT, wasPlaying = st.playing;
  useAsm.setState({ motionOpen: true, playing: false });
  let w = canvas.width, h = canvas.height;
  w -= w % 2; h -= h % 2;
  const grab = document.createElement('canvas');
  grab.width = w; grab.height = h;
  const g2 = grab.getContext('2d')!;
  const render = async (f: number) => {
    useAsm.setState({ motionT: Math.min(mo.duration, f / fps) });
    await frame(); await frame();
    g2.drawImage(canvas, 0, 0, w, h, 0, 0, w, h);
    onProgress?.(f + 1, n);
  };
  try {
    if (format === 'png') {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      for (let f = 0; f < n; f++) {
        await render(f);
        const blob = await new Promise<Blob>((res) => grab.toBlob((b) => res(b!), 'image/png'));
        zip.file(`frame_${String(f).padStart(4, '0')}.png`, blob);
      }
      return { blob: await zip.generateAsync({ type: 'blob' }), name: 'motion-frames.zip', frames: n, width: w, height: h };
    }
    if (typeof VideoEncoder === 'undefined') throw new Error('This browser cannot encode video (no WebCodecs). Export PNG frames instead.');
    const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
    const bitrate = Math.round(w * h * fps * 0.2);
    const candidates: Array<[string, 'avc' | 'vp9' | 'av1']> = [[w * h <= 921600 ? 'avc1.42001f' : 'avc1.640028', 'avc'], ['vp09.00.40.08', 'vp9'], ['av01.0.08M.08', 'av1']];
    let chosen: [string, 'avc' | 'vp9' | 'av1'] | null = null;
    for (const c of candidates) {
      try { if ((await VideoEncoder.isConfigSupported({ codec: c[0], width: w, height: h, bitrate, framerate: fps })).supported) { chosen = c; break; } } catch { /* next codec */ }
    }
    if (!chosen) throw new Error('This browser cannot encode MP4 video. Export PNG frames instead.');
    const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: chosen[1], width: w, height: h, frameRate: fps }, fastStart: 'in-memory' });
    let encErr: Error | null = null;
    const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { encErr = e as Error; } });
    enc.configure({ codec: chosen[0], width: w, height: h, bitrate, framerate: fps });
    for (let f = 0; f < n; f++) {
      await render(f);
      const vf = new VideoFrame(grab, { timestamp: Math.round((f * 1e6) / fps), duration: Math.round(1e6 / fps) });
      enc.encode(vf, { keyFrame: f % (fps * 2) === 0 });
      vf.close();
      if (encErr) throw encErr;
    }
    await enc.flush();
    enc.close();
    muxer.finalize();
    return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), name: 'motion.mp4', frames: n, codec: chosen[0], width: w, height: h };
  } finally {
    useAsm.setState({ motionT: t0, playing: wasPlaying });
  }
}
