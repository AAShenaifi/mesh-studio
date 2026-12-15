// Animated glTF export: object transforms over the frame range (keyframes and baked rigid bodies) as
// node animation, cloth / soft body caches as morph-target animation, and the particles / hair / liquid
// of the current frame as static meshes.
import { AnimationClip, Color, Group, Mesh, MeshStandardMaterial, NumberKeyframeTrack, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack, Float32BufferAttribute, type KeyframeTrack } from 'three';
import { saveBlob, safeName } from '../../features/export/writers';
import { evaluate, MODIFIERS } from '../mesh/modifiers';
import type { Poly } from '../mesh/poly';
import { renderGeometry } from '../eval';
import { decorateMaterial } from '../materialMaps';
import { isMesh, objectMatrix, timelineOf, useStudio } from '../store';
import type { StudioDoc, StudioObject } from '../types';
import { caches, cachedMesh } from './cache';
import { physicsRenderParts } from './render';
import { docAt, simRange } from './sim';

const syncEval = (o: StudioObject, base: Poly) => {
  const mods = o.modifiers.filter((m) => m.show && !MODIFIERS[m.type].async && m.type !== 'boolean');
  return mods.length ? (evaluate(base, mods) as Poly) : base;
};

/** Builds the animated GLB (ArrayBuffer) for the visible meshes (or the selection). */
export async function buildAnimatedGlb(doc: StudioDoc = useStudio.getState().doc, opts: { maxMorphFrames?: number; ids?: string[] } = {}): Promise<{ data: ArrayBuffer; tracks: number; morphFrames: number }> {
  const { start, end, fps } = simRange(doc);
  const objs = doc.objects.filter((o) => isMesh(o) && (opts.ids ? opts.ids.includes(o.id) : o.visible && !o.renderHide));
  const group = new Group();
  const tracks: KeyframeTrack[] = [];
  const used = new Set<string>();
  const nodeName = (n: string) => {
    let base = n.replace(/[.\s[\]:/]+/g, '_') || 'Object';
    let k = 1;
    while (used.has(base)) base = `${base}_${k++}`;
    used.add(base);
    return base;
  };
  const frames: number[] = [];
  for (let f = start; f <= end; f++) frames.push(f);
  const times = frames.map((f) => (f - start) / fps);
  const docs = frames.map((f) => docAt(doc, f));
  let morphFrames = 0;
  for (const o of objs) {
    const vt = caches.vertex.get(o.id);
    const base = vt ? cachedMesh(o, start) ?? o.mesh : o.mesh;
    const rg = renderGeometry(syncEval(o, base), o.smooth, o.autoSmooth, Math.max(1, o.materials.length));
    const mats = (o.materials.length ? o.materials : ['']).map((id) => {
      const m = doc.materials.find((x) => x.id === id) ?? doc.materials[0];
      const mat = new MeshStandardMaterial({ name: m?.name, color: new Color(m?.color ?? '#b9b4c8'), metalness: m?.metalness ?? 0, roughness: m?.roughness ?? 0.5, transparent: (m?.opacity ?? 1) < 1, opacity: m?.opacity ?? 1 });
      decorateMaterial(mat, m, doc.textures);
      return mat;
    });
    const node = new Mesh(rg.geometry, mats.length === 1 ? mats[0] : mats);
    node.name = nodeName(o.name);
    const o0 = docs[0]!.objects.find((x) => x.id === o.id)!;
    node.position.set(...o0.position);
    node.rotation.set(...o0.rotation);
    node.scale.set(...o0.scale);
    group.add(node);
    // transform animation (keyframes, baked rigid bodies, Track To)
    const moving = !!o.anim && Object.keys(o.anim).some((k) => /^(position|rotation|scale)\./.test(k)) || !!o.nla?.tracks.some((t) => t.strips.length) || caches.rigid.has(o.id);
    if (moving) {
      const P: number[] = [], Q: number[] = [], S: number[] = [];
      const q = new Quaternion(), p = new Vector3(), s = new Vector3();
      for (const d of docs) {
        const od = d.objects.find((x) => x.id === o.id)!;
        objectMatrix(od).decompose(p, q, s);
        P.push(p.x, p.y, p.z);
        Q.push(q.x, q.y, q.z, q.w);
        S.push(s.x, s.y, s.z);
      }
      tracks.push(new VectorKeyframeTrack(`${node.name}.position`, times, P), new QuaternionKeyframeTrack(`${node.name}.quaternion`, times, Q), new VectorKeyframeTrack(`${node.name}.scale`, times, S));
    }
    // cloth / soft body: morph targets sampled over the range
    if (vt) {
      const maxM = Math.max(2, opts.maxMorphFrames ?? 48);
      const step = Math.max(1, Math.ceil((frames.length - 1) / maxM));
      const sampled: number[] = [];
      for (let i = step; i < frames.length; i += step) sampled.push(i);
      if (sampled[sampled.length - 1] !== frames.length - 1) sampled.push(frames.length - 1);
      const morphs: Float32BufferAttribute[] = [];
      for (const i of sampled) {
        const m = cachedMesh(o, frames[i]!);
        if (!m) continue;
        const g = renderGeometry(syncEval(o, m), o.smooth, o.autoSmooth, Math.max(1, o.materials.length)).geometry;
        const a = g.getAttribute('position') as Float32BufferAttribute;
        if (a.count === rg.geometry.getAttribute('position').count) morphs.push(new Float32BufferAttribute(a.array as Float32Array, 3));
        g.dispose();
      }
      if (morphs.length) {
        rg.geometry.morphAttributes.position = morphs;
        node.updateMorphTargets();
        const kt: number[] = [0], kv: number[] = new Array(morphs.length).fill(0);
        sampled.slice(0, morphs.length).forEach((fi, j) => {
          kt.push(times[fi]!);
          for (let k = 0; k < morphs.length; k++) kv.push(k === j ? 1 : 0);
        });
        tracks.push(new NumberKeyframeTrack(`${node.name}.morphTargetInfluences`, kt, kv));
        morphFrames += morphs.length;
      }
    }
  }
  // particles / hair / liquid of the current frame
  for (const part of physicsRenderParts(doc, timelineOf(doc).frame)) {
    const m = doc.materials.find((x) => x.id === part.material) ?? doc.materials[0];
    const mesh = new Mesh(part.geometry, new MeshStandardMaterial({ name: m?.name, color: new Color(m?.color ?? '#b9b4c8'), roughness: m?.roughness ?? 0.5, metalness: m?.metalness ?? 0 }));
    mesh.name = nodeName(part.name);
    group.add(mesh);
  }
  // glTF is Y-up in metres; Mesh Studio is Z-up in millimetres
  group.rotation.x = -Math.PI / 2;
  group.scale.setScalar(0.001);
  const clips = tracks.length ? [new AnimationClip('Simulation', times[times.length - 1] ?? 0, tracks)] : [];
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const data = (await new GLTFExporter().parseAsync(group, { binary: true, animations: clips })) as ArrayBuffer;
  group.traverse((n) => { if (n instanceof Mesh) n.geometry.dispose(); });
  return { data, tracks: tracks.length, morphFrames };
}

export async function exportAnimatedGlb() {
  const doc = useStudio.getState().doc;
  const { data } = await buildAnimatedGlb(doc);
  saveBlob(`${safeName(doc.name || 'scene')}-animated.glb`, data, 'model/gltf-binary');
}
