// Primitive meshes (Z up, millimetres, faces counter-clockwise seen from outside).
import { makePoly, type Poly } from './poly';

export type PrimitiveKind = 'plane' | 'cube' | 'circle' | 'uvsphere' | 'icosphere' | 'quadsphere' | 'cylinder' | 'cone' | 'torus' | 'grid' | 'tube';

export interface PrimitiveParams {
  size?: number;
  radius?: number;
  radius2?: number;
  depth?: number;
  segments?: number;
  rings?: number;
  subdivisions?: number;
  minorRadius?: number;
  minorSegments?: number;
  /** Cap fill for circle / cylinder / cone: n-gon or triangle fan. */
  fill?: 'ngon' | 'fan' | 'none';
}

export const PRIMITIVE_DEFAULTS: Record<PrimitiveKind, PrimitiveParams> = {
  plane: { size: 20 },
  cube: { size: 20 },
  circle: { radius: 10, segments: 32, fill: 'ngon' },
  uvsphere: { radius: 10, segments: 32, rings: 16 },
  icosphere: { radius: 10, subdivisions: 2 },
  quadsphere: { radius: 10, subdivisions: 4 },
  cylinder: { radius: 10, depth: 20, segments: 32, fill: 'ngon' },
  cone: { radius: 10, radius2: 0, depth: 20, segments: 32, fill: 'ngon' },
  torus: { radius: 10, minorRadius: 2.5, segments: 48, minorSegments: 12 },
  grid: { size: 20, subdivisions: 10 },
  tube: { radius: 10, radius2: 8, depth: 20, segments: 32 },
};

export const PRIMITIVE_LABEL: Record<PrimitiveKind, string> = {
  plane: 'Plane', cube: 'Cube', circle: 'Circle', uvsphere: 'UV Sphere', icosphere: 'Ico Sphere', quadsphere: 'Quad Sphere',
  cylinder: 'Cylinder', cone: 'Cone', torus: 'Torus', grid: 'Grid', tube: 'Tube',
};

function ring(n: number, r: number, z: number, verts: number[]): number {
  const start = verts.length / 3;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    verts.push(Math.cos(a) * r, Math.sin(a) * r, z);
  }
  return start;
}

function cap(start: number, n: number, up: boolean, fill: string, verts: number[], faces: number[][], centerZ: number) {
  if (fill === 'none') return;
  const idx = Array.from({ length: n }, (_, i) => start + i);
  if (fill === 'fan') {
    const c = verts.length / 3;
    verts.push(0, 0, centerZ);
    for (let i = 0; i < n; i++) {
      const a = idx[i]!;
      const b = idx[(i + 1) % n]!;
      faces.push(up ? [c, a, b] : [c, b, a]);
    }
    return;
  }
  faces.push(up ? idx : idx.reverse());
}

