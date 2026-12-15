// Every Studio command in one table: menus, the F3 search, the context menu and keyboard shortcuts
// all read from here (Blender-style shortcuts).
import { Vector3 } from 'three';
import { faceCenter, nFaces, nVerts, vget, type Poly, type V3 } from './mesh/poly';
import {
  bevelEdges, bevelVerts, bridgeLoops, deleteGeom, dissolveEdges, dissolveFaces, dissolveVerts, duplicateFaces, extrudeEdges, extrudeFaces, extrudeIndividual,
  fill, flipFaces, inset, loopCut, mergeByDistance, mergeVerts, pokeFaces, recalcNormals, smoothVerts, spin, subdivide, trisToQuads, triangulateFaces, normalsOf,
  type OpResult,
} from './mesh/ops';
import {
  emptySel, fullSel, growSel, invertSel, selectAll, selectLinked, selectNonManifold, selectRandom, selectSharp, selEdges, selFaces, selVerts, shrinkSel, type SelectMode,
} from './mesh/select';
import { catmullClark } from './mesh/modifiers';
import { PRIMITIVE_LABEL, type PrimitiveKind } from './mesh/primitives';
import { deleteKeyframes, insertKeyframes, jumpKey, play, setFrame } from './anim';
import {
  activeObject, addCamera, addEmpty, addLight, addModifier, addPrimitive, timelineOf, applyTransform, deleteSelected, duplicateSelected, editOp, fail, joinSelected, objectMatrix, say, separate, setMode,
  setOrigin, setSelectMode, updateObject, useStudio, withObject, type AdjustParam,
} from './store';
import { startTransform, startValue } from './modal';
import { worldPerPixel } from './viewCtx';
import type { BrushType, StudioMode } from './types';
import { exportUVLayout, markSeams, packActive, seamsFromUVIslands, unwrapActive } from './texActions';
import { addArmature, addBone, clearPose, deleteBone, mirrorPose, parentToArmature, symmetrize } from './rigActions';
import { insertPoseKeyframes } from './anim';
import { view } from './viewCtx';

export interface Operator {
  id: string;
  label: string;
  menu: string;
  /** Shortcut as shown in menus, e.g. "Ctrl+B". */
  key?: string;
  modes: StudioMode[];
  run: () => void;
  hint?: string;
}

const S = () => useStudio.getState();
const mesh = () => activeObject()?.mesh;

/** Selection of the active mesh as faces / edges / verts. */
const faces = () => { const s = S(); const m = mesh(); return m ? selFaces(m, s.sel, s.selectMode) : new Set<number>(); };
const edges = () => { const s = S(); const m = mesh(); return m ? selEdges(m, s.sel, s.selectMode) : new Set<number>(); };
const verts = () => { const s = S(); const m = mesh(); return m ? selVerts(m, s.sel, s.selectMode) : new Set<number>(); };

function need(what: 'faces' | 'edges' | 'verts', n = 1): boolean {
  const c = what === 'faces' ? faces().size : what === 'edges' ? edges().size : verts().size;
  if (c < n) { fail(`Select ${n === 1 ? 'at least one' : n} ${what === 'verts' ? 'vertices' : what} first.`); return false; }
  return true;
}

/** Pivot of the edit selection in world space. */
function selPivot(): V3 {
  const o = activeObject();
  const vs = [...verts()];
  if (!o || !vs.length) return [0, 0, 0];
  const M = objectMatrix(o);
  const c = new Vector3();
  for (const v of vs) c.add(new Vector3(...vget(o.mesh, v)).applyMatrix4(M));
  c.multiplyScalar(1 / vs.length);
  return [c.x, c.y, c.z];
}

/** Interactive value operator (I, Ctrl+B): drag sets the amount, wheel the steps, then F9 adjusts. */
function valueOp(
  label: string,
  preview: (m: NonNullable<ReturnType<typeof mesh>>, value: number, steps: number) => OpResult,
  params: AdjustParam[],
  toValues: (value: number, steps: number) => Record<string, number | boolean | string>,
  adjust: (m: NonNullable<ReturnType<typeof mesh>>, v: Record<string, number | boolean | string>) => OpResult,
  steps = 0,
) {
  const s0 = S();
  const o = activeObject(s0);
  if (!o) return;
  const orig = { doc: s0.doc, sel: s0.sel, selectMode: s0.selectMode };
  const perPx = worldPerPixel(selPivot());
  const base = Math.max(perPx * 20, 0.01);
  const show = (v: number, st: number) => {
    try {
      const r = preview(o.mesh, v, st);
      useStudio.setState({ doc: withObject(orig.doc, o.id, { mesh: r.mesh }), sel: r.sel, ...(r.mode ? { selectMode: r.mode } : {}) });
    } catch { /* keep the last good preview */ }
  };
  show(base, steps);
  startValue(label, selPivot(), {
    base,
    steps,
    apply: show,
    cancel: () => useStudio.setState(orig),
    confirm: (v, st) => {
      useStudio.setState(orig);
      editOp(label, (m, _s, _mode, vals) => adjust(m, vals), params, toValues(v, st));
    },
  });
}

// ---------------------------------------------------------------- edit operators

export function extrude() {
  const s = S();
  const o = activeObject(s);
  if (!o) return;
  const f = faces();
  if (f.size) {
    const r = editOp('Extrude', (m) => extrudeFaces(m, f));
    if (r) startTransform('grab', { moving: r.moving, dir: r.dir, label: 'Extrude' });
    return;
  }
  const e = edges();
  if (!e.size) return fail('Select faces or border edges to extrude.');
  const r = editOp('Extrude edges', (m) => extrudeEdges(m, e));
  if (r?.moving?.length) startTransform('grab', { moving: r.moving, label: 'Extrude' });
  else fail('Only open border edges can be extruded (edges with one face).');
}

