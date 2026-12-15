import { BufferAttribute, BufferGeometry, Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { createObject } from '../../scene/create';
import { worldBox } from '../../scene/geometry';
import type { SceneObject } from '../../scene/types';
import { droppedToGrid, useSceneStore, withWorldTransform } from '../../store/useSceneStore';
import { buildFins } from './engine/fins.js';
import { MATERIAL } from './engine/materials.js';
import { applyNozzle } from './engine/nozzle.js';
import { suggestOrientations } from './engine/orient.js';
import { analyze, buildTopology, IDENTITY3 } from './engine/overhangs.js';

export type PrintFinsMode = 'auto' | 'full' | 'stabilize' | 'prop';
export type PrintFinsMaterial = 'pla' | 'petg';

export interface PrintFinsOptions {
  mode: PrintFinsMode;
  material: PrintFinsMaterial;
  threshold: number;
  sway: boolean;
  bedPad: boolean;
  nozzle: number;
  layerHeight: number;
}

export interface PrintFinsRunResult {
  objects: SceneObject[];
  finCount: number;
  tineCount: number;
  swayCount: number;
  hasPad: boolean;
  overArea: number;
  bedArea: number;
  unserved: number;
  volumeMm3: number;
}

export interface PrintFinsPose {
  rot: number[];
  label: string;
  overArea: number;
  bedArea: number;
}

/** Build a non-indexed world-space BufferGeometry for `target` in Z-up mm. */
function buildWorldGeometry(target: SceneObject): BufferGeometry {
  const m = new Matrix4();
  m.makeRotationFromEuler(new Euler(target.rotation[0], target.rotation[1], target.rotation[2], 'XYZ'));
  m.scale(new Vector3(target.scale[0], target.scale[1], target.scale[2]));
  m.setPosition(target.position[0], target.position[1], target.position[2]);

  const src = target.geometry.getAttribute('position').array as Float32Array;
  const dst = new Float32Array(src.length);
  const v = new Vector3();
  for (let i = 0; i < src.length; i += 3) {
    v.set(src[i]!, src[i + 1]!, src[i + 2]!).applyMatrix4(m);
    dst[i] = v.x;
    dst[i + 1] = v.y;
    dst[i + 2] = v.z;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(dst, 3));
  return g;
}

/** Shift flat triangle array from PrintFins centered space back to the target's world coordinates. */
function shiftTriangles(tris: number[] | Float32Array, dx: number, dy: number, dz: number): Float32Array {
  const out = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    out[i] = tris[i]! + dx;
    out[i + 1] = tris[i + 1]! + dy;
    out[i + 2] = tris[i + 2]! + dz;
  }
  return out;
}

/**
 * Runs the real PrintFins engine (`fins.js` + `sway.js` + `prop.js` + `pad.js`)
 * on `target` and spawns the resulting breakaway fins, sway braces, and bed pad
 * directly onto the active build plate.
 */
export function runPrintFins(target: SceneObject, opts: PrintFinsOptions): PrintFinsRunResult {
  const geom = buildWorldGeometry(target);
  const topo = buildTopology(geom);
  const res = analyze(topo, opts.threshold, IDENTITY3);

  applyNozzle(Math.max(0.2, Math.min(1.2, opts.nozzle || 0.4)));
  const mat = MATERIAL[opts.material] ?? MATERIAL.pla;
  const built = buildFins(topo, res, IDENTITY3, {
    mode: opts.mode,
    bedPad: opts.bedPad,
    layerHeight: Math.max(0.08, Math.min(0.4, opts.layerHeight || 0.2)),
    sway: opts.sway ? { on: true } : { on: false },
    tunables: {
      gap: mat.propGap,
      padH: mat.padH,
      padGrab: mat.padGrab,
    },
  });

  const dx = -(res.offset?.x ?? 0);
  const dy = -(res.offset?.y ?? 0);
  const dz = -(res.offset?.z ?? 0);

  const created: SceneObject[] = [];
  const finTris: number[] = built.triangles ?? [];
  const padTris: number[] = built.padTriangles ?? [];

  if (finTris.length >= 9) {
    const mesh = shiftTriangles(finTris, dx, dy, dz);
    const label = opts.mode === 'stabilize' ? 'PrintFins (Sway Braces)' : 'PrintFins (Supports)';
    const obj = createObject(label, mesh, new Uint16Array(mesh.length / 9), { kind: 'tool' }, 'keep');
    created.push(obj);
  }
  if (padTris.length >= 9) {
    const mesh = shiftTriangles(padTris, dx, dy, dz);
    const obj = createObject('PrintFins (Bed Pad)', mesh, new Uint16Array(mesh.length / 9), { kind: 'tool' }, 'keep');
    created.push(obj);
  }

  if (created.length) {
    useSceneStore.getState().addObjects('Add PrintFins', created);
  }

  geom.dispose();

  const finsArr: Array<{ kind?: string }> = built.fins ?? [];
  const swayCount = finsArr.filter((f) => f.kind === 'sway').length;

  return {
    objects: created,
    finCount: finsArr.length - swayCount,
    tineCount: built.tines ?? 0,
    swayCount,
    hasPad: padTris.length >= 9,
    overArea: res.overArea ?? 0,
    bedArea: res.bedArea ?? 0,
    unserved: built.unserved ?? 0,
    volumeMm3: built.volume ?? 0,
  };
}

/** Runs PrintFins's Smart Orientation Finder (`orient.js`) and returns the top 3 poses. */
export function runPrintFinsOrientations(target: SceneObject, threshold = 45): PrintFinsPose[] {
  const geom = buildWorldGeometry(target);
  const topo = buildTopology(geom);
  const raw = suggestOrientations(topo, { top: 3, threshold }) ?? [];
  geom.dispose();
  return raw.map((p, i) => ({
    rot: p.rot,
    label: p.label || `Pose #${i + 1}`,
    overArea: p.overArea ?? 0,
    bedArea: p.bedArea ?? 0,
  }));
}

/** Applies a 3×3 column-major rotation matrix returned by PrintFins `suggestOrientations`. */
export function applyPrintFinsPose(target: SceneObject, rot: number[]) {
  const r = rot;
  const rotMat = new Matrix4().set(
    r[0]!, r[3]!, r[6]!, 0,
    r[1]!, r[4]!, r[7]!, 0,
    r[2]!, r[5]!, r[8]!, 0,
    0, 0, 0, 1,
  );
  const q = new Quaternion().setFromRotationMatrix(rotMat);
  const c = worldBox(target).getCenter(new Vector3());
  const m = new Matrix4()
    .makeTranslation(c.x, c.y, c.z)
    .multiply(new Matrix4().makeRotationFromQuaternion(q))
    .multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  const rotated: SceneObject = { ...target, ...withWorldTransform(target, m) };
  const dropped = droppedToGrid(rotated);
  useSceneStore.getState().updateObject('PrintFins Smart Orient', target.id, {
    position: dropped.position,
    rotation: dropped.rotation,
    scale: dropped.scale,
  });
}
