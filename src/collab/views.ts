// Cameras of the 3D views (registered by the collaboration layer inside each canvas), the local
// pointer position in 3D, and the viewpoint helpers used by presence, follow mode and comments.
import type { Camera } from 'three';
import type { CommentView, CommentWs, V3 } from './commentsStore';

export interface ViewHandle {
  camera: Camera;
  controls: { target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }; update: () => void } | null;
  dom: HTMLElement;
  invalidate: () => void;
}

export const views: Partial<Record<CommentWs, ViewHandle>> = {};
/** Where the local pointer hits geometry, per view (null when over empty space). */
export const pointer: Partial<Record<CommentWs, V3 | null>> = {};

const r = (v: number) => Math.round(v * 1000) / 1000;

export function viewOf(ws: CommentWs): CommentView | null {
  const v = views[ws];
  if (!v) return null;
  const p = v.camera.position;
  const t = v.controls?.target;
  return { ws, pos: [r(p.x), r(p.y), r(p.z)], target: t ? [r(t.x), r(t.y), r(t.z)] : [0, 0, 0] };
}

export function setView(view: CommentView): boolean {
  const v = views[view.ws];
  if (!v) return false;
  v.camera.position.set(...view.pos);
  v.controls?.target.set(...view.target);
  v.camera.lookAt(...view.target);
  v.controls?.update();
  v.camera.updateMatrixWorld();
  v.invalidate();
  return true;
}

export const isWs = (w: string): w is CommentWs => w === 'model' || w === 'cad' || w === 'studio';
