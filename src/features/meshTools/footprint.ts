// Arrange by true footprints: each part's shadow on the bed is rasterised (holes stay empty, so small parts can
// sit inside a ring), the parts are placed largest first at the free spot closest to the centre, with a
// clearance band of `spacing` around every placed part. Optional auto-arrange places newly added objects
// around the ones already on the plate.
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { Vector3 } from 'three';
import { droppedToGrid, selectedObjects, useSceneStore } from '../../store/useSceneStore';
import { boxOf, worldBox, worldPositions } from '../../scene/geometry';
import type { SceneObject, Vec3 } from '../../scene/types';
import { useAppStore } from '../../store/useAppStore';
import { safeStorage } from '../../settings/safeStorage';
import { useSettingsStore } from '../../store/useSettingsStore';

interface ArrangePrefs { footprints: boolean; auto: boolean; spacing: number; objSpacing: Record<string, number>; gapZ: number }
export const useArrangeStore = create<ArrangePrefs & { set: (p: Partial<ArrangePrefs>) => void }>()(
  persist((set) => ({ footprints: true, auto: false, spacing: 6, objSpacing: {}, gapZ: 2, set: (p) => set(p) }), {
    name: 'mesh-studio:arrange',
    storage: createJSONStorage(() => safeStorage),
    partialize: (s) => ({ footprints: s.footprints, auto: s.auto, spacing: s.spacing, objSpacing: s.objSpacing, gapZ: s.gapZ }),
  }),
);

/** An object's own spacing (per-object override of the arrange spacing). */
export const spacingFor = (id: string, fallback: number) => useArrangeStore.getState().objSpacing[id] ?? fallback;

interface Print {
  /** Occupied cells as (i, j) pairs, relative to the footprint's min corner. */
  cells: Int32Array;
  w: number;
  h: number;
  minX: number;
  minY: number;
}

/** Rasterises the XY shadow of a world soup on a grid of `cs` mm cells (cells touched by any triangle). */
export function rasterFootprint(p: Float32Array, cs: number, lattice?: { x0: number; y0: number }, tight = false): Print {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]!); maxX = Math.max(maxX, p[i]!);
    minY = Math.min(minY, p[i + 1]!); maxY = Math.max(maxY, p[i + 1]!);
  }
  if (!Number.isFinite(minX)) return { cells: new Int32Array(0), w: 0, h: 0, minX: 0, minY: 0 };
  if (lattice) {
    // start on a grid line so the cells match an existing grid
    minX = lattice.x0 + Math.floor((minX - lattice.x0) / cs) * cs;
    minY = lattice.y0 + Math.floor((minY - lattice.y0) / cs) * cs;
  }
  // tight: cells are half-open, so a part exactly k cells wide covers k cells (fill the bed packs on an exact pitch)
  const w = tight ? Math.max(1, Math.ceil((maxX - minX) / cs - 1e-6)) : Math.max(1, Math.floor((maxX - minX) / cs) + 1);
  const h = tight ? Math.max(1, Math.ceil((maxY - minY) / cs - 1e-6)) : Math.max(1, Math.floor((maxY - minY) / cs) + 1);
  const mask = new Uint8Array(w * h);
  const mark = (x: number, y: number) => {
    const i = Math.min(w - 1, Math.max(0, Math.floor((x - minX) / cs)));
    const j = Math.min(h - 1, Math.max(0, Math.floor((y - minY) / cs)));
    mask[j * w + i] = 1;
  };
  for (let t = 0; t < p.length; t += 9) {
    const ax = p[t]!, ay = p[t + 1]!, bx = p[t + 3]!, by = p[t + 4]!, cx = p[t + 6]!, cy = p[t + 7]!;
    // edges, sampled finer than a cell, so thin and vertical faces still count
    for (const [x0, y0, x1, y1] of [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]] as const) {
      const n = Math.max(1, Math.ceil((Math.hypot(x1 - x0, y1 - y0) / cs) * 2));
      for (let k = 0; k <= n; k++) mark(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
    }
    // interior: cell centres inside the triangle
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-12) continue;
    const i0 = Math.floor((Math.min(ax, bx, cx) - minX) / cs), i1 = Math.floor((Math.max(ax, bx, cx) - minX) / cs);
    const j0 = Math.floor((Math.min(ay, by, cy) - minY) / cs), j1 = Math.floor((Math.max(ay, by, cy) - minY) / cs);
    if (i1 - i0 < 2 && j1 - j0 < 2) continue;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = minX + (i + 0.5) * cs, y = minY + (j + 0.5) * cs;
      const w0 = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      const w1 = (cx - bx) * (y - by) - (cy - by) * (x - bx);
      const w2 = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
      if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) mask[j * w + i] = 1;
    }
  }
  const out: number[] = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (mask[j * w + i]) out.push(i, j);
  return { cells: Int32Array.from(out), w, h, minX, minY };
}

