import { useEffect, useRef, useState } from 'react';
import { Vector3 } from 'three';
import { droppedToGrid, useSceneStore } from '../../store/useSceneStore';
import { useAppStore } from '../../store/useAppStore';
import { worldBox } from '../../scene/geometry';
import { createObject } from '../../scene/create';
import type { SceneObject, Vec3 } from '../../scene/types';
import { openFiles } from '../../loaders/openFiles';
import { stlToSoup } from '../../loaders/stlSoup';
import { splitIntoParts } from '../../features/meshTools/ops';
import { autoOrientSelected } from '../../features/prep/orient';
import { renderScad } from '../../features/scad/scad';
import { allFonts, fontById, fontFiles } from '../../features/tools/fonts';
import { imageToRegions } from '../../features/tools/imageShape';
import { svgToRegions } from '../../features/formats/svg';
import { kernel, kernelMesh } from '../../geometry/kernel';
import type { KernelMesh } from '../../geometry/protocol';
import type { Extrude2DArgs } from '../../geometry/kernelOps';
import { clearPaint, paintOverhangs } from '../extras/paintOps';
import { useSlicerStore, type SliceTool } from '../store';
import { flattenPlanes, layOnFace } from '../layOnFace';
import * as plateCmd from '../plateCommands';
import { autoEarPoints, invalidEars, withEars } from '../brimEars';
import {
  arrangeSinglePlate,
  centerOnPlate,
  estimateFillCapacity,
  fillPlateWithCopies,
  plateOrigin,
  printableCountOnPlate,
} from '../plates';
import {
  buildManualTreeStrut,
  spawnAutoTreeStruts,
  spawnSidePrintFins,
} from '../stabilizers';
import {
  applyPrintFinsPose,
  runPrintFins,
  runPrintFinsOrientations,
  type PrintFinsMaterial,
  type PrintFinsMode,
  type PrintFinsPose,
  type PrintFinsRunResult,
} from '../printfins/bridge';
import { presetOf } from '../store';
import { useSliceDialogs } from './dialogs';
import {
  addPlateVolume,
  cloneObject,
  makeBoxPositions,
  makeCylinderPositions,
  makeKeychainRingPositions,
  makeSpherePositions,
  AlignRow,
} from './PlateContextMenu';

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

/** Rotate an object so `worldNormal` points straight down and drop it on the plate (Bambu's Lay on Face rotation). */
export function layObjectOnNormal(o: SceneObject, worldNormal: Vector3) {
  if (worldNormal.lengthSq() < 0.25) return;
  layOnFace(o, worldNormal);
}

function centerObjectsOnBed(onlyId?: string | null) {
  const st = useSlicerStore.getState();
  centerOnPlate(st.activePlate, st.plates, st.printer(), onlyId);
}

type RoleChoice = 'normal' | 'negative' | 'blocker' | 'enforcer' | 'modifier';

function applyRoleToNewObject(obj: SceneObject, role: RoleChoice, target?: SceneObject | null) {
  if (target) {
    const tb = worldBox(target);
    const ob = worldBox(obj);
    const cx = (tb.min.x + tb.max.x) / 2;
    const cy = (tb.min.y + tb.max.y) / 2;
    const ox = (ob.min.x + ob.max.x) / 2;
    const oy = (ob.min.y + ob.max.y) / 2;
    const zTarget = role === 'normal' ? tb.max.z - ob.min.z : (tb.min.z + tb.max.z) / 2 - (ob.min.z + ob.max.z) / 2;
    obj.position = [obj.position[0] + cx - ox, obj.position[1] + cy - oy, obj.position[2] + zTarget];
  } else {
    const ob = worldBox(obj);
    const ox = (ob.min.x + ob.max.x) / 2;
    const oy = (ob.min.y + ob.max.y) / 2;
    const st = useSlicerStore.getState();
    const [px, py] = plateOrigin(st.activePlate, st.printer());
    obj.position = [obj.position[0] + px - ox, obj.position[1] + py - oy, obj.position[2] - ob.min.z];
  }
  if (role === 'negative') {
    obj.role = 'negative';
  } else if (role !== 'normal') {
    obj.slice = {
      role,
      ...(role === 'modifier' ? { settings: { infill_sparse_density: 40, wall_line_count: 4 } } : {}),
    };
  }
}

const STANDALONE_TEXT_SCAD = `
txt = "Mesh Studio";
fontname = "Liberation Sans:style=Bold";
size = 12;
depth = 2.0;
ar = len([for (c = txt) if (ord(c) >= 1536 && ord(c) <= 1791) 1]) > 0;
linear_extrude(height = depth)
  text(txt, size = size, font = fontname, halign = "center", valign = "center",
       direction = ar ? "rtl" : "ltr", script = ar ? "arabic" : "latin");
`;