function extrudeIndividualOp() {
  if (!need('faces')) return;
  const f = faces();
  const r = editOp('Extrude individual', (m) => extrudeIndividual(m, f));
  if (r) startTransform('grab', { moving: r.moving, dir: r.dir, label: 'Extrude individual' });
}

function insetOp() {
  if (!need('faces')) return;
  const f = faces();
  valueOp(
    'Inset',
    (m, v) => inset(m, f, v, 0, false),
    [{ key: 'thickness', label: 'Thickness', kind: 'number', min: 0, step: 0.1 }, { key: 'depth', label: 'Depth', kind: 'number', step: 0.1 }, { key: 'individual', label: 'Individual', kind: 'bool' }],
    (v) => ({ thickness: +v.toFixed(3), depth: 0, individual: false }),
    (m, v) => inset(m, f, Number(v.thickness), Number(v.depth), !!v.individual),
  );
}

function bevelOp() {
  const e = edges();
  if (!e.size) return fail('Select edges to bevel (or use Ctrl+Shift+B for vertices).');
  valueOp(
    'Bevel',
    (m, v, st) => bevelEdges(m, e, v, Math.max(1, st)),
    [{ key: 'width', label: 'Width', kind: 'number', min: 0, step: 0.1 }, { key: 'segments', label: 'Segments', kind: 'number', min: 1, max: 24, step: 1 }, { key: 'profile', label: 'Shape', kind: 'number', min: 0, max: 1, step: 0.05 }],
    (v, st) => ({ width: +v.toFixed(3), segments: Math.max(1, st), profile: 0.5 }),
    (m, v) => bevelEdges(m, e, Number(v.width), Math.max(1, Math.round(Number(v.segments))), Number(v.profile)),
    1,
  );
}

function bevelVertsOp() {
  if (!need('verts')) return;
  const vs = verts();
  valueOp('Bevel vertices', (m, v) => bevelVerts(m, vs, v), [{ key: 'width', label: 'Width', kind: 'number', min: 0, step: 0.1 }], (v) => ({ width: +v.toFixed(3) }), (m, v) => bevelVerts(m, vs, Number(v.width)));
}

export function startLoopCut() {
  useStudio.setState({ tool: 'loopcut', message: 'Loop cut: hover an edge, scroll to change the number of cuts, click to cut (Esc cancels).' });
}

export function applyLoopCut(edgeKey: number, cuts: number) {
  editOp('Loop cut', (m, _s, _mode, v) => loopCut(m, edgeKey, Number(v.cuts), Number(v.slide)), [
    { key: 'cuts', label: 'Number of cuts', kind: 'number', min: 1, max: 100, step: 1 },
    { key: 'slide', label: 'Edge slide', kind: 'number', min: -0.99, max: 0.99, step: 0.05 },
  ], { cuts, slide: 0 });
}

function simpleEdit(label: string, fn: (s: { f: Set<number>; e: Set<number>; v: Set<number> }) => OpResult, params: AdjustParam[] = [], values: Record<string, number | boolean | string> = {}, adjustFn?: (s: { f: Set<number>; e: Set<number>; v: Set<number> }, vals: Record<string, number | boolean | string>) => OpResult) {
  const sel = { f: faces(), e: edges(), v: verts() };
  editOp(label, (_m, _s, _mode, vals) => (adjustFn ? adjustFn(sel, vals) : fn(sel)), params, values);
}

const m0 = () => mesh()!;

function mirrorSel(axis: 0 | 1 | 2) {
  const o = activeObject();
  if (!o || !need('verts')) return;
  const vs = [...verts()];
  const c = new Vector3(...selPivot()).applyMatrix4(objectMatrix(o).invert());
  editOp(`Mirror ${'XYZ'[axis]}`, (m, s, mode) => {
    const v = m.v.slice();
    for (const i of vs) v[i * 3 + axis] = 2 * c.getComponent(axis) - v[i * 3 + axis]!;
    let out: Poly = { ...m, v };
    const f = selFaces(m, s, mode);
    if (f.size) out = flipFaces(out, f).mesh;
    return { mesh: out, sel: s };
  });
}

function spinOp() {
  if (!need('verts', 2)) return;
  const o = activeObject()!;
  const cur = new Vector3(...S().doc.cursor).applyMatrix4(objectMatrix(o).invert());
  const vs = verts();
  editOp('Spin', (m, _s, _mode, v) => spin(m, vs, Number(v.angle), Number(v.steps), [cur.x, cur.y, cur.z], v.axis === 'x' ? [1, 0, 0] : v.axis === 'y' ? [0, 1, 0] : [0, 0, 1]), [
    { key: 'angle', label: 'Angle', kind: 'number', min: -3600, max: 3600, step: 5 },
    { key: 'steps', label: 'Steps', kind: 'number', min: 1, max: 512, step: 1 },
    { key: 'axis', label: 'Axis (through the 3D cursor)', kind: 'select', options: [['x', 'X'], ['y', 'Y'], ['z', 'Z']] },
  ], { angle: 360, steps: 24, axis: 'z' });
}

function selectOp(label: string, fn: (mode: SelectMode) => ReturnType<typeof emptySel>) {
  const s = S();
  const m = mesh();
  if (!m) return;
  useStudio.setState({ sel: fn(s.selectMode) });
  void label;
}

export function selectAllToggle() {
  const s = S();
  if (s.mode === 'edit') {
    const m = mesh();
    if (!m) return;
    useStudio.setState({ sel: selectAll(m) });
  } else if (s.mode === 'object') {
    const visible = s.doc.objects.filter((o) => o.visible).map((o) => o.id);
    useStudio.setState({ selected: visible, active: s.active ?? visible[0] ?? null });
  }
}

