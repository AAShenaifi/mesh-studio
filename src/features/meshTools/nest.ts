// Print-prep nesting beyond Arrange: "fill the bed" (copies of one part, as many as fit on the
// build plate, on the part's true footprint) and 3D stacking for resin / SLA style printing
// (levels of packed parts stacked in Z with a gap between levels).
// First-fit, row by row from the plate's front-left corner; a free-run table makes each fit
// test cost one lookup per footprint row span instead of one per cell.
import { droppedToGrid, newId, useSceneStore } from '../../store/useSceneStore';
import { worldBox, worldPositions } from '../../scene/geometry';
import type { SceneObject, Vec3 } from '../../scene/types';
import { useAppStore } from '../../store/useAppStore';
import { dilate, rasterFootprint } from './footprint';

export interface Bed { w: number; d: number; round?: boolean }

interface Spans { rows: Array<Array<[number, number]>>; w: number; h: number; minX: number; minY: number }

/** Footprint as runs of cells per row. */
function spansOf(cells: Int32Array, w: number, h: number): Array<Array<[number, number]>> {
  const m = new Uint8Array(w * h);
  for (let k = 0; k < cells.length; k += 2) m[cells[k + 1]! * w + cells[k]!] = 1;
  const rows: Array<Array<[number, number]>> = [];
  for (let j = 0; j < h; j++) {
    const row: Array<[number, number]> = [];
    for (let i = 0; i < w; ) {
      if (!m[j * w + i]) { i++; continue; }
      let e = i;
      while (e + 1 < w && m[j * w + e + 1]) e++;
      row.push([i, e]);
      i = e + 1;
    }
    rows.push(row);
  }
  return rows;
}

/** The plate as a cell grid with "free cells to the right" per cell. */
class Plate {
  occ: Uint8Array;
  run: Int32Array;
  constructor(public nx: number, public ny: number, public x0: number, public y0: number, public cs: number, bed: Bed) {
    this.occ = new Uint8Array(nx * ny);
    this.run = new Int32Array(nx * ny);
    if (bed.round) {
      const r = bed.w / 2;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const x = x0 + (i + 0.5) * cs, y = y0 + (j + 0.5) * cs;
        // a cell is usable only when all of it is on the plate
        if (Math.hypot(Math.abs(x) + cs / 2, Math.abs(y) + cs / 2) > r) this.occ[j * nx + i] = 1;
      }
    }
    for (let j = 0; j < ny; j++) this.rerun(j);
  }
  rerun(j: number) {
    const { nx, occ, run } = this;
    let c = 0;
    for (let i = nx - 1; i >= 0; i--) {
      c = occ[j * nx + i] ? 0 : c + 1;
      run[j * nx + i] = c;
    }
  }
  fits(sp: Spans, ox: number, oy: number): boolean {
    if (ox < 0 || oy < 0 || ox + sp.w > this.nx || oy + sp.h > this.ny) return false;
    for (let j = 0; j < sp.h; j++) for (const [a, b] of sp.rows[j]!) if (this.run[(oy + j) * this.nx + ox + a]! < b - a + 1) return false;
    return true;
  }
  mark(cells: Int32Array, ox: number, oy: number) {
    const rows = new Set<number>();
    for (let k = 0; k < cells.length; k += 2) {
      const i = cells[k]! + ox, j = cells[k + 1]! + oy;
      if (i < 0 || j < 0 || i >= this.nx || j >= this.ny) continue;
      this.occ[j * this.nx + i] = 1;
      rows.add(j);
    }
    for (const j of rows) this.rerun(j);
  }
  /** First free spot, row by row. */
  find(sp: Spans): [number, number] | null {
    for (let oy = 0; oy + sp.h <= this.ny; oy++) {
      for (let ox = 0; ox + sp.w <= this.nx; ox++) {
        // jump past blocked cells of the first span of the first non-empty row
        if (this.fits(sp, ox, oy)) return [ox, oy];
      }
    }
    return null;
  }
}

function cellSize(bed: Bed, parts: number[]): number {
  // round sizes (exact pitches for round part sizes), fine enough for small parts, coarse enough for big plates
  const want = Math.max(Math.max(bed.w, bed.d) / 1600, Math.min(...parts) / 60);
  return [0.25, 0.5, 1, 2, 4].reduce((best, v) => (v <= want ? v : best), 0.25);
}

const shifted = (o: SceneObject, dx: number, dy: number, dz = 0): SceneObject => ({ ...o, position: [o.position[0] + dx, o.position[1] + dy, o.position[2] + dz] as Vec3 });

