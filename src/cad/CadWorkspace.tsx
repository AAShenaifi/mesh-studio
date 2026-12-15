import { useEffect, useMemo, useState, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Button } from '../ui/primitives';
import { ENG_MATERIALS, massOf, materialById } from '../materials';
import { cid, ensureBuilt, FEATURE_LABEL, nextName, pendingSketchTool, SW_BASE, startSketch, useCadStore, type SketchTool } from './cadStore';
import { resolveVariables } from './expr';
import { exportGlb, exportObj, exportSketchDxf, exportSketchSvg, exportStep, exportStl, importIntoCad, newPart, openDoc, saveDoc, sendToModel } from './io';
import { constrainSelection, deleteEntities, toggleConstruction } from './sketch/edit';
import { import2dIntoSketch } from './sketch/import2d';
import { circularSketchPattern, linearSketchPattern, transformSketchEntities } from './sketch/proTools';
import type { ConstraintType, Feature, FeatureType, SketchFeature } from './types';
import { CadView } from './ui/CadView';
import { commitFeature, FeatureEditor } from './ui/FeatureEditor';
import { FeatureTree } from './ui/FeatureTree';
import { ViewCube, zoomToFit } from './ui/ViewCube';
import { InspectButtons, InspectPanel, toggleSection } from './ui/Inspect';
import { useInspect } from './inspect';
import { Ico } from '../ui/Ico';
import { AssemblyWorkspace } from './assembly/AssemblyWorkspace';
import { useAsm } from './assembly/store';
import { DrawingWorkspace } from './drawing/DrawingWorkspace';
import { SimWorkspace } from './sim/SimWorkspace';
import { useSim } from './sim/store';
import { RenderWorkspace } from './render/RenderWorkspace';
import { useRenderUI, VISUAL_STYLES } from './render/store';
import { useAppStore } from '../store/useAppStore';
import { useDrawing } from './drawing/store';
import { firstPick, newExtraFeature } from './ui/extraDefaults';
import { Configurations, ExtraRibbon, RepairHint, RepairNote, RIBBONS, type Ribbon } from './ui/ExtraPanels';
import { configVariables } from './config';
import type { ExtraFeature } from './featuresExtra';

const lastSketch = () => {
  const d = useCadStore.getState().doc;
  return [...d.features].reverse().find((f) => f.type === 'sketch')?.id ?? '';
};
const hasBody = () => (useCadStore.getState().build?.bodies.length ?? 0) > 0;

/** A new feature with sensible defaults (from the current selection where it helps). */
export function newFeature(type: FeatureType, variant?: string): Feature {
  const s = useCadStore.getState();
  const id = cid(type.slice(0, 2));
  const name = nextName(s.doc, SW_BASE[`${type}:${variant}`] ?? SW_BASE[type] ?? FEATURE_LABEL[type]);
  const body = hasBody();
  switch (type) {
    case 'extrude':
      return { id, name, type, sketch: lastSketch(), distance: '10', extent: variant === 'cut' ? 'through' : 'one', flip: variant === 'cut', mode: variant === 'cut' ? 'cut' : body ? 'add' : 'new' };
    case 'revolve':
      return { id, name, type, sketch: lastSketch(), axis: 'Y', angle: '360', mode: variant === 'cut' ? 'cut' : body ? 'add' : 'new' };
    case 'fillet':
      return { id, name, type, edges: s.selEdges, radius: '2' };
    case 'chamfer':
      return { id, name, type: 'chamfer', edges: s.selEdges, radius: '1' };
    case 'shell':
      return { id, name, type, faces: s.selFaces, thickness: '1.5' };
    case 'hole':
      return { id, name, type, sketch: lastSketch(), diameter: '5', depth: '10', through: true, kind: 'simple', cbDiameter: '9', cbDepth: '3', csAngle: '90' };
    case 'pattern': {
      const tool = [...s.doc.features].reverse().find((f) => ['extrude', 'revolve', 'hole'].includes(f.type));
      const feats = tool ? [tool.id] : [];
      if (variant === 'fill') return { id, name, type, kind: 'fill', features: feats, count: '2', spacing: '10', dir: [1, 0, 0], boundary: '', layout: 'hex', margin: '4', angle: '0' };
      if (variant === 'table') return { id, name, type, kind: 'table', features: feats, count: '2', spacing: '10', dir: [1, 0, 0], table: '20, 0\n20, 20' };
      if (variant === 'points') return { id, name, type, kind: 'points', features: feats, count: '2', spacing: '10', dir: [1, 0, 0], boundary: lastSketch() };
      if (variant === 'curve') return { id, name, type, kind: 'curve', features: feats, count: '5', spacing: '', dir: [1, 0, 0], path: '', align: false };
      return variant === 'circular'
        ? { id, name, type, kind: 'circular', features: tool ? [tool.id] : [], count: '6', spacing: '360', dir: [0, 0, 1] }
        : { id, name, type, kind: 'linear', features: tool ? [tool.id] : [], count: '3', spacing: '20', dir: [1, 0, 0] };
    }
    case 'mirror':
      return { id, name, type, plane: s.selFaces[0] ? { kind: 'face', face: s.selFaces[0] } : { kind: 'std', name: 'YZ' }, merge: true };
    case 'plane':
      return { id, name, type, base: s.selFaces[0] ? { kind: 'face', face: s.selFaces[0] } : { kind: 'std', name: 'XY' }, offset: '10', angle: '0' };
    case 'primitive':
      return { id, name: nextName(s.doc, variant ? variant[0]!.toUpperCase() + variant.slice(1) : 'Box'), type, shape: (variant as 'box') ?? 'box', a: '20', b: variant === 'cone' ? '0' : variant === 'torus' ? '6' : '20', c: '20', position: ['0', '0', '0'], mode: body ? 'add' : 'new' };
    case 'loft': {
      const sks = s.doc.features.filter((f) => f.type === 'sketch').slice(-2).map((f) => f.id);
      return { id, name, type, sketches: sks, mode: body ? 'add' : 'new' };
    }
    case 'sweep': {
      const sks = s.doc.features.filter((f) => f.type === 'sketch').slice(-2).map((f) => f.id);
      return { id, name, type, profile: sks[0] ?? '', path: sks[1] ?? '', mode: body ? 'add' : 'new' };
    }
    case 'text':
      return { id, name, type, plane: s.selFaces[0] ? { kind: 'face', face: s.selFaces[0] } : { kind: 'std', name: 'XY' }, text: 'Mesh Studio', font: 'cairo-bold', size: '8', depth: '1', x: '0', y: '0', mode: body ? 'add' : 'new' };
    case 'thread':
      return { id, name, type, face: s.selFaces[0] ?? { point: [0, 0, 0], normal: [0, 0, 1] }, pitch: '1.25', depth: '0.75', length: '1000', internal: false };
    default: {
      const ex = newExtraFeature(type as ExtraFeature['type'], { id, name, doc: s.doc, lastSketch: lastSketch(), selFaces: s.selFaces, selEdges: s.selEdges, body, bodies: s.build?.bodies.length ?? 0 }, variant);
      if (ex) return ex;
      throw new Error(`Cannot create ${type}`);
    }
  }
}

