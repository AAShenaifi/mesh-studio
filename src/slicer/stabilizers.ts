import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { createObject } from '../scene/create';
import { worldBox } from '../scene/geometry';
import type { SceneObject } from '../scene/types';
import { droppedToGrid, useSceneStore, withWorldTransform } from '../store/useSceneStore';

/**
 * Watertight 3D stabilizer generators for tall & tilted parts:
 *  1. PrintFins — thin breakaway anti-wobble side fins (with perforated micro-tines & bed pad)
 *     and classic under-overhang breakaway ribs (printfins.com style).
 *  2. Manual Tree Struts — flared-base, leaning tapered buttress towers with tiny breakaway
 *     contact tips at any exact height (Printables #1201551 style).
 */

function pushTri(out: number[], ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  out.push(ax, ay, az, bx, by, bz, cx, cy, cz);
}

/** Outward-wound axis-aligned box. */
function pushBox(out: number[], x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  if (x1 <= x0 + 1e-4 || y1 <= y0 + 1e-4 || z1 <= z0 + 1e-4) return;
  // Bottom (-Z)
  pushTri(out, x0, y0, z0, x0, y1, z0, x1, y1, z0);
  pushTri(out, x0, y0, z0, x1, y1, z0, x1, y0, z0);
  // Top (+Z)
  pushTri(out, x0, y0, z1, x1, y0, z1, x1, y1, z1);
  pushTri(out, x0, y0, z1, x1, y1, z1, x0, y1, z1);
  // Front (-Y)
  pushTri(out, x0, y0, z0, x1, y0, z0, x1, y0, z1);
  pushTri(out, x0, y0, z0, x1, y0, z1, x0, y0, z1);
  // Back (+Y)
  pushTri(out, x0, y1, z0, x0, y1, z1, x1, y1, z1);
  pushTri(out, x0, y1, z0, x1, y1, z1, x1, y1, z0);
  // Left (-X)
  pushTri(out, x0, y0, z0, x0, y0, z1, x0, y1, z1);
  pushTri(out, x0, y0, z0, x0, y1, z1, x0, y1, z0);
  // Right (+X)
  pushTri(out, x1, y0, z0, x1, y1, z0, x1, y1, z1);
  pushTri(out, x1, y0, z0, x1, y1, z1, x1, y0, z1);
}

/**
 * Watertight tapered fin quad in XZ (extruded along Y from y0 to y1)
 * or YZ (extruded along X from x0 to x1).
 */
function pushQuadExtrudeY(
  out: number[],
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  y0: number,
  y1: number,
) {
  // Ensure CCW in XZ plane (p0 -> p1 -> p2 -> p3)
  const area =
    (p1[0] - p0[0]) * (p1[1] + p0[1]) +
    (p2[0] - p1[0]) * (p2[1] + p1[1]) +
    (p3[0] - p2[0]) * (p3[1] + p2[1]) +
    (p0[0] - p3[0]) * (p0[1] + p3[1]);
  const pts = area > 0 ? [p0, p3, p2, p1] : [p0, p1, p2, p3];
  // -Y face (normal -Y)
  pushTri(out, pts[0]![0], y0, pts[0]![1], pts[1]![0], y0, pts[1]![1], pts[2]![0], y0, pts[2]![1]);
  pushTri(out, pts[0]![0], y0, pts[0]![1], pts[2]![0], y0, pts[2]![1], pts[3]![0], y0, pts[3]![1]);
  // +Y face (normal +Y)
  pushTri(out, pts[0]![0], y1, pts[0]![1], pts[2]![0], y1, pts[2]![1], pts[1]![0], y1, pts[1]![1]);
  pushTri(out, pts[0]![0], y1, pts[0]![1], pts[3]![0], y1, pts[3]![1], pts[2]![0], y1, pts[2]![1]);
  // 4 side quads
  for (let i = 0; i < 4; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % 4]!;
    pushTri(out, a[0], y0, a[1], a[0], y1, a[1], b[0], y1, b[1]);
    pushTri(out, a[0], y0, a[1], b[0], y1, b[1], b[0], y0, b[1]);
  }
}