/** Copies of `id` placed on the plate (other visible parts are avoided); returns how many instances (including the original) fit. */
export function fillBed(id: string, bed: Bed, spacing: number, max = 1000): number {
  const s = useSceneStore.getState();
  const src = s.objects.find((o) => o.id === id);
  if (!src) return 0;
  const others = s.objects.filter((o) => o.visible && o.id !== id && o.role !== 'negative');
  const sb = worldBox(src);
  const cs = cellSize(bed, [sb.max.x - sb.min.x, sb.max.y - sb.min.y]);
  const nx = Math.floor(bed.w / cs + 1e-6), ny = Math.floor(bed.d / cs + 1e-6);
  const plate = new Plate(nx, ny, -bed.w / 2, -bed.d / 2, cs, bed);
  const r = Math.ceil(spacing / cs - 1e-6);
  for (const o of others) {
    const f = rasterFootprint(worldPositions(o), cs, { x0: plate.x0, y0: plate.y0 });
    plate.mark(dilate(f, r), Math.round((f.minX - plate.x0) / cs), Math.round((f.minY - plate.y0) / cs));
  }
  const f = rasterFootprint(worldPositions(src), cs, undefined, true);
  const sp: Spans = { rows: spansOf(f.cells, f.w, f.h), w: f.w, h: f.h, minX: f.minX, minY: f.minY };
  const grown = dilate(f, r);
  const spots: Array<[number, number]> = [];
  while (spots.length < max) {
    const at = plate.find(sp);
    if (!at) break;
    spots.push(at);
    plate.mark(grown, at[0], at[1]);
  }
  if (!spots.length) {
    useAppStore.getState().setNotice(`${src.name} does not fit on the ${bed.w} × ${bed.d} mm plate.`);
    return 0;
  }
  // centre the block on the plate when nothing else is there
  let cx = 0, cy = 0;
  if (!others.length) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [i, j] of spots) { x0 = Math.min(x0, i); y0 = Math.min(y0, j); x1 = Math.max(x1, i + f.w); y1 = Math.max(y1, j + f.h); }
    cx = Math.floor((nx - (x1 - x0)) / 2) - x0;
    cy = Math.floor((ny - (y1 - y0)) / 2) - y0;
  }
  const place = (o: SceneObject, [i, j]: [number, number]) => droppedToGrid(shifted(o, plate.x0 + (i + cx) * cs - f.minX, plate.y0 + (j + cy) * cs - f.minY));
  const copies: SceneObject[] = spots.slice(1).map((spot, k) => place({
    ...src,
    id: newId(),
    name: `${src.name} ${k + 2}`,
    geometry: src.geometry.clone(),
    faceColors: src.faceColors.slice(),
    linkId: undefined,
    source: { ...src.source },
    slice: src.slice ? { ...src.slice, paint: src.slice.paint?.slice() } : undefined,
  }, spot));
  const first = place(src, spots[0]!);
  s.apply(`Fill the bed with ${src.name}`, { objects: [...s.objects.map((o) => (o.id === id ? first : o)), ...copies], selectedIds: [id] });
  useAppStore.getState().setReady(`${spots.length} × ${src.name} on the ${bed.w} × ${bed.d} mm plate (${spacing} mm apart)`);
  return spots.length;
}

/**
 * 3D stacking (resin / SLA style, or any printer with supports): parts are packed level by level
 * on the plate area; what does not fit goes onto the next level, `gapZ` above the tallest part
 * of the level below. Returns the number of levels.
 */
export function stack3D(bed: Bed, spacing: number, gapZ: number, targets?: SceneObject[]): number {
  const s = useSceneStore.getState();
  const items = (targets ?? s.objects.filter((o) => o.visible && o.role !== 'negative')).map((o) => ({ o, b: worldBox(o) }));
  if (!items.length) return 0;
  items.sort((a, b) => (b.b.max.x - b.b.min.x) * (b.b.max.y - b.b.min.y) - (a.b.max.x - a.b.min.x) * (a.b.max.y - a.b.min.y));
  const cs = cellSize(bed, items.map((it) => Math.min(it.b.max.x - it.b.min.x, it.b.max.y - it.b.min.y)));
  const nx = Math.floor(bed.w / cs + 1e-6), ny = Math.floor(bed.d / cs + 1e-6);
  const r = Math.ceil(spacing / cs - 1e-6);
  const prints = items.map((it) => {
    const f = rasterFootprint(worldPositions(it.o), cs, undefined, true);
    return { ...it, f, sp: { rows: spansOf(f.cells, f.w, f.h), w: f.w, h: f.h, minX: f.minX, minY: f.minY } as Spans, grown: dilate(f, r) };
  });
  const next = new Map<string, SceneObject>();
  let left = prints;
  let base = 0, levels = 0;
  while (left.length) {
    const plate = new Plate(nx, ny, -bed.w / 2, -bed.d / 2, cs, bed);
    const rest: typeof prints = [];
    let top = 0, placed = 0;
    for (const p of left) {
      const at = plate.find(p.sp);
      if (!at) { rest.push(p); continue; }
      plate.mark(p.grown, at[0], at[1]);
      const dz = base - p.b.min.z;
      next.set(p.o.id, shifted(p.o, plate.x0 + at[0] * cs - p.f.minX, plate.y0 + at[1] * cs - p.f.minY, dz));
      top = Math.max(top, p.b.max.z - p.b.min.z);
      placed++;
    }
    if (!placed) {
      useAppStore.getState().setNotice(`${rest.map((p) => p.o.name).join(', ')} ${rest.length === 1 ? 'is' : 'are'} larger than the ${bed.w} × ${bed.d} mm plate.`);
      break;
    }
    levels++;
    base += top + gapZ;
    left = rest;
  }
  s.apply(`Stack ${next.size} objects in ${levels} level${levels === 1 ? '' : 's'}`, { objects: s.objects.map((o) => next.get(o.id) ?? o) });
  useAppStore.getState().setReady(`Stacked ${next.size} objects in ${levels} level${levels === 1 ? '' : 's'} (${gapZ} mm between levels)`);
  return levels;
}

/** Current slicer plate (lazy: the slicer is a separate chunk). */
export async function slicerBed(): Promise<Bed> {
  const { useSlicerStore } = await import('../../slicer/store');
  const p = useSlicerStore.getState().printer();
  return { w: p.bed[0], d: p.bed[1], round: p.shape === 'elliptic' };
}