/** Crisp Bambu/Orca-style 17px SVG icons. */
function ToolSvg({ kind }: { kind: string }) {
  const props = { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.85, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (kind) {
    case 'add-model':
      return <svg {...props}><path d="M12 3L4 7.5v9L12 21l8-4.5v-9L12 3z" /><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" /><path d="M18 16v5M15.5 18.5h5" strokeWidth={2.2} /></svg>;
    case 'add-plate':
      return <svg {...props}><rect x="3" y="3" width="13" height="13" rx="1.5" /><path d="M7.3 3v13M11.6 3v13M3 7.3h13M3 11.6h13" strokeWidth={1.3} /><path d="M18 14v7M14.5 17.5h7" strokeWidth={2.2} /></svg>;
    case 'add-obj':
      return <svg {...props}><rect x="3" y="3" width="12" height="12" rx="2" /><path d="M18 14v7M14.5 17.5h7" strokeWidth={2.2} /><path d="M7 7h4M7 11h4" /></svg>;
    case 'stabilizer':
      return <svg {...props}><path d="M12 3v17M4 20h16" /><path d="M12 7L5 20M12 7l7 13" /><path d="M12 13l-4 7M12 13l4 7" strokeWidth={1.4} /></svg>;
    case 'orient':
      return <svg {...props}><path d="M4 19h16" /><path d="M8 14l4-9 6 4-4 9-6-4z" /><path d="M5 7a4 4 0 0 1 3-3" /></svg>;
    case 'arrange':
      return <svg {...props}><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg>;
    case 'fill':
      return <svg {...props}><rect x="3" y="3" width="5" height="5" rx="0.8" /><rect x="9.5" y="3" width="5" height="5" rx="0.8" /><rect x="16" y="3" width="5" height="5" rx="0.8" /><rect x="3" y="9.5" width="5" height="5" rx="0.8" /><rect x="9.5" y="9.5" width="5" height="5" rx="0.8" /><rect x="16" y="9.5" width="5" height="5" rx="0.8" /><rect x="3" y="16" width="5" height="5" rx="0.8" /><rect x="9.5" y="16" width="5" height="5" rx="0.8" /><path d="M18.5 16v5M16 18.5h5" strokeWidth={2} /></svg>;
    case 'center':
      return <svg {...props}><circle cx="12" cy="12" r="3" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg>;
    case 'var-layer':
      return <svg {...props}><path d="M4 6h16M4 10h16M4 13.5h16M4 16.5h16M4 19h16" /></svg>;
    case 'move':
      return <svg {...props}><path d="M12 3v18M3 12h18" /><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" /></svg>;
    case 'rotate':
      return <svg {...props}><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></svg>;
    case 'scale':
      return <svg {...props}><rect x="3" y="11" width="10" height="10" rx="1" /><path d="M13 11l7-7M15 4h5v5" /></svg>;
    case 'lay':
      return <svg {...props}><path d="M3 20h18" /><path d="M7 14l5-9 6 3-5 9-6-3z" /><path d="M5 10l-1 4 4-1" /></svg>;
    case 'cut':
      return <svg {...props}><rect x="4" y="4" width="16" height="6" rx="1" /><rect x="4" y="14" width="16" height="6" rx="1" /><path d="M2 12h20" strokeDasharray="3 2" /></svg>;
    case 'mirror':
      return <svg {...props}><path d="M12 3v18" strokeDasharray="2 2" /><path d="M9 7l-5 5 5 5V7zM15 7l5 5-5 5V7z" /></svg>;
    case 'clone':
      return <svg {...props}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>;
    case 'split':
      return <svg {...props}><path d="M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4" /><path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4" /><path d="M12 2v20" strokeDasharray="2 2" /></svg>;
    case 'paint':
      return <svg {...props}><path d="M18.37 2.63L14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3z" /><path d="M9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7" /></svg>;
    case 'text':
      return <svg {...props}><path d="M4 6h12M10 6v14M7 20h6" /><path d="M16 14h5M18.5 14v6" /></svg>;
    case 'image':
      return <svg {...props}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="M21 15l-5-5L5 20" /></svg>;
    case 'measure':
      return <svg {...props}><path d="M3 17L17 3l4 4L7 21H3v-4z" /><path d="M13 7l2 2M9.5 10.5l2 2M6 14l2 2" /></svg>;
    case 'undo':
      return <svg {...props}><path d="M9 14L4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>;
    case 'redo':
      return <svg {...props}><path d="M15 14l5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></svg>;
    case 'align':
      return <svg {...props}><path d="M4 3v18" /><rect x="7" y="6" width="10" height="4" rx="1" /><rect x="7" y="14" width="6" height="4" rx="1" /></svg>;
    case 'ears':
      return <svg {...props}><rect x="7" y="7" width="10" height="10" rx="1" /><circle cx="7" cy="7" r="3" /><circle cx="17" cy="7" r="3" /><circle cx="7" cy="17" r="3" /><circle cx="17" cy="17" r="3" /></svg>;
    case 'delete':
      return <svg {...props}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" /></svg>;
    default:
      return null;
  }
}

export function SliceToolbar() {
  const view = useSlicerStore((s) => s.view);
  const selectedId = useSlicerStore((s) => s.selected);
  const tool = useSlicerStore((s) => s.tool);
  const addPlate = useSlicerStore((s) => s.addPlate);
  const setSlicer = useSlicerStore((s) => s.set);
  const objects = useSceneStore((s) => s.objects);
  const selected = objects.find((o) => o.id === selectedId) ?? null;
  const count = objects.filter((o) => o.visible && o.role !== 'negative').length;

  const [addOpen, setAddOpen] = useState(false);
  const [paintOpen, setPaintOpen] = useState(false);
  const [alignOpen, setAlignOpen] = useState(false);
  const addRef = useRef<HTMLDivElement>(null);
  const paintRef = useRef<HTMLDivElement>(null);
  const alignRef = useRef<HTMLDivElement>(null);
  const canUndo = useSceneStore((s) => s.past.length > 0);
  const canRedo = useSceneStore((s) => s.future.length > 0);
  const undoLabel = useSceneStore((s) => s.past.at(-1)?.label);
  const redoLabel = useSceneStore((s) => s.future.at(-1)?.label);
  const multiCount = useSceneStore((s) => s.selectedIds.length);

  useEffect(() => {
    if (!addOpen && !paintOpen && !alignOpen) return;
    const onDown = (e: MouseEvent) => {
      if (addOpen && addRef.current && !addRef.current.contains(e.target as Node)) setAddOpen(false);
      if (paintOpen && paintRef.current && !paintRef.current.contains(e.target as Node)) setPaintOpen(false);
      if (alignOpen && alignRef.current && !alignRef.current.contains(e.target as Node)) setAlignOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [addOpen, paintOpen, alignOpen]);

  if (view !== 'prepare') return null;

  const toggleTool = (t: SliceTool) => {
    if (tool === t) {
      setSlicer({ tool: 'select' });
      return;
    }
    if (t === 'cut' && selected) {
      const b = worldBox(selected);
      setSlicer({ tool: 'cut', cutZ: Number(((b.min.z + b.max.z) / 2).toFixed(2)) });
      return;
    }
    if (t === 'measure') {
      setSlicer({ tool: 'measure', measurePts: [] });
      return;
    }
    setSlicer({ tool: t });
  };

  const spawnAndMove = (
    name: string,
    positions: Float32Array,
    opts: {
      role?: 'negative';
      sliceRole?: 'normal' | 'blocker' | 'enforcer' | 'modifier';
      sliceSettings?: Record<string, number | string | boolean>;
    } = {},
  ) => {
    const obj = addPlateVolume(name, positions, { target: selected, ...opts });
    useSceneStore.getState().select([obj.id]);
    setSlicer({ selected: obj.id, tool: 'move' });
    setAddOpen(false);
  };

  const importModel = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.stl,.3mf,.obj,.step,.stp,.amf,.ply,.svg';
    input.onchange = () => {
      if (input.files?.length) void openFiles(input.files);
    };
    input.click();
  };

  const btnCls = (active = false, danger = false) =>
    `inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-ui-sm px-2 text-[11.5px] font-semibold transition-colors disabled:opacity-35 disabled:pointer-events-none ${
      active
        ? 'bg-accent text-white shadow-sm'
        : danger
          ? 'text-muted hover:bg-err/15 hover:text-err'
          : 'text-ink/85 hover:bg-surface-3 hover:text-ink'
    }`;

  const sep = <div className="mx-1 h-5 w-px bg-line" />;

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-line bg-page/90 px-3 py-1"
      data-testid="slice-tools-bar"
    >
      {/* Undo / Redo (Bambu Studio: Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y) */}
      <button type="button" className={btnCls()} disabled={!canUndo} onClick={plateCmd.undo} title={`Undo${undoLabel ? `: ${undoLabel}` : ''} (Ctrl+Z)`} data-testid="slice-undo">
        <ToolSvg kind="undo" />
      </button>
      <button type="button" className={btnCls()} disabled={!canRedo} onClick={plateCmd.redo} title={`Redo${redoLabel ? `: ${redoLabel}` : ''} (Ctrl+Y)`} data-testid="slice-redo">
        <ToolSvg kind="redo" />
      </button>

      {sep}

      {/* Group 1: Import, Add Plate & Add Objects */}
      <button type="button" className={btnCls()} onClick={importModel} title="Add 3D model (.stl, .3mf, .obj, .step, .svg)">
        <ToolSvg kind="add-model" />
        <span className="hidden xl:inline">Add</span>
      </button>

      <button type="button" className={btnCls()} onClick={addPlate} title="Add Build Plate (Bambu Studio multi-plate)" data-testid="toolbar-add-plate">
        <ToolSvg kind="add-plate" />
      </button>

      <div className="relative" ref={addRef}>
        <button
          type="button"
          className={btnCls(addOpen)}
          onClick={() => setAddOpen((v) => !v)}
          title="Add Support Blocker, Enforcer, Modifier, Negative Part, or Primitive"
          data-testid="toolbar-add-object"
        >
          <ToolSvg kind="add-obj" />
          <span className="text-[10px] opacity-80">▾</span>
        </button>
        {addOpen && (
          <div className="absolute left-0 top-9 z-50 w-60 rounded-ui border border-line-strong bg-surface/95 p-1.5 text-[12px] shadow-2xl backdrop-blur">
            <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">Support Blockers &amp; Enforcers</div>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[#ff7b8a] hover:bg-surface-3" onClick={() => spawnAndMove('Support Blocker', makeBoxPositions(20, 20, 20), { sliceRole: 'blocker' })}>
              <span>+ Support Blocker (Box)</span><span className="text-[10px] text-faint">20mm</span>
            </button>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[#ff7b8a] hover:bg-surface-3" onClick={() => spawnAndMove('Support Blocker Cyl', makeCylinderPositions(20, 20), { sliceRole: 'blocker' })}>
              <span>+ Support Blocker (Cylinder)</span><span className="text-[10px] text-faint">Ø20</span>
            </button>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[#ff7b8a] hover:bg-surface-3" onClick={() => spawnAndMove('Support Blocker Sphere', makeSpherePositions(20), { sliceRole: 'blocker' })}>
              <span>+ Support Blocker (Sphere)</span><span className="text-[10px] text-faint">Ø20</span>
            </button>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[#2ec4b6] hover:bg-surface-3" onClick={() => spawnAndMove('Support Enforcer', makeBoxPositions(20, 20, 20), { sliceRole: 'enforcer' })}>
              <span>+ Support Enforcer (Box)</span><span className="text-[10px] text-faint">20mm</span>
            </button>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[#2ec4b6] hover:bg-surface-3" onClick={() => spawnAndMove('Support Enforcer Cyl', makeCylinderPositions(20, 20), { sliceRole: 'enforcer' })}>
              <span>+ Support Enforcer (Cylinder)</span><span className="text-[10px] text-faint">Ø20</span>
            </button>

            <div className="my-1 h-px bg-line" />
            <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">Modifiers &amp; Negative Parts</div>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[#4cc9f0] hover:bg-surface-3" onClick={() => spawnAndMove('Modifier Box', makeBoxPositions(20, 20, 20), { sliceRole: 'modifier', sliceSettings: { infill_sparse_density: 40, wall_line_count: 4 } })}>
              <span>+ Modifier Mesh (Box)</span><span className="text-[10px] text-faint">40%</span>
            </button>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[#4cc9f0] hover:bg-surface-3" onClick={() => spawnAndMove('Modifier Cylinder', makeCylinderPositions(20, 20), { sliceRole: 'modifier', sliceSettings: { infill_sparse_density: 40, wall_line_count: 4 } })}>
              <span>+ Modifier Mesh (Cylinder)</span><span className="text-[10px] text-faint">Ø20</span>
            </button>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-warn hover:bg-surface-3" onClick={() => spawnAndMove('Negative Box', makeBoxPositions(20, 20, 20), { role: 'negative' })}>
              <span>+ Negative Cutout (Box)</span><span className="text-[10px] text-faint">Hole</span>
            </button>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-warn hover:bg-surface-3" onClick={() => spawnAndMove('Negative Cylinder', makeCylinderPositions(10, 20), { role: 'negative' })}>
              <span>+ Negative Cutout (Cylinder)</span><span className="text-[10px] text-faint">Ø10</span>
            </button>
            <button type="button" className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-warn hover:bg-surface-3" onClick={() => spawnAndMove('NFC Cutout', makeCylinderPositions(25.4, 1.4), { role: 'negative' })}>
              <span>+ NFC Tag Cutout</span><span className="text-[10px] text-faint">25×1mm</span>
            </button>

            <div className="my-1 h-px bg-line" />
            <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">Primitives</div>
            <div className="grid grid-cols-2 gap-1 px-1 py-0.5">
              <button type="button" className="rounded-md border border-line bg-surface-2 px-2 py-1 text-left text-[11.5px] hover:bg-surface-3" onClick={() => spawnAndMove('Box', makeBoxPositions(25, 25, 25))}>Box</button>
              <button type="button" className="rounded-md border border-line bg-surface-2 px-2 py-1 text-left text-[11.5px] hover:bg-surface-3" onClick={() => spawnAndMove('Cylinder', makeCylinderPositions(25, 25))}>Cylinder</button>
              <button type="button" className="rounded-md border border-line bg-surface-2 px-2 py-1 text-left text-[11.5px] hover:bg-surface-3" onClick={() => spawnAndMove('Sphere', makeSpherePositions(25))}>Sphere</button>
              <button type="button" className="rounded-md border border-line bg-surface-2 px-2 py-1 text-left text-[11.5px] hover:bg-surface-3" onClick={() => spawnAndMove('Keychain Ring', makeKeychainRingPositions(22, 30, 4, 1.2))}>Ring</button>
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        className={btnCls()}
        disabled={!selected}
        onClick={() => {
          if (!selected) return;
          useSceneStore.getState().select([selected.id]);
          autoOrientSelected();
        }}
        title="Auto-Orient selected object for minimum overhangs"
      >
        <ToolSvg kind="orient" />
      </button>

      <button
        type="button"
        className={btnCls()}
        disabled={!count}
        onClick={() => {
          const st = useSlicerStore.getState();
          const ensurePlate = (idx: number) => {
            while (useSlicerStore.getState().plates.length <= idx) {
              useSlicerStore.getState().addPlate();
            }
          };
          const r = arrangeSinglePlate(st.activePlate, st.plates, st.printer(), 6, ensurePlate);
          if (r.arranged > 0) {
            setSlicer({ stale: true });
            useAppStore.getState().setReady(
              r.platesUsed > 1
                ? `Arranged ${r.arranged} objects collision-free across ${r.platesUsed} plates.`
                : `Arranged ${r.arranged} objects collision-free (6 mm gap).`,
            );
          }
        }}
        title="Arrange active build plate — collision-free with auto-overflow to extra plates (A)"
      >
        <ToolSvg kind="arrange" />
      </button>

      <button
        type="button"
        className={btnCls(tool === 'fill')}
        disabled={!selected}
        onClick={() => toggleTool('fill')}
        title="Fill Bed — fill plate with max copies or exact number N (collision-free)"
        data-testid="slice-tool-fill"
      >
        <ToolSvg kind="fill" />
        <span className="hidden xl:inline">Fill Bed</span>
      </button>

      <button
        type="button"
        className={btnCls()}
        disabled={!count && !selected}
        onClick={() => centerObjectsOnBed(selected?.id)}
        title={selected ? `Centre "${selected.name}" on bed` : 'Centre all objects on bed'}
      >
        <ToolSvg kind="center" />
      </button>

      <button
        type="button"
        className={btnCls()}
        disabled={!count}
        onClick={() => useSliceDialogs.getState().open('layers')}
        title="Variable Layer Height"
      >
        <ToolSvg kind="var-layer" />
      </button>

      {sep}

      {/* Group 2: Transform (works on models AND blockers, modifiers, text, images) */}
      <button type="button" className={btnCls(tool === 'move')} disabled={!selected} onClick={() => toggleTool('move')} title="Move (M) — 3D XYZ gizmo + exact mm" data-testid="slice-tool-move">
        <ToolSvg kind="move" />
      </button>
      <button type="button" className={btnCls(tool === 'rotate')} disabled={!selected} onClick={() => toggleTool('rotate')} title="Rotate (R) — 3D rotation rings + exact degrees" data-testid="slice-tool-rotate">
        <ToolSvg kind="rotate" />
      </button>
      <button type="button" className={btnCls(tool === 'scale')} disabled={!selected} onClick={() => toggleTool('scale')} title="Scale (S) — 3D scale handles + exact mm / %" data-testid="slice-tool-scale">
        <ToolSvg kind="scale" />
      </button>
      <button type="button" className={btnCls(tool === 'lay')} disabled={!selected} onClick={() => toggleTool('lay')} title="Lay on Face (F) — click a highlighted face to put it on the plate" data-testid="slice-tool-lay">
        <ToolSvg kind="lay" />
      </button>
      <button type="button" className={btnCls(tool === 'cut')} disabled={!selected} onClick={() => toggleTool('cut')} title="Cut (C) — slice object horizontally at Z height" data-testid="slice-tool-cut">
        <ToolSvg kind="cut" />
      </button>
      <button type="button" className={btnCls(tool === 'mirror')} disabled={!selected} onClick={() => toggleTool('mirror')} title="Mirror along X, Y, or Z" data-testid="slice-tool-mirror">
        <ToolSvg kind="mirror" />
      </button>
      <button type="button" className={btnCls(tool === 'ears')} disabled={!selected} onClick={() => toggleTool('ears')} title="Brim Ears — add brim ears at sharp corners of the first layer" data-testid="slice-tool-ears">
        <ToolSvg kind="ears" />
      </button>
      <div className="relative" ref={alignRef}>
        <button type="button" className={btnCls(alignOpen)} disabled={multiCount < 2} onClick={() => setAlignOpen((v) => !v)} title="Align / distribute selected objects (Ctrl+click to select several)" data-testid="slice-tool-align">
          <ToolSvg kind="align" />
        </button>
        {alignOpen && multiCount >= 2 && (
          <div className="absolute left-0 top-9 z-50 w-72 rounded-ui border border-line-strong bg-surface/95 p-1.5 text-[12px] shadow-2xl backdrop-blur">
            <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">Align {multiCount} objects</div>
            <AlignRow />
          </div>
        )}
      </div>
      <button
        type="button"
        className={btnCls()}
        disabled={!selected}
        onClick={() => { if (selected) cloneObject(selected); }}
        title="Clone / Duplicate (Ctrl+D)"
        data-testid="slice-tool-clone"
      >
        <ToolSvg kind="clone" />
      </button>
      <button
        type="button"
        className={btnCls()}
        disabled={!selected}
        onClick={() => {
          if (!selected) return;
          useSceneStore.getState().select([selected.id]);
          void splitIntoParts();
        }}
        title="Split into separate parts"
      >
        <ToolSvg kind="split" />
      </button>

      {sep}

      {/* Group 3: Paint, Text, Image/SVG, Measure, Delete */}
      <div className="relative" ref={paintRef}>
        <button
          type="button"
          className={btnCls(paintOpen)}
          disabled={!selected}
          onClick={() => setPaintOpen((v) => !v)}
          title="Support & Seam Painting"
        >
          <ToolSvg kind="paint" />
        </button>
        {paintOpen && selected && (
          <div className="absolute left-0 top-9 z-50 w-56 rounded-ui border border-line-strong bg-surface/95 p-1.5 text-[12px] shadow-2xl backdrop-blur">
            <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">Support &amp; Seam Paint</div>
            <button type="button" className="flex w-full items-center rounded-md px-2 py-1.5 text-left hover:bg-surface-3" onClick={() => {
              const n = paintOverhangs(selected.id, 45, 1);
              useAppStore.getState().setReady(n ? `Auto-painted ${n.toLocaleString()} overhang faces (>45°).` : 'No overhangs >45° found.');
              setPaintOpen(false);
            }}>
              Auto-paint overhangs (&gt;45°)
            </button>
            <button type="button" className="flex w-full items-center rounded-md px-2 py-1.5 text-left hover:bg-surface-3" onClick={() => {
              useSceneStore.getState().select([selected.id]);
              const app = useAppStore.getState();
              app.setWorkspace('model');
              app.setSidebarTab('paint');
              setPaintOpen(false);
            }}>
              Open Brush Paint (Model tab) ▸
            </button>
            {selected.slice?.paint?.some((v) => v > 0) && (
              <button type="button" className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-err hover:bg-err/15" onClick={() => { clearPaint(selected.id, -1); setPaintOpen(false); }}>
                Clear slicer paint
              </button>
            )}
          </div>
        )}
      </div>

      <button type="button" className={btnCls(tool === 'text')} onClick={() => toggleTool('text')} title="Add 3D Text (T) — movable, scalable, positive or cutout" data-testid="slice-tool-text">
        <ToolSvg kind="text" />
      </button>

      <button type="button" className={btnCls(tool === 'image')} onClick={() => toggleTool('image')} title="Add 3D Image / SVG Logo — movable, scalable, positive or cutout" data-testid="slice-tool-image">
        <ToolSvg kind="image" />
      </button>

      <button type="button" className={btnCls(tool === 'stabilizer')} onClick={() => toggleTool('stabilizer')} title="PrintFins & Manual Tree Struts — breakaway stabilizers for tall or tilted parts" data-testid="slice-tool-stabilizer">
        <ToolSvg kind="stabilizer" />
        <span className="hidden xl:inline">Fins / Struts</span>
      </button>

      <button type="button" className={btnCls(tool === 'measure')} disabled={!count && !selected} onClick={() => toggleTool('measure')} title="Measure distance between two points (U)" data-testid="slice-tool-measure">
        <ToolSvg kind="measure" />
      </button>

      {sep}

      <button
        type="button"
        className={btnCls(false, true)}
        disabled={!selected}
        onClick={() => {
          if (!selected) return;
          useSceneStore.getState().replaceObjects(`Delete ${selected.name}`, [selected.id], []);
          setSlicer({ selected: null, tool: 'select' });
        }}
        title="Delete selected object (Del)"
        data-testid="slice-tool-delete"
      >
        <ToolSvg kind="delete" />
      </button>

      {selected && (
        <span className="ml-auto hidden items-center gap-1.5 text-[11px] text-muted md:inline-flex">
          <span className="max-w-[160px] truncate font-semibold text-ink">{selected.name}</span>
          <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-accent-hi">
            {selected.role === 'negative' ? 'Negative' : selected.slice?.role ?? 'Part'}
          </span>
        </span>
      )}
    </div>
  );
}

/** Floating precision popover (top-left of the Slice canvas) for Move, Rotate, Scale, Lay on Face, Cut, Mirror, Text, Image, Measure. */
export function SliceToolPopover() {
  const view = useSlicerStore((s) => s.view);
  const tool = useSlicerStore((s) => s.tool);
  const selectedId = useSlicerStore((s) => s.selected);
  const cutZ = useSlicerStore((s) => s.cutZ);
  const measurePts = useSlicerStore((s) => s.measurePts);
  const setSlicer = useSlicerStore((s) => s.set);
  const selected = useSceneStore((s) => s.objects.find((x) => x.id === selectedId) ?? null);
  const layMode = useSlicerStore((s) => s.layMode);
  const setLayMode = (layMode: 'hull' | 'triangle') => useSlicerStore.getState().set({ layMode });
  const layTooSmall = tool === 'lay' && layMode === 'hull' && !!selected && flattenPlanes(selected).tooSmall;

  const [uniformScale, setUniformScale] = useState(true);
  const [cutKeep, setCutKeep] = useState<'both' | 'upper' | 'lower'>('both');
  const [cutLayFlat, setCutLayFlat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Add Text state
  const fonts = allFonts();
  const [txtValue, setTxtValue] = useState('Mesh Studio');
  const [txtFont, setTxtFont] = useState(fonts[0]?.id ?? 'sans-bold');
  const [txtSize, setTxtSize] = useState(14);
  const [txtDepth, setTxtDepth] = useState(2.0);
  const [txtRole, setTxtRole] = useState<RoleChoice>('normal');

  // Add Image / SVG state
  const [imgFile, setImgFile] = useState<File | null>(null);
  const [imgWidth, setImgWidth] = useState(40);
  const [imgDepth, setImgDepth] = useState(2.0);
  const [imgThresh, setImgThresh] = useState(128);
  const [imgInvert, setImgInvert] = useState(false);
  const [imgRole, setImgRole] = useState<RoleChoice>('normal');

  // PrintFins & Manual Tree Struts state
  const [stabTab, setStabTab] = useState<'printfins' | 'side' | 'tree'>('printfins');
  const [pfMode, setPfMode] = useState<PrintFinsMode>('auto');
  const [pfMat, setPfMat] = useState<PrintFinsMaterial>('pla');
  const [pfThresh, setPfThresh] = useState(45);
  const [pfSway, setPfSway] = useState(true);
  const [pfBedPad, setPfBedPad] = useState(true);
  const [pfLast, setPfLast] = useState<PrintFinsRunResult | null>(null);
  const [pfPoses, setPfPoses] = useState<PrintFinsPose[]>([]);
  const [finCount, setFinCount] = useState<2 | 4>(2);
  const [finHeightPct, setFinHeightPct] = useState(78);
  const [finReach, setFinReach] = useState(18);
  const [finThick, setFinThick] = useState(1.0);
  const [finGap, setFinGap] = useState(0.25);
  const [finTines, setFinTines] = useState(true);
  const [treeHeight, setTreeHeight] = useState(76.2); // 3 inch default
  const [treeCount, setTreeCount] = useState<2 | 4>(2);
  const [treeBracePct, setTreeBracePct] = useState(78);
  const [treeGap, setTreeGap] = useState(0.2);

  // Fill Bed / Copies state
  const [fillCount, setFillCount] = useState(4);
  const [fillSpacing, setFillSpacing] = useState(6);
  const [fillRotate, setFillRotate] = useState(true);
  const [fillAutoPlates, setFillAutoPlates] = useState(true);

  if (view !== 'prepare' || tool === 'select') return null;
  if (!selected && tool !== 'text' && tool !== 'image' && tool !== 'measure' && tool !== 'stabilizer') return null;

  const close = () => {
    setErr(null);
    setSlicer({ tool: 'select' });
  };

  const box = selected ? worldBox(selected) : null;
  const size = box ? [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z] : [0, 0, 0];
  const center = box ? [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.min.z] : [0, 0, 0];

  const setAxisPos = (axis: 0 | 1 | 2, val: number) => {
    if (!selected || !Number.isFinite(val)) return;
    const cur = center[axis]!;
    const delta = val - cur;
    const pos: Vec3 = [...selected.position];
    pos[axis] = pos[axis]! + delta;
    useSceneStore.getState().updateObject('Move', selected.id, { position: pos });
  };

  const setAxisRotDeg = (axis: 0 | 1 | 2, deg: number) => {
    if (!selected || !Number.isFinite(deg)) return;
    const rot: Vec3 = [...selected.rotation];
    rot[axis] = deg * DEG2RAD;
    useSceneStore.getState().updateObject('Rotate', selected.id, { rotation: rot });
  };

  const bumpRotDeg = (axis: 0 | 1 | 2, deltaDeg: number) => {
    if (!selected) return;
    const rot: Vec3 = [...selected.rotation];
    rot[axis] = rot[axis]! + deltaDeg * DEG2RAD;
    useSceneStore.getState().updateObject(`Rotate ${['X', 'Y', 'Z'][axis]}`, selected.id, { rotation: rot });
  };

  const setAxisSizeMm = (axis: 0 | 1 | 2, mm: number) => {
    if (!selected || !Number.isFinite(mm) || mm <= 0.1) return;
    const curMm = Math.max(0.01, size[axis]!);
    const ratio = mm / curMm;
    const sc: Vec3 = uniformScale
      ? [selected.scale[0] * ratio, selected.scale[1] * ratio, selected.scale[2] * ratio]
      : (selected.scale.map((v, i) => (i === axis ? v * ratio : v)) as Vec3);
    useSceneStore.getState().updateObject('Scale', selected.id, { scale: sc });
  };

  const setAxisScalePct = (axis: 0 | 1 | 2, pct: number) => {
    if (!selected || !Number.isFinite(pct) || pct <= 0.5) return;
    const factor = pct / 100;
    const sign = (v: number) => (v < 0 ? -1 : 1);
    const sc: Vec3 = uniformScale
      ? [sign(selected.scale[0]) * factor, sign(selected.scale[1]) * factor, sign(selected.scale[2]) * factor]
      : (selected.scale.map((v, i) => (i === axis ? sign(v) * factor : v)) as Vec3);
    useSceneStore.getState().updateObject('Scale', selected.id, { scale: sc });
  };

  const performCut = async () => {
    if (!selected || !box) return;
    setBusy(true);
    setErr(null);
    try {
      const cx = (box.min.x + box.max.x) / 2;
      const cy = (box.min.y + box.max.y) / 2;
      const scene = useSceneStore.getState();
      const res = await kernel<{ above: KernelMesh; below: KernelMesh; pins: KernelMesh[] }>('cut', {
        mesh: kernelMesh(selected),
        normal: [0, 0, 1],
        offset: cutZ,
        origin: [cx, cy, cutZ],
        gap: 0,
        capColor: null,
        connectors: { kind: 'none', shape: 'cylinder', size: 4, depth: 5, tolerance: 0.2, points: [] },
        groove: null,
        paletteSize: scene.palette.length,
      });
      const src = { kind: 'cut' as const };
      let above = createObject(`${selected.name} (top)`, res.above.positions, res.above.faceColors, src, 'keep');
      let below = createObject(`${selected.name} (bottom)`, res.below.positions, res.below.faceColors, src, 'keep');
      if (cutLayFlat) {
        below = droppedToGrid(below);
        above = droppedToGrid(above);
        const bb = worldBox(below);
        const ab = worldBox(above);
        const shift = bb.max.x + 8 - ab.min.x;
        above = { ...above, position: [above.position[0] + shift, above.position[1], above.position[2]] };
      }
      const made = cutKeep === 'upper' ? [above] : cutKeep === 'lower' ? [below] : [below, above];
      scene.replaceObjects(`Cut ${selected.name}`, [selected.id], made);
      const nextId = made[0]?.id ?? null;
      if (nextId) scene.select([nextId]);
      setSlicer({ selected: nextId, tool: 'select' });
      useAppStore.getState().setReady(`Cut ${selected.name} at Z = ${cutZ.toFixed(1)} mm`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const create3DText = async () => {
    const clean = txtValue.trim();
    if (!clean) { setErr('Enter some text first.'); return; }
    setBusy(true);
    setErr(null);
    try {
      const font = fontById(txtFont).name;
      const r = await renderScad(
        STANDALONE_TEXT_SCAD,
        {
          txt: JSON.stringify(clean),
          fontname: JSON.stringify(font),
          size: String(Math.max(2, txtSize)),
          depth: String(Math.max(0.2, txtDepth)),
        },
        await fontFiles(txtFont),
      );
      if (!r.ok || !r.stl) throw new Error(r.log.join('\n') || 'Failed to generate 3D text');
      const { positions, faceColors } = stlToSoup(r.stl);
      const obj = createObject(`Text: ${clean.slice(0, 18)}`, positions, faceColors, { kind: 'tool' }, 'keep');
      applyRoleToNewObject(obj, txtRole, selected);
      const s = useSceneStore.getState();
      s.addObjects(`Add text "${clean}"`, [obj]);
      s.select([obj.id]);
      setSlicer({ selected: obj.id, tool: 'move' });
      useAppStore.getState().setReady(`Added 3D text "${clean}" — use Move / Rotate / Scale to position it.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const create3DImage = async () => {
    if (!imgFile) { setErr('Choose a PNG, JPG, or SVG image first.'); return; }
    setBusy(true);
    setErr(null);
    try {
      const isSvg = imgFile.name.toLowerCase().endsWith('.svg') || imgFile.type === 'image/svg+xml';
      const { regions, width } = isSvg
        ? svgToRegions(await imgFile.text())
        : await imageToRegions(imgFile, imgThresh, imgInvert);
      const scale = Math.max(2, imgWidth) / Math.max(width, 1e-6);
      const res = await kernel<{ mesh: KernelMesh }>('extrude2d', {
        regions,
        depth: Math.max(0.2, imgDepth),
        scale,
        flipY: true,
        color: 0,
        minArea: isSvg ? 0 : 0.2,
      } satisfies Extrude2DArgs);
      const base = imgFile.name.replace(/\.[^.]+$/, '');
      const obj = createObject(`Image: ${base.slice(0, 18)}`, res.mesh.positions, res.mesh.faceColors, { kind: 'extrude', fileName: imgFile.name }, 'keep');
      applyRoleToNewObject(obj, imgRole, selected);
      const s = useSceneStore.getState();
      s.addObjects(`Add image ${base}`, [obj]);
      s.select([obj.id]);
      setSlicer({ selected: obj.id, tool: 'move' });
      useAppStore.getState().setReady(`Added 3D image "${base}" — use Move / Rotate / Scale to position it.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const titles: Record<SliceTool, string> = {
    select: '',
    move: 'Move (XYZ)',
    rotate: 'Rotate (Degrees)',
    scale: 'Scale (mm / %)',
    lay: 'Lay on Face',
    ears: 'Brim Ears',
    cut: 'Cut at Height (Z)',
    mirror: 'Mirror Object',
    measure: 'Measure Distance',
    text: 'Add 3D Text Object',
    image: 'Add 3D Image / SVG',
    stabilizer: 'PrintFins & Tree Struts',
    fill: 'Fill Bed / Copies',
  };

  const axisColor = ['text-[#ff6b7b]', 'text-[#4ade80]', 'text-[#60a5fa]'];

  return (
    <aside
      className="absolute left-3 top-3 z-20 w-[268px] rounded-[12px] border border-line-strong bg-surface/95 p-3 text-[12px] shadow-2xl backdrop-blur"
      data-testid="slice-tool-popover"
    >
      <div className="mb-2 flex items-center justify-between border-b border-line pb-1.5">
        <span className="font-bold text-ink">{titles[tool]}</span>
        <button type="button" onClick={close} className="rounded px-1 text-muted hover:bg-surface-3 hover:text-ink" aria-label="Close tool">✕</button>
      </div>

      {tool === 'move' && selected && (
        <div className="flex flex-col gap-1.5">
          {(['X', 'Y', 'Z'] as const).map((ax, i) => (
            <label key={ax} className="flex items-center justify-between gap-2">
              <span className={`w-6 font-mono font-bold ${axisColor[i]}`}>{ax}</span>
              <input
                type="number"
                step={0.5}
                value={Number(center[i]!.toFixed(2))}
                onChange={(e) => setAxisPos(i as 0 | 1 | 2, +e.target.value)}
                className="w-28 rounded border border-line bg-surface-2 px-2 py-1 text-right font-mono text-[12px]"
              />
              <span className="w-7 text-[11px] text-faint">mm</span>
            </label>
          ))}
          <div className="mt-1 grid grid-cols-2 gap-1.5">
            <button type="button" className="rounded-md border border-line bg-surface-2 px-2 py-1 text-[11.5px] font-semibold hover:bg-surface-3" onClick={() => centerObjectsOnBed(selected.id)}>Centre XY</button>
            <button type="button" className="rounded-md border border-line bg-surface-2 px-2 py-1 text-[11.5px] font-semibold hover:bg-surface-3" onClick={() => {
              const b = worldBox(selected);
              useSceneStore.getState().updateObject('Drop to bed', selected.id, { position: [selected.position[0], selected.position[1], selected.position[2] - b.min.z] });
            }}>Drop to bed</button>
          </div>
          <p className="m-0 text-[10.5px] text-faint">Drag the 3D XYZ arrows on the model or type exact coordinates.</p>
        </div>
      )}

      {tool === 'rotate' && selected && (
        <div className="flex flex-col gap-1.5">
          {(['X', 'Y', 'Z'] as const).map((ax, i) => (
            <div key={ax} className="flex items-center gap-1">
              <span className={`w-5 font-mono font-bold ${axisColor[i]}`}>{ax}</span>
              <button type="button" className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] hover:bg-surface-3" onClick={() => bumpRotDeg(i as 0 | 1 | 2, -90)}>-90</button>
              <input
                type="number"
                step={5}
                value={Number((selected.rotation[i]! * RAD2DEG).toFixed(1))}
                onChange={(e) => setAxisRotDeg(i as 0 | 1 | 2, +e.target.value)}
                className="w-20 flex-1 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-right font-mono text-[12px]"
              />
              <span className="text-[11px] text-faint">°</span>
              <button type="button" className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] hover:bg-surface-3" onClick={() => bumpRotDeg(i as 0 | 1 | 2, 90)}>+90</button>
            </div>
          ))}
          <button type="button" className="mt-1 rounded-md border border-line bg-surface-2 px-2 py-1 text-[11.5px] font-semibold hover:bg-surface-3" onClick={() => useSceneStore.getState().updateObject('Reset rotation', selected.id, { rotation: [0, 0, 0] })}>
            Reset Rotation (0°)
          </button>
        </div>
      )}

      {tool === 'scale' && selected && (
        <div className="flex flex-col gap-1.5">
          <label className="mb-0.5 flex items-center justify-between text-[11.5px] text-muted">
            <span>Uniform scale</span>
            <input type="checkbox" checked={uniformScale} onChange={(e) => setUniformScale(e.target.checked)} className="accent-accent" />
          </label>
          {(['X', 'Y', 'Z'] as const).map((ax, i) => (
            <div key={ax} className="flex items-center gap-1">
              <span className={`w-4 font-mono font-bold ${axisColor[i]}`}>{ax}</span>
              <input
                type="number"
                step={0.5}
                min={0.5}
                value={Number(size[i]!.toFixed(2))}
                onChange={(e) => setAxisSizeMm(i as 0 | 1 | 2, +e.target.value)}
                className="w-20 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-right font-mono text-[11.5px]"
                title={`${ax} size in mm`}
              />
              <span className="text-[10.5px] text-faint">mm</span>
              <input
                type="number"
                step={5}
                min={1}
                value={Number((Math.abs(selected.scale[i]!) * 100).toFixed(0))}
                onChange={(e) => setAxisScalePct(i as 0 | 1 | 2, +e.target.value)}
                className="w-16 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-right font-mono text-[11.5px]"
                title={`${ax} scale %`}
              />
              <span className="text-[10.5px] text-faint">%</span>
            </div>
          ))}
          <button type="button" className="mt-1 rounded-md border border-line bg-surface-2 px-2 py-1 text-[11.5px] font-semibold hover:bg-surface-3" onClick={() => useSceneStore.getState().updateObject('Reset scale', selected.id, { scale: [1, 1, 1] })}>
            Reset Scale (100%)
          </button>
        </div>
      )}

      {tool === 'lay' && selected && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[11.5px]" data-testid="lay-mode">
            <span className="text-muted">Mode:</span>
            <label className="flex items-center gap-1"><input type="checkbox" data-testid="lay-mode-hull" checked={layMode === 'hull'} onChange={(e) => setLayMode(e.target.checked ? 'hull' : 'triangle')} />Convex hull</label>
            <label className="flex items-center gap-1"><input type="checkbox" data-testid="lay-mode-triangle" checked={layMode === 'triangle'} onChange={(e) => setLayMode(e.target.checked ? 'triangle' : 'hull')} />Triangular facet</label>
          </div>
          {layMode === 'hull' && layTooSmall && (
            <p className="m-0 text-[11.5px] text-warn" data-testid="lay-warning">Warning: All triangle areas are too small, the current function is not working.</p>
          )}
          <p className="m-0 text-[11.5px] text-muted">
            {layMode === 'hull' ? 'Click a highlighted face to lay it on the plate.' : 'Click any triangle of the model to lay it on the plate.'}
          </p>
          <p className="m-0 text-[11px] text-faint">Quick sides:</p>
          <div className="grid grid-cols-3 gap-1">
            {([
              ['Bottom', [0, 0, -1]],
              ['Top', [0, 0, 1]],
              ['Front', [0, -1, 0]],
              ['Back', [0, 1, 0]],
              ['Left', [-1, 0, 0]],
              ['Right', [1, 0, 0]],
            ] as const).map(([label, n]) => (
              <button
                key={label}
                type="button"
                className="rounded-md border border-line bg-surface-2 px-2 py-1.5 text-[11.5px] font-semibold hover:bg-accent/20"
                onClick={() => layObjectOnNormal(selected, new Vector3(n[0], n[1], n[2]))}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {tool === 'ears' && selected && <BrimEarsPanel o={selected} />}

      {tool === 'cut' && selected && box && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-muted">Cut height (Z)</span>
            <span className="font-mono font-bold text-ink">{cutZ.toFixed(1)} mm</span>
          </div>
          <input
            type="range"
            min={Number((box.min.z + 0.5).toFixed(1))}
            max={Number((box.max.z - 0.5).toFixed(1))}
            step={0.2}
            value={cutZ}
            onChange={(e) => setSlicer({ cutZ: +e.target.value })}
            className="w-full accent-accent"
          />
          <div className="grid grid-cols-3 gap-1">
            {(['both', 'upper', 'lower'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={`rounded-md border px-2 py-1 text-[11px] font-semibold ${cutKeep === k ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-muted hover:text-ink'}`}
                onClick={() => setCutKeep(k)}
              >
                {k === 'both' ? 'Keep both' : k === 'upper' ? 'Keep top' : 'Keep bottom'}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-[11.5px] text-muted">
            <input type="checkbox" checked={cutLayFlat} onChange={(e) => setCutLayFlat(e.target.checked)} className="accent-accent" />
            Place both halves flat on bed
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void performCut()}
            className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-bold text-white hover:bg-accent-hi disabled:opacity-40"
          >
            {busy ? 'Cutting…' : 'Perform Cut'}
          </button>
        </div>
      )}

      {tool === 'mirror' && selected && (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-[11.5px] text-muted">Flip "{selected.name}" across an axis:</p>
          <div className="grid grid-cols-3 gap-1.5">
            {(['X', 'Y', 'Z'] as const).map((ax, i) => (
              <button
                key={ax}
                type="button"
                className="rounded-md border border-line bg-surface-2 py-1.5 font-mono text-[12px] font-bold hover:bg-accent/20"
                onClick={() => {
                  const sc: Vec3 = [...selected.scale];
                  sc[i] = sc[i]! * -1;
                  useSceneStore.getState().updateObject(`Mirror ${ax}`, selected.id, { scale: sc });
                }}
              >
                Mirror {ax}
              </button>
            ))}
          </div>
        </div>
      )}

      {tool === 'text' && (
        <div className="flex flex-col gap-2">
          <input
            type="text"
            value={txtValue}
            onChange={(e) => setTxtValue(e.target.value)}
            placeholder="Text to extrude…"
            className="w-full rounded border border-line bg-surface-2 px-2 py-1 text-[12.5px] text-ink"
          />
          <label className="flex items-center justify-between gap-2">
            <span className="text-muted">Font</span>
            <select value={txtFont} onChange={(e) => setTxtFont(e.target.value)} className="w-36 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11.5px]">
              {fonts.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5">
              <span className="text-[11px] text-muted">Size (mm)</span>
              <input type="number" min={2} max={200} step={1} value={txtSize} onChange={(e) => setTxtSize(+e.target.value)} className="rounded border border-line bg-surface-2 px-1.5 py-1 font-mono text-[12px]" />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[11px] text-muted">Thickness (mm)</span>
              <input type="number" min={0.2} max={50} step={0.2} value={txtDepth} onChange={(e) => setTxtDepth(+e.target.value)} className="rounded border border-line bg-surface-2 px-1.5 py-1 font-mono text-[12px]" />
            </label>
          </div>
          <label className="flex items-center justify-between gap-2">
            <span className="text-muted">Role</span>
            <select value={txtRole} onChange={(e) => setTxtRole(e.target.value as RoleChoice)} className="w-36 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11.5px]">
              <option value="normal">Printed part (Emboss)</option>
              <option value="negative">Negative (Engrave cutout)</option>
              <option value="modifier">Modifier mesh</option>
              <option value="blocker">Support blocker</option>
            </select>
          </label>
          <button type="button" disabled={busy} onClick={() => void create3DText()} className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-bold text-white hover:bg-accent-hi disabled:opacity-40">
            {busy ? 'Generating 3D Text…' : 'Add 3D Text to Plate'}
          </button>
          <p className="m-0 text-[10.5px] text-faint">Spawns as a movable, rotatable, scalable 3D object.</p>
        </div>
      )}

      {tool === 'image' && (
        <div className="flex flex-col gap-2">
          <label className="flex cursor-pointer items-center justify-center rounded-md border border-dashed border-line-strong bg-surface-2 px-2 py-2 text-[11.5px] font-semibold text-accent-soft hover:bg-surface-3">
            {imgFile ? imgFile.name : 'Choose PNG / JPG / SVG…'}
            <input
              type="file"
              accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp,image/bmp"
              className="hidden"
              onChange={(e) => setImgFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5">
              <span className="text-[11px] text-muted">Width (mm)</span>
              <input type="number" min={4} max={300} step={2} value={imgWidth} onChange={(e) => setImgWidth(+e.target.value)} className="rounded border border-line bg-surface-2 px-1.5 py-1 font-mono text-[12px]" />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[11px] text-muted">Thickness (mm)</span>
              <input type="number" min={0.2} max={50} step={0.2} value={imgDepth} onChange={(e) => setImgDepth(+e.target.value)} className="rounded border border-line bg-surface-2 px-1.5 py-1 font-mono text-[12px]" />
            </label>
          </div>
          {imgFile && !imgFile.name.toLowerCase().endsWith('.svg') && (
            <>
              <label className="flex items-center justify-between gap-2 text-[11px] text-muted">
                <span>Threshold ({imgThresh})</span>
                <input type="range" min={10} max={245} value={imgThresh} onChange={(e) => setImgThresh(+e.target.value)} className="w-28 accent-accent" />
              </label>
              <label className="flex items-center gap-2 text-[11.5px] text-muted">
                <input type="checkbox" checked={imgInvert} onChange={(e) => setImgInvert(e.target.checked)} className="accent-accent" />
                Invert light / dark
              </label>
            </>
          )}
          <label className="flex items-center justify-between gap-2">
            <span className="text-muted">Role</span>
            <select value={imgRole} onChange={(e) => setImgRole(e.target.value as RoleChoice)} className="w-36 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11.5px]">
              <option value="normal">Printed part (Emboss)</option>
              <option value="negative">Negative (Engrave cutout)</option>
              <option value="modifier">Modifier mesh</option>
              <option value="blocker">Support blocker</option>
            </select>
          </label>
          <button type="button" disabled={busy || !imgFile} onClick={() => void create3DImage()} className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-bold text-white hover:bg-accent-hi disabled:opacity-40">
            {busy ? 'Extruding Image…' : 'Add 3D Image to Plate'}
          </button>
        </div>
      )}

      {tool === 'stabilizer' && (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-3 gap-1 rounded-md border border-line bg-surface-2 p-0.5 text-[11px] font-semibold">
            {([
              ['printfins', 'PrintFins'],
              ['side', 'Side Fins'],
              ['tree', 'Tree Struts'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => { setStabTab(id); setErr(null); }}
                className={`rounded px-1.5 py-1 ${stabTab === id ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}
              >
                {label}
              </button>
            ))}
          </div>

          {stabTab === 'printfins' && (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-[11px] text-muted">
                Full PrintFins engine — horizontal single-layer breakaway tines, bed pad, and tall-part sway braces.
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">Mode</span>
                  <select value={pfMode} onChange={(e) => setPfMode(e.target.value as PrintFinsMode)} className="rounded border border-line bg-surface-2 px-1.5 py-1 text-[11.5px]">
                    <option value="auto">Auto (Fins + Pad)</option>
                    <option value="full">Full Coverage</option>
                    <option value="stabilize">Stabilize (Tall)</option>
                    <option value="prop">Prop Only</option>
                  </select>
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">Material / Angle</span>
                  <div className="grid grid-cols-2 gap-1">
                    <select value={pfMat} onChange={(e) => setPfMat(e.target.value as PrintFinsMaterial)} className="rounded border border-line bg-surface-2 px-1 py-1 text-[11px]">
                      <option value="pla">PLA</option>
                      <option value="petg">PETG</option>
                    </select>
                    <input type="number" min={25} max={75} step={5} value={pfThresh} onChange={(e) => setPfThresh(+e.target.value)} title="Overhang threshold (°)" className="rounded border border-line bg-surface-2 px-1 py-1 font-mono text-[11px]" />
                  </div>
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted">
                <label className="flex items-center gap-1.5" title="Adds perpendicular tapered buttress ribs with horizontal breakaway tines for tall narrow parts">
                  <input type="checkbox" checked={pfSway} onChange={(e) => setPfSway(e.target.checked)} className="accent-accent" />
                  Tall-part sway braces
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={pfBedPad} onChange={(e) => setPfBedPad(e.target.checked)} className="accent-accent" />
                  Bed pad
                </label>
              </div>
              <button
                type="button"
                disabled={!selected || busy}
                onClick={() => {
                  if (!selected) return;
                  setErr(null);
                  setBusy(true);
                  try {
                    const st = useSlicerStore.getState();
                    const nozzle = st.nozzle || st.printer().nozzle || 0.4;
                    const layerH = presetOf(nozzle, st.presetId).layer || 0.2;
                    const r = runPrintFins(selected, {
                      mode: pfMode,
                      material: pfMat,
                      threshold: pfThresh,
                      sway: pfSway,
                      bedPad: pfBedPad,
                      nozzle,
                      layerHeight: layerH,
                    });
                    setPfLast(r);
                    if (!r.objects.length) {
                      setErr('No overhangs or tall sway faces needed PrintFins in this pose. Try Smart Orient or Side Fins.');
                    } else {
                      setSlicer({ stale: true });
                      useAppStore.getState().setReady(
                        `PrintFins: ${r.finCount} fins, ${r.tineCount} tines${r.swayCount ? `, ${r.swayCount} sway braces` : ''}${r.hasPad ? ', + bed pad' : ''}.`,
                      );
                    }
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-bold text-white hover:bg-accent-hi disabled:opacity-40"
              >
                {busy ? 'Building PrintFins…' : selected ? 'Generate PrintFins' : 'Select a part first'}
              </button>
              {pfLast && pfLast.objects.length > 0 && (
                <div className="rounded-md border border-line bg-surface-2 px-2 py-1.5 font-mono text-[10.5px] text-muted">
                  <div>
                    <b className="text-ink">{pfLast.finCount}</b> fins · <b className="text-ink">{pfLast.tineCount}</b> tines
                    {pfLast.swayCount > 0 && <> · <b className="text-ink">{pfLast.swayCount}</b> sway</>}
                    {pfLast.hasPad && <> · <b className="text-ink">pad</b></>}
                  </div>
                  <div className="text-faint">
                    Vol {(pfLast.volumeMm3 / 1000).toFixed(2)} cm³ · Bed {pfLast.bedArea.toFixed(0)} mm²
                  </div>
                </div>
              )}
              <button
                type="button"
                disabled={!selected || busy}
                onClick={() => {
                  if (!selected) return;
                  setErr(null);
                  setBusy(true);
                  try {
                    const poses = runPrintFinsOrientations(selected, pfThresh);
                    setPfPoses(poses);
                    if (!poses.length) setErr('No alternate orientations suggested.');
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded-md border border-accent/50 bg-accent/15 px-3 py-1.5 text-[11.5px] font-bold text-accent-hi hover:bg-accent/25 disabled:opacity-40"
              >
                Smart Orient (Find Best PrintFins Pose)
              </button>
              {pfPoses.length > 0 && selected && (
                <div className="flex flex-col gap-1">
                  {pfPoses.map((p, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        applyPrintFinsPose(selected, p.rot);
                        setSlicer({ stale: true });
                        useAppStore.getState().setReady(`Applied PrintFins ${p.label}. Click Generate PrintFins to build supports.`);
                      }}
                      className="flex items-center justify-between rounded border border-line bg-surface-2 px-2 py-1 text-left text-[11px] hover:bg-surface-3"
                    >
                      <span className="font-semibold text-ink">{p.label}</span>
                      <span className="font-mono text-[10px] text-faint">Bed {p.bedArea.toFixed(0)} · Ov {p.overArea.toFixed(0)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {stabTab === 'side' && (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-[11px] text-muted">
                Simple breakaway anti-wobble fins anchored to the bed for tall, narrow parts.
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">Fins</span>
                  <select value={finCount} onChange={(e) => setFinCount(+e.target.value as 2 | 4)} className="rounded border border-line bg-surface-2 px-1.5 py-1 text-[11.5px]">
                    <option value={2}>2 (thin axis)</option>
                    <option value={4}>4 (all sides)</option>
                  </select>
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">Height ({finHeightPct}%)</span>
                  <input type="number" min={45} max={95} step={5} value={finHeightPct} onChange={(e) => setFinHeightPct(+e.target.value)} className="rounded border border-line bg-surface-2 px-1.5 py-1 font-mono text-[12px]" />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">Base reach (mm)</span>
                  <input type="number" min={6} max={60} step={2} value={finReach} onChange={(e) => setFinReach(+e.target.value)} className="rounded border border-line bg-surface-2 px-1.5 py-1 font-mono text-[12px]" />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">Wall / Gap (mm)</span>
                  <div className="grid grid-cols-2 gap-1">
                    <input type="number" min={0.6} max={3} step={0.2} value={finThick} onChange={(e) => setFinThick(+e.target.value)} title="Fin wall thickness (mm)" className="rounded border border-line bg-surface-2 px-1 py-1 font-mono text-[11.5px]" />
                    <input type="number" min={0.1} max={0.6} step={0.05} value={finGap} onChange={(e) => setFinGap(+e.target.value)} title="Breakaway gap (mm)" className="rounded border border-line bg-surface-2 px-1 py-1 font-mono text-[11.5px]" />
                  </div>
                </label>
              </div>
              <label className="flex items-center gap-2 text-[11.5px] text-muted">
                <input type="checkbox" checked={finTines} onChange={(e) => setFinTines(e.target.checked)} className="accent-accent" />
                Breakaway micro-tines (easy snap-off)
              </label>
              <button
                type="button"
                disabled={!selected}
                onClick={() => {
                  if (!selected) return;
                  const created = spawnSidePrintFins(selected, {
                    count: finCount,
                    heightRatio: finHeightPct / 100,
                    thickness: finThick,
                    reach: finReach,
                    gap: finGap,
                    tines: finTines,
                    padWidth: 10,
                  });
                  setSlicer({ stale: true });
                  useAppStore.getState().setReady(`Added ${created.length} breakaway Side PrintFins.`);
                }}
                className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-bold text-white hover:bg-accent-hi disabled:opacity-40"
              >
                {selected ? 'Add Side PrintFins to Selected' : 'Select a tall part first'}
              </button>
            </div>
          )}

          {stabTab === 'tree' && (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-[11px] text-muted">
                Manual Tree Support struts (flared pad + leaning trunk + snap-off tip).
              </p>
              <div className="flex flex-wrap gap-1">
                {[1, 2, 3, 4, 6, 8, 10, 12].map((inch) => {
                  const mm = Number((inch * 25.4).toFixed(1));
                  return (
                    <button
                      key={inch}
                      type="button"
                      onClick={() => setTreeHeight(mm)}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10.5px] ${Math.abs(treeHeight - mm) < 1 ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-muted hover:text-ink'}`}
                    >
                      {inch}&quot;
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">Strut height (mm)</span>
                  <input type="number" min={12} max={380} step={2} value={treeHeight} onChange={(e) => setTreeHeight(+e.target.value)} className="rounded border border-line bg-surface-2 px-1.5 py-1 font-mono text-[12px]" />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">Auto-brace ({treeBracePct}%)</span>
                  <div className="grid grid-cols-2 gap-1">
                    <select value={treeCount} onChange={(e) => setTreeCount(+e.target.value as 2 | 4)} className="rounded border border-line bg-surface-2 px-1 py-1 text-[11px]">
                      <option value={2}>2×</option>
                      <option value={4}>4×</option>
                    </select>
                    <input type="number" min={40} max={95} step={5} value={treeBracePct} onChange={(e) => setTreeBracePct(+e.target.value)} className="rounded border border-line bg-surface-2 px-1 py-1 font-mono text-[11px]" />
                  </div>
                </label>
              </div>
              <label className="flex items-center justify-between gap-2 text-[11px] text-muted">
                <span>Tip breakaway gap (mm)</span>
                <input type="number" min={0} max={0.6} step={0.05} value={treeGap} onChange={(e) => setTreeGap(+e.target.value)} className="w-20 rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px]" />
              </label>
              <button
                type="button"
                disabled={!selected}
                onClick={() => {
                  if (!selected) return;
                  const created = spawnAutoTreeStruts(selected, {
                    count: treeCount,
                    braceRatio: treeBracePct / 100,
                    gap: treeGap,
                  });
                  setSlicer({ stale: true });
                  useAppStore.getState().setReady(`Auto-braced part with ${created.length} Manual Tree Struts.`);
                }}
                className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-bold text-white hover:bg-accent-hi disabled:opacity-40"
              >
                {selected ? `Auto-Brace Selected (${treeCount} Struts)` : 'Select a tall part to Auto-Brace'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const st = useSlicerStore.getState();
                  const [ox, oy] = plateOrigin(st.activePlate, st.printer());
                  const mesh = buildManualTreeStrut({ height: treeHeight });
                  const obj = createObject(`Tree Strut (${Math.round(treeHeight)}mm)`, mesh, new Uint16Array(mesh.length / 9), { kind: 'tool' }, 'keep');
                  const placed = droppedToGrid({ ...obj, position: [ox, oy, 0] });
                  useSceneStore.getState().addObjects('Add Manual Tree Strut', [placed]);
                  useSceneStore.getState().select([placed.id]);
                  setSlicer({ selected: placed.id, tool: 'move', stale: true });
                  useAppStore.getState().setReady(`Placed ${Math.round(treeHeight)} mm Manual Tree Strut — move/rotate to position.`);
                }}
                className="rounded-md border border-line bg-surface-2 px-3 py-1.5 text-[11.5px] font-semibold hover:bg-surface-3"
              >
                + Place 1 Standalone Strut ({Math.round(treeHeight)} mm)
              </button>
            </div>
          )}
        </div>
      )}

      {tool === 'fill' && selected && (() => {
        const st = useSlicerStore.getState();
        const printer = st.printer();
        const cap = estimateFillCapacity(selected, printer, fillSpacing, fillRotate);
        const ensurePlate = (idx: number) => {
          while (useSlicerStore.getState().plates.length <= idx) {
            useSlicerStore.getState().addPlate();
          }
        };
        const runFill = (mode: number | 'max') => {
          const r = fillPlateWithCopies(selected, st.activePlate, printer, {
            count: mode,
            spacing: fillSpacing,
            allowRotate: fillRotate,
            autoPlates: fillAutoPlates,
            ensurePlate,
          });
          setSlicer({ stale: true });
          useAppStore.getState().setReady(
            r.platesUsed > 1
              ? `Placed ${r.total} copies collision-free across ${r.platesUsed} plates.`
              : `Filled plate with ${r.total} collision-free copies (${fillSpacing} mm gap).`,
          );
        };
        return (
          <div className="flex flex-col gap-2">
            <div className="rounded-md border border-line bg-surface-2 px-2 py-1.5 text-[11px] text-muted">
              <div>
                Active plate fits up to <b className="text-ink">{cap.maxPerPlate}</b> copies ({cap.cols} × {cap.rows})
                {cap.rotate90 && <span className="text-accent-soft"> · 90° best fit</span>}
              </div>
              {cap.idexLimit && (
                <div className="mt-0.5 text-[10.5px] text-amber-300">
                  W50 IDEX active: packing within {cap.idexLimit} mm half-bed (both heads print simultaneously!).
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5">
                <span className="text-[11px] text-muted">Spacing (mm)</span>
                <input type="number" min={1} max={40} step={1} value={fillSpacing} onChange={(e) => setFillSpacing(Math.max(1, +e.target.value))} className="rounded border border-line bg-surface-2 px-1.5 py-1 font-mono text-[12px]" />
              </label>
              <label className="flex flex-col gap-0.5">
                <span className="text-[11px] text-muted">Exact copies (N)</span>
                <input type="number" min={1} max={500} step={1} value={fillCount} onChange={(e) => setFillCount(Math.max(1, Math.round(+e.target.value)))} className="rounded border border-line bg-surface-2 px-1.5 py-1 font-mono text-[12px]" />
              </label>
            </div>
            <div className="flex flex-col gap-1 text-[11.5px] text-muted">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={fillRotate} onChange={(e) => setFillRotate(e.target.checked)} className="accent-accent" />
                Auto-rotate 90° if more copies fit
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={fillAutoPlates} onChange={(e) => setFillAutoPlates(e.target.checked)} className="accent-accent" />
                Auto-add extra plates if N &gt; {cap.maxPerPlate}
              </label>
            </div>
            <button
              type="button"
              disabled={cap.maxPerPlate < 1}
              onClick={() => runFill('max')}
              className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-bold text-white hover:bg-accent-hi disabled:opacity-40"
            >
              Fill Bed (Max: {cap.maxPerPlate} copies)
            </button>
            <button
              type="button"
              disabled={cap.maxPerPlate < 1}
              onClick={() => runFill(fillCount)}
              className="rounded-md border border-accent/50 bg-accent/15 px-3 py-1.5 text-[12px] font-bold text-accent-hi hover:bg-accent/25 disabled:opacity-40"
            >
              Fill with {fillCount} {fillCount === 1 ? 'Copy' : 'Copies'}
              {fillAutoPlates && fillCount > cap.maxPerPlate ? ` (${Math.ceil(fillCount / cap.maxPerPlate)} plates)` : ''}
            </button>
          </div>
        );
      })()}

      {tool === 'measure' && (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-[11.5px] text-muted">
            {measurePts.length === 0 ? 'Click Point A on any model.' : measurePts.length === 1 ? 'Now click Point B on any model.' : 'Click again to start a new measurement.'}
          </p>
          {measurePts.length === 2 && (() => {
            const [a, b] = measurePts;
            const dx = Math.abs(b![0] - a![0]);
            const dy = Math.abs(b![1] - a![1]);
            const dz = Math.abs(b![2] - a![2]);
            const dist = Math.hypot(dx, dy, dz);
            return (
              <div className="rounded-lg border border-line bg-surface-2 p-2 font-mono text-[11.5px]">
                <div className="text-[13px] font-bold text-accent-hi">Distance: {dist.toFixed(2)} mm</div>
                <div className="mt-1 flex justify-between text-muted">
                  <span>ΔX {dx.toFixed(2)}</span>
                  <span>ΔY {dy.toFixed(2)}</span>
                  <span>ΔZ {dz.toFixed(2)}</span>
                </div>
              </div>
            );
          })()}
          {measurePts.length > 0 && (
            <button type="button" className="rounded-md border border-line bg-surface-2 px-2 py-1 text-[11.5px] hover:bg-surface-3" onClick={() => setSlicer({ measurePts: [] })}>
              Clear points
            </button>
          )}
        </div>
      )}

      {err && <p className="m-0 mt-1.5 rounded bg-err/15 px-2 py-1 text-[11px] text-err">{err}</p>}
    </aside>
  );
}

const fmtPlateTime = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h}h${String(m).padStart(2, '0')}m` : `${Math.max(1, m)}m`;
};

/** Bambu Studio-style Build Plates selector & quick-action bar (bottom-center in Prepare, top-center in Preview). */
export function PlatesBar() {
  const view = useSlicerStore((s) => s.view);
  const plates = useSlicerStore((s) => s.plates);
  const activePlate = useSlicerStore((s) => s.activePlate);
  const plateResults = useSlicerStore((s) => s.plateResults);
  const printer = useSlicerStore((s) => s.printer());
  const addPlate = useSlicerStore((s) => s.addPlate);
  const selectPlate = useSlicerStore((s) => s.selectPlate);
  const removePlate = useSlicerStore((s) => s.removePlate);
  const toggleLockPlate = useSlicerStore((s) => s.toggleLockPlate);
  const objects = useSceneStore((s) => s.objects);

  if (view === 'gview') return null;

  const active = plates[activePlate];
  const posCls = view === 'preview' ? 'top-3 left-1/2 -translate-x-1/2' : 'bottom-3 left-1/2 -translate-x-1/2';

  return (
    <div
      className={`absolute ${posCls} z-20 flex max-w-[90%] items-center gap-1 overflow-x-auto rounded-[11px] border border-line-strong bg-surface/92 px-2 py-1.5 text-[11.5px] shadow-xl backdrop-blur`}
      data-testid="plates-bar"
    >
      <span className="mr-0.5 text-[10px] font-bold uppercase tracking-wider text-faint">Plates</span>
      {plates.map((p, i) => {
        const isActive = i === activePlate;
        const cnt = printableCountOnPlate(objects, i, plates, printer);
        const res = plateResults[p.id];
        return (
          <button
            key={p.id}
            type="button"
            onClick={() => selectPlate(i)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 font-semibold transition-colors ${
              isActive
                ? 'border-[#22c55e]/70 bg-[#22c55e]/20 text-ink'
                : 'border-line bg-surface-2 text-muted hover:bg-surface-3 hover:text-ink'
            }`}
            title={`Plate ${String(i + 1).padStart(2, '0')} (${cnt} object${cnt === 1 ? '' : 's'})${p.locked ? ' · Locked' : ''}`}
          >
            <span className={`font-mono font-bold ${isActive ? 'text-[#4ade80]' : 'text-accent-soft'}`}>
              {String(i + 1).padStart(2, '0')}
            </span>
            {res ? (
              <span className="font-mono text-[10.5px] text-muted">{fmtPlateTime(res.printTime)}</span>
            ) : (
              <span className="text-[10.5px] text-faint">{cnt}</span>
            )}
            {p.locked && <span title="Locked">🔒</span>}
          </button>
        );
      })}
      {view === 'prepare' && (
        <>
          <button
            type="button"
            onClick={addPlate}
            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-line-strong bg-surface-2 px-2 py-1 font-bold text-accent-soft hover:bg-surface-3 hover:text-ink"
            title="Add new build plate"
            data-testid="plates-bar-add"
          >
            + Plate
          </button>
          <div className="mx-0.5 h-4 w-px bg-line" />
          <button
            type="button"
            onClick={() => arrangeSinglePlate(activePlate, plates, printer, 6)}
            className="rounded-md px-1.5 py-1 text-[11px] font-semibold text-muted hover:bg-surface-3 hover:text-ink"
            title={`Arrange Plate ${String(activePlate + 1).padStart(2, '0')}`}
          >
            Arrange
          </button>
          <button
            type="button"
            onClick={() => toggleLockPlate(activePlate)}
            className={`rounded-md px-1.5 py-1 text-[11px] font-semibold hover:bg-surface-3 ${active?.locked ? 'text-warn' : 'text-muted hover:text-ink'}`}
            title={active?.locked ? 'Unlock active plate' : 'Lock active plate'}
          >
            {active?.locked ? 'Unlock' : 'Lock'}
          </button>
          {plates.length > 1 && (
            <button
              type="button"
              onClick={() => removePlate(activePlate)}
              className="rounded-md px-1.5 py-1 text-[11px] font-semibold text-muted hover:bg-err/15 hover:text-err"
              title={`Delete Plate ${String(activePlate + 1).padStart(2, '0')}`}
            >
              ✕
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** Brim Ears panel: Bambu Studio's Head diameter / Max angle / Detection radius, Auto-generate, Remove all. */
function BrimEarsPanel({ o }: { o: SceneObject }) {
  const ears = useSlicerStore((s) => s.ears);
  const setEars = (p: Partial<typeof ears>) => useSlicerStore.getState().set({ ears: { ...ears, ...p } });
  const count = o.slice?.ears?.length ?? 0;
  const bad = count ? invalidEars(o).length : 0;
  const row = (label: string, key: keyof typeof ears, min: number, max: number, step: number, unit: string) => (
    <label className="flex items-center gap-2">
      <span className="w-28 text-muted">{label}</span>
      <input type="range" min={min} max={max} step={step} value={ears[key]} onChange={(e) => setEars({ [key]: +e.target.value })} className="flex-1" data-testid={`ears-${key}`} />
      <span className="w-12 text-right font-mono">{ears[key]}{unit}</span>
    </label>
  );
  const update = (label: string, next: Array<{ p: Vec3; r: number }>) =>
    useSceneStore.getState().updateObject(label, o.id, { slice: { ...(o.slice ?? {}), ears: next.length ? next : undefined } });
  return (
    <div className="flex flex-col gap-2 text-[11.5px]" data-testid="ears-panel">
      {row('Head diameter', 'diameter', 5, 20, 0.5, '')}
      {row('Max angle', 'maxAngle', 0, 180, 1, '°')}
      {row('Detection radius', 'detection', 0, 10, 0.5, '')}
      <div className="grid grid-cols-2 gap-1">
        <button type="button" className="rounded-md border border-line bg-surface-2 px-2 py-1.5 font-semibold hover:bg-accent/20" data-testid="ears-auto" onClick={() => {
          const pts = autoEarPoints(o, ears.detection, ears.maxAngle);
          update('Auto generate brim ear', withEars(o, pts, ears.diameter / 2));
          useAppStore.getState().setReady(pts.length ? `Found ${pts.length} sharp corner${pts.length === 1 ? '' : 's'}.` : 'No corners sharper than the max angle.');
        }}>Auto-generate points</button>
        <button type="button" className="rounded-md border border-line bg-surface-2 px-2 py-1.5 font-semibold hover:bg-err/15 disabled:opacity-40" disabled={!count} data-testid="ears-clear" onClick={() => update('Remove all brim ears', [])}>Remove all</button>
      </div>
      <p className="m-0 text-muted" data-testid="ears-count">{count} brim ear{count === 1 ? '' : 's'}. Left click the model: add an ear. Right click an ear: delete it.</p>
      {bad > 0 && <p className="m-0 text-warn" data-testid="ears-invalid">Warning: {bad} invalid brim ears (not touching the first layer).</p>}
      <p className="m-0 text-[11px] text-faint">Each ear prints as a disc one first layer thick, under the part.</p>
    </div>
  );
}