function hideSelected(unhide = false) {
  const s = S();
  if (unhide) {
    const doc = { ...s.doc, objects: s.doc.objects.map((o) => ({ ...o, visible: true })) };
    s.commit('Unhide', { doc });
    return;
  }
  if (!s.selected.length) return;
  const set = new Set(s.selected);
  s.commit('Hide', { doc: { ...s.doc, objects: s.doc.objects.map((o) => (set.has(o.id) ? { ...o, visible: false } : o)) }, selected: [] });
}

function deleteEdit() {
  const s = S();
  const m = mesh();
  if (!m) return;
  const sel = fullSel(m, s.sel, s.selectMode);
  if (!sel.v.size) return fail('Nothing selected.');
  simpleEdit('Delete', () => deleteGeom(m, sel, s.selectMode === 'face' ? 'faces' : s.selectMode === 'edge' ? 'edges' : 'verts'));
}

function setSubsurf(level: number) {
  const s = S();
  for (const id of s.selected) {
    const o = s.doc.objects.find((x) => x.id === id);
    if (!o) continue;
    const ex = o.modifiers.find((m) => m.type === 'subsurf');
    if (ex) updateObject(id, { modifiers: o.modifiers.map((m) => (m === ex ? { ...m, params: { ...m.params, levels: level } } : m)) }, 'Subdivision level');
    else { useStudio.setState({ active: id }); addModifier('subsurf'); const o2 = activeObject()!; updateObject(id, { modifiers: o2.modifiers.map((m) => (m.type === 'subsurf' ? { ...m, params: { ...m.params, levels: level } } : m)) }, 'Subdivision level'); }
  }
  say(`Subdivision level ${level}`);
}

function shade(kind: 'smooth' | 'flat' | 'auto') {
  const s = S();
  let doc = s.doc;
  for (const id of s.selected) doc = withObject(doc, id, { smooth: kind !== 'flat', autoSmooth: kind === 'auto' ? 30 : 0 });
  s.commit(`Shade ${kind}`, { doc });
}

function cursorTo(where: 'origin' | 'selected' | 'active') {
  const s = S();
  let p: V3 = [0, 0, 0];
  if (where === 'selected' && s.mode === 'edit') p = selPivot();
  else if (where !== 'origin') {
    const objs = s.selected.map((id) => s.doc.objects.find((o) => o.id === id)).filter(Boolean);
    if (objs.length) { const c = new Vector3(); for (const o of objs) c.add(new Vector3(...o!.position)); c.multiplyScalar(1 / objs.length); p = [c.x, c.y, c.z]; }
  }
  useStudio.setState({ doc: { ...s.doc, cursor: p } });
}

function selectionToCursor() {
  const s = S();
  if (s.mode !== 'object') return;
  let doc = s.doc;
  for (const id of s.selected) doc = withObject(doc, id, { position: [...s.doc.cursor] });
  s.commit('Selection to cursor', { doc });
}

// ---------------------------------------------------------------- sculpt helpers

export function setBrush(type: BrushType) {
  useStudio.setState((s) => ({ brush: { ...s.brush, type } }));
}

function sculptSubdivide() {
  const s = S();
  const o = activeObject(s);
  if (!o) return;
  if (nFaces(o.mesh) * 4 > 3_000_000) return fail('The mesh is already very dense.');
  const m = catmullClark(o.mesh);
  s.commit('Subdivide (smooth)', { doc: withObject(s.doc, o.id, { mesh: m, smooth: true }) });
  useStudio.setState({ masks: { ...s.masks, [o.id]: new Float32Array(nVerts(m)) } });
  say(`${nFaces(m).toLocaleString()} faces`);
}

