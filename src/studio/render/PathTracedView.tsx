// "Rendered" viewport shading: the scene path traced live from the viewport camera (like Cycles).
import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { WebGLPathTracer } from 'three-gpu-pathtracer';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { renderOf, useStudio } from '../store';
import { buildRenderScene, toneMappingOf, type BuiltScene } from './renderScene';

export const liveRender = { samples: 0, total: 0, building: false, listeners: new Set<() => void>() };
let rectInit = false;

export function PathTracedView() {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as { addEventListener: (e: string, f: () => void) => void; removeEventListener: (e: string, f: () => void) => void } | null;
  const size = useThree((s) => s.size);
  const doc = useStudio((s) => s.doc);
  const pt = useRef<WebGLPathTracer | null>(null);
  const built = useRef<BuiltScene | null>(null);
  const ready = useRef(false);

  useEffect(() => {
    if (!rectInit) { RectAreaLightUniformsLib.init(); rectInit = true; }
    const p = new WebGLPathTracer(gl);
    p.renderDelay = 60;
    p.minSamples = 2;
    p.fadeDuration = 200;
    p.dynamicLowRes = true;
    p.lowResScale = 0.2;
    p.filterGlossyFactor = 0.5;
    pt.current = p;
    const tm = gl.toneMapping, ex = gl.toneMappingExposure;
    return () => {
      p.dispose();
      pt.current = null;
      built.current?.dispose();
      built.current = null;
      ready.current = false;
      gl.toneMapping = tm;
      gl.toneMappingExposure = ex;
    };
  }, [gl]);

  // rebuild the render scene when the document changes (debounced)
  useEffect(() => {
    let alive = true;
    liveRender.building = true;
    const t = setTimeout(async () => {
      const b = await buildRenderScene(doc, { aspect: size.width / Math.max(1, size.height) });
      if (!alive || !pt.current) { b.dispose(); return; }
      const r = renderOf(doc);
      gl.toneMapping = toneMappingOf(r.tone);
      gl.toneMappingExposure = r.exposure;
      pt.current.bounces = r.bounces;
      pt.current.setScene(b.scene, camera);
      built.current?.dispose();
      built.current = b;
      ready.current = true;
      liveRender.building = false;
      liveRender.total = r.samples;
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [doc, camera, gl, size.width, size.height]);

  useEffect(() => {
    if (!controls) return;
    const onChange = () => pt.current?.updateCamera();
    controls.addEventListener('change', onChange);
    return () => controls.removeEventListener('change', onChange);
  }, [controls]);

  useEffect(() => { pt.current?.updateCamera(); }, [size.width, size.height]);

  useFrame(() => {
    const p = pt.current;
    if (!p || !ready.current) {
      gl.setRenderTarget(null);
      gl.clear();
      return;
    }
    p.pausePathTracing = p.samples >= liveRender.total;
    p.renderSample();
    if (Math.floor(p.samples) !== liveRender.samples) {
      liveRender.samples = Math.floor(p.samples);
      liveRender.listeners.forEach((l) => l());
    }
  }, 1);
  return null;
}
