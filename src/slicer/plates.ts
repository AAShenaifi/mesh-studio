import { boxOf, worldBox } from '../scene/geometry';
import type { SceneObject, Vec3 } from '../scene/types';
import { droppedToGrid, newId, useSceneStore } from '../store/useSceneStore';
import { HALF, w50Mode } from '../w50/modes';
import type { PrinterPreset } from './data/printers';

export interface BuildPlate {
  id: string;
  name?: string;
  locked?: boolean;
}

export const PLATE_GAP = 45;
export const PLATE_COLS = 3;

/** World XY center of build plate `index` on the virtual table (Plate 0 = [0, 0]). */
export function plateOrigin(index: number, printer: PrinterPreset): [number, number] {
  const i = Math.max(0, Math.floor(index));
  const col = i % PLATE_COLS;
  const row = Math.floor(i / PLATE_COLS);
  const stepX = printer.bed[0] + PLATE_GAP;
  const stepY = printer.bed[1] + PLATE_GAP;
  return [col * stepX, -row * stepY];
}

/** Usable printable width & depth on a plate, respecting W50 IDEX duplication (210mm) / mirror (183mm) limits. */
export function usableBedDims(printer: PrinterPreset, margin = 10): { maxW: number; maxD: number; idexLimit: number | null } {
  let rawW = printer.bed[0];
  let idexLimit: number | null = null;
  if (printer.id === 'bcn3d-w50') {
    const lim = HALF[w50Mode()];
    if (lim) {
      rawW = Math.min(rawW, lim);
      idexLimit = lim;
    }
  }
  return {
    maxW: Math.max(20, rawW - margin),
    maxD: Math.max(20, printer.bed[1] - margin),
    idexLimit,
  };
}

