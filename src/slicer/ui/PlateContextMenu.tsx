import { useEffect, useState } from 'react';
import { BoxGeometry, BufferGeometry, CylinderGeometry, LatheGeometry, SphereGeometry, Vector2 } from 'three';
import { useAppStore } from '../../store/useAppStore';
import { newId, useSceneStore } from '../../store/useSceneStore';
import { createObject } from '../../scene/create';
import { boxOf, worldBox } from '../../scene/geometry';
import type { SceneObject, Vec3 } from '../../scene/types';
import { arrange } from '../../features/meshTools/arrange';
import { fillBed } from '../../features/meshTools/nest';
import { applyNegatives } from '../../features/meshTools/negatives';
import { fillHolesSelected, splitIntoParts } from '../../features/meshTools/ops';
import { clearPaint, paintOverhangs } from '../extras/paintOps';
import { runSlice } from '../slice';
import { useSlicerStore } from '../store';
import { objectPlateIndex, plateOrigin } from '../plates';
import { Euler, Quaternion, Vector3 } from 'three';
import * as plateCmd from '../plateCommands';
import { droppedToGrid } from '../../store/useSceneStore';
import { useSliceDialogs } from './dialogs';

export interface PlateMenuState {
  x: number;
  y: number;
  objectId: string | null;
}

function toZUpPositions(geo: BufferGeometry, rotateXHalfPi = false): Float32Array {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (rotateXHalfPi) g.rotateX(Math.PI / 2);
  const arr = g.getAttribute('position').array;
  const out = new Float32Array(arr.length);
  out.set(arr);
  g.dispose();
  return out;
}

export function makeBoxPositions(w: number, d: number, h: number): Float32Array {
  const g = new BoxGeometry(w, d, h);
  const out = toZUpPositions(g, false);
  g.dispose();
  return out;
}

export function makeCylinderPositions(diameter: number, height: number, segs = 64): Float32Array {
  const g = new CylinderGeometry(diameter / 2, diameter / 2, height, segs);
  const out = toZUpPositions(g, true);
  g.dispose();
  return out;
}

export function makeSpherePositions(diameter: number): Float32Array {
  const g = new SphereGeometry(diameter / 2, 32, 24);
  const out = toZUpPositions(g, false);
  g.dispose();
  return out;
}

/** Watertight Z-up revolved keychain ring with exact ID, OD, thickness, and circular top fillet. */
export function makeKeychainRingPositions(id: number, od: number, thickness: number, topFillet: number, segs = 72): Float32Array {
  const ri = Math.max(1, Math.min(id / 2, od / 2 - 0.6));
  const ro = Math.max(ri + 0.6, od / 2);
  const w = ro - ri;
  const h = Math.max(0.8, thickness);
  const ft = Math.max(0, Math.min(topFillet, w / 2 - 0.05, h - 0.1));
  const pts: Vector2[] = [];
  const arcSteps = 10;

  // Bottom inner -> bottom outer
  pts.push(new Vector2(ri, 0));
  pts.push(new Vector2(ro, 0));

  // Outer wall up to top-outer fillet
  if (ft > 0.05) {
    for (let i = 0; i <= arcSteps; i++) {
      const a = (i / arcSteps) * (Math.PI / 2);
      pts.push(new Vector2(ro - ft + Math.cos(a) * ft, h - ft + Math.sin(a) * ft));
    }
    // Top-inner fillet
    for (let i = 0; i <= arcSteps; i++) {
      const a = Math.PI / 2 + (i / arcSteps) * (Math.PI / 2);
      pts.push(new Vector2(ri + ft + Math.cos(a) * ft, h - ft + Math.sin(a) * ft));
    }
  } else {
    pts.push(new Vector2(ro, h));
    pts.push(new Vector2(ri, h));
  }
  // Close back to bottom inner
  pts.push(new Vector2(ri, 0));

  const g = new LatheGeometry(pts, segs);
  // LatheGeometry revolves around Y; rotate +90deg around X so ring axis is Z-up
  const out = toZUpPositions(g, true);
  g.dispose();
  return out;
}

