// Plate (Prepare view) commands that Bambu Studio has and MeshStudio's slicer lacked.
// Sources (bambulab/BambuStudio master, 2026-12-04):
//  - undo / redo, copy / paste / cut, arrows, Esc, Delete all: KBShortcutsDialog.cpp, Selection::paste_objects_from_clipboard
//  - align / distribute: Gizmos/GLGizmoAlignment.cpp
//  - scale to print volume: Selection::scale_to_fit_print_volume
//  - merge: GUI_Factories "Assemble the selected objects to an object with single part"
//  - replace with STL: Plater::priv::replace_volume_with_stl
import { Box3, Vector3 } from 'three';
import { worldBox, worldPositions } from '../scene/geometry';
import { createObject } from '../scene/create';
import type { SceneObject, Vec3 } from '../scene/types';
import { droppedToGrid, newId, useSceneStore } from '../store/useSceneStore';
import { useAppStore } from '../store/useAppStore';
import { useSlicerStore } from './store';
import { plateOrigin } from './plates';

const scene = () => useSceneStore.getState();
const slicer = () => useSlicerStore.getState();
const say = (msg: string) => useAppStore.getState().setReady(msg);

/** Ids the plate commands act on: the scene selection, or the slicer's single selected object. */
export function selectedIds(): string[] {
  const s = scene();
  const ids = s.selectedIds.filter((id) => s.objects.some((o) => o.id === id));
  if (ids.length) return ids;
  const one = slicer().selected;
  return one && s.objects.some((o) => o.id === one) ? [one] : [];
}
const selectedObjects = () => {
  const ids = new Set(selectedIds());
  return scene().objects.filter((o) => ids.has(o.id));
};

/** Keeps the slicer's "selected" pointing at an object that still exists after undo / redo / delete. */
export function syncSlicerSelection() {
  const s = scene();
  const sel = slicer().selected;
  if (sel && s.objects.some((o) => o.id === sel)) return;
  const next = s.selectedIds.find((id) => s.objects.some((o) => o.id === id)) ?? null;
  slicer().set({ selected: next, ...(next ? {} : { tool: 'select' as const }) });
}

export function undo() {
  if (!scene().past.length) return;
  scene().undo();
  syncSlicerSelection();
}
export function redo() {
  if (!scene().future.length) return;
  scene().redo();
  syncSlicerSelection();
}

/** A deep copy of an object record (new id, own geometry and per-triangle arrays). */
export function copyRecord(o: SceneObject, patch: Partial<SceneObject> = {}): SceneObject {
  return {
    ...o,
    id: newId(),
    geometry: o.geometry.clone(),
    faceColors: o.faceColors.slice(),
    position: [...o.position] as Vec3,
    rotation: [...o.rotation] as Vec3,
    scale: [...o.scale] as Vec3,
    linkId: undefined,
    slice: o.slice
      ? {
          ...o.slice,
          settings: o.slice.settings ? { ...o.slice.settings } : undefined,
          paint: o.slice.paint ? o.slice.paint.slice() : undefined,
          paintMods: o.slice.paintMods ? o.slice.paintMods.map((m) => ({ ...m, settings: { ...m.settings } })) : undefined,
          ears: o.slice.ears ? o.slice.ears.map((e) => ({ ...e, p: [...e.p] as Vec3 })) : undefined,
        }
      : undefined,
    ...patch,
  };
}

// ---------- Clipboard (Ctrl+C / Ctrl+V / Ctrl+X) ----------
let clipboard: SceneObject[] = [];
export const clipboardCount = () => clipboard.length;

export function copySelection(): number {
  const objs = selectedObjects();
  if (!objs.length) return 0;
  clipboard = objs.map((o) => copyRecord(o, { id: o.id }));
  say(`Copied ${objs.length} object${objs.length === 1 ? '' : 's'}.`);
  return objs.length;
}

export function cutSelection(): number {
  const n = copySelection();
  if (!n) return 0;
  scene().replaceObjects(n > 1 ? `Cut ${n} objects` : 'Cut', clipboard.map((o) => o.id), []);
  slicer().set({ selected: null, tool: 'select' });
  return n;
}

