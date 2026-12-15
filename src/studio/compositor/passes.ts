// Extra render passes for the compositor: Z (camera depth), world normals and object / material
// index (rendered at 2× for anti-aliased ID mattes). Raster passes of the same scene and camera as
// the beauty render, read back as float images.
import {
  Color, DoubleSide, FloatType, LinearFilter, Mesh, NearestFilter, RGBAFormat, ShaderMaterial, UnsignedByteType, WebGLRenderTarget,
  type Camera, type Material, type Object3D, type Scene, type WebGLRenderer,
} from 'three';
import type { IdPass, Passes } from './engine';
import { fromBytes, img1, img4, type Img } from './image';
import type { StudioDoc } from '../types';

const VERT = /* glsl */ `
#include <common>
#include <batching_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
varying vec3 vViewPos;
varying vec3 vWorldNormal;
void main() {
  #include <batching_vertex>
  #include <beginnormal_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vViewPos = mvPosition.xyz;
  vWorldNormal = inverseTransformDirection(transformedNormal, viewMatrix);
}`;

// mode 0: depth + normal (float target), mode 1: ids, mode 2/3: packed 8-bit depth / normal (no float targets)
const FRAG = /* glsl */ `
uniform int mode;
uniform vec2 ids;
uniform float far;
varying vec3 vViewPos;
varying vec3 vWorldNormal;
void main() {
  vec3 n = normalize(vWorldNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  float z = -vViewPos.z;
  if (mode == 0) gl_FragColor = vec4(n, z);
  else if (mode == 1) gl_FragColor = vec4(ids.x, ids.y, 0.0, 1.0);
  else if (mode == 2) {
    float d = clamp(z / far, 0.0, 1.0) * 16777215.0;
    gl_FragColor = vec4(floor(d / 65536.0) / 255.0, mod(floor(d / 256.0), 256.0) / 255.0, mod(d, 256.0) / 255.0, 1.0);
  } else gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
}`;

function passMaterial(mode: number, idObj = 0, idMat = 0, far = 1e5): ShaderMaterial {
  return new ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, side: DoubleSide, uniforms: { mode: { value: mode }, ids: { value: [idObj, idMat] }, far: { value: far } } });
}