export function addPlateVolume(
  name: string,
  positions: Float32Array,
  opts: {
    target?: SceneObject | null;
    role?: 'negative';
    sliceRole?: 'normal' | 'blocker' | 'enforcer' | 'modifier';
    sliceSettings?: Record<string, number | string | boolean>;
    zOffsetFromTargetBottom?: number;
  } = {},
) {
  const s = useSceneStore.getState();
  const faceColors = new Uint16Array(positions.length / 9);
  const obj = createObject(name, positions, faceColors, { kind: 'primitive' }, 'beside', s.objects);

  if (opts.target) {
    const tb = worldBox(opts.target);
    const cx = (tb.min.x + tb.max.x) / 2;
    const cy = (tb.min.y + tb.max.y) / 2;
    const ob = obj.geometry.boundingBox;
    const halfH = ob ? (ob.max.z - ob.min.z) / 2 : 0;
    const cz = opts.zOffsetFromTargetBottom != null
      ? tb.min.z + opts.zOffsetFromTargetBottom + halfH
      : (tb.min.z + tb.max.z) / 2;
    obj.position = [cx, cy, cz];
  } else {
    const ob = obj.geometry.boundingBox;
    const zLift = ob ? -ob.min.z : 0;
    const st = useSlicerStore.getState();
    const [ox, oy] = plateOrigin(st.activePlate, st.printer());
    obj.position = [ox, oy, zLift];
  }

  if (opts.role) obj.role = opts.role;
  if (opts.sliceRole || opts.sliceSettings) {
    obj.slice = {
      ...(opts.sliceRole ? { role: opts.sliceRole } : {}),
      ...(opts.sliceSettings ? { settings: opts.sliceSettings } : {}),
    };
  }
  s.addObjects(`Add ${name}`, [obj]);
  useSlicerStore.getState().set({ selected: obj.id });
  return obj;
}

function centerAllOnBed() {
  const s = useSceneStore.getState();
  const parts = s.objects.filter((o) => o.visible);
  if (!parts.length) return;
  const b = boxOf(parts);
  const cx = (b.min.x + b.max.x) / 2;
  const cy = (b.min.y + b.max.y) / 2;
  s.apply('Centre on bed', {
    objects: s.objects.map((o) => (o.visible ? { ...o, position: [o.position[0] - cx, o.position[1] - cy, o.position[2]] } : o)),
  });
}

export function cloneObject(o: SceneObject) {
  const s = useSceneStore.getState();
  const b = worldBox(o);
  const dx = Math.max(10, b.max.x - b.min.x + 8);
  const copy: SceneObject = {
    ...o,
    id: newId(),
    name: `${o.name} copy`,
    geometry: o.geometry.clone(),
    faceColors: o.faceColors.slice(),
    position: [o.position[0] + dx, o.position[1], o.position[2]],
    rotation: [...o.rotation] as Vec3,
    scale: [...o.scale] as Vec3,
    slice: o.slice ? { ...o.slice, settings: o.slice.settings ? { ...o.slice.settings } : undefined, paint: o.slice.paint ? o.slice.paint.slice() : undefined } : undefined,
  };
  s.addObjects(`Clone ${o.name}`, [copy]);
  useSlicerStore.getState().set({ selected: copy.id });
}

/** Bambu's alignment gizmo for whole objects: align X / Y min, centre, max (2+ objects), distribute (3+). */
export function AlignRow({ onDone }: { onDone?: () => void }) {
  const btn = 'rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink hover:bg-surface-3 disabled:opacity-35';
  const three = plateCmd.canDistribute();
  const run = (f: () => void) => () => { f(); onDone?.(); };
  return (
    <div className="flex flex-col gap-1 px-2 py-1 text-[11px] text-muted" data-testid="align-row">
      {(['x', 'y'] as const).map((ax) => (
        <div key={ax} className="flex items-center gap-1">
          <span className="mr-auto font-mono uppercase">Align {ax}</span>
          <button type="button" className={btn} data-testid={`align-${ax}-min`} onClick={run(() => plateCmd.alignObjects(`${ax}_min`))}>Min</button>
          <button type="button" className={btn} data-testid={`align-${ax}-center`} onClick={run(() => plateCmd.alignObjects(`${ax}_center`))}>Centre</button>
          <button type="button" className={btn} data-testid={`align-${ax}-max`} onClick={run(() => plateCmd.alignObjects(`${ax}_max`))}>Max</button>
          <button type="button" className={btn} data-testid={`distribute-${ax}`} disabled={!three} title="Needs 3 or more objects" onClick={run(() => plateCmd.distributeObjects(ax))}>Distribute</button>
        </div>
      ))}
    </div>
  );
}