export function primitive(kind: PrimitiveKind, p: PrimitiveParams = {}): Poly {
  const d = { ...PRIMITIVE_DEFAULTS[kind], ...p };
  const verts: number[] = [];
  const faces: number[][] = [];
  switch (kind) {
    case 'plane': {
      const h = d.size! / 2;
      verts.push(-h, -h, 0, h, -h, 0, h, h, 0, -h, h, 0);
      faces.push([0, 1, 2, 3]);
      break;
    }
    case 'grid': {
      const n = Math.max(1, Math.round(d.subdivisions!));
      const s = d.size!;
      for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) verts.push(-s / 2 + (s * i) / n, -s / 2 + (s * j) / n, 0);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        faces.push([a, a + 1, a + n + 2, a + n + 1]);
      }
      break;
    }
    case 'cube': {
      const h = d.size! / 2;
      verts.push(-h, -h, -h, h, -h, -h, h, h, -h, -h, h, -h, -h, -h, h, h, -h, h, h, h, h, -h, h, h);
      faces.push([0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]);
      break;
    }
    case 'circle': {
      const n = Math.max(3, Math.round(d.segments!));
      ring(n, d.radius!, 0, verts);
      cap(0, n, true, d.fill === 'none' ? 'ngon' : d.fill!, verts, faces, 0);
      break;
    }
    case 'cylinder':
    case 'cone':
    case 'tube': {
      const n = Math.max(3, Math.round(d.segments!));
      const h = d.depth! / 2;
      const r1 = d.radius!;
      const r2 = kind === 'cylinder' ? r1 : d.radius2!;
      if (kind === 'tube') {
        const ri = Math.min(d.radius2!, r1 - 0.01);
        const ob = ring(n, r1, -h, verts), ot = ring(n, r1, h, verts), ib = ring(n, ri, -h, verts), it = ring(n, ri, h, verts);
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          faces.push([ob + i, ob + j, ot + j, ot + i]);
          faces.push([ib + j, ib + i, it + i, it + j]);
          faces.push([ot + i, ot + j, it + j, it + i]);
          faces.push([ob + j, ob + i, ib + i, ib + j]);
        }
        break;
      }
      const bottom = ring(n, r1, -h, verts);
      if (r2 <= 1e-9) {
        const apex = verts.length / 3;
        verts.push(0, 0, h);
        for (let i = 0; i < n; i++) faces.push([bottom + i, bottom + ((i + 1) % n), apex]);
      } else {
        const top = ring(n, r2, h, verts);
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          faces.push([bottom + i, bottom + j, top + j, top + i]);
        }
        cap(top, n, true, d.fill!, verts, faces, h);
      }
      cap(bottom, n, false, d.fill!, verts, faces, -h);
      break;
    }
    case 'uvsphere': {
      const n = Math.max(3, Math.round(d.segments!));
      const rings = Math.max(2, Math.round(d.rings!));
      const r = d.radius!;
      verts.push(0, 0, -r);
      for (let j = 1; j < rings; j++) {
        const phi = -Math.PI / 2 + (Math.PI * j) / rings;
        ring(n, r * Math.cos(phi), r * Math.sin(phi), verts);
      }
      const top = verts.length / 3;
      verts.push(0, 0, r);
      const R = (j: number, i: number) => 1 + (j - 1) * n + (i % n);
      for (let i = 0; i < n; i++) faces.push([0, R(1, i + 1), R(1, i)]);
      for (let j = 1; j < rings - 1; j++) for (let i = 0; i < n; i++) faces.push([R(j, i), R(j, i + 1), R(j + 1, i + 1), R(j + 1, i)]);
      for (let i = 0; i < n; i++) faces.push([R(rings - 1, i), R(rings - 1, i + 1), top]);
      break;
    }
    case 'icosphere': {
      const t = (1 + Math.sqrt(5)) / 2;
      let v: number[][] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
      let f: number[][] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
      const sub = Math.max(0, Math.min(7, Math.round(d.subdivisions!)));
      for (let s = 0; s < sub; s++) {
        const mid = new Map<string, number>();
        const m = (a: number, b: number) => {
          const k = a < b ? `${a},${b}` : `${b},${a}`;
          let i = mid.get(k);
          if (i === undefined) {
            i = v.length;
            v.push([(v[a]![0]! + v[b]![0]!) / 2, (v[a]![1]! + v[b]![1]!) / 2, (v[a]![2]! + v[b]![2]!) / 2]);
            mid.set(k, i);
          }
          return i;
        };
        const nf: number[][] = [];
        for (const [a, b, c] of f as [number, number, number][]) {
          const ab = m(a, b), bc = m(b, c), ca = m(c, a);
          nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
        }
        f = nf;
      }
      const r = d.radius!;
      v = v.map((p) => {
        const l = Math.hypot(p[0]!, p[1]!, p[2]!);
        return [(p[0]! / l) * r, (p[1]! / l) * r, (p[2]! / l) * r];
      });
      for (const p of v) verts.push(p[0]!, p[1]!, p[2]!);
      faces.push(...f);
      break;
    }
    case 'quadsphere': {
      // a subdivided cube projected onto a sphere: all quads, even spacing (good for sculpting)
      const n = Math.max(1, Math.round(d.subdivisions!) * 2);
      const r = d.radius!;
      const map = new Map<string, number>();
      const vid = (x: number, y: number, z: number) => {
        const k = `${x},${y},${z}`;
        let i = map.get(k);
        if (i === undefined) {
          i = verts.length / 3;
          map.set(k, i);
          // spherified cube mapping (more even than normalising)
          const a = (x / n) * 2 - 1, b = (y / n) * 2 - 1, c = (z / n) * 2 - 1;
          const sx = a * Math.sqrt(1 - (b * b) / 2 - (c * c) / 2 + (b * b * c * c) / 3);
          const sy = b * Math.sqrt(1 - (c * c) / 2 - (a * a) / 2 + (c * c * a * a) / 3);
          const sz = c * Math.sqrt(1 - (a * a) / 2 - (b * b) / 2 + (a * a * b * b) / 3);
          verts.push(sx * r, sy * r, sz * r);
        }
        return i;
      };
      // six faces of the cube grid
      const faceGrid = (fn: (i: number, j: number) => [number, number, number], flip: boolean) => {
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
          const q = [fn(i, j), fn(i + 1, j), fn(i + 1, j + 1), fn(i, j + 1)].map((p) => vid(...p));
          faces.push(flip ? q.reverse() : q);
        }
      };
      faceGrid((i, j) => [i, j, n], false); // top +z
      faceGrid((i, j) => [i, j, 0], true); // bottom
      faceGrid((i, j) => [n, i, j], false); // +x
      faceGrid((i, j) => [0, i, j], true); // -x
      faceGrid((i, j) => [j, n, i], false); // +y
      faceGrid((i, j) => [j, 0, i], true); // -y
      break;
    }
    case 'torus': {
      const n = Math.max(3, Math.round(d.segments!));
      const m = Math.max(3, Math.round(d.minorSegments!));
      const R = d.radius!;
      const r = d.minorRadius!;
      for (let i = 0; i < n; i++) {
        const u = (i / n) * Math.PI * 2;
        for (let j = 0; j < m; j++) {
          const w = (j / m) * Math.PI * 2;
          verts.push((R + r * Math.cos(w)) * Math.cos(u), (R + r * Math.cos(w)) * Math.sin(u), r * Math.sin(w));
        }
      }
      for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
        const a = i * m + j, b = ((i + 1) % n) * m + j, c = ((i + 1) % n) * m + ((j + 1) % m), e = i * m + ((j + 1) % m);
        faces.push([a, b, c, e]);
      }
      break;
    }
  }
  return makePoly(verts, faces);
}