/** Which plate index an object currently sits on (by XY center proximity / containment). */
export function objectPlateIndex(o: SceneObject, plates: BuildPlate[], printer: PrinterPreset): number {
  if (plates.length <= 1) return 0;
  const b = worldBox(o);
  const cx = (b.min.x + b.max.x) / 2;
  const cy = (b.min.y + b.max.y) / 2;
  const halfW = printer.bed[0] / 2;
  const halfD = printer.bed[1] / 2;
  for (let i = 0; i < plates.length; i++) {
    const [ox, oy] = plateOrigin(i, printer);
    if (cx >= ox - halfW && cx <= ox + halfW && cy >= oy - halfD && cy <= oy + halfD) return i;
  }
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < plates.length; i++) {
    const [ox, oy] = plateOrigin(i, printer);
    const d = (cx - ox) ** 2 + (cy - oy) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/** All visible objects currently assigned to `plateIdx`. */
export function objectsOnPlate(objects: SceneObject[], plateIdx: number, plates: BuildPlate[], printer: PrinterPreset): SceneObject[] {
  return objects.filter((o) => o.visible && objectPlateIndex(o, plates, printer) === plateIdx);
}

/** Count of printable (non-negative, non-helper) objects on `plateIdx`. */
export function printableCountOnPlate(objects: SceneObject[], plateIdx: number, plates: BuildPlate[], printer: PrinterPreset): number {
  return objectsOnPlate(objects, plateIdx, plates, printer).filter((o) => o.role !== 'negative').length;
}

/** Shift a plate's objects so that plate's origin becomes (0, 0) for CuraEngine slicing. */
export function rebaseObjectsToPlateOrigin(objects: SceneObject[], plateIdx: number, printer: PrinterPreset): SceneObject[] {
  const [ox, oy] = plateOrigin(plateIdx, printer);
  if (Math.abs(ox) < 1e-6 && Math.abs(oy) < 1e-6) return objects;
  return objects.map((o) => ({
    ...o,
    position: [o.position[0] - ox, o.position[1] - oy, o.position[2]] as Vec3,
  }));
}

/** Centre either one object or all objects of `plateIdx` onto that plate's origin. */
export function centerOnPlate(plateIdx: number, plates: BuildPlate[], printer: PrinterPreset, onlyId?: string | null) {
  const s = useSceneStore.getState();
  const [ox, oy] = plateOrigin(plateIdx, printer);
  if (onlyId) {
    const o = s.objects.find((x) => x.id === onlyId);
    if (!o) return;
    const b = worldBox(o);
    const cx = (b.min.x + b.max.x) / 2;
    const cy = (b.min.y + b.max.y) / 2;
    s.updateObject('Centre on plate', o.id, { position: [o.position[0] + (ox - cx), o.position[1] + (oy - cy), o.position[2]] });
    return;
  }
  const onThis = objectsOnPlate(s.objects, plateIdx, plates, printer);
  if (!onThis.length) return;
  const ids = new Set(onThis.map((o) => o.id));
  const b = boxOf(onThis);
  const cx = (b.min.x + b.max.x) / 2;
  const cy = (b.min.y + b.max.y) / 2;
  s.apply(`Centre Plate ${plateIdx + 1}`, {
    objects: s.objects.map((o) => (ids.has(o.id) ? { ...o, position: [o.position[0] + (ox - cx), o.position[1] + (oy - cy), o.position[2]] as Vec3 } : o)),
  });
}

interface PlacedRect {
  id: string;
  x: number;
  y: number;
  w: number;
  d: number;
}

/**
 * Strict collision-free bottom-left skyline packer bounded by `maxW × maxD`.
 * Returns items that strictly fit without overlapping (guaranteed AABB separation >= `spacing`)
 * plus any overflow items that didn't fit on this plate.
 */
function skylinePackBounded(
  items: Array<{ id: string; w: number; d: number }>,
  maxW: number,
  maxD: number,
  spacing: number,
): { placed: PlacedRect[]; overflow: Array<{ id: string; w: number; d: number }> } {
  const W = maxW + spacing;
  const D = maxD + spacing;
  let sky: Array<{ x: number; y: number; w: number }> = [{ x: 0, y: 0, w: W }];
  const placed: PlacedRect[] = [];
  const overflow: Array<{ id: string; w: number; d: number }> = [];

  for (const it of items) {
    const pw = it.w + spacing;
    const pd = it.d + spacing;
    let best: { x: number; y: number } | null = null;
    for (let i = 0; i < sky.length; i++) {
      const x = sky[i]!.x;
      if (x + pw > W + 1e-6 && !(placed.length === 0 && i === 0 && pw > W)) continue;
      let y = 0;
      for (const s of sky) {
        if (s.x < x + pw - 1e-6 && s.x + s.w > x + 1e-6) y = Math.max(y, s.y);
      }
      if (y + pd > D + 1e-6 && placed.length > 0) continue;
      if (!best || y < best.y - 1e-6 || (Math.abs(y - best.y) <= 1e-6 && x < best.x)) {
        best = { x, y };
      }
    }
    if (!best) {
      overflow.push(it);
      continue;
    }
    const { x, y } = best;
    placed.push({ id: it.id, x, y, w: it.w, d: it.d });
    // Raise skyline over [x, x + pw]
    const next: typeof sky = [];
    for (const s of sky) {
      const a = s.x;
      const b = s.x + s.w;
      if (b <= x + 1e-6 || a >= x + pw - 1e-6) {
        next.push(s);
        continue;
      }
      if (a < x - 1e-6) next.push({ x: a, y: s.y, w: x - a });
      if (b > x + pw + 1e-6) next.push({ x: x + pw, y: s.y, w: b - (x + pw) });
    }
    next.push({ x, y: y + pd, w: pw });
    next.sort((p, q) => p.x - q.x);
    sky = [];
    for (const s of next) {
      const last = sky[sky.length - 1];
      if (last && Math.abs(last.y - s.y) < 1e-6 && Math.abs(last.x + last.w - s.x) < 1e-6) last.w += s.w;
      else sky.push({ ...s });
    }
  }
  return { placed, overflow };
}

/**
 * Collision-free skyline arrangement of the objects on `plateIdx`.
 * - Guarantees zero XY bounding-box overlap (>= `spacing` mm apart).
 * - Respects W50 IDEX duplication/mirror usable X width.
 * - If parts overflow `plateIdx`, automatically spills them cleanly onto Plate 02, 03…
 */
export function arrangeSinglePlate(
  plateIdx: number,
  plates: BuildPlate[],
  printer: PrinterPreset,
  spacing = 6,
  ensurePlate?: (idx: number) => void,
): { arranged: number; platesUsed: number } {
  const s = useSceneStore.getState();
  const onThis = objectsOnPlate(s.objects, plateIdx, plates, printer).filter(
    (o) => o.role !== 'negative' && (o.slice?.role ?? 'normal') === 'normal',
  );
  if (!onThis.length) return { arranged: 0, platesUsed: 0 };

  const { maxW, maxD } = usableBedDims(printer, 10);
  let remaining = onThis
    .map((o) => {
      const b = worldBox(o);
      return { id: o.id, w: b.max.x - b.min.x, d: b.max.y - b.min.y };
    })
    .sort((a, b) => Math.max(b.w, b.d) - Math.max(a.w, a.d) || b.w * b.d - a.w * a.d);

  const moves = new Map<string, [number, number]>();
  let curPlate = plateIdx;
  let platesUsed = 0;

  while (remaining.length > 0 && platesUsed < 24) {
    if (curPlate > plateIdx && ensurePlate) ensurePlate(curPlate);
    const { placed, overflow } = skylinePackBounded(remaining, maxW, maxD, spacing);
    if (!placed.length) break;

    const [ox, oy] = plateOrigin(curPlate, printer);
    const usedW = Math.max(...placed.map((r) => r.x + r.w));
    const usedD = Math.max(...placed.map((r) => r.y + r.d));
    const startX = ox - usedW / 2;
    const startY = oy - usedD / 2;

    for (const r of placed) {
      moves.set(r.id, [startX + r.x + r.w / 2, startY + r.y + r.d / 2]);
    }
    platesUsed++;
    remaining = overflow;
    curPlate++;
  }

  s.apply(`Arrange Plate ${plateIdx + 1}`, {
    objects: s.objects.map((o) => {
      const target = moves.get(o.id);
      if (!target) return o;
      const b = worldBox(o);
      const curCx = (b.min.x + b.max.x) / 2;
      const curCy = (b.min.y + b.max.y) / 2;
      const moved: SceneObject = {
        ...o,
        position: [o.position[0] + (target[0] - curCx), o.position[1] + (target[1] - curCy), o.position[2]] as Vec3,
      };
      return droppedToGrid(moved);
    }),
  });

  return { arranged: moves.size, platesUsed };
}

export interface FillCapacity {
  cols: number;
  rows: number;
  maxPerPlate: number;
  rotate90: boolean;
  w: number;
  d: number;
  idexLimit: number | null;
}

/** Computes the exact collision-free copy capacity of `target` on a single build plate. */
export function estimateFillCapacity(
  target: SceneObject,
  printer: PrinterPreset,
  spacing = 6,
  allowRotate = true,
): FillCapacity {
  const b = worldBox(target);
  const w0 = Math.max(0.5, b.max.x - b.min.x);
  const d0 = Math.max(0.5, b.max.y - b.min.y);
  const { maxW, maxD, idexLimit } = usableBedDims(printer, 10);

  const cols0 = Math.max(0, Math.floor((maxW + spacing) / (w0 + spacing)));
  const rows0 = Math.max(0, Math.floor((maxD + spacing) / (d0 + spacing)));
  const cap0 = cols0 * rows0;

  if (allowRotate) {
    const cols1 = Math.max(0, Math.floor((maxW + spacing) / (d0 + spacing)));
    const rows1 = Math.max(0, Math.floor((maxD + spacing) / (w0 + spacing)));
    const cap1 = cols1 * rows1;
    if (cap1 > cap0) {
      return { cols: cols1, rows: rows1, maxPerPlate: cap1, rotate90: true, w: d0, d: w0, idexLimit };
    }
  }
  return { cols: cols0, rows: rows0, maxPerPlate: cap0, rotate90: false, w: w0, d: d0, idexLimit };
}

/**
 * Fills the active build plate with collision-free copies of `target` — either `max`
 * (full bed) or an exact total `count` (optionally spilling extra copies onto Plate 02, 03…).
 */
export function fillPlateWithCopies(
  target: SceneObject,
  plateIdx: number,
  printer: PrinterPreset,
  opts: {
    count: number | 'max';
    spacing: number;
    allowRotate: boolean;
    autoPlates: boolean;
    ensurePlate?: (idx: number) => void;
  },
): { total: number; added: number; platesUsed: number } {
  const cap = estimateFillCapacity(target, printer, opts.spacing, opts.allowRotate);
  if (cap.maxPerPlate <= 0) return { total: 1, added: 0, platesUsed: 1 };

  const desiredTotal =
    opts.count === 'max'
      ? cap.maxPerPlate
      : Math.max(1, Math.min(opts.autoPlates ? cap.maxPerPlate * 12 : cap.maxPerPlate, Math.round(opts.count)));

  const s = useSceneStore.getState();
  const baseRotZ = target.rotation[2] + (cap.rotate90 ? Math.PI / 2 : 0);
  const rotatedTemplate: SceneObject = cap.rotate90
    ? { ...target, rotation: [target.rotation[0], target.rotation[1], baseRotZ] as Vec3 }
    : target;
  const tb = worldBox(rotatedTemplate);
  const tCx = (tb.min.x + tb.max.x) / 2;
  const tCy = (tb.min.y + tb.max.y) / 2;

  const baseName = target.name.replace(/\s*\(\d+\)$/, '');
  const updatedTargetPos = (destX: number, destY: number, base: SceneObject): SceneObject =>
    droppedToGrid({
      ...base,
      position: [base.position[0] + (destX - tCx), base.position[1] + (destY - tCy), base.position[2]] as Vec3,
    });

  const newClones: SceneObject[] = [];
  let placedTarget: SceneObject | null = null;
  let remaining = desiredTotal;
  let curPlate = plateIdx;
  let copyIdx = 1;
  let platesUsed = 0;

  while (remaining > 0 && platesUsed < 12) {
    if (curPlate > plateIdx && opts.ensurePlate) opts.ensurePlate(curPlate);
    const nHere = Math.min(remaining, cap.maxPerPlate);
    const rowsHere = Math.ceil(nHere / cap.cols);
    const colsHere = Math.min(nHere, cap.cols);
    const gridW = colsHere * cap.w + (colsHere - 1) * opts.spacing;
    const gridD = rowsHere * cap.d + (rowsHere - 1) * opts.spacing;
    const [ox, oy] = plateOrigin(curPlate, printer);
    const startX = ox - gridW / 2 + cap.w / 2;
    const startY = oy - gridD / 2 + cap.d / 2;

    for (let i = 0; i < nHere; i++) {
      const col = i % cap.cols;
      const row = Math.floor(i / cap.cols);
      const destX = startX + col * (cap.w + opts.spacing);
      const destY = startY + row * (cap.d + opts.spacing);
      if (copyIdx === 1) {
        placedTarget = updatedTargetPos(destX, destY, rotatedTemplate);
      } else {
        const clone: SceneObject = updatedTargetPos(destX, destY, {
          ...rotatedTemplate,
          id: newId(),
          name: `${baseName} (${copyIdx})`,
          geometry: rotatedTemplate.geometry.clone(),
          faceColors: new Uint16Array(rotatedTemplate.faceColors),
          source: { kind: 'duplicate' },
          slice: rotatedTemplate.slice
            ? {
                ...rotatedTemplate.slice,
                settings: rotatedTemplate.slice.settings ? { ...rotatedTemplate.slice.settings } : undefined,
                paint: rotatedTemplate.slice.paint ? new Uint8Array(rotatedTemplate.slice.paint) : undefined,
              }
            : undefined,
        });
        newClones.push(clone);
      }
      copyIdx++;
    }

    remaining -= nHere;
    curPlate++;
    platesUsed++;
  }

  s.apply(`Fill Bed (${desiredTotal} copies)`, {
    objects: [
      ...s.objects.map((o) => (o.id === target.id && placedTarget ? placedTarget : o)),
      ...newClones,
    ],
  });

  return { total: desiredTotal, added: newClones.length, platesUsed };
}