async function sculptRemesh() {
  const s = S();
  const o = activeObject(s);
  if (!o) return;
  const { evaluate, newModifier } = await import('./mesh/modifiers');
  const { kernel } = await import('../geometry/kernel');
  const md = newModifier('remesh', 'tmp');
  const b = (await import('./mesh/poly')).bounds(o.mesh.v);
  const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  md.params.voxel = +(size / 120).toFixed(3);
  say('Remeshing…');
  try {
    const m = await evaluate(o.mesh, [md], { kernel });
    const st = S();
    st.commit('Voxel remesh', { doc: withObject(st.doc, o.id, { mesh: m, smooth: true }) });
    useStudio.setState({ masks: { ...st.masks, [o.id]: new Float32Array(nVerts(m)) } });
    say(`Remeshed: ${nFaces(m).toLocaleString()} faces`);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}

export const sculptActions = { subdivide: sculptSubdivide, remesh: () => void sculptRemesh() };

// ---------------------------------------------------------------- table

const ALL: StudioMode[] = ['object', 'edit', 'sculpt', 'texture', 'weight', 'pose'];
const E: StudioMode[] = ['edit'];
const O: StudioMode[] = ['object'];
const OE: StudioMode[] = ['object', 'edit'];
const SC: StudioMode[] = ['sculpt'];

const PRIMS: PrimitiveKind[] = ['plane', 'cube', 'circle', 'uvsphere', 'icosphere', 'quadsphere', 'cylinder', 'cone', 'torus', 'tube', 'grid'];

export const OPERATORS: Operator[] = [
  // modes
  { id: 'mode.edit', label: 'Toggle Edit mode', menu: 'Mode', key: 'Tab', modes: ALL, run: () => setMode(S().mode === 'edit' ? 'object' : 'edit') },
  { id: 'mode.sculpt', label: 'Sculpt mode (armature: Pose mode)', menu: 'Mode', key: 'Ctrl+Tab', modes: ALL, run: () => { const a = S().doc.objects.find((o) => o.id === S().active); if (a?.kind === 'armature') setMode(S().mode === 'pose' ? 'object' : 'pose'); else setMode(S().mode === 'sculpt' ? 'object' : 'sculpt'); } },
  { id: 'mode.texture', label: 'Texture Paint mode', menu: 'Mode', modes: ALL, run: () => setMode(S().mode === 'texture' ? 'object' : 'texture') },
  { id: 'mode.weight', label: 'Weight Paint mode', menu: 'Mode', key: 'Ctrl+Shift+Tab', modes: ALL, run: () => setMode(S().mode === 'weight' ? 'object' : 'weight') },
  // UVs
  { id: 'uv.unwrap', label: 'Unwrap (seams, LSCM)', menu: 'UV', key: 'U', modes: OE, run: () => unwrapActive('unwrap') },
  { id: 'uv.smart', label: 'Smart UV Project', menu: 'UV', modes: OE, run: () => unwrapActive('smart') },
  { id: 'uv.cube', label: 'Cube Projection', menu: 'UV', modes: OE, run: () => unwrapActive('cube') },
  { id: 'uv.cylinder', label: 'Cylinder Projection', menu: 'UV', modes: OE, run: () => unwrapActive('cylinder') },
  { id: 'uv.sphere', label: 'Sphere Projection', menu: 'UV', modes: OE, run: () => unwrapActive('sphere') },
  { id: 'uv.view', label: 'Project from View', menu: 'UV', modes: OE, run: () => { const d = new Vector3(); view.camera?.getWorldDirection(d); const u = view.camera?.up ?? new Vector3(0, 0, 1); unwrapActive('view', { viewDir: [-d.x, -d.y, -d.z], viewUp: [u.x, u.y, u.z] }); } },
  { id: 'uv.reset', label: 'Reset UVs', menu: 'UV', modes: OE, run: () => unwrapActive('reset') },
  { id: 'uv.pack', label: 'Pack islands', menu: 'UV', modes: OE, run: () => packActive() },
  { id: 'uv.seam', label: 'Mark seam', menu: 'UV', modes: E, run: () => markSeams(true) },
  { id: 'uv.unseam', label: 'Clear seam', menu: 'UV', modes: E, run: () => markSeams(false) },
  { id: 'uv.seamsFromIslands', label: 'Seams from islands', menu: 'UV', modes: OE, run: () => seamsFromUVIslands() },
  { id: 'uv.editor', label: 'UV editor', menu: 'UV', modes: ALL, run: () => useStudio.setState({ uvEditor: !S().uvEditor, nodeEditor: false }) },
  { id: 'uv.export', label: 'Export UV layout (PNG)', menu: 'UV', modes: OE, run: () => exportUVLayout() },
  // rigging
  { id: 'add.armature', label: 'Armature', menu: 'Add', modes: O, run: () => addArmature() },
  { id: 'obj.parentAuto', label: 'Parent to armature: automatic weights', menu: 'Object', key: 'Ctrl+P', modes: O, run: () => parentToArmature('auto') },
  { id: 'obj.parentEmpty', label: 'Parent to armature: empty groups', menu: 'Object', modes: O, run: () => parentToArmature('empty') },
  { id: 'pose.key', label: 'Insert pose keyframe', menu: 'Pose', key: 'I', modes: ['pose'], run: () => { const a = S().active; const b = S().activeBone; if (a && b) insertPoseKeyframes(a, [b]); } },
  { id: 'pose.keyAll', label: 'Insert keyframe for all bones', menu: 'Pose', modes: ['pose'], run: () => { const a = S().doc.objects.find((o) => o.id === S().active); if (a?.armature) insertPoseKeyframes(a.id, a.armature.bones.map((b) => b.id)); } },
  { id: 'pose.clear', label: 'Clear bone transform', menu: 'Pose', key: 'Alt+R', modes: ['pose'], run: () => clearPose(false) },
  { id: 'pose.clearAll', label: 'Clear whole pose', menu: 'Pose', modes: ['pose'], run: () => clearPose(true) },
  { id: 'pose.mirror', label: 'Mirror pose (.L → .R)', menu: 'Pose', modes: ['pose'], run: () => mirrorPose() },
  { id: 'arm.extrude', label: 'Extrude bone', menu: 'Armature', key: 'E', modes: E, run: () => addBone() },
  { id: 'arm.add', label: 'Add bone', menu: 'Armature', modes: E, run: () => addBone({ from: '__none__' }) },
  { id: 'arm.delete', label: 'Delete bone', menu: 'Armature', key: 'X', modes: E, run: () => { const b = S().activeBone; if (b) deleteBone(b); } },
  { id: 'arm.sym', label: 'Symmetrize (.L / .R)', menu: 'Armature', modes: E, run: () => symmetrize() },
  { id: 'sel.vert', label: 'Vertex select', menu: 'Select', key: '1', modes: E, run: () => setSelectMode('vert') },
  { id: 'sel.edge', label: 'Edge select', menu: 'Select', key: '2', modes: E, run: () => setSelectMode('edge') },
  { id: 'sel.face', label: 'Face select', menu: 'Select', key: '3', modes: E, run: () => setSelectMode('face') },

  // add
  ...PRIMS.map((k): Operator => ({ id: `add.${k}`, label: PRIMITIVE_LABEL[k], menu: 'Add', modes: OE, run: () => addPrimitive(k) })),

  { id: 'add.light.point', label: 'Point light', menu: 'Add', modes: O, run: () => addLight('point') },
  { id: 'add.light.sun', label: 'Sun light', menu: 'Add', modes: O, run: () => addLight('sun') },
  { id: 'add.light.spot', label: 'Spot light', menu: 'Add', modes: O, run: () => addLight('spot') },
  { id: 'add.light.area', label: 'Area light', menu: 'Add', modes: O, run: () => addLight('area') },
  { id: 'add.camera', label: 'Camera', menu: 'Add', modes: O, run: addCamera },
  { id: 'add.empty', label: 'Empty (target / pivot)', menu: 'Add', modes: O, run: addEmpty },

  // animation and render
  { id: 'anim.key', label: 'Insert keyframe (location, rotation, scale)', menu: 'Animation', key: 'I', modes: O, run: () => insertKeyframes() },
  { id: 'anim.unkey', label: 'Delete keyframe', menu: 'Animation', key: 'Alt+I', modes: O, run: () => deleteKeyframes() },
  { id: 'anim.play', label: 'Play / pause', menu: 'Animation', key: 'Space', modes: ALL, run: () => play() },
  { id: 'anim.next', label: 'Next frame', menu: 'Animation', key: 'ArrowRight', modes: O, run: () => setFrame(timelineOf(S().doc).frame + 1) },
  { id: 'anim.prev', label: 'Previous frame', menu: 'Animation', key: 'ArrowLeft', modes: O, run: () => setFrame(timelineOf(S().doc).frame - 1) },
  { id: 'anim.start', label: 'Jump to start', menu: 'Animation', key: 'Shift+ArrowLeft', modes: O, run: () => setFrame(timelineOf(S().doc).start) },
  { id: 'anim.end', label: 'Jump to end', menu: 'Animation', key: 'Shift+ArrowRight', modes: O, run: () => setFrame(timelineOf(S().doc).end) },
  { id: 'anim.nextKey', label: 'Next keyframe', menu: 'Animation', key: 'ArrowUp', modes: O, run: () => jumpKey(1) },
  { id: 'anim.prevKey', label: 'Previous keyframe', menu: 'Animation', key: 'ArrowDown', modes: O, run: () => jumpKey(-1) },
  { id: 'render.still', label: 'Render image', menu: 'Render', key: 'F12', modes: ALL, run: () => useStudio.setState({ renderWindow: 'still' }) },
  { id: 'render.anim', label: 'Render animation', menu: 'Render', key: 'Ctrl+F12', modes: ALL, run: () => useStudio.setState({ renderWindow: 'animation' }) },
  { id: 'view.camera', label: 'View through the camera', menu: 'View', key: 'Numpad0', modes: ALL, run: () => S().view('camera') },
  { id: 'view.camToView', label: 'Move the camera to this view', menu: 'View', key: 'Ctrl+Alt+Numpad0', modes: O, run: () => S().view('cameraToView') },
  { id: 'view.rendered', label: 'Rendered view (path tracing)', menu: 'View', modes: ALL, run: () => useStudio.setState({ shading: 'rendered' }) },

  // transform
  { id: 'tf.grab', label: 'Move', menu: 'Transform', key: 'G', modes: OE, run: () => startTransform('grab') },
  { id: 'tf.rotate', label: 'Rotate', menu: 'Transform', key: 'R', modes: OE, run: () => startTransform('rotate') },
  { id: 'tf.scale', label: 'Scale', menu: 'Transform', key: 'S', modes: OE, run: () => startTransform('scale') },
  { id: 'tf.apply', label: 'Apply all transforms', menu: 'Object', key: 'Ctrl+A', modes: O, run: () => applyTransform() },
  { id: 'tf.applyScale', label: 'Apply scale', menu: 'Object', modes: O, run: () => applyTransform({ scale: true }) },
  { id: 'tf.applyRot', label: 'Apply rotation', menu: 'Object', modes: O, run: () => applyTransform({ rotation: true }) },
  { id: 'origin.geo', label: 'Origin to geometry', menu: 'Object', modes: O, run: () => setOrigin('geometry') },
  { id: 'origin.bottom', label: 'Origin to bottom centre', menu: 'Object', modes: O, run: () => setOrigin('bottom') },
  { id: 'origin.cursor', label: 'Origin to 3D cursor', menu: 'Object', modes: O, run: () => setOrigin('cursor') },
  { id: 'cursor.origin', label: 'Cursor to world origin', menu: 'View', modes: OE, run: () => cursorTo('origin') },
  { id: 'cursor.sel', label: 'Cursor to selected', menu: 'View', key: 'Shift+S', modes: OE, run: () => cursorTo('selected') },
  { id: 'sel.tocursor', label: 'Selection to cursor', menu: 'Object', modes: O, run: selectionToCursor },

  // object
  { id: 'obj.delete', label: 'Delete', menu: 'Object', key: 'X', modes: O, run: deleteSelected },
  { id: 'obj.delete2', label: 'Delete', menu: 'Object', key: 'Delete', modes: O, run: deleteSelected },
  { id: 'obj.dup', label: 'Duplicate', menu: 'Object', key: 'Shift+D', modes: O, run: () => { if (duplicateSelected().length) startTransform('grab', { label: 'Duplicate' }); } },
  { id: 'obj.join', label: 'Join', menu: 'Object', key: 'Ctrl+J', modes: O, run: joinSelected },
  { id: 'obj.sepLoose', label: 'Separate loose parts', menu: 'Object', key: 'P', modes: O, run: () => separate('loose') },
  { id: 'obj.hide', label: 'Hide selected', menu: 'Object', key: 'H', modes: O, run: () => hideSelected() },
  { id: 'obj.unhide', label: 'Unhide all', menu: 'Object', key: 'Alt+H', modes: O, run: () => hideSelected(true) },
  { id: 'obj.smooth', label: 'Shade smooth', menu: 'Object', modes: O, run: () => shade('smooth') },
  { id: 'obj.autosmooth', label: 'Shade auto smooth', menu: 'Object', modes: O, run: () => shade('auto') },
  { id: 'obj.flat', label: 'Shade flat', menu: 'Object', modes: O, run: () => shade('flat') },
  ...[0, 1, 2, 3, 4, 5].map((l): Operator => ({ id: `obj.subsurf${l}`, label: `Subdivision level ${l}`, menu: 'Object', key: `Ctrl+${l}`, modes: O, run: () => setSubsurf(l) })),

  // select
  { id: 'sel.all', label: 'Select all', menu: 'Select', key: 'A', modes: OE, run: selectAllToggle },
  { id: 'sel.none', label: 'Select none', menu: 'Select', key: 'Alt+A', modes: OE, run: () => (S().mode === 'edit' ? useStudio.setState({ sel: emptySel() }) : useStudio.setState({ selected: [] })) },
  { id: 'sel.invert', label: 'Invert selection', menu: 'Select', key: 'Ctrl+I', modes: OE, run: () => {
    const s = S();
    if (s.mode === 'edit') { const m = mesh(); if (m) useStudio.setState({ sel: invertSel(m, s.sel, s.selectMode) }); }
    else useStudio.setState({ selected: s.doc.objects.filter((o) => o.visible && !s.selected.includes(o.id)).map((o) => o.id) });
  } },
  { id: 'sel.linked', label: 'Select linked', menu: 'Select', key: 'Ctrl+L', modes: E, run: () => selectOp('Select linked', (mode) => selectLinked(m0(), S().sel, mode)) },
  { id: 'sel.more', label: 'Select more', menu: 'Select', key: 'Ctrl+=', modes: E, run: () => selectOp('More', (mode) => growSel(m0(), S().sel, mode)) },
  { id: 'sel.less', label: 'Select less', menu: 'Select', key: 'Ctrl+-', modes: E, run: () => selectOp('Less', (mode) => shrinkSel(m0(), S().sel, mode)) },
  { id: 'sel.nonmanifold', label: 'Select non-manifold', menu: 'Select', modes: E, run: () => selectOp('Non-manifold', (mode) => selectNonManifold(m0(), mode)) },
  { id: 'sel.sharp', label: 'Select sharp edges', menu: 'Select', modes: E, run: () => selectOp('Sharp', (mode) => selectSharp(m0(), 30, mode)) },
  { id: 'sel.random', label: 'Select random', menu: 'Select', modes: E, run: () => selectOp('Random', (mode) => selectRandom(m0(), mode, 0.5, Date.now() % 1000)) },

  // mesh
  { id: 'mesh.extrude', label: 'Extrude', menu: 'Mesh', key: 'E', modes: E, run: extrude },
  { id: 'mesh.extrudeInd', label: 'Extrude individual faces', menu: 'Mesh', key: 'Alt+E', modes: E, run: extrudeIndividualOp },
  { id: 'mesh.inset', label: 'Inset faces', menu: 'Mesh', key: 'I', modes: E, run: insetOp },
  { id: 'mesh.bevel', label: 'Bevel edges', menu: 'Mesh', key: 'Ctrl+B', modes: E, run: bevelOp },
  { id: 'mesh.bevelv', label: 'Bevel vertices', menu: 'Mesh', key: 'Ctrl+Shift+B', modes: E, run: bevelVertsOp },
  { id: 'mesh.loopcut', label: 'Loop cut', menu: 'Mesh', key: 'Ctrl+R', modes: E, run: startLoopCut },
  { id: 'mesh.subdivide', label: 'Subdivide', menu: 'Mesh', modes: E, run: () => { if (need('faces')) simpleEdit('Subdivide', (s) => subdivide(m0(), s.f), [{ key: 'smooth', label: 'Smoothness', kind: 'number', min: 0, max: 1, step: 0.05 }], { smooth: 0 }, (s, v) => subdivide(m0(), s.f, Number(v.smooth))); } },
  { id: 'mesh.poke', label: 'Poke faces', menu: 'Mesh', modes: E, run: () => { if (need('faces')) simpleEdit('Poke', (s) => pokeFaces(m0(), s.f)); } },
  { id: 'mesh.triangulate', label: 'Triangulate faces', menu: 'Mesh', key: 'Ctrl+T', modes: E, run: () => { if (need('faces')) simpleEdit('Triangulate', (s) => triangulateFaces(m0(), s.f)); } },
  { id: 'mesh.quads', label: 'Triangles to quads', menu: 'Mesh', key: 'Alt+J', modes: E, run: () => { if (need('faces')) simpleEdit('Tris to quads', (s) => trisToQuads(m0(), s.f, 40), [{ key: 'angle', label: 'Max angle', kind: 'number', min: 0, max: 180, step: 1 }], { angle: 40 }, (s, v) => trisToQuads(m0(), s.f, Number(v.angle))); } },
  { id: 'mesh.fill', label: 'Fill (make face)', menu: 'Mesh', key: 'F', modes: E, run: () => { if (need('verts', 3)) simpleEdit('Fill', (s) => fill(m0(), s.v)); } },
  { id: 'mesh.bridge', label: 'Bridge edge loops', menu: 'Mesh', modes: E, run: () => { if (need('verts', 6)) simpleEdit('Bridge', (s) => bridgeLoops(m0(), s.v)); } },
  { id: 'mesh.dup', label: 'Duplicate', menu: 'Mesh', key: 'Shift+D', modes: E, run: () => { if (!need('faces')) return; const f = faces(); const r = editOp('Duplicate', (m) => duplicateFaces(m, f)); if (r) startTransform('grab', { moving: r.moving, label: 'Duplicate' }); } },
  { id: 'mesh.separate', label: 'Separate selection', menu: 'Mesh', key: 'P', modes: E, run: () => separate('selection') },
  { id: 'mesh.spin', label: 'Spin (around the 3D cursor)', menu: 'Mesh', modes: E, run: spinOp },
  { id: 'mesh.smooth', label: 'Smooth vertices', menu: 'Mesh', modes: E, run: () => { if (need('verts')) simpleEdit('Smooth', (s) => smoothVerts(m0(), s.v, 0.5, 1), [{ key: 'factor', label: 'Factor', kind: 'number', min: -2, max: 2, step: 0.05 }, { key: 'repeat', label: 'Repeat', kind: 'number', min: 1, max: 100, step: 1 }], { factor: 0.5, repeat: 1 }, (s, v) => smoothVerts(m0(), s.v, Number(v.factor), Number(v.repeat))); } },
  { id: 'mesh.mirrorx', label: 'Mirror X', menu: 'Mesh', modes: E, run: () => mirrorSel(0) },
  { id: 'mesh.mirrory', label: 'Mirror Y', menu: 'Mesh', modes: E, run: () => mirrorSel(1) },
  { id: 'mesh.mirrorz', label: 'Mirror Z', menu: 'Mesh', modes: E, run: () => mirrorSel(2) },
  { id: 'mesh.flip', label: 'Flip normals', menu: 'Mesh', key: 'Alt+N', modes: E, run: () => { if (need('faces')) simpleEdit('Flip normals', (s) => flipFaces(m0(), s.f)); } },
  { id: 'mesh.recalc', label: 'Recalculate normals outside', menu: 'Mesh', key: 'Shift+N', modes: E, run: () => { if (need('faces')) simpleEdit('Recalculate normals', (s) => recalcNormals(m0(), s.f)); } },
  { id: 'mesh.recalcIn', label: 'Recalculate normals inside', menu: 'Mesh', modes: E, run: () => { if (need('faces')) simpleEdit('Normals inside', (s) => recalcNormals(m0(), s.f, true)); } },
  { id: 'mesh.mergeCenter', label: 'Merge at centre', menu: 'Merge', key: 'M', modes: E, run: () => { if (need('verts', 2)) simpleEdit('Merge', (s) => mergeVerts(m0(), [...s.v], 'center')); } },
  { id: 'mesh.mergeCursor', label: 'Merge at 3D cursor', menu: 'Merge', modes: E, run: () => { if (!need('verts', 2)) return; const o = activeObject()!; const c = new Vector3(...S().doc.cursor).applyMatrix4(objectMatrix(o).invert()); simpleEdit('Merge at cursor', (s) => mergeVerts(m0(), [...s.v], 'cursor', [c.x, c.y, c.z])); } },
  { id: 'mesh.collapse', label: 'Collapse (merge each group)', menu: 'Merge', modes: E, run: () => { if (need('verts', 2)) simpleEdit('Collapse', (s) => mergeVerts(m0(), [...s.v], 'collapse')); } },
  { id: 'mesh.mergeDist', label: 'Merge by distance', menu: 'Merge', modes: E, run: () => { const vs = verts(); const r = editOp('Merge by distance', (m, _s, _mode, v) => mergeByDistance(m, vs.size ? vs : null, Number(v.distance)), [{ key: 'distance', label: 'Distance', kind: 'number', min: 0, step: 0.001 }], { distance: 0.001 }); if (r) say(`Removed ${(r as ReturnType<typeof mergeByDistance>).removed} vertices`); } },
  { id: 'mesh.delete', label: 'Delete selected', menu: 'Delete', key: 'X', modes: E, run: deleteEdit },
  { id: 'mesh.delete2', label: 'Delete selected', menu: 'Delete', key: 'Delete', modes: E, run: deleteEdit },
  { id: 'mesh.delVerts', label: 'Delete vertices', menu: 'Delete', modes: E, run: () => { if (need('verts')) simpleEdit('Delete vertices', (s) => deleteGeom(m0(), { ...emptySel(), v: s.v }, 'verts')); } },
  { id: 'mesh.delEdges', label: 'Delete edges', menu: 'Delete', modes: E, run: () => { if (need('edges')) simpleEdit('Delete edges', (s) => deleteGeom(m0(), { ...emptySel(), e: s.e }, 'edges')); } },
  { id: 'mesh.delFaces', label: 'Delete faces', menu: 'Delete', modes: E, run: () => { if (need('faces')) simpleEdit('Delete faces', (s) => deleteGeom(m0(), { ...emptySel(), f: s.f }, 'faces')); } },
  { id: 'mesh.dissolveV', label: 'Dissolve vertices', menu: 'Delete', modes: E, run: () => { if (need('verts')) simpleEdit('Dissolve vertices', (s) => dissolveVerts(m0(), s.v)); } },
  { id: 'mesh.dissolveE', label: 'Dissolve edges', menu: 'Delete', modes: E, run: () => { if (need('edges')) simpleEdit('Dissolve edges', (s) => dissolveEdges(m0(), s.e)); } },
  { id: 'mesh.dissolveF', label: 'Dissolve faces', menu: 'Delete', key: 'Ctrl+X', modes: E, run: () => { if (need('faces', 2)) simpleEdit('Dissolve faces', (s) => dissolveFaces(m0(), s.f)); } },

  // view
  { id: 'view.all', label: 'Frame all', menu: 'View', key: 'Home', modes: ALL, run: () => S().view('all') },
  { id: 'view.sel', label: 'Frame selected', menu: 'View', key: 'NumpadDecimal', modes: ALL, run: () => S().view('frame') },
  { id: 'view.front', label: 'Front view', menu: 'View', key: 'Numpad1', modes: ALL, run: () => S().view('front') },
  { id: 'view.back', label: 'Back view', menu: 'View', key: 'Ctrl+Numpad1', modes: ALL, run: () => S().view('back') },
  { id: 'view.right', label: 'Right view', menu: 'View', key: 'Numpad3', modes: ALL, run: () => S().view('right') },
  { id: 'view.left', label: 'Left view', menu: 'View', key: 'Ctrl+Numpad3', modes: ALL, run: () => S().view('left') },
  { id: 'view.top', label: 'Top view', menu: 'View', key: 'Numpad7', modes: ALL, run: () => S().view('top') },
  { id: 'view.bottom', label: 'Bottom view', menu: 'View', key: 'Ctrl+Numpad7', modes: ALL, run: () => S().view('bottom') },
  { id: 'view.ortho', label: 'Perspective / orthographic', menu: 'View', key: 'Numpad5', modes: ALL, run: () => S().view('toggleOrtho') },
  { id: 'view.xray', label: 'Toggle X-ray', menu: 'View', key: 'Alt+Z', modes: ['object', 'edit'], run: () => useStudio.setState((s) => ({ xray: !s.xray })) },
  { id: 'view.shading', label: 'Cycle shading (solid / material / rendered / wire)', menu: 'View', key: 'Z', modes: ALL, run: () => useStudio.setState((s) => ({ shading: s.shading === 'solid' ? 'material' : s.shading === 'material' ? 'rendered' : s.shading === 'rendered' ? 'wire' : 'solid' })) },
  { id: 'view.prop', label: 'Proportional editing', menu: 'View', key: 'O', modes: E, run: () => useStudio.setState((s) => ({ proportional: { ...s.proportional, on: !s.proportional.on }, message: `Proportional editing ${s.proportional.on ? 'off' : 'on'}` })) },
  { id: 'edit.undo', label: 'Undo', menu: 'Edit', key: 'Ctrl+Z', modes: ALL, run: () => S().undo() },
  { id: 'edit.redo', label: 'Redo', menu: 'Edit', key: 'Ctrl+Shift+Z', modes: ALL, run: () => S().redo() },
  { id: 'edit.redo2', label: 'Redo', menu: 'Edit', key: 'Ctrl+Y', modes: ALL, run: () => S().redo() },
  { id: 'edit.search', label: 'Search commands', menu: 'Edit', key: 'F3', modes: ALL, run: () => useStudio.setState({ paletteOpen: true }) },

  // sculpt
  ...([['draw', 'Draw', 'X'], ['clay', 'Clay', 'C'], ['inflate', 'Inflate', 'I'], ['smooth', 'Smooth', 'Shift+S'], ['flatten', 'Flatten', 'Shift+T'], ['fill', 'Fill', ''], ['scrape', 'Scrape', ''], ['pinch', 'Pinch', 'P'], ['grab', 'Grab', 'G'], ['crease', 'Crease', 'Shift+C'], ['layer', 'Layer', 'L'], ['blob', 'Blob', ''], ['mask', 'Mask', 'M']] as Array<[BrushType, string, string]>).map(
    ([t, l, k]): Operator => ({ id: `brush.${t}`, label: `${l} brush`, menu: 'Brush', key: k || undefined, modes: SC, run: () => setBrush(t) }),
  ),
  { id: 'sculpt.radius', label: 'Brush radius (drag)', menu: 'Brush', key: 'F', modes: SC, run: () => brushDrag('radius') },
  { id: 'sculpt.strength', label: 'Brush strength (drag)', menu: 'Brush', key: 'Shift+F', modes: SC, run: () => brushDrag('strength') },
  { id: 'sculpt.subdivide', label: 'Subdivide mesh (smooth)', menu: 'Sculpt', modes: SC, run: sculptSubdivide },
  { id: 'sculpt.remesh', label: 'Voxel remesh', menu: 'Sculpt', key: 'Ctrl+R', modes: SC, run: () => void sculptRemesh() },
  { id: 'sculpt.symx', label: 'Toggle X symmetry', menu: 'Sculpt', modes: SC, run: () => useStudio.setState((s) => ({ brush: { ...s.brush, symmetry: { ...s.brush.symmetry, x: !s.brush.symmetry.x } } })) },
  { id: 'mask.clear', label: 'Clear mask', menu: 'Mask', key: 'Alt+M', modes: SC, run: () => maskAction('clear') },
  { id: 'mask.invert', label: 'Invert mask', menu: 'Mask', key: 'Ctrl+I', modes: SC, run: () => maskAction('invert') },
  { id: 'mask.fill', label: 'Fill mask', menu: 'Mask', modes: SC, run: () => maskAction('fill') },
];

export const maskHandlers: { action?: (a: 'clear' | 'invert' | 'fill') => void } = {};
function maskAction(a: 'clear' | 'invert' | 'fill') {
  maskHandlers.action?.(a);
}

function brushDrag(what: 'radius' | 'strength') {
  const s = S();
  const startVal = what === 'radius' ? s.brush.radius : s.brush.strength;
  const o = activeObject(s);
  const piv: V3 = o ? (() => { const c = faceCenter(o.mesh, 0); return [c[0] + o.position[0], c[1] + o.position[1], c[2] + o.position[2]]; })() : [0, 0, 0];
  const per = worldPerPixel(piv);
  startValue(what === 'radius' ? 'Radius' : 'Strength', piv, {
    base: startVal * (what === 'radius' ? per : 1),
    apply: (v) => useStudio.setState((st) => ({ brush: { ...st.brush, [what]: what === 'radius' ? Math.max(2, v / per) : Math.max(0.01, Math.min(1, v / (per * 200))) } })),
    cancel: () => useStudio.setState((st) => ({ brush: { ...st.brush, [what]: startVal } })),
    confirm: () => {},
  });
}

// ---------------------------------------------------------------- keyboard

export function comboOf(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let k = e.key;
  if (e.code.startsWith('Numpad')) k = e.code;
  else if (e.code.startsWith('Digit')) k = e.code.slice(5);
  else if (e.code.startsWith('Key')) k = e.code.slice(3);
  else if (e.code === 'Space') k = 'Space';
  else if (k === '+') k = '=';
  else if (k === '_') k = '-';
  parts.push(k.length === 1 ? k.toUpperCase() : k);
  return parts.join('+');
}

export function findOperator(combo: string, mode: StudioMode): Operator | undefined {
  // Edit mode on an armature edits bones; on a mesh it edits geometry
  const s = useStudio.getState();
  const arm = mode === 'edit' && s.doc.objects.find((o) => o.id === s.active)?.kind === 'armature';
  return OPERATORS.find((o) => o.key === combo && o.modes.includes(mode) && (mode !== 'edit' || o.modes.length > 3 || (arm ? o.menu === 'Armature' : o.menu !== 'Armature')));
}

export const editHelpers = { normalsOf };
