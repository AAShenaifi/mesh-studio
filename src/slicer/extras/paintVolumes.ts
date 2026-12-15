// Painted slicer regions (support enforcer / blocker, seam, modifier groups) → helper volumes for CuraEngine.

export const PAINT = { none: 0, enforcer: 1, blocker: 2, seam: 3, mod0: 4, seamBlock: 8, fuzzy: 9, fine: 10 } as const;
export const MOD_GROUPS = 4;

/** Triangles of a world-space soup whose paint value matches. */
export function paintedTris(paint: Uint8Array, value: number, positions?: Float32Array, filter?: (nz: number) => boolean): number[] {
  const out: number[] = [];
  for (let t = 0; t < paint.length; t++) {
    if (paint[t] !== value) continue;
    if (filter && positions) {
      const n = triNormal(positions, t);
      if (!filter(n[2])) continue;
    }
    out.push(t);
  }
  return out;
}

export function triNormal(p: Float32Array, t: number): [number, number, number] {
  const o = t * 9;
  const ax = p[o + 3]! - p[o]!, ay = p[o + 4]! - p[o + 1]!, az = p[o + 5]! - p[o + 2]!;
  const bx = p[o + 6]! - p[o]!, by = p[o + 7]! - p[o + 1]!, bz = p[o + 8]! - p[o + 2]!;
  const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

/**
 * Closed shell around a painted patch: the patch pushed `outward` mm along the
 * vertex normals and `inward` mm against them, joined by side walls on the
 * patch border. Each connected patch becomes its own closed volume.
 */
export function slab(positions: Float32Array, tris: number[], outward: number, inward: number): Float32Array {
  if (!tris.length) return new Float32Array(0);
  // weld the patch vertices
  const key = (x: number, y: number, z: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
  const ids = new Map<string, number>();
  const verts: number[] = [];
  const idx = new Int32Array(tris.length * 3);
  tris.forEach((t, i) => {
    for (let k = 0; k < 3; k++) {
      const o = t * 9 + k * 3;
      const x = positions[o]!, y = positions[o + 1]!, z = positions[o + 2]!;
      const kk = key(x, y, z);
      let id = ids.get(kk);
      if (id === undefined) {
        id = verts.length / 3;
        ids.set(kk, id);
        verts.push(x, y, z);
      }
      idx[i * 3 + k] = id;
    }
  });
  const nv = verts.length / 3;
  const normals = new Float64Array(nv * 3);
  for (let i = 0; i < tris.length; i++) {
    const a = idx[i * 3]!, b = idx[i * 3 + 1]!, c = idx[i * 3 + 2]!;
    const ax = verts[b * 3]! - verts[a * 3]!, ay = verts[b * 3 + 1]! - verts[a * 3 + 1]!, az = verts[b * 3 + 2]! - verts[a * 3 + 2]!;
    const bx = verts[c * 3]! - verts[a * 3]!, by = verts[c * 3 + 1]! - verts[a * 3 + 1]!, bz = verts[c * 3 + 2]! - verts[a * 3 + 2]!;
    // unnormalised cross product = area-weighted normal
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1;
    for (const v of [a, b, c]) {
      // angle-ish weighting: unit face normals keep thin slivers from dominating
      normals[v * 3] = normals[v * 3]! + nx / l;
      normals[v * 3 + 1] = normals[v * 3 + 1]! + ny / l;
      normals[v * 3 + 2] = normals[v * 3 + 2]! + nz / l;
    }
  }
  const outer = new Float32Array(nv * 3), inner = new Float32Array(nv * 3);
  for (let v = 0; v < nv; v++) {
    let nx = normals[v * 3]!, ny = normals[v * 3 + 1]!, nz = normals[v * 3 + 2]!;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (let k = 0; k < 3; k++) {
      const n = [nx, ny, nz][k]!;
      outer[v * 3 + k] = verts[v * 3 + k]! + n * outward;
      inner[v * 3 + k] = verts[v * 3 + k]! - n * inward;
    }
  }
  // directed edges of the patch: a border edge has no reverse twin
  const edges = new Set<string>();
  for (let i = 0; i < tris.length; i++) for (let k = 0; k < 3; k++) edges.add(`${idx[i * 3 + k]}>${idx[i * 3 + ((k + 1) % 3)]}`);
  const out: number[] = [];
  const P = (arr: Float32Array, v: number) => out.push(arr[v * 3]!, arr[v * 3 + 1]!, arr[v * 3 + 2]!);
  for (let i = 0; i < tris.length; i++) {
    const a = idx[i * 3]!, b = idx[i * 3 + 1]!, c = idx[i * 3 + 2]!;
    if (a === b || b === c || a === c) continue;
    P(outer, a); P(outer, b); P(outer, c);
    P(inner, a); P(inner, c); P(inner, b);
    for (const [u, w] of [[a, b], [b, c], [c, a]] as const) {
      if (edges.has(`${w}>${u}`)) continue;
      P(outer, u); P(inner, u); P(inner, w);
      P(outer, u); P(inner, w); P(outer, w);
    }
  }
  return Float32Array.from(out);
}

/** Copies the given triangles out of a soup. */
export function pickTris(positions: Float32Array, tris: number[]): Float32Array {
  const out = new Float32Array(tris.length * 9);
  tris.forEach((t, i) => out.set(positions.subarray(t * 9, t * 9 + 9), i * 9));
  return out;
}

export interface PaintVolumes {
  enforcer?: Float32Array;
  blocker?: Float32Array;
  /** Seam triangles (world, plate frame). */
  seam?: Float32Array;
  /** Seam blocker, fuzzy skin and fine-layer triangles (world). */
  seamBlock?: Float32Array;
  fuzzy?: Float32Array;
  fine?: Float32Array;
  mods: Array<{ group: number; positions: Float32Array; settings: Record<string, number | string | boolean>; mode: 'infill' | 'region' }>;
}

/**
 * Helper volumes for one painted object (world coordinates).
 * Enforcers: the downward-facing painted faces, thickened 1 mm below the surface (support mesh, dropped down to the plate).
 * Blockers: painted faces thickened ±1.2 mm across the surface (anti-overhang mesh).
 * Modifiers: painted faces thickened `depth` mm into the part (infill mesh with the group's settings).
 */
export function paintVolumes(positions: Float32Array, paint: Uint8Array, mods: Array<{ settings: Record<string, number | string | boolean>; depth: number; mode?: 'infill' | 'region' }> = []): PaintVolumes {
  const r: PaintVolumes = { mods: [] };
  const enf = paintedTris(paint, PAINT.enforcer, positions, (nz) => nz < -0.05);
  if (enf.length) r.enforcer = slab(positions, enf, 1.0, 0.0);
  const blk = paintedTris(paint, PAINT.blocker);
  if (blk.length) r.blocker = slab(positions, blk, 1.2, 1.2);
  const seam = paintedTris(paint, PAINT.seam);
  if (seam.length) r.seam = pickTris(positions, seam);
  const sb = paintedTris(paint, PAINT.seamBlock);
  if (sb.length) r.seamBlock = pickTris(positions, sb);
  const fz = paintedTris(paint, PAINT.fuzzy);
  if (fz.length) r.fuzzy = pickTris(positions, fz);
  const fine = paintedTris(paint, PAINT.fine);
  if (fine.length) r.fine = pickTris(positions, fine);
  for (let g = 0; g < MOD_GROUPS; g++) {
    const tris = paintedTris(paint, PAINT.mod0 + g);
    if (!tris.length) continue;
    const m = mods[g] ?? { settings: {}, depth: 3 };
    // a region modifier must reach just outside the surface so the cut includes the outer wall
    r.mods.push({ group: g, positions: slab(positions, tris, m.mode === 'region' ? 0.3 : 0.05, Math.max(0.2, m.depth)), settings: m.settings, mode: m.mode ?? 'infill' });
  }
  return r;
}