/** XY rectangles of the other objects, for finding an empty spot. */
function footprints(except: Set<string> = new Set()) {
  return scene().objects.filter((o) => o.visible && !except.has(o.id)).map((o) => worldBox(o));
}
const overlaps = (a: Box3, b: Box3, gap: number) =>
  a.min.x < b.max.x + gap && a.max.x > b.min.x - gap && a.min.y < b.max.y + gap && a.max.y > b.min.y - gap;

/**
 * Bambu's get_nearest_empty_cell: the free spot closest to `start` for a footprint of `size`
 * (searched on a grid of the footprint's own size, rings outward from the start).
 */
export function nearestEmptyCell(start: Vector3, size: Vector3, taken: Box3[]): Vector3 {
  const stepX = size.x + 1, stepY = size.y + 1;
  const fits = (c: Vector3) => {
    const b = new Box3(new Vector3(c.x - size.x / 2, c.y - size.y / 2, 0), new Vector3(c.x + size.x / 2, c.y + size.y / 2, 1));
    return !taken.some((t) => overlaps(b, t, 0.5));
  };
  for (let ring = 0; ring < 40; ring++) {
    const cands: Vector3[] = [];
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
      if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
      cands.push(new Vector3(start.x + i * stepX, start.y + j * stepY, 0));
    }
    cands.sort((a, b) => a.distanceToSquared(start) - b.distanceToSquared(start));
    const hit = cands.find(fits);
    if (hit) return hit;
  }
  return start.clone().add(new Vector3(stepX, 0, 0));
}

export function pasteClipboard(): number {
  if (!clipboard.length) return 0;
  const st = slicer();
  const printer = st.printer();
  const [px, py] = plateOrigin(st.activePlate, printer);
  const plate = new Box3(new Vector3(px - printer.bed[0] / 2, py - printer.bed[1] / 2, -1e9), new Vector3(px + printer.bed[0] / 2, py + printer.bed[1] / 2, 1e9));
  const boxes = clipboard.map((o) => worldBox(o));
  const all = boxes.reduce((a, b) => a.union(b), new Box3());
  const taken = footprints();
  const copies: SceneObject[] = [];
  const startOf = (b: Box3) => (plate.intersectsBox(b) ? b.getCenter(new Vector3()) : new Vector3(px, py, 0));
  if (clipboard.length > 1) {
    // Several objects move as a whole (Bambu shifts the group by its shorter side, then to the nearest empty cell).
    const size = all.getSize(new Vector3());
    const shift = size.x < size.y ? new Vector3(size.x, 0, 0) : new Vector3(0, size.y, 0);
    const start = startOf(all).add(shift);
    const cell = nearestEmptyCell(start, size.clone().addScalar(1), taken);
    const d = cell.sub(all.getCenter(new Vector3()));
    for (const o of clipboard) copies.push(copyRecord(o, { name: `${o.name} copy`, position: [o.position[0] + d.x, o.position[1] + d.y, o.position[2]] }));
  } else {
    const o = clipboard[0]!, b = boxes[0]!;
    const size = b.getSize(new Vector3());
    const cell = nearestEmptyCell(startOf(b), size.clone().addScalar(1), taken);
    const c = b.getCenter(new Vector3());
    copies.push(copyRecord(o, { name: `${o.name} copy`, position: [o.position[0] + cell.x - c.x, o.position[1] + cell.y - c.y, o.position[2]] }));
  }
  scene().addObjects(copies.length > 1 ? `Paste ${copies.length} objects` : 'Paste', copies, true);
  slicer().set({ selected: copies[0]!.id });
  say(`Pasted ${copies.length} object${copies.length === 1 ? '' : 's'}.`);
  return copies.length;
}

// ---------- Arrow keys: move selection 10 mm (Shift: 1 mm) ----------
export function nudgeSelection(dx: number, dy: number) {
  const ids = new Set(selectedIds());
  if (!ids.size) return;
  const s = scene();
  s.apply('Move', { objects: s.objects.map((o) => (ids.has(o.id) ? { ...o, position: [o.position[0] + dx, o.position[1] + dy, o.position[2]] as Vec3 } : o)) });
}

// ---------- Esc / Delete all ----------
export function deselectAll() {
  scene().clearSelection();
  slicer().set({ selected: null, tool: 'select' });
}
export function deleteAll() {
  const ids = scene().objects.map((o) => o.id);
  if (!ids.length) return;
  scene().replaceObjects('Delete All', ids, []);
  slicer().set({ selected: null, tool: 'select' });
}