function pushQuadExtrudeX(
  out: number[],
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  x0: number,
  x1: number,
) {
  const area =
    (p1[0] - p0[0]) * (p1[1] + p0[1]) +
    (p2[0] - p1[0]) * (p2[1] + p1[1]) +
    (p3[0] - p2[0]) * (p3[1] + p2[1]) +
    (p0[0] - p3[0]) * (p0[1] + p3[1]);
  const pts = area > 0 ? [p0, p3, p2, p1] : [p0, p1, p2, p3];
  // -X face
  pushTri(out, x0, pts[0]![0], pts[0]![1], x0, pts[2]![0], pts[2]![1], x0, pts[1]![0], pts[1]![1]);
  pushTri(out, x0, pts[0]![0], pts[0]![1], x0, pts[3]![0], pts[3]![1], x0, pts[2]![0], pts[2]![1]);
  // +X face
  pushTri(out, x1, pts[0]![0], pts[0]![1], x1, pts[1]![0], pts[1]![1], x1, pts[2]![0], pts[2]![1]);
  pushTri(out, x1, pts[0]![0], pts[0]![1], x1, pts[2]![0], pts[2]![1], x1, pts[3]![0], pts[3]![1]);
  // 4 side quads
  for (let i = 0; i < 4; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % 4]!;
    pushTri(out, x0, a[0], a[1], x1, a[0], a[1], x1, b[0], b[1]);
    pushTri(out, x0, a[0], a[1], x1, b[0], b[1], x0, b[0], b[1]);
  }
}

/** Transform local mesh vertices of a SceneObject into world space. */
function worldPositions(o: SceneObject): Float32Array {
  const m = new Matrix4().compose(
    new Vector3(...o.position),
    new Quaternion().setFromEuler(new Vector3(...o.rotation) as unknown as import('three').Euler),
    new Vector3(...o.scale),
  );
  // Build proper Euler matrix cleanly:
  m.makeRotationFromEuler(
    new (class {
      x = o.rotation[0];
      y = o.rotation[1];
      z = o.rotation[2];
      order = 'XYZ' as const;
      isEuler = true;
    })() as unknown as import('three').Euler,
  );
  m.scale(new Vector3(...o.scale));
  m.setPosition(o.position[0], o.position[1], o.position[2]);

  const src = o.geometry.getAttribute('position').array as Float32Array;
  const dst = new Float32Array(src.length);
  const v = new Vector3();
  for (let i = 0; i < src.length; i += 3) {
    v.set(src[i]!, src[i + 1]!, src[i + 2]!).applyMatrix4(m);
    dst[i] = v.x;
    dst[i + 1] = v.y;
    dst[i + 2] = v.z;
  }
  return dst;
}

