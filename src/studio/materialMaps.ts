// Applies a material's image texture or baked shader nodes to a three.js material (viewport, renders, GLB).
import type { MeshPhysicalMaterial, MeshStandardMaterial } from 'three';
import { bakeGraph, imagesReady } from './nodes';
import { rawTexture, threeTexture } from './textures';
import type { StudioMaterial, StudioTexture } from './types';

export function decorateMaterial(mat: MeshStandardMaterial | MeshPhysicalMaterial, m: StudioMaterial | undefined, textures: StudioTexture[] = []): void {
  if (!m) return;
  if (m.nodes && imagesReady(m.nodes, textures)) {
    const b = bakeGraph(m.nodes, textures);
    mat.color.set('#ffffff');
    mat.map = b.map;
    mat.roughness = 1;
    mat.metalness = 1;
    mat.roughnessMap = b.rmMap;
    mat.metalnessMap = b.rmMap;
    if (b.emissiveMap) { mat.emissive.set('#ffffff'); mat.emissiveMap = b.emissiveMap; mat.emissiveIntensity = b.emissiveStrength; }
    if (b.normalMap) mat.normalMap = b.normalMap;
    if (b.transparent) { mat.transparent = true; mat.alphaTest = 0.02; }
    return;
  }
  if (m.normalMap) {
    const t = textures.find((x) => x.id === m.normalMap);
    if (t) mat.normalMap = rawTexture(t);
  }
  if (m.map) {
    const t = textures.find((x) => x.id === m.map);
    if (t) { mat.map = threeTexture(t); mat.color.set('#ffffff'); }
  }
}
