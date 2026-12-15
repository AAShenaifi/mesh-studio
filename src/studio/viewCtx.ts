// Shared handles to the Studio viewport (camera, canvas, pickable meshes) for tools outside React.
import { PerspectiveCamera, Raycaster, Vector2, Vector3, type Camera, type Mesh, type OrthographicCamera } from 'three';
import type { V3 } from './mesh/poly';

export const view: {
  camera: Camera | null;
  dom: HTMLElement | null;
  controls: { enabled: boolean; target: Vector3; update: () => void } | null;
  /** Rendered object meshes by object id (object mode: evaluated; edit/sculpt: base for the active). */
  meshes: Map<string, Mesh>;
  /** Source face of each rendered triangle by object id. */
  triFace: Map<string, Uint32Array>;
  /** Drawn bones per armature object (armature-space head / tail) for picking. */
  bones: Map<string, { matrix: import('three').Matrix4; picks: Array<{ id: string; head: V3; tail: V3 }> }>;
  /** Last pointer position in canvas pixels. */
  mouse: { x: number; y: number };
  invalidate: () => void;
} = { camera: null, dom: null, controls: null, meshes: new Map(), triFace: new Map(), bones: new Map(), mouse: { x: 0, y: 0 }, invalidate: () => {} };

/** Bone under the cursor (screen distance to the drawn bone segment). */
export function pickBone(x: number, y: number, armId?: string, limit = 12): { arm: string; bone: string } | null {
  let best: { arm: string; bone: string; d: number } | null = null;
  for (const [id, b] of view.bones) {
    if (armId && id !== armId) continue;
    for (const p of b.picks) {
      const h = toScreen(new Vector3(...p.head).applyMatrix4(b.matrix)), t = toScreen(new Vector3(...p.tail).applyMatrix4(b.matrix));
      const dx = t.x - h.x, dy = t.y - h.y, l2 = dx * dx + dy * dy;
      const k = l2 ? Math.max(0, Math.min(1, ((x - h.x) * dx + (y - h.y) * dy) / l2)) : 0;
      const d = Math.hypot(h.x + dx * k - x, h.y + dy * k - y);
      if (d < limit && (!best || d < best.d)) best = { arm: id, bone: p.id, d };
    }
  }
  return best ? { arm: best.arm, bone: best.bone } : null;
}

export function canvasSize(): { w: number; h: number } {
  const r = view.dom?.getBoundingClientRect();
  return { w: r?.width ?? 1, h: r?.height ?? 1 };
}

/** World point → canvas pixels. */
export function toScreen(p: V3 | Vector3): { x: number; y: number; z: number } {
  const v = p instanceof Vector3 ? p.clone() : new Vector3(...p);
  if (!view.camera) return { x: 0, y: 0, z: 0 };
  v.project(view.camera);
  const { w, h } = canvasSize();
  return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, z: v.z };
}

/** Ray from the camera through canvas pixel (x, y). */
export function rayAt(x: number, y: number): Raycaster {
  const { w, h } = canvasSize();
  const rc = new Raycaster();
  if (view.camera) rc.setFromCamera(new Vector2((x / w) * 2 - 1, -(y / h) * 2 + 1), view.camera);
  rc.params.Points = { threshold: 0.5 };
  rc.params.Line = { threshold: 0.5 };
  return rc;
}

/** Size of one screen pixel in world units at distance `depth` from the camera. */
export function worldPerPixel(at: V3 | Vector3): number {
  const cam = view.camera;
  const { h } = canvasSize();
  if (!cam) return 0.1;
  if ((cam as PerspectiveCamera).isPerspectiveCamera) {
    const pc = cam as PerspectiveCamera;
    const p = at instanceof Vector3 ? at : new Vector3(...at);
    const d = pc.position.distanceTo(p);
    return (2 * d * Math.tan((pc.fov * Math.PI) / 360)) / h;
  }
  const oc = cam as OrthographicCamera;
  return (oc.top - oc.bottom) / oc.zoom / h;
}

export function cameraDir(): Vector3 {
  const d = new Vector3();
  view.camera?.getWorldDirection(d);
  return d;
}