class Grid {
  occ: Uint8Array;
  /** Parts without their spacing (per-object spacing: a part's own halo must not reach another part). */
  raw: Uint8Array;
  constructor(public n: number, public x0: number, public y0: number, public cs: number) {
    this.occ = new Uint8Array(n * n);
    this.raw = new Uint8Array(n * n);
  }
  fits(f: Print, ox: number, oy: number, halo?: Int32Array): boolean {
    const { cells } = f;
    for (let k = 0; k < cells.length; k += 2) {
      const i = cells[k]! + ox, j = cells[k + 1]! + oy;
      if (i < 0 || j < 0 || i >= this.n || j >= this.n || this.occ[j * this.n + i]) return false;
    }
    if (halo) for (let k = 0; k < halo.length; k += 2) {
      const i = halo[k]! + ox, j = halo[k + 1]! + oy;
      if (i >= 0 && j >= 0 && i < this.n && j < this.n && this.raw[j * this.n + i]) return false;
    }
    return true;
  }
  markRaw(f: Print, ox: number, oy: number) {
    const { cells } = f;
    for (let k = 0; k < cells.length; k += 2) {
      const i = cells[k]! + ox, j = cells[k + 1]! + oy;
      if (i >= 0 && j >= 0 && i < this.n && j < this.n) this.raw[j * this.n + i] = 1;
    }
  }
  /** Marks the footprint grown by `r` cells (square), so later parts keep `spacing` away from it. */
  mark(f: Print, ox: number, oy: number, r: number) {
    const { cells } = f, n = this.n;
    for (let k = 0; k < cells.length; k += 2) {
      const ci = cells[k]! + ox, cj = cells[k + 1]! + oy;
      for (let j = Math.max(0, cj - r); j <= Math.min(n - 1, cj + r); j++) {
        const row = j * n;
        for (let i = Math.max(0, ci - r); i <= Math.min(n - 1, ci + r); i++) this.occ[row + i] = 1;
      }
    }
  }
}

/** Cells of a footprint grown by `r` cells (square), relative to the footprint's corner. */
export function dilate(f: Print, r: number): Int32Array {
  if (r <= 0) return f.cells;
  const W = f.w + 2 * r, H = f.h + 2 * r;
  const m = new Uint8Array(W * H);
  for (let k = 0; k < f.cells.length; k += 2) {
    const ci = f.cells[k]! + r, cj = f.cells[k + 1]! + r;
    for (let j = cj - r; j <= cj + r; j++) m.fill(1, j * W + ci - r, j * W + ci + r + 1);
  }
  const out: number[] = [];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (m[j * W + i]) out.push(i - r, j - r);
  return Int32Array.from(out);
}

const moved = (o: SceneObject, dx: number, dy: number): SceneObject => ({ ...o, position: [o.position[0] + dx, o.position[1] + dy, o.position[2]] as Vec3 });

/**
 * Places `movers` by their true footprints around `center`, avoiding the `fixed` objects. Returns the moved
 * records (dropped to the grid), or null when something does not fit in the search area.
 */
