// Builds a clean three.js scene from the Studio document for rendering (path tracer or rasteriser):
// evaluated meshes with physical materials, the scene lights, the world and the active camera.
import { evalDoc } from '../depsgraph';
import {
  AgXToneMapping, ACESFilmicToneMapping, Color, DataTexture, DirectionalLight, DoubleSide, FloatType, LinearFilter, MeshBasicMaterial, PlaneGeometry, RedFormat, RGBAFormat, EquirectangularReflectionMapping, Euler, Mesh, MeshPhysicalMaterial, NeutralToneMapping,
  NoToneMapping, Object3D, PerspectiveCamera, PointLight, RectAreaLight, Scene, SpotLight, Vector3, type Texture, type ToneMapping,
} from 'three';
import { PhysicalCamera, PhysicalSpotLight, ProceduralEquirectTexture } from 'three-gpu-pathtracer';
import { evaluatedMesh, renderGeometry } from '../eval';
import { decorateMaterial } from '../materialMaps';
import { isMesh, objectMatrix, renderOf, timelineOf, worldOf } from '../store';
import { addPhysicsToScene } from '../physics/render';
import { animatedDoc } from '../anim';
import { imageTexture } from '../imageTexture';
import { frameAt } from '../gpencil';
import { gpShown, strokeMeshes } from '../gpMods';
import type { StudioDoc, StudioObject, WorldSettings } from '../types';

/** HDR images loaded this session, by name (not saved in the scene file). */
export const hdris = new Map<string, Texture>();
export const hdriState: { current: string | null } = { current: null };