interface QuickModalState {
  kind: 'nfc' | 'keychain' | 'per-object';
  targetId: string | null;
}

export function PlateContextMenu({ menu, onClose }: { menu: PlateMenuState | null; onClose: () => void }) {
  const objects = useSceneStore((s) => s.objects);
  const [modal, setModal] = useState<QuickModalState | null>(null);

  // NFC cutout form state
  const [nfcDia, setNfcDia] = useState(25);
  const [nfcH, setNfcH] = useState(1.0);
  const [nfcMarginXY, setNfcMarginXY] = useState(0.2);
  const [nfcMarginZ, setNfcMarginZ] = useState(0.2);
  const [nfcCover, setNfcCover] = useState(0.6);

  // Keychain ring form state
  const [kcId, setKcId] = useState(22);
  const [kcOd, setKcOd] = useState(30);
  const [kcThick, setKcThick] = useState(4.0);
  const [kcFillet, setKcFillet] = useState(1.2);

  // Per-object settings form state
  const [poInfill, setPoInfill] = useState('');
  const [poWalls, setPoWalls] = useState('');
  const [poTop, setPoTop] = useState('');
  const [poBottom, setPoBottom] = useState('');
  const [poSupport, setPoSupport] = useState<'inherit' | 'on' | 'off'>('inherit');

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu, onClose]);

  const obj = menu?.objectId ? objects.find((o) => o.id === menu.objectId) ?? null : null;
  const selectedIds = useSceneStore((s) => s.selectedIds);
  const multi = obj && selectedIds.includes(obj.id) ? selectedIds.length : 0;
  const hasNegatives = objects.some((o) => o.visible && o.role === 'negative');

  const openPerObject = (o: SceneObject) => {
    const st = o.slice?.settings ?? {};
    setPoInfill(st.infill_sparse_density != null ? String(st.infill_sparse_density) : '');
    setPoWalls(st.wall_line_count != null ? String(st.wall_line_count) : '');
    setPoTop(st.top_layers != null ? String(st.top_layers) : '');
    setPoBottom(st.bottom_layers != null ? String(st.bottom_layers) : '');
    setPoSupport(st.support_enable === true ? 'on' : st.support_enable === false ? 'off' : 'inherit');
    setModal({ kind: 'per-object', targetId: o.id });
    onClose();
  };

  const itemCls = 'flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-[12.5px] text-ink hover:bg-surface-3 disabled:opacity-40';
  const sepCls = 'my-1 h-px bg-line';

  return (
    <>
      {menu && (
        <div className="fixed inset-0 z-40" onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
          <div
            role="menu"
            className="fixed z-50 w-64 max-h-[82vh] overflow-y-auto rounded-ui border border-line bg-surface/95 p-1.5 shadow-2xl backdrop-blur"
            style={{
              left: Math.min(menu.x, window.innerWidth - 270),
              top: Math.min(menu.y, window.innerHeight - 420),
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {obj ? (
              <>
                <div className="mb-1 flex items-center justify-between px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-muted">
                  <span className="truncate">{obj.name}</span>
                  <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] text-accent-hi">
                    {obj.role === 'negative' ? 'Negative' : obj.slice?.role ?? 'Part'}
                  </span>
                </div>

                <button type="button" className={itemCls} onClick={() => { cloneObject(obj); onClose(); }}>
                  <span>Clone / Duplicate</span><span className="text-[11px] text-faint">Copy</span>
                </button>
                <button type="button" className={itemCls} onClick={() => {
                  const b = worldBox(obj);
                  const cx = (b.min.x + b.max.x) / 2, cy = (b.min.y + b.max.y) / 2;
                  // centre of the plate the object is on (it used to jump to plate 01)
                  const st = useSlicerStore.getState();
                  const [ox, oy] = plateOrigin(objectPlateIndex(obj, st.plates, st.printer()), st.printer());
                  useSceneStore.getState().updateObject('Centre object', obj.id, { position: [obj.position[0] - cx + ox, obj.position[1] - cy + oy, obj.position[2]] });
                  onClose();
                }}>
                  <span>Centre on bed</span>
                </button>
                <button type="button" className={itemCls} onClick={() => {
                  const b = worldBox(obj);
                  useSceneStore.getState().updateObject('Drop to bed', obj.id, { position: [obj.position[0], obj.position[1], obj.position[2] - b.min.z] });
                  onClose();
                }}>
                  <span>Drop to bed (Z = 0)</span>
                </button>

                <div className="flex items-center gap-1 px-2 py-1 text-[11px] text-muted">
                  <span className="mr-auto">Rotate 90°</span>
                  {(['X', 'Y', 'Z'] as const).map((ax, i) => (
                    <button key={ax} type="button" className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-ink hover:bg-surface-3" onClick={() => {
                      // a quarter turn about the world axis, then back onto the plate
                      const axis = new Vector3(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0);
                      const q = new Quaternion().setFromAxisAngle(axis, Math.PI / 2)
                        .multiply(new Quaternion().setFromEuler(new Euler(obj.rotation[0], obj.rotation[1], obj.rotation[2], 'XYZ')));
                      const e = new Euler().setFromQuaternion(q, 'XYZ');
                      const turned = droppedToGrid({ ...obj, rotation: [e.x, e.y, e.z] });
                      useSceneStore.getState().updateObject(`Rotate ${ax} 90°`, obj.id, { rotation: turned.rotation, position: turned.position });
                    }}>{ax}</button>
                  ))}
                </div>
                <div className="flex items-center gap-1 px-2 py-1 text-[11px] text-muted">
                  <span className="mr-auto">Mirror</span>
                  {(['X', 'Y', 'Z'] as const).map((ax, i) => (
                    <button key={ax} type="button" className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-ink hover:bg-surface-3" onClick={() => {
                      const sc: Vec3 = [...obj.scale];
                      sc[i]! *= -1;
                      useSceneStore.getState().updateObject(`Mirror ${ax}`, obj.id, { scale: sc });
                    }}>{ax}</button>
                  ))}
                </div>

                <button type="button" className={itemCls} onClick={() => {
                  useSceneStore.getState().select([obj.id]);
                  void splitIntoParts();
                  onClose();
                }}>
                  <span>Split to objects (parts)</span>
                </button>
                <button type="button" className={itemCls} data-testid="ctx-fill-holes" onClick={() => { void fillHolesSelected(obj); onClose(); }}>
                  <span>Fill holes (make watertight)</span>
                </button>
                <button type="button" className={itemCls} data-testid="ctx-replace-stl" onClick={() => { plateCmd.pickAndReplace(obj); onClose(); }}>
                  <span>Replace with STL…</span>
                </button>
                <button type="button" className={itemCls} data-testid="ctx-scale-fit" onClick={() => { if (!useSceneStore.getState().selectedIds.includes(obj.id)) useSceneStore.getState().select([obj.id]); plateCmd.scaleToPrintVolume(); onClose(); }}>
                  <span>Scale to print volume</span>
                </button>
                <button type="button" className={itemCls} onClick={() => { if (!useSceneStore.getState().selectedIds.includes(obj.id)) useSceneStore.getState().select([obj.id]); plateCmd.copySelection(); onClose(); }}>
                  <span>Copy</span><span className="text-[11px] text-faint">Ctrl+C</span>
                </button>
                {plateCmd.clipboardCount() > 0 && (
                  <button type="button" className={itemCls} onClick={() => { plateCmd.pasteClipboard(); onClose(); }}>
                    <span>Paste</span><span className="text-[11px] text-faint">Ctrl+V</span>
                  </button>
                )}
                {multi >= 2 && (
                  <>
                    <div className={sepCls} />
                    <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">{multi} objects selected</div>
                    <button type="button" className={itemCls} data-testid="ctx-merge" onClick={() => { plateCmd.mergeSelected(); onClose(); }}>
                      <span>Assemble into one object</span>
                    </button>
                    <AlignRow onDone={onClose} />
                  </>
                )}

                <div className={sepCls} />
                <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">Add Helper / Cutout</div>

                <button type="button" className={itemCls} onClick={() => { setModal({ kind: 'nfc', targetId: obj.id }); onClose(); }}>
                  <span>+ Negative: NFC Cutout (25×1 + 0.2)…</span>
                </button>
                <button type="button" className={itemCls} onClick={() => {
                  addPlateVolume('Negative Box', makeBoxPositions(20, 20, 20), { target: obj, role: 'negative' });
                  onClose();
                }}>
                  <span>+ Negative Part (Box)</span>
                </button>
                <button type="button" className={itemCls} onClick={() => {
                  addPlateVolume('Support Blocker', makeBoxPositions(20, 20, 20), { target: obj, sliceRole: 'blocker' });
                  useAppStore.getState().setReady('Added Support Blocker — drag or scale it over areas to block supports.');
                  onClose();
                }}>
                  <span className="text-[#ff7b8a]">+ Support Blocker</span>
                </button>
                <button type="button" className={itemCls} onClick={() => {
                  addPlateVolume('Support Enforcer', makeBoxPositions(20, 20, 20), { target: obj, sliceRole: 'enforcer' });
                  useAppStore.getState().setReady('Added Support Enforcer — supports will be forced inside this box.');
                  onClose();
                }}>
                  <span className="text-[#2ec4b6]">+ Support Enforcer</span>
                </button>
                <button type="button" className={itemCls} onClick={() => {
                  addPlateVolume('Modifier Mesh', makeBoxPositions(20, 20, 20), { target: obj, sliceRole: 'modifier', sliceSettings: { infill_sparse_density: 40, wall_line_count: 4 } });
                  useAppStore.getState().setReady('Added Modifier Mesh (40% infill, 4 walls) — right-click it to edit settings.');
                  onClose();
                }}>
                  <span className="text-[#4cc9f0]">+ Modifier Mesh</span>
                </button>
                {hasNegatives && (
                  <button type="button" className={itemCls} onClick={() => { void applyNegatives(); onClose(); }}>
                    <span>Apply Negative Cutouts now</span>
                  </button>
                )}

                <div className={sepCls} />
                <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">Paint Supports &amp; Seam</div>

                <button type="button" className={itemCls} onClick={() => {
                  const n = paintOverhangs(obj.id, 45, 1);
                  useAppStore.getState().setReady(n ? `Auto-painted ${n.toLocaleString()} overhang faces (>45°) for support.` : 'No overhangs >45° found.');
                  onClose();
                }}>
                  <span>Auto-paint overhangs (&gt;45°)</span>
                </button>
                <button type="button" className={itemCls} onClick={() => {
                  useSceneStore.getState().select([obj.id]);
                  const app = useAppStore.getState();
                  app.setWorkspace('model');
                  app.setSidebarTab('paint');
                  onClose();
                }}>
                  <span>Paint Supports / Seam (Brush) ▸</span>
                </button>
                {obj.slice?.paint?.some((v) => v > 0) && (
                  <button type="button" className={itemCls} onClick={() => { clearPaint(obj.id, -1); onClose(); }}>
                    <span>Clear slicer paint</span>
                  </button>
                )}

                <div className={sepCls} />
                <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">Role &amp; Per-Object</div>

                <button type="button" className={itemCls} onClick={() => openPerObject(obj)}>
                  <span>Per-object settings…</span>
                  {obj.slice?.settings && Object.keys(obj.slice.settings).length > 0 && <span className="text-[10px] text-accent-hi">Active</span>}
                </button>
                <button type="button" className={itemCls} onClick={() => { useSliceDialogs.getState().open('layers'); onClose(); }}>
                  <span>Variable layer height…</span>
                </button>
                <button type="button" className={itemCls} onClick={() => {
                  const next = !obj.slice?.purge;
                  useSceneStore.getState().updateObject('Toggle purge into object', obj.id, { slice: { ...(obj.slice ?? {}), purge: next } });
                  onClose();
                }}>
                  <span>Purge into this object</span>
                  <span className="text-[11px] text-accent-hi">{obj.slice?.purge ? 'ON' : 'Off'}</span>
                </button>
                <div className="flex flex-wrap gap-1 px-2 py-1">
                  {([
                    ['Normal', undefined, 'normal'],
                    ['Negative', 'negative', undefined],
                    ['Blocker', undefined, 'blocker'],
                    ['Enforcer', undefined, 'enforcer'],
                    ['Modifier', undefined, 'modifier'],
                  ] as const).map(([label, role, sRole]) => (
                    <button key={label} type="button" className="rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[10.5px] text-ink hover:bg-surface-3" onClick={() => {
                      useSceneStore.getState().updateObject(`Set role ${label}`, obj.id, {
                        role,
                        slice: { ...(obj.slice ?? {}), role: sRole },
                      });
                      onClose();
                    }}>{label}</button>
                  ))}
                </div>

                <div className={sepCls} />
                <button type="button" className={`${itemCls} !text-err`} onClick={() => {
                  useSceneStore.getState().replaceObjects(`Delete ${obj.name}`, [obj.id], []);
                  useSlicerStore.getState().set({ selected: null });
                  onClose();
                }}>
                  <span>Delete</span><span className="text-[11px]">Del</span>
                </button>
              </>
            ) : (
              <>
                <div className="mb-1 px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-muted">Build Plate</div>
                {plateCmd.clipboardCount() > 0 && (
                  <button type="button" className={itemCls} onClick={() => { plateCmd.pasteClipboard(); onClose(); }}>
                    <span>Paste</span><span className="text-[11px] text-faint">Ctrl+V</span>
                  </button>
                )}
                <button type="button" className={itemCls} onClick={() => { setModal({ kind: 'nfc', targetId: null }); onClose(); }}>
                  <span>+ NFC Tag Cutout (25×1 + 0.2)…</span>
                </button>
                <button type="button" className={itemCls} onClick={() => { setModal({ kind: 'keychain', targetId: null }); onClose(); }}>
                  <span>+ Parametric Keychain Ring…</span>
                </button>
                <div className={sepCls} />
                <button type="button" className={itemCls} onClick={() => { addPlateVolume('Box 20mm', makeBoxPositions(20, 20, 20)); onClose(); }}>
                  <span>+ Add Box (20 mm)</span>
                </button>
                <button type="button" className={itemCls} onClick={() => { addPlateVolume('Cylinder 20mm', makeCylinderPositions(20, 20)); onClose(); }}>
                  <span>+ Add Cylinder (Ø20 mm)</span>
                </button>
                <button type="button" className={itemCls} onClick={() => { addPlateVolume('Sphere 20mm', makeSpherePositions(20)); onClose(); }}>
                  <span>+ Add Sphere (Ø20 mm)</span>
                </button>
                <div className={sepCls} />
                <button type="button" className={itemCls} onClick={() => { addPlateVolume('Support Blocker', makeBoxPositions(20, 20, 20), { sliceRole: 'blocker' }); onClose(); }}>
                  <span className="text-[#ff7b8a]">+ Add Support Blocker</span>
                </button>
                <button type="button" className={itemCls} onClick={() => { addPlateVolume('Support Enforcer', makeBoxPositions(20, 20, 20), { sliceRole: 'enforcer' }); onClose(); }}>
                  <span className="text-[#2ec4b6]">+ Add Support Enforcer</span>
                </button>
                <button type="button" className={itemCls} onClick={() => { addPlateVolume('Modifier Mesh', makeBoxPositions(20, 20, 20), { sliceRole: 'modifier', sliceSettings: { infill_sparse_density: 40 } }); onClose(); }}>
                  <span className="text-[#4cc9f0]">+ Add Modifier Mesh</span>
                </button>
                <div className={sepCls} />
                <button type="button" className={itemCls} onClick={() => { arrange(5); centerAllOnBed(); onClose(); }}>
                  <span>Arrange all objects</span>
                </button>
                <button type="button" className={itemCls} onClick={() => { centerAllOnBed(); onClose(); }}>
                  <span>Centre all on bed</span>
                </button>
                <button type="button" className={itemCls} onClick={() => {
                  const p = useSlicerStore.getState().printer();
                  const first = objects.find((o) => o.visible && o.role !== 'negative');
                  if (first) fillBed(first.id, { w: p.bed[0], d: p.bed[1], round: p.shape === 'elliptic' }, 5);
                  onClose();
                }}>
                  <span>Fill bed with copies</span>
                </button>
                <div className={sepCls} />
                <button type="button" className={`${itemCls} font-bold text-accent-hi`} onClick={() => { void runSlice(); onClose(); }}>
                  <span>Slice plate</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {modal?.kind === 'nfc' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={() => setModal(null)}>
          <div className="w-full max-w-sm rounded-[14px] border border-line bg-surface p-4 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <h3 className="m-0 mb-1 text-[15px] font-bold text-ink">NFC Tag Cutout (Negative Volume)</h3>
            <p className="m-0 mb-3 text-[12px] text-muted">
              Final pocket: <b className="font-mono text-ink">{(nfcDia + 2 * nfcMarginXY).toFixed(2)} mm</b> dia × <b className="font-mono text-ink">{(nfcH + nfcMarginZ).toFixed(2)} mm</b> high · Pause at Z = <b className="font-mono text-accent-hi">{(nfcCover + nfcH + nfcMarginZ).toFixed(2)} mm</b>
            </p>
            <div className="grid grid-cols-2 gap-2 text-[12px]">
              <label className="flex flex-col gap-1 text-muted">Tag Diameter (mm)
                <input type="number" step={0.5} value={nfcDia} onChange={(e) => setNfcDia(+e.target.value || 25)} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="flex flex-col gap-1 text-muted">Tag Thickness (mm)
                <input type="number" step={0.1} value={nfcH} onChange={(e) => setNfcH(+e.target.value || 1)} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="flex flex-col gap-1 text-muted">XY Margin / side (mm)
                <input type="number" step={0.05} value={nfcMarginXY} onChange={(e) => setNfcMarginXY(Math.max(0, +e.target.value || 0))} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="flex flex-col gap-1 text-muted">Z Margin (mm)
                <input type="number" step={0.05} value={nfcMarginZ} onChange={(e) => setNfcMarginZ(Math.max(0, +e.target.value || 0))} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="col-span-2 flex flex-col gap-1 text-muted">Bottom Cover Below Tag (mm)
                <input type="number" step={0.2} value={nfcCover} onChange={(e) => setNfcCover(Math.max(0, +e.target.value || 0))} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-[12.5px] font-semibold text-muted" onClick={() => setModal(null)}>Cancel</button>
              <button type="button" className="rounded-lg bg-accent px-3.5 py-1.5 text-[12.5px] font-semibold text-white" onClick={() => {
                const target = modal.targetId ? objects.find((x) => x.id === modal.targetId) ?? null : null;
                const d = nfcDia + 2 * nfcMarginXY;
                const h = nfcH + nfcMarginZ;
                addPlateVolume(`NFC Cutout ${d.toFixed(1)}×${h.toFixed(1)}`, makeCylinderPositions(d, h, 72), {
                  target,
                  role: 'negative',
                  zOffsetFromTargetBottom: nfcCover,
                });
                useAppStore.getState().setReady(`Added NFC Negative Cutout (${d.toFixed(1)}×${h.toFixed(1)} mm) at Z+${nfcCover.toFixed(1)} mm. Add a Pause at Z=${(nfcCover + h).toFixed(2)} mm in Preview to insert the tag.`);
                setModal(null);
              }}>Add NFC Cutout</button>
            </div>
          </div>
        </div>
      )}

      {modal?.kind === 'keychain' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={() => setModal(null)}>
          <div className="w-full max-w-sm rounded-[14px] border border-line bg-surface p-4 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <h3 className="m-0 mb-1 text-[15px] font-bold text-ink">Parametric Keychain Ring Maker</h3>
            <p className="m-0 mb-3 text-[12px] text-muted">
              Wall width: <b className="font-mono text-ink">{Math.max(0.6, (kcOd - kcId) / 2).toFixed(2)} mm</b> · Flat bottom for clean bed adhesion.
            </p>
            <div className="grid grid-cols-2 gap-2 text-[12px]">
              <label className="flex flex-col gap-1 text-muted">Inner Diameter — ID (mm)
                <input type="number" step={0.5} value={kcId} onChange={(e) => setKcId(Math.max(2, +e.target.value || 22))} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="flex flex-col gap-1 text-muted">Outer Diameter — OD (mm)
                <input type="number" step={0.5} value={kcOd} onChange={(e) => setKcOd(Math.max(4, +e.target.value || 30))} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="flex flex-col gap-1 text-muted">Thickness (mm)
                <input type="number" step={0.2} value={kcThick} onChange={(e) => setKcThick(Math.max(0.8, +e.target.value || 4))} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="flex flex-col gap-1 text-muted">Top Fillet Radius (mm)
                <input type="number" step={0.1} value={kcFillet} onChange={(e) => setKcFillet(Math.max(0, +e.target.value || 0))} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-[12.5px] font-semibold text-muted" onClick={() => setModal(null)}>Cancel</button>
              <button type="button" className="rounded-lg bg-accent px-3.5 py-1.5 text-[12.5px] font-semibold text-white" onClick={() => {
                const pos = makeKeychainRingPositions(kcId, kcOd, kcThick, kcFillet);
                addPlateVolume(`Keychain Ring ${kcId}×${kcOd}×${kcThick}`, pos);
                useAppStore.getState().setReady(`Added Keychain Ring (ID ${kcId} mm, OD ${kcOd} mm, Thick ${kcThick} mm, Top Fillet ${kcFillet} mm).`);
                setModal(null);
              }}>Create Ring</button>
            </div>
          </div>
        </div>
      )}

      {modal?.kind === 'per-object' && modal.targetId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={() => setModal(null)}>
          <div className="w-full max-w-sm rounded-[14px] border border-line bg-surface p-4 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <h3 className="m-0 mb-1 text-[15px] font-bold text-ink">Per-Object Slicer Settings</h3>
            <p className="m-0 mb-3 text-[12px] text-muted">Leave blank to inherit global plate settings.</p>
            <div className="grid grid-cols-2 gap-2 text-[12px]">
              <label className="flex flex-col gap-1 text-muted">Infill Density (%)
                <input type="number" placeholder="Global" value={poInfill} onChange={(e) => setPoInfill(e.target.value)} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="flex flex-col gap-1 text-muted">Wall Loops
                <input type="number" placeholder="Global" value={poWalls} onChange={(e) => setPoWalls(e.target.value)} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="flex flex-col gap-1 text-muted">Top Layers
                <input type="number" placeholder="Global" value={poTop} onChange={(e) => setPoTop(e.target.value)} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="flex flex-col gap-1 text-muted">Bottom Layers
                <input type="number" placeholder="Global" value={poBottom} onChange={(e) => setPoBottom(e.target.value)} className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-ink" />
              </label>
              <label className="col-span-2 flex flex-col gap-1 text-muted">Supports
                <select value={poSupport} onChange={(e) => setPoSupport(e.target.value as 'inherit' | 'on' | 'off')} className="rounded-md border border-line bg-surface-2 px-2 py-1 text-ink">
                  <option value="inherit">Inherit global</option>
                  <option value="on">Force ON for this object</option>
                  <option value="off">Force OFF for this object</option>
                </select>
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-[12.5px] font-semibold text-muted" onClick={() => setModal(null)}>Cancel</button>
              <button type="button" className="rounded-lg bg-accent px-3.5 py-1.5 text-[12.5px] font-semibold text-white" onClick={() => {
                const target = objects.find((x) => x.id === modal.targetId);
                if (target) {
                  const next: Record<string, number | string | boolean> = { ...(target.slice?.settings ?? {}) };
                  const setNum = (k: string, v: string) => { if (v.trim() === '') delete next[k]; else next[k] = Number(v); };
                  setNum('infill_sparse_density', poInfill);
                  setNum('wall_line_count', poWalls);
                  setNum('top_layers', poTop);
                  setNum('bottom_layers', poBottom);
                  if (poSupport === 'inherit') delete next.support_enable;
                  else next.support_enable = poSupport === 'on';
                  useSceneStore.getState().updateObject('Per-object settings', target.id, { slice: { ...(target.slice ?? {}), settings: next } });
                }
                setModal(null);
              }}>Save Overrides</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