/** Rotate and translate a raw triangle array around Z (at origin) then add (dx, dy, dz). */
function transformTris(src: Float32Array, rotZ: number, dx: number, dy: number, dz: number): Float32Array {
  const out = new Float32Array(src.length);
  const c = Math.cos(rotZ);
  const s = Math.sin(rotZ);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i]!;
    const y = src[i + 1]!;
    const z = src[i + 2]!;
    out[i] = x * c - y * s + dx;
    out[i + 1] = x * s + y * c + dy;
    out[i + 2] = z + dz;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. MANUAL TREE SUPPORT STRUT (Printables #1201551 style, parametric height)
// ---------------------------------------------------------------------------

export interface TreeStrutOptions {
  /** Total height in mm (e.g. 25.4 = 1", 76.2 = 3", 152.4 = 6", 304.8 = 12"). */
  height: number;
  /** Base pad radius in mm (auto-scaled if omitted). */
  baseRadius?: number;
  /** Breakaway tip radius in mm (default 0.55). */
  tipRadius?: number;
}

/**
 * Generates a single watertight Manual Tree Support Strut anchored at Z=0:
 *  - Wide circular bed pad at (-lean, 0, 0)
 *  - Smooth leaning tapered buttress trunk rising toward +X
 *  - Angled breakaway contact arm ending with its tip at (0, 0, height)
 */
export function buildManualTreeStrut(opts: TreeStrutOptions): Float32Array {
  const H = Math.max(12, Math.min(380, opts.height));
  const baseR = opts.baseRadius ?? Math.max(4.5, Math.min(26, H * 0.085 + 2.8));
  const trunkR = Math.max(1.15, Math.min(3.2, 1.0 + H * 0.0075));
  const tipR = Math.max(0.4, Math.min(1.0, opts.tipRadius ?? 0.55));
  const lean = Math.max(5.5, Math.min(48, baseR * 1.15 + H * 0.06));
  const armLen = Math.max(3.0, Math.min(10.0, 2.5 + H * 0.035));

  // Cross-section rings: [cx, cy, z, rx, ry]
  const rings: Array<[number, number, number, number, number]> = [
    [-lean, 0, 0, baseR, baseR],
    [-lean, 0, Math.min(1.0, H * 0.04), baseR, baseR],
    [-lean * 0.88, 0, Math.min(3.5, H * 0.1), baseR * 0.52, baseR * 0.48],
    [-lean * 0.52, 0, H * 0.32, trunkR * 1.35, trunkR * 1.2],
    [-armLen * 1.25, 0, H * 0.65, trunkR * 1.12, trunkR * 1.05],
    [-armLen, 0, H * 0.86, trunkR, trunkR],
    [-armLen * 0.35, 0, H * 0.955, tipR * 1.35, tipR * 1.25],
    [0, 0, H, tipR, tipR],
  ];

  const segs = 16;
  const out: number[] = [];

  const ringPts = rings.map(([cx, cy, z, rx, ry]) => {
    const pts: Array<[number, number, number]> = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, z]);
    }
    return pts;
  });

  // Bottom cap (normal -Z)
  const b0 = rings[0]!;
  const bp = ringPts[0]!;
  for (let i = 0; i < segs; i++) {
    const p1 = bp[i]!;
    const p2 = bp[(i + 1) % segs]!;
    pushTri(out, b0[0], b0[1], b0[2], p2[0], p2[1], p2[2], p1[0], p1[1], p1[2]);
  }

  // Side strips between consecutive rings
  for (let r = 0; r < ringPts.length - 1; r++) {
    const lo = ringPts[r]!;
    const hi = ringPts[r + 1]!;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const a = lo[i]!;
      const b = lo[j]!;
      const c = hi[j]!;
      const d = hi[i]!;
      pushTri(out, a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      pushTri(out, a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
    }
  }

  // Top cap (normal +Z)
  const t0 = rings[rings.length - 1]!;
  const tp = ringPts[ringPts.length - 1]!;
  for (let i = 0; i < segs; i++) {
    const p1 = tp[i]!;
    const p2 = tp[(i + 1) % segs]!;
    pushTri(out, t0[0], t0[1], t0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
  }

  return new Float32Array(out);
}

/** Sample the extreme coordinate of `target` along ±X or ±Y near `zTarget`. */
function sampleWallNearZ(verts: Float32Array, box: Box3, axis: 'x' | 'y', sign: 1 | -1, zTarget: number): { wall: number; other: number } {
  const band = Math.max(4, (box.max.z - box.min.z) * 0.08);
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  let best = sign > 0 ? -Infinity : Infinity;
  let otherSum = 0;
  let otherN = 0;
  for (let i = 0; i < verts.length; i += 3) {
    const z = verts[i + 2]!;
    if (Math.abs(z - zTarget) > band) continue;
    const v = axis === 'x' ? verts[i]! : verts[i + 1]!;
    const o = axis === 'x' ? verts[i + 1]! : verts[i]!;
    if ((sign > 0 && v > best) || (sign < 0 && v < best)) {
      best = v;
    }
    otherSum += o;
    otherN++;
  }
  if (!Number.isFinite(best)) {
    best = axis === 'x' ? (sign > 0 ? box.max.x : box.min.x) : sign > 0 ? box.max.y : box.min.y;
  }
  const other = otherN > 0 ? otherSum / otherN : axis === 'x' ? cy : cx;
  return { wall: best, other };
}

/**
 * Auto-places 2 or 4 Manual Tree Struts around a tall part so their breakaway tips
 * brace the outer walls near `braceRatio` (default 0.78) of the part's height.
 */
export function spawnAutoTreeStruts(
  target: SceneObject,
  opts: { count: 2 | 4; braceRatio: number; gap: number },
): SceneObject[] {
  const box = worldBox(target);
  const size = box.getSize(new Vector3());
  const braceZ = Math.max(15, box.min.z + size.z * Math.max(0.4, Math.min(0.95, opts.braceRatio)));
  const verts = worldPositions(target);
  const baseStrut = buildManualTreeStrut({ height: braceZ });

  // Choose the thinner horizontal axis first when count === 2 (that's the wobble axis!)
  const thinAxis: 'x' | 'y' = size.x <= size.y ? 'x' : 'y';
  const sides: Array<{ axis: 'x' | 'y'; sign: 1 | -1; label: string }> =
    opts.count === 2
      ? [
          { axis: thinAxis, sign: -1, label: thinAxis === 'x' ? 'Left' : 'Front' },
          { axis: thinAxis, sign: 1, label: thinAxis === 'x' ? 'Right' : 'Back' },
        ]
      : [
          { axis: 'x', sign: -1, label: 'Left' },
          { axis: 'x', sign: 1, label: 'Right' },
          { axis: 'y', sign: -1, label: 'Front' },
          { axis: 'y', sign: 1, label: 'Back' },
        ];

  const created: SceneObject[] = [];
  for (const side of sides) {
    const { wall, other } = sampleWallNearZ(verts, box, side.axis, side.sign, braceZ);
    // Strut tip is at (0,0,H) and trunk leans in from -X.
    // Rotate so trunk leans away from the part and tip touches `wall + sign * gap`.
    let rotZ = 0;
    let tx = 0;
    let ty = 0;
    if (side.axis === 'x' && side.sign === -1) {
      rotZ = 0;
      tx = wall - opts.gap;
      ty = other;
    } else if (side.axis === 'x' && side.sign === 1) {
      rotZ = Math.PI;
      tx = wall + opts.gap;
      ty = other;
    } else if (side.axis === 'y' && side.sign === -1) {
      rotZ = Math.PI / 2;
      tx = other;
      ty = wall - opts.gap;
    } else {
      rotZ = -Math.PI / 2;
      tx = other;
      ty = wall + opts.gap;
    }
    const mesh = transformTris(baseStrut, rotZ, tx, ty, 0);
    const obj = createObject(`Tree Strut (${side.label})`, mesh, new Uint16Array(mesh.length / 9), { kind: 'tool' }, 'keep');
    created.push(obj);
  }
  if (created.length) useSceneStore.getState().addObjects('Add Manual Tree Struts', created);
  return created;
}

// ---------------------------------------------------------------------------
// 2. PRINTFINS — SIDE ANTI-WOBBLE BREAKAWAY FINS (Tall Narrow Parts)
// ---------------------------------------------------------------------------

export interface SideFinOptions {
  count: 2 | 4;
  /** Fraction of part height to brace (0.5..0.92, default 0.78). */
  heightRatio: number;
  /** Fin wall thickness in mm (default 1.0). */
  thickness: number;
  /** Horizontal base reach outward from the part wall in mm. */
  reach: number;
  /** Breakaway air gap between fin inner edge and part wall in mm (default 0.25). */
  gap: number;
  /** Add tiny breakaway contact tines every ~12mm vertically (default true). */
  tines: boolean;
  /** Wide bed anchor foot width in mm (default 10). */
  padWidth: number;
}

export function spawnSidePrintFins(target: SceneObject, opts: SideFinOptions): SceneObject[] {
  const box = worldBox(target);
  const size = box.getSize(new Vector3());
  const finH = Math.max(12, box.min.z + size.z * Math.max(0.45, Math.min(0.95, opts.heightRatio)));
  const verts = worldPositions(target);
  const halfT = Math.max(0.35, opts.thickness / 2);
  const halfPad = Math.max(halfT + 1.5, opts.padWidth / 2);
  const padH = 0.8;
  const topWidth = Math.max(1.8, opts.thickness * 1.8);
  const reach = Math.max(6, opts.reach);

  const thinAxis: 'x' | 'y' = size.x <= size.y ? 'x' : 'y';
  const sides: Array<{ axis: 'x' | 'y'; sign: 1 | -1; label: string }> =
    opts.count === 2
      ? [
          { axis: thinAxis, sign: -1, label: thinAxis === 'x' ? 'Left' : 'Front' },
          { axis: thinAxis, sign: 1, label: thinAxis === 'x' ? 'Right' : 'Back' },
        ]
      : [
          { axis: 'x', sign: -1, label: 'Left' },
          { axis: 'x', sign: 1, label: 'Right' },
          { axis: 'y', sign: -1, label: 'Front' },
          { axis: 'y', sign: 1, label: 'Back' },
        ];

  const created: SceneObject[] = [];
  for (const side of sides) {
    const out: number[] = [];
    // Sample wall coordinate near mid-upper height so fin tracks the part's real wall
    const { wall, other } = sampleWallNearZ(verts, box, side.axis, side.sign, finH * 0.7);
    const inner = wall + side.sign * opts.gap;
    const outerBot = inner + side.sign * reach;
    const outerTop = inner + side.sign * topWidth;

    if (side.axis === 'x') {
      // Main tapered fin rib in XZ extruded along Y
      pushQuadExtrudeY(
        out,
        [inner, 0],
        [outerBot, 0],
        [outerTop, finH],
        [inner, finH],
        other - halfT,
        other + halfT,
      );
      // Bed anchor pad
      const px0 = Math.min(inner, outerBot);
      const px1 = Math.max(inner, outerBot);
      pushBox(out, px0, px1, other - halfPad, other + halfPad, 0, padH);
      // Perforated breakaway tines lightly bridging the air gap every ~12mm
      if (opts.tines) {
        const step = Math.max(10, Math.min(18, finH / 4));
        const tineOverlap = 0.22;
        const tx0 = side.sign < 0 ? inner : wall - tineOverlap;
        const tx1 = side.sign < 0 ? wall + tineOverlap : inner;
        for (let z = Math.max(6, step * 0.7); z <= finH - 1.2; z += step) {
          pushBox(out, tx0, tx1, other - 0.35, other + 0.35, z, z + 0.8);
        }
      }
    } else {
      // Main tapered fin rib in YZ extruded along X
      pushQuadExtrudeX(
        out,
        [inner, 0],
        [outerBot, 0],
        [outerTop, finH],
        [inner, finH],
        other - halfT,
        other + halfT,
      );
      const py0 = Math.min(inner, outerBot);
      const py1 = Math.max(inner, outerBot);
      pushBox(out, other - halfPad, other + halfPad, py0, py1, 0, padH);
      if (opts.tines) {
        const step = Math.max(10, Math.min(18, finH / 4));
        const tineOverlap = 0.22;
        const ty0 = side.sign < 0 ? inner : wall - tineOverlap;
        const ty1 = side.sign < 0 ? wall + tineOverlap : inner;
        for (let z = Math.max(6, step * 0.7); z <= finH - 1.2; z += step) {
          pushBox(out, other - 0.35, other + 0.35, ty0, ty1, z, z + 0.8);
        }
      }
    }

    const mesh = new Float32Array(out);
    const obj = createObject(`PrintFin (${side.label})`, mesh, new Uint16Array(mesh.length / 9), { kind: 'tool' }, 'keep');
    created.push(obj);
  }
  if (created.length) useSceneStore.getState().addObjects('Add Side PrintFins', created);
  return created;
}

// ---------------------------------------------------------------------------
// 3. PRINTFINS — UNDER-OVERHANG BREAKAWAY RIBS (Tilted / Angled Parts)
// ---------------------------------------------------------------------------

export interface OverhangFinOptions {
  /** Overhang angle from horizontal in degrees (default 45). */
  overhangAngle: number;
  /** Spacing between parallel fins in mm (default 8). */
  spacing: number;
  /** Fin wall thickness in mm (default 0.8). */
  thickness: number;
  /** Breakaway Z air gap below the overhang in mm (default 0.22). */
  zGap: number;
  /** Direction fins run: 'x' (fins parallel to X) or 'y' (fins parallel to Y). */
  axis: 'x' | 'y';
  /** Add a thin 0.6mm base pad on Z=0 linking the fins so they never tip. */
  bedPad: boolean;
}

/**
 * Ray-samples downward-facing overhang triangles of `target` along parallel fin planes
 * and builds thin vertical breakaway ribs from Z=0 up to `overhangZ - zGap`.
 */
export function spawnOverhangPrintFins(target: SceneObject, opts: OverhangFinOptions): SceneObject | null {
  const verts = worldPositions(target);
  const box = worldBox(target);
  const minNz = -Math.cos((Math.max(15, Math.min(80, opts.overhangAngle)) * Math.PI) / 180);

  // Collect downward-facing overhang triangles with their 2D XY bboxes
  type OTri = {
    ax: number; ay: number; az: number;
    bx: number; by: number; bz: number;
    cx: number; cy: number; cz: number;
    minX: number; maxX: number; minY: number; maxY: number;
  };
  const tris: OTri[] = [];
  for (let i = 0; i < verts.length; i += 9) {
    const ax = verts[i]!, ay = verts[i + 1]!, az = verts[i + 2]!;
    const bx = verts[i + 3]!, by = verts[i + 4]!, bz = verts[i + 5]!;
    const cx = verts[i + 6]!, cy = verts[i + 7]!, cz = verts[i + 8]!;
    // Skip triangles already resting on the build plate
    if (Math.max(az, bz, cz) < 1.2) continue;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) continue;
    if (nz / len <= minNz) {
      tris.push({
        ax, ay, az, bx, by, bz, cx, cy, cz,
        minX: Math.min(ax, bx, cx), maxX: Math.max(ax, bx, cx),
        minY: Math.min(ay, by, cy), maxY: Math.max(ay, by, cy),
      });
    }
  }
  if (!tris.length) return null;

  // Point-in-triangle XY + interpolated Z
  const sampleLowestOverhangZ = (px: number, py: number): number => {
    let bestZ = Infinity;
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i]!;
      if (px < t.minX || px > t.maxX || py < t.minY || py > t.maxY) continue;
      const d1 = (px - t.bx) * (t.ay - t.by) - (t.ax - t.bx) * (py - t.by);
      const d2 = (px - t.cx) * (t.by - t.cy) - (t.bx - t.cx) * (py - t.cy);
      const d3 = (px - t.ax) * (t.cy - t.ay) - (t.cx - t.ax) * (py - t.ay);
      const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
      const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
      if (hasNeg && hasPos) continue;
      const denom = (t.by - t.cy) * (t.ax - t.cx) + (t.cx - t.bx) * (t.ay - t.cy);
      if (Math.abs(denom) < 1e-8) continue;
      const w1 = ((t.by - t.cy) * (px - t.cx) + (t.cx - t.bx) * (py - t.cy)) / denom;
      const w2 = ((t.cy - t.ay) * (px - t.cx) + (t.ax - t.cx) * (py - t.cy)) / denom;
      const w3 = 1 - w1 - w2;
      const z = w1 * t.az + w2 * t.bz + w3 * t.cz;
      if (z > 1.0 && z < bestZ) bestZ = z;
    }
    return bestZ;
  };

  const out: number[] = [];
  const halfT = Math.max(0.3, opts.thickness / 2);
  const spacing = Math.max(3, opts.spacing);
  const step = 2.0; // 2 mm sampling resolution along each fin
  const zGap = Math.max(0.1, opts.zGap);

  let padMinX = Infinity, padMaxX = -Infinity, padMinY = Infinity, padMaxY = -Infinity;

  if (opts.axis === 'x') {
    for (let y = box.min.y + spacing * 0.5; y <= box.max.y - spacing * 0.25; y += spacing) {
      let prevX = NaN;
      let prevZ = NaN;
      for (let x = box.min.x; x <= box.max.x + 0.01; x += step) {
        const z = sampleLowestOverhangZ(x, y);
        const topZ = Number.isFinite(z) ? z - zGap : NaN;
        if (Number.isFinite(topZ) && topZ > 1.0) {
          if (Number.isFinite(prevZ)) {
            pushQuadExtrudeY(out, [prevX, 0], [x, 0], [x, topZ], [prevX, prevZ], y - halfT, y + halfT);
            padMinX = Math.min(padMinX, prevX, x);
            padMaxX = Math.max(padMaxX, prevX, x);
            padMinY = Math.min(padMinY, y - halfT);
            padMaxY = Math.max(padMaxY, y + halfT);
          }
          prevX = x;
          prevZ = topZ;
        } else {
          prevX = NaN;
          prevZ = NaN;
        }
      }
    }
  } else {
    for (let x = box.min.x + spacing * 0.5; x <= box.max.x - spacing * 0.25; x += spacing) {
      let prevY = NaN;
      let prevZ = NaN;
      for (let y = box.min.y; y <= box.max.y + 0.01; y += step) {
        const z = sampleLowestOverhangZ(x, y);
        const topZ = Number.isFinite(z) ? z - zGap : NaN;
        if (Number.isFinite(topZ) && topZ > 1.0) {
          if (Number.isFinite(prevZ)) {
            pushQuadExtrudeX(out, [prevY, 0], [y, 0], [y, topZ], [prevY, prevZ], x - halfT, x + halfT);
            padMinX = Math.min(padMinX, x - halfT);
            padMaxX = Math.max(padMaxX, x + halfT);
            padMinY = Math.min(padMinY, prevY, y);
            padMaxY = Math.max(padMaxY, prevY, y);
          }
          prevY = y;
          prevZ = topZ;
        } else {
          prevY = NaN;
          prevZ = NaN;
        }
      }
    }
  }

  if (!out.length) return null;

  if (opts.bedPad && Number.isFinite(padMinX)) {
    pushBox(out, padMinX - 2.5, padMaxX + 2.5, padMinY - 2.5, padMaxY + 2.5, 0, 0.6);
  }

  const mesh = new Float32Array(out);
  const obj = createObject('PrintFins (Overhang)', mesh, new Uint16Array(mesh.length / 9), { kind: 'tool' }, 'keep');
  useSceneStore.getState().addObjects('Add Overhang PrintFins', [obj]);
  return obj;
}

