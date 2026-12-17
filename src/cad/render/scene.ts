// Builds the render scene for CAD bodies: physical materials from the appearances, a procedural
// (or loaded HDR) environment, a ground plane and an optional key light. Shared by the Render
// workspace viewport, the in-canvas path tracer and the final render. World is Z-up (like CAD).
import {
  ACESFilmicToneMapping, AgXToneMapping, BufferGeometry, Color, DirectionalLight, DoubleSide, EquirectangularReflectionMapping, Euler, Float32BufferAttribute, FrontSide, Group, Mesh,
  MeshPhysicalMaterial, NeutralToneMapping, PlaneGeometry, Scene, Uint32BufferAttribute, Vector3, type Texture, type ToneMapping,
} from 'three';
import { ProceduralEquirectTexture } from 'three-gpu-pathtracer';
import type { BodyMesh, CadDoc } from '../types';
import { resolveAppearance, type Appearance } from './appearances';
import { addLayerAttributes, layerTextures } from './printedLayers';
import { renderOf, type CadRenderSettings, type EnvPreset } from './store';

/** HDR environments loaded this session, by file name (not saved in the part file). */
export const loadedHdris = new Map<string, Texture>();

export const ENV_PRESETS: Array<[EnvPreset, string]> = [
  ['studio-soft', 'Soft Studio'],
  ['studio-bright', 'Bright Studio'],
  ['studio-dark', 'Dark Studio (strip lights)'],
  ['outdoor', 'Sunny Outdoor'],
  ['overcast', 'Overcast Sky'],
  ['warm-room', 'Warm Room'],
  ['hdri', 'Custom HDR image…'],
];

const smooth = (t: number) => t * t * (3 - 2 * t);
const envCache = new Map<string, Texture>();

/** Procedural equirect environment (three's Y-up; rotated to Z-up by the scene rotation). */
export function environmentTexture(preset: EnvPreset, hdriName: string | null): Texture {
  if (preset === 'hdri' && hdriName && loadedHdris.get(hdriName)) return loadedHdris.get(hdriName)!;
  const key = preset === 'hdri' ? 'studio-soft' : preset;
  const hit = envCache.get(key);
  if (hit) return hit;
  const tex = new ProceduralEquirectTexture(512, 256);
  const sky = new Color('#7fb2ec'), hor = new Color('#e6eef6'), earth = new Color('#5c5547'), warm = new Color('#ffd9a8');
  tex.generationCallback = (polar, _uv, _coord, color) => {
    const elev = Math.PI / 2 - polar.phi; // +π/2 up … −π/2 down
    const az = polar.theta;
    const up = Math.max(0, Math.sin(elev));
    switch (key) {
      case 'studio-bright': {
        const panel = Math.exp(-((az - 0.8) ** 2) * 5) * Math.exp(-((elev - 0.45) ** 2) * 8);
        const g = 0.55 + up * 0.9 + panel * 3;
        color.setRGB(g, g, g);
        if (elev < 0) color.setRGB(0.42, 0.42, 0.43);
        return;
      }
      case 'studio-dark': {
        // black room with two tall strip softboxes and a faint top light
        const strip = (c: number) => Math.exp(-((az - c) ** 2) * 60) * (elev > -0.1 && elev < 0.9 ? 1 : 0);
        const g = 0.015 + strip(0.9) * 6 + strip(-2.2) * 3 + Math.max(0, elev - 1.2) * 1.5;
        color.setRGB(g, g, g * 1.03);
        return;
      }
      case 'outdoor': {
        if (elev >= 0) color.copy(hor).lerp(sky, smooth(Math.min(1, elev / (Math.PI / 2)) ** 0.5));
        else color.copy(hor).lerp(earth, smooth(Math.min(1, -elev / 0.25)));
        // sun
        const sun = Math.exp(-(((az - 1.1) ** 2) + (elev - 0.75) ** 2) * 900) * 60;
        color.r += sun; color.g += sun * 0.95; color.b += sun * 0.85;
        return;
      }
      case 'overcast': {
        const g = elev >= 0 ? 0.75 + up * 0.35 : 0.32;
        color.setRGB(g, g, g * 1.02);
        return;
      }
      case 'warm-room': {
        const window = Math.exp(-((az + 0.6) ** 2) * 6) * Math.exp(-((elev - 0.25) ** 2) * 10) * 4;
        const base = elev >= 0 ? 0.35 + up * 0.3 : 0.18;
        color.copy(warm).multiplyScalar(base);
        color.r += window; color.g += window * 0.97; color.b += window * 0.92;
        return;
      }
      default: {
        // soft studio: overhead softbox and a key panel, darker floor
        const panel = Math.exp(-((az - 0.8) ** 2) * 6) * Math.exp(-((elev - 0.5) ** 2) * 10);
        const g = 0.14 + up * 0.85 + panel * 2.4;
        color.setRGB(g, g, g * 1.02);
        if (elev < 0) color.setRGB(0.1, 0.1, 0.105);
      }
    }
  };
  tex.update();
  envCache.set(key, tex);
  return tex;
}

export function toneMappingOf(t: CadRenderSettings['tone']): ToneMapping {
  return t === 'agx' ? AgXToneMapping : t === 'neutral' ? NeutralToneMapping : ACESFilmicToneMapping;
}

