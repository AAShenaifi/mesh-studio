// Print Check: runs the shared geometry kernel's "analyze" and "orient" ops on a Studio object's
// evaluated world-space mesh, and turns the raw numbers into printability issues. This reuses the
// same analysis the Export dialog uses (src/features/analysis) and the auto-orient op used by the
// slicer — it does not re-implement any of it. The two one-click fixes reuse the Studio mesh ops
// (recalcNormals, mergeByDistance), the same functions the edit-mode menu calls.
import type { Analysis } from '../geometry/meshOps';
import { kernel } from '../geometry/kernel';
import { evaluatedMesh } from './eval';
import { evaluatedWorld } from './depsgraph';
import { objectMatrix, useStudio, withObject } from './store';
import { nFaces, nVerts, toSoup, type Poly } from './mesh/poly';
import { mergeByDistance, recalcNormals } from './mesh/ops';
import { polyThickness } from './printThickness';
import { overhangFaces } from './printOverhang';
import { partCounts, removeParts, separateParts, type RemoveMode } from './printParts';
import { orientTransform } from './printOrient';
import { emptySel } from './mesh/select';
import type { ThicknessResult } from '../features/analysis/wallThickness';
import type { StudioObject } from './types';

/** Wall thickness runs on the main thread (BVH raycast per triangle); cap it like the Export dialog. */
const THICKNESS_CAP = 2_000_000;

export type PrintLevel = 'ok' | 'warn' | 'fail';

export interface PrintIssue {
  id: string;
  level: PrintLevel;
  label: string;
  detail: string;
}

export interface OrientResult {
  up: [number, number, number];
  overhang: number;
  bottom: number;
  currentOverhang: number | null;
}

export interface PrintCheck {
  analysis: Analysis;
  orient: OrientResult;
  size: [number, number, number];
  /** null when the mesh is too large for the on-demand wall-thickness pass. */
  thickness: ThicknessResult | null;
  /** World-space soup (9 floats/tri) of the thin triangles, for the viewport overlay; null when not checked. */
  thinPositions: Float32Array | null;
  /** World-space soup (9 floats/tri) of the faces that would need support; null when not checked. */
  overhangPositions: Float32Array | null;
  /** Number of faces that would need support at the overhang angle; null when not checked. */
  overhangCount: number | null;
  /** World-space soup (9 floats/tri) of the disconnected islands (not the main body); null when not checked. */
  partsPositions: Float32Array | null;
  /** Islands of the object's own mesh (what the part fixes act on), or null over the size cap. */
  baseParts: { separate: number; floating: number } | null;
  wallLimit: number;
  issues: PrintIssue[];
}

/** A down-facing component sitting above the model's floor is probably a floating island. */
function floatingParts(a: Analysis): number {
  if (a.components < 2) return 0;
  const floor = a.bboxMin[2];
  const span = Math.max(1e-4, a.bboxMax[2] - a.bboxMin[2]);
  return a.componentMinZ.filter((z) => z - floor > span * 0.02).length;
}