// ---------- Align / distribute (GLGizmoAlignment, whole objects) ----------
export type AlignType = 'x_min' | 'x_center' | 'x_max' | 'y_min' | 'y_center' | 'y_max';
const LABEL: Record<AlignType, string> = { x_min: 'Align X Min', x_center: 'Align Objects Center X', x_max: 'Align X Max', y_min: 'Align Y Min', y_center: 'Align Objects Center Y', y_max: 'Align Y Max' };

/** Bambu: needs 2+ objects to align, 3+ to distribute. */
export const canAlign = () => selectedIds().length >= 2;
export const canDistribute = () => selectedIds().length >= 3;

export function alignObjects(type: AlignType) {
  const objs = selectedObjects();
  if (objs.length < 2) return;
  const axis = type[0] === 'x' ? 'x' : 'y';
  const boxes = new Map(objs.map((o) => [o.id, worldBox(o)]));
  const all = objs.reduce((a, o) => a.union(boxes.get(o.id)!.clone()), new Box3());
  const coord = (b: Box3) => (type.endsWith('min') ? b.min[axis] : type.endsWith('max') ? b.max[axis] : b.getCenter(new Vector3())[axis]);
  // Min / max: the extreme of the selected objects; centre: the selection box's centre.
  const target = type.endsWith('min') ? Math.min(...objs.map((o) => coord(boxes.get(o.id)!))) : type.endsWith('max') ? Math.max(...objs.map((o) => coord(boxes.get(o.id)!))) : all.getCenter(new Vector3())[axis];
  const moved = new Map(objs.map((o) => {
    const d = target - coord(boxes.get(o.id)!);
    const p = [...o.position] as Vec3;
    p[axis === 'x' ? 0 : 1] += d;
    return [o.id, p] as const;
  }));
  const s = scene();
  s.apply(LABEL[type], { objects: s.objects.map((o) => (moved.has(o.id) ? { ...o, position: moved.get(o.id)! } : o)) });
}

export function distributeObjects(axis: 'x' | 'y') {
  const objs = selectedObjects();
  if (objs.length < 3) return;
  const centre = (o: SceneObject) => worldBox(o).getCenter(new Vector3())[axis];
  const sorted = [...objs].sort((a, b) => centre(a) - centre(b));
  const lo = centre(sorted[0]!), hi = centre(sorted[sorted.length - 1]!);
  const step = (hi - lo) / (sorted.length - 1);
  const moved = new Map<string, Vec3>();
  for (let i = 1; i < sorted.length - 1; i++) {
    const o = sorted[i]!;
    const d = lo + i * step - centre(o);
    if (Math.abs(d) < 1e-6) continue;
    const p = [...o.position] as Vec3;
    p[axis === 'x' ? 0 : 1] += d;
    moved.set(o.id, p);
  }
  const s = scene();
  s.apply(axis === 'x' ? 'Distribute X' : 'Distribute Y', { objects: s.objects.map((o) => (moved.has(o.id) ? { ...o, position: moved.get(o.id)! } : o)) });
}

