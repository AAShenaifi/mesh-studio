// The Render workspace's camera and controls (set while the Render tab is mounted), shared by the
// workspace (named views, final render) and its script hook (./api.ts).
import { Vector3 } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { PhysicalCamera } from 'three-gpu-pathtracer';
import type { BodyMesh } from '../types';
import { boundsOf } from './scene';

export const view: { camera: PhysicalCamera | null; controls: OrbitControlsImpl | null } = { camera: null, controls: null };

/** Frames the bodies from the front-right, like the workspace's Home button. */
export function fitCamera(bodies: BodyMesh[], dir = new Vector3(1, -1.35, 0.85)) {
  const cam = view.camera, ctl = view.controls;
  if (!cam) return;
  const { center, radius } = boundsOf(bodies);
  const dist = (radius / Math.sin(((cam.fov * Math.PI) / 180) / 2)) * 1.05;
  cam.position.copy(center).addScaledVector(dir.clone().normalize(), dist);
  cam.near = Math.max(0.05, dist / 500);
  cam.far = dist * 200;
  cam.updateProjectionMatrix();
  if (ctl) { ctl.target.copy(center); ctl.update(); }
  else cam.lookAt(center);
}