/** Issues, worst first. Reuses only the kernel's reported fields; nothing here re-derives geometry. */
export function printIssues(a: Analysis, o: OrientResult, overhangAngle: number, thickness: ThicknessResult | null, wallLimit: number): PrintIssue[] {
  const out: PrintIssue[] = [];
  const holes = a.boundaryEdges;
  const nm = a.nonManifoldEdges;

  if (a.watertight) {
    out.push({ id: 'watertight', level: 'ok', label: 'Watertight', detail: 'Closed, manifold surface — ready to slice.' });
  } else {
    out.push({
      id: 'watertight', level: 'fail', label: 'Not watertight',
      detail: holes > 0 ? `${holes} open edge${holes === 1 ? '' : 's'} (holes in the surface).` : 'The surface is not a closed solid.',
    });
  }
  if (nm > 0) out.push({ id: 'nonmanifold', level: 'fail', label: 'Non-manifold edges', detail: `${nm} edge${nm === 1 ? '' : 's'} shared by more than two faces — slicers can misread these.` });
  if (a.degenerate > 0) out.push({ id: 'degenerate', level: 'warn', label: 'Degenerate faces', detail: `${a.degenerate} zero-area face${a.degenerate === 1 ? '' : 's'}. Merge by distance usually clears them.` });

  const floating = floatingParts(a);
  if (floating > 0) out.push({ id: 'floating', level: 'warn', label: 'Floating parts', detail: `${floating} part${floating === 1 ? '' : 's'} sit above the base with nothing under them.` });
  else if (a.components > 1) out.push({ id: 'parts', level: 'ok', label: `${a.components} separate parts`, detail: 'All rest on the base plane.' });

  const cavities = a.componentVolume.filter((v) => v < 0).length;
  if (cavities > 0) out.push({ id: 'cavities', level: 'warn', label: 'Internal cavities', detail: `${cavities} sealed hollow${cavities === 1 ? '' : 's'} inside — trapped resin or unvented air can be a problem.` });

  const cur = o.currentOverhang;
  if (cur != null && cur > 1e-6) {
    const better = o.overhang < cur * 0.9;
    out.push({
      id: 'overhang', level: 'warn', label: `Overhangs past ${overhangAngle}°`,
      detail: better
        ? `Down-facing area needs support. A better orientation (up = ${o.up.map((n) => n.toFixed(2)).join(', ')}) roughly halves it.`
        : 'Down-facing area needs support in any orientation.',
    });
  } else if (cur != null) {
    out.push({ id: 'overhang', level: 'ok', label: `No overhang past ${overhangAngle}°`, detail: 'Prints without support at this angle.' });
  }

  if (thickness && thickness.thin.length > 0) {
    out.push({ id: 'thickness', level: 'warn', label: `Thin walls under ${wallLimit} mm`, detail: `Thinnest wall ${thickness.min.toFixed(2)} mm · ${thickness.thin.length.toLocaleString()} thin triangle${thickness.thin.length === 1 ? '' : 's'} (${(thickness.thinArea / 100).toFixed(2)} cm²).` });
  } else if (thickness && Number.isFinite(thickness.min)) {
    out.push({ id: 'thickness', level: 'ok', label: `Walls at least ${wallLimit} mm`, detail: `Thinnest wall ${thickness.min.toFixed(2)} mm.` });
  }
  return out;
}

/** Evaluate the object (modifiers applied) to a world-space soup and run the kernel analysis. */
export async function printCheck(o: StudioObject, overhangAngle: number, wallLimit: number): Promise<PrintCheck> {
  const doc = useStudio.getState().doc;
  const poly = await evaluatedMesh(o, doc);
  const world = evaluatedWorld(doc, o.id) ?? objectMatrix(o);
  const positions = toSoup(poly, world.elements);
  const tris = positions.length / 9;
  // The kernel transfers (detaches) the positions buffer, so each op needs its own copy.
  const orientPositions = positions.slice();
  const analysis = await kernel<Analysis>('analyze', { mesh: { positions, faceColors: new Uint16Array(tris) } });
  const orient = await kernel<OrientResult>('orient', { mesh: { positions: orientPositions, faceColors: new Uint16Array(tris) }, overhangAngle });
  const thickness = analysis.triangles <= THICKNESS_CAP ? polyThickness(poly, world.elements, wallLimit) : null;
  const overhang = analysis.triangles <= THICKNESS_CAP ? overhangFaces(poly, world.elements, overhangAngle) : null;
  const parts = analysis.triangles <= THICKNESS_CAP ? separateParts(poly, world.elements) : null;
  const baseParts = analysis.triangles <= THICKNESS_CAP ? partCounts(o.mesh, world.elements) : null;
  const size: [number, number, number] = [
    analysis.bboxMax[0] - analysis.bboxMin[0],
    analysis.bboxMax[1] - analysis.bboxMin[1],
    analysis.bboxMax[2] - analysis.bboxMin[2],
  ];
  return {
    analysis, orient, size, thickness,
    thinPositions: thickness?.thinPositions ?? null,
    overhangPositions: overhang?.positions ?? null,
    overhangCount: overhang?.count ?? null,
    partsPositions: parts?.positions ?? null,
    baseParts,
    wallLimit,
    issues: printIssues(analysis, orient, overhangAngle, thickness, wallLimit),
  };
}

/** Worst level across issues, for the tab/summary dot. */
export function worstLevel(issues: PrintIssue[]): PrintLevel {
  return issues.some((i) => i.level === 'fail') ? 'fail' : issues.some((i) => i.level === 'warn') ? 'warn' : 'ok';
}

function allFaces(m: Poly): Set<number> {
  const s = new Set<number>();
  for (let i = 0; i < nFaces(m); i++) s.add(i);
  return s;
}