/**
 * 1-click PrintFins workflow: tilts a tall part 45° along its thinner axis for up to 3× layer
 * strength, drops it cleanly to Z=0, and generates breakaway overhang PrintFins underneath.
 */
export function tilt45AndAddPrintFins(target: SceneObject, opts: OverhangFinOptions): SceneObject | null {
  const b = worldBox(target);
  const sz = b.getSize(new Vector3());
  const c = b.getCenter(new Vector3());
  // Tilt around Y if X is thinner (or around X if Y is thinner)
  const axis = sz.x <= sz.y ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const q = new Quaternion().setFromAxisAngle(axis, Math.PI / 4);
  const m = new Matrix4()
    .makeTranslation(c.x, c.y, c.z)
    .multiply(new Matrix4().makeRotationFromQuaternion(q))
    .multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  const rotated: SceneObject = { ...target, ...withWorldTransform(target, m) };
  const dropped = droppedToGrid(rotated);
  useSceneStore.getState().updateObject('Tilt 45° for PrintFins', target.id, {
    position: dropped.position,
    rotation: dropped.rotation,
    scale: dropped.scale,
  });
  const fresh = useSceneStore.getState().objects.find((x) => x.id === target.id) ?? dropped;
  return spawnOverhangPrintFins(fresh, { ...opts, axis: sz.x <= sz.y ? 'x' : 'y' });
}