/** SolidWorks "Normal To": look straight at the selected flat face (or the sketch plane while sketching). */
function normalTo() {
  const s = useCadStore.getState();
  if (s.mode.kind === 'sketch') { s.aim('normal'); return; }
  const f = s.selFaces[0];
  if (f) { s.aim('custom', f.normal, Math.abs(f.normal[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1]); return; }
  s.aim('front');
}

let lastCommand: [FeatureType, string | undefined] | null = null;
function begin(type: FeatureType, variant?: string) {
  lastCommand = [type, variant];
  const f = newFeature(type, variant);
  const pick = type === 'fillet' || type === 'chamfer' ? 'edges' : type === 'shell' || ((type === 'thread' || type === 'wrap') && !useCadStore.getState().selFaces.length) ? 'faces' : firstPick(type, f);
  useCadStore.setState({ mode: { kind: 'feature', feature: f, isNew: true, pick }, flatView: false });
}

function sketchHere(tool: SketchTool | null = null) {
  pendingSketchTool.tool = tool;
  const s = useCadStore.getState();
  if (s.selFaces[0]) return startSketch({ kind: 'face', face: s.selFaces[0] });
  useCadStore.setState({ mode: { kind: 'pickPlane', then: 'sketch' } });
}

function TB({ label, onClick, active, testid, disabled, title, icon }: { label: string; onClick: () => void; active?: boolean; testid?: string; disabled?: boolean; title?: string; icon: string }) {
  return (
    <button
      type="button"
      data-testid={testid}
      title={title ?? label}
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
      className={`group flex h-[50px] min-w-[46px] shrink-0 flex-col items-center justify-center gap-[3px] rounded-lg px-1.5 text-[10px] font-bold leading-none transition-colors disabled:opacity-35 ${active ? 'bg-accent text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,.18)]' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}
    >
      <Ico name={icon} size={22} />
      <span className="line-clamp-2 max-w-[64px] text-center leading-[1.05]">{label}</span>
    </button>
  );
}
const Sep = () => <div className="mx-1 h-9 w-px shrink-0 bg-line" aria-hidden="true" />;
const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="flex shrink-0 flex-col items-stretch" role="group" aria-label={title}>
    <div className="flex items-center gap-0.5">{children}</div>
    <div className="mt-0.5 text-center text-[8.5px] font-extrabold uppercase tracking-[1.2px] text-faint">{title}</div>
  </div>
);

interface DropItem {
  id: string;
  label: string;
  icon: string;
  title?: string;
  testid?: string;
  disabled?: boolean;
  onSelect: () => void;
}

/** SolidWorks / Onshape-style split-button tool: main button runs current tool, arrow opens dropdown list. */
function SplitTool({
  items,
  activeId,
  disabled,
  menuOnly,
  label: fixedLabel,
  icon: fixedIcon,
  cols = 1,
}: {
  items: DropItem[];
  activeId?: string;
  disabled?: boolean;
  menuOnly?: boolean;
  label?: string;
  icon?: string;
  cols?: 1 | 2;
}) {
  const [open, setOpen] = useState(false);
  const [lastId, setLastId] = useState(items[0]?.id ?? '');
  const current = items.find((i) => i.id === activeId) ?? items.find((i) => i.id === lastId) ?? items[0]!;
  const isActive = !!activeId && items.some((i) => i.id === activeId);
  const pick = (it: DropItem) => {
    setLastId(it.id);
    setOpen(false);
    it.onSelect();
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <div className={`inline-flex h-[50px] shrink-0 items-stretch rounded-lg transition-colors ${isActive ? 'bg-accent text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,.18)]' : 'text-muted hover:bg-surface-3 hover:text-ink'} ${disabled ? 'opacity-35 pointer-events-none' : ''}`}>
        {menuOnly ? (
          <Popover.Trigger asChild>
            <button
              type="button"
              disabled={disabled}
              title={fixedLabel ?? current.label}
              className="flex min-w-[46px] flex-col items-center justify-center gap-[3px] rounded-lg px-1.5 text-[10px] font-bold leading-none"
            >
              <span className="inline-flex items-center gap-0.5">
                <Ico name={fixedIcon ?? current.icon} size={22} />
                <span className="text-[9px] opacity-80">▾</span>
              </span>
              <span>{fixedLabel ?? current.label}</span>
            </button>
          </Popover.Trigger>
        ) : (
          <>
            <button
              type="button"
              data-testid={current.testid}
              disabled={disabled || current.disabled}
              title={current.title ?? current.label}
              onClick={() => pick(current)}
              className="flex min-w-[42px] flex-col items-center justify-center gap-[3px] rounded-l-lg pl-1.5 pr-0.5 text-[10px] font-bold leading-none"
            >
              <Ico name={current.icon} size={21} />
              <span className="line-clamp-2 max-w-[64px] text-center leading-[1.05]">{current.label}</span>
            </button>
            <Popover.Trigger asChild>
              <button
                type="button"
                aria-label={`More ${current.label} tools`}
                disabled={disabled}
                className={`flex w-4 items-center justify-center rounded-r-lg text-[9px] ${isActive ? 'hover:bg-white/15' : 'hover:bg-surface-2'}`}
              >
                ▾
              </button>
            </Popover.Trigger>
          </>
        )}
      </div>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className={`z-50 rounded-lg border border-line-strong bg-surface p-1 shadow-2xl outline-none ${cols === 2 ? 'grid w-[290px] grid-cols-2 gap-0.5' : 'flex min-w-[175px] flex-col gap-0.5'}`}
        >
          {items.map((it) => (
            <button
              key={it.id}
              type="button"
              data-testid={it.testid}
              disabled={it.disabled}
              title={it.title ?? it.label}
              onClick={() => pick(it)}
              className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] font-semibold transition-colors disabled:opacity-35 ${activeId === it.id ? 'bg-accent text-white' : 'text-ink hover:bg-surface-3'}`}
            >
              <Ico name={it.icon} size={16} className="shrink-0" />
              <span className="truncate">{it.label}</span>
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const CONSTRAINTS: Array<[ConstraintType, string, string]> = [
  ['coincident', 'Coincident', 'coincident'], ['horizontal', 'Horizontal', 'horizontal'], ['vertical', 'Vertical', 'vertical'], ['parallel', 'Parallel', 'parallel'], ['perpendicular', 'Perpendicular', 'perpendicular'],
  ['collinear', 'Collinear', 'parallel'], ['equal', 'Equal', 'equal'], ['tangent', 'Tangent', 'tangent'], ['concentric', 'Concentric', 'concentric'], ['midpoint', 'Midpoint', 'midpoint'], ['symmetric', 'Symmetric', 'symmetric'], ['fix', 'Fix', 'fix'],
];

function finishSketch() {
  const s = useCadStore.getState();
  if (s.mode.kind !== 'sketch') return;
  const id = s.mode.id;
  useCadStore.setState({ mode: { kind: 'none' }, sketchSel: [] });
  s.aim('iso');
  // a brand-new sketch with a closed shape usually gets extruded next
  const sk = s.doc.features.find((f) => f.id === id) as SketchFeature | undefined;
  if (sk && !sk.entities.length) s.setDoc('Remove empty sketch', { ...s.doc, features: s.doc.features.filter((f) => f.id !== id) });
}
function cancelSketch() {
  const s = useCadStore.getState();
  if (s.mode.kind !== 'sketch') return;
  const { id, isNew, original } = s.mode;
  const features = isNew ? s.doc.features.filter((f) => f.id !== id) : s.doc.features.map((f) => (f.id === id && original ? original : f));
  s.setDoc('Cancel sketch', { ...s.doc, features });
  useCadStore.setState({ mode: { kind: 'none' }, sketchSel: [] });
  s.aim('iso');
}

/** Fusion "Visual Style": shaded / with visible or hidden edges / wireframe, and appearance colours. */
const STYLE_ICON: Record<string, string> = { shadedEdges: 'shadesolid', shaded: 'shadematerial', hiddenEdges: 'xray', wireframe: 'shadewire' };
function VisualStyleTool() {
  const style = useRenderUI((s) => s.visualStyle);
  const showApp = useRenderUI((s) => s.designAppearance);
  return (
    <SplitTool
      menuOnly
      label="Visual Style"
      icon={STYLE_ICON[style] ?? 'shadesolid'}
      items={[
        ...VISUAL_STYLES.map(([k, l]) => ({ id: k, label: style === k ? `${l}  ✓` : l, icon: STYLE_ICON[k]!, testid: `cad-style-${k}`, onSelect: () => useRenderUI.setState({ visualStyle: k }) })),
        { id: 'appearance', label: showApp ? 'Hide appearance colours' : 'Show appearance colours', icon: 'material', testid: 'cad-style-appearance', title: 'Colour bodies with the appearances assigned in the Render tab', onSelect: () => useRenderUI.setState({ designAppearance: !showApp }) },
      ]}
    />
  );
}

/** Sketch tab: each tool starts a sketch (on the selected face, or asks for a plane) with that tool active. */
function SketchRibbon({ busy }: { busy: boolean }) {
  const T = (tool: SketchTool, label: string, icon: string, title: string) => <TB label={label} icon={icon} testid={`swsk-${tool}`} disabled={busy} onClick={() => sketchHere(tool)} title={title} />;
  return (
    <>
      <Group title="Sketch entities">
        {T('dimension', 'Smart Dimension', 'dimension', 'Smart Dimension (D)')}
        {T('line', 'Line', 'line', 'Line (L)')}
        {T('rect', 'Rectangle', 'rect', 'Corner Rectangle (R)')}
        {T('crect', 'Center Rect', 'crect', 'Center Rectangle')}
        {T('slot', 'Slot', 'slot', 'Straight Slot')}
        {T('circle', 'Circle', 'circle', 'Circle (C)')}
        {T('carc', 'Arc', 'arc', 'Centerpoint Arc')}
        {T('polygon', 'Polygon', 'polygon', 'Polygon (G)')}
        {T('spline', 'Spline', 'sweep', 'Spline')}
        {T('ellipse', 'Ellipse', 'circle', 'Ellipse')}
        {T('point', 'Point', 'point', 'Point (P)')}
        {T('sktext', 'Text', 'text', 'Sketch Text')}
      </Group>
      <Sep />
      <Group title="Modify">
        {T('trim', 'Trim Entities', 'trim', 'Trim Entities (T)')}
        {T('offset', 'Offset Entities', 'surfoffset', 'Offset Entities (O)')}
        {T('project', 'Convert Entities', 'import', 'Convert Entities: project model edges into the sketch')}
        {T('smirror', 'Mirror Entities', 'mirror', 'Mirror Entities')}
      </Group>
    </>
  );
}

/** Scrolls the Part panel's mass properties into view and flashes them (SolidWorks: Evaluate > Mass Properties). */
function showMassProperties() {
  const el = document.querySelector('[data-testid="cad-mass"]')?.closest('div');
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.animate([{ background: 'rgba(160,110,255,.35)' }, { background: 'transparent' }], { duration: 1400 });
}

/** Evaluate tab (SolidWorks names). */
function EvaluateRibbon({ bodies }: { bodies: boolean }) {
  const section = useInspect((s) => s.section);
  const analysis = useInspect((s) => s.analysis);
  const measuring = useInspect((s) => s.measuring);
  const A = (k: 'draft' | 'overhang' | 'curvature' | 'zebra', label: string, icon: string, title: string) => (
    <TB label={label} icon={icon} testid={`sweval-${k}`} active={analysis === k} disabled={!bodies} onClick={() => useInspect.setState({ analysis: analysis === k ? 'none' : k })} title={title} />
  );
  return (
    <>
      <Group title="Evaluate">
        <TB label="Measure" icon="dimension" testid="sweval-measure" active={measuring} disabled={!bodies} onClick={() => useInspect.setState({ measuring: !measuring, measurePicks: [] })} title="Measure distance, angle, radius, area and length" />
        <TB label="Mass Properties" icon="analysis" testid="sweval-mass" disabled={!bodies} onClick={showMassProperties} title="Mass, volume, surface area, centre of mass and moments of inertia" />
        <TB label="Section View" icon="section" testid="sweval-section" active={section} disabled={!bodies} onClick={toggleSection} title="Section View (display only)" />
      </Group>
      <Sep />
      <Group title="Analysis">
        {A('draft', 'Draft Analysis', 'draft', 'Draft Analysis: faces coloured by draft angle against the pull direction')}
        {A('overhang', 'Undercut', 'analysis', 'Undercut / overhang: faces that face down past the limit angle')}
        {A('curvature', 'Curvature', 'analysis', 'Curvature display')}
        {A('zebra', 'Zebra Stripes', 'analysis', 'Zebra Stripes: check surface continuity')}
      </Group>
    </>
  );
}

function Toolbar() {
  const section = useInspect((s) => s.section);
  const analysis = useInspect((s) => s.analysis);
  const measuring = useInspect((s) => s.measuring);
  const bodies = useCadStore((s) => !!s.build?.bodies.length);
  const mode = useCadStore((s) => s.mode);
  const tool = useCadStore((s) => s.tool);
  const dimMode = useCadStore((s) => s.dimMode);
  const showSketches = useCadStore((s) => s.showSketches);
  const construction = useCadStore((s) => s.construction);
  const sel = useCadStore((s) => s.sketchSel);
  const sides = useCadStore((s) => s.polygonSides);
  const canUndo = useCadStore((s) => s.past.length > 0);
  const canRedo = useCadStore((s) => s.future.length > 0);
  const set = useCadStore((s) => s.set);
  const [msg, setMsg] = useState<string | null>(null);
  const [ribbon, setRibbon] = useState<Ribbon>('part');
  const [skPat, setSkPat] = useState<'none' | 'linear' | 'circular' | 'move' | 'rotate' | 'scale'>('none');
  const [lp, setLp] = useState({ nx: 3, sx: 15, ny: 1, sy: 15 });
  const [cp, setCp] = useState({ n: 6, deg: 360, cx: 0, cy: 0 });
  const [tf, setTf] = useState({ dx: 10, dy: 0, deg: 45, factor: 1.5, cx: 0, cy: 0, copy: false });
  const bar = 'flex shrink-0 items-start gap-1 overflow-x-auto border-b border-line bg-surface px-2 pb-0.5 pt-1';
  if (mode.kind === 'sketch') {
    const pinp = 'w-14 rounded border border-line bg-surface-2 px-1 py-0.5 font-mono text-[11.5px] text-ink';
    const pickTool = (t: SketchTool, keepSel = false) => set({ tool: t, ...(keepSel ? {} : { sketchSel: [] }) });
    return (
      <div className="flex shrink-0 flex-col">
      <div className={bar} data-testid="sketch-toolbar">
        <Group title="Draw">
          <TB label="Select" icon="select" testid="tool-select" active={tool === 'select'} onClick={() => pickTool('select')} title="Select / drag entities (S)" />
          <SplitTool
            activeId={tool}
            items={[
              { id: 'line', label: 'Line', icon: 'line', testid: 'tool-line', title: 'Line chain (L)', onSelect: () => pickTool('line') },
              { id: 'centerline', label: 'Centerline', icon: 'construction', testid: 'tool-centerline', title: 'Construction centerline (Q)', onSelect: () => pickTool('centerline') },
            ]}
          />
          <SplitTool
            activeId={tool}
            items={[
              { id: 'rect', label: 'Corner rect', icon: 'rect', testid: 'tool-rect', title: '2-point corner rectangle (R)', onSelect: () => pickTool('rect') },
              { id: 'crect', label: 'Centre rect', icon: 'crect', testid: 'tool-crect', title: 'Centre rectangle', onSelect: () => pickTool('crect') },
              { id: 'rect3', label: '3-pt Rect', icon: 'rect', testid: 'tool-rect3', title: '3-point angled rectangle', onSelect: () => pickTool('rect3') },
            ]}
          />
          <SplitTool
            activeId={tool}
            items={[
              { id: 'circle', label: 'Circle', icon: 'circle', testid: 'tool-circle', title: 'Centre-radius circle (C)', onSelect: () => pickTool('circle') },
              { id: 'circle3', label: '3-pt Circle', icon: 'circle', testid: 'tool-circle3', title: 'Perimeter circle through 3 points', onSelect: () => pickTool('circle3') },
              { id: 'ellipse', label: 'Ellipse', icon: 'circle', testid: 'tool-ellipse', title: 'Ellipse: centre → major → minor', onSelect: () => pickTool('ellipse') },
            ]}
          />
          <SplitTool
            activeId={tool}
            items={[
              { id: 'arc', label: '3-pt Arc', icon: 'arc', testid: 'tool-arc', title: 'Arc through 3 points (A)', onSelect: () => pickTool('arc') },
              { id: 'carc', label: 'Centre Arc', icon: 'arc', testid: 'tool-carc', title: 'Centrepoint arc', onSelect: () => pickTool('carc') },
              { id: 'tarc', label: 'Tangent Arc', icon: 'arc', testid: 'tool-tarc', title: 'Arc tangent to a line/arc endpoint', onSelect: () => pickTool('tarc') },
              { id: 'spline', label: 'Spline', icon: 'sweep', testid: 'tool-spline', title: 'Smooth spline (Enter to finish)', onSelect: () => pickTool('spline') },
            ]}
          />
          <SplitTool
            activeId={tool}
            items={[
              { id: 'polygon', label: 'Polygon', icon: 'polygon', testid: 'tool-polygon', title: 'Regular polygon (G)', onSelect: () => pickTool('polygon') },
              { id: 'slot', label: 'Straight Slot', icon: 'slot', testid: 'tool-slot', title: 'Straight slot', onSelect: () => pickTool('slot') },
              { id: 'cslot', label: 'Centre Slot', icon: 'slot', testid: 'tool-cslot', title: 'Centerpoint straight slot', onSelect: () => pickTool('cslot') },
              { id: 'aslot', label: 'Arc Slot', icon: 'slot', testid: 'tool-aslot', title: 'Curved arc slot', onSelect: () => pickTool('aslot') },
              { id: 'sktext', label: 'Sketch Text', icon: 'text', testid: 'tool-sktext', title: 'Extrudable text inside the sketch', onSelect: () => pickTool('sktext') },
              { id: 'point', label: 'Point', icon: 'point', testid: 'tool-point', title: 'Sketch point (P)', onSelect: () => pickTool('point') },
            ]}
          />
          {tool === 'polygon' && <input type="number" min={3} max={64} value={sides} onChange={(e) => set({ polygonSides: Math.max(3, Math.min(64, +e.target.value || 6)) })} className="w-12 self-center rounded border border-line bg-surface-2 px-1 text-[12px]" title="Sides" />}
        </Group>
        <Sep />
        <Group title="Modify">
          <SplitTool
            activeId={tool}
            items={[
              { id: 'fillet', label: 'Fillet', icon: 'sfillet', testid: 'tool-fillet', title: 'Round a corner', onSelect: () => pickTool('fillet') },
              { id: 'chamfer', label: 'Chamfer', icon: 'chamfer', testid: 'tool-chamfer', title: 'Bevel a corner', onSelect: () => pickTool('chamfer') },
            ]}
          />
          <SplitTool
            activeId={tool}
            items={[
              { id: 'trim', label: 'Trim', icon: 'trim', testid: 'tool-trim', title: 'Trim segment (T)', onSelect: () => pickTool('trim') },
              { id: 'extend', label: 'Extend', icon: 'extendsurf', testid: 'tool-extend', title: 'Extend line to boundary (X)', onSelect: () => pickTool('extend') },
              { id: 'split', label: 'Split', icon: 'split', testid: 'tool-split', title: 'Split a line, arc, or circle at a point', onSelect: () => pickTool('split') },
            ]}
          />
          <SplitTool
            activeId={tool}
            items={[
              { id: 'project', label: 'Use / Project', icon: 'import', testid: 'tool-project', title: 'Project 3D edges, vertices, or other sketches onto this plane (U)', onSelect: () => pickTool('project') },
              { id: 'intersect', label: 'Intersect 3D', icon: 'intersect', testid: 'tool-intersect', title: 'Intersect 3D solid bodies with the sketch plane', onSelect: () => pickTool('intersect') },
              { id: 'offset', label: 'Offset', icon: 'surfoffset', testid: 'tool-offset', title: 'Offset entities (O)', onSelect: () => pickTool('offset', true) },
            ]}
          />
          <SplitTool
            activeId={skPat !== 'none' ? skPat : tool === 'smirror' ? 'smirror' : undefined}
            items={[
              { id: 'smirror', label: 'Mirror', icon: 'mirror', testid: 'tool-smirror', title: 'Mirror selected entities across a line', onSelect: () => pickTool('smirror', true) },
              { id: 'linear', label: 'Linear Pattern', icon: 'linear', testid: 'tool-lpattern', disabled: !sel.length, title: 'Linear sketch pattern (select entities first)', onSelect: () => setSkPat(skPat === 'linear' ? 'none' : 'linear') },
              { id: 'circular', label: 'Circular Pattern', icon: 'circular', testid: 'tool-cpattern', disabled: !sel.length, title: 'Circular sketch pattern (select entities first)', onSelect: () => setSkPat(skPat === 'circular' ? 'none' : 'circular') },
              { id: 'move', label: 'Move / Copy', icon: 'move', testid: 'tool-smove', disabled: !sel.length, title: 'Move or copy selected sketch entities', onSelect: () => setSkPat(skPat === 'move' ? 'none' : 'move') },
              { id: 'rotate', label: 'Rotate', icon: 'rotate', testid: 'tool-srotate', disabled: !sel.length, title: 'Rotate selected sketch entities', onSelect: () => setSkPat(skPat === 'rotate' ? 'none' : 'rotate') },
              { id: 'scale', label: 'Scale', icon: 'scale', testid: 'tool-sscale', disabled: !sel.length, title: 'Scale selected sketch entities', onSelect: () => setSkPat(skPat === 'scale' ? 'none' : 'scale') },
            ]}
          />
          <TB label="Dimension" icon="dimension" testid="tool-dimension" active={tool === 'dimension'} onClick={() => pickTool('dimension')} title="Smart dimension (D)" />
          <TB label="Constr." icon="construction" active={construction} onClick={() => (sel.length ? toggleConstruction(sel) : set({ construction: !construction }))} title="Toggle construction geometry" />
        </Group>
        <Sep />
        <Group title="Constraints">
          <SplitTool
            menuOnly
            cols={2}
            label={sel.length ? `Constrain (${sel.length})` : 'Constrain'}
            icon="coincident"
            disabled={!sel.length}
            items={CONSTRAINTS.map(([t, l, icon]) => ({
              id: t,
              label: l,
              icon,
              testid: `con-${t}`,
              disabled: !sel.length,
              onSelect: () => { const err = constrainSelection(t); setMsg(err); },
            }))}
          />
        </Group>
        <Sep />
        <Group title="Edit">
          <TB label="Import 2D" icon="import" testid="sketch-import-2d" title="Import 2D DXF or SVG into this sketch" onClick={() => { void import2dIntoSketch().then((err) => { if (err) setMsg(err); }); }} />
          <TB label="Delete" icon="delete" disabled={!sel.length} onClick={() => deleteEntities(sel)} />
          <TB label="Undo" icon="undo" disabled={!canUndo} onClick={() => useCadStore.getState().undo()} />
          <TB label="Redo" icon="redo" disabled={!canRedo} onClick={() => useCadStore.getState().redo()} />
        </Group>
        <div className="flex-1" />
        <div className="sticky right-0 z-10 flex shrink-0 items-center gap-1.5 self-stretch border-l border-line bg-surface pl-2 pr-1">
          {msg && <span className="mr-2 text-[12px] text-warn">{msg}</span>}
          <Button variant="ghost" onClick={cancelSketch}>Cancel</Button>
          <Button variant="primary" data-testid="finish-sketch" onClick={finishSketch}><span className="inline-flex items-center gap-1"><Ico name="check" size={15} /> Finish sketch</span></Button>
        </div>
      </div>
      {tool === 'dimension' && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-surface-2 px-3 py-1 text-[11.5px]" data-testid="sketch-dim-mode">
          <span className="font-bold text-muted">Dimension:</span>
          {([['auto', 'Auto'], ['h', 'Horiz ↔'], ['v', 'Vert ↕']] as const).map(([m, label]) => (
            <button
              key={m}
              type="button"
              data-testid={`dim-mode-${m}`}
              onClick={() => set({ dimMode: m })}
              className={`rounded border px-2 py-0.5 font-bold ${dimMode === m ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink'}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {skPat !== 'none' && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-3 py-1.5 text-[12px]" data-testid="sketch-pattern-bar">
          {skPat === 'linear' ? (
            <>
              <b className="text-ink">Linear Sketch Pattern</b>
              <label className="flex items-center gap-1 text-muted">Count X <input type="number" min={1} max={50} className={pinp} value={lp.nx} onChange={(e) => setLp({ ...lp, nx: +e.target.value })} /></label>
              <label className="flex items-center gap-1 text-muted">Spacing X <input type="number" className={pinp} value={lp.sx} onChange={(e) => setLp({ ...lp, sx: +e.target.value })} /> mm</label>
              <label className="flex items-center gap-1 text-muted">Count Y <input type="number" min={1} max={50} className={pinp} value={lp.ny} onChange={(e) => setLp({ ...lp, ny: +e.target.value })} /></label>
              <label className="flex items-center gap-1 text-muted">Spacing Y <input type="number" className={pinp} value={lp.sy} onChange={(e) => setLp({ ...lp, sy: +e.target.value })} /> mm</label>
              <Button variant="primary" className="!min-h-7 !px-2.5 text-xs" onClick={() => { const err = linearSketchPattern(sel, lp.nx, lp.sx, lp.ny, lp.sy); setMsg(err); if (!err) setSkPat('none'); }}>Apply</Button>
            </>
          ) : skPat === 'circular' ? (
            <>
              <b className="text-ink">Circular Sketch Pattern</b>
              <label className="flex items-center gap-1 text-muted">Count <input type="number" min={2} max={64} className={pinp} value={cp.n} onChange={(e) => setCp({ ...cp, n: +e.target.value })} /></label>
              <label className="flex items-center gap-1 text-muted">Angle <input type="number" className={pinp} value={cp.deg} onChange={(e) => setCp({ ...cp, deg: +e.target.value })} />°</label>
              <label className="flex items-center gap-1 text-muted">Centre X <input type="number" className={pinp} value={cp.cx} onChange={(e) => setCp({ ...cp, cx: +e.target.value })} /></label>
              <label className="flex items-center gap-1 text-muted">Centre Y <input type="number" className={pinp} value={cp.cy} onChange={(e) => setCp({ ...cp, cy: +e.target.value })} /></label>
              <Button variant="primary" className="!min-h-7 !px-2.5 text-xs" onClick={() => { const err = circularSketchPattern(sel, cp.n, cp.deg, [cp.cx, cp.cy]); setMsg(err); if (!err) setSkPat('none'); }}>Apply</Button>
            </>
          ) : skPat === 'move' ? (
            <>
              <b className="text-ink">Move / Copy Entities</b>
              <label className="flex items-center gap-1 text-muted">ΔX <input type="number" className={pinp} value={tf.dx} onChange={(e) => setTf({ ...tf, dx: +e.target.value })} /> mm</label>
              <label className="flex items-center gap-1 text-muted">ΔY <input type="number" className={pinp} value={tf.dy} onChange={(e) => setTf({ ...tf, dy: +e.target.value })} /> mm</label>
              <label className="flex items-center gap-1 text-muted"><input type="checkbox" checked={tf.copy} onChange={(e) => setTf({ ...tf, copy: e.target.checked })} /> Keep copy</label>
              <Button variant="primary" className="!min-h-7 !px-2.5 text-xs" onClick={() => { const err = transformSketchEntities(sel, 'move', tf); setMsg(err); if (!err) setSkPat('none'); }}>Apply</Button>
            </>
          ) : skPat === 'rotate' ? (
            <>
              <b className="text-ink">Rotate Entities</b>
              <label className="flex items-center gap-1 text-muted">Angle <input type="number" className={pinp} value={tf.deg} onChange={(e) => setTf({ ...tf, deg: +e.target.value })} />°</label>
              <label className="flex items-center gap-1 text-muted">Centre X <input type="number" className={pinp} value={tf.cx} onChange={(e) => setTf({ ...tf, cx: +e.target.value })} /></label>
              <label className="flex items-center gap-1 text-muted">Centre Y <input type="number" className={pinp} value={tf.cy} onChange={(e) => setTf({ ...tf, cy: +e.target.value })} /></label>
              <label className="flex items-center gap-1 text-muted"><input type="checkbox" checked={tf.copy} onChange={(e) => setTf({ ...tf, copy: e.target.checked })} /> Keep copy</label>
              <Button variant="primary" className="!min-h-7 !px-2.5 text-xs" onClick={() => { const err = transformSketchEntities(sel, 'rotate', { angleDeg: tf.deg, cx: tf.cx, cy: tf.cy, copy: tf.copy }); setMsg(err); if (!err) setSkPat('none'); }}>Apply</Button>
            </>
          ) : (
            <>
              <b className="text-ink">Scale Entities</b>
              <label className="flex items-center gap-1 text-muted">Factor <input type="number" step={0.1} className={pinp} value={tf.factor} onChange={(e) => setTf({ ...tf, factor: +e.target.value })} />×</label>
              <label className="flex items-center gap-1 text-muted">Centre X <input type="number" className={pinp} value={tf.cx} onChange={(e) => setTf({ ...tf, cx: +e.target.value })} /></label>
              <label className="flex items-center gap-1 text-muted">Centre Y <input type="number" className={pinp} value={tf.cy} onChange={(e) => setTf({ ...tf, cy: +e.target.value })} /></label>
              <label className="flex items-center gap-1 text-muted"><input type="checkbox" checked={tf.copy} onChange={(e) => setTf({ ...tf, copy: e.target.checked })} /> Keep copy</label>
              <Button variant="primary" className="!min-h-7 !px-2.5 text-xs" onClick={() => { const err = transformSketchEntities(sel, 'scale', { factor: tf.factor, cx: tf.cx, cy: tf.cy, copy: tf.copy }); setMsg(err); if (!err) setSkPat('none'); }}>Apply</Button>
            </>
          )}
          <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => setSkPat('none')}>Close</Button>
        </div>
      )}
      </div>
    );
  }
  const busy = mode.kind !== 'none';
  return (
    <div className="flex shrink-0 flex-col">
    <div className="flex shrink-0 items-center gap-0.5 border-b border-line bg-surface px-2 pt-1" role="tablist" aria-label="Toolbar" data-testid="cad-ribbons">
      {RIBBONS.map(([k, l]) => (
        <button key={k} type="button" role="tab" aria-selected={ribbon === k} data-ribbon={k} onClick={() => setRibbon(k)} className={`rounded-t-md px-2.5 py-0.5 text-[11.5px] font-bold ${ribbon === k ? 'bg-surface-3 text-ink' : 'text-muted hover:text-ink'}`}>{l}</button>
      ))}
    </div>
    <div className={bar} data-testid="cad-toolbar">
      <Group title="Sketch">
        <TB label="Sketch" icon="sketch" testid="cad-sketch" disabled={busy} onClick={() => sketchHere()} title="Sketch on a plane or a flat face (select a face first, or pick one). Key: S" />
      </Group>
      <Sep />
      {ribbon === 'sketch' ? <SketchRibbon busy={busy} /> : ribbon === 'evaluate' ? <EvaluateRibbon bodies={bodies} /> : ribbon !== 'part' ? <ExtraRibbon ribbon={ribbon} busy={busy} begin={(t, v) => begin(t as FeatureType, v)} TB={TB} Group={Group} Sep={Sep} SplitTool={SplitTool} /> : <>
      <Group title="Boss / Cut">
        <SplitTool
          disabled={busy}
          items={[
            { id: 'extrude', label: 'Extruded Boss/Base', icon: 'cadextrude', testid: 'cad-extrude', title: 'Extruded Boss/Base: extrude a sketch (E)', onSelect: () => begin('extrude') },
            { id: 'cut', label: 'Extruded Cut', icon: 'cut', testid: 'cad-cut', title: 'Extruded Cut: cut a sketch through the part', onSelect: () => begin('extrude', 'cut') },
          ]}
        />
        <SplitTool
          disabled={busy}
          items={[
            { id: 'revolve', label: 'Revolved Boss/Base', icon: 'revolve', testid: 'cad-revolve', title: 'Revolved Boss/Base: spin a sketch around an axis', onSelect: () => begin('revolve') },
            { id: 'revcut', label: 'Revolved Cut', icon: 'revolve', testid: 'cad-revolve-cut', title: 'Revolved Cut: spin a sketch around an axis and remove it', onSelect: () => begin('revolve', 'cut') },
          ]}
        />
        <SplitTool
          disabled={busy}
          items={[
            { id: 'loft', label: 'Lofted Boss/Base', icon: 'loft', title: 'Lofted Boss/Base: blend between profiles', onSelect: () => begin('loft') },
            { id: 'sweep', label: 'Swept Boss/Base', icon: 'sweep', title: 'Swept Boss/Base: move a profile along a path', onSelect: () => begin('sweep') },
          ]}
        />
      </Group>
      <Sep />
      <Group title="Modify">
        <SplitTool
          disabled={busy}
          items={[
            { id: 'fillet', label: 'Fillet', icon: 'fillet', testid: 'cad-fillet', onSelect: () => begin('fillet') },
            { id: 'chamfer', label: 'Chamfer', icon: 'chamfer', onSelect: () => begin('chamfer') },
          ]}
        />
        <TB label="Shell" icon="shell" testid="cad-shell" disabled={busy} onClick={() => begin('shell')} />
        <SplitTool
          disabled={busy}
          items={[
            { id: 'hole', label: 'Hole Wizard', icon: 'hole', title: 'Hole Wizard: simple, counterbore and countersink holes at sketch points', onSelect: () => begin('hole') },
            { id: 'thread', label: 'Thread', icon: 'thread', title: 'Thread: modelled helical thread on a cylindrical face', onSelect: () => begin('thread') },
            { id: 'text', label: 'Wrap / Text', icon: 'text', title: 'Embossed or debossed text on a plane or face (SolidWorks: Wrap of sketch text)', onSelect: () => begin('text') },
          ]}
        />
      </Group>
      <Sep />
      <Group title="Pattern / Reference">
        <SplitTool
          disabled={busy}
          cols={2}
          items={[
            { id: 'linear', label: 'Linear Pattern', icon: 'linear', title: 'Linear Pattern', onSelect: () => begin('pattern') },
            { id: 'circular', label: 'Circular Pattern', icon: 'circular', title: 'Circular Pattern', onSelect: () => begin('pattern', 'circular') },
            { id: 'curve', label: 'Curve Driven Pattern', icon: 'sweep', testid: 'cad-pattern-curve', title: 'Copies along a sketch path or helix', onSelect: () => begin('pattern', 'curve') },
            { id: 'fill', label: 'Fill Pattern', icon: 'patfill', testid: 'cad-pattern-fill', title: 'Fill a sketched shape with copies', onSelect: () => begin('pattern', 'fill') },
            { id: 'table', label: 'Table Driven Pattern', icon: 'pattable', testid: 'cad-pattern-table', title: 'Copies at table coordinates', onSelect: () => begin('pattern', 'table') },
            { id: 'points', label: 'Sketch Driven Pattern', icon: 'point', testid: 'cad-pattern-points', title: 'A copy at every point of a sketch', onSelect: () => begin('pattern', 'points') },
            { id: 'mirror', label: 'Mirror', icon: 'mirror', onSelect: () => begin('mirror') },
          ]}
        />
        <TB label="Plane" icon="planefeat" disabled={busy} onClick={() => begin('plane')} title="Reference Geometry: Plane (offset, angle, mid plane, 3 points)" />
      </Group>
      <Sep />
      <Group title="Primitives">
        <SplitTool
          disabled={busy}
          items={[
            { id: 'box', label: 'Box', icon: 'box', onSelect: () => begin('primitive', 'box') },
            { id: 'cylinder', label: 'Cylinder', icon: 'cylinder', onSelect: () => begin('primitive', 'cylinder') },
            { id: 'sphere', label: 'Sphere', icon: 'sphere', onSelect: () => begin('primitive', 'sphere') },
            { id: 'cone', label: 'Cone', icon: 'cone', onSelect: () => begin('primitive', 'cone') },
            { id: 'torus', label: 'Torus', icon: 'torus', onSelect: () => begin('primitive', 'torus') },
          ]}
        />
      </Group>
      </>}
      <Sep />
      <Group title="History">
        <TB label="Undo" icon="undo" disabled={!canUndo || busy} onClick={() => useCadStore.getState().undo()} />
        <TB label="Redo" icon="redo" disabled={!canRedo || busy} onClick={() => useCadStore.getState().redo()} />
      </Group>
      <Sep />
      <Group title="Inspect">
        <TB label="Measure" icon="dimension" testid="cad-measure" active={measuring} disabled={!bodies} onClick={() => useInspect.setState({ measuring: !measuring, measurePicks: [] })} title="Measure distances, angles, areas, radii and edge lengths on the 3D part" />
        <TB label="Section" icon="section" testid="cad-section" active={section} disabled={!bodies} onClick={toggleSection} title="Cut the view open to look inside (the part is not changed)" />
        <TB label="Analysis" icon="analysis" testid="cad-analysis" active={analysis !== 'none'} disabled={!bodies} onClick={() => useInspect.setState({ analysis: analysis === 'none' ? 'draft' : 'none' })} title="Draft, printing overhang, curvature, cutter fit and zebra stripes" />
      </Group>
      <Sep />
      <Group title="View">
        <SplitTool
          menuOnly
          label="View"
          icon="iso"
          items={[
            { id: 'iso', label: 'Isometric', icon: 'iso', onSelect: () => useCadStore.getState().aim('iso') },
            { id: 'front', label: 'Front', icon: 'front', onSelect: () => useCadStore.getState().aim('front') },
            { id: 'top', label: 'Top', icon: 'top', onSelect: () => useCadStore.getState().aim('top') },
            { id: 'right', label: 'Right', icon: 'right', onSelect: () => useCadStore.getState().aim('right') },
          ]}
        />
        <VisualStyleTool />
        <TB
          label="Sketches"
          icon="sketch"
          testid="cad-show-sketches"
          active={showSketches}
          onClick={() => set({ showSketches: !showSketches })}
          title={showSketches ? 'Hide consumed sketches in the 3D view' : 'Show consumed sketches in the 3D view'}
        />
      </Group>
    </div>
    </div>
  );
}

/** Onshape's "Parts" list: every solid the feature list currently produces. */
function PartsList() {
  const doc = useCadStore((s) => s.doc);
  const build = useCadStore((s) => s.build);
  const n = build?.bodies.length ?? 0;
  if (!n) return <p className="m-0 text-[12px] text-muted">No parts yet. Extrude a sketch to create the first part.</p>;
  return (
    <div data-testid="parts-list" className="flex flex-col gap-0.5">
      {build!.bodies.map((b, i) => (
        <div key={i} className="flex items-center gap-2 rounded-ui-sm px-1.5 py-1 text-[12.5px] hover:bg-surface-3">
          <span className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-line-strong" style={{ background: doc.color }} />
          <span className="min-w-0 flex-1 truncate font-semibold">{n === 1 ? doc.name : `Body ${i + 1}`}</span>
          <span className="font-mono text-[10.5px] text-faint">{(b.volume / 1000).toFixed(2)} cm³</span>
        </div>
      ))}
    </div>
  );
}

function Variables() {
  const doc = useCadStore((s) => s.doc);
  const { values, errors } = useMemo(() => resolveVariables(configVariables(doc)), [doc]);
  const s = useCadStore.getState();
  const setVars = (variables: typeof doc.variables) => s.setDoc('Variables', { ...doc, variables });
  return (
    <div data-testid="cad-variables">
      {doc.variables.map((v, i) => (
        <div key={i} className="mb-1.5 flex flex-col gap-0.5" title={v.note || undefined}>
          <div className="grid grid-cols-[1fr_1.3fr_auto_auto] items-center gap-1">
            <input value={v.name} title={v.note || v.name} onChange={(e) => setVars(doc.variables.map((x, j) => (j === i ? { ...x, name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') } : x)))} className="min-w-0 rounded border border-line bg-surface-2 px-1 py-0.5 font-mono text-[12px]" />
            <input value={v.expr} onChange={(e) => setVars(doc.variables.map((x, j) => (j === i ? { ...x, expr: e.target.value } : x)))} className={`min-w-0 rounded border bg-surface-2 px-1 py-0.5 font-mono text-[12px] ${errors[v.name] ? 'border-err' : 'border-line'}`} />
            <span className="w-12 text-right font-mono text-[11px] text-faint">{values[v.name] !== undefined ? Number(values[v.name]!.toFixed(3)) : '?'}</span>
            <button type="button" className="text-err" aria-label={`Remove ${v.name}`} onClick={() => setVars(doc.variables.filter((_, j) => j !== i))}><Ico name="close" size={13} /></button>
          </div>
          <input
            value={v.note ?? ''}
            placeholder="Note (optional)"
            aria-label={`${v.name} note`}
            onChange={(e) => setVars(doc.variables.map((x, j) => (j === i ? { ...x, note: e.target.value || undefined } : x)))}
            className="min-w-0 rounded border border-transparent bg-surface-2/50 px-1.5 py-0.5 text-[11px] text-muted placeholder:text-faint/60 outline-none focus:border-line focus:bg-surface-2 focus:text-ink"
          />
        </div>
      ))}
      <Button variant="ghost" className="!min-h-7 !px-2 text-xs" onClick={() => setVars([...doc.variables, { name: `v${doc.variables.length + 1}`, expr: '10' }])}><span className="inline-flex items-center gap-1"><Ico name="plus" size={13} /> Variable</span></Button>
      <p className="m-0 mt-1 text-[11px] text-faint">Use names in any value or dimension: <code>width / 2</code>, <code>wall * 2 + 1</code>, <code>sqrt(…)</code>, <code>sin(30)</code>.</p>
    </div>
  );
}

function ActiveConfig() {
  const name = useCadStore((s) => s.doc.activeConfig);
  return <span className="font-mono text-[10.5px] text-faint" data-testid="cad-active-config">{name ?? ''}</span>;
}

function Properties() {
  const doc = useCadStore((s) => s.doc);
  const build = useCadStore((s) => s.build);
  const showCom = useCadStore((s) => s.showCom);
  const s = useCadStore.getState();
  const mat = materialById(doc.material);
  const density = doc.customDensity && doc.customDensity > 0 ? doc.customDensity : (mat?.density ?? 1.24);
  const vol = build?.bodies.reduce((a, b) => a + b.volume, 0) ?? 0;
  const area = build?.bodies.reduce((a, b) => a + b.area, 0) ?? 0;
  const mass = doc.customDensity && doc.customDensity > 0 ? (vol / 1000) * density : massOf(vol, mat);
  let size = [0, 0, 0];
  let com: [number, number, number] = [0, 0, 0];
  let inertia: [number, number, number] = [0, 0, 0];
  if (build?.bodies.length) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let vSum = 0, cx = 0, cy = 0, cz = 0;
    for (const b of build.bodies) {
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, b.bbox[0][k]!); hi[k] = Math.max(hi[k]!, b.bbox[1][k]!); }
      const c = b.com ?? b.center;
      const v = Math.max(0, b.volume);
      vSum += v;
      cx += c[0] * v; cy += c[1] * v; cz += c[2] * v;
    }
    size = hi.map((h, k) => h - lo[k]!);
    if (vSum > 1e-12) com = [cx / vSum, cy / vSum, cz / vSum];
    let ixx = 0, iyy = 0, izz = 0;
    for (const b of build.bodies) {
      const c = b.com ?? b.center;
      const v = Math.max(0, b.volume);
      const bi = b.inertia ?? [0, 0, 0];
      const dx = c[0] - com[0], dy = c[1] - com[1], dz = c[2] - com[2];
      ixx += bi[0] + v * (dy * dy + dz * dz);
      iyy += bi[1] + v * (dx * dx + dz * dz);
      izz += bi[2] + v * (dx * dx + dy * dy);
    }
    // mm⁵ × (g/cm³) × 1e-5 = g·cm²
    const kI = density * 1e-5;
    inertia = [ixx * kI, iyy * kI, izz * kI];
  }
  return (
    <div className="flex flex-col gap-1.5 text-[12.5px]" data-testid="cad-properties">
      <input value={doc.name} onChange={(e) => s.setDoc('Rename part', { ...doc, name: e.target.value })} className="rounded-ui-sm border border-line bg-surface-2 px-2 py-1 text-[13px] font-bold" />
      <label className="flex items-center justify-between gap-2">
        Material
        <select value={doc.material} onChange={(e) => { const m = materialById(e.target.value); s.setDoc('Material', { ...doc, material: e.target.value, color: m?.color ?? doc.color }); }} className="max-w-[170px] rounded-md border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
          {['Printing', 'Metal', 'Plastic', 'Wood & other'].map((g) => (
            <optgroup key={g} label={g}>{ENG_MATERIALS.filter((m) => m.group === g).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>
          ))}
        </select>
      </label>
      <label className="flex items-center justify-between gap-2 text-[12px]">
        <span className="text-muted">Custom density (g/cm³)</span>
        <input
          type="number"
          step="0.01"
          min="0.01"
          data-testid="cad-custom-density"
          placeholder={String(mat?.density ?? 1.24)}
          value={doc.customDensity ?? ''}
          onChange={(e) => {
            const raw = e.target.value.trim();
            if (!raw) { s.setDoc('Clear custom density', { ...doc, customDensity: undefined }); return; }
            const v = Number(raw);
            if (Number.isFinite(v) && v > 0) s.setDoc('Custom density', { ...doc, customDensity: v });
          }}
          className="w-20 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-right font-mono text-[11.5px] text-ink"
        />
      </label>
      <label className="flex items-center justify-between gap-2">Colour <input type="color" value={doc.color} onChange={(e) => s.setDoc('Colour', { ...doc, color: e.target.value })} className="h-6 w-8" /></label>
      <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 font-mono text-[11.5px]">
        <span className="text-muted">Mass</span><span className="text-right" data-testid="cad-mass">{mass.toFixed(2)} g</span>
        <span className="text-muted">Volume</span><span className="text-right" data-testid="cad-volume">{(vol / 1000).toFixed(3)} cm³</span>
        <span className="text-muted">Surface</span><span className="text-right">{(area / 100).toFixed(2)} cm²</span>
        <span className="text-muted">Size</span><span className="text-right">{size.map((v) => v.toFixed(1)).join(' × ')}</span>
        <span className="flex items-center gap-1 text-muted">
          CoM
          <button
            type="button"
            data-testid="cad-toggle-com"
            aria-pressed={showCom}
            title="Show 3D Center of Mass marker"
            onClick={() => useCadStore.setState({ showCom: !showCom })}
            className={`rounded border px-1 py-px font-sans text-[9.5px] font-bold ${showCom ? 'border-accent bg-accent text-white' : 'border-line text-muted hover:text-ink'}`}
          >
            3D
          </button>
        </span>
        <span className="text-right" data-testid="cad-com">({com.map((v) => v.toFixed(1)).join(', ')}) mm</span>
        <span className="text-muted">Inertia</span>
        <span className="text-right text-[10.5px]" data-testid="cad-inertia" title="Principal diagonal moments of inertia about CoM (Ixx, Iyy, Izz)">{inertia.map((v) => v.toFixed(2)).join(', ')} g·cm²</span>
        <span className="text-muted">Bodies</span><span className="text-right">{build?.bodies.length ?? 0}</span>
      </div>
    </div>
  );
}

function Section({ title, icon, children, action, defaultOpen = true }: { title: string; icon?: string; children: ReactNode; action?: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-line">
      <div className="flex items-center justify-between px-3 py-2">
        <button type="button" className="flex items-center gap-1.5 text-muted hover:text-ink" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <Ico name="chevron" size={12} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
          {icon && <Ico name={icon} size={15} />}
          <h3 className="m-0 text-[11.5px] font-extrabold uppercase tracking-[0.9px]">{title}</h3>
        </button>
        {action}
      </div>
      {open && <div className="px-3.5 pb-3">{children}</div>}
    </section>
  );
}

const SKETCH_HINT: Record<SketchTool, string> = {
  select: 'Click or drag a box to select. Drag a point to move it. Delete removes.',
  line: 'Line: click point to point. Click the first point to close the shape. Esc stops.',
  centerline: 'Centerline: click point to point to draw construction axes for mirrors and revolves. Esc stops.',
  rect: 'Rectangle: click one corner, then the opposite one. Then type a size.',
  crect: 'Centre rectangle: click the centre, then a corner. Then type a size.',
  rect3: '3-point rectangle: click corner 1, corner 2 (angle & length), then corner 3 (width).',
  circle: 'Circle: click the centre, then the edge. Then type the diameter.',
  circle3: '3-point circle: click 3 points on the perimeter.',
  arc: '3-point arc: click the start, the end, then a point on the curve.',
  carc: 'Centrepoint arc: click the centre, the start point, then sweep to the end angle.',
  tarc: 'Tangent arc: click an endpoint of an existing line or arc, then click where the arc ends.',
  polygon: 'Polygon: click the centre, then a corner.',
  slot: 'Straight slot: click both centres, then set the width.',
  cslot: 'Centre slot: click the slot centre, one end centre, then set the width.',
  aslot: 'Arc slot: click the arc centre, start centre, end centre, then set the width.',
  ellipse: 'Ellipse: click the centre, the major axis end, then the minor radius.',
  spline: 'Spline: click points along the curve. Click the start point to close, or press Enter to finish.',
  sktext: 'Sketch text: click where to place the text, then enter text and height (extrudable outlines).',
  point: 'Point: click to place.',
  fillet: 'Fillet: click a corner where two lines meet, then enter the radius.',
  chamfer: 'Chamfer: click a corner where two lines meet, then enter the chamfer distance.',
  trim: 'Trim: click the segment to remove.',
  extend: 'Extend: click near either end of a line to extend it to the nearest boundary.',
  split: 'Split: click anywhere on a line, arc, or circle to split it into two pieces.',
  offset: 'Offset: click a line, circle, or arc (or select a chain first), then enter the offset distance.',
  project: 'Use / Project (U): click any 3D solid edge, circle, vertex, or curve from another sketch to project it onto this sketch plane.',
  intersect: 'Intersect 3D: click anywhere on the sketch plane to intersect all 3D solids with this plane.',
  smirror: 'Mirror: select entities first (with Select), then click a line or centerline to mirror across.',
  dimension: 'Dimension: click a line or circle then empty space, or two items.',
};

function Status() {
  const tool = useCadStore((s) => s.tool);
  const building = useCadStore((s) => s.building);
  const err = useCadStore((s) => s.buildError);
  const build = useCadStore((s) => s.build);
  const mode = useCadStore((s) => s.mode);
  const errs = build ? Object.entries(build.errors).filter(([k]) => k !== '_mesh') : [];
  const hint =
    mode.kind === 'pickPlane' ? 'Pick a plane (Top / Front / Right, or a custom plane) or a flat face to sketch on. Esc cancels.' :
    mode.kind === 'sketch' ? SKETCH_HINT[tool] :
    mode.kind === 'feature' && mode.pick === 'edges' ? 'Click edges on the part to pick them (click again to un-pick).' :
    mode.kind === 'feature' && mode.pick === 'faces' ? 'Click faces on the part to pick them.' :
    mode.kind === 'feature' && mode.pick === 'regions' ? 'Click closed regions of the sketch to choose what is used.' :
    mode.kind === 'feature' && mode.pick === 'plane' ? 'Click a plane or a flat face.' :
    mode.kind === 'feature' && mode.pick === 'plane2' ? 'Click a second plane or flat face.' :
    mode.kind === 'feature' && mode.pick === 'tool' && mode.feature.type === 'extrude' ? 'Click the flat face the extrude should end at.' :
    mode.kind === 'feature' && mode.pick === 'tool' ? 'Click the face (or surface) to use as the tool.' :
    mode.kind === 'feature' && (mode.pick === 'targets' || mode.pick === 'tools') ? `Click parts to add or remove them as ${mode.pick}.` : '';
  return (
    <div className="pointer-events-none absolute left-3 right-[120px] top-3 z-10 flex flex-col items-start gap-1.5">
      {hint && <div className="rounded-[9px] border border-line bg-surface/90 px-3 py-1.5 text-[12.5px] text-muted backdrop-blur" data-testid="cad-hint">{hint}</div>}
      {err && (
        <div role="alert" className="pointer-events-auto flex items-start gap-2 rounded-[9px] border border-err bg-err/18 px-3 py-1.5 text-[12.5px] font-semibold text-err-ink backdrop-blur" data-testid="cad-error">
          {err}
          <button type="button" aria-label="Dismiss" onClick={() => useCadStore.setState({ buildError: null })}><Ico name="close" size={14} /></button>
        </div>
      )}
      {errs.length > 0 && mode.kind === 'none' && (
        <div className="pointer-events-auto rounded-[9px] border border-warn bg-warn/14 px-3 py-1.5 text-[12.5px] text-warn-ink backdrop-blur">
          {errs.length} feature{errs.length === 1 ? '' : 's'} could not be built — see the red items in the tree.
          <RepairHint />
        </div>
      )}
      <RepairNote />
      {building && <div className="rounded-full border border-line bg-surface/90 px-2.5 py-0.5 text-[11.5px] text-muted">Rebuilding…</div>}
    </div>
  );
}

interface CadCommand {
  label: string;
  group: string;
  run: () => void;
}

function cadCommands(): CadCommand[] {
  return [
    { label: 'Sketch (S)', group: 'Sketch', run: () => sketchHere() },
    { label: 'Extruded Boss/Base (E)', group: 'Features', run: () => begin('extrude') },
    { label: 'Extruded Cut', group: 'Features', run: () => begin('extrude', 'cut') },
    { label: 'Revolved Boss/Base', group: 'Features', run: () => begin('revolve') },
    { label: 'Revolved Cut', group: 'Features', run: () => begin('revolve', 'cut') },
    { label: 'Mass Properties', group: 'Evaluate', run: () => showMassProperties() },
    { label: 'Rebuild (Ctrl+B)', group: 'Features', run: () => ensureBuilt() },
    { label: 'Zoom to Fit (F)', group: 'View', run: () => zoomToFit() },
    { label: 'Normal To (Ctrl+8)', group: 'View', run: () => normalTo() },
    { label: 'Lofted Boss/Base', group: 'Features', run: () => begin('loft') },
    { label: 'Swept Boss/Base', group: 'Features', run: () => begin('sweep') },
    { label: 'Fillet', group: 'Modify', run: () => begin('fillet') },
    { label: 'Chamfer', group: 'Modify', run: () => begin('chamfer') },
    { label: 'Shell', group: 'Modify', run: () => begin('shell') },
    { label: 'Hole Wizard', group: 'Modify', run: () => begin('hole') },
    { label: 'Thread', group: 'Modify', run: () => begin('thread') },
    { label: '3D Text / Emboss', group: 'Modify', run: () => begin('text') },
    { label: 'Linear Pattern', group: 'Pattern', run: () => begin('pattern') },
    { label: 'Circular Pattern', group: 'Pattern', run: () => begin('pattern', 'circular') },
    { label: 'Curve Driven Pattern', group: 'Pattern', run: () => begin('pattern', 'curve') },
    { label: 'Fill Pattern', group: 'Pattern', run: () => begin('pattern', 'fill') },
    { label: 'Table Driven Pattern', group: 'Pattern', run: () => begin('pattern', 'table') },
    { label: 'Sketch Driven Pattern', group: 'Pattern', run: () => begin('pattern', 'points') },
    { label: 'Mirror', group: 'Pattern', run: () => begin('mirror') },
    { label: 'Reference Plane', group: 'Reference', run: () => begin('plane') },
    { label: 'Box Primitive', group: 'Solid', run: () => begin('primitive', 'box') },
    { label: 'Cylinder Primitive', group: 'Solid', run: () => begin('primitive', 'cylinder') },
    { label: 'Sphere Primitive', group: 'Solid', run: () => begin('primitive', 'sphere') },
    { label: 'Cone Primitive', group: 'Solid', run: () => begin('primitive', 'cone') },
    { label: 'Torus Primitive', group: 'Solid', run: () => begin('primitive', 'torus') },
    { label: 'Rib', group: 'Tools', run: () => begin('rib') },
    { label: 'Draft', group: 'Tools', run: () => begin('draft') },
    { label: 'Wrap', group: 'Tools', run: () => begin('wrap') },
    { label: 'Helix', group: 'Tools', run: () => begin('helix') },
    { label: 'Helix and Spiral: Coil', group: 'Tools', run: () => begin('coil') },
    { label: 'Split Body', group: 'Tools', run: () => begin('split') },
    { label: 'Combine (Add)', group: 'Tools', run: () => begin('boolean', 'union') },
    { label: 'Combine (Subtract)', group: 'Tools', run: () => begin('boolean', 'subtract') },
    { label: 'Intersect', group: 'Tools', run: () => begin('boolean', 'intersect') },
    { label: 'Move/Copy Bodies, Scale', group: 'Tools', run: () => begin('transformBody') },
    { label: 'Base Flange/Tab', group: 'Sheet metal', run: () => begin('sheetmetal') },
    { label: 'Edge Flange', group: 'Sheet metal', run: () => begin('flange') },
    { label: 'Hem', group: 'Sheet metal', run: () => begin('hem') },
    { label: 'Jog', group: 'Sheet metal', run: () => begin('jog') },
    { label: 'Louver', group: 'Sheet metal', run: () => begin('louver') },
    { label: 'Rip', group: 'Sheet metal', run: () => begin('rip') },
    { label: 'Sketched Bend', group: 'Sheet metal', run: () => begin('sketchBend') },
    { label: 'Miter Flange', group: 'Sheet metal', run: () => begin('miterFlange') },
    { label: 'Convert to Sheet Metal', group: 'Sheet metal', run: () => begin('convertSheet') },
    { label: 'Lofted Bend', group: 'Sheet metal', run: () => begin('loftedBend') },
    { label: 'Offset Surface', group: 'Surfaces', run: () => begin('offsetSurface') },
    { label: 'Thicken Surface', group: 'Surfaces', run: () => begin('thicken') },
    { label: 'Fill Surface', group: 'Surfaces', run: () => begin('fillSurface') },
    { label: 'Ruled Surface', group: 'Surfaces', run: () => begin('ruledSurface') },
    { label: 'Extend Surface', group: 'Surfaces', run: () => begin('extendSurface') },
    { label: 'Delete Face', group: 'Direct edit', run: () => begin('deleteFace') },
    { label: 'Fill Gaps (cap open holes → solid)', group: 'Direct edit', run: () => begin('fillGaps') },
    { label: 'Replace Face', group: 'Direct edit', run: () => begin('replaceFace') },
    { label: 'Move Face', group: 'Direct edit', run: () => begin('moveFace') },
    { label: 'Measure (3D)', group: 'Inspect', run: () => useInspect.setState((st) => ({ measuring: !st.measuring, measurePicks: [] })) },
    { label: 'Section View', group: 'Inspect', run: () => toggleSection() },
    { label: 'Surface Analysis', group: 'Inspect', run: () => useInspect.setState((st) => ({ analysis: st.analysis === 'none' ? 'draft' : 'none' })) },
    { label: 'Import CAD file (STEP / BREP / IGES / STL / OBJ / 3MF)', group: 'File', run: () => void importIntoCad() },
    { label: 'Export STEP', group: 'File', run: () => void exportStep() },
    { label: 'Export STL', group: 'File', run: () => exportStl() },
    { label: 'Export OBJ', group: 'File', run: () => exportObj() },
    { label: 'Export GLB', group: 'File', run: () => void exportGlb() },
  ];
}

function CadToolSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const all = useMemo(() => cadCommands(), []);
  const hits = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return all.slice(0, 12);
    return all.filter((c) => `${c.label} ${c.group}`.toLowerCase().includes(s)).slice(0, 14);
  }, [all, q]);
  useEffect(() => { setIdx(0); }, [q, open]);
  if (!open) return null;
  const pick = (c: CadCommand | undefined) => {
    if (!c) return;
    onClose();
    setQ('');
    c.run();
  };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/35 pt-20" onMouseDown={onClose} data-testid="cad-tool-search">
      <div role="dialog" aria-modal="true" aria-label="Find a CAD tool" className="w-[420px] max-w-[92vw] overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Ico name="search" size={15} className="text-muted" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); onClose(); }
              else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(Math.max(0, hits.length - 1), i + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); pick(hits[idx] ?? hits[0]); }
            }}
            placeholder="Find a CAD tool… (Extrude, Fillet, Sheet, Measure…)"
            data-testid="cad-tool-search-input"
            className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-faint"
          />
          <kbd className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-faint">Esc</kbd>
        </div>
        <div className="max-h-72 overflow-y-auto py-1">
          {hits.length === 0 ? (
            <div className="px-3 py-4 text-center text-[12px] text-faint">No matching CAD tool.</div>
          ) : hits.map((c, i) => (
            <button
              key={c.label}
              type="button"
              onClick={() => pick(c)}
              onMouseEnter={() => setIdx(i)}
              className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-[12.5px] ${i === idx ? 'bg-accent/20 text-ink' : 'text-muted hover:bg-surface-3'}`}
            >
              <span className="font-semibold">{c.label}</span>
              <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-faint">{c.group}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function CadWorkspace() {
  const asmOpen0 = useAsm((s) => s.open);
  const drwOpen = useDrawing((s) => s.open);
  const simOpen = useSim((s) => s.open) && !drwOpen;
  // The Render view belongs to the top-bar Render tab: that workspace is this component opened on it.
  const ws = useAppStore((s) => s.workspace);
  const setWs = useAppStore((s) => s.setWorkspace);
  const rndOpen = ws === 'render';
  const asmOpen = asmOpen0 && !drwOpen && !simOpen && !rndOpen;
  const partOpen = !asmOpen && !drwOpen && !simOpen && !rndOpen;
  const mode = useCadStore((s) => s.mode);
  const linked = useCadStore((s) => s.linkedObjectId);
  const nFeat = useCadStore((s) => s.doc.features.length);
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  useEffect(() => {
    ensureBuilt();
    useCadStore.getState().aim('iso');
  }, []);
  useEffect(() => {
    useRenderUI.setState({ open: ws === 'render' });
    if (ws === 'render') { useAsm.setState({ open: false }); useDrawing.setState({ open: false }); useSim.setState({ open: false }); }
  }, [ws]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      // the Assembly and Drawing tabs have their own shortcuts
      if (useAsm.getState().open || useDrawing.getState().open || useSim.getState().open || useRenderUI.getState().open) return;
      const s = useCadStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); s.undo(); return; }
      if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); s.redo(); return; }
      if (e.key === 'Escape' && (s.mode.kind === 'pickPlane' || s.mode.kind === 'feature')) useCadStore.setState({ mode: { kind: 'none' } });
      if (s.mode.kind === 'feature' && e.key === 'Enter' && !mod && t?.tagName !== 'BUTTON') { e.preventDefault(); commitFeature(); return; }
      // SolidWorks view shortcuts: Ctrl+1 Front … Ctrl+7 Isometric, Ctrl+8 Normal To; F = Zoom to Fit
      const VIEWS: Record<string, () => void> = {
        '1': () => s.aim('front'), '2': () => s.aim('back'), '3': () => s.aim('left'), '4': () => s.aim('right'),
        '5': () => s.aim('top'), '6': () => s.aim('bottom'), '7': () => s.aim('iso'), '8': () => normalTo(),
      };
      if (mod && !e.shiftKey && !e.altKey && VIEWS[e.key]) { e.preventDefault(); VIEWS[e.key]!(); return; }
      if (mod && e.key.toLowerCase() === 'b' && !e.shiftKey) { e.preventDefault(); ensureBuilt(); return; }
      if (!mod && !e.altKey && e.key.toLowerCase() === 'f' && s.mode.kind !== 'sketch') { e.preventDefault(); zoomToFit(); return; }
      if (s.mode.kind === 'none' && !mod) {
        if (e.key === 'Enter' && lastCommand && t?.tagName !== 'BUTTON') { e.preventDefault(); begin(...lastCommand); return; }
        if (e.key === '/') { e.preventDefault(); setFindOpen(true); return; }
        if (e.key === 's') sketchHere();
        if (e.key === 'e') begin('extrude');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const HB = ({ icon, label, onClick, testid }: { icon: string; label: string; onClick: () => void; testid?: string }) => (
    <button type="button" title={label} aria-label={label} data-testid={testid} onClick={onClick} className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-surface-3 hover:text-ink"><Ico name={icon} size={15} /></button>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="cad-workspace">
      {partOpen && <Toolbar />}
      {asmOpen && <AssemblyWorkspace />}
      {drwOpen && <DrawingWorkspace />}
      {simOpen && <SimWorkspace />}
      {rndOpen && <RenderWorkspace />}
      <div className={partOpen ? 'flex min-h-0 flex-1' : 'hidden'}>
        <aside className="flex w-[300px] shrink-0 flex-col overflow-y-auto border-r border-line bg-surface max-md:w-[250px]">
          <Section title="Features" icon="tree" action={<span className="font-mono text-[10.5px] text-faint">{nFeat}</span>}>
            <FeatureTree />
          </Section>
          <Section title="Parts" icon="parts"><PartsList /></Section>
          <Section title="Variables" icon="variables" defaultOpen={false}><Variables /></Section>
          <Section title="Configurations" icon="configs" defaultOpen={false} action={<ActiveConfig />}><Configurations /></Section>
          <Section
            title="Part"
            icon="cube"
            action={
              <span className="flex gap-0.5">
                <HB icon="newfile" label="New part" onClick={newPart} />
                <HB icon="folder" label="Open part" onClick={() => void openDoc()} />
                <HB icon="save" label="Save part" onClick={saveDoc} />
              </span>
            }
          >
            <Properties />
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <Button className="!min-h-8 text-xs" data-testid="cad-send-model" onClick={() => sendToModel('model')}>Send to Model</Button>
              <Button variant="primary" className="!min-h-8 text-xs" data-testid="cad-send-slice" onClick={() => sendToModel('slice')}><span className="inline-flex items-center gap-1"><Ico name="print" size={14} /> Slice</span></Button>
            </div>
            {linked && <p className="m-0 mt-1 text-[11px] text-faint">Linked to a Model object: “Send to Model” updates it.</p>}
          </Section>
          <Section title="Import / export" icon="export" defaultOpen={false}>
            <div className="grid grid-cols-2 gap-1.5">
              <Button className="!min-h-8 text-xs" onClick={() => void importIntoCad()} title="STEP, BREP or IGES (exact), or STL / OBJ / 3MF (as a mesh) becomes a body you can edit">Import CAD file</Button>
              <Button className="!min-h-8 text-xs" data-testid="cad-export-step" onClick={() => void exportStep()}>Export STEP</Button>
              <Button className="!min-h-8 text-xs" onClick={exportStl}>Export STL</Button>
              <Button className="!min-h-8 text-xs" data-testid="cad-export-obj" onClick={exportObj}>Export OBJ</Button>
              <Button className="!min-h-8 text-xs" data-testid="cad-export-glb" onClick={() => void exportGlb()}>Export GLB</Button>
              <Button className="!min-h-8 text-xs" onClick={saveDoc}>Save .mscad</Button>
              <Button className="!min-h-8 text-xs" data-testid="cad-export-sketch-dxf" onClick={exportSketchDxf}>Sketch DXF</Button>
              <Button className="!min-h-8 text-xs" data-testid="cad-export-sketch-svg" onClick={exportSketchSvg}>Sketch SVG</Button>
            </div>
          </Section>
        </aside>
        <main className="relative min-w-0 flex-1">
          <CadView />
          <Status />
          <ViewCube />
          {mode.kind !== 'sketch' && <><InspectButtons /><InspectPanel /></>}
        </main>
        {mode.kind === 'feature' && <FeatureEditor />}
      </div>
      <div className="relative flex h-8 shrink-0 items-center gap-0.5 border-t border-line bg-surface px-2 text-[12px]" role="tablist" aria-label="Document tabs" data-testid="cad-doc-tabs">
        {printNotice && (
          <div role="alert" data-testid="cad-print-notice" className="absolute bottom-10 right-3 z-50 flex items-center gap-2 rounded-[9px] border border-warn bg-surface px-3 py-1.5 text-[12px] font-semibold text-warn-ink shadow-xl">
            <Ico name="warning" size={14} className="shrink-0 text-warn" />
            <span>{printNotice}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setPrintNotice(null)} className="text-muted hover:text-ink"><Ico name="close" size={13} /></button>
          </div>
        )}
        <button type="button" role="tab" aria-selected={partOpen} data-testid="cad-tab-part" onClick={() => { useAsm.setState({ open: false }); useDrawing.setState({ open: false }); useSim.setState({ open: false }); setWs('cad'); }} className={`inline-flex h-6 items-center gap-1.5 rounded-t-md px-3 font-bold ${partOpen ? 'border border-b-0 border-line-strong bg-surface-3 text-ink' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}><Ico name="cube" size={14} /> Part Studio</button>
        <button type="button" role="tab" aria-selected={asmOpen} data-testid="cad-tab-assembly" title="Assemble parts with mates" onClick={() => { useDrawing.setState({ open: false }); useSim.setState({ open: false }); useAsm.setState({ open: true }); setWs('cad'); }} className={`inline-flex h-6 items-center gap-1.5 rounded-t-md px-3 font-bold ${asmOpen ? 'border border-b-0 border-line-strong bg-surface-3 text-ink' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}><Ico name="assembly" size={14} /> Assembly</button>
        <button type="button" role="tab" aria-selected={drwOpen} data-testid="cad-tab-drawing" title="2D drawing of the part" onClick={() => { useAsm.setState({ open: false }); useSim.setState({ open: false }); useDrawing.setState({ open: true }); setWs('cad'); }} className={`inline-flex h-6 items-center gap-1.5 rounded-t-md px-3 font-bold ${drwOpen ? 'border border-b-0 border-line-strong bg-surface-3 text-ink' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}><Ico name="drawing" size={14} /> Drawing</button>
        <button type="button" role="tab" aria-selected={simOpen} data-testid="cad-tab-sim" title="Stress and frequency simulation of the part" onClick={() => { useAsm.setState({ open: false }); useDrawing.setState({ open: false }); useSim.setState({ open: true }); setWs('cad'); }} className={`inline-flex h-6 items-center gap-1.5 rounded-t-md px-3 font-bold ${simOpen ? 'border border-b-0 border-line-strong bg-surface-3 text-ink' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}><Ico name="sim" size={14} /> Simulation</button>
        <button type="button" role="tab" aria-selected={rndOpen} data-testid="cad-tab-render" title="Realistic appearances, scene, in-canvas render and rendered images (also the Render tab at the top)" onClick={() => setWs('render')} className={`inline-flex h-6 items-center gap-1.5 rounded-t-md px-3 font-bold ${rndOpen ? 'border border-b-0 border-line-strong bg-surface-3 text-ink' : 'text-muted hover:bg-surface-3 hover:text-ink'}`}><Ico name="render" size={14} /> Render</button>
        <button
          type="button"
          title="Send to the slicer"
          onClick={() => {
            const hasBodies = (useCadStore.getState().build?.bodies.length ?? 0) > 0;
            if (!hasBodies) {
              const msg = 'Model a part in Part Studio first before sending to Print.';
              setPrintNotice(msg);
              window.setTimeout(() => setPrintNotice((cur) => (cur === msg ? null : cur)), 4500);
              return;
            }
            setPrintNotice(null);
            sendToModel('slice');
          }}
          className="inline-flex h-6 items-center gap-1.5 rounded-md px-3 font-semibold text-muted hover:bg-surface-3 hover:text-ink"
        >
          <Ico name="print" size={14} /> Print
        </button>
          <button
          type="button"
          className="ml-auto inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] text-muted hover:bg-surface-3 hover:text-ink"
          onClick={() => setFindOpen(true)}
          data-testid="cad-find-tool-btn"
          title="Quickly search and launch any CAD tool (/)"
        >
          <Ico name="search" size={12} /> Find tool <kbd className="rounded border border-line bg-surface-2 px-1 font-mono text-[10px]">/</kbd>
        </button>
      </div>
      <CadToolSearch open={findOpen} onClose={() => setFindOpen(false)} />
    </div>
  );
}