/** Recalculate normals outward over the whole mesh and commit (undoable). */
export function fixNormals(o: StudioObject): void {
  const s = useStudio.getState();
  const r = recalcNormals(o.mesh, allFaces(o.mesh), false);
  s.commit('Recalculate normals', { doc: withObject(s.doc, o.id, { mesh: r.mesh }) });
}

/** Merge vertices closer than `dist` over the whole mesh and commit. Returns how many were removed. */
export function fixMerge(o: StudioObject, dist = 0.001): number {
  const s = useStudio.getState();
  const before = nVerts(o.mesh);
  const r = mergeByDistance(o.mesh, null, dist);
  s.commit('Merge by distance', { doc: withObject(s.doc, o.id, { mesh: r.mesh }) });
  return r.removed ?? before - nVerts(r.mesh);
}

/**
 * Removes whole islands from the object's own mesh: 'others' keeps only the largest part, 'floating'
 * drops parts that sit above the model's floor. One undo step; vertex groups, shape keys and face
 * sets follow the new indices. Returns the number of parts removed (0 when there was nothing to do).
 */
export function fixRemoveParts(id: string, mode: RemoveMode): number {
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === id);
  if (!o) return 0;
  const world = evaluatedWorld(s.doc, o.id) ?? objectMatrix(o);
  const r = removeParts({ mesh: o.mesh, groups: o.groups, shapeKeys: o.shapeKeys, faceSets: o.faceSets }, world.elements, mode);
  if (!r) return 0;
  s.commit(mode === 'others' ? 'Keep largest part' : 'Remove floating parts', { doc: withObject(s.doc, o.id, r.patch), sel: emptySel() });
  return r.removed;
}

/** Why "Apply best orientation" can't change this object's transform, or null when it can. */
export function orientBlocked(o: StudioObject): string | null {
  if (o.parent) return 'This object follows an armature. Orient the armature instead.';
  if (o.constraints?.some((c) => c.enabled)) return 'Constraints drive this object\'s transform. Turn them off to orient it.';
  const driven = (ch: string) => ch.startsWith('position.') || ch.startsWith('rotation.');
  if (Object.entries(o.anim ?? {}).some(([ch, k]) => driven(ch) && k.length) || o.nla?.tracks.some((t) => t.strips.length)) {
    return 'Keyframes drive this object\'s transform, so a new orientation would be overwritten.';
  }
  if (o.drivers?.some((d) => d.enabled && driven(d.channel))) return 'Drivers control this object\'s transform.';
  return null;
}

export type OrientOutcome = { applied: true; turn: number; drop: number } | { applied: false; reason: string };

/**
 * Turns the object into the kernel's best print orientation (the same auto-orient op the check
 * runs) and sets it on the plate. Changes only position and rotation, as one undo step.
 */
export async function fixOrient(id: string, overhangAngle: number): Promise<OrientOutcome> {
  const s0 = useStudio.getState();
  const o0 = s0.doc.objects.find((x) => x.id === id);
  if (!o0) return { applied: false, reason: 'The object is gone.' };
  const blocked = orientBlocked(o0);
  if (blocked) return { applied: false, reason: blocked };
  const poly = await evaluatedMesh(o0, s0.doc);
  const world = evaluatedWorld(s0.doc, o0.id) ?? objectMatrix(o0);
  const soup = toSoup(poly, world.elements);
  if (!soup.length) return { applied: false, reason: 'The object has no faces.' };
  const orient = await kernel<OrientResult>('orient', { mesh: { positions: soup.slice(), faceColors: new Uint16Array(soup.length / 9) }, overhangAngle });
  // The document may have changed while the kernel ran: only apply to the transform it was computed for.
  const s = useStudio.getState();
  const o = s.doc.objects.find((x) => x.id === id);
  if (!o || o.position.some((v, i) => v !== o0.position[i]) || o.rotation.some((v, i) => v !== o0.rotation[i]) || o.mesh !== o0.mesh) {
    return { applied: false, reason: 'The object changed while orienting. Try again.' };
  }
  const t = orientTransform(o.position, o.rotation, soup, orient.up);
  if (!t) return { applied: false, reason: 'Already in the best orientation and on the plate.' };
  s.commit('Apply best orientation', { doc: withObject(s.doc, o.id, { position: t.position, rotation: t.rotation }) });
  return { applied: true, turn: t.turn, drop: t.drop };
}