export function materialOf(a: Appearance): MeshPhysicalMaterial {
  const glass = (a.transmission ?? 0) > 0;
  const m = new MeshPhysicalMaterial({
    color: new Color(a.color),
    metalness: a.metalness,
    roughness: a.roughness,
    clearcoat: a.clearcoat ?? 0,
    clearcoatRoughness: 0.08,
    transmission: a.transmission ?? 0,
    ior: a.ior ?? 1.5,
    thickness: glass ? 4 : 0,
    opacity: a.opacity ?? 1,
    transparent: (a.opacity ?? 1) < 1,
    emissive: new Color(a.emissive ?? '#000000'),
    emissiveIntensity: a.emissiveStrength ?? 0,
    side: glass ? FrontSide : DoubleSide,
  });
  return m;
}

export function bodyGeometry(b: BodyMesh): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(b.vertices, 3));
  g.setAttribute('normal', new Float32BufferAttribute(b.normals, 3));
  g.setIndex(new Uint32BufferAttribute(b.triangles, 1));
  g.computeBoundingSphere();
  return g;
}

/** Centre and radius of all bodies, and the floor height. */
export function boundsOf(bodies: BodyMesh[]) {
  if (!bodies.length) return { center: new Vector3(), radius: 50, floor: 0 };
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, b.bbox[0][k]!); hi[k] = Math.max(hi[k]!, b.bbox[1][k]!); }
  const center = new Vector3((lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2);
  const radius = Math.max(1, Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2);
  return { center, radius, floor: lo[2]! };
}

export interface RenderContent {
  group: Group;
  meshes: Mesh[];
  key: DirectionalLight | null;
  dispose: () => void;
}

/** The bodies, ground and key light (no environment: see applyEnvironment). */
export function buildContent(bodies: BodyMesh[], doc: CadDoc, opts: { shadows: boolean; highlight?: number[] } = { shadows: true }): RenderContent {
  const r = renderOf(doc);
  const group = new Group();
  const meshes: Mesh[] = [];
  const { center, radius, floor } = boundsOf(bodies);
  bodies.forEach((b, i) => {
    const a = resolveAppearance(r.bodies[i]?.appearance, r.bodies[i]?.over, doc.material, doc.color);
    const mat = materialOf(a);
    if (opts.highlight?.includes(i) && !a.emissiveStrength) { mat.emissive = new Color('#3d8bff'); mat.emissiveIntensity = 0.18; }
    const geo = bodyGeometry(b);
    if (r.printed) {
      // layer lines measured from the print bed (the lowest body), like the Model tab's printed look
      addLayerAttributes(geo, floor, r.layerHeight);
      const t = layerTextures();
      mat.normalMap = t.normal;
      if (!mat.map) mat.map = t.colour;
    }
    const m = new Mesh(geo, mat);
    m.castShadow = opts.shadows;
    m.receiveShadow = opts.shadows;
    m.userData.cadBody = i;
    group.add(m);
    meshes.push(m);
  });
  if (r.ground) {
    const size = radius * 60;
    const gm = new MeshPhysicalMaterial({ color: new Color(r.groundColor), roughness: r.groundRoughness, metalness: 0 });
    const ground = new Mesh(new PlaneGeometry(size, size), gm);
    ground.position.set(center.x, center.y, floor - radius * 0.002);
    ground.receiveShadow = opts.shadows;
    ground.userData.ground = true;
    group.add(ground);
  }
  let key: DirectionalLight | null = null;
  if (r.keyLight) {
    key = new DirectionalLight('#ffffff', r.keyIntensity);
    const az = (r.keyAzimuth * Math.PI) / 180, el = (r.keyElevation * Math.PI) / 180;
    const dir = new Vector3(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el));
    key.position.copy(center).addScaledVector(dir, radius * 6);
    key.target.position.copy(center);
    key.castShadow = opts.shadows;
    const sc = key.shadow.camera;
    sc.left = sc.bottom = -radius * 2.5;
    sc.right = sc.top = radius * 2.5;
    sc.near = radius * 0.5;
    sc.far = radius * 14;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = radius * 0.002;
    group.add(key, key.target);
  }
  return {
    group, meshes, key,
    dispose: () => group.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh) { m.geometry.dispose(); (m.material as MeshPhysicalMaterial).dispose(); }
      if ((o as DirectionalLight).isDirectionalLight) (o as DirectionalLight).shadow.map?.dispose();
    }),
  };
}

/** Environment lighting and background on a scene. */
export function applyEnvironment(scene: Scene, r: CadRenderSettings, hdriName: string | null, transparent: boolean) {
  const tex = environmentTexture(r.env, hdriName);
  tex.mapping = EquirectangularReflectionMapping;
  scene.environment = tex;
  scene.environmentIntensity = r.brightness;
  scene.background = transparent || r.background === 'transparent' ? null : r.background === 'color' ? new Color(r.bgColor) : tex;
  scene.backgroundIntensity = r.brightness;
  const rot = new Euler(Math.PI / 2, (r.rotation * Math.PI) / 180, 0, 'XYZ');
  scene.environmentRotation.copy(rot);
  scene.backgroundRotation.copy(rot);
}