export function toneMappingOf(t: string): ToneMapping {
  return t === 'agx' ? AgXToneMapping : t === 'aces' ? ACESFilmicToneMapping : t === 'neutral' ? NeutralToneMapping : NoToneMapping;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Environment texture for the world settings (equirect, three's Y-up; rotated into Z-up by the scene). */
export function worldTexture(w: WorldSettings): Texture {
  if (w.mode === 'hdri' && hdriState.current && hdris.get(hdriState.current)) return hdris.get(hdriState.current)!;
  const tex = new ProceduralEquirectTexture(256, 128);
  const top = new Color(w.top), hor = new Color(w.horizon), bot = new Color(w.bottom);
  tex.generationCallback = (polar, _uv, _coord, color) => {
    const elev = Math.PI / 2 - polar.phi; // +π/2 up … −π/2 down
    if (w.mode === 'color') { color.copy(top); return; }
    if (w.mode === 'studio') {
      // soft studio: bright overhead softbox and a key panel, dark floor
      const up = Math.max(0, Math.sin(elev));
      const panel = Math.exp(-((polar.theta - 0.8) ** 2) * 6) * Math.exp(-((elev - 0.5) ** 2) * 10);
      const g = 0.12 + up * 0.9 + panel * 2.5;
      color.setRGB(g, g, g * 1.02);
      if (elev < 0) color.setRGB(0.06, 0.06, 0.065);
      return;
    }
    if (elev >= 0) color.copy(hor).lerp(top, smooth(Math.min(1, elev / (Math.PI / 2)) ** 0.6));
    else color.copy(hor).lerp(bot, smooth(Math.min(1, -elev / 0.35)));
  };
  tex.update();
  return tex;
}

export function applyWorld(scene: Scene, w: WorldSettings, transparent: boolean): Texture {
  const tex = worldTexture(w);
  tex.mapping = EquirectangularReflectionMapping;
  scene.environment = tex;
  scene.environmentIntensity = w.strength;
  scene.background = !transparent && w.showBackground ? tex : transparent ? null : new Color('#1d1a22');
  scene.backgroundIntensity = w.strength;
  const rot = new Euler(Math.PI / 2, (w.rotation * Math.PI) / 180, 0, 'XYZ');
  scene.environmentRotation.copy(rot);
  scene.backgroundRotation.copy(rot);
  return tex;
}

function materialsFor(o: StudioObject, doc: StudioDoc) {
  return (o.materials.length ? o.materials : ['']).map((id) => {
    const m = doc.materials.find((x) => x.id === id) ?? doc.materials[0];
    const mat = new MeshPhysicalMaterial({
      color: new Color(m?.color ?? '#b9b4c8'), metalness: m?.metalness ?? 0, roughness: m?.roughness ?? 0.5,
      emissive: new Color(m?.emissive ?? '#000000'), emissiveIntensity: m?.emissiveStrength ?? 0,
      transmission: m?.transmission ?? 0, ior: m?.ior ?? 1.45, thickness: (m?.transmission ?? 0) > 0 ? 5 : 0,
      opacity: m?.opacity ?? 1, transparent: (m?.opacity ?? 1) < 1, clearcoat: m?.clearcoat ?? 0,
    });
    decorateMaterial(mat, m, doc.textures);
    return mat;
  });
}

const iesCache = new WeakMap<object, Map<number, { profile: Texture; cookie: Texture }>>();
/** A light profile as a line of brightness (path tracer) and as a round slide in front of the lamp (fast renders). */
function iesTextures(p: { candela: number[] }, half: number) {
  let m = iesCache.get(p);
  if (!m) iesCache.set(p, (m = new Map()));
  const hit = m.get(half);
  if (hit) return hit;
  const max = Math.max(...p.candela) || 1;
  const at = (deg: number) => { const i = Math.max(0, Math.min(p.candela.length - 1, (deg / 180) * (p.candela.length - 1))), k = Math.floor(i); return (p.candela[k]! + ((p.candela[k + 1] ?? p.candela[k]!) - p.candela[k]!) * (i - k)) / max; };
  const line = new DataTexture(Float32Array.from({ length: 180 }, (_, i) => at(i)), 180, 1, RedFormat, FloatType);
  line.minFilter = line.magFilter = LinearFilter;
  line.needsUpdate = true;
  const n = 256, px = new Uint8Array(n * n * 4), tan = Math.tan((half * Math.PI) / 180);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const r = Math.hypot(((x + 0.5) / n) * 2 - 1, ((y + 0.5) / n) * 2 - 1), v = Math.round(255 * at((Math.atan(r * tan) * 180) / Math.PI));
    px.set([v, v, v, 255], (y * n + x) * 4);
  }
  const cookie = new DataTexture(px, n, n, RGBAFormat);
  cookie.minFilter = cookie.magFilter = LinearFilter;
  cookie.needsUpdate = true;
  const out = { profile: line as Texture, cookie: cookie as Texture };
  m.set(half, out);
  return out;
}

/** Light power → three.js intensity at millimetre scale (tuned so Blender-like values look right). */
export function lightObject(o: StudioObject, profiles: StudioDoc['iesProfiles'] = []): Object3D | null {
  const L = o.light;
  if (!L) return null;
  const ies = L.ies && (L.type === 'spot' || L.type === 'point') ? profiles.find((p) => p.id === L.ies) : undefined;
  const color = new Color(L.color);
  let light: Object3D;
  if (L.type === 'sun') {
    const d = new DirectionalLight(color, L.power);
    d.castShadow = L.castShadow;
    d.shadow.mapSize.set(2048, 2048);
    d.shadow.camera.left = d.shadow.camera.bottom = -300;
    d.shadow.camera.right = d.shadow.camera.top = 300;
    d.shadow.camera.near = 1;
    d.shadow.camera.far = 3000;
    d.shadow.bias = -0.0005;
    d.position.set(0, 0, 0);
    d.target.position.set(0, 0, -1);
    d.add(d.target);
    light = d;
  } else if (ies) {
    const half = L.type === 'spot' ? Math.min(85, L.spotSize / 2) : 85;
    const sp = new PhysicalSpotLight(color, L.power * 10, 0, (half * Math.PI) / 180, L.type === 'spot' ? L.spotBlend : 0, 2) as unknown as SpotLight & { iesMap: Texture | null; radius: number };
    sp.castShadow = L.castShadow;
    sp.shadow.mapSize.set(1024, 1024);
    sp.target.position.set(0, 0, -1);
    sp.add(sp.target);
    sp.radius = L.radius;
    const t = iesTextures(ies, half);
    sp.iesMap = t.profile;
    sp.map = t.cookie;
    light = sp;
  } else if (L.type === 'spot') {
    const sp = new SpotLight(color, L.power * 10, 0, (L.spotSize * Math.PI) / 360, L.spotBlend, 2);
    sp.castShadow = L.castShadow;
    sp.shadow.mapSize.set(1024, 1024);
    sp.target.position.set(0, 0, -1);
    sp.add(sp.target);
    (sp as SpotLight & { radius?: number }).radius = L.radius;
    light = sp;
  } else if (L.type === 'area') {
    const a = new RectAreaLight(color, (L.power / Math.max(1, L.width * L.height)) * 4, L.width, L.height);
    // RectAreaLight faces −Z already in its local space
    light = a;
  } else {
    const p = new PointLight(color, L.power * 10, 0, 2);
    p.castShadow = L.castShadow;
    p.shadow.mapSize.set(1024, 1024);
    p.shadow.camera.near = 0.5;
    p.shadow.camera.far = 5000;
    p.shadow.bias = -0.002;
    (p as PointLight & { radius?: number }).radius = L.radius;
    light = p;
  }
  light.matrixAutoUpdate = false;
  light.matrix.copy(objectMatrix(o));
  light.name = o.name;
  return light;
}

/** A camera object as a three.js camera (aspect from the render size). */
export function cameraObject(o: StudioObject, aspect: number): PerspectiveCamera & { fStop: number; focusDistance: number } {
  const c = o.camera!;
  // 36 mm sensor across the wider side
  const vfov = aspect >= 1 ? (2 * Math.atan(36 / aspect / (2 * c.lens)) * 180) / Math.PI : (2 * Math.atan(36 / (2 * c.lens)) * 180) / Math.PI;
  const cam = new PhysicalCamera(vfov, aspect, c.clipStart, c.clipEnd) as PerspectiveCamera & { fStop: number; focusDistance: number };
  const m = objectMatrix(o);
  m.decompose(cam.position, cam.quaternion, new Vector3());
  cam.up.set(0, 0, 1);
  cam.updateMatrixWorld();
  return cam;
}

export interface BuiltScene {
  scene: Scene;
  camera: PerspectiveCamera | null;
  dispose: () => void;
}

/** The scene at a frame (animated values applied). */
export async function buildRenderScene(doc0: StudioDoc, opts: { aspect?: number; frame?: number; shadows?: boolean } = {}): Promise<BuiltScene> {
  const doc = evalDoc(opts.frame !== undefined ? animatedDoc({ ...doc0, timeline: { ...timelineOf(doc0), frame: opts.frame } }, opts.frame) : doc0);
  const scene = new Scene();
  const disposers: Array<() => void> = [];
  const r = renderOf(doc);
  for (const o of doc.objects) {
    if (!o.visible || o.renderHide) continue;
    if (isMesh(o)) {
      const em = await evaluatedMesh(o, doc);
      const rg = renderGeometry(em, o.smooth, o.autoSmooth, Math.max(1, o.materials.length));
      const mats = materialsFor(o, doc);
      const mesh = new Mesh(rg.geometry, mats.length === 1 ? mats[0] : mats);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(objectMatrix(o));
      mesh.castShadow = mesh.receiveShadow = !!opts.shadows;
      mesh.name = o.name;
      mesh.userData.studioId = o.id;
      scene.add(mesh);
      disposers.push(() => { rg.geometry.dispose(); mats.forEach((m) => m.dispose()); });
    } else if (o.kind === 'gpencil' && o.gpencil) {
      const frame = timelineOf(doc).frame;
      for (const l of o.gpencil.layers) {
        if (!l.visible) continue;
        for (const st of gpShown(frameAt(l, frame)?.strokes ?? [], o.gpModifiers, frame)) for (const x of strokeMeshes(st, l.opacity)) {
          x.matrixAutoUpdate = false;
          x.matrix.copy(objectMatrix(o));
          x.userData.studioId = o.id;
          scene.add(x);
          disposers.push(() => { const m = x as Mesh; m.geometry.dispose(); (m.material as MeshPhysicalMaterial).dispose(); });
        }
      }
    } else if (o.kind === 'image' && o.image?.render) {
      const t = await imageTexture(o.image.src);
      const g = new PlaneGeometry(o.image.width, o.image.height), mat = new MeshBasicMaterial({ map: t, transparent: o.image.opacity < 1, opacity: o.image.opacity, side: DoubleSide });
      const m = new Mesh(g, mat);
      m.matrixAutoUpdate = false;
      m.matrix.copy(objectMatrix(o));
      scene.add(m);
      disposers.push(() => { g.dispose(); mat.dispose(); });
    } else if (o.kind === 'light') {
      const l = lightObject(o, doc.iesProfiles);
      if (l) scene.add(l);
    }
  }
  // particles, hair and fluid surfaces at this frame
  disposers.push(addPhysicsToScene(scene, doc, timelineOf(doc).frame, !!opts.shadows));
  const tex = applyWorld(scene, worldOf(doc), r.transparent);
  if (!hdris.has(hdriState.current ?? '') || worldOf(doc).mode !== 'hdri') disposers.push(() => tex.dispose());
  const camObj = doc.objects.find((o) => o.id === doc.activeCamera && o.kind === 'camera') ?? doc.objects.find((o) => o.kind === 'camera');
  const camera = camObj ? cameraObject(camObj, opts.aspect ?? r.width / r.height) : null;
  if (camera && camObj?.camera) {
    const c = camObj.camera;
    // depth of field for the path tracer (PhysicalCamera fields)
    camera.fStop = c.dof ? c.fStop : 1e6;
    camera.focusDistance = c.focusDistance;
    const target = c.target ? doc.objects.find((x) => x.id === c.target) : null;
    if (target) { camera.lookAt(new Vector3(...target.position)); camera.updateMatrixWorld(); }
  }
  scene.updateMatrixWorld(true);
  return { scene, camera, dispose: () => disposers.forEach((d) => d()) };
}