function readTarget(renderer: WebGLRenderer, rt: WebGLRenderTarget, float: boolean): Float32Array | Uint8Array {
  const { width: w, height: h } = rt;
  const buf = float ? new Float32Array(w * h * 4) : new Uint8Array(w * h * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
  // GL rows are bottom-up: flip to image order
  const row = w * 4;
  const tmp = float ? new Float32Array(row) : new Uint8Array(row);
  for (let y = 0; y < h / 2; y++) {
    const a = y * row, b = (h - 1 - y) * row;
    tmp.set(buf.subarray(a, a + row));
    buf.copyWithin(a, b, b + row);
    buf.set(tmp, b);
  }
  return buf;
}

/** Renders Z, normal and ID passes of a built render scene. `beauty` is the finished render (sRGB canvas). */
export function renderPasses(renderer: WebGLRenderer, scene: Scene, camera: Camera, beauty: HTMLCanvasElement, doc: StudioDoc, transparent: boolean): Passes {
  const w = beauty.width, h = beauty.height;
  const float = renderer.capabilities.isWebGL2 && renderer.extensions.has('EXT_color_buffer_float');
  const camObj = doc.objects.find((o) => o.id === doc.activeCamera && o.kind === 'camera') ?? doc.objects.find((o) => o.kind === 'camera');
  const far = camObj?.camera?.clipEnd ?? 1e5;
  // swap materials, hide non-mesh drawables (particles, lines)
  const saved: Array<[Mesh, Material | Material[]]> = [];
  const hidden: Object3D[] = [];
  const meshes: Mesh[] = [];
  scene.traverse((o) => {
    if ((o as Mesh).isMesh) meshes.push(o as Mesh);
    else if ((o as { isPoints?: boolean; isLine?: boolean; isSprite?: boolean }).isPoints || (o as { isLine?: boolean }).isLine || (o as { isSprite?: boolean }).isSprite) { if (o.visible) { hidden.push(o); o.visible = false; } }
  });
  for (const m of meshes) saved.push([m, m.material]);
  const bg = scene.background, env = scene.environment;
  scene.background = null;
  const prevTarget = renderer.getRenderTarget();
  const prevClear = renderer.getClearAlpha();
  const prevTone = renderer.toneMapping;
  const prevColor = renderer.getClearColor(new Color());
  renderer.setClearColor(0x000000, 0);
  const made: ShaderMaterial[] = [];
  const objNames = doc.objects.map((o) => o.name);
  const matNames = doc.materials.map((m) => m.name);
  try {
    // ---- depth + normal
    const depth = img1(w, h), normal = img4(w, h);
    const rt = new WebGLRenderTarget(w, h, { type: float ? FloatType : UnsignedByteType, format: RGBAFormat, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: true });
    const modes = float ? [0] : [2, 3];
    for (const mode of modes) {
      const mat = passMaterial(mode, 0, 0, far);
      made.push(mat);
      for (const m of meshes) m.material = mat;
      renderer.setRenderTarget(rt);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
      const px = readTarget(renderer, rt, float);
      for (let i = 0; i < w * h; i++) {
        if (mode === 0) {
          const a = px[i * 4 + 3]!;
          depth.d[i] = a > 0 ? a : 1e10;
          normal.d.set([px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!, a > 0 ? 1 : 0], i * 4);
        } else if (mode === 2) {
          const hit = px[i * 4 + 3]! > 0;
          depth.d[i] = hit ? ((px[i * 4]! * 65536 + px[i * 4 + 1]! * 256 + px[i * 4 + 2]!) / 16777215) * far : 1e10;
        } else {
          const hit = px[i * 4 + 3]! > 0;
          normal.d.set(hit ? [px[i * 4]! / 127.5 - 1, px[i * 4 + 1]! / 127.5 - 1, px[i * 4 + 2]! / 127.5 - 1, 1] : [0, 0, 0, 0], i * 4);
        }
      }
    }
    rt.dispose();
    // ---- object / material ids at 2× (one material per mesh slot)
    const ss = 2;
    const rt2 = new WebGLRenderTarget(w * ss, h * ss, { type: UnsignedByteType, format: RGBAFormat, minFilter: LinearFilter, magFilter: NearestFilter, depthBuffer: true });
    for (const [m, orig] of saved) {
      const objIdx = doc.objects.findIndex((o) => o.id === m.userData.studioId || (!m.userData.studioId && o.name === m.name));
      const obj = doc.objects[objIdx];
      const slots = Array.isArray(orig) ? orig.length : 1;
      const mats: ShaderMaterial[] = [];
      for (let s = 0; s < slots; s++) {
        const matIdx = obj ? doc.materials.findIndex((x) => x.id === (obj.materials[s] ?? obj.materials[0])) : -1;
        const mm = passMaterial(1, (objIdx + 1) / 255, (matIdx + 1) / 255);
        mats.push(mm);
        made.push(mm);
      }
      m.material = Array.isArray(orig) ? mats : mats[0]!;
    }
    renderer.setRenderTarget(rt2);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);
    const idPx = readTarget(renderer, rt2, false);
    rt2.dispose();
    const n2 = w * ss * h * ss;
    const ids: IdPass = { ss, obj: new Float32Array(n2), mat: new Float32Array(n2), objNames, matNames };
    let cover = img1(w, h);
    for (let i = 0; i < n2; i++) { ids.obj[i] = idPx[i * 4]!; ids.mat[i] = idPx[i * 4 + 1]!; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let c = 0;
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) if (ids.obj[(y * ss + j) * w * ss + x * ss + i]! > 0) c++;
      cover.d[y * w + x] = c / (ss * ss);
    }
    const image = canvasImage(beauty);
    let alpha: Img;
    if (transparent) { alpha = img1(w, h); for (let i = 0; i < w * h; i++) alpha.d[i] = image.d[i * 4 + 3]!; }
    else alpha = cover;
    cover = alpha;
    const cam = camObj?.camera;
    return { image, alpha: cover, depth, normal, ids, camera: { lens: cam?.lens ?? 50, fStop: cam?.fStop ?? 2.8, focusDistance: cam?.focusDistance ?? 150, sensor: 36, dof: !!cam?.dof } };
  } finally {
    for (const [m, orig] of saved) m.material = orig;
    for (const o of hidden) o.visible = true;
    made.forEach((m) => m.dispose());
    scene.background = bg;
    scene.environment = env;
    renderer.setRenderTarget(prevTarget);
    renderer.setClearAlpha(prevClear);
    renderer.toneMapping = prevTone;
    renderer.setClearColor(prevColor, prevClear);
  }
}

/** A canvas (sRGB 8-bit) as a linear float image. */
export function canvasImage(c: HTMLCanvasElement | OffscreenCanvas): Img {
  let ctx = (c as HTMLCanvasElement).getContext('2d') as CanvasRenderingContext2D | null;
  if (!ctx) {
    // WebGL canvas: copy through a 2D canvas
    const tmp = document.createElement('canvas');
    tmp.width = c.width;
    tmp.height = c.height;
    ctx = tmp.getContext('2d')!;
    ctx.drawImage(c as HTMLCanvasElement, 0, 0);
  }
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  return fromBytes(d, c.width, c.height);
}