// ---------- Scale to print volume ----------
export function scaleToPrintVolume() {
  const objs = selectedObjects();
  if (!objs.length) return;
  const st = slicer();
  const printer = st.printer();
  const [px, py] = plateOrigin(st.activePlate, printer);
  const box = objs.reduce((a, o) => a.union(worldBox(o)), new Box3());
  const size = box.getSize(new Vector3());
  // Bambu pads x / y by 0.02 mm and fits the smallest ratio; round beds fit the circle.
  const round = printer.shape === 'elliptic';
  let s: number;
  if (round) {
    const c = box.getCenter(new Vector3());
    let r = 0;
    for (const o of objs) {
      const p = worldPositions(o);
      for (let i = 0; i < p.length; i += 3) r = Math.max(r, Math.hypot(p[i]! - c.x, p[i + 1]! - c.y));
    }
    s = Math.min(printer.bed[0] / 2 / (r + 0.01), printer.height / size.z);
  } else {
    s = Math.min(printer.bed[0] / (size.x + 0.02), printer.bed[1] / (size.y + 0.02), printer.height / size.z);
  }
  if (!(s > 0) || Math.abs(s - 1) < 1e-9) return;
  const centre = box.getCenter(new Vector3());
  const ids = new Set(objs.map((o) => o.id));
  const s0 = scene();
  const next = s0.objects.map((o) => {
    if (!ids.has(o.id)) return o;
    // Scale about the selection's centre, then centre it on the plate and put it down.
    const p: Vec3 = [centre.x + (o.position[0] - centre.x) * s, centre.y + (o.position[1] - centre.y) * s, centre.z + (o.position[2] - centre.z) * s];
    return { ...o, position: p, scale: o.scale.map((v) => v * s) as Vec3 };
  });
  const scaledBox = next.filter((o) => ids.has(o.id)).reduce((a, o) => a.union(worldBox(o)), new Box3());
  const c2 = scaledBox.getCenter(new Vector3());
  const dx = px - c2.x, dy = py - c2.y, dz = -scaledBox.min.z;
  s0.apply('Scale To Fit', { objects: next.map((o) => (ids.has(o.id) ? { ...o, position: [o.position[0] + dx, o.position[1] + dy, o.position[2] + dz] as Vec3 } : o)) });
  say(`Scaled to ${(s * 100).toFixed(1)} % to fit the print volume.`);
}

// ---------- Merge (Bambu "Assemble … to an object with single part") ----------
export function mergeSelected(): SceneObject | null {
  const objs = selectedObjects().filter((o) => o.role !== 'negative' && (!o.slice?.role || o.slice.role === 'normal'));
  if (objs.length < 2) return null;
  const parts = objs.map((o) => worldPositions(o));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const positions = new Float32Array(total);
  const faceColors = new Uint16Array(total / 9);
  const anyPaint = objs.some((o) => o.slice?.paint?.some((v) => v > 0));
  const paint = anyPaint ? new Uint8Array(total / 9) : undefined;
  let off = 0, tri = 0;
  objs.forEach((o, i) => {
    positions.set(parts[i]!, off);
    faceColors.set(o.faceColors, tri);
    if (paint && o.slice?.paint && o.slice.paint.length === o.faceColors.length) paint.set(o.slice.paint, tri);
    off += parts[i]!.length;
    tri += o.faceColors.length;
  });
  const first = objs[0]!;
  const merged = createObject('Assembly', positions, faceColors, { kind: 'boolean' }, 'keep');
  merged.slice = first.slice ? { ...first.slice, paint, ears: undefined } : paint ? { paint } : undefined;
  scene().replaceObjects(`Assemble ${objs.length} objects`, objs.map((o) => o.id), [merged]);
  scene().select([merged.id]);
  slicer().set({ selected: merged.id });
  return merged;
}

// ---------- Replace with STL ----------
export async function replaceWithFile(target: SceneObject, file: File): Promise<string | null> {
  const { loadFilesAsObjects } = await import('../loaders/openFiles');
  const { objects: loaded, errors } = await loadFilesAsObjects([file], scene().objects);
  if (errors.length) return errors.join(' ');
  if (loaded.length !== 1) return loaded.length ? 'Unable to replace with more than one volume' : `Could not read ${file.name}.`;
  const n = loaded[0]!;
  // Keep the old transform, settings and type; the new mesh is centred like every MeshStudio mesh.
  const sameTris = n.faceColors.length === target.faceColors.length;
  const replaced: SceneObject = droppedToGrid({
    ...target,
    geometry: n.geometry,
    faceColors: n.faceColors,
    source: n.source,
    linkId: undefined,
    slice: target.slice ? { ...target.slice, paint: sameTris ? target.slice.paint : undefined, paintMods: sameTris ? target.slice.paintMods : undefined } : undefined,
  });
  scene().apply(`Replace with ${file.name}`, { objects: scene().objects.map((o) => (o.id === target.id ? replaced : o)) });
  return null;
}

export function pickAndReplace(target: SceneObject) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.stl,.obj,.3mf,.step,.stp,.glb,.gltf,.amf,.ply';
  input.onchange = () => {
    const f = input.files?.[0];
    if (!f) return;
    void replaceWithFile(target, f).then((err) => useAppStore.getState().setReady(err ?? `Replaced ${target.name} with ${f.name}.`));
  };
  input.click();
}