export function packFootprints(movers: SceneObject[], fixed: SceneObject[], spacing: number, center: { x: number; y: number }, spacingOf?: (o: SceneObject) => number): Map<string, SceneObject> | null {
  if (!movers.length) return new Map();
  const all = [...movers, ...fixed];
  const grid0 = spacing;
  if (spacingOf) spacing = Math.max(spacing, ...all.map(spacingOf));
  const box = boxOf(all);
  const sizes = all.map((o) => { const b = worldBox(o); return (b.max.x - b.min.x + spacing) * (b.max.y - b.min.y + spacing); });
  const largest = Math.max(...all.map((o) => { const b = worldBox(o); return Math.max(b.max.x - b.min.x, b.max.y - b.min.y); }));
  const reach = Math.max(Math.abs(box.min.x - center.x), Math.abs(box.max.x - center.x), Math.abs(box.min.y - center.y), Math.abs(box.max.y - center.y));
  const S = Math.max(Math.sqrt(sizes.reduce((a, b) => a + b, 0)) * 2.2, largest * 2 + spacing * 4, fixed.length ? reach * 2 + largest * 2 + spacing * 4 : 0, 20);
  const total = all.reduce((a, o) => a + o.faceColors.length, 0);
  const N = total > 2_000_000 ? 220 : 320;
  const cs = Math.max(0.2, S / N);
  const n = Math.ceil(S / cs);
  const grid = new Grid(n, center.x - (n * cs) / 2, center.y - (n * cs) / 2, cs);
  const r = Math.ceil(grid0 / cs - 1e-9);
  const rOf = (o: SceneObject) => (spacingOf ? Math.ceil(Math.max(0, spacingOf(o)) / cs - 1e-9) : r);
  // fixed parts are rasterised in place, on the same cell lattice
  for (const o of fixed) {
    const f = rasterFootprint(worldPositions(o), cs, { x0: grid.x0, y0: grid.y0 });
    const ox = Math.round((f.minX - grid.x0) / cs), oy = Math.round((f.minY - grid.y0) / cs);
    grid.mark(f, ox, oy, rOf(o));
    grid.markRaw(f, ox, oy);
  }
  // candidate centres, nearest to the middle first
  const order: number[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) order.push(j * n + i);
  const mid = (n - 1) / 2;
  const d2 = (k: number) => { const i = k % n, j = (k - i) / n; return (i - mid) ** 2 + (j - mid) ** 2; };
  order.sort((a, b) => d2(a) - d2(b));
  const prints = movers.map((o) => ({ o, f: rasterFootprint(worldPositions(o), cs) }));
  prints.sort((a, b) => b.f.cells.length - a.f.cells.length || b.f.w * b.f.h - a.f.w * a.f.h);
  const out = new Map<string, SceneObject>();
  for (const { o, f } of prints) {
    let placed = false;
    const ro = rOf(o);
    // per-object spacing: this part's own clearance must not reach the parts already placed
    const halo = spacingOf ? dilate(f, ro) : undefined;
    for (const k of order) {
      const ci = k % n, cj = (k - ci) / n;
      const ox = ci - Math.floor(f.w / 2), oy = cj - Math.floor(f.h / 2);
      if (!grid.fits(f, ox, oy, halo)) continue;
      grid.mark(f, ox, oy, ro);
      grid.markRaw(f, ox, oy);
      out.set(o.id, droppedToGrid(moved(o, grid.x0 + ox * cs - f.minX, grid.y0 + oy * cs - f.minY)));
      placed = true;
      break;
    }
    if (!placed) return null;
  }
  return out;
}

/** Arrange command: selected objects (others stay put and are avoided) or all visible objects. */
export function arrangeByFootprint(spacing: number): boolean {
  if (useSettingsStore.getState().lockLayout) {
    useAppStore.getState().setReady('Layout is locked: turn off "Lock layout" to arrange.');
    return false;
  }
  const s = useSceneStore.getState();
  const sel = s.selectedIds.length > 1 ? selectedObjects(s) : null;
  const movers = sel ?? s.objects.filter((o) => o.visible);
  if (!movers.length) return false;
  const ids = new Set(movers.map((o) => o.id));
  const fixed = sel ? s.objects.filter((o) => o.visible && !ids.has(o.id)) : [];
  const c = boxOf(movers).getCenter(new Vector3());
  const per = useArrangeStore.getState().objSpacing;
  const custom = [...movers, ...fixed].some((o) => per[o.id] !== undefined);
  const next = packFootprints(movers, fixed, spacing, sel ? c : { x: c.x, y: c.y }, custom ? (o) => per[o.id] ?? spacing : undefined);
  if (!next) {
    useAppStore.getState().setNotice('Could not fit every part. Use a smaller spacing.');
    return false;
  }
  s.apply(`Arrange ${movers.length} objects`, { objects: s.objects.map((o) => next.get(o.id) ?? o) });
  useAppStore.getState().setReady(`Arranged ${movers.length} object${movers.length === 1 ? '' : 's'} by their true shapes (${spacing} mm apart)`);
  return true;
}

const AUTO_LABEL = /^(Open|Import|Add|Paste|Extrude|Sketch|AI:)/;

/** Auto-arrange: objects added by open / import / add / paste are placed around the existing ones (same undo step). */
export function startAutoArrange() {
  let busy = false;
  useSceneStore.subscribe((s, prev) => {
    if (busy || !useArrangeStore.getState().auto) return;
    if (s.past.length === 0 || s.objects.length <= prev.objects.length || s.objects === prev.objects) return;
    if (s.past === prev.past) return; // undo/redo or a direct state swap
    const top = s.past[s.past.length - 1];
    if (!top || !AUTO_LABEL.test(top.label)) return;
    const before = new Set(prev.objects.map((o) => o.id));
    const added = s.objects.filter((o) => !before.has(o.id) && o.visible);
    if (!added.length) return;
    const fixed = s.objects.filter((o) => before.has(o.id) && o.visible);
    const c = fixed.length ? boxOf(fixed).getCenter(new Vector3()) : new Vector3();
    const next = packFootprints(added, fixed, useArrangeStore.getState().spacing, { x: c.x, y: c.y });
    if (!next) return;
    busy = true;
    try {
      s.apply(top.label, { objects: s.objects.map((o) => next.get(o.id) ?? o) }, true);
    } finally {
      busy = false;
    }
  });
}
